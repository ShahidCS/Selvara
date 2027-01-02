/* Server-only. Incidents and personal data breaches (docs/security/SOD_MATRIX.md section 41; lib/incidentApi.ts is the contract; draft for compliance
   review). Deny by default:
   - Who sees an incident is one rule (lib/incidents.ts seesIncident), asked when it is read, changed, linked, listed in the register or decided. Anybody
     else gets "Incident not found." (404), as for one that does not exist; its reporter gets their receipt: their own title and where it stands, never
     that their answer made deadlines run.
   - Every internal role reports (module My Work). Handlers work on it, one operation at a time (incidentOps.ts), each in one unit of work with its
     timeline entry and its audit entry; a change made on an older copy is refused (409).
   - Who decides whether it is a personal data breach is the company's setting (lib/incidentDecision.ts breachDeciders), asked again for every decision, and
     never somebody who leads the incident or led it. The decision needs a fresh confirmation of who the person is. Under the setting "two" it is
     a request (incident.breach) that a second Company Admin confirms, with reasons of their own; only then is it stored. Decisions never change.
   - Closing is a request (incident.close) that somebody else decides who sees the incident and never led it. While it waits, nothing on the
     incident changes. What closing needs is checked when it is asked for and again when it is approved.
   - The audit log and the requests' titles hold ids and codes only, and an approver's reason stays with the incident (foureyes.ts `quiet`).
   Selvara sends no notice to anybody outside: people record what they sent. Reads, writes and reminders: incidentStore.ts. Rules: incidentRules.ts. */
import { BREACH_KIND, BREACH_TTL_MS, breachTitle, CLOSE_KIND, INCIDENT_APPROVALS } from "@/lib/incidentKinds";
import { dutiesOf } from "@/lib/duties";
import { breachForbid, confirmBlock, decideBlock, decisionInputBlock, firstDeciderBlock, proposeDecision, recordDecision } from "@/lib/incidentDecision";
import { applyDecision, nearestDue, noticesFor, rulesOf, type IncidentRule } from "@/lib/incidentRules";
import { closeDecideBlock, kpiWheres, type IncidentKpi } from "@/lib/incidentSteps";
import { mailOf, REPORT_THANKS, SAY, TELL } from "@/lib/incidentTexts";
import { assessmentOpen, asIncident, followUpBlock, INC_ID, INCIDENT_DECISION_KIND, INCIDENT_EVENT_KIND, INCIDENT_KIND, INCIDENT_MOD, INCIDENT_RULE_KIND, incidentScope, isInternal, LINK_KINDS, NOT_FOUND, opensIncidents, reportBlock, reportInputBlock, reportsWaitingBlock, roleBase, seesIncident, storedIncident, withStatus,
  type BreachOutcome, type Incident, type IncidentDecision, type IncidentEvent, type LinkKind, type OutcomeKind, type PersonalData } from "@/lib/incidents";
import { decisionRegister, eventPageIds, incidentsData, incidentView, isIncidentOp, linkedIncidents, receiptView, REGISTER_PAGE, type BreachPayload, type ClosePayload, type OpAnswer, type OpenRequest, type ReportAnswer } from "@/lib/incidentApi";
import type { ApprovalRow } from "../directory";
import { confirmGate } from "./decisionGate";
import { asMember, invalid, missing, ok, readsModule, refuse, str, sweepApprovals, wsRoute, type WsHelpers } from "./common";
import type { Where } from "./fields";
import { registerFourEyes } from "./foureyes";
import { lockFirst, OPS, opensLinked, LINKED, tellReporter } from "./incidentOps";
import { sendMails } from "./incidentMail";
import { incidentRuleRoutes, ruleRequests, storedRules } from "./incidentRules";
import { add, applyNotices, askRules, decidersOf, openAssessment, openWork, ownWork, readWork, save, setupOf, stateOf, sweepIncidents, SYSTEM, tellTimeline, type Setup, type Work } from "./incidentStore";
import { seal, unseal } from "./webhooks";
import type { Actor, WsTx } from "./store";

export { sweepIncidents };
type Raw = Record<string, unknown>;
const KINDS = [...INCIDENT_APPROVALS];
const said = (v: unknown): string => (typeof v === "string" ? v : "");
const openRequest = (a: ApprovalRow): OpenRequest => ({ id: a.id, kind: a.kind, subject: a.subject ?? "", requestedById: a.requestedBy, requestedBy: a.requestedByName, createdAt: a.createdAt, expiresAt: a.expiresAt, payload: a.payload as unknown as OpenRequest["payload"] });

/* ---------- the breach decision ---------- */
/** What a decision does: it is stored, the notices follow it (with the rules in force), and the lead hears of it. */
async function settle(w: Work, d: IncidentDecision): Promise<void> {
  await w.t.insert(INCIDENT_DECISION_KIND, d.id, d); w.decisions = [...w.decisions, d]; add(w, TELL.decided(w.x.id, d.id, d.outcome, d.as, d.fallbackWhy, d.supersedes));
  const rules = rulesOf((await w.t.list<IncidentRule>(INCIDENT_RULE_KIND)).map((r) => r.data)); applyNotices(w, noticesFor(w.x, rules, w.notices, w.t.now, d));
  applyNotices(w, applyDecision(w.x, w.notices, d.outcome, d.id, { id: d.deciderId, name: d.decider }, d.confirmedAt ?? d.at)); w.say.push({ ids: [w.x.leadId], text: SAY.decided(w.x) });
}
const DECIDE_STEP_UP = "Deciding whether this is a personal data breach needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
/** What the person's confirmation is for: the decision about exactly this incident. */
export const decidePurpose = (id: string): string => `incident.decide:i-${id.toLowerCase()}`;
/** Why this person cannot decide now, or the decision they made; asked before they confirm who they are and again when it is stored. */
function decisionIn(w: Work, s: Setup, b: Raw) {
  const me = w.t.actor; const d = decidersOf(s, w.x); refuse(decideBlock(me, w.x, d, stateOf(w))); const bad = decisionInputBlock(b.outcome, b.reasons); if (bad) invalid(bad);
  return { d, p: proposeDecision(w.x, d, { id: me.id, name: me.name }, b.outcome as BreachOutcome, said(b.reasons), w.t.now) };
}
async function decide(w: Work, s: Setup, b: Raw): Promise<Raw> {
  const { d, p } = decisionIn(w, s, b); const me = w.t.actor;
  if (d.setting !== "two") { await settle(w, recordDecision(p, w.decisions)); return { status: "Recorded" }; }
  await w.t.request({ kind: BREACH_KIND, title: breachTitle(w.x.id), subject: w.x.id, payload: { ...p }, needs: 1, approverRoles: ["admin"], forbid: breachForbid(w.x, me.id), ttlMs: BREACH_TTL_MS });
  add(w, TELL.decisionProposed(w.x.id, p.outcome)); w.say.push({ ids: d.confirmers.map((m) => m.id), text: SAY.confirm(w.x) }); return { status: "Waiting" };
}

/* ---------- requests that somebody else decides (foureyes.ts) ---------- */
/** The incident a request is about, for the person deciding it: no such request when they do not see it. */
async function asked(t: WsTx, a: ApprovalRow): Promise<Work> { const w = await ownWork(t, a.subject ?? ""); return w && seesIncident(t.actor, w.x) ? w : missing("Request"); }
const decider = (a: Actor) => ({ id: a.id, role: a.role, duties: a.duties ?? [] });
/** A request ended without an approval: the timeline says so. */
async function ended(t: WsTx, a: ApprovalRow, how: "rejected" | "withdrawn" | "expired", why?: string): Promise<void> {
  const w = await ownWork(t, a.subject ?? ""); if (!w) return; add(w, a.kind === CLOSE_KIND ? TELL.closeEnded(w.x.id, how, why) : TELL.decisionRejected(w.x.id, how, why));
  await save(w, how === "expired" ? SYSTEM : undefined);
}
const ends = { closed: ended, expired: (t: WsTx, a: ApprovalRow) => ended(t, a, "expired"), quiet: true as const };
registerFourEyes(CLOSE_KIND, {
  mod: INCIDENT_MOD, ...ends, block: async (t, a) => closeDecideBlock(decider(t.actor), (await asked(t, a)).x, null, { tier: t.actor.tier ?? "standard", requesterId: a.requestedBy }),
  async apply(_d, t, a) {
    const w = await asked(t, a); const me = t.actor; const p = a.payload as unknown as ClosePayload; refuse(closeDecideBlock(decider(me), w.x, w, { tier: me.tier ?? "standard", requesterId: a.requestedBy, outcomeKind: p.outcomeKind })); // nothing may be missing now either
    w.x = { ...withStatus(w.x, "Closed"), closedAt: t.now, closedBy: me.name, closedById: me.id, outcome: p.text, outcomeKind: p.outcomeKind as OutcomeKind };
    add(w, TELL.closed(w.x.id, p.outcomeKind)); w.say.push({ ids: [w.x.leadId], text: SAY.closed(w.x) }); tellReporter(w); await save(w);
  },
});
registerFourEyes(BREACH_KIND, {
  mod: INCIDENT_MOD, ...ends, block: async (t, a) => { const w = await asked(t, a); return confirmBlock(t.actor, w.x, a.requestedBy, { closing: !!w.closing }); },
  async apply(_d, t, a, _by, ms) {
    const w = await asked(t, a); const me = t.actor; refuse(confirmBlock(me, w.x, a.requestedBy, { closing: !!w.closing }));
    refuse(firstDeciderBlock(ms.map((m) => ({ id: m.id, name: m.name, role: m.role, active: true, duties: dutiesOf(roleBase(m.role), m.duties, me.tier ?? "standard").effective })), w.x, a.requestedBy)); // whoever decided first must still be somebody who may
    await settle(w, recordDecision(a.payload as unknown as BreachPayload, w.decisions, { id: me.id, name: me.name, at: t.now, why: (await t.approval(a.id, [BREACH_KIND]))?.votes.find((v) => v.by === me.id)?.reason ?? "" })); await save(w);
  },
});

/* ---------- reading ---------- */
/** A place in the register. Sealed, because it can be at a decision the person may not know of. */
const placeOf = (secret: string, c: { createdMs: number; id: string } | null): string | null => c && seal(secret, JSON.stringify(c));
function placeIn(secret: string, v: string | undefined): { createdMs: number; id: string } | null {
  if (!v) return null; try { const c = JSON.parse(unseal(secret, v)) as { createdMs: number; id: string }; if (Number.isSafeInteger(c.createdMs) && typeof c.id === "string") return c; } catch { /* not one of ours */ }
  return invalid("This page link is no longer valid. Start again from the first page.");
}
async function register(t: WsTx, after: { createdMs: number; id: string } | null, secret: string) {
  const page = await t.page<IncidentDecision>(INCIDENT_DECISION_KIND, {}, { limit: REGISTER_PAGE, after, sort: "desc" }); const ids = [...new Set(page.rows.map((r) => r.data.incidentId))];
  const xs = new Map(ids.length ? (await t.getMany<Raw>(INCIDENT_KIND, ids)).map((r) => [r.id, asIncident(r.data)]) : []); const all = ids.length ? (await t.find<IncidentDecision>(INCIDENT_DECISION_KIND, { incidentId: { in: ids } })).map((r) => r.data) : [];
  return { decisions: decisionRegister(page.rows.map((r) => r.data), all, t.actor, (id) => xs.get(id) ?? null), decisionsNext: placeOf(secret, page.next) };
}

export function incidentRoutes(h: WsHelpers) {
  const report = wsRoute(h, "work", async (d, r, c) => {
    const me = c.actor; const b = r.body; refuse(reportBlock(me.role)); const now = d.now();
    const f = { title: b.title, description: b.description, noticedAt: b.noticedAt ?? now, personalData: b.personalData ?? "unknown", restricted: b.restricted ?? false }; const bad = reportInputBlock(f, now); if (bad) invalid(bad);
    const s = await setupOf(d, me);
    const { id, mails } = await d.ws.tx(me, now, async (t) => {
      const id = `INC-${await t.next(INCIDENT_KIND, 0)}`; // the number first: it makes two reports wait for each other, so the limit holds
      refuse(reportsWaitingBlock(await t.count(INCIDENT_KIND, { status: "Reported", reporterId: me.id }))); const from = said(b.followUpOf);
      if (b.followUpOf !== undefined && b.followUpOf !== null) { const src = await openWork(t, from); refuse(followUpBlock(me, src.x)); await tellTimeline(t, from, [{ t: TELL.followedUp(from) }]); }
      const title = said(f.title).trim(), at = f.noticedAt as number, restricted = f.restricted as boolean;
      const row = asIncident({ id, title, reportTitle: title, description: said(f.description).trim(), status: "Reported", reporterId: me.id, reporter: me.name, reportedAt: now, noticedAt: at, awareAt: at, restricted, personalData: f.personalData as PersonalData, followUpOf: from || null });
      await t.insert(INCIDENT_KIND, id, storedIncident(row)); const w = (await ownWork(t, id))!; add(w, TELL.reported(id, restricted, row.followUpOf)); await askRules(w); // with personal data its deadlines run from now on (owner decision 83)
      const due = nearestDue(w.notices);
      w.say.push({ ids: s.members.filter((m) => m.active && opensIncidents(m.role)).map((m) => m.id), text: SAY.reported(w.x, due), mail: mailOf("reported", w.x, due) }); // save() tells only those who see it
      await save(w, undefined, true); return { id, mails: w.mails };
    });
    await sendMails(d, me, s.emails, mails); return ok({ id, text: REPORT_THANKS(id) } satisfies ReportAnswer);
  });

  const change = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const id = str(r.path[2], 20); const op = r.path[3]; if (!isInternal(me.role)) missing(NOT_FOUND); if (!isIncidentOp(op)) return missing("Action");
    const { stepUp: _s, ...b } = r.body; void _s; const s = await setupOf(d, me); const rows = s.members.filter((m) => m.active); const ms = rows.map((m) => asMember({ userId: m.id, person: m.name, role: m.role }));
    if (op === "decide") { // the rules first, so nobody confirms who they are for a decision they may not make
      await d.ws.tx(me, d.now(), async (t) => { await sweepApprovals(t, KINDS); decisionIn(await openWork(t, id), s, b); }); const no = await confirmGate(d, r, c, decidePurpose(id), DECIDE_STEP_UP); if (no) return no;
    }
    const { answer, mails } = await d.ws.tx(me, d.now(), async (t) => {
      await sweepApprovals(t, KINDS); await lockFirst(t, id, op, b); const w = await openWork(t, id); const wasOpen = assessmentOpen(w.x);
      const extra = op === "decide" ? await decide(w, s, b) : await OPS[op](w, { b, s, ms, me });
      if (op !== "people" || w.old) openAssessment(w, s, wasOpen); // somebody who was just taken off is not named again by the same change
      return { answer: { id, version: await save(w), ...(extra ?? {}) } as OpAnswer, mails: w.mails };
    });
    await sendMails(d, me, s.emails, mails); return ok(answer);
  });

  const detail = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const id = str(r.path[2], 20); if (!isInternal(me.role)) missing(NOT_FOUND); const s = await setupOf(d, me); await sweepIncidents(d, me, { s }); const before = Number(r.query?.eventsBefore?.[0]);
    return ok(await d.ws.tx(me, d.now(), async (t) => {
      await sweepApprovals(t, KINDS); const found = await readWork(t, id); if (!found) return missing(NOT_FOUND); const { w, seen } = found; if (!seen) return receiptView(w.x, me) ?? missing(NOT_FOUND);
      const eventsBefore = Number.isSafeInteger(before) && before > 0 ? before : null; const events = eventPageIds(id, await t.count(INCIDENT_EVENT_KIND, { incidentId: id }), eventsBefore);
      const near = [w.x.mergedInto, w.x.followUpOf].filter((v): v is string => !!v && INC_ID.test(v)); const xs = [...(near.length ? await t.getMany<Raw>(INCIDENT_KIND, near) : []), ...await t.find<Raw>(INCIDENT_KIND, { followUpOf: id })];
      const sees = new Set(xs.filter((k) => seesIncident(me, asIncident(k.data))).map((k) => k.id)); const issues = w.x.links.filter((l) => l.kind === "issue").map((l) => l.id);
      return incidentView(w.x, events.length ? (await t.getMany<IncidentEvent>(INCIDENT_EVENT_KIND, events)).map((e) => e.data) : [], w.decisions, w.notices, me, {
        now: t.now, tier: s.tier, setting: s.setting, members: s.members, version: w.rec.version, requests: [w.closing, w.pending].filter((a): a is ApprovalRow => !!a).map(openRequest), opensKind: opensLinked(me), sees: (k) => sees.has(k), eventsBefore,
        issues: new Map(issues.length ? (await t.getMany<{ status: string; dueDate: string }>("issue", issues)).map((i) => [i.id, { status: i.data.status, dueDate: i.data.dueDate }]) : []),
        followUps: xs.filter((k) => asIncident(k.data).followUpOf === id && sees.has(k.id)).map((k) => k.id) }) ?? missing(NOT_FOUND); // a follow-up the person does not see is not mentioned
    }));
  });

  const data = wsRoute(h, INCIDENT_MOD, async (d, r, c) => {
    const me = c.actor; const mine = incidentScope(me); if (!mine) return missing(NOT_FOUND); const after = placeIn(d.secret, r.query?.decisionsAfter?.[0]); const s = await setupOf(d, me); await sweepIncidents(d, me, { s });
    return ok(await d.ws.tx(me, d.now(), async (t) => {
      await sweepApprovals(t, KINDS); const open = await ruleRequests(t); const rules = await storedRules(t, open); const { counts } = await t.countMany(INCIDENT_KIND, mine as Where, kpiWheres(t.now) as Record<string, Where>);
      return incidentsData(me, { now: t.now, tier: s.tier, setting: s.setting, members: s.members, rules, requests: open.map(openRequest), counts: counts as Record<IncidentKpi, number>, ...(await register(t, after, d.secret)) });
    }));
  });

  const linked = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const kind = LINK_KINDS.find((k) => k === r.path[3]) ?? missing("Record") as LinkKind; const id = str(r.path[4], 100); if (!readsModule(me, LINKED[kind].mod)) refuse("Not permitted.");
    const mine = incidentScope(me); if (!mine) return ok({ incidents: [] });
    return ok({ incidents: linkedIncidents((await d.ws.tx(me, d.now(), (t) => t.find<Raw>(INCIDENT_KIND, { $and: [mine as Where, { links: { contains: [{ kind, id }] } }] }), { readOnly: true })).map((x): Incident => asIncident(x.data)), me, kind, id) });
  });

  return { "POST ws/incident-reports": report, "GET ws/data/incidents": data, "GET ws/incidents/linked/:kind/:id": linked, "GET ws/incidents/:id": detail, "POST ws/incidents/:id/:op": change, ...incidentRuleRoutes(h) };
}
