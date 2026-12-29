import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { SNAPSHOT_READ } from "@/lib/rulesWs";
import { ApiServer, settle } from "./apiServer";

/* Low findings, batch 2, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts). GAP-004: the gap report's audit entry carries the server's count, and it equals the rows of the downloaded file.
   GAP-022: on an engagement, a shared risk snapshot's Download is for a Company Admin only (as in Risk), with the reason for an Owner.
   GAP-001 and GAP-008 have no screen of their own (no button is offered); tests/unit/lowBatch2.test.ts covers them. Synthetic data only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;

async function company(api: ApiServer) {
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  return { jordan, owen };
}
/** A page signed in as `cookie`, opened on `to` through the app's own navigation (as a click does); console errors are collected. */
async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext({ acceptDownloads: true }); const page = await ctx.newPage(); const errors: string[] = [];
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

test("GAP-004: the gap report's audit entry is the server's count, the same as the rows in the downloaded file", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan } = await company(api);
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] }, jordan.cookie);
  // one control passes, so some requirements are Met and the count is not simply every requirement
  await api.d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: api.company, ip: "198.51.100.7" }, Date.now(), async (t) => {
    const r = (await t.get<Record<string, unknown>>("control", "GOV-1"))!; await t.update("control", "GOV-1", { ...r.data, status: "Pass" }, r.version);
  });
  const s = await as(browser, api, jordan.cookie, "/ws/frameworks/iso27001");
  const btn = s.page.getByRole("button", { name: /^Export / }).first(); await expect(btn).toBeVisible({ timeout: 30_000 });
  await btn.click(); // the framework's exports are under one Export button
  const [download] = await Promise.all([s.page.waitForEvent("download"), s.page.getByRole("menuitem", { name: "Gap assessment" }).click()]);
  const file = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
  const rows = file.split("\r\n").length - 1; // less the header
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "framework.gap.exported").map((x) => x.target)).toEqual([expect.stringMatching(new RegExp(`, ${rows} gaps; ${rows} rows; data: Frameworks$`))]);
  expect(rows).toBeGreaterThan(0);
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-022: a shared snapshot's Download is disabled with the reason for an Owner; a Company Admin downloads it", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { jordan, owen } = await company(api);
  await ok(api, "POST", "ws/risks", { title: "Ransomware", ownerId: owen.id }, jordan.cookie);
  await ok(api, "POST", "ws/risks/snapshots", { scope: "all" }, jordan.cookie);
  const sid = ((await api.call("GET", "ws/data/risk", {}, jordan.cookie)).body as { snapshots: { id: string }[] }).snapshots[0].id;
  const id = String((await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id);
  await ok(api, "POST", `ws/audits/${id}/snapshots`, { snapshotId: sid }, jordan.cookie);
  const o = await as(browser, api, owen.cookie, `/ws/audits/${id}`);
  const b = o.page.getByRole("button", { name: "Download" }).first();
  await expect(b).toBeDisabled({ timeout: 30_000 }); await expect(b).toHaveAttribute("title", `Not permitted: ${SNAPSHOT_READ} requires admin.`);
  expect(o.errors).toEqual([]); await o.close();
  const a = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  const d = a.page.getByRole("button", { name: "Download" }).first(); await expect(d).toBeEnabled({ timeout: 30_000 });
  const [download] = await Promise.all([a.page.waitForEvent("download"), d.click()]);
  expect(download.suggestedFilename()).toBe(`${sid}.json`);
  expect(a.errors).toEqual([]); await a.close();
});
