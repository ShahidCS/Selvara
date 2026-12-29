import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { sha256Hex } from "@/server/crypto";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemoryPlatStore } from "@/server/platstore";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { ACCOUNT_PURPOSE } from "@/lib/privilegedRequests";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";

/* Every place that asks for the current password (CONTROLS AUTH-05, AUTH-07): a wrong one counts against the account and the network, and while
   the account is locked or the network is blocked the right one is refused too. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71"; const NEXT = "Copper-willow-Anchor-58";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let ip = "198.51.100.7";
beforeEach(() => {
  clock = 1_800_000_000_000; ip = "198.51.100.7"; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), pstore: new MemoryPlatStore(store), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock, mail: null };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip, cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json" } } satisfies Req);
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const nextCode = async () => { clock += 30_000; return totpAt(auth.secretOf("priya@acme.example")!, clock); };
async function priya() {
  const id = await auth.createUser("priya@acme.example", PW, "Priya Nair"); await auth.confirmUser(id);
  await store.insertProfile({ id, email: "priya@acme.example", person: "Priya Nair", status: "Active", requestedAt: clock }); dir.addMember(ACME, id, "employee");
  const st = (await call("POST", "auth/sign-in", { email: "priya@acme.example", password: PW })).body as { ticket: string };
  const v = await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await nextCode() }); const cookie = cookieOf(v); expect(cookie).not.toBe("");
  const second = await call("POST", "me/authenticators", { password: PW, code: await nextCode(), label: "Second" }, cookie); expect(second.status).toBe(200);
  expect((await call("POST", "me/authenticators/verify", { code: await nextCode() }, cookie)).status).toBe(200); return { id, cookie };
}
type Me = { id: string; cookie: string };
/** Each place, given the password; the rest of the request is right. */
const PLACES: [string, (me: Me, password: string) => Promise<Res>][] = [
  ["confirming the password", (me, password) => call("POST", "me/reauth", { password }, me.cookie)],
  ["changing the password", (me, current) => call("POST", "me/password", { current, next: NEXT }, me.cookie)],
  ["adding an authenticator app", async (me, password) => call("POST", "me/authenticators", { password, code: await nextCode() }, me.cookie)],
  ["replacing an authenticator app", async (me, password) => call("POST", "me/authenticators", { password, code: await nextCode(), replaces: (await auth.listTotp(me.id))[0].id }, me.cookie)],
  ["removing an authenticator app", async (me, password) => {
    return call("POST", `me/authenticators/${(await auth.listTotp(me.id))[1].id}/remove`, { password, code: await nextCode() }, me.cookie);
  }],
  ["confirming with an authenticator code", async (me, password) => call("POST", "me/step-up", { purpose: "export:access", method: "totp", password, code: await nextCode() }, me.cookie)],
  ["confirming with the password and a passkey", async (me, password) => {
    const key = await testAuthenticator(RP, ORIGIN); const reg = JSON.parse(JSON.stringify(key.register("c"))) as { id: string; publicKey: string };
    if (!(await store.passkeysOf(me.id)).length) await store.insertPasskey({ id: reg.id, userId: me.id, publicKey: reg.publicKey, signCount: 0, createdAt: 1, label: "Laptop" });
    return call("POST", "me/step-up", { purpose: ACCOUNT_PURPOSE.codes, method: "passkey", password }, me.cookie);
  }],
];

describe("a place that asks for the current password", () => {
  it.each(PLACES)("%s: wrong passwords lock the account, and the right one is refused while it is locked", async (_n, place) => {
    const me = await priya();
    for (let i = 0; i < 5; i++) expect((await place(me, "Wrong-password-guess-1")).status).toBe(400);
    ip = "198.51.100.8"; // another network: the lock is the account's
    expect((await place(me, PW)).status).toBe(423);
    expect(await auth.signInWithPassword("priya@acme.example", PW)).not.toBeNull(); expect((await auth.listTotp(me.id)).length).toBeGreaterThan(0);
  });
  it.each(PLACES)("%s: refused from a blocked network, with the right password too", async (_n, place) => {
    const me = await priya();
    await store.kvSet("ip", ip, { fails: [], level: 1, until: clock + 60 * 60_000, lastBlockAt: clock, blocks: 1, acts: {} }, 24 * 60 * 60_000);
    expect((await place(me, PW)).status).toBe(403); expect(await auth.signInWithPassword("priya@acme.example", PW)).not.toBeNull();
  });
  it.each(PLACES)("%s: works from the company's trusted office network, whatever others did there", async (_n, place) => {
    const me = await priya(); vi.spyOn(dir, "trustedNetsOf").mockResolvedValue(["198.51.100.0/24"]);
    await store.kvSet("ip", ip, { fails: [], level: 1, until: clock + 60 * 60_000, lastBlockAt: clock, blocks: 1, acts: {} }, 24 * 60 * 60_000);
    const res = await place(me, PW); expect(JSON.stringify(res.body ?? "")).not.toMatch(/network|password is not correct/);
  });
  it("accepting an invitation with an existing account counts and refuses the same way; the answer never says so", async () => {
    await priya(); const OTHER = dir.addCompany("contoso", "Contoso Test"); const token = "a".repeat(43); const boss = await auth.createUser("robin@contoso.example", PW, "Robin Vale");
    await store.insertProfile({ id: boss, email: "robin@contoso.example", person: "Robin Vale", status: "Active", requestedAt: clock }); dir.addMember(OTHER, boss, "admin");
    await dir.createInvitation(OTHER, boss, { email: "priya@acme.example", role: "employee", tokenHash: await sha256Hex(token) }, clock, { at: clock, actor: "Robin Vale", action: "member.invited", target: "", cat: "Access", space: "ws", ip });
    const accept = (password: string) => call("POST", "auth/join-requests", { name: "Priya Nair", email: "priya@acme.example", password, invite: token });
    const joined = () => dir.memberships.some((m) => m.tenantId === OTHER && m.status === "Active" && m.userId !== boss);
    for (let i = 0; i < 5; i++) { ip = `198.51.100.${20 + i}`; expect(await accept("Wrong-password-guess-1")).toEqual({ status: 202 }); }
    ip = "198.51.100.40"; expect(await accept(PW)).toEqual({ status: 202 }); expect(joined()).toBe(false);
    expect((await call("POST", "auth/sign-in", { email: "priya@acme.example", password: PW })).status).toBe(423);
    clock += 31 * 60_000; expect(await accept(PW)).toEqual({ status: 202 }); expect(joined()).toBe(true);
  });
  it("is one of the places above: no other route checks a password", () => {
    const src = ["core.ts", "stepup.ts"].map((f) => readFileSync(`src/server/${f}`, "utf8")).join("\n");
    // sign-in, the invitation, reauth, the change, adding or replacing an app, removing one, and the step-up's two methods
    expect(src.match(/auth\.signInWithPassword\(/g)).toHaveLength(8);
  });
});
