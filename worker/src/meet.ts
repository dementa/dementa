// Meet: video meetings between Dementa OS accounts.
//
// Sound and video go straight between the people in a meeting (WebRTC). The cloud only passes the
// short messages that set those connections up ("signals"), plus chat and raised hands, through
// three tables in the accounts database. Each person's Meet asks for news about once a second
// (POST /api/meet/<code>/sync), sending what it has for the others in the same request, so this
// works the same on Cloudflare (D1) and on this computer (node:sqlite), and through any web server.
//
//   POST /api/meet                    new meeting                → { code }
//   GET  /api/meet/<code>             is there such a meeting?   → { code, title, host, people }
//   POST /api/meet/<code>/join        { name }                   → { peerId, cursor, peers }
//   POST /api/meet/<code>/sync        { peerId, after, send[] }  → { cursor, peers, signals }
//   POST /api/meet/<code>/leave       { peerId }

import type { Env } from "./types.ts";

/** Someone who hasn't asked for news for this long has left (closed the window, lost the internet). */
const GONE_AFTER_MS = 20_000;
/** Signals older than this are no use to anyone. */
const KEEP_SIGNALS_MS = 10 * 60_000;
/** Meetings nobody has been in for this long are tidied away. */
const KEEP_ROOMS_MS = 30 * 24 * 3600_000;
const MAX_PEOPLE = 12;
const MAX_SIGNAL_BYTES = 64 * 1024;
const MAX_SENDS = 50;
const KINDS = new Set(["offer", "answer", "ice", "chat", "hand", "state", "bye"]);

export class MeetError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---- The database: D1 on Cloudflare, node:sqlite on this computer ----

type Row = Record<string, unknown>;

interface Sql {
  all(sql: string, ...params: unknown[]): Promise<Row[]>;
  run(sql: string, ...params: unknown[]): Promise<void>;
}

interface D1Like {
  prepare(sql: string): { bind(...p: unknown[]): { all(): Promise<{ results: Row[] }>; run(): Promise<unknown> } };
}
interface SqliteLike {
  prepare(sql: string): { all(...p: unknown[]): Row[]; run(...p: unknown[]): unknown };
}

function sqlFor(db: unknown): Sql {
  const probe = (db as D1Like).prepare("select 1");
  if ("bind" in probe) {
    const d1 = db as D1Like;
    return {
      all: async (sql, ...p) => (await d1.prepare(sql).bind(...p).all()).results,
      run: async (sql, ...p) => void (await d1.prepare(sql).bind(...p).run()),
    };
  }
  const lite = db as SqliteLike;
  return {
    all: async (sql, ...p) => lite.prepare(sql).all(...(p as never[])),
    run: async (sql, ...p) => void lite.prepare(sql).run(...(p as never[])),
  };
}

const SCHEMA = [
  `create table if not exists meet_room ("code" text primary key, "title" text not null, "hostId" text not null, "createdAt" integer not null, "usedAt" integer not null)`,
  `create table if not exists meet_peer ("id" text primary key, "room" text not null, "userId" text not null, "name" text not null, "joinedAt" integer not null, "seenAt" integer not null)`,
  `create index if not exists meet_peer_room_idx on meet_peer ("room")`,
  `create table if not exists meet_signal ("id" integer primary key autoincrement, "room" text not null, "fromPeer" text not null, "toPeer" text, "kind" text not null, "body" text not null, "createdAt" integer not null)`,
  `create index if not exists meet_signal_room_idx on meet_signal ("room", "id")`,
];

const ready = new WeakMap<object, Promise<Sql>>();

/** The tables are made the first time they're needed, so no migration step is required. */
function database(env: Env): Promise<Sql> {
  const key = env.DB as object;
  let sql = ready.get(key);
  if (!sql) {
    sql = (async () => {
      const db = sqlFor(env.DB);
      for (const statement of SCHEMA) await db.run(statement);
      return db;
    })();
    sql.catch(() => ready.delete(key));
    ready.set(key, sql);
  }
  return sql;
}

// ---- Helpers ----

const LETTERS = "abcdefghijkmnopqrstuvwxyz"; // no "l": it looks like a 1 or an I

/** Meeting codes look like "abc-defg-hjk": easy to read out loud and type. */
function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const s = [...bytes].map((b) => LETTERS[b % LETTERS.length]).join("");
  return `${s.slice(0, 3)}-${s.slice(3, 7)}-${s.slice(7)}`;
}

function cleanCode(raw: string) {
  const code = decodeURIComponent(raw).trim().toLowerCase();
  if (!/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(code)) throw new MeetError(404, "There's no meeting with that code.");
  return code;
}

const cleanName = (raw: unknown, fallback: string) =>
  (typeof raw === "string" ? raw : "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60) || fallback;

async function body(request: Request): Promise<Record<string, unknown>> {
  return ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

async function roomOrFail(db: Sql, code: string) {
  const [room] = await db.all(`select * from meet_room where "code" = ?`, code);
  if (!room) throw new MeetError(404, "There's no meeting with that code.");
  return room;
}

async function peersIn(db: Sql, code: string, now: number) {
  await db.run(`delete from meet_peer where "room" = ? and "seenAt" < ?`, code, now - GONE_AFTER_MS);
  const rows = await db.all(`select "id", "name", "joinedAt" from meet_peer where "room" = ? order by "joinedAt", "id"`, code);
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), joinedAt: Number(r.joinedAt) }));
}

/** The peer must be in this meeting and belong to whoever is asking. */
async function ownPeer(db: Sql, code: string, peerId: unknown, userId: string) {
  if (typeof peerId !== "string") throw new MeetError(400, "Missing peerId.");
  const [peer] = await db.all(`select "id" from meet_peer where "id" = ? and "room" = ? and "userId" = ?`, peerId, code, userId);
  if (!peer) throw new MeetError(410, "You're no longer in this meeting.");
  return peerId;
}

// ---- Routes ----

export async function meetRoute(request: Request, env: Env, user: { id: string; name: string }): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;
  const db = await database(env);
  const now = Date.now();

  if (method === "POST" && pathname === "/api/meet") {
    const input = await body(request);
    // Now and then, tidy away old signals and meetings nobody uses.
    if (Math.random() < 0.05) {
      await db.run(`delete from meet_signal where "createdAt" < ?`, now - KEEP_SIGNALS_MS);
      await db.run(`delete from meet_room where "usedAt" < ?`, now - KEEP_ROOMS_MS);
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      if ((await db.all(`select 1 from meet_room where "code" = ?`, code)).length) continue;
      const title = cleanName(input.title, `${user.name}'s meeting`);
      await db.run(`insert into meet_room values (?, ?, ?, ?, ?)`, code, title, user.id, now, now);
      return json({ code, title }, 201);
    }
    throw new MeetError(500, "Couldn't make a meeting code. Please try again.");
  }

  const match = pathname.match(/^\/api\/meet\/([^/]+)(?:\/(join|sync|leave))?$/);
  if (!match) throw new MeetError(404, "Not found.");
  const code = cleanCode(match[1]);
  const action = match[2];
  const room = await roomOrFail(db, code);

  if (method === "GET" && !action) {
    const people = await peersIn(db, code, now);
    return json({ code, title: room.title, host: room.hostId === user.id, people: people.map((p) => p.name) });
  }

  if (method !== "POST") throw new MeetError(404, "Not found.");
  const input = await body(request);

  if (action === "join") {
    const peers = await peersIn(db, code, now);
    if (peers.length >= MAX_PEOPLE) throw new MeetError(403, `This meeting is full (up to ${MAX_PEOPLE} people).`);
    const peerId = crypto.randomUUID();
    await db.run(`insert into meet_peer values (?, ?, ?, ?, ?, ?)`, peerId, code, user.id, cleanName(input.name, user.name), now, now);
    await db.run(`update meet_room set "usedAt" = ? where "code" = ?`, now, code);
    const [last] = await db.all(`select max("id") as "id" from meet_signal where "room" = ?`, code);
    return json({ peerId, cursor: Number(last?.id ?? 0), title: room.title, peers: await peersIn(db, code, now) });
  }

  if (action === "leave") {
    if (typeof input.peerId === "string") {
      await db.run(`delete from meet_peer where "id" = ? and "room" = ? and "userId" = ?`, input.peerId, code, user.id);
      await db.run(`insert into meet_signal ("room", "fromPeer", "toPeer", "kind", "body", "createdAt") values (?, ?, null, 'bye', '{}', ?)`, code, input.peerId, now);
    }
    return json({ ok: true });
  }

  if (action === "sync") {
    const peerId = await ownPeer(db, code, input.peerId, user.id);
    await db.run(`update meet_peer set "seenAt" = ? where "id" = ?`, now, peerId);

    const sends = Array.isArray(input.send) ? input.send.slice(0, MAX_SENDS) : [];
    for (const s of sends as { to?: unknown; kind?: unknown; body?: unknown }[]) {
      if (typeof s.kind !== "string" || !KINDS.has(s.kind)) continue;
      const text = JSON.stringify(s.body ?? {});
      if (text.length > MAX_SIGNAL_BYTES) continue;
      const to = typeof s.to === "string" ? s.to : null;
      await db.run(
        `insert into meet_signal ("room", "fromPeer", "toPeer", "kind", "body", "createdAt") values (?, ?, ?, ?, ?, ?)`,
        code, peerId, to, s.kind, text, now,
      );
    }

    const after = Number.isFinite(Number(input.after)) ? Number(input.after) : 0;
    // Everything up to `upTo` is read now; anything written meanwhile comes with the next sync.
    const [last] = await db.all(`select max("id") as "id" from meet_signal where "room" = ?`, code);
    const upTo = Number(last?.id ?? 0);
    const rows = await db.all(
      `select "id", "fromPeer", "toPeer", "kind", "body", "createdAt" from meet_signal
       where "room" = ? and "id" > ? and "id" <= ? and "fromPeer" != ? and ("toPeer" is null or "toPeer" = ?)
       order by "id" limit 500`,
      code, after, upTo, peerId, peerId,
    );
    const cursor = rows.length === 500 ? Number(rows[rows.length - 1].id) : Math.max(after, upTo);
    return json({
      cursor,
      peers: await peersIn(db, code, now),
      signals: rows.map((r) => ({
        id: Number(r.id),
        from: String(r.fromPeer),
        kind: String(r.kind),
        body: JSON.parse(String(r.body)),
        at: Number(r.createdAt),
      })),
    });
  }

  throw new MeetError(404, "Not found.");
}
