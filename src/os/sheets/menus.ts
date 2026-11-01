// Right-click menus, as Excel has them: for cells, for row and column headings, and for sheet
// tabs. Each item calls back into the Sheets window.

import {
  ArrowDownAZ,
  ArrowDownZA,
  BetweenHorizontalStart,
  ClipboardPaste,
  Copy,
  Eraser,
  EyeOff,
  Eye,
  Link,
  Palette,
  Pencil,
  Plus,
  Rows3,
  Scissors,
  StickyNote,
  Table2,
  Trash2,
} from "lucide-react";
import type { MenuEntry } from "../ContextMenu";
import type { PasteHow } from "./ops";

export interface MenuHandlers {
  cut: () => void;
  copy: () => void;
  paste: (how?: PasteHow) => void;
  pasteSpecial: () => void;
  canPaste: boolean;
  insert: (what: "cells" | "rows" | "cols") => void;
  remove: (what: "cells" | "rows" | "cols") => void;
  clearContents: () => void;
  sort: (descending: boolean) => void;
  customSort: () => void;
  note: () => void;
  deleteNote?: () => void;
  hasNote: boolean;
  formatCells: () => void;
  link: () => void;
  removeLink?: () => void;
  size: (axis: "row" | "col") => void;
  hide: (axis: "row" | "col", hidden: boolean) => void;
  /** How many rows or columns are selected, for "Insert 3 rows" style labels. */
  count: number;
}

const pasteItems = (h: MenuHandlers): MenuEntry[] => [
  { label: "Paste", icon: ClipboardPaste, onSelect: () => h.paste("all"), hint: "Ctrl+V" },
  {
    label: "Paste Options",
    submenu: [
      { label: "Paste", onSelect: () => h.paste("all") },
      { label: "Values", onSelect: () => h.paste("values") },
      { label: "Formulas", onSelect: () => h.paste("formulas") },
      { label: "Transpose", onSelect: () => h.paste("transpose") },
      { label: "Formatting", onSelect: () => h.paste("formats") },
      { label: "No Borders", onSelect: () => h.paste("noBorders") },
    ],
  },
  { label: "Paste Special…", onSelect: h.pasteSpecial },
];

export function cellMenu(h: MenuHandlers): MenuEntry[] {
  return [
    { label: "Cut", icon: Scissors, onSelect: h.cut, hint: "Ctrl+X" },
    { label: "Copy", icon: Copy, onSelect: h.copy, hint: "Ctrl+C" },
    ...pasteItems(h),
    "divider",
    { label: "Insert…", icon: BetweenHorizontalStart, onSelect: () => h.insert("cells") },
    { label: "Delete…", icon: Trash2, onSelect: () => h.remove("cells") },
    { label: "Clear Contents", icon: Eraser, onSelect: h.clearContents },
    "divider",
    {
      label: "Sort",
      submenu: [
        { label: "Sort A to Z", icon: ArrowDownAZ, onSelect: () => h.sort(false) },
        { label: "Sort Z to A", icon: ArrowDownZA, onSelect: () => h.sort(true) },
        { label: "Custom Sort…", onSelect: h.customSort },
      ],
    },
    "divider",
    { label: h.hasNote ? "Edit Note" : "New Note", icon: StickyNote, onSelect: h.note, hint: "Shift+F2" },
    ...(h.deleteNote ? [{ label: "Delete Note", onSelect: h.deleteNote }] : []),
    { label: "Format Cells…", icon: Table2, onSelect: h.formatCells, hint: "Ctrl+1" },
    { label: h.removeLink ? "Edit Hyperlink…" : "Link", icon: Link, onSelect: h.link, hint: "Ctrl+K" },
    ...(h.removeLink ? [{ label: "Remove Hyperlink", onSelect: h.removeLink }] : []),
  ];
}

/** Right-click on row numbers or column letters. */
export function headerMenu(h: MenuHandlers, axis: "row" | "col"): MenuEntry[] {
  const noun = axis === "row" ? "Row" : "Column";
  return [
    { label: "Cut", icon: Scissors, onSelect: h.cut, hint: "Ctrl+X" },
    { label: "Copy", icon: Copy, onSelect: h.copy, hint: "Ctrl+C" },
    ...pasteItems(h),
    "divider",
    { label: "Insert", icon: BetweenHorizontalStart, onSelect: () => h.insert(axis === "row" ? "rows" : "cols") },
    { label: "Delete", icon: Trash2, onSelect: () => h.remove(axis === "row" ? "rows" : "cols") },
    { label: "Clear Contents", icon: Eraser, onSelect: h.clearContents },
    "divider",
    { label: "Format Cells…", icon: Table2, onSelect: h.formatCells },
    { label: `${noun} ${axis === "row" ? "Height" : "Width"}…`, icon: Rows3, onSelect: () => h.size(axis) },
    { label: "Hide", icon: EyeOff, onSelect: () => h.hide(axis, true) },
    { label: "Unhide", icon: Eye, onSelect: () => h.hide(axis, false) },
  ];
}

export interface TabHandlers {
  insert: () => void;
  remove: () => void;
  rename: () => void;
  copy: () => void;
  moveLeft?: () => void;
  moveRight?: () => void;
  color: (c: string | null) => void;
  hide: () => void;
  unhide: { name: string; show: () => void }[];
  canDelete: boolean;
}

const TAB_COLOURS: [string, string][] = [
  ["Red", "#ff0000"],
  ["Orange", "#ffc000"],
  ["Yellow", "#ffff00"],
  ["Green", "#00b050"],
  ["Blue", "#0070c0"],
  ["Purple", "#7030a0"],
  ["Gray", "#a5a5a5"],
];

export function tabMenu(h: TabHandlers): MenuEntry[] {
  return [
    { label: "Insert Sheet", icon: Plus, onSelect: h.insert, hint: "Shift+F11" },
    { label: "Delete", icon: Trash2, onSelect: h.remove, disabled: !h.canDelete },
    { label: "Rename", icon: Pencil, onSelect: h.rename },
    { label: "Duplicate", icon: Copy, onSelect: h.copy },
    ...(h.moveLeft ? [{ label: "Move Left", onSelect: h.moveLeft }] : []),
    ...(h.moveRight ? [{ label: "Move Right", onSelect: h.moveRight }] : []),
    {
      label: "Tab Color",
      icon: Palette,
      submenu: [...TAB_COLOURS.map(([label, c]): MenuEntry => ({ label, onSelect: () => h.color(c) })), "divider", { label: "No Color", onSelect: () => h.color(null) }],
    },
    "divider",
    { label: "Hide", icon: EyeOff, onSelect: h.hide, disabled: !h.canDelete },
    h.unhide.length ? { label: "Unhide", icon: Eye, submenu: h.unhide.map((u): MenuEntry => ({ label: u.name, onSelect: u.show })) } : { label: "Unhide…", icon: Eye, onSelect: () => undefined, disabled: true },
  ];
}
