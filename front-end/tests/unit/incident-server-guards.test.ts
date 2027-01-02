import { describe, expect, it } from "vitest";
import { body, error, incidentWorld, type IncidentWorld, type Name } from "./incidentWorld";
import { sendMail } from "@/server/mail";

/* Incidents on the server: ways around a second person, a deadline or a restricted incident (SOD_MATRIX section 41). Synthetic people and companies only. */
const H = 3600_000; const WHY = "A good reason for it.";
const no = async (x: IncidentWorld, by: Name, id: string, op: string, b: Record<string, unknown>, status: number, re: RegExp) => { const r = await x.op(by, id, op, b); expect(`${r.status} ${error(r)}`).toMatch(re); expect(r.status).toBe(status); };
const row = (x: IncidentWorld, id: string) => x.d.ws.tx({ id: "", name: "System", role: "system", tenantId: x.NORTH, ip: "test" }, x.w.clock, async (t) => (await t.getMany<Record<string, unknown>>("incident", [id]))[0].data);
const offboard = (x: IncidentWorld, by: Name, who: Name, to: Name) => x.post(by, `ws/people/${x.who[who].id}/offboard`, { transferToId: x.who[to].id });

describe("restricted incidents", () => {
  it("somebody who led one that is over does not see it again when they come back", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve", "finn"]); const id = await x.reviewed("finn", "ben", { restricted: true }); const { requestId } = await x.did("finn", id, "close", { kind: "Resolved", text: "It was handled well." }); expect(error(await x.decide("ada", requestId, "approve"))).toBe("");
    expect((await x.get("finn", `ws/incidents/${id}`)).status).toBe(200); expect(error(await offboard(x, "ada", "finn", "ben"))).toBe(""); expect(await row(x, id)).toMatchObject({ status: "Closed", leadId: null, lead: "Finn Member", ledIds: [x.who.finn.id], accessIds: [] }); expect((await x.view("ada", id)).lead).toBe("Finn Member");
  });
  it("a Process Owner who is named on one does not make themselves its lead", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve", "finn"]); const id = await x.investigated("finn", { restricted: true }); await x.did("ada", id, "people", { add: [x.who.rosa.id] });
    await no(x, "rosa", id, "lead", { memberId: x.who.rosa.id }, 403, /only its lead or a Company Admin/); expect((await x.view("rosa", id)).can.lead).toMatch(/only its lead or a Company Admin/); await x.did("ada", id, "lead", { memberId: x.who.rosa.id });
  });
  it("its id is not told on an incident it is merged into, nor on the one it follows", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const into = await x.report("eve"), secret = await x.report("eve", { restricted: true }), plain = await x.report("eve"); await x.did("ada", into, "move", { to: "Triage" }); await x.did("ada", secret, "merge", { into, why: WHY }); await x.did("ada", plain, "merge", { into, why: WHY });
    await x.did("ada", into, "not-incident", { why: WHY }); const next = await x.report("ada", { restricted: true, followUpOf: into }); const events = (await x.view("omar", into)).events.map((e) => e.text).join("\n"); expect(events).toContain("Another incident was merged into this incident."); expect(events).toContain(`${plain} was merged into this incident.`); expect(events).toContain("A follow-up was reported."); expect(events).not.toContain(secret); expect(events).not.toContain(next);
    const activity = await x.get("omar", `ws/activity/incident/${into}`); expect(activity.status).toBe(200); expect(JSON.stringify(activity.body)).not.toContain(secret); expect(JSON.stringify(activity.body)).not.toContain(next);
  });
  it("is stored with the fields release 0.9.0 reads, without its title, its outcome or a name in them", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.report("eve", { restricted: true }); expect(await row(x, id)).toMatchObject({ summary: id, startedBy: "", deadline: expect.any(Number), started: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/) });
    await x.did("ada", id, "not-incident", { why: "It was in the drawer." }); const r = await row(x, id); expect(r).toMatchObject({ summary: id, startedBy: "", outcomeText: "It was in the drawer.", deadline: expect.any(Number) }); expect([r.outcome, r.closedBy]).toEqual([undefined, undefined]); expect(await x.view("ada", id)).toMatchObject({ outcome: "It was in the drawer.", closedBy: "Ada Admin" });
  });
});

describe("requests", () => {
  it("whoever asked to close takes it back, also without the module", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve", "finn"]); const id = await x.reviewed("finn"); const { requestId } = await x.did("finn", id, "close", { kind: "Resolved", text: "It was handled well." });
    expect((await x.decide("eve", requestId, "withdraw")).status).toBe(403); expect((await x.decide("finn", requestId, "approve")).status).toBe(403); expect(error(await x.decide("finn", requestId, "withdraw"))).toBe(""); expect((await x.view("finn", id)).requests).toEqual([]);
  });
  it("nobody asks to close while a breach decision waits, and it is confirmed only while whoever made it still decides", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve", "finn"]); await x.setting("two"); x.duty("finn", "privacy_officer"); const id = await x.investigated("rosa"); await x.did("rosa", id, "move", { to: "Contained", note: "It was locked from afar." }); await x.did("rosa", id, "move", { to: "Recovered", note: "A new laptop was issued." }); await x.did("rosa", id, "move", { to: "In review" });
    await x.did("rosa", id, "review", { impact: "Nobody was harmed at all.", rootCause: "The desk was not locked.", lessons: "Lock the desks at night.", noActionsWhy: "The desks are locked now." }); expect(await x.did("finn", id, "decide", { outcome: x.NONE, reasons: x.reasons })).toMatchObject({ status: "Waiting" });
    await no(x, "rosa", id, "close", { kind: "Resolved", text: "It was handled well." }, 403, /breach decision waits/); const rq = (await x.view("ada", id)).requests[0].id;
    x.duty("finn"); const r = await x.decide("ada", rq, "approve"); expect(`${r.status} ${error(r)}`).toMatch(/^403 .*can no longer decide about this incident/); expect((await x.view("ada", id)).decisions).toEqual([]); x.duty("finn", "privacy_officer"); expect(error(await x.decide("ada", rq, "approve"))).toBe(""); expect((await x.view("ada", id)).decisions).toHaveLength(1);
  });
});

describe("who decides", () => {
  it("an admin does not take the decision over: not by making the Privacy Officer the lead, nor by taking the duty or the role away, nor by offboarding somebody into it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve", "finn"]); x.duty("finn", "privacy_officer"); const id = await x.investigated("rosa"); await no(x, "ada", id, "lead", { memberId: x.who.finn.id }, 400, /only Privacy Officer/); expect((await x.view("ada", id)).people?.lead.map((m) => m.name)).not.toContain("Finn Member");
    const take = () => x.post("ada", `team/members/${x.who.finn.id}/duties`, { duty: "privacy_officer", on: false }); const role = () => x.post("ada", `team/members/${x.who.finn.id}/role`, { role: "auditor" });
    for (const r of [await take(), await role()]) { expect(`${r.status} ${error(r)}`).toMatch(/^409 An incident is open, and only Finn Member decides as Privacy Officer/); expect(error(r)).not.toContain(id); }
    await x.did("finn", id, "decide", { outcome: x.NONE, reasons: x.reasons }); expect((await take()).status).toBe(409); await no(x, "ada", id, "decide", { outcome: x.NONE, reasons: x.reasons }, 403, /The Privacy Officer decides this/); // nor to decide it anew
    x.duty("omar", "privacy_officer"); expect(body(await take())).toMatchObject({ pending: false });
  });
  it("nor by the answer no: the Privacy Officer does not lead then either, and no report is open while the duty goes", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve", "finn"]); x.duty("finn", "privacy_officer"); const id = await x.report("eve"); await x.did("ada", id, "move", { to: "Triage" }); await x.did("ada", id, "details", { severity: "Low", type: "Other" }); await x.did("ada", id, "personal-data", { answer: "no", why: WHY });
    await no(x, "ada", id, "lead", { memberId: x.who.finn.id }, 400, /only Privacy Officer/); const r = await x.post("ada", `team/members/${x.who.finn.id}/duties`, { duty: "privacy_officer", on: false }); expect(r.status).toBe(409);
  });
  it("a merge neither makes the Privacy Officer a former lead, nor takes the last confirmer of a decision that waits", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve", "finn"]); const id = await x.investigated("rosa", { personalData: "yes" }), dummy = await x.investigated("finn", { personalData: "no" }); x.duty("finn", "privacy_officer"); await no(x, "ada", dummy, "merge", { into: id, why: WHY }, 400, /no longer decide or confirm whether INC-1/);
    await x.get("finn", "ws/data/actionable"); await x.setting("two"); expect((await x.did("finn", id, "decide", { outcome: x.BREACH, reasons: x.reasons })).status).toBe("Waiting"); const a = await x.investigated("ada", { personalData: "no" }), b = await x.investigated("ben", { personalData: "no" }); await x.did("rosa", a, "merge", { into: id, why: WHY }); await no(x, "rosa", b, "merge", { into: id, why: WHY }, 400, /no longer decide or confirm/);
    expect(error(await x.decide("ben", (await x.view("ben", id)).requests[0].id, "approve"))).toBe("");
  });
  it("the last Company Admin who decides does not become the lead while somebody else could", async () => {
    const x = await incidentWorld(["ada", "rosa", "eve"]); await x.setting("admin"); const id = await x.investigated("rosa", { personalData: "yes" }); await no(x, "rosa", id, "lead", { memberId: x.who.ada.id }, 400, /only Company Admin who can decide/); await x.did("ada", id, "decide", { outcome: x.NONE, reasons: x.reasons });
  });
  it("whoever decides later is named and told by the sweep: a new Privacy Officer, and the next in line after the last one went", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "ana", "eve", "finn"]); x.regulated(); const id = await x.investigated("rosa", { personalData: "yes", restricted: true }); x.duty("finn", "privacy_officer"); x.duty("ana", "compliance_lead"); await no(x, "finn", id, "note", { text: "Hello there" }, 404, /not found/); x.outbox.length = 0;
    await x.get("ben", "ws/data/actionable"); expect(x.tell("finn", /Decide whether the incident INC-1/)).toHaveLength(1); expect(x.outbox.map((m) => [m.to, m.subject])).toEqual([[x.who.finn.email, "INC-1: decide whether it is a personal data breach"]]); expect(JSON.stringify((await x.get("finn", "ws/data/actionable")).body)).toContain("incident-decision:INC-1"); expect((await x.view("finn", id)).can.decide).toBeNull(); expect(x.tell("ana", /INC-1/)).toHaveLength(0);
    x.leave("finn"); await x.get("ben", "ws/data/actionable"); await x.get("ben", "ws/data/actionable"); expect(x.tell("ana", /Decide whether the incident INC-1/)).toHaveLength(1); await x.did("ana", id, "decide", { outcome: x.NONE, reasons: x.reasons });
  });
  it("offboarding the lead leaves the incident without one when the receiver is the last who decides by duty", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "ana", "eve"]); x.duty("omar", "privacy_officer"); const id = await x.investigated("ana"); expect(error(await offboard(x, "ada", "ana", "omar"))).toBe(""); expect(await row(x, id)).toMatchObject({ leadId: null, ledIds: [x.who.ana.id] }); await x.did("omar", id, "decide", { outcome: x.NONE, reasons: x.reasons });
  });
  it("a former lead neither moves the deadlines back nor sets a notice aside", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const id = await x.investigated("rosa", { personalData: "yes" }); await x.did("rosa", id, "lead", { memberId: x.who.omar.id }); const v = await x.view("rosa", id);
    await no(x, "rosa", id, "aware", { at: v.awareAt + 500, why: WHY }, 403, /nor anybody who led it/); const { noticeId } = await x.did("omar", id, "notice", { recipient: "other", name: "The insurer", dueAt: v.awareAt + 30 * H, source: "The policy we signed" }); await no(x, "rosa", id, "notice-waive", { noticeId, why: WHY }, 403, /You led this incident/); await x.did("ada", id, "notice-waive", { noticeId, why: WHY });
    await no(x, "omar", id, "notice", { recipient: "other", name: "The insurer", dueAt: 9e15, source: "The policy we signed" }, 400, /at most \d+ days/);
  });
});

describe("a notice about personal data", () => {
  it("is not set aside before the decision by raising the severity first", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.investigated("rosa", { personalData: "yes" }); const noticeId = `${id}.n1`; await x.did("ben", id, "details", { severity: "High" }); await no(x, "ben", id, "notice-waive", { noticeId, why: WHY }, 403, /breach decision settles/); expect((await x.view("ben", id)).notices[0].can.waive).toMatch(/breach decision settles/);
    await x.did("ada", id, "decide", { outcome: x.NONE, reasons: x.reasons }); await x.did("ben", id, "notice-waive", { noticeId, why: WHY });
  });
  it("comes back with the answer yes when it was set aside after the answer no", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "eve"]); const id = await x.report("eve"); await x.did("ada", id, "move", { to: "Triage" }); await x.did("ada", id, "details", { severity: "High", type: "Other" }); await x.did("ada", id, "personal-data", { answer: "no", why: WHY }); await x.did("ada", id, "details", { severity: "Low" }); await x.did("ada", id, "notice-waive", { noticeId: `${id}.n1`, why: WHY });
    await x.did("ada", id, "personal-data", { answer: "yes", why: WHY }); const v = await x.view("ada", id); expect(v.notices).toMatchObject([{ status: "Waiting for decision", dueAt: v.awareAt + 48 * H }]);
  });
});

describe("a merge", () => {
  it("takes over the answer, the earlier awareness and its deadline, the notices and who led it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const into = await x.report("eve"), id = await x.report("eve", { personalData: "yes", noticedAt: x.w.clock - 30 * H }); await no(x, "ada", id, "merge", { into, why: WHY }, 400, /Nobody has started the triage/);
    for (const k of [into, id]) await x.did("ada", k, "move", { to: "Triage" }); await x.did("ada", id, "details", { severity: "High", type: "Other" }); await x.did("ada", id, "notice", { recipient: "other", name: "The insurer", dueAt: x.w.clock + H, source: "The policy we signed" }); await x.did("ada", id, "merge", { into, why: WHY });
    const v = await x.view("ada", into); expect(v).toMatchObject({ severity: "High", personalData: "yes", awareAt: x.w.clock - 30 * H }); expect(v.notices.map((n) => [n.recipient, n.dueAt]).sort()).toEqual([["customers", v.awareAt + 48 * H], ["other", x.w.clock + H]]); expect((await x.view("ada", id)).notices.every((n) => n.status === "Not needed")).toBe(true);
  });
  it("not into one whose breach decision was made without it", async () => {
    const x = await incidentWorld(["ada", "ben", "rosa", "omar", "eve"]); const into = await x.investigated("rosa"); await x.did("ben", into, "decide", { outcome: x.NONE, reasons: x.reasons }); const id = await x.report("eve", { personalData: "yes" }); await no(x, "ada", id, "merge", { into, why: WHY }, 400, /already has a breach decision/);
  });
});

describe("emails", () => {
  it("about an incident still go when other emails used up the hour, and have a limit of their own", async () => {
    const x = await incidentWorld(["ada"]); const log = { tenantId: x.NORTH, actor: "System", ip: "test" }; const invoice = () => sendMail(x.d, x.who.ada.email, { t: "invoice", id: "INV-1", amount: "USD 1", due: "2027-02-01", link: "https://north.example/" } as Parameters<typeof sendMail>[2], log);
    const incident = () => sendMail(x.d, x.who.ada.email, { t: "incident", mail: { what: "decide", id: "INC-1", title: null }, link: "https://north.example/" }, log); for (let i = 0; i < 12; i++) await invoice(); expect(await invoice()).toMatchObject({ sent: false, reason: "rate limited" });
    for (let i = 0; i < 40; i++) expect(await incident()).toEqual({ sent: true }); expect(await incident()).toMatchObject({ reason: "rate limited" });
  });
});
