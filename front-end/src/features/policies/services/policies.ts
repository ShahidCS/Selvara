/* Policies API stubs. Contract: docs/security/SOD_MATRIX.md sections 3 and 5.
 * Lifecycle: Draft -> In review (NAMED approver) -> Approved (immutable, effective date) -> Published -> annual review. Status names follow the
 * spec boards (lib/policyStatus.ts): Draft, In review, Awaiting approval (the version's request is open in the approvals queue), Approved (in
 * force; stored "Active" before and read as Approved), Review due and Overdue (derived from the review date, never stored).
 * Owner decision 2026-12-06 (item 7), as on the server: submitting opens one `policy.approve` request in the approvals queue for the named
 * approver (lib/policyApprovals.ts); deciding runs the queue's checks too; renaming the approver, withdrawing, an emergency publication and
 * expiry keep the request and the version consistent; the version record keeps the outcome. Owner decision 2026-12-06 (evening): the request
 * expires after the company's policy approval window as it is when the request opens (services/policyWindow.ts; 24 hours by default).
 * Rules live here (deny by default, SodError) and are mirrored by the `whyCannot*` helpers the UI uses to disable buttons with the reason.
 * Mock mode mutates DATA; every transition writes wsLog with policy id + version. A real API must enforce all of this again,
 * own version numbers/timestamps, keep versions immutable and write an append-only trail (see docs/guides/checklist/policies.md). */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { getActor, SodError } from "@/lib/sod";
import { actsAs, onBehalfOf } from "@/lib/delegation";
import { approvals, requestApproval, getApproval, sweepExpired } from "@/lib/approvals";
import { approve as engineApprove, reject as engineReject } from "@/lib/approverReason";
import { decisionWhy } from "@/lib/decisionWhy";
import { approveReason, emergencyNotesOf, ownerReason, editorsOf, excludedFrom, isPublisher, nextReason, nextSole, queueReason, reviewRequestOf } from "@/lib/policyApprovals";
import { POLICY_APPROVE_KIND, cleanVer, nextMinor, policyApproveTitle, policyEmergencyBlock, policyPublisherBlock, policyReviewExpired, policyReviewExpiredText, policyUnapprovedBlock, requestWindowH } from "@/lib/rulesWs";
import { isPolicyInForce, policyBaseStatus, policyStatusOf, readPolicyStatus, type PolicyStatus } from "@/lib/policyStatus";
import { demoPolicyWindowH } from "@/services/policyWindow";
import { bumpData } from "@/lib/store";
import { tellDemo } from "@/lib/demoTell";
import { emergencyDecidedText, emergencyLapsedText, policyApprovedText, policyPublishedText } from "@/lib/requestPath";
import {
  addBusinessDays, addMonths, eligiblePeople, fmtDay, guard, iAm, isoDay, parseIso, personByName, reasonText, roleReason, samePerson, selfReason,
} from "@/lib/grcSod";
import { apiFetch, apiLive, viaApi } from "@/services/http";
import { assertReadDemo, carryDemoView, contentHashOf, serveDemo } from "@/services/policyReading";
import { BINDING_BROKEN, CHANGES_MIN, NOTE_MAX, REJECT_MIN, policyRejectBlock, type PolicyReading } from "@/lib/policyReading";
import { reasonBlock } from "@/lib/rules";
import { loadWorkspace, wsPatch, wsPost } from "@/services/ws";
import { assertNotFrozen, inAuditorScope } from "@/services/audits";
import {
  emergencyNobodyLog, emergencyRepeatBlock, emergencyVersionOf, nextApprovalLog, nextApprovalNote, emergencyWaitingBlock, normalApprovalBlock, noteNormalApproval, previousVersion, restoreApproved, restoreBlock, unapprovedInForce, unapprovedText, unwindEmergency, unwoundText, type UnapprovedInForce,
} from "@/lib/policyEmergency";
import { APPROVAL_FIELDS, NO_TEXT_APPROVE, NO_TEXT_APPROVER, NO_TEXT_EMERGENCY, NO_TEXT_EXCEPTION, NO_TEXT_PUBLISH, NO_TEXT_SUBMIT, policyTextBlock } from "@/lib/policyText";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Production: the same change on the server (under /api/ws), then the workspace reloads. */
const send = <T,>(method: string, path: string, body: unknown = {}) => (method === "PATCH" ? wsPatch<T>(`/ws${path}`, body) : wsPost<T>(`/ws${path}`, body));
const enc = encodeURIComponent;
/** Owner decision 2026-12-30: what the logs add when this person may only because nobody else could approve the version ("": it does not apply). */
const soleLog = (p: any, ...names: (string | undefined)[]) => { const s = nextSole(p, ...names); return s ? `; ${nextApprovalLog(s.name, s.change)}` : ""; };

export type VersionStatus = "Draft" | "In review" | "Approved" | "Published" | "Superseded";
export interface PolicyVersion {
  ver: string; name: string; status: VersionStatus; body: string; note: string; cycle: number;
  author: string; editors: string[]; lastEditor: string; createdAt: string;
  approver?: string; approverRole?: string; submittedAt?: string;
  approvedBy?: string; approvedOnBehalfOf?: string; approvedAt?: string; approvalReason?: string; effective?: string;
  publishedBy?: string; publishedAt?: string; supersededAt?: string;
  /** WS6: the content hash the approval was given on, and the one published */ approvedHash?: string; publishedHash?: string;
  emergency?: boolean; exceptionId?: string;
  /** An emergency version taken out of force: its retrospective approval was rejected, or not given in time. */
  withdrawn?: "rejected" | "lapsed";
  /** An emergency version in force without an approval: the draft a Company Admin started to approve its text normally. */
  normalApproval?: { ver: string; by: string; at: string };
  /** On that draft: who published its text as an emergency change (never its approver). */
  emergencyPublisher?: { by: string };
  /** Owner decision 2026-12-06 (item 7): the approvals-queue request of this version's review (open while it is in review; on an approved
   *  version, the request it was approved through). None: submitted before policy approvals used the queue. */
  requestId?: string;
}
export interface PolicyException {
  id: string; ver: string; by: string; at: string; reason: string; dueBy: string; approvalId: string; status: "Pending" | "Approved" | "Rejected" | "Expired"; decidedBy?: string; decidedAt?: string;
  /** The first version published through the normal approval after this emergency change. */ normallyApproved?: string;
}
export const REVIEW_CYCLES = [6, 12, 24];
export const EMERGENCY_DAYS = 5;
const WORKING: VersionStatus[] = ["Draft", "In review", "Approved"];

/** A policy by id; outside an external auditor's scope it does not exist for them. */
export const findPolicy = (id: string) => DATA.policies.find((p) => p.id === id && inAuditorScope("policies", p.id));
export const liveVersion = (p: any): PolicyVersion | undefined => (p.versions || []).find((v: PolicyVersion) => v.status === "Published");
export const workVersion = (p: any): PolicyVersion | undefined => (p.versions || []).find((v: PolicyVersion) => WORKING.includes(v.status));
const today = () => isoDay();

/** Keep the legacy top-level fields (status, ver, name) other modules read: they describe the LIVE version, else the working one. The status
 *  in the spec boards' words (lib/policyStatus.ts): Approved when in force, Awaiting approval while the working version's request is open. */
function syncTop(p: any) {
  const live = liveVersion(p), work = workVersion(p);
  if (live) { p.status = "Approved"; p.ver = live.ver; p.name = live.name; }
  else if (work) { p.status = policyBaseStatus(p); p.ver = work.status === "Draft" ? work.ver + " draft" : work.ver; p.name = work.name; }
}
const log = (p: any, ver: string, action: string, reason = "") => {
  p.changeLog.push({ at: today(), ver, by: getActor().name, action, reason });
};

/** source polInit, extended: migrates a prototype record into the versioned model (idempotent, no logging, safe to call from render). A
 *  record without versions that says Approved (or "Active", its name before) is in force: its baseline is the published version. */
export function polInit(p: any) {
  if (!p.versions) {
    const was = readPolicyStatus(p.status); p.status = was;
    const st: VersionStatus = was === "Approved" ? "Published" : was === "Draft" ? "Draft" : "In review";
    p.creator = p.creator || p.owner;
    p.versions = [{
      ver: cleanVer(p.ver), name: p.name, status: st, body: p.body || "", note: "Baseline imported from the previous register (approval evidence not recorded)", cycle: 12,
      author: p.owner, editors: [p.owner], lastEditor: p.owner, createdAt: today(), ...(st === "Published" ? { publishedBy: "Recorded before workflow tracking" } : {}),
    } as PolicyVersion];
  } else if (p.status === "Active") p.status = "Approved"; // a record from before the spec boards' names: read as Approved
  if (!p.changeLog) p.changeLog = [{ at: today(), ver: cleanVer(p.ver), by: p.owner, action: "Baseline imported", reason: "Policy register migrated to the versioned workflow" }];
  if (!p.exceptions) p.exceptions = [];
  if (!p.mappedControls) p.mappedControls = [];
  if (!p.acceptance) { const live = isPolicyInForce(p); p.acceptance = { required: live ? 42 : 0, done: live ? Math.round(42 * (0.7 + Math.random() * 0.25)) : 0 }; }
  return p;
}

/* ---------- derived state (lib/policyStatus.ts, shared with the server's exports) ---------- */
/** The displayed status: Draft, In review, Awaiting approval, Approved, Review due or Overdue (the last two derived, never stored). */
export const policyState = (p: any): PolicyStatus => policyStatusOf(p);
export function exceptionState(x: PolicyException): "Pending" | "Approved" | "Rejected" | "Expired" | "Overdue" {
  return x.status === "Pending" && x.dueBy < today() ? "Overdue" : x.status;
}
export const openExceptions = (p: any): PolicyException[] => (p.exceptions || []).filter((x: PolicyException) => x.status === "Pending");
export const eligibleApprovers = () => eligiblePeople("admin", "owner");

/** The policy's text and next review follow the version made live again (none: the policy has no version in force). */
function inForce(p: any, l: PolicyVersion | null) {
  p.body = l ? l.body : ""; p.review = l ? fmtDay(addMonths(parseIso(l.effective || l.publishedAt || today()), l.cycle)) : "Not started"; syncTop(p);
}
/** As on the server: a rejected or lapsed emergency change stops being the live policy (src/lib/policyEmergency.ts). */
function unwind(p: any, x: PolicyException, outcome: "rejected" | "lapsed"): string {
  const u = unwindEmergency(p.versions as PolicyVersion[], x, p.exceptions as PolicyException[], today(), outcome);
  if (u.changed) inForce(p, u.restored);
  return unwoundText(x, u, outcome);
}
/** Emergency changes past their deadline without a decision lapse (idempotent: called when policies are shown and before a decision). */
export function lapseEmergencies(): void {
  for (const p of DATA.policies) for (const x of (p.exceptions || []) as PolicyException[]) {
    if (x.status !== "Pending" || x.dueBy >= today()) continue;
    x.status = "Expired"; x.decidedAt = today();
    const what = unwind(p, x, "lapsed");
    p.changeLog.push({ at: today(), ver: x.ver, by: "Deadline passed", action: `Emergency exception ${x.id} expired`, reason: what });
    wsLog("policy.exception.expired", `${p.id} v${x.ver} ${x.id}: ${what}`, "Policy", "System");
    tellDemo([x.by, p.owner], "policies", `/ws/policies/${p.id}`, emergencyLapsedText(p, what), true);
  }
}

/* ---------- owner decision 2026-12-06 (item 7): the review's request in the approvals queue (as on the server) ---------- */
/** Opens the version's one approval request, addressed to its named approver, expiring after the company's policy approval window as it is
 *  now (stored on the request: a later change of the setting never moves it); the owner and every author or editor are forbidden from
 *  deciding it, as is the person asking (the queue's own rule). */
function openReview(p: any, w: PolicyVersion) {
  const hours = demoPolicyWindowH();
  const ap = requestApproval({ kind: POLICY_APPROVE_KIND, title: policyApproveTitle(w.name, w.ver), subject: p.id, payload: { policyId: p.id, ver: w.ver, approver: w.approver, windowH: hours }, needs: 1,
    approverRoles: ["admin", "owner"], forbid: [p.owner, ...excludedFrom(w)], ttlHours: hours });
  w.requestId = ap.id; return ap;
}
/** Closes the version's open request with a recorded reason (superseded, withdrawn): once; a request already decided or expired stays as it is. */
function closeReview(w: PolicyVersion, status: "Rejected" | "Withdrawn", reason: string) {
  const id = w.requestId; if (!id) return; delete w.requestId;
  const a = getApproval(id); if (!a || a.status !== "Pending") return;
  a.status = status; a.decidedReason = reason.slice(0, 300);
  wsLog(`approval.${POLICY_APPROVE_KIND}.${status === "Rejected" ? "rejected" : "withdrawn"}`, `${a.title} (${a.id}); ${reason.slice(0, 300)}`, "Approval");
  approvals.set((s) => ({ list: [...s.list] })); bumpData();
}
/** Approval requests of policy versions that ran out expire (the queue's sweep, audited), and each version still waiting on its request returns
 *  to draft. Returns the policies it changed, each with the window (hours) its request was opened with (idempotent: called when policies are
 *  shown and before a decision). */
export function lapseReviews(): Map<string, number> {
  sweepExpired(); const changed = new Map<string, number>();
  for (const p of DATA.policies as any[]) {
    const w = workVersion(p); if (!w || w.status !== "In review" || !w.requestId) continue;
    const a = getApproval(w.requestId); if (!a || a.status !== "Expired") continue;
    const hours = requestWindowH(a); const what = policyReviewExpiredText(w.approver ?? "", hours);
    w.status = "Draft"; w.approver = undefined; w.approverRole = undefined; delete w.requestId; syncTop(p);
    p.changeLog.push({ at: today(), ver: w.ver, by: "Deadline passed", action: "Review request expired", reason: what });
    wsLog("policy.review.expired", `${p.id} v${w.ver} (${a.id}): ${what}`, "Policy", "System");
    changed.set(p.id, hours);
  }
  return changed;
}
/** Before a decision: a review whose request ran out just now is back in draft, and the decision is refused with the reason (as on the server). */
function lapsedNow(id: string) { const h = lapseReviews().get(id); if (h !== undefined) throw new SodError(policyReviewExpired(h)); }

/* ---------- reasons (null = allowed). Services call guard() on the same functions. ---------- */
export const isPolicyOwner = (p: any) => iAm(p.owner);
export function whyCannotEdit(p: any): string | null {
  const w = workVersion(p);
  return roleReason("editing a policy", "admin", "owner")
    || (isPolicyOwner(p) ? null : `Only the policy owner (${p.owner}) can edit content. An admin can reassign ownership.`)
    || (w && w.status !== "Draft" ? `Content is locked while the version is ${w.status.toLowerCase()}.` : null);
}
export function whyCannotSubmit(p: any): string | null {
  const w = workVersion(p);
  if (!w) return "There is no draft to submit.";
  if (w.status !== "Draft") return `The version is already ${w.status.toLowerCase()}.`;
  return roleReason("submitting a policy", "admin", "owner") || (isPolicyOwner(p) ? null : `Only the policy owner (${p.owner}) can submit it.`) || policyTextBlock(w, NO_TEXT_SUBMIT);
}
/** Why the working version cannot be approved as it is, for the person who may decide it (they can still send it back). */
export const whyNoApproval = (p: any): string | null => policyTextBlock(workVersion(p), NO_TEXT_APPROVE);
/** The policy rules, then the queue's checks on the version's request (lib/policyApprovals.ts, shared with the one inbox). */
export const whyCannotApprove = (p: any): string | null => approveReason(p);
export function whyCannotPublish(p: any): string | null {
  const w = workVersion(p);
  if (!w || w.status !== "Approved") return "Only an approved version can be published.";
  return roleReason("publishing a policy", "admin", "owner")
    || selfReason("the author or a last editor cannot publish their own policy", ...editorsOf(w))
    || ownerReason(p, w, "publish")
    || (actsAs(w.approver) ? null : `Only the named approver (${w.approver}) can publish.`)
    || (w.effective && w.effective > today() ? `The effective date (${w.effective}) has not been reached.` : null);
}
export function whyCannotEmergency(p: any): string | null {
  const w = workVersion(p);
  return policyEmergencyBlock(getActor().base, w?.status ?? null, emergencyWaitingBlock(p?.exceptions as PolicyException[] | undefined)) || whyNoRepeat(p) || policyTextBlock(w, NO_TEXT_EMERGENCY);
}
/** Why another emergency publication of this policy is refused: one still waits for its decision, or a rejected or lapsed one waits for a normal
 *  approval (null: neither). */
export const whyNoRepeat = (p: any): string | null => emergencyWaitingBlock(p?.exceptions as PolicyException[] | undefined)
  || emergencyRepeatBlock(p?.versions as PolicyVersion[] | undefined, p?.exceptions as PolicyException[] | undefined);
export const whyCannotReassign = (p: any): string | null => roleReason("reassigning ownership", "admin") || (p ? null : "Policy not found.");
/** The version an emergency change published (the one that names the exception); none once a rejection or lapse returned it to draft. */
const emergencyOf = (p: any, x: PolicyException): PolicyVersion | undefined => emergencyVersionOf((p?.versions || []) as PolicyVersion[], x, (p?.exceptions || []) as PolicyException[]);
export function whyCannotDecideException(p: any, x: PolicyException): string | null {
  if (x.status !== "Pending") return `The exception is already ${x.status.toLowerCase()}.`;
  const v = emergencyOf(p, x);
  const a = getApproval(x.approvalId);
  return roleReason("retrospective approval", "admin", "owner")
    || selfReason("the person who published the emergency change or its authors cannot approve it", x.by, ...(v ? excludedFrom(v) : []))
    || (a ? decisionWhy(a) : "Approval record not found.");
}

/* ---------- mutations ---------- */
function need(id: string) { const p = findPolicy(id); if (!p) throw new SodError("Policy not found."); return polInit(p); }
const clean = (s: unknown, max: number) => String(s ?? "").trim().slice(0, max);

export function createPolicy(input: { name: string; body: string; cycle: number }) {
  return viaApi(() => {
    guard(roleReason("creating a policy", "admin", "owner"));
    const me = getActor();
    let n = 20 + DATA.policies.length;
    while (DATA.policies.some((p) => p.id === "P-" + String(n).padStart(3, "0"))) n++;
    const id = "P-" + String(n).padStart(3, "0");
    const name = clean(input.name, 160); if (!name) throw new SodError("Policy name is required.");
    const cycle = REVIEW_CYCLES.includes(input.cycle) ? input.cycle : 12;
    const v: PolicyVersion = { ver: "0.1", name, status: "Draft", body: clean(input.body, 8000), note: "Policy created", cycle, author: me.name, editors: [me.name], lastEditor: me.name, createdAt: today() };
    const p = polInit({ id, name, status: "Draft", owner: me.name, creator: me.name, ver: "0.1 draft", review: "Not started", versions: [v], changeLog: [], exceptions: [] });
    log(p, "0.1", "Policy created", "Creator is recorded as the policy owner");
    DATA.policies.push(p);
    wsLog("policy.created", `${id} v0.1 by ${me.name}`, "Policy");
    return { id };
  }, () => send<{ id: string }>("POST", "/policies", input));
}

/** Save content. Only the policy owner. On an Active policy this starts a NEW draft version (the published one stays untouched). */
export function savePolicy(id: string, input: { name: string; body: string; cycle: number; note: string }) {
  return viaApi(() => {
    const p = need(id); guard(whyCannotEdit(p)); assertNotFrozen("policy", id, "edit");
    const me = getActor(); const live = liveVersion(p); let w = workVersion(p); const fresh = !w;
    const name = clean(input.name, 160); if (!name) throw new SodError("Policy name is required.");
    const note = fresh ? reasonText(input.note, 10, "A change reason") : clean(input.note, 300) || "Draft edited";
    if (!w) {
      if (!live) throw new SodError("There is nothing to edit.");
      w = { ver: nextMinor(p.versions.map((v: PolicyVersion) => v.ver)), name: live.name, status: "Draft", body: live.body, note, cycle: live.cycle, author: me.name, editors: [me.name], lastEditor: me.name, createdAt: today() };
      p.versions.push(w);
    }
    w.name = name; w.body = clean(input.body, 8000); w.cycle = REVIEW_CYCLES.includes(input.cycle) ? input.cycle : w.cycle; w.note = note;
    w.lastEditor = me.name; if (!w.editors.some((e) => samePerson(e, me.name))) w.editors.push(me.name);
    syncTop(p); log(p, w.ver, fresh ? "New draft version" : "Draft edited", note);
    wsLog(fresh ? "policy.draft.created" : "policy.draft.saved", `${p.id} v${w.ver}`, "Policy");
    return { ver: w.ver, fresh };
  }, () => send<any>("PATCH", `/policies/${enc(id)}`, input));
}

export function submitForReview(id: string, approverName: string) {
  return viaApi(() => {
    const p = need(id); guard(whyCannotSubmit(p)); assertNotFrozen("policy", id, "policy submit"); const w = workVersion(p) as PolicyVersion;
    const person = personByName(approverName, "admin", "owner"); if (!person) throw new SodError("Choose an approver with the admin or owner role.");
    if (editorsOf(w).some((e) => samePerson(e, person.name))) throw new SodError("Segregation of duties: the approver cannot be the author or a last editor.");
    guard(policyPublisherBlock(isPublisher(w, person.name)), nextReason(p, person.name)); const sole = soleLog(p, person.name);
    w.status = "In review"; w.approver = person.name; w.approverRole = person.roleName; w.submittedAt = today();
    closeReview(w, "Withdrawn", "Superseded: submitted again"); openReview(p, w); // one open request per version
    syncTop(p); log(p, w.ver, "Submitted for review", "Approver: " + person.name + sole);
    wsLog("policy.submitted", `${p.id} v${w.ver} → approver ${person.name}${sole}`, "Policy");
    return { ver: w.ver };
  }, () => send<any>("POST", `/policies/${enc(id)}/submit`, { approver: approverName }));
}

/** Owner changes or names the approver of a version that is in review (same eligibility rules). */
export function setApprover(id: string, approverName: string) {
  return viaApi(() => {
    const p = need(id); assertNotFrozen("policy", id, "policy change"); lapsedNow(id); const w = workVersion(p);
    if (!w || w.status !== "In review") throw new SodError("Only a version in review has an approver.");
    guard(roleReason("naming an approver", "admin", "owner"), isPolicyOwner(p) ? null : `Only the policy owner (${p.owner}) can name the approver.`, policyTextBlock(w, NO_TEXT_APPROVER));
    const person = personByName(approverName, "admin", "owner"); if (!person) throw new SodError("Choose an approver with the admin or owner role.");
    if (editorsOf(w).some((e) => samePerson(e, person.name))) throw new SodError("Segregation of duties: the approver cannot be the author or a last editor.");
    guard(policyPublisherBlock(isPublisher(w, person.name)), nextReason(p, person.name)); const sole = soleLog(p, person.name);
    const was = w.approver; w.approver = person.name; w.approverRole = person.roleName;
    // renaming the approver moves the request: the earlier one is closed with the reason (a version without one gets its first one here)
    closeReview(w, "Withdrawn", `Superseded: the approver is now ${person.name}${was && !samePerson(was, person.name) ? ` (was ${was})` : ""}`); openReview(p, w); syncTop(p);
    log(p, w.ver, "Approver named", person.name + sole); wsLog("policy.approver.named", `${p.id} v${w.ver} → ${person.name}${sole}`, "Policy");
    return true;
  }, () => send<any>("POST", `/policies/${enc(id)}/approver`, { approver: approverName }));
}

/** GAP-020: why this person cannot name another approver for an approved version waiting to be published (null: they may). */
export function whyCannotChangeApprover(p: any): string | null {
  const w = p ? workVersion(p) : undefined;
  if (!w || w.status !== "Approved") return "Only an approved version waiting to be published has its approver changed here.";
  return roleReason("changing the approver of an approved version", "admin");
}
/** GAP-020: a Company Admin names another approver for an approved version, with a reason (as on the server): never themselves, an author or
 *  last editor, or the owner. The approval stays as it was given; only who publishes changes. */
export function changeApprover(id: string, approverName: string, reason: string) {
  return viaApi(() => {
    const p = need(id); guard(whyCannotChangeApprover(p)); assertNotFrozen("policy", id, "policy change"); const w = workVersion(p) as PolicyVersion;
    const r = reasonText(reason, 10);
    const person = personByName(approverName, "admin", "owner"); if (!person) throw new SodError("Choose an approver with the admin or owner role.");
    guard(selfReason("you cannot name yourself as the approver", person.name));
    if (w.approver && samePerson(w.approver, person.name)) throw new SodError(`${person.name} is already the approver.`);
    if (editorsOf(w).some((e) => samePerson(e, person.name))) throw new SodError("Segregation of duties: the approver cannot be the author or a last editor.");
    guard(policyPublisherBlock(isPublisher(w, person.name)), nextReason(p, person.name)); const sole = soleLog(p, person.name);
    if (samePerson(person.name, p.owner)) throw new SodError("Segregation of duties: the approver cannot be the policy owner or the person who submitted it.");
    const was = w.approver || "nobody"; w.approver = person.name; w.approverRole = person.roleName; syncTop(p);
    log(p, w.ver, "Approver changed", `${was} → ${person.name}: ${r}${sole}`);
    wsLog("policy.approver.changed", `${p.id} v${w.ver}, approved by ${w.approvedBy || "an earlier approver"}: ${was} → ${person.name}; reason: ${r}${sole}`, "Policy");
    return { approver: person.name };
  }, () => send<{ ver: string; approver: string }>("POST", `/policies/${enc(id)}/approver-change`, { approver: approverName, reason }));
}

/* ---------- WS6: a decision is taken on the version read (docs/security/SOD_MATRIX.md section 5) ----------
   The server records that it served a version to the person (POST ws/policies/:id/review) and refuses a decision that does not name that
   version's content hash. The demonstration applies the same rules to this tab's records (services/policyReading.ts). */

/** The demonstration's private draft remarks (Save and decide later), per version and person, in memory for this tab only. */
const DRAFTS = new Map<string, { remarks: string; at: string; hash: string }>();
const draftKey = (id: string, ver: string) => `${id}:${ver}:${getActor().name.toLowerCase()}`;
/** The current content hash of the working version (the demonstration only: the server computes its own). */
const demoHash = async (id: string): Promise<string> => { if (apiLive()) return ""; const w = workVersion(findPolicy(id)); return w ? contentHashOf(w) : ""; };
/** The version before the working one, for the changes (lib/policyEmergency.ts): the latest one before it that was in force, leaving out
 *  rejected and lapsed emergency changes. */
export const previousOf = (p: any, w: PolicyVersion): PolicyVersion | null => previousVersion((p.versions || []) as PolicyVersion[], w, (p.exceptions || []) as PolicyException[]);

/** Opens the working version (in review, or approved and waiting to be published) for a decision; records that it was served. Decides nothing. */
export async function openForReview(id: string): Promise<PolicyReading> {
  if (apiLive()) return apiFetch<PolicyReading>(`/ws/policies/${enc(id)}/review`, { method: "POST", body: JSON.stringify({}) });
  const p = need(id); guard(roleReason("opening a policy version for a decision", "admin", "owner")); lapsedNow(id);
  const w = workVersion(p);
  if (!w || (w.status !== "In review" && w.status !== "Approved")) throw new SodError("Only a version in review, or approved and waiting to be published, is opened for a decision.");
  const acts = !!w.approver && actsAs(w.approver, reviewRequestOf(w)) && !queueReason(w); const names = w.status === "In review" && acts ? [getActor().name, w.approver] : [];
  const why = nextReason(p, ...names), sole = nextSole(p, ...names); // while an emergency change is undecided
  const { hash, at } = await serveDemo(p.id, w); const prev = previousOf(p, w); const d = DRAFTS.get(draftKey(p.id, w.ver));
  return {
    mode: "review", id: p.id, name: w.name, ver: w.ver, hash, body: w.body, owner: p.owner, status: w.status, approver: w.approver, submittedAt: w.submittedAt,
    approvedBy: w.approvedBy, approvedOnBehalfOf: w.approvedOnBehalfOf, approvedAt: w.approvedAt, effective: w.effective,
    previous: prev ? { ver: prev.ver, name: prev.name, body: prev.body } : null, feedback: [],
    draft: d ? { remarks: d.remarks, at: d.at, stale: d.hash !== hash } : null,
    actsAsApprover: acts, onBehalfOf: w.approver ? onBehalfOf(w.approver) : null, ...(why ? { approveWhy: why } : sole ? { nextNote: nextApprovalNote(sole.name, sole.change) } : {}),
    bindingBroken: !!w.approvedHash && w.approvedHash !== hash, viewedAt: at,
  };
}

/** Named approver (or their delegate) asks for changes on the version they read; or the owner withdraws it (nothing to read). */
export async function returnToDraft(id: string, reason: string, hash?: string) {
  const now = await demoHash(id);
  return viaApi(() => {
    const p = need(id); assertNotFrozen("policy", id, "policy change"); lapsedNow(id); const w = workVersion(p);
    if (!w || w.status !== "In review") throw new SodError("Only a version in review can be returned to draft.");
    const isApprover = !!w.approver && actsAs(w.approver, reviewRequestOf(w));
    if (!isApprover) guard(roleReason("returning a policy to draft", "admin", "owner"), isPolicyOwner(p) ? null : "Only the named approver or the policy owner can return it to draft.");
    else guard(selfReason("the author or a last editor cannot act as approver", ...excludedFrom(w)), queueReason(w, true));
    const r = reasonText(reason, CHANGES_MIN, "A reason");
    if (isApprover) assertReadDemo(p.id, w.ver, now, hash);
    const proxy = isApprover && w.approver ? onBehalfOf(w.approver) : null;
    // the request is closed with the outcome: changes requested (Rejected; checked above, the queue's role check aside) or the owner's
    // withdrawal (Withdrawn)
    closeReview(w, isApprover ? "Rejected" : "Withdrawn", isApprover ? `Changes requested: ${r}` : `Withdrawn from review by the policy owner: ${r}`);
    w.status = "Draft"; w.approver = undefined; w.approverRole = undefined; syncTop(p); if (isApprover) DRAFTS.delete(draftKey(p.id, w.ver));
    log(p, w.ver, isApprover ? "Changes requested" : "Withdrawn from review", proxy ? `${r} (on behalf of ${proxy}, by delegation)` : r);
    wsLog("policy.returned", `${p.id} v${w.ver}: ${r}`, "Policy");
    return true;
  }, () => send<any>("POST", `/policies/${enc(id)}/return`, { reason, ...(hash ? { hash } : {}) }));
}

/** WS6: why the person cannot reject the working version (the same people as approve; staff raise a concern instead). */
export function whyCannotReject(p: any): string | null {
  const w = workVersion(p); const me = getActor();
  return policyRejectBlock({ role: me.base, workStatus: w?.status ?? null, approver: w?.approver ?? null, isEditor: !!w && editorsOf(w).some((e) => samePerson(e, me.name)),
    actsAsApprover: !!w?.approver && actsAs(w.approver, reviewRequestOf(w)), published: !!liveVersion(p) }) || (w ? ownerReason(p, w, "reject") : null) || queueReason(w);
}
/** WS6: Reject. The named approver or their delegate, a reason of at least REJECT_MIN characters, on the version read; it returns to draft. */
export async function rejectVersion(id: string, input: { reason: string; hash: string }) {
  const now = await demoHash(id);
  return viaApi(() => {
    lapsedNow(id); const p = need(id); guard(whyCannotReject(p)); assertNotFrozen("policy", id, "policy reject"); const w = workVersion(p) as PolicyVersion;
    const reason = reasonText(input.reason, REJECT_MIN, "A rejection reason");
    assertReadDemo(p.id, w.ver, now, input.hash);
    const proxy = w.approver ? onBehalfOf(w.approver) : null;
    if (reviewRequestOf(w)) { engineReject(w.requestId!, reason); delete w.requestId; } // the request's outcome
    w.status = "Draft"; w.approver = undefined; w.approverRole = undefined; syncTop(p); DRAFTS.delete(draftKey(p.id, w.ver));
    log(p, w.ver, "Rejected", proxy ? `${reason} (on behalf of ${proxy}, by delegation)` : reason);
    wsLog("policy.rejected", `${p.id} v${w.ver} by ${getActor().name}${proxy ? ` on behalf of ${proxy} (delegation)` : ""}: ${reason}`, "Policy");
    return true;
  }, () => send<any>("POST", `/policies/${enc(id)}/reject`, input));
}
/** WS6: Save and decide later. The named approver or their delegate keeps the version in their queue and saves draft remarks only they read. */
export async function deferDecision(id: string, input: { remarks: string; hash: string }) {
  const now = await demoHash(id);
  return viaApi(() => {
    lapsedNow(id); const p = need(id); const w = workVersion(p);
    if (!w || (w.status !== "In review" && w.status !== "Approved")) throw new SodError("Only a version waiting for a decision can be saved to decide later.");
    guard(roleReason("deciding on a policy", "admin", "owner"), w.approver && actsAs(w.approver, reviewRequestOf(w)) ? null : `Only the named approver (${w.approver}) can do this.`,
      selfReason("the author or a last editor cannot decide on their own policy", ...editorsOf(w)), ownerReason(p, w, "approve"), queueReason(w));
    const remarks = String(input.remarks ?? "").trim().slice(0, NOTE_MAX);
    const hash = assertReadDemo(p.id, w.ver, now, input.hash);
    const at = new Date().toISOString(); DRAFTS.set(draftKey(p.id, w.ver), { remarks, at, hash });
    // the remarks are private: the entry says that a draft was saved, never what it says
    wsLog("policy.decision.deferred", `${p.id} v${w.ver} by ${getActor().name}: saved to decide later`, "Policy");
    return { at };
  }, () => send<{ at: string }>("POST", `/policies/${enc(id)}/defer`, input));
}

/** Approval (separate from publication). Named approver only; never the author or a last editor; on the version read (WS6: bound to its
 *  content hash). Freezes the version. */
export async function approveVersion(id: string, input: { reason: string; effective?: string; hash?: string }) {
  const now = await demoHash(id);
  return viaApi(() => {
    lapsedNow(id); const p = need(id); guard(whyCannotApprove(p), whyNoApproval(p)); assertNotFrozen("policy", id, "policy approve"); const w = workVersion(p) as PolicyVersion;
    const reason = reasonText(input.reason, 10, "An approval reason");
    const eff = input.effective || today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eff) || Number.isNaN(parseIso(eff).getTime())) throw new SodError("Enter a valid effective date.");
    if (eff < today()) throw new SodError("The effective date cannot be in the past.");
    if (parseIso(eff).getTime() > Date.now() + 90 * 86400_000) throw new SodError("The effective date can be at most 90 days ahead.");
    const hash = assertReadDemo(p.id, w.ver, now, input.hash);
    const asker = getApproval(w.requestId ?? "")?.requestedBy; const sole = soleLog(p, getActor().name, w.approver);
    if (reviewRequestOf(w)) engineApprove(w.requestId!, reason); // the request's approval (the engine's checks again); the version keeps the outcome
    const read = w.ver; if (w.ver.startsWith("0.")) w.ver = "1.0";
    if (w.ver !== read) carryDemoView(p.id, read, w.ver, hash); // the same content, under its new number
    const proxy = w.approver ? onBehalfOf(w.approver) : null; // acting for the named approver through a delegation
    w.status = "Approved"; w.approvedBy = getActor().name; w.approvedOnBehalfOf = proxy || undefined; w.approvedAt = today(); w.approvalReason = reason; w.effective = eff; w.approvedHash = hash;
    syncTop(p); log(p, w.ver, "Approved (immutable)", (proxy ? `${reason} (on behalf of ${proxy}, by delegation)` : reason) + sole); DRAFTS.delete(draftKey(p.id, read));
    wsLog("policy.approved", `${p.id} v${w.ver} by ${w.approvedBy}${proxy ? ` on behalf of ${proxy} (delegation)` : ""}, effective ${eff}${sole}`, "Policy");
    tellDemo([asker, p.owner], "policies", `/ws/policies/${p.id}`, policyApprovedText(getActor().name, p.id, w));
    return { ver: w.ver };
  }, () => send<any>("POST", `/policies/${enc(id)}/approve`, input));
}

/** Publication by the named approver (or their delegate) of the version they read. WS6: if the text no longer matches the approval's hash,
 *  the approval no longer counts and the version goes back to review (the server answers 409 and keeps that change). */
export async function publishVersion(id: string, hash?: string) {
  const now = await demoHash(id);
  return viaApi(() => {
    const p = need(id); guard(whyCannotPublish(p)); assertNotFrozen("policy", id, "policy publish"); const w = workVersion(p) as PolicyVersion;
    if (policyTextBlock(w, NO_TEXT_PUBLISH)) { // as on the server: the approval does not count, and the owner writes the text
      w.status = "Draft"; for (const k of APPROVAL_FIELDS) delete (w as unknown as Record<string, unknown>)[k];
      syncTop(p); log(p, w.ver, "Approval withdrawn, returned to draft", "The version has no written text");
      wsLog("policy.approval.invalidated", `${p.id} v${w.ver}: no written text; back in draft`, "Policy");
      throw new SodError(NO_TEXT_PUBLISH);
    }
    if (w.approvedHash && w.approvedHash !== now) {
      w.status = "In review"; for (const k of ["approvedBy", "approvedOnBehalfOf", "approvedAt", "approvalReason", "effective", "approvedHash", "requestId"] as const) delete w[k]; // decided on its record, as on the server
      syncTop(p); log(p, w.ver, "Approval invalidated", "The text changed after it was approved; it needs a new approval");
      wsLog("policy.approval.invalidated", `${p.id} v${w.ver}: the content changed after approval; back in review`, "Policy");
      throw new SodError(BINDING_BROKEN);
    }
    assertReadDemo(p.id, w.ver, now, hash);
    const prev = liveVersion(p); if (prev) { prev.status = "Superseded"; prev.supersededAt = today(); }
    const proxy = w.approver ? onBehalfOf(w.approver) : null;
    w.status = "Published"; w.publishedBy = getActor().name; w.publishedAt = today(); w.publishedHash = now; noteNormalApproval(p.exceptions, w.ver);
    syncTop(p); p.body = w.body; DRAFTS.delete(draftKey(p.id, w.ver));
    p.review = fmtDay(addMonths(parseIso(w.effective || today()), w.cycle));
    p.acceptance = { required: 42, done: 0 };
    log(p, w.ver, "Published", "Effective " + (w.effective || today()) + (prev ? "; v" + prev.ver + " superseded (kept in history)" : ""));
    wsLog("policy.published", `${p.id} v${w.ver} by ${w.publishedBy}${proxy ? ` on behalf of ${proxy} (delegation)` : ""}` + (prev ? `, supersedes v${prev.ver}` : ""), "Policy");
    tellDemo([getApproval(w.requestId ?? "")?.requestedBy, p.owner], "policies", `/ws/policies/${p.id}`, policyPublishedText(getActor().name, p.id, w));
    return { ver: w.ver };
  }, () => send<any>("POST", `/policies/${enc(id)}/publish`, hash ? { hash } : {}).catch(async (e) => { if ((e as { status?: number })?.status === 409) await loadWorkspace(); throw e; })); // 409: back in review on the server
}

/** Emergency change: admin publishes immediately; an exception record needs retrospective approval within 5 business days by a different person. */
export function emergencyPublish(id: string, reason: string) {
  return viaApi(() => {
    lapseEmergencies(); const p = need(id); guard(whyCannotEmergency(p)); assertNotFrozen("policy", id, "policy emergency"); // one that ran out counts, as on the server
    const w = workVersion(p) as PolicyVersion;
    const r = reasonText(reason, 20, "An emergency justification");
    const me = getActor();
    const due = addBusinessDays(new Date(), EMERGENCY_DAYS);
    if (w.ver.startsWith("0.")) w.ver = "1.0"; // as on the server: the exception records the version that is published
    // the request expires at the end of the due day: a change not approved by then is taken out of force (lapseEmergencies)
    const ap = requestApproval({
      kind: "policy.emergency", title: `Retrospective approval: ${p.name} v${w.ver}`, subject: p.id, payload: { policyId: p.id, ver: w.ver }, needs: 1,
      approverRoles: ["admin", "owner"], forbid: [me.name, ...excludedFrom(w)], ttlHours: Math.max(1, (parseIso(isoDay(due)).getTime() + 86_400_000 - Date.now()) / 3_600_000),
    });
    const prev = liveVersion(p); if (prev) { prev.status = "Superseded"; prev.supersededAt = today(); }
    const exId = "PX-" + (p.exceptions.length + 1);
    closeReview(w, "Withdrawn", `Superseded: published as emergency change ${exId}`); // an in-review version's request
    p.exceptions.push({ id: exId, ver: w.ver, by: me.name, at: today(), reason: r, dueBy: isoDay(due), approvalId: ap.id, status: "Pending" } as PolicyException);
    w.status = "Published"; w.emergency = true; w.exceptionId = exId; w.effective = today(); w.publishedBy = me.name; w.publishedAt = today(); w.approver = undefined;
    syncTop(p); p.body = w.body; p.review = fmtDay(addMonths(new Date(), w.cycle)); p.acceptance = { required: 42, done: 0 };
    log(p, w.ver, "EMERGENCY publish (exception " + exId + ")", r); const warning = emergencyNotesOf(p).waiting[exId]; // nobody could decide it now: accepted, and said
    wsLog("policy.emergency.published", `${p.id} v${w.ver} by ${me.name}; exception ${exId} (${ap.id}) due ${isoDay(due)}${warning ? emergencyNobodyLog(isoDay(due)) : ""}`, "Policy");
    return { exId, dueBy: isoDay(due), ...(warning ? { warning } : {}) };
  }, () => send<any>("POST", `/policies/${enc(id)}/emergency`, { reason }));
}

/** WS6: opens the emergency version of a pending emergency change for its retrospective decision (any admin or owner); records that it was
 *  served, with the version it replaced for the changes. Decides nothing. */
export async function openException(id: string, exId: string): Promise<PolicyReading> {
  if (apiLive()) return apiFetch<PolicyReading>(`/ws/policies/${enc(id)}/exceptions/${enc(exId)}/review`, { method: "POST", body: JSON.stringify({}) });
  lapseEmergencies(); // past the deadline there is nothing left to decide
  const p = need(id); guard(roleReason("opening an emergency change for a decision", "admin", "owner"));
  const x = (p.exceptions as PolicyException[]).find((e) => e.id === exId); if (!x) throw new SodError("Exception not found.");
  if (x.status !== "Pending") throw new SodError(`The exception is already ${x.status.toLowerCase()}.`);
  const v = emergencyOf(p, x); if (!v) throw new SodError("Emergency version not found.");
  const { hash, at } = await serveDemo(p.id, v); const prev = previousOf(p, v);
  return {
    mode: "review", id: p.id, name: v.name, ver: v.ver, hash, body: v.body, owner: p.owner, status: v.status, publishedAt: v.publishedAt, effective: v.effective, emergency: true,
    previous: prev ? { ver: prev.ver, name: prev.name, body: prev.body } : null, feedback: [], draft: null, actsAsApprover: !whyCannotDecideException(p, x), onBehalfOf: null, bindingBroken: false,
    exception: { id: x.id, by: x.by, at: x.at, reason: x.reason, dueBy: x.dueBy }, viewedAt: at,
  };
}
/** The current content hash of an exception's emergency version (the demonstration only: the server computes its own). */
const exceptionHash = async (id: string, exId: string): Promise<string> => {
  if (apiLive()) return ""; const p = findPolicy(id); const x = ((p?.exceptions || []) as PolicyException[]).find((e) => e.id === exId);
  const v = x ? emergencyOf(p, x) : undefined; return v ? contentHashOf(v) : "";
};

/** The retrospective approval or rejection of an emergency change: a different admin or owner, a reason, and (WS6) on the emergency version
 *  served to them, named by its content hash. Nothing is decided or written before that is checked. */
export async function decideException(id: string, exId: string, decision: "approve" | "reject", reason: string, hash?: string) {
  const now = await exceptionHash(id, exId);
  return viaApi(() => {
    lapseEmergencies(); // past the deadline there is nothing left to decide
    const p = need(id); const x = (p.exceptions as PolicyException[]).find((e) => e.id === exId); if (!x) throw new SodError("Exception not found.");
    guard(whyCannotDecideException(p, x)); if (decision === "approve") assertNotFrozen("policy", id, "exception approval");
    const v = emergencyOf(p, x); if (!v) throw new SodError("Emergency version not found."); // deny by default: nothing to have read
    if (decision === "reject") reasonText(reason, 10, "A reason"); else guard(policyTextBlock(v, NO_TEXT_EXCEPTION), reasonBlock(String(reason ?? "")));
    assertReadDemo(p.id, v.ver, now, hash);
    const me = getActor().name;
    if (decision === "approve") engineApprove(x.approvalId, reason); else engineReject(x.approvalId, reason);
    x.status = decision === "approve" ? "Approved" : "Rejected"; x.decidedBy = me; x.decidedAt = today();
    log(p, x.ver, `Emergency exception ${x.id} ${x.status.toLowerCase()}`, String(reason).trim().slice(0, 300));
    const what = decision === "reject" ? unwind(p, x, "rejected") : "";
    if (what) log(p, x.ver, "Emergency change taken out of force", what);
    wsLog("policy.exception." + (decision === "approve" ? "approved" : "rejected"), `${p.id} v${x.ver} ${x.id} by ${me}${what ? `; ${what}` : ""}`, "Policy");
    tellDemo([x.by, p.owner], "policies", `/ws/policies/${p.id}`, emergencyDecidedText(me, p, x, decision === "reject" ? String(reason) : undefined));
    return x;
  }, () => send<any>("POST", `/policies/${enc(id)}/exceptions/${enc(exId)}`, { decision, reason, ...(hash ? { hash } : {}) }));
}

/* ---------- an emergency change in force without an approval: a Company Admin decides, as on the server ---------- */
/** The policy's emergency version in force although its retrospective approval was rejected or ran out (null: there is none). */
export const unapprovedOf = (p: any): UnapprovedInForce<PolicyVersion> | null => unapprovedInForce(p?.versions as PolicyVersion[] | undefined, p?.exceptions as PolicyException[] | undefined);
export const whyCannotRestore = (p: any): string | null => policyUnapprovedBlock(getActor().base) || restoreBlock(unapprovedOf(p));
export const whyCannotStartApproval = (p: any): string | null => policyUnapprovedBlock(getActor().base) || normalApprovalBlock(unapprovedOf(p));
const nameOf = (v: PolicyVersion) => `v${v.ver}${v.exceptionId ? ` (${v.exceptionId})` : ""}`;
/** Any Company Admin puts the last approved version back in force, with a reason: its text was already approved by a second person. */
export function restoreApprovedVersion(id: string, reason: string) {
  return viaApi(() => {
    const p = need(id); guard(whyCannotRestore(p)); assertNotFrozen("policy", id, "policy restore");
    const r = reasonText(reason, 10, "A reason"); const s = unapprovedOf(p)!; const state = unapprovedText(s); const me = getActor().name;
    const l = restoreApproved(s, today()); inForce(p, l);
    log(p, l.ver, "Last approved version put back in force", `In place of emergency change ${nameOf(s.version)}: ${r}`);
    wsLog("policy.approved.restored", `${p.id} v${l.ver} by ${me}, in place of emergency change ${nameOf(s.version)}. ${state}; reason: ${r}`, "Policy");
    return { ver: l.ver };
  }, () => send<{ ver: string }>("POST", `/policies/${enc(id)}/restore`, { reason }));
}
/** Any Company Admin starts a normal approval of the text in force, with a reason: a draft with that text, its authors, its editors and
 *  the person who published it (none of them can approve it), which the policy's owner submits to a named approver as any other draft. */
export function startNormalApproval(id: string, reason: string) {
  return viaApi(() => {
    const p = need(id); guard(whyCannotStartApproval(p)); assertNotFrozen("policy", id, "policy start-approval");
    const r = reasonText(reason, 10, "A reason"); const s = unapprovedOf(p)!; const v = s.version; const me = getActor().name;
    const n: PolicyVersion = { ver: nextMinor(p.versions.map((y: PolicyVersion) => y.ver)), name: v.name, status: "Draft", body: v.body, note: r, cycle: v.cycle, author: v.author, editors: [...v.editors], lastEditor: v.lastEditor, createdAt: today(), ...(v.publishedBy ? { emergencyPublisher: { by: v.publishedBy } } : {}) };
    p.versions.push(n); v.normalApproval = { ver: n.ver, by: me, at: today() }; syncTop(p);
    log(p, n.ver, "Normal approval started", `Text of emergency change ${nameOf(v)}: ${r}`);
    wsLog("policy.approval.started", `${p.id} v${n.ver} by ${me}, with the text of emergency change ${nameOf(v)}. ${unapprovedText(s)}; reason: ${r}`, "Policy");
    return { ver: n.ver };
  }, () => send<{ ver: string }>("POST", `/policies/${enc(id)}/start-approval`, { reason }));
}

/** Admin reassigns ownership to a role successor with a reason. The previous owner loses edit rights immediately. */
export function reassignOwner(id: string, successor: string, reason: string) {
  return viaApi(() => {
    const p = need(id); guard(whyCannotReassign(p)); assertNotFrozen("policy", id, "policy owner");
    const person = personByName(successor, "admin", "owner"); if (!person) throw new SodError("Choose a successor with the admin or owner role.");
    const r = reasonText(reason, 10, "A reason");
    if (samePerson(person.name, p.owner)) throw new SodError("The successor is already the owner.");
    guard(selfReason("an admin cannot reassign a policy to themselves", person.name));
    const w = workVersion(p);
    if (w && w.status === "In review" && w.approver && samePerson(w.approver, person.name)) throw new SodError("The successor is the named approver of the pending version. Return it to draft first.");
    const prev = p.owner; p.owner = person.name;
    log(p, p.ver, "Ownership reassigned", `${prev} → ${person.name}: ${r}`);
    // as on the server: an approved version naming the new owner as its approver returns to draft (the approver is never the owner)
    if (w && w.status === "Approved" && w.approver && samePerson(w.approver, person.name)) {
      w.status = "Draft"; for (const k of ["approver", "approverRole", "approvedBy", "approvedOnBehalfOf", "approvedAt", "approvalReason", "effective", "requestId"] as const) delete w[k];
      log(p, w.ver, "Approval withdrawn, returned to draft", `${person.name}, the new owner, was the named approver; name a different approver`); syncTop(p);
    }
    wsLog("policy.owner.reassigned", `${p.id}: ${prev} → ${person.name}: ${r}`, "Policy");
    return true;
  }, () => send<any>("POST", `/policies/${enc(id)}/owner`, { successor, reason }));
}

export function mapControl(id: string, control: string) {
  return viaApi(() => {
    const p = need(id); guard(roleReason("mapping controls", "admin", "owner")); assertNotFrozen("policy", id, "policy controls");
    if (!DATA.controls.some((c) => c.id === control)) throw new SodError("Unknown control.");
    if (!p.mappedControls.includes(control)) p.mappedControls.push(control);
    wsLog("policy.control.mapped", `${p.id} v${p.ver} → ${control}`, "Policy");
    return p;
  }, () => send<any>("POST", `/policies/${enc(id)}/controls`, { control }));
}
export function remindOutstanding(id: string) {
  return viaApi(() => {
    const p = need(id); guard(roleReason("sending reminders", "admin", "owner"));
    const out = p.acceptance.required - p.acceptance.done;
    wsLog("policy.acceptance.reminded", `${p.id} v${p.ver}, ${out} outstanding`, "Policy");
    return out;
  }, () => send<number>("POST", `/policies/${enc(id)}/remind`, {}));
}

