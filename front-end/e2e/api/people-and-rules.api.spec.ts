import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { closingText } from "@/components/kit/ClosingBanner";
import { ApiServer, settle } from "./apiServer";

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
  const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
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
  const until = Date.now() + 20 * 86_400_000; api.d.plat!.closingAccess = async () => [{ tenantId: api.company, ref: "northwind", name: "Northwind Payments", role: "admin", exportUntil: until }]; api.dir.companies.get(api.company)!.status = "Suspended";
  const s = await as(browser, api, jordan.cookie, "/ws/team/members"); const p = s.page;
  const transfer = p.getByRole("button", { name: "Transfer role" }); await expect(transfer).toBeDisabled({ timeout: 30_000 }); await expect(p.locator("fieldset[disabled]", { has: transfer })).toHaveAttribute("title", closingText(until));
  await expect(p.getByRole("button", { name: "Appoint deputy" })).toBeDisabled(); await expect(p.getByRole("button", { name: /More actions for Casey Morgan/ })).toBeDisabled(); await accessible(p);
  for (const [tab, name] of [["Invitations", "Invite"], ["Sign-in protection", "Save domains"], ["Governance", "Change: Longest acceptance"], ["Duties", "Add a duty: Casey Morgan"], ["Support access", "Give support access"]] as const) {
    await p.getByRole("tab", { name: tab, exact: true }).click(); await expect(p.getByRole("button", { name, exact: tab === "Invitations" }).first(), tab).toBeDisabled({ timeout: 30_000 });
  }
  await p.getByRole("tab", { name: "Retention" }).click(); await p.getByRole("button", { name: /More actions for/ }).first().click({ timeout: 30_000 });
  await p.getByRole("menuitem", { name: /Place legal hold/ }).click(); await expect(p.getByRole("dialog", { name: "Place legal hold" })).toBeVisible();
  expect(s.errors).toEqual([]); await s.close();
});
