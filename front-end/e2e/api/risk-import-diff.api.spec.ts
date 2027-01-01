import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { IMPORT_SINCE_TEXT } from "@/lib/riskImportDiff";
import { ApiServer, settle } from "./apiServer";

/* Owner decision 2026-12-06, item 5, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): a staged risk import shows its approver a field-level diff served by the server (GET ws/risk-imports/:id): for an
   updated risk each field that changes with its current and imported value and the unchanged fields counted, a plain warning when the risk
   changed after staging, every value of a new risk, people by name, the file, who staged it and when. The approver then approves and the
   server applies what was shown. A Process Owner, who cannot decide it, is offered no Review changes. Synthetic people and
   company only. */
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

test("the approver reviews a staged import field by field, then approves it", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const lee = await api.member("lee@northwind.example", "analyst", "Lee Park");
  await ok(api, "POST", "ws/risks", { title: "Phishing of staff", desc: "Staff receive phishing emails", cat: "People", ownerId: owen.id, treat: "Mitigate", l: 3, i: 3, rl: 2, ri: 2 }, lee.cookie);
  const staged = await ok(api, "POST", "ws/risks/import", { fileName: "register-q4.csv", scale: "1-5", rows: [
    { id: "RK-01", title: "Phishing of staff", cat: "People", owner: "Casey Morgan", l: 4, i: 3, rl: 2, ri: 2, treat: "Mitigate" },
    { id: "RK-50", title: "Vendor outage", cat: "Third party", owner: "Owen Hart", l: 2, i: 4, rl: 1, ri: 3, treat: "Transfer", controls: "Exit plan" },
  ] }, lee.cookie);
  expect(staged).toMatchObject({ staged: true, nUpd: 1, nNew: 1 });
  // the register changes after the file was staged: the diff must show the risk's value now, and say so
  await ok(api, "POST", "ws/risks/RK-01/scores", { scores: { ri: 3 } }, casey.cookie);

  // a Process Owner sees the pending import but cannot decide it, so is offered no diff (and the server refuses one)
  const o = await as(browser, api, owen.cookie, "/ws/risk");
  await o.page.getByRole("tab", { name: "Register" }).click();
  const oPanel = o.page.getByRole("region", { name: "Pending imports" });
  await expect(oPanel).toBeVisible({ timeout: 30_000 });
  await expect(oPanel.getByRole("button", { name: "Review changes" })).toHaveCount(0);
  expect((await api.call("GET", `ws/risk-imports/${String(staged.approvalId)}`, {}, owen.cookie)).status).toBe(403);
  expect(o.errors).toEqual([]); await o.close();

  const s = await as(browser, api, jordan.cookie, "/ws/risk");
  await s.page.getByRole("tab", { name: "Register" }).click();
  const panel = s.page.getByRole("region", { name: "Pending imports" });
  await panel.getByRole("button", { name: "Review changes" }).click({ timeout: 30_000 });
  await expect(panel.getByRole("button", { name: "Hide changes" })).toHaveAttribute("aria-expanded", "true");
  const diff = panel.getByTestId("risk-import-diff");
  await expect(diff).toBeVisible({ timeout: 30_000 });

  const sum = diff.getByRole("region", { name: "Staged import" });
  await expect(sum).toContainText("register-q4.csv");
  await expect(sum).toContainText("Lee Park");
  await expect(sum).toContainText("1 update, 1 new");
  await expect(sum).toContainText("1 risk");

  const upd = diff.getByRole("region", { name: "Row 1: RK-01 Phishing of staff" });
  await expect(upd).toContainText("Update");
  await expect(upd).toContainText("Changed since staging");
  await expect(upd).toContainText(IMPORT_SINCE_TEXT.changed);
  await expect(upd.locator('[data-field="owner"]')).toContainText("Current: Owen Hart");
  await expect(upd.locator('[data-field="owner"]')).toContainText("Imported: Casey Morgan");
  await expect(upd.locator('[data-field="l"]')).toContainText("Current: 3");
  await expect(upd.locator('[data-field="l"]')).toContainText("Imported: 4");
  await expect(upd.locator('[data-field="ri"]')).toContainText("Current: 3"); // its value now, not the 2 it had when staged
  await expect(upd.locator('[data-field="ri"]')).toContainText("Imported: 2");
  await expect(upd).toContainText("10 fields unchanged");
  await expect(upd.locator('[data-field="title"]')).toHaveCount(0); // unchanged fields are only counted

  const add = diff.getByRole("region", { name: "Row 2: RK-50 Vendor outage" });
  await expect(add).toContainText("New risk");
  await expect(add).toContainText("Existing controls: Exit plan");
  await expect(add).toContainText("Third party");
  await expect(add).toContainText("Transfer");
  await expect(add).toContainText("Owen Hart");

  const shown = await diff.innerText();
  for (const p of [jordan, casey, owen, lee]) expect(shown).not.toContain(p.id); // people by name, never an id

  await panel.getByLabel("Reason (at least 10 characters)").fill("Checked the changes against the register");
  await panel.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(s.page.getByText("Import approved: 1 new and 1 updated risks")).toBeVisible({ timeout: 30_000 });
  await expect(s.page.getByRole("region", { name: "Pending imports" })).toHaveCount(0, { timeout: 30_000 });

  const risks = ((await api.call("GET", "ws/data/risk", {}, jordan.cookie)).body as { risks: { id: string; owner: string; l: number; ri: number; desc: string; treat: string }[] }).risks;
  expect(risks.find((x) => x.id === "RK-01")).toMatchObject({ owner: "Casey Morgan", l: 4, ri: 2 });
  expect(risks.find((x) => x.id === "RK-50")).toMatchObject({ owner: "Owen Hart", desc: "Existing controls: Exit plan", treat: "Transfer" });
  expect(api.failures).toEqual([]);
  expect(s.errors).toEqual([]); await s.close();
});

test("the importer, a Risk Analyst, reads the changes of their import and withdraws it; a colleague is offered neither", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!); await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const lee = await api.member("lee@northwind.example", "analyst", "Lee Park"); const sam = await api.member("sam@northwind.example", "analyst", "Sam Lind");
  await ok(api, "POST", "ws/risks", { title: "Phishing of staff", desc: "Staff receive phishing emails", cat: "People", ownerId: owen.id, treat: "Mitigate", l: 3, i: 3, rl: 2, ri: 2 }, lee.cookie);
  await ok(api, "POST", "ws/risks/import", { fileName: "register-q4.csv", scale: "1-5", rows: [{ id: "RK-01", title: "Phishing of staff", cat: "People", owner: "Owen Hart", l: 4, i: 3, rl: 2, ri: 2, treat: "Mitigate" }] }, lee.cookie);
  const open = async (cookie: string) => { const x = await as(browser, api, cookie, "/ws/risk"); await x.page.getByRole("tab", { name: "Register" }).click(); const panel = x.page.getByRole("region", { name: "Pending imports" }); await expect(panel).toBeVisible({ timeout: 30_000 }); return { ...x, panel }; };
  const other = await open(sam.cookie); await expect(other.panel.getByRole("button", { name: "Approve", exact: true })).toBeDisabled(); await expect(other.panel.getByRole("button", { name: /Withdraw|Review changes/ })).toHaveCount(0); await other.close();
  const mine = await open(lee.cookie); await mine.panel.getByRole("button", { name: "Review changes" }).click(); await expect(mine.panel.getByTestId("risk-import-diff")).toContainText("Imported: 4", { timeout: 30_000 });
  await expect(mine.panel.getByRole("button", { name: "Approve", exact: true })).toBeDisabled(); await mine.panel.getByRole("button", { name: "Withdraw" }).click();
  await expect(mine.page.getByText("Import withdrawn. No risk was changed.")).toBeVisible({ timeout: 30_000 }); await expect(mine.page.getByRole("region", { name: "Pending imports" })).toHaveCount(0, { timeout: 30_000 });
  expect(mine.errors).toEqual([]); await mine.close();
});
