export const money = (n: number, cur = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: cur, maximumFractionDigits: cur === "USD" ? 2 : 0 }).format(n);
export const num = (n: number) => new Intl.NumberFormat("en-US").format(n);
/** Typed text placed inside a longer sentence: trimmed, and ended with one full stop unless it ends with its own mark. */
export const sentence = (s: unknown): string => { const t = String(s ?? "").trim(); return !t || /[.!?]$/.test(t) ? t : `${t}.`; };
const p2 = (x: number) => String(x).padStart(2, "0");
export function nowStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
export function nowStampUTC(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}
/** A moment in the reader's own time zone, as the Help centre shows it: "28 Nov 2026, 14:09". */
export const localWhen = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** The same moment in UTC, "2026-11-28 14:09 UTC" (the tooltip beside a `localWhen`). */
export const utcWhen = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
/** CSV cell with formula-injection guard (cells starting with = + - @ tab CR get a leading apostrophe). */
export function csvCell(v: unknown): string {
  let x = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(x)) x = "'" + x;
  return '"' + x.split('"').join('""') + '"';
}
export function blobDownload(fname: string, text: string, mime = "text/plain;charset=utf-8"): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement("a");
    a.href = url; a.download = fname; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return true;
  } catch { return false; }
}
/** Same signature as the prototype's downloadText; returns false when the browser blocks downloads. */
export function downloadText(fname: string, text: string, mime?: string): boolean {
  return blobDownload(fname, text, mime);
}
/** HTML-escape for strings interpolated into generated HTML documents (board pack, reports). */
export const esc = (s: unknown): string =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** The shared code column of a `.req-list` (requirement or control ids): as wide as its longest code, so the titles line up. */
export const codeWidth = (codes: string[]): Record<string, string> => ({ "--code-w": `${Math.min(18, Math.max(5, ...codes.map((x) => x.length)) + 1)}ch` });

/* ---------- WS7: server times, shown in the reader's time zone (lib/timeZone.ts) ---------- */
/** What a stored time value is: an instant (shown with its time and zone), a calendar day (a date only: never given a time it does not
 *  have), or some other text (shown as it is). Older records keep day strings ("2026-11-28"); newer ones keep the instant. */
export type WhenValue = { kind: "instant"; ms: number } | { kind: "day"; day: string } | { kind: "text"; text: string };
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;
const UTC_STAMP_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(:\d{2})? UTC$/;
const NAMED_DAY_RE = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})$/;
export function parseWhen(v: unknown): WhenValue | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? { kind: "instant", ms: v.getTime() } : null;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? { kind: "instant", ms: v } : null;
  const s = String(v).trim();
  const d = DAY_RE.exec(s);
  if (d) { const ms = Date.UTC(+d[1], +d[2] - 1, +d[3]); return new Date(ms).toISOString().slice(0, 10) === s ? { kind: "day", day: s } : { kind: "text", text: s }; }
  if (INSTANT_RE.test(s)) { const ms = Date.parse(s); if (Number.isFinite(ms)) return { kind: "instant", ms }; }
  const u = UTC_STAMP_RE.exec(s); // the server's older "2026-11-28 14:09 UTC" stamps
  if (u) { const ms = Date.parse(`${u[1]}T${u[2]}${u[3] ?? ":00"}Z`); if (Number.isFinite(ms)) return { kind: "instant", ms }; }
  const n = NAMED_DAY_RE.exec(s); // older days written for reading ("28 Oct 2026", "01 Dec 2026")
  if (n) { const m = MON.indexOf(n[2]) + 1; const day = `${n[3]}-${String(m).padStart(2, "0")}-${n[1].padStart(2, "0")}`; if (m > 0 && parseWhen(day)?.kind === "day") return { kind: "day", day }; }
  return { kind: "text", text: s };
}
/** Short names for zones whose English name the browser only knows as an offset (it says "GMT+5" for Pakistan). No daylight saving in these. */
const ZONE_ABBR: Record<string, string> = {
  "Asia/Karachi": "PKT", "Asia/Kolkata": "IST", "Asia/Calcutta": "IST", "Asia/Dubai": "GST", "Asia/Muscat": "GST", "Asia/Riyadh": "AST", "Asia/Qatar": "AST", "Asia/Bahrain": "AST",
  "Asia/Kuwait": "AST", "Asia/Singapore": "SGT", "Asia/Tokyo": "JST", "Asia/Hong_Kong": "HKT", "Africa/Nairobi": "EAT", "Africa/Lagos": "WAT",
};
const tzName = (ms: number, tz: string, locale: string) => {
  try { return new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: "short" }).formatToParts(ms).find((p) => p.type === "timeZoneName")?.value ?? ""; } catch { return ""; }
};
/** The zone's abbreviation at that instant ("PKT", "GMT", "BST", "EST", "CET"), else its offset ("GMT+4"). */
export function zoneAbbr(tz: string, ms: number): string {
  if (tz === "UTC" || tz === "Etc/UTC") return "UTC";
  const us = tzName(ms, tz, "en-US"); if (us && !/^GMT[+-]/.test(us)) return us;
  const gb = tzName(ms, tz, "en-GB"); if (gb && !/^GMT[+-]/.test(gb)) return gb;
  return Object.hasOwn(ZONE_ABBR, tz) ? ZONE_ABBR[tz] : us || gb || tz;
}
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A calendar day as "1 Dec 2026" (no time zone: the day is the day). */
export function formatDay(day: string): string { const d = DAY_RE.exec(day); return d ? `${+d[3]} ${MON[+d[2] - 1]} ${d[1]}` : day; }
const zoned = (ms: number, tz: string) => {
  let f: Intl.DateTimeFormat;
  try { f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); }
  catch { f = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return { y: p.year, m: p.month, d: p.day, hh: p.hour === "24" ? "00" : p.hour, mm: p.minute };
};
/** An instant in a zone, "1 Dec 2026, 14:09 PKT". */
export function formatInstant(ms: number, tz: string): string {
  const z = zoned(ms, tz); return `${+z.d} ${MON[+z.m - 1]} ${z.y}, ${z.hh}:${z.mm} ${zoneAbbr(tz, ms)}`;
}
/** The day of an instant in a zone, "1 Dec 2026". */
export function formatInstantDay(ms: number, tz: string): string { const z = zoned(ms, tz); return `${+z.d} ${MON[+z.m - 1]} ${z.y}`; }
/** The time of day of an instant in a zone, with the zone's name: "14:09 PKT". */
export function formatClock(ms: number, tz: string): string { const z = zoned(ms, tz); return `${z.hh}:${z.mm} ${zoneAbbr(tz, ms)}`; }
/** Any stored time value for reading: an instant with its time and zone, a day as a date only, other text as it is ("" for none). */
export function formatWhen(v: unknown, tz: string): string {
  const w = parseWhen(v); if (!w) return "";
  return w.kind === "instant" ? formatInstant(w.ms, tz) : w.kind === "day" ? formatDay(w.day) : w.text;
}
/** How long ago (or until), for lists: "just now", "5m ago", "2h ago", "3d ago"; a week or more shows the date in the zone. */
export function relTime(ms: number, now: number, tz: string): string {
  const s = Math.round((ms - now) / 1000); const a = Math.abs(s);
  if (a < 45) return "just now";
  const f = new Intl.RelativeTimeFormat("en", { numeric: "always", style: "narrow" });
  if (a < 3600) return f.format(Math.round(s / 60), "minute");
  if (a < 86400) return f.format(Math.round(s / 3600), "hour");
  if (a < 7 * 86400) return f.format(Math.round(s / 86400), "day");
  return formatInstantDay(ms, tz);
}
/** A value's sort key: instants and days on one time line (a day from its start in UTC); text and nothing sort first. */
export const whenSortKey = (v: unknown): number => { const w = parseWhen(v); return !w ? 0 : w.kind === "instant" ? w.ms : w.kind === "day" ? Date.parse(`${w.day}T00:00:00Z`) : 0; };
