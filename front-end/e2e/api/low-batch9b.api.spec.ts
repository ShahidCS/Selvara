import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { acceptStored } from "../../tests/unit/evidenceFixtures";

/* Low findings, batch 9b (owner decision 13), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). GAP-071: a Company Admin shares a period of the audit log on the engagement's "Shared with the auditor"
   tab; an Owner sees it but cannot share it; the engagement's External Auditor reads it on request, and the read is recorded.
   tests/unit/lowBatch9b.test.ts covers every route. Synthetic data only. */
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
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const sharedTab = (page: Page) => page.getByRole("tab", { name: "Shared with the auditor" });

test("GAP-071: a Company Admin shares a period of the audit log; an Owner cannot; the auditor reads it and the read is recorded", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const mo = await api.member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const id = String((await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id);
  await ok(api, "POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie);

  // the Company Admin shares the last week (the dates are the browser's own days; the e2e browser and server share a clock)
  const from = day(-7); const to = day(0);
  const a = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  await sharedTab(a.page).click();
  await expect(a.page.getByText("Not shared", { exact: true })).toBeVisible({ timeout: 30_000 });
  await a.page.getByLabel("First day").fill(from); await a.page.getByLabel("Last day").fill(to);
  await a.page.getByRole("button", { name: "Share audit log" }).click();
  await expect(a.page.getByText(`Shared: ${from} to ${to}`)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "audit.log.shared").map((x) => `${x.actor}: ${x.target}`))
    .toEqual([`Jordan Avery: ${id} ISO 27001 surveillance: audit log ${from} to ${to} by Jordan Avery`]);
  expect(a.errors).toEqual([]); await a.close();

  const other = String((await ok(api, "POST", "ws/audits", { name: "SOC 2 readiness", fw: "SOC 2" }, jordan.cookie)).id);
  await ok(api, "POST", `ws/audits/${other}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie); await ok(api, "POST", `ws/audits/${other}/log-share`, { from: day(-3), to }, jordan.cookie);

  // an Owner sees the period but has no way to share or stop it
  const o = await as(browser, api, owen.cookie, `/ws/audits/${id}`);
  await sharedTab(o.page).click();
  await expect(o.page.getByText(`Shared: ${from} to ${to}`)).toBeVisible({ timeout: 30_000 });
  await expect(o.page.getByText("Only a Company Admin shares the audit log: they are the ones who read it.")).toBeVisible();
  await expect(o.page.getByLabel("First day")).toHaveCount(0); await expect(o.page.getByRole("button", { name: "Stop sharing" })).toHaveCount(0);
  expect(o.errors).toEqual([]); await o.close();

  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
  const ev = String((await ok(api, "POST", "ws/evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] }, owen.cookie)).id);
  acceptStored(api.d.ws!, ev); await ok(api, "POST", `ws/audits/${id}/shared`, { kind: "evidence", id: ev, on: true }, jordan.cookie);
  // the auditor reads nothing until they ask; then the entries show and the read is recorded under their name
  const m = await as(browser, api, mo.cookie, `/ws/audits/${id}`);
  await sharedTab(m.page).click();
  const show = m.page.getByRole("button", { name: "Show audit log entries" });
  await expect(show).toBeEnabled({ timeout: 30_000 });
  expect(api.store.auditLog.filter((x) => x.action === "audit.log.read")).toHaveLength(0);
  await show.click();
  const table = m.page.getByRole("table", { name: `Audit log, ${from} to ${to}` });
  await expect(table.getByText("audit.auditor.access.granted")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "audit.log.read").map((x) => x.actor)).toEqual(["Morgan Blake"]);
  // the entries belong to one period: when it changes, or is no longer shared, the next load of the records clears them. A verdict loads the records
  // again; `share` is management's change just before that load
  const verdict = async (what: string, share?: Record<string, unknown>) => {
    if (share) await m.page.route("**/api/ws/members", async (r) => { await ok(api, "POST", `ws/audits/${id}/log-share`, share, jordan.cookie); await r.fallback(); }, { times: 1 });
    await m.page.getByRole("button", { name: `Verdict on ${ev}` }).click(); await m.page.getByRole("dialog").getByRole("textbox").fill(what); await m.page.getByRole("button", { name: "Record verdict" }).click(); await expect(m.page.getByRole("cell", { name: what })).toBeVisible({ timeout: 30_000 });
  };
  const entries = m.page.getByText("audit.auditor.access.granted"); const later = day(-1);
  await verdict("Signed copy seen"); await expect(entries.first()).toBeVisible(); // the same period: they stay
  await verdict("Signed copy checked", { from: later, to });
  await expect(m.page.getByText(`Shared: ${later} to ${to}`)).toBeVisible(); await expect(entries).toHaveCount(0); await expect(show).toBeEnabled();
  await show.click(); await expect(entries.first()).toBeVisible({ timeout: 30_000 });
  await verdict("Signed copy filed", { on: false });
  await expect(m.page.getByText("Not shared", { exact: true })).toBeVisible(); await expect(entries).toHaveCount(0);
  // and to one engagement: the next engagement starts without them, and reads its own on request
  await push(m.page, `/ws/audits/${other}`); await sharedTab(m.page).click(); await expect(m.page.getByRole("heading", { level: 1 })).toContainText("SOC 2 readiness");
  await expect(show).toBeEnabled({ timeout: 30_000 }); await expect(m.page.getByText("audit.auditor.access.granted")).toHaveCount(0);
  expect(m.errors).toEqual([]); await m.close();
});
