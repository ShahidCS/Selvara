import { describe, expect, it } from "vitest";
import { body, error, incidentWorld, type IncidentWorld, type Name } from "./incidentWorld";
import { runTick } from "@/server/scheduler";
import { sweepApprovals } from "@/server/ws/common";
import { INCIDENT_APPROVALS } from "@/lib/incidentKinds";
import type { IncidentsData } from "@/lib/incidentApi";

/* Incidents on the server: what a second person decides: closing, confirming a breach decision, and a notification rule (docs/security/SOD_MATRIX.md
   section 41). Synthetic people and companies only. */
const H = 3600_000; const CLOSE = { kind: "Resolved", text: "All was put right again." };
const no = async (r: Promise<{ status: number; body?: unknown }>, status: number, why: RegExp) => { const k = await r; expect(`${k.status} ${error(k)}`).toMatch(new RegExp(`^${status} .*(?:${why.source})`)); };

describe("closing", () => {
  it("is asked for when nothing is missing, decided by somebody else who sees it and never led it, and then nothing changes any more", async () => {
    const x = await incidentWorld(); const early = await x.investigated("rosa"); await no(x.op("rosa", early, "close", CLOSE), 403, /Start the review first. \d more points/); const id = await x.reviewed("rosa"); await no(x.op("rosa", id, "close", { kind: "Done", text: CLOSE.text }), 400, /outcome/); await no(x.op("rosa", id, "close", { ...CLOSE, text: "ok" }), 400, /outcome/);
    const { requestId } = await x.did("ada", id, "close", CLOSE); expect(x.store.auditLog.find((e) => e.action === "approval.incident.close.requested")!.target).toMatch(/^Close INC-2 \(/); for (const k of ["ben", "omar"] as const) expect(x.tell(k, /A request to close INC-2 waits/)).toHaveLength(1); for (const k of ["ada", "rosa", "ana", "eve"] as const) expect(x.tell(k, /A request to close/)).toHaveLength(0);
    for (const [op, b] of [["note", { text: "One more" }], ["details", { title: "Another" }], ["move", { to: "Investigating", note: "Something is new." }], ["lead", { memberId: x.who.ana.id }], ["decide", { outcome: x.NONE, reasons: x.reasons }], ["close", CLOSE], ["people", { add: [x.who.ana.id] }], ["restrict", {}]] as const) await no(x.op("ada", id, op, b), 403, /waiting for a decision/);
    await no(x.decide("ada", requestId, "approve"), 403, /you asked to close/); await no(x.decide("rosa", requestId, "approve"), 403, /you lead this incident/); await no(x.decide("rosa", requestId, "reject"), 403, /you lead this incident/); for (const k of ["ana", "eve", "bill", "aud", "ven", "vis"] as const) await no(x.decide(k, requestId, "approve"), 403, /Not permitted/); await no(x.decide("cara", requestId, "approve"), 404, /not found/);
    await no(x.decide("omar", requestId, "approve", "ok"), 400, /reason|10/); const r = await x.plain("POST", `ws/four-eyes/${requestId}/approve`, { reason: "Checked and agreed by me" }, x.who.omar.cookie); expect(r.status, "an ordinary request: no fresh confirmation").toBe(200);
    expect(await x.view("rosa", id)).toMatchObject({ status: "Closed", closedBy: "Omar Owner", outcome: CLOSE.text, outcomeKind: "Resolved", requests: [], gaps: [] }); expect((await x.receipt("eve", id)).state).toBe("closed"); await no(x.op("ada", id, "note", { text: "One more" }), 403, /no longer changes/); await no(x.decide("ben", requestId, "approve"), 403, /approved|decided/i);
  });
  it("a restricted one: no such request for somebody who does not see it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "ana", "eve"]); const id = await x.reviewed("rosa", "ben", { restricted: true }); const { requestId } = await x.did("rosa", id, "close", CLOSE); expect(x.tell("omar", /INC-1/)).toHaveLength(0);
    for (const d of ["approve", "reject"] as const) { const a = await x.decide("omar", requestId, d), b = await x.decide("omar", "11111111-1111-4111-8111-111111111111", d); expect([a.status, a.body]).toEqual([b.status, b.body]); } expect((await x.get("omar", "ws/data/actionable")).body).not.toMatchObject({ x: 1 }); expect(JSON.stringify((await x.get("omar", "ws/data/actionable")).body)).not.toContain("INC-1");
    expect((await x.decide("ben", requestId, "approve")).status).toBe(200);
  });
  it("whoever led it meanwhile decides nothing, and it is never closed with something missing", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const id = await x.reviewed("rosa"); await x.did("ada", id, "lead", { memberId: x.who.omar.id }); const { requestId } = await x.did("omar", id, "close", CLOSE); await no(x.decide("rosa", requestId, "approve"), 403, /you led this incident/);
    // behind the route's back: the lead is gone while the request waits (somebody left the company)
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const r = (await t.get("incident", id))!; await t.update("incident", id, { ...r.data, leadId: null, lead: null }, r.version); }); await no(x.decide("ben", requestId, "approve"), 403, /Choose a lead/);
    expect((await x.view("ada", id)).status).toBe("In review"); await no(x.decide("omar", requestId, "reject"), 403, /you asked to close/); expect((await x.decide("ben", requestId, "reject")).status).toBe(200); expect((await x.view("ada", id)).requests).toEqual([]);
  });
  it("refused when nobody could approve it; rejected, withdrawn or run out, the incident goes on", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.reviewed("rosa"); x.leave("ben"); await no(x.op("ada", id, "close", CLOSE), 403, /Nobody else could approve this/); x.leave("ben", "Active");
    const a = await x.did("ada", id, "close", CLOSE); expect((await x.decide("ben", a.requestId, "reject", "The impact is not complete.")).status).toBe(200); let v = await x.view("ada", id); expect(v.events[0]).toMatchObject({ code: "close.ended", text: expect.stringContaining("The impact is not complete.") }); expect(x.tell("ada", /rejected: Close INC-1/)[0].text).not.toContain("complete");
    const b = await x.did("ada", id, "close", CLOSE); await no(x.decide("ben", b.requestId, "withdraw"), 403, /Only the requester/); expect((await x.decide("ada", b.requestId, "withdraw")).status).toBe(200); await x.did("ada", id, "note", { text: "It goes on." });
    await x.did("ada", id, "close", CLOSE); await x.later(73 * H); await x.did("ada", id, "note", { text: "Nobody decided." }); v = await x.view("ada", id); expect(v.events.filter((e) => e.code === "close.ended").map((e) => e.by)).toEqual(["System", "Ada Admin", "Ben Admin"]); expect(x.log("approval.incident.close.expired")).toHaveLength(1);
  });
  it("a request that ran out reaches the timeline whoever finds it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.reviewed("rosa"); await x.did("ada", id, "close", CLOSE); x.w.clock += 73 * H; await runTick(x.d, ["approval-reminders"]); await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => sweepApprovals(t, [...INCIDENT_APPROVALS])); await x.later(0);
    expect((await x.view("ada", id)).events.filter((e) => e.code === "close.ended")).toHaveLength(1);
  });
  it("on the Regulated plan a Compliance Lead or a Process Owner closes it, not a Company Admin", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "ana", "eve"]); x.regulated(); x.duty("ana", "compliance_lead"); const id = await x.reviewed("rosa", "ana"); expect((await x.view("ada", id)).decisions[0].as).toBe("compliance_lead"); const { requestId } = await x.did("rosa", id, "close", CLOSE); expect(x.tell("ben", /A request to close/)).toHaveLength(0); for (const k of ["omar", "ana"] as const) expect(x.tell(k, /A request to close/)).toHaveLength(1);
    await no(x.decide("ben", requestId, "approve"), 403, /Regulated plan/); expect((await x.decide("ana", requestId, "approve")).status).toBe(200); expect((await x.view("ada", id)).closedBy).toBe("Ana Analyst");
  });
  it("on the Regulated plan, without a Privacy Officer or a Compliance Lead, another Company Admin decides the breach, and the record says why", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); x.regulated(); const id = await x.reviewed("rosa", "ben"); expect((await x.view("ada", id)).decisions[0]).toMatchObject({ as: "admin", decider: "Ben Admin", fallbackWhy: expect.stringMatching(/No active member holds the Privacy Officer duty.*No active member holds the Compliance Lead duty/) });
  });
});

describe("two people for a breach decision", () => {
  const two = async (...only: Name[]) => { const x = await incidentWorld(only.length ? only : ["ada", "ben", "rosa", "omar", "finn", "eve"]); await x.setting("two"); return x; };
  it("the first decision waits; a second Company Admin confirms it with reasons of their own", async () => {
    const x = await two(); x.duty("finn", "privacy_officer"); const id = await x.investigated("rosa", { restricted: true }); expect(await x.did("finn", id, "decide", { outcome: x.BREACH, reasons: x.reasons })).toMatchObject({ status: "Waiting" }); const v = await x.view("ada", id); expect(v).toMatchObject({ decisions: [], breach: { missing: true } }); expect(v.notices.every((n) => n.status === "Waiting for decision")).toBe(true); const q = v.requests[0];
    expect(q).toMatchObject({ title: `Confirm the breach decision of ${id}`, block: null, what: { kind: "breach", reasons: x.reasons, decider: "Finn Member" } }); await no(x.op("finn", id, "decide", { outcome: x.NONE, reasons: x.reasons }), 403, /waiting for a second Company Admin/); for (const k of ["ada", "ben"] as const) expect(x.tell(k, /waits for a second Company Admin/)).toHaveLength(1);
    await no(x.op("ada", id, "lead", { memberId: x.who.finn.id }), 400, /decided whether/); await no(x.decide("omar", q.id, "approve"), 404, /not found/); await no(x.decide("finn", q.id, "approve"), 403, /Not permitted/); expect((await x.plain("POST", `ws/four-eyes/${q.id}/approve`, { reason: "I read the same report." }, x.who.ada.cookie)).body).toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect((await x.decide("ada", q.id, "approve", "I read the same report.")).status).toBe(200); const done = await x.view("ada", id); expect(done.decisions).toEqual([expect.objectContaining({ id: `${id}.d1`, decider: "Finn Member", confirmedBy: "Ada Admin", confirmedWhy: "I read the same report.", reasons: x.reasons, inForce: true })]); expect(done.notices.find((n) => n.recipient === "authority")!.status).toBe("Due"); expect(x.audit()).not.toMatch(/same report|not encrypted/);
  });
  it("never confirmed by who decided, who leads or who led; rejected, it can be decided again; a merge or an end waits for it", async () => {
    const x = await two("ada", "ben", "rosa", "omar", "eve"); await x.person("dora@north.example", "Dora Admin", [x.NORTH, "admin"]); const dora = { cookie: await x.signIn("dora@north.example") }; const id = await x.report(); await x.did("rosa", id, "move", { to: "Triage" }); await x.did("ada", id, "decide", { outcome: x.NONE, reasons: x.reasons }); const q = (await x.view("ada", id)).requests[0];
    await no(x.op("rosa", id, "not-incident", { why: "It was nothing at all" }), 403, /waiting for a second/); await no(x.op("rosa", id, "merge", { into: "INC-9", why: "The same as before" }), 403, /waiting for a second/); await no(x.op("rosa", id, "personal-data", { answer: "no", why: "It was brand new" }), 403, /waiting for a second/); await no(x.decide("ada", q.id, "approve"), 403, /you made this decision/); await no(x.decide("rosa", q.id, "approve"), 403, /second Company Admin/);
    await x.did("rosa", id, "details", { severity: "Low", type: "Other" }); await x.did("rosa", id, "lead", { memberId: x.who.ben.id }); await x.did("ben", id, "move", { to: "Investigating" }); await x.did("rosa", id, "lead", { memberId: x.who.omar.id }); await no(x.decide("ben", q.id, "approve"), 403, /you led this incident/);
    expect((await x.call("POST", `ws/four-eyes/${q.id}/reject`, { reason: "It was not checked enough." }, dora.cookie)).status).toBe(200); const v = await x.view("omar", id); expect(v.decisions).toEqual([]); expect(v.breach.missing).toBe(true); expect(v.events[0].text).toContain("It was not checked enough."); await x.did("ada", id, "decide", { outcome: x.NONE, reasons: x.reasons });
  });
  it("a decision nobody confirmed in time is gone: the next one is made at once, and the timeline says why", async () => {
    const x = await two(); const id = await x.investigated("rosa"); await x.did("ada", id, "decide", { outcome: x.NONE, reasons: x.reasons }); await x.later(31 * 24 * H); expect(await x.did("ada", id, "decide", { outcome: x.BREACH, reasons: x.reasons })).toMatchObject({ status: "Waiting" });
    const v = await x.view("ada", id); expect(v.decisions).toEqual([]); expect(v.requests).toHaveLength(1); expect(v.events.find((e) => e.code === "decision.rejected" || /in time|expired|ran out/i.test(e.text))).toMatchObject({ by: "System" });
  });
  it("not confirmed once the person who decided left the company, and nobody can decide where nobody could confirm", async () => {
    const x = await two(); x.duty("finn", "privacy_officer"); const id = await x.investigated("rosa"); await x.did("finn", id, "decide", { outcome: x.NONE, reasons: x.reasons }); const q = (await x.view("ada", id)).requests[0]; x.leave("finn"); await no(x.decide("ada", q.id, "approve"), 403, /can no longer decide/); expect((await x.view("ada", id)).decisions).toEqual([]);
    const y = await two("ada", "rosa", "eve"); const k = await y.investigated("rosa"); await no(y.op("ada", k, "decide", { outcome: y.NONE, reasons: y.reasons }), 403, /Nobody can (confirm|decide)/);
  });
});

describe("notification rules", () => {
  const R = { name: "Tell the authority", recipient: "authority", recipientName: "Test authority", hours: 72, personalData: true, minSeverity: null, source: "Synthetic law, Article 1" };
  const data = async (x: IncidentWorld, k: Name) => body<IncidentsData>(await x.get(k, "ws/data/incidents"));
  const rule = async (x: IncidentWorld, id: string, k: Name = "ada") => (await data(x, k)).rules.find((r) => r.id === id)!;
  const roleOp = (x: IncidentWorld, k: Name, id: string, op: string, b: Record<string, unknown> = {}) => x.post(k, `ws/incident-rules/${id}/${op}`, b);
  it("a draft has no effect until a Company Admin who wrote nothing of it confirms it, with a fresh confirmation", async () => {
    const x = await incidentWorld(); for (const k of ["ana", "eve", "bill", "aud", "ven", "vis"] as const) await no(x.post(k, "ws/incident-rules", R), 403, /./); await no(x.post("rosa", "ws/incident-rules", { ...R, hours: 0 }), 400, /whole number/); await no(x.post("rosa", "ws/incident-rules", {}), 400, /name/); expect(body(await x.post("rosa", "ws/incident-rules", R))).toEqual({ id: "NR-1", version: 1 });
    await x.investigated("rosa"); expect((await x.view("ada", "INC-1")).notices.map((n) => n.ruleId)).toEqual(["NR-0"]); expect((await roleOp(x, "ada", "NR-1", "edit", { ...R, hours: 48 })).status).toBe(200); expect((await roleOp(x, "rosa", "NR-1", "submit")).status).toBe(200); await no(roleOp(x, "rosa", "NR-1", "edit", R), 403, /waits for confirmation/);
    const q = (await rule(x, "NR-1", "ben")).request!; expect(q).toMatchObject({ title: "Notification rule NR-1, version 1", block: null }); await no(x.decide("ada", q.id, "approve"), 403, /wrote, changed or submitted/); await no(x.decide("omar", q.id, "approve"), 403, /Only a Company Admin/); expect((await x.plain("POST", `ws/four-eyes/${q.id}/approve`, { reason: "Checked and agreed by me" }, x.who.ben.cookie)).body).toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect((await x.decide("ben", q.id, "approve")).status).toBe(200); expect(await rule(x, "NR-1")).toMatchObject({ status: "In force", hours: 48, confirmedBy: "Ben Admin", editors: [] }); expect((await x.view("ada", "INC-1")).notices, "what exists does not change").toHaveLength(1); const next = await x.investigated("rosa"); expect((await x.view("ada", next)).notices.map((n) => n.ruleId)).toEqual(["NR-0", "NR-1"]);
  });
  it("a rule in force stays while its next version waits, and comes back when it is rejected, withdrawn or not decided", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const z = { ...R, name: "Customer notice", recipient: "customers", recipientName: "Customers", hours: 24 }; expect(body(await roleOp(x, "rosa", "NR-0", "edit", z))).toEqual({ id: "NR-0", version: 1 }); expect(await rule(x, "NR-0")).toMatchObject({ status: "In force", hours: 48, draft: { hours: 24, status: "Draft" } });
    await roleOp(x, "rosa", "NR-0", "submit"); let q = (await rule(x, "NR-0")).request!; expect(q.title).toBe("Notification rule NR-0, version 2"); await x.decide("ada", q.id, "reject", "The contract says 48 hours."); expect(await rule(x, "NR-0")).toMatchObject({ hours: 48, version: 1, request: null, draft: { status: "Draft" } });
    await roleOp(x, "rosa", "NR-0", "submit"); await x.later(8 * 24 * H); expect(await rule(x, "NR-0")).toMatchObject({ hours: 48, request: null, draft: { status: "Draft" } }); expect(x.log("incident.rule.request.expired")).toHaveLength(1); await roleOp(x, "rosa", "NR-0", "submit"); q = (await rule(x, "NR-0")).request!; expect((await x.decide("ben", q.id, "approve")).status).toBe(200); expect(await rule(x, "NR-0")).toMatchObject({ hours: 24, version: 2, draft: null });
    await roleOp(x, "rosa", "NR-0", "retire"); q = (await rule(x, "NR-0")).request!; expect(q.what).toEqual({ kind: "rule", ruleId: "NR-0", retire: true }); await no(x.decide("rosa", q.id, "approve"), 403, /submitted|Only a Company Admin/); await x.decide("rosa", q.id, "withdraw"); expect((await rule(x, "NR-0")).request).toBeNull(); await roleOp(x, "rosa", "NR-0", "retire"); q = (await rule(x, "NR-0")).request!; expect((await x.decide("ada", q.id, "approve")).status).toBe(200);
    expect((await rule(x, "NR-0")).status).toBe("Retired"); await no(roleOp(x, "rosa", "NR-0", "edit", z), 403, /retired/); const id = await x.investigated("rosa"); expect((await x.view("ada", id)).notices).toEqual([]);
  });
  it("discarding a draft, the limit, an unknown rule, and a request nobody else could confirm", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); await x.post("ada", "ws/incident-rules", R); await no(roleOp(x, "ada", "NR-1", "submit"), 403, /Nobody else could confirm/); expect(body(await roleOp(x, "rosa", "NR-1", "discard"))).toEqual({ id: "NR-1", version: 0 }); await no(roleOp(x, "rosa", "NR-1", "edit", R), 404, /not found/); await no(roleOp(x, "rosa", "NR-0", "discard"), 403, /no draft/); await no(roleOp(x, "rosa", "NR-0", "toString"), 404, /not found/);
    const r = await Promise.all(Array.from({ length: 52 }, () => x.post("rosa", "ws/incident-rules", R))); expect(r.filter((k) => k.status === 200)).toHaveLength(49); await no(x.post("rosa", "ws/incident-rules", R), 403, /At most 50/); expect(x.audit()).not.toContain("Synthetic law");
  });
  it("on the Regulated plan a Compliance Lead confirms it, and reads in My Work what it changes", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve"]); x.regulated(); await x.post("ada", "ws/incident-rules", R); await no(roleOp(x, "ada", "NR-1", "submit"), 403, /Compliance Lead duty/); x.duty("ana", "compliance_lead"); expect((await roleOp(x, "ada", "NR-1", "submit")).status).toBe(200); const q = (await rule(x, "NR-1")).request!; await no(x.decide("ben", q.id, "approve"), 403, /Compliance Lead/);
    const work = JSON.stringify((await x.get("ana", "ws/data/actionable")).body); expect(work).toContain("NR-1, version 1"); expect(work).toContain("72 hours"); expect((await x.decide("ana", q.id, "approve")).status).toBe(200); expect((await rule(x, "NR-1")).status).toBe("In force");
  });
});
