/* Which version of an evidence item an external auditor sees (BP-013), and what its files must be before it is accepted (BP-016). Shared by
   the server (which decides) and the screens and demonstration. An auditor sees accepted content only: the item as it is while it is
   accepted, or, while a newer version waits for review or was rejected, the last version that was accepted. */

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
  attachments?: FileLike[]; retained?: FileLike[]; history?: { ver: number; note: string; removed?: unknown }[];
  review?: { status: string; by?: string; byId?: string; at?: string; note?: string }; accepted?: AcceptedVersion;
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
 *  were never accepted, are left out: the history holds the accepted version only. */
export function auditorVersion<E extends VersionedEvidence>(e: E): E | null {
  if (!auditorSees(e)) return null;
  const { accepted: kept, ...rest } = e as E & { reviewer?: unknown }; const live = e.review?.status === "Accepted"; const a = live ? null : kept!;
  if (!live) delete rest.reviewer; // who reviews the newer version would tell that there is one
  const ver = a ? a.ver : e.ver;
  const files = a ? [...(e.attachments ?? []), ...(e.retained ?? [])].filter((f) => a.files.includes(fileKey(f))).map(asAttached) : e.attachments ?? [];
  return {
    ...rest, ...(a ? { ver, name: a.name, type: a.type, kind: a.kind, note: a.note, updated: a.updated, controls: a.controls, validUntil: a.validUntil, review: a.review } : {}),
    attachments: files, retained: [],
    history: (e.history ?? []).filter((h) => h.ver === ver).map(({ removed, ...h }) => (removed ? { ...h, note: "A file was removed from the version before" } : h)),
  } as unknown as E;
}

/** BP-013: management shares accepted evidence only. */
export const evidenceShareBlock = (id: string, status: string | undefined): string | null =>
  (status === "Accepted" ? null : `Evidence ${id} is not accepted yet. It can be shared with an auditor once a reviewer accepts it.`);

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
