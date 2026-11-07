"use client";

// The sheet itself: column letters across the top, row numbers down the side, and the cells.
// Only the cells on screen are drawn, so a sheet can have Excel's million rows. Frozen rows and
// columns are drawn as their own panes that don't scroll.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { colName, MAX_COLS, MAX_ROWS, normalize, type Pos, type Range } from "./address";
import { type Engine } from "./formula";
import { formatValue, generalNumber, isError, type Scalar } from "./format";
import { Axis, cellKey, DEFAULT_COL_WIDTH, DEFAULT_FONT, DEFAULT_ROW_HEIGHT, DEFAULT_SIZE, expandForMerges, mergeAt, styleAt, usedExtent, type BorderLine, type CellStyle, type SheetData } from "./model";

/** What's selected: one or more blocks; the last one runs from `anchor` to `focus`. */
export interface Sel {
  active: Pos;
  anchor: Pos;
  focus: Pos;
  ranges: Range[];
}

export const selAt = (p: Pos): Sel => ({ active: p, anchor: p, focus: p, ranges: [{ r1: p.r, c1: p.c, r2: p.r, c2: p.c }] });

export const lastRange = (sel: Sel) => sel.ranges[sel.ranges.length - 1];

/** A cell's look on screen, beyond its own formatting (conditional formatting, say). */
export interface Decoration {
  style?: Partial<CellStyle>;
  /** A data bar: how far along (0–1) and its colour. */
  bar?: { size: number; color: string };
}

export interface RefMark {
  range: Range;
  color: string;
}

export const ACCENT = "#217346";
const GRID_LINE = "#e1e1e1";
const SELECT_FILL = "rgba(33, 115, 70, 0.12)";

/** Text widths, for #### and for fitting columns to their contents. */
let measurer: CanvasRenderingContext2D | null = null;
const widths = new Map<string, number>();
export function textWidth(text: string, font: string): number {
  const key = `${font}\u0000${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    measurer ??= document.createElement("canvas").getContext("2d");
    if (!measurer) return text.length * 7;
    measurer.font = font;
    w = measurer.measureText(text).width;
    if (widths.size > 50000) widths.clear();
    widths.set(key, w);
  }
  return w;
}

export const fontCss = (s: CellStyle, zoom = 1) =>
  `${s.italic ? "italic " : ""}${s.bold ? "bold " : ""}${(((s.size ?? DEFAULT_SIZE) * 4) / 3) * zoom}px ${fontFamily(s.font)}`;

export const fontFamily = (name?: string) => `"${name ?? DEFAULT_FONT}", ${name && /mono|courier|consol/i.test(name) ? "monospace" : "Carlito, Calibri, Arial, sans-serif"}`;

/** What a cell shows: its value in its number format, or "####" when a number doesn't fit. */
export function shownText(v: Scalar, style: CellStyle, width: number, zoom = 1) {
  const shown = formatValue(v, style.format);
  if (!shown.isNumber || !width) return shown;
  const font = fontCss(style, zoom);
  const room = width - 5 * zoom;
  if (textWidth(shown.text, font) <= room) return shown;
  // General numbers lose decimals first, as Excel does.
  if ((!style.format || style.format === "General") && typeof v === "number") {
    for (let digits = 9; digits >= 1; digits--) {
      const text = generalNumber(Number(v.toPrecision(digits)));
      if (textWidth(text, font) <= room && (Math.abs(v) < 1e11 || /E/.test(text))) return { ...shown, text };
    }
  }
  const hash = textWidth("#", font) || 7;
  return { ...shown, text: "#".repeat(Math.max(1, Math.floor(room / hash))) };
}

const borderCss = (b: BorderLine | undefined, zoom: number) => {
  if (!b) return undefined;
  const w = b.style === "thick" ? 3 : b.style === "medium" || b.style === "double" ? (b.style === "double" ? 3 : 2) : 1;
  const style = b.style === "dashed" ? "dashed" : b.style === "dotted" ? "dotted" : b.style === "double" ? "double" : "solid";
  return `${Math.max(1, Math.round(w * Math.min(zoom, 1.5)))}px ${style} ${b.color}`;
};

interface Props {
  sheet: SheetData;
  sheetIndex: number;
  engine: Engine;
  sel: Sel;
  zoom: number;
  showFormulas: boolean;
  /** The cell being typed in (its text is hidden; the editor goes on top). */
  editing: Pos | null;
  renderEditor: (rect: { x: number; y: number; w: number; h: number }, style: CellStyle) => ReactNode;
  /** While typing a formula: clicking cells puts their address in it. */
  pointing: boolean;
  onPoint: (range: Range, first: boolean) => void;
  /** References in the formula being typed, outlined in colour. */
  marks: RefMark[];
  /** The copied (or cut) cells, outlined with marching ants. */
  copied: Range | null;
  decorate?: (r: number, c: number, v: Scalar) => Decoration | null;
  onBeforeSelect: () => void;
  onSelect: (sel: Sel) => void;
  /** The mouse let go after selecting (the Format Painter paints then). */
  onSelectEnd?: () => void;
  onEdit: (p: Pos) => void;
  onFill: (source: Range, target: Range) => void;
  onFillDouble: () => void;
  onResize: (axis: "row" | "col", indexes: number[], size: number) => void;
  onAutoFit: (axis: "row" | "col", indexes: number[]) => void;
  onMenu: (e: ReactMouseEvent, kind: "cell" | "row" | "col") => void;
  onZoom: (by: number) => void;
  /** Moves the selected cells by dragging their border. */
  onMove: (from: Range, to: Pos, copy: boolean) => void;
  focusRef?: (el: HTMLDivElement | null) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onCopy: (e: React.ClipboardEvent) => void;
  onCut: (e: React.ClipboardEvent) => void;
  onPaste: (e: React.ClipboardEvent) => void;
}

type Drag =
  | { kind: "select"; add: boolean }
  | { kind: "point"; anchor: Pos }
  | { kind: "cols"; anchor: number }
  | { kind: "rows"; anchor: number }
  | { kind: "resize"; axis: "row" | "col"; index: number; start: number; orig: number; size: number; indexes: number[] }
  | { kind: "fill"; source: Range; target: Range }
  | { kind: "move"; from: Range; grab: Pos; to: Pos; copy: boolean };

interface Pane {
  key: string;
  /** Where the pane sits in the viewport. */
  left: number;
  top: number;
  width: number;
  height: number;
  rows: number[];
  cols: number[];
  /** Pixel position of a row or column inside the pane (zoomed). */
  x: (c: number) => number;
  y: (r: number) => number;
}

export function Grid(p: Props) {
  const { sheet, engine, zoom: z } = p;
  const scroller = useRef<HTMLDivElement>(null);
  /** The last press was a finger or pen, not a mouse: a tap, which can't double-click or grab an edge. */
  const touch = useRef(false);
  const [size, setSize] = useState({ w: 800, h: 400 });
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  const [grow, setGrow] = useState({ rows: 0, cols: 0 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<{ axis: "row" | "col"; index: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;

  const colAxis = useMemo(() => new Axis(sheet.cols, DEFAULT_COL_WIDTH, MAX_COLS), [sheet.cols]);
  const rowAxis = useMemo(() => new Axis(sheet.rows, DEFAULT_ROW_HEIGHT, MAX_ROWS), [sheet.rows]);
  const ext = useMemo(() => usedExtent(sheet), [sheet]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fr = sheet.freeze.rows;
  const fc = sheet.freeze.cols;
  const headings = sheet.headings;
  const topRow = rowAxis.at(rowAxis.start(fr) + scroll.y / z);
  const digits = String(Math.max(topRow + 60, fr + 1)).length;
  const HW = headings ? Math.round((Math.max(digits, 2) * 7 + 14) * Math.min(Math.max(z, 0.6), 2)) : 0;
  const HH = headings ? Math.round(20 * Math.min(Math.max(z, 0.6), 2)) : 0;
  const FW = colAxis.start(fc) * z;
  const FH = rowAxis.start(fr) * z;

  // How far the scroll bars reach: the cells in use, the selection, and a screenful more.
  const last = lastRange(p.sel);
  const rowsShown = Math.min(MAX_ROWS, Math.max(ext.rows, last.r2, p.sel.active.r, fr) + Math.ceil(size.h / (DEFAULT_ROW_HEIGHT * z)) + 40 + grow.rows);
  const colsShown = Math.min(MAX_COLS, Math.max(ext.cols, last.c2 === MAX_COLS - 1 ? 0 : last.c2, p.sel.active.c, fc) + Math.ceil(size.w / (DEFAULT_COL_WIDTH * z)) + 10 + grow.cols);
  const totalW = HW + FW + (colAxis.start(colsShown) - colAxis.start(fc)) * z;
  const totalH = HH + FH + (rowAxis.start(rowsShown) - rowAxis.start(fr)) * z;

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setScroll({ x: el.scrollLeft, y: el.scrollTop });
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 300 && rowsShown < MAX_ROWS) setGrow((g) => ({ ...g, rows: g.rows + 200 }));
    if (el.scrollLeft + el.clientWidth > el.scrollWidth - 300 && colsShown < MAX_COLS) setGrow((g) => ({ ...g, cols: g.cols + 20 }));
  };

  // ---- Panes ----

  const visible = (axis: Axis, from: number, base: number, offset: number, length: number, end: number) => {
    const out: number[] = [];
    const startPx = axis.start(base) + offset / z;
    for (let i = Math.max(from, axis.at(startPx)); i < end; i++) {
      if (axis.start(i) > startPx + length / z) break;
      if (axis.size(i) > 0) out.push(i);
    }
    return out;
  };
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const frozenRows = range(fr).filter((r) => rowAxis.size(r) > 0);
  const frozenCols = range(fc).filter((c) => colAxis.size(c) > 0);
  const mainW = Math.max(0, size.w - HW - FW);
  const mainH = Math.max(0, size.h - HH - FH);
  const mainRows = visible(rowAxis, fr, fr, scroll.y, mainH, MAX_ROWS);
  const mainCols = visible(colAxis, fc, fc, scroll.x, mainW, MAX_COLS);
  const xMain = (c: number) => (colAxis.start(c) - colAxis.start(fc)) * z - scroll.x;
  const yMain = (r: number) => (rowAxis.start(r) - rowAxis.start(fr)) * z - scroll.y;
  const xFrozen = (c: number) => colAxis.start(c) * z;
  const yFrozen = (r: number) => rowAxis.start(r) * z;
  const panes: Pane[] = [
    { key: "main", left: HW + FW, top: HH + FH, width: mainW, height: mainH, rows: mainRows, cols: mainCols, x: xMain, y: yMain },
    ...(fr ? [{ key: "top", left: HW + FW, top: HH, width: mainW, height: FH, rows: frozenRows, cols: mainCols, x: xMain, y: yFrozen }] : []),
    ...(fc ? [{ key: "left", left: HW, top: HH + FH, width: FW, height: mainH, rows: mainRows, cols: frozenCols, x: xFrozen, y: yMain }] : []),
    ...(fr && fc ? [{ key: "corner", left: HW, top: HH, width: FW, height: FH, rows: frozenRows, cols: frozenCols, x: xFrozen, y: yFrozen }] : []),
  ];

  /** The pane a cell is drawn in. */
  const paneOf = (pos: Pos) => panes.find((pn) => (pos.r < fr) === (pn.key === "top" || pn.key === "corner") && (pos.c < fc) === (pn.key === "left" || pn.key === "corner")) ?? panes[0];

  // ---- Scrolling the active cell into view ----

  const focus = p.sel.focus;
  useEffect(() => {
    const el = scroller.current;
    if (!el || dragRef.current) return;
    const m = mergeAt(sheet, focus);
    const r = m ? m.r1 : focus.r;
    const c = m ? m.c1 : focus.c;
    if (r >= fr) {
      const top = (rowAxis.start(r) - rowAxis.start(fr)) * z;
      const bottom = top + rowAxis.size(r) * z;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (bottom > el.scrollTop + mainH) el.scrollTop = Math.max(0, bottom - mainH);
    }
    if (c >= fc && !(lastRange(p.sel).c1 === 0 && lastRange(p.sel).c2 === MAX_COLS - 1)) {
      const left = (colAxis.start(c) - colAxis.start(fc)) * z;
      const right = left + colAxis.size(c) * z;
      if (left < el.scrollLeft) el.scrollLeft = left;
      else if (right > el.scrollLeft + mainW) el.scrollLeft = Math.max(0, Math.min(left, right - mainW));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.r, focus.c, sheet.id]);

  // Back to the top-left when another sheet is shown.
  useEffect(() => {
    const el = scroller.current;
    if (el) {
      el.scrollTop = 0;
      el.scrollLeft = 0;
    }
    setGrow({ rows: 0, cols: 0 });
  }, [sheet.id]);

  // Ctrl (or Cmd) and the wheel zoom, as in Excel.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      p.onZoom(e.deltaY < 0 ? 10 : -10);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [p]);

  // ---- From the mouse to a cell ----

  const viewport = useRef<HTMLDivElement>(null);
  const cellAt = useCallback(
    (clientX: number, clientY: number): Pos => {
      const box = viewport.current!.getBoundingClientRect();
      const x = clientX - box.left;
      const y = clientY - box.top;
      const inFrozenCol = x < HW + FW && fc > 0;
      const inFrozenRow = y < HH + FH && fr > 0;
      const c = inFrozenCol ? colAxis.at(Math.max(0, x - HW) / z) : colAxis.at(colAxis.start(fc) + (Math.max(x - HW - FW, 0) + scroll.x) / z);
      const r = inFrozenRow ? rowAxis.at(Math.max(0, y - HH) / z) : rowAxis.at(rowAxis.start(fr) + (Math.max(y - HH - FH, 0) + scroll.y) / z);
      return { r: Math.min(Math.max(r, 0), MAX_ROWS - 1), c: Math.min(Math.max(c, 0), MAX_COLS - 1) };
    },
    [HW, FW, HH, FH, fc, fr, colAxis, rowAxis, scroll, z],
  );

  // Dragging: follow the mouse anywhere, and scroll when it goes past the edge.
  useEffect(() => {
    if (!drag) return;
    let lastMove: MouseEvent | null = null;
    const apply = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const pos = cellAt(e.clientX, e.clientY);
      if (d.kind === "select") {
        const sel = { ...p.sel, focus: pos };
        const ranges = p.sel.ranges.slice(0, -1);
        ranges.push(expandForMerges(sheet, normalize({ r1: sel.anchor.r, c1: sel.anchor.c, r2: pos.r, c2: pos.c })));
        p.onSelect({ ...sel, ranges });
      } else if (d.kind === "point") {
        p.onPoint(expandForMerges(sheet, normalize({ r1: d.anchor.r, c1: d.anchor.c, r2: pos.r, c2: pos.c })), false);
      } else if (d.kind === "cols") {
        const a = Math.min(d.anchor, pos.c);
        const b = Math.max(d.anchor, pos.c);
        const ranges = p.sel.ranges.slice(0, -1);
        ranges.push({ r1: 0, c1: a, r2: MAX_ROWS - 1, c2: b });
        p.onSelect({ ...p.sel, focus: { r: p.sel.focus.r, c: pos.c }, ranges });
      } else if (d.kind === "rows") {
        const a = Math.min(d.anchor, pos.r);
        const b = Math.max(d.anchor, pos.r);
        const ranges = p.sel.ranges.slice(0, -1);
        ranges.push({ r1: a, c1: 0, r2: b, c2: MAX_COLS - 1 });
        p.onSelect({ ...p.sel, focus: { r: pos.r, c: p.sel.focus.c }, ranges });
      } else if (d.kind === "resize") {
        const delta = ((d.axis === "col" ? e.clientX : e.clientY) - d.start) / z;
        setDrag({ ...d, size: Math.max(0, Math.round(d.orig + delta)) });
      } else if (d.kind === "fill") {
        const S = d.source;
        const dr = pos.r > S.r2 ? pos.r - S.r2 : pos.r < S.r1 ? pos.r - S.r1 : 0;
        const dc = pos.c > S.c2 ? pos.c - S.c2 : pos.c < S.c1 ? pos.c - S.c1 : 0;
        let target = S;
        if (Math.abs(dr) * DEFAULT_ROW_HEIGHT >= Math.abs(dc) * DEFAULT_COL_WIDTH && dr) target = dr > 0 ? { ...S, r2: pos.r } : { ...S, r1: pos.r };
        else if (dc) target = dc > 0 ? { ...S, c2: pos.c } : { ...S, c1: pos.c };
        setDrag({ ...d, target });
      } else if (d.kind === "move") {
        setDrag({ ...d, to: { r: Math.max(0, pos.r - d.grab.r), c: Math.max(0, pos.c - d.grab.c) }, copy: e.ctrlKey || e.metaKey || e.altKey });
      }
    };
    const move = (e: MouseEvent) => {
      lastMove = e;
      apply(e);
    };
    const tick = window.setInterval(() => {
      const el = scroller.current;
      const e = lastMove;
      if (!el || !e || !dragRef.current || dragRef.current.kind === "resize") return;
      const box = el.getBoundingClientRect();
      let dx = 0;
      let dy = 0;
      if (e.clientX > box.right - 4) dx = 30;
      else if (e.clientX < box.left + HW + FW && dragRef.current.kind !== "rows") dx = -30;
      if (e.clientY > box.bottom - 4) dy = 24;
      else if (e.clientY < box.top + HH + FH && dragRef.current.kind !== "cols") dy = -24;
      if (dx || dy) {
        el.scrollLeft += dx;
        el.scrollTop += dy;
        apply(e);
      }
    }, 50);
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (d.kind === "select" || d.kind === "cols" || d.kind === "rows") p.onSelectEnd?.();
      else if (d.kind === "resize") {
        p.onResize(d.axis, d.indexes, d.size);
      } else if (d.kind === "fill") {
        if (d.target !== d.source) p.onFill(d.source, d.target);
      } else if (d.kind === "move") {
        if (d.to.r !== d.from.r1 || d.to.c !== d.from.c1) p.onMove(d.from, d.to, d.copy);
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.clearInterval(tick);
    };
  }, [drag !== null, cellAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusGrid = () => scroller.current?.focus({ preventScroll: true });

  const onCellDown = (e: ReactMouseEvent) => {
    if (e.button === 2) {
      // A right-click outside the selection selects that cell first.
      const pos = cellAt(e.clientX, e.clientY);
      if (!p.sel.ranges.some((r) => pos.r >= r.r1 && pos.r <= r.r2 && pos.c >= r.c1 && pos.c <= r.c2)) {
        p.onBeforeSelect();
        p.onSelect(withMerge(selAt(pos)));
      }
      return;
    }
    if (e.button !== 0) return;
    const pos = cellAt(e.clientX, e.clientY);
    // On a touch screen, tapping the selected cell again starts typing in it (as in Excel's app),
    // since a double-tap is taken by the phone.
    if (touch.current && !p.pointing && !e.shiftKey) {
      const m = mergeAt(sheet, pos);
      const at = m ? { r: m.r1, c: m.c1 } : pos;
      const one = p.sel.ranges.length === 1 && (m ? p.sel.ranges[0].r1 === m.r1 && p.sel.ranges[0].c1 === m.c1 && p.sel.ranges[0].r2 === m.r2 && p.sel.ranges[0].c2 === m.c2 : p.sel.ranges[0].r1 === pos.r && p.sel.ranges[0].c1 === pos.c && p.sel.ranges[0].r2 === pos.r && p.sel.ranges[0].c2 === pos.c);
      if (one && p.sel.active.r === at.r && p.sel.active.c === at.c) {
        e.preventDefault();
        p.onEdit(at);
        return;
      }
    }
    if (p.pointing) {
      e.preventDefault();
      const m = mergeAt(sheet, pos);
      p.onPoint(m ?? { r1: pos.r, c1: pos.c, r2: pos.r, c2: pos.c }, true);
      setDrag({ kind: "point", anchor: pos });
      return;
    }
    e.preventDefault();
    p.onBeforeSelect();
    focusGrid();
    if (e.shiftKey) {
      const ranges = p.sel.ranges.slice(0, -1);
      ranges.push(expandForMerges(sheet, normalize({ r1: p.sel.anchor.r, c1: p.sel.anchor.c, r2: pos.r, c2: pos.c })));
      p.onSelect({ ...p.sel, focus: pos, ranges });
    } else if (e.ctrlKey || e.metaKey) {
      const m = mergeAt(sheet, pos);
      p.onSelect({ active: pos, anchor: pos, focus: pos, ranges: [...p.sel.ranges, m ?? { r1: pos.r, c1: pos.c, r2: pos.r, c2: pos.c }] });
    } else p.onSelect(withMerge(selAt(pos)));
    setDrag({ kind: "select", add: e.ctrlKey || e.metaKey });
  };

  const withMerge = (sel: Sel): Sel => {
    const m = mergeAt(sheet, sel.active);
    return m ? { ...sel, active: { r: m.r1, c: m.c1 }, anchor: { r: m.r1, c: m.c1 }, ranges: [m] } : sel;
  };

  // ---- Headers ----

  const selectedCols = new Set<number>();
  const selectedRows = new Set<number>();
  const fullCols = new Set<number>();
  const fullRows = new Set<number>();
  for (const r of p.sel.ranges) {
    const wide = r.c2 - r.c1 < 2000;
    const tall = r.r2 - r.r1 < 2000;
    if (wide) for (let c = r.c1; c <= r.c2; c++) (r.r1 === 0 && r.r2 === MAX_ROWS - 1 ? fullCols : selectedCols).add(c);
    if (tall) for (let i = r.r1; i <= r.r2; i++) (r.c1 === 0 && r.c2 === MAX_COLS - 1 ? fullRows : selectedRows).add(i);
    if (!wide) for (const c of mainCols) (r.r1 === 0 && r.r2 === MAX_ROWS - 1 ? fullCols : selectedCols).add(c);
    if (!tall) for (const i of mainRows) (r.c1 === 0 && r.c2 === MAX_COLS - 1 ? fullRows : selectedRows).add(i);
  }

  const headerFont = `${Math.round(11 * Math.min(Math.max(z, 0.7), 1.6))}px`;
  const resizing = drag?.kind === "resize" ? drag : null;

  const colHeader = (c: number, x: number) => {
    const w = (resizing?.axis === "col" && resizing.indexes.includes(c) ? resizing.size : colAxis.size(c)) * z;
    const full = fullCols.has(c);
    const part = selectedCols.has(c) || fullCols.has(c);
    return (
      <div
        key={c}
        className="absolute top-0 flex items-center justify-center border-r border-b border-slate-300 select-none"
        style={{
          left: x,
          width: w,
          height: HH,
          fontSize: headerFont,
          background: full ? "#d3f0e0" : part ? "#d2d2d2" : undefined,
          color: part ? ACCENT : undefined,
          fontWeight: part ? 600 : undefined,
          borderBottom: part ? `2px solid ${ACCENT}` : undefined,
        }}
      >
        {colName(c)}
      </div>
    );
  };

  const rowHeader = (r: number, y: number) => {
    const h = (resizing?.axis === "row" && resizing.indexes.includes(r) ? resizing.size : rowAxis.size(r)) * z;
    const full = fullRows.has(r);
    const part = selectedRows.has(r) || full;
    return (
      <div
        key={r}
        className="absolute left-0 flex items-center justify-end border-r border-b border-slate-300 pr-1 select-none"
        style={{
          top: y,
          height: h,
          width: HW,
          fontSize: headerFont,
          background: full ? "#d3f0e0" : part ? "#d2d2d2" : undefined,
          color: part ? ACCENT : undefined,
          fontWeight: part ? 600 : undefined,
          borderRight: part ? `2px solid ${ACCENT}` : undefined,
        }}
      >
        {r + 1}
      </div>
    );
  };

  const EDGE = 4;
  const headerDown = (axis: "row" | "col") => (e: ReactMouseEvent) => {
    const box = viewport.current!.getBoundingClientRect();
    const pos = cellAt(e.clientX, e.clientY);
    const along = axis === "col" ? e.clientX - box.left : e.clientY - box.top;
    // Near a border: resize the line before it.
    const index = axis === "col" ? pos.c : pos.r;
    const start = axis === "col" ? paneOf({ r: fr, c: index }).left + paneOf({ r: fr, c: index }).x(index) : paneOf({ r: index, c: fc }).top + paneOf({ r: index, c: fc }).y(index);
    const end = start + (axis === "col" ? colAxis.size(index) : rowAxis.size(index)) * z;
    let edge: number | null = null;
    if (Math.abs(along - end) <= EDGE) edge = index;
    else if (Math.abs(along - start) <= EDGE && index > 0) edge = index - 1;
    if (e.button === 2) {
      const sets = axis === "col" ? fullCols : fullRows;
      if (!sets.has(index)) {
        p.onBeforeSelect();
        p.onSelect(axis === "col" ? colSel(index, index) : rowSel(index, index));
      }
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    if (edge !== null) {
      const full = axis === "col" ? fullCols : fullRows;
      const indexes = full.has(edge) ? [...full] : [edge];
      if (e.detail === 2) {
        p.onAutoFit(axis, indexes);
        return;
      }
      const orig = axis === "col" ? colAxis.size(edge) : rowAxis.size(edge);
      setDrag({ kind: "resize", axis, index: edge, start: axis === "col" ? e.clientX : e.clientY, orig, size: orig, indexes });
      return;
    }
    if (p.pointing) {
      const r: Range = axis === "col" ? { r1: 0, c1: index, r2: MAX_ROWS - 1, c2: index } : { r1: index, c1: 0, r2: index, c2: MAX_COLS - 1 };
      p.onPoint(r, true);
      return;
    }
    p.onBeforeSelect();
    focusGrid();
    if (e.shiftKey) {
      const a = axis === "col" ? p.sel.anchor.c : p.sel.anchor.r;
      p.onSelect(axis === "col" ? { ...colSel(a, index), active: p.sel.active, anchor: p.sel.anchor } : { ...rowSel(a, index), active: p.sel.active, anchor: p.sel.anchor });
      setDrag(axis === "col" ? { kind: "cols", anchor: a } : { kind: "rows", anchor: a });
      return;
    }
    const next = axis === "col" ? colSel(index, index) : rowSel(index, index);
    if (e.ctrlKey || e.metaKey) p.onSelect({ ...next, ranges: [...p.sel.ranges, ...next.ranges] });
    else p.onSelect(next);
    setDrag(axis === "col" ? { kind: "cols", anchor: index } : { kind: "rows", anchor: index });
  };

  const colSel = (a: number, b: number): Sel => {
    const top = { r: fr > 0 && scroll.y === 0 ? 0 : mainRows[0] ?? 0, c: Math.min(a, b) };
    return { active: { r: top.r, c: a }, anchor: { r: 0, c: a }, focus: { r: top.r, c: b }, ranges: [{ r1: 0, c1: Math.min(a, b), r2: MAX_ROWS - 1, c2: Math.max(a, b) }] };
  };
  const rowSel = (a: number, b: number): Sel => {
    const left = mainCols[0] ?? 0;
    return { active: { r: a, c: left }, anchor: { r: a, c: 0 }, focus: { r: b, c: left }, ranges: [{ r1: Math.min(a, b), c1: 0, r2: Math.max(a, b), c2: MAX_COLS - 1 }] };
  };

  const headerMove = (axis: "row" | "col") => (e: ReactMouseEvent<HTMLDivElement>) => {
    if (drag) return;
    const box = viewport.current!.getBoundingClientRect();
    const pos = cellAt(e.clientX, e.clientY);
    const along = axis === "col" ? e.clientX - box.left : e.clientY - box.top;
    const index = axis === "col" ? pos.c : pos.r;
    const pane = axis === "col" ? paneOf({ r: fr, c: index }) : paneOf({ r: index, c: fc });
    const start = axis === "col" ? pane.left + pane.x(index) : pane.top + pane.y(index);
    const end = start + (axis === "col" ? colAxis.size(index) : rowAxis.size(index)) * z;
    const near = Math.abs(along - end) <= EDGE ? index : Math.abs(along - start) <= EDGE && index > 0 ? index - 1 : null;
    setHover(near === null ? null : { axis, index: near });
  };

  // ---- Cells ----

  const editing = p.editing;
  const isEmpty = (r: number, c: number) => {
    const cell = sheet.cells[cellKey(r, c)];
    return !cell || cell.v === "";
  };

  /** Draws one pane's cells: fills and grid lines, then borders, then text (which may spill). */
  function paneCells(pane: Pane) {
    const backs: ReactNode[] = [];
    const borders: ReactNode[] = [];
    const texts: ReactNode[] = [];
    const hiddenRight = new Set<string>();
    const lastCol = pane.cols[pane.cols.length - 1] ?? 0;
    const firstCol = pane.cols[0] ?? 0;
    const doneMerges = new Set<string>();

    const rectOf = (r1: number, c1: number, r2: number, c2: number) => ({
      x: pane.x(c1),
      y: pane.y(r1),
      w: (colAxis.start(c2 + 1) - colAxis.start(c1)) * z,
      h: (rowAxis.start(r2 + 1) - rowAxis.start(r1)) * z,
    });

    const textFor = (r: number, c: number, rect: { x: number; y: number; w: number; h: number }, merged: boolean, key: string) => {
      if (editing && editing.r === r && editing.c === c) return;
      const cell = sheet.cells[cellKey(r, c)];
      let style = styleAt(sheet, r, c);
      const formula = cell?.v.startsWith("=") && cell.v.length > 1;
      const value: Scalar = p.showFormulas && formula ? cell!.v : cell ? engine.get(p.sheetIndex, r, c) : null;
      const deco = p.decorate?.(r, c, value);
      if (deco?.style) style = { ...style, ...deco.style };
      if (deco?.bar) {
        const bar = deco.bar;
        backs.push(
          <div
            key={`bar${key}`}
            className="pointer-events-none absolute"
            style={{
              left: rect.x + 2 * z,
              top: rect.y + 2 * z,
              width: Math.max(0, (rect.w - 4 * z) * bar.size),
              height: Math.max(0, rect.h - 4 * z),
              background: `linear-gradient(90deg, ${bar.color}, ${bar.color}33)`,
              border: `1px solid ${bar.color}`,
            }}
          />,
        );
      }
      if (value === null || value === "") return;
      const shown = p.showFormulas && formula ? { text: cell!.v, align: "left" as const, isNumber: false, color: undefined } : shownText(value, style, rect.w, z);
      if (shown.text === "") return;
      const align = style.align === "fill" ? "left" : style.align === "justify" ? "left" : (style.align ?? (p.showFormulas ? "left" : shown.align));
      let x = rect.x;
      let w = rect.w;
      const wrap = style.wrap || style.align === "justify";
      // Text that doesn't fit runs on into empty cells next to it.
      if (!merged && !wrap && !shown.isNumber && !isError(value) && typeof value === "string") {
        const need = textWidth(shown.text, fontCss(style, z)) + (4 + (style.indent ?? 0) * 9) * z;
        if (need > rect.w) {
          if (align === "left" || align === "center") {
            let c2 = c;
            let right = rect.x + rect.w;
            const goal = align === "center" ? rect.x + rect.w / 2 + need / 2 : rect.x + need;
            while (right < goal && c2 + 1 <= Math.max(lastCol, c) + 1 && c2 + 1 < MAX_COLS && isEmpty(r, c2 + 1) && !mergeAt(sheet, { r, c: c2 + 1 })) {
              hiddenRight.add(cellKey(r, c2));
              c2++;
              right += colAxis.size(c2) * z;
            }
            w = right - x;
          }
          if (align === "right" || align === "center") {
            let c1 = c;
            let left = rect.x;
            const goal = align === "center" ? rect.x + rect.w / 2 - need / 2 : rect.x + rect.w - need;
            while (left > goal && c1 - 1 >= Math.max(0, firstCol - 1) && c1 - 1 >= 0 && isEmpty(r, c1 - 1) && !mergeAt(sheet, { r, c: c1 - 1 })) {
              c1--;
              hiddenRight.add(cellKey(r, c1));
              left -= colAxis.size(c1) * z;
            }
            w += x - left;
            x = left;
          }
        }
      }
      const indent = (style.indent ?? 0) * 9 * z;
      const valign = style.valign ?? "bottom";
      const css: CSSProperties = {
        left: x,
        top: rect.y,
        width: w,
        height: rect.h,
        font: fontCss(style, z),
        color: shown.color ?? style.color ?? "#000000",
        textDecoration: [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean).join(" ") || undefined,
        textDecorationStyle: style.underline === "double" ? "double" : undefined,
        justifyContent: align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start",
        alignItems: valign === "top" ? "flex-start" : valign === "middle" ? "center" : "flex-end",
        textAlign: align === "center" ? "center" : align === "right" ? "right" : "left",
        paddingLeft: (align === "left" ? 2 * z + indent : 2 * z),
        paddingRight: (align === "right" ? 2 * z + indent : 2 * z),
        paddingBottom: valign === "bottom" ? 1 * z : 0,
        whiteSpace: wrap ? "pre-wrap" : "pre",
        overflowWrap: wrap ? "anywhere" : undefined,
        lineHeight: 1.2,
      };
      let text = shown.text;
      if (style.align === "fill" && text) {
        const unit = textWidth(text, fontCss(style, z)) || 1;
        text = text.repeat(Math.max(1, Math.floor((rect.w - 4 * z) / unit)));
      }
      texts.push(
        <div key={`t${key}`} className="pointer-events-none absolute flex overflow-hidden" style={css}>
          {wrap ? <span className="w-full">{text}</span> : text}
          {cell?.link && <span className="sr-only"> (link)</span>}
        </div>,
      );
    };

    for (const r of pane.rows) {
      for (const c of pane.cols) {
        const key = cellKey(r, c);
        const m = mergeAt(sheet, { r, c });
        if (m) {
          const mk = `${m.r1}:${m.c1}`;
          if (doneMerges.has(mk)) continue;
          doneMerges.add(mk);
          const rect = rectOf(m.r1, m.c1, m.r2, m.c2);
          const style = styleAt(sheet, m.r1, m.c1);
          backs.push(<div key={`m${mk}`} className="absolute" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: style.fill ?? "#ffffff", borderRight: sheet.gridlines ? `1px solid ${GRID_LINE}` : undefined, borderBottom: sheet.gridlines ? `1px solid ${GRID_LINE}` : undefined }} />);
          drawBorders(m.r1, m.c1, rect, style, `m${mk}`);
          textFor(m.r1, m.c1, rect, true, mk);
          continue;
        }
        const rect = { x: pane.x(c), y: pane.y(r), w: colAxis.size(c) * z, h: rowAxis.size(r) * z };
        const style = styleAt(sheet, r, c);
        const cell = sheet.cells[key];
        if (cell?.v || style.fill) textFor(r, c, rect, false, key);
        if (style.fill || style.borders || cell?.note) {
          if (style.fill) backs.push(<div key={`f${key}`} className="absolute" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, background: style.fill }} />);
          drawBorders(r, c, rect, style, key);
        }
        if (cell?.note)
          borders.push(
            <div
              key={`n${key}`}
              className="pointer-events-none absolute"
              style={{ left: rect.x + rect.w - 6 * z, top: rect.y, width: 0, height: 0, borderTop: `${6 * z}px solid #d32f2f`, borderLeft: `${6 * z}px solid transparent` }}
            />,
          );
      }
    }

    function drawBorders(r: number, c: number, rect: { x: number; y: number; w: number; h: number }, style: CellStyle, key: string) {
      const b = style.borders;
      if (!b) return;
      borders.push(
        <div
          key={`b${key}`}
          className="pointer-events-none absolute box-border"
          style={{
            left: rect.x - 1,
            top: rect.y - 1,
            width: rect.w + 1,
            height: rect.h + 1,
            borderTop: borderCss(b.top, z),
            borderLeft: borderCss(b.left, z),
            borderRight: borderCss(b.right, z),
            borderBottom: borderCss(b.bottom, z),
          }}
        />,
      );
      void r;
      void c;
    }

    // Grid lines: one line per row and column, broken where text spills over or a cell is filled.
    const lines: ReactNode[] = [];
    if (sheet.gridlines) {
      const width = pane.cols.length ? pane.x(lastCol) + colAxis.size(lastCol) * z : 0;
      const lastRow = pane.rows[pane.rows.length - 1] ?? 0;
      const height = pane.rows.length ? pane.y(lastRow) + rowAxis.size(lastRow) * z : 0;
      const top = pane.rows.length ? pane.y(pane.rows[0]) : 0;
      const left = pane.cols.length ? pane.x(pane.cols[0]) : 0;
      for (const r of pane.rows) {
        const y = pane.y(r) + rowAxis.size(r) * z - 1;
        lines.push(<div key={`h${r}`} className="absolute" style={{ left, top: y, width: width - left, height: 1, background: GRID_LINE }} />);
      }
      for (const c of pane.cols) {
        const x = pane.x(c) + colAxis.size(c) * z - 1;
        // Broken where text spills across, row by row.
        let runStart: number | null = null;
        const segments: [number, number][] = [];
        for (const r of pane.rows) {
          const hidden = hiddenRight.has(cellKey(r, c));
          const y0 = pane.y(r);
          const y1 = y0 + rowAxis.size(r) * z;
          if (!hidden && runStart === null) runStart = y0;
          if (hidden && runStart !== null) {
            segments.push([runStart, y0]);
            runStart = null;
          }
          if (r === lastRow && runStart !== null) segments.push([runStart, y1]);
        }
        segments.forEach(([a, b], i) => lines.push(<div key={`v${c}_${i}`} className="absolute" style={{ left: x, top: a, width: 1, height: b - a, background: GRID_LINE }} />));
      }
      void top;
      void height;
    }
    return { backs, lines, borders, texts };
  }

  // ---- Selection and other outlines ----

  const outline = (pane: Pane, r: Range, css: CSSProperties, key: string, inset = 0) => {
    const R = normalize(r);
    const r2 = Math.min(R.r2, rowsShown + 2);
    const c2 = Math.min(R.c2, colsShown + 2);
    const x = pane.x(R.c1);
    const y = pane.y(R.r1);
    const w = (colAxis.start(c2 + 1) - colAxis.start(R.c1)) * z;
    const h = (rowAxis.start(r2 + 1) - rowAxis.start(R.r1)) * z;
    return <div key={key} className="pointer-events-none absolute box-border" style={{ left: x - 1 + inset, top: y - 1 + inset, width: w + 1 - inset * 2, height: h + 1 - inset * 2, ...css }} />;
  };

  function paneOverlays(pane: Pane): ReactNode[] {
    const out: ReactNode[] = [];
    const many = p.sel.ranges.length > 1 || p.sel.ranges.some((r) => r.r1 !== r.r2 || r.c1 !== r.c2);
    // The active cell stays white inside a shaded selection, as in Excel.
    const am = mergeAt(sheet, p.sel.active) ?? { r1: p.sel.active.r, c1: p.sel.active.c, r2: p.sel.active.r, c2: p.sel.active.c };
    p.sel.ranges.forEach((r, i) => {
      if (!many) return;
      const R = normalize(r);
      const holds = am.r1 >= R.r1 && am.r2 <= R.r2 && am.c1 >= R.c1 && am.c2 <= R.c2 && i === p.sel.ranges.length - 1;
      if (!holds) {
        out.push(outline(pane, R, { background: SELECT_FILL }, `s${i}`));
        return;
      }
      const parts: Range[] = [
        { r1: R.r1, c1: R.c1, r2: am.r1 - 1, c2: R.c2 },
        { r1: am.r2 + 1, c1: R.c1, r2: R.r2, c2: R.c2 },
        { r1: am.r1, c1: R.c1, r2: am.r2, c2: am.c1 - 1 },
        { r1: am.r1, c1: am.c2 + 1, r2: am.r2, c2: R.c2 },
      ].filter((x) => x.r1 <= x.r2 && x.c1 <= x.c2);
      parts.forEach((x, j) => out.push(outline(pane, x, { background: SELECT_FILL }, `s${i}_${j}`)));
    });
    const L = lastRange(p.sel);
    if (!editing) {
      out.push(outline(pane, L, { border: `2px solid ${ACCENT}` }, "sel"));
      if (p.sel.ranges.length > 1) out.push(outline(pane, am, { border: `1px solid ${ACCENT}` }, "act"));
    } else out.push(outline(pane, am, { border: `2px solid ${ACCENT}` }, "act"));
    for (const [i, m] of p.marks.entries()) out.push(outline(pane, m.range, { border: `2px solid ${m.color}`, background: `${m.color}14` }, `ref${i}`));
    if (p.copied) out.push(outline(pane, p.copied, { border: `2px dashed ${ACCENT}` }, "copied"));
    if (drag?.kind === "fill") out.push(outline(pane, drag.target, { border: "2px dashed #555" }, "fill"));
    if (drag?.kind === "move") {
      const f = drag.from;
      out.push(outline(pane, { r1: drag.to.r, c1: drag.to.c, r2: drag.to.r + f.r2 - f.r1, c2: drag.to.c + f.c2 - f.c1 }, { border: `2px solid #777` }, "move"));
    }
    return out;
  }

  // The little square at the corner of the selection: drag it to fill.
  const L = lastRange(p.sel);
  const handlePane = paneOf({ r: Math.min(L.r2, rowsShown), c: Math.min(L.c2, colsShown) });
  const handle =
    !editing && p.sel.ranges.length === 1
      ? {
          x: handlePane.left + handlePane.x(Math.min(L.c2, colsShown)) + colAxis.size(Math.min(L.c2, colsShown)) * z - 4,
          y: handlePane.top + handlePane.y(Math.min(L.r2, rowsShown)) + rowAxis.size(Math.min(L.r2, rowsShown)) * z - 4,
        }
      : null;

  // The edge of the selection: grab it to move the cells.
  const nearSelectionEdge = (e: ReactMouseEvent) => {
    if (editing || p.pointing || p.sel.ranges.length !== 1) return false;
    const pane = paneOf({ r: L.r1, c: L.c1 });
    const box = viewport.current!.getBoundingClientRect();
    const x = e.clientX - box.left - pane.left;
    const y = e.clientY - box.top - pane.top;
    const x1 = pane.x(L.c1);
    const y1 = pane.y(L.r1);
    const x2 = x1 + (colAxis.start(Math.min(L.c2, colsShown) + 1) - colAxis.start(L.c1)) * z;
    const y2 = y1 + (rowAxis.start(Math.min(L.r2, rowsShown) + 1) - rowAxis.start(L.r1)) * z;
    const inY = y >= y1 - 3 && y <= y2 + 3;
    const inX = x >= x1 - 3 && x <= x2 + 3;
    return (inY && (Math.abs(x - x1) <= 3 || Math.abs(x - x2) <= 3)) || (inX && (Math.abs(y - y1) <= 3 || Math.abs(y - y2) <= 3));
  };
  const [edgeHover, setEdgeHover] = useState(false);

  const editorPane = editing ? paneOf(editing) : null;
  const editMerge = editing ? mergeAt(sheet, editing) : undefined;
  const editRect =
    editing && editorPane
      ? {
          x: editorPane.left + editorPane.x(editMerge?.c1 ?? editing.c),
          y: editorPane.top + editorPane.y(editMerge?.r1 ?? editing.r),
          w: (editMerge ? colAxis.start(editMerge.c2 + 1) - colAxis.start(editMerge.c1) : colAxis.size(editing.c)) * z,
          h: (editMerge ? rowAxis.start(editMerge.r2 + 1) - rowAxis.start(editMerge.r1) : rowAxis.size(editing.r)) * z,
        }
      : null;

  const cursor =
    drag?.kind === "resize" || hover
      ? (drag?.kind === "resize" ? drag.axis : hover?.axis) === "col"
        ? "col-resize"
        : "row-resize"
      : drag?.kind === "move" || edgeHover
        ? "move"
        : undefined;

  return (
    <div
      ref={(el) => {
        scroller.current = el;
        p.focusRef?.(el);
      }}
      tabIndex={0}
      role="grid"
      aria-label={`${sheet.name} cells`}
      aria-rowcount={MAX_ROWS}
      aria-colcount={MAX_COLS}
      onScroll={onScroll}
      onPointerDownCapture={(e) => (touch.current = e.pointerType !== "mouse")}
      onKeyDown={p.onKeyDown}
      onCopy={p.onCopy}
      onCut={p.onCut}
      onPaste={p.onPaste}
      className="relative min-h-0 flex-1 overflow-auto bg-white outline-none"
      style={{ cursor }}
    >
      <div style={{ width: Math.max(totalW, size.w), height: Math.max(totalH, size.h), position: "relative" }}>
        <div
          ref={viewport}
          className="sticky top-0 left-0 overflow-hidden"
          style={{ width: size.w, height: size.h }}
          onContextMenu={(e) => {
            const box = viewport.current!.getBoundingClientRect();
            const x = e.clientX - box.left;
            const y = e.clientY - box.top;
            p.onMenu(e, y < HH ? "col" : x < HW ? "row" : "cell");
          }}
        >
          {panes.map((pane) => {
            const { backs, lines, borders, texts } = paneCells(pane);
            return (
              <div
                key={pane.key}
                className="absolute overflow-hidden"
                style={{ left: pane.left, top: pane.top, width: pane.width, height: pane.height }}
                onMouseDown={(e) => {
                  if (e.button === 0 && !touch.current && nearSelectionEdge(e)) {
                    e.preventDefault();
                    p.onBeforeSelect();
                    const pos = cellAt(e.clientX, e.clientY);
                    setDrag({ kind: "move", from: L, grab: { r: Math.max(0, pos.r - L.r1), c: Math.max(0, pos.c - L.c1) }, to: { r: L.r1, c: L.c1 }, copy: e.ctrlKey || e.metaKey || e.altKey });
                    return;
                  }
                  onCellDown(e);
                }}
                onMouseMove={(e) => {
                  if (!drag) setEdgeHover(nearSelectionEdge(e));
                }}
                onDoubleClick={(e) => {
                  if (p.pointing) return;
                  const pos = cellAt(e.clientX, e.clientY);
                  const m = mergeAt(sheet, pos);
                  p.onEdit(m ? { r: m.r1, c: m.c1 } : pos);
                }}
              >
                {backs}
                {lines}
                {borders}
                {texts}
                {paneOverlays(pane)}
              </div>
            );
          })}

          {resizing &&
            (() => {
              const pane = resizing.axis === "col" ? paneOf({ r: fr, c: resizing.index }) : paneOf({ r: resizing.index, c: fc });
              const at = resizing.axis === "col" ? pane.left + pane.x(resizing.index) + resizing.size * z : pane.top + pane.y(resizing.index) + resizing.size * z;
              return (
                <>
                  <div className="pointer-events-none absolute z-20" style={resizing.axis === "col" ? { left: at - 1, top: 0, width: 1, height: size.h, background: "#555" } : { top: at - 1, left: 0, height: 1, width: size.w, background: "#555" }} />
                  <div className="pointer-events-none absolute z-20 rounded bg-slate-800 px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white" style={resizing.axis === "col" ? { left: at + 4, top: HH + 2 } : { left: HW + 4, top: at + 2 }}>
                    {resizing.axis === "col" ? `Width: ${(resizing.size / 7).toFixed(2)} (${resizing.size} pixels)` : `Height: ${(resizing.size * 0.75).toFixed(2)} (${resizing.size} pixels)`}
                  </div>
                </>
              );
            })()}

          {/* Lines where the frozen panes end. */}
          {fr > 0 && <div className="pointer-events-none absolute" style={{ left: 0, top: HH + FH - 1, width: size.w, height: 1, background: "#9ca3af" }} />}
          {fc > 0 && <div className="pointer-events-none absolute" style={{ left: HW + FW - 1, top: 0, width: 1, height: size.h, background: "#9ca3af" }} />}

          {headings && (
            <>
              <div
                className="absolute overflow-hidden bg-slate-100 text-slate-600"
                style={{ left: HW, top: 0, width: size.w - HW, height: HH }}
                onMouseDown={headerDown("col")}
                onMouseMove={headerMove("col")}
                onMouseLeave={() => setHover(null)}
              >
                {frozenCols.map((c) => colHeader(c, xFrozen(c)))}
                <div className="absolute top-0 overflow-hidden" style={{ left: FW, width: mainW, height: HH }}>
                  {mainCols.map((c) => colHeader(c, xMain(c)))}
                </div>
              </div>
              <div
                className="absolute overflow-hidden bg-slate-100 text-slate-600"
                style={{ left: 0, top: HH, width: HW, height: size.h - HH }}
                onMouseDown={headerDown("row")}
                onMouseMove={headerMove("row")}
                onMouseLeave={() => setHover(null)}
              >
                {frozenRows.map((r) => rowHeader(r, yFrozen(r)))}
                <div className="absolute left-0 overflow-hidden" style={{ top: FH, width: HW, height: mainH }}>
                  {mainRows.map((r) => rowHeader(r, yMain(r)))}
                </div>
              </div>
              <button
                type="button"
                aria-label="Select all"
                title="Select all (Ctrl+A)"
                onMouseDown={(e) => {
                  e.preventDefault();
                  p.onBeforeSelect();
                  focusGrid();
                  p.onSelect({ ...p.sel, anchor: { r: 0, c: 0 }, focus: p.sel.active, ranges: [{ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }] });
                }}
                className="absolute top-0 left-0 border-r border-b border-slate-300 bg-slate-100 hover:bg-slate-200"
                style={{ width: HW, height: HH }}
              >
                <svg aria-hidden viewBox="0 0 10 10" className="absolute right-0.5 bottom-0.5 h-2.5 w-2.5 text-slate-400">
                  <path d="M10 0 L10 10 L0 10 Z" fill="currentColor" />
                </svg>
              </button>
            </>
          )}

          {handle && (
            <div
              role="presentation"
              title="Drag to fill"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                p.onBeforeSelect();
                setDrag({ kind: "fill", source: L, target: L });
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                p.onFillDouble();
              }}
              className="absolute z-10 border border-white"
              style={{ left: handle.x, top: handle.y, width: 7, height: 7, background: ACCENT, cursor: "crosshair" }}
            />
          )}

          {editRect && p.renderEditor(editRect, styleAt(sheet, editing!.r, editing!.c))}
        </div>
      </div>
    </div>
  );
}
