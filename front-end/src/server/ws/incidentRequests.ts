/* Server-only. Who is shown a request about an incident or a notification rule, for the lists that hold requests of every module: My Work
   (insight.ts) and the reminders of the approvals job (namedApprover.ts remindersFor). The engine's own check knows roles and duties; only the
   record says who sees a restricted incident and who led it (lib/incidentWork.ts requestHidden, the rule of the decision). */
import type { Tier } from "@/lib/governance";
import type { DutyMember } from "@/lib/incidentDecision";
import { INCIDENT_APPROVALS, RULE_KIND } from "@/lib/incidentKinds";
import { START_RULE, type IncidentRule } from "@/lib/incidentRules";
import { INCIDENT_KIND, INCIDENT_RULE_KIND, asIncident } from "@/lib/incidents";
import { requestHidden } from "@/lib/incidentWork";
import type { ApprovalRow } from "../directory";
import type { WsTx } from "./store";

type Asked = Pick<ApprovalRow, "id" | "kind" | "subject" | "requestedBy">;
/** Answers, for requests read together, why a person is not shown one (null: they are). A request of another module is not this rule's. */
export async function requestReader(t: WsTx, rows: readonly Asked[], tier: Tier): Promise<(m: Pick<DutyMember, "id" | "role" | "duties">, a: Asked) => string | null> {
  const ours = rows.filter((a) => INCIDENT_APPROVALS.includes(a.kind)); const ids = (rule: boolean) => [...new Set(ours.filter((a) => (a.kind === RULE_KIND) === rule).map((a) => a.subject ?? "").filter(Boolean))];
  const xs = new Map(ids(false).length ? (await t.getMany<Record<string, unknown>>(INCIDENT_KIND, ids(false))).map((x) => [x.id, asIncident(x.data)]) : []);
  const rules = new Map(ids(true).length ? [[START_RULE.id, START_RULE] as const, ...(await t.getMany<IncidentRule>(INCIDENT_RULE_KIND, ids(true))).map((x) => [x.id, x.data] as const)] : []);
  return (m, a) => (INCIDENT_APPROVALS.includes(a.kind) ? requestHidden(m, a, { x: xs.get(a.subject ?? "") ?? null, rule: rules.get(a.subject ?? "") ?? null }, tier) : null);
}
/** The ids of the requests this person is not shown. */
export async function hiddenRequests(t: WsTx, m: Pick<DutyMember, "id" | "role" | "duties">, tier: Tier, rows: readonly Asked[]): Promise<Set<string>> {
  const why = await requestReader(t, rows, tier); return new Set(rows.filter((a) => why(m, a) !== null).map((a) => a.id));
}
