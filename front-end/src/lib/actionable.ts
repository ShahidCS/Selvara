/* WS9 (owner decision D12): one definition of what is waiting for a person, shared by the server (server/ws/insight.ts, GET ws/data/actionable,
   which decides) and the screens. My Work's header, its summary cards and its My tasks list, the header's approvals pill, the sidebar and the
   phone tab bar badge all read the same object, so they can never disagree.
   - Open tasks: issues assigned to the person; their open risk treatment actions; the reviews and approvals they can decide now (also by
     delegation): four-eyes requests, risk reviews, policy versions to approve or publish, each access request on its own; evidence requests
     assigned to them (WS4); evidence reviews assigned to them (WS3); for a company admin, each flagged export someone else asked for (phase 3c-1c). Risk follow-ups the person owns (changes requested, an acceptance that
     ran out, a review that is due) are tasks too; in the demonstration, a policy review the person was invited to is one ("policy-review"). An AI system the person
     owns with open signals is one when their role cannot open AI governance ("ai-signal", GAP-045); there and for issues and treatment
     actions in a module the role cannot open, the task carries `own` and `owned` holds what the owner path from My Work needs (production
     and, since the owner decision of 2026-12-06, the demonstration).
     For a company admin, a policy whose emergency change is in force although it was rejected or not approved in time is one
     ("policy-unapproved"), until one of them decided what happens to it: again when the normal approval they started went back to draft or
     no longer has that text. The policy's owner has the draft of that approval until they submit it ("policy-submit").
     What else was given to the person or waits for their decision (lib/workItems.ts): AI governance steps, questionnaires,
     commitments and library answers to check, their policy that was sent back and their evidence that was rejected.
     BP-025: a vendor whose reassessment is overdue is one for the company admins and for whoever requested it, when their role opens Vendors ("vendor-review").
     A request for a new vendor is one for each admin and owner who may decide it ("vendor-request", lib/vendorRequests.ts); the person who
     asked sees their own requests and their state below the list (`vendorRequests`, not counted).
     For a company admin, each request to join the company is one ("join-request"), until one of them decided it.
     A Pass that waits for sign-off is a decision for everyone who may sign it off ("test-signoff"; production only: the demonstration has no
     sign-off). An open item of an audit's request list is a task for the person it is asked from, until it is received ("audit-item").
     Incidents (lib/incidents.ts seesIncident decides who sees one): a report that waits for triage ("incident-triage"), the next step of one the
     person leads ("incident"), a breach decision they may make ("incident-decision", a decision), and a notice that is due ("incident-notice").
     Whoever reported one sees its state below the list (`incidentReports`, not counted).
   - Policies to acknowledge: a separate count.
   - Badge: open tasks + policies to acknowledge.
   My tasks lists every open task, sorted by due date, overdue first (then those with no date). */

import type { ClosureRejection } from "./rulesWs";
import type { OwnAccessRequest } from "./accessRequests";
import type { OwnVendorRequest } from "./vendorRequests";
import type { OwnIncidentReport } from "./incidentSteps";

export type ActionKind = "issue" | "action" | "risk-review" | "risk-followup" | "risk-due" | "approval" | "access-request" | "policy-approve" | "policy-publish" | "policy-unapproved" | "policy-submit" | "policy-review" | "evidence-request" | "evidence-review" | "ai-signal" | "vendor-review"
  | "vendor-request" | "ai-review" | "questionnaire" | "commitment" | "answer" | "evidence-update" | "join-request" | "test-signoff" | "audit-item"
  | "incident" | "incident-triage" | "incident-decision" | "incident-notice";
export interface ActionItem {
  id: string; kind: ActionKind; title: string; detail: string;
  /** the page that opens it (null: the person's role does not open that module) */ path: string | null;
  /** YYYY-MM-DD, or null when it has no date */ due: string | null;
  /** a review or approval the person decides (counted in "Decisions waiting" and the header pill) */ decision: boolean;
  sev?: "High" | "Medium" | "Low";
  /** GAP-028/GAP-045: the person owns it but their role cannot open its module, so they update it from My Work ("issue:R-12",
   *  "action:RK-1:0", "review:RK-1", "ai:AI-03"), or decide it there by duty ("request:<id>", BP-003) */ own?: string;
}
/** A progress note as My Work shows it (GAP-028). */
export interface OwnedNote { at: number; by: string; text: string }
/** What the owner path needs, for the items the person owns in a module their role cannot open (GAP-028/GAP-045). */
export interface OwnedIssue { id: string; title: string; sev: string; status: string; dueDate: string; notes: OwnedNote[]; closure: { by: string; at: string; note: string; mine: boolean } | null; rejected?: ClosureRejection }
export interface OwnedAction { riskId: string; n: number; text: string; due: string; notes: OwnedNote[] }
/** `at`: an instant (production) or the demonstration's relative text ("2d ago"). */
export interface OwnedAiSignal { id: string; at: number | string; sev: string; source: string; text: string; rec: string }
/** An AI system's description, field by field: what its owner changes from My Work. */
export interface AiDescription { name?: string; purpose?: string; basis?: string }
export const AI_DESCRIPTION = ["name", "purpose", "basis"] as const;
/** Whether a field being changed no longer says what the person started from (`was`): it was changed meanwhile, so the change is refused. */
export const aiDescribeStale = (now: AiDescription, f: Record<string, unknown>): boolean => {
  const was = f.was && typeof f.was === "object" ? (f.was as Record<string, unknown>) : {};
  return AI_DESCRIPTION.some((k) => f[k] !== undefined && was[k] !== undefined && was[k] !== (now[k] ?? ""));
};
export interface OwnedAi { id: string; name: string; purpose: string; basis: string; status: string; signals: OwnedAiSignal[] }
/** BP-003: a request the person decides by their Compliance Lead duty although their role does not open its module: what it changes (`was`:
 *  the value now), `ref`, the entry on the record it concerns (an exception's id), and `seen`, the version of the record the facts were read
 *  from, when the decision is refused if the record changed since (evidence deletion).
 *  `approveBlock`: why it can only be rejected now (a risk acceptance whose review is not Approved). Production only: the demonstration has no duties. */
export interface RequestFact { label: string; value: string; was?: string }
export interface OwnedRequest { id: string; kind: string; title: string; subject: string; ref?: string; seen?: number; approveBlock?: string; requestedBy: string; expiresAt: number; facts: RequestFact[] }
/** A risk the person owns whose review is due, to record that nothing changed. */
export interface OwnedReview { id: string; title: string; band: string; reviewed: string }
export interface Owned { issues: OwnedIssue[]; actions: OwnedAction[]; ai: OwnedAi[]; reviews?: OwnedReview[]; requests?: OwnedRequest[] }
export interface AckItem { id: string; policyId: string; title: string; ver: string }
export interface ActionCounts { open: number; policies: number; badge: number; overdue: number; dueWeek: number; decisions: number }
export interface Actionable { tasks: ActionItem[]; acks: AckItem[]; counts: ActionCounts; /** the person's day the counts were made for */ today: string; /** GAP-028/GAP-045 */ owned?: Owned; /** the person's own requests for a new vendor */ vendorRequests?: OwnVendorRequest[]; /** and for access */ accessRequests?: OwnAccessRequest[]; /** and the incidents they reported */ incidentReports?: OwnIncidentReport[] }

export const KIND_LABEL: Record<ActionKind, string> = {
  issue: "Issue", action: "Treatment action", "risk-review": "Risk review", "risk-followup": "Risk", "risk-due": "Risk review", approval: "Approval", "access-request": "Access request", "join-request": "Request to join",
  "policy-approve": "Policy approval", "policy-publish": "Policy to publish", "policy-unapproved": "Policy decision", "policy-submit": "Policy to submit", "policy-review": "Policy review", "evidence-request": "Evidence request", "evidence-review": "Evidence review", "ai-signal": "AI signals", "vendor-review": "Vendor review",
  "vendor-request": "Vendor request", "ai-review": "AI governance", questionnaire: "Questionnaire", commitment: "Commitment", answer: "Library answers", "evidence-update": "Evidence", "test-signoff": "Test sign-off", "audit-item": "Audit request",
  incident: "Incident", "incident-triage": "Incident to triage", "incident-decision": "Breach decision", "incident-notice": "Incident notice",
};
const addDays = (day: string, n: number) => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
export const isOverdue = (t: { due: string | null }, today: string) => !!t.due && t.due < today;
/** Overdue first (oldest due first), then by due date, then the ones without a date; ties by title. */
export function sortTasks(tasks: ActionItem[], today: string): ActionItem[] {
  const rank = (t: ActionItem) => (isOverdue(t, today) ? 0 : t.due ? 1 : 2);
  return tasks.slice().sort((a, b) => rank(a) - rank(b) || (a.due ?? "").localeCompare(b.due ?? "") || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
/** The counts, from the lists themselves. */
export function countsOf(tasks: ActionItem[], acks: AckItem[], today: string): ActionCounts {
  const week = addDays(today, 7);
  return {
    open: tasks.length, policies: acks.length, badge: tasks.length + acks.length,
    overdue: tasks.filter((t) => isOverdue(t, today)).length, dueWeek: tasks.filter((t) => !!t.due && t.due >= today && t.due <= week).length,
    decisions: tasks.filter((t) => t.decision).length,
  };
}
export function actionable(tasks: ActionItem[], acks: AckItem[], today: string): Actionable {
  const sorted = sortTasks(tasks, today);
  return { tasks: sorted, acks, counts: countsOf(sorted, acks, today), today };
}
export const EMPTY_ACTIONABLE: Actionable = { tasks: [], acks: [], counts: { open: 0, policies: 0, badge: 0, overdue: 0, dueWeek: 0, decisions: 0 }, today: "" };
/** The greeting's sentence: "You have 3 open tasks and 2 policies to acknowledge". */
export function workSummary(c: Pick<ActionCounts, "open" | "policies">): string {
  const t = `${c.open} open ${c.open === 1 ? "task" : "tasks"}`; const p = `${c.policies} ${c.policies === 1 ? "policy" : "policies"} to acknowledge`;
  if (!c.open && !c.policies) return "You have no open tasks";
  if (!c.policies) return `You have ${t}`;
  if (!c.open) return `You have ${p}`;
  return `You have ${t} and ${p}`;
}
/** An ISO day as people read it: "20 Jan 2027"; any other text as it is. */
export function dayText(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso + "T00:00:00Z"); return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
/** A day as people read it in a task ("Due 20 Jan 2027", "Overdue since 3 Jan 2027"). */
export function dueText(t: { due: string | null }, today: string): string {
  if (!t.due) return "No due date";
  const day = dayText(t.due);
  return t.due < today ? `Overdue since ${day}` : t.due === today ? "Due today" : `Due ${day}`;
}

/** A request to join, as the task of a company admin (server/ws/insight.ts and the demonstration). */
export const joinTask = (x: { id: string; name: string; requestedAt: number }): ActionItem => ({ id: `join:${x.id}`, kind: "join-request", title: `Decide ${x.name}'s request to join`, detail: `Asked on ${new Date(x.requestedAt).toISOString().slice(0, 10)}`, path: "/ws/team/members", due: null, decision: true, sev: "Medium" });
export const joinNotice = (name: string, company: string): string => `${name} asks to join ${company}. Approve or reject the request in Team & Rules, Members.`;
