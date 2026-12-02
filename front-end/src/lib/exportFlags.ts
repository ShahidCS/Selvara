/* Phase 3c-1c (owner decision 1): a table export that holds a value that looks like a secret (lib/secretPatterns.ts: access keys, live
   payment keys, tokens, private key blocks, "password: ..." written into text, ...) is refused, and company admins review it. Shared by the
   server (server/ws/exportFlags.ts, which decides) and the demonstration build (services/exports.ts), so both refuse the same exports.
   - The refusal says how many values were found and where (the column and the record), never the values.
   - A review record (kind export-flag) keeps who asked, which export, the filters, the count and the locations; never a value.
   - A different company admin decides (never the person who asked, even when they are a company admin): allow once (the same export, same
     dataset and same filters, once within 24 hours, with the values as they are), refuse, block this person (their later flagged exports are
     refused at once) or block for the whole company (everyone's). Lifting a block needs a second company admin (EXPORT_UNBLOCK_KIND).
   A credential-named column is not a flag: it is always left empty (the response guard's field rule). */
import type { ExportColumn, ExportFilter } from "./exportDatasets";
import { secretKindOf } from "./secretPatterns";

export const EXPORT_FLAG_KIND = "export-flag";
/** The refusal's code: the export held secret-looking values (status 403). */
export const EXPORT_FLAGGED = "EXPORT_FLAGGED";
/** How long an "Allow once" stays usable. */
export const FLAG_ALLOW_MS = 24 * 3600_000;
/** The locations kept on a review record (the count is always the full count). */
export const FLAG_LOCATIONS_MAX = 200;
export type FlagStatus = "Pending" | "Allowed" | "Refused" | "Blocked-person" | "Blocked-company" | "Used" | "Expired";
export const FLAG_STATUSES: readonly FlagStatus[] = ["Pending", "Allowed", "Refused", "Blocked-person", "Blocked-company", "Used", "Expired"];
export type FlagDecision = "allow" | "refuse" | "block-person" | "block-company";
/** Each decision: its button, the status it gives the flag and its audit action. */
export const FLAG_DECISIONS: Record<FlagDecision, { label: string; status: FlagStatus; action: string }> = {
  allow: { label: "Allow once", status: "Allowed", action: "export.secret.allowed" },
  refuse: { label: "Refuse", status: "Refused", action: "export.secret.refused" },
  "block-person": { label: "Block this person", status: "Blocked-person", action: "export.secret.blocked.person" },
  "block-company": { label: "Block for the whole company", status: "Blocked-company", action: "export.secret.blocked.company" },
};
export const isFlagDecision = (v: unknown): v is FlagDecision => typeof v === "string" && Object.hasOwn(FLAG_DECISIONS, v);
/** How a flag's status reads on screen (with its icon: never colour alone). */
export const FLAG_STATUS_TEXT: Record<FlagStatus, string> = {
  Pending: "Waiting for review", Allowed: "Allowed once", Refused: "Refused", "Blocked-person": "Blocked (person)", "Blocked-company": "Blocked (company)", Used: "Used", Expired: "Expired",
};
export const OWN_FLAG = "You asked for this export: another company admin decides.";
export const FLAG_ADMIN_ONLY = "Only a company admin decides a flagged export.";

/** Where a value was found: the column's header and the record (its id, or its row number in the file). Never the value. */
export interface FlagLocation { column: string; record: string }
export interface ExportFlag {
  id: string; requesterId: string; requesterName: string; dataset: string; datasetLabel: string;
  /** the filters as the table sent them, and their canonical form (what "the same export" compares) */ filter: ExportFilter; filterKey: string;
  count: number; locations: FlagLocation[]; createdAt: number; status: FlagStatus;
  decidedBy?: string; decidedById?: string; decidedAt?: number; note?: string;
  /** Allowed: usable until (ms) */ allowedUntil?: number; usedAt?: number;
}
export interface FlagBlock { by: string; byId: string; at: number; note?: string; flagId?: string }
/** The company's blocks: company-wide (or null) and per person (member id → the block, with the person's name). */
export interface FlagBlocks { company: FlagBlock | null; people: Record<string, FlagBlock & { name: string }> }
const blockOf = (v: unknown): FlagBlock | null => {
  const b = v as Partial<FlagBlock> | null;
  return b && typeof b === "object" && typeof b.by === "string" && typeof b.at === "number" ? { by: b.by, byId: String(b.byId ?? ""), at: b.at, ...(b.note ? { note: String(b.note) } : {}), ...(b.flagId ? { flagId: String(b.flagId) } : {}) } : null;
};
/** The blocks as stored (a missing or malformed value: no block). */
export function flagBlocksOf(v: unknown): FlagBlocks {
  const x = (v && typeof v === "object" ? v : {}) as { company?: unknown; people?: unknown };
  const people: FlagBlocks["people"] = {};
  if (x.people && typeof x.people === "object" && !Array.isArray(x.people)) for (const [id, b] of Object.entries(x.people as Record<string, unknown>)) {
    const k = blockOf(b); if (k) people[id] = { ...k, name: String((b as { name?: unknown }).name ?? "") };
  }
  return { company: blockOf(x.company), people };
}
/** Whether this person's flagged exports are refused at once: the company-wide block first, then theirs. */
export const blockedFor = (b: FlagBlocks, userId: string): "company" | "person" | null => (b.company ? "company" : Object.hasOwn(b.people, userId) ? "person" : null);

/** The canonical form of an export's filters: tab, search text (trimmed) and the filters that are set, sorted. */
export function exportFilterKey(f: ExportFilter | null | undefined): string {
  const tab = f?.tab ? String(f.tab) : ""; const q = String(f?.q ?? "").trim();
  const filters = Object.entries(f?.filters ?? {}).filter(([, v]) => v !== undefined && v !== null && String(v) !== "").map(([k, v]) => [k, String(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify([tab, q, filters]);
}
/** The search text or a filter looks like a secret: refused before anything is stored (a flag keeps the filters). */
export function filterLooksSecret(f: ExportFilter | null | undefined): boolean {
  return [f?.tab, f?.q, ...Object.values(f?.filters ?? {})].some((v) => typeof v === "string" && !!secretKindOf(v));
}
export const FILTER_SECRET_MSG = "The search text or a filter looks like a secret. Remove it, then export again.";

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,59}$/;
/* eslint-disable @typescript-eslint/no-explicit-any */
/** A row's reference for a location: its id (or a requirement's framework and reference), else its row number in the file. */
export function rowRef(row: any, i: number): string {
  const pick = (v: unknown) => ((typeof v === "string" || typeof v === "number") && SAFE_REF.test(String(v)) && !secretKindOf(String(v)) ? String(v) : null);
  return pick(row?.id) ?? (row?.fw && row?.ref ? pick(`${row.fw} ${row.ref}`) : null) ?? `row ${i + 1}`;
}
/** The secret-looking values in an export's cells (`cells[i]` is row `rows[i]` by column header): how many, and where (at most FLAG_LOCATIONS_MAX). */
export function findSecretCells(columns: readonly ExportColumn[], rows: readonly any[], cells: readonly Record<string, unknown>[]): { count: number; locations: FlagLocation[] } {
  let count = 0; const locations: FlagLocation[] = [];
  cells.forEach((c, i) => {
    for (const col of columns) {
      const v = c[col.header]; if (v === undefined || v === null || typeof v === "number" || typeof v === "boolean") continue;
      if (!secretKindOf(String(v))) continue;
      count++; if (locations.length < FLAG_LOCATIONS_MAX) locations.push({ column: col.header, record: rowRef(rows[i], i) });
    }
  });
  return { count, locations };
}
/** "Model in AI-3; Detail in CM-1; and 4 more" (column and record only). */
export function locationsText(locations: readonly FlagLocation[], count: number, max = 5): string {
  const shown = locations.slice(0, max).map((p) => `${p.column} in ${p.record}`);
  return `${shown.join("; ")}${count > shown.length ? `; and ${count - shown.length} more` : ""}`;
}
const looks = (n: number) => (n === 1 ? "1 value looks" : `${n} values look`);
/** The refusal the person sees (no values). `blocked`: refused at once by a block, without review. */
export function flagRefusal(count: number, locations: readonly FlagLocation[], blocked: "person" | "company" | null): string {
  const head = `Export refused: ${looks(count)} like a secret (${locationsText(locations, count)}).`;
  if (blocked === "company") return `${head} Exports with secret-looking values are blocked for the whole company, so it was refused without review. Company admins have been told.`;
  if (blocked === "person") return `${head} A company admin has blocked exports with secret-looking values for you, so it was refused without review. Company admins have been told.`;
  return `${head} Company admins have been asked to review it; you will get a notice when one decides. If they allow it, run the same export again (same filters) within 24 hours.`;
}
/** An "Allow once" that covers this run: the same person, dataset and filters, still within its 24 hours, and no value in a location the
 *  admin did not see. */
export function allowanceCovers(f: ExportFlag, who: string, dataset: string, filterKey: string, found: { count: number; locations: readonly FlagLocation[] }, now: number): boolean {
  if (f.status !== "Allowed" || f.requesterId !== who || f.dataset !== dataset || f.filterKey !== filterKey || !(Number(f.allowedUntil) > now)) return false;
  if (found.count > f.count) return false;
  const seen = new Set(f.locations.map((p) => `${p.column}\u0000${p.record}`));
  return found.locations.every((p) => seen.has(`${p.column}\u0000${p.record}`));
}
