import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { remindClosing, tellClosing } from "@/server/closureNotices";
import { MEMBER_LIST_MAX } from "@/server/directory";
import { runTick } from "@/server/scheduler";
import { PW, body, world, type Who, type World } from "./identityHarness";

/* A company with more members than one page lists (SOD_MATRIX section 28: a rule never decides from a list cut at a limit): the pages list the
   first MEMBER_LIST_MAX people; rules, jobs and notices read every member. The database's own read is in tests/db/isolation.test.ts. Synthetic
   people and companies only. */
const DAY = 86_400_000;
let x: World; let abel: Who; let priya: Who; let zoe: Who; let zed: Who;
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  abel = await m("abel", "Abel Avery", "admin"); priya = await m("priya", "Priya Nair", "employee"); zoe = await m("zoe", "Zoe Young", "admin"); zed = await m("zed", "Zed Zimmer", "admin");
  for (let i = 0; i < MEMBER_LIST_MAX; i++) { const id = `v-${i}`; await x.store.insertProfile({ id, email: `reader${i}@northwind.example`, person: `Reader ${String(i).padStart(3, "0")}`, status: "Active", requestedAt: x.w.clock }); x.dir.addMember(x.NORTH, id, "viewer"); }
});
const ok = (r: { status: number; body?: unknown }) => { expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r; };

describe("a company with more members than one page lists", () => {
  it("the pages list the first of them", async () => {
    const list = body<{ name: string }[]>(ok(await x.call("GET", "team/members", {}, abel.cookie))); expect(list).toHaveLength(MEMBER_LIST_MAX); expect(list[0].name).toBe("Abel Avery");
    const people = body<{ people: { name: string }[] }>(ok(await x.call("GET", "ws/data/people", {}, abel.cookie))).people; expect(people).toHaveLength(MEMBER_LIST_MAX); expect(people.some((p) => p.name === "Zoe Young")).toBe(false);
  });
  it("a named approver after them is reminded, and nobody is told to name another one", async () => {
    ok(await x.call("POST", "me/reauth", { password: PW }, abel.cookie));
    ok(await x.call("POST", `ws/people/${priya.id}/mfa-reset`, { reason: "Lost authenticator device", reasonText: "The telephone was lost on a journey", ticket: "HD-1024", approverId: zoe.id, checks: [true, true, true] }, abel.cookie));
    x.w.clock += 13 * 3_600_000; await runTick(x.d, ["approval-reminders"]); expect(x.told(zoe.id, /^Reminder: "Reset MFA/)).toHaveLength(1); expect(x.told(abel.id, /can no longer decide/)).toEqual([]);
  });
  it("a deciding duty held by somebody after them is held", async () => {
    x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} }); const yara = await x.member("yara@northwind.example", "Yara York", [x.NORTH, "employee"]); for (const w of [priya, yara]) x.dir.memberships.find((m) => m.userId === w.id)!.duties = ["compliance_lead"];
    expect(body<{ warning?: string }>(ok(await x.call("POST", `team/members/${priya.id}/duties`, { duty: "compliance_lead", on: false, reason: "They moved to another team" }, abel.cookie))).warning).toBeUndefined();
    expect(x.log("member.duty.none_left")).toEqual([]);
  });
  it("every Company Admin is told that the company closes, whatever their name", async () => {
    expect(await tellClosing(x.d, "test:closing", { tenantId: x.NORTH, ref: "northwind", name: "Northwind Test", exportUntil: x.w.clock + 30 * DAY }, "approved")).toBe(true);
    for (const w of [abel, zoe, zed]) expect(x.told(w.id, /is closing/)).toHaveLength(1); expect(x.log("platform.company.closure_notice")[0].target).toMatch(/3 company admins, 3 emails sent$/);
  });
  it("only a page cuts its list, after the directory's read", () => {
    const root = path.resolve(__dirname, "../../src/server"); const files: string[] = []; const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = path.join(dir, f); if (statSync(p).isDirectory()) walk(p); else files.push(p); } }; walk(root);
    const uses = files.filter((f) => /\bMEMBER_LIST_MAX\b/.test(readFileSync(f, "utf8"))).map((f) => path.relative(root, f)).sort();
    expect(uses).toEqual(["core.ts", "directory.ts", "support.ts", "ws/insight.ts", "ws/people.ts"]);
    expect(/async members\([\s\S]*?\n {2}\}/.exec(readFileSync(path.join(root, "directory.ts"), "utf8"))![0]).not.toMatch(/\blimit\b/i);
  });
});

describe("a closing company without an active Company Admin", () => {
  it("is in the platform's log once, and the reminder goes to the first admin there is", async () => {
    const say = () => tellClosing(x.d, "test:closing-7", { tenantId: x.NORTH, ref: "northwind", name: "Northwind Test", exportUntil: x.w.clock + 6 * DAY }, "reminder");
    const all = [abel, zoe, zed]; for (const w of all) x.dir.memberships.find((m) => m.userId === w.id)!.status = "Suspended";
    expect([await say(), await say()]).toEqual([false, false]); expect(x.log("platform.company.closure_notice").map((e) => e.target)).toEqual([expect.stringMatching(/^northwind \(Northwind Test\): reminder before the deletion after .* UTC; nobody told: the company has no active Company Admin$/)]);
    x.dir.memberships.find((m) => m.userId === zoe.id)!.status = "Active"; expect([await say(), await say()]).toEqual([true, false]); expect(x.told(zoe.id, /^Reminder: .* is closing/)).toHaveLength(1);
    expect(await remindClosing(x.d)).toEqual({ done: 0, failed: 0 });
  });
  it("tells the Company Owner and the Company Admins, not the Process Owners", async () => {
    const owen = await x.member("owen@northwind.example", "Owen Hart", [x.NORTH, "owner"]);
    await tellClosing(x.d, "test:closing", { tenantId: x.NORTH, ref: "northwind", name: "Northwind Test", exportUntil: x.w.clock + 30 * DAY }, "approved"); expect(x.told(owen.id, /is closing/)).toEqual([]); expect(x.told(abel.id, /is closing/)).toHaveLength(1);
  });
});
