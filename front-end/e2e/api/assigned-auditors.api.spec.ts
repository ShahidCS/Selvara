import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Owner decision 2026-12-06 (item 8), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): management assigns a second auditor of the firm to an engagement besides its lead; that auditor sees the
   engagement and raises an information request, but Close and Generate report stay with the lead; an auditor of the same firm who is not
   assigned gets "Audit not found"; management removes the second auditor with a reason. tests/unit/assignedAuditors.test.ts covers every
   route and the demonstration. Synthetic people and company only. */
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
const log = (api: ApiServer, action: string) => api.store.auditLog.filter((x) => x.action === action).map((x) => `${x.actor}: ${x.target}`);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("an auditor assigned besides the lead works on the engagement; closing and the report stay with the lead; others see nothing", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const mo = await api.member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const kim = await api.member("kim@auditfirm.example", "auditor", "Kim Park");
  const lee = await api.member("lee@auditfirm.example", "auditor", "Lee Ward");
  const id = String((await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id);
  const until = day(30);
  await ok(api, "POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until }, jordan.cookie);
  await ok(api, "POST", `ws/audits/${id}/information-requests`, { item: "Statement of applicability, current version" }, mo.cookie);

  // management assigns Kim: the list offers the firm's other auditors, never the lead
  const a = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  const team = a.page.getByRole("region", { name: "Assigned auditors", exact: true });
  await expect(team.getByText("Morgan Blake")).toBeVisible({ timeout: 30_000 });
  await expect(team.getByText("Lead", { exact: true })).toBeVisible();
  await a.page.getByRole("button", { name: "Assign auditor" }).click();
  const dlg = a.page.getByRole("dialog", { name: "Assign auditor" });
  await dlg.getByLabel("External auditor").click(); // the shared listbox (SelectList), not a native select
  const offered = (await a.page.getByRole("listbox").getByRole("option").allTextContents()).map((x) => x.trim());
  expect(offered).toEqual(expect.arrayContaining(["Kim Park", "Lee Ward"])); expect(offered).not.toContain("Morgan Blake");
  await a.page.getByRole("option", { name: "Kim Park" }).click();
  await dlg.getByRole("button", { name: "Assign auditor" }).click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
  await expect(a.page.locator("#toast")).toContainText("Kim Park assigned to ISO 27001 surveillance");
  await expect(team.getByText("Kim Park")).toBeVisible({ timeout: 30_000 });
  await expect(team.getByText("Assigned", { exact: true })).toBeVisible();
  expect(log(api, "audit.auditor.assigned")).toEqual([`Jordan Avery: ${id} ISO 27001 surveillance: Kim Park assigned by Jordan Avery, lead Morgan Blake, access until ${until}`]);
  expect(a.errors).toEqual([]); await a.close();

  // Kim sees the engagement and raises a request; Close and Generate report name the lead
  const k = await as(browser, api, kim.cookie, `/ws/audits/${id}`);
  await expect(k.page.locator("main#content h1").first()).toHaveText("ISO 27001 surveillance", { timeout: 30_000 });
  await expect(k.page.getByRole("button", { name: "Generate report" })).toBeDisabled();
  await expect(k.page.getByRole("button", { name: "Generate report" })).toHaveAttribute("title", "Only the engagement's lead auditor (Morgan Blake) generates the engagement report.");
  await k.page.getByRole("tab", { name: "Information requests" }).click();
  await k.page.getByRole("button", { name: "Raise request" }).click();
  const ir = k.page.getByRole("dialog", { name: "Raise information request" });
  await ir.getByLabel(/What do you need/).fill("Access review records for Q3");
  await ir.getByRole("button", { name: "Raise request" }).click();
  await expect(k.page.locator("#toast")).toContainText("Information request raised");
  await expect(k.page.getByText("Access review records for Q3")).toBeVisible({ timeout: 30_000 });
  const close = k.page.getByRole("row", { name: /Access review records for Q3/ }).getByRole("button", { name: "Close" });
  await expect(close).toBeDisabled();
  await expect(close).toHaveAttribute("title", "Only the engagement's lead auditor (Morgan Blake) closes information requests.");
  expect(log(api, "audit.ir.raised")).toEqual(expect.arrayContaining([expect.stringMatching(/^Kim Park: /)]));
  expect(k.errors).toEqual([]); await k.close();

  // Lee, of the same firm but not assigned: the engagement does not exist for them
  const l = await as(browser, api, lee.cookie, `/ws/audits/${id}`);
  await expect(l.page.locator("main#content h1").first()).toHaveText("Audit not found", { timeout: 30_000 });
  expect(l.errors).toEqual([]); await l.close();

  // management removes Kim with a reason; the lead keeps access
  const r = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  await r.page.getByRole("button", { name: "Remove Kim Park" }).click();
  const rm = r.page.getByRole("dialog", { name: "Remove auditor" });
  await rm.getByLabel("Reason for removing the auditor").fill("Moved to another client engagement");
  await rm.getByRole("button", { name: "Remove auditor" }).click();
  await expect(r.page.locator("#toast")).toContainText("Kim Park removed from the engagement");
  await expect(r.page.getByRole("region", { name: "Assigned auditors", exact: true }).getByText("Kim Park")).toHaveCount(0);
  expect(log(api, "audit.auditor.removed")).toEqual([`Jordan Avery: ${id} ISO 27001 surveillance: Kim Park removed by Jordan Avery; the lead and the other assigned auditors keep their access; reason: Moved to another client engagement`]);
  expect(((await api.call("GET", "ws/data/audits", {}, kim.cookie)).body as { audits: unknown[] }).audits).toEqual([]);
  expect(((await api.call("GET", "ws/data/audits", {}, mo.cookie)).body as { audits: unknown[] }).audits).toHaveLength(1);
  expect(r.errors).toEqual([]); await r.close();
});
