/* The scheduler's last completed run and what it says (gap BP-011; server/scheduler.ts, migration 0047). Shared by the server and the Admin
   Console's platform security page. Counts per job only: never a company or a record. */
export interface SchedulerRun { at: number; finishedAt: number; companies: number; jobs: Record<string, { done: number; failed: number }> }
export type RunResult = "ok" | "late" | "failed" | "never run";
/** A daily run (exception EX-11) may start up to an hour late, so a day and two hours without one means a run was missed. */
export const RUN_LATE_MS = 26 * 3600_000;

/** A stored run, or null for none (or anything that is not one). */
export const schedulerRunOf = (v: unknown): SchedulerRun | null => {
  const r = v as SchedulerRun | null;
  return r && typeof r === "object" && Number.isFinite(r.finishedAt) && !!r.jobs && typeof r.jobs === "object" ? r : null;
};
/** Never run, late (no run completed in the last 26 hours, whatever the last one did), failed (it had a failed job), or ok. */
export const runResult = (run: SchedulerRun | null, now: number): RunResult =>
  !run ? "never run" : now - run.finishedAt >= RUN_LATE_MS ? "late" : Object.values(run.jobs).some((j) => j.failed > 0) ? "failed" : "ok";
