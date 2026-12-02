"use client";

// Whiteboard: a board for teaching and explaining. Pens and a highlighter that follow a stylus's
// pressure, shapes, text and pictures on pages that pan and zoom; plain, lined, squared, dotted
// or chalkboard paper; a laser pointer for showing; and Present to fill the screen.

import {
  ArrowUpRight,
  Camera,
  Circle,
  CircleDot,
  Copy,
  Download,
  Ellipsis,
  Eraser,
  FilePlus2,
  FolderOpen,
  Hand,
  Highlighter,
  ImagePlus,
  LayoutGrid,
  Loader2,
  Maximize,
  Minimize,
  Minus,
  MousePointer2,
  Pen,
  Plus,
  Redo2,
  Save,
  Scan,
  ScanText,
  Slash,
  Spline,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { cloud, CloudError, parentPath } from "../cloud";
import { ContextMenu, menuAt, type MenuEntry, type OpenMenu } from "../ContextMenu";
import { MenuButton, MenuItem } from "../docs/ribbon/parts";
import { FileDialog } from "../docs/FileDialog";
import { useAirPen, type AirHand, type AirStatus } from "./airPen";
import { applyView, drawBackground, drawItem, drawPageFitted, inkOn, pageToPng, type View } from "./draw";
import {
  BACKGROUNDS,
  boardFromFile,
  boardToFile,
  boundsOf,
  boxesMeet,
  copyItem,
  FILE_EXTENSION,
  FILE_TYPE,
  hits,
  isDark,
  measureText,
  moveItem,
  newBoard,
  newId,
  newPage,
  pageBounds,
  TEXT_FONT,
  TEXT_LINE,
  type Background,
  type Board,
  type Box,
  type InkPoint,
  type Item,
  type Page,
  type ShapeKind,
  type Stroke,
} from "./model";

/** Ask the Whiteboard to open a board from Dementa Cloud. Change `nonce` to ask again. */
export interface WhiteboardRequest {
  path: string;
  nonce: number;
}

type Tool = "select" | "pen" | "highlighter" | "eraser" | ShapeKind | "text" | "laser" | "hand";

const TOOLS: { id: Tool; label: string; icon: LucideIcon; key: string }[] = [
  { id: "select", label: "Select", icon: MousePointer2, key: "V" },
  { id: "pen", label: "Pen", icon: Pen, key: "P" },
  { id: "highlighter", label: "Highlighter", icon: Highlighter, key: "H" },
  { id: "eraser", label: "Eraser", icon: Eraser, key: "E" },
  { id: "line", label: "Line", icon: Slash, key: "L" },
  { id: "arrow", label: "Arrow", icon: ArrowUpRight, key: "A" },
  { id: "rect", label: "Rectangle", icon: Square, key: "R" },
  { id: "ellipse", label: "Ellipse", icon: Circle, key: "O" },
  { id: "text", label: "Text", icon: Type, key: "T" },
  { id: "laser", label: "Laser pointer", icon: CircleDot, key: "K" },
  { id: "hand", label: "Move the board (or hold Space)", icon: Hand, key: "" },
];

const INKS = [
  { name: "Black", value: "#1f2937" },
  { name: "Blue", value: "#2563eb" },
  { name: "Red", value: "#dc2626" },
  { name: "Green", value: "#16a34a" },
  { name: "Orange", value: "#ea580c" },
  { name: "Purple", value: "#9333ea" },
];
const HIGHLIGHTS = [
  { name: "Yellow", value: "#facc15" },
  { name: "Green", value: "#4ade80" },
  { name: "Pink", value: "#f472b6" },
  { name: "Blue", value: "#60a5fa" },
];
const PEN_SIZES = [2, 4, 8, 14];
const TEXT_SIZES = [20, 32, 48, 72];
const SIZE_NAMES = ["Fine", "Medium", "Thick", "Extra thick"];

/** How much the pen evens out a shaky hand: each new point moves only part of the way toward
 *  where the pointer is, so wobbles are ironed out (more smoothing trails a little further behind). */
const SMOOTHING = [
  { name: "Off", follow: 1 },
  { name: "Low", follow: 0.6 },
  { name: "Medium", follow: 0.35 },
  { name: "High", follow: 0.18 },
] as const;
const SMOOTHING_KEY = "dementa.whiteboard.smoothing";

function readSmoothing(): number {
  try {
    const saved = localStorage.getItem(SMOOTHING_KEY);
    const level = saved === null ? NaN : Number(saved);
    return Number.isInteger(level) && level >= 0 && level < SMOOTHING.length ? level : 1;
  } catch {
    return 1;
  }
}

/**
 * Adds the point the pointer is at to a line being drawn, smoothed by `follow` (1 = exactly where
 * the pointer is). Points closer than `minGap` to the last one are skipped.
 */
function followPoint(points: InkPoint[], to: InkPoint, follow: number, minGap: number) {
  const last = points[points.length - 1];
  const x = last[0] + (to[0] - last[0]) * follow,
    y = last[1] + (to[1] - last[1]) * follow;
  if (Math.hypot(x - last[0], y - last[1]) < minGap) return;
  points.push([x, y, to[2]]);
}

/** When the pen lifts, the smoothed line catches up with where the pointer stopped, on a curve. */
function catchUp(points: InkPoint[], to: InkPoint | null, follow: number, minGap: number) {
  if (!to || follow >= 1) return;
  for (let i = 0; i < 40; i++) {
    const last = points[points.length - 1];
    if (Math.hypot(to[0] - last[0], to[1] - last[1]) < minGap * 2) break;
    followPoint(points, to, Math.max(follow, 0.3), minGap);
  }
  const last = points[points.length - 1];
  if (Math.hypot(to[0] - last[0], to[1] - last[1]) >= minGap) points.push(to);
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
/** How far (in screen pixels) the eraser reaches around the pointer. */
const ERASER_REACH = 10;
/** How long the laser pointer's trail takes to fade (ms). */
const LASER_FADE = 900;
const UNTITLED = "Untitled board";
const DRAFT_KEY = "dementa-os:whiteboard-draft";
const BOARD_FILE = /\.board$/i;
const HISTORY_LIMIT = 100;

const errorText = (err: unknown) => (err instanceof CloudError || err instanceof Error ? err.message : String(err));
const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(BOARD_FILE, "");
const clampZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

type Gesture =
  | { kind: "draw" }
  | { kind: "erase" }
  | { kind: "shape"; x: number; y: number }
  | {
      kind: "move";
      x: number;
      y: number;
      dx: number;
      dy: number;
      moved: boolean;
    }
  | { kind: "marquee"; x: number; y: number; box: Box; add: boolean }
  | { kind: "pan"; sx: number; sy: number; view: View }
  | { kind: "pinch"; dist: number; mx: number; my: number; view: View }
  | { kind: "laser" };

interface TextEdit {
  /** The text item being changed, or none for new text. */
  id?: string;
  x: number;
  y: number;
  text: string;
  color: string;
  size: number;
}

interface Draft {
  board: Board;
  path: string | null;
  title: string;
  dirty: boolean;
  pageIndex: number;
}

function readDraft(): Draft | null {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as (Draft & { board: unknown }) | null;
    if (!saved?.board) return null;
    return {
      ...saved,
      board: boardFromFile(boardToFile(saved.board as Board)),
    };
  } catch {
    return null;
  }
}

export function WhiteboardApp({ request }: { request?: WhiteboardRequest | null }) {
  const [draft] = useState(readDraft);
  const [board, setBoard] = useState<Board>(() => draft?.board ?? newBoard());
  const [pageIndex, setPageIndex] = useState(() => Math.min(draft?.pageIndex ?? 0, (draft?.board.pages.length ?? 1) - 1));
  const [path, setPath] = useState<string | null>(draft?.path ?? null);
  const [title, setTitle] = useState(draft?.title ?? UNTITLED);
  const [dirty, setDirty] = useState(draft?.dirty ?? false);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{
    text: string;
    error?: boolean;
  } | null>(null);
  const [dialog, setDialog] = useState<"open" | "save" | null>(null);
  /** "Save changes?" before something replaces an unsaved board. */
  const [ask, setAsk] = useState<(() => void) | null>(null);
  const afterSave = useRef<(() => void) | null>(null);

  const [tool, setTool] = useState<Tool>("pen");
  const [ink, setInk] = useState(INKS[0].value);
  const [highlight, setHighlight] = useState(HIGHLIGHTS[0].value);
  const [sizeIndex, setSizeIndex] = useState(1);
  const [smoothing, setSmoothingState] = useState(readSmoothing);
  const setSmoothing = (level: number) => {
    setSmoothingState(level);
    try {
      localStorage.setItem(SMOOTHING_KEY, String(level));
    } catch {
      // Not remembered next time; it still works now.
    }
  };
  /** Where the pointer really is while drawing, ahead of the smoothed line. */
  const rawPen = useRef<InkPoint | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, z: 1 });
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<TextEdit | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [presenting, setPresenting] = useState(false);
  /** Present when the browser can't fill the screen with one element (iPhone): cover the OS instead. */
  const [covering, setCovering] = useState(false);

  const page = board.pages[pageIndex] ?? board.pages[0];
  // Air pen: writing with a hand in front of the camera (see airPen.ts).
  const [airOn, setAirOn] = useState(false);
  const airVideo = useRef<HTMLVideoElement>(null);
  const airBones = useRef<HTMLCanvasElement>(null);
  /** Where the hand points, in screen pixels over the board, and whether it's writing. */
  const airCursor = useRef<{ x: number; y: number; down: boolean } | null>(null);
  /** The line the hand is writing now; kept apart from the mouse's, so both can draw at once. */
  const airLive = useRef<Stroke | null>(null);
  /** Lines written with the air pen and not yet turned into text, for "Convert writing". */
  const [airStrokes, setAirStrokes] = useState<string[]>([]);
  const [converting, setConverting] = useState(false);

  const undoStack = useRef<Board[]>([]);
  const redoStack = useRef<Board[]>([]);
  const clip = useRef<Item[]>([]);

  const rootRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const size = useRef({ w: 0, h: 0, dpr: 1 });

  // What the canvas draws, kept in refs so live drawing doesn't wait for React.
  const gesture = useRef<Gesture | null>(null);
  const live = useRef<Item | null>(null);
  const erasing = useRef(new Set<string>());
  const laser = useRef<{ x: number; y: number; t: number }[]>([]);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  /** Once a stylus has been used, fingers only move the board: a resting palm doesn't draw. */
  const penSeen = useRef(false);
  const space = useRef(false);
  const lastTap = useRef<{ t: number; id: string } | null>(null);

  const scene = useRef({ page, view, selected, editingId: editing?.id });
  scene.current = { page, view, selected, editingId: editing?.id };
  const viewRef = useRef(view);
  viewRef.current = view;

  const color = tool === "highlighter" ? highlight : ink;
  const penSize = PEN_SIZES[sizeIndex];
  const textSize = TEXT_SIZES[sizeIndex];

  // ---- Drawing the canvas ----

  const frame = useRef(0);
  const draw = useCallback(() => {
    frame.current = 0;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { w, h, dpr } = size.current;
    const { page, view, selected, editingId } = scene.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBackground(ctx, page.background, view, w, h);
    applyView(ctx, view, dpr);

    const g = gesture.current;
    const shift = g?.kind === "move" ? { dx: g.dx, dy: g.dy } : null;
    const chosen = new Set(selected);
    for (const item of page.items) {
      if (item.id === editingId) continue;
      const shown = shift && chosen.has(item.id) ? moveItem(item, shift.dx, shift.dy) : item;
      if (erasing.current.has(item.id)) {
        ctx.save();
        ctx.globalAlpha = 0.2;
        drawItem(ctx, shown, page.background, requestDraw);
        ctx.restore();
      } else drawItem(ctx, shown, page.background, requestDraw);
    }
    if (live.current) drawItem(ctx, live.current, page.background);
    if (airLive.current) drawItem(ctx, airLive.current, page.background);

    // Selection: a dashed box around each chosen item.
    const px = 1 / view.z;
    ctx.save();
    ctx.lineWidth = px * 1.5;
    ctx.setLineDash([px * 5, px * 4]);
    ctx.strokeStyle = isDark(page.background) ? "#93c5fd" : "#2563eb";
    for (const item of page.items) {
      if (!chosen.has(item.id) || item.id === editingId) continue;
      const b = boundsOf(shift ? moveItem(item, shift.dx, shift.dy) : item);
      ctx.strokeRect(b.x - px * 4, b.y - px * 4, b.w + px * 8, b.h + px * 8);
    }
    if (g?.kind === "marquee") {
      ctx.fillStyle = "rgba(37,99,235,0.08)";
      ctx.fillRect(g.box.x, g.box.y, g.box.w, g.box.h);
      ctx.strokeRect(g.box.x, g.box.y, g.box.w, g.box.h);
    }
    ctx.restore();

    // The laser pointer's glowing trail, fading from its tail.
    const now = performance.now();
    const trail = (laser.current = laser.current.filter((p) => now - p.t < LASER_FADE));
    if (trail.length) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.shadowColor = "#ef4444";
      ctx.shadowBlur = 12;
      for (let i = 1; i < trail.length; i++) {
        ctx.globalAlpha = Math.max(0, 1 - (now - trail[i].t) / LASER_FADE);
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 5 * px;
        ctx.beginPath();
        ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
        ctx.lineTo(trail[i].x, trail[i].y);
        ctx.stroke();
      }
      const tip = trail[trail.length - 1];
      ctx.globalAlpha = Math.max(0, 1 - (now - tip.t) / LASER_FADE);
      ctx.fillStyle = "#fecaca";
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, 4 * px, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      requestDraw();
    }

    // The air pen's cursor: a ring while the hand hovers, a filled dot while it writes.
    const hand = airCursor.current;
    if (hand) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineWidth = 2;
      ctx.strokeStyle = hand.down ? "#0d9488" : isDark(page.background) ? "#e2e8f0" : "#475569";
      ctx.fillStyle = "rgba(20,184,166,0.4)";
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, hand.down ? 6 : 10, 0, Math.PI * 2);
      if (hand.down) ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- requestDraw only schedules this
  }, []);

  function requestDraw() {
    if (!frame.current) frame.current = window.requestAnimationFrame(draw);
  }

  // Redraw after every change to the board, page, view or selection.
  useEffect(() => requestDraw());

  // Keep the canvas as big as its box, sharp on high-density screens.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth,
        h = wrap.clientHeight;
      size.current = { w, h, dpr };
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      draw();
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [draw]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // ---- Changing the board (each change can be undone) ----

  const boardRef = useRef(board);
  boardRef.current = board;

  const commit = useCallback((next: Board) => {
    undoStack.current.push(boardRef.current);
    if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    boardRef.current = next;
    setBoard(next);
    setDirty(true);
  }, []);

  const pageRef = useRef(pageIndex);
  pageRef.current = pageIndex;

  /** Changes the open page's items. */
  const changeItems = useCallback(
    (fn: (items: Item[]) => Item[]) => {
      const b = boardRef.current;
      const i = Math.min(pageRef.current, b.pages.length - 1);
      commit({
        pages: b.pages.map((p, n) => (n === i ? { ...p, items: fn(p.items) } : p)),
      });
    },
    [commit],
  );

  function undo() {
    const prev = undoStack.current.pop();
    if (!prev) return;
    redoStack.current.push(boardRef.current);
    setBoard(prev);
    setPageIndex((i) => Math.min(i, prev.pages.length - 1));
    setSelected([]);
    setDirty(true);
  }

  function redo() {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(boardRef.current);
    setBoard(next);
    setPageIndex((i) => Math.min(i, next.pages.length - 1));
    setSelected([]);
    setDirty(true);
  }

  // ---- Where things are ----

  function toBoard(clientX: number, clientY: number) {
    const r = canvasRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return {
      x: (clientX - r.left) / v.z + v.x,
      y: (clientY - r.top) / v.z + v.y,
    };
  }

  /** Zooms to `z`, keeping the board point under the screen point (sx, sy) where it is. */
  const zoomAt = useCallback((z: number, sx?: number, sy?: number) => {
    setView((v) => {
      const to = clampZoom(z);
      const x = sx ?? size.current.w / 2,
        y = sy ?? size.current.h / 2;
      const bx = x / v.z + v.x,
        by = y / v.z + v.y;
      return { x: bx - x / to, y: by - y / to, z: to };
    });
  }, []);

  /** Shows everything on the page, or 100% at the start when it's empty. */
  const fitPage = useCallback((p: Page = scene.current.page) => {
    const box = pageBounds(p.items);
    const { w, h } = size.current;
    if (!box || !w || !h) return setView({ x: 0, y: 0, z: 1 });
    const z = clampZoom(Math.min(1.5, (w - 80) / Math.max(box.w, 1), (h - 80) / Math.max(box.h, 1)));
    setView({
      x: box.x + box.w / 2 - w / 2 / z,
      y: box.y + box.h / 2 - h / 2 / z,
      z,
    });
  }, []);

  function itemAt(x: number, y: number): Item | null {
    const reach = 6 / viewRef.current.z;
    const items = scene.current.page.items;
    for (let i = items.length - 1; i >= 0; i--) if (hits(items[i], x, y, reach)) return items[i];
    return null;
  }

  // ---- Pointer: drawing, erasing, shapes, selecting, moving the board ----

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (e.button === 2) return;
    // No text selection, no stray focus: the board handles the press itself.
    e.preventDefault();
    setMenu(null);
    const canvas = e.currentTarget;
    canvas.setPointerCapture(e.pointerId);
    const r = canvas.getBoundingClientRect();
    pointers.current.set(e.pointerId, {
      x: e.clientX - r.left,
      y: e.clientY - r.top,
      type: e.pointerType,
    });
    if (e.pointerType === "pen") penSeen.current = true;

    if (editing) commitText();
    if (tool !== "text") rootRef.current?.focus({ preventScroll: true });

    // A second finger: pinch to zoom and pan (and drop whatever the first finger started).
    const touches = [...pointers.current.values()].filter((p) => p.type === "touch");
    if (e.pointerType === "touch" && touches.length === 2) {
      cancelGesture();
      const [a, b] = touches;
      gesture.current = {
        kind: "pinch",
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        mx: (a.x + b.x) / 2,
        my: (a.y + b.y) / 2,
        view: viewRef.current,
      };
      return;
    }
    if (pointers.current.size > 1) return;

    const at = toBoard(e.clientX, e.clientY);
    const pressure = e.pointerType === "pen" ? e.pressure || 0.5 : 0.5;
    const panning = tool === "hand" || space.current || e.button === 1 || (e.pointerType === "touch" && penSeen.current);
    if (panning) {
      gesture.current = {
        kind: "pan",
        sx: e.clientX,
        sy: e.clientY,
        view: viewRef.current,
      };
      return;
    }
    // A stylus's eraser end (or its eraser button) always erases.
    const eraserEnd = e.pointerType === "pen" && (e.buttons & 32) !== 0;
    const t: Tool = eraserEnd ? "eraser" : tool;

    if (t === "pen" || t === "highlighter") {
      live.current = {
        type: "stroke",
        id: newId(),
        pen: t,
        points: [[at.x, at.y, pressure]],
        color,
        size: penSize,
      };
      rawPen.current = [at.x, at.y, pressure];
      gesture.current = { kind: "draw" };
    } else if (t === "eraser") {
      erasing.current = new Set();
      gesture.current = { kind: "erase" };
      eraseAt(at.x, at.y);
    } else if (t === "line" || t === "arrow" || t === "rect" || t === "ellipse") {
      live.current = {
        type: "shape",
        id: newId(),
        shape: t,
        x1: at.x,
        y1: at.y,
        x2: at.x,
        y2: at.y,
        color: ink,
        size: penSize,
      };
      gesture.current = { kind: "shape", x: at.x, y: at.y };
    } else if (t === "laser") {
      laser.current.push({ ...at, t: performance.now() });
      gesture.current = { kind: "laser" };
    } else if (t === "text") {
      const hit = itemAt(at.x, at.y);
      if (hit?.type === "text") editText(hit);
      else
        setEditing({
          x: at.x,
          y: at.y - textSize * 0.6,
          text: "",
          color: ink,
          size: textSize,
        });
    } else if (t === "select") {
      const hit = itemAt(at.x, at.y);
      // Tapping text twice edits it (a double-click, on a touch screen too).
      const now = performance.now();
      if (hit?.type === "text" && lastTap.current?.id === hit.id && now - lastTap.current.t < 400) {
        lastTap.current = null;
        editText(hit);
        return;
      }
      lastTap.current = hit ? { t: now, id: hit.id } : null;
      if (hit) {
        let next = selected;
        if (e.shiftKey) next = selected.includes(hit.id) ? selected.filter((id) => id !== hit.id) : [...selected, hit.id];
        else if (!selected.includes(hit.id)) next = [hit.id];
        setSelected(next);
        scene.current.selected = next;
        gesture.current = {
          kind: "move",
          x: at.x,
          y: at.y,
          dx: 0,
          dy: 0,
          moved: false,
        };
      } else {
        if (!e.shiftKey) setSelected([]);
        gesture.current = {
          kind: "marquee",
          x: at.x,
          y: at.y,
          box: { x: at.x, y: at.y, w: 0, h: 0 },
          add: e.shiftKey,
        };
      }
    }
    requestDraw();
  }

  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    if (pointers.current.has(e.pointerId))
      pointers.current.set(e.pointerId, {
        x: e.clientX - r.left,
        y: e.clientY - r.top,
        type: e.pointerType,
      });
    const g = gesture.current;
    if (!g) return;

    if (g.kind === "pinch") {
      const touches = [...pointers.current.values()].filter((p) => p.type === "touch");
      if (touches.length < 2) return;
      const [a, b] = touches;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2,
        my = (a.y + b.y) / 2;
      const v = g.view;
      const z = clampZoom(v.z * (dist / Math.max(g.dist, 1)));
      const bx = g.mx / v.z + v.x,
        by = g.my / v.z + v.y;
      setView({ x: bx - mx / z, y: by - my / z, z });
      return;
    }
    if (g.kind === "pan") {
      setView({
        ...g.view,
        x: g.view.x - (e.clientX - g.sx) / g.view.z,
        y: g.view.y - (e.clientY - g.sy) / g.view.z,
      });
      return;
    }

    // Every point the pointer passed through since the last event, for smooth fast lines.
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [];
    const samples = events.length ? events : [e.nativeEvent];

    if (g.kind === "draw" && live.current?.type === "stroke") {
      const pts = live.current.points;
      const minGap = 0.75 / viewRef.current.z;
      const follow = SMOOTHING[smoothing].follow;
      for (const s of samples) {
        const at = toBoard(s.clientX, s.clientY);
        const to: InkPoint = [at.x, at.y, s.pointerType === "pen" ? s.pressure || 0.5 : 0.5];
        rawPen.current = to;
        followPoint(pts, to, follow, minGap);
      }
    } else if (g.kind === "erase") {
      for (const s of samples) {
        const at = toBoard(s.clientX, s.clientY);
        eraseAt(at.x, at.y);
      }
    } else if (g.kind === "shape" && live.current?.type === "shape") {
      const at = toBoard(e.clientX, e.clientY);
      const s = live.current;
      let x2 = at.x,
        y2 = at.y;
      if (e.shiftKey) {
        if (s.shape === "rect" || s.shape === "ellipse") {
          // Shift: a square or a circle.
          const side = Math.max(Math.abs(x2 - g.x), Math.abs(y2 - g.y));
          x2 = g.x + Math.sign(x2 - g.x || 1) * side;
          y2 = g.y + Math.sign(y2 - g.y || 1) * side;
        } else {
          // Shift: lines go in steps of 15°.
          const angle = Math.round(Math.atan2(y2 - g.y, x2 - g.x) / (Math.PI / 12)) * (Math.PI / 12);
          const len = Math.hypot(x2 - g.x, y2 - g.y);
          x2 = g.x + Math.cos(angle) * len;
          y2 = g.y + Math.sin(angle) * len;
        }
      }
      live.current = { ...s, x2, y2 };
    } else if (g.kind === "move") {
      const at = toBoard(e.clientX, e.clientY);
      g.dx = at.x - g.x;
      g.dy = at.y - g.y;
      g.moved ||= Math.hypot(g.dx, g.dy) * viewRef.current.z > 3;
    } else if (g.kind === "marquee") {
      const at = toBoard(e.clientX, e.clientY);
      g.box = {
        x: Math.min(g.x, at.x),
        y: Math.min(g.y, at.y),
        w: Math.abs(at.x - g.x),
        h: Math.abs(at.y - g.y),
      };
    } else if (g.kind === "laser") {
      for (const s of samples)
        laser.current.push({
          ...toBoard(s.clientX, s.clientY),
          t: performance.now(),
        });
    }
    requestDraw();
  }

  function onPointerUp(e: ReactPointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    // Lifting one finger of a pinch leaves the board where it is; the other finger does nothing.
    if (g.kind === "pinch") {
      if (pointers.current.size === 0) gesture.current = null;
      return;
    }
    gesture.current = null;

    if (g.kind === "draw" && live.current) {
      const stroke = live.current;
      live.current = null;
      if (stroke.type === "stroke") catchUp(stroke.points, rawPen.current, SMOOTHING[smoothing].follow, 0.75 / viewRef.current.z);
      rawPen.current = null;
      changeItems((items) => [...items, stroke]);
    } else if (g.kind === "erase") {
      const gone = erasing.current;
      erasing.current = new Set();
      if (gone.size) {
        changeItems((items) => items.filter((i) => !gone.has(i.id)));
        setSelected((s) => s.filter((id) => !gone.has(id)));
      }
    } else if (g.kind === "shape" && live.current?.type === "shape") {
      const s = live.current;
      live.current = null;
      // A tap without dragging isn't a shape.
      if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * viewRef.current.z > 3) changeItems((items) => [...items, s]);
    } else if (g.kind === "move" && g.moved) {
      const chosen = new Set(scene.current.selected);
      changeItems((items) => items.map((i) => (chosen.has(i.id) ? moveItem(i, g.dx, g.dy) : i)));
    } else if (g.kind === "marquee") {
      const inside = scene.current.page.items.filter((i) => boxesMeet(boundsOf(i), g.box)).map((i) => i.id);
      setSelected((s) => (g.add ? [...new Set([...s, ...inside])] : inside));
    }
    requestDraw();
  }

  function cancelGesture() {
    gesture.current = null;
    live.current = null;
    erasing.current = new Set();
    requestDraw();
  }

  function eraseAt(x: number, y: number) {
    const reach = ERASER_REACH / viewRef.current.z;
    for (const item of scene.current.page.items) if (!erasing.current.has(item.id) && hits(item, x, y, reach)) erasing.current.add(item.id);
  }

  // The mouse wheel moves the board; Ctrl (or a trackpad pinch) zooms.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(viewRef.current.z * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else
        setView((v) => ({
          ...v,
          x: v.x + e.deltaX / v.z,
          y: v.y + e.deltaY / v.z,
        }));
    };
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => canvas.removeEventListener("wheel", wheel);
  }, [zoomAt]);

  // ---- Text ----

  function editText(item: Extract<Item, { type: "text" }>) {
    setSelected([]);
    setEditing({
      id: item.id,
      x: item.x,
      y: item.y,
      text: item.text,
      color: item.color,
      size: item.size,
    });
  }

  const editingRef = useRef(editing);
  editingRef.current = editing;

  function commitText() {
    const t = editingRef.current;
    if (!t) return;
    editingRef.current = null;
    setEditing(null);
    const text = t.text.replace(/\s+$/, "");
    const { w, h } = measureText(text, t.size);
    if (t.id) {
      const id = t.id;
      const before = scene.current.page.items.find((i) => i.id === id);
      if (before?.type === "text" && before.text === text) return;
      changeItems((items) => (text ? items.map((i) => (i.id === id ? { ...i, text, w, h } : i)) : items.filter((i) => i.id !== id)));
    } else if (text) {
      changeItems((items) => [
        ...items,
        {
          type: "text",
          id: newId(),
          x: t.x,
          y: t.y,
          text,
          color: t.color,
          size: t.size,
          w,
          h,
        },
      ]);
    }
    rootRef.current?.focus({ preventScroll: true });
  }

  // ---- Pictures ----

  async function addPicture(file: File) {
    if (!file.type.startsWith("image/")) return setStatus({ text: "That isn't a picture.", error: true });
    try {
      const { src, w, h } = await shrinkPicture(file);
      const v = viewRef.current;
      const { w: sw, h: sh } = size.current;
      // As big as it is, but no more than most of the view.
      const k = Math.min(1, (sw * 0.6) / v.z / w, (sh * 0.6) / v.z / h);
      const cx = v.x + sw / 2 / v.z,
        cy = v.y + sh / 2 / v.z;
      const item: Item = {
        type: "image",
        id: newId(),
        x: cx - (w * k) / 2,
        y: cy - (h * k) / 2,
        w: w * k,
        h: h * k,
        src,
      };
      changeItems((items) => [...items, item]);
      setTool("select");
      setSelected([item.id]);
    } catch {
      setStatus({ text: "That picture couldn't be opened.", error: true });
    }
  }

  // ---- Selection: copy, paste, delete, order ----

  const chosenItems = () => scene.current.page.items.filter((i) => selected.includes(i.id));

  function deleteSelected() {
    if (!selected.length) return;
    const gone = new Set(selected);
    changeItems((items) => items.filter((i) => !gone.has(i.id)));
    setSelected([]);
  }

  function pasteItems(items: Item[]) {
    if (!items.length) return;
    const copies = items.map((i) => copyItem(i));
    changeItems((all) => [...all, ...copies]);
    setTool("select");
    setSelected(copies.map((i) => i.id));
    clip.current = copies;
  }

  function reorder(toFront: boolean) {
    const chosen = new Set(selected);
    changeItems((items) => {
      const picked = items.filter((i) => chosen.has(i.id));
      const rest = items.filter((i) => !chosen.has(i.id));
      return toFront ? [...rest, ...picked] : [...picked, ...rest];
    });
  }

  function onCopy(e: ClipboardEvent, cut = false) {
    if (editing || isTyping(e.target)) return;
    const items = chosenItems();
    if (!items.length) return;
    e.preventDefault();
    clip.current = items;
    if (cut) deleteSelected();
  }

  function onPaste(e: ClipboardEvent) {
    if (editing || isTyping(e.target)) return;
    const picture = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (picture) {
      e.preventDefault();
      addPicture(picture);
    } else if (clip.current.length) {
      e.preventDefault();
      pasteItems(clip.current);
    }
  }

  // ---- Pages ----

  function goToPage(i: number) {
    if (editing) commitText();
    cancelGesture();
    setSelected([]);
    setPageIndex(i);
    const p = boardRef.current.pages[i];
    if (p) window.requestAnimationFrame(() => fitPage(p));
  }

  function addPage() {
    const b = boardRef.current;
    const at = pageRef.current + 1;
    commit({
      pages: [...b.pages.slice(0, at), newPage(b.pages[pageRef.current]?.background), ...b.pages.slice(at)],
    });
    goToPage(at);
  }

  function duplicatePage(i: number) {
    const b = boardRef.current;
    const copy: Page = {
      id: newId(),
      background: b.pages[i].background,
      items: b.pages[i].items.map((it) => copyItem(it, 0)),
    };
    commit({
      pages: [...b.pages.slice(0, i + 1), copy, ...b.pages.slice(i + 1)],
    });
    goToPage(i + 1);
  }

  function deletePage(i: number) {
    const b = boardRef.current;
    if (b.pages.length === 1) return changeItems(() => []);
    commit({ pages: b.pages.filter((_, n) => n !== i) });
    goToPage(Math.max(0, Math.min(i, b.pages.length - 2)));
  }

  function movePage(i: number, by: number) {
    const b = boardRef.current;
    const to = i + by;
    if (to < 0 || to >= b.pages.length) return;
    const pages = [...b.pages];
    [pages[i], pages[to]] = [pages[to], pages[i]];
    commit({ pages });
    setPageIndex(to);
  }

  function setBackground(background: Background) {
    const b = boardRef.current;
    commit({
      pages: b.pages.map((p, n) => (n === pageRef.current ? { ...p, background } : p)),
    });
  }

  const pageMenu = (i: number): MenuEntry[] => [
    { label: "New page", icon: Plus, onSelect: addPage },
    { label: "Duplicate page", icon: Copy, onSelect: () => duplicatePage(i) },
    { label: "Move left", onSelect: () => movePage(i, -1), disabled: i === 0 },
    {
      label: "Move right",
      onSelect: () => movePage(i, 1),
      disabled: i === board.pages.length - 1,
    },
    "divider",
    {
      label: board.pages.length === 1 ? "Clear page" : "Delete page",
      icon: Trash2,
      danger: true,
      onSelect: () => deletePage(i),
    },
  ];

  // ---- Air pen and reading handwriting ----

  const airStatus = useAirPen(airOn, airVideo, onAirHand, airBones);

  function onAirHand(hand: AirHand | null) {
    if (!hand) {
      airCursor.current = null;
      endAirStroke();
      requestDraw();
      return;
    }
    const { w, h } = size.current;
    const sx = hand.x * w,
      sy = hand.y * h;
    airCursor.current = { x: sx, y: sy, down: hand.pinched };
    const v = viewRef.current;
    const at: InkPoint = [sx / v.z + v.x, sy / v.z + v.y, 0.5];
    const stroke = airLive.current;
    if (!hand.pinched) endAirStroke();
    else if (!stroke) {
      const pen = tool === "highlighter" ? "highlighter" : "pen";
      airLive.current = {
        type: "stroke",
        id: newId(),
        pen,
        points: [at],
        color: pen === "highlighter" ? highlight : ink,
        size: penSize,
      };
    } else {
      // Skip points closer than a pixel or so: the hand is never perfectly still.
      followPoint(stroke.points, at, SMOOTHING[smoothing].follow, 1.5 / v.z);
    }
    requestDraw();
  }

  function endAirStroke() {
    const stroke = airLive.current;
    if (!stroke) return;
    airLive.current = null;
    changeItems((items) => [...items, stroke]);
    if (stroke.pen === "pen") setAirStrokes((s) => [...s, stroke.id]);
  }

  /** Reads the handwriting in some pen lines and puts typed text in their place. */
  async function convertToText(ids: string[]) {
    const pageId = scene.current.page.id;
    const wanted = new Set(ids);
    const strokes = scene.current.page.items.filter((i): i is Stroke => i.type === "stroke" && i.pen === "pen" && wanted.has(i.id));
    if (!strokes.length || converting) return;
    setConverting(true);
    try {
      // Plain black ink on white paper is what reads best.
      const picture = await pageToPng({
        id: pageId,
        background: "plain",
        items: strokes.map((s) => ({ ...s, color: "#000000", size: Math.max(s.size, 3) })),
      });
      const { text } = await cloud.recognize(await dataUrlOf(picture));
      if (!text) {
        setStatus({ text: "No writing could be read there.", error: true });
        return;
      }
      const box = pageBounds(strokes)!;
      const lines = text.split("\n").length;
      const fontSize = Math.round(Math.max(14, Math.min(200, box.h / lines / TEXT_LINE)));
      const measured = measureText(text, fontSize);
      const counts = new Map<string, number>();
      for (const s of strokes) counts.set(s.color, (counts.get(s.color) ?? 0) + 1);
      const color = [...counts].sort((a, b) => b[1] - a[1])[0][0];
      const typed: Item = {
        type: "text",
        id: newId(),
        x: box.x,
        y: box.y + Math.max(0, (box.h - measured.h) / 2),
        text,
        color,
        size: fontSize,
        ...measured,
      };
      // The writing may have been erased, or the page deleted, while it was being read.
      const gone = new Set(strokes.map((s) => s.id));
      const b = boardRef.current;
      const target = b.pages.find((p) => p.id === pageId);
      const first = target?.items.findIndex((i) => gone.has(i.id)) ?? -1;
      if (!target || first < 0) return;
      const rest = target.items.filter((i) => !gone.has(i.id));
      rest.splice(Math.min(first, rest.length), 0, typed);
      commit({ pages: b.pages.map((p) => (p.id === pageId ? { ...p, items: rest } : p)) });
      setAirStrokes((s) => s.filter((id) => !gone.has(id)));
      setSelected((s) => (s.some((id) => gone.has(id)) ? [typed.id] : s));
      setStatus({ text: "Converted to text" });
    } catch (err) {
      setStatus({ text: errorText(err), error: true });
    } finally {
      setConverting(false);
    }
  }

  const hasPenStrokes = (ids: string[]) => page.items.some((i) => i.type === "stroke" && i.pen === "pen" && ids.includes(i.id));

  // ---- Right-click on the board ----

  function onContextMenu(e: ReactMouseEvent<HTMLCanvasElement>) {
    if (editing) commitText();
    const at = toBoard(e.clientX, e.clientY);
    const hit = itemAt(at.x, at.y);
    let chosen = selected;
    if (hit && !selected.includes(hit.id)) {
      chosen = [hit.id];
      setSelected(chosen);
    }
    if (hit) {
      setMenu(
        menuAt(e, [
          ...(hit.type === "text"
            ? [
                {
                  label: "Edit text",
                  icon: Type,
                  onSelect: () => editText(hit),
                },
                "divider" as const,
              ]
            : []),
          ...(hasPenStrokes(chosen)
            ? [
                {
                  label: "Convert handwriting to text",
                  icon: ScanText,
                  onSelect: () => convertToText(chosen),
                },
                "divider" as const,
              ]
            : []),
          {
            label: "Cut",
            hint: "Ctrl+X",
            onSelect: () => ((clip.current = chosenItemsOf(chosen)), deleteIds(chosen)),
          },
          {
            label: "Copy",
            icon: Copy,
            hint: "Ctrl+C",
            onSelect: () => (clip.current = chosenItemsOf(chosen)),
          },
          {
            label: "Duplicate",
            hint: "Ctrl+D",
            onSelect: () => pasteItems(chosenItemsOf(chosen)),
          },
          "divider",
          { label: "Bring to front", onSelect: () => reorder(true) },
          { label: "Send to back", onSelect: () => reorder(false) },
          "divider",
          {
            label: "Delete",
            icon: Trash2,
            hint: "Del",
            danger: true,
            onSelect: () => deleteIds(chosen),
          },
        ]),
      );
    } else {
      setSelected([]);
      setMenu(
        menuAt(e, [
          {
            label: "Paste",
            hint: "Ctrl+V",
            disabled: !clip.current.length,
            onSelect: () => pasteItems(clip.current),
          },
          {
            label: "Select all",
            hint: "Ctrl+A",
            disabled: !page.items.length,
            onSelect: () => (setTool("select"), setSelected(page.items.map((i) => i.id))),
          },
          "divider",
          {
            label: "Insert picture…",
            icon: ImagePlus,
            onSelect: () => fileInput.current?.click(),
          },
          {
            label: "Background",
            icon: LayoutGrid,
            submenu: BACKGROUNDS.map((b) => ({
              label: b.label,
              checked: page.background === b.id,
              onSelect: () => setBackground(b.id),
            })),
          },
          { label: "Show everything", icon: Scan, onSelect: () => fitPage() },
          "divider",
          ...pageMenu(pageIndex),
        ]),
      );
    }
  }

  const chosenItemsOf = (ids: string[]) => page.items.filter((i) => ids.includes(i.id));
  function deleteIds(ids: string[]) {
    const gone = new Set(ids);
    changeItems((items) => items.filter((i) => !gone.has(i.id)));
    setSelected([]);
  }

  // ---- Keyboard ----

  function onKeyDown(e: KeyboardEvent) {
    if (isTyping(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === " ") {
      e.preventDefault();
      space.current = true;
      return;
    }
    if (mod && key === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (mod && key === "y") {
      e.preventDefault();
      redo();
    } else if (mod && key === "s") {
      e.preventDefault();
      save();
    } else if (mod && key === "o") {
      e.preventDefault();
      guard(() => setDialog("open"));
    } else if (mod && key === "a") {
      e.preventDefault();
      setTool("select");
      setSelected(page.items.map((i) => i.id));
    } else if (mod && key === "d") {
      e.preventDefault();
      pasteItems(chosenItems());
    } else if (mod && (key === "=" || key === "+")) {
      e.preventDefault();
      zoomAt(view.z * 1.25);
    } else if (mod && key === "-") {
      e.preventDefault();
      zoomAt(view.z / 1.25);
    } else if (mod && key === "0") {
      e.preventDefault();
      fitPage();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      deleteSelected();
    } else if (e.key === "Escape") {
      if (presenting) togglePresent();
      setSelected([]);
    } else if (e.key === "PageDown" || (e.altKey && e.key === "ArrowRight")) {
      e.preventDefault();
      if (pageIndex < board.pages.length - 1) goToPage(pageIndex + 1);
    } else if (e.key === "PageUp" || (e.altKey && e.key === "ArrowLeft")) {
      e.preventDefault();
      if (pageIndex > 0) goToPage(pageIndex - 1);
    } else if (!mod && !e.altKey) {
      if (key === "f5" || (key === "f" && e.shiftKey)) {
        e.preventDefault();
        togglePresent();
        return;
      }
      const t = TOOLS.find((x) => x.key && x.key.toLowerCase() === key);
      if (t) pickTool(t.id);
      else if (/^[1-4]$/.test(key)) setSizeIndex(Number(key) - 1);
    }
  }

  function onKeyUp(e: KeyboardEvent) {
    if (e.key === " ") space.current = false;
  }

  function pickTool(t: Tool) {
    if (editing) commitText();
    if (t !== "select") setSelected([]);
    setTool(t);
  }

  // ---- Present: the board fills the screen ----

  function togglePresent() {
    const el = rootRef.current;
    if (!el) return;
    if (presenting) {
      if (document.fullscreenElement === el) document.exitFullscreen().catch(() => {});
      setCovering(false);
      setPresenting(false);
      return;
    }
    setPresenting(true);
    if (el.requestFullscreen) el.requestFullscreen({ navigationUI: "hide" }).catch(() => setCovering(true));
    else setCovering(true);
  }

  useEffect(() => {
    // Leaving full screen with the browser's own Escape ends presenting too.
    const changed = () => {
      if (!document.fullscreenElement && !covering) setPresenting(false);
    };
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, [covering]);

  // ---- Files ----

  const showBoard = useCallback(
    (next: Board, target: string | null, name: string) => {
      undoStack.current = [];
      redoStack.current = [];
      boardRef.current = next;
      setBoard(next);
      setPageIndex(0);
      setSelected([]);
      setEditing(null);
      setPath(target);
      setTitle(name);
      setDirty(false);
      window.requestAnimationFrame(() => fitPage(next.pages[0]));
    },
    [fitPage],
  );

  const load = useCallback(
    async (source: string | File) => {
      setBusy("Opening…");
      try {
        if (typeof source === "string") {
          const response = await fetch(cloud.fileUrl(source), {
            credentials: "include",
          });
          if (!response.ok) throw new Error("That board couldn't be opened.");
          showBoard(boardFromFile(await response.text()), source, titleOf(source));
        } else showBoard(boardFromFile(await source.text()), null, titleOf(source.name));
      } catch (err) {
        setStatus({ text: errorText(err), error: true });
      } finally {
        setBusy(null);
      }
    },
    [showBoard],
  );

  async function writeTo(target: string) {
    setBusy("Saving…");
    try {
      const fileName = target.slice(target.lastIndexOf("/") + 1);
      await cloud.upload(
        new File([boardToFile(boardRef.current)], fileName, {
          type: FILE_TYPE,
        }),
        parentPath(target),
      );
      setPath(target);
      setTitle(titleOf(target));
      setDirty(false);
      setStatus({ text: "Saved to Dementa Cloud" });
      const next = afterSave.current;
      afterSave.current = null;
      next?.();
    } catch (err) {
      afterSave.current = null;
      setStatus({ text: errorText(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  function save() {
    if (editing) commitText();
    // Text typed just now is committed on the next render; save after it.
    window.requestAnimationFrame(() => (path ? writeTo(path) : setDialog("save")));
  }

  /** Runs `then` now, or after asking to save changes first. */
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const guard = useCallback((then: () => void) => {
    if (!dirtyRef.current) then();
    else setAsk(() => then);
  }, []);

  async function exportPicture() {
    setBusy("Making a picture…");
    try {
      const blob = await pageToPng(page);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${title}${board.pages.length > 1 ? ` - page ${pageIndex + 1}` : ""}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setStatus({ text: errorText(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  // Opening a board from Files.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (!request || handled.current === request.nonce) return;
    handled.current = request.nonce;
    guard(() => load(request.path));
  }, [request, guard, load]);

  // Keep the unsaved board in the browser, so closing the window doesn't lose a lesson.
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        localStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({
            board,
            path,
            title,
            dirty,
            pageIndex,
          } satisfies Draft),
        );
      } catch {
        // Storage can be full (big pictures) or blocked; the cloud copy is still there.
      }
    }, 800);
    return () => window.clearTimeout(id);
  }, [board, path, title, dirty, pageIndex]);

  useEffect(() => {
    if (!status || status.error) return;
    const id = window.setTimeout(() => setStatus(null), 3000);
    return () => window.clearTimeout(id);
  }, [status]);

  // ---- Layout ----

  const dark = isDark(page.background);
  const cursor = tool === "hand" ? "grab" : tool === "select" ? "default" : tool === "text" ? "text" : "crosshair";
  const swatches = tool === "highlighter" ? HIGHLIGHTS : INKS;
  const showsColour = tool !== "select" && tool !== "eraser" && tool !== "laser" && tool !== "hand";
  const showsSize = showsColour || tool === "select";
  const sizes = tool === "text" ? TEXT_SIZES : PEN_SIZES;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onCopy={(e) => onCopy(e)}
      onCut={(e) => onCopy(e, true)}
      onPaste={onPaste}
      className={`relative flex h-full flex-col bg-surface text-slate-800 outline-none ${covering ? "fixed inset-0 z-[10000]" : ""}`}
    >
      {/* The board's name and its file buttons */}
      {!presenting && (
        <div className="flex shrink-0 items-center gap-0.5 bg-teal-700 px-1.5 py-1 text-white">
          <TopButton icon={Save} label="Save (Ctrl+S)" onClick={save} disabled={!!busy} />
          <TopButton icon={FolderOpen} label="Open (Ctrl+O)" onClick={() => guard(() => setDialog("open"))} disabled={!!busy} />
          <TopButton icon={FilePlus2} label="New board" onClick={() => guard(() => showBoard(newBoard(), null, UNTITLED))} disabled={!!busy} />
          <span className="min-w-0 flex-1 truncate px-2 text-center text-[13px]">
            {title}
            <span className="text-white/70">{dirty ? " • not saved" : path ? " • saved" : ""}</span>
          </span>
          {busy ? (
            <span className="flex shrink-0 items-center gap-1.5 pr-1 text-[13px] text-white/90">
              <Loader2 size={14} className="animate-spin" /> {busy}
            </span>
          ) : (
            status && (
              <span className={`max-w-[45%] shrink-0 truncate rounded px-2 text-[13px] ${status.error ? "bg-red-100 text-red-700" : ""}`} title={status.text}>
                {status.text}
              </span>
            )
          )}
          <button type="button" onClick={togglePresent} className="ml-1 flex shrink-0 items-center gap-1.5 rounded px-2 py-1 text-[13px] hover:bg-white/15" title="Present (Shift+F)">
            <Maximize size={15} /> <span className="narrow:hidden">Present</span>
          </button>
        </div>
      )}

      {/* Tools, then the chosen tool's colours and sizes: one row, or two in a narrow window (a phone),
          so the colours never hide off the edge. Each row scrolls sideways if it still doesn't fit. */}
      <div
        role="toolbar"
        aria-label="Whiteboard tools"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50 px-1.5 py-1 [scrollbar-width:thin] narrow:flex-col narrow:items-stretch narrow:gap-0 narrow:overflow-visible narrow:p-0"
      >
        <div className="flex shrink-0 items-center gap-0.5 narrow:overflow-x-auto narrow:px-1.5 narrow:py-1 narrow:[scrollbar-width:none]">
          {TOOLS.map((t) => (
            <ToolButton key={t.id} icon={t.icon} label={t.key ? `${t.label} (${t.key})` : t.label} active={tool === t.id} onClick={() => pickTool(t.id)} />
          ))}
        </div>
        <span className="mx-0.5 h-6 w-px shrink-0 bg-slate-200 narrow:hidden" />
        <div className="flex flex-1 items-center gap-1 narrow:overflow-x-auto narrow:border-t narrow:border-slate-200 narrow:px-1.5 narrow:py-1 narrow:[scrollbar-width:thin]">
          {showsColour && (
            <div className="flex shrink-0 items-center gap-1" role="radiogroup" aria-label="Colour">
              {swatches.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  role="radio"
                  aria-checked={color === c.value}
                  title={c.name}
                  aria-label={c.name}
                  onClick={() => (tool === "highlighter" ? setHighlight(c.value) : setInk(c.value))}
                  className={`h-7 w-7 shrink-0 rounded-full ring-offset-2 ring-offset-slate-50 pointer-coarse:h-8 pointer-coarse:w-8 ${color === c.value ? "ring-2 ring-teal-600" : "ring-1 ring-black/15"}`}
                  style={{
                    background: tool === "highlighter" ? c.value : inkOn(c.value, page.background),
                  }}
                />
              ))}
              <label
                title="Another colour"
                className="relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-full ring-1 ring-black/15 pointer-coarse:h-8 pointer-coarse:w-8"
                style={{
                  background: "conic-gradient(red,yellow,lime,cyan,blue,magenta,red)",
                }}
              >
                <input
                  type="color"
                  aria-label="Another colour"
                  value={color}
                  onChange={(e) => (tool === "highlighter" ? setHighlight(e.target.value) : setInk(e.target.value))}
                  className="absolute inset-0 cursor-pointer opacity-0"
                />
              </label>
              <Sep />
            </div>
          )}
          {showsSize && tool !== "select" && (
            <div className="flex shrink-0 items-center gap-0.5" role="radiogroup" aria-label="Size">
              {sizes.map((s, i) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={sizeIndex === i}
                  title={`${SIZE_NAMES[i]} (${i + 1})`}
                  aria-label={SIZE_NAMES[i]}
                  onClick={() => setSizeIndex(i)}
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded pointer-coarse:h-9 pointer-coarse:w-9 ${sizeIndex === i ? "bg-teal-100 ring-1 ring-teal-400" : "hover:bg-slate-200/70"}`}
                >
                  {tool === "text" ? (
                    <span className="font-semibold" style={{ fontSize: 9 + i * 3 }}>
                      A
                    </span>
                  ) : (
                    <span className="rounded-full bg-slate-700" style={{ width: 3 + i * 3, height: 3 + i * 3 }} />
                  )}
                </button>
              ))}
              {(tool === "pen" || tool === "highlighter") && (
                <MenuButton
                  icon={Spline}
                  label="Smoothing"
                  title={`Smoothing: ${SMOOTHING[smoothing].name}`}
                  menu={(close) =>
                    SMOOTHING.map((s, i) => <MenuItem key={s.name} label={s.name} checked={smoothing === i} onClick={() => (close(), setSmoothing(i))} />)
                  }
                />
              )}
              <Sep />
            </div>
          )}
          {tool === "select" && selected.length > 0 && (
            <div className="flex shrink-0 items-center gap-0.5">
              {hasPenStrokes(selected) && <ToolButton icon={converting ? Loader2 : ScanText} label="Convert handwriting to text" onClick={() => convertToText(selected)} disabled={converting} />}
              <ToolButton icon={Copy} label="Duplicate (Ctrl+D)" onClick={() => pasteItems(chosenItems())} />
              <ToolButton icon={Trash2} label="Delete (Del)" onClick={deleteSelected} />
              <Sep />
            </div>
          )}
          <ToolButton icon={ImagePlus} label="Insert a picture" onClick={() => fileInput.current?.click()} />
          <ToolButton icon={Camera} label="Air pen: write with your hand in front of the camera" active={airOn} onClick={() => setAirOn((on) => !on)} />
          <MenuButton
            icon={LayoutGrid}
            label="Background"
            showLabel
            menu={(close) => BACKGROUNDS.map((b) => <MenuItem key={b.id} label={b.label} checked={page.background === b.id} onClick={() => (close(), setBackground(b.id))} />)}
          />
          <span className="min-w-2 flex-1" />
          <ToolButton icon={Undo2} label="Undo (Ctrl+Z)" onClick={undo} disabled={!undoStack.current.length} />
          <ToolButton icon={Redo2} label="Redo (Ctrl+Y)" onClick={redo} disabled={!redoStack.current.length} />
          <MenuButton
            icon={Ellipsis}
            label="More"
            arrow={false}
            align="right"
            menu={(close) => (
              <>
                <MenuItem icon={Scan} label="Show everything" hint="Ctrl+0" onClick={() => (close(), fitPage())} />
                <MenuItem icon={Download} label="Save page as a picture (PNG)" onClick={() => (close(), exportPicture())} />
                <MenuItem icon={Trash2} label="Clear this page" onClick={() => (close(), page.items.length && changeItems(() => []))} />
              </>
            )}
          />
          {presenting && <ToolButton icon={Minimize} label="Stop presenting (Esc)" onClick={togglePresent} />}
        </div>
      </div>

      {/* The board */}
      <div ref={wrapRef} className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-label={`Whiteboard, page ${pageIndex + 1} of ${board.pages.length}`}
          role="img"
          className="absolute inset-0 touch-none select-none"
          style={{ cursor }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={(e) => {
            pointers.current.delete(e.pointerId);
            cancelGesture();
          }}
          onContextMenu={onContextMenu}
        />
        {editing && (
          <TextBox
            // A new box for each piece of text, so it takes the keyboard straight away.
            key={editing.id ?? `${editing.x},${editing.y}`}
            edit={editing}
            view={view}
            color={inkOn(editing.color, page.background)}
            onChange={(text) => setEditing((t) => (t ? { ...t, text } : t))}
            onDone={commitText}
            onCancel={() => {
              editingRef.current = null;
              setEditing(null);
            }}
          />
        )}
        {airOn && (
          <AirPenPanel
            video={airVideo}
            bones={airBones}
            status={airStatus}
            message={converting ? { text: "Reading your writing…" } : status?.error ? { text: status.text, error: true } : null}
            canConvert={airStrokes.length > 0 && !converting}
            onConvert={() => convertToText(airStrokes)}
            onClose={() => setAirOn(false)}
          />
        )}
        {page.items.length === 0 && !editing && (
          <p className={`pointer-events-none absolute inset-x-0 top-1/3 px-6 text-center text-sm ${dark ? "text-white/40" : "text-slate-400"}`}>
            Draw with the pen, or pick a tool above. Pinch or Ctrl+scroll to zoom.
          </p>
        )}
      </div>

      {/* Pages, and how far in the board is zoomed */}
      <div className="flex h-[76px] shrink-0 items-center gap-2 border-t border-slate-200 bg-slate-50 px-2 narrow:h-14">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto py-1 [scrollbar-width:thin]" role="tablist" aria-label="Pages">
          {board.pages.map((p, i) => (
            <PageThumb key={p.id} page={p} number={i + 1} active={i === pageIndex} onPick={() => goToPage(i)} onMenu={(e) => setMenu(menuAt(e, pageMenu(i)))} />
          ))}
          <button
            type="button"
            onClick={addPage}
            title="New page"
            aria-label="New page"
            className="flex h-[54px] w-10 shrink-0 items-center justify-center rounded-md border border-dashed border-slate-300 text-slate-500 hover:border-teal-500 hover:text-teal-700 narrow:h-10 narrow:w-8"
          >
            <Plus size={16} />
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 text-xs text-slate-600">
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out (Ctrl+−)"
            onClick={() => zoomAt(view.z / 1.25)}
            className="flex h-8 w-7 items-center justify-center rounded hover:bg-slate-200/70"
          >
            <Minus size={14} />
          </button>
          <button type="button" onClick={() => fitPage()} title="Show everything (Ctrl+0)" className="w-12 rounded py-1.5 text-center tabular-nums hover:bg-slate-200/70">
            {Math.round(view.z * 100)}%
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in (Ctrl++)" onClick={() => zoomAt(view.z * 1.25)} className="flex h-8 w-7 items-center justify-center rounded hover:bg-slate-200/70">
            <Plus size={14} />
          </button>
        </div>
      </div>

      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) addPicture(file);
        }}
      />

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}

      {dialog && (
        <FileDialog
          mode={dialog}
          folder={path ? parentPath(path) : "Documents"}
          name={title === UNTITLED ? "" : title}
          files={{
            openable: BOARD_FILE,
            saved: BOARD_FILE,
            extension: FILE_EXTENSION,
            computerAccept: FILE_EXTENSION,
          }}
          onCancel={() => {
            afterSave.current = null;
            setDialog(null);
          }}
          onPick={(target) => {
            setDialog(null);
            if (dialog === "open") load(target);
            else writeTo(target);
          }}
          onComputerFile={(file) => {
            setDialog(null);
            load(file);
          }}
        />
      )}

      {ask && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/30 p-4">
          <div role="alertdialog" aria-label="Save changes?" className="menu-pop w-full max-w-sm rounded-xl bg-surface p-5 shadow-2xl ring-1 ring-black/10">
            <p className="font-semibold">Save changes to “{title}”?</p>
            <p className="mt-1 text-sm text-slate-600">Your changes will be lost if you don’t save them.</p>
            <div className="mt-4 flex flex-wrap justify-end gap-2 text-sm">
              <button type="button" onClick={() => setAsk(null)} className="rounded-md px-3 py-1.5 hover:bg-slate-100">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const then = ask;
                  setAsk(null);
                  then();
                }}
                className="rounded-md px-3 py-1.5 hover:bg-slate-100"
              >
                Don’t save
              </button>
              <button
                type="button"
                onClick={() => {
                  afterSave.current = ask;
                  setAsk(null);
                  if (path) writeTo(path);
                  else setDialog("save");
                }}
                className="rounded-md bg-teal-700 px-3 py-1.5 font-medium text-white hover:bg-teal-800"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable);

/** Shrinks a big photo so boards stay small enough to save and open quickly. */
async function shrinkPicture(file: File): Promise<{ src: string; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const max = 1600;
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k),
      h = Math.round(img.naturalHeight * k);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
    // Photos as JPEG (much smaller); drawings and screenshots keep PNG's sharp edges and clear parts.
    const src = file.type === "image/jpeg" ? canvas.toDataURL("image/jpeg", 0.85) : canvas.toDataURL("image/png");
    return { src, w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- Pieces ----

function TextBox({ edit, view, color, onChange, onDone, onCancel }: { edit: TextEdit; view: View; color: string; onChange: (text: string) => void; onDone: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // After the press that opened it has finished, so it keeps the keyboard focus.
    const id = window.setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);
  const fontSize = edit.size * view.z;
  const { w } = measureText(edit.text || "M", edit.size);
  const lines = Math.max(1, edit.text.split("\n").length);
  return (
    <textarea
      ref={ref}
      aria-label="Text"
      value={edit.text}
      spellCheck
      onChange={(e) => onChange(e.target.value)}
      onBlur={onDone}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          if (edit.text.trim() || edit.id) onDone();
          else onCancel();
        }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          onDone();
        }
      }}
      className="absolute resize-none overflow-hidden rounded-sm bg-transparent p-0 outline-1 outline-teal-500 outline-dashed"
      style={{
        left: (edit.x - view.x) * view.z,
        top: (edit.y - view.y) * view.z,
        width: w * view.z + fontSize,
        height: lines * fontSize * TEXT_LINE + 2,
        font: `${fontSize}px ${TEXT_FONT}`,
        lineHeight: TEXT_LINE,
        color,
        caretColor: color,
      }}
    />
  );
}

const PageThumb = memo(function PageThumb({ page, number, active, onPick, onMenu }: { page: Page; number: number; active: boolean; onPick: () => void; onMenu: (e: ReactMouseEvent) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // Drawn a moment after the last change, so drawing on the board stays smooth.
    const id = window.setTimeout(() => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = 88 * dpr;
      canvas.height = 52 * dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const redraw = () => drawPageFitted(ctx, page, canvas.width, canvas.height, 6 * dpr);
      drawPageFitted(ctx, page, canvas.width, canvas.height, 6 * dpr, redraw);
    }, 250);
    return () => window.clearTimeout(id);
  }, [page]);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      aria-label={`Page ${number}`}
      title={`Page ${number}`}
      onClick={onPick}
      onContextMenu={onMenu}
      className={`relative shrink-0 overflow-hidden rounded-md ring-offset-1 ring-offset-slate-50 ${active ? "ring-2 ring-teal-600" : "ring-1 ring-slate-300 hover:ring-slate-400"}`}
    >
      <canvas ref={ref} className="block h-[52px] w-[88px] narrow:h-9 narrow:w-[61px]" />
      <span className="absolute bottom-0.5 left-1 rounded bg-black/45 px-1 text-[10px] leading-4 text-white">{number}</span>
    </button>
  );
});

function ToolButton({ icon: Icon, label, active, disabled, onClick }: { icon: LucideIcon; label: string; active?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded disabled:opacity-35 pointer-coarse:h-10 pointer-coarse:w-10 ${active ? "bg-teal-100 text-teal-800 ring-1 ring-teal-400" : "hover:bg-slate-200/70"}`}
    >
      <Icon size={18} />
    </button>
  );
}

function TopButton({ icon: Icon, label, onClick, disabled }: { icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick} className="rounded p-1 hover:bg-white/15 disabled:opacity-40">
      <Icon size={16} />
    </button>
  );
}

const Sep = () => <span className="mx-0.5 h-6 w-px shrink-0 bg-slate-200" />;

function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("The writing couldn't be prepared for reading."));
    reader.readAsDataURL(blob);
  });
}

const AIR_HINTS: Record<Exclude<AirStatus, { error: string }>, string> = {
  starting: "Starting the camera…",
  "no-hand": "Hold one hand up in front of the camera.",
  ready: "Pinch thumb and index finger together to write; open them to lift the pen.",
};

/** The camera's view in a corner of the board, with the tracked hand drawn over it. */
function AirPenPanel({
  video,
  bones,
  status,
  message,
  canConvert,
  onConvert,
  onClose,
}: {
  video: RefObject<HTMLVideoElement | null>;
  bones: RefObject<HTMLCanvasElement | null>;
  status: AirStatus;
  message: { text: string; error?: boolean } | null;
  canConvert: boolean;
  onConvert: () => void;
  onClose: () => void;
}) {
  const error = typeof status === "object" ? status.error : null;
  return (
    <div className="absolute bottom-2 right-2 z-10 w-60 overflow-hidden rounded-lg border border-slate-300 bg-white text-slate-700 shadow-lg max-sm:w-44">
      {/* Mirrored, so the hand on screen moves the same way as the real one. */}
      <div className="relative aspect-[4/3] -scale-x-100 bg-slate-900">
        <video ref={video} muted playsInline aria-label="Camera view for the air pen" className="absolute inset-0 h-full w-full object-fill" />
        <canvas ref={bones} aria-hidden className="absolute inset-0 h-full w-full" />
      </div>
      <p role="status" className={`px-2 py-1.5 text-xs leading-snug ${error || message?.error ? "text-red-700" : "text-slate-600"}`}>
        {error ?? message?.text ?? AIR_HINTS[status as Exclude<AirStatus, { error: string }>]}
      </p>
      <div className="flex items-center gap-1 border-t border-slate-200 p-1">
        <button
          type="button"
          onClick={onConvert}
          disabled={!canConvert}
          title="Turn what you wrote with the air pen into typed text"
          className="flex h-8 items-center gap-1.5 rounded px-2 text-[13px] hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent pointer-coarse:h-9"
        >
          <ScanText size={15} /> Convert writing
        </button>
        <span className="flex-1" />
        <ToolButton icon={X} label="Turn off the air pen" onClick={onClose} />
      </div>
    </div>
  );
}
