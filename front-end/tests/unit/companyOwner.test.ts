import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { totpAt } from "@/lib/totp";
import { deputyBlock, OWNER_KEEPS_ADMIN, secondAdminBlock, successorOf, transferBlock } from "@/lib/rules";
import { testAuthenticator } from "./passkeyHelper";

/* Company Owner, deputy and platform-assisted approval (DECISIONS.md "Role journeys review" 3 to 5; migration 0034; SOD_MATRIX section 23).
   Server through `handle` against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const outbox: MailMessage[] = [];
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); outbox.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "super" || role === "support") dir.staff.set(id, role); else dir.addMember(ACME, id, role);
  clock += 1_000; // a later member: membership order decides succession
  return id;
}
async function member(email: string, role: string, name: string) {
  const id = await person(email, role, name);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return { id, cookie: cookieOf(v) };
}
/** A platform super admin, signed in with a passkey; `elevate` starts a live elevation with a passkey step-up. */
async function superAdmin(email: string, name: string) {
  const id = await person(email, "super", name); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const elevate = async () => {
    const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
    const r = await call("POST", "admin/elevation", { reason: "Company has one admin and asked for help", ticket: "OPS-301", minutes: 30, assertion: await key.assert(ch.challenge) }, cookie);
    expect(r.status).toBe(200);
  };
  return { id, cookie, elevate };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const designation = (id: string) => dir.memberships.find((m) => m.tenantId === ACME && m.userId === id)?.designation ?? null;
const roleOf = (id: string) => dir.memberships.find((m) => m.tenantId === ACME && m.userId === id)?.role;
const noticesOf = (id: string) => store.notices.filter((n) => n.userId === id).map((n) => n.text);
const REASON = { reason: "Handing over before a long leave" };

describe("Company Owner: the rules", () => {
  it("only the owner appoints the deputy, who is another active admin", () => {
    expect(deputyBlock({ actorIsOwner: false, target: { activeAdmin: true, isOwner: false, isDeputy: false }, hasDeputy: false })).toBe("Only the Company Owner appoints or removes the deputy.");
    expect(deputyBlock({ actorIsOwner: true, target: { activeAdmin: false, isOwner: false, isDeputy: false }, hasDeputy: false })).toMatch(/active Company Admin/);
    expect(deputyBlock({ actorIsOwner: true, target: { activeAdmin: true, isOwner: true, isDeputy: false }, hasDeputy: false })).toMatch(/cannot also be the deputy/);
    expect(deputyBlock({ actorIsOwner: true, target: null, hasDeputy: false })).toBe("There is no deputy to remove.");
    expect(deputyBlock({ actorIsOwner: true, target: { activeAdmin: true, isOwner: false, isDeputy: false }, hasDeputy: true })).toBeNull();
  });
  it("only the owner transfers the role, to another active admin, one request at a time", () => {
    expect(transferBlock({ actorIsOwner: false, self: false, targetActiveAdmin: true, pending: false })).toMatch(/Only the Company Owner/);
    expect(transferBlock({ actorIsOwner: true, self: true, targetActiveAdmin: true, pending: false })).toMatch(/already the Company Owner/);
    expect(transferBlock({ actorIsOwner: true, self: false, targetActiveAdmin: false, pending: false })).toMatch(/active Company Admin/);
    expect(transferBlock({ actorIsOwner: true, self: false, targetActiveAdmin: true, pending: true })).toMatch(/already pending/);
    expect(transferBlock({ actorIsOwner: true, self: false, targetActiveAdmin: true, pending: false })).toBeNull();
  });
  it("succession: the deputy first, then the longest-serving admin", () => {
    expect(successorOf([])).toBeNull();
    expect(successorOf([{ userId: "b", since: 2 }, { userId: "a", since: 1 }])).toBe("a");
    expect(successorOf([{ userId: "b", since: 2, designation: "deputy" }, { userId: "a", since: 1 }])).toBe("b");
    expect(successorOf([{ userId: "b", since: 1 }, { userId: "a", since: 1 }])).toBe("a");
  });
});

describe("Company Owner and deputy on the server", () => {
  it("the first admin is the Company Owner; Team lists the designation", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const list = body<{ id: string; designation: string | null }[]>(await call("GET", "team/members", {}, casey.cookie));
    expect(list.find((m) => m.id === jordan.id)!.designation).toBe("owner");
    expect(list.find((m) => m.id === casey.id)!.designation).toBeNull();
    expect(body(await call("GET", "team/owner", {}, jordan.cookie))).toEqual({ owner: jordan.id, deputy: null, you: "owner", pending: null });
  });

  it("the owner appoints and removes the deputy; nobody else can, and the deputy must be an active admin", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const alex = await member("alex@company.example", "employee", "Alex Kim");
    expect((await call("POST", "team/deputy", { userId: casey.id }, casey.cookie)).status).toBe(403); // not the owner
    expect(error(await call("POST", "team/deputy", { userId: alex.id }, jordan.cookie))).toMatch(/active Company Admin/);
    expect(error(await call("POST", "team/deputy", { userId: jordan.id }, jordan.cookie))).toMatch(/cannot also be the deputy/);
    expect((await call("POST", "team/deputy", { userId: "not-a-uuid" }, jordan.cookie)).status).toBe(404);
    expect(body(await call("POST", "team/deputy", { userId: casey.id }, jordan.cookie))).toEqual({ deputy: casey.id });
    expect(designation(casey.id)).toBe("deputy");
    expect(log("company.deputy.set").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actorId: jordan.id, target: "Casey Morgan" }));
    expect(noticesOf(casey.id).at(-1)).toBe("Jordan Avery appointed Casey Morgan Deputy Company Owner of Acme Test Co."); expect(noticesOf(jordan.id).filter((x) => /appointed/.test(x))).toEqual([]); // never the person who acted
    expect(body(await call("POST", "team/deputy", { userId: null }, jordan.cookie))).toEqual({ deputy: null });
    expect(designation(casey.id)).toBeNull();
    expect(log("company.deputy.removed").at(-1)!.target).toBe("Casey Morgan");
    expect(error(await call("POST", "team/deputy", { userId: null }, jordan.cookie))).toBe("There is no deputy to remove.");
  });

  it("the Company Owner keeps the admin role: a demotion is refused until the role is transferred", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    await member("riley@company.example", "admin", "Riley Quinn");
    expect(error(await call("POST", `team/members/${jordan.id}/role`, { role: "employee" }, casey.cookie))).toBe(OWNER_KEEPS_ADMIN);
    expect(roleOf(jordan.id)).toBe("admin");
  });

  it("a transfer needs a third admin (never the requester or the new owner); the old owner stays an admin", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const riley = await member("riley@company.example", "admin", "Riley Quinn");
    expect((await call("POST", "team/owner-transfer", { userId: riley.id, ...REASON }, casey.cookie)).status).toBe(403); // not the owner
    expect((await call("POST", "team/owner-transfer", { userId: casey.id, reason: "short" }, jordan.cookie)).status).toBe(400);
    const req = await call("POST", "team/owner-transfer", { userId: casey.id, ...REASON }, jordan.cookie);
    expect([req.status, body<{ assisted: boolean }>(req).assisted]).toEqual([202, false]);
    const id = body<{ id: string }>(req).id;
    expect(error(await call("POST", "team/owner-transfer", { userId: riley.id, ...REASON }, jordan.cookie))).toMatch(/already pending/);
    expect(designation(jordan.id)).toBe("owner"); // nothing changes on request
    expect((await call("POST", `team/approvals/${id}/approve`, REASON, jordan.cookie)).status).toBe(403); // the requester
    expect((await call("POST", `team/approvals/${id}/approve`, REASON, casey.cookie)).status).toBe(403); // the new owner
    expect(body(await call("POST", `team/approvals/${id}/approve`, REASON, riley.cookie))).toEqual({ status: "Approved" });
    expect([designation(jordan.id), designation(casey.id), roleOf(jordan.id)]).toEqual([null, "owner", "admin"]);
    expect(log("company.owner.transferred").at(-1)!.target).toBe("Jordan Avery → Casey Morgan; requested by Jordan Avery, approved by Riley Quinn");
  });

  it("an earlier request that would take admin from the new Company Owner is withdrawn when the transfer is applied, offboarding too", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const riley = await member("riley@company.example", "admin", "Riley Quinn");
    const demote = body<{ id: string }>(await call("POST", `team/members/${casey.id}/role`, { role: "employee" }, riley.cookie)).id;
    const leave = body<{ id: string }>(await call("POST", `ws/people/${casey.id}/offboard`, { transferToId: jordan.id }, riley.cookie)).id;
    const other = body<{ id: string }>(await call("POST", `team/members/${riley.id}/role`, { role: "employee" }, casey.cookie)).id; // about someone else: stays
    const transfer = body<{ id: string }>(await call("POST", "team/owner-transfer", { userId: casey.id, ...REASON }, jordan.cookie)).id;
    expect((await call("POST", `team/approvals/${transfer}/approve`, REASON, riley.cookie)).status).toBe(200);
    const list = body<{ id: string; status: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie));
    expect([demote, other].map((id) => list.find((x) => x.id === id)!.status)).toEqual(["Withdrawn", "Pending"]);
    const people = body<{ approvals: { id: string; status: string }[] }>(await call("GET", "ws/data/people", {}, jordan.cookie)).approvals;
    expect(people.find((x) => x.id === leave)!.status).toBe("Withdrawn");
    expect(log("approval.team-role.withdrawn").at(-1)!.target).toMatch(/Casey Morgan.*Company Owner/); expect(log("approval.offboard.withdrawn").at(-1)!.target).toMatch(/Casey Morgan.*Company Owner/);
    expect((await call("POST", `team/approvals/${demote}/approve`, REASON, jordan.cookie)).status).toBe(409);
    expect((await call("POST", `ws/approvals/${leave}/approve`, REASON, jordan.cookie)).status).toBeGreaterThanOrEqual(400);
    expect([designation(casey.id), roleOf(casey.id)]).toEqual(["owner", "admin"]);
  });

  it("a role request that would take admin from the current Company Owner is refused and closed when it is approved", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const riley = await member("riley@company.example", "admin", "Riley Quinn");
    const demote = body<{ id: string }>(await call("POST", `team/members/${casey.id}/role`, { role: "employee" }, riley.cookie)).id;
    // Casey becomes the owner by succession, with the request still open
    dir.memberships.find((m) => m.userId === jordan.id)!.designation = null; dir.memberships.find((m) => m.userId === casey.id)!.designation = "owner";
    const no = await call("POST", `team/approvals/${demote}/approve`, REASON, jordan.cookie);
    expect([no.status, error(no)]).toEqual([409, expect.stringContaining(OWNER_KEEPS_ADMIN)]); expect(error(no)).toMatch(/closed/);
    expect([designation(casey.id), roleOf(casey.id)]).toEqual(["owner", "admin"]);
    expect(body<{ id: string; status: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).find((x) => x.id === demote)!.status).toBe("Withdrawn");
    expect(log("approval.team-role.withdrawn").at(-1)!.target).toMatch(/Company Owner/); expect(log("approval.team-role.approved")).toHaveLength(0);
    // no other path takes it either
    expect(await dir.setRole(ACME, riley.id, casey.id, "admin", "employee", clock, { at: clock, actor: "x", action: "member.role.changed", target: "x", cat: "Access", space: "ws", ip: "x", tenantId: ACME })).toBe(false);
  });

  it("platform staff cannot take admin from the current Company Owner either: refused and closed", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery"); const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); await dana.elevate();
    const id = await dir.requestApproval(ACME, casey.id, { kind: "team-role", title: "Change Jordan Avery from admin to employee", subject: jordan.id, payload: { userId: jordan.id, name: "Jordan Avery", from: "admin", to: "employee" }, needs: 1, approverRoles: ["platform"], forbid: [jordan.id], ttlMs: 3600_000 },
      clock, { at: clock, actor: "Casey Morgan", action: "approval.team-role.requested", target: "x", cat: "Access", space: "ws", ip: "x", tenantId: ACME });
    const no = await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie);
    expect([no.status, error(no)]).toEqual([409, expect.stringContaining(OWNER_KEEPS_ADMIN)]);
    expect(dir.requests.find((x) => x.id === id)!.status).toBe("Withdrawn"); expect(roleOf(jordan.id)).toBe("admin");
    expect(log("approval.team-role.withdrawn").at(-1)!.tenantId).toBe(ACME);
  });

  it("succession: when the owner leaves, the deputy becomes owner, else the longest-serving admin; audited", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const riley = await member("riley@company.example", "admin", "Riley Quinn");
    await call("POST", "team/deputy", { userId: riley.id }, jordan.cookie);
    const entry = { at: clock, actor: "Casey Morgan", actorId: casey.id, tenantId: ACME, action: "member.removed", target: "Jordan Avery: offboarded", cat: "Access", space: "ws" as const, ip: "198.51.100.7" };
    expect(await dir.removeMember(ACME, casey.id, jordan.id, "Offboarded by Casey Morgan", clock, entry)).toBe("ok");
    expect([designation(riley.id), designation(casey.id)]).toEqual(["owner", null]);
    expect(log("company.owner.succeeded").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actor: "System" }));
    expect(await dir.removeMember(ACME, casey.id, riley.id, "Offboarded by Casey Morgan", clock, { ...entry, target: "Riley Quinn: offboarded" })).toBe("ok");
    expect(designation(casey.id)).toBe("owner"); // no deputy: the longest-serving admin left
  });
});

describe("platform-assisted approval: people decisions of a company with one admin", () => {
  it("one admin's invitation of an admin goes to platform staff; no company member can decide it; an elevated super admin does", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const olive = await member("olive@company.example", "owner", "Olive Grant");
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    const support = await member("sam@platform.example", "support", "Sam Lee");
    const req = await call("POST", "team/invitations", { email: "casey@company.example", role: "admin" }, jordan.cookie);
    expect([req.status, body<{ assisted: boolean }>(req).assisted]).toEqual([202, true]);
    const id = body<{ id: string }>(req).id;
    const mine = body<{ id: string; assisted: boolean; block: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).find((x) => x.id === id)!;
    expect([mine.assisted, mine.block]).toEqual([true, "Selvara platform staff decide this request: your company has no second admin who could."]);
    expect((await call("POST", `team/approvals/${id}/approve`, REASON, olive.cookie)).status).toBe(403); // not an admin
    // platform staff: super admins see it (the request only); support does not; deciding needs an elevation
    expect((await call("GET", "admin/assisted-requests", {}, support.cookie)).status).toBe(403);
    const list = body<{ id: string; ref: string; company: string; kind: string; requester: string; detail: Record<string, string>; block: string | null }[]>(await call("GET", "admin/assisted-requests", {}, dana.cookie));
    expect(list).toEqual([expect.objectContaining({ id, ref: "acme-eu", company: "Acme Test Co", kind: "team-invite", requester: "Jordan Avery", detail: { email: "casey@company.example", role: "admin" }, block: "Elevate to make changes." })]);
    expect(Object.keys(list[0])).not.toContain("requestedBy");
    expect((await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie)).status).toBe(403);
    await dana.elevate();
    expect((await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "short" }, dana.cookie)).status).toBe(400);
    expect(body(await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie))).toEqual({ status: "Approved" });
    expect(dir.invites.filter((i) => i.tenantId === ACME && i.email === "casey@company.example" && i.status === "Pending")).toHaveLength(1);
    expect(log("member.invited").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actor: "Platform", target: "casey@company.example (admin); requested by the company, approved by Selvara platform staff (platform-assisted)" }));
    expect(log("platform.assist.approved").at(-1)).toEqual(expect.objectContaining({ tenantId: null, actorId: dana.id }));
    expect(noticesOf(jordan.id).at(-1)).toMatch(/^Selvara platform staff approved your request: Invite casey@company\.example as Company Admin\. /);
    expect((await call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie)).status).toBe(404); // decided
  });

  it("refused once the company has an admin of its own who could decide; a rejection changes nothing", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const alex = await member("alex@company.example", "employee", "Alex Kim");
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); await dana.elevate();
    const grant = body<{ id: string; assisted: boolean }>(await call("POST", `team/members/${alex.id}/role`, { role: "admin" }, jordan.cookie));
    expect(grant.assisted).toBe(true);
    const reject = await call("POST", `admin/assisted-requests/${grant.id}/reject`, { reason: "Could not verify with the customer" }, dana.cookie);
    expect(body(reject)).toEqual({ status: "Rejected" });
    expect(roleOf(alex.id)).toBe("employee");
    expect(log("approval.team-role.rejected").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actor: "Platform" }));
    const again = body<{ id: string }>(await call("POST", `team/members/${alex.id}/role`, { role: "admin" }, jordan.cookie));
    await member("casey@company.example", "admin", "Casey Morgan"); // a second admin joined meanwhile
    const late = await call("POST", `admin/assisted-requests/${again.id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie);
    expect([late.status, error(late)]).toEqual([409, expect.stringMatching(/second admin who can decide this/)]);
    expect(roleOf(alex.id)).toBe("employee");
  });

  it("taking admin away is never platform-assisted: one admin cannot push out the only other through the platform", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    expect(error(await call("POST", `team/members/${casey.id}/role`, { role: "employee" }, jordan.cookie))).toBe(secondAdminBlock(0, true));
  });

  it("a transfer with no third admin goes to platform staff, who move the role", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); await dana.elevate();
    const req = body<{ id: string; assisted: boolean }>(await call("POST", "team/owner-transfer", { userId: casey.id, ...REASON }, jordan.cookie));
    expect(req.assisted).toBe(true);
    expect((await call("POST", `team/approvals/${req.id}/approve`, REASON, casey.cookie)).status).toBe(403);
    expect(body(await call("POST", `admin/assisted-requests/${req.id}/approve`, { reason: "Confirmed with both admins by phone" }, dana.cookie))).toEqual({ status: "Approved" });
    expect([designation(jordan.id), designation(casey.id)]).toEqual([null, "owner"]);
    expect(log("company.owner.transferred").at(-1)!.target).toBe("Jordan Avery → Casey Morgan; requested by the company, approved by Selvara platform staff (platform-assisted)");
  });
});
