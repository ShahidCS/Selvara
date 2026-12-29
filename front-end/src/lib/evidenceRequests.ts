/* Evidence requests (WS4, phase 4): request → assign → notify → upload → review. Shared by the server (server/ws/evidenceRequests.ts, which
   decides) and the screens (which only explain a disabled button before the server is asked). Deny by default.

   - Who asks: a company admin or owner (they open Controls and Evidence and can review), or an external auditor (phase 4c, owner decision 1)
     for a control or framework requirement inside their live engagement scope only. Who answers: one active member whose role has My Work
     (admin, owner, analyst, employee); never the requester. External auditors, vendors and Trust Center visitors are never assigned.
   - Independence: an external auditor is never the reviewer of the evidence their request produces. Its reviewer is the control's owner when
     that person may review evidence and is neither a contributor nor the assignee; otherwise a company admin assigns one. An auditor sees
     only the requests they made (and the files submitted for them), while the request's control or requirement is in their live scope.
   - What it is about: a control and/or a framework requirement; a due date (today up to a year ahead); instructions (required); optionally
     the file types expected, chosen from the evidence allowlist (lib/uploadPolicy.ts).
   - Status: Open → Submitted → Accepted, or Rejected (returned to the assignee, who submits again); Cancelled by the requester; Overdue when the
     deadline has passed while the request waits for the assignee (Open or returned). The deadline is the end of the due day, or a time of day
     on it (company setting `overdueAt`, phase 4c), in the company's time zone (UTC when none is set); it is computed when the request is made
     or its due date changes, and kept on the request. Every change has a server time and an audit entry.
   - Least privilege: a person whose role lacks the Evidence library (analyst, employee) sees only requests assigned to them and only their
     own uploads; the file endpoint applies the same rule.
   - Co-requesters (phase 4c, follow-up decision A): an external auditor who asks the same person for the same evidence as an open request
     someone else made joins that request instead of being refused, when every control and requirement it names is in their live scope
     (otherwise refused without naming it). The earlier due date wins while the request waits for its assignee. A co-requester sees the
     request as its requester does (in scope only), is told on submission, return, acceptance, reassignment and cancellation, may withdraw
     themselves with a reason, and never reassigns, cancels or reviews.
   - Added by a company admin (phase 4c follow-up 3): a Company Admin (not an Owner, not an Analyst) adds an External Auditor of the company to
     an open request as a co-requester, when that person has a live engagement and every control and requirement the request names (or its
     engagement) is inside it; never the requester or someone already on it (an auditor who withdrew, or was removed, is added again). The
     due date does not change. A company admin removes an auditor an admin added, with a reason (one who joined themselves withdraws).
   - Engagement-level requests (follow-up decision B): a request tied to an audit engagement instead of a control or requirement ("Q3 board
     minutes"), by the engagement's external auditor while it is live, or by a company admin or owner for any engagement not yet complete. One
     open request per assignee, engagement and title. What is submitted is shared with the engagement. If the engagement ends, the request
     stays for its assignee and the company admins, and a company admin may cancel it. */
import { SURFACE_TYPES } from "./uploadPolicy";
import { endOfLocalDay, localDayOf, localTimeOn } from "./rulesWs";

export const ER_STATUSES = ["Open", "Submitted", "Accepted", "Rejected", "Cancelled", "Overdue"] as const;
export type ErStatus = (typeof ER_STATUSES)[number];
/** Waiting for the assignee: they may upload and submit. */
export const ER_WAITING: readonly ErStatus[] = ["Open", "Rejected", "Overdue"];
/** Not finished: the requester may cancel. */
export const ER_LIVE: readonly ErStatus[] = ["Open", "Submitted", "Rejected", "Overdue"];
export const ER_REQUESTER_ROLES = ["admin", "owner", "auditor"] as const;
export const ER_ASSIGNEE_ROLES = ["admin", "owner", "analyst", "employee"] as const;
/** The Evidence library: every request and every file of it. */
export const ER_LIBRARY_ROLES = ["admin", "owner"] as const;
/** Who may open the request pages at all (the assignee roles, and an external auditor for the requests they made); anyone else is refused. */
export const ER_VIEW_ROLES = [...ER_ASSIGNEE_ROLES, "auditor"] as const;
export const ER_INSTRUCTIONS = { min: 10, max: 2000 } as const;
export const ER_NOTE_MAX = 500;
export const ER_DUE_MAX_DAYS = 365;
export const ER_FILES_MAX = 20;
/** Reminder before the due date, in days (company setting; 0 switches it off). */
export const ER_REMINDER = { default: 2, min: 0, max: 14 } as const;
export const ER_ID = /^ER-\d{1,7}$/;
/** When a request becomes Overdue (company setting): at the end of the due day, or at a time of day on it ("HH:MM", 24-hour). */
export const ER_OVERDUE_AT = { default: "end-of-day" } as const;
export type ErOverdueAt = "end-of-day" | `${number}:${number}`;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The setting as given, or null when it is not "end-of-day" or a valid time of day from 00:00 to 23:59. */
export const erOverdueAtOf = (v: unknown): ErOverdueAt | null => (v === "end-of-day" ? "end-of-day" : typeof v === "string" && HHMM.test(v) ? (v as ErOverdueAt) : null);
export const ER_OVERDUE_AT_BAD = "Choose the end of the due day, or a time of day from 00:00 to 23:59 (24-hour, HH:MM).";
/** The stored setting, or the default (end of the due day). */
export const erOverdueAt = (v: unknown): ErOverdueAt => erOverdueAtOf(v) ?? ER_OVERDUE_AT.default;
export const erOverdueAtText = (v: ErOverdueAt) => (v === "end-of-day" ? "the end of the due day" : `${v} on the due day`);

const base = (role: string) => role.replace(/\d+$/, "");
const has = (list: readonly string[], role: string) => list.includes(base(role));
export const erLibrary = (role: string) => has(ER_LIBRARY_ROLES, role);
export const erAuditor = (role: string) => base(role) === "auditor";
export const erRequestBlock = (role: string): string | null =>
  has(ER_REQUESTER_ROLES, role) ? null : "Not permitted: requesting evidence requires a company admin, an owner or an external auditor.";
/** An external auditor asks only within a live engagement (none: refused). */
export const ER_NO_ENGAGEMENT = "External auditors request evidence only within a live engagement. Ask the company to grant you access to one.";
/** Whether a request's control and requirement are inside an auditor's live scope: each one it names must be (deny by default). */
export function erInScope(s: { controls: ReadonlySet<string>; frameworks: ReadonlySet<string> }, x: { controlId?: string | null; fw?: string | null }): boolean {
  if (!x.controlId && !x.fw) return false;
  return (!x.controlId || s.controls.has(x.controlId)) && (!x.fw || s.frameworks.has(x.fw));
}
/** Follow-up decision B: the same check for any request. One tied to an engagement is in scope while that engagement is live for the auditor;
 *  one about a control or requirement as erInScope. Deny by default (no engagement set given: out of scope). */
export function erInScopeOf(s: { controls: ReadonlySet<string>; frameworks: ReadonlySet<string>; engagements?: ReadonlySet<string> }, x: { controlId?: string | null; fw?: string | null; engagementId?: string | null }): boolean {
  if (x.engagementId) return !x.controlId && !x.fw && !!s.engagements?.has(x.engagementId);
  return erInScope(s, x);
}

/* ---------- co-requesters (follow-up decision A) ---------- */
export interface ErCoRequester { userId: string; name: string; at: string; /** their instructions, shown to the assignee and requesters */ note: string; /** the due date they asked for */ due: string; withdrawn?: { at: string; reason: string } | null;
  /** follow-up 3: a company admin added them (the note is the admin's; `due` is the request's due date then) */ added?: { by: string; byId: string; at: string } | null;
  /** follow-up 3: a company admin removed them, with a reason */ removed?: { by: string; byId: string; at: string; reason: string } | null }
/** The co-requesters still on the request (one who withdrew or was removed is kept for the record, not counted). */
export const erCoRequesters = <T extends { withdrawn?: unknown; removed?: unknown }>(x: { coRequesters?: T[] | null }): T[] => (x.coRequesters ?? []).filter((c) => !c.withdrawn && !c.removed);
/** BP-002: whether an external auditor asked for this request's evidence for the engagement, so it may be shared after the populations are
 *  frozen. Asked for: they made the request, or joined it themselves (never one a company admin added). An engagement-level request counts for
 *  its own engagement only; any other, when one of those auditors is assigned to the engagement (`assigned`). A cancelled request never counts. */
export function erAuditorAsked<C extends { name: string; userId?: string; withdrawn?: unknown; removed?: unknown; added?: unknown }>(
  x: { status: ErStatus; byAuditor?: boolean; requester: string; requesterId?: string; engagementId?: string | null; coRequesters?: C[] | null }, engagementId: string, assigned: (who: { id?: string; name: string }) => boolean): boolean {
  if (x.status === "Cancelled") return false;
  const who = [...(x.byAuditor ? [{ id: x.requesterId, name: x.requester }] : []), ...erCoRequesters(x).filter((c) => !c.added).map((c) => ({ id: c.userId, name: c.name }))];
  return x.engagementId ? x.engagementId === engagementId && who.length > 0 : who.some(assigned);
}
/* Evidence accepted for an auditor's request on a control or requirement is shared with the engagement by the company, not by itself (owner
   decision 2026-12-29): the company admins and whoever created the engagement are asked to, and the auditor learns only that it is still to come. */
export const ER_STILL_TO_SHARE = " The company still has to share it with the engagement before you can record a verdict.";
export const erShareText = (e: { id: string }, x: { title: string }, who: string, engagement: string): string =>
  `Evidence ${e.id} for ${x.title}, which the auditor ${who} asked for, was accepted. Share it with ${engagement} so that they can record a verdict.`;
/** What the person who accepted it learns of that: the engagements by name when their role may share it, only that others were asked when not. */
export interface ShareNext { toShare?: string[]; shareAsked?: true }
export const erShareFor = (engagements: string[], mayShare: boolean): ShareNext => (!engagements.length ? {} : mayShare ? { toShare: engagements } : { shareAsked: true });
/** What they read at once: they get no notice of their own decision. */
export const erShareNext = (x: ShareNext | null | undefined): string =>
  x?.toShare?.length ? `. An auditor asked for it: share it with ${x.toShare.join(" and ")} on the engagement's page` : x?.shareAsked ? ". An auditor asked for it: the Company Admins were asked to share it" : "";
/** The auditors who asked for it (made the request, joined it or were added to it) and are in this engagement, while the engagement may still
 *  take it: once its populations are frozen, only when one of them asked themselves. */
export function erWaitingAuditors<C extends { name: string; userId?: string; withdrawn?: unknown; removed?: unknown; added?: unknown }>(
  x: { status: ErStatus; byAuditor?: boolean; requester: string; requesterId?: string; engagementId?: string | null; coRequesters?: C[] | null }, a: { id: string; frozen: boolean }, assigned: (who: { id?: string; name: string }) => boolean): { id?: string; name: string }[] {
  if (x.engagementId || (a.frozen && !erAuditorAsked(x, a.id, assigned))) return [];
  return [...(x.byAuditor ? [{ id: x.requesterId, name: x.requester }] : []), ...erCoRequesters(x).map((c) => ({ id: c.userId, name: c.name }))].filter(assigned);
}
/** An auditor's duplicate when the open request names something outside their scope: refused without naming it (deny by default). */
export const ER_JOIN_HIDDEN = "This person already has an open request for this evidence. Ask a company admin to add you to it.";
/** An auditor's duplicate of a request they already made or joined: it is theirs to see, so it is named and linked. */
export const erAlreadyYoursBlock = (id: string) => `You already requested this evidence: ${id} (${erPathFor(id, "auditor")}).`;
/** Whether a co-requester's due date replaces the request's: earlier, and the request still waits for its assignee (never once submitted). */
export const erEarlierDue = (x: { status: ErStatus; due: string }, due: string): boolean => ER_WAITING.includes(x.status) && due < x.due;
/* follow-up 3: a company admin adds an External Auditor as a co-requester, or removes one an admin added */
/** Only a Company Admin (not an Owner, not an Analyst, never the auditor) adds or removes an auditor co-requester (deny by default). */
export const erCoAdminBlock = (role: string): string | null => (base(role) === "admin" ? null : "Only a company admin can add an external auditor to an evidence request, or remove one.");
export const ER_CO_PICK = "Choose an external auditor of your company.";
/** What a request names that is outside an auditor's live scope, in words (empty: all of it is inside). Deny by default: a request that names
 *  nothing, or an engagement together with a control or requirement, is outside. Agrees with erInScopeOf. */
export function erOutsideScope(s: { controls: ReadonlySet<string>; frameworks: ReadonlySet<string>; engagements?: ReadonlySet<string> },
  x: { controlId?: string | null; fw?: string | null; ref?: string | null; engagementId?: string | null }): string[] {
  if (x.engagementId) return erInScopeOf(s, x) ? [] : [`engagement ${x.engagementId}`];
  if (!x.controlId && !x.fw) return ["this request"];
  return [...(x.controlId && !s.controls.has(x.controlId) ? [`control ${x.controlId}`] : []), ...(x.fw && !s.frameworks.has(x.fw) ? [`requirement ${x.ref ? `${x.ref} ` : ""}(${x.fw})`] : [])];
}
/** Why this person cannot be added to the request as a co-requester (null: they can). `outside`: what the request names outside their live
 *  scope (erOutsideScope). The order: the request, the person's role, already on it, a live engagement, the scope. */
export function erCoAddBlock(p: { status: ErStatus; name: string; auditor: boolean; requester: boolean; onIt: boolean; live: boolean; outside: string[] }): string | null {
  if (!ER_LIVE.includes(p.status)) return `This request is already ${p.status.toLowerCase()}.`;
  if (!p.auditor) return `${p.name} is not an external auditor: only an external auditor can be added as a co-requester.`;
  if (p.requester) return `${p.name} made this request.`;
  if (p.onIt) return `${p.name} is already a co-requester of this request.`;
  if (!p.live) return `${p.name} has no live engagement. Grant them auditor access to an engagement first.`;
  return p.outside.length ? `${p.outside.join(" and ")} ${p.outside.length === 1 ? "is" : "are"} outside ${p.name}'s live engagement scope. Share it with their engagement first.` : null;
}
/** Why a company admin cannot remove this co-requester: one who joined by themselves withdraws (only an entry an admin added is removed). */
export const erCoRemoveBlock = (c: { name: string; added?: unknown }): string | null =>
  c.added ? null : `${c.name} joined this request themselves: only they can withdraw from it.`;
export const erWithdrawBlock = (p: { status: ErStatus; coRequester: boolean }): string | null =>
  !p.coRequester ? "Only a co-requester can withdraw from this request." : ER_LIVE.includes(p.status) ? null : `This request is already ${p.status.toLowerCase()}.`;

/* ---------- engagement-level requests (follow-up decision B) ---------- */
export const ER_TITLE = { min: 3, max: 160 } as const;
export function erTitleBlock(v: string): string | null {
  const n = v.trim().length;
  return n < ER_TITLE.min ? `Give the request a title (at least ${ER_TITLE.min} characters), for example "Q3 board minutes".` : n > ER_TITLE.max ? `A title can be at most ${ER_TITLE.max} characters.` : null;
}
/** Titles compared for the one-open-request rule: trimmed, inner spaces collapsed, case-insensitive. */
export const erSameTitle = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
/** Whether two requests ask for the same evidence (the one-open-request rule): the same engagement and title, or the same control (or, with
 *  no control, the same requirement). An engagement-level request never matches one about a control or requirement. */
export function erSameTarget(x: { controlId: string | null; fw: string | null; ref: string | null; engagementId?: string | null; title: string },
  n: { controlId: string | null; fw: string | null; ref: string | null; engagementId?: string | null; title: string }): boolean {
  if (x.engagementId || n.engagementId) return x.engagementId === n.engagementId && erSameTitle(x.title, n.title);
  return x.controlId === n.controlId && (n.controlId ? true : x.fw === n.fw && x.ref === n.ref);
}
export const ER_ENGAGEMENT_DONE = "This engagement is complete and locked.";
export const erAssigneeBlock = (p: { role: string; self: boolean; name: string }): string | null =>
  p.self ? "Choose someone other than yourself: an evidence request asks another person for evidence."
    : has(ER_ASSIGNEE_ROLES, p.role) ? null : `${p.name} cannot be asked for evidence: only company admins, owners, risk analysts and employees can.`;

/** The expected file types: extensions from the evidence allowlist only, without repeats. Unknown ones are refused (null: refused). */
export function erTypesOf(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.map((x) => String(x).trim().toLowerCase().replace(/^\./, "")))].filter(Boolean);
  return out.every((x) => SURFACE_TYPES.evidence.includes(x)) && out.length <= SURFACE_TYPES.evidence.length ? out : null;
}
/** BP-013: what an external auditor who asked is told, and sees, until the evidence is accepted. */
export const ER_ANSWERED_TEXT = (by: string, title: string) => `${by} answered the request for ${title}. The company is reviewing the evidence; you see it once it is accepted.`;
export const ER_UNDER_REVIEW = "The request was answered. The company is reviewing the evidence; it appears here once it is accepted.";
export const ER_TYPES_BAD = `Choose expected file types from the allowed list: ${SURFACE_TYPES.evidence.join(", ")}.`;
/** A file name against the request's expected types (none set: any type the evidence allowlist accepts). */
export function erTypeBlock(name: string, types: readonly string[]): string | null {
  if (!types.length) return null;
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name || ""); const ext = m ? m[1].toLowerCase() : "";
  return types.includes(ext) || (ext === "jpeg" && types.includes("jpg")) || (ext === "jpg" && types.includes("jpeg")) ? null : `This request expects ${types.join(", ")} files.`;
}

/** A due date: YYYY-MM-DD, from today (in the viewer's zone) to a year ahead. */
export function erDueBlock(due: unknown, nowMs: number, tz?: string): string | null {
  const s = String(due ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z")) || new Date(s + "T00:00:00Z").toISOString().slice(0, 10) !== s) return "Choose a due date.";
  if (s < localDayOf(nowMs, tz)) return "The due date cannot be in the past.";
  if (Date.parse(s + "T00:00:00Z") > nowMs + ER_DUE_MAX_DAYS * 86_400_000) return "The due date can be at most a year ahead.";
  return null;
}
export function erInstructionsBlock(v: string): string | null {
  const n = v.trim().length;
  return n < ER_INSTRUCTIONS.min ? `Instructions are required (at least ${ER_INSTRUCTIONS.min} characters).` : n > ER_INSTRUCTIONS.max ? `Instructions can be at most ${ER_INSTRUCTIONS.max} characters.` : null;
}
export const erReminderDays = (v: unknown): number => (Number.isInteger(v) && (v as number) >= ER_REMINDER.min && (v as number) <= ER_REMINDER.max ? (v as number) : ER_REMINDER.default);

/** The request's title (the only content its emails carry besides the due date and the link). */
export function erTitle(p: { controlId?: string | null; controlTitle?: string | null; fw?: string | null; ref?: string | null; fwName?: string | null }): string {
  if (p.controlId) return `Evidence for ${p.controlId}${p.controlTitle ? ` ${p.controlTitle}` : ""}`.slice(0, 160);
  return `Evidence for ${p.fwName || p.fw} ${p.ref}`.slice(0, 160);
}

/** The UTC instant a request becomes Overdue: the end of the due day, or the set time of day on it, in the zone (UTC when none). */
export function erDueAt(day: string, at: ErOverdueAt, tz?: string): number {
  if (at === "end-of-day") return endOfLocalDay(day, tz);
  return localTimeOn(day, at, tz);
}
/** A refusal when that deadline has already passed (a due date of today with a time of day already gone). */
export const erDeadlineBlock = (dueAt: number, nowMs: number): string | null => (nowMs >= dueAt ? "That deadline has already passed today. Choose a later due date." : null);
/** The status the request has now: one waiting for its assignee becomes Overdue once its deadline (`dueAt`) has passed. */
export function erStatusNow(r: { status: ErStatus; dueAt: number }, nowMs: number): ErStatus {
  return (r.status === "Open" || r.status === "Rejected") && nowMs >= r.dueAt ? "Overdue" : r.status;
}
/** Whether the reminder is due now (waiting for the assignee, within `days` of the due time, not yet sent for this due date). */
export function erReminderNow(r: { status: ErStatus; dueAt: number; notified?: { reminder?: number | null } }, nowMs: number, days: number): boolean {
  return days > 0 && (r.status === "Open" || r.status === "Rejected") && !r.notified?.reminder && nowMs < r.dueAt && nowMs >= r.dueAt - days * 86_400_000;
}

export const erSubmitBlock = (p: { status: ErStatus; assignee: boolean; files: number }): string | null =>
  !p.assignee ? "Only the person asked for this evidence can submit it."
    : !ER_WAITING.includes(p.status) ? (p.status === "Submitted" ? "Already submitted: it is waiting for review." : `This request is ${p.status.toLowerCase()}.`)
      : p.files < 1 ? "Upload at least one file first." : null;
export const erUploadBlock = (p: { status: ErStatus; assignee: boolean; files: number }): string | null =>
  !p.assignee ? "Only the person asked for this evidence can upload files to it."
    : !ER_WAITING.includes(p.status) ? (p.status === "Submitted" ? "Already submitted: it is waiting for review." : `This request is ${p.status.toLowerCase()}.`)
      : p.files >= ER_FILES_MAX ? `At most ${ER_FILES_MAX} files per request.` : null;
export const erReassignBlock = (p: { status: ErStatus; requester: boolean; role: string }): string | null =>
  !p.requester ? "Only the person who requested this evidence can reassign it." : erRequestBlock(p.role)
    || (ER_WAITING.includes(p.status) ? null : p.status === "Submitted" ? "Submitted evidence is waiting for review: accept or return it first." : `This request is ${p.status.toLowerCase()}.`);
/** `orphan`: an external auditor's engagement-level request whose engagement is no longer live: a company admin may cancel it too (follow-up
 *  decision B). */
export const erCancelBlock = (p: { status: ErStatus; requester: boolean; role: string; orphan?: boolean }): string | null =>
  !p.requester && !(p.orphan && base(p.role) === "admin") ? (p.orphan ? "Only the requester or a company admin can cancel this request." : "Only the person who requested this evidence can cancel it.") : erRequestBlock(p.role)
    || (ER_LIVE.includes(p.status) ? null : `This request is already ${p.status.toLowerCase()}.`);
/** The reviewer of evidence a request produced is never the request's assignee (on top of the evidence's own contributor rule). */
export const erReviewerBlock = (requestId: string) => `Segregation of duties: you are the assignee of evidence request ${requestId}, so you cannot review its evidence.`;

/** Evidence type from the first file submitted. */
export function erEvidenceType(name: string): "Screenshot" | "PDF" | "CSV" | "Record" {
  const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? "").toLowerCase();
  return ext === "pdf" ? "PDF" : ext === "csv" ? "CSV" : ["png", "jpg", "jpeg"].includes(ext) ? "Screenshot" : "Record";
}
/** The page of a request (notices link to it): under My Work, or under Evidence for an external auditor (who has no My Work). */
export const erPath = (id: string) => `/ws/work/${id}`;
export const erPathFor = (id: string, role: string) => (erAuditor(role) ? `/ws/evidence/${id}` : erPath(id));
/** The refusal of a second open request for the same person and control or requirement: names and links the open one. */
export const erDuplicateBlock = (name: string, id: string, role: string) => `${name} already has an open request for this evidence: ${id} (${erPathFor(id, role)}).`;
