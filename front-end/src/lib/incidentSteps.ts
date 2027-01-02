/* Incidents: closing, what to do next and who does it, the list (tabs, tiles, filters) and what a reporter sees of their own report
   (docs/security/SOD_MATRIX.md section 41). Pure. */
import { asIncident, everLed, frozenBlock, handleBlock, hasLed, isFinal, isInternal, ledText, moveOf, movesFrom, seesIncident, triageGaps, textBlock, LIMITS, INCIDENT_FINAL, OUTCOME_KINDS, SEVERITIES,
  type Ctx, type Incident, type IncidentDecision, type IncidentNotice, type IncidentStatus, type IncidentWhere, type Leads, type Person, type Severity } from "./incidents";
import { currentDecision, decidesKind, decisionMissing, type DutyMember } from "./incidentDecision";
import { CLOSE_KIND } from "./incidentKinds";
import { RECORD_TITLE_MAX } from "./rulesWs";
import type { Tier } from "./governance";
import { DAY, isOpenNotice, momentText, nearestDue, RECIPIENT_LABEL } from "./incidentRules";

/* ---------- closing ---------- */
export type GapKey = "state" | "severity" | "type" | "lead" | "impact" | "rootCause" | "lessons" | "actions" | "decision" | "notice";
export interface Gap { key: GapKey; text: string; /** the notice it is about */ noticeId?: string }
export interface Facts { notices: readonly IncidentNotice[]; decisions: readonly IncidentDecision[]; /** the decision that waits for its confirmation, or whether one does */ pending?: unknown }
const filled = (v: string) => v.trim().length >= LIMITS.review.min;
/** The actions the review created (each one is an issue), or the reason why none is needed. */
export const actionsOf = (x: Pick<Incident, "links">) => x.links.filter((l) => l.kind === "issue" && l.action);
/** What is still missing before a second person is asked to close it, in the order of the page; empty: nothing. Asked again when the request is decided
 *  and when it is applied. */
export function closingGaps(x: Incident, f: Facts): Gap[] {
  const out: Gap[] = []; const add = (key: GapKey, text: string, noticeId?: string) => out.push({ key, text, ...(noticeId ? { noticeId } : {}) });
  if (x.status !== "In review") add("state", "Start the review first.");
  if (!x.severity) add("severity", "Set the severity."); if (!x.type) add("type", "Set the type."); if (!x.leadId) add("lead", "Choose a lead.");
  if (f.pending) add("decision", "A breach decision waits for a second Company Admin. It has to be confirmed or rejected first.");
  else if (decisionMissing(x, f.decisions)) add("decision", "A breach decision is needed, because personal data was or may have been involved.");
  for (const n of f.notices) if (isOpenNotice(n)) add("notice", n.status === "Due" ? `Record the notice "${n.name}" as sent, or as not needed.` : `The notice "${n.name}" waits for the breach decision.`, n.id);
  if (!filled(x.impact)) add("impact", "Describe the impact."); if (!filled(x.rootCause)) add("rootCause", "Record the root cause."); if (!filled(x.lessons)) add("lessons", "Record what you learned.");
  if (!actionsOf(x).length && !filled(x.noActionsWhy)) add("actions", "Create an action, or say why none is needed.");
  return out;
}
const outcomeKindBlock = (kind: unknown, f: Facts): string | null => (kind === "Not an incident" && currentDecision(f.decisions)?.outcome.breach ? "The breach decision says it was a personal data breach, so the outcome cannot be Not an incident." : null);
/** Asking to close: a handler, when nothing is missing. `outcome` undefined: asked before they wrote it (the button). */
export function closeAskBlock(p: Person, x: Incident, f: Facts, o?: { kind: unknown; text: unknown }, c: Ctx = {}): string | null {
  const no = handleBlock(p, x, c); if (no) return no;
  const gaps = closingGaps(x, f); if (gaps.length) return gaps.length === 1 ? gaps[0].text : `${gaps[0].text} ${gaps.length - 1} more ${gaps.length === 2 ? "point is" : "points are"} missing.`;
  if (!o) return null;
  if (!(OUTCOME_KINDS as readonly unknown[]).includes(o.kind)) return "Choose the outcome.";
  return outcomeKindBlock(o.kind, f) ?? textBlock("The outcome", o.text, LIMITS.outcome);
}
/** Who never decides the closure, besides the person who asks for it (the engine refuses them itself): the lead, and whoever led it. */
export const closeForbid = (x: Leads): string[] => everLed(x);
export const CLOSE_APPROVERS: readonly string[] = ["admin", "owner"];
/** Who approves a closure, by plan: the four-eyes engine's rule for programme requests. */
export const CLOSER_WHO: Record<Tier, string> = { standard: "a Company Admin or a Process Owner", regulated: "a Compliance Lead or a Process Owner" };
export interface CloseAsk { tier: Tier; /** who asked, or would ask */ requesterId?: string | null; /** the outcome that was asked for, checked with `f` against the decision in force */ outcomeKind?: unknown }
/** Why this person cannot approve or reject the closure, or null: they must see the incident, not have asked, never have led it (also when they became its
 *  lead after the request), and be somebody who decides it on this plan. `f`: and nothing may be missing. Ask it before the vote and when it is applied. */
export const closeDecideBlock = (p: Pick<DutyMember, "id" | "role" | "duties">, x: Incident, f: Facts | null, c: CloseAsk): string | null => (!seesIncident(p, x) ? "You cannot see this incident, so you cannot decide this."
  : c.requesterId && c.requesterId === p.id ? "Segregation of duties: you asked to close this incident, so somebody else decides." : hasLed(p, x) ? `Segregation of duties: ${ledText(p, x)}, so somebody else closes it.`
    : !decidesKind(p, CLOSE_KIND, CLOSE_APPROVERS, c.tier) ? `Only ${CLOSER_WHO[c.tier]} closes an incident${c.tier === "regulated" ? " on the Regulated plan" : ""}.` : frozenBlock(x) ?? (f ? closingGaps(x, f)[0]?.text ?? outcomeKindBlock(c.outcomeKind, f) : null));
/** Who can approve closing it now: active members who pass closeDecideBlock. A request nobody could approve is refused (noCloser). */
export const closersOf = (members: readonly DutyMember[], x: Incident, c: CloseAsk): { id: string; name: string }[] => members.filter((m) => m.active && !closeDecideBlock(m, x, null, c)).map((m) => ({ id: m.id, name: m.name }));
export const noCloser = (tier: Tier): string => `Nobody else could approve this: it needs ${CLOSER_WHO[tier]} who can see the incident, did not ask for it and never led it. Name one on the incident, ${tier === "regulated" ? "or give a colleague the Compliance Lead duty in Team & Rules › Duties and name them" : "or invite one in Team & Rules"}.`;

/** The same when this person would ask: somebody who may approve it can have the lead ask instead. */
export const noCloserFor = (members: readonly DutyMember[], x: Incident, c: CloseAsk): string => (x.leadId && x.leadId !== c.requesterId && members.some((m) => m.active && m.id === x.leadId) && closersOf(members, x, { ...c, requesterId: x.leadId }).some((m) => m.id === c.requesterId)
  ? `${noCloser(c.tier)} Or let the lead${x.lead ? `, ${x.lead},` : ""} ask to close it: you can approve that.` : noCloser(c.tier));

/* ---------- the review ---------- */
export const REVIEW_FIELDS = ["impact", "rootCause", "lessons", "noActionsWhy"] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];
export const REVIEW_LABEL: Record<ReviewField, string> = { impact: "Impact", rootCause: "Root cause", lessons: "What you learned", noActionsWhy: "Why no action is needed" };
/** The review and its actions: handlers, while the incident is in review. */
export const reviewBlock = (p: Person, x: Incident, c: Ctx = {}): string | null => handleBlock(p, x, c) ?? (x.status === "In review" ? null : "Start the review first.");
/** Only the fields that are sent change; an empty one is cleared. */
export function reviewInputBlock(f: Record<string, unknown>): string | null {
  const keys = Object.keys(f); if (!keys.length) return "Nothing to change.";
  for (const k of keys) { const key = REVIEW_FIELDS.find((y) => y === k); if (!key) return "Unknown review field."; if (typeof f[k] !== "string") return `${REVIEW_LABEL[key]}: enter text.`; const bad = f[k].trim() ? textBlock(REVIEW_LABEL[key], f[k], LIMITS.review) : null; if (bad) return bad; }
  return null;
}
export interface ActionInput { title: string; severity: Severity; ownerId: string; /** a day, YYYY-MM-DD */ dueDate: string }
export const ACTION_TITLE = { min: 3, max: RECORD_TITLE_MAX } as const;
/** Whether that member can own an issue is the issues module's own rule. */
export const actionInputBlock = (f: Partial<Record<keyof ActionInput, unknown>>): string | null => textBlock("The action", f.title, ACTION_TITLE) ?? ((SEVERITIES as readonly unknown[]).includes(f.severity) ? null : "Choose a severity.")
  ?? (typeof f.ownerId === "string" && f.ownerId ? null : "Choose who does it.") ?? (typeof f.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(f.dueDate) && Number.isFinite(Date.parse(`${f.dueDate}T00:00:00Z`)) ? null : "Choose a due date.");

/* ---------- what to do next ---------- */
export interface NextStep { /** what */ text: string; /** who */ who: string; /** the state it leads to, when that is the step */ to?: IncidentStatus; /** what is missing for it */ missing: string[]; /** other things that wait, most urgent first */ also: string[] }
const MANAGERS = "A Company Admin or a Process Owner";
/** The step that moves the incident on, who takes it, and what stands in its way. `closing`: a request to close waits. `deciders`: who decides a breach, in
 *  words (incidentDecision.ts decidersText). `closers`: closersOf, when the caller knows the members. Null once it ended. */
export function nextStep(x: Incident, f: Facts, now: number, c: Ctx & { tier: Tier; deciders?: string; pendingDecision?: boolean; closers?: readonly { name: string }[]; /** noCloserFor, when there are none */ noCloser?: string }): NextStep | null {
  if (isFinal(x.status)) return null;
  const lead = x.lead ? `The lead (${x.lead}), a Company Admin or a Process Owner` : MANAGERS; const also: string[] = [];
  const open = f.notices.filter(isOpenNotice).filter((n) => n.dueAt !== null).sort((a, b) => a.dueAt! - b.dueAt!);
  const late = open.filter((n) => n.dueAt! <= now).length; if (late) also.push(`${late} ${late === 1 ? "notice is" : "notices are"} overdue.`);
  const soon = open.filter((n) => n.dueAt! > now && n.dueAt! <= now + DAY).length; if (soon) also.push(`${soon} ${soon === 1 ? "notice is" : "notices are"} due in the next 24 hours.`);
  if (x.status === "Reported" && open.length && !late && !soon) also.push(`The first deadline is ${momentText(open[0].dueAt!)}.`);
  if (c.pendingDecision) also.push("The breach decision waits for a second Company Admin to confirm it.");
  else if (decisionMissing(x, f.decisions)) also.push(`A breach decision is needed.${c.deciders ? ` ${c.deciders}` : ""}`);
  const step = (text: string, by: string, to?: IncidentStatus, missing: string[] = []): NextStep => ({ text, who: by, ...(to ? { to } : {}), missing, also });
  if (c.closing) return step("Approve or reject the request to close this incident.", `${CLOSER_WHO[c.tier].replace(/^a/, "A")} who can see it, did not ask for it and never led it${c.closers?.length ? `: ${c.closers.map((m) => m.name).join(" or ")}` : ""}`);
  if (x.status === "Reported") return step("Read the report and start the triage.", MANAGERS, "Triage");
  if (x.status === "Triage") return step("Set the severity, the type and the lead, then start the investigation.", lead, "Investigating", triageGaps(x).map((g) => `Set ${g}.`));
  if (x.status !== "In review") { const m = movesFrom(x.status)[0]; return step({ Contained: "Stop it from getting worse, then record how it was contained.", Recovered: "Put things right, then record how.", "In review": "Start the review: impact, root cause, lessons and actions." }[m.to as string] ?? m.label, lead, m.to); }
  const gaps = closingGaps(x, { ...f, pending: f.pending || c.pendingDecision }).map((g) => g.text);
  return gaps.length ? step("Finish the review.", lead, undefined, gaps) : step("Ask a second person to close this incident.", lead, "Closed", c.closers && !c.closers.length ? [c.noCloser ?? noCloser(c.tier)] : []);
}
/** The steps of the page's progress bar, and where the incident is. */
export const stepIndex = (x: Pick<Incident, "status">): number => ["Reported", "Triage", "Investigating", "Contained", "Recovered", "In review", "Closed"].indexOf(x.status);
/** Whether a state is reached by a plain move (the others go through closing, merging or "not an incident"). */
export const plainMove = (x: Pick<Incident, "status">, to: string): boolean => !!moveOf(x.status, to);

/* ---------- lists ---------- */
/** What every write of an incident, its notices or its decisions stores again on the incident, so lists, tiles, filters and sweeps read one row. */
export const listFacts = (x: Incident, f: Facts): Pick<Incident, "nextDueAt" | "needsDecision"> => (isFinal(x.status) ? { nextDueAt: null, needsDecision: false } : { nextDueAt: nearestDue(f.notices), needsDecision: decisionMissing(x, f.decisions) });
export const INCIDENT_TABS = ["Open", "Needs action", "Closed"] as const; // and All, which is no filter
export type IncidentTab = (typeof INCIDENT_TABS)[number];
type Listed = Pick<Incident, "status" | "leadId" | "nextDueAt" | "needsDecision">;
/** Needs action: it waits for triage, has no lead, misses a breach decision, or a deadline passed or comes in the next 24 hours. */
export const needsAction = (x: Listed, now: number): boolean => !isFinal(x.status) && (x.status === "Reported" || !x.leadId || x.needsDecision || (x.nextDueAt !== null && x.nextDueAt <= now + DAY));
export const inTab = (x: Listed, tab: string, now: number): boolean => (tab === "Open" ? !isFinal(x.status) : tab === "Needs action" ? needsAction(x, now) : tab === "Closed" ? isFinal(x.status) : tab === "All");
const OPEN: IncidentWhere = { status: { notIn: [...INCIDENT_FINAL] } };
/** The same tabs as filters over stored rows. */
export const tabWhere = (tab: string, now: number): IncidentWhere => (tab === "Closed" ? { status: { in: [...INCIDENT_FINAL] } } : tab === "Needs action"
  ? { $and: [OPEN, { $or: [{ status: "Reported" }, { leadId: null }, { needsDecision: true }, { nextDueAt: { lte: now + DAY } }] }] } : tab === "Open" ? OPEN : {});
/** The tiles above the list, as filters: open, waiting for triage, waiting for a breach decision, overdue, and due in the next 24 hours. */
export const kpiWheres = (now: number): Record<IncidentKpi, IncidentWhere> => ({ open: OPEN, triage: { status: "Reported" }, decision: { $and: [OPEN, { needsDecision: true }] },
  overdue: { $and: [OPEN, { nextDueAt: { lte: now } }] }, soon: { $and: [OPEN, { nextDueAt: { gte: now + 1, lte: now + DAY } }] } });
export type IncidentKpi = "open" | "triage" | "decision" | "overdue" | "soon";
export const KPI_LABEL: Record<IncidentKpi, string> = { open: "Open", triage: "Waiting for triage", decision: "Waiting for a breach decision", overdue: "Overdue deadlines", soon: "Due in the next 24 hours" };
export const incidentKpis = (rows: readonly Listed[], now: number): Record<IncidentKpi, number> => {
  const open = rows.filter((x) => !isFinal(x.status)); const due = (f: (t: number) => boolean) => open.filter((x) => x.nextDueAt !== null && f(x.nextDueAt)).length;
  return { open: open.length, triage: open.filter((x) => x.status === "Reported").length, decision: open.filter((x) => x.needsDecision).length, overdue: due((t) => t <= now), soon: due((t) => t > now && t <= now + DAY) };
};
/** A row of the list and of its export: no free text but the title, and no id of a person but the lead's. */
export interface IncidentRow { id: string; title: string; severity: string | null; type: string | null; status: IncidentStatus; leadId: string | null; lead: string | null; restricted: boolean; personalData: string; reportedAt: number; awareAt: number; nextDueAt: number | null; needsDecision: boolean;
  closedAt: number | null; outcomeKind: string | null; legacy?: true }
export function incidentRow(d: Record<string, unknown>): IncidentRow {
  const x = asIncident(d);
  return { id: x.id, title: x.title, severity: x.severity, type: x.type, status: x.status, leadId: x.leadId, lead: x.lead, restricted: x.restricted, personalData: x.personalData, reportedAt: x.reportedAt, awareAt: x.awareAt, nextDueAt: x.nextDueAt, needsDecision: x.needsDecision,
    closedAt: x.closedAt, outcomeKind: x.outcomeKind, ...(x.legacy ? { legacy: true as const } : {}) };
}
export const INCIDENT_SEARCH = (x: Pick<IncidentRow, "id" | "title" | "lead">): string => `${x.id} ${x.title} ${x.lead ?? ""}`;
/** What a notice is called where its name may not be shown. */
export const recipientText = (n: Pick<IncidentNotice, "recipient">): string => RECIPIENT_LABEL[n.recipient].toLowerCase();

/* ---------- the reporter's own view ---------- */
/** A person's own report: the title as they wrote it (never a later one), when, and where it stands in plain words. Nothing of who handles it, what was found or which other
 *  incident it was joined with. `opens`: they may also open the record, because they are named on it. */
export type ReportState = "waiting" | "handled" | "closed" | "merged" | "notIncident";
export interface OwnIncidentReport { id: string; title: string; reportedAt: number; state: ReportState; opens?: boolean }
export const REPORT_STATE: Record<ReportState, { label: string; cls: string; icon: string }> = {
  waiting: { label: "Waiting to be looked at", cls: "warn", icon: "clock" }, handled: { label: "Being handled", cls: "info", icon: "clock" }, closed: { label: "Resolved", cls: "ok", icon: "check" },
  merged: { label: "Handled with another report", cls: "neutral", icon: "copy" }, notIncident: { label: "Not an incident", cls: "neutral", icon: "dot" },
};
export const reportState = (x: Pick<Incident, "status" | "outcomeKind">): ReportState => (x.status === "Reported" ? "waiting" : x.status === "Merged" ? "merged" : x.status === "Not an incident" || (x.status === "Closed" && x.outcomeKind === "Not an incident") ? "notIncident" : x.status === "Closed" ? "closed" : "handled");
export const ownReport = (x: Incident, p: Person): OwnIncidentReport => ({ id: x.id, title: x.reportTitle, reportedAt: x.reportedAt, state: reportState(x), ...(seesIncident(p, x) ? { opens: true } : {}) });
/** How many finished reports the person still sees. */
export const REPORTS_SHOWN = 5;
/** The person's own reports, newest first: the open ones, then the newest finished ones. Nothing for somebody who is not the company's own. */
export function ownReports(mine: readonly Incident[], p: Person): OwnIncidentReport[] {
  if (!isInternal(p.role) || !p.id) return [];
  const all = mine.filter((x) => x.reporterId === p.id).sort((a, b) => b.reportedAt - a.reportedAt); const done = (x: Incident) => isFinal(x.status);
  return [...all.filter((x) => !done(x)), ...all.filter(done).slice(0, REPORTS_SHOWN)].map((x) => ownReport(x, p));
}
