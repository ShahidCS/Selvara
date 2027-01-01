import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { COOKIE } from "@/server/core";
import { pstoreOf } from "@/server/closure";
import type { Account } from "@/server/billing";
import { testAuthenticator } from "../../tests/unit/passkeyHelper";
import { ApiServer, PW, settle } from "./apiServer";
import { still } from "../still";

/* The billing contact whose membership ended (owner decision 2026-12-29; SOD_MATRIX section 22), in the production screens
   (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins (apiServer.ts): a labelled warning beside the contact
   for the company and for platform staff, until the contact is changed. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/; const LEFT = "No longer a member";
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
async function as(browser: Browser, api: ApiServer, cookie: string, start: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto(start); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 }); await push(page, to);
  return { page, errors, close: () => ctx.close() };
}
async function superAdmin(api: ApiServer, email: string, person: string) {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, "super");
  const key = await testAuthenticator(api.d.site.rpId, api.origin); const st = (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const v = await api.call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
const contact = (api: ApiServer, name: string, email: string) => pstoreOf(api.d).tx({ id: null, name: "test", ip: "test" }, Date.now(), async (t) => {
  const acc: Account = { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan: "Starter", cycle: "Monthly", currency: "USD", country: "US", contact: { name, email }, address: "1 Test Street",
    method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: Date.now() };
  const r = await t.get("billing-account", api.company); if (r) await t.update("billing-account", api.company, acc, r.version); else await t.insert("billing-account", api.company, api.company, acc);
});
const accessible = async (p: Page) => {
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)).toEqual([]);
};

test("a warning stands beside the billing contact who left, for the company and in the Admin Console, until the contact is changed", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const dana = await superAdmin(api, "dana@platform.example", "Dana Reyes");
  await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const robin = await api.member("robin@northwind.example", "billing", "Robin Vale");
  const sam = await api.member("sam@northwind.example", "employee", "Sam Reyes"); await contact(api, "Sam Reyes", "sam@northwind.example");
  const at = { at: Date.now(), actor: "Test", action: "member.removed", target: "Sam Reyes", cat: "Access", space: "ws" as const, ip: "test", tenantId: api.company };
  expect(await api.dir.removeMember(api.company, "", sam.id, "Left the company", at.at, at)).toBe("ok");

  const r = await as(browser, api, robin.cookie, "/ws/billingws", "/ws/billingws");
  await expect(r.page.getByText(LEFT, { exact: true })).toBeVisible({ timeout: 30_000 }); await expect(r.page.getByText("Sam Reyes, sam@northwind.example")).toBeVisible();
  await expect(r.page.getByText("Invoices still go to this address. To change the contact, contact the Selvara team.")).toBeVisible(); await accessible(r.page);
  const d = await as(browser, api, dana, "/admin/customers", `/admin/billing/${encodeURIComponent(api.company)}`);
  await expect(d.page.getByText(LEFT, { exact: true })).toBeVisible({ timeout: 30_000 }); await expect(d.page.getByText("Ask the company for a new contact, then use Change account.", { exact: false })).toBeVisible(); await accessible(d.page);

  await contact(api, "Finance team", "finance@northwind.example"); // a mailbox that never was a member
  await push(r.page, "/ws/work"); await push(r.page, "/ws/billingws"); await expect(r.page.getByText("Finance team, finance@northwind.example")).toBeVisible({ timeout: 30_000 }); await expect(r.page.getByText(LEFT, { exact: true })).toHaveCount(0);
  expect((await api.call("GET", `admin/billing/accounts/${api.company}/contact`, {}, dana)).body).toEqual({ left: false });
  expect([...r.errors, ...d.errors]).toEqual([]); await r.close(); await d.close();
});
