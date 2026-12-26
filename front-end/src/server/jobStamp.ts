/* Server-only. The scheduler's idempotency stamp (server/scheduler.ts): a `job-stamp` workspace record per thing and stage, so a second run,
   or a run the next hour after a failed one, records or sends nothing twice.
   An email's stamp is written before the email is sent, so a run that is killed never sends it twice. One that certainly did not go (no
   provider is set up, the address had its limit, the provider refused it) is put back (`unsent`), and the next run sends it while its stage
   lasts: at most MAIL_TRIES times when the provider refuses it. */
import type { WsTx } from "./ws/store";

export const STAMP = "job-stamp";
/** The most things one unit of work of a job records or sends: the rest is the job's next one, so none is too long to finish. */
export const UNIT_MAX = 250;
/** How often an email the provider refuses is tried, a run each. */
export const MAIL_TRIES = 3;
const keyOf = (id: string) => id.slice(0, 80);

/** Records that `id` was done, once: false when it was done before (the stamp exists). */
export async function once(t: WsTx, id: string): Promise<boolean> {
  if (await t.get(STAMP, keyOf(id))) return false;
  await stamp(t, id);
  return true;
}
/** Records that `id` was done (one that `unstamped` returned). */
export const stamp = (t: WsTx, id: string) => t.insert(STAMP, keyOf(id), { at: t.now });
/** The items whose stamp is not there yet, read together; `id` null leaves an item out. */
export async function unstamped<T>(t: WsTx, items: readonly T[], id: (x: T) => string | null): Promise<T[]> {
  const todo = new Map<string, T>(); for (const x of items) { const k = id(x); if (k !== null && !todo.has(keyOf(k))) todo.set(keyOf(k), x); }
  if (todo.size) for (const r of await t.getMany(STAMP, [...todo.keys()])) todo.delete(r.id);
  return [...todo.values()];
}

interface MailStamp { at: number; /** refused by the provider so often */ tries?: number; /** the email is still to be sent */ unsent?: true }
/** The stamp of something an email tells: null when it is done; `first`: it was not announced yet; `send`: its email goes now. */
export async function mailTurn(t: WsTx, id: string, noMail = false): Promise<{ first: boolean; send: boolean } | null> {
  const rec = await t.get<MailStamp>(STAMP, keyOf(id));
  if (!rec) { await t.insert(STAMP, keyOf(id), { at: t.now, ...(noMail ? { unsent: true } : {}) }); return { first: true, send: !noMail }; }
  if (noMail || !rec.data.unsent) return null;
  const { unsent: _sentNow, ...rest } = rec.data; void _sentNow; await t.update(STAMP, rec.id, rest, rec.version);
  return { first: false, send: true };
}
/** Its email did not go: the next run sends it, unless the provider refused it (`refused`) MAIL_TRIES times. */
export async function mailBack(t: WsTx, id: string, refused: boolean): Promise<void> {
  const rec = await t.get<MailStamp>(STAMP, keyOf(id)); if (!rec) return;
  const tries = (rec.data.tries ?? 0) + (refused ? 1 : 0);
  await t.update(STAMP, rec.id, { at: rec.data.at, tries, ...(tries < MAIL_TRIES ? { unsent: true } : {}) }, rec.version);
}
/** Counts a refusal of an email whose record keeps its own state: whether it may be tried again. */
export async function mailRefused(t: WsTx, id: string): Promise<boolean> {
  const rec = await t.get<MailStamp>(STAMP, keyOf(id)); const tries = (rec?.data.tries ?? 0) + 1;
  if (rec) await t.update(STAMP, rec.id, { at: rec.data.at, tries }, rec.version); else await t.insert(STAMP, keyOf(id), { at: t.now, tries });
  return tries < MAIL_TRIES;
}
