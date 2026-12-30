import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";
import { COOKIE } from "@/server/core";
import { VCOOKIE } from "@/server/visitor";
import { MemoryHelpDesk } from "@/server/helpdesk";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";
import { onePagePdf } from "../../tests/unit/pdfFixture";

/* The production screens against the real server code over the in-memory stand-ins (apiServer.ts): a field that stays open while its text is
   saved is cleared of what was sent, and keeps what was typed since (lib/unlessTyped.ts, lib/typedField.ts). The tests hold back the answer of a
   save that is already stored, type, and then let the answer go. Synthetic people and companies only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body as Record<string, unknown>;
};
async function open(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const page = await (await browser.newContext()).newPage(); const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto("/ws/work"); await settle(page); await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await push(page, to); return { page, errors };
}
/** `press` clicks and returns once the change whose address ends in `path` is stored; its answer waits for `answer`. */
function holdBack(api: ApiServer) {
  let path = "", release = () => {}, reached = () => {}, go: Promise<void> | null = null; const call = api.call.bind(api);
  api.call = async (...a: Parameters<typeof call>) => { const r = await call(...a); if (go && a[0] !== "GET" && String(a[1]).endsWith(path)) { reached(); await go; } return r; };
  return {
    press: async (button: Locator, to: string) => { path = to; const stored = new Promise<void>((r) => { reached = r; }); go = new Promise<void>((r) => { release = r; }); await button.click(); await stored; },
    answer: () => { go = null; release(); },
  };
}

test("a reply, a progress note and a note for the reviewer: what was sent is cleared, what was typed since stays", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); api.d.help = new MemoryHelpDesk(api.store); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const priya = await api.member("priya@northwind.example", "employee", "Priya Nair"); const h = holdBack(api);
  await ok(api, "POST", "ws/issues", { title: "Backups not restored since June", sev: "Low", ownerId: priya.id, due: "2027-03-01" }, jo.cookie);
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: jo.id }, jo.cookie);
  const er = String((await ok(api, "POST", "ws/evidence-requests", { controlId: "GOV-1", assigneeId: priya.id, due: "2027-03-01", instructions: "Upload the signed access review record." }, jo.cookie)).id);
  expect((await api.upload(`ws/evidence-requests/${er}/files`, "review.pdf", onePagePdf(), priya.cookie)).status).toBeLessThan(300);
  await ok(api, "POST", "help/questions", { subject: "How do I map a control?", body: "I want one control for two frameworks.", topic: "controls-evidence" }, priya.cookie);
  const { page, errors } = await open(browser, api, priya.cookie, "/help/questions");

  const reply = page.getByLabel(/^Reply to /), send = page.getByRole("button", { name: "Send reply" }), thread = page.getByRole("list", { name: /^Messages on / });
  await reply.fill("It is GOV-1"); await h.press(send, "/follow-up"); await reply.fill("And GOV-2 as well"); h.answer();
  await expect(thread).toContainText("It is GOV-1"); await expect(reply).toHaveValue("And GOV-2 as well");
  await send.click(); await expect(thread).toContainText("And GOV-2 as well"); await expect(reply).toHaveValue("");

  await push(page, "/ws/work"); await page.getByRole("button", { name: /^Update: .*Backups not restored since June/ }).first().click();
  const dlg = page.getByRole("dialog", { name: "Update your issue" }), note = dlg.getByLabel("Add a progress note"), add = dlg.getByRole("button", { name: "Add note" }), notes = dlg.getByRole("list", { name: "Progress notes, newest first" });
  await note.fill("The job runs again"); await h.press(add, "/notes"); await note.fill("The restore is tested on Monday"); h.answer();
  await expect(notes).toContainText("The job runs again"); await expect(add).toBeEnabled(); await expect(note).toHaveValue("The restore is tested on Monday");
  await add.click(); await expect(notes).toContainText("The restore is tested on Monday"); await expect(note).toHaveValue("");
  await dlg.getByRole("button", { name: "Close", exact: true }).last().click();

  await push(page, `/ws/work/${er}`); const why = page.locator("#er-note"), file = page.locator("#er-file");
  // another file can be chosen once the one before is stored
  let refuse = () => {}; const until = new Promise<void>((r) => { refuse = r; }); await page.route("**/api/ws/evidence-requests/*/files*", async (route) => { await until; await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "Try again later." }) }); });
  await file.setInputFiles({ name: "list.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") }); await page.getByRole("button", { name: "Upload file" }).click(); await expect(page.getByRole("button", { name: "Uploading…" })).toBeVisible(); await expect(file).toBeDisabled(); refuse(); await expect(file).toBeEnabled();
  await why.fill("Signed by the head of IT"); await h.press(page.getByRole("button", { name: "Submit evidence" }), "/submit"); await why.fill("Signed again in June"); h.answer();
  await expect(page.locator("#toast")).toContainText("waiting for review"); await expect(page.getByRole("button", { name: "Submit evidence" })).toBeVisible(); await expect(why).toHaveValue("Signed again in June");
  expect(errors).toEqual([]); await page.context().close();
});

test("settings that show the saved value again: domains, lockout numbers and a time zone chosen since stay", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const h = holdBack(api);
  const { page, errors } = await open(browser, api, jo.cookie, "/ws/team/signin"); const toast = page.locator("#toast");
  const list = page.locator("#jd-list"), save = page.getByRole("button", { name: "Save domains" });
  await list.fill("Northwind.example\n"); await h.press(save, "team/settings"); await list.fill("northwind.example\nnorthwind.test"); h.answer();
  await expect(toast).toContainText("northwind.example only"); await expect(list).toHaveValue("northwind.example\nnorthwind.test");
  await save.click(); await expect(toast).toContainText("northwind.example, northwind.test only"); await expect(list).toHaveValue("northwind.example\nnorthwind.test");
  await list.fill("Northwind.example\n"); await save.click(); await expect(list).toHaveValue("northwind.example"); // not typed in since: it shows what was saved

  await page.getByRole("radio", { name: "Custom" }).click(); const att = page.locator("#alk-att"), mins = page.locator("#alk-min");
  await att.fill("7"); await mins.fill("45"); await h.press(page.getByRole("button", { name: "Save", exact: true }), "team/settings"); await mins.fill("60"); h.answer();
  await expect(toast).toContainText("Account lockout saved"); await expect(att).toHaveValue("7"); await expect(mins).toHaveValue("60");
  const custom = page.getByRole("radio", { name: "Custom" }), pci = page.getByRole("radio", { name: "PCI DSS v4" }); // the choice itself, too
  await h.press(pci, "team/settings"); await custom.click(); h.answer(); await expect(toast).toContainText("Account lockout: PCI DSS v4"); await expect(custom).toBeChecked(); await expect(mins).toHaveValue("60");

  await push(page, "/auth/profile"); const zone = page.locator("#my-tz"); await expect(zone).toBeVisible({ timeout: 60_000 });
  await zone.selectOption("Europe/Paris"); await h.press(page.getByRole("button", { name: "Save time zone" }), "me/time-zone"); await zone.selectOption("Asia/Tokyo"); h.answer();
  await expect(toast).toContainText("Your time zone: Europe/Paris"); await expect(zone).toHaveValue("Asia/Tokyo");
  await h.press(page.getByRole("button", { name: "Save time zone" }), "me/time-zone"); await zone.selectOption("Europe/Paris"); h.answer(); // the zone saved before, chosen again
  await expect(toast).toContainText("Your time zone: Asia/Tokyo"); await expect(zone).toHaveValue("Europe/Paris"); await page.getByRole("button", { name: "Save time zone" }).click(); await expect(toast).toContainText("Your time zone: Europe/Paris"); await expect(zone).toHaveValue("Europe/Paris");
  expect(errors).toEqual([]); await page.context().close();
});

test("a risk's score chosen while the scores are being saved stays, and can be saved next", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const h = holdBack(api);
  await ok(api, "POST", "ws/risks", { title: "Storage array out of support", desc: "", ownerId: jo.id, treat: "Mitigate", l: 3, i: 3, rl: 2, ri: 3 }, jo.cookie);
  await ok(api, "POST", "ws/risks", { title: "Badge reader offline", desc: "", ownerId: jo.id, treat: "Mitigate", l: 2, i: 2, rl: 1, ri: 2 }, jo.cookie); await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: jo.id }, jo.cookie);
  const stored = async () => { const r = ((await api.call("GET", "ws/data/risk", {}, jo.cookie)).body as { risks: { title: string; cl: number; ci: number }[] }).risks.find((x) => x.title.startsWith("Storage"))!; return [r.cl, r.ci]; };
  const { page, errors } = await open(browser, api, jo.cookie, "/ws/risk"); await page.getByRole("tab", { name: "Register" }).click(); await page.getByRole("row", { name: /Storage array/ }).click();
  const panel = page.locator("#riskDetail"), save = panel.getByRole("button", { name: "Save scores" }); const l = panel.locator("select[id$='-cl']"), i = panel.locator("select[id$='-ci']");
  await l.selectOption("4"); await h.press(save, "/scores"); await i.selectOption("5"); h.answer();
  await expect(page.locator("#toast")).toContainText("Scores saved"); expect(await stored()).toEqual([4, 3]); await expect(l).toHaveValue("4"); await expect(i).toHaveValue("5");
  await save.click(); await expect.poll(stored).toEqual([4, 5]); await expect(save).toHaveCount(0);
  // another risk opened while a control is being mapped: what is chosen there stays, also when it is the same control
  const pick = panel.getByRole("combobox", { name: "Map a control" }); await pick.selectOption("GOV-1"); await h.press(panel.getByRole("button", { name: "Map control" }), "/controls"); await page.getByRole("row", { name: /Badge reader/ }).click();
  await expect(panel).toContainText("Badge reader offline"); await expect(pick).toHaveValue(""); await pick.selectOption("GOV-1"); h.answer(); await expect(page.locator("#toast")).toContainText("GOV-1 mapped"); await expect(pick).toHaveValue("GOV-1");
  expect(errors).toEqual([]); await page.context().close();
});

test("vendor portal: a newer code and another colleague's address typed while the last one is sent stay", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const LEAD = "contact@vendor.example"; const api = new ApiServer(baseURL!); const sent: MailMessage[] = []; const h = holdBack(api);
  api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
  const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); const id = String((await ok(api, "POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, jo.cookie)).id);
  await ok(api, "POST", `ws/vendors/${id}/questionnaire/email`, { email: LEAD }, jo.cookie); const last = (re: RegExp) => re.exec([...sent].reverse().find((m) => m.to === LEAD && re.test(m.text))!.text)![1]; let session = "", secret = "";
  await page.route("**/api/**", async (route) => {
    const q = route.request(); const url = new URL(q.url()); const path = url.pathname.replace(/^\/api\//, ""); const raw = q.postData(); const mark = q.headers()["x-vendor-page"];
    const out = await api.call(q.method(), path + url.search, raw ? JSON.parse(raw) : {}, undefined, mark === undefined ? {} : { "x-vendor-page": mark }, session ? { [VCOOKIE]: session } : {});
    for (const c of out.cookies ?? []) { const m = c.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) session = m[1]; }
    if (path === "vendor-portal/mfa/enroll") secret = (out.body as { secret: string }).secret;
    await route.fulfill({ status: out.status, headers: { "content-type": "application/json" }, body: JSON.stringify(out.body ?? {}) });
  });
  await page.goto(`/vendor-portal#t=${last(/#t=([A-Za-z0-9_-]+)/)}`); await page.getByLabel("Confirm the work email this request was sent to").fill(LEAD, { timeout: 60_000 }); await page.getByRole("button", { name: "Continue" }).click();
  const code = page.getByLabel("6-digit code"), verify = page.getByRole("button", { name: "Verify", exact: true }); await expect(code).toBeVisible(); const right = last(/code for .* is (\d{6})/);
  await code.fill(right === "000000" ? "111111" : "000000"); await h.press(verify, "verify-code"); await code.fill(right); h.answer();
  await expect(page.getByText("That code did not work.")).toBeVisible(); await expect(code).toHaveValue(right); await verify.click();
  const auth = page.getByLabel("Authentication code"); await expect(auth).toBeVisible(); await expect.poll(() => secret).not.toBe(""); const now = await totpAt(secret, api.d.now());
  await auth.fill(now === "000000" ? "111111" : "000000"); await h.press(page.getByRole("button", { name: "Verify and continue" }), "mfa/confirm"); await auth.fill(now); h.answer();
  await expect(page.getByRole("button", { name: "Verify and continue" })).toBeEnabled(); await expect(auth).toHaveValue(now); await auth.fill(await totpAt(secret, api.d.now())); await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.getByLabel(/I have stored my recover/).check(); await page.getByRole("button", { name: "Continue to the questionnaire" }).click();

  const email = page.getByLabel("Colleague's work email"), add = page.getByRole("button", { name: "Add colleague" }), helping = page.locator("section[aria-labelledby=vp-collab]"); await expect(email).toBeVisible({ timeout: 30_000 });
  await email.fill("ana@vendor.example"); await h.press(add, "collaborators"); await email.fill("ben@vendor.example"); h.answer();
  await expect(helping.getByRole("listitem")).toHaveText([/ana@vendor/]); await expect(email).toHaveValue("ben@vendor.example");
  await add.click(); await expect(helping.getByRole("listitem")).toHaveCount(2); await expect(email).toHaveValue("");
});

test("fields of a record: text put back while other text is saved stays, and days chosen while sharing is stopped can be shared next", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"), mo = await api.member("morgan@auditfirm.example", "auditor", "Morgan Blake"); const h = holdBack(api); const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const issue = String((await ok(api, "POST", "ws/issues", { title: "Backups not restored since June", sev: "Low", ownerId: jo.id, due: "2027-03-01" }, jo.cookie)).id); await ok(api, "POST", `ws/issues/${issue}/rca`, { rootCause: "The job had no owner", corrective: "" }, jo.cookie);
  const stored = async () => ((await api.call("GET", "ws/data/issues", {}, jo.cookie)).body as { issues: { id: string; rootCause: string }[] }).issues.find((x) => x.id === issue)!.rootCause;
  const { page, errors } = await open(browser, api, jo.cookie, `/ws/issues/${issue}`); const toast = page.locator("#toast");
  const cause = page.getByLabel("Root cause", { exact: true }), save = page.getByRole("button", { name: "Save root cause" }); await cause.fill("The job was switched off"); await h.press(save, "/rca"); await cause.fill("The job had no owner"); h.answer();
  await expect(toast).toContainText("Root cause saved"); expect(await stored()).toBe("The job was switched off"); await expect(cause).toHaveValue("The job had no owner"); await save.click(); await expect.poll(stored).toBe("The job had no owner");

  const id = String((await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jo.cookie)).id); await ok(api, "POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: day(30) }, jo.cookie); await ok(api, "POST", `ws/audits/${id}/log-share`, { from: day(-7), to: day(0) }, jo.cookie);
  await page.reload(); await settle(page); await push(page, `/ws/audits/${id}`); await page.getByRole("tab", { name: "Shared with the auditor" }).click();
  const from = page.getByLabel("First day"), to = page.getByLabel("Last day"); await expect(from).toHaveValue(day(-7), { timeout: 30_000 });
  await h.press(page.getByRole("button", { name: "Stop sharing" }), "/log-share"); await from.fill(day(-3)); h.answer(); await expect(toast).toContainText("no longer shared"); await expect(from).toHaveValue(day(-3)); await expect(to).toHaveValue("");
  await to.fill(day(-1)); await page.getByRole("button", { name: "Share audit log" }).click(); await expect(page.getByText(`Shared: ${day(-3)} to ${day(-1)}`)).toBeVisible({ timeout: 30_000 });

  // a choice that saves at once: the one made while the other is being saved stays
  await ok(api, "POST", "ws/evidence-request-settings", { overdueAt: "17:00" }, jo.cookie); await page.reload(); await settle(page); await push(page, "/ws/evidence"); await page.getByRole("tab", { name: /Requests/ }).click();
  const box = page.getByTestId("er-overdue"), end = box.getByRole("radio", { name: "End of the due day" }), at = box.getByRole("radio", { name: "At a set time" }); await expect(at).toBeChecked({ timeout: 30_000 });
  await h.press(end, "evidence-request-settings"); await at.click(); h.answer(); await expect(toast).toContainText("Overdue from the end of the due day"); await expect(at).toBeChecked(); await box.getByRole("button", { name: "Save time" }).click(); await expect(toast).toContainText("Overdue from 17:00"); await expect(at).toBeChecked();
  expect(errors).toEqual([]); await page.context().close();
});

test("what a change did not send stays: a control chosen while another is removed, and an answer typed before the question is closed", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); api.d.help = new MemoryHelpDesk(api.store); const jo = await api.member("jo@northwind.example", "admin", "Jo Avery"); await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"], ownerId: jo.id }, jo.cookie);
  const a = await open(browser, api, jo.cookie, "/ws/frameworks/iso27001"); const row = a.page.locator(".fwreq").first(); await row.locator(".fwreq-head").click({ timeout: 30_000 });
  const pick = row.getByRole("combobox", { name: "Add or remove a control mapping" }); const on = async (id: string) => { if (!(await row.getByRole("button", { name: `Remove ${id} from` }).count())) { await pick.selectOption(id); await row.getByRole("button", { name: "Map control" }).click(); } await expect(row.getByRole("button", { name: `Remove ${id} from` })).toBeVisible(); await expect(pick).toHaveValue(""); };
  await on("GOV-1"); await pick.selectOption("IAM-1"); await row.getByRole("button", { name: "Remove GOV-1 from" }).click(); await expect(a.page.locator("#toast")).toContainText("GOV-1 unmapped"); await expect(pick).toHaveValue("IAM-1");
  expect(a.errors).toEqual([]); await a.page.context().close();

  await ok(api, "POST", "help/questions", { subject: "How do I map a control?", body: "I want one control for two frameworks.", topic: "controls-evidence" }, jo.cookie);
  const email = "sam@platform.example", staff = await api.auth.createUser(email, PW, "Sam Hayes"); await api.auth.confirmUser(staff); await api.store.insertProfile({ id: staff, email, person: "Sam Hayes", status: "Active", requestedAt: Date.now() }); api.dir.staff.set(staff, "support");
  const ticket = ((await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string }).ticket; const cookie = (await api.call("POST", "auth/sign-in/verify", { ticket, code: await api.code(email) })).cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
  const page = await (await browser.newContext()).newPage(); await api.serve(page, cookie); await page.goto("/admin/customers"); await settle(page); await page.getByRole("tab", { name: "Support questions" }).click({ timeout: 60_000 }); await page.getByRole("button", { name: /^View / }).click();
  const answer = page.getByLabel("Answer", { exact: true }); await answer.fill("Open the control and choose Map"); await page.getByRole("button", { name: "Close question" }).click(); await expect(page.locator("#toast")).toContainText("closed"); await expect(answer).toHaveValue("Open the control and choose Map");
  await page.getByRole("button", { name: "Reopen" }).click(); await expect(page.locator("#toast")).toContainText("reopened"); await expect(answer).toHaveValue("Open the control and choose Map");
  await page.getByRole("button", { name: "Send answer" }).click(); await expect(page.getByRole("list", { name: /^Messages on / })).toContainText("Open the control and choose Map"); await expect(answer).toHaveValue(""); await page.context().close();
});
