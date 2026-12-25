import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Low findings, batch 9d (owner decision 13), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). GAP-072: a company admin adds an activity to the company's own RoPA register from the reference
   template, edits the draft and submits it; a different company admin approves it under RoPA approvals; only then is version 1 in force.
   tests/unit/lowBatch9d.test.ts covers every rule. Synthetic people and company only. */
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
const NAME = "Policy management and acknowledgement"; const ROW = `RA-1 ${NAME}`; const TITLE = `RoPA RA-1 ${NAME}: approve version 1`;
const actions = (api: ApiServer, prefix: string) => api.store.auditLog.filter((x) => x.action.startsWith(prefix)).map((x) => `${x.actor}: ${x.action}: ${x.target}`);

test("GAP-072: one company admin drafts a RoPA activity, a different admin approves it, and only then is it in force", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");

  // Jordan adds the activity from the reference template, adapts the retention and submits it
  const j = await as(browser, api, jordan.cookie, "/ws/auditlog");
  await j.page.getByRole("tab", { name: "RoPA register" }).click({ timeout: 30_000 });
  await expect(j.page.getByText(/^No activities yet\./)).toBeVisible({ timeout: 30_000 });
  await j.page.getByRole("button", { name: "Add from the reference template" }).click();
  await j.page.getByLabel("Reference activity").click();
  await j.page.getByRole("option", { name: `PA-05 ${NAME}` }).click();
  await j.page.getByRole("button", { name: "Add as a draft" }).click();
  await expect(j.page.getByText("Role: choose controller, joint controller or processor.")).toBeVisible(); // BP-021: a new activity has a role
  await j.page.locator("#ropa-adopt-role").selectOption({ label: "Controller" });
  await j.page.getByRole("button", { name: "Add as a draft" }).click();
  const table = j.page.getByRole("table", { name: "RoPA register" });
  await expect(table.getByText("Draft, not in force")).toBeVisible({ timeout: 30_000 });
  await table.getByRole("button", { name: `Actions for ${ROW}` }).click();
  await j.page.getByRole("menuitem", { name: "Edit RA-1" }).click();
  await j.page.getByLabel("Retention", { exact: true }).fill("Six years after the policy is withdrawn");
  await j.page.getByRole("button", { name: "Save draft" }).click();
  await expect.poll(() => actions(api, "ropa.draft.saved")).toEqual([`Jordan Avery: ropa.draft.saved: ${ROW}: Retention`]);
  await table.getByRole("button", { name: `Actions for ${ROW}` }).click();
  await j.page.getByRole("menuitem", { name: "Submit RA-1 for approval" }).click();
  await j.page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(j.page.getByText(/^Say what changed and why/)).toBeVisible(); // a note is needed
  await j.page.getByLabel(/^What changed and why/).fill("First version, retention set with the DPO");
  await j.page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(table.getByText("Awaiting approval")).toBeVisible({ timeout: 30_000 });
  // Jordan submitted it: Jordan can't approve it, and the activity can't change while it waits
  await expect(j.page.getByRole("button", { name: `Approve: ${TITLE}` })).toBeDisabled();
  await table.getByRole("button", { name: `Actions for ${ROW}` }).click();
  await expect(j.page.getByRole("menuitem", { name: "Edit RA-1" })).toBeDisabled();
  await j.page.keyboard.press("Escape");
  expect(j.errors).toEqual([]); await j.close();

  // Casey sees it on Audit Logs (any view: an approver arrives from My Work), reads what changes and approves it with a reason
  const c = await as(browser, api, casey.cookie, "/ws/auditlog");
  await c.page.getByRole("button", { name: `Approve: ${TITLE}` }).click({ timeout: 30_000 });
  const review = c.page.getByRole("region", { name: "What you are deciding on" });
  await expect(review.getByText("Six years after the policy is withdrawn")).toBeVisible();
  await c.page.getByLabel(/^Reason/).fill("Matches the processing as it runs today");
  await c.page.getByRole("button", { name: "Confirm approve" }).click();
  await expect.poll(() => actions(api, "ropa.version.approved")).toEqual([expect.stringMatching(new RegExp(`^Casey Morgan: ropa\\.version\\.approved: RA-1 v1 ${NAME} \\(requested by Jordan Avery, approved by Casey Morgan; changed: `))]);
  await c.page.getByRole("tab", { name: "RoPA register" }).click();
  const t2 = c.page.getByRole("table", { name: "RoPA register" });
  await expect(t2.getByText("In force", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(t2.getByRole("row", { name: new RegExp(`RA-1 ${NAME}`) })).toContainText("v1");
  await expect(t2.getByRole("row", { name: new RegExp(`RA-1 ${NAME}`) })).toContainText("Casey Morgan");
  expect(c.errors).toEqual([]); await c.close();
});
