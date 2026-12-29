/* Server-only. The link of an approved password recovery (lib/passwordRecovery.ts; owner decision of 2026-12-29; SOD_MATRIX sections 3 and 4).
   Only its hash is stored, with who it is for and the request that allowed it. One live link per person. It is ended by the withdrawal of its
   request, by a newer request, by the end of the membership (ws/people.ts endSessions) and by its use, and what allowed it is checked again
   when it is used. The four-eyes requests are ws/people.ts and ws/flow.ts (a company) and admin8.ts (Selvara staff). */
import { randomId, sha256Hex } from "./crypto";
import type { Deps } from "./types";
import { mailConfigured, sendMail } from "./mail";
import { supportResets } from "./mfaReset";
import { ssoRequirement } from "./sso/enforce";
import { RECOVERY, RECOVERY_HAS_APP, RECOVERY_TOKEN_RE, SUPPORT_RECOVERS } from "@/lib/passwordRecovery";

export interface RecoveryLink { userId: string; /** The company the request was made for. */ tenantId: string; requestId: string; /** Asked for by Selvara staff. */ platform: boolean; expires: number; /** What had ended the person's earlier links when this one was approved (recoveryEnds). */ ends: Ends }
const LINK = "recover", OF = "recoverOf", ENDED = "recoverEnded", END = "recoverEnds";
/** The marks a newer request (or the end of every membership) and the end of the membership in one company leave, each a new value. A link
 *  works while no mark is newer than its own, so one that is in use, or about to be sent, at that moment ends too. A mark outlives any link. */
type Ends = [person: string | null, company: string | null];
const inCompany = (userId: string, tenantId: string) => `${userId}/${tenantId}`;
export const recoveryEnds = async (d: Deps, userId: string, tenantId: string): Promise<Ends> => [await d.store.kvGet<string>(END, userId), await d.store.kvGet<string>(END, inCompany(userId, tenantId))];
/** Whether the link ended: its request was withdrawn, or a mark is newer than its own. */
async function hasEnded(d: Deps, x: Omit<RecoveryLink, "expires">): Promise<boolean> {
  if (await d.store.kvGet(ENDED, x.requestId)) return true;
  return (await recoveryEnds(d, x.userId, x.tenantId)).some((mark, i) => mark !== null && mark !== x.ends[i]);
}

/** Why this person cannot be restored this way now, or null. Asked when the request is made, when it is approved and when the link is used.
 *  Directory reads: call it before a unit of work (connGuard.ts). */
export async function recoveryRefusal(d: Deps, userId: string, tenantId: string, platform: boolean, ip: string): Promise<string | null> {
  const p = await d.store.profileById(userId); const m = await d.dir.membership(tenantId, userId);
  if (!p || p.status !== "Active" || m?.status !== "Active") return "This person is not an active member of the company.";
  if (await d.dir.platformRole(userId)) return "Selvara staff are not restored here.";
  if (!platform && (await supportResets(d, userId))) return SUPPORT_RECOVERS;
  if (await d.auth.mfaEnrolled(userId)) return RECOVERY_HAS_APP;
  if (!platform) { const sso = await ssoRequirement(d, tenantId, p, ip); if (sso && !sso.breakGlass) return "This person signs in with single sign-on, so they need no Selvara password."; }
  return null;
}
/** Why the link could not be sent, before anything is asked for or approved. */
export const recoveryMailBlock = (d: Deps): string | null => (mailConfigured(d) ? null : "Email is not set up for this platform yet, and the link goes only by email. Ask the platform team to set it up first.");

const live = (d: Deps, x: RecoveryLink | null): RecoveryLink | null => (x && x.expires > d.now() ? x : null);
/** The person's unused link, if it is this request's (any request's without `requestId`). */
export async function recoveryLinkOf(d: Deps, userId: string, requestId?: string): Promise<RecoveryLink | null> {
  const hash = await d.store.kvGet<string>(OF, userId); const x = hash ? live(d, await d.store.kvGet<RecoveryLink>(LINK, hash)) : null;
  return x && (requestId === undefined || x.requestId === requestId) && !(await hasEnded(d, x)) ? x : null;
}
/** Ends the person's unused link (only this request's, or this company's, when given), also when it is being used at this moment. True when
 *  there was one. */
export async function endRecoveryLink(d: Deps, userId: string, only: { requestId?: string; tenantId?: string } = {}): Promise<boolean> {
  if (only.requestId !== undefined) await d.store.kvSet(ENDED, only.requestId, 1, RECOVERY.LINK_MS);
  else await d.store.kvSet(END, only.tenantId === undefined ? userId : inCompany(userId, only.tenantId), randomId(9), 2 * RECOVERY.LINK_MS);
  const hash = await d.store.kvGet<string>(OF, userId); if (!hash) return false;
  const x = await d.store.kvGet<RecoveryLink>(LINK, hash);
  if (x && ((only.requestId !== undefined && x.requestId !== only.requestId) || (only.tenantId !== undefined && x.tenantId !== only.tenantId))) return false;
  await d.store.kvDel(LINK, hash); await d.store.kvDel(OF, userId); return !!live(d, x);
}
const keep = async (d: Deps, hash: string, x: RecoveryLink) => { const ms = Math.max(1, x.expires - d.now()); await d.store.kvSet(LINK, hash, x, ms); await d.store.kvSet(OF, x.userId, hash, ms); };
/** Sends the link of a request that has just been approved, once the decision has committed (`ends`: recoveryEnds as the decision was made).
 *  False: it did not go, and there is no link. */
export async function sendRecoveryLink(d: Deps, x: Omit<RecoveryLink, "expires">, by: string): Promise<boolean> {
  const before = await d.store.kvGet<string>(OF, x.userId); if (before) await d.store.kvDel(LINK, before);
  const p = await d.store.profileById(x.userId); if (!p || (await hasEnded(d, x))) return false; // withdrawn, or a newer request was made, since it was approved
  const token = randomId(32); await keep(d, await sha256Hex(token), { ...x, expires: d.now() + RECOVERY.LINK_MS });
  // the token travels in the address's fragment, which browsers never send to a server, so it stays out of request logs and referrers
  const r = await sendMail(d, p.email, { t: "password-recovery", by, link: `${d.site.origin}/login#recover=${token}`, minutes: RECOVERY.LINK_MIN }, { tenantId: x.tenantId, actor: "System", ip: "system" }).catch(() => ({ sent: false }));
  if (!r.sent) { await endRecoveryLink(d, x.userId, { requestId: x.requestId }); return false; }
  await d.store.insertNotice({ id: randomId(9), userId: x.userId, at: d.now(), text: `A request to restore your sign-in was approved by ${by}, and a link was sent to your email address. If you did not ask for this, tell your company admin at once.` });
  return true;
}
/** The link a token opens, while everything that allowed it still holds; the person's newest link only. */
export async function openRecoveryLink(d: Deps, token: string, ip: string): Promise<{ hash: string; link: RecoveryLink } | null> {
  if (!RECOVERY_TOKEN_RE.test(token)) return null;
  const hash = await sha256Hex(token); const link = live(d, await d.store.kvGet<RecoveryLink>(LINK, hash));
  if (!link || (await d.store.kvGet<string>(OF, link.userId)) !== hash || (await hasEnded(d, link)) || (await recoveryRefusal(d, link.userId, link.tenantId, link.platform, ip))) return null;
  return { hash, link };
}
/** Takes the link, once. False when another request took it, or it ended, in the meantime. */
export async function takeRecoveryLink(d: Deps, hash: string): Promise<boolean> {
  const x = live(d, await d.store.kvTake<RecoveryLink>(LINK, hash)); if (x) await d.store.kvDel(OF, x.userId); return !!x;
}
/** Puts back a link whose new password was refused, so the person can choose another; not when it was ended meanwhile. */
export async function restoreRecoveryLink(d: Deps, hash: string, link: RecoveryLink) { if (!(await hasEnded(d, link))) await keep(d, hash, link); }
