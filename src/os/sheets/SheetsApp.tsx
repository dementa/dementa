"use client";

// Dementa Sheets: an Excel-style spreadsheet. The workbook lives in memory (and as a draft on
// this computer); it's saved to Dementa Cloud as .xlsx or .csv.

import { Check, ChevronDown, ChevronUp, Loader2, Plus, Redo2, Save, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { cloud, CloudError, parentPath } from "../cloud";
import { ContextMenu, menuAt, type OpenMenu } from "../ContextMenu";
import { cellName, MAX_COLS, MAX_ROWS, normalize, parseRange, rangeName, rangeOf, rangeSize, sheetPrefix, type Pos, type Range } from "./address";
import { SheetsBackstage, SheetsFileDialog } from "./Backstage";
import {
  ConfirmDialog,
  FindReplace,
  FormatCellsDialog,
  GoToDialog,
  InsertDeleteDialog,
  LinkDialog,
  Modal,
  PasteSpecialDialog,
  SizeDialog,
  SortDialog,
  TextDialog,
  type FindOptions,
} from "./dialogs";
import { fitRows, fitWidth } from "./fit";
import { CATALOG, CATEGORIES, functionInfo, suggest, type Category } from "./formula/catalog";
import { Engine, FormulaError, FUNCTIONS, parseCached, tokenize } from "./formula";
import { cycleReference } from "./formula/refs";
import { dateParts, formatValue, nowSerial, storedValue, valueText } from "./format";
import { ACCENT, Grid, lastRange, selAt, type Sel } from "./Grid";
import { cellMenu, headerMenu, tabMenu, type MenuHandlers } from "./menus";
import {
  cellKey,
  DEFAULT_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  expandForMerges,
  forEachCell,
  isWholeCols,
  isWholeRows,
  mergeAt,
  newWorkbook,
  styleAt,
  tidyWorkbook,
  usedExtent,
  type CellStyle,
  type SheetData,
  type Workbook,
} from "./model";
import {
  addSheet,
  applyBorders,
  applyStyle,
  clearCells,
  copyClip,
  copySheet,
  currentRegion,
  deleteSheet,
  fillSeries,
  insertLines,
  mergeCells,
  moveSheet,
  pasteClip,
  pasteText,
  renameSheet,
  setHidden,
  setInput,
  setInputAll,
  setLineSize,
  sheetNameProblem,
  shiftCells,
  sortRange,
  tidyFormula,
  unmergeCells,
  withSheet,
  type Clip,
  type PasteHow,
  type SortKey,
  type StyleChange,
} from "./ops";
import { SheetsRibbon, type Actions } from "./Ribbon";
import type { TableStyle } from "./styles";
import { fromCsv, fromXlsx, parseDelimited, toCsv, toXlsx, XLSX_TYPE } from "./xlsx";

/** Ask Sheets to open a workbook. Change `nonce` to ask again. */
export interface SheetsRequest {
  path: string;
  nonce: number;
}

const DRAFT_KEY = "dementa-os:sheets-draft";
const UNTITLED = "Book1";
const ZOOMS = [10, 25, 50, 75, 100, 125, 150, 200, 300, 400];
const REF_COLOURS = ["#2f6fdf", "#d9342b", "#7b3fbf", "#2f9e44", "#c96a00", "#b8268c", "#0e8b8b"];

interface Draft {
  book: Workbook;
  path: string | null;
  title: string;
  dirty: boolean;
}

function loadDraft(): Draft | null {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null");
    return saved?.book ? { ...saved, book: tidyWorkbook(saved.book) } : null;
  } catch {
    return null;
  }
}

/** Typing in a cell: "enter" (typing straight in: arrow keys move on) or "edit" (F2: arrow keys move the caret). */
interface Edit {
  pos: Pos;
  sheet: number;
  text: string;
  mode: "enter" | "edit";
  /** The reference put in by clicking or arrowing, which the next click or arrow replaces. */
  point: { start: number; end: number; anchor: Pos; focus: Pos } | null;
  where: "cell" | "bar";
}

type Dialog =
  | { kind: "format"; tab?: "number" | "alignment" | "font" | "border" | "fill" }
  | { kind: "size"; axis: "row" | "col"; standard?: boolean }
  | { kind: "insert" | "delete" }
  | { kind: "pasteSpecial" }
  | { kind: "find"; mode: "find" | "replace" }
  | { kind: "goto"; error?: string }
  | { kind: "sort"; range: Range; header: boolean }
  | { kind: "note"; pos: Pos }
  | { kind: "link"; pos: Pos }
  | { kind: "rename"; sheet: number; error?: string }
  | { kind: "deleteSheet"; sheet: number }
  | { kind: "function" }
  | { kind: "message"; title: string; text: string };

const titleOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.(xlsx|xlsm|csv|tsv|txt)$/i, "");

function errorText(err: unknown) {
  if (err instanceof CloudError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong. Please try again.";
}

/** What the editor starts with for a cell: the formula, or the value as Excel would show it for editing. */
function editTextOf(sheet: SheetData, p: Pos): string {
  const cell = sheet.cells[cellKey(p.r, p.c)];
  if (!cell) return "";
  if (cell.v.startsWith("=")) return cell.v;
  const v = storedValue(cell.v);
  const format = styleAt(sheet, p.r, p.c).format ?? "";
  if (typeof v === "number") {
    if (/%/.test(format)) return `${Number((v * 100).toPrecision(15))}%`;
    const bare = format.replace(/"[^"]*"/g, "");
    if (/[dmy]/i.test(bare) && !/[0#]/.test(bare)) {
      const d = dateParts(v);
      const date = `${d.m}/${d.d}/${d.y}`;
      const hasTime = v % 1 !== 0;
      const time = `${d.h % 12 || 12}:${String(d.mi).padStart(2, "0")}:${String(d.s).padStart(2, "0")} ${d.h < 12 ? "AM" : "PM"}`;
      return /[hs]/i.test(bare) || hasTime ? (v < 1 ? time : `${date} ${time}`) : date;
    }
    if (/[hs]/i.test(bare) && !/[0#]/.test(bare)) {
      const d = dateParts(v);
      return `${d.h % 12 || 12}:${String(d.mi).padStart(2, "0")}:${String(d.s).padStart(2, "0")} ${d.h < 12 ? "AM" : "PM"}`;
    }
    return String(v);
  }
  return cell.v;
}

/** Whether the caret in a formula is where a reference could go (after =, (, a comma or an operator). */
function canPoint(edit: Edit, caret: number): boolean {
  if (!edit.text.startsWith("=")) return false;
  if (edit.point && caret === edit.point.end) return true;
  const before = edit.text.slice(0, caret).replace(/\s+$/, "");
  return /[=(,+\-*/^&<>:;{]$/.test(before);
}

/** The function the caret is inside, and which of its arguments, for the hint under the editor. */
function callAt(text: string, caret: number): { name: string; arg: number } | null {
  const stack: { name: string; arg: number }[] = [];
  let quoted = false;
  const upto = text.slice(0, caret);
  for (let i = 0; i < upto.length; i++) {
    const ch = upto[i];
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === "(") {
      const m = /([A-Za-z][A-Za-z0-9.]*)$/.exec(upto.slice(0, i));
      stack.push({ name: m ? m[1].toUpperCase() : "", arg: 0 });
    } else if (ch === ")") stack.pop();
    else if (ch === "," && stack.length) stack[stack.length - 1].arg++;
  }
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name) return stack[i];
  return null;
}

export function SheetsApp({ request }: { request?: SheetsRequest | null }) {
  const [book, setBook] = useState<Workbook>(newWorkbook);
  const [path, setPath] = useState<string | null>(null);
  const [title, setTitle] = useState(UNTITLED);
  const [dirty, setDirty] = useState(false);
  const [sel, setSelState] = useState<Sel>(selAt({ r: 0, c: 0 }));
  const [edit, setEdit] = useState<Edit | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const clipText = useRef<string | null>(null);
  const [zoom, setZoomState] = useState(100);
  const [showFormulas, setShowFormulas] = useState(false);
  const [formulaBar, setFormulaBar] = useState(true);
  const [barTall, setBarTall] = useState(false);
  const [recalc, setRecalc] = useState(0);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [backstage, setBackstage] = useState(false);
  const [fileDialog, setFileDialog] = useState<{ mode: "open" | "save"; ext: ".xlsx" | ".csv" } | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [painter, setPainter] = useState<{ clip: Clip; sticky: boolean } | null>(null);
  const [ask, setAsk] = useState<{ then: () => void } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [findMessage, setFindMessage] = useState<string | null>(null);
  const [suggestAt, setSuggestAt] = useState(0);
  const [renaming, setRenaming] = useState<number | null>(null);
  const undoStack = useRef<{ book: Workbook; sel: Sel }[]>([]);
  const redoStack = useRef<{ book: Workbook; sel: Sel }[]>([]);
  const afterSave = useRef<(() => void) | null>(null);
  const gridEl = useRef<HTMLDivElement | null>(null);
  const cellInput = useRef<HTMLTextAreaElement | null>(null);
  const barInput = useRef<HTMLTextAreaElement | null>(null);
  const caret = useRef(0);
  const pendingCaret = useRef<number | null>(null);
  const loaded = useRef(false);

  const s = book.active;
  const sheet = book.sheets[s];
  const engine = useMemo(() => {
    void recalc;
    return new Engine(book);
  }, [book, recalc]);

  const bookRef = useRef(book);
  bookRef.current = book;
  const selRef = useRef(sel);
  selRef.current = sel;

  // ---- The draft on this computer ----

  useEffect(() => {
    const draft = loadDraft();
    if (draft) {
      setBook(draft.book);
      setPath(draft.path);
      setTitle(draft.title);
      setDirty(draft.dirty);
      const saved = draft.book.sheets[draft.book.active]?.sel;
      if (saved) setSelState({ active: saved.active, anchor: saved.active, focus: saved.active, ranges: saved.ranges.length ? saved.ranges : [rangeOf(saved.active)] });
    }
    loaded.current = true;
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    const t = window.setTimeout(() => {
      try {
        const withSel = withSheet(book, book.active, (sh) => ({ ...sh, sel: { active: sel.active, ranges: sel.ranges } }));
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ book: withSel, path, title, dirty }));
      } catch {
        // Storage can be full or blocked; the cloud copy is still there.
      }
    }, 600);
    return () => window.clearTimeout(t);
  }, [book, path, title, dirty, sel]);

  // ---- Changes and Undo ----

  const change = useCallback((next: Workbook, nextSel?: Sel, keepClip = false) => {
    if (next === bookRef.current) {
      if (nextSel) setSelState(nextSel);
      return;
    }
    undoStack.current.push({ book: bookRef.current, sel: selRef.current });
    if (undoStack.current.length > 200) undoStack.current.shift();
    redoStack.current = [];
    setBook(next);
    setDirty(true);
    if (nextSel) setSelState(nextSel);
    if (!keepClip) {
      setClip(null);
      clipText.current = null;
    }
  }, []);

  const undo = () => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    redoStack.current.push({ book, sel });
    setBook(prev.book);
    setSelState(prev.sel);
    setDirty(true);
  };
  const redo = () => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push({ book, sel });
    setBook(next.book);
    setSelState(next.sel);
    setDirty(true);
  };

  const focusGrid = () => window.requestAnimationFrame(() => gridEl.current?.focus({ preventScroll: true }));

  const select = useCallback((next: Sel) => setSelState(next), []);
  const selectAt = (p: Pos) => {
    const m = mergeAt(sheet, p);
    setSelState(m ? { active: { r: m.r1, c: m.c1 }, anchor: { r: m.r1, c: m.c1 }, focus: p, ranges: [m] } : selAt(p));
  };

  const switchSheet = (i: number) => {
    if (i === s) return;
    if (edit) commit(null);
    const saved = book.sheets[i].sel;
    // Each sheet remembers where its selection was.
    const current = withSheet(book, s, (sh) => ({ ...sh, sel: { active: sel.active, ranges: sel.ranges } }));
    setBook({ ...current, active: i });
    setSelState(saved ? { active: saved.active, anchor: saved.active, focus: saved.active, ranges: saved.ranges } : selAt({ r: 0, c: 0 }));
  };

  // ---- Styles of what's selected ----

  const activeStyle = useMemo(() => styleAt(sheet, sel.active.r, sel.active.c), [sheet, sel.active]);
  const activeValue = engine.get(s, sel.active.r, sel.active.c);

  const styleSel = (changeStyle: StyleChange) => change(fitAfter(applyStyle(book, s, sel.ranges, changeStyle), sel.ranges), undefined, true);

  /** Rows that follow their contents' height are re-fitted after a change to them. */
  function fitAfter(next: Workbook, ranges: Range[], sheetIndex = s): Workbook {
    const rows = new Set<number>();
    const sh = next.sheets[sheetIndex];
    for (const r of ranges) {
      const R = normalize(r);
      if (isWholeCols(R)) {
        const ext = usedExtent(sh);
        for (let i = 0; i <= Math.min(ext.rows, 2000); i++) rows.add(i);
      } else for (let i = R.r1; i <= Math.min(R.r2, R.r1 + 2000); i++) rows.add(i);
    }
    return fitRows(next, new Engine(next), sheetIndex, rows);
  }

  // ---- Editing ----

  const startEdit = (p: Pos, text?: string, mode: Edit["mode"] = "edit", where: Edit["where"] = "cell", at?: number) => {
    const m = mergeAt(sheet, p);
    const pos = m ? { r: m.r1, c: m.c1 } : p;
    const initial = text ?? editTextOf(sheet, pos);
    setEdit({ pos, sheet: s, text: initial, mode, point: null, where });
    setProblem(null);
    setSuggestAt(0);
    pendingCaret.current = at ?? initial.length;
  };

  // Put the caret where it should be after the editor appears or text is pointed in.
  useLayoutEffect(() => {
    if (!edit || pendingCaret.current === null) return;
    const input = edit.where === "bar" ? barInput.current : cellInput.current;
    if (!input) return;
    const at = pendingCaret.current;
    pendingCaret.current = null;
    input.focus({ preventScroll: true });
    input.setSelectionRange(at, at);
    caret.current = at;
  });

  const cancelEdit = () => {
    setEdit(null);
    setProblem(null);
    focusGrid();
  };

  type Dir = "down" | "up" | "right" | "left";

  /** Saves what was typed. Returns false when the formula has a mistake (the editor stays open). */
  function commit(move: Dir | null, all = false): boolean {
    if (!edit) return true;
    const text = edit.text;
    if (text.startsWith("=") && text.length > 1) {
      const tidy = tidyFormula(text);
      const parsed = parseCached(tidy.slice(1));
      if (parsed instanceof FormulaError) {
        setProblem(`There's a problem with this formula. ${parsed.message}`);
        return false;
      }
    }
    const target = edit.sheet;
    let next = all ? setInputAll(book, target, sel.ranges, edit.pos, text) : setInput(book, target, edit.pos, text);
    const ranges = all ? sel.ranges : [rangeOf(edit.pos)];
    // A line break typed with Alt+Enter turns on Wrap Text, as in Excel.
    if (text.includes("\n") && !styleAt(next.sheets[target], edit.pos.r, edit.pos.c).wrap) next = applyStyle(next, target, ranges, { wrap: true });
    next = fitAfter(next, ranges, target);
    const from = edit.pos;
    setEdit(null);
    setProblem(null);
    change(next);
    if (move) moveActive(move, from);
    focusGrid();
    return true;
  }

  const editCaret = () => {
    const input = edit?.where === "bar" ? barInput.current : cellInput.current;
    return input?.selectionStart ?? caret.current;
  };

  const setEditText = (text: string, at: number, point: Edit["point"] = null) => {
    setEdit((e) => (e ? { ...e, text, point } : e));
    pendingCaret.current = at;
  };

  /** Clicking or arrowing to a cell while typing a formula puts its address in. */
  const onPoint = (range: Range, first: boolean) => {
    if (!edit) return;
    const at = editCaret();
    const prefix = s !== edit.sheet ? sheetPrefix(sheet.name) : "";
    const ref = prefix + rangeName(range);
    const replace = edit.point && (at === edit.point.end || !first);
    const start = replace ? edit.point!.start : at;
    const end = replace ? edit.point!.end : at;
    const text = edit.text.slice(0, start) + ref + edit.text.slice(end);
    setEditText(text, start + ref.length, { start, end: start + ref.length, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 } });
  };

  const pointing = Boolean(edit && canPoint(edit, edit.point ? edit.point.end : caret.current));

  /** References in the formula being typed, each outlined in its own colour. */
  const marks = useMemo(() => {
    if (!edit || !edit.text.startsWith("=") || edit.sheet !== s) return [];
    let tokens;
    try {
      tokens = tokenize(edit.text.slice(1));
    } catch {
      return [];
    }
    const seen = new Map<string, string>();
    const out: { range: Range; color: string }[] = [];
    for (const t of tokens) {
      if (t.type !== "ref") continue;
      if (t.sheet && t.sheet.toLowerCase() !== sheet.name.toLowerCase()) continue;
      const key = edit.text.slice(t.start + 1, t.end + 1).replace(/\$/g, "").toUpperCase();
      let color = seen.get(key);
      if (!color) {
        color = REF_COLOURS[seen.size % REF_COLOURS.length];
        seen.set(key, color);
      }
      const b = t.b ?? t.a;
      out.push({
        range: normalize({ r1: t.a.r ?? 0, c1: t.a.c ?? 0, r2: b.r ?? MAX_ROWS - 1, c2: b.c ?? MAX_COLS - 1 }),
        color,
      });
    }
    return out;
  }, [edit, s, sheet.name]);

  // Function names offered while typing, and the hint for the function the caret is in.
  const [caretPos, setCaretPos] = useState(0);
  const suggestions = useMemo(() => {
    if (!edit || !edit.text.startsWith("=")) return [];
    const before = edit.text.slice(0, caretPos);
    const m = /(^|[=(,+\-*/^&<>:;\s])([A-Za-z][A-Za-z0-9.]*)$/.exec(before);
    if (!m || edit.text[caretPos] === "(") return [];
    return suggest(m[2], Object.keys(FUNCTIONS));
  }, [edit, caretPos]);
  const hint = useMemo(() => {
    if (!edit || !edit.text.startsWith("=")) return null;
    const call = callAt(edit.text, caretPos);
    if (!call) return null;
    const info = functionInfo(call.name);
    return info ? { info, arg: call.arg } : null;
  }, [edit, caretPos]);

  const acceptSuggestion = (name: string) => {
    if (!edit) return;
    const at = caretPos;
    const before = edit.text.slice(0, at).replace(/[A-Za-z][A-Za-z0-9.]*$/, "");
    const text = `${before}${name}(${edit.text.slice(at)}`;
    setEditText(text, before.length + name.length + 1);
    setCaretPos(before.length + name.length + 1);
    setSuggestAt(0);
  };

  function onEditorKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!edit) return;
    const at = e.currentTarget.selectionStart ?? 0;
    caret.current = at;
    if (suggestions.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSuggestAt((i) => (i + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        acceptSuggestion(suggestions[Math.min(suggestAt, suggestions.length - 1)].name);
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      cancelEdit();
      return;
    }
    if (e.key === "Enter") {
      if (e.altKey) {
        e.preventDefault();
        const text = edit.text.slice(0, at) + "\n" + edit.text.slice(e.currentTarget.selectionEnd ?? at);
        setEditText(text, at + 1);
        return;
      }
      e.preventDefault();
      commit(e.ctrlKey || e.metaKey ? null : e.shiftKey ? "up" : "down", e.ctrlKey || e.metaKey);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      commit(e.shiftKey ? "left" : "right");
      return;
    }
    if (e.key === "F2") {
      e.preventDefault();
      setEdit({ ...edit, mode: edit.mode === "enter" ? "edit" : "enter" });
      return;
    }
    if (e.key === "F4") {
      e.preventDefault();
      const cycled = cycleReference(edit.text, at);
      if (cycled) setEditText(cycled.text, cycled.caret);
      return;
    }
    if (e.key.startsWith("Arrow") && edit.mode === "enter" && edit.where === "cell") {
      const dr = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      const dc = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (canPoint(edit, at)) {
        // Point mode: the arrow keys move a reference around instead of the caret.
        e.preventDefault();
        const from = edit.point ? edit.point.focus : edit.pos;
        const focus = { r: Math.max(0, Math.min(MAX_ROWS - 1, from.r + dr)), c: Math.max(0, Math.min(MAX_COLS - 1, from.c + dc)) };
        const anchor = e.shiftKey && edit.point ? edit.point.anchor : focus;
        const range = normalize({ r1: anchor.r, c1: anchor.c, r2: focus.r, c2: focus.c });
        const ref = rangeName(range);
        const start = edit.point && at === edit.point.end ? edit.point.start : at;
        const end = edit.point && at === edit.point.end ? edit.point.end : at;
        setEditText(edit.text.slice(0, start) + ref + edit.text.slice(end), start + ref.length, { start, end: start + ref.length, anchor, focus });
        return;
      }
      e.preventDefault();
      commit(dr > 0 ? "down" : dr < 0 ? "up" : dc > 0 ? "right" : "left");
    }
  }

  // ---- Moving around ----

  const filled = (r: number, c: number) => Boolean(sheet.cells[cellKey(r, c)]?.v);

  /** Ctrl+arrow: to the edge of the data, or the next data, or the edge of the sheet. */
  function jump(p: Pos, dr: number, dc: number): Pos {
    const vertical = dr !== 0;
    const dir = vertical ? dr : dc;
    const at = vertical ? p.r : p.c;
    const max = vertical ? MAX_ROWS - 1 : MAX_COLS - 1;
    const line: number[] = [];
    for (const key in sheet.cells) {
      if (!sheet.cells[key].v) continue;
      const i = key.indexOf(":");
      const r = Number(key.slice(0, i));
      const c = Number(key.slice(i + 1));
      if (vertical ? c === p.c : r === p.r) line.push(vertical ? r : c);
    }
    const set = new Set(line);
    const next = at + dir;
    if (next < 0 || next > max) return p;
    let to: number;
    if (set.has(at) && set.has(next)) {
      to = next;
      while (set.has(to + dir) && to + dir >= 0 && to + dir <= max) to += dir;
    } else {
      const ahead = line.filter((x) => (dir > 0 ? x > at : x < at)).sort((a, b) => (dir > 0 ? a - b : b - a));
      to = ahead.length ? ahead[0] : dir > 0 ? max : 0;
    }
    return vertical ? { r: to, c: p.c } : { r: p.r, c: to };
  }

  const isHidden = (axis: "row" | "col", i: number) => Boolean((axis === "row" ? sheet.rows : sheet.cols)[i]?.hidden);

  /** One step, skipping hidden rows and columns and leaving merged blocks whole. */
  function step(p: Pos, dr: number, dc: number): Pos {
    let { r, c } = p;
    const m = mergeAt(sheet, p);
    if (m) {
      if (dr > 0) r = m.r2;
      if (dr < 0) r = m.r1;
      if (dc > 0) c = m.c2;
      if (dc < 0) c = m.c1;
    }
    do {
      r += dr;
      c += dc;
    } while (r > 0 && r < MAX_ROWS - 1 && dr && isHidden("row", r));
    while (c > 0 && c < MAX_COLS - 1 && dc && isHidden("col", c)) c += dc;
    r = Math.max(0, Math.min(MAX_ROWS - 1, r));
    c = Math.max(0, Math.min(MAX_COLS - 1, c));
    const n = mergeAt(sheet, { r, c });
    return n ? { r: n.r1, c: n.c1 } : { r, c };
  }

  /** Enter and Tab: move on, staying inside a selected block (and coming back to the column Tab started in). */
  const tabStart = useRef<number | null>(null);
  function moveActive(dir: Dir, from = sel.active) {
    const L = lastRange(sel);
    const multi = sel.ranges.length > 1 || rangeSize(L) > 1;
    if (multi && rangeSize(L) < 1e7) {
      let { r, c } = sel.active;
      if (dir === "down" || dir === "up") {
        r += dir === "down" ? 1 : -1;
        if (r > L.r2) {
          r = L.r1;
          c = c + 1 > L.c2 ? L.c1 : c + 1;
        }
        if (r < L.r1) {
          r = L.r2;
          c = c - 1 < L.c1 ? L.c2 : c - 1;
        }
      } else {
        c += dir === "right" ? 1 : -1;
        if (c > L.c2) {
          c = L.c1;
          r = r + 1 > L.r2 ? L.r1 : r + 1;
        }
        if (c < L.c1) {
          c = L.c2;
          r = r - 1 < L.r1 ? L.r2 : r - 1;
        }
      }
      setSelState({ ...sel, active: { r, c } });
      return;
    }
    if (dir === "right" || dir === "left") {
      if (tabStart.current === null) tabStart.current = from.c;
      selectAt(step(from, 0, dir === "right" ? 1 : -1));
      return;
    }
    // Enter after a row of Tabs goes back to where the Tabs started, as in Excel.
    const back = dir === "down" && tabStart.current !== null ? tabStart.current : null;
    tabStart.current = null;
    const next = step(from, dir === "down" ? 1 : -1, 0);
    selectAt(back !== null ? { r: next.r, c: back } : next);
  }

  function extend(focus: Pos) {
    const ranges = sel.ranges.slice(0, -1);
    ranges.push(expandForMerges(sheet, normalize({ r1: sel.anchor.r, c1: sel.anchor.c, r2: focus.r, c2: focus.c })));
    setSelState({ ...sel, focus, ranges });
  }

  // ---- Clipboard ----

  function shownTsv(range: Range): string {
    const R = normalize(range);
    const ext = usedExtent(sheet);
    const r2 = Math.min(R.r2, ext.rows);
    const c2 = Math.min(R.c2, ext.cols);
    const lines: string[] = [];
    for (let r = R.r1; r <= r2; r++) {
      const fields: string[] = [];
      for (let c = R.c1; c <= c2; c++) {
        const text = formatValue(engine.get(s, r, c), styleAt(sheet, r, c).format).text;
        fields.push(/[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
      }
      lines.push(fields.join("\t"));
    }
    return lines.join("\n");
  }

  function shownHtml(range: Range): string {
    const R = normalize(range);
    const ext = usedExtent(sheet);
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let html = "<table>";
    for (let r = R.r1; r <= Math.min(R.r2, ext.rows); r++) {
      html += "<tr>";
      for (let c = R.c1; c <= Math.min(R.c2, ext.cols); c++) {
        const st = styleAt(sheet, r, c);
        const css = [st.bold && "font-weight:bold", st.italic && "font-style:italic", st.color && `color:${st.color}`, st.fill && `background:${st.fill}`].filter(Boolean).join(";");
        html += `<td${css ? ` style="${css}"` : ""}>${esc(formatValue(engine.get(s, r, c), st.format).text)}</td>`;
      }
      html += "</tr>";
    }
    return html + "</table>";
  }

  const oneBlock = () => {
    if (sel.ranges.length > 1) {
      setStatus({ text: "That command can't be used on multiple selections.", error: true });
      return null;
    }
    return lastRange(sel);
  };

  function doCopy(cut: boolean, e?: ClipboardEvent) {
    const R = oneBlock();
    if (!R) return;
    const text = shownTsv(R);
    clipText.current = text;
    setClip(copyClip(book, s, R, cut));
    if (e) {
      e.clipboardData.setData("text/plain", text);
      e.clipboardData.setData("text/html", shownHtml(R));
      e.preventDefault();
    } else void navigator.clipboard?.writeText(text).catch(() => undefined);
  }

  function doPaste(how: PasteHow = "all", text?: string) {
    const R = oneBlock();
    if (!R) return;
    if (clip && (text === undefined || text === clipText.current)) {
      const { book: next, range } = pasteClip(book, s, R, clip, how);
      const fitted = fitAfter(next, [range]);
      change(fitted, { active: { r: range.r1, c: range.c1 }, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 }, ranges: [range] }, !clip.cut);
      if (clip.cut) {
        setClip(null);
        clipText.current = null;
      }
      return;
    }
    if (text === undefined) {
      void navigator.clipboard
        ?.readText()
        .then((t) => t && doPaste(how, t))
        .catch(() => setStatus({ text: "Use Ctrl+V to paste from other apps.", error: true }));
      return;
    }
    const rows = parseDelimited(text.replace(/\r?\n$/, ""), "\t");
    const { book: next, range } = pasteText(book, s, { r: R.r1, c: R.c1 }, rows);
    change(fitAfter(next, [range]), { active: { r: range.r1, c: range.c1 }, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 }, ranges: [range] });
  }

  // ---- Commands ----

  const selectedLines = (axis: "row" | "col"): number[] => {
    const out = new Set<number>();
    for (const r of sel.ranges) {
      const R = normalize(r);
      const [a, b] = axis === "row" ? [R.r1, R.r2] : [R.c1, R.c2];
      for (let i = a; i <= Math.min(b, a + 5000); i++) out.add(i);
    }
    return [...out].sort((x, y) => x - y);
  };

  function insert(what: "cells" | "rows" | "cols" | "sheet") {
    const L = lastRange(sel);
    if (what === "sheet") {
      change(addSheet(book, s));
      setSelState(selAt({ r: 0, c: 0 }));
      return;
    }
    if (what === "cells") {
      if (isWholeRows(L)) return insert("rows");
      if (isWholeCols(L)) return insert("cols");
      setDialog({ kind: "insert" });
      return;
    }
    const axis = what === "rows" ? "row" : "col";
    const at = axis === "row" ? L.r1 : L.c1;
    const n = axis === "row" ? L.r2 - L.r1 + 1 : L.c2 - L.c1 + 1;
    change(insertLines(book, s, axis, at, Math.min(n, 5000)));
  }

  function remove(what: "cells" | "rows" | "cols" | "sheet") {
    const L = lastRange(sel);
    if (what === "sheet") {
      if (book.sheets.filter((x) => !x.hidden).length <= 1) {
        setDialog({ kind: "message", title: "Delete Sheet", text: "A workbook must contain at least one visible sheet." });
        return;
      }
      setDialog({ kind: "deleteSheet", sheet: s });
      return;
    }
    if (what === "cells") {
      if (isWholeRows(L)) return remove("rows");
      if (isWholeCols(L)) return remove("cols");
      setDialog({ kind: "delete" });
      return;
    }
    const axis = what === "rows" ? "row" : "col";
    // Several selected blocks: delete from the bottom (or right) up so the numbers stay right.
    const lines = selectedLines(axis).reverse();
    let next = book;
    let i = 0;
    while (i < lines.length) {
      let j = i;
      while (j + 1 < lines.length && lines[j + 1] === lines[j] - 1) j++;
      next = insertLines(next, s, axis, lines[j], -(j - i + 1));
      i = j + 1;
    }
    change(next);
    if (isWholeRows(L) || isWholeCols(L)) setSelState({ ...sel, ranges: [L] });
  }

  function autoSum(fn: string) {
    const L = lastRange(sel);
    const isNum = (r: number, c: number) => typeof engine.get(s, r, c) === "number" && !sheet.cells[cellKey(r, c)]?.v.match(/^=SUBTOTAL|^=SUM\(/i);
    if (rangeSize(L) === 1) {
      const { r, c } = sel.active;
      let range: Range | null = null;
      let top = r - 1;
      while (top >= 0 && !filled(top, c)) top--;
      if (top >= 0 && isNum(top, c)) {
        let start = top;
        while (start - 1 >= 0 && filled(start - 1, c) && typeof engine.get(s, start - 1, c) === "number") start--;
        range = { r1: start, c1: c, r2: top, c2: c };
      } else {
        let left = c - 1;
        while (left >= 0 && isNum(r, left)) left--;
        if (left + 1 <= c - 1) range = { r1: r, c1: left + 1, r2: r, c2: c - 1 };
      }
      const ref = range ? rangeName(range) : "";
      const text = `=${fn}(${ref})`;
      setEdit({ pos: sel.active, sheet: s, text, mode: "enter", point: range ? { start: fn.length + 2, end: fn.length + 2 + ref.length, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 } } : null, where: "cell" });
      pendingCaret.current = text.length - 1;
      return;
    }
    // A block: totals under each column (or in its empty last row).
    const R = normalize(L);
    const lastEmpty = Array.from({ length: R.c2 - R.c1 + 1 }, (_, i) => !filled(R.r2, R.c1 + i)).every(Boolean);
    const row = lastEmpty ? R.r2 : R.r2 + 1;
    const top = R.r1;
    const bottom = lastEmpty ? R.r2 - 1 : R.r2;
    let next = book;
    for (let c = R.c1; c <= R.c2; c++) next = setInput(next, s, { r: row, c }, `=${fn}(${rangeName({ r1: top, c1: c, r2: bottom, c2: c })})`);
    change(next, { ...sel, ranges: [{ ...R, r2: row }] });
  }

  function fillDir(dir: "down" | "right" | "up" | "left") {
    const L = normalize(lastRange(sel));
    let source: Range;
    if (dir === "down") source = L.r1 === L.r2 ? { ...L, r1: L.r1 - 1, r2: L.r1 - 1 } : { ...L, r2: L.r1 };
    else if (dir === "up") source = L.r1 === L.r2 ? { ...L, r1: L.r1 + 1, r2: L.r1 + 1 } : { ...L, r1: L.r2 };
    else if (dir === "right") source = L.c1 === L.c2 ? { ...L, c1: L.c1 - 1, c2: L.c1 - 1 } : { ...L, c2: L.c1 };
    else source = L.c1 === L.c2 ? { ...L, c1: L.c1 + 1, c2: L.c1 + 1 } : { ...L, c1: L.c2 };
    if (source.r1 < 0 || source.c1 < 0) return;
    const target: Range = { r1: Math.min(source.r1, L.r1), c1: Math.min(source.c1, L.c1), r2: Math.max(source.r2, L.r2), c2: Math.max(source.c2, L.c2) };
    change(fillSeries(book, s, source, target, true));
  }

  function sortSel(descending: boolean, keys?: SortKey[], header?: boolean) {
    const L = lastRange(sel);
    const R = rangeSize(L) === 1 ? currentRegion(sheet, sel.active) : normalize(L);
    const ext = usedExtent(sheet);
    const block = { ...R, r2: Math.min(R.r2, ext.rows), c2: Math.min(R.c2, ext.cols) };
    // A first row of text over numbers below is taken to be headers, as Excel guesses.
    const guessHeader = header ?? (() => {
      const first = Array.from({ length: block.c2 - block.c1 + 1 }, (_, i) => engine.get(s, block.r1, block.c1 + i));
      const second = Array.from({ length: block.c2 - block.c1 + 1 }, (_, i) => engine.get(s, block.r1 + 1, block.c1 + i));
      return first.every((v) => typeof v === "string") && second.some((v) => typeof v !== "string" && v !== null) && rangeSize(L) === 1;
    })();
    const by = keys ?? [{ index: sel.active.c, descending }];
    change(sortRange(book, s, block, by, guessHeader), { ...sel, ranges: [block] });
  }

  function removeDuplicates() {
    const L = lastRange(sel);
    const R = rangeSize(L) === 1 ? currentRegion(sheet, sel.active) : normalize(L);
    const ext = usedExtent(sheet);
    const block = { ...R, r2: Math.min(R.r2, ext.rows), c2: Math.min(R.c2, ext.cols) };
    const seen = new Set<string>();
    const keep: number[] = [];
    for (let r = block.r1; r <= block.r2; r++) {
      const key = Array.from({ length: block.c2 - block.c1 + 1 }, (_, i) => valueText(engine.get(s, r, block.c1 + i)).toLowerCase()).join("\u0000");
      if (seen.has(key)) continue;
      seen.add(key);
      keep.push(r);
    }
    const removed = block.r2 - block.r1 + 1 - keep.length;
    if (!removed) {
      setDialog({ kind: "message", title: "Remove Duplicates", text: "No duplicate values found." });
      return;
    }
    const next = withSheet(book, s, (sh) => {
      const cells = { ...sh.cells };
      const rows = keep.map((r) => Array.from({ length: block.c2 - block.c1 + 1 }, (_, i) => sh.cells[cellKey(r, block.c1 + i)]));
      for (let r = block.r1; r <= block.r2; r++) for (let c = block.c1; c <= block.c2; c++) delete cells[cellKey(r, c)];
      rows.forEach((row, i) => row.forEach((cell, j) => cell && (cells[cellKey(block.r1 + i, block.c1 + j)] = cell)));
      return { ...sh, cells };
    });
    change(next);
    setDialog({ kind: "message", title: "Remove Duplicates", text: `${removed} duplicate ${removed === 1 ? "value" : "values"} found and removed; ${keep.length} unique ${keep.length === 1 ? "value remains" : "values remain"}.` });
  }

  function freeze(kind: "panes" | "top" | "first" | "none") {
    const f = kind === "none" ? { rows: 0, cols: 0 } : kind === "top" ? { rows: 1, cols: 0 } : kind === "first" ? { rows: 0, cols: 1 } : { rows: sel.active.r, cols: sel.active.c };
    change(withSheet(book, s, (sh) => ({ ...sh, freeze: f })), undefined, true);
  }

  function setZoom(z: number) {
    setZoomState(Math.max(10, Math.min(400, Math.round(z))));
  }

  function zoomToSelection() {
    const L = normalize(lastRange(sel));
    const box = gridEl.current;
    if (!box) return;
    let w = 0;
    for (let c = L.c1; c <= Math.min(L.c2, L.c1 + 200); c++) w += sheet.cols[c]?.hidden ? 0 : (sheet.cols[c]?.size ?? DEFAULT_COL_WIDTH);
    let h = 0;
    for (let r = L.r1; r <= Math.min(L.r2, L.r1 + 500); r++) h += sheet.rows[r]?.hidden ? 0 : (sheet.rows[r]?.size ?? DEFAULT_ROW_HEIGHT);
    setZoom(Math.min(400, ((box.clientWidth - 60) / w) * 100, ((box.clientHeight - 40) / h) * 100));
  }

  function applyTableStyle(t: TableStyle) {
    const L = lastRange(sel);
    const R = rangeSize(L) === 1 ? currentRegion(sheet, sel.active) : normalize(L);
    const ext = usedExtent(sheet);
    const block = { ...R, r2: Math.min(R.r2, Math.max(ext.rows, R.r1)), c2: Math.min(R.c2, Math.max(ext.cols, R.c1)) };
    let next = applyStyle(book, s, [{ ...block, r2: block.r1 }], { fill: t.header === "#ffffff" ? undefined : t.header, color: t.headerText === "#000000" ? undefined : t.headerText, bold: true, borders: { bottom: { style: "thin", color: t.line } } });
    for (let r = block.r1 + 1; r <= block.r2; r++) {
      const band = (r - block.r1) % 2 === 1 ? t.band1 : t.band2;
      next = applyStyle(next, s, [{ ...block, r1: r, r2: r }], { fill: band === "#ffffff" ? undefined : band, color: t.band === "Dark" ? "#ffffff" : undefined });
    }
    next = applyBorders(next, s, [{ ...block, r1: block.r2 }], "bottom", t.line);
    change(next, { ...sel, ranges: [block] });
  }

  function selectSpecial(kind: "formulas" | "notes" | "constants" | "blanks") {
    const L = lastRange(sel);
    const ext = usedExtent(sheet);
    const area = rangeSize(L) === 1 ? { r1: 0, c1: 0, r2: Math.max(0, ext.rows), c2: Math.max(0, ext.cols) } : normalize(L);
    const hits: Range[] = [];
    if (kind === "blanks") {
      for (let r = area.r1; r <= Math.min(area.r2, ext.rows); r++) for (let c = area.c1; c <= Math.min(area.c2, ext.cols); c++) if (!filled(r, c)) hits.push(rangeOf({ r, c }));
    } else
      forEachCell(sheet, area, (r, c, cell) => {
        const ok = kind === "formulas" ? cell.v.startsWith("=") : kind === "notes" ? Boolean(cell.note) : cell.v !== "" && !cell.v.startsWith("=");
        if (ok) hits.push(rangeOf({ r, c }));
      });
    if (!hits.length) {
      setDialog({ kind: "message", title: "Find & Select", text: "No cells were found." });
      return;
    }
    const first = { r: hits[0].r1, c: hits[0].c1 };
    setSelState({ active: first, anchor: first, focus: first, ranges: hits.slice(0, 5000) });
  }

  // ---- Find and replace ----

  const findHit = (o: FindOptions, v: string) => {
    const a = o.matchCase ? v : v.toLowerCase();
    const b = o.matchCase ? o.find : o.find.toLowerCase();
    return o.entireCell ? a === b : a.includes(b);
  };
  function cellsToSearch(o: FindOptions): { s: number; r: number; c: number }[] {
    const out: { s: number; r: number; c: number }[] = [];
    const sheets = o.workbook ? book.sheets.map((_, i) => i) : [s];
    for (const si of sheets) {
      const sh = book.sheets[si];
      for (const key in sh.cells) {
        const cell = sh.cells[key];
        if (!cell.v) continue;
        const i = key.indexOf(":");
        const r = Number(key.slice(0, i));
        const c = Number(key.slice(i + 1));
        const text = o.lookIn === "values" ? formatValue(engine.get(si, r, c), styleAt(sh, r, c).format).text : cell.v.startsWith("'") ? cell.v.slice(1) : cell.v;
        if (findHit(o, text)) out.push({ s: si, r, c });
      }
    }
    return out.sort((x, y) => x.s - y.s || x.r - y.r || x.c - y.c);
  }
  function findNext(o: FindOptions) {
    const hits = cellsToSearch(o);
    if (!hits.length) {
      setFindMessage(`We couldn't find what you were looking for.`);
      return;
    }
    const after = hits.find((h) => h.s > s || (h.s === s && (h.r > sel.active.r || (h.r === sel.active.r && h.c > sel.active.c)))) ?? hits[0];
    setFindMessage(null);
    if (after.s !== s) switchSheet(after.s);
    selectAt({ r: after.r, c: after.c });
  }
  function replaceIn(o: FindOptions, all: boolean) {
    const hits = cellsToSearch({ ...o, lookIn: "formulas" });
    const targets = all ? hits : hits.filter((h) => h.s === s && h.r === sel.active.r && h.c === sel.active.c);
    if (!targets.length) {
      if (!all) findNext(o);
      else setFindMessage("We couldn't find anything to replace.");
      return;
    }
    let next = book;
    const flags = o.matchCase ? "g" : "gi";
    const re = new RegExp(o.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    for (const h of targets) {
      const sh = next.sheets[h.s];
      const cell = sh.cells[cellKey(h.r, h.c)];
      const raw = cell.v.startsWith("'") ? cell.v.slice(1) : cell.v;
      const text = o.entireCell ? o.replace : raw.replace(re, o.replace);
      next = setInput(next, h.s, { r: h.r, c: h.c }, text);
    }
    change(next);
    setFindMessage(all ? `All done. We made ${targets.length} replacement${targets.length === 1 ? "" : "s"}.` : null);
    if (!all) findNext(o);
  }

  // ---- Files ----

  const guard = useCallback(
    (then: () => void) => {
      if (dirty) setAsk({ then });
      else then();
    },
    [dirty],
  );

  const reset = (next: Workbook, nextPath: string | null, nextTitle: string) => {
    setBook(next);
    setPath(nextPath);
    setTitle(nextTitle);
    setDirty(false);
    setEdit(null);
    setClip(null);
    undoStack.current = [];
    redoStack.current = [];
    const saved = next.sheets[next.active]?.sel;
    setSelState(saved ? { active: saved.active, anchor: saved.active, focus: saved.active, ranges: saved.ranges } : selAt({ r: 0, c: 0 }));
  };

  const startNew = () => reset(newWorkbook(), null, UNTITLED);

  const load = useCallback(async (source: string | File) => {
    const fromComputer = typeof source !== "string";
    const name = fromComputer ? source.name : source;
    setBusy("Opening…");
    try {
      let data: Blob = source as File;
      if (!fromComputer) {
        const response = await fetch(cloud.fileUrl(source));
        if (!response.ok) throw new Error("Couldn't open this workbook. It may have been moved or deleted.");
        data = await response.blob();
      }
      let next: Workbook;
      if (/\.(xlsx|xlsm)$/i.test(name)) next = await fromXlsx(await data.arrayBuffer());
      else next = fromCsv(await data.text(), titleOf(name));
      // Workbooks from this computer, and CSV files, are saved as new .xlsx files in Dementa Cloud.
      const keepPath = !fromComputer && /\.xlsx$/i.test(name);
      reset(next, keepPath ? (source as string) : null, titleOf(name));
      setStatus(/\.(csv|tsv|txt)$/i.test(name) ? { text: "Opened a text file. Save as a workbook to keep formatting and formulas." } : null);
    } catch (err) {
      setStatus({ text: errorText(err), error: true });
    } finally {
      setBusy(null);
    }
  }, []);

  async function workbookFile(name: string, kind: "xlsx" | "csv"): Promise<File> {
    const ready = withSheet(book, s, (sh) => ({ ...sh, sel: { active: sel.active, ranges: sel.ranges } }));
    if (kind === "csv") return new File([toCsv(sheet, (r, c) => engine.get(s, r, c))], `${name}.csv`, { type: "text/csv" });
    return new File([await toXlsx(ready, (si, r, c) => engine.get(si, r, c))], `${name}.xlsx`, { type: XLSX_TYPE });
  }

  async function writeTo(target: string) {
    const kind = /\.csv$/i.test(target) ? "csv" : "xlsx";
    setBusy("Saving…");
    try {
      const name = titleOf(target);
      const file = await workbookFile(name, kind);
      await cloud.upload(file, parentPath(target));
      setPath(kind === "xlsx" ? target : path);
      setTitle(name);
      setDirty(kind === "csv" ? dirty : false);
      setStatus({ text: kind === "csv" ? (book.sheets.length > 1 ? "Saved this sheet as CSV. Only the active sheet goes in a CSV file." : "Saved as CSV to Dementa Cloud") : "Saved to Dementa Cloud" });
      const next = afterSave.current;
      afterSave.current = null;
      next?.();
    } catch (err) {
      afterSave.current = null;
      setStatus({ text: errorText(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  async function download(kind: "xlsx" | "csv") {
    const file = await workbookFile(title, kind);
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  const save = () => (path ? writeTo(path) : setFileDialog({ mode: "save", ext: ".xlsx" }));

  // Workbooks opened from the Files app.
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (!request || handled.current === request.nonce) return;
    handled.current = request.nonce;
    guard(() => load(request.path));
  }, [request, guard, load]);

  // ---- Notes, links and format painter ----

  const activeCell = sheet.cells[cellKey(sel.active.r, sel.active.c)];

  const openLink = (address: string) => {
    const m = /^#?(?:'?([^'!]+)'?!)?([A-Z]+\d+(?::[A-Z]+\d+)?)$/i.exec(address.trim());
    if (m) {
      const i = m[1] ? book.sheets.findIndex((x) => x.name.toLowerCase() === m[1].toLowerCase()) : s;
      const range = parseRange(m[2]);
      if (i >= 0 && range) {
        switchSheet(i);
        setSelState({ active: { r: range.r1, c: range.c1 }, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 }, ranges: [range] });
        return;
      }
    }
    if (/^(https?:|mailto:)/i.test(address)) window.open(address, "_blank", "noopener");
  };

  const onSelectEnd = () => {
    const p = painterRef.current;
    if (!p) return;
    const target = lastRange(selRef.current);
    const { book: next } = pasteClip(bookRef.current, bookRef.current.active, target, { ...p.clip, cut: false }, "formats");
    change(next, undefined, true);
    if (!p.sticky) setPainter(null);
  };
  const painterRef = useRef(painter);
  painterRef.current = painter;

  // ---- Keyboard on the grid ----

  function onGridKey(e: KeyboardEvent<HTMLDivElement>) {
    if (edit) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key;
    const code = e.code;
    const arrow = key.startsWith("Arrow");
    if (arrow) {
      e.preventDefault();
      const dr = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      const dc = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
      tabStart.current = null;
      const from = e.shiftKey ? sel.focus : sel.active;
      const to = ctrl ? jump(from, dr, dc) : step(from, dr, dc);
      if (e.shiftKey) extend(to);
      else selectAt(to);
      return;
    }
    if (key === "Enter") {
      e.preventDefault();
      moveActive(e.shiftKey ? "up" : "down");
      return;
    }
    if (key === "Tab") {
      e.preventDefault();
      moveActive(e.shiftKey ? "left" : "right");
      return;
    }
    if (key === "Home") {
      e.preventDefault();
      const to = ctrl ? { r: sheet.freeze.rows, c: sheet.freeze.cols } : { r: (e.shiftKey ? sel.focus : sel.active).r, c: sheet.freeze.cols };
      if (e.shiftKey) extend(to);
      else selectAt(to);
      return;
    }
    if (key === "End" && ctrl) {
      e.preventDefault();
      const ext = usedExtent(sheet);
      const to = { r: Math.max(0, ext.rows), c: Math.max(0, ext.cols) };
      if (e.shiftKey) extend(to);
      else selectAt(to);
      return;
    }
    if (key === "PageDown" || key === "PageUp") {
      e.preventDefault();
      if (ctrl) {
        const visible = book.sheets.map((x, i) => (x.hidden ? -1 : i)).filter((i) => i >= 0);
        const at = visible.indexOf(s);
        const next = visible[(at + (key === "PageDown" ? 1 : visible.length - 1)) % visible.length];
        switchSheet(next);
        return;
      }
      const rows = Math.max(1, Math.floor((gridEl.current?.clientHeight ?? 400) / (DEFAULT_ROW_HEIGHT * (zoom / 100))) - 2);
      const from = e.shiftKey ? sel.focus : sel.active;
      const to = e.altKey
        ? { r: from.r, c: Math.max(0, from.c + (key === "PageDown" ? 10 : -10)) }
        : { r: Math.max(0, Math.min(MAX_ROWS - 1, from.r + (key === "PageDown" ? rows : -rows))), c: from.c };
      if (e.shiftKey) extend(to);
      else selectAt(to);
      return;
    }
    if (key === "F2" && e.shiftKey) {
      e.preventDefault();
      setDialog({ kind: "note", pos: sel.active });
      return;
    }
    if (key === "F2") {
      e.preventDefault();
      startEdit(sel.active, undefined, "edit");
      return;
    }
    if (key === "F3" && e.shiftKey) {
      e.preventDefault();
      setDialog({ kind: "function" });
      return;
    }
    if (key === "F5" || (ctrl && code === "KeyG")) {
      e.preventDefault();
      setDialog({ kind: "goto" });
      return;
    }
    if (key === "F9") {
      e.preventDefault();
      setRecalc((n) => n + 1);
      return;
    }
    if (key === "F11" && e.shiftKey) {
      e.preventDefault();
      insert("sheet");
      return;
    }
    if (key === "Delete") {
      e.preventDefault();
      change(clearCells(book, s, sel.ranges, "contents"));
      return;
    }
    if (key === "Backspace") {
      e.preventDefault();
      startEdit(sel.active, "", "enter");
      return;
    }
    if (key === "Escape") {
      setClip(null);
      clipText.current = null;
      setPainter(null);
      return;
    }
    if (e.altKey && (key === "=" || code === "Equal") && !ctrl) {
      e.preventDefault();
      autoSum("SUM");
      return;
    }
    if (key === " " && e.shiftKey && !ctrl) {
      e.preventDefault();
      const rows = selectedLines("row");
      setSelState({ ...sel, ranges: [{ r1: rows[0], c1: 0, r2: rows[rows.length - 1], c2: MAX_COLS - 1 }] });
      return;
    }
    if (ctrl && !e.altKey) {
      const shift = e.shiftKey;
      const handled = (() => {
        switch (code) {
          case "Space": {
            const cols = selectedLines("col");
            if (shift) setSelState({ ...sel, ranges: [{ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }] });
            else setSelState({ ...sel, ranges: [{ r1: 0, c1: cols[0], r2: MAX_ROWS - 1, c2: cols[cols.length - 1] }] });
            return true;
          }
          case "KeyA": {
            const region = currentRegion(sheet, sel.active);
            const L = lastRange(sel);
            if (rangeSize(region) > 1 && !(L.r1 === region.r1 && L.c1 === region.c1 && L.r2 === region.r2 && L.c2 === region.c2)) setSelState({ ...sel, ranges: [region] });
            else setSelState({ ...sel, ranges: [{ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }] });
            return true;
          }
          case "KeyB":
            styleSel({ bold: activeStyle.bold ? undefined : true });
            return true;
          case "KeyI":
            styleSel({ italic: activeStyle.italic ? undefined : true });
            return true;
          case "KeyU":
            styleSel({ underline: activeStyle.underline ? undefined : "single" });
            return true;
          case "Digit5":
            if (shift) styleSel({ format: "0%" });
            else styleSel({ strike: activeStyle.strike ? undefined : true });
            return true;
          case "Digit1":
            if (shift) styleSel({ format: "#,##0.00" });
            else setDialog({ kind: "format" });
            return true;
          case "Digit4":
            if (shift) styleSel({ format: "$#,##0.00_);($#,##0.00)" });
            return shift;
          case "Digit3":
            if (shift) styleSel({ format: "d-mmm-yy" });
            return shift;
          case "Digit2":
            if (shift) styleSel({ format: "h:mm AM/PM" });
            return shift;
          case "Digit6":
            if (shift) styleSel({ format: "0.00E+00" });
            return shift;
          case "Digit7":
            if (shift) change(applyBorders(book, s, sel.ranges, "outside"), undefined, true);
            return shift;
          case "Backquote":
            if (shift) styleSel({ format: undefined });
            else setShowFormulas((v) => !v);
            return true;
          case "Digit9":
            change(setHidden(book, s, "row", selectedLines("row"), !shift));
            return true;
          case "Digit0":
            change(setHidden(book, s, "col", selectedLines("col"), !shift));
            return true;
          case "KeyZ":
            if (shift) redo();
            else undo();
            return true;
          case "KeyY":
            redo();
            return true;
          case "KeyD":
            fillDir("down");
            return true;
          case "KeyR":
            fillDir("right");
            return true;
          case "KeyS":
            if (shift) setFileDialog({ mode: "save", ext: ".xlsx" });
            else save();
            return true;
          case "KeyO":
            guard(() => setFileDialog({ mode: "open", ext: ".xlsx" }));
            return true;
          case "KeyF":
            setDialog({ kind: "find", mode: "find" });
            return true;
          case "KeyH":
            setDialog({ kind: "find", mode: "replace" });
            return true;
          case "KeyK":
            setDialog({ kind: "link", pos: sel.active });
            return true;
          case "Semicolon":
            if (shift) startEdit(sel.active, formatValue(nowSerial() % 1, "h:mm AM/PM").text, "enter");
            else startEdit(sel.active, formatValue(Math.floor(nowSerial()), "m/d/yyyy").text, "enter");
            return true;
          case "Equal":
            if (shift) insert("cells");
            return shift;
          case "Minus":
            if (shift) change(applyBorders(book, s, sel.ranges, "none"), undefined, true);
            else remove("cells");
            return true;
          case "Enter":
            startEdit(sel.active, undefined, "edit");
            return true;
        }
        return false;
      })();
      if (handled) e.preventDefault();
      return;
    }
    if (ctrl && e.altKey && code === "KeyV") {
      e.preventDefault();
      setDialog({ kind: "pasteSpecial" });
      return;
    }
    // Typing starts a new entry in the active cell.
    if (key.length === 1 && !ctrl && !e.altKey) {
      e.preventDefault();
      startEdit(sel.active, key, "enter");
    }
  }

  // ---- Right-click menus ----

  const handlers: MenuHandlers = {
    cut: () => doCopy(true),
    copy: () => doCopy(false),
    paste: (how) => doPaste(how),
    pasteSpecial: () => setDialog({ kind: "pasteSpecial" }),
    canPaste: Boolean(clip),
    insert,
    remove,
    clearContents: () => change(clearCells(book, s, sel.ranges, "contents")),
    sort: (d) => sortSel(d),
    customSort: () => openSort(),
    note: () => setDialog({ kind: "note", pos: sel.active }),
    deleteNote: activeCell?.note ? () => change(withSheet(book, s, (sh) => ({ ...sh, cells: { ...sh.cells, [cellKey(sel.active.r, sel.active.c)]: { ...activeCell, note: undefined } } }))) : undefined,
    hasNote: Boolean(activeCell?.note),
    formatCells: () => setDialog({ kind: "format" }),
    link: () => setDialog({ kind: "link", pos: sel.active }),
    removeLink: activeCell?.link ? () => change(clearCells(book, s, sel.ranges, "links")) : undefined,
    size: (axis) => setDialog({ kind: "size", axis }),
    hide: (axis, hidden) => unhideOrHide(axis, hidden),
    count: 1,
  };

  function unhideOrHide(axis: "row" | "col", hidden: boolean) {
    const lines = selectedLines(axis);
    if (!hidden && lines.length) {
      // Unhide: everything between the first and last selected line, like Excel.
      const all = Array.from({ length: lines[lines.length - 1] - lines[0] + 1 }, (_, i) => lines[0] + i);
      change(setHidden(book, s, axis, all, false));
    } else change(setHidden(book, s, axis, lines, true));
  }

  const openSort = () => {
    const L = lastRange(sel);
    const R = rangeSize(L) === 1 ? currentRegion(sheet, sel.active) : normalize(L);
    const ext = usedExtent(sheet);
    const block = { ...R, r2: Math.min(R.r2, ext.rows), c2: Math.min(R.c2, ext.cols) };
    const first = Array.from({ length: block.c2 - block.c1 + 1 }, (_, i) => engine.get(s, block.r1, block.c1 + i));
    setDialog({ kind: "sort", range: block, header: first.every((v) => typeof v === "string") });
  };

  const onGridMenu = (e: React.MouseEvent, kind: "cell" | "row" | "col") => {
    if (edit) commit(null);
    const items = kind === "cell" ? cellMenu(handlers) : headerMenu(handlers, kind);
    setMenu(menuAt(e, items));
  };

  // ---- The ribbon's commands ----

  const actions: Actions = {
    style: activeStyle,
    value: activeValue,
    setStyle: styleSel,
    borders: (kind, color, style) => change(applyBorders(book, s, sel.ranges, kind, color, style), undefined, true),
    merge: (how) => {
      const multiple = sel.ranges.some((r) => {
        let count = 0;
        forEachCell(sheet, normalize(r), (_r, _c, cell) => cell.v && count++);
        return count > 1;
      });
      if (multiple && how !== "across") setStatus({ text: "Merging cells only keeps the upper-left value and discards other values." });
      change(mergeCells(book, s, sel.ranges, how));
    },
    unmerge: () => change(unmergeCells(book, s, sel.ranges)),
    merged: Boolean(mergeAt(sheet, sel.active)),
    cut: () => doCopy(true),
    copy: () => doCopy(false),
    paste: (how) => doPaste(how),
    pasteSpecial: () => setDialog({ kind: "pasteSpecial" }),
    painter: {
      on: Boolean(painter),
      toggle: (sticky) => (painter && !sticky ? setPainter(null) : setPainter({ clip: copyClip(book, s, lastRange(sel), false), sticky })),
    },
    insert,
    remove,
    rowHeight: () => setDialog({ kind: "size", axis: "row" }),
    autoRows: () => change(fitRows(book, engine, s, selectedLines("row"), true)),
    colWidth: () => setDialog({ kind: "size", axis: "col" }),
    autoCols: () => {
      let next = book;
      for (const c of selectedLines("col")) next = setLineSize(next, s, "col", [c], fitWidth(sheet, engine, s, c));
      change(next);
    },
    defaultWidth: () => setDialog({ kind: "size", axis: "col", standard: true }),
    hide: (axis, hidden) => {
      if (axis === "sheet") {
        if (hidden) {
          if (book.sheets.filter((x) => !x.hidden).length <= 1) return setDialog({ kind: "message", title: "Hide Sheet", text: "A workbook must contain at least one visible sheet." });
          const next = withSheet(book, s, (sh) => ({ ...sh, hidden: true }));
          const visible = next.sheets.findIndex((x) => !x.hidden);
          change({ ...next, active: visible });
        } else change({ ...book, sheets: book.sheets.map((x) => ({ ...x, hidden: undefined })) });
        return;
      }
      unhideOrHide(axis, hidden);
    },
    renameSheet: () => setRenaming(s),
    tabColor: (c) => change(withSheet(book, s, (sh) => ({ ...sh, tab: c ?? undefined })), undefined, true),
    formatCells: () => setDialog({ kind: "format" }),
    autoSum,
    fill: fillDir,
    clear: (what) => change(clearCells(book, s, sel.ranges, what)),
    sort: (d) => sortSel(d),
    customSort: openSort,
    removeDuplicates,
    find: (mode) => setDialog({ kind: "find", mode }),
    goTo: () => setDialog({ kind: "goto" }),
    selectAll: selectSpecial,
    insertFunction: (name) => {
      if (!name) return setDialog({ kind: "function" });
      const text = `=${name}(`;
      startEdit(sel.active, text, "enter", "cell", text.length);
    },
    cellStyle: (style) => change(fitAfter(applyStyle(book, s, sel.ranges, (old) => (Object.keys(style).length ? { ...old, ...style } : { format: old.format })), sel.ranges), undefined, true),
    tableStyle: applyTableStyle,
    recalc: () => setRecalc((n) => n + 1),
    showFormulas,
    toggleFormulas: () => setShowFormulas((v) => !v),
    gridlines: sheet.gridlines,
    headings: sheet.headings,
    formulaBar,
    toggleView: (what) => {
      if (what === "formulaBar") setFormulaBar((v) => !v);
      else change(withSheet(book, s, (sh) => ({ ...sh, [what]: !sh[what] })), undefined, true);
    },
    freeze,
    frozen: sheet.freeze.rows > 0 || sheet.freeze.cols > 0,
    zoom: (z) => (z === "selection" ? zoomToSelection() : setZoom(z)),
    newNote: () => setDialog({ kind: "note", pos: sel.active }),
    link: () => setDialog({ kind: "link", pos: sel.active }),
  };

  // ---- The status bar's numbers ----

  const summary = useMemo(() => {
    const multi = sel.ranges.length > 1 || rangeSize(lastRange(sel)) > 1;
    if (!multi) return null;
    let count = 0;
    let numbers = 0;
    let total = 0;
    let min = Infinity;
    let max = -Infinity;
    const seen = new Set<string>();
    for (const r of sel.ranges)
      forEachCell(sheet, normalize(r), (row, c, cell, key) => {
        if (!cell.v || seen.has(key)) return;
        seen.add(key);
        count++;
        const v = engine.get(s, row, c);
        if (typeof v === "number") {
          numbers++;
          total += v;
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
      });
    if (count < 2 && !numbers) return null;
    const fmt = activeStyle.format && !/@/.test(activeStyle.format) ? activeStyle.format : "General";
    const show = (n: number) => formatValue(n, fmt).text;
    return { count, numbers, sum: show(total), average: numbers ? show(total / numbers) : null, min: numbers ? show(min) : null, max: numbers ? show(max) : null };
  }, [sel, sheet, engine, s, activeStyle.format]);

  const circular = engine.circular.size ? [...engine.circular][0] : null;
  const circularName = (() => {
    if (!circular) return null;
    const [si, r, c] = circular.split(":").map(Number);
    return `${book.sheets[si]?.name ?? ""}!${cellName({ r, c })}`;
  })();

  const modeText = edit ? (pointing && edit.mode === "enter" ? "Point" : edit.mode === "enter" ? "Enter" : "Edit") : painter ? "Ready – click a cell to paste the formatting" : "Ready";

  // ---- Name box ----

  const [nameText, setNameText] = useState<string | null>(null);
  const L = lastRange(sel);
  const nameShown = nameText ?? (rangeSize(L) > 1 && sel.ranges.length === 1 && (sel.focus.r !== sel.anchor.r || sel.focus.c !== sel.anchor.c) && !mergeAt(sheet, sel.active) ? `${L.r2 - L.r1 + 1}R x ${L.c2 - L.c1 + 1}C` : cellName(sel.active));
  function goTo(text: string): string | null {
    const t = text.trim();
    const bang = t.lastIndexOf("!");
    const sheetName = bang >= 0 ? t.slice(0, bang).replace(/^'(.*)'$/, "$1") : null;
    const range = parseRange(bang >= 0 ? t.slice(bang + 1) : t);
    if (!range) return "Reference isn't valid.";
    const i = sheetName ? book.sheets.findIndex((x) => x.name.toLowerCase() === sheetName.toLowerCase()) : s;
    if (i < 0) return "There's no sheet with that name.";
    if (i !== s) switchSheet(i);
    setSelState({ active: { r: range.r1, c: range.c1 }, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 }, ranges: [range] });
    focusGrid();
    return null;
  }

  // ---- Sheet tabs ----

  const [dragTab, setDragTab] = useState<number | null>(null);
  const tabHandlers = (i: number) =>
    tabMenu({
      insert: () => {
        change(addSheet(book, i));
        setSelState(selAt({ r: 0, c: 0 }));
      },
      remove: () => setDialog({ kind: "deleteSheet", sheet: i }),
      rename: () => setRenaming(i),
      copy: () => change(copySheet(book, i)),
      moveLeft: i > 0 ? () => change(moveSheet(book, i, i - 1)) : undefined,
      moveRight: i < book.sheets.length - 1 ? () => change(moveSheet(book, i, i + 1)) : undefined,
      color: (c) => change(withSheet(book, i, (sh) => ({ ...sh, tab: c ?? undefined })), undefined, true),
      hide: () => {
        const next = withSheet(book, i, (sh) => ({ ...sh, hidden: true }));
        change({ ...next, active: i === s ? next.sheets.findIndex((x) => !x.hidden) : s });
      },
      unhide: book.sheets.map((x, j) => ({ x, j })).filter(({ x }) => x.hidden).map(({ x, j }) => ({ name: x.name, show: () => change({ ...withSheet(book, j, (sh) => ({ ...sh, hidden: undefined })), active: j }) })),
      canDelete: book.sheets.filter((x) => !x.hidden).length > 1,
    });

  const cellsUsed = book.sheets.reduce((n, x) => n + Object.keys(x.cells).length, 0);

  // ---- The editor in the cell ----

  const editorText = edit?.text ?? "";
  const barValue = edit ? edit.text : editTextOf(sheet, mergeAt(sheet, sel.active) ? { r: mergeAt(sheet, sel.active)!.r1, c: mergeAt(sheet, sel.active)!.c1 } : sel.active);

  const renderEditor = (rect: { x: number; y: number; w: number; h: number }, style: CellStyle) => {
    if (!edit || edit.sheet !== s) return null;
    const z = zoom / 100;
    const font = `${style.italic ? "italic " : ""}${style.bold ? "bold " : ""}${(((style.size ?? 11) * 4) / 3) * z}px "${style.font ?? "Calibri"}", Carlito, Calibri, Arial, sans-serif`;
    const lines = editorText.split("\n");
    const longest = Math.max(...lines.map((l) => l.length));
    const width = Math.max(rect.w, Math.min(800, longest * 7.5 * z + 16));
    const height = Math.max(rect.h, lines.length * (((style.size ?? 11) * 4) / 3) * z * 1.25 + 4);
    return (
      <div className="absolute z-20" style={{ left: rect.x - 1, top: rect.y - 1 }}>
        <textarea
          ref={cellInput}
          aria-label={`Edit ${cellName(edit.pos)}`}
          value={editorText}
          spellCheck={false}
          onChange={(e) => {
            const at = e.target.selectionStart ?? e.target.value.length;
            caret.current = at;
            setCaretPos(at);
            setSuggestAt(0);
            setEdit((x) => (x ? { ...x, text: e.target.value, point: null } : x));
          }}
          onSelect={(e) => {
            caret.current = e.currentTarget.selectionStart ?? 0;
            setCaretPos(caret.current);
          }}
          onKeyDown={onEditorKey}
          onFocus={() => setEdit((x) => (x && x.where !== "cell" ? { ...x, where: "cell" } : x))}
          className="block resize-none overflow-hidden border-2 bg-white px-[2px] text-black outline-none"
          style={{
            width: width + 2,
            height: height + 2,
            font,
            lineHeight: 1.2,
            borderColor: ACCENT,
            color: style.color ?? "#000",
            background: style.fill ?? "#fff",
            textAlign: style.align === "center" ? "center" : style.align === "right" ? "right" : "left",
          }}
        />
        {edit.where === "cell" && <EditorHelp />}
      </div>
    );
  };

  /** The function list and argument hint under the editor. */
  function EditorHelp() {
    if (suggestions.length)
      return (
        <div role="listbox" aria-label="Functions" className="menu-pop mt-0.5 w-80 overflow-hidden rounded-md bg-surface text-sm text-slate-800 shadow-xl ring-1 ring-black/10">
          {suggestions.map((f, i) => (
            <button
              key={f.name}
              type="button"
              role="option"
              aria-selected={i === suggestAt}
              onMouseDown={(e) => e.preventDefault()}
              onDoubleClick={() => acceptSuggestion(f.name)}
              onClick={() => setSuggestAt(i)}
              className={`flex w-full flex-col px-2 py-1 text-left ${i === suggestAt ? "bg-emerald-50" : "hover:bg-slate-50"}`}
            >
              <span className="font-mono text-xs font-semibold">{f.name}</span>
              {i === suggestAt && f.about && <span className="text-xs text-slate-500">{f.about}</span>}
            </button>
          ))}
          <p className="border-t border-slate-200 px-2 py-1 text-[11px] text-slate-500">Tab to insert · ↑↓ to choose</p>
        </div>
      );
    if (hint) {
      const args = hint.info.args.split(/,\s*/);
      return (
        <div className="mt-0.5 w-max max-w-md rounded border border-slate-300 bg-amber-50 px-2 py-0.5 text-xs text-slate-800 shadow">
          <span className="font-semibold">{hint.info.name}</span>(
          {args.map((a, i) => (
            <span key={i}>
              {i > 0 && ", "}
              <span className={i === Math.min(hint.arg, args.length - 1) || (a === "..." && hint.arg >= i) ? "font-bold" : ""}>{a}</span>
            </span>
          ))}
          )
        </div>
      );
    }
    return null;
  }

  // ---- Layout ----

  return (
    <div className="relative flex h-full flex-col bg-surface text-slate-800" onContextMenu={(e) => e.target === e.currentTarget && e.preventDefault()}>
      {/* Quick access: save, undo, redo, and the workbook's name */}
      <div className="flex h-8 shrink-0 items-center gap-1 px-2 text-white" style={{ background: ACCENT }}>
        <button type="button" title="Save (Ctrl+S)" aria-label="Save" onClick={save} className="rounded p-1 hover:bg-white/15">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
        </button>
        <button type="button" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!undoStack.current.length} onClick={undo} className="rounded p-1 hover:bg-white/15 disabled:opacity-40">
          <Undo2 size={15} />
        </button>
        <button type="button" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!redoStack.current.length} onClick={redo} className="rounded p-1 hover:bg-white/15 disabled:opacity-40">
          <Redo2 size={15} />
        </button>
        <span className="ml-2 truncate text-[13px]">
          {title}
          {dirty ? " •" : ""} <span className="opacity-70">— {path ? "Saved to Dementa Cloud" : "Not saved"}</span>
        </span>
        {busy && <span className="ml-auto text-xs opacity-80">{busy}</span>}
      </div>

      <SheetsRibbon a={actions} onFile={() => (edit && commit(null), setBackstage(true))} />

      {/* Formula bar: the Name box, ✕ ✓ fx, and what's in the active cell */}
      {formulaBar && (
        <div className="flex shrink-0 items-start gap-1 border-b border-slate-200 bg-surface px-1 py-1">
          <input
            aria-label="Name Box"
            value={nameShown}
            onFocus={(e) => {
              setNameText(cellName(sel.active));
              window.requestAnimationFrame(() => e.target.select());
            }}
            onChange={(e) => setNameText(e.target.value)}
            onBlur={() => setNameText(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const err = goTo(e.currentTarget.value);
                if (err) setStatus({ text: err, error: true });
                setNameText(null);
              }
              if (e.key === "Escape") {
                setNameText(null);
                focusGrid();
              }
            }}
            className="h-6 w-24 shrink-0 rounded-sm border border-slate-300 bg-surface px-1.5 text-xs outline-none focus:border-emerald-600 narrow:w-14 pointer-coarse:h-8"
          />
          <span className="flex h-6 shrink-0 items-center gap-0.5 px-1 text-slate-500">
            <button type="button" title="Cancel" aria-label="Cancel" disabled={!edit} onMouseDown={(e) => e.preventDefault()} onClick={cancelEdit} className="rounded p-0.5 hover:bg-slate-100 disabled:opacity-30">
              <X size={14} />
            </button>
            <button type="button" title="Enter" aria-label="Enter" disabled={!edit} onMouseDown={(e) => e.preventDefault()} onClick={() => commit(null)} className="rounded p-0.5 hover:bg-slate-100 disabled:opacity-30">
              <Check size={14} />
            </button>
            <button type="button" title="Insert Function" aria-label="Insert Function" onMouseDown={(e) => e.preventDefault()} onClick={() => setDialog({ kind: "function" })} className="rounded px-1 font-serif text-sm italic hover:bg-slate-100">
              fx
            </button>
          </span>
          <div className="relative min-w-0 flex-1">
            <textarea
              ref={barInput}
              aria-label="Formula Bar"
              value={barValue}
              spellCheck={false}
              rows={1}
              onFocus={() => {
                if (!edit) startEdit(sel.active, undefined, "edit", "bar", barInput.current?.selectionStart ?? undefined);
                else if (edit.where !== "bar") setEdit({ ...edit, where: "bar" });
              }}
              onChange={(e) => {
                const at = e.target.selectionStart ?? e.target.value.length;
                caret.current = at;
                setCaretPos(at);
                if (edit) setEdit({ ...edit, text: e.target.value, point: null, where: "bar" });
                else startEdit(sel.active, e.target.value, "edit", "bar", at);
              }}
              onSelect={(e) => {
                caret.current = e.currentTarget.selectionStart ?? 0;
                setCaretPos(caret.current);
              }}
              onKeyDown={onEditorKey}
              className={`block w-full resize-none rounded-sm border border-slate-300 bg-surface px-1.5 py-0.5 font-mono text-xs leading-5 outline-none focus:border-emerald-600 ${barTall ? "h-24" : "h-6 overflow-hidden"}`}
            />
            {edit?.where === "bar" && (
              <div className="absolute top-full left-0 z-30">
                <EditorHelp />
              </div>
            )}
          </div>
          <button type="button" title={barTall ? "Collapse Formula Bar" : "Expand Formula Bar"} aria-label={barTall ? "Collapse Formula Bar" : "Expand Formula Bar"} onClick={() => setBarTall((t) => !t)} className="mt-0.5 rounded p-0.5 text-slate-500 hover:bg-slate-100">
            {barTall ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      )}
      {problem && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-red-200 bg-red-50 px-3 py-1 text-xs text-red-700">
          {problem}
          <button type="button" onClick={() => setProblem(null)} className="ml-auto rounded px-1 hover:bg-red-100">
            OK
          </button>
        </div>
      )}

      <Grid
        sheet={sheet}
        sheetIndex={s}
        engine={engine}
        sel={sel}
        zoom={zoom / 100}
        showFormulas={showFormulas}
        editing={edit && edit.sheet === s && edit.where === "cell" ? edit.pos : null}
        renderEditor={renderEditor}
        pointing={pointing}
        onPoint={onPoint}
        marks={marks}
        copied={clip?.sheet === sheet.name ? clip.range : null}
        onBeforeSelect={() => edit && !pointing && commit(null)}
        onSelect={select}
        onSelectEnd={onSelectEnd}
        onEdit={(p) => {
          const cell = sheet.cells[cellKey(p.r, p.c)];
          if (cell?.link && !cell.v.startsWith("=")) return openLink(cell.link);
          startEdit(p, undefined, "edit");
        }}
        onFill={(source, target) => change(fitAfter(fillSeries(book, s, source, target), [target]), { ...sel, ranges: [target], anchor: { r: target.r1, c: target.c1 }, focus: { r: target.r2, c: target.c2 } })}
        onFillDouble={() => {
          // Double-clicking the fill handle fills down as far as the data next to it goes.
          const L2 = normalize(lastRange(sel));
          const side = L2.c1 > 0 && filled(L2.r2 + 1, L2.c1 - 1) ? L2.c1 - 1 : filled(L2.r2 + 1, L2.c2 + 1) ? L2.c2 + 1 : -1;
          if (side < 0) return;
          let end = L2.r2 + 1;
          while (filled(end + 1, side)) end++;
          const target = { ...L2, r2: end };
          change(fitAfter(fillSeries(book, s, L2, target), [target]), { ...sel, ranges: [target] });
        }}
        onResize={(axis, lines, size) => change(setLineSize(book, s, axis, lines, size))}
        onAutoFit={(axis, lines) => {
          if (axis === "row") return change(fitRows(withSheet(book, s, (sh) => ({ ...sh, rows: Object.fromEntries(Object.entries(sh.rows).map(([k, l]) => [k, lines.includes(Number(k)) ? { ...l, size: undefined, auto: undefined } : l])) })), engine, s, lines, true));
          let next = book;
          for (const c of lines) next = setLineSize(next, s, "col", [c], fitWidth(sheet, engine, s, c));
          change(next);
        }}
        onMenu={onGridMenu}
        onZoom={(by) => setZoom(zoom + by)}
        onMove={(from, to, copy) => {
          const clipNow = copyClip(book, s, from, !copy);
          const dest = { r1: to.r, c1: to.c, r2: to.r + from.r2 - from.r1, c2: to.c + from.c2 - from.c1 };
          const { book: next, range } = pasteClip(book, s, dest, clipNow, "all");
          change(next, { active: { r: range.r1, c: range.c1 }, anchor: { r: range.r1, c: range.c1 }, focus: { r: range.r2, c: range.c2 }, ranges: [range] });
        }}
        focusRef={(el) => (gridEl.current = el)}
        onKeyDown={onGridKey}
        onCopy={(e) => !edit && doCopy(false, e)}
        onCut={(e) => !edit && doCopy(true, e)}
        onPaste={(e) => {
          if (edit) return;
          e.preventDefault();
          doPaste("all", e.clipboardData.getData("text/plain"));
        }}
      />

      {/* Sheet tabs */}
      <div className="flex h-8 shrink-0 items-stretch border-t border-slate-200 bg-slate-50 text-xs pointer-coarse:h-10">
        <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto" role="tablist" aria-label="Sheets">
          {book.sheets.map((x, i) =>
            x.hidden ? null : renaming === i ? (
              <input
                key={x.id}
                autoFocus
                defaultValue={x.name}
                aria-label="Sheet name"
                onFocus={(e) => e.target.select()}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  const err = sheetNameProblem(book, i, name);
                  setRenaming(null);
                  if (err) setDialog({ kind: "message", title: "Rename Sheet", text: err });
                  else change(renameSheet(book, i, name), undefined, true);
                  focusGrid();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") {
                    e.currentTarget.value = x.name;
                    e.currentTarget.blur();
                  }
                }}
                className="w-28 border-x border-slate-300 bg-white px-2 outline-none"
              />
            ) : (
              <button
                key={x.id}
                role="tab"
                aria-selected={i === s}
                draggable
                onDragStart={() => setDragTab(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragTab !== null && dragTab !== i) change(moveSheet(book, dragTab, i));
                  setDragTab(null);
                }}
                onClick={() => switchSheet(i)}
                onDoubleClick={() => setRenaming(i)}
                onContextMenu={(e) => {
                  switchSheet(i);
                  setMenu(menuAt(e, tabHandlers(i)));
                }}
                className={`relative shrink-0 border-r border-slate-300 px-4 ${i === s ? "bg-white font-semibold text-emerald-800 shadow-[inset_0_-2px_0_#217346]" : "text-slate-600 hover:bg-slate-100"}`}
              >
                {x.name}
                {x.tab && <span className="absolute right-1 bottom-0.5 left-1 h-1 rounded-sm" style={{ background: x.tab }} />}
              </button>
            ),
          )}
          <button type="button" title="New sheet (Shift+F11)" aria-label="New sheet" onClick={() => change(addSheet(book))} className="shrink-0 px-2 text-slate-500 hover:bg-slate-100 hover:text-emerald-700">
            <Plus size={15} />
          </button>
        </div>
      </div>

      {/* Status bar */}
      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-slate-200 bg-surface px-3 text-xs whitespace-nowrap text-slate-600 narrow:gap-2 narrow:px-2">
        <span>{modeText}</span>
        {circularName && <span className="text-amber-700">Circular References: {circularName}</span>}
        {status && (
          <span className={`truncate ${status.error ? "text-red-600" : ""}`}>
            {status.text}
            <button type="button" aria-label="Dismiss" onClick={() => setStatus(null)} className="ml-1 rounded px-1 hover:bg-slate-100">
              ×
            </button>
          </span>
        )}
        <span className="ml-auto flex min-w-0 items-center gap-4 narrow:gap-2">
          {summary && (
            <>
              {summary.average !== null && <span className="narrow:hidden">Average: {summary.average}</span>}
              <span className="narrow:hidden">Count: {summary.count}</span>
              {summary.numbers > 0 && <span>Sum: {summary.sum}</span>}
            </>
          )}
          <label className="flex items-center gap-1.5">
            <button type="button" title="Zoom Out" aria-label="Zoom Out" onClick={() => setZoom(Math.ceil(zoom / 10) * 10 - 10)} className="rounded px-1.5 hover:bg-slate-100">
              −
            </button>
            <input type="range" min={10} max={400} value={zoom} aria-label="Zoom" onChange={(e) => setZoom(Number(e.target.value))} className="w-24 accent-emerald-700 narrow:hidden" />
            <button type="button" title="Zoom In" aria-label="Zoom In" onClick={() => setZoom(Math.floor(zoom / 10) * 10 + 10)} className="rounded px-1.5 hover:bg-slate-100">
              +
            </button>
            <select value={zoom} aria-label="Zoom level" onChange={(e) => setZoom(Number(e.target.value))} className="rounded border border-slate-300 bg-surface px-1">
              {[...new Set([...ZOOMS, zoom])]
                .sort((a, b) => a - b)
                .map((z) => (
                  <option key={z} value={z}>
                    {z}%
                  </option>
                ))}
            </select>
          </label>
        </span>
      </div>

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}

      {dialog?.kind === "format" && (
        <FormatCellsDialog
          style={activeStyle}
          sample={activeValue}
          startTab={dialog.tab}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(next) => {
            setDialog(null);
            // Only what was changed in the dialog is applied, so other cells keep the rest of their formatting.
            const changed: Partial<CellStyle> = {};
            const keys = new Set([...Object.keys(next), ...Object.keys(activeStyle)]) as Set<keyof CellStyle>;
            for (const k of keys) if (JSON.stringify(next[k]) !== JSON.stringify(activeStyle[k])) (changed as Record<string, unknown>)[k] = next[k];
            styleSel(changed);
            focusGrid();
          }}
        />
      )}
      {dialog?.kind === "size" && (
        <SizeDialog
          title={dialog.standard ? "Standard Width" : dialog.axis === "col" ? "Column Width" : "Row Height"}
          label={dialog.standard ? "Standard column width:" : dialog.axis === "col" ? "Column width:" : "Row height:"}
          value={dialog.axis === "col" ? (sheet.cols[sel.active.c]?.size ?? DEFAULT_COL_WIDTH) / 7 : (sheet.rows[sel.active.r]?.size ?? DEFAULT_ROW_HEIGHT) * 0.75}
          max={dialog.axis === "col" ? 255 : 409}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(v) => {
            const px = Math.round(dialog.axis === "col" ? v * 7 : v / 0.75);
            setDialog(null);
            if (dialog.standard) {
              const used = Object.keys(sheet.cols).map(Number);
              const all = Array.from({ length: Math.max(usedExtent(sheet).cols + 30, 50) }, (_, i) => i).filter((c) => !used.includes(c) || sheet.cols[c].size === undefined);
              change(setLineSize(book, s, "col", all, px === DEFAULT_COL_WIDTH ? undefined : px));
            } else change(setLineSize(book, s, dialog.axis, selectedLines(dialog.axis), px));
            focusGrid();
          }}
        />
      )}
      {(dialog?.kind === "insert" || dialog?.kind === "delete") && (
        <InsertDeleteDialog
          mode={dialog.kind}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(choice) => {
            setDialog(null);
            const R = normalize(lastRange(sel));
            if (choice === "row") (dialog.kind === "insert" ? insert : remove)("rows");
            else if (choice === "col") (dialog.kind === "insert" ? insert : remove)("cols");
            else change(shiftCells(book, s, R, dialog.kind === "insert" ? (choice as "right" | "down") : ((choice as string) === "left" ? "left" : "up")));
            focusGrid();
          }}
        />
      )}
      {dialog?.kind === "pasteSpecial" && <PasteSpecialDialog onCancel={() => (setDialog(null), focusGrid())} onOk={(how) => (setDialog(null), doPaste(how), focusGrid())} />}
      {dialog?.kind === "goto" && (
        <GoToDialog
          error={dialog.error}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(text) => {
            const err = goTo(text);
            if (err) setDialog({ kind: "goto", error: err });
            else setDialog(null);
          }}
        />
      )}
      {dialog?.kind === "find" && (
        <FindReplace
          mode={dialog.mode}
          message={findMessage}
          onClose={() => (setDialog(null), setFindMessage(null), focusGrid())}
          onFindNext={findNext}
          onFindAll={(o) =>
            cellsToSearch(o).map((h) => ({
              label: `${book.sheets[h.s].name}!${cellName(h)}  ${valueText(engine.get(h.s, h.r, h.c))}`,
              go: () => {
                if (h.s !== s) switchSheet(h.s);
                selectAt({ r: h.r, c: h.c });
              },
            }))
          }
          onReplace={(o) => replaceIn(o, false)}
          onReplaceAll={(o) => replaceIn(o, true)}
        />
      )}
      {dialog?.kind === "sort" && (
        <SortDialog
          range={dialog.range}
          hasHeader={dialog.header}
          headers={(c) => valueText(engine.get(s, dialog.range.r1, c))}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(keys, header) => {
            setDialog(null);
            change(sortRange(book, s, dialog.range, keys, header), { ...sel, ranges: [dialog.range] });
            focusGrid();
          }}
        />
      )}
      {dialog?.kind === "note" && (
        <TextDialog
          title={`Note on ${cellName(dialog.pos)}`}
          label="Note"
          multiline
          value={sheet.cells[cellKey(dialog.pos.r, dialog.pos.c)]?.note ?? ""}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(text) => {
            const p = dialog.pos;
            setDialog(null);
            change(withSheet(book, s, (sh) => {
              const key = cellKey(p.r, p.c);
              const cells = { ...sh.cells };
              const cell = { ...cells[key], v: cells[key]?.v ?? "", note: text.trim() ? text : undefined };
              if (!cell.v && !cell.s && !cell.note && !cell.link) delete cells[key];
              else cells[key] = cell;
              return { ...sh, cells };
            }));
            focusGrid();
          }}
        />
      )}
      {dialog?.kind === "link" && (
        <LinkDialog
          text={valueText(engine.get(s, dialog.pos.r, dialog.pos.c))}
          address={sheet.cells[cellKey(dialog.pos.r, dialog.pos.c)]?.link ?? ""}
          onRemove={sheet.cells[cellKey(dialog.pos.r, dialog.pos.c)]?.link ? () => (setDialog(null), change(clearCells(book, s, [rangeOf(dialog.pos)], "links"))) : undefined}
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(text, address) => {
            const p = dialog.pos;
            setDialog(null);
            let next = withSheet(book, s, (sh) => {
              const key = cellKey(p.r, p.c);
              return { ...sh, cells: { ...sh.cells, [key]: { ...sh.cells[key], v: sh.cells[key]?.v ?? "", link: address.trim() } } };
            });
            const old = sheet.cells[cellKey(p.r, p.c)];
            if (!old?.v.startsWith("=")) next = setInput(next, s, p, text || address);
            // Links look like links: blue and underlined, as Excel's Hyperlink style.
            next = applyStyle(next, s, [rangeOf(p)], { color: "#0563c1", underline: "single" });
            change(next);
            focusGrid();
          }}
        />
      )}
      {dialog?.kind === "deleteSheet" && (
        <ConfirmDialog
          title="Delete Sheet"
          text={`“${book.sheets[dialog.sheet].name}” will be deleted, with everything on it. Formulas that use it will show #REF!.`}
          okLabel="Delete"
          onCancel={() => setDialog(null)}
          onOk={() => {
            const i = dialog.sheet;
            setDialog(null);
            change(deleteSheet(book, i));
            setSelState(selAt({ r: 0, c: 0 }));
          }}
        />
      )}
      {dialog?.kind === "message" && (
        <Modal title={dialog.title} onCancel={() => (setDialog(null), focusGrid())} onOk={() => (setDialog(null), focusGrid())}>
          <p>{dialog.text}</p>
        </Modal>
      )}
      {dialog?.kind === "function" && (
        <InsertFunctionDialog
          onCancel={() => (setDialog(null), focusGrid())}
          onOk={(name) => {
            setDialog(null);
            const text = edit?.text.startsWith("=") ? `${edit.text.slice(0, caret.current)}${name}(${edit.text.slice(caret.current)}` : `=${name}(`;
            startEdit(sel.active, text, "enter", "cell", edit ? caret.current + name.length + 1 : text.length);
          }}
        />
      )}

      {backstage && (
        <SheetsBackstage
          title={title}
          path={path}
          dirty={dirty}
          sheets={book.sheets.length}
          cells={cellsUsed}
          onClose={() => (setBackstage(false), focusGrid())}
          onNew={() => (setBackstage(false), guard(startNew))}
          onOpen={() => (setBackstage(false), guard(() => setFileDialog({ mode: "open", ext: ".xlsx" })))}
          onSave={() => (setBackstage(false), save())}
          onSaveAs={(kind) => (setBackstage(false), setFileDialog({ mode: "save", ext: kind === "csv" ? ".csv" : ".xlsx" }))}
          onDownload={(kind) => (setBackstage(false), void download(kind))}
        />
      )}
      {fileDialog && (
        <SheetsFileDialog
          mode={fileDialog.mode}
          extension={fileDialog.ext}
          folder={path ? parentPath(path) : "Documents"}
          name={title === UNTITLED ? "" : title}
          onCancel={() => {
            afterSave.current = null;
            setFileDialog(null);
          }}
          onPick={(target) => {
            const mode = fileDialog.mode;
            setFileDialog(null);
            if (mode === "open") load(target);
            else writeTo(target);
          }}
          onComputerFile={(file) => {
            setFileDialog(null);
            load(file);
          }}
        />
      )}
      {ask && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
          <div role="alertdialog" aria-label="Save changes?" className="menu-pop w-[min(420px,100%)] rounded-xl bg-surface p-5 shadow-2xl ring-1 ring-black/10">
            <h2 className="text-lg font-semibold">Want to save your changes to “{title}”?</h2>
            <p className="mt-1 text-sm text-slate-600">If you don&apos;t save, your changes will be lost.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setAsk(null)} className="rounded-lg px-4 py-1.5 text-sm hover:bg-slate-100">
                Cancel
              </button>
              <button
                onClick={() => {
                  setAsk(null);
                  ask.then();
                }}
                className="rounded-lg px-4 py-1.5 text-sm hover:bg-slate-100"
              >
                Don&apos;t Save
              </button>
              <button
                autoFocus
                onClick={() => {
                  afterSave.current = ask.then;
                  setAsk(null);
                  save();
                }}
                className="rounded-lg px-4 py-1.5 text-sm font-medium text-white"
                style={{ background: ACCENT }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Excel's Insert Function: search, or pick a category, then a function. */
function InsertFunctionDialog({ onCancel, onOk }: { onCancel: () => void; onOk: (name: string) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | "All" | "Most Recently Used">("Most Recently Used");
  const recent = ["SUM", "AVERAGE", "IF", "COUNT", "MAX", "VLOOKUP", "XLOOKUP", "SUMIF", "ROUND", "CONCAT"];
  const list = query.trim()
    ? CATALOG.filter((f) => f.name.includes(query.trim().toUpperCase()) || f.about.toLowerCase().includes(query.trim().toLowerCase()))
    : category === "All"
      ? [...CATALOG].sort((a, b) => a.name.localeCompare(b.name))
      : category === "Most Recently Used"
        ? recent.map((n) => functionInfo(n)!).filter(Boolean)
        : CATALOG.filter((f) => f.category === category);
  const [picked, setPicked] = useState<string>(list[0]?.name ?? "SUM");
  const info = functionInfo(picked);
  return (
    <Modal title="Insert Function" onCancel={onCancel} onOk={() => info && onOk(info.name)} okDisabled={!info} width={520}>
      <label className="flex flex-col gap-1">
        Search for a function:
        <input data-autofocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type a short description of what you want to do" className="rounded border border-slate-300 bg-surface px-2 py-1 outline-none focus:border-emerald-600" />
      </label>
      <label className="mt-3 flex items-center gap-2">
        Or select a category:
        <select value={category} onChange={(e) => setCategory(e.target.value as Category)} disabled={Boolean(query.trim())} className="rounded border border-slate-300 bg-surface px-2 py-1">
          <option>Most Recently Used</option>
          <option>All</option>
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <div role="listbox" aria-label="Functions" className="mt-3 h-44 overflow-y-auto rounded border border-slate-300">
        {list.map((f) => (
          <button key={f.name} type="button" role="option" aria-selected={picked === f.name} onClick={() => setPicked(f.name)} onDoubleClick={() => onOk(f.name)} className={`block w-full px-2 py-0.5 text-left font-mono text-xs ${picked === f.name ? "bg-emerald-700 text-white" : "hover:bg-slate-100"}`}>
            {f.name}
          </button>
        ))}
        {!list.length && <p className="px-2 py-1 text-slate-500">No functions match.</p>}
      </div>
      {info && (
        <div className="mt-3">
          <p className="font-mono text-xs font-semibold">
            {info.name}({info.args})
          </p>
          <p className="mt-1 text-slate-600">{info.about}</p>
        </div>
      )}
    </Modal>
  );
}

