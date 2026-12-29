import { beforeEach, describe, expect, it } from "vitest";
import { PW, body, error, world, type Who, type World } from "./identityHarness";
import type { ScimHeld } from "@/server/scim";
import { ACCESS_SECOND_TTL_H } from "@/lib/rulesWs";
import { runTick } from "@/server/scheduler";

/* When somebody can no longer decide what waits for them (SOD_MATRIX sections 9, 25 and 28): the requests that name them, and on the Regulated
   plan the duties that alone decide and that nobody holds any more. Through `handle`, as /api runs it. Synthetic people and companies only. */
let x: World; let jordan: Who; let casey: Who; let sam: Who; let owen: Who; let priya: Who;
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); sam = await m("sam", "Sam Lee", "admin"); owen = await m("owen", "Owen Hart", "owner"); priya = await m("priya", "Priya Nair", "employee");
});
const ok = (r: { status: number; body?: unknown }, code = 200) => { expect(r.status, JSON.stringify(r.body)).toBe(code); return r; };
const reauth = (w: Who) => x.call("POST", "me/reauth", { password: PW }, w.cookie);
const suspend = async (who: Who, by = sam) => body<{ warning?: string }>(ok(await x.call("POST", `ws/members/${who.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, by.cookie)));
async function demote(who: Who, to = "employee") {
  const ask = ok(await x.call("POST", `team/members/${who.id}/role`, { role: to }, jordan.cookie), 202);
  return body<{ warning?: string }>(ok(await x.call("POST", `team/approvals/${body<{ id: string }>(ask).id}/approve`, { reason: "They moved to another team" }, sam.cookie)));
}
async function offboard(who: Who) {
  await reauth(jordan); const ask = ok(await x.call("POST", `ws/people/${who.id}/offboard`, { transferToId: sam.id }, jordan.cookie), 202);
  await reauth(owen); return body<{ warning?: string }>(ok(await x.call("POST", `ws/approvals/${body<{ id: string }>(ask).id}/approve`, { reason: "They leave the company today" }, owen.cookie)));
}
async function removedByProvider(who: Who) {
  const h: ScimHeld = { id: "H1", userId: who.id, userName: who.email, person: "Casey Morgan", action: "deactivate", why: "privileged", at: x.w.clock, tokenId: "", tokenLabel: "test" };
  await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("scim-held", "H1", h));
  return body<{ warning?: string }>(ok(await x.call("POST", "ws/scim-held/H1/apply", {}, sam.cookie)));
}
const WAYS: [string, (w: Who) => Promise<{ warning?: string }>][] = [["suspended", (w) => suspend(w)], ["given another role", (w) => demote(w)], ["offboarded", offboard], ["removed by the identity provider", removedByProvider]];
const GONE = /Casey Morgan can no longer decide/;

describe("a request that names an approver who can no longer decide it", () => {
  const reset = async (by: Who) => { await reauth(by); return ok(await x.call("POST", `ws/people/${priya.id}/mfa-reset`, { reason: "Lost authenticator device", reasonText: "The telephone was lost on a journey", ticket: "HD-1024", approverId: casey.id, checks: [true, true, true] }, by.cookie)); };
  it.each(WAYS)("%s: whoever asked is told once to name someone else, without why, and nothing is withdrawn", async (_n, way) => {
    await reset(jordan); await way(casey);
    const said = x.told(jordan.id, GONE); expect(said.map((n) => [n.text, n.link])).toEqual([['Casey Morgan can no longer decide "Reset MFA for Priya Nair". Withdraw it and ask again, naming someone else.', "/ws/people"]]);
    expect(x.log("approval.mfa-reset-member.withdrawn")).toHaveLength(0);
    x.w.clock += 13 * 3_600_000; await runTick(x.d, ["approval-reminders"]); expect(x.told(jordan.id, GONE)).toHaveLength(1); // the hourly job finds it told
    expect(x.told(sam.id, /^Reminder/)).toHaveLength(0);
  });
  it("the person who made the change asked for it themselves: the answer says so, and no notice repeats it", async () => {
    await reset(sam); expect((await suspend(casey)).warning).toContain('They were asked to decide "Reset MFA for Priya Nair"'); expect(x.told(sam.id, GONE)).toHaveLength(0);
  });
  it("the person who made the change owns the policy that waits: the answer tells them, and whoever submitted it gets the notice", async () => {
    const p = body<{ id: string }>(ok(await x.call("POST", "ws/policies", { name: "Synthetic access policy", body: "Access is given to people who need it, and it is reviewed every quarter by its owner.", cycle: 12 }, owen.cookie)));
    ok(await x.call("POST", `ws/policies/${p.id}/submit`, { approverId: casey.id }, owen.cookie));
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const r = (await t.get<{ owner: string; ownerId: string }>("policy", p.id))!; await t.update("policy", p.id, { ...r.data, owner: "Sam Lee", ownerId: sam.id }, r.version); }); // the policy passed to them since
    expect((await suspend(casey)).warning).toMatch(/They were asked to decide "Approve policy: Synthetic access policy .*change the approver on the policy's page/);
    expect(x.told(sam.id, GONE)).toHaveLength(0); expect(x.told(owen.id, GONE)).toHaveLength(1);
  });
  it("another person's suspension tells nobody", async () => { await reset(jordan); expect((await suspend(owen)).warning).toBeUndefined(); expect(x.told(jordan.id, GONE)).toHaveLength(0); });
  it("a policy in review: its owner is told to name another approver, with the policy's page", async () => {
    const p = body<{ id: string }>(ok(await x.call("POST", "ws/policies", { name: "Synthetic access policy", body: "Access is given to people who need it, and it is reviewed every quarter by its owner.", cycle: 12, ownerId: owen.id, owner: "Owen Hart" }, owen.cookie)));
    const sent = await x.call("POST", `ws/policies/${p.id}/submit`, { approverId: casey.id }, owen.cookie); ok(sent);
    await suspend(casey); const said = x.told(owen.id, GONE); expect(said).toHaveLength(1); expect(said[0].text).toContain("names another approver on the policy's page"); expect(said[0].link).toBe(`/ws/policies/${p.id}`);
  });
});

describe("the last holder of a duty that alone decides, on the Regulated plan", () => {
  const LEFT = /Nobody active holds the Compliance Lead duty now/;
  const lead = (w: Who, ...ds: string[]) => { x.dir.memberships.find((m) => m.userId === w.id)!.duties = ds; };
  beforeEach(() => { x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} }); });
  const others = () => [jordan, casey].map((w) => x.told(w.id, LEFT).length);
  it("suspended: whoever did it is warned in the answer, and the other company admins are told", async () => {
    lead(priya, "compliance_lead"); expect((await suspend(priya)).warning).toMatch(LEFT);
    expect(others()).toEqual([1, 1]); expect(x.told(sam.id, LEFT)).toHaveLength(0); expect(x.told(owen.id, LEFT)).toHaveLength(0);
    expect(x.told(jordan.id, LEFT)[0]).toMatchObject({ link: "/ws/team/duties", text: expect.stringMatching(/^Priya Nair was suspended\. /) });
    expect(x.log("member.duty.none_left").map((e) => e.target)).toEqual(["Compliance Lead: Priya Nair was suspended; nobody active holds it"]);
  });
  it("offboarded, or the duty taken away", async () => {
    lead(owen, "compliance_lead"); lead(priya, "risk_committee");
    const r = ok(await x.call("POST", `team/members/${priya.id}/duties`, { duty: "risk_committee", on: false, reason: "They moved to another team" }, sam.cookie));
    expect(body<{ warning?: string }>(r).warning).toMatch(/Nobody active holds the Risk Committee member duty now/);
    await reauth(jordan); const off = ok(await x.call("POST", `ws/people/${owen.id}/offboard`, { transferToId: sam.id }, jordan.cookie), 202);
    await reauth(casey); expect(body<{ warning?: string }>(ok(await x.call("POST", `ws/approvals/${body<{ id: string }>(off).id}/approve`, { reason: "They leave the company today" }, casey.cookie))).warning).toMatch(LEFT);
  });
  it("not while somebody else holds it, nor on the Standard plan", async () => {
    lead(priya, "compliance_lead"); lead(owen, "compliance_lead"); expect((await suspend(priya)).warning).toBeUndefined();
    x.dir.govPlatform.set(x.NORTH, { tier: "standard", locks: {} }); expect((await suspend(owen)).warning).toBeUndefined();
    expect(others()).toEqual([0, 0]); expect(x.log("member.duty.none_left")).toHaveLength(0);
  });
});

describe("an access request whose second approval ran out", () => {
  it("no longer stands in the way of asking again, and its requester was told", async () => {
    const q = { system: "Billing system", level: "Admin", reason: "Synthetic work on invoices" };
    const id = body<{ id: string }>(ok(await x.call("POST", "ws/access/requests", q, priya.cookie))).id;
    expect(error(await x.call("POST", "ws/access/requests", q, priya.cookie))).toBe("The same access request is already pending.");
    ok(await x.call("POST", `ws/access/requests/${id}/decision`, { decision: "Approved", reason: "They need it for their work" }, casey.cookie));
    x.w.clock += (ACCESS_SECOND_TTL_H + 1) * 3_600_000; const cookie = await x.signIn(priya.email);
    ok(await x.call("POST", "ws/access/requests", q, cookie));
    expect(x.told(priya.id, /expired: no second approver/)).toHaveLength(1); expect(x.told(casey.id, /expired: no second approver/)).toHaveLength(1);
  });
});
