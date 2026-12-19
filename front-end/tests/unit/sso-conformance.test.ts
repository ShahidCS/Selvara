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
import { issuerBlock, type OidcFetch } from "@/server/sso/oidc";
import { SSO_COOKIE } from "@/server/sso/connection";
import { identityOfUser, SAML_ATTRIBUTES } from "@/server/sso/saml";
import { jwtRS256, newKeyPair } from "@/server/integrations/net";

/* SSO phase S6: conformance with the identity providers customers use (docs/guides/SSO_SETUP.md; CONTROLS AUTH-24, AUTH-26). The ID tokens and
   SAML attribute statements below have the shapes Microsoft Entra ID, Okta and Google document for their apps (claim names, issuers, MFA
   indications). The values are synthetic: tenant ids, hosts, people and keys. What only a real tenant shows (its consent screens, its claim
   configuration) is the checklist in SSO_SETUP.md section 7. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const CLIENT = "selvara-client"; const SECRET = "synthetic-client-secret-0001";
const ENTRA_TENANT = "0a1b2c3d-0000-4000-8000-00000000c0de";
const ISSUERS = { entra: `https://login.microsoftonline.com/${ENTRA_TENANT}/v2.0`, okta: "https://acme-sso.okta.example/oauth2/default", google: "https://accounts.google.com" } as const;
type Provider = keyof typeof ISSUERS;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
let dns = new Map<string, string[][]>(); const used = new Map<string, number>();

/* ---------- one fake provider per issuer: discovery, keys and the token endpoint ---------- */
const keys = newKeyPair();
let grants = new Map<string, { challenge: string; nonce: string; redirect: string }>(); let claims: Record<string, unknown> = {};
const idp: OidcFetch = async (raw, init) => {
  const u = new URL(raw); const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const issuer = Object.values(ISSUERS).find((i) => u.href.startsWith(i.replace(/\/?$/, "/")) || u.href === i); if (!issuer) return json({ error: "not found" }, 404);
  const path = u.href.slice(issuer.replace(/\/$/, "").length);
  if (path === "/.well-known/openid-configuration") return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`,
    response_types_supported: ["code"], subject_types_supported: ["pairwise", "public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"] });
  if (path === "/keys") return json({ keys: [keys.jwk] });
  if (path === "/token") {
    const b = new URLSearchParams(String(init.body)); const g = grants.get(b.get("code") ?? ""); grants.delete(b.get("code") ?? "");
    if (!g || createHash("sha256").update(b.get("code_verifier") ?? "").digest("base64url") !== g.challenge) return json({ error: "invalid_grant" }, 400);
    const now = Math.floor(Date.now() / 1000);
    return json({ access_token: "synthetic", token_type: "Bearer", id_token: jwtRS256({ iss: issuer, aud: CLIENT, iat: now, exp: now + 300, nonce: g.nonce, ...claims }, keys.privateKeyPem, keys.kid) });
  }
  return json({ error: "not found" }, 404);
};
function atProvider(url: string) {
  const u = new URL(url); const code = randomUUID();
  grants.set(code, { challenge: u.searchParams.get("code_challenge")!, nonce: u.searchParams.get("nonce")!, redirect: u.searchParams.get("redirect_uri")! });
  return `?code=${code}&state=${u.searchParams.get("state")}`;
}

beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); dns = new Map(); grants = new Map(); claims = {};
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store), ssoFetch: idp, txt: async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, sso?: string): Promise<Res> {
  const cookies: Record<string, string> = {}; if (cookie) cookies[COOKIE] = cookie; if (sso) cookies[SSO_COOKIE] = sso;
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res, name = COOKIE) => res.cookies?.map((c) => c.match(new RegExp(`^${name}=([^;]*)`))?.[1]).find(Boolean) || "";
const body = <T>(r: Res) => r.body as T;
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000; used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await totpAt(secret, clock) });
  expect(v.status).toBe(200); return { id, cookie: cookieOf(v) };
}
async function plan() {
  await (d.pstore as MemoryPlatStore).tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    const acc: Account = { tenantId: ACME, ref: "acme", company: "Acme Test Co", plan: "Professional", cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" },
      address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: clock };
    await t.insert("billing-account", ACME, ACME, acc);
  });
}
/** Professional, a verified domain, a connection to `provider` saved. Returns the owner's cookie. */
async function setUp(provider: Provider) {
  await plan(); const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
  const v = body<{ id: string; host: string; value: string }>(await call("POST", "team/domains", { domain: "acme-sso.example" }, jordan.cookie)); dns.set(v.host, [[v.value]]);
  expect((await call("POST", `team/domains/${v.id}/verify`, {}, jordan.cookie)).status).toBe(200);
  expect((await call("POST", "ws/sso/connection", { issuer: ISSUERS[provider], clientId: CLIENT, clientSecret: SECRET }, jordan.cookie)).status).toBe(200);
  return jordan.cookie;
}
async function test(cookie: string, c: Record<string, unknown>) {
  const s = await call("POST", "ws/sso/connection/test", {}, cookie); claims = c;
  return body<{ test: { ok: boolean; mfa: boolean; detail: string; email: string; name: string } }>(await call("POST", "auth/sso/callback", { query: atProvider(body<{ url: string }>(s).url) }, cookie, cookieOf(s, SSO_COOKIE))).test;
}

describe("Microsoft Entra ID (OpenID Connect, v2.0 endpoint)", () => {
  /** An Entra v2.0 ID token with the optional `email` claim configured (Token configuration › Add optional claim › email). */
  const entra = { ver: "2.0", tid: ENTRA_TENANT, oid: "7f3e9a10-0000-4000-8000-0000000000a1", sub: "pairwise-subject-avery-0001", preferred_username: "avery@acme-sso.example",
    email: "avery@acme-sso.example", name: "Avery Stone", aio: "synthetic" };
  it("accepts only the company's own tenant as the issuer", () => {
    expect(issuerBlock(ISSUERS.entra)).toBeNull();
    for (const shared of ["common", "organizations", "consumers", "{tenantid}"]) expect(issuerBlock(`https://login.microsoftonline.com/${shared}/v2.0`)).toMatch(/own Microsoft Entra tenant/);
  });
  it("signs in with the optional email claim; without it the test says what to configure", async () => {
    const cookie = await setUp("entra");
    expect(await test(cookie, entra)).toMatchObject({ ok: true, email: "avery@acme-sso.example", name: "Avery Stone", mfa: false }); // v2.0 ID tokens carry no amr
    const { email: _e, ...noEmail } = entra; void _e;
    expect((await test(cookie, noEmail)).detail).toMatch(/no email address/); // preferred_username (the UPN) is never used: Entra does not verify it
  });
});

describe("Okta (OpenID Connect, custom authorization server)", () => {
  const okta = { sub: "00u1synthetic0001", email: "avery@acme-sso.example", email_verified: true, name: "Avery Stone", preferred_username: "avery@acme-sso.example", amr: ["pwd", "mfa", "otp"], idp: "00o1synthetic", auth_time: Math.floor(clock / 1000) };
  it("signs in and reports the second factor from amr", async () => {
    const cookie = await setUp("okta");
    expect(await test(cookie, okta)).toMatchObject({ ok: true, mfa: true });
    expect(await test(cookie, { ...okta, amr: ["pwd"] })).toMatchObject({ ok: true, mfa: false });
    expect((await test(cookie, { ...okta, email_verified: false })).detail).toMatch(/not verified/);
  });
});

describe("Google (OpenID Connect; the issuer every Google account shares)", () => {
  const google = { sub: "109876543210000000001", email: "avery@acme-sso.example", email_verified: true, name: "Avery Stone", given_name: "Avery", family_name: "Stone", hd: "acme-sso.example", azp: CLIENT, at_hash: "synthetic" };
  it("needs the Google Workspace domain claim (hd) in a verified domain", async () => {
    const cookie = await setUp("google");
    expect(await test(cookie, google)).toMatchObject({ ok: true, mfa: false });
    const { hd: _h, ...personal } = google; void _h;
    expect((await test(cookie, personal)).detail).toMatch(/Google Workspace/); // a personal Google account made with a work address
    expect((await test(cookie, { ...google, hd: "other-company.example" })).detail).toMatch(/Google Workspace/);
  });
});

/* ---------- SAML attribute statements, through Supabase Auth's mapping (as its samlassertion.go Process and Email do) ---------- */
type Mapping = { keys: Record<string, { names: readonly string[]; array?: boolean }> };
const EMAIL_FALLBACK = ["urn:oid:0.9.2342.19200300.100.1.3", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress", "http://schemas.xmlsoap.org/claims/EmailAddress", "mail", "Mail", "email"];
function supabaseClaims(mapping: Mapping, attrs: Record<string, string[]>, nameId: { value: string; format: string }) {
  const out: Record<string, unknown> = {};
  for (const [key, m] of Object.entries(mapping.keys)) for (const name of m.names) {
    const vals = (attrs[name] ?? []).filter(Boolean); if (!vals.length) continue;
    out[key] = m.array ? vals : vals[0]; break;
  }
  if (typeof out.email !== "string") out.email = EMAIL_FALLBACK.map((n) => attrs[n]?.[0]).find(Boolean) ?? (nameId.format.endsWith(":emailAddress") ? nameId.value : "");
  const { email, name, given_name, family_name, ...custom } = out;
  return { identities: [{ provider: "sso:p-1", identity_data: { iss: "https://sts.windows.net/x/", sub: nameId.value, email, name, given_name, family_name, custom_claims: custom } }] };
}
const EMAIL_FMT = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress"; const PERSISTENT = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent";
describe("SAML attribute statements", () => {
  it("Entra ID: the default claims, with the MFA method claim", () => {
    const attrs = {
      "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress": ["avery@acme-sso.example"],
      "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname": ["Avery"], "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname": ["Stone"],
      "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name": ["avery@acme-sso.example"], "http://schemas.microsoft.com/identity/claims/displayname": ["Avery Stone"],
      "http://schemas.microsoft.com/claims/authnmethodsreferences": ["http://schemas.microsoft.com/ws/2008/06/identity/authenticationmethod/password", "http://schemas.microsoft.com/claims/multipleauthn"],
    };
    expect(identityOfUser(supabaseClaims(SAML_ATTRIBUTES, attrs, { value: "pairwise-0001", format: PERSISTENT }), "p-1")).toMatchObject({ email: "avery@acme-sso.example", name: "Avery Stone", givenName: "Avery", familyName: "Stone", mfa: true });
    const { "http://schemas.microsoft.com/claims/authnmethodsreferences": _a, ...pwOnly } = attrs; void _a;
    expect(identityOfUser(supabaseClaims(SAML_ATTRIBUTES, pwOnly, { value: "pairwise-0001", format: PERSISTENT }), "p-1").mfa).toBe(false);
  });
  it("Okta: the attribute statements of its SAML app guide", () => {
    const attrs = { email: ["avery@acme-sso.example"], firstName: ["Avery"], lastName: ["Stone"] };
    expect(identityOfUser(supabaseClaims(SAML_ATTRIBUTES, attrs, { value: "avery@acme-sso.example", format: EMAIL_FMT }), "p-1")).toMatchObject({ email: "avery@acme-sso.example", givenName: "Avery", familyName: "Stone", mfa: false });
  });
  it("Google Workspace: the email in the NameID only (no attributes by default)", () => {
    expect(identityOfUser(supabaseClaims(SAML_ATTRIBUTES, {}, { value: "Avery@acme-sso.example", format: EMAIL_FMT }), "p-1")).toMatchObject({ email: "avery@acme-sso.example", name: "", mfa: false });
  });
});
