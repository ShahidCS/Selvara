import { beforeEach, describe, expect, it } from "vitest";
import { body, error, world, type Who, type World } from "./identityHarness";
import { ASSIST_NOW_YOURS, assistNowYours } from "@/lib/rules";
import { requestPath } from "@/lib/requestPath";

/* Where a Team request that needs a decision opens, and what is said when a request sent to Selvara can be decided by the company after all
   (SOD_MATRIX section 23). Synthetic people and companies only. */
let x: World; let casey: Who, alex: Who;
const REASON = { reason: "Handing over before a long leave" };
beforeEach(async () => { x = world(); casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); alex = await x.member("alex@northwind.example", "Alex Chen", [x.NORTH, "admin"]); });
const post = (who: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", path, b, who.cookie);
const tasks = async (who: Who) => body<{ actionable: { tasks: { id: string; path: string | null }[] } }>(await x.call("GET", "ws/data/actionable", {}, who.cookie));

describe("a request that needs a decision opens where it is decided", () => {
  it("My Work opens Team & Rules, Requests, and Provisioning for the identity provider's", async () => {
    const riley = await x.member("riley@northwind.example", "Riley Quinn", [x.NORTH, "analyst"]);
    const id = body<{ id: string }>(await post(casey, `team/members/${riley.id}/role`, { role: "owner" })).id;
    expect(JSON.stringify(await tasks(alex))).toContain(`"path":"/ws/team/requests"`); expect(id).toBeTruthy();
    for (const kind of ["scim.token", "scim.mapping"]) expect(requestPath(kind, "team", "T1", {})).toBe("/ws/team/scim");
  });
  it("My Work opens Team & Rules, Vendor rules, for the number of people a Critical vendor takes", async () => {
    expect((await post(casey, "ws/vendor-settings/critical-approvers", { people: 2, reason: "Fewer people decide in the summer" })).status).toBe(202);
    expect(JSON.stringify(await tasks(alex))).toContain(`"path":"/ws/team/vendors"`);
  });
  it("the notices about a duty, a setting and the Company Owner role carry that link, for this company", async () => {
    const riley = await x.member("riley@northwind.example", "Riley Quinn", [x.NORTH, "owner"]); const sam = await x.member("sam@northwind.example", "Sam Reed", [x.NORTH, "admin"]);
    expect((await post(casey, `team/members/${riley.id}/duties`, { duty: "compliance_lead", on: true, ...REASON })).status).toBe(202);
    expect((await post(casey, "team/owner-transfer", { userId: alex.id, ...REASON })).status).toBe(202);
    expect((await post(casey, "team/governance/risk.maxAcceptanceMonths", { value: 24, reason: "Long programmes need more time" })).status).toBe(202);
    const got = x.store.notices.filter((n) => n.userId === sam.id && /asked to/.test(n.text)); expect(got).toHaveLength(3);
    expect(x.told(casey.id, /asked to make/)).toEqual([]); // the person who asked
    for (const n of got) expect(n).toMatchObject({ link: "/ws/team/requests", tenantId: x.NORTH });
  });
});

describe("a request sent to Selvara that the company can now decide", () => {
  it("says to withdraw it and ask again, and tells the person who asked once when Selvara staff meet it", async () => {
    const zed = await x.staff("zed@platform.example", "Zed Moss", "super");
    const id = body<{ id: string; assisted: boolean }>(await post(casey, "team/owner-transfer", { userId: alex.id, ...REASON })).id;
    const row = async (who: Who) => body<{ id: string; block: string | null }[]>(await x.call("GET", "team/approvals", {}, who.cookie)).find((r) => r.id === id)!;
    expect((await row(casey)).block).toBe("Selvara platform staff decide this request: your company has no second admin who could.");
    const sam = await x.member("sam@northwind.example", "Sam Reed", [x.NORTH, "admin"]);
    const others = assistNowYours("Casey Morgan"); expect(others).toBe("Your company can now decide this. Ask Casey Morgan to withdraw it and ask again."); expect((await row(sam)).block).toBe(others); expect((await row(casey)).block).toBe(ASSIST_NOW_YOURS);
    const no = await post(sam, `team/approvals/${id}/approve`, REASON); expect([no.status, error(no)]).toEqual([403, others]);
    const said = () => x.told(casey.id, /your company can now decide it/i);
    expect(said()).toEqual([]);
    for (let k = 0; k < 2; k++) expect((await post(zed, `admin/assisted-requests/${id}/approve`, REASON)).status).toBe(409);
    expect(said()).toHaveLength(1); expect(said()[0]).toMatchObject({ link: "/ws/team/requests", tenantId: x.NORTH }); expect(said()[0].text).not.toMatch(/Zed/); expect(x.told(sam.id, /can now decide/)).toEqual([]);
    expect((await post(casey, `team/approvals/${id}/withdraw`)).status).toBe(200);
    const again = body<{ id: string; assisted: boolean }>(await post(casey, "team/owner-transfer", { userId: alex.id, ...REASON })); expect(again.assisted).toBe(false);
    expect((await post(sam, `team/approvals/${again.id}/approve`, REASON)).status).toBe(200);
  });
});
