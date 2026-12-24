import { enterEmail } from "../helpers";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { pstoreOf } from "@/server/closure";
import type { Account } from "@/server/billing";
import { MemorySaml } from "@/server/memory";
import { ApiServer, settle } from "./apiServer";

/* SSO phase S2: SAML single sign-on in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts). MemorySaml stands in for Supabase Auth; the browser's visit to the identity provider is answered with Supabase's
   redirect back to /sso/callback with a code. The Company Owner pastes the metadata, sees the addresses for the identity provider, tests the
   connection and turns it on; a member then signs in with "Use single sign-on" and Selvara's second step. tests/unit/sso-saml.test.ts covers
   every rule. Synthetic people, company, hosts and a synthetic self-signed certificate (no private key kept). */
const DEV_ONLY = /_clientMiddlewareManifest/;
const CERT = "MIIDHzCCAgegAwIBAgIUSjUNruGsR+Ds15aEH/EEsAN6Fg8wDQYJKoZIhvcNAQELBQAwHzEdMBsGA1UEAwwUaWRwLmFjbWUtc3NvLmV4YW1wbGUwHhcNMjYxMjE5MTU0NzU0WhcNMjcwMjA0MTU0NzU0WjAfMR0wGwYDVQQDDBRpZHAuYWNtZS1zc28uZXhhbXBsZTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBALVzqGZvXBLD3iZG4oZtHERp51NLmhmPrFooBbO1eabiSu17IZJfHxlzhrKXxPDb364yRoB6HyTba99usB3X/0/rEICa36uVT+LuGlbuJhOZ8RbyPM7jpUlmp/d63shveaHeLHKFfjT7ORjxL7nb1FR3lVxU6zeVcsmoy+NZO6Urtx/EEEHfXjsFt+oBNwoW/ZtlSiGiXD3MKLv4IVuiHq9QViDaKVt96qpBNFZVo3a+PqBaXLB5D1ZKQnvSkO6LWAiQ8Alloo5ksh4fyQZfCzB7ahH+oosPMOq01TxebVUIyY7J3bJzYA9fnjRSU3Ujj3NVNjHR+wGu9lWTiMIPj8cCAwEAAaNTMFEwHQYDVR0OBBYEFMjWh+12RFSGAEM6dw/e23UZGZ+lMB8GA1UdIwQYMBaAFMjWh+12RFSGAEM6dw/e23UZGZ+lMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAHWaELam0VZ7kNIKu4ehpKlrLASvnvmux7iPPdJSc6UJbrj2Kb4s3i4cyjqtUqFNE7JW9B2hcjdK1JapCIf519AWc7d5YO3GD57Zc1vqHLODhUlaGAYS1P3rKAaC2nWvZJupGyaf87L+LdHdSjnq+9HLWvqX4rsOuHTn1E1LEfNOKkTOXLxwXYmNFMOBESlkv7UH+7B27b0xCJRHUuh31ZkgLpI9sLq+VjE8KAsrNwrA1IQo7rBN1jNFtdFyQGzsK9RoW5tp4o/hY62y7vDqgjKODuqrbE1v5rN4i0shcU1f2Iwy9tbjqdDbGGJbg3DoRCiYWRD71Nnyx43qNul5x/U=";
const ENTITY = "https://idp.northwind.example/saml";
const METADATA = `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${ENTITY}"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${CERT}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor><md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.saml.test/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

async function account(api: ApiServer, plan: string) {
  await pstoreOf(api.d).tx({ id: null, name: "test", ip: "test" }, Date.now(), async (t) => {
    const acc = { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan, cycle: "Monthly", currency: "USD", country: "US",
      contact: { name: "Accounts Team", email: "accounts@northwind.example" }, address: "1 Test Street", method: "Invoice and bank transfer",
      status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: Date.now() } satisfies Account;
    const cur = await t.get<Account>("billing-account", api.company);
    if (cur) await t.update("billing-account", api.company, acc, cur.version); else await t.insert("billing-account", api.company, api.company, acc);
  });
}
/** A browser whose visit to the identity provider signs `who()` in and comes back to Selvara as Supabase would (a code, no state). */
async function open(browser: Browser, api: ApiServer, cookie: string, saml: MemorySaml, who: () => Parameters<MemorySaml["answer"]>[1], origin: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.route("https://idp.saml.test/**", (route) => route.fulfill({ status: 302, headers: { location: `${origin}/sso/callback${saml.answer(route.request().url(), who())}` } }));
  return { page, errors, close: () => ctx.close() };
}

test("SSO S2: the Company Owner sets up SAML from the identity provider's metadata, tests it and turns it on; a member signs in through it", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!); const saml = new MemorySaml(); api.d.saml = saml;
  let who: Parameters<MemorySaml["answer"]>[1] = { sub: "", email: "" };
  const dns = new Map<string, string[][]>();
  api.d.txt = async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // the Company Owner
  await api.member("riley@northwind.example", "analyst", "Riley Chen");
  await account(api, "Professional");
  const dom = (await api.call("POST", "team/domains", { domain: "northwind.example" }, jordan.cookie)).body as { id: string; host: string; value: string };
  dns.set(dom.host, [[dom.value]]); expect((await api.call("POST", `team/domains/${dom.id}/verify`, {}, jordan.cookie)).status).toBe(200);

  const j = await open(browser, api, jordan.cookie, saml, () => who, baseURL!);
  await j.page.goto("/ws/work"); await settle(j.page);
  await expect(j.page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await push(j.page, "/ws/team/sso");
  await expect(j.page.getByText("Single sign-on connection")).toBeVisible({ timeout: 30_000 });
  await j.page.getByRole("button", { name: "Set up connection" }).click();
  await expect(j.page.getByRole("radio", { name: "SAML 2.0" })).toHaveAttribute("aria-checked", "true");
  await j.page.getByLabel("Or the metadata XML").fill(METADATA);
  await j.page.getByRole("button", { name: "Save connection" }).click();
  await expect(j.page.getByText("Not tested", { exact: true })).toBeVisible({ timeout: 30_000 });
  const [providerId] = [...saml.providers.keys()];
  await expect(j.page.getByText(`https://auth.example.test/auth/v1/sso/${providerId}/saml/acs`)).toBeVisible();
  await expect(j.page.getByText(`https://auth.example.test/auth/v1/sso/${providerId}/saml/metadata`)).toBeVisible();
  await expect(j.page.getByText(/\(idp\.acme-sso\.example\)/)).toBeVisible(); // the signing certificate
  who = { sub: "saml-jordan", email: "jordan@northwind.example", name: "Jordan Avery" };
  await j.page.getByRole("button", { name: "Test connection" }).click();
  await expect(j.page.getByRole("heading", { name: "Single sign-on test" })).toBeVisible({ timeout: 60_000 });
  await expect(j.page.getByText(/Passed: The connection works\./)).toBeVisible();
  expect(new URL(j.page.url()).search).toBe("");
  await j.page.getByRole("link", { name: "Back to Single sign-on" }).click();
  await expect(j.page.getByText("Tested, off")).toBeVisible({ timeout: 60_000 });
  await j.page.getByRole("button", { name: "Turn on single sign-on" }).click();
  await expect(j.page.getByText("On", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(j.errors).toEqual([]); await j.close();

  const r = await open(browser, api, "", saml, () => who, baseURL!);
  await r.page.goto("/login");
  await expect(r.page.getByLabel("Work email")).toBeVisible({ timeout: 60_000 });
  await enterEmail(r.page, "riley@northwind.example"); // email first: this address's domain signs in through the company's connection
  who = { sub: "saml-riley", email: "riley@northwind.example", name: "Riley Chen" };
  await r.page.getByRole("button", { name: "Use single sign-on" }).click();
  await expect(r.page.getByRole("heading", { name: "Two-step verification" })).toBeVisible({ timeout: 60_000 });
  await r.page.getByLabel(/code/i).first().fill(await api.code("riley@northwind.example"));
  await r.page.getByRole("button", { name: /Verify|Continue|Sign in/ }).first().click();
  await expect.poll(() => new URL(r.page.url()).pathname, { timeout: 60_000 }).toMatch(/^\/ws\//);
  expect(api.store.auditLog.filter((x) => x.action === "sso.identity.linked")).toHaveLength(1);
  expect(api.store.auditLog.filter((x) => x.action === "auth.signed_in").at(-1)?.target).toMatch(/through single sign-on and an authenticator code/);
  expect(saml.deleted).toHaveLength(2); // Supabase's accounts for the test and the sign-in
  expect(r.errors).toEqual(["Failed to load resource: the server responded with a status of 401 (Unauthorized)"]); await r.close();
});
