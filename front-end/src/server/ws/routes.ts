/* Server-only. The workspace modules' routes (production programme), registered into core.ts's table. Each group adds its module here. */
import { scimAdminRoutes } from "../scim";
import { scimGroupAdminRoutes } from "../scimGroups";
import { ssoAdminRoutes } from "../sso/connection";
import { DOCUMENT_PACKS, type DocumentAction, type PackFile, type ReportPack } from "@/lib/reportPacks";
import { controlListFile, gapFile, matrixFile, workpaperFile } from "@/lib/reportDocs";
import type { ExportFilter } from "@/lib/exportDatasets";
import { assuranceRoutes, documentControls, frameworkRequirementsOf, matrixFrameworks, testsOf, type Control } from "./assurance";
import { LIB_FRAMEWORKS } from "./catalogue";
import { packCheck, packDone } from "./packs";
import type { WsTx } from "./store";
import { invalid, missing, modAllowed, ok, membersOf, refuse, txt, wsRoute, type WsHelpers } from "./common";
import { auditorLive, exportRoutes } from "./exports";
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
import { incidentRoutes } from "./incidents";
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

export function workspaceRoutes(h: WsHelpers) {
  /** The company's active members (id, name, role) for owner and assignee pickers; any member may see them, except vendors, viewers and
   *  external auditors (who see only what is shared with their engagements). */
  /** The company's active members; the signed-in person's own entry carries `self`, so a screen can leave them out where the server refuses
   *  acting on oneself (GAP-042, GAP-058) without matching on a name. */
  const members = wsRoute(h, null, async (d, _r, c) => (["vendor", "viewer", "auditor"].includes(c.actor.role) ? ok([])
    : ok((await membersOf(d, c.actor)).map((m) => (m.id === c.actor.id ? { ...m, self: true } : m)))));
  /** The documents of Controls and Frameworks (the Control list, the cross-framework matrix, a control's workpaper, a framework's gap assessment),
   *  by the audit action that records each. The server builds the file from its own records, within the person's scope (GAP-004, GAP-008: an
   *  External Auditor's documents hold the shared controls only, and a control or framework outside their scope answers as a missing one), after
   *  the checks of an export (packs.ts; lib/reportPacks.ts DOCUMENT_PACKS). A table's rows are exported by exports.ts (POST ws/exports/<dataset>). */
  const document = wsRoute(h, null, async (d, r, c) => {
    const action = txt(r.body.action, 60); if (!Object.hasOwn(DOCUMENT_PACKS, action)) invalid("Unknown export.");
    const pack: ReportPack = DOCUMENT_PACKS[action as DocumentAction]; if (!modAllowed(c.actor.role, pack.areas[0].mod)) refuse("Not permitted.");
    const read = <T,>(w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w); const library = LIB_FRAMEWORKS.map((f) => f.id);
    if (!(await read(auditorLive))) refuse("External auditors export only within a live engagement.");
    const pass = await packCheck(d, r, c, pack); if ("refused" in pass) return pass.refused;
    // `target`: the entry's details; `filter`: what makes it the same document for an "Allow once"
    const { file, target, filter } = await read(async (t): Promise<{ file: PackFile; target: string; filter?: ExportFilter }> => {
      switch (action as DocumentAction) {
        case "controls.soa.exported": { const cs = await documentControls(t); return { file: controlListFile(cs, library), target: `${cs.length} controls` }; }
        case "controls.matrix.exported": {
          const fws = await matrixFrameworks(t, r.body.fws); const cs = await documentControls(t); return { file: matrixFile(cs, fws), target: `${cs.length} controls`, filter: { filters: { fws: fws.join(",") } } };
        }
        case "control.workpaper.exported": {
          const id = txt(r.body.target, 40); await scopeGuard(t, "controls", id, "Control"); const x = (await t.get<Control>("control", id)) ?? missing("Control");
          return { file: workpaperFile(x.data, await testsOf(t, id), library), target: id, filter: { q: id } };
        }
        case "framework.gap.exported": {
          const fw = txt(r.body.fw, 60); const rows = await frameworkRequirementsOf(t, fw); if (!rows.length) missing("Framework");
          const f = gapFile(fw, rows); return { file: f, target: `${rows[0].fwName}, ${f.rows.length} gaps`, filter: { filters: { fw } } };
        }
      }
    });
    const { rows, rest, ...body } = file;
    return packDone(d, r, c, pack, pass, { rows, body, rest, filter }, (t, about, cat) => t.audit(action, `${target}; ${about}`, cat ?? undefined));
  });
  return { "GET ws/members": members, "POST ws/exports": document, ...exportRoutes(h), ...assuranceRoutes(h), ...evidenceRoutes(h), ...evidenceRequestRoutes(h), ...policyRoutes(h), ...policyReadingRoutes(h), ...delegationRoutes(h), ...peopleRoutes(h), ...suspensionRoutes(h), ...accessRoutes(h), ...flowRoutes(h),
    ...riskRoutes(h), ...issueRoutes(h), ...reportRoutes(h), ...insightRoutes(h), ...ownedRoutes(h),
    ...fourEyesRoutes(h), ...vendorRoutes(h), ...vendorSettingsRoutes(h), ...vendorQuestionRoutes(h), ...questionnaireRoutes(h), ...trustRoutes(h), ...commitmentRoutes(h), ...incidentRoutes(h), ...auditRoutes(h),
    ...aiRoutes(h), ...assistantRoutes(h), ...apiRoutes(h), ...integrationRoutes(h), ...billingWsRoutes(h), ...uploadSettingsRoutes(h), ...fileRoutes(h), ...activityRoutes(h), ...timeZoneRoutes(h), ...policyWindowRoutes(h), ...queryRoutes(h), ...ropaRoutes(h), ...scimAdminRoutes(h), ...scimGroupAdminRoutes(h), ...ssoAdminRoutes(h) };
}
