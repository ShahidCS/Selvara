import { describe, expect, it } from "vitest";
import { error, incidentWorld, SECRET, type IncidentWorld, type Name } from "./incidentWorld";
import { runTick } from "@/server/scheduler";
import { sweepIncidents } from "@/server/ws/incidents";
import { asIncident, type IncidentDecision, type IncidentNotice } from "@/lib/incidents";
import { listFacts } from "@/lib/incidentSteps";

/* Incidents on the server: what is stored with every write, the records of the earlier incident clock, and the reminders that are due (docs/security/
   SOD_MATRIX.md section 41, EXCEPTIONS.md EX-11). Synthetic people and companies only. */
const H = 3600_000;
const all = <T,>(x: IncidentWorld, kind: string) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => (await t.find<T>(kind, {})).map((r) => r.data));
const row = async (x: IncidentWorld, id: string) => { const { _v, _stamps, ...d } = (await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.get<Record<string, unknown>>("incident", id)))!.data; void _v; void _stamps; return d; };
const put = (x: IncidentWorld, data: Record<string, unknown>) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { await t.next("incident", 0); await t.insert("incident", String(data.id), data); });

describe("what every change stores", () => {
  it("the facts the lists filter by, one audit entry for each timeline entry, in the same unit of work", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.report();
    const steps: [Name, string, Record<string, unknown>][] = [["ada", "move", { to: "Triage" }], ["ada", "details", { severity: "High", type: "Other" }], ["ada", "lead", { memberId: x.who.rosa.id }], ["rosa", "move", { to: "Investigating" }], ["rosa", "notice", { recipient: "other", name: "Tell a partner", hours: 2, source: "A contract" }], ["ben", "decide", { outcome: x.BREACH, reasons: x.reasons }], ["rosa", "aware", { at: x.w.clock - 20 * H, why: "It was seen the day before." }]];
    for (const [by, op, b] of steps) { await x.did(by, id, op, b); const r = await row(x, id); const notices = await all<IncidentNotice>(x, "incident-notice"), decisions = await all<IncidentDecision>(x, "incident-decision"); const f = listFacts(asIncident(r), { notices, decisions }); expect({ op, nextDueAt: r.nextDueAt, needsDecision: r.needsDecision }).toEqual({ op, nextDueAt: f.nextDueAt, needsDecision: f.needsDecision }); }
    const events = (await all<{ id: string; code: string }>(x, "incident-event")).map((e) => ({ n: Number(e.id.split(".e")[1]), code: e.code })).sort((a, b) => a.n - b.n); expect(events.map((e) => e.n)).toEqual(events.map((_, i) => i + 1)); expect(x.store.auditLog.filter((e) => e.action.startsWith("incident.")).map((e) => e.action)).toEqual(events.map((e) => `incident.${e.code}`));
  });
  it("a refused change leaves nothing behind", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const id = await x.report(); const before = [await row(x, id), (await all(x, "incident-event")).length, x.store.auditLog.length]; expect((await x.op("ada", id, "merge", { into: "INC-9", why: "They are the same thing." })).status).toBe(400); expect((await x.op("rosa", id, "lead", { memberId: "nobody" })).status).toBe(400);
    expect([await row(x, id), (await all(x, "incident-event")).length, x.store.auditLog.length]).toEqual(before);
  });
});

describe("records of the earlier incident clock", () => {
  const started = (x: IncidentWorld, over: Record<string, unknown> = {}) => ({ id: "INC-1", summary: "Suspected exposure", startedAt: x.w.clock - 2 * H, started: "2027-01-15 06:00 UTC", startedBy: "Ada Admin", startedById: x.who.ada.id, deadline: x.w.clock + 46 * H, ...over });
  it("read as they are; the first change upgrades the row and stores its customer notice with the deadline it had", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const old = started(x); await put(x, old); const v = await x.view("rosa", "INC-1"); expect(v).toMatchObject({ title: "Suspected exposure", status: "Investigating", reporter: "Ada Admin", leadId: null, legacyText: expect.stringContaining("earlier version") }); expect(v.notices).toEqual([expect.objectContaining({ id: "INC-1.n1", dueAt: old.deadline, status: "Waiting for decision" })]); expect(await row(x, "INC-1")).toEqual(old); expect(await all(x, "incident-notice")).toEqual([]);
    await x.did("rosa", "INC-1", "note", { text: "We are on it." }); expect(await row(x, "INC-1")).toMatchObject({ status: "Investigating", legacy: true, legacyDeadline: old.deadline, nextDueAt: old.deadline, needsDecision: true, awareAt: old.startedAt }); expect(await all<IncidentNotice>(x, "incident-notice")).toEqual([expect.objectContaining({ id: "INC-1.n1", dueAt: old.deadline })]); expect(x.tell("ben", /Decide whether the incident INC-1/)).toHaveLength(1);
    await x.did("ada", "INC-1", "details", { severity: "Low", type: "Other" }); await x.did("ada", "INC-1", "lead", { memberId: x.who.rosa.id }); await x.did("ben", "INC-1", "decide", { outcome: { ...x.BREACH, authority: false, customers: true }, reasons: x.reasons }); expect((await x.view("ada", "INC-1")).notices[0]).toMatchObject({ status: "Due", dueAt: old.deadline }); expect(await x.report()).toBe("INC-2");
  });
  it("a closed one stays closed, says that one person closed it, and does not change", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); await put(x, started(x, { closedAt: x.w.clock - H, closedBy: "Ada Admin", outcome: "False alarm in the end" })); const v = await x.view("rosa", "INC-1"); expect(v).toMatchObject({ status: "Closed", outcome: "False alarm in the end", legacyText: expect.stringContaining("One person closed it") }); expect((await x.op("ada", "INC-1", "note", { text: "One more" })).status).toBe(403);
    expect((await x.get("ada", "ws/data/incidents")).body).toMatchObject({ counts: { open: 0, decision: 0 } });
  });
  it("its deadline is reminded of, with the row upgraded", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); await put(x, started(x, { deadline: x.w.clock + 20 * H })); expect(await sweepIncidents(x.d, x.system(x.NORTH))).toEqual({ changed: 1, more: false, failed: 0 }); expect(x.tell("ada", /INC-1/).length).toBeGreaterThan(0); expect(await row(x, "INC-1")).toMatchObject({ status: "Investigating", legacy: true }); expect(await sweepIncidents(x.d, x.system(x.NORTH))).toEqual({ changed: 0, more: false, failed: 0 });
  });
});

describe("reminders that are due", () => {
  it("when half and three quarters of the time are gone, and once it is over: each once, to who handles and who decides, without a restricted title", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const id = await x.investigated("rosa", { restricted: true }); const count = () => x.tell("rosa", new RegExp(`${id}.*(?:time (?:is|are) gone|deadline has passed)`, "i")).length; const base = count(); x.outbox.length = 0;
    await runTick(x.d, ["incident-deadlines"]); expect(count()).toBe(base); let want = base; for (const at of [25, 20, 3]) { x.w.clock += at * H; want++; await runTick(x.d, ["incident-deadlines"]); await sweepIncidents(x.d, x.system(x.NORTH)); expect(count(), `after ${at} more hours`).toBe(want); }
    expect(x.tell("omar", new RegExp(id))).toHaveLength(0); expect(x.outbox.length).toBeGreaterThan(0); expect(x.outbox.every((m) => !`${m.subject} ${m.text}`.includes("Payroll") && m.to !== x.who.omar.email)).toBe(true); await x.later(0); const v = await x.view("rosa", id); expect(v.events.filter((e) => e.by === "System" && e.code === "notice.reminder")).toHaveLength(3);
  });
  it("a report nobody looked at for a day, once, and none after triage started; another company hears nothing", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const a = await x.report(), b = await x.report(); await x.did("ada", a, "move", { to: "Triage" }); const was = x.tell("rosa", new RegExp(b)).length; x.w.clock += 25 * H; await sweepIncidents(x.d, x.system(x.CONTOSO)); expect(x.tell("rosa", new RegExp(b))).toHaveLength(was); await sweepIncidents(x.d, x.system(x.NORTH)); await sweepIncidents(x.d, x.system(x.NORTH)); expect(x.tell("rosa", new RegExp(b))).toHaveLength(was + 1); expect(x.store.notices.filter((n) => n.userId === x.who.cara.id && n.text.includes(SECRET))).toEqual([]);
  });
  it("a report with personal data: the deadline's reminder says that nobody started the triage, in one message; on other days the report's own does", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.report("eve", { personalData: "yes", noticedAt: x.w.clock }); const codes = async () => (await all<{ incidentId: string; code: string }>(x, "incident-event")).map((e) => e.code).filter((c) => /reminder|waiting/.test(c)); const texts = (by: Name) => x.store.notices.filter((n) => n.userId === x.who[by].id).map((n) => n.text); const run = async (h: number) => { x.w.clock += h * H; x.store.notices.length = 0; x.outbox.length = 0; await sweepIncidents(x.d, x.system(x.NORTH)); await sweepIncidents(x.d, x.system(x.NORTH)); };
    await run(23); expect(x.store.notices).toEqual([]); await run(3); expect(await codes()).toEqual(["notice.reminder"]); for (const by of ["ada", "ben", "rosa"] as const) expect(texts(by)).toEqual([expect.stringMatching(/notice to customers.*Nobody has started the triage yet\.$/)]); expect(texts("eve")).toEqual([]); expect(x.outbox.filter((m) => m.to === x.who.ada.email)).toHaveLength(1);
    await run(11); expect(await codes()).toHaveLength(2); await run(12); expect(await codes()).toHaveLength(3); expect(texts("rosa")).toHaveLength(1); // three quarters, then over
    await x.later(0); await x.did("ada", id, "notice-sent", { noticeId: `${id}.n1`, sentAt: x.w.clock, channel: "Email" }); await run(25); expect((await codes()).at(-1)).toBe("triage.waiting"); expect(texts("rosa")).toEqual([expect.stringMatching(/still waits for triage\.$/)]);
  });
  it("a deadline's reminder leaves the report as it was: whoever has it open can start the triage, and the next check has nothing to do", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const id = await x.report("eve", { personalData: "yes", noticedAt: x.w.clock }); x.w.clock += 23 * H; await x.later(0); const open = (await x.view("ada", id))._v; x.w.clock += 3 * H;
    expect(await sweepIncidents(x.d, x.system(x.NORTH))).toMatchObject({ changed: 1 }); expect(x.tell("rosa", /Nobody has started the triage yet/)).toHaveLength(1); expect(await sweepIncidents(x.d, x.system(x.NORTH), { max: 1 })).toEqual({ changed: 0, more: false, failed: 0 }); // older than a day, and said today
    await x.later(0); const { handle } = await import("./confirmedHandle"); const { COOKIE } = await import("@/server/core");
    const r = await handle(x.d, { method: "POST", path: ["ws", "incidents", id, "move"], body: { to: "Triage" }, ip: "198.51.100.7", cookies: { [COOKIE]: x.who.ada.cookie }, headers: { origin: "https://app.example.test", "content-type": "application/json", "x-record-version": String(open) } }); expect(`${r.status} ${error(r)}`).toBe("200 ");
  });
  it("a little at a time, and it says that more is due", async () => {
    const x = await incidentWorld(["ada", "eve"]); for (let i = 0; i < 4; i++) await x.report(); x.w.clock += 25 * H; expect(await sweepIncidents(x.d, x.system(x.NORTH), { max: 3 })).toEqual({ changed: 3, more: true, failed: 0 }); expect(await sweepIncidents(x.d, x.system(x.NORTH), { max: 3 })).toEqual({ changed: 1, more: false, failed: 0 });
    expect(error(await x.get("eve", "ws/data/incidents"))).not.toBe("");
  });
});
