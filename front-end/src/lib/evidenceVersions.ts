/* Which version of an evidence item an external auditor sees (BP-013), and what its files must be before it is accepted (BP-016). Shared by
   the server (which decides) and the screens and demonstration. An auditor sees accepted content only: the item as it is while it is
   accepted, or, while a newer version waits for review or was rejected, the last version that was accepted. */

import { withoutAccessReason, withoutDecision } from "./engagementWork";

/** An attachment as both builds store it (the demonstration's have no id). */
export interface FileLike { id?: string; localId?: string; name: string; scan?: { status?: string } }
/** The accepted content of an item, kept from the moment a change sends it back to review until it is accepted again. Files are named by key:
 *  their bytes and details stay in the item's attachments and earlier files. */
export interface AcceptedVersion {
  ver: number; name: string; type: string; kind?: string; note?: string; updated: string; controls?: string[]; validUntil?: string;
  review: { status: string; by?: string; byId?: string; at?: string; note?: string }; files: string[];
}
/** What the rules read of an item (the server's Evidence; the demonstration's items, whose fields may be missing). */
export interface VersionedEvidence {
  name: string; type: string; kind?: string; note?: string; updated: string; ver: number; controls?: string[]; validUntil?: string;
  attachments?: FileLike[]; retained?: FileLike[]; history?: { ver: number; note: string; at?: string; removed?: unknown }[];
  review?: { status: string; by?: string; byId?: string; at?: string; note?: string }; accepted?: AcceptedVersion; by?: string;
}
export const fileKey = (f: FileLike): string => f.id ?? f.localId ?? f.name;

/** Call before a change that sends an item back to review: an accepted item keeps its accepted content for the auditors it is shared with. */
export function keepAccepted(e: VersionedEvidence): void {
  if (e.review?.status !== "Accepted") return; // a later version waits already: the content kept before stays
  e.accepted = { ver: e.ver, name: e.name, type: e.type, kind: e.kind, note: e.note, updated: e.updated, controls: e.controls ? [...e.controls] : undefined, validUntil: e.validUntil,
    review: { ...e.review }, files: (e.attachments ?? []).map(fileKey) };
}
/** Whether an auditor may see anything of the item: it is accepted, or a version of it was (and that content was kept). */
export const auditorSees = (e: VersionedEvidence): boolean => e.review?.status === "Accepted" || !!e.accepted;

/** A file as it was in its version: when, by whom and why a later version removed it tells of that version. */
function asAttached(f: FileLike): FileLike {
  const x: Record<string, unknown> = { ...f }; for (const k of ["ver", "removedInVer", "removedAt", "removedBy", "removedById", "note"]) delete x[k];
  return x as unknown as FileLike;
}
/** The item as an external auditor sees it, or null when no version was accepted. Earlier versions, and the files and notes of versions that
 *  were never accepted, are left out: the history holds the accepted version only. Nothing tells that a newer version exists: who reviews it is
 *  never named, and the record reads as last changed when the version shown was accepted. */
export function auditorVersion<E extends VersionedEvidence>(e: E): E | null {
  if (!auditorSees(e)) return null;
  const { accepted: kept, ...rest } = e as E & { reviewer?: unknown; _stamps?: object }; const live = e.review?.status === "Accepted"; const a = live ? null : kept!;
  delete rest.reviewer; // asked again for a newer version: naming them only at times would tell that there is one (the review says who accepted it)
  const first = rest._stamps ?? { createdAt: e.history?.[0]?.at ?? e.updated, createdBy: e.by ?? null };
  const ver = a ? a.ver : e.ver;
  const files = a ? [...(e.attachments ?? []), ...(e.retained ?? [])].filter((f) => a.files.includes(fileKey(f))).map(asAttached) : e.attachments ?? [];
  return {
    ...rest, ...(a ? { ver, name: a.name, type: a.type, kind: a.kind, note: a.note, updated: a.updated, controls: a.controls, validUntil: a.validUntil, review: a.review,
      _stamps: { ...first, updatedAt: a.review.at ?? a.updated, updatedBy: a.review.by ?? null } } : {}),
    attachments: files, retained: [],
    history: (e.history ?? []).filter((h) => h.ver === ver).map(({ removed, ...h }) => (removed ? { ...h, note: "A file was removed from the version before" } : h)),
  } as unknown as E;
}

/** BP-013: management shares accepted evidence only. */
export const evidenceShareBlock = (id: string, status: string | undefined): string | null =>
  (status === "Accepted" ? null : `Evidence ${id} is not accepted yet. It can be shared with an auditor once a reviewer accepts it.`);

/** BP-013: why a Pass stopped counting, as an auditor reads it: that its evidence no longer supports it, never that a newer version waits, was
 *  edited or lost a file (they see the accepted version only). Expiry is said as it is: the record shows its last day. */
export const PASS_UNBACKED = "The evidence this Pass named no longer supports it. Test again.";
export const neutralNote = (note: string): string => (/^The evidence this Pass named \(EV-[^)]*\) (?!expired on ).* Test again\.$/.test(note) ? PASS_UNBACKED : note);
export function neutralEntry(action: string, target: string): string {
  if (action === "test.result.reset") return target.replace(/, evidence EV-\S+ .*$/, ", the evidence it named no longer supports it");
  if (action !== "control.status.changed" && action !== "control.status.held") return target;
  return target.replace(/: evidence EV-\S+ (?!expired on ).* and no other (?:unexpired )?independent evidence supports it$/, ": no unexpired independent evidence supports it");
}
/** What an entry says of the freeze of an engagement, which may be another one than the auditor's. */
const withoutFreezeMark = (target: string) => target.replace(/; (added after the freeze of|allowed while the populations of) AUD-.*$/, "");
/** BP-013: what an external auditor reads of the history of evidence and of an evidence request: when a version was accepted or expired, and
 *  that the request was answered or returned; never the files, notes or changes of a version that is not accepted (null: left out). Of a
 *  control's exception: its outcome, never who decided it or why. */
export function auditorEntry<E extends { action: string; target: string; actor: string; changes?: object | null }>(kind: string, e: E): E | null {
  if (kind === "evidence") return ["evidence.accepted", "evidence.expired"].includes(e.action) ? { ...e, target: withoutFreezeMark(e.target), changes: null } : null;
  if (kind !== "evidence-request") return withoutDecision(withoutAccessReason({ ...e, target: neutralEntry(e.action, e.target) }));
  if (e.action.startsWith("evidence.request.file.") || !e.action.startsWith("evidence.request.")) return null;
  const id = /^[A-Za-z0-9-]+/.exec(e.target)?.[0] ?? "";
  if (e.action === "evidence.request.submitted") return { ...e, target: `${id}: answered by ${e.actor}; under the company's review`, changes: null };
  if (e.action === "evidence.request.returned") return { ...e, target: `${id}: returned to its assignee`, changes: null };
  return { ...e, changes: e.changes ? Object.fromEntries(Object.entries(e.changes).filter(([f]) => f !== "evidenceIds")) : e.changes };
}

/* ---------- BP-016: accepted evidence has a file ---------- */
export const EVIDENCE_NO_FILE = "This evidence has no file. Attach the file it refers to before it is accepted.";
export const EVIDENCE_NOT_SCANNED_ACK = "Files of this evidence were not scanned for malware. Confirm that you know this before you accept it.";
/** How many of the files were not scanned for malware (no scanner was set up when they were added). */
export const unscannedFiles = (e: { attachments?: FileLike[] }): number => (e.attachments ?? []).filter((f) => !f.scan?.status || f.scan.status === "Not scanned").length;
/** Why the item's files stop its acceptance, or null. `ack`: the reviewer confirmed they know the files were not scanned. */
export function evidenceFilesBlock(e: { attachments?: FileLike[] }, ack: boolean): string | null {
  const files = e.attachments ?? []; if (!files.length) return EVIDENCE_NO_FILE;
  for (const f of files) {
    const s = f.scan?.status; if (!s || s === "Clean" || s === "Not scanned") continue;
    return s === "Pending" ? `The malware scan of ${f.name} has not finished. Accept this evidence once it has.` : `The malware scan did not clear ${f.name}. Remove the file before this evidence is accepted.`;
  }
  return unscannedFiles(e) && !ack ? EVIDENCE_NOT_SCANNED_ACK : null;
}
/** Whether an item was accepted without a file (before BP-016): it stays accepted, but supports no new Pass. */
export const acceptedWithoutFile = (e: { review?: { status?: string }; attachments?: unknown[] }): boolean => e.review?.status === "Accepted" && !(e.attachments ?? []).length;
/** The Evidence list's filter that finds them. */
export const WITHOUT_FILE = "Accepted without a file";
