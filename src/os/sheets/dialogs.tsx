"use client";

// Sheets' dialog boxes, laid out like Excel's: Format Cells, Column Width, Insert and Delete,
// Paste Special, Find and Replace, Go To, Sort, notes and links.

import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { colName, type Range } from "./address";
import { formatValue, FORMATS, type Scalar } from "./format";
import { DEFAULT_FONT, DEFAULT_SIZE, type BorderLine, type BorderStyle, type Borders, type CellStyle } from "./model";
import type { PasteHow, SortKey } from "./ops";
import { ColourPicker } from "../docs/ribbon/ColourPicker";
import { ACCENT } from "./Grid";

export const SHEET_FONTS = ["Calibri", "Aptos", "Arial", "Cambria", "Candara", "Consolas", "Courier New", "Georgia", "Segoe UI", "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana"];
export const SHEET_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

/** A dialog box in the middle of the Sheets window. Enter is OK, Escape is Cancel. */
export function Modal(p: { title: string; children: ReactNode; onCancel: () => void; onOk?: () => void; okLabel?: string; width?: number; footer?: ReactNode; okDisabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>("[data-autofocus], input, select, button:not([aria-label='Close'])");
    first?.focus();
    if (first instanceof HTMLInputElement) first.select();
  }, []);
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/25 p-4" onMouseDown={(e) => e.target === e.currentTarget && p.onCancel()}>
      <div
        ref={ref}
        role="dialog"
        aria-label={p.title}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") p.onCancel();
          if (e.key === "Enter" && p.onOk && !p.okDisabled && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
            e.preventDefault();
            p.onOk();
          }
        }}
        className="menu-pop flex max-h-full flex-col rounded-xl bg-surface text-sm text-slate-800 shadow-2xl ring-1 ring-black/10"
        style={{ width: `min(${p.width ?? 360}px, 100%)` }}
      >
        <div className="flex h-9 shrink-0 items-center border-b border-slate-200 pr-1 pl-4 font-medium">
          <span className="flex-1">{p.title}</span>
          <button type="button" aria-label="Close" title="Close" onClick={p.onCancel} className="rounded p-1.5 hover:bg-slate-100">
            <X size={15} />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto p-4">{p.children}</div>
        {(p.onOk || p.footer) && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-200 px-4 py-2.5">
            {p.footer}
            {p.onOk && (
              <>
                <button type="button" onClick={p.onCancel} className="rounded-lg px-4 py-1.5 hover:bg-slate-100">
                  Cancel
                </button>
                <button type="button" disabled={p.okDisabled} onClick={p.onOk} className="rounded-lg px-4 py-1.5 font-medium text-white disabled:opacity-40" style={{ background: ACCENT }}>
                  {p.okLabel ?? "OK"}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const field = "rounded border border-slate-300 bg-surface px-2 py-1 outline-none focus:border-emerald-600";

/** Column Width (in characters, like Excel) or Row Height (in points). */
export function SizeDialog(p: { title: string; label: string; value: number; onCancel: () => void; onOk: (value: number) => void; max: number }) {
  const [text, setText] = useState(String(Math.round(p.value * 100) / 100));
  const n = Number(text);
  const ok = text.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= p.max;
  return (
    <Modal title={p.title} onCancel={p.onCancel} onOk={() => ok && p.onOk(n)} okDisabled={!ok} width={300}>
      <label className="flex items-center gap-3">
        {p.label}
        <input value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" className={`${field} w-24`} />
      </label>
      {!ok && <p className="mt-2 text-xs text-red-600">Type a number from 0 to {p.max}.</p>}
    </Modal>
  );
}

export type InsertChoice = "right" | "down" | "row" | "col";

export function InsertDeleteDialog(p: { mode: "insert" | "delete"; onCancel: () => void; onOk: (choice: InsertChoice) => void }) {
  const [choice, setChoice] = useState<InsertChoice>(p.mode === "insert" ? "down" : "up" as InsertChoice);
  const options: [InsertChoice | "up" | "left", string][] =
    p.mode === "insert"
      ? [
          ["right", "Shift cells right"],
          ["down", "Shift cells down"],
          ["row", "Entire row"],
          ["col", "Entire column"],
        ]
      : [
          ["left", "Shift cells left"],
          ["up", "Shift cells up"],
          ["row", "Entire row"],
          ["col", "Entire column"],
        ];
  return (
    <Modal title={p.mode === "insert" ? "Insert" : "Delete"} onCancel={p.onCancel} onOk={() => p.onOk(choice)} width={280}>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-slate-600">{p.mode === "insert" ? "Insert" : "Delete"}</legend>
        {options.map(([id, label]) => (
          <label key={id} className="flex items-center gap-2">
            <input type="radio" name="shift" checked={choice === id} onChange={() => setChoice(id as InsertChoice)} />
            {label}
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}

export function PasteSpecialDialog(p: { onCancel: () => void; onOk: (how: PasteHow) => void }) {
  const [how, setHow] = useState<PasteHow>("all");
  const [transpose, setTranspose] = useState(false);
  const options: [PasteHow, string][] = [
    ["all", "All"],
    ["formulas", "Formulas"],
    ["values", "Values"],
    ["formats", "Formats"],
    ["noBorders", "All except borders"],
    ["widths", "Column widths"],
  ];
  return (
    <Modal title="Paste Special" onCancel={p.onCancel} onOk={() => p.onOk(transpose ? "transpose" : how)} width={320}>
      <fieldset className="grid grid-cols-2 gap-2">
        <legend className="mb-2 text-slate-600">Paste</legend>
        {options.map(([id, label]) => (
          <label key={id} className="flex items-center gap-2">
            <input type="radio" name="paste" checked={how === id} onChange={() => setHow(id)} />
            {label}
          </label>
        ))}
      </fieldset>
      <label className="mt-4 flex items-center gap-2">
        <input type="checkbox" checked={transpose} onChange={(e) => setTranspose(e.target.checked)} />
        Transpose (rows become columns)
      </label>
    </Modal>
  );
}

export function GoToDialog(p: { onCancel: () => void; onOk: (text: string) => void; error?: string }) {
  const [text, setText] = useState("");
  return (
    <Modal title="Go To" onCancel={p.onCancel} onOk={() => p.onOk(text)} okDisabled={!text.trim()} width={320}>
      <label className="flex flex-col gap-1.5">
        Reference (for example B12, A1:C20 or Sheet2!A1)
        <input value={text} onChange={(e) => setText(e.target.value)} className={field} />
      </label>
      {p.error && <p className="mt-2 text-xs text-red-600">{p.error}</p>}
    </Modal>
  );
}

export interface FindOptions {
  find: string;
  replace: string;
  matchCase: boolean;
  entireCell: boolean;
  workbook: boolean;
  lookIn: "formulas" | "values";
}

export function FindReplace(p: {
  mode: "find" | "replace";
  onClose: () => void;
  onFindNext: (o: FindOptions) => void;
  onFindAll: (o: FindOptions) => { label: string; go: () => void }[];
  onReplace: (o: FindOptions) => void;
  onReplaceAll: (o: FindOptions) => void;
  message: string | null;
}) {
  const [mode, setMode] = useState(p.mode);
  const [o, setO] = useState<FindOptions>({ find: "", replace: "", matchCase: false, entireCell: false, workbook: false, lookIn: "formulas" });
  const [results, setResults] = useState<{ label: string; go: () => void }[] | null>(null);
  useEffect(() => setMode(p.mode), [p.mode]);
  const set = (patch: Partial<FindOptions>) => setO((x) => ({ ...x, ...patch }));
  const btn = "rounded-lg border border-slate-300 px-3 py-1 hover:bg-slate-100 disabled:opacity-40";
  return (
    <Modal title="Find and Replace" onCancel={p.onClose} width={460}>
      <div className="mb-3 flex gap-1 border-b border-slate-200">
        {(["find", "replace"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)} className={`-mb-px border-b-2 px-3 py-1.5 ${mode === m ? "border-emerald-700 font-medium text-emerald-800" : "border-transparent text-slate-600"}`}>
            {m === "find" ? "Find" : "Replace"}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
        <label htmlFor="find-what">Find what:</label>
        <input
          id="find-what"
          data-autofocus
          value={o.find}
          onChange={(e) => set({ find: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              p.onFindNext(o);
            }
          }}
          className={field}
        />
        {mode === "replace" && (
          <>
            <label htmlFor="replace-with">Replace with:</label>
            <input id="replace-with" value={o.replace} onChange={(e) => set({ replace: e.target.value })} className={field} />
          </>
        )}
        <span>Within:</span>
        <select value={o.workbook ? "workbook" : "sheet"} onChange={(e) => set({ workbook: e.target.value === "workbook" })} className={`${field} w-32`}>
          <option value="sheet">Sheet</option>
          <option value="workbook">Workbook</option>
        </select>
        {mode === "find" && (
          <>
            <span>Look in:</span>
            <select value={o.lookIn} onChange={(e) => set({ lookIn: e.target.value as FindOptions["lookIn"] })} className={`${field} w-32`}>
              <option value="formulas">Formulas</option>
              <option value="values">Values</option>
            </select>
          </>
        )}
      </div>
      <div className="mt-3 flex gap-4">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={o.matchCase} onChange={(e) => set({ matchCase: e.target.checked })} /> Match case
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={o.entireCell} onChange={(e) => set({ entireCell: e.target.checked })} /> Match entire cell contents
        </label>
      </div>
      {p.message && <p className="mt-3 text-slate-600">{p.message}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {mode === "replace" && (
          <>
            <button type="button" className={btn} disabled={!o.find} onClick={() => p.onReplaceAll(o)}>
              Replace All
            </button>
            <button type="button" className={btn} disabled={!o.find} onClick={() => p.onReplace(o)}>
              Replace
            </button>
          </>
        )}
        <button type="button" className={btn} disabled={!o.find} onClick={() => setResults(p.onFindAll(o))}>
          Find All
        </button>
        <button type="button" className={`${btn} border-emerald-700 text-emerald-800`} disabled={!o.find} onClick={() => p.onFindNext(o)}>
          Find Next
        </button>
      </div>
      {results && (
        <div className="mt-3 max-h-40 overflow-y-auto rounded border border-slate-200">
          {results.length ? (
            results.map((r, i) => (
              <button key={i} type="button" onClick={r.go} className="block w-full px-2 py-1 text-left font-mono text-xs hover:bg-slate-100">
                {r.label}
              </button>
            ))
          ) : (
            <p className="px-2 py-1.5 text-slate-500">Nothing found.</p>
          )}
          {results.length > 0 && <p className="border-t border-slate-200 px-2 py-1 text-xs text-slate-500">{results.length} cell(s) found</p>}
        </div>
      )}
    </Modal>
  );
}

export function TextDialog(p: { title: string; label: string; value: string; multiline?: boolean; onCancel: () => void; onOk: (text: string) => void; okLabel?: string; extra?: ReactNode }) {
  const [text, setText] = useState(p.value);
  return (
    <Modal title={p.title} onCancel={p.onCancel} onOk={() => p.onOk(text)} okLabel={p.okLabel} width={380}>
      <label className="flex flex-col gap-1.5">
        {p.label}
        {p.multiline ? (
          <textarea data-autofocus value={text} onChange={(e) => setText(e.target.value)} rows={5} className={`${field} resize-y`} />
        ) : (
          <input value={text} onChange={(e) => setText(e.target.value)} className={field} />
        )}
      </label>
      {p.extra}
    </Modal>
  );
}

export function LinkDialog(p: { text: string; address: string; onCancel: () => void; onOk: (text: string, address: string) => void; onRemove?: () => void }) {
  const [text, setText] = useState(p.text);
  const [address, setAddress] = useState(p.address);
  return (
    <Modal
      title="Insert Hyperlink"
      onCancel={p.onCancel}
      onOk={() => p.onOk(text, address)}
      okDisabled={!address.trim()}
      width={420}
      footer={
        p.onRemove && (
          <button type="button" onClick={p.onRemove} className="mr-auto rounded-lg px-3 py-1.5 text-red-600 hover:bg-red-50">
            Remove Link
          </button>
        )
      }
    >
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
        <label htmlFor="link-text">Text to display:</label>
        <input id="link-text" value={text} onChange={(e) => setText(e.target.value)} className={field} />
        <label htmlFor="link-address">Address:</label>
        <input id="link-address" data-autofocus value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://… or Sheet2!A1" className={field} />
      </div>
    </Modal>
  );
}

export function ConfirmDialog(p: { title: string; text: string; okLabel: string; onCancel: () => void; onOk: () => void }) {
  return (
    <Modal title={p.title} onCancel={p.onCancel} onOk={p.onOk} okLabel={p.okLabel} width={380}>
      <p>{p.text}</p>
    </Modal>
  );
}

/** Sort: one or more columns to sort by, each A to Z or Z to A. */
export function SortDialog(p: { range: Range; headers: (c: number) => string; hasHeader: boolean; onCancel: () => void; onOk: (keys: SortKey[], hasHeader: boolean) => void }) {
  const [header, setHeader] = useState(p.hasHeader);
  const [keys, setKeys] = useState<SortKey[]>([{ index: p.range.c1, descending: false }]);
  const cols = Array.from({ length: p.range.c2 - p.range.c1 + 1 }, (_, i) => p.range.c1 + i);
  const name = (c: number) => (header ? p.headers(c) || `Column ${colName(c)}` : `Column ${colName(c)}`);
  return (
    <Modal title="Sort" onCancel={p.onCancel} onOk={() => p.onOk(keys, header)} width={480}>
      <div className="mb-3 flex items-center gap-2">
        <button type="button" onClick={() => setKeys((k) => [...k, { index: p.range.c1, descending: false }])} className="rounded-lg border border-slate-300 px-3 py-1 hover:bg-slate-100">
          + Add Level
        </button>
        <button type="button" disabled={keys.length < 2} onClick={() => setKeys((k) => k.slice(0, -1))} className="rounded-lg border border-slate-300 px-3 py-1 hover:bg-slate-100 disabled:opacity-40">
          Delete Level
        </button>
        <label className="ml-auto flex items-center gap-2">
          <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> My data has headers
        </label>
      </div>
      <div className="grid grid-cols-[auto_1fr_10rem] items-center gap-2">
        <span className="text-slate-500" />
        <span className="text-slate-500">Column</span>
        <span className="text-slate-500">Order</span>
        {keys.map((k, i) => (
          <SortRow key={i} label={i === 0 ? "Sort by" : "Then by"} k={k} cols={cols} name={name} onChange={(next) => setKeys((all) => all.map((x, j) => (j === i ? next : x)))} />
        ))}
      </div>
    </Modal>
  );
}

function SortRow({ label, k, cols, name, onChange }: { label: string; k: SortKey; cols: number[]; name: (c: number) => string; onChange: (k: SortKey) => void }) {
  return (
    <>
      <span>{label}</span>
      <select value={k.index} onChange={(e) => onChange({ ...k, index: Number(e.target.value) })} className={field}>
        {cols.map((c) => (
          <option key={c} value={c}>
            {name(c)}
          </option>
        ))}
      </select>
      <select value={k.descending ? "desc" : "asc"} onChange={(e) => onChange({ ...k, descending: e.target.value === "desc" })} className={field}>
        <option value="asc">A to Z / Smallest to Largest</option>
        <option value="desc">Z to A / Largest to Smallest</option>
      </select>
    </>
  );
}

// ---- Format Cells ----

type FormatTab = "number" | "alignment" | "font" | "border" | "fill";

const CATEGORIES: { id: string; name: string; codes: string[] }[] = [
  { id: "general", name: "General", codes: ["General"] },
  { id: "number", name: "Number", codes: ["0", "0.00", "#,##0", "#,##0.00", "#,##0.00_);(#,##0.00)", "#,##0.00_);[Red](#,##0.00)"] },
  { id: "currency", name: "Currency", codes: ["$#,##0.00", "$#,##0.00_);($#,##0.00)", "$#,##0.00_);[Red]($#,##0.00)", "$#,##0", "€#,##0.00", "£#,##0.00"] },
  { id: "accounting", name: "Accounting", codes: [FORMATS.accounting, '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)'] },
  { id: "date", name: "Date", codes: ["m/d/yyyy", "dddd, mmmm d, yyyy", "m/d/yy", "mm/dd/yy", "d-mmm", "d-mmm-yy", "mmm-yy", "mmmm d, yyyy", "yyyy-mm-dd", "m/d/yyyy h:mm"] },
  { id: "time", name: "Time", codes: ["h:mm:ss AM/PM", "h:mm AM/PM", "h:mm", "h:mm:ss", "[h]:mm:ss", "mm:ss.0"] },
  { id: "percentage", name: "Percentage", codes: ["0%", "0.0%", "0.00%"] },
  { id: "fraction", name: "Fraction", codes: ["# ?/?", "# ??/??", "# ?/2", "# ?/4", "# ?/8", "# ?/16"] },
  { id: "scientific", name: "Scientific", codes: ["0.00E+00", "0.0E+00", "##0.0E+0"] },
  { id: "text", name: "Text", codes: ["@"] },
  { id: "special", name: "Special", codes: ["00000", "00000-0000", "[<=9999999]###-####;(###) ###-####", "000-00-0000"] },
  { id: "custom", name: "Custom", codes: [] },
];

function categoryOf(code: string): string {
  if (!code || code === "General") return "general";
  return CATEGORIES.find((c) => c.codes.includes(code))?.id ?? "custom";
}

const BORDER_LINES: { style: BorderStyle; label: string }[] = [
  { style: "thin", label: "Thin" },
  { style: "medium", label: "Medium" },
  { style: "thick", label: "Thick" },
  { style: "dashed", label: "Dashed" },
  { style: "dotted", label: "Dotted" },
  { style: "double", label: "Double" },
];

export function FormatCellsDialog(p: { style: CellStyle; sample: Scalar; startTab?: FormatTab; onCancel: () => void; onOk: (style: CellStyle) => void }) {
  const [tab, setTab] = useState<FormatTab>(p.startTab ?? "number");
  const [s, setS] = useState<CellStyle>(p.style);
  const set = (patch: Partial<CellStyle>) => setS((x) => ({ ...x, ...patch }));
  const code = s.format ?? "General";
  const [cat, setCat] = useState(categoryOf(code));
  const [line, setLine] = useState<BorderLine>({ style: "thin", color: "#000000" });
  const category = CATEGORIES.find((c) => c.id === cat)!;
  const sample = useMemo(() => {
    const v = typeof p.sample === "number" || p.sample === null ? (p.sample ?? 1234.5) : p.sample;
    return formatValue(v, code);
  }, [p.sample, code]);
  const decimals = (/\.(0+)/.exec(code)?.[1].length ?? 0) as number;
  const setDecimals = (n: number) => {
    const d = Math.max(0, Math.min(30, n));
    const dec = d ? `.${"0".repeat(d)}` : "";
    if (cat === "number") set({ format: `${/#,##0/.test(code) ? "#,##0" : "0"}${dec}` });
    else if (cat === "currency") set({ format: `$#,##0${dec}` });
    else if (cat === "percentage") set({ format: `0${dec}%` });
    else if (cat === "scientific") set({ format: `0${dec}E+00` });
    else if (cat === "accounting") set({ format: `_($* #,##0${dec}_);_($* (#,##0${dec});_($* "-"${"?".repeat(d)}_);_(@_)` });
  };
  const b = s.borders ?? {};
  const setBorders = (next: Borders) => set({ borders: next });
  const toggleSide = (side: keyof Borders) => setBorders({ ...b, [side]: b[side] ? undefined : line });

  const tabs: [FormatTab, string][] = [
    ["number", "Number"],
    ["alignment", "Alignment"],
    ["font", "Font"],
    ["border", "Border"],
    ["fill", "Fill"],
  ];

  return (
    <Modal title="Format Cells" onCancel={p.onCancel} onOk={() => p.onOk(s)} width={600}>
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`-mb-px border-b-2 px-3 py-1.5 ${tab === id ? "border-emerald-700 font-medium text-emerald-800" : "border-transparent text-slate-600 hover:text-slate-900"}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === "number" && (
        <div className="grid h-72 grid-cols-[10rem_1fr] gap-4">
          <div className="flex flex-col">
            <span className="mb-1 text-slate-600">Category:</span>
            <div role="listbox" aria-label="Category" className="flex-1 overflow-y-auto rounded border border-slate-300">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={cat === c.id}
                  onClick={() => {
                    setCat(c.id);
                    if (c.codes[0]) set({ format: c.codes[0] === "General" ? undefined : c.codes[0] });
                  }}
                  className={`block w-full px-2 py-0.5 text-left ${cat === c.id ? "bg-emerald-700 text-white" : "hover:bg-slate-100"}`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <div>
              <span className="text-slate-600">Sample</span>
              <div className="mt-1 truncate rounded border border-slate-200 bg-slate-50 px-2 py-1" style={{ color: sample.color }}>
                {sample.text || " "}
              </div>
            </div>
            {["number", "currency", "percentage", "scientific", "accounting"].includes(cat) && (
              <label className="flex items-center gap-2">
                Decimal places:
                <input type="number" min={0} max={30} value={decimals} onChange={(e) => setDecimals(Number(e.target.value))} className={`${field} w-16`} />
              </label>
            )}
            {cat === "number" && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={/#,##0/.test(code)} onChange={(e) => set({ format: (e.target.checked ? "#,##0" : "0") + (decimals ? `.${"0".repeat(decimals)}` : "") })} />
                Use 1000 Separator (,)
              </label>
            )}
            {cat === "general" && <p className="text-slate-600">General format cells have no specific number format.</p>}
            {cat === "text" && <p className="text-slate-600">Text format cells are treated as text even when a number is in the cell. The cell is displayed exactly as entered.</p>}
            {(category.codes.length > 1 || cat === "custom") && (
              <div className="flex min-h-0 flex-1 flex-col">
                <span className="mb-1 text-slate-600">{cat === "custom" ? "Type:" : "Type:"}</span>
                {cat === "custom" && <input value={code} onChange={(e) => set({ format: e.target.value || undefined })} className={`${field} mb-1 font-mono text-xs`} />}
                <div role="listbox" aria-label="Type" className="min-h-0 flex-1 overflow-y-auto rounded border border-slate-300">
                  {(cat === "custom" ? CATEGORIES.flatMap((c) => c.codes) : category.codes).map((f) => (
                    <button key={f} type="button" role="option" aria-selected={code === f} onClick={() => set({ format: f === "General" ? undefined : f })} className={`block w-full truncate px-2 py-0.5 text-left ${cat === "custom" ? "font-mono text-xs" : ""} ${code === f ? "bg-emerald-700 text-white" : "hover:bg-slate-100"}`}>
                      {cat === "custom" ? f : formatValue(typeof p.sample === "number" ? p.sample : cat === "date" || cat === "time" ? 46095.6 : -1234.1, f).text || f}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "alignment" && (
        <div className="grid grid-cols-2 gap-6">
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-medium">Text alignment</legend>
            <label className="flex flex-col gap-1">
              Horizontal:
              <select value={s.align ?? "general"} onChange={(e) => set({ align: e.target.value === "general" ? undefined : (e.target.value as CellStyle["align"]) })} className={field}>
                <option value="general">General</option>
                <option value="left">Left (Indent)</option>
                <option value="center">Center</option>
                <option value="right">Right (Indent)</option>
                <option value="fill">Fill</option>
                <option value="justify">Justify</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              Vertical:
              <select value={s.valign ?? "bottom"} onChange={(e) => set({ valign: e.target.value === "bottom" ? undefined : (e.target.value as CellStyle["valign"]) })} className={field}>
                <option value="top">Top</option>
                <option value="middle">Center</option>
                <option value="bottom">Bottom</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              Indent:
              <input type="number" min={0} max={15} value={s.indent ?? 0} onChange={(e) => set({ indent: Number(e.target.value) || undefined })} className={`${field} w-16`} />
            </label>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-medium">Text control</legend>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={Boolean(s.wrap)} onChange={(e) => set({ wrap: e.target.checked || undefined })} /> Wrap text
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={Boolean(s.shrink)} onChange={(e) => set({ shrink: e.target.checked || undefined })} /> Shrink to fit
            </label>
            <label className="mt-3 flex items-center gap-2">
              Orientation (degrees):
              <input type="number" min={-90} max={90} value={s.rotate === 255 ? 0 : (s.rotate ?? 0)} onChange={(e) => set({ rotate: Number(e.target.value) || undefined })} className={`${field} w-20`} />
            </label>
          </fieldset>
        </div>
      )}

      {tab === "font" && (
        <div className="grid grid-cols-[1fr_9rem_6rem] gap-4">
          <label className="flex flex-col gap-1">
            Font:
            <select value={s.font ?? DEFAULT_FONT} onChange={(e) => set({ font: e.target.value === DEFAULT_FONT ? undefined : e.target.value })} className={field}>
              {SHEET_FONTS.map((f) => (
                <option key={f} value={f} style={{ fontFamily: f }}>
                  {f}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Font style:
            <select
              value={`${s.bold ? "b" : ""}${s.italic ? "i" : ""}`}
              onChange={(e) => set({ bold: e.target.value.includes("b") || undefined, italic: e.target.value.includes("i") || undefined })}
              className={field}
            >
              <option value="">Regular</option>
              <option value="i">Italic</option>
              <option value="b">Bold</option>
              <option value="bi">Bold Italic</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Size:
            <select value={s.size ?? DEFAULT_SIZE} onChange={(e) => set({ size: Number(e.target.value) === DEFAULT_SIZE ? undefined : Number(e.target.value) })} className={field}>
              {SHEET_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Underline:
            <select value={s.underline ?? "none"} onChange={(e) => set({ underline: e.target.value === "none" ? undefined : (e.target.value as CellStyle["underline"]) })} className={field}>
              <option value="none">None</option>
              <option value="single">Single</option>
              <option value="double">Double</option>
            </select>
          </label>
          <div className="flex flex-col gap-1">
            Color:
            <ColourField value={s.color} none="Automatic" onPick={(c) => set({ color: c ?? undefined })} />
          </div>
          <label className="flex items-end gap-2 pb-1.5">
            <input type="checkbox" checked={Boolean(s.strike)} onChange={(e) => set({ strike: e.target.checked || undefined })} /> Strikethrough
          </label>
          <div className="col-span-3">
            <span className="text-slate-600">Preview</span>
            <div className="mt-1 flex h-16 items-center justify-center rounded border border-slate-200 bg-white text-black">
              <span
                style={{
                  fontFamily: s.font ?? DEFAULT_FONT,
                  fontSize: `${((s.size ?? DEFAULT_SIZE) * 4) / 3}px`,
                  fontWeight: s.bold ? 700 : 400,
                  fontStyle: s.italic ? "italic" : "normal",
                  textDecoration: [s.underline ? "underline" : "", s.strike ? "line-through" : ""].join(" "),
                  textDecorationStyle: s.underline === "double" ? "double" : undefined,
                  color: s.color,
                }}
              >
                AaBbCcYyZz
              </span>
            </div>
          </div>
        </div>
      )}

      {tab === "border" && (
        <div className="grid grid-cols-[9rem_1fr] gap-5">
          <div className="flex flex-col gap-2">
            <span className="font-medium">Line</span>
            {BORDER_LINES.map((l) => (
              <button key={l.style} type="button" onClick={() => setLine({ ...line, style: l.style })} className={`flex items-center gap-2 rounded px-2 py-1 ${line.style === l.style ? "bg-emerald-50 ring-1 ring-emerald-700" : "hover:bg-slate-100"}`}>
                <span className="block w-12" style={{ borderTop: `${l.style === "thick" ? 3 : l.style === "medium" || l.style === "double" ? (l.style === "double" ? 3 : 2) : 1}px ${l.style === "thin" || l.style === "medium" || l.style === "thick" ? "solid" : l.style} #000` }} />
                <span className="text-xs">{l.label}</span>
              </button>
            ))}
            <span className="mt-2">Color:</span>
            <ColourField value={line.color} none="Automatic" onPick={(c) => setLine({ ...line, color: c ?? "#000000" })} />
          </div>
          <div className="flex flex-col gap-3">
            <div className="flex gap-2">
              <button type="button" onClick={() => setBorders({})} className="rounded-lg border border-slate-300 px-3 py-1 hover:bg-slate-100">
                None
              </button>
              <button type="button" onClick={() => setBorders({ top: line, right: line, bottom: line, left: line })} className="rounded-lg border border-slate-300 px-3 py-1 hover:bg-slate-100">
                Outline
              </button>
            </div>
            <span className="text-slate-600">Click the sides of the preview to add or remove borders.</span>
            <div className="relative mx-auto h-32 w-48 bg-white">
              <div
                className="absolute inset-3 flex items-center justify-center text-black"
                style={{
                  borderTop: b.top ? cssLine(b.top) : "1px dashed #cbd5e1",
                  borderRight: b.right ? cssLine(b.right) : "1px dashed #cbd5e1",
                  borderBottom: b.bottom ? cssLine(b.bottom) : "1px dashed #cbd5e1",
                  borderLeft: b.left ? cssLine(b.left) : "1px dashed #cbd5e1",
                }}
              >
                Text
              </div>
              {(["top", "bottom", "left", "right"] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  aria-label={`${side} border`}
                  aria-pressed={Boolean(b[side])}
                  onClick={() => toggleSide(side)}
                  className="absolute hover:bg-emerald-200/40"
                  style={side === "top" ? { left: 12, right: 12, top: 4, height: 16 } : side === "bottom" ? { left: 12, right: 12, bottom: 4, height: 16 } : side === "left" ? { top: 12, bottom: 12, left: 4, width: 16 } : { top: 12, bottom: 12, right: 4, width: 16 }}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "fill" && (
        <div className="flex gap-6">
          <div className="flex flex-col gap-2">
            <span className="font-medium">Background Color:</span>
            <ColourPicker current={s.fill} noneLabel="No Color" onPick={(c) => set({ fill: c ?? undefined })} />
          </div>
          <div className="flex flex-1 flex-col gap-1">
            <span className="text-slate-600">Sample</span>
            <div className="h-16 rounded border border-slate-200" style={{ background: s.fill ?? "#ffffff" }} />
          </div>
        </div>
      )}
    </Modal>
  );
}

const cssLine = (l: BorderLine) => `${l.style === "thick" ? 3 : l.style === "medium" ? 2 : l.style === "double" ? 3 : 1}px ${l.style === "thin" || l.style === "medium" || l.style === "thick" ? "solid" : l.style} ${l.color}`;

function ColourField({ value, none, onPick }: { value?: string; none: string; onPick: (c: string | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} className={`${field} flex w-full items-center gap-2`}>
        <span className="h-4 w-8 rounded-sm border border-slate-400" style={{ background: value ?? "#000000" }} />
        <span className="text-xs">{value ? value.toUpperCase() : none}</span>
      </button>
      {open && (
        <div className="menu-pop absolute top-full left-0 z-50 mt-1 rounded-lg bg-surface p-1.5 shadow-xl ring-1 ring-black/10">
          <ColourPicker
            current={value}
            noneLabel={none}
            onPick={(c) => {
              onPick(c);
              setOpen(false);
            }}
          />
        </div>
      )}
    </span>
  );
}
