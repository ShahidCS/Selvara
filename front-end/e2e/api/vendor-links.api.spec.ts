import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ApiServer } from "./apiServer";
import { VCOOKIE } from "@/server/visitor";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";

/* The vendor portal in one browser: a link to another questionnaire is asked about after the open one's answers are saved, and starts its own
   sign-in; answers that could not be saved wait for the same contact on the same questionnaire; and Submit waits for the last change. The
   production screens against the real server code over the in-memory stand-ins (apiServer.ts). Synthetic people and companies only. */
const LEAD = "contact@vendor.example"; const FIRST = "Northwind Payments"; const SECOND = "Contoso Bank";
type Items = Record<string, { answer: string; comment: string }>;

/** Two companies ask the same contact; the browser keeps the portal's cookie as a browser does. `down` drops or holds the draft saves. */
async function setup(browser: Browser, origin: string) {
  const api = new ApiServer(origin); let off = 0; api.d.now = () => Date.now() + off; const sent: MailMessage[] = [];
  api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
  const last = (re: RegExp) => re.exec([...sent].reverse().find((m) => m.to === LEAD && re.test(m.text))!.text)![1];
  const send = async (cookie: string) => {
    const v = await api.call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, cookie); expect(v.status).toBe(200);
    expect((await api.call("POST", `ws/vendors/${(v.body as { id: string }).id}/questionnaire/email`, { email: LEAD }, cookie)).status).toBe(200); return last(/#t=([A-Za-z0-9_-]+)/);
  };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const casey = await api.member("casey@contoso.example", "admin", "Casey Morgan", api.dir.addCompany("contoso", SECOND));
  const link1 = await send(jordan.cookie); const link2 = await send(casey.cookie);
  const net: { drafts: "on" | "off" | Promise<void>; secret: string } = { drafts: "on", secret: "" }; const jar = { session: "" }; const ctx = await browser.newContext(); const errors: string[] = [];
  ctx.on("weberror", (e) => errors.push(e.error().message));
  await ctx.route("**/api/**", async (route) => {
    const q = route.request(); const url = new URL(q.url()); const path = url.pathname.replace(/^\/api\//, "");
    if (path === "vendor-portal/draft") { if (net.drafts === "off") { await route.abort("internetdisconnected"); return; } if (net.drafts !== "on") await net.drafts; }
    const raw = q.postData(); const mark = q.headers()["x-vendor-page"];
    const out = await api.call(q.method(), path + url.search, raw ? JSON.parse(raw) : {}, undefined, mark === undefined ? {} : { "x-vendor-page": mark }, jar.session ? { [VCOOKIE]: jar.session } : {});
    for (const c of out.cookies ?? []) { const m = c.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) jar.session = m[1]; }
    if (path === "vendor-portal/mfa/enroll") net.secret = (out.body as { secret: string }).secret; // the key the authenticator app would hold
    await route.fulfill({ status: out.status, headers: { "content-type": "application/json" }, body: JSON.stringify(out.body ?? {}) }).catch(() => undefined);
  });
  const secrets: Record<string, string> = {};
  /** Signs in on the page as the contact does: the address, the emailed code, then the authenticator (added the first time). */
  const signIn = async (page: Page, who: string, atCodes?: () => Promise<void>) => {
    await page.getByLabel("Confirm the work email this request was sent to").fill(LEAD); await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("6-digit code")).toBeVisible(); await page.getByLabel("6-digit code").fill(last(/code for .* is (\d{6})/)); await page.getByRole("button", { name: "Verify" }).click();
    const code = page.getByLabel("Authentication code"); await expect(code).toBeVisible(); await expect(page.locator("form button[type=submit]")).toBeEnabled(); off += 31_000;
    if (secrets[who]) { await code.fill(await totpAt(secrets[who], api.d.now())); await page.getByRole("button", { name: "Verify", exact: true }).click(); }
    else {
      secrets[who] = net.secret;
      await code.fill(await totpAt(secrets[who], api.d.now())); await page.getByRole("button", { name: "Verify and continue" }).click();
      await expect(page.getByLabel(/I have stored my recover/)).toBeVisible(); await atCodes?.(); await page.getByLabel(/I have stored my recover/).check(); await page.getByRole("button", { name: "Continue to the questionnaire" }).click();
    }
    await expect(page.getByText(`${who} asks Example Vendor Ltd`)).toBeVisible({ timeout: 30_000 });
  };
  const items = async (cookie: string) => ((await api.call("GET", "ws/data/vendors", {}, cookie)).body as { questionnaires: { status: string; portal: { items: Items } }[] }).questionnaires[0];
  return { api, ctx, net, jar, link1, link2, errors, signIn, first: () => items(jordan.cookie), second: () => items(casey.cookie) };
}
const open = async (ctx: BrowserContext, token: string) => { const page = await ctx.newPage(); await page.goto(`/vendor-portal#t=${token}`); return page; };
const paste = (page: Page, token: string) => page.evaluate((t) => { window.location.hash = `t=${t}`; }, token);
const comment = (page: Page, q = "G1") => page.getByLabel(`Comment on ${q}`, { exact: true });
const ask = (page: Page) => page.getByRole("region", { name: "You are signed in to another questionnaire" });
const quiet = async (page: Page) => { await expect(page.locator("body")).not.toContainText(SECOND); await expect(page).toHaveURL(/\/vendor-portal\/?$/); };

test("a second link in a new tab: the open questionnaire's answers are saved first, then the link's own sign-in starts", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(browser, baseURL!); const one = await open(s.ctx, s.link1); await s.signIn(one, FIRST);
  let go = () => undefined as void; s.net.drafts = new Promise<void>((r) => { go = r; });
  await comment(one).fill("Typed just before the second link");
  const two = await open(s.ctx, s.link2); await expect(ask(two)).toBeVisible({ timeout: 60_000 }); await quiet(two);
  await expect(ask(two).getByRole("button", { name: "Save and open the other one" })).toBeFocused();
  await ask(two).getByRole("button", { name: "Save and open the other one" }).click(); await expect(ask(two).getByRole("button", { name: "Saving…" })).toBeVisible();
  await two.waitForTimeout(1_500); await expect(ask(two)).toBeVisible(); expect((await s.first()).portal.items.G1?.comment ?? "").toBe(""); // it waits for the save
  s.net.drafts = "on"; go();
  await expect(two.getByLabel("Confirm the work email this request was sent to")).toBeVisible({ timeout: 30_000 }); await expect(two.getByText("Your answers in the other questionnaire were saved.")).toBeVisible();
  expect((await s.first()).portal.items.G1.comment).toBe("Typed just before the second link");
  await expect(one.getByRole("heading", { name: "This questionnaire is closed in this tab" })).toBeVisible(); await expect(one.getByLabel("Comment on G1")).toHaveCount(0);
  await s.signIn(two, SECOND); await expect(comment(two)).toHaveValue("");
  await comment(two).fill("For the second company"); await expect(two.getByText("(saved)")).toBeVisible({ timeout: 30_000 });
  expect((await s.second()).portal.items.G1.comment).toBe("For the second company"); expect((await s.first()).portal.items.G1.comment).toBe("Typed just before the second link");
  expect(s.errors).toEqual([]); await s.ctx.close();
});

test("a second link pasted over the open questionnaire: stay, a save that fails is named, and a link that ended changes nothing", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(browser, baseURL!); const page = await open(s.ctx, s.link1); await s.signIn(page, FIRST);
  await paste(page, s.link1); await page.waitForTimeout(500); await expect(ask(page)).toHaveCount(0); await expect(comment(page)).toBeVisible(); // its own link
  await paste(page, "x".repeat(43)); await expect(page.getByRole("alert").filter({ hasText: "The link you opened no longer works." })).toBeVisible(); await expect(comment(page)).toBeVisible();
  await comment(page).fill("Still here"); await paste(page, s.link2); await expect(ask(page)).toBeVisible(); await quiet(page);
  await ask(page).getByRole("button", { name: "Stay with this questionnaire" }).click(); await expect(ask(page)).toHaveCount(0); await expect(comment(page)).toHaveValue("Still here");
  s.net.drafts = "off"; await comment(page).fill("Typed while the connection is down"); await paste(page, s.link2); await ask(page).getByRole("button", { name: "Save and open the other one" }).click();
  const left = page.getByRole("region", { name: "Leave without saving?" }); await expect(left).toContainText("Your answer to G1 could not be saved.", { timeout: 30_000 }); await expect(comment(page)).toHaveValue("Typed while the connection is down");
  await left.getByRole("button", { name: "Stay with this questionnaire" }).click(); s.net.drafts = "on"; await page.getByRole("button", { name: "Save again" }).click(); await expect(page.getByText("(saved)")).toBeVisible({ timeout: 30_000 });
  await paste(page, s.link2); await ask(page).getByRole("button", { name: "Save and open the other one" }).click(); await expect(page.getByLabel("Confirm the work email this request was sent to")).toBeVisible({ timeout: 30_000 });
  expect((await s.first()).portal.items.G1.comment).toBe("Typed while the connection is down"); await s.signIn(page, SECOND); await expect(comment(page)).toHaveValue("");
  // a new tab with the first link: staying shows the open questionnaire
  const other = await open(s.ctx, s.link1); await expect(ask(other)).toBeVisible({ timeout: 60_000 }); await expect(other.locator("body")).not.toContainText(FIRST);
  await ask(other).getByRole("button", { name: "Stay with this questionnaire" }).click(); await expect(other.getByText(`${SECOND} asks Example Vendor Ltd`)).toBeVisible();
  expect(s.errors).toEqual([]); await s.ctx.close();
});

test("a second link pasted while the recovery codes are shown: the codes stay on screen", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(browser, baseURL!); const page = await open(s.ctx, s.link1); await s.signIn(page, FIRST, async () => {
    const stored = page.getByLabel(/I have stored my recover/); await paste(page, s.link2); await expect(ask(page)).toContainText("Store the recovery codes below first"); await expect(stored).toBeVisible(); await quiet(page);
    await ask(page).getByRole("button", { name: "Stay with this questionnaire" }).click(); await expect(ask(page)).toHaveCount(0); await paste(page, s.link1); await page.waitForTimeout(500); await expect(stored).toBeVisible();
  });
  await expect(comment(page)).toBeVisible(); expect(s.errors).toEqual([]); await s.ctx.close();
});

test("Submit waits for the last change: a slow save, and a failed one that is saved again", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(browser, baseURL!); const page = await open(s.ctx, s.link1); await s.signIn(page, FIRST); const submit = page.getByRole("button", { name: `Submit to ${FIRST}` });
  for (const g of await page.getByRole("radiogroup").all()) await g.getByLabel("No", { exact: true }).check();
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  let go = () => undefined as void; s.net.drafts = new Promise<void>((r) => { go = r; });
  await comment(page).fill("First part"); await expect(submit).toBeDisabled(); await page.waitForTimeout(1_000); await comment(page).fill("First part and the rest"); await expect(submit).toBeDisabled();
  s.net.drafts = "off"; go(); await expect(page.getByText("Your last change is not saved.")).toBeVisible({ timeout: 30_000 }); await expect(submit).toBeDisabled(); expect((await s.first()).portal.items.G1.comment).toBe("First part");
  await page.getByRole("button", { name: "Save again" }).click(); await expect(page.getByText("Your last change is not saved.")).toBeVisible({ timeout: 30_000 }); await expect(submit).toBeDisabled();
  s.net.drafts = "on"; await page.getByRole("button", { name: "Save again" }).click(); await expect(submit).toBeEnabled({ timeout: 30_000 });
  // while the answers are on their way, none of them can change
  let sent = () => undefined as void; const held = new Promise<void>((r) => { sent = r; }); await s.ctx.route("**/api/vendor-portal/submit", async (route) => { await held; await route.fallback(); });
  await submit.click(); await expect(comment(page)).toBeDisabled(); sent();
  await expect(page.getByRole("heading", { name: "Thank you, your answers were submitted" })).toBeVisible({ timeout: 30_000 }); expect(await s.first()).toMatchObject({ status: "Submitted", portal: { items: { G1: { comment: "First part and the rest" } } } });
  expect(s.errors).toEqual([]); await s.ctx.close();
});

test("signed out for inactivity: the last change is saved first; one that cannot be saved comes back after the next sign-in", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(browser, baseURL!); const page = await s.ctx.newPage(); await page.clock.install(); await page.goto(`/vendor-portal#t=${s.link1}`); await s.signIn(page, FIRST);
  await comment(page).fill("Typed, then away"); await page.clock.fastForward(15 * 60_000 + 1_000);
  await expect(page.getByText("Session ended after 15 minutes without a saved change. Your answers were saved.")).toBeVisible({ timeout: 30_000 }); expect((await s.first()).portal.items.G1.comment).toBe("Typed, then away"); expect(s.jar.session).toBe("");
  await s.signIn(page, FIRST); s.net.drafts = "off"; await comment(page).fill("Typed without a connection"); await page.clock.fastForward(15 * 60_000 + 1_000);
  await expect(page.getByRole("alert").filter({ hasText: "Session ended after 15 minutes without a saved change. Your answer to G1 is not saved. It comes back when you sign in again in this tab." })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("body")).not.toContainText("Typed without a connection"); s.net.drafts = "on"; await s.signIn(page, FIRST);
  await expect(comment(page)).toHaveValue("Typed without a connection"); await expect(page.getByText("Your unsaved answer to G1 is back.")).toBeVisible(); await expect.poll(async () => (await s.first()).portal.items.G1.comment, { timeout: 30_000 }).toBe("Typed without a connection");
  // the server ended the session: the save that finds out keeps the text for the next sign-in, not for another questionnaire
  s.jar.session = ""; await comment(page).fill("Typed after the session ended"); await expect(page.getByRole("alert").filter({ hasText: "Your session ended. Your answer to G1 is not saved." })).toBeVisible({ timeout: 30_000 });
  await paste(page, s.link2); await expect(page.getByLabel("Confirm the work email this request was sent to")).toBeVisible(); await s.signIn(page, SECOND); await expect(comment(page)).toHaveValue(""); await expect(page.getByText("Typed after the session ended")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("selvara.vendor-answers"))).toBeNull(); expect(s.errors).toEqual([]); await s.ctx.close();
});
