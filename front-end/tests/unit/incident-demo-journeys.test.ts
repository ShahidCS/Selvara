import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./demoConfirm";
import { actionableFor } from "@/lib/approvalsWaiting";
import { approvals, type Approval } from "@/lib/approvals";
import { decideApproval } from "@/lib/approvalKit";
import { WS_AUDIT } from "@/lib/audit";
import { DATA } from "@/lib/data";
import type { IncidentView, OpBodies } from "@/lib/incidentApi";
import { breachDeciders, confirmBlock, decideBlock } from "@/lib/incidentDecision";
import { closeDecideBlock, closersOf, listFacts } from "@/lib/incidentSteps";
import { asIncident, personalDataBlock, roleBase, seesIncident, setLeadBlock, transitionBlock } from "@/lib/incidents";
import { appStore } from "@/lib/store";
import * as svc from "@/services/incidents";
import { demoNoticesFor } from "@/lib/demoNotices";
import { demoMembers, demoRequestHidden, resetDemoIncidents } from "@/services/incidentsDemo";

/* The demonstration's incidents: every journey through the client service, and its refusals compared with the shared rules the server asks. Synthetic
   personas only: Jordan Avery and Casey Morgan (Company Admins), Owen Hart and Taylor Reed (Process Owners), Priya Nair (Member, the demonstration's
   Privacy Officer), Sam Lee (Risk Analyst), Morgan Blake (external Auditor). */
const KEYS = ["incidents", "incidentEvents", "incidentDecisions", "incidentNotices", "incidentRules", "issues"] as const;
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x)); const start = Object.fromEntries(KEYS.map((k) => [k, copy(DATA[k])]));
const as = (role: string) => appStore.set({ role }); const H = 3600_000; const NOT_FOUND = "Incident not found.";
const reset = () => { for (const k of KEYS) DATA[k] = copy(start[k]); approvals.set({ list: [] }); resetDemoIncidents(); as("admin"); };
beforeEach(reset); afterEach(reset);

const raw = (id: string) => asIncident(DATA.incidents.find((r) => r.id === id));
const member = (role: string) => demoMembers().find((m) => m.id === role)!;
const view = async (id: string, role?: string): Promise<IncidentView> => { const back = appStore.get().role; if (role) as(role); const v = await svc.openIncident(id); as(back); expect(v?.kind).toBe("record"); return v as IncidentView; };
const by = async <T,>(role: string, f: () => Promise<T>): Promise<T> => { as(role); return f(); };
const no = async (p: Promise<unknown>): Promise<string> => p.then(() => "allowed", (e: Error) => e.message);
const WHY = "Synthetic reason for this test."; const SECRET = "Zebra payroll file";
const report = (o: Partial<Parameters<typeof svc.reportIncident>[0]> = {}) => svc.reportIncident({ title: SECRET, description: `${SECRET} was sent to a wrong synthetic address.`, noticedAt: Date.now() - H, restricted: false, personalData: "unknown", ...o });
const BREACH = { breach: true, authority: true, people: false, customers: true };
/** A reported incident in "Investigating", led by Owen Hart. */
async function investigating() {
  const { id } = await by("billing", () => report()); as("admin"); await svc.changeIncident(id, "move", { to: "Triage" }); await svc.changeIncident(id, "details", { severity: "High", type: "Data sent to the wrong person" });
  await svc.changeIncident(id, "lead", { memberId: "owner" }); await by("owner", () => svc.changeIncident(id, "move", { to: "Investigating" })); return id;
}
const openRequest = (kind: string) => approvals.get().list.find((a) => a.kind === kind && a.status === "Pending") as Approval;

describe("the seeded incidents", () => {
  it("name only people and records that exist, and their list facts are the ones every write keeps", () => {
    const people = new Map(demoMembers().map((m) => [m.id, m.name])); expect(DATA.incidents.map((r) => r.id)).toEqual(["INC-6", "INC-5", "INC-4", "INC-3", "INC-2", "INC-1"]);
    for (const r of DATA.incidents) {
      const x = asIncident(r); expect(people.get(x.reporterId)).toBe(x.reporter); if (x.leadId) expect(people.get(x.leadId)).toBe(x.lead); for (const id of x.accessIds) expect(people.has(id)).toBe(true);
      expect({ nextDueAt: x.nextDueAt, needsDecision: x.needsDecision }, x.id).toEqual(listFacts(x, { notices: DATA.incidentNotices.filter((n) => n.incidentId === x.id), decisions: DATA.incidentDecisions.filter((d) => d.incidentId === x.id) }));
      for (const l of x.links) expect((({ risk: DATA.risks, control: DATA.controls, issue: DATA.issues }) as Record<string, { id: string; title: string }[]>)[l.kind].find((k) => k.id === l.id)?.title).toBe(l.name);
      const events = DATA.incidentEvents.filter((e) => e.incidentId === x.id); expect(events.map((e) => e.id)).toEqual(events.map((_, i) => `${x.id}.e${i + 1}`)); expect(events.every((e, i) => !i || e.at >= events[i - 1].at)).toBe(true);
    }
  });
  it("each opens as its record for who sees it, as a receipt for its reporter, and as not found for anybody else", async () => {
    for (const m of demoMembers()) for (const r of DATA.incidents) {
      as(m.id); const v = await svc.openIncident(r.id); const x = asIncident(r);
      expect(v?.kind ?? null, `${m.id} ${x.id}`).toBe(seesIncident({ id: m.id, role: m.role }, x) ? "record" : x.reporterId === m.id && roleBase(m.role) !== "auditor" ? "receipt" : null);
    }
    as("owner"); expect(svc.incidentRows().map((r) => r.id)).not.toContain("INC-4"); expect(await no(svc.changeIncident("INC-4", "note", { text: "x" }))).toBe(NOT_FOUND);
    as("analyst"); expect(JSON.stringify(await svc.openIncident("INC-4"))).not.toMatch(/Casey|Priya/); expect(await no(svc.changeIncident("INC-4", "note", { text: "x" }))).toBe(NOT_FOUND);
    as("auditor"); expect(svc.incidentRows()).toEqual([]); expect(svc.incidentsModule()).toBeNull(); expect(await no(report())).not.toBe("allowed");
  });
  it("the module's data is for who opens it, and the register tells nobody what they may not see", () => {
    as("employee"); expect(svc.incidentsModule()).toBeNull(); as("owner"); const d = svc.incidentsModule()!; expect(d.rules.length).toBeGreaterThan(0); expect(JSON.stringify(d)).not.toContain("payroll");
  });
});

describe("the main journey", () => {
  it("report, triage, decision, notices, review, action and closing by a second person", async () => {
    const id = await investigating(); let v = await view(id, "admin"); expect(v.status).toBe("Investigating"); expect(raw(id).accessIds).toContain("employee"); expect(raw(id).needsDecision).toBe(true);
    // the decision: not the lead, not an admin while a Privacy Officer exists; the same words as the shared rule
    const d = breachDeciders("duty", demoMembers(), raw(id)); expect(d.deciders.map((m) => m.id)).toEqual(["employee"]);
    for (const role of ["owner", "admin"]) expect(await no(by(role, () => svc.changeIncident(id, "decide", { outcome: BREACH, reasons: WHY })))).toBe(decideBlock({ id: role, role }, raw(id), d, {}));
    expect(await by("employee", () => svc.changeIncident(id, "decide", { outcome: BREACH, reasons: WHY }))).toMatchObject({ status: "Recorded" }); expect(raw(id).needsDecision).toBe(false);
    expect(await no(by("admin", () => svc.changeIncident(id, "lead", { memberId: "employee" })))).toBe(setLeadBlock({ id: "admin", role: "admin" }, raw(id), member("employee"), { deciderIds: ["employee"] }));
    v = await view(id, "owner"); expect(v.notices.map((n) => n.status).every((s) => s === "Due")).toBe(true); expect(v.notices.length).toBeGreaterThanOrEqual(2);
    for (const n of v.notices) await by("owner", () => svc.changeIncident(id, "notice-sent", { noticeId: n.id, sentAt: Date.now() - 60_000, channel: "Email", reference: "TEST-1", note: "" }));
    for (const [to, note] of [["Contained", WHY], ["Recovered", WHY], ["In review", ""]] as const) await by("owner", () => svc.changeIncident(id, "move", { to, note } as OpBodies["move"]));
    expect(await no(by("owner", () => svc.changeIncident(id, "move", { to: "Closed" } as never)))).toBe(transitionBlock({ id: "owner", role: "owner" }, raw(id), "Closed", "", {}));
    await by("owner", () => svc.changeIncident(id, "review", { impact: WHY, rootCause: WHY, lessons: WHY } as OpBodies["review"]));
    const { issueId } = await by("owner", () => svc.changeIncident(id, "action", { title: "Check the list", ownerId: "owner2", dueDate: new Date(Date.now() + 9 * 24 * H).toISOString().slice(0, 10), severity: "Medium" } as OpBodies["action"]));
    expect(DATA.issues.find((i) => i.id === issueId)).toMatchObject({ owner: "Taylor Reed", source: id, status: "Open" }); expect((await view(id, "owner")).actions.some((l) => l.id === issueId)).toBe(true);
    await by("owner", () => svc.changeIncident(id, "close", { kind: "Resolved", text: WHY } as OpBodies["close"])); const a = openRequest("incident.close");
    expect(await no(by("owner", () => svc.changeIncident(id, "note", { text: "late" })))).not.toBe("allowed");
    as("owner"); expect(await no(svc.decideIncidentRequest(a.id, "approve", WHY))).toBe(closeDecideBlock(member("owner"), raw(id), null, { tier: "standard", requesterId: "owner" }));
    expect(closersOf(demoMembers(), raw(id), { tier: "standard", requesterId: "owner" }).map((m) => m.id).sort()).toEqual(["admin", "admin2", "owner2"]);
    as("owner2"); expect(actionableFor("owner2").tasks.some((t) => t.id === `approval:${a.id}` && t.path === `/ws/incidents/${id}`)).toBe(true);
    await svc.decideIncidentRequest(a.id, "approve", WHY); expect(raw(id)).toMatchObject({ status: "Closed", closedBy: "Taylor Reed", outcomeKind: "Resolved" });
    as("billing"); expect(await svc.openIncident(id)).toMatchObject({ kind: "receipt" }); expect(actionableFor("billing").incidentReports?.find((r) => r.id === id)?.state).toBe("closed");
  });
  it("the audit log of the whole journey holds ids and codes only: no title, no reason, no text", async () => {
    const before = JSON.stringify(WS_AUDIT).length; const id = await investigating(); await by("employee", () => svc.changeIncident(id, "decide", { outcome: { breach: false, authority: false, people: false, customers: false }, reasons: `${SECRET} reasons given` }));
    await by("owner", () => svc.changeIncident(id, "note", { text: `${SECRET} note` })); const log = JSON.stringify(WS_AUDIT); expect(log.length).toBeGreaterThan(before); expect(log).toContain("incident.decision.recorded"); expect(log).not.toContain("Zebra");
  });
  it("a rejected request to close says why on the timeline only, and the incident goes on", async () => {
    as("owner"); await svc.changeIncident("INC-2", "review", { lessons: WHY, noActionsWhy: WHY } as OpBodies["review"]); await svc.changeIncident("INC-2", "close", { kind: "Resolved", text: WHY } as OpBodies["close"]);
    as("admin"); await svc.decideIncidentRequest(openRequest("incident.close").id, "reject", "Zebra is not explained yet."); expect(raw("INC-2").status).toBe("In review");
    expect((await view("INC-2")).events.some((e) => e.text.includes("Zebra is not explained"))).toBe(true); expect(JSON.stringify(WS_AUDIT)).not.toContain("Zebra");
  });
  it("a request that ran out is told once, and the incident can be changed again", async () => {
    as("owner"); await svc.changeIncident("INC-2", "review", { lessons: WHY, noActionsWhy: WHY } as OpBodies["review"]); await svc.changeIncident("INC-2", "close", { kind: "Resolved", text: WHY } as OpBodies["close"]);
    approvals.set((s) => ({ list: s.list.map((a) => ({ ...a, expiresAt: Date.now() - 1 })) })); await view("INC-2"); const v = await view("INC-2"); expect(v.events.filter((e) => e.code === "close.ended")).toHaveLength(1); expect(v.can.note).toBeNull();
  });
  it("merging and 'not an incident' settle the notices, and the reporter hears it in neutral words", async () => {
    as("admin"); await svc.changeIncident("INC-5", "move", { to: "Triage" }); await svc.changeIncident("INC-5", "merge", { into: "INC-3", why: WHY }); expect(raw("INC-5")).toMatchObject({ status: "Merged", mergedInto: "INC-3" });
    expect(await no(svc.changeIncident("INC-3", "personal-data", { answer: "no", why: WHY }))).toBe(personalDataBlock({ id: "admin", role: "admin" }, raw("INC-3"), "no", WHY));
    as("employee"); expect(actionableFor("employee").incidentReports?.find((r) => r.id === "INC-5")?.state).toBe("merged");
  });
  it("the answer 'no personal data' sets the notice aside; 'yes' after it brings the notice back with its deadline", async () => {
    as("admin"); const notice = () => DATA.incidentNotices.find((k) => k.id === "INC-4.n1")!; await svc.changeIncident("INC-4", "personal-data", { answer: "no", why: WHY }); expect(notice().status).toBe("Not needed"); expect(raw("INC-4").nextDueAt).toBeNull();
    await svc.changeIncident("INC-4", "personal-data", { answer: "yes", why: WHY }); expect(notice()).toMatchObject({ status: "Waiting for decision", dueAt: raw("INC-4").awareAt + 48 * H }); expect(raw("INC-4").needsDecision).toBe(true);
  });
  it("a report with personal data has its deadlines at once, as on the server; the decider who does not see it hears of none", async () => {
    const { id } = await by("billing", () => report({ personalData: "yes" })); const v = await view(id, "owner"); expect(v.status).toBe("Reported"); expect(v.notices).toEqual([expect.objectContaining({ ruleId: "NR-0", status: "Waiting for decision", dueAt: raw(id).awareAt + 48 * H })]); expect(raw(id).nextDueAt).toBe(raw(id).awareAt + 48 * H);
    as("billing"); expect(JSON.stringify(await svc.openIncident(id))).not.toMatch(/notice|deadline|NR-0/i); const heard = (name: string) => demoNoticesFor(name).filter((n) => n.text.includes(`${id}:`)).map((n) => n.text);
    DATA.incidents = DATA.incidents.map((r) => (r.id === id ? { ...r, awareAt: r.awareAt - 30 * H } : r)); DATA.incidentNotices = DATA.incidentNotices.map((n) => (n.incidentId === id ? { ...n, dueAt: n.dueAt - 30 * H } : n)); svc.sweepDemoIncidents(); svc.sweepDemoIncidents();
    expect(heard("Owen Hart")).toEqual([expect.stringMatching(/Nobody has started the triage yet\.$/)]); expect(heard("Priya Nair")).toEqual([]); expect(raw(id).notified).toBeUndefined(); // the notice's own stamp says it, so no second one goes out
    await by("admin", () => svc.changeIncident(id, "move", { to: "Triage" })); expect(DATA.incidentNotices.filter((n) => n.incidentId === id)).toHaveLength(1);
  });
  it("reminders are given once, without the title", async () => {
    DATA.incidents = DATA.incidents.map((r) => (r.id === "INC-3" ? { ...r, awareAt: r.awareAt - 10 * H } : r)); DATA.incidentNotices = DATA.incidentNotices.map((n) => (n.id === "INC-3.n1" ? { ...n, dueAt: n.dueAt - 10 * H } : n));
    svc.sweepDemoIncidents(); svc.sweepDemoIncidents(); expect(DATA.incidentEvents.filter((e) => e.incidentId === "INC-3" && e.code === "notice.reminder")).toHaveLength(2);
  });
});

describe("who decides a breach", () => {
  it("only the Company Owner changes the setting; asking for less needs a second Company Admin", async () => {
    as("owner"); expect(svc.demoBreachSetting()!.block).not.toBeNull(); expect(await no(svc.setDemoBreachSetting("two", WHY))).not.toBe("allowed"); expect(svc.demoBreachSetting()!.value).toBe("duty");
  });
  it("'two': the Privacy Officer decides and only a Company Admin confirms, wherever it is decided", async () => {
    as("admin"); const s = svc.demoBreachSetting()!; expect(s.block).toBeNull(); const r = await svc.setDemoBreachSetting("two", WHY); if (!r.applied) { as("admin2"); await svc.decideIncidentRequest(openRequest("team-setting").id, "approve", WHY); } expect(svc.demoBreachSetting()!.value).toBe("two");
    as("employee"); expect(await svc.changeIncident("INC-3", "decide", { outcome: BREACH, reasons: WHY })).toMatchObject({ status: "Waiting" }); expect(DATA.incidentDecisions.filter((d) => d.incidentId === "INC-3")).toHaveLength(0); const a = openRequest("incident.breach");
    for (const role of ["employee", "owner", "owner2"]) {
      const why = confirmBlock({ id: role, role }, raw("INC-3"), "employee")!; expect(why).toBeTruthy(); as(role); expect(demoRequestHidden(role, a)).not.toBeNull(); expect(await no(svc.decideIncidentRequest(a.id, "approve", WHY))).toBe(why);
      expect(() => decideApproval(a.id, "approve", WHY)).toThrow(why); // My Work and the bell ask the same rule, before anything is recorded
    }
    expect(a.approvals).toHaveLength(0); expect(demoRequestHidden("admin2", a)).toBeNull();
    as("admin2"); await svc.decideIncidentRequest(a.id, "approve", WHY); expect(DATA.incidentDecisions.find((d) => d.incidentId === "INC-3")).toMatchObject({ decider: "Priya Nair", confirmedBy: "Casey Morgan" });
  });
});

describe("notification rules", () => {
  const RULE = { name: "Insurer", recipient: "other", recipientName: "Insurer", hours: 24, personalData: false, minSeverity: "High", source: "Synthetic policy" } as Parameters<typeof svc.addRule>[0];
  it("a Company Admin who wrote nothing in it confirms it; then it applies", async () => {
    as("admin"); const { id } = await svc.addRule(RULE); await svc.changeRule(id, "submit", {}); const a = openRequest("incident.rule"); expect(await no(svc.decideIncidentRequest(a.id, "approve", WHY))).not.toBe("allowed");
    as("owner"); expect(await no(svc.decideIncidentRequest(a.id, "approve", WHY))).not.toBe("allowed"); as("admin2"); await svc.decideIncidentRequest(a.id, "approve", WHY); expect(DATA.incidentRules.find((r) => r.id === id)).toMatchObject({ status: "In force" });
    const inc = await investigating(); expect(DATA.incidentNotices.some((n) => n.incidentId === inc && n.ruleId === id)).toBe(true);
  });
  it("a rejected rule is a draft again, and a draft never in force can be discarded", async () => {
    as("admin"); const { id } = await svc.addRule(RULE); await svc.changeRule(id, "submit", {}); as("admin2"); await svc.decideIncidentRequest(openRequest("incident.rule").id, "reject", WHY);
    expect(DATA.incidentRules.find((r) => r.id === id)).toMatchObject({ status: "Draft" }); as("admin"); expect(await svc.changeRule(id, "discard", {})).toMatchObject({ version: 0 }); expect(DATA.incidentRules.some((r) => r.id === id)).toBe(false);
  });
});

describe("My Work", () => {
  it("each persona's seeded tasks: triage, the next step of the lead, the Privacy Officer's decisions; nothing of a restricted one for others", () => {
    const ids = (role: string) => { as(role); return actionableFor(role).tasks.filter((t) => t.kind.startsWith("incident")).map((t) => t.id).sort(); };
    expect(ids("owner")).toEqual(["incident-triage:INC-5", "incident-triage:INC-6", "incident:INC-2"]); expect(ids("owner2")).toEqual(["incident-triage:INC-5", "incident-triage:INC-6", "incident:INC-3"]); expect(ids("admin2")).toEqual(["incident-triage:INC-5", "incident-triage:INC-6", "incident:INC-4"]);
    expect(ids("employee")).toEqual(["incident-decision:INC-3", "incident-decision:INC-4"]); expect(ids("billing")).toEqual([]); as("billing"); expect(actionableFor("billing").incidentReports?.map((r) => r.id)).toEqual(["INC-3"]);
  });
});
