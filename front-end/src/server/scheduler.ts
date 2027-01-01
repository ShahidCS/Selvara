/* Server-only. The scheduler (DECISIONS.md "Role journeys review" item 9; ROLE_JOURNEYS_REVIEW.md section 13.4; migration 0036).
   - One Vercel cron calls GET /api/cron/tick with "Authorization: Bearer <CRON_SECRET>" (the purge job's secret and check): once a day at
     04:07 UTC while Vercel is on the Hobby plan, which allows daily cron jobs only (exception EX-11), every hour on a paid plan. Without
     CRON_SECRET (at least 32 characters) it answers 503 and nothing runs; a wrong secret gets 403.
   - Each tick runs the hourly jobs, and the daily jobs in the tick of DAILY_HOUR_UTC, so a daily schedule must fire in that hour (the test
     in scheduler.test.ts reads vercel.json). Every job is idempotent: what it records or sends is
     stamped (a `job-stamp` workspace record per thing and stage, or the record's own state), so a second run, or a run the next hour after a
     failed one, sends nothing twice.
   - A company's jobs run inside that company (its own context and row level security, as any request), each job in its own unit of work: a
     failure in one job or company is logged and the rest go on. Entries are written by "System"; notices carry titles and ids only, never
     record content.
   - The run is recorded in the platform's log: `system.job.run` (counts per job) and `system.job.failed` (job and count of failures, never
     whose), through the database function only the scheduled jobs may call (0036 scheduler_log).
   - BP-011 (migration 0047): the last completed run is kept (when, counts per job), and so is the last one that had the daily jobs, which an
     hourly run after it must not hide. A run with a failed job is told to every active platform super admin, by email and in the app (job
     names and counts only); a failure to tell never fails the run. GET /api/system/jobs answers an outside monitor: 200 while the last run
     with the daily jobs is under 26 hours old and neither run had a failed job (lib/schedulerRun.ts), else 503.
   - One time limit for the whole run (runTime.ts RUN_MS, 45 of the function's 60 seconds). After it no company is started; the next run, in
     any hour, starts with the company after the last one finished and runs the daily jobs the ones left over still miss. The companies left
     are counted in the run, which is then failed: told and shown as one with a failed job. The jobs that keep their own list of companies
     run first, in a third of the time, each with its share of it. The audit chain check runs last, in what remains (CHECK_MS is kept for
     it); one that did not finish, or had no time, is owed: the next run, in any hour, does it before the companies. A job's emails have a
     time limit of their own.
   - A run saves where the next one goes on before each job with its own list and each company it starts (lib/schedulerRun.ts RunStarted), so
     one that is killed (the function stops at 60 seconds) moves past what it was at: the next run, in any hour, does the rest first and that
     last, and in a company its jobs one by one, so that the job that stopped it keeps back neither another company nor another job. The
     killed run is failed for GET system/jobs, is told to the super admins when the next run starts, and makes that run failed too.
   - A job stops at UNIT_MAX things in one unit of work (jobStamp.ts); one that says it has `more` runs again at once, each unit of work
     committed on its own, while the run has time.
   - Jobs that need data Selvara does not hold yet (KRIs) are listed with `ready: false` and run nothing. Jobs 1 and 3
     (control test due, evidence validity) run since phase 4c (server/controlJobs.ts). */
import { auditChainCheck, auditCheckpointJob, BUDGET_MS } from "./auditChainJob";
import { domainRecheck } from "./domains";
import { samlCertificateExpiry } from "./sso/connection";
import { FOUR_EYES_DECIDED_IN, POLICY_APPROVE_KIND, SERVER_KINDS, delegationRecipients, isoDayOf } from "@/lib/rulesWs";
import { dutiesOf, type Duty } from "@/lib/duties";
import { effectiveAll, settingOf, type SettingValue, type Tier } from "@/lib/governance";
import { POLICY_REVIEW_DUE_DAYS, reviewDayMs } from "@/lib/policyStatus";
import type { Deps } from "./types";
import { cronAuthorized, cronSecretOf } from "./purge";
import { logFailure } from "./errors";
import { mailConfigured, sendMail, type Template } from "./mail";
import { COMPANIES, failedJobs, placeOf, runResult, stoppedRun, type JobCount, type RunPlace, type RunStarted, type SchedulerRun } from "@/lib/schedulerRun";
import { mailMs, RUN_MS, sendWithin, Turns } from "./runTime";
import { randomUUID } from "node:crypto";
import { WsConflict, type Actor, type WsTx } from "./ws/store";
import { sweepRisk, type Risk } from "./ws/risk";
import { decayStale, sweepExceptions } from "./ws/assurance";
import { acknowledgesPolicies, keptOutOfNext, sweepPolicies, type Policy } from "./ws/policies";
import { PEOPLE_KINDS, sweepPeople } from "./ws/people";
import { EXPIRED_TOLD_MS, recordPath, requestLink, sweepApprovals, tellAboutRecord } from "./ws/common";
import { sweepAccess } from "./ws/access";
import { delegationMail, sweepDelegations, type Delegation } from "./ws/delegation";
import { sweepIncidents } from "./ws/incidents";
import { namedIn, remindersFor, tellApproverGone, type Deciders } from "./ws/namedApprover";
import { sweepTeam } from "./expiry";
import type { Issue } from "./ws/issues";
import { runReminders } from "./ws/evidenceRequests";
import { OWN_EXPIRY } from "@/lib/requestPath";
import { BREACH_SETTING, breachSettingOf } from "@/lib/incidentDecision";
import { riskReviewDue, riskReviewIsDue } from "@/lib/riskReview";
import { bandOf, curScore } from "./ws/fields";
import { ackersOf, contentHash } from "./ws/policyReading";
import { mailRefused, once, stamp, UNIT_MAX, unstamped } from "./jobStamp";
import { managerOf } from "@/lib/managers";
import { accessRecertification, agentCertification, aiSystemReview, vendorDocExpiry, vendorReassessment } from "./reviewJobs";
import { remindWaiting } from "./platformNotices";
import { remindClosing, remindErasures } from "./closureNotices";
import { controlTestDue, evidenceValidity } from "./controlJobs";
import { MAILS_MAX, accessGrantExpiry, adminsLeftCheck, auditorAccess, billingContactLeft, dormantMembers, contractorEnds, mail, ssoRequirementPause, suspendedMembers, trustGrantExpiry, vendorLinkReminders, type ExpiryCtx } from "./expiryJobs";

const DAY = 86_400_000;
/** The hour (UTC) whose tick also runs the daily jobs. */
export const DAILY_HOUR_UTC = 4;
/** Approval reminders: at half and at nine tenths of a request's window (job 21). */
export const APPROVAL_STAGES = [50, 90] as const;
/** Policy acknowledgement: a member is reminded once a published version has waited this long for them (job 10). */
export const ACK_REMIND_DAYS = 7;
/** Issue SLA: past due, the owner is told; this many days later, the person who raised it and the company admins too (job 11). */
export const ISSUE_ESCALATE_DAYS = 7;

export type Cadence = "hourly" | "daily";
/** What a company's job gets: the company, its active members, read before its unit of work (connGuard.ts), the settings in force, and (phase
 *  3a) the work to do once the job's unit of work committed (ending a membership, then emails): dropped when it fails or conflicts. */
export type JobCtx = ExpiryCtx & { settings: Record<string, SettingValue>; /** The company's plan tier. */ tier: Tier; /** Each member's duties in force (lib/duties.ts), by user id. */ duties: Map<string, readonly Duty[]> };
export interface Job {
  n: number; id: string; name: string; cadence: Cadence; ready: boolean;
  /** Why the job runs nothing yet, or what it leaves to later work. */ note?: string;
  /** One company, in one unit of work; returns how many things it recorded or sent (`c.more`: it has more to do, in another one). */ company?: (t: WsTx, c: JobCtx) => Promise<number>;
  /** Every company at once (a job that keeps its own list of companies): one company's error never stops the rest, so it is counted here. `turns`: the run's time and its place. */ all?: (d: Deps, turns: Turns) => Promise<JobCount>;
  /** Runs after the companies, with the time that remains; before them when the last run did not finish it. */ last?: true;
  /** An `all` job that goes through no companies: it takes no share of the time of those that do. */ noShare?: true;
}


/** Why the owner of a record that is due is not told: they are not an active member, or their role opens neither the module nor My Work.
 *  Undefined: they are told. */
const ownerAway = (c: JobCtx, id: string | null | undefined, mod: string): string | undefined => {
  const m = c.members.find((x) => x.id === id); if (m) return recordPath(m.role, mod, "") === undefined ? "their role does not open it" : undefined;
  return !id ? "no owner" : (c.suspended ?? []).some((x) => x.id === id) ? "suspended" : "no longer a member";
};
/** A record that is due and whose owner is not told (`owner`: their name as the record has it; `why`: ownerAway): the company admins, who can
 *  give it a new owner, get one notice for all of a kind that the job finds, never one each. */
interface Ownerless { id: string; owner: string; why: string }
async function tellOwnerless(t: WsTx, c: JobCtx, what: "Review due" | "Overdue", one: string, page: string, xs: readonly Ownerless[]) {
  if (!xs.length) return;
  const who = (x: Ownerless) => `(${x.owner && x.why !== "no owner" ? `${x.owner.slice(0, 25)}, ` : ""}${x.why})`;
  const names = xs.slice(0, 3).map((x) => `${x.id} ${who(x)}`).join(", "); const more = xs.length > 3 ? ` and ${xs.length - 3} more` : "";
  const text = xs.length === 1 ? `${what}: ${one} ${xs[0].id}, whose owner cannot act on it ${who(xs[0])}. Give it a new owner.`
    : `${what}: ${xs.length} ${one === "policy" ? "policies" : `${one}s`} whose owner cannot act on them: ${names}${more}. Give each one a new owner.`;
  for (const m of c.members) if (m.role === "admin") await t.notify(m.id, text, xs.length === 1 ? `${page}/${encodeURIComponent(xs[0].id)}` : page);
}
/** A record's page, for a reader whose role opens its module; else My Work, where its owner acts on it. */
const recordLink = (c: JobCtx, userId: string, mod: string, id: string) => recordPath(c.members.find((m) => m.id === userId)?.role, mod, `/ws/${mod}/${encodeURIComponent(id)}`);
/** What the entry says about who was told. */
const adminsTold = (why: string) => `the owner cannot act on it (${why}), company admins told`;

/* ---------- the jobs (ROLE_JOURNEYS_REVIEW.md section 13.4, numbers as there) ---------- */

/** Job 5: an open risk not reviewed within its band's cadence (risk.reviewMonths*): its owner is asked to review it, once per due date (the company
 *  admins, when the owner cannot act on it). One whose acceptance waits for a decision takes no review: asked for once that is decided. */
async function riskReviews(t: WsTx, c: JobCtx): Promise<number> {
  const today = isoDayOf(t.now); let n = 0; const ownerless: Ownerless[] = [];
  await t.scan<Risk>("risk", { status: { in: ["Open", "In review"] } }, async (batch) => {
    const late = batch.flatMap(({ data: r }) => {
      const band = bandOf(curScore(r as unknown as Record<string, unknown>)); const due = riskReviewDue(r.reviewed, band, c.settings);
      return r.pendingAcceptance || !riskReviewIsDue(r, due, today) ? [] : [{ r, band, due, key: `risk-review.${r.id}.${due}` }];
    });
    for (const { r, band, due, key } of await unstamped(t, late, (x) => x.key)) {
      if (n >= UNIT_MAX) { c.more = true; return false; }
      n++; await stamp(t, key);
      const away = ownerAway(c, r.ownerId, "risk");
      await t.audit("risk.review.due", `${r.id}: ${band}, last reviewed ${r.reviewed}, review due ${due}${away ? `; ${adminsTold(away)}` : ""}`, "Risk", true);
      if (!away) await t.notify(r.ownerId!, `Review due: risk ${r.id} (${band}) was last reviewed on ${r.reviewed}. Review it, then change it or record that nothing changed.`, recordLink(c, r.ownerId!, "risk", r.id)); else ownerless.push({ id: r.id, owner: r.owner, why: away });
    }
  });
  await tellOwnerless(t, c, "Review due", "risk", "/ws/risk", ownerless); return n;
}

/** Job 9: a policy in force whose review date is within 30 days, then past: its owner is told, once for each (the company admins, when the
 *  owner cannot act on it). */
async function policyReviews(t: WsTx, c: JobCtx): Promise<number> {
  let n = 0; const ownerless: Record<"due" | "overdue", Ownerless[]> = { due: [], overdue: [] };
  await t.scan<Policy>("policy", {}, async (batch) => {
    const now = batch.flatMap(({ data: p }) => {
      const due = (p.versions ?? []).some((v) => v.status === "Published") ? reviewDayMs(p.review) : null; if (due === null) return [];
      const stage = t.now >= due + DAY ? "overdue" : t.now >= due - POLICY_REVIEW_DUE_DAYS * DAY ? "due" : null;
      return stage ? [{ p, due, stage, key: `policy-review.${p.id}.${isoDayOf(due)}.${stage}` }] : [];
    });
    for (const { p, due, stage, key } of await unstamped(t, now, (x) => x.key)) {
      if (n >= UNIT_MAX) { c.more = true; return false; }
      n++; await stamp(t, key); const away = ownerAway(c, p.ownerId, "policies");
      await t.audit(stage === "due" ? "policy.review.reminder" : "policy.review.overdue", `${p.id}: review date ${isoDayOf(due)}${away ? `; ${adminsTold(away)}` : ""}`, "Policy", true);
      if (away) ownerless[stage as "due" | "overdue"].push({ id: p.id, owner: p.owner, why: away });
      else await t.notify(p.ownerId, stage === "due" ? `Review due: policy ${p.id} ${p.name.slice(0, 80)} is due for review on ${isoDayOf(due)}.` : `Overdue: the review of policy ${p.id} ${p.name.slice(0, 80)} was due on ${isoDayOf(due)}.`, recordLink(c, p.ownerId, "policies", p.id));
    }
  });
  await tellOwnerless(t, c, "Review due", "policy", "/ws/policies", ownerless.due); await tellOwnerless(t, c, "Overdue", "policy", "/ws/policies", ownerless.overdue); return n;
}

/** Job 10: a member who has not acknowledged a version published at least ACK_REMIND_DAYS ago is reminded, once for that version; at
 *  most UNIT_MAX in one unit of work. */
async function ackReminders(t: WsTx, c: JobCtx): Promise<number> {
  const ackers = c.members.filter((m) => acknowledgesPolicies(m.role)); if (!ackers.length) return 0;
  const facts = c.members.map((x) => ({ userId: x.id, role: x.role, status: "Active", manager: x.manager ?? null }));
  let n = 0; const take = <T,>(xs: T[]): T[] => { const now = xs.slice(0, UNIT_MAX - n); if (now.length < xs.length) c.more = true; n += now.length; return now; };
  await t.scan<Policy>("policy", {}, async (batch) => {
    for (const rec of batch) {
      if (c.more) return false;
      const p = rec.data; const v = (p.versions ?? []).find((x) => x.status === "Published"); if (!v?.publishedAt) continue;
      const at = Date.parse(v.publishedAt.length === 10 ? v.publishedAt + "T00:00:00Z" : v.publishedAt);
      if (!Number.isFinite(at) || t.now - at < ACK_REMIND_DAYS * DAY) continue;
      const done = await ackersOf(t, p.id, v.ver, await contentHash(v)); // of this content, as every other count
      const late = ackers.filter((m) => !done.has(m.id)); const from = n;
      for (const m of take(await unstamped(t, late, (x) => `ack.${p.id}.${v.ver}.${x.id}`))) {
        await stamp(t, `ack.${p.id}.${v.ver}.${m.id}`); await t.notify(m.id, `Reminder: read and acknowledge policy ${p.id} ${p.name.slice(0, 80)} (version ${v.ver}).`, recordPath(m.role, "policies", `/ws/policies/${p.id}`));
      }
      // gap G4 (0044): twice as long after publication, still not acknowledged: the member's manager is told, once (no manager: nobody more)
      if (t.now - at >= 2 * ACK_REMIND_DAYS * DAY) {
        const managed = late.flatMap((m) => { const boss = managerOf(facts, m.id); return boss ? [{ m, boss }] : []; });
        for (const { m, boss } of take(await unstamped(t, managed, (x) => `ack-escalated.${p.id}.${v.ver}.${x.m.id}`))) {
          await stamp(t, `ack-escalated.${p.id}.${v.ver}.${m.id}`); await tellAboutRecord(t, [boss], "policies", `/ws/policies/${p.id}`, `${m.name} has not acknowledged policy ${p.id} ${p.name.slice(0, 80)} (version ${v.ver}), published ${2 * ACK_REMIND_DAYS} or more days ago. You are their manager in Selvara.`);
          await t.audit("policy.acknowledgement.escalated", `${p.id} v${v.ver}: ${m.name}'s manager told`, "Policy", true);
        }
      }
      const told = n - from; if (told) await t.audit("policy.acknowledgement.reminder", `${p.id} v${v.ver}: ${told} member${told === 1 ? "" : "s"} reminded`, "Policy", true);
    }
  });
  return n;
}

/** Job 11: an open issue past its due day: its owner is told (the company admins, when the owner cannot act on it); ISSUE_ESCALATE_DAYS later, whoever raised it and the company admins too. */
async function issueSla(t: WsTx, c: JobCtx): Promise<number> {
  const today = isoDayOf(t.now); let n = 0; const ownerless: Ownerless[] = [];
  const admins = c.members.filter((m) => m.role === "admin").map((m) => m.id);
  await t.scan<Issue>("issue", { dueIsDay: true, dueDate: { lt: today } }, async (batch) => {
    const open = batch.map((r) => r.data).filter((x) => x.status !== "Closed" && x.dueDate < today);
    const overdue = (x: Issue) => `issue-overdue.${x.id}.${x.dueDate}`; const escalated = (x: Issue) => `issue-escalated.${x.id}.${x.dueDate}`;
    const tell = new Set(await unstamped(t, open, overdue)); const escalate = new Set(await unstamped(t, open, (x) => (addDays(x.dueDate, ISSUE_ESCALATE_DAYS) <= today ? escalated(x) : null)));
    for (const x of open) {
      if (n >= UNIT_MAX && (tell.has(x) || escalate.has(x))) { c.more = true; return false; }
      if (tell.has(x)) {
        const away = ownerAway(c, x.ownerId, "issues"); n++; await stamp(t, overdue(x)); await t.audit("issue.overdue", `${x.id}: ${x.sev}, due ${x.dueDate}; ${away ? adminsTold(away) : "owner told"}`, "Issue", true);
        if (!away) await t.notify(x.ownerId, `Overdue: issue ${x.id} (${x.sev}) was due on ${x.dueDate}.`, recordLink(c, x.ownerId, "issues", x.id)); else ownerless.push({ id: x.id, owner: x.owner, why: away });
      }
      if (escalate.has(x)) {
        n++; await stamp(t, escalated(x)); await t.audit("issue.escalated", `${x.id}: ${x.sev}, ${ISSUE_ESCALATE_DAYS} days past due ${x.dueDate}; raiser and admins told`, "Issue", true);
        for (const id of new Set([x.createdById, ...admins])) {
          const link = id && id !== x.ownerId ? recordLink(c, id, "issues", x.id) : undefined; if (link) await t.notify(id!, `Escalated: issue ${x.id} (${x.sev}) is ${ISSUE_ESCALATE_DAYS} days past its due date ${x.dueDate}. Owner: ${x.owner}.`, link);
        }
      }
    }
  });
  await tellOwnerless(t, c, "Overdue", "issue", "/ws/issues", ownerless); return n;
}
const addDays = (iso: string, days: number) => isoDayOf(Date.parse(iso + "T00:00:00Z") + days * DAY);

/** The emails about delegations this job recorded as run out: `mailTo` on the delegation names who still gets one. A person is taken off it
 *  before their email is sent, so a run that is cut short never sends it twice, and put back when it certainly did not go; what one run has no
 *  room for goes with the next, while the notice about it would still be sent (EXPIRED_TOLD_MS). */
async function delegationMails(t: WsTx, c: JobCtx): Promise<void> {
  if (c.noMail) return;
  for (const r of await t.find<Delegation>("delegation", { revokedAt: null, endedLogged: true, until: { gt: t.now - EXPIRED_TOLD_MS } })) {
    const x = r.data; const to = (x.mailTo ?? []).slice(0, MAILS_MAX - c.mails.length); if (!to.length) continue;
    x.mailTo = x.mailTo!.slice(to.length); await t.update("delegation", r.id, x, r.version); const people = delegationRecipients(c.members, x, null);
    for (const id of to) {
      const email = people.find((p) => p.id === id)?.email; if (!email) continue;
      mail(c, email, (origin) => delegationMail(origin, "expired", x), async (t2, how) => {
        if (how === "sent" || (how === "refused" && !(await mailRefused(t2, `delegation-mail:${r.id}:${id}`)))) return;
        const rec = await t2.get<Delegation>("delegation", r.id); if (rec) await t2.update("delegation", r.id, { ...rec.data, mailTo: [...(rec.data.mailTo ?? []), id] }, rec.version);
      });
    }
  }
}
/** Every other kind of request: closed by the job as by its module, and whoever asked is told once (ws/common.ts sweepApprovals). */
const OTHER_KINDS = [...new Set([...SERVER_KINDS, ...Object.keys(FOUR_EYES_DECIDED_IN)])].filter((k) => !OWN_EXPIRY.test(k) && k !== "control.exception" && !PEOPLE_KINDS.includes(k));
/** Job 21: the requests that ran out are closed by their modules' sweeps (each records what its own expiry means, and tells whoever asked), and
 *  so are the delegations; every pending request past half and nine tenths of its window reminds, once per stage, the people who decide it by
 *  the rule the decision uses (BP-003): the named approver and their delegate, else everybody who may (ws/namedApprover.ts remindersFor). A
 *  named approver who cannot decide any more is told to whoever has to name another one. Platform-assisted requests are left to platform
 *  staff (their list shows the expiry). */
async function approvalReminders(t: WsTx, c: JobCtx): Promise<number> {
  const swept = await sweepDelegations(t, { people: c.members }); await delegationMails(t, c);
  if (swept.more) c.more = true; // before the policies' sweep, which records them for a request to tell
  else await sweepPolicies(t);
  await sweepRisk(t); await sweepExceptions(t); await sweepPeople(t); await sweepAccess(t); await sweepApprovals(t, OTHER_KINDS);
  c.after.push(async (d) => { await sweepTeam(d, c.tenantId, ""); }); // the requests and invitations of Team & Rules: units of work of their own (connGuard.ts)
  const who: Deciders = { tier: c.tier, people: new Map(c.members.map((m) => [m.id, { role: m.role, duties: c.duties.get(m.id) ?? [] }])) };
  let n = 0;
  for (const a of await t.pendingApprovals(null, false, 2000)) {
    const span = a.expiresAt - a.createdAt; if (span <= 0 || a.approverRoles.includes("platform")) continue;
    const done = ((t.now - a.createdAt) / span) * 100; const stage = [...APPROVAL_STAGES].reverse().find((s) => done >= s);
    if (!stage || !(await once(t, `approval.${a.id}.${stage}`))) continue;
    const all = await remindersFor(t, who, a); const out = a.kind === POLICY_APPROVE_KIND ? await keptOutOfNext(t, a, who) : []; // an undecided emergency change (SOD_MATRIX section 5)
    const barred = out.includes(namedIn(a)); const ids = barred ? [] : all.ids.filter((id) => !out.includes(id)); if (all.gone || barred || (all.ids.length && !ids.length)) await tellApproverGone(t, a);
    for (const id of ids) await t.notify(id, `Reminder: "${a.title.slice(0, 120)}" waits for a decision. It expires ${new Date(a.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`, requestLink(who.people.get(id)?.role, a));
    n++; await t.audit("approval.reminder.sent", `${a.title} (${a.id}): ${stage}% of its window; ${ids.length} approver${ids.length === 1 ? "" : "s"} reminded`, "Approval", true);
  }
  return n;
}

/** Job 35: the incidents' own sweep, which opening a list or My Work runs too (ws/incidents.ts sweepIncidents): units of work and emails of its own,
 *  after this one (connGuard.ts), in the time the run has left. */
const incidentDeadlines = async (_t: WsTx, c: JobCtx): Promise<number> => {
  const s = { tier: c.tier, setting: breachSettingOf(settingOf(c.settings, BREACH_SETTING)), emails: new Map(c.members.map((m) => [m.id, m.email])), members: c.members.map((m) => ({ id: m.id, name: m.name, role: m.role, active: true, duties: c.duties.get(m.id) ?? [] })) };
  c.after.push(async (d, left) => (await sweepIncidents(d, { id: "", name: "System", role: "system", tenantId: c.tenantId, ip: "system" }, { left, s })).failed); return 0;
};

export const JOBS: Job[] = [
  { n: 1, id: "control-test-due", name: "Control test due", cadence: "daily", ready: true, note: "Manual tests with a frequency: 7 days before, on the day, and Overdue 7 days after (to each owner's manager too, or the admins when an owner has none); a Pass stops counting more than 14 days after.", company: controlTestDue },
  { n: 2, id: "connector-sync", name: "Connector sync", cadence: "daily", ready: true, note: "Records the decay of an automated Pass not synced for 3 days; the syncs themselves still run when an admin opens Integrations.", company: (t, c) => decayStale(t, c.members) },
  { n: 3, id: "evidence-validity", name: "Evidence validity", cadence: "daily", ready: true, note: "Validity by type is Screenshot or other (evidence types are file formats, not the review's kinds).", company: evidenceValidity },
  { n: 4, id: "evidence-request-reminders", name: "Evidence request reminders", cadence: "hourly", ready: true, all: async (d, turns) => { const r = await runReminders(d, turns); return { done: r.overdue + r.reminders, failed: r.failed }; } },
  { n: 5, id: "risk-review", name: "Risk review cadence", cadence: "daily", ready: true, company: riskReviews },
  { n: 6, id: "risk-acceptance-expiry", name: "Risk acceptance expiry", cadence: "daily", ready: true, company: async (t) => { await sweepRisk(t); return 0; } },
  { n: 7, id: "control-exception-expiry", name: "Control exception expiry", cadence: "daily", ready: true, company: (t) => sweepExceptions(t) },
  { n: 8, id: "kri-collection", name: "KRI collection", cadence: "daily", ready: false, note: "Needs key risk indicators (phase 2)." },
  { n: 9, id: "policy-review", name: "Policy review", cadence: "daily", ready: true, company: policyReviews },
  { n: 10, id: "policy-acknowledgement", name: "Policy acknowledgement", cadence: "daily", ready: true, note: "A reminder after the publication; twice as long after it, the member's manager is told (Team & Rules › Members).", company: ackReminders },
  { n: 11, id: "issue-sla", name: "Issue SLA", cadence: "daily", ready: true, company: issueSla },
  /* phase 3d: review cadences (server/reviewJobs.ts) */
  { n: 12, id: "vendor-reassessment", name: "Vendor reassessment", cadence: "daily", ready: true, note: "Announces the date by tier cadence, then weekly while it is late; a person sends the questionnaire (it needs a contact and its approvals).", company: vendorReassessment },
  { n: 13, id: "vendor-document-expiry", name: "Vendor document expiry", cadence: "daily", ready: true, company: vendorDocExpiry },
  { n: 14, id: "ai-system-review", name: "AI system review", cadence: "daily", ready: true, company: aiSystemReview },
  { n: 15, id: "access-recertification", name: "Access recertification", cadence: "daily", ready: true, company: accessRecertification },
  /* phase 3a: outside and privileged access (server/expiryJobs.ts) */
  { n: 16, id: "access-grant-expiry", name: "Access grant expiry", cadence: "daily", ready: true, note: "Privileged grants only; recertifying standard access is job 15.", company: accessGrantExpiry },
  { n: 17, id: "dormant-accounts", name: "Dormant accounts", cadence: "daily", ready: true, note: "Flags to the admins; they decide in People whether the member leaves.", company: dormantMembers },
  { n: 18, id: "auditor-access", name: "Auditor access and membership", cadence: "daily", ready: true, company: auditorAccess },
  { n: 19, id: "trust-grant-expiry", name: "Trust Center grant expiry", cadence: "daily", ready: true, company: trustGrantExpiry },
  { n: 20, id: "vendor-link-reminders", name: "Vendor link reminders", cadence: "daily", ready: true, note: "Also one reminder to the contact when the answer date has passed.", company: vendorLinkReminders },
  { n: 21, id: "approval-reminders", name: "Approval reminders and expiry", cadence: "hourly", ready: true, company: approvalReminders },
  /* SSO phase S1: verified email domains (server/domains.ts) */
  { n: 22, id: "domain-recheck", name: "Verified domain re-check", cadence: "daily", ready: true, note: "Each verified domain every 7 days; 3 missing records in a row unverify it and tell the admins.", all: domainRecheck },
  /* SSO phase S2: SAML connections (server/sso/connection.ts) */
  { n: 23, id: "saml-certificate-expiry", name: "SAML certificate expiry", cadence: "daily", ready: true, note: "Tells the company admins 30 and 7 days before the identity provider's signing certificate expires.", all: samlCertificateExpiry },
  /* BP-028: suspended members */
  { n: 24, id: "suspended-members", name: "Suspended members", cadence: "daily", ready: true, note: "Reminds the admins once after 14 days; they resume or offboard the member.", company: suspendedMembers },
  /* BP-017: contractors' end dates */
  { n: 25, id: "contractor-ends", name: "Contractor end dates", cadence: "daily", ready: true, note: "Tells the sponsor 14 days before and on the day; flags one still active after it.", company: contractorEnds },
  /* BP-032: the audit chains (server/auditChainJob.ts) */
  { n: 26, id: "audit-chain-check", name: "Audit chain check", cadence: "daily", ready: true, note: "Each chain from the entry verified last, and in full every week; compared with the previous signed checkpoint.", last: true, all: (d, turns) => auditChainCheck(d, { budgetMs: Math.min(BUDGET_MS, turns.time()) }) },
  { n: 27, id: "audit-checkpoint", name: "Signed audit checkpoint", cadence: "daily", ready: true, note: "Production only: fails on a day without a signed checkpoint.", noShare: true, all: (d) => auditCheckpointJob(d) },
  { n: 28, id: "billing-contact", name: "Billing contact who left", cadence: "daily", ready: true, note: "Tells the admins and Billing admins once; they are told at once when a membership ends.", company: billingContactLeft },
  /* owner decision 2026-12-29: "Single sign-on required" while the plan does not include it (server/sso/planPause.ts) */
  { n: 29, id: "sso-requirement", name: "Single sign-on requirement and the plan", cadence: "daily", ready: true, note: "Tells the admins once when nobody is on the break-glass list. Pauses it without the plan, and lets it apply again once nobody would be locked out; the admins are told once each time. Most changes settle it at once.", company: ssoRequirementPause },
  /* owner decisions of 2026-12-29: who waits for a decision or a date (server/platformNotices.ts, closureNotices.ts, adminsLeft.ts) */
  { n: 30, id: "account-erasures-due", name: "Account erasures due", cadence: "daily", ready: true, note: "Reminds every platform super admin on the day and weekly; a person completes the erasure.", noShare: true, all: (d) => remindErasures(d) },
  { n: 31, id: "company-closing-reminders", name: "Closing company reminders", cadence: "daily", ready: true, note: "Emails the company's admins at least 7 days and 1 day before its data is deleted.", noShare: true, all: (d) => remindClosing(d) },
  { n: 32, id: "former-admins", name: "Former admins", cadence: "daily", ready: true, note: "Ends API keys whose creator is no longer an admin, and tells the admins of a new Company Owner; both happen at once when an admin leaves.", company: adminsLeftCheck },
  { n: 33, id: "platform-decision-reminders", name: "Platform decision reminders", cadence: "hourly", ready: true, note: "Tells the platform super admins who may decide when half and 90 percent of a request's time has passed.", all: (d, turns) => remindWaiting(d, turns) },
  { n: 34, id: "agent-certification", name: "AI agent certification", cadence: "daily", ready: true, note: "Tells the company admins 14 days before an acting agent's certification ends; lowers it when it ended.", company: agentCertification },
  { n: 35, id: "incident-deadlines", name: "Incident deadlines", cadence: "hourly", ready: true, note: "Reminds the people who handle an incident when half and three quarters of a notice's time have passed, when it is overdue and daily after that, and of reports nobody has triaged. Opening Incidents or My Work does the same. While the scheduler runs once a day, a reminder can be up to a day late when nobody opens them.", company: incidentDeadlines },
];

/** Whether the job runs in the tick at `at`: hourly ones every tick, daily ones in the tick of DAILY_HOUR_UTC. */
export const dueAt = (j: Job, at: number) => j.ready && (j.cadence === "hourly" || new Date(at).getUTCHours() === DAILY_HOUR_UTC);

export interface TickResult { at: number; companies: number; jobs: Record<string, JobCount>; /** The companies it had no time to finish (missing: none). */ left?: number }

/** The time kept from the companies for the audit chain check, in a run that has it after them. */
export const CHECK_MS = 5_000;
/** One tick: the due jobs for every active company, and the ones the last run had no time for. `only`: the tests' choice of jobs (the route
 *  never passes it, nor `clock`). */
export async function runTick(d: Deps, only?: string[], clock: () => number = Date.now): Promise<TickResult> {
  const start = clock(); const time = () => start + RUN_MS - clock();
  const at = d.now(); const isDue = (j: Job) => (only ? only.includes(j.id) && j.ready : dueAt(j, at));
  let last: SchedulerRun | null = null; let lost = false; // a place that cannot be read: every job for every company (each is idempotent)
  try { last = (await d.plat.lastRuns()).last; } catch (e) { lost = true; logFailure("cron/tick (place)", e); }
  const place = placeOf(last); const owed = new Set(place.daily); const stopped = stoppedRun(last, at);
  const due = JOBS.filter((j) => isDue(j) || (!only && j.ready && (lost || (j.all ? j.id in place.after : owed.size > 0))));
  const out: TickResult = { at, companies: 0, jobs: Object.fromEntries(due.map((j) => [j.id, { done: 0, failed: 0 }])) };
  const perCompany = due.filter((x) => x.company); const daily = due.some((j) => j.cadence === "daily" && isDue(j)) || !!stopped?.daily;
  const owesDaily = (id: string) => lost || owed.has(id) || perCompany.some((j) => j.cadence === "daily" && isDue(j));
  let tenants: string[] | null = null;
  if (perCompany.length) {
    try { tenants = await d.plat.schedulerTenants(); } // without the list no company's job can run: each one failed, and the run is still recorded and told
    catch (e) { for (const j of perCompany) out.jobs[j.id].failed++; logFailure("cron/tick (companies)", e); }
  }
  // where the next run goes on: everything still to do at first, less with each job and company that finishes
  const next: Required<RunPlace> = { after: { ...place.after, ...Object.fromEntries(due.filter((j) => j.all).map((j) => [j.id, place.after[j.id] ?? ""])) }, daily: tenants ? tenants.filter(owesDaily) : place.daily, stuck: { ...place.stuck } };
  if (stopped?.company) next.stuck[stopped.company] = stopped.job ?? "";
  // the last completed run stays as it is while this one is under way (without `daily`, which would write over the last daily one)
  const { started: _before, daily: _was, ...prior } = last ?? { at: 0, finishedAt: 0, companies: 0, jobs: {} } as SchedulerRun; void _before; void _was;
  let asked = 0, saved = 0; let saving = Promise.resolve(); let under: Pick<RunStarted, "company" | "job"> = {};
  /** Saves that this run is under way, and at what; one write at a time, and one for all that were asked for meanwhile. Never fails the run. */
  const save = (now: Pick<RunStarted, "company" | "job"> = {}): Promise<void> => {
    const mine = ++asked; under = now;
    return (saving = saving.then(async () => {
      if (saved >= mine) return; saved = asked;
      try { await d.plat.recordRun({ ...prior, started: { at, ...(daily ? { daily } : {}), place: next, ...under } }); } catch (e) { logFailure("cron/tick (place)", e); }
    }));
  };
  await save();
  if (stopped) await tellStopped(d, stopped, at).catch((e) => logFailure("cron/tick (alert)", e));
  const left = new Set<string>();
  const every = async (j: Job, ms: () => number) => {
    const turns = new Turns(ms, place.after[j.id], (id) => { next.after[j.id] = id; void save({ job: j.id }); });
    await save({ job: j.id });
    try {
      out.jobs[j.id] = await j.all!(d, turns); delete next.after[j.id];
      if (turns.left.length) { out.jobs[j.id].left = turns.left.length; next.after[j.id] = turns.place; for (const id of turns.left) left.add(id); }
      else if (j.last && out.jobs[j.id].left) next.after[j.id] = ""; // owed; it keeps its own place
    } catch (e) { out.jobs[j.id].failed++; if (j.id in place.after) next.after[j.id] = place.after[j.id]; else delete next.after[j.id]; logFailure(`cron/tick (${j.id})`, e); }
  };
  const isLast = (j: Job) => j.id === stopped?.job; // it was under way when a run was stopped: after everything else, so it holds nothing up
  // each gets an equal share of what is left of the third, so one that always uses its share up never starves the next
  const own = due.filter((x) => x.all && !x.last && !isLast(x));
  for (const [i, j] of own.entries()) {
    const now = time(); const share = Math.max(0, now - (RUN_MS * 2) / 3) / Math.max(1, own.slice(i).filter((x) => !x.noShare).length);
    await every(j, () => time() - now + share);
  }
  const checks = due.filter((x) => x.last); const isOwed = (j: Job) => j.id in place.after && !isLast(j);
  for (const j of checks.filter(isOwed)) await every(j, time);
  const kept = checks.every(isOwed) ? 0 : CHECK_MS;
  if (tenants) {
    const turns = new Turns(() => time() - kept, place.after[COMPANIES]); let before = "";
    const started = async (id: string, job?: string) => { // the next run starts after this company, and comes back to it: it still owes what it did
      if (before && before !== id) { next.daily = next.daily.filter((x) => x !== before); delete next.stuck[before]; }
      before = id; next.after[COMPANIES] = id; await save({ company: id, ...(job ? { job } : {}) });
    };
    out.companies = tenants.length; await companiesJobs(d, out, perCompany, turns, tenants, (j, id) => isDue(j) || lost || owed.has(id), started, { ...next.stuck });
    next.daily = turns.left.filter(owesDaily); next.stuck = Object.fromEntries(Object.entries(next.stuck).filter(([id]) => turns.left.includes(id)));
    if (turns.left.length) { next.after[COMPANIES] = turns.place; for (const id of turns.left) left.add(id); } else delete next.after[COMPANIES];
  }
  for (const j of checks.filter((x) => !isOwed(x))) await every(j, time);
  for (const j of due.filter((x) => x.all && !x.last && isLast(x))) { if (time() > 0) await every(j, time); else out.jobs[j.id].left = 1; } // no time: still owed (`next`)
  if (left.size) out.left = left.size;
  const cut = out.left ? `; no time for ${out.left} compan${out.left === 1 ? "y" : "ies"}, the next run starts there` : "";
  const summary = Object.entries(out.jobs).map(([k, v]) => `${k} ${v.done}${v.failed ? ` (${v.failed} failed)` : ""}${v.left ? ` (${v.left} left to the next run)` : ""}`).join("; ");
  try {
    await d.plat.jobLog("system.job.run", `${isoHour(at)}: ${out.companies} compan${out.companies === 1 ? "y" : "ies"}${cut}; ${summary || "nothing due"}`, at);
    for (const [k, v] of Object.entries(out.jobs)) if (v.failed) await d.plat.jobLog("system.job.failed", `${isoHour(at)}: ${k}: ${v.failed} failure${v.failed === 1 ? "" : "s"}`, at);
    if (out.left) await d.plat.jobLog("system.job.failed", `${isoHour(at)}: ran out of time${cut}`, at);
  } catch (e) { logFailure("cron/tick (log)", e); }
  await saving; const { stuck, ...rest } = next;
  try { await d.plat.recordRun({ ...out, finishedAt: d.now(), daily, ...(stopped ? { stopped: stopped.at } : {}), ...(Object.keys(next.after).length ? { place: { ...rest, ...(Object.keys(stuck).length ? { stuck } : {}) } } : {}) }); } catch (e) { logFailure("cron/tick (record)", e); }
  await tellFailed(d, out).catch((e) => logFailure("cron/tick (alert)", e)); // never fails the run
  return out;
}
/** The jobs that name the members whose access is suspended. */
const NEEDS_SUSPENDED = ["suspended-members", "risk-review", "policy-review", "issue-sla"];
/** The companies' jobs, one company at a time. Out of time between two jobs, the company is not finished: its jobs run again (each is
 *  idempotent) when the next run starts with it. `runs`: whether a job runs for this company now. `started`: saves that this company
 *  starts. `stuck`: the companies a stopped run was at: each of their jobs is saved too, and the one known to have been under way runs last. */
async function companiesJobs(d: Deps, out: TickResult, perCompany: Job[], turns: Turns, tenants: string[], runs: (j: Job, tenantId: string) => boolean,
  started: (tenantId: string, job?: string) => Promise<void>, stuck: Record<string, string>): Promise<void> {
  const noMail = !mailConfigured(d);
  for (const tenantId of turns.of(tenants)) {
    let jobs = perCompany.filter((j) => runs(j, tenantId)); if (!jobs.length) continue;
    const was = tenantId in stuck; const k = was ? jobs.findIndex((j) => j.id === stuck[tenantId]) : -1; if (k >= 0) jobs = [...jobs.slice(k + 1), ...jobs.slice(0, k + 1)];
    await started(tenantId);
    const sys: Actor = { id: "", name: "System", role: "system", tenantId, ip: "system" };
    let c: JobCtx;
    try { // read before any unit of work (connGuard.ts)
      const g = await d.dir.governanceOf(tenantId, ""); const company = (await d.dir.joinPolicy(tenantId)).company;
      const rows = await d.dir.members(tenantId, "", "Active"); const tier = g.platform.tier;
      const off = jobs.some((j) => NEEDS_SUSPENDED.includes(j.id)) ? await d.dir.members(tenantId, "", "Suspended") : [];
      c = { tenantId, company, after: [], mails: [], noMail, suspended: off.map((m) => ({ id: m.userId, name: m.person, since: m.decidedAt ?? m.since })), settings: effectiveAll(g.platform, g.company), tier,
        duties: new Map(rows.map((m) => [m.userId, dutiesOf(m.role, m.duties ?? [], tier).effective])),
        members: rows.map((m) => ({ id: m.userId, name: m.person, role: m.role, email: m.email, since: m.since, decidedAt: m.decidedAt, lastActive: m.lastActive, manager: m.manager ?? null })) };
    } catch (e) { for (const j of jobs) out.jobs[j.id].failed++; logFailure("cron/tick (company)", e); continue; }
    for (const [i, j] of jobs.entries()) {
      if (i && turns.time() <= 0) return;
      if (was) await started(tenantId, j.id);
      for (let more = true; more;) {
        const jc: JobCtx = { ...c, after: [], mails: [], settle: [] };
        try { out.jobs[j.id].done += await d.ws.tx(sys, d.now(), (t) => { jc.after.length = 0; jc.mails.length = 0; jc.more = false; return j.company!(t, jc); }); }
        catch (e) { if (e instanceof WsConflict) break; out.jobs[j.id].failed++; logFailure(`cron/tick (${j.id})`, e); break; } // a conflict waits for the next tick
        for (const f of jc.after) { try { const no = await f(d, () => turns.time()); if (no) out.jobs[j.id].failed += no; } catch (e) { out.jobs[j.id].failed++; logFailure(`cron/tick (${j.id}, after)`, e); } } // committed: ending a membership
        const ms = mailMs(turns.time()); out.jobs[j.id].failed += await sendWithin(jc.mails.map((f) => () => f(d, ms)), ms, (e) => logFailure(`cron/tick (${j.id}, emails)`, e), (i) => jc.mails[i].held?.());
        await settleMails(d, sys, [...jc.settle!]).catch((e) => { out.jobs[j.id].failed++; logFailure(`cron/tick (${j.id}, emails sent)`, e); });
        more = !!jc.more; if (more && turns.time() <= 0) return; // the rest: when the next run comes to this company
      }
    }
  }
}
/** Records how a job's emails ended (expiryJobs.ts mail), in one unit of work; a record changed meanwhile: once more. */
async function settleMails(d: Deps, sys: Actor, settle: ((t: WsTx) => Promise<void>)[], again = true): Promise<void> {
  if (!settle.length) return;
  try { await d.ws.tx(sys, d.now(), async (t) => { for (const f of settle) await f(t); }); }
  catch (e) { if (again && e instanceof WsConflict) return settleMails(d, sys, settle, false); throw e; }
}
const jobName = (id: string) => JOBS.find((j) => j.id === id)?.name ?? id;
const failedOf = (jobs: Record<string, JobCount>) => failedJobs(jobs).map(([id, v]) => ({ name: jobName(id), failed: v.failed }));
/** How many failed jobs a notice names; the email and Platform Security list them all. */
const NOTICE_JOBS = 5;
/** The time the messages about a run have: with RUN_MS and the last job's own, inside the function's 60 seconds. */
const TELL_MS = 8_000;
/** BP-011: one email and one notice to each active platform super admin about a run with failed jobs, or with no time for every company. One
 *  person's failure never stops the rest. */
async function tellFailed(d: Deps, run: TickResult): Promise<void> {
  const jobs = failedOf(run.jobs); const left = run.left ?? 0; if (!jobs.length && !left) return;
  const what = [...(left ? [`ran out of time before ${left} compan${left === 1 ? "y" : "ies"} (the next run starts there)`] : []),
    ...(jobs.length ? [`had ${jobs.length} failed job${jobs.length === 1 ? "" : "s"}: ${jobs.slice(0, NOTICE_JOBS).map((j) => `${j.name} (${j.failed})`).join(", ")}${jobs.length > NOTICE_JOBS ? ` and ${jobs.length - NOTICE_JOBS} more` : ""}`] : [])].join(" and ");
  await tellSupers(d, `The scheduled run of ${minute(run.at)} ${what}.`, { t: "jobs-failed", run: minute(run.at), jobs, ...(left ? { left } : {}), link: `${d.site.origin}/admin/security` });
}
const minute = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
/** A run that was killed is in the platform's log and told when the next one starts, so also when that one is killed too. */
async function tellStopped(d: Deps, was: RunStarted, at: number): Promise<void> {
  const during = was.job ? ` during ${jobName(was.job)}` : "";
  await d.plat.jobLog("system.job.failed", `${isoHour(at)}: the run of ${minute(was.at)} was stopped before it finished${during}`, at).catch((e) => logFailure("cron/tick (log)", e));
  await tellSupers(d, `The scheduled run of ${minute(was.at)} was stopped before it finished${during}. The next run goes on with what it left.`, { t: "jobs-failed", run: minute(was.at), jobs: [], stopped: true, link: `${d.site.origin}/admin/security` });
}
async function tellSupers(d: Deps, text: string, m: Template): Promise<void> {
  await sendWithin((await d.plat.superAdmins("")).map((id) => async () => {
    const p = await d.store.profileById(id); if (p?.status !== "Active") return;
    await d.store.insertNotice({ id: randomUUID().replace(/-/g, "").slice(0, 12), userId: id, at: d.now(), link: "/admin/security", text: text.slice(0, 300) }).catch((e) => logFailure("cron/tick (alert notice)", e));
    await sendMail(d, p.email, m, { tenantId: null, actor: "System", ip: "system" });
  }), TELL_MS, (e) => logFailure("cron/tick (alert)", e));
}

/** GET system/jobs (BP-011): the scheduler's health for an outside monitor, without a session: one word, nothing else. Runs that cannot
 *  be read answer failed. The deploy check does not use it (system/ready). */
export async function jobsReady(d: Deps) {
  try { const status = runResult(await d.plat.lastRuns(), d.now()); return { status: status === "ok" ? 200 : 503, body: { status } }; }
  catch (e) { logFailure("GET system/jobs", e); return { status: 503, body: { status: "failed" } }; }
}
/** GET admin/jobs: the same result for platform staff, with when the last run and the last one with the daily jobs finished, the
 *  failed jobs of both (a job in both: as in the last run), and what a run or a job left when its time was up (BP-032). */
export async function jobsView(d: Deps) {
  const runs = await d.plat.lastRuns(); const { last, daily } = runs; const companies = last?.left || daily?.left;
  const stopped = stoppedRun(last, d.now()) !== null || [daily, last].some((r) => r?.stopped !== undefined);
  return { status: runResult(runs, d.now()), finishedAt: last?.finishedAt || null, dailyAt: daily?.finishedAt ?? null, companies: last?.companies ?? 0, ran: Object.keys(last?.jobs ?? {}).length,
    left: [...(companies ? [{ name: "Companies", left: companies }] : []), ...Object.entries(daily?.jobs ?? {}).flatMap(([id, v]) => (v.left ? [{ name: jobName(id), left: v.left }] : []))],
    failed: [...(stopped ? [{ name: "A run was stopped before it finished", failed: 1 }] : []), ...failedOf({ ...Object.fromEntries(failedJobs(daily?.jobs ?? {})), ...Object.fromEntries(failedJobs(last?.jobs ?? {})) })] };
}
const isoHour = (at: number) => new Date(at).toISOString().slice(0, 13) + ":00Z";

/** GET cron/tick: Vercel Cron (daily on the Hobby plan, hourly on a paid one), authenticated by CRON_SECRET only (no cookie, no origin), as the purge job. */
export async function cronTick(d: Deps, r: { headers: Record<string, string | undefined> }) {
  const secret = cronSecretOf(d);
  if (secret.length < 32) return { status: 503, body: { error: "The scheduler is not configured." } };
  if (!cronAuthorized(r.headers.authorization, secret)) return { status: 403, body: { error: "Not permitted." } };
  return { status: 200, body: await runTick(d) };
}
