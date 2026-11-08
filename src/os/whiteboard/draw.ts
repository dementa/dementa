// Drawing boards onto a canvas: the page's background, then each item, at any pan and zoom.

import { isDark, pageBounds, strokeWidth, TEXT_FONT, TEXT_LINE, type Background, type Item, type Page, type Shape, type Stroke } from "./model";

/** Where the view is: the board point at the top-left corner, and the zoom (1 = 100%). */
export interface View {
  x: number;
  y: number;
  z: number;
}

export const PAPER = "#ffffff";
export const CHALK = "#20392c";
/** Ruled lines and squares, in board units. */
const LINE_GAP = 40;
const SQUARE = 32;

export function backgroundColor(b: Background) {
  return b === "chalk" ? CHALK : PAPER;
}

/** Fills the canvas (screen pixels) with the page's paper, ruled to match the view. */
export function drawBackground(ctx: CanvasRenderingContext2D, background: Background, view: View, width: number, height: number) {
  ctx.fillStyle = backgroundColor(background);
  ctx.fillRect(0, 0, width, height);
  if (background === "plain" || background === "chalk") return;

  const gap = (background === "lined" ? LINE_GAP : SQUARE) * view.z;
  // Too small to see as lines: leave the paper plain rather than grey.
  if (gap < 6) return;
  const offX = -((view.x * view.z) % gap);
  const offY = -((view.y * view.z) % gap);
  ctx.save();
  if (background === "dotted") {
    ctx.fillStyle = "#b8c2d1";
    const r = Math.max(1, Math.min(2, view.z * 1.4));
    for (let y = offY; y < height; y += gap) for (let x = offX; x < width; x += gap) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = background === "lined" ? "#c7d7ee" : "#d5dde9";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = offY; y < height; y += gap) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(width, Math.round(y) + 0.5);
    }
    if (background === "squared") for (let x = offX; x < width; x += gap) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, height);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Turns board units into canvas pixels for this view (and the screen's pixel density). */
export function applyView(ctx: CanvasRenderingContext2D, view: View, dpr: number) {
  ctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, -view.x * view.z * dpr, -view.y * view.z * dpr);
}

// ---- Items ----

const images = new Map<string, HTMLImageElement>();

/** A picture, loaded once; `onLoad` redraws when it arrives. */
function imageFor(src: string, onLoad?: () => void): HTMLImageElement | null {
  let img = images.get(src);
  if (!img) {
    img = new Image();
    img.src = src;
    images.set(src, img);
  }
  if (img.complete && img.naturalWidth) return img;
  if (onLoad) img.addEventListener("load", onLoad, { once: true });
  return null;
}

/** Pen ink on chalkboard: black is drawn white, so the default pen still shows. */
export function inkOn(color: string, background: Background) {
  if (!isDark(background)) return color;
  return color.toLowerCase() === "#1f2937" || color.toLowerCase() === "#000000" ? "#f8fafc" : color;
}

export function drawItem(ctx: CanvasRenderingContext2D, item: Item, background: Background, onLoad?: () => void) {
  switch (item.type) {
    case "stroke":
      return drawStroke(ctx, item, background);
    case "shape":
      return drawShape(ctx, item, background);
    case "text": {
      ctx.fillStyle = inkOn(item.color, background);
      ctx.font = `${item.size}px ${TEXT_FONT}`;
      ctx.textBaseline = "top";
      item.text.split("\n").forEach((line, i) => ctx.fillText(line, item.x, item.y + i * item.size * TEXT_LINE + item.size * (TEXT_LINE - 1) / 2));
      return;
    }
    case "image": {
      const img = imageFor(item.src, onLoad);
      if (img) ctx.drawImage(img, item.x, item.y, item.w, item.h);
      else {
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(item.x, item.y, item.w, item.h);
      }
    }
  }
}

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, background: Background) {
  const pts = s.points;
  const width = strokeWidth(s);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = ctx.fillStyle = s.pen === "highlighter" ? s.color : inkOn(s.color, background);
  if (s.pen === "highlighter") ctx.globalAlpha = isDark(background) ? 0.45 : 0.35;

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], width / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // A highlighter, or a line drawn without pressure, is one smooth path of the same width.
  const even = s.pen === "highlighter" || pts.every((p) => p[2] === pts[0][2]);
  if (even) {
    ctx.lineWidth = s.pen === "highlighter" ? width : width * pressureScale(pts[0][2]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
  } else {
    // A pen that presses: each piece of the curve is as thick as the pressure there.
    let fx = pts[0][0], fy = pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [x, y, p] = pts[i];
      const next = pts[i + 1];
      const tx = next ? (x + next[0]) / 2 : x, ty = next ? (y + next[1]) / 2 : y;
      ctx.lineWidth = width * pressureScale((pts[i - 1][2] + p) / 2);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.quadraticCurveTo(x, y, tx, ty);
      ctx.stroke();
      fx = tx;
      fy = ty;
    }
  }
  ctx.restore();
}

/** Light pressure draws thinner, firm pressure thicker; 0.5 (no pressure info) is the set size. */
const pressureScale = (p: number) => 0.4 + p * 1.2;

function drawShape(ctx: CanvasRenderingContext2D, s: Shape, background: Background) {
  const { x1, y1, x2, y2 } = s;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = inkOn(s.color, background);
  ctx.lineWidth = s.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (s.shape === "rect") ctx.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  else if (s.shape === "ellipse") ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
  else {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
  if (s.shape === "arrow" && Math.hypot(x2 - x1, y2 - y1) > 1) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(12, s.size * 4);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(angle - 0.45), y2 - head * Math.sin(angle - 0.45));
    ctx.lineTo(x2 - head * Math.cos(angle + 0.45), y2 - head * Math.sin(angle + 0.45));
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// ---- Whole pages ----

/**
 * Draws a page to fit a canvas of `width` × `height` pixels (page thumbnails, PNG export), with
 * `margin` pixels around its ink. An empty page is just its paper.
 */
export function drawPageFitted(ctx: CanvasRenderingContext2D, page: Page, width: number, height: number, margin: number, onLoad?: () => void) {
  const box = pageBounds(page.items);
  const z = box ? Math.min(2, (width - margin * 2) / Math.max(box.w, 1), (height - margin * 2) / Math.max(box.h, 1)) : 1;
  const view: View = box ? { x: box.x + box.w / 2 - width / 2 / z, y: box.y + box.h / 2 - height / 2 / z, z } : { x: 0, y: 0, z };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawBackground(ctx, page.background, view, width, height);
  applyView(ctx, view, 1);
  for (const item of page.items) drawItem(ctx, item, page.background, onLoad);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** The page as a PNG picture of everything on it. */
export async function pageToPng(page: Page): Promise<Blob> {
  const box = pageBounds(page.items);
  const margin = 40;
  // Big enough to be sharp on a projector, not so big that a huge board runs out of memory.
  const scale = box ? Math.min(2, 4000 / Math.max(box.w + margin * 2, box.h + margin * 2)) : 1;
  const width = Math.round(box ? (box.w + margin * 2) * scale : 1280);
  const height = Math.round(box ? (box.h + margin * 2) * scale : 720);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  // Pictures must be loaded before they can be drawn into the file.
  await Promise.all(
    page.items.map((i) =>
      i.type !== "image" || imageFor(i.src)
        ? null
        : new Promise<void>((resolve) => {
            const img = images.get(i.src)!;
            img.addEventListener("load", () => resolve(), { once: true });
            img.addEventListener("error", () => resolve(), { once: true });
          }),
    ),
  );
  drawPageFitted(ctx, page, width, height, margin * scale);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't make the picture."))), "image/png"));
}
