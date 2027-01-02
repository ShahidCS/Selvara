import { describe, expect, it } from "vitest";
import { dutiesOf } from "@/lib/duties";
import type { DutyMember } from "@/lib/incidentDecision";
import { BREACH_KIND, CLOSE_KIND, RULE_KIND } from "@/lib/incidentKinds";
import { DAY, HOUR } from "@/lib/incidentRules";
import { asIncident, type Incident, type IncidentDecision, type IncidentNotice } from "@/lib/incidents";
import { askedAgain, incidentWork, requestHidden, type IncidentFacts, type IncidentWorkCtx } from "@/lib/incidentWork";

/* Incidents in My Work: which tasks a person gets and which requests they are shown (SOD_MATRIX section 41). Synthetic people only. */
const NOW = Date.UTC(2027, 0, 10, 12);
const D = (id: string, role: string, extra: string[] = []): DutyMember => ({ id, name: id, role, duties: dutiesOf(role, extra, "standard").effective, active: true });
const jordan = D("jordan", "admin"), owen = D("owen", "owner"), ana = D("ana", "analyst"), pia = D("pia", "employee", ["privacy_officer"]), emp = D("emp", "employee"), eve = D("eve", "auditor"), vic = D("vic", "viewer");
const all = [jordan, owen, ana, pia, emp, eve, vic];
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: "Lost laptop", status: "Investigating", severity: "Medium", type: "Other", leadId: "ana", lead: "Ana", reporterId: "emp", reporter: "Emp", reportedAt: NOW - 5 * HOUR, awareAt: NOW - 5 * HOUR, personalData: "yes", accessIds: ["pia"] }), ...o });
const note = (o: Partial<IncidentNotice> = {}): IncidentNotice => ({ id: "INC-7.n1", incidentId: "INC-7", recipient: "authority", name: "Authority notice", hours: 72, source: "Example", dueAt: NOW + 3 * DAY, status: "Due", byData: true, createdAt: NOW, notified: {}, sends: [], ...o });
const dec: IncidentDecision = { id: "INC-7.d1", incidentId: "INC-7", at: NOW - HOUR, deciderId: "pia", decider: "Pia", as: "privacy_officer", setting: "duty", outcome: { breach: true, authority: true, people: false, customers: false }, reasons: "Synthetic reasons for the test", severity: "Medium", type: "Other", awareAt: NOW - 5 * HOUR };
const facts = (o: Partial<IncidentFacts> = {}): IncidentFacts => ({ notices: [], decisions: [], closing: false, pendingDecision: false, ...o });
const ctx: IncidentWorkCtx = { now: NOW, tier: "standard", setting: "duty", members: all, day: (ms) => new Date(ms).toISOString().slice(0, 10) };
const tasks = (x: Incident, f: IncidentFacts, c = ctx) => Object.fromEntries(all.map((m) => [m.id, incidentWork(m, x, f, c).map((t) => t.kind)]).filter(([, k]) => k.length));

describe("the tasks of an incident", () => {
  it("a report waits for a manager who sees it: a restricted one only for Company Admins", () => {
    const x = inc({ status: "Reported", leadId: null, lead: null, accessIds: [] });
    expect(tasks(x, facts())).toEqual({ jordan: ["incident-triage"], owen: ["incident-triage"] });
    expect(tasks({ ...x, restricted: true }, facts())).toEqual({ jordan: ["incident-triage"] });
  });
  it("a report with personal data has its first deadline on the triage task, and a due notice beside it; the decision waits for the triage", () => {
    const x = inc({ status: "Reported", personalData: "yes", leadId: null, lead: null, accessIds: [] }); const f = facts({ notices: [note({ status: "Waiting for decision", dueAt: NOW + 2 * DAY }), note({ id: "INC-7.n2", dueAt: NOW + DAY })] });
    expect(tasks(x, facts({ notices: [f.notices[0]] }))).toEqual({ jordan: ["incident-triage"], owen: ["incident-triage"] }); expect(tasks(x, f)).toEqual({ jordan: ["incident-triage", "incident-notice"], owen: ["incident-triage", "incident-notice"] });
    expect(incidentWork(all.find((m) => m.id === "jordan")!, x, f, ctx)[0]).toMatchObject({ due: ctx.day(NOW + DAY), detail: expect.stringContaining("First deadline: ") }); expect(incidentWork(all.find((m) => m.id === "jordan")!, x, facts(), ctx)[0]).toMatchObject({ due: null, detail: expect.not.stringContaining("deadline") });
  });
  it("the lead has the next step, the person who may decide the breach has the decision, and the lead never has it", () => {
    expect(tasks(inc(), facts())).toEqual({ ana: ["incident"], pia: ["incident-decision"] });
    expect(tasks(inc({ leadId: "pia", ledIds: ["pia"] }), facts())).toEqual({ pia: ["incident"], jordan: ["incident-decision"] }); // no other Privacy Officer or Compliance Lead: a Company Admin
    expect(tasks(inc({ ledIds: ["ana", "pia"] }), facts())).toEqual({ ana: ["incident"], jordan: ["incident-decision"] }); // somebody who led it once decides nothing either
    expect(tasks(inc(), facts(), { ...ctx, setting: "admin" })).toEqual({ ana: ["incident"], jordan: ["incident-decision"] });
  });
  it("the decision has the day of the earliest deadline that runs, and is asked again only after the one in force", () => {
    const [t] = incidentWork(pia, inc(), facts({ notices: [note({ status: "Waiting for decision" }), note({ id: "INC-7.n2", status: "Waiting for decision", dueAt: NOW + DAY })] }), ctx);
    expect(t).toMatchObject({ kind: "incident-decision", decision: true, due: "2027-01-11", path: "/ws/work/INC-7", title: "Decide whether INC-7 Lost laptop is a personal data breach" });
    expect(tasks(inc(), facts({ decisions: [dec] }))).toEqual({ ana: ["incident"] });
    expect(tasks(inc(), facts({ decisions: [dec], asked: true }))).toEqual({ ana: ["incident"], pia: ["incident-decision"] });
    expect(askedAgain([{ code: "decision.asked", at: NOW }], [dec])).toBe(true); expect(askedAgain([{ code: "decision.asked", at: NOW - 2 * HOUR }, { code: "note", at: NOW }], [dec])).toBe(false); expect(askedAgain([{ code: "decision.asked", at: NOW }], [])).toBe(false);
  });
  it("a notice that is due is always with the lead; with the managers when it is late, close, or nobody leads", () => {
    const f = (o: Partial<IncidentNotice> = {}) => facts({ decisions: [dec], notices: [note(o)] });
    expect(tasks(inc(), f())).toEqual({ ana: ["incident", "incident-notice"] });
    for (const dueAt of [NOW - 1, NOW + DAY]) expect(tasks(inc(), f({ dueAt }))).toEqual({ jordan: ["incident-notice"], owen: ["incident-notice"], ana: ["incident", "incident-notice"] });
    expect(tasks(inc({ leadId: null, lead: null }), f())).toEqual({ jordan: ["incident", "incident-notice"], owen: ["incident", "incident-notice"] });
    for (const status of ["Waiting for decision", "Sent", "Not needed"] as const) expect(tasks(inc(), f({ status }))).toEqual({ ana: ["incident"] });
    expect(tasks(inc(), f({ dueAt: null }))).toEqual({ ana: ["incident", "incident-notice"] });
  });
  it("nothing while a request to close it waits, once it ended, or for somebody who does not see it", () => {
    const late = [note({ dueAt: NOW - 1 })];
    expect(tasks(inc(), facts({ notices: late, closing: true }))).toEqual({});
    for (const status of ["Closed", "Merged", "Not an incident"] as const) expect(tasks(inc({ status }), facts({ notices: late }))).toEqual({});
    expect(tasks(inc({ restricted: true, accessIds: [] }), facts({ notices: late, decisions: [dec] }))).toEqual({ jordan: ["incident-notice"], ana: ["incident", "incident-notice"] });
    expect(tasks(inc(), facts({ pendingDecision: true }))).toEqual({ ana: ["incident"] }); // it waits for its confirmation
    for (const m of [eve, vic]) expect(incidentWork(m, inc({ accessIds: [m.id], leadId: m.id }), facts({ notices: late }), ctx)).toEqual([]);
  });
});

describe("who is shown a request", () => {
  const shown = (kind: string, by: string, x: Incident | null, tier: "standard" | "regulated" = "standard") => all.filter((m) => requestHidden(m, { kind, requestedBy: by }, { x }, tier) === null).map((m) => m.id);
  it("closing: who sees it, did not ask and never led it", () => {
    expect(shown(CLOSE_KIND, "ana", inc({ status: "In review" }))).toEqual(["jordan", "owen"]);
    expect(shown(CLOSE_KIND, "jordan", inc({ status: "In review" }))).toEqual(["owen"]);
    expect(shown(CLOSE_KIND, "ana", inc({ status: "In review", ledIds: ["owen"] }))).toEqual(["jordan"]);
    expect(shown(CLOSE_KIND, "ana", inc({ status: "In review", restricted: true }))).toEqual(["jordan"]);
    expect(shown(CLOSE_KIND, "ana", null)).toEqual([]);
  });
  it("confirming a breach decision: another Company Admin; a rule: a Company Admin who wrote nothing in it", () => {
    expect(shown(BREACH_KIND, "pia", inc())).toEqual(["jordan"]); expect(shown(BREACH_KIND, "jordan", inc())).toEqual([]); expect(shown(BREACH_KIND, "pia", inc({ ledIds: ["jordan"] }))).toEqual([]);
    const rule = (editors: string[]) => all.filter((m) => requestHidden(m, { kind: RULE_KIND, requestedBy: "owen" }, { rule: { editors } }, "standard") === null).map((m) => m.id);
    expect(rule(["owen"])).toEqual(["jordan"]); expect(rule(["owen", "jordan"])).toEqual([]);
    expect(requestHidden(jordan, { kind: RULE_KIND, requestedBy: "owen" }, {}, "standard")).toBeTruthy(); expect(requestHidden(jordan, { kind: "incident.other", requestedBy: "owen" }, { x: inc() }, "standard")).toBeTruthy();
  });
});
