/* Server-only. Audits and the company audit log on the server (production programme group 5; inventory group 5, sections 1 to 3).
   Management (admins and owners) runs an engagement: requests (PBC), information requests, populations, stages, findings into issues. An
   external auditor (a member with the Auditor role) works only on the engagements they are assigned to, while their access is live: they raise
   information requests, draft findings and request evidence; the engagement's lead also closes requests and generates the report. Deliberate
   differences from the demonstration, decided for production:
   - Auditor access names a person (a member with the Auditor role, the engagement's lead) and a period, and ends by itself on its last day; it
     cannot be granted on a completed engagement. Management may revoke it earlier with a reason without completing the engagement (GAP-024), and grant it again. An auditor sees only the engagements assigned to them while access is live, never other firms' engagements.
   - Owner decision 2026-12-06 (item 8): management may assign more members with the Auditor role to the engagement while its access is live
     (`access.team`, at most AUDIT_TEAM_MAX). They share the lead's access window: any assigned auditor views the engagement and what is shared
     with it, raises information and evidence requests and drafts findings. Closing an information request and the engagement report stay with
     the lead (`leadOnlyBlock`); completing stays with management. Firm membership alone grants nothing: an auditor who is not assigned gets
     "not found". Ending the engagement's access (expiry, revocation, completion) ends every assigned auditor's; removing one auditor, with a
     reason, ends only theirs. A new grant starts with no assigned auditors. Every assignment and removal is recorded.
   - Owner decision 2026-12-29: a new lead (and the auditors assigned with them) does not see an earlier auditor's information requests,
     drafted and declined findings, tests and verdicts, unless management hands them over with the grant (`workFor`, lib/engagementWork.ts,
     used by every read for an auditor: detail and lists, report, Activity, shared audit log). Management sees everything.
   - Owner decision 2026-12-29: a control test has two steps. The sample is drawn and stored, then the result is recorded for it, once. A
     stored sample is drawn again only with a reason, kept in the audit log with both seeds.
   - Every path to Complete applies the same rules: no drafted finding waiting for a decision, no information request still open (an answered
     one is closed with the engagement), and a reason when findings or requests remain open. A completed engagement is locked.
   - Accepting a finding creates a real issue (owner, real due date, linked to the finding) in the same unit of work.
   - A risk register snapshot is shared with an engagement's auditor only when management shares it with that engagement (GAP-021), as it
     shares controls, evidence and policies; the auditor downloads it here while their access is live. Nothing is shared by time alone:
     snapshots taken before this rule are shared with no engagement until management shares them.
   - The company audit log is the real, hash-chained server log: company admins read it, verify it (migration 0009), export it and build an
     evidence package with a SHA-256 manifest. Every export is recorded; at most 10 an hour. Verifying also compares the newest entry with
     the chain's head, and every export, package and engagement report carries the head it was taken from (GAP-069, migration 0020): given
     back to verify, it says whether the log still contains it, which a rewrite inside the database cannot fake up to that head.
   - A signed audit checkpoint (LOG-05, migration 0023) can be checked too: the server verifies its signature, then checks only this
     company's line with company_audit_check; other companies' lines are never checked here and never sent back.
   - GAP-071: a Company Admin may share one period of the company audit log with an engagement (calendar days, at most 3 years); its
     assigned External Auditor then reads the entries made in that period, newest first, only while their access is live. Nothing of the log
     is shared by time alone or by granting access, and the sharing ends with the access it was made for (owner decision 2026-12-29). An entry that names another engagement is left out (an auditor never sees another
     engagement), and the auditor receives names, never member ids. Sharing, stopping and every page read are recorded.
   - Ids are unique per company. The report is a draft and is recorded in the company's own log only. People are compared by user id.
   - What an auditor may see outside this module is what management shares with the engagement (its framework, and the controls, evidence and
     policies listed in `shared`), only while their access is live: `auditorScope` is the one place that works it out, and the Frameworks,
     Controls, Evidence and Policies routes use it (a record outside the scope does not exist for the auditor).
   - Frozen populations are a lock (GAP-025): while an engagement's populations are frozen and it is not complete, the controls, evidence and
     policies it shares cannot be changed or deleted (`assertNotFrozen`, used by those modules' routes; a refused attempt is recorded as
     `audit.populations.change_refused`). Completing the engagement releases it; there is no unfreeze.
   - Freezing also closes what the engagement shares (BP-002): the ids are stored at that moment (`frozenItems`), and until the engagement is
     complete nothing is withdrawn and management adds nothing, risk register snapshots included (409, recorded as above). Evidence an auditor
     asked for through an evidence request may still be added; its entry says it was added after the freeze. Until it is accepted it may be
     reviewed, and submitted again once returned (`assertEvidenceOpen`); every other change to it is refused like the rest. The same holds for
     evidence that was shared when the populations were frozen and that nobody ever accepted (as BP-013 allowed no more): no auditor sees it
     until it is accepted. When it answers no evidence request, a new version or a file may be added to it, so that it can be accepted.
   - BP-013: an auditor sees accepted evidence only. Management shares only an item that is accepted; what an evidence request produced for the
     engagement is shared when an internal reviewer accepts it (evidenceRequests.ts), after the freeze too. While a newer version waits for
     review the auditor keeps the last accepted one (lib/evidenceVersions.ts), and an item shared before this rule that was never accepted
     is not in their scope until it is. */
import { createHash, randomBytes } from "node:crypto";
import { ENGAGEMENT_TEST_RESULTS, AUDIT_ITEM_AUDITOR, auditItemText, manageAuditBlock, EVIDENCE_VERDICTS, auditPeriodBlock, auditPeriodText, engagementResultBlock, engagementSampleBlock, pickSample, DRAW_FIRST, REDRAW_REASON, SAMPLE_CHANGED, TEST_RESULT_RECORDED, sameProcedure, sampleDrawnBlock, testWorkBlock, type AuditType, AUDITOR_ACTS_ONLY, AUDIT_REMOVE_LEAD, AUDIT_REMOVE_NOT_ASSIGNED, AUDIT_REMOVE_REASON, LOG_READ_AUDITOR_ONLY, LOG_SHARE, SNAPSHOT_READ, assignAuditorBlock, endOfLocalDay, ADDED_AFTER_FREEZE, archivedControlBlock, changedAfterFreeze, frozenBlock, frozenBy, frozenShareBlock, openAfterFreeze, isoDayOf, leadOnlyBlock, localDayOf, logPeriodBlock, namesOtherEngagement, roleBlock, textBlock, type FrozenItems, type FrozenKind, recordTitleBlock } from "@/lib/rulesWs";
import fwShort from "@/data/fwShort.json";
import { ENGAGEMENT_REPORT, packText } from "@/lib/reportPacks";
import { engagementReport, reportLines } from "@/lib/engagementReport";
import { auditorWork, earlierFor, logEntryForAuditor, logShareEndedWith, workText, type Earlier } from "@/lib/engagementWork";
import type { Deps } from "../types";
import { PassThrough } from "../errors";
import { LIB_FRAMEWORKS } from "./catalogue";
import { approvalsView, err, invalid, membersOf, modAllowed, missing, ok, refuse, str, txt, wsRoute, type Member, type WsHelpers, tellAboutRecord } from "./common";
import { ROPA_KINDS } from "@/lib/ropaRegister";
import { ROPA_KIND, type RopaActivity } from "./ropa";
import { controlsReleased, controlsUsed } from "./assurance";
import { createIssueIn } from "./issues";
import type { RiskSnapshot } from "./risk";
import type { Evidence } from "./evidence";
import type { EvidenceRequest } from "./evidenceRequests";
import { ER_WAITING, erAuditorAsked } from "@/lib/evidenceRequests";
import { withoutSuspensionReason } from "@/lib/suspension";
import { auditorSees, auditorVersion, evidenceShareBlock } from "@/lib/evidenceVersions";
import { WsRefused, isoUtc, type Actor, type CompanyAuditEntry, type Rec, type WsTx } from "./store";
import { EXPECTED_HEAD_FORMAT, anchorText, chainText, headCsvLine, parseExpectedHead } from "@/lib/auditHead";
import { REFUSAL_TEXT, checkpointLineText, lineReason } from "@/lib/auditCheckpoint";
import { verifyHere } from "../checkpoint";
import { csvCell } from "@/lib/format";
import { STEP_UP_AUDITLOG } from "@/lib/exportDatasets";
import { exportGate } from "./exportSettings";
import { packCheck, packDone } from "./packs";

export const AUDIT_STAGES = ["Planned", "Fieldwork", "Reporting", "Complete"] as const;
export const AUDIT_FWS = ["ISO 27001", "SOC 2", "GDPR", "PCI DSS", "NIST CSF", "-"] as const;
const SEVS = ["Critical", "High", "Medium", "Low"];
const PROGRESS = [0, 40, 85, 100];
const ACCESS_MAX_DAYS = 180;
/** What management shares with an engagement's auditor, and the record kind each list names. */
export const SHARE_KINDS = { controls: "control", evidence: "evidence", policies: "policy" } as const;
export type ShareKind = keyof typeof SHARE_KINDS;
export const SHARE_MAX = 500;
type Shared = Record<ShareKind, string[]>;
interface Pbc { id: string; item: string; owner: string; ownerId?: string; /** who asked, and so who it is sent to (absent on older requests) */ by?: string; byId?: string; status: "Requested" | "Outstanding" | "Received" }
interface Finding { id: string; title: string; sev: string; status: "Draft" | "Open" | "Rejected" | "Closed"; rec: string; issue: string; draftedBy?: string; draftedById?: string; acceptedBy?: string; acceptedAt?: string; rejectedReason?: string; rejectedBy?: string;
  /** GAP-023: set when its issue is closed (by whom, the day, and how: "issue R-61 closed"); cleared when the issue is reopened. */ closedBy?: string; closedAt?: string; closedHow?: string }
interface Ir { id: string; item: string; by: string; byId: string; at: string; status: "Open" | "Answered" | "Closed"; response: string; answeredBy?: string; closedBy?: string }
/** GAP-071: the period of the company audit log a Company Admin shared with the engagement: calendar days where they were, and the instants
 *  they cover (from the start of `from` to the end of `to`). */
interface LogShare { from: string; to: string; fromAt: number; toAt: number; by: string; at: string }
/** Owner decision 2026-12-06 (item 8): a member with the Auditor role assigned to the engagement besides its lead, inside the same access
 *  window. Kept on the record once ended: removed on their own (`ended: "removed"`, with the reason) or with the engagement's access. */
export interface Assigned { auditorId: string; auditor: string; at: string; by: string; endedAt?: string; endedBy?: string; ended?: "removed" | "access"; reason?: string }
interface Access { status: "none" | "granted" | "ended"; /** the lead */ auditorId?: string; auditor?: string; from?: string; fromAt?: string; until?: string; /** EDGE-16: the UTC instant the last day ends where it was chosen */ untilAt?: number; grantedBy?: string; /** missing on older records */ grantedById?: string; endedBy?: string; endedAt?: string; endedAtStamp?: string; /** GAP-024: access was revoked before the engagement was complete, and why */ revokeReason?: string;
  /** the auditors assigned besides the lead (missing on older records: none) */ team?: Assigned[];
  /** Owner decision 2026-12-29: the work done before this access that was not handed over to its auditors (missing on older records:
   *  lib/engagementWork.ts works it out) */ earlier?: Earlier }
/** Phase 4e: an auditor's verdict on evidence shared with the engagement, for the version they looked at. `before`: the verdicts other auditors
 *  gave on the same evidence earlier, oldest first; management keeps seeing them, an auditor sees the one that counts. */
export interface Verdict { verdict: (typeof EVIDENCE_VERDICTS)[number]; comment: string; by: string; byId: string; at: string; ver: number; before?: Omit<Verdict, "before">[] }
const VERDICTS_KEPT = 20;
/** Exports of the audit log (and evidence packages) a company may make in an hour (application security spec), counted per clock hour. */
const LOG_EXPORTS = 10; const HOUR = 3600_000;
const exportHour = (ms: number) => `auditx-${Math.floor(ms / HOUR)}`;
const exportsFull = (ms: number) => `At most ${LOG_EXPORTS} exports an hour. You can export again from ${stamp((Math.floor(ms / HOUR) + 1) * HOUR).slice(11)} UTC.`;
class ExportsFull extends PassThrough {} // it reaches the route as it is (db.ts Db.tx)
/** Phase 4e: a control test the engagement's auditor performed: the procedure, the population and the sample the stored seed picked (anyone
 *  can pick it again with lib/rulesWs.ts pickSample), then the result for those items (missing until it is recorded). `redraws`: the samples
 *  drawn before the one that counts, each with why it was replaced. */
export interface EngagementTest { id: string; ctrl: string; procedure: string; population: number; sample: number; seed: string; picked: number[]; result?: (typeof ENGAGEMENT_TEST_RESULTS)[number]; note: string; by: string; byId: string; at: string; resultBy?: string; resultAt?: string;
  redraws?: { at: string; by: string; reason: string; population: number; sample: number; seed: string }[] }
export interface Audit {
  id: string; name: string; fw: string; auditor: string; lead: string; stage: string; scope: string; period: string; progress: number; opened: string;
  /** Phase 4e: the engagement type and the period it covers (Type I: one day; lib/rulesWs.ts auditPeriodText says it in words). `period` stays
   *  what it was: the planning or access window. */ type?: AuditType; periodFrom?: string; periodTo?: string;
  /** Phase 4e: the auditor's verdicts on shared evidence, by evidence id. */ verdicts?: Record<string, Verdict>;
  pbc: Pbc[]; tests: EngagementTest[]; findings: Finding[]; irs: Ir[]; access: Access; populationsFrozen: boolean; frozenAt?: string; frozenBy?: string; /** BP-002: what it shared when it was frozen (missing on engagements frozen before) */ frozenItems?: FrozenItems; createdBy: string; createdById: string; closeReason?: string;
  /** Shared with the auditor (missing on older records: nothing shared). */ shared?: Partial<Shared>;
  /** GAP-021: the risk register snapshots management shared with this engagement (missing: none). */ sharedSnapshots?: string[];
  /** GAP-071: the period of the company audit log shared with this engagement's auditor (missing: none of it). */ logShare?: LogShare;
  /** The latest stage move short of Complete, so its Undo can put it back (who made it, by user id). Cleared by the undo. */ lastAdvance?: { from: string; to: string; byId: string };
  /** Gap G4 (review section 13.2): governance setting changes made during the period the engagement covers, flagged for its auditors. */
  governanceChanges?: { at: string; text: string }[];
}
/** Gap G4: records a change of the company's governance settings on every engagement whose covered period (Type I: its day; Type II: from
 *  and to) includes today, so its auditors see it with the engagement, and tells the assigned auditors whose access is live. Audited per
 *  engagement (`audit.governance.flagged`). Runs as System after the change committed; returns how many engagements were flagged. */
export async function flagGovernanceChange(d: Deps, tenantId: string, text: string): Promise<number> {
  const sys: Actor = { id: "", name: "System", role: "system", tenantId, ip: "system" };
  return d.ws.tx(sys, d.now(), async (t) => {
    const today = isoDayOf(t.now); let n = 0;
    for (const rec of await t.list<Audit>("audit")) {
      const a = rec.data; if (!a.periodFrom || a.periodFrom > today || (a.periodTo ?? a.periodFrom) < today) continue;
      const next: Audit = { ...a, governanceChanges: [...(a.governanceChanges ?? []), { at: isoUtc(t.now), text: text.slice(0, 400) }].slice(-500) };
      await t.update("audit", a.id, next, rec.version); n++;
      await t.audit("audit.governance.flagged", `${a.id} ${a.name}: governance changed during the period it covers (${text.slice(0, 200)})`, "Audit");
      if (live(a, today, t.now)) for (const id of [a.access.auditorId, ...teamOf(a).map((m) => m.auditorId)].filter((x): x is string => !!x))
        await t.notify(id, `${a.name}: the company changed a governance setting during the period your engagement covers. See the engagement's Governance changes.`, auditPath(a));
    }
    return n;
  });
}
const manageBlock = manageAuditBlock;
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " "); // the same form as a snapshot's `at`
/** An engagement's page: its auditors open it while their access is live. */
const auditPath = (a: Pick<Audit, "id">) => `/ws/audits/${a.id}`;
/** Tells one external auditor about the engagement, only while their own access to it is live. */
const tellAuditor = async (t: WsTx, a: Audit, id: string | undefined, text: string) => { if (id && liveFor(a, id, isoDayOf(t.now), t.now)) await t.notify(id, text, auditPath(a)); };
const isOpenFinding = (f: Finding) => f.status !== "Closed" && f.status !== "Draft" && f.status !== "Rejected";
/** Access is live until its end: a UTC instant when known (EDGE-16), else the end of the date in UTC. */
export const live = (a: Audit, today: string, now: number) => a.access.status === "granted" && !!a.access.until && (a.access.untilAt ? now < a.access.untilAt : a.access.until >= today);
/** The auditors assigned besides the lead whose assignment has not ended. */
export const teamOf = (a: Audit): Assigned[] => (Array.isArray(a.access.team) ? a.access.team : []).filter((m) => !m.endedAt);
/** Whether the member is assigned to the engagement: its lead, or an auditor assigned besides them. Firm membership alone never counts. */
export const isAssigned = (a: Audit, userId: string): boolean => !!userId && (a.access.auditorId === userId || teamOf(a).some((m) => m.auditorId === userId));
/** Whether the member works on the engagement now: assigned, and its access live (what every auditor route and the auditor scope ask). */
export const liveFor = (a: Audit, userId: string, today: string, now: number): boolean => isAssigned(a, userId) && live(a, today, now);
/** Everyone assigned to the engagement by user id, the lead first (notices about the engagement go to each of them). */
export const assignedIds = (a: Audit): string[] => [a.access.auditorId, ...teamOf(a).map((m) => m.auditorId)].filter((v): v is string => !!v);
/** The engagement's access ended: every assigned auditor's assignment ends with it (kept on the record). Returns their names. */
const endTeam = (a: Audit, by: string, at: string): string[] => {
  const ended = teamOf(a); for (const m of ended) Object.assign(m, { endedAt: at, endedBy: by, ended: "access" });
  return ended.map((m) => m.auditor);
};
/** The end of an entry about the engagement's access ending, naming the assigned auditors whose access ended with it (none: nothing). */
const alsoEnded = (names: string[]) => (names.length ? `; assigned auditors' access ended too: ${names.join(", ")}` : "");
export const sharedOf = (a: Audit): Shared => ({ controls: a.shared?.controls ?? [], evidence: a.shared?.evidence ?? [], policies: a.shared?.policies ?? [] });
/** GAP-021: the snapshots shared with this engagement, by explicit choice only. */
export const sharedSnapshotsOf = (a: Audit): string[] => (Array.isArray(a.sharedSnapshots) ? a.sharedSnapshots : []);
/** GAP-021: engagements whose auditor's access is live now (the Risk screen warns before a snapshot is taken while there is one). */
export const liveEngagements = (all: Audit[], now: number) => all.filter((a) => live(a, isoDayOf(now), now)).map((a) => ({ id: a.id, name: a.name, auditor: a.access.auditor ?? "" }));
/** The engagement's work as this auditor may see it: an earlier auditor's only when the company handed it over (owner decision 2026-12-29). */
export const workFor = (a: Audit, me: string) => auditorWork<Ir, Finding, EngagementTest, Verdict>(a, (author) => author === me);
/** The audit as the screens read it (the demonstration's `auditorAccess` flag is derived). */
export const auditView = (a: Audit) => ({ ...a, auditorAccess: a.access.status, shared: sharedOf(a) });
/** What an external auditor receives: names, never the company's internal user ids. `myRole`: whether they lead the engagement or are assigned
 *  to it besides the lead (the screen offers the lead-only actions by it; the routes decide). The other assigned auditors by name only. */
const forAuditor = (a: Audit, me: string, scope: AuditorScope | null) => {
  const { createdById: _c, lastAdvance: _l, ...rest } = a; void _c; void _l; const sh = sharedOf(a); const work = workFor(a, me);
  const seen = (ids: string[] | undefined) => (ids ?? []).filter((id) => !!scope?.evidence.has(id)); // BP-013: never the id of evidence that waits for its first acceptance
  return { ...rest, ...(a.frozenItems ? { frozenItems: { ...a.frozenItems, evidence: seen(a.frozenItems.evidence) } } : {}), auditorAccess: a.access.status, shared: { ...sh, evidence: seen(sh.evidence) }, myRole: a.access.auditorId === me ? "lead" : "assigned",
    access: { status: a.access.status, auditor: a.access.auditor, from: a.access.from, until: a.access.until, endedAt: a.access.endedAt, endedBy: a.access.endedBy, team: teamOf(a).map((m) => ({ auditor: m.auditor, at: m.at })) },
    pbc: a.pbc.map(({ ownerId: _o, by: _b, byId: _i, ...p }) => (void _o, void _b, void _i, p)), irs: work.irs.map(({ byId: _b, ...r }) => (void _b, r)), findings: work.findings.map(({ draftedById: _d, ...f }) => (void _d, f)),
    /* phase 4e: the auditors' own records, by name (never member ids) */
    tests: work.tests.map(({ byId: _b, ...x }) => (void _b, x)),
    verdicts: Object.fromEntries(Object.entries(work.verdicts).map(([k, { byId: _b, ...v }]) => (void _b, [k, v]))), /** some of an earlier auditor's work was not handed over */ earlierHeld: work.any };
};
async function load(t: WsTx, id: string): Promise<Rec<Audit>> { return (await t.get<Audit>("audit", str(id, 20))) ?? missing("Audit"); }
const save = (t: WsTx, rec: Rec<Audit>) => t.update("audit", rec.id, rec.data, rec.version);
const whyCannotComplete = (a: Audit) => {
  const drafts = a.findings.filter((f) => f.status === "Draft").length; const open = a.irs.filter((r) => r.status === "Open").length;
  return drafts ? `${drafts} auditor-drafted finding${drafts === 1 ? "" : "s"} await${drafts === 1 ? "s" : ""} a management decision.` : open ? `${open} information request${open === 1 ? " is" : "s are"} still open.` : null;
};
/** The framework an engagement names ("ISO 27001", a display name) as the id the frameworks data uses, or null when none matches. */
export async function fwIdOf(t: WsTx, fw: string): Promise<string | null> {
  const lib = Object.entries(fwShort as Record<string, string>).find(([, v]) => v === fw)?.[0];
  if (lib && LIB_FRAMEWORKS.some((f) => f.id === lib)) return lib;
  return (await t.list<{ name: string; short: string }>("fw-custom")).find((x) => x.data.short === fw || x.data.name === fw)?.id ?? null;
}
export interface AuditorScope { frameworks: Set<string>; controls: Set<string>; evidence: Set<string>; policies: Set<string>; /** the live engagements themselves (follow-up decision B: engagement-level evidence requests) */ engagements: Set<string> }
/** What the acting auditor may see in Frameworks, Controls, Evidence and Policies: the union, over their engagements whose access is live
 *  today, of the engagement's framework and what management shared with it. Null for every other role (their role decides). Computed on
 *  each request, so it disappears when access ends or runs out. */
export async function auditorScope(t: WsTx): Promise<AuditorScope | null> {
  if (t.actor.role !== "auditor") return null;
  const s = await auditorScopeOf(t, t.actor.id);
  // BP-013: evidence without an accepted version does not exist for them
  if (s.evidence.size) s.evidence = new Set((await t.getMany<Evidence>("evidence", [...s.evidence])).filter((x) => auditorSees(x.data)).map((x) => x.id));
  return s;
}
/** The same scope for a named auditor (phase 4c follow-up 3: a company admin adds an External Auditor to an evidence request only within it).
 *  The caller checks that the person is an active External Auditor of the company. */
export async function auditorScopeOf(t: WsTx, userId: string): Promise<AuditorScope> {
  const s: AuditorScope = { frameworks: new Set(), controls: new Set(), evidence: new Set(), policies: new Set(), engagements: new Set() }; const today = isoDayOf(t.now);
  for (const { data: a } of await t.list<Audit>("audit")) {
    if (!liveFor(a, userId, today, t.now)) continue;
    s.engagements.add(a.id);
    const fw = await fwIdOf(t, a.fw); if (fw) s.frameworks.add(fw);
    const sh = sharedOf(a); for (const k of Object.keys(SHARE_KINDS) as ShareKind[]) for (const id of sh[k]) s[k].add(id);
  }
  return s;
}
/** Fields that carry a company member's user id. An auditor keeps the display names already on a shared record, never the ids. */
const MEMBER_ID_KEYS = new Set(["ownerId", "byId", /* WS10 */ "removedById", "requestedById", "requesterId", "authorId", "editorIds", "lastEditorId", "approverId", "submittedById", "approvedById",
  "publishedById", "creatorId", "userId", "decidedById", "draftedById", "answeredById", "createdById", "auditorId", "forbid"]);
/** A record as an auditor receives it: the same shape, with every member id emptied ("" or []), however deeply nested. */
export function withoutMemberIds<T>(x: T): T {
  if (Array.isArray(x)) return x.map(withoutMemberIds) as T;
  if (!x || typeof x !== "object") return x;
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, v]) => [k, MEMBER_ID_KEYS.has(k) ? (Array.isArray(v) ? [] : v == null ? v : "") : withoutMemberIds(v)])) as T;
}
/** Text an auditor receives (a test's note, an Activity entry) without the id of evidence that is not shared with them. */
export const withoutUnsharedEvidence = (s: AuditorScope, text: string): string => text.replace(/\bEV-[A-Za-z0-9-]+/g, (id) => (s.evidence.has(id) ? id : "(not shared with you)"));
/** Whether the engagement's auditor access is live now (follow-up decision B: an engagement-level request whose engagement is no longer live
 *  is left to the company admins). A missing engagement is not live. */
export async function engagementLive(t: WsTx, id: string): Promise<boolean> {
  const rec = await t.get<Audit>("audit", id); return !!rec && live(rec.data, isoDayOf(t.now), t.now);
}
/** Puts one record in what an engagement shares with its auditor, as management's share does, and records it (`how` says who and why). The
 *  share route and, for an engagement-level evidence request, its acceptance use it. Returns "added", "already" (nothing to do), "complete"
 *  (a completed engagement is locked: nothing changes), "frozen" (BP-002: its populations are frozen and no auditor asked for it, `asked`) or
 *  "full" (SHARE_MAX reached). The caller checks who may do it. */
export async function addShared(t: WsTx, rec: Rec<Audit>, kind: ShareKind, id: string, how: string, asked = false): Promise<"added" | "already" | "complete" | "frozen" | "full"> {
  const a = rec.data; const sh = sharedOf(a);
  if (sh[kind].includes(id)) return "already";
  if (a.stage === "Complete") return "complete";
  if (frozenShareBlock(a, SHARE_KINDS[kind], id, true, asked)) return "frozen";
  if (sh[kind].length >= SHARE_MAX) return "full";
  sh[kind] = [...sh[kind], id]; a.shared = sh; await save(t, rec);
  await t.audit("audit.shared.added", `${a.id} ${a.name}: ${kind} ${id} ${how}${a.populationsFrozen ? ADDED_AFTER_FREEZE : ""}`, "Audit", false, { record: { kind: "audit", id: a.id } });
  return "added";
}
/** For an auditor, a record outside their scope does not exist (404, before anything else); every other role passes. */
export async function scopeGuard(t: WsTx, kind: keyof AuditorScope, id: string, what: string) {
  const s = await auditorScope(t); if (s && !s[kind].has(id)) missing(what);
  return s;
}
/** BP-002: whether an auditor asked for this evidence, for this engagement, through a request it was submitted for. */
async function auditorAskedFor(t: WsTx, a: Audit, evidenceId: string): Promise<boolean> {
  const assigned = assignedIds(a);
  for (const rid of (await t.get<Evidence>("evidence", evidenceId))?.data.requestIds ?? []) {
    const x = (await t.get<EvidenceRequest>("evidence-request", rid))?.data;
    if (x && x.evidenceIds.includes(evidenceId) && erAuditorAsked(x, a.id, (w) => !!w.id && assigned.includes(w.id))) return true;
  }
  return false;
}
/** GAP-025: the engagement whose frozen populations hold this record, or null. */
export async function frozenIn(t: WsTx, kind: FrozenKind, id: string): Promise<Audit | null> { return frozenBy((await t.list<Audit>("audit")).map((x) => x.data), kind, id); }
/** GAP-025: refuses (409) a change to a record an engagement holds frozen, naming the engagement. The refused attempt is recorded in its own
 *  unit of work, so the refusal does not roll the entry back. `what` says what was attempted. */
export async function assertNotFrozen(d: Deps, actor: Actor, kind: FrozenKind, id: string, what: string) {
  const msg = await d.ws.tx(actor, d.now(), async (t) => {
    const a = await frozenIn(t, kind, id); if (!a) return null;
    await t.audit("audit.populations.change_refused", `${kind} ${id}: ${what} by ${actor.name} refused; populations frozen for ${a.id} ${a.name}`, "Audit");
    return frozenBlock(kind, id, a);
  });
  if (msg) throw new WsRefused(msg, 409);
}
/** BP-002: `assertNotFrozen` for a review of evidence and for submitting it again for its request: both go ahead on evidence added after the
 *  freeze and not yet accepted, and on evidence no version of which was ever accepted (openAfterFreeze). `own`: a new version or a file added
 *  or removed outside a request, only for evidence that answers no request still open or
 *  waiting for review (those are submitted again for their request; one that is accepted or cancelled takes nothing more). Returns what their
 *  audit entries add ("" when no engagement holds the evidence). */
export async function assertEvidenceOpen(d: Deps, actor: Actor, id: string, what: string, own = false): Promise<string> {
  const open = await d.ws.tx(actor, d.now(), async (t) => {
    const e = (await t.get<Evidence>("evidence", id))?.data;
    if (own) for (const rid of e?.requestIds ?? []) { const x = (await t.get<EvidenceRequest>("evidence-request", rid))?.data; if (x && (x.status === "Submitted" || ER_WAITING.includes(x.status))) return null; }
    return openAfterFreeze((await t.list<Audit>("audit")).map((x) => x.data), id, e);
  });
  if (open) return changedAfterFreeze(open, id);
  await assertNotFrozen(d, actor, "evidence", id, what); return "";
}
const needsReason = (a: Audit) => a.findings.some(isOpenFinding) || a.pbc.some((p) => p.status !== "Received");

/** Owner decision 2026-12-29: what is shared of the audit log is shared with the auditors who have access now. When their access ends it ends
 *  with it (call before the save), and that is recorded (after it). */
const dropLogShare = (a: Audit): LogShare | undefined => { const p = a.logShare; delete a.logShare; return p; };
const logShareEnded = async (t: WsTx, a: Audit, p: LogShare | undefined, why: string, system = false) => { if (p) await t.audit("audit.log.unshared", `${a.id} ${a.name}: audit log ${p.from} to ${p.to}; ${why}`, "Audit", system); };
/** Access that ran out ends by itself, once, recorded by the system, for the lead and every assigned auditor; each of them is told. */
export async function sweepAudits(t: WsTx) {
  const today = isoDayOf(t.now);
  for (const rec of await t.list<Audit>("audit")) {
    const a = rec.data;
    if (a.access.status === "granted" && a.access.until && (a.access.untilAt ? t.now >= a.access.untilAt : a.access.until < today)) {
      const told = assignedIds(a);
      a.access.status = "ended"; a.access.endedBy = "System"; a.access.endedAt = today; a.access.endedAtStamp = `${a.access.until} 23:59`;
      const team = endTeam(a, "System", a.access.endedAtStamp); const log = dropLogShare(a); await save(t, rec);
      await t.audit("audit.auditor.access.expired", `${a.id} ${a.name}: ${a.access.auditor} (until ${a.access.until})${alsoEnded(team)}`, "Audit", true);
      await logShareEnded(t, a, log, "auditor access ended", true);
      for (const id of told) await t.notify(id, `Your auditor access to ${a.name} ended on ${a.access.until}.`);
    }
  }
}
/** Completes the engagement: ends access (the lead's and every assigned auditor's), closes answered requests, locks it. */
async function complete(t: WsTx, rec: Rec<Audit>, reason: string, how: string, ms: readonly Member[]) {
  const a = rec.data; const why = whyCannotComplete(a); if (why) invalid(why);
  if (needsReason(a) && reason.length < 10) invalid("A reason for closing with open findings or outstanding requests of at least 10 characters is required.");
  for (const r of a.irs) if (r.status === "Answered") { r.status = "Closed"; r.closedBy = `${t.actor.name} (with the engagement)`; }
  const wasLive = a.access.status === "granted"; const told = wasLive ? assignedIds(a) : []; let team: string[] = [];
  if (wasLive) { a.access.status = "ended"; a.access.endedBy = t.actor.name; a.access.endedAt = isoDayOf(t.now); a.access.endedAtStamp = stamp(t.now); team = endTeam(a, t.actor.name, a.access.endedAtStamp); }
  a.stage = "Complete"; a.progress = 100; a.closeReason = reason || undefined; const log = dropLogShare(a); await save(t, rec);
  await t.audit(wasLive ? "audit.auditor.access.ended" : "audit.stage.advanced", `${a.id} ${a.name} → Complete by ${t.actor.name}${reason ? `: ${reason}` : ""} (${how})${alsoEnded(team)}`, "Audit");
  await logShareEnded(t, a, log, "the engagement was completed");
  if (a.populationsFrozen) await controlsReleased(t, sharedOf(a).controls, ms); // what was held while frozen follows its tests and evidence again
  for (const id of told) await t.notify(id, `${a.name} was completed and your auditor access ended.`);
}

export function auditRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** A management change on one engagement; refused once the engagement is complete unless `whenComplete`. `members`: the change picks a
   *  member, so the company's members are read before the unit of work and passed in (connGuard.ts). */
  const manage = (fn: (d: Deps, t: WsTx, rec: Rec<Audit>, b: Record<string, unknown>, p: string[], members: Member[]) => Promise<unknown>, opts: { whenComplete?: boolean; members?: boolean } = {}) => wsRoute(h, "audits", async (d, r, c) => {
    refuse(manageBlock(c.actor.role));
    const members = opts.members ? await membersOf(d, c.actor) : [];
    const out = await tx(d, c, async (t) => {
      await sweepAudits(t); const rec = await load(t, r.path[2]);
      if (rec.data.stage === "Complete" && !opts.whenComplete) invalid("This engagement is complete and locked.");
      return (await fn(d, t, rec, r.body, r.path, members)) as { frozenRefused?: string };
    });
    if (out.frozenRefused) throw new WsRefused(out.frozenRefused, 409); // after the unit of work, so the refusal's entry stays
    return ok({ ok: true, ...out });
  });
  /** BP-002: records the refusal of a change to what a frozen engagement shares; `manage` keeps the entry and refuses the request (409). */
  const refusedFrozen = async (t: WsTx, a: Audit, item: string, on: boolean, msg: string) => {
    await t.audit("audit.populations.change_refused", `${item}: ${on ? "sharing" : "withdrawal from sharing"} by ${t.actor.name} refused; populations frozen for ${a.id} ${a.name}`, "Audit");
    return { frozenRefused: msg };
  };
  /** An action of an auditor assigned to the engagement (its lead or another assigned auditor) while access is live. */
  const auditor = (fn: (t: WsTx, rec: Rec<Audit>, b: Record<string, unknown>, p: string[]) => Promise<unknown>) => wsRoute(h, "audits", async (d, r, c) => {
    if (c.actor.role !== "auditor") refuse(AUDITOR_ACTS_ONLY);
    return tx(d, c, async (t) => {
      await sweepAudits(t); const rec = await load(t, r.path[2]); const a = rec.data;
      if (!isAssigned(a, c.actor.id)) missing("Audit"); // an engagement they are not assigned to does not exist for them
      if (!live(a, isoDayOf(t.now), t.now)) refuse(a.access.status === "ended" ? "Auditor access for this engagement has ended." : "Auditor access has not been granted for this engagement yet.");
      return ok({ ok: true, ...((await fn(t, rec, r.body, r.path)) as object) });
    });
  });

  const data = wsRoute(h, "audits", async (d, _r, c) => {
    const isAuditor = c.actor.role === "auditor";
    const auditors = isAuditor ? [] : (await membersOf(d, c.actor)).filter((m) => m.role === "auditor").map((m) => ({ id: m.id, name: m.name })); // read before the unit of work (connGuard.ts)
    return ok(await tx(d, c, async (t) => {
    await sweepAudits(t); const scope = await auditorScope(t);
    const today = isoDayOf(t.now); const all = (await t.list<Audit>("audit")).map((x) => x.data);
    const mine = isAuditor ? all.filter((a) => liveFor(a, c.actor.id, today, t.now)) : all; // the lead's and the assigned auditors' live engagements only
    const snaps = (await t.list<RiskSnapshot>("risk-snapshot")).map((x) => x.data);
    const brief = (s: RiskSnapshot) => ({ id: s.id, at: s.at, count: s.count, scope: s.scope, hash: s.hash });
    const shared = (a: Audit) => { const ids = sharedSnapshotsOf(a); return snaps.filter((s) => ids.includes(s.id)).map(brief); };
    return {
      audits: mine.map((a) => ({ ...(isAuditor ? forAuditor(a, c.actor.id, scope) : auditView(a)), snapshots: shared(a) })).reverse(), stages: AUDIT_STAGES, fws: AUDIT_FWS,
      auditors,
      /** management chooses from these which to share (an auditor gets none) */ riskSnapshots: isAuditor ? [] : snaps.map(brief).reverse(),
    };
    }));
  });
  const create = wsRoute(h, "audits", async (d, r, c) => {
    refuse(manageBlock(c.actor.role));
    const name = txt(r.body.name, 120); if (!name) invalid("Audit name is required."); { const bad = recordTitleBlock("Audit name", name); if (bad) invalid(bad); }
    const fw = (AUDIT_FWS as readonly string[]).includes(String(r.body.fw)) ? String(r.body.fw) : AUDIT_FWS[0];
    // phase 4e: the type and the period may be set when the engagement is created, or later until the populations are frozen
    const type = r.body.type === undefined || r.body.type === "" ? undefined : r.body.type; const from = str(r.body.periodFrom, 10), to = str(r.body.periodTo, 10);
    if (type !== undefined) { const bad = auditPeriodBlock(type, from, to); if (bad) invalid(bad); }
    const period = type !== undefined ? { type: type as AuditType, periodFrom: from, periodTo: to } : {};
    return tx(d, c, async (t) => {
      const id = `AUD-${String(await t.next("audit", 0)).padStart(2, "0")}`;
      await t.insert("audit", id, { id, name, fw, auditor: txt(r.body.auditor, 120) || "Internal Audit", lead: `Internal, ${c.actor.name}`, stage: "Planned", scope: txt(r.body.scope, 500) || "To be defined",
        period: "Planning", progress: 0, opened: isoDayOf(t.now), pbc: [], tests: [], findings: [], irs: [], access: { status: "none" }, populationsFrozen: false, createdBy: c.actor.name, createdById: c.actor.id, ...period } satisfies Audit);
      await t.audit("audit.created", `${id} ${name}${period.type ? `; ${auditPeriodText(period.type, from, to)}` : ""}`, "Audit");
      return ok({ id });
    });
  });
  const grant = manage(async (_d, t, rec, b, _p, members) => {
    const a = rec.data; if (a.access.status === "granted") invalid("Auditor access is already granted.");
    const m = members.find((x) => x.id === str(b.auditorId, 100) && x.role === "auditor");
    if (!m) invalid("Choose the external auditor. Invite them in Team & Rules with the Auditor role first.");
    const today = localDayOf(t.now, t.actor.tz); const until = txt(b.until, 10); // EDGE-16: the granter's own today
    const ms = Date.parse(until + "T00:00:00Z"); // a real calendar day only ("2026-13-45" or "9999-99-99" never pass)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(ms) || isoDayOf(ms) !== until || until < today || ms > t.now + ACCESS_MAX_DAYS * 86400_000) invalid(`Choose an end date within ${ACCESS_MAX_DAYS} days.`);
    // the member named leads the engagement; a new grant starts with no assigned auditors (an earlier grant's team is not carried over)
    // owner decision 2026-12-29: another auditor's earlier work stays with the company unless it is handed over with this access
    const before = a.access; const same = before.auditorId === m!.id; const handOver = b.handOver === true; const theirs = auditorWork({ ...a, access: { ...before, earlier: earlierFor(a, same, false, t.now) } }, (author) => author === m!.id); // what the box decides about
    // the audit log shared with the auditors of an access that has ended is not theirs (one shared since is meant for the new one)
    const log = logShareEndedWith(before, a.logShare) ? dropLogShare(a) : undefined;
    const earlier = earlierFor(a, same, handOver, t.now);
    a.access = { status: "granted", earlier, auditorId: m!.id, auditor: m!.name, from: today, fromAt: stamp(t.now), until, untilAt: endOfLocalDay(until, t.actor.tz), grantedBy: t.actor.name, grantedById: t.actor.id }; a.lead = `External, ${m!.name}`;
    const held = workFor(a, m!.id); const workSaid = held.any ? `; earlier work not handed over: ${workText(held.held)}` : handOver && theirs.any ? `; earlier work handed over: ${workText(theirs.held)}` : "";
    if (a.stage === "Planned") { a.stage = "Fieldwork"; a.progress = PROGRESS[1]; }
    a.period = `Access ${today} to ${until}`; await save(t, rec);
    await t.audit("audit.auditor.access.granted", `${a.id} ${a.name} → ${m!.name} until ${until}${workSaid}`, "Audit");
    await logShareEnded(t, a, log, "auditor access was granted anew");
    await t.notify(m!.id, `${t.actor.name} gave you auditor access to ${a.name} until ${until}.`, auditPath(a));
    return { auditor: m!.name, until };
  }, { members: true });
  /** Owner decision 2026-12-06 (item 8): management assigns another member with the Auditor role to the engagement, inside its live access
   *  window (no date of their own: the lead's end date is theirs). They are told; recorded with the lead and the window. */
  const assign = manage(async (_d, t, rec, b, _p, members) => {
    const a = rec.data; const m = members.find((x) => x.id === str(b.auditorId, 100)); const team = teamOf(a);
    const why = assignAuditorBlock({ accessLive: live(a, isoDayOf(t.now), t.now), auditor: m?.role === "auditor", name: m?.name ?? "", lead: !!m && m.id === a.access.auditorId,
      assigned: !!m && team.some((x) => x.auditorId === m.id), count: team.length });
    if (why) invalid(why);
    // an earlier, ended assignment of the same person is replaced (its history is in the log)
    a.access.team = [...(a.access.team ?? []).filter((x) => x.auditorId !== m!.id), { auditorId: m!.id, auditor: m!.name, at: stamp(t.now), by: t.actor.name }]; await save(t, rec);
    await t.audit("audit.auditor.assigned", `${a.id} ${a.name}: ${m!.name} assigned by ${t.actor.name}, lead ${a.access.auditor}, access until ${a.access.until}`, "Audit");
    await t.notify(m!.id, `${t.actor.name} assigned you to ${a.name} until ${a.access.until}. ${a.access.auditor} leads the engagement.`, auditPath(a));
    return { auditor: m!.name, until: a.access.until };
  }, { members: true });
  /** Management removes one assigned auditor (not the lead: revoking access ends everyone's) with a reason of at least 10 characters. Only
   *  their access ends; the lead and the others keep theirs. They are told that it ended, not why. */
  const unassign = manage(async (_d, t, rec, b, p) => {
    const a = rec.data; const uid = str(p[4], 100);
    if (uid && uid === a.access.auditorId) invalid(AUDIT_REMOVE_LEAD);
    const m = teamOf(a).find((x) => x.auditorId === uid); if (!m) invalid(AUDIT_REMOVE_NOT_ASSIGNED);
    const reason = txt(b.reason, 500); const bad = textBlock(reason, 10, AUDIT_REMOVE_REASON); if (bad) invalid(bad);
    Object.assign(m!, { endedAt: stamp(t.now), endedBy: t.actor.name, ended: "removed", reason }); await save(t, rec);
    await t.audit("audit.auditor.removed", `${a.id} ${a.name}: ${m!.auditor} removed by ${t.actor.name}; the lead and the other assigned auditors keep their access; reason: ${reason}`, "Audit");
    await t.notify(m!.auditorId, `${t.actor.name} ended your auditor access to ${a.name}.`);
    return {};
  });
  /** Tells every auditor assigned to the engagement (the lead and the others), while its access is live. */
  const tellAssigned = async (t: WsTx, a: Audit, text: string) => { if (live(a, isoDayOf(t.now), t.now)) for (const id of assignedIds(a)) await t.notify(id, text, auditPath(a)); };
  /** Management adds (on) or removes one control, evidence item or policy from what the engagement's auditor may see. */
  const share = manage(async (_d, t, rec, b) => {
    const a = rec.data; const kind = str(b.kind, 20) as ShareKind; const id = str(b.id, 40); const on = b.on !== false;
    if (!Object.keys(SHARE_KINDS).includes(kind)) invalid("Choose controls, evidence or policies.");
    if (!id) invalid("Choose an item to share.");
    const sh = sharedOf(a); const list = sh[kind]; const has = list.includes(id);
    if (on) {
      if (has) return {};
      const item = await t.get<{ archived?: unknown; review?: { status?: string }; id: string }>(SHARE_KINDS[kind], id); if (!item) invalid("Unknown item: choose one of the company's records.");
      const asked = !!a.populationsFrozen && kind === "evidence" && (await auditorAskedFor(t, a, id));
      const why = frozenShareBlock(a, SHARE_KINDS[kind], id, true, asked); if (why) return refusedFrozen(t, a, `${SHARE_KINDS[kind]} ${id}`, true, why);
      if (kind === "evidence") refuse(evidenceShareBlock(id, item!.data.review?.status)); // BP-013
      if (kind === "controls") { refuse(archivedControlBlock(item!.data)); await controlsUsed(t, [id]); } // BP-015
      if (list.length >= SHARE_MAX) invalid(`At most ${SHARE_MAX} ${kind} can be shared with one engagement.`);
      await addShared(t, rec, kind, id, `by ${t.actor.name}`, asked); // the engagement is not complete here (manage)
    } else {
      if (!has) return {};
      const why = frozenShareBlock(a, SHARE_KINDS[kind], id, false); if (why) return refusedFrozen(t, a, `${SHARE_KINDS[kind]} ${id}`, false, why);
      sh[kind] = list.filter((x) => x !== id);
      a.shared = sh; await save(t, rec);
      await t.audit("audit.shared.removed", `${a.id} ${a.name}: ${kind} ${id} by ${t.actor.name}`, "Audit");
    }
    await tellAssigned(t, a, on ? `${t.actor.name} shared ${id} with you on ${a.name}.` : `${t.actor.name} stopped sharing ${id} with you on ${a.name}.`);
    return { shared: sharedOf(a) };
  });
  /** GAP-021: management shares (on) or stops sharing one risk register snapshot with the engagement's auditor. */
  const shareSnapshot = manage(async (_d, t, rec, b) => {
    const a = rec.data; const sid = str(b.snapshotId, 20); const on = b.on !== false; const ids = sharedSnapshotsOf(a);
    if (!sid) invalid("Choose a snapshot to share.");
    const why = frozenShareBlock(a, "snapshot", sid, on);
    if (on) {
      if (ids.includes(sid)) return { snapshots: ids };
      if (!(await t.get("risk-snapshot", sid))) invalid("Unknown snapshot: choose one of the register's snapshots.");
      if (why) return refusedFrozen(t, a, `risk register snapshot ${sid}`, true, why);
      if (ids.length >= SHARE_MAX) invalid(`At most ${SHARE_MAX} snapshots can be shared with one engagement.`);
      a.sharedSnapshots = [...ids, sid];
    } else {
      if (!ids.includes(sid)) return { snapshots: ids };
      if (why) return refusedFrozen(t, a, `risk register snapshot ${sid}`, false, why);
      a.sharedSnapshots = ids.filter((x) => x !== sid);
    }
    await save(t, rec);
    await t.audit(on ? "audit.snapshot.shared" : "audit.snapshot.unshared", `${a.id} ${a.name}: risk register snapshot ${sid} by ${t.actor.name}`, "Audit");
    await tellAssigned(t, a, on ? `${t.actor.name} shared risk register snapshot ${sid} with you on ${a.name}.` : `${t.actor.name} stopped sharing risk register snapshot ${sid} with you on ${a.name}.`);
    return { snapshots: a.sharedSnapshots };
  });
  const end = manage(async (_d, t, rec, b, _p, ms) => { if (rec.data.access.status !== "granted") invalid("Auditor access is not granted."); await complete(t, rec, txt(b.reason, 500), "complete and end auditor access", ms); return {}; }, { members: true });
  /** GAP-024: management ends the auditor's access now, with a reason, without completing the engagement: the lead's and every assigned
   *  auditor's. Drafted findings and open information requests stay for management to decide; the engagement keeps its stage and can be given
   *  auditor access again later (the same auditor or another). Each of them is told that their access ended, not why. */
  const revoke = manage(async (_d, t, rec, b) => {
    const a = rec.data; if (a.access.status !== "granted") invalid("Auditor access is not granted.");
    const reason = txt(b.reason, 500); if (reason.length < 10) invalid("A reason for revoking auditor access of at least 10 characters is required.");
    const day = isoDayOf(t.now); const told = assignedIds(a);
    Object.assign(a.access, { status: "ended", endedBy: t.actor.name, endedAt: day, endedAtStamp: stamp(t.now), revokeReason: reason });
    const team = endTeam(a, t.actor.name, a.access.endedAtStamp!); const log = dropLogShare(a);
    a.period = `Access ${a.access.from} to ${day}, revoked`; await save(t, rec);
    await t.audit("audit.auditor.access.revoked", `${a.id} ${a.name}: ${a.access.auditor} (granted until ${a.access.until}) by ${t.actor.name}; the engagement stays at ${a.stage}${alsoEnded(team)}; reason: ${reason}`, "Audit");
    await logShareEnded(t, a, log, "auditor access ended");
    for (const id of told) await t.notify(id, `${t.actor.name} ended your auditor access to ${a.name}.`);
    return { stage: a.stage };
  });
  const freeze = manage(async (_d, t, rec) => {
    const a = rec.data; if (a.populationsFrozen) invalid("Populations are already frozen.");
    a.populationsFrozen = true; a.frozenAt = new Date(t.now).toISOString(); a.frozenBy = t.actor.name;
    const sh = sharedOf(a); const snaps = sharedSnapshotsOf(a); // GAP-025: what it holds until the engagement is complete
    a.frozenItems = { controls: [...sh.controls], evidence: [...sh.evidence], policies: [...sh.policies], snapshots: [...snaps] }; await save(t, rec);
    await t.audit("audit.populations.frozen", `${a.id} ${a.name}; locked until complete: ${sh.controls.length} control(s), ${sh.evidence.length} evidence item(s), ${sh.policies.length} polic${sh.policies.length === 1 ? "y" : "ies"}${snaps.length ? `, ${snaps.length} risk register snapshot(s)` : ""}`, "Audit");
    return {};
  });
  const advance = manage(async (_d, t, rec, b, _p, ms) => {
    const a = rec.data; const i = (AUDIT_STAGES as readonly string[]).indexOf(a.stage); const to = AUDIT_STAGES[Math.max(0, i) + 1];
    if (to === "Complete") {
      if (a.access.status === "granted") invalid("Use “Complete & end auditor access” so the external auditor is revoked and the reason is recorded.");
      await complete(t, rec, txt(b.reason, 500), "advance stage", ms); return { stage: "Complete" };
    }
    a.lastAdvance = { from: a.stage, to, byId: t.actor.id }; a.stage = to; a.progress = PROGRESS[AUDIT_STAGES.indexOf(to)]; await save(t, rec);
    await t.audit("audit.stage.advanced", `${a.id} ${a.name} → ${to}`, "Audit");
    return { stage: to };
  }, { members: true });
  /** Undo of the latest stage move: the same management check as advancing (a completed engagement stays locked), only by the person who made
   *  the move, only while the engagement is still at the stage it reached (`from`), never back to Planned while an auditor has access. */
  const undoAdvance = manage(async (_d, t, rec, b) => {
    const a = rec.data; const last = a.lastAdvance;
    if (!last || last.to !== a.stage || a.stage !== str(b.from, 20)) invalid("Only the latest stage move can be undone, while the engagement is still at that stage.");
    if (last!.byId !== t.actor.id) refuse("Only the person who moved the stage can undo it.");
    if (last!.from === "Planned" && a.access.status === "granted") invalid("Auditor access is live, so the engagement stays in Fieldwork. End the access first.");
    const from = a.stage; a.stage = last!.from; a.progress = PROGRESS[Math.max(0, AUDIT_STAGES.indexOf(last!.from as (typeof AUDIT_STAGES)[number]))]; delete a.lastAdvance; await save(t, rec);
    await t.audit("audit.stage.reverted", `${a.id} ${a.name}: ${from} → ${a.stage} (undo by ${t.actor.name})`, "Audit");
    return { stage: a.stage };
  });
  const addPbc = manage(async (_d, t, rec, b, _p, members) => {
    const a = rec.data; const item = txt(b.item, 300); if (!item) invalid("Request description is required.");
    const m = b.ownerId ? members.find((x) => x.id === str(b.ownerId, 100)) : null; if (m?.role === "auditor") invalid(AUDIT_ITEM_AUDITOR);
    const id = `PBC-${await t.next("audit-pbc", 0)}`;
    a.pbc.push({ id, item, owner: m?.name ?? (txt(b.owner, 80) || "Unassigned"), ownerId: m?.id, by: t.actor.name, byId: t.actor.id, status: "Requested" }); await save(t, rec);
    await t.audit("audit.pbc.added", `${a.id}: ${item}`, "Audit");
    if (m && m.id !== t.actor.id) await t.notify(m.id, auditItemText(t.actor.name, a.name, item), modAllowed(m.role, "work") ? "/ws/work" : undefined);
    return { id };
  }, { members: true });
  const advancePbc = manage(async (_d, t, rec, _b, p) => {
    const a = rec.data; const x = a.pbc.find((y) => y.id === str(p[4], 20)) ?? missing("Request");
    x.status = x.status === "Requested" ? "Outstanding" : x.status === "Outstanding" ? "Received" : "Requested"; await save(t, rec);
    await t.audit("audit.pbc.updated", `${a.id}: ${x.id} ${x.status}`, "Audit");
    return { status: x.status };
  });
  const promote = manage(async (_d, t, rec, _b, p) => {
    const a = rec.data; const f = a.findings.find((y) => y.id === str(p[4], 20)) ?? missing("Finding");
    if (f.issue || f.status === "Closed" || f.status === "Rejected") invalid("This finding cannot become an issue.");
    const iss = await createIssueIn(t, { title: f.title.slice(0, 200), sev: SEVS.includes(f.sev) ? f.sev : "High", owner: { id: t.actor.id, name: t.actor.name }, dueDate: isoDayOf(t.now + 14 * 86400_000), source: `${a.id}/${f.id}` });
    const wasDraft = f.status === "Draft";
    f.issue = iss.id; f.status = "Open"; f.acceptedBy = t.actor.name; f.acceptedAt = isoDayOf(t.now); await save(t, rec);
    await t.audit("audit.finding.promoted", `${a.id} ${f.id} → ${iss.id}${wasDraft ? ` (accepted draft by ${f.draftedBy})` : ""} by ${t.actor.name}`, "Audit");
    if (wasDraft) await tellAuditor(t, a, f.draftedById, `${t.actor.name} accepted your finding ${f.id} on ${a.name} as issue ${iss.id}.`);
    return { issue: iss.id };
  });
  const reject = manage(async (_d, t, rec, b, p) => {
    const a = rec.data; const f = a.findings.find((y) => y.id === str(p[4], 20)) ?? missing("Finding");
    if (f.status !== "Draft") invalid("Only a drafted finding can be declined.");
    const reason = txt(b.reason, 500); if (reason.length < 10) invalid("A reason of at least 10 characters is required.");
    f.status = "Rejected"; f.rejectedReason = reason; f.rejectedBy = t.actor.name; await save(t, rec);
    await t.audit("audit.finding.rejected", `${a.id} ${f.id} by ${t.actor.name}: ${reason}`, "Audit");
    await tellAuditor(t, a, f.draftedById, `${t.actor.name} declined your finding ${f.id} on ${a.name}: ${reason.slice(0, 120)}`);
    return {};
  });
  const respond = manage(async (_d, t, rec, b, p) => {
    const a = rec.data; const x = a.irs.find((y) => y.id === str(p[4], 20)) ?? missing("Request");
    if (x.status !== "Open") invalid("The request is not open.");
    const resp = txt(b.response, 500); if (resp.length < 5) invalid("A response of at least 5 characters is required.");
    x.status = "Answered"; x.response = resp; x.answeredBy = t.actor.name; await save(t, rec);
    await t.audit("audit.ir.answered", `${a.id} ${x.id} by ${t.actor.name}`, "Audit");
    await tellAuditor(t, a, x.byId, `${t.actor.name} answered your information request ${x.id} on ${a.name}.`);
    return {};
  });
  /** Management closes an answered request (so a request the auditor never closes cannot block completion); the engagement's lead auditor
   *  closes any (owner decision 2026-12-06: closing stays with the lead; another assigned auditor is refused and told so). */
  const closeIr = wsRoute(h, "audits", async (d, r, c) => tx(d, c, async (t) => {
    await sweepAudits(t); const rec = await load(t, r.path[2]); const a = rec.data; const me = c.actor;
    if (me.role === "auditor" && !liveFor(a, me.id, isoDayOf(t.now), t.now)) missing("Audit"); // nothing about another engagement is revealed
    if (a.stage === "Complete") invalid("This engagement is complete and locked.");
    if (me.role === "auditor" && a.access.auditorId !== me.id) refuse(leadOnlyBlock("closeIr", a.access.auditor ?? ""));
    const x = (me.role === "auditor" ? workFor(a, me.id).irs : a.irs).find((y) => y.id === str(r.path[4], 20)) ?? missing("Request"); // one not handed over does not exist for them
    if (x.status === "Closed") invalid("The request is already closed.");
    if (me.role !== "auditor") {
      refuse(manageBlock(me.role));
      if (x.status !== "Answered") refuse("This request has no answer yet. Respond to it first, then close it.");
    }
    x.status = "Closed"; x.closedBy = me.name; await save(t, rec);
    await t.audit("audit.ir.closed", `${a.id} ${x.id} by ${me.name}`, "Audit");
    return ok({ ok: true });
  }));
  const raiseIr = auditor(async (t, rec, b) => {
    const a = rec.data; const item = txt(b.item, 500); if (item.length < 5) invalid("Describe what you need (at least 5 characters).");
    const id = `IR-${await t.next("audit-ir", 0)}`;
    a.irs.push({ id, item, by: t.actor.name, byId: t.actor.id, at: isoDayOf(t.now), status: "Open", response: "" }); await save(t, rec);
    await t.audit("audit.ir.raised", `${a.id} ${id} by ${t.actor.name}`, "Audit");
    await tellAboutRecord(t, [a.createdById], "audits", auditPath(a), `${t.actor.name} raised an information request on ${a.name}: ${item.slice(0, 120)}`);
    return { id };
  });
  /** Phase 4e: management sets the engagement type and the period it covers; fixed once the populations are frozen. */
  const setPeriod = manage(async (_d, t, rec, b) => {
    const a = rec.data; if (a.populationsFrozen) invalid("The populations are frozen, so the period is fixed.");
    const from = str(b.periodFrom, 10), to = str(b.periodTo, 10); const bad = auditPeriodBlock(b.type, from, to); if (bad) invalid(bad);
    const before = a.type ? auditPeriodText(a.type, a.periodFrom ?? "", a.periodTo ?? "") : "not set";
    a.type = b.type as AuditType; a.periodFrom = from; a.periodTo = to; const now = auditPeriodText(a.type, from, to); await save(t, rec);
    await t.audit("audit.period.set", `${a.id}: ${before} → ${now} by ${t.actor.name}`, "Audit");
    await tellAssigned(t, a, `${a.name}: the engagement is now ${now}.`);
    return { period: now };
  });
  /** Phase 4e (gap M2): an assigned auditor's verdict on evidence shared with the engagement, Sufficient or Insufficient, for the version
   *  they looked at; Insufficient says why. Management is told. */
  const verdict = auditor(async (t, rec, b, p) => {
    const a = rec.data; const eid = str(p[4], 40);
    if (!sharedOf(a).evidence.includes(eid)) missing("Evidence");
    const got = await t.get<Evidence>("evidence", eid); const ev = got ? auditorVersion(got.data) : null; if (!ev) missing("Evidence"); // BP-013: the version they see
    const v = str(b.verdict, 20); if (!(EVIDENCE_VERDICTS as readonly string[]).includes(v)) invalid("Choose Sufficient or Insufficient.");
    const comment = txt(b.comment, 1000); if (v === "Insufficient" && comment.length < 10) invalid("Say what is missing (at least 10 characters).");
    const { before = [], ...was } = a.verdicts?.[eid] ?? {}; const kept = "byId" in was && was.byId !== t.actor.id ? [...before, was as Verdict].slice(-VERDICTS_KEPT) : before;
    a.verdicts = { ...(a.verdicts ?? {}), [eid]: { verdict: v as Verdict["verdict"], comment, by: t.actor.name, byId: t.actor.id, at: isoDayOf(t.now), ver: ev!.ver, ...(kept.length ? { before: kept } : {}) } };
    const held = a.access.earlier; if (held?.verdicts.includes(eid)) held.redone = [...new Set([...(held.redone ?? []), eid])]; // the engagement's auditors see this one
    await save(t, rec);
    await t.audit("audit.evidence.verdict", `${a.id} ${eid} v${ev!.ver}: ${v} by ${t.actor.name}${comment ? `: ${comment.slice(0, 200)}` : ""}`, "Audit");
    const said = `${t.actor.name} found evidence ${eid} ${v.toLowerCase()} for ${a.name}${v === "Insufficient" ? `: ${comment.slice(0, 120)}` : "."}`;
    await tellAboutRecord(t, [a.createdById], "audits", auditPath(a), said); if (ev!.byId !== a.createdById) await tellAboutRecord(t, [ev!.byId], "evidence", `/ws/evidence/${eid}`, said);
    return { verdict: v };
  });
  /** Phase 4e (gaps M2, M3), owner decision 2026-12-29: a control test on a control shared with the engagement, during fieldwork or reporting,
   *  in two steps. First the procedure, the population and the sample a stored seed picks; the result comes later, for those items. */
  const testing = (a: Audit) => { if (a.stage !== "Fieldwork" && a.stage !== "Reporting") invalid("Control testing takes place during fieldwork or reporting."); };
  const drawTest = auditor(async (t, rec, b) => {
    const a = rec.data; testing(a); if (b.result !== undefined) invalid(DRAW_FIRST);
    const ctrl = str(b.controlId, 40); if (!sharedOf(a).controls.includes(ctrl)) missing("Control");
    const procedure = txt(b.procedure, 1000); const bad = engagementSampleBlock({ procedure, population: b.population, sample: b.sample }); if (bad) invalid(bad);
    const drawn = workFor(a, t.actor.id).tests.find((x) => !x.result && x.ctrl === ctrl && sameProcedure(x.procedure ?? "", procedure)); if (drawn) invalid(sampleDrawnBlock(drawn.id, drawn.byId === t.actor.id || a.access.auditorId === t.actor.id ? "" : drawn.by));
    const seed = randomBytes(8).toString("hex"); const population = Number(b.population), sample = Number(b.sample); const id = `ET-${await t.next("audit-test", 0)}`;
    const test: EngagementTest = { id, ctrl, procedure, population, sample, seed, picked: pickSample(seed, population, sample), note: "", by: t.actor.name, byId: t.actor.id, at: isoDayOf(t.now) };
    a.tests = [...(Array.isArray(a.tests) ? a.tests : []), test]; await save(t, rec);
    await t.audit("audit.test.sample.drawn", `${a.id} ${id} ${ctrl}: sample ${sample} of ${population} (seed ${seed}) by ${t.actor.name}`, "Audit");
    return { id, picked: test.picked, seed };
  });
  /** The test a step is for: one the auditor sees, drawn by them or on an engagement they lead, whose result is not recorded yet. */
  const openTest = (t: WsTx, a: Audit, id: unknown): EngagementTest => {
    testing(a); const x = workFor(a, t.actor.id).tests.find((y) => y.id === str(id, 20)) ?? missing("Test");
    if (x.byId !== t.actor.id && a.access.auditorId !== t.actor.id) refuse(testWorkBlock(x.by));
    if (x.result) invalid(TEST_RESULT_RECORDED); return x;
  };
  /** The second step: the result for the stored sample (`seed` says which one the auditor looked at), once. An exception is described and
   *  management is told. */
  const recordTest = auditor(async (t, rec, b, p) => {
    const a = rec.data; const x = openTest(t, a, p[4]); const note = txt(b.note, 1000);
    const bad = engagementResultBlock({ result: b.result, note }); if (bad) invalid(bad);
    if (str(b.seed, 40) !== x.seed) throw new WsRefused(SAMPLE_CHANGED, 409);
    Object.assign(x, { result: b.result, note, resultBy: t.actor.name, resultAt: isoDayOf(t.now) }); await save(t, rec);
    await t.audit("audit.test.recorded", `${a.id} ${x.id} ${x.ctrl}: ${x.result}, sample ${x.sample} of ${x.population} (seed ${x.seed}) by ${t.actor.name}`, "Audit");
    if (x.result === "Exception") await tellAboutRecord(t, [a.createdById], "audits", auditPath(a), `${t.actor.name} noted an exception testing ${x.ctrl} for ${a.name}: ${note.slice(0, 120)}`);
    return { id: x.id, result: x.result };
  });
  /** A stored sample is drawn again only with a reason (the population or the size may be corrected with it). The audit log keeps the reason
   *  and both seeds; the test keeps the samples drawn before. */
  const redrawTest = auditor(async (t, rec, b, p) => {
    const a = rec.data; const x = openTest(t, a, p[4]); const reason = txt(b.reason, 500); const why = textBlock(reason, 10, REDRAW_REASON); if (why) invalid(why);
    const next = { procedure: x.procedure, population: b.population ?? x.population, sample: b.sample ?? x.sample }; const bad = engagementSampleBlock(next); if (bad) invalid(bad);
    const was = { population: x.population, sample: x.sample, seed: x.seed }; const seed = randomBytes(8).toString("hex"); const population = Number(next.population), sample = Number(next.sample);
    Object.assign(x, { population, sample, seed, picked: pickSample(seed, population, sample), redraws: [...(x.redraws ?? []), { ...was, at: isoDayOf(t.now), by: t.actor.name, reason }] }); await save(t, rec);
    await t.audit("audit.test.sample.redrawn", `${a.id} ${x.id} ${x.ctrl}: sample ${was.sample} of ${was.population} (seed ${was.seed}) → ${sample} of ${population} (seed ${seed}) by ${t.actor.name}; reason: ${reason}`, "Audit");
    return { id: x.id, picked: x.picked, seed };
  });
  const draft = auditor(async (t, rec, b) => {
    const a = rec.data; const title = txt(b.title, 500); if (title.length < 10) invalid("Finding must be at least 10 characters.");
    const sev = str(b.sev, 10); if (!SEVS.includes(sev)) invalid("Unknown severity.");
    const id = `F-${await t.next("audit-finding", 0)}`;
    a.findings.push({ id, title, sev, status: "Draft", rec: txt(b.rec, 500), issue: "", draftedBy: t.actor.name, draftedById: t.actor.id }); await save(t, rec);
    await t.audit("audit.finding.drafted", `${a.id} ${id} (${sev}) by ${t.actor.name}`, "Audit");
    await tellAboutRecord(t, [a.createdById], "audits", auditPath(a), `${t.actor.name} drafted a finding on ${a.name} for your decision.`);
    return { id };
  });
  /** The engagement report (draft), for management and the engagement's lead auditor while access is live (owner decision 2026-12-06: the
   *  report stays with the lead; another assigned auditor is refused and told so; anyone else gets "not found"). It passes the checks of an
   *  export of Audits (packs.ts). The lead has that permission for it on both plans, until the company takes External Auditor off who may export
   *  Audits (DECISIONS.md, 26; lib/exportPolicy.ts leadMayReport). */
  const report = wsRoute(h, "audits", async (d, r, c) => {
    const lead = c.actor.role === "auditor";
    const open = async (t: WsTx) => {
      const { data: a } = await load(t, r.path[2]);
      if (lead ? !liveFor(a, c.actor.id, isoDayOf(t.now), t.now) : !!manageBlock(c.actor.role)) missing("Audit");
      if (lead && a.access.auditorId !== c.actor.id) refuse(leadOnlyBlock("report", a.access.auditor ?? ""));
      return a;
    };
    const { id } = await tx(d, c, open); // whether it is theirs at all, before what they may export
    const pass = await packCheck(d, r, c, ENGAGEMENT_REPORT, { lead }); if ("refused" in pass) return pass.refused;
    const { a, head, file } = await tx(d, c, async (t) => {
      const all = await open(t); const { cell, ...p } = packText();
      const work = lead ? workFor(all, c.actor.id) : null; const a = work ? { ...all, irs: work.irs, findings: work.findings, tests: work.tests, verdicts: work.verdicts, earlierHeld: work.any } : all; // the lead's report holds what they see
      const lines = [`${cell(a.id, "Name", a.name)} (DRAFT REPORT)`, "", ...reportLines(engagementReport(a, cell)),
        `Generated ${new Date(t.now).toISOString().slice(0, 16).replace("T", " ")} UTC by ${c.actor.name}. Draft only: requires review by qualified personnel before use.`];
      const head = await t.auditHead(); // GAP-069: the company log's head when the report was made, to check the log against later
      lines.push(`Company audit log chain head: entry ${head.n}, SHA-256 ${head.hash}, recorded ${head.at}. Keep it: an admin can check the log still contains it (Audit log, Chain integrity).`);
      return { a, head, file: p.file(`${a.id}-report.txt`, lines.join("\n") + "\n") };
    });
    return packDone(d, r, c, ENGAGEMENT_REPORT, pass, { rows: file.rows, body: { fileName: file.fileName, content: file.content }, rest: file.rest, filter: { q: id } },
      (t, about, cat) => t.audit("audit.report.generated", `${a.id} ${a.name}; chain head ${head.n}; ${about}`, cat ?? "Audit"));
  });
  /** A risk register snapshot management shared with this engagement (GAP-021), for its assigned auditors (the lead and the others) while
   *  access is live and, as in Risk, for Company Admins only among management (GAP-022: an Owner reads neither the stored content nor the
   *  taker's id here). */
  const snapshot = wsRoute(h, "audits", async (d, r, c) => tx(d, c, async (t) => {
    if (c.actor.role !== "auditor") refuse(roleBlock(c.actor.role, SNAPSHOT_READ, "admin"));
    const rec = await load(t, r.path[2]); const a = rec.data;
    if (c.actor.role === "auditor" && !liveFor(a, c.actor.id, isoDayOf(t.now), t.now)) missing("Audit");
    const s = (await t.get<RiskSnapshot>("risk-snapshot", str(r.path[4], 20))) ?? missing("Snapshot");
    if (!sharedSnapshotsOf(a).includes(s.id)) missing("Snapshot");
    await t.audit("risk.register.snapshot.downloaded", `${s.id} (SHA-256 ${s.data.sha256}) for ${a.id} by ${c.actor.name}`, "Risk");
    return ok(c.actor.role === "auditor" ? withoutMemberIds(s.data) : s.data); // the external auditor: names, never member ids
  }));

  /** GAP-071: a Company Admin shares one period of the company audit log with this engagement's auditor (`from` and `to`: calendar days
   *  where they are), shares another in its place, or stops sharing it (`on: false`). Only a Company Admin, who reads the log: an Owner
   *  manages the engagement but does not read the log. A completed engagement is locked. */
  const shareLog = wsRoute(h, "audits", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, LOG_SHARE, "admin"));
    return tx(d, c, async (t) => {
      await sweepAudits(t); const rec = await load(t, r.path[2]); const a = rec.data; const was = a.logShare;
      if (a.stage === "Complete") invalid("This engagement is complete and locked.");
      const tell = (text: string) => tellAssigned(t, a, text);
      if (r.body.on === false) {
        if (!was) return ok({ ok: true, logShare: null });
        delete a.logShare; await save(t, rec);
        await t.audit("audit.log.unshared", `${a.id} ${a.name}: audit log ${was.from} to ${was.to} by ${t.actor.name}`, "Audit");
        await tell(`${t.actor.name} stopped sharing the audit log with you on ${a.name}.`);
        return ok({ ok: true, logShare: null });
      }
      const from = txt(r.body.from, 10); const to = txt(r.body.to, 10); const tz = t.actor.tz;
      const why = logPeriodBlock(from, to, localDayOf(t.now, tz)); if (why) invalid(why);
      if (was && was.from === from && was.to === to) return ok({ ok: true, logShare: was });
      const dayBefore = isoDayOf(Date.parse(from + "T00:00:00Z") - 86_400_000);
      a.logShare = { from, to, fromAt: endOfLocalDay(dayBefore, tz), toAt: endOfLocalDay(to, tz), by: t.actor.name, at: stamp(t.now) }; await save(t, rec);
      await t.audit("audit.log.shared", `${a.id} ${a.name}: audit log ${from} to ${to} by ${t.actor.name}${was ? ` (was ${was.from} to ${was.to})` : ""}`, "Audit");
      await tell(`${t.actor.name} shared the audit log from ${from} to ${to} with you on ${a.name}.`);
      return ok({ ok: true, logShare: a.logShare });
    });
  });
  const LOG_PAGE = 200;
  /** GAP-071: the period of the company audit log shared with this engagement, for its assigned External Auditor while access is live:
   *  newest first, LOG_PAGE entries read at a time (`before/<entry number>` for older ones; `next` names it). Another auditor's engagement, or
   *  one whose access is not live, does not exist for them; with no period shared there is nothing to read. Entries that name another
   *  engagement are left out. Names only, never member ids. Every page read is recorded (audit.log.read). */
  const readLog = wsRoute(h, "audits", async (d, r, c) => {
    if (c.actor.role !== "auditor") refuse(LOG_READ_AUDITOR_ONLY);
    const before = r.path[4] === "before" ? Number(r.path[5]) : null;
    if (before !== null && (!Number.isSafeInteger(before) || before < 1)) return err(400, "Not a valid page.");
    // the delegator's name for "X on behalf of Y", as Audit Logs shows it; read before the unit of work (connGuard.ts)
    const names = new Map((await d.dir.members(c.actor.tenantId, c.actor.id)).map((m) => [m.userId, m.person]));
    return tx(d, c, async (t) => {
      const rec = await load(t, r.path[2]); const a = rec.data;
      if (!liveFor(a, c.actor.id, isoDayOf(t.now), t.now)) missing("Audit"); // the lead or another assigned auditor, while access is live
      const p = a.logShare ?? missing("Shared audit log");
      const page = await t.auditPeriod(p.fromAt, p.toAt, before, LOG_PAGE + 1);
      const read = page.slice(0, LOG_PAGE); const next = page.length > LOG_PAGE ? read[read.length - 1].chainN : null;
      const work = workFor(a, c.actor.id); const rows = read.filter((e) => !namesOtherEngagement(`${e.action} ${e.target}`, a.id) && !work.hides(e, c.actor.name)); // nor another auditor's work that was not handed over
      await t.audit("audit.log.read", `${a.id} ${a.name}: ${rows.length} entr${rows.length === 1 ? "y" : "ies"} of ${p.from} to ${p.to}${before ? ` before entry ${before}` : ""} by ${c.actor.name}`, "Audit", false, { record: { kind: "audit", id: a.id } });
      return ok({ period: { from: p.from, to: p.to }, entries: rows.map((e) => shape(logEntryForAuditor(e), (id) => names.get(id) ?? "Former member")), next });
    });
  });

  /* ----- the company audit log (company admins; an Internal Auditor reads its entries) ----- */
  /** `exporting`: what is exported. The hour's limit is said before the person is asked to confirm who they are, and holds again in the unit of
   *  work, where parallel requests take turns; a refused export is recorded in a unit of work of its own. */
  const logRoute = (fn: (d: Deps, t: WsTx, b: Record<string, unknown>, q: Record<string, unknown>) => Promise<unknown>, exporting = "") => wsRoute(h, "auditlog", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "reading the audit log", "admin"));
    // WS3: the log's own exports (with their chain heads) pass the company's export permission for the audit log and a fresh step-up
    const full = async () => { await tx(d, c, (t) => t.audit("auditlog.export.refused", `${exporting}: more than ${LOG_EXPORTS} exports this hour`, "System")); return err(400, exportsFull(d.now())); };
    if (exporting && (await tx(d, c, (t) => t.counted(exportHour(t.now)))) >= LOG_EXPORTS) return full();
    if (exporting) { const gate = await exportGate(d, r, c, "auditlog", STEP_UP_AUDITLOG); if (gate) return gate; } // phase 3c-1: the step-up when the company keeps it on
    try { return await tx(d, c, async (t) => ok(await fn(d, t, r.body, r.body))); } catch (e) { if (e instanceof ExportsFull) return full(); throw e; }
  });
  /** WS1: `name` turns the delegator's user id (on_behalf_of) into their name for the screen ("X on behalf of Y"); never an id. */
  const shape = (e: CompanyAuditEntry, name?: (id: string) => string) => ({ seq: e.chainN, at: new Date(e.at).toISOString().slice(0, 16).replace("T", " "), /** WS7: the instant, shown in the reader's zone */ atMs: e.at, actor: e.actor, action: e.action, target: e.target, cat: e.cat, hash: e.hash, prev: e.prevHash,
    ...(e.v ? { v: e.v } : {}), ...(e.piiHash ? { piiHash: e.piiHash } : {}), ...(e.redacted ? { redacted: true } : {}), ...(e.onBehalfOf && name ? { onBehalfOf: name(e.onBehalfOf) } : {}) });
  /** Company admins, and the holder of the Internal Auditor duty in force (SOD_MATRIX section 25): the entries only, the reasons for
   *  suspensions withheld as for any reader who is not an admin; never the packages, the RoPA register or its requests. */
  const logData = wsRoute(h, "auditlog", async (d, _r, c) => {
    const admin = c.actor.role === "admin"; if (!admin && !c.actor.duties?.includes("internal_auditor")) refuse(roleBlock(c.actor.role, "reading the audit log", "admin"));
    // the company's people by id (every status: an entry made by delegation names its delegator), read before the unit of work (connGuard.ts)
    const names = new Map((await d.dir.members(c.actor.tenantId, c.actor.id)).map((m) => [m.userId, m.person]));
    return tx(d, c, async (t) => {
      const page = await t.auditPage(null, 500);
      const log = { entries: page.map((e) => shape(admin ? e : withoutSuspensionReason(e), (id) => names.get(id) ?? "Former member")), verification: (await t.get<{ at: string; by: string; firstBad: number | null; entries: number }>("audit-verify", "last"))?.data ?? null };
      if (!admin) return ok(log);
      return ok({
        ...log,
        packages: (await t.list<{ id: string; at: string; by: string; entries: number; sha: string }>("audit-package")).map((x) => x.data).reverse(),
        // GAP-072: the RoPA register's requests (ropa.ts), so an approver arriving from My Work sees them on any Audit Logs view
        ropaApprovals: await approvalsView(t, ROPA_KINDS, names),
        // and the register's activities by the reference each was adopted from (the log's suggested "RoPA activity" column)
        ropa: (await t.list<RopaActivity>(ROPA_KIND)).map((x) => ({ id: x.data.id, template: x.data.template, status: x.data.status })),
      });
    });
  });
  /** Verifies every entry, then the newest against the chain's head; with `expectedHead` ({n, hash} from an earlier export, package or
   *  report), also whether the log still contains it (GAP-069). */
  const verify = logRoute(async (_d, t, b) => {
    const expect = parseExpectedHead(b.expectedHead); if (expect === "invalid") return invalid(EXPECTED_HEAD_FORMAT);
    const check = await t.auditCheck(expect); const bad = check.firstBad; const n = check.entries;
    const last = { at: stamp(t.now), by: t.actor.name, firstBad: bad, entries: n, reason: check.reason }; const prev = await t.get("audit-verify", "last");
    if (prev) await t.update("audit-verify", "last", last, prev.version); else await t.insert("audit-verify", "last", last);
    await t.audit("auditlog.chain.verified", chainText(check) + (check.anchor ? `; ${anchorText(check.anchor)}` : ""), "System");
    return { intact: bad == null && (!check.anchor || check.anchor.contained), entries: n, firstBad: bad, reason: check.reason, head: check.head, ...(check.anchor ? { anchor: check.anchor } : {}) };
  });
  /** LOG-05: a signed checkpoint (the JSON the platform stored or emailed). The signature first (refused: nothing is read), then only this
   *  company's line against its chain. The answer names this company's line only. Recorded as auditlog.checkpoint.verified. */
  const checkpoint = logRoute(async (d, t, b) => {
    const v = verifyHere(d, b.checkpoint);
    if (!("doc" in v)) {
      await t.audit("auditlog.checkpoint.verified", `refused (${v.reason}${v.kid ? `, key ${v.kid}` : ""})`, "System");
      return { valid: false, reason: v.reason, message: REFUSAL_TEXT[v.reason] };
    }
    const mine = v.doc.heads.find((x) => x.scope === t.actor.tenantId);
    const at = { createdAt: v.doc.createdAt, kid: v.doc.kid };
    if (!mine) {
      await t.audit("auditlog.checkpoint.verified", `${v.doc.createdAt.slice(0, 10)}, key ${v.doc.kid}: signature valid; no line for this company`, "System");
      return { valid: true, ...at, line: null, intact: false, message: "The signature is valid, but this checkpoint has no line for your company: it was made before your company's audit log had entries, or for another company." };
    }
    const c = await t.auditCheck({ n: mine.n, hash: mine.hash }); const reason = lineReason(c.anchor, c.firstBad, mine.n);
    const result = { contained: reason === "ok", reason, chain: { firstBad: c.firstBad, reason: c.reason }, ...checkpointLineText({ n: mine.n, reason }) };
    await t.audit("auditlog.checkpoint.verified", `${v.doc.createdAt.slice(0, 10)}, key ${v.doc.kid}: signature valid; entry ${mine.n} ${reason === "ok" ? "intact" : `NOT intact (${reason})`}`, "System");
    return { valid: true, ...at, intact: reason === "ok", line: { companyRef: mine.companyRef, n: mine.n, hash: mine.hash, ...result } };
  });
  const exportLimit = async (t: WsTx) => { // an hourly counter taken under the counter's row lock, so parallel requests cannot all pass
    if ((await t.next(exportHour(t.now), 0)) > LOG_EXPORTS) throw new ExportsFull();
  };
  /** The newest 5,000 entries (newest first). */
  const newest = async (t: WsTx) => {
    const rows: CompanyAuditEntry[] = []; let before: number | null = null;
    for (let i = 0; i < 10; i++) { const page = await t.auditPage(before, 500); rows.push(...page); if (page.length < 500) break; before = page[page.length - 1].chainN; }
    return rows;
  };
  const exportLog = logRoute(async (_d, t, b) => {
    const format = str(b.format, 4); if (format !== "json" && format !== "csv") invalid("Choose JSON or CSV.");
    await exportLimit(t);
    const rows = await newest(t); const chainHead = await t.auditHead(); // GAP-069: the head the file was taken from
    const cell = csvCell; // the shared formula guard (lib/format.ts), as every other export
    const content = format === "json" ? JSON.stringify({ chainHead, entries: rows.map((e) => shape(e)) }, null, 2)
      : ["chain_n,at,actor,action,target,cat,hash,prev_hash,hash_v,pii_hash,redacted", ...rows.map((e) => [e.chainN, new Date(e.at).toISOString(), e.actor, e.action, e.target, e.cat, e.hash, e.prevHash, e.v ?? 1, e.piiHash ?? "", e.redacted ? "yes" : ""].map(cell).join(",")), headCsvLine(chainHead)].join("\r\n");
    await t.audit("auditlog.exported", `${rows.length} entries, ${format.toUpperCase()}; chain head ${chainHead.n}`, "System");
    return { fileName: `workspace-audit-log.${format}`, type: format === "json" ? "application/json" : "text/csv", content, chainHead };
  }, "audit log");
  const pack = logRoute(async (_d, t) => {
    await exportLimit(t);
    const rows = (await newest(t)).map((e) => shape(logEntryForAuditor(e))).reverse(); // made to be handed to an auditor
    const body = JSON.stringify(rows); const sha = createHash("sha256").update(body).digest("hex");
    const id = `WEXP-${String(await t.next("audit-package", 0)).padStart(3, "0")}`; const at = new Date(t.now).toISOString();
    const chainHead = await t.auditHead(); // GAP-069
    await t.insert("audit-package", id, { id, at: at.slice(0, 16).replace("T", " "), by: t.actor.name, entries: rows.length, sha, head: { n: chainHead.n, hash: chainHead.hash } });
    await t.audit("evidence.package.generated", `${id}, ${rows.length} entries, SHA-256 ${sha}; chain head ${chainHead.n}`, "System");
    return { fileName: `${id}.json`, chainHead, content: JSON.stringify({ package: id, generated: at, generatedBy: t.actor.name, entries: rows, manifest: { algorithm: "SHA-256", entries: rows.length, sha256: sha, firstBad: await t.auditVerify(), chainHead },
      note: "Evidence package for an auditor. manifest.sha256 is the SHA-256 of JSON.stringify(entries) (compact, no spaces); each entry also carries the server's own hash chain. Entries with v 2 hash piiHash (a salted hash of actor, target and client address) in place of those fields; redacted entries had a person erased (EDGE-19). Why a member was suspended or resumed is withheld: company admins read it in Selvara. manifest.chainHead is the head of the company's chain when the package was made: keep it outside Selvara; a company admin can later check the log still contains it (Audit log, Chain integrity), which detects entries removed or rewritten since." }, null, 2) };
  }, "evidence package");

  return {
    "GET ws/data/audits": data, "POST ws/audits": create,
    "POST ws/audits/:id/auditor-access": grant, "POST ws/audits/:id/auditors": assign, "POST ws/audits/:id/auditors/:uid/remove": unassign, "POST ws/audits/:id/shared": share, "POST ws/audits/:id/snapshots": shareSnapshot, "POST ws/audits/:id/auditor-access/end": end, "POST ws/audits/:id/auditor-access/revoke": revoke, "POST ws/audits/:id/populations/freeze": freeze,
    "POST ws/audits/:id/advance": advance, "POST ws/audits/:id/stage/undo": undoAdvance, "POST ws/audits/:id/pbc": addPbc, "POST ws/audits/:id/pbc/:pid/advance": advancePbc,
    "POST ws/audits/:id/period": setPeriod, "POST ws/audits/:id/evidence/:eid/verdict": verdict, "POST ws/audits/:id/tests": drawTest, "POST ws/audits/:id/tests/:tid/result": recordTest, "POST ws/audits/:id/tests/:tid/redraw": redrawTest,
    "POST ws/audits/:id/findings": draft, "POST ws/audits/:id/findings/:fid/issue": promote, "POST ws/audits/:id/findings/:fid/reject": reject,
    "POST ws/audits/:id/information-requests": raiseIr, "POST ws/audits/:id/information-requests/:rid/respond": respond, "POST ws/audits/:id/information-requests/:rid/close": closeIr,
    "POST ws/audits/:id/report": report, "GET ws/audits/:id/snapshots/:sid": snapshot,
    "POST ws/audits/:id/log-share": shareLog, "GET ws/audits/:id/log": readLog, "GET ws/audits/:id/log/before/:n": readLog,
    "GET ws/data/auditlog": logData, "POST ws/auditlog/verify": verify, "POST ws/auditlog/checkpoint": checkpoint, "POST ws/auditlog/exports": exportLog, "POST ws/auditlog/packages": pack,
  };
}
