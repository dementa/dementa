// Changing the references inside formulas, the way Excel does: copying a formula moves its
// relative references along with it, inserting or deleting rows and columns moves the cells
// formulas point at, and renaming a sheet renames it in every formula.

import { colName, MAX_COLS, MAX_ROWS, sheetPrefix } from "../address";
import { tokenize, type RefPart, type RefToken } from "./parser";

function partText(p: RefPart): string {
  return `${p.c !== undefined ? `${p.absC ? "$" : ""}${colName(p.c)}` : ""}${p.r !== undefined ? `${p.absR ? "$" : ""}${p.r + 1}` : ""}`;
}

export function refText(t: Pick<RefToken, "sheet" | "a" | "b">): string {
  return `${t.sheet !== undefined ? sheetPrefix(t.sheet) : ""}${partText(t.a)}${t.b ? `:${partText(t.b)}` : ""}`;
}

/** Rewrites each reference in a formula; `change` returns the new reference, or null for #REF!. */
function rewrite(formula: string, change: (t: RefToken) => RefToken | null): string {
  if (!formula.startsWith("=")) return formula;
  const body = formula.slice(1);
  let tokens;
  try {
    tokens = tokenize(body);
  } catch {
    return formula;
  }
  let out = body;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.type !== "ref") continue;
    const next = change(t);
    const text = next ? refText(next) : `${t.sheet !== undefined ? sheetPrefix(t.sheet) : ""}#REF!`;
    out = out.slice(0, t.start) + text + out.slice(t.end);
  }
  return `=${out}`;
}

/** A formula copied dr rows down and dc columns across (Excel's relative references). */
export function shiftFormula(formula: string, dr: number, dc: number): string {
  if (!dr && !dc) return formula;
  return rewrite(formula, (t) => {
    const move = (p: RefPart): RefPart | null => {
      const r = p.r === undefined || p.absR ? p.r : p.r + dr;
      const c = p.c === undefined || p.absC ? p.c : p.c + dc;
      if ((r !== undefined && (r < 0 || r >= MAX_ROWS)) || (c !== undefined && (c < 0 || c >= MAX_COLS))) return null;
      return { ...p, r, c };
    };
    const a = move(t.a);
    const b = t.b ? move(t.b) : undefined;
    return a && b !== null ? { ...t, a, b } : null;
  });
}

const sameSheet = (a: string | undefined, b: string) => a !== undefined && a.toLowerCase() === b.toLowerCase();

/**
 * Rows or columns inserted (count > 0) or deleted (count < 0) at `at` on sheet `target`: every
 * formula's references to cells there move with them. `home` is the formula's own sheet.
 */
export function shiftForInsert(formula: string, home: string, target: string, axis: "row" | "col", at: number, count: number): string {
  return rewrite(formula, (t) => {
    const onTarget = t.sheet === undefined ? home.toLowerCase() === target.toLowerCase() : sameSheet(t.sheet, target);
    if (!onTarget) return t;
    const key = axis === "row" ? "r" : "c";
    const max = axis === "row" ? MAX_ROWS : MAX_COLS;
    const a = t.a[key];
    const b = (t.b ?? t.a)[key];
    if (a === undefined || b === undefined) return t; // A:A when moving rows, or 3:3 when moving columns.
    let lo = Math.min(a, b);
    let hi = Math.max(a, b);
    if (count > 0) {
      if (lo >= at) lo += count;
      if (hi >= at) hi += count;
      if (hi >= max) hi = max - 1;
      if (lo >= max) return null;
    } else {
      const n = -count;
      const end = at + n - 1;
      if (lo >= at && hi <= end) return null; // Everything it pointed at is gone.
      if (lo > end) lo -= n;
      else if (lo >= at) lo = at;
      if (hi > end) hi -= n;
      else if (hi >= at) hi = at - 1;
    }
    const set = (p: RefPart, v: number): RefPart => ({ ...p, [key]: v });
    if (!t.b) return { ...t, a: set(t.a, lo) };
    const aFirst = a <= b;
    return { ...t, a: set(t.a, aFirst ? lo : hi), b: set(t.b, aFirst ? hi : lo) };
  });
}

/** A sheet renamed: formulas that name it use the new name. */
export function renameInFormula(formula: string, from: string, to: string): string {
  return rewrite(formula, (t) => (sameSheet(t.sheet, from) ? { ...t, sheet: to } : t));
}

/** A sheet deleted: formulas that point at it show #REF!. */
export function dropSheetInFormula(formula: string, name: string): string {
  return rewrite(formula, (t) => (sameSheet(t.sheet, name) ? null : t));
}

/**
 * Cells cut and pasted elsewhere: references to them follow (Excel keeps formulas pointing at
 * the data that moved). `from` is the cut block; it moved dr rows and dc columns.
 */
export function followMove(
  formula: string,
  home: string,
  source: string,
  from: { r1: number; c1: number; r2: number; c2: number },
  dest: string,
  dr: number,
  dc: number,
): string {
  return rewrite(formula, (t) => {
    const onSource = t.sheet === undefined ? home.toLowerCase() === source.toLowerCase() : sameSheet(t.sheet, source);
    if (!onSource) return t;
    const b = t.b ?? t.a;
    if (t.a.r === undefined || t.a.c === undefined || b.r === undefined || b.c === undefined) return t;
    const inside = (r: number, c: number) => r >= from.r1 && r <= from.r2 && c >= from.c1 && c <= from.c2;
    if (!inside(t.a.r, t.a.c) || !inside(b.r, b.c)) return t;
    const sheet = dest.toLowerCase() === home.toLowerCase() && t.sheet === undefined ? undefined : dest;
    return {
      ...t,
      sheet,
      a: { ...t.a, r: t.a.r + dr, c: t.a.c + dc },
      b: t.b ? { ...t.b, r: b.r + dr, c: b.c + dc } : undefined,
    };
  });
}

/** Cycles a reference through A1 → $A$1 → A$1 → $A1 (Excel's F4), at the caret. */
export function cycleReference(formula: string, caret: number): { text: string; caret: number } | null {
  if (!formula.startsWith("=")) return null;
  let tokens;
  try {
    tokens = tokenize(formula.slice(1));
  } catch {
    return null;
  }
  const t = tokens.find((x) => x.type === "ref" && caret - 1 >= x.start && caret - 1 <= x.end) as RefToken | undefined;
  if (!t) return null;
  const next = (p: RefPart): RefPart => {
    const state = (p.absC ? 2 : 0) + (p.absR ? 1 : 0); // 0 A1, 3 $A$1, 1 A$1, 2 $A1
    const order = [0, 3, 1, 2];
    const to = order[(order.indexOf(state) + 1) % 4];
    return { ...p, absC: to >= 2, absR: to % 2 === 1 };
  };
  const changed = { ...t, a: next(t.a), b: t.b ? next(t.b) : undefined };
  const text = refText(changed);
  const start = t.start + 1;
  const end = t.end + 1;
  return { text: formula.slice(0, start) + text + formula.slice(end), caret: start + text.length };
}
