/* Server-only. Audit Logs (Admin Console) in production, GAP-083 (Low batch 3b): what the list, the RoPA register and the evidence package read.
   The routes are in admin.ts: platform staff only, reads (no elevation), and every file that leaves records who took it first.
   - The list pages through the platform's own entries, newest first, optionally for a range of whole UTC days and one exact action.
   - The platform's Record of Processing Activities (GDPR Article 30) is kept in the code (src/data/platform.json, ROPA) and changes only by a
     reviewed release; the server serves it read-only. It is a draft for the data protection officer's review (org rule).
   - The evidence package is a range of the platform log with the RoPA register, SHA-256 digests and the chain's state and head.
   - Owner decision 2026-12-05: each of the three files (the log for a range of days, the register, a package) is a request another elevated
     super admin approves (EXPORT_KIND); the requester then downloads it once, within 24 hours of the approval (exportAsk, EXPORT_GRANT). */
import { createHash } from "node:crypto";
import plat from "@/data/platform.json";
import { reasonBlock } from "@/lib/rules";
import { scalarText } from "./text";
import type { PlatformAuditRow } from "./platform";

/** Entries a page of the list holds (the screen's earlier fixed 300, now with older pages). */
export const LIST_PAGE = 300;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACTION = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const DAY = 86_400_000;
/** The start of a UTC day written YYYY-MM-DD, or NaN (a day that does not exist, such as 2027-02-30, is refused). */
export function dayStart(v: string): number {
  if (!ISO_DAY.test(v)) return NaN;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== v ? NaN : ms;
}
/** A range of whole UTC days, [first day 00:00, last day + 1 day), or the reason it is refused. */
export function dayRange(from: string, to: string): { start: number; end: number } | string {
  const start = dayStart(from); const last = dayStart(to);
  if (Number.isNaN(start) || Number.isNaN(last)) return "Choose the first and last day.";
  if (start > last) return "The first day must be on or before the last day.";
  return { start, end: last + DAY };
}

export interface ListQuery { from: number; to: number; before: number | null; action: string | null }
const LIST_NAMES = new Set(["from", "to", "before", "action"]);
/** The list's query string: `from` and `to` (whole UTC days, either or both), `before` (the entry number a page continues from) and `action`
 *  (one exact action). Deny by default: an unknown name, a name given twice or a value of the wrong form is refused, nothing is guessed. */
export function listQuery(q: Record<string, string[]> | undefined): ListQuery | string {
  const one: Record<string, string> = {};
  for (const [k, v] of Object.entries(q ?? {})) {
    if (!LIST_NAMES.has(k)) return "Unknown filter.";
    if (v.length !== 1) return "Give each filter once.";
    one[k] = v[0];
  }
  let from = 0; let to = Number.MAX_SAFE_INTEGER;
  if (one.from !== undefined) { from = dayStart(one.from); if (Number.isNaN(from)) return "Choose the first day as YYYY-MM-DD."; }
  if (one.to !== undefined) { const last = dayStart(one.to); if (Number.isNaN(last)) return "Choose the last day as YYYY-MM-DD."; to = last + DAY; }
  if (from >= to) return "The first day must be on or before the last day.";
  let before: number | null = null;
  if (one.before !== undefined) { if (!/^[1-9]\d{0,14}$/.test(one.before)) return "That page is not available."; before = Number(one.before); }
  let action: string | null = null;
  if (one.action !== undefined) { if (!ACTION.test(one.action)) return "Unknown action."; action = one.action; }
  return { from, to, before, action };
}

export interface RopaActivity { id: string; scope: string; name: string; purpose: string; basis: string; subjects: string; data: string; recipients: string; transfers: string; retention: string; tom: string }
const FIELDS = ["id", "scope", "name", "purpose", "basis", "subjects", "data", "recipients", "transfers", "retention", "tom"] as const;
/** The platform's register, as text only (a field that is not text is left empty, never passed through). */
export const PLATFORM_ROPA: readonly RopaActivity[] = Object.freeze((plat.ROPA as Record<string, unknown>[]).map((a) =>
  Object.freeze(Object.fromEntries(FIELDS.map((k) => [k, typeof a[k] === "string" ? a[k] : ""])) as unknown as RopaActivity)));
export const ROPA_NOTE = "The platform's Record of Processing Activities (GDPR Article 30), kept with the code and changed only by a reviewed release. A draft for the data protection officer's review: confirm it before relying on it.";

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
export const PACKAGE_NOTE = "Evidence package of the platform audit log for an auditor. manifest.entriesSha256 is the SHA-256 of JSON.stringify(entries) and manifest.ropaSha256 of JSON.stringify(ropa) (compact, UTF-8). Entries are oldest first; each carries the database's own hash chain position (chainN) and hash. manifest.chainHead is the head of the platform chain when the package was made: keep it outside Selvara. \"Check an export\" in the Admin Console says whether the log still contains it, and the daily signed checkpoint (CONTROLS LOG-05) covers it from the next day. The package itself is not signed. The RoPA register is a draft for the data protection officer's review.";
/** The package file: the entries (oldest first), the register and the manifest. `id` and `at` come from the route. */
export function buildPackage(o: { id: string; at: number; by: string; from: string; to: string; rows: PlatformAuditRow[]; chainHead: { scope: string; n: number; hash: string; at: string }; firstBad: number | null }) {
  const entries = o.rows.slice().reverse().map((e) => ({ seq: e.seq, at: new Date(e.at).toISOString(), actor: e.actor, action: e.action, target: e.target, ip: e.ip, chainN: e.chainN, hash: e.hash }));
  const ropa = PLATFORM_ROPA.map((a) => ({ ...a }));
  const entriesSha256 = sha256(JSON.stringify(entries)); const ropaSha256 = sha256(JSON.stringify(ropa));
  const manifest = { algorithm: "SHA-256", range: { from: o.from, to: o.to, timeZone: "UTC" }, entries: entries.length, entriesSha256, ropaActivities: ropa.length, ropaSha256,
    chainVerified: o.firstBad === null, firstBad: o.firstBad, chainHead: o.chainHead };
  const content = JSON.stringify({ package: o.id, generated: new Date(o.at).toISOString(), generatedBy: o.by, manifest, entries, ropa, note: PACKAGE_NOTE }, null, 2);
  return { content, entries: entries.length, entriesSha256, ropaSha256, ropaActivities: ropa.length };
}
/** A package's reference: when it was made (UTC, to the minute) and 3 random bytes, so two made in the same minute differ. */
export const packageId = (at: number, rnd: string) => `PEXP-${new Date(at).toISOString().slice(0, 16).replace(/[-:T]/g, "")}-${rnd.toUpperCase()}`;

/* ---------------- owner decision 2026-12-05: a platform export is a request a second elevated super admin approves ---------------- */
/** The platform approval kind of an export request (24 hours to decide, as every platform request). */
export const EXPORT_KIND = "platform-audit-export";
/** What an approval grants: one download by the requester, within MS of the approval. `NS` holds the grant (set when the request is approved,
 *  taken atomically by the download: single use, as the elevation's passkey challenge); `USED_NS` only lets the list say it was downloaded. */
export const EXPORT_GRANT = { NS: "platform-export", USED_NS: "platform-export-used", MS: 24 * 3600_000 } as const;
export type ExportWhat = "log" | "ropa" | "package";
/** An export request as asked and approved: what, the days (the log and a package) or the format (the register), and why. */
export interface ExportAsk { what: ExportWhat; from: string; to: string; format: "csv" | "json"; reason: string }
const field = (v: unknown, max: number) => scalarText(v).slice(0, max).trim();
/** The request's details from a body, or why they are refused (deny by default: only the three exports, whole UTC days, a known format, a
 *  reason of at least 10 characters). */
export function exportAsk(b: Record<string, unknown>): ExportAsk | string {
  const what = field(b.what, 10); const reason = field(b.reason, 300);
  if (what !== "log" && what !== "ropa" && what !== "package") return "Choose what to export: the platform log, the RoPA register or an evidence package.";
  let from = ""; let to = ""; let format: "csv" | "json";
  if (what === "ropa") { const f = field(b.format, 4); if (f !== "json" && f !== "csv") return "Choose JSON or CSV."; format = f; }
  else { from = field(b.from, 10); to = field(b.to, 10); const range = dayRange(from, to); if (typeof range === "string") return range; format = what === "log" ? "csv" : "json"; }
  const short = reasonBlock(reason); if (short) return short;
  return { what, from, to, format, reason };
}
/** The request's title, as the requests lists and the platform log show it. */
export const exportTitle = (a: Pick<ExportAsk, "what" | "from" | "to" | "format">) => (a.what === "log" ? `Export the platform log, ${a.from} to ${a.to} (UTC), CSV`
  : a.what === "ropa" ? `Export the platform's RoPA register, ${a.format.toUpperCase()}` : `Generate an evidence package of the platform log, ${a.from} to ${a.to} (UTC)`);
/** One open request per person and export (two people may each ask for the same one: each downloads only their own). */
export const exportSubject = (userId: string, a: ExportAsk) => `${userId}:${a.what}:${a.what === "ropa" ? a.format : `${a.from}..${a.to}`}`;
/** What the grant holds: whose it is, and when it was approved. */
export interface ExportGrant { requestedBy: string; approvedAt: number }
