/* Server-only. The scheduler's idempotency stamp (server/scheduler.ts): a `job-stamp` workspace record per thing and stage, so a second run,
   or a run the next hour after a failed one, records or sends nothing twice. */
import type { WsTx } from "./ws/store";

export const STAMP = "job-stamp";

/** Records that `id` was done, once: false when it was done before (the stamp exists). */
export async function once(t: WsTx, id: string): Promise<boolean> {
  const key = id.slice(0, 80);
  if (await t.get(STAMP, key)) return false;
  await t.insert(STAMP, key, { at: t.now });
  return true;
}
