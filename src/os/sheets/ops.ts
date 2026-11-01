// Changes to a workbook. Each takes the workbook and returns a new one (the old one is kept
// for Undo), changing only the sheets and cells it has to.

import { MAX_COLS, MAX_ROWS, normalize, overlaps, type Pos, type Range } from "./address";
import { compare, Engine } from "./formula";
import { dropSheetInFormula, followMove, renameInFormula, shiftForInsert, shiftFormula } from "./formula/refs";
import { DAYS, isError, MONTHS, readTyped, storeText, type Scalar } from "./format";
import {
  cellKey,
  forEachCell,
  isWholeCols,
  isWholeRows,
  keyPos,
  newId,
  newSheet,
  nextSheetName,
  putCell,
  styleAt,
  tidyStyle,
  type BorderLine,
  type Cell,
  type CellStyle,
  type Line,
  type SheetData,
  type Workbook,
} from "./model";

export function withSheet(book: Workbook, s: number, change: (sheet: SheetData) => SheetData): Workbook {
  const sheets = book.sheets.slice();
  sheets[s] = change(sheets[s]);
  return { ...book, sheets };
}

/** Every formula in the workbook, rewritten (for inserted rows, renamed sheets…). */
function rewriteFormulas(book: Workbook, change: (formula: string, home: string) => string): Workbook {
  let touched = false;
  const sheets = book.sheets.map((sheet) => {
    let cells: Record<string, Cell> | null = null;
    for (const key in sheet.cells) {
      const cell = sheet.cells[key];
      if (!cell.v.startsWith("=")) continue;
      const next = change(cell.v, sheet.name);
      if (next !== cell.v) {
        cells ??= { ...sheet.cells };
        cells[key] = { ...cell, v: next };
      }
    }
    if (!cells) return sheet;
    touched = true;
    return { ...sheet, cells };
  });
  return touched ? { ...book, sheets } : book;
}

// ---- Typing ----

/** Unclosed brackets and quotes are closed for you, as Excel offers to. */
export function tidyFormula(text: string): string {
  if (!text.startsWith("=")) return text;
  let quotes = 0;
  let depth = 0;
  for (const ch of text) {
    if (ch === '"') quotes++;
    else if (quotes % 2 === 0) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
  }
  let out = text;
  if (quotes % 2) out += '"';
  if (depth > 0) out += ")".repeat(depth);
  return out;
}

/** What someone typed into a cell, kept the way the cell should hold it (with an automatic number format, say). */
export function typedCell(old: Cell | undefined, text: string): Cell | undefined {
  if (text.startsWith("=") && text.length > 1) return { ...old, v: tidyFormula(text) };
  if (text.startsWith("+") && text.length > 1 && /^[+][A-Za-z(]/.test(text)) return { ...old, v: tidyFormula(`=${text.slice(1)}`) };
  if (old?.s?.format === "@") return { ...old, v: text === "" ? "" : text.startsWith("'") ? text : `'${text}` };
  const typed = readTyped(text);
  const cell: Cell = { ...old, v: typed.stored };
  if (typed.format && !old?.s?.format) cell.s = { ...old?.s, format: typed.format };
  // Typing a percentage into a cell already shown as a percentage keeps the cell's own format.
  return cell;
}

export function setInput(book: Workbook, s: number, p: Pos, text: string): Workbook {
  return withSheet(book, s, (sheet) => {
    const key = cellKey(p.r, p.c);
    const cells = { ...sheet.cells };
    putCell(cells, key, typedCell(sheet.cells[key], text));
    return { ...sheet, cells };
  });
}

/** The same entry in every cell of a selection (Ctrl+Enter); formulas move with each cell. */
export function setInputAll(book: Workbook, s: number, ranges: Range[], origin: Pos, text: string): Workbook {
  return withSheet(book, s, (sheet) => {
    const cells = { ...sheet.cells };
    for (const range of ranges)
      for (let r = range.r1; r <= range.r2; r++)
        for (let c = range.c1; c <= range.c2; c++) {
          const key = cellKey(r, c);
          const entry = text.startsWith("=") ? shiftFormula(tidyFormula(text), r - origin.r, c - origin.c) : text;
          putCell(cells, key, typedCell(sheet.cells[key], entry));
        }
    return { ...sheet, cells };
  });
}

// ---- Formatting ----

export type StyleChange = Partial<CellStyle> | ((s: CellStyle) => CellStyle);

const applyChange = (s: CellStyle | undefined, change: StyleChange): CellStyle | undefined =>
  tidyStyle(typeof change === "function" ? change({ ...s }) : { ...s, ...change });

/** Formats every cell of the ranges. Whole rows and columns (and the whole sheet) keep it for new cells too. */
export function applyStyle(book: Workbook, s: number, ranges: Range[], change: StyleChange): Workbook {
  return withSheet(book, s, (sheet) => {
    const cells = { ...sheet.cells };
    let cols = sheet.cols;
    let rows = sheet.rows;
    let sheetStyle = sheet.s;
    for (const raw of ranges) {
      const range = normalize(raw);
      const wholeCols = isWholeCols(range);
      const wholeRows = isWholeRows(range);
      if (wholeCols && wholeRows) {
        sheetStyle = applyChange(sheetStyle, change);
        cols = Object.fromEntries(Object.entries(cols).map(([k, l]) => [k, l.s ? { ...l, s: applyChange(l.s, change) } : l]));
        rows = Object.fromEntries(Object.entries(rows).map(([k, l]) => [k, l.s ? { ...l, s: applyChange(l.s, change) } : l]));
      } else if (wholeCols) {
        cols = { ...cols };
        for (let c = range.c1; c <= range.c2; c++) cols[c] = { ...cols[c], s: applyChange({ ...sheetStyle, ...cols[c]?.s }, change) };
        // Row formatting would otherwise win over the new column formatting where they cross.
        for (const [k, l] of Object.entries(rows)) if (l.s) for (let c = range.c1; c <= range.c2; c++) {
          const key = cellKey(Number(k), c);
          cells[key] = { ...cells[key], v: cells[key]?.v ?? "", s: applyChange({ ...l.s, ...cells[key]?.s }, change) };
        }
      } else if (wholeRows) {
        rows = { ...rows };
        for (let r = range.r1; r <= range.r2; r++) rows[r] = { ...rows[r], s: applyChange({ ...sheetStyle, ...rows[r]?.s }, change) };
      } else {
        for (let r = range.r1; r <= range.r2; r++)
          for (let c = range.c1; c <= range.c2; c++) {
            const key = cellKey(r, c);
            const old = cells[key];
            const base = old?.s ?? (sheet.cols[c]?.s || sheet.rows[r]?.s || sheet.s ? styleAt(sheet, r, c) : undefined);
            putCell(cells, key, { ...old, v: old?.v ?? "", s: applyChange(base, change) });
          }
        continue;
      }
      // Cells that already have their own formatting get the change as well.
      forEachCell({ ...sheet, cells }, range, (_r, _c, cell, key) => {
        if (cell.s) putCell(cells, key, { ...cell, s: applyChange(cell.s, change) });
      });
    }
    return { ...sheet, cells, cols, rows, s: sheetStyle };
  });
}

export type BorderKind =
  | "bottom"
  | "top"
  | "left"
  | "right"
  | "none"
  | "all"
  | "outside"
  | "thickOutside"
  | "bottomDouble"
  | "thickBottom"
  | "topBottom"
  | "topThickBottom"
  | "topDoubleBottom"
  | "inside";

/** The Borders button's choices, applied to each selected block. */
export function applyBorders(book: Workbook, s: number, ranges: Range[], kind: BorderKind, color = "#000000", style: BorderLine["style"] = "thin"): Workbook {
  let out = book;
  const line = (st: BorderLine["style"] = style): BorderLine => ({ style: st, color });
  for (const raw of ranges) {
    const R = normalize(raw);
    const cells: Range = { r1: R.r1, c1: R.c1, r2: Math.min(R.r2, R.r1 + 5000), c2: Math.min(R.c2, R.c1 + 500) };
    out = withSheet(out, s, (sheet) => {
      const next = { ...sheet.cells };
      for (let r = cells.r1; r <= cells.r2; r++)
        for (let c = cells.c1; c <= cells.c2; c++) {
          const key = cellKey(r, c);
          const old = next[key];
          const b = { ...(old?.s?.borders ?? {}) };
          const top = r === cells.r1;
          const bottom = r === cells.r2;
          const left = c === cells.c1;
          const right = c === cells.c2;
          switch (kind) {
            case "none":
              delete b.top;
              delete b.bottom;
              delete b.left;
              delete b.right;
              break;
            case "all":
              b.top = b.bottom = b.left = b.right = line();
              break;
            case "inside":
              if (!top) b.top = line();
              if (!bottom) b.bottom = line();
              if (!left) b.left = line();
              if (!right) b.right = line();
              break;
            case "outside":
            case "thickOutside": {
              const l = line(kind === "thickOutside" ? "thick" : style);
              if (top) b.top = l;
              if (bottom) b.bottom = l;
              if (left) b.left = l;
              if (right) b.right = l;
              break;
            }
            case "bottom":
              if (bottom) b.bottom = line();
              break;
            case "top":
              if (top) b.top = line();
              break;
            case "left":
              if (left) b.left = line();
              break;
            case "right":
              if (right) b.right = line();
              break;
            case "bottomDouble":
              if (bottom) b.bottom = line("double");
              break;
            case "thickBottom":
              if (bottom) b.bottom = line("thick");
              break;
            case "topBottom":
              if (top) b.top = line();
              if (bottom) b.bottom = line();
              break;
            case "topThickBottom":
              if (top) b.top = line();
              if (bottom) b.bottom = line("thick");
              break;
            case "topDoubleBottom":
              if (top) b.top = line();
              if (bottom) b.bottom = line("double");
              break;
          }
          const touched = kind === "none" || kind === "all" || kind === "inside" || ((kind === "outside" || kind === "thickOutside") && (top || bottom || left || right)) || (kind.toLowerCase().includes("bottom") && bottom) || (kind.startsWith("top") && top) || (kind === "left" && left) || (kind === "right" && right);
          if (!touched) continue;
          putCell(next, key, { ...old, v: old?.v ?? "", s: tidyStyle({ ...old?.s, borders: b }) });
        }
      return { ...sheet, cells: next };
    });
  }
  return out;
}

export type ClearWhat = "all" | "formats" | "contents" | "notes" | "links";

export function clearCells(book: Workbook, s: number, ranges: Range[], what: ClearWhat): Workbook {
  return withSheet(book, s, (sheet) => {
    const cells = { ...sheet.cells };
    let { cols, rows, s: sheetStyle } = sheet;
    for (const range of ranges) {
      forEachCell(sheet, normalize(range), (_r, _c, cell, key) => {
        if (what === "all") delete cells[key];
        else if (what === "contents") putCell(cells, key, { ...cell, v: "" });
        else if (what === "formats") putCell(cells, key, { ...cell, s: undefined });
        else if (what === "notes") putCell(cells, key, { ...cell, note: undefined });
        else putCell(cells, key, { ...cell, link: undefined });
      });
      if (what === "all" || what === "formats") {
        const R = normalize(range);
        if (isWholeCols(R) && isWholeRows(R)) {
          sheetStyle = undefined;
          cols = Object.fromEntries(Object.entries(cols).map(([k, l]) => [k, { ...l, s: undefined }]));
          rows = Object.fromEntries(Object.entries(rows).map(([k, l]) => [k, { ...l, s: undefined }]));
        } else if (isWholeCols(R)) {
          cols = { ...cols };
          for (let c = R.c1; c <= R.c2; c++) if (cols[c]) cols[c] = { ...cols[c], s: undefined };
        } else if (isWholeRows(R)) {
          rows = { ...rows };
          for (let r = R.r1; r <= R.r2; r++) if (rows[r]) rows[r] = { ...rows[r], s: undefined };
        }
      }
    }
    const merges = what === "all" || what === "formats" ? sheet.merges.filter((m) => !ranges.some((r) => overlaps(normalize(r), m))) : sheet.merges;
    return { ...sheet, cells, cols, rows, s: sheetStyle, merges };
  });
}

// ---- Rows and columns ----

/** Inserts (count > 0) or deletes (count < 0) rows or columns at `at`, moving everything after them. */
export function insertLines(book: Workbook, s: number, axis: "row" | "col", at: number, count: number): Workbook {
  const target = book.sheets[s];
  const max = axis === "row" ? MAX_ROWS : MAX_COLS;
  const moved = withSheet(book, s, (sheet) => {
    const cells: Record<string, Cell> = {};
    for (const key in sheet.cells) {
      const p = keyPos(key);
      const i = axis === "row" ? p.r : p.c;
      let j = i;
      if (count > 0 && i >= at) j = i + count;
      if (count < 0 && i >= at) {
        if (i < at - count) continue;
        j = i + count;
      }
      if (j >= max) continue;
      cells[axis === "row" ? cellKey(j, p.c) : cellKey(p.r, j)] = sheet.cells[key];
    }
    const shiftLines = (lines: Record<number, Line>) => {
      const out: Record<number, Line> = {};
      for (const [k, line] of Object.entries(lines)) {
        const i = Number(k);
        if (count > 0) out[i >= at ? i + count : i] = line;
        else if (i < at) out[i] = line;
        else if (i >= at - count) out[i + count] = line;
      }
      // New rows and columns take the formatting of the one before them, as in Excel.
      if (count > 0 && at > 0 && lines[at - 1]?.s) for (let i = at; i < at + count; i++) out[i] = { ...out[i], s: lines[at - 1].s };
      return out;
    };
    const merges: Range[] = [];
    for (const m of sheet.merges) {
      const lo = axis === "row" ? m.r1 : m.c1;
      const hi = axis === "row" ? m.r2 : m.c2;
      let a = lo;
      let b = hi;
      if (count > 0) {
        if (lo >= at) a += count;
        if (hi >= at) b += count;
      } else {
        const end = at - count - 1;
        if (lo >= at && hi <= end) continue;
        if (lo > end) a += count;
        else if (lo >= at) a = at;
        if (hi > end) b += count;
        else if (hi >= at) b = at - 1;
      }
      const next = axis === "row" ? { ...m, r1: a, r2: b } : { ...m, c1: a, c2: b };
      if (next.r1 !== next.r2 || next.c1 !== next.c2) merges.push(next);
    }
    const freeze = { ...sheet.freeze };
    const key = axis === "row" ? "rows" : "cols";
    if (freeze[key] > at) freeze[key] = Math.max(at, freeze[key] + count);
    return {
      ...sheet,
      cells,
      rows: axis === "row" ? shiftLines(sheet.rows) : sheet.rows,
      cols: axis === "col" ? shiftLines(sheet.cols) : sheet.cols,
      merges,
      freeze,
    };
  });
  return rewriteFormulas(moved, (f, home) => shiftForInsert(f, home, target.name, axis, at, count));
}

/** Insert Cells / Delete Cells: shifts just the cells in the block's rows (or columns). */
export function shiftCells(book: Workbook, s: number, range: Range, dir: "right" | "down" | "left" | "up"): Workbook {
  const R = normalize(range);
  return withSheet(book, s, (sheet) => {
    const cells: Record<string, Cell> = {};
    const w = R.c2 - R.c1 + 1;
    const h = R.r2 - R.r1 + 1;
    for (const key in sheet.cells) {
      const p = keyPos(key);
      let { r, c } = p;
      const inRows = r >= R.r1 && r <= R.r2;
      const inCols = c >= R.c1 && c <= R.c2;
      if (dir === "right" && inRows && c >= R.c1) c += w;
      else if (dir === "down" && inCols && r >= R.r1) r += h;
      else if (dir === "left" && inRows && c >= R.c1) {
        if (c <= R.c2) continue;
        c -= w;
      } else if (dir === "up" && inCols && r >= R.r1) {
        if (r <= R.r2) continue;
        r -= h;
      }
      if (r < MAX_ROWS && c < MAX_COLS) cells[cellKey(r, c)] = sheet.cells[key];
    }
    return { ...sheet, cells };
  });
}

export function setLineSize(book: Workbook, s: number, axis: "row" | "col", indexes: number[], size: number | undefined): Workbook {
  return withSheet(book, s, (sheet) => {
    const key = axis === "row" ? "rows" : "cols";
    const lines = { ...sheet[key] };
    for (const i of indexes) {
      const next: Line = { ...lines[i], size, auto: undefined, hidden: size === 0 ? true : undefined };
      if (size === 0) next.size = lines[i]?.size;
      if (next.size === undefined && !next.hidden && !next.s) delete lines[i];
      else lines[i] = next;
    }
    return { ...sheet, [key]: lines };
  });
}

export function setHidden(book: Workbook, s: number, axis: "row" | "col", indexes: number[], hidden: boolean): Workbook {
  return withSheet(book, s, (sheet) => {
    const key = axis === "row" ? "rows" : "cols";
    const lines = { ...sheet[key] };
    for (const i of indexes) {
      const next: Line = { ...lines[i], hidden: hidden || undefined };
      if (next.size === undefined && !next.hidden && !next.s) delete lines[i];
      else lines[i] = next;
    }
    return { ...sheet, [key]: lines };
  });
}

// ---- Merging ----

export function mergeCells(book: Workbook, s: number, ranges: Range[], how: "center" | "merge" | "across"): Workbook {
  return withSheet(book, s, (sheet) => {
    const cells = { ...sheet.cells };
    let merges = sheet.merges.slice();
    for (const raw of ranges) {
      const R = normalize(raw);
      const blocks: Range[] = how === "across" ? Array.from({ length: R.r2 - R.r1 + 1 }, (_, i) => ({ r1: R.r1 + i, c1: R.c1, r2: R.r1 + i, c2: R.c2 })) : [R];
      for (const b of blocks) {
        if (b.r1 === b.r2 && b.c1 === b.c2) continue;
        merges = merges.filter((m) => !overlaps(m, b));
        merges.push(b);
        // Only the top-left value is kept, as in Excel.
        forEachCell(sheet, b, (r, c, cell, key) => {
          if (r === b.r1 && c === b.c1) return;
          putCell(cells, key, { ...cell, v: "" });
        });
        if (how === "center") {
          const key = cellKey(b.r1, b.c1);
          putCell(cells, key, { ...cells[key], v: cells[key]?.v ?? "", s: tidyStyle({ ...cells[key]?.s, align: "center" }) });
        }
      }
    }
    return { ...sheet, cells, merges };
  });
}

export function unmergeCells(book: Workbook, s: number, ranges: Range[]): Workbook {
  return withSheet(book, s, (sheet) => ({ ...sheet, merges: sheet.merges.filter((m) => !ranges.some((r) => overlaps(normalize(r), m))) }));
}

// ---- Sorting ----

export interface SortKey {
  /** Column (or row, sorting left to right) within the sheet. */
  index: number;
  descending: boolean;
}

/** Sorts the rows of a block by one or more of its columns; formulas move with their rows. */
export function sortRange(book: Workbook, s: number, range: Range, keys: SortKey[], hasHeader: boolean): Workbook {
  const R = normalize(range);
  const first = hasHeader ? R.r1 + 1 : R.r1;
  if (first >= R.r2) return book;
  const engine = new Engine(book);
  const sheet = book.sheets[s];
  const rowsIdx = Array.from({ length: R.r2 - first + 1 }, (_, i) => first + i);
  const value = (r: number, c: number): Scalar => engine.get(s, r, c);
  rowsIdx.sort((a, b) => {
    for (const k of keys) {
      const x = value(a, k.index);
      const y = value(b, k.index);
      // Empty cells always go last, whichever way.
      if (x === null && y === null) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const cmp = compare(x, y);
      if (cmp) return k.descending ? -cmp : cmp;
    }
    return a - b;
  });
  return withSheet(book, s, (sh) => {
    const cells = { ...sh.cells };
    for (let c = R.c1; c <= R.c2; c++) for (let r = first; r <= R.r2; r++) delete cells[cellKey(r, c)];
    rowsIdx.forEach((from, i) => {
      const to = first + i;
      for (let c = R.c1; c <= R.c2; c++) {
        const cell = sheet.cells[cellKey(from, c)];
        if (!cell) continue;
        cells[cellKey(to, c)] = cell.v.startsWith("=") ? { ...cell, v: shiftFormula(cell.v, to - from, 0) } : cell;
      }
    });
    return { ...sh, cells };
  });
}

/** Excel's guess of the block to sort when only one cell is selected: the data around it. */
export function currentRegion(sheet: SheetData, p: Pos): Range {
  const filled = (r: number, c: number) => r >= 0 && c >= 0 && Boolean(sheet.cells[cellKey(r, c)]?.v);
  let R: Range = { r1: p.r, c1: p.c, r2: p.r, c2: p.c };
  for (let grew = true; grew; ) {
    grew = false;
    const edge = (r: number, c: number) => filled(r, c);
    const rowHas = (r: number) => {
      for (let c = R.c1 - 1; c <= R.c2 + 1; c++) if (edge(r, c)) return true;
      return false;
    };
    const colHas = (c: number) => {
      for (let r = R.r1 - 1; r <= R.r2 + 1; r++) if (edge(r, c)) return true;
      return false;
    };
    const before = R;
    if (R.r1 > 0 && rowHas(R.r1 - 1)) R = { ...R, r1: R.r1 - 1 };
    if (R.r2 < MAX_ROWS - 1 && rowHas(R.r2 + 1)) R = { ...R, r2: R.r2 + 1 };
    if (R.c1 > 0 && colHas(R.c1 - 1)) R = { ...R, c1: R.c1 - 1 };
    if (R.c2 < MAX_COLS - 1 && colHas(R.c2 + 1)) R = { ...R, c2: R.c2 + 1 };
    grew = R !== before;
  }
  return R;
}

// ---- Copy, paste and fill ----

/** What Copy or Cut keeps: the cells as they were, and where they came from. */
export interface Clip {
  sheet: string;
  range: Range;
  cells: (Cell | undefined)[][];
  cut: boolean;
  /** Column widths, for Paste Special → Column widths. */
  widths: (number | undefined)[];
}

export function copyClip(book: Workbook, s: number, range: Range, cut: boolean): Clip {
  const sheet = book.sheets[s];
  const R = normalize(range);
  const cells: (Cell | undefined)[][] = [];
  for (let r = R.r1; r <= R.r2; r++) {
    const row: (Cell | undefined)[] = [];
    for (let c = R.c1; c <= R.c2; c++) {
      const own = sheet.cells[cellKey(r, c)];
      const s = styleAt(sheet, r, c);
      row.push(own || Object.keys(s).length ? { v: own?.v ?? "", s: tidyStyle(s), note: own?.note, link: own?.link } : undefined);
    }
    cells.push(row);
  }
  return { sheet: sheet.name, range: R, cells, cut, widths: Array.from({ length: R.c2 - R.c1 + 1 }, (_, i) => sheet.cols[R.c1 + i]?.size) };
}

/** A worked-out value, kept in a cell as a plain value (Paste Values). */
export function scalarToStored(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (isError(v)) return v.code;
  return storeText(v);
}

export type PasteHow = "all" | "values" | "formulas" | "formats" | "noBorders" | "transpose" | "widths" | "valuesAndFormats";

/** Pastes a clip with its top-left at `at`. Copies repeat to fill a bigger selection, as in Excel. */
export function pasteClip(book: Workbook, s: number, at: Range, clip: Clip, how: PasteHow = "all"): { book: Workbook; range: Range } {
  const engine = how === "values" || how === "valuesAndFormats" ? new Engine(book) : null;
  const srcSheet = book.sheets.findIndex((x) => x.name === clip.sheet);
  const transposed = how === "transpose";
  const h = transposed ? clip.cells[0].length : clip.cells.length;
  const w = transposed ? clip.cells.length : clip.cells[0].length;
  const T = normalize(at);
  // Repeat the copy to fill a selection that's a whole number of copies big.
  const reps = (size: number, unit: number) => (size % unit === 0 && size > unit ? size / unit : 1);
  const repR = clip.cut ? 1 : reps(T.r2 - T.r1 + 1, h);
  const repC = clip.cut ? 1 : reps(T.c2 - T.c1 + 1, w);
  const dest: Range = { r1: T.r1, c1: T.c1, r2: Math.min(MAX_ROWS - 1, T.r1 + h * repR - 1), c2: Math.min(MAX_COLS - 1, T.c1 + w * repC - 1) };
  let out = book;
  if (clip.cut && srcSheet >= 0) out = clearCells(out, srcSheet, [clip.range], "all");
  out = withSheet(out, s, (sheet) => {
    const cells = { ...sheet.cells };
    let cols = sheet.cols;
    if (how === "widths") {
      cols = { ...cols };
      for (let j = 0; j < w * repC; j++) {
        const size = clip.widths[j % w];
        cols[T.c1 + j] = { ...cols[T.c1 + j], size };
      }
      return { ...sheet, cols };
    }
    for (let i = 0; i < h * repR; i++)
      for (let j = 0; j < w * repC; j++) {
        const r = dest.r1 + i;
        const c = dest.c1 + j;
        if (r > dest.r2 || c > dest.c2) continue;
        const si = i % h;
        const sj = j % w;
        const src = transposed ? clip.cells[sj][si] : clip.cells[si][sj];
        const srcR = clip.range.r1 + (transposed ? sj : si);
        const srcC = clip.range.c1 + (transposed ? si : sj);
        const key = cellKey(r, c);
        const old = cells[key];
        let v = src?.v ?? "";
        if (v.startsWith("=") && !clip.cut) v = shiftFormula(v, r - srcR, c - srcC);
        if (engine && src?.v.startsWith("=") && srcSheet >= 0) v = scalarToStored(engine.get(srcSheet, srcR, srcC));
        let next: Cell | undefined;
        if (how === "formats") next = { ...old, v: old?.v ?? "", s: src?.s };
        else if (how === "values" || how === "formulas") next = { ...old, v };
        else if (how === "noBorders") next = { ...src, v, s: tidyStyle({ ...src?.s, borders: old?.s?.borders }) };
        else next = src ? { ...src, v } : undefined;
        putCell(cells, key, next);
      }
    // Merged blocks in the copy come along too.
    let merges = sheet.merges.filter((m) => !overlaps(m, dest));
    if (how === "all" && srcSheet >= 0)
      for (const m of book.sheets[srcSheet].merges) {
        if (m.r1 < clip.range.r1 || m.r2 > clip.range.r2 || m.c1 < clip.range.c1 || m.c2 > clip.range.c2) continue;
        merges.push({ r1: m.r1 - clip.range.r1 + dest.r1, c1: m.c1 - clip.range.c1 + dest.c1, r2: m.r2 - clip.range.r1 + dest.r1, c2: m.c2 - clip.range.c1 + dest.c1 });
      }
    if (clip.cut && srcSheet === s) merges = merges.filter((m) => !overlaps(m, clip.range) || overlaps(m, dest));
    return { ...sheet, cells, merges };
  });
  // Formulas elsewhere that pointed at cut cells follow them.
  if (clip.cut && srcSheet >= 0) {
    const destName = out.sheets[s].name;
    out = rewriteFormulas(out, (f, home) => followMove(f, home, clip.sheet, clip.range, destName, dest.r1 - clip.range.r1, dest.c1 - clip.range.c1));
  }
  return { book: out, range: dest };
}

/** Plain text pasted from elsewhere (tab-separated rows, like Excel copies). */
export function pasteText(book: Workbook, s: number, at: Pos, rows: string[][]): { book: Workbook; range: Range } {
  const range: Range = { r1: at.r, c1: at.c, r2: at.r + rows.length - 1, c2: at.c + Math.max(1, ...rows.map((r) => r.length)) - 1 };
  const out = withSheet(book, s, (sheet) => {
    const cells = { ...sheet.cells };
    rows.forEach((row, i) =>
      row.forEach((text, j) => {
        const key = cellKey(at.r + i, at.c + j);
        putCell(cells, key, typedCell(cells[key], text));
      }),
    );
    return { ...sheet, cells };
  });
  return { book: out, range };
}

const LISTS = [
  MONTHS,
  MONTHS.map((m) => m.slice(0, 3)),
  DAYS,
  DAYS.map((d) => d.slice(0, 3)),
  ["Q1", "Q2", "Q3", "Q4"],
];

/** The next item of a list like January, February … or Mon, Tue … */
function listStep(text: string, step: number): string | null {
  for (const list of LISTS) {
    const i = list.findIndex((x) => x.toLowerCase() === text.toLowerCase());
    if (i < 0) continue;
    const next = list[(((i + step) % list.length) + list.length) % list.length];
    return text === text.toUpperCase() ? next.toUpperCase() : text === text.toLowerCase() ? next.toLowerCase() : next;
  }
  return null;
}

/**
 * The fill handle: carries `source` on into `target` (which contains it). Numbers with a step
 * keep going (1, 2 → 3, 4), text ending in a number counts up (Item 1 → Item 2), months and days
 * follow on, dates go a day at a time, and formulas move along like copies.
 */
export function fillSeries(book: Workbook, s: number, source: Range, target: Range, copyOnly = false): Workbook {
  const S = normalize(source);
  const T = normalize(target);
  const down = T.r2 > S.r2;
  const up = T.r1 < S.r1;
  const right = T.c2 > S.c2;
  const left = T.c1 < S.c1;
  const vertical = down || up;
  if (!down && !up && !right && !left) return book;
  const sheet = book.sheets[s];
  const engine = new Engine(book);
  return withSheet(book, s, (sh) => {
    const cells = { ...sh.cells };
    const lanes = vertical ? S.c2 - S.c1 + 1 : S.r2 - S.r1 + 1;
    for (let lane = 0; lane < lanes; lane++) {
      const src: { pos: Pos; cell: Cell | undefined }[] = [];
      const len = vertical ? S.r2 - S.r1 + 1 : S.c2 - S.c1 + 1;
      for (let i = 0; i < len; i++) {
        const pos = vertical ? { r: S.r1 + i, c: S.c1 + lane } : { r: S.r1 + lane, c: S.c1 + i };
        src.push({ pos, cell: sheet.cells[cellKey(pos.r, pos.c)] });
      }
      const values = src.map((x) => (x.cell && !x.cell.v.startsWith("=") ? engine.get(s, x.pos.r, x.pos.c) : null));
      const numericRun = !copyOnly && src.every((x, i) => x.cell && !x.cell.v.startsWith("=") && typeof values[i] === "number");
      const isDate = src.length === 1 && /[dmy]/i.test(src[0].cell?.s?.format?.replace(/"[^"]*"/g, "") ?? "") && !/[0#]/.test(src[0].cell?.s?.format ?? "");
      let step = 0;
      let start = 0;
      let slope = 0;
      if (numericRun) {
        const ns = values as number[];
        if (ns.length === 1) step = isDate ? 1 : 0;
        else {
          // Least squares line, as Excel does for a series.
          const n = ns.length;
          const mx = (n - 1) / 2;
          const my = ns.reduce((a, b) => a + b, 0) / n;
          let num = 0;
          let den = 0;
          ns.forEach((y, i) => {
            num += (i - mx) * (y - my);
            den += (i - mx) ** 2;
          });
          slope = num / den;
          start = my - slope * mx;
        }
      }
      const total = vertical ? T.r2 - T.r1 + 1 : T.c2 - T.c1 + 1;
      const from = vertical ? T.r1 : T.c1;
      const srcFrom = vertical ? S.r1 : S.c1;
      for (let i = 0; i < total; i++) {
        const idx = from + i;
        if (idx >= srcFrom && idx < srcFrom + len) continue;
        const offset = idx - srcFrom; // Negative going up or left.
        const k = ((offset % len) + len) % len;
        const base = src[k];
        const pos = vertical ? { r: idx, c: S.c1 + lane } : { r: S.r1 + lane, c: idx };
        const key = cellKey(pos.r, pos.c);
        if (!base.cell) {
          delete cells[key];
          continue;
        }
        let v = base.cell.v;
        if (v.startsWith("=")) v = shiftFormula(v, pos.r - base.pos.r, pos.c - base.pos.c);
        else if (numericRun && len > 1) v = String(Number((start + slope * offset).toPrecision(15)));
        else if (numericRun && step) v = String((values[0] as number) + step * offset);
        else if (!copyOnly && typeof values[k] === "string") {
          const text = values[k] as string;
          const listed = listStep(text, offset - k);
          const m = /^(.*?)(\d+)(\D*)$/.exec(text);
          if (listed) v = listed;
          else if (m) {
            const n = Number(m[2]) + offset - k;
            if (n >= 0) v = storeText(`${m[1]}${String(n).padStart(m[2].length, "0")}${m[3]}`);
          }
        }
        putCell(cells, key, { ...base.cell, v });
      }
    }
    return { ...sh, cells };
  });
}

// ---- Sheets ----

export function addSheet(book: Workbook, at = book.sheets.length, name = nextSheetName(book)): Workbook {
  const sheets = book.sheets.slice();
  sheets.splice(at, 0, newSheet(name));
  return { sheets, active: at };
}

export function deleteSheet(book: Workbook, s: number): Workbook {
  if (book.sheets.length <= 1) return book;
  const name = book.sheets[s].name;
  const sheets = book.sheets.filter((_, i) => i !== s);
  const out = { sheets, active: Math.min(s, sheets.length - 1) };
  return rewriteFormulas(out, (f) => dropSheetInFormula(f, name));
}

export function renameSheet(book: Workbook, s: number, name: string): Workbook {
  const old = book.sheets[s].name;
  if (old === name) return book;
  const out = withSheet(book, s, (sheet) => ({ ...sheet, name }));
  return rewriteFormulas(out, (f) => renameInFormula(f, old, name));
}

/** Why a sheet name can't be used, or null when it's fine (Excel's rules). */
export function sheetNameProblem(book: Workbook, s: number, name: string): string | null {
  const t = name.trim();
  if (!t) return "A sheet name can't be empty.";
  if (t.length > 31) return "A sheet name can be up to 31 characters long.";
  if (/[\\/?*[\]:]/.test(t)) return "A sheet name can't contain any of these: \\ / ? * [ ] :";
  if (t.startsWith("'") || t.endsWith("'")) return "A sheet name can't begin or end with an apostrophe.";
  if (t.toLowerCase() === "history") return "“History” is a name Excel keeps for itself.";
  if (book.sheets.some((x, i) => i !== s && x.name.toLowerCase() === t.toLowerCase())) return "That name is already taken. Try a different one.";
  return null;
}

export function moveSheet(book: Workbook, from: number, to: number): Workbook {
  const sheets = book.sheets.slice();
  const [sheet] = sheets.splice(from, 1);
  sheets.splice(to, 0, sheet);
  return { sheets, active: to };
}

export function copySheet(book: Workbook, s: number): Workbook {
  const src = book.sheets[s];
  const base = src.name.replace(/ \(\d+\)$/, "");
  let n = 2;
  while (book.sheets.some((x) => x.name.toLowerCase() === `${base} (${n})`.toLowerCase())) n++;
  const copy: SheetData = { ...structuredClone(src), id: newId(), name: `${base} (${n})`.slice(0, 31) };
  const sheets = book.sheets.slice();
  sheets.splice(s + 1, 0, copy);
  return { sheets, active: s + 1 };
}
