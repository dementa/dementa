// Cell addresses, as in Excel: columns are letters (A … XFD), rows are numbers from 1. Inside
// Sheets, rows and columns count from 0, so A1 is row 0, column 0.

/** Excel's sheet size: 1,048,576 rows and 16,384 columns (A to XFD). */
export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;

export interface Pos {
  r: number;
  c: number;
}

/** A block of cells, from its top-left corner to its bottom-right one (both included). */
export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function colName(c: number): string {
  let name = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** "A" → 0, "AA" → 26; -1 when it isn't a column. */
export function colIndex(name: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(name)) return -1;
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1 < MAX_COLS ? n - 1 : -1;
}

/** {r: 0, c: 0} → "A1". */
export const cellName = (p: Pos) => `${colName(p.c)}${p.r + 1}`;

/** "B3" → {r: 2, c: 1}; null when it isn't a cell address. Dollar signs are allowed. */
export function parseCell(text: string): Pos | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(text.trim());
  if (!m) return null;
  const c = colIndex(m[1]);
  const r = Number(m[2]) - 1;
  return c < 0 || r < 0 || r >= MAX_ROWS ? null : { r, c };
}

/** "A1:C4", "B2", "A:A" or "3:5" → a range; null when it isn't one. */
export function parseRange(text: string): Range | null {
  const t = text.trim().replace(/\$/g, "");
  const parts = t.split(":");
  if (parts.length === 1) {
    const p = parseCell(t);
    return p && { r1: p.r, c1: p.c, r2: p.r, c2: p.c };
  }
  if (parts.length !== 2) return null;
  const [a, b] = parts;
  if (/^[A-Za-z]{1,3}$/.test(a) && /^[A-Za-z]{1,3}$/.test(b)) {
    const c1 = colIndex(a);
    const c2 = colIndex(b);
    return c1 < 0 || c2 < 0 ? null : normalize({ r1: 0, c1, r2: MAX_ROWS - 1, c2 });
  }
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const r1 = Number(a) - 1;
    const r2 = Number(b) - 1;
    return r1 < 0 || r2 < 0 || r1 >= MAX_ROWS || r2 >= MAX_ROWS ? null : normalize({ r1, c1: 0, r2, c2: MAX_COLS - 1 });
  }
  const p = parseCell(a);
  const q = parseCell(b);
  return p && q ? normalize({ r1: p.r, c1: p.c, r2: q.r, c2: q.c }) : null;
}

/** Corners in either order → top-left and bottom-right. */
export function normalize(r: Range): Range {
  return { r1: Math.min(r.r1, r.r2), c1: Math.min(r.c1, r.c2), r2: Math.max(r.r1, r.r2), c2: Math.max(r.c1, r.c2) };
}

/** A range as Excel writes it: "B2" for one cell, "A:A" for whole columns, "A1:C4" otherwise. */
export function rangeName(r: Range): string {
  if (r.r1 === r.r2 && r.c1 === r.c2) return cellName({ r: r.r1, c: r.c1 });
  if (r.r1 === 0 && r.r2 === MAX_ROWS - 1) return `${colName(r.c1)}:${colName(r.c2)}`;
  if (r.c1 === 0 && r.c2 === MAX_COLS - 1) return `${r.r1 + 1}:${r.r2 + 1}`;
  return `${cellName({ r: r.r1, c: r.c1 })}:${cellName({ r: r.r2, c: r.c2 })}`;
}

export const inRange = (r: Range, p: Pos) => p.r >= r.r1 && p.r <= r.r2 && p.c >= r.c1 && p.c <= r.c2;

export const rangeOf = (p: Pos): Range => ({ r1: p.r, c1: p.c, r2: p.r, c2: p.c });

export const sameRange = (a: Range, b: Range) => a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;

export const overlaps = (a: Range, b: Range) => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;

export const rangeSize = (r: Range) => (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);

/** Sheet names with spaces or symbols need quotes in formulas: 'My sheet'!A1. */
export function sheetPrefix(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !parseCell(name) ? `${name}!` : `'${name.replace(/'/g, "''")}'!`;
}
