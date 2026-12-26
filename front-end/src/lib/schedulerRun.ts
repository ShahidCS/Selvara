/* The scheduler's last completed runs and what they say (gap BP-011; server/scheduler.ts, migration 0047). Shared by the server and the Admin
   Console's platform security page. Counts only, never a record; the place of a run that ran out of time holds company ids, for the next run
   alone: no screen, answer, log entry or message shows it. */
export interface JobCount { done: number; failed: number; /** BP-032: what a job with a time limit left to the next run (missing: nothing) */ left?: number }
/** `daily`: the run had the daily jobs (on an hourly schedule only one run a day has them). */
export interface SchedulerRun { at: number; finishedAt: number; companies: number; daily?: boolean; jobs: Record<string, JobCount>;
  /** The companies it had no time to finish (missing: none), and where the next run goes on. */ left?: number; place?: RunPlace;
  /** A run that began after this one: gone once it is recorded itself, so one still here after STOPPED_MS was stopped before it finished. */ started?: RunStarted;
  /** When the stopped run began that this run found and went on from (missing: none): this run counts as failed, so it is seen. */ stopped?: number }
/** A run under way, saved before each job and company it starts: `place` is where the next run goes on if this one is stopped now. */
export interface RunStarted { at: number; daily?: boolean; place: RunPlace; /** the company it is at */ company?: string; /** the job it is at */ job?: string }
/** The function a run lives in ends after 60 seconds: a run that began this long ago and is not recorded was stopped. */
export const STOPPED_MS = 120_000;
export const stoppedRun = (last: SchedulerRun | null, now: number): RunStarted | null => (last?.started && now - last.started.at >= STOPPED_MS ? last.started : null);
/** `after`: the company finished last, per job that keeps its own list and for the companies' jobs (COMPANIES); one that finished has none.
 *  The audit chain check, when it did not finish or had no time, is there with "" (it keeps its own place).
 *  `daily`: the companies whose daily jobs are still to run, in the next run whatever its hour.
 *  `stuck`: the companies whose jobs were under way when a run was stopped, with the job when it is known: that one runs last there. */
export interface RunPlace { after: Record<string, string>; daily: string[]; stuck?: Record<string, string> }
export const COMPANIES = "companies";
/** The place the last run left, also one that was stopped; the start when there is none. */
export const placeOf = (r: SchedulerRun | null): RunPlace & { stuck: Record<string, string> } => {
  const p = r?.started?.place ?? r?.place;
  return { after: { ...(p?.after ?? {}) }, daily: Array.isArray(p?.daily) ? p.daily.map(String) : [], stuck: { ...(p?.stuck ?? {}) } };
};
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
/** Failed first of all when the last run was stopped before it finished; never run (the daily jobs never completed), late (they last completed 26 hours ago or more, whatever ran since), failed (that run or the
 *  last one had a failed job, had no time for every company or found one that was stopped), or ok. */
export const runResult = ({ last, daily }: LastRuns, now: number): RunResult =>
  stoppedRun(last, now) ? "failed" : !daily ? "never run" : now - daily.finishedAt >= RUN_LATE_MS ? "late" : [daily, last].some((r) => r && (failedJobs(r.jobs).length || r.left || r.stopped !== undefined)) ? "failed" : "ok";
