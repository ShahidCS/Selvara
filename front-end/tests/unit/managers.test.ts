import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { JobCtx } from "@/server/scheduler";
import { totpAt } from "@/lib/totp";
import { managerBlock, managerOf } from "@/lib/managers";
import { escalateTo } from "@/server/controlJobs";

/* A member's manager (gap G4; migration 0044): the rule, the Team route and who hears of overdue work. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7",
  cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } } as Req);
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000; used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await totpAt(secret, clock) });
  return { id, cookie: cookieOf(v) };
}

describe("the rule", () => {
  const m = (userId: string, role: string, manager: string | null = null, status = "Active") => ({ userId, role, status, manager });
  const team = [m("a", "admin"), m("b", "owner", "a"), m("c", "employee", "b"), m("x", "auditor"), m("gone", "employee", null, "Removed")];
  it("refuses oneself, inactive people, outside roles and loops; clearing is always allowed for a member", () => {
    expect(managerBlock(team, "c", "a")).toBeNull();
    expect(managerBlock(team, "c", null)).toBeNull();
    expect(managerBlock(team, "c", "c")).toMatch(/own manager/);
    expect(managerBlock(team, "c", "gone")).toMatch(/active member/);
    expect(managerBlock(team, "c", "x")).toMatch(/cannot be a manager/);
    expect(managerBlock(team, "x", "a")).toMatch(/have no manager/);
    expect(managerBlock(team, "a", "c")).toMatch(/loop/); // c reports to b, who reports to a
    expect(managerBlock(team, "gone", "a")).toMatch(/not active/);
  });
  it("a manager who left counts as none", () => {
    expect(managerOf(team, "c")).toBe("b");
    expect(managerOf([...team, m("d", "employee", "gone")], "d")).toBeNull();
  });
  it("overdue work goes to each owner's manager, and to the admins for an owner with none", () => {
    const ctx = { members: [{ id: "a", role: "admin" }, { id: "a2", role: "admin" }, { id: "b", role: "owner", manager: "a" }, { id: "c", role: "employee", manager: "b" }, { id: "e", role: "employee" }] } as unknown as JobCtx;
    expect(escalateTo(ctx, ["c"])).toEqual(["b"]);
    expect(escalateTo(ctx, ["c", "b"]).sort()).toEqual(["a", "b"]);
    expect(escalateTo(ctx, ["c", "e"]).sort()).toEqual(["a", "a2", "b"]);
    expect(escalateTo(ctx, []).sort()).toEqual(["a", "a2"]);
  });
});

describe("POST team/members/:id/manager", () => {
  it("a company admin sets and clears it, audited; the server refuses what the rule refuses; others cannot", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Lee"); const casey = await member("casey@company.example", "owner", "Casey Moss");
    const avery = await member("avery@company.example", "employee", "Avery Stone");
    expect((await call("POST", `team/members/${avery.id}/manager`, { managerId: casey.id }, avery.cookie)).status).toBe(403); // not an admin
    expect(body(await call("POST", `team/members/${avery.id}/manager`, { managerId: casey.id }, jordan.cookie))).toEqual({ manager: casey.id });
    expect(store.auditLog.filter((x) => x.action === "member.manager.set").at(-1)!.target).toBe("Avery Stone: manager Casey Moss");
    const list = body<{ id: string; manager: string | null }[]>(await call("GET", "team/members", {}, jordan.cookie));
    expect(list.find((x) => x.id === avery.id)!.manager).toBe(casey.id);
    expect(error(await call("POST", `team/members/${casey.id}/manager`, { managerId: avery.id }, jordan.cookie))).toMatch(/loop/);
    expect(error(await call("POST", `team/members/${avery.id}/manager`, { managerId: avery.id }, jordan.cookie))).toMatch(/own manager/);
    expect((await call("POST", `team/members/${avery.id}/manager`, { managerId: "not-a-member" }, jordan.cookie)).status).toBe(400);
    expect(body(await call("POST", `team/members/${avery.id}/manager`, { managerId: null }, jordan.cookie))).toEqual({ manager: null });
    expect(store.auditLog.filter((x) => x.action === "member.manager.cleared")).toHaveLength(1);
  });
});
