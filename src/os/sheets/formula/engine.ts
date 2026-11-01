// Works out what every formula comes to. Values are worked out when asked for and remembered
// until the workbook changes (a new Engine), so only the cells on screen, and what they depend
// on, are ever calculated.

import { isError, readTyped, SheetError, storedValue, valueText, type Scalar } from "../format";
import { cellKey, usedExtent, type SheetData, type Workbook } from "../model";
import { FormulaError, parseCached, type ErrorCode, type Node } from "./parser";

/** A block of values: a range's cells or an array like {1,2,3}. */
export class Arr {
  constructor(
    public rows: Scalar[][],
    /** Where it came from, when it's a range (for ROW(), COLUMN() and friends). */
    public ref?: { sheet: number; r1: number; c1: number; r2: number; c2: number },
  ) {}
  get height() {
    return this.rows.length;
  }
  get width() {
    return this.rows[0]?.length ?? 0;
  }
  at(r: number, c: number): Scalar {
    return this.rows[r]?.[c] ?? null;
  }
  /** Every value, row by row. */
  *values(): Generator<Scalar> {
    for (const row of this.rows) for (const v of row) yield v;
  }
}

export type Value = Scalar | Arr;

export const err = (code: ErrorCode) => new SheetError(code);

/** What a function is given: its arguments unworked (so IF can skip the side it doesn't need). */
export interface Cx {
  engine: Engine;
  sheet: number;
  r: number;
  c: number;
  ev: (node: Node) => Value;
}

/** Thrown when formulas lean on each other too deeply to follow in one go; see Engine.get. */
class TooDeep {
  constructor(
    public s: number,
    public r: number,
    public c: number,
  ) {}
}

const DEPTH_LIMIT = 250;

export type Fn = (args: Node[], cx: Cx) => Value;

/** Every function formulas can use, by name (filled in by functions.ts). */
export const FUNCTIONS: Record<string, Fn> = {};

export class Engine {
  private memo = new Map<string, Scalar>();
  private evaluating = new Set<string>();
  private extents = new Map<number, { rows: number; cols: number }>();
  private depth = 0;
  /** Cells found to depend on themselves. */
  readonly circular = new Set<string>();
  /** Fixed once, so every NOW() and TODAY() agree. */
  readonly now = Date.now();

  constructor(readonly book: Workbook) {}

  sheetIndex(name: string | undefined, from: number): number {
    if (name === undefined) return from;
    const lower = name.toLowerCase();
    return this.book.sheets.findIndex((s) => s.name.toLowerCase() === lower);
  }

  extent(s: number) {
    let hit = this.extents.get(s);
    if (!hit) {
      hit = usedExtent(this.book.sheets[s]);
      this.extents.set(s, hit);
    }
    return hit;
  }

  /** A cell's value. */
  get(s: number, r: number, c: number): Scalar {
    const pending: [number, number, number][] = [[s, r, c]];
    while (pending.length) {
      const [ps, pr, pc] = pending[pending.length - 1];
      try {
        this.depth = 0;
        this.value(ps, pr, pc);
        pending.pop();
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        if (pending.length > 200000) {
          this.circular.add(`${s}:${cellKey(r, c)}`);
          return err("#CALC!");
        }
        pending.push([e.s, e.r, e.c]);
      }
    }
    return this.value(s, r, c);
  }

  private value(s: number, r: number, c: number): Scalar {
    const sheet: SheetData | undefined = this.book.sheets[s];
    if (!sheet) return err("#REF!");
    const k = cellKey(r, c);
    const cell = sheet.cells[k];
    if (!cell || !cell.v.startsWith("=") || cell.v.length < 2) return cell ? storedValue(cell.v) : null;
    const key = `${s}:${k}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    if (this.evaluating.has(key)) {
      // A formula that depends on itself: Excel warns and shows 0.
      this.circular.add(key);
      return 0;
    }
    if (this.depth > DEPTH_LIMIT) throw new TooDeep(s, r, c);
    this.depth++;
    this.evaluating.add(key);
    let result: Scalar;
    try {
      const ast = parseCached(cell.v.slice(1));
      if (ast instanceof FormulaError) result = err("#NAME?");
      else result = this.toScalar(this.evaluate(ast, { s, r, c }));
    } finally {
      this.depth--;
      this.evaluating.delete(key);
    }
    this.memo.set(key, result);
    return result;
  }

  /** A formula result that's a block shows its first value (Sheets doesn't spill arrays yet). */
  private toScalar(v: Value): Scalar {
    if (v instanceof Arr) return v.height && v.width ? v.at(0, 0) ?? 0 : err("#CALC!");
    if (v === null) return 0;
    if (typeof v === "number" && !Number.isFinite(v)) return err("#NUM!");
    return v;
  }

  /** Works out a formula typed somewhere (for the Function Arguments preview, say). */
  evaluateText(formula: string, at: { s: number; r: number; c: number }): Value {
    const ast = parseCached(formula.replace(/^=/, ""));
    if (ast instanceof FormulaError) return err("#NAME?");
    return this.evaluate(ast, at);
  }

  /** The values in a block of cells. Very big ones (A:A, 1:1) stop at the last cell in use. */
  range(s: number, r1: number, c1: number, r2: number, c2: number): Arr {
    if (!this.book.sheets[s]) return new Arr([[err("#REF!")]]);
    const ext = this.extent(s);
    let rEnd = r2;
    let cEnd = c2;
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 250000) {
      rEnd = Math.max(r1, Math.min(r2, ext.rows));
      cEnd = Math.max(c1, Math.min(c2, ext.cols));
    }
    const rows: Scalar[][] = [];
    for (let r = r1; r <= rEnd; r++) {
      const row: Scalar[] = new Array(cEnd - c1 + 1);
      for (let c = c1; c <= cEnd; c++) row[c - c1] = r <= ext.rows && c <= ext.cols ? this.value(s, r, c) : null;
      rows.push(row);
    }
    return new Arr(rows, { sheet: s, r1, c1, r2: rEnd, c2: cEnd });
  }

  evaluate(node: Node, at: { s: number; r: number; c: number }): Value {
    const cx: Cx = { engine: this, sheet: at.s, r: at.r, c: at.c, ev: (n) => this.evaluate(n, at) };
    switch (node.k) {
      case "num":
        return node.v;
      case "str":
        return node.v;
      case "bool":
        return node.v;
      case "err":
        return err(node.v);
      case "blank":
        return null;
      case "name":
        return err("#NAME?");
      case "array":
        return new Arr(node.rows.map((row) => row.map((n) => scalarOf(this.evaluate(n, at)))));
      case "ref": {
        const s = this.sheetIndex(node.sheet, at.s);
        if (s < 0) return err("#REF!");
        if (!node.area) return this.value(s, node.r1, node.c1);
        return this.range(s, node.r1, node.c1, node.r2, node.c2);
      }
      case "neg":
        return map1(this.evaluate(node.a, at), (v) => {
          const n = toNumber(v);
          return isError(n) ? n : -n;
        });
      case "pct":
        return map1(this.evaluate(node.a, at), (v) => {
          const n = toNumber(v);
          return isError(n) ? n : n / 100;
        });
      case "bin":
        return map2(this.evaluate(node.a, at), this.evaluate(node.b, at), (a, b) => binary(node.op, a, b));
      case "fn": {
        const f = FUNCTIONS[node.name];
        if (!f) return err("#NAME?");
        return f(node.args, cx);
      }
    }
  }
}

/** The first value of a block, or the value itself. */
export function scalarOf(v: Value): Scalar {
  return v instanceof Arr ? v.at(0, 0) : v;
}

/** Runs f on each value of a block (or on a single value). */
export function map1(v: Value, f: (x: Scalar) => Scalar): Value {
  if (!(v instanceof Arr)) return f(v);
  return new Arr(v.rows.map((row) => row.map(f)));
}

/** Pairs up two blocks (or a block and a value) like Excel's array maths. */
export function map2(a: Value, b: Value, f: (x: Scalar, y: Scalar) => Scalar): Value {
  if (!(a instanceof Arr) && !(b instanceof Arr)) return f(a, b);
  const A = a instanceof Arr ? a : new Arr([[a]]);
  const B = b instanceof Arr ? b : new Arr([[b]]);
  const h = Math.max(A.height, B.height);
  const w = Math.max(A.width, B.width);
  const pick = (X: Arr, i: number, j: number): Scalar => {
    const r = X.height === 1 ? 0 : i;
    const c = X.width === 1 ? 0 : j;
    return r < X.height && c < X.width ? X.at(r, c) : err("#N/A");
  };
  const rows: Scalar[][] = [];
  for (let i = 0; i < h; i++) {
    const row: Scalar[] = [];
    for (let j = 0; j < w; j++) row.push(f(pick(A, i, j), pick(B, i, j)));
    rows.push(row);
  }
  return new Arr(rows);
}

/** A value as a number, as Excel would use it in maths. Text that isn't a number is #VALUE!. */
export function toNumber(v: Scalar): number | SheetError {
  if (typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isError(v)) return v;
  const t = v.trim();
  if (t === "") return err("#VALUE!");
  const n = Number(t.replace(/,/g, "").replace(/^\$/, ""));
  if (Number.isFinite(n)) return n;
  if (/%$/.test(t)) {
    const p = Number(t.slice(0, -1));
    if (Number.isFinite(p)) return p / 100;
  }
  // Dates typed as text, e.g. ="3/14/2026"+1.
  const date = textDate(t);
  return date ?? err("#VALUE!");
}

function textDate(t: string): number | null {
  const v = readTyped(t).value;
  return typeof v === "number" ? v : null;
}

export function toText(v: Scalar): string | SheetError {
  if (isError(v)) return v;
  return valueText(v);
}

export function toBool(v: Scalar): boolean | SheetError {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (v === null) return false;
  if (isError(v)) return v;
  const u = v.toUpperCase();
  if (u === "TRUE") return true;
  if (u === "FALSE") return false;
  return err("#VALUE!");
}

/** Excel's order when comparing different kinds: numbers < text < TRUE/FALSE. Text ignores case. */
export function compare(a: Scalar, b: Scalar): number {
  // An empty cell is 0 next to a number, "" next to text, FALSE next to TRUE/FALSE.
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const rank = (x: Scalar) => (typeof x === "number" ? 0 : typeof x === "string" ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  if (typeof a === "string" && typeof b === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x === y ? 0 : x < y ? -1 : 1;
  }
  return Number(a) - Number(b);
}

function binary(op: string, a: Scalar, b: Scalar): Scalar {
  if (isError(a)) return a;
  if (isError(b)) return b;
  switch (op) {
    case "&": {
      return valueText(a) + valueText(b);
    }
    case "=":
      return compare(a, b) === 0;
    case "<>":
      return compare(a, b) !== 0;
    case "<":
      return compare(a, b) < 0;
    case ">":
      return compare(a, b) > 0;
    case "<=":
      return compare(a, b) <= 0;
    case ">=":
      return compare(a, b) >= 0;
  }
  const x = toNumber(a);
  if (isError(x)) return x;
  const y = toNumber(b);
  if (isError(y)) return y;
  switch (op) {
    case "+":
      return x + y;
    case "-":
      return x - y;
    case "*":
      return x * y;
    case "/":
      return y === 0 ? err("#DIV/0!") : x / y;
    case "^": {
      if (x === 0 && y === 0) return err("#NUM!");
      const p = Math.pow(x, y);
      return Number.isFinite(p) ? p : err("#NUM!");
    }
  }
  return err("#VALUE!");
}
