import { describe, expect, it } from "vitest";
import { asIncident, everLed, setLeadBlock, withLead, withMerged, withStatus, type Incident, type IncidentDecision, type Person } from "@/lib/incidents";
import { AS_LABEL, BREACH_SETTING, BREACH_SETTINGS, NO_ADMIN_DECIDER, NO_BREACH_DECIDER, NO_CONFIRMER, askAgainBlock, breachDeciders, breachForbid, breachSettingOf, confirmBlock, currentDecision, decideBlock, decidersText, decidersToName, decisionInputBlock, decisionMissing, deciderIdsOf, outcomeInputBlock, proposeDecision, recordDecision, outcomeText, type BreachSetting, type DutyMember } from "@/lib/incidentDecision";
import { deciderBase, decidesByDuty, dutiesOf, dutyNeedsSecondAdmin, isProgrammeKind } from "@/lib/duties";
import { changeOf, settingDef, settingOf, tierDefault, type Tier } from "@/lib/governance";
import { approvalNeedsStepUp } from "@/lib/privilegedRequests";

/* Incidents: who decides whether it is a personal data breach (owner decisions O2, O6 and O7; SOD_MATRIX section 41). Synthetic people only. */
const m = (id: string, role: string, tier: Tier, extra: string[] = [], active = true): DutyMember => ({ id, name: id[0].toUpperCase() + id.slice(1), role, duties: dutiesOf(role, extra, tier).effective, active });
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: "T", status: "Investigating", reportedAt: 1, awareAt: 1 }), ...o }); const P = (x: DutyMember): Person => ({ id: x.id, role: x.role });
const ids = (setting: BreachSetting, ms: DutyMember[], leadId: string | null = null) => { const d = breachDeciders(setting, ms, { leadId }); return [d.as, d.deciders.map((x) => x.id), d.confirmers.map((x) => x.id)]; };

describe("the three settings, on both plans", () => {
  for (const tier of ["standard", "regulated"] as const) {
    const jordan = m("jordan", "admin", tier), casey = m("casey", "admin", tier), owen = m("owen", "owner", tier), dpo = m("dpo", "employee", tier, ["privacy_officer"]), cleo = m("cleo", "employee", tier, ["compliance_lead"]), gone = m("gone", "employee", tier, ["privacy_officer"], false), out = m("eve", "auditor", tier, ["privacy_officer"]);
    const all = [jordan, casey, owen, dpo, cleo, gone, out];
    it(`${tier}: by duty, a Privacy Officer decides, with no fallback`, () => { expect(ids("duty", all)).toEqual(["privacy_officer", ["dpo"], []]); expect(breachDeciders("duty", all, { leadId: null }).fallbackWhy).toBeNull(); });
    it(`${tier}: the lead is the only Privacy Officer`, () => {
      const d = breachDeciders("duty", all, { leadId: "dpo" }); expect(d.as).toBe("compliance_lead"); expect(d.fallbackWhy).toBe("The only Privacy Officer leads this incident."); // on Standard every Company Admin is a Compliance Lead by role
      expect(d.deciders.map((x) => x.id)).toEqual(tier === "standard" ? ["jordan", "casey", "cleo"] : ["cleo"]); expect(decideBlock(P(dpo), inc({ leadId: "dpo" }), d)).toMatch(/you lead this incident/);
      expect(ids("duty", [...all, m("dora", "analyst", tier, ["privacy_officer"])], "dpo")).toEqual(["privacy_officer", ["dora"], []]);
    });
    it(`${tier}: no Privacy Officer and no Compliance Lead: another Company Admin, and the record says why`, () => {
      const d = breachDeciders("duty", [jordan, casey, owen, gone, out], { leadId: "casey" });
      if (tier === "standard") expect([d.as, d.fallbackWhy, d.deciders]).toEqual(["compliance_lead", "No active member holds the Privacy Officer duty.", [{ id: "jordan", name: "Jordan" }]]);
      else expect([d.as, d.fallbackWhy, d.deciders]).toEqual(["admin", "No active member holds the Privacy Officer duty. No active member holds the Compliance Lead duty.", [{ id: "jordan", name: "Jordan" }]]);
      expect(decidersText(d)).toContain("Jordan can decide, as "); if (tier === "regulated") expect(breachDeciders("duty", [jordan, casey, cleo], { leadId: "cleo" }).fallbackWhy).toBe("No active member holds the Privacy Officer duty. The only Compliance Lead leads this incident.");
    });
    it(`${tier}: any other Company Admin`, () => { expect(ids("admin", all)).toEqual(["admin", ["jordan", "casey"], []]); expect(ids("admin", all, "jordan")).toEqual(["admin", ["casey"], []]); expect(breachDeciders("admin", [jordan, dpo], { leadId: "jordan" })).toMatchObject({ deciders: [], as: null, nobody: NO_ADMIN_DECIDER }); });
    it(`${tier}: two people: by duty, then another Company Admin confirms`, () => {
      expect(ids("two", all)).toEqual(["privacy_officer", ["dpo"], ["jordan", "casey"]]); expect(ids("two", all, "jordan")).toEqual(["privacy_officer", ["dpo"], ["casey"]]);
      const officer = m("casey", "admin", tier, ["privacy_officer"]); expect(ids("two", [jordan, officer])).toEqual(["privacy_officer", ["casey"], ["jordan", "casey"]]); expect(breachDeciders("two", [officer, owen], { leadId: null })).toMatchObject({ deciders: [], nobody: NO_CONFIRMER }); // the only admin cannot do both
      expect(breachDeciders("two", [jordan, dpo], { leadId: "jordan" }).nobody).toBe(NO_CONFIRMER); expect(ids("two", [jordan, casey]).slice(1)).toEqual([["jordan", "casey"], ["jordan", "casey"]]);
    });
    it(`${tier}: nobody: it says who is missing, and never turns to the lead`, () => { for (const s of BREACH_SETTINGS) for (const ms of [[jordan], [jordan, owen, gone, out]]) { const d = breachDeciders(s, ms, { leadId: "jordan" }); expect(d.deciders, s).toEqual([]); expect(d.nobody, s).toBe(s === "admin" ? NO_ADMIN_DECIDER : NO_BREACH_DECIDER); expect(decidersText(d)).toBe(d.nobody); } });
  }
  it("whoever led it from Investigating on never decides, confirms or approves, also after another lead took over; who led it only in triage may", () => {
    const people = ["standard", "regulated"] as const; const A = { id: "jordan", name: "Jordan" }, B = { id: "ana", name: "Ana" };
    const triage = withLead(withLead(inc({ status: "Triage" }), A), B); expect(triage).toMatchObject({ leadId: "ana", lead: "Ana", ledIds: [] }); expect(everLed(triage)).toEqual(["ana"]);
    const started = withStatus(triage, "Investigating"); expect(started.ledIds).toEqual(["ana"]); const second = withLead(withStatus(started, "Contained"), A); expect(second).toMatchObject({ leadId: "jordan", ledIds: ["ana", "jordan"] });
    const third = withLead(second, { id: "owen", name: "Owen" }); expect(third.ledIds).toEqual(["ana", "jordan", "owen"]); expect(withLead(third, null)).toMatchObject({ leadId: null, lead: null, ledIds: ["ana", "jordan", "owen"] }); expect(asIncident(third as unknown as Record<string, unknown>)).toEqual(third);
    expect(asIncident({ id: "INC-8", title: "T", status: "Recovered", leadId: "ana" }).ledIds).toEqual(["ana"]); expect(asIncident({ id: "INC-2", summary: "Old", startedAt: 5, startedBy: "Owen", startedById: "owen", deadline: 9 })).toMatchObject({ leadId: null, ledIds: [] }); // the starter of an old row is not its lead
    for (const tier of people) {
      const jordan = m("jordan", "admin", tier), casey = m("casey", "admin", tier), dpo = m("dpo", "employee", tier, ["privacy_officer"]), dora = m("dora", "employee", tier, ["privacy_officer"]); const all = [jordan, casey, dpo];
      expect(ids("admin", all), tier).toEqual(["admin", ["jordan", "casey"], []]); expect(breachDeciders("admin", all, third).deciders.map((x) => x.id), tier).toEqual(["casey"]); expect(breachDeciders("two", all, third).confirmers.map((x) => x.id), tier).toEqual(["casey"]);
      const led = withLead(withLead(started, { id: "dpo", name: "Dpo" }), B); const d = breachDeciders("duty", all, led); expect(d.deciders.map((x) => x.id)).not.toContain("dpo"); expect(d.fallbackWhy).toMatch(/^The only Privacy Officer led this incident\./); expect(decideBlock(P(dpo), led, d)).toBe("Segregation of duties: you led this incident, so somebody else decides whether it is a breach.");
      expect(breachDeciders("duty", [...all, dora], withLead(led, { id: "dora", name: "Dora" })).fallbackWhy).toMatch(/^Every Privacy Officer leads or led this incident\./); expect(breachDeciders("admin", [jordan], third)).toMatchObject({ deciders: [], nobody: NO_ADMIN_DECIDER });
      expect(confirmBlock(P(jordan), third, "dpo")).toMatch(/you led this incident/); expect(confirmBlock(P(casey), third, "dpo")).toBeNull();
    }
    expect(breachForbid(third, "dpo")).toEqual(["dpo", "owen", "ana", "jordan"]); expect(withMerged(inc({ leadId: "casey", ledIds: ["casey"] }), third).ledIds).toEqual(["casey", "ana", "jordan", "owen"]);
  });
  it("the setting: duty by default on both plans, any admin allowed on Regulated, an unknown value reads as the strictest", () => {
    const def = settingDef(BREACH_SETTING)!; expect([tierDefault(def, "standard"), tierDefault(def, "regulated"), settingOf(null, BREACH_SETTING)]).toEqual(["duty", "duty", "duty"]); expect(def.kind === "enum" && def.options.map((x) => x.value)).toEqual([...BREACH_SETTINGS]); expect(def.limitReg).toBeUndefined(); expect(def.area).toBe("Incidents");
    expect([changeOf(def, "duty", "two"), changeOf(def, "duty", "admin")]).toEqual(["tighten", "loosen"]); expect(breachSettingOf("x")).toBe("two"); expect(AS_LABEL.privacy_officer).toBe("Privacy Officer");
  });
  it("the confirmation: a Company Admin on both plans, nobody by duty alone, with a fresh confirmation of who they are; the duty needs a second admin", () => {
    for (const tier of ["standard", "regulated"] as const) { expect(deciderBase("admin", dutiesOf("admin", [], tier).effective, tier, "incident.breach", ["admin"])).toBe("admin"); expect(deciderBase("employee", ["compliance_lead"], tier, "incident.breach", ["admin"])).toBe("employee"); expect(decidesByDuty("employee", ["compliance_lead", "privacy_officer"], tier, "incident.breach", ["admin"])).toBe(false); }
    expect(deciderBase("admin", ["workspace_admin"], "regulated", "incident.close", ["admin", "owner"])).toBe("not-eligible"); expect([isProgrammeKind("incident.breach"), isProgrammeKind("incident.close"), isProgrammeKind("incident.rule"), isProgrammeKind("incident.breaches")]).toEqual([false, true, true, true]);
    expect(["incident.close", "incident.breach", "incident.rule"].map(approvalNeedsStepUp)).toEqual([false, true, true]); expect(dutyNeedsSecondAdmin("privacy_officer")).toBe(true);
  });
});

describe("deciding and confirming", () => {
  const jordan = m("jordan", "admin", "standard"), casey = m("casey", "admin", "standard"), dpo = m("dpo", "employee", "standard", ["privacy_officer"]); const d = breachDeciders("two", [jordan, casey, dpo], { leadId: null }); const x = inc();
  const dec = (n: number, o: Partial<IncidentDecision> = {}): IncidentDecision => ({ id: `INC-7.d${n}`, incidentId: "INC-7", at: n, deciderId: "dpo", decider: "Dpo", as: "privacy_officer", setting: "duty", outcome: { breach: true, authority: true, people: false, customers: false }, reasons: "Names and addresses left the company", severity: "High", type: "Other", awareAt: 1, ...o });
  it("who, and when", () => {
    expect(decideBlock(P(dpo), x, d)).toBeNull(); expect(decideBlock(P(jordan), x, d)).toBe("The Privacy Officer decides this: Dpo."); expect(decideBlock(P(dpo), x, d, { pending: true })).toMatch(/second Company Admin/); expect(decideBlock(P(dpo), inc({ status: "Reported" }), d)).toMatch(/triage/); expect(decideBlock(P(dpo), inc({ personalData: "no" }), d)).toMatch(/No personal data/); expect(decideBlock(P(dpo), inc({ status: "Closed" }), d)).toMatch(/no longer changes/);
    expect(decideBlock(P(dpo), x, { ...d, deciders: [], as: null, nobody: NO_CONFIRMER })).toBe(NO_CONFIRMER); expect(decidersToName(d, [jordan, casey, dpo], x)).toEqual(["dpo"]); expect(decidersToName(d, [jordan, casey, dpo], inc({ accessIds: ["dpo"] }))).toEqual([]); expect(decidersToName(breachDeciders("admin", [jordan], { leadId: null }), [jordan], x)).toEqual([]);
  });
  it("the confirmation is never the first decider's, the lead's or somebody's who is no Company Admin", () => {
    expect(confirmBlock(P(jordan), x, "dpo")).toBeNull(); expect(confirmBlock(P(jordan), x, "jordan")).toMatch(/you made this decision/); expect(confirmBlock(P(jordan), inc({ leadId: "jordan" }), "dpo")).toMatch(/you lead/); expect(confirmBlock({ id: "owen", role: "owner" }, x, "dpo")).toMatch(/second Company Admin/); expect(breachForbid(inc({ leadId: "ana" }), "dpo")).toEqual(["dpo", "ana"]); expect(breachForbid(x, "dpo")).toEqual(["dpo"]);
  });
  it("what is decided, with reasons", () => {
    const o = { breach: true, authority: true, people: false, customers: true }; expect(decisionInputBlock(o, "Names and addresses left the company")).toBeNull(); expect(decisionInputBlock(o, "too short")).toMatch(/at least 20/); expect(outcomeInputBlock({ breach: "yes" })).toMatch(/Say whether/); expect(outcomeInputBlock({ breach: true })).toMatch(/who has to be told/); expect(outcomeInputBlock({ ...o, breach: false })).toMatch(/tells nobody/); expect(outcomeInputBlock(null)).toMatch(/Say whether/);
    expect(outcomeText(dec(1).outcome)).toBe("A personal data breach. Tell the authority."); expect(outcomeText({ breach: true, authority: true, people: true, customers: true })).toBe("A personal data breach. Tell the authority, the affected people and customers."); expect(outcomeText({ breach: false, authority: false, people: false, customers: false })).toBe("Not a personal data breach."); expect(outcomeText({ breach: true, authority: false, people: false, customers: false })).toMatch(/Nobody has to be told/);
  });
  it("a stored decision is understood alone: the severity, type and time of awareness it was made on, never the title or the description", () => {
    const y = inc({ title: "Payroll of Grace Lin", description: "Grace Lin told us", severity: "High", type: "Data sent to the wrong person", awareAt: 77 }); const f = proposeDecision(y, d, { id: "dpo", name: "Dpo" }, { breach: true, authority: true, people: false, customers: false }, "  Names and addresses left the company ", 90);
    expect(f).toEqual({ incidentId: "INC-7", at: 90, deciderId: "dpo", decider: "Dpo", as: "privacy_officer", setting: "two", outcome: { breach: true, authority: true, people: false, customers: false }, reasons: "Names and addresses left the company", severity: "High", type: "Data sent to the wrong person", awareAt: 77 }); expect(JSON.stringify(f)).not.toContain("Grace");
    const r = recordDecision(f, [dec(1)], { id: "jordan", name: "Jordan", at: 95, why: "Agreed with the reasons" }); expect(r).toMatchObject({ id: "INC-7.d2", supersedes: "INC-7.d1", confirmedById: "jordan", confirmedAt: 95, severity: "High" }); expect(currentDecision([dec(1), r])).toEqual(r);
    expect(recordDecision({ ...f, setting: "duty" }, [])).not.toHaveProperty("supersedes"); expect(proposeDecision(y, breachDeciders("duty", [jordan, casey], { leadId: null }), { id: "casey", name: "Casey" }, r.outcome, r.reasons, 1).fallbackWhy).toMatch(/No active member/);
    expect(deciderIdsOf([r], "casey")).toEqual(["dpo", "jordan", "casey"]); expect(setLeadBlock(P(casey), y, { ...jordan }, { deciderIds: deciderIdsOf([r]) })).toMatch(/decided whether/);
  });
  it("the last one counts, and one of two people without its confirmation does not", () => {
    const two = dec(3, { setting: "two" }); expect(currentDecision([dec(10), dec(9)])!.id).toBe("INC-7.d10"); expect(currentDecision([dec(1), two])!.id).toBe("INC-7.d1"); expect(currentDecision([dec(1), { ...two, confirmedAt: 4, confirmedById: "jordan" }])!.id).toBe("INC-7.d3"); expect(currentDecision([])).toBeNull();
    expect([decisionMissing(x, []), decisionMissing(x, [dec(1)]), decisionMissing(x, [two]), decisionMissing(inc({ personalData: "no" }), []), decisionMissing(inc({ status: "Closed" }), []), decisionMissing(inc({ status: "Reported" }), [])]).toEqual([true, false, true, false, false, false]);
    expect(askAgainBlock(P(jordan), x, true)).toBeNull(); expect(askAgainBlock(P(jordan), x, false)).toMatch(/no decision yet/); expect(askAgainBlock(P(dpo), x, true)).toMatch(/Only/); expect(askAgainBlock(P(jordan), x, true, { pending: true })).toMatch(/waiting/);
  });
});
