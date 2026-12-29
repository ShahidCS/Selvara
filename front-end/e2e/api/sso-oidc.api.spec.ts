import { enterEmail } from "../helpers";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { pstoreOf } from "@/server/closure";
import type { Account } from "@/server/billing";
import type { OidcFetch } from "@/server/sso/oidc";
import { jwtRS256, newKeyPair } from "@/server/integrations/net";
import { withSetting } from "@/lib/governance";
import { ApiServer, PW as PASSWORD, settle } from "./apiServer";

/* SSO phase S2b: OpenID Connect single sign-on in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). A fake identity provider answers the server (discovery, keys, token endpoint, real RS256 ID tokens), and
   the browser's visit to it is answered with the redirect back to /sso/callback. The Company Owner sets up the connection, tests it and turns
   it on; a member then signs in with "Use single sign-on" and Selvara's second step. tests/unit/sso.test.ts covers every rule. Synthetic
   people, company, hosts and secrets only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const ISSUER = "https://idp.example.test/northwind"; const CLIENT = "selvara-e2e"; const SECRET = "synthetic-e2e-client-secret-0042";
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

/** The identity provider: the server's side (fetch) and the browser's side (the authorize page signs the person in and sends them back). */
function fakeIdp(claimsFor: () => Record<string, unknown>) {
  const keys = newKeyPair(); const grants = new Map<string, { challenge: string; nonce: string; redirect: string }>();
  const fetch: OidcFetch = async (raw, init) => {
    const u = new URL(raw); const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (u.pathname === "/northwind/.well-known/openid-configuration") return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/keys`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"] });
    if (u.pathname === "/northwind/keys") return json({ keys: [keys.jwk] });
    if (u.pathname === "/northwind/token") {
      const b = new URLSearchParams(String(init.body)); const g = grants.get(b.get("code") ?? ""); grants.delete(b.get("code") ?? "");
      if (!g || b.get("client_secret") !== SECRET || createHash("sha256").update(b.get("code_verifier") ?? "").digest("base64url") !== g.challenge) return json({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      return json({ access_token: "synthetic", token_type: "Bearer", id_token: jwtRS256({ iss: ISSUER, aud: CLIENT, iat: now, exp: now + 300, nonce: g.nonce, ...claimsFor() }, keys.privateKeyPem, keys.kid) });
    }
    return json({ error: "not found" }, 404);
  };
  const browser = async (page: Page) => page.route("https://idp.example.test/**", async (route) => {
    const u = new URL(route.request().url()); const code = randomUUID();
    grants.set(code, { challenge: u.searchParams.get("code_challenge")!, nonce: u.searchParams.get("nonce")!, redirect: u.searchParams.get("redirect_uri")! });
    await route.fulfill({ status: 302, headers: { location: `${u.searchParams.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(u.searchParams.get("state")!)}` } });
  });
  return { fetch, browser };
}
async function account(api: ApiServer, plan: string) {
  await pstoreOf(api.d).tx({ id: null, name: "test", ip: "test" }, Date.now(), async (t) => {
    const acc = { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan, cycle: "Monthly", currency: "USD", country: "US",
      contact: { name: "Accounts Team", email: "accounts@northwind.example" }, address: "1 Test Street", method: "Invoice and bank transfer",
      status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: Date.now() } satisfies Account;
    const cur = await t.get<Account>("billing-account", api.company);
    if (cur) await t.update("billing-account", api.company, acc, cur.version); else await t.insert("billing-account", api.company, api.company, acc);
  });
}
async function open(browser: Browser, api: ApiServer, cookie: string, idp: ReturnType<typeof fakeIdp>) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await idp.browser(page);
  return { page, errors, close: () => ctx.close() };
}

test("SSO S2b and S3: the Company Owner sets up OpenID Connect, tests it, turns it on and names a break-glass admin; a member signs in through it, and once it is required not with a password", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!);
  let who: Record<string, unknown> = {};
  const idp = fakeIdp(() => who); api.d.ssoFetch = idp.fetch;
  const dns = new Map<string, string[][]>();
  api.d.txt = async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // the Company Owner
  const riley = await api.member("riley@northwind.example", "analyst", "Riley Chen");
  await account(api, "Professional");
  const dom = (await api.call("POST", "team/domains", { domain: "northwind.example" }, jordan.cookie)).body as { id: string; host: string; value: string };
  dns.set(dom.host, [[dom.value]]); expect((await api.call("POST", `team/domains/${dom.id}/verify`, {}, jordan.cookie)).status).toBe(200);

  // the owner: set up, test (signing in at the provider), turn on
  const j = await open(browser, api, jordan.cookie, idp);
  await j.page.goto("/ws/work"); await settle(j.page);
  await expect(j.page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await push(j.page, "/ws/team/sso");
  await expect(j.page.getByText("Single sign-on connection")).toBeVisible({ timeout: 30_000 });
  await expect(j.page.getByText(`${baseURL}/sso/callback`)).toBeVisible();
  await j.page.getByRole("button", { name: "Set up connection" }).click();
  await j.page.getByLabel("Issuer").fill(ISSUER); await j.page.getByLabel("Client id").fill(CLIENT); await j.page.getByLabel("Client secret").fill(SECRET);
  await j.page.getByRole("button", { name: "Save connection" }).click();
  await expect(j.page.getByText("Not tested", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(j.page.getByText("Saved, ending …0042")).toBeVisible();
  await expect(j.page.getByRole("button", { name: "Turn on single sign-on" })).toBeDisabled();
  who = { sub: "00u-jordan", email: "jordan@northwind.example", email_verified: true, name: "Jordan Avery", amr: ["pwd"] };
  await j.page.getByRole("button", { name: "Test connection" }).click();
  await expect(j.page.getByRole("heading", { name: "Single sign-on test" })).toBeVisible({ timeout: 60_000 });
  await expect(j.page.getByText(/Passed: The connection works\./)).toBeVisible();
  expect(new URL(j.page.url()).search).toBe(""); // the code and state left the address at once
  await j.page.getByRole("link", { name: "Back to Single sign-on" }).click();
  await expect(j.page.getByText("Tested, off")).toBeVisible({ timeout: 60_000 });
  await j.page.getByRole("button", { name: "Turn on single sign-on" }).click();
  await expect(j.page.getByText("On", { exact: true })).toBeVisible({ timeout: 30_000 });
  // SSO phase S3: what requiring it needs, and the break-glass admins
  await expect(j.page.getByText("Still needed: A company admin has signed in to Selvara through it")).toBeVisible();
  await j.page.getByRole("checkbox", { name: "Jordan Avery" }).check();
  await j.page.getByRole("button", { name: "Save break-glass admins" }).click();
  await expect(j.page.getByText("Break-glass admins: Jordan Avery")).toBeVisible({ timeout: 30_000 });
  expect(j.errors).toEqual([]); await j.close();

  // a member: "Use single sign-on", the provider, then Selvara's second step. Riley also works in another company
  const contoso = api.dir.addCompany("contoso", "Contoso Test"); api.dir.addMember(contoso, jordan.id, "admin"); api.dir.addMember(contoso, riley.id, "analyst");
  const r = await open(browser, api, "", idp);
  await r.page.goto("/login");
  await expect(r.page.getByLabel("Work email")).toBeVisible({ timeout: 60_000 });
  await enterEmail(r.page, "riley@northwind.example"); // email first: this address's domain signs in through the company's connection
  who = { sub: "00u-riley", email: "riley@northwind.example", email_verified: true, name: "Riley Chen", amr: ["pwd", "mfa"] };
  await r.page.getByRole("button", { name: "Use single sign-on" }).click();
  await expect(r.page.getByRole("heading", { name: "Two-step verification" })).toBeVisible({ timeout: 60_000 });
  await r.page.getByLabel(/code/i).first().fill(await api.code("riley@northwind.example"));
  await r.page.getByRole("button", { name: /Verify|Continue|Sign in/ }).first().click();
  await expect.poll(() => new URL(r.page.url()).pathname, { timeout: 60_000 }).toMatch(/^\/ws\//);
  expect(api.store.auditLog.filter((x) => x.action === "sso.identity.linked").map((x) => x.actor)).toEqual(["Single sign-on"]);
  expect(api.store.auditLog.filter((x) => x.action === "auth.signed_in").at(-1)?.target).toMatch(/through single sign-on and an authenticator code/);
  // entering the other company needs Riley's Selvara password and their own second step first; cancelled, nothing changes
  const askToEnter = async () => {
    await r.page.getByRole("button", { name: /Riley Chen/ }).first().click();
    await r.page.getByRole("menuitemradio", { name: "Contoso Test" }).click();
    const box = r.page.getByRole("dialog", { name: "Confirm it's you" }); await expect(box.getByText(/You signed in with single sign-on/)).toBeVisible({ timeout: 30_000 }); return box;
  };
  await expect(r.page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  // Your account: new recovery codes need the same password and second step, asked once, over the dialog
  await r.page.goto("/auth/security"); await r.page.getByRole("button", { name: "Generate new recovery codes" }).click({ timeout: 60_000 });
  const codes = r.page.getByRole("dialog", { name: "New recovery codes" }); await codes.getByRole("button", { name: "Generate codes" }).click();
  const own = r.page.getByRole("dialog", { name: "Confirm it's you" }); await expect(own.getByText(/This changes how you prove it's you/)).toBeVisible({ timeout: 30_000 });
  await expect(own.getByText(/Never set a Selvara password\? Sign out and choose Forgot password/)).toBeVisible();
  await own.getByLabel("Password").fill(PASSWORD); await own.getByLabel("Authentication code").fill(await api.code("riley@northwind.example")); await own.getByRole("button", { name: "Confirm and continue" }).click();
  await expect(codes.getByRole("list", { name: "New recovery codes" }).getByRole("listitem")).toHaveCount(10, { timeout: 30_000 });
  await codes.getByRole("checkbox", { name: "I have stored my recovery codes" }).check(); await codes.getByRole("button", { name: "Done" }).click(); await expect(codes).toBeHidden();
  let box = await askToEnter(); await expect(box.getByLabel("Password")).toBeVisible(); await expect(box.getByLabel("Authentication code")).toBeVisible();
  await box.getByRole("button", { name: "Cancel" }).click(); await expect(box).toBeHidden();
  expect(api.store.auditLog.some((x) => x.action === "auth.company.switched")).toBe(false);
  box = await askToEnter(); await box.getByLabel("Password").fill(PASSWORD); await box.getByLabel("Authentication code").fill(await api.code("riley@northwind.example"));
  await box.getByRole("button", { name: "Confirm and enter" }).click();
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "auth.company.switched").map((x) => x.tenantId), { timeout: 30_000 }).toEqual([contoso]);
  await r.page.waitForLoadState("domcontentloaded"); await expect(r.page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await r.page.getByRole("button", { name: /Riley Chen/ }).first().click(); await expect(r.page.getByRole("menuitemradio", { name: "Contoso Test" })).toHaveAttribute("aria-checked", "true");
  // the sign-in page asks whether this browser is signed in (it is not); each request to enter, and the one for new codes, was answered with the confirmation first
  const refusal = (n: string) => `Failed to load resource: the server responded with a status of ${n}`;
  expect(r.errors).toEqual([refusal("401 (Unauthorized)"), refusal("403 (Forbidden)"), refusal("403 (Forbidden)"), refusal("403 (Forbidden)")]); await r.close();
  api.dir.memberships = api.dir.memberships.filter((m) => m.tenantId !== contoso);

  // SSO phase S3: once single sign-on is required, the password form says so (the setting is written directly here; its four-eyes route is
  // covered in tests/unit/sso.test.ts)
  const cur = (await api.dir.governanceOf(api.company)).company;
  await api.dir.setGovernance(api.company, "", withSetting(cur, "sso.enforce", "domain", { by: "test", byId: "" }, Date.now()), Date.now(), { at: Date.now(), actor: "test", action: "governance.set", target: "sso.enforce", cat: "Access", space: "ws", ip: "test", tenantId: api.company });
  const p = await open(browser, api, "", idp);
  await p.page.goto("/login");
  await expect(p.page.getByLabel("Work email")).toBeVisible({ timeout: 60_000 });
  await enterEmail(p.page, "riley@northwind.example"); await p.page.getByRole("button", { name: "Use your password instead" }).click(); await p.page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await p.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(p.page.getByText("Your company signs in with single sign-on. Choose Use single sign-on.")).toBeVisible({ timeout: 30_000 });
  await p.close();
});
