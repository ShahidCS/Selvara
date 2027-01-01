/* Incidents: who decides whether an incident is a personal data breach, and when (owner decisions O2 and O7 of 2027-01-02; docs/security/SOD_MATRIX.md
   section 41; draft for compliance review). The company chooses one of three ways (the governance setting `incident.breachDecider`). The same function
   answers at every step: when the assessment opens, when somebody decides, and when a second person confirms. Nobody who leads the incident, or led
   it at any time from Investigating on, ever decides. Pure: the caller reads the members and their duties in force. */
import { assessmentClosedWhy, childNo, everLed, frozenBlock, hasLed, incDecisionId, LEAD_ROLES, withLead, withMerged, isFinal, isHandler, isInternal, ledText, nextChildNo, opensIncidents, roleBase, seesIncident, textBlock, LIMITS, isCompanyAdmin, type BreachOutcome, type Ctx, type DecidedAs, type Incident, type IncidentDecision, type Leads, type Person } from "./incidents";
import { canHoldDuties, deciderBase, decidesByDuty, type Duty } from "./duties";
import type { Tier } from "./governance";
import { BREACH_KIND } from "./incidentKinds";

export { BREACH_KIND };
export const BREACH_SETTING = "incident.breachDecider";
/** duty: a Privacy Officer, else the Compliance Lead, else another Company Admin. admin: any other Company Admin. two: the person of `duty`, and a
 *  second Company Admin confirms. */
export type BreachSetting = "duty" | "admin" | "two";
export const BREACH_SETTINGS: readonly BreachSetting[] = ["two", "duty", "admin"];
/** The setting as stored; an unknown value is the strictest. */
export const breachSettingOf = (v: unknown): BreachSetting => (v === "duty" || v === "admin" || v === "two" ? v : "two");
export const AS_LABEL: Record<DecidedAs, string> = { privacy_officer: "Privacy Officer", compliance_lead: "Compliance Lead", admin: "Company Admin" };

/** A member, with their duties in force (lib/duties.ts dutiesOf) and whether they are active. */
export interface DutyMember { id: string; name: string; role: string; duties: readonly string[]; active: boolean }
export interface BreachDeciders {
  setting: BreachSetting; /** who may decide now */ deciders: { id: string; name: string }[]; /** as what */ as: DecidedAs | null;
  /** why it is not a Privacy Officer who decides (settings duty and two): kept with the decision */ fallbackWhy: string | null;
  /** setting `two`: the Company Admins who may confirm (never the person who decided) */ confirmers: { id: string; name: string }[];
  /** nobody can decide: who is missing and what to do */ nobody: string | null;
}
const who = (m: DutyMember) => ({ id: m.id, name: m.name });
/** Who may decide. Only active people of the company, never somebody who leads the incident or led it. */
export function breachDeciders(setting: BreachSetting, members: readonly DutyMember[], x: Leads): BreachDeciders {
  const active = members.filter((m) => m.active && canHoldDuties(roleBase(m.role))); const free = (ms: DutyMember[]) => ms.filter((m) => !hasLed(m, x));
  const admins = free(active.filter((m) => isCompanyAdmin(m.role)));
  const out = (ms: DutyMember[], as: DecidedAs, fallbackWhy: string | null): BreachDeciders => {
    const two = setting === "two"; const able = two ? ms.filter((m) => admins.some((a) => a.id !== m.id)) : ms; // somebody else must be able to confirm
    return { setting, deciders: able.map(who), as: able.length ? as : null, fallbackWhy: able.length ? fallbackWhy : null, confirmers: two ? admins.map(who) : [],
      nobody: able.length ? null : ms.length ? NO_CONFIRMER : setting === "admin" ? NO_ADMIN_DECIDER : NO_BREACH_DECIDER };
  };
  if (setting === "admin") return out(admins, "admin", null);
  const officers = active.filter((m) => m.duties.includes("privacy_officer")); if (free(officers).length) return out(free(officers), "privacy_officer", null);
  const why = (ms: DutyMember[], duty: string) => (!ms.length ? `No active member holds the ${duty} duty.` : ms.length > 1 ? `Every ${duty} leads or led this incident.` : `The only ${duty} ${ms[0].id === x.leadId ? "leads" : "led"} this incident.`);
  const leads = active.filter((m) => m.duties.includes("compliance_lead")); const noOfficer = why(officers, "Privacy Officer");
  if (free(leads).length) return out(free(leads), "compliance_lead", noOfficer);
  return out(admins, "admin", `${noOfficer} ${why(leads, "Compliance Lead")}`);
}
const OTHER_LEAD = "Choosing another lead helps only before the investigation starts.";
export const NO_BREACH_DECIDER = `Nobody can decide this now: nobody who leads the incident or led it decides, and there is no other Privacy Officer, Compliance Lead or Company Admin. Give a colleague the Privacy Officer duty in Team & Rules › Duties, or invite another Company Admin. ${OTHER_LEAD}`;
export const NO_ADMIN_DECIDER = `Nobody can decide this now: it needs a Company Admin who does not lead the incident and never led it. Invite another Company Admin in Team & Rules. ${OTHER_LEAD}`;
export const NO_CONFIRMER = `Nobody can confirm this decision: your company asks for a second Company Admin, other than the person who decides and anybody who leads the incident or led it. Invite another Company Admin in Team & Rules. ${OTHER_LEAD}`;
/** Whether somebody else than `pendingBy`, who made the decision that waits, can confirm it. */
const canConfirm = (members: readonly DutyMember[], x: Incident, pendingBy: string): boolean => breachDeciders("two", members, x).confirmers.some((k) => k.id !== pendingBy);
/** Whether the breach decision goes to somebody else, or to nobody, when `x` becomes `next` (another lead, or more people who led it). Asked while the
 *  incident is open, whatever it says of personal data and also when it is decided: the answer "no" can be corrected and a new decision asked for. */
const movesDecision = (setting: BreachSetting, members: readonly DutyMember[], x: Incident, next: Incident): boolean => { const was = breachDeciders(setting, members, x).as; return was !== null && breachDeciders(setting, members, next).as !== was; };
/** Why somebody cannot become the lead, or null: nobody who led it ever decides, so this would hand the breach decision to somebody else for good, or leave nobody.
 *  Refused for the last free Privacy Officer or Compliance Lead, for the last who can decide or confirm at all, and, while a decision waits
 *  (`pendingBy`: who made it), for the last who can confirm that one. Nobody else who could lead without the same: then they may, so that the
 *  incident is handled. Beside incidents.ts setLeadBlock. */
export function lastDeciderBlock(setting: BreachSetting, members: readonly DutyMember[], x: Incident, m: { id: string; name: string } | null | undefined, pendingBy?: string | null): string | null {
  const others = m ? members.filter((k) => k.active && k.id !== m.id && (LEAD_ROLES as readonly string[]).includes(roleBase(k.role))) : []; if (!m || isFinal(x.status) || !others.length) return null;
  const next = withLead(x, m); if (pendingBy && canConfirm(members, x, pendingBy) && !canConfirm(members, next, pendingBy)) return `${m.name} is the only one who can confirm the breach decision that waits. Choose another lead.`;
  if (!movesDecision(setting, members, x, next)) return null; const was = breachDeciders(setting, members, x), as = was.as!;
  if (breachDeciders(setting, members, next).as === null && others.every((k) => movesDecision(setting, members, x, withLead(x, k)))) return null;
  return was.deciders.some((k) => k.id === m.id) ? `${m.name} is the only ${AS_LABEL[as]} who can decide whether this is a personal data breach, and the lead never decides it. Choose another lead, or ${as === "admin" ? "invite another Company Admin" : "give somebody else the duty"} first.`
    : `${m.name} is the only one who can confirm the breach decision. Choose another lead.`;
}
/** Why `from` cannot be merged into `x`, or null: whoever led it then counts as a former lead of `x`, so the same people are protected as when a lead is chosen.
 *  Beside incidents.ts mergeBlock. */
export const mergeDeciderBlock = (setting: BreachSetting, members: readonly DutyMember[], from: Pick<Incident, "ledIds">, x: Incident, pendingBy?: string | null): string | null => { const next = withMerged(x, from);
  return movesDecision(setting, members, x, next) || (!!pendingBy && canConfirm(members, x, pendingBy) && !canConfirm(members, next, pendingBy))
    ? `Whoever led this incident could then no longer decide or confirm whether ${x.id} is a personal data breach, and they are the last who can. Keep the two incidents apart and link them in a note.` : null; };
/** The open incidents that lose the person who decides by duty when a duty is taken away: `members` with it, `after` without it. Also one that is decided, not
 *  triaged or without personal data: a new decision or answer would then be somebody else's. */
export const losesDecider = (setting: BreachSetting, members: readonly DutyMember[], after: readonly DutyMember[], x: Incident): boolean => {
  if (isFinal(x.status)) return false; const was = breachDeciders(setting, members, x).as; return was !== null && was !== "admin" && breachDeciders(setting, after, x).as !== was;
};
/** "Decided by a Privacy Officer" and the like, for the page. */
export const decidersText = (d: BreachDeciders): string => (d.nobody ?? `${d.deciders.map((m) => m.name).join(" or ")} can decide, as ${AS_LABEL[d.as!]}.${d.fallbackWhy ? ` ${d.fallbackWhy}` : ""}${d.setting === "two" ? " A second Company Admin then confirms it." : ""}`);
/** Who the assessment names on the incident by itself: the people who decide by their duty and would not see it. */
export const decidersToName = (d: BreachDeciders, members: readonly DutyMember[], x: Incident): string[] => (d.as === null || d.as === "admin" ? [] : d.deciders.filter((m) => !seesIncident({ id: m.id, role: members.find((k) => k.id === m.id)?.role ?? "" }, x)).map((m) => m.id));

/* ---------- the decisions kept ---------- */
/** The decisions that count, oldest first. Under the setting `two`, one without its confirmation is only a proposal. */
export const decisionsOf = (rows: readonly IncidentDecision[]): IncidentDecision[] => rows.filter((d) => d.setting !== "two" || d.confirmedAt !== undefined).sort((a, b) => childNo(a.id) - childNo(b.id));
/** The decision in force: the last one. */
export const currentDecision = (rows: readonly IncidentDecision[]): IncidentDecision | null => decisionsOf(rows).at(-1) ?? null;
/** Whether this incident still misses a breach decision. */
export const decisionMissing = (x: Pick<Incident, "status" | "personalData">, rows: readonly IncidentDecision[]): boolean => !isFinal(x.status) && !assessmentClosedWhy(x) && !currentDecision(rows);

/** Whether the decision is missing and nobody who makes it sees the incident: they got the duty, or became the next in line, after it was last
 *  changed. The reminders' sweep then names and tells them. */
export const decidersUnaware = (setting: BreachSetting, members: readonly DutyMember[], x: Incident, rows: readonly IncidentDecision[]): boolean => { if (!decisionMissing(x, rows)) return false; const d = breachDeciders(setting, members, x); return d.deciders.length > 0 && decidersToName(d, members, x).length === d.deciders.length; };

/** What somebody decided, before it is stored: under the setting `two` it waits as the payload of the request to confirm it (BREACH_KIND), because a stored
 *  decision never changes. It holds the incident's severity, type and time of awareness now, never its title or description. */
export type BreachProposal = Omit<IncidentDecision, "id" | "supersedes" | "confirmedById" | "confirmedBy" | "confirmedAt" | "confirmedWhy">;
/** `d`: breachDeciders, asked just now. Check decideBlock and decisionInputBlock first. */
export const proposeDecision = (x: Incident, d: BreachDeciders, by: { id: string; name: string }, o: BreachOutcome, reasons: string, at: number): BreachProposal => ({ incidentId: x.id, at, deciderId: by.id, decider: by.name, as: d.as ?? "admin", setting: d.setting,
  ...(d.fallbackWhy ? { fallbackWhy: d.fallbackWhy } : {}), outcome: { breach: o.breach, authority: o.authority, people: o.people, customers: o.customers }, reasons: reasons.trim(), severity: x.severity, type: x.type, awareAt: x.awareAt });
/** The decision to store. `rows`: the decisions stored before; the one in force is superseded. */
export const recordDecision = (f: BreachProposal, rows: readonly IncidentDecision[], confirmed?: { id: string; name: string; at: number; why: string }): IncidentDecision => { const before = currentDecision(rows);
  return { id: incDecisionId(f.incidentId, nextChildNo(rows)), ...f, ...(confirmed ? { confirmedById: confirmed.id, confirmedBy: confirmed.name, confirmedAt: confirmed.at, confirmedWhy: confirmed.why.trim() } : {}), ...(before ? { supersedes: before.id } : {}) }; };
/** Who decided about it, by id: none of them becomes its lead (setLeadBlock). `waiting`: who made the decision that waits for its confirmation. */
export const deciderIdsOf = (rows: readonly IncidentDecision[], waiting?: string | null): string[] => [...new Set([...rows.flatMap((d) => [d.deciderId, d.confirmedById]), waiting].filter((v): v is string => !!v))];

/* ---------- who decides a request about incidents ---------- */
/** Whether the plan, their role and their duties let this person decide such a request at all: the rule of the four-eyes engine (server/ws/common.ts
 *  approversAmong) for the kinds of this module. On the Regulated plan a Compliance Lead decides instead of a Company Admin; a Process Owner keeps the
 *  right where a request asks for one. */
export function decidesKind(m: Pick<DutyMember, "role" | "duties">, kind: string, approverRoles: readonly string[], tier: Tier): boolean {
  const role = roleBase(m.role); const duties = m.duties as readonly Duty[];
  return isInternal(role) && (opensIncidents(role) || decidesByDuty(role, duties, tier, kind, approverRoles)) && approverRoles.includes(deciderBase(role, duties, tier, kind, approverRoles));
}

export interface DecideCtx extends Ctx { /** a first decision waits for its confirmation */ pending?: boolean }
export const BREACH_PENDING = "A decision is waiting for a second Company Admin to confirm it.";
/** Why this person cannot decide whether it is a breach, or null. */
export function decideBlock(p: Person, x: Incident, d: BreachDeciders, c: DecideCtx = {}): string | null {
  const no = frozenBlock(x, c) ?? assessmentClosedWhy(x); if (no) return no;
  if (hasLed(p, x)) return `Segregation of duties: ${ledText(p, x)}, so somebody else decides whether it is a breach.`;
  if (c.pending) return BREACH_PENDING;
  return d.deciders.some((m) => m.id === p.id) ? null : d.nobody ?? `${d.as === "admin" ? "A Company Admin who does not lead the incident and never led it" : d.as === "compliance_lead" ? "The Compliance Lead" : "The Privacy Officer"} decides this: ${d.deciders.map((m) => m.name).join(" or ")}.`;
}
/** Why this person cannot confirm the first decision (setting `two`), or null. Rejecting follows the same rule. `first`: who decided. */
export const confirmBlock = (p: Person, x: Incident, firstId: string, c: Ctx = {}): string | null => frozenBlock(x, c) ?? assessmentClosedWhy(x)
  ?? (hasLed(p, x) ? `Segregation of duties: ${ledText(p, x)}, so another Company Admin confirms the decision.` : p.id === firstId ? "Segregation of duties: you made this decision, so another Company Admin confirms it." : !isCompanyAdmin(p.role) ? "A second Company Admin confirms this decision." : null);
/** Why the first decision can no longer be confirmed, or null: whoever made it must still be somebody who decides now (setting `two`). Rejecting stays possible. */
export const firstDeciderBlock = (members: readonly DutyMember[], x: Incident, firstId: string): string | null => (breachDeciders("two", members, x).deciders.some((m) => m.id === firstId) ? null
  : "The person who made this decision can no longer decide about this incident. Reject it, so that somebody else decides.");
/** Nobody who decided it, leads the incident or led it votes on the confirmation. The list is fixed when the request is made, so confirmBlock asks again. */
export const breachForbid = (x: Leads, firstId: string): string[] => [...new Set([firstId, ...everLed(x)].filter(Boolean))];
export function outcomeInputBlock(o: unknown): string | null {
  const v = o && typeof o === "object" ? (o as Record<string, unknown>) : {};
  if (typeof v.breach !== "boolean") return "Say whether this is a personal data breach.";
  if (["authority", "people", "customers"].some((k) => typeof v[k] !== "boolean")) return "Say who has to be told.";
  return !v.breach && (v.authority || v.people || v.customers) ? "You decided that it is not a personal data breach, so this decision tells nobody." : null;
}
export const decisionInputBlock = (o: unknown, reasons: unknown): string | null => outcomeInputBlock(o) ?? textBlock("The reasons", reasons, LIMITS.decision);
/** Asking the people who decide to look at it again: a handler, once there is a decision. */
export const askAgainBlock = (p: Person, x: Incident, decided: boolean, c: DecideCtx = {}): string | null => (!isHandler(p, x) ? "Only the incident's lead, a Company Admin or a Process Owner can ask for a new decision."
  : frozenBlock(x, c) ?? (!decided ? "There is no decision yet." : c.pending ? BREACH_PENDING : null));
const TOLD: readonly (readonly ["authority" | "people" | "customers", string])[] = [["authority", "the authority"], ["people", "the affected people"], ["customers", "customers"]];
/** "A personal data breach. Tell the authority and customers." */
export function outcomeText(o: BreachOutcome): string {
  if (!o.breach) return "Not a personal data breach.";
  const xs = TOLD.filter(([k]) => o[k]).map(([, t]) => t);
  return `A personal data breach. ${xs.length ? `Tell ${xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0]}.` : "Nobody has to be told."}`;
}
