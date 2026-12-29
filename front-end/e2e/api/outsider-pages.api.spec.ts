import { expect, test, type Page } from "@playwright/test";
import { ApiServer } from "./apiServer";
import { handle, queryOf } from "@/server/core";
import { VCOOKIE } from "@/server/visitor";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";
import { onePagePdf } from "../../tests/unit/pdfFixture";

/* What people outside the company see when a page does not open, when only some answers may change, and when they leave the updates list: the
   production screens against the real server code over the in-memory stand-ins (apiServer.ts). Synthetic people and companies only. */
const LEAD = "contact@vendor.example";

async function setup(page: Page, origin: string) {
  const api = new ApiServer(origin); let off = 0; api.d.now = () => Date.now() + off; const sent: MailMessage[] = []; api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const jar = { session: "" }; const net = { down: false };
  const last = (re: RegExp) => re.exec([...sent].reverse().find((m) => m.to === LEAD && re.test(m.text))!.text)![1];
  const go = async (method: string, path: string, body: Record<string, unknown> = {}, raw?: Uint8Array, query: Record<string, string[]> = {}) => {
    const out = await handle(api.d, { method, path: path.split("/").filter(Boolean).map(decodeURIComponent), query, body, raw, ip: "198.51.100.9", cookies: jar.session ? { [VCOOKIE]: jar.session } : {}, headers: { origin, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } });
    for (const k of out.cookies ?? []) { const m = k.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) jar.session = m[1]; } return out;
  };
  await page.route("**/api/**", async (route) => {
    if (net.down) { await route.abort("internetdisconnected"); return; }
    const q = route.request(); const url = new URL(q.url()); const raw = q.postData(); const out = await go(q.method(), url.pathname.replace(/^\/api\//, ""), raw ? JSON.parse(raw) : {}, undefined, queryOf(q.url()));
    if (out.bytes) await route.fulfill({ status: out.status, headers: out.headers, body: Buffer.from(out.bytes) }); else await route.fulfill({ status: out.status, headers: { "content-type": "application/json" }, body: JSON.stringify(out.body ?? {}) });
  });
  const company = async (path: string, body: Record<string, unknown>) => { const r = await api.call("POST", path, body, jordan.cookie); expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as { id: string }; };
  const send = async () => { const v = await company("ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }); return (await company(`ws/vendors/${v.id}/questionnaire/email`, { email: LEAD })).id; };
  const post = async (path: string, body: Record<string, unknown> = {}) => { const r = await go("POST", `vendor-portal/${path}`, body); expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200); return r.body as Record<string, string>; };
  let secret = "";
  const halfWay = async () => { const token = last(/#t=([A-Za-z0-9_-]+)/); await post("verify-email", { token, email: LEAD }); await post("verify-code", { token, email: LEAD, code: last(/code for .* is (\d{6})/) }); };
  const signIn = async () => {
    await halfWay(); off += 31_000;
    if (secret) await post("mfa/verify", { code: await totpAt(secret, api.d.now()) }); else { secret = (await post("mfa/enroll")).secret; await post("mfa/confirm", { code: await totpAt(secret, api.d.now()) }); }
  };
  return { api, net, jar, go, post, company, send, halfWay, signIn, token: () => last(/#t=([A-Za-z0-9_-]+)/) };
}

test("a questionnaire link that does not open: not available for now, a connection that failed, and a link that ended are told apart", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(page, baseURL!); await s.send(); const co = s.api.dir.companies.get(s.api.company)!; co.status = "Suspended";
  await page.goto(`/vendor-portal#t=${s.token()}`); await expect(page.getByRole("heading", { name: "This page is not available right now" })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("main")).not.toContainText(/suspend|Northwind|new link|expired/i);
  s.net.down = true; await page.getByRole("button", { name: "Try again" }).click(); await expect(page.getByRole("heading", { name: "This page could not be loaded" })).toBeVisible({ timeout: 30_000 });
  co.status = "Active"; s.net.down = false; await page.getByRole("button", { name: "Try again" }).click(); await expect(page.getByLabel("Confirm the work email this request was sent to")).toBeVisible({ timeout: 30_000 });
  // a reload before the second step: the link in the email opens it, nothing says that the page is not available
  await s.halfWay(); await page.goto("/vendor-portal?half"); await expect(page.getByRole("heading", { name: "Open the link in your email again" })).toBeVisible({ timeout: 60_000 });
  // a reload while signed in, with the connection down, asks to try again too and opens the questionnaire afterwards
  await s.signIn(); s.net.down = true; await page.goto("/vendor-portal?again"); await expect(page.getByRole("heading", { name: "This page could not be loaded" })).toBeVisible({ timeout: 60_000 });
  s.net.down = false; await page.getByRole("button", { name: "Try again" }).click(); await expect(page.getByRole("heading", { name: "Security questionnaire" })).toBeVisible({ timeout: 30_000 }); await expect(page.locator("main")).toContainText(/The link works until \d/);
  s.jar.session = ""; await page.goto(`/vendor-portal?other#t=${"x".repeat(43)}`); await expect(page.getByRole("heading", { name: "This link does not work" })).toBeVisible({ timeout: 60_000 });
});

test("a clarification: the other answers cannot change, and their files can still be opened", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(page, baseURL!); s.api.d.scanner = { scan: async () => ({ clean: true, engine: "Test scanner" }) } as typeof s.api.d.scanner; const id = await s.send(); await s.signIn();
  const v = (await s.go("GET", "vendor-portal/questionnaire")).body as { questions: { id: string }[] }; const [one, two] = v.questions.map((q) => q.id);
  await s.post("draft", { items: Object.fromEntries(v.questions.map((q) => [q.id, { answer: "N", comment: "Not in place", rev: 0 }])) });
  expect((await s.go("POST", `vendor-portal/files/${one}`, { name: "access-policy.pdf" }, onePagePdf(), { name: ["access-policy.pdf"] })).status).toBe(200); await s.post("submit");
  await s.company(`ws/vendor-questionnaires/${id}/reopen`, { note: "Please explain this answer", questions: [two] }); await s.signIn();
  await page.goto("/vendor-portal"); await expect(page.getByRole("heading", { name: "Clarification requested" })).toBeVisible({ timeout: 60_000 }); await expect(page.getByText("Only the question marked below can change.")).toBeVisible();
  await expect(page.getByLabel(`Comment on ${one}`, { exact: true })).toBeDisabled(); await expect(page.getByRole("radiogroup", { name: `Answer to ${one}` }).getByRole("radio").first()).toBeDisabled(); await expect(page.getByLabel(`Evidence for ${one}`)).toHaveCount(0);
  await expect(page.getByLabel(`Comment on ${two}`, { exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "View access-policy.pdf" }).click(); await expect(page.getByRole("dialog").locator("canvas, iframe").first()).toBeVisible({ timeout: 30_000 }); await page.keyboard.press("Escape");
  await page.getByLabel(`Comment on ${two}`, { exact: true }).fill("Planned for the next quarter"); await expect(page.getByText("(saved)")).toBeVisible({ timeout: 30_000 });
});

test("the unsubscribe link answers while the public page is off, and a page that could not be loaded can be tried again", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const s = await setup(page, baseURL!); const token = "u".repeat(43);
  await s.api.d.ws.tx({ id: "", name: "Public visitor", role: "viewer", tenantId: s.api.company, ip: "" }, Date.now(), async (t) => { await t.insert("trust-sub", "S-1", { email: "bea@customer.example", at: "2026-12-01", token }); });
  await page.goto(`/trust/northwind#unsubscribe=${token}`); await expect(page.getByText("You are unsubscribed from Trust Center updates.")).toBeVisible({ timeout: 60_000 }); await expect(page.getByRole("heading", { name: "This Trust Center is not public" })).toBeVisible();
  await page.goto(`/trust/northwind?again#unsubscribe=${token}`); await expect(page.getByRole("status").filter({ hasText: /not valid|already ended/ })).toBeVisible({ timeout: 60_000 });
  s.net.down = true; await page.goto("/trust/northwind?down"); await expect(page.getByRole("heading", { name: "This page could not be loaded" })).toBeVisible({ timeout: 60_000 });
  s.net.down = false; await page.getByRole("button", { name: "Try again" }).click(); await expect(page.getByRole("heading", { name: "This Trust Center is not public" })).toBeVisible({ timeout: 30_000 });
});
