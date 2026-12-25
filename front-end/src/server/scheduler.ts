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
   - Jobs that need data Selvara does not hold yet (KRIs) are listed with `ready: false` and run nothing. Jobs 1 and 3
     (control test due, evidence validity) run since phase 4c (server/controlJobs.ts). */
import { auditChainCheck, auditCheckpointJob } from "./auditChainJob";
import { domainRecheck } from "./domains";
import { samlCertificateExpiry } from "./sso/connection";
import { addMonthsIso, isoDayOf } from "@/lib/rulesWs";
import { deciderBase, dutiesOf, type Duty } from "@/lib/duties";
import { effectiveAll, settingOf, type SettingValue, type Tier } from "@/lib/governance";
import { POLICY_REVIEW_DUE_DAYS, reviewDayMs } from "@/lib/policyStatus";
import type { Deps } from "./types";
import { cronAuthorized, cronSecretOf } from "./purge";
import { logFailure } from "./errors";
import { sendMail } from "./mail";
import { failedJobs, runResult, type JobCount } from "@/lib/schedulerRun";
import { randomUUID } from "node:crypto";
import { WsConflict, type Actor, type WsTx } from "./ws/store";
import { sweepRisk, type Risk } from "./ws/risk";
import { decayStale, sweepExceptions } from "./ws/assurance";
import { acknowledgesPolicies, sweepPolicies, type Policy } from "./ws/policies";
import { sweepPeople } from "./ws/people";
import { sweepApprovals } from "./ws/common";
import { ISSUE_KINDS, type Issue } from "./ws/issues";
import { runReminders } from "./ws/evidenceRequests";
import { bandOf, curScore } from "./ws/fields";
import { ACK_KIND } from "./ws/policyReading";
import { once } from "./jobStamp";
import { managerOf } from "@/lib/managers";
import { accessRecertification, aiSystemReview, vendorDocExpiry, vendorReassessment } from "./reviewJobs";
import { controlTestDue, evidenceValidity } from "./controlJobs";
import { accessGrantExpiry, auditorAccess, dormantMembers, contractorEnds, suspendedMembers, trustGrantExpiry, vendorLinkReminders, type ExpiryCtx } from "./expiryJobs";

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
 *  3a) the work to do once the job's unit of work committed (emails, ending a membership): dropped when it fails or conflicts. */
export type JobCtx = ExpiryCtx & { settings: Record<string, SettingValue>; /** The company's plan tier. */ tier: Tier; /** Each member's duties in force (lib/duties.ts), by user id. */ duties: Map<string, readonly Duty[]> };
export interface Job {
  n: number; id: string; name: string; cadence: Cadence; ready: boolean;
  /** Why the job runs nothing yet, or what it leaves to later work. */ note?: string;
  /** One company, in one unit of work; returns how many things it recorded or sent. */ company?: (t: WsTx, c: JobCtx) => Promise<number>;
  /** Every company at once (a job that keeps its own list of companies): one company's error never stops the rest, so it is counted here. */ all?: (d: Deps) => Promise<JobCount>;
}


/* ---------- the jobs (ROLE_JOURNEYS_REVIEW.md section 13.4, numbers as there) ---------- */

/** Job 5: an open risk not reviewed within its band's cadence (risk.reviewMonths*): its owner is asked to review it, once per due date. */
async function riskReviews(t: WsTx, c: JobCtx): Promise<number> {
  const today = isoDayOf(t.now); let n = 0;
  const months: Record<string, number> = { Extreme: settingOf<number>(c.settings, "risk.reviewMonthsHigh"), High: settingOf<number>(c.settings, "risk.reviewMonthsHigh"),
    Medium: settingOf<number>(c.settings, "risk.reviewMonthsMedium"), Low: settingOf<number>(c.settings, "risk.reviewMonthsLow") };
  await t.scan<Risk>("risk", { status: { in: ["Open", "In review"] } }, async (batch) => {
    for (const rec of batch) {
      const r = rec.data; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.reviewed ?? ""))) continue;
      const band = bandOf(curScore(r as unknown as Record<string, unknown>)); const due = addMonthsIso(r.reviewed, months[band] ?? 12);
      if (due > today || !(await once(t, `risk-review.${r.id}.${due}`))) continue;
      n++;
      await t.audit("risk.review.due", `${r.id}: ${band}, last reviewed ${r.reviewed}, review due ${due}`, "Risk", true);
      if (r.ownerId && c.members.some((m) => m.id === r.ownerId)) await t.notify(r.ownerId, `Review due: risk ${r.id} (${band}) was last reviewed on ${r.reviewed}. Review it and record the result.`);
    }
  });
  return n;
}

/** Job 9: a policy in force whose review date is within 30 days, then past: its owner is told, once for each. */
async function policyReviews(t: WsTx, c: JobCtx): Promise<number> {
  let n = 0;
  await t.scan<Policy>("policy", {}, async (batch) => {
    for (const rec of batch) {
      const p = rec.data; if (!(p.versions ?? []).some((v) => v.status === "Published")) continue;
      const due = reviewDayMs(p.review); if (due === null) continue;
      const stage = t.now >= due + DAY ? "overdue" : t.now >= due - POLICY_REVIEW_DUE_DAYS * DAY ? "due" : null;
      if (!stage || !(await once(t, `policy-review.${p.id}.${isoDayOf(due)}.${stage}`))) continue;
      n++;
      await t.audit(stage === "due" ? "policy.review.reminder" : "policy.review.overdue", `${p.id}: review date ${isoDayOf(due)}`, "Policy", true);
      if (p.ownerId && c.members.some((m) => m.id === p.ownerId)) await t.notify(p.ownerId, stage === "due" ? `Review due: policy ${p.id} ${p.name.slice(0, 80)} is due for review on ${isoDayOf(due)}.` : `Overdue: the review of policy ${p.id} ${p.name.slice(0, 80)} was due on ${isoDayOf(due)}.`);
    }
  });
  return n;
}

/** Job 10: a member who has not acknowledged a version published at least ACK_REMIND_DAYS ago is reminded, once for that version. */
async function ackReminders(t: WsTx, c: JobCtx): Promise<number> {
  const ackers = c.members.filter((m) => acknowledgesPolicies(m.role)); if (!ackers.length) return 0;
  let n = 0;
  await t.scan<Policy>("policy", {}, async (batch) => {
    for (const rec of batch) {
      const p = rec.data; const v = (p.versions ?? []).find((x) => x.status === "Published"); if (!v?.publishedAt) continue;
      const at = Date.parse(v.publishedAt.length === 10 ? v.publishedAt + "T00:00:00Z" : v.publishedAt);
      if (!Number.isFinite(at) || t.now - at < ACK_REMIND_DAYS * DAY) continue;
      const done = new Set((await t.find<{ userId: string }>(ACK_KIND, { policyId: p.id, ver: v.ver }, { limit: 10_000 })).map((x) => x.data.userId));
      let told = 0;
      for (const m of ackers) {
        if (done.has(m.id) || !(await once(t, `ack.${p.id}.${v.ver}.${m.id}`))) continue;
        told++; await t.notify(m.id, `Reminder: read and acknowledge policy ${p.id} ${p.name.slice(0, 80)} (version ${v.ver}).`);
      }
      // gap G4 (0044): twice as long after publication, still not acknowledged: the member's manager is told, once (no manager: nobody more)
      if (t.now - at >= 2 * ACK_REMIND_DAYS * DAY) {
        const facts = c.members.map((x) => ({ userId: x.id, role: x.role, status: "Active", manager: x.manager ?? null }));
        for (const m of ackers) {
          const boss = managerOf(facts, m.id); if (!boss || done.has(m.id) || !(await once(t, `ack-escalated.${p.id}.${v.ver}.${m.id}`))) continue;
          told++; await t.notify(boss, `${m.name} has not acknowledged policy ${p.id} ${p.name.slice(0, 80)} (version ${v.ver}), published ${2 * ACK_REMIND_DAYS} or more days ago. You are their manager in Selvara.`);
          await t.audit("policy.acknowledgement.escalated", `${p.id} v${v.ver}: ${m.name}'s manager told`, "Policy", true);
        }
      }
      if (told) { n += told; await t.audit("policy.acknowledgement.reminder", `${p.id} v${v.ver}: ${told} member${told === 1 ? "" : "s"} reminded`, "Policy", true); }
    }
  });
  return n;
}

/** Job 11: an open issue past its due day: its owner is told; ISSUE_ESCALATE_DAYS later, whoever raised it and the company admins too. */
async function issueSla(t: WsTx, c: JobCtx): Promise<number> {
  const today = isoDayOf(t.now); let n = 0; const active = new Set(c.members.map((m) => m.id));
  const admins = c.members.filter((m) => m.role === "admin").map((m) => m.id);
  await t.scan<Issue>("issue", { dueIsDay: true, dueDate: { lt: today } }, async (batch) => {
    for (const rec of batch) {
      const x = rec.data; if (x.status === "Closed" || !(x.dueDate < today)) continue;
      if (await once(t, `issue-overdue.${x.id}.${x.dueDate}`)) {
        n++; await t.audit("issue.overdue", `${x.id}: ${x.sev}, due ${x.dueDate}; owner told`, "Issue", true);
        if (active.has(x.ownerId)) await t.notify(x.ownerId, `Overdue: issue ${x.id} (${x.sev}) was due on ${x.dueDate}.`);
      }
      if (addDays(x.dueDate, ISSUE_ESCALATE_DAYS) <= today && (await once(t, `issue-escalated.${x.id}.${x.dueDate}`))) {
        n++; await t.audit("issue.escalated", `${x.id}: ${x.sev}, ${ISSUE_ESCALATE_DAYS} days past due ${x.dueDate}; raiser and admins told`, "Issue", true);
        for (const id of new Set([x.createdById, ...admins])) if (id && id !== x.ownerId && active.has(id)) await t.notify(id, `Escalated: issue ${x.id} (${x.sev}) is ${ISSUE_ESCALATE_DAYS} days past its due date ${x.dueDate}. Owner: ${x.owner}.`);
      }
    }
  });
  return n;
}
const addDays = (iso: string, days: number) => isoDayOf(Date.parse(iso + "T00:00:00Z") + days * DAY);

/** Job 21: the requests that ran out are closed by their modules' sweeps (each records what its own expiry means); every pending request
 *  past half and nine tenths of its window reminds the people who may still decide it (by role and duty, the rule the decision uses: BP-003), once per stage. Platform-assisted requests are left
 *  to platform staff (their list shows the expiry). */
async function approvalReminders(t: WsTx, c: JobCtx): Promise<number> {
  await sweepRisk(t); await sweepExceptions(t); await sweepPolicies(t); await sweepPeople(t); await sweepApprovals(t, ISSUE_KINDS);
  let n = 0;
  for (const a of await t.pendingApprovals(null, false, 2000)) {
    const span = a.expiresAt - a.createdAt; if (span <= 0 || a.approverRoles.includes("platform")) continue;
    const done = ((t.now - a.createdAt) / span) * 100; const stage = [...APPROVAL_STAGES].reverse().find((s) => done >= s);
    if (!stage || !(await once(t, `approval.${a.id}.${stage}`))) continue;
    const voted = new Set(a.votes.map((v) => v.by));
    const who = c.members.filter((m) => a.approverRoles.includes(deciderBase(m.role, c.duties.get(m.id) ?? [], c.tier, a.kind, a.approverRoles)) && m.id !== a.requestedBy && !a.forbid.includes(m.id) && !voted.has(m.id));
    for (const m of who) await t.notify(m.id, `Reminder: "${a.title.slice(0, 120)}" waits for a decision. It expires ${new Date(a.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`);
    n++; await t.audit("approval.reminder.sent", `${a.title} (${a.id}): ${stage}% of its window; ${who.length} approver${who.length === 1 ? "" : "s"} reminded`, "Approval", true);
  }
  return n;
}

export const JOBS: Job[] = [
  { n: 1, id: "control-test-due", name: "Control test due", cadence: "daily", ready: true, note: "Manual tests with a frequency: 7 days before, on the day, and Overdue 7 days after (to each owner's manager too, or the admins when an owner has none); a Pass stops counting more than 14 days after.", company: controlTestDue },
  { n: 2, id: "connector-sync", name: "Connector sync", cadence: "daily", ready: true, note: "Records the decay of an automated Pass not synced for 3 days; the syncs themselves still run when an admin opens Integrations.", company: (t, c) => decayStale(t, c.members) },
  { n: 3, id: "evidence-validity", name: "Evidence validity", cadence: "daily", ready: true, note: "Validity by type is Screenshot or other (evidence types are file formats, not the review's kinds).", company: evidenceValidity },
  { n: 4, id: "evidence-request-reminders", name: "Evidence request reminders", cadence: "hourly", ready: true, all: async (d) => { const r = await runReminders(d); return { done: r.overdue + r.reminders, failed: r.failed }; } },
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
  { n: 26, id: "audit-chain-check", name: "Audit chain check", cadence: "daily", ready: true, note: "Each chain from the entry verified last, and in full every week; compared with the previous signed checkpoint.", all: auditChainCheck },
  { n: 27, id: "audit-checkpoint", name: "Signed audit checkpoint", cadence: "daily", ready: true, note: "Production only: fails on a day without a signed checkpoint.", all: auditCheckpointJob },
];

/** Whether the job runs in the tick at `at`: hourly ones every tick, daily ones in the tick of DAILY_HOUR_UTC. */
export const dueAt = (j: Job, at: number) => j.ready && (j.cadence === "hourly" || new Date(at).getUTCHours() === DAILY_HOUR_UTC);

export interface TickResult { at: number; companies: number; jobs: Record<string, JobCount> }

/** One tick: the due jobs for every active company. `only`: the tests' choice of jobs (the route never passes it). */
export async function runTick(d: Deps, only?: string[]): Promise<TickResult> {
  const at = d.now(); const due = JOBS.filter((j) => (only ? only.includes(j.id) && j.ready : dueAt(j, at)));
  const out: TickResult = { at, companies: 0, jobs: Object.fromEntries(due.map((j) => [j.id, { done: 0, failed: 0 }])) };
  for (const j of due.filter((x) => x.all)) {
    try { out.jobs[j.id] = await j.all!(d); } catch (e) { out.jobs[j.id].failed++; logFailure(`cron/tick (${j.id})`, e); }
  }
  const perCompany = due.filter((x) => x.company);
  if (perCompany.length) {
    let tenants: string[] = [];
    try { tenants = await d.plat.schedulerTenants(); } // without the list no company's job can run: each one failed, and the run is still recorded and told
    catch (e) { for (const j of perCompany) out.jobs[j.id].failed++; logFailure("cron/tick (companies)", e); }
    out.companies = tenants.length;
    for (const tenantId of tenants) {
      const sys: Actor = { id: "", name: "System", role: "system", tenantId, ip: "system" };
      let c: JobCtx;
      try { // read before any unit of work (connGuard.ts)
        const g = await d.dir.governanceOf(tenantId, ""); const company = (await d.dir.joinPolicy(tenantId)).company;
        const rows = await d.dir.members(tenantId, "", "Active"); const tier = g.platform.tier;
        const off = perCompany.some((j) => j.id === "suspended-members") ? await d.dir.members(tenantId, "", "Suspended") : [];
        c = { tenantId, company, after: [], suspended: off.map((m) => ({ id: m.userId, name: m.person, since: m.decidedAt ?? m.since })), settings: effectiveAll(g.platform, g.company), tier,
          duties: new Map(rows.map((m) => [m.userId, dutiesOf(m.role, m.duties ?? [], tier).effective])),
          members: rows.map((m) => ({ id: m.userId, name: m.person, role: m.role, email: m.email, since: m.since, decidedAt: m.decidedAt, lastActive: m.lastActive, manager: m.manager ?? null })) };
      } catch (e) { for (const j of perCompany) out.jobs[j.id].failed++; logFailure("cron/tick (company)", e); continue; }
      for (const j of perCompany) {
        const jc: JobCtx = { ...c, after: [] };
        try { out.jobs[j.id].done += await d.ws.tx(sys, d.now(), (t) => { jc.after.length = 0; return j.company!(t, jc); }); }
        catch (e) { if (e instanceof WsConflict) continue; out.jobs[j.id].failed++; logFailure(`cron/tick (${j.id})`, e); continue; } // a conflict waits for the next tick
        for (const f of jc.after) { try { await f(d); } catch (e) { out.jobs[j.id].failed++; logFailure(`cron/tick (${j.id}, after)`, e); } } // committed: emails, ending a membership
      }
    }
  }
  const summary = Object.entries(out.jobs).map(([k, v]) => `${k} ${v.done}${v.failed ? ` (${v.failed} failed)` : ""}${v.left ? ` (${v.left} left to the next run)` : ""}`).join("; ");
  try {
    await d.plat.jobLog("system.job.run", `${isoHour(at)}: ${out.companies} compan${out.companies === 1 ? "y" : "ies"}; ${summary || "nothing due"}`, at);
    for (const [k, v] of Object.entries(out.jobs)) if (v.failed) await d.plat.jobLog("system.job.failed", `${isoHour(at)}: ${k}: ${v.failed} failure${v.failed === 1 ? "" : "s"}`, at);
  } catch (e) { logFailure("cron/tick (log)", e); }
  try { await d.plat.recordRun({ ...out, finishedAt: d.now(), daily: due.some((j) => j.cadence === "daily") }); } catch (e) { logFailure("cron/tick (record)", e); }
  await tellFailed(d, out).catch((e) => logFailure("cron/tick (alert)", e)); // never fails the run
  return out;
}
const jobName = (id: string) => JOBS.find((j) => j.id === id)?.name ?? id;
const failedOf = (jobs: Record<string, JobCount>) => failedJobs(jobs).map(([id, v]) => ({ name: jobName(id), failed: v.failed }));
/** How many failed jobs a notice names; the email and Platform Security list them all. */
const NOTICE_JOBS = 5;
/** BP-011: one email and one notice to each active platform super admin about a run with failed jobs. One person's failure never stops the rest. */
async function tellFailed(d: Deps, run: TickResult): Promise<void> {
  const jobs = failedOf(run.jobs); if (!jobs.length) return;
  const when = `${new Date(run.at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  for (const id of await d.plat.superAdmins("")) {
    try {
      const p = await d.store.profileById(id); if (p?.status !== "Active") continue;
      await d.store.insertNotice({ id: randomUUID().replace(/-/g, "").slice(0, 12), userId: id, at: d.now(), link: "/admin/security",
        text: `The scheduled run of ${when} had ${jobs.length} failed job${jobs.length === 1 ? "" : "s"}: ${jobs.slice(0, NOTICE_JOBS).map((j) => `${j.name} (${j.failed})`).join(", ")}${jobs.length > NOTICE_JOBS ? ` and ${jobs.length - NOTICE_JOBS} more` : ""}.`.slice(0, 300) }).catch((e) => logFailure("cron/tick (alert notice)", e));
      await sendMail(d, p.email, { t: "jobs-failed", run: when, jobs, link: `${d.site.origin}/admin/security` }, { tenantId: null, actor: "System", ip: "system" });
    } catch (e) { logFailure("cron/tick (alert)", e); }
  }
}

/** GET system/jobs (BP-011): the scheduler's health for an outside monitor, without a session: one word, nothing else. Runs that cannot
 *  be read answer failed. The deploy check does not use it (system/ready). */
export async function jobsReady(d: Deps) {
  try { const status = runResult(await d.plat.lastRuns(), d.now()); return { status: status === "ok" ? 200 : 503, body: { status } }; }
  catch (e) { logFailure("GET system/jobs", e); return { status: 503, body: { status: "failed" } }; }
}
/** GET admin/jobs: the same result for platform staff, with when the last run and the last one with the daily jobs finished, the
 *  failed jobs of both (a job in both: as in the last run), and what a job with a time limit left to the next daily run (BP-032). */
export async function jobsView(d: Deps) {
  const runs = await d.plat.lastRuns(); const { last, daily } = runs;
  return { status: runResult(runs, d.now()), finishedAt: last?.finishedAt ?? null, dailyAt: daily?.finishedAt ?? null, companies: last?.companies ?? 0, ran: Object.keys(last?.jobs ?? {}).length,
    left: Object.entries(daily?.jobs ?? {}).flatMap(([id, v]) => (v.left ? [{ name: jobName(id), left: v.left }] : [])),
    failed: failedOf({ ...Object.fromEntries(failedJobs(daily?.jobs ?? {})), ...Object.fromEntries(failedJobs(last?.jobs ?? {})) }) };
}
const isoHour = (at: number) => new Date(at).toISOString().slice(0, 13) + ":00Z";

/** GET cron/tick: Vercel Cron (daily on the Hobby plan, hourly on a paid one), authenticated by CRON_SECRET only (no cookie, no origin), as the purge job. */
export async function cronTick(d: Deps, r: { headers: Record<string, string | undefined> }) {
  const secret = cronSecretOf(d);
  if (secret.length < 32) return { status: 503, body: { error: "The scheduler is not configured." } };
  if (!cronAuthorized(r.headers.authorization, secret)) return { status: 403, body: { error: "Not permitted." } };
  return { status: 200, body: await runTick(d) };
}
