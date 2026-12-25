import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { AuditRow, Deps } from "@/server/types";
import { auditChainCheck, auditCheckpointJob, BROKEN_NOTICE } from "@/server/auditChainJob";
import { runCheckpoint } from "@/server/checkpoint";
import { DAILY_HOUR_UTC, jobsView, runTick } from "@/server/scheduler";

/* BP-032: the daily check of every audit chain and of the day's signed checkpoint, against the in-memory stand-ins (the database half is in
   tests/db, migration 0049). Synthetic people and companies only; the keys are made here, at test time, in memory. */
const DAY = 86_400_000; const T0 = Date.UTC(2027, 0, 15, DAILY_HOUR_UTC, 7);
const pemOf = (k: KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" }).toString();
const key = generateKeyPairSync("ed25519"); const other = generateKeyPairSync("ed25519");
const ADMIN = "22222222-2222-4222-8222-222222222222"; const MEMBER = "44444444-4444-4444-8444-444444444444";
let clock = T0; let d: Deps; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform; let ACME = ""; let OTHER = "";
const write = async (tenantId: string | null, n: number) => { for (let i = 0; i < n; i++) await store.audit({ at: clock, actor: "Ada Admin", actorId: null, tenantId, action: "test.entry", target: `entry ${i}`, cat: "Test", space: "ws", ip: "198.51.100.7" } as AuditRow); };
const entry = (tenantId: string, n: number) => store.auditLog.filter((a) => a.tenantId === tenantId)[n - 1];
const actions = (a: string) => store.auditLog.filter((e) => e.action === a);
const told = (userId: string) => store.notices.filter((n) => n.userId === userId).map((n) => n.text);
beforeEach(async () => {
  clock = T0; store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("globex-eu", "Globex Test Co");
  d = { auth: new MemoryAuth(() => clock), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), pstore: new MemoryPlatStore(store),
    site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    checkpoint: { signingKey: pemOf(key.privateKey, "pkcs8"), publicKeys: pemOf(key.publicKey, "spki") } } as Deps;
  for (const [id, role, name] of [[ADMIN, "admin", "Ada Admin"], [MEMBER, "employee", "Eve Member"]] as const) {
    await store.insertProfile({ id, email: `${name.split(" ")[0].toLowerCase()}@acme.example.test`, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  }
  await write(null, 3); await write(ACME, 7); await write(OTHER, 4);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("the daily check of the audit chains (BP-032)", () => {
  it("verifies every chain, says so in the platform log, and next day reads only the new entries", async () => {
    expect(await auditChainCheck(d)).toEqual({ done: 3, failed: 0 });
    expect(actions("platform.audit.chain.checked")[0]).toMatchObject({ actor: "System", tenantId: null, space: "admin" });
    expect(actions("platform.audit.chain.checked")[0].target).toContain("3 of 3 chains verified to the newest entry (14 entries, 3 in full); 0 broken; all finished");
    clock += DAY; await write(ACME, 2);
    expect(await auditChainCheck(d)).toEqual({ done: 3, failed: 0 });
    expect(actions("platform.audit.chain.checked")[1].target).toContain("(3 entries, 0 in full)"); // two of ACME, one of the platform (the first run's own)
  });
  it("a broken chain fails the job every day, its admins hear it once without detail, other companies nothing", async () => {
    await auditChainCheck(d); await write(ACME, 3); entry(ACME, 9).target = "rewritten"; clock += DAY;
    expect(await auditChainCheck(d)).toEqual({ done: 2, failed: 1 });
    expect(actions("platform.audit.chain.broken")[0].target).toBe("acme-eu: does not verify at entry 9 (entry)");
    expect(told(ADMIN)).toEqual([BROKEN_NOTICE]); expect(told(MEMBER)).toEqual([]); expect(BROKEN_NOTICE).not.toMatch(/\d|entry|hash/);
    clock += DAY; expect(await auditChainCheck(d)).toEqual({ done: 2, failed: 1 }); expect(told(ADMIN)).toHaveLength(1);
    expect(store.auditLog.some((a) => a.tenantId === ACME && a.action.startsWith("platform.audit"))).toBe(false);
  });
  it("an entry verified before and changed later is found by the weekly full check", async () => {
    await auditChainCheck(d); entry(ACME, 2).target = "rewritten";
    clock += DAY; expect((await auditChainCheck(d)).failed).toBe(0);
    clock = T0 + 7 * DAY; expect(await auditChainCheck(d)).toEqual({ done: 2, failed: 1 });
    clock += DAY; expect((await auditChainCheck(d)).failed).toBe(1);
    entry(ACME, 2).target = "entry 1"; // put back: it stays broken until two super admins record the repair
    for (let i = 0; i < 8; i++) { clock += DAY; expect((await auditChainCheck(d)).failed).toBe(1); }
    expect(actions("platform.audit.chain.broken").at(-1)!.target).toBe("acme-eu: does not verify at entry 2 (entry; first found 2027-01-22)");
  });
  it("a chain rewritten whole, head included, is found against the previous signed checkpoint", async () => {
    expect((await runCheckpoint(d)).status).toBe("made"); await auditChainCheck(d); clock += DAY;
    plat.chainState.clear(); // an owner of the database who also resets the check's place
    const forged = new MemoryStore(() => clock); for (const a of store.auditLog.filter((x) => x.tenantId === OTHER)) await forged.audit({ ...a, target: "forged" });
    store.auditLog = store.auditLog.filter((x) => x.tenantId !== OTHER); store.heads.delete(OTHER);
    for (const a of forged.auditLog) await store.audit(a);
    expect(await auditChainCheck(d)).toEqual({ done: 2, failed: 1 });
    expect(actions("platform.audit.chain.broken")[0].target).toBe("globex-eu: does not verify at entry 4 (checkpoint of 2027-01-15: hash-differs)");
    expect(actions("platform.audit.chain.checked")[1].target).toContain("compared with the signed checkpoint of 2027-01-15");
    // from tomorrow the newest earlier checkpoint is one signed over the forged chain, which then verifies and agrees with it
    for (let i = 0; i < 8; i++) { expect((await runCheckpoint(d)).status).toBe("made"); clock += DAY; expect((await auditChainCheck(d)).failed).toBe(1); }
  });
  const forge = async (tenantId: string) => { // every entry and the head, as a database owner could
    const forged = new MemoryStore(() => clock); for (const a of store.auditLog.filter((x) => x.tenantId === tenantId)) await forged.audit({ ...a, target: `forged ${clock}` });
    store.auditLog = store.auditLog.filter((x) => x.tenantId !== tenantId); store.heads.delete(tenantId); for (const a of forged.auditLog) await store.audit(a);
  };
  it.each([["not due", 1], ["due on the same run", 7]])("a rewritten chain stays a failure on every later day, checkpoints made each day, the full check %s", async (_n, days) => {
    await runCheckpoint(d); await auditChainCheck(d); clock += days * DAY; await forge(OTHER);
    for (let i = 0; i < 9; i++) { await runCheckpoint(d); expect([i, (await auditChainCheck(d)).failed]).toEqual([i, 1]); clock += DAY; }
    expect(told(ADMIN)).toEqual([]);
  });
  it("a full pass alone does not finish over a rewritten chain", async () => {
    await auditChainCheck(d); await forge(OTHER);
    expect(await plat.auditChainStep(OTHER, true, 100, clock)).toMatchObject({ firstBad: 4, reason: "hash-differs", done: false });
    expect(plat.chainState.get(OTHER)!.fullAt).toBe(T0);
  });
  it("once its repair is recorded the chain is verified whole, against checkpoints made later only; one still broken is found again", async () => {
    dir.staff.set(ADMIN, "super"); vi.spyOn(plat as unknown as { elevatedSuper: () => boolean }, "elevatedSuper").mockReturnValue(true);
    await runCheckpoint(d); await auditChainCheck(d); clock += DAY; await forge(OTHER); expect((await auditChainCheck(d)).failed).toBe(1);
    const at = clock; expect(await plat.auditChainClear(null, ADMIN, OTHER, at - 1, clock)).toBe(false);
    clock += 1000; expect(await plat.auditChainClear(null, ADMIN, OTHER, at, clock)).toBe(true); expect(await plat.auditChainClear(null, ADMIN, OTHER, at, clock)).toBe(false);
    expect(await auditChainCheck(d)).toEqual({ done: 3, failed: 0 }); // the checkpoint of the day before names the chain as it was
    await runCheckpoint(d); clock += DAY; expect((await auditChainCheck(d)).failed).toBe(0);
    await forge(OTHER); entry(OTHER, 2).target = "changed"; expect((await auditChainCheck(d)).failed).toBe(1);
    await plat.auditChainClear(null, ADMIN, OTHER, clock, clock); expect((await auditChainCheck(d)).failed).toBe(1);
  });
  it("a checkpoint whose signature does not verify fails the job; one it has no key for fails it in production only", async () => {
    await runCheckpoint(d); clock += DAY;
    const orig = d.files.read.bind(d.files); vi.spyOn(d.files, "read").mockImplementation(async (p) => { const b = await orig(p); return b && new TextEncoder().encode(new TextDecoder().decode(b).replace(/"n": 7/, '"n": 6')); });
    expect((await auditChainCheck(d)).failed).toBe(1); expect(actions("platform.audit.chain.checked")[0].target).toContain("could not be used (bad-signature)");
    vi.restoreAllMocks(); d.checkpoint = { ...d.checkpoint!, publicKeys: pemOf(other.publicKey, "spki"), signingKey: "" };
    expect((await auditChainCheck(d)).failed).toBe(0);
    d.production = true; expect((await auditChainCheck(d)).failed).toBe(1);
  });
  it("stops at its time limit, says what is left and goes on with the next run", async () => {
    let t = 0; const o = { step: 2, budgetMs: 3, clock: () => t }; const step = plat.auditChainStep.bind(plat);
    vi.spyOn(plat, "auditChainStep").mockImplementation((...a) => { t++; return step(...a); }); // three steps a run, one of them kept for the full checks
    const first = await auditChainCheck(d, o); expect(first).toMatchObject({ failed: 0, left: expect.any(Number) });
    expect(actions("platform.audit.chain.checked")[0].target).toContain("not finished, continued by the next run");
    let runs = 1; for (; runs < 20; runs++) { const r = await auditChainCheck(d, o); if ([...plat.chainState.values()].filter((s) => s.fullAt).length === 3) break; expect(r.left).toBeGreaterThan(0); }
    expect(runs).toBeLessThan(20); expect(plat.chainState.get(ACME)!.tail!.n).toBe(7);
  });
  it("a chain that has gone while its company is still there is broken; a closed and deleted company's is not", async () => {
    await auditChainCheck(d); store.auditLog = store.auditLog.filter((x) => x.tenantId !== OTHER); store.heads.delete(OTHER);
    clock += DAY; expect((await auditChainCheck(d)).failed).toBe(1);
    dir.companies.get(OTHER)!.status = "Closed"; clock += DAY; expect((await auditChainCheck(d)).failed).toBe(0);
  });
  it("one chain that cannot be read does not stop the others, and is a failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined); const step = plat.auditChainStep.bind(plat);
    vi.spyOn(plat, "auditChainStep").mockImplementation(async (scope, ...a) => { if (scope === ACME) throw new Error("synthetic"); return step(scope, ...a); });
    expect(await auditChainCheck(d)).toEqual({ done: 2, failed: 1 }); expect(told(ADMIN)).toEqual([]);
  });
  it("the scheduled run keeps what is left in the last-run record and in its log entry", async () => {
    vi.spyOn(plat, "auditChainDue").mockResolvedValue([{ scope: ACME, companyRef: "acme-eu", tailAt: null, fullAt: null, fullOpen: false, broken: null, acceptedAt: null }]);
    let t = 1_000_000; vi.spyOn(Date, "now").mockImplementation(() => (t += 20_000)); // every look at the clock is past the limit
    await runTick(d, ["audit-chain-check"]); vi.spyOn(Date, "now").mockRestore();
    expect((await plat.lastRuns()).last?.jobs["audit-chain-check"]).toEqual({ done: 0, failed: 0, left: 1 });
    expect(actions("system.job.run")[0].target).toContain("audit-chain-check 0 (1 left to the next run)");
  });
});

describe("a day without a signed checkpoint (BP-032)", () => {
  it("fails in production only; the job makes the day's checkpoint when it can", async () => {
    const good = d.checkpoint; d.checkpoint = { signingKey: "", publicKeys: "", email: "" };
    expect(await auditCheckpointJob(d)).toEqual({ done: 0, failed: 0 });
    vi.stubEnv("VERCEL_ENV", "production"); expect(await auditCheckpointJob(d)).toEqual({ done: 0, failed: 1 });
    d.checkpoint = good; expect(await auditCheckpointJob(d)).toEqual({ done: 1, failed: 0 });
    expect(actions("platform.audit.checkpoint")).toHaveLength(1);
    expect(await auditCheckpointJob(d)).toEqual({ done: 1, failed: 0 }); expect(actions("platform.audit.checkpoint")).toHaveLength(1); // the day's one is there
  });
  it("is a failed scheduled job, by name", async () => {
    d.production = true; d.checkpoint = { signingKey: "", publicKeys: "", email: "" };
    expect((await runTick(d, ["audit-checkpoint"])).jobs["audit-checkpoint"]).toEqual({ done: 0, failed: 1 });
    expect(actions("system.job.failed")).toHaveLength(1);
    const v = await jobsView(d); expect(v.failed).toEqual([{ name: "Signed audit checkpoint", failed: 1 }]);
  });
});
