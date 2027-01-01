import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { LEAVERS_MAX, MemoryDirectory, PgDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { giveFile } from "./evidenceFixtures";

/* Production programme, group 7 (Integrations: GitHub, AWS, Okta, Microsoft Entra ID, Google Workspace) through `handle`, against the in-memory
   stand-ins and a stand-in network that answers as each provider would (nothing leaves the test). Checked against the inventory in
   docs/architecture/inventory/group7-integrations.md. Synthetic people, accounts and identifiers only. */
import { newKeyPair, type NetRequest, type NetResponse } from "@/server/integrations/net";
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let ACME = ""; let OTHER = "";
const used = new Map<string, number>();
const KEY = newKeyPair().privateKeyPem;
const calls: { url: string; init?: NetRequest }[] = [];
const routes: { re: RegExp; method?: string; res: (url: string, init?: NetRequest) => NetResponse }[] = [];
const J = (status: number, body: unknown, headers: Record<string, string> = {}): NetResponse => ({ status, headers, text: JSON.stringify(body) });
const idTok = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const on = (re: RegExp, res: NetResponse | ((url: string, init?: NetRequest) => NetResponse), method?: string) => routes.push({ re, method, res: typeof res === "function" ? res : () => res });
const reset = () => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); files = new MemoryFileStore();
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("other-co", "Other Test Co");
  calls.length = 0; routes.length = 0;
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    net: async (url: string, init?: NetRequest) => { calls.push({ url, init }); const r = routes.find((x) => x.re.test(url) && (!x.method || x.method === (init?.method ?? "GET"))); return r ? r.res(url, init) : { status: 404, headers: {}, text: "{}" }; },
    intEnv: { github: { appId: "12345", privateKey: KEY, slug: "selvara-test", clientId: "Iv1.test", clientSecret: "gh-secret" }, aws: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret-example", principalArn: "arn:aws:iam::111122223333:user/selvara" },
      entra: { clientId: "00000000-1111-2222-3333-444444444444", clientSecret: "test-secret" }, google: { clientEmail: "reader@selvara-test.iam.example", privateKey: KEY, clientId: "1234567890", oauthClientId: "g-oauth", oauthClientSecret: "g-secret" } } };
};
beforeEach(reset);
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
/** Signs in again (after the clock moves on, the earlier session has ended). */
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;

async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  return { jordan, casey, owen };
}
const four = (cookie: string, id: string, decision: string, reason = "Checked the connection request") => call("POST", `ws/four-eyes/${id}/${decision}`, { reason }, cookie);
type Conn = { id: string; provider: string; status: string; label: string; health: string; externalId?: string; jwk?: string; checks: { id: string; name: string; result: string; items: { item: string }[]; controls: string[] }[]; accounts: { email: string; member: string | null; mfa: boolean | null }[] };
const idata = async (cookie: string) => body<{ providers: { id: string; ready: string | null }[]; connections: Conn[]; approvals: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/data/integrations", {}, cookie));
/** The provider's sign-in that binds the tenant: the state comes from the sign-in link the server built. */
async function verify(cookie: string, id: string, extra: Record<string, unknown> = {}) {
  const url = (await conn(cookie, id) as Conn & { verify?: { url: string } }).verify!.url;
  return call("POST", "ws/integrations/callback", { code: "test-code", state: new URL(url).searchParams.get("state"), ...extra }, cookie);
}
async function connect(t: Awaited<ReturnType<typeof team>>, provider: string, fields: Record<string, string>) {
  const id = body<{ id: string }>(await call("POST", `ws/integrations/${provider}/start`, {}, t.jordan.cookie)).id;
  if (["github", "entra", "google"].includes(provider)) expect((await verify(t.jordan.cookie, id)).status).toBe(200);
  const r = await call("POST", `ws/integrations/${id}/connect`, { fields }, t.jordan.cookie);
  expect(r.status).toBe(200);
  const ap = (await idata(t.casey.cookie)).approvals.find((a) => a.status === "Pending")!;
  expect((await four(t.jordan.cookie, ap.id, "approve")).status).toBe(403); // never the requester
  expect((await four(t.casey.cookie, ap.id, "approve")).status).toBe(200);
  return id;
}
const conn = async (cookie: string, id: string) => (await idata(cookie)).connections.find((x) => x.id === id)!;
const result = (c: Conn, key: string) => c.checks.find((x) => x.id.endsWith(`-${key}`))?.result;

function github() {
  on(/github\.com\/login\/oauth\/access_token/, J(200, { access_token: "gho_user" }), "POST");
  on(/api\.github\.com\/user\/installations/, J(200, { installations: [{ id: 777, app_id: 12345, account: { login: "acme-test", type: "Organization" } }] }));
  on(/api\.github\.com\/app\/installations\/777$/, J(200, { account: { login: "acme-test", type: "Organization" }, permissions: {} }));
  on(/\/app\/installations\/777\/access_tokens$/, J(201, { token: "ghs_test" }), "POST");
  on(/\/installation\/repositories/, J(200, { repositories: [{ name: "api", default_branch: "main", archived: false, owner: { login: "acme-test" } }, { name: "web", default_branch: "main", archived: false, owner: { login: "acme-test" } }] }));
  on(/\/orgs\/acme-test$/, J(200, { two_factor_requirement_enabled: true }));
  on(/\/orgs\/acme-test\/members\?filter=2fa_disabled/, J(200, [{ login: "dev-two" }]));
  on(/\/orgs\/acme-test\/members\?role=admin/, J(200, [{ login: "dev-one" }]));
  on(/\/orgs\/acme-test\/members\?per_page/, J(200, [{ login: "dev-one" }, { login: "dev-two" }]));
  on(/\/orgs\/acme-test\/installations/, J(200, { installations: [{ app_slug: "copilot-reviewer" }, { app_slug: "renovate" }] }));
  on(/dependabot\/alerts/, J(200, [{ number: 4, created_at: new Date(clock - 40 * 86400_000).toISOString(), repository: { name: "api" }, security_advisory: { severity: "critical" } }]));
  on(/secret-scanning\/alerts/, J(200, []));
  on(/repos\/acme-test\/api\/branches\/main\/protection/, J(200, {}));
  on(/repos\/acme-test\/web\/branches\/main\/protection/, J(404, {}));
}

describe("integrations on the server", () => {
  it("connects GitHub after a test call and a second admin, and turns what it reads into automated tests that move linked controls", async () => {
    const t = await team(); github();
    expect((await call("GET", "ws/data/integrations", {}, t.owen.cookie)).status).toBe(403); // admins only
    const start = body<{ id: string }>(await call("POST", "ws/integrations/github/start", {}, t.jordan.cookie));
    expect(body<{ error: string }>(await call("POST", `ws/integrations/${start.id}/connect`, { fields: { installationId: "777" } }, t.jordan.cookie)).error).toMatch(/Sign in with GitHub first/); // a typed number is never enough
    await call("POST", `ws/integrations/${start.id}/disconnect`, { reason: "Started by mistake, redoing" }, t.jordan.cookie);
    const id = await connect(t, "github", { installationId: "777" });
    expect(log("integration.connected").length).toBe(1);
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Code changes are reviewed", domain: "Operations" }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie)).status).toBe(200);
    let c = await conn(t.jordan.cookie, id);
    expect(c.label).toBe("Organisation acme-test");
    expect([result(c, "gh-2fa"), result(c, "gh-members-2fa"), result(c, "gh-vuln-sla"), result(c, "gh-secrets"), result(c, "gh-branch")]).toEqual(["Pass", "Fail", "Fail", "Pass", "Fail"]);
    expect(c.checks.find((x) => x.id.endsWith("gh-branch"))!.items[0].item).toBe("web (main)");
    expect(c.health).toBe("Healthy");
    expect(log("test.result.recorded").some((x) => x.actor === "System" && /gh-branch .*: Fail by System/.test(x.target))).toBe(true);
    // the Copilot app becomes discovered AI
    expect(body<{ shadow: { name: string; found: string }[] }>(await call("GET", "ws/data/ai", {}, t.jordan.cookie)).shadow.map((x) => x.name)).toEqual(["copilot-reviewer"]);
    // link the branch test to a control: the control follows it
    const tb = c.checks.find((x) => x.id.endsWith("gh-branch"))!.id;
    expect((await call("POST", `ws/integrations/checks/${tb}/link`, { controlId: ctl }, t.jordan.cookie)).status).toBe(200);
    const status = async () => (body<{ controls: { id: string; status: string }[] }>(await call("GET", "ws/data/controls", {}, t.jordan.cookie)).controls.find((x) => x.id === ctl)!.status);
    expect(await status()).toMatch(/Fail/);
    expect((await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie)).status).toBe(400); // once per 5 minutes
    // the provider fixes the repository; the next sync passes and the control follows
    routes.splice(routes.findIndex((r) => r.re.source.includes("web")), 1); on(/repos\/acme-test\/web\/branches\/main\/protection/, J(200, {}));
    clock += 6 * 60_000; t.jordan.cookie = await signIn("jordan@acme.example");
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    expect(await status()).toMatch(/Pass/);
    // a revoked installation: no stale Pass
    routes.splice(0, routes.length); on(/app\/installations\/777$/, J(404, {})); // the app was uninstalled
    clock += 6 * 60_000; t.jordan.cookie = await signIn("jordan@acme.example");
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    c = await conn(t.jordan.cookie, id);
    expect(c.health).toBe("Credential refused");
    expect(result(c, "gh-branch")).toBe("Needs data"); expect(result(c, "gh-vuln-sla")).toBe("Fail"); // a Pass needs data again; a known Fail stays
    expect(await status()).not.toMatch(/Pass/);
    // an automated test is never overwritten by hand in Controls
    expect((await call("POST", `ws/tests/${tb}/result`, { result: "Pass", note: "Looks fine to me today" }, t.owen.cookie)).status).toBe(403);
    // the owner sees how many accounts a check names, not who
    const ownerView = body<{ tests: { id: string; items: { item: string }[] }[] }>(await call("GET", "ws/data/controls", {}, t.owen.cookie)).tests.find((x) => x.id.endsWith("gh-vuln-sla"))!;
    expect(ownerView.items[0].item).toMatch(/item.*an admin sees them/);
    // disconnect: a reason, account data erased, tests need data
    expect((await call("POST", `ws/integrations/${id}/disconnect`, { reason: "short" }, t.jordan.cookie)).status).toBe(400);
    expect((await call("POST", `ws/integrations/${id}/disconnect`, { reason: "We moved to another code host" }, t.casey.cookie)).status).toBe(200);
    expect([...ws.rows.values()].some((r) => (r.kind === "integration-accounts" || (r.kind === "test" && r.id.startsWith("AT-"))) && !r.deleted)).toBe(false);
    expect(JSON.stringify(store.auditLog)).not.toContain("ghs_test");
    const kai = await member("kai@other.example", "admin", "Kai Brandt", OTHER); // another company sees and reaches none of it
    expect((await idata(kai.cookie)).connections).toEqual([]);
    expect((await call("POST", `ws/integrations/${id}/sync`, {}, kai.cookie)).status).toBe(404);
  });
  it("a request that was rejected or expired can be asked for again: the provider's sign-in is offered once more, never while a request is open", async () => {
    const t = await team(); github(); type V = Conn & { verify?: { url: string }; verified?: { fresh: boolean } }; const seen = async () => (await conn(t.jordan.cookie, id)) as V;
    const id = body<{ id: string }>(await call("POST", "ws/integrations/github/start", {}, t.jordan.cookie)).id; const ask = () => call("POST", `ws/integrations/${id}/connect`, { fields: { installationId: "777" } }, t.jordan.cookie);
    const later = async (ms: number) => { clock += ms; t.jordan.cookie = await signIn("jordan@acme.example"); t.casey.cookie = await signIn("casey@acme.example"); };
    await verify(t.jordan.cookie, id); const link = (await seen()).verify!.url; expect((await seen()).verified?.fresh).toBe(true); expect((await ask()).status).toBe(200);
    // open: no sign-in, neither offered nor accepted with a link kept from before
    expect(await seen()).toMatchObject({ status: "Pending approval" }); expect((await seen()).verify).toBeUndefined();
    const back = (url: string) => call("POST", "ws/integrations/callback", { code: "test-code", state: new URL(url).searchParams.get("state") }, t.jordan.cookie); expect(body<{ error: string }>(await back(link)).error).toMatch(/already used or has expired/);
    // rejected within the hour: asked for again as it is
    const open = async () => (await idata(t.casey.cookie)).approvals.find((a) => a.status === "Pending")!.id; await four(t.casey.cookie, await open(), "reject"); expect(await seen()).toMatchObject({ status: "Not approved", verified: { fresh: true } }); expect((await ask()).status).toBe(200);
    // expired: the sign-in is too old by then, and is offered again
    await later(25 * 3600_000); expect(await seen()).toMatchObject({ status: "Not approved", verified: { fresh: false }, verify: { url: expect.stringContaining("github.com") } });
    expect(body<{ error: string }>(await ask()).error).toBe("Sign in with GitHub again: the earlier sign-in that confirmed your organisation is more than an hour old.");
    expect((await verify(t.jordan.cookie, id)).status).toBe(200); expect((await seen()).verified?.fresh).toBe(true); expect((await ask()).status).toBe(200); expect((await four(t.casey.cookie, await open(), "approve")).status).toBe(200);
    expect((await seen()).status).toBe("Connected"); expect((await seen()).verify).toBeUndefined();
  });
  it("assumes an AWS role with the company's own external id, signed with Signature Version 4", async () => {
    const t = await team();
    on(/sts\.amazonaws\.com/, (_u, i) => (String(i?.body).includes("ExternalId=selvara-") ? { status: 200, headers: {}, text: "<AssumeRoleResponse><Credentials><AccessKeyId>ASIATEST</AccessKeyId><SecretAccessKey>s</SecretAccessKey><SessionToken>tok</SessionToken></Credentials><AssumedRoleUser><Arn>arn:aws:sts::123456789012:assumed-role/SelvaraAudit/selvara-integration</Arn></AssumedRoleUser></AssumeRoleResponse>" } : J(403, {})), "POST");
    on(/iam\.amazonaws\.com/, (_u, i) => {
      const b = String(i?.body);
      if (b.includes("GetAccountSummary")) return { status: 200, headers: {}, text: "<SummaryMap><entry><key>AccountMFAEnabled</key><value>1</value></entry></SummaryMap>" };
      if (b.includes("GetAccountPasswordPolicy")) return { status: 404, headers: {}, text: "<Error><Code>NoSuchEntity</Code></Error>" };
      if (b.includes("GetCredentialReport")) return { status: 200, headers: {}, text: `<Content>${Buffer.from(`user,password_enabled,mfa_active,access_key_1_active,access_key_1_last_rotated,access_key_2_active,access_key_2_last_rotated,password_last_used\n<root_account>,not_supported,true,false,N/A,false,N/A,no_information\nops-user,true,false,true,${new Date(clock - 200 * 86400_000).toISOString()},false,N/A,${new Date(clock).toISOString()}`).toString("base64")}</Content>` };
      return { status: 200, headers: {}, text: "<ok/>" };
    }, "POST");
    on(/cloudtrail\.eu-central-1/, (_u, i) => (String(i?.body).includes("Name") ? J(200, { IsLogging: true }) : J(200, { trailList: [{ IsMultiRegionTrail: true, TrailARN: "arn:aws:cloudtrail:eu-central-1:123456789012:trail/main" }] })), "POST");
    on(/s3-control/, { status: 200, headers: {}, text: "<PublicAccessBlockConfiguration><BlockPublicAcls>true</BlockPublicAcls><IgnorePublicAcls>true</IgnorePublicAcls><BlockPublicPolicy>true</BlockPublicPolicy><RestrictPublicBuckets>true</RestrictPublicBuckets></PublicAccessBlockConfiguration>" });
    const id = await connect(t, "aws", { roleArn: "arn:aws:iam::123456789012:role/SelvaraAudit", region: "eu-central-1" });
    const sts = calls.find((x) => x.url.includes("sts.amazonaws.com"))!;
    expect(sts.init?.headers?.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/sts\/aws4_request/);
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    const c = await conn(t.jordan.cookie, id);
    expect(c.label).toBe("AWS account 123456789012");
    expect(Object.fromEntries(c.checks.map((x) => [x.id.split("-").slice(2).join("-"), x.result]))).toEqual({ "aws-root-mfa": "Pass", "aws-password": "Fail", "aws-user-mfa": "Fail", "aws-key-age": "Fail", "aws-cloudtrail": "Pass", "aws-s3-public": "Pass" });
    expect(c.externalId).toMatch(/^selvara-[0-9a-f]{32}$/);
  });
  it("reads Okta with Selvara's per-company key, matches accounts to members by email and flags leavers", async () => {
    const t = await team();
    const leaver = await member("lee@acme.example", "employee", "Lee Park");
    on(/acme\.okta\.com\/oauth2\/v1\/token/, (_u, i) => (String(i?.body).includes("client_assertion=") ? J(200, { access_token: "okta-tok" }) : J(401, {})), "POST");
    on(/acme\.okta\.com\/api\/v1\/users\?limit/, J(200, [
      { id: "u1", status: "ACTIVE", lastLogin: new Date(clock).toISOString(), profile: { email: "Jordan@acme.example", firstName: "Jordan", lastName: "Avery" } },
      { id: "u2", status: "ACTIVE", lastLogin: new Date(clock - 120 * 86400_000).toISOString(), profile: { email: "lee@acme.example", firstName: "Lee", lastName: "Park" } },
    ]));
    on(/iam\/assignees\/users/, J(200, { value: [{ id: "u1" }] }));
    on(/users\/u1\/factors/, J(200, [{ status: "ACTIVE" }])); on(/users\/u2\/factors/, J(200, []));
    on(/api\/v1\/apps/, J(200, [{ label: "ChatGPT Enterprise", status: "ACTIVE" }, { label: "Slack", status: "ACTIVE" }]));
    const id = body<{ id: string }>(await call("POST", "ws/integrations/okta/start", {}, t.jordan.cookie)).id;
    const jwk = JSON.parse((await conn(t.jordan.cookie, id)).jwk!); expect(jwk.kty).toBe("RSA"); expect(jwk.d).toBeUndefined(); // only the public key is shown
    expect(JSON.stringify([...ws.rows.values()])).not.toContain("BEGIN PRIVATE KEY"); // the private key is sealed
    expect((await call("POST", `ws/integrations/${id}/connect`, { fields: { domain: "acme.internal", clientId: "0oa1b2c3d4e5f6g7h8" } }, t.jordan.cookie)).status).toBe(400); // only Okta's domains
    await call("POST", `ws/integrations/${id}/connect`, { fields: { domain: "acme.okta.com", clientId: "0oa1b2c3d4e5f6g7h8" } }, t.jordan.cookie);
    await four(t.casey.cookie, (await idata(t.casey.cookie)).approvals.find((a) => a.status === "Pending")!.id, "approve");
    await dir.removeMember(ACME, t.jordan.id, leaver.id, "Left the company", clock, { at: clock, actor: "test", action: "x", target: "x", cat: "System", space: "ws", ip: "" });
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    const c = await conn(t.jordan.cookie, id);
    expect([result(c, "okta-mfa"), result(c, "okta-admin-mfa"), result(c, "okta-inactive"), result(c, "okta-leavers")]).toEqual(["Fail", "Pass", "Fail", "Fail"]);
    expect(c.accounts.find((a) => a.email === "jordan@acme.example")!.member).toBe("Jordan Avery");
    expect(body<{ shadow: { name: string }[] }>(await call("GET", "ws/data/ai", {}, t.jordan.cookie)).shadow.map((x) => x.name)).toEqual(["ChatGPT Enterprise"]);
  });
  it("reads Entra ID and Google Workspace through Selvara's own apps, and refuses a connection whose test fails", async () => {
    const t = await team();
    on(/login\.microsoftonline\.com/, J(200, { access_token: "graph-tok", id_token: idTok({ tid: "11111111-2222-3333-4444-555555555555" }) }), "POST");
    on(/graph\.microsoft\.com\/v1\.0\/users/, J(200, { value: [{ id: "e1", displayName: "Casey Morgan", mail: "casey@acme.example", userPrincipalName: "casey@acme.example", accountEnabled: true }] }));
    on(/userRegistrationDetails/, J(200, { value: [{ id: "e1", isMfaRegistered: true, isAdmin: true }] }));
    on(/directoryRoles\/r1\/members/, J(200, { value: [{ id: "e1" }] })); on(/directoryRoles\?/, J(200, { value: [{ id: "r1" }] }));
    on(/conditionalAccess/, J(200, { value: [{ displayName: "Require MFA", state: "enabled", grantControls: { builtInControls: ["mfa"] } }] }));
    on(/servicePrincipals/, J(200, { value: [{ displayName: "Claude for Work", servicePrincipalType: "Application" }] }));
    const e = await connect(t, "entra", {});
    await call("POST", `ws/integrations/${e}/sync`, {}, t.jordan.cookie);
    const ce = await conn(t.jordan.cookie, e);
    expect([result(ce, "entra-mfa"), result(ce, "entra-admin-mfa"), result(ce, "entra-ca-mfa"), result(ce, "entra-leavers")]).toEqual(["Pass", "Pass", "Pass", "Needs data"]); // BP-008: nobody has left, so nothing was checked
    expect((ce.checks.find((x) => x.id.endsWith("entra-leavers")) as { note?: string }).note).toMatch(/^Selvara holds no address of a person who left the company/);
    // Google: the token request is refused, so the connection is never created
    on(/oauth2\.googleapis\.com\/token/, (_u, i) => (String(i?.body).includes("authorization_code") ? J(200, { id_token: idTok({ email: "reader@acme.example", email_verified: true, hd: "acme.example" }) }) : J(401, {})), "POST");
    const g = body<{ id: string }>(await call("POST", "ws/integrations/google/start", {}, t.jordan.cookie)).id;
    const link = (await conn(t.jordan.cookie, g) as Conn & { verify?: { url: string } }).verify!.url;
    const st = new URL(link).searchParams.get("state");
    expect((await call("POST", "ws/integrations/callback", { code: "c1", state: st }, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/integrations/callback", { code: "c2", state: st }, t.jordan.cookie)).status).toBe(400); // a sign-in link works once
    const r = await call("POST", `ws/integrations/${g}/connect`, {}, t.jordan.cookie);
    expect(body<{ error: string }>(r).error).toMatch(/connection test failed.*credentials were refused/);
    expect(log("integration.connect_failed").length).toBe(1);
    expect((await idata(t.casey.cookie)).approvals.filter((a) => a.status === "Pending").length).toBe(0);
    // a provider whose platform credentials are missing cannot be started
    d.intEnv = { ...d.intEnv, google: undefined };
    expect(body<{ error: string }>(await call("POST", "ws/integrations/google/start", {}, t.jordan.cookie)).error).toBe("This connector isn't available yet. Contact your platform administrator.");
  });

});

describe("unlinking a check from a control (BP-005)", () => {
  it("needs someone other than the control's owner and a reason, and is refused while an audit holds the control frozen", async () => {
    const t = await team(); github(); const id = await connect(t, "github", { installationId: "777" });
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Code changes are reviewed", domain: "Operations", ownerId: t.casey.id }, t.jordan.cookie)).id;
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    const bad = "gh-branch"; const good = "gh-2fa"; const c = await conn(t.jordan.cookie, id); const of = (k: string) => c.checks.find((x) => x.id.endsWith(`-${k}`))!.id;
    const link = (k: string, cookie: string, b: Record<string, unknown> = {}) => call("POST", `ws/integrations/checks/${of(k)}/link`, { controlId: ctl, ...b }, cookie);
    const status = async () => body<{ controls: { id: string; status: string }[] }>(await call("GET", "ws/data/controls", {}, t.jordan.cookie)).controls.find((x) => x.id === ctl)!.status;
    for (const k of [bad, good]) expect((await link(k, t.jordan.cookie)).status).toBe(200);
    expect(await status()).toBe("Fail");
    const own = await link(bad, t.casey.cookie, { on: false, reason: "No longer in scope for us" });
    expect([own.status, body<{ error: string }>(own).error]).toEqual([403, `Segregation of duties: you own ${ctl}, so another admin must unlink a check from it.`]);
    for (const reason of [undefined, "short"]) {
      const r = await link(bad, t.jordan.cookie, { on: false, reason });
      expect([r.status, body<{ error: string }>(r).error]).toEqual([400, expect.stringMatching(/^A reason for unlinking the check .*at least 10 characters/)]);
    }
    expect(await status()).toBe("Fail"); expect(log("test.control.unlinked")).toHaveLength(0);
    // frozen for an audit: neither unlinked nor linked
    const a = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie)).id;
    await call("POST", `ws/audits/${a}/shared`, { kind: "controls", id: ctl }, t.jordan.cookie); expect((await call("POST", `ws/audits/${a}/populations/freeze`, {}, t.jordan.cookie)).status).toBe(200);
    for (const [k, on] of [[bad, false], ["gh-secrets", true]] as const) {
      const r = await link(k, t.jordan.cookie, { on, reason: "Repository moved out of scope" });
      expect([r.status, body<{ error: string }>(r).error]).toEqual([409, expect.stringMatching(/is locked: populations are frozen/)]);
    }
    expect(log("audit.populations.change_refused").map((x) => x.target.split(" by ")[0])).toEqual([`control ${ctl}: check unlink`, `control ${ctl}: check link`]);
    for (let i = 0; i < 3; i++) await call("POST", `ws/audits/${a}/advance`, {}, t.jordan.cookie);
    expect((await link(bad, t.jordan.cookie, { on: false, reason: "Repository moved out of scope" })).status).toBe(200);
    expect(await status()).toBe("Pass"); // it follows the other linked check
    expect(log("test.control.unlinked")[0].target).toBe(`${of(bad)} Default branches are protected ↔ ${ctl} by Jordan Avery: Repository moved out of scope`);
  });
});

describe("a control that fails in a sync is never told to nobody (BP-014 with BP-028)", () => {
  it.each(["sync-due", "sync"])("%s: the only company admin is told although the sync ran in their name: for a suspended owner, and for a control of their own", async (how) => {
    const t = await team(); github(); const branch = (status: number) => { on(/repos\/acme-test\/web\/branches\/main\/protection/, J(status, {})); routes.unshift(routes.pop()!); };
    branch(200); const id = await connect(t, "github", { installationId: "777" }); const made = async (title: string, ownerId: string) => body<{ id: string }>(await call("POST", "ws/controls", { title, domain: "Operations", ownerId }, t.jordan.cookie)).id;
    const owens = await made("Code changes are reviewed", t.owen.id); const own = await made("Branches are protected", t.jordan.id);
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie); const check = (await conn(t.jordan.cookie, id)).checks.find((x) => x.id.endsWith("gh-branch"))!; expect(check.result).toBe("Pass");
    for (const controlId of [owens, own]) expect((await call("POST", `ws/integrations/checks/${check.id}/link`, { controlId }, t.jordan.cookie)).status).toBe(200);
    for (const u of [t.casey, t.owen]) dir.memberships.find((m) => m.userId === u.id)!.status = "Suspended";
    const told = (u: string) => store.notices.filter((n) => n.userId === u && n.text.includes("now fails")).map((n) => n.text);
    branch(404); clock += 25 * 3600_000; t.jordan.cookie = await signIn("jordan@acme.example");
    expect((await call("POST", how === "sync" ? `ws/integrations/${id}/sync` : "ws/integrations/sync-due", {}, t.jordan.cookie)).status).toBe(200);
    expect(told(t.jordan.id).sort()).toEqual([`Control ${owens} Code changes are reviewed now fails, and its owner, Owen Hart, is not an active member now. Open it to see which test failed.`,
      `Control ${own} Branches are protected, which you own, now fails. Open it to see which test failed.`].sort());
    expect([told(t.owen.id), told(t.casey.id)]).toEqual([[], []]);
  });
});

describe("disconnecting takes checks off a control as unlinking does (BP-005)", () => {
  it("is refused for the owner of a control the checks cover, and for everyone while an audit holds it frozen", async () => {
    const t = await team(); github(); const id = await connect(t, "github", { installationId: "777" });
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Code changes are reviewed", domain: "Operations", ownerId: t.casey.id }, t.jordan.cookie)).id;
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    for (const x of (await conn(t.jordan.cookie, id)).checks.filter((y) => /gh-(branch|2fa)$/.test(y.id))) await call("POST", `ws/integrations/checks/${x.id}/link`, { controlId: ctl }, t.jordan.cookie);
    const cut = (cookie: string) => call("POST", `ws/integrations/${id}/disconnect`, { reason: "We moved to another code host" }, cookie);
    const own = await cut(t.casey.cookie);
    expect([own.status, body<{ error: string }>(own).error]).toEqual([403, `Segregation of duties: you own ${ctl}, which this integration's checks cover, so another admin must disconnect it.`]);
    const a = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie)).id;
    await call("POST", `ws/audits/${a}/shared`, { kind: "controls", id: ctl }, t.jordan.cookie); expect((await call("POST", `ws/audits/${a}/populations/freeze`, {}, t.jordan.cookie)).status).toBe(200);
    const frozen = await cut(t.jordan.cookie);
    expect([frozen.status, body<{ error: string }>(frozen).error]).toEqual([409, expect.stringMatching(/is locked: populations are frozen for the engagement/)]);
    expect(log("audit.populations.change_refused")[0].target).toContain(`control ${ctl}: disconnecting ${id}`);
    const c = await conn(t.jordan.cookie, id); expect([c.status, result(c, "gh-branch")]).toEqual(["Connected", "Fail"]); // nothing was removed
    for (let i = 0; i < 3; i++) await call("POST", `ws/audits/${a}/advance`, {}, t.jordan.cookie);
    expect((await cut(t.jordan.cookie)).status).toBe(200);
  });
});

describe("a Pass that rested on its checks when the last one goes (owner decision 2026-12-29)", () => {
  /** Two controls of Owen's on the 2FA check, which passes, and one of Casey's on it and on a manual test. */
  async function set() {
    const t = await team(); github(); const id = await connect(t, "github", { installationId: "777" });
    const made = async (title: string, ownerId: string) => body<{ id: string }>(await call("POST", "ws/controls", { title, domain: "Operations", ownerId }, t.jordan.cookie)).id;
    const one = await made("Accounts use two factors", t.owen.id), two = await made("Sign-in is protected", t.owen.id);
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie); const check = (await conn(t.jordan.cookie, id)).checks.find((x) => x.id.endsWith("gh-2fa"))!; expect(check.result).toBe("Pass");
    const link = (controlId: string, on: boolean, cookie = t.jordan.cookie) => call("POST", `ws/integrations/checks/${check.id}/link`, { controlId, on, reason: "The check moved to another control" }, cookie);
    for (const c of [one, two]) expect((await link(c, true)).status).toBe(200);
    const status = async (c: string) => body<{ controls: { id: string; status: string }[] }>(await call("GET", "ws/data/controls", {}, t.jordan.cookie)).controls.find((x) => x.id === c)!.status;
    const told = (u: string) => store.notices.filter((n) => n.userId === u && n.text.includes("Needs evidence")).map((n) => n.text);
    const cut = () => call("POST", `ws/integrations/${id}/disconnect`, { reason: "We moved to another code host" }, t.jordan.cookie);
    expect([await status(one), await status(two)]).toEqual(["Pass", "Pass"]); return { t, id, one, two, link, status, told, cut, made };
  }
  const evidenceFor = async (cookie: string, by: string, control: string) => { const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Sign-in settings export", type: "PDF", controls: [control] }, cookie)).id; giveFile(ws, ev); expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, by)).status).toBe(200); return ev; };
  it("unlinking the last check: the Pass falls to Needs evidence and its owner is told; a check that stays keeps it", async () => {
    const x = await set(); expect((await x.link(x.one, false)).status).toBe(200);
    expect([await x.status(x.one), await x.status(x.two)]).toEqual(["Needs evidence", "Pass"]);
    expect(x.told(x.t.owen.id)).toEqual([`Control ${x.one} Accounts use two factors, which you own, moved from Pass to Needs evidence: its last check was unlinked. Link another check, or add evidence and have someone other than you accept it.`]);
    expect(log("control.status.changed").map((e) => [e.actor, e.target])).toEqual([["System", `${x.one}: Pass → Needs evidence by System: its last check was unlinked and no other unexpired independent evidence supports it`]]);
  });
  it("disconnecting: every Pass left without a check falls, in one notice to the owner", async () => {
    const x = await set(); expect((await x.cut()).status).toBe(200);
    expect([await x.status(x.one), await x.status(x.two)]).toEqual(["Needs evidence", "Needs evidence"]);
    expect(x.told(x.t.owen.id)).toEqual([`2 controls you own moved from Pass to Needs evidence: ${x.one}, ${x.two}. For each, its last check was removed when its integration was disconnected. Link another check, or add evidence and have someone other than you accept it.`]);
  });
  it("other accepted independent evidence keeps the Pass, and nobody is told of a change", async () => {
    const x = await set(); await evidenceFor(x.t.jordan.cookie, x.t.casey.cookie, x.one); expect((await x.cut()).status).toBe(200);
    expect([await x.status(x.one), await x.status(x.two)]).toEqual(["Pass", "Needs evidence"]);
    expect(x.told(x.t.owen.id)).toEqual([expect.stringContaining(`Control ${x.two} `)]);
  });
  it("evidence that the control's owner accepted does not keep it", async () => {
    const x = await set(); await evidenceFor(x.t.jordan.cookie, x.t.owen.cookie, x.one); expect((await x.link(x.one, false)).status).toBe(200);
    expect(await x.status(x.one)).toBe("Needs evidence");
  });
  it("a suspended owner reads nothing here, so the company admins are told instead", async () => {
    const x = await set(); dir.memberships.find((m) => m.userId === x.t.owen.id)!.status = "Suspended"; expect((await x.link(x.one, false)).status).toBe(200);
    expect(x.told(x.t.owen.id)).toEqual([]); expect(x.told(x.t.casey.id)).toEqual([`Control ${x.one} Accounts use two factors moved from Pass to Needs evidence: its last check was unlinked. Its owner, Owen Hart, is not an active member now. Link another check, or have evidence added and accepted by someone other than its owner.`]);
  });
  it("a control that fails keeps Fail; deactivating the last manual test follows the same rule", async () => {
    const x = await set(); const c = await x.made("Backups are restored", x.t.owen.id);
    const manual = body<{ id: string }>(await call("POST", "ws/tests", { name: "Restore test", control: c }, x.t.jordan.cookie)).id; const file = await evidenceFor(x.t.jordan.cookie, x.t.casey.cookie, x.two);
    const rec = [...ws.rows.values()].find((r) => r.kind === "test" && r.id === manual)!; const ctl = [...ws.rows.values()].find((r) => r.kind === "control" && r.id === c)!; void file;
    (rec.data as { result: string }).result = "Pass"; (ctl.data as { status: string }).status = "Pass";
    expect((await call("POST", `ws/tests/${manual}/deactivate`, {}, x.t.jordan.cookie)).status).toBe(200);
    expect(await x.status(c)).toBe("Needs evidence"); expect(x.told(x.t.owen.id)).toEqual([expect.stringContaining("its last test was deactivated")]);
    const bad = await x.made("Repositories are protected", x.t.owen.id); const branch = (await conn(x.t.jordan.cookie, x.id)).checks.find((y) => y.id.endsWith("gh-branch"))!;
    for (const on of [true, false]) await call("POST", `ws/integrations/checks/${branch.id}/link`, { controlId: bad, on, reason: "The repository left the scope" }, x.t.jordan.cookie);
    expect(await x.status(bad)).toBe("Fail");
  });
});

describe("the leavers check (BP-008)", () => {
  const E = { at: 0, actor: "test", action: "x", target: "x", cat: "System", space: "ws", ip: "" } as const;
  /** Okta with these users and, when `more`, a next page that is always offered. */
  async function okta(emails: string[], left: string[], opts: { more?: boolean; rejected?: string; before?: (admin: string) => Promise<unknown> } = {}) {
    const t = await team();
    for (const e of left) { const m = await member(e, "employee", "Lee Park"); await dir.removeMember(ACME, t.jordan.id, m.id, "Left the company", clock, { at: clock, actor: "test", action: "x", target: "x", cat: "System", space: "ws", ip: "" }); }
    if (opts.rejected) {
      const uid = await auth.createUser(opts.rejected, PW, "Rae Stone"); await store.insertProfile({ id: uid, email: opts.rejected, person: "Rae Stone", status: "Active", requestedAt: clock });
      const e = { at: clock, actor: "test", action: "x", target: "x", cat: "System", space: "ws", ip: "" } as const;
      await dir.requestToJoin(ACME, uid, clock, e); await dir.decide(ACME, t.jordan.id, uid, "Removed", "Not one of our people", clock, e);
    }
    await opts.before?.(t.jordan.id);
    on(/oauth2\/v1\/token/, J(200, { access_token: "okta-tok" }), "POST");
    on(/api\/v1\/users\?/, J(200, emails.map((email, i) => ({ id: `u${i}`, status: "ACTIVE", lastLogin: new Date(clock).toISOString(), profile: { email } })), opts.more ? { link: '<https://acme.okta.com/api/v1/users?after=x>; rel="next"' } : {}));
    on(/iam\/assignees\/users/, J(200, { value: [{ id: "u0" }] })); on(/\/factors/, J(200, [{ status: "ACTIVE" }])); on(/api\/v1\/apps/, J(200, []));
    const id = body<{ id: string }>(await call("POST", "ws/integrations/okta/start", {}, t.jordan.cookie)).id;
    await call("POST", `ws/integrations/${id}/connect`, { fields: { domain: "acme.okta.com", clientId: "0oa1b2c3d4e5f6g7h8" } }, t.jordan.cookie);
    await four(t.casey.cookie, (await idata(t.casey.cookie)).approvals.find((a) => a.status === "Pending")!.id, "approve");
    await call("POST", `ws/integrations/${id}/sync`, {}, t.jordan.cookie);
    const x = (await conn(t.jordan.cookie, id)).checks.find((y) => y.id.endsWith("-okta-leavers"))! as Conn["checks"][number] & { note: string };
    return [x.result, x.note];
  }
  it("passes only when someone left and the whole directory was read", async () => { expect(await okta(["jordan@acme.example"], ["lee@acme.example"])).toEqual(["Pass", "0 still active."]); });
  it("BP-017: a contractor who left counts, unless they are an active contractor or a member again", async () => {
    const left = (email: string) => (admin: string) => ws.tx({ id: admin, name: "Jordan", role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.insert("contractor-left", "PP-1", { id: "PP-1", email, leftAt: clock }));
    expect(await okta(["grace@partner.example"], [], { before: left("grace@partner.example") })).toEqual(["Fail", "1 still active."]); reset();
    expect(await okta(["jordan@acme.example"], [], { before: left("grace@partner.example") })).toEqual(["Pass", "0 still active."]); reset();
    expect((await okta(["jordan@acme.example"], [], { before: left("jordan@acme.example") }))[0]).toBe("Needs data"); reset(); // joined as a member
    expect((await okta(["grace@partner.example"], [], { before: async (admin) => { await left("grace@partner.example")(admin); await ws.tx({ id: admin, name: "Jordan", role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.insert("contractor", "PP-2", { id: "PP-2", name: "Grace Lin", email: "grace@partner.example" })); } }))[0]).toBe("Needs data");
  });
  it("BP-017: more departed contractors than can be compared needs data, and never fails the sync", async () => {
    const many = (admin: string) => ws.tx({ id: admin, name: "Jordan", role: "admin", tenantId: ACME, ip: "" }, clock, async (t) => { for (let i = 0; i <= 5000; i++) await t.insert("contractor-left", `PP-${i}`, { id: `PP-${i}`, email: `c${i}@partner.example`, leftAt: clock }); });
    expect(await okta(["jordan@acme.example"], [], { before: many })).toEqual(["Needs data", "Too many people have left to compare them all, so this cannot pass."]);
  });
  it("needs data when the directory was read in part", async () => { expect(await okta(["jordan@acme.example"], ["lee@acme.example"], { more: true })).toEqual(["Needs data", "Not every account could be read, so this cannot pass."]); });
  it("still fails on a leaver found in a directory read in part", async () => { expect(await okta(["lee@acme.example"], ["lee@acme.example"], { more: true })).toEqual(["Fail", expect.stringMatching(/still active\. Not every account was read\.$/)]); });
  it("needs data when the directory is empty", async () => { expect((await okta([], ["lee@acme.example"]))[0]).toBe("Needs data"); });
  it("does not count a rejected request to join as someone who left", async () => { expect(await okta(["rae@acme.example"], [], { rejected: "rae@acme.example" })).toEqual(["Needs data", expect.stringMatching(/^Selvara holds no address of a person who left the company/)]); });
  it.each(["provisioned", "invited"])("counts someone rejected first, then %s and removed, also where the old code left the mark", async (how) => {
    for (const old of [false, true]) {
      const r = await okta(["rae@acme.example"], [], { rejected: "rae@acme.example", before: async (admin) => {
        const uid = (await store.profileByEmail("rae@acme.example"))!.id; const row = dir.memberships.find((m) => m.userId === uid)!;
        if (how === "provisioned") await dir.provisionMember(ACME, uid, clock, E);
        else await dir.acceptInvitation(ACME, uid, (await dir.createInvitation(ACME, admin, { email: "rae@acme.example", role: "employee", tokenHash: "h" }, clock, E))!, clock, E);
        expect([row.status, row.rejected]).toEqual(["Active", false]);
        await dir.removeMember(ACME, admin, uid, "Left the company", clock, E); if (old) row.rejected = true;
      } });
      expect(r).toEqual(["Fail", "1 still active."]);
      reset();
    }
  });
  it("counts a former member whose later request to join was rejected", async () => {
    expect((await okta(["lee@acme.example"], ["lee@acme.example"], { before: async (admin) => {
      const uid = (await store.profileByEmail("lee@acme.example"))!.id; dir.memberships.find((m) => m.userId === uid)!.lastActive = clock - 86400_000; await dir.requestToJoin(ACME, uid, clock, E); await dir.decide(ACME, admin, uid, "Removed", "No longer works here", clock, E);
    } }))[0]).toBe("Fail");
  });
  it("needs data when everyone who left was erased", async () => {
    expect(await okta(["jordan@acme.example"], ["lee@acme.example"], { before: async () => { const p = (await store.profileByEmail("lee@acme.example"))!; await store.updateProfile(p.id, { email: `erased-${p.id}@erased.invalid` }); } }))
      .toEqual(["Needs data", expect.stringMatching(/^Everyone who left has since been erased/)]);
  });
  it("needs data when the list of people who left was cut, and still fails on one found", async () => {
    const cut = async () => { const all = dir.leavers.bind(dir); dir.leavers = async (a) => ({ ...(await all(a)), cut: true }); };
    expect(await okta(["jordan@acme.example"], ["lee@acme.example"], { before: cut })).toEqual(["Needs data", "Too many people have left to compare them all, so this cannot pass."]);
    reset(); expect((await okta(["lee@acme.example"], ["lee@acme.example"], { before: cut }))[0]).toBe("Fail");
  });
  it("the database read asks for one more than the most it compares, and says when the list was cut", async () => {
    let sent: unknown[] = []; const rows = (n: number) => new PgDirectory({ tx: async (_c: unknown, w: (q: unknown) => unknown) => w({ query: async (s: string, v: unknown[]) => { sent = [/limit \$2$/.test(s), v[1]]; return Array.from({ length: n }, (_, i) => ({ email: `p${i}@acme.example` })); } }) } as never).leavers(ACME, "");
    const full = await rows(LEAVERS_MAX), over = await rows(LEAVERS_MAX + 1);
    expect([full.cut, full.emails.length, over.cut, over.emails.length]).toEqual([false, LEAVERS_MAX, true, LEAVERS_MAX]); expect(sent).toEqual([true, LEAVERS_MAX + 1]);
  });
});

describe("group 7 cross-check fixes", () => {
  it("never lets one company connect another's GitHub organisation or Entra tenant", async () => {
    const t = await team(); github();
    on(/login\.microsoftonline\.com/, J(200, { access_token: "graph-tok", id_token: idTok({ tid: "11111111-2222-3333-4444-555555555555" }) }), "POST");
    on(/graph\.microsoft\.com\/v1\.0\/users/, J(200, { value: [] }));
    await connect(t, "entra", {});
    // another company: its admins sign in, but GitHub shows them no installation of the app, and Microsoft names a tenant already bound
    const kai = await member("kai@other.example", "admin", "Kai Brandt", OTHER); const lu = await member("lu@other.example", "admin", "Lu Chen", OTHER);
    routes.splice(routes.findIndex((r) => r.re.source.includes("user\\/installations")), 1); on(/api\.github\.com\/user\/installations/, J(200, { installations: [] }));
    const g = body<{ id: string }>(await call("POST", "ws/integrations/github/start", {}, kai.cookie)).id;
    expect(body<{ error: string }>(await verify(kai.cookie, g, { installationId: "777" })).error).toMatch(/cannot see an installation/);
    expect(body<{ error: string }>(await call("POST", `ws/integrations/${g}/connect`, { fields: { installationId: "777" } }, kai.cookie)).error).toMatch(/Sign in with GitHub first/);
    const e = body<{ id: string }>(await call("POST", "ws/integrations/entra/start", {}, kai.cookie)).id;
    expect((await verify(kai.cookie, e)).status).toBe(200);
    expect(body<{ error: string }>(await call("POST", `ws/integrations/${e}/connect`, {}, kai.cookie)).error).toMatch(/already connected to another Selvara company/);
    void lu;
    // a state from one company's connection does nothing in another company
    const url = (await conn(t.jordan.cookie, body<{ id: string }>(await call("POST", "ws/integrations/github/start", {}, t.jordan.cookie)).id) as Conn & { verify?: { url: string } }).verify!.url;
    expect(body<{ error: string }>(await call("POST", "ws/integrations/callback", { code: "x", state: new URL(url).searchParams.get("state") }, kai.cookie)).error).toMatch(/already used or has expired|not found/);
  });
  it("refuses an AWS role that can be assumed without the company's external id", async () => {
    const t = await team();
    on(/sts\.amazonaws\.com/, { status: 200, headers: {}, text: "<AssumeRoleResponse><Credentials><AccessKeyId>ASIATEST</AccessKeyId><SecretAccessKey>s</SecretAccessKey><SessionToken>tok</SessionToken></Credentials><AssumedRoleUser><Arn>arn:aws:sts::123456789012:assumed-role/Open/x</Arn></AssumedRoleUser></AssumeRoleResponse>" }, "POST");
    const id = body<{ id: string }>(await call("POST", "ws/integrations/aws/start", {}, t.jordan.cookie)).id;
    const r = await call("POST", `ws/integrations/${id}/connect`, { fields: { roleArn: "arn:aws:iam::123456789012:role/Open", region: "eu-central-1" } }, t.jordan.cookie);
    expect(body<{ error: string }>(r).error).toMatch(/assumed without the external id/);
  });
});
