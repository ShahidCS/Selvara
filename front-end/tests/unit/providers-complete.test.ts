import { describe, expect, it } from "vitest";
import { newKeyPair, type NetRequest, type NetResponse } from "@/server/integrations/net";
import { providerOf, type Config, type SyncOut } from "@/server/integrations/providers";

/* BP-008: a check passes only when at least one item was evaluated and the whole list was read. Each connector's sync against a stand-in
   network that returns nothing, refuses a list, or offers more pages than are read. Synthetic accounts and identifiers only. */
const NOW = 1_800_000_000_000; const KEY = newKeyPair().privateKeyPem; const RECENT = new Date(NOW).toISOString();
const J = (status: number, body: unknown, headers: Record<string, string> = {}): NetResponse => ({ status, headers, text: JSON.stringify(body) });
type Route = [RegExp, NetResponse | ((url: string, i?: NetRequest) => NetResponse)];
/** Runs one sync; the first matching route answers, anything else is 404. */
async function sync(id: string, cfg: Config, routes: Route[]): Promise<SyncOut> {
  const net = async (url: string, i?: NetRequest) => { const r = routes.find(([re]) => re.test(url)); return !r ? J(404, {}) : typeof r[1] === "function" ? r[1](url, i) : r[1]; };
  return providerOf(id)!.sync({ net, now: NOW, secret: (s) => s, env: {
    github: { appId: "1", privateKey: KEY, slug: "s", clientId: "c", clientSecret: "x" }, aws: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "x", principalArn: "arn:aws:iam::111122223333:user/selvara" },
    entra: { clientId: "c", clientSecret: "x" }, google: { clientEmail: "reader@selvara-test.iam.example", privateKey: KEY, clientId: "1", oauthClientId: "o", oauthClientSecret: "x" } } }, cfg);
}
const of = (o: SyncOut, key: string) => o.checks.find((x) => x.key === key)!;
const results = (o: SyncOut, ...keys: string[]) => keys.map((k) => of(o, k).result);
const NOTHING = "The provider returned nothing to check, so this cannot pass.";

describe("Okta", () => {
  const users = [{ id: "u1", status: "ACTIVE", lastLogin: RECENT, profile: { email: "jordan@acme.example" } }];
  const okta = (o: { users?: unknown[]; admins?: Route[1]; factors?: unknown; link?: string } = {}) => sync("okta", { domain: "acme.okta.com", clientId: "0oa1b2c3d4", kid: "k", privateKey: KEY }, [
    [/oauth2\/v1\/token/, J(200, { access_token: "t" })], [/api\/v1\/users\?/, J(200, o.users ?? users, o.link ? { link: `<${o.link}>; rel="next"` } : {})],
    [/iam\/assignees/, o.admins ?? J(200, { value: [{ id: "u1" }] })], [/\/factors/, J(200, o.factors ?? [{ status: "ACTIVE" }])], [/api\/v1\/apps/, J(200, [])]]);
  const KEYS = ["okta-mfa", "okta-admin-mfa", "okta-inactive"];
  it("passes on a whole list", async () => { const o = await okta(); expect(results(o, ...KEYS)).toEqual(["Pass", "Pass", "Pass"]); expect(o.accountsPartial).toBe(false); });
  it("no accounts: nothing passes", async () => { const o = await okta({ users: [] }); expect(results(o, ...KEYS)).toEqual(["Needs data", "Needs data", "Needs data"]); expect(of(o, "okta-inactive")).toMatchObject({ note: NOTHING, items: [] }); });
  it("a refused administrator list needs data and says why", async () => {
    const o = await okta({ admins: J(403, {}) }); expect(results(o, ...KEYS)).toEqual(["Pass", "Needs data", "Pass"]); expect(of(o, "okta-admin-mfa").note).toMatch(/^The list of administrators could not be read/);
  });
  it("an administrator list with no one, or read in part, needs data; a failure found still fails", async () => {
    expect(results(await okta({ admins: J(200, { value: [] }) }), "okta-admin-mfa")).toEqual(["Needs data"]);
    const more = J(200, { value: [{ id: "u1" }], _links: { next: { href: "https://acme.okta.com/api/v1/iam/assignees/users?after=x" } } });
    expect(results(await okta({ admins: more }), "okta-admin-mfa")).toEqual(["Needs data"]);
    expect(results(await okta({ admins: more, factors: [] }), "okta-admin-mfa")).toEqual(["Fail"]);
    expect(results(await okta({ admins: J(200, { value: [{ id: "u1" }], _links: { next: { href: "https://elsewhere.example/x" } } }) }), "okta-admin-mfa")).toEqual(["Needs data"]);
  });
  it("users read in part: nothing passes, also when the next page is on another host", async () => {
    for (const link of ["https://acme.okta.com/api/v1/users?after=x", "https://elsewhere.example/users?after=x"]) { const o = await okta({ link }); expect(results(o, ...KEYS)).toEqual(["Needs data", "Needs data", "Needs data"]); expect(o.accountsPartial).toBe(true); }
  });
});

describe("Microsoft Entra ID", () => {
  const G = "https://graph.microsoft.com/v1.0"; const list = (value: unknown[], next?: string) => J(200, { value, ...(next ? { "@odata.nextLink": next } : {}) });
  const entra = (o: { users?: NetResponse; reg?: NetResponse; roles?: NetResponse; members?: NetResponse; ca?: NetResponse } = {}) => sync("entra", { tenantId: "11111111-2222-3333-4444-555555555555" }, [
    [/login\.microsoftonline/, J(200, { access_token: "t" })], [/v1\.0\/users/, o.users ?? list([{ id: "e1", displayName: "Casey Morgan", mail: "casey@acme.example", userPrincipalName: "casey@acme.example", accountEnabled: true }])],
    [/userRegistrationDetails/, o.reg ?? list([{ id: "e1", isMfaRegistered: true, isAdmin: true }])], [/directoryRoles\/r\d+\/members/, o.members ?? list([{ id: "e1" }])], [/directoryRoles/, o.roles ?? list([{ id: "r1" }])],
    [/conditionalAccess/, o.ca ?? list([{ displayName: "MFA", state: "enabled", grantControls: { builtInControls: ["mfa"] } }])], [/servicePrincipals/, list([])]]);
  const KEYS = ["entra-mfa", "entra-admin-mfa"];
  it("passes on whole lists; no users: nothing passes", async () => {
    expect(results(await entra(), ...KEYS, "entra-ca-mfa")).toEqual(["Pass", "Pass", "Pass"]);
    expect(results(await entra({ users: list([]) }), ...KEYS)).toEqual(["Needs data", "Needs data"]);
  });
  it("more users or registrations than were read: nothing passes", async () => {
    const o = await entra({ users: list([{ id: "e1", displayName: "Casey Morgan", mail: "casey@acme.example", userPrincipalName: "c", accountEnabled: true }], `${G}/users?next`) });
    expect(results(o, ...KEYS)).toEqual(["Needs data", "Needs data"]); expect(o.accountsPartial).toBe(true);
    expect(results(await entra({ reg: list([{ id: "e1", isMfaRegistered: true, isAdmin: true }], `${G}/reports/authenticationMethods/userRegistrationDetails?next`) }), ...KEYS)).toEqual(["Needs data", "Needs data"]);
  });
  it("refused or partly read administrator roles: the administrators' check needs data", async () => {
    for (const o of [{ roles: J(403, {}) }, { members: J(403, {}) }, { members: list([{ id: "e1" }], `${G}/directoryRoles/r1/members?next`) }, { roles: list(Array.from({ length: 41 }, (_, i) => ({ id: `r${i}` }))) }])
      expect(results(await entra(o), ...KEYS)).toEqual(["Pass", "Needs data"]);
  });
  it("no MFA policy among policies read in part is not a failure found", async () => { expect(results(await entra({ ca: list([], `${G}/identity/conditionalAccess/policies?next`) }), "entra-ca-mfa")).toEqual(["Needs data"]); });
});

describe("Google Workspace", () => {
  const google = (users: unknown[], next?: string) => sync("google", { adminEmail: "reader@acme.example" }, [[/oauth2\.googleapis/, J(200, { access_token: "t" })], [/directory\/v1\/users/, J(200, { users, nextPageToken: next })]]);
  const u = { primaryEmail: "jordan@acme.example", isEnrolledIn2Sv: true, isAdmin: true, lastLoginTime: RECENT }; const KEYS = ["google-mfa", "google-admin-mfa", "google-inactive"];
  it("whole, empty and partly read lists", async () => {
    expect(results(await google([u]), ...KEYS)).toEqual(["Pass", "Pass", "Pass"]);
    expect(results(await google([]), ...KEYS)).toEqual(["Needs data", "Needs data", "Needs data"]);
    const o = await google([u], "more"); expect(results(o, ...KEYS)).toEqual(["Needs data", "Needs data", "Needs data"]); expect(o.accountsPartial).toBe(true);
    expect(results(await google([{ ...u, isEnrolledIn2Sv: false }], "more"), "google-mfa")).toEqual(["Fail"]);
  });
});

describe("AWS", () => {
  it("no IAM users: the user and key checks need data", async () => {
    const HEAD = "user,password_enabled,mfa_active,access_key_1_active,access_key_1_last_rotated,access_key_2_active,access_key_2_last_rotated,password_last_used"; const X = (text: string): NetResponse => ({ status: 200, headers: {}, text });
    const aws = (rows: string[]) => sync("aws", { roleArn: "arn:aws:iam::123456789012:role/SelvaraAudit", region: "eu-central-1", externalId: "selvara-x" }, [
      [/sts\.amazonaws/, X("<AccessKeyId>A</AccessKeyId><SecretAccessKey>s</SecretAccessKey><SessionToken>t</SessionToken><Arn>arn:aws:sts::123456789012:assumed-role/a/b</Arn>")],
      [/iam\.amazonaws/, (_u, i) => X(String(i?.body).includes("GetCredentialReport") ? `<Content>${Buffer.from([HEAD, "<root_account>,not_supported,true,false,N/A,false,N/A,no_information", ...rows].join("\n")).toString("base64")}</Content>` : "<ok/>")]]);
    expect(results(await aws([]), "aws-user-mfa", "aws-key-age")).toEqual(["Needs data", "Needs data"]);
    expect(results(await aws([`ops-user,true,true,true,${RECENT},false,N/A,${RECENT}`]), "aws-user-mfa", "aws-key-age")).toEqual(["Pass", "Pass"]);
    // users exist, but none has a console password or an active key: nothing was evaluated
    expect(results(await aws(["role-only,false,false,false,N/A,false,N/A,N/A"]), "aws-user-mfa", "aws-key-age")).toEqual(["Needs data", "Needs data"]);
  });
});

describe("GitHub", () => {
  const github = (repos: unknown[], alerts: unknown[] = []) => sync("github", { installationId: "7" }, [[/access_tokens$/, J(201, { token: "t" })], [/app\/installations\/7$/, J(200, { account: { login: "acme-test", type: "Organization" }, permissions: {} })],
    [/installation\/repositories/, J(200, { repositories: repos })], [/dependabot/, J(200, alerts)], [/secret-scanning/, J(200, [])], [/members/, J(200, [])], [/protection$/, J(200, {})]]);
  const KEYS = ["gh-branch", "gh-vuln-sla", "gh-secrets"]; const repo = { name: "api", default_branch: "main", archived: false, owner: { login: "acme-test" } };
  it("no active repositories, or no members: nothing passes; an alert found still fails", async () => {
    expect(results(await github([repo]), ...KEYS, "gh-members-2fa")).toEqual(["Pass", "Pass", "Pass", "Needs data"]);
    expect(results(await github([]), ...KEYS)).toEqual(["Needs data", "Needs data", "Needs data"]);
    expect(results(await github([{ ...repo, archived: true }], [{ number: 1, created_at: "2020-01-01T00:00:00Z", repository: { name: "api" } }]), ...KEYS)).toEqual(["Needs data", "Fail", "Needs data"]);
  });
});
