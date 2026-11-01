// Numbers, dates and times as Excel shows them, using Excel's number-format codes ("#,##0.00",
// "0%", "m/d/yyyy", "$#,##0.00;[Red]($#,##0.00)" …), and reading what people type into cells.

import { ERROR_CODES, type ErrorCode } from "./formula/parser";

/** A value in a cell: a number, text, TRUE/FALSE, an error like #DIV/0!, or nothing. */
export type Scalar = number | string | boolean | SheetError | null;

export class SheetError {
  constructor(public code: ErrorCode) {}
  toString() {
    return this.code;
  }
}

export const isError = (v: unknown): v is SheetError => v instanceof SheetError;

// ---- Dates ----
// Excel counts days from 1899-12-30 (so 1 is 1900-01-01, give or take Excel's 1900 leap year),
// with the time of day as the fraction.

const DAY_MS = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);

export function dateSerial(y: number, m: number, d: number): number {
  return (Date.UTC(y, m - 1, d) - EPOCH) / DAY_MS;
}

export interface DateParts {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  ms: number;
  /** 0 = Sunday. */
  dow: number;
}

export function dateParts(serial: number): DateParts {
  // Rounded to the millisecond so 0.1 + 0.2 kinds of error don't show as 59.999 seconds.
  const ms = Math.round(serial * DAY_MS);
  const date = new Date(EPOCH + ms);
  return {
    y: date.getUTCFullYear(),
    m: date.getUTCMonth() + 1,
    d: date.getUTCDate(),
    h: date.getUTCHours(),
    mi: date.getUTCMinutes(),
    s: date.getUTCSeconds(),
    ms: date.getUTCMilliseconds(),
    dow: date.getUTCDay(),
  };
}

/** Now, as an Excel date in this computer's time zone. */
export function nowSerial(): number {
  const d = new Date();
  return dateSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ---- Showing values ----

/** Excel's General format: up to 11 characters, switching to 1.2E+11 for very big or small numbers. */
export function generalNumber(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e11 || abs < 1e-9) {
    const [m, e] = n.toExponential(5).split("e");
    const mantissa = m.replace(/\.?0+$/, "");
    const exp = Number(e);
    return `${mantissa}E${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  const digits = Math.max(0, 10 - Math.floor(Math.log10(abs)));
  const text = n.toFixed(Math.min(digits, 20));
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/** A value as text, the way formulas see it (=A1&"" and so on). */
export function valueText(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "number") return generalNumber(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (isError(v)) return v.code;
  return v;
}

export interface Shown {
  text: string;
  /** From a [Red]-style colour in the format. */
  color?: string;
  /** Numbers right-align by default, text left, TRUE/FALSE and errors in the middle. */
  align: "left" | "right" | "center";
  /** The number formats ask for "fill with this character" (*), e.g. accounting's spacing. */
  isNumber: boolean;
}

const COLORS: Record<string, string> = {
  black: "#000000",
  blue: "#0000ff",
  cyan: "#00ffff",
  green: "#008000",
  magenta: "#ff00ff",
  red: "#ff0000",
  white: "#ffffff",
  yellow: "#ffff00",
};

/** Splits a format into its sections (positive;negative;zero;text), minding quotes. */
function sections(format: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < format.length; i++) {
    const ch = format[i];
    if (ch === '"') quoted = !quoted;
    if (ch === "\\" && !quoted) {
      cur += ch + (format[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === ";" && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const formatCache = new Map<string, string[]>();

function sectionsOf(format: string) {
  let hit = formatCache.get(format);
  if (!hit) {
    hit = sections(format);
    formatCache.set(format, hit);
  }
  return hit;
}

/** Takes out [Red], [$-409], [>100] and the like; keeps [h] [mm] [ss] (elapsed time). */
function stripBrackets(section: string): { body: string; color?: string; cond?: (n: number) => boolean } {
  let color: string | undefined;
  let cond: ((n: number) => boolean) | undefined;
  const body = section.replace(/\[([^\]]*)\]/g, (all, inner: string) => {
    const lower = inner.toLowerCase();
    if (/^(h+|m+|s+)$/.test(lower)) return all;
    if (COLORS[lower]) {
      color = COLORS[lower];
      return "";
    }
    const c = /^color\s*(\d+)$/.exec(lower);
    if (c) return "";
    const m = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(inner);
    if (m) {
      const x = Number(m[2]);
      const op = m[1];
      cond = (n) => (op === "<" ? n < x : op === ">" ? n > x : op === "<=" ? n <= x : op === ">=" ? n >= x : op === "=" ? n === x : n !== x);
      return "";
    }
    // [$€-x-euro], [$-409]: a currency symbol (before the dash), or just a language.
    const cur = /^\$([^-]*)/.exec(inner);
    if (cur) return cur[1] ? `"${cur[1]}"` : "";
    return "";
  });
  return { body, color, cond };
}

const isDateFormat = (body: string) => {
  const bare = body.replace(/"[^"]*"/g, "").replace(/\\./g, "");
  return /[dmyhs]/i.test(bare.replace(/General/gi, "")) && !/[0#?]/.test(bare.replace(/[hms]\.?0+|\.0+/gi, ""));
};

/** A number or text shown with an Excel format code. */
export function formatValue(v: Scalar, format = "General"): Shown {
  if (v === null) return { text: "", align: "left", isNumber: false };
  if (isError(v)) return { text: v.code, align: "center", isNumber: false };
  if (typeof v === "boolean") return { text: v ? "TRUE" : "FALSE", align: "center", isNumber: false };
  const parts = sectionsOf(format || "General");
  if (typeof v === "string") {
    // Text uses the fourth section, or any section with "@" in it; otherwise it shows as typed.
    const textSection = parts[3] ?? parts.find((p) => p.includes("@"));
    if (!textSection) return { text: v, align: "left", isNumber: false };
    const { body, color } = stripBrackets(textSection);
    return { text: literalText(body, v), color, align: "left", isNumber: false };
  }
  let section = parts[0];
  let n = v;
  let signed = true;
  const p0 = stripBrackets(parts[0]);
  if (parts.length > 1 && (p0.cond || parts.some((p) => /\[(<|>|=)/.test(p)))) {
    // Formats with conditions, e.g. [<=9999999]###-####;(###) ###-####.
    const p1 = stripBrackets(parts[1]);
    if (p0.cond ? p0.cond(v) : v >= 0) section = parts[0];
    else if (p1.cond ? p1.cond(v) : true) section = parts[1];
    else section = parts[2] ?? parts[1];
  } else if (parts.length >= 3 && v === 0) section = parts[2];
  else if (parts.length >= 2 && v < 0) {
    section = parts[1];
    n = -v;
    signed = false;
  }
  const { body, color } = stripBrackets(section);
  if (/^\s*General\s*$/i.test(body) || !body.trim()) {
    return { text: (signed ? "" : n === 0 ? "" : "-") + generalNumber(n), color, align: "right", isNumber: true };
  }
  if (isDateFormat(body)) return { text: formatDate(n, body), color, align: "right", isNumber: true };
  return { text: formatNumber(n, body, signed), color, align: "right", isNumber: true };
}

/** A format's literal bits (quotes, backslashes, _x spacing, *x fill) with "@" as the text. */
function literalText(body: string, text: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') {
      const end = body.indexOf('"', i + 1);
      out += body.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? body.length : end;
    } else if (ch === "\\") out += body[++i] ?? "";
    else if (ch === "_") {
      out += " ";
      i++;
    } else if (ch === "*") i++;
    else if (ch === "@") out += text;
    else out += ch;
  }
  return out;
}

type NumTok = { t: "lit"; s: string } | { t: "dig"; ch: "0" | "#" | "?" } | { t: "dot" } | { t: "comma" } | { t: "pct" } | { t: "exp"; sign: string } | { t: "slash" } | { t: "text" };

function numberTokens(body: string): NumTok[] {
  const out: NumTok[] = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') {
      const end = body.indexOf('"', i + 1);
      out.push({ t: "lit", s: body.slice(i + 1, end < 0 ? undefined : end) });
      i = end < 0 ? body.length : end;
    } else if (ch === "\\") out.push({ t: "lit", s: body[++i] ?? "" });
    else if (ch === "_") {
      out.push({ t: "lit", s: " " });
      i++;
    } else if (ch === "*") i++;
    else if (ch === "0" || ch === "#" || ch === "?") out.push({ t: "dig", ch });
    else if (ch === ".") out.push({ t: "dot" });
    else if (ch === ",") out.push({ t: "comma" });
    else if (ch === "%") out.push({ t: "pct" });
    else if ((ch === "E" || ch === "e") && (body[i + 1] === "+" || body[i + 1] === "-")) {
      out.push({ t: "exp", sign: body[i + 1] });
      i++;
    } else if (ch === "/") out.push({ t: "slash" });
    else if (ch === "@") out.push({ t: "text" });
    else out.push({ t: "lit", s: ch });
  }
  return out;
}

function formatNumber(value: number, body: string, signed: boolean): string {
  const toks = numberTokens(body);
  if (toks.some((t) => t.t === "slash")) return formatFraction(value, toks, signed);
  let n = value;
  for (const t of toks) if (t.t === "pct") n *= 100;
  const expAt = toks.findIndex((t) => t.t === "exp");
  const main = expAt < 0 ? toks : toks.slice(0, expAt);
  const expToks = expAt < 0 ? [] : toks.slice(expAt + 1);
  const dotAt = main.findIndex((t) => t.t === "dot");
  const intToks = dotAt < 0 ? main : main.slice(0, dotAt);
  const fracToks = dotAt < 0 ? [] : main.slice(dotAt + 1);
  // Commas straight after the last digit scale by 1,000 each; between digits they group thousands.
  const lastDigit = intToks.map((t) => t.t).lastIndexOf("dig");
  let grouping = false;
  intToks.forEach((t, i) => {
    if (t.t !== "comma") return;
    if (i > lastDigit) n /= 1000;
    else if (intToks.slice(0, i).some((x) => x.t === "dig")) grouping = true;
  });
  const decimals = fracToks.filter((t) => t.t === "dig").length;
  let exponent = 0;
  if (expAt >= 0 && n !== 0) {
    const intDigits = Math.max(1, intToks.filter((t) => t.t === "dig").length);
    exponent = Math.floor(Math.log10(Math.abs(n))) - (intDigits - 1);
    n /= 10 ** exponent;
    if (Number(Math.abs(n).toFixed(decimals)) >= 10 ** intDigits) {
      n /= 10;
      exponent++;
    }
  }
  const negative = n < 0 && signed;
  const fixed = Math.abs(n).toFixed(decimals);
  const [whole, fracStr = ""] = fixed.split(".");
  let intStr = whole;
  if (negative && Number(fixed) === 0) intStr = "0";
  const intOut = placeInteger(intStr === "0" ? "" : intStr, intToks, grouping);
  const fracOut = placeFraction(fracStr, fracToks);
  let out = intOut + (dotAt >= 0 ? "." : "") + fracOut;
  if (expAt >= 0) {
    const expDigits = expToks.filter((t) => t.t === "dig").length || 1;
    const sign = exponent < 0 ? "-" : (toks[expAt] as { sign: string }).sign === "+" ? "+" : "";
    out += "E" + sign + String(Math.abs(exponent)).padStart(expDigits, "0") + expToks.filter((t) => t.t === "lit").map((t) => (t as { s: string }).s).join("");
  }
  const showMinus = negative && Number(fixed) !== 0;
  return (showMinus ? "-" : "") + out;
}

/** Puts the whole-number digits into the format's 0 # ? places (right to left), with literals kept in place. */
function placeInteger(digits: string, toks: NumTok[], grouping: boolean): string {
  const places = toks.map((t, i) => (t.t === "dig" ? i : -1)).filter((i) => i >= 0);
  const out: string[] = toks.map((t) => (t.t === "lit" ? t.s : t.t === "pct" ? "%" : ""));
  let d = digits.length - 1;
  let fromRight = 0;
  const groupAfter = (pos: number) => (grouping && pos > 0 && pos % 3 === 0 ? "," : "");
  for (let p = places.length - 1; p >= 0; p--) {
    const at = places[p];
    const ch = (toks[at] as { ch: string }).ch;
    let piece = "";
    if (p === 0 && d >= 0) {
      // The leftmost place takes every digit that's left.
      while (d >= 0) {
        piece = digits[d--] + groupAfter(fromRight) + piece;
        fromRight++;
      }
    } else if (d >= 0) {
      piece = digits[d--] + groupAfter(fromRight);
      fromRight++;
    } else if (ch === "0") {
      piece = "0" + groupAfter(fromRight);
      fromRight++;
    } else if (ch === "?") piece = " ";
    out[at] = piece;
  }
  return out.join("");
}

function placeFraction(digits: string, toks: NumTok[]): string {
  const places = toks.map((t, i) => (t.t === "dig" ? i : -1)).filter((i) => i >= 0);
  const out: string[] = toks.map((t) => (t.t === "lit" ? t.s : t.t === "pct" ? "%" : ""));
  // Trailing # places drop trailing zeros; ? places become spaces.
  let keep = digits.length;
  for (let p = places.length - 1; p >= 0; p--) {
    const ch = (toks[places[p]] as { ch: string }).ch;
    if (ch !== "0" && digits[p] === "0" && keep === p + 1) keep = p;
    else break;
  }
  places.forEach((at, p) => {
    const ch = (toks[at] as { ch: string }).ch;
    out[at] = p < keep ? digits[p] : ch === "?" ? " " : "";
  });
  return out.join("");
}

function formatFraction(value: number, toks: NumTok[], signed: boolean): string {
  const slash = toks.findIndex((t) => t.t === "slash");
  const denomToks = toks.slice(slash + 1).filter((t) => t.t === "dig");
  const fixedDenom = (() => {
    const after = toks.slice(slash + 1).map((t) => (t.t === "lit" ? t.s : t.t === "dig" ? t.ch : "")).join("");
    const m = /^\s*(\d+)/.exec(after);
    return m ? Number(m[1]) : 0;
  })();
  const before = toks.slice(0, slash);
  // A whole-number part if there's a gap ("# ?/?") before the numerator.
  const gap = before.findIndex((t, i) => t.t === "lit" && t.s.trim() === "" && before.slice(0, i).some((x) => x.t === "dig"));
  const abs = Math.abs(value);
  const whole = gap >= 0 ? Math.floor(abs) : 0;
  const rest = abs - whole;
  const maxDen = fixedDenom || 10 ** Math.max(1, denomToks.length) - 1;
  let bestN = 0;
  let bestD = 1;
  if (fixedDenom) {
    bestD = fixedDenom;
    bestN = Math.round(rest * fixedDenom);
  } else {
    let err = Infinity;
    for (let d = 1; d <= maxDen; d++) {
      const nn = Math.round(rest * d);
      const e = Math.abs(rest - nn / d);
      if (e < err - 1e-12) {
        err = e;
        bestN = nn;
        bestD = d;
      }
    }
  }
  const sign = value < 0 && signed ? "-" : "";
  if (gap >= 0) {
    if (bestN === 0) return `${sign}${whole}`;
    return `${sign}${whole ? `${whole} ` : ""}${bestN}/${bestD}`;
  }
  return `${sign}${bestN}/${bestD}`;
}

function formatDate(serial: number, body: string): string {
  const p = dateParts(serial);
  const lower = body;
  const hasAmPm = /AM\/PM|A\/P/i.test(lower);
  let out = "";
  // Which "m"s mean minutes: straight after an hour, or just before seconds.
  const tokens: string[] = [];
  for (let i = 0; i < lower.length; ) {
    const rest = lower.slice(i);
    const m = /^(\[h+\]|\[m+\]|\[s+\]|y+|m+|d+|h+|s+(\.0+)?|AM\/PM|A\/P|"[^"]*"|\\.|.)/i.exec(rest)!;
    tokens.push(m[0]);
    i += m[0].length;
  }
  const kinds = tokens.map((t) => t[0]?.toLowerCase());
  tokens.forEach((t, i) => {
    const k = kinds[i];
    if (k === "m" && !t.startsWith("[")) {
      const prev = kinds.slice(0, i).reverse().find((x) => /[ymdhs]/.test(x ?? ""));
      const next = kinds.slice(i + 1).find((x) => /[ymdhs]/.test(x ?? ""));
      if (prev === "h" || next === "s") tokens[i] = t.length > 2 ? t : `<min${t.length}>`;
    }
  });
  let hours12 = p.h % 12;
  if (hours12 === 0) hours12 = 12;
  const pad = (x: number, w = 2) => String(x).padStart(w, "0");
  const totalSeconds = Math.round(serial * 86400);
  for (const t of tokens) {
    const low = t.toLowerCase();
    if (t.startsWith("<min")) out += t === "<min1>" ? String(p.mi) : pad(p.mi);
    else if (low.startsWith("[h")) out += String(Math.floor(totalSeconds / 3600));
    else if (low.startsWith("[m")) out += String(Math.floor(totalSeconds / 60));
    else if (low.startsWith("[s")) out += String(totalSeconds);
    else if (low[0] === "y") out += low.length <= 2 ? pad(p.y % 100) : String(p.y);
    else if (low[0] === "m") out += low.length === 1 ? String(p.m) : low.length === 2 ? pad(p.m) : low.length === 3 ? MONTHS[p.m - 1].slice(0, 3) : low.length === 5 ? MONTHS[p.m - 1][0] : MONTHS[p.m - 1];
    else if (low[0] === "d") out += low.length === 1 ? String(p.d) : low.length === 2 ? pad(p.d) : low.length === 3 ? DAYS[p.dow].slice(0, 3) : DAYS[p.dow];
    else if (low[0] === "h") out += low.length === 1 ? String(hasAmPm ? hours12 : p.h) : pad(hasAmPm ? hours12 : p.h);
    else if (low[0] === "s") {
      const [, frac] = low.split(".");
      out += pad(p.s);
      if (frac) out += "." + pad(Math.floor(p.ms / 10 ** (3 - Math.min(3, frac.length))), frac.length);
    } else if (low === "am/pm") out += p.h < 12 ? "AM" : "PM";
    else if (low === "a/p") out += p.h < 12 ? "A" : "P";
    else if (t.startsWith('"')) out += t.slice(1, -1);
    else if (t.startsWith("\\")) out += t.slice(1);
    else if (t === "_") out += " ";
    else if (t !== "*") out += t;
  }
  return out;
}

// ---- Reading what's typed ----

export interface Typed {
  /** What's kept in the cell: a number as plain digits, or text exactly as typed. */
  stored: string;
  value: Scalar;
  /** A format to give the cell if it has none yet, e.g. "0%" after typing 12%. */
  format?: string;
}

const NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d*)(?:\.\d*)?(?:[eE][+-]?\d+)?$/;
const MONTH_NAMES = MONTHS.map((m) => m.toLowerCase());

const monthOf = (word: string) => {
  const w = word.toLowerCase();
  if (w.length < 3) return -1;
  return MONTH_NAMES.findIndex((m) => m.startsWith(w));
};

/** "14:30", "2:30 PM", "9:05:10" → a fraction of a day. */
function parseTime(text: string): { value: number; format: string } | null {
  const m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?\s*(am|pm|a|p)?$/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2]);
  const s = m[3] ? Number(m[3]) : 0;
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    const pm = m[4][0].toLowerCase() === "p";
    h = (h % 12) + (pm ? 12 : 0);
  }
  if (h > 23 || mi > 59 || s >= 60) return null;
  return { value: (h * 3600 + mi * 60 + s) / 86400, format: m[4] ? (m[3] ? "h:mm:ss AM/PM" : "h:mm AM/PM") : m[3] ? "h:mm:ss" : "h:mm" };
}

/** Dates as people type them: 3/14/2026, 2026-03-14, 14-Mar-2026, March 14, 2026, Mar 14. */
function parseDate(text: string): { value: number; format: string } | null {
  const valid = (y: number, mo: number, d: number) => mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const year = (y: string) => (y.length <= 2 ? (Number(y) < 30 ? 2000 : 1900) + Number(y) : Number(y));
  let m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/.exec(text);
  if (m) {
    const y = m[3] ? year(m[3]) : new Date().getFullYear();
    const mo = Number(m[1]);
    const d = Number(m[2]);
    if (valid(y, mo, d)) return { value: dateSerial(y, mo, d), format: m[3] ? "m/d/yyyy" : "d-mmm" };
  }
  m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text);
  if (m && valid(Number(m[1]), Number(m[2]), Number(m[3]))) return { value: dateSerial(Number(m[1]), Number(m[2]), Number(m[3])), format: "m/d/yyyy" };
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,9})(?:[\s-,]+(\d{2,4}))?$/.exec(text);
  if (m && monthOf(m[2]) >= 0) {
    const y = m[3] ? year(m[3]) : new Date().getFullYear();
    const mo = monthOf(m[2]) + 1;
    if (valid(y, mo, Number(m[1]))) return { value: dateSerial(y, mo, Number(m[1])), format: m[3] ? "d-mmm-yy" : "d-mmm" };
  }
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{2,4}))?$/.exec(text);
  if (m && monthOf(m[1]) >= 0) {
    const y = m[3] ? year(m[3]) : new Date().getFullYear();
    const mo = monthOf(m[1]) + 1;
    if (valid(y, mo, Number(m[2]))) return { value: dateSerial(y, mo, Number(m[2])), format: m[3] ? "d-mmm-yy" : "d-mmm" };
  }
  m = /^([A-Za-z]{3,9})[\s-](\d{4})$/.exec(text);
  if (m && monthOf(m[1]) >= 0) return { value: dateSerial(Number(m[2]), monthOf(m[1]) + 1, 1), format: "mmm-yy" };
  return null;
}

/**
 * What a typed entry means, as in Excel: numbers (1,234.5, $12, 15%, (40) for −40, 1e6), dates,
 * times, TRUE/FALSE, errors and text. A leading apostrophe keeps it as text.
 */
export function readTyped(raw: string): Typed {
  if (raw === "") return { stored: "", value: null };
  if (raw.startsWith("'")) return { stored: raw, value: raw.slice(1) };
  const text = raw.trim();
  const upper = text.toUpperCase();
  if (upper === "TRUE" || upper === "FALSE") return { stored: upper, value: upper === "TRUE" };
  const err = ERROR_CODES.find((e) => e === upper);
  if (err) return { stored: err, value: new SheetError(err) };
  let t = text;
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1).trim();
  }
  let format: string | undefined;
  if (/^-?\$/.test(t)) {
    const minus = t.startsWith("-");
    t = (minus ? "-" : "") + t.replace(/^-?\$\s*/, "");
    format = "currency";
  } else if (/^-?[\d.,]+\s*\$$/.test(t)) {
    t = t.replace(/\s*\$$/, "");
    format = "currency";
  }
  let percent = false;
  if (t.endsWith("%")) {
    percent = true;
    t = t.slice(0, -1).trim();
  }
  if (t && NUMBER.test(t) && /\d/.test(t)) {
    let n = Number(t.replace(/,/g, ""));
    if (Number.isFinite(n)) {
      if (negative) n = -n;
      if (percent) n /= 100;
      const decimals = (t.split(".")[1] ?? "").replace(/e.*/i, "").length;
      if (percent) format = decimals ? `0.${"0".repeat(decimals)}%` : "0%";
      else if (format === "currency") format = decimals ? "$#,##0.00_);($#,##0.00)" : "$#,##0_);($#,##0)";
      else if (/,/.test(t)) format = decimals ? `#,##0.${"0".repeat(decimals)}` : "#,##0";
      else if (/e/i.test(t)) format = "0.00E+00";
      return { stored: canonical(n), value: n, format };
    }
  }
  if (!negative && !format && !percent) {
    const time = parseTime(text);
    if (time) return { stored: canonical(time.value), value: time.value, format: time.format };
    const [datePart, ...timeParts] = text.split(/\s+(?=\d{1,2}:)/);
    const date = parseDate(datePart);
    if (date) {
      const tm = timeParts.length ? parseTime(timeParts.join(" ")) : null;
      if (!timeParts.length || tm) {
        const value = date.value + (tm?.value ?? 0);
        return { stored: canonical(value), value, format: tm ? "m/d/yyyy h:mm" : date.format };
      }
    }
  }
  return { stored: raw, value: raw };
}

/** A number as text that reads back to exactly the same number. */
export const canonical = (n: number) => String(n);

/** What's stored in a cell (not a formula) → its value. Faster than readTyped: it's already tidy. */
export function storedValue(stored: string): Scalar {
  if (stored === "") return null;
  const first = stored.charCodeAt(0);
  if (first === 39) return stored.slice(1); // '
  if ((first >= 48 && first <= 57) || first === 45 || first === 46) {
    const n = Number(stored);
    if (Number.isFinite(n) && stored.trim() !== "") return n;
  }
  if (stored === "TRUE") return true;
  if (stored === "FALSE") return false;
  if (first === 35) {
    const err = ERROR_CODES.find((e) => e === stored);
    if (err) return new SheetError(err);
  }
  return stored;
}

/** Text that would read back as something else (a number, a date…) is kept with an apostrophe. */
export function storeText(text: string): string {
  if (text === "" || text.startsWith("=") || text.startsWith("'")) return text === "" ? "" : `'${text}`;
  const typed = readTyped(text);
  return typeof typed.value === "string" && typed.stored === text ? text : `'${text}`;
}

// ---- The Number group's formats ----

export const FORMATS = {
  general: "General",
  number: "0.00",
  currency: "$#,##0.00",
  accounting: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  shortDate: "m/d/yyyy",
  longDate: "dddd, mmmm d, yyyy",
  time: "h:mm:ss AM/PM",
  percentage: "0.00%",
  fraction: "# ?/?",
  scientific: "0.00E+00",
  text: "@",
  comma: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
} as const;

/** Adds or takes away a decimal place in a format, like Excel's Increase/Decrease Decimal. */
export function changeDecimals(format: string, value: Scalar, more: boolean): string {
  let f = format || "General";
  if (/^General$/i.test(f)) {
    // From General, start with as many decimals as the number shows.
    const shown = typeof value === "number" ? generalNumber(value) : "0";
    const decimals = shown.includes(".") && !/E/.test(shown) ? shown.split(".")[1].length : 0;
    f = decimals ? `0.${"0".repeat(decimals)}` : "0";
  }
  return sectionsOf(f)
    .map((section) => {
      if (/@/.test(section) && !/[0#]/.test(section)) return section;
      // The last run of digit places (outside quotes) is where decimals live.
      const re = /(\.?)([0#?]+)(?=[^0#?"]*(?:"[^"]*"[^0#?"]*)*$)/;
      const m = re.exec(section);
      if (!m) return section;
      const [whole, dot, digits] = m;
      let next: string;
      if (more) next = dot ? `.${digits}0` : `${digits}.0`;
      else if (!dot) return section;
      else next = digits.length > 1 ? `.${digits.slice(0, -1)}` : "";
      return section.slice(0, m.index) + next + section.slice(m.index + whole.length);
    })
    .join(";");
}
