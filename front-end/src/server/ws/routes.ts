/* Server-only. The workspace modules' routes (production programme), registered into core.ts's table. Each group adds its module here. */
import { scimAdminRoutes } from "../scim";
import { scimGroupAdminRoutes } from "../scimGroups";
import { ssoAdminRoutes } from "../sso/connection";
import { assuranceRoutes, controlCountFor, gapReportOf } from "./assurance";
import { invalid, missing, modAllowed, ok, membersOf, refuse, txt, wsRoute, type WsHelpers } from "./common";
import { exportRoutes } from "./exports";
import { exportGate } from "./exportSettings";
import { evidenceRoutes } from "./evidence";
import { evidenceRequestRoutes } from "./evidenceRequests";
import { accessRoutes } from "./access";
import { delegationRoutes } from "./delegation";
import { flowRoutes } from "./flow";
import { peopleRoutes } from "./people";
import { policyRoutes } from "./policies";
import { policyReadingRoutes } from "./policyReadingRoutes";
import { riskRoutes } from "./risk";
import { issueRoutes } from "./issues";
import { reportRoutes } from "./reports";
import { insightRoutes } from "./insight";
import { ownedRoutes } from "./owned";
import { fourEyesRoutes } from "./foureyes";
import { vendorRoutes } from "./vendors";
import { vendorSettingsRoutes } from "./vendorSettings";
import { vendorQuestionRoutes } from "./vendorQuestions";
import { questionnaireRoutes } from "./questionnaires";
import { trustRoutes } from "./trust";
import { commitmentRoutes } from "./commitments";
import { auditRoutes, scopeGuard } from "./audits";
import { aiRoutes } from "./ai";
import { assistantRoutes } from "./assistant";
import { apiRoutes } from "./apikeys";
import { integrationRoutes } from "./integrations";
import { billingWsRoutes } from "./billingws";
import { uploadSettingsRoutes } from "./uploads";
import { fileRoutes } from "../files/routes";
import { activityRoutes } from "./activity";
import { timeZoneRoutes } from "./timezone";
import { policyWindowRoutes } from "./policyWindow";
import { queryRoutes } from "./query";
import { ropaRoutes } from "./ropa";
import { suspensionRoutes } from "./suspension";

/** Documents the browser builds from data the person already sees (the Control list, the cross-framework matrix, a control's
 *  workpaper, a framework's gap report), recorded in the audit log before the file is made, and the module each belongs to. WS3: a table's
 *  rows are exported by the server (exports.ts, POST ws/exports/<dataset>); the "Export selected" kinds (GAP-032, 038, 041, 066), the risk
 *  register's browser-built file and the browser-built RoPA file are gone. Each document passes the company's export permission for its
 *  module, Controls or Frameworks (decision D8). */
const EXPORTS: Record<string, string> = {
  "controls.soa.exported": "controls", "controls.matrix.exported": "controls", "control.workpaper.exported": "controls", "framework.gap.exported": "frameworks",
};
export function workspaceRoutes(h: WsHelpers) {
  /** The company's active members (id, name, role) for owner and assignee pickers; any member may see them, except vendors, viewers and
   *  external auditors (who see only what is shared with their engagements). */
  /** The company's active members; the signed-in person's own entry carries `self`, so a screen can leave them out where the server refuses
   *  acting on oneself (GAP-042, GAP-058) without matching on a name. */
  const members = wsRoute(h, null, async (d, _r, c) => (["vendor", "viewer", "auditor"].includes(c.actor.role) ? ok([])
    : ok((await membersOf(d, c.actor)).map((m) => (m.id === c.actor.id ? { ...m, self: true } : m)))));
  /** An export the browser built from data the person may already see, recorded in the company's audit log (only known export kinds). */
  const exported = wsRoute(h, null, async (d, r, c) => {
    const action = txt(r.body.action, 60); const mod = EXPORTS[action]; if (!mod) invalid("Unknown export.");
    if (!modAllowed(c.actor.role, mod)) refuse("Not permitted.");
    { const gate = await exportGate(d, r, c, mod, null); if (gate) return gate; } // the company's export permission for the document's module (Controls, Frameworks)
    await d.ws.tx(c.actor, d.now(), async (t) => {
      // the entry's details come from the server's own records, read within the person's scope (GAP-008: an External Auditor's documents
      // count the shared controls only, and a control outside their scope answers as a missing one), never from the browser
      let target: string;
      if (action === "controls.soa.exported" || action === "controls.matrix.exported") target = `${await controlCountFor(t)} controls`;
      else if (action === "control.workpaper.exported") {
        const id = txt(r.body.target, 40); await scopeGuard(t, "controls", id, "Control"); if (!(await t.get("control", id))) missing("Control"); target = id;
      } else { // GAP-004: the framework by id; its name and gap count are the server's
        const g = await gapReportOf(t, txt(r.body.fw, 60)); if (!g) missing("Framework"); target = `${g!.name}, ${g!.gaps} gaps`;
      }
      await t.audit(action, target);
    });
    return ok();
  });
  return { "GET ws/members": members, "POST ws/exports": exported, ...exportRoutes(h), ...assuranceRoutes(h), ...evidenceRoutes(h), ...evidenceRequestRoutes(h), ...policyRoutes(h), ...policyReadingRoutes(h), ...delegationRoutes(h), ...peopleRoutes(h), ...suspensionRoutes(h), ...accessRoutes(h), ...flowRoutes(h),
    ...riskRoutes(h), ...issueRoutes(h), ...reportRoutes(h), ...insightRoutes(h), ...ownedRoutes(h),
    ...fourEyesRoutes(h), ...vendorRoutes(h), ...vendorSettingsRoutes(h), ...vendorQuestionRoutes(h), ...questionnaireRoutes(h), ...trustRoutes(h), ...commitmentRoutes(h), ...auditRoutes(h),
    ...aiRoutes(h), ...assistantRoutes(h), ...apiRoutes(h), ...integrationRoutes(h), ...billingWsRoutes(h), ...uploadSettingsRoutes(h), ...fileRoutes(h), ...activityRoutes(h), ...timeZoneRoutes(h), ...policyWindowRoutes(h), ...queryRoutes(h), ...ropaRoutes(h), ...scimAdminRoutes(h), ...scimGroupAdminRoutes(h), ...ssoAdminRoutes(h) };
}
