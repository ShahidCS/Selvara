/* Server-only. SSO phase S3: enforcing single sign-on, and the break-glass admins (docs/architecture/SSO_SCIM_PLAN.md section 4.5, decision D6;
   SOD_MATRIX section 38; CONTROLS AUTH-25). Draft for security review.
   - `sso.enforce` (governance): off, the verified domains, or everyone. Every change needs a second admin. Turning it on needs the plan, an
     active connection that a company admin has signed in through, and at least one break-glass admin; this is checked when it is asked for
     and again when it is approved.
   - "Everyone" also needs every active member to be in a verified domain (owner decision 2026-12-29); while it is set, nobody outside them is
     invited, added or let back in (`outsideRefusal`), and a verified domain is not removed while active members are in no other.
   - The connection is turned on, while single sign-on is set as required, only on the same terms (`requiredBlock`).
   - While it is in force, a password sign-in (or a company switch from a session that did not come through the company's connection) is
     refused for the people it covers; a person in several companies is signed in to one that does not require it, if any.
   - Break-glass: up to two named company admins keep their password and second step; each use is audited, logged as a security event and
     every other admin is told.
   - It is suspended while the connection is not active or the plan does not include single sign-on: nobody is locked out by turning the
     connection off.
   - When it comes into force (a change of `sso.enforce` other than to off is applied, or the connection is turned on again while it is set),
     the open sessions in this company of the people it now covers end at once, unless they came through the company's connection or the
     person is a break-glass admin (`endUncoveredSessions`). */
import { settingOf } from "@/lib/governance";
import { domainInUse, inVerifiedDomain, outsideBlock, outsideLater, type CompanyDomain } from "@/lib/ssoDomains";
import type { Deps } from "../types";
import { billingAccountOf, ssoEntitled } from "../entitlement";
import { governanceIn } from "../ws/common";
import { logSecurityEvent } from "../errors";
import { connectionOf, type SsoConnection } from "./connection";

export const SSO_REQUIRED = "Your company signs in with single sign-on. Choose Use single sign-on.";
export const BREAK_GLASS_MAX = 2;
export type Enforce = "off" | "domain" | "all";

export async function enforceOf(d: Deps, tenantId: string): Promise<Enforce> {
  return settingOf<Enforce>(await governanceIn(d, { tenantId, id: "" }), "sso.enforce");
}
/** Whether this person must sign in to this company through its connection: null when not (enforcement off or suspended, or the person is
 *  outside the verified domains under "domain"); otherwise the connection, and whether the person is a break-glass admin (who may use their
 *  password, which is then alerted). */
export async function ssoRequirement(d: Deps, tenantId: string, p: { id: string; email: string }, ip: string): Promise<{ conn: SsoConnection; breakGlass: boolean } | null> {
  const enforce = await enforceOf(d, tenantId); if (enforce === "off") return null;
  const conn = await connectionOf(d, tenantId, ip); if (!conn || conn.status !== "Active") return null;
  if (!ssoEntitled(await billingAccountOf(d, { tenantId, id: "" }))) return null;
  if (enforce === "domain" && !inVerifiedDomain(p.email, await d.dir.domains(tenantId, ""))) return null;
  const m = await d.dir.membership(tenantId, p.id);
  const breakGlass = !!conn.breakGlass?.some((b) => b.userId === p.id) && m?.status === "Active" && m.role === "admin";
  return { conn, breakGlass };
}

/** The company's active members whose address is in none of its verified domains (of `domains`, when given). */
const outside = async (d: Deps, tenantId: string, domains?: readonly CompanyDomain[]) =>
  d.dir.membersOutside(tenantId, (domains ?? (await d.dir.domains(tenantId, ""))).filter((x) => x.status === "Verified").map((x) => x.domain));
/** Whether "Everyone" is set and the plan has single sign-on. Not whether the connection is on: turning it on again brings the rule back. */
const everyone = async (d: Deps, tenantId: string) => (await enforceOf(d, tenantId)) === "all" && ssoEntitled(await billingAccountOf(d, { tenantId, id: "" }));
/** Why this address cannot be invited, added or let back in, or null: while single sign-on is required for everyone, it must be in a verified domain. */
export async function outsideRefusal(d: Deps, tenantId: string, email: string): Promise<string | null> {
  return (await everyone(d, tenantId)) && !inVerifiedDomain(email, await d.dir.domains(tenantId, "")) ? outsideLater(email) : null;
}
/** How many active members are outside the verified domains while "Everyone" is set (0 otherwise). */
export const everyoneOutside = async (d: Deps, tenantId: string) => ((await everyone(d, tenantId)) ? (await outside(d, tenantId)).length : 0);
/** Why the company cannot do without this domain while "Everyone" is set, or null: active members are in no other verified domain. */
export async function domainNeeded(d: Deps, tenantId: string, domainId: string): Promise<string | null> {
  if (!(await everyone(d, tenantId))) return null;
  const all = await d.dir.domains(tenantId, ""); const x = all.find((y) => y.id === domainId); if (x?.status !== "Verified") return null;
  return domainInUse(x.domain, (await outside(d, tenantId, all.filter((y) => y !== x))).filter((p) => inVerifiedDomain(p.email, [x])));
}
/** Why the connection cannot be turned on while single sign-on is set as required, or null: a break-glass admin is needed for either setting,
 *  and every active member inside the verified domains for "Everyone". */
export async function requiredBlock(d: Deps, tenantId: string, conn: SsoConnection | null): Promise<string | null> {
  if ((await enforceOf(d, tenantId)) === "off") return null;
  if (!(await breakGlassNow(d, tenantId, conn)).length) return NAME_BREAK_GLASS;
  return (await everyone(d, tenantId)) ? outsideBlock(await outside(d, tenantId)) : null;
}
const NAME_BREAK_GLASS = "Name at least one break-glass admin first (Team & Rules › Single sign-on), so an outage of the identity provider cannot lock the company out.";
/** The people on the break-glass list who are active company admins now. */
async function breakGlassNow(d: Deps, tenantId: string, conn: SsoConnection | null) {
  const admins = await d.dir.admins(tenantId, ""); return (conn?.breakGlass ?? []).filter((b) => admins.includes(b.userId));
}

/** Why single sign-on cannot be required now (null: it can). Checked when asked for and again when a second admin approves. `named` false:
 *  Selvara platform staff decide, who learn how many people are outside the verified domains, not who. */
export async function enforceBlock(d: Deps, tenantId: string, ip: string, to: unknown, named = true): Promise<string | null> {
  if (!ssoEntitled(await billingAccountOf(d, { tenantId, id: "" }))) return "Single sign-on is not in your plan.";
  const conn = await connectionOf(d, tenantId, ip);
  if (!conn || conn.status !== "Active") return "Turn single sign-on on first (Team & Rules › Single sign-on).";
  if (!conn.adminSignIn) return "A company admin must sign in through single sign-on once before it can be required.";
  if (!(await breakGlassNow(d, tenantId, conn)).length) return NAME_BREAK_GLASS;
  return to === "all" ? outsideBlock(await outside(d, tenantId), named) : null;
}

/** A break-glass admin signed in (or switched in) with their password while single sign-on is required. */
export async function breakGlassUsed(d: Deps, tenantId: string, p: { id: string; person: string }, ip: string, how: string, audit: (action: string, target: string) => Promise<void>, notify: (userId: string, text: string) => Promise<void>) {
  await audit("sso.breakglass.used", `${p.person} ${how} with their password while single sign-on is required (break-glass)`);
  logSecurityEvent({ event: "auth.sso.break-glass", ip, userId: p.id }, d.now());
  for (const m of await d.dir.members(tenantId, "", "Active")) if (m.role === "admin" && m.userId !== p.id) await notify(m.userId, `${p.person} ${how} with their password, as a break-glass admin, while single sign-on is required. If this was not expected, check with them and review the audit log.`);
}

/** Ends, in this company, the open sessions of the people single sign-on now covers that did not come through its connection (break-glass
 *  admins keep theirs). Called once a change to `sso.enforce` is applied, and when the connection is turned on again. Audited in the
 *  company's log with the number ended; returns it. A person's newest 50 sessions are read (sessionsOf), which covers every open one in
 *  practice: a session lasts at most its absolute limit. */
export async function endUncoveredSessions(d: Deps, tenantId: string, ip: string): Promise<number> {
  const now = d.now(); let n = 0;
  if ((await enforceOf(d, tenantId)) === "off") return 0;
  for (const m of await d.dir.members(tenantId, "", "Active")) {
    const p = await d.store.profileById(m.userId); if (!p) continue;
    const req = await ssoRequirement(d, tenantId, { id: p.id, email: p.email }, ip); if (!req || req.breakGlass) continue;
    for (const s of await d.store.sessionsOf(p.id)) {
      if (s.revokedAt || s.expiresAt <= now || s.tenantId !== tenantId || s.ssoConnection === req.conn.id) continue;
      await d.store.updateSession(s.idHash, { revokedAt: now, revokedWhy: "Single sign-on is now required" }); n += 1;
    }
  }
  if (n) await d.store.audit({ at: now, actor: "System", action: "sso.sessions.ended", target: `${n} session(s) not through single sign-on ended: single sign-on is now required`, cat: "Access", space: "ws", ip, tenantId });
  return n;
}
