import { beforeEach, describe, expect, it } from "vitest";
import { body, error, world, type Who, type World } from "./identityHarness";
import type { ScimHeld } from "@/server/scim";
import { WsConflict } from "@/server/ws/store";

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
  it("the screen's list starts from the named admins who are still active, so replacing the one who left can be saved", async () => {
    const view = async () => body<{ admins: { id: string }[]; connection: { breakGlass: { userId: string }[] } }>(await x.call("GET", "ws/data/sso", {}, jordan.cookie));
    await x.sso(x.NORTH, ["northwind.example"], [names.casey, names.robin]);
    x.dir.memberships.find((m) => m.userId === casey.id)!.status = "Removed"; // stored list unchanged: casey is still in it
    const v = await view(); const picked = v.connection.breakGlass.map((b) => b.userId); expect(picked).toEqual([robin.id]); expect(v.admins.map((a) => a.id)).not.toContain(casey.id);
    const r = await x.call("POST", "ws/sso/break-glass", { userIds: [...picked, sam.id] }, jordan.cookie); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await view()).connection.breakGlass.map((b) => b.userId)).toEqual([robin.id, sam.id]);
  });
  it("the warning names whoever came off the list, not a person who was just given a role", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); await x.setting(x.NORTH, "sso.enforce", "domain");
    x.dir.memberships.find((m) => m.userId === casey.id)!.status = "Removed"; const lee = { id: await x.person("lee@northwind.example", "Lee Park", [x.NORTH, "employee"]) };
    const ask = await x.call("POST", `team/members/${lee.id}/role`, { role: "admin" }, jordan.cookie); expect(ask.status).toBe(202);
    expect((await x.call("POST", `team/approvals/${body<{ id: string }>(ask).id}/approve`, { reason: "They join the admin team" }, sam.cookie)).status).toBe(200);
    expect(x.told(jordan.id, WARN).map((n) => n.text)).toEqual([expect.stringMatching(/^Casey Morgan is no longer an active company admin\. /)]);
  });
  it("is put right when somebody saves the connection at the same moment", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); await x.setting(x.NORTH, "sso.enforce", "domain");
    const tx = x.d.ws.tx.bind(x.d.ws); let clash = 1;
    x.d.ws.tx = ((a, at, fn, ...rest) => tx(a, at, async (t) => {
      const update = t.update.bind(t); t.update = async (kind, ...u) => { if (kind === "sso-connection" && clash-- > 0) throw new WsConflict(); return update(kind, ...u); }; return fn(t);
    }, ...rest)) as typeof x.d.ws.tx;
    expect((await suspend(casey)).warning).toMatch(WARN); expect(await x.breakGlass(x.NORTH)).toEqual([]); expect(x.told(jordan.id, WARN)).toHaveLength(1);
  });
});

describe("an access change at the same moment as a change of single sign-on", () => {
  /** Suspends Casey the first time `name` runs, before or after it. */
  function meanwhile(name: "members" | "decideApproval" | "domains", when: "before" | "after") {
    const real = (x.dir[name] as (...a: unknown[]) => Promise<unknown>).bind(x.dir); let first = true; const seen: { warning?: string }[] = [];
    (x.dir as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
      if (!first) return real(...a);
      first = false; const early = when === "after" ? await real(...a) : null; seen.push(await suspend(casey)); return when === "after" ? early : real(...a);
    };
    return seen;
  }
  it("a list saved with an admin who is suspended meanwhile is put right, and everybody is told when nobody is left", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.robin]); await x.setting(x.NORTH, "sso.enforce", "domain"); const seen = meanwhile("members", "after");
    const r = await x.call("POST", "ws/sso/break-glass", { userIds: [casey.id] }, jordan.cookie); expect(r.status).toBe(200); expect(seen).toHaveLength(1); expect(seen[0].warning).toBeUndefined();
    expect(body<{ breakGlass: unknown[]; warning?: string }>(r)).toMatchObject({ breakGlass: [], warning: expect.stringMatching(WARN) }); expect(await x.breakGlass(x.NORTH)).toEqual([]);
    for (const w of [robin, sam]) expect(x.told(w.id, WARN).map((n) => n.text), w.email).toEqual([expect.stringMatching(/^Casey Morgan is no longer an active company admin\. /)]);
    expect(x.log("sso.breakglass.changed").map((e) => e.target)).toEqual(["Break-glass admins: Casey Morgan", expect.stringMatching(/^Casey Morgan came off the break-glass list/)]);
  });
  it("a list that still names somebody active is saved without a warning, once", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.robin]); await x.setting(x.NORTH, "sso.enforce", "domain"); meanwhile("members", "after");
    const r = await x.call("POST", "ws/sso/break-glass", { userIds: [casey.id, robin.id] }, jordan.cookie); expect(body<{ breakGlass: unknown[]; warning?: string }>(r)).toMatchObject({ breakGlass: [{ userId: robin.id }] }); expect(body<{ warning?: string }>(r).warning).toBeUndefined();
    expect(x.store.notices.filter((n) => WARN.test(n.text))).toHaveLength(0);
  });
  it("requiring single sign-on warns when the last one was suspended meanwhile", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); const ask = () => x.call("POST", "team/governance/sso.enforce", { value: "domain", reason: "Everybody signs in one way" }, jordan.cookie);
    const id = body<{ id: string }>(await ask()).id; const seen = meanwhile("decideApproval", "before");
    const r = await x.call("POST", `team/approvals/${id}/approve`, { reason: "Checked with the IT team" }, sam.cookie); expect(r.status, JSON.stringify(r.body)).toBe(200); expect(seen[0].warning).toBeUndefined();
    expect(body<{ status: string; warning?: string }>(r)).toEqual({ status: "Approved", warning: expect.stringMatching(WARN) });
    for (const w of [jordan, robin]) expect(x.told(w.id, WARN), w.email).toHaveLength(1); expect(x.told(sam.id, WARN)).toHaveLength(0);
  });
  it("platform staff requiring single sign-on for a company follow the same rule", async () => {
    for (const w of [casey, robin, sam]) x.dir.memberships.find((m) => m.userId === w.id)!.role = "employee"; const role = (w: Who, to: string) => { x.dir.memberships.find((m) => m.userId === w.id)!.role = to; };
    await x.sso(x.NORTH, ["northwind.example"], [{ id: jordan.id, name: "Jordan Avery" }]); const ask = await x.call("POST", "team/governance/sso.enforce", { value: "domain", reason: "Everybody signs in one way" }, jordan.cookie); expect(body<{ assisted: boolean }>(ask).assisted).toBe(true);
    role(casey, "admin"); await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const c = (await t.get<object>("sso-connection", "main"))!; await t.update("sso-connection", "main", { ...c.data, breakGlass: [{ userId: casey.id, name: "Casey Morgan" }] }, c.version); });
    const sky = await x.staff("sky@selvara.example", "Sky Nolan", "super"); const real = x.plat.assistDecide.bind(x.plat); x.plat.assistDecide = async (...a) => { role(casey, "employee"); return real(...a); };
    expect((await x.call("POST", `admin/assisted-requests/${body<{ id: string }>(ask).id}/approve`, { reason: "Checked with the company" }, sky.cookie)).status).toBe(200);
    expect(await x.breakGlass(x.NORTH)).toEqual([]); expect(x.told(jordan.id, WARN)).toHaveLength(1);
  });
  it("turning the connection on warns when the last one was suspended meanwhile", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); await x.setting(x.NORTH, "sso.enforce", "domain");
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const c = (await t.get<object>("sso-connection", "main"))!; await t.update("sso-connection", "main", { ...c.data, status: "Tested", test: { ok: true, at: x.w.clock, by: "Jordan Avery" } }, c.version); });
    const seen = meanwhile("members", "after"); const r = await x.call("POST", "ws/sso/connection/activate", {}, jordan.cookie); expect(r.status, JSON.stringify(r.body)).toBe(200); expect(seen).toHaveLength(1);
    expect(body<{ warning?: string }>(r).warning).toMatch(WARN); for (const w of [robin, sam]) expect(x.told(w.id, WARN), w.email).toHaveLength(1);
  });
});

describe("the Single sign-on page and an earlier list", () => {
  it("shows, and counts towards the two, only active company admins", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey, names.robin]); x.dir.memberships.find((m) => m.userId === casey.id)!.status = "Removed";
    expect(body<{ connection: { breakGlass: unknown } }>(await x.call("GET", "ws/data/sso", {}, jordan.cookie)).connection.breakGlass).toEqual([{ userId: robin.id, name: "Robin Vale" }]);
  });
  it("the connection is not turned on while single sign-on is required and nobody active is on the list", async () => {
    await x.sso(x.NORTH, ["northwind.example"], [names.casey]); await x.setting(x.NORTH, "sso.enforce", "domain");
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const c = (await t.get<object>("sso-connection", "main"))!; await t.update("sso-connection", "main", { ...c.data, status: "Tested", test: { ok: true, at: x.w.clock, by: "Jordan Avery" } }, c.version); });
    expect((await suspend(casey)).warning).toBeUndefined(); // it is off, so nobody is locked out now
    const on = () => x.call("POST", "ws/sso/connection/activate", {}, jordan.cookie);
    const r = await on(); expect(r.status).toBe(400); expect(error(r)).toMatch(/Name at least one break-glass admin first/);
    expect((await x.call("POST", "ws/sso/break-glass", { userIds: [robin.id] }, jordan.cookie)).status).toBe(200); expect((await on()).status).toBe(200);
  });
});
