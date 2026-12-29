import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { MemoryHelpDesk } from "@/server/helpdesk";
import { ApiServer, confirmItsYou, settle } from "./apiServer";

/* The Billing admin role (owner decision 2026-12-06, docs/architecture/DECISIONS.md), in the production screens (NEXT_PUBLIC_API_MODE=http)
   against the real server code over the in-memory stand-ins (apiServer.ts). A Billing admin's sidebar shows My Work and Settings, whose menu
   holds Billing & Invoices and Your account only; the Help centre opens; any other module's address turns them back to Billing & Invoices
   with the reason, and the server refuses its data. Granting the role from Team & Rules is a request a second, different admin approves.
   tests/unit/billingAdmin.test.ts covers every route. Synthetic data only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;

/** A page signed in as `cookie`, opened on `start` (a page the role opens), console errors collected. A full load goes through the sign-in
 *  page on to the role's start page (apiServer.ts, settle), so any other page is then opened through the app's own navigation, as a click does. */
async function as(browser: Browser, api: ApiServer, cookie: string, start: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto(start); await settle(page);
  if (new URL(page.url()).pathname !== start) { await push(page, start); await expect(page).toHaveURL(new RegExp(`${start}$`), { timeout: 30_000 }); }
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  return { page, errors, close: () => ctx.close() };
}
const heading = (page: Page) => page.locator("main#content h1").first();

test("a Billing admin sees Billing, My Work, Help and their own account, and is turned back from any other module", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); api.d.help = new MemoryHelpDesk(api.store);
  await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const robin = await api.member("robin@northwind.example", "billing", "Robin Vale");
  const r = await as(browser, api, robin.cookie, "/ws/billingws");
  await expect(r.page).toHaveURL(/\/ws\/billingws$/);
  await expect(heading(r.page)).toHaveText("Billing & Invoices");
  await expect(r.page.getByText("No billing account yet")).toBeVisible({ timeout: 30_000 }); // the company's own billing, loaded from the server
  // the sidebar: My Work, and Settings (which opens on Billing & Invoices); nothing else
  await expect(r.page.locator("#sidebar .nav-item .lbl")).toHaveText(["My Work", "Settings"]);
  const menu = r.page.locator("nav.settings-menu");
  await expect(menu.locator(".settings-sec-h")).toHaveText(["Company", "Your account"]);
  await expect(menu.locator(".settings-sec").first().locator("li")).toHaveText(["Billing & Invoices"]);
  // My Work loads (nothing to acknowledge, no Overview link)
  await r.page.locator("#sidebar .nav-item", { hasText: "My Work" }).click();
  await expect(r.page).toHaveURL(/\/ws\/work$/);
  await expect(heading(r.page)).toHaveText("My Work", { timeout: 30_000 });
  await expect(r.page.locator("main#content").getByRole("button", { name: /Overview/ })).toHaveCount(0); // the sidebar's group heading is not a link
  // the Help centre, from the top bar's help menu
  await r.page.getByRole("button", { name: "Help", exact: true }).click();
  await r.page.getByRole("menuitem", { name: "Help centre" }).click();
  await expect(r.page).toHaveURL(/\/help$/);
  await expect(heading(r.page)).toHaveText("Help centre", { timeout: 30_000 });
  // their own account
  await push(r.page, "/auth/profile");
  await expect(r.page).toHaveURL(/\/auth\/profile$/);
  await expect(heading(r.page)).toBeVisible({ timeout: 30_000 });
  // another module: turned back to their landing page, with the reason; the server refuses its data whatever the screen does
  await push(r.page, "/ws/risk");
  await expect(r.page).toHaveURL(/\/ws\/billingws$/, { timeout: 30_000 });
  await expect(r.page.getByText("Your role does not open Risk Register.")).toBeVisible();
  for (const path of ["ws/data/risk", "ws/data/overview", "team/members"]) expect((await api.call("GET", path, {}, robin.cookie)).status, path).toBe(403);
  expect(r.errors).toEqual([]); await r.close();
});

test("granting the Billing admin role from Team & Rules is a request a second, different admin approves", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const alex = await api.member("alex@northwind.example", "employee", "Alex Kim");
  const j = await as(browser, api, jordan.cookie, "/ws/team/members");
  // gap G4 added "Set manager", so a member's row actions sit in its More actions menu (the kit's RowActions)
  await j.page.getByRole("button", { name: "More actions for Alex Kim" }).click({ timeout: 30_000 });
  await j.page.getByRole("menuitem", { name: "Change role: Alex Kim" }).click();
  const dlg = j.page.getByRole("dialog");
  await dlg.getByRole("button", { name: /^Workspace role: / }).click();
  await dlg.getByRole("option", { name: "Billing admin" }).click();
  await expect(dlg.getByText("Giving the Billing admin role needs a second admin's approval.", { exact: false })).toBeVisible();
  await dlg.getByRole("button", { name: "Request change" }).click();
  await confirmItsYou(j.page, api, "jordan@northwind.example", j.errors); // BP-029
  await expect(j.page.getByText(/Request sent: a second admin approves the change to Billing admin for Alex Kim/)).toBeVisible({ timeout: 30_000 });
  const role = () => api.dir.memberships.find((m) => m.userId === alex.id)?.role;
  expect(role()).toBe("employee"); // nothing changes on request
  const req = ((await api.call("GET", "team/approvals", {}, jordan.cookie)).body as { id: string; title: string; status: string }[]).find((x) => x.title === "Grant Billing admin to Alex Kim")!;
  expect(req.status).toBe("Pending");
  expect((await api.call("POST", `team/approvals/${req.id}/approve`, { reason: "Alex takes over the invoices" }, jordan.cookie)).status).toBe(403); // never their own
  expect((await api.approve("team/approvals", req.id, "Alex takes over the invoices", "casey@northwind.example", casey.cookie)).body).toEqual({ status: "Approved" });
  expect(role()).toBe("billing");
  expect(api.store.auditLog.filter((x) => x.action === "member.role.changed").map((x) => x.target)).toEqual(["Alex Kim: employee → billing; requested by Jordan Avery, approved by Casey Morgan"]);
  expect(j.errors).toEqual([]); await j.close();
});
