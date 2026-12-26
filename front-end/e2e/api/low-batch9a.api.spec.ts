import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { giveFile } from "../../tests/unit/evidenceFixtures";

/* Low findings, batch 9a (owner decision 13), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the
   in-memory stand-ins (apiServer.ts). GAP-068: an Owner opens the AI Assistant for its decisions only: no Ask tab, no Ask AI button, no
   Create agent, and Pause on an active agent works. GAP-013: a Risk Analyst opens Evidence and accepts evidence someone else collected.
   tests/unit/lowBatch9a.test.ts covers every route. Synthetic data only. */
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

test("GAP-068: an Owner sees the AI Assistant's decisions, not its AI, and pauses an active agent", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const agent = String((await ok(api, "POST", "ws/assistant/agents", { name: "Evidence reminder agent" }, jordan.cookie)).id);
  // the Owner approves enabling it (the shared four-eyes route), which an Owner could not reach before GAP-068
  const ap = ((await api.call("GET", "ws/data/assistant", {}, owen.cookie)).body as { approvals: { id: string; kind: string; subject: string; status: string }[] })
    .approvals.find((a) => a.kind === "assistant.agent.enable" && a.subject === agent && a.status === "Pending")!;
  expect((await api.approve("ws/four-eyes", ap.id, "Checked the agent's scope and trigger", "owen@northwind.example", owen.cookie)).status).toBe(200);

  const o = await as(browser, api, owen.cookie, "/ws/assistant");
  const tabs = o.page.locator("main#content [role=tab]");
  await expect(tabs.filter({ hasText: "Custom agents" })).toBeVisible({ timeout: 30_000 });
  await expect(tabs.filter({ hasText: /^Ask$/ })).toHaveCount(0);
  await expect(o.page.getByRole("button", { name: /^Ask AI/ })).toHaveCount(0);
  await expect(o.page.getByRole("button", { name: "Create agent" })).toHaveCount(0);
  await o.page.getByRole("button", { name: "Pause Evidence reminder agent" }).first().click();
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "assistant.agent.paused").map((x) => `${x.actor}: ${x.target}`)).toEqual(["Owen Hart: Evidence reminder agent"]);
  expect(o.errors).toEqual([]); await o.close();
});

test("GAP-013: a Risk Analyst opens Evidence and accepts evidence a Company Admin collected", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const sam = await api.member("sam@northwind.example", "analyst", "Sam Lee");
  const ev = String((await ok(api, "POST", "ws/evidence", { name: "Quarterly access review", type: "Report" }, jordan.cookie)).id);
  giveFile(api.d.ws!, ev); // BP-016: only evidence with a file is accepted
  const s = await as(browser, api, sam.cookie, `/ws/evidence/${ev}`);
  const accept = s.page.getByRole("button", { name: "Accept" }).first();
  await expect(accept).toBeEnabled({ timeout: 30_000 }); await accept.click();
  await s.page.getByRole("dialog").getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "evidence.accepted").map((x) => x.target)).toEqual([expect.stringMatching(new RegExp(`^${ev} v1 by Sam Lee \\(collector Jordan Avery\\); valid until \\d{4}-\\d{2}-\\d{2}$`))]); // 4c: the validity date
  expect(s.errors).toEqual([]); await s.close();
});
