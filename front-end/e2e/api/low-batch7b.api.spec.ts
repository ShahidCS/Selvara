import { expect, test, type Browser, type ConsoleMessage } from "@playwright/test";
import { ApiServer, confirmItsYou, settle } from "./apiServer";

/* Low findings, batch 7b, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts). GAP-049: adding a vendor asks whether it processes customer data, and an admin or owner changes it from the vendor's page
   with a reason. GAP-092 (owner decision): a company email domain is verified by a second Company Admin on Reports, and removing one holds the
   schedules sent there. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: import("@playwright/test").Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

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
const log = (api: ApiServer, action: string) => api.store.auditLog.filter((x) => x.action === action).map((x) => `${x.actor}: ${x.target}`);

test("GAP-049: adding a vendor asks whether it processes customer data; an owner changes it from the vendor's page with a reason", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const j = await as(browser, api, jordan.cookie, "/ws/vendors/new");
  await j.page.getByLabel(/^Vendor name/).fill("Example Mail Ltd", { timeout: 30_000 });
  await j.page.getByRole("button", { name: "Add vendor" }).last().click();
  await expect(j.page.locator("#vn-err")).toContainText("Say whether this vendor processes customer data.", { timeout: 30_000 });
  await j.page.getByRole("radio", { name: "Yes" }).check();
  await j.page.getByRole("button", { name: "Add vendor" }).last().click();
  await expect(j.page.getByRole("heading", { level: 1, name: "Example Mail Ltd" })).toBeVisible({ timeout: 30_000 });
  await expect(j.page.getByText("Processes customer or personal data", { exact: true })).toBeVisible();
  const v = ((await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { vendors: { id: string; data: boolean }[] }).vendors[0];
  expect(v.data).toBe(true);
  expect(log(api, "vendor.added")).toEqual(["Jordan Avery: Example Mail Ltd, Medium tier, processes customer data"]);
  expect(j.errors).toEqual([]); await j.close();

  const o = await as(browser, api, owen.cookie, `/ws/vendors/${v.id}`);
  await o.page.getByRole("button", { name: "Change", exact: true }).click({ timeout: 30_000 });
  const dlg = o.page.getByRole("dialog", { name: "Customer data" });
  await dlg.getByLabel(/^Reason/).fill("too short");
  await dlg.getByRole("button", { name: "Record: does not process customer data" }).click();
  await expect(dlg.getByText("Give a reason of at least 10 characters.")).toBeVisible();
  await dlg.getByLabel(/^Reason/).fill("The integration was removed last month");
  await dlg.getByRole("button", { name: "Record: does not process customer data" }).click();
  await expect(o.page.getByText("Recorded as not processing customer data")).toBeVisible({ timeout: 30_000 });
  await expect(o.page.getByText(/^Does not process customer data \(changed by Owen Hart, \d{4}-\d{2}-\d{2}\)$/)).toBeVisible({ timeout: 30_000 });
  expect(log(api, "vendor.data.changed")).toEqual(["Owen Hart: Example Mail Ltd: processes customer data yes → no; reason: The integration was removed last month"]);
  expect(o.errors).toEqual([]); await o.close();
});

test("GAP-092: a Company Admin asks to verify a company domain, a different one approves it on Reports; removing it holds the schedule", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const TITLE = "Verify northwind.example as a company email domain";
  const j = await as(browser, api, jordan.cookie, "/ws/reports");
  await expect(j.page.getByText("No verified domains yet. Until one is verified, every email address counts as outside the company.")).toBeVisible({ timeout: 30_000 });
  await j.page.getByRole("button", { name: "Verify a domain" }).click();
  const ask = j.page.getByRole("dialog", { name: "Verify a company email domain" });
  await ask.getByLabel(/^Domain/).fill("gmail.com");
  await ask.getByRole("button", { name: "Request verification" }).click();
  await expect(ask.getByText("A public mail provider is never a company domain.")).toBeVisible();
  await ask.getByLabel(/^Domain/).fill("northwind.example");
  await ask.getByRole("button", { name: "Request verification" }).click();
  await expect(j.page.getByText("northwind.example needs approval from a different Company Admin")).toBeVisible({ timeout: 30_000 });
  await expect(j.page.getByRole("button", { name: `Approve: ${TITLE}` })).toBeDisabled({ timeout: 30_000 }); // never your own request
  expect(j.errors).toEqual([]); await j.close();

  const c = await as(browser, api, casey.cookie, "/ws/reports");
  await c.page.getByRole("button", { name: `Approve: ${TITLE}` }).click({ timeout: 30_000 });
  await c.page.getByLabel(/^Reason/).fill("Our own mail domain, checked with IT");
  await c.page.getByRole("button", { name: "Confirm approve" }).click();
  await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); // BP-029
  const row = c.page.getByRole("row").filter({ hasText: "northwind.example" });
  await expect(row.getByText("Casey Morgan")).toBeVisible({ timeout: 30_000 }); // Requested by and Approved by are columns of their own
  await expect(row.getByText("Jordan Avery")).toBeVisible();
  expect(log(api, "report.domain.verified")).toEqual(["Casey Morgan: northwind.example (requested by Jordan Avery; approved by Casey Morgan)"]);
  // an internal schedule now saves at once; removing the domain holds it
  expect(((await api.call("POST", "ws/reports/schedules", { name: "Risk register export", freq: "Monthly", detail: "1st", recip: "Board, priya@northwind.example" }, casey.cookie)).body as { pending: boolean }).pending).toBe(false);
  await c.page.reload(); await settle(c.page);
  await c.page.getByRole("button", { name: "Remove northwind.example" }).click({ timeout: 60_000 });
  const rm = c.page.getByRole("dialog", { name: "Remove company domain" });
  await rm.getByLabel(/^Reason/).fill("We moved our mail to a new domain");
  await rm.getByRole("button", { name: "Remove domain" }).click();
  await expect(c.page.getByText("northwind.example removed; 1 schedule is held until scheduled again")).toBeVisible({ timeout: 30_000 });
  await expect(c.page.getByText("Held: priya@northwind.example is not on a verified company domain. Not sent until it is scheduled again.")).toBeVisible({ timeout: 30_000 });
  expect(log(api, "report.domain.removed")).toEqual(["Casey Morgan: northwind.example; reason: We moved our mail to a new domain; held until scheduled again: Risk register export"]);
  expect(c.errors).toEqual([]); await c.close();
});
