import { expect, test, type Page } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { VCOOKIE } from "@/server/visitor";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";

/* The vendor portal's sign-in and evidence while files cannot be accepted, in the production screens against the real server code over the
   in-memory stand-ins (apiServer.ts). Synthetic people, companies and addresses only. */
const LEAD = "contact@vendor.example"; const CUSTOMER = "Northwind Payments";

async function setup(origin: string, page: Page) {
  const api = new ApiServer(origin); const sent: MailMessage[] = [];
  api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const v = await api.call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, jordan.cookie); const id = (v.body as { id: string }).id;
  expect((await api.call("POST", `ws/vendors/${id}/questionnaire/email`, { email: LEAD }, jordan.cookie)).status).toBe(200);
  const last = (re: RegExp) => re.exec([...sent].reverse().find((m) => m.to === LEAD && re.test(m.text))!.text)![1]; const jar = { session: "" }; const net = { secret: "" };
  await page.route("**/api/**", async (route) => {
    const q = route.request(); const url = new URL(q.url()); const path = url.pathname.replace(/^\/api\//, ""); const raw = q.postData(); const mark = q.headers()["x-vendor-page"];
    const out = await api.call(q.method(), path + url.search, raw ? JSON.parse(raw) : {}, undefined, mark === undefined ? {} : { "x-vendor-page": mark }, jar.session ? { [VCOOKIE]: jar.session } : {});
    for (const c of out.cookies ?? []) { const m = c.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) jar.session = m[1]; }
    if (path === "vendor-portal/mfa/enroll") net.secret = (out.body as { secret: string }).secret;
    await route.fulfill({ status: out.status, headers: { "content-type": "application/json" }, body: JSON.stringify(out.body ?? {}) });
  });
  return { api, id, jordan, net, jar, sent, link: last(/#t=([A-Za-z0-9_-]+)/), code: () => last(/code for .* is (\d{6})/), codes: () => sent.filter((m) => /code for/.test(m.text)).length };
}

test("the link names the company and its last day; a mistyped address, a new code and an expired set-up can all be put right on the page", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(baseURL!, page); await page.goto(`/vendor-portal#t=${s.link}`);
  const main = page.locator("main"); await expect(main).toContainText(`${CUSTOMER} has asked your organisation`, { timeout: 60_000 }); await expect(main).toContainText(/works until \d{1,2} \w{3} \d{4}, or until the answers are submitted/); await expect(main).not.toContainText("Example Co");
  const address = page.getByLabel("Confirm the work email this request was sent to"); const code = page.getByLabel("6-digit code");
  await address.fill("contcat@vendor.example"); await page.getByRole("button", { name: "Continue" }).click();
  await expect(main).toContainText("check your junk folder and the address you typed"); expect(s.codes()).toBe(0); await expect(code).toBeVisible();
  await page.getByRole("button", { name: "Send a new code" }).click(); await expect(page.getByText("A new code was asked for.")).toBeVisible(); expect(s.codes()).toBe(0);
  await page.getByRole("button", { name: "Use another address" }).click(); await expect(address).toHaveValue("contcat@vendor.example"); await address.fill(LEAD); await page.getByRole("button", { name: "Continue" }).click();
  await expect(code).toBeVisible(); await code.fill(s.code() === "000000" ? "111111" : "000000"); await page.getByRole("button", { name: "Verify" }).click(); await expect(page.getByText("That code did not work.")).toBeVisible();
  await page.getByRole("button", { name: "Send a new code" }).click(); await expect(page.getByText("A new code was asked for.")).toBeVisible(); expect(s.codes()).toBe(2);
  await code.fill(s.code()); await page.getByRole("button", { name: "Verify" }).click();
  // the key on screen is kept for a short time; afterwards the set-up starts again in the same session
  const auth = page.getByLabel("Authentication code"); await expect(auth).toBeVisible(); await expect.poll(() => s.net.secret).not.toBe(""); const old = s.net.secret; for (const k of [...s.api.store.kv.keys()]) if (k.startsWith("vmfa-setup|")) s.api.store.kv.delete(k);
  await auth.fill("123456"); await page.getByRole("button", { name: "Verify and continue" }).click(); await expect(page.getByText("The set-up has expired. Start again.")).toBeVisible();
  await page.getByRole("button", { name: "Start again" }).click(); await expect(page.getByRole("button", { name: "Verify and continue" })).toBeEnabled(); expect(s.net.secret).not.toBe(old);
  await auth.fill(await totpAt(s.net.secret, s.api.d.now())); await page.getByRole("button", { name: "Verify and continue" }).click(); await page.getByLabel(/I have stored my recover/).check(); await page.getByRole("button", { name: "Continue to the questionnaire" }).click();

  // no file can be accepted here: nothing offers one, and a comment describes the evidence
  await expect(page.getByText("Files cannot be added at the moment.")).toBeVisible({ timeout: 30_000 }); await expect(page.getByText("Add file")).toHaveCount(0);
  for (const g of await page.getByRole("radiogroup").all()) await g.getByLabel("Yes", { exact: true }).check();
  const submit = page.getByRole("button", { name: `Submit to ${CUSTOMER}` }); await expect(page.getByText(/still need a comment that describes the evidence\./)).toBeVisible({ timeout: 30_000 }); await expect(submit).toBeDisabled();
  const must = page.getByRole("group", { name: /\(required\)/ }); const n = await must.count(); expect(n).toBeGreaterThan(1);
  for (const q of await must.all()) await q.getByRole("textbox").fill("Independent report from May");
  await expect(submit).toBeEnabled({ timeout: 30_000 }); await submit.click(); await expect(page.getByRole("heading", { name: "Thank you, your answers were submitted" })).toBeVisible({ timeout: 30_000 });

  // the company sees which answers came without their evidence
  const ctx = await browser.newContext(); const own = await ctx.newPage(); await s.api.serve(own, s.jordan.cookie); await own.goto(`/ws/vendors/${s.id}`); await settle(own);
  await expect(own.getByText("Evidence not attached", { exact: true })).toHaveCount(n, { timeout: 60_000 }); await expect(own.getByText(`${n} answers say Yes without the evidence attached`)).toBeVisible(); await ctx.close();

  // a reload without the link asks for the link first
  s.jar.session = ""; await page.reload(); await expect(page.getByRole("heading", { name: "Open the link in your email again" })).toBeVisible({ timeout: 30_000 });
});

test("when files are accepted again while the page is open, a refused submission brings Add file back", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(baseURL!, page); const token = s.link; const call = async (path: string, body: Record<string, unknown>) => {
    const r = await s.api.call("POST", `vendor-portal/${path}`, body, undefined, {}, s.jar.session ? { [VCOOKIE]: s.jar.session } : {}); expect(r.status, path).toBe(200);
    for (const c of r.cookies ?? []) { const m = c.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) s.jar.session = m[1]; } return r.body as { secret: string };
  };
  await call("verify-email", { token, email: LEAD }); await call("verify-code", { token, email: LEAD, code: s.code() }); const { secret } = await call("mfa/enroll", {}); await call("mfa/confirm", { code: await totpAt(secret, s.api.d.now()) });
  await page.goto("/vendor-portal"); await expect(page.getByText("Files cannot be added at the moment.")).toBeVisible({ timeout: 60_000 });
  for (const g of await page.getByRole("radiogroup").all()) await g.getByLabel("Yes", { exact: true }).check();
  for (const q of await page.getByRole("group", { name: /\(required\)/ }).all()) await q.getByRole("textbox").fill("Independent report from May");
  const submit = page.getByRole("button", { name: `Submit to ${CUSTOMER}` }); await expect(submit).toBeEnabled({ timeout: 30_000 });
  s.api.d.scanner = { scan: async () => ({ clean: true, engine: "Test scanner" }) } as unknown as typeof s.api.d.scanner; await submit.click();
  await expect(page.getByText(/still need evidence attached/).first()).toBeVisible({ timeout: 30_000 }); await expect(page.getByText("Add file").first()).toBeVisible(); await expect(page.getByText("Files cannot be added at the moment.")).toHaveCount(0); await expect(submit).toBeDisabled();
});
