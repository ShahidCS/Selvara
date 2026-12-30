import { BY_CONTACT } from "./contactOnRecord";
import { riskRulesBefore4d } from "./riskRulesBefore4d";
import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryPlatStore } from "@/server/platstore";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { SWEEP_BUDGET_MS, SWEEP_MAX, sweepApprovals } from "@/server/ws/common";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { ACCESS_SECOND_TTL_H } from "@/lib/rulesWs";
import { totpAt } from "@/lib/totp";
import { testAuthenticator, type TestKey } from "./passkeyHelper";

/* Paging phase 1c: a four-eyes request is looked up by the id its record names, never searched for among the newest 200 requests (the
   window `approvals` returns, in the database and, since this phase, in the stand-in too); every expired request is marked Expired, not only
   those among the newest 200. Through `handle`, as /api runs it, against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(async () => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, pstore: new MemoryPlatStore(store) };
  await riskRulesBefore4d(dir, ACME, clock); // phase 4d defaults set back for these older tests
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
interface Who { id: string; name: string; email: string; role: string; cookie: string }
async function signIn(w: Omit<Who, "cookie">): Promise<Who> {
  const st = await call("POST", "auth/sign-in", { email: w.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(w.email) });
  return { ...w, cookie: cookieOf(v) };
}
async function member(email: string, role: string, name: string): Promise<Who> {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return signIn({ id, name, email, role });
}
async function team() {
  return { jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"),
    owen: await member("owen@acme.example", "owner", "Owen Hart"), ana: await member("ana@acme.example", "analyst", "Ana Silva") };
}
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const actorOf = (w: Who): Actor => ({ id: w.id, name: w.name, role: w.role, tenantId: ACME, ip: "198.51.100.7" });
/** `n` newer pending requests of `kind`, each a millisecond apart, so the one under test falls out of the newest 200. */
async function newerRequests(by: Who, kind: string, n = 200, ttlMs = 30 * 86400_000) {
  for (let i = 0; i < n; i++) { clock += 1; await ws.tx(actorOf(by), clock, (t) => t.request({ kind, title: `Filler ${kind} ${i}`, subject: `filler-${i}`, payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs })); }
}
const approvalOf = (by: Who, id: string, kinds: string[]) => ws.tx(actorOf(by), clock, (t) => t.approvalsById([id], kinds)).then((x) => x[0]);
type Risk = { id: string; status: string; pendingAcceptance?: { approvalId: string } };
const riskData = async (w: Who) => body<{ risks: Risk[] }>(await call("GET", "ws/data/risk", {}, w.cookie));
const board = () => ({ ref: "brd-2026-04", date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" });

describe("paging phase 1c: four-eyes requests by their id", () => {
  it("the stand-in's `approvals` keeps the database's newest-200 window, and `approvalsById` finds a request outside it", async () => {
    const { jordan } = await team();
    const first = await ws.tx(actorOf(jordan), clock, (t) => t.request({ kind: "risk.import", title: "Oldest", subject: "x", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 86400_000 }));
    await newerRequests(jordan, "risk.import");
    const list = await ws.tx(actorOf(jordan), clock, (t) => t.approvals(["risk.import"]));
    expect(list).toHaveLength(200); expect(list.some((a) => a.id === first.id)).toBe(false);
    expect((await approvalOf(jordan, first.id, ["risk.import"])).title).toBe("Oldest");
    expect(await approvalOf(jordan, first.id, ["control.exception"])).toBeUndefined(); // another kind: not found
    expect(await ws.tx(actorOf(jordan), clock, (t) => t.approvalsById(["not-a-uuid", "00000000-0000-4000-8000-000000000999"], ["risk.import"]))).toEqual([]);
  });

  it("a pending Board acceptance whose request is older than the newest 200 stays pending and can be verified", async () => {
    const { jordan, casey, owen, ana } = await team();
    await call("POST", "ws/risks", { title: "Core banking outage", ownerId: owen.id, l: 5, i: 5, rl: 4, ri: 4 }, ana.cookie); // residual 16
    const r = body<{ pending: boolean; approvalId: string }>(await call("POST", "ws/risks/RK-01/accept", { why: "Board accepted the exposure for this year", until: day(90), board: board() }, jordan.cookie));
    expect(r.pending).toBe(true);
    await newerRequests(casey, "risk.import");
    const x = (await riskData(ana)).risks.find((y) => y.id === "RK-01")!; // the sweep runs on every read of the register
    expect(x.pendingAcceptance?.approvalId).toBe(r.approvalId);
    expect(log("risk.board-evidence.withdrawn")).toEqual([]);
    expect((await approvalOf(jordan, r.approvalId, ["risk.board-evidence"])).status).toBe("Pending");
    expect((await call("POST", "ws/risks/RK-01/board-evidence/decision", { decision: "approve", reason: "Minutes and register checked" }, casey.cookie)).status).toBe(200);
    expect((await riskData(ana)).risks.find((y) => y.id === "RK-01")!.status).toBe("Accepted");
  });

  it("a pending Board acceptance is cancelled when its request truly ended elsewhere, or names no request of the company", async () => {
    const { jordan, casey, owen, ana } = await team();
    await call("POST", "ws/risks", { title: "Core banking outage", ownerId: owen.id, l: 5, i: 5, rl: 4, ri: 4 }, ana.cookie);
    await call("POST", "ws/risks", { title: "Data centre flood", ownerId: owen.id, l: 5, i: 5, rl: 4, ri: 5 }, ana.cookie);
    const a1 = body<{ approvalId: string }>(await call("POST", "ws/risks/RK-01/accept", { why: "Board accepted the exposure for this year", until: day(90), board: board() }, jordan.cookie)).approvalId;
    await call("POST", "ws/risks/RK-02/accept", { why: "Board accepted the exposure for this year", until: day(90), board: board() }, jordan.cookie);
    await newerRequests(casey, "risk.import");
    await ws.tx(actorOf(jordan), clock, (t) => t.setApproval(a1, "Withdrawn")); // ended elsewhere
    const key = `${ACME}\u0000risk\u0000RK-02`; const row = ws.rows.get(key)!; // RK-02 names a request this company does not have
    (row.data as Risk).pendingAcceptance!.approvalId = "00000000-0000-4000-8000-00000000abcd";
    const xs = (await riskData(ana)).risks;
    expect(xs.find((y) => y.id === "RK-01")!.pendingAcceptance).toBeUndefined();
    expect(xs.find((y) => y.id === "RK-02")!.pendingAcceptance).toBeUndefined();
    expect(log("risk.board-evidence.withdrawn").map((e) => e.target)).toEqual([expect.stringMatching(/^RK-01 /), expect.stringMatching(/^RK-02 /)]);
  });

  it("a staged risk import whose request is older than the newest 200 is kept and can still be approved", async () => {
    const { jordan, casey, ana } = await team();
    await call("POST", "ws/risks/import", { fileName: "reg.csv", scale: "1-5", rows: [{ id: "RK-07", title: "Phishing" }] }, ana.cookie);
    const s = body<{ staged: boolean; approvalId: string }>(await call("POST", "ws/risks/import", { fileName: "reg2.csv", scale: "1-5", rows: [{ id: "RK-07", title: "Phishing of staff" }] }, ana.cookie));
    expect(s.staged).toBe(true);
    await newerRequests(casey, "risk.board-evidence");
    await riskData(ana);
    expect([...ws.rows.values()].filter((x) => x.kind === "risk-import" && !x.deleted)).toHaveLength(1);
    expect(body<{ nUpd: number }>(await call("POST", `ws/risk-imports/${s.approvalId}/approve`, { reason: "Checked the file" }, jordan.cookie)).nUpd).toBe(1);
  });

  it("the sweep marks a pending request older than the newest 200 as Expired, and its access request too", async () => {
    const t = await team(); const { owen } = t; let { jordan, casey } = t;
    const rec = body<{ id: string; approvalId: string }>(await call("POST", "ws/access/grants", { userId: owen.id, system: "Identity admin console", level: "Admin", reason: "Found in the IdP admin list" }, jordan.cookie));
    await newerRequests(casey, "access-request", 200, 30 * 86400_000);
    clock += ACCESS_SECOND_TTL_H * 3600_000 + 60_000; jordan = await signIn(jordan); casey = await signIn(casey);
    const data = body<{ requests: { id: string; status: string }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie));
    expect(data.requests.find((q) => q.id === rec.id)!.status).toBe("Expired");
    expect((await approvalOf(jordan, rec.approvalId, ["access-request"])).status).toBe("Expired");
    expect(log("approval.access-request.expired").map((e) => e.target)).toEqual([expect.stringContaining(rec.approvalId)]);
    expect(log("access.request.expired")).toHaveLength(1);
    expect((await call("POST", `ws/approvals/${rec.approvalId}/approve`, { reason: "Checked the IdP admin list" }, casey.cookie)).status).toBe(403); // expired
  });

  it("one sweep marks at most SWEEP_MAX requests; the next one marks the rest", async () => {
    const { jordan, casey } = await team();
    await ws.tx(actorOf(jordan), clock, async (t) => { for (let i = 0; i < SWEEP_MAX + 20; i++) await t.request({ kind: "risk.import", title: `Old ${i}`, subject: "x", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 60_000 }); });
    clock += 120_000; const ana = await signIn({ ...casey, id: casey.id });
    await riskData(ana); expect(log("approval.risk.import.expired")).toHaveLength(SWEEP_MAX);
    await riskData(ana); expect(log("approval.risk.import.expired")).toHaveLength(SWEEP_MAX + 20);
    await riskData(ana); expect(log("approval.risk.import.expired")).toHaveLength(SWEEP_MAX + 20); // once each
  });

  it("hotfix: a module's data read sweeps a backlog a little at a time (count and time bounded), and always returns its data", async () => {
    expect(SWEEP_MAX).toBeLessThanOrEqual(50); expect(SWEEP_BUDGET_MS).toBeLessThanOrEqual(1_000); // about 100 statements and a second a request, at most
    const { jordan, casey } = await team();
    await ws.tx(actorOf(jordan), clock, async (t) => { for (let i = 0; i < 230; i++) await t.request({ kind: "risk.import", title: `Old ${i}`, subject: "x", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 60_000 }); });
    clock += 120_000; const ana = await signIn({ ...casey, id: casey.id });
    for (let n = 1; n <= 4; n++) { expect((await call("GET", "ws/data/risk", {}, ana.cookie)).status).toBe(200); expect(log("approval.risk.import.expired")).toHaveLength(n * SWEEP_MAX); }
    // the time budget: with a slow store the sweep stops starting new ones once the budget is spent; the next request carries on
    let now = 0; const tick = () => (now += 300); // each look at the clock: 300 ms later
    const marked = await ws.tx(actorOf(jordan), clock, (t) => sweepApprovals(t, ["risk.import"], tick));
    expect(marked.length).toBeGreaterThan(0); expect(marked.length).toBeLessThan(SWEEP_MAX);
    expect(log("approval.risk.import.expired")).toHaveLength(4 * SWEEP_MAX + marked.length);
    while ((await ws.tx(actorOf(jordan), clock, (t) => sweepApprovals(t, ["risk.import"]))).length) { /* the rest, a sweep at a time */ }
    expect(new Set(log("approval.risk.import.expired").map((e) => e.target)).size).toBe(230); // each once
  });

  it("a control exception's request is found by its id: one pending at a time, and its expiry is recorded", async () => {
    const t = await team(); const { casey, owen } = t; let { jordan } = t;
    await call("POST", "ws/controls/adopt", { ids: ["VUL-1"], ownerId: owen.id }, jordan.cookie);
    const ask = () => call("POST", "ws/controls/VUL-1/exceptions", { reason: "Vendor patch not yet released", compensating: "WAF rule blocks the exploit path for now", expires: day(30) }, jordan.cookie);
    expect((await ask()).status).toBe(200);
    await newerRequests(casey, "control.exception");
    expect((await ask()).body).toEqual({ error: "An exception request for this control is already pending." });
    expect((await call("POST", "ws/controls/VUL-1/exceptions/EX-1", { decision: "approve", reason: "Risk accepted until the patch" }, casey.cookie)).status).toBe(200);
    await newerRequests(casey, "control.exception");
    clock += 31 * 86400_000; jordan = await signIn(jordan);
    await call("GET", "ws/data/controls", {}, jordan.cookie); await call("GET", "ws/data/controls", {}, jordan.cookie);
    expect(log("control.exception.expired").map((e) => e.target)).toEqual([expect.stringMatching(/^VUL-1 EX-1 expired/)]);
  });

  it("an open request older than the newest 200 still refuses a second one and shows in My Work", async () => {
    const t = await team(); const { owen } = t; let { jordan, casey } = t;
    const first = await call("POST", `ws/people/${owen.id}/offboard`, { transferToId: jordan.id }, casey.cookie); // an owner: privileged, a request
    expect(first.status).toBe(202);
    await newerRequests(owen, "offboard", 200, 60 * 60_000); casey = await signIn(casey); jordan = await signIn(jordan);
    expect((await call("POST", `ws/people/${owen.id}/offboard`, { transferToId: jordan.id }, casey.cookie)).body).toEqual({ error: "An offboarding request is already pending for this person." });
    const tasks = body<{ tasks: { id: string }[] }>(await call("GET", "ws/data/actionable", {}, jordan.cookie)).tasks;
    expect(tasks.some((x) => x.id === `approval:${body<{ id: string }>(first).id}`)).toBe(true);
  });
});

/* The platform's own requests: the named approver of a request older than the newest 200 is still the only one who may decide it. */
const KEYS = new Map<string, TestKey>();
async function superAdmin(email: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.staff.set(id, "super");
  const key = await testAuthenticator("app.example.test", ORIGIN);
  const st = (await call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  expect(res.status).toBe(200); KEYS.set(cookieOf(res), key); return { id, cookie: cookieOf(res) };
}
async function elevate(cookie: string) {
  const ch = await call("POST", "admin/elevation/challenge", {}, cookie);
  return call("POST", "admin/elevation", { reason: "Monthly support rota for customers", ticket: "OPS-101", minutes: 60, assertion: await KEYS.get(cookie)!.assert((ch.body as { challenge: string }).challenge) }, cookie);
}
describe("paging phase 1c: platform requests by their id", () => {
  it("only the named super admin decides an admin MFA reset, even when 200 newer platform requests exist", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const casey = await superAdmin("casey@platform.example", "Casey Morgan");
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    for (const w of [dana, ravi, casey]) expect((await elevate(w.cookie)).body).toEqual(expect.objectContaining({ elevation: expect.anything() }));
    expect((await call("POST", "admin/mfa/requests", { userId: jordan.id, tenantId: ACME, ...BY_CONTACT, reason: "Lost or replaced phone", details: "Called back on the number on file", ticket: "SEC-77", named: ravi.id }, dana.cookie)).status).toBe(202);
    const id = plat.requests.find((a) => a.kind === "mfa-reset-admin")!.id;
    for (let i = 0; i < 200; i++) { clock += 1; await plat.requestApproval(casey.id, { kind: "platform-company-suspend", title: `Filler ${i}`, subject: `filler-${i}`, payload: {}, ttlMs: 86400_000 }, clock, { at: clock, actor: "Casey Morgan", actorId: casey.id, tenantId: null, action: "approval.platform-company-suspend.requested", target: `Filler ${i}`, cat: "Approval", space: "admin", ip: "198.51.100.7" }); }
    expect((await plat.approvals()).some((a) => a.id === id)).toBe(false); // outside the newest 200
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the ticket and the call-back" }, casey.cookie)).body).toEqual({ error: "Only the named approver (Ravi Shah) can decide this request." });
    expect(await auth.mfaEnrolled(jordan.id)).toBe(true);
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the ticket and the call-back" }, ravi.cookie)).status).toBe(200);
    expect(await auth.mfaEnrolled(jordan.id)).toBe(false);
  });
});
