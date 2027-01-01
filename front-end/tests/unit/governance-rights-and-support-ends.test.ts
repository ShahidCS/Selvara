import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Company, body, errorOf, type Who } from "./companyFixture";

/* SOD_MATRIX sections 2 and 24: the right to manage governance settings stands only while the person is an active Company Admin, and the end
   of every support session is in both logs, once, with its cause (migration 0051; the stand-ins mirror it). Synthetic people only. */
const MIN = 60_000; const HOUR = 60 * MIN; const WHY = "Checked with the head of the team"; const SUSPEND = "Under review by the people team";
const CRON = "c".repeat(40); let had: string | undefined; let c: Company;
beforeEach(() => { c = new Company(); had = process.env.CRON_SECRET; process.env.CRON_SECRET = CRON; });
afterEach(() => { if (had === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = had; });

describe("the right to manage governance settings", () => {
  let jordan: Who; let casey: Who; let taylor: Who;
  beforeEach(async () => {
    jordan = await c.member("Jordan", "admin"); casey = await c.member("Casey", "admin"); taylor = await c.member("Taylor", "admin");
    const m = c.dir.memberships.find((x) => x.userId === jordan.id)!; m.designation = "owner";
    await c.ok("POST", "team/governance/delegates", { userId: casey.id, delegated: true }, jordan);
  });
  const delegates = async () => (await c.ok<{ delegates: string[] }>("GET", "team/governance", {}, jordan)).delegates;
  const ended = async () => {
    expect(await delegates()).toEqual([]);
    expect(c.logged("governance.delegate.removed")).toEqual([expect.objectContaining({ actor: "System", target: `${casey.person}; no longer an active Company Admin`, tenantId: c.id, space: "ws", cat: "Access" })]);
  };
  const role = async (to: string) => {
    const r = await c.ok<{ pending: boolean; id: string }>("POST", `team/members/${casey.id}/role`, { role: to }, jordan);
    if (r.pending) await c.ok("POST", `team/approvals/${r.id}/approve`, { reason: WHY }, taylor);
  };
  it("ends with a role change, and does not come back with the role", async () => {
    expect(await delegates()).toEqual([casey.id]);
    await role("employee"); await ended();
    c.dir.memberships.find((m) => m.userId === casey.id)!.role = "admin"; expect(await delegates()).toEqual([]);
  });
  it("ends with a suspension; after resuming the Company Owner gives it again", async () => {
    await c.ok("POST", `ws/members/${casey.id}/suspend`, { reason: SUSPEND }, jordan); await ended();
    const at = { at: c.clock, actor: "Test", action: "test", target: "", cat: "Access", space: "ws" as const, ip: "system", tenantId: c.id };
    expect(await c.dir.resumeMember(c.id, "", casey.id, "admin", c.clock, at)).toBe(true); await ended();
    await c.ok("POST", "team/governance/delegates", { userId: casey.id, delegated: true }, jordan); expect(await delegates()).toEqual([casey.id]);
  });
  it("ends when the identity provider changes the role, and when the membership ends", async () => {
    const at = { at: c.clock, actor: "SCIM", action: "test", target: "", cat: "Access", space: "ws" as const, ip: "system", tenantId: c.id };
    await c.ok("POST", "team/governance/delegates", { userId: taylor.id, delegated: true }, jordan);
    await c.dir.setRole(c.id, "", casey.id, "admin", "analyst", c.clock, at); expect(await delegates()).toEqual([taylor.id]);
    await c.dir.removeMember(c.id, "", taylor.id, "Left", c.clock, at); expect(await delegates()).toEqual([]);
    expect(c.logged("governance.delegate.removed").map((x) => x.target.split(";")[0])).toEqual([casey.person, taylor.person]);
  });
  it("counts only active Company Admins, whatever is stored, and a later change of a setting does not put anyone back", async () => {
    c.dir.governance.set(c.id, { values: {}, delegates: [casey.id] }); c.dir.memberships.find((m) => m.userId === casey.id)!.status = "Suspended";
    expect(await delegates()).toEqual([]);
    await c.dir.setGovernance(c.id, jordan.id, { values: {}, delegates: [casey.id] }, c.clock, { at: c.clock, actor: "Test", action: "test", target: "", cat: "Access", space: "ws", ip: "system", tenantId: c.id });
    expect(c.dir.governance.get(c.id)!.delegates).toEqual([]);
  });
});

describe("the end of a support session", () => {
  let jordan: Who; let sam: Who; let grant: string; let ends: number;
  const purge = async () => { const r = await c.call("GET", "cron/purge", {}, null, { authorization: `Bearer ${CRON}` }); expect(r.status).toBe(200); return body<{ supportSessionsEnded: number }>(r).supportSessionsEnded; };
  const both = () => [c.logged("support.access.ended"), c.logged("platform.support.ended")];
  const open = async (ticket = "SUP-1") => { ends = (await c.ok<{ session: { expiresAt: number } }>("POST", "admin/support/open", { ref: "northwind", reason: "Support for a company question", ticket, minutes: 15 }, sam)).session.expiresAt; };
  const recorded = (cause: string) => expect(both()).toEqual([
    [expect.objectContaining({ actor: "System", tenantId: c.id, space: "ws", target: `Ticket SUP-1; ${sam.person} (Selvara platform): ${cause}` })],
    [expect.objectContaining({ actor: "System", tenantId: null, space: "admin", target: `northwind; ticket SUP-1; ${sam.person} (Selvara platform): ${cause}` })]]);
  const iso = () => new Date(ends).toISOString().slice(0, 16).replace("T", " ");
  beforeEach(async () => {
    jordan = await c.member("Jordan", "admin"); sam = await c.staff("Sam", "support");
    grant = (await c.ok<{ id: string }>("POST", "team/support/grants", { reason: "Help with an import question", hours: 8 }, jordan)).id; await open();
  });
  it("is recorded when the company revokes the grant", async () => {
    await c.ok("POST", `team/support/grants/${grant}/revoke`, {}, jordan); recorded("the company revoked the support grant");
    c.clock += HOUR; expect(await purge()).toBe(0); recorded("the company revoked the support grant");
  });
  it("is recorded by the daily job when nobody comes back, once; a live one is left alone", async () => {
    expect(await purge()).toBe(0); expect(both()).toEqual([[], []]);
    c.clock = ends + 6 * HOUR; expect(await purge()).toBe(1); recorded(`ran out at ${iso()} UTC`);
    expect(await purge()).toBe(0); recorded(`ran out at ${iso()} UTC`);
  });
  it("is recorded in the platform's log only once the company is deleted", async () => {
    c.dir.companies.get(c.id)!.status = "Closed"; c.clock = ends + HOUR; expect(await purge()).toBe(1);
    expect(both().map((x) => x.length)).toEqual([0, 1]); expect(both()[1][0]).toMatchObject({ actor: "System", tenantId: null, target: `northwind; ticket SUP-1; ${sam.person} (Selvara platform): ran out at ${iso()} UTC` });
  });
  it("is recorded when its holder comes back after the time ran out", async () => {
    c.clock += 8 * MIN; await c.ok("GET", "admin/support", {}, sam); // still there, so the sign-in stays alive
    c.clock = ends + MIN; await c.ok("GET", "admin/support", {}, sam); recorded(`ran out at ${iso()} UTC`);
    const r = await c.call("POST", "admin/support/close", {}, sam); expect(r.status).toBe(409); expect(errorOf(r)).toBe("No support session is open."); recorded(`ran out at ${iso()} UTC`);
  });
  it("says on the support page why the session is over", async () => {
    const page = () => c.ok<{ session: unknown; ended: unknown }>("GET", "admin/support", {}, sam); const company = { ref: "northwind", name: expect.any(String) };
    expect(await page()).toMatchObject({ session: { ticket: "SUP-1" }, ended: null });
    await c.ok("POST", `team/support/grants/${grant}/revoke`, {}, jordan); expect(await page()).toMatchObject({ session: null, ended: { company, why: "company" } });
    grant = (await c.ok<{ id: string }>("POST", "team/support/grants", { reason: "Help with an import question", hours: 8 }, jordan)).id; c.clock += 1_000; await open("SUP-2");
    c.clock += 8 * MIN; await page(); c.clock = ends + MIN; expect(await page()).toMatchObject({ session: null, ended: { company, why: "time" } });
    await open("SUP-3"); c.clock += MIN; await c.ok("POST", "admin/support/close", {}, sam); expect(await page()).toMatchObject({ session: null, ended: { company, why: "self" } });
    c.clock += MIN; await open("SUP-4"); c.dir.companies.get(c.id)!.status = "Suspended"; expect(await page()).toMatchObject({ session: null, ended: { company, why: "inactive" } }); // Selvara suspended it: the company ended nothing
  });
  it("says that the person ended it when they did, whatever happens to the grant or the company later", async () => {
    const why = async () => (await c.ok<{ ended: { why: string } }>("GET", "admin/support", {}, sam)).ended.why;
    c.clock += MIN; await c.ok("POST", "admin/support/close", {}, sam); expect(await why()).toBe("self");
    c.clock += MIN; await c.ok("POST", `team/support/grants/${grant}/revoke`, {}, jordan); expect(await why()).toBe("self"); c.dir.companies.get(c.id)!.status = "Suspended"; expect(await why()).toBe("self");
  });
  it("keeps the entry of the person who ended it, and adds none", async () => {
    await c.ok("POST", "admin/support/close", {}, sam); c.clock = ends + HOUR; expect(await purge()).toBe(0);
    expect(both().map((x) => x.map((e) => e.actor.startsWith(sam.person)))).toEqual([[true], [true]]);
  });
});
