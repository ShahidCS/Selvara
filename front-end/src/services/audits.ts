/* Audits API stubs. In mock mode (default) each function performs the in-memory DATA mutation the prototype did and returns the result;
 * the caller then does wsLog / toast / bumpData. In http mode it would call the (not yet existing) API, which must re-check authorization. */
import { DATA, FW_SHORT } from "@/lib/data";
import { nowStamp } from "@/lib/format";
import { wsLog } from "@/lib/audit";
import { baseRole, getActor, SodError } from "@/lib/sod";
import { eligiblePeople, guard, isoDay, reasonText, roleReason, samePerson } from "@/lib/grcSod";
import { apiFetch, viaApi } from "./http";
import { API_ON } from "@/lib/rbac";
import { RISK_SNAPSHOTS } from "@/lib/risk";
import {
  AUDITOR_ACTS_ONLY, AUDITOR_NOT_ASSIGNED, AUDIT_REMOVE_LEAD, AUDIT_REMOVE_NOT_ASSIGNED, AUDIT_REMOVE_REASON, LOG_READ_AUDITOR_ONLY, LOG_SHARE, SNAPSHOT_READ, assignAuditorBlock, ADDED_AFTER_FREEZE, changedAfterFreeze, frozenBlock, frozenBy, frozenShareBlock, openAfterFreeze,
  leadOnlyBlock, logPeriodBlock, namesOtherEngagement, type AuditLeadAction, type FrozenKind,
} from "@/lib/rulesWs";
import { erAuditorAsked } from "@/lib/evidenceRequests";
import { auditorSees, auditorVersion, evidenceShareBlock } from "@/lib/evidenceVersions";
import { WS_AUDIT } from "@/lib/audit";
import { g4Meta, wsPost } from "./ws";
import { controlsReleasedDemo } from "./evidenceBacking";
import { demoPackCheck, demoPackDone } from "./exports";
import { ENGAGEMENT_REPORT, packText } from "@/lib/reportPacks";
import { engagementReport, reportLines } from "@/lib/engagementReport";
import { auditorWork, earlierFor, logEntryForAuditor, logShareEndedWith, noEarlier, workText } from "@/lib/engagementWork";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const AUDIT_FWS = ["ISO 27001", "SOC 2", "GDPR", "PCI DSS", "NIST CSF", "-"];
export const PBC_ORDER = ["Requested", "Outstanding", "Received"];
/** Progress per stage index (source: [0,40,85,100][i+1]). */
export const STAGE_PROGRESS = [0, 40, 85, 100];

/** Production: the same change on the server (under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const enc = encodeURIComponent;

export const FINDING_SEVS = ["Critical", "High", "Medium", "Low"];
/** A finding counts as open once management has it on its books (not a draft or a rejected draft, not closed). */
export const isOpenFinding = (f: any) => !["Closed", "Draft", "Rejected"].includes(f.status);
const today = () => isoDay();

export const findAudit = (id: string) => DATA.audits.find((a) => a.id === id);
export function auditInit(a: any) {
  if (a.auditorAccess === undefined) a.auditorAccess = "none";
  if (a.populationsFrozen === undefined) a.populationsFrozen = false;
  if (!a.irs) a.irs = [];
  return a;
}
/** Unique demo id with the source's numbering (`prefix + (base + count)`); bumps past ids already in use. */
export function nextId(prefix: string, base: number, list: { id: string }[]): string {
  let n = base + list.length;
  while (list.some((x) => x.id === prefix + n)) n++;
  return prefix + n;
}


const need = (id: string) => { const a = findAudit(id); if (!a) throw new SodError("Audit not found."); return auditInit(a); };
/** Management (admin/owner) owns the organisation's audit records. Auditors (and every other role) are read-only on them. */
export const whyCannotManage = (): string | null => roleReason("managing an audit", "admin", "owner");
/** GAP-026: a complete engagement is locked: the server refuses every management change and every request close, so the screen says so. */
export const AUDIT_LOCKED = "This engagement is complete and locked.";
export const whyLocked = (a: any): string | null => (a.stage === "Complete" ? AUDIT_LOCKED : null);
const leadName = (a: any) => String(a.lead).replace(/^[^,]+,\s*/, "");
/* Owner decision 2026-12-06 (item 8), as on the server (server/ws/audits.ts): an engagement has one lead External Auditor and may have more
   assigned auditors (`access.team`), inside the same access window. Any of them, while access is granted, sees the engagement and what is shared
   with it, raises information requests and evidence requests and drafts findings; closing a request and the report stay with the lead.
   Firm membership alone grants nothing. The demonstration names people; production compares user ids on the server. */
/** The engagement's lead auditor by name ("External, M. Blake" → "M. Blake"); "" for an internal engagement. */
export const leadAuditorOf = (a: any): string => (/^External/.test(String(a?.lead ?? "")) ? leadName(a) : "");
/** The auditors assigned besides the lead whose assignment has not ended (production: as the server sends them). */
export const teamOf = (a: any): { auditor: string; auditorId?: string; at: string; by?: string }[] => (Array.isArray(a?.access?.team) ? a.access.team : []).filter((m: any) => !m.endedAt);
const isLeadName = (a: any, name: string): boolean => !!leadAuditorOf(a) && samePerson(name, leadAuditorOf(a));
/** Whether the person (by name) is assigned to the engagement: its lead, or an auditor assigned besides them. */
export const assignedTo = (a: any, name: string): boolean => isLeadName(a, name) || teamOf(a).some((m) => samePerson(name, m.auditor));
/** Whether the signed-in auditor leads the engagement (production: the server says so, `myRole`). */
export const amLead = (a: any): boolean => (API_ON ? a?.myRole === "lead" : isLeadName(a, getActor().name));
/** Auditor actions (raise information requests, draft findings) need the auditor role, an engagement assigned to them and shared access. */
const notAuditor = (): string | null => (baseRole(getActor().roleId) === "auditor" ? null : AUDITOR_ACTS_ONLY);
const accessWhy = (a: any): string | null => (a.auditorAccess === "granted" ? null : a.auditorAccess === "ended" ? "Auditor access for this engagement has ended." : "Auditor access has not been granted for this engagement yet.");
export function whyCannotAuditorAct(a: any): string | null {
  // production: the server sends an auditor only the engagements assigned to them while access is live
  if (API_ON) return notAuditor() || accessWhy(a);
  return notAuditor() || (assignedTo(a, getActor().name) ? null : AUDITOR_NOT_ASSIGNED) || accessWhy(a);
}
/** Why the signed-in person may not take a lead-only auditor action (close an information request, generate the report). The server decides again. */
export const whyCannotLeadAct = (a: any, what: AuditLeadAction): string | null => whyCannotAuditorAct(a) || (amLead(a) ? null : leadOnlyBlock(what, leadAuditorOf(a)));
/** Whether the signed-in person may see the engagement at all: an auditor only one assigned to them (lead or assigned) while its access is
 *  live, as the server serves the list (server/ws/audits.ts liveFor); once access ends, it and what it shares are gone for every auditor. */
export const auditorMaySee = (a: any): boolean => API_ON || baseRole(getActor().roleId) !== "auditor" || (assignedTo(auditInit(a), getActor().name) && a.auditorAccess === "granted");
/* Owner decision 2026-12-29 (lib/engagementWork.ts, as on the server): an earlier auditor's work that was not handed over is not shown to the
   engagement's auditors now. Production: the server sends an auditor what they may see, and says when something is held back (`earlierHeld`). */
const withEarlier = (a: any): any => ({ ...a, access: { ...(a.access || {}), earlier: a.access?.earlier ?? (API_ON ? undefined : noEarlier()) } });
const workOf = (a: any, name: string) => auditorWork<any, any, any, any>(withEarlier(a), (author) => samePerson(author, name));
/** The engagement as the signed-in person sees it: management and other roles all of it. */
export function auditSeen(a: any): any {
  if (API_ON || baseRole(getActor().roleId) !== "auditor") return a;
  const w = workOf(auditInit(a), getActor().name); return w.any ? { ...a, irs: w.irs, findings: w.findings, tests: w.tests, verdicts: w.verdicts, earlierHeld: true } : a;
}
/** Whether a log entry tells of earlier work not handed over to the signed-in auditor (the demonstration's Activity leaves it out). */
export function hiddenFromMe(id: string, e: { action: string; target: string; actor: string }): boolean { const a = findAudit(id); return !!a && workOf(auditInit(a), getActor().name).hides(e, getActor().name); }
/** The engagements the signed-in person may see in the list. */
export const visibleAudits = (): any[] => DATA.audits.filter(auditorMaySee).map(auditSeen);
/** For an auditor, an engagement not assigned to them does not exist; one assigned whose access ended is refused by the action's own check
 *  ("Auditor access for this engagement has ended."), as the server's auditor routes answer. */
const needSeen = (id: string) => { const a = need(id); if (!API_ON && baseRole(getActor().roleId) === "auditor" && !assignedTo(auditInit(a), getActor().name)) throw new SodError("Audit not found."); return a; };
/** Production: an answered request is closed with the engagement, so only open ones block completion. */
const openIrs = (a: any) => (a.irs || []).filter((r: any) => (API_ON ? r.status === "Open" : r.status !== "Closed"));
const draftFindings = (a: any) => (a.findings || []).filter((f: any) => f.status === "Draft");
/** Reasons the engagement cannot be closed yet (null = may close). Open findings or outstanding requests only need a recorded reason. */
export function whyCannotComplete(a: any): string | null {
  if (draftFindings(a).length) return `${draftFindings(a).length} auditor-drafted finding(s) await a management decision.`;
  if (openIrs(a).length) return `${openIrs(a).length} information request(s) are still open.`;
  return null;
}
export const needsCloseReason = (a: any): boolean => (a.findings || []).some(isOpenFinding) || (a.pbc || []).some((p: any) => p.status !== "Received");

export function createAudit(input: { name: string; fw: string; auditor: string; scope: string }) {
  return viaApi(() => {
    guard(whyCannotManage());
    const id = nextId("AUD-", 10, DATA.audits); const me = getActor();
    DATA.audits.push({
      id, name: input.name, fw: input.fw, auditor: input.auditor || "Internal Audit", lead: "Internal, " + me.name, stage: "Planned",
      scope: input.scope || "To be defined", period: "Planning", progress: 0, opened: nowStamp().slice(0, 10), pbc: [], tests: [], findings: [],
    });
    return { id };
  }, () => post<{ id: string }>("/audits", input));
}
/** Whom management may give access as the engagement's lead (`id`: the member's in production, the person's name in the demonstration). */
export function leadCandidates(a: any): { id: string; name: string }[] {
  if (API_ON) { const lead = a.access?.auditorId; return [...g4Meta.get().auditors].sort((x, y) => Number(y.id === lead) - Number(x.id === lead)); }
  const lead = leadAuditorOf(a); const people = eligiblePeople("auditor").map((p) => ({ id: p.name, name: p.name })); const same = people.find((p) => samePerson(p.name, lead));
  return [...(same ? [same] : lead ? [{ id: lead, name: lead }] : []), ...people.filter((p) => p !== same)];
}
const isLeadNow = (a: any, who: string) => (API_ON ? a.access?.auditorId === who : isLeadName(a, who));
/** What the earlier work is that this lead would not see unless it is handed over ("" when there is none). */
export function earlierWorkFor(a: any, who: string): string {
  const x = withEarlier(a); return workText(auditorWork<any, any, any, any>({ ...x, access: { ...x.access, earlier: earlierFor(x, isLeadNow(a, who), false, 0) } }, (author) => (API_ON ? author === who : samePerson(author, who))).held);
}
/** What the engagement shares with its auditors now, in words, for the person who grants the access. */
export function grantShows(a: any): string[] {
  const sh = sharedOf(a); const n = (k: number, one: string, many: string) => (k ? [`${k} ${k === 1 ? one : many}`] : []); const share = logShareOf(a); const log = logShareEndedWith(a.access, share) ? null : share; const accepted = (a.findings ?? []).filter((f: any) => f.status !== "Draft" && f.status !== "Rejected").length;
  const items = [...n(sh.controls.length, "control", "controls"), ...n(sh.evidence.length, "evidence item", "evidence items"), ...n(sh.policies.length, "policy", "policies"), ...n(sharedSnapshotsOf(a).length, "risk register snapshot", "risk register snapshots")];
  return [`The engagement, its framework (${a.fw}) and its requests to the company (${(a.pbc ?? []).length})`, items.length ? `Shared records: ${items.join(", ")}` : "No shared records yet", ...(accepted ? [`Findings the company accepted (${accepted})`] : []),
    log ? `The audit log from ${log.from} to ${log.to}` : "None of the audit log"];
}
/** Management gives the engagement's lead auditor access. An earlier auditor's work is theirs to see only with `handOver`; the audit log is
 *  shared for one access only. `auditorId`: see leadCandidates (the demonstration: none keeps the lead). */
export function grantAuditorAccess(id: string, auditorId = "", until = "", handOver = false) {
  // a new grant starts with no assigned auditors besides the lead, as on the server
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage()); const same = !auditorId || isLeadName(a, auditorId); const who = same ? leadAuditorOf(a) : auditorId;
    if (!same && !eligiblePeople("auditor").some((p) => p.name === who)) throw new SodError("Choose the external auditor. Invite them in Team & Rules with the Auditor role first.");
    const left = earlierWorkFor(a, who); const earlier = earlierFor(withEarlier(a), same, handOver, Date.now());
    a.auditorAccess = "granted"; a.access = { ...(a.access || {}), team: [], earlier }; delete a.access.revokeReason; if (!same) a.lead = `External, ${who}`;
    wsLog("audit.auditor.access.granted", `${a.id} ${a.name} → ${who || a.auditor}${left ? `; earlier work ${handOver ? "" : "not "}handed over: ${left}` : ""}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/auditor-access`, { auditorId, until, handOver }));
}
/** The audit log is shared with the auditors who have access now: it ends with their access, as on the server. */
function endLogShareDemo(a: any, why = "auditor access ended"): void {
  const p = logShareOf(a); if (!p) return; delete a.logShare; wsLog("audit.log.unshared", `${a.id} ${a.name}: audit log ${p.from} to ${p.to}; ${why}`, "Audit");
}
/** The engagement's access ended: every assigned auditor's assignment ends with it. Returns the end of the entry naming them. */
function endTeamDemo(a: any): string {
  const ended = teamOf(a); const at = nowStamp(); const by = getActor().name;
  for (const m of ended) Object.assign(m, { endedAt: at, endedBy: by, ended: "access" });
  return ended.length ? `; assigned auditors' access ended too: ${ended.map((m) => m.auditor).join(", ")}` : "";
}
/** Completes the engagement and revokes the external auditor (and every assigned auditor). Blocked while drafts/requests are pending; open items need a recorded reason. */
export function endAuditorAccess(id: string, reason = "") {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage(), whyCannotComplete(a));
    const r = needsCloseReason(a) ? reasonText(reason, 10, "A reason for closing with open findings or outstanding requests") : String(reason).trim().slice(0, 500);
    a.auditorAccess = "ended"; const team = endTeamDemo(a);
    if (a.stage !== "Complete") { a.stage = "Complete"; a.progress = 100; }
    wsLog("audit.auditor.access.ended", `${a.id} by ${getActor().name}` + (r ? `: ${r}` : "") + team, "Audit"); endLogShareDemo(a);
    controlsReleasedDemo(sharedOf(a).controls);
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/auditor-access/end`, { reason }));
}
/** GAP-024: ends the external auditor's access now (the lead's and every assigned auditor's), with a reason, without completing the
 *  engagement (drafted findings and open requests stay for management; access can be granted again). As on the server. */
export function revokeAuditorAccess(id: string, reason: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage());
    if (a.auditorAccess !== "granted") throw new SodError("Auditor access is not granted.");
    const r = reasonText(reason, 10, "A reason for revoking auditor access");
    a.auditorAccess = "ended"; a.access = { ...(a.access || {}), revokeReason: r }; const team = endTeamDemo(a);
    wsLog("audit.auditor.access.revoked", `${a.id} ${a.name} by ${getActor().name}; the engagement stays at ${a.stage}${team}; reason: ${r}`, "Audit"); endLogShareDemo(a);
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/auditor-access/revoke`, { reason }));
}
/** The members management may assign to the engagement besides its lead: people with the Auditor role who are neither the lead nor assigned
 *  already (production: the auditors the server lists, by member id; the demonstration: the auditor personas, by name). */
export function assignableAuditors(a: any): { id: string; name: string }[] {
  if (API_ON) return g4Meta.get().auditors.filter((p) => p.id !== a.access?.auditorId && !teamOf(a).some((m) => m.auditorId === p.id));
  return eligiblePeople("auditor").filter((p) => !isLeadName(a, p.name) && !teamOf(a).some((m) => samePerson(m.auditor, p.name))).map((p) => ({ id: p.name, name: p.name }));
}
/** Owner decision 2026-12-06: management assigns another auditor to the engagement, inside its access window (`who`: a member id in
 *  production, a persona's name in the demonstration). The server checks every rule again. */
export function assignAuditor(id: string, who: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage(), whyLocked(a));
    const person = eligiblePeople("auditor").find((p) => p.name === who); const team = teamOf(a);
    guard(assignAuditorBlock({ accessLive: a.auditorAccess === "granted", auditor: !!person, name: who, lead: isLeadName(a, who), assigned: team.some((m) => samePerson(m.auditor, who)), count: team.length }));
    const me = getActor().name; const kept = (a.access?.team ?? []).filter((m: any) => !samePerson(m.auditor, who));
    a.access = { ...(a.access || {}), team: [...kept, { auditor: who, at: nowStamp(), by: me }] };
    wsLog("audit.auditor.assigned", `${a.id} ${a.name}: ${who} assigned by ${me}, lead ${leadAuditorOf(a)}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/auditors`, { auditorId: who }));
}
/** Removes one assigned auditor (never the lead: revoking access ends everyone's), with a reason of at least 10 characters (`who`: their member
 *  id in production, their name in the demonstration). Only their access ends. */
export function removeAssignedAuditor(id: string, who: string, reason: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage(), whyLocked(a));
    if (isLeadName(a, who)) throw new SodError(AUDIT_REMOVE_LEAD);
    const m = teamOf(a).find((x) => samePerson(x.auditor, who)); if (!m) throw new SodError(AUDIT_REMOVE_NOT_ASSIGNED);
    const r = reasonText(reason, 10, AUDIT_REMOVE_REASON); const me = getActor().name;
    Object.assign(m, { endedAt: nowStamp(), endedBy: me, ended: "removed", reason: r });
    wsLog("audit.auditor.removed", `${a.id} ${a.name}: ${m.auditor} removed by ${me}; the lead and the other assigned auditors keep their access; reason: ${r}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/auditors/${enc(who)}/remove`, { reason }));
}
/** GAP-025: from now until the engagement is complete, the controls, evidence and policies it shares cannot change, and nothing is
 *  withdrawn or added (BP-002; the list is stored as it is now). */
export function freezePopulations(id: string) {
  return viaApi(() => { const a = need(id); guard(whyCannotManage()); if (a.populationsFrozen) throw new SodError("Populations are already frozen."); a.populationsFrozen = true; a.frozenBy = getActor().name; a.frozenAt = nowStamp();
    const sh = sharedOf(a); a.frozenItems = { controls: [...sh.controls], evidence: [...sh.evidence], policies: [...sh.policies], snapshots: [...sharedSnapshotsOf(a)] }; return true; }, () => post<boolean>(`/audits/${enc(id)}/populations/freeze`, {}));
}
/** The stage after this one, or null once the engagement is complete (a stage not in the list restarts at Planned, as before). */
export const nextStage = (a: any): string | null => DATA.auditStages[DATA.auditStages.indexOf(a.stage) + 1] ?? null;
/** Moves the engagement to the next stage and writes the audit entry. Completing locks it, so it follows the same rules as "Complete & end
 *  auditor access": nothing waiting for a decision, and a reason when findings or requests are still open. Any other move can be undone. */
export function advanceStage(id: string, reason = "") {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage());
    const i = DATA.auditStages.indexOf(a.stage);
    if (i < DATA.auditStages.length - 1) {
      const from = String(a.stage); const next = DATA.auditStages[i + 1]; const me = getActor().name;
      let why = "";
      if (next === "Complete") {
        guard(whyCannotComplete(a));
        if (a.auditorAccess === "granted") throw new SodError("Use \"Complete & end auditor access\" so the external auditor is revoked and the reason is recorded.");
        why = needsCloseReason(a) ? reasonText(reason, 10, "A reason for closing with open findings or outstanding requests") : String(reason).trim().slice(0, 500);
      }
      a.stage = next; a.progress = Math.min(100, STAGE_PROGRESS[i + 1]);
      a.lastAdvance = next === "Complete" ? undefined : { from, to: next, by: me };
      wsLog("audit.stage.advanced", `${a.id} ${a.name} → ${next}` + (next === "Complete" ? ` by ${me}` + (why ? `: ${why}` : "") : ""), "Audit");
      if (next === "Complete") { controlsReleasedDemo(sharedOf(a).controls); endLogShareDemo(a, "the engagement was completed"); }
      return { stage: a.stage as string };
    }
    return null;
  }, () => post<{ stage: string } | null>(`/audits/${enc(id)}/advance`, { reason }));
}
/** Undoes the latest stage move (the toast's Undo). The same management check as advancing; only the person who made the move; only while the
 *  engagement is still at the stage that move reached (`from`); never back to Planned while an external auditor has access. Audited. */
export function revertStage(id: string, from: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage());
    if (a.stage === "Complete") throw new SodError(AUDIT_LOCKED);
    const last = a.lastAdvance as { from: string; to: string; by: string } | undefined;
    if (!last || last.to !== a.stage || a.stage !== from) throw new SodError("Only the latest stage move can be undone, while the engagement is still at that stage.");
    if (!samePerson(getActor().name, last.by)) throw new SodError("Only the person who moved the stage can undo it.");
    if (last.from === "Planned" && a.auditorAccess === "granted") throw new SodError("Auditor access is live, so the engagement stays in Fieldwork. End the access first.");
    a.stage = last.from; a.progress = STAGE_PROGRESS[Math.max(0, DATA.auditStages.indexOf(last.from))]; a.lastAdvance = undefined;
    wsLog("audit.stage.reverted", `${a.id} ${a.name}: ${from} → ${a.stage} (undo by ${getActor().name})`, "Audit");
    return { stage: a.stage as string };
  }, () => post<{ stage: string }>(`/audits/${enc(id)}/stage/undo`, { from }));
}
/** Management PBC items: only management advances them (auditors raise information requests instead). */
export function cyclePbc(id: string, pid: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage()); const p = a.pbc.find((x: any) => x.id === pid);
    if (!p) return null;
    p.status = PBC_ORDER[(PBC_ORDER.indexOf(p.status) + 1) % PBC_ORDER.length];
    return { id: p.id as string, status: p.status as string };
  }, () => post<{ id: string; status: string } | null>(`/audits/${enc(id)}/pbc/${enc(pid)}/advance`, {}));
}
export function addPbc(id: string, input: { item: string; owner: string; ownerId?: string }) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage()); const pid = "PBC-" + (50 + a.pbc.length);
    a.pbc.push({ id: pid, item: input.item, owner: input.owner || "Unassigned", by: getActor().name, status: "Requested" });
    return { id: pid };
  }, () => post<{ id: string }>(`/audits/${enc(id)}/pbc`, input));
}
/** Management accepts a finding into an issue (auditors cannot create issues). A drafted finding becomes Open on acceptance. */
export function promoteFinding(id: string, fid: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage()); const f = a.findings.find((x: any) => x.id === fid);
    if (!f || f.issue || f.status === "Closed" || f.status === "Rejected") return null;
    const me = getActor(); const iid = nextId("R-", 60, DATA.issues);
    const wasDraft = f.status === "Draft";
    DATA.issues.unshift({ id: iid, title: f.title, sev: f.sev, status: "Open", owner: /^Internal/.test(a.lead) ? leadName(a) : me.name, due: "Due 14d", createdBy: me.name, source: `${a.id}/${f.id}` });
    f.issue = iid; if (wasDraft) { f.status = "Open"; f.acceptedBy = me.name; f.acceptedAt = today(); }
    wsLog("audit.finding.promoted", `${a.id} ${f.id} → ${iid}${wasDraft ? " (accepted draft by " + f.draftedBy + ")" : ""} by ${me.name}`, "Audit");
    return { iid, title: f.title as string };
  }, async () => { const r = await post<{ issue: string }>(`/audits/${enc(id)}/findings/${enc(fid)}/issue`, {}); return { iid: r.issue, title: "" }; });
}
/** GAP-023 (demonstration; the server does the same in server/ws/issues.ts): the finding accepted as an issue follows it, Closed when the
 *  issue is closed and Open again when it is reopened, audited. */
export function followFindingDemo(issueId: string, closed: boolean, how: string) {
  for (const a of DATA.audits) {
    const f = (a.findings as any[]).find((y) => y.issue === issueId); if (!f) continue;
    if (closed ? f.status !== "Open" : f.status !== "Closed") return;
    const me = getActor().name;
    if (closed) Object.assign(f, { status: "Closed", closedBy: me, closedAt: today(), closedHow: `issue ${issueId} ${how}` });
    else { f.status = "Open"; delete f.closedBy; delete f.closedAt; delete f.closedHow; }
    wsLog(closed ? "audit.finding.closed" : "audit.finding.reopened", `${a.id} ${f.id}: issue ${issueId} ${how} by ${me}`, "Audit");
    return;
  }
}
export function rejectFinding(id: string, fid: string, reason: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage()); const f = a.findings.find((x: any) => x.id === fid);
    if (!f || f.status !== "Draft") throw new SodError("Only a drafted finding can be declined.");
    f.status = "Rejected"; f.rejectedReason = reasonText(reason, 10, "A reason"); f.rejectedBy = getActor().name;
    wsLog("audit.finding.rejected", `${a.id} ${f.id} by ${f.rejectedBy}: ${f.rejectedReason}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/findings/${enc(fid)}/reject`, { reason }));
}
/** Auditors draft findings; management decides. */
export function draftFinding(id: string, input: { title: string; sev: string; rec: string }) {
  return viaApi(() => {
    const a = needSeen(id); guard(whyCannotAuditorAct(a));
    if (!FINDING_SEVS.includes(input.sev)) throw new SodError("Unknown severity.");
    const fid = "F-" + String(a.findings.length + 1).padStart(2, "0");
    a.findings.push({ id: fid, title: input.title, sev: input.sev, status: "Draft", rec: input.rec, issue: "", draftedBy: getActor().name });
    wsLog("audit.finding.drafted", `${a.id} ${fid} (${input.sev}) by ${getActor().name}`, "Audit");
    return { id: fid };
  }, () => post<{ id: string }>(`/audits/${enc(id)}/findings`, input));
}
export function raiseInformationRequest(id: string, item: string) {
  return viaApi(() => {
    const a = needSeen(id); guard(whyCannotAuditorAct(a));
    const rid = "IR-" + String(a.irs.length + 1).padStart(2, "0");
    a.irs.push({ id: rid, item, by: getActor().name, at: today(), status: "Open", response: "" });
    wsLog("audit.ir.raised", `${a.id} ${rid} by ${getActor().name}`, "Audit");
    return { id: rid };
  }, () => post<{ id: string }>(`/audits/${enc(id)}/information-requests`, { item }));
}
export function respondInformationRequest(id: string, rid: string, response: string) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage()); const r = a.irs.find((x: any) => x.id === rid);
    if (!r || r.status !== "Open") throw new SodError("The request is not open.");
    r.response = reasonText(response, 5, "A response"); r.status = "Answered"; r.answeredBy = getActor().name;
    wsLog("audit.ir.answered", `${a.id} ${rid} by ${r.answeredBy}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/information-requests/${enc(rid)}/respond`, { response }));
}
export function closeInformationRequest(id: string, rid: string) {
  return viaApi(() => {
    const a = needSeen(id); guard(whyCannotLeadAct(a, "closeIr")); const r = auditSeen(a).irs.find((x: any) => x.id === rid);
    if (!r) throw new SodError("Request not found.");
    if (r.status === "Closed") throw new SodError("The request is already closed.");
    r.status = "Closed"; wsLog("audit.ir.closed", `${a.id} ${rid} by ${getActor().name}`, "Audit"); return true;
  }, () => post<boolean>(`/audits/${enc(id)}/information-requests/${enc(rid)}/close`, {}));
}
/** Whether the signed-in person may generate the engagement report: an auditor only as the engagement's lead (owner decision 2026-12-06); other
 *  roles as before (production: management; the server decides). */
export const whyCannotReport = (a: any): string | null => (isAuditor() ? whyCannotLeadAct(a, "report") : null);
/** Plain-text draft report (downloaded as text/plain; never rendered as HTML). */
export function exportReport(id: string, stepUp?: string) {
  return viaApi(() => {
    const all = needSeen(id); guard(whyCannotReport(all)); const a = auditSeen(all); // an auditor's report holds what they see
    // the same checks as an export of Audits (lib/reportPacks.ts ENGAGEMENT_REPORT)
    const pass = demoPackCheck(ENGAGEMENT_REPORT, stepUp); const { cell, ...p } = packText();
    const file = p.file(`${a.id}-report.txt`, [`AUDIT REPORT (DRAFT) — ${cell(a.id, "Name", a.name)}`, "", ...reportLines(engagementReport(a, cell)), "Draft only. Requires human review before use."].join("\n"));
    const done = demoPackDone(ENGAGEMENT_REPORT, pass, file.rows, { q: a.id }, file.rest); wsLog("audit.report.generated", `${a.id} ${a.name}; ${done.about}`, done.security ? "Security" : "Audit");
    return file.content;
  }, async () => (await apiFetch<{ content: string }>(`/ws/audits/${enc(id)}/report`, { method: "POST", body: JSON.stringify(stepUp ? { stepUp } : {}) })).content);
}

/* ---------- What management shares with an engagement's auditor ---------- */
/** The three lists an engagement shares with its auditor (server: `Audit.shared`; missing means nothing shared). */
export const SHARE_KINDS = ["controls", "evidence", "policies"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
export const SHARE_MAX = 500;
export const sharedOf = (a: any): Record<ShareKind, string[]> => ({ controls: a?.shared?.controls ?? [], evidence: a?.shared?.evidence ?? [], policies: a?.shared?.policies ?? [] });
const KIND_OF = { controls: "control", evidence: "evidence", policies: "policy" } as const;
/** BP-002: whether an auditor asked for this evidence, for this engagement, through a request it was submitted for (the demonstration's rule;
 *  in production the server decides, and the screen offers only these). */
export const auditorAskedFor = (a: any, evidenceId: string): boolean => ((DATA as any).evidenceRequests ?? []).some((x: any) => (x.evidenceIds ?? []).includes(evidenceId) && erAuditorAsked(x, a.id, (w) => assignedTo(a, w.name)));
/** BP-002 (the demonstration): refuses a change to what a frozen engagement shares and logs the refused attempt, as the server does. */
function guardFrozenShare(a: any, kind: FrozenKind | "snapshot", itemId: string, on: boolean, asked = false): void {
  const why = frozenShareBlock(a, kind, itemId, on, asked); if (!why) return;
  wsLog("audit.populations.change_refused", `${kind === "snapshot" ? "risk register snapshot" : kind} ${itemId}: ${on ? "sharing" : "withdrawal from sharing"} by ${getActor().name} refused; populations frozen for ${a.id} ${a.name}`, "Audit");
  throw new SodError(why);
}
/** Management adds (on) or removes one record from what the engagement's auditor may see. The server checks it again. */
export function setShared(id: string, kind: ShareKind, itemId: string, on: boolean) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage());
    if (a.stage === "Complete") throw new SodError(AUDIT_LOCKED);
    if (!SHARE_KINDS.includes(kind)) throw new SodError("Choose controls, evidence or policies.");
    const sh = sharedOf(a); const has = sh[kind].includes(itemId);
    if (on) {
      if (has) return true;
      if (!(DATA as any)[kind].some((x: any) => x.id === itemId)) throw new SodError("Unknown item: choose one of the company's records.");
      guardFrozenShare(a, KIND_OF[kind], itemId, true, kind === "evidence" && auditorAskedFor(a, itemId));
      if (kind === "evidence") guard(evidenceShareBlock(itemId, DATA.evidence.find((x) => x.id === itemId)?.review?.status)); // BP-013
      if (sh[kind].length >= SHARE_MAX) throw new SodError(`At most ${SHARE_MAX} ${kind} can be shared with one engagement.`);
      sh[kind] = [...sh[kind], itemId]; if (kind === "controls") DATA.controls.find((c) => c.id === itemId)!.used = true; // BP-015: never deleted from now on
    } else {
      if (!has) return true;
      guardFrozenShare(a, KIND_OF[kind], itemId, false);
      sh[kind] = sh[kind].filter((x) => x !== itemId);
    }
    a.shared = sh;
    wsLog(on ? "audit.shared.added" : "audit.shared.removed", `${a.id} ${a.name}: ${kind} ${itemId} by ${getActor().name}${on && a.populationsFrozen ? ADDED_AFTER_FREEZE : ""}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/shared`, { kind, id: itemId, on }));
}
const isAuditor = () => baseRole(getActor().roleId) === "auditor";
/** The signed-in auditor's engagements whose access is live (production: the server sends an auditor only those). Empty for other roles. */
export const myEngagements = (): any[] => (isAuditor() ? DATA.audits.filter((a) => !whyCannotAuditorAct(auditInit(a))).map(auditSeen) : []);
/** The framework an engagement names ("ISO 27001") as the id the frameworks data uses, or null. */
export const fwIdOf = (fw: string): string | null =>
  Object.entries(FW_SHORT).find(([k, v]) => v === fw && DATA.frameworks.some((f) => f.id === k))?.[0] ?? DATA.frameworks.find((f) => f.name === fw)?.id ?? null;
export interface AuditorScope { frameworks: Set<string>; controls: Set<string>; evidence: Set<string>; policies: Set<string>; /** the live engagements themselves (engagement-level evidence requests) */ engagements: Set<string> }
/** What an external auditor may see in Frameworks, Controls, Evidence and Policies: their live engagements' frameworks and what management
 *  shared with them. Null when nothing is limited: other roles, and production, where the server sends an auditor only this (server/ws/audits.ts). */
export function auditorScope(): AuditorScope | null {
  if (API_ON || !isAuditor()) return null;
  return scopeOf(myEngagements());
}
function scopeOf(engagements: any[]): AuditorScope {
  const s: AuditorScope = { frameworks: new Set(), controls: new Set(), evidence: new Set(), policies: new Set(), engagements: new Set() };
  for (const a of engagements) {
    s.engagements.add(a.id);
    const fw = fwIdOf(a.fw); if (fw) s.frameworks.add(fw);
    const sh = sharedOf(a); for (const k of SHARE_KINDS) for (const x of sh[k]) if (k !== "evidence" || DATA.evidence.some((e) => e.id === x && auditorSees(e))) s[k].add(x); // BP-013: evidence once a version of it was accepted
  }
  return s;
}
/** Phase 4c follow-up 3 (the demonstration): the same scope for a named external auditor (a company admin adds one to an evidence request only
 *  within it): the engagements they lead or are assigned to whose access is granted. Production: the server decides (server/ws/audits.ts auditorScopeOf). */
export const auditorScopeFor = (name: string): AuditorScope =>
  scopeOf(DATA.audits.filter((a) => assignedTo(auditInit(a), name) && a.auditorAccess === "granted"));
/** Whether an engagement's auditor access is live (the demonstration: granted and not complete). Engagement-level evidence requests of one that
 *  is not are left to the company admins. Production: the server decides. */
export const engagementLive = (id: string): boolean => { const a = findAudit(id); return !!a && auditInit(a).auditorAccess === "granted" && a.stage !== "Complete"; };
/** Puts a record in what the engagement shares with its auditor, as management's share does (the acceptance of what an engagement-level
 *  evidence request produced uses it); recorded. The demonstration's copy of the server's addShared. */
export function addSharedDemo(id: string, kind: ShareKind, itemId: string, how: string, asked = false): "added" | "already" | "complete" | "frozen" | "full" {
  const a = findAudit(id); if (!a) return "complete";
  const sh = sharedOf(auditInit(a));
  if (sh[kind].includes(itemId)) return "already";
  if (a.stage === "Complete") return "complete";
  if (frozenShareBlock(a, KIND_OF[kind], itemId, true, asked)) return "frozen";
  if (sh[kind].length >= SHARE_MAX) return "full";
  sh[kind] = [...sh[kind], itemId]; a.shared = sh;
  wsLog("audit.shared.added", `${a.id} ${a.name}: ${kind} ${itemId} ${how}${a.populationsFrozen ? ADDED_AFTER_FREEZE : ""}`, "Audit");
  return "added";
}
/** Whether the signed-in person may see this record (always, unless they are an auditor and it is outside their scope). */
export const inAuditorScope = (kind: keyof AuditorScope, id: string): boolean => { const s = auditorScope(); return !s || s[kind].has(id); };
/** What an engagement shares, as the signed-in person may know it: an auditor is told of accepted evidence only (BP-013; production: the server). */
export function sharedSeen(a: any): ReturnType<typeof sharedOf> { const sh = sharedOf(a); return auditorScope() ? { ...sh, evidence: sh.evidence.filter((x) => inAuditorScope("evidence", x)) } : sh; }
/** The records of a list the signed-in person may see; an auditor gets the accepted version of evidence (BP-013). */
export function scoped<T extends { id: string }>(kind: keyof AuditorScope, list: T[]): T[] { const s = auditorScope(); if (!s) return list; const seen = list.filter((x) => s[kind].has(x.id)); return kind === "evidence" ? seen.map((x) => auditorVersion(x as any) ?? x) as T[] : seen; }
/** Tests the signed-in person may see: for an auditor, those supporting a control in their scope, each naming only the controls in it. */
export function scopedTests<T extends { controls: string[] }>(list: T[]): T[] {
  const s = auditorScope(); if (!s) return list;
  return list.filter((x) => x.controls.some((c) => s.controls.has(c))).map((x) => ({ ...x, controls: x.controls.filter((c) => s.controls.has(c)) }));
}

/* ---------- GAP-025: frozen populations are a lock ---------- */
/** Why this record cannot change now: an engagement (not complete) with frozen populations shares it. Null when it may. Production: the
 *  server decides (server/ws/audits.ts assertNotFrozen); the screens read the same rule from the engagements they have. */
export function frozenReason(kind: FrozenKind, id: string): string | null {
  const a = frozenBy((DATA.audits || []).map(auditInit), kind, id); return a ? frozenBlock(kind, id, a) : null;
}
/** The demonstration's lock: refuses (SodError) a change to a frozen record, naming the engagement, and logs the refused attempt. */
export function assertNotFrozen(kind: FrozenKind, id: string, what: string): void {
  const a = frozenBy((DATA.audits || []).map(auditInit), kind, id); if (!a) return;
  wsLog("audit.populations.change_refused", `${kind} ${id}: ${what} by ${getActor().name} refused; populations frozen for ${a.id} ${a.name}`, "Audit");
  throw new SodError(frozenBlock(kind, id, a));
}
/** BP-002: the same lock for a review of evidence, or submitting it again for its request (the demonstration's copy of the server's
 *  assertEvidenceOpen; `own`: a new version or file outside a request). Returns what the audit entry adds. */
export function assertEvidenceOpen(id: string, what: string, own = false): string {
  const e: any = DATA.evidence.find((x: any) => x.id === id);
  const open = own && e?.requestIds?.length ? null : openAfterFreeze((DATA.audits || []).map(auditInit), id, e);
  if (open) return changedAfterFreeze(open, id);
  assertNotFrozen("evidence", id, what); return "";
}

/* ---------- GAP-021: risk register snapshots, shared only by an explicit choice ---------- */
/** The snapshots management shared with this engagement (missing: none). Nothing is shared by an access window alone. */
export const sharedSnapshotsOf = (a: any): string[] => (Array.isArray(a?.sharedSnapshots) ? a.sharedSnapshots : []);
/** Management shares (on) or stops sharing one risk register snapshot with the engagement's auditor. The server checks it again. */
export function setSnapshotShared(id: string, snapshotId: string, on: boolean) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotManage());
    if (a.stage === "Complete") throw new SodError(AUDIT_LOCKED);
    const ids = sharedSnapshotsOf(a); const has = ids.includes(snapshotId);
    if (on) {
      if (has) return true;
      if (!RISK_SNAPSHOTS.some((s) => s.id === snapshotId)) throw new SodError("Unknown snapshot: choose one of the register's snapshots.");
      guardFrozenShare(a, "snapshot", snapshotId, true);
      if (ids.length >= SHARE_MAX) throw new SodError(`At most ${SHARE_MAX} snapshots can be shared with one engagement.`);
      a.sharedSnapshots = [...ids, snapshotId];
    } else {
      if (!has) return true;
      guardFrozenShare(a, "snapshot", snapshotId, false);
      a.sharedSnapshots = ids.filter((x) => x !== snapshotId);
    }
    wsLog(on ? "audit.snapshot.shared" : "audit.snapshot.unshared", `${a.id} ${a.name}: risk register snapshot ${snapshotId} by ${getActor().name}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/snapshots`, { snapshotId, on }));
}
/** GAP-022: why the signed-in person may not download a shared snapshot here: as in Risk, only a Company Admin among management (the
 *  engagement's own auditor downloads what is shared with them). The server refuses the same. */
export const whyCannotReadSnapshot = (): string | null => (baseRole(getActor().roleId) === "auditor" ? null : roleReason(SNAPSHOT_READ, "admin"));
/** Production: a risk register snapshot shared with this engagement's auditor, as JSON text for download. */
export async function sharedSnapshot(id: string, sid: string): Promise<string> {
  return JSON.stringify(await apiFetch<unknown>(`/ws/audits/${enc(id)}/snapshots/${enc(sid)}`), null, 2);
}

/* ---------- GAP-071: one period of the company audit log, shared with an engagement's External Auditor ---------- */
export interface LogShare { from: string; to: string; by: string; at: string }
/** The period of the audit log shared with this engagement (null: none of it). Nothing is shared by granting access alone. */
export const logShareOf = (a: any): LogShare | null => (a?.logShare && typeof a.logShare.from === "string" ? a.logShare : null);
/** Why the signed-in person may not share the audit log with an engagement: Company Admins only (they read the log). The server refuses the same. */
export const whyCannotShareLog = (): string | null => roleReason(LOG_SHARE, "admin");
/** A Company Admin shares one period (`from` and `to`, calendar days, both included) of the company audit log with the engagement's auditor,
 *  in place of any earlier one; `null` stops sharing it. The server checks every rule again. */
export function setLogShare(id: string, period: { from: string; to: string } | null) {
  return viaApi(() => {
    const a = need(id); guard(whyCannotShareLog());
    if (a.stage === "Complete") throw new SodError(AUDIT_LOCKED);
    const was = logShareOf(a); const me = getActor().name;
    if (!period) {
      if (!was) return true;
      delete a.logShare;
      wsLog("audit.log.unshared", `${a.id} ${a.name}: audit log ${was.from} to ${was.to} by ${me}`, "Audit"); return true;
    }
    guard(logPeriodBlock(period.from, period.to, today()));
    if (was && was.from === period.from && was.to === period.to) return true;
    a.logShare = { from: period.from, to: period.to, by: me, at: nowStamp() };
    wsLog("audit.log.shared", `${a.id} ${a.name}: audit log ${period.from} to ${period.to} by ${me}${was ? ` (was ${was.from} to ${was.to})` : ""}`, "Audit");
    return true;
  }, () => post<boolean>(`/audits/${enc(id)}/log-share`, period ? { from: period.from, to: period.to } : { on: false }));
}
export interface SharedLogEntry { seq: number; at: string; atMs?: number; actor: string; action: string; target: string; cat: string; hash: string; prev: string; onBehalfOf?: string }
export interface SharedLogPage { period: { from: string; to: string }; entries: SharedLogEntry[]; next: number | null }
/** Why the signed-in person may not read this engagement's shared audit log: only its auditor, while their access is live, once a period is shared. */
export function whyCannotReadSharedLog(a: any): string | null {
  if (!isAuditor()) return LOG_READ_AUDITOR_ONLY;
  return whyCannotAuditorAct(a) || (logShareOf(a) ? null : "No part of the audit log is shared with this engagement.");
}
const LOG_PAGE = 200;
/** The engagement's auditor reads the shared period, newest first, a page at a time (`before`: the `next` of the page before). Each page read
 *  is recorded. Entries that name another engagement are left out. */
export function readSharedLog(id: string, before: number | null = null): Promise<SharedLogPage> {
  return viaApi(() => {
    const a = needSeen(id); guard(whyCannotReadSharedLog(a)); const p = logShareOf(a)!;
    const inPeriod = WS_AUDIT.filter((e) => { const day = e.at.slice(0, 10); return day >= p.from && day <= p.to && (before == null || e.seq < before); }).reverse();
    const read = inPeriod.slice(0, LOG_PAGE); const next = inPeriod.length > LOG_PAGE ? read[read.length - 1].seq : null;
    const entries = read.filter((e) => !namesOtherEngagement(`${e.action} ${e.target}`, a.id) && !hiddenFromMe(a.id, e)).map(logEntryForAuditor).map(({ seq, at, actor, action, target, cat, hash, prev }) => ({ seq, at, actor, action, target, cat, hash, prev }));
    wsLog("audit.log.read", `${a.id} ${a.name}: ${entries.length} entr${entries.length === 1 ? "y" : "ies"} of ${p.from} to ${p.to}${before ? ` before entry ${before}` : ""} by ${getActor().name}`, "Audit");
    return { period: { from: p.from, to: p.to }, entries, next };
  }, () => apiFetch<SharedLogPage>(`/ws/audits/${enc(id)}/log${before ? `/before/${before}` : ""}`));
}

/* ---------- phase 4e: engagement type and period, verdicts on evidence, engagement tests (production; the demonstration keeps its seed) ---------- */
const DEMO_4E = "The demonstration does not record this; it runs on the server.";
/** Management sets the engagement type and the period it covers, until the populations are frozen. */
export const setEngagementPeriod = (id: string, type: string, periodFrom: string, periodTo: string) =>
  viaApi<{ period: string }>(() => { throw new SodError(DEMO_4E); }, () => post<{ period: string }>(`/audits/${enc(id)}/period`, { type, periodFrom, periodTo }));
/** An assigned auditor's verdict on evidence shared with the engagement. */
export const setEvidenceVerdict = (id: string, evidenceId: string, verdict: "Sufficient" | "Insufficient", comment: string) =>
  viaApi<{ verdict: string }>(() => { throw new SodError(DEMO_4E); }, () => post<{ verdict: string }>(`/audits/${enc(id)}/evidence/${enc(evidenceId)}/verdict`, { verdict, comment }));
/* An assigned auditor's control test, in two steps (owner decision 2026-12-29): the server draws the sample from a seed it stores; the result
   is recorded for that sample. Drawing it again needs a reason. */
export interface DrawnSample { id: string; picked: number[]; seed: string }
export const drawEngagementSample = (id: string, x: { controlId: string; procedure: string; population: number; sample: number }) =>
  viaApi<DrawnSample>(() => { throw new SodError(DEMO_4E); }, () => post<DrawnSample>(`/audits/${enc(id)}/tests`, x));
export const redrawEngagementSample = (id: string, testId: string, x: { reason: string; population: number; sample: number }) =>
  viaApi<DrawnSample>(() => { throw new SodError(DEMO_4E); }, () => post<DrawnSample>(`/audits/${enc(id)}/tests/${enc(testId)}/redraw`, x));
/** `seed`: the sample the auditor looked at (the server refuses a result for any other). */
export const recordEngagementResult = (id: string, testId: string, x: { result: string; note: string; seed: string }) =>
  viaApi<{ id: string; result: string }>(() => { throw new SodError(DEMO_4E); }, () => post<{ id: string; result: string }>(`/audits/${enc(id)}/tests/${enc(testId)}/result`, x));
/** Whether the next step of this test is the signed-in auditor's: they drew the sample, or they lead the engagement. */
export const myTestStep = (a: any, t: any): boolean => isAuditor() && !t.result && !!t.seed && (amLead(a) || t.by === getActor().name);
