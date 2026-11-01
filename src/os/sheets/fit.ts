// Sizes from contents: rows grow to fit wrapped or bigger text (unless someone set their
// height), and double-clicking a column's edge fits it to its widest entry.

import { MAX_COLS } from "./address";
import type { Engine } from "./formula";
import { fontCss, shownText, textWidth } from "./Grid";
import { cellKey, colWidth, DEFAULT_ROW_HEIGHT, DEFAULT_SIZE, forEachCell, mergeAt, styleAt, usedExtent, type Line, type SheetData, type Workbook } from "./model";
import { withSheet } from "./ops";

/** The height a row's contents need, in pixels. */
function rowNeed(sheet: SheetData, engine: Engine, s: number, r: number): number {
  let need = DEFAULT_ROW_HEIGHT;
  const rowStyleSize = sheet.rows[r]?.s?.size ?? sheet.s?.size;
  if (rowStyleSize) need = Math.max(need, Math.ceil(((rowStyleSize * 4) / 3) * 1.36));
  forEachCell(sheet, { r1: r, c1: 0, r2: r, c2: MAX_COLS - 1 }, (_r, c, cell) => {
    if (mergeAt(sheet, { r, c })) return;
    const style = styleAt(sheet, r, c);
    const px = ((style.size ?? DEFAULT_SIZE) * 4) / 3;
    const line = Math.ceil(px * 1.36);
    if (!cell.v) {
      need = Math.max(need, style.size && style.size > DEFAULT_SIZE ? line : DEFAULT_ROW_HEIGHT);
      return;
    }
    let lines = 1;
    if (style.wrap) {
      const width = colWidth(sheet, c) - 5;
      const text = shownText(engine.get(s, r, c), style, 0).text;
      const font = fontCss(style);
      lines = 0;
      for (const para of text.split("\n")) {
        let count = 1;
        let current = 0;
        for (const word of para.split(/(\s+)/)) {
          const w = textWidth(word, font);
          if (current + w > width && current > 0 && word.trim()) {
            count++;
            current = textWidth(word.trimStart(), font);
          } else current += w;
        }
        lines += count;
      }
    }
    need = Math.max(need, Math.round(line * 0.86 * lines + line * 0.14 + 1));
  });
  return need;
}

/** Re-fits rows whose height follows their contents. */
export function fitRows(book: Workbook, engine: Engine, s: number, rows: Iterable<number>, force = false): Workbook {
  const sheet = book.sheets[s];
  let lines: Record<number, Line> | null = null;
  for (const r of rows) {
    const line = sheet.rows[r];
    if (!force && line?.size !== undefined && !line.auto) continue;
    if (line?.hidden) continue;
    const need = rowNeed(sheet, engine, s, r);
    const size = need === DEFAULT_ROW_HEIGHT ? undefined : need;
    if (size === line?.size) continue;
    lines ??= { ...sheet.rows };
    const next: Line = { ...line, size, auto: size === undefined ? undefined : true };
    if (next.size === undefined && !next.hidden && !next.s) delete lines[r];
    else lines[r] = next;
  }
  return lines ? withSheet(book, s, (sh) => ({ ...sh, rows: lines! })) : book;
}

/** The width that fits a column's widest entry (Excel's AutoFit Column Width). */
export function fitWidth(sheet: SheetData, engine: Engine, s: number, c: number): number | undefined {
  const ext = usedExtent(sheet);
  let widest = 0;
  for (let r = 0; r <= ext.rows; r++) {
    const cell = sheet.cells[cellKey(r, c)];
    if (!cell?.v || mergeAt(sheet, { r, c })) continue;
    const style = styleAt(sheet, r, c);
    const text = shownText(engine.get(s, r, c), style, 0).text;
    const font = fontCss(style);
    const w = style.wrap ? Math.max(...text.split("\n").map((t) => textWidth(t, font))) : textWidth(text.split("\n")[0], font);
    widest = Math.max(widest, w + 7 + (style.indent ?? 0) * 9);
  }
  return widest ? Math.ceil(widest) : undefined;
}
