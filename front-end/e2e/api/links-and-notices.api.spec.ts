import { expect, test, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* The production screens against the real server code (apiServer.ts):
   - a link that names another company offers the switch to its active member, and is "not found" for every other code;
   - a notice opens its record as it is now, without a browser reload, and My Work follows; what is typed on the open page stays.
   Synthetic people and companies only. */
const due = () => new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
const ok = async (api: ApiServer, path: string, body: Record<string, unknown>, cookie: string) => { const r = await api.call("POST", path, body, cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body as Record<string, unknown>; };
const main = (page: Page) => page.locator("main#content");
async function ask(api: ApiServer, assigneeId: string, cookie: string, title = "Backup restore test") {
  const c = await ok(api, "ws/controls", { title, domain: "Operations" }, cookie); return String((await ok(api, "ws/evidence-requests", { controlId: c.id, assigneeId, due: due(), instructions: "The latest restore log" }, cookie)).id);
}

test("a link of another company offers the switch; any other code is not found", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const other = api.dir.addCompany("contoso", "Contoso Bank");
  const dana = await api.member("dana@example.test", "employee", "Dana Reyes"); const casey = await api.member("casey@example.test", "admin", "Casey Morgan"); const id = await ask(api, dana.id, casey.cookie);
  api.dir.addMember(other, dana.id, "employee"); await ok(api, "auth/company", { company: "contoso" }, dana.cookie);
  const page = await (await browser.newContext()).newPage(); await api.serve(page, dana.cookie); await page.goto("/ws/work"); await settle(page);
  await page.goto(`/ws/work/${id}?company=northwind`); await expect(main(page)).toContainText("This link is for Northwind Payments", { timeout: 60_000 }); await expect(main(page)).toContainText("You are working in Contoso Bank");
  await main(page).getByRole("button", { name: "Stay in Contoso Bank" }).click(); await expect(main(page).locator("h1")).toBeVisible();
  for (const code of ["globex", "nobody"]) { await page.goto(`/ws/work/${id}?company=${code}`); await expect(main(page)).toContainText("Page not found", { timeout: 60_000 }); await expect(main(page)).not.toContainText(/globex|nobody|Northwind/i); }
  await page.goto(`/ws/work/${id}?company=northwind`); await main(page).getByRole("button", { name: "Switch to Northwind Payments" }).click();
  await expect(main(page)).toContainText("The latest restore log", { timeout: 60_000 }); await expect(page.locator("#topbar")).toContainText("Northwind Payments"); expect(new URL(page.url()).search).toBe("");
  await page.context().close();
});

test("a new notice opens its record without a reload; typed text on the page stays", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const dana = await api.member("dana@example.test", "admin", "Dana Reyes"); const casey = await api.member("casey@example.test", "admin", "Casey Morgan");
  const page = await (await browser.newContext()).newPage(); await api.serve(page, dana.cookie); await page.goto("/ws/work"); await settle(page); await expect(main(page).locator("h1").first()).toBeVisible({ timeout: 60_000 });
  const id = await ask(api, dana.id, casey.cookie);
  const open = async (text: RegExp) => { await page.locator("header#topbar").getByRole("button", { name: /notification/i }).first().click(); await page.getByRole("dialog").getByRole("button", { name: text }).first().click(); };
  await open(/asked you for evidence/); await expect(main(page)).toContainText("The latest restore log", { timeout: 60_000 }); expect(new URL(page.url()).pathname).toBe(`/ws/work/${id}`);
  await page.locator("#sidebar").getByRole("link", { name: /My Work/ }).click(); await expect(main(page)).toContainText("Backup restore test");
  // text typed on an issue's page stays when the person returns to the tab, and is there after they decide not to leave
  const issue = String((await ok(api, "ws/issues", { title: "Firewall rule left open", sev: "Low", ownerId: dana.id, due: due() }, casey.cookie)).id); await page.goto(`/ws/issues/${issue}`);
  await expect(main(page).locator("h1")).toContainText("Firewall rule left open", { timeout: 60_000 }); expect(new URL(page.url()).pathname).toBe(`/ws/issues/${issue}`);
  const box = page.getByLabel("Root cause", { exact: true }); await box.fill("The change was made outside its window."); await page.evaluate(() => { window.dispatchEvent(new Event("focus")); }); await page.waitForTimeout(1_000); await expect(box).toHaveValue("The change was made outside its window.");
  await page.context().close();
});

test("a risk's notice shows the risk again after the person moved on within the register", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const owen = await api.member("owen@example.test", "owner", "Owen Hart"); const casey = await api.member("casey@example.test", "admin", "Casey Morgan");
  const id = String((await ok(api, "ws/risks", { title: "Legacy VPN", desc: "Remote access", cat: "Technology", ownerId: casey.id, l: 3, i: 3, rl: 1, ri: 3 }, casey.cookie)).id);
  await ok(api, `ws/risks/${id}/owner`, { ownerId: owen.id, reason: "Owen runs the network team now" }, casey.cookie);
  const page = await (await browser.newContext()).newPage(); await api.serve(page, owen.cookie); await page.goto("/ws/work"); await settle(page);
  const open = async () => { await page.locator("header#topbar").getByRole("button", { name: /notification/i }).first().click(); await page.getByRole("dialog").getByRole("button", { name: new RegExp(id) }).first().click(); };
  const reg = page.getByRole("tab", { name: "Register", exact: true });
  await open(); await expect(page.locator("#riskDetail")).toContainText("Legacy VPN", { timeout: 60_000 }); expect(new URL(page.url()).pathname).toBe(`/ws/risk/${id}`);
  await page.getByRole("tab", { name: "Dashboard", exact: true }).click(); await expect(reg).toHaveAttribute("aria-selected", "false");
  await open(); await expect(reg).toHaveAttribute("aria-selected", "true"); await expect(page.locator("#riskDetail")).toContainText("Legacy VPN");
  await page.context().close();
});
