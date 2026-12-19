import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { pstoreOf } from "@/server/closure";
import type { Account } from "@/server/billing";
import { ApiServer, settle } from "./apiServer";

/* SSO phase S1: verified email domains in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts), with a DNS stand-in. On Starter the tab says the plan does not include it; on Professional the Company Owner adds a
   domain, sees the TXT record to publish, is told when it is not there yet, and verifies it once it is; a second admin sees it and cannot
   change it. tests/unit/ssoDomains.test.ts covers every rule. Synthetic people, company and domains only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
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
async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
  return { page, errors, close: () => ctx.close() };
}

test("SSO S1: the Company Owner verifies the company's email domain by its DNS record", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const dns = new Map<string, string[][]>();
  api.d.txt = async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // the first admin is the Company Owner
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  await account(api, "Starter");

  const j = await as(browser, api, jordan.cookie, "/ws/team/sso");
  await expect(j.page.getByRole("tab", { name: "Single sign-on" })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(j.page.getByText("Single sign-on is not in your plan")).toBeVisible({ timeout: 30_000 });

  await account(api, "Professional");
  await j.page.reload(); await settle(j.page); await push(j.page, "/ws/team/sso");
  const table = j.page.getByRole("table", { name: "Verified domains" });
  await expect(j.page.getByText("No domains yet. Add your company's email domain below.")).toBeVisible({ timeout: 30_000 });
  await j.page.getByLabel("Email domain").fill("gmail.com");
  await expect(j.page.getByText("gmail.com is a public email provider, not your company's own domain.")).toBeVisible(); // checked as typed
  await j.page.getByLabel("Email domain").fill("northwind.example");
  await j.page.getByRole("button", { name: "Add domain" }).click();
  await expect(table.getByText("Waiting for the record")).toBeVisible({ timeout: 30_000 });
  await expect(table.getByText("_selvara-challenge.northwind.example")).toBeVisible();
  const value = api.dir.domainRows[0].challenge;
  await expect(table.getByText(`selvara-domain-verification=${value}`)).toBeVisible();

  // not published yet: told so, nothing changes
  await table.getByRole("button", { name: "Actions for northwind.example" }).click();
  await j.page.getByRole("menuitem", { name: "Verify northwind.example" }).click();
  await expect(j.page.getByText(/No matching TXT record at _selvara-challenge\.northwind\.example yet/)).toBeVisible({ timeout: 30_000 });
  // published: verified
  dns.set("_selvara-challenge.northwind.example", [[`selvara-domain-verification=${value}`]]);
  await table.getByRole("button", { name: "Actions for northwind.example" }).click();
  await j.page.getByRole("menuitem", { name: "Verify northwind.example" }).click();
  await expect(table.getByText("Verified", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(api.store.auditLog.filter((x) => x.action.startsWith("team.domain.")).map((x) => `${x.actor}: ${x.action}`)).toEqual(["Jordan Avery: team.domain.added", "Jordan Avery: team.domain.verified"]);
  expect(j.errors).toEqual(["Failed to load resource: the server responded with a status of 409 (Conflict)"]); await j.close(); // the record not found yet

  // another admin sees it and cannot change it
  const c = await as(browser, api, casey.cookie, "/ws/team/sso");
  const ct = c.page.getByRole("table", { name: "Verified domains" });
  await expect(ct.getByText("Verified", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(c.page.getByText("Only the Company Owner, or an admin they asked to manage settings, changes domains.")).toBeVisible();
  await expect(c.page.getByLabel("Email domain")).toHaveCount(0);
  await ct.getByRole("button", { name: "Actions for northwind.example" }).click();
  await expect(c.page.getByRole("menuitem", { name: "Remove northwind.example" })).toBeDisabled();
  expect(c.errors).toEqual([]); await c.close();
});
