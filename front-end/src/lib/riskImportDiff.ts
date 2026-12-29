/* Staged risk imports: what the approver sees before deciding (owner decision 2026-12-06, item 5). For each staged row: the fields of an
 * updated risk that change, each with its current value and its imported value (the unchanged fields are only counted), or every value of a
 * new risk. The server (server/ws/risk.ts, GET ws/risk-imports/:id) and the demonstration (features/risk) compute it from the staged rows and
 * the register as it is now, with the same rules that applying the import uses, so the screen shows what approving does and holds no more
 * than it shows. Shared here: the fields and their labels, the comparison, who may read it and the words. Pure, no state. */
import type { ImportScale } from "./riskImportScale";
import { approvalBlock, type ApprovalFacts, type Decider } from "./rules";

/** The fields an import can change, in the order the approver reads them. */
export const IMPORT_DIFF_FIELDS = [
  ["title", "Title"], ["desc", "Description"], ["cat", "Category"], ["owner", "Owner"],
  ["l", "Inherent likelihood"], ["i", "Inherent impact"], ["cl", "Current likelihood"], ["ci", "Current impact"], ["rl", "Residual likelihood"], ["ri", "Residual impact"],
  ["treat", "Treatment"], ["planned", "Planned date"], ["status", "Status"], ["review", "Review"],
] as const;
export type ImportDiffField = (typeof IMPORT_DIFF_FIELDS)[number][0];
/** A risk's values as the approver reads them (people by name). `ownerKey` compares the owner (the server: the user id; the demonstration:
 *  the name key) and is never sent. */
export interface ImportDiffValues { values: Record<ImportDiffField, string>; ownerKey: string }
export interface ImportDiffChange { field: ImportDiffField; label: string; current: string; imported: string }
/** `since`: whether the register changed under this row after the import was staged. `same` and `changed` compare the risk's version with
 *  the one staged; `created`: the id was not in the register when staged and is now; `removed`: it was and is not; `unknown`: the import was
 *  staged before versions were kept. Null for a row that names no risk that existed when it was staged. */
export type ImportDiffSince = "same" | "changed" | "created" | "removed" | "unknown" | null;
/** One staged row. `kind`: what approving does with it: `update` an existing risk, `new` a risk, `closed` leave a closed risk as it is,
 *  `waiting` leave a risk whose acceptance waits for a decision as it is, `skipped` (the demonstration only) nothing. `changes`: for an update the fields that change, for a new risk every value (current empty). */
export interface ImportDiffRow {
  n: number; id: string; title: string; kind: "update" | "new" | "closed" | "waiting" | "skipped";
  changes: ImportDiffChange[]; unchanged: number; since: ImportDiffSince; notes: string[];
}
export interface ImportDiffCounts { rows: number; update: number; new: number; closed: number; waiting: number; skipped: number; changedSince: number }
/** A page of a staged import's diff (rows `from` to `from + IMPORT_DIFF_PAGE`), with the counts of the whole file. `mine`: the reader
 *  staged it (they may withdraw it, never decide it). */
export interface ImportDiff {
  approvalId: string; fileName: string; stagedBy: string; stagedAt: number; expiresAt: number; mine: boolean;
  counts: ImportDiffCounts; from: number; page: number; rows: ImportDiffRow[];
  /** the scale the importer chose for the file's scores (absent: staged before it was recorded) and how many scores were converted */ scale?: ImportScale; converted: number;
}

/** Rows of the diff in one answer: an import holds up to 5,000 rows, and a page stays far under the 4.5 MB an answer may carry. */
export const IMPORT_DIFF_PAGE = 100;
export const IMPORT_DIFF_DENY = "Only an admin who may decide this import, or the person who imported it, can see its changes.";
export const IMPORT_WAITING_NOTE = "An acceptance of this risk is awaiting a decision, so the import leaves it unchanged. Decide or withdraw the acceptance, then import the row again.";
export const IMPORT_DIFF_GONE = "The staged import is no longer available.";

/** Who may read a staged import's changes: the person who staged it, or someone who could decide it now (approvalBlock: an approver role,
 *  not the requester, not forbidden, not already voted, pending and not expired). Anyone else is refused. Deny by default. */
export function importDiffBlock(d: Decider, a: ApprovalFacts, now: number): string | null {
  if (!!d.key && d.key === a.requestedBy) return a.status !== "Pending" ? `Request is ${a.status.toLowerCase()}.` : a.expiresAt <= now ? "Request has expired." : null;
  if (!a.approverRoles.includes(d.base)) return IMPORT_DIFF_DENY;
  return approvalBlock(d, a, now);
}

/** The changes from `before` to `after`: every value of a new risk (`before` null), or only the fields that differ and how many do not.
 *  The owner is compared by `ownerKey` (a person, not a spelling of their name). */
export function importChanges(before: ImportDiffValues | null, after: ImportDiffValues): { changes: ImportDiffChange[]; unchanged: number } {
  const changes: ImportDiffChange[] = []; let unchanged = 0;
  for (const [field, label] of IMPORT_DIFF_FIELDS) {
    const imported = after.values[field];
    if (!before) { changes.push({ field, label, current: "", imported }); continue; }
    const current = before.values[field];
    const same = field === "owner" ? before.ownerKey === after.ownerKey && (!!before.ownerKey || current === imported) : current === imported;
    if (same) unchanged++; else changes.push({ field, label, current, imported });
  }
  return { changes, unchanged };
}

/** The counts over every row of a diff. */
export function importDiffCounts(rows: readonly ImportDiffRow[]): ImportDiffCounts {
  const n = (k: ImportDiffRow["kind"]) => rows.filter((r) => r.kind === k).length;
  return { rows: rows.length, update: n("update"), new: n("new"), closed: n("closed"), waiting: n("waiting"), skipped: n("skipped"), changedSince: rows.filter((r) => r.since && r.since !== "same").length };
}

/** What the screen says about a row whose risk changed after the import was staged (shown with a warning icon, never colour alone). */
export const IMPORT_SINCE_TEXT: Record<Exclude<ImportDiffSince, null | "same">, string> = {
  changed: "This risk changed after the import was staged. The current values are shown.",
  created: "A risk with this ID was added to the register after the import was staged.",
  removed: "This risk is no longer in the register.",
  unknown: "The import was staged before versions were kept, so whether this risk changed since is not known. The current values are shown.",
};
/** "4 fields unchanged" */
export const unchangedText = (n: number) => `${n} field${n === 1 ? "" : "s"} unchanged`;
