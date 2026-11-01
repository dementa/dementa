// A workbook: its sheets, their cells, and how each cell looks. Everything here is plain data
// (saved as JSON for the draft) and never changed in place: edits make new objects, which is
// what Undo keeps.

import { MAX_COLS, MAX_ROWS, normalize, type Pos, type Range } from "./address";

export type BorderStyle = "thin" | "medium" | "thick" | "dashed" | "dotted" | "double";

export interface BorderLine {
  style: BorderStyle;
  color: string;
}

export interface Borders {
  top?: BorderLine;
  right?: BorderLine;
  bottom?: BorderLine;
  left?: BorderLine;
}

export interface CellStyle {
  font?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: "single" | "double";
  strike?: boolean;
  color?: string;
  fill?: string;
  /** Left to right. Missing means "General": text left, numbers right. */
  align?: "left" | "center" | "right" | "fill" | "justify";
  valign?: "top" | "middle" | "bottom";
  wrap?: boolean;
  indent?: number;
  /** Degrees, −90 to 90 (90 is reading upwards), or 255 for letters stacked top to bottom. */
  rotate?: number;
  /** An Excel number-format code; missing means General. */
  format?: string;
  borders?: Borders;
  /** Shrink text to fit the cell. */
  shrink?: boolean;
}

export interface Cell {
  /** What's in the cell: "=SUM(A1:A3)" for a formula, otherwise the value (see format.storedValue). */
  v: string;
  s?: CellStyle;
  /** A note (Excel's yellow comment). */
  note?: string;
  /** A hyperlink address. */
  link?: string;
}

export interface Line {
  /** Pixels; missing means the sheet's default. */
  size?: number;
  /** The size was worked out from the contents (not set by hand), so it follows them. */
  auto?: boolean;
  hidden?: boolean;
  /** Formatting of the whole row or column. */
  s?: CellStyle;
}

export interface SheetData {
  id: string;
  name: string;
  /** Keyed by cellKey(r, c). */
  cells: Record<string, Cell>;
  cols: Record<number, Line>;
  rows: Record<number, Line>;
  merges: Range[];
  /** Rows at the top and columns at the left that stay put when scrolling. */
  freeze: { rows: number; cols: number };
  gridlines: boolean;
  headings: boolean;
  /** The sheet tab's colour. */
  tab?: string;
  hidden?: boolean;
  /** Formatting of every cell (from selecting the whole sheet). */
  s?: CellStyle;
  /** Where the selection was, so switching sheets comes back to it. */
  sel?: { active: Pos; ranges: Range[] };
}

export interface Workbook {
  sheets: SheetData[];
  active: number;
}

export const DEFAULT_COL_WIDTH = 64;
export const DEFAULT_ROW_HEIGHT = 20;
export const DEFAULT_FONT = "Calibri";
export const DEFAULT_SIZE = 11;

export const cellKey = (r: number, c: number) => `${r}:${c}`;

export function keyPos(key: string): Pos {
  const i = key.indexOf(":");
  return { r: Number(key.slice(0, i)), c: Number(key.slice(i + 1)) };
}

let idCount = 0;
export const newId = () => `s${Date.now().toString(36)}${(idCount++).toString(36)}`;

export function newSheet(name: string): SheetData {
  return { id: newId(), name, cells: {}, cols: {}, rows: {}, merges: [], freeze: { rows: 0, cols: 0 }, gridlines: true, headings: true };
}

export function newWorkbook(): Workbook {
  return { sheets: [newSheet("Sheet1")], active: 0 };
}

/** "Sheet4" for a new sheet: one more than the highest number used. */
export function nextSheetName(book: Workbook, base = "Sheet"): string {
  const taken = new Set(book.sheets.map((s) => s.name.toLowerCase()));
  for (let n = book.sheets.length + 1; ; n++) if (!taken.has(`${base}${n}`.toLowerCase())) return `${base}${n}`;
}

/** Fixes up a workbook read back from storage or a file (missing fields, bad values). */
export function tidyWorkbook(book: Partial<Workbook> | null | undefined): Workbook {
  const sheets = (book?.sheets ?? []).filter(Boolean).map((s) => ({ ...newSheet(s.name || "Sheet"), ...s, id: s.id || newId() }));
  if (!sheets.length) return newWorkbook();
  return { sheets, active: Math.min(Math.max(0, book?.active ?? 0), sheets.length - 1) };
}

// ---- Sizes ----

export const colWidth = (sheet: SheetData, c: number) => {
  const line = sheet.cols[c];
  return line?.hidden ? 0 : (line?.size ?? DEFAULT_COL_WIDTH);
};

export const rowHeight = (sheet: SheetData, r: number) => {
  const line = sheet.rows[r];
  return line?.hidden ? 0 : (line?.size ?? DEFAULT_ROW_HEIGHT);
};

/**
 * Where rows or columns start, in pixels. Most have the default size, so only the different ones
 * are listed; that keeps a million rows quick.
 */
export class Axis {
  /** Indexes with their own size, in order, and the total difference they make up to each. */
  private custom: { at: number; size: number; before: number }[] = [];
  constructor(
    private lines: Record<number, Line>,
    private base: number,
    private count: number,
  ) {
    let extra = 0;
    for (const key of Object.keys(lines)
      .map(Number)
      .filter((n) => n < count)
      .sort((a, b) => a - b)) {
      const line = lines[key];
      if (!line.hidden && line.size === undefined) continue;
      const size = line.hidden ? 0 : (line.size ?? base);
      this.custom.push({ at: key, size, before: extra });
      extra += size - base;
    }
  }

  size(i: number) {
    const line = this.lines[i];
    return line?.hidden ? 0 : (line?.size ?? this.base);
  }

  /** Pixels from the start to the start of line i. */
  start(i: number): number {
    // Binary search for the custom lines before i.
    let lo = 0;
    let hi = this.custom.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.custom[mid].at < i) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return i * this.base;
    const last = this.custom[lo - 1];
    return i * this.base + last.before + (last.size - this.base);
  }

  /** The line at a pixel offset from the start. */
  at(px: number): number {
    if (px <= 0) return 0;
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.start(mid) <= px) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  get total() {
    return this.start(this.count);
  }
}

// ---- The cells in use ----

/** The last row and column with something in them (−1 when the sheet is empty). */
export function usedExtent(sheet: SheetData): { rows: number; cols: number } {
  let rows = -1;
  let cols = -1;
  for (const key in sheet.cells) {
    const i = key.indexOf(":");
    const r = Number(key.slice(0, i));
    const c = Number(key.slice(i + 1));
    if (r > rows) rows = r;
    if (c > cols) cols = c;
  }
  for (const m of sheet.merges) {
    rows = Math.max(rows, m.r2);
    cols = Math.max(cols, m.c2);
  }
  return { rows, cols };
}

/** The merged block a cell belongs to, if any. */
export function mergeAt(sheet: SheetData, p: Pos): Range | undefined {
  for (const m of sheet.merges) if (p.r >= m.r1 && p.r <= m.r2 && p.c >= m.c1 && p.c <= m.c2) return m;
  return undefined;
}

/** A range made bigger so it doesn't cut through any merged block. */
export function expandForMerges(sheet: SheetData, range: Range): Range {
  let r = normalize(range);
  for (let changed = true; changed; ) {
    changed = false;
    for (const m of sheet.merges) {
      if (m.r1 <= r.r2 && m.r2 >= r.r1 && m.c1 <= r.c2 && m.c2 >= r.c1) {
        const next = { r1: Math.min(r.r1, m.r1), c1: Math.min(r.c1, m.c1), r2: Math.max(r.r2, m.r2), c2: Math.max(r.c2, m.c2) };
        if (next.r1 !== r.r1 || next.c1 !== r.c1 || next.r2 !== r.r2 || next.c2 !== r.c2) {
          r = next;
          changed = true;
        }
      }
    }
  }
  return r;
}

/** How a cell looks, counting its sheet's, column's and row's formatting. */
export function styleAt(sheet: SheetData, r: number, c: number): CellStyle {
  const own = sheet.cells[cellKey(r, c)]?.s;
  const col = sheet.cols[c]?.s;
  const row = sheet.rows[r]?.s;
  if (!sheet.s && !col && !row) return own ?? {};
  return { ...sheet.s, ...col, ...row, ...own };
}

export const isWholeCols = (r: Range) => r.r1 === 0 && r.r2 === MAX_ROWS - 1;
export const isWholeRows = (r: Range) => r.c1 === 0 && r.c2 === MAX_COLS - 1;

/** Visits every cell in a range that has something in it, quickly even for whole columns. */
export function forEachCell(sheet: SheetData, range: Range, visit: (r: number, c: number, cell: Cell, key: string) => void) {
  const area = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);
  if (area > Object.keys(sheet.cells).length * 2) {
    for (const key in sheet.cells) {
      const i = key.indexOf(":");
      const r = Number(key.slice(0, i));
      const c = Number(key.slice(i + 1));
      if (r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2) visit(r, c, sheet.cells[key], key);
    }
    return;
  }
  for (let r = range.r1; r <= range.r2; r++)
    for (let c = range.c1; c <= range.c2; c++) {
      const key = cellKey(r, c);
      const cell = sheet.cells[key];
      if (cell) visit(r, c, cell, key);
    }
}

/** Drops style fields that are unset, and the style itself when nothing's left. */
export function tidyStyle(s: CellStyle | undefined): CellStyle | undefined {
  if (!s) return undefined;
  const out: CellStyle = {};
  for (const [k, v] of Object.entries(s) as [keyof CellStyle, unknown][]) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "borders") {
      const b = v as Borders;
      if (!b.top && !b.right && !b.bottom && !b.left) continue;
    }
    (out as Record<string, unknown>)[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A cell with nothing left in it (no value, style, note or link) is removed. */
export function putCell(cells: Record<string, Cell>, key: string, cell: Cell | undefined) {
  if (!cell || (!cell.v && !cell.s && !cell.note && !cell.link)) delete cells[key];
  else cells[key] = cell;
}
