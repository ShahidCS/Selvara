/* Server-only. Offboarding and incidents (docs/security/SOD_MATRIX.md section 41): the open incidents the leaver leads get a new lead, and their name is
   taken off every incident they were named on, so a restricted one does not open again if they come back. Called by offboardWork.ts, inside the
   offboarding's unit of work, for all of them at once: what is left for a later run is shown to people who may not know of a restricted incident.
   The new lead is whoever receives the leaver's work, unless they decided whether it is a breach, or the incident is restricted and they do not see
   it: then nobody leads it, and its managers find that in My Work (lib/incidentWork.ts). Who led it once stays in `ledIds` (withLead), so a
   former lead still decides nothing about it. */
import { deciderIdsOf } from "@/lib/incidentDecision";
import { BREACH_KIND } from "@/lib/incidentKinds";
import { INCIDENT_DECISION_KIND, INCIDENT_FINAL, INCIDENT_KIND, LEAD_ROLES, asIncident, incPathFor, incidentScope, isFinal, roleBase, seesIncident, withLead, type Incident, type IncidentDecision } from "@/lib/incidents";
import { SAY, TELL, type Told } from "@/lib/incidentTexts";
import type { Where } from "./fields";
import { pendingOf } from "./foureyes";
import { tellTimeline } from "./incidentStore";
import type { Rec, WsTx } from "./store";

type Who = { id: string; name: string };
const LED = (id: string): Where => ({ leadId: id, status: { notIn: [...INCIDENT_FINAL] } });
/** How many open incidents a person leads, as far as the person asking sees them. */
export async function ledBy(t: WsTx, id: string): Promise<number> {
  const mine = incidentScope(t.actor); return mine ? t.count(INCIDENT_KIND, { $and: [mine as Where, LED(id)] }) : 0;
}
/** Returns how many incidents have a new lead, and how many have none now: only those that are not restricted, because the answer is kept in
 *  the audit log and told to people who may not see the others. */
export async function leaveIncidents(t: WsTx, p: Who, to: Who): Promise<{ moved: number; open: number }> {
  const found = new Map<string, Rec<Record<string, unknown>>>(); let moved = 0, open = 0;
  const into = (batch: readonly Rec<Record<string, unknown>>[]) => { for (const x of batch) found.set(x.id, x); };
  await t.scan<Record<string, unknown>>(INCIDENT_KIND, LED(p.id), async (b) => into(b)); await t.scan<Record<string, unknown>>(INCIDENT_KIND, { accessIds: { contains: [p.id] } }, async (b) => into(b));
  if (!found.size) return { moved, open };
  const role = to.id && to.id !== p.id ? (await t.activeRoles([to.id])).get(to.id) ?? "" : ""; const waiting = await pendingOf(t, [BREACH_KIND]);
  for (const rec of found.values()) {
    const was = asIncident(rec.data); let x: Incident = { ...was, accessIds: was.accessIds.filter((v) => v !== p.id) }; const said: Told[] = [];
    if (was.accessIds.length !== x.accessIds.length) said.push(TELL.unnamed(x.id, p.name));
    const leads = was.leadId === p.id && !isFinal(was.status); let next = false;
    if (leads) {
      const decided = deciderIdsOf((await t.find<IncidentDecision>(INCIDENT_DECISION_KIND, { incidentId: x.id })).map((d) => d.data), waiting.find((a) => a.subject === x.id)?.requestedBy);
      next = (LEAD_ROLES as readonly string[]).includes(roleBase(role)) && !decided.includes(to.id) && seesIncident({ id: to.id, role }, x);
      x = withLead(x, next ? to : null); said.push(next ? TELL.lead(x.id, to.name) : TELL.leadLeft(x.id, p.name)); if (!x.restricted) { if (next) moved++; else open++; }
    }
    await t.update(INCIDENT_KIND, rec.id, x, rec.version);
    await tellTimeline(t, x.id, said.map((s) => ({ t: s })), t.actor, !t.actor.id);
    if (next && to.id !== t.actor.id) await t.notify(to.id, SAY.lead(x), incPathFor(role, x.id));
  }
  return { moved, open };
}
