import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import type { Account, Invoice } from "@/server/billing";
import { CLOSURE_REC } from "@/server/closure";
import { COOKIE } from "@/server/core";
import { MemoryHelpDesk } from "@/server/helpdesk";
import { MemoryPlatStore, type PTx } from "@/server/platstore";
import type { AuditRow } from "@/server/types";
import { latestSession } from "../../tests/unit/elevationTestSession";
import { testAuthenticator } from "../../tests/unit/passkeyHelper";
import { ApiServer, PW, settle } from "./apiServer";

/* What the Admin Console, the Help centre and Billing & Invoices offer each role, in the production screens against the real server code over
   the in-memory stand-ins: only actions the server would take, in words for the person who reads them. Synthetic data only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
async function as(browser: Browser, api: ApiServer, cookie: string, to: string, width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } }); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !/_clientMiddlewareManifest/.test(m.text())) errors.push(m.text().slice(0, 400)); }); page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto(to); await settle(page);
  if (new URL(page.url()).pathname !== to) { await push(page, to); await expect(page).toHaveURL(new RegExp(`${to}$`), { timeout: 30_000 }); }
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  return { page, errors, close: () => ctx.close() };
}
const cookieOf = (v: { cookies?: string[]; status: number }) => { const c = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1]; if (!c) throw new Error(`sign-in failed: ${v.status}`); return c; };
async function account(api: ApiServer, email: string, person: string, role: "super" | "support") {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, role); return id;
}
async function support(api: ApiServer) {
  const email = "sam@platform.example"; await account(api, email, "Sam Hayes", "support"); const st = await api.call("POST", "auth/sign-in", { email, password: PW });
  return cookieOf(await api.call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await api.code(email) }));
}
async function superAdmin(api: ApiServer, email: string, person: string, elevated = true) {
  const id = await account(api, email, person, "super"); const key = await testAuthenticator(api.d.site.rpId, api.origin); const st = (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const cookie = cookieOf(await api.call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) })); const at = Date.now();
  const entry: AuditRow = { at, actor: person, actorId: id, tenantId: null, action: "platform.elevation.started", target: "OPS-7", cat: "Access", space: "admin", ip: "198.51.100.7" };
  if (elevated) expect(await api.d.plat.startElevation(id, { reason: "Reviewing platform requests today", ticket: "OPS-7", minutes: 30 }, at, entry, await latestSession(api.d.store, id))).not.toBeNull();
  return { id, cookie };
}
const world = (origin: string) => { const api = new ApiServer(origin); api.d.help = new MemoryHelpDesk(api.store); return api; };
const plat = <T,>(api: ApiServer, work: (t: PTx) => Promise<T>) => (api.d.pstore ??= new MemoryPlatStore(api.store)).tx({ id: null, name: "test", ip: "test" }, Date.now(), work);
const DAY = 86_400_000;
async function bill(api: ApiServer, over: Partial<Account> = {}) {
  const acc: Account = { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan: "Professional", cycle: "Monthly", currency: "USD", country: "GB", contact: { name: "Blair Lane", email: "blair@northwind.example" }, address: "123 Test Street", method: "Bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "Ravi Shah", at: Date.now(), ...over };
  await plat(api, (t) => t.insert("billing-account", api.company, api.company, acc));
}

test("support reads what it can do on each page, and is offered nothing it can never do", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); await api.member("casey@northwind.example", "admin", "Casey Morgan"); await api.member("jordan@northwind.example", "admin", "Jordan Avery"); await superAdmin(api, "ravi@platform.example", "Ravi Shah"); await bill(api);
  const s = await as(browser, api, await support(api), "/admin/customers"); const main = s.page.locator("main#content");
  await expect(main.getByText("Support accounts answer support questions and open support sessions here.")).toBeVisible({ timeout: 30_000 }); await expect(main.getByRole("button", { name: /Northwind Payments/ }).last()).toBeVisible();
  await expect(main.getByRole("tab")).toHaveText(["Companies", "Requests", "Closures", "Support access", "Support questions"]); await expect(main.getByText("Create a company")).toHaveCount(0);
  await main.getByRole("button", { name: /Northwind Payments/ }).last().click(); await expect(s.page.getByRole("menuitem", { name: /^Suspend/ })).toHaveAttribute("title", "Support accounts read only"); await s.page.keyboard.press("Escape");
  await push(s.page, "/admin/customers/assisted"); await expect(main.getByRole("tab", { name: "Companies" })).toHaveAttribute("aria-selected", "true"); await expect(main.getByText("Not permitted.")).toHaveCount(0);
  await push(s.page, "/admin/mfa"); await expect(main.getByText("You can ask for an MFA reset or a password recovery here.")).toBeVisible({ timeout: 30_000 }); await expect(main.getByText("Read-only.")).toHaveCount(0);
  await main.getByRole("button", { name: "Actions for Casey Morgan, Northwind Payments" }).click(); await s.page.getByRole("menuitem", { name: /Request an MFA reset/ }).click();
  await expect(s.page.getByRole("dialog").getByText(/recovery codes and passkeys are removed/)).toBeVisible(); await s.page.keyboard.press("Escape");
  await push(s.page, `/admin/billing/${api.company}`); await expect(s.page).toHaveTitle("Northwind Payments – Billing – Selvara", { timeout: 30_000 }); await expect(s.page.locator("nav.crumbs .cur")).toHaveText("Northwind Payments");
  expect(s.errors).toEqual([]); await s.close();
});

test("a support session the company ends closes on screen, and says who ended it", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const sam = await support(api);
  const give = async () => ((await api.call("POST", "team/support/grants", { reason: "Help with an import question", hours: 8 }, jordan.cookie)).body as { id: string }).id;
  const open = async () => expect((await api.call("POST", "admin/support/open", { ref: "northwind", reason: "Support for a company question", ticket: "SUP-1", minutes: 15 }, sam)).status).toBe(200);
  const first = await give(); await open(); const s = await as(browser, api, sam, "/admin/customers/support"); const main = s.page.locator("main#content"); const banner = main.getByText("Support session in Northwind Payments", { exact: false }).first(); const said = main.getByText("Northwind Payments ended this access.", { exact: false });
  await expect(banner).toBeVisible({ timeout: 30_000 }); await api.call("POST", `team/support/grants/${first}/revoke`, {}, jordan.cookie);
  await main.getByRole("tab", { name: "Audit log" }).click(); await expect(said).toBeVisible({ timeout: 30_000 }); await expect(main.getByRole("button", { name: "End session" })).toHaveCount(0);
  const second = await give(); await open(); await push(s.page, "/admin/mfa"); await push(s.page, "/admin/customers/support"); await expect(main.getByRole("table", { name: "Audit log" })).toBeVisible({ timeout: 30_000 });
  await api.call("POST", `team/support/grants/${second}/revoke`, {}, jordan.cookie); await main.getByRole("button", { name: "End session" }).click(); await expect(said).toBeVisible({ timeout: 30_000 }); await expect(main.getByRole("button", { name: "End session" })).toHaveCount(0); await s.close();
});

test("a super admin is led from a closing company to its closure, and cannot send what the server refuses", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const ravi = await superAdmin(api, "ravi@platform.example", "Ravi Shah"); const now = Date.now();
  await api.call("POST", "team/support/grants", { reason: "Help with an import question", hours: 8 }, jordan.cookie); const contoso = api.dir.addCompany("contoso", "Contoso Test"); api.dir.companies.get(contoso)!.status = "Suspended";
  await plat(api, (t) => t.insert(CLOSURE_REC, contoso, contoso, { tenantId: contoso, ref: "contoso", name: "Contoso Test", status: "Window", reason: "Contract ended in January", ticket: "OPS-1", requestedBy: "Erin Hale", approvedBy: "Ravi Shah", approvalId: "a1", approvedAt: now, exportUntil: now + 30 * DAY, previousStatus: "Active" }));
  const r = await as(browser, api, ravi.cookie, "/admin/customers/requests"); const main = r.page.locator("main#content"); await expect(main.getByText(/erasing an account, switching on retention deletion/)).toBeVisible({ timeout: 30_000 });
  const crumb = r.page.getByRole("navigation", { name: "Breadcrumb" }).locator('[aria-current="page"]'); await expect(crumb).toHaveText("Requests"); await expect(r.page).toHaveTitle(/^Requests – /); // the tab by its name, also after another is chosen
  await main.getByRole("tab", { name: "Companies" }).click(); await expect(crumb).toHaveText("Companies"); await expect(r.page).toHaveTitle(/^Companies – /); const row = main.getByRole("row", { name: /Contoso Test/ }); await expect(row.getByText("Closing: export window open")).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button").last().click(); await expect(r.page.getByRole("menuitem", { name: /Reactivate|Clos/ })).toHaveText(["Open Closures"]); await r.page.getByRole("menuitem", { name: /Open Closures/ }).click();
  await expect(main.getByRole("tab", { name: "Closures" })).toHaveAttribute("aria-selected", "true"); await expect(main.getByRole("row", { name: /Contoso Test/ })).toBeVisible();
  await main.getByRole("tab", { name: "Support access" }).click(); await expect(main.getByRole("button", { name: "Open a support session: Northwind Payments" })).toBeDisabled({ timeout: 30_000 }); await expect(main.getByText(/End your elevation first/)).toBeVisible();
  await push(r.page, "/admin/security"); await expect(main.getByRole("link", { name: "Customers & Usage, Requests" }).first()).toHaveAttribute("href", "/admin/customers/requests", { timeout: 30_000 }); expect(r.errors).toEqual([]); await r.close();
});

test("a Billing admin reads the whole invoice number and due date, asks to keep the plan, and opens a support answer from its notice", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const blair = await api.member("blair@northwind.example", "billing", "Blair Lane"); const sam = await support(api); const at = Date.now();
  await bill(api, { pendingPlan: { plan: "Starter", requestedBy: "Blair Lane", at, source: "PR-0" } }); const id = "INV-202612-NORTHWIND-0001";
  const inv = { id, tenantId: api.company, ref: "northwind", company: "Northwind Payments", from: "2026-12-01", to: "2026-12-31", issuedAt: at, dueAt: at + 30 * DAY, currency: "USD", lines: [{ text: "Professional plan", qty: 1, unit: 249_900, amount: 249_900 }], subtotal: 249_900, taxType: "VAT", taxRate: 20, tax: 49_980, total: 299_880, rate: { perUsd: 1, source: "fixed", lockedAt: at }, status: "Open", paid: 0, credited: 0, refunded: 0, writtenOff: 0, providerPaid: 0 } as Invoice;
  await plat(api, (t) => t.insert("billing-invoice", id, api.company, inv));
  const b = await as(browser, api, blair.cookie, "/ws/billingws"); const main = b.page.locator("main#content"); const row = main.getByRole("row", { name: new RegExp(id) }); await expect(row).toBeVisible({ timeout: 30_000 });
  for (const text of [id, new Date(inv.dueAt).toISOString().slice(0, 10)]) { const cell = row.getByText(text, { exact: true }); await expect(cell).toBeVisible(); expect(await cell.evaluate((e) => { const td = e.closest("td")!; return td.scrollWidth <= td.clientWidth + 1 && e.getBoundingClientRect().right <= td.getBoundingClientRect().right + 1; }), text).toBe(true); }
  await expect(main.getByRole("columnheader", { name: "Period" })).toHaveCount(0);
  await main.getByRole("button", { name: "Change plan" }).click(); const dlg = b.page.getByRole("dialog"); await expect(dlg.getByRole("radio", { name: /^Starter \(from your next period\)/ })).toBeDisabled();
  await dlg.getByRole("radio", { name: /^Professional \(current; choose it to keep it\)/ }).check(); await dlg.getByRole("button", { name: "Request to keep Professional" }).click(); await expect(dlg).toHaveCount(0, { timeout: 30_000 }); await expect(main.getByText(/waiting for the Selvara team/)).toBeVisible({ timeout: 30_000 });
  const q = ((await api.call("POST", "help/questions", { subject: "Where is my invoice?", body: "I cannot find it.", topic: "billing" }, blair.cookie)).body as { question: { id: string; ref: string } }).question;
  expect((await api.call("POST", `admin/help/${q.id}/answer`, { text: "Under Billing & Invoices.", seen: Date.now() }, sam)).status).toBe(200); const notice = api.store.notices.find((n) => n.userId === blair.id && n.text.includes(q.ref))!; expect(notice.tenantId).toBe(api.company);
  await push(b.page, notice.link!); await expect(main.getByText("Under Billing & Invoices.")).toBeVisible({ timeout: 30_000 }); await expect(b.page.locator("nav.crumbs .cur")).toHaveText("My questions");
  await push(b.page, "/help/getting-started"); await push(b.page, "/help/billing"); await expect(main.getByRole("button", { name: "Open Billing & Invoices" })).toBeVisible({ timeout: 30_000 }); await push(b.page, "/help/invite"); await expect(main.getByRole("heading", { level: 1 })).toHaveText(/Invite people/); await expect(main.getByRole("button", { name: "Open Team & Rules" })).toHaveCount(0);
  expect(b.errors).toEqual([]); await b.close();
});

test("a super admin reads what deciding a request to keep the plan does, and the whole invoice number and due date", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const blair = await api.member("blair@northwind.example", "billing", "Blair Lane"); const ravi = await superAdmin(api, "ravi@platform.example", "Ravi Shah"); const at = Date.now(); const id = "INV-202612-NORTHWIND-0001";
  await bill(api, { pendingPlan: { plan: "Starter", requestedBy: "Blair Lane", at, source: "PR-0" } }); expect((await api.call("POST", "ws/billing/plan-request", { plan: "Professional" }, blair.cookie)).status).toBe(200);
  const inv = { id, tenantId: api.company, ref: "northwind", company: "Northwind Payments", from: "2026-12-01", to: "2026-12-31", issuedAt: at, dueAt: at + 30 * DAY, currency: "USD", lines: [], subtotal: 249_900, taxType: "VAT", taxRate: 20, tax: 49_980, total: 299_880, rate: { perUsd: 1, source: "fixed", lockedAt: at }, status: "Open", paid: 0, credited: 0, refunded: 0, writtenOff: 0, providerPaid: 0 } as unknown as Invoice;
  await plat(api, (t) => t.insert("billing-invoice", id, api.company, inv));
  const r = await as(browser, api, ravi.cookie, "/admin/billing/plans"); const main = r.page.locator("main#content"); await expect(main.getByText("(cancels the change to Starter)", { exact: false })).toBeVisible({ timeout: 30_000 });
  await main.getByRole("button", { name: "Decline keeping Professional for Northwind Payments" }).click(); const dlg = r.page.getByRole("dialog", { name: "Decline keeping Professional" }); await expect(dlg.getByText(/^The change to Starter still applies/)).toBeVisible(); await dlg.getByRole("button", { name: "Cancel" }).click();
  await main.getByRole("button", { name: "Accept keeping Professional for Northwind Payments" }).click(); const yes = r.page.getByRole("dialog", { name: "Accept keeping Professional" }); await expect(yes.getByText("The company keeps Professional. Its pending change to Starter is cancelled.")).toBeVisible();
  await yes.getByLabel(/Reason/).fill("Agreed with the account team"); await yes.getByRole("button", { name: "Accept" }).click(); await expect(yes).toHaveCount(0, { timeout: 30_000 }); await expect(main.getByText("No plan requests")).toBeVisible({ timeout: 30_000 });
  await main.getByRole("tab", { name: "Invoices" }).click(); const row = main.getByRole("row", { name: new RegExp(id) }); await expect(row).toBeVisible({ timeout: 30_000 });
  for (const text of [id, new Date(inv.dueAt).toISOString().slice(0, 10)]) expect(await row.getByText(text, { exact: true }).evaluate((e) => { const td = e.closest("td")!; return td.scrollWidth <= td.clientWidth + 1 && e.getBoundingClientRect().right <= td.getBoundingClientRect().right + 1; }), text).toBe(true);
  expect(r.errors).toEqual([]); await r.close();
});

test("My questions reads a question again when its notice is opened from the page itself", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const blair = await api.member("blair@northwind.example", "billing", "Blair Lane"); const sam = await support(api);
  const q = ((await api.call("POST", "help/questions", { subject: "Where is my invoice?", body: "I cannot find it.", topic: "billing" }, blair.cookie)).body as { question: { id: string } }).question;
  const b = await as(browser, api, blair.cookie, "/help/questions"); const main = b.page.locator("main#content"); await expect(main.getByText("I cannot find it.")).toBeVisible({ timeout: 30_000 });
  expect((await api.call("POST", `admin/help/${q.id}/answer`, { text: "Under Billing & Invoices.", seen: Date.now() }, sam)).status).toBe(200); await expect(main.getByText("Under Billing & Invoices.")).toHaveCount(0);
  await push(b.page, `/help/questions/${q.id}`); await expect(main.getByText("Under Billing & Invoices.")).toBeVisible({ timeout: 30_000 }); expect(b.errors).toEqual([]); await b.close();
});

test("a question's notice opens the question again after the person closed its card", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const blair = await api.member("blair@northwind.example", "billing", "Blair Lane"); const sam = await support(api); const ids: string[] = [];
  for (const subject of ["Where is my invoice?", "How do I add a passkey?"]) ids.push(((await api.call("POST", "help/questions", { subject, body: "I looked in the guides.", topic: "billing" }, blair.cookie)).body as { question: { id: string } }).question.id);
  expect((await api.call("POST", `admin/help/${ids[0]}/answer`, { text: "Under Billing & Invoices.", seen: Date.now() }, sam)).status).toBe(200);
  const b = await as(browser, api, blair.cookie, "/ws/billingws"); const card = b.page.locator("main#content details.help-q", { hasText: "Where is my invoice?" });
  const open = async () => { await b.page.locator("header#topbar").getByRole("button", { name: /notification/i }).first().click(); await b.page.getByRole("dialog").getByRole("button", { name: /answered your question/ }).first().click(); };
  await open(); await expect(card).toHaveAttribute("open", "", { timeout: 60_000 }); await card.getByLabel(/^Reply to/).fill("One more thing");
  await card.locator("summary").click(); await expect(card).not.toHaveAttribute("open", "");
  await open(); await expect(card).toHaveAttribute("open", ""); await expect(card.getByLabel(/^Reply to/)).toHaveValue("One more thing"); expect(b.errors).toEqual([]); await b.close();
});

test("a member's reset that nobody else in the company could approve is asked for in People and decided by an elevated super admin", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); await api.member("kai@northwind.example", "employee", "Kai Bright");
  const kai = api.dir.memberships.find((m) => m.role === "employee")!.userId; const ravi = await superAdmin(api, "ravi@platform.example", "Ravi Shah");
  const a = await as(browser, api, jordan.cookie, `/ws/people/${kai}`); await a.page.getByRole("button", { name: /Reset MFA/ }).first().click();
  const form = a.page.getByRole("dialog").filter({ hasText: "Identity checks" }); await expect(form.getByText("Nobody else in your company can approve this, so Selvara platform staff decide it.", { exact: false })).toBeVisible(); await expect(form.getByLabel("Named second approver")).toHaveCount(0);
  if (process.env.SHOT_DIR) await form.screenshot({ path: `${process.env.SHOT_DIR}/assisted-form.png` });
  for (const box of await form.getByRole("checkbox").all()) await box.check();
  await form.getByLabel("Ticket reference").fill("SEC-52"); await form.getByLabel("Reason details (at least 10 characters)").fill("Called back on the number on file"); await form.getByRole("button", { name: "Request reset" }).click();
  await expect(a.page.getByText("Reset requested for Kai Bright, Selvara platform staff decide it")).toBeVisible(); await push(a.page, "/ws/people"); const list = a.page.locator("main#content");
  await expect(list.getByText("Selvara platform staff decide this request, because nobody else in your company can approve it.")).toBeVisible({ timeout: 30_000 }); await expect(list.getByRole("button", { name: /^Withdraw/ })).toBeVisible();
  if (process.env.SHOT_DIR) await a.page.screenshot({ path: `${process.env.SHOT_DIR}/assisted-people.png` });

  const s = await as(browser, api, ravi.cookie, "/admin/customers"); await push(s.page, "/admin/customers/assisted"); const main = s.page.locator("main#content");
  await expect(main.getByText("MFA reset", { exact: true })).toBeVisible({ timeout: 30_000 }); await main.getByRole("button", { name: /Reset MFA/ }).last().click(); await s.page.getByRole("menuitem", { name: /^Approve/ }).click();
  const box = s.page.getByRole("dialog", { name: "Approve assisted request" }); await expect(box.getByText("SEC-52")).toBeVisible(); await expect(box.getByText("Called back on the number on file")).toBeVisible();
  if (process.env.SHOT_DIR) await box.screenshot({ path: `${process.env.SHOT_DIR}/assisted-decide.png` });
  await box.getByRole("textbox").fill("Checked with the company on a call"); await box.getByRole("button", { name: "Approve", exact: true }).click(); await expect(s.page.getByText("Approved and applied in the company")).toBeVisible({ timeout: 30_000 });
  await push(a.page, "/ws/work"); await a.page.reload(); await settle(a.page); await push(a.page, "/ws/people"); await expect(list.getByText("Reset MFA for Kai Bright", { exact: false }).or(list.getByText("Ticket SEC-52")).first()).toBeVisible({ timeout: 30_000 }); await expect(list.getByText("Ravi Shah")).toHaveCount(0);
  expect([...a.errors, ...s.errors]).toEqual([]); await a.close(); await s.close();
});
