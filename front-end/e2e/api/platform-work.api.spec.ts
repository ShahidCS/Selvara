import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { MFA_CHECKS } from "@/server/admin8";
import { COOKIE } from "@/server/core";
import { latestSession } from "../../tests/unit/elevationTestSession";
import { testAuthenticator } from "../../tests/unit/passkeyHelper";
import { MemoryHelpDesk } from "@/server/helpdesk";
import { GOVERNANCE } from "@/lib/governance";
import type { AuditRow } from "@/server/types";
import { ApiServer, settle } from "./apiServer";

/* Work that waits for platform staff and company admins (owner decisions of 2026-12-29), in the production screens against the real server
   code over the in-memory stand-ins: the address in a notice opens its tab; a super admin asks for a company's tier and locks and the
   approver reads each lock; support withdraws its own request; a person ends their elevation of another session; an approved invitation that
   was not sent says so. Synthetic data only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !/_clientMiddlewareManifest/.test(m.text())) errors.push(m.text().slice(0, 400)); }); page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto(to); await settle(page);
  if (new URL(page.url()).pathname !== to) { await push(page, to); await expect(page).toHaveURL(new RegExp(`${to}$`), { timeout: 30_000 }); }
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  return { page, errors, close: () => ctx.close() };
}
const PW = "Lantern-orbit-Quince-71";
const cookieOf = (v: { cookies?: string[]; status: number }) => { const c = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1]; if (!c) throw new Error(`sign-in failed: ${v.status}`); return c; };
async function account(api: ApiServer, email: string, person: string, role: "super" | "support") {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, role); return id;
}
async function support(api: ApiServer, email: string, person: string) {
  await account(api, email, person, "support"); const st = await api.call("POST", "auth/sign-in", { email, password: PW });
  return cookieOf(await api.call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await api.code(email) }));
}
async function superAdmin(api: ApiServer, email: string, person: string) {
  const id = await account(api, email, person, "super"); const key = await testAuthenticator(api.d.site.rpId, api.origin);
  const start = async () => (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const st = await start(); return { id, email, person, cookie: cookieOf(await api.call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) })),
    again: async () => { const x = await start(); return cookieOf(await api.call("POST", "auth/sign-in/passkey", { ticket: x.ticket, assertion: await key.assert(x.challenge) })); } };
}
/** An elevation of the person's latest session (the passkey step-up before it is proven in admin-batch3.test.ts). */
async function elevate(api: ApiServer, p: { id: string; person: string }) {
  const at = Date.now(); const entry: AuditRow = { at, actor: p.person, actorId: p.id, tenantId: null, action: "platform.elevation.started", target: "OPS-7", cat: "Access", space: "admin", ip: "198.51.100.7" };
  expect(await api.d.plat.startElevation(p.id, { reason: "Reviewing platform requests today", ticket: "OPS-7", minutes: 30 }, at, entry, await latestSession(api.d.store, p.id))).not.toBeNull();
}
const world = (origin: string) => { const api = new ApiServer(origin); api.d.help = new MemoryHelpDesk(api.store); return api; };

test("a super admin asks for a company's tier and a lock; the approver opens the notice's address and reads the setting and its reason", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); const setting = GOVERNANCE[0];
  await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const ravi = await superAdmin(api, "ravi@platform.example", "Ravi Shah"); const erin = await superAdmin(api, "erin@platform.example", "Erin Hale"); await elevate(api, ravi); await elevate(api, erin);
  const r = await as(browser, api, ravi.cookie, "/admin/customers"); await r.page.getByRole("tab", { name: "Companies" }).click();
  await r.page.getByRole("button", { name: /Northwind Payments/ }).last().click(); await r.page.getByRole("menuitem", { name: /Plan tier and setting locks/ }).click();
  const dialog = r.page.getByRole("dialog"); await dialog.getByRole("radio", { name: "Regulated" }).click();
  await dialog.locator("summary", { hasText: setting.area }).first().click(); await dialog.getByRole("switch", { name: `Lock: ${setting.label}` }).click();
  await dialog.getByLabel("Reason for the lock (at least 10 characters)").fill("Required by the customer's regulator"); await dialog.getByLabel(/^Reason \(at least 15/).fill("Customer signed the regulated plan"); await dialog.getByLabel("Ticket reference").fill("OPS-48");
  await dialog.getByRole("button", { name: "Request change" }).click(); await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  const notice = api.store.notices.find((n) => n.userId === erin.id && /asks for a decision/.test(n.text))!; expect(notice.link).toBe("/admin/customers/requests"); expect(r.errors).toEqual([]); await r.close();
  const e = await as(browser, api, erin.cookie, notice.link!); await expect(e.page.getByRole("tab", { name: "Requests", exact: true })).toHaveAttribute("aria-selected", "true");
  const row = e.page.getByRole("row", { name: /Set governance of/ }); await expect(row).toBeVisible({ timeout: 30_000 }); await row.getByRole("button", { name: /^More actions for/ }).click(); await e.page.getByRole("menuitem", { name: /^Approve/ }).click();
  const d2 = e.page.getByRole("dialog"); for (const t of [setting.label, "Required by the customer's regulator", "New lock"]) await expect(d2.getByText(t).first()).toBeVisible();
  await d2.getByLabel(/^Reason/).fill("Checked the signed order form"); await d2.getByRole("button", { name: "Approve", exact: true }).click(); await expect(d2).toHaveCount(0, { timeout: 30_000 });
  expect((await api.d.plat.companyGovernance(erin.id, api.company))).toMatchObject({ tier: "regulated", locks: { [setting.key]: "Required by the customer's regulator" } }); expect(e.errors).toEqual([]); await e.close();
});

test("support withdraws its own MFA reset request; a super admin ends their elevation of another session", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!);
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"); await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const ravi = await superAdmin(api, "ravi@platform.example", "Ravi Shah"); const sam = await support(api, "sam@platform.example", "Sam Hayes");
  const asked = await api.call("POST", "admin/mfa/requests", { userId: casey.id, tenantId: api.company, checks: [...MFA_CHECKS], reason: "Lost or replaced phone", details: "Called back on the number on file", ticket: "SEC-78", named: ravi.id }, sam); expect(asked.status, JSON.stringify(asked.body)).toBe(202);
  const s = await as(browser, api, sam, "/admin/customers/requests"); await s.page.getByRole("button", { name: /^Withdraw: Reset MFA of Casey Morgan/ }).click(); await expect(s.page.getByText("Request withdrawn")).toBeVisible({ timeout: 30_000 });
  expect((await api.d.plat.approvals(ravi.id)).find((a) => a.kind === "mfa-reset-admin")!.status).toBe("Withdrawn"); expect(s.errors).toEqual([]); await s.close();
  await elevate(api, ravi); const second = await ravi.again(); const r = await as(browser, api, second, "/admin/elevation");
  await r.page.getByRole("button", { name: "End the other elevation" }).click(); await expect(r.page.getByRole("button", { name: "End the other elevation" })).toHaveCount(0, { timeout: 30_000 });
  expect(api.store.auditLog.filter((a) => a.action === "platform.elevation.ended")).toHaveLength(1); await r.close();
});

test("an approved invitation that could not be emailed says so in the list; a request to join is a task in My Work", async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const api = world(baseURL!); api.d.mail = null;
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const id = ((await api.call("POST", "team/invitations", { email: "robin@northwind.example", role: "admin" }, casey.cookie)).body as { id: string }).id;
  expect((await api.approve("team/approvals", id, "They run the compliance team", "jordan@northwind.example", jordan.cookie)).status).toBe(200);
  expect((await api.call("POST", "auth/join-requests", { name: "Sky Tan", email: "sky@northwind.example", password: PW, company: "northwind" })).status).toBe(202);
  const notice = api.store.notices.find((n) => n.userId === casey.id && /approved your request/.test(n.text))!; const c = await as(browser, api, casey.cookie, notice.link!);
  await expect(c.page.getByRole("row", { name: /robin@northwind\.example/ }).getByText("Approved, link not sent")).toBeVisible({ timeout: 30_000 });
  await push(c.page, "/ws/work"); await expect(c.page.getByText("Decide Sky Tan's request to join").first()).toBeVisible({ timeout: 30_000 }); expect(c.errors).toEqual([]); await c.close();
});
