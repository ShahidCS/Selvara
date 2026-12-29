import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { MemoryHelpDesk } from "@/server/helpdesk";
import { BILLING_ROLES } from "@/server/ws/billingws";
import { acknowledgesPolicies } from "@/server/ws/policies";
import { modAllowed as serverModAllowed } from "@/server/ws/common";
import type { Payments } from "@/server/billing";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";
import { allowedSpaces, landingPath, modAllowed, ROLES } from "@/lib/rbac";
import { ASSIGNABLE_ROLES, COMPANY_ROLES, grantNeedsSecondAdmin, isPrivilegedRole, ROLE_LABEL, roleChangeNeedsSecondAdmin } from "@/lib/rules";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { decideApproval } from "@/lib/approvalFlow";
import { memberRole } from "@/lib/teamRoles";
import { SodError } from "@/lib/sod";
import { actionableFor } from "@/lib/approvalsWaiting";
import { DEMO_ACCOUNTS, demoEmail, resetSignInState, signOut } from "@/lib/session";
import { resetAcct } from "@/lib/accountSecurity";
import { resetIpGuard } from "@/lib/ipGuard";
import { changeMemberRole, INVITATIONS, inviteMember, USER_ROLES } from "@/services/team";
import { BILLING_ONLY, billingCanManage, changePlan, savePayment, SUBSCRIPTION } from "@/services/billing";
import { getCredentialSettings } from "@/services/auth";
import { attempt, firstStep, forgetSecrets } from "./signinHelper";
import "./demoConfirm";

/* The Billing admin role (owner decision 2026-12-06, docs/architecture/DECISIONS.md): sees Billing & Invoices, My Work, Help and their own
   account; signs in with an authenticator app like every company role; is granted under Team only when a second, different company admin
   approves. Server through `handle` against the in-memory stand-ins, then the demonstration's own store. Synthetic people, companies and
   amounts only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const outbox: MailMessage[] = []; const checkouts: string[] = [];
const PAY: Payments = { mode: "test", webhookSecret: "whsec_test", checkout: async (inv, amount) => { checkouts.push(`${inv.id}:${amount}`); return { id: `cs_test_${checkouts.length}`, url: `https://checkout.stripe.example/c/cs_test_${checkouts.length}` }; }, expire: async () => {}, refund: async () => "re_test_1" };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); outbox.length = 0; checkouts.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), help: new MemoryHelpDesk(store), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store), payments: PAY, mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const used = new Map<string, number>();
async function code(email: string): Promise<string> { // the next unused authenticator code: a person waits for the next 30-second step
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
/** An active member of Acme with `role`, who added an authenticator app at the first sign-in (the server asks every company role to). */
async function account(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW }); expect(st.body).toEqual(expect.objectContaining({ step: "enroll" }));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return { id, cookie: cookieOf(v) };
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  return cookieOf(await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) }));
}
const roleOf = (id: string) => dir.memberships.find((m) => m.tenantId === ACME && m.userId === id)?.role;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const inviteToken = (to: string) => { const m = [...outbox].reverse().find((x) => x.to === to); const t = m?.text.match(/#invite=([A-Za-z0-9_-]+)/)?.[1]; if (!t) throw new Error(`no invitation emailed to ${to}`); return t; };
const teamList = async (cookie: string) => (await call("GET", "team/approvals", {}, cookie)).body as { id: string; status: string; block: string | null; title: string }[];
/** The company's billing account and one open invoice, as the platform keeps them (written here directly, as the platform's own job would). */
async function seedBilling() {
  await (d.pstore as MemoryPlatStore).tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    await t.insert("billing-account", ACME, ACME, { tenantId: ACME, ref: "acme-eu", company: "Acme Test Co", plan: "Starter", cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" }, address: "1 Test Street", method: "Bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: clock });
    await t.insert("billing-invoice", "INV-T-1", ACME, { id: "INV-T-1", tenantId: ACME, ref: "acme-eu", company: "Acme Test Co", from: "2027-01-01", to: "2027-01-31", issuedAt: clock, dueAt: clock + 14 * 86_400_000, currency: "USD", lines: [{ text: "Starter", qty: 1, unit: 10000, amount: 10000 }], subtotal: 10000, taxType: "none", taxRate: 0, tax: 0, total: 10000, rate: { perUsd: 1, source: "test", lockedAt: clock }, status: "Open", paid: 0, credited: 0, refunded: 0, writtenOff: 0, providerPaid: 0 });
  });
}
/** The workspace modules with a server API that a Billing admin's role does not list (a sample of each kind: data, records, logs, keys). */
const REFUSED_DATA = ["overview", "risk", "policies", "me", "evidence", "issues", "vendors", "access", "people", "audits", "auditlog", "reports", "trust", "api", "questionnaires", "integrations", "ai", "frameworks", "controls", "assistant", "commitments"];

describe("Billing admin on the server: what the role opens", () => {
  it("opens Billing & Invoices, My Work, Help and their own account, and nothing else", async () => {
    const robin = await account("robin@company.example", "billing", "Robin Vale");
    expect((await call("GET", "auth/session", {}, robin.cookie)).body).toMatchObject({ roleId: "billing", who: "Robin Vale" });
    expect((await call("GET", "ws/data/billingws", {}, robin.cookie)).status).toBe(200);
    const work = await call("GET", "ws/data/actionable", {}, robin.cookie); // My Work loads, with nothing to acknowledge (no My Account)
    expect(work.status).toBe(200); expect((work.body as { acks: unknown[] }).acks).toEqual([]);
    expect((await call("GET", "help/questions", {}, robin.cookie)).status).toBe(200);
    expect((await call("GET", "me/security", {}, robin.cookie)).status).toBe(200);
    for (const mod of REFUSED_DATA) expect(`${mod} ${(await call("GET", `ws/data/${mod}`, {}, robin.cookie)).status}`).toBe(`${mod} 403`);
    expect((await call("POST", "ws/risks", { title: "A risk a billing admin should not add" }, robin.cookie)).status).toBe(403);
    for (const path of ["team/members", "team/approvals", "team/invitations", "team/settings"]) expect(`${path} ${(await call("GET", path, {}, robin.cookie)).status}`).toBe(`${path} 403`);
    expect((await call("POST", "team/invitations", { email: "someone@company.example", role: "employee" }, robin.cookie)).status).toBe(403);
    for (const path of ["admin/companies", "admin/billing", "admin/approvals"]) expect(`${path} ${(await call("GET", path, {}, robin.cookie)).status}`).toBe(`${path} 403`); // the platform console
  });

  it("the role's modules are the same on the server and in the browser; it never acknowledges policies or approves", () => {
    for (const mod of ["billingws", "work"]) { expect(serverModAllowed("billing", mod)).toBe(true); for (const apiOn of [false, true]) expect(modAllowed("billing", "ws", mod, apiOn)).toBe(true); }
    for (const mod of [...REFUSED_DATA, "team", "appsec"]) { expect(serverModAllowed("billing", mod)).toBe(false); for (const apiOn of [false, true]) expect(`${mod} ${modAllowed("billing", "ws", mod, apiOn)}`).toBe(`${mod} false`); }
    expect(modAllowed("billing", "admin", "billing", false)).toBe(false); // the platform's billing is not the company's
    expect(allowedSpaces("billing")).toEqual(["ws"]);
    expect(acknowledgesPolicies("billing")).toBe(false); expect(acknowledgesPolicies("employee")).toBe(true);
    expect(BILLING_ROLES).toEqual(["admin", "billing"]);
  });
});

describe("Billing admin on the server: billing works as for a company admin", () => {
  it("asks for a plan change and opens the payment page; every other company role but the admin is refused", async () => {
    await seedBilling();
    const robin = await account("robin@company.example", "billing", "Robin Vale");
    const view = (await call("GET", "ws/data/billingws", {}, robin.cookie)).body as { account: { plan: string }; invoices: { id: string; outstanding: number }[]; canPay: boolean };
    expect(view.account.plan).toBe("Starter"); expect(view.invoices.map((i) => [i.id, i.outstanding])).toEqual([["INV-T-1", 10000]]); expect(view.canPay).toBe(true);
    expect((await call("POST", "ws/billing/plan-request", { plan: "Enterprise" }, robin.cookie)).status).toBe(200);
    expect(log("billing.plan_change.requested")).toEqual([expect.objectContaining({ actor: "Robin Vale", tenantId: ACME })]);
    const pay = await call("POST", "ws/billing/invoices/INV-T-1/pay", {}, robin.cookie);
    expect(pay.body).toEqual({ url: "https://checkout.stripe.example/c/cs_test_1" }); expect(checkouts).toEqual(["INV-T-1:10000"]);
    expect(log("invoice.payment_started")).toEqual([expect.objectContaining({ actor: "Robin Vale" })]);
    // the company admin keeps the same access; nobody else gets it
    const jordan = await account("jordan@company.example", "admin", "Jordan Avery");
    expect((await call("GET", "ws/data/billingws", {}, jordan.cookie)).status).toBe(200);
    for (const [email, role, person] of [["olive@company.example", "owner", "Olive Grant"], ["ana@company.example", "analyst", "Ana Ruiz"], ["alex@company.example", "employee", "Alex Kim"], ["aud@company.example", "auditor", "Avery Stone"]]) {
      const p = await account(email, role, person);
      expect(`${role} ${(await call("GET", "ws/data/billingws", {}, p.cookie)).status}`).toBe(`${role} 403`);
      expect(`${role} ${(await call("POST", "ws/billing/plan-request", { plan: "Professional" }, p.cookie)).status}`).toBe(`${role} 403`);
      expect(`${role} ${(await call("POST", "ws/billing/invoices/INV-T-1/pay", {}, p.cookie)).status}`).toBe(`${role} 403`);
    }
    expect(log("billing.plan_change.requested")).toHaveLength(1);
  });
});

describe("Billing admin on the server: MFA", () => {
  it("adds an authenticator app at the first sign-in, needs a code at every sign-in, and cannot remove the last app", async () => {
    const robin = await account("robin@company.example", "billing", "Robin Vale"); // account() checks the enroll step
    const st = await call("POST", "auth/sign-in", { email: "robin@company.example", password: PW });
    expect(st.body).toEqual(expect.objectContaining({ step: "mfa", method: "totp" })); expect(st.cookies ?? []).toEqual([]); // no session on the password alone
    expect((await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: "000000" })).status).toBe(400);
    const only = ((await call("GET", "me/security", {}, robin.cookie)).body as { authenticators: { id: string }[] }).authenticators[0];
    expect((await call("POST", `me/authenticators/${only.id}/remove`, { password: PW, code: await code("robin@company.example") }, robin.cookie)).status).toBe(400); // the last one stays
  });
});

describe("Billing admin on the server: granting it needs a second, different company admin", () => {
  it("a role change to Billing admin is a request; the requester, the member, an owner and an analyst cannot approve it; a second admin does", async () => {
    const jordan = await account("jordan@company.example", "admin", "Jordan Avery");
    const alex = await account("alex@company.example", "employee", "Alex Kim");
    // alone, the grant goes to Selvara platform staff (platform-assisted, migration 0034): withdrawn here, a second admin decides it below
    const solo = await call("POST", `team/members/${alex.id}/role`, { role: "billing" }, jordan.cookie);
    expect([solo.status, (solo.body as { assisted: boolean }).assisted]).toEqual([202, true]);
    expect(log("approval.team-role.requested").at(-1)!.target).toBe(`Grant Billing admin to Alex Kim; platform-assisted (${(solo.body as { id: string }).id})`);
    expect((await call("POST", `team/approvals/${(solo.body as { id: string }).id}/withdraw`, {}, jordan.cookie)).body).toEqual({ status: "Withdrawn" });
    const casey = await account("casey@company.example", "admin", "Casey Morgan");
    const olive = await account("olive@company.example", "owner", "Olive Grant");
    const ana = await account("ana@company.example", "analyst", "Ana Ruiz");
    const req = await call("POST", `team/members/${alex.id}/role`, { role: "billing" }, jordan.cookie);
    expect(req.status).toBe(202); const id = (req.body as { id: string }).id;
    expect(roleOf(alex.id)).toBe("employee"); // nothing changes on request
    expect(log("approval.team-role.requested").at(-1)!.target).toBe(`Grant Billing admin to Alex Kim (${id})`);
    const mine = (await teamList(jordan.cookie)).find((x) => x.id === id)!;
    expect([mine.title, mine.block]).toEqual(["Grant Billing admin to Alex Kim", "Segregation of duties: you cannot approve your own request."]);
    const reason = { reason: "Alex takes over the invoices" };
    expect((await call("POST", `team/approvals/${id}/approve`, reason, jordan.cookie)).status).toBe(403);
    for (const p of [olive, ana, alex]) expect((await call("POST", `team/approvals/${id}/approve`, reason, p.cookie)).status).toBe(403); // not company admins
    expect(roleOf(alex.id)).toBe("employee");
    expect((await call("POST", `team/approvals/${id}/approve`, reason, casey.cookie)).body).toEqual({ status: "Approved" });
    expect(roleOf(alex.id)).toBe("billing");
    expect(log("member.role.changed").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, target: "Alex Kim: employee → billing; requested by Jordan Avery, approved by Casey Morgan" }));
    const ac = await signIn("alex@company.example");
    expect((await call("GET", "ws/data/billingws", {}, ac)).status).toBe(200); // the new role opens billing
    expect((await call("GET", "ws/data/risk", {}, ac)).status).toBe(403); // and nothing more
  });

  it("a rejected request changes nothing", async () => {
    const jordan = await account("jordan@company.example", "admin", "Jordan Avery");
    const casey = await account("casey@company.example", "admin", "Casey Morgan");
    const bea = await account("bea@company.example", "analyst", "Bea Lund");
    const id = ((await call("POST", `team/members/${bea.id}/role`, { role: "billing" }, jordan.cookie)).body as { id: string }).id;
    expect((await call("POST", `team/approvals/${id}/reject`, { reason: "Billing stays with the finance team" }, casey.cookie)).body).toEqual({ status: "Rejected" });
    expect(roleOf(bea.id)).toBe("analyst");
    expect(log("member.role.changed")).toEqual([]);
  });

  it("an invitation as Billing admin exists only after a second admin approves it; the person then joins as Billing admin", async () => {
    const jordan = await account("jordan@company.example", "admin", "Jordan Avery");
    const casey = await account("casey@company.example", "admin", "Casey Morgan");
    const olive = await account("olive@company.example", "owner", "Olive Grant");
    const req = await call("POST", "team/invitations", { email: "pat@company.example", role: "billing" }, jordan.cookie);
    expect([req.status, (req.body as { pending: boolean }).pending]).toEqual([202, true]);
    expect(dir.invites.length).toBe(0);
    const id = (req.body as { id: string }).id; const reason = { reason: "Pat runs accounts payable" };
    expect((await call("POST", `team/approvals/${id}/approve`, reason, jordan.cookie)).status).toBe(403);
    expect((await call("POST", `team/approvals/${id}/approve`, reason, olive.cookie)).status).toBe(403);
    expect((await call("POST", `team/approvals/${id}/approve`, reason, casey.cookie)).body).toEqual({ status: "Approved" });
    const inv = ((await call("GET", "team/invitations", {}, jordan.cookie)).body as { id: string; role: string }[])[0];
    expect(inv.role).toBe("billing");
    await call("POST", `team/invitations/${inv.id}/link`, {}, jordan.cookie);
    await call("POST", "auth/join-requests", { name: "Pat Lane", email: "pat@company.example", password: PW, invite: inviteToken("pat@company.example") });
    expect(roleOf((await store.profileByEmail("pat@company.example"))!.id)).toBe("billing");
    // a rejected invitation request creates no invitation
    const no = ((await call("POST", "team/invitations", { email: "sam@company.example", role: "billing" }, jordan.cookie)).body as { id: string }).id;
    expect((await call("POST", `team/approvals/${no}/reject`, { reason: "Not needed for this quarter" }, casey.cookie)).body).toEqual({ status: "Rejected" });
    expect(dir.invites.some((x) => x.email === "sam@company.example")).toBe(false);
  });

  it("taking the role away follows the role given: to Member at once, to admin or owner with a second admin", async () => {
    const jordan = await account("jordan@company.example", "admin", "Jordan Avery");
    await account("casey@company.example", "admin", "Casey Morgan");
    const robin = await account("robin@company.example", "billing", "Robin Vale");
    const kim = await account("kim@company.example", "billing", "Kim Hale");
    expect((await call("POST", `team/members/${robin.id}/role`, { role: "employee" }, jordan.cookie)).body).toEqual({ pending: false });
    expect(roleOf(robin.id)).toBe("employee");
    expect(log("member.role.changed").at(-1)!.target).toBe("Robin Vale: billing → employee");
    expect((await call("POST", `team/members/${kim.id}/role`, { role: "admin" }, jordan.cookie)).status).toBe(202);
    expect(roleOf(kim.id)).toBe("billing");
    expect((await call("POST", `team/members/${kim.id}/role`, { role: "billing" }, jordan.cookie)).status).toBe(409); // already pending
  });
});

describe("the shared rules", () => {
  it("lists the role as a company role an admin can assign, labels it, and asks a second admin to grant it, not to take it away", () => {
    expect(COMPANY_ROLES).toContain("billing"); expect(ASSIGNABLE_ROLES).toContain("billing"); expect(ROLE_LABEL.billing).toBe("Billing admin");
    expect(isPrivilegedRole("billing")).toBe(false); expect(isPrivilegedRole("Billing admin")).toBe(false); // not an admin for offboarding or MFA resets
    for (const r of ["billing", "Billing admin", "admin", "owner"]) expect(grantNeedsSecondAdmin(r)).toBe(true);
    for (const r of ["employee", "analyst", "auditor", "vendor"]) expect(grantNeedsSecondAdmin(r)).toBe(false);
    expect(roleChangeNeedsSecondAdmin("employee", "billing")).toBe(true);
    expect(roleChangeNeedsSecondAdmin("billing", "employee")).toBe(false);
    expect(roleChangeNeedsSecondAdmin("billing", "owner")).toBe(true);
    expect(roleChangeNeedsSecondAdmin("admin", "billing")).toBe(true);
    expect(roleChangeNeedsSecondAdmin("billing", "billing")).toBe(false);
  });
});

/* ---------- the demonstration (mock mode) ---------- */
const DEMO = ["selvara", "demo"].join("-");
afterEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });

describe("Billing admin in the demonstration", () => {
  it("has a demo persona that lands on Billing & Invoices, with a second sign-in step", async () => {
    expect(ROLES.find((r) => r.id === "billing")).toMatchObject({ name: "Billing admin", spaces: ["ws"], tenant: "cust-101" });
    for (const apiOn of [false, true]) expect(landingPath("billing", "ws", apiOn)).toBe("/ws/billingws");
    expect(DEMO_ACCOUNTS.find((a) => a.roleId === "billing")!.email).toBe(demoEmail("Robin Vale"));
    const st = await firstStep(demoEmail("Robin Vale"), DEMO);
    expect(st).toEqual(expect.objectContaining({ step: "mfa", method: "demo" })); // never signed in on the password alone
    expect(appStore.get().signedIn).toBeFalsy();
    expect((await attempt(demoEmail("Robin Vale"), DEMO)).roleId).toBe("billing");
    forgetSecrets(); resetAcct(); resetSignInState(); signOut(false); resetIpGuard(false);
  });

  it("MFA is required for every company role and cannot be turned off", () => {
    expect(getCredentialSettings().mfaRequired).toBe(true);
  });

  it("works billing like a company admin; other roles are refused by the service, not only the screen", async () => {
    const plan = SUBSCRIPTION.plan; const other = plan === "Enterprise" ? "Professional" : "Enterprise";
    for (const role of ["owner", "analyst", "employee", "auditor", "admin2"]) {
      appStore.set({ role });
      if (role === "admin2") { expect(billingCanManage(role)).toBe(true); continue; }
      expect(billingCanManage(role)).toBe(false);
      await expect(changePlan(other)).rejects.toThrow(SodError);
      await expect(savePayment({ brand: "Visa", last4: "4242", exp: "12/30", name: "Test" })).rejects.toThrow(BILLING_ONLY);
    }
    expect(SUBSCRIPTION.plan).toBe(plan);
    appStore.set({ role: "billing" });
    expect(await changePlan(other)).toEqual({ changed: true, plan: other });
    expect(await changePlan(plan)).toEqual({ changed: true, plan });
  });

  it("My Work loads for a Billing admin, with nothing to acknowledge and nothing to decide", () => {
    appStore.set({ role: "billing" });
    const a = actionableFor("billing");
    expect(a.acks).toEqual([]); expect(a.counts.decisions).toBe(0);
    expect(modAllowed("billing", "ws", "overview", false)).toBe(false); // so the My Work header offers no Overview link
  });

  it("granting the role is a request a second admin approves; the requester, an owner and an analyst cannot; a rejection changes nothing", async () => {
    expect(USER_ROLES).toContain("Billing admin");
    const [p, q] = DATA.people.filter((x) => memberRole(x) === "Member" && !x.contractor);
    appStore.set({ role: "admin" });
    expect(await changeMemberRole(p.id, "Billing admin")).toMatchObject({ pending: true });
    expect(memberRole(p)).toBe("Member");
    const a = approvals.get().list.find((x) => x.kind === "team-role")!;
    expect(a.title).toBe(`Grant Billing admin to ${p.name}`);
    expect(() => decideApproval(a.id, true, "Takes over the invoices")).toThrow(/your own request/);
    for (const role of ["owner", "analyst", "billing"]) { appStore.set({ role }); expect(() => decideApproval(a.id, true, "Takes over the invoices")).toThrow(SodError); }
    expect(memberRole(p)).toBe("Member");
    appStore.set({ role: "admin2" });
    decideApproval(a.id, true, "Takes over the invoices");
    expect(memberRole(p)).toBe("Billing admin");
    expect(WS_AUDIT.some((e) => e.action === "member.role.changed" && e.target === `${p.name}: Member → Billing admin; requested by Jordan Avery, approved by Casey Morgan`)).toBe(true);
    // taking it away to Member is immediate (as on the server)
    appStore.set({ role: "admin" });
    expect(await changeMemberRole(p.id, "Member")).toMatchObject({ pending: false });
    expect(memberRole(p)).toBe("Member");
    // a rejection
    await changeMemberRole(q.id, "Billing admin");
    const b = approvals.get().list.find((x) => x.kind === "team-role" && x.status === "Pending")!;
    appStore.set({ role: "admin2" }); decideApproval(b.id, false, "Billing stays with finance");
    expect(memberRole(q)).toBe("Member");
    delete p.wsRole; delete q.wsRole;
  });

  it("an invitation as Billing admin is issued only after a second admin approves it", async () => {
    appStore.set({ role: "admin" });
    const before = INVITATIONS.length;
    expect(await inviteMember({ email: "new.billing@company.example", role: "Billing admin" })).toMatchObject({ pending: true });
    expect(INVITATIONS.length).toBe(before);
    const a = approvals.get().list.find((x) => x.kind === "team-invite")!;
    expect(() => decideApproval(a.id, true, "Runs accounts payable")).toThrow(SodError);
    appStore.set({ role: "owner" }); expect(() => decideApproval(a.id, true, "Runs accounts payable")).toThrow(SodError);
    appStore.set({ role: "admin2" }); decideApproval(a.id, true, "Runs accounts payable");
    expect(INVITATIONS[0]).toMatchObject({ email: "new.billing@company.example", role: "Billing admin", status: "Pending" });
    // the Billing admin cannot invite anyone
    appStore.set({ role: "billing" });
    await expect(inviteMember({ email: "other@company.example", role: "Member" })).rejects.toThrow(SodError);
  });
});
