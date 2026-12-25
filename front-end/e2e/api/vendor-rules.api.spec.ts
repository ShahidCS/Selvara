import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { addMonthsIso } from "@/lib/rulesWs";
import { ApiServer, confirmItsYou, settle } from "./apiServer";

/* Vendor rules (owner decisions of 2026-12-06), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). A company admin sets the reassessment cadence by tier in Team & Rules › Vendor rules (at once, audited)
   and a vendor added afterwards is due on the company's cadence. Lowering the number of people a Critical vendor's onboarding takes waits for
   a different company admin: the requester can only withdraw it, the second admin approves it. tests/unit/vendorTiers.test.ts and
   tests/unit/vendorRulesDemo.test.ts cover every rule. Synthetic people and company only. */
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
const actions = (api: ApiServer, prefix: string) => api.store.auditLog.filter((x) => x.action.startsWith(prefix)).map((x) => `${x.actor}: ${x.action}: ${x.target}`);

test("vendor tiers and cadence: a company admin sets the months by tier, audited; a vendor added afterwards is due on the new cadence", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");

  const j = await as(browser, api, jordan.cookie, "/ws/team/vendors");
  const table = j.page.getByRole("table", { name: "Reassessment cadence by tier" });
  await expect(table.getByRole("row", { name: /High 12 months 12 months Full assessment \(40 questions\)/ })).toBeVisible({ timeout: 30_000 });
  await expect(table.getByRole("row", { name: /Low 36 months 36 months Short assessment \(12 questions\)/ })).toBeVisible();
  // a higher tier cannot be reviewed less often than a lower one: refused before anything is sent
  await j.page.getByRole("button", { name: "Change cadence" }).click();
  const dlg = j.page.getByRole("dialog", { name: "Reassessment cadence" });
  await dlg.getByLabel("Critical (months)").fill("18");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(dlg.getByText("Critical vendors cannot be reviewed less often than High vendors (18 months is longer than 12).")).toBeVisible();
  await dlg.getByLabel("Critical (months)").fill("3");
  await dlg.getByRole("button", { name: "Save" }).click();
  await expect(j.page.getByText("Reassessment cadence changed: Critical 6 → 3 months")).toBeVisible({ timeout: 30_000 });
  await expect(table.getByRole("row", { name: /Critical 3 months 6 months/ })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => actions(api, "vendor.settings.cadence.changed")).toEqual(["Jordan Avery: vendor.settings.cadence.changed: Reassessment cadence: Critical 6 → 3 months by Jordan Avery"]);
  expect(j.errors).toEqual([]); await j.close();

  // the server decides: an owner cannot change it; a Critical vendor added now is due in 3 months
  expect((await api.call("POST", "ws/vendor-settings/cadence", { cadence: { Critical: 1, High: 12, Medium: 24, Low: 36 } }, owen.cookie)).status).toBe(403);
  expect((await api.call("POST", "ws/vendors", { name: "Example Ledger Ltd", cat: "Payments", tier: "Critical", data: false }, jordan.cookie)).status).toBe(200);
  const data = (await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { vendors: { name: string; tier: string; nextReview: string }[] };
  expect(data.vendors.find((v) => v.name === "Example Ledger Ltd")).toMatchObject({ tier: "Critical", nextReview: addMonthsIso(new Date().toISOString().slice(0, 10), 3) });
});

test("Critical onboarding: lowering the number of people waits for a second company admin, never the requester", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const TITLE = "Critical vendor onboarding takes 2 people instead of 3 (the initiator and one other approver)";

  // Jordan asks to lower it from 3 to 2, with a reason
  const j = await as(browser, api, jordan.cookie, "/ws/team/vendors");
  const people = j.page.getByTestId("critical-people");
  await expect(people.getByText("3 people", { exact: true })).toBeVisible({ timeout: 30_000 });
  await people.getByRole("button", { name: "Change" }).click();
  const dlg = j.page.getByRole("dialog", { name: "Critical vendor onboarding" });
  await dlg.getByRole("radio", { name: "2 people" }).click();
  await dlg.getByRole("button", { name: "Ask for approval" }).click();
  await expect(dlg.getByText(/^Lowering needs a reason/)).toBeVisible(); // a reason is needed
  await dlg.getByLabel(/^Why lower it\?/).fill("We are a small team and two people are enough");
  await dlg.getByRole("button", { name: "Ask for approval" }).click();
  await expect(j.page.getByText("Sent for approval: a second company admin decides")).toBeVisible({ timeout: 30_000 });
  await expect(people.getByText("Lowering waits for approval")).toBeVisible({ timeout: 30_000 });
  await expect(people.getByText("3 people", { exact: true })).toBeVisible(); // unchanged until approved
  // Jordan asked: Jordan can withdraw it, not approve it
  await expect(j.page.getByRole("button", { name: `Withdraw: ${TITLE}` })).toBeVisible();
  await expect(j.page.getByRole("button", { name: `Approve: ${TITLE}` })).toHaveCount(0);
  await expect.poll(() => actions(api, "vendor.settings.critical_approvers.lowering_requested").length).toBe(1);
  expect(j.errors).toEqual([]); await j.close();

  // the server refuses Jordan's own approval as well
  const pending = (await api.call("GET", "ws/vendor-settings", {}, casey.cookie)).body as { requests: { id: string; status: string }[] };
  const id = pending.requests.find((r) => r.status === "Pending")!.id;
  expect((await api.call("POST", `ws/four-eyes/${id}/approve`, { reason: "Approving my own request" }, jordan.cookie)).status).toBe(403);

  // Casey approves it
  const c = await as(browser, api, casey.cookie, "/ws/team/vendors");
  await c.page.getByRole("button", { name: `Approve: ${TITLE}` }).click({ timeout: 30_000 });
  const decide = c.page.getByRole("dialog", { name: "Approve request" });
  await decide.getByLabel(/^Reason/).fill("Agreed at the risk committee");
  await decide.getByRole("button", { name: "Approve", exact: true }).click();
  await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); // BP-029
  await expect(c.page.getByText("Approved: a Critical vendor's onboarding now takes 2 people")).toBeVisible({ timeout: 30_000 });
  await expect(c.page.getByTestId("critical-people").getByText("2 people", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(c.page.getByTestId("critical-people").getByText("Below the default")).toBeVisible();
  await expect.poll(() => actions(api, "vendor.settings.critical_approvers.lowered")).toEqual([
    `Casey Morgan: vendor.settings.critical_approvers.lowered: Critical vendor onboarding: 3 → 2 people (the initiator and one other approver); requested by Jordan Avery, approved by Casey Morgan (${id})`,
  ]);
  expect(c.errors).toEqual([]); await c.close();
});
