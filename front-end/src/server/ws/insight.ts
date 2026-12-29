/* Server-only. My Work and Overview on the server (production programme group 3; inventory group 3, sections 3 and 4).
   My Work: what is really assigned to the signed-in person (issues they own, risk treatment actions given to them, risks they own that need
   attention) and the decisions waiting for them (policies they are the named approver of, issue closures, risk approvals, Board evidence,
   imports, external report distribution, access requests; phase 3c-1c: flagged exports, for company admins), each with where to open it.
   Low batch 4b (GAP-028, GAP-045): what they own in a module their role cannot open (issues, treatment actions, AI systems) comes with
   `owned`, only the fields the owner path (owned.ts) needs, and its tasks carry `own` instead of a path. A vendor request from My Work is stored for the
   Vendors module (group 4) with length limits. Overview: every role with the Overview sees the company's posture figures, but only the detail
   of modules it may open. The posture of a module the person cannot open comes as figures only (scores and statuses without titles, owners
   or text), so a person never sees a risk, issue or control they could not open. */
import { decidesByDuty, isDuty } from "@/lib/duties";
import type { SettingValue } from "@/lib/governance";
import { approvalBlock } from "@/lib/rules";
import { VENDOR_TIER_LIST, tierWeight } from "@/lib/vendorPolicy";
import { FOUR_EYES_DECIDED_IN, POLICY_WINDOW_KIND, accessDecideBlock, fourEyesPath, evidenceReviewBlock, RISK_APPETITE_SCORE, isoDayOf, issueDueText, localDayOf, riskDecideBlock, riskStatusNow, roleBlock } from "@/lib/rulesWs";
import { actionable, joinTask, type AckItem, type ActionItem, type Actionable, type Owned, type OwnedNote } from "@/lib/actionable";
import { erStatusNow } from "@/lib/evidenceRequests";
import type { Deps } from "../types";
import type { ApprovalRow } from "../directory";
import { withoutArchived, type Control, type FwCustom, type FwState } from "./assurance";
import { LIB_FRAMEWORKS } from "./catalogue";
import { appetiteOf } from "@/lib/governance";
import { BOARD_PACK, BOARD_PACK_ITEMS, boardLeft, boardRows, type BoardPackItems } from "@/lib/reportPacks";
import { packCheck, packDone } from "./packs";
import { governanceIn, invalid, membersOf, modAllowed, nameTakenIn, ok, opensRequest, readsModule, refuse, txt, wsRoute, type WsHelpers, baseOf } from "./common";
import { pendingClosureOf, type Issue, type ProgressNote } from "./issues";
import { acceptanceDecision, isAcceptanceKind, type Risk } from "./risk";
import type { AccessRequest } from "./access";
import { vendorDueText, type Vendor } from "./vendors";
import type { Audit } from "./audits";
import type { AiSystem } from "./ai";
import type { Actor, WsTx } from "./store";
import type { Evidence } from "./evidence";
import { requestsOfEvidence, type EvidenceRequest } from "./evidenceRequests";
import { actsAs } from "./delegation";
import { fourEyesKinds, fourEyesMod, pendingOf } from "./foureyes";
import { requestView } from "./requestFacts";
import { acknowledgesPolicies, policyWorkOf } from "./policies";
import { EXPORT_FLAG_KIND, type ExportFlag } from "@/lib/exportFlags";
import { FLAGS_PAGE } from "./exportFlags";

export interface VendorRequest { id: string; name: string; cat: string; reason: string; requester: string; requesterId: string; data: boolean; crit: string; at: string; status: "Pending" | "Approved" | "Rejected" }
const CRITS: readonly string[] = VENDOR_TIER_LIST; // owner decision of 2026-12-06: four tiers
/** The four-eyes kinds of the workspace's own approval tables (lib/rulesWs, shared with the demonstration) and where each opens. */
const DECIDED_IN = FOUR_EYES_DECIDED_IN;
const approvalPath = (kind: string, mod: string, subject: string | null | undefined, payload: Record<string, unknown>) => {
  if (kind === POLICY_WINDOW_KIND) return "/ws/team/policies"; // a longer policy approval window: Team & Rules › Policy approvals
  if (kind.startsWith("export.")) return FLAGS_PAGE; // the export requests are decided on Team & Rules › Export permissions (phase 3c-1c)
  return fourEyesPath(kind, mod, subject, payload);
};
const dayOfMs = (ms: number, tz?: string) => localDayOf(ms, tz);
/** Progress notes as My Work shows them (no member ids). */
const notesOf = (ns: ProgressNote[] | undefined): OwnedNote[] => (ns ?? []).map((x) => ({ at: x.at, by: x.by, text: x.text }));

/** WS9 (decision D12): everything waiting for this person, decided here once for every display (lib/actionable.ts). `team` is the company's
 *  Team & Rules approvals, read before the unit of work (connGuard.ts): [] for anyone but a company admin. `active`: the
 *  ids of the active members, read then too, for a company admin (empty for anyone else). `gov`: the company's governance settings, read then
 *  too, which a risk acceptance is decided by. `joins`: the people who asked to join, read then too, for a company admin. */
export async function actionableFor(t: WsTx, me: Actor, team: ApprovalRow[], active: ReadonlySet<string>, gov: Record<string, SettingValue>, joins: readonly { id: string; name: string; requestedAt: number }[] = []): Promise<Actionable> {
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
      owned.issues.push({ id: i.id, title: i.title, sev: i.sev, status: i.status, dueDate: i.dueDate, notes: notesOf(i.notes), closure: p && i.closure ? { by: i.closure.by, at: i.closure.at, note: i.closure.note, mine: i.closure.byId === me.id } : null });
    }
  }
  // open risk treatment actions, risk reviews the person decides, and the risk follow-ups they own
  const risks = (await t.list<Risk>("risk")).map((x) => x.data);
  for (const r of risks) {
    if (r.status !== "Closed") (r.actions ?? []).forEach((a, n) => { if (a.ownerId === me.id && !a.done && !a.cancelled) {
      const own = can("risk") ? undefined : `action:${r.id}:${n}`;
      tasks.push({ id: `action:${r.id}:${n}`, kind: "action", title: a.text, detail: `Treatment action${can("risk") ? `, ${r.id} ${r.title}` : `, ${r.id}`}`, path: can("risk") ? "/ws/risk" : null, due: a.due || null, decision: false, ...(own ? { own } : {}) });
      if (own) owned.actions.push({ riskId: r.id, n, text: a.text, due: a.due, notes: notesOf(a.notes) });
    } });
    if (!can("risk")) continue;
    if (r.review === "Submitted" && r.status !== "Closed" && !riskDecideBlock({ role, review: r.review, isEditorOrSubmitter: r.lastEditedById === me.id || r.submittedById === me.id, approve: true }))
      tasks.push({ id: `risk-review:${r.id}`, kind: "risk-review", title: `Approve risk ${r.id} ${r.title}`, detail: `Risk review, submitted by ${r.submittedBy ?? "a colleague"}`, path: "/ws/risk", due: null, decision: true, sev: "Medium" });
    if (r.ownerId === me.id && r.review === "Changes requested") tasks.push({ id: `risk-update:${r.id}`, kind: "risk-followup", title: `Update risk ${r.id} ${r.title}`, detail: "Changes were requested", path: "/ws/risk", due: null, decision: false, sev: "Medium" });
    if (r.ownerId === me.id && r.acceptance && r.acceptance.until < today) tasks.push({ id: `risk-accept:${r.id}`, kind: "risk-followup", title: `Review risk ${r.id}: acceptance expired`, detail: `Accepted until ${r.acceptance.until}`, path: "/ws/risk", due: r.acceptance.until, decision: false, sev: "High" });
  }
  // BP-025: vendors whose reassessment is overdue, for the company admins and whoever requested the vendor (the people the scheduler tells)
  if (can("vendors")) await t.scan<Vendor>("vendor", {}, (b) => {
    for (const { data: v } of b) if (v.gate !== "Blocked" && /^\d{4}-\d{2}-\d{2}$/.test(v.nextReview) && v.nextReview < today && (role === "admin" || v.requestedById === me.id))
      tasks.push({ id: `vendor-review:${v.id}`, kind: "vendor-review", title: `Reassess vendor ${v.id} ${v.name}`, detail: `${v.tier} tier, reassessment overdue`, path: `/ws/vendors/${encodeURIComponent(v.id)}`, due: v.nextReview, decision: false, sev: tierWeight(v.tier) >= 3 ? "High" : "Medium" });
  }, { batch: 500 });
  // four-eyes requests the person may decide now (as the named approver's live delegate too), each on its own
  const kinds = [...new Set([...Object.keys(DECIDED_IN), ...fourEyesKinds()])];
  const waiting = await pendingOf(t, kinds); // every open request (paging phase 1c), not only those among the newest 200
  const asked = new Map((await t.getMany<Risk>("risk", waiting.filter((a) => isAcceptanceKind(a.kind)).map((a) => String(a.payload.riskId ?? "")))).map((x) => [x.id, x.data])); // the risks they name, by id: the list above stops at its limit
  for (const a of waiting) {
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
    const own = byDuty ? `request:${a.id}` : undefined; if (own) (owned.requests ??= []).push(await requestView(t, a, approveBlock));
    tasks.push({ id: `approval:${a.id}`, kind: a.kind === "access-request" ? "access-request" : "approval", title: a.title, detail: `Requested by ${a.requestedByName}${as.onBehalfOf ? `; on behalf of ${as.onBehalfOf} (delegation)` : ""}`,
      path: own ? null : approvalPath(a.kind, mod, a.subject, a.payload), due: dayOfMs(a.expiresAt - 1, me.tz), decision: true, sev: "Medium", ...(own ? { own } : {}) });
  }
  // access requests waiting for their first decision, each on its own
  if (can("access")) for (const { data: q } of await t.list<AccessRequest>("access-request")) {
    if (q.status !== "Pending" || q.stage !== "" || accessDecideBlock({ role, isRequester: q.requesterId === me.id, isBeneficiary: q.userId === me.id, isFirstApprover: false })) continue;
    tasks.push({ id: `access:${q.id}`, kind: "access-request", title: `Decide access: ${q.user} → ${q.system}`, detail: `Access request ${q.id}, requested by ${q.requester}`, path: "/ws/access", due: null, decision: true, sev: "Low" });
  }
  // company approvals in Team & Rules (invitations and privileged role changes): company admins
  if (role === "admin" && can("team")) for (const a of team) {
    if (!a.kind.startsWith("team-") || a.status !== "Pending" || a.expiresAt <= t.now) continue;
    if (approvalBlock({ key: me.id, base: role }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now)) continue;
    tasks.push({ id: `team:${a.id}`, kind: "approval", title: a.title, detail: `Requested by ${a.requestedByName}`, path: "/ws/team", due: dayOfMs(a.expiresAt - 1, me.tz), decision: true, sev: "Medium" });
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
  const pol = await policyWorkOf(t, me);
  for (const x of pol.decide) tasks.push({ id: x.requestId ? `approval:${x.requestId}` : `policy-${x.kind}:${x.id}`, kind: x.kind === "approve" ? "policy-approve" : "policy-publish", title: `${x.kind === "approve" ? "Approve" : "Publish"} ${x.name} v${x.ver}`,
    detail: x.kind === "approve" ? `You are the named approver${x.onBehalfOf ? ` (on behalf of ${x.onBehalfOf}, by delegation)` : ""}.${x.expiresAt ? " Open it, read it and decide before the request expires." : ""}` : "Approved and ready to publish.",
    path: `/ws/policies/${x.id}`, due: x.expiresAt ? dayOfMs(x.expiresAt - 1, me.tz) : null, decision: true, sev: "Medium" });
  // an emergency change in force although it was rejected or ran out: every company admin sees it until one of them decides,
  // and the policy's owner the draft of its normal approval until they submit it
  for (const x of pol.unapproved) tasks.push({ id: `policy-unapproved:${x.id}`, kind: "policy-unapproved", title: `Decide on ${x.name} v${x.ver}: in force without an approval`,
    detail: x.detail, path: `/ws/policies/${x.id}`, due: null, decision: true, sev: "High" });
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
  // GAP-045: the AI systems the person owns when their role cannot open AI governance; open signals are a task to triage
  if (!can("ai")) for (const { data: a } of await t.find<AiSystem>("ai-system", { ownerId: me.id, status: { not: "Archived" } })) {
    const open = a.signals.filter((x) => x.status === "Open");
    owned.ai.push({ id: a.id, name: a.name, purpose: a.purpose, basis: a.basis, status: a.status, signals: open.map((x) => ({ id: x.id, at: x.at, sev: x.sev, source: x.source, text: x.text, rec: x.rec })) });
    if (open.length) tasks.push({ id: `ai-signal:${a.id}`, kind: "ai-signal", title: `Triage ${open.length} ${open.length === 1 ? "signal" : "signals"}: ${a.id} ${a.name}`, detail: "AI system you own",
      path: null, due: null, decision: false, sev: open.some((x) => x.sev === "Alert") ? "High" : "Medium", own: `ai:${a.id}` });
  }
  return { ...actionable(tasks, acks, today), owned };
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
    const active = new Set(c.actor.role === "admin" ? (await membersOf(d, c.actor)).map((m) => m.id) : []);
    const gov = modAllowed(c.actor.role, "risk") || c.actor.duties?.length ? await governanceIn(d, c.actor) : {};
    const joins = c.actor.role === "admin" ? (await d.dir.members(c.actor.tenantId, c.actor.id, "Pending")).map((m) => ({ id: m.userId, name: m.person, requestedAt: m.since })) : [];
    return ok(await tx(d, c, (t) => actionableFor(t, c.actor, team, active, gov, joins)));
  });
  // an external auditor sees their engagements (Audits), never company-wide figures
  const overviewData = wsRoute(h, "overview", async (d, _r, c) => ok(c.actor.role === "auditor" ? {} : await tx(d, c, (t) => overview(t, c.actor))));
  const vendorRequest = wsRoute(h, "work", async (d, r, c) => {
    const name = txt(r.body.name, 120); const reason = txt(r.body.reason, 500);
    if (!name || !reason) invalid("Vendor name and purpose are required.");
    const crit = CRITS.includes(String(r.body.crit)) ? String(r.body.crit) : "Medium";
    return tx(d, c, async (t) => {
      // paging phase 1b: among every pending request (never the oldest 5,000 of a list): one per vendor name, 20 per requester
      if (await nameTakenIn(t, "vendor-request", { status: "Pending" }, name)) invalid("A request for this vendor is already waiting.");
      if ((await t.count("vendor-request", { status: "Pending", requesterId: c.actor.id })) >= 20) invalid("You have 20 vendor requests waiting. Wait for procurement to decide them.");
      const id = `VR-${String(await t.next("vendor-request", 0)).padStart(2, "0")}`;
      await t.insert("vendor-request", id, { id, name, cat: txt(r.body.cat, 60) || "General", reason, requester: c.actor.name, requesterId: c.actor.id, data: r.body.data === true, crit, at: isoDayOf(t.now), status: "Pending" } satisfies VendorRequest);
      await t.audit("vendor.requested", `${name} (${crit} tier)`, "Vendor");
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
      return {
        risks: may("risk") ? above.sort((a, b) => b.score - a.score).slice(0, BOARD_PACK_ITEMS) : null,
        issues: may("issues") ? (await t.page<Issue>("issue", { status: { not: "Closed" } }, { limit: BOARD_PACK_ITEMS, sort: "desc" })).rows.map(({ data: x }) => ({ id: x.id, title: x.title, sev: x.sev, owner: x.owner, due: issueDueText(x.dueDate, localDayOf(t.now, t.actor.tz)) })) : null,
        audits: may("audits") ? (await t.list<Audit>("audit")).map((x) => x.data).filter((x) => x.stage !== "Complete").reverse().map((x) => ({ name: x.name, fw: x.fw, auditor: x.auditor, stage: x.stage, progress: x.progress })) : null,
        left: boardLeft(pass.left, c.actor.role),
      };
    });
    return packDone(d, r, c, BOARD_PACK, pass, { rows: boardRows(items), body: items }, (t, about, cat) => t.audit("overview.boardpack.exported", `${BOARD_PACK.label}: ${about}`, cat ?? "System"));
  });
  return { "GET ws/data/actionable": actionableData, "GET ws/data/overview": overviewData, "POST ws/vendor-requests": vendorRequest, "POST ws/overview/board-pack": boardPack };
}
