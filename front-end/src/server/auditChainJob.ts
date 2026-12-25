/* Server-only. The daily check of the audit chains (gap BP-032; CONTROLS LOG-05 and LOG-14; migration 0049), as scheduled jobs 24 and 25.
   - Every chain (the platform's and each company's) is verified every day from the entry verified last, and in full once a week. The work is
     done in steps of STEP entries, each its own statement, and stops at BUDGET_MS: what is left goes on with the next run, the chains that
     waited longest first, and the run says how many were left.
   - The chains are then compared with the newest signed checkpoint of an earlier day (checkpoint.ts), whose signature is checked first: a
     database owner who rewrites a chain and its head together cannot make it agree with that.
   - A broken chain is a failed job on every run until it is repaired (every super admin is told: scheduler.ts tellFailed). The platform log
     names the chain and the entry. The company's admins are told once a month at most, without the entry or the reason: neither helps them,
     and both would help whoever changed the log.
   - In production a day without a signed checkpoint is a failed job too: job 25 makes the day's checkpoint when the purge job did not. */
import type { JobCount } from "@/lib/schedulerRun";
import { isoDay, listCheckpoints, readCheckpoint, runCheckpoint, verifyHere } from "./checkpoint";
import { logFailure } from "./errors";
import { randomId } from "./crypto";
import type { Deps } from "./types";

/** Where a chain's checks stand (0049 audit_chain_check_due): when the newest entry was last reached, when the whole chain was last verified,
 *  and whether a full pass is under way. */
export interface ChainDue { scope: string; companyRef: string; tailAt: number | null; fullAt: number | null; fullOpen: boolean }
export interface ChainStep { firstBad: number | null; reason: string | null; entries: number; done: boolean }
export interface ChainAnchorMiss { scope: string; companyRef: string; n: number; reason: string }

const DAY = 86_400_000;
/** Entries one step verifies: well inside the database's 8 second limit for a statement. */
export const STEP = 2000;
/** The time one run may start steps for: the tick has 60 seconds for every job. */
export const BUDGET_MS = 10_000;
/** The whole chain is verified again this long after the last full check (a little under 7 days, so a daily run at the same hour is weekly). */
export const FULL_EVERY_MS = 7 * DAY - 2 * 3600_000;
/** A company's admins are told about a broken chain again after this long, while it stays broken. */
const TOLD_MS = 30 * DAY;
export const BROKEN_NOTICE = "Selvara's daily check found that your company's audit log does not verify. Selvara's platform team has been told and will contact you. Until then, do not rely on the log as complete, and keep any export you already have.";

/** Production, where the signed checkpoint is required (the staging and preview deployments have no signing key by design). */
const inProduction = (d: Deps) => d.production ?? process.env.VERCEL_ENV === "production";

/** Job 24. `o`: the tests' step size and clock. */
export async function auditChainCheck(d: Deps, o: { step?: number; budgetMs?: number; clock?: () => number } = {}): Promise<JobCount> {
  const now = d.now(); const clock = o.clock ?? Date.now; const start = clock(); const budget = o.budgetMs ?? BUDGET_MS; const step = o.step ?? STEP;
  const due = await d.plat.auditChainDue(); const broken = new Map<string, { ref: string; n: number; reason: string }>();
  let entries = 0, errors = 0, whole = 0; const verified = new Set<string>(); const left = new Set<string>();
  const oldest = (at: (c: ChainDue) => number | null) => (a: ChainDue, b: ChainDue) => (at(a) ?? 0) - (at(b) ?? 0);
  // the new entries of every chain first, for two thirds of the time at most, so the full checks always advance; then the full checks that are
  // due (a chain never verified has only this one)
  const passes = [...due.filter((c) => c.tailAt !== null).sort(oldest((c) => c.tailAt)).map((c) => ({ c, full: false })),
    ...due.filter((c) => c.fullOpen || c.fullAt === null || now - c.fullAt >= FULL_EVERY_MS).sort(oldest((c) => c.fullAt)).map((c) => ({ c, full: true }))];
  for (const { c, full } of passes) {
    const until = start + (full ? budget : (budget * 2) / 3);
    try {
      for (;;) {
        if (clock() >= until) { left.add(c.scope); break; }
        const s = await d.plat.auditChainStep(c.scope, full, step, now); entries += s.entries;
        if (s.firstBad !== null) { if (!broken.has(c.scope)) broken.set(c.scope, { ref: c.companyRef, n: s.firstBad, reason: s.reason ?? "entry" }); break; }
        if (s.done) { verified.add(c.scope); if (full) whole++; break; }
      }
    } catch (e) { errors++; logFailure("cron/tick (audit-chain-check)", e); }
  }
  // the previous signed checkpoint
  let compared = "no earlier signed checkpoint to compare with";
  try {
    const day = (await listCheckpoints(d)).find((x) => x.date < isoDay(now))?.date; const text = day ? await readCheckpoint(d, day) : null;
    if (day) {
      const v = verifyHere(d, text ?? "");
      if (v.ok === true) {
        for (const x of await d.plat.auditChainAnchors(v.doc.heads)) if (!broken.has(x.scope)) broken.set(x.scope, { ref: x.companyRef, n: x.n, reason: `checkpoint of ${day}: ${x.reason}` });
        compared = `compared with the signed checkpoint of ${day}`;
      } else {
        compared = `the checkpoint of ${day} could not be used (${v.reason})`;
        if (v.reason === "bad-signature" || v.reason === "malformed" || inProduction(d)) errors++;
      }
    }
  } catch (e) { errors++; compared = "the comparison with the signed checkpoint failed"; logFailure("cron/tick (audit-chain-check, checkpoint)", e); }
  for (const x of broken.keys()) { verified.delete(x); left.delete(x); }
  for (const x of left) verified.delete(x);
  const log = (action: string, target: string) => d.store.audit({ at: d.now(), actor: "System", actorId: null, tenantId: null, action, target, cat: "System", space: "admin", ip: "system" });
  for (const [scope, x] of broken) {
    try { await log("platform.audit.chain.broken", `${x.ref}: does not verify at entry ${x.n} (${x.reason})`); if (scope !== "platform") await tellCompany(d, scope); }
    catch (e) { errors++; logFailure("cron/tick (audit-chain-check, tell)", e); }
  }
  await log("platform.audit.chain.checked", `${verified.size} of ${due.length} chain${due.length === 1 ? "" : "s"} verified to the newest entry (${entries} entries, ${whole} in full); ${broken.size} broken; ${
    left.size ? `${left.size} not finished, continued by the next run` : "all finished"}; ${compared}`);
  return { done: verified.size, failed: broken.size + errors, ...(left.size ? { left: left.size } : {}) };
}
async function tellCompany(d: Deps, tenantId: string): Promise<void> {
  if (await d.store.kvGet("chaintold", tenantId)) return;
  for (const userId of await d.dir.admins(tenantId, "")) await d.store.insertNotice({ id: randomId(9), userId, at: d.now(), tenantId, text: BROKEN_NOTICE, link: "/ws/auditlog" });
  await d.store.kvSet("chaintold", tenantId, d.now(), TOLD_MS);
}

/** Job 25: the day's signed checkpoint exists, or is made now. Without one in production (no signing key, no storage, a failure) the job fails. */
export async function auditCheckpointJob(d: Deps): Promise<JobCount> {
  if (!inProduction(d)) return { done: 0, failed: 0 };
  const r = await runCheckpoint(d); return r.status === "made" || r.status === "exists" ? { done: 1, failed: 0 } : { done: 0, failed: 1 };
}
