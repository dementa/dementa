"use client";

// Meet: video meetings. A start page (camera check, new meeting, join with a code), the meeting
// itself, and a page for after leaving. How calls work is in meeting.ts.

import {
  Check,
  Copy,
  Hand,
  Loader2,
  LogIn,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  MonitorX,
  PhoneOff,
  Plus,
  Send,
  Users,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import type { Account } from "../account";
import { LocalMedia, Meeting, meetCloud, readCode, type ChatMessage, type MediaProblem } from "./meeting";

type Screen =
  | { kind: "start"; notice?: string }
  | { kind: "call"; meeting: Meeting }
  | { kind: "ended"; code: string; name: string; message: string };

function useWatch(thing: { subscribe: (fn: () => void) => () => void; version: number }) {
  return useSyncExternalStore(thing.subscribe, () => thing.version, () => 0);
}

export function MeetApp({ account }: { account: Account | null }) {
  const [screen, setScreen] = useState<Screen>({ kind: "start" });
  // The camera and microphone, from the start page into the meeting. New ones after each meeting.
  const [media, setMedia] = useState<LocalMedia | null>(null);
  const needsMedia = screen.kind !== "ended";

  useEffect(() => {
    if (!needsMedia || !account) return;
    const m = new LocalMedia();
    setMedia(m);
    void m.start();
    return () => {
      m.stop();
      setMedia(null);
    };
  }, [needsMedia, account]);

  // Closing the Meet window leaves the meeting.
  const meeting = screen.kind === "call" ? screen.meeting : null;
  useEffect(() => {
    if (!meeting) return;
    const leave = () => meeting.leave();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [meeting]);

  if (!account) {
    return (
      <Centered>
        <Video size={44} className="text-teal-600" />
        <h2 className="text-xl font-semibold">Sign in to use Meet</h2>
        <p className="max-w-sm text-slate-600 dark:text-slate-400">
          Meetings are between Dementa accounts. Sign out and sign back in with your account to start or join one.
        </p>
      </Centered>
    );
  }

  const enter = (code: string, name: string) => {
    if (!media) return;
    const m = new Meeting(code, name, media);
    setScreen({ kind: "call", meeting: m });
    void m.join();
  };

  if (screen.kind === "call") {
    return (
      <CallView
        meeting={screen.meeting}
        onEnd={(message) => {
          screen.meeting.leave();
          setScreen({ kind: "ended", code: screen.meeting.code, name: screen.meeting.name, message });
        }}
      />
    );
  }

  if (screen.kind === "ended") {
    return (
      <Centered>
        <h2 className="text-2xl font-semibold">{screen.message}</h2>
        <p className="text-slate-500 dark:text-slate-400">Meeting code: {screen.code}</p>
        <div className="mt-2 flex gap-3">
          <button
            className="rounded-full border border-slate-300 px-5 py-2 font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800"
            onClick={() => setScreen({ kind: "start", notice: screen.code })}
          >
            Rejoin
          </button>
          <button
            className="rounded-full bg-teal-600 px-5 py-2 font-medium text-white hover:bg-teal-700"
            onClick={() => setScreen({ kind: "start" })}
          >
            Back to Meet
          </button>
        </div>
      </Centered>
    );
  }

  return media ? <StartPage key={screen.notice} account={account} media={media} code={screen.notice} onEnter={enter} /> : null;
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-white p-8 text-center text-slate-900 dark:bg-slate-900 dark:text-slate-100">
      {children}
    </div>
  );
}

// ---- Start page ----

function StartPage({
  account,
  media,
  code: startCode,
  onEnter,
}: {
  account: Account;
  media: LocalMedia;
  code?: string;
  onEnter: (code: string, name: string) => void;
}) {
  useWatch(media);
  const [name, setName] = useState(account.name);
  const [code, setCode] = useState(startCode ?? "");
  const [busy, setBusy] = useState<"new" | "join" | null>(null);
  const [error, setError] = useState("");
  const displayName = name.trim() || account.name;

  const startNew = async () => {
    setBusy("new");
    setError("");
    try {
      const room = await meetCloud.create();
      onEnter(room.code, displayName);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const join = async (e: FormEvent) => {
    e.preventDefault();
    const clean = readCode(code);
    if (!clean) return setError("A meeting code looks like abc-defg-hjk.");
    setBusy("join");
    setError("");
    try {
      await meetCloud.info(clean);
      onEnter(clean, displayName);
    } catch (err) {
      setError((err as Error).message);
      setBusy(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 items-center justify-center gap-10 overflow-auto bg-white p-8 text-slate-900 dark:bg-slate-900 dark:text-slate-100 max-[760px]:flex-col max-[760px]:gap-6">
      <div className="w-full max-w-[520px] shrink">
        <div className="relative aspect-video overflow-hidden rounded-2xl bg-slate-800 shadow-lg">
          {media.video ? (
            <VideoOf stream={media.preview} trackId={media.video.id} muted mirror={!media.screen} />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-300">
              <Avatar name={displayName} size={84} />
              <span className="text-sm">{media.camOn ? "Starting the camera…" : "Camera is off"}</span>
            </div>
          )}
          <div className="absolute inset-x-0 bottom-3 flex justify-center gap-3">
            <RoundButton
              label={media.micOn ? "Turn microphone off" : "Turn microphone on"}
              off={!media.micOn}
              onClick={() => void media.setMic(!media.micOn)}
            >
              {media.micOn ? <Mic size={20} /> : <MicOff size={20} />}
            </RoundButton>
            <RoundButton
              label={media.camOn ? "Turn camera off" : "Turn camera on"}
              off={!media.camOn}
              onClick={() => void media.setCam(!media.camOn)}
            >
              {media.camOn ? <Video size={20} /> : <VideoOff size={20} />}
            </RoundButton>
          </div>
        </div>
        <MediaNote mic={media.micProblem} cam={media.camProblem} />
      </div>

      <div className="flex w-full max-w-[340px] flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Meet</h1>
          <p className="text-slate-500 dark:text-slate-400">Video calls with anyone who has a Dementa account.</p>
        </div>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-600 dark:text-slate-300">Your name in the meeting</span>
          <input
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-base outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/30 dark:border-slate-600 dark:bg-slate-800"
          />
        </label>

        <button
          onClick={() => void startNew()}
          disabled={busy !== null}
          className="flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-4 py-2.5 font-medium text-white hover:bg-teal-700 disabled:opacity-60"
        >
          {busy === "new" ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
          New meeting
        </button>

        <div className="flex items-center gap-3 text-xs uppercase tracking-wide text-slate-400">
          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" /> or join one <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
        </div>

        <form onSubmit={join} className="flex gap-2">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Meeting code"
            aria-label="Meeting code"
            autoFocus={Boolean(startCode)}
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/30 dark:border-slate-600 dark:bg-slate-800"
          />
          <button
            type="submit"
            disabled={busy !== null || !code.trim()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:hover:bg-slate-800"
          >
            {busy === "join" ? <Loader2 size={16} className="animate-spin" /> : <LogIn size={16} />}
            Join
          </button>
        </form>

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/15 dark:text-red-300">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function MediaNote({ mic, cam }: { mic: MediaProblem; cam: MediaProblem }) {
  if (!mic && !cam) return null;
  const what = mic && cam ? "camera or microphone" : cam ? "camera" : "microphone";
  const denied = mic === "denied" || cam === "denied";
  return (
    <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
      {denied
        ? `Meet isn't allowed to use your ${what}. Allow it in the browser's site settings, then turn it on here.`
        : `No ${what} was found. You can still join and use the rest.`}
    </p>
  );
}

// ---- The meeting ----

type Panel = "chat" | "people" | null;

function CallView({ meeting, onEnd }: { meeting: Meeting; onEnd: (message: string) => void }) {
  useWatch(meeting);
  useWatch(meeting.media);
  const media = meeting.media;
  const [panel, setPanel] = useState<Panel>(null);
  const [seenChat, setSeenChat] = useState(0);
  const [copied, setCopied] = useState(false);
  const remotes = meeting.remotes;

  useEffect(() => {
    if (panel === "chat") setSeenChat(meeting.chat.length);
  }, [panel, meeting.chat.length]);

  useEffect(() => {
    if (meeting.status === "lost") onEnd(meeting.error || "The meeting ended.");
  }, [meeting.status, meeting.error, onEnd]);

  const unread = panel === "chat" ? 0 : meeting.chat.filter((m, i) => i >= seenChat && !m.mine).length;

  const copyInvite = async () => {
    const text = `Join my meeting in Dementa Meet.\nMeeting code: ${meeting.code}`;
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const me: TileInfo = {
    id: "me",
    name: `${meeting.name} (you)`,
    stream: media.preview,
    trackId: media.video?.id ?? "",
    mic: media.micOn,
    cam: Boolean(media.video),
    screen: Boolean(media.screen),
    hand: meeting.hand,
    speaking: meeting.speaking.has("me") && media.micOn,
    mine: true,
    connecting: false,
  };
  const others: TileInfo[] = remotes.map((r) => ({
    id: r.id,
    name: r.name,
    stream: r.stream,
    trackId: r.stream.getVideoTracks().map((t) => t.id).join(),
    mic: r.mic,
    cam: r.cam,
    screen: r.screen,
    hand: r.hand,
    speaking: meeting.speaking.has(r.id) && r.mic,
    mine: false,
    connecting: r.link !== "connected",
  }));
  const tiles = [...others, me];
  const sharer = tiles.find((t) => t.screen);

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-100">
      <div className="flex min-h-0 flex-1 gap-3 p-3">
        <div className="relative min-h-0 min-w-0 flex-1">
          {meeting.status === "joining" ? (
            <div className="flex h-full items-center justify-center gap-2 text-slate-300">
              <Loader2 className="animate-spin" /> Joining…
            </div>
          ) : sharer ? (
            <div className="flex h-full min-h-0 gap-3 max-[700px]:flex-col">
              <div className="min-h-0 min-w-0 flex-1">
                <Tile tile={sharer} big />
              </div>
              <div className="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto max-[700px]:h-32 max-[700px]:w-full max-[700px]:flex-row">
                {tiles
                  .filter((t) => t !== sharer)
                  .map((t) => (
                    <div key={t.id} className="aspect-video shrink-0">
                      <Tile tile={t} />
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <Grid tiles={tiles} />
          )}
          {remotes.length === 0 && meeting.status !== "joining" && (
            <div className="absolute left-1/2 top-4 z-10 w-[min(380px,90%)] -translate-x-1/2 rounded-xl bg-slate-800/95 p-4 text-center shadow-xl">
              <p className="font-medium">You&apos;re the only one here</p>
              <p className="mt-1 text-sm text-slate-300">
                Share the code <span className="font-mono font-semibold text-white">{meeting.code}</span> with the people you want to meet.
              </p>
              <button onClick={() => void copyInvite()} className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-teal-600 px-4 py-1.5 text-sm font-medium hover:bg-teal-500">
                {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copied" : "Copy invitation"}
              </button>
            </div>
          )}
          {meeting.status === "reconnecting" && (
            <div className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-amber-500 px-4 py-1.5 text-sm font-medium text-slate-950">
              Reconnecting…
            </div>
          )}
        </div>

        {panel && (
          <aside className="flex w-80 shrink-0 flex-col overflow-hidden rounded-xl bg-white text-slate-900 dark:bg-slate-800 dark:text-slate-100 max-[700px]:w-64">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
              <h2 className="font-semibold">{panel === "chat" ? "Chat" : `People (${tiles.length})`}</h2>
              <button aria-label="Close" onClick={() => setPanel(null)} className="rounded-full p-1 hover:bg-slate-100 dark:hover:bg-slate-700">
                <X size={18} />
              </button>
            </div>
            {panel === "chat" ? (
              <ChatPanel messages={meeting.chat} onSend={(t) => meeting.sendChat(t)} />
            ) : (
              <PeoplePanel tiles={[me, ...others]} onCopy={() => void copyInvite()} copied={copied} />
            )}
          </aside>
        )}
      </div>

      <div className="flex items-center gap-3 px-4 pb-3 pt-1">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-slate-300 max-[640px]:hidden">
          <Clock />
          <span className="text-slate-500">|</span>
          <button onClick={() => void copyInvite()} title="Copy invitation" className="truncate font-mono hover:text-white">
            {meeting.code}
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <RoundButton label={media.micOn ? "Turn microphone off" : "Turn microphone on"} off={!media.micOn} onClick={() => void media.setMic(!media.micOn)}>
            {media.micOn ? <Mic size={20} /> : <MicOff size={20} />}
          </RoundButton>
          <RoundButton label={media.camOn ? "Turn camera off" : "Turn camera on"} off={!media.camOn} onClick={() => void media.setCam(!media.camOn)}>
            {media.camOn ? <Video size={20} /> : <VideoOff size={20} />}
          </RoundButton>
          {typeof navigator !== "undefined" && "getDisplayMedia" in (navigator.mediaDevices ?? {}) && (
            <RoundButton
              label={media.screen ? "Stop sharing your screen" : "Share your screen"}
              active={Boolean(media.screen)}
              onClick={() => (media.screen ? media.stopSharing() : void media.shareScreen())}
            >
              {media.screen ? <MonitorX size={20} /> : <MonitorUp size={20} />}
            </RoundButton>
          )}
          <RoundButton label={meeting.hand ? "Lower your hand" : "Raise your hand"} active={meeting.hand} onClick={() => meeting.setHand(!meeting.hand)}>
            <Hand size={20} />
          </RoundButton>
          <button
            onClick={() => onEnd("You left the meeting")}
            aria-label="Leave the meeting"
            title="Leave the meeting"
            className="flex h-11 w-16 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-500"
          >
            <PhoneOff size={20} />
          </button>
        </div>

        <div className="flex flex-1 items-center justify-end gap-1">
          <PanelButton label="People" active={panel === "people"} onClick={() => setPanel(panel === "people" ? null : "people")}>
            <Users size={20} />
            <span className="ml-1 text-sm">{tiles.length}</span>
          </PanelButton>
          <PanelButton label="Chat" active={panel === "chat"} onClick={() => setPanel(panel === "chat" ? null : "chat")}>
            <MessageSquare size={20} />
            {unread > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-teal-500 px-1 text-[10px] font-bold text-white">
                {unread}
              </span>
            )}
          </PanelButton>
        </div>
      </div>
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, []);
  return <span>{now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>;
}

// ---- Tiles ----

interface TileInfo {
  id: string;
  name: string;
  stream: MediaStream;
  /** Changes when the picture changes (camera ↔ screen), so the video is attached again. */
  trackId: string;
  mic: boolean;
  cam: boolean;
  screen: boolean;
  hand: boolean;
  speaking: boolean;
  mine: boolean;
  connecting: boolean;
}

function Grid({ tiles }: { tiles: TileInfo[] }) {
  const n = tiles.length;
  const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  return (
    <div
      className="grid h-full gap-3"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
    >
      {tiles.map((t) => (
        <Tile key={t.id} tile={t} />
      ))}
    </div>
  );
}

function Tile({ tile, big = false }: { tile: TileInfo; big?: boolean }) {
  const showVideo = tile.cam && tile.trackId;
  return (
    <div
      className={`relative h-full w-full overflow-hidden rounded-xl bg-slate-800 ring-offset-2 ring-offset-slate-950 transition-shadow ${
        tile.speaking ? "ring-[3px] ring-teal-400" : ""
      }`}
    >
      {/* Always there, even with the camera off, so their voice keeps playing. */}
      <VideoOf
        stream={tile.stream}
        trackId={tile.trackId}
        muted={tile.mine}
        mirror={tile.mine && !tile.screen}
        fit={tile.screen || big ? "contain" : "cover"}
        hidden={!showVideo}
      />
      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Avatar name={tile.name} size={big ? 120 : 72} />
        </div>
      )}
      {tile.connecting && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-900/60 text-sm text-slate-200">
          <Loader2 size={16} className="animate-spin" /> Connecting…
        </div>
      )}
      {tile.hand && (
        <div className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-amber-400 px-2.5 py-1 text-xs font-semibold text-slate-900">
          <Hand size={14} /> Hand raised
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-sm">
        {!tile.mic && <MicOff size={14} className="shrink-0 text-red-400" />}
        <span className="truncate">{tile.screen ? `${tile.name} · presenting` : tile.name}</span>
      </div>
    </div>
  );
}

function VideoOf({
  stream,
  trackId,
  muted,
  mirror = false,
  fit = "cover",
  hidden = false,
}: {
  stream: MediaStream;
  trackId: string;
  muted: boolean;
  mirror?: boolean;
  fit?: "cover" | "contain";
  hidden?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.play().catch(() => {});
  }, [stream, trackId]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className={`absolute inset-0 h-full w-full ${fit === "cover" ? "object-cover" : "object-contain"} ${mirror ? "-scale-x-100" : ""} ${
        hidden ? "opacity-0" : ""
      }`}
    />
  );
}

const AVATAR_COLOURS = ["#0d9488", "#2563eb", "#7c3aed", "#db2777", "#ea580c", "#16a34a", "#0891b2", "#9333ea"];

function Avatar({ name, size }: { name: string; size: number }) {
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return (
    <div
      className="flex items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.42, background: AVATAR_COLOURS[Math.abs(hash) % AVATAR_COLOURS.length] }}
    >
      {letter}
    </div>
  );
}

// ---- Buttons and panels ----

function RoundButton({
  label,
  off = false,
  active = false,
  onClick,
  children,
}: {
  label: string;
  off?: boolean;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      aria-pressed={active || off}
      onClick={onClick}
      className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
        off ? "bg-red-600 text-white hover:bg-red-500" : active ? "bg-teal-400 text-slate-950 hover:bg-teal-300" : "bg-slate-700/90 text-white hover:bg-slate-600"
      }`}
    >
      {children}
    </button>
  );
}

function PanelButton({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={`relative flex h-10 items-center rounded-full px-3 ${active ? "bg-teal-400/20 text-teal-300" : "text-slate-200 hover:bg-slate-800"}`}
    >
      {children}
    </button>
  );
}

function ChatPanel({ messages, onSend }: { messages: ChatMessage[]; onSend: (text: string) => void }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    onSend(text);
    setText("");
  };
  return (
    <>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {messages.length === 0 && (
          <p className="rounded-lg bg-slate-100 p-3 text-sm text-slate-600 dark:bg-slate-700/60 dark:text-slate-300">
            Messages are seen by everyone in the meeting while they&apos;re here, and aren&apos;t kept after it ends.
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id}>
            <div className="flex items-baseline gap-2 text-xs">
              <span className="font-semibold text-slate-800 dark:text-slate-100">{m.mine ? "You" : m.name}</span>
              <span className="text-slate-400">{new Date(m.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="flex gap-2 border-t border-slate-200 p-3 dark:border-slate-700">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Send a message"
          aria-label="Message"
          maxLength={2000}
          className="min-w-0 flex-1 rounded-full bg-slate-100 px-4 py-2 text-sm outline-none focus:ring-2 focus:ring-teal-500/40 dark:bg-slate-700"
        />
        <button type="submit" aria-label="Send" disabled={!text.trim()} className="rounded-full p-2 text-teal-600 hover:bg-teal-50 disabled:opacity-40 dark:text-teal-300 dark:hover:bg-slate-700">
          <Send size={18} />
        </button>
      </form>
    </>
  );
}

function PeoplePanel({ tiles, onCopy, copied }: { tiles: TileInfo[]; onCopy: () => void; copied: boolean }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <button
        onClick={onCopy}
        className="mb-3 flex w-full items-center justify-center gap-2 rounded-lg bg-teal-600 px-3 py-2 text-sm font-medium text-white hover:bg-teal-700"
      >
        {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Invitation copied" : "Copy invitation"}
      </button>
      <ul className="space-y-1">
        {tiles.map((t) => (
          <li key={t.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-700/60">
            <Avatar name={t.name} size={32} />
            <span className="min-w-0 flex-1 truncate text-sm">{t.name}</span>
            {t.hand && <Hand size={16} className="text-amber-500" />}
            {t.screen && <MonitorUp size={16} className="text-teal-500" />}
            {t.mic ? <Mic size={16} className="text-slate-400" /> : <MicOff size={16} className="text-red-500" />}
          </li>
        ))}
      </ul>
    </div>
  );
}
