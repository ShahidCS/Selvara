/* Server-only. What follows when a company's active admins change (a role change, a suspension, an offboarding, a removal by the identity
   provider, a transfer, however it happened; owner decisions of 2026-12-29, docs/security/SOD_MATRIX.md section 23, CONTROLS ACC-22):
   - the Company Owner role passed to somebody: that person and every other active admin are told, once. The company's record of who was told
     last (a `job-stamp`) starts silently for a company that has none;
   - an API key whose creator is no longer an active Company Admin is revoked for good: it never works again, also when they become an admin
     again. An approved key not opened yet, and a request still waiting, end too. The remaining admins are told which keys.
   Called once the change has committed, outside any unit of work (ws/connGuard.ts), and by the daily job 32 for a change it was not called
   for. A failure is logged and never fails the change. The person who made it reads the message in the answer instead of a notice. */
import { STAMP } from "./jobStamp";
import { logFailure } from "./errors";
import { tellPeople } from "./platformNotices";
import type { Deps } from "./types";
import { revokeKeysOf } from "./ws/apikeys";
import { WsConflict, type Actor } from "./ws/store";

const OWNER = "company-owner";
const system = (tenantId: string, ip = "system"): Actor => ({ id: "", name: "System", role: "system", tenantId, ip });
/** A change saved at the same moment: read again, twice. */
async function again<T>(f: () => Promise<T>, tries = 3): Promise<T> { try { return await f(); } catch (e) { if (e instanceof WsConflict && tries > 1) return again(f, tries - 1); throw e; } }

/** Who is Company Owner now: read before a change that may end their membership, and given to `adminsChanged` as `was`. */
export const ownerNow = async (d: Deps, tenantId: string) => (await d.dir.designations(tenantId, "")).owner ?? undefined;
/** `was`: who held it before the change, when the caller knows: told also when the company has no record yet. */
async function tellOwner(d: Deps, a: { tenantId: string; id: string }, was?: string): Promise<void> {
  const now = (await d.dir.designations(a.tenantId, "")).owner ?? "";
  const before = await d.ws.tx(system(a.tenantId), d.now(), async (t) => {
    const rec = await t.get<{ at: number; owner: string }>(STAMP, OWNER); const prev = rec ? rec.data.owner : was && was !== now ? was : null;
    if (!rec) await t.insert(STAMP, OWNER, { at: t.now, owner: now }); else if (rec.data.owner !== now) await t.update(STAMP, OWNER, { at: t.now, owner: now }, rec.version);
    return prev === null || prev === now || !now ? null : { prev };
  });
  if (!before) return;
  const name = async (id: string) => (id ? (await d.store.profileById(id))?.person : "") || ""; const who = (await name(now)) || "A company admin"; const prev = await name(before.prev);
  const company = (await d.dir.joinPolicy(a.tenantId)).company; const place = prev ? `, in place of ${prev}` : "";
  await tellPeople(d, [now].filter((x) => x !== a.id), { tenantId: a.tenantId, link: "/ws/team", text: `You are now Company Owner of ${company}${place}. You keep your admin role. Appoint a deputy in Team & Rules, so somebody can take over from you.`,
    mail: { t: "company-owner", company, link: `${d.site.origin}/ws/team` } });
  await tellPeople(d, (await d.dir.admins(a.tenantId, "")).filter((x) => x !== now && x !== a.id), { tenantId: a.tenantId, link: "/ws/team", text: `${who} is now Company Owner of ${company}${place}.` });
}
/** `a.id`: who made the change ("" when nobody of the company did). Returns what they should know about the keys, as `warning`. */
export async function adminsChanged(d: Deps, a: { tenantId: string; id: string; ip?: string }, was?: string): Promise<{ warning?: string }> {
  await again(() => tellOwner(d, a, was)).catch((e) => logFailure("company owner notice", e));
  const text = await keysOfLeavers(d, a).catch((e) => { logFailure("API keys of a former admin", e); return null; });
  return text ? { warning: text } : {};
}
export async function keysOfLeavers(d: Deps, a: { tenantId: string; id: string; ip?: string }): Promise<string | null> {
  const admins = await d.dir.admins(a.tenantId, ""); // read before the unit of work
  return again(() => d.ws.tx(system(a.tenantId, a.ip), d.now(), (t) => revokeKeysOf(t, admins, a.id)));
}
/** Two answers' warnings as one. */
export const warnings = (...w: { warning?: string }[]): { warning?: string } => { const all = w.flatMap((x) => (x.warning ? [x.warning] : [])); return all.length ? { warning: all.join(" ") } : {}; };
