/* Server-only. My Work and Overview on the server (production programme group 3; inventory group 3, sections 3 and 4).
   My Work: what is really assigned to the signed-in person (issues they own, risk treatment actions given to them, risks they own that need
   attention) and the decisions waiting for them (policies they are the named approver of, issue closures, risk approvals, Board evidence,
   imports, external report distribution, access requests; phase 3c-1c: flagged exports, for company admins), each with where to open it.
   Low batch 4b (GAP-028, GAP-045): what they own in a module their role cannot open (issues, treatment actions, AI systems) comes with
   `owned`, only the fields the owner path (owned.ts) needs, and its tasks carry `own` instead of a path. A vendor request from My Work is stored for the
   Vendors module (group 4) with length limits. Overview: every role with the Overview sees the company's posture figures, but only the detail
   of modules it may open. The posture of a module the person cannot open comes as figures only (scores and statuses without titles, owners
   or text), so a person never sees a risk, issue or control they could not open. */
import { aiWork, answerToVerify, answersWork, commitmentWork, questionnaireWork, rejectedEvidenceWork, serverPerson } from "@/lib/workItems";
import type { Where } from "./fields";
import type { Commitment } from "./commitments";
import type { Answer, Questionnaire } from "./questionnaires";
import { decidesByDuty, dutiesOf, isDuty } from "@/lib/duties";
import { settingOf, type SettingValue } from "@/lib/governance";
import { BREACH_SETTING, breachSettingOf, currentDecision, type DutyMember } from "@/lib/incidentDecision";
import { BREACH_KIND, CLOSE_KIND, INCIDENT_APPROVALS, RULE_KIND } from "@/lib/incidentKinds";
import { noticesOf } from "@/lib/incidentRules";
import { ownReports } from "@/lib/incidentSteps";
import { INCIDENT_DECISION_KIND, INCIDENT_EVENT_KIND, INCIDENT_FINAL, INCIDENT_KIND, INCIDENT_NOTICE_KIND, asIncident, incPathFor, incidentScope, type IncidentDecision, type IncidentEvent, type IncidentNotice } from "@/lib/incidents";
import { askedAgain, incidentWork } from "@/lib/incidentWork";
import { hiddenRequests } from "./incidentRequests";
import { sweepIncidents } from "./incidents";
import { logFailure } from "../errors";
import { approvalBlock } from "@/lib/rules";
import { VENDOR_TIER_LIST, tierWeight } from "@/lib/vendorPolicy";
import { FOUR_EYES_DECIDED_IN, accessDecideBlock, evidenceReviewBlock, RISK_APPETITE_SCORE, auditItemTask, manageAuditBlock, isoDayOf, issueDueText, localDayOf, riskDecideBlock, riskStatusNow, roleBlock, testSignoffBlock } from "@/lib/rulesWs";
import { requestPath, TEAM_REQUESTS } from "@/lib/requestPath";
import { riskReviewDue, riskReviewIsDue } from "@/lib/riskReview";
import { bandOf, curScore } from "./fields";
import { actionable, joinTask, type AckItem, type ActionItem, type Actionable, type Owned, type OwnedNote } from "@/lib/actionable";
import { erStatusNow } from "@/lib/evidenceRequests";
import type { Deps } from "../types";
import { MEMBER_LIST_MAX, type ApprovalRow } from "../directory";
import { withoutArchived, type Control, type FwCustom, type FwState, type Test } from "./assurance";
import { LIB_FRAMEWORKS } from "./catalogue";
import { appetiteOf } from "@/lib/governance";
import { BOARD_PACK, BOARD_PACK_ITEMS, boardLeft, boardRows, listedIssues, type BoardPackItems } from "@/lib/reportPacks";
import { packCheck, packDone } from "./packs";
import { ownAccessRequests } from "@/lib/accessRequests";
import { decidesVendorRequest, ownVendorRequests, VENDOR_REQUESTS_PATH, vendorRequestNotice, vendorRequestTask } from "@/lib/vendorRequests";
import { asMember, governanceIn, invalid, membersOf, modAllowed, nameTakenIn, ok, opensRequest, readsModule, refuse, txt, wsRoute, type WsHelpers, baseOf } from "./common";
import { pendingClosureOf, type Issue, type ProgressNote } from "./issues";
import { acceptanceDecision, isAcceptanceKind, type Risk } from "./risk";
import type { AccessRequest } from "./access";
import { vendorDueText, type Vendor } from "./vendors";
import type { Audit } from "./audits";
import type { AiSystem } from "./ai";
import type { Actor, Rec, WsTx } from "./store";
import type { Evidence } from "./evidence";
import { requestsOfEvidence, type EvidenceRequest } from "./evidenceRequests";
import { actsAs } from "./delegation";
import { fourEyesKinds, fourEyesMod, pendingOf } from "./foureyes";
import { requestView } from "./requestFacts";
import { acknowledgesPolicies, policyDeciders, policyWorkOf } from "./policies";
import { EXPORT_FLAG_KIND, type ExportFlag } from "@/lib/exportFlags";
import { FLAGS_PAGE } from "./exportFlags";

export interface VendorRequest { id: string; name: string; cat: string; reason: string; requester: string; requesterId: string; data: boolean; crit: string; at: string; status: "Pending" | "Approved" | "Rejected"; /** why it was declined */ decisionReason?: string }
const CRITS: readonly string[] = VENDOR_TIER_LIST; // owner decision of 2026-12-06: four tiers
/** The four-eyes kinds of the workspace's own approval tables (lib/rulesWs, shared with the demonstration) and where each opens. */
const DECIDED_IN = FOUR_EYES_DECIDED_IN;
const dayOfMs = (ms: number, tz?: string) => localDayOf(ms, tz);
/** Progress notes as My Work shows them (no member ids). */
const notesOf = (ns: ProgressNote[] | undefined): OwnedNote[] => (ns ?? []).map((x) => ({ at: x.at, by: x.by, text: x.text }));

/** WS9 (decision D12): everything waiting for this person, decided here once for every display (lib/actionable.ts). `team` is the company's
 *  Team & Rules approvals, read before the unit of work (connGuard.ts): [] for anyone but a company admin. `active`: the
 *  ids of the active members, read then too, for a company admin (empty for anyone else). `gov`: the company's governance settings, read then
 *  too, which a risk acceptance is decided by. `managers`: the active members who manage audits, who record an audit's item as received.
 *  `policyIds`: who approves policies (policies.ts policyDeciders). `joins`: the people who asked to join, read then too, for a company admin.
 *  `duty`: the active members with their duties in force, who decide whether an incident is a breach (lib/incidentDecision.ts breachDeciders). */
export async function actionableFor(t: WsTx, me: Actor, team: ApprovalRow[], active: ReadonlySet<string>, gov: Record<string, SettingValue>, managers: ReadonlySet<string>, policyIds: readonly string[], joins: readonly { id: string; name: string; requestedAt: number }[] = [], duty: readonly DutyMember[] = []): Promise<Actionable> {
  const today = localDayOf(t.now, me.tz); const role = me.role; const tasks: ActionItem[] = [];
  const can = (mod: string) => modAllowed(role, mod);
  // GAP-028/GAP-045: what the person owns in a module their role cannot open, for the owner path from My Work (only what it needs)
  const owned: Owned = { issues: [], actions: [], ai: [] };
  // issues assigned to the person
  for (const { data: i } of await t.list<Issue>("issue")) if (i.ownerId === me.id && i.status !== "Closed") {
    const own = can("issues") ? undefined : `issue:${i.id}`;
    tasks.push({ id: `issue:${i.id}`, kind: "issue", title: `${i.id} ${i.title}`, detail: `${i.sev} severity, ${i.status}`, path: can("issues") ? `/ws/issues/${i.id}` : null, due: i.dueDate || null, decision: false, sev: i.sev === "Critical" || i.sev === "High" ? "High" : i.sev === "Low" ? "Low" : "Medium", ...(own ? { own } : {}) });
    if (own) {
      const p = await pendingClosureOf(t, i);
      owned.issues.push({ id: i.id, title: i.title, sev: i.sev, status: i.status, dueDate: i.dueDate, notes: notesOf(i.notes), closure: p && i.closure ? { by: i.closure.by, at: i.closure.at, note: i.closure.note, mine: i.closure.byId === me.id } : null, ...(i.rejected ? { rejected: { by: i.rejected.by, at: i.rejected.at, note: i.rejected.note } } : {}) });
    }
  }
  // open risk treatment actions, risk reviews the person decides, and the risk follow-ups they own
  const risks = (await t.list<Risk>("risk")).map((x) => x.data);
  for (const r of risks) {
    if (r.status !== "Closed") (r.actions ?? []).forEach((a, n) => { if (a.ownerId === me.id && !a.done && !a.cancelled) {
      const own = can("risk") ? undefined : `action:${r.id}:${n}`;
      tasks.push({ id: `action:${r.id}:${n}`, kind: "action", title: a.text, detail: `Treatment action${can("risk") ? `, ${r.id} ${r.title}` : `, ${r.id}`}`, path: can("risk") ? `/ws/risk/${r.id}` : null, due: a.due || null, decision: false, ...(own ? { own } : {}) });
      if (own) owned.actions.push({ riskId: r.id, n, text: a.text, due: a.due, notes: notesOf(a.notes) });
    } });
    const due = r.ownerId === me.id && !r.pendingAcceptance ? riskReviewDue(r.reviewed, bandOf(curScore(r as unknown as Record<string, unknown>)), gov) : null;
    if (riskReviewIsDue(r, due, today)) {
      const own = can("risk") ? undefined : `review:${r.id}`; if (own) (owned.reviews ??= []).push({ id: r.id, title: r.title, band: bandOf(curScore(r as unknown as Record<string, unknown>)), reviewed: r.reviewed });
      tasks.push({ id: `risk-due:${r.id}`, kind: "risk-due", title: `Review risk ${r.id} ${r.title}`, detail: `Last reviewed ${r.reviewed}`, path: own ? null : `/ws/risk/${encodeURIComponent(r.id)}`, due, decision: false, sev: "Medium", ...(own ? { own } : {}) });
    }
    if (!can("risk")) continue;
    if (r.review === "Submitted" && r.status !== "Closed" && !riskDecideBlock({ role, review: r.review, isEditorOrSubmitter: r.lastEditedById === me.id || r.submittedById === me.id, approve: true }))
      tasks.push({ id: `risk-review:${r.id}`, kind: "risk-review", title: `Approve risk ${r.id} ${r.title}`, detail: `Risk review, submitted by ${r.submittedBy ?? "a colleague"}`, path: `/ws/risk/${r.id}`, due: null, decision: true, sev: "Medium" });
    if (r.ownerId === me.id && r.review === "Changes requested") tasks.push({ id: `risk-update:${r.id}`, kind: "risk-followup", title: `Update risk ${r.id} ${r.title}`, detail: "Changes were requested", path: `/ws/risk/${r.id}`, due: null, decision: false, sev: "Medium" });
    if (r.ownerId === me.id && r.acceptance && r.acceptance.until < today) tasks.push({ id: `risk-accept:${r.id}`, kind: "risk-followup", title: `Review risk ${r.id}: acceptance expired`, detail: `Accepted until ${r.acceptance.until}`, path: `/ws/risk/${r.id}`, due: r.acceptance.until, decision: false, sev: "High" });
  }
  // BP-025: vendors whose reassessment is overdue, for the company admins and whoever requested the vendor (the people the scheduler tells)
  if (can("vendors")) await t.scan<Vendor>("vendor", {}, (b) => {
    for (const { data: v } of b) if (v.gate !== "Blocked" && /^\d{4}-\d{2}-\d{2}$/.test(v.nextReview) && v.nextReview < today && (role === "admin" || v.requestedById === me.id))
      tasks.push({ id: `vendor-review:${v.id}`, kind: "vendor-review", title: `Reassess vendor ${v.id} ${v.name}`, detail: `${v.tier} tier, reassessment overdue`, path: `/ws/vendors/${encodeURIComponent(v.id)}`, due: v.nextReview, decision: false, sev: tierWeight(v.tier) >= 3 ? "High" : "Medium" });
  }, { batch: 500 });
  // a Pass that waits for sign-off, for everyone who may sign it off (testSignoffBlock, the decision's own rule)
  if (can("controls")) {
    const held: Test[] = []; await t.scan<Test>("test", { pending: true }, (b) => { held.push(...b.map((x) => x.data)); }, { batch: 500 });
    const covered = new Map((await t.getMany<Control>("control", [...new Set(held.flatMap((x) => x.controls))])).map((c) => [c.id, c.data]));
    for (const x of held) {
      const cs = x.controls.flatMap((id) => covered.get(id) ?? []); if (cs.length && cs.every((c) => c.archived)) continue;
      if (testSignoffBlock(role, x.pending!.byId === me.id, cs.filter((c) => c.ownerId === me.id).map((c) => c.id))) continue;
      tasks.push({ id: `test-signoff:${x.id}`, kind: "test-signoff", title: `Sign off test ${x.id} ${x.name}`, detail: `Pass recorded by ${x.pending!.by} on ${x.pending!.at.slice(0, 10)}`, path: `/ws/controls/test/${encodeURIComponent(x.id)}`, due: null, decision: true, sev: "Medium" });
    }
  }
  // open items of an engagement's request list asked from the person, until they are received
  if (role !== "auditor") for (const { data: a } of await t.list<Audit>("audit")) if (a.stage !== "Complete") for (const p of a.pbc ?? []) if (p.ownerId === me.id && p.status !== "Received")
    tasks.push({ id: `audit-item:${a.id}:${p.id}`, kind: "audit-item", ...auditItemTask(p.byId && managers.has(p.byId) ? p : { ...p, by: undefined }, a, p.byId === me.id && managers.has(me.id)), path: can("audits") ? `/ws/audits/${encodeURIComponent(a.id)}` : null, due: null, decision: false });
  // four-eyes requests the person may decide now (as the named approver's live delegate too), each on its own
  const kinds = [...new Set([...Object.keys(DECIDED_IN), ...fourEyesKinds()])];
  const waiting = await pendingOf(t, kinds); // every open request (paging phase 1c), not only those among the newest 200
  const asked = new Map((await t.getMany<Risk>("risk", waiting.filter((a) => isAcceptanceKind(a.kind)).map((a) => String(a.payload.riskId ?? "")))).map((x) => [x.id, x.data])); // the risks they name, by id: the list above stops at its limit
  const hidden = await hiddenRequests(t, { id: me.id, role, duties: me.duties ?? [] }, me.tier ?? "standard", waiting); // about incidents: only to people who see the incident and may decide it
  for (const a of waiting) {
    if (hidden.has(a.id)) continue;
    const mod = fourEyesMod(a.kind) ?? DECIDED_IN[a.kind]; if (!mod || !opensRequest(me, mod, a)) continue;
    if (approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now)) continue;
    if (a.kind === "access-request" && a.payload.firstApproverId === me.id) continue;
    if (isDuty(a.payload.authority) && !(me.duties ?? []).includes(a.payload.authority)) continue; // gap G4: the acceptance authority the company set
    // a risk acceptance follows its own rule too (the risk's owner, last editor and submitter as they are now); rejecting needs less than approving
    let approveBlock: string | null = null;
    if (isAcceptanceKind(a.kind)) {
      const r = asked.get(String(a.payload.riskId ?? "")); if (!r || r.pendingAcceptance?.approvalId !== a.id) continue;
      const may = acceptanceDecision(me, r, a, gov, t.now); if (may.reject) continue; approveBlock = may.approve;
    }
    const named = a.payload.approverId ? String(a.payload.approverId) : null;
    const as = named ? await actsAs(t, me, named, { requestedBy: a.requestedBy, forbid: a.forbid }) : { ok: true, onBehalfOf: null };
    if (named && a.needs < 2 && !as.ok) continue; // only the named approver (or their delegate) decides it
    // BP-003: a Compliance Lead (or a Risk Committee member, for the committee's acceptances) decides it here, on the request and the facts of its record, when their role does not open the module or the
    // module's own screen offers the decision to other roles only
    const byDuty = decidesByDuty(role, me.duties ?? [], me.tier ?? "standard", a.kind, a.approverRoles) && !(can(mod) && a.approverRoles.includes(role));
    const page = INCIDENT_APPROVALS.includes(a.kind) && a.kind !== RULE_KIND ? incPathFor(role, a.subject ?? "") : null; // an incident is read in full before it is decided: a Compliance Lead who is named on it reads it under My Work
    const own = byDuty && !page ? `request:${a.id}` : undefined; if (own) (owned.requests ??= []).push(await requestView(t, a, approveBlock));
    tasks.push({ id: `approval:${a.id}`, kind: a.kind === "access-request" ? "access-request" : "approval", title: a.title, detail: `Requested by ${a.requestedByName}${as.onBehalfOf ? `; on behalf of ${as.onBehalfOf} (delegation)` : ""}`,
      path: own ? null : page ?? requestPath(a.kind, mod, a.subject, a.payload), due: dayOfMs(a.expiresAt - 1, me.tz), decision: true, sev: "Medium", ...(own ? { own } : {}) });
  }
  // requests for a new vendor, for the people who may decide them (never the person who asked). A Critical one whose approval was started is
  // listed above as that request
  if (decidesVendorRequest(role, false)) {
    const started = new Set(waiting.filter((a) => a.kind === "vendor.request.critical" && a.expiresAt > t.now).map((a) => a.payload.reqId));
    for (const { data: q } of await all<VendorRequest>(t, "vendor-request", { status: "Pending" })) if (decidesVendorRequest(role, q.requesterId === me.id) && !started.has(q.id)) tasks.push(vendorRequestTask(q));
  }
  // access requests waiting for their first decision, each on its own
  if (can("access")) for (const { data: q } of await t.list<AccessRequest>("access-request")) {
    if (q.status !== "Pending" || q.stage !== "" || accessDecideBlock({ role, isRequester: q.requesterId === me.id, isBeneficiary: q.userId === me.id, isFirstApprover: false })) continue;
    tasks.push({ id: `access:${q.id}`, kind: "access-request", title: `Decide access: ${q.user} → ${q.system}`, detail: `Access request ${q.id}, requested by ${q.requester}`, path: "/ws/access/requests", due: null, decision: true, sev: "Low" });
  }
  // company approvals in Team & Rules (invitations and privileged role changes): company admins
  if (role === "admin" && can("team")) for (const a of team) {
    if (!a.kind.startsWith("team-") || a.status !== "Pending" || a.expiresAt <= t.now) continue;
    if (approvalBlock({ key: me.id, base: role }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now)) continue;
    tasks.push({ id: `team:${a.id}`, kind: "approval", title: a.title, detail: `Requested by ${a.requestedByName}`, path: TEAM_REQUESTS, due: dayOfMs(a.expiresAt - 1, me.tz), decision: true, sev: "Medium" });
  }
  if (role === "admin" && can("team")) for (const j of joins) if (j.id !== me.id) tasks.push(joinTask(j)); // decided in Team & Rules, Members (core.ts joinDecide)
  // phase 3c-1c: flagged exports waiting for a company admin's decision (never the person who asked; a blocked one needs no decision)
  if (role === "admin" && can("team")) for (const { data: f } of await t.list<ExportFlag>(EXPORT_FLAG_KIND)) {
    if (f.status !== "Pending" || f.requesterId === me.id) continue;
    tasks.push({ id: `export-flag:${f.id}`, kind: "approval", title: `Review flagged export ${f.id}: ${f.datasetLabel}`, detail: `${f.count} secret-looking value${f.count === 1 ? "" : "s"}; requested by ${f.requesterName}`,
      path: FLAGS_PAGE, due: null, decision: true, sev: "High" });
  }
  // policy versions to approve or publish (by delegation too), and the policies to acknowledge (a separate count). Owner decision 2026-12-06
  // (item 7): a version's approval is its request in the approvals queue, listed as that request (due the day it expires); one in review
  // without a request (from before) is listed from the version, as before
  const pol = await policyWorkOf(t, me, policyIds);
  for (const x of pol.decide) tasks.push({ id: x.requestId ? `approval:${x.requestId}` : `policy-${x.kind}:${x.id}`, kind: x.kind === "approve" ? "policy-approve" : "policy-publish", title: `${x.kind === "approve" ? "Approve" : "Publish"} ${x.name} v${x.ver}`,
    detail: x.kind === "approve" ? `You are the named approver${x.onBehalfOf ? ` (on behalf of ${x.onBehalfOf}, by delegation)` : ""}.${x.expiresAt ? " Open it, read it and decide before the request expires." : ""}` : "Approved and ready to publish.",
    path: `/ws/policies/${x.id}`, due: x.expiresAt ? dayOfMs(x.expiresAt - 1, me.tz) : null, decision: true, sev: "Medium" });
  // an emergency change in force although it was rejected or ran out: every company admin sees it until one of them decides,
  // and the policy's owner the draft of its normal approval until they submit it
  for (const x of pol.unapproved) tasks.push({ id: `policy-unapproved:${x.id}`, kind: "policy-unapproved", title: `Decide on ${x.name} v${x.ver}: in force without an approval`,
    detail: x.detail, path: `/ws/policies/${x.id}`, due: null, decision: true, sev: "High" });
  tasks.push(...pol.returned.filter((x) => !pol.submit.some((y) => x.id === `policy-submit:${y.id}`)));
  for (const x of pol.submit) tasks.push({ id: `policy-submit:${x.id}`, kind: "policy-submit", title: `Submit ${x.name} v${x.ver} for review`, detail: x.detail, path: `/ws/policies/${x.id}`, due: null, decision: false, sev: "High" });
  const acks: AckItem[] = acknowledgesPolicies(role) ? pol.acks.map((p) => ({ id: `ack-${p.id}`, policyId: p.id, title: `${p.name} v${p.ver}`, ver: p.ver })) : [];

  // WS4: evidence requests assigned to the person, waiting for them
  for (const { data: x } of await t.list<EvidenceRequest>("evidence-request")) {
    const st = erStatusNow(x, t.now);
    if (x.assigneeId === me.id && (st === "Open" || st === "Rejected" || st === "Overdue"))
      tasks.push({ id: `er:${x.id}`, kind: "evidence-request", title: x.title, detail: `${x.id}, requested by ${x.requester}${st === "Rejected" ? "; returned with a reason" : ""}`, path: `/ws/work/${x.id}`, due: x.due, decision: false });
  }
  // WS3: evidence reviews assigned to the person, which they may decide (not a contributor, not the assignee of a request it answers)
  if (can("evidence")) for (const { data: e } of await t.list<Evidence>("evidence")) {
    if (e.reviewer?.userId !== me.id || e.review.status !== "Pending review") continue;
    const contributors = new Set([e.byId, ...e.history.map((h) => h.byId), ...e.attachments.map((f) => f.byId)]);
    if (contributors.has(me.id) || evidenceReviewBlock(e.review.status, role, false)) continue;
    if ((await requestsOfEvidence(t, e)).some((q) => q.assigneeId === me.id)) continue;
    tasks.push({ id: `review:${e.id}`, kind: "evidence-review", title: `Review evidence ${e.id} ${e.name}`, detail: `v${e.ver}, collected by ${e.by}`, path: `/ws/evidence/${e.id}`, due: null, decision: true, sev: "Medium" });
  }
  // phase 4c: evidence an external auditor's request produced that nobody may review yet (the control's owner could not), or whose named
  // reviewer is not an active member (suspended: BP-028): a company admin
  // assigns a reviewer (never the auditor, a contributor or the request's assignee: the reviewer route checks it)
  if (role === "admin" && can("evidence")) {
    const byAuditor = new Set((await t.list<EvidenceRequest>("evidence-request")).filter((x) => x.data.byAuditor).map((x) => x.id));
    if (byAuditor.size) for (const { data: e } of await t.list<Evidence>("evidence")) {
      if ((e.reviewer?.userId && active.has(e.reviewer.userId)) || e.review.status !== "Pending review" || !(e.requestIds ?? []).some((id) => byAuditor.has(id))) continue;
      tasks.push({ id: `assign-reviewer:${e.id}`, kind: "evidence-review", title: `Assign a reviewer: evidence ${e.id} ${e.name}`, detail: `v${e.ver}, for an external auditor's evidence request; collected by ${e.by}`, path: `/ws/evidence/${e.id}`, due: null, decision: false, sev: "Medium" });
    }
  }
  tasks.push(...await moreWork(t, me, can), ...await incidentTasks(t, me, gov, duty, waiting));
  // GAP-045: the AI systems the person owns when their role cannot open AI governance; open signals are a task to triage
  if (!can("ai")) for (const { data: a } of await all<AiSystem>(t, "ai-system", { ownerId: me.id, status: { not: "Archived" } })) {
    const open = a.signals.filter((x) => x.status === "Open");
    owned.ai.push({ id: a.id, name: a.name, purpose: a.purpose, basis: a.basis, status: a.status, signals: open.map((x) => ({ id: x.id, at: x.at, sev: x.sev, source: x.source, text: x.text, rec: x.rec })) });
    if (open.length) tasks.push({ id: `ai-signal:${a.id}`, kind: "ai-signal", title: `Triage ${open.length} ${open.length === 1 ? "signal" : "signals"}: ${a.id} ${a.name}`, detail: "AI system you own",
      path: null, due: null, decision: false, sev: open.some((x) => x.sev === "Alert") ? "High" : "Medium", own: `ai:${a.id}` });
  }
  const vendorRequests = ownVendorRequests((await all<VendorRequest>(t, "vendor-request", { requesterId: me.id })).map((x) => x.data));
  const accessRequests = ownAccessRequests((await all<AccessRequest>(t, "access-request", { requesterId: me.id })).map((x) => ({ ...x.data, own: x.data.userId === me.id })));
  const incidentReports = ownReports((await all<Record<string, unknown>>(t, INCIDENT_KIND, { reporterId: me.id })).map((x) => asIncident(x.data)), me); // their own title and where it stands, nothing else
  return { ...actionable(tasks, acks, today), owned, vendorRequests, accessRequests, incidentReports };
}
/** What the incidents this person sees ask of them (lib/incidentWork.ts): read in the scope of who sees one, so nothing of another is in any task. */
async function incidentTasks(t: WsTx, me: Actor, gov: Record<string, SettingValue>, members: readonly DutyMember[], waiting: readonly ApprovalRow[]): Promise<ActionItem[]> {
  const scope = incidentScope(me); if (!scope) return [];
  const open = await all<Record<string, unknown>>(t, INCIDENT_KIND, { $and: [scope as Where, { status: { notIn: [...INCIDENT_FINAL] } }] }); if (!open.length) return [];
  const notices = new Map<string, IncidentNotice[]>(), decisions = new Map<string, IncidentDecision[]>(), events = new Map<string, IncidentEvent[]>();
  const into = <T extends { incidentId: string }>(m: Map<string, T[]>, xs: readonly Rec<T>[]) => { for (const { data: x } of xs) m.set(x.incidentId, [...(m.get(x.incidentId) ?? []), x]); };
  for (let i = 0; i < open.length; i += 500) {
    const incidentId = { in: open.slice(i, i + 500).map((x) => x.id) };
    into(notices, await all<IncidentNotice>(t, INCIDENT_NOTICE_KIND, { incidentId })); into(decisions, await all<IncidentDecision>(t, INCIDENT_DECISION_KIND, { incidentId }));
    const last = new Map(open.slice(i, i + 500).map((x) => [x.id, currentDecision(decisions.get(x.id) ?? [])?.at] as const).filter((x): x is [string, number] => x[1] !== undefined)); // whether a new decision was asked for: the entries since the decision in force
    if (last.size) into(events, await all<IncidentEvent>(t, INCIDENT_EVENT_KIND, { incidentId: { in: [...last.keys()] }, at: { gte: Math.min(...last.values()) } }));
  }
  const asks = (kind: string) => new Set(waiting.filter((a) => a.kind === kind && a.expiresAt > t.now).map((a) => a.subject)); const closing = asks(CLOSE_KIND), proposed = asks(BREACH_KIND);
  const c = { now: t.now, tier: me.tier ?? "standard", setting: breachSettingOf(settingOf(gov, BREACH_SETTING)), members, day: (ms: number) => dayOfMs(ms, me.tz) }; const out: ActionItem[] = [];
  for (const { id, data } of open) {
    const ds = decisions.get(id) ?? []; out.push(...incidentWork(me, asIncident(data), { notices: noticesOf(data, notices.get(id) ?? []), decisions: ds, closing: closing.has(id), pendingDecision: proposed.has(id), asked: askedAgain(events.get(id) ?? [], ds) }, c));
  }
  return out;
}

/** The records that match, read in batches: a page every person opens does not stop at the limit of one read. */
async function all<T>(t: WsTx, kind: string, where: Where): Promise<Rec<T>[]> { const out: Rec<T>[] = []; await t.scan<T>(kind, where, (b) => { out.push(...b); }, { batch: 500 }); return out; }

/** What else was given to the person or waits for their decision, each by the rule of its action (lib/workItems.ts). Read in batches, and only
 *  what their role and the record's state could make a task (the store leaves out the rest: ws/fields.ts). */
async function moreWork(t: WsTx, me: Actor, can: (mod: string) => boolean): Promise<ActionItem[]> {
  const p = serverPerson(me, can); const out: ActionItem[] = []; const each = async <T>(kind: string, where: Where, f: (x: T) => ActionItem[]) => t.scan<T>(kind, where, (b) => { for (const x of b) out.push(...f(x.data)); }, { batch: 500 });
  const under = async (kind: string, key: string) => new Set((await pendingOf(t, [kind])).map((a) => String(a.payload[key]))); const decider = me.role === "admin" || me.role === "owner";
  if (decider) {
    await each<AiSystem>("ai-system", { status: { not: "Archived" } }, (a) => aiWork(p, a)); await each<Commitment>("commitment", { status: "Review" }, (c) => commitmentWork(p, c));
    let n = 0; await each<Answer>("answer", { verified: false }, (a) => { if (answerToVerify(p, a)) n++; return []; }); out.push(...answersWork(n));
  }
  if (can("questionnaires") && me.role !== "vendor") { const sending = await under("q.send", "qid"); await each<Questionnaire>("questionnaire", { status: { not: "Complete" }, assignees: { contains: [{ id: me.id }] } }, (q) => questionnaireWork(p, q, /^\d{4}-\d{2}-\d{2}$/.test(q.dueDate) ? q.dueDate : null, sending.has(q.qid))); }
  if (can("evidence")) for (const { data: e } of await all<Evidence>(t, "evidence", { reviewStatus: "Rejected", byId: me.id })) out.push(...rejectedEvidenceWork(p, e, (await requestsOfEvidence(t, e)).some((q) => q.assigneeId === me.id && q.status === "Rejected")));
  return out;
}

/** Posture for the Overview: full detail of the modules the role may open is loaded by those modules; the others come as figures only. */
async function overview(t: WsTx, me: Actor) {
  const out: Record<string, unknown> = {};
  if (!readsModule(me, "risk")) out.risks = (await t.list<Risk>("risk")).map((x, n) => ({ id: `#${n + 1}`, title: "", owner: "", status: riskStatusNow(x.data, isoDayOf(t.now)), review: x.data.review, treat: x.data.treat, l: x.data.l, i: x.data.i, cl: x.data.cl, ci: x.data.ci, rl: x.data.rl, ri: x.data.ri }));
  if (!readsModule(me, "issues")) out.issues = (await t.list<Issue>("issue")).map((x, n) => ({ id: `#${n + 1}`, title: "", owner: "", sev: x.data.sev, status: x.data.status, due: issueDueText(x.data.dueDate, isoDayOf(t.now)) }));
  if (!readsModule(me, "frameworks")) {
    const state: Record<string, FwState> = {}; for (const s of await t.list<FwState>("fw")) state[s.id] = s.data;
    await withoutArchived(t, state); // BP-015
    // only what readiness needs: scope, which requirements are not applicable (no reasons or names) and which controls they map to
    const figures: Record<string, unknown> = {};
    for (const [id, s] of Object.entries(state)) figures[id] = { scope: s.scope, snooze: s.snooze, na: Object.fromEntries(Object.keys(s.na ?? {}).map((k) => [k, {}])), mod: {}, reqCtrl: s.reqCtrl ?? {} };
    out.frameworks = { library: LIB_FRAMEWORKS, state: figures, custom: (await t.list<FwCustom>("fw-custom")).map((x) => ({ id: x.id, name: x.data.name, short: x.data.short, kind: x.data.kind, region: x.data.region, version: x.data.version, reqs: x.data.reqs.map((q) => [q[0], "", ...q.slice(2)]) })) };
  }
  if (!readsModule(me, "vendors")) out.vendors = (await t.list<Vendor>("vendor")).map((x, n) => ({ id: `#${n + 1}`, name: "", cat: "", tier: x.data.tier, status: x.data.status, due: vendorDueText(x.data.nextReview, isoDayOf(t.now)) }));
  if (!readsModule(me, "audits")) out.audits = (await t.list<Audit>("audit")).map((x, n) => ({ id: `#${n + 1}`, name: "", fw: "", auditor: "", period: "", stage: x.data.stage, progress: x.data.progress, findings: [] }));
  if (!readsModule(me, "controls")) out.controls = (await t.list<Control>("control")).filter((x) => !x.data.archived).map((x) => ({ id: x.data.id, title: "", owner: "", domain: x.data.domain, status: x.data.status, map: x.data.map }));
  return out;
}

export function insightRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** WS9: GET ws/data/actionable, the one list behind My Work's header, cards and My tasks, the approvals pill and the sidebar badge (it
   *  replaces GET ws/data/work and the tasks of GET ws/data/me, which disagreed). */
  const actionableData = wsRoute(h, "work", async (d, _r, c) => {
    const team = c.actor.role === "admin" && modAllowed(c.actor.role, "team") ? await d.dir.approvals(c.actor.tenantId, c.actor.id) : []; // before the unit of work
    const rows = await d.dir.members(c.actor.tenantId, c.actor.id, "Active"); const members = rows.map(asMember); const active = new Set(c.actor.role === "admin" ? members.map((m) => m.id) : []); const managers = new Set(members.filter((m) => !manageAuditBlock(m.role)).map((m) => m.id));
    const tier = c.actor.tier ?? "standard"; const duty: DutyMember[] = rows.map((m) => ({ id: m.userId, name: m.person, role: m.role, duties: dutiesOf(m.role, m.duties ?? [], tier).effective, active: true }));
    const gov = await governanceIn(d, c.actor); // risk acceptances are decided by it, and it sets how often a risk is reviewed
    const s = { tier, setting: breachSettingOf(settingOf(gov, BREACH_SETTING)), members: duty, emails: new Map(rows.map((m) => [m.userId, m.email])) };
    await sweepIncidents(d, c.actor, { s }).catch((e) => logFailure("incident reminders (My Work)", e)); // the deadline reminders that are due (docs/security/EXCEPTIONS.md EX-11), in a few seconds at most: they never keep this page from opening
    const joins = c.actor.role === "admin" ? (await d.dir.members(c.actor.tenantId, c.actor.id, "Pending")).slice(0, MEMBER_LIST_MAX).map((m) => ({ id: m.userId, name: m.person, requestedAt: m.since })) : [];
    return ok(await tx(d, c, (t) => actionableFor(t, c.actor, team, active, gov, managers, policyDeciders(rows, c.actor), joins, duty)));
  });
  // an external auditor sees their engagements (Audits), never company-wide figures
  const overviewData = wsRoute(h, "overview", async (d, _r, c) => ok(c.actor.role === "auditor" ? {} : await tx(d, c, (t) => overview(t, c.actor))));
  const vendorRequest = wsRoute(h, "work", async (d, r, c) => {
    const name = txt(r.body.name, 120); const reason = txt(r.body.reason, 500);
    if (!name || !reason) invalid("Vendor name and purpose are required.");
    const crit = CRITS.includes(String(r.body.crit)) ? String(r.body.crit) : "Medium";
    const deciders = (await membersOf(d, c.actor)).filter((m) => decidesVendorRequest(m.role, m.id === c.actor.id)); // before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      // paging phase 1b: among every pending request (never the oldest 5,000 of a list): one per vendor name, 20 per requester
      if (await nameTakenIn(t, "vendor-request", { status: "Pending" }, name)) invalid("A request for this vendor is already waiting.");
      if ((await t.count("vendor-request", { status: "Pending", requesterId: c.actor.id })) >= 20) invalid("You have 20 vendor requests waiting. Wait for procurement to decide them.");
      const id = `VR-${String(await t.next("vendor-request", 0)).padStart(2, "0")}`;
      await t.insert("vendor-request", id, { id, name, cat: txt(r.body.cat, 60) || "General", reason, requester: c.actor.name, requesterId: c.actor.id, data: r.body.data === true, crit, at: isoDayOf(t.now), status: "Pending" } satisfies VendorRequest);
      await t.audit("vendor.requested", `${name} (${crit} tier)`, "Vendor");
      for (const m of deciders) await t.notify(m.id, vendorRequestNotice({ name, crit, requester: c.actor.name }), VENDOR_REQUESTS_PATH);
      return ok({ id });
    });
  });
  /** The board pack export (packs.ts, lib/reportPacks.ts BOARD_PACK): the server gives the named items of the areas this person may export,
   *  checked for secret-looking values, and records the areas and the rows; the browser lays the pack out with the totals its Overview already
   *  shows. An area they may not export stays a total. GAP-001: not an External Auditor, whose Overview holds no company figures and offers no pack. */
  const boardPack = wsRoute(h, "overview", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "exporting the board pack", "admin", "owner", "analyst", "employee"));
    const pass = await packCheck(d, r, c, BOARD_PACK, { partial: true }); if ("refused" in pass) return pass.refused;
    const appetite = appetiteOf(await governanceIn(d, c.actor)); const may = (mod: string) => pass.areas.some((a) => a.mod === mod); // before the unit of work (connGuard.ts)
    const items = await tx(d, c, async (t): Promise<BoardPackItems> => {
      const today = isoDayOf(t.now); const above: (NonNullable<BoardPackItems["risks"]>)[number][] = [];
      if (may("risk")) await t.scan<Risk>("risk", { status: { not: "Closed" } }, (batch) => { for (const { data: x } of batch) {
        const score = (x.cl || x.l) * (x.ci || x.i); // an acceptance past its date is open again (GAP-033); phase 4d: the appetite of its category
        if (riskStatusNow(x, today) !== "Accepted" && score >= (appetite[x.cat] ?? RISK_APPETITE_SCORE)) above.push({ id: x.id, title: x.title, owner: x.owner, treat: x.treat, score });
      } });
      const open: Issue[] = []; if (may("issues")) await t.scan<Issue>("issue", { status: { not: "Closed" } }, (batch) => { open.push(...batch.map((x) => x.data)); });
      return {
        risks: may("risk") ? above.sort((a, b) => b.score - a.score).slice(0, BOARD_PACK_ITEMS) : null,
        issues: may("issues") ? listedIssues(open, (x) => Date.parse(x.dueDate), BOARD_PACK_ITEMS).map((x) => ({ id: x.id, title: x.title, sev: x.sev, owner: x.owner, due: issueDueText(x.dueDate, localDayOf(t.now, t.actor.tz)) })) : null,
        audits: may("audits") ? (await t.list<Audit>("audit")).map((x) => x.data).filter((x) => x.stage !== "Complete").reverse().map((x) => ({ name: x.name, fw: x.fw, auditor: x.auditor, stage: x.stage, progress: x.progress })) : null,
        left: boardLeft(pass.left, c.actor.role), of: { ...(may("risk") ? { risks: above.length } : {}), ...(may("issues") ? { issues: open.length } : {}) },
      };
    });
    return packDone(d, r, c, BOARD_PACK, pass, { rows: boardRows(items), body: items }, (t, about, cat) => t.audit("overview.boardpack.exported", `${BOARD_PACK.label}: ${about}`, cat ?? "System"));
  });
  return { "GET ws/data/actionable": actionableData, "GET ws/data/overview": overviewData, "POST ws/vendor-requests": vendorRequest, "POST ws/overview/board-pack": boardPack };
}
