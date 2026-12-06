import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { COMMITMENT_SELF_REVIEW_BLOCK, INTEGRATION_DEACTIVATE_BLOCK, INTEGRATION_RESULT_BLOCK } from "@/lib/rulesWs";
import { ApiServer, settle } from "./apiServer";

/* Low findings, batch 1, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts): each screen offers only what the server allows, and says why when it does not. GAP-042 (own access), GAP-058 (own
   import), GAP-026 (a complete engagement), GAP-007 (integration tests), GAP-039 (Owners and MFA resets), GAP-048 (vendor monitoring).
   GAP-080 (MFA withdraw) is covered in tests/unit (admin-group8, lowBatch1). Synthetic people and company only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;

async function company(api: ApiServer) {
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  return { jordan, owen };
}
/** A page signed in as `cookie`, opened on `to` through the app's own navigation (as a click does); console errors are collected. */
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
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
};

test("GAP-042: Access never offers recording or revoking one's own access", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan, owen } = await company(api);
  await ok(api, "POST", "ws/access/grants", { userId: jordan.id, system: "Payroll", level: "Read", reason: "Seen in the payroll admin page" }, owen.cookie);
  await ok(api, "POST", "ws/access/grants", { userId: owen.id, system: "Payroll", level: "Read", reason: "Seen in the payroll admin page" }, jordan.cookie);
  const s = await as(browser, api, jordan.cookie, "/ws/access");
  await expect(s.page.getByRole("button", { name: "Revoke Owen Hart → Payroll" })).toBeVisible({ timeout: 30_000 });
  await expect(s.page.getByRole("button", { name: "Revoke Jordan Avery → Payroll" })).toHaveCount(0); // the viewer's own grant
  await s.page.getByRole("button", { name: "Record existing access" }).click();
  const dlg = s.page.getByRole("dialog", { name: "Record existing access" });
  const person = dlg.getByRole("button", { name: "Person" });
  await expect(person).toHaveText("Owen Hart"); // the default is someone else, never the viewer
  await person.click();
  const people = (await s.page.getByRole("listbox").getByRole("option").allTextContents()).map((x) => x.trim());
  expect(people).toContain("Owen Hart"); expect(people).not.toContain("Jordan Avery");
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-058: Mark reviewed is disabled, with the reason, for the person who imported the commitment", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan, owen } = await company(api);
  await ok(api, "POST", "ws/commitments", { name: "Example customer DPA", detail: "Imported contract" }, jordan.cookie);
  const mine = await as(browser, api, jordan.cookie, "/ws/commitments");
  const b = mine.page.getByRole("button", { name: "Mark Example customer DPA reviewed" });
  await expect(b).toBeDisabled({ timeout: 30_000 }); await expect(b).toHaveAttribute("title", COMMITMENT_SELF_REVIEW_BLOCK);
  expect(mine.errors).toEqual([]); await mine.close();
  const other = await as(browser, api, owen.cookie, "/ws/commitments");
  await expect(other.page.getByRole("button", { name: "Mark Example customer DPA reviewed" })).toBeEnabled({ timeout: 30_000 });
  expect(other.errors).toEqual([]); await other.close();
});

test("GAP-026: a complete engagement's management buttons are disabled with the lock reason", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan } = await company(api);
  const id = String((await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id);
  for (let i = 0; i < 3; i++) await ok(api, "POST", `ws/audits/${id}/advance`, { reason: "Fieldwork and reporting are finished" }, jordan.cookie);
  const s = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  await s.page.getByRole("tab", { name: /Requests/ }).first().click().catch(() => undefined); // the PBC list, when the page has tabs
  const add = s.page.getByRole("button", { name: "Add request" });
  await expect(add).toBeDisabled({ timeout: 30_000 }); await expect(add).toHaveAttribute("title", "This engagement is complete and locked.");
  const freeze = s.page.getByRole("button", { name: "Freeze populations now" });
  if (await freeze.count()) await expect(freeze).toBeDisabled();
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-007: an integration test's Record result and Deactivate are disabled with the server's reasons", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan } = await company(api);
  // what an integration's sync writes (server/ws/integrations.ts): an AT- test, recorded by the integration only
  await api.d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: api.company, ip: "198.51.100.7" }, Date.now(), (t) =>
    t.insert("test", "AT-1", { id: "AT-1", name: "MFA enforced for every user", source: "Okta", controls: [], logic: "Every active user has MFA", result: "Pass", cadence: "Daily", last: "", items: [] }));
  const s = await as(browser, api, jordan.cookie, "/ws/controls/test/AT-1");
  const rec = s.page.getByRole("button", { name: "Record result" }); const off = s.page.getByRole("button", { name: "Deactivate" });
  await expect(rec).toBeDisabled({ timeout: 30_000 }); await expect(rec).toHaveAttribute("title", INTEGRATION_RESULT_BLOCK);
  await expect(off).toBeDisabled(); await expect(off).toHaveAttribute("title", INTEGRATION_DEACTIVATE_BLOCK);
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-039: an Owner sees Reset MFA disabled with the reason; a Company Admin can use it", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan, owen } = await company(api);
  await api.member("ana@northwind.example", "analyst", "Ana Silva");
  const o = await as(browser, api, owen.cookie, "/ws/people");
  const b = o.page.getByRole("button", { name: "Reset MFA for Ana Silva" });
  await expect(b).toBeDisabled({ timeout: 30_000 }); await expect(b).toHaveAttribute("title", "Not permitted: request a member MFA reset requires admin.");
  expect(o.errors).toEqual([]); await o.close();
  const a = await as(browser, api, jordan.cookie, "/ws/people");
  await expect(a.page.getByRole("button", { name: "Reset MFA for Ana Silva" })).toBeEnabled({ timeout: 30_000 });
  expect(a.errors).toEqual([]); await a.close();
});

test("GAP-048: a Critical vendor's page says monitoring is not available yet", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan } = await company(api);
  await ok(api, "POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Critical", data: false }, jordan.cookie);
  const v = ((await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { vendors: { id: string; name: string }[] }).vendors.find((x) => x.name === "Example Vendor Ltd")!;
  const s = await as(browser, api, jordan.cookie, `/ws/vendors/${encodeURIComponent(v.id)}`);
  await expect(s.page.getByText("Not available yet")).toBeVisible({ timeout: 30_000 });
  await expect(s.page.getByText(/continuous monitoring is enabled/i)).toHaveCount(0);
  await expect(s.page.getByText("Annual review + continuous monitoring")).toHaveCount(0);
  expect(s.errors).toEqual([]); await s.close();
});
