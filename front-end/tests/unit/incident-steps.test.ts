import { describe, expect, it } from "vitest";
import { asIncident, INCIDENT_STATUSES, type Incident, type IncidentDecision, type Person } from "@/lib/incidents";
import { HOUR as H, momentText, noticesFor, recordSend, rulesOf, type Stage } from "@/lib/incidentRules";
import { actionInputBlock, closeAskBlock, closeDecideBlock, closeForbid, closersOf, closingGaps, noCloser, reviewBlock, reviewInputBlock, inTab, incidentKpis, incidentRow, listFacts, nextStep, ownReports, reportState, REPORT_STATE, stepIndex, type Facts } from "@/lib/incidentSteps";
import { EVENT_LABEL, SAY, TELL, auditAction, deadlineMail, eventLabel, incidentMailText, incidentRef, mailOf, reporterText } from "@/lib/incidentTexts";
import { breachTitle, closeTitle, incidentRequestPath, ruleTitle } from "@/lib/incidentKinds";
import { fourEyesPath, FOUR_EYES_DECIDED_IN, SERVER_KINDS } from "@/lib/rulesWs";
import { requestHome, requestPath } from "@/lib/requestPath";
import { applyExportFilter, exportDataset, filterBlock } from "@/lib/exportDatasets";
import { defaultExportRoles } from "@/lib/exportPolicy";
import { AUDITOR_READ_MODS, dutiesOf } from "@/lib/duties";
import type { DutyMember } from "@/lib/incidentDecision";
import { activityDutyAllowed } from "@/lib/activity";

/* Incidents: closing, the next step, lists, the reporter's view and every text (SOD_MATRIX section 41). Synthetic data only. */
const NOW = Date.UTC(2027, 0, 10, 12); const SECRET = "Payroll of Grace Lin"; const P = (id: string, role: string): Person => ({ id, role }); const analyst = P("ana", "analyst");
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: SECRET, status: "In review", severity: "High", type: "Other", leadId: "ana", lead: "Ana Ruiz", reporterId: "priya", reporter: "Priya Nair", reportedAt: NOW - 30 * H, awareAt: NOW - 30 * H, personalData: "yes",
  impact: "Two days of delay", rootCause: "A wrong mailing list", lessons: "Check the list first", noActionsWhy: "The list was deleted" }), ...o });
const dec: IncidentDecision = { id: "INC-7.d1", incidentId: "INC-7", at: 1, deciderId: "dpo", decider: "D", as: "privacy_officer", setting: "duty", outcome: { breach: true, authority: false, people: false, customers: true }, reasons: "Names left the company", severity: "High", type: "Other", awareAt: 1 };
const [due] = noticesFor(inc(), rulesOf([]), [], NOW).add; const sent = recordSend(due, { sentAt: NOW, channel: "Email", reference: "", note: "" }, { id: "ana", name: "Ana" }, NOW); const DONE: Facts = { notices: [sent], decisions: [dec] };

describe("closing", () => {
  it("nothing is missing, or the page lists what is", () => {
    expect(closingGaps(inc(), DONE)).toEqual([]); const keys = (x: Incident, f: Facts = DONE) => closingGaps(x, f).map((g) => g.key);
    expect(keys(inc({ severity: null, type: null, leadId: null, impact: "", rootCause: "short", lessons: " ", noActionsWhy: "", status: "Recovered" }), { notices: [due], decisions: [] })).toEqual(["state", "severity", "type", "lead", "decision", "notice", "impact", "rootCause", "lessons", "actions"]);
    expect(keys(inc({ personalData: "unknown" }), { ...DONE, decisions: [] })).toEqual(["decision"]); expect(keys(inc({ personalData: "no" }), { ...DONE, decisions: [] })).toEqual([]); expect(closingGaps(inc(), { ...DONE, notices: [{ ...due, status: "Waiting for decision" }] })[0]).toMatchObject({ key: "notice", noticeId: "INC-7.n1", text: expect.stringMatching(/waits for the breach decision/) });
    const link = { kind: "issue" as const, id: "R-9", name: "Fix", at: 1, byId: "ana" }; expect(keys(inc({ noActionsWhy: "", links: [link] }))).toEqual(["actions"]); expect(keys(inc({ noActionsWhy: "", links: [{ ...link, action: true }] }))).toEqual([]); // a linked issue is no action
  });
  it("asking: a handler, when nothing is missing, with an outcome that agrees with the decision", () => {
    const o = { kind: "Resolved", text: "The list was corrected" }; expect(closeAskBlock(analyst, inc(), DONE, o)).toBeNull(); expect(closeAskBlock(analyst, inc(), DONE)).toBeNull(); expect(closeAskBlock(P("x", "employee"), inc({ accessIds: ["x"] }), DONE, o)).toMatch(/Only/); expect(closeAskBlock(analyst, inc({ impact: "", lessons: "" }), DONE, o)).toBe("Describe the impact. 1 more point is missing.");
    expect(closeAskBlock(analyst, inc(), DONE, { ...o, text: "ok" })).toMatch(/at least 10/); expect(closeAskBlock(analyst, inc(), DONE, { ...o, kind: "Fine" })).toMatch(/Choose/); expect(closeAskBlock(analyst, inc(), DONE, { ...o, kind: "Not an incident" })).toMatch(/was a personal data breach/); expect(closeAskBlock(analyst, inc(), { ...DONE, decisions: [{ ...dec, outcome: { ...dec.outcome, breach: false } }] }, { ...o, kind: "Not an incident" })).toBeNull(); expect(closeAskBlock(analyst, inc(), DONE, o, { closing: true })).toMatch(/waiting/);
  });
  const D = (id: string, role: string, tier: "standard" | "regulated" = "standard", extra: string[] = []): DutyMember => ({ id, name: id[0].toUpperCase() + id.slice(1), role, duties: dutiesOf(role, extra, tier).effective, active: true }); const S = { tier: "standard" as const };
  it("deciding: somebody who sees it, never whoever asked, leads it (also a new lead) or led it, and the conditions are asked again", () => {
    const own = D("owen", "owner"); expect(closeDecideBlock(own, inc(), DONE, S)).toBeNull(); expect(closeDecideBlock(own, inc({ restricted: true }), DONE, S)).toMatch(/cannot see/); expect(closeDecideBlock(D("cleo", "employee"), inc(), DONE, S)).toMatch(/cannot see/); expect(closeDecideBlock(own, inc({ leadId: "owen" }), DONE, S)).toMatch(/you lead this/); expect(closeDecideBlock(own, inc({ ledIds: ["owen", "ana"] }), DONE, S)).toMatch(/you led this/);
    expect(closeDecideBlock(own, inc(), DONE, { ...S, requesterId: "owen" })).toMatch(/you asked/); expect(closeDecideBlock(own, inc(), { ...DONE, notices: [due] }, S)).toMatch(/Record the notice/); expect(closeDecideBlock(own, inc({ status: "Closed" }), DONE, S)).toMatch(/no longer changes/); expect([closeForbid(inc()), closeForbid(inc({ leadId: null, ledIds: [] })), closeForbid(inc({ ledIds: ["owen"] }))]).toEqual([["ana"], [], ["ana", "owen"]]);
  });
  it("who can approve it, by plan: on Regulated a Compliance Lead instead of a Company Admin, and a Process Owner; always somebody who sees the incident", () => {
    const team = (t: "standard" | "regulated") => [D("jordan", "admin", t), D("casey", "admin", t), D("owen", "owner", t), D("cleo", "employee", t, ["compliance_lead"]), D("lena", "admin", t, ["compliance_lead"]), D("eve", "auditor", t, ["compliance_lead"]), { ...D("gone", "owner", t), active: false }];
    const who = (t: "standard" | "regulated", x = inc(), requesterId: string | null = "ana") => closersOf(team(t), x, { tier: t, requesterId }).map((m) => m.id);
    expect(who("standard")).toEqual(["jordan", "casey", "owen", "lena"]); expect(who("regulated")).toEqual(["owen"]); /* a Company Admin cannot hold the duty there */ expect(who("standard", inc({ restricted: true }))).toEqual(["jordan", "casey", "lena"]); expect(who("regulated", inc({ restricted: true }))).toEqual([]);
    expect(who("regulated", inc({ restricted: true, accessIds: ["cleo"] }))).toEqual(["cleo"]); expect(who("standard", inc({ accessIds: ["cleo"] }))).not.toContain("cleo"); expect(who("regulated", inc({ ledIds: ["cleo"], accessIds: ["cleo"] }), "owen")).toEqual([]);
    expect(closeDecideBlock(team("regulated")[0], inc(), DONE, { tier: "regulated" })).toBe("Only a Compliance Lead or a Process Owner closes an incident on the Regulated plan."); expect(noCloser("standard")).toMatch(/needs a Company Admin or a Process Owner who can see the incident/); expect(noCloser("regulated")).toMatch(/needs a Compliance Lead or a Process Owner/); expect(noCloser("regulated")).not.toMatch(/Company Admin/);
  });
  it("the review: while it is in review, field by field; an action names what, how serious, who and by when", () => {
    expect(reviewBlock(analyst, inc())).toBeNull(); expect(reviewBlock(analyst, inc({ status: "Recovered" }))).toMatch(/Start the review/); expect(reviewBlock(P("x", "employee"), inc({ accessIds: ["x"] }))).toMatch(/Only/); expect(reviewBlock(analyst, inc(), { closing: true })).toMatch(/waiting/);
    expect(reviewInputBlock({ impact: "Two days of delay", lessons: "" })).toBeNull(); expect(reviewInputBlock({})).toMatch(/Nothing/); expect(reviewInputBlock({ impact: "short" })).toMatch(/Impact/); expect(reviewInputBlock({ title: "x" })).toMatch(/Unknown/); expect(reviewInputBlock({ impact: 3 })).toMatch(/enter text/);
    const a = { title: "Check the list", severity: "High", ownerId: "ana", dueDate: "2027-02-01" }; expect(actionInputBlock(a)).toBeNull(); for (const [f, re] of [[{ title: "" }, /action/], [{ severity: "x" }, /severity/], [{ ownerId: "" }, /who/], [{ dueDate: "2027-13-01" }, /due date/], [{ dueDate: "soon" }, /due date/]] as const) expect(actionInputBlock({ ...a, ...f })).toMatch(re);
  });
});

describe("what to do next", () => {
  it("one step for every open state, who takes it and what is missing; none at the end", () => {
    const step = (o: Partial<Incident>, f: Facts = { notices: [], decisions: [dec] }) => nextStep(inc(o), f, NOW, { tier: "standard" });
    for (const s of INCIDENT_STATUSES) expect(!!step({ status: s }), s).toBe(!["Closed", "Merged", "Not an incident"].includes(s)); expect(step({ status: "Reported" })).toMatchObject({ to: "Triage", who: "A Company Admin or a Process Owner" }); expect(step({ status: "Triage", severity: null })).toMatchObject({ to: "Investigating", missing: ["Set a severity."] });
    expect(["Investigating", "Contained", "Recovered"].map((s) => step({ status: s as Incident["status"] })!.to)).toEqual(["Contained", "Recovered", "In review"]); expect(step({})).toMatchObject({ to: "Closed", missing: [] }); expect(step({ impact: "" })).toMatchObject({ text: "Finish the review.", missing: ["Describe the impact."] });
    const late = nextStep(inc({ status: "Investigating" }), { notices: [{ ...due, dueAt: NOW - 1 }, { ...due, id: "INC-7.n2", dueAt: NOW + H }], decisions: [] }, NOW, { tier: "standard", deciders: "Dana can decide." })!; expect(late.also).toEqual(["1 notice is overdue.", "1 notice is due in the next 24 hours.", "A breach decision is needed. Dana can decide."]);
    expect(nextStep(inc(), DONE, NOW, { tier: "standard", closing: true })!).toMatchObject({ text: expect.stringMatching(/Approve or reject/), who: "A Company Admin or a Process Owner who can see it, did not ask for it and never led it" }); expect(nextStep(inc(), DONE, NOW, { tier: "regulated", closing: true, closers: [{ name: "Cleo" }, { name: "Owen" }] })!.who).toBe("A Compliance Lead or a Process Owner who can see it, did not ask for it and never led it: Cleo or Owen"); expect(nextStep(inc(), DONE, NOW, { tier: "regulated", closers: [] })!.missing).toEqual([noCloser("regulated")]); expect(nextStep(inc(), { ...DONE, decisions: [] }, NOW, { tier: "standard", pendingDecision: true })!.also).toEqual(["The breach decision waits for a second Company Admin to confirm it."]); expect([stepIndex({ status: "Reported" }), stepIndex({ status: "Closed" }), stepIndex({ status: "Merged" })]).toEqual([0, 6, -1]);
    const rep = (dueAt: number) => nextStep(inc({ status: "Reported" }), { notices: [{ ...due, status: "Waiting for decision", dueAt }], decisions: [] }, NOW, { tier: "standard" })!; expect(rep(NOW + 40 * H)).toMatchObject({ to: "Triage", also: [`The first deadline is ${momentText(NOW + 40 * H)}.`] }); expect(rep(NOW + H).also).toEqual(["1 notice is due in the next 24 hours."]); expect(step({ status: "Reported" })!.also).toEqual([]);
  });
});

describe("lists and the export", () => {
  it("what every write keeps on the incident", () => { expect(listFacts(inc(), { notices: [sent, { ...due, id: "b", dueAt: 9 }, { ...due, id: "c", dueAt: null }], decisions: [] })).toEqual({ nextDueAt: 9, needsDecision: true }); expect(listFacts(inc({ status: "Closed" }), { notices: [due], decisions: [] })).toEqual({ nextDueAt: null, needsDecision: false }); });
  it("tabs and tiles", () => {
    const xs = [inc({ status: "Reported" }), inc(), inc({ nextDueAt: NOW }), inc({ nextDueAt: NOW + 24 * H }), inc({ nextDueAt: NOW + 24 * H + 1 }), inc({ needsDecision: true }), inc({ leadId: null }), inc({ status: "Closed", nextDueAt: NOW, needsDecision: true })]; const n = (t: string) => xs.map((x) => (inTab(x, t, NOW) ? 1 : 0)).join("");
    expect([n("Open"), n("Needs action"), n("Closed"), n("All"), n("x")]).toEqual(["11111110", "10110110", "00000001", "11111111", "00000000"]); expect(incidentKpis(xs, NOW)).toEqual({ open: 7, triage: 1, decision: 1, overdue: 1, soon: 1 });
  });
  it("the export: admins and owners by default, a fresh confirmation, the list's filters and no free text but the title", () => {
    const ds = exportDataset("incidents")!; expect(ds.stepUpDefault).toBe(true); expect([...defaultExportRoles("incidents"), ...defaultExportRoles("incidents", "regulated")]).toEqual(["admin", "owner", "admin", "owner"]); const rows = [incidentRow(inc() as unknown as Record<string, unknown>), incidentRow({ id: "INC-1", summary: "Old", startedAt: 5, closedAt: 9 })];
    expect(JSON.stringify(ds.columns.map((c) => rows.map(c.value)))).not.toMatch(/mailing list|Two days/); expect(filterBlock(ds, { tab: "Open", q: "payroll", filters: { severity: "High", lead: "Ana Ruiz" } })).toBeNull(); expect(applyExportFilter(ds, rows, { tab: "Open", q: "payroll" }, { mine: () => true })).toHaveLength(1); expect(applyExportFilter(ds, rows, { tab: "Closed" }, { mine: () => true })).toMatchObject([{ id: "INC-1", status: "Closed", legacy: true }]);
  });
  it("no duty reads incidents", () => { expect(AUDITOR_READ_MODS).not.toContain("incidents"); expect(activityDutyAllowed("incident")).toBe(false); });
});

describe("the reporter's own reports", () => {
  it("plain states, nothing about who handles it or what it was merged with; the open ones and the five newest finished ones", () => {
    const st = (o: Partial<Incident>) => reportState(inc(o)); expect([st({ status: "Reported" }), st({ status: "Triage" }), st({}), st({ status: "Closed", outcomeKind: "Resolved" }), st({ status: "Closed", outcomeKind: "Not an incident" }), st({ status: "Merged" }), st({ status: "Not an incident" })]).toEqual(["waiting", "handled", "handled", "closed", "notIncident", "merged", "notIncident"]); for (const s of Object.values(REPORT_STATE)) expect(s.icon && s.label && s.cls).toBeTruthy();
    const mine = [inc({ id: "INC-20", status: "Triage" }), ...Array.from({ length: 7 }, (_, i) => inc({ id: `INC-${i + 1}`, status: "Merged", mergedInto: "INC-99", reportedAt: NOW + i })), inc({ id: "INC-50", reporterId: "somebody" })];
    const got = ownReports(mine, P("priya", "employee")); expect(got.map((r) => r.id)).toEqual(["INC-20", "INC-7", "INC-6", "INC-5", "INC-4", "INC-3"]); expect(JSON.stringify(got)).not.toMatch(/Ana|INC-99|lead/i); expect(Object.keys(got[0]).sort()).toEqual(["id", "reportedAt", "state", "title"]);
    expect(ownReports(mine.map((x) => ({ ...x, accessIds: ["priya"] })), P("priya", "employee"))[0].opens).toBe(true); expect(ownReports(mine, P("priya", "auditor"))).toEqual([]); expect(ownReports(mine, P("", "employee"))).toEqual([]);
  });
});

describe("texts", () => {
  const x = inc(); const r = inc({ restricted: true }); const n = { ...due, name: SECRET };
  const told = [TELL.reported("INC-7", true, "INC-2"), TELL.moved("INC-7", "Triage", "Investigating", SECRET), TELL.note("INC-7", SECRET), TELL.details("INC-7", ["title"]), TELL.lead("INC-7", SECRET), TELL.leadLeft("INC-7", SECRET), TELL.named("INC-7", [SECRET], true), TELL.unnamed("INC-7", SECRET), TELL.restricted("INC-7", false, SECRET), TELL.aware("INC-7", 1, 2, SECRET, 1), TELL.personalData("INC-7", "unknown", "yes", SECRET), TELL.severity("INC-7", null, "High"), TELL.type("INC-7", "Other"), TELL.linked("INC-7", { kind: "risk", id: "RK-1" }, true), TELL.assessmentOpened("INC-7"), TELL.assessment("INC-7", ["people"]),
    TELL.decisionProposed("INC-7", dec.outcome), TELL.decided("INC-7", "INC-7.d2", dec.outcome, "admin", SECRET, "INC-7.d1"), TELL.decisionRejected("INC-7", "rejected", SECRET), TELL.decisionAsked("INC-7", SECRET), TELL.noticeAdded("INC-7", n), TELL.noticeChanged("INC-7", n), TELL.noticeSent("INC-7", n, NOW, true, false), TELL.noticeWaived("INC-7", n, SECRET), TELL.reminded("INC-7", n, "overdue"), TELL.triageWaiting("INC-7"), TELL.review("INC-7", ["impact"]), TELL.action("INC-7", "R-9"), TELL.closeAsked("INC-7", "Resolved"), TELL.closeEnded("INC-7", "rejected", SECRET), TELL.closed("INC-7", "Resolved"), TELL.merged("INC-7", "INC-4", SECRET), TELL.mergedIn("INC-4", x), TELL.dismissed("INC-7", SECRET), TELL.followedUp("INC-7")];
  it("the audit log holds the id and codes only, and every timeline code has a label", () => {
    expect(TELL.moved("INC-7", "Triage", "Investigating").audit).toBe("INC-7: Triage to Investigating"); expect(told).toHaveLength(Object.keys(TELL).length);
    for (const t of told) { expect(t.audit, t.code).toMatch(/^INC-\d+: /); expect(t.audit, t.code).not.toContain("Grace"); expect(EVENT_LABEL[t.code], t.code).toBeTruthy(); expect(auditAction(t.code)).toMatch(/^incident\.[a-z.-]+$/); } expect(eventLabel("nope")).toBe("Change"); for (const k of [closeTitle("INC-7"), breachTitle("INC-7"), ruleTitle("NR-3", 2), ruleTitle("NR-3", 2, true)]) expect(k).not.toContain("Grace");
  });
  it("notices and emails: the title only when it is not restricted; a deadline reminder never has it", () => {
    const both = [SAY.reported, SAY.triageWaiting, SAY.lead, SAY.named, SAY.decide, SAY.decideAgain, SAY.decided, SAY.closed]; for (const f of both) { expect(f(x)).toContain("INC-7 (Payroll"); expect(f(r)).toContain("INC-7"); expect(f(r)).not.toContain("Grace"); } expect(incidentRef(inc({ title: "x".repeat(99) })).length).toBeLessThan(75);
    for (const s of ["half", "threeQuarters", "overdue", "daily"] as Stage[]) { const t = SAY.deadline(x, { ...n, status: "Waiting for decision" }, s); expect(t).toMatch(/^INC-7: .+ notice to customers\. .+ UTC\. The breach decision is still missing\.$/); expect(t).not.toContain("Grace"); expect(JSON.stringify(incidentMailText(deadlineMail(x, n, s)))).not.toContain("Grace"); }
    for (const w of ["reported", "triage", "decide"] as const) { expect(JSON.stringify(incidentMailText(mailOf(w, x)))).toContain("Title: Payroll"); const m = incidentMailText(mailOf(w, r)); expect(JSON.stringify([mailOf(w, r), m])).not.toContain("Grace"); expect(m.subject).toMatch(/^INC-7: /); } for (const s of ["closed", "notIncident", "merged"] as const) expect(reporterText({ id: "INC-7", state: s })).toMatch(/Thank you/);
    for (const t of [SAY.confirm(r), SAY.closeAsked(r)]) expect(t).not.toContain("Grace"); for (const f of both) expect(f(inc({ title: "w ".repeat(80) })).length).toBeLessThan(300);
  });
  it("where the requests are decided", () => {
    for (const k of ["incident.close", "incident.breach", "incident.rule"]) { expect(FOUR_EYES_DECIDED_IN[k]).toBe("incidents"); expect(SERVER_KINDS).toContain(k); expect(requestHome(k)).toBe("incidents"); } expect(fourEyesPath("incident.close", "incidents", "INC-7", {})).toBe("/ws/incidents/INC-7"); expect(requestPath("incident.breach", "incidents", "INC-7", {})).toBe("/ws/incidents/INC-7"); expect(requestPath("incident.rule", "incidents", "NR-3", {})).toBe("/ws/incidents/rules"); expect(incidentRequestPath("incident.close", null)).toBe("/ws/incidents");
  });
});
