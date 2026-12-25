/* The scheduler's last completed runs and what they say (gap BP-011; server/scheduler.ts, migration 0047). Shared by the server and the Admin
   Console's platform security page. Counts only, never a record; the place of a run that ran out of time holds company ids, for the next run
   alone: no screen, answer, log entry or message shows it. */
export interface JobCount { done: number; failed: number; /** BP-032: what a job with a time limit left to the next run (missing: nothing) */ left?: number }
/** `daily`: the run had the daily jobs (on an hourly schedule only one run a day has them). */
export interface SchedulerRun { at: number; finishedAt: number; companies: number; daily?: boolean; jobs: Record<string, JobCount>;
  /** The companies it had no time to finish (missing: none), and where the next run goes on. */ left?: number; place?: RunPlace }
/** `after`: the company finished last, per job that keeps its own list and for the companies' jobs (COMPANIES); one that finished has none.
 *  The audit chain check, when it did not finish or had no time, is there with "" (it keeps its own place).
 *  `daily`: the companies whose daily jobs are still to run, in the next run whatever its hour. */
export interface RunPlace { after: Record<string, string>; daily: string[] }
export const COMPANIES = "companies";
/** The place the last run left; the start when there is none. */
export const placeOf = (r: SchedulerRun | null): RunPlace => ({ after: { ...(r?.place?.after ?? {}) }, daily: Array.isArray(r?.place?.daily) ? r.place.daily.map(String) : [] });
/** The last completed run, and the last one that had the daily jobs (the same run on a daily schedule). */
export interface LastRuns { last: SchedulerRun | null; daily: SchedulerRun | null }
export type RunResult = "ok" | "late" | "failed" | "never run";
/** A daily run (exception EX-11) may start up to an hour late, so a day and two hours without one means a run was missed. */
export const RUN_LATE_MS = 26 * 3600_000;

/** A stored run, or null for none (or anything that is not one). */
const schedulerRunOf = (v: unknown): SchedulerRun | null => {
  const r = v as SchedulerRun | null;
  return r && typeof r === "object" && Number.isFinite(r.finishedAt) && !!r.jobs && typeof r.jobs === "object" ? r : null;
};
export const lastRunsOf = (v: unknown): LastRuns => { const r = (v ?? {}) as Partial<LastRuns>; return { last: schedulerRunOf(r.last), daily: schedulerRunOf(r.daily) }; };
export const failedJobs = (jobs: Record<string, JobCount>) => Object.entries(jobs).filter(([, v]) => v.failed > 0);
/** Never run (the daily jobs never completed), late (they last completed 26 hours ago or more, whatever ran since), failed (that run or the
 *  last one had a failed job or no time for every company), or ok. */
export const runResult = ({ last, daily }: LastRuns, now: number): RunResult =>
  !daily ? "never run" : now - daily.finishedAt >= RUN_LATE_MS ? "late" : [daily, last].some((r) => r && (failedJobs(r.jobs).length || r.left)) ? "failed" : "ok";
