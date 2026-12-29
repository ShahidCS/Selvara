import { expect, test, type Browser, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { VCOOKIE } from "@/server/visitor";
import { handle, queryOf } from "@/server/core";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";
import { onePagePdf } from "../../tests/unit/pdfFixture";

/* Questionnaire answers open on more than one page, and a vendor in use that is raised to Critical, in the production screens against the real
   server code over the in-memory stand-ins (apiServer.ts). The rules themselves: tests/unit/vendorAnswers.test.ts and
   tests/unit/vendorGateRenewal.test.ts. Synthetic people, companies and addresses only. */
const LEAD = "contact@vendor.example"; const HELP = "helper@vendor.example";
const DEV_ONLY = /_clientMiddlewareManifest/;
const log = (api: ApiServer, action: string) => api.store.auditLog.filter((x) => x.action === action).map((x) => x.target);
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

/** Messages sent by the server, kept so a test can read the link and the code. */
function mailbox(api: ApiServer) {
  const sent: MailMessage[] = []; api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
  const last = (to: string, re: RegExp) => re.exec([...sent].reverse().find((m) => m.to === to && re.test(m.text))!.text)![1];
  return { token: (to: string) => last(to, /#t=([A-Za-z0-9_-]+)/), code: (to: string) => last(to, /code for .* is (\d{6})/) };
}
/** Signs a vendor contact in through the routes and returns their session. */
async function contact(api: ApiServer, box: ReturnType<typeof mailbox>, email: string): Promise<string> {
  const token = box.token(email); let jar: Record<string, string> = {};
  const go = async (path: string, body: Record<string, unknown>) => {
    const r = await api.call("POST", `vendor-portal/${path}`, body, undefined, {}, jar); expect(r.status, path).toBe(200);
    const m = r.cookies?.[0]?.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) jar = { [VCOOKIE]: m[1] }; return r.body as { secret: string };
  };
  await go("verify-email", { token, email }); await go("verify-code", { token, email, code: box.code(email) });
  const { secret } = await go("mfa/enroll", {}); await go("mfa/confirm", { code: await totpAt(secret, Date.now()) });
  return jar[VCOOKIE];
}
/** The standalone portal in its own browser context, as this contact. */
async function portal(browser: Browser, api: ApiServer, session: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/**", async (route) => {
    const q = route.request(); const url = new URL(q.url()); const file = q.headers()["content-type"] === "application/octet-stream" ? q.postDataBuffer() : null; const raw = file ? null : q.postData();
    const out = file ? await handle(api.d, { method: "POST", path: url.pathname.replace(/^\/api\//, "").split("/"), query: queryOf(q.url()), body: { name: url.searchParams.get("name") }, raw: new Uint8Array(file), ip: "198.51.100.7", cookies: { [VCOOKIE]: session },
      headers: { origin: api.origin, "content-type": "application/octet-stream", "user-agent": "Mozilla/5.0 Chrome/140" } }) : await api.call(q.method(), url.pathname.replace(/^\/api\//, "") + url.search, raw ? JSON.parse(raw) : {}, undefined, {}, { [VCOOKIE]: session });
    await route.fulfill({ status: out.status, headers: { "content-type": "application/json" }, body: JSON.stringify(out.body ?? {}) });
  });
  await page.goto("/vendor-portal"); await expect(page.getByRole("heading", { name: "Security questionnaire" })).toBeVisible({ timeout: 60_000 });
  return { page, errors, close: () => ctx.close() };
}
async function member(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  // a refusal the test asks for (409: an answer changed meanwhile) is logged by the browser as a failed request
  page.on("console", (m) => { if (m.type() === "error" && !DEV_ONLY.test(m.text()) && !/status of 409/.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto(to); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  return { page, errors, close: () => ctx.close() };
}
async function vendor(api: ApiServer, cookie: string, tier: string) {
  const r = await api.call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier, data: false }, cookie); expect(r.status).toBe(200); return (r.body as { id: string }).id;
}

test("the portal: a colleague's answers appear, a question both changed shows both answers and the contact chooses", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const box = mailbox(api); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const id = await vendor(api, jordan.cookie, "Low"); expect((await api.call("POST", `ws/vendors/${id}/questionnaire/email`, { email: LEAD }, jordan.cookie)).status).toBe(200);
  const lead = await contact(api, box, LEAD); expect((await api.call("POST", "vendor-portal/collaborators", { email: HELP }, undefined, {}, { [VCOOKIE]: lead })).status).toBe(200);
  const help = await contact(api, box, HELP);
  const a = await portal(browser, api, lead); const b = await portal(browser, api, help);
  const ids = await a.page.locator("textarea[id^=c-]").evaluateAll((xs) => xs.map((x) => x.id.slice(2))); const [one, two, three] = ids;
  const comment = (p: Page, q: string) => p.getByLabel(`Comment on ${q}`, { exact: true });

  await b.page.getByRole("radiogroup", { name: `Answer to ${one}` }).getByLabel("Partially").check(); await comment(b.page, one).fill("Colleague's answer");
  await comment(b.page, two).fill("Only the colleague"); await expect(b.page.getByText("(saved)")).toBeVisible({ timeout: 30_000 });
  // the contact's page was opened before: their save leaves the colleague's answers alone and brings them in
  await comment(a.page, three).fill("Only the contact"); await expect(comment(a.page, two)).toHaveValue("Only the colleague", { timeout: 30_000 });
  await expect(comment(a.page, one)).toHaveValue("Colleague's answer");

  // both change the same question
  await comment(b.page, one).fill("Colleague again"); await expect(b.page.getByText("(saved)")).toBeVisible({ timeout: 30_000 }); await expect.poll(() => log(api, "vendor.portal.draft_saved").filter((x) => x.includes(one)).length).toBeGreaterThan(1);
  await comment(a.page, one).fill("Contact's answer");
  const both = a.page.getByRole("group", { name: `Two answers to ${one}` }); await expect(both).toBeVisible({ timeout: 30_000 });
  await expect(both).toContainText("Colleague again"); await expect(both).toContainText("Contact's answer"); await expect(both.getByRole("alert")).toContainText("Choose which one to keep");
  await expect(a.page.getByText(`Choose which answer to keep for ${one}.`)).toBeVisible(); await expect(a.page.getByRole("button", { name: /^Submit to/ })).toBeDisabled();
  await both.getByRole("button", { name: `Use my answer to ${one}` }).click(); await expect(both).toHaveCount(0); await expect(comment(a.page, one)).toBeFocused();
  await expect(a.page.getByText("(saved)")).toBeVisible({ timeout: 30_000 });
  // and the colleague, whose page is now behind, keeps the saved one
  await comment(b.page, one).fill("Colleague once more"); const theirs = b.page.getByRole("group", { name: `Two answers to ${one}` });
  await theirs.getByRole("button", { name: `Keep the saved answer to ${one}` }).click({ timeout: 30_000 }); await expect(comment(b.page, one)).toHaveValue("Contact's answer");
  expect(log(api, "vendor.portal.draft_conflict")).toHaveLength(2); expect([...a.errors, ...b.errors]).toEqual([]);

  // the company changes the contact: the dialog says what happens to the colleague
  const c = await member(browser, api, jordan.cookie, `/ws/vendors/${id}`); await c.page.getByRole("button", { name: /^Change the contact of/ }).click({ timeout: 30_000 });
  const dialog = c.page.getByRole("dialog", { name: "Change contact" }); await expect(dialog).toContainText("The colleague the earlier contact added loses access too. The new contact can add colleagues again.");
  await dialog.getByRole("textbox").first().fill("lead@newowner.example"); await dialog.getByRole("button", { name: "Change contact" }).click();
  await expect.poll(() => log(api, "vendor.portal.collaborators_ended").length, { timeout: 30_000 }).toBe(1); expect(c.errors).toEqual([]);
  await comment(b.page, two).fill("After the change"); await expect(b.page.getByText("(your last change is not saved)")).toBeVisible({ timeout: 30_000 }); await expect(b.page.getByRole("button", { name: "Save again" })).toBeVisible();
  await a.close(); await b.close(); await c.close();
});

test("the portal: a file a colleague attached meanwhile is shown before it can be replaced, and signing out names an answer that is not saved", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const box = mailbox(api); api.d.scanner = { scan: async () => ({ clean: true, engine: "Test scanner" }) } as typeof api.d.scanner; const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const id = await vendor(api, jordan.cookie, "Low"); expect((await api.call("POST", `ws/vendors/${id}/questionnaire/email`, { email: LEAD }, jordan.cookie)).status).toBe(200);
  const lead = await contact(api, box, LEAD); expect((await api.call("POST", "vendor-portal/collaborators", { email: HELP }, undefined, {}, { [VCOOKIE]: lead })).status).toBe(200);
  const a = await portal(browser, api, lead); const b = await portal(browser, api, await contact(api, box, HELP)); const comment = (p: Page) => p.getByLabel("Comment on G1", { exact: true });
  const pdf = Buffer.from(onePagePdf()); const attach = (p: Page, name: string) => p.getByLabel("Evidence for G1").setInputFiles({ name, mimeType: "application/pdf", buffer: pdf }); const g1 = a.page.getByRole("group", { name: /^G1\./ });
  await attach(b.page, "colleague-evidence.pdf"); await expect(b.page.getByText("colleague-evidence.pdf added.")).toBeVisible({ timeout: 30_000 });
  await expect(g1).toContainText("Add file"); await attach(a.page, "contact.pdf"); await expect(a.page.getByRole("alert").filter({ hasText: "colleague-evidence.pdf was attached to G1 after you opened this page" })).toBeVisible({ timeout: 30_000 });
  await expect(g1).toContainText("colleague-evidence.pdf"); await expect(g1).toContainText("Replace file"); await attach(a.page, "contact.pdf"); await expect(a.page.getByText("contact.pdf added.")).toBeVisible({ timeout: 30_000 });
  expect(log(api, "vendor.portal.file_added").at(-1)).toMatch(/contact\.pdf, in place of colleague-evidence\.pdf$/);

  // an answer waiting for a choice: signing out asks first, and then says what was not saved
  await comment(b.page).fill("Colleague's answer"); await expect(b.page.getByText("(saved)")).toBeVisible({ timeout: 30_000 }); await comment(a.page).fill("Contact's answer"); await expect(a.page.getByRole("group", { name: "Two answers to G1" })).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole("button", { name: "Sign out" }).click(); const ask = a.page.getByRole("region", { name: "Sign out without saving?" }); await expect(ask).toContainText("Your answer to G1 is not saved");
  await expect(ask.getByRole("button", { name: "Stay signed in" })).toBeFocused(); await ask.getByRole("button", { name: "Stay signed in" }).click(); await expect(ask).toHaveCount(0); await expect(a.page.getByRole("group", { name: "Two answers to G1" })).toBeVisible();
  // the questionnaire is a clarification on another question by now: the page learns it from a refused file, and the choice is read-only as the answer is
  const choice = a.page.getByRole("button", { name: "Use my answer to G1" }); await expect(choice).toBeEnabled(); await a.page.route("**/vendor-portal/files/**", (route) => route.fulfill({ status: 409, json: { error: "This answer cannot change now." } }), { times: 1 });
  await a.page.route("**/vendor-portal/questionnaire", async (route) => { const r = await api.call("GET", "vendor-portal/questionnaire", {}, undefined, {}, { [VCOOKIE]: lead }); await route.fulfill({ status: 200, json: { ...(r.body as object), status: "Reopened", clarify: ["A2"] } }); }, { times: 1 });
  await a.page.getByLabel("Evidence for A2").setInputFiles({ name: "second.pdf", mimeType: "application/pdf", buffer: pdf }, { timeout: 30_000 }); await expect(choice).toBeDisabled({ timeout: 15_000 });
  await a.page.getByRole("button", { name: "Sign out" }).click(); await ask.getByRole("button", { name: "Sign out without saving" }).click(); await expect(a.page.getByRole("alert").filter({ hasText: "Signed out. Your answer to G1 was not saved." })).toBeVisible({ timeout: 30_000 });
  // text typed just before signing out is saved first
  await comment(b.page).fill("Colleague's last word"); await b.page.getByRole("button", { name: "Sign out" }).click(); await expect(b.page.getByText("Signed out. Your answers were saved.")).toBeVisible({ timeout: 30_000 });
  const kept = (await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { questionnaires: { portal: { items: Record<string, { comment: string }> } }[] }; expect(kept.questionnaires[0].portal.items.G1.comment).toBe("Colleague's last word");
  expect([...a.errors, ...b.errors]).toEqual([]); await a.close(); await b.close();
});

test("a member who types on during a save and then submits: the longer text is submitted, with no conflict", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const vee = await api.member("vee@vendor.example", "vendor", "Vee Marsh");
  const id = await vendor(api, jordan.cookie, "Low"); expect((await api.call("POST", `ws/vendors/${id}/questionnaire`, { contactId: vee.id }, jordan.cookie)).status).toBe(200);
  const a = await member(browser, api, vee.cookie, "/ws/questionnaires"); const q = (i: number) => a.page.locator(`#vq-${i}`);
  await a.page.route("**/api/ws/vendor-questionnaires/*/answers", async (route) => { await new Promise((r) => setTimeout(r, 3_000)); await route.fallback(); });
  const n = await a.page.locator("textarea[id^=vq-]").count(); for (let i = 0; i < n; i++) await q(i).fill(`Answer ${i + 1}`); await expect(a.page.getByText("You have changes that are not saved yet.")).toBeVisible();
  // typed on during a save: still there, and still marked as not saved, once the save is through
  await a.page.getByRole("button", { name: "Save draft" }).click(); await expect(a.page.getByText("Saving…")).toBeVisible(); await q(1).fill("Answer 2 with more");
  await expect(a.page.getByText("You have changes that are not saved yet.")).toBeVisible({ timeout: 30_000 }); await expect(q(1)).toHaveValue("Answer 2 with more");
  // and submitted during the next save
  await a.page.getByRole("button", { name: "Save draft" }).click(); await q(0).fill("Answer 1 with more"); await a.page.getByRole("button", { name: /^Submit to/ }).click(); await expect(a.page.getByText("Submitting…")).toBeVisible();
  await expect.poll(() => log(api, "vendor.questionnaire.submitted").length, { timeout: 30_000 }).toBe(1); expect(log(api, "vendor.questionnaire.draft_conflict")).toEqual([]);
  await expect(q(0)).toHaveValue("Answer 1 with more", { timeout: 30_000 }); await expect(q(0)).toHaveAttribute("readonly", ""); await expect(q(1)).toHaveValue("Answer 2 with more");
  const sent = (await api.call("GET", "ws/data/vendors", {}, jordan.cookie)).body as { questionnaires: { status: string; answers: string[] }[] }; expect(sent.questionnaires[0]).toMatchObject({ status: "Submitted", answers: { 0: "Answer 1 with more", 1: "Answer 2 with more" } });
  expect(a.errors).toEqual([]); await a.close();
});

test("a member's questionnaire open in two places: both answers are shown, and it is submitted after the choice", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const vee = await api.member("vee@vendor.example", "vendor", "Vee Marsh");
  const id = await vendor(api, jordan.cookie, "Low"); expect((await api.call("POST", `ws/vendors/${id}/questionnaire`, { contactId: vee.id }, jordan.cookie)).status).toBe(200);
  const a = await member(browser, api, vee.cookie, "/ws/questionnaires"); const b = await member(browser, api, vee.cookie, "/ws/questionnaires");
  const q = (p: Page, i: number) => p.locator(`#vq-${i}`); const saved = () => log(api, "vendor.questionnaire.draft_saved").length;
  await q(a.page, 0).fill("From the first tab"); await a.page.getByRole("button", { name: "Save draft" }).click(); await expect.poll(saved, { timeout: 30_000 }).toBe(1);
  const n = await b.page.locator("textarea[id^=vq-]").count(); for (let i = 0; i < n; i++) await q(b.page, i).fill(`Second tab, answer ${i + 1}`);
  await b.page.getByRole("button", { name: /^Submit to/ }).click();
  const both = b.page.getByRole("group", { name: "Two answers to question 1" }); await expect(both).toBeVisible({ timeout: 30_000 }); await expect(both).toContainText("From the first tab");
  expect(log(api, "vendor.questionnaire.submitted")).toEqual([]); await expect(b.page.getByRole("button", { name: /^Submit to/ })).toBeDisabled();
  await both.getByRole("button", { name: "Use my answer to question 1" }).click(); await b.page.getByRole("button", { name: /^Submit to/ }).click();
  await expect.poll(() => log(api, "vendor.questionnaire.submitted").length, { timeout: 30_000 }).toBe(1); await expect(q(b.page, 0)).toHaveValue("Second tab, answer 1");
  expect([...a.errors, ...b.errors]).toEqual([]); await a.close(); await b.close();
});

test("a vendor in use that is raised to Critical is marked as awaiting approval on its page and in the list", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"); const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"); await api.member("taylor@northwind.example", "owner", "Taylor Reed");
  const id = await vendor(api, jordan.cookie, "High"); expect((await api.call("POST", `ws/vendors/${id}/gate`, { decision: "Approved" }, casey.cookie)).status).toBe(200);
  // its gate was blocked and reopened once, and approved again since: settled, so not a reason why it waits later
  for (const [path, body] of [["gate", { decision: "Blocked", reason: "Failed the first screening" }], ["gate/reopen", { reason: "The hit was a false match" }]] as const) expect((await api.call("POST", `ws/vendors/${id}/${path}`, body, casey.cookie)).status).toBe(200);
  const p = await member(browser, api, casey.cookie, `/ws/vendors/${id}`); await expect(p.page.getByText(/^Reopened by Casey Morgan/)).toBeVisible({ timeout: 30_000 });
  expect((await api.call("POST", `ws/vendors/${id}/gate`, { decision: "Approved" }, owen.cookie)).status).toBe(200); await p.page.reload(); await settle(p.page); await expect(p.page.getByRole("button", { name: /Change tier/ }).first()).toBeVisible({ timeout: 60_000 });
  await expect(p.page.getByText("Awaiting gate approval")).toHaveCount(0);
  await p.page.getByRole("button", { name: /Change tier/ }).first().click(); const dialog = p.page.getByRole("dialog"); await dialog.locator("#vt-tier").click(); await dialog.getByRole("option", { name: "Critical" }).click();
  await expect(dialog).toContainText("Raising this vendor to Critical reopens its approved gate: 3 people must approve it again."); await dialog.getByRole("button", { name: "Request tier change" }).click();
  const pending = async () => ((await api.call("GET", "ws/data/vendors", {}, casey.cookie)).body as { approvals: { id: string; kind: string }[] }).approvals.find((x) => x.kind === "vendor.tier");
  await expect.poll(async () => !!(await pending()), { timeout: 30_000 }).toBe(true);
  expect((await api.call("POST", `ws/four-eyes/${(await pending())!.id}/approve`, { reason: "Checked the new use" }, owen.cookie)).status).toBe(200);
  await push(p.page, "/ws/vendors"); await p.page.reload(); await settle(p.page);
  await expect(p.page.getByRole("row", { name: /Example Vendor Ltd/ })).toContainText("Awaiting gate approval", { timeout: 60_000 }); await expect(p.page.getByRole("row", { name: /Example Vendor Ltd/ })).toContainText("Active");
  await push(p.page, `/ws/vendors/${id}`); await expect(p.page.getByText(/^Raised from High to Critical on .* so the gate must be approved again by 3 people\. The vendor stays in use meanwhile\./)).toBeVisible({ timeout: 30_000 });
  await expect(p.page.getByText("Awaiting gate approval").first()).toBeVisible(); await expect(p.page.getByText(/^Reopened by/)).toHaveCount(0); expect(p.errors).toEqual([]); await p.close();
});
