import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";

/* The production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins (apiServer.ts):
   - a page acts only in the company it was loaded for: a tab opened before the company changed says so and saves nothing (CONTROLS.md ACC-13);
   - a save keeps the page: the AI's answer, an explanation, what is typed; a field nobody typed in shows the record as it is now, and text
     typed from an older version is refused, never saved over somebody else's;
   - the footer buttons of a dialog submit its form.
   Synthetic people and companies only. */
const EXPECTED = /_clientMiddlewareManifest|status of 409/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body as Record<string, unknown>;
};
async function open(ctx: Awaited<ReturnType<Browser["newContext"]>>, api: ApiServer, cookie: string, to: string) {
  const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !EXPECTED.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await push(page, to); return { page, errors };
}
/** Follows whether an element leaves the page, even for a moment (a page put back by a reload looks the same afterwards). */
const watch = (page: Page, selector: string) => page.evaluate((sel) => {
  const w = window as unknown as { left: number; seen?: MutationObserver }; const el = document.querySelector(sel); w.left = el ? 0 : -1; w.seen?.disconnect();
  w.seen = new MutationObserver(() => { if (el && !el.isConnected) w.left += 1; }); w.seen.observe(document.body, { childList: true, subtree: true });
}, selector);
const left = (page: Page) => page.evaluate(() => (window as unknown as { left: number }).left);
const issue = async (api: ApiServer, title: string, ownerId: string, cookie: string) => String((await ok(api, "POST", "ws/issues", { title, sev: "Low", ownerId, due: "2027-03-01" }, cookie)).id);
/** Two admins, and the company's AI on (one asks, the other approves), answered by a stand-in. */
async function withAi(api: ApiServer, answer: string) {
  (api.d as { ai?: unknown }).ai = { model: "test-model", ask: async () => ({ text: answer, model: "test-model", inputTokens: 5, outputTokens: 9 }) };
  const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const kay = await api.member("kay@northwind.example", "admin", "Kay Morgan");
  await ok(api, "POST", "ws/assistant/ai", { on: true, enabled: true }, jo.cookie);
  const req = ((await api.call("GET", "ws/data/assistant", {}, kay.cookie)).body as { approvals: { id: string; kind: string }[] }).approvals.find((x) => x.kind === "ai.enable")!;
  expect((await api.approve("ws/four-eyes", req.id, "Checked and agreed today", "kay@northwind.example", kay.cookie)).status).toBeLessThan(300);
  return { jo, kay };
}

test("a tab opened before the company changed says so, keeps what is typed and saves nothing in either company", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const other = api.dir.addCompany("contoso", "Contoso Bank");
  const dana = await api.member("dana@northwind.example", "admin", "Dana Reed"); api.dir.addMember(other, dana.id, "admin");
  const id = await issue(api, "Firewall rule left open", dana.id, dana.cookie);
  const ctx = await browser.newContext();
  const one = await open(ctx, api, dana.cookie, `/ws/issues/${id}`); const typed = "The change was made outside the change window.";
  await one.page.getByLabel("Root cause", { exact: true }).fill(typed);
  const two = await open(ctx, api, dana.cookie, "/ws/issues"); await expect(two.page.locator("main#content h1")).toBeVisible();
  await two.page.locator("header#topbar button").last().click(); await two.page.getByRole("menuitemradio", { name: "Contoso Bank" }).click();
  await expect(two.page.locator("#topbar")).toContainText("Contoso Bank", { timeout: 60_000 });
  // the first tab hears of it at once
  const bar = one.page.getByRole("alert").filter({ hasText: "You switched to Contoso Bank in another tab." });
  await expect(bar).toContainText("This page still shows Northwind Payments, and nothing on it can be saved.");
  const before = api.store.auditLog.length;
  await one.page.getByRole("button", { name: "Save root cause" }).click();
  await expect(one.page.locator("#toast")).toContainText("nothing was saved");
  await expect(one.page.getByLabel("Root cause", { exact: true })).toHaveValue(typed); await expect(one.page.locator("main#content h1")).toContainText("Firewall rule left open");
  // a dialog's own fields too, and Tab reaches the Reload button above it
  await one.page.getByRole("button", { name: "Add task" }).click(); const dlg = one.page.getByRole("dialog"); await dlg.getByRole("textbox").first().fill("Close the rule");
  for (let i = 0; i < 8 && !(await bar.getByRole("button", { name: "Reload" }).evaluate((b) => b === document.activeElement)); i++) await one.page.keyboard.press("Tab");
  await expect(bar.getByRole("button", { name: "Reload" })).toBeFocused();
  expect(api.store.auditLog.slice(before).filter((x) => !/^auth\./.test(x.action))).toEqual([]);
  // the second tab, now in the other company, works and shows no message
  await expect(two.page.locator(".company-changed")).toHaveCount(0);
  await one.page.keyboard.press("Escape"); one.page.on("dialog", (d) => void d.accept());
  await bar.getByRole("button", { name: "Reload" }).click();
  await expect(one.page.locator("#topbar")).toContainText("Contoso Bank", { timeout: 60_000 }); await expect(one.page.locator(".company-changed")).toHaveCount(0);
  expect([...one.errors, ...two.errors]).toEqual([]); await ctx.close();
});

test("the assistant's answer, a stopped question and a record's explanation stay on screen, and an answer can be marked reviewed", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const answer = "Two risks are open. Look at the restore test first."; const api = new ApiServer(baseURL!); const { jo } = await withAi(api, answer);
  const id = await issue(api, "Restore test overdue, ask sam.lee@example.com", jo.id, jo.cookie);
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, "/ws/assistant");
  const tab = page.getByRole("tab", { name: /^Ask/ }); if (await tab.count()) await tab.first().click();
  const q = page.getByLabel("Ask the assistant"); await q.fill("Summarise our open risks"); await watch(page, "#asstInput");
  await page.getByRole("button", { name: "Draft answer" }).click();
  await expect(page.getByText(answer)).toBeVisible(); await expect(q).toHaveValue(""); expect(await left(page)).toBe(0);
  await page.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(page.getByText("Reviewed", { exact: true })).toBeVisible(); await expect(page.getByText(answer)).toBeVisible(); expect(await left(page)).toBe(0);
  // stopped: the reason stays, and so does the question, to correct it
  await q.fill("Write to sam.lee@example.com about the restore test"); await page.getByRole("button", { name: "Draft answer" }).click();
  await expect(page.getByText("Blocked by the PII blocker")).toBeVisible(); await expect(q).toHaveValue(/sam\.lee@example\.com/); expect(await left(page)).toBe(0);
  // on a record
  await push(page, `/ws/issues/${id}`); await expect(page.locator("main#content h1")).toContainText("Restore test overdue"); await watch(page, ".why-card");
  await page.getByRole("button", { name: "Write it with AI" }).click();
  await expect(page.locator(".why-card").getByRole("alert")).toBeVisible(); await page.waitForTimeout(1_000);
  await expect(page.locator(".why-card").getByRole("alert")).toBeVisible(); expect(await left(page)).toBe(0);
  expect(errors).toEqual([]); await ctx.close();
});

test("after a save the page stays: typed text is kept, a field nobody typed in shows the record now, and older text is refused instead of saved over a colleague's", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const { jo, kay } = await withAi(api, "A short summary.");
  const id = await issue(api, "Backups not restored since June", jo.id, jo.cookie);
  await ok(api, "POST", `ws/issues/${id}/rca`, { rootCause: "Not known yet", corrective: "None yet" }, jo.cookie);
  const stored = async () => { const x = ((await api.call("GET", "ws/data/issues", {}, jo.cookie)).body as { issues: { id: string; rootCause: string; corrective: string }[] }).issues.find((i) => i.id === id)!; return [x.rootCause, x.corrective]; };
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, `/ws/issues/${id}`);
  const cause = page.getByLabel("Root cause", { exact: true }), action = page.getByLabel("Corrective action", { exact: true }), save = page.getByRole("button", { name: "Save root cause" });
  /** A change on this page that is not to the issue itself: every record is read again afterwards. */
  const refresh = async () => { const read = page.waitForResponse((r) => r.url().endsWith("/api/ws/data/issues")); await page.getByRole("button", { name: "Write it with AI" }).click(); await read; await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true"); await page.getByRole("button", { name: "Discard draft" }).click(); };
  await expect(cause).toHaveValue("Not known yet"); await watch(page, `#rc-${id}`);
  await cause.fill("The restore job had no owner");
  // Kay writes the corrective action meanwhile: it appears here, and what Jo typed stays
  await ok(api, "POST", `ws/issues/${id}/rca`, { rootCause: "Not known yet", corrective: "Give the restore job an owner" }, kay.cookie);
  await refresh(); await expect(action).toHaveValue("Give the restore job an owner"); await expect(cause).toHaveValue("The restore job had no owner");
  await save.click(); await expect.poll(stored).toEqual(["The restore job had no owner", "Give the restore job an owner"]);
  await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true"); await expect(cause).toHaveValue("The restore job had no owner"); expect(await left(page)).toBe(0);
  // both write the same field: Jo's older text is refused, and stays on screen to copy
  await cause.fill("The restore job was switched off"); await ok(api, "POST", `ws/issues/${id}/rca`, { rootCause: "The credentials had expired", corrective: "Rotate them" }, kay.cookie);
  await refresh(); await expect(cause).toHaveValue("The restore job was switched off"); await expect(action).toHaveValue("Rotate them");
  await save.click(); await expect(page.locator("#toast")).toContainText("This record changed since you opened it");
  expect(await stored()).toEqual(["The credentials had expired", "Rotate them"]); await expect(cause).toHaveValue("The restore job was switched off"); expect(await left(page)).toBe(0);
  expect(errors).toEqual([]); await ctx.close();
});

test("text typed while a save is still running stays, and can be saved next", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const kay = await api.member("kay@northwind.example", "admin", "Kay Lindqvist"); const id = await issue(api, "Backups not restored since June", jo.id, jo.cookie);
  const stored = async () => { const x = ((await api.call("GET", "ws/data/issues", {}, jo.cookie)).body as { issues: { id: string; rootCause: string; corrective: string }[] }).issues.find((i) => i.id === id)!; return [x.rootCause, x.corrective]; };
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, `/ws/issues/${id}`); const main = page.locator("main#content");
  const cause = page.getByLabel("Root cause", { exact: true }), action = page.getByLabel("Corrective action", { exact: true }), save = page.getByRole("button", { name: "Save root cause" });
  // the change is stored, and its answer waits until the test lets it go
  let release = () => {}, reached = () => {}, go: Promise<void> | null = null; const call = api.call.bind(api);
  api.call = async (...a: Parameters<typeof call>) => { const r = await call(...a); if (go && a[0] === "POST" && String(a[1]).endsWith("/rca") && a[3] !== kay.cookie) { reached(); await go; } return r; };
  /** Presses Save and returns once the change is stored; its answer waits for `release`. */
  const press = async () => { const stored = new Promise<void>((r) => { reached = r; }); go = new Promise<void>((r) => { release = r; }); await save.click(); await stored; };
  const answer = () => { go = null; release(); };
  await cause.fill("  The restore job had no owner"); await press();
  await cause.fill("The restore job was switched off"); await action.fill("Switch it on again"); answer();
  await expect(page.locator("#toast")).toContainText("Root cause saved"); await expect(main).not.toHaveAttribute("aria-busy", "true"); expect(await stored()).toEqual(["The restore job had no owner", ""]);
  await expect(cause).toHaveValue("The restore job was switched off"); await expect(action).toHaveValue("Switch it on again");
  await save.click(); await expect.poll(stored).toEqual(["The restore job was switched off", "Switch it on again"]); await expect(main).not.toHaveAttribute("aria-busy", "true");
  // a colleague saves the same field meanwhile: the newer text stays on screen and does not replace theirs
  await cause.fill("The job was renamed"); await press(); await cause.fill("The job was renamed in May");
  await ok(api, "POST", `ws/issues/${id}/rca`, { rootCause: "The credentials had expired", corrective: "Rotate them" }, kay.cookie); answer();
  await expect(action).toHaveValue("Rotate them"); await expect(cause).toHaveValue("The job was renamed in May"); await save.click(); await expect(page.locator("#toast")).toContainText("This record changed since you opened it");
  expect(await stored()).toEqual(["The credentials had expired", "Rotate them"]); await expect(cause).toHaveValue("The job was renamed in May");
  expect(errors).toEqual([]); await ctx.close();
});

test("a root cause typed on an issue stays when a task is added before it is saved", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const id = await issue(api, "Badge reader offline", jo.id, jo.cookie);
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, `/ws/issues/${id}`); const cause = page.getByLabel("Root cause", { exact: true });
  await cause.fill("The reader was not on the backup supply"); await watch(page, `#rc-${id}`);
  await page.getByRole("button", { name: "Add task" }).click(); const dlg = page.getByRole("dialog"); await dlg.getByLabel(/^Task/).fill("Move the reader to the backup supply"); await dlg.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator("#toast")).toContainText("Task added"); await expect(page.locator("main#content")).toContainText("Move the reader to the backup supply"); await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true");
  await expect(cause).toHaveValue("The reader was not on the backup supply"); expect(await left(page)).toBe(0);
  await page.getByRole("button", { name: "Save root cause" }).click();
  await expect.poll(async () => ((await api.call("GET", "ws/data/issues", {}, jo.cookie)).body as { issues: { id: string; rootCause: string }[] }).issues.find((x) => x.id === id)!.rootCause).toBe("The reader was not on the backup supply");
  expect(errors).toEqual([]); await ctx.close();
});

test("Fill the rest with AI keeps the form: what the document or the person filled stays, and only the other fields are filled", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const { jo } = await withAi(api, '{"name":"Another name","cat":"Another category","tier":"High","score":40}');
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, "/ws/vendors/new"); const name = page.locator("#vn-name"), cat = page.locator("#vn-cat"), score = page.locator("#vn-score"); const banner = page.getByRole("region", { name: "Fill from a document" });
  const file = (name: string, text: string) => banner.locator("input[type=file]").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await file("vendor.txt", "Vendor name: Example Hosting Ltd\nNotes: hosts the test systems\n"); await expect(name).toHaveValue("Example Hosting Ltd"); await cat.fill("Hosting"); await watch(page, "#vn-name");
  await banner.getByRole("button", { name: "Fill the rest with AI" }).click(); await expect(banner.getByRole("status")).toContainText("suggested 2 fields. Check each one."); await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true");
  await expect(name).toHaveValue("Example Hosting Ltd"); await expect(cat).toHaveValue("Hosting"); await expect(score).toHaveValue("40"); await expect(page.locator("#vn-tier")).toHaveValue("High"); expect(await left(page)).toBe(0);
  await expect(banner).toContainText("Filled from vendor.txt"); page.on("dialog", (d) => void d.accept());

  // the same in the Add risk dialog
  (api.d as { ai?: { ask: unknown } }).ai!.ask = async () => ({ text: '{"title":"Another title","desc":"Another description","l":5}', model: "test-model", inputTokens: 5, outputTokens: 9 });
  await page.goto("/ws/risk"); await settle(page); await page.locator('[data-tour="risk-add"]').first().click({ timeout: 60_000 }); const dlg = page.getByRole("dialog"); await expect(dlg.locator("#rk-title")).toBeVisible();
  await file("risk.txt", "Risk title: Test systems share one power supply\n"); await expect(dlg.locator("#rk-title")).toHaveValue("Test systems share one power supply"); await dlg.locator("#rk-desc").fill("Typed by hand");
  await dlg.getByRole("button", { name: "Fill the rest with AI" }).click(); await expect(dlg.getByRole("status")).toContainText("suggested 1 field. Check each one."); await expect(dlg.locator("#rk-title")).toHaveValue("Test systems share one power supply"); await expect(dlg.locator("#rk-desc")).toHaveValue("Typed by hand"); await expect(dlg.locator("#rk-l")).toHaveAttribute("data-lb-value", "5");
  expect(errors).toEqual([]); await ctx.close();
});

test("a questionnaire is assigned, and its questions and total are changed, with the buttons in the dialog", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"); const priya = await api.member("priya@northwind.example", "employee", "Priya Nair"), owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const qid = String((await ok(api, "POST", "ws/questionnaires", { name: "Globex, CAIQ", total: 4, questions: ["Do you encrypt data at rest?"] }, casey.cookie)).qid);
  const stored = async () => ((await api.call("GET", "ws/data/questionnaires", {}, casey.cookie)).body as { questionnaires: { qid: string; total: number; questionsKnown?: number; assignees?: { id: string; name: string }[] }[] }).questionnaires.find((q) => q.qid === qid)!;
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, casey.cookie, `/ws/questionnaires/${qid}`);
  const dlg = page.getByRole("dialog");
  await page.getByRole("button", { name: /^Assign/ }).first().click(); await dlg.getByLabel("Priya Nair").check(); await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dlg).toHaveCount(0); await expect(page.locator("#toast")).toContainText("Assigned to Priya Nair"); expect((await stored()).assignees?.map((x) => x.name)).toEqual(["Priya Nair"]);
  // the page names who works on it; changing starts from them, so adding one person keeps the others, also after a reload
  const who = page.locator("dl div").filter({ has: page.locator("dt", { hasText: "Assigned to" }) }).locator("dd"); await expect(who).toContainText("Priya Nair");
  await page.getByRole("button", { name: /^Change who/ }).click(); await expect(dlg.getByLabel("Priya Nair")).toBeChecked(); await expect(dlg.getByLabel("Owen Hart")).not.toBeChecked();
  await dlg.getByLabel("Owen Hart").check(); await dlg.getByRole("button", { name: "Save", exact: true }).click(); await expect(dlg).toHaveCount(0);
  const ids = async () => (await stored()).assignees?.map((x) => x.id).sort(); expect(await ids()).toEqual([owen.id, priya.id].sort());
  await push(page, "/ws/work"); await page.reload(); await settle(page); await push(page, `/ws/questionnaires/${qid}`); await expect(who).toContainText("Priya Nair"); await expect(who).toContainText("Owen Hart");
  await page.getByRole("button", { name: /^Change who/ }).click(); for (const n of ["Priya Nair", "Owen Hart"]) await expect(dlg.getByLabel(n)).toBeChecked();
  await dlg.getByLabel("Owen Hart").uncheck(); await dlg.getByRole("button", { name: "Save", exact: true }).click(); await expect(dlg).toHaveCount(0); expect(await ids()).toEqual([priya.id]);
  const edit = page.getByRole("button", { name: "Add questions or change the total" });
  await edit.click(); await dlg.getByRole("textbox").first().fill("Do you test restores?"); await dlg.getByRole("button", { name: "Add questions", exact: true }).click();
  await expect(dlg).toHaveCount(0); expect((await stored()).questionsKnown).toBe(2);
  await edit.click(); await dlg.getByRole("spinbutton").fill("3"); await dlg.getByRole("button", { name: "Change the total" }).click(); await expect(dlg).toHaveCount(0); expect((await stored()).total).toBe(3);
  // Enter in the form still works
  await edit.click(); await dlg.getByRole("spinbutton").fill("2"); await dlg.getByRole("spinbutton").press("Enter"); await expect(dlg).toHaveCount(0); expect((await stored()).total).toBe(2);
  expect(errors).toEqual([]); await ctx.close();
});

test("changing who a questionnaire is assigned to keeps a colleague's change, and somebody who cannot work on questionnaires now", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"), jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"), erin = await api.member("erin@northwind.example", "employee", "Erin Cole"), priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  const qid = String((await ok(api, "POST", "ws/questionnaires", { name: "Globex, CAIQ", total: 4 }, casey.cookie)).qid); const assign = (ids: string[]) => ok(api, "POST", `ws/questionnaires/${qid}/assign`, { ids }, jordan.cookie);
  const names = async () => ((await api.call("GET", "ws/data/questionnaires", {}, casey.cookie)).body as { questionnaires: { qid: string; assignees?: { name: string }[] }[] }).questionnaires.find((q) => q.qid === qid)!.assignees?.map((x) => x.name).sort();
  await assign([owen.id]);
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, casey.cookie, `/ws/questionnaires/${qid}`); const dlg = page.getByRole("dialog"); const save = dlg.getByRole("button", { name: "Save", exact: true });
  const change = page.getByRole("button", { name: /^Change who/ }); await change.click(); await expect(dlg.getByLabel("Owen Hart")).toBeChecked();
  // a colleague changes the list, and another questionnaire comes in above it: refused, the dialog shows the current people with this person's change, and saving keeps them all
  await assign([owen.id, erin.id]); await ok(api, "POST", "ws/questionnaires", { name: "Initech, SIG Lite", total: 4 }, jordan.cookie);
  await dlg.getByLabel("Jordan Avery").check(); await save.click(); await expect(dlg.getByRole("alert")).toContainText("Somebody changed who this is assigned to");
  expect(await names()).toEqual(["Erin Cole", "Owen Hart"]); for (const n of ["Owen Hart", "Erin Cole", "Jordan Avery"]) await expect(dlg.getByLabel(n)).toBeChecked();
  await save.click(); await expect(dlg).toHaveCount(0); expect(await names()).toEqual(["Erin Cole", "Jordan Avery", "Owen Hart"]);
  // somebody suspended is named in the dialog and stays until unticked
  await assign([priya.id]); await ok(api, "POST", `ws/members/${priya.id}/suspend`, { reason: "On leave until the spring" }, jordan.cookie);
  await push(page, "/ws/work"); await page.reload(); await settle(page); await push(page, `/ws/questionnaires/${qid}`); await change.click();
  await expect(dlg.getByLabel("Priya Nair")).toBeChecked(); await expect(dlg.getByText("Cannot work on questionnaires now.")).toHaveCount(1);
  await dlg.getByLabel("Owen Hart").check(); await save.click(); await expect(dlg).toHaveCount(0); await expect(page.locator("#toast")).toContainText("Priya Nair"); expect(await names()).toEqual(["Owen Hart", "Priya Nair"]);
  await change.click(); await dlg.getByLabel("Priya Nair").uncheck(); await save.click(); await expect(dlg).toHaveCount(0); expect(await names()).toEqual(["Owen Hart"]);
  expect(errors).toEqual([]); await ctx.close();
});

test("the AI system form shows the record as it is now, keeps what is typed and never replaces a colleague's newer text", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const kay = await api.member("kay@northwind.example", "admin", "Kay Morgan");
  const id = String((await ok(api, "POST", "ws/ai/systems", { name: "Ticket triage", purpose: "Old purpose" }, jo.cookie)).id);
  const stored = async () => { const x = ((await api.call("GET", "ws/data/ai", {}, jo.cookie)).body as { systems: { id: string; name: string; purpose: string; basis: string }[] }).systems.find((a) => a.id === id)!; return [x.name, x.purpose, x.basis]; };
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, "/ws/ai");
  const refused: string[] = []; page.on("response", (r) => { if (r.status() === 409) refused.push(r.url()); });
  const su = await ok(api, "POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await api.code("jo@northwind.example") }, jo.cookie);
  await ok(api, "POST", "ws/delegations", { toId: kay.id, days: 2, reason: "Conference all week", stepUp: su.token }, jo.cookie);
  await page.reload(); await settle(page); await push(page, `/ws/ai/${id}/edit`);
  const name = page.getByLabel("Name", { exact: true }), purpose = page.getByLabel("Purpose", { exact: true }), basis = page.getByLabel("Governance basis", { exact: true }), save = page.getByRole("button", { name: "Save", exact: true });
  await expect(purpose).toHaveValue("Old purpose"); await watch(page, "#aP"); await basis.fill("Jo's basis");
  await ok(api, "POST", `ws/ai/systems/${id}`, { name: "Ticket triage", purpose: "Kay's purpose", basis: "Kay's basis" }, kay.cookie);
  // Jo ends the delegation from the banner above the page: a change that is not to this record, after which every record is read again
  const read = page.waitForResponse((r) => r.url().endsWith("/api/ws/data/ai")); await page.getByTestId("delegation-banner-out").getByRole("button", { name: "End delegation" }).click();
  const dlg = page.getByRole("dialog", { name: "Confirm it's you" }); await dlg.getByLabel("Password").fill(PW); await dlg.getByLabel("Authentication code").fill(await api.code("jo@northwind.example"));
  await dlg.getByRole("button", { name: /^Confirm/ }).click(); await read; await expect(page.getByTestId("delegation-banner-out")).toHaveCount(0); await expect(page.locator("main#content")).not.toHaveAttribute("aria-busy", "true");
  // Kay's purpose appears, Jo's basis stays, and saving it over Kay's newer basis is refused
  await expect(purpose).toHaveValue("Kay's purpose"); await expect(basis).toHaveValue("Jo's basis"); expect(await left(page)).toBe(0);
  await save.click(); await expect(page.locator("#toast")).toContainText("This record changed since you opened it"); expect(await stored()).toEqual(["Ticket triage", "Kay's purpose", "Kay's basis"]); await expect(basis).toHaveValue("Jo's basis");
  // with Kay's basis left as it is, a new name is saved beside Kay's text
  await basis.fill("Kay's basis"); await name.fill("Ticket triage v2"); await save.click(); await expect.poll(stored).toEqual(["Ticket triage v2", "Kay's purpose", "Kay's basis"]);
  // a change this page has not read yet is not replaced either
  await expect(page.locator("main#content h1")).toContainText("Ticket triage v2"); await push(page, `/ws/ai/${id}/edit`); await purpose.fill("Jo's purpose");
  await ok(api, "POST", `ws/ai/systems/${id}`, { name: "Ticket triage v2", purpose: "Kay's third purpose", basis: "Kay's basis" }, kay.cookie);
  await save.click(); await expect.poll(() => refused.length).toBe(2); expect((await stored())[1]).toBe("Kay's third purpose"); await expect(purpose).toHaveValue("Jo's purpose");
  expect(errors).toEqual([]); await ctx.close();
});

test("the AI system dialog in My Work sends only what the owner changed, and shows a colleague's newer text to choose from", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  await ok(api, "POST", "ws/ai/systems", { name: "Ticket triage model", purpose: "Routes support tickets", ownerId: priya.id }, jo.cookie);
  const stored = async () => { const a = ((await api.call("GET", "ws/data/ai", {}, jo.cookie)).body as { systems: { name: string; purpose: string; basis: string }[] }).systems[0]; return [a.name, a.purpose, a.basis]; };
  const jordan = (b: Record<string, string>) => ok(api, "POST", "ws/ai/systems/AI-01", { name: "Ticket triage model", purpose: "Routes support tickets", basis: "Pending assessment", ...b }, jo.cookie);
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, priya.cookie, "/ws/work"); const dlg = page.getByRole("dialog", { name: "Update your AI system" });
  await page.getByTestId("your-ai-systems").getByRole("button", { name: /^Update AI-01/ }).click(); const save = dlg.getByRole("button", { name: "Save description" });
  const purpose = dlg.getByLabel("Purpose", { exact: true }), basis = dlg.getByLabel("Basis", { exact: true });
  // another field changed meanwhile: it stays as the colleague wrote it, and appears here
  await jordan({ purpose: "Routes and tags support tickets" }); await basis.fill("Contract"); await save.click(); await expect.poll(stored).toEqual(["Ticket triage model", "Routes and tags support tickets", "Contract"]); await expect(purpose).toHaveValue("Routes and tags support tickets");
  // the same field: refused, both texts are on screen, and the owner chooses
  await purpose.fill("Routes tickets"); await jordan({ purpose: "Routes tickets by product", basis: "Contract" }); await save.click(); await expect(page.locator("#toast")).toContainText("This record changed since you opened it");
  expect((await stored())[1]).toBe("Routes tickets by product"); await expect(purpose).toHaveValue("Routes tickets"); await expect(dlg.getByText("It now says:")).toContainText("Routes tickets by product");
  await dlg.getByRole("button", { name: "Purpose: keep my text" }).click(); await save.click(); await expect.poll(stored).toEqual(["Ticket triage model", "Routes tickets", "Contract"]); await expect(dlg.getByText("It now says:")).toHaveCount(0);
  expect(errors).toEqual([]); await ctx.close();
});

test("a note and a file chosen for one evidence request are not on the next one", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1", "GOV-2"], ownerId: jo.id }, jo.cookie); const ids: string[] = [];
  for (const [controlId, instructions] of [["GOV-1", "Upload the signed access review record."], ["GOV-2", "Upload the signed supplier list."]]) ids.push(String((await ok(api, "POST", "ws/evidence-requests", { controlId, assigneeId: priya.id, due: "2027-03-01", instructions }, jo.cookie)).id));
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, priya.cookie, `/ws/work/${ids[0]}`); const main = page.locator("main#content"); await expect(main).toContainText("signed access review");
  await page.locator("#er-note").fill("Signed by the head of IT"); await page.locator("#er-file").setInputFiles({ name: "review.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await push(page, `/ws/work/${ids[1]}`); await expect(main).toContainText("signed supplier list");
  await expect(page.locator("#er-note")).toHaveValue(""); expect(await page.locator("#er-file").evaluate((el) => (el as HTMLInputElement).files!.length)).toBe(0);
  expect(errors).toEqual([]); await ctx.close();
});

test("a draft written for one record is not shown on the next one, nor a note typed for it", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const text = "Core outage needs a second data centre."; const api = new ApiServer(baseURL!); const { jo } = await withAi(api, text);
  const one = await issue(api, "Core outage", jo.id, jo.cookie), two = await issue(api, "Paper records lost", jo.id, jo.cookie);
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, `/ws/issues/${one}`); const why = page.locator(".why-card");
  await why.getByRole("button", { name: "Write it with AI" }).click(); await expect(why.getByText(text)).toBeVisible();
  await push(page, `/ws/issues/${two}`); await expect(page.locator("main#content h1")).toContainText("Paper records lost");
  await expect(why.getByRole("button", { name: "Write it with AI" })).toBeVisible(); await expect(why.getByText(text)).toHaveCount(0);
  // the register keeps one panel open and changes the risk in it
  const risk = async (title: string) => ok(api, "POST", "ws/risks", { title, l: 3, i: 3 }, jo.cookie); await risk("Core outage"); await risk("Paper records lost");
  await push(page, "/ws/work"); await page.reload(); await settle(page); await push(page, "/ws/risk");
  await page.getByRole("tab", { name: "Register" }).click(); await page.getByRole("row", { name: /Core outage/ }).click(); await expect(page.locator("#riskDetail")).toContainText("Core outage"); await why.getByRole("button", { name: "Write it with AI" }).click(); await expect(why.getByText(text)).toBeVisible();
  const note = page.getByLabel("Reason for closing"); await note.fill("Moved to the second site");
  await page.getByRole("row", { name: /Paper records lost/ }).click(); await expect(page.locator("#riskDetail")).toContainText("Paper records lost");
  await expect(why.getByRole("button", { name: "Write it with AI" })).toBeVisible(); await expect(why.getByText(text)).toHaveCount(0); await expect(note).toHaveValue("");
  expect(errors).toEqual([]); await ctx.close();
});

test("a reason typed for one risk's acceptance is not the reason for the next one's", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const dir = api.dir as unknown as { govPlatform: Map<string, unknown> };
  const jo = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"), sam = await api.member("sam@northwind.example", "admin", "Sam Lee");
  const lee = await api.member("lee@northwind.example", "analyst", "Lee Park"), owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  dir.govPlatform.set(api.company, { tier: "regulated", locks: {} }); (api.dir.memberships.find((m) => m.userId === casey.id) as { duties?: string[] }).duties = ["risk_committee"];
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jo.cookie);
  for (const [n, title] of [[1, "Legacy VPN"], [2, "Shared mailbox"]] as const) {
    await ok(api, "POST", "ws/risks", { title, desc: "Waits for replacement", ownerId: owen.id, treat: "Mitigate", l: 5, i: 5, rl: 3, ri: 4 }, lee.cookie);
    await ok(api, "POST", `ws/risks/RK-0${n}/controls`, { controlId: "GOV-1" }, lee.cookie);
    await ok(api, "POST", `ws/risks/RK-0${n}/submit`, {}, lee.cookie); await ok(api, "POST", `ws/risks/RK-0${n}/approve`, {}, sam.cookie);
    await ok(api, "POST", `ws/risks/RK-0${n}/accept`, { why: "Residual exposure is within the agreed appetite", until: new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10) }, jo.cookie);
  }
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, casey.cookie, "/ws/risk"); const panel = page.locator("#riskDetail");
  await page.getByRole("tab", { name: "Register" }).click(); await page.getByRole("row", { name: /Legacy VPN/ }).click(); await expect(panel).toContainText("Legacy VPN");
  await expect(panel.getByText("Awaiting the Risk Committee", { exact: true })).toHaveCount(2); // the header says it, and so does the box that decides it
  const reason = page.locator("#rk-sa-reason"); await reason.fill("The gateway is retired next month");
  await page.getByRole("row", { name: /Shared mailbox/ }).click(); await expect(panel).toContainText("Shared mailbox"); await expect(reason).toHaveValue("");
  expect(errors).toEqual([]); await ctx.close();
});

test("Export permissions shows each change at once, and a text typed in an open dialog stays", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  await ok(api, "POST", "ws/export-settings", { module: "vendors", roles: ["admin"], reason: "" }, casey.cookie);
  const ctx = await browser.newContext(); const { page, errors } = await open(ctx, api, jo.cookie, "/ws/team/exports"); const main = page.getByTestId("export-permissions"), dlg = page.getByRole("dialog");
  const row = main.getByRole("row", { name: /^Vendors/ }).first(); await expect(row).toBeVisible({ timeout: 60_000 });
  // widening: the row and the list of requests say it waits
  const change = row.getByRole("button", { name: /^Change who may export/ });
  await change.click(); await dlg.getByLabel("Risk Analyst").check(); await dlg.locator("#xp-reason").fill("Analysts prepare the vendor review");
  await dlg.getByRole("button", { name: "Ask for approval" }).click(); await expect(dlg).toHaveCount(0);
  await expect(row).toContainText("Widening waits for approval"); const withdraw = main.getByRole("button", { name: /^Withdraw/ }); await expect(withdraw).toBeVisible();
  // the answer to one change arrives while the next dialog is open: the page behind it is up to date, and the text typed in it stays
  await page.route(/\/four-eyes\/.*\/withdraw$/, async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.fallback(); });
  await withdraw.click(); const read = page.waitForResponse((r) => /\/ws\/export-settings$/.test(r.url()) && r.request().method() === "GET");
  const other = main.getByRole("row", { name: /^Issues/ }).first(); await other.getByRole("button", { name: /^Change who may export/ }).click();
  const role = dlg.getByRole("checkbox", { checked: false }).first(); await role.check(); await dlg.locator("#xp-reason").fill("The audit firm works from the list"); await watch(page, "#xp-reason");
  await read; await expect(main.locator("text=Widening waits for approval")).toHaveCount(0); await expect(dlg.locator("#xp-reason")).toHaveValue("The audit firm works from the list"); expect(await left(page)).toBe(0);
  await dlg.getByRole("button", { name: "Cancel" }).click(); await expect(withdraw).toHaveCount(0);
  // the step-up list: an addition shows at once, and the reopened dialog starts from it
  const steps = main.getByRole("button", { name: "Change step-up list" }); await steps.click();
  const first = dlg.locator("input[type=checkbox]:not(:checked)").first(); const name = (await first.locator("xpath=..").innerText()).trim(); await first.check();
  await dlg.getByRole("button", { name: "Save", exact: true }).click(); await expect(dlg).toHaveCount(0); await steps.click(); await expect(dlg.getByLabel(name, { exact: true })).toBeChecked();
  // taking one off waits for the second admin, and the page says so at once
  await dlg.getByLabel(name, { exact: true }).uncheck(); await dlg.locator("#su-reason").fill("Nobody needs a code for this one");
  await dlg.getByRole("button", { name: "Ask for approval" }).click(); await expect(dlg).toHaveCount(0); await expect(main.getByText("Taking exports off waits for approval")).toBeVisible();
  expect(errors).toEqual([]); await ctx.close();
});
