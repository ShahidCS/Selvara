/* Server-only. The daily check of the audit chains (gap BP-032; CONTROLS LOG-05 and LOG-14; migration 0048), as scheduled jobs 26 and 27.
   - Every chain (the platform's and each company's) is verified every day from the entry verified last, and in full once a week. The work is
     done in steps of STEP entries, each its own statement, and stops at BUDGET_MS: what is left goes on with the next run, the chains that
     waited longest first, and the run says how many were left. A run with no time left for it at all is a failed job. After either, the next run in any hour does
     it before the companies' jobs (scheduler.ts).
   - The chains are then compared with the newest signed checkpoint of an earlier day (checkpoint.ts), whose signature is checked first: a
     database owner who rewrites a chain and its head together cannot make it agree with that.
   - A broken chain is a failed job on every run (every super admin is told: scheduler.ts tellFailed), until two elevated super admins record
     that it was repaired (CHAIN_CLEAR_KIND, admin8.ts): a chain that verifies again proves nothing, because whoever
     rewrote it can make it verify. The next run then verifies it whole, so the clear is for a repaired chain only: one that still has the
     altered or missing entry is recorded as broken again. When the entry cannot be restored the job stays failed until the platform's owner
     decides how to treat it. The platform log names the chain and the entry. The company's admins are told once a month at most, without the entry or the reason: neither helps them,
     and both would help whoever changed the log.
   - In production a day without a signed checkpoint is a failed job too: job 27 makes the day's checkpoint when the purge job did not. */
import type { JobCount } from "@/lib/schedulerRun";
import { isoDay, listCheckpoints, readCheckpoint, runCheckpoint, verifyHere } from "./checkpoint";
import { logFailure } from "./errors";
import { randomId } from "./crypto";
import type { Deps } from "./types";

/** Where a chain's checks stand (0048 audit_chain_check_due): when the newest entry was last reached, when the whole chain was last verified,
 *  whether a full pass is under way, the broken record not ended yet, and when one was last ended. */
export interface ChainDue { scope: string; companyRef: string; tailAt: number | null; fullAt: number | null; fullOpen: boolean; broken: ChainBroken | null; acceptedAt: number | null }
export interface ChainBroken { n: number; reason: string; at: number }
export interface ChainStep { firstBad: number | null; reason: string | null; entries: number; done: boolean }
export interface ChainAnchorMiss { scope: string; companyRef: string; n: number; reason: string }

/** The request (four-eyes between elevated super admins) that ends a chain's broken record. */
export const CHAIN_CLEAR_KIND = "platform-audit-chain-clear";
const DAY = 86_400_000;
/** Entries one step verifies: well inside the database's 8 second limit for a statement. */
export const STEP = 2000;
/** The time one run may start steps for, when the companies' jobs left that much (scheduler.ts runs this check last, or first when it is owed). */
export const BUDGET_MS = 10_000;
/** The whole chain is verified again this long after the last full check (a little under 7 days, so a daily run at the same hour is weekly). */
export const FULL_EVERY_MS = 7 * DAY - 2 * 3600_000;
/** A company's admins are told about a broken chain again after this long, while it stays broken. */
const TOLD_MS = 30 * DAY;
export const BROKEN_NOTICE = "Selvara's daily check found that your company's audit log does not verify. Selvara's platform team has been told and will contact you. Until then, do not rely on the log as complete, and keep any export you already have.";

/** Production, where the signed checkpoint is required (the staging and preview deployments have no signing key by design). */
const inProduction = (d: Deps) => d.production ?? process.env.VERCEL_ENV === "production";

/** Job 26. `o`: the tests' step size and clock. */
export async function auditChainCheck(d: Deps, o: { step?: number; budgetMs?: number; clock?: () => number } = {}): Promise<JobCount> {
  const now = d.now(); const clock = o.clock ?? Date.now; const start = clock(); const budget = o.budgetMs ?? BUDGET_MS; const step = o.step ?? STEP;
  const due = await d.plat.auditChainDue(); const broken = new Map<string, { ref: string; n: number; reason: string }>();
  for (const c of due) if (c.broken) broken.set(c.scope, { ref: c.companyRef, n: c.broken.n, reason: `${c.broken.reason}; first found ${isoDay(c.broken.at)}` });
  let entries = 0, errors = 0, whole = 0; const verified = new Set<string>(); const left = new Set<string>();
  const oldest = (at: (c: ChainDue) => number | null) => (a: ChainDue, b: ChainDue) => (at(a) ?? 0) - (at(b) ?? 0);
  // the new entries of every chain first, for two thirds of the time at most, so the full checks always advance; then the full checks that are
  // due (a chain never verified has only this one)
  const passes = [...due.filter((c) => c.tailAt !== null).sort(oldest((c) => c.tailAt)).map((c) => ({ c, full: false })),
    ...due.filter((c) => c.fullOpen || c.fullAt === null || now - c.fullAt >= FULL_EVERY_MS).sort(oldest((c) => c.fullAt)).map((c) => ({ c, full: true }))];
  for (const { c, full } of passes) {
    if (broken.has(c.scope)) continue; // its record stands whatever a pass finds
    const until = start + (full ? budget : (budget * 2) / 3);
    try {
      for (;;) {
        if (clock() >= until) { left.add(c.scope); break; }
        const s = await d.plat.auditChainStep(c.scope, full, step, now); entries += s.entries;
        if (s.firstBad !== null) { broken.set(c.scope, { ref: c.companyRef, n: s.firstBad, reason: s.reason ?? "entry" }); break; }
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
        // a checkpoint made before a chain's repair was recorded names the chain as it was then
        const made = Date.parse(v.doc.createdAt); const accepted = new Map(due.map((c) => [c.scope, c.acceptedAt ?? -1]));
        for (const x of await d.plat.auditChainAnchors(v.doc.heads.filter((h) => made > (accepted.get(h.scope) ?? -1)), now)) if (!broken.has(x.scope)) broken.set(x.scope, { ref: x.companyRef, n: x.n, reason: `checkpoint of ${day}: ${x.reason}` });
        compared = `compared with the signed checkpoint of ${day}`;
      } else {
        compared = `the checkpoint of ${day} could not be used (${v.reason})`;
        if (v.reason === "bad-signature" || v.reason === "malformed" || inProduction(d)) errors++;
      }
    }
  } catch (e) { errors++; compared = "the comparison with the signed checkpoint failed"; logFailure("cron/tick (audit-chain-check, checkpoint)", e); }
  for (const x of broken.keys()) { verified.delete(x); left.delete(x); }
  for (const x of left) verified.delete(x);
  if (left.size && budget <= 0) errors++; // no chain was looked at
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

/** The chains with a broken record, for platform staff (GET admin/jobs), and whether a request to end it is waiting. */
export async function brokenChains(d: Deps, userId: string): Promise<(ChainBroken & { scope: string; companyRef: string; pending: boolean })[]> {
  const out = [];
  for (const c of await d.plat.auditChainDue()) if (c.broken) out.push({ scope: c.scope, companyRef: c.companyRef, ...c.broken, pending: await d.plat.pendingApproval(userId, CHAIN_CLEAR_KIND, c.scope, d.now()) });
  return out;
}

/** Job 27: the day's signed checkpoint exists, or is made now. Without one in production (no signing key, no storage, a failure) the job fails. */
export async function auditCheckpointJob(d: Deps): Promise<JobCount> {
  if (!inProduction(d)) return { done: 0, failed: 0 };
  const r = await runCheckpoint(d); return r.status === "made" || r.status === "exists" ? { done: 1, failed: 0 } : { done: 0, failed: 1 };
}
