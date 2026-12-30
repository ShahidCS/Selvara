/* Server-only. The break-glass list holds active company admins only (docs/security/SOD_MATRIX.md section 38; CONTROLS AUTH-25). Called once a change
   that may end somebody's admin role or membership has committed: a suspension, a role change, an offboarding, a removal by the identity
   provider. Such a change is never held up by the list (owner decision, 2026-12-29): the person comes off it, and when that leaves nobody on it
   while single sign-on is required, the other company admins are told at once. A change of the list, of the connection or of the setting is
   checked the same way once it has committed (breakGlassAfterSave): an admin may have stopped being one while it was being saved. */
import type { Deps } from "../types";
import { logFailure } from "../errors";
import { once } from "../jobStamp";
import { WsConflict } from "../ws/store";
import { connectionOf, getConn, system } from "./connection";
import { requirementOf } from "./enforce";
import { settleRequirement } from "./planPause";

const NO_BREAK_GLASS = "No active break-glass admin is left while single sign-on is required, so an outage of the identity provider would lock the company out. Name another one in Team & Rules › Single sign-on.";
/** The same while the requirement is paused for the plan (lib/ssoRequirement.ts). */
const NO_BREAK_GLASS_PAUSED = "No active break-glass admin is left. The single sign-on requirement is paused now, and it applies again only once one is named. Name one in Team & Rules › Single sign-on.";
/** Takes everybody off the list who is not an active company admin now. `actor`: who made the change (`id` empty: nobody in the company, so
 *  every admin is told); `m`: whose access changed, and `how` ("was suspended"), said only when it took them off the list; `m` null: the list,
 *  the connection or the setting changed, so a list that is empty already is warned about too. Returns the warning for the person who made
 *  the change, or null. When the connection is saved at the same moment, the admins and the list are read again. The change has committed, so
 *  a failure here is logged and never reported as the change's. A requirement that waited for this change then applies again (planPause.ts). */
export async function breakGlassLeft(d: Deps, actor: { tenantId: string; id: string; ip: string }, m: { id?: string; name: string } | null, how = ""): Promise<string | null> {
  const warning = await left(d, actor, m, how); await settleRequirement(d, actor.tenantId, actor.ip); return warning;
}
async function left(d: Deps, actor: { tenantId: string; id: string; ip: string }, m: { id?: string; name: string } | null, how: string, daily = false, tries = 3): Promise<string | null> {
  try {
    const { tenantId, ip } = actor;
    const conn = await connectionOf(d, tenantId, ip); if (!conn || (m && !conn.breakGlass?.length)) return null;
    const admins = await d.dir.admins(tenantId, ""); // read before the unit of work (ws/connGuard.ts)
    const { state } = await requirementOf(d, tenantId, ip); const warn = state === "paused" || state === "held" ? NO_BREAK_GLASS_PAUSED : NO_BREAK_GLASS;
    return await d.ws.tx(system(tenantId, ip), d.now(), async (t) => {
      const rec = await getConn(t); const list = rec?.data.breakGlass ?? []; const keep = list.filter((b) => admins.includes(b.userId));
      if (!rec || (m && keep.length === list.length)) return null;
      const names = (x: typeof list) => x.map((b) => b.name).join(" and ") || "nobody";
      const gone = list.filter((b) => !keep.includes(b));
      if (gone.length) await t.update("sso-connection", rec.id, { ...rec.data, breakGlass: keep }, rec.version);
      if (gone.length) await t.audit("sso.breakglass.changed", `${names(gone)} came off the break-glass list: no longer an active company admin; left on it: ${names(keep)}`, "Access");
      if (keep.length || state === "off" || rec.data.status !== "Active") return null;
      if (daily && !gone.length && (state !== "on" || !(await once(t, "break-glass-empty")))) return null; // paused or held: that notice says what is missing
      const named = m && gone.some((b) => (m.id ? b.userId === m.id : b.name === m.name));
      const why = named ? `${m.name} ${how}. ` : !gone.length ? "" : `${names(gone)} ${gone.length === 1 ? "is no longer an active company admin" : "are no longer active company admins"}. `;
      for (const id of admins) if (id !== actor.id) await t.notify(id, `${why}${warn}`, "/ws/team");
      return warn;
    });
  } catch (e) {
    if (e instanceof WsConflict && tries > 1) return left(d, actor, m, how, daily, tries - 1);
    logFailure("break-glass list", e); return null;
  }
}
/** The same, as a field of the answer to that change. */
export const breakGlassWarning = async (...a: Parameters<typeof breakGlassLeft>): Promise<{ warning?: string }> => { const warning = await breakGlassLeft(...a); return warning ? { warning } : {}; };
/** After the list, the connection or the setting was saved: the same check, for whoever stopped being an active admin in the meantime. */
export const breakGlassAfterSave = (d: Deps, actor: { tenantId: string; id: string; ip: string }) => breakGlassWarning(d, actor, null);
/** Every day (scheduler.ts job 29), for what no change of the list settled: whoever is no longer an active company admin comes off it, and a
 *  company with nobody on it while the requirement applies is told once. */
export const breakGlassDaily = async (d: Deps, tenantId: string, ip: string): Promise<void> => { await left(d, { tenantId, id: "", ip }, null, "", true); };
