/* Incidents: every notice, email, timeline and audit text (docs/security/SOD_MATRIX.md sections 10 and 41). Two rules:
   - the company's audit log and the titles of approval requests are read by more people than the incident and are kept for good: they hold the id and
     codes only, never a title, a reason, free text or the name of a person;
   - a notice or an email names the incident by its id, and by its title only when it is not restricted. A deadline reminder holds the id, the kind of
     recipient and the deadline, nothing else. The timeline is read only by people who see the incident, so it may say more. Pure. */
import { PERSONAL_DATA_LABEL, type BreachOutcome, type Incident, type IncidentLink, type IncidentNotice, type IncidentStatus, type PersonalData, type Severity, LINK_LABEL } from "./incidents";
import { momentText, RECIPIENT_LABEL, type Stage } from "./incidentRules";
import { AS_LABEL, outcomeText } from "./incidentDecision";
import type { DecidedAs } from "./incidents";
import type { OwnIncidentReport } from "./incidentSteps";

const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
type Ref = Pick<Incident, "id" | "title" | "restricted">;
/** An incident in a notice: its id, and its title unless it is restricted. */
export const incidentRef = (x: Ref): string => (x.restricted ? x.id : `${x.id} (${clip(x.title, 60)})`);

/* ---------- the timeline and the audit log ---------- */
export interface Told { /** the timeline entry's code, and the end of the audit action ("incident.status.changed") */ code: string; /** the timeline */ text: string; /** the audit log: ids and codes only */ audit: string }
/** The label of each code on the timeline. */
export const EVENT_LABEL: Readonly<Record<string, string>> = {
  reported: "Reported", "status.changed": "State changed", note: "Note", "details.changed": "Details changed", "lead.changed": "Lead", "people.changed": "People named", "access.changed": "Who sees it", "aware.changed": "Time you became aware",
  "personal-data.changed": "Personal data", "severity.changed": "Severity", "type.changed": "Type", "link.added": "Link added", "link.removed": "Link removed", "assessment.changed": "Breach assessment", "assessment.opened": "Breach assessment",
  "decision.proposed": "Breach decision", "decision.recorded": "Breach decision", "decision.rejected": "Breach decision", "decision.asked": "New decision asked for", "notice.added": "Notice added", "notice.changed": "Notice changed", "notice.sent": "Notice sent", "notice.waived": "Notice not needed",
  "notice.reminder": "Deadline reminder", "review.changed": "Review", "action.created": "Action created", "close.asked": "Closing", "close.ended": "Closing", closed: "Closed", merged: "Merged", "merged.in": "Merged", dismissed: "Not an incident", "triage.waiting": "Waiting for triage", "follow-up": "Follow-up",
};
export const eventLabel = (code: string): string => (Object.hasOwn(EVENT_LABEL, code) ? EVENT_LABEL[code] : "Change");
/** The audit action of a timeline code. */
export const auditAction = (code: string): string => `incident.${code}`;
const told = (code: string, text: string, audit: string): Told => ({ code, text, audit });
const why = (reason?: string) => (reason?.trim() ? ` Reason: ${reason.trim()}` : "");
/** What is written for each change: one timeline entry and one audit entry. */
export const TELL = {
  reported: (id: string, restricted: boolean, followUpOf?: string | null) => told("reported", `Reported${restricted ? " as restricted" : ""}${followUpOf ? `, as a follow-up of ${followUpOf}` : ""}.`, `${id}: reported${restricted ? ", restricted" : ""}${followUpOf ? `, follow-up of ${followUpOf}` : ""}`),
  moved: (id: string, from: IncidentStatus, to: IncidentStatus, note?: string) => told("status.changed", `${from} to ${to}.${note?.trim() ? ` ${note.trim()}` : ""}`, `${id}: ${from} to ${to}`),
  note: (id: string, text: string) => told("note", text.trim(), `${id}: note added`),
  details: (id: string, fields: readonly string[]) => told("details.changed", `Changed: ${fields.join(", ")}.`, `${id}: ${fields.join(", ")} changed`),
  lead: (id: string, name: string) => told("lead.changed", `${name} leads this incident.`, `${id}: lead changed`),
  leadLeft: (id: string, name: string) => told("lead.changed", `${name} left the company. Nobody leads this incident now.`, `${id}: lead removed`),
  named: (id: string, names: readonly string[], byRule = false) => told("people.changed", `${names.join(", ")} ${names.length === 1 ? "was" : "were"} named on this incident${byRule ? ", to decide whether it is a personal data breach" : ""}.`, `${id}: ${names.length} ${names.length === 1 ? "person" : "people"} named${byRule ? " for the breach decision" : ""}`),
  unnamed: (id: string, name: string) => told("people.changed", `${name} is no longer named on this incident.`, `${id}: 1 person removed`),
  restricted: (id: string, on: boolean, reason?: string) => told("access.changed", on ? "Made restricted." : `No longer restricted.${why(reason)}`, `${id}: ${on ? "made restricted" : "restriction lifted"}`),
  aware: (id: string, from: number, to: number, reason: string, moved: number) => told("aware.changed", `Became aware: ${momentText(to)} instead of ${momentText(from)}.${moved ? ` ${moved} ${moved === 1 ? "deadline" : "deadlines"} moved.` : ""}${why(reason)}`, `${id}: time of awareness ${momentText(from)} to ${momentText(to)}`),
  personalData: (id: string, from: PersonalData, to: PersonalData, reason?: string) => told("personal-data.changed", `Personal data involved: ${PERSONAL_DATA_LABEL[to]} (before: ${PERSONAL_DATA_LABEL[from]}).${why(reason)}`, `${id}: personal data ${from} to ${to}`),
  severity: (id: string, from: Severity | null, to: Severity) => told("severity.changed", `Severity ${to}${from ? ` (before: ${from})` : ""}.`, `${id}: severity ${from ?? "not set"} to ${to}`),
  type: (id: string, to: string) => told("type.changed", `Type: ${to}.`, `${id}: type set to ${to}`),
  linked: (id: string, l: Pick<IncidentLink, "kind" | "id">, on: boolean) => told(on ? "link.added" : "link.removed", `${LINK_LABEL[l.kind]} ${l.id} ${on ? "linked" : "unlinked"}.`, `${id}: ${LINK_LABEL[l.kind].toLowerCase()} ${l.id} ${on ? "linked" : "unlinked"}`),
  assessmentOpened: (id: string) => told("assessment.opened", "The breach assessment is open: personal data was or may have been involved.", `${id}: breach assessment opened`),
  assessment: (id: string, fields: readonly string[]) => told("assessment.changed", `Changed: ${fields.join(", ")}.`, `${id}: breach assessment changed`),
  decisionProposed: (id: string, o: BreachOutcome) => told("decision.proposed", `Decided, and waiting for a second Company Admin to confirm: ${outcomeText(o)}`, `${id}: breach decision waits for confirmation`),
  decided: (id: string, decisionId: string, o: BreachOutcome, as: DecidedAs, fallback?: string | null, supersedes?: string | null) => told("decision.recorded", `${outcomeText(o)} Decided by a ${AS_LABEL[as]}.${fallback ? ` ${fallback}` : ""}${supersedes ? ` It replaces ${supersedes}.` : ""}`,
    `${id}: ${decisionId}, ${o.breach ? "personal data breach" : "not a personal data breach"}, decided by a ${AS_LABEL[as]}${fallback ? " as the fallback" : ""}${supersedes ? `, replaces ${supersedes}` : ""}`),
  decisionRejected: (id: string, how: "rejected" | "withdrawn" | "expired", reason?: string) => told("decision.rejected", `The breach decision was not confirmed (${how}).${why(reason)}`, `${id}: breach decision ${how}`),
  decisionAsked: (id: string, reason: string) => told("decision.asked", `A new breach decision was asked for.${why(reason)}`, `${id}: new breach decision asked for`),
  noticeAdded: (id: string, n: Pick<IncidentNotice, "id" | "name" | "recipient" | "dueAt" | "ruleId">) => told("notice.added", `${n.name} (${RECIPIENT_LABEL[n.recipient].toLowerCase()})${n.dueAt === null ? "" : `, due ${momentText(n.dueAt)}`}${n.ruleId ? `, from rule ${n.ruleId}` : ""}.`, `${id}: notice ${n.id} added (${n.recipient}${n.ruleId ? `, ${n.ruleId}` : ""})${n.dueAt === null ? "" : `, due ${momentText(n.dueAt)}`}`),
  noticeChanged: (id: string, n: Pick<IncidentNotice, "id" | "name" | "status">) => told("notice.changed", `${n.name}: ${n.status.toLowerCase()}.`, `${id}: notice ${n.id} ${n.status.toLowerCase()}`),
  noticeSent: (id: string, n: Pick<IncidentNotice, "id" | "name">, sentAt: number, late: boolean, followUp: boolean) => told("notice.sent", `${n.name}: ${followUp ? "a follow-up was " : ""}recorded as sent on ${momentText(sentAt)}${late ? ", late" : ""}.`, `${id}: notice ${n.id} ${followUp ? "follow-up " : ""}recorded as sent ${momentText(sentAt)}${late ? ", late" : ""}`),
  noticeWaived: (id: string, n: Pick<IncidentNotice, "id" | "name">, reason: string) => told("notice.waived", `${n.name}: not needed.${why(reason)}`, `${id}: notice ${n.id} not needed`),
  reminded: (id: string, n: Pick<IncidentNotice, "id" | "name" | "recipient">, stage: Stage) => told("notice.reminder", `${n.name}: ${STAGE_TEXT[stage]}.`, `${id}: notice ${n.id} (${n.recipient}), ${STAGE_TEXT[stage]}`),
  triageWaiting: (id: string) => told("triage.waiting", "The report still waits for triage.", `${id}: waits for triage`),
  review: (id: string, fields: readonly string[]) => told("review.changed", `Changed: ${fields.join(", ")}.`, `${id}: review changed`),
  action: (id: string, issueId: string) => told("action.created", `Action created as issue ${issueId}.`, `${id}: action ${issueId} created`),
  closeAsked: (id: string, kind: string) => told("close.asked", `A second person was asked to close this incident (${kind}).`, `${id}: closure asked for, ${kind}`),
  closeEnded: (id: string, how: "rejected" | "withdrawn" | "expired", reason?: string) => told("close.ended", `The request to close was ${how === "expired" ? "not decided in time" : how}.${why(reason)}`, `${id}: closure request ${how}`),
  closed: (id: string, kind: string) => told("closed", `Closed: ${kind}.`, `${id}: closed, ${kind}`),
  merged: (id: string, into: string, reason: string) => told("merged", `Merged into ${into}.${why(reason)}`, `${id}: merged into ${into}`),
  /** A restricted one is not named: people who see this incident may not know of it. The same for a follow-up, which can become restricted later: its link shows it to whoever sees it. */
  mergedIn: (id: string, from: Pick<Incident, "id" | "restricted">) => { const what = from.restricted ? "Another incident" : from.id; return told("merged.in", `${what} was merged into this incident.`, `${id}: ${what.replace(/^A/, "a")} merged into it`); },
  dismissed: (id: string, reason: string) => told("dismissed", `Recorded as not an incident.${why(reason)}`, `${id}: not an incident`),
  followedUp: (id: string) => told("follow-up", "A follow-up was reported.", `${id}: follow-up reported`),
} as const;
const STAGE_TEXT: Record<Stage, string> = { half: "half of the time is gone", threeQuarters: "three quarters of the time are gone", overdue: "overdue", daily: "still overdue" };

/* ---------- notices in the app ---------- */
export const SAY = {
  /** `due`: the first deadline that runs, when the report said that personal data was involved */
  reported: (x: Ref, due: number | null = null) => `A new incident was reported: ${incidentRef(x)}. Start the triage.${firstDue(due)}`,
  triageWaiting: (x: Ref, due: number | null = null) => `The report ${incidentRef(x)} still waits for triage.${firstDue(due)}`,
  lead: (x: Ref) => `You lead the incident ${incidentRef(x)}.`,
  named: (x: Ref) => `You were named on the incident ${incidentRef(x)}.`,
  decide: (x: Ref) => `Decide whether the incident ${incidentRef(x)} is a personal data breach.`,
  decideAgain: (x: Ref) => `A new breach decision was asked for on the incident ${incidentRef(x)}.`,
  confirm: (x: Pick<Incident, "id">) => `A breach decision on ${x.id} waits for a second Company Admin to confirm it.`,
  decided: (x: Ref) => `There is a breach decision on the incident ${incidentRef(x)}. Check which notices are due.`,
  /** The id, the kind of recipient, the deadline, which step is missing, and how many more notices of a report press, only. */
  deadline: (x: Pick<Incident, "id"> & { status?: IncidentStatus }, n: Pick<IncidentNotice, "recipient" | "dueAt" | "status">, stage: Stage, more = 0) => `${x.id}: ${DEADLINE[stage]} for the notice to ${RECIPIENT_WORDS[n.recipient]}. ${stage === "overdue" || stage === "daily" ? "It was due" : "It is due"} ${n.dueAt === null ? "now" : momentText(n.dueAt)}.${more ? ` ${more} more of its notices ${more === 1 ? "is" : "are"} due soon or overdue.` : ""}${x.status === "Reported" ? " Nobody has started the triage yet." : n.status === "Waiting for decision" ? " The breach decision is still missing." : ""}`,
  closeAsked: (x: Pick<Incident, "id">) => `A request to close ${x.id} waits for a decision you may make.`,
  closed: (x: Ref) => `The incident ${incidentRef(x)} was closed.`,
  ruleAsked: (ruleId: string) => `Notification rule ${ruleId} waits for a decision you may make.`,
} as const;
const firstDue = (due: number | null): string => (due === null ? "" : ` First deadline: ${momentText(due)}.`);
const RECIPIENT_WORDS: Record<IncidentNotice["recipient"], string> = { authority: "the authority", people: "the affected people", customers: "customers", other: "somebody else" };
const DEADLINE: Record<Stage, string> = { half: "half of the time is gone", threeQuarters: "three quarters of the time are gone", overdue: "the deadline has passed", daily: "the deadline has passed" };
/** What the person who reported it is told when it ended: neutral, nothing about what was found or who handled it. */
export const reporterText = (x: Pick<OwnIncidentReport, "id" | "state">): string => ({ closed: `Your report ${x.id} was looked into and is now closed. Thank you for reporting it.`, notIncident: `Your report ${x.id} was looked at. It was not an incident. Thank you for reporting it.`,
  merged: `Your report ${x.id} is handled together with another report. Thank you for reporting it.`, waiting: `Your report ${x.id} was received.`, handled: `Your report ${x.id} is being handled.` })[x.state];
/** What the reporter reads right after sending the form. */
export const REPORT_THANKS = (id: string) => `Thank you. Your report is ${id}. You can see where it stands in My Work.`;

/* ---------- emails ---------- */
/** `several`: what one person is told of at once, as one email. */
export type IncidentMail = OneMail | { what: "several"; mails: OneMail[] };
export type OneMail = { what: "reported" | "triage" | "decide"; id: string; /** null when it is restricted */ title: string | null; /** the first deadline of a report that says that personal data was involved */ dueAt?: number } | { what: "deadline"; id: string; /** the notice, by its id: not in the text */ notice: string; recipient: IncidentNotice["recipient"]; dueAt: number; stage: Stage; waiting: boolean; /** nobody started its triage */ untriaged?: true; /** how many more of its notices press */ more?: number };
/** The facts an email may hold: never the title of a restricted incident. */
export const mailOf = (what: "reported" | "triage" | "decide", x: Ref, due: number | null = null): OneMail => ({ what, id: x.id, title: x.restricted ? null : clip(x.title, 80), ...(due === null ? {} : { dueAt: due }) });
export const deadlineMail = (x: Pick<Incident, "id" | "status">, n: Pick<IncidentNotice, "id" | "recipient" | "dueAt" | "status">, stage: Stage, more = 0): OneMail => ({ what: "deadline", id: x.id, notice: n.id, recipient: n.recipient, dueAt: n.dueAt ?? 0, stage, waiting: n.status === "Waiting for decision", ...(x.status === "Reported" ? { untriaged: true as const } : {}), ...(more ? { more } : {}) });
const late = (m: OneMail): boolean => m.what === "deadline" && (m.stage === "overdue" || m.stage === "daily");
const deadlineLine = (m: Extract<OneMail, { what: "deadline" }>): string => SAY.deadline({ id: m.id, ...(m.untriaged ? { status: "Reported" as const } : {}) }, { recipient: m.recipient, dueAt: m.dueAt, status: m.waiting ? "Waiting for decision" : "Due" }, m.stage, m.more);
const SEND_IT = "Selvara does not send the notice. Send it yourself, then record it on the incident's page.";
/** Nobody has started the triage of what this is about. */
const untriaged = (m: OneMail): boolean => (m.what === "deadline" ? !!m.untriaged : m.what !== "decide");
/** How many things one email lists: the incidents somebody works on first, then the reports nobody triaged, so many reports never push one of those out; in
 *  each part what is overdue comes first. */
const LISTED = 40;
const place = (m: OneMail): number => (untriaged(m) ? 2 : 0) + (late(m) ? 0 : 1);
const ONE_LINE: Record<Exclude<OneMail["what"], "deadline">, string> = { reported: "a new incident was reported", triage: "the report still waits for triage", decide: "decide whether it is a personal data breach" };
/** An email's subject, lines and button. The link is added by the mailer. */
export function incidentMailText(m: IncidentMail): { subject: string; lines: string[]; button: string } {
  if (m.what === "several") { const xs = [...m.mails].sort((a, b) => place(a) - place(b)), n = xs.filter(late).length, more = xs.length - LISTED;
    return { subject: `Incidents: ${xs.length} reminders${n ? `, ${n} overdue` : ""}`, lines: [...xs.slice(0, LISTED).map((k) => (k.what === "deadline" ? deadlineLine(k) : `${k.id}${k.title ? ` (${k.title})` : ""}: ${ONE_LINE[k.what]}.`)), ...(more > 0 ? [`And ${more} more.`] : []), ...(xs.some((k) => k.what === "deadline") ? [SEND_IT] : [])], button: "Open My Work" }; }
  if (m.what === "deadline") return { subject: `${m.id}: ${late(m) ? "a notice is overdue" : "a notice is due soon"}`, lines: [deadlineLine(m), SEND_IT], button: "Open the incident" };
  const title = m.title ? [`Title: ${m.title}`] : ["It is restricted, so this email does not say what it is about."];
  if (m.what === "decide") return { subject: `${m.id}: decide whether it is a personal data breach`, lines: [`The incident ${m.id} waits for your decision: is it a personal data breach, and who has to be told?`, ...title, "Deadlines may already be running."], button: "Open the incident" };
  return { subject: m.what === "triage" ? `${m.id}: the report still waits for triage` : `${m.id}: a new incident was reported`, lines: [m.what === "triage" ? `Nobody has started the triage of ${m.id} yet.` : `Somebody reported an incident: ${m.id}.`, ...title, ...(m.dueAt === undefined ? [] : [firstDue(m.dueAt).trim()])], button: "Open the incident" };
}
