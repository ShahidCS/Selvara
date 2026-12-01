/* A CSV file laid out for the attachment viewer (WS2, phase 1b). Quote-aware (RFC 4180: quoted cells, doubled quotes, line breaks inside
   quotes); the delimiter is the first line's most frequent of comma, semicolon and tab, as the upload check reads it. Every cell stays the
   text it is: nothing is evaluated ("=SUM(A1)" is shown as those characters), and the viewer renders cells as text nodes, never HTML. At
   most `maxRows` rows and `maxCols` columns are kept; `cut` says what was left out. */
export interface CsvGrid { rows: string[][]; cols: number; cut: { rows: boolean; cols: boolean } }

export function parseCsvPreview(text: string, maxRows: number, maxCols: number): CsvGrid {
  const firstLine = text.slice(0, Math.max(0, text.search(/\r?\n|$/)));
  const count = (c: string) => firstLine.split(c).length - 1;
  const delim = [",", ";", "\t"].reduce((a, c) => (count(c) > count(a) ? c : a), ",");
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false; let fresh = true; let moreRows = false; let moreCols = false;
  const endCell = () => { if (row.length < maxCols) row.push(cell); else moreCols = true; cell = ""; fresh = true; };
  const endRow = () => { endCell(); if (rows.length < maxRows) rows.push(row); else moreRows = true; row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
      continue;
    }
    if (ch === '"' && fresh) { quoted = true; fresh = false; continue; }
    if (ch === delim) { endCell(); continue; }
    if (ch === "\r" && text[i + 1] === "\n") continue;
    if (ch === "\n" || ch === "\r") { endRow(); if (moreRows) break; continue; }
    fresh = false; cell += ch;
  }
  if (!moreRows && (cell !== "" || row.length)) endRow();
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return { rows, cols, cut: { rows: moreRows, cols: moreCols } };
}
