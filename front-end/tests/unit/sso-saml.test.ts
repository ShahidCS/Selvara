import { beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemorySaml, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { runTick } from "@/server/scheduler";
import { CLOSURE_REC, CLOSE_SYSTEM, deleteDueClosures, type ClosureRecord } from "@/server/closure";
import type { Account } from "@/server/billing";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { withSetting, type SettingValue } from "@/lib/governance";
import { SSO_COOKIE } from "@/server/sso/connection";
import { certificatesOf, identityOfUser, metadataBlock, metadataUrlBlock, samlMfa, spOf } from "@/server/sso/saml";

/* SSO phase S2: SAML 2.0 through Supabase Auth (docs/architecture/SSO_SCIM_PLAN.md sections 3, 4.2 and 4.3; server/sso/saml.ts; CONTROLS
   AUTH-26). MemorySaml stands in for Supabase Auth and the identity provider: one provider per entity id, a code used once with the PKCE
   verifier, the identity of the provider the code came through. What Supabase itself checks in an assertion (signature, audience, time) is
   verified in the S0 spike, not here. Synthetic people, domains, hosts and a synthetic self-signed certificate (no private key kept). */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
/** A synthetic self-signed certificate (CN=idp.acme-sso.example), valid until 2027-02-04: 20 days after the tests' clock. */
const CERT = "MIIDHzCCAgegAwIBAgIUSjUNruGsR+Ds15aEH/EEsAN6Fg8wDQYJKoZIhvcNAQELBQAwHzEdMBsGA1UEAwwUaWRwLmFjbWUtc3NvLmV4YW1wbGUwHhcNMjYxMjE5MTU0NzU0WhcNMjcwMjA0MTU0NzU0WjAfMR0wGwYDVQQDDBRpZHAuYWNtZS1zc28uZXhhbXBsZTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBALVzqGZvXBLD3iZG4oZtHERp51NLmhmPrFooBbO1eabiSu17IZJfHxlzhrKXxPDb364yRoB6HyTba99usB3X/0/rEICa36uVT+LuGlbuJhOZ8RbyPM7jpUlmp/d63shveaHeLHKFfjT7ORjxL7nb1FR3lVxU6zeVcsmoy+NZO6Urtx/EEEHfXjsFt+oBNwoW/ZtlSiGiXD3MKLv4IVuiHq9QViDaKVt96qpBNFZVo3a+PqBaXLB5D1ZKQnvSkO6LWAiQ8Alloo5ksh4fyQZfCzB7ahH+oosPMOq01TxebVUIyY7J3bJzYA9fnjRSU3Ujj3NVNjHR+wGu9lWTiMIPj8cCAwEAAaNTMFEwHQYDVR0OBBYEFMjWh+12RFSGAEM6dw/e23UZGZ+lMB8GA1UdIwQYMBaAFMjWh+12RFSGAEM6dw/e23UZGZ+lMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAHWaELam0VZ7kNIKu4ehpKlrLASvnvmux7iPPdJSc6UJbrj2Kb4s3i4cyjqtUqFNE7JW9B2hcjdK1JapCIf519AWc7d5YO3GD57Zc1vqHLODhUlaGAYS1P3rKAaC2nWvZJupGyaf87L+LdHdSjnq+9HLWvqX4rsOuHTn1E1LEfNOKkTOXLxwXYmNFMOBESlkv7UH+7B27b0xCJRHUuh31ZkgLpI9sLq+VjE8KAsrNwrA1IQo7rBN1jNFtdFyQGzsK9RoW5tp4o/hY62y7vDqgjKODuqrbE1v5rN4i0shcU1f2Iwy9tbjqdDbGGJbg3DoRCiYWRD71Nnyx43qNul5x/U=";
const ENTITY = "https://idp.acme-sso.example/saml/metadata";
const xmlOf = (entityId = ENTITY, cert = CERT) => `<?xml version="1.0"?><md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${cert}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor><md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.acme-sso.example/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
const START = 1_800_000_000_000;
let clock = START; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let saml: MemorySaml; let ACME = "";
let dns = new Map<string, string[][]>(); const used = new Map<string, number>();

beforeEach(() => {
  clock = START; used.clear(); dns = new Map();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); saml = new MemorySaml();
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store), saml, txt: async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; } };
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
  if (!signIn) return { id, cookie: "" };
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200); return { id, cookie: cookieOf(v) };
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
type View = { id: string; protocol: string; status: string; issuer: string; saml: { acsUrl: string; spEntityId: string; metadataUrl: string | null; certNotAfter: number | null; certSubject: string } | null; test: { ok: boolean; mfa: boolean; detail: string } | null } | null;
const data = async (cookie: string) => body<{ samlAvailable: boolean; connection: View }>(await call("GET", "ws/data/sso", {}, cookie));
const save = (cookie: string, extra: Record<string, unknown> = { metadataXml: xmlOf() }) => call("POST", "ws/sso/connection", { protocol: "saml", ...extra }, cookie);
type Attrs = Parameters<MemorySaml["answer"]>[1];
const avery: Attrs = { sub: "saml-avery-0001", email: "avery@acme-sso.example", name: "Avery Stone", amr: ["http://schemas.microsoft.com/claims/multipleauthn"] };
const jordanA: Attrs = { sub: "saml-jordan-0001", email: "jordan@acme-sso.example", name: "Jordan Lee" };
async function test(cookie: string, attrs: Attrs) {
  const s = await call("POST", "ws/sso/connection/test", {}, cookie); expect(s.status).toBe(200);
  return call("POST", "auth/sso/callback", { query: saml.answer(body<{ url: string }>(s).url, attrs) }, cookie, cookieOf(s, SSO_COOKIE));
}
async function ready() {
  await plan("Professional");
  const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
  await verifyDomain(jordan.cookie, "acme-sso.example");
  expect((await save(jordan.cookie)).status).toBe(200);
  expect(body<{ test: { ok: boolean } }>(await test(jordan.cookie, jordanA)).test.ok).toBe(true);
  expect((await call("POST", "ws/sso/connection/activate", {}, jordan.cookie)).status).toBe(200);
  return { jordan };
}
async function sso(email: string, attrs: Attrs, opts: Parameters<MemorySaml["answer"]>[2] = {}) {
  const s = await call("POST", "auth/sso/start", { email }); if (s.status !== 200) return s;
  return call("POST", "auth/sso/callback", { query: saml.answer(body<{ url: string }>(s).url, attrs, opts) }, undefined, cookieOf(s, SSO_COOKIE));
}

describe("SAML metadata and identities", () => {
  it("screens the metadata: an identity provider's, no DTD, not too large", () => {
    expect(metadataBlock(xmlOf())).toBeNull();
    expect(metadataBlock("")).toMatch(/metadata/);
    expect(metadataBlock(`<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${xmlOf()}`)).toMatch(/DOCTYPE/);
    expect(metadataBlock(xmlOf().replace(/IDPSSODescriptor/g, "SPSSODescriptor"))).toMatch(/not an identity provider/);
    expect(metadataBlock(xmlOf() + " ".repeat(300 * 1024))).toMatch(/256 KB/);
    expect(metadataUrlBlock("https://idp.acme-sso.example/app/metadata?appid=1")).toBeNull();
    for (const bad of ["http://idp.acme-sso.example/m", "https://10.0.0.1/m", "https://localhost/m", "https://idp.acme-sso.example:8443/m", "https://idp.acme-sso.example/m#x", "nope"]) expect(metadataUrlBlock(bad)).not.toBeNull();
  });
  it("reads the signing certificate's expiry", () => {
    const c = certificatesOf(xmlOf());
    expect(c).toHaveLength(1); expect(c[0].subject).toBe("idp.acme-sso.example");
    expect(Math.floor((c[0].notAfter - START) / 86_400_000)).toBe(20);
    expect(certificatesOf(xmlOf(ENTITY, "A".repeat(200)))).toEqual([]);
  });
  it("takes the identity only from the provider the code came through, and its MFA indication", () => {
    const user = { identities: [{ provider: "sso:p-1", identity_data: { iss: ENTITY, sub: "s-1", email: "Avery@Acme-SSO.example", name: "Avery Stone", custom_claims: { amr: ["pwd", "mfa"] } } }] };
    expect(identityOfUser(user, "p-1")).toMatchObject({ issuer: ENTITY, subject: "s-1", email: "avery@acme-sso.example", mfa: true });
    expect(() => identityOfUser(user, "p-2")).toThrow(/another connection/);
    expect(() => identityOfUser({ identities: [...user.identities, { provider: "email", identity_data: {} }] }, "p-1")).toThrow(/another connection/);
    expect(samlMfa(["pwd"])).toBe(false); expect(samlMfa("http://schemas.microsoft.com/claims/multipleauthn")).toBe(true); expect(samlMfa(undefined)).toBe(false);
    expect(spOf("https://auth.example.test/", "p-1")).toEqual({ acsUrl: "https://auth.example.test/auth/v1/sso/p-1/saml/acs", spEntityId: "https://auth.example.test/auth/v1/sso/p-1/saml/metadata" });
  });
});

describe("the SAML connection (Team › Single sign-on)", () => {
  it("registers the identity provider and shows the addresses to enter there", async () => {
    await plan("Professional");
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
    const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    expect((await save(casey.cookie)).status).toBe(403); // not the owner, not delegated
    expect(error(await save(jordan.cookie, { metadataXml: `<!DOCTYPE x>${xmlOf()}` }))).toMatch(/DOCTYPE/);
    expect(error(await save(jordan.cookie, { metadataXml: xmlOf(), metadataUrl: "https://idp.acme-sso.example/m" }))).toMatch(/not both/);
    expect(error(await save(jordan.cookie, { metadataUrl: "https://idp.acme-sso.example/missing" }))).toMatch(/refused the metadata/);
    expect(saml.providers.size).toBe(0);
    expect((await save(jordan.cookie)).status).toBe(200);
    const v = (await data(jordan.cookie)).connection!;
    const [providerId] = [...saml.providers.keys()];
    expect(v).toMatchObject({ protocol: "saml", status: "Draft", issuer: ENTITY, saml: { acsUrl: `https://auth.example.test/auth/v1/sso/${providerId}/saml/acs`, certSubject: "idp.acme-sso.example" } });
    expect(log("sso.connection.created").at(-1)!.target).toMatch(/SAML, identity provider idp\.acme-sso\.example, metadata pasted; signing certificate valid until 2027-02-04/);
    // new metadata of the same provider: updated in place, same connection
    expect((await save(jordan.cookie)).status).toBe(200);
    expect(saml.calls).toEqual(["register", "register", "update"]); /* the refused URL, the first save, this one */ expect((await data(jordan.cookie)).connection!.id).toBe(v.id);
    // another identity provider: registered anew, the old one removed, a new connection (old links do not apply)
    saml.metadataAt.set("https://idp2.acme-sso.example/metadata", xmlOf("https://idp2.acme-sso.example/entity"));
    expect((await save(jordan.cookie, { metadataUrl: "https://idp2.acme-sso.example/metadata" })).status).toBe(200);
    const v2 = (await data(jordan.cookie)).connection!;
    expect(v2.id).not.toBe(v.id); expect(v2.saml!.metadataUrl).toBe("https://idp2.acme-sso.example/metadata"); expect(saml.providers.has(providerId)).toBe(false); expect(saml.providers.size).toBe(1);
    // switching to OpenID Connect is a new connection too; the SAML provider goes once it is saved (here the discovery fails: nothing changes)
    expect((await call("POST", "ws/sso/connection", { protocol: "oidc", issuer: "https://idp.example.test/x", clientId: "c", clientSecret: "s" }, jordan.cookie)).status).toBe(400);
    expect(saml.providers.size).toBe(1);
  });
  it("one identity provider belongs to one company", async () => {
    await plan("Professional");
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
    await saml.register({ metadataXml: xmlOf() }); // another company registered this entity id
    expect(error(await save(jordan.cookie))).toMatch(/already exists/);
  });
  it("is refused where the deployment has no SAML", async () => {
    await plan("Professional"); d.saml = undefined;
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee");
    expect((await data(jordan.cookie)).samlAvailable).toBe(false);
    expect(error(await save(jordan.cookie))).toMatch(/not available/);
  });
});

describe("signing in through SAML", () => {
  it("tests, turns on, links an active member by email and asks Selvara's second step; Supabase's account goes", async () => {
    const { jordan } = await ready();
    expect((await data(jordan.cookie)).connection!.test).toMatchObject({ ok: true, mfa: false });
    expect(log("sso.connection.activated").at(-1)!.target).toMatch(/SAML, idp\.acme-sso\.example/);
    const av = await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    const r = await sso("avery@acme-sso.example", avery);
    expect(r.status).toBe(200); expect(body<{ step: string }>(r).step).toBe("enroll");
    expect(log("sso.identity.linked")).toHaveLength(1);
    expect(saml.deleted).toHaveLength(2); // the test's and this sign-in's Supabase accounts: never a Selvara person's
    expect(saml.deleted).not.toContain(av.id);
    // the same subject signs in as the same person, by the link
    expect(body<{ step: string }>(await sso("avery@acme-sso.example", { ...avery, email: "a.stone@acme-sso.example" })).step).toBe("enroll");
    expect(log("sso.identity.linked")).toHaveLength(1);
  });
  it("trusts the identity provider's MFA only when chosen, tested and sent", async () => {
    const { jordan } = await ready();
    await member("avery@acme-sso.example", "analyst", "Avery Stone", false); await setting("sso.mfa", "idp");
    expect(body<{ step: string }>(await sso("avery@acme-sso.example", avery)).step).toBe("enroll"); // the test (Jordan's) showed no MFA
    expect(body<{ test: { mfa: boolean } }>(await test(jordan.cookie, { ...jordanA, amr: ["mfa"] })).test.mfa).toBe(true);
    const direct = await sso("avery@acme-sso.example", avery);
    expect(direct.status).toBe(200); expect(cookieOf(direct)).not.toBe("");
    const row = await store.sessionByHash(createHash("sha256").update(cookieOf(direct)).digest("hex"));
    expect(row).toMatchObject({ authMethod: "sso", tenantId: ACME });
    expect(body<{ step?: string }>(await sso("avery@acme-sso.example", { ...avery, amr: ["pwd"] })).step).toBe("enroll");
  });
  it("refuses a replayed code, another browser, an unasked answer, a refusal, another issuer and other domains", async () => {
    await ready(); await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    const s = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" });
    const q = saml.answer(body<{ url: string }>(s).url, avery);
    expect(error(await call("POST", "auth/sso/callback", { query: q }, undefined, "another-browser"))).toMatch(/expired/);
    expect((await call("POST", "auth/sso/callback", { query: q }, undefined, cookieOf(s, SSO_COOKIE))).status).toBe(200);
    expect(error(await call("POST", "auth/sso/callback", { query: q }, undefined, cookieOf(s, SSO_COOKIE)))).toMatch(/expired/); // used once
    // an answer the identity provider sent unasked (IdP-initiated): Supabase gives no code, and there is no pending sign-in
    expect(error(await call("POST", "auth/sso/callback", { query: "" }))).toMatch(/expired/);
    // a code from another flow cannot be exchanged with this browser's verifier
    const a = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" }); const b = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" });
    const qa = saml.answer(body<{ url: string }>(a).url, avery);
    expect(error(await call("POST", "auth/sso/callback", { query: qa }, undefined, cookieOf(b, SSO_COOKIE)))).toMatch(/could not be verified/);
    const s2 = await call("POST", "auth/sso/start", { email: "avery@acme-sso.example" });
    expect(error(await call("POST", "auth/sso/callback", { query: saml.answer(body<{ url: string }>(s2).url, avery, { error: "access_denied" }) }, undefined, cookieOf(s2, SSO_COOKIE)))).toMatch(/did not let you in/);
    expect(error(await sso("avery@acme-sso.example", avery, { entityId: "https://evil.example.test/entity" }))).toMatch(/another identity provider/);
    expect(error(await sso("avery@acme-sso.example", { ...avery, email: "avery@elsewhere.example" }))).toMatch(/verified domains/);
    expect(error(await sso("avery@acme-sso.example", { ...avery, sub: "saml-casey", email: "casey@acme-sso.example" }))).toMatch(/no Selvara account/);
    expect(log("sso.identity.linked")).toHaveLength(1);
  });
  it("turning it off ends the sessions that came through it", async () => {
    const { jordan } = await ready(); await setting("sso.mfa", "idp");
    expect(body<{ test: { mfa: boolean } }>(await test(jordan.cookie, { ...jordanA, amr: ["mfa"] })).test.mfa).toBe(true);
    await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    const c = cookieOf(await sso("avery@acme-sso.example", avery));
    expect((await call("GET", "auth/session", {}, c)).status).toBe(200);
    expect((await call("POST", "ws/sso/connection/disable", { reason: "Identity provider outage drill" }, jordan.cookie)).status).toBe(200);
    expect((await call("GET", "auth/session", {}, c)).status).not.toBe(200);
    expect(saml.providers.size).toBe(1); // kept registered: turning it on again needs only a test
  });
});

describe("job 23: the SAML signing certificate's expiry", () => {
  it("tells the company admins at 30 and at 7 days, once each", async () => {
    const { jordan } = await ready();
    const notices = () => store.notices.filter((n) => n.userId === jordan.id && /signing certificate/.test(n.text));
    await runTick(d, ["saml-certificate-expiry"]);
    expect(notices()).toHaveLength(1); expect(notices()[0].text).toMatch(/expires on 2027-02-04 \(in 20 days\)/);
    await runTick(d, ["saml-certificate-expiry"]); expect(notices()).toHaveLength(1);
    clock += 14 * 86_400_000;
    await runTick(d, ["saml-certificate-expiry"]); expect(notices()).toHaveLength(2); expect(notices()[1].text).toMatch(/in 6 days/);
    await runTick(d, ["saml-certificate-expiry"]); expect(notices()).toHaveLength(2);
    expect(log("sso.certificate.expiring")).toHaveLength(2);
  });
});

/* ---------------- SSO phase S6: removing a connection, and a closed company's provider ---------------- */
describe("removing the connection (phase S6)", () => {
  it("only when it is off: the connection, its links and the Supabase provider go; the admins are told", async () => {
    const { jordan } = await ready(); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss", false);
    await member("avery@acme-sso.example", "analyst", "Avery Stone", false);
    await sso("avery@acme-sso.example", avery); expect(log("sso.identity.linked")).toHaveLength(1);
    const remove = (reason = "Moving to a new identity provider") => call("POST", "ws/sso/connection/remove", { reason }, jordan.cookie);
    expect(error(await remove())).toMatch(/Turn single sign-on off/);
    expect((await call("POST", "ws/sso/connection/disable", { reason: "Moving to a new identity provider" }, jordan.cookie)).status).toBe(200);
    expect(error(await remove("short"))).toMatch(/at least 10/);
    expect((await remove()).status).toBe(200);
    expect((await data(jordan.cookie)).connection).toBeNull(); expect(saml.providers.size).toBe(0);
    expect(log("sso.connection.removed").at(-1)!.target).toMatch(/SAML connection to idp\.acme-sso\.example removed with 1 linked account/);
    expect(store.notices.some((n) => n.userId === casey.id && /removed the single sign-on connection/.test(n.text))).toBe(true);
    // the entity id is free again, and a new connection links people afresh
    expect((await save(jordan.cookie)).status).toBe(200);
    expect(error(await call("POST", "ws/sso/connection/remove", { reason: "Moving to a new identity provider" }))).not.toBe("");
  });
});

describe("closing a company (phase S6)", () => {
  it("removes its SAML provider from Supabase Auth once the company is deleted", async () => {
    await ready(); expect(saml.providers.size).toBe(1);
    const ps = d.pstore as MemoryPlatStore;
    await ps.tx(CLOSE_SYSTEM, clock, async (t) => {
      const rec: ClosureRecord = { tenantId: ACME, ref: "acme", name: "Acme Test Co", status: "Window", reason: "Contract ended", ticket: "T-1", requestedBy: "test", approvedBy: "test", approvalId: "a-1", approvedAt: clock, exportUntil: clock - 1, previousStatus: "Active" };
      await t.insert(CLOSURE_REC, ACME, ACME, rec);
    });
    d.plat.deleteClosedCompany = async (tenantId: string) => ({ tenantId, deleted: true, already: false, paths: [] });
    expect((await deleteDueClosures(d)).companies).toBe(1);
    expect(saml.providers.size).toBe(0);
  });
});
