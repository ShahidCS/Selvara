/* Server-only. The workspace modules' routes (production programme), registered into core.ts's table. Each group adds its module here. */
import { assuranceRoutes } from "./assurance";
import type { Deps } from "../types";
import type { Actor, WsTx } from "./store";
import { invalid, modAllowed, ok, membersOf, refuse, txt, wsRoute, type WsHelpers } from "./common";
import { evidenceRoutes } from "./evidence";
import { accessRoutes } from "./access";
import { delegationRoutes } from "./delegation";
import { flowRoutes } from "./flow";
import { peopleRoutes } from "./people";
import { policyRoutes } from "./policies";
import { riskRoutes } from "./risk";
import { issueRoutes } from "./issues";
import { reportRoutes } from "./reports";
import { insightRoutes } from "./insight";
import { fourEyesRoutes } from "./foureyes";
import { vendorRoutes } from "./vendors";
import { questionnaireRoutes } from "./questionnaires";
import { trustRoutes } from "./trust";
import { commitmentRoutes } from "./commitments";
import { auditRoutes } from "./audits";
import { aiRoutes } from "./ai";
import { assistantRoutes } from "./assistant";
import { apiRoutes } from "./apikeys";
import { integrationRoutes } from "./integrations";
import { billingWsRoutes } from "./billingws";
import { uploadSettingsRoutes } from "./uploads";
import { fileRoutes } from "../files/routes";
import { activityRoutes } from "./activity";
import { timeZoneRoutes } from "./timezone";

/** Export kinds the audit log accepts, and the module each belongs to. */
const EXPORTS: Record<string, string> = {
  "controls.soa.exported": "controls", "controls.matrix.exported": "controls", "control.workpaper.exported": "controls", "framework.gap.exported": "frameworks", "risk.register.exported": "risk", "ropa.exported": "auditlog",
  // "Export selected" in a table (GAP-032, 038, 041, 066): the browser sends how many rows it exports; the server checks the number against
  // the records this person may see and writes the entry before the file is built
  "risk.selection.exported": "risk", "people.workforce.exported": "people", "access.inventory.exported": "access", "team.members.exported": "team", "team.invitations.exported": "team",
};
const TABLE_EXPORTS = new Set(["risk.selection.exported", "people.workforce.exported", "access.inventory.exported", "team.members.exported", "team.invitations.exported"]);
/** How many rows of a table export the person may see, from the server's own records (scoped as the list they were shown), and their noun. */
async function visibleRows(d: Deps, t: WsTx, action: string, a: Actor): Promise<[number, string]> {
  if (action === "risk.selection.exported") return [(await t.list("risk")).length, "risks"];
  if (action === "people.workforce.exported") return [(await d.dir.members(a.tenantId, a.id, "Active")).length + (await t.list("contractor")).length, "people"];
  if (action === "access.inventory.exported") {
    const all = (await t.list<{ userId?: string }>("grant")).map((x) => x.data);
    return [["admin", "owner"].includes(a.role) ? all.length : all.filter((g) => g.userId === a.id).length, "access grants"];
  }
  if (a.role !== "admin") refuse("Not permitted."); // the member and invitation lists are company admins' only (GET team/members, team/invitations)
  if (action === "team.members.exported") return [(await d.dir.members(a.tenantId, a.id)).filter((m) => m.status !== "Removed").length, "members"];
  return [(await d.dir.invitations(a.tenantId, a.id)).length, "invitations"];
}
export function workspaceRoutes(h: WsHelpers) {
  /** The company's active members (id, name, role) for owner and assignee pickers; any member may see them, except vendors, viewers and
   *  external auditors (who see only what is shared with their engagements). */
  const members = wsRoute(h, null, async (d, _r, c) => (["vendor", "viewer", "auditor"].includes(c.actor.role) ? ok([]) : ok(await membersOf(d, c.actor))));
  /** An export the browser built from data the person may already see, recorded in the company's audit log (only known export kinds). */
  const exported = wsRoute(h, null, async (d, r, c) => {
    const action = txt(r.body.action, 60); const mod = EXPORTS[action]; if (!mod) invalid("Unknown export.");
    if (!modAllowed(c.actor.role, mod)) refuse("Not permitted.");
    await d.ws.tx(c.actor, d.now(), async (t) => {
      // the entry's details come from the server's own records, not from the browser
      let target: string;
      if (action === "controls.soa.exported" || action === "controls.matrix.exported") target = `${(await t.list("control")).length} controls`;
      else if (action === "control.workpaper.exported") { const id = txt(r.body.target, 40); if (!(await t.get("control", id))) invalid("Control not found."); target = id; }
      else if (action === "risk.register.exported") target = `${(await t.list("risk")).length} risks`;
      else if (TABLE_EXPORTS.has(action)) {
        const n = Number(r.body.count); const [total, noun] = await visibleRows(d, t, action, c.actor);
        if (!Number.isSafeInteger(n) || n < 1 || n > total) invalid("The number of exported rows does not match your records. Reload and try again.");
        target = `${n} of ${total} ${noun}, selected rows (CSV)`;
      }
      else if (action === "ropa.exported") { if (c.actor.role !== "admin") refuse("Not permitted."); target = `RoPA register, ${txt(r.body.target, 4) === "csv" ? "CSV" : "JSON"}`; }
      else { const m = /^(.{1,160}), (\d{1,5}) gaps$/.exec(txt(r.body.target, 200)); if (!m) invalid("Unknown export."); target = `${m![1]}, ${m![2]} gaps`; }
      await t.audit(action, target);
    });
    return ok();
  });
  return { "GET ws/members": members, "POST ws/exports": exported, ...assuranceRoutes(h), ...evidenceRoutes(h), ...policyRoutes(h), ...delegationRoutes(h), ...peopleRoutes(h), ...accessRoutes(h), ...flowRoutes(h),
    ...riskRoutes(h), ...issueRoutes(h), ...reportRoutes(h), ...insightRoutes(h),
    ...fourEyesRoutes(h), ...vendorRoutes(h), ...questionnaireRoutes(h), ...trustRoutes(h), ...commitmentRoutes(h), ...auditRoutes(h),
    ...aiRoutes(h), ...assistantRoutes(h), ...apiRoutes(h), ...integrationRoutes(h), ...billingWsRoutes(h), ...uploadSettingsRoutes(h), ...fileRoutes(h), ...activityRoutes(h), ...timeZoneRoutes(h) };
}
