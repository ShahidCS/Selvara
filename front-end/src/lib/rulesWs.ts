/* Shared workspace-module rules (production programme; decision D3 extended to every module). Pure functions with no imports from the browser
 * state: the server calls them to enforce, the demonstration's services call them to explain (disabled buttons) and to refuse. One rule, two
 * callers, no drift. The caller decides who the person is: the server by user id, the demonstration by name. Messages are the ones people see.
 * Contract: docs/security/SOD_MATRIX.md; inventory: docs/architecture/inventory/. */
import type { OwnerAccept } from "./governance";
import { INCIDENT_APPROVALS, incidentRequestPath } from "./incidentKinds";

/** "Not permitted: <what> requires admin or owner." when `role` (a base role) is not one of `bases`. */
export const roleBlock = (role: string, what: string, ...bases: string[]): string | null =>
  bases.includes(role) ? null : `Not permitted: ${what} requires ${bases.join(" or ")}.`;
/** A trimmed text of at least `min` characters, or the message. */
export const textBlock = (v: unknown, min: number, what = "A reason"): string | null =>
  String(v ?? "").trim().length >= min ? null : `${what} of at least ${min} characters is required.`;
export const isoDayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/* EDGE-16: time is stored in UTC; "today" is each viewer's own calendar day. The browser sends its IANA time zone (X-Time-Zone); the server
   accepts only a zone the runtime knows, else uses UTC. A date someone picks for an expiry means the end of that day where they are, kept as
   a UTC instant, so every check afterwards compares instants and no one's clock or header can stretch it. */
/** A valid IANA time zone, or undefined. */
export function validTimeZone(tz: unknown): string | undefined {
  const s = String(tz ?? "").trim(); if (!s || s.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(s)) return undefined;
  try { new Intl.DateTimeFormat("en", { timeZone: s }); return s; } catch { return undefined; }
}
/** The calendar day (YYYY-MM-DD) of an instant in a time zone (UTC when none). */
export const localDayOf = (ms: number, tz?: string): string =>
  tz ? new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms) : isoDayOf(ms);
/** How far the zone's wall clock is ahead of UTC at an instant (ms). */
function offsetAt(ms: number, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(ms).filter((x) => x.type !== "literal").map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
/** The UTC instant at which a calendar day ends in a time zone (the first moment of the next day there). */
export function endOfLocalDay(day: string, tz?: string): number {
  const next = Date.parse(day + "T00:00:00Z") + 86_400_000; if (!tz) return next;
  let at = next - offsetAt(next, tz); at = next - offsetAt(at, tz); return at;
}
/** The UTC instant of a wall-clock time ("HH:MM") on a calendar day in a time zone (UTC when none). A time skipped by a daylight-saving
 *  change resolves to the same wall-clock reading just after it; of a time that comes twice, the first counts (a deadline never ends later than it reads). */
export function localTimeOn(day: string, hhmm: string, tz?: string): number {
  const wall = Date.parse(`${day}T${hhmm}:00Z`); if (!tz) return wall;
  const twice = [wall - offsetAt(wall - 86_400_000, tz), wall - offsetAt(wall + 86_400_000, tz)].filter((at) => at + offsetAt(at, tz) === wall); if (twice.length) return Math.min(...twice);
  let at = wall - offsetAt(wall, tz); at = wall - offsetAt(at, tz); return at;
}

/* ---------- frameworks ---------- */
/** Framework administration (scope, snooze, add, requirement mapping and applicability): company admin or owner. */
export const fwAdminBlock = (role: string): string | null => (["admin", "owner", "super"].includes(role) ? null : "Only a company admin or control owner can change requirement mappings or applicability.");
export const FW_NA_MIN = 15;
export const fwNaBlock = (reason: string): string | null =>
  reason.trim().length >= FW_NA_MIN ? null : "Justify why it does not apply (at least 15 characters); auditors review this.";
export const FW_KINDS = ["Standard", "Framework", "Regulation"] as const;
export const FW_MAX_LINES = 300;
/** A record's title or name (a control, risk, issue, policy, vendor, audit, test, AI system, evidence item, questionnaire, contract, access
 *  review, framework, Trust Center document): short enough to read whole in the record's header (two lines) and in a register row. A new
 *  title, or one that is being changed, is refused when longer; a longer title already on a record stays until someone changes it (`prev`),
 *  so the record's other fields can still be edited. Imported and library text is kept as it came. */
export const RECORD_TITLE_MAX = 80;
export const recordTitleBlock = (what: string, title: string, prev?: string | null): string | null => {
  const t = title.trim(); return t.length > RECORD_TITLE_MAX && t !== (prev ?? "").trim() ? `${what}: ${RECORD_TITLE_MAX} characters at most (this one has ${t.length}).` : null;
};
export const CONTROL_TITLE_MAX = RECORD_TITLE_MAX;
export const controlTitleBlock = (title: string): string | null => (!title.trim() ? "Control title is required." : recordTitleBlock("Control title", title));
/** The id a new framework gets: the template's id, or custom- and a slug of its short name. */
export const fwIdFor = (short: string, template?: string | null) => template || "custom-" + short.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export function fwAddBlock(f: { short: string; exists: boolean; lines: string[] }): string | null {
  if (!f.short.trim()) return "Give the framework a short name.";
  if (f.exists) return "That framework is already in the library.";
  if (!f.lines.length) return "Add at least one requirement, one per line.";
  if (f.lines.length > FW_MAX_LINES) return `At most ${FW_MAX_LINES} requirements.`;
  return null;
}

/* ---------- controls and tests ---------- */
export const CONTROL_STATUSES = ["Pass", "Needs evidence", "Fail"] as const;
export const TEST_RESULTS = ["Pass", "Fail", "Needs data"] as const;
export const manageControlsBlock = (role: string) => roleBlock(role, "changing controls", "admin", "owner");
/** GAP-007: an integration's automated test (id AT-...) is recorded only by its sync and leaves only with its integration: the server refuses
 *  recording a result or deactivating it by hand, and the test page disables both with the same words. */
export const isIntegrationTest = (id: string): boolean => id.startsWith("AT-");
export const INTEGRATION_RESULT_BLOCK = "This test is recorded by its integration. Sync it in Integrations instead.";
export const INTEGRATION_DEACTIVATE_BLOCK = "This test belongs to an integration. Disconnect the integration, or unlink the test from controls in Integrations.";
/** GAP-022: what reading a stored risk register snapshot is called in the refusal; Company Admins only, in Risk and through Audits alike. */
export const SNAPSHOT_READ = "reading a register snapshot";
/* GAP-071: a Company Admin shares one period of the company audit log with an engagement; its External Auditor reads the entries made in it,
   only while their access is live. The server checks every rule again. */
/** What sharing the log is called in the refusal: Company Admins only (they read the log; an Owner manages engagements but does not). */
export const LOG_SHARE = "sharing the audit log with an engagement";
/** Why anyone but the engagement's auditor is refused the engagement's shared log (Company Admins read the whole log in Audit Logs). */
export const LOG_READ_AUDITOR_ONLY = "Only the engagement's External Auditor reads the audit log shared with it. Company Admins read the whole log in Audit Logs.";
/** The longest period one engagement may be given, in calendar days (3 years). */
export const LOG_PERIOD_MAX_DAYS = 1096;
const realDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && isoDayOf(Date.parse(d + "T00:00:00Z")) === d;
/** Why a period of the log cannot be shared (`today`: the sharer's own calendar day), or null. Days are "YYYY-MM-DD", both included. */
export function logPeriodBlock(from: string, to: string, today: string): string | null {
  if (!realDay(from) || !realDay(to)) return "Choose the first and last day of the period.";
  if (from > to) return "The period's first day must be on or before its last day.";
  if (from > today) return "The period must start on or before today.";
  if ((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000 + 1 > LOG_PERIOD_MAX_DAYS) return "Choose a period of at most 3 years.";
  return null;
}
/** Whether an audit log entry names an engagement other than `id` (an External Auditor never sees another engagement, so such entries are
 *  left out of what they read). Engagement ids are "AUD-" and a number. */
export const namesOtherEngagement = (text: string, id: string): boolean => (text.match(/\bAUD-\d+\b/g) ?? []).some((x) => x !== id);
/* Owner decision 2026-12-06 (item 8): an engagement has one lead External Auditor (the member auditor access is granted to) and may have more
   assigned auditors, members with the Auditor role, all inside the engagement's one access window. While access is live any of them sees the
   engagement and what is shared with it, raises information requests and evidence requests and drafts findings. Closing an information
   request and the engagement report stay with the lead; completing the engagement stays with management. Belonging to the audit firm grants
   nothing: only an assignment does. The server checks every rule again. */
/** The most auditors assigned to one engagement besides its lead. */
export const AUDIT_TEAM_MAX = 20;
/** Why any role but an assigned External Auditor is refused the auditor's own actions. */
export const AUDITOR_ACTS_ONLY = "Only an external auditor assigned to the engagement raises information requests and drafts findings.";
/** Why an External Auditor is refused an engagement they are not assigned to (the demonstration; the server answers "not found"). */
export const AUDITOR_NOT_ASSIGNED = "You are not assigned to this engagement.";
/** The auditor actions only the engagement's lead takes, as the refusal says them. */
export const AUDIT_LEAD_ONLY = { closeIr: "closes information requests", report: "generates the engagement report" } as const;
export type AuditLeadAction = keyof typeof AUDIT_LEAD_ONLY;
/** Why an assigned auditor who is not the lead is refused a lead-only action (`lead`: the lead's name, when known). */
export const leadOnlyBlock = (what: AuditLeadAction, lead: string): string => `Only the engagement's lead auditor${lead ? ` (${lead})` : ""} ${AUDIT_LEAD_ONLY[what]}.`;
/** Why this person cannot be assigned to the engagement now, or null. `accessLive`: the engagement's access is granted and live; `auditor`:
 *  an active member with the Auditor role; `lead`: they are its lead already; `assigned`: assigned already; `count`: auditors assigned now. */
export function assignAuditorBlock(x: { accessLive: boolean; auditor: boolean; name: string; lead: boolean; assigned: boolean; count: number }): string | null {
  if (!x.accessLive) return "Grant auditor access first: assigned auditors share the engagement's access window.";
  if (!x.auditor) return "Choose a member with the Auditor role. Invite them in Team & Rules first.";
  if (x.lead) return `${x.name} is the engagement's lead auditor.`;
  if (x.assigned) return `${x.name} is already assigned to this engagement.`;
  if (x.count >= AUDIT_TEAM_MAX) return `At most ${AUDIT_TEAM_MAX} auditors can be assigned to one engagement besides its lead.`;
  return null;
}
/** Why the lead cannot be removed on their own: their access is the engagement's. */
export const AUDIT_REMOVE_LEAD = "The lead auditor's access is the engagement's access. Revoke auditor access to end it for everyone.";
/* ---------- phase 4e: audit engagement period, type, verdicts and test records (review section 1.1 item 7, gaps M1, M2, M3) ---------- */
/** An engagement's type: a point-in-time design review (Type I) or an observation period (Type II); Internal for an internal audit. */
export const AUDIT_TYPES = ["Type I", "Type II", "Internal"] as const;
export type AuditType = (typeof AUDIT_TYPES)[number];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOk = (v: string) => ISO_DAY.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
export const AUDIT_PERIOD_MIN_DAYS = 90, AUDIT_PERIOD_MAX_DAYS = 366;
/** Why this type and period cannot be set, or null: Type I is one day (as of); Type II covers 90 to 366 days; Internal any period up to a year. */
export function auditPeriodBlock(type: unknown, from: string, to: string): string | null {
  if (!(AUDIT_TYPES as readonly unknown[]).includes(type)) return "Choose Type I, Type II or Internal.";
  if (!dayOk(from) || !dayOk(to)) return "Enter the period as two valid dates.";
  if (to < from) return "The period ends on or after the day it starts.";
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (type === "Type I" && from !== to) return "A Type I engagement is as of one day: the period starts and ends on it.";
  if (type === "Type II" && (days < AUDIT_PERIOD_MIN_DAYS || days > AUDIT_PERIOD_MAX_DAYS)) return `A Type II observation period covers ${AUDIT_PERIOD_MIN_DAYS} to ${AUDIT_PERIOD_MAX_DAYS} days.`;
  if (days > AUDIT_PERIOD_MAX_DAYS) return `An engagement period covers at most ${AUDIT_PERIOD_MAX_DAYS} days.`;
  return null;
}
export const auditPeriodText = (type: string, from: string, to: string) => (type === "Type I" ? `${type}, as of ${from}` : `${type}, ${from} to ${to}`);
/** An external auditor's verdict on a piece of evidence shared with their engagement. */
export const EVIDENCE_VERDICTS = ["Sufficient", "Insufficient"] as const;
export const ENGAGEMENT_TEST_RESULTS = ["Pass", "Exception"] as const;
export const ENGAGEMENT_SAMPLE_MAX = 250, ENGAGEMENT_POPULATION_MAX = 1_000_000;
/** The sample a seed picks: `n` distinct item numbers from 1 to `population`, in ascending order. The same seed always picks the same items,
 *  so a reviewer can re-perform the selection (mulberry32 over the seed's first 8 hex digits). */
export function pickSample(seed: string, population: number, n: number): number[] {
  let x = parseInt(seed.slice(0, 8), 16) >>> 0;
  const next = () => { x = (x + 0x6d2b79f5) >>> 0; let t = x; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = new Set<number>(); const want = Math.min(n, population);
  while (out.size < want) out.add(1 + Math.floor(next() * population));
  return [...out].sort((a, b) => a - b);
}
/* A control test has two steps (owner decision 2026-12-29): the auditor draws the sample, which is stored, then records the result for those
   items. A stored sample is drawn again only with a written reason, which the audit log keeps with both seeds, and never once a result is recorded. */
/** Why a sample cannot be drawn, or null. */
export function engagementSampleBlock(x: { procedure: string; population: unknown; sample: unknown }): string | null {
  if (x.procedure.trim().length < 10) return "Describe the test procedure (at least 10 characters).";
  const p = Number(x.population), n = Number(x.sample);
  if (!Number.isInteger(p) || p < 1 || p > ENGAGEMENT_POPULATION_MAX) return `The population is a whole number from 1 to ${ENGAGEMENT_POPULATION_MAX.toLocaleString("en")}.`;
  if (!Number.isInteger(n) || n < 1 || n > Math.min(p, ENGAGEMENT_SAMPLE_MAX)) return `The sample is a whole number from 1 to the population (at most ${ENGAGEMENT_SAMPLE_MAX}).`;
  return null;
}
/** Why a result cannot be recorded, or null. */
export function engagementResultBlock(x: { result: unknown; note: string }): string | null {
  if (!(ENGAGEMENT_TEST_RESULTS as readonly unknown[]).includes(x.result)) return "Choose Pass or Exception.";
  if (x.result === "Exception" && x.note.trim().length < 10) return "Describe the exception (at least 10 characters).";
  return null;
}
/** What the reason for drawing a stored sample again is called in its refusal (at least 10 characters). */
export const REDRAW_REASON = "A reason for drawing the sample again";
export const DRAW_FIRST = "Draw the sample first, then record the result for the items it picked. If this page does not offer that, reload it.";
export const TEST_RESULT_RECORDED = "The result of this test is recorded, so its sample stays as it is. Draw a sample for a new test instead.";
export const SAMPLE_CHANGED = "The sample was drawn again since you opened it. Open the test again and record the result for the items it lists now.";
export const testWorkBlock = (by: string) => `Only ${by || "the auditor who drew the sample"} or the engagement's lead auditor can do this.`;
/** `by`: the auditor whose test it is, when the next step is not the reader's own ("" when it is). */
export const sampleDrawnBlock = (id: string, by = "") => `${id} already has a sample for this control and procedure. ${by ? `${by} or the engagement's lead auditor records its result or draws it again.` : "Record its result, or draw it again with a reason."}`;
/** Whether two procedures are the same but for case and spacing. */
export const sameProcedure = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");
/** Why removing someone who is not assigned (any more) is refused. */
export const AUDIT_REMOVE_NOT_ASSIGNED = "This auditor is not assigned to this engagement.";
/** What the reason for removing an assigned auditor is called in its refusal (at least 10 characters). */
export const AUDIT_REMOVE_REASON = "A reason for removing the auditor";
export const runTestsBlock = (role: string) => roleBlock(role, "running tests", "admin", "owner", "analyst");
export const ticketBlock = (role: string) => roleBlock(role, "creating tickets", "admin", "owner", "analyst");
export const attestBlock = (role: string, isOwner: boolean, owner: string) =>
  roleBlock(role, "attesting a control", "admin", "owner") || (isOwner ? null : `Only the control owner (${owner}) can attest.`);
/** Controls with linked automated tests take their status from the tests; a manual override is blocked (use an exception instead). */
export function setStatusBlock(role: string, isOwner: boolean, owner: string, linkedTests: number): string | null {
  if (linkedTests) return `Status follows ${linkedTests} automated test${linkedTests > 1 ? "s" : ""}; it cannot be overridden manually. Request an exception with a compensating control instead.`;
  return roleBlock(role, "changing control status", "admin", "owner") || (isOwner ? null : `Only the control owner (${owner}) can change the status.`);
}
/** GAP-091 (owner-approved): a manual Pass needs something independent of the owner: at least one evidence item linked to the control and
 *  accepted by someone other than the control owner. Without it the owner may set Needs evidence or Fail, not Pass. */
export const PASS_EVIDENCE_BLOCK = "Pass needs at least one evidence item with a file, linked to this control and accepted by someone other than the control owner. Link the evidence to the control (Evidence › Edit) and have it reviewed, or set Needs evidence or Fail.";
export const passEvidenceBlock = (status: string, independent: number): string | null => (status === "Pass" && independent < 1 ? PASS_EVIDENCE_BLOCK : null);
/** GAP-009: what a Pass without tests means, as the rule above enforces it (a test-driven Pass needs no evidence; the control page says so). */
export const PASS_MANUAL_NOTE = "Set to Pass by hand: that needs at least one evidence item with a file, linked to this control and accepted by someone other than its owner.";
/** The evidence that supports a manual Pass of `controlId`: linked to it and accepted, by a reviewer who is not the control's owner. */
export function independentEvidence<T extends { controls?: unknown; review?: { status?: string }; validUntil?: string }>(items: readonly T[], controlId: string, reviewerIsOwner: (e: T) => boolean, today?: string): T[] {
  return items.filter((e) => Array.isArray(e.controls) && e.controls.includes(controlId) && e.review?.status === "Accepted" && !reviewerIsOwner(e) && !evidenceExpired(e, today));
}
/** Phase 4c (review item 2, O11): accepted evidence counts until the end of its `validUntil` day (UTC). Without a day it has not been dated
 *  yet (the scheduler's job 3 dates it from its acceptance). */
export const evidenceExpired = (e: { validUntil?: string }, today?: string): boolean => !!today && !!e.validUntil && e.validUntil < today;

/** BP-016: the evidence that may support a new Pass: an item without a file supports none (a Pass set before keeps what it rests on). */
export const withFile = <T extends { attachments?: unknown[] }>(items: readonly T[]): T[] => items.filter((e) => !!e.attachments?.length);

/* ---------- phase 4c: manual test results, frequency (review section 1.1 items 2 and 6) ---------- */
/** How often a test is due. "On demand" has no next-due date. */
export const TEST_FREQUENCIES = ["On demand", "Weekly", "Monthly", "Quarterly", "Semi-annually", "Annually"] as const;
export type TestFrequency = (typeof TEST_FREQUENCIES)[number];
const FREQ_MONTHS: Partial<Record<TestFrequency, number>> = { Monthly: 1, Quarterly: 3, "Semi-annually": 6, Annually: 12 };
export const isTestFrequency = (v: unknown): v is TestFrequency => (TEST_FREQUENCIES as readonly unknown[]).includes(v);
/** The next due day after a result recorded on `fromDay`, or undefined for On demand. */
export function nextDueOf(freq: TestFrequency, fromDay: string): string | undefined {
  if (freq === "Weekly") return isoDayOf(Date.parse(`${fromDay}T00:00:00Z`) + 7 * 86_400_000);
  const m = FREQ_MONTHS[freq]; return m ? addMonthsIso(fromDay, m) : undefined;
}
/** A test's due state on `today`: Overdue past its next-due day, Due on it, else null. */
export const testDueState = (t: { nextDue?: string }, today: string): "Overdue" | "Due" | null =>
  !t.nextDue ? null : t.nextDue < today ? "Overdue" : t.nextDue === today ? "Due" : null;
/** BP-004 (owner decision): days past its next-due day for which a manual Pass still counts; after them the test needs data. */
export const TEST_PASS_GRACE_DAYS = 14;
/** The last day a manual Pass counts without a new result, or undefined when the test has no next-due day. */
export const testPassUntil = (t: { nextDue?: string }): string | undefined => (t.nextDue ? addDaysIso(t.nextDue, TEST_PASS_GRACE_DAYS) : undefined);
/** Whether a manual test's Pass has lapsed on `today`: only a Pass, never a Fail (which stays a Fail) or an integration's test. */
export const testPassLapsed = (t: { id: string; result: string; nextDue?: string }, today: string): boolean => {
  const until = testPassUntil(t); return t.result === "Pass" && !isIntegrationTest(t.id) && !!until && until < today;
};
export const POPULATION_MAX = 10_000_000;
/** The population and sample of a manual test: whole numbers, 1 ≤ sample ≤ population. Both or neither; `required` asks for both. */
export function sampleBlock(population: unknown, sample: unknown, required: boolean): string | null {
  const given = (v: unknown) => v !== undefined && v !== null && v !== "";
  if (!given(population) && !given(sample)) return required ? "Enter the population tested and the sample size (Team & Rules › Governance requires a sample)." : null;
  const p = Number(population), n = Number(sample);
  if (!Number.isInteger(p) || p < 1 || p > POPULATION_MAX) return `The population is a whole number from 1 to ${POPULATION_MAX.toLocaleString("en")}.`;
  if (!Number.isInteger(n) || n < 1 || n > p) return "The sample is a whole number from 1 to the population.";
  return null;
}
export const TEST_EVIDENCE_BLOCK = "A Pass names the evidence it rests on: an accepted, unexpired evidence item with a file, linked to a control this test covers, accepted by someone other than you.";
/** BP-015: nothing is recorded on a test while every control it covers is archived. */
export const TEST_ARCHIVED_BLOCK = "Every control this test covers is archived. Restore one first.";
export const TEST_SIGNOFF_SELF = "Segregation of duties: you recorded this result, so someone else signs it off.";
/** Why this person may not sign off (or return) a Pass that waits on a test, or null. `isTester`: they recorded it; `owned`: the controls it
 *  covers that they own. The decision, My Work and the reminders read this one rule. */
export const testSignoffBlock = (role: string, isTester: boolean, owned: readonly string[]): string | null => runTestsBlock(role) ?? (isTester ? TEST_SIGNOFF_SELF
  : owned.length ? `Segregation of duties: you own ${owned.join(", ")}, which this test covers, so someone else signs its result off.` : null);
/** The end of a lapsed Pass's note while a newer Pass waits for sign-off (server/controlJobs.ts); when that one is returned, the note asks for a test. */
export const passWaitsNote = (day: string): string => `A Pass recorded on ${day} waits for sign-off.`;
export const passReturnedNote = (note: string): string => note.replace(/A Pass recorded on \S+ waits for sign-off\.$/, "Test again.");
/** What the people who may sign it off are told when a Pass is recorded, and again while it waits (one notice for all that wait for them). */
export const testSignoffAskText = (by: string, id: string, name: string): string => `${by} recorded a Pass on test ${id} ${name.slice(0, 80)}; it needs someone else's sign-off. Confirm or return it.`;
export const testSignoffWaitsText = (list: readonly { id: string; name: string; by: string; on: string; due?: string }[]): string =>
  list.length === 1 ? `Test ${list[0].id} ${list[0].name.slice(0, 80)}: a Pass recorded on ${list[0].on} by ${list[0].by} waits for sign-off${list[0].due ? `, and the test was due ${list[0].due}` : ""}. Confirm or return it.`
    : `${list.length} test Passes wait for your sign-off: ${nameList(list.map((x) => x.id))}. Confirm or return each one.`;
/** What the company admins are told when nobody who may sign those Passes off is an active member. */
export const testSignoffNobodyText = (list: readonly { id: string }[]): string =>
  `${list.length === 1 ? `A Pass on test ${list[0].id} waits` : `Passes on ${list.length} tests wait`} for sign-off and nobody can give it: it needs an active Company Admin, Process Owner or Risk Analyst who did not record it and owns no control it covers${list.length === 1 ? "" : ` (${nameList(list.map((x) => x.id))})`}. Resume or invite one.`;
export const testSignedOffText = (by: string, id: string, name: string): string => `${by} signed off your Pass on test ${id} ${name.slice(0, 80)}. It counts now.`;
export const requestExceptionBlock = (role: string) => roleBlock(role, "requesting an exception", "admin", "owner");
export const EXCEPTION_TTL_H = 24 * 14;
export const EXCEPTION_MAX_DAYS = 366;
/** The request's own details: reason, compensating control, an expiry in the future and at most 12 months away. */
export function exceptionInputBlock(x: { reason: string; compensating: string; expires: string }, nowMs: number, tz?: string): string | null {
  return textBlock(x.reason, 10) || textBlock(x.compensating, 20, "A compensating-control note")
    || (!/^\d{4}-\d{2}-\d{2}$/.test(x.expires) || Number.isNaN(Date.parse(x.expires + "T00:00:00Z")) ? "Enter a valid expiry date." : null)
    || (x.expires <= localDayOf(nowMs, tz) ? "The expiry must be in the future." : null)
    || (Date.parse(x.expires + "T00:00:00Z") > nowMs + EXCEPTION_MAX_DAYS * 86400_000 ? "An exception can last at most 12 months." : null);
}
export type ExceptionState = "Pending" | "Active" | "Expired" | "Rejected";
/** An exception's state from its request's status and its expiry date. */
export function exceptionStateOf(approvalStatus: string | null | undefined, expires: string, today: string, at?: { now: number; expiresAt?: number }): ExceptionState {
  if (!approvalStatus || approvalStatus === "Rejected" || approvalStatus === "Withdrawn") return "Rejected";
  // EDGE-16: an exception made with a time zone ends at a UTC instant; older ones end with their date in UTC
  const over = at?.expiresAt ? at.now >= at.expiresAt : expires < today;
  if (approvalStatus === "Pending") return over ? "Expired" : "Pending";
  if (approvalStatus === "Expired") return "Expired";
  return over ? "Expired" : "Active";
}
export function decideExceptionBlock(state: ExceptionState, role: string, isRequesterOrOwner: boolean): string | null {
  if (state !== "Pending") return "This request is no longer pending.";
  return roleBlock(role, "approving an exception", "admin", "owner") || (isRequesterOrOwner ? "Segregation of duties: the requester and the control owner cannot approve the exception." : null);
}
/** BP-005: the owner of a control never unlinks a check from it (it could be the one that fails it). Unlinking needs a reason too. */
export const unlinkCheckBlock = (ownsControl: boolean, controlId: string): string | null =>
  ownsControl ? `Segregation of duties: you own ${controlId}, so another admin must unlink a check from it.` : null;
/** BP-005: disconnecting an integration takes its checks off every control they cover, so an owner of one of those (`owned`) never does it. */
export const disconnectOwnerBlock = (owned: readonly string[]): string | null =>
  owned.length ? `Segregation of duties: you own ${owned.slice(0, 5).join(", ")}${owned.length > 5 ? ` and ${owned.length - 5} more` : ""}, which this integration's checks cover, so another admin must disconnect it.` : null;
export const UNLINK_CHECK_REASON = "A reason for unlinking the check";
/** A control's status from its linked tests: any failure fails it, all passing passes it, otherwise it needs evidence. */
export const statusFromTests = (results: string[]): string | null =>
  !results.length ? null : results.some((r) => r === "Fail") ? "Fail" : results.every((r) => r === "Pass") ? "Pass" : "Needs evidence";

/** Who manages an engagement: its request list, what it shares and its stages. */
export const manageAuditBlock = (role: string) => roleBlock(role, "managing an audit", "admin", "owner");
/** The refusal of an item of a request list asked from an auditor: the company provides what the audit asks for. */
export const AUDIT_ITEM_AUDITOR = "Choose someone in the company: an External Auditor does not provide what the audit asks for.";
/* ---------- an audit's request list (owner decision of 2026-12-29: a clear notice and a task, no linked evidence request) ---------- */
/** What the person an item is asked from is told: what to send and to whom. */
export const auditItemText = (by: string, audit: string, item: string): string => `${by} asked you for audit evidence (${audit.slice(0, 80)}): ${item.slice(0, 120)}. Send it to ${by}, who records it as received.`;
/** Their task in My Work until the item is received. `by`: who asked, while they can record it as received (absent on older items); `mine`: they asked it of themselves. */
export const auditItemTask = (p: { id: string; item: string; by?: string }, audit: { name: string }, mine: boolean): { title: string; detail: string } => ({
  title: mine ? `Collect for the audit: ${p.item}` : `Send to ${p.by ?? "a Company Admin or Process Owner"}: ${p.item}`,
  detail: `${p.id}, ${audit.name}. ${mine ? "Record it as received on the engagement." : "They record it as received."}`,
});
/* ---------- BP-014: control owners are told ---------- */
const nameList = (ids: readonly string[]) => (ids.length <= 5 ? ids.join(", ") : `${ids.slice(0, 5).join(", ")} and ${ids.length - 5} more`);
/** The last sentence for an owner whose role does not open Controls: no page to open, so whom to ask. */
const askControls = (n: number, what?: string) => ` Your role does not open Controls: ask a Company Admin or Process Owner ${what ?? `to look into ${n === 1 ? "it" : "them"}`}.`;
/** What an owner is told when controls of theirs move to Fail (one notice for all that failed together). `opens`: whether their role opens Controls. */
export const controlsFailedText = (list: readonly { id: string; title: string }[], opens = true): string =>
  list.length === 1 ? `Control ${list[0].id} ${list[0].title.slice(0, 80)}, which you own, now fails.${opens ? " Open it to see which test failed." : askControls(1)}`
    : `${list.length} controls you own now fail: ${nameList(list.map((c) => c.id))}.${opens ? " Open each one to see which test failed." : askControls(list.length)}`;
/** What the company admins are told instead when that owner is not an active member (suspended, or gone): the owner cannot read a notice. */
export const controlsFailedAdminText = (list: readonly { id: string; title: string }[], owner: string): string =>
  list.length === 1 ? `Control ${list[0].id} ${list[0].title.slice(0, 80)} now fails, and its owner, ${owner}, is not an active member now. Open it to see which test failed.`
    : `${list.length} controls now fail, and their owner, ${owner}, is not an active member now: ${nameList(list.map((c) => c.id))}. Open each one to see which test failed.`;
/* ---------- a control's last check goes (owner decision 2026-12-29) ---------- */
/** Why a Pass lost its last check: how it went. The audit entry and the owner's notice say it. */
export const LAST_CHECK = { unlinked: "its last check was unlinked", disconnected: "its last check was removed when its integration was disconnected", deactivated: "its last test was deactivated" } as const;
/** What the dialogs that take a check off a control say beforehand. */
export const LAST_CHECK_RULE = "A control that passes and is left with no other test falls to Needs evidence, unless accepted evidence that is still valid and that someone other than its owner accepted supports it. Its owner is told.";
/** What the owner of a control is told when it is restored (`fell`: nothing supports its Pass any more). */
export const controlRestoredText = (c: { id: string; title: string }, fell: boolean): string =>
  `Control ${c.id} ${c.title.slice(0, 80)}, which you own, was restored.${fell ? " No check or accepted evidence supports its Pass now, so it moved to Needs evidence." : ""}`;
/** What an owner is told when a Pass of theirs falls to Needs evidence for that reason (one notice for all that fell together). */
export const controlsUnbackedText = (list: readonly { id: string; title: string }[], why: string, opens = true): string =>
  `${list.length === 1 ? `Control ${list[0].id} ${list[0].title.slice(0, 80)}, which you own, moved from Pass to Needs evidence: ${why}` : `${list.length} controls you own moved from Pass to Needs evidence: ${nameList(list.map((c) => c.id))}. For each, ${why}`}.${opens ? " Link another check, or add evidence and have someone other than you accept it." : askControls(list.length)}`;
/** What the company admins are told instead when that owner is not an active member. */
export const controlsUnbackedAdminText = (list: readonly { id: string; title: string }[], owner: string, why: string): string =>
  `${list.length === 1 ? `Control ${list[0].id} ${list[0].title.slice(0, 80)} moved from Pass to Needs evidence: ${why}. Its` : `${list.length} controls moved from Pass to Needs evidence: ${nameList(list.map((c) => c.id))}. For each, ${why}. Their`} owner, ${owner}, is not an active member now. Link another check, or have evidence added and accepted by someone other than its owner.`;
/** What an owner is told when accepted evidence stopped counting and controls of theirs left Pass (one notice for all that fell together). */
export const controlsLostText = (list: readonly { id: string; title: string; why: string }[], opens = true): string =>
  list.length === 1 ? `Control ${list[0].id} ${list[0].title.slice(0, 80)}, which you own, moved from Pass to Needs evidence: ${list[0].why}.${opens ? " Open it to see what it needs." : askControls(1, "what it needs")}`
    : `${list.length} controls you own moved from Pass to Needs evidence, because evidence they rested on no longer counts: ${nameList(list.map((c) => c.id))}.${opens ? " Open each one to see what it needs." : askControls(list.length, "what each needs")}`;
export const controlsLostAdminText = (list: readonly { id: string; title: string; why: string }[], owner: string): string =>
  `${list.length === 1 ? `Control ${list[0].id} ${list[0].title.slice(0, 80)} moved from Pass to Needs evidence: ${list[0].why}. Its` : `${list.length} controls moved from Pass to Needs evidence, because evidence they rested on no longer counts: ${nameList(list.map((c) => c.id))}. Their`} owner, ${owner}, is not an active member now. Open ${list.length === 1 ? "it" : "each one"} to see what it needs.`;
/** The refusal of a Critical vendor gate request that nobody could approve. */
/** The same for a tier change, a certificate waiver and a Critical vendor request, which an assessor may approve. */
export const VENDOR_ASK_NOBODY = "Nobody could approve this: it needs an active admin or owner other than you who did not request or add this vendor. Resume or invite one first.";
export const VENDOR_GATE_NOBODY = "Nobody could approve this: it needs an active admin or owner other than you who did not request, add or assess this vendor. Resume or invite one first.";
/** The refusal when some people could approve a request, but fewer than it needs (none at all: the kind's own words). `leads`: a programme request on
 *  the Regulated plan, which a Company Admin decides only with the Compliance Lead duty (lib/duties.ts deciderBase). */
export const fewApproversText = (needs: number, left: number, leads = false): string =>
  `This needs approval from ${needs} other people, and only ${left} active ${left === 1 ? "person" : "people"} could approve it now. ${leads ? "Invite or resume a Process Owner, or give a colleague who is not a Risk Analyst the Compliance Lead duty in Team & Rules › Duties, or" : "Resume or invite an admin or owner first, or"} ask for fewer approvers.`;
export const controlsInheritedText = (from: string, n: number) => `You are now the owner of ${n} control${n === 1 ? "" : "s"} that ${from} owned.`;
export const controlOwnerGainedText = (by: string, c: { id: string; title: string }) => `${by} made you the owner of control ${c.id} ${c.title.slice(0, 80)}.`;
export const controlOwnerLostText = (by: string, c: { id: string; title: string }, to: string) => `${by} made ${to} the owner of control ${c.id} ${c.title.slice(0, 80)}. You no longer own it.`;

/* ---------- BP-015: archive, restore and delete a control ---------- */
/** An archived control leaves every list, count, coverage, report and reminder; it stays readable with its history until it is restored. */
export interface ControlArchived { at: string; by: string; byId: string; reason: string }
export const CONTROL_RESTORE = "control.restore"; export const CONTROL_RESTORE_TTL_H = 24 * 14;
export const CONTROL_ARCHIVE_REASON = "A reason for archiving the control", CONTROL_RESTORE_REASON = "A reason for restoring the control", CONTROL_DELETE_REASON = "A reason for deleting the control";
/** What names a control: shown before it is archived, and what stops its deletion. */
export interface ControlUse { requirements: string[]; risks: string[]; policies: string[]; tests: string[]; evidence: string[]; audits: string[]; issues: string[]; /** evidence requests about it, whatever became of them */ requests: string[] }
export const CONTROL_USE_LABELS: Readonly<Record<keyof ControlUse, string>> = { requirements: "Requirements", risks: "Risks", policies: "Policies", tests: "Tests", evidence: "Evidence", audits: "Audits", issues: "Issues", requests: "Evidence requests" };
export const controlUseText = (u: ControlUse): string =>
  (Object.keys(CONTROL_USE_LABELS) as (keyof ControlUse)[]).filter((k) => u[k].length).map((k) => `${CONTROL_USE_LABELS[k].toLowerCase()} ${u[k].length}`).join(", ") || "nothing";
/** Why nothing on an archived control can change, and nothing new names it (null when it is in use). */
export const archivedControlBlock = (c: { id: string; archived?: unknown }): string | null => (c.archived ? `Control ${c.id} is archived. Restore it first.` : null);
/** Why the control cannot be archived now, or null. `open`: the requests about it that wait for someone, by id or name. */
export function archiveControlBlock(x: { id: string; archived: boolean; open: readonly string[] }): string | null {
  if (x.archived) return `Control ${x.id} is already archived.`;
  return x.open.length ? `Control ${x.id} cannot be archived while a request about it is open: ${nameList(x.open)}. Decide, close or cancel it first.` : null;
}
/** Why the control cannot be deleted, or null: only a custom control created by mistake, that nothing ever named, is. `ever`: evidence, a test,
 *  an exception or an audit was on it at any time. `restoring`: a request to restore it waits, and would be left without its control. */
export function deleteControlBlock(x: { id: string; library: boolean; ever: boolean; use: ControlUse; restoring?: boolean }): string | null {
  if (x.library) return `Control ${x.id} came from the library, so it is archived, not deleted.`;
  const used = controlUseText(x.use);
  if (used !== "nothing") return `Control ${x.id} cannot be deleted: it is linked to ${used}. Archive it instead.`;
  if (x.ever) return `Control ${x.id} cannot be deleted: evidence, a test, an exception, an attestation or an audit was recorded on it. Archive it instead.`;
  return x.restoring ? `Control ${x.id} cannot be deleted while a request to restore it waits for approval. Reject or withdraw that request first.` : null;
}

/* ---------- evidence ---------- */
export const EVIDENCE_TYPES = ["Screenshot", "PDF", "Report", "Record", "CSV"] as const;
/** Gap G4 (review section 13.2, "Validity per evidence type"): what the evidence is, as against its file format (`type`). Each kind has its own
 *  validity setting. Evidence with no kind (everything before G4) is a configuration screenshot when its type is Screenshot, otherwise Other,
 *  which is how its validity was read before. */
export const EVIDENCE_KINDS = [
  { id: "pentest", label: "Penetration test", setting: "evidence.validityMonths.pentest" },
  { id: "certification", label: "SOC or ISO report", setting: "evidence.validityMonths.certification" },
  { id: "access-review", label: "Access review", setting: "evidence.validityMonths.accessReview" },
  { id: "configuration", label: "Configuration screenshot", setting: "evidence.screenshotValidityMonths" },
  { id: "other", label: "Other", setting: "evidence.validityMonths" },
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]["id"];
export const isEvidenceKind = (x: unknown): x is EvidenceKind => EVIDENCE_KINDS.some((k) => k.id === x);
export const evidenceKindOf = (e: { kind?: string | null; type?: string | null }): EvidenceKind =>
  isEvidenceKind(e.kind) ? e.kind : e.type === "Screenshot" ? "configuration" : "other";
export const evidenceKindLabel = (e: { kind?: string | null; type?: string | null }): string => EVIDENCE_KINDS.find((k) => k.id === evidenceKindOf(e))!.label;
export const evidenceWriteBlock = (role: string) => roleBlock(role, "changing evidence", "admin", "owner", "analyst");
/** Who reviews evidence (accepts or rejects it, or is named its reviewer): a Company Admin, an Owner or a Risk Analyst (GAP-013, owner decision 13:
 *  analysts review evidence and open the Evidence module; admins keep reviewing). External auditors never review (phase 4c). */
export const EVIDENCE_REVIEWER_ROLES = ["admin", "owner", "analyst"] as const;
/** The people a reviewer picker offers, in words. */
export const EVIDENCE_REVIEWERS_TEXT = "a company admin, owner or risk analyst";
/** Why `name` (base role `role`) cannot be named an evidence reviewer, or null. */
export const evidenceReviewerRoleBlock = (name: string, role: string): string | null =>
  (EVIDENCE_REVIEWER_ROLES as readonly string[]).includes(role) ? null : `${name} cannot review evidence: only company admins, owners and risk analysts do.`;
/** Accepting or rejecting: not once accepted, a reviewer role, and never the collector or anyone who versioned or attached to it. */
export function evidenceReviewBlock(status: string, role: string, isContributor: boolean): string | null {
  if (status === "Accepted") return "Already accepted.";
  return roleBlock(role, "reviewing evidence", ...EVIDENCE_REVIEWER_ROLES) || (isContributor ? "Segregation of duties: the collector or a contributor cannot accept their own evidence." : null);
}
/** A legal hold on control evidence (Team & Rules › Data retention) stops every deletion of it, files included (SOD_MATRIX section 14). */
export const EVIDENCE_HOLD_BLOCK = "Control evidence is under a legal hold: nothing of it can be deleted until the hold is released (Team & Rules › Data retention).";
/** Removing one file from an evidence item (WS10, phase 3b): an evidence writer. Nothing is destroyed: the removal makes a new version without
 *  the file, which goes back to review (its author cannot accept it), and the file stays in the version history; so neither acceptance nor a
 *  legal hold stops it. Destroying a file needs the two-admin deletion (which a legal hold stops), or the retention purge. */
export function evidenceFileRemoveBlock(role: string): string | null {
  return evidenceWriteBlock(role);
}
/** WS10: the note required when a file is removed from evidence (the new version's reason), in characters. */
export const EVIDENCE_REMOVE_NOTE = { min: 10, max: 300 } as const;
export const EVIDENCE_DELETE_TTL_H = 72;
/** GAP-090 (owner-approved): why a deletion is asked. Evidence younger than the company's retention period for control evidence is deleted only
 *  when it went in by mistake: asked within EVIDENCE_ERROR_DAYS of its upload, as uploaded in error or as data that must not be kept. */
export const EVIDENCE_DELETE_REASONS: Record<string, string> = {
  retention: "Retention period over",
  error: "Uploaded in error",
  unlawful: "Contains data that must not be kept",
};
export const EVIDENCE_ERROR_DAYS = 30;
export const evidenceDeleteReason = (v: unknown): string => (typeof v === "string" && v in EVIDENCE_DELETE_REASONS ? v : "retention");
/** The retention rule for deleting one evidence item: refused (with the day it becomes deletable), allowed, or allowed as the uploaded-by-mistake
 *  exception (audited as evidence.deleted.uploaded_in_error). `uploaded` is the item's first day (YYYY-MM-DD), `asked` the day the deletion was
 *  requested, `today` the day it is checked (request or approval), `months` the company's period for control evidence. */
export function evidenceRetentionBlock(x: { uploaded: string; asked: string; today: string; months: number; reason: string }): { block: string | null; exception: boolean; deletableFrom: string } {
  const deletableFrom = addMonthsIso(x.uploaded, x.months);
  if (x.today >= deletableFrom) return { block: null, exception: false, deletableFrom };
  const errorUntil = addDaysIso(x.uploaded, EVIDENCE_ERROR_DAYS);
  const mistake = x.reason === "error" || x.reason === "unlawful";
  if (mistake && x.asked <= errorUntil) return { block: null, exception: true, deletableFrom };
  const kept = `Control evidence is kept for ${x.months} months: this item can be deleted from ${deletableFrom}.`;
  return { block: mistake
    ? `${kept} The exception for an item uploaded by mistake applies only when deletion is requested within ${EVIDENCE_ERROR_DAYS} days of upload (until ${errorUntil}).`
    : `${kept} An item uploaded by mistake can be deleted earlier if deletion is requested within ${EVIDENCE_ERROR_DAYS} days of upload (until ${errorUntil}), as "${EVIDENCE_DELETE_REASONS.error}" or "${EVIDENCE_DELETE_REASONS.unlawful}".`, exception: false, deletableFrom };
}
const addDaysIso = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
export const evidenceRequestDeleteBlock = (role: string, pending: boolean) =>
  roleBlock(role, "requesting evidence deletion", "admin") || (pending ? "A deletion request is already pending." : null);
export function evidenceDecideDeleteBlock(pending: boolean, role: string, isRequester: boolean): string | null {
  if (!pending) return "No pending deletion request.";
  return roleBlock(role, "approving evidence deletion", "admin") || (isRequester ? "Segregation of duties: the requesting admin cannot approve the deletion." : null);
}
/** Evidence files: which types and how big are the platform's upload policy (lib/uploadPolicy.ts, WS5); this is how many per item. */
export const EVIDENCE_FILES_PER_ITEM = 20;

/* ---------- policies (group 2) ---------- */
export const POLICY_CYCLES = [6, 12, 24] as const;
export const POLICY_EMERGENCY_DAYS = 5;
export const POLICY_EFFECTIVE_MAX_DAYS = 90;
/* Owner decision 2026-12-06 (item 7): policy approvals go through the approvals queue (one inbox, the same expiry and segregation-of-duties
   checks); the version record keeps the outcome. Submitting a version opens one request of this kind addressed to the named approver. */
export const POLICY_APPROVE_KIND = "policy.approve";
/** The default policy approval window: the approvals queue's standard expiry (the engine's default in lib/approvals.ts `requestApproval`,
 *  and SOD_MATRIX section 1.7). Owner decision 2026-12-06 (evening, "make it configurable"): a company admin may choose a longer window
 *  (POLICY_WINDOW_*); a request keeps the expiry it was opened with. */
export const POLICY_APPROVE_TTL_H = 24;
/** The request's title, as the inbox and the audit log show it. */
export const policyApproveTitle = (name: string, ver: string) => `Approve policy: ${name.slice(0, 160)} v${ver}`;

/* Owner decision 2026-12-06 (evening): the policy approval window is a company setting (Team & Rules › Policy approvals). Whole hours from
   24 to 336 (14 days); 24 by default. Only a company admin changes it. A shorter window applies at once; a longer one keeps an unreviewed
   request open longer (a weaker control), so a different company admin approves it through the four-eyes requests (one waiting at a time).
   A change applies to requests opened from then on: an open request keeps the expiry it was opened with. Server and demonstration alike. */
export const POLICY_WINDOW_MIN_H = POLICY_APPROVE_TTL_H;
export const POLICY_WINDOW_MAX_H = 336;
/** The common choices the screen offers: 24 hours, 48 hours, 72 hours, 7 days, 14 days. */
export const POLICY_WINDOW_CHOICES = [24, 48, 72, 168, 336] as const;
/** The four-eyes request that lengthens the window (a different company admin approves it). */
export const POLICY_WINDOW_KIND = "policy.window.lengthen";
/** How long a request to lengthen the window waits for the second company admin (as the other Team & Rules requests). */
export const POLICY_WINDOW_REQUEST_TTL_H = 72;
export const POLICY_WINDOW_BAD = `Choose whole hours from ${POLICY_WINDOW_MIN_H} to ${POLICY_WINDOW_MAX_H} (14 days).`;
export const POLICY_WINDOW_ADMIN_ONLY = "Only a company admin can change the policy approval window.";
export const POLICY_WINDOW_WAITING = "A request to lengthen the policy approval window is already waiting. Withdraw it or wait for the decision.";
export const POLICY_WINDOW_NO_SECOND = "No other company admin can approve this. Invite a second company admin first.";
/** A window as people read it: whole weeks and days from 7 days up ("7 days", "14 days"), hours below or between ("48 hours", "100 hours"). */
export const policyWindowText = (h: number): string => (h >= 168 && h % 24 === 0 ? `${h / 24} days` : `${h} hour${h === 1 ? "" : "s"}`);
/** Why a requested window is refused (null: whole hours from 24 to 336). */
export const policyWindowBlock = (v: unknown): string | null =>
  typeof v === "number" && Number.isInteger(v) && v >= POLICY_WINDOW_MIN_H && v <= POLICY_WINDOW_MAX_H ? null : POLICY_WINDOW_BAD;
/** The window as stored, read: a valid value, else the default (deny by default: never longer than asked for). */
export const policyWindowOf = (v: unknown): number => (policyWindowBlock(v) ? POLICY_APPROVE_TTL_H : (v as number));
/** The four-eyes request's title. */
export const policyWindowTitle = (from: number, to: number) => `Lengthen the policy approval window: ${policyWindowText(from)} → ${policyWindowText(to)}`;
/** The window a request was opened with, in hours (its own expiry: a later change of the setting does not move it): the one recorded on the
 *  request when it was opened, else the time from its opening to its expiry (requests opened before the window was a setting: 24 hours). */
export const requestWindowH = (a: { createdAt: number; expiresAt: number; payload?: Record<string, unknown> }): number => {
  const h = a.payload?.windowH;
  return typeof h === "number" && Number.isInteger(h) && h > 0 ? h : Math.max(1, Math.round((a.expiresAt - a.createdAt) / 3_600_000));
};
/** A decision on a review whose request ran out (the version returns to draft for its owner), in the window the request was opened with. */
export const policyReviewExpired = (hours: number = POLICY_APPROVE_TTL_H) =>
  `The review request expired: it was not decided within ${policyWindowText(hours)}. The version returns to draft; its owner submits it again.`;
/** What the change log and the owner's notice say when a review request runs out. */
export const policyReviewExpiredText = (approver: string, hours: number = POLICY_APPROVE_TTL_H) =>
  `${approver || "The named approver"} did not decide it within ${policyWindowText(hours)}; returned to draft. Submit it again to ask for a new decision`;
/** Who may edit content: an admin or owner who owns the policy, and only while the working version is a draft. */
export function policyEditBlock(role: string, isOwner: boolean, owner: string, workStatus: string | null): string | null {
  return roleBlock(role, "editing a policy", "admin", "owner")
    || (isOwner ? null : `Only the policy owner (${owner}) can edit content. An admin can reassign ownership.`)
    || (workStatus && workStatus !== "Draft" ? `Content is locked while the version is ${workStatus.toLowerCase()}.` : null);
}
export function policySubmitBlock(role: string, isOwner: boolean, owner: string, workStatus: string | null): string | null {
  if (!workStatus) return "There is no draft to submit.";
  if (workStatus !== "Draft") return `The version is already ${workStatus.toLowerCase()}.`;
  return roleBlock(role, "submitting a policy", "admin", "owner") || (isOwner ? null : `Only the policy owner (${owner}) can submit it.`);
}
/** The named approver: an admin or owner who neither wrote the version nor submitted it (production also excludes the owner and the submitter). */
export const policyApproverBlock = (isEditor: boolean, isOwnerOrSubmitter: boolean): string | null =>
  isEditor ? "Segregation of duties: the approver cannot be the author or a last editor."
    : isOwnerOrSubmitter ? "Segregation of duties: the approver cannot be the policy owner or the person who submitted it." : null;
export function policyApproveBlock(p: { role: string; workStatus: string | null; approver: string | null; isEditor: boolean; actsAsApprover: boolean }): string | null {
  if (p.workStatus !== "In review") return "Only a version in review can be approved.";
  return roleBlock(p.role, "approving a policy", "admin", "owner") || (p.approver ? null : "No approver has been named yet.")
    || (p.isEditor ? "Segregation of duties: the author or a last editor cannot approve their own policy." : null)
    || (p.actsAsApprover ? null : `Only the named approver (${p.approver}) can do this.`);
}
export function policyPublishBlock(p: { role: string; workStatus: string | null; approver: string | null; isEditor: boolean; actsAsApprover: boolean; effective?: string; today: string }): string | null {
  if (p.workStatus !== "Approved") return "Only an approved version can be published.";
  return roleBlock(p.role, "publishing a policy", "admin", "owner")
    || (p.isEditor ? "Segregation of duties: the author or a last editor cannot publish their own policy." : null)
    || (p.actsAsApprover ? null : `Only the named approver (${p.approver}) can publish.`)
    || (p.effective && p.effective > p.today ? `The effective date (${p.effective}) has not been reached.` : null);
}
/** `waiting`: why another emergency change of the policy waits for the decision on an earlier one (lib/policyEmergency.ts emergencyWaitingBlock).
 *  Said before a missing draft: a new draft would not help. */
export function policyEmergencyBlock(role: string, workStatus: string | null, waiting: string | null): string | null {
  return roleBlock(role, "an emergency change", "admin") || waiting
    || (workStatus !== "Draft" && workStatus !== "In review" ? "An emergency change needs a draft or in-review version." : null);
}
/** Who decides on an emergency change in force although its retrospective approval was rejected or ran out (lib/policyEmergency.ts). */
export const policyUnapprovedBlock = (role: string): string | null => roleBlock(role, "deciding on an emergency change in force without an approval", "admin");
/** A normal approval of an emergency change's text: the person who published that change is never its approver (as in its retrospective approval). */
export const policyPublisherBlock = (isPublisher: boolean): string | null =>
  isPublisher ? "Segregation of duties: the person who published this text as an emergency change cannot approve or publish it." : null;
export function policyDecideExceptionBlock(status: string, role: string, isPublisherOrAuthor: boolean): string | null {
  if (status !== "Pending") return `The exception is already ${status.toLowerCase()}.`;
  return roleBlock(role, "retrospective approval", "admin", "owner") || (isPublisherOrAuthor ? "Segregation of duties: the person who published the emergency change or its authors cannot approve it." : null);
}
export function policyEffectiveBlock(eff: string, nowMs: number, tz?: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eff) || Number.isNaN(Date.parse(eff + "T00:00:00Z"))) return "Enter a valid effective date.";
  if (eff < localDayOf(nowMs, tz)) return "The effective date cannot be in the past.";
  if (Date.parse(eff + "T00:00:00Z") > nowMs + POLICY_EFFECTIVE_MAX_DAYS * 86400_000) return "The effective date can be at most 90 days ahead.";
  return null;
}
export const cleanVer = (v: unknown) => { const m = /^(\d+)\.(\d+)/.exec(String(v ?? "")); return m ? `${m[1]}.${m[2]}` : "0.1"; };
/** The number of a policy's next draft: a minor step after the highest number any of its versions has, so a number is never used twice (after a
 *  withdrawn emergency change the version in force is not the highest one). */
export function nextMinor(used: readonly unknown[]): string {
  const [a, b] = used.map((v) => cleanVer(v).split(".").map(Number)).reduce((m, x) => (x[0] > m[0] || (x[0] === m[0] && x[1] > m[1]) ? x : m), [0, 0]);
  return `${a}.${b + 1}`;
}
/** `days` business days after `from` (weekends skipped), as YYYY-MM-DD. */
export function addBusinessDaysIso(fromMs: number, days: number): string {
  const d = new Date(fromMs); let n = 0;
  while (n < days) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return d.toISOString().slice(0, 10);
}
/** `months` months after the ISO day (clamped to the month's last day). */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, dd] = iso.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(dd, last)); return t.toISOString().slice(0, 10);
}

/* ---------- delegation of a named approver slot (group 2; SOD_MATRIX section 9) ---------- */
export const DELEGATION_MAX_DAYS = 14;
export function delegationBlock(d: { role: string; toRole: string | null; self: boolean; days: number; reason: string; live: boolean; loop: boolean }): string | null {
  return roleBlock(d.role, "delegating approvals", "admin", "owner")
    || (!d.toRole || !["admin", "owner"].includes(d.toRole) ? "Choose another admin or owner." : null)
    || (d.self ? "Segregation of duties: you cannot delegate to yourself." : null)
    || (!Number.isInteger(d.days) || d.days < 1 || d.days > DELEGATION_MAX_DAYS ? `Choose 1 to ${DELEGATION_MAX_DAYS} days.` : null)
    || (d.reason.trim().length < 10 ? "Give a reason of at least 10 characters." : null)
    || (d.live ? "You already have an active delegation. End it before starting another." : null)
    || (d.loop ? "That person has delegated to you. End that delegation first." : null);
}
/** WS1 (owner decision D10): creating, extending and ending a delegation each need a fresh step-up (authenticator code with the password, or a
 *  passkey), bound to the session, the person and this purpose, used once within 5 minutes (server/stepup.ts consumeStepUp). */
export const DELEGATION_STEP_UP = { create: "delegation:create", extend: "delegation:extend", end: "delegation:end" } as const;
export type DelegationStepUp = (typeof DELEGATION_STEP_UP)[keyof typeof DELEGATION_STEP_UP];
/** The answer's words when a delegation change arrives without a valid step-up (403, code STEP_UP_REQUIRED). */
export const DELEGATION_STEP_UP_MSG = "Starting, extending or ending a delegation needs a fresh confirmation. Confirm it's you with your authenticator app or a passkey.";
/** Where every delegation notice and email links to: Your account › Out of office & delegation. */
export const DELEGATION_PATH = "/auth/delegation";
const DAY = 86400_000;
/** WS1: the whole days a live delegation can still be extended by: the total stays within DELEGATION_MAX_DAYS of its start. */
export const delegationExtendRoom = (x: { createdAt: number; until: number }): number => Math.max(0, Math.floor((x.createdAt + DELEGATION_MAX_DAYS * DAY - x.until) / DAY));
/** Who may give and receive a delegation. It stands only while both people are active and hold one of these roles (SOD_MATRIX section 9). */
export const holdsDelegation = (role: string | null | undefined): boolean => role === "admin" || role === "owner";
/** Why a delegation ended with a role (audit entry, notice, refusal). */
export const delegationLostText = (person: string): string => `${person} is no longer a Company Admin or Process Owner`;
/** WS1: why this extension is refused (null: allowed). Only the delegator extends a live delegation, by whole days, with a reason, and never
 *  past DELEGATION_MAX_DAYS from its start. */
export function delegationExtendBlock(d: { isFrom: boolean; live: boolean; /** Whose role no longer allows it, if anyone's. */ lost?: string | null; createdAt: number; until: number; days: number; reason: string }): string | null {
  const room = delegationExtendRoom(d);
  return (!d.isFrom ? "Only the person who delegated can extend it." : null)
    || (!d.live ? "That delegation has already ended." : null)
    || (d.lost ? `This delegation has ended: ${delegationLostText(d.lost)}. Delegate to another one.` : null)
    || (!Number.isInteger(d.days) || d.days < 1 ? "Choose how many days to add." : null)
    || (d.days > room ? (room ? `A delegation lasts at most ${DELEGATION_MAX_DAYS} days from its start: you can add at most ${room} day${room === 1 ? "" : "s"}.` : `A delegation lasts at most ${DELEGATION_MAX_DAYS} days from its start, and this one already does. End it and start a new one if you need longer.`) : null)
    || (d.reason.trim().length < 10 ? "Give a reason of at least 10 characters." : null);
}
/** WS1: who is told when a delegation starts, is extended, ends or expires: the delegate and every other active admin or owner of the company,
 *  never the person who made the change (they see it on screen). On expiry nobody made it, so the delegator is told too. */
export function delegationRecipients<P extends { id: string; role: string }>(people: readonly P[], x: { toId: string }, actorId: string | null): P[] {
  const out = people.filter((p) => (p.id === x.toId || ["admin", "owner"].includes(p.role)) && p.id !== actorId);
  return out.filter((p, i) => out.findIndex((q) => q.id === p.id) === i);
}

/* ---------- people (group 2) ---------- */
export const MFA_RESET_REASONS = ["Lost authenticator device", "New device enrolment", "Suspected compromise, rotate", "Admin left and returned"] as const;
export const MFA_RESET_TTL_H = 24;
export const OFFBOARD_TTL_H = 72;
export const TICKET_REF = /^[A-Z]{2,6}-\d{1,6}$/;
export function mfaResetFieldsBlock(f: { checks: boolean[]; reason: string; details: string; ticket: string }, reasons: readonly string[] = MFA_RESET_REASONS): string | null {
  if (f.checks.length !== 3 || !f.checks.every(Boolean)) return "Confirm all three identity checks before submitting.";
  if (!reasons.includes(f.reason)) return "Choose a valid reason.";
  if (f.details.trim().length < 10) return "Describe the reason in at least 10 characters.";
  if (!TICKET_REF.test(f.ticket.trim())) return "Enter a ticket reference like SEC-1234.";
  return null;
}

/* ---------- access (group 2) ---------- */
export const ACCESS_LEVELS = ["Read", "Write", "Admin"] as const;
export const ACCESS_SECOND_TTL_H = 72;
export const isPrivilegedLevel = (level: string) => /^(super\s*admin|admin)/i.test(level);
export const isPrivilegedSystem = (system: string) => /identity admin|iam|production|privileged|vault|root|domain admin/i.test(system);
export function accessRequestBlock(r: { system: string; level: string; reason: string; forOther: boolean; employee: boolean }): string | null {
  if (!r.system.trim()) return "System is required.";
  if (!(ACCESS_LEVELS as readonly string[]).includes(r.level)) return "Choose a valid access level.";
  if (r.employee && r.forOther) return "Members can only request access for themselves.";
  if (r.level === "Admin" && r.reason.trim().length < 10) return "Admin-level access needs a reason of at least 10 characters.";
  return null;
}
export function accessDecideBlock(d: { role: string; isRequester: boolean; isBeneficiary: boolean; isFirstApprover: boolean }): string | null {
  return (["admin", "owner"].includes(d.role) ? null : "Only admins and owners decide access requests.")
    || (d.isRequester ? "Segregation of duties: you cannot decide a request you raised." : null)
    || (d.isBeneficiary ? "Segregation of duties: you cannot decide a request for your own access." : null)
    || (d.isFirstApprover ? "Segregation of duties: a different admin or owner must give the second approval." : null);
}

/* ---------- risk (group 3) ---------- */
export const RISK_BOARD_THRESHOLD = 15;
export const RISK_APPETITE_SCORE = 11;
/** Display wording (owner decision 2026-12-06), so the two numbers are never confused. Neither number changes. The risk appetite (11) is the
 *  watch level: an open risk whose current score is at or above it is flagged and needs treatment. The Board threshold (15) is the highest
 *  residual score that can be accepted without Board approval. */
export const RISK_APPETITE_LABEL = "Risk appetite (watch level)";
export const RISK_BOARD_LABEL = `Board approval needed above ${RISK_BOARD_THRESHOLD}`;
/** The acceptance ladder's lowest rung, "Risk owner", is an authority LEVEL, not the risk's own owner (owner decision 2026-12-06); whether that
 *  person may accept is the company's setting (riskOwnerPath). Display text for a ladder title; the stored title is unchanged. */
export const RISK_OWNER_LEVEL = "Risk owner level (an authority level, not this risk's own owner)";
export const riskAuthorityText = (title: string): string => (title === "Risk owner" ? RISK_OWNER_LEVEL : title);
export const RISK_CATEGORIES = ["Technology", "People", "Third party", "AI", "Operational", "Compliance", "AML"] as const;
export const RISK_TREATMENTS = ["Mitigate", "Transfer", "Accept", "Avoid"] as const;
export const RISK_SCORES = ["l", "i", "cl", "ci", "rl", "ri"] as const;
export const RISK_BOARD_TTL_H = 72;
export const RISK_IMPORT_TTL_H = 72;
export const RISK_IMPORT_MAX_ROWS = 5000;
/** A team and a region an older risk record carries: worked out from its category, recorded by nobody, so never shown, exported or sent on. */
export const riskUnrecorded = (x: Record<string, unknown>, key: string): boolean => "jur" in x && (key === "jur" || key === "team");
/** The record as people entered it: the same one, or a copy without those two values. */
export const riskRecorded = <T extends object>(r: T): T => ("jur" in r ? (Object.fromEntries(Object.entries(r).filter(([k]) => k !== "jur" && k !== "team")) as T) : r);
/** The lowest authority that may accept each residual band (ISO/IEC 27005 ladder). */
export const RISK_ACCEPT_AUTH: Record<string, string> = { Low: "Risk owner", Medium: "Department head", High: "CISO", Extreme: "Board / CEO" };
export const RISK_ACCEPT_RANK: Record<string, number> = { "Risk owner": 0, "Department head": 1, CISO: 2, "Board / CEO": 3 };
/** Rating band of a 5x5 score: Low 1-5, Medium 6-10, High 11-19, Extreme 20-25. */
export const riskBand = (score: number): "Low" | "Medium" | "High" | "Extreme" => (score >= 20 ? "Extreme" : score >= 11 ? "High" : score >= 6 ? "Medium" : "Low");
export const riskScore = (v: unknown) => Math.max(1, Math.min(5, Math.trunc(Number(v)) || 1));
export const riskEditBlock = (role: string) => roleBlock(role, "changing risks", "admin", "owner", "analyst");
export const riskApproveRoleBlock = (role: string) => roleBlock(role, "approving risks", "admin");
export const RISK_ONLY_ARCHIVED = "Every control mapped to this risk is archived. Map a control that is in use before submitting.";
/** Submitting for approval: from a draft (or after changes were requested), with at least one mapped control in use (`mapped`; BP-015: an
 *  archived one, `archived`, does not count). */
export function riskSubmitBlock(review: string, mapped: number, archived = 0): string | null {
  if (review !== "Draft" && review !== "Changes requested") return review === "Submitted" ? "The risk is already awaiting approval." : "The risk is already approved. Change it first.";
  return mapped ? null : archived ? RISK_ONLY_ARCHIVED : "Map at least one control before submitting";
}
/** Approving or requesting changes: only a submitted risk, by an admin who neither last edited nor submitted it (approve). */
export function riskDecideBlock(p: { role: string; review: string; isEditorOrSubmitter: boolean; approve: boolean }): string | null {
  if (p.review !== "Submitted") return "Only a risk awaiting approval can be decided.";
  return riskApproveRoleBlock(p.role) || (p.approve && p.isEditorOrSubmitter ? "Segregation of duties: you edited or submitted this risk, so a different person must approve it." : null);
}
/** GAP-034 (owner decision, Low batch 5a): at residual 15 or less the acceptance names the person who recorded it and their app role ("Jane Doe,
 *  Company Admin"), never a ladder title they chose; riskAcceptRoleBlock keeps the limits (an analyst up to Medium, an owner or admin up to
 *  High). The ladder title is kept only as what the band requires (`required`). `roleLabel` is the role's display name (lib/rules ROLE_LABEL). */
export const riskAcceptedBy = (name: string, roleLabel: string) => `${name}, ${roleLabel}`;
/** The ladder title a residual band requires (Risk owner, Department head, CISO; Board / CEO above 15). */
export const riskRequiredAuthority = (residual: number) => RISK_ACCEPT_AUTH[riskBand(residual)];
/** GAP-031 (Low batch 5a): treatment Accept is set only by the acceptance workflow, never when a risk is created or imported. */
export const RISK_ACCEPT_VIA_WORKFLOW = "Accept is recorded through the acceptance workflow: add the risk with another treatment, then record its acceptance.";
export const riskCreateTreatBlock = (treat: unknown): string | null => (String(treat ?? "") === "Accept" ? RISK_ACCEPT_VIA_WORKFLOW : null);
/** GAP-033 (owner decision, Low batch 5a): an acceptance past its date makes the risk Expired, a status of its own shown everywhere a status is
 *  shown. An expired risk counts as open; it is accepted again or reopened, never submitted or closed as it stands. */
export const RISK_EXPIRED = "Expired";
export const RISK_EXPIRED_SUBMIT = "The acceptance of this risk expired. Accept it again or reopen it first.";
export const RISK_EXPIRED_CLOSE = "The acceptance of this risk expired. Reopen it before closing it.";
/** The status as it stands on `today` (YYYY-MM-DD): Accepted with an acceptance past its date reads Expired, for a read that has not swept yet. */
export const riskStatusNow = (r: { status: string; acceptance?: { until?: string } | null }, today: string): string =>
  r.status === "Accepted" && !!r.acceptance?.until && r.acceptance.until < today ? RISK_EXPIRED : r.status;
/** The highest residual band a role may record an acceptance for (SOD_MATRIX: role rank at least the band's authority): analysts up to
 *  Medium, owners and admins up to High. Above 15 only an admin records, with Board evidence. */
export const RISK_ROLE_RANK: Record<string, number> = { analyst: 1, owner: 2, admin: 2 };
export function riskAcceptRoleBlock(role: string, residual: number): string | null {
  const need = RISK_ACCEPT_RANK[RISK_ACCEPT_AUTH[riskBand(residual)]];
  return residual <= RISK_BOARD_THRESHOLD && (RISK_ROLE_RANK[role] ?? -1) < need ? `Not permitted: a ${riskBand(residual)} residual is accepted by an owner or admin.` : null;
}
/** Phase 4d (review item 8): the refusals of the acceptance settings (lib/governance.ts). */
export const RISK_ACCEPT_NOT_APPROVED = "Acceptance needs an Approved review: submit the risk's assessment and have it approved first.";
export const RISK_ANALYST_ACCEPT_BLOCK = "Not permitted: a Risk Analyst (second line) challenges and concurs, and does not record acceptances (Team & Rules › Governance).";
/** The acceptance settings a company chooses (risk.acceptNeedsApproved, risk.analystMayAccept, risk.ownerMayAccept and, in months,
 *  risk.maxAcceptanceMonths), sent with the risk data for the form. */
export type RiskAcceptRules = { needsApproved: boolean; analystMay: boolean; ownerMay: OwnerAccept; months: number };
/** Governance (0035): how a risk's own owner may record its acceptance, or null: alone (never as its editor or submitter: reviewer is not the
 *  contributor) or with a second-line concurrence (the concurring person is the independent one); never above 15, which is the Board's. */
export const riskOwnerPath = (mode: OwnerAccept, p: { isOwner: boolean; contributed: boolean; residual: number }): "alone" | "concurrence" | null =>
  p.isOwner && p.residual <= RISK_BOARD_THRESHOLD && (mode === "concurrence" || (mode === "alone" && !p.contributed)) ? mode : null;
/** Who may accept a risk (residual 15 or less) under the company's setting, for the pages that state it. */
export const riskWhoAcceptsText = (mode: OwnerAccept): string => (mode === "never" ? "Whoever owns, last edited or submitted a risk cannot accept it."
  : `Whoever last edited or submitted a risk cannot accept it. Its owner can, ${mode === "alone" ? "if they did neither" : "and a Company Admin or Risk Analyst who did not work on it must then concur"}.`);
/** Which decision a recorded acceptance waits for, from the pending acceptance itself. */
export type RiskAwaits = "board" | "committee" | "second" | "concurrence";
export const riskAwaits = (p: { second?: string; ownerAccepted?: string }): RiskAwaits => (p.second ? (p.second === "committee" ? "committee" : "second") : p.ownerAccepted === "concurrence" ? "concurrence" : "board");
export const riskCloseRoleBlock = (role: string) => roleBlock(role, "closing a risk", "admin", "owner");
/** GAP-030 (owner decision): a closed risk is final. Its scores, mapped controls, treatment actions, owner and review no longer change. */
export const RISK_CLOSED_BLOCK = "This risk is closed, so it can no longer be changed.";
export const riskClosedBlock = (status: string): string | null => (status === "Closed" ? RISK_CLOSED_BLOCK : null);
/** GAP-030: what a material change to an approved risk does to its review: it goes back to Draft (approver cleared) and is approved again
 *  before an Approved-scope snapshot includes it. Material: title, description, category and treatment (BP-024), scores, mapped controls, treatment actions added or cancelled, the owner, and
 *  content an import changes. Ticking an action done is progress on the approved plan, not a change to it. */
export const riskReviewResets = (review: string): boolean => review === "Approved";
/** BP-024: a risk's title, description, category and treatment are changed on screen by whoever may edit risks; an approved risk goes back to
 *  Draft (riskReviewResets). Accept is entered through the acceptance workflow and left through Reopen, never here; nothing changes while the
 *  review or an acceptance waits for a decision, so nobody decides on content that moved. */
export const RISK_DESC_MAX = 2000;
export interface RiskContent { title: string; desc: string; cat: string; treat: string }
export const RISK_CONTENT_LABEL: Record<keyof RiskContent, string> = { title: "title", desc: "description", cat: "category", treat: "treatment" };
export const RISK_EDIT_REVIEW_PENDING = "The risk is awaiting approval. Decide the review first.";
export const RISK_EDIT_ACCEPT_PENDING = "An acceptance of this risk is awaiting a decision. Decide or withdraw it first.";
export const RISK_TREAT_ACCEPT_IN = "Accept is recorded through the acceptance workflow, not by changing the treatment.";
export const RISK_TREAT_ACCEPT_OUT = "This risk's treatment is Accept, which changes only when the accepted risk is reopened.";
/** EDGE-18: a change made from an older copy of a record is refused with these words (server/ws/store.ts; the demonstration's owner path). */
export const STALE_COPY = "This record changed since you opened it. Reload to see the latest version, then make your change again.";
/** While an acceptance waits for a decision, nothing it is decided on changes: the scores, mapped controls, treatment actions and owner (and
 *  the content, riskContentBlock). It is decided or withdrawn first; a row of an import for such a risk is left out. */
export const riskAcceptPendingBlock = (r: { pendingAcceptance?: unknown }): string | null => (r.pendingAcceptance ? RISK_EDIT_ACCEPT_PENDING : null);
/** The last check when an acceptance is approved, for a company whose acceptances need an Approved review (risk.acceptNeedsApproved). */
export const RISK_DECIDE_NOT_APPROVED = "This acceptance cannot be approved now: the risk's review is not Approved. Reject it, or ask the person who recorded it to withdraw it; it can be recorded again once the review is Approved.";
/** Recording an acceptance that nobody could decide is refused, naming who is missing (`who`: "a Risk Committee member"). */
export const riskNoDeciderText = (who: string) =>
  `Nobody could decide this acceptance, so it was not recorded. It needs ${who}, other than you and anyone who owns, last edited or submitted this risk. Add one in Team & Rules first.`;
/** Why the risk's content cannot be changed at all now, or null. */
export const riskContentBlock = (r: { status: string; review: string; pendingAcceptance?: unknown }): string | null =>
  riskClosedBlock(r.status) || (r.review === "Submitted" ? RISK_EDIT_REVIEW_PENDING : null) || riskAcceptPendingBlock(r);
export const riskTreatLocked = (r: { status: string; treat: string }) => r.treat === "Accept" || r.status === "Accepted" || r.status === RISK_EXPIRED;
/** Why these values cannot be saved, or null (compared with the current ones). */
export function riskContentError(cur: RiskContent & { status: string }, next: RiskContent): string | null {
  if (!next.title) return "Risk title is required.";
  const bad = recordTitleBlock("Risk title", next.title, cur.title); if (bad) return bad;
  if (next.cat !== cur.cat && !(RISK_CATEGORIES as readonly string[]).includes(next.cat)) return "Choose a category from the list.";
  if (next.treat !== cur.treat) {
    if (riskTreatLocked(cur)) return RISK_TREAT_ACCEPT_OUT;
    if (next.treat === "Accept") return RISK_TREAT_ACCEPT_IN;
    if (!(RISK_TREATMENTS as readonly string[]).includes(next.treat)) return "Choose a treatment from the list.";
  }
  return riskContentChanged(cur, next).length ? null : "Nothing was changed.";
}
export const riskContentChanged = (cur: RiskContent, next: RiskContent) => (Object.keys(RISK_CONTENT_LABEL) as (keyof RiskContent)[]).filter((k) => (cur[k] ?? "") !== next[k]);
/** GAP-037: a direct change of a risk's owner: company admins and owners, never to oneself (as for controls and policies), with a reason. */
export const riskOwnerRoleBlock = (role: string) => roleBlock(role, "changing a risk's owner", "admin", "owner");
export const RISK_OWNER_SELF = "Segregation of duties: you cannot make yourself the owner of a risk. Ask another admin or owner to assign it to you.";
export const riskReviewResetNote = (what: string, approvedBy?: string) => `Review returned to Draft: ${what} changed after approval${approvedBy ? ` by ${approvedBy}` : ""}`;
export const riskAcceptSodBlock = (isOwnerEditorOrSubmitter: boolean) =>
  isOwnerEditorOrSubmitter ? "Segregation of duties: you own, edited or submitted this risk, so a different person must record its acceptance." : null;
/** Closing: no open treatment actions; never the last editor; never the owner when the risk has actions. */
export function riskCloseBlock(p: { openActions: number; isLastEditor: boolean; isOwner: boolean; hasActions: boolean }): string | null {
  if (p.openActions) return "Close or cancel the open actions first.";
  if (p.isLastEditor) return "Segregation of duties: you last edited this risk, so a different person must close it.";
  if (p.hasActions && p.isOwner) return "Segregation of duties: you own this risk, so a different person must close it.";
  return null;
}

/* ---------- audits: frozen populations (GAP-025) ---------- */
export type FrozenKind = "control" | "evidence" | "policy";
const FROZEN_LABEL: Record<FrozenKind, string> = { control: "Control", evidence: "Evidence", policy: "Policy" };
/** GAP-025 (owner decision): while an engagement's populations are frozen, the controls, evidence and policies shared with it cannot be changed
 *  or deleted. The lock ends when the engagement is complete. The refusal names the engagement. */
export const frozenBlock = (kind: FrozenKind, id: string, a: { id: string; name: string }) =>
  `${FROZEN_LABEL[kind]} ${id} is locked: populations are frozen for the engagement ${a.id} ${a.name}, which shares it with the auditor. It can change again once that engagement is complete.`;
type FrozenLists = Partial<Record<"controls" | "evidence" | "policies", string[]>>;
/** BP-002: what an engagement shared when its populations were frozen, by id (missing on engagements frozen before it was stored). */
export type FrozenItems = Record<"controls" | "evidence" | "policies" | "snapshots", string[]>;
type FrozenEngagement = { id: string; name: string; stage: string; populationsFrozen?: boolean; shared?: FrozenLists; frozenItems?: FrozenLists };
/** The engagement (not complete, populations frozen) that holds this record: by the list stored when it was frozen (`frozenItems`) or by what
 *  it shares now (`shared`), so an engagement frozen before the list was stored, and evidence added after the freeze, are locked too. */
export function frozenBy<A extends FrozenEngagement>(audits: readonly A[], kind: FrozenKind, id: string): A | null {
  const list = kind === "control" ? "controls" : kind === "evidence" ? "evidence" : "policies";
  return audits.find((a) => a.populationsFrozen && a.stage !== "Complete" && ((a.frozenItems?.[list] ?? []).includes(id) || (a.shared?.[list] ?? []).includes(id))) ?? null;
}
const addedLate = (a: FrozenEngagement, evidenceId: string) => !!a.frozenItems && !(a.frozenItems.evidence ?? []).includes(evidenceId);
/** Evidence that may still be reviewed, and submitted again for its request, while an engagement's populations are frozen: what was added after
 *  the freeze (BP-002: never sampled), and what no reviewer ever accepted (BP-013: no auditor sees it, so nothing sampled changes, and only an
 *  acceptance shows it to them). This is the engagement that holds it, or null when it is accepted, or a version accepted before was frozen. */
export function openAfterFreeze<A extends FrozenEngagement>(audits: readonly A[], evidenceId: string, e: { review?: { status?: string }; accepted?: unknown } | undefined): A | null {
  if (!e || e.review?.status === "Accepted") return null;
  const by = audits.filter((a) => frozenBy([a], "evidence", evidenceId)); const held = by.find((a) => !addedLate(a, evidenceId));
  return held && e.accepted ? null : held ?? by[0] ?? null;
}
/** BP-002 (owner decision): once populations are frozen, what the engagement shares is closed until it is complete: nothing is withdrawn and
 *  management adds nothing (risk register snapshots included). The one exception is evidence an auditor asked for through an evidence request
 *  (`asked`). Null when the change may go ahead. */
export function frozenShareBlock(a: { id: string; name: string; stage: string; populationsFrozen?: boolean }, kind: FrozenKind | "snapshot", id: string, on: boolean, asked = false): string | null {
  if (!a.populationsFrozen || a.stage === "Complete" || (on && kind === "evidence" && asked)) return null;
  const what = kind === "snapshot" ? "Risk register snapshot" : FROZEN_LABEL[kind];
  return `${what} ${id} cannot be ${on ? "shared with" : "withdrawn from"} the engagement ${a.id} ${a.name}: its populations are frozen, so what it shares stays as it is until it is complete.${on && kind === "evidence" ? " Only evidence an auditor asked for through an evidence request can still be added." : ""}`;
}
/** BP-002: how the audit log marks evidence shared after the freeze. */
export const ADDED_AFTER_FREEZE = "; added after the freeze";
/** BP-002: how the audit log marks a decision on that evidence, or a new submission of it, while the populations are frozen. */
export const changedAfterFreeze = (a: FrozenEngagement, evidenceId: string) => (addedLate(a, evidenceId) ? `; added after the freeze of ${a.id} ${a.name}`
  : `; allowed while the populations of ${a.id} ${a.name} are frozen, as no version of it was accepted before`);

/* ---------- issues (group 3) ---------- */
export const ISSUE_SEVERITIES = ["Critical", "High", "Medium", "Low"] as const;
export const ISSUE_STATES = ["Open", "In progress", "Closed"] as const;
export const ISSUE_CLOSE_TTL_H = 24 * 14;
export const isHighSeverity = (sev: unknown) => sev === "High" || sev === "Critical";
export const issueWriteBlock = (role: string) => roleBlock(role, "changing issues", "admin", "owner", "analyst");
export const issueCoreBlock = (role: string) => roleBlock(role, "changing owner, due date or severity", "admin", "owner");
/** "Overdue 3d", "Due today" or "Due 5d" for a due date (YYYY-MM-DD) on a given day: the text every screen reads. */
export function issueDueText(due: string, today: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return due || "";
  const d = Math.round((Date.parse(due + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400_000);
  return d < 0 ? `Overdue ${-d}d` : d === 0 ? "Due today" : `Due ${d}d`;
}
/** BP-001: what an issue keeps of its work. Fields are absent on older issues. */
/** The last refusal of an issue's closure: kept on the issue, in full, until its closure is proposed again or the issue closes. */
export interface ClosureRejection { by: string; at: string; note: string }
/** What the person who proposed the closure is told; the whole reason is on the issue the notice opens. */
export const closureRejectedText = (by: string, id: string, note: string): string =>
  note.length > 120 ? `${by} rejected the closure of issue ${id}: ${note.slice(0, 119)}… Open it to read the full reason.` : `${by} rejected the closure of issue ${id}: ${note}`;
export interface IssueWork { status: string; progressed?: boolean; tasks?: unknown[]; notes?: unknown[]; closure?: unknown; verification?: unknown; closures?: unknown[]; rootCause?: string; corrective?: string }
/** BP-001: whether work was ever recorded on an issue: a status move, a task, a progress note, a root cause or corrective action, or a closure
 *  request (whatever became of it). Such an issue is a record and is never deleted. */
export const issueHasWork = (x: IssueWork): boolean => x.status !== "Open" || !!x.progressed || !!x.closure || !!x.verification || !!x.rootCause || !!x.corrective
  || [x.tasks, x.notes, x.closures].some((l) => !!l?.length);
/** BP-001: the proposal that goes with a closure in the closure history. Only the one its verifier signed off: a rejected, withdrawn or expired
 *  proposal also stays on the issue, but the issue was not closed on it (its outcome is in the audit log). */
export const closureSignedOff = <C extends { approvalId: string }>(x: { closure?: C; verification?: { approvalId: string } }): C | undefined =>
  (x.closure && x.closure.approvalId === x.verification?.approvalId ? x.closure : undefined);
/** The audit actions that show the same for an issue written before `progressed` was kept on it. */
export const ISSUE_WORK_ACTION = /^issue\.(status\.|closure\.|closed\.|task\.|progress\.|rca\.)/;
export const ISSUE_CLOSED_DELETE_BLOCK = "A closed issue is never deleted: it stays on the record.";
export const ISSUE_WORK_DELETE_BLOCK = "Work was recorded on this issue (progress, tasks or a closure request), so it cannot be deleted. Close it instead.";
/** Only an issue raised in error, with nothing recorded on it, is deleted (with a reason: issueReasonBlock). */
export function issueDeleteBlock(p: { sev: string; status: string; worked: boolean; referenced: boolean; role: string }): string | null {
  if (p.status === "Closed") return ISSUE_CLOSED_DELETE_BLOCK;
  if (isHighSeverity(p.sev)) return "High/Critical issues cannot be deleted; close them through verification.";
  if (p.worked) return ISSUE_WORK_DELETE_BLOCK;
  if (p.referenced) return "An audit finding references this issue.";
  return roleBlock(p.role, "deleting an issue", "admin", "owner");
}
/** Deleting an issue and reopening a closed one need a reason (at least 10 characters). */
export const issueReasonBlock = (what: "deleting" | "reopening", reason: string): string | null => (reason.trim().length < 10 ? `Give a reason of at least 10 characters for ${what} this issue.` : null);
/** BP-001: root cause, tasks and links are what the verifier signs off, so they do not change while a closure waits or once the issue is closed. */
export const issueContentBlock = (status: string, closurePending: boolean): string | null =>
  status === "Closed" ? "This issue is closed: its root cause, tasks and links no longer change. Reopen it with a reason, or raise a new issue."
    : closurePending ? "A closure is awaiting verification: root cause, tasks and links cannot change until it is decided or withdrawn." : null;

/* ---------- reports (group 3) ---------- */
export const REPORT_FREQS = ["Weekly", "Monthly", "Quarterly", "Bi-annually", "Yearly", "Custom", "On demand"] as const;
export const REPORT_CATALOGUE = [
  { name: "Executive security posture", cat: "Executive", updated: "Monthly" },
  { name: "ISO 27001 Statement of Applicability", cat: "Audit", updated: "On demand" },
  { name: "Risk register export", cat: "Risk", updated: "On demand" },
  { name: "Access recertification pack", cat: "Audit", updated: "Quarterly" },
  { name: "Vendor risk summary", cat: "Third party", updated: "Monthly" },
] as const;
export const REPORT_INTERNAL_GROUPS = ["board", "exec team", "executive team", "exec", "leadership", "management", "risk committee", "audit committee", "security team", "compliance team", "all staff", "employees", "ciso", "cfo", "ceo"];
export const REPORT_DIST_TTL_H = 24;
export const reportRoleBlock = (role: string) => (["admin", "owner"].includes(role) ? null : "Only admin or owner can schedule or generate reports.");
/** A schedule must name who receives the pack (a group or an address); deny by default. null when it does. */
export const recipientsBlock = (recip: string): string | null =>
  String(recip || "").split(/[,;\n]/).some((t) => t.trim() && t.trim() !== "—") ? null : "Add at least one recipient, such as Board or a work email address.";
/** Recipients outside the company: anything that is not a known internal group or an address on one of the company's own email domains. */
export function externalRecipientsOf(recip: string, ownDomains: Set<string>): string[] {
  return String(recip || "").split(/[,;\n]/).map((t) => t.trim()).filter((t) => t && t !== "—").filter((t) => {
    if (REPORT_INTERNAL_GROUPS.includes(t.toLowerCase())) return false;
    const at = t.lastIndexOf("@"); return !(at > 0 && ownDomains.has(t.slice(at + 1).toLowerCase()));
  });
}

/** GAP-092: the company's own email domains are the ones a Company Admin asked to verify and a different Company Admin approved; nothing else
 *  (not a member's address, whatever their role) makes a domain internal. Public mail providers are never a company domain. */
export const PUBLIC_MAIL_DOMAINS: readonly string[] = ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "zoho.com", "mail.com"];
export const COMPANY_DOMAIN_MAX = 20;
/** "@Example.COM " → "example.com". */
export const normalDomain = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/^@/, "").slice(0, 260);
/** Why this cannot be a company domain (null when it can): the shape, and never a public mail provider. */
export function companyDomainBlock(domain: string): string | null {
  if (!DOMAIN_RE.test(domain)) return "Enter a domain such as example.com (no @, spaces or path).";
  if (PUBLIC_MAIL_DOMAINS.includes(domain)) return "A public mail provider is never a company domain.";
  return null;
}
export const reportDomainBlock = (role: string) => (role === "admin" ? null : "Only a Company Admin can verify or remove a company email domain.");
/** A schedule sent only inside the company is re-checked against the verified domains as they are now: the recipients that would be held
 *  (the delivery that email set-up starts must send none of a held schedule). An approved external distribution was approved for all its recipients. */
export const heldRecipientsOf = (s: { recip: string; external?: boolean }, verified: Set<string>): string[] => (s.external ? [] : externalRecipientsOf(s.recip, verified));

/* ---------- vendors, questionnaires, trust, commitments (group 4) ---------- */
/** Owner decision of 2026-12-06 (item 12): four tiers, with High. The tiers, their weights and the reassessment cadence live in lib/vendorPolicy.ts. */
export { VENDOR_TIER_LIST } from "./vendorPolicy";
export const VENDOR_OUTCOMES = ["Approved, continue", "Approved with conditions", "Escalate, remediation required"] as const;
export const VENDOR_FINDING_SEVS = ["High", "Medium", "Low"] as const;
export const VENDOR_CRITICAL_TTL_H = 72;
export const vendorManageBlock = (role: string) => roleBlock(role, "vendor decisions", "admin", "owner");
/** BP-027 (owner decision 2026-12-25): assessing a vendor is not deciding about it. A risk analyst sends questionnaires (and a new link for
 *  one), records findings and assessments; every other vendor action keeps vendorManageBlock (deny by default). */
export const vendorAssessBlock = (role: string) => roleBlock(role, "vendor assessments", "admin", "owner", "analyst");
export interface VendorAssessment { recordedBy?: string; recordedById?: string; outcome?: string }
/** BP-027: whether the person recorded an assessment of the vendor (by id; by name for one recorded before the id was kept). */
export const vendorAssessedBy = (v: { reassessments?: VendorAssessment[] }, who: { id?: string; name: string }) =>
  (v.reassessments ?? []).some((x) => (x.recordedById ? !!who.id && x.recordedById === who.id : !!x.recordedBy && x.recordedBy === who.name));
export const VENDOR_ASSESSOR_GATE = "you recorded an assessment of this vendor, so a different admin or owner must approve its onboarding gate";
export const VENDOR_APPROVER_ASSESS = "you are approving this vendor's onboarding gate, so a different person must record the assessment";
/** BP-023: a blocked gate is reopened with a reason before anyone approves it, whatever the tier. */
export const VENDOR_GATE_BLOCKED = "The onboarding gate is blocked. Reopen the gate with a reason before it can be approved.";
/** Owner decision of 2026-12-29: a vendor whose gate was approved and that is raised to Critical needs its gate approved again, by the Critical number of
 *  people. It stays in use meanwhile, marked as awaiting approval; blocking the gate, or rejecting that approval, ends its use as for any
 *  vendor. `gateRenewal` holds that state until the gate is decided; one older than the gate's last reopening does not count. */
export interface VendorGateRenewal { at: string; from: string; requestedBy: string; approvedBy: string }
/** Whether an approved tier change needs the gate approved again. */
export const vendorGateRenewalNeeded = (gate: string | undefined, from: string, to: string) => to === "Critical" && from !== "Critical" && gate === "Approved";
export interface VendorGate { gate?: string; gateRenewal?: { at: string }; gateReopened?: { at: string } }
/** Whether an approved gate is being approved again: a gate reopened since needs a first approval (days, so one of the same day counts). */
export const vendorGateRenewing = (v: VendorGate): boolean => v.gate === "Pending" && !!v.gateRenewal && !(v.gateReopened && v.gateRenewal.at < v.gateReopened.at);
/** Whether the vendor may be used: its gate is Approved, or was and is being approved again. */
export const vendorGateStands = (v: VendorGate): boolean => v.gate === "Approved" || vendorGateRenewing(v);
/** What happens to the vendor meanwhile: only one that is Active is in use (one in review, after an escalated assessment, stays in review). */
export const vendorRenewalStatus = (status: string) => (status === "Active" ? "it stays in use meanwhile" : `its status stays ${status}`);
export const vendorRenewalNotice = (name: string, people: number, status: string) =>
  `${name} was raised to the Critical tier. ${status === "Active" ? "It stays in use" : `Its status stays ${status}`}, and its onboarding gate must be approved again by ${people} people. Request approval on the vendor's page.`;
/** The title of that approval, so whoever decides it knows what a rejection does. */
export const vendorRenewalTitle = (name: string, status: string) => `Approve the onboarding gate again for ${name}, raised to Critical (${status === "Active" ? "in use" : status.toLowerCase()}; a rejection blocks the gate)`;
/** BP-026: a vendor is Active after an assessment only when its onboarding gate stands (vendorGateStands) and the outcome does not escalate. */
export const vendorStatusAfterAssessment = (v: VendorGate, outcome: string): "Active" | "In review" =>
  (vendorGateStands(v) && !outcome.startsWith("Escalate") ? "Active" : "In review");
/** BP-026: whether approving the gate makes the vendor Active: a new vendor, or one in review that waits for no answers and whose latest
 *  assessment does not escalate (one never assessed only when its gate was blocked and reopened). */
export function vendorActiveOnApproval(v: { status: string; reassessments?: VendorAssessment[]; gateReopened?: unknown }, waiting: boolean): boolean {
  if (v.status === "Needs evidence") return true;
  if (v.status !== "In review" || waiting) return false;
  const last = (v.reassessments ?? []).at(-1);
  return last ? !String(last.outcome ?? "").startsWith("Escalate") : !!v.gateReopened;
}
/** Score 0-100 with up to 2 decimals ("7.9" stays 7.9; "12abc" and "" are invalid). */
export function vendorScore(raw: unknown): number | null {
  const t = String(raw ?? "").trim(); if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t); return n >= 0 && n <= 100 ? n : null;
}
/** A certificate's state on a day: Waived (until its waiver ends), Expired, Expiring (within 60 days) or Valid. */
export function certStateOf(c: { expires: string; waived?: boolean }, today: string): "Valid" | "Expiring" | "Expired" | "Waived" {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.expires)) return c.waived ? "Waived" : "Valid";
  if (c.expires < today) return "Expired";
  if (c.waived) return "Waived";
  return Date.parse(c.expires + "T00:00:00Z") - Date.parse(today + "T00:00:00Z") <= 60 * 86400_000 ? "Expiring" : "Valid";
}
/** Questionnaire work (import, answer, submit for review) and answer verification. */
export const questionnaireWorkBlock = (role: string) => roleBlock(role, "questionnaire work", "admin", "owner", "employee");
/** Phase 4f (review section 6.4): a Member sees and works on only the questionnaires they wrote, edited or were given. */
export const questionnaireAssigneeOnly = (role: string) => role === "employee";
export const questionnaireAssignBlock = (role: string) => roleBlock(role, "assigning questionnaires", "admin", "owner");
export const QUESTIONNAIRE_ASSIGNEES_MAX = 50;
export const ASSIGNEES_TOO_MANY = `Assign a questionnaire to at most ${QUESTIONNAIRE_ASSIGNEES_MAX} people.`;
/** Whether the people a questionnaire is assigned to are no longer the ones the person started from (`was`, member ids): the change is refused. */
export const assigneesStale = (now: readonly { id: string }[] | undefined, was: unknown): boolean => {
  if (!Array.isArray(was)) return false;
  const a = new Set((now ?? []).map((x) => x.id)), b = new Set(was.map(String)); return a.size !== b.size || [...a].some((id) => !b.has(id));
};
/** GAP-057: a vendor questionnaire sent to a member is read and answered by its contact while their role is still Vendor (a contact moved to
 *  another role, such as Member, which also opens Questionnaires, no longer can). */
export const vendorAnswerBlock = (role: string) => roleBlock(role, "answering a vendor questionnaire", "vendor");
export const answerVerifyBlock = (role: string, isAuthorOrEditor: boolean) =>
  (["admin", "owner"].includes(role) ? null : "Only admin or owner can verify answers.")
  || (isAuthorOrEditor ? "Segregation of duties: you wrote or edited this answer, so a different admin or owner must verify it." : null);
/** BP-039: who asks to make a library answer public, or makes it internal again. */
export const answerVisibilityBlock = (role: string) => roleBlock(role, "choosing who sees a library answer", "admin", "owner");
export const trustManageBlock = (role: string) => roleBlock(role, "Trust Center administration", "admin", "owner");
/** A domain (or any of its parent domains) on the blocklist. */
export const domainBlocked = (email: string, blocked: string[]) => { const d = String(email).trim().toLowerCase().split("@").pop() || ""; return blocked.some((b) => !!b && (d === b || d.endsWith("." + b))); };
export const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const INCIDENT_NOTICE_H = 48;
/** GAP-058: an imported commitment is reviewed by an admin or owner other than its importer (the server refuses; the screen disables). */
export const COMMITMENT_SELF_REVIEW_BLOCK = "Segregation of duties: you imported this commitment, so a different admin or owner must review it.";

/* ---------- AI Assistant (GAP-068) ---------- */
/** Owner decision 13 (GAP-068): an Owner opens the AI Assistant for its decisions (SOD_MATRIX section 11): approving or rejecting its four-eyes
 *  requests (enabling an agent, raising or recertifying one, an MCP grant), deciding a change an agent proposed, and the safe direction (pausing
 *  an agent or all of them, lowering one, rejecting a change an agent applied). Asking the AI, filling a form with it, and creating, enabling,
 *  running, raising, recertifying or deleting agents, MCP grants and the company's AI settings stay with a Company Admin. */
export const ASSISTANT_DECIDER_ROLES = ["admin", "owner"] as const;
/** Using the AI Assistant and changing agents, grants or settings: a Company Admin. */
export const assistantUseBlock = (role: string, what: string): string | null => roleBlock(role, what, "admin");
/** A decision in the AI Assistant, or stopping an agent: a Company Admin or an Owner. */
export const assistantDecideBlock = (role: string, what: string): string | null => roleBlock(role, what, ...ASSISTANT_DECIDER_ROLES);

/** Four-eyes kinds the server owns in production: the browser's engine shows them but never decides or applies them there. */
/** The four-eyes kinds of the workspace's own approval tables, with the module that decides each: My Work lists a pending one to anyone who
 *  opens that module and may decide it now (server/ws/insight.ts; the demonstration's lib/approvalsWaiting.ts reads the same list). */
/** The company setting that names the duty the second person must hold, for each acceptance request that asks for one. */
export const ACCEPTANCE_AUTHORITY: Readonly<Record<string, string>> = { "risk.acceptance.second": "risk.authority.medium", "risk.acceptance.committee": "risk.authority.high" };
export const FOUR_EYES_DECIDED_IN: Readonly<Record<string, string>> = {
  "risk.board-evidence": "risk", "risk.import": "risk", "risk.acceptance.second": "risk", "risk.acceptance.committee": "risk", "risk.owner-acceptance": "risk", "issue.close": "issues", "report.distribution": "reports", "report.domain": "reports", "evidence.delete": "evidence", "control.exception": "controls", "control.restore": "controls",
  "policy.emergency": "policies", "mfa-reset-member": "people", "password-recovery-member": "people", offboard: "people", "access-request": "access",
  /* incidents: decided on the incident's page or in Notification rules, where the whole record is read first (lib/incidentKinds.ts) */
  "incident.close": "incidents", "incident.breach": "incidents", "incident.rule": "incidents",
};
/** What the people who may decide a company email domain are told when one is asked for. */
export const reportDomainAsked = (by: string, domain: string): string => `${by} asked to verify ${domain} as a company email domain. It waits for a decision you may make.`;
/** Where such a request opens in My Work: its record's page when its subject is a record, else its module. */
export function fourEyesPath(kind: string, mod: string, subject: string | null | undefined, payload: Record<string, unknown> | undefined): string {
  const id = String(payload?.issueId ?? subject ?? "");
  if (kind === "issue.close" && id) return `/ws/issues/${id}`;
  if (kind === "access-request") return "/ws/access/requests"; // its list, where it is decided
  if (mod === "risk" && kind !== "risk.import" && (payload?.riskId ?? subject)) return `/ws/risk/${String(payload?.riskId ?? subject)}`;
  if ((kind === "control.exception" || kind === CONTROL_RESTORE || kind === "evidence.delete" || kind === "policy.emergency") && subject) return `/ws/${mod === "controls" ? "controls" : mod === "evidence" ? "evidence" : "policies"}/${subject}`;
  if (INCIDENT_APPROVALS.includes(kind)) return incidentRequestPath(kind, subject);
  return `/ws/${mod}`;
}
export const SERVER_KINDS = ["control.exception", CONTROL_RESTORE, "evidence.delete", "policy.emergency", "policy.approve", "mfa-reset-member", "password-recovery-member", "offboard", "access-request", "risk.board-evidence", "risk.import", "issue.close", "report.distribution",
  "vendor.request.critical", "vendor.gate", "vendor.tier", "vendor.waiver", "vendor.portal.mfa-reset", "vendor.settings.critical-approvers", "trust.publish", "trust.public-page", "trust.section-controls", "trust.nda", "q.send", /* BP-039 */ "q.publish",
  "ai.guardrail", "ai.archive", "ai.enable", "ai.mask", "assistant.agent.enable", "assistant.agent.autonomy", "assistant.agent.recertify", "assistant.mcp.grant", "api.key", "api.webhook", "integration.connect", /* WS3 */ "export.permission.widen", /* phase 3c-1 */ "export.stepup.relax", /* phase 3c-1c */ "export.secret.unblock", /* GAP-072 */ "ropa.version", "ropa.retire", /* the policy approval window */ "policy.window.lengthen", /* SSO phases S4 and S5 */ "scim.token", "scim.mapping", /* incidents */ ...INCIDENT_APPROVALS];
/** GAP-028/GAP-045 (Low batch 4b): the owner path from My Work is for an owner whose role cannot open the module; anyone who can open it
 *  updates the record there, with that module's rules. */
export const ownerPathBlock = (opensModule: boolean, where: string): string | null => (opensModule ? `You can open ${where}: update it there.` : null);

/** GAP-044: the EU AI Act classes by what they ask of a system (the obligations the AI page lists grow with each step). */
export const AI_CLASS_WEIGHT: Readonly<Record<string, number>> = { "Minimal risk": 0, "Limited risk": 1, "High-risk": 2, Prohibited: 3 };
/** GAP-044: whether a confirmed classification asks more of a system than the one in force before it: a heavier class, or a High tier it
 *  did not have. An unknown or missing earlier class counts as asking less (deny by default). An Approved system then goes back to In review,
 *  so its review checks the new obligations (a high-risk system needs an approved impact assessment; a prohibited one cannot be approved). */
export function aiObligationsRaised(from: { cls?: string; tier?: string }, to: { cls: string; tier: string }): boolean {
  const w = (c?: string) => (c && Object.hasOwn(AI_CLASS_WEIGHT, c) ? AI_CLASS_WEIGHT[c] : -1);
  return w(to.cls) > w(from.cls) || (to.tier === "High" && from.tier !== "High");
}
/** GAP-044: why an Approved system went back to In review on a confirmed classification (its audit entry and the owner's notice). */
export const aiReviewAgain = (from: string, to: string) => `the confirmed EU AI Act class ${to} asks more than ${from || "the earlier classification"}; the system is back in review`;

/** BP-009: what the assessment and bias rules read of an AI system. */
export interface AiAssessed { status?: string; euClass?: string; tier?: string; fria?: { status?: string; review?: string; summary?: string }; bias?: { status?: string; result?: string } }
const AI_REASON_MIN = 10;
const reasoned = (v: string | undefined) => String(v ?? "").trim().length >= AI_REASON_MIN;
/** A system with the high-risk obligations: by its class in force, or by a High tier (also before it is classified). */
export const aiHighRisk = (a: AiAssessed): boolean => a.euClass === "High-risk" || a.euClass === "Prohibited" || a.tier === "High";
/** Why the impact assessment cannot be submitted or approved: it is Complete, or Not required with a written reason (its summary) on a system
 *  that is not high-risk. */
export function aiAssessmentBlock(a: AiAssessed): string | null {
  const st = a.fria?.status || "Not started";
  if (st === "Complete") return null;
  if (st !== "Not required") return `Only a finished impact assessment can be submitted: this one is recorded as ${st}. Record it as Complete first.`;
  if (aiHighRisk(a)) return "A high-risk system needs a Complete impact assessment: Not required does not apply to it.";
  return reasoned(a.fria?.summary) ? null : `Write why no impact assessment is required, in at least ${AI_REASON_MIN} characters.`;
}
/** Why the review of a system cannot be completed on its assessment and bias results. */
export function aiReviewEvidenceBlock(a: AiAssessed): string | null {
  const high = aiHighRisk(a); const bias = a.bias?.status;
  if (high && a.fria?.review !== "Approved") return "A high-risk system needs an approved impact assessment first.";
  if (high && a.fria?.status !== "Complete") return `A high-risk system needs a Complete impact assessment: the approved one is recorded as ${a.fria?.status || "Not started"}. Start a new version.`;
  if (bias === "Issues found") return "The last bias test found issues. Log a passing test first.";
  if (!high || bias === "Passed") return null;
  if (bias !== "Not applicable") return "A high-risk system needs a bias result first: Passed, or Not applicable with a written reason.";
  return reasoned(a.bias?.result) ? null : `Write why a bias test does not apply, in at least ${AI_REASON_MIN} characters (Bias tab).`;
}
/** Why an Approved system needs a new review: it no longer meets (or, approved before these rules, never met) them. Its status is not changed. */
export const aiNeedsReview = (a: AiAssessed): string | null => (a.status === "Approved" ? aiReviewEvidenceBlock(a) : null);
/** The obligations read from the assessment and the bias result: never Met on an unfinished one. */
export const aiAssessmentObligation = (a: AiAssessed): "Met" | "Partial" | "Missing" =>
  (!a.fria?.review || a.fria.review === "None" ? "Missing" : a.fria.review === "Approved" && !aiAssessmentBlock(a) ? "Met" : "Partial");
export const aiBiasObligation = (a: AiAssessed): "Met" | "Partial" | "Missing" =>
  (a.bias?.status === "Passed" || (a.bias?.status === "Not applicable" && reasoned(a.bias.result)) ? "Met" : a.bias?.status === "Issues found" ? "Partial" : "Missing");
