import { beforeEach, describe, expect, it } from "vitest";
import { latestSession } from "./elevationTestSession";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform, REINVITE_REFUSED, type PlatformCompany } from "@/server/platform";
import { REINVITE_OPEN } from "@/server/admin";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Mailer, MailMessage } from "@/server/mail";
import type { AuditRow, Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";

/* Low findings, batch 8 (SOD_MATRIX section 1; CONTROLS ACC-02 and LOG-07), through `handle`, as /api runs it, against the in-memory stand-ins
   (tests/db proves the database half: migrations 0031 and 0032):
   - GAP-078: a company with no active admin and no open admin invitation gets a new first admin by invitation, through a request a second
     elevated platform super admin approves; recorded in the platform's log and the company's; refused when the company changed in between.
     Owner decision (2026-12-06, migration 0032): an open invitation of another role does not stop it, unless it is for the same address;
     the refusal says which, when the request is made and when it is approved;
   - GAP-070: erasing a person rewrites only whole words, only in the logs of companies they belonged to or were invited to and in the platform's
     own log, and each log records the numbers of its redacted entries (the in-memory stand-in of audit_redact_person).
   GAP-015 (platform staff never read workspace records, even in a support session) is a database rule only: tests/db.
   Synthetic people, companies and addresses only; the passkeys are WebCrypto keys made for the test. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71"; const CRON = "c".repeat(40);
const MIN = 60_000; const HOUR = 60 * MIN; const IP = "198.51.100.7";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform; let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); GLOBEX = dir.addCompany("globex-eu", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    mail: MAIL, pstore: new MemoryPlatStore(store), cronSecret: CRON } as Deps;
});
type Jar = Record<string, string>;
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: Jar = {}, headers: Record<string, string> = {}): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: IP, cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", ...headers } } as Req);
const jar = (r: Res, name = COOKIE): Jar => ({ [name]: r.cookies![0].match(new RegExp(`${name}=([^;]*)`))![1] });
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, role: string, name: string, company = ACME) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "super" || role === "support") dir.staff.set(id, role); else dir.addMember(company, id, role);
  return id;
}
/** A company member or a support account (password and an authenticator app); `again` signs in once more. */
async function member(email: string, role: string, name: string, company = ACME) {
  const id = await person(email, role, name, company);
  const again = async () => {
    const st = await call("POST", "auth/sign-in", { email, password: PW });
    return jar(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) }));
  };
  return { id, c: await again(), again };
}
/** A platform super admin: the first sign-in registers the passkey; `again` signs in once more with it. */
async function superAdmin(email: string, name: string) {
  const id = await person(email, "super", name); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  const again = async () => {
    const s2 = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
    return jar(await call("POST", "auth/sign-in/passkey", { ticket: s2.ticket, assertion: await key.assert(s2.challenge) }));
  };
  return { id, c: jar(res), again };
}
const by = (id: string, name: string, action: string, target: string): AuditRow => ({ at: clock, actor: name, actorId: id, tenantId: null, action, target, cat: "Access", space: "admin", ip: IP });
/** An elevation started at the clock's time (the passkey step-up before it is proven in admin-batch3.test.ts). */
const elevate = async (p: { id: string }, minutes = 30, ticket = "OPS-7") => {
  const e = await plat.startElevation(p.id, { reason: "Customer onboarding for a new contract", ticket, minutes }, clock, by(p.id, "Dana Test", "platform.elevation.started", ticket), await latestSession(store, p.id));
  expect(e).not.toBeNull(); return e!;
};
const sentTo = (to: string) => [...sent].reverse().find((m) => m.to === to);
const PSEUDO = "Former member · M-0a1b2c3d";

describe("GAP-078: a new first admin for a company that has none", () => {
  let INITECH = "";
  beforeEach(() => {
    INITECH = dir.addCompany("initech-eu", "Initech Test Co");
    // the platform's first-admin invitation, which ran out unaccepted (as 0006 creates it, from an approved company request)
    plat.requests.push({ id: "c0000000-0000-4000-8000-0000000000aa", kind: "platform-company-create", title: "Create company initech-eu", subject: "initech-eu", payload: {}, needs: 1, approverRoles: ["super"], forbid: [], requestedBy: "x", requestedByName: "Earlier Admin", status: "Approved", createdAt: clock - 100 * HOUR, expiresAt: clock - 76 * HOUR, votes: [] });
    dir.invites.unshift({ tenantId: INITECH, id: "d0000000-0000-4000-8000-0000000000aa", email: "first@initech.example", role: "admin", status: "Pending", invitedBy: "Earlier Admin", invitedById: "x", createdAt: clock - 80 * HOUR, expiresAt: clock - 8 * HOUR, approvalId: "c0000000-0000-4000-8000-0000000000aa", tokenHash: null });
  });
  const ask = (c: Jar, ref: string, adminEmail: string, reason = "The first admin's invitation ran out (ticket OPS-31)") => call("POST", `admin/companies/${ref}/admin-invite`, { adminEmail, reason }, c);

  it("an elevated super admin asks, a second approves; the invitation is created, both logs record it, and the new admin joins with the emailed link", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const riley = await superAdmin("riley@platform.example", "Riley Test");
    expect(body(await ask(dana.c, "initech-eu", "new.admin@initech.example"))).toEqual({ error: "Elevate to make changes." });
    await elevate(dana);
    expect(body(await ask(dana.c, "initech-eu", "not-an-address"))).toEqual({ error: "Enter the new first admin's work email." });
    expect(body(await ask(dana.c, "initech-eu", "new.admin@initech.example", "short"))).toEqual({ error: "Give a reason of at least 10 characters." });
    expect((await ask(dana.c, "nope-eu", "new.admin@initech.example")).status).toBe(404);
    const req = await ask(dana.c, "initech-eu", "New.Admin@Initech.example"); expect(req.status).toBe(202);
    const id = body<{ id: string }>(req).id;
    expect(body(await ask(dana.c, "initech-eu", "other@initech.example"))).toEqual({ error: "A request to invite a first admin to this company is already pending." });
    expect(dir.invites.filter((i) => i.tenantId === INITECH).map((i) => i.status)).toEqual(["Pending"]); // nothing until approved
    expect(log("approval.platform-company-admin-invite.requested").map((x) => x.target)).toEqual([`Invite a new first admin to initech-eu (Initech Test Co): new.admin@initech.example; reason: The first admin's invitation ran out (ticket OPS-31) (${id})`]);
    // four eyes: not the requester, and the approver must be elevated
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Approving my own request" }, dana.c)).status).toBe(403);
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked with the customer" }, riley.c)).status).toBe(403);
    await elevate(riley);
    expect(body(await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked with the customer by phone" }, riley.c))).toEqual({ status: "Approved" });
    const inv = dir.invites.filter((i) => i.tenantId === INITECH);
    expect(inv.map((i) => [i.email, i.status])).toEqual([["new.admin@initech.example", "Pending"], ["first@initech.example", "Expired"]]);
    expect(inv[0]).toMatchObject({ role: "admin", approvalId: id, expiresAt: clock + 72 * HOUR, tokenHash: null });
    expect(log("tenant.admin_invited")).toEqual([expect.objectContaining({ actor: "Platform", actorId: null, tenantId: INITECH, space: "ws", target: "initech-eu: no active admin; new first admin invited: new.admin@initech.example" })]);
    expect(log("platform.company.admin_invited")).toEqual([expect.objectContaining({ actorId: riley.id, tenantId: null, space: "admin",
      target: "initech-eu: no active admin; new first admin invited: new.admin@initech.example; reason: The first admin's invitation ran out (ticket OPS-31); requested by Dana Test, approved by Riley Test" })]);
    // Email first admin sends the new invitation, by email only
    const link = await call("POST", "admin/companies/initech-eu/admin-link", {}, dana.c);
    expect(body(link)).toMatchObject({ emailed: true, email: "new.admin@initech.example" }); expect(JSON.stringify(body(link))).not.toContain("#invite=");
    const token = sentTo("new.admin@initech.example")!.text.match(/#invite=([A-Za-z0-9_-]+)/)![1];
    expect((await call("POST", "auth/join-requests", { name: "Noor Test", email: "new.admin@initech.example", password: PW, invite: token })).status).toBe(202);
    const noor = (await store.profileByEmail("new.admin@initech.example"))!;
    expect(dir.memberships.find((m) => m.tenantId === INITECH && m.userId === noor.id)).toEqual(expect.objectContaining({ role: "admin", status: "Active" }));
    expect(body<{ admins: number }[]>(await call("GET", "admin/companies", {}, dana.c)).find((c) => (c as unknown as { ref: string }).ref === "initech-eu")!.admins).toBe(1);
  });

  it("refused for a company with an admin, an open admin invitation, a closed or suspended status, or platform staff; support cannot ask", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); await superAdmin("riley@platform.example", "Riley Test"); await elevate(dana);
    await person("ada@acme.example", "admin", "Ada Test", ACME);
    expect(body(await ask(dana.c, "acme-eu", "x@acme.example"))).toEqual({ error: "This company has an active admin. Its admins invite people from Team & Rules." });
    dir.invites.unshift({ tenantId: GLOBEX, id: "d0000000-0000-4000-8000-0000000000bb", email: "live@globex.example", role: "admin", status: "Pending", invitedBy: "Someone", invitedById: "x", createdAt: clock, expiresAt: clock + HOUR, approvalId: undefined, tokenHash: null });
    expect(body(await ask(dana.c, "globex-eu", "x@globex.example"))).toEqual({ error: "This company has an open admin invitation (it runs out 72 hours after it was created). Use Email first admin to send it, or ask again once it has run out." });
    dir.companies.get(INITECH)!.status = "Suspended";
    expect(body(await ask(dana.c, "initech-eu", "x@initech.example"))).toEqual({ error: "The company is suspended. A new first admin is invited only to an active company." });
    dir.companies.get(INITECH)!.status = "Active";
    await person("sam@platform.example", "support", "Sam Test");
    expect(body(await ask(dana.c, "initech-eu", "sam@platform.example"))).toEqual({ error: "Platform staff cannot be a company admin." });
    const sam = await member("sam2@platform.example", "support", "Sam Two");
    expect((await ask(sam.c, "initech-eu", "x@initech.example")).status).toBe(403);
    expect(log("approval.platform-company-admin-invite.requested")).toHaveLength(0);
  });

  it("when the company changed before the approval, the vote is undone and the request stays pending with the reason", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const riley = await superAdmin("riley@platform.example", "Riley Test");
    await elevate(dana); await elevate(riley);
    const id = body<{ id: string }>(await ask(dana.c, "initech-eu", "new.admin@initech.example")).id;
    await person("late@initech.example", "admin", "Late Admin", INITECH); // the company got an admin in between
    expect(body(await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked with the customer by phone" }, riley.c)))
      .toEqual({ error: "The company has an active admin now. Reject this request: its admins invite people from Team & Rules." });
    const row = body<{ id: string; status: string; votes: unknown[] }[]>(await call("GET", "admin/approvals", {}, riley.c)).find((x) => x.id === id)!;
    expect([row.status, row.votes]).toEqual(["Pending", []]);
    expect(dir.invites.filter((i) => i.tenantId === INITECH).map((i) => i.email)).toEqual(["first@initech.example"]);
    expect(log("tenant.admin_invited")).toHaveLength(0);
  });

  /* Owner decision (2026-12-06): only an open ADMIN invitation, or an open invitation (any role) for the same address, stops a new first admin;
     an open invitation of another role for another address never does (it used to, for up to 72 hours). The company list counts both. */
  let n = 0;
  const invite = (tenantId: string, email: string, role: string, expiresAt = clock + HOUR) => {
    dir.invites.unshift({ tenantId, id: `e0000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, email, role, status: "Pending", invitedBy: "Someone", invitedById: "x", createdAt: clock - HOUR, expiresAt, approvalId: undefined, tokenHash: null });
    return dir.invites[0];
  };
  const row = async (c: Jar, ref: string) => body<PlatformCompany[]>(await call("GET", "admin/companies", {}, c)).find((x) => x.ref === ref)!;

  it("an open employee invitation does not stop the request; an open admin invitation, one for the same address, or an active admin does, and the refusal says which", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const riley = await superAdmin("riley@platform.example", "Riley Test"); await elevate(dana);
    // Initech: no admin, its first admin's invitation ran out (beforeEach), and an employee invitation is open
    invite(INITECH, "emp@initech.example", "employee");
    expect(await row(dana.c, "initech-eu")).toMatchObject({ admins: 0, pendingInvites: 1, pendingAdminInvites: 0 });
    // the employee's own address: refused, and it says why
    expect(body(await ask(dana.c, "initech-eu", " Emp@Initech.example"))).toEqual({ error: REINVITE_OPEN["address-invite"] });
    expect(REINVITE_OPEN["address-invite"]).toBe("This address has an open invitation to this company, for another role (it runs out 72 hours after it was created). Ask for another address, or ask again once it has run out.");
    // any other address: the open employee invitation does not stop it
    const okReq = await ask(dana.c, "initech-eu", "new.admin@initech.example"); expect(okReq.status).toBe(202);
    expect(log("approval.platform-company-admin-invite.requested").map((x) => x.target)).toEqual([expect.stringContaining("Invite a new first admin to initech-eu (Initech Test Co): new.admin@initech.example")]);
    // Globex: no admin and an open admin invitation (and an employee one): refused for any address, the admin invitation's own included
    invite(GLOBEX, "emp@globex.example", "employee"); invite(GLOBEX, "first@globex.example", "admin");
    expect(await row(dana.c, "globex-eu")).toMatchObject({ admins: 0, pendingInvites: 2, pendingAdminInvites: 1 });
    expect(body(await ask(dana.c, "globex-eu", "x@globex.example"))).toEqual({ error: REINVITE_OPEN["admin-invite"] });
    expect(body(await ask(dana.c, "globex-eu", "emp@globex.example"))).toEqual({ error: REINVITE_OPEN["admin-invite"] });
    expect(body(await ask(dana.c, "globex-eu", "first@globex.example"))).toEqual({ error: REINVITE_OPEN["admin-invite"] });
    // once that admin invitation has run out, it no longer counts, and the request goes through
    dir.invites[0].expiresAt = clock - 1;
    expect(await row(dana.c, "globex-eu")).toMatchObject({ pendingInvites: 1, pendingAdminInvites: 0 });
    expect((await ask(dana.c, "globex-eu", "second@globex.example")).status).toBe(202);
    // Acme: an active admin, with no invitation at all
    await person("ada@acme.example", "admin", "Ada Test", ACME);
    expect(body(await ask(dana.c, "acme-eu", "x@acme.example"))).toEqual({ error: "This company has an active admin. Its admins invite people from Team & Rules." });
    expect(log("approval.platform-company-admin-invite.requested")).toHaveLength(2);
    // the stand-in of platform_reinvite_open_invite (0032), as the database: an elevated platform super admin only (Riley is not elevated)
    await expect(plat.reinviteOpenInvite(riley.id, GLOBEX, "x@globex.example", clock)).rejects.toMatchObject({ code: "42501" });
  });

  it("at approval the same rule: an employee invitation for another address does not stop it; one for the address, or an admin invitation, does and says which", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const riley = await superAdmin("riley@platform.example", "Riley Test");
    await elevate(dana); await elevate(riley);
    const id = body<{ id: string }>(await ask(dana.c, "initech-eu", "new.admin@initech.example")).id;
    const approve = async () => body(await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked with the customer by phone" }, riley.c));
    const pending = async () => body<{ id: string; status: string; votes: unknown[] }[]>(await call("GET", "admin/approvals", {}, riley.c)).find((x) => x.id === id)!;
    // an employee invitation for the same address appeared in between: the vote is undone and the request stays pending, with the reason
    const same = invite(INITECH, "new.admin@initech.example", "employee");
    expect(await approve()).toEqual({ error: REINVITE_REFUSED["address-invite"] });
    expect(await pending()).toMatchObject({ status: "Pending", votes: [] });
    // that one was revoked; an admin invitation for another address appeared
    same.status = "Revoked"; const adm = invite(INITECH, "other.admin@initech.example", "admin");
    expect(await approve()).toEqual({ error: REINVITE_REFUSED["admin-invite"] });
    expect(await pending()).toMatchObject({ status: "Pending", votes: [] });
    expect(log("tenant.admin_invited")).toHaveLength(0);
    // that one was revoked too; an employee invitation for another address stays open and does not stop it
    adm.status = "Revoked"; invite(INITECH, "emp@initech.example", "employee");
    expect(await approve()).toEqual({ status: "Approved" });
    expect(dir.invites.filter((i) => i.tenantId === INITECH && i.status === "Pending").map((i) => [i.email, i.role])).toEqual([["new.admin@initech.example", "admin"], ["emp@initech.example", "employee"]]);
    expect(log("tenant.admin_invited").map((x) => x.target)).toEqual(["initech-eu: no active admin; new first admin invited: new.admin@initech.example"]);
    expect(await row(dana.c, "initech-eu")).toMatchObject({ pendingInvites: 2, pendingAdminInvites: 1 });
  });
});

describe("GAP-070: erasure rewrites whole words only, in the person's own companies and the platform's log, and lists the entries", () => {
  it("the stand-in of audit_redact_person (0031)", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); await elevate(dana);
    const ivo = await person("ivo.bell@acme.example", "employee", "Ivo Bell", ACME);
    dir.memberships.find((m) => m.userId === ivo)!.status = "Removed"; // offboarded by the company first
    const put = async (tenantId: string | null, actor: string, actorId: string | null, target: string) => { const e: AuditRow = { at: clock, actor, actorId, tenantId, action: "test.entry", target, cat: "Access", space: tenantId ? "ws" : "admin", ip: IP }; await store.audit(e); return e; };
    const own = await put(ACME, "Ivo Bell", ivo, "Badge export");
    const named = await put(ACME, "Ada Test", "a", "Ivo Bell <ivo.bell@acme.example>: employee → owner");
    const longer = await put(ACME, "Ada Test", "a", "Ivo Bellamy and Ivo Bell-Smith joined; mail ivo.bell@acme.example.uk");
    const other = await put(GLOBEX, "Gus Test", "g", "Ivo Bell from the supplier called");
    const platform = await put(null, "Dana Test", dana.id, "MFA reset for Ivo Bell (ticket OPS-77)");
    const r = await plat.erasePerson(dana.id, ivo, PSEUDO);
    expect(r.auditEntries).toBe(3);
    expect([own.actor, own.ip, own.target]).toEqual([PSEUDO, "", "Badge export"]);
    expect(named.target).toBe(`${PSEUDO} <[erased address]>: employee → owner`);
    expect(longer.target).toBe("Ivo Bellamy and Ivo Bell-Smith joined; mail ivo.bell@acme.example.uk");
    expect(other.target).toBe("Ivo Bell from the supplier called");
    expect(platform.target).toBe(`MFA reset for ${PSEUDO} (ticket OPS-77)`);
    const n = (e: AuditRow) => store.sealOfEntry(e)!.n;
    const listed = log("privacy.audit.redacted").map((x) => [x.tenantId, x.actor, x.target]);
    expect(listed).toEqual(expect.arrayContaining([
      [ACME, "Platform", `${PSEUDO}: entries ${[n(own), n(named)].sort((a, b) => a - b).join(", ")} redacted (names and addresses replaced, salts removed)`],
      [null, "Platform", `${PSEUDO}: entries ${n(platform)} redacted (names and addresses replaced, salts removed)`],
    ]));
    expect(listed).toHaveLength(2); // none for Globex, where Ivo never belonged
  });
});
