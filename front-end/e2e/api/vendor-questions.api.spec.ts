import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { latestSession } from "../../tests/unit/elevationTestSession";
import { COOKIE } from "@/server/core";
import { pstoreOf } from "@/server/closure";
import { REFERENCE_PRICES, type Account, type PriceList } from "@/server/billing";
import type { AuditRow } from "@/server/types";
import { VENDOR_QUESTIONS_ADDON } from "@/lib/vendorQuestions";
import { testAuthenticator } from "../../tests/unit/passkeyHelper";
import { ApiServer, PW, settle } from "./apiServer";

/* Custom vendor questions (the paid add-on; owner decision of 2026-12-06, evening item 10), in the production screens
   (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins (apiServer.ts). An elevated super admin turns the
   add-on on for a company in the Admin Console with a reason and a ticket, audited in the platform's log and the company's; a company admin
   then adds the company's own questions in Team & Rules › Vendor rules, audited; turned off, the questions are kept and cannot be changed.
   tests/unit/vendorQuestions.test.ts covers every rule (the price's four-eyes change, the invoice line, the questionnaires sent, the
   vendor portal). Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const Q1 = "Do you keep a register of every subprocessor that handles our data?";
/** Q1 as it appears inside a row's name (its "?" is not a quantifier). */
const Q1_RE = Q1.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A platform super admin signed in with a synthetic passkey (registered at this first sign-in): id and the session cookie's value. */
async function superAdmin(api: ApiServer, email: string, person: string) {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, "super");
  const key = await testAuthenticator(api.d.site.rpId, api.origin);
  const st = (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const v = await api.call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  const cookie = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1]; if (!cookie) throw new Error(`sign-in failed: ${v.status} ${JSON.stringify(v.body)}`);
  return { id, cookie };
}
/** An elevation started now (the passkey step-up before it is proven in admin-batch3.test.ts). */
async function elevate(api: ApiServer, p: { id: string }, name: string) {
  const at = Date.now();
  const entry: AuditRow = { at, actor: name, actorId: p.id, tenantId: null, action: "platform.elevation.started", target: "FIN-7", cat: "Access", space: "admin", ip: "198.51.100.7" };
  expect(await api.d.plat.startElevation(p.id, { reason: "Turn on an add-on the customer ordered", ticket: "FIN-7", minutes: 30 }, at, entry, await latestSession(api.d.store, p.id))).not.toBeNull();
}
/** The price list in force with a price for the add-on (set through the four-eyes price change in the unit test), and the company's billing
 *  account without it, written as the platform keeps them. */
async function seed(api: ApiServer) {
  await pstoreOf(api.d).tx({ id: null, name: "test", ip: "test" }, Date.now(), async (t) => {
    await t.insert("billing-price", "current", null, { ...REFERENCE_PRICES, addOns: { [VENDOR_QUESTIONS_ADDON]: { monthly: 4900 } } } satisfies PriceList);
    await t.insert("billing-account", api.company, api.company, { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan: "Starter", cycle: "Monthly",
      currency: "USD", country: "US", contact: { name: "Accounts Team", email: "accounts@northwind.example" }, address: "1 Test Street", method: "Invoice and bank transfer",
      status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: Date.now() } satisfies Account);
  });
}
/** A page signed in as `cookie`, opened on `to` through the app's own navigation (as a click does); console errors are collected. */
async function as(browser: Browser, api: ApiServer, cookie: string, start: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto(start); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
  return { page, errors, close: () => ctx.close() };
}
const logged = (api: ApiServer, prefix: string) => api.store.auditLog.filter((x) => x.action.startsWith(prefix)).map((x) => `${x.tenantId ? "company" : "platform"}: ${x.actor}: ${x.action}: ${x.target}`);

test("custom vendor questions: a super admin turns the add-on on in the Admin Console, a company admin adds a question; turned off, it is kept and cannot be changed", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!); await seed(api);
  const dana = await superAdmin(api, "dana@platform.example", "Dana Reyes"); await elevate(api, dana, "Dana Reyes");
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");

  // without the add-on: the company admin is refused (deny by default) and the screen says why
  expect((await api.call("POST", "ws/vendor-questions", { text: Q1 }, jordan.cookie)).status).toBe(403);

  // the Admin Console: the company's billing account shows the add-on off, with its price; Dana turns it on with a reason and a ticket
  const d = await as(browser, api, dana.cookie, "/admin/customers", `/admin/billing/${encodeURIComponent(api.company)}`);
  const addOns = d.page.getByTestId("account-addons");
  await expect(addOns.getByText("US$49.00 a month")).toBeVisible({ timeout: 30_000 });
  await expect(addOns.getByText("Off", { exact: true })).toBeVisible();
  await addOns.getByRole("button", { name: "Turn on" }).click();
  const on = d.page.getByRole("dialog", { name: "Turn on Custom vendor questions" });
  await on.getByRole("button", { name: "Turn on" }).click();
  await expect(on.getByText("Give a reason of at least 15 characters and a ticket such as FIN-1234.")).toBeVisible(); // nothing sent without them
  await on.getByLabel(/^Reason/).fill("The customer ordered the add-on in writing");
  await on.getByLabel("Ticket reference").fill("FIN-7");
  await on.getByRole("button", { name: "Turn on" }).click();
  await expect(d.page.getByText("Custom vendor questions turned on for Northwind Payments")).toBeVisible({ timeout: 30_000 });
  await expect(addOns.getByText("On", { exact: true })).toBeVisible({ timeout: 30_000 });
  const ON = "northwind: Custom vendor questions turned on, 49.00 USD/month from the next invoice; reason: The customer ordered the add-on in writing; ticket FIN-7";
  await expect.poll(() => logged(api, "billing.addon.")).toEqual([`platform: Dana Reyes: billing.addon.enabled: ${ON}`, `company: Platform: billing.addon.enabled: ${ON}`]); // the company's log names the platform, not the person
  expect(d.errors).toEqual([]);

  // the company admin adds a question in Team & Rules › Vendor rules
  const j = await as(browser, api, jordan.cookie, "/ws/work", "/ws/team/vendors");
  const section = j.page.getByTestId("company-questions");
  await expect(section.getByText("Add-on on")).toBeVisible({ timeout: 30_000 });
  await expect(section.getByText("No company questions yet. Add one to ask it in every questionnaire sent from now on.")).toBeVisible();
  await section.getByRole("button", { name: "Add question" }).click();
  const add = j.page.getByRole("dialog", { name: "Add question" });
  await add.getByLabel(/^Question \(10 to 500 characters\)/).fill("Too short");
  await add.getByRole("button", { name: "Add question" }).click();
  await expect(add.getByText("Write the question in at least 10 characters.")).toBeVisible(); // the server's rule, checked before the request
  await add.getByLabel(/^Question \(10 to 500 characters\)/).fill(Q1);
  await add.getByLabel(/^Evidence to ask for when the answer is Yes/).fill("The current subprocessor register");
  await add.getByRole("button", { name: "Add question" }).click();
  await expect(j.page.getByText("CQ-1 added: asked in every questionnaire sent from now on")).toBeVisible({ timeout: 30_000 });
  const table = section.getByRole("table", { name: "Company questions" });
  await expect(table.getByRole("row", { name: new RegExp(`CQ-1 ${Q1_RE} The current subprocessor register Active`) })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => logged(api, "vendor.question.")).toEqual([`company: Jordan Avery: vendor.question.added: CQ-1: "${Q1}" (evidence when Yes: The current subprocessor register) by Jordan Avery`]);
  // the server decides: an owner cannot add one
  expect((await api.call("POST", "ws/vendor-questions", { text: "Do you review access to production every quarter?" }, owen.cookie)).status).toBe(403);
  expect(j.errors).toEqual([]); await j.close();

  // Dana turns it off: the company's question is kept, listed, and cannot be changed
  await d.page.reload(); await settle(d.page);
  await expect(addOns.getByText("On", { exact: true })).toBeVisible({ timeout: 60_000 });
  await addOns.getByRole("button", { name: "Turn off" }).click();
  const off = d.page.getByRole("dialog", { name: "Turn off Custom vendor questions" });
  await off.getByLabel(/^Reason/).fill("The customer cancelled the add-on in writing");
  await off.getByLabel("Ticket reference").fill("FIN-8");
  await off.getByRole("button", { name: "Turn off" }).click();
  await expect(d.page.getByText("Custom vendor questions turned off for Northwind Payments")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => logged(api, "billing.addon.disabled").length).toBe(2);
  expect(d.errors).toEqual([]); await d.close();

  const k = await as(browser, api, jordan.cookie, "/ws/work", "/ws/team/vendors");
  const kept = k.page.getByTestId("company-questions");
  await expect(kept.getByText("Add-on off")).toBeVisible({ timeout: 30_000 });
  await expect(kept.getByText(/Custom vendor questions is a paid add-on\. Ask the Selvara team to turn it on\. Your questions are kept/)).toBeVisible();
  await expect(kept.getByRole("button", { name: "Add question" })).toBeDisabled();
  await expect(kept.getByRole("table", { name: "Company questions" }).getByRole("row", { name: new RegExp(`CQ-1 ${Q1_RE}`) })).toBeVisible();
  expect((await api.call("POST", "ws/vendor-questions/CQ-1/retire", {}, jordan.cookie)).status).toBe(403);
  expect(k.errors).toEqual([]); await k.close();
});
