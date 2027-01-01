import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Owner decisions 2026-12-29, in the production screens against the real server code over the in-memory stand-ins (apiServer.ts): management
   grants a new lead auditor access, sees in the dialog what they will and will not see, and hands the earlier work over only by ticking the
   box; the lead draws a control test's sample, draws it again with a reason and records the result; the report on the screen lists it.
   tests/unit/engagementHandOver.test.ts and phase4e.test.ts cover every route. Synthetic people and company only. */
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

test("a new lead gets earlier work only when it is handed over; a control test is a drawn sample, then its result", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const mo = await api.member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const kim = await api.member("kim@auditfirm.example", "auditor", "Kim Park");
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: jordan.id }, jordan.cookie);
  const id = String((await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id);
  await ok(api, "POST", `ws/audits/${id}/shared`, { kind: "controls", id: "GOV-1", on: true }, jordan.cookie);
  await ok(api, "POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie);
  await ok(api, "POST", `ws/audits/${id}/information-requests`, { item: "Statement of applicability, current version" }, mo.cookie);
  await ok(api, "POST", `ws/audits/${id}/auditor-access/revoke`, { reason: "The audit firm changed its people" }, jordan.cookie);

  const a = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  await a.page.getByRole("button", { name: "Send to auditor" }).click({ timeout: 30_000 });
  const dlg = a.page.getByRole("dialog", { name: "Send to auditor" });
  await expect(dlg.getByText("Shared records: 1 control")).toBeVisible(); await expect(dlg.getByText("None of the audit log")).toBeVisible();
  await expect(dlg.getByLabel("Hand over the earlier work")).toHaveCount(0); // Morgan led before: the work is theirs
  await dlg.getByLabel("External auditor").click(); await a.page.getByRole("option", { name: "Kim Park" }).click();
  await expect(dlg.getByText("They will not see an earlier auditor's work: 1 information request. You keep seeing it.")).toBeVisible();
  await expect(dlg.getByLabel("Hand over the earlier work")).not.toBeChecked();
  await dlg.getByLabel("Access ends on").fill(day(20)); await dlg.getByRole("button", { name: "Grant access" }).click(); await expect(dlg).toBeHidden({ timeout: 30_000 });
  expect(log(api, "audit.auditor.access.granted").at(-1)).toContain("Kim Park until"); expect(log(api, "audit.auditor.access.granted").at(-1)).toContain("earlier work not handed over: 1 information request");
  expect(a.errors).toEqual([]); await a.close();

  const k = await as(browser, api, kim.cookie, `/ws/audits/${id}`); const p = k.page;
  await expect(p.locator("main#content h1").first()).toHaveText("ISO 27001 surveillance", { timeout: 30_000 });
  await expect(p.getByText(/keeps an earlier auditor's work on this engagement that it did not hand over to you/)).toBeVisible();
  await p.getByRole("tab", { name: "Information requests" }).click(); await expect(p.getByText("No information requests")).toBeVisible();
  await p.getByRole("tab", { name: "Control testing" }).click(); await p.getByRole("button", { name: "Draw a sample" }).click();
  const draw = p.getByRole("dialog", { name: "Draw a sample for a control test" });
  await draw.getByLabel(/^Procedure/).fill("Inspected the minutes of each meeting"); await draw.getByLabel("Population").fill("12"); await draw.getByLabel("Sample size").fill("4");
  await draw.getByRole("button", { name: "Draw sample" }).click(); await expect(draw).toBeHidden({ timeout: 30_000 });
  const row = p.getByRole("row", { name: /GOV-1/ }); await expect(row.getByText("Sample drawn", { exact: true })).toBeVisible({ timeout: 30_000 }); await expect(row.getByText("4 of 12")).toBeVisible();
  await row.getByRole("button", { name: /^Draw again/ }).click(); const again = p.getByRole("dialog", { name: /^Draw the sample of ET-\d+ again$/ });
  await again.getByRole("button", { name: "Draw again" }).click(); await expect(again.getByText("A reason for drawing the sample again of at least 10 characters is required.")).toBeVisible({ timeout: 30_000 });
  await again.getByLabel(/^Reason for drawing again/).fill("Two meetings were left out of the population"); await again.getByLabel("Population").fill("14");
  await again.getByRole("button", { name: "Draw again" }).click(); await expect(again).toBeHidden({ timeout: 30_000 }); await expect(row.getByText("4 of 14")).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: /^Record result/ }).click(); const res = p.getByRole("dialog", { name: /^Result of ET-\d+$/ });
  await expect(res.getByText(/^Sample of 4 from 14, items/)).toBeVisible(); await res.getByRole("button", { name: "Record result" }).click(); await expect(res).toBeHidden({ timeout: 30_000 });
  await expect(row.getByText("Pass", { exact: true })).toBeVisible({ timeout: 30_000 }); await expect(row.getByRole("button", { name: /^(Record result|Draw again)/ })).toHaveCount(0);
  await row.getByRole("button", { name: /^Details: ET-\d+$/ }).click(); const facts = p.getByRole("dialog", { name: /^Details of ET-\d+$/ }); // the sampled items, the seed, who drew it and who recorded the result
  for (const x of ["Items", "Seed", "Sample drawn by", "Result recorded by"]) await expect(facts.getByText(x, { exact: true })).toBeVisible(); await p.keyboard.press("Escape"); await expect(facts).toBeHidden();
  expect(log(api, "audit.test.sample.redrawn")[0]).toContain("reason: Two meetings were left out of the population");
  await p.getByRole("button", { name: "Generate report" }).click(); const rep = p.getByRole("dialog", { name: "View audit report" });
  await expect(rep.getByRole("region", { name: "Control tests" })).toContainText("Sample 4 of 14"); await expect(rep.getByText("Draft findings left out of this report: 0")).toBeVisible();
  // the one refused step above: drawing again without a reason
  expect(k.errors).toEqual(["Failed to load resource: the server responded with a status of 400 (Bad Request)"]); await k.close();
});

test("deactivating a control's last test asks first and says what happens to a Pass", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
  const id = String((await ok(api, "POST", "ws/tests", { name: "Minutes check", control: "GOV-1" }, jordan.cookie)).id);
  await api.d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: api.company, ip: "198.51.100.7" }, Date.now(), async (t) => { // both pass, as a recorded result leaves them
    const c = (await t.get<{ status: string }>("control", "GOV-1"))!; await t.update("control", "GOV-1", { ...c.data, status: "Pass" }, c.version); const y = (await t.get<{ result: string }>("test", id))!; await t.update("test", id, { ...y.data, result: "Pass" }, y.version); });
  const s = await as(browser, api, jordan.cookie, `/ws/controls/test/${id}`); const off = async () => { await s.page.getByRole("button", { name: "More actions for Minutes check" }).click({ timeout: 30_000 }); await s.page.getByRole("menuitem", { name: "Deactivate" }).click(); };
  await off(); const dlg = s.page.getByRole("dialog", { name: `Deactivate ${id}?` });
  await expect(dlg.getByText(/falls to Needs evidence, unless accepted evidence .* Its owner is told\./)).toBeVisible();
  await dlg.getByRole("button", { name: "Cancel" }).click(); await expect(dlg).toBeHidden(); expect(log(api, "test.deactivated")).toEqual([]);
  await off(); await dlg.getByRole("button", { name: "Deactivate" }).click(); await expect(dlg).toBeHidden({ timeout: 30_000 });
  expect(log(api, "test.deactivated")).toEqual([`Jordan Avery: ${id}`]); expect(log(api, "control.status.changed").at(-1)).toMatch(/^System: GOV-1: Pass → Needs evidence/);
  expect(s.errors).toEqual([]); await s.close();
});
