import { describe, expect, it } from "vitest";
import { asIncident, INCIDENT_STATUSES, type Incident, type IncidentDecision, type IncidentEvent, type IncidentNotice, type Person } from "@/lib/incidents";
import { HOUR as H, noticesFor, noticesOf, recordSend, rulesOf, submitRule, newRule, START_RULE } from "@/lib/incidentRules";
import { breachDeciders, proposeDecision, recordDecision, type DutyMember } from "@/lib/incidentDecision";
import { BREACH_KIND, CLOSE_KIND, RULE_KIND } from "@/lib/incidentKinds";
import { EVENT_PAGE, INCIDENT_OPS, INCIDENT_ROUTES, RULE_OPS, decisionRegister, detailPath, eventPage, eventPageIds, incidentView, incidentsData, isIncidentOp, linkedIncidents, linkedPath, noticeState, opPath, receiptView, ruleOpPath, type DataCtx, type IncidentView, type OpenRequest, type ViewCtx } from "@/lib/incidentApi";
import { kpiWheres } from "@/lib/incidentSteps";
import { dutiesOf } from "@/lib/duties";
import type { Tier } from "@/lib/governance";
import { recordIdIn } from "@/lib/recordPath";
import { guardBody } from "@/server/responseGuard";

/* Incidents: the contract of the routes, and the builders of their answers, which the server and the demonstration share (SOD_MATRIX section 41). Synthetic data only. */
const NOW = Date.UTC(2027, 0, 10, 12); const P = (id: string, role: string): Person => ({ id, role });
const M = (id: string, name: string, role: string, tier: Tier = "standard", extra: string[] = []): DutyMember => ({ id, name, role, duties: dutiesOf(role, extra, tier).effective, active: true });
const team = (t: Tier = "standard") => [M("jordan", "Jordan Avery", "admin", t), M("casey", "Casey Morgan", "admin", t), M("owen", "Owen Hart", "owner", t), M("ana", "Ana Ruiz", "analyst", t), M("dpo", "Dana Poe", "employee", t, ["privacy_officer"]), M("priya", "Priya Nair", "employee", t), M("eve", "Eve Cole", "auditor", t), { ...M("gone", "Gus Old", "employee", t), active: false }];
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: "Fraud by Grace Lin", reportTitle: "Strange email", description: "A long description", status: "In review", severity: "High", type: "Other", leadId: "ana", lead: "Ana Ruiz", reporterId: "priya", reporter: "Priya Nair", reportedAt: NOW - 30 * H, awareAt: NOW - 30 * H,
  personalData: "yes", impact: "Two days of delay", rootCause: "A wrong mailing list", lessons: "Check the list first", noActionsWhy: "The list was deleted", accessIds: ["dpo", "left"], links: [{ kind: "risk", id: "RK-01", name: "Insolvency", at: 1, byId: "ana" }, { kind: "issue", id: "R-9", name: "Fix the list", at: 2, byId: "ana", action: true }] }), ...o });
const OUT = { breach: true, authority: false, people: false, customers: true }; const proposal = proposeDecision(inc(), breachDeciders("two", team(), inc()), { id: "dpo", name: "Dana Poe" }, OUT, "Names left the company by email", NOW - H);
const dec: IncidentDecision = recordDecision({ ...proposal, setting: "duty" }, []); const [due] = noticesFor(inc(), rulesOf([]), [], NOW).add; const sent = recordSend(due, { sentAt: NOW, channel: "Email", reference: "M-1", note: "" }, { id: "ana", name: "Ana Ruiz" }, NOW);
const events: IncidentEvent[] = Array.from({ length: 120 }, (_, i) => ({ id: `INC-7.e${i + 1}`, incidentId: "INC-7", at: NOW - 1000 + i, byId: "ana", by: "Ana Ruiz", code: "note", text: `Entry ${i + 1}` }));
const ctx = (o: Partial<ViewCtx> = {}): ViewCtx => ({ now: NOW, tier: "standard", setting: "duty", members: team(o.tier), version: 4, requests: [], opensKind: () => true, ...o });
const view = (p: Person, x = inc(), o: Partial<ViewCtx> = {}, ds: IncidentDecision[] = [dec], ns: IncidentNotice[] = [sent]): IncidentView => incidentView(x, events, ds, ns, p, ctx(o))!;
const ask = (kind: string, payload: OpenRequest["payload"], by = "ana", o: Partial<OpenRequest> = {}): OpenRequest => ({ id: "rq-1", kind, subject: "INC-7", requestedById: by, requestedBy: team().find((m) => m.id === by)!.name, createdAt: NOW - H, expiresAt: NOW + H, payload, ...o });
const CLOSE = ask(CLOSE_KIND, { incidentId: "INC-7", outcomeKind: "Resolved", text: "The list was corrected" }); const CONFIRM = ask(BREACH_KIND, proposal, "dpo");

describe("the contract", () => {
  it("names every route once, and addresses name the record whose version is sent", () => {
    expect(Object.keys(INCIDENT_ROUTES)).toEqual(["POST ws/incident-reports", "GET ws/query/incidents", "GET ws/data/incidents", "GET ws/incidents/:id", "POST ws/incidents/:id/:op", "GET ws/incidents/linked/:kind/:id", "POST ws/incident-rules", "POST ws/incident-rules/:id/:op"]);
    expect(new Set(INCIDENT_OPS).size).toBe(22); expect(isIncidentOp("decide")).toBe(true); expect([isIncidentOp("toString"), isIncidentOp("linked"), isIncidentOp(3)]).toEqual([false, false, false]);
    const idOf = (path: string) => recordIdIn(path.split("?")[0].split("/").filter(Boolean)); for (const op of INCIDENT_OPS) expect(idOf(opPath("INC-7", op))).toBe("INC-7"); for (const op of RULE_OPS) expect(idOf(ruleOpPath("NR-0", op))).toBe("NR-0");
    expect(detailPath("INC-7", 71)).toBe("/ws/incidents/INC-7?eventsBefore=71"); expect(detailPath("INC-7")).toBe("/ws/incidents/INC-7"); expect(linkedPath("risk", "RK 1")).toBe("/ws/incidents/linked/risk/RK%201");
  });
});

describe("one incident", () => {
  it("nobody who does not see it gets a view: the same null for everybody", () => {
    for (const p of [P("priya", "employee"), P("x", "analyst"), P("eve", "auditor"), P("dpo", "auditor"), P("v", "vendor"), P("", "employee")]) expect(incidentView(inc(), events, [dec], [sent], p, ctx()), p.id + p.role).toBeNull();
    expect(incidentView(inc({ restricted: true }), events, [dec], [sent], P("owen", "owner"), ctx())).toBeNull(); expect(view(P("jordan", "admin"), inc({ restricted: true })).restricted).toBe(true);
  });
  it("the record, its timeline newest first by pages, and nothing the response guard removes, in any state and for everybody", () => {
    const v = view(P("owen", "owner"), inc(), { issues: new Map([["R-9", { status: "Open", dueDate: "2027-02-01" }]]), followUps: ["INC-9"], sees: (id) => id === "INC-9" });
    expect(v).toMatchObject({ kind: "record", id: "INC-7", _v: 4, path: "/ws/incidents/INC-7", step: 5, named: [{ id: "dpo", name: "Dana Poe" }, { id: "left", name: "Former member" }], actions: [{ id: "R-9", title: "Fix the list", status: "Open", dueDate: "2027-02-01" }], links: [{ id: "RK-01", name: "Insolvency", opens: true }], followUps: [{ id: "INC-9", opens: true }], gaps: [], next: { to: "Closed", missing: [] }, legacyText: null });
    expect(v.events.map((e) => e.n)).toEqual(Array.from({ length: EVENT_PAGE }, (_, i) => 120 - i)); expect(v.eventsNext).toBe(71); const p2 = view(P("owen", "owner"), inc(), { eventsBefore: v.eventsNext }); expect([p2.events[0].n, p2.eventsNext]).toEqual([70, 21]); const p3 = view(P("owen", "owner"), inc(), { eventsBefore: p2.eventsNext }); expect([p3.events.at(-1)!.n, p3.eventsNext]).toEqual([1, null]);
    expect(eventPageIds("INC-7", 120)).toEqual(v.events.map((e) => e.id)); expect(eventPageIds("INC-7", 120, 21)).toEqual(p3.events.map((e) => e.id)); expect(eventPageIds("INC-7", 0)).toEqual([]); expect(eventPage(events.filter((e) => eventPageIds("INC-7", 120, 71).includes(e.id)), 71)).toEqual({ events: p2.events, eventsNext: 21 });
    for (const status of INCIDENT_STATUSES) for (const m of team()) for (const requests of [[], [CLOSE], [CONFIRM]]) { const x = incidentView(inc({ status }), events, [dec], [sent, { ...due, id: "INC-7.n2" }], m, ctx({ requests })); if (x) { const g = guardBody("GET ws/incidents/:id", x); expect(g.hits, status).toEqual([]); expect(g.body).toEqual(JSON.parse(JSON.stringify(x))); } }
  });
  it("a linked record is named only to who opens its module; an action of the incident always", () => { const v = view(P("dpo", "employee"), inc(), { opensKind: () => false }); expect(v.path).toBe("/ws/work/INC-7"); expect(JSON.stringify(v)).not.toContain("Insolvency"); expect(v.links).toMatchObject([{ id: "RK-01", name: null, opens: false }]); expect(v.actions[0].title).toBe("Fix the list"); });
  it("what each person may do is the rule's own refusal; people to choose from only when they may", () => {
    const allowed = (v: IncidentView) => Object.entries(v.can).filter(([, why]) => why === null).map(([k]) => k).sort(); const ready = (p: Person, o: Partial<ViewCtx> = {}) => view(p, inc(), o);
    expect(allowed(ready(P("ana", "analyst")))).toEqual(["action", "ask-decision", "assessment", "attach", "aware", "close", "details", "note", "notice", "people", "restrict", "review"]); expect(allowed(ready(P("dpo", "employee")))).toEqual(["assessment", "decide", "note"]);
    expect(allowed(ready(P("owen", "owner")))).toEqual(["action", "ask-decision", "assessment", "attach", "aware", "close", "details", "lead", "note", "notice", "people", "review"]); expect(ready(P("dpo", "employee")).people).toBeUndefined();
    const v = ready(P("owen", "owner")); expect(v.people!.lead!.map((m) => m.id)).toEqual(["jordan", "casey", "owen", "priya"]); expect(v.people!.people!.map((m) => m.id)).toEqual(["jordan", "casey", "owen", "priya"]); expect(v.people!.owners!.map((m) => m.id)).not.toContain("eve"); // not the lead, who decided, somebody outside or gone
    expect(v.moves).toEqual([{ to: "Investigating", label: "Back to investigating", note: "A reason", why: null }]); expect(ready(P("ana", "analyst")).laterAware).toMatch(/lead cannot set it/); expect(v.laterAware).toBeNull(); expect(v.personalDataCan.no).toMatch(/Only the breach decision/);
    for (const status of ["Closed", "Merged", "Not an incident"] as const) { const e = view(P("jordan", "admin"), inc({ status })); expect(allowed(e), status).toEqual(["follow-up"]); expect([e.next, e.moves, e.gaps, e.people]).toEqual([null, [], [], undefined]); expect(e.breach).toMatchObject({ open: false, deciders: null }); }
  });
  it("closing: refused when nobody could approve it, named by plan; while it waits everything else does, and only the right people decide", () => {
    const two = [team()[0], team()[3]]; const why = view(P("jordan", "admin"), inc(), { members: two }).can.close; expect(why).toMatch(/needs a Company Admin or a Process Owner/); expect(view(P("ana", "analyst"), inc(), { members: two }).can.close).toBeNull();
    const reg = { tier: "regulated" as const, members: [team("regulated")[0], team("regulated")[1], team("regulated")[3]] }; expect(view(P("ana", "analyst"), inc(), reg).can.close).toMatch(/needs a Compliance Lead or a Process Owner/); expect(view(P("ana", "analyst"), inc(), reg).next!.missing[0]).toMatch(/Compliance Lead/);
    const v = view(P("owen", "owner"), inc(), { requests: [CLOSE] }); expect(v.requests).toEqual([{ id: "rq-1", kind: CLOSE_KIND, title: "Close INC-7", requestedBy: "Ana Ruiz", createdAt: NOW - H, expiresAt: NOW + H, what: { kind: "close", outcomeKind: "Resolved", text: "The list was corrected" }, block: null, mine: false }]); expect(Object.entries(v.can).filter(([, w]) => w === null)).toEqual([]);
    expect(v.next!.who).toMatch(/Jordan Avery or Casey Morgan or Owen Hart$/); const a = view(P("ana", "analyst"), inc(), { requests: [CLOSE] }).requests[0]; expect([a.mine, a.block]).toEqual([true, expect.stringMatching(/you asked/)]); expect(view(P("dpo", "employee"), inc(), { requests: [CLOSE] }).requests[0].block).toMatch(/Only a Company Admin or a Process Owner/);
    expect(view(P("owen", "owner"), inc({ ledIds: ["owen", "ana"] }), { requests: [CLOSE] }).requests[0].block).toMatch(/you led this incident/); expect(view(P("jordan", "admin"), inc(), { tier: "regulated", requests: [CLOSE] }).requests[0].block).toMatch(/Compliance Lead/); expect(view(P("owen", "owner"), inc(), { requests: [{ ...CLOSE, expiresAt: NOW }, { ...CLOSE, subject: "INC-8" }] }).requests).toEqual([]);
  });
  it("the breach decision: who decides and why, the proposal a second person confirms, and which decision counts", () => {
    const x = inc({ status: "Investigating" }); const v = view(P("jordan", "admin"), x, { setting: "two", requests: [CONFIRM] }, []); expect(v.breach).toMatchObject({ open: true, missing: true, current: null, nobody: false, deciders: expect.stringContaining("Dana Poe can decide, as Privacy Officer.") });
    expect(v.requests[0]).toMatchObject({ kind: BREACH_KIND, block: null, what: { kind: "breach", decider: "Dana Poe", asLabel: "Privacy Officer", outcomeText: "A personal data breach. Tell customers.", reasons: "Names left the company by email" } }); expect(v.can.decide).toMatch(/second Company Admin/); expect(v.people!.lead!.map((m) => m.id)).not.toContain("dpo");
    expect(view(P("dpo", "employee"), x, { setting: "two", requests: [CONFIRM] }, []).requests[0]).toMatchObject({ mine: true, block: expect.stringMatching(/you made this decision/) }); expect(view(P("owen", "owner"), x, { setting: "two", requests: [CONFIRM] }, []).requests[0].block).toMatch(/second Company Admin/);
    const second = recordDecision({ ...proposal, setting: "duty", at: NOW, outcome: { breach: false, authority: false, people: false, customers: false } }, [dec]); expect(view(P("owen", "owner"), x, {}, [dec, second]).decisions.map((d) => [d.id, d.inForce, d.supersedes])).toEqual([["INC-7.d2", true, "INC-7.d1"], ["INC-7.d1", false, null]]);
  });
  it("a notice says its state in one word, and who may record it", () => {
    const n = (o: Partial<IncidentNotice>) => noticeState({ ...due, ...o }, NOW); expect([n({ dueAt: NOW }), n({ dueAt: NOW + H }), n({ dueAt: NOW + 25 * H }), n({ dueAt: null }), n({ status: "Waiting for decision", dueAt: NOW + 25 * H }), n({ status: "Waiting for decision", dueAt: NOW - 1 }), n({ status: "Not needed", dueAt: 1 })]).toEqual(["Overdue", "Due within 24 hours", "Due", "Due", "Waiting for decision", "Overdue", "Not needed"]);
    expect([noticeState(sent, NOW), noticeState({ ...sent, sends: [{ ...sent.sends[0], late: true }] }, NOW)]).toEqual(["Sent", "Sent late"]); const [a] = view(P("owen", "owner"), inc(), {}, [dec], [due]).notices; expect(a.can).toEqual({ send: null, waive: null }); const [b] = view(P("ana", "analyst"), inc(), {}, [dec], [due]).notices; expect([b.can.send, b.can.waive]).toEqual([null, expect.stringMatching(/Only/)]);
    expect(Object.keys(a)).not.toContain("notified"); expect(JSON.stringify(view(P("owen", "owner")).notices)).not.toContain("byId");
  });
  it("a record of an earlier version says so, and shows its own deadline", () => {
    const old = { id: "INC-2", summary: "Lost laptop", startedAt: NOW - 50 * H, startedBy: "Owen Hart", startedById: "owen", deadline: NOW - 2 * H }; const show = (d: Record<string, unknown>) => incidentView(asIncident(d), [], [], noticesOf(d, []), P("jordan", "admin"), ctx())!;
    expect(show(old)).toMatchObject({ status: "Investigating", legacyText: expect.stringMatching(/started in an earlier version/), notices: [{ state: "Overdue", waiting: true }], needsAction: true, events: [], eventsNext: null }); expect(show({ ...old, closedAt: NOW })).toMatchObject({ status: "Closed", personalDataText: "Not recorded", legacyText: expect.stringMatching(/No second person/), notices: [] });
  });
});

describe("the reporter's receipt", () => {
  it("holds the title as they wrote it, the time and a plain state, whatever happened to the incident, and nothing else", () => {
    for (const status of INCIDENT_STATUSES) for (const restricted of [true, false]) {
      const x = inc({ status, restricted, mergedInto: "INC-99", followUpOf: "INC-98", closedBy: "Casey Morgan", closedById: "casey", outcome: "Handled by the police", outcomeKind: "Resolved" }); const r = receiptView(x, P("priya", "employee"))!;
      expect(Object.keys(r).sort()).toEqual(["id", "kind", "label", "reportedAt", "state", "text", "title"]); expect(r).toMatchObject({ kind: "receipt", id: "INC-7", title: "Strange email", reportedAt: NOW - 30 * H }); expect(r.label && r.text).toBeTruthy();
      expect(JSON.stringify(r)).not.toMatch(/Grace|Ana|Casey|ana\b|casey|dpo|INC-9|High|police|mailing list|delay|RK-01|R-9|restricted|long description|breach|personal data/i); expect(guardBody("GET ws/incidents/:id", r).hits).toEqual([]);
    }
  });
  it("is only for who reported it, in a role of the company; a changed title never reaches them, also in an old stored row", () => {
    for (const p of [P("owen", "owner"), P("ana", "analyst"), P("jordan", "admin"), P("priya", "auditor"), P("priya", "vendor"), P("", "employee")]) expect(receiptView(inc(), p), p.id + p.role).toBeNull(); expect(receiptView(inc({ reporterId: "" }), P("", "employee"))).toBeNull();
    const stored = asIncident({ id: "INC-3", title: "Strange email", status: "Triage", reporterId: "priya", reportedAt: 1 }); expect(stored.reportTitle).toBe("Strange email"); expect(receiptView({ ...stored, title: "Fraud by Grace Lin" }, P("priya", "employee"))!.title).toBe("Strange email");
  });
});

describe("lists beside the record", () => {
  it("linked incidents: only those the person sees", () => {
    const xs = [inc(), inc({ id: "INC-8", restricted: true, accessIds: [], reportedAt: NOW }), inc({ id: "INC-9", links: [] })]; const ids = (p: Person) => linkedIncidents(xs, p, "risk", "RK-01").map((x) => x.id);
    expect([ids(P("jordan", "admin")), ids(P("owen", "owner")), ids(P("dpo", "employee")), ids(P("priya", "employee")), ids(P("eve", "auditor"))]).toEqual([["INC-8", "INC-7"], ["INC-7"], ["INC-7"], [], []]); expect(linkedIncidents(xs, P("dpo", "employee"), "risk", "RK-01")[0]).toEqual({ id: "INC-7", title: "Fraud by Grace Lin", status: "In review", severity: "High", path: "/ws/work/INC-7" });
  });
  it("the register: decisions of incidents the person sees; of one that was deleted, Company Admins only", () => {
    const gone = { ...dec, id: "INC-1.d1", incidentId: "INC-1", at: 5 }; const hidden = { ...dec, id: "INC-8.d1", incidentId: "INC-8", at: 9 }; const later = { ...dec, id: "INC-7.d2", at: NOW, supersedes: "INC-7.d1" }; const of = (id: string) => (id === "INC-7" ? inc() : id === "INC-8" ? inc({ id, restricted: true, accessIds: [] }) : null); const rows = [gone, dec, hidden];
    const a = decisionRegister(rows, [...rows, later], P("jordan", "admin"), of); expect(a.map((r) => [r.id, r.gone, r.inForce, r.path])).toEqual([["INC-7.d1", false, false, "/ws/incidents/INC-7"], ["INC-8.d1", false, true, "/ws/incidents/INC-8"], ["INC-1.d1", true, true, null]]); expect(a[2]).toMatchObject({ severity: "High", type: "Other", awareAt: NOW - 30 * H }); expect(JSON.stringify(a)).not.toContain("Grace");
    expect(decisionRegister(rows, rows, P("owen", "owner"), of).map((r) => r.id)).toEqual(["INC-7.d1"]); expect(decisionRegister(rows, rows, P("eve", "auditor"), of)).toEqual([]); expect(decisionRegister(rows, rows, P("dpo", "employee"), () => null)).toEqual([]);
  });
  it("the module's data: rules with what the person may do, and who decides", () => {
    const rule = submitRule(newRule("NR-5", { ...START_RULE, name: "Tell the insurer" }, "owen")); const counts = Object.fromEntries(Object.keys(kpiWheres(NOW)).map((k) => [k, 0])) as DataCtx["counts"]; const c = (tier: Tier): DataCtx => ({ now: NOW, tier, setting: "duty", members: team(tier), rules: [{ ...rule, _v: 3 }], requests: [ask(RULE_KIND, { ruleId: "NR-5", version: 1, retire: false }, "owen", { subject: "NR-5" })], counts, decisions: [], decisionsNext: null });
    const a = incidentsData(P("jordan", "admin"), c("standard"))!; expect(a.rules.map((r) => [r.id, r._v, r.status, r.editors])).toEqual([["NR-0", 0, "In force", []], ["NR-5", 3, "Waiting for confirmation", ["Owen Hart"]]]); expect(a.rules[1].request).toMatchObject({ title: "Notification rule NR-5, version 1", block: null, mine: false, what: { kind: "rule", ruleId: "NR-5", retire: false } }); expect(a.breach).toMatchObject({ as: "privacy_officer", deciders: [{ id: "dpo" }], nobody: false }); expect(a.rules[0].can).toMatchObject({ edit: null, retire: null, submit: expect.stringMatching(/Nothing changed/), discard: expect.stringMatching(/no draft/) });
    const o = incidentsData(P("owen", "owner"), c("regulated"))!; expect(o.rules[1].request).toMatchObject({ mine: true, block: expect.stringMatching(/You wrote/) }); expect(o.rules[0].can.retire).toMatch(/needs a Compliance Lead/); expect(o.closers).toBe("a Compliance Lead or a Process Owner"); expect(incidentsData(P("jordan", "admin"), c("regulated"))!.rules[1].request!.block).toMatch(/Only a Compliance Lead/);
    for (const p of [P("ana", "analyst"), P("dpo", "employee"), P("eve", "auditor")]) expect(incidentsData(p, c("standard"))).toBeNull(); expect(guardBody("GET ws/data/incidents", a).hits).toEqual([]);
  });
});
