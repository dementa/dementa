// Excel's ready-made looks: Cell Styles (Good, Bad, Heading 1, Accent1 …) and Format as Table's
// banded colours, using the Office theme colours.

import type { CellStyle } from "./model";

export interface NamedStyle {
  name: string;
  group: string;
  style: CellStyle;
}

const ACCENTS = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];

/** A colour mixed with white (amount 0–1), or with black (amount below 0). */
export function lighten(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(amount >= 0 ? v + (255 - v) * amount : v * (1 + amount)));
  return `#${ch.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

const line = (color: string, style: "thin" | "medium" | "thick" | "double" = "thin") => ({ style, color });

export const CELL_STYLES: NamedStyle[] = [
  { name: "Normal", group: "Good, Bad and Neutral", style: {} },
  { name: "Bad", group: "Good, Bad and Neutral", style: { fill: "#ffc7ce", color: "#9c0006" } },
  { name: "Good", group: "Good, Bad and Neutral", style: { fill: "#c6efce", color: "#006100" } },
  { name: "Neutral", group: "Good, Bad and Neutral", style: { fill: "#ffeb9c", color: "#9c5700" } },
  { name: "Calculation", group: "Data and Model", style: { fill: "#f2f2f2", color: "#fa7d00", bold: true, borders: { top: line("#7f7f7f"), bottom: line("#7f7f7f"), left: line("#7f7f7f"), right: line("#7f7f7f") } } },
  { name: "Check Cell", group: "Data and Model", style: { fill: "#a5a5a5", color: "#ffffff", bold: true, borders: { top: line("#3f3f3f", "double"), bottom: line("#3f3f3f", "double"), left: line("#3f3f3f", "double"), right: line("#3f3f3f", "double") } } },
  { name: "Explanatory", group: "Data and Model", style: { color: "#7f7f7f", italic: true } },
  { name: "Input", group: "Data and Model", style: { fill: "#ffcc99", color: "#3f3f76", borders: { top: line("#7f7f7f"), bottom: line("#7f7f7f"), left: line("#7f7f7f"), right: line("#7f7f7f") } } },
  { name: "Linked Cell", group: "Data and Model", style: { color: "#fa7d00", borders: { bottom: line("#ff8001", "double") } } },
  { name: "Note", group: "Data and Model", style: { fill: "#ffffcc", borders: { top: line("#b2b2b2"), bottom: line("#b2b2b2"), left: line("#b2b2b2"), right: line("#b2b2b2") } } },
  { name: "Output", group: "Data and Model", style: { fill: "#f2f2f2", color: "#3f3f3f", bold: true, borders: { top: line("#3f3f3f"), bottom: line("#3f3f3f"), left: line("#3f3f3f"), right: line("#3f3f3f") } } },
  { name: "Warning Text", group: "Data and Model", style: { color: "#ff0000" } },
  { name: "Title", group: "Titles and Headings", style: { size: 18, color: "#44546a", font: "Calibri Light" } },
  { name: "Heading 1", group: "Titles and Headings", style: { size: 15, bold: true, color: "#44546a", borders: { bottom: line("#4472c4", "thick") } } },
  { name: "Heading 2", group: "Titles and Headings", style: { size: 13, bold: true, color: "#44546a", borders: { bottom: line("#a2b8e1", "thick") } } },
  { name: "Heading 3", group: "Titles and Headings", style: { bold: true, color: "#44546a", borders: { bottom: line("#8ea9db", "medium") } } },
  { name: "Heading 4", group: "Titles and Headings", style: { bold: true, color: "#44546a" } },
  { name: "Total", group: "Titles and Headings", style: { bold: true, borders: { top: line("#4472c4"), bottom: line("#4472c4", "double") } } },
  ...ACCENTS.flatMap((c, i) => [
    { name: `20% - Accent${i + 1}`, group: "Themed Cell Styles", style: { fill: lighten(c, 0.8) } },
    { name: `40% - Accent${i + 1}`, group: "Themed Cell Styles", style: { fill: lighten(c, 0.6) } },
    { name: `60% - Accent${i + 1}`, group: "Themed Cell Styles", style: { fill: lighten(c, 0.4), color: "#ffffff" } },
    { name: `Accent${i + 1}`, group: "Themed Cell Styles", style: { fill: c, color: "#ffffff" } },
  ]),
  { name: "Comma", group: "Number Format", style: { format: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)' } },
  { name: "Comma [0]", group: "Number Format", style: { format: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)' } },
  { name: "Currency", group: "Number Format", style: { format: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)' } },
  { name: "Currency [0]", group: "Number Format", style: { format: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)' } },
  { name: "Percent", group: "Number Format", style: { format: "0%" } },
];

export interface TableStyle {
  name: string;
  band: "Light" | "Medium" | "Dark";
  header: string;
  headerText: string;
  band1: string;
  band2: string;
  line: string;
}

export const TABLE_STYLES: TableStyle[] = [
  ...ACCENTS.map((c, i) => ({ name: `Light ${i + 1}`, band: "Light" as const, header: "#ffffff", headerText: "#000000", band1: lighten(c, 0.8), band2: "#ffffff", line: c })),
  { name: "Light 7", band: "Light", header: "#ffffff", headerText: "#000000", band1: "#d9d9d9", band2: "#ffffff", line: "#000000" },
  ...ACCENTS.map((c, i) => ({ name: `Medium ${i + 2}`, band: "Medium" as const, header: c, headerText: "#ffffff", band1: lighten(c, 0.8), band2: "#ffffff", line: lighten(c, 0.4) })),
  { name: "Medium 1", band: "Medium", header: "#000000", headerText: "#ffffff", band1: "#d9d9d9", band2: "#ffffff", line: "#7f7f7f" },
  ...ACCENTS.map((c, i) => ({ name: `Dark ${i + 2}`, band: "Dark" as const, header: "#000000", headerText: "#ffffff", band1: c, band2: lighten(c, -0.25), line: c })),
  { name: "Dark 1", band: "Dark", header: "#000000", headerText: "#ffffff", band1: "#737373", band2: "#404040", line: "#000000" },
];
