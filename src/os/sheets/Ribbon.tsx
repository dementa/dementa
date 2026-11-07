"use client";

// Sheets' ribbon, in Excel's order: Home (Clipboard, Font, Alignment, Number, Styles, Cells,
// Editing), Formulas, Data and View. File opens the File screen instead.

import {
  AArrowDown,
  AArrowUp,
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  ArrowDownAZ,
  ArrowDownZA,
  Baseline,
  BetweenHorizontalStart,
  Bold,
  Brush,
  Calculator,
  Calendar,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clock,
  Copy,
  DollarSign,
  Eraser,
  Eye,
  Grid3x3,
  Hash,
  IndentDecrease,
  IndentIncrease,
  Italic,
  ListFilter,
  PaintBucket,
  Paintbrush,
  Percent,
  Rows3,
  Scissors,
  Search,
  Sigma,
  Snowflake,
  SquareFunction,
  Strikethrough,
  Table2,
  TableCellsMerge,
  TableProperties,
  Trash2,
  Type,
  Underline,
  WrapText,
  ZoomIn,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { ColourPicker } from "../docs/ribbon/ColourPicker";
import { Big, Divider, Group, keepFocus, MenuButton, MenuItem, Row, Split, Stack, Tool, wheelSideways } from "../docs/ribbon/parts";
import { CATALOG, CATEGORIES, type Category } from "./formula/catalog";
import { changeDecimals, formatValue, FORMATS, type Scalar } from "./format";
import { ACCENT } from "./Grid";
import { DEFAULT_FONT, DEFAULT_SIZE, type BorderLine, type CellStyle } from "./model";
import type { BorderKind, ClearWhat, PasteHow, StyleChange } from "./ops";
import { SHEET_FONTS, SHEET_SIZES } from "./dialogs";
import { CELL_STYLES, TABLE_STYLES, type TableStyle } from "./styles";

export const RIBBON_GREEN = ACCENT;

type Tab = "home" | "formulas" | "data" | "view";

const TABS: { id: Tab; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "formulas", label: "Formulas" },
  { id: "data", label: "Data" },
  { id: "view", label: "View" },
];

/** Everything the ribbon can do, provided by the Sheets window. */
export interface Actions {
  /** How the active cell looks, and what's in it. */
  style: CellStyle;
  value: Scalar;
  setStyle: (change: StyleChange) => void;
  borders: (kind: BorderKind, color?: string, style?: BorderLine["style"]) => void;
  merge: (how: "center" | "merge" | "across") => void;
  unmerge: () => void;
  merged: boolean;
  cut: () => void;
  copy: () => void;
  paste: (how?: PasteHow) => void;
  pasteSpecial: () => void;
  painter: { on: boolean; toggle: (sticky: boolean) => void };
  insert: (what: "cells" | "rows" | "cols" | "sheet") => void;
  remove: (what: "cells" | "rows" | "cols" | "sheet") => void;
  rowHeight: () => void;
  autoRows: () => void;
  colWidth: () => void;
  autoCols: () => void;
  defaultWidth: () => void;
  hide: (axis: "row" | "col" | "sheet", hidden: boolean) => void;
  renameSheet: () => void;
  tabColor: (c: string | null) => void;
  formatCells: () => void;
  autoSum: (fn: string) => void;
  fill: (dir: "down" | "right" | "up" | "left") => void;
  clear: (what: ClearWhat) => void;
  sort: (descending: boolean) => void;
  customSort: () => void;
  removeDuplicates: () => void;
  find: (mode: "find" | "replace") => void;
  goTo: () => void;
  selectAll: (kind: "formulas" | "notes" | "constants" | "blanks") => void;
  insertFunction: (name: string) => void;
  cellStyle: (style: CellStyle) => void;
  tableStyle: (style: TableStyle) => void;
  recalc: () => void;
  showFormulas: boolean;
  toggleFormulas: () => void;
  gridlines: boolean;
  headings: boolean;
  formulaBar: boolean;
  toggleView: (what: "gridlines" | "headings" | "formulaBar") => void;
  freeze: (kind: "panes" | "top" | "first" | "none") => void;
  frozen: boolean;
  zoom: (z: number | "selection") => void;
  newNote: () => void;
  link: () => void;
}

const NUMBER_FORMATS: { label: string; icon: LucideIcon; code: string }[] = [
  { label: "General", icon: Hash, code: "General" },
  { label: "Number", icon: Hash, code: FORMATS.number },
  { label: "Currency", icon: DollarSign, code: FORMATS.currency },
  { label: "Accounting", icon: DollarSign, code: FORMATS.accounting },
  { label: "Short Date", icon: Calendar, code: FORMATS.shortDate },
  { label: "Long Date", icon: Calendar, code: FORMATS.longDate },
  { label: "Time", icon: Clock, code: FORMATS.time },
  { label: "Percentage", icon: Percent, code: FORMATS.percentage },
  { label: "Fraction", icon: Hash, code: FORMATS.fraction },
  { label: "Scientific", icon: Hash, code: FORMATS.scientific },
  { label: "Text", icon: Type, code: FORMATS.text },
];

/** The name the Number box shows for a format. */
function formatName(code: string | undefined): string {
  if (!code || code === "General") return "General";
  const hit = NUMBER_FORMATS.find((f) => f.code === code);
  if (hit) return hit.label;
  if (/%/.test(code)) return "Percentage";
  if (/E\+/.test(code)) return "Scientific";
  if (/^_\(\$?\*/.test(code)) return "Accounting";
  if (/[$€£¥]/.test(code)) return "Currency";
  if (/[dmy]/i.test(code.replace(/"[^"]*"/g, "")) && !/[0#]/.test(code)) return /[hs]/i.test(code) ? "Custom" : "Date";
  if (/[hs]/i.test(code.replace(/"[^"]*"/g, "")) && !/[0#]/.test(code)) return "Time";
  if (/\?\/\?|\/\d/.test(code)) return "Fraction";
  if (code === "@") return "Text";
  if (/^[#,0.]+$/.test(code)) return "Number";
  return "Custom";
}

export function SheetsRibbon({ a, onFile }: { a: Actions; onFile: () => void }) {
  const [tab, setTab] = useState<Tab>("home");
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="shrink-0">
      <div role="tablist" aria-label="Ribbon" onWheel={wheelSideways} className="flex items-end overflow-x-auto px-1 pt-0.5 [scrollbar-width:none]" style={{ background: RIBBON_GREEN }}>
        <button onMouseDown={keepFocus} onClick={onFile} className="shrink-0 px-3 pt-1 pb-1.5 text-[13px] text-white hover:bg-white/15">
          File
        </button>
        {TABS.map((t) => {
          const selected = tab === t.id && !collapsed;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={selected}
              onMouseDown={keepFocus}
              onClick={() => {
                setTab(t.id);
                setCollapsed(false);
              }}
              className={`shrink-0 px-3 pt-1 pb-1.5 text-[13px] ${selected ? "rounded-t bg-slate-50 font-medium text-[#217346] dark:text-emerald-300" : "text-white hover:bg-white/15"}`}
            >
              {t.label}
            </button>
          );
        })}
        {collapsed && (
          <button title="Show the ribbon" aria-label="Show the ribbon" onMouseDown={keepFocus} onClick={() => setCollapsed(false)} className="mb-1 ml-auto shrink-0 rounded p-1 text-white hover:bg-white/15">
            <ChevronDown size={14} />
          </button>
        )}
      </div>
      {!collapsed && (
        <div role="toolbar" onWheel={wheelSideways} aria-label={`${tab} tools`} className="relative flex min-h-[96px] flex-wrap items-stretch gap-y-1 border-b border-slate-200 bg-slate-50 py-1.5 pr-7 pl-1 narrow:flex-nowrap narrow:overflow-x-auto narrow:overscroll-x-contain narrow:pr-0 narrow:[scrollbar-width:thin]">
          {tab === "home" ? <HomeTab a={a} /> : tab === "formulas" ? <FormulasTab a={a} /> : tab === "data" ? <DataTab a={a} /> : <ViewTab a={a} />}
          <button title="Collapse the ribbon" aria-label="Collapse the ribbon" onMouseDown={keepFocus} onClick={() => setCollapsed(true)} className="absolute right-1 bottom-1 rounded p-0.5 text-slate-500 hover:bg-slate-200 narrow:sticky narrow:right-0 narrow:ml-auto narrow:shrink-0 narrow:self-end narrow:rounded-none narrow:bg-slate-50 narrow:p-1.5 narrow:shadow-[-6px_0_6px_-4px_rgba(0,0,0,.15)]">
            <ChevronUp size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

const selectClass = "h-7 rounded border border-slate-300 bg-surface px-1 text-xs outline-none hover:border-slate-400";

/** Drawn icons for the borders menu: a square with the chosen sides dark. */
function BorderIcon({ sides, size = 16 }: { sides: string; size?: number }) {
  const s = (side: string, d: string) => <path d={d} stroke="currentColor" strokeWidth={sides.includes(side) ? 1.8 : 0.6} strokeDasharray={sides.includes(side) ? undefined : "1.5 1.5"} />;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      {s("t", "M2 2h12")}
      {s("b", "M2 14h12")}
      {s("l", "M2 2v12")}
      {s("r", "M14 2v12")}
      {s("h", "M2 8h12")}
      {s("v", "M8 2v12")}
    </svg>
  );
}

const BORDER_ITEMS: { kind: BorderKind; label: string; sides: string }[] = [
  { kind: "bottom", label: "Bottom Border", sides: "b" },
  { kind: "top", label: "Top Border", sides: "t" },
  { kind: "left", label: "Left Border", sides: "l" },
  { kind: "right", label: "Right Border", sides: "r" },
  { kind: "none", label: "No Border", sides: "" },
  { kind: "all", label: "All Borders", sides: "tblrhv" },
  { kind: "outside", label: "Outside Borders", sides: "tblr" },
  { kind: "thickOutside", label: "Thick Outside Borders", sides: "tblr" },
  { kind: "bottomDouble", label: "Bottom Double Border", sides: "b" },
  { kind: "thickBottom", label: "Thick Bottom Border", sides: "b" },
  { kind: "topBottom", label: "Top and Bottom Border", sides: "tb" },
  { kind: "topThickBottom", label: "Top and Thick Bottom Border", sides: "tb" },
  { kind: "topDoubleBottom", label: "Top and Double Bottom Border", sides: "tb" },
];

function HomeTab({ a }: { a: Actions }) {
  const s = a.style;
  const [lastBorder, setLastBorder] = useState<BorderKind>("bottom");
  const [lastFill, setLastFill] = useState("#ffff00");
  const [lastColour, setLastColour] = useState("#ff0000");
  const [lineColour, setLineColour] = useState("#000000");
  const [lineStyle, setLineStyle] = useState<BorderLine["style"]>("thin");
  const size = s.size ?? DEFAULT_SIZE;
  const bump = (up: boolean) => {
    const next = up ? (SHEET_SIZES.find((n) => n > size) ?? size + 10) : ([...SHEET_SIZES].reverse().find((n) => n < size) ?? Math.max(1, size - 1));
    a.setStyle({ size: next === DEFAULT_SIZE ? undefined : next });
  };
  const toggle = (key: "bold" | "italic" | "strike") => a.setStyle({ [key]: s[key] ? undefined : true });
  const fmtName = formatName(s.format);
  return (
    <>
      <Group label="Clipboard">
        <Split
          icon={ClipboardPaste}
          label="Paste"
          onClick={() => a.paste()}
          menu={(close) => (
            <>
              <MenuItem label="Paste" onClick={() => (close(), a.paste("all"))} hint="Ctrl+V" />
              <MenuItem label="Formulas" onClick={() => (close(), a.paste("formulas"))} />
              <MenuItem label="No Borders" onClick={() => (close(), a.paste("noBorders"))} />
              <MenuItem label="Keep Source Column Widths" onClick={() => (close(), a.paste("all"), a.paste("widths"))} />
              <MenuItem label="Transpose" onClick={() => (close(), a.paste("transpose"))} />
              <MenuItem label="Values" onClick={() => (close(), a.paste("values"))} />
              <MenuItem label="Values & Number Formatting" onClick={() => (close(), a.paste("valuesAndFormats"))} />
              <MenuItem label="Formatting" onClick={() => (close(), a.paste("formats"))} />
              <MenuItem label="Paste Special…" onClick={() => (close(), a.pasteSpecial())} hint="Ctrl+Alt+V" />
            </>
          )}
        />
        <Stack>
          <Tool icon={Scissors} label="Cut (Ctrl+X)" onClick={a.cut} />
          <Tool icon={Copy} label="Copy (Ctrl+C)" onClick={a.copy} />
          <button
            type="button"
            title="Format Painter (double-click to keep it on)"
            aria-label="Format Painter"
            aria-pressed={a.painter.on}
            onMouseDown={keepFocus}
            onClick={(e) => a.painter.toggle(e.detail === 2)}
            className={`flex h-7 w-7 items-center justify-center rounded ${a.painter.on ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-400" : "hover:bg-slate-200/70"}`}
          >
            <Paintbrush size={16} />
          </button>
        </Stack>
      </Group>
      <Divider />
      <SGroup label="Font" onMore={a.formatCells}>
        <Stack>
          <Row>
            <select title="Font" aria-label="Font" value={s.font ?? DEFAULT_FONT} onChange={(e) => a.setStyle({ font: e.target.value === DEFAULT_FONT ? undefined : e.target.value })} className={`${selectClass} w-32`}>
              {[...new Set([...SHEET_FONTS, s.font ?? DEFAULT_FONT])].map((f) => (
                <option key={f} value={f} style={{ fontFamily: f }}>
                  {f}
                </option>
              ))}
            </select>
            <select title="Font Size" aria-label="Font Size" value={size} onChange={(e) => a.setStyle({ size: Number(e.target.value) === DEFAULT_SIZE ? undefined : Number(e.target.value) })} className={`${selectClass} w-14`}>
              {[...new Set([...SHEET_SIZES, size])]
                .sort((x, y) => x - y)
                .map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
            </select>
            <Tool icon={AArrowUp} label="Increase Font Size" onClick={() => bump(true)} />
            <Tool icon={AArrowDown} label="Decrease Font Size" onClick={() => bump(false)} />
          </Row>
          <Row>
            <Tool icon={Bold} label="Bold (Ctrl+B)" active={Boolean(s.bold)} onClick={() => toggle("bold")} />
            <Tool icon={Italic} label="Italic (Ctrl+I)" active={Boolean(s.italic)} onClick={() => toggle("italic")} />
            <Split
              icon={Underline}
              label="Underline (Ctrl+U)"
              active={Boolean(s.underline)}
              onClick={() => a.setStyle({ underline: s.underline ? undefined : "single" })}
              menu={(close) => (
                <>
                  <MenuItem label="Underline" checked={s.underline === "single"} onClick={() => (close(), a.setStyle({ underline: "single" }))} />
                  <MenuItem label="Double Underline" checked={s.underline === "double"} onClick={() => (close(), a.setStyle({ underline: "double" }))} />
                </>
              )}
            />
            <Tool icon={Strikethrough} label="Strikethrough (Ctrl+5)" active={Boolean(s.strike)} onClick={() => toggle("strike")} />
            <Split
              icon={Grid3x3}
              label={BORDER_ITEMS.find((b) => b.kind === lastBorder)!.label}
              onClick={() => a.borders(lastBorder, lineColour, lineStyle)}
              menu={(close) => (
                <div className="w-64">
                  <p className="px-2 pb-1 text-xs font-semibold text-slate-500">Borders</p>
                  {BORDER_ITEMS.map((b) => (
                    <button
                      key={b.kind}
                      type="button"
                      onMouseDown={keepFocus}
                      onClick={() => {
                        close();
                        setLastBorder(b.kind);
                        a.borders(b.kind, lineColour, lineStyle);
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-slate-100"
                    >
                      <BorderIcon sides={b.sides} /> {b.label}
                    </button>
                  ))}
                  <p className="mt-2 border-t border-slate-200 px-2 pt-2 pb-1 text-xs font-semibold text-slate-500">Draw Borders</p>
                  <div className="flex items-center gap-2 px-2 py-1">
                    <span className="text-sm">Line Color</span>
                    <input type="color" value={lineColour} onChange={(e) => setLineColour(e.target.value)} className="h-6 w-10" aria-label="Line Color" />
                  </div>
                  <label className="flex items-center gap-2 px-2 py-1 text-sm">
                    Line Style
                    <select value={lineStyle} onChange={(e) => setLineStyle(e.target.value as BorderLine["style"])} className={selectClass}>
                      {["thin", "medium", "thick", "dashed", "dotted", "double"].map((x) => (
                        <option key={x} value={x}>
                          {x[0].toUpperCase() + x.slice(1)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <MenuItem label="More Borders…" onClick={() => (close(), a.formatCells())} />
                </div>
              )}
            />
            <Split
              icon={PaintBucket}
              label="Fill Color"
              colour={lastFill}
              onClick={() => a.setStyle({ fill: lastFill })}
              menu={(close) => (
                <ColourPicker
                  current={s.fill}
                  noneLabel="No Fill"
                  onPick={(c) => {
                    close();
                    if (c) setLastFill(c);
                    a.setStyle({ fill: c ?? undefined });
                  }}
                />
              )}
            />
            <Split
              icon={Baseline}
              label="Font Color"
              colour={lastColour}
              onClick={() => a.setStyle({ color: lastColour })}
              menu={(close) => (
                <ColourPicker
                  current={s.color}
                  noneLabel="Automatic"
                  onPick={(c) => {
                    close();
                    if (c) setLastColour(c);
                    a.setStyle({ color: c ?? undefined });
                  }}
                />
              )}
            />
          </Row>
        </Stack>
      </SGroup>
      <Divider />
      <SGroup label="Alignment" onMore={a.formatCells}>
        <Stack>
          <Row>
            <Tool icon={AlignVerticalJustifyStart} label="Top Align" active={s.valign === "top"} onClick={() => a.setStyle({ valign: "top" })} />
            <Tool icon={AlignVerticalJustifyCenter} label="Middle Align" active={s.valign === "middle"} onClick={() => a.setStyle({ valign: "middle" })} />
            <Tool icon={AlignVerticalJustifyEnd} label="Bottom Align" active={!s.valign || s.valign === "bottom"} onClick={() => a.setStyle({ valign: undefined })} />
            <MenuButton
              icon={RotateIcon}
              label="Orientation"
              menu={(close) => (
                <>
                  <MenuItem label="Angle Counterclockwise" checked={s.rotate === 45} onClick={() => (close(), a.setStyle({ rotate: 45 }))} />
                  <MenuItem label="Angle Clockwise" checked={s.rotate === -45} onClick={() => (close(), a.setStyle({ rotate: -45 }))} />
                  <MenuItem label="Rotate Text Up" checked={s.rotate === 90} onClick={() => (close(), a.setStyle({ rotate: 90 }))} />
                  <MenuItem label="Rotate Text Down" checked={s.rotate === -90} onClick={() => (close(), a.setStyle({ rotate: -90 }))} />
                  <MenuItem label="No Rotation" checked={!s.rotate} onClick={() => (close(), a.setStyle({ rotate: undefined }))} />
                  <MenuItem label="Format Cell Alignment…" onClick={() => (close(), a.formatCells())} />
                </>
              )}
            />
            <button
              type="button"
              title="Wrap Text"
              aria-pressed={Boolean(s.wrap)}
              onMouseDown={keepFocus}
              onClick={() => a.setStyle({ wrap: s.wrap ? undefined : true })}
              className={`flex h-7 items-center gap-1 rounded px-1 text-xs ${s.wrap ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300" : "hover:bg-slate-200/70"}`}
            >
              <WrapText size={16} /> Wrap Text
            </button>
          </Row>
          <Row>
            <Tool icon={AlignLeft} label="Align Left" active={s.align === "left"} onClick={() => a.setStyle({ align: s.align === "left" ? undefined : "left" })} />
            <Tool icon={AlignCenter} label="Center" active={s.align === "center"} onClick={() => a.setStyle({ align: s.align === "center" ? undefined : "center" })} />
            <Tool icon={AlignRight} label="Align Right" active={s.align === "right"} onClick={() => a.setStyle({ align: s.align === "right" ? undefined : "right" })} />
            <Tool icon={IndentDecrease} label="Decrease Indent" onClick={() => a.setStyle((x) => ({ ...x, indent: Math.max(0, (x.indent ?? 0) - 1) || undefined }))} />
            <Tool icon={IndentIncrease} label="Increase Indent" onClick={() => a.setStyle((x) => ({ ...x, indent: Math.min(15, (x.indent ?? 0) + 1), align: x.align === "right" ? "right" : "left" }))} />
            <span className="relative flex">
              <button
                type="button"
                title="Merge & Center"
                aria-pressed={a.merged}
                onMouseDown={keepFocus}
                onClick={() => (a.merged ? a.unmerge() : a.merge("center"))}
                className={`flex h-7 items-center gap-1 rounded-l px-1 text-xs ${a.merged ? "bg-emerald-100 text-emerald-800 ring-1 ring-emerald-300" : "hover:bg-slate-200/70"}`}
              >
                <TableCellsMerge size={16} /> Merge & Center
              </button>
              <MenuButton
                icon={() => null}
                label="Merge options"
                menu={(close) => (
                  <>
                    <MenuItem label="Merge & Center" onClick={() => (close(), a.merge("center"))} />
                    <MenuItem label="Merge Across" onClick={() => (close(), a.merge("across"))} />
                    <MenuItem label="Merge Cells" onClick={() => (close(), a.merge("merge"))} />
                    <MenuItem label="Unmerge Cells" onClick={() => (close(), a.unmerge())} />
                  </>
                )}
              />
            </span>
          </Row>
        </Stack>
      </SGroup>
      <Divider />
      <SGroup label="Number" onMore={a.formatCells}>
        <Stack>
          <MenuButton
            icon={() => <span className="w-28 truncate text-left text-xs">{fmtName}</span>}
            label="Number Format"
            title="Number Format"
            menu={(close) => (
              <div className="w-64">
                {NUMBER_FORMATS.map((f) => (
                  <button
                    key={f.label}
                    type="button"
                    onMouseDown={keepFocus}
                    onClick={() => (close(), a.setStyle({ format: f.code === "General" ? undefined : f.code }))}
                    className="flex w-full items-center gap-3 rounded px-2 py-1 text-left hover:bg-slate-100"
                  >
                    <f.icon size={18} className="shrink-0 text-slate-500" />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sm">{f.label}</span>
                      <span className="truncate text-xs text-slate-500">{a.value === null ? "" : formatValue(a.value, f.code).text}</span>
                    </span>
                  </button>
                ))}
                <MenuItem label="More Number Formats…" onClick={() => (close(), a.formatCells())} />
              </div>
            )}
          />
          <Row>
            <Split
              icon={DollarSign}
              label="Accounting Number Format"
              onClick={() => a.setStyle({ format: FORMATS.accounting })}
              menu={(close) => (
                <>
                  {[
                    ["$ English (United States)", FORMATS.accounting],
                    ["£ English (United Kingdom)", '_-[$£-809]* #,##0.00_-;-[$£-809]* #,##0.00_-;_-[$£-809]* "-"??_-;_-@_-'],
                    ["€ Euro (€ 123)", '_-[$€-x-euro2] * #,##0.00_-;-[$€-x-euro2] * #,##0.00_-;_-[$€-x-euro2] * "-"??_-;_-@_-'],
                    ["¥ Chinese", '_ [$¥-804]* #,##0.00_ ;_ [$¥-804]* -#,##0.00_ ;_ [$¥-804]* "-"??_ ;_ @_ '],
                  ].map(([label, code]) => (
                    <MenuItem key={label} label={label} onClick={() => (close(), a.setStyle({ format: code }))} />
                  ))}
                  <MenuItem label="More Accounting Formats…" onClick={() => (close(), a.formatCells())} />
                </>
              )}
            />
            <Tool icon={Percent} label="Percent Style (Ctrl+Shift+%)" onClick={() => a.setStyle({ format: "0%" })} />
            <button type="button" title="Comma Style" aria-label="Comma Style" onMouseDown={keepFocus} onClick={() => a.setStyle({ format: FORMATS.comma })} className="flex h-7 w-7 items-center justify-center rounded text-base font-bold hover:bg-slate-200/70">
              ,
            </button>
            <button type="button" title="Increase Decimal" aria-label="Increase Decimal" onMouseDown={keepFocus} onClick={() => a.setStyle((x) => ({ ...x, format: decimalsFormat(x.format, a.value, true) }))} className="flex h-7 items-center rounded px-1 text-[10px] leading-none hover:bg-slate-200/70">
              ←.0
              <br />
              .00
            </button>
            <button type="button" title="Decrease Decimal" aria-label="Decrease Decimal" onMouseDown={keepFocus} onClick={() => a.setStyle((x) => ({ ...x, format: decimalsFormat(x.format, a.value, false) }))} className="flex h-7 items-center rounded px-1 text-[10px] leading-none hover:bg-slate-200/70">
              .00
              <br />
              →.0
            </button>
          </Row>
        </Stack>
      </SGroup>
      <Divider />
      <Group label="Styles">
        <MenuButton
          icon={Table2}
          label={"Format as\nTable"}
          big
          menu={(close) => (
            <div className="w-80">
              {(["Light", "Medium", "Dark"] as const).map((band) => (
                <div key={band}>
                  <p className="px-2 pt-1 pb-1 text-xs font-semibold text-slate-500">{band}</p>
                  <div className="grid grid-cols-7 gap-1 px-2 pb-1">
                    {TABLE_STYLES.filter((t) => t.band === band).map((t) => (
                      <button key={t.name} type="button" title={t.name} onMouseDown={keepFocus} onClick={() => (close(), a.tableStyle(t))} className="rounded p-0.5 hover:ring-2 hover:ring-emerald-500">
                        <TablePreview t={t} />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        />
        <MenuButton
          icon={TableProperties}
          label={"Cell\nStyles"}
          big
          menu={(close) => (
            <div className="w-[26rem]">
              {[...new Set(CELL_STYLES.map((c) => c.group))].map((group) => (
                <div key={group}>
                  <p className="px-2 pt-1 pb-1 text-xs font-semibold text-slate-500">{group}</p>
                  <div className="grid grid-cols-4 gap-1 px-2 pb-1">
                    {CELL_STYLES.filter((c) => c.group === group).map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        onMouseDown={keepFocus}
                        onClick={() => (close(), a.cellStyle(c.style))}
                        className="truncate rounded border border-slate-200 px-1.5 py-1 text-left text-xs hover:ring-2 hover:ring-emerald-500"
                        style={{ background: c.style.fill ?? "#fff", color: c.style.color ?? "#000", fontWeight: c.style.bold ? 700 : 400, fontStyle: c.style.italic ? "italic" : undefined, fontSize: c.style.size ? Math.min(15, c.style.size) : 12, borderBottom: c.style.borders?.bottom ? `${c.style.borders.bottom.style === "thick" ? 3 : c.style.borders.bottom.style === "double" ? 3 : 1}px ${c.style.borders.bottom.style === "double" ? "double" : "solid"} ${c.style.borders.bottom.color}` : undefined }}
                      >
                        {c.name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        />
      </Group>
      <Divider />
      <Group label="Cells">
        <MenuButton
          icon={BetweenHorizontalStart}
          label="Insert"
          big
          menu={(close) => (
            <>
              <MenuItem label="Insert Cells…" onClick={() => (close(), a.insert("cells"))} hint="Ctrl+Shift++" />
              <MenuItem label="Insert Sheet Rows" onClick={() => (close(), a.insert("rows"))} />
              <MenuItem label="Insert Sheet Columns" onClick={() => (close(), a.insert("cols"))} />
              <MenuItem label="Insert Sheet" onClick={() => (close(), a.insert("sheet"))} hint="Shift+F11" />
            </>
          )}
        />
        <MenuButton
          icon={Trash2}
          label="Delete"
          big
          menu={(close) => (
            <>
              <MenuItem label="Delete Cells…" onClick={() => (close(), a.remove("cells"))} hint="Ctrl+-" />
              <MenuItem label="Delete Sheet Rows" onClick={() => (close(), a.remove("rows"))} />
              <MenuItem label="Delete Sheet Columns" onClick={() => (close(), a.remove("cols"))} />
              <MenuItem label="Delete Sheet" onClick={() => (close(), a.remove("sheet"))} />
            </>
          )}
        />
        <MenuButton
          icon={Rows3}
          label="Format"
          big
          menu={(close) => (
            <div className="w-60">
              <p className="px-2 pb-1 text-xs font-semibold text-slate-500">Cell Size</p>
              <MenuItem label="Row Height…" onClick={() => (close(), a.rowHeight())} />
              <MenuItem label="AutoFit Row Height" onClick={() => (close(), a.autoRows())} />
              <MenuItem label="Column Width…" onClick={() => (close(), a.colWidth())} />
              <MenuItem label="AutoFit Column Width" onClick={() => (close(), a.autoCols())} />
              <MenuItem label="Default Width…" onClick={() => (close(), a.defaultWidth())} />
              <p className="mt-1 border-t border-slate-200 px-2 pt-2 pb-1 text-xs font-semibold text-slate-500">Visibility</p>
              <MenuItem label="Hide Rows" onClick={() => (close(), a.hide("row", true))} hint="Ctrl+9" />
              <MenuItem label="Hide Columns" onClick={() => (close(), a.hide("col", true))} hint="Ctrl+0" />
              <MenuItem label="Hide Sheet" onClick={() => (close(), a.hide("sheet", true))} />
              <MenuItem label="Unhide Rows" onClick={() => (close(), a.hide("row", false))} />
              <MenuItem label="Unhide Columns" onClick={() => (close(), a.hide("col", false))} />
              <MenuItem label="Unhide Sheets" onClick={() => (close(), a.hide("sheet", false))} />
              <p className="mt-1 border-t border-slate-200 px-2 pt-2 pb-1 text-xs font-semibold text-slate-500">Organize Sheets</p>
              <MenuItem label="Rename Sheet" onClick={() => (close(), a.renameSheet())} />
              <TabColour a={a} close={close} />
              <p className="mt-1 border-t border-slate-200 px-2 pt-2 pb-1 text-xs font-semibold text-slate-500">Protection</p>
              <MenuItem label="Format Cells…" onClick={() => (close(), a.formatCells())} hint="Ctrl+1" />
            </div>
          )}
        />
      </Group>
      <Divider />
      <Group label="Editing">
        <Stack>
          <Split
            icon={Sigma}
            label="AutoSum (Alt+=)"
            onClick={() => a.autoSum("SUM")}
            menu={(close) => (
              <>
                {[
                  ["Sum", "SUM"],
                  ["Average", "AVERAGE"],
                  ["Count Numbers", "COUNT"],
                  ["Max", "MAX"],
                  ["Min", "MIN"],
                ].map(([label, fn]) => (
                  <MenuItem key={fn} label={label} onClick={() => (close(), a.autoSum(fn))} />
                ))}
                <MenuItem label="More Functions…" onClick={() => (close(), a.insertFunction(""))} />
              </>
            )}
          />
          <MenuButton
            icon={ArrowDownToLineIcon}
            label="Fill"
            showLabel
            menu={(close) => (
              <>
                <MenuItem label="Down" onClick={() => (close(), a.fill("down"))} hint="Ctrl+D" />
                <MenuItem label="Right" onClick={() => (close(), a.fill("right"))} hint="Ctrl+R" />
                <MenuItem label="Up" onClick={() => (close(), a.fill("up"))} />
                <MenuItem label="Left" onClick={() => (close(), a.fill("left"))} />
              </>
            )}
          />
          <MenuButton
            icon={Eraser}
            label="Clear"
            showLabel
            menu={(close) => (
              <>
                <MenuItem label="Clear All" onClick={() => (close(), a.clear("all"))} />
                <MenuItem label="Clear Formats" onClick={() => (close(), a.clear("formats"))} />
                <MenuItem label="Clear Contents" onClick={() => (close(), a.clear("contents"))} hint="Delete" />
                <MenuItem label="Clear Comments and Notes" onClick={() => (close(), a.clear("notes"))} />
                <MenuItem label="Clear Hyperlinks" onClick={() => (close(), a.clear("links"))} />
              </>
            )}
          />
        </Stack>
        <MenuButton
          icon={ListFilter}
          label={"Sort &\nFilter"}
          big
          menu={(close) => (
            <>
              <MenuItem label="Sort A to Z" icon={ArrowDownAZ} onClick={() => (close(), a.sort(false))} />
              <MenuItem label="Sort Z to A" icon={ArrowDownZA} onClick={() => (close(), a.sort(true))} />
              <MenuItem label="Custom Sort…" onClick={() => (close(), a.customSort())} />
            </>
          )}
        />
        <MenuButton
          icon={Search}
          label={"Find &\nSelect"}
          big
          menu={(close) => (
            <>
              <MenuItem label="Find…" onClick={() => (close(), a.find("find"))} hint="Ctrl+F" />
              <MenuItem label="Replace…" onClick={() => (close(), a.find("replace"))} hint="Ctrl+H" />
              <MenuItem label="Go To…" onClick={() => (close(), a.goTo())} hint="Ctrl+G" />
              <MenuItem label="Formulas" onClick={() => (close(), a.selectAll("formulas"))} />
              <MenuItem label="Notes" onClick={() => (close(), a.selectAll("notes"))} />
              <MenuItem label="Constants" onClick={() => (close(), a.selectAll("constants"))} />
              <MenuItem label="Blanks" onClick={() => (close(), a.selectAll("blanks"))} />
            </>
          )}
        />
      </Group>
    </>
  );
}

function ArrowDownToLineIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3v12M6 9l6 6 6-6M5 21h14" />
    </svg>
  );
}

function RotateIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <text x="3" y="17" fontSize="11" fill="currentColor" stroke="none" transform="rotate(-35 10 14)" fontFamily="sans-serif" fontWeight="700">
        ab
      </text>
      <path d="M17 20l4-4M21 16v4h-4" />
    </svg>
  );
}

function decimalsFormat(format: string | undefined, value: Scalar, more: boolean) {
  return changeDecimals(format ?? "General", value, more);
}

function TabColour({ a, close }: { a: Actions; close: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <MenuItem label="Tab Color ▸" onClick={() => setOpen((o) => !o)} />
      {open && (
        <div className="px-2 pb-1">
          <ColourPicker
            noneLabel="No Color"
            onPick={(c) => {
              close();
              a.tabColor(c);
            }}
          />
        </div>
      )}
    </div>
  );
}

function TablePreview({ t }: { t: TableStyle }) {
  return (
    <svg width="36" height="28" viewBox="0 0 36 28" aria-hidden>
      <rect x="0" y="0" width="36" height="7" fill={t.header} />
      {[0, 1, 2].map((i) => (
        <rect key={i} x="0" y={7 + i * 7} width="36" height="7" fill={i % 2 ? t.band2 : t.band1} />
      ))}
      <rect x="0.5" y="0.5" width="35" height="27" fill="none" stroke={t.line} />
    </svg>
  );
}

function FormulasTab({ a }: { a: Actions }) {
  const byCategory = (cat: Category) => CATALOG.filter((f) => f.category === cat);
  const icons: Record<Category, LucideIcon> = {
    Financial: DollarSign,
    Logical: SquareFunction,
    Text: Type,
    "Date & Time": Calendar,
    "Lookup & Reference": Search,
    "Math & Trig": Calculator,
    Statistical: Hash,
    Information: Eye,
  };
  return (
    <>
      <Group label="Function Library">
        <Big icon={SquareFunction} label={"Insert\nFunction"} onClick={() => a.insertFunction("")} title="Insert Function (Shift+F3)" />
        <MenuButton
          icon={Sigma}
          label="AutoSum"
          big
          menu={(close) => (
            <>
              {[
                ["Sum", "SUM"],
                ["Average", "AVERAGE"],
                ["Count Numbers", "COUNT"],
                ["Max", "MAX"],
                ["Min", "MIN"],
              ].map(([label, fn]) => (
                <MenuItem key={fn} label={label} onClick={() => (close(), a.autoSum(fn))} />
              ))}
            </>
          )}
        />
        {CATEGORIES.slice(0, 7).map((cat) => (
          <MenuButton
            key={cat}
            icon={icons[cat]}
            label={cat === "Lookup & Reference" ? "Lookup &\nReference" : cat === "Math & Trig" ? "Math &\nTrig" : cat === "Date & Time" ? "Date &\nTime" : cat}
            big
            menu={(close) => <FunctionList list={byCategory(cat)} onPick={(n) => (close(), a.insertFunction(n))} />}
          />
        ))}
        <MenuButton icon={Eye} label={"More\nFunctions"} big menu={(close) => <FunctionList list={byCategory("Information")} onPick={(n) => (close(), a.insertFunction(n))} />} />
      </Group>
      <Divider />
      <Group label="Formula Auditing">
        <Big icon={SquareFunction} label={"Show\nFormulas"} active={a.showFormulas} onClick={a.toggleFormulas} title="Show Formulas (Ctrl+`)" />
      </Group>
      <Divider />
      <Group label="Calculation">
        <Big icon={Calculator} label={"Calculate\nNow"} onClick={a.recalc} title="Calculate Now (F9)" />
      </Group>
    </>
  );
}

function FunctionList({ list, onPick }: { list: { name: string; about: string }[]; onPick: (name: string) => void }) {
  return (
    <div className="max-h-80 w-72 overflow-y-auto">
      {list.map((f) => (
        <button key={f.name} type="button" title={f.about} onMouseDown={keepFocus} onClick={() => onPick(f.name)} className="block w-full rounded px-2 py-1 text-left text-sm hover:bg-slate-100">
          <span className="font-mono text-xs font-semibold">{f.name}</span>
          <span className="block truncate text-xs text-slate-500">{f.about}</span>
        </button>
      ))}
    </div>
  );
}

function DataTab({ a }: { a: Actions }) {
  return (
    <>
      <Group label="Sort & Filter">
        <Stack>
          <Tool icon={ArrowDownAZ} label="Sort A to Z" onClick={() => a.sort(false)} />
          <Tool icon={ArrowDownZA} label="Sort Z to A" onClick={() => a.sort(true)} />
        </Stack>
        <Big icon={ListFilter} label="Sort" onClick={a.customSort} />
      </Group>
      <Divider />
      <Group label="Data Tools">
        <Big icon={Brush} label={"Remove\nDuplicates"} onClick={a.removeDuplicates} />
      </Group>
    </>
  );
}

function ViewTab({ a }: { a: Actions }) {
  const check = (label: string, on: boolean, what: "gridlines" | "headings" | "formulaBar") => (
    <label className="flex items-center gap-1.5 px-1 text-xs">
      <input type="checkbox" checked={on} onChange={() => a.toggleView(what)} />
      {label}
    </label>
  );
  return (
    <>
      <Group label="Show">
        <div className="flex flex-col justify-center gap-1">
          {check("Formula Bar", a.formulaBar, "formulaBar")}
          {check("Gridlines", a.gridlines, "gridlines")}
          {check("Headings", a.headings, "headings")}
        </div>
      </Group>
      <Divider />
      <Group label="Zoom">
        <MenuButton
          icon={ZoomIn}
          label="Zoom"
          big
          arrow={false}
          menu={(close) => (
            <>
              {[200, 150, 100, 75, 50, 25].map((z) => (
                <MenuItem key={z} label={`${z}%`} onClick={() => (close(), a.zoom(z))} />
              ))}
            </>
          )}
        />
        <Big icon={ZoomIn} label="100%" onClick={() => a.zoom(100)} />
        <Big icon={ZoomIn} label={"Zoom to\nSelection"} onClick={() => a.zoom("selection")} />
      </Group>
      <Divider />
      <Group label="Window">
        <MenuButton
          icon={Snowflake}
          label={"Freeze\nPanes"}
          big
          menu={(close) => (
            <>
              <MenuItem label={a.frozen ? "Unfreeze Panes" : "Freeze Panes"} onClick={() => (close(), a.freeze(a.frozen ? "none" : "panes"))} />
              <MenuItem label="Freeze Top Row" onClick={() => (close(), a.freeze("top"))} />
              <MenuItem label="Freeze First Column" onClick={() => (close(), a.freeze("first"))} />
            </>
          )}
        />
      </Group>
    </>
  );
}

/** A ribbon group whose ↘ corner button opens a dialog (Format Cells), as in Excel. */
function SGroup({ label, children, onMore }: { label: string; children: ReactNode; onMore?: () => void }) {
  return (
    <div role="group" aria-label={label} className="relative flex shrink-0 flex-col items-center justify-between gap-1 px-1.5">
      <div className="flex flex-1 items-center gap-1">{children}</div>
      <span className="flex w-full items-center justify-center text-[11px] leading-none text-slate-500">
        {label}
        {onMore && (
          <button type="button" title={`${label} Settings`} aria-label={`${label} Settings`} onMouseDown={keepFocus} onClick={onMore} className="absolute right-0 bottom-0 flex h-3.5 w-3.5 items-center justify-center rounded hover:bg-slate-200">
            <svg aria-hidden width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1">
              <path d="M0.5 0.5h4M0.5 0.5v4M2 2l5.5 5.5M7.5 3.5v4h-4" />
            </svg>
          </button>
        )}
      </span>
    </div>
  );
}
