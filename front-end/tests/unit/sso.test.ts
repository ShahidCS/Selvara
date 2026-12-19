import { beforeEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Account } from "@/server/billing";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { withSetting, type SettingValue } from "@/lib/governance";
import { issuerBlock, type OidcFetch } from "@/server/sso/oidc";
import { SSO_COOKIE } from "@/server/sso/connection";
import { jwtRS256, newKeyPair } from "@/server/integrations/net";

/* SSO phase S2b: OpenID Connect sign-in (docs/architecture/SSO_SCIM_PLAN.md sections 4.2 and 4.3; server/sso; SOD_MATRIX section 38; CONTROLS
   AUTH-24). A fake identity provider answers discovery, its keys and the token endpoint through Deps.ssoFetch, and signs real RS256 ID tokens,
   so the library's checks (signature, issuer, audience, nonce, PKCE, state) all run. Synthetic people, domains and hosts only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
const ISSUER = "https://idp.example.test/acme"; const CLIENT = "selvara-client"; const SECRET = "synthetic-client-secret-0001";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
let dns = new Map<string, string[][]>(); const used = new Map<string, number>();

/* ---------- the fake identity provider ---------- */
const keys = newKeyPair(); const otherKeys = newKeyPair();
interface Grant { challenge: string; nonce: string; clientId: string; redirect: string }
let grants = new Map<string, Grant>(); let calls: string[] = [];
/** What the next sign-in at the provider returns: the claims, and tampering for the negative tests. */
let next: { claims: Record<string, unknown>; badSig?: boolean; aud?: string; nonce?: string; iss?: string } = { claims: {} };
const idp: OidcFetch = async (raw, init) => {
  const u = new URL(raw); calls.push(`${init.method} ${u.pathname}`);
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (u.pathname === "/acme/.well-known/openid-configuration") return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys`,
    response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"] });
  if (u.pathname === "/acme/keys") return json({ keys: [keys.jwk] });
  if (u.pathname === "/acme/token") {
    const b = new URLSearchParams(String(init.body)); const g = grants.get(b.get("code") ?? ""); grants.delete(b.get("code") ?? "");
    if (!g || b.get("client_id") !== CLIENT || b.get("client_secret") !== SECRET || b.get("redirect_uri") !== g.redirect) return json({ error: "invalid_grant" }, 400);
    if (createHash("sha256").update(b.get("code_verifier") ?? "").digest("base64url") !== g.challenge) return json({ error: "invalid_grant" }, 400);
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: next.iss ?? ISSUER, aud: next.aud ?? CLIENT, iat: now, exp: now + 300, nonce: next.nonce ?? g.nonce, ...next.claims };
    return json({ access_token: "synthetic-access", token_type: "Bearer", expires_in: 300, id_token: jwtRS256(claims, next.badSig ? otherKeys.privateKeyPem : keys.privateKeyPem, keys.kid) });
  }
  return json({ error: "not found" }, 404);
};
/** The browser at the provider: it signs in and is sent back with a code (what the provider would put in the redirect). */
function atProvider(url: string, opts: { error?: string; stateOverride?: string } = {}) {
  const u = new URL(url); expect(u.origin + u.pathname).toBe(`${ISSUER}/authorize`);
  expect(u.searchParams.get("code_challenge_method")).toBe("S256"); expect(u.searchParams.get("scope")).toBe("openid email profile");
  const state = opts.stateOverride ?? u.searchParams.get("state")!;
  if (opts.error) return `?error=${opts.error}&state=${state}`;
  const code = randomUUID(); grants.set(code, { challenge: u.searchParams.get("code_challenge")!, nonce: u.searchParams.get("nonce")!, clientId: u.searchParams.get("client_id")!, redirect: u.searchParams.get("redirect_uri")! });
  return `?code=${code}&state=${state}`;
}

beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); dns = new Map(); grants = new Map(); calls = []; next = { claims: {} };
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store), ssoFetch: idp, txt: async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, sso?: string): Promise<Res> {
  const cookies: Record<string, string> = {}; if (cookie) cookies[COOKIE] = cookie; if (sso) cookies[SSO_COOKIE] = sso;
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res, name = COOKIE) => res.cookies?.map((c) => c.match(new RegExp(`^${name}=([^;]*)`))?.[1]).find(Boolean) || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, name: string, signIn = true) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  dir.addMember(ACME, id, role);
  return { id, cookie: signIn ? await passwordSignIn(email) : "" };
}
async function passwordSignIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200); return cookieOf(v);
}
async function plan(name: string) {
  const ps = d.pstore as MemoryPlatStore;
  await ps.tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    const acc: Account = { tenantId: ACME, ref: ACME.slice(-4), company: "Acme Test Co", plan: name, cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" },
      address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: clock };
    const cur = await t.get<Account>("billing-account", ACME);
    if (cur) await t.update("billing-account", ACME, acc, cur.version); else await t.insert("billing-account", ACME, ACME, acc);
  });
}
async function setting(key: string, v: SettingValue) {
  const cur = (await dir.governanceOf(ACME)).company;
  await dir.setGovernance(ACME, "", withSetting(cur, key, v, { by: "test", byId: "" }, clock), clock, { at: clock, actor: "test", action: "governance.set", target: key, cat: "Access", space: "ws", ip: "test", tenantId: ACME });
}
async function verifyDomain(cookie: string, domain: string) {
  const v = body<{ id: string; host: string; value: string }>(await call("POST", "team/domains", { domain }, cookie));
  dns.set(v.host, [[v.value]]);
  expect((await call("POST", `team/domains/${v.id}/verify`, {}, cookie)).status).toBe(200);
}
type View = { status: string; issuer: string; secretHint: string; test: { ok: boolean; mfa: boolean; detail: string; fresh: boolean } | null } | null;
const data = async (cookie: string) => body<{ entitled: boolean; canEdit: boolean; connection: View; redirectUri: string }>(await call("GET", "ws/data/sso", {}, cookie));
const save = (cookie: string, extra: Record<string, unknown> = {}) => call("POST", "ws/sso/connection", { issuer: ISSUER, clientId: CLIENT, clientSecret: SECRET, ...extra }, cookie);
/** The admin's test: start, the provider, back. */
async function test(cookie: string, claims: Record<string, unknown>) {
  const s = await call("POST", "ws/sso/connection/test", {}, cookie); expect(s.status).toBe(200);
  next = { claims };
  return call("POST", "auth/sso/callback", { query: atProvider(body<{ url: string }>(s).url) }, cookie, cookieOf(s, SSO_COOKIE));
}
const avery = { sub: "00u-avery", email: "avery@acme-sso.example", email_verified: true, name: "Avery Stone", amr: ["pwd", "mfa"] };
/** Professional plan, a verified domain, a saved, tested and active connection. The owner is Jordan. */
async function ready() {
  await plan("Professional");
  const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
  await verifyDomain(jordan.cookie, "acme-sso.example");
  expect((await save(jordan.cookie)).status).toBe(200);
  expect(body<{ test: { ok: boolean } }>(await test(jordan.cookie, { ...avery, sub: "00u-jordan", email: "jordan@acme-sso.example" })).test.ok).toBe(true);
  expect((await call("POST", "ws/sso/connection/activate", {}, jordan.cookie)).status).toBe(200);
  return { jordan };
}
/** A person's single sign-on, from the email to the answer of the callback. */
async function sso(email: string, claims: Record<string, unknown>, tamper: Partial<typeof next> = {}) {
  const s = await call("POST", "auth/sso/start", { email }); if (s.status !== 200) return s;
  next = { claims, ...tamper };
  return call("POST", "auth/sso/callback", { query: atProvider(body<{ url: string }>(s).url) }, undefined, cookieOf(s, SSO_COOKIE));
}

describe("the issuer address", () => {
  it("must be https on port 443, a host name, without a query", () => {
    expect(issuerBlock(ISSUER)).toBeNull();
    for (const bad of ["http://idp.example.test", "https://idp.example.test:8443/x", "https://10.0.0.1/x", "https://idp.example.test/x?a=1", "https://localhost/x", "not a url"]) expect(issuerBlock(bad)).not.toBeNull();
  });
});

describe("the connection (Team › Single sign-on)", () => {
  it("needs the plan and the owner (or a delegate); the secret is never shown again", async () => {
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
    expect(error(await save(jordan.cookie))).toMatch(/Professional and Enterprise/);
    await plan("Professional");
    const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    expect((await save(casey.cookie)).status).toBe(403); // not the owner, not delegated
    const morgan = await member("morgan@acme-sso.example", "analyst", "Morgan Hale");
    expect((await call("GET", "ws/data/sso", {}, morgan.cookie)).status).toBe(403);
    expect(error(await save(jordan.cookie, { issuer: "http://idp.example.test" }))).toMatch(/https/);
    expect(error(await save(jordan.cookie, { issuer: "https://idp.example.test/other" }))).toMatch(/discovery/);
    const ok = await save(jordan.cookie); expect(ok.status).toBe(200);
    const v = (await data(jordan.cookie)).connection!;
    expect(v.status).toBe("Draft"); expect(v.secretHint).toBe("…0001"); expect(JSON.stringify(v)).not.toContain(SECRET);
    expect(log("sso.connection.created")).toHaveLength(1);
  });
  it("is turned on only after a test that passed, with a verified domain", async () => {
    await plan("Professional");
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
    await save(jordan.cookie);
    expect(error(await call("POST", "ws/sso/connection/activate", {}, jordan.cookie))).toMatch(/Verify at least one email domain/);
    await verifyDomain(jordan.cookie, "acme-sso.example");
    expect(error(await call("POST", "ws/sso/connection/activate", {}, jordan.cookie))).toMatch(/Test the connection first/);
    // a test as someone outside the verified domains fails and changes nothing
    const bad = await test(jordan.cookie, { ...avery, email: "avery@elsewhere.example" });
    expect(body<{ test: { ok: boolean; detail: string } }>(bad).test).toMatchObject({ ok: false, detail: expect.stringMatching(/verified domains/) });
    expect((await data(jordan.cookie)).connection!.status).toBe("Draft");
    const good = await test(jordan.cookie, avery);
    expect(body<{ test: { ok: boolean; mfa: boolean } }>(good).test).toMatchObject({ ok: true, mfa: true });
    expect((await data(jordan.cookie)).connection!.status).toBe("Tested");
    expect(store.auditLog.some((x) => x.action === "sso.identity.linked")).toBe(false); // a test links nobody
    expect((await call("POST", "ws/sso/connection/activate", {}, jordan.cookie)).status).toBe(200);
    expect(error(await save(jordan.cookie))).toMatch(/Turn single sign-on off/);
  });
  it("a test result belongs to the admin who started it", async () => {
    await plan("Professional");
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee"); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    await save(jordan.cookie);
    const s = await call("POST", "ws/sso/connection/test", {}, jordan.cookie); next = { claims: avery };
    const back = await call("POST", "auth/sso/callback", { query: atProvider(body<{ url: string }>(s).url) }, casey.cookie, cookieOf(s, SSO_COOKIE));
    expect(back.status).toBe(403);
  });
});

describe("signing in through the identity provider", () => {
  it("links an active member by email at the first sign-in, then asks Selvara's second step", async () => {
    await ready();
    const av = await member("avery@acme-sso.example", "analyst", "Avery Stone");
    const r = await sso("avery@acme-sso.example", avery);
    expect(r.status).toBe(200); expect(body<{ step: string }>(r).step).toBe("mfa");
    expect(log("sso.identity.linked")).toHaveLength(1);
    const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(r).ticket, code: await code("avery@acme-sso.example") });
    expect(v.status).toBe(200);
    const row = await store.sessionByHash(createHash("sha256").update(cookieOf(v)).digest("hex"));
    expect(row).toMatchObject({ userId: av.id, authMethod: "sso", tenantId: ACME });
    expect(log("auth.signed_in").at(-1)!.target).toMatch(/through single sign-on and an authenticator code/);
    // the second time the link is used (same subject), even if the provider sends another address in the domain
    const again = await sso("avery@acme-sso.example", { ...avery, email: "a.stone@acme-sso.example" });
    expect(body<{ step: string }>(again).step).toBe("mfa"); expect(log("sso.identity.linked")).toHaveLength(1);
  });
  it("refuses people who are not active members, unverified emails, other domains and platform staff", async () => {
    await ready();
    expect(error(await sso("avery@acme-sso.example", avery))).toMatch(/no Selvara account/);
    await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    expect(error(await sso("avery@acme-sso.example", { ...avery, email_verified: false }))).toMatch(/not verified/);
    expect(error(await sso("avery@acme-sso.example", { ...avery, email: "avery@elsewhere.example" }))).toMatch(/verified domains/);
    expect(error(await sso("avery@acme-sso.example", { ...avery, email: undefined }))).toMatch(/no email/);
    expect((await call("POST", "auth/sso/start", { email: "someone@elsewhere.example" })).status).toBe(404);
  });
  it("refuses a forged, replayed or foreign answer", async () => {
    await ready(); await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    expect((await sso("avery@acme-sso.example", avery, { badSig: true })).status).toBe(401);
    expect((await sso("avery@acme-sso.example", avery, { aud: "someone-else" })).status).toBe(401);
    expect((await sso("avery@acme-sso.example", avery, { nonce: "other-nonce" })).status).toBe(401);
    expect((await sso("avery@acme-sso.example", avery, { iss: "https://idp.example.test/other" })).status).toBe(401);
    // another browser (no binding cookie, or another one) cannot use the state
    const s = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" }); next = { claims: avery };
    const q = atProvider(body<{ url: string }>(s).url);
    expect(error(await call("POST", "auth/sso/callback", { query: q }, undefined, "another-browser"))).toMatch(/from this browser/);
    // the state was used once: the right browser cannot use it again either
    expect(error(await call("POST", "auth/sso/callback", { query: q }, undefined, cookieOf(s, SSO_COOKIE)))).toMatch(/expired/);
    // the provider refused
    const s2 = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" });
    expect(error(await call("POST", "auth/sso/callback", { query: atProvider(body<{ url: string }>(s2).url, { error: "access_denied" }) }, undefined, cookieOf(s2, SSO_COOKIE)))).toMatch(/did not let you in/);
    // and the state expires after 10 minutes
    const s3 = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" }); const q3 = atProvider(body<{ url: string }>(s3).url); clock += 11 * 60_000;
    expect(error(await call("POST", "auth/sso/callback", { query: q3 }, undefined, cookieOf(s3, SSO_COOKIE)))).toMatch(/expired/);
  });
  it("trusts the provider's second factor only when the company chose it and the test and the token show one", async () => {
    const { jordan } = await ready(); await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    expect(body<{ step: string }>(await sso("avery@acme-sso.example", avery)).step).toBe("enroll"); // the default: Selvara's (Avery has no app yet): Selvara's
    await setting("sso.mfa", "idp");
    const direct = await sso("avery@acme-sso.example", avery);
    expect(direct.status).toBe(200); expect(cookieOf(direct)).not.toBe(""); expect(log("auth.signed_in").at(-1)!.target).toMatch(/identity provider's second factor/);
    expect(body<{ step?: string }>(await sso("avery@acme-sso.example", { ...avery, amr: ["pwd"] })).step).toBe("enroll"); // no second factor in this token
    expect(body<{ step?: string }>(await sso("jordan@acme-sso.example", { ...avery, sub: "00u-jordan", email: "jordan@acme-sso.example" })).step).toBeUndefined(); // an admin on Professional
    expect(jordan.cookie).not.toBe("");
  });
  it("turning it off ends every session that came through it, and stops new ones", async () => {
    const { jordan } = await ready(); await setting("sso.mfa", "idp");
    await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    const c = cookieOf(await sso("avery@acme-sso.example", avery));
    expect((await call("GET", "auth/session", {}, c)).status).toBe(200);
    expect(error(await call("POST", "ws/sso/connection/disable", { reason: "short" }, jordan.cookie))).toMatch(/at least 10/);
    expect((await call("POST", "ws/sso/connection/disable", { reason: "Identity provider compromised in a drill" }, jordan.cookie)).status).toBe(200);
    expect((await call("GET", "auth/session", {}, c)).status).not.toBe(200);
    expect((await call("GET", "auth/session", {}, jordan.cookie)).status).toBe(200); // a password session stays
    expect((await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" })).status).toBe(404);
    expect(log("sso.connection.disabled")).toHaveLength(1);
  });
});
