import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, confirmItsYou, settle } from "./apiServer";

/* Low findings, batch 9c (owner decision 13), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). GAP-064: a company admin requests a trusted office network on Team & Rules, Sign-in protection; a
   different company admin approves it under Requests; then it is trusted, and removing it is immediate. tests/unit/lowBatch9c.test.ts covers
   the sign-in guard. Synthetic people and documentation-range addresses only. */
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
const NET = "203.0.113.0/24"; const TITLE = `Trust office network ${NET} (Head office)`;
const actions = (api: ApiServer, prefix: string) => api.store.auditLog.filter((x) => x.action.startsWith(prefix)).map((x) => `${x.actor}: ${x.action}: ${x.target}`);

test("GAP-064: one company admin requests a trusted network, a different admin approves it, and removing it is immediate", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");

  // Jordan asks; nothing is trusted yet
  const j = await as(browser, api, jordan.cookie, "/ws/team/signin");
  const nets = j.page.getByRole("table", { name: "Trusted office networks" });
  await expect(j.page.getByText("No trusted networks. Nothing is exempt from the network block.")).toBeVisible({ timeout: 30_000 });
  await j.page.getByRole("textbox", { name: "Office", exact: true }).fill("Head office"); await j.page.getByLabel("Address or /24 network").fill("203.0.113.5/24");
  await expect(j.page.getByText("Enter one address (203.0.113.7) or one /24 network (203.0.113.0/24).")).toBeVisible(); // checked as typed
  await j.page.getByLabel("Address or /24 network").fill(NET);
  await j.page.getByRole("button", { name: "Request", exact: true }).click();
  await expect(nets.getByText("Awaiting approval")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => actions(api, "approval.team-network.requested").length).toBe(1);
  await nets.getByRole("button", { name: `Actions for ${NET} (Head office)` }).click();
  await expect(j.page.getByRole("menuitem", { name: `Remove ${NET}` })).toBeDisabled(); // not trusted yet: decided under Requests
  await j.page.keyboard.press("Escape");
  expect(j.errors).toEqual([]); await j.close();

  // Casey approves it under Requests, with a reason
  const c = await as(browser, api, casey.cookie, "/ws/team/requests");
  await c.page.getByRole("button", { name: `More actions for ${TITLE}` }).click({ timeout: 30_000 });
  await c.page.getByRole("menuitem", { name: `Approve: ${TITLE}` }).click();
  await c.page.getByLabel(/^Reason/).fill("Our head office range");
  await c.page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
  await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); // BP-029
  await expect.poll(() => actions(api, "team.network.")).toEqual([`Casey Morgan: team.network.trusted: ${NET} (Head office); requested by Jordan Avery, approved by Casey Morgan`]);

  // now trusted; Casey removes it, at once
  await push(c.page, "/ws/team/signin");
  const table = c.page.getByRole("table", { name: "Trusted office networks" });
  await expect(table.getByText("Trusted", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(table.getByText("Jordan Avery; approved by Casey Morgan")).toBeVisible();
  await table.getByRole("button", { name: `Actions for ${NET} (Head office)` }).click();
  await c.page.getByRole("menuitem", { name: `Remove ${NET}` }).click();
  await expect(c.page.getByText("No trusted networks. Nothing is exempt from the network block.")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => actions(api, "team.network.removed")).toEqual([`Casey Morgan: team.network.removed: ${NET} (Head office)`]);
  expect(c.errors).toEqual([]); await c.close();
});
