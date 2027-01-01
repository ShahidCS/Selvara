import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { closingText } from "@/components/kit/ClosingBanner";
import { ApiServer, settle } from "./apiServer";
import { still } from "../still";

/* People and Team & Rules in the production screens against the real server code over the in-memory stand-ins (apiServer.ts): what a form says is
   what the server does. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto("/ws/overview"); await settle(page); await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 }); await push(page, to);
  return { page, errors, close: () => ctx.close() };
}
const accessible = async (p: Page) => {
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)).toEqual([]);
};

test("a person's page is named after them, and offboarding offers only admins and process owners, with a refusal in the form", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); await api.member("casey@northwind.example", "admin", "Casey Morgan");
  await api.member("owen@northwind.example", "owner", "Owen Hart"); const eve = await api.member("eve@northwind.example", "employee", "Eve Lind"); await api.member("alex@northwind.example", "analyst", "Alex Kim");
  const s = await as(browser, api, jordan.cookie, `/ws/people/${eve.id}`); const p = s.page;
  await expect(p.getByRole("navigation", { name: "Breadcrumb" }).getByText("Eve Lind")).toBeVisible({ timeout: 30_000 }); await expect(p).toHaveTitle(/^Eve Lind – /);
  await p.getByRole("button", { name: "Offboard" }).click(); const dlg = p.getByRole("dialog", { name: "Offboard Eve Lind" });
  await dlg.getByRole("button", { name: "Complete offboarding" }).click(); await expect(dlg.getByText("Choose who receives their work.")).toBeVisible();
  await dlg.locator("#ob-xfer").click(); const names = (await p.getByRole("option").allInnerTexts()).map((x) => x.trim()).filter((x) => x !== "Choose a person").sort(); expect(names).toEqual(["Casey Morgan", "Jordan Avery", "Owen Hart"]);
  await p.getByRole("option", { name: "Owen Hart" }).click(); await accessible(p);
  expect(s.errors).toEqual([]); await push(p, "/ws/people/00000000-0000-4000-8000-000000000009"); await expect(p).toHaveTitle(/^Person – /); await s.close();
});

test("the form for single sign-on required asks for a reason and says who decides", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const s = await as(browser, api, jordan.cookie, "/ws/team/governance"); const p = s.page;
  await p.getByRole("button", { name: "Change: Single sign-on required" }).click({ timeout: 30_000 }); const dlg = p.getByRole("dialog", { name: "Single sign-on required" });
  await dlg.locator("#gov-val").click(); await p.getByRole("option", { name: "Everyone" }).click();
  await expect(dlg.getByText("Stricter: a second admin approves it (never you). Selvara platform staff decide it while you have no second admin.")).toBeVisible();
  await expect(dlg.getByLabel(/^Reason \(at least 15 characters\)/)).toBeVisible(); await dlg.getByRole("button", { name: "Request change" }).click(); await expect(dlg.getByText("Give a reason of at least 15 characters.")).toBeVisible();
  await accessible(p); await dlg.getByRole("button", { name: "Cancel" }).click();
  await p.getByRole("button", { name: "Change: Join at the first single sign-on" }).click(); const jit = p.getByRole("dialog", { name: "Join at the first single sign-on" });
  await jit.locator("#gov-val").click(); await p.getByRole("option", { name: "On, as Member" }).click(); await expect(jit.getByText(/Invite a second admin first \(Team & Rules › Invitations\)/)).toBeVisible();
  expect(s.errors).toEqual([]); await s.close();
});

test("while the company is closing, Team & Rules offers reading, exporting and a legal hold only", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); await api.member("casey@northwind.example", "admin", "Casey Morgan");
  await api.call("POST", "team/invitations", { email: "new@northwind.example", role: "employee" }, jordan.cookie);
  await api.d.ws!.tx({ id: "", name: "System", role: "system", tenantId: api.company, ip: "system" }, Date.now(), async (t) => { for (let i = 1; i <= 12; i++) await t.insert("vendor-question", `CQ-${i}`, { id: `CQ-${i}`, text: `Synthetic question number ${i}?`, evidence: "", status: "Active", addedBy: "Jordan Avery", addedAt: Date.now() }); });
  const until = Date.now() + 20 * 86_400_000; api.d.plat!.closingAccess = async () => [{ tenantId: api.company, ref: "northwind", name: "Northwind Payments", role: "admin", exportUntil: until }]; api.dir.companies.get(api.company)!.status = "Suspended";
  const s = await as(browser, api, jordan.cookie, "/ws/team/members"); const p = s.page;
  const transfer = p.getByRole("button", { name: "Transfer role" }); await expect(transfer).toBeDisabled({ timeout: 30_000 }); await expect(p.locator("fieldset[disabled]", { has: transfer })).toHaveAttribute("title", closingText(until));
  await expect(p.getByRole("button", { name: "Appoint deputy" })).toBeDisabled(); await expect(p.getByRole("button", { name: /More actions for Casey Morgan/ })).toBeDisabled(); await accessible(p);
  for (const [tab, name] of [["Invitations", "Invite"], ["Sign-in protection", "Save domains"], ["Governance", "Change: Longest acceptance"], ["Duties", "Add a duty: Casey Morgan"], ["Support access", "Give support access"]] as const) {
    await p.getByRole("tab", { name: tab, exact: true }).click(); await expect(p.getByRole("button", { name, exact: tab === "Invitations" }).first(), tab).toBeDisabled({ timeout: 30_000 });
  }
  // Vendor rules: its tables are read as before (every page of the questions), and only the changes are off
  await p.getByRole("tab", { name: "Vendor rules" }).click(); const cadence = p.getByRole("button", { name: "Change cadence" }); await expect(cadence).toBeDisabled({ timeout: 30_000 }); await expect(p.getByTestId("critical-people").getByRole("button", { name: "Change" })).toBeDisabled();
  await expect(p.getByRole("button", { name: "Add question" })).toBeDisabled(); const questions = p.getByTestId("company-questions"); await questions.getByRole("button", { name: "Next page" }).click(); await expect(questions.getByText("CQ-12", { exact: true })).toBeVisible();
  await p.getByRole("tab", { name: "Retention" }).click(); await p.getByRole("button", { name: /More actions for/ }).first().click({ timeout: 30_000 });
  await p.getByRole("menuitem", { name: /Place legal hold/ }).click(); await expect(p.getByRole("dialog", { name: "Place legal hold" })).toBeVisible();
  expect(s.errors).toEqual([]); await s.close();
});

test("a request sent to Selvara that the company can now decide says so to the person who asked, beside Withdraw", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  expect((await api.call("POST", "team/owner-transfer", { userId: casey.id, reason: "Handing over before a long leave" }, jordan.cookie)).status).toBe(202); const sam = await api.member("sam@northwind.example", "admin", "Sam Reed");
  const s = await as(browser, api, jordan.cookie, "/ws/team/requests"); await expect(s.page.getByText("Withdraw this request and ask again: your company can now decide it.")).toBeVisible({ timeout: 30_000 }); await expect(s.page.getByRole("button", { name: /^Withdraw: / })).toBeEnabled(); await accessible(s.page);
  const crumb = s.page.getByRole("navigation", { name: "Breadcrumb" }).locator('[aria-current="page"]'); await expect(crumb).toHaveText("Requests"); await expect(s.page).toHaveTitle(/^Requests – /); await s.page.getByRole("tab", { name: "Duties" }).click(); await expect(crumb).toHaveText("Duties"); await expect(s.page).toHaveTitle(/^Duties – /); expect(s.errors).toEqual([]); await s.close();
  const o = await as(browser, api, sam.cookie, "/ws/team/requests"); await expect(o.page.getByText("Your company can now decide this. Ask Jordan Avery to withdraw it and ask again.")).toBeVisible({ timeout: 30_000 }); expect(o.errors).toEqual([]); await o.close();
});
