import { beforeEach, describe, expect, it } from "vitest";
import { handle as raw } from "@/server/core";
import { adminsChanged } from "@/server/adminsLeft";
import { adminsLeftCheck } from "@/server/expiryJobs";
import type { ExpiryCtx } from "@/server/expiryJobs";
import { STAMP } from "@/server/jobStamp";
import { CREATOR_LEFT } from "@/lib/apiKeys";
import type { ScimHeld } from "@/server/scim";
import { body, error, ORIGIN, world, type Who, type World } from "./identityHarness";

/* What follows when a company's admins change (owner decisions of 2026-12-29): the keys of a former admin end for good, and a new Company
   Owner is announced. Synthetic people and companies only. */
let x: World; let jordan: Who; let casey: Who; let robin: Who;
const member = (who: Who) => x.dir.memberships.find((m) => m.userId === who.id && m.tenantId === x.NORTH)!;
const WHY = { reason: "They moved to another team" };
beforeEach(async () => {
  x = world(); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]); casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]);
  robin = await x.member("robin@northwind.example", "Robin Vale", [x.NORTH, "admin"]); x.outbox.length = 0;
});
const newKey = async (who: Who, label = "Reporting") => body<{ id: string; full: string }>(await x.call("POST", "ws/api-keys", { label, scope: "Read", days: 30 }, who.cookie));
const v1 = (key: string) => raw(x.d, { method: "GET", path: ["v1", "issues"], body: {}, ip: "198.51.100.9", cookies: {}, headers: { origin: ORIGIN, authorization: `Bearer ${key}` } });
type KeyRow = { id: string; status: string; endedWhy: string | null }; type Ap = { id: string; kind: string; status: string };
const data = async (who = jordan) => body<{ keys: KeyRow[]; approvals: Ap[] }>(await x.call("GET", "ws/data/api", {}, who.cookie));
const daily = async () => { const after: ExpiryCtx["after"] = []; await adminsLeftCheck({} as never, { tenantId: x.NORTH, after } as never); for (const f of after) await f(x.d); };

describe("an API key whose creator stops being a Company Admin", () => {
  it("is revoked for good by a suspension: the admin who did it reads which keys, the others are told once", async () => {
    const k = await newKey(casey); const mine = await newKey(jordan, "Own"); expect((await v1(k.full)).status).toBe(200);
    const r = await x.call("POST", `ws/members/${casey.id}/suspend`, { reason: "Synthetic reason: long leave" }, jordan.cookie); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(body<{ warning: string }>(r).warning).toContain(`An API key was revoked for good because Casey Morgan, who created it, is no longer a Company Admin: "Reporting" (${k.id}).`);
    expect((await v1(k.full)).status).toBe(401); expect((await v1(mine.full)).status).toBe(200);
    expect(x.told(robin.id, /revoked for good/)).toEqual([expect.objectContaining({ link: "/ws/api", tenantId: x.NORTH })]); expect(x.told(jordan.id, /revoked for good/)).toEqual([]); expect(x.told(casey.id, /revoked for good/)).toEqual([]);
    expect(x.log("api.key.revoked")).toEqual([expect.objectContaining({ actor: "System" })]);
    expect((await data()).keys.find((y) => y.id === k.id)).toMatchObject({ status: "Revoked", endedWhy: CREATOR_LEFT });
    member(casey).status = "Active"; expect((await v1(k.full)).status).toBe(401); // back as an admin: the key stays ended
    await daily(); expect(x.told(robin.id, /revoked for good/)).toHaveLength(1);
  });
  it("is revoked by an approved role change, with a request that still waits", async () => {
    const k = await newKey(casey); expect((await x.call("POST", "ws/api-keys", { label: "Writer", scope: "Read/Write", days: 30 }, casey.cookie)).status).toBeLessThan(300);
    const ask = body<{ id: string }>(await x.call("POST", `team/members/${casey.id}/role`, { role: "analyst" }, jordan.cookie)); expect((await v1(k.full)).status).toBe(200);
    const r = await x.call("POST", `team/approvals/${ask.id}/approve`, WHY, robin.cookie); expect(r.status, JSON.stringify(r.body)).toBe(200); expect(body<{ warning: string }>(r).warning).toContain(k.id);
    expect((await v1(k.full)).status).toBe(401); const now = await data(); expect(now.keys.map((y) => y.status)).toEqual(["Revoked", "Revoked"]);
    expect(now.approvals.filter((a) => a.kind === "api.key" && a.status === "Pending")).toEqual([]); expect(x.told(jordan.id, /revoked for good/)).toHaveLength(1);
  });
  it("that nothing revoked at the time ends at its next call, or in the daily job, once", async () => {
    const k = await newKey(casey); const other = await newKey(casey, "Second"); member(casey).role = "analyst"; // changed without the server's routes
    expect([(await v1(k.full)).status, (await v1(other.full)).status]).toEqual([401, 401]);
    await daily(); await daily(); expect((await data()).keys.map((y) => y.status)).toEqual(["Revoked", "Revoked"]); expect(x.told(robin.id, /revoked for good/)).toHaveLength(1);
  });
});

describe("a new Company Owner", () => {
  it("is told in the app and by email, and every other admin in the app, once", async () => {
    expect(member(jordan).designation).toBe("owner"); await daily(); expect(x.outbox).toEqual([]); expect(x.told(casey.id, /Company Owner/)).toEqual([]); // the first record starts silently
    const ask = await x.call("POST", "team/owner-transfer", { userId: casey.id, ...WHY }, jordan.cookie); expect(ask.status, error(ask)).toBe(202); x.outbox.length = 0;
    expect((await x.call("POST", `team/approvals/${body<{ id: string }>(ask).id}/approve`, WHY, robin.cookie)).status).toBe(200);
    expect(x.told(casey.id, /^You are now Company Owner of Northwind Test, in place of Jordan Avery\./)).toEqual([expect.objectContaining({ link: "/ws/team", tenantId: x.NORTH })]);
    expect(x.told(jordan.id, /^Casey Morgan is now Company Owner of Northwind Test, in place of Jordan Avery\.$/)).toHaveLength(1); expect(x.told(robin.id, /is now Company Owner/)).toEqual([]); // they decided it
    expect(x.outbox.map((m) => [m.to, m.subject])).toEqual([[casey.email, "You are now Company Owner of Northwind Test"]]);
    await daily(); expect(x.outbox).toHaveLength(1); expect(x.told(jordan.id, /is now Company Owner/)).toHaveLength(1);
  });
  it("is told of an approved transfer also when the company has no record yet", async () => {
    const ask = body<{ id: string }>(await x.call("POST", "team/owner-transfer", { userId: casey.id, ...WHY }, jordan.cookie));
    await x.call("POST", `team/approvals/${ask.id}/approve`, WHY, robin.cookie); expect(x.told(casey.id, /^You are now Company Owner/)).toHaveLength(1);
    expect(await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => (await t.get<{ owner: string }>(STAMP, "company-owner"))?.data.owner)).toBe(casey.id);
  });
  it("who succeeded because the owner left is told by the same change", async () => {
    await daily(); member(casey).designation = "deputy"; expect(await x.dir.removeMember(x.NORTH, "", jordan.id, "test", x.w.clock, x.store.auditLog[0])).toBe("ok");
    await adminsChanged(x.d, { tenantId: x.NORTH, id: "" }); expect(x.told(casey.id, /^You are now Company Owner/)).toHaveLength(1); expect(x.told(robin.id, /^Casey Morgan is now Company Owner/)).toHaveLength(1);
  });
  it("who succeeded because the owner was offboarded is told also when the company has no record yet", async () => {
    const ask = body<{ id: string }>(await x.call("POST", `ws/people/${jordan.id}/offboard`, { transferToId: casey.id }, casey.cookie)); x.outbox.length = 0;
    expect((await x.call("POST", `ws/approvals/${ask.id}/approve`, WHY, robin.cookie)).status).toBe(200); expect((await x.dir.designations(x.NORTH)).owner).toBe(casey.id);
    expect(x.told(casey.id, /^You are now Company Owner of Northwind Test, in place of Jordan Avery\./)).toHaveLength(1); expect(x.outbox.map((m) => [m.to, m.subject])).toContainEqual([casey.email, "You are now Company Owner of Northwind Test"]);
    expect(x.told(jordan.id, /Company Owner/)).toEqual([]); await daily(); expect(x.told(casey.id, /^You are now Company Owner/)).toHaveLength(1);
  });
  it("who succeeded because the identity provider removed the owner is told also when the company has no record yet", async () => {
    const h: ScimHeld = { id: "H1", userId: jordan.id, userName: jordan.email, person: "Jordan Avery", action: "deactivate", why: "privileged", at: x.w.clock, tokenId: "", tokenLabel: "test" };
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("scim-held", "H1", h)); expect((await x.call("POST", "ws/scim-held/H1/apply", {}, robin.cookie)).status).toBe(200);
    expect((await x.dir.designations(x.NORTH)).owner).toBe(casey.id); expect(x.told(casey.id, /^You are now Company Owner of Northwind Test, in place of Jordan Avery\./)).toHaveLength(1);
    expect(x.told(robin.id, /is now Company Owner/)).toEqual([]); // never the person who acted
  });
});
