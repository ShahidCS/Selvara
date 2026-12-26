/* Server-only. BP-028: suspending a member's access and giving it back (lib/suspension.ts has the rules, docs/security/SOD_MATRIX.md the
   contract). While a membership is Suspended every way in is refused by the checks that already ask for an Active one: a running session at
   its next request and any new sign-in (core.ts accessOf, companiesOf), sign-in links, single sign-on, the API keys the person created
   (apikeys.ts keyActor) and the agents they own (assistant.ts). An invitation, the identity provider or a request to join never ends it
   (directory.ts). Delegations to and from the person end with it. No work moves. A person in several companies loses only this one. */
import { grantNeedsSecondAdmin, NEED_SECOND_ADMIN } from "@/lib/rules";
import { roleBlock } from "@/lib/rulesWs";
import { RESUME_TTL_H, resumeBlock, suspendBlock } from "@/lib/suspension";
import type { AuditRow, Deps } from "../types";
import { logFailure } from "../errors";
import { seatRefusal } from "../seats";
import { connectionOf } from "../sso/connection";
import { enforceOf } from "../sso/enforce";
import { billingAccountOf, ssoEntitled } from "../entitlement";
import { invalid, missing, ok, refuse, str, txt, wsRoute, type WsHelpers } from "./common";
import { syncAfterResume } from "../scimGroups";
import { endDelegations, endSessions, personOf, privileged } from "./people";
import { WsConflict, type Actor } from "./store";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const entry = (a: Actor, at: number, action: string, target: string): AuditRow => ({ at, actor: a.name, actorId: a.id, tenantId: a.tenantId, action, target, cat: "Access", space: "ws", ip: a.ip });
/** A rule's refusal: 403 when it is about who may do it, 400 when it is about the request. */
const stop = (why: string | null) => { if (!why) return; if (why.startsWith("Segregation")) refuse(why); invalid(why); };

const NO_BREAK_GLASS = "No active break-glass admin is left while single sign-on is required, so an outage of the identity provider would lock the company out. Name another one in Team & Rules › Single sign-on.";
/** Suspending is never held up by it, but when it takes the last active break-glass admin while single sign-on is required, the other company
 *  admins are told at once and the warning goes back to the admin who did it. Null: nothing to say. */
async function breakGlassGone(d: Deps, me: Actor, m: { id: string; name: string }): Promise<string | null> {
  if ((await enforceOf(d, me.tenantId)) === "off" || !ssoEntitled(await billingAccountOf(d, { tenantId: me.tenantId, id: me.id }))) return null;
  const conn = await connectionOf(d, me.tenantId, me.ip); if (conn?.status !== "Active" || !conn.breakGlass?.some((b) => b.userId === m.id)) return null;
  const admins = await d.dir.admins(me.tenantId, me.id); if (conn.breakGlass.some((b) => admins.includes(b.userId))) return null;
  await d.ws.tx(me, d.now(), async (t) => { for (const id of admins) if (id !== me.id) await t.notify(id, `${m.name} was suspended. ${NO_BREAK_GLASS}`, "/ws/team"); });
  return NO_BREAK_GLASS;
}

export function suspensionRoutes(h: WsHelpers) {
  /** The member by id, in this company: anyone else, or someone who left, is not found. */
  const target = async (d: Deps, me: Actor, raw: unknown) => {
    const id = str(raw, 100); const m = ID.test(id) ? await d.dir.membership(me.tenantId, id, me.id) : null; const p = m && m.status !== "Removed" ? await d.store.profileById(id) : null;
    return m && p ? { id, name: p.person, active: p.status === "Active", role: m.role, status: m.status } : missing("Member");
  };
  const suspend = wsRoute(h, "team", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "suspending a member", "admin"));
    const m = await target(d, me, r.path[2]); const reason = txt(r.body.reason, 300);
    const owner = (await d.dir.designations(me.tenantId, me.id)).owner === m.id; const admins = await d.dir.admins(me.tenantId, me.id);
    stop(suspendBlock({ self: m.id === me.id, status: m.status, owner, lastAdmin: admins.length === 1 && admins[0] === m.id, reason }));
    await d.ws.tx(me, d.now(), async (t) => {
      await endDelegations(t, m.id, "suspended");
      const done = await d.dir.suspendMember(me.tenantId, me.id, m.id, reason, t.now, entry(me, t.now, "member.suspended", `${m.name}; reason: ${reason}`)); // joins this unit of work
      if (done !== "ok") throw new WsConflict(suspendBlock({ self: false, status: done === "not-active" ? "changed" : "Active", owner: done === "owner", lastAdmin: done === "last-admin", reason })!);
    });
    await endSessions(d, m.id, me.tenantId, "Membership suspended");
    const warning = await breakGlassGone(d, me, m).catch((e) => { logFailure("POST ws/members/:id/suspend (break-glass)", e); return null; }); // the suspension has committed: it is never reported as failed
    return ok({ status: "Suspended", ...(warning ? { warning } : {}) });
  });
  const resume = wsRoute(h, "team", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "resuming a member", "admin"));
    const m = await target(d, me, r.path[2]); const reason = txt(r.body.reason, 300); const now = d.now();
    stop(resumeBlock({ status: m.status, pending: await d.dir.pendingApproval(me.tenantId, me.id, "team-resume", m.id, now), reason }));
    if (!m.active) invalid("This person's account is not active, so their membership cannot be resumed.");
    const full = await seatRefusal(d, me.tenantId, me.id, m.role); if (full) throw new WsConflict(full); // a suspended member holds no seat
    const rows = await d.dir.members(me.tenantId, me.id, "Suspended");
    const special = grantNeedsSecondAdmin(m.role) || (await d.ws.tx(me, now, async (t) => privileged(await personOf(d, t, m.id, rows))));
    if (!special) {
      if (!(await d.dir.resumeMember(me.tenantId, me.id, m.id, m.role, now, entry(me, now, "member.resumed", `${m.name}; reason: ${reason}`)))) throw new WsConflict("The member changed meanwhile. Reload and try again.");
      await syncAfterResume(d, me.tenantId, me.ip, m.id, me.name);
      return ok({ pending: false });
    }
    if (!(await d.dir.admins(me.tenantId, me.id)).some((x) => x !== me.id)) throw new WsConflict(NEED_SECOND_ADMIN);
    const title = `Resume ${m.name} (privileged access)`;
    const id = await d.dir.requestApproval(me.tenantId, me.id, { kind: "team-resume", title, subject: m.id, payload: { userId: m.id, name: m.name, role: m.role, reason }, needs: 1, approverRoles: ["admin"], forbid: [m.id], ttlMs: RESUME_TTL_H * 3600_000 },
      now, entry(me, now, "approval.team-resume.requested", `${title}; reason: ${reason}`));
    return { status: 202, body: { pending: true, id } };
  });
  return { "POST ws/members/:id/suspend": suspend, "POST ws/members/:id/resume": resume };
}
