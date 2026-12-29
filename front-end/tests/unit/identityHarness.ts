import { expect } from "vitest";
import { COOKIE, queryOf, handle as raw, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemoryPlatStore } from "@/server/platstore";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Account } from "@/server/billing";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import type { SsoConnection } from "@/server/sso/connection";
import { withSetting, type SettingValue } from "@/lib/governance";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";

/* Two companies on the in-memory stand-ins, driven through `handle` as /api runs it, for the tests of signing in and of who gets back in.
   Synthetic people, companies and domains only. */
export const ORIGIN = "https://app.example.test"; export const RP = "app.example.test"; export const PW = "Lantern-orbit-Quince-71";
export type Who = { id: string; cookie: string; email: string };
export const body = <T,>(r: Res) => r.body as T;
export const error = (r: Res) => (r.body as { error?: string } | undefined)?.error ?? "";
export const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";

export function world() {
  const w = { clock: 1_800_000_000_000, ip: "198.51.100.7" }; const used = new Map<string, number>(); const outbox: MailMessage[] = [];
  const auth = new MemoryAuth(() => w.clock); const store = new MemoryStore(() => w.clock); const dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  const NORTH = dir.addCompany("northwind", "Northwind Test"); const CONTOSO = dir.addCompany("contoso", "Contoso Test");
  const d: Deps = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), pstore: new MemoryPlatStore(store), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => w.clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } };
  const req = (method: string, path: string, b: Record<string, unknown>, cookie?: string): Req => { const [p, q] = path.split("?"); return { method, path: p.split("/").filter(Boolean), body: b, ip: w.ip, cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(q === undefined ? undefined : `?${q}`),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } }; };
  /** Confirms a step-up when one is asked for; `plain` does not. */
  const call = (method: string, path: string, b: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, req(method, path, b, cookie));
  const plain = (method: string, path: string, b: Record<string, unknown> = {}, cookie?: string): Promise<Res> => raw(d, req(method, path, b, cookie));
  async function code(email: string) {
    const secret = auth.secretOf(email)!; const step = Math.floor(w.clock / 30_000);
    if ((used.get(email) ?? -1) >= step) w.clock = (step + 1) * 30_000 + 1_000;
    used.set(email, Math.floor(w.clock / 30_000)); return totpAt(secret, w.clock);
  }
  /** An active person without an authenticator. */
  async function person(email: string, name: string, ...roles: [string, string][]) {
    const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
    await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: w.clock }); for (const [t, r] of roles) dir.addMember(t, id, r); return id;
  }
  async function signIn(email: string, password = PW) {
    const st = await call("POST", "auth/sign-in", { email, password }); const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
    expect(v.status).toBe(200); return cookieOf(v);
  }
  async function member(email: string, name: string, ...roles: [string, string][]): Promise<Who> { const id = await person(email, name, ...roles); return { id, email, cookie: await signIn(email) }; }
  async function staff(email: string, name: string, role: "super" | "support"): Promise<Who> {
    const id = await person(email, name); dir.staff.set(id, role); if (role === "support") return { id, email, cookie: await signIn(email) };
    const key = await testAuthenticator(RP, ORIGIN); const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
    const cookie = cookieOf(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }));
    const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
    expect((await call("POST", "admin/elevation", { reason: "Reset asked for by a customer", ticket: "OPS-301", minutes: 60, assertion: await key.assert(ch.challenge) }, cookie)).status).toBe(200);
    return { id, email, cookie };
  }
  async function setting(tenantId: string, key: string, v: SettingValue) {
    const cur = (await dir.governanceOf(tenantId)).company;
    await dir.setGovernance(tenantId, "", withSetting(cur, key, v, { by: "test", byId: "" }, w.clock), w.clock, { at: w.clock, actor: "test", action: "governance.set", target: key, cat: "Access", space: "ws", ip: "test", tenantId });
  }
  /** A company on a plan with single sign-on, its connection on and used by an admin, its verified domains and its break-glass admins. */
  async function sso(tenantId: string, domains: string[], breakGlass: { id: string; name: string }[]) {
    await d.pstore!.tx({ id: null, name: "test", ip: "test" }, w.clock, async (t) => { await t.insert("billing-account", tenantId, tenantId, { tenantId, ref: tenantId.slice(-4), company: "Test", plan: "Enterprise", cycle: "Monthly", currency: "USD", country: "US",
      contact: { name: "Robin Vale", email: "robin@company.example" }, address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: w.clock } satisfies Account); });
    for (const x of domains) dir.domainRows.push({ id: `dom-${x}`, tenantId, domain: x, status: "Verified", challenge: "t", createdBy: "test", lastCheckAt: null, failures: 0, createdAt: w.clock, verifiedAt: w.clock });
    const c: SsoConnection = { id: "conn-1", protocol: "oidc", status: "Active", issuer: "https://idp.example.test/x", clientId: "c", secret: "", secretHint: "", createdBy: "test", createdAt: w.clock, updatedBy: "test", updatedAt: w.clock,
      adminSignIn: { at: w.clock, by: breakGlass[0]?.name ?? "test", byId: breakGlass[0]?.id ?? "" }, breakGlass: breakGlass.map((b) => ({ userId: b.id, name: b.name })) };
    await d.ws.tx(system(tenantId), w.clock, (t) => t.insert("sso-connection", "main", c));
  }
  const system = (tenantId: string) => ({ id: "", name: "System", role: "system", tenantId, ip: "system" });
  const breakGlass = (tenantId: string) => d.ws.tx(system(tenantId), w.clock, async (t) => (await t.get<SsoConnection>("sso-connection", "main"))!.data.breakGlass!.map((b) => b.name));
  const log = (action: string) => store.auditLog.filter((x) => x.action === action);
  const told = (userId: string, re: RegExp) => store.notices.filter((n) => n.userId === userId && re.test(n.text));
  return { w, d, auth, store, dir, plat, NORTH, CONTOSO, outbox, call, plain, code, person, signIn, member, staff, setting, sso, system, breakGlass, log, told };
}
export type World = ReturnType<typeof world>;
