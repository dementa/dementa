// The Whiteboard's boards: pages of ink, shapes, text and pictures, in "board units" (1 unit is
// 1 CSS pixel at 100% zoom). Pages have no edges; the view pans and zooms over them.

export type Background = "plain" | "lined" | "squared" | "dotted" | "chalk";

/** One point of a pen line: x, y and how hard the pen pressed (0–1; mouse and fingers are 0.5). */
export type InkPoint = [number, number, number];

export interface Stroke {
  type: "stroke";
  id: string;
  /** A highlighter is wide and see-through, for marking things up without hiding them. */
  pen: "pen" | "highlighter";
  points: InkPoint[];
  color: string;
  size: number;
}

export type ShapeKind = "line" | "arrow" | "rect" | "ellipse";

export interface Shape {
  type: "shape";
  id: string;
  shape: ShapeKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  size: number;
}

export interface TextItem {
  type: "text";
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  /** Font size in board units. */
  size: number;
  /** Measured when typed, for selecting and erasing. */
  w: number;
  h: number;
}

export interface ImageItem {
  type: "image";
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** A data: URL, so the picture travels inside the board file. */
  src: string;
}

export type Item = Stroke | Shape | TextItem | ImageItem;

export interface Page {
  id: string;
  background: Background;
  items: Item[];
}

export interface Board {
  pages: Page[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FILE_EXTENSION = ".board";
export const FILE_TYPE = "application/vnd.dementa.board+json";
const FORMAT = "dementa-whiteboard";

export const newId = () => Math.random().toString(36).slice(2, 10);
export const newPage = (background: Background = "plain"): Page => ({ id: newId(), background, items: [] });
export const newBoard = (): Board => ({ pages: [newPage()] });

// ---- Saving and opening ----

export function boardToFile(board: Board): string {
  return JSON.stringify({ format: FORMAT, version: 1, pages: board.pages });
}

/** Reads a saved board, throwing a readable message if it isn't one. */
export function boardFromFile(text: string): Board {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file isn't a whiteboard.");
  }
  const d = data as { format?: string; pages?: unknown };
  if (d?.format !== FORMAT || !Array.isArray(d.pages)) throw new Error("This file isn't a whiteboard.");
  const pages = (d.pages as Page[])
    .filter((p) => p && Array.isArray(p.items))
    .map((p) => ({ id: p.id || newId(), background: BACKGROUNDS.some((b) => b.id === p.background) ? p.background : "plain", items: p.items.filter(validItem) }));
  return { pages: pages.length ? pages : [newPage()] };
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);

function validItem(i: Item): boolean {
  if (!i || typeof i !== "object" || typeof i.id !== "string") return false;
  if (i.type === "stroke") return Array.isArray(i.points) && i.points.length > 0 && num(i.size);
  if (i.type === "shape") return num(i.x1) && num(i.y1) && num(i.x2) && num(i.y2);
  if (i.type === "text") return typeof i.text === "string" && num(i.x) && num(i.y);
  if (i.type === "image") return typeof i.src === "string" && i.src.startsWith("data:image/") && num(i.w) && num(i.h);
  return false;
}

// ---- Backgrounds ----

export const BACKGROUNDS: { id: Background; label: string }[] = [
  { id: "plain", label: "Plain" },
  { id: "lined", label: "Lined" },
  { id: "squared", label: "Squared" },
  { id: "dotted", label: "Dotted" },
  { id: "chalk", label: "Chalkboard" },
];

export const isDark = (b: Background) => b === "chalk";

// ---- Geometry ----

export function boundsOf(item: Item): Box {
  switch (item.type) {
    case "stroke": {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const [x, y] of item.points) {
        x1 = Math.min(x1, x);
        y1 = Math.min(y1, y);
        x2 = Math.max(x2, x);
        y2 = Math.max(y2, y);
      }
      const pad = strokeWidth(item) / 2;
      return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
    }
    case "shape": {
      const pad = item.size / 2 + (item.shape === "arrow" ? item.size * 2 : 0);
      const x = Math.min(item.x1, item.x2), y = Math.min(item.y1, item.y2);
      return { x: x - pad, y: y - pad, w: Math.abs(item.x2 - item.x1) + pad * 2, h: Math.abs(item.y2 - item.y1) + pad * 2 };
    }
    case "text":
    case "image":
      return { x: item.x, y: item.y, w: item.w, h: item.h };
  }
}

/** Everything on a page, or null when it's empty. */
export function pageBounds(items: Item[]): Box | null {
  if (!items.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const item of items) {
    const b = boundsOf(item);
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** A highlighter is drawn three times as wide as the pen size it's given. */
export const strokeWidth = (s: Stroke) => (s.pen === "highlighter" ? s.size * 3 : s.size);

export const boxesMeet = (a: Box, b: Box) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

export const boxHas = (b: Box, x: number, y: number, pad = 0) => x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Whether a point (with some slack, `r`) touches an item: its ink, or its box for text and pictures. */
export function hits(item: Item, x: number, y: number, r: number): boolean {
  switch (item.type) {
    case "stroke": {
      const reach = r + strokeWidth(item) / 2;
      if (!boxHas(boundsOf(item), x, y, r)) return false;
      const p = item.points;
      if (p.length === 1) return Math.hypot(x - p[0][0], y - p[0][1]) <= reach;
      for (let i = 1; i < p.length; i++) if (segmentDistance(x, y, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]) <= reach) return true;
      return false;
    }
    case "shape": {
      const reach = r + item.size / 2;
      const { x1, y1, x2, y2 } = item;
      if (item.shape === "line" || item.shape === "arrow") return segmentDistance(x, y, x1, y1, x2, y2) <= reach;
      if (item.shape === "rect") {
        const l = Math.min(x1, x2), t = Math.min(y1, y2), rr = Math.max(x1, x2), b = Math.max(y1, y2);
        return (
          segmentDistance(x, y, l, t, rr, t) <= reach ||
          segmentDistance(x, y, rr, t, rr, b) <= reach ||
          segmentDistance(x, y, rr, b, l, b) <= reach ||
          segmentDistance(x, y, l, b, l, t) <= reach
        );
      }
      // Ellipse: how far the point is from the outline, roughly, in units of the radii.
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
      const rx = Math.max(1, Math.abs(x2 - x1) / 2), ry = Math.max(1, Math.abs(y2 - y1) / 2);
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      return Math.abs(d - 1) * Math.min(rx, ry) <= reach;
    }
    case "text":
    case "image":
      return boxHas(boundsOf(item), x, y, r);
  }
}

export function moveItem(item: Item, dx: number, dy: number): Item {
  switch (item.type) {
    case "stroke":
      return { ...item, points: item.points.map(([x, y, p]) => [x + dx, y + dy, p]) };
    case "shape":
      return { ...item, x1: item.x1 + dx, y1: item.y1 + dy, x2: item.x2 + dx, y2: item.y2 + dy };
    case "text":
    case "image":
      return { ...item, x: item.x + dx, y: item.y + dy };
  }
}

/** A copy with new ids, nudged so it doesn't sit exactly on top of the original. */
export const copyItem = (item: Item, by = 24): Item => ({ ...moveItem(item, by, by), id: newId() });

// ---- Text ----

export const TEXT_FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
export const TEXT_LINE = 1.25;

let measurer: CanvasRenderingContext2D | null = null;

/** The size of some text at a font size, for its box. */
export function measureText(text: string, size: number): { w: number; h: number } {
  measurer ??= document.createElement("canvas").getContext("2d");
  const lines = text.split("\n");
  if (!measurer) return { w: size * 0.6 * Math.max(...lines.map((l) => l.length)), h: lines.length * size * TEXT_LINE };
  measurer.font = `${size}px ${TEXT_FONT}`;
  return { w: Math.max(size * 0.5, ...lines.map((l) => measurer!.measureText(l).width)), h: lines.length * size * TEXT_LINE };
}
