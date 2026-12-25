/* The scheduler's last completed runs and what they say (gap BP-011; server/scheduler.ts, migration 0047). Shared by the server and the Admin
   Console's platform security page. Counts per job only: never a company or a record. */
export interface JobCount { done: number; failed: number; /** BP-032: what a job with a time limit left to the next run (missing: nothing) */ left?: number }
/** `daily`: the run had the daily jobs (on an hourly schedule only one run a day has them). */
export interface SchedulerRun { at: number; finishedAt: number; companies: number; daily?: boolean; jobs: Record<string, JobCount> }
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
 *  last one had a failed job), or ok. */
export const runResult = ({ last, daily }: LastRuns, now: number): RunResult =>
  !daily ? "never run" : now - daily.finishedAt >= RUN_LATE_MS ? "late" : [daily, last].some((r) => r && failedJobs(r.jobs).length) ? "failed" : "ok";
