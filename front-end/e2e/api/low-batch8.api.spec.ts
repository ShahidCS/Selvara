import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { latestSession } from "../../tests/unit/elevationTestSession";
import { COOKIE } from "@/server/core";
import { REINVITE_OPEN } from "@/server/admin";
import type { AuditRow } from "@/server/types";
import { testAuthenticator } from "../../tests/unit/passkeyHelper";
import { ApiServer, PW, settle } from "./apiServer";

/* Low findings, batch 8 (GAP-078), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): Customers in the Admin Console offers "Invite first admin" for an active company with no active admin and no open
   admin invitation (owner decision 2026-12-06: an open invitation of another role does not stop it, but the server refuses one for the same
   address), and shows it unavailable, with the reason, while an admin invitation is open; an elevated super admin asks with a reason, another
   approves, and the company then shows an open admin invitation to email.
   GAP-015 and GAP-070 are database changes with no screen (tests/db/isolation.test.ts). Synthetic people and companies only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
/** What Customers says while an admin invitation is open (features/customers/ApiCustomers.tsx). */
const ADMIN_INVITE_OPEN = "An admin invitation is open: send it with Email first admin. A new first admin can be invited once it runs out, 72 hours after it was created.";
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const HOUR = 3_600_000;

/** A platform super admin signed in with a synthetic passkey (registered at this first sign-in): id and the session cookie's value. */
async function superAdmin(api: ApiServer, email: string, person: string) {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, "super");
  const key = await testAuthenticator(api.d.site.rpId, api.origin);
  const st = (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const v = await api.call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  const cookie = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1]; if (!cookie) throw new Error(`sign-in failed: ${v.status} ${JSON.stringify(v.body)}`);
  return { id, cookie };
}
/** An elevation started now (the passkey step-up before it is proven in admin-batch3.test.ts). */
async function elevate(api: ApiServer, p: { id: string }, name: string) {
  const at = Date.now();
  const entry: AuditRow = { at, actor: name, actorId: p.id, tenantId: null, action: "platform.elevation.started", target: "OPS-7", cat: "Access", space: "admin", ip: "198.51.100.7" };
  expect(await api.d.plat.startElevation(p.id, { reason: "Customer onboarding for a new contract", ticket: "OPS-7", minutes: 30 }, at, entry, await latestSession(api.d.store, p.id))).not.toBeNull();
}

test("GAP-078: Invite first admin for a company with no admin and no open admin invitation; a second super admin approves", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); // Northwind Payments: active, no members, no invitation
  const contoso = api.dir.addCompany("contoso", "Contoso Bank");
  const ada = await api.auth.createUser("ada@contoso.example", PW, "Ada Brook"); api.dir.addMember(contoso, ada, "admin");
  const fabrikam = api.dir.addCompany("fabrikam", "Fabrikam Health");
  api.dir.invites.unshift({ tenantId: fabrikam, id: "d0000000-0000-4000-8000-0000000000cc", email: "first@fabrikam.example", role: "admin", status: "Pending", invitedBy: "Earlier Admin",
    invitedById: "x", createdAt: Date.now() - HOUR, expiresAt: Date.now() + 71 * HOUR, approvalId: undefined, tokenHash: null });
  // Tailspin Toys: no admin, only an open employee invitation (owner decision 2026-12-06: it does not stop a new first admin)
  const tailspin = api.dir.addCompany("tailspin", "Tailspin Toys");
  api.dir.invites.unshift({ tenantId: tailspin, id: "d0000000-0000-4000-8000-0000000000dd", email: "emp@tailspin.example", role: "employee", status: "Pending", invitedBy: "Earlier Admin",
    invitedById: "x", createdAt: Date.now() - HOUR, expiresAt: Date.now() + 71 * HOUR, approvalId: undefined, tokenHash: null });
  const dana = await superAdmin(api, "dana@platform.example", "Dana Reyes"); const riley = await superAdmin(api, "riley@platform.example", "Riley Shaw");
  await elevate(api, dana, "Dana Reyes");

  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  // the server's expected refusal below (409) is the browser's "Failed to load resource" line, not a fault
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text()) && !/status of 409/.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, dana.cookie);
  await page.goto("/admin/customers"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, "/admin/customers");

  const menu = async (company: string) => { await page.getByRole("button", { name: `More actions for ${company}` }).click(); return page.getByRole("menu"); };
  // the list counts open admin invitations, and every open invitation
  await expect(page.getByRole("columnheader", { name: /Open admin invitations/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("columnheader", { name: /All open invitations/ })).toBeVisible();
  // offered only where it applies: not for a company with an admin; unavailable, with the reason, while an admin invitation is open (that one
  // is emailed instead); offered when only an employee invitation is open
  let m = await menu("Contoso Bank");
  await expect(m.getByRole("menuitem", { name: "Suspend: Contoso Bank" })).toBeVisible({ timeout: 30_000 });
  await expect(m.getByRole("menuitem", { name: /Invite a new first admin/ })).toHaveCount(0); await page.keyboard.press("Escape");
  m = await menu("Fabrikam Health");
  await expect(m.getByRole("menuitem", { name: "Email the first admin invitation: Fabrikam Health" })).toBeVisible();
  const blocked = m.getByRole("menuitem", { name: "Invite a new first admin: Fabrikam Health" });
  await expect(blocked).toBeDisabled(); await expect(blocked).toHaveAttribute("title", ADMIN_INVITE_OPEN); await expect(blocked).toContainText(`unavailable: ${ADMIN_INVITE_OPEN}`);
  await page.keyboard.press("Escape");
  m = await menu("Tailspin Toys");
  await expect(m.getByRole("menuitem", { name: "Email the first admin invitation: Tailspin Toys" })).toHaveCount(0);
  await m.getByRole("menuitem", { name: "Invite a new first admin: Tailspin Toys" }).click();
  const tdlg = page.getByRole("dialog", { name: "Invite a new first admin to Tailspin Toys" });
  await expect(tdlg).toBeVisible();
  // the employee's own address is refused by the server, which says why; nothing is asked
  await tdlg.getByLabel("New first admin's work email").fill("emp@tailspin.example");
  await tdlg.getByLabel(/^Reason/).fill("The company's admins all left (ticket OPS-45)");
  await tdlg.getByRole("button", { name: "Request invitation" }).click();
  await expect(tdlg.getByRole("alert")).toHaveText(REINVITE_OPEN["address-invite"], { timeout: 30_000 });
  await tdlg.getByRole("button", { name: "Cancel" }).click(); await expect(tdlg).toHaveCount(0);

  m = await menu("Northwind Payments");
  await m.getByRole("menuitem", { name: "Invite a new first admin: Northwind Payments" }).click();
  const dlg = page.getByRole("dialog", { name: "Invite a new first admin to Northwind Payments" });
  await expect(dlg).toBeVisible();
  // checked before sending: the address, then the reason
  await dlg.getByLabel("New first admin's work email").fill("not-an-address");
  await dlg.getByRole("button", { name: "Request invitation" }).click();
  await expect(dlg.getByRole("alert")).toHaveText("Enter the new first admin's work email.");
  await expect(dlg.getByLabel("New first admin's work email")).toBeFocused();
  await dlg.getByLabel("New first admin's work email").fill("Noor.Admin@Northwind.example");
  await dlg.getByLabel(/^Reason/).fill("short");
  await dlg.getByRole("button", { name: "Request invitation" }).click();
  await expect(dlg.getByRole("alert")).toHaveText("Give a reason of at least 10 characters.");
  await expect(dlg.getByLabel(/^Reason/)).toBeFocused();
  await dlg.getByLabel(/^Reason/).fill("The first admin left before accepting (ticket OPS-44)");
  await dlg.getByRole("button", { name: "Request invitation" }).click();
  await expect(page.getByText("Request sent: another platform super admin approves it under Requests")).toBeVisible({ timeout: 30_000 });
  await expect(dlg).toHaveCount(0);
  expect(api.dir.invites.filter((i) => i.tenantId === api.company)).toEqual([]); // nothing until a second super admin approves

  // the request, as the server recorded it; a second elevated super admin approves it
  const req = (await api.call("GET", "admin/approvals", {}, riley.cookie)).body as { id: string; kind: string; title: string; status: string }[];
  const mine = req.filter((a) => a.kind === "platform-company-admin-invite");
  expect(mine.map((a) => [a.title, a.status])).toEqual([["Invite a new first admin to northwind (Northwind Payments): noor.admin@northwind.example", "Pending"]]);
  await elevate(api, riley, "Riley Shaw");
  const ok = await api.call("POST", `admin/approvals/${mine[0].id}/approve`, { reason: "Confirmed with the customer by phone" }, riley.cookie);
  expect(ok.body).toEqual({ status: "Approved" });
  expect(api.dir.invites.filter((i) => i.tenantId === api.company).map((i) => [i.email, i.role, i.status])).toEqual([["noor.admin@northwind.example", "admin", "Pending"]]);
  expect(api.store.auditLog.filter((x) => x.action === "tenant.admin_invited").map((x) => [x.tenantId, x.target]))
    .toEqual([[api.company, "northwind: no active admin; new first admin invited: noor.admin@northwind.example"]]);

  // the screen now shows the open admin invitation and offers to email it; inviting is unavailable, with the reason
  await page.reload(); await settle(page); await push(page, "/admin/customers");
  m = await menu("Northwind Payments");
  await expect(m.getByRole("menuitem", { name: "Email the first admin invitation: Northwind Payments" })).toBeVisible({ timeout: 30_000 });
  await expect(m.getByRole("menuitem", { name: "Invite a new first admin: Northwind Payments" })).toBeDisabled();
  await expect(m.getByRole("menuitem", { name: "Invite a new first admin: Northwind Payments" })).toHaveAttribute("title", ADMIN_INVITE_OPEN);
  expect(api.failures).toEqual([]); expect(errors).toEqual([]); await ctx.close();
});
