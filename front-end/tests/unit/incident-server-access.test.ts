import { describe, expect, it } from "vitest";
import { body, error, incidentWorld, SECRET, type Name } from "./incidentWorld";
import { INCIDENT_OPS, type IncidentsData, type LinkedAnswer } from "@/lib/incidentApi";

/* Incidents on the server: who reports, who sees one, and what everybody else gets (docs/security/SOD_MATRIX.md section 41). Driven through `handle` as
   /api runs it. Synthetic people and companies only. */
const ROLES: Name[] = ["ada", "ben", "rosa", "omar", "ana", "eve", "finn", "bill", "aud", "ven", "vis"];

describe("reporting an incident", () => {
  it("every internal role reports; external auditors, vendor contacts and visitors do not", async () => {
    const x = await incidentWorld(); const sent = { title: SECRET, description: "A synthetic laptop was taken from a desk.", noticedAt: x.w.clock - 1000, personalData: "unknown", restricted: false };
    for (const k of ROLES) { const r = await x.post(k, "ws/incident-reports", sent); expect(`${k} ${r.status}`).toBe(`${k} ${["aud", "ven", "vis"].includes(k) ? 403 : 200}`); }
  });
  it("checks what was written, and fills in what was left out with the careful answer", async () => {
    const x = await incidentWorld(["ada", "eve"]); const ok = { title: "Lost phone", description: "A phone was lost on a train." };
    for (const bad of [{ title: "" }, { title: "x".repeat(161) }, { description: "short" }, { description: "x".repeat(4001) }, { noticedAt: x.w.clock + 60_000 }, { noticedAt: "yesterday" }, { personalData: "perhaps" }, { restricted: "yes" }]) expect((await x.post("eve", "ws/incident-reports", { ...ok, ...bad })).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    const r = await x.post("eve", "ws/incident-reports", ok); expect(body<{ id: string; text: string }>(r)).toMatchObject({ id: "INC-1", text: expect.stringContaining("INC-1") });
    expect(await x.view("ada", "INC-1")).toMatchObject({ status: "Reported", personalData: "unknown", restricted: false, noticedAt: x.w.clock, awareAt: x.w.clock, reporter: "Eve Member", leadId: null });
  });
  it("tells Company Admins and Process Owners in the app and by email; a confidential one only Company Admins, without its title", async () => {
    const x = await incidentWorld(["ada", "rosa", "ana", "eve"]); await x.report("eve");
    for (const k of ["ada", "rosa"] as const) { expect(x.tell(k, /INC-1 \(Payroll laptop stolen\)/)).toHaveLength(1); expect(x.outbox.filter((m) => m.to === x.who[k].email && m.subject.includes("INC-1"))).toHaveLength(1); }
    expect(x.tell("ana", /INC-1/)).toHaveLength(0); expect(x.tell("eve", /INC-1/)).toHaveLength(0); x.outbox.length = 0;
    await x.report("eve", { restricted: true }); expect(x.tell("rosa", /INC-2/)).toHaveLength(0); const [n] = x.tell("ada", /INC-2/); expect(n.text).not.toContain("Payroll"); expect(n.link).toBe("/ws/incidents/INC-2");
    expect(x.outbox).toHaveLength(1); expect(`${x.outbox[0].subject} ${x.outbox[0].text}`).not.toContain("Payroll"); expect(x.outbox[0].to).toBe(x.who.ada.email);
  });
  it("stops at 20 reports that wait, also when several arrive together", async () => {
    const x = await incidentWorld(["ada", "eve"]); for (let i = 0; i < 18; i++) await x.report("eve");
    const many = await Promise.all(Array.from({ length: 4 }, () => x.post("eve", "ws/incident-reports", { title: "One more", description: "Something else went wrong." }))); expect(many.filter((r) => r.status === 200)).toHaveLength(2); expect(error(many.find((r) => r.status !== 200)!)).toMatch(/already have 20 reports/);
    await x.did("ada", "INC-1", "move", { to: "Triage" }); await x.report("eve");
  });
  it("a follow-up only of one that ended and the person sees; it is on both timelines", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const id = await x.report("eve"); const b = { title: "It came back", description: "The same thing happened again.", followUpOf: id };
    expect(error(await x.post("ada", "ws/incident-reports", b))).toMatch(/still open/); await x.did("ada", id, "not-incident", { why: "It was found in a drawer." });
    expect((await x.post("eve", "ws/incident-reports", b)).status).toBe(404); expect((await x.post("ada", "ws/incident-reports", { ...b, followUpOf: "INC-99" })).status).toBe(404);
    const next = body<{ id: string }>(await x.post("ada", "ws/incident-reports", b)).id; expect((await x.view("ada", next)).followUpOf).toEqual({ id, opens: true }); const was = await x.view("ada", id);
    expect(was.followUps).toEqual([{ id: next, opens: true }]); expect(was.events[0]).toMatchObject({ code: "follow-up" });
    const hidden = body<{ id: string }>(await x.post("ada", "ws/incident-reports", { ...b, restricted: true })).id; expect((await x.view("rosa", id)).followUps).toEqual([{ id: next, opens: true }]); expect((await x.view("ada", id)).followUps.map((f) => f.id)).toContain(hidden);
  });
});

describe("who sees an incident", () => {
  it("Company Admins and Process Owners; the reporter their receipt; nobody else, and never another company", async () => {
    const x = await incidentWorld(); const id = await x.report("eve");
    for (const k of ROLES) { const r = await x.get(k, `ws/incidents/${id}`); const want = ["ada", "ben", "rosa", "omar"].includes(k) ? "record" : k === "eve" ? "receipt" : 404; expect(r.status === 200 ? body<{ kind: string }>(r).kind : r.status, k).toBe(want); }
    const other = await x.get("cara", `ws/incidents/${id}`); const none = await x.get("ana", "ws/incidents/INC-77"); expect(other.status).toBe(404); expect(other.body).toEqual(none.body); expect(body<{ error: string }>(none).error).toBe("Incident not found.");
  });
  it("the receipt holds the reporter's own title and where it stands, and nothing of who handles it or a later title", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const id = await x.investigated("rosa"); await x.did("ada", id, "details", { title: "Insider theft by a colleague" });
    const r = await x.receipt("eve", id); expect(Object.keys(r).sort()).toEqual(["id", "kind", "label", "reportedAt", "state", "text", "title"]); expect(r).toMatchObject({ title: SECRET, state: "handled" }); expect(JSON.stringify(r)).not.toMatch(/Rosa|Ada|Insider/);
  });
  it("a restricted one: the people named on it and Company Admins. Nobody else learns that it exists", async () => {
    const x = await incidentWorld(); const id = await x.report("eve", { restricted: true }); const none = await x.op("rosa", "INC-99", "note", { text: "x" });
    for (const k of ROLES) expect((await x.get(k, `ws/incidents/${id}`)).status, k).toBe(["ada", "ben", "eve"].includes(k) ? 200 : 404);
    for (const k of ["rosa", "ana", "eve", "aud", "ven", "vis", "cara"] as const) for (const o of INCIDENT_OPS) { const r = await x.op(k, id, o, { text: "A note", to: "Triage" }); expect(`${k} ${o} ${r.status} ${error(r)}`).toBe(`${k} ${o} ${none.status} ${error(none)}`); }
    await x.did("ada", id, "people", { add: [x.who.ana.id] }); expect((await x.view("ana", id)).path).toBe(`/ws/work/${id}`); await x.did("ana", id, "note", { text: "I saw it happen." });
    await x.did("ada", id, "people", { remove: [x.who.ana.id] }); expect((await x.get("ana", `ws/incidents/${id}`)).status).toBe(404);
    expect(x.tell("ana", new RegExp(id))[0].text).not.toContain("Payroll");
  });
  it("counts, the register and links leave out what the person does not see", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve"]); const open = await x.investigated("rosa"); const shut = await x.investigated("ana", { restricted: true });
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { await t.insert("risk", "R-1", { id: "R-1", title: "Synthetic risk" }); });
    for (const id of [open, shut]) { await x.did("ada", id, "attach", { kind: "risk", id: "R-1" }); await x.did("ben", id, "decide", { outcome: x.NONE, reasons: x.reasons }); }
    const read = async (k: Name) => body<IncidentsData>(await x.get(k, "ws/data/incidents")); const mine = await read("rosa"), all = await read("ada");
    expect(mine.counts.open).toBe(1); expect(all.counts.open).toBe(2); expect(mine.decisions.map((d) => d.incidentId)).toEqual([open]); expect(all.decisions.map((d) => d.incidentId).sort()).toEqual([open, shut].sort()); expect(JSON.stringify(mine)).not.toContain(shut);
    const links = async (k: Name) => body<LinkedAnswer>(await x.get(k, "ws/incidents/linked/risk/R-1")).incidents.map((i) => i.id); expect(await links("rosa")).toEqual([open]); expect((await links("ada")).sort()).toEqual([open, shut].sort()); expect(await links("ana")).toEqual([shut]);
    expect((await x.get("eve", "ws/incidents/linked/risk/R-1")).status).toBe(403); expect((await x.get("ada", "ws/incidents/linked/person/R-1")).status).toBe(404); expect(body<LinkedAnswer>(await x.get("ada", "ws/incidents/linked/risk/R-2")).incidents).toEqual([]);
  });
  it("the module's data opens for Company Admins and Process Owners only", async () => {
    const x = await incidentWorld(); for (const k of ROLES) expect((await x.get(k, "ws/data/incidents")).status, k).toBe(["ada", "ben", "rosa", "omar"].includes(k) ? 200 : 403);
    expect((await x.get("ada", "ws/data/incidents?decisionsAfter=forged")).status).toBe(400);
  });
  it("the register goes on page by page, and a decision whose incident is gone is read by Company Admins only", async () => {
    const x = await incidentWorld(["ada", "rosa"]); const id = "INC-900";
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { for (let i = 101; i <= 152; i++) await t.insert("incident-decision", `${id}.d${i}`, { id: `${id}.d${i}`, incidentId: id, at: i, deciderId: x.who.ada.id, decider: "Ada Admin", as: "admin", setting: "admin", outcome: x.NONE, reasons: x.reasons, severity: null, type: null, awareAt: 1 }); });
    const one = body<IncidentsData>(await x.get("ada", "ws/data/incidents")); expect(one.decisions).toHaveLength(50); expect(one.decisions[0]).toMatchObject({ id: `${id}.d152`, gone: true, path: null }); expect(Buffer.from(one.decisionsNext!, "base64url").toString("latin1")).not.toContain("INC");
    const two = body<IncidentsData>(await x.get("ada", `ws/data/incidents?decisionsAfter=${one.decisionsNext}`)); expect(two.decisions.map((d) => d.id)).toEqual([`${id}.d102`, `${id}.d101`]); expect(two.decisionsNext).toBeNull();
    expect(body<IncidentsData>(await x.get("rosa", "ws/data/incidents")).decisions).toEqual([]);
  });
});

describe("what leaves the incident", () => {
  it("the audit log and the requests hold ids and codes: never a title, a reason, free text or who is affected", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "ana", "eve"]); const W = "zebra"; const id = await x.reviewed("rosa", "ben", { restricted: false, title: `${SECRET} ${W}`, description: `What happened ${W} ${W}` });
    await x.did("ada", id, "note", { text: `A note ${W}` }); await x.did("ada", id, "aware", { at: x.w.clock - 5000, why: `Known earlier ${W}` }); await x.did("ada", id, "details", { title: `New ${W}`, description: `More words ${W}` }); await x.did("ada", id, "assessment", { people: W });
    await x.did("ada", id, "ask-decision", { why: `Look again ${W}` }); await x.did("ben", id, "decide", { outcome: x.NONE, reasons: `Decided again because of ${W}` }); await x.did("ada", id, "restrict"); await x.did("ada", id, "unrestrict", { why: `Open it again ${W}` });
    const { requestId } = await x.did("rosa", id, "close", { kind: "Resolved", text: `All is well ${W}` }); expect(error(await x.decide("omar", requestId, "reject", `Not yet complete ${W}`))).toBe("");
    const again = await x.did("rosa", id, "close", { kind: "Resolved", text: `All is well now ${W}` }); expect(error(await x.decide("omar", again.requestId, "approve", `Agreed and checked ${W}`))).toBe("");
    const mine = x.store.auditLog.filter((e) => /incident|email/i.test(`${e.action} ${e.target}`)); expect(mine.length).toBeGreaterThan(20); const all = JSON.stringify(x.store.auditLog); expect(all).not.toContain(W); expect(all).not.toContain("Payroll"); expect(x.store.auditLog.filter((e) => e.action.startsWith("incident.")).every((e) => e.recordId === id)).toBe(true);
    const events = (await x.view("ada", id)).events.map((e) => e.text).join("\n"); expect(events).toContain(`Not yet complete ${W}`); // it stays with the incident
    expect(x.store.notices.every((n) => !n.text.includes("Not yet complete"))).toBe(true); expect(x.outbox.every((m) => !m.text.includes("Look again"))).toBe(true);
  });
  it("its reporter hears every end in neutral words, with the way to My Work", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); const a = await x.report(), b = await x.report(), c = await x.report(); await x.did("ada", a, "not-incident", { why: "A zebra was mistaken for it." }); await x.did("ada", c, "move", { to: "Triage" }); await x.did("ada", b, "merge", { into: c, why: "The same zebra was seen twice." });
    const told = x.tell("eve", /INC-/); expect(told.map((n) => n.text)).toEqual([expect.stringMatching(/INC-1 was looked at. It was not an incident/), expect.stringMatching(/INC-2 is handled together with another report/)]); expect(told.every((n) => n.link === "/ws/work" && !/zebra|INC-3|Ada/.test(n.text))).toBe(true);
  });
});
