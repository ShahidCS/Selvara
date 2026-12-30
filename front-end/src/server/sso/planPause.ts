/* Server-only. The requirement to sign in through single sign-on and the company's plan (owner decision 2026-12-29; lib/ssoRequirement.ts;
   SOD_MATRIX section 38; CONTROLS AUTH-25). A lapse of the plan is recorded on the connection and pauses the requirement. When the plan is
   back, the requirement applies again only once a break-glass admin is named and, for "Everyone", every active member is in a verified domain;
   until then it stays paused and the admins are told once, with the people it would lock out. The connection keeps that the open sessions are
   still to be ended (`ending`) until that is done, so that the next run finishes what was interrupted.
   `settleRequirement` runs once a change that may matter has committed: the plan (admin8.ts), a membership that ended, the break-glass list, a
   domain verified, the connection turned on, the setting; and every day (scheduler.ts job 29). Signing in never runs it, and never reads the
   members: requirementOf (enforce.ts) reads what it left on the connection. */
import type { Deps } from "../types";
import { heldEntry, heldNotice, pausedEntry, pausedNotice, returnedEntry, returnedNotice, type PlanPause } from "@/lib/ssoRequirement";
import { logFailure } from "../errors";
import { billingAccountOf, ssoEntitled } from "../entitlement";
import { WsConflict } from "../ws/store";
import { connectionOf, getConn, system, type SsoConnection } from "./connection";
import { endUncoveredSessions, enforceOf, requiredBlock, requiredNeeds } from "./enforce";

/** Records a lapse, a return or what the return waits for, each once. Read outside the unit of work (ws/connGuard.ts); when the connection was
 *  saved meanwhile, everything is read again. The change that called it has committed, so a failure is logged and the next run settles it. */
export async function settleRequirement(d: Deps, tenantId: string, ip: string, tries = 3): Promise<void> {
  try {
    const enforce = await enforceOf(d, tenantId); const conn = await connectionOf(d, tenantId, ip); if (!conn || (enforce === "off" && !conn.pause && !conn.ending)) return;
    const entitled = ssoEntitled(await billingAccountOf(d, { tenantId, id: "" })); const on = conn.status === "Active"; const was = conn.pause;
    const save = (pause: PlanPause | undefined, action: string, target: string, text: string, admins: readonly string[], ending = false) => d.ws.tx(system(tenantId, ip), d.now(), async (t) => {
      const rec = await getConn(t); if (!rec || JSON.stringify(rec.data) !== JSON.stringify(conn)) throw new WsConflict("The connection changed meanwhile.");
      const { pause: _was, ending: _due, ...rest } = rec.data; void _was; void _due; await t.update("sso-connection", rec.id, { ...rest, ...(pause ? { pause } : {}), ...(ending ? { ending } : {}) } satisfies SsoConnection, rec.version);
      if (action) await t.audit(`sso.requirement.${action}`, target, "Access"); for (const id of admins) await t.notify(id, text, "/ws/team");
    });
    if (enforce === "off") return await save(undefined, "", "", "", []); // no longer required: nothing to come back
    if (entitled && !was && conn.ending) { if (on) await endUncoveredSessions(d, tenantId, ip); return await save(undefined, "", "", "", []); } // turning the connection on ends them too
    if (entitled ? !was : was && !was.held) return; // recorded already
    const admins = await d.dir.admins(tenantId, "");
    if (!entitled) return await save({ at: d.now() }, "paused", pausedEntry(enforce), pausedNotice(enforce), admins);
    const needs = on ? await requiredNeeds(d, tenantId, conn) : { breakGlass: true, people: [] }; // turning the connection on makes the same check
    if (!needs.breakGlass || needs.people.length) {
      if (!was!.held) await save({ ...was!, held: d.now() }, "held", heldEntry(enforce, needs.people.length, needs.breakGlass), heldNotice((await requiredBlock(d, tenantId, conn)) ?? ""), admins);
      return;
    }
    await save(undefined, "returned", returnedEntry(enforce, on), returnedNotice(enforce, on), admins, on);
    if (on) return await settleRequirement(d, tenantId, ip, tries); // ends the open sessions, now or in the next run
  } catch (e) {
    if (e instanceof WsConflict && tries > 1) return settleRequirement(d, tenantId, ip, tries - 1);
    logFailure("single sign-on requirement", e);
  }
}
