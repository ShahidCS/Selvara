/* Server-only. Evidence requests (WS4, phase 4): request → assign → notify → upload → review. A request is a workspace record (kind
   evidence-request, no new table). The rules are shared with the screens (lib/evidenceRequests.ts); this module decides. Deny by default:
   - Requesting: a company admin or owner, about a control and/or a framework requirement of the company, from an active member whose role has
     My Work (never themselves), with a due date (today to a year ahead), instructions and optionally the expected file types (from the
     evidence allowlist). The assignee is told in the app and by email; the email holds only the title, the due date and the link.
   - Phase 4c (owner decision 1): an external auditor may request too, only for controls and framework requirements inside their live
     engagement scope (`auditorScope`, the one scope model): anything outside it is "not found" (404), and without a live engagement the
     request is refused (403). They choose the assignee from names with opaque references (never member ids). They see only the requests
     they made, while the request is in their scope, with the files submitted for them (never drafts); never member ids.
   - Who sees a request: company admins and owners (the Evidence library) every request; anyone else only the requests assigned to them (or
     that they asked for), and only their OWN uploads in them. Another company's request, or one the person may not see, is "not found". The
     file endpoint (GET files/evidence-request/...) applies the same rule.
   - The deadline (`dueAt`) is the end of the due day, or the company's set time of day on it (setting `overdueAt`, phase 4c decision 3), in
     the company's time zone (UTC when none is set). It is computed when the request is made or its due date changes and kept on the request:
     a later change of the setting never moves an existing deadline.
   - Answering: only the current assignee, while the request waits for them (Open, returned or Overdue): files are checked by the platform's
     upload check (WS5) and against the expected types, kept as drafts, and submitted with an optional note. The first submission creates the
     evidence (collected by the assignee, linked to the control and the request); a resubmission makes a new version of it (the files of the
     earlier submission stay in its version history, as WS10 keeps removed files). The evidence waits for review and the requester becomes its
     reviewer unless they contributed to it; the requester is told. An external auditor is never the reviewer (independence): for their
     request the reviewer is the control's owner when that person may review evidence (a company admin, owner or risk analyst) and is neither a contributor
     nor the assignee; otherwise it stays unassigned and the company admins are told to assign one.
   - Review: on the evidence itself (POST ws/evidence/<id>/review) with the existing evidence rules (never a contributor); in addition the
     request's assignee never reviews it. Accepting closes the request (Accepted); returning it needs the reviewer's note (at least 10
     characters), sends the request back to its assignee (Rejected, "returned") and tells them; they may submit again.
   - The requester may reassign (to another eligible member, with a reason; the old and the new assignee are told; drafts of the old assignee
     are discarded) or cancel (with a reason; the assignee is told) while the request is not finished.
   - Reminders and escalation: a reminder to the assignee a number of days before the due date (company setting, default 2; 0 switches it
     off); once the due date has passed, a request waiting for its assignee becomes Overdue and its requester and control owner are told.
     Each stage is sent once per request and due date (stamped on the record in the same unit of work as the notice). The protected job
     (GET or POST /api/cron/reminders, CRON_SECRET) runs it for every company; until it is scheduled hourly the daily purge job runs it too,
     and every read of the requests runs it for the reader's company, so a status on screen is never stale.
   - Co-requesters (phase 4c follow-up, owner decision A): when an external auditor asks the same person for the same evidence as an open
     request made by someone else, they join it as a co-requester instead of being refused, provided every control and requirement it names
     is in their live scope (otherwise refused without naming it); one they already made or joined is named. Their instructions are kept as
     their note, shown to the assignee and the requesters; an earlier due date replaces the request's while it waits for its assignee (the
     deadline under the company's setting now, reminders reset), a later or equal one is kept. A co-requester sees the request as its
     requester does (in scope only, no member ids), is told on submission, return, acceptance, Overdue, reassignment and cancellation, may
     withdraw themselves with a reason (the due date stays), and never reassigns, cancels or reviews. Other requesters are still refused.
   - Engagement-level requests (owner decision B): tied to an audit engagement instead of a control or requirement, with a title ("Q3 board
     minutes"). An external auditor assigned to the engagement (its lead or another, owner decision 2026-12-06) while it is live (another
     engagement: 404; none live: 403), or a company admin or owner for any engagement not yet complete. One open request per assignee,
     engagement and title. What the assignee submits is shared with the
     engagement when an internal reviewer accepts it (BP-013; audit.shared.added, as management shares it; once its populations are frozen,
     only when an auditor asked for it: BP-002). An auditor's has no control owner, so a company admin assigns its reviewer.
     When the engagement is no longer live, the auditor loses sight of it; it stays for the assignee and company admins, who may cancel it.
   - Added by a company admin (follow-up 3): a Company Admin (only; not an Owner) adds an External Auditor of the company to an open request as a
     co-requester (POST ws/evidence-requests/<id>/co-requesters, by member id), when that auditor has a live engagement and every control and
     requirement the request names (or its engagement) is inside it; never its requester or someone on it already. An auditor who withdrew or
     was removed is added again (the entry reactivated). The due date does not change; the admin's optional note is kept on the entry. The
     auditor is told in the app and by email (title, due date, link); the assignee and the requester in the app. A company admin removes an
     auditor an admin added, with a reason (POST .../co-requesters/<member id>/remove): they lose sight of the request at once and are told;
     the due date stays. One who joined by themselves withdraws. Audited evidence.request.coRequester.added / .removed (co-requesters by user
     id before and after). The list sends a company admin the eligible auditors (active, with a live engagement).
   - An external auditor is told about a request, and is sent the people to ask, only while an engagement of theirs is live for it.
   - BP-013: until a submission is accepted, an external auditor sees that the request was answered and waits for the company's review: no
     file, file name, note or evidence id, and not why a reviewer returned it. The same for requests about a control or requirement.
   Every change is audited (evidence.request.*), with the record, the changes and the server's time. */
import { createHmac, randomUUID } from "node:crypto";
import {
  ER_ANSWERED_TEXT, ER_ASSIGNEE_ROLES, ER_STILL_TO_SHARE, erShareText, erWaitingAuditors, ER_CO_PICK, ER_ENGAGEMENT_DONE, ER_ID, ER_LIVE, ER_JOIN_HIDDEN, ER_NO_ENGAGEMENT, ER_NOTE_MAX, ER_OVERDUE_AT_BAD, ER_REMINDER, ER_TYPES_BAD, ER_VIEW_ROLES, erAlreadyYoursBlock,
  erAssigneeBlock, erAuditor, erAuditorAsked, erCancelBlock, erCoAddBlock, erCoAdminBlock, erCoRemoveBlock, erCoRequesters, erDeadlineBlock, erDueAt, erDueBlock, erDuplicateBlock, erEarlierDue, erEvidenceType, erInScopeOf, erInstructionsBlock,
  erLibrary, erOutsideScope, erOverdueAt, erOverdueAtOf, erOverdueAtText, erPath, erPathFor, erReassignBlock, erReminderDays, erReminderNow, erRequestBlock, erSameTarget, erSubmitBlock, erTitle,
  erTitleBlock, erTypeBlock, erTypesOf, erUploadBlock, erWithdrawBlock, type ErCoRequester, type ErOverdueAt, type ErStatus,
} from "@/lib/evidenceRequests";
import { evidenceReviewerRoleBlock, isoDayOf } from "@/lib/rulesWs";
import { archivedControlBlock } from "@/lib/rulesWs";
import { auditorVersion, keepAccepted } from "@/lib/evidenceVersions";
import { reasonBlock } from "@/lib/rules";
import { fileCan } from "@/lib/fileAccess";
import { uploadLimitBytes } from "@/lib/uploadPolicy";
import type { Res } from "../core";
import type { Deps } from "../types";
import { logFailure } from "../errors";
import { sendMail } from "../mail";
import { mailMs, sendWithin, type Turns } from "../runTime";
import { cronAuthorized, cronSecretOf } from "../purge";
import { acceptUpload, uploadLimitMb } from "../upload";
import type { FileSurfaceDef } from "../files/routes";
import { invalid, missing, modAllowed, ok, refuse, str, sweepDue, txt, wsRoute, type Member, type WsHelpers } from "./common";
import { LIB_FRAMEWORKS, LIB_REQS } from "./catalogue";
import { addShared, assertEvidenceOpen, assignedIds, auditorScope, auditorScopeOf, engagementLive, fwIdOf, live, sharedOf, withoutMemberIds, type Audit, type AuditorScope } from "./audits";
import { companyZoneIn } from "./timezone";
import { isoUtc, WsConflict, WsRefused, type Actor, type WsTx } from "./store";
import type { Attachment, Evidence } from "./evidence";
import { evidenceStopped, type Control, type FwCustom } from "./assurance";

export const ER_KIND = "evidence-request";
const SETTINGS = { kind: "company-settings", id: "evidence-requests" };
const CAT = "Control";

export interface ErSubmission { n: number; at: string; by: string; byId: string; evidenceId: string; ver: number; files: { id: string; name: string }[]; note: string }
export interface EvidenceRequest {
  id: string; title: string;
  controlId: string | null; controlTitle: string | null; fw: string | null; ref: string | null;
  requester: string; requesterId: string; assignee: string; assigneeId: string;
  /** the due day (YYYY-MM-DD) and the deadline: its end, or the company's set time of day on it (phase 4c), in the company's time zone (UTC
   *  when it has none), computed when the request was made or its due date changed, when the request becomes Overdue */
  due: string; dueAt: number;
  /** phase 4c: the time of day of the deadline ("HH:MM") when the company set one; missing or null: the end of the due day */
  dueTime?: string | null;
  /** phase 4c: asked by an external auditor (never the reviewer; their pages are under Evidence) */
  byAuditor?: boolean;
  /** phase 4c follow-up (decision A): external auditors who joined it (one who withdrew stays, marked) */
  coRequesters?: ErCoRequester[];
  /** decision B: the audit engagement it is for, instead of a control or requirement (its name as when it was made) */
  engagementId?: string | null; engagementName?: string | null;
  instructions: string; types: string[];
  status: ErStatus;
  evidenceIds: string[];
  /** files uploaded by the assignee and not submitted yet (storage paths stay on the server) */
  drafts: Attachment[];
  submissions: ErSubmission[];
  rejection: { reason: string; by: string; byId: string; at: string; evidenceId: string } | null;
  cancelled: { reason: string; by: string; byId: string; at: string } | null;
  /** every status change and reassignment, with the server's time */
  events: { status: ErStatus | "Reassigned" | "Joined" | "Withdrawn" | /* follow-up 3 */ "Added" | "Removed"; at: string; by: string; note?: string }[];
  /** the reminder and the overdue notice, once each per due date (the time they were sent) */
  notified: { reminder: number | null; overdue: number | null };
}
interface ErSettings { reminderDays: number; /** phase 4c: when Overdue starts (missing: the end of the due day) */ overdueAt?: ErOverdueAt; changedBy?: string; changedAt?: number }
interface Person { id: string; name: string; role: string; email: string }
interface Mail { to: string; stage: "assigned" | "reminder" | "overdue" | "due-changed" | "co-requester-added"; title: string; due: string; path: string }

const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;
/** Whether this person is a co-requester still on the request. */
const coOf = (x: EvidenceRequest, uid: string) => erCoRequesters(x).some((c) => c.userId === uid);
/** Who sees a request. An external auditor (their live scope given): only a request they made or joined, while its control and requirement
 *  (or its engagement) are in it. */
export const sees = (a: { id: string; role: string }, x: EvidenceRequest, scope: AuditorScope | null) =>
  erAuditor(a.role) ? !!scope && (x.requesterId === a.id || coOf(x, a.id)) && erInScopeOf(scope, x) : erLibrary(a.role) || x.assigneeId === a.id || x.requesterId === a.id || coOf(x, a.id);
const viewRole = (role: string) => (ER_VIEW_ROLES as readonly string[]).includes(role);
/** The page a notice to this person links to, or none when they cannot open the request (an auditor's scope is checked when they open it). */
const linkFor = (p: { id: string; role: string }, x: EvidenceRequest): string | undefined =>
  erAuditor(p.role) ? (x.requesterId === p.id || coOf(x, p.id) ? erPathFor(x.id, p.role) : undefined) : erLibrary(p.role) || x.assigneeId === p.id || x.requesterId === p.id || coOf(x, p.id) ? erPath(x.id) : undefined;
/** Whether an external auditor hears about the request now: only while they may open it, as `sees` decides (a live engagement whose scope
 *  holds it). */
const auditorHears = async (t: WsTx, x: EvidenceRequest, userId: string) => erInScopeOf(await auditorScopeOf(t, userId), x);
/** Tells the person who asked: a member of the company always, an external auditor while they may open the request. */
export async function tellRequester(t: WsTx, x: EvidenceRequest, text: string, link?: string) {
  if (!x.byAuditor || await auditorHears(t, x, x.requesterId)) await t.notify(x.requesterId, text, link);
}
/** Tells every co-requester still on the request who may open it now (external auditors: their page is under Evidence). */
async function tellCo(t: WsTx, x: EvidenceRequest, text: string | ((userId: string) => string)) {
  for (const c of erCoRequesters(x)) if (await auditorHears(t, x, c.userId)) await t.notify(c.userId, typeof text === "string" ? text : text(c.userId), erPathFor(x.id, "auditor"));
}
/** The engagements whose auditor access is live now (an engagement-level request outside them is left to the company admins). */
async function liveEngagementIds(t: WsTx): Promise<Set<string>> {
  const today = isoDayOf(t.now); return new Set((await t.list<Audit>("audit")).filter((r) => live(r.data, today, t.now)).map((r) => r.id));
}
/** Follow-up 3: the External Auditors a company admin may add to a request: active members with a live engagement (by member id, as
 *  company admins receive members). Whether a request is inside an auditor's scope is checked when they are added. */
async function eligibleAuditorsIn(t: WsTx, people: Map<string, Person>) {
  const today = isoDayOf(t.now);
  const withLive = new Set((await t.list<Audit>("audit")).filter((r) => live(r.data, today, t.now)).flatMap((r) => assignedIds(r.data))); // the lead and every assigned auditor
  return [...people.values()].filter((p) => p.role === "auditor" && withLive.has(p.id)).map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
}
/** The requester's page of the request (under Evidence for an external auditor). */
const requesterPath = (x: EvidenceRequest) => erPathFor(x.id, x.byAuditor ? "auditor" : "");
/** Phase 4c: an assignee as an external auditor names them, by an opaque reference (an auditor never receives member ids). Stable for a
 *  company and member, not reversible without the server's secret. */
const refOf = (d: Deps, tenantId: string, userId: string) => `m-${createHmac("sha256", d.secret).update(`er-assignee\u0000${tenantId}\u0000${userId}`).digest("base64url").slice(0, 24)}`;
/** The member a request names as assignee: by member id, or by reference for an external auditor (who never has ids). */
function assigneeOf(d: Deps, me: Actor, people: Map<string, Person>, v: unknown): Person | undefined {
  const k = str(v, 100); if (!k) return undefined;
  if (!erAuditor(me.role)) return people.get(k);
  for (const p of people.values()) if (refOf(d, me.tenantId, p.id) === k) return p;
  return undefined;
}
/** The people an external auditor may ask: the eligible active members, by name and reference only. */
const assigneesFor = (d: Deps, me: Actor, people: Map<string, Person>) => [...people.values()]
  .filter((p) => p.id !== me.id && (ER_ASSIGNEE_ROLES as readonly string[]).includes(p.role)).map((p) => ({ id: refOf(d, me.tenantId, p.id), name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
/** For an auditor: their live scope, and the request's control or requirement (or engagement) must be inside it (404 otherwise, before
 *  anything else; 403 without a live engagement). Returns the scope (null for every other role). */
async function auditorGuard(t: WsTx, x: { controlId?: string | null; fw?: string | null; engagementId?: string | null }): Promise<AuditorScope | null> {
  const s = await auditorScope(t); if (!s) return null;
  if (s.engagements.size === 0) refuse(ER_NO_ENGAGEMENT);
  if (!erInScopeOf(s, x)) missing(x.engagementId ? "Audit" : x.controlId && !s.controls.has(x.controlId) ? "Control" : "Requirement");
  return s;
}
/** The company's active members, with their email (for the request emails). */
async function peopleOf(d: Deps, a: Actor): Promise<Map<string, Person>> {
  return new Map((await d.dir.members(a.tenantId, a.id, "Active")).map((m) => [m.userId, { id: m.userId, name: m.person, role: m.role, email: m.email }]));
}
/** The company's settings (reminder lead time, when Overdue starts), with their defaults. */
async function settingsIn(t: WsTx): Promise<{ reminderDays: number; overdueAt: ErOverdueAt }> {
  const x = (await t.get<ErSettings>(SETTINGS.kind, SETTINGS.id))?.data;
  return { reminderDays: erReminderDays(x?.reminderDays), overdueAt: erOverdueAt(x?.overdueAt) };
}
export async function reminderDaysIn(t: WsTx): Promise<number> { return (await settingsIn(t)).reminderDays; }
/** A deadline for a due day under the company's setting, now (kept on the request), or a refusal when it has already passed. */
async function deadlineIn(t: WsTx, due: string): Promise<{ dueAt: number; dueTime: string | null }> {
  const { overdueAt } = await settingsIn(t); const zone = (await companyZoneIn(t)) ?? undefined;
  const dueAt = erDueAt(due, overdueAt, zone); const late = erDeadlineBlock(dueAt, t.now); if (late) invalid(late);
  return { dueAt, dueTime: overdueAt === "end-of-day" ? null : overdueAt };
}
async function request(t: WsTx, a: Actor, id: string) {
  const rec = ER_ID.test(id) ? await t.get<EvidenceRequest>(ER_KIND, id) : null;
  if (!rec || !sees(a, rec.data, await auditorScope(t))) missing("Evidence request");
  return rec!;
}
/** Emails after the change committed: only the title, the due date, the company and the link. A failure never undoes the change (mail.ts). */
async function sendAll(d: Deps, tenantId: string, mails: Mail[], actor: string, ip: string) {
  for (const m of mails) await sendMail(d, m.to, { t: "evidence-request", stage: m.stage, title: m.title, due: m.due, link: `${d.site.origin}${m.path}` }, { tenantId, actor, ip }).catch(() => undefined);
}

/** Overdue and reminders for one company, in one unit of work. Returns the emails to send once it has committed. Paging phase 1b: only the
 *  requests that are due are read (waiting for their assignee, by status and deadline; for a reminder, not reminded yet and inside the lead
 *  time), oldest first, never from a list cut at 5,000 (the 0027 partial index covers open requests). One run changes at most SWEEP_MAX of
 *  each; `more` says some were left, for the next read or run. */
async function sweepIn(t: WsTx, people: Map<string, Person>, lim: SweepLimits = {}): Promise<{ mails: Mail[]; overdue: number; reminders: number; more: boolean }> {
  const days = await reminderDaysIn(t); const mails: Mail[] = []; let overdue = 0, reminders = 0;
  const WAITING = { in: ["Open", "Rejected"] };
  const late = await sweepDue<EvidenceRequest>(t, ER_KIND, { status: WAITING, dueAt: { lte: t.now } }, async (rec) => {
    const x = rec.data; if ((x.status !== "Open" && x.status !== "Rejected") || !(t.now >= x.dueAt)) return false;
    const from = x.status; x.status = "Overdue"; x.events.push({ status: "Overdue", at: isoUtc(t.now), by: "System" });
    const first = !x.notified.overdue; if (first) x.notified.overdue = t.now;
    await t.update(ER_KIND, x.id, x, rec.version); overdue++;
    await t.audit("evidence.request.overdue", `${x.id}: ${from} → Overdue; due ${x.due}${first ? "; requester and control owner told" : ""}`, CAT, true, { record: { kind: ER_KIND, id: x.id } });
    if (!first) return true;
    const ownerId = x.controlId ? (await t.get<Control>("control", x.controlId))?.data.ownerId ?? null : null;
    for (const uid of new Set([x.requesterId, ownerId, x.assigneeId].filter((v): v is string => !!v))) {
      const p = people.get(uid); if (!p || (erAuditor(p.role) && !(await auditorHears(t, x, uid)))) continue; // only active members; an auditor while they may open it
      const link = linkFor(p, x);
      await t.notify(uid, uid === x.assigneeId ? `Overdue: ${x.title}, due ${x.due}. Upload and submit the evidence.` : `Overdue: ${x.assignee} has not submitted ${x.title} (due ${x.due}).`, link);
      if (uid !== x.assigneeId && p.email) mails.push({ to: p.email, stage: "overdue", title: x.title, due: x.due, path: link ?? erPath(x.id) });
    }
    for (const c of erCoRequesters(x)) if (people.has(c.userId) && await auditorHears(t, x, c.userId)) await t.notify(c.userId, `Overdue: ${x.assignee} has not submitted ${x.title} (due ${x.due}).`, erPathFor(x.id, "auditor")); // in the app only
    return true;
  }, lim);
  const soon = days > 0 ? await sweepDue<EvidenceRequest>(t, ER_KIND, { status: WAITING, reminderSent: false, dueAt: { gt: t.now, lte: t.now + days * 86_400_000 } }, async (rec) => {
    const x = rec.data; if (!erReminderNow(x, t.now, days)) return false;
    x.notified.reminder = t.now; await t.update(ER_KIND, x.id, x, rec.version); reminders++;
    await t.audit("evidence.request.reminder.sent", `${x.id}: due ${x.due}; reminder ${days} day${days === 1 ? "" : "s"} before`, CAT, true, { record: { kind: ER_KIND, id: x.id } });
    const p = people.get(x.assigneeId); if (!p) return true;
    await t.notify(p.id, `Reminder: ${x.title} is due ${x.due}.`, erPath(x.id));
    if (p.email) mails.push({ to: p.email, stage: "reminder", title: x.title, due: x.due, path: erPath(x.id) });
    return true;
  }, lim) : { changed: 0, more: false };
  return { mails, overdue, reminders, more: late.more || soon.more };
}
/** Runs the overdue and reminder sweep for the actor's company (`ms`: the time its emails have left; the scheduled run's). A conflict with someone else's change at the same moment is left for the next
 *  read or run (nothing is sent twice: the notice is queued in the same unit of work that stamps the stage). */
async function sweep(d: Deps, a: Actor, lim: SweepLimits = {}, ms?: () => number) {
  const people = await peopleOf(d, a);
  try {
    const r = await d.ws.tx(a, d.now(), (t) => sweepIn(t, people, lim));
    let unsent = 0;
    if (ms) unsent = await sendWithin(r.mails.map((m) => () => sendAll(d, a.tenantId, [m], "System", "system")), mailMs(ms()), (e) => logFailure("cron/reminders (emails)", e));
    else await sendAll(d, a.tenantId, r.mails, "System", "system");
    return { ...r, unsent };
  } catch (e) { if (e instanceof WsConflict) return { mails: [], overdue: 0, reminders: 0, more: false, unsent: 0 }; throw e; }
}
/** Paging phase 1b: the most sweeps the job runs for one company (each changes at most SWEEP_MAX of each stage); the rest wait for the next. */
const SWEEP_PASSES = 4;
/** The scheduled job is not a page's request: each pass may change up to 500 of each stage within 10 seconds (a page's read keeps the default
 *  SWEEP_MAX and about one second, hotfix v0.4.12). */
type SweepLimits = { max?: number; budgetMs?: number };
const JOB_LIMITS: SweepLimits = { max: 500, budgetMs: 10_000 };
/** In the scheduled run, which has one time limit: smaller passes, so the emails of each fit in the time, and more of them while there is time. */
const RUN_LIMITS = { max: 25, passes: 80 };
/** The reminder job: every company with requests waiting for their assignee (0027), each in its own context. `turns`: the scheduled run's
 *  time and place; a company with more due when the time is up is where the next run goes on. */
export async function runReminders(d: Deps, turns?: Turns) {
  const tenants = await d.plat.evidenceRequestTenants();
  let overdue = 0, reminders = 0, failed = 0;
  companies: for (const tenantId of turns ? turns.of(tenants) : tenants) {
    const sys: Actor = { id: "", name: "System", role: "system", tenantId, ip: "system" };
    try { // paging phase 1b: a company with more due than one run changes gets a few more runs (each its own unit of work)
      for (let pass = 0; pass < (turns ? RUN_LIMITS.passes : SWEEP_PASSES); pass++) {
        const lim = turns ? { max: RUN_LIMITS.max, budgetMs: Math.min(JOB_LIMITS.budgetMs!, Math.max(1, turns.time())) } : JOB_LIMITS;
        const r = await sweep(d, sys, lim, turns?.time); overdue += r.overdue; reminders += r.reminders; failed += r.unsent; if (!r.more) break;
        if (turns && turns.time() <= 0) break companies;
      }
    } catch (e) { failed++; logFailure("cron/reminders", e); }
  }
  return { companies: tenants.length, overdue, reminders, failed };
}
/** GET or POST /api/cron/reminders: the scheduled job, authenticated by CRON_SECRET only (as the purge job); safe to run hourly. */
export async function cronReminders(d: Deps, r: { headers: Record<string, string | undefined> }): Promise<Res> {
  const secret = cronSecretOf(d);
  if (secret.length < 32) return { status: 503, body: { error: "The reminder job is not configured." } };
  if (!cronAuthorized(r.headers.authorization, secret)) return { status: 403, body: { error: "Not permitted." } };
  const reminders = await runReminders(d);
  // paging phase 1b: the Trust Center update emails a company still has to send continue here too (at most 20 seconds)
  const trustUpdates = await (await import("../trustpublic")).runTrustUpdates(d, 20_000).catch((e) => { logFailure("cron/reminders (trust updates)", e); return null; });
  return { status: 200, body: { ...reminders, ...(trustUpdates ? { trustUpdates } : {}) } };
}

/** BP-013: evidence id → the files of its accepted version, for the external auditor asking (empty for everyone else, who sees by role). */
type AcceptedFiles = Map<string, Set<string>>;
async function acceptedFilesOf(t: WsTx, xs: readonly EvidenceRequest[]): Promise<AcceptedFiles> {
  const out: AcceptedFiles = new Map(); if (!erAuditor(t.actor.role)) return out;
  for (const e of await t.getMany<Evidence>("evidence", xs.flatMap((x) => x.submissions.map((s) => s.evidenceId)))) { const v = auditorVersion(e.data); if (v) out.set(e.id, new Set(v.attachments.map((f) => f.id))); }
  return out;
}
const acceptedSub = (files: AcceptedFiles, s: ErSubmission): boolean => s.files.length > 0 && s.files.every((f) => !!files.get(s.evidenceId)?.has(f.id));
/** Events whose note tells of the company's review (what was submitted, why it was returned): an external auditor gets them without it. */
const REVIEW_EVENTS: readonly string[] = ["Submitted", "Rejected", "Open"];
/** The request as this person may see it: the Evidence library sees everything; anyone else their own uploads only, and no member ids. An
 *  external auditor (only their own requests reach here) sees the files submitted for them once they are accepted (`files`, acceptedFilesOf),
 *  never drafts, and no member ids at all. */
function view(x: EvidenceRequest & { _v?: number; _stamps?: unknown }, a: Actor, files: AcceptedFiles, liveIds?: Set<string>) {
  const lib = erLibrary(a.role); const can = fileCan("evidence-request", a.role); const auditor = erAuditor(a.role);
  const mine = (byId: string) => lib || byId === a.id;
  const subs = x.submissions.filter((s) => (auditor ? acceptedSub(files, s) : mine(s.byId)));
  const out = {
    id: x.id, title: x.title, controlId: x.controlId, controlTitle: x.controlTitle, fw: x.fw, ref: x.ref, requester: x.requester, assignee: x.assignee,
    ...(lib ? { requesterId: x.requesterId, assigneeId: x.assigneeId } : {}),
    due: x.due, dueAt: x.dueAt, dueTime: x.dueTime ?? null, instructions: x.instructions, types: x.types, status: x.status,
    evidenceIds: lib ? x.evidenceIds : [...new Set(subs.map((s) => s.evidenceId))],
    drafts: x.drafts.filter((f) => mine(f.byId)).map((f) => ({ id: f.id, name: f.name, size: f.size, by: f.by, at: f.at, type: f.type, scan: f.scan, can })),
    submissions: subs.map((s) => ({ n: s.n, at: s.at, by: s.by, evidenceId: s.evidenceId, ver: s.ver, files: s.files.map((f) => ({ ...f, can })), note: s.note, ...(lib ? { byId: s.byId } : {}) })),
    rejection: x.rejection && !auditor ? { reason: x.rejection.reason, by: x.rejection.by, at: x.rejection.at, evidenceId: x.rejection.evidenceId } : null,
    cancelled: x.cancelled ? { reason: x.cancelled.reason, by: x.cancelled.by, at: x.cancelled.at } : null,
    // phase 4c follow-up: co-requesters with their notes (seen by everyone who sees the request; user ids only for the Evidence library) and,
    // for an engagement-level request, the engagement; `orphan`: an external auditor asked for it and its engagement is no longer live (a
    // company admin may cancel it)
    coRequesters: (x.coRequesters ?? []).map((c) => ({ name: c.name, at: c.at, note: c.note, due: c.due, withdrawn: c.withdrawn ?? null, ...(lib ? { userId: c.userId } : {}),
      // follow-up 3: added by a company admin, or removed by one (names only)
      added: c.added ? { by: c.added.by, at: c.added.at } : null, removed: c.removed ? { by: c.removed.by, at: c.removed.at, reason: c.removed.reason } : null })),
    engagementId: x.engagementId ?? null, engagementName: x.engagementName ?? null, orphan: !!x.engagementId && !!x.byAuditor && !!liveIds && !liveIds.has(x.engagementId),
    events: auditor ? x.events.map((e) => (REVIEW_EVENTS.includes(e.status) ? { status: e.status, at: e.at, by: e.by } : e)) : x.events, you: { requester: x.requesterId === a.id, assignee: x.assigneeId === a.id, library: lib, coRequester: coOf(x, a.id) },
    _v: x._v, _stamps: x._stamps,
  };
  return auditor ? withoutMemberIds(out) : out;
}

/** The requirement named (a catalogue framework's, or a custom framework's), or a refusal. */
async function requirementOf(t: WsTx, fw: string, ref: string): Promise<string> {
  const lib = LIB_FRAMEWORKS.find((f) => f.id === fw);
  if (lib) { if (!(LIB_REQS[fw]?.r ?? []).some((q) => q[0] === ref)) invalid("Requirement not found."); return lib.name; }
  const custom = await t.get<FwCustom>("fw-custom", fw); if (!custom) invalid("Framework not found.");
  if (!custom!.data.reqs.some((q) => q[0] === ref)) invalid("Requirement not found.");
  return custom!.data.name;
}

export interface NewRequest { controlId?: unknown; fw?: unknown; ref?: unknown; engagementId?: unknown; title?: unknown; assigneeId?: unknown; due?: unknown; instructions?: unknown; types?: unknown }
/** Creates one request (also the Controls bulk action, through POST ws/controls/<id>/evidence-request). An external auditor's duplicate of an
 *  open request someone else made joins it (200, `joined`); anyone else's is refused, naming the open request. */
export async function createRequest(d: Deps, me: Actor, b: NewRequest): Promise<Res> {
  refuse(erRequestBlock(me.role));
  const engagementId = str(b.engagementId, 20) || null;
  const controlId = str(b.controlId, 40) || null; const fw = str(b.fw, 80) || null; const ref = txt(b.ref, 40) || null;
  if (engagementId && (controlId || fw || ref)) invalid("A request for an engagement names no control or requirement: choose one or the other.");
  if (!engagementId && !controlId && !(fw && ref)) invalid("Choose the control or the framework requirement the evidence is for.");
  const target = { controlId, fw: fw && ref ? fw : null, engagementId };
  const auditor = erAuditor(me.role);
  if (auditor) await d.ws.tx(me, d.now(), (t) => auditorGuard(t, target)); // phase 4c: scope first (404 outside it)
  const title = engagementId ? txt(b.title, 200) : "";
  if (engagementId) { const tb = erTitleBlock(title); if (tb) invalid(tb); }
  const instructions = txt(b.instructions, 2100); const bad = erInstructionsBlock(instructions); if (bad) invalid(bad);
  const types = erTypesOf(b.types); if (!types) invalid(ER_TYPES_BAD);
  const dueBad = erDueBlock(b.due, d.now(), me.tz); if (dueBad) invalid(dueBad);
  const due = String(b.due);
  const people = await peopleOf(d, me);
  const to = assigneeOf(d, me, people, b.assigneeId) ?? invalid("Choose who should provide the evidence: an active member of your company.");
  refuse(erAssigneeBlock({ role: to.role, self: to.id === me.id, name: to.name }));
  let mails: Mail[] = [];
  const out = await d.ws.tx(me, d.now(), async (t) => {
    const scope = auditor ? await auditorGuard(t, target) : null; // again, in the unit of work that writes
    let controlTitle: string | null = null; let fwName: string | null = null; let engagementName: string | null = null;
    if (engagementId) { // decision B: an engagement of the company, not complete (an auditor's is live: checked above)
      const a = await t.get<Audit>("audit", engagementId); if (!a) missing("Audit");
      if (a!.data.stage === "Complete") invalid(ER_ENGAGEMENT_DONE);
      engagementName = a!.data.name;
    }
    if (controlId) { const c = await t.get<Control>("control", controlId); if (!c) missing("Control"); refuse(archivedControlBlock(c!.data)); controlTitle = c!.data.title; }
    if (fw && ref) fwName = await requirementOf(t, fw, ref);
    const newTitle = engagementId ? title.trim().replace(/\s+/g, " ") : erTitle({ controlId, controlTitle, fw, ref, fwName });
    const asked = { controlId, fw: fw && ref ? fw : null, ref: fw && ref ? ref : null, engagementId, title: newTitle };
    // paging phase 1b: the assignee's open requests for this control, requirement or engagement (every request, not the oldest 5,000)
    const same = engagementId ? { engagementId } : controlId ? { controlId } : { controlId: null, fw: asked.fw, ref: asked.ref };
    const liveRec = (await t.find<EvidenceRequest>(ER_KIND, { assigneeId: to.id, status: { in: ["Open", "Submitted", "Rejected", "Overdue"] }, ...same }))
      .find((x) => ["Open", "Submitted", "Rejected", "Overdue"].includes(x.data.status) && x.data.assigneeId === to.id && erSameTarget({ ...x.data, engagementId: x.data.engagementId ?? null }, asked));
    if (liveRec) {
      // decision 5: one open request per person and control (or requirement, or engagement and title). Decision A: an external auditor joins it.
      if (!auditor) invalid(erDuplicateBlock(to.name, liveRec.id, me.role));
      const j = await joinIn(t, liveRec, scope!, instructions, due, people);
      mails = j.mails; return { id: liveRec.id, joined: true, title: j.title, due: j.due };
    }
    const { dueAt, dueTime } = await deadlineIn(t, due);
    const id = `ER-${await t.next(ER_KIND, 0)}`; const at = isoUtc(t.now);
    const x: EvidenceRequest = {
      id, title: newTitle, controlId, controlTitle, fw: asked.fw, ref: asked.ref, ...(engagementId ? { engagementId, engagementName } : {}),
      requester: me.name, requesterId: me.id, assignee: to.name, assigneeId: to.id, due, dueAt, dueTime, ...(auditor ? { byAuditor: true } : {}), instructions, types, status: "Open",
      evidenceIds: [], drafts: [], submissions: [], rejection: null, cancelled: null, events: [{ status: "Open", at, by: me.name }], notified: { reminder: null, overdue: null },
    };
    await t.insert(ER_KIND, id, x);
    await t.audit("evidence.request.created", `${id}: ${x.title}${engagementId ? `; for engagement ${engagementId} ${engagementName}` : ""}; assigned to ${to.name} by ${me.name}${auditor ? " (external auditor)" : ""}; due ${due}${dueTime ? ` at ${dueTime}` : ""}${types.length ? `; expects ${types.join(", ")}` : ""}`, CAT);
    await t.notify(to.id, `${me.name} asked you for evidence: ${x.title}, due ${due}.`, erPath(id));
    mails = to.email ? [{ to: to.email, stage: "assigned", title: x.title, due: x.due, path: erPath(id) }] : [];
    return { id, joined: false, title: x.title, due: x.due };
  });
  await sendAll(d, me.tenantId, mails, me.name, me.ip);
  return out.joined ? { status: 200, body: { id: out.id, joined: true, outcome: `joined ${out.id}`, due: out.due } } : { status: 201, body: { id: out.id } };
}

/** Decision A: the acting external auditor joins an open request someone else made, for the same person and evidence. Refused without naming
 *  it when something it names is outside their live scope; named when they already made or joined it. The earlier due date wins while it
 *  waits for its assignee (the deadline under the company's setting now; the reminder and overdue notices start again). Audited
 *  (evidence.request.joined, with the due date and the co-requesters before and after); the assignee and the requester are told. */
async function joinIn(t: WsTx, rec: { data: EvidenceRequest; version: number }, scope: AuditorScope, note: string, due: string, people: Map<string, Person>) {
  const me = t.actor; const x = rec.data; const at = isoUtc(t.now);
  if (!erInScopeOf(scope, x)) invalid(ER_JOIN_HIDDEN); // every control and requirement it names must be theirs to see (deny by default)
  if (x.requesterId === me.id || coOf(x, me.id)) invalid(erAlreadyYoursBlock(x.id));
  const before = x.due; const moved = erEarlierDue(x, due);
  x.coRequesters = [...(x.coRequesters ?? []), { userId: me.id, name: me.name, at, note, due }];
  if (moved) { const dl = await deadlineIn(t, due); x.due = due; x.dueAt = dl.dueAt; x.dueTime = dl.dueTime; x.notified = { reminder: null, overdue: null }; }
  const kept = moved ? `due ${before} → ${x.due}` : `due ${x.due} kept (${x.status === "Submitted" ? "already submitted" : due === before ? "the same date" : `${due} asked, later`})`;
  x.events.push({ status: "Joined", at, by: me.name, note: `${me.name} joined as a co-requester; ${kept}` });
  await t.update(ER_KIND, x.id, x, rec.version);
  await t.audit("evidence.request.joined", `${x.id}: ${me.name} (external auditor) joined as a co-requester; ${kept}`, CAT, false, { record: { kind: ER_KIND, id: x.id } });
  const when = moved ? ` The due date is now ${x.due}.` : "";
  await t.notify(x.assigneeId, `${me.name} also asked you for ${x.title}. Read their note on the request.${when}`, erPath(x.id));
  await tellRequester(t, x, `${me.name} (external auditor) joined your request ${x.id} for ${x.title}.${when}`, x.byAuditor ? requesterPath(x) : erPath(x.id));
  const p = people.get(x.assigneeId);
  return { title: x.title, due: x.due, mails: moved && p?.email ? [{ to: p.email, stage: "due-changed" as const, title: x.title, due: x.due, path: erPath(x.id) }] : [] };
}

/** The evidence a request produced, as the reviewer sees the SoD: the requests whose assignee may not review it. */
export async function requestsOfEvidence(t: WsTx, e: Evidence): Promise<EvidenceRequest[]> {
  const out: EvidenceRequest[] = [];
  for (const id of e.requestIds ?? []) { const r = await t.get<EvidenceRequest>(ER_KIND, id); if (r) out.push(r.data); }
  return out;
}
/** The live engagements whose auditors asked for this evidence, that cover its control or requirement and do not share it yet: the company
 *  admins and whoever created the engagement are asked to share it (never the person who accepted it, who reads it at once). */
async function askToShare(t: WsTx, x: EvidenceRequest, e: Evidence, ms: readonly Member[]): Promise<{ names: string[]; auditors: Set<string> }> {
  const names: string[] = []; const auditors = new Set<string>(); const today = isoDayOf(t.now);
  for (const { data: a } of await t.list<Audit>("audit")) {
    if (!live(a, today, t.now) || sharedOf(a).evidence.includes(e.id)) continue;
    const in_ = assignedIds(a); const who = erWaitingAuditors(x, { id: a.id, frozen: a.populationsFrozen }, (w) => !!w.id && in_.includes(w.id)); if (!who.length) continue;
    const fw = await fwIdOf(t, a.fw); if (!erInScopeOf({ controls: new Set(sharedOf(a).controls), frameworks: new Set(fw ? [fw] : []) }, x)) continue;
    names.push(a.name); for (const w of who) auditors.add(w.id!);
    for (const m of ms) if (m.id !== t.actor.id && (m.role === "admin" || (m.id === a.createdById && m.role !== "auditor" && modAllowed(m.role, "audits")))) await t.notify(m.id, erShareText(e, x, who.map((w) => w.name).join(", "), a.name), `/ws/audits/${a.id}`);
  }
  return { names, auditors };
}
/** A decision on evidence a request produced closes the request (Accepted) or returns it to its assignee (Rejected), and tells them. Returns
 *  the assignees it was returned to, and the engagements it is still to be shared with. */
export async function onEvidenceReviewed(t: WsTx, e: Evidence, decision: "Accepted" | "Rejected", note: string, ms: readonly Member[]): Promise<{ returned: string[]; toShare: string[] }> {
  const me = t.actor; const at = isoUtc(t.now); const toShare = new Set<string>(); const returned: string[] = [];
  for (const id of e.requestIds ?? []) {
    const rec = await t.get<EvidenceRequest>(ER_KIND, id); if (!rec) continue; const x = rec.data;
    if (x.status !== "Submitted" || x.submissions.at(-1)?.evidenceId !== e.id) continue;
    if (decision === "Accepted") {
      x.status = "Accepted"; x.rejection = null; x.events.push({ status: "Accepted", at, by: me.name });
      await t.update(ER_KIND, id, x, rec.version);
      // BP-013: what an engagement-level request produced is shared with its engagement now, as management shares evidence (audited there); a
      // completed engagement is locked, so nothing is added to it; one with frozen populations takes only what an auditor asked for (BP-002)
      let shared = ""; let notShared = "";
      if (x.engagementId) {
        const arec = await t.get<Audit>("audit", x.engagementId);
        const r = arec ? await addShared(t, arec, "evidence", e.id, `shared with the engagement when ${me.name} accepted it for evidence request ${id}`, erAuditorAsked(x, x.engagementId, () => false)) : "complete";
        const why = r === "full" ? "it shares the most evidence allowed" : r === "frozen" ? "its populations are frozen and no auditor asked for it" : "the engagement is complete";
        shared = r === "added" || r === "already" ? `; shared with ${x.engagementId}` : `; not shared with ${x.engagementId} (${why})`;
        if (r !== "added" && r !== "already") {
          notShared = ` It was not shared with ${x.engagementId}: ${why}.`;
          if (x.byAuditor) { // the auditor's own notice does not say why: the reviewer and whoever opened the engagement are told instead
            for (const uid of new Set([me.id, arec?.data.createdById].filter((v): v is string => !!v))) await t.notify(uid, `Evidence ${e.id} for ${x.title}, which the auditor ${x.requester} asked for, was accepted.${notShared}`, `/ws/evidence/${e.id}`);
            notShared = r === "full" ? ER_STILL_TO_SHARE : "";
          }
        }
      }
      const { names, auditors } = await askToShare(t, x, e, ms); for (const n of names) toShare.add(n); const still = (id: string) => (auditors.has(id) ? ER_STILL_TO_SHARE : "");
      await t.audit("evidence.request.accepted", `${id}: ${e.id} v${e.ver} accepted by ${me.name}; request closed${shared}`, CAT, false, { record: { kind: ER_KIND, id } });
      await t.notify(x.assigneeId, `Accepted: your evidence for ${x.title}. The request is closed.`, erPath(id));
      if (x.requesterId !== me.id) await tellRequester(t, x, `${me.name} accepted the evidence for ${x.title}. The request is closed.${notShared}${still(x.requesterId)}`, requesterPath(x));
      await tellCo(t, x, (id) => `${me.name} accepted the evidence for ${x.title}. The request is closed.${still(id)}`);
    } else {
      x.status = "Rejected"; returned.push(x.assigneeId); x.rejection = { reason: note, by: me.name, byId: me.id, at, evidenceId: e.id }; x.events.push({ status: "Rejected", at, by: me.name, note });
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.returned", `${id}: ${e.id} v${e.ver} returned to ${x.assignee} by ${me.name}: ${note}`, CAT, false, { record: { kind: ER_KIND, id } });
      await t.notify(x.assigneeId, `Returned: ${x.title} needs changes. Read the reviewer's reason, then submit again.`, erPath(id));
      if (x.requesterId !== me.id) await tellRequester(t, x, `${me.name} returned the evidence for ${x.title} to ${x.assignee}.`, requesterPath(x));
      await tellCo(t, x, `${me.name} returned the evidence for ${x.title} to ${x.assignee}.`);
    }
  }
  return { returned, toShare: [...toShare] };
}
/** Evidence a submitted request produced was deleted (the two-admin deletion): the request waits for its assignee again. */
export async function onEvidenceDeleted(t: WsTx, e: Evidence) {
  for (const id of e.requestIds ?? []) {
    const rec = await t.get<EvidenceRequest>(ER_KIND, id); if (!rec) continue; const x = rec.data;
    x.evidenceIds = x.evidenceIds.filter((v) => v !== e.id);
    if (x.status !== "Submitted" && x.status !== "Accepted") { await t.update(ER_KIND, id, x, rec.version); continue; }
    if (x.status === "Accepted") { await t.update(ER_KIND, id, x, rec.version); continue; } // closed: the deletion is in the evidence's own log
    x.status = "Open"; x.events.push({ status: "Open", at: isoUtc(t.now), by: "System", note: `Evidence ${e.id} was deleted` });
    await t.update(ER_KIND, id, x, rec.version);
    await t.audit("evidence.request.reopened", `${id}: evidence ${e.id} was deleted; waiting for ${x.assignee} again`, CAT, true, { record: { kind: ER_KIND, id } });
    await t.notify(x.assigneeId, `The evidence you submitted for ${x.title} was deleted. Upload and submit it again.`, erPath(id));
  }
}

export function evidenceRequestRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, a: Actor, w: (t: WsTx) => Promise<T>) => d.ws.tx(a, d.now(), w);
  const gate = (a: Actor) => { if (!viewRole(a.role)) refuse("Not permitted."); };

  const list = wsRoute(h, null, async (d, _r, c) => {
    gate(c.actor); await sweep(d, c.actor);
    const admin = !erCoAdminBlock(c.actor.role);
    const people = erAuditor(c.actor.role) || admin ? await peopleOf(d, c.actor) : null;
    return ok(await tx(d, c.actor, async (t) => {
      const scope = await auditorScope(t); const liveIds = await liveEngagementIds(t);
      const mine = (await t.list<EvidenceRequest>(ER_KIND)).map((x) => x.data).filter((x) => sees(c.actor, x, scope)); const files = await acceptedFilesOf(t, mine);
      return {
        requests: mine.map((x) => view(x, c.actor, files, liveIds)).reverse(),
        ...(await settingsIn(t)), filesConfigured: d.files.configured, uploadMax: uploadLimitBytes(await uploadLimitMb(t)),
        // phase 4c: an external auditor gets no member list (GET ws/members): the people they may ask, by name and reference only, while they
        // have a live engagement to ask for (nobody otherwise)
        ...(people && erAuditor(c.actor.role) ? { assignees: scope?.engagements.size ? assigneesFor(d, c.actor, people) : [] } : {}),
        // follow-up 3: for a company admin, the External Auditors who may be added to a request (member ids, as admins receive them)
        ...(people && admin ? { auditors: await eligibleAuditorsIn(t, people) } : {}),
      };
    }));
  });
  const detail = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); await sweep(d, c.actor);
    return ok(await tx(d, c.actor, async (t) => { const x = (await request(t, c.actor, id)).data; return view(x, c.actor, await acceptedFilesOf(t, [x]), await liveEngagementIds(t)); }));
  });
  const create = wsRoute(h, null, async (d, r, c) => { gate(c.actor); return createRequest(d, c.actor, r.body); });

  /** The assignee uploads one file (raw bytes): the platform's check, then the request's expected types; kept as a draft until submitted. */
  const upload = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); const me = c.actor;
    const x0 = await tx(d, me, async (t) => (await request(t, me, id)).data);
    refuse(erUploadBlock({ status: x0.status, assignee: x0.assigneeId === me.id, files: x0.drafts.length }));
    if (!d.files.configured) refuse("File storage is not configured yet. Ask the platform owner to create the evidence bucket (SUPABASE.md section 4d).");
    const name = String(r.body.name ?? "");
    const typeBad = erTypeBlock(name, x0.types);
    if (typeBad) { // recorded like any refused upload (file.refused), in its own unit of work
      await tx(d, me, (t) => t.audit("file.refused", `Evidence request ${id}: ${name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 200)}: type-not-expected (expects ${x0.types.join(", ")})`, "Security"));
      throw new WsRefused(typeBad, 422);
    }
    const acc = await acceptUpload(d, me, r, "evidence", `request ${id}`); // WS5: name, type, size, content, re-encoded pictures, malware scan
    if (erTypeBlock(acc.name, x0.types)) invalid(erTypeBlock(acc.name, x0.types)!);
    const fileId = randomUUID(); const path = `${me.tenantId}/${id}/${fileId}.${acc.ext}`;
    await d.files.put(path, acc.bytes, acc.type);
    try {
      return await tx(d, me, async (t) => {
        const rec = await request(t, me, id); const x = rec.data;
        refuse(erUploadBlock({ status: x.status, assignee: x.assigneeId === me.id, files: x.drafts.length })); // again, under the row lock
        x.drafts.push({ id: fileId, name: acc.name, size: kb(acc.bytes.length), bytes: acc.bytes.length, by: me.name, byId: me.id, at: isoUtc(t.now), path, sha256: acc.sha256, type: acc.type, scan: acc.scan });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.file.added", `${id}: ${acc.name} (${kb(acc.bytes.length)}; malware scan: ${acc.scan.status}) by ${me.name}; not submitted yet`, CAT);
        return ok({ id: fileId });
      });
    } catch (e) { await d.files.remove([path]).catch(() => undefined); throw e; }
  });
  /** The assignee discards a draft before submitting it (it never became evidence, so its bytes go). */
  const fileAction = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); const fileId = str(r.path[4], 64); const me = c.actor;
    if (r.path[5] !== "remove") return missing("Action");
    let gone = "";
    const res = await tx(d, me, async (t) => {
      const rec = await request(t, me, id); const x = rec.data;
      const f = x.drafts.find((y) => y.id === fileId && (erLibrary(me.role) || y.byId === me.id)) ?? missing("File");
      refuse(x.assigneeId === me.id ? null : "Only the person asked for this evidence can discard their files.", ["Open", "Rejected", "Overdue"].includes(x.status) ? null : `This request is ${x.status.toLowerCase()}.`);
      x.drafts = x.drafts.filter((y) => y.id !== fileId); gone = f.path;
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.file.discarded", `${id}: ${f.name} discarded by ${me.name} before it was submitted`, CAT);
      return ok();
    });
    if (gone) await d.files.remove([gone]).catch(() => undefined);
    return res;
  });

  const action = wsRoute(h, null, async (d, r, c) => {
    gate(c.actor); const id = str(r.path[2], 20); const what = r.path[3]; const me = c.actor;
    if (!["submit", "reassign", "cancel", "withdraw"].includes(what)) return missing("Action");
    const people = what === "reassign" || what === "submit" ? await peopleOf(d, me) : null;
    let late = "";
    if (what === "submit") { // frozen populations (GAP-025): a new version of evidence an engagement holds is refused, unless it was added after the freeze and returned, or never accepted (BP-002)
      const evId = await tx(d, me, async (t) => (await request(t, me, id)).data.evidenceIds.at(-1) ?? null);
      if (evId) late = await assertEvidenceOpen(d, me, evId, "new version (evidence request)");
    }
    let mails: Mail[] = []; let drop: string[] = [];
    const res = await tx(d, me, async (t) => {
      const rec = await request(t, me, id); const x = rec.data; const at = isoUtc(t.now);
      if (what === "submit") {
        refuse(erSubmitBlock({ status: x.status, assignee: x.assigneeId === me.id, files: x.drafts.length }));
        const note = txt(r.body.note, ER_NOTE_MAX);
        const files = x.drafts; x.drafts = [];
        const prev = x.evidenceIds.length ? await t.get<Evidence>("evidence", x.evidenceIds.at(-1)!) : null;
        let ev: Evidence; let evVersion = 0; let created = false; let counted = false;
        if (prev) {
          ev = prev.data; evVersion = prev.version; keepAccepted(ev);
          // the files of this request's earlier submission leave the current version and stay in its history (as WS10 keeps removed files)
          const earlier = new Set(x.submissions.flatMap((s) => s.files.map((f) => f.id)));
          const from = ev.ver;
          for (const f of ev.attachments.filter((a) => earlier.has(a.id))) (ev.retained ??= []).push({ ...f, ver: from, removedInVer: from + 1, removedAt: at, removedBy: me.name, removedById: me.id, note: `Replaced when ${id} was submitted again` });
          ev.attachments = [...ev.attachments.filter((a) => !earlier.has(a.id)), ...files];
          ev.ver = from + 1; ev.updated = at;
          ev.history.push({ ver: ev.ver, at, by: me.name, byId: me.id, note: `Submitted again for ${id}${note ? `: ${note}` : ""}` });
          if (x.controlId && !(ev.controls ?? []).includes(x.controlId)) ev.controls = [...(ev.controls ?? []), x.controlId];
          const old = ev.review.status; counted = old === "Accepted"; ev.review = { status: "Pending review" };
          if (old !== "Pending review") await t.audit("evidence.review.reset", `${ev.id} v${ev.ver}: ${old} → Pending review after a new submission for ${id}`);
        } else {
          const evId = `EV-${await t.next("evidence", 208)}`; created = true;
          ev = { id: evId, name: x.title, type: erEvidenceType(files[0].name), updated: at, by: me.name, byId: me.id, note: note || `Submitted for evidence request ${id}`, ver: 1, attachments: files,
            history: [{ ver: 1, at, by: me.name, byId: me.id, note: `Submitted for ${id}${note ? `: ${note}` : ""}` }], review: { status: "Pending review" },
            controls: x.controlId ? [x.controlId] : [], requestIds: [id] };
        }
        ev.requestIds = [...new Set([...(ev.requestIds ?? []), id])];
        // the requester reviews it unless they contributed to it (the evidence rule); a named reviewer who now is a contributor,
        // or is not an active member (suspended, BP-028), is replaced
        const contributors = new Set([ev.byId, ...ev.history.map((h) => h.byId), ...ev.attachments.map((a) => a.byId)].filter(Boolean));
        const reviewerOk = (uid: string | undefined) => !!uid && people!.has(uid) && !contributors.has(uid) && uid !== x.assigneeId && !(x.byAuditor && uid === x.requesterId) && !coOf(x, uid);
        let reviewerSet: string | null = null; let reviewerCleared = false;
        if (x.byAuditor) {
          // phase 4c (independence): an external auditor never reviews. The control's owner does when they may review evidence (a company
          // admin, owner or risk analyst, active) and are neither a contributor nor the assignee; otherwise a company admin assigns a reviewer.
          if (!reviewerOk(ev.reviewer?.userId)) {
            const ownerId = x.controlId ? (await t.get<Control>("control", x.controlId))?.data.ownerId ?? null : null;
            const owner = ownerId ? people!.get(ownerId) : undefined;
            if (owner && !evidenceReviewerRoleBlock(owner.name, owner.role) && reviewerOk(owner.id)) { ev.reviewer = { userId: owner.id, name: owner.name, at, by: me.name, byId: me.id }; reviewerSet = `${owner.name} (the owner of ${x.controlId})`; }
            else if (ev.reviewer) { delete ev.reviewer; reviewerCleared = true; }
          }
        } else if (!reviewerOk(ev.reviewer?.userId) && reviewerOk(x.requesterId)) { ev.reviewer = { userId: x.requesterId, name: x.requester, at, by: me.name, byId: me.id }; reviewerSet = `${x.requester} (the requester of ${id})`; }
        else if (ev.reviewer && !reviewerOk(ev.reviewer.userId)) { delete ev.reviewer; reviewerCleared = true; }
        if (created) {
          await t.insert("evidence", ev.id, ev);
          await t.audit("evidence.created", `${ev.id} v1 collected by ${me.name} for evidence request ${id}${ev.controls?.length ? `; supports ${ev.controls.join(", ")}` : ""}`);
        } else {
          await t.update("evidence", ev.id, ev, evVersion);
          await t.audit("evidence.version.created", `${ev.id} v${ev.ver} by ${me.name} for evidence request ${id}${late}`);
          await evidenceStopped(t, ev, [...people!.values()], { why: "has a new version that waits for review", counted }); // BP-007
        }
        for (const f of files) await t.audit("evidence.attachment.added", `${ev.id} v${ev.ver}: ${f.name} (${f.size}; malware scan: ${f.scan?.status ?? "Not scanned"}) from evidence request ${id}`, CAT, false, { record: { kind: "evidence", id: ev.id } });
        if (reviewerSet) await t.audit("evidence.reviewer.assigned", `${ev.id} v${ev.ver}: ${reviewerSet}`, CAT, false, { record: { kind: "evidence", id: ev.id } });
        if (reviewerCleared) await t.audit("evidence.reviewer.unassigned", `${ev.id} v${ev.ver}: the named reviewer may not review it now (a contributor, the assignee of ${id}, or not an active member); a company admin assigns one`, CAT, false, { record: { kind: "evidence", id: ev.id } });
        const from = x.status; x.status = "Submitted"; x.evidenceIds = [...new Set([...x.evidenceIds, ev.id])];
        x.submissions.push({ n: x.submissions.length + 1, at, by: me.name, byId: me.id, evidenceId: ev.id, ver: ev.ver, files: files.map((f) => ({ id: f.id, name: f.name })), note });
        x.events.push({ status: "Submitted", at, by: me.name, ...(note ? { note } : {}) });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.submitted", `${id}: ${from} → Submitted by ${me.name}; ${files.length} file${files.length === 1 ? "" : "s"} as ${ev.id} v${ev.ver}, waiting for review`, CAT, false, { record: { kind: ER_KIND, id } });
        // BP-013: an external auditor is told that it was answered, never the evidence's id; it is shared when a reviewer accepts it
        await tellRequester(t, x, x.byAuditor ? ER_ANSWERED_TEXT(me.name, x.title) : `${me.name} submitted evidence for ${x.title} (${ev.id}). It is waiting for review.`, x.byAuditor ? requesterPath(x) : `/ws/evidence/${ev.id}`);
        await tellCo(t, x, ER_ANSWERED_TEXT(me.name, x.title));
        if (ev.reviewer?.userId && ev.reviewer.userId !== x.requesterId) await t.notify(ev.reviewer.userId, `${me.name} submitted evidence ${ev.id} for ${x.title}. Review it.`, `/ws/evidence/${ev.id}`);
        else if (!ev.reviewer && (x.byAuditor || reviewerCleared || !people!.has(x.requesterId))) { // nobody may review it yet: every company admin is told to assign a reviewer (My Work lists it too when an auditor asked)
          for (const p of people!.values()) if (p.role === "admin") await t.notify(p.id, `Evidence ${ev.id} for ${x.title} (requested by ${x.byAuditor ? "the external auditor " : ""}${x.requester}) needs a reviewer. Assign one.`, `/ws/evidence/${ev.id}`);
        }
        return ok({ evidenceId: ev.id, ver: ev.ver });
      }
      const reason = txt(r.body.reason, 300); const rb = reasonBlock(reason);
      if (what === "withdraw") { // decision A: a co-requester leaves the request (it stays for everyone else; its due date does not change back)
        const mine = erCoRequesters(x).find((y) => y.userId === me.id);
        refuse(erWithdrawBlock({ status: x.status, coRequester: !!mine }));
        if (rb) invalid(rb);
        mine!.withdrawn = { at, reason };
        x.events.push({ status: "Withdrawn", at, by: me.name, note: reason });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.withdrawn", `${id}: ${me.name} withdrew as a co-requester; due ${x.due} kept; reason: ${reason}`, CAT, false, { record: { kind: ER_KIND, id } });
        await tellRequester(t, x, `${me.name} is no longer a co-requester of ${x.title} (${id}).`, x.byAuditor ? requesterPath(x) : erPath(id));
        await t.notify(x.assigneeId, `${me.name} no longer needs ${x.title}. The request stays open for ${x.requester}.`, erPath(id));
        return ok({ withdrawn: true });
      }
      if (what === "reassign") {
        refuse(erReassignBlock({ status: x.status, requester: x.requesterId === me.id, role: me.role }));
        if (rb) invalid(rb);
        const to = assigneeOf(d, me, people!, r.body.assigneeId) ?? invalid("Choose who should provide the evidence: an active member of your company.");
        refuse(erAssigneeBlock({ role: to.role, self: to.id === me.id, name: to.name }), to.id === x.assigneeId ? `${to.name} is already assigned.` : null);
        let due = x.due;
        if (r.body.due !== undefined && r.body.due !== "" && r.body.due !== x.due) {
          const bad = erDueBlock(r.body.due, t.now, me.tz); if (bad) invalid(bad);
          due = String(r.body.due);
        }
        const old = { id: x.assigneeId, name: x.assignee }; drop = x.drafts.map((f) => f.path);
        x.drafts = []; x.assignee = to.name; x.assigneeId = to.id;
        // a new due date takes the company's setting as it is now (phase 4c); an unchanged one keeps its deadline
        if (due !== x.due) { const dl = await deadlineIn(t, due); x.due = due; x.dueAt = dl.dueAt; x.dueTime = dl.dueTime; x.notified = { reminder: null, overdue: null }; }
        else x.notified = { ...x.notified, reminder: null }; // the new assignee gets their own reminder
        const from = x.status;
        if (x.status === "Overdue" && t.now < x.dueAt) x.status = x.rejection ? "Rejected" : "Open";
        x.events.push({ status: "Reassigned", at, by: me.name, note: `${old.name} → ${to.name}: ${reason}` });
        if (x.status !== from) x.events.push({ status: x.status, at, by: me.name });
        await t.update(ER_KIND, id, x, rec.version);
        await t.audit("evidence.request.reassigned", `${id}: ${old.name} → ${to.name} by ${me.name}; due ${x.due}; reason: ${reason}${drop.length ? `; ${drop.length} unsubmitted file(s) of ${old.name} discarded` : ""}`, CAT);
        await t.notify(old.id, `${me.name} reassigned ${x.title} to someone else. You no longer need to provide it.`);
        await t.notify(to.id, `${me.name} asked you for evidence: ${x.title}, due ${x.due}.`, erPath(id));
        await tellCo(t, x, `${me.name} reassigned ${x.title} to ${to.name}; due ${x.due}.`);
        if (to.email) mails = [{ to: to.email, stage: "assigned", title: x.title, due: x.due, path: erPath(id) }];
        return ok({ assignee: to.name, status: x.status });
      }
      // cancel: the requester; decision B: a company admin too when an external auditor asked for it and its engagement is no longer live
      const orphan = !!x.engagementId && !!x.byAuditor && x.requesterId !== me.id && !(await engagementLive(t, x.engagementId));
      refuse(erCancelBlock({ status: x.status, requester: x.requesterId === me.id, role: me.role, orphan }));
      if (rb) invalid(rb);
      const from = x.status; drop = x.drafts.map((f) => f.path); x.drafts = [];
      x.status = "Cancelled"; x.cancelled = { reason, by: me.name, byId: me.id, at }; x.events.push({ status: "Cancelled", at, by: me.name, note: reason });
      await t.update(ER_KIND, id, x, rec.version);
      await t.audit("evidence.request.cancelled", `${id}: ${from} → Cancelled by ${me.name}${orphan ? ` (company admin; engagement ${x.engagementId} no longer live)` : ""}; reason: ${reason}${drop.length ? `; ${drop.length} unsubmitted file(s) discarded` : ""}`, CAT);
      await t.notify(x.assigneeId, `${me.name} cancelled the request for ${x.title}. You no longer need to provide it.`, erPath(id));
      await tellCo(t, x, `${me.name} cancelled the request for ${x.title}.`);
      return ok({ status: "Cancelled" });
    });
    if (drop.length) await d.files.remove(drop).catch(() => undefined); // drafts never became evidence
    await sendAll(d, me.tenantId, mails, me.name, me.ip);
    return res;
  });

  /** Follow-up 3: a company admin adds an External Auditor to an open request as a co-requester (deny by default; see the header). */
  const coAdd = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; gate(me); refuse(erCoAdminBlock(me.role));
    const id = str(r.path[2], 20);
    const note = txt(r.body.note, ER_NOTE_MAX + 1); if (note.length > ER_NOTE_MAX) invalid(`A note can be at most ${ER_NOTE_MAX} characters.`);
    const people = await peopleOf(d, me);
    const who = people.get(str(r.body.auditorId, 100)) ?? invalid(ER_CO_PICK);
    let mails: Mail[] = [];
    const res = await tx(d, me, async (t) => {
      const rec = await request(t, me, id); const x = rec.data; const at = isoUtc(t.now);
      const scope = await auditorScopeOf(t, who.id); const inScope = erInScopeOf(scope, x);
      const outside = inScope ? [] : erOutsideScope(scope, x);
      const bad = erCoAddBlock({ status: x.status, name: who.name, auditor: who.role === "auditor", requester: x.requesterId === who.id, onIt: coOf(x, who.id),
        live: scope.engagements.size > 0, outside: inScope ? [] : outside.length ? outside : ["this request"] });
      if (bad) { if (!ER_LIVE.includes(x.status)) refuse(bad); invalid(bad); }
      // an entry of theirs that withdrew or was removed is reactivated (the events and the audit log keep what happened before)
      const prior = (x.coRequesters ?? []).filter((y) => y.userId === who.id).at(-1);
      const again = prior ? `; added again (${prior.removed ? "removed" : "withdrew"} earlier)` : "";
      const entry: ErCoRequester = { userId: who.id, name: who.name, at, note, due: x.due, withdrawn: null, removed: null, added: { by: me.name, byId: me.id, at } };
      x.coRequesters = prior ? (x.coRequesters ?? []).map((y) => (y === prior ? entry : y)) : [...(x.coRequesters ?? []), entry];
      x.events.push({ status: "Added", at, by: me.name, note: `${who.name} added as a co-requester${again}; due ${x.due} unchanged` });
      await t.update(ER_KIND, x.id, x, rec.version);
      await t.audit("evidence.request.coRequester.added", `${x.id}: ${who.name} (external auditor) added as a co-requester by ${me.name} (company admin)${again}; due ${x.due} unchanged${note ? "; with a note" : ""}`, CAT, false, { record: { kind: ER_KIND, id: x.id } });
      await t.notify(who.id, `${me.name} added you to the evidence request ${x.id} for ${x.title}, due ${x.due}.`, erPathFor(x.id, "auditor"));
      if (x.assigneeId !== me.id) await t.notify(x.assigneeId, `${me.name} added ${who.name} (external auditor) as a co-requester of ${x.title}.`, erPath(x.id));
      if (x.requesterId !== me.id) await tellRequester(t, x, `${me.name} added ${who.name} (external auditor) as a co-requester of your request ${x.id} for ${x.title}.`, x.byAuditor ? requesterPath(x) : erPath(x.id));
      if (who.email) mails = [{ to: who.email, stage: "co-requester-added", title: x.title, due: x.due, path: erPathFor(x.id, "auditor") }];
      return ok({ added: who.name, due: x.due });
    });
    await sendAll(d, me.tenantId, mails, me.name, me.ip);
    return res;
  });
  /** Follow-up 3: a company admin removes an auditor an admin added (by member id), with a reason: they no longer see the request. */
  const coRemove = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; gate(me); refuse(erCoAdminBlock(me.role));
    const id = str(r.path[2], 20); const uid = str(r.path[4], 100);
    const reason = txt(r.body.reason, 300);
    return tx(d, me, async (t) => {
      const rec = await request(t, me, id); const x = rec.data; const at = isoUtc(t.now);
      const co = erCoRequesters(x).find((y) => y.userId === uid) ?? missing("Co-requester");
      refuse(erCoRemoveBlock(co));
      const rb = reasonBlock(reason); if (rb) invalid(rb);
      co.removed = { by: me.name, byId: me.id, at, reason };
      x.events.push({ status: "Removed", at, by: me.name, note: `${co.name} removed as a co-requester; due ${x.due} kept: ${reason}` });
      await t.update(ER_KIND, x.id, x, rec.version);
      await t.audit("evidence.request.coRequester.removed", `${x.id}: ${co.name} (external auditor) removed as a co-requester by ${me.name} (company admin); due ${x.due} kept; reason: ${reason}`, CAT, false, { record: { kind: ER_KIND, id: x.id } });
      if (await auditorHears(t, x, co.userId)) await t.notify(co.userId, `${me.name} removed you from the evidence request ${x.id} for ${x.title}. You no longer see it.`); // no link: they cannot open it now
      if (x.assigneeId !== me.id) await t.notify(x.assigneeId, `${me.name} removed ${co.name} (external auditor) from ${x.title}.`, erPath(x.id));
      if (x.requesterId !== me.id) await tellRequester(t, x, `${me.name} removed ${co.name} (external auditor) from your request ${x.id} for ${x.title}.`, x.byAuditor ? requesterPath(x) : erPath(x.id));
      return ok({ removed: co.name });
    });
  });

  const settingsGet = wsRoute(h, null, async (d, _r, c) => { gate(c.actor); return ok(await tx(d, c.actor, settingsIn)); });
  /** A company admin changes the reminder lead time and/or when Overdue starts (phase 4c), audited with the values before and after. A new
   *  `overdueAt` applies to requests made, or whose due date changes, from now on: existing deadlines stay as they are. */
  const settingsSet = wsRoute(h, null, async (d, r, c) => {
    refuse(c.actor.role === "admin" ? null : "Only a company admin can change evidence request settings.");
    const v = r.body.reminderDays; const o = r.body.overdueAt;
    if (v === undefined && o === undefined) invalid("Choose a setting to change.");
    if (v !== undefined && (!Number.isInteger(v) || (v as number) < ER_REMINDER.min || (v as number) > ER_REMINDER.max)) invalid(`Choose from ${ER_REMINDER.min} (no reminder) to ${ER_REMINDER.max} days.`);
    const overdueAt = o === undefined ? undefined : erOverdueAtOf(o) ?? invalid(ER_OVERDUE_AT_BAD);
    return ok(await tx(d, c.actor, async (t) => {
      const rec = await t.get<ErSettings>(SETTINGS.kind, SETTINGS.id); const before = await settingsIn(t);
      const after = { reminderDays: v === undefined ? before.reminderDays : (v as number), overdueAt: overdueAt ?? before.overdueAt };
      const changes: Record<string, { from: unknown; to: unknown }> = {}; const words: string[] = [];
      if (after.reminderDays !== before.reminderDays) { changes.reminderDays = { from: before.reminderDays, to: after.reminderDays }; words.push(`Reminder before the due date: ${before.reminderDays} → ${after.reminderDays} day(s)${after.reminderDays === 0 ? " (off)" : ""}`); }
      if (after.overdueAt !== before.overdueAt) {
        changes.overdueAt = { from: before.overdueAt, to: after.overdueAt };
        words.push(`Overdue from: ${erOverdueAtText(before.overdueAt)} → ${erOverdueAtText(after.overdueAt)} (${(await companyZoneIn(t)) ?? "UTC"}; for requests made or given a new due date from now on)`);
      }
      if (!words.length) return after;
      const data: ErSettings = { ...after, changedBy: t.actor.name, changedAt: t.now };
      if (rec) await t.update(SETTINGS.kind, SETTINGS.id, data, rec.version); else await t.insert(SETTINGS.kind, SETTINGS.id, data);
      await t.audit("evidence.request.settings.changed", words.join("; "), "Security", false, { record: null, changes });
      return after;
    }));
  });

  // the upload and co-requester routes come before ":what" so that "files" or "co-requesters" is never taken for an action
  return {
    "GET ws/data/evidence-requests": list, "GET ws/evidence-requests/:id": detail, "POST ws/evidence-requests": create,
    "POST ws/evidence-requests/:id/co-requesters": coAdd, "POST ws/evidence-requests/:id/co-requesters/:ref/remove": coRemove,
    "POST ws/evidence-requests/:id/files": upload, "POST ws/evidence-requests/:id/files/:fileId/:what": fileAction, "POST ws/evidence-requests/:id/:what": action,
    "GET ws/evidence-request-settings": settingsGet, "POST ws/evidence-request-settings": settingsSet,
  };
}

/** WS4: a request's files for the viewer or a download, with the same checks as reading the request: the request must be visible to the
 *  person, and someone outside the Evidence library opens only the files they uploaded themselves (drafts, or files they submitted); an
 *  external auditor the files submitted for a request they made, while it is in their live scope. */
export const evidenceRequestFiles: FileSurfaceDef = {
  mod: ["work", "evidence"], // phase 4c: an external auditor's own requests are under Evidence
  async find(t: WsTx, a: Actor, id: string, fileId: string) {
    const rec = await request(t, a, id); const x = rec.data; const lib = erLibrary(a.role);
    const draft = x.drafts.find((f) => f.id === fileId);
    if (draft) {
      if (!lib && draft.byId !== a.id) missing("File");
      return { surface: "evidence-request", recordId: id, recordVersion: rec.version, recordLabel: "(not submitted)", fileId, name: draft.name, path: draft.path, sha256: draft.sha256, cat: CAT };
    }
    const sub = x.submissions.find((s) => s.files.some((f) => f.id === fileId));
    // an external auditor reaches only their own request in scope (request() above): the files submitted for it, never drafts
    if (!sub || (!lib && sub.byId !== a.id && !erAuditor(a.role))) missing("File");
    // BP-013: and only once a reviewer accepted them
    if (erAuditor(a.role) && !acceptedSub(await acceptedFilesOf(t, [x]), sub!)) missing("File");
    const ev = await t.get<Evidence>("evidence", sub!.evidenceId);
    const f = ev ? [...ev.data.attachments, ...(ev.data.retained ?? [])].find((y) => y.id === fileId) : undefined;
    if (!f) missing("File");
    return { surface: "evidence-request", recordId: id, recordVersion: rec.version, recordLabel: `submission ${sub!.n} (${sub!.evidenceId} v${sub!.ver})`, fileId, name: f!.name, path: f!.path, sha256: f!.sha256, cat: CAT };
  },
};
