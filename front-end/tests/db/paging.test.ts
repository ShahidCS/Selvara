/* Database tests for the paging programme, against a real Postgres with row level security, as the server runs them (PgWsStore, PgPlatform
   as the selvara_app role). Phase 1c: four-eyes requests looked up by their id; every expired request swept. Phase 1a: the store's targeted
   reads (the contract shared with the stand-in, tests/unit/wsReadsContract.ts) and the checks that used to stop at the list's limit.

   Run: TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/selvara_test npm run test:db
   The URL must name a THROWAWAY database and a superuser: the tests drop and recreate its schemas. Never point it at Supabase. */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { type Db, dbFromEnv } from "@/server/db";
import { PgPlatform } from "@/server/platform";
import { PgWsStore, cursorOf, type Actor, type Rec } from "@/server/ws/store";
import { sweepApprovals } from "@/server/ws/common";
import { sweepRisk } from "@/server/ws/risk";
import { MemoryStore } from "@/server/memory";
import { WS_LIST_LIMIT } from "@/server/ws/store";
import { offboardRecords, personOf, privileged } from "@/server/ws/people";
import { adminSystems } from "@/server/ws/access";
import { trackRecord } from "@/server/ws/assistant";
import { actsAs, sweepDelegations } from "@/server/ws/delegation";
import { followTests, testsOf } from "@/server/ws/assurance";
import type { Deps } from "@/server/types";
import { wsReadsContract } from "../unit/wsReadsContract";

const URL_ = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");
const T0 = 1_800_000_000_000;

let admin: Client; let app: Db; let ws: PgWsStore; let plat: PgPlatform;
const A = randomUUID(), B = randomUUID(), C = randomUUID(), D = randomUUID(), E = randomUUID(); // C, D: the read contract; E: past the list's limit
const alex = randomUUID(), blair = randomUUID(), casey = randomUUID(), drew = randomUUID();
const me = (id: string, tenantId: string, name: string, role = "admin"): Actor => ({ id, name, role, tenantId, ip: "198.51.100.7" });
const alexA = () => me(alex, A, "Alex Kim"); const caseyB = () => me(casey, B, "Casey Ito");

/** Workspace requests inserted directly (as the server would have, over months): `n` of `kind`, created from `from` on, one millisecond apart. */
async function requests(tenantId: string, kind: string, n: number, from: number, ttlMs = 30 * 86400_000, status = "Pending") {
  const r = await admin.query<{ id: string }>(`insert into public.approvals (tenant_id, kind, title, approver_roles, requested_by, created_ms, expires_ms, domain, status)
    select $1, $2, 'Filler ' || g, '{admin}', $3, $4::bigint + g, $4::bigint + g + $5::bigint, 'ws', $7 from generate_series(1, $6::int) g returning id`, [tenantId, kind, alex, from, ttlMs, n, status]);
  return r.rows.map((x) => x.id);
}
const statusOf = async (id: string) => (await admin.query<{ status: string }>("select status from public.approvals where id = $1", [id])).rows[0]?.status;

describe.runIf(!!URL_)("paging phases 1c and 1a (Postgres)", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL_ }); await admin.connect();
    await admin.query("drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;");
    await admin.query(readFileSync(path.join(__dirname, "bootstrap.sql"), "utf8"));
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8"));
    const pw = randomBytes(24).toString("base64url"); // a throwaway login for this run only
    await admin.query(`alter role selvara_app with login password '${pw}'`);
    for (const [id, email, person] of [[alex, "alex@a.example.test", "Alex Kim"], [blair, "blair@a.example.test", "Blair Ng"], [casey, "casey@b.example.test", "Casey Ito"], [drew, "drew@platform.example.test", "Drew Platt"]]) {
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, T0]);
    }
    await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-a', 'Company A', $3), ($2, 'cust-b', 'Company B', $3)", [A, B, T0]);
    await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-c', 'Company C', $4), ($2, 'cust-d', 'Company D', $4), ($3, 'cust-e', 'Company E', $4)", [C, D, E, T0]);
    await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($1, $3, 'owner', 'Active', $5), ($4, $6, 'admin', 'Active', $5)", [A, alex, blair, B, T0, casey]);
    await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $2)", [drew, T0]);
    const u = new URL(URL_!); u.username = "selvara_app"; u.password = pw;
    app = dbFromEnv(u.toString()); ws = new PgWsStore(app, new MemoryStore(() => T0)); plat = new PgPlatform(app);
  });
  afterAll(async () => { await app?.close(); await admin?.end(); });

  it("approvalsById finds a request older than the newest 200, only in its own company and of the kinds asked", async () => {
    const [old] = await requests(A, "risk.board-evidence", 1, T0);
    await requests(A, "risk.board-evidence", 200, T0 + 10);
    const window = await ws.tx(alexA(), T0 + 1000, (t) => t.approvals(["risk.board-evidence"]));
    expect(window).toHaveLength(200); expect(window.some((a) => a.id === old)).toBe(false);
    expect((await ws.tx(alexA(), T0 + 1000, (t) => t.approvalsById([old, "not-a-uuid"], ["risk.board-evidence"]))).map((a) => a.id)).toEqual([old]);
    expect(await ws.tx(alexA(), T0 + 1000, (t) => t.approvalsById([old], ["risk.import"]))).toEqual([]); // another kind
    expect(await ws.tx(caseyB(), T0 + 1000, (t) => t.approvalsById([old], ["risk.board-evidence"]))).toEqual([]); // another company
    const many = await ws.tx(alexA(), T0 + 1000, (t) => t.approvalsById([...window.map((a) => a.id), old, ...Array.from({ length: 700 }, () => randomUUID())], ["risk.board-evidence"]));
    expect(many).toHaveLength(201); // looked up in chunks
  });

  it("pendingApprovals reads expired or open requests, oldest first, of this company only", async () => {
    const exp = await requests(A, "vendor.tier", 3, T0, 1000);
    const open = await requests(A, "vendor.tier", 2, T0 + 100, 10 * 86400_000);
    await requests(A, "vendor.tier", 2, T0, 1000, "Approved");
    await requests(B, "vendor.tier", 2, T0, 1000);
    const at = T0 + 5000;
    expect((await ws.tx(alexA(), at, (t) => t.pendingApprovals(["vendor.tier"], true, 10))).map((a) => a.id)).toEqual(exp);
    expect((await ws.tx(alexA(), at, (t) => t.pendingApprovals(["vendor.tier"], false, 10))).map((a) => a.id)).toEqual(open);
    expect(await ws.tx(alexA(), at, (t) => t.pendingApprovals(["vendor.tier"], true, 2))).toHaveLength(2);
  });

  it("the sweep marks a pending request older than the newest 200 as Expired, with its entry", async () => {
    const [old] = await requests(A, "vendor.gate", 1, T0, 1000);
    await requests(A, "vendor.gate", 200, T0 + 10, 30 * 86400_000);
    await ws.tx(alexA(), T0 + 60_000, (t) => sweepApprovals(t, ["vendor.gate"]));
    expect(await statusOf(old)).toBe("Expired");
    const e = await admin.query<{ actor: string }>("select actor from public.audit_log where tenant_id = $1 and action = 'approval.vendor.gate.expired' and target like $2", [A, `%${old}%`]);
    expect(e.rows.map((x) => x.actor)).toEqual(["System"]);
  });

  it("hotfix: concurrent sweeps skip each other's requests (no lock wait), and each request is marked once", async () => {
    const ids = await requests(A, "vendor.waiver", 30, T0, 1000);
    let release!: () => void; const held = new Promise<void>((r) => { release = r; }); let started!: () => void; const begun = new Promise<void>((r) => { started = r; });
    // the first unit of work sweeps and keeps its locks until released; the second sweeps meanwhile and must not wait for it
    const first = ws.tx(alexA(), T0 + 60_000, async (t) => { const m = await sweepApprovals(t, ["vendor.waiver"]); started(); await held; return m.length; });
    await begun;
    const t0 = Date.now(); const second = await ws.tx(alexA(), T0 + 60_000, (t) => sweepApprovals(t, ["vendor.waiver"]));
    expect(Date.now() - t0).toBeLessThan(4_000); // not blocked behind the first one's row locks (statement timeout 8 s)
    release(); const n1 = await first;
    expect(n1 + second.length).toBe(30);
    expect(new Set(second.map((a) => a.id)).size).toBe(second.length);
    for (const id of ids) expect(await statusOf(id)).toBe("Expired");
    const e = await admin.query<{ n: number }>("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'approval.vendor.waiver.expired'", [A]);
    expect(e.rows[0].n).toBe(30); // once each
  });

  const riskRec = (id: string, approvalId: string) => ({ id, title: "Core banking outage", desc: "", cat: "Technology", team: "Engineering", jur: "Global", register: "Information Security", owner: "Blair Ng", ownerId: blair,
    l: 5, i: 5, cl: 4, ci: 4, rl: 4, ri: 4, status: "Open", treat: "Mitigate", review: "Draft", linked: [], identified: "2027-01-01", reviewed: "2027-01-01", history: [], actions: [],
    pendingAcceptance: { by: "Board / CEO", at: "2027-01-01", until: "2027-06-01", note: "Board accepted the exposure", comp: "", recordedBy: "Alex Kim", recordedById: alex, score: 16, board: { ref: "BRD-1", date: "2026-12-20", body: "Board", minutes: "Item 5" }, approvalId } });
  it("the risk sweep keeps a pending Board acceptance and a staged import whose requests are older than the newest 200", async () => {
    const [ev] = await requests(A, "risk.board-evidence", 1, T0 + 20_000, 72 * 3600_000);
    const [imp] = await requests(A, "risk.import", 1, T0 + 20_000, 72 * 3600_000);
    await requests(A, "risk.import", 200, T0 + 20_010, 72 * 3600_000);
    await ws.tx(alexA(), T0 + 30_000, async (t) => {
      await t.insert("risk", "RK-01", riskRec("RK-01", ev));
      await t.insert("risk-import", "IM-1", { id: "IM-1", fileName: "reg.csv", rows: [], nNew: 0, nUpd: 1, importer: "Alex Kim", importerId: alex, approvalId: imp, applied: false });
    });
    await ws.tx(alexA(), T0 + 40_000, (t) => sweepRisk(t));
    const after = await ws.tx(alexA(), T0 + 40_000, async (t) => ({ risk: (await t.get<{ pendingAcceptance?: { approvalId: string } }>("risk", "RK-01"))!.data, staged: await t.get("risk-import", "IM-1") }));
    expect(after.risk.pendingAcceptance?.approvalId).toBe(ev);
    expect(after.staged).not.toBeNull();
    expect(await statusOf(ev)).toBe("Pending");
  });

  it("the risk sweep cancels a pending Board acceptance whose request was truly withdrawn", async () => {
    const [ev] = await requests(A, "risk.board-evidence", 1, T0 + 50_000, 72 * 3600_000, "Withdrawn");
    await ws.tx(alexA(), T0 + 60_000, (t) => t.insert("risk", "RK-02", riskRec("RK-02", ev)));
    await ws.tx(alexA(), T0 + 70_000, (t) => sweepRisk(t));
    const r = await ws.tx(alexA(), T0 + 70_000, async (t) => (await t.get<{ pendingAcceptance?: unknown }>("risk", "RK-02"))!.data);
    expect(r.pendingAcceptance).toBeUndefined();
    const e = await admin.query("select 1 from public.audit_log where tenant_id = $1 and action = 'risk.board-evidence.withdrawn' and target like 'RK-02 %'", [A]);
    expect(e.rowCount).toBe(1);
  });

  it("platform: one request by its id, outside the newest 200", async () => {
    const ins = (n: number, from: number) => admin.query<{ id: string }>(`insert into public.approvals (tenant_id, kind, title, approver_roles, requested_by, created_ms, expires_ms, domain, payload)
      select null, 'mfa-reset-admin', 'Reset ' || g, '{super}', $1::uuid, $2::bigint + g, $2::bigint + g + 86400000, 'admin', jsonb_build_object('named', $4::text) from generate_series(1, $3::int) g returning id`, [drew, from, n, drew]);
    const [old] = (await ins(1, T0)).rows.map((x) => x.id); await ins(200, T0 + 10);
    expect((await plat.approvals(drew)).some((a) => a.id === old)).toBe(false);
    expect((await plat.approval(drew, old))?.payload.named).toBe(drew);
    expect(await plat.approval(drew, randomUUID())).toBeNull();
  });
  /* ---------- phase 1a ---------- */
  wsReadsContract("Postgres", () => ({
    ws, X: me(alex, C, "Alex Kim"), Y: me(casey, D, "Casey Ito"), t0: T0 + 5_000_000,
    audits: async (tenantId, action) => (await admin.query<{ record_kind: string | null; record_id: string | null }>("select record_kind, record_id from public.audit_log where tenant_id = $1 and action = $2 order by seq", [tenantId, action])).rows
      .map((r) => ({ recordKind: r.record_kind, recordId: r.record_id })),
  }));

  describe("phase 1a: past the list's limit (company E)", () => {
    const alexE = () => me(alex, E, "Alex Kim");
    /** `n` records of `kind`, older than anything else in company E, straight into the table (as months of use would leave them). */
    const fill = (kind: string, n: number, data: string) => admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms)
      select $1, $2, 'OLD-' || g, jsonb_build_object('id', 'OLD-' || g) || $3::jsonb, $4::bigint + g, $4::bigint + g from generate_series(1, $5::int) g`, [E, kind, data, T0 - 10_000_000, n]);
    const later = T0 + 9_000_000;
    beforeAll(async () => {
      await fill("grant", WS_LIST_LIMIT, JSON.stringify({ userId: "someone-else", user: "Someone Else", system: "Wiki", level: "Read" }));
      await fill("agent-run", WS_LIST_LIMIT, JSON.stringify({ agentId: "AG-1", agent: "Evidence chaser", decision: "Approved & applied", recipients: [] }));
      await ws.tx(alexE(), later, async (t) => {
        await t.insert("grant", "G-LEAVER", { id: "G-LEAVER", userId: "u-leaver", user: "Lee Ver", system: "Wiki", level: "Read" });
        await t.insert("contractor", "PP-1", { id: "PP-1", name: "Grace Lin", role: "GRC Lead", dept: "External", contractor: true, addedBy: "Alex Kim", addedAt: later });
        await t.insert("grant", "G-ADMIN", { id: "G-ADMIN", userId: "PP-1", user: "Grace Lin", system: "Billing System", level: "Admin" });
        await t.insert("agent-run", "RUN-LAST", { id: "RUN-LAST", agentId: "AG-1", agent: "Evidence chaser", at: later, decision: "Rejected", recipients: [] });
      });
    });

    it("the list still stops at the oldest 5,000; the targeted reads reach the newest", async () => {
      const r = await ws.tx(alexE(), later + 1, async (t) => { let n = 0; return { // read in the unit of work, checked after it
        listed: (await t.list("grant")).map((x) => x.id), many: (await t.getMany("grant", ["G-LEAVER", "G-ADMIN"])).map((x) => x.id),
        found: (await t.find("grant", { userId: "u-leaver" })).map((x) => x.id), count: await t.count("grant"), exists: await t.exists("grant", { adminLike: true }),
        scanned: await t.scan("grant", {}, (b) => { n += b.length; }), n } as const; });
      expect(r.listed).toHaveLength(WS_LIST_LIMIT); expect(r.listed).not.toContain("G-LEAVER");
      const cut = await ws.tx(alexE(), later + 1, async (t) => { let out: Rec[] = []; await t.scan("grant", { userId: "u-leaver" }, (b) => { out = b; return false; }, { batch: 1, order: "desc", only: ["userId", "a.b"] }); return out; });
      expect(cut.map((x) => { const { _v, _stamps, ...data } = x.data as Record<string, unknown>; return [x.id, x.version, _v, !!_stamps, data]; })).toEqual([["G-LEAVER", -1, -1, true, { userId: "u-leaver", "a.b": null }]]); // BP-020: cut to the places asked for; every read adds the version and stamps
      expect(r.many).toEqual(["G-ADMIN", "G-LEAVER"]); expect(r.found).toEqual(["G-LEAVER"]);
      expect(r.count).toBe(WS_LIST_LIMIT + 2); expect(r.exists).toBe(true); expect(r.scanned).toBe(WS_LIST_LIMIT + 2); expect(r.n).toBe(WS_LIST_LIMIT + 2);
    });

    it("an admin-level grant past the limit makes its system and its holder privileged", async () => {
      expect([...await ws.tx(alexE(), later + 1, (t) => adminSystems(t))]).toEqual(["billing system"]);
      const d = { auth: { mfaEnrolled: async () => false } } as unknown as Deps;
      const p = await ws.tx(alexE(), later + 1, (t) => personOf(d, t, "PP-1", []));
      expect(p.accounts).toEqual([{ system: "Billing System", level: "Admin" }]); expect(privileged(p)).toBe(true);
    });

    it("an agent's rejected change past the limit counts", async () => {
      expect(await ws.tx(alexE(), later + 1, (t) => trackRecord(t, "AG-1", 3))).toEqual({ approved: WS_LIST_LIMIT, recentRejection: true });
    });

    it("offboarding revokes a grant past the limit", async () => {
      await ws.tx(alexE(), later + 2, (t) => offboardRecords(t, { id: "u-leaver", name: "Lee Ver" }, { id: alex, name: "Alex Kim" }, ""));
      expect((await admin.query("select deleted_ms from public.ws_records where tenant_id = $1 and kind = 'grant' and id = 'G-LEAVER'", [E])).rows[0].deleted_ms).not.toBeNull();
      expect((await admin.query("select count(*)::int as n from public.ws_records where tenant_id = $1 and kind = 'grant' and deleted_ms is not null", [E])).rows[0].n).toBe(1);
      const e = await admin.query<{ record_kind: string; record_id: string }>("select record_kind, record_id from public.audit_log where tenant_id = $1 and action = 'access.revoked'", [E]);
      expect(e.rows).toEqual([{ record_kind: "grant", record_id: "G-LEAVER" }]);
    });
  });

  describe("phase 1b: the remaining checks and sweeps past the list's limit (company E)", () => {
    const alexE = () => me(alex, E, "Alex Kim");
    const fill = (kind: string, n: number, data: string) => admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms)
      select $1, $2, 'OLD-' || g, jsonb_build_object('id', 'OLD-' || g) || $3::jsonb, $4::bigint + g, $4::bigint + g from generate_series(1, $5::int) g`, [E, kind, data, T0 - 10_000_000, n]);
    const now = T0 + 20_000_000; const HOUR = 3_600_000;
    beforeAll(async () => {
      await fill("delegation", WS_LIST_LIMIT, JSON.stringify({ from: "Other", fromId: "other", to: "Another", toId: "another", until: T0 - 1, endedLogged: true }));
      await fill("trust-request", WS_LIST_LIMIT, JSON.stringify({ who: "old@other.example", whoId: "", status: "Denied", resourceId: "", atMs: T0 - 5_000_000 }));
      await fill("trust-sub", WS_LIST_LIMIT, JSON.stringify({ email: "old@customer.example", token: "old-token-000000000000000" }));
      await fill("evidence-request", WS_LIST_LIMIT, JSON.stringify({ status: "Accepted", assigneeId: "u-a", controlId: "CTL-OLD", dueAt: T0 - 9_000_000, notified: { reminder: null, overdue: null } }));
      await fill("test", WS_LIST_LIMIT, JSON.stringify({ name: "Old", controls: ["CTL-OLD"], result: "Pass", items: [] }));
      await fill("risk", WS_LIST_LIMIT, JSON.stringify({ title: "Old", status: "Open", history: [], actions: [] }));
      await ws.tx(alexE(), now - 10, async (t) => {
        await t.insert("delegation", "DG-ENDED", { id: "DG-ENDED", from: "Alex Kim", fromId: alex, to: "Blair Ng", toId: blair, reason: "Leave", createdAt: now - 10, until: now - 5 });
        await t.insert("delegation", "DG-LIVE", { id: "DG-LIVE", from: "Blair Ng", fromId: blair, to: "Alex Kim", toId: alex, reason: "Leave", createdAt: now - 10, until: now + 86_400_000 });
        for (let i = 1; i <= 3; i++) await t.insert("trust-request", `TR-N${i}`, { id: `TR-N${i}`, who: "reader@customer.example", whoId: "", status: "Pending", resourceId: "", atMs: now - 100 });
        await t.insert("trust-sub", "v-newest", { email: "newest@customer.example", token: "newest-token-00000000000000" });
        await t.insert("evidence-request", "ER-LATE", { id: "ER-LATE", status: "Open", assigneeId: "u-a", controlId: "CTL-A", dueAt: now - 1, notified: { reminder: null, overdue: null } });
        await t.insert("evidence-request", "ER-SOON", { id: "ER-SOON", status: "Rejected", assigneeId: "u-a", controlId: "CTL-B", dueAt: now + HOUR, notified: { reminder: null, overdue: null } });
        await t.insert("control", "CTL-A", { id: "CTL-A", title: "Backups", status: "Pass", ownerId: alex, map: {} });
        await t.insert("test", "T-LAST", { id: "T-LAST", name: "Restore drill", controls: ["CTL-A"], result: "Fail", items: [] });
        await t.insert("risk", "RK-ACC", { id: "RK-ACC", title: "Legacy", status: "Accepted", ownerId: alex, history: [], actions: [], acceptance: { by: "Alex Kim", until: "2020-01-01", score: 4 } });
      });
    });

    it("the trust limits count the newest requests; unsubscribe finds subscriber #5,001 by its token; a fan-out cursor resumes past the first 5,000", async () => {
      const r = await ws.tx(alexE(), now, async (t) => ({
        lastHour: await t.count("trust-request", { who: "reader@customer.example", atMs: { gt: now - HOUR } }), pending: await t.count("trust-request", { status: "Pending" }),
        sub: (await t.find("trust-sub", { token: "newest-token-00000000000000" })).map((x) => x.id), mailable: await t.count("trust-sub", { token: { gt: "" } }),
      }));
      expect(r).toEqual({ lastHour: 3, pending: 3, sub: ["v-newest"], mailable: WS_LIST_LIMIT + 1 });
      const seen: string[] = []; let cursor: ReturnType<typeof cursorOf> | null = null;
      for (let pass = 0; pass < 400 && seen.length <= WS_LIST_LIMIT; pass++) { // one batch per unit of work, as the update emails go
        const b = await ws.tx(alexE(), now, async (t) => { let out: Rec[] = []; await t.scan("trust-sub", { token: { gt: "" } }, (x) => { out = x; return false; }, { batch: 1000, after: cursor }); return out; });
        if (!b.length) break; seen.push(...b.map((x) => x.id)); cursor = cursorOf(b[b.length - 1]);
      }
      expect(seen).toHaveLength(WS_LIST_LIMIT + 1); expect(new Set(seen).size).toBe(WS_LIST_LIMIT + 1); expect(seen.at(-1)).toBe("v-newest");
    });

    it("the delegation sweep and acting as a delegate reach delegation #5,001", async () => {
      // a delegation stands only while both people are active admins or owners of the company
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'owner', 'Active', $4) on conflict do nothing", [E, alex, blair, T0]);
      expect(await ws.tx(alexE(), now, (t) => actsAs(t, t.actor, blair))).toMatchObject({ ok: true, onBehalfOf: "Blair Ng" });
      const a = { ...alexE(), committed: [] as NonNullable<Actor["committed"]> };
      expect(await ws.tx(a, now, (t) => sweepDelegations(t))).toEqual({ changed: 1, more: false });
      expect((await admin.query("select data->>'endedLogged' as e from public.ws_records where tenant_id = $1 and kind = 'delegation' and id = 'DG-ENDED'", [E])).rows[0].e).toBe("true");
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'delegation.expired'", [E])).rows[0].n).toBe(1);
      // WS1: the committed entry names the delegation it recorded (the expiry is told for exactly those), stored with its record
      expect(a.committed).toEqual([{ action: "delegation.expired", target: expect.stringMatching(/^DG-ENDED: Alex Kim → Blair Ng, ran out at /), recordKind: "delegation", recordId: "DG-ENDED" }]);
      expect((await admin.query("select record_kind, record_id, actor from public.audit_log where tenant_id = $1 and action = 'delegation.expired'", [E])).rows).toEqual([{ record_kind: "delegation", record_id: "DG-ENDED", actor: "System" }]);
    });

    it("the evidence request sweep's filters find requests #5,001 and #5,002, and only them", async () => {
      const r = await ws.tx(alexE(), now, async (t) => ({
        late: (await t.find("evidence-request", { status: { in: ["Open", "Rejected"] }, dueAt: { lte: now } })).map((x) => x.id),
        soon: (await t.find("evidence-request", { status: { in: ["Open", "Rejected"] }, reminderSent: false, dueAt: { gt: now, lte: now + 2 * 86_400_000 } })).map((x) => x.id),
        open: (await t.find("evidence-request", { assigneeId: "u-a", status: { in: ["Open", "Submitted", "Rejected", "Overdue"] }, controlId: "CTL-A" })).map((x) => x.id),
      }));
      expect(r).toEqual({ late: ["ER-LATE"], soon: ["ER-SOON"], open: ["ER-LATE"] });
    });

    it("a control follows test #5,001; the risk sweep records the expired acceptance on risk #5,001", async () => {
      expect((await ws.tx(alexE(), now, (t) => testsOf(t, "CTL-A"))).map((x) => x.id)).toEqual(["T-LAST"]);
      await ws.tx(alexE(), now, (t) => followTests(t, ["CTL-A"], []));
      expect((await admin.query("select data->>'status' as s from public.ws_records where tenant_id = $1 and kind = 'control' and id = 'CTL-A'", [E])).rows[0].s).toBe("Fail");
      await ws.tx(alexE(), now, (t) => sweepRisk(t));
      expect((await admin.query("select data->'acceptance'->>'expiredLogged' as e, data->>'status' as s from public.ws_records where tenant_id = $1 and kind = 'risk' and id = 'RK-ACC'", [E])).rows[0]).toEqual({ e: "true", s: "Expired" }); // GAP-033
      expect((await admin.query("select target from public.audit_log where tenant_id = $1 and action = 'risk.acceptance.expired'", [E])).rows.map((x) => x.target)).toEqual(["RK-ACC: accepted by Alex Kim until 2020-01-01; status Expired"]);
    });
  });
});
