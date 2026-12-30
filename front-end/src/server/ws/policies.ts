/* Server-only. Policies on the server (production programme group 2; inventory: docs/architecture/inventory/group2-*.md, section 1). The
   versioned lifecycle of the demonstration (draft, review with a named approver, approval, publication, emergency change with retrospective
   four-eyes, ownership, mapped controls, acknowledgements), with every rule from src/lib/rulesWs.ts and people compared by user id.
   Deliberate differences: the approver can be neither the owner nor the submitter; acceptance counts are real (active members, and their
   acknowledgements of the live version); reminders reach the members who have not acknowledged (in-app notices, once a day per policy);
   an emergency change on a 0.x draft records the published 1.0 (the demonstration does too); "Next review" and dates are the server's (UTC).
   An emergency change whose retrospective approval is rejected, or not given within 5 business days (the request expires then), stops being the
   live policy (src/lib/policyEmergency.ts); its version is found by the exception it names, never by its number, and a new draft never reuses a
   number. An emergency version in force without an approval is settled by a Company Admin: the last approved version back in force, or a
   normal approval of the text (listed in their My Work). The owner never approves or publishes their own
   policy, however they became the owner, and offboarding that makes the named approver the owner returns the version to draft.
   WS6 (policyReading.ts): an acknowledgement or a decision (approve, reject, request changes, publish, save and decide later, and the
   retrospective approval or rejection of an emergency change, on its emergency version) is refused unless the server served that exact
   version (its label and content hash) to that person; the approval is bound to the hash it approved, and a change of content after it sends
   the version back to review. Rejecting needs a reason of at least 15 characters; staff never reject. The self-approval, named-approver,
   delegation and emergency rules are unchanged (owner decision D14: one named approver; a second approver only on the emergency path).
   Owner decision 2026-12-29: a version needs written text to be submitted, approved or published (src/lib/policyText.ts); one
   emergency change of a policy waits for its retrospective approval at a time (emergencyWaitingBlock); and after a rejected or lapsed one the
   next waits for a normal approval (emergencyRepeatBlock).
   GAP-020: a Company Admin may name another approver for an Approved version waiting to be published, with a reason (never themselves, an
   author or last editor, the owner or the submitter); the approval itself stays as given.
   Owner decision 2026-12-06 (item 7): policy approvals go through the approvals queue. Submitting a version opens one `policy.approve`
   request addressed to the named approver, expiring after the policy approval window (see below); it is the approver's item in the one
   inbox (My Work, GET ws/data/actionable). Approving, rejecting and requesting changes run the queue's checks on it (not the requester, not a
   forbidden person, an approver role, not expired, one vote; the database's vote guard on an approval) on top of every rule above, and the
   version record keeps the outcome as before. Renaming the approver, a withdrawal, an emergency publication or offboarding that returns the
   version to draft close the open request with a recorded reason (one open request per version); a request that runs out returns the
   version to draft (lapseReviews). A version in review without a request (submitted before this change, or sent back to review by WS6's
   publication check) is decided on its record with the policy rules alone, as before. Publication stays on the version record (its effective
   date may be up to 90 days ahead, beyond any queue expiry).
   Owner decision 2026-12-06 (evening): the request's expiry is the company's policy approval window (policyWindow.ts; 24 hours unless a
   company admin chose up to 14 days), read when the request is opened and stored on it: a later change of the setting does not move it. An
   expiry's messages name the window the request was opened with. Status names follow the spec boards (lib/policyStatus.ts): the stored
   top-level status says Approved for a policy in force ("Active" before, read as Approved) and Awaiting approval while the working version's
   request is open in the approvals queue; Review due and Overdue are derived from the review date, never stored. */
import type { ActionItem } from "@/lib/actionable";
import { returnedPolicyWork, serverPerson } from "@/lib/workItems";
import { emergencyDecidedText, emergencyLapsedText, policyApprovedText, policyPublishedText } from "@/lib/requestPath";
import {
  POLICY_APPROVE_KIND, POLICY_CYCLES, POLICY_EMERGENCY_DAYS, addBusinessDaysIso, addMonthsIso, endOfLocalDay, isoDayOf, nextMinor,
  policyApproveBlock, policyApproveTitle, policyApproverBlock, policyDecideExceptionBlock, policyEditBlock, policyEffectiveBlock, policyEmergencyBlock, policyPublishBlock, policyPublisherBlock,
  policyReviewExpired, policyReviewExpiredText, policySubmitBlock, policyUnapprovedBlock, requestWindowH, roleBlock, textBlock,
  recordTitleBlock,
  archivedControlBlock,
} from "@/lib/rulesWs";
import { policyBaseStatus } from "@/lib/policyStatus";
import { policyWindowIn } from "./policyWindow";
import { approvalBlock, reasonBlock } from "@/lib/rules";
import {
  emergencyRepeatBlock, emergencyVersionOf, emergencyWaitingBlock, normalApprovalBlock, noteNormalApproval, previousVersion, restoreApproved, restoreBlock, startedText, unapprovedInForce, unapprovedText, unwindEmergency, unwoundText, waitsForOwner,
  emergencyName, emergencyNobodyLog, emergencyNobodyText, nextApprovalLog, nextApprovalNote, nextApprovalOf, nextApprovalText, versionsOf,
  type EmergencyNotes, type EmergencyPublisher, type NextApproval,
} from "@/lib/policyEmergency";
import { APPROVAL_FIELDS, NO_TEXT_APPROVE, NO_TEXT_APPROVER, NO_TEXT_EMERGENCY, NO_TEXT_EXCEPTION, NO_TEXT_PUBLISH, NO_TEXT_SUBMIT, policyTextBlock } from "@/lib/policyText";
import type { Deps } from "../types";
import { decides, type Deciders } from "./namedApprover";
import { approversAmong, approversFor, approvalsView, asMember, decidingRole, invalid, membersOf, modAllowed, missing, namesOf, ok, refuse, str, sweepApprovals, txt, wsRoute, type WsHelpers, baseOf, tellAboutRecord, recordPath } from "./common";
import { POLICY_APPROVER_NOT_ELIGIBLE, leadsProgramme } from "@/lib/duties";
import { assertNotFrozen, auditorScope, scopeGuard, withoutMemberIds } from "./audits";
import { actsAs, delegationsOf, sweepDelegations } from "./delegation";
import { WsRefused, isoUtc, type Actor, type Rec, type WsTx } from "./store";
import { BINDING_BROKEN, CHANGES_MIN, EXCEPTION_REASON_MAX, NOTE_MAX, REJECT_MIN, STALE_READ, ackStatusOf, policyRejectBlock, type PolicyReading } from "@/lib/policyReading";
import type { ApprovalRow, MemberRow } from "../directory";
import {
  DRAFT_KIND, ackCounts, ackersOf, acksOfUser, assertRead, carryView, contentHash, draftId, feedbackOfPolicies, feedbackOfUser, feedbackView, recordAck, recordView, type Ack, type DecisionDraft,
} from "./policyReading";

type VStatus = "Draft" | "In review" | "Approved" | "Published" | "Superseded";
export interface Version {
  ver: string; name: string; status: VStatus; body: string; note: string; cycle: number;
  author: string; authorId: string; editors: string[]; editorIds: string[]; lastEditor: string; lastEditorId: string; createdAt: string;
  approver?: string; approverId?: string; approverRole?: string; submittedAt?: string; submittedById?: string;
  approvedBy?: string; approvedById?: string; approvedOnBehalfOf?: string; approvedAt?: string; approvalReason?: string; effective?: string;
  /** WS6: the content hash the approver read and approved; publishing checks the content still has it (otherwise the approval no longer counts) */ approvedHash?: string;
  /** WS6: the content hash that was published */ publishedHash?: string;
  publishedBy?: string; publishedById?: string; publishedAt?: string; supersededAt?: string; emergency?: boolean; exceptionId?: string;
  /** An emergency version taken out of force: its retrospective approval was rejected, or not given in time. */
  withdrawn?: "rejected" | "lapsed";
  /** An emergency version in force without an approval: the draft a Company Admin started to approve its text normally. */
  normalApproval?: { ver: string; by: string; byId: string; at: string };
  /** On that draft: who published its text as an emergency change (never its approver). */
  emergencyPublisher?: EmergencyPublisher;
  /** Owner decision 2026-12-06 (item 7): the approvals-queue request of this version's review (`policy.approve`): open while the version is in
   *  review; on an approved version, the request it was approved through. None: submitted before policy approvals used the queue. */
  requestId?: string;
}
export interface PolicyException {
  id: string; ver: string; by: string; byId: string; at: string; reason: string; dueBy: string; approvalId: string; status: "Pending" | "Approved" | "Rejected" | "Expired"; decidedBy?: string; decidedAt?: string;
  /** The first version published through the normal approval after this emergency change. */ normallyApproved?: string;
}
export interface Policy {
  id: string; name: string; status: string; ver: string; owner: string; ownerId: string; creator: string; creatorId: string; review: string; body: string;
  versions: Version[]; changeLog: { at: string; ver: string; by: string; action: string; reason: string }[]; exceptions: PolicyException[]; mappedControls: string[]; lastRemindedAt?: number;
}
const EMG = ["policy.emergency"];
const APPROVE = [POLICY_APPROVE_KIND];
const WORKING: VStatus[] = ["Draft", "In review", "Approved"];
export const live = (p: Policy) => p.versions.find((v) => v.status === "Published");
const work = (p: Policy) => p.versions.find((v) => WORKING.includes(v.status));
const editorIds = (v: Version) => new Set([v.authorId, v.lastEditorId, ...v.editorIds]);
/** Everyone who never decides on the version: its author and editors and, on a normal approval of an emergency change's text, its publisher. */
const excludedIds = (v: Version) => new Set([...editorIds(v), ...(v.emergencyPublisher?.byId ? [v.emergencyPublisher.byId] : [])]);
const DAY_FMT = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
/** The top-level fields other readers use (the v1 API, exports): the live version's, else the working one's. The status in the spec boards'
 *  words (lib/policyStatus.ts): Approved when in force (written "Active" before; read as Approved), Awaiting approval while the working
 *  version's request is open in the approvals queue. */
function syncTop(p: Policy) {
  const l = live(p), w = work(p);
  if (l) { p.status = "Approved"; p.ver = l.ver; p.name = l.name; }
  else if (w) { p.status = policyBaseStatus(p); p.ver = w.status === "Draft" ? w.ver + " draft" : w.ver; p.name = w.name; }
}
/** WS7: events keep their UTC instant (older entries keep the day they were stored with; the screens show those as dates). */
const log = (t: WsTx, p: Policy, ver: string, action: string, reason = "") => { p.changeLog.push({ at: isoUtc(t.now), ver, by: t.actor.name, action, reason: reason.slice(0, 900) }); };
const cycleOf = (v: unknown, fallback: number) => ((POLICY_CYCLES as readonly number[]).includes(Number(v)) ? Number(v) : fallback);
async function policy(t: WsTx, id: string) { return (await t.get<Policy>("policy", id)) ?? missing("Policy"); }
/** An admin or owner of the company, by id (or, from the demonstration's dialogs, an exact name that only one member has). */
async function adminOrOwner(d: Deps, a: Actor, v: { id?: unknown; name?: unknown }, msg: string) {
  const ms = (await membersOf(d, a)).filter((m) => ["admin", "owner"].includes(m.role));
  const id = str(v.id, 100); const name = txt(v.name, 80);
  const hits = id ? ms.filter((m) => m.id === id) : ms.filter((m) => m.name === name);
  if (hits.length !== 1) invalid(hits.length > 1 ? "Two admins or owners share this name. Ask a company admin to tell them apart." : msg);
  return hits[0];
}

/** GAP-018: the roles that acknowledge policies: those that open My Account, where an acknowledgement is made (admin, owner, analyst and
 *  employee). External auditors, vendor contacts and viewers cannot acknowledge, so they are neither counted nor reminded. */
export const acknowledgesPolicies = (role: string) => modAllowed(role, "me");

/** WS6: the signed-in person acknowledges the live version they were shown (served to them by the viewer, named by its content hash): once
 *  per person and version, never overwritten, with the server's time. Without that version served to them it is refused (policyReading.ts). */
async function acknowledge(t: WsTx, p: Policy, ver: unknown, hash: unknown) {
  const l = live(p); if (!l) invalid("Only a published policy can be acknowledged.");
  if (ver !== undefined && ver !== null && ver !== "" && str(ver, 20) !== l!.ver) throw new WsRefused(STALE_READ, 409); // they read another version
  const h = await assertRead(t, p.id, l!, hash);
  const a = await recordAck(t, p.id, l!, h);
  return { at: a.at, ver: a.ver, hash: h }; // WS7: the stored value (an instant, or an older day); the screen formats it
}
/** WS6: the version a working version is compared with (lib/policyEmergency.ts): the latest one before it that was in force, if any, leaving
 *  out rejected and lapsed emergency changes. */
const previousOf = (p: Policy, w: Version): Version | null => previousVersion(p.versions, w, p.exceptions);
/** WS6: once a person decided on a version, their private draft remarks for it (Save and decide later) are gone. */
async function dropDraft(t: WsTx, policyId: string, ver: string) {
  const r = await t.get<DecisionDraft>(DRAFT_KIND, draftId(policyId, ver, t.actor.id)); if (r) await t.remove(DRAFT_KIND, r.id, r.version);
}

/** Acting as the named approver: the approver, or their live delegate, but never the owner or the submitter of the version, nor the publisher
 *  of the emergency change whose text it has, by delegation. */
async function viaDelegate(t: WsTx, me: Actor, p: Policy, w: Version | undefined): Promise<{ ok: boolean; onBehalfOf: string | null; onBehalfOfId?: string | null }> {
  const as = await actsAs(t, me, w?.approverId, { requestedBy: w?.submittedById, forbid: [p.ownerId] });
  return as.onBehalfOf && (me.id === p.ownerId || me.id === w?.submittedById || me.id === w?.emergencyPublisher?.byId) ? { ok: false, onBehalfOf: null } : as;
}
/** The version an emergency change published (the one that names the exception); none once a rejection or lapse returned it to draft. */
const emergencyOf = (p: Policy, x: PolicyException) => emergencyVersionOf(p.versions, x, p.exceptions);
/** Why this person cannot decide the retrospective approval of an emergency change (null: they may): the exception is pending, an admin or
 *  owner, never the publisher or an author or editor of the version, and the four-eyes request's own rules (not expired, not forbidden). */
function exceptionBlock(t: WsTx, me: Actor, x: PolicyException, v: Version | undefined, a: ApprovalRow): string | null {
  return policyDecideExceptionBlock(x.status, decidingRole(me, a), me.id === x.byId || (!!v && excludedIds(v).has(me.id)))
    || approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((y) => y.by) }, t.now);
}
/* ---------- owner decision 2026-12-30: an undecided emergency change (lib/policyEmergency.ts) ---------- */
const POLICY_APPROVERS = ["admin", "owner"];
/** The active members, the signed-in person among them, whose role or duty decides a policy request of this kind. A version is approved by an
 *  admin or owner only, so a Compliance Lead of another role decides emergency changes and no version. Read from the directory's rows before the
 *  unit of work (connGuard.ts). */
export const policyDeciders = (rows: readonly MemberRow[], me: Actor, kind = POLICY_APPROVE_KIND): string[] =>
  approversAmong(kind === POLICY_APPROVE_KIND ? rows.filter((m) => POLICY_APPROVERS.includes(m.role)) : rows, { ...me, id: "" }, "policies", { kind, approverRoles: POLICY_APPROVERS }).map((m) => m.id);
/** Who published an emergency change and who wrote its text. */
const involvedIn = (x: PolicyException, vs: Version[]) => [x.byId, ...vs.flatMap((v) => [...excludedIds(v)])];
/** The rule of the working version while an emergency change of the policy is undecided (null: none is): `deciders` from policyDeciders. */
const nextRule = (p: Policy, w: Version | undefined, deciders: readonly string[]): NextApproval | null =>
  nextApprovalOf(p.versions, p.exceptions ?? [], involvedIn, deciders, [p.ownerId, w?.submittedById ?? "", ...(w ? excludedIds(w) : [])].filter(Boolean));
/** Why these people (the named approver, and whoever acts for them) cannot approve the version (null: they may). */
const nextBlock = (r: NextApproval | null, ...ids: (string | undefined)[]): string | null => (r && !r.sole && ids.some((id) => !!id && r.people.includes(id)) ? nextApprovalText(r.change) : null);
/** Whom an undecided emergency change keeps out of the approval this request asks for ([]: nobody), for its reminders (scheduler.ts). */
export async function keptOutOfNext(t: WsTx, a: ApprovalRow, who: Deciders): Promise<string[]> {
  const p = (await t.get<Policy>("policy", String(a.payload.policyId ?? a.subject ?? "")))?.data; if (!p) return [];
  const any = { kind: POLICY_APPROVE_KIND, approverRoles: POLICY_APPROVERS, forbid: [], requestedBy: "", payload: {} };
  const r = nextRule(p, work(p), [...who.people].filter(([id, m]) => POLICY_APPROVERS.includes(m.role) && decides(who, id, any)).map(([id]) => id)); return r && !r.sole ? r.people : [];
}
/** Which of them may only because nobody else could: their name (null: neither needs it). */
const soleName = (r: NextApproval | null, ...who: { id?: string; name?: string }[]): string | null => (r?.sole ? who.find((x) => !!x.id && r.people.includes(x.id))?.name ?? null : null);
/** What a manager's screens show of it: the rule by name, and the emergency changes nobody could decide now. `who`: policyDeciders of the approval of a
 *  policy and of an emergency change, read once for every policy. */
function emergencyFacts(p: Policy, me: Actor, now: number, who: { approve: readonly string[]; emergency: readonly string[] }, names: ReadonlyMap<string, string>): { nextApproval: NextApproval | null; emergencyNotes: EmergencyNotes } {
  // a draft is submitted by the policy's owner, whoever submitted it before
  const w = work(p); const r = nextRule(p, w?.status === "Draft" ? { ...w, submittedById: p.ownerId } : w, who.approve); const regulated = me.tier === "regulated";
  const nobody = (out: string[]) => !who.emergency.some((id) => !out.includes(id)); const waiting: Record<string, string> = {};
  for (const x of (p.exceptions ?? []).filter((y) => y.status === "Pending")) if (nobody(involvedIn(x, versionsOf(p.versions, x, p.exceptions)))) waiting[x.id] = emergencyNobodyText({ dueBy: x.dueBy, regulated, change: emergencyName(x) });
  const known = new Map(p.versions.flatMap((v) => [[v.authorId, v.author], [v.lastEditorId, v.lastEditor], ...v.editorIds.map((id, i) => [id, v.editors[i]]), [v.emergencyPublisher?.byId, v.emergencyPublisher?.by]] as [string, string][]).concat((p.exceptions ?? []).map((x) => [x.byId, x.by])));
  const publish = me.role === "admin" && w && !policyEmergencyBlock(me.role, w.status, emergencyWaitingBlock(p.exceptions)) && nobody([me.id, ...excludedIds(w)]) ? emergencyNobodyText({ dueBy: addBusinessDaysIso(now, POLICY_EMERGENCY_DAYS), regulated }) : null;
  return { nextApproval: r && { ...r, people: [...new Set(r.people.map((id) => names.get(id) ?? known.get(id) ?? "").filter(Boolean))] }, emergencyNotes: { publish, waiting } };
}
/** The owner never approves or publishes their own policy: not as the named approver (ownership can change after the approver was named,
 *  for example in offboarding), and not as an approver's delegate. Nor does the person who published the version's text as an emergency
 *  change, on the normal approval of that text. */
function ownerBlock(p: Policy, w: Version | undefined, me: Actor, what: "approve" | "publish" | "reject"): string | null {
  const published = w?.emergencyPublisher?.byId;
  if (w?.approverId !== p.ownerId && me.id !== p.ownerId) return policyPublisherBlock(!!published && (w!.approverId === published || me.id === published));
  return `Segregation of duties: the policy owner cannot ${what} their own policy. Return it to draft and name a different approver.`;
}

/* ---------- owner decision 2026-12-06 (item 7): the review's request in the approvals queue ---------- */
const policyRec = (p: Policy) => ({ record: { kind: "policy", id: p.id } });
/** Opens the version's one approval request, addressed to its named approver (payload `approverId`: only they or their live delegate decide
 *  it), expiring after the company's policy approval window as it is now (policyWindow.ts): the expiry is stored on the request, so a later
 *  change of the setting never moves it. The requester is the person submitting or renaming the approver; the owner, the submitter and every
 *  author or editor are forbidden too, so the queue and the database's vote guard refuse them whatever else happens. */
async function openReview(t: WsTx, p: Policy, w: Version): Promise<ApprovalRow> {
  const forbid = [...new Set([p.ownerId, w.submittedById ?? "", ...excludedIds(w)])].filter((x) => !!x && x !== t.actor.id);
  const hours = await policyWindowIn(t);
  const a = await t.request({ kind: POLICY_APPROVE_KIND, title: policyApproveTitle(w.name, w.ver), subject: p.id, needs: 1, approverRoles: ["admin", "owner"], forbid, ttlMs: hours * 3600_000,
    payload: { policyId: p.id, ver: w.ver, approverId: w.approverId ?? null, approver: w.approver ?? null, hash: await contentHash(w), windowH: hours } });
  w.requestId = a.id; return a;
}
/** Closes the version's open request with a recorded reason (superseded, withdrawn): once; a request already decided or expired stays as it
 *  is. The version no longer names it. */
async function closeReview(t: WsTx, p: Policy, w: Version, status: "Rejected" | "Withdrawn", reason: string): Promise<void> {
  const id = w.requestId; if (!id) return; delete w.requestId;
  const a = await t.approval(id, APPROVE); if (!a || a.status !== "Pending") return;
  await t.setApproval(a.id, status, reason.slice(0, 500));
  await t.audit(`approval.${POLICY_APPROVE_KIND}.${status === "Rejected" ? "rejected" : "withdrawn"}`, `${a.title} (${a.id}); ${reason.slice(0, 300)}`, "Approval", false, policyRec(p));
}
/** The open request of a version in review, locked for the decision (null: the version has none, and is decided on its record as before). */
async function reviewOf(t: WsTx, w: Version | undefined): Promise<ApprovalRow | null> {
  return w?.status === "In review" && w.requestId ? t.approval(w.requestId, APPROVE) : null;
}
/** The queue's refusal for this person on the version's request (the shared rule, lib/rules.ts): null when they may decide it, or when the
 *  version has no request. Deny by default: a request the version names that cannot be found refuses. `changes`: a request for changes,
 *  which a named approver who lost the admin or owner role may still make (as before; they can no longer approve), so the queue's role check
 *  is left out of it and every other check (open, not expired, not the requester or a forbidden person) applies. */
function queueBlock(t: WsTx, me: Actor, w: Version | undefined, a: ApprovalRow | null, changes = false): string | null {
  if (!w?.requestId || w.status !== "In review") return null;
  if (!a) return "The approval request of this version was not found.";
  const base = changes && !a.approverRoles.includes(me.role) ? a.approverRoles[0] : baseOf(me, a);
  const why = approvalBlock({ key: me.id, base }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now);
  return why && (a.status === "Expired" || (a.status === "Pending" && a.expiresAt <= t.now)) ? policyReviewExpired(requestWindowH(a)) : why;
}
/** Records the approver's decision on the version's request: an approval is a vote (the database's vote guard applies) and approves it; a
 *  rejection or a request for changes closes it as Rejected with the reason. Nothing for a version decided on its record. */
async function decideReview(t: WsTx, p: Policy, w: Version, a: ApprovalRow | null, outcome: "Approved" | "Rejected", reason: string, onBehalfOf: string | null | undefined) {
  if (!a) return;
  if (outcome === "Approved") { await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason); }
  else { await t.setApproval(a.id, "Rejected", reason.slice(0, 500)); delete w.requestId; }
  await t.audit(`approval.${POLICY_APPROVE_KIND}.${outcome === "Approved" ? "approved" : "rejected"}`, `${a.title} (${a.id}); reason: ${reason.slice(0, 300)}`, "Approval", false, { ...policyRec(p), onBehalfOf: onBehalfOf ?? null });
}
/** A version leaves review for its owner's draft: the approver is no longer named. */
function backToDraft(w: Version) { w.status = "Draft"; delete w.approver; delete w.approverId; delete w.approverRole; }
/** Approval requests of policy versions that ran out expire (the queue's own sweep: once, by "System", every pending one however many there
 *  are, a batch at a time), and each version still waiting on its request returns to draft; its owner is told. Returns the policies it
 *  changed, each with the window (hours) its request was opened with. Run before anything reads or decides policies, as emergency changes lapse. */
export async function lapseReviews(t: WsTx): Promise<Map<string, number>> {
  const changed = new Map<string, number>();
  for (const a of await sweepApprovals(t, APPROVE)) {
    const id = typeof a.payload.policyId === "string" ? a.payload.policyId : String(a.subject ?? "");
    const rec = id ? await t.get<Policy>("policy", id) : null; if (!rec) continue;
    const p = rec.data; const w = work(p);
    if (!w || w.status !== "In review" || w.requestId !== a.id) continue; // superseded meanwhile: nothing else to change
    const hours = requestWindowH(a); const what = policyReviewExpiredText(w.approver ?? "", hours);
    backToDraft(w); delete w.requestId;
    p.changeLog.push({ at: isoUtc(t.now), ver: w.ver, by: "Deadline passed", action: "Review request expired", reason: what });
    syncTop(p); await t.update("policy", rec.id, p, rec.version);
    await t.audit("policy.review.expired", `${p.id} v${w.ver} (${a.id}): ${what}`, "Policy", true, policyRec(p));
    await t.notify(p.ownerId, `The review of policy ${p.id} ${w.name.slice(0, 80)} v${w.ver} expired: ${what}.`, `/ws/policies/${p.id}`);
    changed.set(p.id, hours);
  }
  return changed;
}

/** WS9: the policy versions this person can approve or publish now (also by delegation), with exactly the checks of the approve and publish
 *  routes (for a version with an approval request, the queue's too: it is their item in the one inbox, due when it expires); and the published
 *  policies whose live version they have not acknowledged. `unapproved`, for a Company Admin: the policies with an emergency change in force
 *  without an approval, until one of them put the last approved version back or a normal approval of the text is under way. `submit`, for the
 *  policy's owner: the draft of such a normal approval, while it waits to be submitted. `deciders`: policyDeciders. */
export async function policyWorkOf(t: WsTx, me: Actor, deciders: readonly string[]) {
  const decide: { id: string; name: string; ver: string; kind: "approve" | "publish"; onBehalfOf: string | null; requestId?: string; expiresAt?: number }[] = []; const acks: { id: string; name: string; ver: string }[] = [];
  const unapproved: { id: string; name: string; ver: string; detail: string }[] = []; const submit: { id: string; name: string; ver: string; detail: string }[] = []; const returned: ActionItem[] = []; const person = serverPerson(me, (mod) => modAllowed(me.role, mod)); const settles = !policyUnapprovedBlock(me.role) && modAllowed(me.role, "policies");
  // WS6: the person's acknowledgements, read by person (every one); one counts for the live version when it names that version's content
  const today = isoDayOf(t.now); const mine = await acksOfUser(t, me.id);
  const recs: Rec<Policy>[] = []; await t.scan<Policy>("policy", {}, (b) => { recs.push(...b); }, { batch: 500 }); // every policy: a list stops at its limit
  // the open requests of the versions in review, read by their ids (paging phase 1c: never searched for among the newest 200)
  const ids = recs.map((x) => work(x.data)).filter((w): w is Version => w?.status === "In review" && !!w.requestId).map((w) => w.requestId!);
  const reqs = new Map((ids.length && modAllowed(me.role, "policies") ? await t.approvalsById(ids, APPROVE) : []).map((a) => [a.id, a]));
  for (const { data: p } of recs) {
    const l = live(p); if (l) { const h = await contentHash(l); if (!mine.some((a) => a.policyId === p.id && ackCounts(a, l.ver, h))) acks.push({ id: p.id, name: p.name, ver: l.ver }); }
    const w = work(p); const u = unapprovedInForce(p.versions, p.exceptions);
    if (u && settles && !u.underWay) unapproved.push({ id: p.id, name: u.version.name, ver: u.version.ver, detail: `${unapprovedText(u)}. ${startedText(u)}`.trim() });
    if (u && w && waitsForOwner(u) && modAllowed(me.role, "policies") && !policySubmitBlock(me.role, p.ownerId === me.id, p.owner, w.status)) submit.push({ id: p.id, name: w.name, ver: w.ver, detail: `${unapprovedText(u)}.` });
    if (p.ownerId === me.id) returned.push(...returnedPolicyWork(person, p, w));
    if (!w || !modAllowed(me.role, "policies") || (w.status !== "In review" && w.status !== "Approved")) continue;
    const as = await viaDelegate(t, me, p, w);
    const base = { role: me.role, workStatus: w.status, approver: w.approver ?? null, isEditor: editorIds(w).has(me.id), actsAsApprover: as.ok };
    if (w.status === "In review" && !policyApproveBlock(base) && !ownerBlock(p, w, me, "approve") && !nextBlock(nextRule(p, w, deciders), w.approverId, me.id)) {
      const a = w.requestId ? reqs.get(w.requestId) ?? null : null;
      if (!queueBlock(t, me, w, a)) decide.push({ id: p.id, name: w.name, ver: w.ver, kind: "approve", onBehalfOf: as.onBehalfOf, ...(a ? { requestId: a.id, expiresAt: a.expiresAt } : {}) });
    }
    if (w.status === "Approved" && !policyPublishBlock({ ...base, effective: w.effective, today }) && !ownerBlock(p, w, me, "publish")) decide.push({ id: p.id, name: w.name, ver: w.ver, kind: "publish", onBehalfOf: as.onBehalfOf });
  }
  return { decide, acks, unapproved, submit, returned };
}
/** The policy's text and next review follow the version made live again (none: the policy has no version in force). */
function inForce(p: Policy, l: Version | null, today: string) {
  p.body = l ? l.body : ""; p.review = l ? DAY_FMT(addMonthsIso(l.effective || l.publishedAt || today, l.cycle)) : "Not started";
}
/** Takes a rejected or lapsed emergency change out of force (src/lib/policyEmergency.ts) and returns the sentence that describes it. */
function unwind(p: Policy, x: PolicyException, today: string, outcome: "rejected" | "lapsed"): string {
  const u = unwindEmergency(p.versions, x, p.exceptions, today, outcome);
  if (u.changed) inForce(p, u.restored, today);
  return unwoundText(x, u, outcome);
}
/** Ownership moves to someone else in offboarding: a version that names the new owner as its approver goes back to draft (the approver is
 *  never the owner), as when ownership is reassigned by hand. */
export async function policyOwnerChanged(t: WsTx, p: Policy, to: { id: string; name: string }, why: string): Promise<boolean> {
  const from = p.owner; p.owner = to.name; p.ownerId = to.id;
  log(t, p, p.ver, "Ownership reassigned", `${from} → ${to.name}: ${why}`);
  const w = work(p);
  if (!w || !["In review", "Approved"].includes(w.status) || w.approverId !== to.id) { syncTop(p); return false; }
  const was = w.status;
  // owner decision 2026-12-06 (item 7): the review's open request is closed with the reason (an approved version's request was decided already)
  if (was === "In review") await closeReview(t, p, w, "Withdrawn", `Superseded: ${to.name}, the new owner, was the named approver`);
  w.status = "Draft";
  for (const k of ["approver", "approverId", "approverRole", "approvedBy", "approvedById", "approvedOnBehalfOf", "approvedAt", "approvalReason", "effective", "requestId"] as const) delete w[k];
  log(t, p, w.ver, was === "Approved" ? "Approval withdrawn, returned to draft" : "Returned to draft", `${to.name}, the new owner, was the named approver; name a different approver`);
  syncTop(p); return true;
}
/** Emergency changes past their deadline (the end of the due day) without a decision lapse: the request expires, the change is taken out of
 *  force, and whoever published it and the owner are told. Run before anything reads or decides policies (Policies, My Work, acknowledgements, Overview), as approvals are swept. */
/** Scheduler job 21 (and every read of the register): review requests and emergency exceptions that ran out, and delegations that ended. */
export async function sweepPolicies(t: WsTx) { await lapseEmergencies(t); await lapseReviews(t); await sweepApprovals(t, EMG); await sweepDelegations(t); }
export async function lapseEmergencies(t: WsTx) {
  const today = isoDayOf(t.now);
  // paging phase 1b: only the policies with an emergency exception still pending are read (every one, never the oldest 5,000 of a list)
  await t.scan<Policy>("policy", { pendingException: true }, async (batch) => { for (const rec of batch) {
    const p = rec.data; const due = (p.exceptions ?? []).filter((x) => x.status === "Pending" && x.dueBy < today); if (!due.length) continue;
    for (const x of due) {
      const a = await t.approval(x.approvalId, EMG);
      if (a?.status === "Pending") { await t.setApproval(a.id, "Expired"); await t.audit("approval.policy.emergency.expired", `${a.title} (${a.id})`, "Approval", true, { record: { kind: "policy", id: p.id } }); }
      x.status = "Expired"; x.decidedAt = today;
      const what = unwind(p, x, today, "lapsed");
      p.changeLog.push({ at: today, ver: x.ver, by: "Deadline passed", action: `Emergency exception ${x.id} expired`, reason: what });
      await t.audit("policy.exception.expired", `${p.id} v${x.ver} ${x.id}: ${what}`, "Policy", true);
      await tellAboutRecord(t, [x.byId, p.ownerId], "policies", `/ws/policies/${p.id}`, emergencyLapsedText(p, what), true);
    }
    syncTop(p); await t.update("policy", rec.id, p, rec.version);
  } });
}
/** What a reader (not an admin or owner) receives: the text of published and superseded versions only, never a draft's text, change note or
 *  approval reason on the version itself. GAP-019 (owner decision: documented, not filtered): the policy's change log (approval, return and
 *  emergency reasons, draft change notes, by name) and its emergency exceptions stay visible to readers, as the record of how the policy
 *  came to be; member ids are removed for an External Auditor as for any record shared with them. */
function forReader(p: Policy) {
  return { ...p, versions: p.versions.map((v) => (v.status === "Published" || v.status === "Superseded" ? v : { ...v, body: "", note: "", approvalReason: undefined })), lastRemindedAt: undefined };
}

export function policyRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const save = async (t: WsTx, r: Rec<Policy>) => { syncTop(r.data); await t.update("policy", r.id, r.data, r.version); };
  /** For an auditor, a policy outside their scope (not shared with a live engagement of theirs) does not exist: answered before any other check. */
  const hide = async (d: Deps, c: { actor: Actor }, id: string) => { if (c.actor.role === "auditor") await tx(d, c, (t) => scopeGuard(t, "policies", id, "Policy")); };

  const data = wsRoute(h, "policies", async (d, _r, c) => { const rows = await d.dir.members(c.actor.tenantId, c.actor.id, "Active"); const members = rows.map(asMember); return ok(await tx(d, c, async (t) => { // members: before the unit of work (connGuard.ts)
    await lapseEmergencies(t); await lapseReviews(t); await sweepApprovals(t, EMG); await sweepDelegations(t);
    const names = namesOf(members);
    const manager = ["admin", "owner"].includes(c.actor.role); const who = { approve: policyDeciders(rows, c.actor), emergency: policyDeciders(rows, c.actor, EMG[0]) };
    const ackers = new Set(members.filter((m) => acknowledgesPolicies(m.role)).map((m) => m.id)); // GAP-018: only the people who acknowledge
    const scope = await auditorScope(t); // an auditor: only what is shared with them
    const recs = (await t.list<Policy>("policy")).filter((x) => !scope || scope.policies.has(x.id));
    // WS6: acknowledgements by targeted reads (the person's own; each live version's), never a list of every acknowledgement
    const myAcks = await acksOfUser(t, c.actor.id); const mine: Record<string, { at: string; ver: string }> = {};
    // WS6: the remarks and concerns on the policies the person owns (visible to the owner only)
    const owned = recs.filter((x) => x.data.ownerId === c.actor.id).map((x) => x.id); const fb = owned.length ? await feedbackOfPolicies(t, owned) : [];
    const policies: unknown[] = [];
    for (const x of recs) {
      const l = live(x.data); const h = l ? await contentHash(l) : "";
      const done = l ? [...(await ackersOf(t, x.id, l.ver, h))].filter((u) => ackers.has(u)).length : 0;
      const a = l ? myAcks.find((y) => y.policyId === x.id && ackCounts(y, l.ver, h)) : undefined; if (a) mine[x.id] = { at: a.at, ver: a.ver };
      // the status in the spec boards' words, whatever the record was stored with ("Active" before is Approved; lib/policyStatus.ts)
      const p = { ...(manager ? x.data : forReader(x.data)), status: policyBaseStatus(x.data), acceptance: { required: l ? ackers.size : 0, done }, ...(manager ? emergencyFacts(x.data, c.actor, t.now, who, names) : {}),
        ...(x.data.ownerId === c.actor.id ? { feedback: fb.filter((f) => f.policyId === x.id).map((f) => feedbackView(f, x.data.ownerId, c.actor.id)) } : {}) };
      // an external auditor: mapped controls name only those shared with them, and no member ids
      policies.push(scope ? withoutMemberIds({ ...p, mappedControls: p.mappedControls.filter((id) => scope.controls.has(id)) }) : p);
    }
    return { policies, acks: mine, approvals: manager ? await approvalsView(t, [...EMG, ...APPROVE], names) : [], delegations: await delegationsOf(t, c.actor.id) };
  })); });

  const create = wsRoute(h, "policies", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "creating a policy", "admin", "owner"));
    const name = txt(r.body.name, 160); if (!name) invalid("Policy name is required."); { const bad = recordTitleBlock("Policy name", name); if (bad) invalid(bad); }
    const me = c.actor;
    return tx(d, c, async (t) => {
      const id = "P-" + String(await t.next("policy", 0)).padStart(3, "0"); const day = isoUtc(t.now);
      const v: Version = { ver: "0.1", name, status: "Draft", body: txt(r.body.body, 8000), note: "Policy created", cycle: cycleOf(r.body.cycle, 12), author: me.name, authorId: me.id, editors: [me.name], editorIds: [me.id], lastEditor: me.name, lastEditorId: me.id, createdAt: day };
      const p: Policy = { id, name, status: "Draft", ver: "0.1 draft", owner: me.name, ownerId: me.id, creator: me.name, creatorId: me.id, review: "Not started", body: "", versions: [v], changeLog: [], exceptions: [], mappedControls: [] };
      log(t, p, "0.1", "Policy created", "Creator is recorded as the policy owner");
      await t.insert("policy", id, p); await t.audit("policy.created", `${id} v0.1 by ${me.name}`, "Policy");
      return ok({ id });
    });
  });
  const edit = wsRoute(h, "policies", async (d, r, c) => { await hide(d, c, str(r.path[2], 20)); await assertNotFrozen(d, c.actor, "policy", str(r.path[2], 20), "edit"); return tx(d, c, async (t) => { // GAP-025
    await lapseEmergencies(t); await lapseReviews(t); // a review that ran out is a draft again: its owner edits it
    const rec = await policy(t, str(r.path[2], 20)); const p = rec.data; const me = c.actor; let w = work(p); const fresh = !w;
    refuse(policyEditBlock(me.role, p.ownerId === me.id, p.owner, w?.status ?? null));
    const name = txt(r.body.name, 160); if (!name) invalid("Policy name is required.");
    const note = fresh ? txt(r.body.note, 500) : txt(r.body.note, 300) || "Draft edited";
    if (fresh) { const bad = textBlock(note, 10, "A change reason"); if (bad) invalid(bad); }
    if (!w) {
      const l = live(p); if (!l) invalid("There is nothing to edit.");
      w = { ver: nextMinor(p.versions.map((v) => v.ver)), name: l!.name, status: "Draft", body: l!.body, note, cycle: l!.cycle, author: me.name, authorId: me.id, editors: [me.name], editorIds: [me.id], lastEditor: me.name, lastEditorId: me.id, createdAt: isoUtc(t.now) };
      p.versions.push(w);
    }
    { const bad = recordTitleBlock("Policy name", name, w.name); if (bad) invalid(bad); } // a longer name already on the policy stays until it is changed
    w.name = name; w.body = txt(r.body.body, 8000); w.cycle = cycleOf(r.body.cycle, w.cycle); w.note = note;
    w.lastEditor = me.name; w.lastEditorId = me.id; if (!w.editorIds.includes(me.id)) { w.editorIds.push(me.id); w.editors.push(me.name); }
    syncTop(p); log(t, p, w.ver, fresh ? "New draft version" : "Draft edited", note);
    await save(t, rec); await t.audit(fresh ? "policy.draft.created" : "policy.draft.saved", `${p.id} v${w.ver}`, "Policy");
    return ok({ ver: w.ver, fresh });
  }); });

  const action = wsRoute(h, "policies", async (d, r, c) => {
    const id = str(r.path[2], 20); const what = r.path[3]; const me = c.actor;
    await hide(d, c, id);
    // an external auditor reviews policies; acknowledging them is for the company's own people
    if (what === "acknowledge" && !acknowledgesPolicies(me.role)) refuse(me.role === "auditor" ? "Auditors do not acknowledge policies: acknowledgement is for the company's own members." : "Your role does not acknowledge policies.");
    // GAP-025: a frozen policy does not change; people still acknowledge the published version and are reminded to. WS6: opening a version for
    // a decision and saving private draft remarks change nothing on the policy either
    if (!["acknowledge", "remind", "review", "defer"].includes(what)) await assertNotFrozen(d, me, "policy", id, `policy ${what}`);
    // people chosen in a dialog are resolved before the unit of work
    const named = what === "submit" || what === "approver" || what === "approver-change" ? await adminOrOwner(d, me, { id: r.body.approverId, name: r.body.approver }, "Choose an approver with the admin or owner role.")
      : what === "owner" ? await adminOrOwner(d, me, { id: r.body.successorId, name: r.body.successor }, "Choose a successor with the admin or owner role.") : null;
    // BP-003: the approver named must be able to decide the request (the rule its decision applies)
    const eligible = what === "submit" || what === "approver" ? await approversFor(d, me, "policies", { kind: POLICY_APPROVE_KIND, approverRoles: ["admin", "owner"] }) : [];
    // owner decision 2026-12-30: who approves policies, for the next version while an emergency change is undecided (and who could decide an emergency change)
    const rows = ["submit", "approver", "approver-change", "approve", "review", "emergency"].includes(what) ? await d.dir.members(me.tenantId, me.id, "Active") : [];
    const deciders = policyDeciders(rows, me);
    const everyone = what === "remind" || what === "approver-change" ? await membersOf(d, me) : []; // and the people a reminder or notice goes to (connGuard.ts)
    return tx(d, c, async (t) => {
      await lapseEmergencies(t); const lapsed = await lapseReviews(t);
      const rec = await policy(t, id); const p = rec.data; const w = work(p);
      // owner decision 2026-12-06 (item 7): the review's request ran out just now; it is back in draft (kept: answered without an exception)
      if (lapsed.has(p.id) && ["approver", "review", "defer", "return", "reject", "approve"].includes(what)) return { status: 409, body: { error: policyReviewExpired(lapsed.get(p.id)) } };
      if (what === "submit" || what === "approver") {
        if (what === "submit") refuse(policySubmitBlock(me.role, p.ownerId === me.id, p.owner, w?.status ?? null));
        else { if (!w || w.status !== "In review") invalid("Only a version in review has an approver."); refuse(roleBlock(me.role, "naming an approver", "admin", "owner"), p.ownerId === me.id ? null : `Only the policy owner (${p.owner}) can name the approver.`); }
        { const no = policyTextBlock(w, what === "submit" ? NO_TEXT_SUBMIT : NO_TEXT_APPROVER); if (no) invalid(no); }
        const bad = policyApproverBlock(editorIds(w!).has(named!.id), named!.id === p.ownerId || named!.id === me.id); if (bad) refuse(bad);
        refuse(policyPublisherBlock(named!.id === w!.emergencyPublisher?.byId));
        const next = nextRule(p, what === "submit" ? { ...w!, submittedById: me.id } : w, deciders); refuse(nextBlock(next, named!.id));
        if (!eligible.some((m) => m.id === named!.id)) invalid(POLICY_APPROVER_NOT_ELIGIBLE);
        const only = soleName(next, named!); const sole = only ? `; ${nextApprovalLog(only, next!.change)}` : "";
        const was = w!.approver;
        w!.approver = named!.name; w!.approverId = named!.id; w!.approverRole = named!.role === "admin" ? "Company Admin" : "Process Owner";
        if (what === "submit") { w!.status = "In review"; w!.submittedAt = isoUtc(t.now); w!.submittedById = me.id; log(t, p, w!.ver, "Submitted for review", "Approver: " + named!.name + sole); }
        else log(t, p, w!.ver, "Approver named", named!.name + sole);
        // owner decision 2026-12-06 (item 7): one open approval request per version, addressed to the named approver; renaming them moves it
        // (the earlier request is closed with the reason; a version in review without a request gets its first one here)
        await closeReview(t, p, w!, "Withdrawn", `Superseded: the approver is now ${named!.name}${was && was !== named!.name ? ` (was ${was})` : ""}`);
        await openReview(t, p, w!);
        await save(t, rec);
        await t.audit(what === "submit" ? "policy.submitted" : "policy.approver.named", `${p.id} v${w!.ver} → ${what === "submit" ? "approver " : ""}${named!.name}${sole}`, "Policy");
        await tellAboutRecord(t, [named!.id], "policies", `/ws/policies/${p.id}`, `${me.name} asked you to approve policy ${p.id} ${w!.name} v${w!.ver}.`);
        return ok({ ver: w!.ver });
      }
      /* GAP-020: an Approved version waits for its named approver to publish it. If that person left, lost the admin or owner role or cannot
         act, a Company Admin names another approver for the publication, with a reason: never themselves, an author or last editor, the owner
         or the submitter. The approval stays as it was given (who approved it, when, and the content it approved); only who publishes changes. */
      if (what === "approver-change") {
        if (!w || w.status !== "Approved") invalid("Only an approved version waiting to be published has its approver changed here. While a version is in review, its owner names the approver.");
        refuse(roleBlock(me.role, "changing the approver of an approved version", "admin"));
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 10); if (bad) invalid(bad);
        if (named!.id === me.id) refuse("Segregation of duties: you cannot name yourself as the approver.");
        if (named!.id === w!.approverId) invalid(`${named!.name} is already the approver.`);
        const sod = policyApproverBlock(editorIds(w!).has(named!.id), named!.id === p.ownerId || named!.id === w!.submittedById); if (sod) refuse(sod);
        refuse(policyPublisherBlock(named!.id === w!.emergencyPublisher?.byId));
        const next = nextRule(p, w, deciders); refuse(nextBlock(next, named!.id)); const only = soleName(next, named!); const sole = only ? `; ${nextApprovalLog(only, next!.change)}` : "";
        const was = w!.approver || "nobody"; const wasId = w!.approverId;
        w!.approver = named!.name; w!.approverId = named!.id; w!.approverRole = named!.role === "admin" ? "Company Admin" : "Process Owner";
        log(t, p, w!.ver, "Approver changed", `${was} → ${named!.name}: ${reason}${sole}`);
        await save(t, rec);
        await t.audit("policy.approver.changed", `${p.id} v${w!.ver}, approved by ${w!.approvedBy ?? "an earlier approver"}: ${was} → ${named!.name}; reason: ${reason}${sole}`, "Policy");
        await t.notify(named!.id, `${me.name} named you the approver of policy ${p.id} ${w!.name} v${w!.ver}, approved and waiting to be published.`, `/ws/policies/${p.id}`);
        if (wasId && wasId !== me.id && everyone.some((m) => m.id === wasId)) await t.notify(wasId, `${me.name} named ${named!.name} the approver of policy ${p.id} v${w!.ver} in your place: ${reason}`, `/ws/policies/${p.id}`);
        return ok({ ver: w!.ver, approver: named!.name });
      }
      /* WS6: an admin or owner opens the working version (in review, or approved and waiting to be published) for a decision: the server
         records that it served this exact version (label and content hash) to them, and sends the version before it for the changes, their
         private draft remarks and whether they decide as the named approver. Opening it decides nothing. */
      if (what === "review") {
        refuse(roleBlock(me.role, "opening a policy version for a decision", "admin", "owner"));
        if (!w || (w.status !== "In review" && w.status !== "Approved")) invalid("Only a version in review, or approved and waiting to be published, is opened for a decision.");
        const hash = await contentHash(w!); const at = await recordView(t, p.id, w!, hash);
        const as0 = await viaDelegate(t, me, p, w); const as = { ...as0, ok: as0.ok && !queueBlock(t, me, w, await reviewOf(t, w)) }; // and the queue's checks on its request
        const prev = previousOf(p, w!); const dr = await t.get<DecisionDraft>(DRAFT_KIND, draftId(p.id, w!.ver, me.id));
        const next = w!.status === "In review" && as.ok ? nextRule(p, w, deciders) : null; const why = nextBlock(next, w!.approverId, me.id); const only = soleName(next, me, { id: w!.approverId, name: w!.approver });
        const out: PolicyReading = { mode: "review", id: p.id, name: w!.name, ver: w!.ver, hash, body: w!.body, owner: p.owner, status: w!.status, approver: w!.approver, submittedAt: w!.submittedAt,
          approvedBy: w!.approvedBy, approvedOnBehalfOf: w!.approvedOnBehalfOf, approvedAt: w!.approvedAt, effective: w!.effective,
          previous: prev ? { ver: prev.ver, name: prev.name, body: prev.body } : null, feedback: [],
          draft: dr ? { remarks: dr.data.remarks, at: dr.data.at, stale: dr.data.hash !== hash } : null, actsAsApprover: as.ok, onBehalfOf: as.onBehalfOf,
          ...(why ? { approveWhy: why } : only ? { nextNote: nextApprovalNote(only, next!.change) } : {}),
          bindingBroken: !!w!.approvedHash && w!.approvedHash !== hash, viewedAt: at };
        return ok(out);
      }
      /* WS6: Save and decide later. The named approver (or their live delegate) keeps the version in their queue and saves draft remarks only
         they can read, bound to the content hash they read. */
      if (what === "defer") {
        if (!w || (w.status !== "In review" && w.status !== "Approved")) invalid("Only a version waiting for a decision can be saved to decide later.");
        const as = await viaDelegate(t, me, p, w);
        refuse(roleBlock(me.role, "deciding on a policy", "admin", "owner"), as.ok ? null : `Only the named approver (${w!.approver}) can do this.`,
          editorIds(w!).has(me.id) ? "Segregation of duties: the author or a last editor cannot decide on their own policy." : null, ownerBlock(p, w, me, "approve"),
          queueBlock(t, me, w, await reviewOf(t, w))); // the version stays in their queue while its request is open
        const remarks = txt(r.body.remarks, NOTE_MAX);
        const hash = await assertRead(t, p.id, w!, r.body.hash);
        const key = draftId(p.id, w!.ver, me.id); const prev = await t.get<DecisionDraft>(DRAFT_KIND, key);
        const x: DecisionDraft = { policyId: p.id, ver: w!.ver, hash, userId: me.id, remarks, at: isoUtc(t.now) };
        if (prev) await t.update(DRAFT_KIND, key, x, prev.version); else await t.insert(DRAFT_KIND, key, x);
        // the remarks are private: the entry says that a draft was saved, never what it says
        await t.audit("policy.decision.deferred", `${p.id} v${w!.ver} by ${me.name}${as.onBehalfOf ? ` on behalf of ${as.onBehalfOf} (delegation)` : ""}: saved to decide later`, "Policy", false,
          { record: { kind: "policy", id: p.id }, onBehalfOf: as.onBehalfOfId ?? null, changes: { deferredHash: { from: prev?.data.hash ?? null, to: hash } } });
        return ok({ at: x.at });
      }
      if (what === "return") {
        if (!w || w.status !== "In review") invalid("Only a version in review can be returned to draft.");
        const as = await viaDelegate(t, me, p, w);
        if (!as.ok) refuse(roleBlock(me.role, "returning a policy to draft", "admin", "owner"), p.ownerId === me.id ? null : "Only the named approver or the policy owner can return it to draft.");
        else if (excludedIds(w!).has(me.id)) refuse("Segregation of duties: the author or a last editor cannot act as approver.");
        const a = as.ok ? await reviewOf(t, w) : null; if (as.ok) refuse(queueBlock(t, me, w, a, true)); // requesting changes is a decision on the request
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, CHANGES_MIN); if (bad) invalid(bad);
        // WS6: requesting changes is the approver's decision on what they read; the owner withdrawing their own version reads nothing
        const hash = as.ok ? await assertRead(t, p.id, w!, r.body.hash) : null;
        backToDraft(w!);
        // owner decision 2026-12-06 (item 7): the request is closed with the outcome (changes requested: Rejected; the owner's withdrawal: Withdrawn)
        if (as.ok) await decideReview(t, p, w!, a, "Rejected", `Changes requested: ${reason}`, as.onBehalfOfId);
        else await closeReview(t, p, w!, "Withdrawn", `Withdrawn from review by the policy owner: ${reason}`);
        log(t, p, w!.ver, as.ok ? "Changes requested" : "Withdrawn from review", as.ok && as.onBehalfOf ? `${reason} (on behalf of ${as.onBehalfOf}, by delegation)` : reason);
        await save(t, rec); await t.audit("policy.returned", `${p.id} v${w!.ver}: ${reason}`, "Policy", false, { onBehalfOf: as.onBehalfOfId ?? null, ...(hash ? { changes: { decidedHash: { from: null, to: hash } } } : {}) });
        if (as.ok) { await dropDraft(t, p.id, w!.ver); await t.notify(p.ownerId, `${me.name} asked for changes to policy ${p.id} v${w!.ver}: ${reason}`, `/ws/policies/${p.id}`); }
        return ok(true);
      }
      /* WS6: Reject. The same people as approve (the named approver or their live delegate; never an editor or the owner), a reason of at
         least REJECT_MIN characters, on the version they read. The version goes back to draft for its owner; staff never reject. */
      if (what === "reject") {
        const as = await viaDelegate(t, me, p, w);
        const a = await reviewOf(t, w);
        refuse(policyRejectBlock({ role: me.role, workStatus: w?.status ?? null, approver: w?.approver ?? null, isEditor: !!w && editorIds(w).has(me.id), actsAsApprover: as.ok, published: !!live(p) }), ownerBlock(p, w, me, "reject"),
          queueBlock(t, me, w, a));
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, REJECT_MIN, "A rejection reason"); if (bad) invalid(bad);
        const hash = await assertRead(t, p.id, w!, r.body.hash);
        backToDraft(w!); await decideReview(t, p, w!, a, "Rejected", reason, as.onBehalfOfId);
        log(t, p, w!.ver, "Rejected", as.onBehalfOf ? `${reason} (on behalf of ${as.onBehalfOf}, by delegation)` : reason);
        await save(t, rec); await dropDraft(t, p.id, w!.ver);
        await t.audit("policy.rejected", `${p.id} v${w!.ver} by ${me.name}${as.onBehalfOf ? ` on behalf of ${as.onBehalfOf} (delegation)` : ""}: ${reason}`, "Policy", false, { onBehalfOf: as.onBehalfOfId ?? null, changes: { decidedHash: { from: null, to: hash } } });
        await t.notify(p.ownerId, `${me.name} rejected policy ${p.id} v${w!.ver}: ${reason}`, `/ws/policies/${p.id}`);
        return ok(true);
      }
      if (what === "approve") {
        const as = await viaDelegate(t, me, p, w); const a = await reviewOf(t, w); const next = nextRule(p, w, deciders); // checked again at the decision
        refuse(policyApproveBlock({ role: me.role, workStatus: w?.status ?? null, approver: w?.approver ?? null, isEditor: !!w && editorIds(w).has(me.id), actsAsApprover: as.ok }), ownerBlock(p, w, me, "approve"),
          nextBlock(next, w?.approverId, me.id), queueBlock(t, me, w, a)); // owner decision 2026-12-06 (item 7): and the queue's checks on its request
        const only = soleName(next, me, { id: w!.approverId, name: w!.approver }); const sole = only ? `; ${nextApprovalLog(only, next!.change)}` : "";
        { const no = policyTextBlock(w, NO_TEXT_APPROVE); if (no) invalid(no); }
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 10, "An approval reason"); if (bad) invalid(bad);
        const eff = str(r.body.effective, 10) || isoDayOf(t.now); const effBad = policyEffectiveBlock(eff, t.now, t.actor.tz); if (effBad) invalid(effBad);
        const hash = await assertRead(t, p.id, w!, r.body.hash); // WS6: only the version served to the approver, bound to its content
        await decideReview(t, p, w!, a, "Approved", reason, as.onBehalfOfId); // the request's vote and approval; the version keeps the outcome
        const read = w!.ver; if (w!.ver.startsWith("0.")) w!.ver = "1.0";
        if (w!.ver !== read) await carryView(t, p.id, read, w!.ver, hash); // the same content they read, under its new number
        Object.assign(w!, { status: "Approved", approvedBy: me.name, approvedById: me.id, approvedOnBehalfOf: as.onBehalfOf ?? undefined, approvedAt: isoUtc(t.now), approvalReason: reason, effective: eff, approvedHash: hash });
        log(t, p, w!.ver, "Approved (immutable)", (as.onBehalfOf ? `${reason} (on behalf of ${as.onBehalfOf}, by delegation)` : reason) + sole);
        await save(t, rec); await dropDraft(t, p.id, read);
        await t.audit("policy.approved", `${p.id} v${w!.ver} by ${me.name}${as.onBehalfOf ? ` on behalf of ${as.onBehalfOf} (delegation)` : ""}, effective ${eff}${sole}`, "Policy", false, { onBehalfOf: as.onBehalfOfId ?? null, changes: { approvedHash: { from: null, to: hash } } });
        await tellAboutRecord(t, [a?.requestedBy, p.ownerId], "policies", `/ws/policies/${p.id}`, policyApprovedText(me.name, p.id, w!));
        return ok({ ver: w!.ver });
      }
      if (what === "publish") {
        const as = await viaDelegate(t, me, p, w); const today = isoDayOf(t.now);
        refuse(policyPublishBlock({ role: me.role, workStatus: w?.status ?? null, approver: w?.approver ?? null, isEditor: !!w && editorIds(w).has(me.id), actsAsApprover: as.ok, effective: w?.effective, today }), ownerBlock(p, w, me, "publish"));
        // a version approved without written text: the approval does not count, and its owner writes the text (committed, as below)
        if (policyTextBlock(w, NO_TEXT_PUBLISH)) {
          w!.status = "Draft"; for (const k of APPROVAL_FIELDS) delete w![k];
          log(t, p, w!.ver, "Approval withdrawn, returned to draft", "The version has no written text");
          await save(t, rec);
          await t.audit("policy.approval.invalidated", `${p.id} v${w!.ver}: no written text; back in draft`, "Policy", false, { onBehalfOf: as.onBehalfOfId ?? null });
          await t.notify(p.ownerId, `Policy ${p.id} ${w!.name.slice(0, 80)} v${w!.ver} has no written text, so it was not published. Write the text and submit it again.`, `/ws/policies/${p.id}`);
          return { status: 409, body: { error: NO_TEXT_PUBLISH } };
        }
        // WS6: the approval is bound to the content it approved. If the content changed since, the approval no longer counts: the version goes
        // back to review (committed), the approver is told, and the publication is refused (409). An approval from before WS6 names no hash.
        const hash = await contentHash(w!);
        if (w!.approvedHash && w!.approvedHash !== hash) {
          const was = w!.approvedHash; w!.status = "In review";
          // the request it was approved through stays as decided; back in review, the version is decided on its record (no request: the
          // queue's requester would be the approver themselves, who could then never decide it; its owner may rename the approver to open one)
          for (const k of ["approvedBy", "approvedById", "approvedOnBehalfOf", "approvedAt", "approvalReason", "effective", "approvedHash", "requestId"] as const) delete w![k];
          log(t, p, w!.ver, "Approval invalidated", "The text changed after it was approved; it needs a new approval");
          await save(t, rec);
          await t.audit("policy.approval.invalidated", `${p.id} v${w!.ver}: the content changed after approval; back in review`, "Policy", false, { onBehalfOf: as.onBehalfOfId ?? null, changes: { approvedHash: { from: was, to: null }, contentHash: { from: was, to: hash } } });
          if (w!.approverId) await t.notify(w!.approverId, `Policy ${p.id} v${w!.ver} changed after it was approved. Read it again and decide.`, `/ws/policies/${p.id}`);
          return { status: 409, body: { error: BINDING_BROKEN } };
        }
        await assertRead(t, p.id, w!, r.body.hash); // WS6: only the version served to the person publishing it
        const prev = live(p); if (prev) { prev.status = "Superseded"; prev.supersededAt = today; }
        Object.assign(w!, { status: "Published", publishedBy: me.name, publishedById: me.id, publishedAt: isoUtc(t.now), publishedHash: hash });
        noteNormalApproval(p.exceptions, w!.ver); // approved by its named approver and published: the policy may have an emergency change again
        p.body = w!.body; p.review = DAY_FMT(addMonthsIso(w!.effective || today, w!.cycle));
        log(t, p, w!.ver, "Published", "Effective " + (w!.effective || today) + (prev ? "; v" + prev.ver + " superseded (kept in history)" : ""));
        await save(t, rec); await dropDraft(t, p.id, w!.ver);
        await t.audit("policy.published", `${p.id} v${w!.ver} by ${me.name}${as.onBehalfOf ? ` on behalf of ${as.onBehalfOf} (delegation)` : ""}` + (prev ? `, supersedes v${prev.ver}` : ""), "Policy", false, { onBehalfOf: as.onBehalfOfId ?? null, changes: { publishedHash: { from: null, to: hash } } });
        await tellAboutRecord(t, [w!.submittedById, p.ownerId], "policies", `/ws/policies/${p.id}`, policyPublishedText(me.name, p.id, w!));
        return ok({ ver: w!.ver });
      }
      if (what === "emergency") {
        refuse(policyEmergencyBlock(me.role, w?.status ?? null, emergencyWaitingBlock(p.exceptions)), emergencyRepeatBlock(p.versions, p.exceptions));
        { const no = policyTextBlock(w, NO_TEXT_EMERGENCY); if (no) invalid(no); }
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 20, "An emergency justification"); if (bad) invalid(bad);
        const today = isoDayOf(t.now); const due = addBusinessDaysIso(t.now, POLICY_EMERGENCY_DAYS);
        if (w!.ver.startsWith("0.")) w!.ver = "1.0"; // the exception records the version that is published
        // the request expires at the deadline (the end of the due day, UTC): a change not approved by then is taken out of force (lapseEmergencies)
        const ap = await t.request({ kind: "policy.emergency", title: `Retrospective approval: ${p.name} v${w!.ver}`, subject: p.id, payload: { policyId: p.id, ver: w!.ver }, needs: 1,
          approverRoles: ["admin", "owner"], forbid: [...new Set([me.id, ...excludedIds(w!)])].filter((x) => x !== t.actor.id), ttlMs: endOfLocalDay(due) - t.now });
        // owner decision 2026-12-30: accepted although nobody could decide it now; the person is told, and the audit log says so
        const none = !policyDeciders(rows, me, EMG[0]).some((x) => x !== me.id && !excludedIds(w!).has(x));
        const prev = live(p); if (prev) { prev.status = "Superseded"; prev.supersededAt = today; }
        const exId = "PX-" + (p.exceptions.length + 1);
        await closeReview(t, p, w!, "Withdrawn", `Superseded: published as emergency change ${exId}`); // an in-review version's request (owner decision 2026-12-06)
        p.exceptions.push({ id: exId, ver: w!.ver, by: me.name, byId: me.id, at: isoUtc(t.now), reason, dueBy: due, approvalId: ap.id, status: "Pending" });
        Object.assign(w!, { status: "Published", emergency: true, exceptionId: exId, effective: today, publishedBy: me.name, publishedById: me.id, publishedAt: isoUtc(t.now), publishedHash: await contentHash(w!) });
        delete w!.approver; delete w!.approverId;
        p.body = w!.body; p.review = DAY_FMT(addMonthsIso(today, w!.cycle));
        log(t, p, w!.ver, "EMERGENCY publish (exception " + exId + ")", reason);
        await save(t, rec); await t.audit("policy.emergency.published", `${p.id} v${w!.ver} by ${me.name}; exception ${exId} (${ap.id}) due ${due}${none ? emergencyNobodyLog(due) : ""}`, "Policy");
        return ok({ exId, dueBy: due, ...(none ? { warning: emergencyNobodyText({ dueBy: due, regulated: me.tier === "regulated", change: `${exId} (v${w!.ver})` }) } : {}) });
      }
      /* An emergency change in force without an approval (rejected, or not approved in time). Any Company Admin puts the last approved
         version back in force: its text was already approved by a second person. Or they start a normal approval of the text in
         force: a draft with that text, its authors, its editors and the person who published it, so that none of them can approve it, which the
         policy's owner submits to a named approver as any other draft. Both with a reason; until then the version in force stays. */
      if (what === "restore" || what === "start-approval") {
        refuse(policyUnapprovedBlock(me.role));
        const s = unapprovedInForce(p.versions, p.exceptions); const no = what === "restore" ? restoreBlock(s) : normalApprovalBlock(s); if (no) invalid(no);
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 10); if (bad) invalid(bad);
        const today = isoDayOf(t.now); const v = s!.version; const x = `v${v.ver}${v.exceptionId ? ` (${v.exceptionId})` : ""}`; const state = unapprovedText(s!);
        if (what === "restore") {
          const l = restoreApproved(s!, today); inForce(p, l, today);
          log(t, p, l.ver, "Last approved version put back in force", `In place of emergency change ${x}: ${reason}`);
          await save(t, rec);
          await t.audit("policy.approved.restored", `${p.id} v${l.ver} by ${me.name}, in place of emergency change ${x}. ${state}; reason: ${reason}`, "Policy");
          if (p.ownerId !== me.id) await t.notify(p.ownerId, `${me.name} put v${l.ver} of policy ${p.id} ${l.name.slice(0, 80)} back in force, in place of emergency change v${v.ver}: ${reason}`, `/ws/policies/${p.id}`);
          return ok({ ver: l.ver });
        }
        const at = isoUtc(t.now);
        const n: Version = { ver: nextMinor(p.versions.map((y) => y.ver)), name: v.name, status: "Draft", body: v.body, note: reason, cycle: v.cycle, author: v.author, authorId: v.authorId,
          editors: [...v.editors], editorIds: [...v.editorIds], lastEditor: v.lastEditor, lastEditorId: v.lastEditorId, createdAt: at,
          emergencyPublisher: { by: v.publishedBy ?? "", byId: v.publishedById } };
        p.versions.push(n); v.normalApproval = { ver: n.ver, by: me.name, byId: me.id, at };
        log(t, p, n.ver, "Normal approval started", `Text of emergency change ${x}: ${reason}`);
        await save(t, rec);
        await t.audit("policy.approval.started", `${p.id} v${n.ver} by ${me.name}, with the text of emergency change ${x}. ${state}; reason: ${reason}`, "Policy");
        if (p.ownerId !== me.id) await t.notify(p.ownerId, `${me.name} started a normal approval of policy ${p.id} ${v.name.slice(0, 80)}. Submit draft v${n.ver} for review: v${v.ver} is in force without an approval.`, `/ws/policies/${p.id}`);
        return ok({ ver: n.ver });
      }
      if (what === "owner") {
        refuse(roleBlock(me.role, "reassigning ownership", "admin"));
        const reason = txt(r.body.reason, 500); const bad = textBlock(reason, 10); if (bad) invalid(bad);
        if (named!.id === p.ownerId) invalid("The successor is already the owner.");
        if (named!.id === me.id) refuse("Segregation of duties: an admin cannot reassign a policy to themselves.");
        if (w && w.status === "In review" && w.approverId === named!.id) invalid("The successor is the named approver of the pending version. Return it to draft first.");
        const prev = p.owner; const back = await policyOwnerChanged(t, p, named!, reason); // an approved version naming the successor returns to draft
        await save(t, rec); await t.audit("policy.owner.reassigned", `${p.id}: ${prev} → ${named!.name}: ${reason}${back ? `; v${w!.ver} returned to draft (${named!.name} was its approver)` : ""}`, "Policy");
        await tellAboutRecord(t, [named!.id], "policies", `/ws/policies/${p.id}`, `You are now the owner of policy ${p.id} ${p.name}.`);
        return ok(true);
      }
      if (what === "controls") {
        refuse(roleBlock(me.role, "mapping controls", "admin", "owner"));
        const ctrl = str(r.body.control, 40); const cr = await t.get<{ id: string; archived?: unknown }>("control", ctrl); if (!cr) invalid("Unknown control."); refuse(archivedControlBlock(cr!.data));
        if (p.mappedControls.includes(ctrl)) return ok(p);
        p.mappedControls.push(ctrl); await save(t, rec); await t.audit("policy.control.mapped", `${p.id} v${p.ver} → ${ctrl}`, "Policy");
        return ok(p);
      }
      if (what === "remind") {
        refuse(roleBlock(me.role, "sending reminders", "admin", "owner"));
        const l = live(p); if (!l) invalid("Only a published policy has acknowledgements to remind about.");
        if (p.lastRemindedAt && t.now - p.lastRemindedAt < 86400_000) invalid("A reminder was sent in the last 24 hours.");
        // paging phase 1b: this version's acknowledgements, every one (read by policy and version), never the oldest 5,000 of a list; WS6: of
        // this content (an acknowledgement names the content hash it was given for)
        const acked = await ackersOf(t, p.id, l!.ver, await contentHash(l!));
        const out = everyone.filter((m) => acknowledgesPolicies(m.role) && !acked.has(m.id)); // GAP-018: never people who cannot acknowledge
        for (const m of out) await t.notify(m.id, `Please read and acknowledge policy ${p.id} ${p.name} v${l!.ver}.`, recordPath(m.role, "policies", `/ws/policies/${p.id}`));
        p.lastRemindedAt = t.now; await save(t, rec);
        await t.audit("policy.acceptance.reminded", `${p.id} v${l!.ver}, ${out.length} outstanding`, "Policy");
        return ok(out.length);
      }
      if (what === "acknowledge") return ok(await acknowledge(t, p, r.body.ver, r.body.hash));
      return missing("Action");
    });
  });

  /* WS6: an admin or owner opens an emergency change for its retrospective decision: the server serves the emergency version (label and
     content hash), records that it did (the same served record as every other decision), and sends the version it replaced for the changes
     and whether the person may decide. Opening it decides nothing. */
  const exceptionReview = wsRoute(h, "policies", async (d, r, c) => {
    await hide(d, c, str(r.path[2], 20));
    const me = c.actor;
    refuse(leadsProgramme(me.duties ?? [], me.tier ?? "standard") ? null : roleBlock(me.role, "opening an emergency change for a decision", "admin", "owner"));
    return tx(d, c, async (t) => {
      await lapseEmergencies(t); // past the deadline there is nothing left to decide
      const p = (await policy(t, str(r.path[2], 20))).data; const x = p.exceptions.find((e) => e.id === str(r.path[4], 20)) ?? missing("Exception");
      if (x.status !== "Pending") invalid(`The exception is already ${x.status.toLowerCase()}.`);
      const v = emergencyOf(p, x) ?? missing("Emergency version"); const a = (await t.approval(x.approvalId, EMG)) ?? missing("Request");
      const hash = await contentHash(v); const at = await recordView(t, p.id, v, hash); const prev = previousOf(p, v);
      const out: PolicyReading = { mode: "review", id: p.id, name: v.name, ver: v.ver, hash, body: v.body, owner: p.owner, status: v.status, publishedAt: v.publishedAt, effective: v.effective, emergency: true,
        previous: prev ? { ver: prev.ver, name: prev.name, body: prev.body } : null, feedback: [], draft: null, actsAsApprover: !exceptionBlock(t, me, x, v, a), onBehalfOf: null, bindingBroken: false,
        exception: { id: x.id, by: x.by, at: x.at, reason: x.reason, dueBy: x.dueBy }, viewedAt: at };
      return ok(out);
    });
  }, { decides: true });

  const exceptionDecide = wsRoute(h, "policies", async (d, r, c) => {
    await hide(d, c, str(r.path[2], 20));
    const decision = str(r.body.decision, 10); if (decision !== "approve" && decision !== "reject") invalid("Choose approve or reject.");
    const me = c.actor;
    if (decision === "approve") await assertNotFrozen(d, me, "policy", str(r.path[2], 20), "exception approval"); // GAP-025
    return tx(d, c, async (t) => {
      await lapseEmergencies(t); // past the deadline there is nothing left to decide
      const rec = await policy(t, str(r.path[2], 20)); const p = rec.data; const x = p.exceptions.find((e) => e.id === str(r.path[4], 20)) ?? missing("Exception");
      const v = emergencyOf(p, x);
      const a = (await t.approval(x.approvalId, EMG)) ?? missing("Request");
      refuse(exceptionBlock(t, me, x, v, a));
      if (!v) missing("Emergency version"); // deny by default: nothing to have read
      if (decision === "approve") { const no = policyTextBlock(v, NO_TEXT_EXCEPTION); if (no) invalid(no); }
      const reason = txt(r.body.reason, EXCEPTION_REASON_MAX); const bad = reasonBlock(reason); if (bad) invalid(bad);
      const hash = await assertRead(t, p.id, v!, r.body.hash); // WS6: only on the emergency version served to the person deciding, before anything is written
      if (decision === "approve") { await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason); }
      else await t.setApproval(a.id, "Rejected", reason);
      await t.audit(`approval.policy.emergency.${decision === "approve" ? "approved" : "rejected"}`, `${a.title} (${a.id}); reason: ${reason}`, "Approval", false, { record: { kind: "policy", id: p.id } });
      x.status = decision === "approve" ? "Approved" : "Rejected"; x.decidedBy = me.name; x.decidedAt = isoDayOf(t.now);
      log(t, p, x.ver, `Emergency exception ${x.id} ${x.status.toLowerCase()}`, reason);
      // a rejected emergency change does not stay the live policy: the last approved version is live again (or it returns to draft)
      const what = decision === "reject" ? unwind(p, x, isoDayOf(t.now), "rejected") : "";
      if (what) log(t, p, x.ver, "Emergency change taken out of force", what);
      await save(t, rec); await t.audit(`policy.exception.${decision === "approve" ? "approved" : "rejected"}`, `${p.id} v${x.ver} ${x.id} by ${me.name}${what ? `; ${what}` : ""}`, "Policy", false, { changes: { decidedHash: { from: null, to: hash } } });
      await tellAboutRecord(t, [x.byId, p.ownerId], "policies", `/ws/policies/${p.id}`, emergencyDecidedText(me.name, p, x, decision === "reject" ? reason : undefined)); // another emergency change waited for this decision
      return ok(x);
    });
  }, { decides: true });

  /* ---------- My Work's Policies tab and Your account › Out of office & delegation (WS1): published policies, my acknowledgements, my delegations (any role with "me") ---------- */
  const meData = wsRoute(h, "me", async (d, _r, c) => ok(await tx(d, c, async (t) => {
    await lapseEmergencies(t); await sweepDelegations(t);
    // WS6: the person's acknowledgements and their own remarks and concerns, read by person (targeted reads, every one)
    const me = c.actor; const acks = await acksOfUser(t, me.id); const fb = await feedbackOfUser(t, me.id);
    const all = (await t.list<Policy>("policy")).map((x) => x.data);
    const published: unknown[] = []; const mine: Record<string, { at: string; ver: string }> = {};
    for (const p of all) {
      const l = live(p); if (!l) continue; const h = await contentHash(l);
      // WS7: the stored instant (an older record keeps its day); the screen formats it
      const a = acks.find((x) => x.policyId === p.id && ackCounts(x, l.ver, h)); if (a) mine[p.id] = { at: a.at, ver: a.ver };
      const concern = fb.some((f) => f.type === "concern" && f.policyId === p.id && f.ver === l.ver && f.hash === h);
      published.push({ id: p.id, name: p.name, status: "Approved", ver: l.ver, owner: p.owner, body: l.body, approvedAt: l.approvedAt ?? l.publishedAt ?? "", ackStatus: ackStatusOf(!!a, concern) });
    }
    // WS9: the person's tasks (policies to approve, publish or acknowledge) come from GET ws/data/actionable, the one list every count reads
    return { published, acks: mine, feedback: fb.map((f) => feedbackView(f, null, me.id)), delegations: await delegationsOf(t, me.id) };
  })));
  const meAck = wsRoute(h, "me", async (d, r, c) => tx(d, c, async (t) => { await lapseEmergencies(t); return ok(await acknowledge(t, (await policy(t, str(r.body.policyId, 20))).data, r.body.ver, r.body.hash)); }));

  return {
    "GET ws/data/me": meData, "POST ws/me/acknowledgements": meAck,
    "GET ws/data/policies": data, "POST ws/policies": create, "PATCH ws/policies/:id": edit, "POST ws/policies/:id/:what": action,
    "POST ws/policies/:id/exceptions/:exId": exceptionDecide, "POST ws/policies/:id/exceptions/:exId/review": exceptionReview,
  };
}
export type { Ack };
