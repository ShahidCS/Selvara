import { beforeEach, describe, expect, it, vi } from "vitest";
import { latestSession } from "./elevationTestSession";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import type { AuditRow, Deps } from "@/server/types";
import { SWEEP_MAX } from "@/server/expiry";
import { INVITE_TTL_H } from "@/lib/rules";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";
import { expiryReloadIn } from "@/components/kit/admin/ServerElevation";

/* Low findings, batch 3a: what runs out is recorded when it runs out (SOD_MATRIX sections 1, 2 and 4; CONTROLS LOG-12 and AUTH-04), through
   `handle`, as /api runs it, against the in-memory stand-ins (tests/db proves the database half):
   - GAP-086: a platform elevation that ran out is closed and recorded (platform.elevation.expired, by System, with its ticket) on its holder's
     next Admin Console request or when they sign out, once;
   - GAP-081: platform requests past their 24 hours are marked Expired and recorded by staff requests (at most once a minute), always when the
     requests are listed, and by the daily job;
   - GAP-065: a company's Team requests and invitations that ran out are marked Expired and recorded when Team & Rules reads them;
   - GAP-087: lifting a sign-in block records the elevation's ticket;
   - GAP-056 (owner's decision): vendor portal and member draft saves (question ids only) and questionnaire views are recorded.
   Follow-up (owner's answers of 2026-12-05): the daily job records elevations whose holder never came back (migration 0030), and a wrong
   emailed code in the vendor portal is recorded.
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
const actions = () => store.auditLog.map((x) => x.action);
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
const iso = (ms: number) => new Date(ms).toISOString();
/** The fields every "ran out" entry has: no person did it. */
const SYSTEM = { actor: "System", actorId: null, ip: "system" };

describe("GAP-086: an elevation that ran out is recorded when its holder next uses the Admin Console", () => {
  it("their next staff request after the end time closes it and records it once, by System, with the ticket; it is not live", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test");
    const e = await elevate(dana, 30, "OPS-7");
    clock += 10 * MIN; expect(body<{ elevation: unknown }>(await call("GET", "admin/elevation", {}, dana.c)).elevation).not.toBeNull();
    expect(log("platform.elevation.expired")).toHaveLength(0); // still running: nothing recorded

    clock += 10 * MIN; await call("GET", "admin/companies", {}, dana.c); // 20 minutes in: still running, and the session stays live
    clock = e.expiresAt + MIN; // past its end; the session is still live (15 minutes idle)
    const res = await call("GET", "admin/elevation", {}, dana.c);
    expect(res.status).toBe(200); expect(body<{ elevation: unknown }>(res).elevation).toBeNull();
    const out = log("platform.elevation.expired");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ...SYSTEM, tenantId: null, space: "admin", cat: "Access", at: clock,
      target: `Dana Test: elevation ran out at ${iso(e.expiresAt)} (started ${iso(e.startedAt)}; ticket OPS-7)` });
    expect(plat.elevations[0].endedAt).toBe(e.expiresAt); // closed at its end time, not at the request's

    await call("GET", "admin/companies", {}, dana.c); await call("POST", "auth/sign-out", {}, dana.c);
    expect(log("platform.elevation.expired")).toHaveLength(1); // once
    expect(log("platform.elevation.ended")).toHaveLength(0); // it was not ended by hand
  });

  it("signing out after the end time records it as expired, not as ended; an elevation ended by hand is not recorded as expired", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test");
    const e = await elevate(dana, 15, "OPS-8");
    clock += 14 * MIN; await call("GET", "admin/elevation", {}, dana.c); // keeps the session live, before the end
    clock = e.expiresAt + 1 * MIN;
    expect((await call("POST", "auth/sign-out", {}, dana.c)).status).toBe(204);
    expect(log("platform.elevation.expired").map((x) => x.target)).toEqual([`Dana Test: elevation ran out at ${iso(e.expiresAt)} (started ${iso(e.startedAt)}; ticket OPS-8)`]);
    expect(log("platform.elevation.ended")).toHaveLength(0);

    const c2 = await dana.again(); await elevate(dana, 30, "OPS-9");
    clock += 5 * MIN; expect((await call("POST", "admin/elevation/end", {}, c2)).status).toBe(204);
    clock += 60 * MIN; await dana.again().then((c3) => call("GET", "admin/elevation", {}, c3));
    expect(log("platform.elevation.expired")).toHaveLength(1); // only the first
    expect(log("platform.elevation.ended")).toHaveLength(1);
  });

  it("someone else's request never closes it (row level security lets only the holder close their own), and support has none", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const erin = await superAdmin("erin@platform.example", "Erin Test");
    const sam = await member("sam@platform.example", "support", "Sam Reyes");
    const e = await elevate(dana, 15);
    clock = e.expiresAt + MIN; const erinC = await erin.again(); const samC = await sam.again();
    await call("GET", "admin/elevation", {}, erinC); await call("GET", "admin/companies", {}, samC);
    expect(log("platform.elevation.expired")).toHaveLength(0);
    expect(plat.elevations[0].endedAt).toBeUndefined();
    await call("GET", "admin/elevation", {}, await dana.again());
    expect(log("platform.elevation.expired")).toHaveLength(1);
  });
});

describe("GAP-086 follow-up: the daily job records elevations whose holder never came back (0030)", () => {
  const PURGE = { authorization: `Bearer ${CRON}` };
  it("closes a ran-out elevation at its end time and records it once, by System, with the holder's name; a live one is left alone", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const erin = await superAdmin("erin@platform.example", "Erin Test");
    const e = await elevate(dana, 15, "OPS-7"); clock += 10 * MIN;
    const live = await plat.startElevation(erin.id, { reason: "Customer onboarding for a new contract", ticket: "OPS-8", minutes: 30 }, clock, by(erin.id, "Erin Test", "platform.elevation.started", "OPS-8"), await latestSession(store, erin.id));
    clock = e.expiresAt + 5 * MIN; // Dana never came back; Erin's (until 40 minutes in) is still running
    expect((await call("GET", "cron/purge", {})).status).toBe(403); // the job needs its secret
    const res = await call("GET", "cron/purge", {}, {}, PURGE);
    expect(res.status).toBe(200); expect(body<{ elevationsExpired: number }>(res).elevationsExpired).toBe(1);
    expect(log("platform.elevation.expired")).toEqual([expect.objectContaining({ ...SYSTEM, tenantId: null, space: "admin", cat: "Access", at: clock,
      target: `Dana Test: elevation ran out at ${iso(e.expiresAt)} (started ${iso(e.startedAt)}; ticket OPS-7)` })]);
    expect(plat.elevations.find((x) => x.id === e.id)!.endedAt).toBe(e.expiresAt); // closed at its end time, not at the job's
    expect(plat.elevations.find((x) => x.id === live!.id)!.endedAt).toBeUndefined();
    expect(await plat.elevation(erin.id, clock, null)).not.toBeNull();

    expect(body<{ elevationsExpired: number }>(await call("GET", "cron/purge", {}, {}, PURGE)).elevationsExpired).toBe(0); // once
    await call("GET", "admin/elevation", {}, await dana.again()); // Dana comes back later: nothing left to record
    expect(log("platform.elevation.expired")).toHaveLength(1);
  });

  it("works through them all, 50 a round, oldest first; a live elevation is not touched, and a support session is recorded as one", async () => {
    // one open elevation per person, as the database allows (0006 elevations_one_live): 57 holders who never came back, put in place directly
    const holders: string[] = [];
    for (let i = 0; i < SWEEP_MAX + 7; i++) {
      const id = `00000000-0000-4000-8000-${String(900 + i).padStart(12, "0")}`; holders.push(id);
      await store.insertProfile({ id, email: `holder${i}@platform.example`, person: `Holder ${i}`, status: "Active", requestedAt: clock });
      plat.elevations.push({ id: `h${i}`, userId: id, reason: "Customer onboarding for a new contract", ticket: `OPS-${200 + i}`, startedAt: clock - 120 * MIN + i, expiresAt: clock - 90 * MIN + i });
    }
    const erin = await superAdmin("erin@platform.example", "Erin Test"); const live = await elevate(erin, 30, "OPS-LIVE");
    const sam = await member("sam@platform.example", "support", "Sam Reyes");
    plat.elevations.push({ id: "s1", userId: sam.id, reason: "Support for a company question", ticket: "SUP-1", startedAt: clock - 30 * MIN, expiresAt: clock - 10 * MIN, tenantId: ACME, grantId: "g1" });
    const res = await call("GET", "cron/purge", {}, {}, PURGE);
    expect(body<{ elevationsExpired: number }>(res).elevationsExpired).toBe(SWEEP_MAX + 7);
    const out = log("platform.elevation.expired");
    expect(out.map((x) => x.target.slice(0, x.target.indexOf(":")))).toEqual(holders.map((_, i) => `Holder ${i}`)); // oldest first, by name
    expect(out.every((x) => x.actor === "System" && x.actorId === null && x.tenantId === null)).toBe(true);
    expect(plat.elevations.filter((x) => x.id.startsWith("h")).every((x) => x.endedAt === x.expiresAt)).toBe(true);
    expect(plat.elevations.find((x) => x.id === live.id)!.endedAt).toBeUndefined();
    expect(plat.elevations.find((x) => x.id === "s1")!.endedAt).toBe(clock - 10 * MIN); // closed with the support sessions (0051)
    expect(body<{ elevationsExpired: number }>(await call("GET", "cron/purge", {}, {}, PURGE)).elevationsExpired).toBe(0);
  });
});

describe("GAP-086: an open Admin Console asks the server again just after the elevation's end time", () => {
  it("a second after the end; never for one that ended already or beyond what a browser timer holds", () => {
    const now = 1_800_000_000_000;
    expect(expiryReloadIn(now + 30 * MIN, now)).toBe(30 * MIN + 1_000);
    expect(expiryReloadIn(now, now)).toBe(1_000); expect(expiryReloadIn(now - 500, now)).toBe(500);
    expect(expiryReloadIn(now - 2_000, now)).toBeNull();
    expect(expiryReloadIn(now + 30 * 86_400_000, now)).toBeNull();
  });
});

describe("GAP-081: platform requests that ran out are recorded", () => {
  const ask = async (p: { id: string }, n: number) => plat.requestApproval(p.id, { kind: "platform-company-suspend", title: `Suspend company test-${n}`, subject: `test-${n}`, payload: { ref: `test-${n}` }, ttlMs: 24 * HOUR },
    clock, by(p.id, "Dana Test", "approval.platform-company-suspend.requested", `Suspend company test-${n}`));
  const stored = (id: string) => plat.requests.find((x) => x.id === id)!.status;

  it("a staff request after the expiry marks it Expired, by System; signing in does not; support's requests sweep too", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const sam = await member("sam@platform.example", "support", "Sam Reyes");
    const a1 = await ask(dana, 1);
    clock += 25 * HOUR; const samC = await sam.again(); // signing in is not a staff request
    expect(stored(a1)).toBe("Pending");
    expect((await call("GET", "admin/companies", {}, samC)).status).toBe(200);
    expect(stored(a1)).toBe("Expired");
    expect(log("approval.platform-company-suspend.expired")).toMatchObject([{ ...SYSTEM, tenantId: null, space: "admin", cat: "Approval", target: `Suspend company test-1 (${a1})` }]);

    const a2 = await ask(dana, 2); clock += 24 * HOUR + MIN; const c = await sam.again();
    await call("GET", "admin/companies", {}, c); expect(stored(a2)).toBe("Expired"); // more than a minute after the last sweep
    await call("GET", "admin/companies", {}, c);
    expect(log("approval.platform-company-suspend.expired")).toHaveLength(2); // each once
  });

  it("within a minute of a sweep a staff request does not sweep again, but listing the requests does", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); const sam = await member("sam@platform.example", "support", "Sam Reyes");
    const a1 = await ask(dana, 1); clock += 25 * HOUR; const c = await sam.again();
    await call("GET", "admin/companies", {}, c); expect(stored(a1)).toBe("Expired"); // swept now
    const late = await ask(dana, 2); plat.requests.find((x) => x.id === late)!.expiresAt = clock; // runs out now
    clock += 10_000; await call("GET", "admin/companies", {}, c);
    expect(stored(late)).toBe("Pending"); // 10 seconds after the last sweep
    const list = body<{ id: string; status: string }[] | { approvals: { id: string; status: string }[] }>(await call("GET", "admin/approvals", {}, c));
    expect(stored(late)).toBe("Expired");
    const rows = Array.isArray(list) ? list : list.approvals;
    expect(rows.find((x) => x.id === late)?.status).toBe("Expired");
    expect(log("approval.platform-company-suspend.expired").map((x) => x.target)).toEqual([`Suspend company test-1 (${a1})`, `Suspend company test-2 (${late})`]);
  });

  it("the daily job sweeps them all (in batches of 50), with nobody signed in, and says how many", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test");
    const ids: string[] = []; for (let i = 0; i < SWEEP_MAX + 7; i++) { ids.push(await ask(dana, i)); clock += 1; }
    const fresh = await ask(dana, 999);
    clock = plat.requests.find((x) => x.id === fresh)!.createdAt + 24 * HOUR - 1; // every request but the last ran out
    expect((await call("GET", "cron/purge", {})).status).toBe(403); // the job needs its secret
    const res = await call("GET", "cron/purge", {}, {}, { authorization: `Bearer ${CRON}` });
    expect(res.status).toBe(200);
    expect(body<{ requestsExpired: number }>(res).requestsExpired).toBe(SWEEP_MAX + 7);
    expect(ids.every((id) => stored(id) === "Expired")).toBe(true); expect(stored(fresh)).toBe("Pending");
    const out = log("approval.platform-company-suspend.expired");
    expect(out).toHaveLength(SWEEP_MAX + 7); expect(out.every((x) => x.actor === "System" && x.actorId === null && x.tenantId === null)).toBe(true);
    expect(out.map((x) => x.target)).toEqual(ids.map((id, i) => `Suspend company test-${i} (${id})`)); // oldest first
    expect(body<{ requestsExpired: number }>(await call("GET", "cron/purge", {}, {}, { authorization: `Bearer ${CRON}` })).requestsExpired).toBe(0);
  });
});

describe("GAP-065: a company's Team requests and invitations that ran out are recorded when Team & Rules reads them", () => {
  it("both are marked Expired, by System, in that company's log; once; another company's are not touched", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const gus = await member("gus@globex.example", "admin", "Gus Ortega", GLOBEX);
    const inv = body<{ id: string }>(await call("POST", "team/invitations", { email: "pat@acme.example", role: "employee" }, jordan.c));
    const req = await call("POST", "team/invitations", { email: "alex@acme.example", role: "admin" }, jordan.c);
    expect(req.status).toBe(202); const reqId = body<{ id: string }>(req).id;
    const other = body<{ id: string }>(await call("POST", "team/invitations", { email: "lee@globex.example", role: "employee" }, gus.c));

    clock += INVITE_TTL_H * HOUR + MIN; const c = await casey.again();
    const list = body<{ id: string; status: string }[]>(await call("GET", "team/approvals", {}, c));
    expect(list.find((x) => x.id === reqId)?.status).toBe("Expired");
    expect(dir.requests.find((x) => x.id === reqId)?.status).toBe("Expired"); // stored, not only shown
    expect(log("approval.team-invite.expired")).toMatchObject([{ ...SYSTEM, tenantId: ACME, space: "ws", cat: "Access", target: `Invite alex@acme.example as admin (${reqId})` }]);
    expect(dir.invites.find((x) => x.id === inv.id)?.status).toBe("Expired"); // the same sweep: both lists
    expect(log("member.invitation.expired")).toMatchObject([{ ...SYSTEM, tenantId: ACME, target: `pat@acme.example (employee); ${inv.id}` }]);

    const invites = body<{ id: string; status: string }[]>(await call("GET", "team/invitations", {}, c));
    expect(invites.find((x) => x.id === inv.id)?.status).toBe("Expired");
    expect(log("approval.team-invite.expired")).toHaveLength(1); expect(log("member.invitation.expired")).toHaveLength(1); // once
    expect(dir.invites.find((x) => x.id === other.id)?.status).toBe("Pending"); // Globex's waits for Globex's own read
    await call("GET", "team/invitations", {}, await gus.again());
    expect(dir.invites.find((x) => x.id === other.id)?.status).toBe("Expired");
    expect(log("member.invitation.expired").map((x) => x.tenantId)).toEqual([ACME, GLOBEX]);
  });

  it("a request or invitation still running is left alone; one that ran out can no longer be approved or used", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const req = body<{ id: string }>(await call("POST", "team/invitations", { email: "alex@acme.example", role: "admin" }, jordan.c));
    clock += INVITE_TTL_H * HOUR - MIN; await call("GET", "team/approvals", {}, casey.c);
    expect(dir.requests.find((x) => x.id === req.id)?.status).toBe("Pending");
    clock += 2 * MIN; const c = await casey.again();
    const late = await call("POST", `team/approvals/${req.id}/approve`, { reason: "Approving the new admin" }, c);
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect(dir.requests.find((x) => x.id === req.id)?.status).toBe("Expired");
  });
});

describe("GAP-087: lifting a sign-in block records the elevation's ticket", () => {
  it("the unblock entry names the ticket of the elevation it was done under", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); await elevate(dana, 30, "OPS-42");
    const ip = "203.0.113.9";
    await store.kvSet("ip", ip, { fails: [], level: 2, until: clock + 30 * MIN, lastBlockAt: clock, blocks: 2, acts: {} }, 30 * 86_400_000);
    const res = await call("POST", `admin/security/blocks/${ip}/lift`, { reason: "Verified the customer by phone, ticket OPS-42" }, dana.c);
    expect(res.status).toBe(200);
    expect(log("auth.ip.unblocked").map((x) => x.target)).toEqual([`${ip}: level 2 lifted; reason: Verified the customer by phone, ticket OPS-42; ticket OPS-42`]);
  });
});

describe("GAP-056: vendor draft saves and questionnaire views are recorded (question ids only, never the answers)", () => {
  const EMAIL = "contact@vendor.example";
  const tokenOf = (m: MailMessage) => /#t=([A-Za-z0-9_-]+)/.exec(m.text)![1];
  const codeOf = (m: MailMessage) => /code for .* is (\d{6})/.exec(m.text)![1];
  const lastMail = () => sent[sent.length - 1];
  async function portalSession(admin: { c: Jar }) {
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, admin.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, admin.c)).vendors[0].id;
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vendorId}/questionnaire/email`, { email: EMAIL }, admin.c)).id;
    const token = tokenOf(lastMail());
    await call("POST", "vendor-portal/verify-email", { token, email: EMAIL });
    const r = await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: codeOf(lastMail()) }); expect(r.status).toBe(200);
    const p = jar(r, VCOOKIE);
    const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, p));
    const ok = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(en.secret, clock) }, p); expect(ok.status).toBe(200);
    return { qid, c: jar(ok, VCOOKIE) };
  }

  it("the portal: each opening, and each save that changed something, with the question ids and never the answers or comments", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const s = await portalSession(jordan);
    const q = body<{ questions: { id: string }[]; version: number }>(await call("GET", "vendor-portal/questionnaire", {}, s.c));
    const [q1, q2, q3] = q.questions.map((x) => x.id);
    expect(log("vendor.portal.viewed")).toMatchObject([{ tenantId: ACME, actor: expect.stringMatching(/^Vendor contact c\S+@vendor\.example$/), target: `Example Vendor Ltd (${s.qid}) version 0, Sent` }]);

    const SECRET_COMMENT = "Our keys rotate every 90 days in the HSM";
    expect((await call("POST", "vendor-portal/draft", { items: { [q1]: { answer: "Y", comment: SECRET_COMMENT }, [q2]: { answer: "N", comment: "" } } }, s.c)).status).toBe(200);
    expect((await call("POST", "vendor-portal/draft", { items: { [q1]: { answer: "Y", comment: SECRET_COMMENT }, [q2]: { answer: "N", comment: "" } } }, s.c)).status).toBe(200); // nothing changed
    expect((await call("POST", "vendor-portal/draft", { items: { [q1]: { answer: "Y", comment: SECRET_COMMENT }, [q2]: { answer: "N", comment: "" }, [q3]: { answer: "P", comment: "Partly" } } }, s.c)).status).toBe(200);
    const saved = log("vendor.portal.draft_saved");
    expect(saved.map((x) => x.target)).toEqual([`Example Vendor Ltd (${s.qid}) version 0: ${q1}, ${q2}`, `Example Vendor Ltd (${s.qid}) version 0: ${q3}`]);
    expect(saved.every((x) => x.tenantId === ACME && x.actorId === null)).toBe(true);
    const text = JSON.stringify(store.auditLog);
    expect(text).not.toContain(SECRET_COMMENT); expect(text).not.toContain("Partly");

    await call("GET", "vendor-portal/questionnaire", {}, s.c);
    expect(log("vendor.portal.viewed")).toHaveLength(2);
    expect(actions().filter((a) => a.startsWith("vendor.portal."))).toContain("vendor.portal.signed_in");
  });

  it("an unsigned or half signed-in visitor gets nothing and writes no view or draft entry", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    await portalSession(jordan); const before = store.auditLog.length;
    expect((await call("GET", "vendor-portal/questionnaire", {})).status).toBe(401);
    expect((await call("POST", "vendor-portal/draft", { items: {} })).status).toBe(401);
    expect(store.auditLog.length).toBe(before);
  });

  it("follow-up: each wrong emailed code against the live code is recorded (attempt n of 5), never the code typed; the fifth ends the code", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).vendors[0].id;
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vendorId}/questionnaire/email`, { email: EMAIL }, jordan.c)).id;
    const token = tokenOf(lastMail());
    // no code was sent to this address (not the invited one): a try writes nothing
    expect((await call("POST", "vendor-portal/verify-code", { token, email: "someone@vendor.example", code: "123456" })).status).toBe(400);
    expect(log("vendor.portal.code_failed")).toHaveLength(0);

    await call("POST", "vendor-portal/verify-email", { token, email: EMAIL }); const good = codeOf(lastMail());
    const wrong = String((Number(good) + 1) % 1_000_000).padStart(6, "0");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (let i = 1; i <= 4; i++) expect(body<{ error: string }>(await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: wrong })).error).toBe("That code did not work.");
      expect(body<{ error: string }>(await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: wrong })).error).toBe("Too many wrong codes. Ask for a new one.");
      expect(body<{ error: string }>(await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: good })).error).toBe("That code has expired. Ask for a new one."); // the fifth ended it: nothing to try
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((x) => x.includes("vendor-portal.code.failed"));
      expect(lines).toHaveLength(5);
      expect(lines.every((x) => !x.includes(EMAIL) && !x.includes(wrong) && JSON.parse(x).subject.length === 16)).toBe(true); // a keyed hash, never the address
    } finally { warn.mockRestore(); }
    const failed = log("vendor.portal.code_failed");
    expect(failed.map((x) => x.target)).toEqual([1, 2, 3, 4].map((n) => `Example Vendor Ltd (${qid}): emailed code not accepted (attempt ${n} of 5)`)
      .concat(`Example Vendor Ltd (${qid}): emailed code not accepted (attempt 5 of 5); that code no longer works, a new one is needed`));
    expect(failed.every((x) => x.tenantId === ACME && x.actorId === null && /^Vendor contact c\S+@vendor\.example$/.test(x.actor) && x.ip === IP)).toBe(true);
    expect(store.auditLog.some((x) => x.target.includes(wrong) || x.target.includes(good))).toBe(false); // neither code is ever written

    // a new code: one wrong try, then the right one
    clock += MIN; await call("POST", "vendor-portal/verify-email", { token, email: EMAIL }); const next = codeOf(lastMail());
    await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: String((Number(next) + 1) % 1_000_000).padStart(6, "0") });
    expect((await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: next })).status).toBe(200);
    expect(log("vendor.portal.code_failed").map((x) => x.target.slice(-16))).toEqual(["(attempt 1 of 5)", "(attempt 2 of 5)", "(attempt 3 of 5)", "(attempt 4 of 5)", "ew one is needed", "(attempt 1 of 5)"]);
    expect(log("vendor.portal.code_verified")).toHaveLength(1);
  });

  it("a member vendor contact: opening Questionnaires is recorded with the questionnaire, and a draft save with the question numbers only", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const vic = await member("vic@vendor.example", "vendor", "Vic Contact");
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).vendors[0].id;
    const sentQ = await call("POST", `ws/vendors/${vendorId}/questionnaire`, { contactId: vic.id }, jordan.c); expect(sentQ.status).toBe(200);
    expect(log("vendor.questionnaire.viewed")).toHaveLength(0);
    const data = body<{ assigned: { id: string; questions: unknown[] }[] }>(await call("GET", "ws/data/questionnaires", {}, vic.c));
    const vq = data.assigned[0]; expect(vq).toBeTruthy();
    expect(log("vendor.questionnaire.viewed")).toMatchObject([{ tenantId: ACME, actorId: vic.id, target: `Example Vendor Ltd (${vq.id}) by Vic Contact` }]);
    await call("GET", "ws/data/questionnaires", {}, jordan.c); // a company admin with nothing sent to them: no view entry
    expect(log("vendor.questionnaire.viewed")).toHaveLength(1);

    const answers = vq.questions.map(() => ""); answers[0] = "We encrypt at rest with AES-256"; answers[3] = "Annual penetration test";
    expect((await call("POST", `ws/vendor-questionnaires/${vq.id}/answers`, { answers }, vic.c)).status).toBe(200);
    expect((await call("POST", `ws/vendor-questionnaires/${vq.id}/answers`, { answers }, vic.c)).status).toBe(200); // unchanged: no entry
    answers[3] = "Twice a year";
    expect((await call("POST", `ws/vendor-questionnaires/${vq.id}/answers`, { answers }, vic.c)).status).toBe(200);
    expect(log("vendor.questionnaire.draft_saved").map((x) => x.target)).toEqual([`Example Vendor Ltd (${vq.id}) by Vic Contact: Q1, Q4`, `Example Vendor Ltd (${vq.id}) by Vic Contact: Q4`]);
    const text = JSON.stringify(store.auditLog);
    for (const a of ["AES-256", "penetration", "Twice a year"]) expect(text).not.toContain(a);
  });
});
