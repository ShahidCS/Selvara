import { expect, test } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { handle, queryOf } from "@/server/core";
import { VCOOKIE } from "@/server/visitor";
import type { MailMessage } from "@/server/mail";
import { onePagePdf } from "../../tests/unit/pdfFixture";

/* The public Trust Center and the page members see, in the production screens against the real server code over the in-memory stand-ins
   (apiServer.ts). Synthetic people, companies and addresses only. */
type Adm = { approvals: { id: string; kind: string; status: string }[]; requests: { id: string }[] };

async function company(origin: string) {
  const api = new ApiServer(origin); const sent: MailMessage[] = []; api.d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const casey = await api.member("casey@northwind.example", "owner", "Casey Morgan");
  const ok = async (path: string, body: Record<string, unknown>, cookie: string) => { const r = await api.call("POST", path, body, cookie); expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as { id: string }; };
  const data = async () => (await api.call("GET", "ws/data/trust", {}, jordan.cookie)).body as Adm;
  const approve = async (kind: string) => { const a = (await data()).approvals.find((x) => x.kind === kind && x.status === "Pending")!; expect((await api.approve("ws/four-eyes", a.id, "Checked and agreed with the team", "casey@northwind.example", casey.cookie)).status).toBeLessThan(300); };
  const doc = async (name: string) => { const { id } = await ok("ws/trust/resources", { name }, jordan.cookie); expect((await api.upload(`ws/trust/resources/${id}/file`, "internal-draft-v3.pdf", onePagePdf(), jordan.cookie)).status).toBe(200); return id; };
  return { api, sent, jordan, casey, ok, data, approve, doc };
}

test("the public page: a request typed before the session ended is still there, access can be asked for again, and a titled document opens", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const c = await company(baseURL!); const id = await c.doc("Penetration test summary"); await c.ok("ws/trust/public-page", { enabled: true }, c.jordan.cookie); await c.approve("trust.public-page");
  const jar = { session: "" };
  await page.route("**/api/**", async (route) => {
    const q = route.request(); const url = new URL(q.url()); const raw = q.postData();
    const out = await handle(c.api.d, { method: q.method(), path: url.pathname.replace(/^\/api\//, "").split("/").filter(Boolean).map(decodeURIComponent), query: queryOf(q.url()), body: raw ? JSON.parse(raw) : {}, ip: "198.51.100.9", cookies: jar.session ? { [VCOOKIE]: jar.session } : {}, headers: { origin: c.api.origin, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } });
    for (const k of out.cookies ?? []) { const m = k.match(new RegExp(`${VCOOKIE}=([^;]*)`)); if (m) jar.session = m[1]; }
    if (out.bytes) await route.fulfill({ status: out.status, headers: out.headers, body: Buffer.from(out.bytes) }); else await route.fulfill({ status: out.status, headers: { "content-type": "application/json" }, body: JSON.stringify(out.body ?? {}) });
  });
  const verify = async (again = true) => {
    // the code belongs to the address it was sent to, also when the field is changed while it is sent
    let go = () => {}; const until = new Promise<void>((r) => { go = r; }); if (again) await page.route(/\/code$/, async (route) => { await until; await route.fallback(); }, { times: 1 });
    await page.getByLabel("Work email").fill("bea@customer.example"); await page.getByRole("button", { name: "Send code" }).click(); if (again) await page.getByLabel("Work email").fill("olaf@customer.example"); go(); await expect(page.getByLabel("Code", { exact: true })).toBeVisible();
    if (again) { await page.getByRole("button", { name: "Send a new code" }).click(); await expect(page.getByText("We sent a new code.")).toBeVisible(); }
    await page.getByLabel("Code", { exact: true }).fill(/is (\d{6})/.exec(c.sent[c.sent.length - 1].text)![1]); await page.getByRole("button", { name: "Confirm", exact: true }).click(); await expect(page.getByText("Verified as")).toContainText("Verified as b•••@");
  };
  await page.goto("/trust/northwind"); await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible({ timeout: 60_000 }); await verify();
  await page.getByRole("button", { name: "Request documents under NDA" }).click(); const form = page.getByRole("form", { name: "Request documents under NDA" });
  const why = form.getByLabel(/Why you need the documents/); await why.fill("Yearly vendor review"); await form.getByRole("textbox").first().fill("Bea Buyer"); await form.getByRole("textbox").nth(1).fill("Customer Test Ltd");
  await form.getByRole("button", { name: /Your relationship with the company/ }).click(); await page.getByRole("option", { name: "Customer", exact: true }).click();
  jar.session = ""; await form.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Your session ended. Confirm your email address again.")).toBeVisible(); await expect(page.getByText("Verified as")).toHaveCount(0);
  await verify(); await expect(why).toHaveValue("Yearly vendor review"); await form.getByRole("button", { name: "Send request" }).click(); await expect(page.getByText("Request sent. You get an email when it is decided.")).toBeVisible(); await expect(page.getByText("Requested", { exact: true }).first()).toBeVisible();

  await c.ok(`ws/trust/requests/${(await c.data()).requests[0].id}/approve`, { resourceIds: [id] }, c.casey.cookie); await page.reload(); await page.getByRole("button", { name: /^I accept the NDA/ }).click();
  await expect(page.getByRole("button", { name: "Ask again to keep access" })).toBeVisible(); await expect(page.locator("body")).not.toContainText("internal-draft");
  await page.getByRole("button", { name: "View Penetration test summary" }).click(); const dlg = page.getByRole("dialog"); await expect(dlg.locator("canvas, iframe").first()).toBeVisible({ timeout: 30_000 }); await expect(dlg).not.toContainText("cannot be shown"); await page.keyboard.press("Escape");
  await page.getByLabel("Your question").fill("Where is the moon?"); await page.getByRole("button", { name: "Ask", exact: true }).click(); await expect(page.getByText("No published answer", { exact: true })).toBeVisible(); await expect(page.getByText("nobody replies to questions here")).toBeVisible();

  // signing out also clears what was typed, for the next person at this browser
  await page.getByRole("button", { name: "Ask again to keep access" }).click(); await why.fill("Typed, then signed out"); await page.getByRole("button", { name: "Sign out" }).click(); await expect(page.getByText("Verified as")).toHaveCount(0);
  await verify(false); await page.getByRole("button", { name: "Ask again to keep access" }).click(); await expect(why).toHaveValue("");
});

test("a Viewer's question keeps its answer on screen, and a document without a file is marked for the company", async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const c = await company(baseURL!); const val = await c.api.member("val@northwind.example", "viewer", "Val Viewer");
  await c.api.serve(page, val.cookie); await page.goto("/ws/trust"); await settle(page);
  await page.locator("#tq").fill("Where is the moon?", { timeout: 60_000 }); await page.getByRole("button", { name: /^Ask/ }).click();
  const answer = page.locator("#tq-ans"); await expect(answer).toContainText("nobody replies to questions here", { timeout: 30_000 }); await page.waitForTimeout(3_000);
  await expect(answer).toContainText("nobody replies to questions here"); expect(c.api.store.auditLog.filter((x) => /^trust\.(chat|question|ask)/.test(x.action)).length).toBeGreaterThan(0);

  await c.ok("ws/trust/resources", { name: "SOC 2 report" }, c.jordan.cookie); const ctx = await browser.newContext(); const own = await ctx.newPage(); await c.api.serve(own, c.jordan.cookie); await own.goto("/ws/trust"); await settle(own);
  const card = own.locator('[data-tour="trust-resources"]'); await expect(card).toContainText("SOC 2 report", { timeout: 60_000 }); await expect(card.getByRole("button", { name: /Make public|Make .* public/ }).first()).toBeDisabled(); await ctx.close();
});
