import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./demoConfirm";
import { approvals, type Approval } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import type { BreachPayload, IncidentView } from "@/lib/incidentApi";
import { BREACH_KIND, CLOSE_KIND, RULE_KIND } from "@/lib/incidentKinds";
import { RULE_TEMPLATES, ruleContent } from "@/lib/incidentRules";
import { appStore } from "@/lib/store";
import { STALE_COPY } from "@/lib/rulesWs";
import { breachChip, byDeadline } from "@/features/incidents/lib/shown";
import * as svc from "@/services/incidents";
import { resetDemoIncidents, setSetting } from "@/services/incidentsDemo";

/* Where the demonstration once did less than the server (server/ws/incidentOps.ts, incidentStore.ts, incidentRules.ts): who is told, who is named, what a
   decision does, and when a confirmation no longer counts. And how the page orders notices. Synthetic personas and incidents only. */
const KEYS = ["incidents", "incidentEvents", "incidentDecisions", "incidentNotices", "incidentRules", "issues", "risks"] as const;
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x)); const start = Object.fromEntries(KEYS.map((k) => [k, copy(DATA[k])]));
const as = (role: string) => appStore.set({ role }); const H = 3600_000; const WHY = "Synthetic reason for this test."; const NO = { breach: false, authority: false, people: false, customers: false };
const reset = () => { for (const k of KEYS) DATA[k] = copy(start[k]); approvals.set({ list: [] }); resetDemoIncidents(); as("admin"); };
beforeEach(reset); afterEach(reset);
const by = async <T,>(role: string, f: () => T | Promise<T>): Promise<T> => { as(role); return f(); };
const no = async (f: () => unknown): Promise<string> => { try { await f(); return "allowed"; } catch (e) { return (e as Error).message; } };
const row = (id: string) => DATA.incidents.find((r) => r.id === id)!;
const view = (id: string, role: string) => by(role, () => svc.openIncident(id)) as Promise<IncidentView>;
const pending = (kind: string) => approvals.get().list.find((a) => a.kind === kind && a.status === "Pending") as Approval;
/** What a person was told since `mark` was taken: notices are kept for the whole file, newest first. */
const told = (name: string, mark: number) => demoNoticesFor(name).slice(0, demoNoticesFor(name).length - mark).map((n) => n.text);
const mark = (name: string) => demoNoticesFor(name).length;

describe("who hears of it", () => {
  it("the only Privacy Officer cannot become the lead; an incident they led is not merged into another, and the sweep names them again when nobody who decides sees it", async () => {
    expect(await no(() => by("admin", () => svc.changeIncident("INC-3", "lead", { memberId: "employee" })))).toMatch(/^Priya Nair is the only Privacy Officer who can decide/); expect(row("INC-3").leadId).toBe("owner2");
    row("INC-5").ledIds = ["employee"]; expect(await no(() => by("admin", () => svc.changeIncident("INC-5", "merge", { into: "INC-3", why: WHY })))).toMatch(/^Whoever led this incident could then no longer decide/); expect(row("INC-5").status).not.toBe("Merged");
    row("INC-3").accessIds = []; const n = mark("Priya Nair"); await view("INC-3", "admin"); expect(row("INC-3").accessIds).toEqual(["employee"]); expect(told("Priya Nair", n)).toContainEqual(expect.stringMatching(/^Decide whether the incident INC-3/)); const again = mark("Priya Nair"); await view("INC-3", "admin"); expect(told("Priya Nair", again)).toEqual([]);
  });
  it("the owner of an action is told, with the way to the issue; a role that cannot work on it is refused", async () => {
    const n = mark("Taylor Reed"); const b = { title: "Encrypt the export", severity: "High", dueDate: new Date(Date.now() + 10 * 24 * H).toISOString().slice(0, 10) } as const;
    const a = await by("owner", () => svc.changeIncident("INC-2", "action", { ...b, ownerId: "owner2" })) as { issueId: string };
    expect(told("Taylor Reed", n)).toEqual([expect.stringContaining(`Owen Hart assigned you issue ${a.issueId} Encrypt the export`)]); expect(demoNoticesFor("Taylor Reed")[0].path).toBe(`/ws/issues/${a.issueId}`);
    expect(await no(() => by("owner", () => svc.changeIncident("INC-2", "action", { ...b, ownerId: "auditor" })))).not.toBe("allowed");
  });
  it("a new decision is asked for: whoever decides by duty is named again and told; refused while nobody can decide", async () => {
    await by("admin", () => svc.changeIncident("INC-3", "people", { add: ["employee"] })).catch(() => undefined); // named by the assessment already
    await by("employee", () => svc.changeIncident("INC-3", "decide", { outcome: NO, reasons: "The disk is encrypted, so nobody could read the files." }));
    await by("admin", () => svc.changeIncident("INC-3", "people", { remove: ["employee"] })); expect(row("INC-3").accessIds).not.toContain("employee");
    const n = mark("Priya Nair"); await by("owner2", () => svc.changeIncident("INC-3", "ask-decision", { why: WHY })); expect(row("INC-3").accessIds).toContain("employee"); expect(told("Priya Nair", n)).toEqual([expect.stringMatching(/new breach decision was asked for on the incident INC-3/)]);
    row("INC-3").ledIds = ["employee", "admin", "admin2"]; expect(await no(() => by("owner2", () => svc.changeIncident("INC-3", "ask-decision", { why: WHY })))).toMatch(/^Nobody can decide this now/);
  });
  it("a rejected closing: the reason is on the incident, not in the notice; a rejected rule: the writer is told why", async () => {
    const reason = "The impact leaves out the second office."; const quiet = { kind: "Resolved", text: "The customers were told and the export is fixed." } as const;
    await by("owner", () => svc.changeIncident("INC-2", "review", { impact: WHY, rootCause: WHY, lessons: WHY, noActionsWhy: WHY }));
    await by("owner", () => svc.changeIncident("INC-2", "close", quiet)); let n = mark("Owen Hart"); await by("admin", () => svc.decideIncidentRequest(pending(CLOSE_KIND).id, "reject", reason));
    expect(told("Owen Hart", n)).toHaveLength(1); expect(told("Owen Hart", n)[0]).toMatch(/rejected "Close INC-2"/); expect(told("Owen Hart", n)[0]).not.toContain("second office"); expect(JSON.stringify(await view("INC-2", "owner"))).toContain("second office");
    const r = await by("admin", () => svc.addRule(ruleContent(RULE_TEMPLATES[0]))) as { id: string }; await svc.changeRule(r.id, "submit", {}); n = mark("Jordan Avery");
    await by("admin2", () => svc.decideIncidentRequest(pending(RULE_KIND).id, "reject", "The source is an old version.")); expect(told("Jordan Avery", n)[0]).toContain("The source is an old version.");
  });
});

describe("what is stored", () => {
  it("a follow-up does not change the record it follows, and its id is hidden from who does not see it", async () => {
    const before = copy(row("INC-1")); const f = await by("admin", () => svc.reportIncident({ title: "A second laptop", description: "Another synthetic laptop is missing too.", noticedAt: Date.now() - H, restricted: true, personalData: "unknown", followUpOf: "INC-1" }));
    expect(row("INC-1")).toEqual(before); const v = await view("INC-1", "admin"); expect(v.followUps.map((k) => k.id)).toEqual([f.id]); expect(DATA.incidentEvents.filter((e) => e.incidentId === "INC-1").at(-1)).toMatchObject({ code: expect.stringContaining("follow") });
    expect((await view("INC-1", "owner")).followUps).toEqual([]);
  });
  it("a linked record with a very long name keeps the first 200 characters", async () => {
    DATA.risks[0].title = "Long synthetic risk ".repeat(20); await by("admin", () => svc.changeIncident("INC-5", "attach", { kind: "risk", id: DATA.risks[0].id })); expect(row("INC-5").links.at(-1).name).toHaveLength(200);
  });
  it("a decision also adds the notices of a rule that came into force meanwhile", async () => {
    DATA.incidentRules = [...DATA.incidentRules, { ...copy(DATA.incidentRules[0] ?? {}), id: "NR-9", ...ruleContent(RULE_TEMPLATES[0]), status: "In force", version: 1, editors: [] }];
    await by("employee", () => svc.changeIncident("INC-3", "decide", { outcome: { breach: true, authority: true, people: false, customers: true }, reasons: "The export with contact details was on the laptop." }));
    const mine = DATA.incidentNotices.filter((n) => n.incidentId === "INC-3"); expect(mine.find((n) => n.ruleId === "NR-9")).toMatchObject({ status: "Due", requiredBy: "INC-3.d1" }); expect(mine.filter((n) => n.recipient === "authority")).toHaveLength(1);
  });
});

describe("what stands in the way", () => {
  it("merging takes the worse severity and the earlier time over, and its deadlines follow; into a report nobody has read it is refused", async () => {
    const aware = row("INC-3").awareAt; Object.assign(row("INC-5"), { awareAt: aware - 10 * H, severity: "Critical" }); expect(await no(() => by("admin", () => svc.changeIncident("INC-3", "merge", { into: "INC-5", why: WHY })))).not.toBe("allowed");
    await by("admin", () => svc.changeIncident("INC-5", "merge", { into: "INC-3", why: WHY })); expect(row("INC-3")).toMatchObject({ severity: "Critical", awareAt: aware - 10 * H }); expect(DATA.incidentNotices.find((n) => n.id === "INC-3.n1")!.dueAt).toBe(aware + 38 * H);
  });
  it("nobody asks to close while a breach decision waits for its confirmation", async () => {
    setSetting("two", "Two people look at every decision."); await by("owner", () => svc.changeIncident("INC-2", "review", { impact: WHY, rootCause: WHY, lessons: WHY, noActionsWhy: WHY }));
    await by("employee", () => svc.changeIncident("INC-2", "decide", { outcome: NO, reasons: "The recipient deleted the file and confirmed it." })); expect(pending(BREACH_KIND)).toBeTruthy();
    expect(await no(() => by("owner", () => svc.changeIncident("INC-2", "close", { kind: "Resolved", text: "The customers were told and the export is fixed." })))).toMatch(/waits for a second Company Admin/);
  });
});

describe("a confirmation that no longer counts", () => {
  it("the first decider leads it or has left: approving is refused, rejecting is not", async () => {
    setSetting("two", "Two people look at every decision."); await by("employee", () => svc.changeIncident("INC-3", "decide", { outcome: NO, reasons: "The disk is encrypted, so nobody could read the files." }));
    const a = pending(BREACH_KIND); expect((a.payload as unknown as BreachPayload).outcome.breach).toBe(false); row("INC-3").ledIds = [...(row("INC-3").ledIds ?? []), "employee"];
    expect(await no(() => by("admin", () => svc.decideIncidentRequest(a.id, "approve", WHY)))).toMatch(/can no longer decide about this incident/); expect(DATA.incidentDecisions.filter((d) => d.incidentId === "INC-3")).toEqual([]);
    expect(await no(() => by("admin", () => svc.decideIncidentRequest(a.id, "reject", WHY)))).toBe("allowed");
  });
  it("the rule is another version than the one asked about", async () => {
    const r = await by("admin", () => svc.addRule(ruleContent(RULE_TEMPLATES[0]))) as { id: string }; await svc.changeRule(r.id, "submit", {}); DATA.incidentRules.find((k) => k.id === r.id)!.version += 1;
    expect(await no(() => by("admin2", () => svc.decideIncidentRequest(pending(RULE_KIND).id, "approve", WHY)))).toBe(STALE_COPY); expect(DATA.incidentRules.find((k) => k.id === r.id)!.status).not.toBe("In force");
  });
});

describe("how the page shows it", () => {
  it("notices by deadline: open ones first, the nearest on top, those without a time after them, settled ones last", () => {
    const n = (id: string, status: string, dueAt: number | null) => ({ id, status, dueAt }) as { id: string; status: "Due"; dueAt: number | null };
    expect(byDeadline([n("sent", "Sent", 1), n("none", "Due", null), n("late", "Waiting for decision", 30), n("none2", "Due", null), n("soon", "Due", 20), n("waived", "Not needed", 2)]).map((x) => x.id)).toEqual(["soon", "late", "none", "none2", "sent", "waived"]);
  });
  it("the chip of the breach decision never says Not needed before anybody has looked", () => {
    const chip = (o: object, waits = false) => breachChip({ status: "Triage", personalData: "unknown", personalDataText: "Not known yet", breach: { missing: false, current: null }, ...o } as Parameters<typeof breachChip>[0], waits).text;
    expect(chip({ status: "Reported" })).toBe("After triage"); expect(chip({ status: "Reported", personalData: "no", personalDataText: "No" })).toBe("Not needed"); expect(chip({ status: "Closed", personalDataText: "Not recorded" })).toBe("Not recorded");
    expect(chip({ breach: { missing: true, current: null } })).toBe("Needed"); expect(chip({ breach: { missing: true, current: null } }, true)).toBe("Waiting for confirmation"); expect(chip({ breach: { missing: false, current: {} } })).toBe("Decided");
  });
});
