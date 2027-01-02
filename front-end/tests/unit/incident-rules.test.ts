import { describe, expect, it } from "vitest";
import rolesJson from "@/data/roles.json";
import { compileWhere, type Where } from "@/server/ws/fields";
import { INTERNAL_ROLES, INCIDENT_STATUSES, LEGACY_CLOSED_TEXT, LIMITS, MOVES, asIncident, assessBlock, assessmentInputBlock, assessmentOpen, awareBlock, closedByText, followUpBlock, handleBlock, incPathFor, incidentScope, isFinal, isHandler, isManager, linkBlock, manageBlock, mergeBlock,
  namePeopleBlock, namedPersonBlock, nextChildNo, notIncidentBlock, noteBlock, noteInputBlock, opensIncidents, pastBlock, personalDataBlock, personalDataText, reportBlock, reportInputBlock, reportsWaitingBlock, restrictBlock, seesIncident, setLeadBlock, transitionBlock, triageGaps, unrestrictBlock, seesDecision, detailsInputBlock, unlinkBlock,
  type Incident, type IncidentStatus, type Person } from "@/lib/incidents";
import { ruleEditBlock } from "@/lib/incidentRules";

/* Incidents: old rows, who sees and does what, and the states (docs/security/SOD_MATRIX.md section 41). Synthetic people only. */
const NOW = Date.UTC(2027, 0, 10, 12); const H = 3600_000; const WHY = "Agreed in the morning call";
const P = (id: string, role: string): Person => ({ id, role });
const admin = P("jordan", "admin"), casey = P("casey", "admin2"), owner = P("owen", "owner"), analyst = P("ana", "analyst"), member = P("priya", "employee"), billing = P("robin", "billing");
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: "Lost laptop", status: "Triage", reporterId: "priya", reporter: "Priya Nair", reportedAt: NOW - 5 * H, noticedAt: NOW - 6 * H, awareAt: NOW - 6 * H }), ...o });
const ready = { severity: "High", type: "Lost or stolen device", leadId: "ana", lead: "Ana" } as const;

describe("old rows of the incident clock", () => {
  const old = { id: "INC-2", summary: "Mail sent to the wrong list", startedAt: NOW - 50 * H, started: "x", startedBy: "Owen Hart", startedById: "owen", deadline: NOW - 2 * H };
  it("an open one is being investigated, its starter reported it, and the deadlines count from its start", () => {
    expect(asIncident(old)).toMatchObject({ id: "INC-2", title: "Mail sent to the wrong list", status: "Investigating", reporterId: "owen", reporter: "Owen Hart", reportedAt: NOW - 50 * H, awareAt: NOW - 50 * H, personalData: "unknown", severity: null, type: null, leadId: null, restricted: false, accessIds: [],
      legacy: true, legacyDeadline: NOW - 2 * H, nextDueAt: NOW - 2 * H, needsDecision: true, closedAt: null });
  });
  it("a closed one never claims a second person, a decision or an answer about personal data", () => {
    const x = asIncident({ ...old, closedAt: NOW - H, closedBy: "Owen Hart", outcome: "Customers were told" });
    expect(x).toMatchObject({ status: "Closed", closedBy: "Owen Hart", closedById: null, outcome: "Customers were told", outcomeKind: null, nextDueAt: null, needsDecision: false });
    expect(personalDataText(x)).toBe("Not recorded"); expect(personalDataText(asIncident(old))).toBe("Not known yet"); expect(closedByText(x)).toBe(LEGACY_CLOSED_TEXT); expect(closedByText(inc({ status: "Closed", closedById: "casey" }))).toBeNull();
  });
  it("a closing time the previous release writes on an open new row does not close it; unknown values are not taken over", () => {
    expect(asIncident({ id: "INC-3", title: "T", status: "Contained", closedAt: NOW, closedBy: "X", outcome: "done", restricted: "true", severity: "Huge", type: 3, personalData: "maybe", accessIds: ["a", 3, ""] }))
      .toMatchObject({ status: "Contained", closedAt: null, closedBy: null, outcome: "", restricted: true, severity: null, type: null, personalData: "unknown", accessIds: ["a"] });
    expect(asIncident({})).toMatchObject({ title: "Incident", status: "Investigating", reporterId: "" });
  });
  it("normalising twice changes nothing", () => { const x = asIncident(old); expect(asIncident(x as unknown as Record<string, unknown>)).toEqual(x); expect(nextChildNo([{ id: "INC-7.e2" }, { id: "INC-7.e11" }])).toBe(12); });
});

describe("who sees an incident", () => {
  // role -> open, named on an open one, restricted, named on a restricted one, leads a restricted one
  const MATRIX: Record<string, [boolean, boolean, boolean, boolean, boolean]> = {
    admin: [true, true, true, true, true], admin2: [true, true, true, true, true], owner: [true, true, false, true, true], owner2: [true, true, false, true, true], analyst: [false, true, false, true, true], employee: [false, true, false, true, true], billing: [false, true, false, true, true],
    auditor: [false, false, false, false, false], vendor: [false, false, false, false, false], viewer: [false, false, false, false, false], super: [false, false, false, false, false], support: [false, false, false, false, false], "": [false, false, false, false, false],
  };
  const cases = [inc(), inc({ accessIds: ["me"] }), inc({ restricted: true }), inc({ restricted: true, accessIds: ["me"] }), inc({ restricted: true, leadId: "me" })];
  it.each(Object.entries(MATRIX))("%s", (role, want) => {
    const p = P("me", role); expect(cases.map((x) => seesIncident(p, x))).toEqual(want);
    const w = incidentScope(p); // the list's filter gives the same answer
    expect(cases.map((x) => !!w && compileWhere("incident", w as Where, 1).test(x as unknown as Record<string, unknown>, x.id))).toEqual(want);
    expect(seesIncident({ id: "", role }, inc({ leadId: "", accessIds: [""] }))).toBe(["admin", "admin2", "owner", "owner2"].includes(role)); // an empty id names nobody
  });
  it("a breach decision: whoever sees its incident; once the incident is gone, Company Admins only", () => {
    const roles = ["admin", "admin2", "owner", "analyst", "employee", "billing", "auditor", "vendor", "viewer", "super", ""]; expect(roles.filter((r) => seesDecision(P("me", r), null))).toEqual(["admin", "admin2"]); for (const r of roles) for (const x of cases) expect(seesDecision(P("me", r), x), r).toBe(seesIncident(P("me", r), x));
  });
  it("covers every role of the company, and the module opens for the roles the rules say", () => {
    const R = rolesJson as unknown as { ROLES: { id: string; spaces: string[] }[]; ROLE_MODS: Record<string, { ws?: string[] | "*" }> };
    for (const r of R.ROLES) { expect(r.id.replace("super2", "super") in MATRIX, r.id).toBe(true); const m = R.ROLE_MODS[r.id]?.ws; expect(m === "*" || !!m?.includes("incidents"), r.id).toBe(opensIncidents(r.id)); }
  });
  it("the reporter has only the receipt, and each role its own page", () => {
    expect(seesIncident(member, inc())).toBe(false); expect(incPathFor("owner2", "INC-7")).toBe("/ws/incidents/INC-7"); expect(incPathFor("employee", "INC-7")).toBe("/ws/work/INC-7");
  });
});

describe("details and links", () => {
  it("only the fields sent change, and an action of the review keeps its link", () => {
    expect(detailsInputBlock({ severity: "High" })).toBeNull(); expect(detailsInputBlock({})).toMatch(/Nothing/); expect(detailsInputBlock({ title: "x" })).toMatch(/title/); expect(detailsInputBlock({ description: "short" })).toMatch(/What happened/); expect(detailsInputBlock({ severity: "Huge" })).toMatch(/severity/); expect(detailsInputBlock({ type: null })).toMatch(/type/);
    const k = { kind: "issue" as const, id: "R-1", name: "Fix", at: 1, byId: "ana" }; const x = inc({ links: [k, { ...k, id: "R-2", action: true }] }); expect(unlinkBlock(owner, x, { kind: "issue", id: "R-1" })).toBeNull(); expect(unlinkBlock(owner, x, { kind: "issue", id: "R-2" })).toMatch(/came from the review/); expect(unlinkBlock(owner, x, { kind: "risk", id: "R-1" })).toMatch(/not linked/); expect(unlinkBlock(member, x, { kind: "issue", id: "R-1" })).toMatch(/Only/);
  });
});

describe("who does what", () => {
  const led = inc({ leadId: "ana", accessIds: ["priya"] });
  it("managers, handlers and named people", () => {
    expect([admin, owner, analyst, member, billing].map((p) => isManager(p, led))).toEqual([true, true, false, false, false]); expect([admin, owner, analyst, member, billing].map((p) => isHandler(p, led))).toEqual([true, true, true, false, false]);
    expect(manageBlock(analyst, led)).toMatch(/Company Admin or a Process Owner/); expect(handleBlock(member, led)).toMatch(/lead/); expect(noteBlock(member, led)).toBeNull(); expect(assessBlock(member, led)).toBeNull(); expect(noteBlock(billing, led)).toMatch(/can see/);
    expect(isManager(owner, inc({ restricted: true }))).toBe(false); expect(isManager(owner, inc({ restricted: true, accessIds: ["owen"] }))).toBe(true);
  });
  it("nothing changes once it ended or while a request to close waits", () => {
    for (const s of ["Closed", "Merged", "Not an incident"] as const) for (const f of [noteBlock, handleBlock, manageBlock, assessBlock, restrictBlock, namePeopleBlock]) expect(f(admin, inc({ status: s }))).toMatch(/no longer changes/);
    for (const f of [noteBlock, handleBlock, manageBlock, assessBlock, restrictBlock, namePeopleBlock]) expect(f(admin, inc(), { closing: true })).toMatch(/waiting for a decision/);
    expect(followUpBlock(admin, inc({ status: "Closed" }))).toBeNull(); expect(followUpBlock(admin, inc())).toMatch(/still open/); expect(followUpBlock(billing, inc({ status: "Closed" }))).toMatch(/can see/);
  });
  it("restricting: the lead or a Company Admin; lifting it: a Company Admin with a reason", () => {
    expect([admin, analyst, owner, member].map((p) => restrictBlock(p, led) === null)).toEqual([true, true, false, false]); const r = { ...led, restricted: true }; expect(restrictBlock(admin, r)).toMatch(/already/);
    expect(unrestrictBlock(admin, r, WHY)).toBeNull(); expect(unrestrictBlock(admin, r, "no")).toMatch(/at least 10/); expect(unrestrictBlock(analyst, r, WHY)).toMatch(/Only a Company Admin/); expect(unrestrictBlock(admin, led, WHY)).toMatch(/not restricted/);
  });
  it("naming people: handlers; on a restricted one its lead or a Company Admin; never an outsider", () => {
    expect(namePeopleBlock(owner, led)).toBeNull(); const r = { ...led, restricted: true, accessIds: ["owen"] }; expect(namePeopleBlock(owner, r)).toMatch(/restricted/); expect(namePeopleBlock(analyst, r)).toBeNull(); expect(namePeopleBlock(casey, r)).toBeNull(); expect(namePeopleBlock(member, led)).toMatch(/lead/);
    for (const role of ["auditor", "vendor", "viewer"]) expect(namedPersonBlock({ id: "x", name: "Lee", role, active: true })).toMatch(/never see incidents/);
    for (const role of INTERNAL_ROLES) expect(namedPersonBlock({ id: "x", name: "Lee", role, active: true }, led)).toBeNull();
    expect(namedPersonBlock({ id: "x", name: "Lee", role: "employee", active: false })).toMatch(/active member/); expect(namedPersonBlock(null)).toMatch(/active member/); expect(namedPersonBlock({ id: "ana", name: "Ana", role: "analyst", active: true }, led)).toMatch(/already named/);
  });
  it("the lead: set by a manager, one of four roles, and never somebody who decided the breach", () => {
    const m = (role: string, id = "new", active = true) => ({ id, name: "Sam", role, active });
    for (const role of ["admin", "owner", "analyst", "employee"]) expect(setLeadBlock(owner, led, m(role))).toBeNull(); for (const role of ["billing", "auditor", "vendor", "viewer"]) expect(setLeadBlock(owner, led, m(role))).toMatch(/cannot lead/);
    expect(setLeadBlock(analyst, led, m("employee"))).toMatch(/Only a Company Admin/); expect(setLeadBlock(owner, led, m("analyst", "ana"))).toMatch(/already leads/); expect(setLeadBlock(owner, led, m("admin", "x", false))).toMatch(/active member/);
    expect(setLeadBlock(owner, led, m("admin", "casey"), { deciderIds: ["casey"] })).toMatch(/decided whether/);
  });
  it("links: known kinds, once each, and the rules page for managers", () => {
    expect(linkBlock(analyst, led, { kind: "risk", id: "RK-1" })).toBeNull(); expect(linkBlock(analyst, led, { kind: "policy", id: "P-1" })).toMatch(/Choose a record/); expect(linkBlock(analyst, { ...led, links: [{ kind: "risk", id: "RK-1", name: "x", at: 1, byId: "a" }] }, { kind: "risk", id: "RK-1" })).toMatch(/already linked/);
    expect(linkBlock(analyst, { ...led, links: Array.from({ length: 50 }, (_, i) => ({ kind: "risk" as const, id: `RK-${i + 10}`, name: "x", at: 1, byId: "a" })) }, { kind: "risk", id: "RK-1" })).toMatch(/At most 50/); expect(ruleEditBlock("owner2")).toBeNull(); expect(ruleEditBlock("analyst")).toMatch(/Only/);
  });
});

describe("what people type", () => {
  const ok = { title: "Lost laptop", description: "Left on the train this morning", noticedAt: NOW - H, personalData: "unknown", restricted: false };
  it("a report", () => {
    expect(reportInputBlock(ok, NOW)).toBeNull();
    for (const [f, re] of [[{ title: " " }, /title is required/], [{ title: "x".repeat(161) }, /160 characters at most/], [{ description: "short" }, /at least 10/], [{ description: "x".repeat(4001) }, /4000/], [{ noticedAt: NOW + 1 }, /future/], [{ noticedAt: "today" }, /valid date/], [{ noticedAt: 5 }, /valid date/], [{ personalData: "maybe" }, /personal data/], [{ restricted: undefined }, /confidential/]] as const) expect(reportInputBlock({ ...ok, ...f }, NOW), JSON.stringify(f).slice(0, 40)).toMatch(re);
    for (const r of INTERNAL_ROLES) expect(reportBlock(r)).toBeNull(); for (const r of ["auditor", "vendor", "viewer", "support"]) expect(reportBlock(r)).toMatch(/work in the company/); expect(reportsWaitingBlock(19)).toBeNull(); expect(reportsWaitingBlock(20)).toMatch(/20 reports/);
  });
  it("notes, assessments and times", () => {
    expect(noteInputBlock({ text: "x" }, NOW)).toBeNull(); expect(noteInputBlock({ text: "" }, NOW)).toMatch(/required/); expect(noteInputBlock({ text: "x".repeat(2001) }, NOW)).toMatch(/2000/); expect(noteInputBlock({ text: "x", occurredAt: NOW + 1 }, NOW)).toMatch(/future/);
    expect(assessmentInputBlock({ dataKinds: "Names", measures: "" })).toBeNull(); expect(assessmentInputBlock({ people: "x".repeat(LIMITS.assessment.max + 1) })).toMatch(/2000/); expect(assessmentInputBlock({ other: "x" })).toMatch(/Unknown/); expect(assessmentInputBlock({ people: 3 })).toMatch(/enter text/);
    expect(pastBlock("It", NOW - 2, NOW, { at: NOW - 1, what: "the start" })).toBe("It cannot be before the start."); expect(pastBlock("It", NaN, NOW)).toMatch(/valid/);
  });
});

describe("when the company became aware, and personal data", () => {
  const led = inc({ leadId: "jordan" });
  it("earlier: any handler; later: a manager who does not lead it; always a reason, never the future or after a notice was sent", () => {
    const at = led.awareAt; expect(awareBlock(admin, led, at - H, WHY, NOW)).toBeNull(); expect(awareBlock(admin, led, at + H, WHY, NOW)).toMatch(/lead cannot set it/); expect(awareBlock(owner, led, at + H, WHY, NOW)).toBeNull();
    expect(awareBlock(owner, led, at + H, "", NOW)).toMatch(/reason/); expect(awareBlock(owner, led, NOW + 1, WHY, NOW)).toMatch(/future/); expect(awareBlock(owner, led, at, WHY, NOW)).toMatch(/already/); expect(awareBlock(member, led, at - H, WHY, NOW)).toMatch(/Only/);
    expect(awareBlock(owner, led, at + 3 * H, WHY, NOW, { sentAt: [at + 2 * H] })).toMatch(/already sent/); expect(awareBlock(analyst, { ...led, leadId: "ana" }, at + H, WHY, NOW)).toMatch(/lead cannot/); expect(awareBlock(owner, led, at - H, WHY, NOW, { closing: true })).toMatch(/waiting/);
  });
  it("personal data: yes by a handler, no only early by a manager with a reason", () => {
    const u = inc({ leadId: "ana" }); expect(personalDataBlock(analyst, u, "yes", "")).toBeNull(); const inv = { ...u, status: "Investigating" as const };
    expect(personalDataBlock(analyst, inv, "yes", "")).toMatch(/reason/); expect(personalDataBlock(analyst, inv, "yes", WHY)).toBeNull(); expect(personalDataBlock(owner, u, "no", WHY)).toBeNull(); expect(personalDataBlock(owner, u, "no", "")).toMatch(/reason/); expect(personalDataBlock(analyst, u, "no", WHY)).toMatch(/Only a Company Admin/);
    expect(personalDataBlock(admin, inv, "no", WHY)).toMatch(/Only the breach decision/); expect(personalDataBlock(admin, { ...u, personalData: "yes" }, "no", WHY)).toMatch(/Only the breach decision/); expect(personalDataBlock(admin, u, "no", WHY, { decided: true })).toMatch(/Only the breach decision/);
    expect(personalDataBlock(admin, { ...inv, personalData: "no" }, "yes", "")).toMatch(/reason/); expect(personalDataBlock(admin, { ...inv, personalData: "no" }, "yes", WHY)).toBeNull(); // a wrong "no" can be put right
    expect(personalDataBlock(admin, { ...u, personalData: "yes" }, "unknown", WHY)).toMatch(/cannot go back/); expect(personalDataBlock(admin, { ...u, personalData: "yes" }, "yes", WHY)).toMatch(/already/); expect(personalDataBlock(admin, u, "x", WHY)).toMatch(/Choose/);
  });
  it("the breach assessment is open from Triage, unless no personal data was involved", () => {
    expect(INCIDENT_STATUSES.map((status) => assessmentOpen({ status, personalData: "unknown" }))).toEqual([false, true, true, true, true, true, false, false, false]); expect(assessmentOpen({ status: "Triage", personalData: "no" })).toBe(false); expect(assessBlock(admin, inc({ personalData: "no" }))).toMatch(/nothing to assess/); expect(assessBlock(admin, inc({ status: "Reported" }))).toMatch(/triage/);
  });
});

describe("states", () => {
  const ALLOWED = ["Reported>Triage", "Triage>Investigating", "Investigating>Contained", "Contained>Recovered", "Recovered>In review", "Contained>Investigating", "Recovered>Investigating", "In review>Investigating"];
  it("every pair of states: only the moves of the table, for a manager and for the lead", () => {
    for (const from of INCIDENT_STATUSES) for (const to of INCIDENT_STATUSES) {
      const x = inc({ ...ready, status: from }); const key = `${from}>${to}`; const ok = ALLOWED.includes(key);
      expect(transitionBlock(owner, x, to, WHY) === null, key).toBe(ok); expect(transitionBlock(analyst, x, to, WHY) === null, `lead ${key}`).toBe(ok && key !== "Reported>Triage");
      for (const p of [member, billing, P("x", "auditor")]) expect(transitionBlock(p, x, to, WHY), key).not.toBeNull(); expect(transitionBlock(owner, x, to, WHY, { closing: true }), key).not.toBeNull();
    }
    expect(MOVES.flatMap((m) => m.from.map((f) => `${f}>${m.to}`)).sort()).toEqual([...ALLOWED].sort());
  });
  it("triage ends with a severity, a type and a lead; some moves need a note", () => {
    expect(triageGaps(inc())).toEqual(["a severity", "a type", "a lead"]); expect(transitionBlock(owner, inc(), "Investigating")).toBe("Set a severity, a type and a lead first."); expect(transitionBlock(owner, inc({ ...ready, type: null }), "Investigating")).toBe("Set a type first.");
    for (const [from, to] of [["Investigating", "Contained"], ["Contained", "Recovered"], ["In review", "Investigating"]] as [IncidentStatus, string][]) { const x = inc({ ...ready, status: from }); expect(transitionBlock(analyst, x, to)).toBeNull(); expect(transitionBlock(analyst, x, to, "")).toMatch(/required/); expect(transitionBlock(analyst, x, to, "short")).toMatch(/at least 10/); }
    expect(transitionBlock(analyst, inc({ ...ready, status: "Recovered" }), "In review", "")).toBeNull();
  });
  it("not an incident: early, one manager, a reason; never with personal data, a decision or a sent notice", () => {
    expect(notIncidentBlock(owner, inc(), WHY)).toBeNull(); expect(notIncidentBlock(owner, inc({ status: "Reported" }), WHY)).toBeNull(); expect(notIncidentBlock(owner, inc(), "")).toMatch(/reason/); expect(notIncidentBlock(analyst, inc({ leadId: "ana" }), WHY)).toMatch(/Only/);
    for (const s of INCIDENT_STATUSES.filter((v) => !["Reported", "Triage"].includes(v))) expect(notIncidentBlock(owner, inc({ status: s }), WHY), s).not.toBeNull();
    expect(notIncidentBlock(owner, inc({ personalData: "yes" }), WHY)).toMatch(/Personal data/); expect(notIncidentBlock(owner, inc(), WHY, { decided: true })).toMatch(/decision/); expect(notIncidentBlock(owner, inc(), WHY, { sent: true })).toMatch(/sent/);
  });
  it("merging: into another open incident the person sees, and nothing is lost", () => {
    const into = inc({ id: "INC-4", status: "Investigating" }); expect(mergeBlock(owner, inc(), into, WHY)).toBeNull(); expect(mergeBlock(owner, inc(), undefined, undefined)).toBeNull();
    expect(mergeBlock(owner, inc(), null, WHY)).toMatch(/you can see/); expect(mergeBlock(owner, inc(), { ...into, restricted: true }, WHY)).toMatch(/you can see/); expect(mergeBlock(owner, inc(), inc(), WHY)).toMatch(/another incident/); expect(mergeBlock(owner, inc(), { ...into, status: "Closed" }, WHY)).toMatch(/no longer open/); expect(mergeBlock(owner, inc(), into, WHY, { intoClosing: true })).toMatch(/waiting to be closed/);
    expect(mergeBlock(owner, inc(), into, "")).toMatch(/reason/); expect(mergeBlock(owner, inc(), into, WHY, { decided: true })).toMatch(/decision/); expect(mergeBlock(owner, inc(), into, WHY, { sent: true })).toMatch(/sent/); expect(mergeBlock(analyst, inc({ leadId: "ana" }), into, WHY)).toMatch(/Only/);
    expect(mergeBlock(owner, inc({ personalData: "yes" }), { ...into, personalData: "no" }, WHY)).toMatch(/says it was not/); expect(mergeBlock(owner, inc({ personalData: "yes" }), { ...into, personalData: "yes" }, WHY)).toBeNull();
    for (const s of INCIDENT_STATUSES) expect(mergeBlock(owner, inc({ status: s }), into, WHY) === null, s).toBe(["Reported", "Triage", "Investigating"].includes(s)); expect(INCIDENT_STATUSES.filter(isFinal)).toEqual(["Closed", "Merged", "Not an incident"]);
  });
});
