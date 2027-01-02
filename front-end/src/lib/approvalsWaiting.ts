/* One source for "waiting for you" (UI review v0.4 B1; WS9, owner decision D12). The header pill, the phone tab bar, the sidebar badge, My Work's
   header, cards and My tasks list all read `actionableFor`, so they show the same figures (lib/actionable.ts defines the lists and counts).
   - Open tasks: assigned issues, open risk treatment actions, the reviews and approvals the person can decide (also by delegation), each access
     request on its own, the workspace's four-eyes requests they may decide (FOUR_EYES_DECIDED_IN, as the server lists them), evidence requests assigned to them, evidence reviews assigned to them, and (company admins, phase 3c-1c) flagged exports.
   - Policies to acknowledge: separate. Badge: open tasks + policies to acknowledge. Pill: the decisions among the open tasks.
   Production takes the object from the server (GET ws/data/actionable); the demonstration builds it from the demo lists for the signed-in
   person, with the server's `own` and `owned` for the owner path from My Work (GAP-028/GAP-045; owner decision 2026-12-06). The bell's
   Approvals tab lists `decisionsFor` (the four-eyes requests, the policy approvals in the approvals queue and the demo's reviews). A display
   aid only: every decision is checked again by its service (the owner path: features/work/services/ownedDemo.ts). */
import { API_ON, modAllowed, roleOf } from "./rbac";
import { DATA } from "./data";
import { getActor, hasRole, isSamePerson } from "./sod";
import { inlineApprovalsFor, inlineHome } from "./inboxApprovals";
import { wsMeta } from "@/services/ws";
import { demoFlagTasks } from "@/services/exports";
import { demoIncidentWork, demoRequestHidden } from "@/services/incidentsDemo";
import { WORK_REVIEWS } from "@/data/workReviews";
import { actionable, EMPTY_ACTIONABLE, joinTask, type AckItem, type ActionItem, type Actionable, type Owned, type OwnedIssue, type OwnedNote } from "./actionable";
import { approvals, getApproval, whyCannotApprove } from "./approvals";
import { FOUR_EYES_DECIDED_IN, accessDecideBlock, auditItemTask, fourEyesPath, policySubmitBlock, policyUnapprovedBlock, riskDecideBlock } from "./rulesWs";
import { demoSuspended } from "./teamRoles";
import { joinRequests } from "./session";
import { ACCESS_REQUESTS, VENDOR_REQS, VENDOR_REQS_DECIDED } from "./requests";
import { ownAccessRequests, type AccessRequestFacts } from "./accessRequests";
import { decidesVendorRequest, ownVendorRequests, requesterOf, vendorRequestTask, type VendorRequestFacts } from "./vendorRequests";
import { ANSWER_LIB } from "./trustData";
import { aiWork, answerToVerify, answersWork, questionnaireWork, rejectedEvidenceWork, returnedPolicyWork, type WorkPerson } from "./workItems";
import { aiSignalsOf, demoSignalId } from "./aiSignals";
import { erStatusNow, type ErStatus } from "./evidenceRequests";
import { tierWeight } from "./vendorPolicy";
import { tasksFor, ackOf } from "./me";
import { rband, sCur } from "./riskData";
import { riskReviewDue, riskReviewIsDue } from "./riskReview";
import { policyApprovalsFor } from "./policyApprovals";
import { startedText, unapprovedInForce, unapprovedText, waitsForOwner } from "./policyEmergency";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Decision {
  id: string; title: string; detail: string; sev: string; path: string; mod: string; overdue: boolean; week: boolean;
  /** Set when the decision can be made from the bell (a shared four-eyes request, lib/inboxApprovals.ts); the others open their record. */
  approvalId?: string;
  /** My tasks' kind when it is not a generic approval (a policy approval), and its due day (YYYY-MM-DD) when it has one. */
  kind?: ActionItem["kind"]; due?: string;
}

/** Workspace decisions waiting for this person: the shared four-eyes requests they may decide, then (demo) the policy approvals in the
 *  approvals queue they may decide (owner decision 2026-12-06, item 7: opened on the policy, where it is read before it is decided) and the
 *  reviews their role may decide. */
export function decisionsFor(role: string): Decision[] {
  const me = roleOf(role).person;
  const fourEyes: Decision[] = inlineApprovalsFor(role).map((a) => {
    const mod = inlineHome(a.kind) ?? "work"; const left = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 3600_000));
    return { id: a.id, title: a.title, detail: `${a.id}, requested by ${a.requestedBy}, ${left} h left`, sev: "Medium", path: `/ws/${mod}`, mod, overdue: false, week: false, approvalId: a.id };
  });
  const policies: Decision[] = API_ON ? [] : policyApprovalsFor(role).map(({ a, policyId, onBehalfOf }) => {
    const left = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 3600_000));
    return { id: a.id, title: a.title, detail: `${a.id}, submitted by ${a.requestedBy}${onBehalfOf ? `, on behalf of ${onBehalfOf} (delegation)` : ""}, ${left} h left`, sev: "Medium",
      path: `/ws/policies/${encodeURIComponent(policyId)}`, mod: "policies", overdue: false, week: true, kind: "policy-approve", due: new Date(a.expiresAt - 1).toISOString().slice(0, 10) };
  });
  const demo: Decision[] = API_ON ? [] : WORK_REVIEWS
    .filter((r) => modAllowed(role, "ws", r.mod) && hasRole(role, ...r.roles) && !isSamePerson(me, r.by))
    .map((r) => ({ id: r.id, title: r.t, detail: r.m, sev: r.sev, path: r.path, mod: r.mod, overdue: r.overdue, week: r.week }));
  return [...fourEyes, ...policies, ...demo];
}

/** Demo: the open issues this person owns ("O. Hart" is Owen Hart). Production lists them from the server (My Work). */
export const assignedIssues = (role: string): any[] => {
  const me = roleOf(role).person;
  return API_ON ? [] : DATA.issues.filter((i) => i.status !== "Closed" && isSamePerson(i.owner, me));
};

const dayPlus = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** The demonstration's due texts ("Overdue 7d", "Due 12d", "Due 30 Oct 2026") as a day. */
function demoDue(v: unknown): string | null {
  const s = String(v ?? ""); let m = /^Overdue (\d+)d/.exec(s); if (m) return dayPlus(-Number(m[1]));
  m = /^Due (\d+)d/.exec(s); if (m) return dayPlus(Number(m[1]));
  const t = Date.parse(s.replace(/^Due /, "")); return Number.isNaN(t) ? null : new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
/** Progress notes as My Work shows them. */
const notesOf = (ns: unknown): OwnedNote[] => (Array.isArray(ns) ? ns : []).map((x: any) => ({ at: Number(x.at), by: String(x.by ?? ""), text: String(x.text ?? "") }));
/** The issue's closure proposal while it waits for a verifier (read only: an expired one is swept by the next change, not while a screen renders). */
function closureOf(i: any, me: string): OwnedIssue["closure"] {
  const a = i.closure ? getApproval(String(i.closure.approvalId)) : undefined;
  if (!a || a.status !== "Pending" || a.expiresAt <= Date.now()) return null;
  return { by: String(i.closure.by), at: String(i.closure.at), note: String(i.closure.note), mine: isSamePerson(i.closure.by, me) };
}
const demoPerson = (role: string, me: string, can: (mod: string) => boolean): WorkPerson => ({ role, can, is: (r, k) => !!r?.[k] && isSamePerson(String(r[k]).split(",")[0], me),
  among: (r, k) => ((r?.[`${k}s`] ?? []) as (string | { name: string })[]).some((x) => isSamePerson(typeof x === "string" ? x : x.name, me)) });
/** What else was given to the person or waits for their decision, as the server lists it (lib/workItems.ts). The demonstration has no review of
 *  a commitment, so none is listed. */
function moreWork(role: string, me: string, can: (mod: string) => boolean): ActionItem[] {
  const p = demoPerson(role, me, can);
  return [...DATA.ai.flatMap((a) => aiWork(p, a)), ...answersWork(ANSWER_LIB.filter((x) => answerToVerify(p, x)).length),
    ...DATA.questionnaires.flatMap((q) => questionnaireWork(p, q, demoDue(q.due), !!q.pendingSend)),
    ...DATA.evidence.flatMap((e) => rejectedEvidenceWork(p, e, ((DATA as any).evidenceRequests ?? []).some((q: any) => (e.requestIds ?? []).includes(q.id) && q.status === "Rejected" && isSamePerson(q.assignee, me))))];
}
/** WS9: everything waiting for this person (production: the server's; the demonstration: from the demo lists). Empty for a role without My Work. */
export function actionableFor(role: string): Actionable {
  if (!modAllowed(role, "ws", "work")) return EMPTY_ACTIONABLE;
  if (API_ON) return wsMeta.get().actionable ?? EMPTY_ACTIONABLE;
  const me = roleOf(role).person; const today = dayPlus(0); const tasks: ActionItem[] = [];
  // GAP-028/GAP-045 (owner decision 2026-12-06): what the person owns in a module their role cannot open, for the owner path (as server/ws/insight.ts)
  const owned: Owned = { issues: [], actions: [], ai: [] };
  const opens = (mod: string) => modAllowed(role, "ws", mod);
  for (const i of assignedIssues(role)) {
    const own = opens("issues") ? undefined : `issue:${i.id}`;
    tasks.push({ id: `issue:${i.id}`, kind: "issue", title: `${i.id} ${i.title}`, detail: `${i.sev} severity, ${i.status}`, path: own ? null : `/ws/issues/${encodeURIComponent(i.id)}`, due: demoDue(i.due), decision: false, sev: i.sev === "Low" ? "Low" : i.sev === "Medium" ? "Medium" : "High", ...(own ? { own } : {}) });
    if (own) owned.issues.push({ id: i.id, title: String(i.title), sev: String(i.sev), status: String(i.status), dueDate: demoDue(i.due) ?? "", notes: notesOf(i.notes), closure: closureOf(i, me), ...(i.rejected ? { rejected: i.rejected } : {}) });
  }
  for (const r of DATA.risks as any[]) if (r.status !== "Closed") (r.actions ?? []).forEach((a: any, n: number) => {
    if (!isSamePerson(a.owner, me) || a.done || a.cancelled) return;
    const own = opens("risk") ? undefined : `action:${r.id}:${n}`;
    tasks.push({ id: `action:${r.id}:${n}`, kind: "action", title: String(a.text), detail: `Treatment action, ${r.id}`, path: own ? null : `/ws/risk/${r.id}`, due: a.due || null, decision: false, ...(own ? { own } : {}) });
    if (own) owned.actions.push({ riskId: r.id, n, text: String(a.text), due: String(a.due ?? ""), notes: notesOf(a.notes) });
  });
  // the reviews that are due on the risks the person owns, by the rating's cadence (lib/riskReview.ts); recorded from here when their role does not open Risk
  for (const r of DATA.risks as any[]) {
    if (!isSamePerson(r.owner, me) || r.pendingAcceptance) continue;
    const band = rband(sCur(r)).name; const due = riskReviewDue(r.reviewed, band, {}); if (!riskReviewIsDue(r, due, today)) continue;
    const own = opens("risk") ? undefined : `review:${r.id}`; if (own) (owned.reviews ??= []).push({ id: r.id, title: String(r.title), band, reviewed: String(r.reviewed) });
    tasks.push({ id: `risk-due:${r.id}`, kind: "risk-due", title: `Review risk ${r.id} ${r.title}`, detail: `Last reviewed ${r.reviewed}`, path: own ? null : `/ws/risk/${encodeURIComponent(r.id)}`, due, decision: false, sev: "Medium", ...(own ? { own } : {}) });
  }
  // as the server lists them (server/ws/insight.ts), with the same rule functions: a risk submitted for approval that this person may approve
  // (riskDecideBlock: a role that approves risks, not its last editor or submitter), and the owner's follow-ups (changes requested, an
  // acceptance that ran out)
  const base = role.replace(/\d+$/, "");
  if (opens("risk")) for (const r of DATA.risks as any[]) {
    if (r.review === "Submitted" && r.status !== "Closed" && !riskDecideBlock({ role: base, review: r.review, isEditorOrSubmitter: isSamePerson(r.lastEditedBy, me) || isSamePerson(r.submittedBy, me), approve: true }))
      tasks.push({ id: `risk-review:${r.id}`, kind: "risk-review", title: `Approve risk ${r.id} ${r.title}`, detail: `Risk review, submitted by ${r.submittedBy || "a colleague"}`, path: `/ws/risk/${r.id}`, due: null, decision: true, sev: "Medium" });
    if (isSamePerson(r.owner, me) && r.review === "Changes requested") tasks.push({ id: `risk-update:${r.id}`, kind: "risk-followup", title: `Update risk ${r.id} ${r.title}`, detail: "Changes were requested", path: `/ws/risk/${r.id}`, due: null, decision: false, sev: "Medium" });
    if (isSamePerson(r.owner, me) && r.acceptance?.until && r.acceptance.until < today) tasks.push({ id: `risk-accept:${r.id}`, kind: "risk-followup", title: `Review risk ${r.id}: acceptance expired`, detail: `Accepted until ${r.acceptance.until}`, path: `/ws/risk/${r.id}`, due: r.acceptance.until, decision: false, sev: "High" });
  }
  // BP-025, as the server: overdue vendor reassessments, for the company admins and whoever requested the vendor
  if (opens("vendors")) for (const v of DATA.vendors as any[]) {
    const due = /^Overdue/.test(String(v.due ?? "")) ? demoDue(v.due) : null;
    if (!due || v.gate === "Blocked" || !(base === "admin" || (v.requestedBy && isSamePerson(v.requestedBy, me)))) continue;
    tasks.push({ id: `vendor-review:${v.id ?? v.name}`, kind: "vendor-review", title: `Reassess vendor ${v.name}`, detail: `${v.tier} tier, reassessment overdue`, path: v.id ? `/ws/vendors/${encodeURIComponent(v.id)}` : "/ws/vendors", due, decision: false, sev: tierWeight(v.tier) >= 3 ? "High" : "Medium" });
  }
  // as the server: open items of an engagement's request list asked from the person, until they are received
  for (const a of DATA.audits as any[]) if (a.stage !== "Complete") for (const p of (a.pbc ?? []) as any[]) if (p.status !== "Received" && isSamePerson(p.owner, me))
    tasks.push({ id: `audit-item:${a.id}:${p.id}`, kind: "audit-item", ...auditItemTask(p, a, !!p.by && isSamePerson(p.by, me)), path: opens("audits") ? `/ws/audits/${encodeURIComponent(a.id)}` : null, due: null, decision: false });
  // as the server: requests for a new vendor, for the people who may decide them; one whose approval was started is listed as that request
  const asks = VENDOR_REQS as (VendorRequestFacts & { pendingApproval?: string })[]; const running = (id?: string) => !!id && getApproval(id)?.status === "Pending";
  for (const q of asks) if ((q.status ?? "Pending") === "Pending" && decidesVendorRequest(base, isSamePerson(requesterOf(q.requester), me)) && !running(q.pendingApproval)) tasks.push(vendorRequestTask(q));
  // access requests waiting for their first decision, each on its own (accessDecideBlock: an admin or owner, not the requester, not the beneficiary)
  if (opens("access")) for (const q of ACCESS_REQUESTS) {
    if (q.status !== "Pending" || (q.stage ?? "") !== "" || accessDecideBlock({ role: base, isRequester: isSamePerson(String(q.requester || q.user), me), isBeneficiary: isSamePerson(q.user, me), isFirstApprover: false })) continue;
    tasks.push({ id: `access:${q.id}`, kind: "access-request", title: `Decide access: ${q.user} → ${q.system}`, detail: `Access request ${q.id}, requested by ${String(q.requester || q.user)}`, path: "/ws/access/requests", due: null, decision: true, sev: "Low" });
  }
  tasks.push(...moreWork(base, me, opens));
  // GAP-045: the AI systems the person owns when their role cannot open AI governance; open signals are a task to triage
  if (!opens("ai")) for (const a of DATA.ai as any[]) {
    if (!isSamePerson(a.owner, me) || a.status === "Archived") continue;
    const open = aiSignalsOf(a).map((s, k) => ({ s, k })).filter((x) => x.s.status === "Open");
    owned.ai.push({ id: a.id, name: String(a.name), purpose: String(a.purpose ?? ""), basis: String(a.basis ?? ""), status: String(a.status),
      signals: open.map(({ s, k }) => ({ id: demoSignalId(s, k), at: s.at, sev: s.sev, source: s.source, text: s.text, rec: s.rec ?? "" })) });
    if (open.length) tasks.push({ id: `ai-signal:${a.id}`, kind: "ai-signal", title: `Triage ${open.length} ${open.length === 1 ? "signal" : "signals"}: ${a.id} ${a.name}`, detail: "AI system you own",
      path: null, due: null, decision: false, sev: open.some((x) => x.s.sev === "Alert") ? "High" : "Medium", own: `ai:${a.id}` });
  }
  // the four-eyes requests of the workspace's own kinds (Board evidence, risk import, issue closure, evidence deletion, control exception,
  // emergency policy change, member MFA reset, offboarding, access second approval), as the server lists them (FOUR_EYES_DECIDED_IN): for
  // anyone who opens the deciding module and may decide the request now (approvalBlock: role, not the requester, not in `forbid`, not
  // already voted; the access second approval never to its first approver). Kinds the bell decides inline are listed by decisionsFor.
  if (getActor().roleId === role) for (const a of approvals.get().list) {
    const mod = FOUR_EYES_DECIDED_IN[a.kind];
    if (!mod || inlineHome(a.kind) || a.domain !== "ws" || a.status !== "Pending" || a.expiresAt <= Date.now() || !opens(mod) || whyCannotApprove(a) !== null || demoRequestHidden(role, a)) continue;
    if (a.kind === "access-request" && a.payload?.firstApprover && isSamePerson(String(a.payload.firstApprover), me)) continue;
    tasks.push({ id: `approval:${a.id}`, kind: a.kind === "access-request" ? "access-request" : "approval", title: a.title, detail: `Requested by ${a.requestedBy}`,
      path: fourEyesPath(a.kind, mod, a.subject, a.payload), due: new Date(a.expiresAt - 1).toISOString().slice(0, 10), decision: true, sev: "Medium" });
  }
  // as the server: what the incidents this person sees ask of them (lib/incidentWork.ts), and the state of the ones they reported, below the list
  const incidents = demoIncidentWork(role, (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 10)); tasks.push(...incidents.tasks);
  for (const d of decisionsFor(role)) tasks.push({ id: `approval:${d.id}`, kind: d.kind ?? (d.mod === "access" ? "access-request" : "approval"), title: d.title, detail: d.detail, path: d.path, due: d.due ?? (d.overdue ? dayPlus(-1) : d.week ? dayPlus(3) : null), decision: true, sev: d.sev === "High" ? "High" : d.sev === "Low" ? "Low" : "Medium" });
  // as the server: an emergency change in force although it was rejected or ran out, for every company admin until one of them decides, and the
  // draft of its normal approval, for the policy's owner until they submit it
  if (opens("policies")) for (const p of DATA.policies as any[]) {
    if (!waitsForOwner(unapprovedInForce<any>(p.versions, p.exceptions) ?? ({} as any))) tasks.push(...returnedPolicyWork(demoPerson(base, me, opens), p, (p.versions ?? []).find((v: any) => ["Draft", "In review", "Approved"].includes(v.status))));
    const u = unapprovedInForce<any>(p.versions, p.exceptions); if (!u) continue;
    if (waitsForOwner(u) && !policySubmitBlock(base, isSamePerson(p.owner, me), p.owner, u.working.status)) tasks.push({ id: `policy-submit:${p.id}`, kind: "policy-submit", title: `Submit ${u.working.name} v${u.working.ver} for review`, detail: `${unapprovedText(u)}.`,
      path: `/ws/policies/${encodeURIComponent(p.id)}`, due: null, decision: false, sev: "High" });
    if (!u.underWay && !policyUnapprovedBlock(base)) tasks.push({ id: `policy-unapproved:${p.id}`, kind: "policy-unapproved", title: `Decide on ${u.version.name} v${u.version.ver}: in force without an approval`, detail: `${unapprovedText(u)}. ${startedText(u)}`.trim(),
      path: `/ws/policies/${encodeURIComponent(p.id)}`, due: null, decision: true, sev: "High" });
  }
  const acks: AckItem[] = []; const acknowledges = opens("me"); // GAP-018, as the server: a Billing admin opens My Work without My Account
  for (const t of tasksFor(role, me)) {
    if (t.kind === "Acknowledge") { if (acknowledges && t.ack && !ackOf(me, t.ack)) acks.push({ id: t.id, policyId: t.ack, title: t.title, ver: "" }); continue; }
    tasks.push({ id: `policy-review:${t.id}`, kind: "policy-review", title: t.title, detail: t.detail, path: t.policyId ? `/ws/policies/${encodeURIComponent(t.policyId)}` : null, due: demoDue(t.due), decision: false });
  }
  for (const x of ((DATA as any).evidenceRequests ?? []) as { id: string; title: string; assignee: string; requester: string; status: ErStatus; dueAt: number; due: string }[]) {
    const st = erStatusNow(x, Date.now());
    if (isSamePerson(x.assignee, me) && (st === "Open" || st === "Rejected" || st === "Overdue")) tasks.push({ id: `er:${x.id}`, kind: "evidence-request", title: x.title, detail: `${x.id}, requested by ${x.requester}${st === "Rejected" ? "; returned with a reason" : ""}`, path: `/ws/work/${x.id}`, due: x.due, decision: false });
  }
  if (modAllowed(role, "ws", "evidence") && hasRole(role, "admin", "owner")) for (const e of DATA.evidence as any[]) {
    if (!e.reviewer?.name || !isSamePerson(e.reviewer.name, me) || (e.review?.status ?? "Pending review") !== "Pending review") continue;
    const contributors = [e.by, ...(e.history ?? []).map((h: any) => h.by), ...(e.attachments ?? []).map((f: any) => f.by)];
    if (contributors.some((c) => isSamePerson(c, me))) continue;
    if (((DATA as any).evidenceRequests ?? []).some((q: any) => (e.requestIds ?? []).includes(q.id) && isSamePerson(q.assignee, me))) continue;
    tasks.push({ id: `review:${e.id}`, kind: "evidence-review", title: `Review evidence ${e.id} ${e.name}`, detail: `v${e.ver}, collected by ${e.by}`, path: `/ws/evidence/${encodeURIComponent(e.id)}`, due: null, decision: true, sev: "Medium" });
  }
  // phase 3c-1c: flagged exports a company admin may decide (never their own; as the server's list)
  if (hasRole(role, "admin")) for (const m of joinRequests()) if (m.status === "Pending" && !isSamePerson(m.name, me)) tasks.push(joinTask(m));
  if (modAllowed(role, "ws", "team")) for (const f of demoFlagTasks(role)) tasks.push({ id: `export-flag:${f.id}`, kind: "approval", title: f.title, detail: f.detail, path: "/ws/team/exports", due: null, decision: true, sev: "High" });
  // phase 4c: evidence for an external auditor's request with no reviewer yet, or one whose access is suspended: a company admin assigns one (as the server's list)
  if (modAllowed(role, "ws", "evidence") && hasRole(role, "admin")) {
    const byAuditor = new Set(((DATA as any).evidenceRequests ?? []).filter((q: any) => q.byAuditor).map((q: any) => q.id));
    if (byAuditor.size) for (const e of DATA.evidence as any[]) {
      if ((e.reviewer?.name && !demoSuspended(e.reviewer.name)) || (e.review?.status ?? "Pending review") !== "Pending review" || !(e.requestIds ?? []).some((id: string) => byAuditor.has(id))) continue;
      tasks.push({ id: `assign-reviewer:${e.id}`, kind: "evidence-review", title: `Assign a reviewer: evidence ${e.id} ${e.name}`, detail: `v${e.ver}, for an external auditor's evidence request; collected by ${e.by}`, path: `/ws/evidence/${encodeURIComponent(e.id)}`, due: null, decision: false, sev: "Medium" });
    }
  }
  const vendorRequests = ownVendorRequests([...VENDOR_REQS_DECIDED, ...asks.slice().reverse()].filter((q) => isSamePerson(requesterOf(q.requester), me)));
  const asked = (ACCESS_REQUESTS as (AccessRequestFacts & { requester?: string })[]).filter((q) => isSamePerson(String(q.requester || q.user), me));
  const accessRequests = ownAccessRequests(asked.slice().reverse().map((q) => ({ ...q, own: isSamePerson(q.user, me) })));
  return { ...actionable(tasks, acks, today), owned, vendorRequests, accessRequests, incidentReports: incidents.reports };
}
/** How many decisions are waiting for this person (the header pill and My Work's "Decisions waiting"). */
export function approvalsWaiting(role: string): number { return actionableFor(role).counts.decisions; }
/** My Work's badge (sidebar and phone tab bar): open tasks plus policies to acknowledge. */
export function myWorkCount(role: string): number { return actionableFor(role).counts.badge; }
