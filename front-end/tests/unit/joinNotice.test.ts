import { beforeEach, describe, expect, it } from "vitest";
import { actionableFor } from "@/lib/approvalsWaiting";
import type { Actionable } from "@/lib/actionable";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { requestToJoin, resetMembers } from "@/lib/session";
import { ADMIN_ROLE, memberRole } from "@/lib/teamRoles";
import { decideJoin, pendingJoins } from "@/services/joinRequests";
import { body, PW, world, type Who, type World } from "./identityHarness";

/* A request to join reaches the people who decide it (owner decision 2026-12-29); the person who asks gets the same answer as always.
   Synthetic people and companies only. */
let x: World; let casey: Who; let jordan: Who; let lee: Who; let code = "";
beforeEach(async () => {
  x = world(); casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]);
  lee = await x.member("lee@northwind.example", "Lee Park", [x.NORTH, "employee"]); code = "northwind"; expect(await x.dir.companyByCode(code)).toBe(x.NORTH);
});
const join = (email: string, name = "Robin Vale", company = code) => x.call("POST", "auth/join-requests", { name, email, password: PW, company });
const tasks = async (who: Who) => body<Actionable>(await x.call("GET", "ws/data/actionable", {}, who.cookie)).tasks.filter((t) => t.kind === "join-request");

describe("a request to join", () => {
  it("is told to every active admin once per person, and to nobody else; the answer is the same", async () => {
    const first = await join("robin@northwind.example"); expect(first).toEqual({ status: 202 });
    expect(await join("robin@northwind.example")).toEqual(first); expect(await join("robin@northwind.example", "Robin Vale", "no-such-company")).toEqual(first);
    for (const a of [casey, jordan]) expect(x.told(a.id, /Robin Vale asks to join Northwind Test/)).toEqual([expect.objectContaining({ link: "/ws/team/members", tenantId: x.NORTH })]);
    expect(x.told(lee.id, /asks to join/)).toEqual([]);
    x.w.ip = "198.51.100.8"; await join("sky@northwind.example", "Sky Tan"); expect(x.told(casey.id, /asks to join/)).toHaveLength(2);
  });
  it("is a decision in the admins' My Work until one of them decided it", async () => {
    await join("robin@northwind.example"); const mine = await tasks(casey);
    expect(mine).toEqual([expect.objectContaining({ title: "Decide Robin Vale's request to join", path: "/ws/team/members", decision: true })]); expect(await tasks(jordan)).toHaveLength(1); expect(await tasks(lee)).toEqual([]);
    const id = mine[0].id.slice("join:".length); expect((await x.call("POST", `team/join-requests/${id}/approve`, { reason: "Joins the compliance team" }, jordan.cookie)).status).toBe(200); expect(await tasks(casey)).toEqual([]);
  });
});
describe("in the demonstration", () => {
  it("the admins are told once and see it in My Work until it is decided", async () => {
    resetMembers(); appStore.set({ role: "admin" }); const input = { name: "Robin Vale", email: "robin@visitor.example", password: PW }; await requestToJoin(input); await requestToJoin(input);
    const admins = DATA.people.filter((p) => memberRole(p) === ADMIN_ROLE && !p.suspended); expect(admins.length).toBeGreaterThan(0); for (const a of admins) expect(demoNoticesFor(a.name).filter((n) => /Robin Vale asks to join/.test(n.text))).toHaveLength(1);
    const open = () => actionableFor("admin").tasks.filter((t) => t.kind === "join-request"); expect(open()).toHaveLength(1); expect(actionableFor("employee").tasks.filter((t) => t.kind === "join-request")).toEqual([]);
    await decideJoin(pendingJoins()[0].id, "reject", "Not a colleague of ours"); expect(open()).toEqual([]); resetMembers();
  });
});
