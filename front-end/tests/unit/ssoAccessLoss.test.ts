import { beforeEach, describe, expect, it, vi } from "vitest";
import { PW, body, world, type Who, type World } from "./identityHarness";
import type { ScimHeld } from "@/server/scim";
import type { SsoConnection } from "@/server/sso/connection";
import { settleRequirement } from "@/server/sso/planPause";

/* A change of somebody's access and "Single sign-on required" (SOD_MATRIX section 38): on the one path for every such change (ws/afterLoss.ts)
   the break-glass list is brought up to date first, and then the requirement is settled, once. Synthetic people and companies only. */
vi.mock("@/server/sso/planPause", async (original) => { const m = await original<typeof import("@/server/sso/planPause")>(); return { ...m, settleRequirement: vi.fn(m.settleRequirement) }; });
let x: World; let jordan: Who; let casey: Who; let sam: Who; let owen: Who; let priya: Who;
const ok = (r: { status: number; body?: unknown }, code = 200) => { expect(r.status, JSON.stringify(r.body)).toBe(code); return r; };
const reauth = (w: Who) => x.call("POST", "me/reauth", { password: PW }, w.cookie);
/** The plan is back, and the requirement for everyone waits for whoever stands in its way. */
const waiting = (breakGlass: Who[]) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => {
  const c = (await t.get<SsoConnection>("sso-connection", "main"))!; const names = new Map([[casey.id, "Casey Morgan"], [jordan.id, "Jordan Avery"]]);
  await t.update("sso-connection", "main", { ...c.data, pause: { at: 1, held: 2 }, breakGlass: breakGlass.map((b) => ({ userId: b.id, name: names.get(b.id)! })) }, c.version);
});
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(e, n, [x.NORTH, r]);
  jordan = await m("jordan@northwind.example", "Jordan Avery", "admin"); casey = await m("casey@partner.example", "Casey Morgan", "admin"); sam = await m("sam@northwind.example", "Sam Lee", "admin");
  owen = await m("owen@northwind.example", "Owen Hart", "owner"); priya = await m("priya@partner.example", "Priya Nair", "employee");
  await x.sso(x.NORTH, ["northwind.example"], [{ id: jordan.id, name: "Jordan Avery" }]); await x.setting(x.NORTH, "sso.enforce", "all");
});
const suspend = async (w: Who) => body<{ warning?: string }>(ok(await x.call("POST", `ws/members/${w.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, sam.cookie)));
async function offboard(w: Who) {
  await reauth(jordan); const ask = await x.call("POST", `ws/people/${w.id}/offboard`, { transferToId: sam.id }, jordan.cookie); if (ask.status === 200) return; // somebody without privileged access: at once
  await reauth(owen); vi.mocked(settleRequirement).mockClear(); ok(await x.call("POST", `ws/approvals/${body<{ id: string }>(ok(ask, 202)).id}/approve`, { reason: "They leave the company today" }, owen.cookie));
}
async function removed(w: Who) {
  const h: ScimHeld = { id: "H1", userId: w.id, userName: w.email, person: "Casey Morgan", action: "deactivate", why: "privileged", at: x.w.clock, tokenId: "", tokenLabel: "test" };
  await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("scim-held", "H1", h)); ok(await x.call("POST", "ws/scim-held/H1/apply", {}, sam.cookie));
}
const at = (action: string) => x.store.auditLog.findIndex((e) => e.action === action && e.tenantId === x.NORTH);
const BACK = /required again/;

describe("the last person outside the verified domains loses their access", () => {
  beforeEach(() => { x.dir.memberships.find((m) => m.userId === priya.id)!.status = "Suspended"; });
  it.each([["suspended", suspend], ["offboarded", offboard], ["removed by the identity provider", removed]] as const)("%s: they come off the break-glass list, then the requirement applies again, settled once", async (_n, way) => {
    await waiting([casey, jordan]); vi.mocked(settleRequirement).mockClear(); await way(casey);
    expect(vi.mocked(settleRequirement)).toHaveBeenCalledTimes(1); expect(await x.breakGlass(x.NORTH)).toEqual(["Jordan Avery"]);
    expect(x.log("sso.requirement.returned")).toHaveLength(1); expect(at("sso.requirement.returned")).toBeGreaterThan(at("sso.breakglass.changed")); expect(at("sso.breakglass.changed")).toBeGreaterThan(-1);
    for (const w of [jordan, sam]) expect(x.told(w.id, BACK)).toHaveLength(1); expect(x.told(casey.id, BACK)).toEqual([]);
  });
  it("it stays paused when they were the only one on the break-glass list, and whoever did it is told to name another", async () => {
    await waiting([casey]); const said = await suspend(casey); expect(said.warning).toMatch(/No active break-glass admin is left.*paused/);
    expect(x.log("sso.requirement.returned")).toEqual([]); expect(x.told(jordan.id, BACK)).toEqual([]);
  });
});
describe("somebody who is no company admin", () => {
  it("settles it too when they were the last one outside the verified domains, also when they are offboarded at once", async () => {
    x.dir.memberships.find((m) => m.userId === casey.id)!.status = "Suspended"; await waiting([jordan]); vi.mocked(settleRequirement).mockClear();
    await offboard(priya); expect(vi.mocked(settleRequirement)).toHaveBeenCalledTimes(1); expect(x.log("sso.requirement.returned")).toHaveLength(1);
  });
});
describe("a second admin approves requiring it, or no longer requiring it", () => {
  it.each(["domain", "off"])("%s: settled once", async (value) => {
    await waiting([jordan]); const ask = ok(await x.call("POST", "team/governance/sso.enforce", { value, reason: "The auditors have their own accounts" }, jordan.cookie), 202);
    vi.mocked(settleRequirement).mockClear(); ok(await x.call("POST", `team/approvals/${body<{ id: string }>(ask).id}/approve`, { reason: "Checked with the identity team" }, sam.cookie));
    expect(vi.mocked(settleRequirement)).toHaveBeenCalledTimes(1); expect(x.log("sso.requirement.returned")).toHaveLength(value === "off" ? 0 : 1);
    expect(await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => (await t.get<SsoConnection>("sso-connection", "main"))!.data.pause)).toBeUndefined();
  });
});
