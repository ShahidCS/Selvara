import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemoryPlatStore } from "@/server/platstore";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";

/* An MFA reset is account-wide, so for a member of more than one company it is made by Selvara platform staff only (SOD_MATRIX sections 3
   and 4; CONTROLS AUTH-07). A membership that can come back counts (suspended, or in a suspended company); one that ended does not. Server through `handle` against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let NORTH = ""; let CONTOSO = "";
const used = new Map<string, number>(); const outbox: MailMessage[] = [];
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); outbox.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  NORTH = dir.addCompany("northwind", "Northwind Test"); CONTOSO = dir.addCompany("contoso", "Contoso Test");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), pstore: new MemoryPlatStore(store), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
  headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } } satisfies Req);
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, name: string, roles: [string, string][]) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); for (const [t, r] of roles) dir.addMember(t, id, r); return id;
}
async function member(email: string, name: string, ...roles: [string, string][]) {
  const id = await person(email, name, roles); const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) }); expect(v.status).toBe(200);
  return { id, cookie: cookieOf(v) };
}
async function superAdmin(email: string, name: string) {
  const id = await person(email, name, []); dir.staff.set(id, "super"); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const cookie = cookieOf(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }));
  const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
  expect((await call("POST", "admin/elevation", { reason: "Reset asked for by a customer", ticket: "OPS-301", minutes: 60, assertion: await key.assert(ch.challenge) }, cookie)).status).toBe(200);
  return { id, cookie };
}
const FORM = { checks: [true, true, true], reason: "Lost authenticator device", reasonText: "Phone lost on a trip", ticket: "SEC-12" };
const PLATFORM_FORM = { checks: ["call-back", "sponsor", "id"], reason: "Lost or replaced phone", details: "Called back on the number on file", ticket: "SEC-77" };
type Row = { userId: string; tenantId: string; role: string; mfa: string };
/** Dana is a Member of Northwind (admins Jordan and Casey) and a Company Admin of Contoso (with Robin). */
async function two() {
  const jordan = await member("jordan@northwind.example", "Jordan Avery", [NORTH, "admin"]); const casey = await member("casey@northwind.example", "Casey Morgan", [NORTH, "admin"]);
  const robin = await member("robin@contoso.example", "Robin Vale", [CONTOSO, "admin"]); const dana = await member("dana@northwind.example", "Dana Whitlock", [NORTH, "employee"], [CONTOSO, "admin"]);
  return { jordan, casey, robin, dana };
}

describe("a person in more than one company", () => {
  it("a company's own admins cannot ask for the reset; the answer names no other company and sends them to Selvara support", async () => {
    const { jordan, casey, dana } = await two();
    const no = await call("POST", `ws/people/${dana.id}/mfa-reset`, { ...FORM, approverId: casey.id }, jordan.cookie);
    expect(no.status).toBe(409); expect(error(no)).toMatch(/Contact Selvara support/); expect(error(no)).not.toMatch(/Contoso|compan/i);
    const entry = log("person.mfa.reset.refused").at(-1)!; expect(entry.tenantId).toBe(NORTH); expect(entry.target).toMatch(/Dana Whitlock/); expect(entry.target).not.toMatch(/Contoso/);
    expect(await auth.mfaEnrolled(dana.id)).toBe(true); expect(log("approval.mfa-reset-member.requested")).toHaveLength(0);
  });
  it("a request made before the person joined another company is refused when it is approved, and nothing is reset", async () => {
    const { jordan, casey } = await two(); const priya = await member("priya@northwind.example", "Priya Nair", [NORTH, "employee"]);
    const a = body<{ id: string }>(await call("POST", `ws/people/${priya.id}/mfa-reset`, { ...FORM, approverId: casey.id }, jordan.cookie));
    dir.addMember(CONTOSO, priya.id, "employee");
    const no = await call("POST", `ws/approvals/${a.id}/approve`, { reason: "Identity confirmed by call-back" }, casey.cookie);
    expect(no.status).toBe(409); expect(error(no)).toMatch(/Selvara support/); expect(await auth.mfaEnrolled(priya.id)).toBe(true);
    expect((await call("GET", "auth/session", {}, priya.cookie)).status).toBe(200); expect(log("person.mfa.reset.refused").at(-1)!.target).toMatch(/Priya Nair/);
    expect((await call("POST", `ws/approvals/${a.id}/reject`, { reason: "Selvara support does this one" }, casey.cookie)).status).toBe(200);
  });
  it("a person in one company is reset by its admins as before; the notice and the email name the company", async () => {
    const { jordan, casey } = await two(); const priya = await member("priya@northwind.example", "Priya Nair", [NORTH, "employee"]);
    const a = body<{ id: string }>(await call("POST", `ws/people/${priya.id}/mfa-reset`, { ...FORM, approverId: casey.id }, jordan.cookie));
    expect((await call("POST", `ws/approvals/${a.id}/approve`, { reason: "Identity confirmed by call-back" }, casey.cookie)).status).toBe(200);
    expect(await auth.mfaEnrolled(priya.id)).toBe(false);
    expect(store.notices.filter((n) => n.userId === priya.id).at(-1)!.text).toMatch(/Northwind Test/); expect(outbox.at(-1)!.text).toMatch(/company admins of Northwind Test/);
  });
  it("platform staff list, ask for and approve it for a plain Member too, with a second super admin; every company they are privileged in is told", async () => {
    const { jordan, casey, robin, dana } = await two(); const priya = await member("priya@northwind.example", "Priya Nair", [NORTH, "employee"]);
    const drew = await superAdmin("drew@platform.example", "Drew Hale"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const rows = body<{ admins: Row[] }>(await call("GET", "admin/mfa", {}, drew.cookie)).admins;
    expect(rows.filter((x) => x.userId === dana.id).map((x) => [x.tenantId, x.role, x.mfa]).sort()).toEqual([[NORTH, "employee", "Enrolled"], [CONTOSO, "admin", "Enrolled"]].sort());
    expect(rows.some((x) => x.userId === priya.id)).toBe(false); // a member of one company only: their admins reset them
    expect((await call("POST", "admin/mfa/requests", { ...PLATFORM_FORM, userId: priya.id, tenantId: NORTH, named: ravi.id }, drew.cookie)).status).toBe(404);
    const asked = await call("POST", "admin/mfa/requests", { ...PLATFORM_FORM, userId: dana.id, tenantId: NORTH, named: ravi.id }, drew.cookie); expect(asked.status).toBe(202);
    const id = body<{ id: string }>(asked).id;
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the three identity checks" }, drew.cookie)).status).toBe(403); // the requester
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the three identity checks" }, ravi.cookie)).status).toBe(200);
    expect(await auth.mfaEnrolled(dana.id)).toBe(false);
    const entries = log("mfa.reset.approved"); expect(entries.map((x) => x.tenantId).sort()).toEqual([null, NORTH, CONTOSO].sort());
    expect(entries.find((x) => x.tenantId === NORTH)!.target).not.toMatch(/Contoso/); expect(entries.find((x) => x.tenantId === CONTOSO)!.target).not.toMatch(/Northwind/);
    const told = (u: string) => store.notices.some((n) => n.userId === u && /Selvara support reset the two-step verification of Dana Whitlock/.test(n.text));
    expect([jordan, casey, robin].map((x) => told(x.id))).toEqual([true, true, true]); expect(told(dana.id)).toBe(false);
    expect(outbox.at(-1)!.to).toBe("dana@northwind.example"); expect(outbox.at(-1)!.text).toMatch(/Selvara support/);
  });
  it.each(["the membership", "the company"])("a membership that can come back counts: %s is suspended", async (what) => {
    const { jordan, casey, dana } = await two(); const drew = await superAdmin("drew@platform.example", "Drew Hale"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const m = dir.memberships.find((x) => x.userId === dana.id && x.tenantId === CONTOSO)!; const co = dir.companies.get(CONTOSO)!;
    const suspend = (on: boolean) => { if (what === "the company") co.status = on ? "Suspended" : "Active"; else m.status = on ? "Suspended" : "Active"; };
    // asked for while it was over, approved once it could come back
    m.status = "Removed"; const a = body<{ id: string }>(await call("POST", `ws/people/${dana.id}/mfa-reset`, { ...FORM, approverId: casey.id }, jordan.cookie)); expect(a.id).toBeTruthy();
    m.status = "Active"; suspend(true);
    const late = await call("POST", `ws/approvals/${a.id}/approve`, { reason: "Identity confirmed by call-back" }, casey.cookie); expect(late.status).toBe(409);
    expect((await call("POST", `ws/approvals/${a.id}/reject`, { reason: "Selvara support does this one" }, casey.cookie)).status).toBe(200);
    const no = await call("POST", `ws/people/${dana.id}/mfa-reset`, { ...FORM, approverId: casey.id }, jordan.cookie); expect(no.status).toBe(409);
    for (const r of [late, no]) { expect(error(r)).toMatch(/Contact Selvara support/); expect(error(r)).not.toMatch(/Contoso|compan|suspend/i); }
    expect(await auth.mfaEnrolled(dana.id)).toBe(true);
    // platform staff serve them, for the company where they are active
    const row = body<{ admins: Row[] }>(await call("GET", "admin/mfa", {}, drew.cookie)).admins.filter((x) => x.userId === dana.id); expect(row).toContainEqual(expect.objectContaining({ tenantId: NORTH, role: "employee" }));
    const id = body<{ id: string }>(await call("POST", "admin/mfa/requests", { ...PLATFORM_FORM, userId: dana.id, tenantId: NORTH, named: ravi.id }, drew.cookie)).id;
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the three identity checks" }, ravi.cookie)).status).toBe(200); expect(await auth.mfaEnrolled(dana.id)).toBe(false);
  });
  it("a membership that ended, one not accepted yet and one in a closed company do not count", async () => {
    const { jordan, casey, dana } = await two(); const m = dir.memberships.find((x) => x.userId === dana.id && x.tenantId === CONTOSO)!;
    const drew = await superAdmin("drew@platform.example", "Drew Hale"); const listed = async () => body<{ admins: Row[] }>(await call("GET", "admin/mfa", {}, drew.cookie)).admins.some((x) => x.userId === dana.id);
    for (const over of [() => { m.status = "Removed"; }, () => { m.status = "Pending"; }, () => { m.status = "Suspended"; dir.companies.get(CONTOSO)!.status = "Closed"; }]) {
      over(); expect(await listed()).toBe(false);
      const a = await call("POST", `ws/people/${dana.id}/mfa-reset`, { ...FORM, approverId: casey.id }, jordan.cookie); expect(a.status).toBe(200);
      expect((await call("POST", `ws/approvals/${body<{ id: string }>(a).id}/reject`, { reason: "Asked for again below" }, casey.cookie)).status).toBe(200);
    }
  });
  it("an approval is refused when the person is no longer in several companies: their own admins reset them", async () => {
    const { dana } = await two(); const drew = await superAdmin("drew@platform.example", "Drew Hale"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const id = body<{ id: string }>(await call("POST", "admin/mfa/requests", { ...PLATFORM_FORM, userId: dana.id, tenantId: NORTH, named: ravi.id }, drew.cookie)).id;
    dir.memberships.find((m) => m.userId === dana.id && m.tenantId === CONTOSO)!.status = "Removed";
    const no = await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the three identity checks" }, ravi.cookie);
    expect(no.status).toBe(409); expect(await auth.mfaEnrolled(dana.id)).toBe(true);
  });
});
