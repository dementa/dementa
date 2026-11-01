// Excel workbooks (.xlsx) in and out, and CSV. An .xlsx file is a zip of XML parts: the
// workbook (its sheets), one part per sheet (cells, sizes, merged cells, frozen panes), the
// shared text, and the styles (fonts, fills, borders, number formats).

import JSZip from "jszip";
import { cellName, parseRange, rangeName } from "./address";
import { shiftFormula } from "./formula/refs";
import { formatValue, isError, readTyped, storedValue, storeText, type Scalar } from "./format";
import {
  cellKey,
  DEFAULT_COL_WIDTH,
  DEFAULT_FONT,
  DEFAULT_ROW_HEIGHT,
  DEFAULT_SIZE,
  keyPos,
  newSheet,
  styleAt,
  tidyStyle,
  usedExtent,
  type BorderLine,
  type BorderStyle,
  type Borders,
  type CellStyle,
  type Line,
  type SheetData,
  type Workbook,
} from "./model";

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

/** Excel's own column-width unit is characters of "0" (7 pixels in Calibri 11), plus padding. */
const pxToWidth = (px: number) => Math.round((px / 7) * 256) / 256;
const widthToPx = (w: number) => Math.round(w * 7);
const pxToPt = (px: number) => Math.round(px * 0.75 * 100) / 100;
const ptToPx = (pt: number) => Math.round(pt / 0.75);

/** Functions newer than Excel 2007 have to be written with "_xlfn." or older Excels show #NAME?. */
const NEW_FUNCTIONS = new Set(
  "XLOOKUP XMATCH IFS SWITCH MAXIFS MINIFS CONCAT TEXTJOIN IFNA FILTER SORT UNIQUE SEQUENCE TEXTBEFORE TEXTAFTER STDEV.S STDEV.P VAR.S VAR.P MODE.SNGL RANK.EQ RANK.AVG PERCENTILE.INC QUARTILE.INC PERCENTRANK.INC CEILING.MATH FLOOR.MATH CEILING.PRECISE ISOWEEKNUM DAYS NUMBERVALUE UNICHAR UNICODE XOR SHEET SHEETS ISFORMULA FORMULATEXT FORECAST.LINEAR".split(" "),
);

const toFileFormula = (f: string) =>
  f.slice(1).replace(/("(?:[^"]|"")*")|([A-Z][A-Z0-9.]*)\(/gi, (all, str: string | undefined, name: string | undefined) =>
    str ? all : NEW_FUNCTIONS.has(name!.toUpperCase()) ? `_xlfn.${name}(` : all,
  );

const fromFileFormula = (f: string) => `=${f.replace(/_xlfn\.|_xlws\.|_xlpm\./gi, "")}`;

// ---- Colours ----

const hex6 = (c: string) => {
  const h = c.replace("#", "");
  return (h.length === 3 ? h.replace(/./g, (x) => x + x) : h).toUpperCase().padStart(6, "0").slice(0, 6);
};
const argb = (c: string) => `FF${hex6(c)}`;

/** The Office theme's colours (dark 1, light 1, dark 2, light 2, accents 1–6, links). */
const THEME = ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"];
// The file lists light 1 and dark 1 first; colour numbers 0 and 1 swap them back.
const THEME_ORDER = [1, 0, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11];
const INDEXED = [
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF", "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696", "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333",
];

function tint(hex: string, t: number): string {
  if (!t) return hex;
  const n = parseInt(hex, 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t));
  return ch.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("").toUpperCase();
}

function readColor(el: Element | null | undefined, theme: string[]): string | undefined {
  if (!el) return undefined;
  if (el.getAttribute("auto") === "1") return undefined;
  const t = Number(el.getAttribute("tint") ?? 0);
  const rgb = el.getAttribute("rgb");
  if (rgb) return `#${tint(rgb.slice(-6), t)}`.toLowerCase();
  const th = el.getAttribute("theme");
  if (th !== null) {
    const base = theme[THEME_ORDER[Number(th)] ?? 0] ?? "000000";
    return `#${tint(base, t)}`.toLowerCase();
  }
  const ix = el.getAttribute("indexed");
  if (ix !== null && Number(ix) < 64) return `#${INDEXED[Number(ix)]}`.toLowerCase();
  return undefined;
}

// ---- Number formats Excel has built in (by number) ----

const BUILTIN_FORMATS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  5: "$#,##0_);($#,##0)",
  6: "$#,##0_);[Red]($#,##0)",
  7: "$#,##0.00_);($#,##0.00)",
  8: "$#,##0.00_);[Red]($#,##0.00)",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "m/d/yyyy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yyyy h:mm",
  37: "#,##0_);(#,##0)",
  38: "#,##0_);[Red](#,##0)",
  39: "#,##0.00_);(#,##0.00)",
  40: "#,##0.00_);[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "##0.0E+0",
  49: "@",
};

// ---- Writing ----

const BORDER_STYLES: BorderStyle[] = ["thin", "medium", "thick", "dashed", "dotted", "double"];

/** Collects each distinct font, fill, border, number format and cell look into the style table. */
class StyleTable {
  fonts: string[] = [`<font><sz val="${DEFAULT_SIZE}"/><color theme="1"/><name val="${DEFAULT_FONT}"/><family val="2"/><scheme val="minor"/></font>`];
  fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  borders: string[] = ["<border><left/><right/><top/><bottom/><diagonal/></border>"];
  numFmts = new Map<string, number>();
  xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  private xfIndex = new Map<string, number>([["{}", 0]]);

  private add(list: string[], xml: string) {
    const i = list.indexOf(xml);
    if (i >= 0) return i;
    list.push(xml);
    return list.length - 1;
  }

  index(style: CellStyle | undefined): number {
    const s = tidyStyle(style);
    if (!s) return 0;
    const key = JSON.stringify(s);
    const hit = this.xfIndex.get(key);
    if (hit !== undefined) return hit;
    const font = this.add(
      this.fonts,
      `<font>${s.bold ? "<b/>" : ""}${s.italic ? "<i/>" : ""}${s.strike ? "<strike/>" : ""}${s.underline ? (s.underline === "double" ? '<u val="double"/>' : "<u/>") : ""}<sz val="${s.size ?? DEFAULT_SIZE}"/>${
        s.color ? `<color rgb="${argb(s.color)}"/>` : '<color theme="1"/>'
      }<name val="${esc(s.font ?? DEFAULT_FONT)}"/><family val="2"/></font>`,
    );
    const fill = s.fill ? this.add(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${argb(s.fill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const side = (name: string, b?: BorderLine) => (b ? `<${name} style="${b.style}"><color rgb="${argb(b.color)}"/></${name}>` : `<${name}/>`);
    const border = s.borders
      ? this.add(this.borders, `<border>${side("left", s.borders.left)}${side("right", s.borders.right)}${side("top", s.borders.top)}${side("bottom", s.borders.bottom)}<diagonal/></border>`)
      : 0;
    let numFmt = 0;
    if (s.format && s.format !== "General") {
      const builtin = Object.entries(BUILTIN_FORMATS).find(([, f]) => f === s.format);
      if (builtin) numFmt = Number(builtin[0]);
      else {
        numFmt = this.numFmts.get(s.format) ?? 164 + this.numFmts.size;
        this.numFmts.set(s.format, numFmt);
      }
    }
    const align =
      s.align || s.valign || s.wrap || s.indent || s.rotate || s.shrink
        ? `<alignment${s.align ? ` horizontal="${s.align}"` : ""}${s.valign ? ` vertical="${s.valign === "middle" ? "center" : s.valign}"` : ""}${s.wrap ? ' wrapText="1"' : ""}${
            s.indent ? ` indent="${s.indent}"` : ""
          }${s.rotate ? ` textRotation="${s.rotate < 0 && s.rotate !== 255 ? 90 - s.rotate : s.rotate}"` : ""}${s.shrink ? ' shrinkToFit="1"' : ""}/>`
        : "";
    const xf = `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${numFmt ? ' applyNumberFormat="1"' : ""}${font ? ' applyFont="1"' : ""}${
      fill ? ' applyFill="1"' : ""
    }${border ? ' applyBorder="1"' : ""}${align ? ` applyAlignment="1">${align}</xf>` : "/>"}`;
    this.xfs.push(xf);
    const i = this.xfs.length - 1;
    this.xfIndex.set(key, i);
    return i;
  }

  xml(): string {
    const fmts = [...this.numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${fmts ? `<numFmts count="${this.numFmts.size}">${fmts}</numFmts>` : ""}<fonts count="${this.fonts.length}">${this.fonts.join(
      "",
    )}</fonts><fills count="${this.fills.length}">${this.fills.join("")}</fills><borders count="${this.borders.length}">${this.borders.join(
      "",
    )}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join(
      "",
    )}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

/** A workbook as an .xlsx file. `valueAt` gives each formula's current result, which Excel shows until it recalculates. */
export async function toXlsx(book: Workbook, valueAt: (sheet: number, r: number, c: number) => Scalar): Promise<Blob> {
  const zip = new JSZip();
  const styles = new StyleTable();
  const strings: string[] = [];
  const stringIndex = new Map<string, number>();
  const shared = (t: string) => {
    let i = stringIndex.get(t);
    if (i === undefined) {
      i = strings.length;
      strings.push(t);
      stringIndex.set(t, i);
    }
    return i;
  };

  book.sheets.forEach((sheet, si) => {
    const ext = usedExtent(sheet);
    const byRow = new Map<number, number[]>();
    for (const key of Object.keys(sheet.cells)) {
      const { r, c } = keyPos(key);
      const list = byRow.get(r) ?? [];
      list.push(c);
      byRow.set(r, list);
    }
    for (const r of Object.keys(sheet.rows).map(Number)) if (!byRow.has(r)) byRow.set(r, []);
    const rows = [...byRow.keys()].sort((a, b) => a - b);
    const rowXml = rows
      .map((r) => {
        const line = sheet.rows[r];
        const cells = (byRow.get(r) ?? [])
          .sort((a, b) => a - b)
          .map((c) => {
            const cell = sheet.cells[cellKey(r, c)];
            const ref = cellName({ r, c });
            const sAttr = cell.s || sheet.cols[c]?.s || line?.s || sheet.s ? ` s="${styles.index(styleAt(sheet, r, c))}"` : "";
            if (cell.v.startsWith("=") && cell.v.length > 1) {
              const v = valueAt(si, r, c);
              const f = `<f>${esc(toFileFormula(cell.v))}</f>`;
              if (typeof v === "number") return `<c r="${ref}"${sAttr}>${f}<v>${v}</v></c>`;
              if (typeof v === "boolean") return `<c r="${ref}"${sAttr} t="b">${f}<v>${v ? 1 : 0}</v></c>`;
              if (isError(v)) return `<c r="${ref}"${sAttr} t="e">${f}<v>${v.code}</v></c>`;
              return `<c r="${ref}"${sAttr} t="str">${f}<v>${esc(String(v ?? ""))}</v></c>`;
            }
            const v = storedValue(cell.v);
            if (v === null) return `<c r="${ref}"${sAttr}/>`;
            if (typeof v === "number") return `<c r="${ref}"${sAttr}><v>${v}</v></c>`;
            if (typeof v === "boolean") return `<c r="${ref}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`;
            if (isError(v)) return `<c r="${ref}"${sAttr} t="e"><v>${v.code}</v></c>`;
            return `<c r="${ref}"${sAttr} t="s"><v>${shared(v)}</v></c>`;
          })
          .join("");
        const attrs = `${line?.size !== undefined ? ` ht="${pxToPt(line.size)}" customHeight="1"` : ""}${line?.hidden ? ' hidden="1"' : ""}${line?.s ? ` s="${styles.index(line.s)}" customFormat="1"` : ""}`;
        return `<row r="${r + 1}"${attrs}>${cells}</row>`;
      })
      .join("");
    const colKeys = Object.keys(sheet.cols)
      .map(Number)
      .sort((a, b) => a - b);
    const cols = colKeys
      .map((c) => {
        const line = sheet.cols[c];
        return `<col min="${c + 1}" max="${c + 1}" width="${pxToWidth(line.size ?? DEFAULT_COL_WIDTH)}"${line.size !== undefined ? ' customWidth="1"' : ""}${line.hidden ? ' hidden="1"' : ""}${
          line.s ? ` style="${styles.index(line.s)}"` : ""
        }/>`;
      })
      .join("");
    const { rows: fr, cols: fc } = sheet.freeze;
    const pane =
      fr || fc
        ? `<pane${fc ? ` xSplit="${fc}"` : ""}${fr ? ` ySplit="${fr}"` : ""} topLeftCell="${cellName({ r: fr, c: fc })}" activePane="${fr && fc ? "bottomRight" : fr ? "bottomLeft" : "topRight"}" state="frozen"/>`
        : "";
    const active = sheet.sel?.active ?? { r: 0, c: 0 };
    const view = `<sheetViews><sheetView workbookViewId="0"${si === book.active ? ' tabSelected="1"' : ""}${sheet.gridlines ? "" : ' showGridLines="0"'}${
      sheet.headings ? "" : ' showRowColHeaders="0"'
    }>${pane}<selection${pane ? ` pane="${fr && fc ? "bottomRight" : fr ? "bottomLeft" : "topRight"}"` : ""} activeCell="${cellName(active)}" sqref="${cellName(active)}"/></sheetView></sheetViews>`;
    const dim = ext.rows >= 0 ? rangeName({ r1: 0, c1: 0, r2: ext.rows, c2: Math.max(0, ext.cols) }) : "A1";
    const merges = sheet.merges.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${rangeName(m)}"/>`).join("")}</mergeCells>` : "";
    zip.file(
      `xl/worksheets/sheet${si + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${
        sheet.tab ? `<sheetPr><tabColor rgb="${argb(sheet.tab)}"/></sheetPr>` : ""
      }<dimension ref="${dim}"/>${view}<sheetFormatPr defaultRowHeight="${pxToPt(DEFAULT_ROW_HEIGHT)}"/>${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${rowXml}</sheetData>${merges}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`,
    );
  });

  const n = book.sheets.length;
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${book.sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join(
        "",
      )}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`,
  );
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  zip.file(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>Dementa Sheets</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
  );
  zip.file(
    "docProps/app.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Dementa Sheets</Application></Properties>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="${book.active}"/></bookViews><sheets>${book.sheets
      .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ""} r:id="rId${i + 1}"/>`)
      .join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${book.sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${
      n + 2
    }" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
  );
  zip.file("xl/styles.xml", styles.xml());
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings
      .map((t) => `<si><t${/^\s|\s$|\n/.test(t) ? ' xml:space="preserve"' : ""}>${esc(t)}</t></si>`)
      .join("")}</sst>`,
  );
  return zip.generateAsync({ type: "blob", mimeType: XLSX_TYPE, compression: "DEFLATE" });
}

// ---- Reading ----

const parseXml = (text: string) => new DOMParser().parseFromString(text, "application/xml");

/** Child elements by local name (files use different namespace prefixes). */
const kids = (el: Element | Document | null | undefined, name: string): Element[] => {
  if (!el) return [];
  const out: Element[] = [];
  const children = el instanceof Document ? [el.documentElement] : Array.from(el.children);
  for (const c of children) if (c.localName === name) out.push(c);
  return out;
};
const kid = (el: Element | Document | null | undefined, name: string) => kids(el, name)[0] as Element | undefined;
const all = (el: Element | Document | null | undefined, name: string): Element[] => (el ? Array.from(el.getElementsByTagNameNS("*", name)) : []);

/** Text of a shared string or inline string, joining rich-text runs and skipping phonetic hints. */
function stringText(si: Element): string {
  let out = "";
  for (const c of Array.from(si.children)) {
    if (c.localName === "t") out += c.textContent ?? "";
    else if (c.localName === "r") out += kid(c, "t")?.textContent ?? "";
  }
  return out;
}

async function readStyles(zip: JSZip, theme: string[]): Promise<CellStyle[]> {
  const text = await zip.file("xl/styles.xml")?.async("string");
  if (!text) return [];
  const doc = parseXml(text);
  const root = doc.documentElement;
  const numFmts = new Map<number, string>(Object.entries(BUILTIN_FORMATS).map(([k, v]) => [Number(k), v]));
  for (const f of all(kid(root, "numFmts"), "numFmt")) numFmts.set(Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? "General");
  const fonts = kids(kid(root, "fonts"), "font").map((f): CellStyle => {
    const val = (name: string) => kid(f, name);
    const u = val("u");
    return {
      bold: val("b") && val("b")!.getAttribute("val") !== "0" ? true : undefined,
      italic: val("i") && val("i")!.getAttribute("val") !== "0" ? true : undefined,
      strike: val("strike") && val("strike")!.getAttribute("val") !== "0" ? true : undefined,
      underline: u ? (u.getAttribute("val") === "double" ? "double" : u.getAttribute("val") === "none" ? undefined : "single") : undefined,
      size: val("sz") ? Number(val("sz")!.getAttribute("val")) : undefined,
      font: val("name")?.getAttribute("val") ?? undefined,
      color: readColor(val("color"), theme),
    };
  });
  const fills = kids(kid(root, "fills"), "fill").map((f) => {
    const p = kid(f, "patternFill");
    if (!p || (p.getAttribute("patternType") ?? "none") === "none") return undefined;
    return readColor(kid(p, "fgColor"), theme) ?? readColor(kid(p, "bgColor"), theme);
  });
  const borders = kids(kid(root, "borders"), "border").map((b): Borders | undefined => {
    const side = (name: string): BorderLine | undefined => {
      const el = kid(b, name);
      const style = el?.getAttribute("style");
      if (!el || !style || style === "none") return undefined;
      const mapped: BorderStyle =
        (BORDER_STYLES as string[]).includes(style) ? (style as BorderStyle) : /dash/i.test(style) ? "dashed" : /dot/i.test(style) ? "dotted" : /medium/i.test(style) ? "medium" : "thin";
      return { style: mapped, color: readColor(kid(el, "color"), theme) ?? "#000000" };
    };
    const out = { top: side("top"), right: side("right"), bottom: side("bottom"), left: side("left") };
    return out.top || out.right || out.bottom || out.left ? out : undefined;
  });
  const base = fonts[0] ?? {};
  return kids(kid(root, "cellXfs"), "xf").map((xf) => {
    const font = { ...fonts[Number(xf.getAttribute("fontId") ?? 0)] };
    // Only what differs from the workbook's normal font is kept.
    if (font.font === base.font || font.font === DEFAULT_FONT) delete font.font;
    if (font.size === base.size || font.size === DEFAULT_SIZE) delete font.size;
    if (font.color === base.color || font.color === "#000000") delete font.color;
    const al = kid(xf, "alignment");
    const h = al?.getAttribute("horizontal");
    const v = al?.getAttribute("vertical");
    const rot = Number(al?.getAttribute("textRotation") ?? 0);
    const format = numFmts.get(Number(xf.getAttribute("numFmtId") ?? 0));
    return (
      tidyStyle({
        ...font,
        fill: fills[Number(xf.getAttribute("fillId") ?? 0)],
        borders: borders[Number(xf.getAttribute("borderId") ?? 0)],
        format: format && format !== "General" ? format : undefined,
        align: h === "left" || h === "center" || h === "right" || h === "fill" || h === "justify" ? h : h === "centerContinuous" ? "center" : undefined,
        valign: v === "top" ? "top" : v === "center" ? "middle" : undefined,
        wrap: al?.getAttribute("wrapText") === "1" || al?.getAttribute("wrapText") === "true" || undefined,
        indent: Number(al?.getAttribute("indent") ?? 0) || undefined,
        rotate: rot ? (rot > 90 && rot !== 255 ? 90 - rot : rot) : undefined,
        shrink: al?.getAttribute("shrinkToFit") === "1" || undefined,
      }) ?? {}
    );
  });
}

async function readTheme(zip: JSZip): Promise<string[]> {
  const text = await zip.file("xl/theme/theme1.xml")?.async("string");
  if (!text) return THEME;
  const doc = parseXml(text);
  const scheme = all(doc, "clrScheme")[0];
  if (!scheme) return THEME;
  const order = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
  return order.map((name, i) => {
    const el = kid(scheme, name);
    const srgb = kid(el, "srgbClr")?.getAttribute("val");
    const sys = kid(el, "sysClr")?.getAttribute("lastClr");
    return (srgb ?? sys ?? THEME[i]).toUpperCase();
  });
}

const resolve = (base: string, target: string) => {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const p of target.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
};

/** Reads an .xlsx (or .xlsm) file. */
export async function fromXlsx(data: ArrayBuffer): Promise<Workbook> {
  const zip = await JSZip.loadAsync(data);
  const wbText = await zip.file("xl/workbook.xml")?.async("string");
  if (!wbText) throw new Error("This doesn't look like an Excel workbook.");
  const wb = parseXml(wbText);
  const relsText = (await zip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";
  const rels = new Map(all(parseXml(relsText), "Relationship").map((r) => [r.getAttribute("Id")!, resolve("xl/workbook.xml", r.getAttribute("Target") ?? "")]));
  const theme = await readTheme(zip);
  const styles = await readStyles(zip, theme);
  const sstText = await zip.file("xl/sharedStrings.xml")?.async("string");
  const strings = sstText ? kids(parseXml(sstText).documentElement, "si").map(stringText) : [];
  const activeTab = Number(all(wb, "workbookView")[0]?.getAttribute("activeTab") ?? 0);

  const sheets: SheetData[] = [];
  for (const s of all(wb, "sheet")) {
    const name = s.getAttribute("name") ?? `Sheet${sheets.length + 1}`;
    const rid = s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? s.getAttribute("r:id");
    const path = rid ? rels.get(rid) : undefined;
    const text = path ? await zip.file(path)?.async("string") : undefined;
    const sheet = newSheet(name);
    if (s.getAttribute("state") === "hidden" || s.getAttribute("state") === "veryHidden") sheet.hidden = true;
    if (text) readSheet(parseXml(text), sheet, styles, strings, theme);
    sheets.push(sheet);
  }
  if (!sheets.length) throw new Error("This workbook has no sheets.");
  return { sheets, active: Math.min(activeTab, sheets.length - 1) };
}

function readSheet(doc: Document, sheet: SheetData, styles: CellStyle[], strings: string[], theme: string[]) {
  const root = doc.documentElement;
  const pr = kid(root, "sheetPr");
  const tab = readColor(kid(pr, "tabColor"), theme);
  if (tab) sheet.tab = tab;
  const view = kid(kid(root, "sheetViews"), "sheetView");
  if (view?.getAttribute("showGridLines") === "0") sheet.gridlines = false;
  if (view?.getAttribute("showRowColHeaders") === "0") sheet.headings = false;
  const pane = kid(view, "pane");
  if (pane?.getAttribute("state") === "frozen" || pane?.getAttribute("state") === "frozenSplit") {
    sheet.freeze = { rows: Number(pane.getAttribute("ySplit") ?? 0), cols: Number(pane.getAttribute("xSplit") ?? 0) };
  }
  const sel = kid(view, "selection")?.getAttribute("activeCell");
  const at = sel ? parseRange(sel) : null;
  if (at) sheet.sel = { active: { r: at.r1, c: at.c1 }, ranges: [at] };
  const fmt = kid(root, "sheetFormatPr");
  const defaultHeight = fmt?.getAttribute("defaultRowHeight") ? ptToPx(Number(fmt.getAttribute("defaultRowHeight"))) : DEFAULT_ROW_HEIGHT;
  const baseWidth = fmt?.getAttribute("defaultColWidth") ? widthToPx(Number(fmt.getAttribute("defaultColWidth"))) : DEFAULT_COL_WIDTH;

  for (const col of all(kid(root, "cols"), "col")) {
    const min = Number(col.getAttribute("min")) - 1;
    const max = Math.min(Number(col.getAttribute("max")) - 1, min + 16383);
    const width = col.getAttribute("width") ? widthToPx(Number(col.getAttribute("width"))) : baseWidth;
    const hidden = col.getAttribute("hidden") === "1" || col.getAttribute("hidden") === "true";
    const style = col.getAttribute("style") ? tidyStyle(styles[Number(col.getAttribute("style"))]) : undefined;
    // Excel often lists the rest of the sheet (to XFD) as one run with a style; keep only real ones.
    if (max - min > 200 && !hidden && !style) continue;
    for (let c = min; c <= max && c - min < 1000; c++) {
      const line: Line = {};
      if (Math.abs(width - DEFAULT_COL_WIDTH) > 1) line.size = width;
      if (hidden) line.hidden = true;
      if (style) line.s = style;
      if (Object.keys(line).length) sheet.cols[c] = line;
    }
  }

  const sharedFormulas = new Map<string, { f: string; r: number; c: number }>();
  for (const row of all(kid(root, "sheetData"), "row")) {
    const r = Number(row.getAttribute("r") ?? 0) - 1;
    const line: Line = {};
    const ht = row.getAttribute("ht");
    if (ht && (row.getAttribute("customHeight") === "1" || Math.abs(ptToPx(Number(ht)) - defaultHeight) > 1)) line.size = ptToPx(Number(ht));
    if (row.getAttribute("hidden") === "1") line.hidden = true;
    if (row.getAttribute("customFormat") === "1" && row.getAttribute("s")) line.s = tidyStyle(styles[Number(row.getAttribute("s"))]);
    if (Object.keys(line).length && r >= 0) sheet.rows[r] = line;
    let nextCol = 0;
    for (const c of kids(row, "c")) {
      const ref = c.getAttribute("r");
      const pos = ref ? parseRange(ref) : null;
      const rr = pos ? pos.r1 : r;
      const cc = pos ? pos.c1 : nextCol;
      nextCol = cc + 1;
      const t = c.getAttribute("t") ?? "n";
      const sIndex = c.getAttribute("s");
      const style = sIndex ? tidyStyle(styles[Number(sIndex)]) : undefined;
      const fEl = kid(c, "f");
      const vText = kid(c, "v")?.textContent ?? "";
      let v = "";
      if (fEl) {
        const shared = fEl.getAttribute("t") === "shared" ? fEl.getAttribute("si") : null;
        const ftext = fEl.textContent ?? "";
        if (ftext) {
          v = fromFileFormula(ftext);
          if (shared !== null) sharedFormulas.set(shared, { f: v, r: rr, c: cc });
        } else if (shared !== null) {
          const master = sharedFormulas.get(shared);
          if (master) v = shiftFormula(master.f, rr - master.r, cc - master.c);
        }
      }
      if (!v) {
        if (t === "s") v = storeText(strings[Number(vText)] ?? "");
        else if (t === "inlineStr") v = storeText(stringText(kid(c, "is") ?? c));
        else if (t === "str") v = storeText(vText);
        else if (t === "b") v = vText === "1" ? "TRUE" : "FALSE";
        else if (t === "e") v = vText;
        else if (t === "d") {
          const typed = readTyped(vText.slice(0, 10));
          v = typeof typed.value === "number" ? String(typed.value) : storeText(vText);
        } else v = vText;
      }
      if (!v && !style) continue;
      sheet.cells[cellKey(rr, cc)] = style ? { v, s: style } : { v };
    }
  }

  for (const m of all(kid(root, "mergeCells"), "mergeCell")) {
    const range = parseRange(m.getAttribute("ref") ?? "");
    if (range && (range.r1 !== range.r2 || range.c1 !== range.c2)) sheet.merges.push(range);
  }
}

// ---- CSV ----

/** Reads CSV (or tab-separated) text into rows of fields, honouring quotes. */
export function parseDelimited(text: string, sep?: string): string[][] {
  const body = text.replace(/^﻿/, "");
  const delimiter = sep ?? (() => {
    const first = body.split(/\r?\n/, 1)[0] ?? "";
    const counts = [",", ";", "\t"].map((d) => [d, first.split(d).length] as const);
    return counts.sort((a, b) => b[1] - a[1])[0][0];
  })();
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** A CSV file as a one-sheet workbook; numbers, dates and so on are read as if typed. */
export function fromCsv(text: string, name: string): Workbook {
  const sheet = newSheet(name.slice(0, 31) || "Sheet1");
  parseDelimited(text).forEach((fields, r) =>
    fields.forEach((field, c) => {
      if (field === "") return;
      const typed = field.startsWith("=") ? { stored: field, format: undefined } : readTyped(field);
      sheet.cells[cellKey(r, c)] = typed.format ? { v: typed.stored, s: { format: typed.format } } : { v: typed.stored };
    }),
  );
  return { sheets: [sheet], active: 0 };
}

/** One sheet as CSV: what each cell shows, like Excel's "CSV (Comma delimited)". */
export function toCsv(sheet: SheetData, valueAt: (r: number, c: number) => Scalar, sep = ","): string {
  const ext = usedExtent(sheet);
  const lines: string[] = [];
  for (let r = 0; r <= ext.rows; r++) {
    const fields: string[] = [];
    for (let c = 0; c <= ext.cols; c++) {
      const v = valueAt(r, c);
      const shown = formatValue(v, styleAt(sheet, r, c).format).text;
      fields.push(/[",\n\r;\t]/.test(shown) || shown !== shown.trim() ? `"${shown.replace(/"/g, '""')}"` : shown);
    }
    lines.push(fields.join(sep));
  }
  return lines.join("\r\n") + "\r\n";
}

