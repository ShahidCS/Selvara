/* Server-only. The time of a scheduled run (server/scheduler.ts): the function stops at 60 seconds (pages/api/[...path].ts maxDuration), so the
   run stops starting work after RUN_MS, keeps its place for the next run, and has the rest to finish what it started, record itself and tell. */
/** The time a whole scheduled run may start work for. */
export const RUN_MS = 45_000;
/** The emails sent at once. */
const AT_ONCE = 5;
/** How long the emails of one job may take, `left` milliseconds before the run's end: 10 seconds, and 5 when the job ended as the time did. */
export const mailMs = (left: number) => Math.min(10_000, Math.max(5_000, left));

/** The companies of a job in turn: they start after the last one the run before finished (`after`), and stop when the time is up. */
export class Turns {
  /** The companies not finished, in turn (set when the loop ends, also by `break`: the company it was at is not finished). */ left: string[] = [];
  /** The company finished last, where the next run goes on. One that uses up a whole run alone counts as passed, so the others get their turn. */ place: string;
  /** `time`: the milliseconds left (none given: no limit). `started`: told of each company before it starts. */
  constructor(readonly time: () => number = () => Infinity, after = "", private started?: (id: string) => void) { this.place = after; }
  *of(ids: readonly string[]): Generator<string> {
    const all = [...ids].sort(); const from = Math.max(0, all.findIndex((x) => x > this.place)); const turn = [...all.slice(from), ...all.slice(0, from)];
    let k = 0; let open = false;
    try { for (; k < turn.length && this.time() > 0; k++) { open = true; this.started?.(turn[k]); yield turn[k]; open = false; this.place = turn[k]; } }
    finally { this.left = turn.slice(k); if (open && k === 0) this.place = turn[0]; }
  }
}

/** Runs the tasks (emails), a few at once, for at most `ms`. Returns how many failed or were not finished by then; `unstarted` is called with
 *  each task that never began, so its email certainly did not go. */
export async function sendWithin(tasks: readonly (() => Promise<unknown>)[], ms: number, onError: (e: unknown) => void, unstarted?: (i: number) => void): Promise<number> {
  if (!tasks.length) return 0;
  let next = 0, done = 0, threw = 0, over = false; let timer: ReturnType<typeof setTimeout> | undefined;
  const worker = async () => { while (!over && next < tasks.length) { try { await tasks[next++](); done++; } catch (e) { threw++; if (!over) onError(e); } } };
  await Promise.race([Promise.all(Array.from({ length: AT_ONCE }, worker)), new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
  over = true; clearTimeout(timer); const cut = tasks.length - done - threw;
  if (cut) onError(new Error(`${cut} of ${tasks.length} not finished within the time`));
  for (let i = next; i < tasks.length; i++) unstarted?.(i);
  return threw + cut;
}
