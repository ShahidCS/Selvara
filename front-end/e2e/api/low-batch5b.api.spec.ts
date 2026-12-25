import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { giveFile } from "../../tests/unit/evidenceFixtures";

/* Low findings, batch 5b, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts). GAP-006: Run now stamps when a test was last evaluated and never when its result was recorded. GAP-044: confirming a
   heavier EU AI Act class sends an Approved system back to In review, and the screen says so. GAP-018: a policy's acknowledgement count
   leaves out the roles that cannot acknowledge. Synthetic people and company only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;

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
/** A member who never signs in here (an external auditor, a vendor contact, a viewer): only in the company's directory. */
async function bystander(api: ApiServer, email: string, role: string, person: string) {
  const id = await api.auth.createUser(email, "Lantern-orbit-Quince-71", person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.addMember(api.company, id, role);
}
const dd = (page: Page, label: string) => page.locator("dl.meta-grid dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");

test("GAP-006: Run now stamps Last evaluated and leaves Result recorded alone", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const lee = await api.member("lee@northwind.example", "analyst", "Lee Park");
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: casey.id }, jordan.cookie);
  const id = String((await ok(api, "POST", "ws/tests", { name: "Board minutes check", control: "GOV-1", source: "Manual" }, jordan.cookie)).id);
  // phase 4c: a Pass names accepted evidence linked to the control, accepted by someone other than the tester
  const ev = String((await ok(api, "POST", "ws/evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] }, jordan.cookie)).id);
  giveFile(api.d.ws!, ev); // BP-016: only evidence with a file is accepted
  await ok(api, "POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, casey.cookie);
  await ok(api, "POST", `ws/tests/${id}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, lee.cookie);
  const s = await as(browser, api, lee.cookie, `/ws/controls/test/${id}`);
  await expect(dd(s.page, "Last evaluated")).toHaveText("Not since the result", { timeout: 30_000 });
  const recorded = await dd(s.page, "Result recorded").textContent();
  expect(recorded).toBeTruthy();
  await s.page.getByRole("button", { name: "Run now" }).click();
  await expect(s.page.getByText(`Re-evaluated ${id} from its latest result`)).toBeVisible({ timeout: 30_000 });
  await expect(dd(s.page, "Last evaluated").locator("time")).toBeVisible({ timeout: 30_000 });
  await expect(dd(s.page, "Result recorded")).toHaveText(recorded!);
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-044: confirming a heavier class sends an Approved AI system back to In review, and says so", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const id = String((await ok(api, "POST", "ws/ai/systems", { name: "Support chatbot", ownerId: owen.id, tier: "Medium" }, jordan.cookie)).id);
  const q = { area: "Employment & worker management", role: "Deployer" };
  await ok(api, "POST", `ws/ai/systems/${id}/eu-classification`, { ...q, transparency: true }, jordan.cookie);
  await ok(api, "POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, casey.cookie);
  await ok(api, "POST", `ws/ai/systems/${id}/review`, {}, casey.cookie);
  await ok(api, "POST", `ws/ai/systems/${id}/eu-classification`, { ...q, high: true }, jordan.cookie);
  const s = await as(browser, api, casey.cookie, `/ws/ai/${id}`);
  await expect(s.page.getByText("Approved", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await s.page.getByRole("tab", { name: "EU AI Act" }).click();
  await s.page.getByRole("button", { name: "Confirm classification" }).click();
  await expect(s.page.getByText("Classification confirmed. It is back in review: the class High-risk asks more than Limited risk.")).toBeVisible({ timeout: 30_000 });
  await expect(s.page.getByText("In review", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  const sys = ((await api.call("GET", "ws/data/ai", {}, casey.cookie)).body as { systems: { id: string; status: string; euClass: string }[] }).systems.find((x) => x.id === id)!;
  expect(sys).toMatchObject({ status: "In review", euClass: "High-risk" });
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-018: a policy's acknowledgement count leaves out auditors, vendor contacts and viewers", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  await api.member("lee@northwind.example", "analyst", "Lee Park");
  await bystander(api, "alex@audit.example", "auditor", "Alex Reed");
  await bystander(api, "val@vendor.example", "vendor", "Val Ortiz");
  await bystander(api, "vic@northwind.example", "viewer", "Vic Lane");
  const id = String((await ok(api, "POST", "ws/policies", { name: "Acceptable use", body: "Use company systems for work.", cycle: 12 }, jordan.cookie)).id);
  await ok(api, "POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie);
  const r = await ok(api, "POST", `ws/policies/${id}/review`, {}, owen.cookie);
  await ok(api, "POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, owen.cookie);
  await ok(api, "POST", `ws/policies/${id}/publish`, { hash: r.hash }, owen.cookie);
  const s = await as(browser, api, jordan.cookie, `/ws/policies/${id}`);
  await expect(s.page.getByText("0 / 3 accepted")).toBeVisible({ timeout: 30_000 }); // the admin, the owner and the analyst; before GAP-018, 0 / 6
  await expect(s.page.getByText("Members who acknowledged v1.0, of those whose role acknowledges (not auditors, vendors or viewers)")).toBeVisible();
  expect(s.errors).toEqual([]); await s.close();
});
