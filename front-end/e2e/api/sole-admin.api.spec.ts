import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { COOKIE } from "@/server/core";
import { pstoreOf } from "@/server/closure";
import type { Account } from "@/server/billing";
import type { SsoConnection } from "@/server/sso/connection";
import { settleRequirement } from "@/server/sso/planPause";
import { withSetting } from "@/lib/governance";
import { ApiServer, PW, settle } from "./apiServer";
import { still } from "../still";

/* Two owner decisions of 2026-12-29 in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): the reset of a company's only admin, confirmed by a contact on record (SOD_MATRIX section 4), and "Single sign-on
   required" paused for the plan (section 38). Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
async function as(browser: Browser, api: ApiServer, cookie: string, start: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto(start); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 }); await push(page, to);
  return { page, errors, close: () => ctx.close() };
}
const accessible = async (p: Page) => {
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)).toEqual([]);
};
async function staff(api: ApiServer, email: string, person: string, role: "super" | "support") {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, role); if (role === "super") return { id, cookie: "" };
  const st = (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string }; const v = await api.call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await api.code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const plan = (api: ApiServer, name: string) => pstoreOf(api.d).tx({ id: null, name: "test", ip: "test" }, Date.now(), async (t) => {
  const acc: Account = { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan: name, cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Taylor Quinn", email: "accounts@northwind.example" }, address: "1 Test Street",
    method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: Date.now() };
  const r = await t.get("billing-account", api.company); if (r) await t.update("billing-account", api.company, acc, r.version); else await t.insert("billing-account", api.company, api.company, acc);
});

test("support asks for the reset of a company's only admin with the contact on record who confirmed it", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); await api.member("robin@northwind.example", "admin", "Robin Vale"); await plan(api, "Starter");
  await staff(api, "ravi@platform.example", "Ravi Shah", "super"); const drew = await staff(api, "drew@platform.example", "Drew Hale", "support");
  const s = await as(browser, api, drew.cookie, "/admin/customers", "/admin/mfa"); const p = s.page;
  await p.getByRole("button", { name: /More actions|Actions/ }).last().click({ timeout: 30_000 }); await p.getByRole("menuitem", { name: "Request an MFA reset" }).click();
  const box = p.getByRole("dialog", { name: "Request an MFA reset" }); await expect(box.getByText("This company has no other active Company Admin", { exact: false })).toBeVisible();
  await expect(box.getByText(/Billing contact not available\. .*last 30 days/)).toBeVisible({ timeout: 30_000 }); await accessible(p);
  if (process.env.SHOT_DIR) await box.screenshot({ path: `${process.env.SHOT_DIR}/sole-admin.png` });
  for (const c of [/Called the person back/, /A contact on record confirmed/, /Checked a government ID/, /I called this contact/, /not the person who is locked out/]) await box.getByRole("checkbox", { name: c }).check();
  await box.getByLabel("Contact's name").fill("Morgan Ellis"); await box.getByLabel("Record that names them").fill("MSA-2026-0142"); await box.getByLabel("Date of that record").fill("2026-03-02");
  await box.getByLabel("Ticket reference").fill("SEC-77"); await box.getByLabel(/What you verified/).fill("Checked the identity document"); await box.getByRole("button", { name: "Request reset" }).click();
  await expect(box).toBeHidden({ timeout: 30_000 }); await p.getByRole("tab", { name: "Requests" }).click();
  await expect(p.getByText("Reset MFA of Robin Vale", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  expect(s.errors).toEqual([]); await s.close();
});

test("the requirement shows as paused without the plan, and as still paused with the people it would lock out when the plan is back", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); await api.member("riley@elsewhere.example", "analyst", "Riley Chen"); const now = Date.now();
  api.dir.domainRows.push({ id: "dom-1", tenantId: api.company, domain: "northwind.example", status: "Verified", challenge: "t", createdBy: "test", lastCheckAt: null, failures: 0, createdAt: now, verifiedAt: now });
  const c: SsoConnection = { id: "conn-1", protocol: "oidc", status: "Active", issuer: "https://idp.example.test/x", clientId: "c", secret: "", secretHint: "", createdBy: "test", createdAt: now, updatedBy: "test", updatedAt: now, adminSignIn: { at: now, by: "Jordan Avery", byId: jordan.id }, breakGlass: [{ userId: jordan.id, name: "Jordan Avery" }] };
  await api.d.ws.tx({ id: "", name: "System", role: "system", tenantId: api.company, ip: "system" }, now, (t) => t.insert("sso-connection", "main", c));
  await api.dir.setGovernance(api.company, "", withSetting((await api.dir.governanceOf(api.company)).company, "sso.enforce", "all", { by: "test", byId: "" }, now), now, { at: now, actor: "test", action: "governance.set", target: "sso.enforce", cat: "Access", space: "ws", ip: "test", tenantId: api.company });
  await plan(api, "Starter"); await settleRequirement(api.d, api.company, "test");
  const s = await as(browser, api, jordan.cookie, "/ws/work", "/ws/team/sso"); const p = s.page;
  await expect(p.getByText("Paused", { exact: true })).toBeVisible({ timeout: 30_000 }); await expect(p.getByText("Break-glass admins", { exact: false }).first()).toBeVisible(); await accessible(p);
  if (process.env.SHOT_DIR) await p.screenshot({ path: `${process.env.SHOT_DIR}/sso-paused.png` });
  await plan(api, "Enterprise"); await settleRequirement(api.d, api.company, "test"); await push(p, "/ws/work"); await push(p, "/ws/team/sso");
  await expect(p.getByText("Still paused", { exact: true })).toBeVisible({ timeout: 30_000 }); await expect(p.getByText(/Riley Chen/).first()).toBeVisible(); await accessible(p);
  if (process.env.SHOT_DIR) await p.screenshot({ path: `${process.env.SHOT_DIR}/sso-held.png` });
  expect(s.errors).toEqual([]); await s.close();
});
