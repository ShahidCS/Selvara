/* Evidence API stubs. Contract: docs/security/SOD_MATRIX.md section 3 (Evidence). Mock mode performs the in-memory DATA mutation and writes wsLog;
 * rules live here (SodError, deny by default) and the UI mirrors them through the `whyCannot*` helpers. In http mode each call goes to the
 * (not yet existing) API, which must re-validate every field, enforce authorization, scan/store uploaded files and own review/deletion state. */
import { isEvidenceKind, manageAuditBlock } from "@/lib/rulesWs";
import { erShareFor } from "@/lib/evidenceRequests";
import { DATA } from "@/lib/data";
import { API_ON, ROLES } from "@/lib/rbac";
import { nowStamp } from "@/lib/format";
import { sizeText } from "@/lib/uploadPolicy";
import { wsLog } from "@/lib/audit";
import { getActor, isSamePerson, SodError } from "@/lib/sod";
import { getApproval, requestApproval, sweepExpired, withdraw as engineWithdraw } from "@/lib/approvals";
import { approve as engineApprove, reject as engineReject } from "@/lib/approverReason";
import { decisionWhy } from "@/lib/decisionWhy";
import { guard, reasonText, selfReason } from "@/lib/grcSod";
import { viaApi } from "@/services/http";
import { wsPatch, wsPost, wsUpload } from "@/services/ws";
import { assertEvidenceOpen, assertNotFrozen, scoped } from "@/services/audits";
import { evidenceFilesBlock, keepAccepted, unscannedFiles } from "@/lib/evidenceVersions";
import { archivedControlBlock, EVIDENCE_REVIEWER_ROLES, EVIDENCE_DELETE_REASONS, EVIDENCE_ERROR_DAYS, EVIDENCE_HOLD_BLOCK, EVIDENCE_REMOVE_NOTE, evidenceDecideDeleteBlock, evidenceDeleteReason, evidenceFileRemoveBlock, evidenceRequestDeleteBlock, evidenceRetentionBlock, evidenceReviewBlock, evidenceReviewerRoleBlock, evidenceWriteBlock } from "@/lib/rulesWs";
import { demoSuspended } from "@/lib/teamRoles";
import { legalHoldOn, retentionMonthsOf } from "@/lib/legalHold";
import { onEvidenceReviewedDemo, requestReviewBlock } from "@/services/evidenceRequests";
import { assertDeciders } from "@/services/deciders";
import { tellDemo } from "@/lib/demoTell";
import { NO_OTHER_ADMIN, evidenceRejectedText } from "@/lib/requestPath";
import { evidenceStoppedDemo } from "@/services/evidenceBacking";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const EVIDENCE_TYPES = ["Screenshot", "PDF", "Report", "Record", "CSV"];
export const REVIEW_STATES = ["Pending review", "Accepted", "Rejected"];
const EXT: Record<string, string> = { Screenshot: "png", PDF: "pdf", Report: "pdf", Record: "pdf", CSV: "csv" };

/** Production: the same change on the server (under /api/ws), then the workspace reloads. */
const send = <T,>(method: "POST" | "PATCH", path: string, body: unknown = {}) => (method === "PATCH" ? wsPatch<T>(`/ws${path}`, body) : wsPost<T>(`/ws${path}`, body));
const enc = encodeURIComponent;

/** Tombstones of deleted evidence (who, why, who approved). In a real system this is an immutable server-side record. */
export const EVIDENCE_TOMBSTONES: { id: string; name: string; at: string; requestedBy: string; approvedBy: string; reason: string; category?: string }[] = [];

/** Demo file size, derived from the file name so the same file always shows the same size (it is not read from a real file). */
const demoSize = (name: string, base: number, span: number) => { let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return (base + (h % span)) + " KB"; };
/** source evInit: fill defaults on a record (idempotent). The size is a demo value only. */
export function evInit(e: any) {
  if (!e.ver) e.ver = 1;
  if (!e.attachments) e.attachments = [{ name: String(e.name).replace(/[^a-z0-9]+/gi, "-").toLowerCase() + "." + (EXT[e.type] || "pdf"), size: demoSize(String(e.name), 80, 900), by: e.by }];
  if (!e.history) e.history = [{ ver: 1, at: e.updated, by: e.by, note: "Initial version collected" }];
  if (!e.review) e.review = { status: "Pending review" };
  return e;
}
/** An evidence item by id; outside an external auditor's scope it does not exist for them, and in it they read its accepted version (BP-013). */
export const findEvidence = (id: string) => scoped("evidence", DATA.evidence.filter((e) => e.id === id).map(evInit))[0];
const today = () => nowStamp().slice(0, 10);
const need = (id: string) => { const e = findEvidence(id); if (!e) throw new SodError("Evidence not found."); return evInit(e); };

/** Everyone who collected, versioned or attached: none of them may accept the evidence. */
export const contributors = (e: any): string[] =>
  [e.by, ...(e.history || []).map((h: any) => h.by), ...(e.attachments || []).map((a: any) => a.by)].filter(Boolean);
export const whyCannotWrite = (): string | null => evidenceWriteBlock(getActor().base);
export function whyCannotReview(e: any): string | null {
  // WS4: the assignee of an evidence request this evidence answers never reviews it (production: the server, on the request's records)
  return evidenceReviewBlock(e.review?.status ?? "Pending review", getActor().base, !!selfReason("", ...contributors(e))) || (API_ON ? null : requestReviewBlock(e));
}
/** The pending deletion request (approval record), if any. */
export function pendingDelete(e: any) {
  sweepExpired();
  const a = e.deleteRequest ? getApproval(e.deleteRequest.approvalId) : undefined;
  return a && a.status === "Pending" ? a : undefined;
}
export function whyCannotRequestDelete(e: any): string | null {
  return evidenceRequestDeleteBlock(getActor().base, !!pendingDelete(e)) || (legalHoldOn("evidence") ? EVIDENCE_HOLD_BLOCK : null);
}
/** Removing one file (WS10): an evidence writer; the removal makes a new version and keeps the file in the version history. */
export function whyCannotRemoveFile(_e?: unknown): string | null {
  void _e; return evidenceFileRemoveBlock(getActor().base);
}
export { EVIDENCE_REMOVE_NOTE };
/** A day as YYYY-MM-DD: the demonstration's seed writes "28 Oct 2026"; one that cannot be read counts as today (the strictest reading). */
const isoDay = (v: unknown): string => {
  const s = String(v ?? ""); if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s); if (Number.isNaN(t)) return today();
  const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** GAP-090: the retention rule for deleting this item for this reason (the same rule the server applies at request and at approval): refused
 *  with the day it becomes deletable, or allowed (as the uploaded-by-mistake exception when it is younger than the retention period). */
export function deleteRetention(e: any, category: string, asked = today(), months = retentionMonthsOf("evidence")) {
  return evidenceRetentionBlock({ uploaded: isoDay(e?.history?.[0]?.at ?? e?.updated), asked, today: today(), months, reason: evidenceDeleteReason(category) });
}
export { EVIDENCE_DELETE_REASONS, EVIDENCE_ERROR_DAYS };
export function whyCannotDecideDelete(e: any): string | null {
  const a = pendingDelete(e);
  return evidenceDecideDeleteBlock(!!a, getActor().base, !!a && !!selfReason("", a.requestedBy)) || (a ? decisionWhy(a) : null);
}

/** Any content change to accepted evidence invalidates the acceptance (a new version needs a new review). Returns whether it counted. The change
 *  calls keepAccepted before it, so an auditor keeps the accepted version meanwhile (BP-013). */
function touch(e: any, what: string): boolean {
  const counted = e.review?.status === "Accepted";
  if (e.review && e.review.status !== "Pending review") {
    wsLog("evidence.review.reset", `${e.id} v${e.ver}: ${e.review.status} → Pending review after ${what}`, "Control");
    e.review = { status: "Pending review" };
  }
  return counted;
}

/** GAP-091: the controls an item supports (known control ids only, at most 20). */
const links = (v: unknown, kept: string[] = []): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const ids = [...new Set(v.map((x) => String(x)))];
  if (ids.length > 20) throw new SodError("Link at most 20 controls.");
  const gone = ids.find((x) => !kept.includes(x) && DATA.archivedControls.some((c) => c.id === x)); if (gone) guard(archivedControlBlock({ id: gone, archived: true })); // BP-015
  const bad = ids.find((x) => ![...DATA.controls, ...DATA.archivedControls].some((c) => c.id === x)); if (bad) throw new SodError(`Control ${bad} not found.`);
  for (const c of DATA.controls) if (ids.includes(c.id)) c.used = true; // BP-015: such a control is archived, never deleted
  return ids;
};
export function createEvidence(input: { name: string; type: string; kind?: string; note: string; controls?: string[] }) {
  return viaApi(() => {
    guard(whyCannotWrite());
    const me = getActor();
    // source: id = "EV-"+(209+length); bump until unique so a delete followed by an add cannot duplicate an id
    let n = 209 + DATA.evidence.length;
    while (DATA.evidence.some((e) => e.id === "EV-" + n)) n++;
    const id = "EV-" + n;
    // The collector is always the signed-in person (never a typed name): the reviewer must differ from them.
    const ctl = links(input.controls) ?? [];
    const e = evInit({ id, name: input.name, type: EVIDENCE_TYPES.includes(input.type) ? input.type : EVIDENCE_TYPES[0], ...(isEvidenceKind(input.kind) ? { kind: input.kind } : {}), updated: today(), by: me.name, note: input.note, attachments: [], history: [{ ver: 1, at: today(), by: me.name, note: "Evidence created" }], ver: 1, controls: ctl });
    DATA.evidence.unshift(e);
    wsLog("evidence.created", `${id} v1 collected by ${me.name}${ctl.length ? `; supports ${ctl.join(", ")}` : ""}`, "Control");
    return { id };
  }, () => send<{ id: string }>("POST", "/evidence", input));
}
export function updateEvidence(id: string, input: { name: string; type: string; kind?: string; note: string; controls?: string[] }) {
  return viaApi(() => {
    const e = need(id); guard(whyCannotWrite()); assertNotFrozen("evidence", id, "edit");
    const ctl = links(input.controls, e.controls); const was: string[] = e.controls || []; const before = was.join(", "); keepAccepted(e);
    e.name = input.name; e.type = EVIDENCE_TYPES.includes(input.type) ? input.type : e.type; if (isEvidenceKind(input.kind)) e.kind = input.kind; e.note = input.note; // collector cannot be edited
    if (ctl) e.controls = ctl; const after = (e.controls || []).join(", ");
    const counted = touch(e, "edit"); // the links are part of what the reviewer accepted
    wsLog("evidence.updated", `${e.id} v${e.ver}${after !== before ? `; supports ${after || "no control"} (was ${before || "none"})` : ""}`, "Control");
    evidenceStoppedDemo(e, { why: "was edited and waits for review again", counted, controls: was }); // BP-007
    return e;
  }, () => send<any>("PATCH", `/evidence/${enc(id)}`, input));
}
/** BP-016: why the item's files stop its acceptance (null when they do not); `ack`: the reviewer confirmed they know the files were not scanned. */
export const whyCannotAcceptFiles = (e: any, ack = true): string | null => evidenceFilesBlock(e, ack);
export { unscannedFiles };
/** Reviewer accepts (or rejects) collected evidence. Reviewer must not be the collector or any contributor. BP-016: only with a file, and with
 *  the reviewer's confirmation when files were not scanned for malware. */
export function reviewEvidence(id: string, decision: "Accepted" | "Rejected", note: string, unscannedAck = false) {
  return viaApi(() => {
    const e = need(id); guard(whyCannotReview(e)); const late = assertEvidenceOpen(id, "review"); if (decision === "Accepted") guard(evidenceFilesBlock(e, unscannedAck));
    const n = reasonText(note, decision === "Rejected" ? 10 : 0, "A review note");
    e.review = { status: decision, by: getActor().name, at: today(), note: n }; if (decision === "Accepted") delete e.accepted;
    const open = decision === "Accepted" ? unscannedFiles(e) : 0;
    wsLog("evidence." + (decision === "Accepted" ? "accepted" : "rejected"), `${e.id} v${e.ver} by ${e.review.by} (collector ${e.by})${late}${open ? `; ${open} file${open === 1 ? "" : "s"} not scanned for malware, confirmed by the reviewer` : ""}`, "Control");
    const { returned, toShare } = onEvidenceReviewedDemo(e, decision, n); // WS4: closes or returns the request it answers
    if (decision === "Rejected" && !returned.some((x) => isSamePerson(x, e.by))) tellDemo([e.by], "evidence", `/ws/evidence/${enc(id)}`, evidenceRejectedText(getActor().name, e, n)); // the assignee of a request is told there
    return toShare.length ? { ...e, ...erShareFor(toShare, !manageAuditBlock(getActor().base)) } : e;
  }, () => send<any>("POST", `/evidence/${enc(id)}/review`, { decision, note, ...(unscannedAck ? { unscannedAck } : {}), seen: findEvidence(id)?._v }));
}
/** Step 1 of deletion: an admin requests it with a reason. Nothing is deleted until a DIFFERENT admin approves. */
export function requestDelete(id: string, reason: string, category = "retention") {
  return viaApi(() => {
    const e = need(id); guard(whyCannotRequestDelete(e)); assertNotFrozen("evidence", id, "deletion request");
    assertDeciders(["admin"], [], NO_OTHER_ADMIN);
    const r = reasonText(reason, 15, "A deletion reason");
    const cat = evidenceDeleteReason(category); const rule = deleteRetention(e, cat); guard(rule.block);
    const a = requestApproval({ kind: "evidence.delete", title: `Delete evidence ${e.id} ${e.name}`, subject: e.id, payload: { evidenceId: e.id, reason: r, category: cat }, needs: 1, approverRoles: ["admin"], ttlHours: 72 });
    e.deleteRequest = { approvalId: a.id, by: a.requestedBy, at: today(), reason: r, category: cat };
    wsLog("evidence.delete.requested", `${e.id} v${e.ver} (${a.id}): ${EVIDENCE_DELETE_REASONS[cat]}${rule.exception ? ` within ${EVIDENCE_ERROR_DAYS} days of upload, before the retention period ends (${rule.deletableFrom})` : ""}: ${r}`, "Control");
    return a;
  }, () => send<any>("POST", `/evidence/${enc(id)}/delete-requests`, { reason, category }));
}
/** Step 2: a second admin approves (evidence is then removed and a tombstone kept) or rejects. */
export function decideDelete(id: string, decision: "approve" | "reject", reason: string) {
  return viaApi(() => {
    const e = need(id); guard(whyCannotDecideDelete(e)); const a = pendingDelete(e)!;
    const me = getActor().name;
    if (decision === "reject") { engineReject(a.id, reason); wsLog("evidence.delete.rejected", `${e.id} (${a.id}) by ${me}`, "Control"); return false; }
    if (legalHoldOn("evidence")) throw new SodError(EVIDENCE_HOLD_BLOCK);
    assertNotFrozen("evidence", id, "deletion");
    const cat = evidenceDeleteReason(e.deleteRequest?.category); const rule = deleteRetention(e, cat, isoDay(e.deleteRequest?.at)); guard(rule.block); // again, as it stands now
    engineApprove(a.id, reason);
    EVIDENCE_TOMBSTONES.push({ id: e.id, name: e.name, at: today(), requestedBy: a.requestedBy, approvedBy: me, reason: e.deleteRequest.reason, category: cat });
    DATA.evidence = DATA.evidence.filter((x) => x.id !== id);
    if (rule.exception) wsLog("evidence.deleted.uploaded_in_error", `${e.id} v${e.ver}; ${EVIDENCE_DELETE_REASONS[cat]}, before the retention period ends (${rule.deletableFrom}); requested by ${a.requestedBy}, approved by ${me} (${a.id})`, "Control");
    else wsLog("evidence.deleted", `${e.id} v${e.ver}; requested by ${a.requestedBy}, approved by ${me} (${a.id})`, "Control");
    evidenceStoppedDemo(e, { why: "was deleted", counted: e.review?.status === "Accepted" });
    return true;
  }, () => send<boolean>("POST", `/evidence/${enc(id)}/delete-requests/${decision}`, { reason, seen: findEvidence(id)?._v }).then(() => decision === "approve"));
}
export function withdrawDelete(id: string) {
  return viaApi(() => {
    const e = need(id); const a = pendingDelete(e); if (!a) throw new SodError("No pending deletion request.");
    engineWithdraw(a.id); wsLog("evidence.delete.withdrawn", `${e.id} (${a.id})`, "Control"); return true;
  }, () => send<boolean>("POST", `/evidence/${enc(id)}/delete-requests/withdraw`));
}
/** The demonstration: a file name, or a file chosen in this tab (`local`: its id in lib/demoFiles.ts and its size), kept in the browser only. */
export function addAttachment(id: string, name: string, local?: { id: string; bytes: number }) {
  return viaApi(() => {
    const e = need(id); guard(whyCannotWrite()); const late = assertEvidenceOpen(id, "file upload", true); keepAccepted(e);
    e.attachments.push({ name, size: local ? sizeText(local.bytes) : demoSize(name, 60, 700), by: getActor().name, ...(local ? { localId: local.id } : {}) });
    const counted = touch(e, "attachment added");
    wsLog("evidence.attachment.added", `${e.id} v${e.ver}: ${name}${late}`, "Control");
    evidenceStoppedDemo(e, { why: "had a file added and waits for review again", counted });
    return e;
  }, () => Promise.reject(new SodError("Choose a file to upload.")));
}
/** WS10: removing a file makes a new version without it, with a note (10 to 300 characters); the file is kept for the version history
 *  (in the demonstration build its bytes stay in this tab) and the evidence goes back to review. Nothing is deleted. */
export function removeAttachment(id: string, index: number, noteIn: string) {
  return viaApi(() => {
    const e = need(id); guard(whyCannotRemoveFile(e)); const late = assertEvidenceOpen(id, "file removal", true);
    const f = e.attachments[index]; if (!f) throw new SodError("File not found.");
    const note = reasonText(noteIn, EVIDENCE_REMOVE_NOTE.min, "A note on why the file is removed").slice(0, EVIDENCE_REMOVE_NOTE.max);
    const me = getActor().name; const from = e.ver; const at = new Date().toISOString(); keepAccepted(e);
    e.attachments.splice(index, 1);
    (e.retained ??= []).push({ ...f, ver: from, removedInVer: from + 1, removedAt: at, removedBy: me, note });
    e.ver = from + 1; e.updated = at;
    e.history.push({ ver: e.ver, at, by: me, note: `Removed ${f.name}: ${note}`, removed: { name: f.name } });
    const counted = touch(e, "attachment removed");
    wsLog("evidence.attachment.removed", `${e.id} v${e.ver}: ${f.name} removed by ${me}; kept as part of v${from} (not deleted); note: ${note}${late}`, "Control");
    evidenceStoppedDemo(e, { why: "had a file removed and waits for review again", counted });
    return f as { name: string; size: string };
  }, async () => {
    const e = findEvidence(id); const f = e?.attachments?.[index]; if (!f?.id) throw new SodError("File not found.");
    await send<void>("POST", `/evidence/${enc(id)}/files/${enc(f.id)}/remove`, { note: noteIn, seen: e?._v }); return f as { name: string; size: string };
  });
}
export function createVersion(id: string, note: string) {
  return viaApi(() => {
    const e = need(id); guard(whyCannotWrite()); const late = assertEvidenceOpen(id, "new version", true); keepAccepted(e);
    e.ver++; e.updated = today();
    e.history.push({ ver: e.ver, at: e.updated, by: getActor().name, note });
    const counted = touch(e, "new version");
    wsLog("evidence.version.created", `${e.id} v${e.ver} by ${getActor().name}${late}`, "Control");
    evidenceStoppedDemo(e, { why: "has a new version that waits for review", counted });
    return e;
  }, () => send<any>("POST", `/evidence/${enc(id)}/versions`, { note }));
}

/** Whether the named reviewer is not an active member (suspended, or gone), so someone else must be named. */
export const reviewerInactive = (e: any): boolean => !!e.reviewer?.name && (API_ON ? e.reviewer.inactive === true : demoSuspended(e.reviewer.name));
/** Who is offered as a reviewer: the roles that review evidence (GAP-013). A contributor to one of the items is refused by the service for that item. */
export const reviewerPick = () => ({ label: "Reviewer", roles: EVIDENCE_REVIEWER_ROLES, help: "A company admin, owner or risk analyst who did not collect, version or attach to the evidence, and is not the assignee of a request it answers. They are told, and decide with the usual review rules.",
  demoPeople: ROLES.filter((r) => r.tenant && !evidenceReviewerRoleBlock(r.person, r.id.replace(/2$/, "")) && !demoSuspended(r.person)).map((r) => r.person).sort() });
/** WS3 (decision D6): the demonstration build's reviewer assignment for one evidence item (the Evidence list's bulk "Assign reviewer"), with
 *  the server's rules: a writer assigns; the reviewer is a company admin, owner or risk analyst (GAP-013) and never a contributor (collector, versioner, uploader);
 *  accepted evidence needs no reviewer. Production runs POST ws/bulk/evidence.reviewer (each item through POST ws/evidence/<id>/reviewer). */
export function assignReviewerDemo(id: string, reviewer: string) {
  const e = need(id); guard(whyCannotWrite());
  if (e.review?.status === "Accepted") throw new SodError("Already accepted.");
  const p = ROLES.find((r) => r.person === reviewer && r.tenant); const base = p ? p.id.replace(/2$/, "") : "";
  if (demoSuspended(reviewer)) throw new SodError("Choose an active member of your company."); // BP-028
  const roleWhy = evidenceReviewerRoleBlock(reviewer, base); if (roleWhy) throw new SodError(roleWhy); // GAP-013
  if (contributors(e).some((c: string) => c === reviewer)) throw new SodError(`Segregation of duties: ${reviewer} collected, versioned or attached to this evidence, so they cannot review it. Choose someone else.`);
  if (requestReviewBlock(e, reviewer)) throw new SodError(`Segregation of duties: ${reviewer} is the assignee of an evidence request this evidence answers, so they cannot review it. Choose someone else.`);
  if (e.reviewer?.name === reviewer) return e;
  e.reviewer = { name: reviewer, at: today(), by: getActor().name };
  wsLog("evidence.reviewer.assigned", `${e.id} v${e.ver}: ${reviewer} by ${getActor().name}`, "Control");
  return e;
}

/* ---------- production only: real files (the demonstration records a typed name) ---------- */
/** Uploads a file (at most 4 MB; the server checks its type and content and stores it privately for the company). */
export const uploadAttachment = (id: string, file: File) => wsUpload<{ id: string }>(`/ws/evidence/${enc(id)}/files`, file);
/** A short-lived download link for a stored file (the download is recorded in the audit log). */
