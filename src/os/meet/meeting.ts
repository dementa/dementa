// The workings of a Meet call, apart from how it looks (MeetApp.tsx).
//
// Everyone in a meeting connects straight to everyone else (WebRTC, one connection per pair).
// The cloud (worker/src/meet.ts) passes the messages that set those connections up, plus chat and
// raised hands. For each pair, the person who joined later makes the "offer" and the other answers,
// so the two never offer at the same time. Each connection has one sound and one picture channel
// from the start; turning the camera off or sharing the screen just swaps what goes down them, so
// nothing has to be set up again.

import { API_URL, CloudError } from "../cloud";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

/** How often to ask the cloud for news: quickly while someone is still connecting. */
const FAST_MS = 400;
const SLOW_MS = 1500;

// ---- The cloud ----

async function call<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/api/meet${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "include",
      keepalive,
    });
  } catch {
    throw new CloudError(0, "Can't reach the Dementa cloud. Check the internet connection.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new CloudError(response.status, data.error ?? "Something went wrong. Please try again.");
  return data as T;
}

export interface PeerInfo {
  id: string;
  name: string;
  joinedAt: number;
}

interface Signal {
  id: number;
  from: string;
  kind: "offer" | "answer" | "ice" | "chat" | "hand" | "state" | "bye";
  body: Record<string, unknown>;
  at: number;
}

export const meetCloud = {
  create: () => call<{ code: string; title: string }>("", {}),
  info: (code: string) =>
    call<{ code: string; title: string; host: boolean; people: string[] }>(`/${encodeURIComponent(code)}`),
};

/** "ABC DEFG HJK", "abc-defg-hjk" or a whole invitation → "abc-defg-hjk", or null. */
export function readCode(text: string): string | null {
  const letters = text.toLowerCase().match(/[a-z]{3}-?[a-z]{4}-?[a-z]{3}/)?.[0].replace(/-/g, "");
  if (!letters) {
    const bare = text.toLowerCase().replace(/[^a-z]/g, "");
    return bare.length === 10 ? `${bare.slice(0, 3)}-${bare.slice(3, 7)}-${bare.slice(7)}` : null;
  }
  return `${letters.slice(0, 3)}-${letters.slice(3, 7)}-${letters.slice(7)}`;
}

// ---- Small event helper ----

class Changes {
  /** Goes up with every change, for React's useSyncExternalStore. */
  version = 0;
  private listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  protected changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}

// ---- Your own microphone, camera and screen ----

export type MediaProblem = "denied" | "missing" | null;

export class LocalMedia extends Changes {
  audio: MediaStreamTrack | null = null;
  camera: MediaStreamTrack | null = null;
  screen: MediaStreamTrack | null = null;
  micOn = true;
  camOn = true;
  micProblem: MediaProblem = null;
  camProblem: MediaProblem = null;
  /** What everyone should see: the shared screen, else the camera. */
  readonly preview = new MediaStream();
  private stopped = false;

  async start() {
    await Promise.all([this.openMic(), this.openCamera()]);
  }

  private async openMic() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (this.stopped) return stream.getTracks().forEach((t) => t.stop());
      this.audio = stream.getAudioTracks()[0] ?? null;
      if (this.audio) this.audio.enabled = this.micOn;
      this.micProblem = null;
    } catch (error) {
      this.micProblem = problemOf(error);
      this.micOn = false;
    }
    this.changed();
  }

  private async openCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } },
      });
      if (this.stopped || !this.camOn) return stream.getTracks().forEach((t) => t.stop());
      this.camera = stream.getVideoTracks()[0] ?? null;
      this.camProblem = null;
    } catch (error) {
      this.camProblem = problemOf(error);
      this.camOn = false;
    }
    this.refreshPreview();
    this.changed();
  }

  /** The picture to send: the screen while sharing, otherwise the camera (or nothing). */
  get video(): MediaStreamTrack | null {
    return this.screen ?? (this.camOn ? this.camera : null);
  }

  async setMic(on: boolean) {
    this.micOn = on;
    if (on && !this.audio) await this.openMic();
    if (this.audio) this.audio.enabled = this.micOn;
    this.changed();
  }

  async setCam(on: boolean) {
    this.camOn = on;
    if (on && !this.camera) {
      this.changed();
      await this.openCamera();
      return;
    }
    if (!on && this.camera) {
      // Stopping the camera (not just hiding it) turns its light off.
      this.camera.stop();
      this.camera = null;
    }
    this.refreshPreview();
    this.changed();
  }

  async shareScreen(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
      const track = stream.getVideoTracks()[0];
      if (!track) return false;
      track.contentHint = "detail";
      track.addEventListener("ended", () => this.stopSharing());
      this.screen?.stop();
      this.screen = track;
      this.refreshPreview();
      this.changed();
      return true;
    } catch {
      return false; // they changed their mind in the picker
    }
  }

  stopSharing() {
    if (!this.screen) return;
    this.screen.stop();
    this.screen = null;
    this.refreshPreview();
    this.changed();
  }

  private refreshPreview() {
    for (const t of this.preview.getVideoTracks()) this.preview.removeTrack(t);
    if (this.video) this.preview.addTrack(this.video);
  }

  stop() {
    this.stopped = true;
    for (const t of [this.audio, this.camera, this.screen]) t?.stop();
    this.audio = this.camera = this.screen = null;
    this.refreshPreview();
  }
}

function problemOf(error: unknown): MediaProblem {
  const name = (error as DOMException)?.name;
  return name === "NotAllowedError" || name === "SecurityError" ? "denied" : "missing";
}

// ---- A meeting ----

export interface RemoteState {
  mic: boolean;
  cam: boolean;
  screen: boolean;
  hand: boolean;
}

export interface Remote extends RemoteState {
  id: string;
  name: string;
  stream: MediaStream;
  /** "connecting", "connected", "failed"… from the browser's connection. */
  link: RTCPeerConnectionState;
}

export interface ChatMessage {
  id: string;
  from: string;
  name: string;
  text: string;
  at: number;
  mine: boolean;
}

export type MeetingStatus = "joining" | "live" | "reconnecting" | "lost" | "left";

interface Connection {
  info: PeerInfo;
  pc: RTCPeerConnection;
  /** This side makes the offers (it joined later). */
  offerer: boolean;
  stream: MediaStream;
  state: RemoteState;
  waitingIce: RTCIceCandidateInit[];
  restarted: boolean;
}

interface Outgoing {
  to?: string;
  kind: Signal["kind"];
  body: unknown;
}

export class Meeting extends Changes {
  readonly code: string;
  title = "";
  name: string;
  status: MeetingStatus = "joining";
  error = "";
  peerId = "";
  hand = false;
  chat: ChatMessage[] = [];
  /** People who are talking now (peer ids; "me" for you). */
  speaking = new Set<string>();

  private joinedAt = 0;
  private cursor = 0;
  private connections = new Map<string, Connection>();
  private outbox: Outgoing[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private due = 0;
  private syncing = false;
  private again = false;
  private failures = 0;
  private stopMedia: () => void;
  private levels: Levels;

  constructor(code: string, name: string, readonly media: LocalMedia) {
    super();
    this.code = code;
    this.name = name;
    this.levels = new Levels((ids) => {
      this.speaking = ids;
      this.changed();
    });
    this.stopMedia = media.subscribe(() => this.mediaChanged());
  }

  get remotes(): Remote[] {
    return [...this.connections.values()]
      .sort((a, b) => a.info.joinedAt - b.info.joinedAt)
      .map((c) => ({ id: c.info.id, name: c.info.name, stream: c.stream, link: c.pc.connectionState, ...c.state }));
  }

  private get myState(): RemoteState {
    return { mic: this.media.micOn, cam: Boolean(this.media.video), screen: Boolean(this.media.screen), hand: this.hand };
  }

  async join() {
    try {
      const joined = await call<{ peerId: string; cursor: number; title: string; peers: PeerInfo[] }>(
        `/${this.code}/join`,
        { name: this.name },
      );
      this.peerId = joined.peerId;
      this.cursor = joined.cursor;
      this.title = joined.title;
      this.joinedAt = joined.peers.find((p) => p.id === joined.peerId)?.joinedAt ?? Date.now();
      this.status = "live";
      if (this.media.audio) this.levels.watch("me", new MediaStream([this.media.audio]));
      this.updatePeers(joined.peers);
      this.changed();
      this.schedule(0);
    } catch (error) {
      this.status = "lost";
      this.error = (error as Error).message;
      this.changed();
    }
  }

  /** Leaving: tell the others straight away rather than letting them wait to notice. */
  leave() {
    if (this.status === "left") return;
    const wasIn = Boolean(this.peerId) && this.status !== "lost";
    this.status = "left";
    if (this.timer) clearTimeout(this.timer);
    this.stopMedia();
    this.levels.stop();
    for (const c of this.connections.values()) c.pc.close();
    this.connections.clear();
    if (wasIn) call(`/${this.code}/leave`, { peerId: this.peerId }, true).catch(() => {});
    this.changed();
  }

  sendChat(text: string) {
    const clean = text.trim().slice(0, 2000);
    if (!clean) return;
    this.chat = [...this.chat, { id: crypto.randomUUID(), from: this.peerId, name: this.name, text: clean, at: Date.now(), mine: true }];
    this.send({ kind: "chat", body: { text: clean } });
    this.changed();
  }

  setHand(up: boolean) {
    this.hand = up;
    this.send({ kind: "state", body: this.myState });
    this.changed();
  }

  // ---- Talking to the cloud ----

  private send(message: Outgoing) {
    this.outbox.push(message);
    this.schedule(60);
  }

  private schedule(ms: number) {
    if (this.status === "left" || this.status === "lost" || this.status === "joining") return;
    if (this.syncing) {
      if (ms < SLOW_MS) this.again = true;
      return;
    }
    // Only ever brings the next sync forward, never puts it off.
    const due = Date.now() + ms;
    if (this.timer && due >= this.due) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync();
    }, ms);
  }

  /** Read fresh after an await (TypeScript would otherwise assume it hasn't changed). */
  private get hasLeft() {
    return this.status === "left";
  }

  private async sync() {
    if (this.syncing || this.status === "left" || this.status === "lost") return;
    this.syncing = true;
    this.again = false;
    const sending = this.outbox.splice(0, 50);
    try {
      const news = await call<{ cursor: number; peers: PeerInfo[]; signals: Signal[] }>(`/${this.code}/sync`, {
        peerId: this.peerId,
        after: this.cursor,
        send: sending,
      });
      if (this.hasLeft) return;
      this.cursor = news.cursor;
      this.failures = 0;
      if (this.status === "reconnecting") this.status = "live";
      this.updatePeers(news.peers);
      for (const signal of news.signals) await this.receive(signal);
      this.changed();
    } catch (error) {
      if (this.hasLeft) return;
      if (error instanceof CloudError && (error.status === 410 || error.status === 404 || error.status === 401)) {
        this.status = "lost";
        this.error = error.status === 410 ? "You were disconnected from the meeting." : error.message;
        for (const c of this.connections.values()) c.pc.close();
        this.connections.clear();
        this.changed();
        return;
      }
      this.outbox.unshift(...sending);
      this.failures++;
      this.status = "reconnecting";
      this.changed();
    } finally {
      this.syncing = false;
    }
    const settling = [...this.connections.values()].some((c) => c.pc.connectionState !== "connected");
    const wait = this.failures ? Math.min(8000, 1000 * 2 ** this.failures) : this.again || this.outbox.length ? 60 : settling ? FAST_MS : SLOW_MS;
    this.schedule(wait);
  }

  // ---- People coming and going ----

  private updatePeers(peers: PeerInfo[]) {
    const present = new Set(peers.map((p) => p.id));
    for (const [id] of this.connections) if (!present.has(id)) this.drop(id);
    for (const info of peers) {
      if (info.id === this.peerId) continue;
      const known = this.connections.get(info.id);
      if (known) {
        known.info = info;
        continue;
      }
      // Whoever joined later makes the offer; the earlier one waits for it.
      const offerer = this.joinedAt > info.joinedAt || (this.joinedAt === info.joinedAt && this.peerId > info.id);
      const c = this.connect(info, offerer);
      if (offerer) void this.offer(c);
      this.send({ to: info.id, kind: "state", body: this.myState });
    }
  }

  private connect(info: PeerInfo, offerer: boolean): Connection {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const c: Connection = {
      info,
      pc,
      offerer,
      stream: new MediaStream(),
      state: { mic: true, cam: true, screen: false, hand: false },
      waitingIce: [],
      restarted: false,
    };
    this.connections.set(info.id, c);

    if (offerer) {
      pc.addTransceiver(this.media.audio ?? "audio", { direction: "sendrecv" });
      pc.addTransceiver(this.media.video ?? "video", { direction: "sendrecv" });
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) this.send({ to: info.id, kind: "ice", body: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      for (const old of c.stream.getTracks()) if (old.kind === e.track.kind) c.stream.removeTrack(old);
      c.stream.addTrack(e.track);
      if (e.track.kind === "audio") this.levels.watch(info.id, new MediaStream([e.track]));
      this.changed();
    };
    pc.onconnectionstatechange = () => {
      // A broken connection (changed network, for instance): the offerer tries once more.
      if (pc.connectionState === "failed" && c.offerer && !c.restarted) {
        c.restarted = true;
        void this.offer(c, true);
      }
      if (pc.connectionState === "connected") c.restarted = false;
      this.changed();
      this.schedule(FAST_MS);
    };
    return c;
  }

  private drop(id: string) {
    const c = this.connections.get(id);
    if (!c) return;
    c.pc.close();
    this.connections.delete(id);
    this.levels.forget(id);
  }

  private async offer(c: Connection, restart = false) {
    try {
      const offer = await c.pc.createOffer({ iceRestart: restart });
      await c.pc.setLocalDescription(offer);
      this.send({ to: c.info.id, kind: "offer", body: c.pc.localDescription!.toJSON() });
    } catch (error) {
      console.warn("Meet: couldn't make an offer", error);
    }
  }

  private async receive(signal: Signal) {
    if (signal.kind === "chat") {
      const text = String(signal.body.text ?? "").slice(0, 2000);
      const name = this.connections.get(signal.from)?.info.name ?? "Someone";
      if (text) this.chat = [...this.chat, { id: `s${signal.id}`, from: signal.from, name, text, at: signal.at, mine: false }];
      return;
    }
    if (signal.kind === "bye") return this.drop(signal.from);

    const c = this.connections.get(signal.from);
    if (!c) return; // they've already left
    try {
      if (signal.kind === "state") {
        const b = signal.body;
        c.state = { mic: Boolean(b.mic), cam: Boolean(b.cam), screen: Boolean(b.screen), hand: Boolean(b.hand) };
      } else if (signal.kind === "offer" && !c.offerer) {
        await c.pc.setRemoteDescription(signal.body as unknown as RTCSessionDescriptionInit);
        for (const t of c.pc.getTransceivers()) {
          const kind = t.receiver.track.kind;
          t.direction = "sendrecv";
          await t.sender.replaceTrack(kind === "audio" ? this.media.audio : this.media.video);
        }
        await this.flushIce(c);
        await c.pc.setLocalDescription(await c.pc.createAnswer());
        this.send({ to: c.info.id, kind: "answer", body: c.pc.localDescription!.toJSON() });
      } else if (signal.kind === "answer" && c.offerer && c.pc.signalingState === "have-local-offer") {
        await c.pc.setRemoteDescription(signal.body as unknown as RTCSessionDescriptionInit);
        await this.flushIce(c);
      } else if (signal.kind === "ice") {
        if (c.pc.remoteDescription) await c.pc.addIceCandidate(signal.body as RTCIceCandidateInit);
        else c.waitingIce.push(signal.body as RTCIceCandidateInit);
      }
    } catch (error) {
      console.warn(`Meet: couldn't use a "${signal.kind}" message`, error);
    }
  }

  private async flushIce(c: Connection) {
    for (const candidate of c.waitingIce.splice(0)) await c.pc.addIceCandidate(candidate).catch(() => {});
  }

  // ---- Your camera, microphone or screen changed ----

  private lastSent = "";

  private mediaChanged() {
    for (const c of this.connections.values()) {
      for (const t of c.pc.getTransceivers()) {
        if (t.currentDirection === "stopped" || !t.sender) continue;
        const kind = t.receiver.track.kind;
        const want = kind === "audio" ? this.media.audio : this.media.video;
        if (t.sender.track !== want) void t.sender.replaceTrack(want).catch(() => {});
      }
    }
    if (this.media.audio) this.levels.watch("me", new MediaStream([this.media.audio]));
    const state = JSON.stringify(this.myState);
    if (state !== this.lastSent && this.status === "live") {
      this.lastSent = state;
      this.send({ kind: "state", body: this.myState });
    }
    this.changed();
  }
}

// ---- Who's talking ----

class Levels {
  private context: AudioContext | null = null;
  private sources = new Map<string, { track: string; node: MediaStreamAudioSourceNode; analyser: AnalyserNode }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private current = new Set<string>();
  private data = new Uint8Array(512);

  constructor(private onChange: (speaking: Set<string>) => void) {}

  watch(id: string, stream: MediaStream) {
    const track = stream.getAudioTracks()[0];
    if (!track || this.sources.get(id)?.track === track.id) return;
    this.forget(id);
    try {
      this.context ??= new AudioContext();
      void this.context.resume().catch(() => {});
      const node = this.context.createMediaStreamSource(stream);
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 512;
      node.connect(analyser);
      this.sources.set(id, { track: track.id, node, analyser });
      this.timer ??= setInterval(() => this.measure(), 250);
    } catch {
      // No sound measuring in this browser: nobody gets the "talking" ring.
    }
  }

  forget(id: string) {
    const s = this.sources.get(id);
    if (!s) return;
    s.node.disconnect();
    this.sources.delete(id);
  }

  private measure() {
    const now = new Set<string>();
    for (const [id, s] of this.sources) {
      s.analyser.getByteTimeDomainData(this.data);
      let sum = 0;
      for (const v of this.data) sum += (v - 128) ** 2;
      if (Math.sqrt(sum / this.data.length) > 6) now.add(id);
    }
    if (now.size !== this.current.size || [...now].some((id) => !this.current.has(id))) {
      this.current = now;
      this.onChange(now);
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    for (const id of [...this.sources.keys()]) this.forget(id);
    void this.context?.close().catch(() => {});
  }
}
