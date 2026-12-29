import { expect, test, type Browser, type Page } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";

/* The production screens against the real server code over the in-memory stand-ins (apiServer.ts): when saving finds that the session has ended,
   what was typed is kept in the tab and comes back after the same person signs in again to the same company (lib/sessionEnd.ts). Another
   person, or another company, gets none of it. Synthetic people and companies only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const kept = (page: Page) => page.evaluate(() => sessionStorage.getItem("selvara.resume"));
const at = (page: Page, path: string) => expect.poll(() => new URL(page.url()).pathname, { timeout: 60_000 }).toBe(path);
/** A tab whose session can end and come back, for one person at a time. The next change finds the session ended (401); every request after it too. */
async function tab(browser: Browser, api: ApiServer, cookie: string) {
  const page = await (await browser.newContext()).newPage(); const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message)); const s = { ended: false, found: false };
  const as = async (c: string) => {
    await api.serve(page, c);
    await page.route("**/api/**", (route) => { if (s.ended && route.request().method() !== "GET") s.found = true; return s.ended && s.found ? route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Signed out." }) }) : route.fallback(); });
  };
  await as(cookie); await page.goto("/ws/work"); await settle(page); await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  /** The person (or `other`) signs in again: the sign-in page loads with a session the server accepts. */
  const back = async (other?: string) => { s.ended = false; s.found = false; if (other) await as(other); await page.goto("/login"); await settle(page); };
  return { page, errors, s, back, close: () => page.context().close() };
}
const id = async (api: ApiServer, path: string, body: Record<string, unknown>, cookie: string) => { const r = await api.call("POST", path, body, cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return String((r.body as { id: string }).id); };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("every form page: text is kept when its save finds the session ended, and is filled back in", async ({ browser, baseURL }) => {
  test.setTimeout(900_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const vendor = await id(api, "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, jordan.cookie);
  const control = await id(api, "ws/controls", { title: "Backups are restored every quarter", domain: "Operations", ownerId: jordan.id }, jordan.cookie);
  const issue = await id(api, "ws/issues", { title: "Restore test overdue", sev: "Low", ownerId: jordan.id, due: day(60) }, jordan.cookie);
  const FORMS: [string, Record<string, string>][] = [
    ["/ws/issues/new", { "is-title": "Firewall rule left open" }],
    [`/ws/issues/${issue}/edit`, { "is-title": "Restore test overdue since June" }],
    ["/ws/vendors/new", { "vn-name": "Second Vendor Ltd", "vn-cat": "Hosting" }], // and the choice about customer data, below
    [`/ws/vendors/${vendor}/reassess`, { "vr-score": "61" }],
    [`/ws/vendors/${vendor}/waiver`, { "vw-type": "SOC 2 Type II", "vw-reason": "The report is due next month", "vw-exp": day(90) }],
    ["/ws/team/invitations", { "iv-email": "new.colleague@northwind.example" }],
    ["/ws/policies/new", { "pl-name": "Backup policy", "pl-body": "Backups are restored every quarter." }],
    ["/ws/controls/new", { "cc-title": "Restore tests are reviewed" }],
    ["/ws/controls/test/new", { "tc-name": "Restore test on time", "tc-logic": "The last restore is less than 90 days old" }],
    [`/ws/controls/${control}/exception`, { "cx-reason": "The new storage arrives in March", "cx-comp": "A manual restore is made every month until then" }],
    ["/ws/evidence/new", { "ev-name": "Restore log", "ev-note": "From the June restore" }],
    ["/ws/audits/new", { "na-name": "Internal audit 2027", "na-scope": "Backups" }],
    ["/ws/ai/new", { rN: "Ticket sorter", rP: "Sorts support tickets by topic" }],
    ["/ws/assistant/new", { "ag-name": "Weekly summary" }],
    ["/ws/api/new-key", { "ak-label": "Reporting" }],
    ["/ws/api/new-test", { "ct-name": "Restore status", "ct-target": "Example service" }],
    ["/ws/questionnaires/import", { "qi-name": "Globex, CAIQ" }],
    ["/ws/questionnaires/answer", { "qa-q": "Do you test restores?", "qa-a": "Yes, every quarter." }],
    ["/ws/people/new", { "pc-name": "Robin Hale", "pc-email": "robin@consultant.example", "pc-company": "Example Consulting", "pc-end": day(120) }],
    ["/help/ask", { "hq-subject": "How do I map a control?", "hq-body": "I want one control for two frameworks." }],
  ];
  const t = await tab(browser, api, jordan.cookie); const { page, s } = t; page.setDefaultTimeout(30_000); const lost: string[] = [];
  const leave = async () => { await page.evaluate(() => { window.addEventListener("beforeunload", (e) => e.stopImmediatePropagation(), true); }); await page.goto("/ws/work"); await settle(page); };
  const hit = api.store.hit.bind(api.store); api.store.hit = (ns, key, ms) => (ns === "rate" ? Promise.resolve(1) : hit(ns, key, ms)); // twenty forms in a minute: more requests than a person makes
  for (const [path, fields] of FORMS) {
    const before = api.store.auditLog.length;
    await push(page, path); await at(page, path); await expect(page.locator(`#${Object.keys(fields)[0]}`), path).toBeVisible({ timeout: 60_000 }); await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true");
    for (const [f, v] of Object.entries(fields)) await page.locator(`#${f}`).fill(v);
    if (path === "/ws/people/new" && await page.locator("#pc-sponsor").count()) { await page.locator("#pc-sponsor").click(); await page.getByRole("option").last().click(); }
    if (path === "/help/ask") await page.locator("#hq-topic").selectOption({ index: 1 });
    if (path === "/ws/vendors/new") await page.locator("#vn-data-no").check();
    s.ended = true; const submit = page.locator(path.startsWith("/ws/team") ? "form[data-tour=team-invite] button[type=submit]" : "#content button[type=submit]").filter({ visible: true }); // the button may stand in the page's head
    await ((await submit.count()) ? submit : page.locator("#content button.btn-primary").filter({ visible: true })).last().click({ timeout: 15_000 }).catch(() => undefined); await page.waitForURL(/\/login/, { timeout: 15_000 }).catch(() => undefined);
    if (!/\/login/.test(page.url())) { lost.push(`${path}: the form was not sent: ${(await page.locator("#content [role=alert], #toast").allInnerTexts()).join(" ")}`); s.ended = false; await leave(); continue; }
    await t.back(); await at(page, path); const got: Record<string, string> = {};
    await expect(page.locator("#toast")).toContainText("Your unsaved changes are back.", { timeout: 40_000 }).catch(() => { lost.push(`${path}: no message`); });
    for (const f of Object.keys(fields)) got[f] = await page.locator(`#${f}`).inputValue();
    if (JSON.stringify(got) !== JSON.stringify(fields)) lost.push(`${path}: ${JSON.stringify(got)}`);
    if (path === "/help/ask") await expect(page.locator("#hq-topic")).not.toHaveValue(""); // a choice in a list comes back too
    expect(await kept(page), path).toBeNull(); expect(api.store.auditLog.slice(before).filter((x) => /created|added|requested|imported|updated|invited/.test(x.action)), path).toEqual([]);
    if (path === "/ws/vendors/new") await expect(page.locator("#vn-data-no")).toBeChecked();
    await leave();
  }
  expect(lost).toEqual([]); expect(t.errors).toEqual([]); await t.close();
});

test("signing in again through the sign-in page: the form is as it was, and saving it works", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const t = await tab(browser, api, jordan.cookie); const { page } = t;
  await push(page, "/ws/issues/new"); await page.locator("#is-title").fill("Firewall rule left open"); await page.locator("#is-sev").selectOption("Medium");
  expect((await api.call("POST", "auth/sign-out", {}, jordan.cookie)).status).toBe(204); // ended elsewhere
  await page.getByRole("button", { name: "Create issue" }).click(); await expect(page.getByText("Your session ended. Sign in to continue.")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Work email").fill("jordan@northwind.example"); const pw = page.getByLabel("Password", { exact: true });
  if (!(await pw.isVisible())) await page.getByRole("button", { name: "Continue", exact: true }).click();
  await pw.fill(PW); await page.locator("form button[type=submit]").last().click();
  await page.locator("#mf-code").fill(await api.code("jordan@northwind.example")); if (await page.locator("#mf-code").count()) await page.locator("form button[type=submit]").last().click({ timeout: 5_000 }).catch(() => undefined);
  await at(page, "/ws/issues/new"); await expect(page.locator("#is-title")).toHaveValue("Firewall rule left open", { timeout: 40_000 }); await expect(page.locator("#is-sev")).toHaveValue("Medium");
  await page.getByRole("button", { name: "Create issue" }).click(); await expect.poll(() => api.store.auditLog.filter((x) => x.action === "issue.created").length, { timeout: 30_000 }).toBe(1);
  expect(await kept(page)).toBeNull(); expect(t.errors).toEqual([]); await t.close();
});

test("another person who signs in on the same browser, and the same person in another company, get none of the text", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const kay = await api.member("kay@northwind.example", "admin", "Jordan Avery"); // the same name and role
  const other = api.dir.addCompany("contoso", "Contoso Bank"); api.dir.addMember(other, jordan.id, "admin");
  const t = await tab(browser, api, jordan.cookie); const { page, s } = t; const text = "Only for Northwind";
  const lose = async () => { await push(page, "/ws/issues/new"); await page.locator("#is-title").fill(text); s.ended = true; await page.getByRole("button", { name: "Create issue" }).click(); await expect(page).toHaveURL(/\/login/, { timeout: 30_000 }); expect(await kept(page)).toContain(text); };
  const nothing = async () => { expect(new URL(page.url()).pathname).not.toBe("/ws/issues/new"); expect(await kept(page)).toBeNull(); await push(page, "/ws/issues/new"); await expect(page.locator("#is-title")).toBeVisible({ timeout: 60_000 }); await page.waitForTimeout(1_500); await expect(page.locator("#is-title")).toHaveValue(""); };
  await lose(); await t.back(kay.cookie); await nothing();
  await t.back(jordan.cookie); await lose(); expect((await api.call("POST", "auth/company", { company: "contoso" }, jordan.cookie)).status).toBe(200);
  await t.back(); await expect(page.locator("#topbar")).toContainText("Contoso Bank", { timeout: 60_000 }); await nothing();
  expect(t.errors).toEqual([]); await t.close();
});

test("text typed on a record's page and in a dialog is kept too, and what was saved is not put back", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const t = await tab(browser, api, jordan.cookie); const { page, s } = t;
  const issue = await id(api, "ws/issues", { title: "Restore test overdue", sev: "Low", ownerId: jordan.id, due: day(60) }, jordan.cookie); const path = `/ws/issues/${issue}`;
  await page.reload(); await settle(page); await push(page, path); const cause = page.getByLabel("Root cause", { exact: true }), action = page.getByLabel("Corrective action", { exact: true });
  await cause.fill("The restore job had no owner"); s.ended = true; await page.getByRole("button", { name: "Save root cause" }).click(); await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await t.back(); await at(page, path); await expect(cause).toHaveValue("The restore job had no owner", { timeout: 40_000 });
  // saved now, with new text beside it: only the new text is unsaved
  await page.getByRole("button", { name: "Save root cause" }).click(); await expect.poll(() => api.store.auditLog.filter((x) => /^issue\.(rca|root)/.test(x.action)).length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true"); await action.fill("Give the job an owner");
  s.ended = true; await page.getByRole("button", { name: "Save root cause" }).click(); await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  const rec = JSON.parse((await kept(page))!) as { fields: Record<string, string> }; expect(Object.values(rec.fields)).toEqual(["Give the job an owner"]);
  await t.back(); await expect(action).toHaveValue("Give the job an owner", { timeout: 40_000 });
  // a dialog: the text waits until the person opens it again
  await push(page, "/ws/work"); const dlg = page.getByRole("dialog", { name: "Discard unsaved changes?" }); if (await dlg.count()) await dlg.getByRole("button", { name: "Discard changes" }).click();
  await push(page, "/ws/risk"); await page.getByRole("button", { name: /^Add risk/ }).first().click(); const add = page.getByRole("dialog", { name: "Add risk" });
  await add.locator("#rk-title").fill("Storage array out of support"); await add.locator("#rk-l").click(); await add.getByRole("option").last().click(); const chosen = await add.locator("#rk-l").innerText();
  s.ended = true; await add.getByRole("button", { name: "Add as draft" }).click(); await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await t.back(); await at(page, "/ws/risk"); await expect(page.locator("#toast")).toContainText("What you typed in “Add risk” is kept.", { timeout: 40_000 });
  await page.getByRole("button", { name: /^Add risk/ }).first().click(); await expect(add.locator("#rk-title")).toHaveValue("Storage array out of support", { timeout: 10_000 }); await expect(add.locator("#rk-l")).toHaveText(chosen);
  expect(await kept(page)).toBeNull(); await add.getByRole("button", { name: "Add as draft" }).click(); await expect.poll(() => api.store.auditLog.filter((x) => x.action === "risk.created").length, { timeout: 30_000 }).toBe(1);
  expect(t.errors).toEqual([]); await t.close();
});
