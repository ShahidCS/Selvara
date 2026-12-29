import { beforeEach, describe, expect, it } from "vitest";
import type { Delegation } from "@/server/ws/delegation";
import { actsAs, sweepDelegations } from "@/server/ws/delegation";
import type { Actor, WsTx } from "@/server/ws/store";
import { Company, errorOf, type Who } from "./companyFixture";

/* SOD_MATRIX section 9: a delegation stands only while both people are active Company Admins or Process Owners. However the role changes, it
   ends, the end is recorded and the other side is told. Synthetic people only. */
const DAY = 86_400_000; const REASON = "Annual leave in December"; const WHY = "Checked with the head of the team";
let c: Company; beforeEach(() => { c = new Company(); });
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: c.id, ip: "system" });
const actor = (w: Who, role: string): Actor => ({ id: w.id, name: w.person, role, tenantId: c.id, ip: "198.51.100.7" });
const tx = <T,>(work: (t: WsTx) => Promise<T>, a: Actor = sys()) => c.ws.tx(a, c.clock, work);
/** A delegation as the route writes it, from one person to another for 10 days. */
async function delegate(from: Who, to: Who, id = "DG-101") {
  await tx((t) => t.insert("delegation", id, { id, from: from.person, fromId: from.id, to: to.person, toId: to.id, reason: REASON, createdAt: c.clock, until: c.clock + 10 * DAY } satisfies Delegation)); return id;
}
const read = async (id = "DG-101") => (await tx((t) => t.get<Delegation>("delegation", id)))!.data;
const ended = async (lost: Who, other: Who, id = "DG-101") => {
  expect((await read(id)).revokedAt).toBeTypeOf("number");
  expect(c.logged("delegation.revoked").filter((e) => e.target.startsWith(`${id}:`))).toEqual([expect.objectContaining({ target: expect.stringContaining(`ended: ${lost.person} is no longer a Company Admin or Process Owner`), recordKind: "delegation", recordId: id })]);
  expect(c.told(other).filter((x) => x.includes("ended") && x.includes(`${lost.person} is no longer a Company Admin or Process Owner`))).toHaveLength(1);
};
/** Asks for a role change as `by` and approves it as `second`. */
async function change(by: Who, second: Who, who: Who, role: string) {
  const r = await c.ok<{ pending: boolean; id: string }>("POST", `team/members/${who.id}/role`, { role }, by);
  if (r.pending) await c.ok("POST", `team/approvals/${r.id}/approve`, { reason: WHY }, second);
}
describe("a role change", () => {
  it("ends the delegation from a person who is no longer an owner, once a second admin approved it", async () => {
    const [jordan, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); await change(jordan, casey, owen, "employee"); await ended(owen, casey);
  });
  it("ends the delegation to a person who is no longer an admin", async () => {
    const [jordan, casey, taylor, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Taylor", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); await change(jordan, taylor, casey, "analyst"); await ended(casey, owen);
  });
  it("keeps it when an owner becomes an admin", async () => {
    const [jordan, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); await change(jordan, casey, owen, "admin");
    expect((await read()).revokedAt).toBeUndefined(); expect(c.logged("delegation.revoked")).toEqual([]);
  });
  it("ends it when the identity provider, or anything else, changed the role: at the next sweep, once", async () => {
    const [casey, owen] = [await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); await c.dir.setRole(c.id, "", owen.id, "owner", "employee", c.clock, { at: c.clock, actor: "SCIM", action: "member.role.changed", target: "Owen", cat: "Access", space: "ws", ip: "system", tenantId: c.id });
    await tx((t) => sweepDelegations(t)); await tx((t) => sweepDelegations(t)); await ended(owen, casey);
  });
});
describe("deciding and extending", () => {
  it("a delegate decides nothing for a person who is no longer an admin or owner, and it is not extended", async () => {
    const [casey, owen] = [await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); const as = () => tx((t) => actsAs(t, actor(casey, "admin"), owen.id), actor(casey, "admin"));
    expect(await as()).toMatchObject({ ok: true, onBehalfOf: owen.person });
    c.dir.memberships.find((m) => m.userId === owen.id)!.role = "employee";
    expect(await as()).toEqual({ ok: false, onBehalfOf: null });
    c.dir.memberships.find((m) => m.userId === owen.id)!.role = "owner"; c.dir.memberships.find((m) => m.userId === owen.id)!.status = "Suspended";
    expect(await as()).toEqual({ ok: false, onBehalfOf: null });
  });
  it("refuses to extend a delegation to a person who is no longer an admin or owner, before a confirmation is asked for", async () => {
    const [, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); c.dir.memberships.find((m) => m.userId === casey.id)!.role = "analyst";
    const r = await c.call("POST", "ws/delegations/DG-101/extend", { days: 1, reason: REASON }, owen);
    expect(r.status).toBe(400); expect(errorOf(r)).toBe(`This delegation has ended: ${casey.person} is no longer a Company Admin or Process Owner. Delegate to another one.`);
  });
  it("allows a new delegation as soon as the other person of the last one has lost their role", async () => {
    const [jordan, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); c.dir.memberships.find((m) => m.userId === casey.id)!.role = "analyst";
    const r = await c.call("POST", "ws/delegations", { toId: jordan.id, days: 2, reason: REASON }, owen);
    expect(r.status).toBe(403); expect(r.body).toMatchObject({ code: "STEP_UP_REQUIRED" }); // every rule passed: only the confirmation is missing
  });
});
describe("who ended it", () => {
  it("names the system when a page or the daily job finds it, not the person who opened the page", async () => {
    const [jordan, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); c.dir.memberships.find((m) => m.userId === owen.id)!.role = "employee";
    await tx((t) => sweepDelegations(t), actor(jordan, "admin"));
    expect((await read()).revokedBy).toBe("System"); expect(c.logged("delegation.revoked").map((e) => e.actor)).toEqual(["System"]);
  });
  it("names the admin whose decision changed the role", async () => {
    const [jordan, casey, owen] = [await c.member("Jordan", "admin"), await c.member("Casey", "admin"), await c.member("Owen", "owner")];
    await delegate(owen, casey); await change(jordan, casey, owen, "employee");
    expect((await read()).revokedBy).toBe(casey.person); expect(c.logged("delegation.revoked").map((e) => e.actor)).toEqual([casey.person]);
  });
});
