// Excel's worksheet functions: maths, statistics, text, dates and times, lookups, logic,
// information and money. Each works the way Excel's does, errors included.

import { parseRange } from "../address";
import { dateParts, dateSerial, formatValue, isError, nowSerial, readTyped, SheetError, valueText, type Scalar } from "../format";
import { Arr, compare, err, FUNCTIONS, scalarOf, toBool, toNumber, toText, type Cx, type Fn, type Value } from "./engine";
import type { Node } from "./parser";

type N = number | SheetError;

// ---- Helpers ----

const isBlankArg = (n: Node | undefined) => !n || n.k === "blank";

/** One argument as a single value. */
const one = (cx: Cx, n: Node | undefined): Scalar => (isBlankArg(n) ? null : scalarOf(cx.ev(n!)));

/** One argument as a number, or `fallback` when it's left out. */
function num(cx: Cx, n: Node | undefined, fallback?: number): N {
  if (isBlankArg(n)) return fallback ?? 0;
  return toNumber(one(cx, n));
}

function text(cx: Cx, n: Node | undefined, fallback = ""): string | SheetError {
  if (isBlankArg(n)) return fallback;
  return toText(one(cx, n));
}

function bool(cx: Cx, n: Node | undefined, fallback: boolean): boolean | SheetError {
  if (isBlankArg(n)) return fallback;
  return toBool(one(cx, n));
}

/** Evaluated argument as a block (a single value becomes a 1×1 block). */
function block(cx: Cx, n: Node | undefined): Arr {
  if (isBlankArg(n)) return new Arr([[null]]);
  const v = cx.ev(n!);
  return v instanceof Arr ? v : new Arr([[v]]);
}

/**
 * The numbers in a function's arguments, like SUM: numbers in ranges count, text and TRUE/FALSE
 * there are skipped, but typed directly (=SUM("3",TRUE)) they're turned into numbers.
 */
function numbers(cx: Cx, args: Node[], countLogical = false): number[] | SheetError {
  const out: number[] = [];
  for (const a of args) {
    if (a.k === "blank") continue;
    const v = cx.ev(a);
    if (v instanceof Arr || a.k === "ref") {
      const values = v instanceof Arr ? v.values() : [v];
      for (const x of values) {
        if (typeof x === "number") out.push(x);
        else if (isError(x)) return x;
        else if (countLogical && typeof x === "boolean") out.push(x ? 1 : 0);
      }
    } else {
      const n = toNumber(v);
      if (isError(n)) return n;
      out.push(n);
    }
  }
  return out;
}

/** Every value in the arguments (blocks flattened). */
function allValues(cx: Cx, args: Node[]): Scalar[] {
  const out: Scalar[] = [];
  for (const a of args) {
    if (a.k === "blank") continue;
    const v = cx.ev(a);
    if (v instanceof Arr) for (const x of v.values()) out.push(x);
    else out.push(v);
  }
  return out;
}

function def(names: string | string[], f: Fn) {
  for (const name of Array.isArray(names) ? names : [names]) FUNCTIONS[name] = f;
}

/**
 * A function of single values that also works on blocks, one value at a time, like Excel's
 * array maths: =LEN(A1:A3) gives three lengths.
 */
function elem(names: string | string[], f: (...v: Scalar[]) => Scalar, opts: { min?: number; max?: number } = {}) {
  def(names, (args, cx) => {
    if (opts.min !== undefined && args.length < opts.min) return err("#VALUE!");
    if (opts.max !== undefined && args.length > opts.max) return err("#VALUE!");
    const vals = args.map((a) => (a.k === "blank" ? null : cx.ev(a)));
    const arrays = vals.filter((v): v is Arr => v instanceof Arr);
    if (!arrays.length) return f(...(vals as Scalar[]));
    const h = Math.max(...arrays.map((a) => a.height));
    const w = Math.max(...arrays.map((a) => a.width));
    const rows: Scalar[][] = [];
    for (let i = 0; i < h; i++) {
      const row: Scalar[] = [];
      for (let j = 0; j < w; j++)
        row.push(
          f(
            ...vals.map((v) => {
              if (!(v instanceof Arr)) return v;
              const r = v.height === 1 ? 0 : i;
              const c = v.width === 1 ? 0 : j;
              return r < v.height && c < v.width ? v.at(r, c) : err("#N/A");
            }),
          ),
        );
      rows.push(row);
    }
    return new Arr(rows);
  });
}

/** elem() for numbers: each argument is turned into a number first; errors pass straight through. */
function numeric(names: string | string[], f: (...n: number[]) => Scalar, opts: { min?: number; max?: number } = {}) {
  elem(
    names,
    (...v) => {
      const ns: number[] = [];
      for (const x of v) {
        const n = toNumber(x ?? null);
        if (isError(n)) return n;
        ns.push(n);
      }
      const r = f(...ns);
      return typeof r === "number" && !Number.isFinite(r) ? err("#NUM!") : r;
    },
    opts,
  );
}

/** Text functions: each argument as text (numbers as General shows them). */
function textual(names: string | string[], f: (...t: string[]) => Scalar, opts: { min?: number; max?: number } = {}) {
  elem(
    names,
    (...v) => {
      const ts: string[] = [];
      for (const x of v) {
        if (isError(x)) return x;
        ts.push(valueText(x));
      }
      return f(...ts);
    },
    opts,
  );
}

// ---- Matching (COUNTIF, SUMIF, MATCH …) ----

/** "a*b?" wildcards (with ~ to mean the symbol itself) → a regular expression. */
function wildcard(pattern: string): RegExp | null {
  if (!/[*?]/.test(pattern)) return null;
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "~" && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (ch === "*") re += "[\\s\\S]*";
    else if (ch === "?") re += "[\\s\\S]";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** COUNTIF-style criteria: 5, ">5", "<>apple", "app*", "=" (empty), "<>" (not empty). */
export function criteria(c: Scalar): (v: Scalar) => boolean {
  if (typeof c === "number") return (v) => (typeof v === "number" ? v === c : typeof v === "string" && v.trim() !== "" && Number(v) === c);
  if (typeof c === "boolean") return (v) => v === c;
  if (c === null) return (v) => v === 0;
  if (isError(c)) return (v) => isError(v) && v.code === c.code;
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c)!;
  const op = m[1] ?? "=";
  const rest = m[2];
  const typed = rest === "" ? null : readTyped(rest).value;
  if (typeof typed === "number") {
    return (v) => {
      if (typeof v !== "number") return op === "<>";
      switch (op) {
        case "=":
          return v === typed;
        case "<>":
          return v !== typed;
        case "<":
          return v < typed;
        case ">":
          return v > typed;
        case "<=":
          return v <= typed;
        default:
          return v >= typed;
      }
    };
  }
  if (rest === "") {
    if (op === "=") return (v) => v === null || v === "";
    if (op === "<>") return (v) => v !== null && v !== "";
  }
  if (typeof typed === "boolean") return (v) => (op === "<>" ? v !== typed : v === typed);
  const re = op === "=" || op === "<>" ? wildcard(rest) : null;
  const lower = rest.toLowerCase();
  return (v) => {
    if (op === "=" || op === "<>") {
      const t = v === null ? "" : typeof v === "string" ? v : null;
      const same = t !== null && (re ? re.test(t) : t.toLowerCase() === lower);
      return op === "=" ? same : !same;
    }
    if (typeof v !== "string") return false;
    const cmp = compare(v, rest);
    return op === "<" ? cmp < 0 : op === ">" ? cmp > 0 : op === "<=" ? cmp <= 0 : cmp >= 0;
  };
}

/** Exact matching for lookups: text ignores case and understands wildcards. */
function matcher(lookup: Scalar, wild = true): (v: Scalar) => boolean {
  if (typeof lookup === "string") {
    const re = wild ? wildcard(lookup) : null;
    const lower = lookup.toLowerCase();
    return (v) => typeof v === "string" && (re ? re.test(v) : v.toLowerCase() === lower);
  }
  return (v) => v !== null && compare(v, lookup) === 0 && typeof v === typeof lookup;
}

/** Where a value is in a list. type 1: largest ≤ it (sorted up); 0: exact; −1: smallest ≥ it (sorted down). */
function position(list: Scalar[], lookup: Scalar, type: number): number {
  if (type === 0) {
    const is = matcher(lookup);
    return list.findIndex(is);
  }
  // Binary search, as Excel does, so it expects the list in order.
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = list[mid];
    if (v === null) {
      hi = mid - 1;
      continue;
    }
    const kindMatch = typeof v === typeof lookup;
    const cmp = kindMatch ? compare(v, lookup) : typeof v === "number" ? -1 : 1;
    if (type > 0 ? cmp <= 0 : cmp >= 0) {
      if (kindMatch) found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** The ranges of a *IFS function: pairs of (range, criteria), checked together. */
function ifsMask(cx: Cx, pairs: Node[], size?: { h: number; w: number }): boolean[][] | SheetError {
  let mask: boolean[][] | null = null;
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const range = block(cx, pairs[i]);
    const crit = one(cx, pairs[i + 1]);
    const h = size?.h ?? range.height;
    const w = size?.w ?? range.width;
    if (range.height !== h || range.width !== w) return err("#VALUE!");
    const test = criteria(crit);
    const m: boolean[][] = range.rows.map((row) => row.map((v) => test(v)));
    mask = mask ? mask.map((row, r) => row.map((ok, c) => ok && m[r][c])) : m;
    if (!size) size = { h, w };
  }
  return mask ?? err("#VALUE!");
}

/** For SUMIF and friends: values from `target` (or from the range) where the criteria match. */
function picked(target: Arr, mask: boolean[][]): Scalar[] {
  const out: Scalar[] = [];
  for (let r = 0; r < mask.length; r++) for (let c = 0; c < mask[r].length; c++) if (mask[r][c]) out.push(target.at(r, c));
  return out;
}

/** SUMIF's sum range is the same shape as the criteria range, starting at its top-left. */
function sameShape(cx: Cx, n: Node, like: Arr): Arr {
  if (n.k === "ref" && like.ref) {
    const s = cx.engine.sheetIndex(n.sheet, cx.sheet);
    return cx.engine.range(s, n.r1, n.c1, n.r1 + like.height - 1, n.c1 + like.width - 1);
  }
  return block(cx, n);
}

const onlyNumbers = (list: Scalar[]) => list.filter((v): v is number => typeof v === "number");

// ---- Maths ----

def("SUM", (args, cx) => {
  const ns = numbers(cx, args);
  return isError(ns) ? ns : ns.reduce((a, b) => a + b, 0);
});
def("SUMSQ", (args, cx) => {
  const ns = numbers(cx, args);
  return isError(ns) ? ns : ns.reduce((a, b) => a + b * b, 0);
});
def("PRODUCT", (args, cx) => {
  const ns = numbers(cx, args);
  return isError(ns) ? ns : ns.length ? ns.reduce((a, b) => a * b, 1) : 0;
});
def("SUMPRODUCT", (args, cx) => {
  const blocks = args.map((a) => block(cx, a));
  if (!blocks.length) return err("#VALUE!");
  const { height, width } = blocks[0];
  if (blocks.some((b) => b.height !== height || b.width !== width)) return err("#VALUE!");
  let total = 0;
  for (let r = 0; r < height; r++)
    for (let c = 0; c < width; c++) {
      let p = 1;
      for (const b of blocks) {
        const v = b.at(r, c);
        if (isError(v)) return v;
        p *= typeof v === "number" ? v : 0;
      }
      total += p;
    }
  return total;
});
def("SUMIF", (args, cx) => {
  const range = block(cx, args[0]);
  const test = criteria(one(cx, args[1]));
  const target = args[2] && args[2].k !== "blank" ? sameShape(cx, args[2], range) : range;
  let total = 0;
  range.rows.forEach((row, r) =>
    row.forEach((v, c) => {
      if (!test(v)) return;
      const t = target.at(r, c);
      if (typeof t === "number") total += t;
    }),
  );
  return total;
});
def("SUMIFS", (args, cx) => {
  const target = block(cx, args[0]);
  const mask = ifsMask(cx, args.slice(1), { h: target.height, w: target.width });
  if (isError(mask)) return mask;
  return onlyNumbers(picked(target, mask)).reduce((a, b) => a + b, 0);
});
def("COUNTIF", (args, cx) => {
  const range = block(cx, args[0]);
  const test = criteria(one(cx, args[1]));
  let n = 0;
  for (const v of range.values()) if (test(v)) n++;
  return n;
});
def("COUNTIFS", (args, cx) => {
  const mask = ifsMask(cx, args);
  if (isError(mask)) return mask;
  return mask.flat().filter(Boolean).length;
});
def("AVERAGEIF", (args, cx) => {
  const range = block(cx, args[0]);
  const test = criteria(one(cx, args[1]));
  const target = args[2] && args[2].k !== "blank" ? sameShape(cx, args[2], range) : range;
  const ns: number[] = [];
  range.rows.forEach((row, r) =>
    row.forEach((v, c) => {
      const t = target.at(r, c);
      if (test(v) && typeof t === "number") ns.push(t);
    }),
  );
  return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : err("#DIV/0!");
});
def("AVERAGEIFS", (args, cx) => {
  const target = block(cx, args[0]);
  const mask = ifsMask(cx, args.slice(1), { h: target.height, w: target.width });
  if (isError(mask)) return mask;
  const ns = onlyNumbers(picked(target, mask));
  return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : err("#DIV/0!");
});
def("MAXIFS", (args, cx) => {
  const target = block(cx, args[0]);
  const mask = ifsMask(cx, args.slice(1), { h: target.height, w: target.width });
  if (isError(mask)) return mask;
  const ns = onlyNumbers(picked(target, mask));
  return ns.length ? Math.max(...ns) : 0;
});
def("MINIFS", (args, cx) => {
  const target = block(cx, args[0]);
  const mask = ifsMask(cx, args.slice(1), { h: target.height, w: target.width });
  if (isError(mask)) return mask;
  const ns = onlyNumbers(picked(target, mask));
  return ns.length ? Math.min(...ns) : 0;
});

const roundTo = (n: number, digits: number, how: "near" | "up" | "down") => {
  const f = 10 ** digits;
  const x = Math.abs(n) * f;
  // A tiny nudge so 2.675 rounds to 2.68 like Excel, despite how computers store decimals.
  const fixed = Number(x.toPrecision(15));
  const r = how === "near" ? Math.round(fixed) : how === "up" ? Math.ceil(fixed) : Math.floor(fixed);
  return (Math.sign(n) * r) / f;
};
numeric("ROUND", (n, d) => roundTo(n, Math.trunc(d), "near"), { min: 2, max: 2 });
numeric("ROUNDUP", (n, d) => roundTo(n, Math.trunc(d), "up"), { min: 2, max: 2 });
numeric("ROUNDDOWN", (n, d) => roundTo(n, Math.trunc(d), "down"), { min: 2, max: 2 });
numeric("MROUND", (n, m) => (m === 0 ? 0 : Math.sign(n) !== Math.sign(m) && n !== 0 ? err("#NUM!") : Math.round(Number((n / m).toPrecision(15))) * m), { min: 2, max: 2 });
numeric("INT", (n) => Math.floor(n), { min: 1, max: 1 });
numeric("TRUNC", (n, d = 0) => roundTo(n, Math.trunc(d), "down"), { min: 1, max: 2 });
numeric("MOD", (n, d) => (d === 0 ? err("#DIV/0!") : n - d * Math.floor(n / d)), { min: 2, max: 2 });
numeric("QUOTIENT", (n, d) => (d === 0 ? err("#DIV/0!") : Math.trunc(n / d)), { min: 2, max: 2 });
numeric("ABS", (n) => Math.abs(n), { min: 1, max: 1 });
numeric("SQRT", (n) => (n < 0 ? err("#NUM!") : Math.sqrt(n)), { min: 1, max: 1 });
numeric("SQRTPI", (n) => (n < 0 ? err("#NUM!") : Math.sqrt(n * Math.PI)), { min: 1, max: 1 });
numeric("POWER", (a, b) => (a === 0 && b === 0 ? err("#NUM!") : a === 0 && b < 0 ? err("#DIV/0!") : Math.pow(a, b)), { min: 2, max: 2 });
numeric("EXP", (n) => Math.exp(n), { min: 1, max: 1 });
numeric("LN", (n) => (n <= 0 ? err("#NUM!") : Math.log(n)), { min: 1, max: 1 });
numeric("LOG10", (n) => (n <= 0 ? err("#NUM!") : Math.log10(n)), { min: 1, max: 1 });
numeric("LOG", (n, b = 10) => (n <= 0 || b <= 0 ? err("#NUM!") : b === 1 ? err("#DIV/0!") : Math.log(n) / Math.log(b)), { min: 1, max: 2 });
def("PI", () => Math.PI);
def("RAND", () => Math.random());
numeric("RANDBETWEEN", (a, b) => (a > b ? err("#NUM!") : Math.ceil(a) + Math.floor(Math.random() * (Math.floor(b) - Math.ceil(a) + 1))), { min: 2, max: 2 });
numeric("SIGN", (n) => Math.sign(n), { min: 1, max: 1 });
numeric(
  ["CEILING", "CEILING.PRECISE", "ISO.CEILING"],
  (n, s = 1) => (s === 0 ? 0 : n > 0 && s < 0 ? err("#NUM!") : Math.ceil(Number((n / s).toPrecision(15))) * s),
  { min: 1, max: 2 },
);
numeric("CEILING.MATH", (n, s = 1, mode = 0) => {
  if (s === 0) return 0;
  const step = Math.abs(s);
  return n < 0 && mode ? -Math.ceil(Number((-n / step).toPrecision(15))) * step : Math.ceil(Number((n / step).toPrecision(15))) * step;
}, { min: 1, max: 3 });
numeric(
  ["FLOOR", "FLOOR.PRECISE"],
  (n, s = 1) => (s === 0 ? err("#DIV/0!") : n > 0 && s < 0 ? err("#NUM!") : Math.floor(Number((n / s).toPrecision(15))) * s),
  { min: 1, max: 2 },
);
numeric("FLOOR.MATH", (n, s = 1, mode = 0) => {
  if (s === 0) return 0;
  const step = Math.abs(s);
  return n < 0 && mode ? -Math.floor(Number((-n / step).toPrecision(15))) * step : Math.floor(Number((n / step).toPrecision(15))) * step;
}, { min: 1, max: 3 });
const fact = (n: number) => {
  let f = 1;
  for (let i = 2; i <= n; i++) f *= i;
  return f;
};
numeric("FACT", (n) => (n < 0 ? err("#NUM!") : fact(Math.floor(n))), { min: 1, max: 1 });
numeric("FACTDOUBLE", (n) => {
  if (n < -1) return err("#NUM!");
  let f = 1;
  for (let i = Math.floor(n); i > 1; i -= 2) f *= i;
  return f;
}, { min: 1, max: 1 });
numeric("COMBIN", (n, k) => {
  n = Math.floor(n);
  k = Math.floor(k);
  if (n < 0 || k < 0 || k > n) return err("#NUM!");
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}, { min: 2, max: 2 });
numeric("PERMUT", (n, k) => {
  n = Math.floor(n);
  k = Math.floor(k);
  if (n < 0 || k < 0 || k > n) return err("#NUM!");
  let r = 1;
  for (let i = 0; i < k; i++) r *= n - i;
  return r;
}, { min: 2, max: 2 });
numeric("EVEN", (n) => {
  const up = Math.ceil(Math.abs(n));
  return Math.sign(n || 1) * (up % 2 ? up + 1 : up);
}, { min: 1, max: 1 });
numeric("ODD", (n) => {
  const up = Math.ceil(Math.abs(n));
  return Math.sign(n || 1) * (up % 2 ? up : up + 1);
}, { min: 1, max: 1 });
const gcd2 = (a: number, b: number): number => (b ? gcd2(b, a % b) : a);
def("GCD", (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (ns.some((n) => n < 0)) return err("#NUM!");
  return ns.map(Math.floor).reduce(gcd2, 0);
});
def("LCM", (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (ns.some((n) => n < 0)) return err("#NUM!");
  return ns.map(Math.floor).reduce((a, b) => (a === 0 || b === 0 ? 0 : (a * b) / gcd2(a, b)), 1);
});
numeric("SIN", Math.sin, { min: 1, max: 1 });
numeric("COS", Math.cos, { min: 1, max: 1 });
numeric("TAN", Math.tan, { min: 1, max: 1 });
numeric("ASIN", (n) => (Math.abs(n) > 1 ? err("#NUM!") : Math.asin(n)), { min: 1, max: 1 });
numeric("ACOS", (n) => (Math.abs(n) > 1 ? err("#NUM!") : Math.acos(n)), { min: 1, max: 1 });
numeric("ATAN", Math.atan, { min: 1, max: 1 });
numeric("ATAN2", (x, y) => (x === 0 && y === 0 ? err("#DIV/0!") : Math.atan2(y, x)), { min: 2, max: 2 });
numeric("SINH", Math.sinh, { min: 1, max: 1 });
numeric("COSH", Math.cosh, { min: 1, max: 1 });
numeric("TANH", Math.tanh, { min: 1, max: 1 });
numeric("DEGREES", (n) => (n * 180) / Math.PI, { min: 1, max: 1 });
numeric("RADIANS", (n) => (n * Math.PI) / 180, { min: 1, max: 1 });

/** SUBTOTAL's function numbers (101–111 also skip hidden rows; Sheets treats them the same). */
const SUBTOTALS: Record<number, string> = { 1: "AVERAGE", 2: "COUNT", 3: "COUNTA", 4: "MAX", 5: "MIN", 6: "PRODUCT", 7: "STDEV", 8: "STDEVP", 9: "SUM", 10: "VAR", 11: "VARP" };
def("SUBTOTAL", (args, cx) => {
  const n = num(cx, args[0]);
  if (isError(n)) return n;
  const name = SUBTOTALS[Math.trunc(n) % 100];
  if (!name) return err("#VALUE!");
  // Other SUBTOTALs inside the ranges are left out, so totals of subtotals don't count twice.
  return FUNCTIONS[name](args.slice(1), cx);
});

// ---- Statistics ----

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const mean = (ns: number[]) => sum(ns) / ns.length;

def("AVERAGE", (args, cx) => {
  const ns = numbers(cx, args);
  return isError(ns) ? ns : ns.length ? mean(ns) : err("#DIV/0!");
});
def("AVERAGEA", (args, cx) => {
  const vals = allValues(cx, args).filter((v) => v !== null);
  const ns: number[] = [];
  for (const v of vals) {
    if (isError(v)) return v;
    ns.push(typeof v === "number" ? v : v === true ? 1 : 0);
  }
  return ns.length ? mean(ns) : err("#DIV/0!");
});
def("MIN", (args, cx) => {
  const ns = numbers(cx, args);
  return isError(ns) ? ns : ns.length ? ns.reduce((a, b) => Math.min(a, b)) : 0;
});
def("MAX", (args, cx) => {
  const ns = numbers(cx, args);
  return isError(ns) ? ns : ns.length ? ns.reduce((a, b) => Math.max(a, b)) : 0;
});
def("MINA", (args, cx) => {
  const ns = numbers(cx, args, true);
  return isError(ns) ? ns : ns.length ? Math.min(...ns) : 0;
});
def("MAXA", (args, cx) => {
  const ns = numbers(cx, args, true);
  return isError(ns) ? ns : ns.length ? Math.max(...ns) : 0;
});
def("COUNT", (args, cx) => {
  let n = 0;
  for (const a of args) {
    if (a.k === "blank") continue;
    const v = cx.ev(a);
    if (v instanceof Arr || a.k === "ref") {
      for (const x of v instanceof Arr ? v.values() : [v]) if (typeof x === "number") n++;
    } else if (!isError(toNumber(v))) n++;
  }
  return n;
});
def("COUNTA", (args, cx) => allValues(cx, args).filter((v) => v !== null).length);
def("COUNTBLANK", (args, cx) => allValues(cx, args).filter((v) => v === null || v === "").length);
def("MEDIAN", (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (!ns.length) return err("#NUM!");
  const s = [...ns].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
});
def(["MODE", "MODE.SNGL"], (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  const counts = new Map<number, number>();
  let best: number | null = null;
  let bestCount = 1;
  for (const n of ns) {
    const c = (counts.get(n) ?? 0) + 1;
    counts.set(n, c);
    if (c > bestCount) {
      best = n;
      bestCount = c;
    }
  }
  return best ?? err("#N/A");
});
const variance = (ns: number[], sample: boolean) => {
  const m = mean(ns);
  return sum(ns.map((n) => (n - m) ** 2)) / (ns.length - (sample ? 1 : 0));
};
const spread = (sample: boolean, root: boolean): Fn => (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (ns.length < (sample ? 2 : 1)) return err("#DIV/0!");
  const v = variance(ns, sample);
  return root ? Math.sqrt(v) : v;
};
def(["STDEV", "STDEV.S"], spread(true, true));
def(["STDEVP", "STDEV.P"], spread(false, true));
def(["VAR", "VAR.S"], spread(true, false));
def(["VARP", "VAR.P"], spread(false, false));
def("AVEDEV", (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (!ns.length) return err("#NUM!");
  const m = mean(ns);
  return mean(ns.map((n) => Math.abs(n - m)));
});
def("GEOMEAN", (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (!ns.length || ns.some((n) => n <= 0)) return err("#NUM!");
  return Math.exp(mean(ns.map(Math.log)));
});
def("HARMEAN", (args, cx) => {
  const ns = numbers(cx, args);
  if (isError(ns)) return ns;
  if (!ns.length || ns.some((n) => n <= 0)) return err("#NUM!");
  return ns.length / sum(ns.map((n) => 1 / n));
});
const kth = (largest: boolean): Fn => (args, cx) => {
  const ns = numbers(cx, [args[0]]);
  if (isError(ns)) return ns;
  const k = num(cx, args[1]);
  if (isError(k)) return k;
  const s = [...ns].sort((a, b) => (largest ? b - a : a - b));
  const i = Math.ceil(k) - 1;
  return i < 0 || i >= s.length ? err("#NUM!") : s[i];
};
def("LARGE", kth(true));
def("SMALL", kth(false));
def(["RANK", "RANK.EQ", "RANK.AVG"], (args, cx) => {
  const n = num(cx, args[0]);
  if (isError(n)) return n;
  const ns = numbers(cx, [args[1]]);
  if (isError(ns)) return ns;
  const asc = num(cx, args[2], 0);
  if (isError(asc)) return asc;
  if (!ns.includes(n)) return err("#N/A");
  return ns.filter((x) => (asc ? x < n : x > n)).length + 1;
});
const percentile = (ns: number[], p: number) => {
  const s = [...ns].sort((a, b) => a - b);
  const at = p * (s.length - 1);
  const lo = Math.floor(at);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (at - lo);
};
def(["PERCENTILE", "PERCENTILE.INC"], (args, cx) => {
  const ns = numbers(cx, [args[0]]);
  if (isError(ns)) return ns;
  const p = num(cx, args[1]);
  if (isError(p)) return p;
  if (!ns.length || p < 0 || p > 1) return err("#NUM!");
  return percentile(ns, p);
});
def(["QUARTILE", "QUARTILE.INC"], (args, cx) => {
  const ns = numbers(cx, [args[0]]);
  if (isError(ns)) return ns;
  const q = num(cx, args[1]);
  if (isError(q)) return q;
  if (!ns.length || q < 0 || q > 4) return err("#NUM!");
  return percentile(ns, Math.floor(q) / 4);
});
def(["PERCENTRANK", "PERCENTRANK.INC"], (args, cx) => {
  const ns = numbers(cx, [args[0]]);
  if (isError(ns)) return ns;
  const x = num(cx, args[1]);
  if (isError(x)) return x;
  const digits = num(cx, args[2], 3);
  if (isError(digits)) return digits;
  const s = [...ns].sort((a, b) => a - b);
  if (!s.length || x < s[0] || x > s[s.length - 1]) return err("#N/A");
  let i = s.findIndex((v) => v >= x);
  let rank: number;
  if (s[i] === x) rank = i / (s.length - 1 || 1);
  else {
    i--;
    rank = (i + (x - s[i]) / (s[i + 1] - s[i])) / (s.length - 1);
  }
  return roundTo(rank, digits, "down");
});
function paired(cx: Cx, args: Node[]): [number[], number[]] | SheetError {
  const a = block(cx, args[0]);
  const b = block(cx, args[1]);
  const xs = [...a.values()];
  const ys = [...b.values()];
  if (xs.length !== ys.length) return err("#N/A");
  const X: number[] = [];
  const Y: number[] = [];
  xs.forEach((x, i) => {
    const y = ys[i];
    if (typeof x === "number" && typeof y === "number") {
      X.push(x);
      Y.push(y);
    }
  });
  return [X, Y];
}
def(["CORREL", "PEARSON"], (args, cx) => {
  const p = paired(cx, args);
  if (isError(p)) return p;
  const [X, Y] = p;
  if (X.length < 2) return err("#DIV/0!");
  const mx = mean(X);
  const my = mean(Y);
  const num_ = sum(X.map((x, i) => (x - mx) * (Y[i] - my)));
  const den = Math.sqrt(sum(X.map((x) => (x - mx) ** 2)) * sum(Y.map((y) => (y - my) ** 2)));
  return den === 0 ? err("#DIV/0!") : num_ / den;
});
function regression(cx: Cx, args: Node[]): { slope: number; intercept: number; X: number[]; Y: number[] } | SheetError {
  // Excel's argument order: known y's, then known x's.
  const p = paired(cx, [args[1], args[0]]);
  if (isError(p)) return p;
  const [X, Y] = p;
  if (X.length < 2) return err("#DIV/0!");
  const mx = mean(X);
  const my = mean(Y);
  const sxx = sum(X.map((x) => (x - mx) ** 2));
  if (sxx === 0) return err("#DIV/0!");
  const slope = sum(X.map((x, i) => (x - mx) * (Y[i] - my))) / sxx;
  return { slope, intercept: my - slope * mx, X, Y };
}
def("SLOPE", (args, cx) => {
  const r = regression(cx, args);
  return isError(r) ? r : r.slope;
});
def("INTERCEPT", (args, cx) => {
  const r = regression(cx, args);
  return isError(r) ? r : r.intercept;
});
def(["FORECAST", "FORECAST.LINEAR"], (args, cx) => {
  const x = num(cx, args[0]);
  if (isError(x)) return x;
  const r = regression(cx, args.slice(1));
  return isError(r) ? r : r.intercept + r.slope * x;
});
def("RSQ", (args, cx) => {
  const c = FUNCTIONS.CORREL(args, cx);
  return typeof c === "number" ? c * c : c;
});

// ---- Logic ----

def("IF", (args, cx) => {
  if (args.length < 1 || args.length > 3) return err("#VALUE!");
  const test = cx.ev(args[0]);
  if (test instanceof Arr) {
    return new Arr(
      test.rows.map((row) =>
        row.map((t) => {
          const b = toBool(t);
          if (isError(b)) return b;
          return b ? one(cx, args[1]) ?? 0 : args.length > 2 ? one(cx, args[2]) ?? 0 : false;
        }),
      ),
    );
  }
  const b = toBool(test);
  if (isError(b)) return b;
  if (b) return isBlankArg(args[1]) ? 0 : cx.ev(args[1]);
  return args.length > 2 ? (isBlankArg(args[2]) ? 0 : cx.ev(args[2])) : false;
});
def("IFS", (args, cx) => {
  for (let i = 0; i + 1 < args.length; i += 2) {
    const b = toBool(one(cx, args[i]));
    if (isError(b)) return b;
    if (b) return cx.ev(args[i + 1]);
  }
  return err("#N/A");
});
def("IFERROR", (args, cx) => {
  const v = cx.ev(args[0]);
  if (v instanceof Arr) return new Arr(v.rows.map((row) => row.map((x) => (isError(x) ? one(cx, args[1]) : x))));
  return isError(v) ? (isBlankArg(args[1]) ? 0 : cx.ev(args[1])) : v;
});
def("IFNA", (args, cx) => {
  const v = cx.ev(args[0]);
  return isError(v) && v.code === "#N/A" ? cx.ev(args[1]) : v;
});
const logical = (combine: (bs: boolean[]) => boolean): Fn => (args, cx) => {
  const bs: boolean[] = [];
  for (const a of args) {
    const v = cx.ev(a);
    for (const x of v instanceof Arr ? v.values() : [v]) {
      if (isError(x)) return x;
      if (x === null || (typeof x === "string" && (v instanceof Arr || a.k === "ref"))) continue;
      const b = toBool(x);
      if (isError(b)) return b;
      bs.push(b);
    }
  }
  return bs.length ? combine(bs) : err("#VALUE!");
};
def("AND", logical((bs) => bs.every(Boolean)));
def("OR", logical((bs) => bs.some(Boolean)));
def("XOR", logical((bs) => bs.filter(Boolean).length % 2 === 1));
elem("NOT", (v) => {
  const b = toBool(v);
  return isError(b) ? b : !b;
}, { min: 1, max: 1 });
def("TRUE", () => true);
def("FALSE", () => false);
def("SWITCH", (args, cx) => {
  const v = one(cx, args[0]);
  if (isError(v)) return v;
  let i = 1;
  for (; i + 1 < args.length; i += 2) if (compare(one(cx, args[i]), v) === 0) return cx.ev(args[i + 1]);
  return i < args.length ? cx.ev(args[i]) : err("#N/A");
});
def("CHOOSE", (args, cx) => {
  const i = num(cx, args[0]);
  if (isError(i)) return i;
  const k = Math.trunc(i);
  return k < 1 || k >= args.length ? err("#VALUE!") : cx.ev(args[k]);
});

// ---- Information ----

def("ISBLANK", (args, cx) => one(cx, args[0]) === null);
elem("ISNUMBER", (v) => typeof v === "number", { min: 1, max: 1 });
elem("ISTEXT", (v) => typeof v === "string", { min: 1, max: 1 });
elem("ISNONTEXT", (v) => typeof v !== "string", { min: 1, max: 1 });
elem("ISLOGICAL", (v) => typeof v === "boolean", { min: 1, max: 1 });
elem("ISERROR", (v) => isError(v), { min: 1, max: 1 });
elem("ISERR", (v) => isError(v) && v.code !== "#N/A", { min: 1, max: 1 });
elem("ISNA", (v) => isError(v) && v.code === "#N/A", { min: 1, max: 1 });
numeric("ISEVEN", (n) => Math.trunc(n) % 2 === 0, { min: 1, max: 1 });
numeric("ISODD", (n) => Math.abs(Math.trunc(n)) % 2 === 1, { min: 1, max: 1 });
def("ISREF", (args) => args[0]?.k === "ref");
def("ISFORMULA", (args, cx) => {
  const a = args[0];
  if (a?.k !== "ref") return err("#VALUE!");
  const s = cx.engine.sheetIndex(a.sheet, cx.sheet);
  const cell = cx.engine.book.sheets[s]?.cells[`${a.r1}:${a.c1}`];
  return Boolean(cell?.v.startsWith("="));
});
def("FORMULATEXT", (args, cx) => {
  const a = args[0];
  if (a?.k !== "ref") return err("#VALUE!");
  const s = cx.engine.sheetIndex(a.sheet, cx.sheet);
  const cell = cx.engine.book.sheets[s]?.cells[`${a.r1}:${a.c1}`];
  return cell?.v.startsWith("=") ? cell.v : err("#N/A");
});
elem("N", (v) => (typeof v === "number" ? v : v === true ? 1 : isError(v) ? v : 0), { min: 1, max: 1 });
def("NA", () => err("#N/A"));
def("TYPE", (args, cx) => {
  const v = cx.ev(args[0]);
  return v instanceof Arr ? 64 : typeof v === "number" || v === null ? 1 : typeof v === "string" ? 2 : typeof v === "boolean" ? 4 : 16;
});
def("ERROR.TYPE", (args, cx) => {
  const v = one(cx, args[0]);
  const codes = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"];
  return isError(v) ? codes.indexOf(v.code) + 1 || err("#N/A") : err("#N/A");
});
def("SHEET", (args, cx) => {
  const a = args[0];
  if (!a) return cx.sheet + 1;
  if (a.k === "ref") return cx.engine.sheetIndex(a.sheet, cx.sheet) + 1;
  const name = text(cx, a);
  if (isError(name)) return name;
  const i = cx.engine.sheetIndex(name, cx.sheet);
  return i < 0 ? err("#N/A") : i + 1;
});
def("SHEETS", (_args, cx) => cx.engine.book.sheets.length);

// ---- Text ----

def(["CONCAT", "CONCATENATE"], (args, cx) => {
  let out = "";
  for (const v of allValues(cx, args)) {
    if (isError(v)) return v;
    out += valueText(v);
  }
  return out;
});
def("TEXTJOIN", (args, cx) => {
  const sep = text(cx, args[0]);
  if (isError(sep)) return sep;
  const skip = bool(cx, args[1], true);
  if (isError(skip)) return skip;
  const parts: string[] = [];
  for (const v of allValues(cx, args.slice(2))) {
    if (isError(v)) return v;
    const t = valueText(v);
    if (skip && t === "") continue;
    parts.push(t);
  }
  return parts.join(sep);
});
textual("LEN", (t) => t.length, { min: 1, max: 1 });
elem("LEFT", (v, n) => {
  if (isError(v)) return v;
  const k = n === undefined ? 1 : toNumber(n);
  if (isError(k)) return k;
  return k < 0 ? err("#VALUE!") : valueText(v).slice(0, Math.floor(k));
}, { min: 1, max: 2 });
elem("RIGHT", (v, n) => {
  if (isError(v)) return v;
  const k = n === undefined ? 1 : toNumber(n);
  if (isError(k)) return k;
  const t = valueText(v);
  return k < 0 ? err("#VALUE!") : Math.floor(k) === 0 ? "" : t.slice(-Math.floor(k));
}, { min: 1, max: 2 });
elem("MID", (v, s, n) => {
  if (isError(v)) return v;
  const a = toNumber(s);
  const b = toNumber(n);
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (a < 1 || b < 0) return err("#VALUE!");
  return valueText(v).substr(Math.floor(a) - 1, Math.floor(b));
}, { min: 3, max: 3 });
textual("UPPER", (t) => t.toUpperCase(), { min: 1, max: 1 });
textual("LOWER", (t) => t.toLowerCase(), { min: 1, max: 1 });
textual("PROPER", (t) => t.toLowerCase().replace(/(^|[^A-Za-zÀ-￿'])([A-Za-zÀ-￿])/g, (_m, a: string, b: string) => a + b.toUpperCase()), { min: 1, max: 1 });
textual("TRIM", (t) => t.replace(/ +/g, " ").trim(), { min: 1, max: 1 });
textual("CLEAN", (t) => t.replace(/[\x00-\x1f]/g, ""), { min: 1, max: 1 });
elem("SUBSTITUTE", (v, from, to, nth) => {
  for (const x of [v, from, to, nth]) if (isError(x)) return x;
  const t = valueText(v);
  const f = valueText(from);
  const r = valueText(to);
  if (!f) return t;
  if (nth === undefined || nth === null) return t.split(f).join(r);
  const k = toNumber(nth);
  if (isError(k)) return k;
  if (k < 1) return err("#VALUE!");
  let at = -1;
  for (let i = 0; i < Math.floor(k); i++) {
    at = t.indexOf(f, at + 1);
    if (at < 0) return t;
  }
  return t.slice(0, at) + r + t.slice(at + f.length);
}, { min: 3, max: 4 });
elem("REPLACE", (v, s, n, by) => {
  for (const x of [v, s, n, by]) if (isError(x)) return x;
  const a = toNumber(s);
  const b = toNumber(n);
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (a < 1 || b < 0) return err("#VALUE!");
  const t = valueText(v);
  return t.slice(0, Math.floor(a) - 1) + valueText(by) + t.slice(Math.floor(a) - 1 + Math.floor(b));
}, { min: 4, max: 4 });
const finder = (search: boolean) => (what: Scalar, within: Scalar, start: Scalar) => {
  for (const x of [what, within, start]) if (isError(x)) return x;
  const s = start === undefined || start === null ? 1 : toNumber(start);
  if (isError(s)) return s;
  const hay = valueText(within);
  const needle = valueText(what);
  if (s < 1 || s > hay.length + 1) return err("#VALUE!");
  let at: number;
  if (search) {
    const re = wildcard(needle);
    if (re) {
      const loose = new RegExp(re.source.slice(1, -1), "i");
      const m = loose.exec(hay.slice(Math.floor(s) - 1));
      at = m ? m.index + Math.floor(s) - 1 : -1;
    } else at = hay.toLowerCase().indexOf(needle.toLowerCase(), Math.floor(s) - 1);
  } else at = hay.indexOf(needle, Math.floor(s) - 1);
  return at < 0 ? err("#VALUE!") : at + 1;
};
elem("FIND", finder(false), { min: 2, max: 3 });
elem("SEARCH", finder(true), { min: 2, max: 3 });
elem("REPT", (v, n) => {
  if (isError(v)) return v;
  const k = toNumber(n);
  if (isError(k)) return k;
  if (k < 0) return err("#VALUE!");
  const out = valueText(v).repeat(Math.floor(k));
  return out.length > 32767 ? err("#VALUE!") : out;
}, { min: 2, max: 2 });
elem("TEXT", (v, f) => {
  if (isError(v)) return v;
  if (isError(f)) return f;
  let value: Scalar = v;
  if (typeof v === "string") {
    const typed = readTyped(v).value;
    if (typeof typed === "number") value = typed;
  }
  return formatValue(value, valueText(f)).text;
}, { min: 2, max: 2 });
elem("VALUE", (v) => {
  if (isError(v)) return v;
  if (typeof v === "number") return v;
  const typed = readTyped(valueText(v).trim()).value;
  return typeof typed === "number" ? typed : err("#VALUE!");
}, { min: 1, max: 1 });
elem("NUMBERVALUE", (v, dec, group) => {
  if (isError(v)) return v;
  let t = valueText(v).replace(/\s/g, "");
  const d = dec === undefined || dec === null ? "." : valueText(dec)[0] ?? ".";
  const g = group === undefined || group === null ? "," : valueText(group)[0] ?? ",";
  t = t.split(g).join("").replace(d, ".");
  let pct = 0;
  while (t.endsWith("%")) {
    pct++;
    t = t.slice(0, -1);
  }
  const n = Number(t);
  return t === "" ? 0 : Number.isFinite(n) ? n / 100 ** pct : err("#VALUE!");
}, { min: 1, max: 3 });
elem("EXACT", (a, b) => (isError(a) ? a : isError(b) ? b : valueText(a) === valueText(b)), { min: 2, max: 2 });
numeric("CHAR", (n) => (n < 1 || n > 255 ? err("#VALUE!") : String.fromCharCode(Math.floor(n))), { min: 1, max: 1 });
numeric("UNICHAR", (n) => (n < 1 ? err("#VALUE!") : String.fromCodePoint(Math.floor(n))), { min: 1, max: 1 });
textual("CODE", (t) => (t ? t.charCodeAt(0) : err("#VALUE!")), { min: 1, max: 1 });
textual("UNICODE", (t) => (t ? t.codePointAt(0)! : err("#VALUE!")), { min: 1, max: 1 });
elem("T", (v) => (typeof v === "string" ? v : isError(v) ? v : ""), { min: 1, max: 1 });
numeric("DOLLAR", (n, d = 2) => formatValue(n, `$#,##0${d > 0 ? "." + "0".repeat(Math.floor(d)) : ""};($#,##0${d > 0 ? "." + "0".repeat(Math.floor(d)) : ""})`).text, { min: 1, max: 2 });
elem("FIXED", (v, d, noCommas) => {
  const n = toNumber(v);
  if (isError(n)) return n;
  const k = d === undefined || d === null ? 2 : toNumber(d);
  if (isError(k)) return k;
  const plain = noCommas === undefined || noCommas === null ? false : toBool(noCommas);
  if (isError(plain)) return plain;
  const places = Math.max(0, Math.floor(k));
  const rounded = roundTo(n, Math.floor(k), "near");
  return formatValue(rounded, `${plain ? "0" : "#,##0"}${places ? "." + "0".repeat(places) : ""}`).text;
}, { min: 1, max: 3 });
const textAround = (before: boolean) => (v: Scalar, sep: Scalar, nth: Scalar) => {
  for (const x of [v, sep, nth]) if (isError(x)) return x;
  const t = valueText(v);
  const s = valueText(sep);
  const k = nth === undefined || nth === null ? 1 : toNumber(nth);
  if (isError(k) || k === 0) return err("#VALUE!");
  let at = -1;
  if (k > 0) {
    for (let i = 0; i < k; i++) {
      at = t.indexOf(s, at + 1);
      if (at < 0) return err("#N/A");
    }
  } else {
    at = t.length + 1;
    for (let i = 0; i < -k; i++) {
      at = t.lastIndexOf(s, at - 1);
      if (at < 0) return err("#N/A");
    }
  }
  return before ? t.slice(0, at) : t.slice(at + s.length);
};
elem("TEXTBEFORE", textAround(true), { min: 2, max: 3 });
elem("TEXTAFTER", textAround(false), { min: 2, max: 3 });

// ---- Dates and times ----

const date = (n: number) => dateParts(n);
numeric("DATE", (y, m, d) => {
  y = Math.floor(y);
  if (y < 1900) y += 1900;
  const serial = (Date.UTC(y, Math.floor(m) - 1, Math.floor(d)) - Date.UTC(1899, 11, 30)) / 86400000;
  return serial < 0 ? err("#NUM!") : serial;
}, { min: 3, max: 3 });
numeric("TIME", (h, m, s) => {
  const t = (Math.floor(h) * 3600 + Math.floor(m) * 60 + Math.floor(s)) / 86400;
  return t < 0 ? err("#NUM!") : t - Math.floor(t);
}, { min: 3, max: 3 });
def("TODAY", () => Math.floor(nowSerial()));
def("NOW", () => nowSerial());
numeric("YEAR", (n) => (n < 0 ? err("#NUM!") : date(n).y), { min: 1, max: 1 });
numeric("MONTH", (n) => (n < 0 ? err("#NUM!") : date(n).m), { min: 1, max: 1 });
numeric("DAY", (n) => (n < 0 ? err("#NUM!") : date(n).d), { min: 1, max: 1 });
numeric("HOUR", (n) => (n < 0 ? err("#NUM!") : date(n).h), { min: 1, max: 1 });
numeric("MINUTE", (n) => (n < 0 ? err("#NUM!") : date(n).mi), { min: 1, max: 1 });
numeric("SECOND", (n) => (n < 0 ? err("#NUM!") : date(n).s), { min: 1, max: 1 });
numeric("WEEKDAY", (n, type = 1) => {
  const dow = date(n).dow; // 0 = Sunday
  if (type === 1 || type === 17) return dow + 1;
  if (type === 2 || type === 11) return ((dow + 6) % 7) + 1;
  if (type === 3) return (dow + 6) % 7;
  if (type >= 12 && type <= 16) return ((dow - (type - 10) + 7) % 7) + 1;
  return err("#NUM!");
}, { min: 1, max: 2 });
numeric("WEEKNUM", (n, type = 1) => {
  const p = date(n);
  const jan1 = dateSerial(p.y, 1, 1);
  const startDow = type === 2 || type === 11 ? 1 : 0;
  const offset = (date(jan1).dow - startDow + 7) % 7;
  return Math.floor((Math.floor(n) - jan1 + offset) / 7) + 1;
}, { min: 1, max: 2 });
numeric("ISOWEEKNUM", (n) => {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}, { min: 1, max: 1 });
numeric("EDATE", (n, months) => {
  const p = date(n);
  const target = new Date(Date.UTC(p.y, p.m - 1 + Math.trunc(months), 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return dateSerial(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(p.d, last));
}, { min: 2, max: 2 });
numeric("EOMONTH", (n, months) => {
  const p = date(n);
  return dateSerial(p.y, p.m + Math.trunc(months) + 1, 1) - 1;
}, { min: 2, max: 2 });
numeric("DAYS", (end, start) => Math.floor(end) - Math.floor(start), { min: 2, max: 2 });
numeric("DAYS360", (start, end, method = 0) => {
  const a = date(start);
  const b = date(end);
  let d1 = a.d;
  let d2 = b.d;
  if (method) {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  } else {
    if (d1 === 31 || (a.m === 2 && d1 >= 28 && date(start + 1).m === 3)) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
  }
  return (b.y - a.y) * 360 + (b.m - a.m) * 30 + (d2 - d1);
}, { min: 2, max: 3 });
elem("DATEDIF", (s, e, unit) => {
  const a = toNumber(s);
  const b = toNumber(e);
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (a > b) return err("#NUM!");
  const p = date(a);
  const q = date(b);
  const months = (q.y - p.y) * 12 + (q.m - p.m) - (q.d < p.d ? 1 : 0);
  switch (valueText(unit).toUpperCase()) {
    case "D":
      return Math.floor(b) - Math.floor(a);
    case "M":
      return months;
    case "Y":
      return Math.floor(months / 12);
    case "YM":
      return months % 12;
    case "MD": {
      const back = q.d >= p.d ? q.d - p.d : q.d + new Date(Date.UTC(q.y, q.m - 1, 0)).getUTCDate() - p.d;
      return back;
    }
    case "YD": {
      let start = dateSerial(q.y, p.m, p.d);
      if (start > b) start = dateSerial(q.y - 1, p.m, p.d);
      return Math.floor(b) - start;
    }
    default:
      return err("#NUM!");
  }
}, { min: 3, max: 3 });
elem("DATEVALUE", (v) => {
  if (isError(v)) return v;
  const typed = readTyped(valueText(v)).value;
  return typeof typed === "number" ? Math.floor(typed) : err("#VALUE!");
}, { min: 1, max: 1 });
elem("TIMEVALUE", (v) => {
  if (isError(v)) return v;
  const typed = readTyped(valueText(v)).value;
  return typeof typed === "number" ? typed - Math.floor(typed) : err("#VALUE!");
}, { min: 1, max: 1 });

function holidays(cx: Cx, n: Node | undefined): Set<number> {
  const out = new Set<number>();
  if (isBlankArg(n)) return out;
  for (const v of block(cx, n).values()) if (typeof v === "number") out.add(Math.floor(v));
  return out;
}
const isWorkday = (d: number, off: Set<number>) => {
  const dow = date(d).dow;
  return dow !== 0 && dow !== 6 && !off.has(d);
};
def(["NETWORKDAYS", "NETWORKDAYS.INTL"], (args, cx) => {
  const a = num(cx, args[0]);
  const b = num(cx, args[1]);
  if (isError(a)) return a;
  if (isError(b)) return b;
  const off = holidays(cx, args.length > 3 ? args[3] : args[2]);
  const [from, to, sign] = a <= b ? [Math.floor(a), Math.floor(b), 1] : [Math.floor(b), Math.floor(a), -1];
  let n = 0;
  for (let d = from; d <= to; d++) if (isWorkday(d, off)) n++;
  return n * sign;
});
def(["WORKDAY", "WORKDAY.INTL"], (args, cx) => {
  const a = num(cx, args[0]);
  const days = num(cx, args[1]);
  if (isError(a)) return a;
  if (isError(days)) return days;
  const off = holidays(cx, args.length > 3 ? args[3] : args[2]);
  let d = Math.floor(a);
  const step = days < 0 ? -1 : 1;
  for (let left = Math.abs(Math.trunc(days)); left > 0; ) {
    d += step;
    if (isWorkday(d, off)) left--;
  }
  return d;
});
numeric("YEARFRAC", (s, e, basis = 0) => {
  const [a, b] = s <= e ? [s, e] : [e, s];
  if (basis === 1) return (Math.floor(b) - Math.floor(a)) / 365.25;
  if (basis === 2) return (Math.floor(b) - Math.floor(a)) / 360;
  if (basis === 3) return (Math.floor(b) - Math.floor(a)) / 365;
  const p = date(a);
  const q = date(b);
  const d1 = Math.min(p.d, 30);
  const d2 = q.d === 31 && d1 >= 30 ? 30 : q.d;
  return ((q.y - p.y) * 360 + (q.m - p.m) * 30 + (d2 - d1)) / 360;
}, { min: 2, max: 3 });

// ---- Lookup and reference ----

def("VLOOKUP", (args, cx) => lookupTable(args, cx, true));
def("HLOOKUP", (args, cx) => lookupTable(args, cx, false));
function lookupTable(args: Node[], cx: Cx, vertical: boolean): Value {
  const lookup = one(cx, args[0]);
  if (isError(lookup)) return lookup;
  const table = block(cx, args[1]);
  const index = num(cx, args[2]);
  if (isError(index)) return index;
  const approx = bool(cx, args[3], true);
  if (isError(approx)) return approx;
  const k = Math.trunc(index) - 1;
  if (k < 0) return err("#VALUE!");
  if (k >= (vertical ? table.width : table.height)) return err("#REF!");
  const keys = vertical ? table.rows.map((row) => row[0]) : table.rows[0] ?? [];
  const at = position(keys, lookup, approx ? 1 : 0);
  if (at < 0) return err("#N/A");
  return (vertical ? table.at(at, k) : table.at(k, at)) ?? 0;
}
def("LOOKUP", (args, cx) => {
  const lookup = one(cx, args[0]);
  if (isError(lookup)) return lookup;
  const look = block(cx, args[1]);
  const vertical = look.height >= look.width;
  const keys = vertical ? look.rows.map((r) => r[0]) : look.rows[0];
  const at = position(keys, lookup, 1);
  if (at < 0) return err("#N/A");
  if (isBlankArg(args[2])) return vertical ? look.at(at, look.width - 1) : look.at(look.height - 1, at);
  const result = [...block(cx, args[2]).values()];
  return result[at] ?? err("#N/A");
});
def("MATCH", (args, cx) => {
  const lookup = one(cx, args[0]);
  if (isError(lookup)) return lookup;
  const list = block(cx, args[1]);
  if (list.height > 1 && list.width > 1) return err("#N/A");
  const type = num(cx, args[2], 1);
  if (isError(type)) return type;
  const at = position([...list.values()], lookup, Math.sign(type));
  return at < 0 ? err("#N/A") : at + 1;
});
def("XMATCH", (args, cx) => {
  const lookup = one(cx, args[0]);
  if (isError(lookup)) return lookup;
  const list = [...block(cx, args[1]).values()];
  const mode = num(cx, args[2], 0);
  if (isError(mode)) return mode;
  const search = num(cx, args[3], 1);
  if (isError(search)) return search;
  const at = xfind(list, lookup, mode, search);
  return at < 0 ? err("#N/A") : at + 1;
});
/** XLOOKUP and XMATCH's search: exact (0), next smaller (−1), next larger (1) or wildcards (2). */
function xfind(list: Scalar[], lookup: Scalar, mode: number, search: number): number {
  const order = list.map((_, i) => i);
  if (search < 0) order.reverse();
  const exact = matcher(lookup, mode === 2);
  for (const i of order) if (exact(list[i])) return i;
  if (mode === -1 || mode === 1) {
    let best = -1;
    for (const i of order) {
      const v = list[i];
      if (v === null || typeof v !== typeof lookup) continue;
      const cmp = compare(v, lookup);
      if (mode === -1 ? cmp < 0 : cmp > 0) {
        if (best < 0 || (mode === -1 ? compare(v, list[best]) > 0 : compare(v, list[best]) < 0)) best = i;
      }
    }
    return best;
  }
  return -1;
}
def("XLOOKUP", (args, cx) => {
  const lookup = one(cx, args[0]);
  if (isError(lookup)) return lookup;
  const look = block(cx, args[1]);
  const result = block(cx, args[2]);
  const mode = num(cx, args[4], 0);
  if (isError(mode)) return mode;
  const search = num(cx, args[5], 1);
  if (isError(search)) return search;
  const vertical = look.width === 1;
  const list = [...look.values()];
  const at = xfind(list, lookup, mode, search);
  if (at < 0) return isBlankArg(args[3]) ? err("#N/A") : cx.ev(args[3]);
  if (vertical) return result.width === 1 ? result.at(at, 0) : new Arr([result.rows[at] ?? []]);
  return result.height === 1 ? result.at(0, at) : new Arr(result.rows.map((row) => [row[at]]));
});
def("INDEX", (args, cx) => {
  const area = block(cx, args[0]);
  let r = num(cx, args[1], 0);
  if (isError(r)) return r;
  let c = num(cx, args[2], 0);
  if (isError(c)) return c;
  r = Math.trunc(r);
  c = Math.trunc(c);
  // A single row or column only needs one number.
  if (args.length === 2 && area.height === 1) {
    c = r;
    r = 1;
  }
  if (r < 0 || c < 0 || r > area.height || c > (area.width || 1)) return err("#REF!");
  if (r === 0 && c === 0) return area;
  if (r === 0) return new Arr(area.rows.map((row) => [row[c - 1]]));
  if (c === 0) return area.width === 1 ? area.at(r - 1, 0) : new Arr([area.rows[r - 1]]);
  return area.at(r - 1, c - 1);
});
def("ROW", (args, cx) => {
  if (isBlankArg(args[0])) return cx.r + 1;
  const a = args[0];
  return a.k === "ref" ? a.r1 + 1 : err("#VALUE!");
});
def("COLUMN", (args, cx) => {
  if (isBlankArg(args[0])) return cx.c + 1;
  const a = args[0];
  return a.k === "ref" ? a.c1 + 1 : err("#VALUE!");
});
def("ROWS", (args, cx) => {
  const a = args[0];
  if (a?.k === "ref") return a.r2 - a.r1 + 1;
  return block(cx, a).height;
});
def("COLUMNS", (args, cx) => {
  const a = args[0];
  if (a?.k === "ref") return a.c2 - a.c1 + 1;
  return block(cx, a).width;
});
def("OFFSET", (args, cx) => {
  const a = args[0];
  if (a?.k !== "ref") return err("#VALUE!");
  const dr = num(cx, args[1]);
  const dc = num(cx, args[2]);
  if (isError(dr)) return dr;
  if (isError(dc)) return dc;
  const h = num(cx, args[3], a.r2 - a.r1 + 1);
  const w = num(cx, args[4], a.c2 - a.c1 + 1);
  if (isError(h)) return h;
  if (isError(w)) return w;
  const r1 = a.r1 + Math.trunc(dr);
  const c1 = a.c1 + Math.trunc(dc);
  if (r1 < 0 || c1 < 0 || h < 1 || w < 1) return err("#REF!");
  const s = cx.engine.sheetIndex(a.sheet, cx.sheet);
  if (h === 1 && w === 1) return cx.engine.get(s, r1, c1);
  return cx.engine.range(s, r1, c1, r1 + Math.trunc(h) - 1, c1 + Math.trunc(w) - 1);
});
def("INDIRECT", (args, cx) => {
  const t = text(cx, args[0]);
  if (isError(t)) return t;
  const bang = t.lastIndexOf("!");
  const sheetName = bang >= 0 ? t.slice(0, bang).replace(/^'(.*)'$/, "$1").replace(/''/g, "'") : undefined;
  const range = parseRange(bang >= 0 ? t.slice(bang + 1) : t);
  if (!range) return err("#REF!");
  const s = cx.engine.sheetIndex(sheetName, cx.sheet);
  if (s < 0) return err("#REF!");
  if (range.r1 === range.r2 && range.c1 === range.c2) return cx.engine.get(s, range.r1, range.c1);
  return cx.engine.range(s, range.r1, range.c1, range.r2, range.c2);
});
def("ADDRESS", (args, cx) => {
  const r = num(cx, args[0]);
  const c = num(cx, args[1]);
  if (isError(r)) return r;
  if (isError(c)) return c;
  const abs = num(cx, args[2], 1);
  if (isError(abs)) return abs;
  if (r < 1 || c < 1) return err("#VALUE!");
  let col = "";
  for (let n = Math.trunc(c); n > 0; n = Math.floor((n - 1) / 26)) col = String.fromCharCode(65 + ((n - 1) % 26)) + col;
  const rowFixed = abs === 1 || abs === 2;
  const colFixed = abs === 1 || abs === 3;
  const sheet = isBlankArg(args[4]) ? "" : `${valueText(one(cx, args[4]))}!`;
  return `${sheet}${colFixed ? "$" : ""}${col}${rowFixed ? "$" : ""}${Math.trunc(r)}`;
});
def("TRANSPOSE", (args, cx) => {
  const a = block(cx, args[0]);
  return new Arr(Array.from({ length: a.width }, (_, c) => a.rows.map((row) => row[c])));
});

// ---- Money ----

/** Present value, future value, payment, periods: Excel's annuity formula, solved for one of them. */
numeric("PMT", (rate, nper, pv, fv = 0, type = 0) => {
  if (nper === 0) return err("#NUM!");
  if (rate === 0) return -(pv + fv) / nper;
  const f = (1 + rate) ** nper;
  return (-(pv * f + fv) * rate) / ((1 + rate * type) * (f - 1));
}, { min: 3, max: 5 });
numeric("FV", (rate, nper, pmt, pv = 0, type = 0) => {
  if (rate === 0) return -(pv + pmt * nper);
  const f = (1 + rate) ** nper;
  return -(pv * f + (pmt * (1 + rate * type) * (f - 1)) / rate);
}, { min: 3, max: 5 });
numeric("PV", (rate, nper, pmt, fv = 0, type = 0) => {
  if (rate === 0) return -(fv + pmt * nper);
  const f = (1 + rate) ** nper;
  return -(fv + (pmt * (1 + rate * type) * (f - 1)) / rate) / f;
}, { min: 3, max: 5 });
numeric("NPER", (rate, pmt, pv, fv = 0, type = 0) => {
  if (rate === 0) return pmt === 0 ? err("#NUM!") : -(pv + fv) / pmt;
  const a = pmt * (1 + rate * type);
  const x = (a - fv * rate) / (a + pv * rate);
  return x <= 0 ? err("#NUM!") : Math.log(x) / Math.log(1 + rate);
}, { min: 3, max: 5 });
numeric("IPMT", (rate, per, nper, pv, fv = 0, type = 0) => {
  if (per < 1 || per > nper) return err("#NUM!");
  const pmt = rate === 0 ? -(pv + fv) / nper : (-(pv * (1 + rate) ** nper + fv) * rate) / ((1 + rate * type) * ((1 + rate) ** nper - 1));
  if (type === 1 && per === 1) return 0;
  const balance = rate === 0 ? pv + pmt * (per - 1) : pv * (1 + rate) ** (per - 1) + (pmt * (1 + rate * type) * ((1 + rate) ** (per - 1) - 1)) / rate;
  return -balance * rate * (type === 1 ? 1 / (1 + rate) : 1);
}, { min: 4, max: 6 });
def("PPMT", (args, cx) => {
  const pmt = FUNCTIONS.PMT([args[0], args[2], args[3], ...(args[4] ? [args[4]] : []), ...(args[5] ? [args[5]] : [])], cx);
  const ipmt = FUNCTIONS.IPMT(args, cx);
  if (typeof pmt !== "number") return pmt;
  if (typeof ipmt !== "number") return ipmt;
  return pmt - ipmt;
});
def("RATE", (args, cx) => {
  const nper = num(cx, args[0]);
  const pmt = num(cx, args[1]);
  const pv = num(cx, args[2]);
  const fv = num(cx, args[3], 0);
  const type = num(cx, args[4], 0);
  let guess = num(cx, args[5], 0.1);
  for (const x of [nper, pmt, pv, fv, type, guess]) if (isError(x)) return x;
  const [n, p, v, f, t] = [nper, pmt, pv, fv, type] as number[];
  const fn = (r: number) => (r === 0 ? v + p * n + f : v * (1 + r) ** n + (p * (1 + r * t) * ((1 + r) ** n - 1)) / r + f);
  let r = guess as number;
  for (let i = 0; i < 100; i++) {
    const y = fn(r);
    const dy = (fn(r + 1e-7) - y) / 1e-7;
    if (dy === 0) break;
    const next = r - y / dy;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  guess = r;
  return Math.abs(fn(guess)) < 1e-6 ? guess : err("#NUM!");
});
def("NPV", (args, cx) => {
  const rate = num(cx, args[0]);
  if (isError(rate)) return rate;
  const ns = numbers(cx, args.slice(1));
  if (isError(ns)) return ns;
  return ns.reduce((total, v, i) => total + v / (1 + rate) ** (i + 1), 0);
});
def("IRR", (args, cx) => {
  const ns = numbers(cx, [args[0]]);
  if (isError(ns)) return ns;
  let r = 0.1;
  const g = num(cx, args[1], 0.1);
  if (!isError(g)) r = g;
  const f = (x: number) => ns.reduce((t, v, i) => t + v / (1 + x) ** i, 0);
  for (let i = 0; i < 100; i++) {
    const y = f(r);
    const dy = (f(r + 1e-7) - y) / 1e-7;
    if (dy === 0) break;
    const next = r - y / dy;
    if (Math.abs(next - r) < 1e-10) return next;
    r = next;
  }
  return err("#NUM!");
});
numeric("SLN", (cost, salvage, life) => (life === 0 ? err("#DIV/0!") : (cost - salvage) / life), { min: 3, max: 3 });
numeric("EFFECT", (rate, n) => (rate <= 0 || n < 1 ? err("#NUM!") : (1 + rate / Math.floor(n)) ** Math.floor(n) - 1), { min: 2, max: 2 });
numeric("NOMINAL", (rate, n) => (rate <= 0 || n < 1 ? err("#NUM!") : Math.floor(n) * ((1 + rate) ** (1 / Math.floor(n)) - 1)), { min: 2, max: 2 });

// ---- Arrays (the first value shows in the cell) ----

def("SEQUENCE", (args, cx) => {
  const rows = num(cx, args[0]);
  const cols = num(cx, args[1], 1);
  const start = num(cx, args[2], 1);
  const step = num(cx, args[3], 1);
  for (const x of [rows, cols, start, step]) if (isError(x)) return x;
  const R = Math.trunc(rows as number);
  const C = Math.trunc(cols as number);
  if (R < 1 || C < 1) return err("#CALC!");
  return new Arr(Array.from({ length: R }, (_, i) => Array.from({ length: C }, (_, j) => (start as number) + (i * C + j) * (step as number))));
});
def("UNIQUE", (args, cx) => {
  const a = block(cx, args[0]);
  const seen = new Set<string>();
  const rows = a.rows.filter((row) => {
    const key = row.map((v) => valueText(v).toLowerCase()).join("\u0000");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return new Arr(rows);
});
def("SORT", (args, cx) => {
  const a = block(cx, args[0]);
  const by = num(cx, args[1], 1);
  const order = num(cx, args[2], 1);
  if (isError(by)) return by;
  if (isError(order)) return order;
  const k = Math.trunc(by) - 1;
  return new Arr([...a.rows].sort((x, y) => compare(x[k], y[k]) * (order < 0 ? -1 : 1)));
});
def("FILTER", (args, cx) => {
  const a = block(cx, args[0]);
  const keep = block(cx, args[1]);
  const rows = a.rows.filter((_, i) => {
    const b = toBool(keep.at(i, 0));
    return !isError(b) && b;
  });
  if (!rows.length) return isBlankArg(args[2]) ? err("#CALC!") : cx.ev(args[2]);
  return new Arr(rows);
});
