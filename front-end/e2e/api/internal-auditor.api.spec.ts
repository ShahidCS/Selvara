import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { AUDITOR_READ_MODS } from "@/lib/duties";
import { ApiServer, settle } from "./apiServer";

/* The Internal Auditor duty in the production screens (docs/security/SOD_MATRIX.md section 25): a Member and a Risk Analyst who hold it open
   each of the 18 modules it reads and the records behind them, with their titles and owners, and read the audit log without the actions a
   Company Admin has there. Synthetic data only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
async function open(page: Page, to: string) {
  await push(page, to);
  await expect(page.locator("main#content h1, main#content .page-error").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
}
async function company(api: ApiServer) {
  const admin = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const owner = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const seed = async (path: string, b: Record<string, unknown>) => { const r = await api.call("POST", path, b, admin.cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return (r.body as { id?: string } | undefined)?.id ?? ""; };
  await seed("ws/frameworks", { short: "Internal", name: "Internal Baseline", version: "2026", kind: "Framework", region: "EU", lines: ["Encrypt data at rest", "Review access quarterly"] });
  await seed("ws/controls/adopt", { ids: ["GOV-1"], ownerId: owner.id });
  await seed("ws/evidence", { name: "Board minutes Q3", type: "Report" });
  await seed("ws/policies", { name: "Backup policy", body: "Back up daily" });
  await seed("ws/commitments", { name: "Uptime commitment", detail: "Notify within 48 hours" });
  await seed("ws/risks", { title: "Ransomware on file shares", ownerId: owner.id });
  const issue = await seed("ws/issues", { title: "Stale admin accounts", sev: "Medium", ownerId: owner.id });
  const vendor = await seed("ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false });
  const audit = await seed("ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" });
  return { admin, owner, issue, vendor, audit };
}
/** The duty in force for a member (granted by two admins in tests/unit/duties.test.ts). */
const hold = (api: ApiServer, id: string, duties: string[]) => { (api.dir.memberships.find((m) => m.userId === id)! as { duties?: string[] }).duties = duties; };

for (const [role, email, name] of [["employee", "priya@northwind.example", "Priya Nair"], ["analyst", "ana@northwind.example", "Ana Silva"]] as const) {
  test(`${name} (${role}) with the Internal Auditor duty opens every module it reads, with full records`, async ({ page, baseURL }) => {
    test.setTimeout(300_000);
    const api = new ApiServer(baseURL!); const c = await company(api); const me = await api.member(email, role, name); hold(api, me.id, ["internal_auditor"]);
    await api.serve(page, me.cookie);
    const errors: string[] = [];
    page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 500)); });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/ws/overview"); await settle(page);
    await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
    const expected: Record<string, string> = { controls: "Owen Hart", issues: "Stale admin accounts", vendors: "Example Vendor Ltd", audits: "ISO 27001 surveillance", evidence: "Board minutes Q3", policies: "Backup policy", commitments: "Uptime commitment" };
    const paths = [...AUDITOR_READ_MODS.map((m) => `/ws/${m}`), `/ws/issues/${c.issue}`, `/ws/vendors/${c.vendor}`, `/ws/audits/${c.audit}`];
    const problems: string[] = [];
    for (const p of paths) {
      errors.length = 0; api.failures.length = 0;
      await open(page, p);
      const broken = await page.getByText(/This page didn.t load|This page is taking longer/).count(); const banner = await page.locator(".load-error").count();
      if (broken || banner || api.failures.length || errors.length) problems.push(`${p}: ${broken ? "page did not load; " : ""}${banner ? await page.locator(".load-error").innerText() : ""} ${JSON.stringify(api.failures)} ${errors.join(" | ")}`);
      const want = expected[p.split("/")[2]]; if (want) await expect(page.locator("main#content").getByText(want).first(), p).toBeVisible();
    }
    expect(problems).toEqual([]);
    // the last of them, an engagement: its Activity too, read only
    await page.getByRole("tab", { name: "Activity" }).click(); await expect(page.locator("#audDtBody").getByText("Jordan Avery").first()).toBeVisible({ timeout: 30_000 }); expect(api.failures).toEqual([]);
  });
}

test("the Internal Auditor reads the audit log by its menu entry and by its address, without the admin's actions", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const c = await company(api); const me = await api.member("priya@northwind.example", "employee", "Priya Nair"); hold(api, me.id, ["internal_auditor"]);
  const ana = await api.member("ana@northwind.example", "analyst", "Ana Silva");
  expect((await api.call("POST", `ws/members/${ana.id}/suspend`, { reason: "Reported lost laptop pending review" }, c.admin.cookie)).status).toBeLessThan(300);
  await api.serve(page, me.cookie);
  await page.goto("/ws/auditlog"); await settle(page); // the direct address
  if (!/\/ws\/auditlog/.test(page.url())) await open(page, "/ws/auditlog");
  const main = page.locator("main#content");
  await expect(main.getByRole("heading", { level: 1, name: "Audit Logs" })).toBeVisible({ timeout: 60_000 });
  await expect(main.getByText(/You read the audit log as an Internal Auditor/)).toBeVisible();
  await expect(main.getByText("member.suspended").first()).toBeVisible();
  await expect(main.getByText(/reason withheld/).first()).toBeVisible(); await expect(main.getByText(/lost laptop/)).toHaveCount(0);
  await expect(main.getByRole("tab", { name: "Audit log", exact: true })).toBeVisible();
  for (const tab of ["RoPA register", "Evidence export"]) await expect(main.getByRole("tab", { name: tab })).toHaveCount(0);
  await expect(main.getByRole("button", { name: /^Export/ })).toHaveCount(0);
  await main.getByRole("tab", { name: "Chain integrity" }).click();
  await expect(main.getByRole("heading", { name: "Chain links" })).toBeVisible();
  for (const b of [/^Verify chain$/, /^Check$/, /^Check checkpoint$/]) await expect(main.getByRole("button", { name: b })).toHaveCount(0);
  expect(api.failures).toEqual([]);
  // the menu entry
  await open(page, "/ws/work");
  await page.locator("aside#sidebar").getByRole("link", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Audit Logs" }).click();
  await expect(page).toHaveURL(/\/ws\/auditlog/);
  // the duty ends while the page is open: the server refuses, and the page says what changed instead of a loading error
  hold(api, me.id, []);
  await page.reload(); await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Could not load/)).toHaveCount(0); await expect(page.getByText("member.suspended")).toHaveCount(0);
});

for (const [role, email, name] of [["employee", "priya@northwind.example", "Priya Nair"], ["analyst", "ana@northwind.example", "Ana Silva"]] as const) {
  test(`${name} (${role}): when the duty ends, the next load closes the modules it opened and empties them, without a new visit`, async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    const api = new ApiServer(baseURL!); const c = await company(api); const me = await api.member(email, role, name); hold(api, me.id, ["internal_auditor"]);
    const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
    const policy = async (n: string) => { const r = await api.call("POST", "ws/policies", { name: n, body: "Every account has an owner" }, c.owner.cookie); return String((r.body as { id: string }).id); };
    const published = await policy("Access policy"); const step = async (what: string, cookie: string, b = {}) => { const r = await api.call("POST", `ws/policies/${published}/${what}`, b, cookie); expect(r.status, `${what}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as { hash?: string }; };
    await step("submit", c.owner.cookie, { approverId: casey.id }); const { hash } = await step("review", casey.cookie); await step("approve", casey.cookie, { reason: "Reviewed against ISO A.5.10", hash }); await step("publish", casey.cookie, { hash });
    await api.serve(page, me.cookie); await page.goto("/ws/overview"); await settle(page);
    const main = page.locator("main#content"), menu = page.locator("aside#sidebar"); const once = () => page.evaluate(() => (window as unknown as { once?: boolean }).once);
    await page.evaluate(() => { (window as unknown as { once: boolean }).once = true; }); // gone if the page were loaded anew
    await open(page, "/ws/auditlog"); await expect(main.getByRole("heading", { level: 1, name: "Audit Logs" })).toBeVisible();
    await open(page, "/ws/policies"); await expect(main.getByText("Backup policy").first()).toBeVisible();
    await open(page, "/ws/work"); await expect(menu.getByRole("link", { name: "Policies" })).toBeVisible();
    hold(api, me.id, []);
    // a change on the page reads the records again
    await main.getByRole("button", { name: "Request access" }).click(); await page.locator("#arq-sys").fill("Ticketing"); await page.locator("#arq-reason").fill("Needed for the support rota"); await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByText("Your duties have changed. The menu shows what you can open now.")).toBeVisible({ timeout: 30_000 }); await expect(page.getByText(/Could not load/)).toHaveCount(0);
    const closed = role === "analyst" ? ["auditlog", "commitments", "ai", "people", "audits", "policies"] : ["auditlog", "commitments", "ai", "people", "evidence", "issues", "risk", "vendors"];
    for (const m of closed) {
      await expect(menu.locator(`a[href="/ws/${m}"]`), m).toHaveCount(0);
      await push(page, `/ws/${m}`); await expect(page, m).not.toHaveURL(new RegExp(`/ws/${m}$`), { timeout: 30_000 });
      await expect(page.getByText(/Board minutes Q3|Uptime commitment|Example Vendor Ltd|Backup policy/), m).toHaveCount(0);
    }
    if (role === "employee") { await open(page, "/ws/policies"); await expect(main.getByText("Access policy").first()).toBeVisible(); } // a module of the role itself stays open
    expect(await once()).toBe(true);
  });
}
