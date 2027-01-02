/* Incidents in My Work (docs/security/SOD_MATRIX.md section 41): the tasks an incident gives to a person, and who is shown a request about one. The
   server (server/ws/insight.ts, server/ws/namedApprover.ts) and the demonstration (lib/approvalsWaiting.ts) build them here, so nobody sees a task for
   an incident they may not see, or a decision they would be refused. A display aid only: every action checks its rule again. Pure. */
import type { ActionItem } from "./actionable";
import type { Tier } from "./governance";
import { breachDeciders, confirmBlock, currentDecision, decideBlock, decisionMissing, type BreachSetting, type DutyMember } from "./incidentDecision";
import { BREACH_KIND, CLOSE_KIND, INCIDENT_APPROVALS, RULE_KIND } from "./incidentKinds";
import { DAY, dueTextOf, momentText, nearestDue, ruleDecideBlock, type IncidentRule } from "./incidentRules";
import { closeDecideBlock, nextStep } from "./incidentSteps";
import { incPathFor, isFinal, isHandler, isLead, isManager, NOT_FOUND, seesIncident, type Incident, type IncidentDecision, type IncidentEvent, type IncidentNotice, type Person } from "./incidents";

/** What the tasks are worked out from. `notices`: incidentRules.ts noticesOf. `closing`, `pendingDecision`: whether such a
 *  request waits. `asked`: askedAgain. */
export interface IncidentFacts { notices: readonly IncidentNotice[]; decisions: readonly IncidentDecision[]; closing: boolean; pendingDecision: boolean; asked?: boolean }
/** `day`: the calendar day of a moment for this person (their time zone on the server). */
export interface IncidentWorkCtx { now: number; tier: Tier; setting: BreachSetting; members: readonly DutyMember[]; day: (ms: number) => string }

/** Whether a new breach decision was asked for after the one in force. `events`: the timeline, or its entries since that decision. */
export const askedAgain = (events: readonly Pick<IncidentEvent, "code" | "at">[], decisions: readonly IncidentDecision[]): boolean => {
  const d = currentDecision(decisions); return !!d && events.some((e) => e.code === "decision.asked" && e.at > (d.confirmedAt ?? d.at));
};
/** The tasks of one incident for this person: a report to triage (managers, with its first deadline when one runs), the next step (its lead; the managers while nobody leads
 *  it), the breach decision (who decides it now), and each
 *  notice that is due: always for the lead, and for the managers when it is late, comes in the next 24 hours or nobody leads the incident. A request
 *  to close it or to confirm a decision is listed as the request (requestHidden), so nothing else waits meanwhile. */
export function incidentWork(p: Person, x: Incident, f: IncidentFacts, c: IncidentWorkCtx): ActionItem[] {
  if (!seesIncident(p, x) || isFinal(x.status) || f.closing) return [];
  const out: ActionItem[] = []; const name = `${x.id} ${x.title}`; const path = incPathFor(p.role, x.id); const serious = x.severity === "Critical" || x.severity === "High";
  const add = (t: Omit<ActionItem, "path">) => out.push({ ...t, path });
  const reported = x.status === "Reported"; // one that says that personal data was involved has deadlines already
  if (reported && isManager(p, x)) {
    const due = nearestDue(f.notices); add({ id: `incident-triage:${x.id}`, kind: "incident-triage", title: `Start the triage of ${name}`, detail: `Reported ${momentText(x.reportedAt)}${due === null ? "" : `. First deadline: ${momentText(due)}`}`, due: due === null ? null : c.day(due), decision: false, sev: "High" });
  }
  if (!reported && isLead(p, x)) {
    const n = nextStep(x, f, c.now, { tier: c.tier, pendingDecision: f.pendingDecision }); const also = n?.also[0];
    add({ id: `incident:${x.id}`, kind: "incident", title: name, detail: `You lead this incident. ${n?.text ?? ""}${also ? ` ${also}` : ""}`.trim(), due: null, decision: false, sev: serious ? "High" : "Medium" });
  }
  if (!reported && !x.leadId && isManager(p, x)) add({ id: `incident:${x.id}`, kind: "incident", title: name, detail: "Nobody leads this incident. Choose a lead", due: null, decision: false, sev: serious ? "High" : "Medium" });
  const missing = decisionMissing(x, f.decisions);
  if ((missing || f.asked) && !decideBlock(p, x, breachDeciders(c.setting, c.members, x), { pending: f.pendingDecision })) {
    const due = nearestDue(f.notices.filter((n) => n.status === "Waiting for decision"));
    add({ id: `incident-decision:${x.id}`, kind: "incident-decision", title: `Decide ${missing ? "" : "again "}whether ${name} is a personal data breach`, detail: missing ? (due === null ? "No breach decision was made yet" : `A deadline already runs: ${momentText(due)}`) : "A new decision was asked for",
      due: due === null ? null : c.day(due), decision: true, sev: "High" });
  }
  if (isHandler(p, x)) for (const n of f.notices) {
    const near = n.dueAt !== null && n.dueAt <= c.now + DAY; if (n.status !== "Due" || !(isLead(p, x) || !x.leadId || near)) continue;
    add({ id: `incident-notice:${n.id}`, kind: "incident-notice", title: `${n.name}: ${name}`, detail: `${dueTextOf(n, c.now)}. Send it yourself, then record it`, due: n.dueAt === null ? null : c.day(n.dueAt), decision: false, sev: near || serious ? "High" : "Medium" });
  }
  return out;
}

/** A request of this module (incidentKinds.ts INCIDENT_APPROVALS), as the four-eyes engine keeps it. */
export interface AskedIncident { kind: string; requestedBy: string }
/** Why a request about an incident, or a notification rule, is not shown to this person, and they are not reminded of it; null: it is. Besides the
 *  engine's own check: they see the incident and the module's rule lets them decide it now. `x`, `rule`: the record it is about, null when it is gone. */
export function requestHidden(m: Pick<DutyMember, "id" | "role" | "duties">, a: AskedIncident, about: { x?: Incident | null; rule?: Pick<IncidentRule, "editors"> | null }, tier: Tier): string | null {
  const { x, rule } = about;
  if (a.kind === RULE_KIND) return rule ? ruleDecideBlock(m, rule, tier, a.requestedBy) : NOT_FOUND;
  if (!INCIDENT_APPROVALS.includes(a.kind) || !x || !seesIncident(m, x)) return NOT_FOUND;
  return a.kind === CLOSE_KIND ? closeDecideBlock(m, x, null, { tier, requesterId: a.requestedBy }) : a.kind === BREACH_KIND ? confirmBlock(m, x, a.requestedBy) : NOT_FOUND;
}
