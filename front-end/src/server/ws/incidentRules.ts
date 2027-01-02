/* Server-only. The company's notification rules (docs/security/SOD_MATRIX.md section 41; draft for compliance review): which notices an incident asks for and
   by when. Company Admins and Process Owners write a rule as a draft; it has an effect only once somebody who wrote nothing of that version
   confirmed it (four-eyes kind incident.rule), and a rule in force stays in force while its next version waits. Retiring one waits for the same. A rule
   never changes the notices that exist (lib/incidentRules.ts noticesFor). The first rule (NR-0) is not stored until somebody changes or retires it. The
   audit log names a rule by its id and version. */
import { INCIDENT_APPROVALS, RULE_KIND, RULE_TTL_MS, ruleTitle } from "@/lib/incidentKinds";
import { RULE_OPS, type RuleOp, type RulePayload } from "@/lib/incidentApi";
import { confirmRule, discardRule, discardRuleBlock, editRule, newRule, noRuleDecider, retireRule, retireRuleBlock, returnRule, RULE_APPROVERS, RULE_ID, ruleChangeBlock, ruleContent, ruleDecideBlock, ruleDeciders, ruleEditBlock, ruleInputBlock, ruleLimitBlock, rulesOf,
  START_RULE, submitRule, submitRuleBlock, type IncidentRule, type RuleContent } from "@/lib/incidentRules";
import { INCIDENT_MOD, INCIDENT_RULE_KIND, INCIDENT_RULES_PATH } from "@/lib/incidents";
import { SAY } from "@/lib/incidentTexts";
import type { ApprovalRow } from "../directory";
import { invalid, missing, ok, refuse, str, sweepApprovals, tellAboutRecord, wsRoute, type WsHelpers } from "./common";
import { pendingOf, registerFourEyes } from "./foureyes";
import { CAT, setupOf } from "./incidentStore";
import { STALE_COPY, WsConflict, type Rec, type WsTx } from "./store";

const payloadOf = (a: ApprovalRow) => a.payload as unknown as RulePayload;
const word = (p: RulePayload) => (p.retire ? "retiring" : `version ${p.version}`);
const waits = (r: IncidentRule) => r.status === "Waiting for confirmation" || r.draft?.status === "Waiting for confirmation" || !!r.retiring;
/** The open requests about rules. */
export const ruleRequests = (t: WsTx): Promise<ApprovalRow[]> => pendingOf(t, [RULE_KIND]);
/** The stored rules as they stand: one that waits without an open request is a draft again. */
export async function storedRules(t: WsTx, open: readonly ApprovalRow[]): Promise<(IncidentRule & { _v?: number })[]> {
  return (await t.list<IncidentRule>(INCIDENT_RULE_KIND)).map(({ data: r }) => (waits(r) && !open.some((a) => a.subject === r.id) ? returnRule(r) : r));
}
/** One rule, locked. The first rule reads as it is until it is stored (`rec` null). */
async function ruleIn(t: WsTx, id: string): Promise<{ rec: Rec<IncidentRule> | null; r: IncidentRule }> {
  const rec = RULE_ID.test(id) ? await t.get<IncidentRule>(INCIDENT_RULE_KIND, id) : null;
  if (!rec) return id === START_RULE.id ? { rec, r: { ...START_RULE, editors: [] } } : missing("Notification rule");
  return { rec, r: waits(rec.data) && !(await ruleRequests(t)).some((a) => a.subject === id) ? returnRule(rec.data) : rec.data };
}
/** Stores a rule (null: removed) with its audit entry, and answers its version: 0 when it is gone. */
async function store(t: WsTx, rec: Rec<IncidentRule> | null, id: string, next: IncidentRule | null, code: string, what: string, system = false): Promise<{ id: string; version: number }> {
  if (next) { if (rec) await t.update(INCIDENT_RULE_KIND, id, next, rec.version); else await t.insert(INCIDENT_RULE_KIND, id, next); } else if (rec) await t.remove(INCIDENT_RULE_KIND, id, rec.version);
  await t.audit(`incident.rule.${code}`, `${id}: ${what}`, CAT, system, { record: { kind: INCIDENT_RULE_KIND, id } });
  return { id, version: next ? (rec?.version ?? 0) + 1 : 0 };
}
/** What somebody sent as a rule: only its own fields, texts without spaces around them. */
function contentIn(b: Record<string, unknown>): RuleContent {
  const clean = (v: unknown) => (typeof v === "string" ? v.trim() : v);
  const c = { name: clean(b.name), recipient: b.recipient, recipientName: clean(b.recipientName), hours: b.hours, personalData: b.personalData, minSeverity: b.minSeverity, source: clean(b.source) };
  const bad = ruleInputBlock(c); return bad ? invalid(bad) : ruleContent(c as RuleContent);
}

/** A request about a rule was rejected, withdrawn or not decided in time: the version is a draft again, and the one in force stays. */
async function ended(t: WsTx, a: ApprovalRow, how: "rejected" | "withdrawn" | "expired"): Promise<void> {
  const rec = await t.get<IncidentRule>(INCIDENT_RULE_KIND, str(a.subject, 20)); if (rec && waits(rec.data)) await store(t, rec, rec.id, returnRule(rec.data), `request.${how}`, `${word(payloadOf(a))} ${how}`, how === "expired");
}
/** The rule a request is about, as it waits, when the person deciding may decide it. */
async function asked(t: WsTx, a: ApprovalRow) {
  const rec = (await t.get<IncidentRule>(INCIDENT_RULE_KIND, str(a.subject, 20))) ?? missing("Notification rule") as Rec<IncidentRule>; const r = rec.data; const p = payloadOf(a); const version = r.draft && !p.retire ? r.version + 1 : r.version;
  return { rec, r, stale: !waits(r) || !!r.retiring !== p.retire || version !== p.version, why: ruleDecideBlock({ id: t.actor.id, role: t.actor.role, duties: t.actor.duties ?? [] }, r, t.actor.tier ?? "standard", a.requestedBy) };
}
registerFourEyes(RULE_KIND, {
  mod: INCIDENT_MOD, block: async (t, a) => (await asked(t, a)).why, closed: ended, expired: (t, a) => ended(t, a, "expired"),
  async apply(_d, t, a) {
    const { rec, r, stale, why } = await asked(t, a); refuse(why); if (stale) throw new WsConflict(STALE_COPY);
    const p = payloadOf(a); const me = { id: t.actor.id, name: t.actor.name };
    await store(t, rec, r.id, p.retire ? retireRule(r, me, t.now) : confirmRule(r, me, t.now), p.retire ? "retired" : "confirmed", `${word(p)} confirmed`);
  },
});

export function incidentRuleRoutes(h: WsHelpers) {
  const add = wsRoute(h, INCIDENT_MOD, async (d, r, c) => {
    refuse(ruleEditBlock(c.actor.role)); const content = contentIn(r.body);
    return ok(await d.ws.tx(c.actor, d.now(), async (t) => {
      const id = `NR-${await t.next(INCIDENT_RULE_KIND, 0)}`; refuse(ruleLimitBlock(rulesOf(await storedRules(t, [])))); // the number first: it makes two new rules wait for each other, so the limit holds
      return store(t, null, id, newRule(id, content, c.actor.id), "drafted", "draft written");
    }));
  });
  const change = wsRoute(h, INCIDENT_MOD, async (d, r, c) => {
    const me = c.actor; refuse(ruleEditBlock(me.role)); const id = str(r.path[2], 20); const op = RULE_OPS.find((x) => x === r.path[3]) ?? missing("Action") as RuleOp; const s = await setupOf(d, me);
    return ok(await d.ws.tx(me, d.now(), async (t) => {
      await sweepApprovals(t, [...INCIDENT_APPROVALS]); const { rec, r: x } = await ruleIn(t, id);
      if (op === "edit") { refuse(ruleChangeBlock(me.role, x)); return store(t, rec, id, editRule(x, contentIn(r.body), me.id), "changed", "draft changed"); }
      if (op === "discard") { refuse(discardRuleBlock(me.role, x)); return store(t, rec, id, discardRule(x), "discarded", "draft discarded"); }
      const retire = op === "retire"; refuse(retire ? retireRuleBlock(me.role, x) : submitRuleBlock(me.role, x));
      const able = ruleDeciders(s.members, x, s.tier, me.id); if (!able.length) refuse(noRuleDecider(s.tier));
      const payload: RulePayload = { ruleId: id, version: retire || x.status !== "In force" ? x.version : x.version + 1, retire };
      const done = await store(t, rec, id, retire ? { ...x, retiring: true } : submitRule(x), "submitted", `${word(payload)} asked for`);
      await t.request({ kind: RULE_KIND, title: ruleTitle(id, payload.version, retire), subject: id, payload: { ...payload }, needs: 1, approverRoles: [...RULE_APPROVERS], forbid: x.editors, ttlMs: RULE_TTL_MS });
      await tellAboutRecord(t, able.map((m) => m.id), INCIDENT_MOD, INCIDENT_RULES_PATH, SAY.ruleAsked(id)); return done;
    }));
  });
  return { "POST ws/incident-rules": add, "POST ws/incident-rules/:id/:op": change };
}
