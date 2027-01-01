/* Server-only. A record's Activity (phase 2, WS7; owner decision D7): GET ws/activity/<kind>/<id>, then .../before/<n> for older entries.
   The entries come from the company's hash-chained audit log, by the record columns of chain version 3 (migration 0024, indexed); entries
   written before 0024 have no record column and are found by their text, as the History card found them (the target starts with the
   record id and the action is one of the kind's). Deny by default:
     - an unknown kind is 404; a role that could never see the whole record (lib/activity.ts ACTIVITY_KINDS, and the module itself) is 403,
       unless the person's Internal Auditor duty in force reads a module that shows it (SOD_MATRIX section 25: read only, the records the
       module shows them; the reasons for suspensions are withheld from everyone but a Company Admin, as in the audit log);
     - a record that does not exist for this company, or that the person cannot see (an external auditor outside their engagements'
       scope, someone else's access grant, another person's delegation), is 404, the same answer either way.
   What the person receives: names only, never member ids (an id in `changes` or on behalf of becomes the member's name, or "Former
   member" when the company no longer has them), the server's time as ISO 8601 UTC. Reading Activity is not itself audited: it shows
   what the record's own page shows, from a log the person may not change (docs/security/CONTROLS.md LOG-07). */
import { activityDutyAllowed, activityKind, actionText, activityModAllowed, activityRoleAllowed, fieldLabel, type ActivityChange, type ActivityEntry } from "@/lib/activity";
import { auditorEntry } from "@/lib/evidenceVersions";
import type { Deps } from "../types";
import type { AuditChanges } from "../types";
import { LIB_FRAMEWORKS, LIB_REQS } from "./catalogue";
import { auditorScope, liveFor, withoutUnsharedEvidence, workFor, type Audit } from "./audits";
import { err, modAllowed, ok, str, wsRoute, type WsHelpers } from "./common";
import { isoDayOf } from "@/lib/rulesWs";
import { asIncident, seesIncident } from "@/lib/incidents";
import { questionnaireVisible, type Questionnaire } from "./questionnaires";
import { withoutSuspensionReason } from "@/lib/suspension";
import { sees as erSees, type EvidenceRequest } from "./evidenceRequests";
import type { Actor, RecordAuditEntry, WsTx } from "./store";

const PAGE = 50;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9 ._:@()/+-]{0,159}$/;
const isUuid = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const MANAGER = (role: string) => role === "admin" || role === "owner";

/** Records their module shows to admins and owners only: a duty that opens the module does not show them, nor their Activity. */
const MANAGERS_ONLY = new Set(["vendor-request", "access-review", "trust-resource", "trust-request"]);

/** Whether the person may see this record, from the server's own records (null when it does not exist for them). */
async function visible(t: WsTx, a: Actor, kind: string, id: string): Promise<boolean> {
  const scope = await auditorScope(t); // null for every role but the external auditor
  if (kind === "fw" || kind === "fw-req") {
    const [fw, req] = kind === "fw" ? [id, null] : [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    if (!fw || (kind === "fw-req" && (!req || id.indexOf(":") < 1))) return false;
    const custom = await t.get<{ reqs: string[][] }>("fw-custom", fw);
    if (!LIB_FRAMEWORKS.some((f) => f.id === fw) && !custom) return false;
    if (req && !(LIB_REQS[fw]?.r ?? custom?.data.reqs ?? []).some((r) => r[0] === req)) return false;
    return !scope || scope.frameworks.has(fw);
  }
  const rec = await t.get<Record<string, unknown>>(kind, id); if (!rec) return false;
  const x = rec.data;
  if (scope) { // an external auditor: only what is shared with a live engagement of theirs
    if (kind === "control") return scope.controls.has(id);
    if (kind === "evidence") return scope.evidence.has(id);
    if (kind === "policy") return scope.policies.has(id);
    if (kind === "test") return Array.isArray(x.controls) && (x.controls as string[]).some((c) => scope.controls.has(c));
    if (kind === "audit") { const au = x as unknown as Audit; return !!au.access && liveFor(au, a.id, isoDayOf(t.now), t.now); } // its lead or another assigned auditor
    if (kind === "evidence-request") return erSees(a, x as unknown as EvidenceRequest, scope); // phase 4c: their own or joined, in scope
    return false;
  }
  if (MANAGERS_ONLY.has(kind)) return MANAGER(a.role);
  if (kind === "questionnaire") return questionnaireVisible(x as unknown as Questionnaire, a);
  if (kind === "grant") return MANAGER(a.role) || x.userId === a.id;
  if (kind === "access-request") return MANAGER(a.role) || x.userId === a.id || x.requesterId === a.id;
  if (kind === "delegation") return a.role === "admin" || x.fromId === a.id || x.toId === a.id;
  if (kind === "evidence-request") return erSees(a, x as unknown as EvidenceRequest, null); // WS4: the Evidence library, the assignee, the requester, a co-requester
  if (kind === "incident") return seesIncident(a, asIncident(x)); // by role, lead and named people (lib/incidents.ts)
  return true;
}

/** Member ids to names: the company's members in any state (a removed member keeps their name; an erased one their pseudonym). */
async function namesOf(d: Deps, a: Actor) {
  const m = new Map((await d.dir.members(a.tenantId, a.id)).map((x) => [x.userId, x.person]));
  return (id: unknown): string => (isUuid(id) ? m.get(String(id)) ?? "Former member" : String(id));
}
const show = (v: unknown, person: boolean, name: (id: unknown) => string): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.length ? v.map((x) => (person ? name(x) : String(x))).join(", ") : null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return person ? name(v) : String(v);
};
/** The changes as the person reads them: labelled, people by name. A field ending in "Id" or "Ids" holds people. */
export function changesView(c: AuditChanges | null | undefined, name: (id: unknown) => string): ActivityChange[] {
  return Object.entries(c ?? {}).filter(([f]) => f !== "fileId").map(([field, v]) => {
    const person = /Ids?$/.test(field) && !/^file/.test(field);
    return { field, label: fieldLabel(field), from: show(v?.from, person, name), to: show(v?.to, person, name) };
  });
}
export const entryView = (e: RecordAuditEntry, name: (id: unknown) => string): ActivityEntry => ({
  n: e.chainN, at: new Date(e.at).toISOString(), actor: e.actor, onBehalfOf: e.onBehalfOf ? name(e.onBehalfOf) : null, action: e.action, text: actionText(e.action),
  detail: e.target, cat: e.cat, changes: changesView(e.changes, name), ...(e.v < 3 ? { legacy: true } : {}), ...(e.redacted ? { redacted: true } : {}),
});

export function activityRoutes(h: WsHelpers) {
  const read = wsRoute(h, null, async (d, r, c) => {
    const kind = str(r.path[2], 40); const id = str(r.path[3], 400); const k = activityKind(kind);
    if (!k || !ID_RE.test(id)) return err(404, "Not found.");
    const byRole = activityRoleAllowed(c.actor.role, kind) && activityModAllowed(kind, (m) => modAllowed(c.actor.role, m));
    if (!byRole && !(c.actor.duties?.includes("internal_auditor") && activityDutyAllowed(kind))) return err(403, "Not permitted.");
    const before = r.path[4] === "before" ? Number(r.path[5]) : null;
    if (before !== null && (!Number.isSafeInteger(before) || before < 1)) return err(400, "Not a valid page.");
    const page = await d.ws.tx(c.actor, d.now(), async (t) => {
      if (!(await visible(t, c.actor, kind, id))) return null;
      const got = await t.recordAudit({ kind, id, legacy: [...k.legacy], mappedControl: kind === "control", before, limit: PAGE + 1 });
      const scope = await auditorScope(t); // an auditor: the entries, without the id of evidence that is not shared with them
      // nor, on an engagement, what an earlier auditor did that was not handed over to them (lib/engagementWork.ts)
      const au = scope && kind === "audit" ? (await t.get<Audit>("audit", id))?.data : null; const work = au ? workFor(au, c.actor.id) : null;
      if (scope) return got.map((e) => (work?.hides(e, c.actor.name) ? null : auditorEntry(kind, e))).map((e) => e && { ...e, target: withoutUnsharedEvidence(scope, e.target) });
      return c.actor.role === "admin" ? got : got.map(withoutSuspensionReason); // as the company audit log withholds it (audits.ts)
    });
    if (!page) return err(404, "Not found.");
    const name = await namesOf(d, c.actor); const entries = page.slice(0, PAGE).filter((e): e is RecordAuditEntry => !!e);
    return ok({ kind, id, entries: entries.map((e) => entryView(e, name)), next: page.length > PAGE ? page[PAGE - 1]!.chainN : null });
  });
  return { "GET ws/activity/:kind/:id": read, "GET ws/activity/:kind/:id/before/:n": read };
}
