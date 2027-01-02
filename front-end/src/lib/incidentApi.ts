/* Incidents: the contract between the server (server/ws/incidents.ts), the demonstration (services/incidents.ts) and the screens (docs/security/SOD_MATRIX.md
   section 41). Every route, what it takes and what it answers; and the pure builders of the answers, so both builds answer the same shape by the same
   rules. Each `can` entry is the refusal this person would get for that action, or null: the screens show it, the routes ask the same rule again.
   No field has a name server/responseGuard.ts removes (token, secret, link, uri, full, codes). Pure.

   A screen builds an address with the functions under "addresses". A change sends the version it holds (`_v`) as X-Record-Version by itself
   (services/ws.ts). Refusals: 400 with the rule's text, 403 when the person may not, 404 "Incident not found." when it does not exist or they do not see
   it, 409 when the record changed since. */
import { actionsOf, CLOSER_WHO, closeAskBlock, closeDecideBlock, closersOf, closingGaps, needsAction, nextStep, noCloserFor, ownReport, REPORT_STATE, reviewBlock, stepIndex, type ActionInput, type Gap, type IncidentKpi, type IncidentRow, type NextStep, type OwnIncidentReport, type ReviewField } from "./incidentSteps";
import { AS_LABEL, askAgainBlock, breachDeciders, confirmBlock, currentDecision, decideBlock, decidersText, decisionMissing, deciderIdsOf, lastDeciderBlock, outcomeText, type BreachProposal, type BreachSetting, type DutyMember } from "./incidentDecision";
import { addNoticeBlock, DAY, discardRuleBlock, dueTextOf, isOpenNotice, noRuleDecider, retireRuleBlock, RECIPIENT_LABEL, ruleChangeBlock, ruleContent, ruleDecideBlock, ruleDeciders, ruleEditBlock, ruleLimitBlock, rulesOf, sendBlock, sentLate, submitRuleBlock, waiveBlock,
  type IncidentRule, type NoticeInput, type RuleContent, type RuleStatus, type SendInput } from "./incidentRules";
import { assessBlock, assessmentOpen, awareBlock, childNo, chooseLeadBlock, closedByText, followUpBlock, handleBlock, incPathFor, isFinal, isHandler, isInternal, LEAD_ROLES, LEGACY_OPEN_TEXT, LINK_LABEL, LINKS_MAX, LIMITS, mergeBlock, movesFrom, namePeopleBlock, noteBlock, notIncidentBlock,
  opensIncidents, personalDataBlock, personalDataText, reportBlock, restrictBlock, roleBase, seesDecision, seesIncident, transitionBlock, unrestrictBlock,
  type Assessment, type BreachOutcome, type DecidedAs, type DetailsInput, type Incident, type IncidentDecision, type IncidentEvent, type IncidentNotice, type IncidentStatus, type IncidentType, type LinkKind, type NoticeSend, type NoticeStatus, type OutcomeKind, type Person, type PersonalData, type Recipient, type ReportInput, type Severity } from "./incidents";
import { BREACH_KIND, breachTitle, CLOSE_KIND, closeTitle, RULE_KIND, ruleTitle } from "./incidentKinds";
import { eventLabel, reporterText } from "./incidentTexts";
import type { Tier } from "./governance";

/* ---------- what each operation takes ---------- */
/** POST ws/incidents/:id/<op>. Times are milliseconds (UTC); people are member ids (persona ids in the demonstration). */
export interface OpBodies {
  /** to another state (transitionBlock). `note`: how it was done, or why it goes back */ move: { to: IncidentStatus; note?: string };
  "not-incident": { why: string };
  /** into another open incident */ merge: { into: string; why: string };
  /** only the fields that are sent change */ details: Partial<DetailsInput>;
  lead: { memberId: string };
  /** naming people and taking them off */ people: { add?: string[]; remove?: string[] };
  restrict: Record<string, never>;
  unrestrict: { why: string };
  aware: { at: number; why: string };
  "personal-data": { answer: "yes" | "no"; why?: string };
  note: { text: string; occurredAt?: number | null };
  /** linking a record */ attach: { kind: LinkKind; id: string };
  detach: { kind: LinkKind; id: string };
  assessment: Partial<Assessment>;
  /** the breach decision. Asks for a fresh confirmation of who they are (STEP_UP_OPS) */ decide: { outcome: BreachOutcome; reasons: string };
  /** asking the people who decide to look at it again */ "ask-decision": { why: string };
  /** `commitmentId`: the contract commitment it comes from */ notice: NoticeInput & { commitmentId?: string };
  "notice-sent": SendInput & { noticeId: string };
  "notice-waive": { noticeId: string; why: string };
  review: Partial<Record<ReviewField, string>>;
  /** creates an issue */ action: ActionInput;
  /** asks a second person to close it. Approved, rejected or withdrawn by POST ws/four-eyes/:id/:decision, as every request */ close: { kind: OutcomeKind; text: string };
}
export type IncidentOp = keyof OpBodies;
/** What every operation answers: the record's id and its version after the change. */
export interface Done { id: string; version: number }
interface OpExtras { decide: { /** "Waiting": a second Company Admin confirms it first */ status: "Recorded" | "Waiting" }; notice: { noticeId: string }; action: { issueId: string }; close: { requestId: string } }
export type OpAnswer<K extends IncidentOp = IncidentOp> = Done & (K extends keyof OpExtras ? OpExtras[K] : unknown);
/** Every operation, in the order of the page, with what the button says. */
export const OP_LABEL: Record<IncidentOp, string> = { move: "Change the state", "not-incident": "Not an incident", merge: "Merge", details: "Edit details", lead: "Set the lead", people: "Name people", restrict: "Make restricted", unrestrict: "Lift the restriction", aware: "Change when you became aware", "personal-data": "Answer whether personal data was involved",
  note: "Add a note", attach: "Link a record", detach: "Remove the link", assessment: "Save the assessment", decide: "Decide", "ask-decision": "Ask for a new decision", notice: "Add a notice", "notice-sent": "Record as sent", "notice-waive": "Not needed", review: "Save the review", action: "Create an action", close: "Ask to close" };
export const INCIDENT_OPS = Object.keys(OP_LABEL) as IncidentOp[];
export const isIncidentOp = (v: unknown): v is IncidentOp => typeof v === "string" && Object.hasOwn(OP_LABEL, v);
/** Operations that ask for a fresh confirmation of who the person is, like the approval of a privileged request. */
export const STEP_UP_OPS: readonly IncidentOp[] = ["decide"];

/** POST ws/incident-rules/:id/<op>. */
export interface RuleOpBodies { edit: RuleContent; submit: Record<string, never>; retire: Record<string, never>; discard: Record<string, never> }
export type RuleOp = keyof RuleOpBodies;
export const RULE_OPS: readonly RuleOp[] = ["edit", "submit", "retire", "discard"];

/* ---------- what each route answers ---------- */
/** A report, and a follow-up of an incident that ended (`followUpOf`, which the person must see: followUpBlock). "New incident" in the module sends the same. */
export type ReportBody = ReportInput & { followUpOf?: string };
/** `text`: incidentTexts.ts REPORT_THANKS. */
export interface ReportAnswer { id: string; text: string }
/** The query engine's parameters (server/ws/query.ts). `tab`: incidentSteps.ts INCIDENT_TABS; the filters: exact values, `lead` by name. */
export interface ListQuery { tab?: string; q?: string; severity?: string; status?: string; type?: string; lead?: string; sort?: "newest" | "oldest"; cursor?: string; limit?: string }
export const LIST_FILTERS = ["severity", "status", "type", "lead"] as const;
/** One page of the list. `total`: everything the person sees; `matched`: what fits the tab, the search and the filters. */
export interface IncidentListAnswer { rows: IncidentRow[]; next: string | null; limit: number; total: number; matched: number; tabs: Record<string, number> | null; kpis: Record<IncidentKpi | "total", number> }
/** `decisionsAfter`: the `decisionsNext` of the answer before. */
export interface DataQuery { decisionsAfter?: string }
/** `eventsBefore`: the `eventsNext` of the answer before (the number of the last entry shown). */
export interface DetailQuery { eventsBefore?: string }
export interface LinkedIncident { id: string; title: string; status: IncidentStatus; severity: Severity | null; path: string }
export interface LinkedAnswer { incidents: LinkedIncident[] }

export interface PersonRef { id: string; name: string }
/** Another incident this one names. `opens`: the person sees it, so its id is shown as a way in. */
export interface RelatedView { id: string; opens: boolean }
/** `name`: null when the person's role does not open that module; the id alone is shown then. */
export interface LinkView { kind: LinkKind; label: string; id: string; name: string | null; opens: boolean; at: number }
/** An action of the review. `status` and `dueDate`: the issue's own, null when it was deleted. */
export interface ActionView { id: string; title: string; status: string | null; dueDate: string | null; opens: boolean }
export interface EventView { id: string; n: number; at: number; occurredAt: number | null; by: string; code: string; label: string; text: string }
export interface DecisionView { id: string; incidentId: string; at: number; decider: string; as: DecidedAs; asLabel: string; setting: string; fallbackWhy: string | null; outcome: BreachOutcome; outcomeText: string; reasons: string; severity: Severity | null; type: IncidentType | null; awareAt: number;
  confirmedBy: string | null; confirmedAt: number | null; confirmedWhy: string | null; supersedes: string | null; /** the one that counts now */ inForce: boolean }
/** A breach decision in the register. `gone`: its incident was deleted after the retention period; only Company Admins get such a row. `path`: its page. */
export interface RegisterRow extends DecisionView { gone: boolean; path: string | null }
/** What a notice is called now, in one word for the chip. */
export type NoticeState = "Overdue" | "Due within 24 hours" | "Due" | "Waiting for decision" | "Sent" | "Sent late" | "Not needed";
export type SendView = Omit<NoticeSend, "byId" | "evidenceId"> & { evidenceId: string | null };
export interface NoticeView { id: string; recipient: Recipient; recipientLabel: string; name: string; hours: number | null; source: string; ruleId: string | null; commitmentId: string | null; dueAt: number | null; dueText: string; status: NoticeStatus; state: NoticeState;
  /** the breach decision is still missing, while the time runs */ waiting: boolean; /** the decision that asks for it */ requiredBy: string | null; sends: SendView[]; waivedWhy: string | null; waivedBy: string | null; waivedAt: number | null; can: { send: string | null; waive: string | null } }
/** What an open request asks for. */
export type RequestWhat = { kind: "close"; outcomeKind: OutcomeKind; text: string } | { kind: "breach"; decider: string; asLabel: string; fallbackWhy: string | null; outcome: BreachOutcome; outcomeText: string; reasons: string } | { kind: "rule"; ruleId: string; retire: boolean };
/** An open request, decided by POST ws/four-eyes/:id/approve|reject|withdraw {reason}. `block`: why this person cannot approve or reject it, or null; `mine`:
 *  they asked, so they may withdraw it. */
export interface RequestView { id: string; kind: string; title: string; requestedBy: string; createdAt: number; expiresAt: number; what: RequestWhat; block: string | null; mine: boolean }
/** Every action of the page that has one answer. States, notices, personal data and requests have their own. */
export type CanKey = Exclude<IncidentOp, "move" | "notice-sent" | "notice-waive" | "personal-data" | "detach"> | "follow-up";
export interface MoveView { to: IncidentStatus; label: string; /** what the person has to write, or null */ note: string | null; why: string | null }
/** People to choose from; a list is there only when the person may use it. `owners`: who can be given an action. */
export interface Pickers { lead?: PersonRef[]; people?: PersonRef[]; owners?: PersonRef[] }
export interface IncidentView {
  kind: "record"; id: string; _v: number; path: string; title: string; description: string; status: IncidentStatus; /** its place on the progress bar, -1 for Merged and Not an incident */ step: number; severity: Severity | null; type: IncidentType | null;
  reporter: string; reportedAt: number; noticedAt: number; awareAt: number; leadId: string | null; lead: string | null; restricted: boolean; named: PersonRef[]; personalData: PersonalData; personalDataText: string; /** it is on the "Needs action" tab */ needsAction: boolean;
  assessment: Assessment; impact: string; rootCause: string; lessons: string; noActionsWhy: string; links: LinkView[]; actions: ActionView[]; mergedInto: RelatedView | null; followUpOf: RelatedView | null; followUps: RelatedView[];
  closedAt: number | null; closedBy: string | null; outcome: string; outcomeKind: OutcomeKind | null; /** what to know of a record of an earlier version */ legacyText: string | null;
  /** the breach assessment. `deciders`: who decides now and why, or why nobody can; null once it is not open */ breach: { open: boolean; missing: boolean; /** the decision in force */ current: string | null; setting: BreachSetting; deciders: string | null; /** nobody can decide */ nobody: boolean };
  /** newest first */ decisions: DecisionView[]; notices: NoticeView[]; /** newest first, EVENT_PAGE at a time */ events: EventView[]; eventsNext: number | null; requests: RequestView[];
  /** what closing still needs */ gaps: Gap[]; next: NextStep | null; can: Record<CanKey, string | null>; moves: MoveView[]; personalDataCan: { yes: string | null; no: string | null }; /** why this person cannot set a later time of awareness */ laterAware: string | null; people?: Pickers;
}
/** What somebody who reported it and does not see it reads on the same address: their own title, when, and where it stands. Nothing else, ever. */
export interface IncidentReceipt { kind: "receipt"; id: string; title: string; reportedAt: number; state: OwnIncidentReport["state"]; label: string; text: string }
/** GET ws/incidents/:id. */
export type IncidentAnswer = IncidentView | IncidentReceipt;

export interface RuleView extends RuleContent { id: string; _v: number; status: RuleStatus; version: number; draft: (RuleContent & { status: "Draft" | "Waiting for confirmation" }) | null; /** who wrote the version that is not confirmed, by name */ editors: string[]; confirmedBy: string | null; confirmedAt: number | null;
  request: RequestView | null; can: Record<RuleOp, string | null> }
/** GET ws/data/incidents: what the module's page needs beside the list. */
export interface IncidentsData {
  tier: Tier; /** incidentRules.ts START_RULE first when it is not stored; the templates are RULE_TEMPLATES */ rules: RuleView[]; counts: Record<IncidentKpi, number>;
  /** the company's setting, and who would decide a breach now, on an incident without a lead */ breach: { setting: BreachSetting; as: DecidedAs | null; deciders: PersonRef[]; confirmers: PersonRef[]; text: string; nobody: boolean };
  /** the breach decisions register, newest first. A page can hold fewer rows than the page before: go on while `decisionsNext` is there */ decisions: RegisterRow[]; decisionsNext: string | null;
  can: { report: string | null; /** writing a new notification rule */ addRule: string | null };
  /** "a Company Admin or a Process Owner" and the like, for the help texts */ closers: string;
}

/* ---------- the routes ---------- */
interface R<Q, B, A> { query: Q; body: B; answer: A }
type None = Record<string, never>;
export interface IncidentApi {
  "POST ws/incident-reports": R<None, ReportBody, ReportAnswer>;
  "GET ws/query/incidents": R<ListQuery, None, IncidentListAnswer>;
  "GET ws/data/incidents": R<DataQuery, None, IncidentsData>;
  "GET ws/incidents/:id": R<DetailQuery, None, IncidentAnswer>;
  "POST ws/incidents/:id/:op": R<None, OpBodies[IncidentOp], OpAnswer>;
  "GET ws/incidents/linked/:kind/:id": R<None, None, LinkedAnswer>;
  "POST ws/incident-rules": R<None, RuleContent, Done>;
  "POST ws/incident-rules/:id/:op": R<None, RuleOpBodies[RuleOp], /** discarding a rule that was never in force removes it: version 0 */ Done>;
}
export interface RouteInfo { /** the module the role must open; null: the route asks seesIncident itself, because people named on an incident open it from My Work */ mod: "work" | "incidents" | null; about: string }
export const INCIDENT_ROUTES: { readonly [K in keyof IncidentApi]: RouteInfo } = {
  "POST ws/incident-reports": { mod: "work", about: "Reports an incident, or a follow-up of one that ended. Every internal role." },
  "GET ws/query/incidents": { mod: "incidents", about: "One page of the list, its tabs, tiles and filters, in the scope of incidentScope." },
  "GET ws/data/incidents": { mod: "incidents", about: "Notification rules, who decides a breach, the tiles' numbers and the breach decisions register." },
  "GET ws/incidents/:id": { mod: null, about: "One incident for whoever sees it; the receipt for its reporter; else not found." },
  "POST ws/incidents/:id/:op": { mod: null, about: "One operation (OpBodies) on an incident the person sees; else not found." },
  "GET ws/incidents/linked/:kind/:id": { mod: null, about: "The incidents linked to a record, only those the person sees. The person must be able to open the record's module." },
  "POST ws/incident-rules": { mod: "incidents", about: "A new notification rule, as a draft. From a template: send the template's content." },
  "POST ws/incident-rules/:id/:op": { mod: "incidents", about: "Changes, submits, retires or discards a rule (RuleOpBodies)." },
};
/* addresses */
export const REPORT_PATH = "/ws/incident-reports", INCIDENTS_DATA_PATH = "/ws/data/incidents", INCIDENTS_LIST_PATH = "/ws/query/incidents", RULES_PATH = "/ws/incident-rules";
export const detailPath = (id: string, eventsBefore?: number | null): string => `/ws/incidents/${encodeURIComponent(id)}${eventsBefore ? `?eventsBefore=${eventsBefore}` : ""}`;
export const opPath = (id: string, op: IncidentOp): string => `/ws/incidents/${encodeURIComponent(id)}/${op}`;
export const linkedPath = (kind: LinkKind, id: string): string => `/ws/incidents/linked/${kind}/${encodeURIComponent(id)}`;
export const ruleOpPath = (id: string, op: RuleOp): string => `${RULES_PATH}/${encodeURIComponent(id)}/${op}`;

/* ---------- the builders ---------- */
/** What the requests of this module carry. Approval lists show payloads: My Work lists a request only to people who see the incident. */
export interface ClosePayload { incidentId: string; outcomeKind: OutcomeKind; text: string }
export type BreachPayload = BreachProposal;
export interface RulePayload { ruleId: string; version: number; retire: boolean }
/** A request that is pending and has not run out. */
export interface OpenRequest { id: string; kind: string; subject: string; requestedById: string; requestedBy: string; createdAt: number; expiresAt: number; payload: ClosePayload | BreachPayload | RulePayload }
export const EVENT_PAGE = 50, REGISTER_PAGE = 50;

export interface ViewCtx {
  now: number; tier: Tier; /** breachSettingOf */ setting: BreachSetting; /** every member with their duties in force and whether they are active */ members: readonly DutyMember[];
  /** the stored record's version, 0 when it has none */ version: number; /** the open requests about this incident */ requests: readonly OpenRequest[];
  /** whether the person's role opens the module of a linked record */ opensKind: (k: LinkKind) => boolean;
  /** whether the person sees another incident, by id (read before). Unknown: no */ sees?: (id: string) => boolean;
  /** the issues of its actions, by id */ issues?: ReadonlyMap<string, { status: string; dueDate: string }>; /** the ids of its follow-ups */ followUps?: readonly string[]; /** show the timeline before this entry */ eventsBefore?: number | null;
}
const ref = (m: { id: string; name: string }): PersonRef => ({ id: m.id, name: m.name });
/** A reason long enough, to ask a rule what it says before the person wrote one (the button). */
const WRITTEN = "x".repeat(LIMITS.reason.min);

export const decisionView = (d: IncidentDecision, inForce: boolean): DecisionView => ({ id: d.id, incidentId: d.incidentId, at: d.at, decider: d.decider, as: d.as, asLabel: AS_LABEL[d.as], setting: d.setting, fallbackWhy: d.fallbackWhy ?? null, outcome: d.outcome, outcomeText: outcomeText(d.outcome), reasons: d.reasons,
  severity: d.severity ?? null, type: d.type ?? null, awareAt: d.awareAt ?? d.at, confirmedBy: d.confirmedBy ?? null, confirmedAt: d.confirmedAt ?? null, confirmedWhy: d.confirmedWhy ?? null, supersedes: d.supersedes ?? null, inForce });
export function noticeState(n: IncidentNotice, now: number): NoticeState {
  if (n.status === "Sent") return sentLate(n) ? "Sent late" : "Sent";
  if (!isOpenNotice(n)) return "Not needed";
  return n.dueAt !== null && n.dueAt <= now ? "Overdue" : n.dueAt !== null && n.dueAt <= now + DAY ? "Due within 24 hours" : n.status;
}
export const noticeView = (p: Person, x: Incident, n: IncidentNotice, now: number, c: { closing?: boolean; decided?: boolean; others?: readonly IncidentNotice[] } = {}): NoticeView => ({ id: n.id, recipient: n.recipient, recipientLabel: RECIPIENT_LABEL[n.recipient], name: n.name, hours: n.hours, source: n.source, ruleId: n.ruleId ?? null, commitmentId: n.commitmentId ?? null, dueAt: n.dueAt, dueText: dueTextOf(n, now),
  status: n.status, state: noticeState(n, now), waiting: n.status === "Waiting for decision", requiredBy: n.requiredBy ?? null, sends: n.sends.map((s) => ({ at: s.at, sentAt: s.sentAt, channel: s.channel, reference: s.reference, note: s.note, evidenceId: s.evidenceId ?? null, by: s.by, late: s.late })),
  waivedWhy: n.waivedWhy ?? null, waivedBy: n.waivedBy ?? null, waivedAt: n.waivedAt ?? null, can: { send: sendBlock(p, x, n, undefined, now, c), waive: waiveBlock(p, x, n, undefined, c) } });
export const eventView = (e: IncidentEvent): EventView => ({ id: e.id, n: childNo(e.id), at: e.at, occurredAt: e.occurredAt ?? null, by: e.by, code: e.code, label: eventLabel(e.code), text: e.text });
/** One page of a timeline, newest first. `events`: all of them, or already only this page. */
export function eventPage(events: readonly IncidentEvent[], before?: number | null): { events: EventView[]; eventsNext: number | null } {
  const rows = events.map(eventView).filter((e) => !before || e.n < before).sort((a, b) => b.n - a.n).slice(0, EVENT_PAGE); const last = rows.at(-1)?.n ?? 0;
  return { events: rows, eventsNext: last > 1 ? last : null };
}
/** The ids of one page of a timeline, for a store that reads by id: entries are numbered without a gap. `newest`: the highest number (the last entry's). */
export const eventPageIds = (id: string, newest: number, before?: number | null): string[] => { const top = Math.min(newest, (before || newest + 1) - 1); return Array.from({ length: Math.max(0, Math.min(EVENT_PAGE, top)) }, (_, i) => `${id}.e${top - i}`); };

const isClose = (r: OpenRequest): r is OpenRequest & { payload: ClosePayload } => r.kind === CLOSE_KIND;
const isBreach = (r: OpenRequest): r is OpenRequest & { payload: BreachPayload } => r.kind === BREACH_KIND;
function requestView(p: Person, r: OpenRequest, title: string, what: RequestWhat, block: string | null): RequestView {
  return { id: r.id, kind: r.kind, title, requestedBy: r.requestedBy, createdAt: r.createdAt, expiresAt: r.expiresAt, what, block, mine: r.requestedById === p.id };
}

/** One incident as this person reads it, or null when they do not see it: then receiptView, and else not found. `notices`: incidentRules.ts noticesOf.
 *  `decisions`: every stored one. The same on the server and in the demonstration. */
export function incidentView(x: Incident, events: readonly IncidentEvent[], decisions: readonly IncidentDecision[], notices: readonly IncidentNotice[], person: Person, ctx: ViewCtx): IncidentView | null {
  const p = person; if (!seesIncident(p, x)) return null;
  const open = ctx.requests.filter((r) => r.subject === x.id && r.expiresAt > ctx.now); const close = open.find(isClose); const breach = open.find(isBreach);
  const me = ctx.members.find((m) => m.id === p.id && m.active); const mine: DutyMember = { id: p.id, name: me?.name ?? "", role: p.role, duties: me?.duties ?? [], active: true };
  const current = currentDecision(decisions); const c = { closing: !!close, decided: !!current, sent: notices.some((n) => n.status === "Sent"), pending: !!breach };
  const facts = { notices, decisions, pending: !!breach }; const isOpen = assessmentOpen(x); const d = breachDeciders(ctx.setting, ctx.members, x);
  const ask = { tier: ctx.tier, requesterId: close ? close.requestedById : isHandler(p, x) ? p.id : null }; const closers = closersOf(ctx.members, x, ask); const nobody = noCloserFor(ctx.members, x, ask);
  const nameOf = (id: string) => ctx.members.find((m) => m.id === id)?.name ?? "Former member"; const sees = (id: string): RelatedView => ({ id, opens: ctx.sees?.(id) ?? false });
  const choose = chooseLeadBlock(p, x, c), handle = handleBlock(p, x, c), review = reviewBlock(p, x, c), name = namePeopleBlock(p, x, c);
  const can: Record<CanKey, string | null> = {
    "not-incident": notIncidentBlock(p, x, undefined, c), merge: mergeBlock(p, x, undefined, undefined, c), details: handle, lead: choose, people: name, restrict: restrictBlock(p, x, c), unrestrict: unrestrictBlock(p, x, WRITTEN, c),
    aware: awareBlock(p, x, x.awareAt - 1, WRITTEN, ctx.now, c), note: noteBlock(p, x, c), attach: handle ?? (x.links.length >= LINKS_MAX ? `At most ${LINKS_MAX} links per incident.` : null), assessment: assessBlock(p, x, c), decide: decideBlock(p, x, d, c), "ask-decision": askAgainBlock(p, x, !!current, c),
    notice: handle ?? addNoticeBlock(p, x, { recipient: "other", name: "Name", hours: null, dueAt: null, source: "Source" }, c), review, action: review, close: closeAskBlock(p, x, facts, undefined, c) ?? (closers.length ? null : nobody), "follow-up": followUpBlock(p, x),
  };
  const deciderIds = deciderIdsOf(decisions, breach?.requestedById); const active = ctx.members.filter((m) => m.active);
  const people: Pickers = {
    ...(can.lead ? {} : { lead: active.filter((m) => (LEAD_ROLES as readonly string[]).includes(roleBase(m.role)) && m.id !== x.leadId && !deciderIds.includes(m.id) && !lastDeciderBlock(ctx.setting, ctx.members, x, m, breach?.requestedById)).map(ref) }),
    ...(can.people ? {} : { people: active.filter((m) => isInternal(m.role) && m.id !== x.leadId && !x.accessIds.includes(m.id)).map(ref) }), ...(can.action ? {} : { owners: active.filter((m) => isInternal(m.role)).map(ref) }),
  };
  const personal = { yes: personalDataBlock(p, x, "yes", WRITTEN, c), no: personalDataBlock(p, x, "no", WRITTEN, c) }; const final = isFinal(x.status);
  return {
    kind: "record", id: x.id, _v: ctx.version, path: incPathFor(p.role, x.id), title: x.title, description: x.description, status: x.status, step: stepIndex(x), severity: x.severity, type: x.type, reporter: x.reporter, reportedAt: x.reportedAt, noticedAt: x.noticedAt, awareAt: x.awareAt,
    leadId: x.leadId, lead: x.lead, restricted: x.restricted, named: x.accessIds.map((id) => ({ id, name: nameOf(id) })), personalData: x.personalData, personalDataText: personalDataText(x), needsAction: needsAction({ ...x, needsDecision: decisionMissing(x, decisions) }, ctx.now),
    assessment: x.assessment, impact: x.impact, rootCause: x.rootCause, lessons: x.lessons, noActionsWhy: x.noActionsWhy,
    links: x.links.filter((l) => !l.action).map((l) => { const opens = ctx.opensKind(l.kind); return { kind: l.kind, label: LINK_LABEL[l.kind], id: l.id, name: opens ? l.name : null, opens, at: l.at }; }),
    actions: actionsOf(x).map((l) => { const i = ctx.issues?.get(l.id); return { id: l.id, title: l.name, status: i?.status ?? null, dueDate: i?.dueDate ?? null, opens: ctx.opensKind("issue") }; }),
    mergedInto: x.mergedInto ? sees(x.mergedInto) : null, followUpOf: x.followUpOf ? sees(x.followUpOf) : null, followUps: (ctx.followUps ?? []).map(sees),
    closedAt: x.closedAt, closedBy: x.closedBy, outcome: x.outcome, outcomeKind: x.outcomeKind, legacyText: closedByText(x) ?? (x.legacy && !final && !x.leadId ? LEGACY_OPEN_TEXT : null),
    breach: { open: isOpen, missing: decisionMissing(x, decisions), current: current?.id ?? null, setting: ctx.setting, deciders: isOpen ? decidersText(d) : null, nobody: isOpen && !!d.nobody },
    decisions: [...decisions].sort((a, b) => childNo(b.id) - childNo(a.id)).map((k) => decisionView(k, k.id === current?.id)), notices: notices.map((n) => noticeView(p, x, n, ctx.now, { closing: !!close, decided: !!current, others: notices })), ...eventPage(events, ctx.eventsBefore),
    requests: [
      ...(close ? [requestView(p, close, closeTitle(x.id), { kind: "close", outcomeKind: close.payload.outcomeKind, text: close.payload.text }, closeDecideBlock(mine, x, facts, { tier: ctx.tier, requesterId: close.requestedById, outcomeKind: close.payload.outcomeKind }))] : []),
      ...(breach ? [requestView(p, breach, breachTitle(x.id), { kind: "breach", decider: breach.payload.decider, asLabel: AS_LABEL[breach.payload.as], fallbackWhy: breach.payload.fallbackWhy ?? null, outcome: breach.payload.outcome, outcomeText: outcomeText(breach.payload.outcome), reasons: breach.payload.reasons }, confirmBlock(p, x, breach.requestedById, { closing: !!close }))] : []),
    ],
    gaps: final ? [] : closingGaps(x, facts), next: nextStep(x, facts, ctx.now, { tier: ctx.tier, closing: !!close, pendingDecision: !!breach, closers, noCloser: nobody, ...(isOpen ? { deciders: decidersText(d) } : {}) }), can,
    moves: final ? [] : movesFrom(x.status).map((m) => ({ to: m.to, label: m.label, note: m.note ?? null, why: transitionBlock(p, x, m.to, undefined, c) })), personalDataCan: personal,
    laterAware: x.awareAt < ctx.now ? awareBlock(p, x, x.awareAt + 1, WRITTEN, ctx.now, c) : "The time you became aware cannot be in the future.", ...(Object.keys(people).length ? { people } : {}),
  };
}
/** The reporter's own view, or null for anybody else: never for a person outside the company's own roles. */
export function receiptView(x: Incident, p: Person): IncidentReceipt | null {
  if (!isInternal(p.role) || !p.id || x.reporterId !== p.id) return null;
  const r = ownReport(x, p); return { kind: "receipt", id: r.id, title: r.title, reportedAt: r.reportedAt, state: r.state, label: REPORT_STATE[r.state].label, text: reporterText(r) };
}
/** The incidents linked to a record, for its page: only those the person sees, the newest first. */
export const linkedIncidents = (rows: readonly Incident[], p: Person, kind: LinkKind, id: string): LinkedIncident[] => rows.filter((x) => seesIncident(p, x) && x.links.some((l) => l.kind === kind && l.id === id)).sort((a, b) => b.reportedAt - a.reportedAt)
  .map((x) => ({ id: x.id, title: x.title, status: x.status, severity: x.severity, path: incPathFor(p.role, x.id) }));

/** The register: the decisions this person may read, newest first. `rows`: one page of decisions; `all`: every decision of the
 *  incidents on it, because what replaced one is on an earlier page. `incidentOf`: the incident, or null when it does not exist any more. */
export const decisionRegister = (rows: readonly IncidentDecision[], all: readonly IncidentDecision[], p: Person, incidentOf: (id: string) => Incident | null): RegisterRow[] =>
  rows.flatMap((d) => { const x = incidentOf(d.incidentId); return seesDecision(p, x) ? [{ ...decisionView(d, currentDecision(all.filter((k) => k.incidentId === d.incidentId))?.id === d.id), gone: !x, path: x ? incPathFor(p.role, x.id) : null }] : []; }).sort((a, b) => b.at - a.at);

export interface DataCtx { now: number; tier: Tier; setting: BreachSetting; members: readonly DutyMember[]; /** the stored rules with their versions */ rules: readonly (IncidentRule & { _v?: number })[]; /** the open requests of RULE_KIND */ requests: readonly OpenRequest[]; counts: Record<IncidentKpi, number>; decisions: RegisterRow[]; decisionsNext: string | null }
export function ruleView(p: Person, r: IncidentRule & { _v?: number }, ctx: Pick<DataCtx, "tier" | "members" | "requests" | "now">): RuleView {
  const q = ctx.requests.find((k) => k.kind === RULE_KIND && k.subject === r.id && k.expiresAt > ctx.now); const retire = !!q && (q.payload as RulePayload).retire; const some = ruleDeciders(ctx.members, r, ctx.tier, p.id).length > 0 ? null : noRuleDecider(ctx.tier);
  const me = ctx.members.find((m) => m.id === p.id && m.active);
  return { id: r.id, _v: r._v ?? 0, ...ruleContent(r), status: r.status, version: r.version, draft: r.draft ? { ...ruleContent(r.draft), status: r.draft.status } : null, editors: r.editors.map((id) => ctx.members.find((m) => m.id === id)?.name ?? "Former member"), confirmedBy: r.confirmedBy ?? null, confirmedAt: r.confirmedAt ?? null,
    request: q ? requestView(p, q, ruleTitle(r.id, (q.payload as RulePayload).version, retire), { kind: "rule", ruleId: r.id, retire }, ruleDecideBlock({ id: p.id, role: p.role, duties: me?.duties ?? [] }, r, ctx.tier, q.requestedById)) : null,
    can: { edit: ruleChangeBlock(p.role, r), submit: submitRuleBlock(p.role, r) ?? some, retire: retireRuleBlock(p.role, r) ?? some, discard: discardRuleBlock(p.role, r) } };
}
/** The module's data, or null for a role that does not open it. */
export function incidentsData(p: Person, ctx: DataCtx): IncidentsData | null {
  if (!opensIncidents(p.role)) return null; const d = breachDeciders(ctx.setting, ctx.members, { leadId: null }); const rules = rulesOf(ctx.rules);
  return { tier: ctx.tier, rules: rules.map((r) => ruleView(p, r, ctx)), counts: ctx.counts, breach: { setting: ctx.setting, as: d.as, deciders: d.deciders, confirmers: d.confirmers, text: decidersText(d), nobody: !!d.nobody }, decisions: ctx.decisions, decisionsNext: ctx.decisionsNext,
    can: { report: reportBlock(p.role), addRule: ruleEditBlock(p.role) ?? ruleLimitBlock(rules) }, closers: CLOSER_WHO[ctx.tier] };
}
