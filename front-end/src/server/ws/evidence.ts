/* Server-only. Evidence on the server (production programme group 1; inventory: docs/architecture/inventory/group1-*.md), with real files
   (files.ts). The collector, every person who versioned it and everyone who attached a file are its contributors, compared by user id: none of
   them may accept it. Any change to accepted or rejected evidence sends it back for review. Deletion is requested by an admin and approved by a
   different admin (four-eyes, 72 hours); the record keeps its row as removed, a tombstone records who and why, and its files are deleted
   (those of earlier versions too). A legal hold on control evidence stops every deletion of it: a request and an approval.
   WS10 (phase 3b): removing a file never deletes it. It makes a new version without the file, with a note (10 to 300 characters); the file
   is kept in `retained` with the version it left and stays viewable and downloadable from the version history (GET files/evidence/...),
   with the same permissions. The new version goes back to review and its author is a contributor (so they cannot accept it). Bytes go only
   with the two-admin deletion, or with the retention purge once the file has been out of use for the evidence period (migration 0026).
   BP-013: a change to accepted evidence keeps what was accepted (`accepted`), which is what an external auditor sees until the newer version
   is accepted. BP-016: only an item with a file is accepted, and never while the malware scan of a file is unfinished or found something;
   files nobody scanned need the reviewer's confirmation, recorded with the acceptance. */
import { NO_OTHER_ADMIN, evidenceRejectedText, requestDecidedText } from "@/lib/requestPath";
import { randomUUID } from "node:crypto";
import {
  EVIDENCE_DELETE_REASONS, EVIDENCE_DELETE_TTL_H, EVIDENCE_ERROR_DAYS, EVIDENCE_FILES_PER_ITEM, evidenceDeleteReason, evidenceRetentionBlock, EVIDENCE_HOLD_BLOCK, EVIDENCE_TYPES, EVIDENCE_KINDS, evidenceKindOf, isEvidenceKind, evidenceDecideDeleteBlock, evidenceFileRemoveBlock, evidenceRequestDeleteBlock, evidenceReviewBlock, EVIDENCE_REMOVE_NOTE,
  archivedControlBlock, evidenceReviewerRoleBlock, evidenceWriteBlock, isoDayOf, textBlock, addMonthsIso,
  recordTitleBlock,
  manageAuditBlock,
} from "@/lib/rulesWs";
import { resolveRetention } from "@/lib/retention";
import { settingOf, type SettingValue } from "@/lib/governance";
import { approvalBlock, reasonBlock } from "@/lib/rules";
import type { Deps } from "../types";
import { approvalsView, governanceIn, invalid, membersOf, missing, namesOf, ok, refuse, str, sweepApprovals, txt, wsRoute, type Member, type WsHelpers, baseOf, decidingRole, tellAbout, tellAboutRecord, assertApprovers, approversFor } from "./common";
import { assertEvidenceOpen, assertNotFrozen, auditorScope, scopeGuard, withoutMemberIds } from "./audits";
import { acceptUpload, uploadLimitMb, type ScanRecord } from "../upload";
import { uploadLimitBytes } from "@/lib/uploadPolicy";
import { WsConflict, isoUtc, type Actor, type Rec, type WsTx } from "./store";
import { fileCan } from "@/lib/fileAccess";
import type { FileSurfaceDef } from "../files/routes";
import { onEvidenceDeleted, onEvidenceReviewed, requestsOfEvidence } from "./evidenceRequests";
import { controlsUsed, evidenceStopped, type Control } from "./assurance";
import { erReviewerBlock, erShareFor } from "@/lib/evidenceRequests";
import { auditorVersion, evidenceFilesBlock, keepAccepted, unscannedFiles, type AcceptedVersion } from "@/lib/evidenceVersions";

export interface Attachment { id: string; name: string; size: string; bytes: number; by: string; byId: string; at: string; path: string; sha256: string; type: string; /** WS5: the malware scan of the file (absent before phase 1a) */ scan?: ScanRecord }
/** WS10: a file removed from the evidence and kept: the last version it was part of (`ver`), and when, by whom and why it was removed. */
export interface RetainedFile extends Attachment { ver: number; removedInVer: number; removedAt: string; removedBy: string; removedById: string; note: string }
export interface Evidence {
  id: string; name: string; type: string; /** Gap G4: what it is (lib/rulesWs.ts EVIDENCE_KINDS); absent before G4. */ kind?: string; updated: string; by: string; byId: string; note: string; ver: number; attachments: Attachment[];
  history: { ver: number; at: string; by: string; byId: string; note: string; /** WS10: the version made by removing this file */ removed?: { id: string; name: string } }[];
  /** WS10: files removed from earlier versions, kept for the version history (oldest first). */
  retained?: RetainedFile[];
  review: { status: "Pending review" | "Accepted" | "Rejected"; by?: string; byId?: string; at?: string; note?: string };
  deleteRequest?: { approvalId: string; by: string; byId: string; at: string; reason: string; category?: string };
  /** GAP-091: the controls this evidence supports. Part of what a reviewer accepts: changing the links sends it back to review. */
  controls?: string[];
  /** WS3: the reviewer asked to review it (never a contributor); `userId` and `byId` are emptied for an external auditor. */
  reviewer?: { userId: string; name: string; at: string; by: string; byId: string };
  /** WS4: the evidence requests it answers (their assignee never reviews it; a decision closes or returns the request). */
  requestIds?: string[];
  /** Phase 4c (review item 2, O11): accepted evidence counts until the end of this day (UTC); set when it is accepted, cleared by any change
   *  (which sends it back to review). The scheduler (job 3) dates older accepted items and announces the day. */
  validUntil?: string;
  /** BP-013: the content last accepted, while a newer version waits for review or was rejected (absent while it is accepted, or never was). */
  accepted?: AcceptedVersion;
}
const MAX_LINKS = 20;
/** The controls named, each an existing control of the company (unknown ids are refused, and an archived one unless `had` links it already).
 *  Undefined when the request does not send the list. */
async function controlLinks(t: WsTx, v: unknown, had: readonly string[] = []): Promise<string[] | undefined> {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) invalid("Controls must be a list of control ids.");
  const ids = [...new Set((v as unknown[]).map((x) => str(x, 40)).filter(Boolean))];
  if (ids.length > MAX_LINKS) invalid(`Link at most ${MAX_LINKS} controls.`);
  for (const id of ids) { const c = await t.get<Control>("control", id); if (!c) invalid(`Control ${id} not found.`); if (!had.includes(id)) refuse(archivedControlBlock(c!.data)); }
  await controlsUsed(t, ids); return ids;
}
/** The four-eyes kinds the evidence register sweeps before it reads (its data route, and an export's read: ws/query.ts). */
export const DEL = ["evidence.delete"];
const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;
export const contributors = (e: Evidence) => new Set([e.byId, ...e.history.map((h) => h.byId), ...e.attachments.map((a) => a.byId)].filter(Boolean));
async function item(t: WsTx, id: string) { return (await t.get<Evidence>("evidence", id)) ?? missing("Evidence"); }
/** The company's retention settings for control evidence (Team & Rules › Data retention): whether a legal hold covers it, and its period. */
async function evidenceRetention(d: Deps, tenantId: string, actorId: string) {
  const row = resolveRetention(await d.dir.retentionOf(tenantId, actorId)).find((x) => x.id === "evidence")!;
  return { held: !!row.hold, months: row.months };
}
/** The day an item went in (its first version). WS7: newer items keep the UTC instant; the rule compares days. */
/** Phase 4c: the last day accepted evidence counts by default, from the day it is accepted and the company's validity for its type. */
export const validityMonths = (e: Pick<Evidence, "type" | "kind">, settings: Record<string, SettingValue> | null) =>
  settingOf<number>(settings, EVIDENCE_KINDS.find((k) => k.id === evidenceKindOf(e))!.setting); // gap G4: by its kind
export const defaultValidUntil = (e: Pick<Evidence, "type" | "kind">, acceptedDay: string, settings: Record<string, SettingValue> | null) =>
  addMonthsIso(acceptedDay, validityMonths(e, settings));
const uploadedOn = (e: Evidence) => (e.history[0]?.at ?? e.updated).slice(0, 10);
/** Stores a content change (which sends reviewed evidence back for review) and returns the step that evaluates what rested on it again
 *  (BP-007), run after the change's own audit entry. `was`: its controls before the change (default: unchanged). `ms`: the active members, read before the
 *  unit of work (connGuard.ts). */
async function change(t: WsTx, e: Evidence, ms: readonly Member[], version: number, why: string, was: readonly string[] = []) {
  const counted = e.review.status === "Accepted";
  await touch(t, e); await t.update("evidence", e.id, e, version);
  return () => evidenceStopped(t, e, ms, { why, counted, controls: [...was, ...(e.controls ?? [])] });
}
/** Any content change on reviewed evidence sends it back for review (audited). */
async function touch(t: WsTx, e: Evidence) {
  delete e.validUntil; // phase 4c: a changed item is dated again when it is accepted again
  if (e.review.status === "Pending review") return;
  const old = e.review.status; e.review = { status: "Pending review" };
  await t.audit("evidence.review.reset", `${e.id} v${e.ver}: ${old} → Pending review after edit`);
}
/** A decision is about what the person saw: if the evidence changed since (a new version, file or edit), they look again. */
function stale(seen: unknown, version: number) {
  if (seen != null && Number(seen) !== version) throw new WsConflict("This evidence changed since you opened it (a new version, file or edit). Look at it again before deciding.");
}
async function pendingDelete(t: WsTx, e: Evidence) {
  if (!e.deleteRequest) return null;
  const a = await t.approval(e.deleteRequest.approvalId, DEL);
  return a && a.status === "Pending" && a.expiresAt > t.now ? a : null;
}

/** One evidence item as the register reads it (the data route and the dataset query, ws/query.ts): file paths stay on the server; each file
 *  carries what the viewer may do with it (`can`, a hint; GET files/evidence/... decides); WS10: earlier versions' files, viewable as before.
 *  An external auditor's answer also drops member ids (the caller applies `withoutMemberIds`). */
export const evidenceView = (x: Rec<Evidence>, can: ReturnType<typeof fileCan>) => ({ ...x.data, _v: x.version, attachments: x.data.attachments.map(({ path: _p, ...a }) => (void _p, { ...a, can })),
  retained: (x.data.retained ?? []).map(({ path: _p, ...a }) => (void _p, { ...a, can })) });
/** BP-013: the row an external auditor reads: the accepted version, with its own number as the record's version (the stored one rises with each
 *  change of a draft). */
export const auditorRow = (x: Rec<Evidence>): Rec<Evidence> => { const data = auditorVersion(x.data)!; return { ...x, data, version: data.ver }; };
export function evidenceRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: import("./store").Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const input = (b: Record<string, unknown>) => {
    const name = txt(b.name, 160); if (!name) invalid("Name is required.");
    if (b.kind !== undefined && b.kind !== null && !isEvidenceKind(b.kind)) invalid("Choose what the evidence is.");
    return { name, type: (EVIDENCE_TYPES as readonly string[]).includes(str(b.type, 20)) ? str(b.type, 20) : null, kind: isEvidenceKind(b.kind) ? b.kind : null, note: txt(b.note, 2000) };
  };
  /** For an auditor, evidence outside their scope (not shared with a live engagement of theirs) does not exist: answered before any other check. */
  const hide = async (d: Deps, c: { actor: import("./store").Actor }, id: string) => { if (c.actor.role === "auditor") await tx(d, c, (t) => scopeGuard(t, "evidence", id, "Evidence")); };

  const data = wsRoute(h, "evidence", async (d, _r, c) => { const names = namesOf(await membersOf(d, c.actor)); return ok(await tx(d, c, async (t) => { // members read before the unit of work (connGuard.ts)
    await sweepApprovals(t, DEL);
    const scope = await auditorScope(t); const sees = (id: string) => !scope || scope.evidence.has(id); // an auditor: only what is shared with them
    const can = fileCan("evidence", c.actor.role, c.actor.duties); // WS2: what the viewer offers on each file (a hint; GET files/evidence/... decides)
    // newest first, as the register shows them; file paths stay on the server
    const items = (await t.list<Evidence>("evidence")).filter((x) => sees(x.id)).map((x) => { // BP-013: an auditor, the accepted version
      const v = evidenceView(scope ? auditorRow(x) : x, can); // members also read that the named reviewer is not active (suspended, or gone), so the screen offers to name another
      return !scope && v.reviewer?.userId && !names.has(v.reviewer.userId) ? { ...v, reviewer: { ...v.reviewer, inactive: true } } : v;
    }).reverse();
    const out = { evidence: items, approvals: (await approvalsView(t, DEL, names)).filter((a) => sees(String(a.subject ?? ""))), filesConfigured: d.files.configured, uploadMax: uploadLimitBytes(await uploadLimitMb(t)) };
    return scope ? withoutMemberIds(out) : out; // an external auditor: collector and reviewer names stay, member ids do not
  })); });
  const create = wsRoute(h, "evidence", async (d, r, c) => {
    refuse(evidenceWriteBlock(c.actor.role)); const x = input(r.body); const me = c.actor; { const bad = recordTitleBlock("Evidence name", x.name); if (bad) invalid(bad); }
    return tx(d, c, async (t) => {
      const id = `EV-${await t.next("evidence", 208)}`; const day = isoUtc(t.now); // WS7: the instant, shown in the reader's time zone
      const links = (await controlLinks(t, r.body.controls)) ?? [];
      await t.insert("evidence", id, { id, name: x.name, type: x.type ?? EVIDENCE_TYPES[0], ...(x.kind ? { kind: x.kind } : {}), updated: day, by: me.name, byId: me.id, note: x.note, ver: 1, attachments: [],
        history: [{ ver: 1, at: day, by: me.name, byId: me.id, note: "Evidence created" }], review: { status: "Pending review" }, controls: links } satisfies Evidence);
      await t.audit("evidence.created", `${id} v1 collected by ${me.name}${links.length ? `; supports ${links.join(", ")}` : ""}`);
      return ok({ id });
    });
  });
  const update = wsRoute(h, "evidence", async (d, r, c) => {
    const id = str(r.path[2], 40); await hide(d, c, id);
    refuse(evidenceWriteBlock(c.actor.role)); const x = input(r.body);
    await assertNotFrozen(d, c.actor, "evidence", id, "edit"); // GAP-025
    const ms = await membersOf(d, c.actor); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const rec = await item(t, id); const e = rec.data;
      { const bad = recordTitleBlock("Evidence name", x.name, e.name); if (bad) invalid(bad); } // a longer name already on the item stays until it is changed
      keepAccepted(e); e.name = x.name; if (x.type) e.type = x.type; if (x.kind) e.kind = x.kind; e.note = x.note; e.updated = isoUtc(t.now); // the collector never changes
      const links = await controlLinks(t, r.body.controls, e.controls); const was = e.controls ?? []; const before = was.join(", ");
      if (links) e.controls = links; const after = (e.controls ?? []).join(", ");
      const settle = await change(t, e, ms, rec.version, "was edited and waits for review again", was); await t.audit("evidence.updated", `${id} v${e.ver}${after !== before ? `; supports ${after || "no control"} (was ${before || "none"})` : ""}`);
      await settle();
      return ok(e);
    });
  });
  const action = wsRoute(h, "evidence", async (d, r, c) => {
    const id = str(r.path[2], 40); const what = r.path[3]; const me = c.actor;
    await hide(d, c, id);
    if (what === "delete-requests") await assertNotFrozen(d, me, "evidence", id, "deletion request"); // GAP-025
    // BP-002, BP-013: evidence added after the freeze, or never accepted, is still reviewed; and gets the version or file it lacks
    const late = what === "review" ? await assertEvidenceOpen(d, me, id, "review") : what === "versions" ? await assertEvidenceOpen(d, me, id, "new version", true) : "";
    const ret = what === "delete-requests" ? await evidenceRetention(d, me.tenantId, me.id) : null; const held = !!ret?.held;
    const ms = what === "reviewer" || what === "versions" || what === "review" ? await membersOf(d, me) : []; // read before the unit of work (connGuard.ts)
    const admins = what === "delete-requests" ? await approversFor(d, me, "evidence", { kind: "evidence.delete", approverRoles: ["admin"] }) : [];
    const g = what === "review" ? await governanceIn(d, me) : null; // phase 4c: evidence validity, read before the unit of work
    return tx(d, c, async (t) => {
      const rec = await item(t, id); const e = rec.data;
      if (what === "review") {
        stale(r.body.seen, rec.version);
        const decision = str(r.body.decision, 10); if (decision !== "Accepted" && decision !== "Rejected") invalid("Choose Accepted or Rejected.");
        refuse(evidenceReviewBlock(e.review.status, me.role, contributors(e).has(me.id)), decision === "Rejected" && e.review.status === "Rejected" ? "Already rejected." : null);
        const asked = (await requestsOfEvidence(t, e)).find((x) => x.assigneeId === me.id); refuse(asked ? erReviewerBlock(asked.id) : null); // WS4
        const note = txt(r.body.note, 500); if (decision === "Rejected") { const bad = textBlock(note, 10, "A review note"); if (bad) invalid(bad); }
        const blind = decision === "Accepted" ? unscannedFiles(e) : 0;
        if (decision === "Accepted") refuse(evidenceFilesBlock(e, r.body.unscannedAck === true)); // BP-016
        // phase 4c: accepted evidence counts until a day: the company's validity for its type, or an earlier day the reviewer sets
        let until: string | undefined;
        if (decision === "Accepted") {
          const today = isoDayOf(t.now); const max = defaultValidUntil(e, today, g); const asked = str(r.body.validUntil, 10);
          if (asked && (!/^\d{4}-\d{2}-\d{2}$/.test(asked) || Number.isNaN(Date.parse(asked + "T00:00:00Z")) || asked < today || asked > max)) invalid(`Valid until must be a day from today to ${max}.`);
          until = asked || max;
        }
        e.review = { status: decision as "Accepted" | "Rejected", by: me.name, byId: me.id, at: isoUtc(t.now), note };
        if (until) e.validUntil = until; else delete e.validUntil;
        if (decision === "Accepted") delete e.accepted; // BP-013: the item itself is what auditors see again
        await t.update("evidence", id, e, rec.version);
        await t.audit(decision === "Accepted" ? "evidence.accepted" : "evidence.rejected", `${id} v${e.ver} by ${me.name} (collector ${e.by})${until ? `; valid until ${until}` : ""}${blind ? `; ${blind} file${blind === 1 ? "" : "s"} not scanned for malware, confirmed by the reviewer` : ""}${late}`);
        const { returned, toShare } = await onEvidenceReviewed(t, e, decision as "Accepted" | "Rejected", note, ms); // WS4: closes or returns the request it answers
        if (decision === "Rejected" && !returned.includes(e.byId)) await tellAboutRecord(t, [e.byId], "evidence", `/ws/evidence/${id}`, evidenceRejectedText(me.name, e, note)); // the assignee of a request it answers is told there
        return ok({ ...e, ...erShareFor(toShare, !manageAuditBlock(me.role)) });
      }
      if (what === "versions") {
        refuse(evidenceWriteBlock(me.role));
        const note = txt(r.body.note, 300); const bad = textBlock(note, 1, "A note"); if (bad) invalid(bad);
        keepAccepted(e); e.ver += 1; e.updated = isoUtc(t.now); e.history.push({ ver: e.ver, at: e.updated, by: me.name, byId: me.id, note });
        const settle = await change(t, e, ms, rec.version, "has a new version that waits for review"); await t.audit("evidence.version.created", `${id} v${e.ver} by ${me.name}${late}`);
        await settle();
        return ok(e);
      }
      if (what === "delete-requests") {
        const pending = await pendingDelete(t, e);
        refuse(evidenceRequestDeleteBlock(me.role, !!pending), held ? EVIDENCE_HOLD_BLOCK : null);
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 15); if (bad) invalid(bad);
        // GAP-090: younger than the retention period only as the uploaded-by-mistake exception (checked again when a second admin approves)
        assertApprovers(me, admins, { kind: "evidence.delete", forbid: [], needs: 1, none: NO_OTHER_ADMIN });
        const category = evidenceDeleteReason(r.body.category); const today = isoDayOf(t.now);
        const rule = evidenceRetentionBlock({ uploaded: uploadedOn(e), asked: today, today, months: ret!.months, reason: category }); refuse(rule.block);
        const a = await t.request({ kind: "evidence.delete", title: `Delete evidence ${id} ${e.name}`, subject: id, payload: { evidenceId: id, reason, category }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: EVIDENCE_DELETE_TTL_H * 3600_000 });
        e.deleteRequest = { approvalId: a.id, by: me.name, byId: me.id, at: today, reason, category };
        await t.update("evidence", id, e, rec.version);
        await t.audit("evidence.delete.requested", `${id} v${e.ver} (${a.id}): ${EVIDENCE_DELETE_REASONS[category]}${rule.exception ? ` within ${EVIDENCE_ERROR_DAYS} days of upload, before the retention period ends (${rule.deletableFrom})` : ""}: ${reason}`);
        return ok(a.id);
      }
      if (what === "reviewer") {
        // WS3 (decision D6): a named reviewer, told by a notice. Never a contributor (the collector, a versioner, an uploader): the same SoD
        // the review itself applies, which is checked again when they decide (evidenceReviewBlock). Also the Evidence list's bulk action.
        refuse(evidenceWriteBlock(me.role), e.review.status === "Accepted" ? "Already accepted." : null);
        const to = ms.find((m) => m.id === str(r.body.reviewerId, 100)) ?? invalid("Choose an active member of your company.");
        refuse(evidenceReviewerRoleBlock(to.name, to.role)); // GAP-013: a company admin, owner or risk analyst
        if (contributors(e).has(to.id)) refuse(`Segregation of duties: ${to.name} collected, versioned or attached to this evidence, so they cannot review it. Choose someone else.`);
        const asked = (await requestsOfEvidence(t, e)).find((x) => x.assigneeId === to.id); // WS4: the request's assignee never reviews its evidence
        if (asked) refuse(`Segregation of duties: ${to.name} is the assignee of evidence request ${asked.id}, so they cannot review its evidence. Choose someone else.`);
        if (e.reviewer?.userId === to.id) return ok(e);
        e.reviewer = { userId: to.id, name: to.name, at: isoUtc(t.now), by: me.name, byId: me.id };
        await t.update("evidence", id, e, rec.version);
        await t.audit("evidence.reviewer.assigned", `${id} v${e.ver}: ${to.name} by ${me.name}`);
        if (to.id !== me.id) await t.notify(to.id, `${me.name} asked you to review evidence ${id} ${e.name.slice(0, 80)}.`, `/ws/evidence/${id}`);
        return ok(e);
      }
      return missing("Action");
    });
  });
  /** approve | reject (a different admin, with a reason) | withdraw (the requester). An approval deletes the files and keeps a tombstone. */
  const deleteDecide = wsRoute(h, "evidence", async (d, r, c) => {
    const id = str(r.path[2], 40); const decision = str(r.path[4], 10); const me = c.actor;
    await hide(d, c, id);
    if (!["approve", "reject", "withdraw"].includes(decision)) return missing("Action");
    if (decision === "approve") await assertNotFrozen(d, me, "evidence", id, "deletion"); // GAP-025: rejecting or withdrawing the request leaves it as it was
    const ret = decision === "approve" ? await evidenceRetention(d, me.tenantId, me.id) : null; const held = !!ret?.held;
    const ms = decision === "approve" ? await membersOf(d, me) : []; let gone: string[] = [];
    const res = await tx(d, c, async (t) => {
      const rec = await item(t, id); const e = rec.data;
      const a = await pendingDelete(t, e); if (!a) refuse("No pending deletion request.");
      if (decision === "withdraw") {
        if (a!.requestedBy !== me.id) refuse("Only the requester can withdraw a request.");
        await t.setApproval(a!.id, "Withdrawn"); await t.audit("approval.evidence.delete.withdrawn", `${a!.title} (${a!.id})`, "Approval");
        delete e.deleteRequest; await t.update("evidence", id, e, rec.version); await t.audit("evidence.delete.withdrawn", `${id} (${a!.id})`);
        return ok(true);
      }
      stale(r.body.seen, rec.version);
      refuse(evidenceDecideDeleteBlock(true, decidingRole(me, a!), a!.requestedBy === me.id),
        approvalBlock({ key: me.id, base: baseOf(me, a!) }, { status: a!.status, expiresAt: a!.expiresAt, approverRoles: a!.approverRoles, requestedBy: a!.requestedBy, forbid: a!.forbid, votes: a!.votes.map((v) => v.by) }, t.now));
      const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
      if (decision === "reject") {
        await t.setApproval(a!.id, "Rejected", reason); await t.audit("approval.evidence.delete.rejected", `${a!.title} (${a!.id}); reason: ${reason}`, "Approval");
        delete e.deleteRequest; await t.update("evidence", id, e, rec.version); await t.audit("evidence.delete.rejected", `${id} (${a!.id}) by ${me.name}`); await tellAbout(t, a!.requestedBy, a!, requestDecidedText(me.name, a!.title, "rejected", reason));
        return ok(true);
      }
      refuse(held ? EVIDENCE_HOLD_BLOCK : null); // the request stays pending; it can still be rejected or withdrawn
      // GAP-090: the retention period again, as it stands now (the exception counts from the day the deletion was asked)
      const category = evidenceDeleteReason(e.deleteRequest?.category);
      const rule = evidenceRetentionBlock({ uploaded: uploadedOn(e), asked: e.deleteRequest?.at ?? isoDayOf(t.now), today: isoDayOf(t.now), months: ret!.months, reason: category }); refuse(rule.block);
      await t.vote(a!.id, reason); await t.setApproval(a!.id, "Approved", reason); await t.audit("approval.evidence.delete.approved", `${a!.title} (${a!.id}); reason: ${reason}`, "Approval");
      const all = [...e.attachments, ...(e.retained ?? [])]; // WS10: the files of earlier versions go with it
      await t.insert("evidence-tombstone", id, { id, name: e.name, at: isoDayOf(t.now), requestedBy: a!.requestedByName, requestedById: a!.requestedBy, approvedBy: me.name, approvedById: me.id, reason: e.deleteRequest?.reason ?? "", category, files: all.map((f) => ({ name: f.name, sha256: f.sha256, bytes: f.bytes })) });
      await t.remove("evidence", id, rec.version);
      await onEvidenceDeleted(t, e); // WS4: a submitted request waits for its assignee again
      if (rule.exception) await t.audit("evidence.deleted.uploaded_in_error", `${id} v${e.ver}; ${EVIDENCE_DELETE_REASONS[category]}, before the retention period ends (${rule.deletableFrom}); requested by ${a!.requestedByName}, approved by ${me.name} (${a!.id})`);
      else await t.audit("evidence.deleted", `${id} v${e.ver}; requested by ${a!.requestedByName}, approved by ${me.name} (${a!.id})`);
      await tellAboutRecord(t, [a!.requestedBy], "evidence", "/ws/evidence", requestDecidedText(me.name, a!.title, "approved"));
      await evidenceStopped(t, e, ms, { why: "was deleted", counted: e.review.status === "Accepted" }); // BP-007
      gone = all.map((f) => f.path);
      return ok(true);
    });
    if (gone.length) await d.files.remove(gone).catch(() => { /* the record is gone; an orphaned file is found by the storage review */ });
    return res;
  }, { decides: true });
  /** Upload (raw bytes, at most 4 MB): checked, stored under the company's id, then recorded on the evidence in one transaction. */
  const upload = wsRoute(h, "evidence", async (d, r, c) => {
    await hide(d, c, str(r.path[2], 40));
    refuse(evidenceWriteBlock(c.actor.role));
    const late = await assertEvidenceOpen(d, c.actor, str(r.path[2], 40), "file upload", true); // GAP-025
    if (!d.files.configured) refuse("File storage is not configured yet. Ask the platform owner to create the evidence bucket (SUPABASE.md section 4d).");
    const id = str(r.path[2], 40);
    await tx(d, c, async (t) => { const e = (await item(t, id)).data; if (e.attachments.length >= EVIDENCE_FILES_PER_ITEM) invalid(`At most ${EVIDENCE_FILES_PER_ITEM} files per evidence item.`); });
    const ok1 = await acceptUpload(d, c.actor, r, "evidence"); // WS5: name, type, size, content, re-encoded pictures, malware scan
    const bytes = ok1.bytes; // what is stored (a picture encoded again), with its own size and hash
    const fileId = randomUUID(); const path = `${c.actor.tenantId}/${id}/${fileId}.${ok1.ext}`;
    const ms = await membersOf(d, c.actor); await d.files.put(path, bytes, ok1.type);
    try {
      return await tx(d, c, async (t) => {
        const rec = await item(t, id); const e = rec.data; const me = c.actor;
        if (e.attachments.length >= EVIDENCE_FILES_PER_ITEM) invalid(`At most ${EVIDENCE_FILES_PER_ITEM} files per evidence item.`); // again, under the row lock
        keepAccepted(e); e.attachments.push({ id: fileId, name: ok1.name, size: kb(bytes.length), bytes: bytes.length, by: me.name, byId: me.id, at: isoUtc(t.now), path, sha256: ok1.sha256, type: ok1.type, scan: ok1.scan });
        const settle = await change(t, e, ms, rec.version, "had a file added and waits for review again");
        await t.audit("evidence.attachment.added", `${id} v${e.ver}: ${ok1.name} (${kb(bytes.length)}; malware scan: ${ok1.scan.status})${late}`);
        await settle();
        return ok({ id: fileId });
      });
    } catch (x) { await d.files.remove([path]).catch(() => undefined); throw x; }
  });
  /** remove (WS10): a new version without the file, with a note; the file is kept (retained) and nothing is deleted from storage. Viewing and
   *  downloading, current or earlier files, are GET files/evidence/<id>/<file>/<as> (server/files/routes.ts, evidenceFiles). */
  const file = wsRoute(h, "evidence", async (d, r, c) => {
    const id = str(r.path[2], 40); const fileId = str(r.path[4], 40); const what = r.path[5]; const me = c.actor;
    await hide(d, c, id);
    if (what !== "remove") return missing("Action");
    const late = await assertEvidenceOpen(d, me, id, "file removal", true); // GAP-025
    const ms = await membersOf(d, me);
    return tx(d, c, async (t) => {
      const rec = await item(t, id); const e = rec.data; const f = e.attachments.find((x) => x.id === fileId) ?? missing("File");
      refuse(evidenceFileRemoveBlock(me.role));
      stale(r.body.seen, rec.version);
      const note = txt(r.body.note, EVIDENCE_REMOVE_NOTE.max); const bad = textBlock(note, EVIDENCE_REMOVE_NOTE.min, "A note on why the file is removed"); if (bad) invalid(bad);
      const at = isoUtc(t.now); const from = e.ver; keepAccepted(e);
      e.attachments = e.attachments.filter((x) => x.id !== fileId);
      (e.retained ??= []).push({ ...f, ver: from, removedInVer: from + 1, removedAt: at, removedBy: me.name, removedById: me.id, note });
      e.ver = from + 1; e.updated = at;
      e.history.push({ ver: e.ver, at, by: me.name, byId: me.id, note: `Removed ${f.name}: ${note}`, removed: { id: f.id, name: f.name } }); // the remover is a contributor of the new version
      const settle = await change(t, e, ms, rec.version, "had a file removed and waits for review again");
      await t.audit("evidence.attachment.removed", `${id} v${e.ver}: ${f.name} removed by ${me.name}; kept as part of v${from} (not deleted); note: ${note}${late}`);
      await settle();
      return ok({ ver: e.ver });
    });
  });

  return {
    // the upload route comes before ":what" so that "files" is never taken for an action
    "GET ws/data/evidence": data, "POST ws/evidence": create, "PATCH ws/evidence/:id": update, "POST ws/evidence/:id/files": upload, "POST ws/evidence/:id/:what": action,
    "POST ws/evidence/:id/delete-requests/:decision": deleteDecide, "POST ws/evidence/:id/files/:fileId/:what": file,
  };
}
export type { Rec };

/** WS2: an evidence file for the viewer or a download, with the same checks as reading the evidence: the Evidence module (the files route),
 *  and for an external auditor only evidence shared with their live engagement (anything else does not exist: 404, checked first). */
export const evidenceFiles: FileSurfaceDef = {
  mod: "evidence",
  async find(t: WsTx, a: Actor, id: string, fileId: string) {
    if (a.role === "auditor") await scopeGuard(t, "evidence", id, "Evidence");
    const rec = await item(t, id); const e = a.role === "auditor" ? auditorVersion(rec.data) ?? missing("Evidence") : rec.data; // BP-013: an auditor, the files of the accepted version
    const cur = e.attachments.find((x) => x.id === fileId);
    if (cur) return { surface: "evidence", recordId: id, recordVersion: rec.version, recordLabel: `v${e.ver}`, fileId, name: cur.name, path: cur.path, sha256: cur.sha256, cat: "Control" };
    // WS10: a file of an earlier version, kept when it was removed (gone only with the evidence's deletion or the retention purge)
    const old = (e.retained ?? []).find((x) => x.id === fileId) ?? missing("File");
    return { surface: "evidence", recordId: id, recordVersion: rec.version, recordLabel: `v${old.ver} (earlier version)`, fileId, name: old.name, path: old.path, sha256: old.sha256, cat: "Control" };
  },
};
