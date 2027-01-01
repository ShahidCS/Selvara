import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Req } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor, type WsTx } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { DAILY_HOUR_UTC, dueAt, ISSUE_ESCALATE_DAYS, JOBS, jobsView, runTick } from "@/server/scheduler";
import { withSetting } from "@/lib/governance";
import { RUN_MS, sendWithin, Turns } from "@/server/runTime";
import { STAMP, UNIT_MAX } from "@/server/jobStamp";
import { STOPPED_MS } from "@/lib/schedulerRun";
import fs from "node:fs";
import path from "node:path";

/* The scheduler (ROLE_JOURNEYS_REVIEW.md section 13.4; migration 0036): the hourly tick, its secret, which jobs run when, and that each job
   records and tells once. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const CRON = "c".repeat(40); const DAY = 86_400_000;
/** 2027-01-15 04:07 UTC: the daily jobs' tick. */
const T0 = Date.UTC(2027, 0, 15, DAILY_HOUR_UTC, 7);
let clock = T0; let d: Deps; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const ids = { owner: "11111111-1111-4111-8111-111111111111", admin: "22222222-2222-4222-8222-222222222222", admin2: "33333333-3333-4333-8333-333333333333", member: "44444444-4444-4444-8444-444444444444" };

beforeEach(async () => {
  clock = T0;
  store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth: new MemoryAuth(() => clock), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, cronSecret: CRON };
  for (const [id, role, name] of [[ids.owner, "owner", "Rosa Owner"], [ids.admin, "admin", "Ada Admin"], [ids.admin2, "admin", "Ben Admin"], [ids.member, "employee", "Eve Member"]] as const) {
    await store.insertProfile({ id, email: `${name.split(" ")[0].toLowerCase()}@acme.example.test`, person: name, status: "Active", requestedAt: clock });
    dir.addMember(ACME, id, role);
  }
});
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const put = (kind: string, id: string, data: object) => d.ws.tx(sys(), clock, (t) => t.insert(kind, id, data));
const told = (userId: string) => store.notices.filter((n) => n.userId === userId).map((n) => n.text);
const actions = (a: string) => store.auditLog.filter((e) => e.action === a);
const tick = (auth?: string) => { const r: Req = { method: "GET", path: ["cron", "tick"], body: {}, ip: "203.0.113.9", cookies: {}, headers: auth === undefined ? {} : { authorization: auth } }; return handle(d, r); };
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("the tick", () => {
  it("needs the cron secret: 503 without one, 403 with a wrong one", async () => {
    d.cronSecret = null; expect((await tick(`Bearer ${CRON}`)).status).toBe(503);
    d.cronSecret = CRON; expect((await tick("Bearer wrong")).status).toBe(403); expect((await tick()).status).toBe(403);
    expect((await tick(`Bearer ${CRON}`)).status).toBe(200);
  });
  it("lists jobs 1 to 35; the ones without their data run nothing", () => {
    expect(JOBS.map((j) => j.n)).toEqual(Array.from({ length: 35 }, (_, i) => i + 1)); // 22: SSO phase S1; 23: S2 (SAML certificates); 24: BP-028; 25: BP-017; 26 and 27: the audit chains (BP-032); 28: the billing contact; 29: the single sign-on requirement and the plan; 30 to 33: who waits for a decision or a date; 34: AI agent certification; 35: the incidents' deadlines
    for (const j of JOBS.filter((x) => !x.ready)) { expect(j.note).toBeTruthy(); expect(dueAt(j, T0)).toBe(false); }
  });
  it("runs the daily jobs only in the daily hour, the hourly ones every hour", () => {
    const daily = JOBS.find((j) => j.id === "issue-sla")!; const hourly = JOBS.find((j) => j.id === "approval-reminders")!;
    expect(dueAt(daily, T0)).toBe(true); expect(dueAt(daily, T0 + 3600_000)).toBe(false);
    expect(dueAt(hourly, T0 + 3600_000)).toBe(true);
  });
  it("is scheduled in vercel.json so the daily jobs run: every hour, or once a day in the daily hour (EX-11)", () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "../../vercel.json"), "utf8")) as { crons?: { path: string; schedule: string }[] };
    const tick = cfg.crons?.find((c) => c.path === "/api/cron/tick");
    expect(tick, "the tick is scheduled").toBeDefined();
    const [minute, hour, ...rest] = tick!.schedule.split(" ");
    expect(rest, "every day of every month").toEqual(["*", "*", "*"]);
    expect(minute).toMatch(/^\d{1,2}$/);
    // A daily schedule outside DAILY_HOUR_UTC would run the hourly jobs only and silently stop every daily job.
    expect(hour === "*" || Number(hour) === DAILY_HOUR_UTC, `hour "${hour}"`).toBe(true);
  });

  it("records each run in the platform's log", async () => {
    const r = await tick(`Bearer ${CRON}`); expect(r.status).toBe(200);
    const run = actions("system.job.run"); expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ actor: "System", tenantId: null, space: "admin" });
    expect(run[0].target).toContain("issue-sla");
  });
});

describe("the scheduler's health (BP-011)", () => {
  afterEach(() => vi.restoreAllMocks());
  const HOUR = 3600_000; const DANA = "55555555-5555-4555-8555-555555555555"; const ELI = "66666666-6666-4666-8666-666666666666"; const SUE = "77777777-7777-4777-8777-777777777777"; const OLD = "88888888-8888-4888-8888-888888888888";
  const health = async () => { const r = await handle(d, { method: "GET", path: ["system", "jobs"], body: {}, ip: "203.0.113.9", cookies: {}, headers: {} }); return [r.status, r.body]; };
  let sent: { to: string; subject: string; text: string }[] = [];
  beforeEach(async () => {
    sent = []; d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", async send(m) { sent.push(m); } };
    for (const [id, name, role, status] of [[DANA, "Dana", "super", "Active"], [ELI, "Eli", "super", "Active"], [SUE, "Sue", "support", "Active"], [OLD, "Old", "super", "Rejected"]] as const) {
      await store.insertProfile({ id, email: `${name.toLowerCase()}@platform.example.test`, person: name, status, requestedAt: clock }); dir.staff.set(id, role);
    }
  });
  const breakJob = () => { vi.spyOn(console, "error").mockImplementation(() => {}); d.dir.governanceOf = async () => { throw new Error("no settings for Acme Test Co"); }; };

  it("says never run, then ok for 26 hours, then late; one word and nothing else, without a session", async () => {
    expect(await health()).toEqual([503, { status: "never run" }]);
    await tick(`Bearer ${CRON}`); expect(await health()).toEqual([200, { status: "ok" }]);
    clock += 26 * HOUR - 1; expect(await health()).toEqual([200, { status: "ok" }]);
    clock += 1; expect(await health()).toEqual([503, { status: "late" }]);
    expect(sent).toEqual([]); expect(told(DANA)).toEqual([]); // a clean run tells nobody
  });
  it("a failed job: every active super admin gets one email and one notice with job names and counts only, and the check fails until a clean run", async () => {
    const keep = d.dir.governanceOf; breakJob();
    const out = await runTick(d, ["issue-sla", "policy-review"]); expect(out.jobs["issue-sla"].failed).toBe(1);
    expect(sent.map((m) => m.to).sort()).toEqual(["dana@platform.example.test", "eli@platform.example.test"]); // not support, not a closed account
    expect(sent[0].subject).toBe("Selvara: 2 scheduled jobs failed"); expect(sent[0].text).toContain("Issue SLA: 1 failure"); expect(sent[0].text).toContain("Policy review: 1 failure");
    expect(told(DANA)).toEqual(["The scheduled run of 2027-01-15 04:07 UTC had 2 failed jobs: Policy review (1), Issue SLA (1)."]); expect(told(SUE)).toEqual([]); expect(told(OLD)).toEqual([]);
    expect(JSON.stringify([sent, told(DANA)])).not.toMatch(/acme/i);
    expect(await health()).toEqual([503, { status: "failed" }]);
    d.dir.governanceOf = keep; await runTick(d, ["issue-sla"]); expect(await health()).toEqual([200, { status: "ok" }]);
  });
  it("a failure to send, to notify or to record never fails the run", async () => {
    breakJob();
    d.mail = { provider: "resend", from: "x@example.test", async send() { throw new Error("mail is down"); } };
    store.insertNotice = async () => { throw new Error("notices are down"); };
    expect((await tick(`Bearer ${CRON}`)).status).toBe(200);
    expect(actions("email.failed")).toHaveLength(2); // both were tried
    d.plat.superAdmins = async () => { throw new Error("staff are down"); }; d.plat.recordRun = async () => { throw new Error("records are down"); };
    expect((await tick(`Bearer ${CRON}`)).status).toBe(200);
  });
  it("an hourly run after a failed or missed daily run does not hide it", async () => {
    const keep = d.dir.governanceOf; breakJob(); await tick(`Bearer ${CRON}`); d.dir.governanceOf = keep;
    clock += HOUR; await tick(`Bearer ${CRON}`); // 05:07: the hourly jobs only, all fine
    expect(await health()).toEqual([503, { status: "failed" }]);
    const view = await jobsView(d); expect(view).toMatchObject({ status: "failed", finishedAt: T0 + HOUR, dailyAt: T0, ran: 4 });
    expect(view.failed).toContainEqual({ name: "Issue SLA", failed: 1 });
    clock = T0 + DAY; await tick(`Bearer ${CRON}`); expect(await health()).toEqual([200, { status: "ok" }]);
    for (let h = 1; h <= 26; h++) { clock = T0 + DAY + h * HOUR; if (new Date(clock).getUTCHours() !== DAILY_HOUR_UTC) await tick(`Bearer ${CRON}`); }
    expect(await health()).toEqual([503, { status: "late" }]); // the next daily run never came
  });
  it("a failed hourly run after a good daily one is failed; hourly runs alone are not a daily run", async () => {
    clock += HOUR; await tick(`Bearer ${CRON}`); expect(await health()).toEqual([503, { status: "never run" }]);
    clock = T0 + DAY; await tick(`Bearer ${CRON}`); expect(await health()).toEqual([200, { status: "ok" }]);
    breakJob(); clock += HOUR; await tick(`Bearer ${CRON}`); expect(await health()).toEqual([503, { status: "failed" }]);
  });
  it("a list of companies that cannot be read fails every company job, and the run is still recorded and told", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); await tick(`Bearer ${CRON}`); clock += DAY;
    d.plat.schedulerTenants = async () => { throw new Error("the database is down"); };
    const r = await tick(`Bearer ${CRON}`); expect(r.status).toBe(200);
    const jobs = (r.body as { jobs: Record<string, { failed: number }> }).jobs;
    for (const j of JOBS.filter((x) => x.ready && x.company)) expect(jobs[j.id].failed, j.id).toBe(1);
    expect(sent).toHaveLength(2); expect(sent[0].text).toContain("Trust Center grant expiry: 1 failure"); // the email lists them all
    expect(told(DANA)).toHaveLength(1); expect(told(DANA)[0]).toMatch(/ and \d+ more\.$/); // the notice names five
    expect(actions("system.job.run")).toHaveLength(2); expect(actions("system.job.failed").map((x) => x.target)).toContain("2027-01-16T04:00Z: issue-sla: 1 failure");
    expect(await health()).toEqual([503, { status: "failed" }]);
  });
  it.each([["evidence-request-reminders", "Evidence request reminders"], ["domain-recheck", "Verified domain re-check"], ["saml-certificate-expiry", "SAML certificate expiry"]])("%s: an error in one company is a failed job, and the other companies still run", async (id, name) => {
    vi.spyOn(console, "error").mockImplementation(() => {}); const GLOBEX = dir.addCompany("globex-eu", "Globex Test Co"); const seen: string[] = [];
    await tick(`Bearer ${CRON}`); expect(await health()).toEqual([200, { status: "ok" }]);
    d.plat.evidenceRequestTenants = async () => [ACME, GLOBEX];
    const fail = (tenantId: string) => { seen.push(tenantId); if (tenantId === ACME) throw new Error("the sweep failed"); };
    const tx = d.ws.tx.bind(d.ws); d.ws.tx = (async (a: Actor, ...rest: unknown[]) => { fail(a.tenantId); return (tx as (...x: unknown[]) => unknown)(a, ...rest); }) as typeof d.ws.tx;
    const domains = dir.domains.bind(dir); d.dir.domains = async (t, a) => { fail(t); return domains(t, a); };
    expect((await runTick(d, [id])).jobs[id]).toEqual({ done: 0, failed: 1 }); expect(seen).toContain(GLOBEX);
    expect(sent.map((m) => m.to).sort()).toEqual(["dana@platform.example.test", "eli@platform.example.test"]); expect(sent[0].text).toContain(`${name}: 1 failure`);
    expect(told(DANA)).toEqual([`The scheduled run of 2027-01-15 04:07 UTC had 1 failed job: ${name} (1).`]);
    expect(await health()).toEqual([503, { status: "failed" }]);
  });
  it("work after a job's commit that fails (ending an auditor's membership) is a failed job", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    dir.addMember(ACME, OLD, "auditor"); clock += 400 * DAY;
    d.dir.expireMember = async () => { throw new Error("the membership could not be ended"); };
    expect((await runTick(d, ["auditor-access"])).jobs["auditor-access"].failed).toBe(1);
    expect(await health()).toEqual([503, { status: "failed" }]);
  });
  it("a last run that cannot be read is not reported as healthy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    d.plat.lastRuns = async () => { throw new Error("the database is down"); };
    expect(await health()).toEqual([503, { status: "failed" }]);
  });
});

describe("one time limit for the whole run", () => {
  const HOUR = 3600_000; const DANA = "55555555-5555-4555-8555-555555555555"; let ms = 0; let all: string[] = []; let sent: { subject: string; text: string }[] = [];
  const run = () => runTick(d, undefined, () => ms); const texts = () => told(DANA);
  /** Each company's jobs take `cost` ms; returns the companies in the order they were started. */
  const slow = (cost: number) => { const seen: string[] = []; const keep = dir.governanceOf.bind(dir); d.dir.governanceOf = async (t, u) => { seen.push(t); ms += cost; return keep(t, u); }; return { seen, back: () => { d.dir.governanceOf = keep; } }; };
  /** The companies a daily job ran for. */
  const daily = () => { const seen: string[] = []; const job = JOBS.find((j) => j.id === "issue-sla")!; const real = job.company!; vi.spyOn(job, "company").mockImplementation(async (t, c) => { seen.push(c.tenantId); return real(t, c); }); return seen; };
  beforeEach(async () => {
    ms = 0; sent = []; d.mail = { provider: "resend", from: "no-reply@mail.example.test", async send(m) { sent.push(m); } };
    await store.insertProfile({ id: DANA, email: "dana@platform.example.test", person: "Dana", status: "Active", requestedAt: clock }); dir.staff.set(DANA, "super");
    for (const n of ["two", "three", "four"]) dir.addCompany(`${n}-eu`, `Company ${n}`);
    all = await d.plat.schedulerTenants(); vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("starts no company after it, says how many are left, and is recorded and told as not complete", async () => {
    const { seen } = slow(RUN_MS * 0.44); const ran = daily(); const out = await run(); // two finish; the third is cut after its first job
    expect(seen).toEqual(all.slice(0, 3)); expect(ran).toEqual(all.slice(0, 2)); expect(out).toMatchObject({ companies: 4, left: 2 });
    expect((await d.plat.lastRuns()).last).toMatchObject({ left: 2, place: { after: { companies: all[1] }, daily: all.slice(2) } });
    const view = await jobsView(d); expect(view.status).toBe("failed"); expect(view.left).toContainEqual({ name: "Companies", left: 2 });
    expect(actions("system.job.run")[0].target).toContain("4 companies; no time for 2 companies, the next run starts there");
    expect(actions("system.job.failed").map((x) => x.target)).toContain("2027-01-15T04:00Z: ran out of time; no time for 2 companies, the next run starts there");
    expect(texts()).toEqual([expect.stringContaining("ran out of time before 2 companies (the next run starts there)")]);
    expect(sent).toHaveLength(1); expect(sent[0].text).toContain("ran out of time before 2 companies");
    expect(out.jobs["audit-chain-check"].failed).toBe(1); // no time remained for it: it is not silently skipped
    expect((await d.plat.lastRuns()).last!.place!.after["audit-chain-check"]).toBe("");
    for (const id of all) expect(JSON.stringify([out, view, sent, texts(), store.auditLog.filter((e) => e.action.startsWith("system.job"))])).not.toContain(id);
  });
  it("only companies left, no failed job: still told", async () => {
    const { seen } = slow(RUN_MS * 0.45); clock += HOUR; const out = await run(); // the hourly jobs only
    expect(seen).toHaveLength(3); expect(Object.values(out.jobs).every((j) => !j.failed)).toBe(true); // the third company has two hourly jobs: it is cut after the first
    expect(texts()).toEqual(["The scheduled run of 2027-01-15 05:07 UTC ran out of time before 2 companies (the next run starts there)."]); expect(sent[0].subject).toBe("Selvara: the scheduled run did not finish");
  });
  it("the next hourly run starts with the ones left over and runs their daily jobs, and only theirs", async () => {
    const first = slow(RUN_MS * 0.44); await run(); first.back();
    clock += HOUR; ms = 0; const next = slow(0); const ran = daily(); const out = await run();
    expect(next.seen).toEqual([all[2], all[3], all[0], all[1]]); expect(ran).toEqual(all.slice(2)); expect(out.left).toBeUndefined();
    expect((await d.plat.lastRuns()).last).not.toHaveProperty("place"); expect((await jobsView(d)).status).toBe("failed"); // the daily run itself was not complete
    clock += HOUR; ran.length = 0; await run(); expect(ran).toEqual([]); // nothing is owed any more
  });
  it("on a daily schedule the next day starts there too, so every company gets its turn", async () => {
    const ran = daily(); const got: string[][] = []; slow(RUN_MS * 0.44);
    for (let i = 0; i < 2; i++) { ms = 0; ran.length = 0; await run(); got.push([...ran]); clock += DAY; }
    expect(got).toEqual([all.slice(0, 2), all.slice(2)]);
  });
  it("a company that uses up a whole run does not keep the others waiting", async () => {
    slow(RUN_MS * 2); const ran: string[] = []; for (let i = 0; i < 4; i++) { const n = store.auditLog.length; ms = 0; await run(); clock += DAY; ran.push((await d.plat.lastRuns()).last!.place!.after.companies); expect(store.auditLog.length).toBeGreaterThan(n); }
    expect(ran).toEqual(all);
  });
  it("a place that cannot be read: every company's daily jobs run again rather than none", async () => {
    clock += HOUR; const keep = d.plat.lastRuns; d.plat.lastRuns = async () => { throw new Error("the database is down"); }; const ran = daily();
    await run(); d.plat.lastRuns = keep; expect(ran).toEqual(all);
  });
  it("a job with its own list of companies stops after a third of the time, and goes on in the next run", async () => {
    const seen: string[] = []; const domains = dir.domains.bind(dir); d.dir.domains = async (t, a) => { seen.push(t); ms += RUN_MS * 0.4; return domains(t, a); };
    const out = await run(); expect(seen).toEqual([all[0]]); expect(out.jobs["domain-recheck"].left).toBe(3); expect(out.jobs["issue-sla"].failed).toBe(0); expect(out.left).toBe(4); // the certificate job after it had no time at all
    clock += HOUR; ms = 0; d.dir.domains = async (t, a) => { seen.push(t); return domains(t, a); }; seen.length = 0; expect((await run()).left).toBeUndefined(); expect(seen).toEqual([...all.slice(1), all[0]]);
  });
  it("evidence request notices go in small passes, and stop between two when the time is up", async () => {
    for (let i = 0; i < 30; i++) await put("evidence-request", `ER-${i}`, { id: `ER-${i}`, title: `Synthetic request ${i}`, status: "Open", controlId: "", requesterId: ids.admin, assigneeId: ids.member, assignee: "Eve Member", due: "2027-01-14", dueAt: T0 - DAY, notified: {}, events: [], coRequesters: [], submissions: [], drafts: [] });
    d.plat.evidenceRequestTenants = async () => [ACME]; d.mail!.send = async () => { ms += RUN_MS; }; const out = await runTick(d, ["evidence-request-reminders"], () => ms);
    expect(out.jobs["evidence-request-reminders"]).toEqual({ done: 25, failed: 0, left: 1 }); expect(out.left).toBe(1);
    ms = 0; expect((await runTick(d, ["evidence-request-reminders"], () => ms)).jobs["evidence-request-reminders"].done).toBe(5);
  });
  it("the audit chain check runs after the companies", async () => {
    const order: string[] = []; const { seen } = slow(0); const due = d.plat.auditChainDue.bind(d.plat); d.plat.auditChainDue = async () => { order.push(`after ${seen.length}`); return due(); };
    await run(); expect(order[0]).toBe("after 4");
  });
  /** How often a chain check looked at a chain, and after how many companies the check began. */
  const steps = (seen: string[]) => { const s = { n: 0, after: [] as number[] }; const step = d.plat.auditChainStep.bind(d.plat); const due = d.plat.auditChainDue.bind(d.plat);
    d.plat.auditChainStep = async (...a) => { s.n++; return step(...a); }; d.plat.auditChainDue = async () => { s.after.push(seen.length); return due(); }; return s; };
  it("an audit chain check without time is owed: the next hourly run does it first, once", async () => {
    const { seen, back } = slow(RUN_MS * 2); const s = steps(seen);
    await store.audit({ at: clock, actor: "System", actorId: null, tenantId: null, action: "test.entry", target: "synthetic", cat: "System", space: "admin", ip: "system" }); // a chain to check
    expect((await run()).jobs["audit-chain-check"]).toEqual({ done: 0, failed: 1, left: 1 }); expect(s.n).toBe(0); back();
    clock += HOUR; ms = 0; seen.length = 0; const out = await run(); expect(s.n).toBeGreaterThan(0); expect(s.after).toEqual([1, 0]); expect(out.jobs["audit-chain-check"]).toMatchObject({ failed: 0 });
    clock += HOUR; ms = 0; expect((await run()).jobs).not.toHaveProperty("audit-chain-check");
  });
  it("one that did not finish is owed too", async () => {
    const step = d.plat.auditChainStep.bind(d.plat); d.plat.auditChainStep = async (...a) => { const end = Date.now() + 3; while (Date.now() < end); return { ...(await step(...a)), done: false }; };
    slow(RUN_MS * 0.2199); const out = await run(); expect(out.jobs["audit-chain-check"].left).toBeGreaterThan(0); // the time kept for it remains
    clock += HOUR; d.plat.auditChainStep = step; ms = 0; expect((await run()).jobs["audit-chain-check"]).not.toHaveProperty("left");
  }, 20_000);
  it("on a daily schedule whose runs are always full, the chains are checked: in the time kept for them, or first the day after", async () => {
    const { seen } = slow(RUN_MS * 0.1); const s = steps(seen); for (const n of ["five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]) dir.addCompany(`${n}-eu`, `Company ${n}`);
    const got: number[] = []; for (let i = 0; i < 3; i++) { ms = 0; s.n = 0; const out = await run(); expect(out.left).toBeGreaterThan(0); got.push(s.n); clock += DAY; }
    expect(got.every((n) => n > 0)).toBe(true);
    d.dir.governanceOf = async () => { ms += RUN_MS * 2; throw new Error("synthetic"); }; got.length = 0; // each run overruns even that
    for (let i = 0; i < 4; i++) { ms = 0; s.n = 0; await run(); got.push(s.n); clock += DAY; }
    expect(got.map((n) => n > 0)).toEqual([false, true, false, true]);
  });
  it("the jobs with their own list of companies share their third: the first using its share every run never starves the others", async () => {
    const seen: Record<string, Set<string>> = { evidence: new Set(), domains: new Set(), saml: new Set() };
    const job = JOBS.find((j) => j.id === "evidence-request-reminders")!; const saml = JOBS.find((j) => j.id === "saml-certificate-expiry")!;
    const visit = (k: string) => async (_: Deps, turns: Turns) => { for (const id of turns.of(all)) { seen[k].add(id); ms += 4000; } return { done: 0, failed: 0 }; };
    vi.spyOn(job, "all").mockImplementation(visit("evidence")); vi.spyOn(saml, "all").mockImplementation(visit("saml"));
    d.dir.domains = async (t) => { seen.domains.add(t); ms += 4000; return []; };
    for (let i = 0; i < 4; i++) { ms = 0; await run(); clock += DAY; }
    expect(Object.values(seen).map((s) => s.size)).toEqual([4, 4, 4]);
  });
  it("emails sent several at once still count one by one: at most 10 an hour to one address", async () => {
    for (let i = 0; i < 30; i++) await put("evidence-request", `ER-${i}`, { id: `ER-${i}`, title: `Synthetic request ${i}`, status: "Open", controlId: "", requesterId: ids.admin, assigneeId: ids.member, assignee: "Eve Member", due: "2027-01-14", dueAt: T0 - DAY, notified: {}, events: [], coRequesters: [], submissions: [], drafts: [] });
    d.plat.evidenceRequestTenants = async () => [ACME]; const to: string[] = []; d.mail!.send = async (m) => { await new Promise((r) => setTimeout(r, 1)); to.push(m.to); }; for (const k of ["kvGet", "kvSet", "hit"] as const) { const real = (store[k] as (...a: unknown[]) => Promise<unknown>).bind(store); (store as unknown as Record<string, unknown>)[k] = async (...a: unknown[]) => { await new Promise((r) => setTimeout(r, 1)); return real(...a); }; }
    await runTick(d, ["evidence-request-reminders"]); expect(to).toEqual(Array(10).fill("ada@acme.example.test")); expect(actions("email.rate_limited")).toHaveLength(20);
    clock += HOUR; to.length = 0;
    await put("evidence-request", "ER-X", { id: "ER-X", title: "Synthetic request X", status: "Open", controlId: "", requesterId: ids.admin, assigneeId: ids.member, assignee: "Eve Member", due: "2027-01-14", dueAt: T0 - DAY, notified: {}, events: [], coRequesters: [], submissions: [], drafts: [] });
    await runTick(d, ["evidence-request-reminders"]); expect(to).toHaveLength(1);
  });
  it("an email service that does not answer holds up neither the record nor the end of the run", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); d.mail = { provider: "resend", from: "x@example.test", send: () => new Promise(() => {}) }; d.dir.governanceOf = async () => { throw new Error("synthetic"); };
    const done = runTick(d, ["issue-sla"], () => ms); await vi.advanceTimersByTimeAsync(10_000);
    expect((await done).jobs["issue-sla"].failed).toBe(4); expect((await d.plat.lastRuns()).last).not.toBeNull(); expect(texts()).toHaveLength(1);
  });
  it("turns and emails: the parts", async () => {
    const t = new Turns(() => 1, "b"); expect([...t.of(["c", "a", "b"])]).toEqual(["c", "a", "b"]); expect([t.left, t.place]).toEqual([[], "b"]);
    const u = new Turns(() => 1); for (const x of u.of(["a", "b", "c"])) if (x === "b") break; expect([u.left, u.place]).toEqual([["b", "c"], "a"]);
    const z = new Turns(() => 0); expect([...z.of(["a"])]).toEqual([]); expect([z.left, z.place]).toEqual([["a"], ""]);
    const err: unknown[] = []; expect(await sendWithin([async () => 1, async () => { throw new Error("x"); }, () => new Promise(() => {})], 20, (e) => err.push(e))).toBe(2); expect(err).toHaveLength(2);
  });
});

describe("risk review cadence (job 5)", () => {
  const risk = (id: string, l: number, i: number, reviewed: string) => put("risk", id, { id, title: "Synthetic risk " + id, status: "Open", ownerId: ids.member, owner: "Eve Member", l, i, cl: l, ci: i, rl: 1, ri: 1, reviewed, history: [], actions: [], linked: [] });
  it("asks the owner of a High risk past its 3-month cadence, once", async () => {
    await risk("R-1", 4, 4, iso(T0 - 100 * DAY)); // High, reviewed about 3.3 months ago
    await risk("R-2", 1, 2, iso(T0 - 100 * DAY)); // Low: 12 months
    await runTick(d, ["risk-review"]); await runTick(d, ["risk-review"]);
    expect(told(ids.member)).toEqual([expect.stringContaining("Review due: risk R-1 (High)")]);
    expect(actions("risk.review.due")).toHaveLength(1);
  });
  it("follows the company's cadence setting", async () => {
    await d.dir.setGovernance(ACME, ids.owner, withSetting({ values: {}, delegates: [] }, "risk.reviewMonthsLow", 3, { by: "Rosa Owner", byId: ids.owner }, clock), clock,
      { at: clock, actor: "Rosa Owner", actorId: ids.owner, tenantId: ACME, action: "governance.setting.changed", target: "test", cat: "Access", space: "ws", ip: "test" });
    await risk("R-2", 1, 2, iso(T0 - 100 * DAY));
    await runTick(d, ["risk-review"]);
    expect(told(ids.member)).toEqual([expect.stringContaining("Review due: risk R-2 (Low)")]);
  });
});

describe("issue SLA (job 11)", () => {
  it("tells the owner once when overdue, then escalates to the raiser and admins", async () => {
    await put("issue", "ISS-1", { id: "ISS-1", title: "Synthetic issue", sev: "High", status: "Open", owner: "Eve Member", ownerId: ids.member, createdBy: "Ada Admin", createdById: ids.admin, dueDate: iso(T0 - DAY), tasks: [], rootCause: "", corrective: "", linkedControls: [], linkedRisks: [] });
    await runTick(d, ["issue-sla"]); await runTick(d, ["issue-sla"]);
    expect(told(ids.member)).toHaveLength(1); expect(told(ids.admin)).toHaveLength(0);
    clock += ISSUE_ESCALATE_DAYS * DAY;
    await runTick(d, ["issue-sla"]); await runTick(d, ["issue-sla"]);
    expect(told(ids.admin)).toEqual([expect.stringContaining("Escalated: issue ISS-1")]); expect(told(ids.admin2)).toHaveLength(1);
    expect(told(ids.member)).toHaveLength(1); // the owner is not told again
    expect(actions("issue.escalated")).toHaveLength(1);
  });
  it("leaves a closed issue alone", async () => {
    await put("issue", "ISS-2", { id: "ISS-2", title: "Done", sev: "Low", status: "Closed", owner: "Eve Member", ownerId: ids.member, createdById: ids.admin, dueDate: iso(T0 - 30 * DAY) });
    await runTick(d, ["issue-sla"]); expect(told(ids.member)).toHaveLength(0);
  });
});

describe("policy review (job 9)", () => {
  it("reminds the owner within 30 days of the review date, then when it is overdue, once each", async () => {
    const due = T0 + 10 * DAY;
    await put("policy", "POL-1", { id: "POL-1", name: "Synthetic access policy", ownerId: ids.admin, owner: "Ada Admin", review: iso(due), versions: [{ ver: "1.0", status: "Published", publishedAt: iso(T0 - 300 * DAY) }] });
    await runTick(d, ["policy-review"]); await runTick(d, ["policy-review"]);
    expect(told(ids.admin)).toEqual([expect.stringContaining("Review due: policy POL-1")]);
    clock = due + 2 * DAY; await runTick(d, ["policy-review"]); await runTick(d, ["policy-review"]);
    expect(told(ids.admin)).toHaveLength(2); expect(told(ids.admin)[1]).toContain("Overdue");
  });
});

describe("approval reminders (job 21)", () => {
  it("reminds who may still decide at half and nine tenths of the window, never the requester, once a stage", async () => {
    await d.ws.tx({ id: ids.admin, name: "Ada Admin", role: "admin", tenantId: ACME, ip: "test" }, clock, (t) =>
      t.request({ kind: "issue.close", title: "Close ISS-9", subject: "ISS-9", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 10 * 3600_000 }));
    await runTick(d, ["approval-reminders"]); expect(told(ids.admin2)).toHaveLength(0); // too early
    clock += 5 * 3600_000; await runTick(d, ["approval-reminders"]); await runTick(d, ["approval-reminders"]);
    expect(told(ids.admin2)).toEqual([expect.stringContaining("Close ISS-9")]); expect(told(ids.admin)).toHaveLength(0);
    clock += 4 * 3600_000; await runTick(d, ["approval-reminders"]);
    expect(told(ids.admin2)).toHaveLength(2); expect(actions("approval.reminder.sent")).toHaveLength(2);
    clock += 2 * 3600_000; await runTick(d, ["approval-reminders"]); // expired: closed by the module's sweep, no more reminders
    expect(told(ids.admin2)).toHaveLength(2); expect(actions("approval.issue.close.expired")).toHaveLength(1);
  });
  it("on the Regulated plan reminds the Compliance Lead who decides, whatever their role, not an admin who cannot (BP-003)", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
    const lead = "55555555-5555-4555-8555-555555555555";
    await store.insertProfile({ id: lead, email: "lena@acme.example.test", person: "Lena Lead", status: "Active", requestedAt: clock }); dir.addMember(ACME, lead, "employee");
    dir.memberships.find((m) => m.userId === lead)!.duties = ["compliance_lead"];
    await d.ws.tx({ id: ids.admin, name: "Ada Admin", role: "admin", tenantId: ACME, ip: "test" }, clock, (t) =>
      t.request({ kind: "issue.close", title: "Close ISS-9", subject: "ISS-9", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 10 * 3600_000 }));
    clock += 5 * 3600_000; await runTick(d, ["approval-reminders"]);
    expect(told(lead)).toEqual([expect.stringContaining("Close ISS-9")]); expect(told(ids.admin2)).toHaveLength(0); expect(told(ids.member)).toHaveLength(0);
  });
});

describe("a run that was killed", () => {
  const HOUR = 3600_000; const DANA = "55555555-5555-4555-8555-555555555555"; let all: string[] = []; let sent: { subject: string; text: string }[] = [];
  const last = async () => (await d.plat.lastRuns()).last!; const health = async () => (await handle(d, { method: "GET", path: ["system", "jobs"], body: {}, ip: "203.0.113.9", cookies: {}, headers: {} })).body;
  /** Runs until the run hangs (`hung`), as one the function's limit ended: nothing after that happens. */
  const kill = async (hung: () => boolean) => { void runTick(d); await vi.waitFor(() => { if (!hung()) throw new Error("not yet"); }); };
  /** This job hangs for this company; what ran is kept in `ran`. */
  const hang = (id: string, tenant: string) => {
    const x = { on: true, hung: 0, ran: [] as string[] };
    for (const j of JOBS.filter((y) => y.company && y.ready)) { const real = j.company!; vi.spyOn(j, "company").mockImplementation(async (t, c) => { if (x.on && j.id === id && c.tenantId === tenant) { x.hung++; return new Promise(() => {}); } x.ran.push(`${c.tenantId} ${j.id}`); return real(t, c); }); }
    return x;
  };
  beforeEach(async () => {
    sent = []; d.mail = { provider: "resend", from: "no-reply@mail.example.test", async send(m) { sent.push(m); } };
    await store.insertProfile({ id: DANA, email: "dana@platform.example.test", person: "Dana", status: "Active", requestedAt: clock }); dir.staff.set(DANA, "super");
    for (const n of ["two", "three"]) dir.addCompany(`${n}-eu`, `Company ${n}`);
    all = await d.plat.schedulerTenants(); all.sort(); vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("is failed for the monitor, told when the next run starts, and that run does the other companies first and comes back to the one it was at", async () => {
    await tick(`Bearer ${CRON}`); expect(await health()).toEqual({ status: "ok" }); clock += DAY;
    const x = hang("issue-sla", all[0]); await kill(() => x.hung === 1);
    expect(await last()).toMatchObject({ finishedAt: T0, started: { at: T0 + DAY, daily: true, company: all[0], place: { after: { companies: all[0] }, daily: all } } });
    expect(await health()).toEqual({ status: "ok" }); clock += STOPPED_MS; expect(await health()).toEqual({ status: "failed" }); // under way until it cannot be
    expect((await jobsView(d)).failed).toContainEqual({ name: "A run was stopped before it finished", failed: 1 });
    x.on = false; x.ran.length = 0; clock = T0 + DAY + HOUR; await runTick(d); // an hourly run: the daily jobs the killed one left
    const order = x.ran.filter((r) => r.endsWith("issue-sla")).map((r) => r.split(" ")[0]); expect(order).toEqual([all[1], all[2], all[0]]);
    expect(told(DANA)).toEqual(["The scheduled run of 2027-01-16 04:07 UTC was stopped before it finished. The next run goes on with what it left."]); expect(sent.map((m) => m.subject)).toEqual(["Selvara: the scheduled run was stopped"]);
    expect(actions("system.job.failed").at(-1)!.target).toBe("2027-01-16T05:00Z: the run of 2027-01-16 04:07 UTC was stopped before it finished");
    expect(await health()).toEqual({ status: "failed" }); expect(await last()).not.toHaveProperty("place"); expect(await last()).not.toHaveProperty("started");
    clock = T0 + 2 * DAY; await runTick(d); expect(await health()).toEqual({ status: "ok" }); expect(told(DANA)).toHaveLength(1);
    for (const id of all) expect(JSON.stringify([await jobsView(d), sent, told(DANA), actions("system.job.failed")])).not.toContain(id);
  });
  it("a job that stops every run keeps back neither the other companies, nor the audit chain check, nor its company's other jobs", async () => {
    const x = hang("control-test-due", all[0]); let checks = 0; const due = d.plat.auditChainDue.bind(d.plat); d.plat.auditChainDue = async () => { checks++; return due(); };
    for (let i = 1; i <= 3; i++) { await kill(() => x.hung === i); clock += DAY; }
    for (const id of all) expect(x.ran).toContain(`${id} issue-sla`); // the job after it
    expect(checks).toBeGreaterThan(0); expect((await last()).started).toMatchObject({ company: all[0], job: "control-test-due" });
    x.on = false; await runTick(d); expect((await last()).place).toBeUndefined(); expect(told(DANA)).toHaveLength(3);
  });
  it("a job with its own list of companies that stops the run waits until the companies are done, and starts after the company it was at", async () => {
    let hung = 0; let on = true; const seen: string[] = []; const domains = dir.domains.bind(dir); d.dir.domains = async (t, a) => { if (on) { hung++; return new Promise(() => {}); } seen.push(t); return domains(t, a); };
    await kill(() => hung === 1); await vi.waitFor(async () => expect((await last()).started).toMatchObject({ job: "domain-recheck", place: { after: { "domain-recheck": all[0] }, daily: all } }));
    clock += DAY; const x = hang("", ""); on = false; const at: number[] = []; const real = d.dir.domains; d.dir.domains = async (t, a) => { at.push(x.ran.length); return real(t, a); };
    await runTick(d); expect(seen).toEqual([all[1], all[2], all[0]]); expect(at[0]).toBeGreaterThan(all.length); expect((await last()).place).toBeUndefined();
  });
});

describe("policy acknowledgement reminders in parts (job 10)", () => {
  it("commits UNIT_MAX at a time, stops between two when the time is up, reads the stamps together, and reminds nobody twice", async () => {
    const team = Array.from({ length: UNIT_MAX }, (_, i) => `99999999-9999-4999-8999-${String(i).padStart(12, "0")}`);
    for (const [i, id] of team.entries()) { await store.insertProfile({ id, email: `p${i}@acme.example.test`, person: `Person ${i}`, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, "employee"); }
    for (const id of ["POL-1", "POL-2"]) await put("policy", id, { id, name: "Synthetic policy", ownerId: ids.owner, review: "2028-01-01", versions: [{ ver: "1.0", status: "Published", publishedAt: iso(T0 - 10 * DAY) }] });
    const JOB = "policy-acknowledgement"; const stamps = () => d.ws.tx(sys(), clock, (t) => t.count(STAMP)); let ms = 0; let gets = 0;
    const tx = d.ws.tx.bind(d.ws); d.ws.tx = (async (a: Actor, now: number, work: (t: WsTx) => Promise<unknown>, o?: Parameters<typeof tx>[3]) => { const r = await tx(a, now, (t) => work({ ...t, get: async (k: string, id: string) => { if (k === STAMP) gets++; return t.get(k, id); } } as typeof t), o); ms += 50_000; return r; }) as typeof d.ws.tx;
    expect((await runTick(d, [JOB], () => ms)).jobs[JOB].done).toBe(UNIT_MAX); expect(await stamps()).toBe(UNIT_MAX);
    for (let i = 0; i < 3; i++) { ms = 0; await runTick(d, [JOB], () => ms); }
    const each = team.map((id) => told(id).length); expect(new Set(each)).toEqual(new Set([2])); expect(gets).toBe(0);
    expect(store.notices.length).toBe(await stamps());
  }, 30_000);
});
