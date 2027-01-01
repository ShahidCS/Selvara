/* Incidents in the browser (docs/security/SOD_MATRIX.md section 41; draft for compliance review). Every function asks the server in production
   (server/ws/incidents.ts decides, records and tells people; the workspace then reloads) and runs the same shared rules over this tab's data in the
   demonstration (services/incidentsDemo.ts). The contract, with every route, body and answer, is lib/incidentApi.ts. Nothing here is the control.

   For the screens:
   - the list: production reads it a page at a time (DataTable `source="incidents"`); the demonstration passes `incidentRows()` as its rows;
   - the module's own data (rules, who decides, tiles, register): `incidentsModule()`, read while rendering with useData();
   - one record: `openIncident(id)`, asked again whenever useData() changes; null means "not found", which is also the answer for a record the person
     does not see;
   - a change: `changeIncident(id, op, body)` and `changeRule(id, op, body)`; a request's decision: `decideIncidentRequest`. */
import { DATA } from "@/lib/data";
import { API_ON } from "@/lib/rbac";
import { detailPath, INCIDENTS_DATA_PATH, linkedPath, opPath, REPORT_PATH, ruleOpPath, RULES_PATH,
  type Done, type IncidentAnswer, type IncidentOp, type IncidentsData, type LinkedAnswer, type LinkedIncident, type OpAnswer, type OpBodies, type ReportAnswer, type ReportBody, type RuleOp, type RuleOpBodies } from "@/lib/incidentApi";
import type { BreachSetting } from "@/lib/incidentDecision";
import type { RuleContent } from "@/lib/incidentRules";
import type { IncidentRow } from "@/lib/incidentSteps";
import type { LinkKind } from "@/lib/incidents";
import * as demo from "./incidentsDemo";
import { ApiError, apiFetch, viaApi } from "./http";
import { g4Meta, wsPost } from "./ws";

/** Production: the version of the record on screen, which the next change sends with it (services/ws.ts recordVersionFor). */
function hold(id: string, version: number) {
  const x = DATA.incidents.find((r) => r.id === id); if (x) x._v = version; else DATA.incidents.push({ id, _v: version });
}

/* ---------- reading ---------- */
/** The demonstration's rows of the list: every incident this person sees, newest first. Production: empty, because the table asks the server itself. */
export const incidentRows = (): IncidentRow[] => (API_ON ? [] : demo.rows());
/** The module's data; null while it loads, and for a role that does not open the module. */
export const incidentsModule = (): IncidentsData | null => (API_ON ? g4Meta.get().incidents : demo.moduleData());
/** More of the breach decisions register: `after` is the `decisionsNext` of the answer before. */
export const moreDecisions = (after: string): Promise<IncidentsData | null> => viaApi(() => demo.moduleData(after), () => apiFetch<IncidentsData>(`${INCIDENTS_DATA_PATH}?decisionsAfter=${encodeURIComponent(after)}`));
/** One incident as this person reads it: the record, the receipt of their own report, or null (not found). `eventsBefore`: the `eventsNext` of the answer before. */
export const openIncident = (id: string, eventsBefore?: number | null): Promise<IncidentAnswer | null> => viaApi<IncidentAnswer | null>(() => demo.open(id, eventsBefore), async () => {
  try { const x = await apiFetch<IncidentAnswer>(detailPath(id, eventsBefore)); if (x.kind === "record") hold(x.id, x._v); return x; }
  catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
});
/** The incidents linked to a record of another module, only those the person sees. */
export const incidentsOf = (kind: LinkKind, id: string): Promise<LinkedIncident[]> => viaApi(() => demo.linked(kind, id), async () => (await apiFetch<LinkedAnswer>(linkedPath(kind, id))).incidents);

/* ---------- changing ---------- */
/** Reports an incident (My Work, and "New incident" in the module), or a follow-up of one that ended (`followUpOf`). */
export const reportIncident = (body: ReportBody): Promise<ReportAnswer> => viaApi(() => demo.report(body), () => wsPost<ReportAnswer>(REPORT_PATH, body));
/** One operation on an incident (lib/incidentApi.ts OpBodies). `decide` asks the person to confirm it is them first. */
export const changeIncident = <K extends IncidentOp>(id: string, op: K, body: OpBodies[K]): Promise<OpAnswer<K>> => viaApi<OpAnswer<K>>(() => demo.change(id, op, body), async () => { const r = await wsPost<OpAnswer<K>>(opPath(id, op), body); hold(id, r.version); return r; });
/** Approves, rejects or withdraws a request of this module (RequestView.id): closing, confirming a breach decision, a notification rule. */
export const decideIncidentRequest = (requestId: string, decision: "approve" | "reject" | "withdraw", reason = ""): Promise<unknown> => viaApi<unknown>(() => demo.decide(requestId, decision, reason), () => wsPost(`/ws/four-eyes/${encodeURIComponent(requestId)}/${decision}`, { reason }));
/** A new notification rule, as a draft. From a template: send the template's content. */
export const addRule = (content: RuleContent): Promise<Done> => viaApi(() => demo.addRule(content), () => wsPost<Done>(RULES_PATH, content));
/** Changes, submits, retires or discards a notification rule. */
export const changeRule = <K extends RuleOp>(id: string, op: K, body: RuleOpBodies[K]): Promise<Done> => viaApi(() => demo.changeRule(id, op, body), () => wsPost<Done>(ruleOpPath(id, op), body));

/* ---------- the demonstration only ---------- */
/** Who decides a breach. Production changes it in Team & Rules › Governance; the demonstration has no such tab, so the Notification rules view offers it
 *  (null in production). `block`: why this person cannot change it. A change that asks for less waits for a second Company Admin (`pending`). */
export const demoBreachSetting = (): demo.DemoSetting | null => (API_ON ? null : demo.setting());
export const setDemoBreachSetting = async (to: BreachSetting, reason = ""): Promise<{ applied: boolean }> => demo.setSetting(to, reason);
/** Gives the deadline and triage reminders that are due (production: the server does it by itself). Call it in an effect of the list and of My Work. */
export const sweepDemoIncidents = (): void => { if (!API_ON) demo.sweep(); };
