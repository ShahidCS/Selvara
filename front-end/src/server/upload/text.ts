/* Server-only. Plain text (.txt) and comma-separated values (.csv).
   - Text: valid UTF-8 (a byte order mark is allowed), or UTF-16 that says so with its byte order mark; no NUL characters.
   - CSV, formula injection (decision recorded in docs/security/CONTROLS.md DATA-09): the file is read as CSV (RFC 4180 quoting; the
     delimiter is the first line's most frequent of comma, semicolon and tab) and each cell, after leading spaces, tabs and carriage returns,
     is refused when a spreadsheet would run it:
       "=" followed by anything;
       "+", "-" or "@" followed by a function call (NAME( ), a DDE pipe (cmd|...) or a sheet reference (Sheet!A1) anywhere in the cell.
     Numbers (-5, +44 20 7946 0000), bullets ("- item") and handles ("@team") stay accepted. A cell that a spreadsheet would treat as text
     (starting with an apostrophe) is not a formula. */
import { refuse, type Verdict } from "./types";

/** The text, or null when the bytes are not valid UTF-8 / UTF-16 with a BOM, or hold a NUL character. */
export function decodeText(b: Uint8Array): string | null {
  let s: string;
  try {
    if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) {
      if (b.length % 2) return null;
      const le = b[0] === 0xff ? b.subarray(2) : Buffer.from(b.subarray(2)).swap16();
      s = new TextDecoder("utf-16le", { fatal: true }).decode(le);
    } else s = new TextDecoder("utf-8", { fatal: true }).decode(b); // drops a UTF-8 BOM
  } catch { return null; }
  return s.includes("\u0000") ? null : s;
}

export function checkText(ext: string, b: Uint8Array): Verdict {
  const s = decodeText(b);
  if (s === null) return refuse("mismatch", "not UTF-8 or UTF-16 text, or NUL characters");
  if (ext === "csv") { const cell = formulaCell(s); if (cell !== null) return refuse("active-content", `CSV formula cell (${cell.slice(0, 40)})`); }
  return null;
}

const CALL = /[A-Za-z_][\w.]*\s*\(|\||![$]?[A-Za-z]{0,3}[$]?\d/;
/** The first cell a spreadsheet would run as a formula, or null. */
export function formulaCell(s: string): string | null {
  const firstLine = s.slice(0, s.search(/\r?\n|$/));
  const count = (c: string) => firstLine.split(c).length - 1;
  const delim = [",", ";", "\t"].reduce((a, c) => (count(c) > count(a) ? c : a), ",");
  const risky = (cell: string): boolean => {
    const t = cell.replace(/^[ \t\r]+/, "");
    if (t.startsWith("=")) return t.length > 1;
    if (/^[+\-@]/.test(t)) return CALL.test(t.slice(1));
    return false;
  };
  let cell = ""; let quoted = false; let fresh = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
      continue;
    }
    if (ch === '"' && fresh) { quoted = true; fresh = false; continue; }
    if (ch === delim || ch === "\n") { if (risky(cell)) return cell; cell = ""; fresh = true; continue; }
    if (fresh && (ch === " " || ch === "\t" || ch === "\r") && ch !== delim) { cell += ch; continue; } // leading blanks before a quote
    fresh = false; cell += ch;
  }
  return risky(cell) ? cell : null;
}
