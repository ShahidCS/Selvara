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
     own uploads; the file endpoint applies the same rule. */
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
export const erCancelBlock = (p: { status: ErStatus; requester: boolean; role: string }): string | null =>
  !p.requester ? "Only the person who requested this evidence can cancel it." : erRequestBlock(p.role)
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
