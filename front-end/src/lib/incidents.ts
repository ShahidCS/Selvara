/* Incidents and personal data breaches (docs/security/SOD_MATRIX.md section 41; draft for compliance review). The rules that the server
   (server/ws/incidents.ts, which decides), the demonstration (services/incidents.ts) and the screens share, and every text a person reads about
   them. Pure: no store, no server, no screen. People are compared by id: member ids on the server, persona ids in the demonstration.
   This file: the records, old rows, who sees and does what, the states, and the checks on what people type. Beside it: incidentRules.ts
   (notification rules, notices, deadlines), incidentDecision.ts (who decides a breach and what the decision does), incidentSteps.ts (closing, the
   next step, lists, the reporter's view), incidentMerge.ts (what a merge takes over) and incidentTexts.ts (notices, emails, the audit log). Every rule
   here answers a refusal or null. */
import { INCIDENT_NOTICE_H } from "./rulesWs";

/* ---------- records ---------- */
export const INCIDENT_KIND = "incident", INCIDENT_EVENT_KIND = "incident-event", INCIDENT_DECISION_KIND = "incident-decision", INCIDENT_NOTICE_KIND = "incident-notice", INCIDENT_RULE_KIND = "incident-rule";
export const INCIDENT_MOD = "incidents";
export const INC_ID = /^INC-\d{1,7}$/;
export const incEventId = (id: string, n: number) => `${id}.e${n}`;
export const incDecisionId = (id: string, n: number) => `${id}.d${n}`;
export const incNoticeId = (id: string, n: number) => `${id}.n${n}`;
/** The number at the end of a child record's id ("INC-7.e12": 12), or 0. The next child of a kind takes the highest one plus 1. */
export const childNo = (id: string): number => Number(/\.[edn](\d+)$/.exec(id)?.[1] ?? 0);
export const nextChildNo = (rows: readonly { id: string }[]): number => rows.reduce((n, x) => Math.max(n, childNo(x.id)), 0) + 1;

export const INCIDENT_STATES = ["Reported", "Triage", "Investigating", "Contained", "Recovered", "In review", "Closed"] as const;
export const INCIDENT_FINAL = ["Closed", "Merged", "Not an incident"] as const;
export const INCIDENT_STATUSES = [...INCIDENT_STATES, "Merged", "Not an incident"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
/** Most serious first. */
export const SEVERITIES = ["Critical", "High", "Medium", "Low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const INCIDENT_TYPES = ["Phishing or social engineering", "Malware or ransomware", "Unauthorised access", "Lost or stolen device", "Data sent to the wrong person", "Data loss or corruption",
  "Service outage", "Vendor or supplier incident", "Physical security", "Other"] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];
export type PersonalData = "yes" | "no" | "unknown";
export const PERSONAL_DATA: readonly PersonalData[] = ["yes", "no", "unknown"];
export const PERSONAL_DATA_LABEL: Record<PersonalData, string> = { yes: "Yes", no: "No", unknown: "Not known yet" };
export type OutcomeKind = "Resolved" | "Not an incident";
export const OUTCOME_KINDS: readonly OutcomeKind[] = ["Resolved", "Not an incident"];

/** What the breach assessment asks, in order. */
export const ASSESSMENT_FIELDS = ["dataKinds", "people", "peopleCount", "consequences", "measures", "recommendation"] as const;
export type AssessmentField = (typeof ASSESSMENT_FIELDS)[number];
export type Assessment = Partial<Record<AssessmentField, string>>;
export const ASSESSMENT_LABEL: Record<AssessmentField, string> = { dataKinds: "What kinds of personal data", people: "Whose data it is", peopleCount: "About how many people", consequences: "Likely consequences for them",
  measures: "What has been done about it", recommendation: "Recommendation" };
/** What a link of an incident points to. `action`: a follow-up action created from this incident's review (always an issue). */
export const LINK_KINDS = ["risk", "vendor", "issue", "control", "ai-system"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const LINK_LABEL: Record<LinkKind, string> = { risk: "Risk", vendor: "Vendor", issue: "Issue", control: "Control", "ai-system": "AI system" };
export interface IncidentLink { kind: LinkKind; id: string; name: string; at: number; byId: string; action?: true }
export const LINKS_MAX = 50;

export interface Incident {
  id: string; title: string; /** the title as it was reported: the only one the reporter reads, because handlers can change `title` */ reportTitle: string; description: string; status: IncidentStatus; severity: Severity | null; type: IncidentType | null;
  reporterId: string; reporter: string; reportedAt: number; /** when somebody first noticed it */ noticedAt: number; /** when the company became aware: the deadlines count from it */ awareAt: number;
  leadId: string | null; lead: string | null; /** who led it at any time from Investigating on, by id (withLead, withStatus): none of them decides a breach or closes it */ ledIds: string[]; /** restricted: only the people named on it and Company Admins */ restricted: boolean; /** the people named on it */ accessIds: string[];
  personalData: PersonalData; assessment: Assessment; impact: string; rootCause: string; lessons: string; noActionsWhy: string; links: IncidentLink[];
  mergedInto: string | null; followUpOf: string | null; closedAt: number | null; closedBy: string | null; closedById: string | null; outcome: string; outcomeKind: OutcomeKind | null;
  /** kept for lists, filters and sweeps by every write (incidentSteps.ts listFacts): the earliest open deadline, and whether a breach decision is missing */ nextDueAt: number | null; needsDecision: boolean;
  /** the last reminder that a report waits for triage */ notified?: { triage?: number };
  /** it came from the incident clock of release 0.9.0 and earlier, with the customer notice deadline of that clock */ legacy?: true; legacyDeadline?: number;
}
export interface IncidentEvent { id: string; incidentId: string; at: number; occurredAt?: number; byId: string; by: string; code: string; text: string }
export type Recipient = "authority" | "people" | "customers" | "other";
export type NoticeStatus = "Waiting for decision" | "Due" | "Sent" | "Not needed";
/** One sending, as somebody recorded it. Selvara sends nothing itself. */
export interface NoticeSend { at: number; sentAt: number; channel: string; reference: string; note: string; evidenceId?: string; byId: string; by: string; late: boolean }
export interface NoticeStamps { half?: number; threeQuarters?: number; overdue?: number; daily?: number }
export interface IncidentNotice {
  id: string; incidentId: string; ruleId?: string; commitmentId?: string; recipient: Recipient; name: string; /** counted from `awareAt`; null: no fixed time, or a date set by hand */ hours: number | null; source: string; dueAt: number | null;
  status: NoticeStatus; /** only the personal data condition of its rule matched, so the breach decision settles it */ byData: boolean; /** its rule is about personal data, also when the severity asked for it: a sending of it counts for a breach decision */ data?: true; /** the decision that says to send it */ requiredBy?: string | null; /** a decision added it, because no rule covered the recipient */ byDecision?: true;
  createdAt: number; notified: NoticeStamps; sends: NoticeSend[]; waivedWhy?: string | null; waivedBy?: string | null; waivedById?: string | null; waivedAt?: number | null;
}
export type DecidedAs = "privacy_officer" | "compliance_lead" | "admin";
export interface BreachOutcome { /** it is a personal data breach */ breach: boolean; /** and it says to tell */ authority: boolean; people: boolean; customers: boolean }
export interface IncidentDecision { id: string; incidentId: string; at: number; deciderId: string; decider: string; as: DecidedAs; setting: string; fallbackWhy?: string; outcome: BreachOutcome; reasons: string;
  /** the facts when it was decided, so the decision is understood after its incident was deleted (owner decision O2: decisions are kept for good; 0053). Never the title
   *  or the description. */ severity: Severity | null; type: IncidentType | null; awareAt: number;
  confirmedById?: string; confirmedBy?: string; confirmedAt?: number; confirmedWhy?: string; supersedes?: string }

/* ---------- old rows ---------- */
type Raw = Record<string, unknown>;
const numOr = (v: unknown, or: number): number => (typeof v === "number" && Number.isFinite(v) ? v : or);
const numNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const textOr = (v: unknown, or = ""): string => (typeof v === "string" ? v : or);
const textNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (list as readonly unknown[]).includes(v) ? (v as T) : null;
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && !!x))] : []);
/** Whether a stored row was written by the incident clock of release 0.9.0 and earlier, and not changed since: it has no status. */
export const isOldRow = (d: Raw): boolean => d.status === undefined || d.status === null;
export const isFinal = (status: string): boolean => (INCIDENT_FINAL as readonly string[]).includes(status);
/** A stored row as the incident it is, on every read. An old row has a summary, a start and perhaps a closing time; its starter reported it, the
 *  deadlines count from its start, and nobody recorded whether personal data was involved. Unknown values read as the strictest: not decided, not set.
 *  A row with a state keeps it: a closing time written beside an open state (by release 0.9.0, while it is still live) does not close it. */
export function asIncident(d: Raw): Incident {
  const old = isOldRow(d); const started = numOr(d.startedAt, 0); const closedAt = numNull(d.closedAt);
  const status: IncidentStatus = old ? (closedAt !== null ? "Closed" : "Investigating") : oneOf(INCIDENT_STATUSES, d.status) ?? "Investigating";
  const final = isFinal(status); const reportedAt = numOr(d.reportedAt, started); const a = d.assessment && typeof d.assessment === "object" && !Array.isArray(d.assessment) ? (d.assessment as Raw) : {};
  const notified = d.notified && typeof d.notified === "object" ? (d.notified as { triage?: number }) : undefined; const legacyDeadline = numNull(d.legacyDeadline) ?? (old ? numNull(d.deadline) : null);
  const legacy = old || d.legacy === true; const title = textOr(d.title) || textOr(d.summary) || "Incident";
  return keepLeads({
    id: textOr(d.id), title, reportTitle: textOr(d.reportTitle) || title, description: textOr(d.description), status, severity: oneOf(SEVERITIES, d.severity), type: oneOf(INCIDENT_TYPES, d.type),
    reporterId: textOr(d.reporterId) || textOr(d.startedById), reporter: textOr(d.reporter) || textOr(d.startedBy), reportedAt, noticedAt: numOr(d.noticedAt, reportedAt), awareAt: numOr(d.awareAt, reportedAt),
    leadId: textNull(d.leadId), lead: textNull(d.lead), ledIds: idsOf(d.ledIds), restricted: d.restricted === true || d.restricted === "true", accessIds: idsOf(d.accessIds),
    personalData: oneOf(PERSONAL_DATA, d.personalData) ?? "unknown", assessment: Object.fromEntries(ASSESSMENT_FIELDS.filter((k) => typeof a[k] === "string").map((k) => [k, a[k]])) as Assessment,
    impact: textOr(d.impact), rootCause: textOr(d.rootCause), lessons: textOr(d.lessons), noActionsWhy: textOr(d.noActionsWhy), links: Array.isArray(d.links) ? (d.links as IncidentLink[]) : [],
    mergedInto: textNull(d.mergedInto), followUpOf: textNull(d.followUpOf), closedAt: final ? closedAt : null, closedBy: final ? textNull(d.closedByName) ?? textNull(d.closedBy) : null, closedById: final ? textNull(d.closedById) : null,
    outcome: final ? textOr(d.outcomeText) || textOr(d.outcome) : "", outcomeKind: final ? oneOf(OUTCOME_KINDS, d.outcomeKind) : null,
    nextDueAt: old ? (final ? null : legacyDeadline) : numNull(d.nextDueAt), needsDecision: old ? !final : d.needsDecision === true,
    ...(notified ? { notified } : {}), ...(legacy ? { legacy: true as const } : {}), ...(legacy && legacyDeadline !== null ? { legacyDeadline } : {}),
  });
}
/** The incident as the server stores it. Release 0.9.0 reads every `incident` row on its Commitments page, for more people than see the incident, and
 *  stops with an error at one without its own fields; so, should somebody go back to it, each row holds them without anything about the
 *  incident: the id for a summary, a deadline, nobody's name. The outcome and who closed it have names that release does not know. */
export function storedIncident(x: Incident): Raw {
  const { outcome, closedBy, ...rest } = x; return { ...rest, outcomeText: outcome, closedByName: closedBy, summary: x.id, started: `${new Date(x.reportedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`, startedBy: "", deadline: x.legacyDeadline ?? x.nextDueAt ?? x.awareAt + INCIDENT_NOTICE_H * 3600_000 };
}
/** "Was personal data involved?" as it is shown: a closed old record never asked. */
export const personalDataText = (x: Pick<Incident, "personalData" | "legacy" | "status">): string => (x.legacy && isFinal(x.status) && x.personalData === "unknown" ? "Not recorded" : PERSONAL_DATA_LABEL[x.personalData]);
/** What the page says of an old record that was closed before closing needed a second person. It never claims that somebody checked it. */
export const LEGACY_CLOSED_TEXT = "This incident was closed in an earlier version of Selvara. One person closed it. No second person, review or breach decision was recorded.";
export const LEGACY_OPEN_TEXT = "This incident was started in an earlier version of Selvara. Set its type, severity and lead, and answer whether personal data was involved.";
export const closedByText = (x: Pick<Incident, "legacy" | "status" | "closedById">): string | null => (x.legacy && x.status === "Closed" && !x.closedById ? LEGACY_CLOSED_TEXT : null);

/* ---------- who leads it, and who led it ---------- */
const LED_IN: readonly IncidentStatus[] = ["Investigating", "Contained", "Recovered", "In review", "Closed"];
/** Keeps the lead among the people who led it, once it is investigated. An old row has no lead, and its starter does not count as one. */
function keepLeads(x: Incident): Incident { return x.leadId && LED_IN.includes(x.status) && !x.ledIds.includes(x.leadId) ? { ...x, ledIds: [...x.ledIds, x.leadId] } : x; }
/** The incident with this lead (null: none). Every change of the lead goes through here, also when a member leaves the company. */
export const withLead = (x: Incident, m: { id: string; name: string } | null): Incident => keepLeads({ ...keepLeads(x), leadId: m?.id ?? null, lead: m?.name ?? null });
/** The incident in this state. Every change of the state goes through here. */
export const withStatus = (x: Incident, to: IncidentStatus): Incident => keepLeads({ ...x, status: to });
/** The incident another one was merged into: who led that one decides nothing about this one either. */
export const withMerged = (into: Incident, from: Pick<Incident, "ledIds">): Incident => ({ ...into, ledIds: [...new Set([...into.ledIds, ...from.ledIds])] });
export interface Leads { leadId: string | null; ledIds?: readonly string[] }
/** Who never decides about it (a breach, its confirmation, the closure): the lead, and whoever led it from Investigating on. */
export const everLed = (x: Leads): string[] => [...new Set([x.leadId, ...(x.ledIds ?? [])].filter((v): v is string => !!v))];
export const hasLed = (p: { id: string }, x: Leads): boolean => !!p.id && everLed(x).includes(p.id);
/** "you lead this incident", or "you led this incident". */
export const ledText = (p: { id: string }, x: Leads): string => `you ${x.leadId === p.id ? "lead" : "led"} this incident`;

/* ---------- who sees and does what ---------- */
/** Who asks: their id and their role (the demonstration's "admin2" is a Company Admin). */
export interface Person { id: string; role: string }
/** A role without the number of the demonstration's second person. */
export const roleBase = (role: string): string => role.replace(/\d+$/, "");
const base = roleBase;
/** The company's own people: they report incidents and can be named on one. External auditors, vendor contacts and visitors never. */
export const INTERNAL_ROLES = ["admin", "owner", "analyst", "employee", "billing"] as const;
/** Who can lead an incident. */
export const LEAD_ROLES = ["admin", "owner", "analyst", "employee"] as const;
const inRoles = (list: readonly string[], role: string) => list.includes(base(role));
export const isInternal = (role: string): boolean => inRoles(INTERNAL_ROLES, role);
export const isCompanyAdmin = (role: string): boolean => base(role) === "admin";
/** Whether the role opens the Incidents module (data/roles.json says the same). Anybody else reads a record they are named on under My Work. */
export const opensIncidents = (role: string): boolean => inRoles(["admin", "owner"], role);
export const incPath = (id: string) => `/ws/incidents/${id}`;
export const incWorkPath = (id: string) => `/ws/work/${id}`;
/** The page this role reads an incident on. */
export const incPathFor = (role: string, id: string): string => (opensIncidents(role) ? incPath(id) : incWorkPath(id));
export const INCIDENT_RULES_PATH = "/ws/incidents/rules";

const named = (p: Person, x: Pick<Incident, "leadId" | "accessIds">) => !!p.id && (x.leadId === p.id || x.accessIds.includes(p.id));
/** The one rule for who sees an incident: the list, its page, its Activity, links, My Work, notices, exports and approvals all ask it. Deny by
 *  default. An incident somebody does not see answers "not found", as one that does not exist. */
export function seesIncident(p: Person, x: Pick<Incident, "leadId" | "accessIds" | "restricted">): boolean {
  if (!isInternal(p.role)) return false;
  return isCompanyAdmin(p.role) || named(p, x) || (base(p.role) === "owner" && !x.restricted);
}
/** Who reads a breach decision: whoever sees its incident. Decisions are kept for good, so one can outlive its incident (`x` null: it does not exist any
 *  more): then only Company Admins read it. */
export const seesDecision = (p: Person, x: Pick<Incident, "leadId" | "accessIds" | "restricted"> | null | undefined): boolean => (x ? seesIncident(p, x) : isCompanyAdmin(p.role));
/** The same rule as a filter over stored rows (server/ws/fields.ts "incident"); null: none of them. tests/unit/incident-rules.test.ts checks that both agree. */
export type FieldTest = string | boolean | null | { in: readonly string[] } | { notIn: readonly string[] } | { contains: unknown } | { gte?: number; lte?: number };
export type IncidentWhere = { readonly [field: string]: FieldTest | readonly IncidentWhere[] | undefined; readonly $and?: readonly IncidentWhere[]; readonly $or?: readonly IncidentWhere[] };
export function incidentScope(p: Person): IncidentWhere | null {
  if (!isInternal(p.role)) return null;
  if (isCompanyAdmin(p.role)) return {};
  if (!p.id) return null;
  return { $or: [...(base(p.role) === "owner" ? [{ restricted: false }] : []), { leadId: p.id }, { accessIds: { contains: [p.id] } }] };
}
/** A Company Admin, or a Process Owner who sees it. */
export const isManager = (p: Person, x: Incident): boolean => opensIncidents(p.role) && seesIncident(p, x);
export const isLead = (p: Person, x: Pick<Incident, "leadId">): boolean => !!p.id && x.leadId === p.id;
/** A manager, or the lead. */
export const isHandler = (p: Person, x: Incident): boolean => isManager(p, x) || (isLead(p, x) && seesIncident(p, x));
export const NOT_FOUND = "Incident"; // the server's "Incident not found."

/** `closing`: a request to close it waits for a decision, so nothing on it changes. */
export interface Ctx { closing?: boolean }
export const CLOSING_BLOCK = "A request to close this incident is waiting for a decision. Withdraw it, or wait for the decision, before you change anything.";
export function frozenBlock(x: Pick<Incident, "status">, c: Ctx = {}): string | null {
  return isFinal(x.status) ? `This incident is ${x.status === "Not an incident" ? "recorded as not an incident" : x.status.toLowerCase()}, so it no longer changes. Report a follow-up if there is something new.` : c.closing ? CLOSING_BLOCK : null;
}
const MANAGER_WHY = "Only a Company Admin or a Process Owner can do this.";
const HANDLER_WHY = "Only the incident's lead, a Company Admin or a Process Owner can do this.";
const SEES_WHY = "Only people who can see this incident can do this.";
export const manageBlock = (p: Person, x: Incident, c: Ctx = {}): string | null => (isManager(p, x) ? frozenBlock(x, c) : MANAGER_WHY);
export const handleBlock = (p: Person, x: Incident, c: Ctx = {}): string | null => (isHandler(p, x) ? frozenBlock(x, c) : HANDLER_WHY);
/** Notes: everybody who sees it, while it is open. */
export const noteBlock = (p: Person, x: Incident, c: Ctx = {}): string | null => (seesIncident(p, x) ? frozenBlock(x, c) : SEES_WHY);
/** The breach assessment: handlers and named people, from Triage on, while personal data is or may be involved. */
export const assessBlock = (p: Person, x: Incident, c: Ctx = {}): string | null => (seesIncident(p, x) ? frozenBlock(x, c) ?? assessmentClosedWhy(x) : SEES_WHY);
export const assessmentClosedWhy = (x: Pick<Incident, "status" | "personalData">): string | null =>
  x.status === "Reported" ? "Start the triage first." : x.personalData === "no" ? "No personal data was involved, so there is nothing to assess. Change that answer first if it is wrong." : null;
/** Whether the breach assessment is open: from Triage until the end, while personal data is or may be involved. */
export const assessmentOpen = (x: Pick<Incident, "status" | "personalData">): boolean => !isFinal(x.status) && !assessmentClosedWhy(x);

/** Who may report: every internal role, from My Work. */
export const reportBlock = (role: string): string | null => (isInternal(role) ? null : "Only people who work in the company can report an incident here.");
export const REPORTS_WAITING_MAX = 20;
export const reportsWaitingBlock = (waiting: number): string | null => (waiting >= REPORTS_WAITING_MAX ? `You already have ${REPORTS_WAITING_MAX} reports waiting to be looked at. Ask a Company Admin to go through them, then report this one.` : null);
/** A new report about something that was already closed. */
export const followUpBlock = (p: Person, x: Incident): string | null => (!seesIncident(p, x) ? SEES_WHY : isFinal(x.status) ? null : "This incident is still open: add a note to it instead.");

/** Making it restricted: the lead or a Company Admin (the reporter does it when reporting). */
export const restrictBlock = (p: Person, x: Incident, c: Ctx = {}): string | null => (!isLead(p, x) && !isCompanyAdmin(p.role) ? "Only the incident's lead or a Company Admin can make it restricted." : frozenBlock(x, c) ?? (x.restricted ? "It is already restricted." : null));
/** Opening it to all Process Owners again: a Company Admin, with a reason. */
export const unrestrictBlock = (p: Person, x: Incident, why: string, c: Ctx = {}): string | null =>
  !isCompanyAdmin(p.role) ? "Only a Company Admin can lift the restriction." : frozenBlock(x, c) ?? (!x.restricted ? "It is not restricted." : reasonText(why));
/** Naming people, or taking them off: handlers; on a restricted incident its lead or a Company Admin. */
export const namePeopleBlock = (p: Person, x: Incident, c: Ctx = {}): string | null =>
  x.restricted && !isLead(p, x) && !isCompanyAdmin(p.role) ? "This incident is restricted: only its lead or a Company Admin decides who is named on it." : handleBlock(p, x, c);
export interface Candidate { id: string; name: string; role: string; active: boolean }
export const namedPersonBlock = (m: Candidate | null | undefined, x?: Pick<Incident, "accessIds" | "leadId">): string | null =>
  !m || !m.active ? "Choose an active member of your company." : !isInternal(m.role) ? `${m.name} cannot be named: external auditors, vendor contacts and visitors never see incidents.`
    : x && (x.accessIds.includes(m.id) || x.leadId === m.id) ? `${m.name} is already named on this incident.` : null;
/** Who chooses the lead: a manager; on a restricted incident its lead or a Company Admin, because the lead decides who sees it. */
export const chooseLeadBlock = (p: Person, x: Incident, c: Ctx = {}): string | null =>
  x.restricted && isManager(p, x) && !isLead(p, x) && !isCompanyAdmin(p.role) ? "This incident is restricted: only its lead or a Company Admin decides who leads it." : manageBlock(p, x, c);
/** Setting the lead: chooseLeadBlock, and incidentDecision.ts lastDeciderBlock beside it. `deciderIds`: who decided, or asked to decide, whether it is a breach: never its lead, also not afterwards. */
export const setLeadBlock = (p: Person, x: Incident, m: Candidate | null | undefined, c: Ctx & { deciderIds?: readonly string[] } = {}): string | null =>
  chooseLeadBlock(p, x, c) ?? (!m || !m.active ? "Choose an active member of your company." : !inRoles(LEAD_ROLES, m.role) ? `${m.name} cannot lead an incident. Choose a Company Admin, a Process Owner, a Risk Analyst or a Member.`
    : x.leadId === m.id ? `${m.name} already leads this incident.` : c.deciderIds?.includes(m.id) ? `${m.name} decided whether this is a personal data breach, so they cannot lead it. Choose somebody else.` : null);

/* ---------- what people type ---------- */
export const LIMITS = { title: { min: 3, max: 160 }, description: { min: 10, max: 4000 }, note: { min: 1, max: 2000 }, reason: { min: 10, max: 500 }, assessment: { min: 0, max: 2000 }, decision: { min: 20, max: 2000 },
  review: { min: 10, max: 4000 }, outcome: { min: 10, max: 2000 }, source: { min: 3, max: 300 }, noticeName: { min: 3, max: 160 }, channel: { min: 2, max: 80 }, reference: { min: 0, max: 160 }, sendNote: { min: 0, max: 2000 } } as const;
export interface Limit { min: number; max: number }
/** Why a text is refused, or null. */
export function textBlock(what: string, v: unknown, l: Limit): string | null {
  const n = typeof v === "string" ? v.trim().length : 0;
  return n < l.min ? (n === 0 ? `${what} is required${l.min > 1 ? ` (at least ${l.min} characters)` : ""}.` : `${what}: at least ${l.min} characters.`) : n > l.max ? `${what}: ${l.max} characters at most (this one has ${n}).` : null;
}
export const reasonText = (why: unknown): string | null => textBlock("A reason", why, LIMITS.reason);
/** The earliest time anybody can enter: an older one is a typing mistake. */
const EARLIEST = Date.UTC(2000, 0, 1);
/** A moment that has passed: never in the future. `after`: and not before this moment, in words. */
export function pastBlock(what: string, at: unknown, now: number, after?: { at: number; what: string }): string | null {
  if (typeof at !== "number" || !Number.isFinite(at) || at < EARLIEST) return `${what}: enter a valid date and time.`;
  if (at > now) return `${what} cannot be in the future.`;
  return after && at < after.at ? `${what} cannot be before ${after.what}.` : null;
}
export interface ReportInput { title: string; description: string; noticedAt: number; personalData: PersonalData; restricted: boolean }
export const reportInputBlock = (f: Partial<Record<keyof ReportInput, unknown>>, now: number): string | null => textBlock("A title", f.title, LIMITS.title) ?? textBlock("What happened", f.description, LIMITS.description)
  ?? pastBlock("The time it was noticed", f.noticedAt, now) ?? (oneOf(PERSONAL_DATA, f.personalData) ? null : "Say whether personal data could be involved.") ?? (typeof f.restricted === "boolean" ? null : "Say whether to keep it confidential.");
export const noteInputBlock = (f: { text?: unknown; occurredAt?: unknown }, now: number): string | null => textBlock("A note", f.text, LIMITS.note) ?? (f.occurredAt == null ? null : pastBlock("The time it happened", f.occurredAt, now));
export const assessmentInputBlock = (f: Record<string, unknown>): string | null => {
  for (const [k, v] of Object.entries(f)) { const key = oneOf(ASSESSMENT_FIELDS, k); if (!key) return "Unknown assessment field."; if (typeof v !== "string") return `${ASSESSMENT_LABEL[key]}: enter text.`; const bad = textBlock(ASSESSMENT_LABEL[key], v, LIMITS.assessment); if (bad) return bad; }
  return null;
};
export interface DetailsInput { title: string; description: string; severity: Severity; type: IncidentType }
/** Changing what it is called and described as, and its severity and type: only the fields that are sent change. */
export const detailsInputBlock = (f: Partial<Record<keyof DetailsInput, unknown>>): string | null => (["title", "description", "severity", "type"].every((k) => f[k as keyof DetailsInput] === undefined) ? "Nothing to change." : null)
  ?? (f.title === undefined ? null : textBlock("A title", f.title, LIMITS.title)) ?? (f.description === undefined ? null : textBlock("What happened", f.description, LIMITS.description))
  ?? (f.severity === undefined ? null : severityInputBlock(f.severity)) ?? (f.type === undefined ? null : typeInputBlock(f.type));
export const severityInputBlock = (v: unknown): string | null => (oneOf(SEVERITIES, v) ? null : "Choose a severity.");
export const typeInputBlock = (v: unknown): string | null => (oneOf(INCIDENT_TYPES, v) ? null : "Choose the type of incident.");

/* ---------- when the company became aware, and personal data ---------- */
/** Changing when the company became aware, from which every deadline counts. Later gives more time, so nobody who leads it or led it does it. `sentAt`: the times
 *  notices were sent: none can be before the company knew. */
export function awareBlock(p: Person, x: Incident, at: unknown, why: string, now: number, c: Ctx & { sentAt?: readonly number[] } = {}): string | null {
  const no = handleBlock(p, x, c) ?? pastBlock("The time you became aware", at, now); if (no) return no;
  const t = at as number;
  if (t === x.awareAt) return "That is already the time.";
  if (t > x.awareAt && (hasLed(p, x) || !isManager(p, x))) return "A later time moves the deadlines back, so the incident's lead cannot set it, nor anybody who led it. Ask another Company Admin or Process Owner.";
  if (c.sentAt?.some((s) => s < t)) return "A notice was already sent before that time.";
  return reasonText(why);
}
const EARLY: readonly IncidentStatus[] = ["Reported", "Triage"];
/** Answering "was personal data involved?". Towards yes, any handler; after triage, or when the answer was no, with a reason. To no only early, only
 *  from "not known yet", by a manager with a reason: after that, only the breach decision settles it. */
export function personalDataBlock(p: Person, x: Incident, to: unknown, why: string, c: Ctx & { decided?: boolean } = {}): string | null {
  const no = handleBlock(p, x, c); if (no) return no;
  if (to !== "yes" && to !== "no") return to === "unknown" && x.personalData !== "unknown" ? "This question is already answered. It cannot go back to not known." : "Choose yes or no.";
  if (to === x.personalData) return "That is already the answer.";
  if (to === "yes") return EARLY.includes(x.status) && x.personalData === "unknown" ? null : reasonText(why);
  if (x.personalData === "yes" || !EARLY.includes(x.status) || c.decided) return "Only the breach decision can settle this now: ask for the decision that it is not a personal data breach.";
  return !isManager(p, x) ? MANAGER_WHY : reasonText(why);
}

/* ---------- states ---------- */
export interface Move { from: readonly IncidentStatus[]; to: IncidentStatus; by: "manager" | "handler"; /** the button */ label: string; /** what the person writes: how it was done, or why it goes back */ note?: string }
export const MOVES: readonly Move[] = [
  { from: ["Reported"], to: "Triage", by: "manager", label: "Start triage" },
  { from: ["Triage"], to: "Investigating", by: "handler", label: "Start investigation" },
  { from: ["Investigating"], to: "Contained", by: "handler", label: "Mark as contained", note: "How it was contained" },
  { from: ["Contained"], to: "Recovered", by: "handler", label: "Mark as recovered", note: "How things were put right" },
  { from: ["Recovered"], to: "In review", by: "handler", label: "Start review" },
  { from: ["Contained", "Recovered", "In review"], to: "Investigating", by: "handler", label: "Back to investigating", note: "A reason" },
];
export const moveOf = (from: IncidentStatus, to: string): Move | null => MOVES.find((m) => m.to === to && m.from.includes(from)) ?? null;
/** The moves out of a state, the forward one first. */
export const movesFrom = (from: IncidentStatus): Move[] => MOVES.filter((m) => m.from.includes(from));
/** What an incident still needs before it is investigated. */
export const triageGaps = (x: Pick<Incident, "severity" | "type" | "leadId">): string[] => [...(x.severity ? [] : ["a severity"]), ...(x.type ? [] : ["a type"]), ...(x.leadId ? [] : ["a lead"])];
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** Why this person cannot move the incident to that state, or null. `note` undefined: asked before they wrote it (the button). */
export function transitionBlock(p: Person, x: Incident, to: string, note?: string, c: Ctx = {}): string | null {
  const who = isHandler(p, x) ? null : HANDLER_WHY; const no = who ?? frozenBlock(x, c); if (no) return no;
  const m = moveOf(x.status, to); if (!m) return `An incident in ${x.status} does not go to ${String(to).slice(0, 40)}.`;
  if (m.by === "manager" && !isManager(p, x)) return MANAGER_WHY;
  if (x.status === "Triage") { const gaps = triageGaps(x); if (gaps.length) return `Set ${list(gaps)} first.`; }
  return m.note && note !== undefined ? textBlock(m.note, note, m.to === "Investigating" ? LIMITS.reason : { min: 10, max: LIMITS.note.max }) : null;
}
/** Recording it as not an incident: early, by one manager, with a reason. Never when personal data was involved, somebody decided or was told. */
export function notIncidentBlock(p: Person, x: Incident, why: string | undefined, c: Ctx & { decided?: boolean; sent?: boolean } = {}): string | null {
  const no = manageBlock(p, x, c); if (no) return no;
  if (!EARLY.includes(x.status)) return "The investigation has started. Close it with the outcome Not an incident instead: a second person then checks it.";
  if (x.personalData === "yes") return "Personal data was involved, so this needs a breach decision and a second person to close it.";
  if (c.decided) return "A breach decision exists, so a second person closes this incident.";
  if (c.sent) return "A notice was already sent, so a second person closes this incident.";
  return why === undefined ? null : reasonText(why);
}
export const MERGE_FROM: readonly IncidentStatus[] = ["Reported", "Triage", "Investigating"];
/** Merging `x` into `into`: a manager who sees both, with a reason. Never when something would be lost: a decision, a sent notice, personal data that
 *  the other incident says was not involved or whose breach decision (`intoDecided`: made, or waiting for its confirmation) was made without this
 *  one, or the investigation, when the other one could still be ended by one person. What the other one takes over: incidentMerge.ts. `into` null: not found, or not seen. */
export function mergeBlock(p: Person, x: Incident, into: Incident | null | undefined, why: string | undefined, c: Ctx & { decided?: boolean; sent?: boolean; intoClosing?: boolean; intoDecided?: boolean } = {}): string | null {
  const no = manageBlock(p, x, c); if (no) return no;
  if (!MERGE_FROM.includes(x.status)) return `An incident in ${x.status} is no longer merged. Link the other incident in a note and close this one.`;
  if (c.decided) return "A breach decision was made on this incident, so it cannot be merged.";
  if (c.sent) return "A notice was sent for this incident, so it cannot be merged.";
  if (into === undefined) return null;
  if (!into || !seesIncident(p, into)) return "Choose an open incident you can see.";
  if (into.id === x.id) return "Choose another incident.";
  if (isFinal(into.status)) return `${into.id} is no longer open. Choose an open incident.`;
  if (c.intoClosing) return `${into.id} is waiting to be closed. Choose another incident, or wait for the decision.`;
  if (x.personalData !== "no" && into.personalData === "no") return `Personal data ${x.personalData === "yes" ? "was" : "may have been"} involved here, but ${into.id} says it was not. Correct ${into.id} first.`;
  if (into.status === "Reported") return `Nobody has started the triage of ${into.id} yet. Start it first, or merge that report into this incident.`;
  if (EARLY.includes(into.status) && !EARLY.includes(x.status)) return `This incident is already investigated, but ${into.id} is not. Start the investigation of ${into.id} first, or merge it into this incident.`;
  if (x.personalData !== "no" && c.intoDecided) return `${into.id} already has a breach decision, made without what is known here. Decide about this incident on its own instead.`;
  return why === undefined ? null : reasonText(why);
}
/** Linking a record. */
export const linkBlock = (p: Person, x: Incident, l: { kind: unknown; id: unknown }, c: Ctx = {}): string | null => handleBlock(p, x, c) ?? (!oneOf(LINK_KINDS, l.kind) || typeof l.id !== "string" || !l.id ? "Choose a record to link."
  : x.links.some((k) => k.kind === l.kind && k.id === l.id) ? "It is already linked." : x.links.length >= LINKS_MAX ? `At most ${LINKS_MAX} links per incident.` : null);
/** Taking a link off. An action of the review stays: it says what was done. */
export const unlinkBlock = (p: Person, x: Incident, l: { kind: unknown; id: unknown }, c: Ctx = {}): string | null => { const no = handleBlock(p, x, c); if (no) return no;
  const k = x.links.find((y) => y.kind === l.kind && y.id === l.id); return !k ? "It is not linked." : k.action ? "This action came from the review, so it stays on the incident." : null; };
/** What to know before an action of a restricted incident becomes an issue. */
export const ACTION_RESTRICTED_WARNING = "This incident is restricted, but issues are visible to more people. Leave out names and details in the action.";
