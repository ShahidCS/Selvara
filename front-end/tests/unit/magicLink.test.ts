import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { withSetting } from "@/lib/governance";
import { MAGIC_BAD, MAGIC_LINK } from "@/lib/magicLink";
import { totpAt } from "@/lib/totp";

/* CONTROLS AUTH-30 (sign-in links by email) and AUTH-31 (email-first sign-in, the invitation page's context), against the real handlers
   over the in-memory stand-ins. The link replaces the password step only: every test that signs in still gives the authenticator code. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const outbox: MailMessage[] = []; const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); outbox.length = 0; used.clear();
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, o: { cookie?: string; ip?: string } = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: o.ip ?? "198.51.100.7", cookies: o.cookie ? { [COOKIE]: o.cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
async function code(email: string): Promise<string> { // the next unused authenticator code
  const secret = auth.secretOf(email)!;
  let step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) { clock = (used.get(email)! + 1) * 30_000 + 1_000; step = Math.floor(clock / 30_000); }
  used.set(email, step); return totpAt(secret, clock);
}
/** An active member with a confirmed authenticator (signed in once with the password). */
async function member(email: string, role = "employee", person = "Alex Kim") {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) }); expect(v.status).toBe(200);
  return { id, cookie: cookieOf(v) };
}
async function setting(value: "on" | "off") {
  const cur = (await dir.governanceOf(ACME)).company;
  await dir.setGovernance(ACME, "", withSetting(cur, "auth.magicLink", value, { by: "test", byId: "" }, clock), clock, { at: clock, actor: "test", action: "governance.set", target: "auth.magicLink", cat: "Access", space: "ws", ip: "test", tenantId: ACME });
}
const linkTo = (to: string) => [...outbox].reverse().find((m) => m.to === to && /sign-in link/i.test(m.subject))?.text.match(/#magic=([A-Za-z0-9_-]{43})/)?.[1];
const ask = (email: string, ip?: string) => call("POST", "auth/magic-link/request", { email }, { ip });
const open = (token: string, ip?: string) => call("POST", "auth/magic-link/verify", { token }, { ip });
const EMAIL = "alex.kim@company.example";

describe("sign-in links by email (AUTH-30)", () => {
  it("is off by default: the answer is the same 202 and nothing is sent", async () => {
    await member(EMAIL);
    expect((await ask(EMAIL)).status).toBe(202); expect((await ask("nobody@company.example")).status).toBe(202);
    expect(linkTo(EMAIL)).toBeUndefined();
  });
  it("with the company's setting on, the link replaces the password and the second step is still required", async () => {
    const m = await member(EMAIL); await setting("on");
    const res = await ask(EMAIL); expect(res.status).toBe(202); expect(res.body).toBeUndefined(); // the token is never in a response
    const token = linkTo(EMAIL)!; expect(token).toBeTruthy(); expect(outbox.at(-1)!.text).toContain(`${ORIGIN}/login#magic=${token}`);
    const st = await open(token); expect(st.status).toBe(200); expect(st.body).toEqual(expect.objectContaining({ step: "mfa", method: "totp" }));
    expect(st.cookies ?? []).toEqual([]); // no session from the link alone
    const ticket = (st.body as { ticket: string }).ticket;
    expect((await call("POST", "auth/sign-in/verify", { ticket, code: "000000" })).status).toBe(400); // a wrong code is refused by the server
    const v = await call("POST", "auth/sign-in/verify", { ticket, code: await code(EMAIL) }); expect(v.status).toBe(200);
    const row = (await store.sessionsOf(m.id)).find((x) => !x.revokedAt && x.authMethod === "magic"); expect(row?.tenantId).toBe(ACME);
    expect(store.auditLog.some((a) => a.action === "auth.signed_in" && /emailed sign-in link and an authenticator code/.test(a.target))).toBe(true);
    expect(store.auditLog.some((a) => a.action === "auth.magic_link.requested")).toBe(true);
  });
  it("a link works once, and a new link ends the one before it", async () => {
    await member(EMAIL); await setting("on");
    await ask(EMAIL); const first = linkTo(EMAIL)!; await ask(EMAIL); const second = linkTo(EMAIL)!; expect(second).not.toBe(first);
    expect((await open(first)).body).toEqual({ error: MAGIC_BAD });
    expect((await open(second)).status).toBe(200); expect((await open(second)).body).toEqual({ error: MAGIC_BAD });
  });
  it("BP-028: a suspended member gets no link, and one sent before the suspension opens nothing", async () => {
    const m = await member(EMAIL); await setting("on"); await ask(EMAIL); const before = linkTo(EMAIL)!; const sent = outbox.length;
    dir.memberships.find((x) => x.userId === m.id && x.tenantId === ACME)!.status = "Suspended";
    expect((await open(before)).body).toEqual({ error: MAGIC_BAD });
    expect((await ask(EMAIL)).status).toBe(202); expect(outbox.length).toBe(sent);
  });
  it("expires after 15 minutes, and a made-up or malformed token is refused the same way", async () => {
    await member(EMAIL); await setting("on"); await ask(EMAIL); const token = linkTo(EMAIL)!;
    clock += MAGIC_LINK.LINK_MS + 1_000;
    expect((await open(token)).body).toEqual({ error: MAGIC_BAD });
    expect((await open("A".repeat(43))).body).toEqual({ error: MAGIC_BAD }); expect((await open("short")).body).toEqual({ error: MAGIC_BAD }); expect((await open("")).status).toBe(400);
  });
  it("is checked again when the link is opened: turning the setting off ends links already sent", async () => {
    await member(EMAIL); await setting("on"); await ask(EMAIL); const token = linkTo(EMAIL)!;
    await setting("off");
    expect((await open(token)).body).toEqual({ error: MAGIC_BAD });
  });
  it("is checked again at the second step: a link opened before the setting was turned off cannot finish", async () => {
    await member(EMAIL); await setting("on"); await ask(EMAIL);
    const st = await open(linkTo(EMAIL)!); await setting("off");
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(EMAIL) });
    expect(v.status).toBe(400); expect(v.cookies ?? []).toEqual([]);
  });
  it("never goes to platform staff, to a person without an authenticator, to a pending person or to a locked account", async () => {
    await setting("on");
    const sid = await auth.createUser("sam.super@selvara.example", PW, "Sam Super"); await auth.confirmUser(sid); await store.insertProfile({ id: sid, email: "sam.super@selvara.example", person: "Sam Super", status: "Active", requestedAt: clock }); dir.staff.set(sid, "support");
    const nid = await auth.createUser("new.person@company.example", PW, "New Person"); await auth.confirmUser(nid); await store.insertProfile({ id: nid, email: "new.person@company.example", person: "New Person", status: "Active", requestedAt: clock }); dir.addMember(ACME, nid, "employee");
    const pid = await auth.createUser("pending@company.example", PW, "Pat Pending"); await store.insertProfile({ id: pid, email: "pending@company.example", person: "Pat Pending", status: "Pending", requestedAt: clock });
    for (const e of ["sam.super@selvara.example", "new.person@company.example", "pending@company.example"]) { expect((await ask(e)).status).toBe(202); expect(linkTo(e)).toBeUndefined(); }
    await member(EMAIL);
    await store.kvSet("lock", EMAIL, { n: 0, until: clock + 10 * 60_000 }); // the account lockout (AUTH-03) after repeated failures
    expect((await ask(EMAIL, "192.0.2.9")).status).toBe(202); expect(linkTo(EMAIL)).toBeUndefined();
  });
  it("never goes to a Company Admin, of this company or of another one the person belongs to", async () => {
    await setting("on"); await member("jordan.avery@company.example", "admin", "Jordan Avery");
    expect((await ask("jordan.avery@company.example")).status).toBe(202); expect(linkTo("jordan.avery@company.example")).toBeUndefined();
    // a member here who is an admin elsewhere: a session can switch company, so the link is refused for the person
    const m = await member(EMAIL); const other = dir.addCompany("globex-eu", "Globex Test Co"); dir.addMember(other, m.id, "admin");
    expect((await ask(EMAIL)).status).toBe(202); expect(linkTo(EMAIL)).toBeUndefined();
  });
  it("a link sent before the person became a Company Admin no longer works", async () => {
    const m = await member(EMAIL); await setting("on"); await ask(EMAIL); const token = linkTo(EMAIL)!;
    const other = dir.addCompany("globex-eu", "Globex Test Co"); dir.addMember(other, m.id, "admin");
    expect((await open(token)).body).toEqual({ error: MAGIC_BAD });
  });
  it("a session that began with a link cannot switch into a company that does not allow links", async () => {
    const m = await member(EMAIL); await setting("on"); const other = dir.addCompany("globex-eu", "Globex Test Co"); dir.addMember(other, m.id, "employee");
    await ask(EMAIL); const st = await open(linkTo(EMAIL)!);
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(EMAIL) }); expect(v.status).toBe(200);
    const sw = await call("POST", "auth/company", { company: "globex-eu" }, { cookie: cookieOf(v) });
    expect(sw.status).toBe(409); expect((sw.body as { error: string }).error).toMatch(/does not allow sign-in links/);
    expect((await call("POST", "auth/company", { company: "globex-eu" }, { cookie: m.cookie })).status).toBe(200); // the password session may
  });
  it("an account locked after the link was opened cannot finish, and the lock stays", async () => {
    await member(EMAIL); await setting("on"); await ask(EMAIL); const st = await open(linkTo(EMAIL)!);
    await store.kvSet("lock", EMAIL, { n: 0, until: clock + 10 * 60_000 });
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(EMAIL) });
    expect(v.status).toBe(423); expect(v.cookies ?? []).toEqual([]); expect(await store.kvGet("lock", EMAIL)).not.toBeNull();
  });
  it("a session that began with a link ends when the person becomes a Company Admin; a password session does not", async () => {
    const m = await member(EMAIL); await setting("on"); await ask(EMAIL); const st = await open(linkTo(EMAIL)!);
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(EMAIL) }); const viaLink = cookieOf(v);
    expect((await call("GET", "auth/session", {}, { cookie: viaLink })).status).toBe(200);
    dir.memberships.find((x) => x.userId === m.id && x.tenantId === ACME)!.role = "admin";
    expect((await call("GET", "auth/session", {}, { cookie: viaLink })).status).toBe(401);
    expect((await call("GET", "auth/session", {}, { cookie: m.cookie })).status).toBe(200);
  });
  it("requests sent at the same moment pass neither limit, and leave one working link", async () => {
    await member(EMAIL); await setting("on");
    await Promise.all(Array.from({ length: 8 }, (_, i) => ask(EMAIL, `192.0.2.${i + 1}`)));
    const tokens = outbox.filter((m) => m.to === EMAIL).map((m) => m.text.match(/#magic=([A-Za-z0-9_-]{43})/)?.[1]).filter(Boolean) as string[];
    expect(tokens.length).toBeLessThanOrEqual(MAGIC_LINK.MAX_PER_HOUR);
    const answers: number[] = []; for (const t of tokens) answers.push((await open(t)).status);
    expect(answers.filter((x) => x === 200)).toHaveLength(1);
  });
  it("limits requests per person and per network address", async () => {
    await member(EMAIL); await setting("on");
    for (let i = 0; i < MAGIC_LINK.MAX_PER_HOUR + 2; i++) expect((await ask(EMAIL, `192.0.2.${i + 1}`)).status).toBe(202);
    expect(outbox.filter((m) => m.to === EMAIL && /sign-in link/i.test(m.subject))).toHaveLength(MAGIC_LINK.MAX_PER_HOUR);
    let last = 0; for (let i = 0; i < MAGIC_LINK.IP_MAX_PER_HOUR + 1; i++) last = (await ask(`x${i}@company.example`, "192.0.2.200")).status;
    expect(last).toBe(429);
  });
  it("sends nothing, and keeps no token, when email is not set up", async () => {
    await member(EMAIL); await setting("on"); d.mail = null;
    expect((await ask(EMAIL)).status).toBe(202); expect(outbox).toHaveLength(0);
    expect(await store.kvGet("magicOf", (await store.profileByEmail(EMAIL))!.id)).toBeNull();
  });
  it("is not available on the Regulated plan and is off in the catalogue by default", async () => {
    const { settingDef, tierLimit, tierDefault } = await import("@/lib/governance"); const def = settingDef("auth.magicLink")!;
    expect(tierDefault(def, "standard")).toBe("off"); expect(tierLimit(def, "regulated")).toBe("off");
  });
});

describe("email-first sign-in and the invitation page's context (AUTH-31)", () => {
  it("answers the first step by the address's domain alone: the same for a known and an unknown person", async () => {
    await member(EMAIL);
    const known = await call("POST", "auth/sign-in/method", { email: EMAIL }); const unknown = await call("POST", "auth/sign-in/method", { email: "nobody@company.example" });
    expect(known.body).toEqual({ method: "password" }); expect(unknown.body).toEqual(known.body);
    expect((await call("POST", "auth/sign-in/method", { email: "not-an-email" })).status).toBe(400);
  });
  it("shows the holder of a valid invitation link the company, role and inviter, never the invited address", async () => {
    const jordan = await member("jordan.avery@company.example", "admin", "Jordan Avery");
    const res = await call("POST", "team/invitations", { email: "rae.fox@company.example", role: "analyst" }, { cookie: jordan.cookie }); expect(res.status).toBeLessThan(300);
    const token = [...outbox].reverse().find((m) => m.to === "rae.fox@company.example")!.text.match(/#invite=([A-Za-z0-9_-]+)/)![1];
    const c = await call("POST", "auth/invitations/context", { token }); expect(c.status).toBe(200);
    expect(c.body).toEqual({ company: "Acme Test Co", role: "Risk Analyst", invitedBy: "Jordan Avery", expiresAt: expect.any(Number) });
    expect(JSON.stringify(c.body)).not.toContain("rae.fox");
    expect((await call("POST", "auth/invitations/context", { token: "B".repeat(43) })).status).toBe(404);
    expect((await call("POST", "auth/invitations/context", { token: "nope" })).status).toBe(404);
  });
});
