import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { changeHelp, settingDef } from "@/lib/governance";
import { NEED_SECOND_ADMIN, NEED_SECOND_ADMIN_SETTING, noSecondApprover, secondAdminBlock } from "@/lib/rules";

/* What the only admin of a company is told (SOD_MATRIX sections 10, 12, 23 and 24), and the role names in requests. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
beforeEach(() => {
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  const plat = new MemoryPlatform(store, dir);
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie = ""): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
  headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } } as Req);
const body = <T,>(r: Res) => r.body as T; const error = (r: Res) => body<{ error?: string }>(r).error ?? "";
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id); await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role); clock += 31_000;
  const st = body<{ ticket: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const v = await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await totpAt(auth.secretOf(email)!, clock) }); expect(v.status).toBe(200);
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const WHY = "They leave the company this week";

describe("a company whose other admin has to go", () => {
  it("refuses the role change and the offboarding with what to do now, and suspending ends the access at once", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const demote = await call("POST", `team/members/${casey.id}/role`, { role: "employee" }, jordan.cookie);
    expect([demote.status, error(demote)]).toEqual([409, secondAdminBlock(0, true)]);
    const off = await call("POST", `ws/people/${casey.id}/offboard`, { transferToId: jordan.id }, jordan.cookie);
    expect([off.status, error(off)]).toEqual([400, noSecondApprover(true)]);
    for (const text of [secondAdminBlock(0, true)!, noSecondApprover(true)]) { expect(text).toMatch(/suspend them in Team & Rules › Members/); expect(text).toMatch(/invite a second admin \(Team & Rules › Invitations\)/); }
    expect((await call("GET", "me/security", {}, casey.cookie)).status).toBe(200);
    expect((await call("POST", `ws/members/${casey.id}/suspend`, { reason: WHY }, jordan.cookie)).status).toBe(200);
    expect((await call("GET", "me/security", {}, casey.cookie)).status).toBe(401); expect((await dir.membership(ACME, casey.id))!.status).toBe("Suspended");
    const again = await call("POST", `ws/people/${casey.id}/offboard`, { transferToId: jordan.id }, jordan.cookie);
    expect(error(again)).toBe(noSecondApprover(false)); expect(error(again)).not.toMatch(/suspend/);
  });
  it("never suggests suspending the Company Owner, who cannot be suspended", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    expect(error(await call("POST", `ws/people/${jordan.id}/offboard`, { transferToId: casey.id }, casey.cookie))).toBe(noSecondApprover(false));
  });
});

describe("a company with one admin", () => {
  it("reads one plain message for a setting, a shorter retention period and a trusted network", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const asks = [await call("POST", "team/governance/sso.jit", { value: "on", reason: "New starters join through the provider" }, jordan.cookie),
      await call("POST", "team/retention/issues", { months: 24, reason: "The policy was shortened by the board" }, jordan.cookie),
      await call("POST", "team/trusted-networks", { net: "203.0.113.0/24", label: "Head office" }, jordan.cookie)];
    for (const r of asks) expect([r.status, error(r)]).toEqual([409, NEED_SECOND_ADMIN_SETTING]);
    const alone = async () => body<{ alone: boolean }>(await call("GET", "team/governance", {}, jordan.cookie)).alone;
    expect(await alone()).toBe(true); const casey = await member("casey@acme.example", "admin", "Casey Morgan"); expect(await alone()).toBe(false);
    dir.memberships.find((m) => m.userId === casey.id)!.status = "Suspended"; expect(await alone()).toBe(true); // nobody active could approve
    for (const t of [NEED_SECOND_ADMIN, NEED_SECOND_ADMIN_SETTING]) { expect(t).toContain("(Team & Rules › Invitations)"); expect(t).not.toMatch(/; [A-Z]/); }
  });
});

describe("requests name roles as the screens do", () => {
  it("in the title of a role change and of an invitation", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); await member("casey@acme.example", "admin", "Casey Morgan"); const owen = await member("owen@acme.example", "owner", "Owen Hart"); const eve = await member("eve@acme.example", "employee", "Eve Lind");
    await call("POST", `team/members/${eve.id}/role`, { role: "billing" }, jordan.cookie); await call("POST", `team/members/${owen.id}/role`, { role: "analyst" }, jordan.cookie);
    await call("POST", "team/invitations", { email: "new@acme.example", role: "admin" }, jordan.cookie);
    expect(body<{ title: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).map((x) => x.title).sort()).toEqual(["Change Owen Hart from Process Owner to Risk Analyst", "Grant Billing admin to Eve Lind", "Invite new@acme.example as Company Admin"]);
  });
});

describe("the governance form says what the server will do", () => {
  const sso = settingDef("sso.enforce")!, jit = settingDef("sso.jit")!;
  it("every change of single sign-on required waits for a second admin, or for platform staff while there is none", () => {
    for (const [from, to] of [["off", "all"], ["all", "off"]] as const) { const h = changeHelp(sso, from, to, false); expect(h.second).toBe(true); expect(h.text).toMatch(/a second admin approves it \(never you\)/); expect(h.text).toMatch(/Selvara platform staff decide it while you have no second admin/); expect(h.text).not.toMatch(/never decide|at once/); }
  });
  it("another setting: stricter applies at once, looser waits, and the only admin is told before sending it", () => {
    expect(changeHelp(jit, "on", "off", false)).toEqual({ second: false, text: "Stricter: applies at once." });
    expect(changeHelp(jit, "off", "on", false)).toEqual({ second: true, text: "Looser: a second admin approves it (never you). Selvara staff never decide it." });
    expect(changeHelp(jit, "off", "on", true)).toEqual({ second: true, text: NEED_SECOND_ADMIN_SETTING }); expect(changeHelp(jit, "off", "off", true)).toEqual({ second: false, text: "Choose a different value." });
  });
});
