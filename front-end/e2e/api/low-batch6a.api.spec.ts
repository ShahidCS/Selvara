import { expect, test, type Browser, type ConsoleMessage } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Low findings, batch 6a (owner decision), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). GAP-047: on the vendor's page an admin gives an open questionnaire to another Vendor-role member, then
   cancels it with a reason; it stays on record as Cancelled and the vendor can be sent another. The harness has no email, so the emailed path
   (a new address gets a new link, the earlier one stops) and GAP-054 (a clarification link signs in) are covered by tests/unit/lowBatch6a.test.ts.
   Synthetic people and company only. */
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

test("GAP-047: an admin gives an open questionnaire another contact, then cancels it, and can send another", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const vee = await api.member("vee@vendor.example", "vendor", "Vee Marsh");
  await api.member("val@vendor.example", "vendor", "Val Ortiz"); // the only other Vendor-role member
  expect((await api.call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.cookie)).status).toBeLessThan(300);
  const vid = (await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { vendors: { id: string }[] };
  const id = vid.vendors[0].id;
  expect((await api.call("POST", `ws/vendors/${id}/questionnaire`, { contactId: vee.id }, jordan.cookie)).status).toBe(200);
  const qid = ((await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { questionnaires: { id: string }[] }).questionnaires[0].id;

  const p = await as(browser, api, jordan.cookie, `/ws/vendors/${id}`);
  const card = p.page.locator(".card", { has: p.page.getByRole("heading", { name: "Security questionnaire" }) });
  await expect(card.getByText("to Vee Marsh")).toBeVisible({ timeout: 30_000 });

  // another contact: the only other Vendor-role member is offered
  await card.getByRole("button", { name: `Change the contact of ${qid}` }).click();
  const change = p.page.getByRole("dialog", { name: "Change contact" });
  await expect(change.getByLabel("New contact")).toContainText("Val Ortiz"); // the only other Vendor-role member
  await change.getByRole("button", { name: "Change contact" }).click();
  await expect(p.page.getByText("Val Ortiz is now the contact")).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("to Val Ortiz")).toBeVisible({ timeout: 30_000 });
  expect(log(api, "vendor.questionnaire.contact_changed")).toEqual([`Jordan Avery: Example Vendor Ltd (${qid}): Vee Marsh → Val Ortiz; the earlier contact no longer sees it`]);

  // cancel it with a reason: it stays, marked Cancelled
  await card.getByRole("button", { name: `Cancel ${qid}` }).click();
  const cancel = p.page.getByRole("dialog", { name: "Cancel questionnaire" });
  await cancel.getByLabel("Why cancel it?").fill("left");
  await cancel.getByRole("button", { name: "Cancel questionnaire" }).click();
  await expect(cancel.getByText("Write at least 10 characters.")).toBeVisible();
  await cancel.getByLabel("Why cancel it?").fill("The vendor changed its security team");
  await cancel.getByRole("button", { name: "Cancel questionnaire" }).click();
  await expect(p.page.getByText(`${qid} cancelled. You can send another questionnaire.`)).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("Cancelled by Jordan Avery")).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText("The vendor changed its security team")).toBeVisible();
  await expect(card.getByRole("button", { name: `Cancel ${qid}` })).toHaveCount(0);
  expect(log(api, "vendor.questionnaire.cancelled")).toEqual([`Jordan Avery: Example Vendor Ltd (${qid}), waiting for answers, sent to Val Ortiz; reason: The vendor changed its security team`]);

  // the vendor can be sent another (before the fix: refused while the first was open)
  expect((await api.call("POST", `ws/vendors/${id}/questionnaire`, { contactId: vee.id }, jordan.cookie)).status).toBe(200);
  expect(p.errors).toEqual([]);
  await p.close();
});
