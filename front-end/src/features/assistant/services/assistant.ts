/* AI Assistant stubs. Mock mode: canned, template-based drafts (no model call, no network) and in-memory agent / run / MCP state.
 * CONTRACT (docs/security/SOD_MATRIX.md sections 3 and 11, Assistant): asking and changing agents, grants and settings is a Company Admin's; an Owner
 * decides (four-eyes requests, proposed changes) and stops agents (pause, lower, reject an applied change) (GAP-068; deny by default); approving an agent action needs an approver
 * who is not the person who triggered it, with a reason; ENABLING a custom agent (create or resume) and GRANTING MCP access are approvals by a second admin/owner
 * (approvals engine), never by the creator. Pausing an agent and revoking MCP access are immediate (safe direction). Violations throw SodError.
 * The real API MUST authorize every agent run / approval / MCP grant server-side, keep model credentials server-side, treat prompts as untrusted input
 * (prompt injection) and never let model output trigger an action without the approval gate. */
import seed from "@/features/assistant/data/assistantSeed.json";
import { DATA } from "@/lib/data";
import { getApproval, requestApproval } from "@/lib/approvals";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertNotSelf, baseRole, getActor, SodError } from "@/lib/sod";
import { assistantDecideBlock, assistantUseBlock } from "@/lib/rulesWs";
import { wsLog } from "@/lib/audit";
import { AUTONOMY, CERT, DAY_MS, LADDER, REJECTED_AFTER, certDate, certState, isRung, nextRung, rungOf, trackRecord } from "@/features/assistant/lib/autonomy";
import { TEAM_SETTINGS } from "@/services/team";
import { clampText } from "@/lib/security";
import { viaApi } from "@/services/http";
import { wsPost } from "@/services/ws";
import { API_ON } from "@/lib/rbac";
import { notifyDemo } from "@/lib/demoNotices";
import { ADMIN_ROLE, memberRole } from "@/lib/teamRoles";
import { AGENTS_PAGE, certDueSoon, certDueText, certEndedText } from "@/lib/agentCerts";
import { G6, g6Settings } from "@/lib/g6";
import { NO_AGENT_DECIDER, NO_OTHER_ADMIN_OR_OWNER } from "@/lib/requestPath";
import { assertDeciders } from "@/services/deciders";

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
export interface Agent { id: string; name: string; trigger: string; runsAs: string; autonomy: string; last: string; status: string; createdBy?: string; pendingApproval?: string; pendingAutonomy?: string;
  /** Acting agents only: when the certification to act expires (ms), who approved it, and whether it is the transition period for an agent that was acting before the ladder. */
  certifiedUntil?: number; certifiedBy?: string; transition?: boolean; pendingRecert?: string; /** The end of the certification the admins were told about. */ dueTold?: number }
export interface AgentRun { id: string; agentId?: string; when: string; agent: string; change: string; decision: string; requestedBy?: string; decidedBy?: string; decidedReason?: string }
export interface McpGrant { id?: string; server: string; tools: string; access: string; status: string; pendingApproval?: string }
export interface Msg { role: "user" | "assistant"; text: string; draft?: boolean }
export const ASST = {
  thread: [] as Msg[],
  // production: the server's agents, runs and grants (lib/g6.ts, filled by services/ws.ts); the demonstration: its seed
  agents: API_ON ? (G6.agents as Agent[]) : withTransition(clone(seed.ASST_AGENTS) as Agent[]), runs: API_ON ? (G6.runs as AgentRun[]) : clone(seed.ASST_RUNS) as AgentRun[], mcp: API_ON ? (G6.mcp as McpGrant[]) : clone(seed.ASST_MCP) as McpGrant[],
};
/** Agents already acting when the ladder arrived keep acting for a transition period, then must be recertified or they drop to "Suggests only". */
function withTransition(list: Agent[]): Agent[] {
  const until = Date.now() + CERT.TRANSITION_DAYS * DAY_MS;
  list.forEach((a) => { if (rungOf(a.autonomy) > 0 && !a.certifiedUntil) { a.certifiedUntil = until; a.transition = true; } });
  return list;
}
const clearCert = (a: Agent) => { delete a.certifiedUntil; delete a.certifiedBy; delete a.transition; delete a.dueTold; };
export const AGENT_TRIGGERS = ["On schedule (weekly)", "Evidence overdue", "Control fails", "On new questionnaire", "Risk updated"];
export const AGENT_AUTONOMY: string[] = [...LADDER];
export const AGENT_RUNS_AS = ["Read-only", "Service account"];
export const ASK_MAX = 2000;
/** Production: the Assistant on the server (server/ws/assistant.ts), which re-checks every rule and writes the audit entries. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const enc = encodeURIComponent;
function uid(prefix: string, list: { id: string }[]) { let n = Date.now(); while (list.some((x) => x.id === prefix + n)) n++; return prefix + n; }

/** GAP-068 (owner decision 13): asking the AI and changing agents, grants and settings (a Company Admin). UI gate only: the services refuse too. */
export const asstCanManage = (roleId: string) => !assistantUseBlock(baseRole(roleId), "changing agents");
/** Deciding what the assistant asks a person to decide, and stopping agents (a Company Admin or an Owner). */
export const asstCanDecide = (roleId: string) => !assistantDecideBlock(baseRole(roleId), "deciding");
const manageWhy = (what: string) => assistantUseBlock(baseRole(getActor().roleId), what);
const decideWhy = (what: string) => assistantDecideBlock(baseRole(getActor().roleId), what);
const gate = (what: string) => { const b = manageWhy(what); if (b) throw new SodError(b); };
const gateDecide = (what: string) => { const b = decideWhy(what); if (b) throw new SodError(b); };
const stillPending = (id?: string) => !!id && getApproval(id)?.status === "Pending";
const APPROVERS = ["admin", "owner"];
const by = (a: { approvals: { by: string }[] }) => a.approvals.map((x) => x.by).join(", ");

/** When every agent was last paused at once (R33): an enable request made before it can no longer be approved. */
let pausedAllAt = 0;
registerApprovalHandler("assistant.agent.enable", {
  apply: (ap) => {
    const a = findAgent(payloadStr(ap, "id")); if (!a) throw new SodError("Agent not found.");
    if (ap.createdAt <= pausedAllAt) throw new SodError("All agents were paused after this was requested. Request enabling the agent again.");
    a.status = "Active"; delete a.pendingApproval;
    wsLog("assistant.agent.enabled", `${a.name} (approved by ${by(ap)}; requested by ${ap.requestedBy})`, "System");
  },
  closed: (ap) => { const a = findAgent(payloadStr(ap, "id")); if (a) { delete a.pendingApproval; if (a.status === "Pending approval") a.status = "Paused"; } },
});
registerApprovalHandler("assistant.agent.autonomy", {
  apply: (ap) => {
    const a = findAgent(payloadStr(ap, "id")); if (!a) throw new SodError("Agent not found.");
    const from = payloadStr(ap, "from"); const to = payloadStr(ap, "to");
    // re-checked at decision time: the agent must still be on the rung it was on, and still have a clean record
    if (a.autonomy !== from || nextRung(from) !== to) throw new SodError("The agent's autonomy changed since this was requested.");
    const why = recordBlock(a); if (why) throw new SodError(why);
    a.autonomy = to; delete a.pendingAutonomy;
    a.certifiedUntil = Date.now() + CERT.VALID_DAYS * DAY_MS; a.certifiedBy = by(ap); a.transition = false;
    wsLog("assistant.agent.autonomy_raised", `${a.name}: ${from} → ${to}, certified until ${certDate(a.certifiedUntil)} (approved by ${by(ap)}; requested by ${ap.requestedBy})`, "System");
  },
  closed: (ap) => { const a = findAgent(payloadStr(ap, "id")); if (a && a.pendingAutonomy === ap.id) delete a.pendingAutonomy; },
});
registerApprovalHandler("assistant.agent.recertify", {
  apply: (ap) => {
    sweepCertifications();
    const a = findAgent(payloadStr(ap, "id")); if (!a) throw new SodError("Agent not found.");
    if (rungOf(a.autonomy) <= 0) throw new SodError("The agent no longer acts on its own; raise it again instead.");
    const why = cleanBlock(a); if (why) throw new SodError(why);
    a.certifiedUntil = Date.now() + CERT.VALID_DAYS * DAY_MS; a.certifiedBy = by(ap); a.transition = false; delete a.pendingRecert;
    wsLog("assistant.agent.recertified", `${a.name}: ${a.autonomy} until ${certDate(a.certifiedUntil)} (approved by ${by(ap)}; requested by ${ap.requestedBy})`, "System");
  },
  closed: (ap) => { const a = findAgent(payloadStr(ap, "id")); if (a && a.pendingRecert === ap.id) delete a.pendingRecert; },
});
registerApprovalHandler("assistant.mcp.grant", {
  apply: (ap) => {
    const g = ASST.mcp.find((x) => x.server === payloadStr(ap, "server")); if (!g) throw new SodError("Server not found.");
    g.status = "Granted"; delete g.pendingApproval;
    wsLog("assistant.mcp.granted", `${g.server} (${g.tools}; approved by ${by(ap)}; requested by ${ap.requestedBy})`, "System");
  },
  closed: (ap) => { const g = ASST.mcp.find((x) => x.server === payloadStr(ap, "server")); if (g) delete g.pendingApproval; },
});

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Prototype: asstMetrics. */
export function asstMetrics() {
  const m = { ctrlTotal: 0, ctrlFail: 0, risks: 0, highRisk: 0, policies: 0 };
  try { m.ctrlTotal = DATA.controls.length; m.ctrlFail = DATA.controls.filter((c: any) => /fail/i.test((c.status || "") + "")).length; } catch { /* keep zeros */ }
  try { m.risks = DATA.risks.length; m.highRisk = DATA.risks.filter((r: any) => r.rl * r.ri >= 12 || r.l * r.i >= 16).length; } catch { /* keep zeros */ }
  try { m.policies = DATA.policies.length; } catch { /* keep zeros */ }
  return m;
}
/** "1 control needs", "3 controls need": the verb agrees with the count. */
export const needs = (n: number) => (n === 1 ? "needs" : "need");
export const isAre = (n: number) => (n === 1 ? "is" : "are");
/** Prototype: asstDraft. Output is always a draft that requires human review: the answer's panel says so once ("Review before you rely on this"),
 *  so the answer itself carries no repeated review sentence. */
export function asstDraft(prompt: string): string {
  const q = (prompt || "").toLowerCase(); const m = asstMetrics();
  if (/board|exec|summary|update/.test(q)) return `Executive security summary (draft)\n\nOverall posture is stable. ${m.ctrlFail} of ${m.ctrlTotal} controls currently ${needs(m.ctrlFail)} attention and ${m.highRisk} of ${m.risks} tracked risks ${isAre(m.highRisk)} rated high or critical. Remediation is in progress against agreed SLAs, with no material incidents to report this period.\n\nRecommended for the board: approve funding for the top risk treatments and confirm risk acceptance where residual risk remains above appetite.`;
  if (/risk/.test(q)) return `Open risk summary (draft)\n\nThe register holds ${m.risks} risks, of which ${m.highRisk} ${isAre(m.highRisk)} rated high or critical. Treatment plans are active on the highest-rated items.\n\nSuggested next steps: (1) confirm an owner and due date on each high/critical risk, (2) re-score after mitigations land, (3) escalate any proposed risk acceptance to the risk committee with a residual-risk rationale.`;
  if (/control|soc|iso|test|fail|audit/.test(q)) return `Control posture (draft)\n\n${m.ctrlFail} of ${m.ctrlTotal} controls ${needs(m.ctrlFail)} attention (failing or awaiting evidence), concentrated in access management and vulnerability remediation.\n\nSuggested next steps: assign owners to failing controls, attach current evidence, and re-run the related automated tests before the next audit window.`;
  if (/mfa|access|identity|account|privileg/.test(q)) return `Access and MFA posture (draft)\n\nMFA is enforced across managed accounts, with a small number of exceptions pending enrolment. Privileged access is covered by the current recertification campaign.\n\nSuggested next steps: close out remaining MFA exceptions, complete the open access review, and confirm no dormant privileged accounts remain.`;
  if (/policy|policies|acknowledg/.test(q)) return `Policy review status (draft)\n\nThe library holds ${m.policies} policies. Most are approved and in force; a few are due for their annual review.\n\nSuggested next steps: schedule reviews for policies due this quarter, confirm owners, and chase outstanding workforce acknowledgements on recently published versions.`;
  if (/vendor|third|supplier|supply/.test(q)) return `Third-party risk summary (draft)\n\nActive vendors are tracked with risk tiers and review dates. Higher-tier vendors carry current assessments; a few reviews are approaching their due date.\n\nSuggested next steps: prioritise reassessment of critical vendors, confirm data-processing agreements are in place, and record any residual risk acceptances.`;
  return `Posture overview (draft)\n\nBased on current workspace data: ${m.ctrlFail} of ${m.ctrlTotal} controls ${needs(m.ctrlFail)} attention and ${m.highRisk} of ${m.risks} risks ${isAre(m.highRisk)} rated high or critical. Evidence collection and remediation are in progress.\n\nAsk me to summarise risks, draft a board update, or explain your control, access or vendor posture — I can turn any of these into a document for your review.`;
}
/** Prototype: asstAsk (appends the user message and the draft reply to the in-memory thread). */
export function ask(text: string) {
  return viaApi<Msg>(() => {
    gate("asking the AI Assistant");
    ASST.thread.push({ role: "user", text });
    const reply: Msg = { role: "assistant", text: asstDraft(text), draft: true };
    ASST.thread.push(reply); return reply;
  }, () => post<Msg>("/assistant/ask", { text }));
}
export const clearThread = () => { ASST.thread = []; };
export const findAgent = (id: string) => ASST.agents.find((x) => x.id === id);

/** Prototype: asstRunAgent. Only an Active agent runs (the source also ran Paused agents). The person who triggers the run is recorded: they cannot approve its change. */
export function runAgent(id: string) {
  return viaApi<{ agent: Agent; suggest: boolean } | null>(() => {
    gate("running an agent");
    const a = findAgent(id); if (!a) return null;
    if (a.status !== "Active") throw new SodError("Only an active agent can run.");
    sweepCertifications(); // a lapsed certification never acts
    a.last = "just now"; const suggest = rungOf(a.autonomy) <= 0; // unknown values are treated as the lowest rung
    ASST.runs.unshift({ id: uid("R", ASST.runs), agentId: a.id, when: "just now", agent: a.name, change: suggest ? "Proposed an update for review" : "Ran within scope and applied", decision: suggest ? "Waiting" : "Auto-applied", requestedBy: getActor().name });
    return { agent: a, suggest };
  }, () => post(`/assistant/agents/${enc(id)}/run`, {}));
}
/** Pause is immediate. Resume is "enabling" an agent: an approval by someone other than the requester and the agent's creator. */
export function toggleAgent(id: string) {
  return viaApi<{ agent: Agent; pending: boolean } | null>(() => {
    const a = findAgent(id); if (!a) return null;
    if (a.status === "Active") { gateDecide("pausing an agent"); a.status = "Paused"; return { agent: a, pending: false }; } // the safe direction
    gate("asking to enable an agent");
    if (stillPending(a.pendingApproval)) throw new SodError("Enabling is already awaiting approval.");
    assertDeciders(APPROVERS, [a.createdBy], NO_AGENT_DECIDER);
    const ap = requestApproval({ kind: "assistant.agent.enable", title: `Enable agent ${clampText(a.name, 80)} (${a.autonomy}, runs as ${a.runsAs})`, subject: a.id, payload: { id: a.id }, needs: 1, approverRoles: APPROVERS, forbid: [a.createdBy].filter(Boolean) });
    a.pendingApproval = ap.id; return { agent: a, pending: true };
  }, () => post<{ agent: Agent; pending: boolean } | null>(`/assistant/agents/${enc(id)}/toggle`, {}));
}
/** R33: pause every agent at once, with a reason (immediate: the safe direction). Enable requests made before it can no longer be approved,
 *  so nothing restarts by itself; each agent is resumed on its own through a new enable request, approved by a different admin or owner. */
export function pauseAllAgents(reason: string) {
  return viaApi<{ paused: number; withdrawn: number }>(() => {
    gateDecide("pausing all agents");
    const r = clampText(reason, 300); if (r.trim().length < AUTONOMY.REASON_MIN) throw new SodError(`Give a reason of at least ${AUTONOMY.REASON_MIN} characters.`);
    let paused = 0; let withdrawn = 0;
    for (const a of ASST.agents) {
      if (a.status === "Active") { a.status = "Paused"; paused++; }
      if (stillPending(a.pendingApproval)) { withdrawn++; delete a.pendingApproval; if (a.status === "Pending approval") a.status = "Paused"; }
    }
    pausedAllAt = Date.now();
    wsLog("assistant.agents.paused_all", `${paused} agent${paused === 1 ? "" : "s"} paused by ${getActor().name}${withdrawn ? `, ${withdrawn} enable request${withdrawn === 1 ? "" : "s"} withdrawn` : ""} (reason: ${r})`, "System");
    return { paused, withdrawn };
  }, () => post<{ paused: number; withdrawn: number }>("/assistant/agents/pause-all", { reason }));
}
export function deleteAgent(id: string) {
  return viaApi<Agent | null>(() => { gate("deleting an agent"); const a = findAgent(id); if (!a) return null; ASST.agents = ASST.agents.filter((x) => x.id !== id); return a; }, () => post<Agent | null>(`/assistant/agents/${enc(id)}/delete`, {}));
}
/** A new custom agent is created "Pending approval" on the lowest rung of the autonomy ladder (whatever `autonomy` asks for) and cannot run until a second admin/owner (not the creator) approves enabling it. */
export function createAgent(input: { name: string; trigger: string; autonomy?: string; runsAs: string }) {
  return viaApi<Agent>(() => {
    gate("creating an agent");
    const a: Agent = {
      id: uid("AG", ASST.agents), name: input.name,
      trigger: AGENT_TRIGGERS.includes(input.trigger) ? input.trigger : AGENT_TRIGGERS[0],
      runsAs: AGENT_RUNS_AS.includes(input.runsAs) ? input.runsAs : AGENT_RUNS_AS[0],
      autonomy: LADDER[0], last: "never", status: "Pending approval", createdBy: getActor().name,
    };
    assertDeciders(APPROVERS, [], NO_OTHER_ADMIN_OR_OWNER);
    const ap = requestApproval({ kind: "assistant.agent.enable", title: `Enable new agent ${clampText(a.name, 80)} (${a.autonomy}, runs as ${a.runsAs})`, subject: a.id, payload: { id: a.id }, needs: 1, approverRoles: APPROVERS, forbid: [a.createdBy] });
    a.pendingApproval = ap.id; ASST.agents.unshift(a); return a;
  }, () => post<Agent>("/assistant/agents", input));
}
/** Why the signed-in person cannot decide this run (null = may). Shared with the UI so the buttons show the same reason. */
export function runBlockReason(r: AgentRun): string | null {
  const role = decideWhy("deciding an agent's proposed change"); if (role) return role;
  const me = getActor().name; const rb = r.requestedBy;
  if (rb && rb.toLowerCase().replace(/[.,]/g, " ") === me.toLowerCase().replace(/[.,]/g, " ")) return "Segregation of duties: you triggered this run, so another admin or owner must decide it.";
  return null;
}
/** Prototype: asstDecide. Only a run that is still "Waiting" can be decided, by someone other than whoever triggered it, with a reason (the confirmation step collects it). */
export function decideRun(id: string, decision: "Approved & applied" | "Rejected", reason: string) {
  return viaApi<AgentRun | null>(() => {
    gateDecide("deciding an agent's proposed change");
    const r = ASST.runs.find((x) => x.id === id); if (!r || r.decision !== "Waiting") return null;
    assertNotSelf("you triggered this run, so another admin or owner must decide it", r.requestedBy);
    const why = clampText(reason, 300); if (why.length < 10) throw new SodError("Give a reason of at least 10 characters.");
    r.decision = decision; r.decidedBy = getActor().name; r.decidedReason = why; return r;
  }, () => post<AgentRun | null>(`/assistant/runs/${enc(id)}/decision`, { decision, reason }));
}
/** Revoke is immediate. Grant is an approval by a second admin/owner (not the requester). */
export function toggleMcp(i: number) {
  return viaApi<{ grant: McpGrant; pending: boolean } | null>(() => {
    gate("changing an MCP grant");
    const s = ASST.mcp[i]; if (!s) return null;
    if (s.status === "Granted") { s.status = "Revoked"; return { grant: s, pending: false }; }
    if (stillPending(s.pendingApproval)) throw new SodError("This grant is already awaiting approval.");
    assertDeciders(APPROVERS, [], NO_OTHER_ADMIN_OR_OWNER);
    const ap = requestApproval({ kind: "assistant.mcp.grant", title: `Grant MCP access: ${clampText(s.server, 60)} (${clampText(s.tools, 80)}; ${clampText(s.access, 60)})`, subject: s.server, payload: { server: s.server }, needs: 1, approverRoles: APPROVERS });
    s.pendingApproval = ap.id; return { grant: s, pending: true };
  }, () => post<{ grant: McpGrant; pending: boolean } | null>(`/assistant/mcp/${enc(ASST.mcp[i]?.id ?? String(i))}/toggle`, {}));
}

/* Autonomy ladder (features/assistant/lib/autonomy.ts; docs/security/SOD_MATRIX.md section 11). */
/** The company's track-record setting (3, 2 or 0 = off). Anything else falls back to the default. */
export function trackSetting(): number { const n = API_ON ? g6Settings.get().s?.trackRecord : TEAM_SETTINGS.agentTrackRecord; return n === 0 || n === 2 || n === 3 ? n : AUTONOMY.TRACK_DEFAULT; }
/** Approvers a raise needs: two for an agent that runs as a service account, otherwise one. */
export const raiseApprovers = (a: Agent): 1 | 2 => (a.runsAs === AUTONOMY.TWO_APPROVERS_FOR ? 2 : 1);
function recordBlock(a: Agent): string | null {
  const n = trackSetting(); if (n === 0) return null;
  const t = trackRecord(a, ASST.runs, n);
  if (t.recentRejection) return `A person rejected one of its last ${n} changes. It needs a clean record before it can act on its own.`;
  if (t.approved < n) return `It needs ${n} approved suggestions before it can act on its own (it has ${t.approved}).`;
  return null;
}
/** Why the signed-in person cannot ask to raise this agent (null = may). Shared with the UI so the button shows the same reason. */
export function raiseBlockReason(a: Agent): string | null {
  const role = manageWhy("asking to raise an agent's autonomy"); if (role) return role;
  if (!isRung(a.autonomy)) return "Unknown autonomy level.";
  if (!nextRung(a.autonomy)) return "Already at the highest level.";
  if (a.status === "Pending approval") return "Enable the agent first.";
  if (stillPending(a.pendingAutonomy)) return "Raising is already awaiting approval.";
  return recordBlock(a);
}
/** Climb one rung. An approval by a different admin or owner, never the agent's creator; the record is checked again when it is decided. */
export function requestRaise(id: string, reason: string) {
  return viaApi<{ agent: Agent; approvalId: string } | null>(() => {
    gate("asking to raise an agent's autonomy");
    const a = findAgent(id); if (!a) return null;
    const why = raiseBlockReason(a); if (why) throw new SodError(why);
    const r = clampText(reason, 300); if (r.length < AUTONOMY.REASON_MIN) throw new SodError(`Give a reason of at least ${AUTONOMY.REASON_MIN} characters.`);
    const to = nextRung(a.autonomy) as string;
    assertDeciders(APPROVERS, [a.createdBy], NO_AGENT_DECIDER, raiseApprovers(a));
    const ap = requestApproval({ kind: "assistant.agent.autonomy", title: `Raise agent ${clampText(a.name, 80)} to ${to} (runs as ${a.runsAs})`, subject: a.id, payload: { id: a.id, from: a.autonomy, to, reason: r }, needs: raiseApprovers(a), approverRoles: APPROVERS, forbid: [a.createdBy].filter(Boolean) });
    a.pendingAutonomy = ap.id;
    wsLog("assistant.agent.autonomy_requested", `${a.name}: ${a.autonomy} → ${to} (${ap.id}; reason: ${r})`, "System");
    return { agent: a, approvalId: ap.id };
  }, () => post<{ agent: Agent; approvalId: string } | null>(`/assistant/agents/${enc(id)}/autonomy/raise`, { reason }));
}
/** Step down one rung at once (safe direction): any admin or owner, audited. */
export function lowerAutonomy(id: string) {
  return viaApi<Agent | null>(() => {
    gateDecide("lowering an agent's autonomy");
    const a = findAgent(id); if (!a) return null;
    const i = rungOf(a.autonomy);
    if (i <= 0) throw new SodError("Already at the lowest level.");
    const from = a.autonomy; a.autonomy = LADDER[i - 1]; if (i - 1 === 0) clearCert(a);
    wsLog("assistant.agent.autonomy_lowered", `${a.name}: ${from} → ${a.autonomy} by ${getActor().name}`, "System");
    return a;
  }, () => post<Agent | null>(`/assistant/agents/${enc(id)}/autonomy/lower`, {}));
}
/** Why the signed-in person cannot reject a change an acting agent already applied (null = may). */
export function flagBlockReason(r: AgentRun): string | null {
  const role = decideWhy("rejecting a change an agent applied"); if (role) return role;
  if (r.decision !== "Auto-applied") return "Only a change the agent applied on its own can be rejected afterwards.";
  return null;
}
/** Reject a change an acting agent applied. Safe direction, so anyone allowed may do it, including whoever ran it; a reason is required.
 *  The agent drops to the lowest rung at once (audited), and the rejection counts against its track record. */
export function rejectApplied(id: string, reason: string) {
  return viaApi<{ run: AgentRun; lowered: Agent | null } | null>(() => {
    gateDecide("rejecting a change an agent applied");
    const r = ASST.runs.find((x) => x.id === id); if (!r) return null;
    const why = flagBlockReason(r); if (why) throw new SodError(why);
    const text = clampText(reason, 300); if (text.length < AUTONOMY.REASON_MIN) throw new SodError(`Give a reason of at least ${AUTONOMY.REASON_MIN} characters.`);
    const me = getActor().name;
    r.decision = REJECTED_AFTER; r.decidedBy = me; r.decidedReason = text;
    wsLog("assistant.run.rejected_after_applying", `${r.agent}: ${r.change} (reason: ${text})`, "System");
    const a = r.agentId ? findAgent(r.agentId) : ASST.agents.find((x) => x.name === r.agent);
    let lowered: Agent | null = null;
    if (a && rungOf(a.autonomy) > 0) {
      const from = a.autonomy; a.autonomy = LADDER[0]; clearCert(a); lowered = a;
      wsLog("assistant.agent.autonomy_lowered", `${a.name}: ${from} → ${a.autonomy} automatically, after ${me} rejected an applied change`, "System");
    }
    return { run: r, lowered };
  }, () => post<{ run: AgentRun; lowered: Agent | null } | null>(`/assistant/runs/${enc(id)}/reject-applied`, { reason }));
}

/* Certification of acting agents (docs/security/SOD_MATRIX.md section 11, "Certification"). */
/** Drops every acting agent whose certification lapsed to the lowest rung (audited once each). Safe to call often; runs before every agent run. */
export function sweepCertifications(now = Date.now()): Agent[] {
  const out: Agent[] = []; if (API_ON) return out; // production: the server lowers lapsed agents (every load and before every run)
  const tell = (text: string) => { for (const p of DATA.people) if (memberRole(p) === ADMIN_ROLE && !p.suspended) notifyDemo(String(p.name), text, AGENTS_PAGE); }; // as the server's daily job 34
  const due: { name: string; until: number }[] = [];
  ASST.agents.forEach((a) => {
    if (rungOf(a.autonomy) > 0 && certDueSoon(a.certifiedUntil, now) && a.dueTold !== a.certifiedUntil) { a.dueTold = a.certifiedUntil; due.push({ name: a.name, until: a.certifiedUntil }); }
    if (rungOf(a.autonomy) > 0 && certState(a, now) === "lapsed") {
      const from = a.autonomy; const was = a.transition ? "transition period ended without recertification" : "certification lapsed";
      a.autonomy = LADDER[0]; clearCert(a); out.push(a);
      wsLog("assistant.agent.autonomy_lowered", `${a.name}: ${from} → ${a.autonomy} automatically, ${was}`, "System");
    }
  });
  if (due.length) tell(certDueText(due));
  if (out.length) tell(certEndedText(out.map((a) => a.name)));
  return out;
}
function cleanBlock(a: Agent): string | null {
  const n = trackSetting() || AUTONOMY.TRACK_DEFAULT; // recertification always needs a clean recent record, even when the raise threshold is off
  return trackRecord(a, ASST.runs, n).recentRejection ? `A person rejected one of its last ${n} changes. Lower it and let it earn its way back.` : null;
}
/** Why the signed-in person cannot ask to recertify this agent (null = may). */
export function recertBlockReason(a: Agent): string | null {
  const role = manageWhy("asking to recertify an agent"); if (role) return role;
  if (rungOf(a.autonomy) <= 0) return "Only an agent that acts on its own is certified.";
  if (stillPending(a.pendingRecert)) return "Recertification is already awaiting approval.";
  return cleanBlock(a);
}
/** Recertify an acting agent for another period. A four-eyes approval with the same people rules as a raise (two approvers for a service account). */
export function requestRecertify(id: string, reason: string) {
  return viaApi<{ agent: Agent; approvalId: string } | null>(() => {
    gate("asking to recertify an agent");
    sweepCertifications();
    const a = findAgent(id); if (!a) return null;
    const why = recertBlockReason(a); if (why) throw new SodError(why);
    const r = clampText(reason, 300); if (r.length < AUTONOMY.REASON_MIN) throw new SodError(`Give a reason of at least ${AUTONOMY.REASON_MIN} characters.`);
    assertDeciders(APPROVERS, [a.createdBy], NO_AGENT_DECIDER, raiseApprovers(a));
    const ap = requestApproval({ kind: "assistant.agent.recertify", title: `Recertify agent ${clampText(a.name, 80)} to keep acting (runs as ${a.runsAs})`, subject: a.id, payload: { id: a.id, reason: r }, needs: raiseApprovers(a), approverRoles: APPROVERS, forbid: [a.createdBy].filter(Boolean) });
    a.pendingRecert = ap.id;
    wsLog("assistant.agent.recertify_requested", `${a.name} (${ap.id}; reason: ${r})`, "System");
    return { agent: a, approvalId: ap.id };
  }, () => post<{ agent: Agent; approvalId: string } | null>(`/assistant/agents/${enc(id)}/recertify`, { reason }));
}


/* ---- production only (server/ws/assistant.ts) ---- */
export interface AskRecord { mod: string; id: string; label: string }
export type AskResult = { blocked: true; message: string; findings: { kind: string; where: string; count: number }[] } | { blocked: false; draftId: string; text: string; records: string[]; masked: boolean; model: string };
/** A question with the records the person chose and the earlier turns; the server checks for personal data before anything is sent. */
export const askServer = (question: string, records: AskRecord[], history: Msg[]) =>
  post<AskResult>("/assistant/ask", { question, records: records.map((r) => ({ mod: r.mod, id: r.id })), history: history.slice(-6).map((m) => ({ role: m.role, text: m.text })) });
export const markReviewed = (draftId: string) => post<{ ok: true }>(`/assistant/drafts/${enc(draftId)}/reviewed`, {});
export const setAiOn = (on: boolean) => post<{ pending?: boolean; enabled?: boolean }>("/assistant/ai", { on });
export const setPiiMode = (mode: "block" | "mask") => post<{ pending?: boolean; mode?: string }>("/assistant/pii-mode", { mode });
export const setTrackRecord = (n: number) => post<{ trackRecord: number }>("/assistant/track-record", { n });
