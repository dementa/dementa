// Reads formulas the way Excel writes them: =SUM(A1:A10)*2, =IF(B2>10,"Big","Small"),
// ='My sheet'!C3 and so on. The tokens keep their place in the text, so references can be
// changed in place (when a formula is copied, or rows and columns are inserted).

import { colIndex, MAX_COLS, MAX_ROWS } from "../address";

export type ErrorCode = "#NULL!" | "#DIV/0!" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#N/A" | "#SPILL!" | "#CALC!";

export const ERROR_CODES: ErrorCode[] = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#SPILL!", "#CALC!"];

/** One end of a reference: a row and/or a column, each either fixed ($) or relative. */
export interface RefPart {
  /** Missing for whole columns (A:A). */
  r?: number;
  /** Missing for whole rows (3:3). */
  c?: number;
  absR: boolean;
  absC: boolean;
}

export interface RefToken {
  type: "ref";
  start: number;
  end: number;
  /** The sheet named before "!", if any. */
  sheet?: string;
  a: RefPart;
  /** The other corner, for ranges. */
  b?: RefPart;
}

export type Token =
  | { type: "num"; start: number; end: number; value: number }
  | { type: "str"; start: number; end: number; value: string }
  | { type: "bool"; start: number; end: number; value: boolean }
  | { type: "err"; start: number; end: number; value: ErrorCode }
  | RefToken
  | { type: "fn"; start: number; end: number; name: string }
  | { type: "name"; start: number; end: number; name: string }
  | { type: "op"; start: number; end: number; op: string }
  | { type: "("; start: number; end: number }
  | { type: ")"; start: number; end: number }
  | { type: ","; start: number; end: number }
  | { type: "{"; start: number; end: number }
  | { type: "}"; start: number; end: number }
  | { type: ";"; start: number; end: number };

export type Node =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "err"; v: ErrorCode }
  | { k: "ref"; sheet?: string; r1: number; c1: number; r2: number; c2: number; area: boolean }
  | { k: "array"; rows: Node[][] }
  | { k: "neg"; a: Node }
  | { k: "pct"; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "fn"; name: string; args: Node[] }
  | { k: "name"; name: string }
  /** A missing argument, as in =IF(A1,,2). */
  | { k: "blank" };

export class FormulaError extends Error {}

const SHEET = String.raw`(?:'((?:[^']|'')+)'|([A-Za-z_À-￿][\w.À-￿]*))!`;
const COL = String.raw`(\$?)([A-Za-z]{1,3})`;
const ROW = String.raw`(\$?)(\d{1,7})`;
const CELL_RE = new RegExp(`^(?:${SHEET})?${COL}${ROW}(?::${COL}${ROW})?(?![\\w(])`);
const COLS_RE = new RegExp(`^(?:${SHEET})?${COL}:${COL}(?![\\w(])`);
const ROWS_RE = new RegExp(`^(?:${SHEET})?${ROW}:${ROW}(?![\\w.(])`);
const NUM_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const NAME_RE = /^[A-Za-z_\\][\w.]*/;

function part(absC: string | undefined, col: string | undefined, absR: string | undefined, row: string | undefined): RefPart | null {
  const c = col === undefined ? undefined : colIndex(col);
  const r = row === undefined ? undefined : Number(row) - 1;
  if (c !== undefined && (c < 0 || c >= MAX_COLS)) return null;
  if (r !== undefined && (r < 0 || r >= MAX_ROWS)) return null;
  return { c, r, absC: absC === "$", absR: absR === "$" };
}

/** Splits a formula (without its "=") into tokens. Spaces are skipped. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === " " || ch === "\n" || ch === "\r" || ch === "\t") {
      i++;
      continue;
    }
    const rest = text.slice(i);
    const start = i;
    if (ch === '"') {
      let j = i + 1;
      let value = "";
      for (;;) {
        if (j >= text.length) throw new FormulaError("A quote mark (\") is missing.");
        if (text[j] === '"') {
          if (text[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          break;
        }
        value += text[j++];
      }
      i = j + 1;
      tokens.push({ type: "str", start, end: i, value });
      continue;
    }
    if (ch === "#") {
      const code = ERROR_CODES.find((e) => rest.toUpperCase().startsWith(e));
      if (!code) throw new FormulaError(`"${rest.slice(0, 8)}" isn't something formulas understand.`);
      i += code.length;
      tokens.push({ type: "err", start, end: i, value: code });
      continue;
    }
    // References come before numbers and names: "A1", "Sheet2!B3", "A:A", "2:4".
    let m = CELL_RE.exec(rest);
    if (m) {
      const a = part(m[3], m[4], m[5], m[6]);
      const b = m[7] !== undefined ? part(m[7], m[8], m[9], m[10]) : undefined;
      if (a && b !== null) {
        i += m[0].length;
        tokens.push({ type: "ref", start, end: i, sheet: sheetOf(m), a, b });
        continue;
      }
    }
    m = COLS_RE.exec(rest);
    if (m) {
      const a = part(m[3], m[4], undefined, undefined);
      const b = part(m[5], m[6], undefined, undefined);
      if (a && b) {
        i += m[0].length;
        tokens.push({ type: "ref", start, end: i, sheet: sheetOf(m), a, b });
        continue;
      }
    }
    m = ROWS_RE.exec(rest);
    if (m && !(tokens.length && tokens[tokens.length - 1].type === "num")) {
      const a = part(undefined, undefined, m[3], m[4]);
      const b = part(undefined, undefined, m[5], m[6]);
      if (a && b) {
        i += m[0].length;
        tokens.push({ type: "ref", start, end: i, sheet: sheetOf(m), a, b });
        continue;
      }
    }
    m = NUM_RE.exec(rest);
    if (m) {
      i += m[0].length;
      tokens.push({ type: "num", start, end: i, value: Number(m[0]) });
      continue;
    }
    m = NAME_RE.exec(rest);
    if (m) {
      i += m[0].length;
      const word = m[0];
      if (text[i] === "(") {
        tokens.push({ type: "fn", start, end: i, name: word.toUpperCase().replace(/^_XLFN\./, "") });
      } else if (/^(TRUE|FALSE)$/i.test(word)) {
        tokens.push({ type: "bool", start, end: i, value: word.toUpperCase() === "TRUE" });
      } else tokens.push({ type: "name", start, end: i, name: word });
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      i += 2;
      tokens.push({ type: "op", start, end: i, op: two });
      continue;
    }
    if ("+-*/^&=<>%:".includes(ch)) {
      i++;
      tokens.push({ type: "op", start, end: i, op: ch });
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "," || ch === "{" || ch === "}" || ch === ";") {
      i++;
      tokens.push({ type: ch, start, end: i } as Token);
      continue;
    }
    throw new FormulaError(`"${ch}" isn't something formulas understand.`);
  }
  return tokens;
}

function sheetOf(m: RegExpExecArray): string | undefined {
  if (m[1] !== undefined) return m[1].replace(/''/g, "'");
  return m[2];
}

/** Turns a reference token into its cells (whole rows and columns run to the edge of the sheet). */
export function refNode(t: RefToken): Node {
  const b = t.b ?? t.a;
  const r1 = t.a.r ?? 0;
  const r2 = b.r ?? MAX_ROWS - 1;
  const c1 = t.a.c ?? 0;
  const c2 = b.c ?? MAX_COLS - 1;
  return {
    k: "ref",
    sheet: t.sheet,
    r1: Math.min(r1, r2),
    r2: Math.max(r1, r2),
    c1: Math.min(c1, c2),
    c2: Math.max(c1, c2),
    area: Boolean(t.b),
  };
}

// Excel's order, from loosest to tightest: comparisons, &, + -, * /, ^, %, unary minus, ":".
const LEVELS: string[][] = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];

/** Reads a formula (without its "=") into a tree. Throws FormulaError when it can't. */
export function parse(text: string): Node {
  const tokens = tokenize(text);
  let at = 0;
  const peek = () => tokens[at];
  const isOp = (op: string) => {
    const t = tokens[at];
    return t?.type === "op" && t.op === op;
  };

  function level(n: number): Node {
    if (n === LEVELS.length) return unary();
    let left = level(n + 1);
    for (;;) {
      const t = peek();
      if (t?.type === "op" && LEVELS[n].includes(t.op)) {
        at++;
        left = { k: "bin", op: t.op, a: left, b: level(n + 1) };
      } else return left;
    }
  }

  function unary(): Node {
    if (isOp("-")) {
      at++;
      return { k: "neg", a: unary() };
    }
    if (isOp("+")) {
      at++;
      return unary();
    }
    return percent();
  }

  function percent(): Node {
    let node = range();
    while (isOp("%")) {
      at++;
      node = { k: "pct", a: node };
    }
    return node;
  }

  // "A1:B2" is one token; this joins two references written apart, e.g. A1:INDEX(…) isn't
  // supported, but B2:B2 from separate tokens (after a sheet name) is.
  function range(): Node {
    const node = primary();
    if (isOp(":") && node.k === "ref") {
      at++;
      const other = primary();
      if (other.k !== "ref") throw new FormulaError("A range needs a cell on each side of the colon.");
      return {
        k: "ref",
        sheet: node.sheet,
        r1: Math.min(node.r1, other.r1),
        c1: Math.min(node.c1, other.c1),
        r2: Math.max(node.r2, other.r2),
        c2: Math.max(node.c2, other.c2),
        area: true,
      };
    }
    return node;
  }

  function primary(): Node {
    const t = tokens[at++];
    if (!t) throw new FormulaError("The formula ends too soon.");
    switch (t.type) {
      case "num":
        return { k: "num", v: t.value };
      case "str":
        return { k: "str", v: t.value };
      case "bool":
        return { k: "bool", v: t.value };
      case "err":
        return { k: "err", v: t.value };
      case "ref":
        return refNode(t);
      case "name":
        return { k: "name", name: t.name };
      case "(": {
        const inner = level(0);
        if (peek()?.type !== ")") throw new FormulaError("A closing bracket “)” is missing.");
        at++;
        return inner;
      }
      case "{":
        return arrayConstant();
      case "fn": {
        at++; // "("
        const args: Node[] = [];
        if (peek()?.type === ")") {
          at++;
          return { k: "fn", name: t.name, args };
        }
        for (;;) {
          const next = peek();
          if (next?.type === "," || next?.type === ")") args.push({ k: "blank" });
          else args.push(level(0));
          const sep = tokens[at++];
          if (!sep) throw new FormulaError("A closing bracket “)” is missing.");
          if (sep.type === ")") break;
          if (sep.type !== ",") throw new FormulaError("Something is missing between the function's values (a comma?).");
        }
        return { k: "fn", name: t.name, args };
      }
      default:
        throw new FormulaError(`There's a problem with this formula near “${text.slice(t.start, t.end)}”.`);
    }
  }

  function arrayConstant(): Node {
    const rows: Node[][] = [[]];
    for (;;) {
      const t = peek();
      if (!t) throw new FormulaError("A closing brace “}” is missing.");
      if (t.type === "}") {
        at++;
        break;
      }
      if (t.type === ",") {
        at++;
        continue;
      }
      if (t.type === ";") {
        at++;
        rows.push([]);
        continue;
      }
      rows[rows.length - 1].push(unary());
    }
    return { k: "array", rows };
  }

  if (!tokens.length) throw new FormulaError("The formula is empty.");
  const node = level(0);
  if (at < tokens.length) {
    const t = tokens[at];
    throw new FormulaError(
      t.type === ")" ? "There's an extra closing bracket “)”." : `There's a problem with this formula near “${text.slice(t.start, t.end)}”.`,
    );
  }
  return node;
}

const parsed = new Map<string, Node | FormulaError>();

/** parse(), remembered: the same formula is often in many cells. */
export function parseCached(text: string): Node | FormulaError {
  let hit = parsed.get(text);
  if (hit === undefined) {
    try {
      hit = parse(text);
    } catch (err) {
      hit = err instanceof FormulaError ? err : new FormulaError(String(err));
    }
    if (parsed.size > 20000) parsed.clear();
    parsed.set(text, hit);
  }
  return hit;
}
