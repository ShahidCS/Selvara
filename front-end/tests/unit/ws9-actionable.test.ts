import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { countsOf, sortTasks, workSummary, type Actionable } from "@/lib/actionable";

/* WS9 (owner decision D12): one server query for what is waiting for a person, GET ws/data/actionable. Open tasks = assigned issues, open risk
   treatment actions, reviews and approvals the person can decide (also by delegation), each access request on its own, evidence requests
   assigned to them and evidence reviews assigned to them; policies to acknowledge apart; badge = both. My tasks is sorted by due date with
   the overdue first. The screens (header, summary cards, My tasks, approvals pill, sidebar and tab bar badge) all read this one object, so
   they agree for every person. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); const ws = new MemoryWsStore(store); plat.ws = ws;
  ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, pstore: new MemoryPlatStore(store), mail: null };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function again(u: { email: string }) {
  const st = await call("POST", "auth/sign-in", { email: u.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(u.email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
const body = <T,>(r: Res) => r.body as T;
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
const actionable = async (cookie: string) => body<Actionable>(await call("GET", "ws/data/actionable", {}, cookie));

/** A company with something waiting for everyone: issues, a treatment action, two access requests, an evidence request, an evidence review,
 *  a policy waiting for its named approver (who delegated to a colleague), and a published policy to acknowledge. */
async function company() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  // issues: Priya's is overdue, Ana's due in 10 days
  expect((await call("POST", "ws/issues", { title: "Patch the VPN gateway", sev: "High", ownerId: priya.id, due: day(-2) }, ana.cookie)).status).toBeLessThan(300);
  expect((await call("POST", "ws/issues", { title: "Rotate service keys", sev: "Medium", ownerId: ana.id, due: day(10) }, jordan.cookie)).status).toBeLessThan(300);
  // a risk with a treatment action for Priya, due in 3 days
  await call("POST", "ws/risks", { title: "VPN exposure", ownerId: owen.id }, ana.cookie);
  expect((await call("POST", "ws/risks/RK-01/actions", { text: "Apply the vendor patch", ownerId: priya.id, due: day(3) }, ana.cookie)).status).toBeLessThan(300);
  // two access requests: each is its own task for the admins and owners who may decide it
  for (const system of ["Analytics warehouse", "Payroll export"]) expect((await call("POST", "ws/access/requests", { system, level: "Read", reason: "Quarter-end reporting" }, priya.cookie)).status).toBeLessThan(300);
  // WS4: an evidence request for Priya (due in 5 days), and evidence with Owen as its named reviewer
  const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Quarterly access review", domain: "Access control", ownerId: owen.id }, jordan.cookie)).id;
  expect((await call("POST", "ws/evidence-requests", { controlId: ctl, assigneeId: priya.id, due: day(5), instructions: "Upload the signed Q4 access review record." }, jordan.cookie)).status).toBe(201);
  const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Firewall rules Q4", type: "PDF" }, jordan.cookie)).id;
  expect((await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: owen.id }, jordan.cookie)).status).toBe(200);
  // a policy: Owen submits it to Casey as the named approver; Casey delegates her approvals to Jordan
  const pol = body<{ id: string }>(await call("POST", "ws/policies", { name: "Acceptable use", body: "Use systems for work.", cycle: 12 }, owen.cookie)).id;
  expect((await call("POST", `ws/policies/${pol}/submit`, { approverId: casey.id }, owen.cookie)).status).toBe(200);
  const tok = (await call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await code(casey.email) }, casey.cookie)).body as { token: string }; // WS1
  expect((await call("POST", "ws/delegations", { toId: jordan.id, days: 3, reason: "Annual leave week", stepUp: tok.token }, casey.cookie)).status).toBe(200);
  // a published policy everyone must acknowledge
  const pub = body<{ id: string }>(await call("POST", "ws/policies", { name: "Clean desk", body: "Lock screens.", cycle: 12 }, jordan.cookie)).id;
  await call("POST", `ws/policies/${pub}/submit`, { approverId: owen.id }, jordan.cookie);
  const h = body<{ hash: string }>(await call("POST", `ws/policies/${pub}/review`, {}, owen.cookie)).hash; // WS6: opened before deciding
  await call("POST", `ws/policies/${pub}/approve`, { reason: "Reviewed against ISO A.7.7", hash: h }, owen.cookie);
  expect((await call("POST", `ws/policies/${pub}/publish`, { hash: h }, owen.cookie)).status).toBe(200);
  return { jordan, casey, owen, priya, ana, pol, pub, ev };
}

describe("GET ws/data/actionable (WS9, D12)", () => {
  it("lists every kind of open task for the person, sorts by due date with the overdue first, and counts from the lists", async () => {
    const t = await company();
    const p = await actionable(t.priya.cookie);
    expect(p.tasks.map((x) => x.kind)).toEqual(["issue", "action", "evidence-request"]); // overdue issue, then due in 3 and 5 days
    expect(p.tasks[0]).toMatchObject({ title: expect.stringMatching(/Patch the VPN gateway$/), due: day(-2), decision: false, path: null }); // she cannot open Issues
    expect(p.tasks[2]).toMatchObject({ path: "/ws/work/ER-1", due: day(5) });
    expect(p.acks.map((a) => a.policyId)).toEqual([t.pub]);
    expect(p.counts).toEqual({ open: 3, policies: 1, badge: 4, overdue: 1, dueWeek: 2, decisions: 0 });
    // access requests count one by one, for every admin and owner who may decide them (never the requester)
    for (const who of [t.jordan, t.casey, t.owen]) expect((await actionable(who.cookie)).tasks.filter((x) => x.kind === "access-request")).toHaveLength(2);
    // Owen: the evidence review assigned to him (WS3), the two access requests; not the policy (he submitted it)
    const o = await actionable(t.owen.cookie);
    expect(o.tasks.filter((x) => x.kind === "evidence-review").map((x) => x.path)).toEqual([`/ws/evidence/${t.ev}`]);
    expect(o.tasks.some((x) => x.kind === "policy-approve")).toBe(false);
    expect(o.counts.decisions).toBe(3);
    // the named approver and, by delegation, Jordan; never the owner who submitted it
    const c = await actionable(t.casey.cookie); const j = await actionable(t.jordan.cookie);
    expect(c.tasks.find((x) => x.kind === "policy-approve")).toMatchObject({ path: `/ws/policies/${t.pol}`, decision: true });
    expect(j.tasks.find((x) => x.kind === "policy-approve")!.detail).toMatch(/on behalf of Casey Morgan, by delegation/);
    // the counts are always the lists' own
    for (const who of [t.jordan, t.casey, t.owen, t.priya, t.ana]) {
      const a = await actionable(who.cookie);
      expect(a.counts).toEqual(countsOf(a.tasks, a.acks, a.today));
      expect(a.tasks).toEqual(sortTasks(a.tasks, a.today));
      expect(a.counts.badge).toBe(a.counts.open + a.counts.policies);
    }
  });

  it("follows the work: a decision taken, a request submitted or a policy acknowledged leaves the list and the counts together", async () => {
    const t = await company();
    const before = await actionable(t.priya.cookie);
    const read = body<{ hash: string }>(await call("POST", `ws/me/policies/${t.pub}/view`, {}, t.priya.cookie)).hash; // WS6: read first
    expect((await actionable(t.priya.cookie)).counts.badge).toBe(before.counts.badge); // opening it is not acknowledging it
    expect((await call("POST", "ws/me/acknowledgements", { policyId: t.pub, hash: read }, t.priya.cookie)).status).toBe(200);
    const after = await actionable(t.priya.cookie);
    expect(after.acks).toEqual([]); expect(after.counts.badge).toBe(before.counts.badge - 1);
    // Jordan decides one access request: it leaves every decider's list
    const j0 = await actionable(t.jordan.cookie); const o0 = await actionable(t.owen.cookie);
    expect((await call("POST", "ws/access/requests/AR-01/decision", { decision: "Denied", reason: "Not needed for this quarter" }, t.jordan.cookie)).status).toBeLessThan(300);
    expect((await actionable(t.jordan.cookie)).counts.open).toBe(j0.counts.open - 1);
    expect((await actionable(t.owen.cookie)).counts.decisions).toBe(o0.counts.decisions - 1);
    // past its due date an evidence request is overdue: counted as overdue, listed first
    clock += 8 * DAY; t.priya.cookie = await again(t.priya); // days later: a new session
    const late = await actionable(t.priya.cookie);
    expect(late.tasks.find((x) => x.kind === "evidence-request")!.due! < late.today).toBe(true);
    expect(late.tasks.slice(0, 3).map((x) => x.kind).sort()).toEqual(["action", "evidence-request", "issue"]); // all overdue now, listed first
    expect(late.counts.overdue).toBe(3);
  });

  it("only roles with My Work; another company sees nothing of this one", async () => {
    await company();
    const aud = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
    expect((await call("GET", "ws/data/actionable", {}, aud.cookie)).status).toBe(403);
    const OTHER = dir.addCompany("globex", "Globex Test Co");
    const id = await auth.createUser("cam@globex.example", PW, "Cam Ortiz"); await auth.confirmUser(id);
    await store.insertProfile({ id, email: "cam@globex.example", person: "Cam Ortiz", status: "Active", requestedAt: clock }); dir.addMember(OTHER, id, "admin");
    const st = await call("POST", "auth/sign-in", { email: "cam@globex.example", password: PW });
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code("cam@globex.example") });
    const cam = v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
    expect((await actionable(cam)).counts).toEqual({ open: 0, policies: 0, badge: 0, overdue: 0, dueWeek: 0, decisions: 0 });
  });

  it("says it plainly", () => {
    expect(workSummary({ open: 0, policies: 0 })).toBe("You have no open tasks");
    expect(workSummary({ open: 1, policies: 0 })).toBe("You have 1 open task");
    expect(workSummary({ open: 0, policies: 2 })).toBe("You have 2 policies to acknowledge");
    expect(workSummary({ open: 3, policies: 1 })).toBe("You have 3 open tasks and 1 policy to acknowledge");
  });
});

/* Production mode: the screens read the server's object (services/ws.ts loads GET ws/data/actionable into wsMeta). The header pill, the
   sidebar and tab bar badge (lib/counts.ts) and My Work's greeting give the same figures for several people, delegated approvals included. */
describe("every display agrees for the same person (production mode)", () => {
  let payloads: Record<string, Actionable> = {};
  afterAll(() => { vi.unstubAllEnvs(); vi.resetModules(); });
  it("pill, badge, cards and greeting from one object, for each persona", async () => {
    const t = await company();
    payloads = { admin: await actionable(t.jordan.cookie), admin2: await actionable(t.casey.cookie), owner: await actionable(t.owen.cookie), employee: await actionable(t.priya.cookie), analyst: await actionable(t.ana.cookie) };
    expect(payloads.admin.tasks.some((x) => /delegation/.test(x.detail))).toBe(true); // a delegated approval is among them
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/api"); vi.resetModules();
    const { wsMeta } = await import("@/services/ws"); const { appStore } = await import("@/lib/store");
    const aw = await import("@/lib/approvalsWaiting"); const { countFor } = await import("@/lib/counts");
    for (const [role, a] of Object.entries(payloads)) {
      appStore.set({ role }); wsMeta.set({ actionable: a });
      expect(aw.actionableFor(role), role).toBe(a);
      expect(aw.approvalsWaiting(role), role).toBe(a.counts.decisions);             // the header pill and "Decisions waiting"
      expect(aw.myWorkCount(role), role).toBe(a.counts.badge);                     // the phone tab bar
      expect(countFor("work", role), role).toBe(a.counts.badge);                   // the sidebar badge
      expect(a.counts.open + a.counts.policies, role).toBe(a.counts.badge);        // the greeting's two figures add up to the badge
      expect(a.tasks.length, role).toBe(a.counts.open); expect(a.acks.length, role).toBe(a.counts.policies); // My tasks lists exactly them
    }
    // a role without My Work has nothing, whatever the store holds
    appStore.set({ role: "auditor" }); wsMeta.set({ actionable: payloads.admin });
    expect(countFor("work", "auditor")).toBe(0); expect(aw.approvalsWaiting("auditor")).toBe(0);
  });
});
