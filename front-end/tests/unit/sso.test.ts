import { beforeEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { COOKIE, handle as raw, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { REFERENCE_PRICES, type Account } from "@/server/billing";
import type { MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { withSetting, type SettingValue } from "@/lib/governance";
import { issuerBlock, type OidcFetch } from "@/server/sso/oidc";
import { SSO_COOKIE } from "@/server/sso/connection";
import { jwtRS256, newKeyPair } from "@/server/integrations/net";
import { approvePurpose, enterCompanyPurpose } from "@/lib/privilegedRequests";
import { STEP_UP_REQUIRED } from "@/lib/exportPolicy";
import { testAuthenticator } from "./passkeyHelper";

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
  it("BP-028: refuses a suspended member, also through a link made before", async () => {
    await ready(); const av = await member("avery@acme-sso.example", "analyst", "Avery Stone");
    expect((await sso("avery@acme-sso.example", avery)).status).toBe(200);
    dir.memberships.find((m) => m.userId === av.id)!.status = "Suspended";
    const r = await sso("avery@acme-sso.example", avery); expect(r.status).toBe(403); expect(error(r)).toBe("Your access to Acme Test Co is suspended. Ask a company admin to resume it.");
    expect(dir.memberships.find((m) => m.userId === av.id)!.status).toBe("Suspended");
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

/* ---------------- SSO phase S3: requiring single sign-on, break-glass admins, the company switch rule, joining at first sign-in ---------------- */
const jordanSso = { ...avery, sub: "00u-jordan", email: "jordan@acme-sso.example", name: "Jordan Lee" };
/** A full single sign-on with Selvara's second step: the session cookie. */
async function ssoSession(email: string, claims: Record<string, unknown>) {
  const r = await sso(email, claims); expect(r.status).toBe(200);
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(r).ticket, code: await code(email) });
  expect(v.status).toBe(200); return cookieOf(v);
}
const pwStep = (email: string) => call("POST", "auth/sign-in", { email, password: PW });
const ask = (cookie: string, key: string, value: string, reason = "Single sign-on is our identity control now") => call("POST", `team/governance/${key}`, { value, reason }, cookie);

describe("requiring single sign-on (SSO phase S3)", () => {
  it("needs an admin's single sign-on and a break-glass admin, and a second admin, before it is required", async () => {
    const { jordan } = await ready(); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    expect(error(await ask(jordan.cookie, "sso.enforce", "domain"))).toMatch(/must sign in through single sign-on once/);
    await ssoSession("jordan@acme-sso.example", jordanSso);
    expect(log("sso.connection.admin_signed_in")).toHaveLength(1);
    expect(error(await ask(jordan.cookie, "sso.enforce", "domain"))).toMatch(/break-glass admin/);
    // break-glass: active admins only, at most two
    const morgan = await member("morgan@acme-sso.example", "analyst", "Morgan Hale");
    expect(error(await call("POST", "ws/sso/break-glass", { userIds: [morgan.id] }, jordan.cookie))).toMatch(/active company admin/);
    expect(error(await call("POST", "ws/sso/break-glass", { userIds: [jordan.id, casey.id, morgan.id] }, jordan.cookie))).toMatch(/at most 2/);
    expect((await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, casey.cookie)).status).toBe(403); // not the owner, not delegated
    // a tightening, but every change to this setting waits for a second admin
    expect(error(await ask(jordan.cookie, "sso.enforce", "domain", "short"))).toMatch(/at least 15/);
    const req = await ask(jordan.cookie, "sso.enforce", "domain"); expect(req.status).toBe(202);
    expect((await dir.governanceOf(ACME)).company.values["sso.enforce"]).toBeUndefined();
    const id = body<{ id: string }>(req).id;
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Agreed with the security team" }, casey.cookie)).status).toBe(200);
    expect((await dir.governanceOf(ACME)).company.values["sso.enforce"]?.v).toBe("domain");
    // while it is required, the break-glass list is never emptied
    expect(error(await call("POST", "ws/sso/break-glass", { userIds: [] }, jordan.cookie))).toMatch(/keep at least one/);
  });
  it("refuses password sign-in to the people it covers; a break-glass admin signs in and every admin is told", async () => {
    const { jordan } = await ready(); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    await member("avery@acme-sso.example", "analyst", "Avery Stone");
    const outsider = await auth.createUser("sam@auditfirm.example", PW, "Sam Auditor"); await auth.confirmUser(outsider);
    await store.insertProfile({ id: outsider, email: "sam@auditfirm.example", person: "Sam Auditor", status: "Active", requestedAt: clock }); dir.addMember(ACME, outsider, "auditor");
    await passwordSignIn("sam@auditfirm.example"); // enrol before the rule
    await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie); await setting("sso.enforce", "domain");
    const r = await pwStep("avery@acme-sso.example"); expect(r.status).toBe(409); expect(body<{ sso: boolean }>(r).sso).toBe(true);
    expect((await pwStep("casey@acme-sso.example")).status).toBe(409); // an admin who is not break-glass
    expect(await passwordSignIn("sam@auditfirm.example")).not.toBe(""); // outside the verified domains
    expect(await passwordSignIn("jordan@acme-sso.example")).not.toBe(""); // break-glass
    expect(log("sso.breakglass.used")).toHaveLength(1);
    expect(store.notices.filter((n) => n.userId === casey.id && /as a break-glass admin/.test(n.text)).map((n) => [n.link, n.tenantId])).toEqual([["/ws/auditlog", ACME]]); // it opens that company's log
    // "everyone" covers the auditor too
    await setting("sso.enforce", "all");
    expect((await pwStep("sam@auditfirm.example")).status).toBe(409);
    // turning the connection off suspends it: nobody is locked out
    await call("POST", "ws/sso/connection/disable", { reason: "Identity provider outage drill" }, jordan.cookie);
    expect(await passwordSignIn("avery@acme-sso.example")).not.toBe("");
  });
  it("suspending the last break-glass admin goes ahead, warns the admin who did it and tells the others to name one", async () => {
    const { jordan } = await ready(); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss"); const robin = await member("robin@acme-sso.example", "admin", "Robin Vale"); const sam = await member("sam@acme-sso.example", "admin", "Sam Hart");
    const suspend = async (id: string) => { const r = await call("POST", `ws/members/${id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie); expect(r.status).toBe(200); return body<{ warning?: string }>(r).warning; };
    const told = (id: string) => store.notices.filter((n) => n.userId === id && /No active break-glass admin is left/.test(n.text)).length;
    await call("POST", "ws/sso/break-glass", { userIds: [casey.id, robin.id] }, jordan.cookie); await setting("sso.enforce", "domain");
    expect(await suspend(casey.id)).toBeUndefined(); expect(told(sam.id)).toBe(0); // one is left
    expect(await suspend(robin.id)).toMatch(/Name another one in Team & Rules/);
    expect([told(sam.id), told(jordan.id), told(robin.id)]).toEqual([1, 0, 0]);
  });
  it("ends the open password sessions of the people it covers when it comes into force (gap G2), not break-glass or single sign-on ones", async () => {
    const { jordan } = await ready(); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    const avery_ = await member("avery@acme-sso.example", "analyst", "Avery Stone");
    const outsider = await auth.createUser("sam@auditfirm.example", PW, "Sam Auditor"); await auth.confirmUser(outsider);
    await store.insertProfile({ id: outsider, email: "sam@auditfirm.example", person: "Sam Auditor", status: "Active", requestedAt: clock }); dir.addMember(ACME, outsider, "auditor");
    const sam = await passwordSignIn("sam@auditfirm.example");
    const outbox: MailMessage[] = []; d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } };
    const jordanSsoCookie = await ssoSession("jordan@acme-sso.example", jordanSso); const averySso = await ssoSession("avery@acme-sso.example", avery);
    await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie);
    const live = async (cookie: string) => (await call("GET", "auth/session", {}, cookie)).status === 200;
    const id = body<{ id: string }>(await ask(jordan.cookie, "sso.enforce", "domain")).id;
    expect(await live(avery_.cookie)).toBe(true); // nothing ends while it is only asked for
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Agreed with the security team" }, casey.cookie)).status).toBe(200);
    expect(await live(avery_.cookie)).toBe(false); expect(await live(casey.cookie)).toBe(false); // covered, by password
    expect(await live(averySso)).toBe(true); expect(await live(jordanSsoCookie)).toBe(true); // through the connection
    expect(await live(jordan.cookie)).toBe(true); // break-glass
    expect(await live(sam)).toBe(true); // outside the verified domains
    expect(log("sso.sessions.ended").at(-1)!.target).toBe("2 session(s) not through single sign-on ended: single sign-on is now required");
    // the people whose session ended read why, once each; never the admin who decided it, and nobody whose session goes on
    const why = outbox.filter((m) => /from now on/.test(m.subject)); expect(why.map((m) => m.to)).toEqual(["avery@acme-sso.example"]); expect(why[0].subject).toBe("Sign in to Acme Test Co with single sign-on from now on"); expect(why[0].text).not.toMatch(/Casey|Jordan|password/); // a session may have begun with a sign-in link
    // turned off, a password works again; turned on again, that session ends
    await call("POST", "ws/sso/connection/disable", { reason: "Identity provider outage drill" }, jordan.cookie);
    const again = await passwordSignIn("avery@acme-sso.example");
    expect((await call("POST", "ws/sso/connection/activate", {}, jordan.cookie)).status).toBe(200);
    expect(await live(again)).toBe(false);
  });
  it("signs a person in several companies in to one that does not require it, and refuses switching into it without single sign-on", async () => {
    const { jordan } = await ready(); const av = await member("avery@acme-sso.example", "analyst", "Avery Stone");
    const OTHER = dir.addCompany("other-co", "Other Test Co"); dir.addMember(OTHER, av.id, "employee");
    await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie); await setting("sso.enforce", "domain");
    const c = await passwordSignIn("avery@acme-sso.example");
    expect((await store.sessionByHash(createHash("sha256").update(c).digest("hex")))!.tenantId).toBe(OTHER);
    const sw = await call("POST", "auth/company", { company: "acme-eu" }, c);
    expect(sw.status).toBe(409); expect(error(sw)).toMatch(/signs in with single sign-on/);
  });
});

/** The session behind a cookie, as stored. */
const sessionOf = async (cookie: string) => (await store.sessionByHash(createHash("sha256").update(cookie).digest("hex")))!;
/** The same request as `call`, without the test helper that confirms step-ups by itself. */
const plainCall = (method: string, path: string, b: Record<string, unknown>, cookie: string) => raw(d, { method, path: path.split("/").filter(Boolean), body: b, ip: "198.51.100.7", cookies: { [COOKIE]: cookie },
  headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } });

describe("entering another company from a session opened by single sign-on (SOD_MATRIX section 38; CONTROLS AUTH-24)", () => {
  const ENTER = enterCompanyPurpose("other-co"); const EMAIL = "avery@acme-sso.example";
  let OTHER = ""; let av = { id: "", cookie: "" }; let jordan = { id: "", cookie: "" };
  const enter = (cookie: string, stepUp?: string, company = "other-co") => plainCall("POST", "auth/company", { company, ...(stepUp ? { stepUp } : {}) }, cookie);
  const confirm = (cookie: string, b: Record<string, unknown>, purpose = ENTER) => plainCall("POST", "me/step-up", { purpose, ...b }, cookie);
  /** Avery is a Risk Analyst of Acme, whose provider's second factor is trusted, and a Company Admin of Other Test Co. */
  const setup = async () => {
    jordan = (await ready()).jordan; av = await member(EMAIL, "analyst", "Avery Stone");
    OTHER = dir.addCompany("other-co", "Other Test Co"); dir.addMember(OTHER, av.id, "admin"); await setting("sso.mfa", "idp"); clock += 60_000;
  };
  const viaProvider = async () => { const r = await sso(EMAIL, avery); expect(r.status).toBe(200); return cookieOf(r); };

  it("asks for the Selvara password and the person's own second step first; nothing changes until then", async () => {
    await setup(); const c = await viaProvider();
    const no = await enter(c); expect(no.status).toBe(403);
    expect(no.body).toMatchObject({ code: STEP_UP_REQUIRED, purpose: ENTER, error: expect.stringMatching(/Selvara password/) });
    expect(await sessionOf(c)).toMatchObject({ tenantId: ACME, authMethod: "sso" });
    // the ways to confirm say that the password is needed, whichever second step is used
    expect((await plainCall("POST", "me/step-up/options", { purpose: ENTER }, c)).body).toMatchObject({ totp: true, both: true });
    expect((await confirm(c, { method: "totp", code: await code(EMAIL) })).status).toBe(400);
    expect((await confirm(c, { method: "totp", password: "Not-the-password-1", code: await code(EMAIL) })).status).toBe(400);
    const ok = await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) }); expect(ok.status).toBe(200);
    const token = body<{ token: string }>(ok).token;
    const done = await enter(c, token); expect(done.status).toBe(200); expect(done.body).toMatchObject({ roleId: "admin", company: { ref: "other-co" } });
    // from now on it is a session of the person's own password: it no longer counts as Acme's single sign-on
    expect(await sessionOf(c)).toMatchObject({ tenantId: OTHER, authMethod: "password", ssoConnection: null });
    expect((await enter(c, token, "acme-eu")).status).toBe(200); // Acme does not require single sign-on
    // the other company's log has the attempts and how the person confirmed; Acme's log names no other company, also when the person returns
    expect(log("auth.company.switched").find((x) => x.tenantId === OTHER)!.target).toMatch(/single sign-on.*password.*second step/);
    expect(log("auth.step_up.refused").map((x) => x.tenantId)).toEqual([OTHER, OTHER]);
    expect(log("auth.step_up.confirmed").map((x) => x.tenantId)).toEqual([OTHER]);
    expect(log("auth.company.switched").filter((x) => x.tenantId === ACME).map((x) => x.target)).toEqual(["acme-eu: returned from another company"]);
    expect(store.auditLog.filter((x) => x.tenantId === ACME && x.at > 0 && /other-co|Other Test Co/.test(x.target))).toEqual([]);
    expect(store.auditLog.filter((x) => x.tenantId === OTHER && x.at > 0 && /acme-eu|Acme/.test(x.target))).toEqual([]);
    // from there on, entering another company names only that one
    expect((await enter(c)).status).toBe(200); expect(log("auth.company.switched").at(-1)).toMatchObject({ tenantId: OTHER, target: "other-co: entered from another company" });
    expect(store.notices.some((n) => n.userId === av.id && /entered Other Test Co/.test(n.text))).toBe(true);
  });
  it("a passkey alone is not enough: the password is asked with it", async () => {
    await setup(); const key = await testAuthenticator(RP, ORIGIN);
    const reg = key.register("x"); await store.insertPasskey({ id: reg.id, userId: av.id, publicKey: reg.publicKey, signCount: 0, createdAt: clock, label: "Test key" });
    clock += 60_000; const c = await viaProvider();
    const challenge = async () => body<{ challenge: string }>(await plainCall("POST", "me/step-up/options", { purpose: ENTER }, c)).challenge;
    expect((await confirm(c, { method: "passkey", assertion: await key.assert(await challenge()) })).status).toBe(400);
    expect((await confirm(c, { method: "passkey", password: "Not-the-password-1", assertion: await key.assert(await challenge()) })).status).toBe(400);
    const ok = await confirm(c, { method: "passkey", password: PW, assertion: await key.assert(await challenge()) }); expect(ok.status).toBe(200);
    expect((await enter(c, body<{ token: string }>(ok).token)).status).toBe(200);
  });
  it("a confirmation made for something else, or for a company the person is not in, does not open it", async () => {
    await setup(); const c = await viaProvider(); dir.addCompany("third-co", "Third Test Co");
    const other = body<{ token: string }>(await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) }, "export:access")).token;
    expect((await enter(c, other)).status).toBe(403); expect((await sessionOf(c)).tenantId).toBe(ACME);
    expect((await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) }, enterCompanyPurpose("third-co"))).status).toBe(400);
    expect((await enter(c, undefined, "third-co")).status).toBe(404);
  });
  it("wrong passwords count against the account; a locked account cannot confirm", async () => {
    await setup(); const c = await viaProvider(); let last = 0;
    for (let i = 0; i < 12 && last !== 423 && last !== 403; i++) last = (await confirm(c, { method: "totp", password: "Not-the-password-1", code: "123456" })).status;
    expect([403, 423]).toContain(last);
    expect([403, 423]).toContain((await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) })).status);
    expect((await sessionOf(c)).tenantId).toBe(ACME);
  });
  it("a person without a second step of their own signs in with their password instead", async () => {
    await setup(); const c = await viaProvider(); await auth.resetMfa(av.id);
    const o = await plainCall("POST", "me/step-up/options", { purpose: ENTER }, c);
    expect(o.status).toBe(409); expect(error(o)).toMatch(/Sign out, then sign in with your Selvara password/);
  });
  it("going back needs the first company's single sign-on when it requires it; the other company's own rule holds first", async () => {
    await setup(); await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie); await setting("sso.enforce", "domain");
    const c = await viaProvider();
    expect((await call("POST", "auth/company", { company: "other-co" }, c)).status).toBe(200); // the helper confirms
    const back = await call("POST", "auth/company", { company: "acme-eu" }, c); expect(back.status).toBe(409); expect(error(back)).toMatch(/signs in with single sign-on/);
  });
  it("a session already in another company than its connection's is ended", async () => {
    await setup(); const c = await viaProvider(); expect((await call("GET", "auth/session", {}, c)).status).toBe(200);
    await store.updateSession((await sessionOf(c)).idHash, { tenantId: OTHER });
    expect((await call("GET", "auth/session", {}, c)).status).toBe(401); expect((await sessionOf(c)).revokedAt).toBeTruthy();
  });
  it("a session with no recorded sign-in method confirms too; one opened with the password does not", async () => {
    await setup(); const c = await passwordSignIn(EMAIL); // the last company used: Acme
    await call("POST", "auth/company", { company: "acme-eu" }, c);
    await store.updateSession((await sessionOf(c)).idHash, { authMethod: null }); expect((await enter(c)).status).toBe(403);
    await store.updateSession((await sessionOf(c)).idHash, { authMethod: "password" }); expect((await enter(c)).status).toBe(200);
  });
  /** The three account changes that give a new way to prove who the person is, or take one away, each with its purpose. */
  const ACCOUNT = (keyId: string) => [["POST", "me/recovery-codes", "account:recovery-codes"], ["POST", "me/passkeys/options", "account:passkey-add"], ["DELETE", `me/passkeys/${keyId}`, "account:passkey-remove"]] as const;
  const givePasskey = async () => { const key = await testAuthenticator(RP, ORIGIN); const reg = key.register("x"); await store.insertPasskey({ id: reg.id, userId: av.id, publicKey: reg.publicKey, signCount: 0, createdAt: clock, label: "Test key" }); clock += 60_000; return key; };
  it("for a person in several companies recovery codes and passkeys need the password and a second step they already have, from such a session", async () => {
    await setup(); const old = await givePasskey(); const c = await viaProvider();
    expect(body<{ sso: unknown }>(await call("GET", "me/security", {}, c)).sso).toEqual({ fresh: false, ownPassword: true });
    expect((await plainCall("POST", "me/reauth", { password: PW }, c)).status).toBe(204); // the password on its own is not enough
    for (const [method, path, purpose] of ACCOUNT(old.id)) {
      const no = await plainCall(method, path, {}, c); expect(no.status).toBe(403); expect(no.body).toMatchObject({ code: STEP_UP_REQUIRED, purpose, error: expect.stringMatching(/Selvara password and an authenticator app or a passkey/) });
    }
    expect((await store.passkeysOf(av.id)).map((k) => k.id)).toEqual([old.id]);
    for (const [method, path, purpose] of ACCOUNT(old.id)) {
      expect((await plainCall("POST", "me/step-up/options", { purpose }, c)).body).toMatchObject({ totp: true, passkey: true, both: true });
      const ok = await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) }, purpose); expect(ok.status).toBe(200);
      const stepUp = body<{ token: string }>(ok).token;
      expect((await plainCall(method, path, { stepUp }, c)).status).toBeLessThan(300);
      expect((await plainCall(method, path, { stepUp }, c)).status).toBeGreaterThanOrEqual(403); // used once
    }
    expect(log("auth.step_up.confirmed").map((x) => x.tenantId)).toEqual([ACME, ACME, ACME]);
  });
  it("the same holds for a session with no recorded sign-in method; a password session and a person in one company keep the password check", async () => {
    await setup(); const c = await passwordSignIn(EMAIL);
    expect((await plainCall("POST", "me/recovery-codes", {}, c)).status).toBe(200);
    await store.updateSession((await sessionOf(c)).idHash, { authMethod: null });
    expect((await plainCall("POST", "me/recovery-codes", {}, c)).body).toMatchObject({ code: STEP_UP_REQUIRED });
    // a membership that can come back counts here too
    const other = dir.memberships.find((m) => m.userId === av.id && m.tenantId === OTHER)!; other.status = "Suspended"; const back = await viaProvider();
    expect(body<{ sso: unknown }>(await call("GET", "me/security", {}, back)).sso).toEqual({ fresh: false, ownPassword: true });
    const asked = await plainCall("POST", "me/recovery-codes", {}, back); expect(asked.body).toMatchObject({ code: STEP_UP_REQUIRED }); expect(error(asked)).not.toMatch(/compan|suspend/i);
    other.status = "Removed"; const one = await viaProvider();
    expect(body<{ sso: unknown }>(await call("GET", "me/security", {}, one)).sso).toEqual({ fresh: true });
    expect((await plainCall("POST", "me/recovery-codes", {}, one)).status).toBe(200);
  });
  it("a passkey or an app added during the session does not confirm entering another company until the person signs in again", async () => {
    await setup(); let c = await viaProvider();
    const stepUp = body<{ token: string }>(await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) }, "account:passkey-add")).token;
    const key = await testAuthenticator(RP, ORIGIN); const reg = body<{ challenge: string }>(await plainCall("POST", "me/passkeys/options", { stepUp }, c));
    expect((await plainCall("POST", "me/passkeys", key.register(reg.challenge), c)).status).toBe(204);
    expect((await plainCall("POST", "me/step-up/options", { purpose: ENTER }, c)).body).toMatchObject({ totp: true, passkey: false });
    expect((await confirm(c, { method: "passkey", password: PW, assertion: await key.assert("x") })).status).toBe(403);
    // a second app: only the one from before the sign-in counts
    const add = body<{ secret: string }>(await call("POST", "me/authenticators", { password: PW, code: await code(EMAIL) }, c)); clock += 60_000;
    expect((await call("POST", "me/authenticators/verify", { code: await totpAt(add.secret, clock) }, c)).status).toBe(200); clock += 60_000;
    const [first, second] = auth.secretsOf(EMAIL); expect(second).toBe(add.secret);
    const no = await confirm(c, { method: "totp", password: PW, code: await totpAt(second, clock) }); expect(no.status).toBe(400); expect(error(no)).toMatch(/before you signed in/);
    expect((await confirm(c, { method: "totp", password: PW, code: await totpAt(first, clock) })).status).toBe(200);
    // signed in again, everything the account has counts
    clock += 60_000; c = await viaProvider();
    expect((await plainCall("POST", "me/step-up/options", { purpose: ENTER }, c)).body).toMatchObject({ totp: true, passkey: true });
    expect((await confirm(c, { method: "totp", password: PW, code: await totpAt(second, clock) })).status).toBe(200);
  });
  it("an app set up with a recovery code during the session does not confirm it either; the answer says to sign in again", async () => {
    await setup(); const c = await viaProvider(); const stepUp = body<{ token: string }>(await confirm(c, { method: "totp", password: PW, code: await code(EMAIL) }, "account:recovery-codes")).token;
    const { codes } = body<{ codes: string[] }>(await plainCall("POST", "me/recovery-codes", { stepUp }, c));
    const s = body<{ secret: string }>(await call("POST", "me/authenticators", { password: PW, code: codes[0], recovery: true }, c)); clock += 60_000;
    expect((await call("POST", "me/authenticators/verify", { code: await totpAt(s.secret, clock) }, c)).status).toBe(200); clock += 60_000;
    for (const no of [await plainCall("POST", "me/step-up/options", { purpose: ENTER }, c), await confirm(c, { method: "totp", password: PW, code: await totpAt(s.secret, clock) })]) {
      expect(no.status).toBe(409); expect(error(no)).toMatch(/added after you signed in.*Sign out, sign in again/);
    }
    expect((await sessionOf(c)).tenantId).toBe(ACME);
  });
  it("a locked account is refused wherever the password is asked again, also from a network the company trusts", async () => {
    await setup(); const c = await viaProvider(); dir.nets.set(ACME, [{ net: "198.51.100.0/24" } as never]);
    let n = 0; while ((await plainCall("POST", "me/reauth", { password: "Not-the-password-1" }, c)).status === 400) n++;
    expect(n).toBeGreaterThan(2); expect(n).toBeLessThan(11);
    const id = (await auth.listTotp(av.id))[0].id; const good = { password: PW, code: await code(EMAIL) };
    for (const [path, b] of [["me/reauth", good], ["me/password", { current: PW, next: "Copper-harbour-Violet-52" }], ["me/authenticators", good], [`me/authenticators/${id}/remove`, good],
      ["me/step-up", { purpose: ENTER, method: "totp", ...good }], ["me/step-up", { purpose: "export:access", method: "totp", ...good }]] as const) {
      const no = await plainCall("POST", path, b, c);
      expect([path, no.status, error(no)]).toEqual([path, 423, "Too many attempts. Wait a few minutes, then try again."]);
    }
    clock += 31 * 60_000; const later = await viaProvider(); expect((await plainCall("POST", "me/reauth", { password: PW }, later)).status).toBe(204);
  });
  it("signing in through the provider again does not forget the wrong passwords counted; signing in with the password does", async () => {
    await setup(); const wrong = async (c: string) => (await plainCall("POST", "me/reauth", { password: "Not-the-password-1" }, c)).status; const count = async () => (await store.kvGet<{ n: number }>("lock", EMAIL))?.n ?? 0;
    for (let i = 0; i < 2; i++) expect(await wrong(await viaProvider())).toBe(400);
    expect(await count()).toBe(2); await passwordSignIn(EMAIL); expect(await count()).toBe(0);
  });
  it("the help for someone who never set a Selvara password names a way that works for them", async () => {
    await setup(); let c = await viaProvider(); const opts = async (purpose: string) => plainCall("POST", "me/step-up/options", { purpose }, c);
    expect((await opts("export:access")).body).toMatchObject({ sso: true, ownPassword: true });
    await givePasskey(); await auth.resetMfa(av.id); c = await viaProvider(); // a passkey and no app: the password is asked with it, and the form is told there is no app
    expect((await opts("account:passkey-add")).body).toMatchObject({ totp: false, passkey: true, sso: true, both: true });
    for (const k of await store.passkeysOf(av.id)) await store.deletePasskey(k.id); c = await viaProvider();
    for (const purpose of [ENTER, "export:access", "approve:r-1"]) { const no = await opts(purpose); expect(no.status).toBe(409); expect(error(no)).toMatch(/Never set a Selvara password\?.*Within 5 minutes.*Forgot password/); expect(error(no)).not.toMatch(/other-co|Other Test Co/); }
    expect((await call("POST", "me/authenticators", { password: "", code: "" }, c)).status).toBe(200); // the first of those steps
  });
});

/** A platform super admin, signed in with a passkey; `elevate` starts a live elevation with a passkey step-up. */
async function superAdmin(email: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.staff.set(id, "super");
  const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const elevate = async () => {
    const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
    expect((await call("POST", "admin/elevation", { reason: "Company has one admin and asked for help", ticket: "OPS-302", minutes: 30, assertion: await key.assert(ch.challenge) }, cookie)).status).toBe(200);
  };
  return { id, cookie, elevate };
}

describe("a company with one admin: Selvara platform staff decide single sign-on required (migration 0043, SSO plan D8)", () => {
  it("files the sole admin's change for the platform; an elevated super admin applies it, checked as a company admin's approval is", async () => {
    const { jordan } = await ready(); await ssoSession("jordan@acme-sso.example", jordanSso);
    expect((await call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie)).status).toBe(200);
    // any other setting still needs a second company admin
    expect(error(await ask(jordan.cookie, "sso.jit", "on", "New starters join through Okta"))).toMatch(/never decided by Selvara staff, except single sign-on required/);
    const req = await ask(jordan.cookie, "sso.enforce", "domain"); expect(req.status).toBe(202);
    const id = body<{ id: string; assisted: boolean }>(req).id; expect(body<{ assisted: boolean }>(req).assisted).toBe(true);
    expect(log("approval.team-setting.requested").at(-1)!.target).toMatch(/; platform-assisted \(/);
    // the company cannot decide it; the governance screen says who does
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Approving my own request" }, jordan.cookie)).status).toBe(403);
    const gov = body<{ settings: { key: string; pending: { assisted: boolean } | null }[] }>(await call("GET", "team/governance", {}, jordan.cookie));
    expect(gov.settings.find((x) => x.key === "sso.enforce")!.pending!.assisted).toBe(true);
    // platform staff see the request only
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    const list = body<{ id: string; kind: string; detail: Record<string, string> }[]>(await call("GET", "admin/assisted-requests", {}, dana.cookie));
    expect(list.find((x) => x.id === id)).toMatchObject({ kind: "team-setting", detail: { key: "sso.enforce", from: "off", to: "domain" } });
    expect((await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie)).status).toBe(403); // no elevation
    await dana.elevate();
    expect(body(await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie))).toEqual({ status: "Approved" });
    expect((await dir.governanceOf(ACME)).company.values["sso.enforce"]).toMatchObject({ v: "domain", byId: jordan.id });
    expect(log("governance.setting.changed").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actor: "Platform",
      target: "Single sign-on required: Off → People in the verified domains; reason: Single sign-on is our identity control now; requested by the company, approved by Selvara platform staff (platform-assisted)" }));
    // requiring it more widely is checked again when the platform approves: here the connection was turned off meanwhile
    const wider = body<{ id: string }>(await ask(jordan.cookie, "sso.enforce", "all")).id;
    expect((await call("POST", "ws/sso/connection/disable", { reason: "Identity provider outage drill" }, jordan.cookie)).status).toBe(200);
    expect(error(await call("POST", `admin/assisted-requests/${wider}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie))).toMatch(/Turn single sign-on on first/);
    expect((await call("POST", `admin/assisted-requests/${wider}/reject`, { reason: "The connection is off; ask again later" }, dana.cookie)).status).toBe(200);
    // switching it off needs no connection; once a second admin joins, the company decides it itself
    const off = body<{ id: string; assisted: boolean }>(await ask(jordan.cookie, "sso.enforce", "off")); expect(off.assisted).toBe(true);
    await member("casey@acme-sso.example", "admin", "Casey Moss");
    expect(error(await call("POST", `admin/assisted-requests/${off.id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie))).toMatch(/second admin who can decide this/);
    expect((await dir.governanceOf(ACME)).company.values["sso.enforce"]!.v).toBe("domain");
  });
});

describe("joining at the first single sign-on (sso.jit, SSO phase S3)", () => {
  it("adds a verified-domain address with no membership as Member, never someone an admin removed", async () => {
    const { jordan } = await ready();
    const dana = { sub: "00u-dana", email: "dana@acme-sso.example", email_verified: true, name: "Dana Reyes", amr: ["pwd"] };
    expect(error(await sso("dana@acme-sso.example", dana))).toMatch(/no Selvara account/); // off by default
    expect((await ask(jordan.cookie, "sso.jit", "on", "New starters join through Okta")).status).toBe(409); // a loosening, and no second admin yet
    await setting("sso.jit", "on");
    const r = await sso("dana@acme-sso.example", dana);
    expect(r.status).toBe(200); expect(body<{ step: string }>(r).step).toBe("enroll");
    const p = await store.profileByEmail("dana@acme-sso.example");
    expect((await dir.members(ACME, "")).find((m) => m.userId === p!.id)).toMatchObject({ role: "employee", status: "Active" });
    expect(log("sso.identity.linked").at(-1)!.target).toMatch(/joined as Member/);
    expect(log("member.provisioned").at(-1)!.target).toMatch(/first single sign-on/);
    // removed by an admin: not again through single sign-on
    const ev = await member("evan@acme-sso.example", "analyst", "Evan Park", false);
    await dir.removeMember(ACME, "", ev.id, "Left the company", clock, { at: clock, actor: "test", action: "member.removed", target: "Evan", cat: "Access", space: "ws", ip: "test", tenantId: ACME });
    expect(error(await sso("evan@acme-sso.example", { ...dana, sub: "00u-evan", email: "evan@acme-sso.example" }))).toMatch(/removed or suspended/);
  });

  it("with every seat taken: refused, recorded with the address masked, and the company's admins and Billing admins are told at most once a day", async () => {
    const { jordan } = await ready(); await setting("sso.jit", "on"); const bea = await member("bea@acme-sso.example", "billing", "Bea Holt", false); const avery_ = await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    const PLANS = REFERENCE_PRICES.plans; const was = PLANS.Professional.seats; PLANS.Professional.seats = 3;
    try {
      const claims = (who: string) => ({ sub: `00u-${who}`, email: `${who}@acme-sso.example`, email_verified: true, name: "New Colleague", amr: ["pwd"] });
      const told = (id: string) => store.notices.filter((n) => n.userId === id && /could not join/.test(n.text));
      for (const who of ["dana", "dana", "noah"]) { const r = await sso(`${who}@acme-sso.example`, claims(who)); expect(r.status).toBe(403); expect(error(r)).toMatch(/no free seat for you/); }
      expect(log("member.join.refused").map((x) => x.target)).toEqual([expect.stringMatching(/^d•+@acme-sso\.example: no free seat/), expect.stringMatching(/^n•+@/)]); expect(log("member.join.refused")[0]).toMatchObject({ tenantId: ACME, actor: "Single sign-on", space: "ws" });
      for (const id of [jordan.id, bea.id]) { expect(told(id)).toHaveLength(1); expect(told(id)[0]).toMatchObject({ link: "/ws/billingws", tenantId: ACME }); expect(told(id)[0].text).not.toMatch(/@|dana|noah/i); }
      expect(told(avery_.id)).toEqual([]);
      clock += 86_400_000 + 1000; await sso("dana@acme-sso.example", claims("dana")); expect(told(jordan.id)).toHaveLength(2);
    } finally { PLANS.Professional.seats = was; }
  });

  it("BP-028: someone suspended when they left does not come back through single sign-on, also after asking to join", async () => {
    const { jordan } = await ready(); await setting("sso.jit", "on"); const evan = await member("evan@acme-sso.example", "analyst", "Evan Park");
    await call("POST", `ws/members/${evan.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie);
    await dir.removeMember(ACME, "", evan.id, "Offboarded", clock, { at: clock, actor: "test", action: "member.removed", target: "Evan", cat: "Access", space: "ws", ip: "test", tenantId: ACME });
    const claims = { sub: "00u-evan", email: "evan@acme-sso.example", email_verified: true, name: "Evan Park", amr: ["pwd"] };
    expect(error(await sso(claims.email, claims))).toMatch(/removed or suspended/);
    await dir.requestToJoin(ACME, evan.id, clock, { at: clock, actor: "test", action: "team.join.requested", target: "Evan", cat: "Access", space: "ws", ip: "test", tenantId: ACME });
    expect(error(await sso(claims.email, claims))).toMatch(/removed or suspended/);
    // a rejected request to join is deleted by the retention purge, the membership with it: the record that they left while suspended stays
    dir.memberships.splice(dir.memberships.findIndex((m) => m.userId === evan.id), 1);
    await d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" }, clock, (t) => t.insert("left-suspended", evan.id, { id: evan.id, at: clock, stands: true }));
    expect(error(await sso(claims.email, claims))).toMatch(/removed or suspended/); expect(dir.memberships.some((m) => m.userId === evan.id)).toBe(false);
  });

  /** Someone who joined at their first single sign-on, with the provider's second factor trusted, made an admin since. */
  async function danaAdmin() {
    const { jordan } = await ready(); await setting("sso.jit", "on"); await setting("sso.mfa", "idp");
    const dana = { sub: "00u-dana", email: "dana@acme-sso.example", email_verified: true, name: "Dana Reyes", amr: ["pwd", "mfa"] };
    const first = await sso(dana.email, dana); expect(first.status).toBe(200); expect(cookieOf(first)).toBeTruthy();
    const id = (await store.profileByEmail(dana.email))!.id; dir.memberships.find((m) => m.userId === id)!.role = "admin";
    const signIn = async () => cookieOf(await sso(dana.email, dana));
    const a = await d.ws.tx({ id: jordan.id, name: "Jordan Lee", role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.request({ kind: "scim.mapping", title: "Map a group", subject: "g", payload: { groupId: "g", role: "" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 86400_000 }));
    await d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "" }, clock, (t) => t.insert("scim-group", "g", { id: "g", displayName: "Staff", externalId: null, members: [], createdAt: clock, updatedAt: clock, tokenId: "" }));
    const approve = (cookie: string, stepUp?: string) => raw(d, { method: "POST", path: ["ws", "four-eyes", a.id, "approve"], body: { reason: "Checked against the request", stepUp }, ip: "198.51.100.7", cookies: { [COOKIE]: cookie }, headers: { origin: ORIGIN, "content-type": "application/json" } });
    return { email: dana.email, signIn, approve, purpose: approvePurpose(a.id) };
  }
  const addApp = async (cookie: string, email: string) => { const s = await call("POST", "me/authenticators", { password: "", code: "" }, cookie); return s.status === 200 ? call("POST", "me/authenticators/verify", { code: await totpAt(body<{ secret: string }>(s).secret, clock) }, cookie).then((r) => { used.set(email, Math.floor(clock / 30_000)); return r; }) : s; };
  it("BP-029: such an admin adds a first app and a passkey without a password, just after signing in, and approves a privileged request", async () => {
    const x = await danaAdmin(); let me = await x.signIn();
    expect((await x.approve(me)).status).toBe(403);
    const none = await call("POST", "me/step-up/options", { purpose: x.purpose }, me);
    expect(none.status).toBe(409); expect(error(none)).toMatch(/^This change needs an authenticator app or a passkey.*sign in again with single sign-on/);
    // not from a session that has been open for a while, nor once the connection is off; no wrong password is counted
    clock += 6 * 60_000; expect(body<{ sso: { fresh: boolean } }>(await call("GET", "me/security", {}, me)).sso.fresh).toBe(false);
    const late = await addApp(me, x.email); expect(late.status).toBe(409); expect(error(late)).toMatch(/^Sign out, sign in again with single sign-on/);
    me = await x.signIn(); expect(body<{ sso: { fresh: boolean } }>(await call("GET", "me/security", {}, me)).sso.fresh).toBe(true);
    expect((await addApp(me, x.email)).status).toBe(200); expect(log("auth.totp.added").at(-1)!.target).toMatch(/confirmed by a fresh single sign-on/);
    // a second app needs a password and a code, however fresh the sign-in
    expect((await call("POST", "me/authenticators", { password: "", code: "" }, me)).status).toBe(400);
    const key = await testAuthenticator(RP, ORIGIN);
    const reg = body<{ challenge: string }>(await call("POST", "me/passkeys/options", {}, me)); expect((await call("POST", "me/passkeys", key.register(reg.challenge), me)).status).toBe(204);
    const o = body<{ challenge: string; sso: boolean }>(await call("POST", "me/step-up/options", { purpose: x.purpose }, me)); expect(o.sso).toBe(true);
    const token = body<{ token: string }>(await call("POST", "me/step-up", { purpose: x.purpose, method: "passkey", assertion: await key.assert(o.challenge) }, me)).token;
    expect((await x.approve(me, token)).status).toBeLessThan(300);
  });
  it("BP-029: or, with the app added, sets a password with Forgot password and confirms with the code", async () => {
    const x = await danaAdmin(); let me = await x.signIn(); expect((await addApp(me, x.email)).status).toBe(200);
    await call("POST", "auth/password/reset-request", { email: x.email });
    expect((await call("POST", "auth/password/reset", { token: auth.outbox.at(-1)!.token, code: await code(x.email), password: PW })).status).toBe(204);
    me = await x.signIn();
    const token = body<{ token: string }>(await call("POST", "me/step-up", { purpose: x.purpose, method: "totp", password: PW, code: await code(x.email) }, me)).token;
    expect((await x.approve(me, token)).status).toBeLessThan(300);
  });
  it("BP-029: a password session, or a single sign-on without the provider's second factor, never adds an app without a password", async () => {
    const { jordan } = await ready(); await auth.resetMfa(jordan.id);
    expect(error(await call("POST", "me/authenticators", { password: "", code: "" }, jordan.cookie))).toBe("That password is not correct.");
    const x = await danaAdmin2(jordan.id); expect(x.status).toBe(409);
  });
  /** A single sign-on session with no app whose sign-in did not carry the provider's second factor. */
  async function danaAdmin2(id: string) {
    const sid = "sso-session-without-second-factor-0001"; const conn = (await d.ws.tx({ id: "", name: "x", role: "system", tenantId: ACME, ip: "" }, clock, (t) => t.get<{ id: string }>("sso-connection", "main")))!.data.id;
    await store.insertSession({ idHash: createHash("sha256").update(sid).digest("hex"), userId: id, device: "Chrome", ip: "198.51.100.7", createdAt: clock, lastSeen: clock, expiresAt: clock + 3600_000, tenantId: ACME, authMethod: "sso", ssoConnection: conn });
    return call("POST", "me/authenticators", { password: "", code: "" }, sid);
  }
});
