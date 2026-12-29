import { beforeEach, describe, expect, it } from "vitest";
import { body, world, type Who, type World } from "./identityHarness";
import type { ScimHeld } from "@/server/scim";

/* The break-glass list holds active company admins only (SOD_MATRIX section 38; CONTROLS AUTH-25): whoever stops being one comes off it, the
   change always goes through, and when nobody is left on it while single sign-on is required the other company admins are told at once. */
let x: World; let jordan: Who; let casey: Who; let robin: Who; let sam: Who; let owen: Who;
const WARN = /No active break-glass admin is left while single sign-on is required/;
const names = { get casey() { return { id: casey.id, name: "Casey Morgan" }; }, get robin() { return { id: robin.id, name: "Robin Vale" }; } };
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); robin = await m("robin", "Robin Vale", "admin"); sam = await m("sam", "Sam Lee", "admin"); owen = await m("owen", "Owen Hart", "owner");
});
/** Demotes an admin: Jordan asks, Sam approves. */
async function demote(who: Who) {
  const ask = await x.call("POST", `team/members/${who.id}/role`, { role: "employee" }, jordan.cookie); expect(ask.status).toBe(202);
  const r = await x.call("POST", `team/approvals/${body<{ id: string }>(ask).id}/approve`, { reason: "They moved to another team" }, sam.cookie); expect(r.status).toBe(200); return body<{ warning?: string }>(r);
}
async function offboard(who: Who) {
  await x.call("POST", "me/reauth", { password: (await import("./identityHarness")).PW }, jordan.cookie);
  const ask = await x.call("POST", `ws/people/${who.id}/offboard`, { transferToId: sam.id }, jordan.cookie); expect(ask.status).toBe(202);
  await x.call("POST", "me/reauth", { password: (await import("./identityHarness")).PW }, owen.cookie);
  const r = await x.call("POST", `ws/approvals/${body<{ id: string }>(ask).id}/approve`, { reason: "They leave the company today" }, owen.cookie); expect(r.status).toBe(200); return body<{ warning?: string }>(r);
}
async function removedByProvider(who: Who, name: string) {
  const h: ScimHeld = { id: "H1", userId: who.id, userName: who.email, person: name, action: "deactivate", why: "privileged", at: x.w.clock, tokenId: "", tokenLabel: "test" };
  await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("scim-held", "H1", h));
  const r = await x.call("POST", "ws/scim-held/H1/apply", {}, sam.cookie); expect(r.status, JSON.stringify(r.body)).toBe(200); return body<{ warning?: string }>(r);
}
const suspend = async (who: Who) => { const r = await x.call("POST", `ws/members/${who.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, sam.cookie); expect(r.status).toBe(200); return body<{ warning?: string }>(r); };

describe("an admin on the break-glass list who stops being an active admin", () => {
  const WAYS: [string, (w: Who, n: string) => Promise<{ warning?: string }>, () => Who][] = [
    ["suspended", suspend, () => jordan], ["given another role", demote, () => jordan], ["offboarded", offboard, () => jordan], ["removed by the identity provider", removedByProvider, () => jordan],
  ];
  it.each(WAYS)("%s: comes off the list; the last one goes too, and the other admins are told", async (_n, way) => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); await x.setting(x.NORTH, "sso.enforce", "domain");
    const out = await way(casey, "Casey Morgan"); expect(out.warning).toMatch(WARN);
    expect(await x.breakGlass(x.NORTH)).toEqual([]);
    expect(x.told(jordan.id, WARN)).toHaveLength(1); expect(x.told(casey.id, WARN)).toHaveLength(0);
    expect(x.log("sso.breakglass.changed").map((e) => [e.tenantId, e.target])).toEqual([[x.NORTH, expect.stringMatching(/^Casey Morgan came off the break-glass list.*left on it: nobody$/)]]);
  });
  it.each(WAYS)("%s: nobody is warned while another active admin is on the list, or while single sign-on is not required", async (_n, way) => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey, names.robin]); await x.setting(x.NORTH, "sso.enforce", "domain");
    expect((await way(casey, "Casey Morgan")).warning).toBeUndefined(); expect(await x.breakGlass(x.NORTH)).toEqual(["Robin Vale"]);
    await x.setting(x.NORTH, "sso.enforce", "off"); await suspend(robin); expect(await x.breakGlass(x.NORTH)).toEqual([]);
    expect(x.store.notices.filter((n) => WARN.test(n.text))).toHaveLength(0);
  });
  it("a role change decided by platform staff follows the same rule", async () => {
    for (const w of [sam, robin]) x.dir.memberships.find((m) => m.userId === w.id)!.role = "employee"; // Jordan and Casey are the only admins
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); await x.setting(x.NORTH, "sso.enforce", "all");
    const ask = await x.call("POST", `team/members/${casey.id}/role`, { role: "owner" }, jordan.cookie); expect(ask.status).toBe(202); expect(body<{ assisted: boolean }>(ask).assisted).toBe(true);
    const sky = await x.staff("sky@selvara.example", "Sky Nolan", "super");
    expect((await x.call("POST", `admin/assisted-requests/${body<{ id: string }>(ask).id}/approve`, { reason: "Checked with the company" }, sky.cookie)).status).toBe(200);
    expect(await x.breakGlass(x.NORTH)).toEqual([]); expect(x.told(jordan.id, WARN)).toHaveLength(1);
  });
  it("a list saved earlier that still names someone who left is put right at the next change", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey, names.robin]); await x.setting(x.NORTH, "sso.enforce", "domain");
    x.dir.memberships.find((m) => m.userId === robin.id)!.status = "Removed";
    expect((await suspend(casey)).warning).toMatch(WARN); expect(await x.breakGlass(x.NORTH)).toEqual([]);
  });
});
