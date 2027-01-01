/* Database tests for the backend foundation (migrations 0003 and 0004, docs/architecture/BACKEND_FOUNDATION.md): tenant isolation by row level
   security, the approvals guard, the audit hash chain, the schema check, and the company directory the server uses for sessions and roles
   (src/server/directory.ts), against a real Postgres.

   Run: TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/selvara_test npm run test:db
   The URL must name a THROWAWAY database and a superuser: the tests drop and recreate its schemas. Never point it at Supabase. */
import { sweepTeam } from "@/server/expiry";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { Db, SCHEMA_VERSION, dbFromEnv } from "@/server/db";
import { UpstreamError } from "@/server/errors";
import { MEMBER_LIST_MAX, PgDirectory, auditArgs, auditSql } from "@/server/directory";
import { PgPlatform, REINVITE_REFUSED } from "@/server/platform";
import { PgSupport } from "@/server/support";
import { PgHelpDesk } from "@/server/helpdesk";
import { PgCspReports } from "@/server/cspReport";
import { PgWsStore, WsConflict, WsRefused, type Actor, type Committed } from "@/server/ws/store";
import { MemoryStore } from "@/server/memory";
import type { AuditRow } from "@/server/types";
import { PgPlatStore } from "@/server/platstore";
import { RETENTION_DEFS } from "@/lib/retention";

/** Phase 4a (0039): the session an elevation started in these tests is bound to. */
const SESS = "a".repeat(64);
const URL_ = process.env.TEST_DATABASE_URL;
const ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const now = Date.now();

let admin: Client; let app: Db; let appUrl = "";
const A = randomUUID(), B = randomUUID();                       // two companies
const alex = randomUUID(), blair = randomUUID(), casey = randomUUID(), drew = randomUUID(), gale = randomUUID(); // alex, blair in A; casey in B; drew platform
const ctxA = (userId = alex) => ({ tenantId: A, userId });
const ctxB = (userId = casey) => ({ tenantId: B, userId });
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof UpstreamError ? e.code : String(e); } };

describe.runIf(!!URL_)("tenant isolation in the database (row level security)", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL_ }); await admin.connect();
    await admin.query("drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;");
    await admin.query(readFileSync(path.join(__dirname, "bootstrap.sql"), "utf8"));
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) {
      if (f.startsWith("0004")) { // a platform person with an old global role, from before companies existed (0004 moves it, 0005 drops the column)
        await admin.query("insert into auth.users (id, email) values ($1, 'gale@platform.example.test')", [gale]);
        await admin.query("insert into public.profiles (id, email, person, role, status, requested_ms) values ($1, 'gale@platform.example.test', 'Gale Orr', 'super2', 'Active', $2)", [gale, now]);
      }
      await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8"));
    }
    const pw = randomBytes(24).toString("base64url");          // a throwaway login for this run only
    await admin.query(`alter role selvara_app with login password '${pw}'`);
    for (const [id, email, person] of [[alex, "alex@a.example.test", "Alex Kim"], [blair, "blair@a.example.test", "Blair Ng"], [casey, "casey@b.example.test", "Casey Ito"], [drew, "drew@platform.example.test", "Drew Platt"]]) {
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
    }
    await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-a', 'Company A', $3), ($2, 'cust-b', 'Company B', $3)", [A, B, now]);
    await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($1, $3, 'owner', 'Active', $5), ($4, $6, 'admin', 'Active', $5)", [A, alex, blair, B, now, casey]);
    await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $2)", [drew, now]);
    const u = new URL(URL_!); u.username = "selvara_app"; u.password = pw;
    appUrl = u.toString(); app = dbFromEnv(appUrl);
  });
  afterAll(async () => { await app?.close(); await admin?.end(); });

  it("sees nothing without a request context", async () => {
    const r = await app.tx({ tenantId: null, userId: null }, async (q) => ({
      tenants: (await q.query("select id from tenants")).length, members: (await q.query("select * from memberships")).length,
      profiles: (await q.query("select id from profiles")).length, audit: (await q.query("select seq from audit_log")).length,
    }));
    expect(r).toEqual({ tenants: 0, members: 0, profiles: 0, audit: 0 });
  });

  it("a company sees only its own company, members and their profiles, even with no filter in the query", async () => {
    const r = await app.tx(ctxA(), async (q) => ({
      tenants: (await q.query<{ ref: string }>("select ref from tenants")).map((x) => x.ref),
      members: (await q.query<{ user_id: string }>("select user_id from memberships order by role")).map((x) => x.user_id),
      people: (await q.query<{ person: string }>("select person from profiles order by person")).map((x) => x.person),
    }));
    expect(r).toEqual({ tenants: ["cust-a"], members: [alex, blair], people: ["Alex Kim", "Blair Ng"] });
  });

  it("cannot read, change or add another company's rows", async () => {
    const read = await app.tx(ctxA(), (q) => q.query("select * from memberships where tenant_id = $1", [B]));
    expect(read).toEqual([]);
    const changed = await app.tx(ctxA(), (q) => q.query("update memberships set role = 'viewer' where tenant_id = $1 returning user_id", [B]));
    expect(changed).toEqual([]);
    expect(await code(app.tx(ctxA(), (q) => q.query("insert into memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [B, alex, now])))).toBe("42501");
    expect(await code(app.tx(ctxA(), (q) => q.query("update memberships set tenant_id = $1 where user_id = $2", [B, blair])))).toBe("42501");
    const stillB = await app.tx(ctxB(), (q) => q.query<{ role: string }>("select role from memberships"));
    expect(stillB).toEqual([{ role: "admin" }]);
  });

  it("a person can list their own memberships across companies (to choose one), and nothing else", async () => {
    const mine = await app.tx({ tenantId: null, userId: casey }, (q) => q.query<{ tenant_id: string }>("select tenant_id from memberships"));
    expect(mine.map((m) => m.tenant_id)).toEqual([B]);
  });

  it("deletes are refused everywhere, and the sign-in tables are out of reach", async () => {
    expect(await code(app.tx(ctxA(), (q) => q.query("delete from memberships where user_id = $1", [blair])))).toBe("42501");
    for (const t of ["sessions", "kv", "recovery_codes", "passkeys", "notices", "audit_chain"]) expect(await code(app.tx(ctxA(), (q) => q.query(`select * from ${t}`)))).toBe("42501");
  });

  it("platform staff see platform data only with the platform flag, and workspace approvals stay with their company", async () => {
    await admin.query("insert into public.approvals (tenant_id, kind, title, approver_roles, requested_by, created_ms, expires_ms, domain) values (null, 'tenant.create', 'New company', '{super}', $1, $2, $3, 'admin')", [drew, now, now + 3_600_000]);
    expect(await app.tx(ctxA(), (q) => q.query("select id from approvals where domain = 'admin'"))).toEqual([]);
    const plat = await app.tx({ tenantId: null, userId: drew, platform: true }, async (q) => ({
      tenants: (await q.query("select id from tenants")).length, admin: (await q.query("select id from approvals where domain = 'admin'")).length,
    }));
    expect(plat).toEqual({ tenants: 2, admin: 1 });
  });

  describe("four-eyes approvals", () => {
    let ap: string;
    beforeAll(async () => {
      ap = (await app.tx(ctxA(alex), (q) => q.query<{ id: string }>(
        "insert into approvals (tenant_id, kind, title, approver_roles, forbid, requested_by, created_ms, expires_ms, domain) values ($1, 'team-role', 'Make Blair admin', '{admin}', $2, $3, $4, $5, 'ws') returning id",
        [A, [blair], alex, now, now + 86_400_000])))[0].id;
    });
    it("another company cannot see the request or vote on it", async () => {
      expect(await app.tx(ctxB(), (q) => q.query("select id from approvals"))).toEqual([]);
      expect(await code(app.tx(ctxB(), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Looks right to me')", [ap, casey, now])))).toBe("42501");
    });
    it("the requester and the people in forbid can never vote, whatever the server does", async () => {
      expect(await code(app.tx(ctxA(alex), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Approving my own')", [ap, alex, now])))).toBe("42501");
      expect(await code(app.tx(ctxA(blair), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'I am the subject here')", [ap, blair, now])))).toBe("42501");
    });
    it("a vote is cast only as the signed-in person, once, with a reason of at least 10 characters", async () => {
      const other = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, 'eden@a.example.test')", [other]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'eden@a.example.test', 'Eden Ra', 'Active', $2)", [other, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [A, other, now]);
      expect(await code(app.tx(ctxA(other), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Voting as someone else')", [ap, casey, now])))).toBe("42501");
      expect(await code(app.tx(ctxA(other), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'short')", [ap, other, now])))).toBe("23514");
      expect(await code(app.tx(ctxA(other), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Checked the ticket, fine')", [ap, other, now])))).toBe("ok");
      expect(await code(app.tx(ctxA(other), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Voting a second time')", [ap, other, now])))).toBe("23505");
    });
  });

  describe("audit log hash chain", () => {
    const log = (ctx: { tenantId: string; userId: string }, action: string) => app.tx(ctx, (q) => q.query(
      "insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id, request_id) values ($1, 'Someone', $2, 'target', 'Test', 'ws', '198.51.100.7', $3, $4, 'req-1')",
      [now, action, ctx.tenantId, ctx.userId]));
    it("chains each company separately, also under concurrent writers, and verifies", async () => {
      await Promise.all([log(ctxA(), "a.1"), log(ctxB(), "b.1"), log(ctxA(), "a.2"), log(ctxA(), "a.3"), log(ctxB(), "b.2")]);
      const a = await app.tx(ctxA(), (q) => q.query<{ chain_n: string; prev_hash: string; hash: string }>("select chain_n, prev_hash, hash from audit_log order by chain_n"));
      expect(a.map((x) => Number(x.chain_n))).toEqual([1, 2, 3]);
      expect(a[0].prev_hash).toBe("0".repeat(64));
      expect(a[1].prev_hash).toBe(a[0].hash); expect(a[2].prev_hash).toBe(a[1].hash);
      expect((await admin.query("select public.audit_verify($1) as bad", [A])).rows[0].bad).toBeNull();
      expect((await admin.query("select public.audit_verify($1) as bad", [B])).rows[0].bad).toBeNull();
    });
    it("cannot be changed or deleted, and tampering by a database administrator is detected", async () => {
      expect(await code(app.tx(ctxA(), (q) => q.query("update audit_log set action = 'edited'")))).toBe("42501");
      await expect(admin.query("update public.audit_log set action = 'edited' where tenant_id = $1", [A])).rejects.toThrow(/append-only/);
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      await admin.query("update public.audit_log set action = 'edited' where tenant_id = $1 and chain_n = 2", [A]);
      await admin.query("alter table public.audit_log enable trigger audit_log_no_change");
      expect(Number((await admin.query("select public.audit_verify($1) as bad", [A])).rows[0].bad)).toBe(2);
    });
  });

  describe("company directory (migration 0004, src/server/directory.ts)", () => {
    let dir: PgDirectory;
    const entry = (tenantId: string, actorId: string, action: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId, action, target: "target", cat: "Access", space: "ws", ip: "198.51.100.7" });
    beforeAll(async () => {
      dir = new PgDirectory(app);
      await admin.query(`insert into public.tenant_settings (tenant_id, lockout, updated_ms) values ($1, '{"preset":"pci"}', $3), ($2, '{"preset":"custom","custom":{"attempts":3,"minutes":60}}', $3)`, [A, B, now]);
    });

    it("a person sees only the companies and settings of their active memberships, and codes resolve only active companies", async () => {
      expect((await dir.companiesOf(alex)).map((c) => c.company.ref)).toEqual(["cust-a"]);
      expect((await dir.companiesOf(casey)).map((c) => [c.company.ref, c.role])).toEqual([["cust-b", "admin"]]);
      expect(await dir.lockoutsOf(alex)).toEqual([{ preset: "pci" }]);
      expect(await app.tx({ tenantId: null, userId: alex }, (q) => q.query("select tenant_id from tenant_settings"))).toEqual([{ tenant_id: A }]);
      expect(await app.tx({ tenantId: null, userId: alex }, (q) => q.query("select ref from tenants"))).toEqual([{ ref: "cust-a" }]);
      expect(await app.tx(ctxA(), (q) => q.query("update tenant_settings set lockout = '{}' where tenant_id = $1 returning tenant_id", [B]))).toEqual([]);
      expect(await code(app.tx(ctxA(), (q) => q.query("insert into tenant_settings (tenant_id, updated_ms) values ($1, $2) on conflict (tenant_id) do update set version = 9", [B, now])))).toBe("42501");
      expect(await dir.companyByCode(" CUST-B ")).toBe(B);
      expect(await dir.companyByCode("cust-zz")).toBeNull();
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [B]);
      expect(await dir.companyByCode("cust-b")).toBeNull();
      expect(await dir.companiesOf(casey)).toEqual([]);
      await admin.query("update public.tenants set status = 'Active' where id = $1", [B]);
    });

    it("the members of a company are read in full, however many there are, in one order", async () => {
      const L = randomUUID(); const ids = Array.from({ length: MEMBER_LIST_MAX + 3 }, () => randomUUID()); const last = ids[ids.length - 1]; const names = ids.map((_, i) => `Large ${String(i).padStart(4, "0")}`); const mails = ids.map((_, i) => `large${i}@l.example.test`);
      await admin.query("insert into public.tenants (id, ref, name, status, created_ms) values ($1, 'cust-l', 'Company L', 'Active', $2)", [L, now]);
      await admin.query("insert into auth.users (id, email) select * from unnest($1::uuid[], $2::text[])", [ids, mails]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) select i, m, p, 'Active', $4 from unnest($1::uuid[], $2::text[], $3::text[]) as x(i, m, p)", [ids, mails, names, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) select $1, i, case when i = $3 then 'admin' else 'employee' end, 'Active', $4 from unnest($2::uuid[]) as x(i)", [L, ids, last, now]);
      try {
        const all = await dir.members(L, last, "Active"); expect(all.map((m) => m.person)).toEqual(names); expect(all.at(-1)).toMatchObject({ userId: last, role: "admin" });
        expect(await dir.members(L, "", "Active")).toHaveLength(ids.length); expect(await dir.members(L, last)).toHaveLength(ids.length);
      } finally { await admin.query("delete from public.memberships where tenant_id = $1", [L]); await admin.query("delete from public.tenants where id = $1", [L]); await admin.query("delete from public.profiles where id = any($1::uuid[])", [ids]); await admin.query("delete from auth.users where id = any($1::uuid[])", [ids]); }
    });
    it("joining, deciding and settings changes stay in their company and write their audit entry in the same transaction", async () => {
      const fay = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, 'fay@a.example.test')", [fay]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'fay@a.example.test', 'Fay Lund', 'Pending', $2)", [fay, now]);
      expect(await dir.requestToJoin(A, fay, now, entry(A, fay, "team.join.requested"))).toBe(true);
      expect(await dir.requestToJoin(A, fay, now, entry(A, fay, "team.join.requested"))).toBe(false);
      expect((await dir.members(A, alex, "Pending")).map((m) => m.person)).toEqual(["Fay Lund"]);
      expect(await dir.members(B, casey, "Pending")).toEqual([]);
      expect(await dir.membership(B, fay)).toBeNull();
      // a pending member sees no company and no settings yet
      expect(await dir.companiesOf(fay)).toEqual([]);
      expect(await app.tx({ tenantId: null, userId: fay }, async (q) => [...await q.query("select id from tenants"), ...await q.query("select tenant_id from tenant_settings")])).toEqual([]);
      expect(await dir.decide(B, casey, fay, "Active", "Approving from the wrong company", now, entry(B, casey, "team.join.approved"))).toBe(false);
      expect(await dir.decide(A, alex, fay, "Active", "Joined the team this week", now, entry(A, alex, "team.join.approved"))).toBe(true);
      expect(await dir.decide(A, alex, fay, "Removed", "Deciding a second time", now, entry(A, alex, "team.join.rejected"))).toBe(false);
      expect((await dir.membership(A, fay))!.status).toBe("Active");
      await dir.setLockout(A, alex, { preset: "strict" }, now, entry(A, alex, "team.lockout.changed"));
      expect(await dir.lockoutOf(A, alex)).toEqual({ preset: "strict" });
      expect((await admin.query("select lockout, version, updated_by from public.tenant_settings where tenant_id = $1", [A])).rows[0]).toEqual({ lockout: { preset: "strict" }, version: 2, updated_by: alex });
      const log = (await admin.query("select action, tenant_id from public.audit_log where action like 'team.%' order by seq")).rows;
      expect(log).toEqual([{ action: "team.join.requested", tenant_id: A }, { action: "team.join.approved", tenant_id: A }, { action: "team.lockout.changed", tenant_id: A }]);
      await expect(dir.setLockout(A, alex, { preset: "strict" }, now, { ...entry(A, alex, "x"), cat: null as unknown as string })).rejects.toThrow(); // audit fails ...
      expect((await admin.query("select version from public.tenant_settings where tenant_id = $1", [A])).rows[0].version).toBe(2); // ... so the change is undone
    });

    it("bootstrap_company is for the owner only, validates its input, and the functions are not exposed to the public API roles", async () => {
      expect(await code(app.tx(ctxA(), (q) => q.query("select public.bootstrap_company('new-co', 'New Test Co', 'alex@a.example.test')")))).toBe("42501");
      for (const [role, fn] of [["anon", "tenant_id_by_ref(text)"], ["authenticated", "tenant_id_by_ref(text)"], ["anon", "audit_verify(text)"], ["authenticated", "audit_verify(text)"],
        ["selvara_app", "bootstrap_company(text,text,text)"], ["service_role", "bootstrap_company(text,text,text)"], ["anon", "bootstrap_company(text,text,text)"]])
        expect([role, fn, (await admin.query(`select has_function_privilege($1, 'public.${fn}', 'execute') as ok`, [role])).rows[0].ok]).toEqual([role, fn, false]);
      const pgCode = async (sql: string) => { try { await admin.query(sql); return "ok"; } catch (e) { return (e as { code?: string }).code; } };
      expect(await pgCode("select public.bootstrap_company('No Caps', 'New Test Co', 'alex@a.example.test')")).toBe("22023");
      expect(await pgCode("select public.bootstrap_company('cust-a', 'New Test Co', 'alex@a.example.test')")).toBe("23505");
      expect(await pgCode("select public.bootstrap_company('new-co', 'New Test Co', 'nobody@a.example.test')")).toBe("22023");
      expect(await pgCode("select public.bootstrap_company('new-co', 'New Test Co', 'drew@platform.example.test')")).toBe("22023");
      const id = (await admin.query("select public.bootstrap_company(' New-Co ', 'New Test Co', 'ALEX@a.example.test') as id")).rows[0].id as string;
      expect((await dir.companiesOf(alex)).map((c) => [c.company.ref, c.role])).toEqual([["cust-a", "admin"], ["new-co", "admin"]]);
      expect(await dir.lockoutsOf(alex)).toEqual(expect.arrayContaining([{ preset: "standard" }]));
      expect((await admin.query("select public.audit_verify($1) as bad", [id])).rows[0].bad).toBeNull();
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'tenant.created'", [id])).rows[0].n).toBe(1);
    });

    it("moved old platform roles to platform staff; profiles.role is gone, and running 0004 and 0005 again changes nothing", async () => {
      expect(await dir.platformRole(gale)).toBe("super");
      expect(await dir.platformRole(alex)).toBeNull();
      const before = (await admin.query("select (select count(*) from public.tenants)::int as t, (select count(*) from public.platform_staff)::int as s, (select count(*) from public.invitations)::int as i")).rows[0];
      await admin.query(readFileSync(path.join(MIGRATIONS, "0004_company_sessions.sql"), "utf8"));
      await admin.query(readFileSync(path.join(MIGRATIONS, "0005_team_changes.sql"), "utf8"));
      expect((await admin.query("select (select count(*) from public.tenants)::int as t, (select count(*) from public.platform_staff)::int as s, (select count(*) from public.invitations)::int as i")).rows[0]).toEqual(before);
      expect((await admin.query("select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'role'")).rows[0].n).toBe(0);
    });
  });

  describe("role changes, approvals and invitations (migration 0005, src/server/directory.ts)", () => {
    let dir: PgDirectory;
    const log = (tenantId: string, actorId: string) => (action: string, target: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId, action, target, cat: "Access", space: "ws", ip: "198.51.100.7" });
    const person = async (email: string, name: string) => {
      const id = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      return id;
    };
    const hash = (n: number) => String(n).repeat(64).slice(0, 64);
    let gus = "", hal = "";
    beforeAll(async () => {
      dir = new PgDirectory(app);
      gus = await person("gus@a.example.test", "Gus Lowe"); hal = await person("hal@a.example.test", "Hal Moss");
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Active', $4), ($1, $3, 'admin', 'Active', $4)", [A, gus, hal, now]);
    });

    it("an approved grant applies in the decision's transaction; the requester, the subject and another company cannot decide", async () => {
      const id = await dir.requestApproval(A, alex, { kind: "team-role", title: "Grant owner to Gus Lowe", subject: gus, payload: { userId: gus, name: "Gus Lowe", from: "employee", to: "owner" }, needs: 1, approverRoles: ["admin"], forbid: [gus], ttlMs: 3600_000 }, now, log(A, alex)("approval.team-role.requested", "Grant owner to Gus Lowe"));
      expect(await dir.pendingApproval(A, alex, "team-role", gus, now)).toBe(true);
      expect(await dir.approvals(B, casey)).toEqual([]);
      expect(await dir.decideApproval(B, { id: casey, role: "admin" }, id, true, "From the wrong company", now, log(B, casey))).toEqual({ ok: false, code: 404, error: "Request not found." });
      expect(await dir.decideApproval(A, { id: alex, role: "admin" }, id, true, "Approving my own request", now, log(A, alex))).toEqual(expect.objectContaining({ ok: false, code: 403 }));
      // the database refuses the requester's vote even if the server's check were skipped
      expect(await code(app.tx(ctxA(), (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'bypassing the server')", [id, alex, now])))).toBe("42501");
      expect(await dir.decideApproval(A, { id: hal, role: "admin" }, id, true, "Gus owns the ISMS now", now, log(A, hal))).toEqual({ ok: true, status: "Approved" });
      expect((await dir.membership(A, gus))!.role).toBe("owner");
      expect((await dir.approvals(A, alex))[0]).toEqual(expect.objectContaining({ status: "Approved", requestedByName: "Alex Kim", votes: [expect.objectContaining({ by: hal, byName: "Hal Moss" })] }));
      const acts = (await admin.query("select action from public.audit_log where target like '%Gus Lowe%' order by seq")).rows.map((r) => r.action);
      expect(acts).toEqual(["approval.team-role.requested", "approval.team-role.approved", "member.role.changed"]);
    });

    it("a grant that can no longer apply rolls back the vote too, and the last admin cannot be demoted even by two requests at once", async () => {
      const id = await dir.requestApproval(A, alex, { kind: "team-role", title: "Grant admin to Gus Lowe", subject: gus, payload: { userId: gus, name: "Gus Lowe", from: "employee", to: "admin" }, needs: 1, approverRoles: ["admin"], forbid: [gus], ttlMs: 3600_000 }, now, log(A, alex)("approval.team-role.requested", "x"));
      expect(await dir.decideApproval(A, { id: hal, role: "admin" }, id, true, "Gus is no longer employee", now, log(A, hal))).toEqual(expect.objectContaining({ ok: false, code: 409 }));
      expect((await admin.query("select count(*)::int as n from public.approval_votes where approval_id = $1", [id])).rows[0].n).toBe(0);
      expect((await dir.approvals(A, alex)).find((x) => x.id === id)!.status).toBe("Pending");
      const refused = await dir.requestApproval(A, alex, { kind: "team-invite", title: "Invite new@a.example.test as admin", subject: "new@a.example.test", payload: { email: "new@a.example.test", role: "admin" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 3600_000 }, now, log(A, alex)("approval.team-invite.requested", "x"));
      expect(await dir.decideApproval(A, { id: hal, role: "admin" }, refused, false, "Not needed any more", now, log(A, hal))).toEqual({ ok: true, status: "Rejected" });
      expect((await dir.approvals(A, alex)).find((x) => x.id === refused)).toMatchObject({ status: "Rejected", rejectedBy: "Hal Moss", payload: { email: "new@a.example.test", role: "admin" }, votes: [] });
      expect(await dir.withdrawApproval(A, { id: hal, role: "admin" }, id, now, log(A, hal))).toEqual(expect.objectContaining({ ok: false, code: 403 }));
      expect(await dir.withdrawApproval(A, { id: alex, role: "admin" }, id, now, log(A, alex))).toEqual({ ok: true, status: "Withdrawn" });
      // two admins left (alex, hal): demoting both at once must leave one
      await admin.query("update public.memberships set role = 'employee' where tenant_id = $1 and role = 'admin' and user_id not in ($2, $3)", [A, alex, hal]);
      const r = await Promise.all([dir.setRole(A, hal, alex, "admin", "employee", now, log(A, hal)("member.role.changed", "a")), dir.setRole(A, alex, hal, "admin", "employee", now, log(A, alex)("member.role.changed", "b"))]);
      expect(r.filter(Boolean).length).toBe(1);
      expect((await dir.admins(A, alex)).length).toBe(1);
      const left = (await dir.admins(A, alex))[0]; const other = left === alex ? hal : alex;
      await dir.setRole(A, left, other, "employee", "admin", now, log(A, left)("member.role.changed", "restore"));
      expect((await dir.admins(A, alex)).sort()).toEqual([alex, hal].sort());
    });

    it("invitations stay in their company, are found only by their token's hash, and are used once", async () => {
      const id = (await dir.createInvitation(A, alex, { email: "ivy@a.example.test", role: "analyst", tokenHash: hash(1) }, now, log(A, alex)("member.invited", "ivy")))!;
      expect(await dir.createInvitation(A, alex, { email: "ivy@a.example.test", role: "employee", tokenHash: hash(2) }, now, log(A, alex)("member.invited", "ivy"))).toBeNull();
      expect(await dir.invitations(B, casey)).toEqual([]);
      expect(await app.tx(ctxB(), (q) => q.query("update invitations set role = 'admin' where id = $1 returning id", [id]))).toEqual([]);
      expect(await app.tx({ tenantId: null, userId: null }, (q) => q.query("select id from invitations"))).toEqual([]);
      expect(await dir.invitationByToken(hash(9))).toBeNull();
      const found = (await dir.invitationByToken(hash(1)))!;
      expect([found.id, found.tenantId, found.email, found.role]).toEqual([id, A, "ivy@a.example.test", "analyst"]);
      expect((await dir.setInvitationLink(A, alex, id, hash(3), now, log(A, alex)("member.invitation.link_created", "ivy")))!.linkAt).toBe(now);
      expect(await dir.invitationByToken(hash(1))).toBeNull();
      const ivy = await person("ivy@a.example.test", "Ivy Ross");
      expect(await dir.acceptInvitation(B, ivy, id, now, log(B, ivy)("member.invitation.accepted", "ivy"))).toBe(false);
      expect(await dir.acceptInvitation(A, ivy, id, now, log(A, ivy)("member.invitation.accepted", "ivy"))).toBe(true);
      expect(await dir.acceptInvitation(A, ivy, id, now, log(A, ivy)("member.invitation.accepted", "ivy"))).toBe(false);
      expect((await dir.membership(A, ivy))!).toEqual(expect.objectContaining({ role: "analyst", status: "Active" }));
      expect((await admin.query("select token_hash, status from public.invitations where id = $1", [id])).rows[0]).toEqual({ token_hash: null, status: "Accepted" });
      expect(await code(app.tx({ tenantId: null, userId: null }, (q) => q.query("select public.add_company_admin('cust-a', 'ivy.park@a.example.test')")))).toBe("42501");
    });

    it("add_company_admin is for the owner only and needs an active member who is not platform staff", async () => {
      await admin.query("select public.add_company_admin('cust-a', 'gus@a.example.test')");
      expect((await dir.membership(A, gus))!.role).toBe("admin");
      expect(await code(admin.query("select public.add_company_admin('cust-b', 'gus@a.example.test')"))).toMatch(/not an active member/);
      expect(await code(admin.query("select public.add_company_admin('cust-a', 'drew@platform.example.test')"))).toMatch(/platform staff/);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'member.role.changed' and actor = 'Platform owner'", [A])).rows[0].n).toBe(1);
      const exposed = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role'), ('selvara_app')) r(rolname)
        where p.proname in ('add_company_admin', 'invitation_by_token') and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows.map((x) => `${x.rolname}:${x.proname}`);
      expect(exposed).toEqual(["selvara_app:invitation_by_token"]);
    });
    it("the invitation page's context (0046, AUTH-31): company, role, inviter and expiry by the token's hash, never the invited address", async () => {
      const id = (await dir.createInvitation(A, alex, { email: "nia@a.example.test", role: "analyst", tokenHash: hash(46) }, now, log(A, alex)("member.invited", "nia")))!;
      const c = (await dir.invitationContext(hash(46)))!;
      expect(c.role).toBe("analyst"); expect(c.company.length).toBeGreaterThan(0); expect(c.invitedBy.length).toBeGreaterThan(0); expect(c.expiresAt).toBeGreaterThan(now);
      expect(c.company).toBe((await dir.joinPolicy(A)).company);
      expect(JSON.stringify(c)).not.toContain("nia@"); expect(Object.keys(c).sort()).toEqual(["company", "expiresAt", "invitedBy", "role"]);
      expect(await dir.invitationContext(hash(47))).toBeNull();
      expect(await dir.revokeInvitation(A, alex, id, now, log(A, alex)("member.invitation.revoked", "nia"))).toBe(true);
      expect(await dir.invitationContext(hash(46))).toBeNull(); // a revoked invitation says nothing
      const exposed = (await admin.query(`select r.rolname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role'), ('selvara_app')) r(rolname)
        where p.proname = 'invitation_context' and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows.map((x) => x.rolname);
      expect(exposed).toEqual(["selvara_app"]);
      expect((await admin.query("select name from public.schema_version where version = 46")).rows[0].name).toBe("0046_magic_link_invitation_context");
    });
  });

  describe("Admin Console (migration 0006, src/server/platform.ts)", () => {
    let plat: PgPlatform; let pdir: PgDirectory; let erin = ""; let sid = "";
    const at = () => Date.now();
    const log = (actorId: string) => (action: string, target: string): AuditRow => ({ at: at(), actor: "Someone", actorId, tenantId: null, action, target, cat: "Access", space: "admin", ip: "198.51.100.7" });
    const plain = { reason: "Customer onboarding for a new contract", ticket: "OPS-101", minutes: 30 };
    beforeAll(async () => {
      plat = new PgPlatform(app); pdir = new PgDirectory(app);
      erin = randomUUID(); sid = randomUUID();
      for (const [id, email, name] of [[erin, "erin@platform.example.test", "Erin Vale"], [sid, "sid@platform.example.test", "Sid Low"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'support', $3)", [erin, sid, now]);
    });

    it("the company functions need an elevated platform super admin, checked in the database", async () => {
      const call = (ctx: { tenantId: string | null; userId: string; platform?: boolean }) => code(app.tx(ctx, (q) => q.query("select platform_set_company_status($1, 'Suspended', 'testing the check')", [B])));
      expect(await call({ tenantId: null, userId: drew, platform: true })).toBe("42501"); // super, not elevated
      expect(await call({ tenantId: null, userId: sid, platform: true })).toBe("42501"); // support
      expect(await call({ tenantId: A, userId: alex })).toBe("42501"); // a company admin
      expect(await call({ tenantId: null, userId: alex, platform: true })).toBe("42501"); // claims the platform flag but is not staff
      expect(await code(app.tx({ tenantId: null, userId: alex }, (q) => q.query("select * from platform_companies()")))).toBe("42501");
      expect(await plat.startElevation(sid, plain, at(), log(sid)("x", "y"), SESS)).toBeTruthy(); // support may hold one, the functions still refuse
      expect(await call({ tenantId: null, userId: sid, platform: true })).toBe("42501");
      expect((await admin.query("select status from public.tenants where id = $1", [B])).rows[0].status).toBe("Active");
    });

    it("elevation: one live at a time, 60 minutes at most, an expired one is closed, and ending is audited", async () => {
      expect(await code(plat.startElevation(drew, { ...plain, minutes: 61 }, at(), log(drew)("platform.elevation.started", "x"), SESS))).toMatch(/23514|db/);
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'An old elevation from earlier', 'OPS-1', $2, $3)", [drew, at() - 7200_000, at() - 5400_000]);
      expect(await plat.elevation(drew, at(), SESS)).toBeNull();
      const e = await plat.startElevation(drew, plain, at(), log(drew)("platform.elevation.started", "drew"), SESS);
      expect(await plat.elevation(drew, at(), "b".repeat(64))).toBeNull(); // phase 4a (0039): another session of the same person is not elevated
      expect(await plat.elevation(drew, at(), null)).toBeTruthy();
      expect(e!.expiresAt - e!.startedAt).toBe(30 * 60_000);
      expect(await plat.startElevation(drew, plain, at(), log(drew)("platform.elevation.started", "again"), SESS)).toBeNull();
      expect(await code(app.tx({ tenantId: null, userId: erin, platform: true }, (q) => q.query("insert into elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Elevating someone else here', 'OPS-2', $2, $3)", [drew, at(), at() + 60_000])))).toBe("42501");
      expect(await plat.endElevation(drew, at(), log(drew)("platform.elevation.ended", "drew"))).toBe(true);
      expect(await plat.elevation(drew, at(), SESS)).toBeNull();
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id is null and action like 'platform.elevation.%' and target like 'drew%'")).rows[0].n).toBe(2);
    });

    it("a company created through a platform approval gets its settings and an admin invitation; staff see counts, not members", async () => {
      await plat.startElevation(drew, plain, at(), log(drew)("platform.elevation.started", "x"), SESS);
      await plat.startElevation(erin, plain, at(), log(erin)("platform.elevation.started", "x"), SESS);
      const id = await plat.requestApproval(drew, { kind: "platform-company-create", title: "Create cust-c", subject: "cust-c", payload: { ref: "cust-c", name: "Company C", adminEmail: "first@c.example.test" }, ttlMs: 3600_000 }, at(), log(drew)("approval.platform-company-create.requested", "Create cust-c"));
      expect(await plat.pendingApproval(drew, "platform-company-create", "cust-c", at())).toBe(true);
      expect(await pdir.approvals(A, alex)).toEqual(expect.not.arrayContaining([expect.objectContaining({ id })])); // not a company's request
      expect(await plat.decideApproval({ id: drew, role: "super" }, id, true, "Approving my own request", at(), log(drew))).toEqual(expect.objectContaining({ ok: false, code: 403 }));
      expect(await plat.decideApproval({ id: erin, role: "super" }, id, true, "Contract signed yesterday", at(), log(erin))).toEqual({ ok: true, status: "Approved" });
      const c = (await plat.companies(sid)).find((x) => x.ref === "cust-c")!;
      expect(c).toEqual(expect.objectContaining({ name: "Company C", status: "Active", members: 0, admins: 0, pendingInvites: 1, pendingAdminInvites: 1 }));
      expect((await plat.companies(sid)).find((x) => x.ref === "cust-a")!.admins).toBeGreaterThan(0);
      expect(await app.tx({ tenantId: null, userId: sid, platform: true }, (q) => q.query("select user_id from memberships where tenant_id = $1", [A]))).toEqual([]);
      expect(await app.tx({ tenantId: null, userId: sid, platform: true }, (q) => q.query("select id from invitations"))).toEqual([]);
      expect((await admin.query("select lockout from public.tenant_settings where tenant_id = $1", [c.id])).rows[0].lockout).toEqual({ preset: "standard" });
      // the first admin's link: only by an elevated super admin, only for the platform's own admin invitation
      expect(await plat.adminInviteLink(drew, A, "a".repeat(64), at(), log(drew)("x", "y"))).toBeNull();
      expect(await plat.adminInviteLink(drew, c.id, "b".repeat(64), at(), log(drew)("platform.company.admin_link_created", "cust-c"))).toEqual(expect.objectContaining({ email: "first@c.example.test" }));
      expect((await pdir.invitationByToken("b".repeat(64)))!.tenantId).toBe(c.id);
      // a second request for a code that is taken by then is refused, and the vote is undone with it
      const dup = await plat.requestApproval(drew, { kind: "platform-company-create", title: "Create cust-c again", subject: "cust-c", payload: { ref: "cust-c", name: "Company C2", adminEmail: "x@c.example.test" }, ttlMs: 3600_000 }, at(), log(drew)("x", "y"));
      expect(await plat.decideApproval({ id: erin, role: "super" }, dup, true, "Approving a duplicate code", at(), log(erin))).toEqual(expect.objectContaining({ ok: false, code: 409 }));
      expect((await admin.query("select count(*)::int as n from public.approval_votes where approval_id = $1", [dup])).rows[0].n).toBe(0);
      expect((await admin.query("select action from public.audit_log where tenant_id = $1", [c.id])).rows.map((r) => r.action)).toEqual(["tenant.created"]);
    });
    it("an approved request is withdrawn only by its requester, and only when what it gave has been ended", async () => {
      const id = await plat.requestApproval(sid, { kind: "password-recovery-admin", title: "Password recovery for Alex", subject: alex, payload: { userId: alex, tenantId: A }, ttlMs: 3600_000 }, at(), log(sid)("approval.password-recovery-admin.requested", "x"));
      expect(await plat.decideApproval({ id: drew, role: "super" }, id, true, "Read the request and the checks", at(), log(drew), async () => undefined)).toEqual({ ok: true, status: "Approved" });
      const end = (id_: string, role: string, ended: boolean) => plat.withdrawApproval({ id: id_, role }, id, at(), log(id_), ended);
      expect(await end(sid, "support", false)).toEqual(expect.objectContaining({ ok: false, code: 409 })); expect(await end(drew, "super", true)).toEqual(expect.objectContaining({ ok: false }));
      expect(await end(sid, "support", true)).toEqual({ ok: true, status: "Withdrawn" }); expect((await plat.approval(sid, id))?.status).toBe("Withdrawn");
    });

    it("suspension through a platform approval stops the company resolving and its members' access, and is written to both logs", async () => {
      const id = await plat.requestApproval(drew, { kind: "platform-company-suspend", title: "Suspend cust-b", subject: B, payload: { companyId: B, ref: "cust-b", reason: "Unpaid invoices for months" }, ttlMs: 3600_000 }, at(), log(drew)("x", "y"));
      expect(await plat.decideApproval({ id: erin, role: "super" }, id, true, "Finance confirmed today", at(), log(erin))).toEqual({ ok: true, status: "Approved" });
      expect(await pdir.companyByCode("cust-b")).toBeNull();
      expect(await pdir.membership(B, casey)).toBeNull();
      expect((await admin.query("select action from public.audit_log where tenant_id = $1 and action = 'tenant.suspended'", [B])).rows.length).toBe(1);
      const back = await plat.requestApproval(erin, { kind: "platform-company-reactivate", title: "Reactivate cust-b", subject: B, payload: { companyId: B, ref: "cust-b", reason: "Paid in full" }, ttlMs: 3600_000 }, at(), log(erin)("x", "y"));
      expect(await plat.decideApproval({ id: drew, role: "super" }, back, true, "Payment checked by me", at(), log(drew))).toEqual({ ok: true, status: "Approved" });
      expect(await pdir.companyByCode("cust-b")).toBe(B);
    });

    it("GAP-078 (0031): a company whose first admin's invitation ran out gets a new first admin through a platform approval, recorded in both logs", async () => {
      const c = (await plat.companies(sid)).find((x) => x.ref === "cust-c")!;
      const ask = (adminEmail: string, subject = c.id) => plat.requestApproval(drew, { kind: "platform-company-admin-invite", title: `Invite a new first admin: ${adminEmail}`, subject,
        payload: { companyId: subject, ref: subject === c.id ? "cust-c" : "cust-a", adminEmail, reason: "The first invitation ran out" }, ttlMs: 3600_000 }, at(), log(drew)("approval.platform-company-admin-invite.requested", adminEmail));
      const votes = async (id: string) => (await admin.query("select count(*)::int as n from public.approval_votes where approval_id = $1", [id])).rows[0].n;
      // while the first admin's invitation is live, an approval cannot be applied; the vote is undone and the request stays pending
      const early = await ask("new@c.example.test");
      expect(await plat.decideApproval({ id: erin, role: "super" }, early, true, "Approving too early here", at(), log(erin))).toEqual({ ok: false, code: 409, error: REINVITE_REFUSED["admin-invite"] });
      expect(await votes(early)).toBe(0);
      expect(await plat.decideApproval({ id: erin, role: "super" }, early, false, "Rejected: the first invitation is still live", at(), log(erin))).toEqual({ ok: true, status: "Rejected" });
      const no = (await plat.approvals(drew)).find((x) => x.id === early)!; // who rejected, by the name in their profile, and nothing of it in what was asked for
      expect(no.rejectedBy).toBe((await admin.query("select person from public.profiles where id = $1", [erin])).rows[0].person); expect(no.payload).toMatchObject({ adminEmail: "new@c.example.test" }); expect(no.payload).not.toHaveProperty("rejectedBy");
      // a company with an active admin: refused the same way
      const withAdmin = await ask("other@a.example.test", A);
      expect(await plat.decideApproval({ id: erin, role: "super" }, withAdmin, true, "Approving for a company with an admin", at(), log(erin))).toEqual({ ok: false, code: 409, error: expect.stringMatching(/has an active admin/) });
      // the first admin's invitation runs out
      await admin.query("update public.invitations set created_ms = $2::bigint - 80 * 3600000, expires_ms = $2::bigint - 8 * 3600000 where tenant_id = $1", [c.id, at()]);
      expect((await plat.companies(sid)).find((x) => x.ref === "cust-c")!).toMatchObject({ pendingInvites: 0, pendingAdminInvites: 0 });
      const id = await ask("New@C.example.test ");
      // the database function: an elevated super admin only, and only for an approved request of its kind with a second person's vote
      const fn = (ctx: { tenantId: string | null; userId: string; platform?: boolean }, approval: string) => code(app.tx(ctx, (q) => q.query("select platform_reinvite_first_admin($1)", [approval])));
      expect(await fn({ tenantId: A, userId: alex }, id)).toBe("42501");                       // a company admin
      expect(await fn({ tenantId: null, userId: sid, platform: true }, id)).toBe("42501");     // support
      expect(await fn({ tenantId: null, userId: erin, platform: true }, id)).toBe("42501");    // elevated, but not approved yet
      // marked Approved without a second person's vote (the requester's own vote is refused by 0003's trigger): refused
      const unvoted = randomUUID();
      await admin.query("insert into public.approvals (id, kind, title, subject_ref, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-company-admin-invite', 'Approved with no vote', $2, 1, '{super}', $3, 'Approved', $4, $5, 'admin', $6)",
        [unvoted, c.id, erin, at(), at() + 3600_000, JSON.stringify({ companyId: c.id, adminEmail: "novote@c.example.test" })]);
      expect(await fn({ tenantId: null, userId: erin, platform: true }, unvoted)).toBe("42501");
      expect(await code(admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'My own vote here')", [unvoted, erin, at()]))).not.toBe("ok");
      expect(await plat.decideApproval({ id: erin, role: "super" }, id, true, "The customer named the new admin", at(), log(erin))).toEqual({ ok: true, status: "Approved" });
      const inv = (await admin.query("select email, role, status, approval_id, (expires_ms - created_ms)::int as ttl from public.invitations where tenant_id = $1 order by created_ms", [c.id])).rows;
      expect(inv.map((x) => [x.email, x.role, x.status])).toEqual([["first@c.example.test", "admin", "Expired"], ["new@c.example.test", "admin", "Pending"]]);
      expect([inv[1].approval_id, inv[1].ttl]).toEqual([id, 72 * 3600_000]);
      expect((await admin.query("select actor, action, target from public.audit_log where tenant_id = $1 order by chain_n", [c.id])).rows.slice(-1))
        .toEqual([{ actor: "Platform", action: "tenant.admin_invited", target: "cust-c: no active admin; new first admin invited: new@c.example.test" }]);
      expect((await admin.query("select target from public.audit_log where tenant_id is null and action = 'platform.company.admin_invited'")).rows.map((r) => r.target))
        .toEqual(["cust-c: no active admin; new first admin invited: new@c.example.test; reason: The first invitation ran out; requested by Drew Platt, approved by Erin Vale"]);
      // the platform emails its link as for a new company's first admin
      expect(await plat.adminInviteLink(drew, c.id, "c".repeat(64), at(), log(drew)("platform.company.admin_link_created", "cust-c"))).toEqual(expect.objectContaining({ email: "new@c.example.test" }));
      expect((await pdir.invitationByToken("c".repeat(64)))!.email).toBe("new@c.example.test");
      // applied once: the same approval again finds the live invitation
      expect((await app.tx({ tenantId: null, userId: erin, platform: true }, (q) => q.query<{ r: string }>("select platform_reinvite_first_admin($1) as r", [id])))[0].r).toBe("pending-invite");
      // a company that is not active
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [c.id]);
      expect((await app.tx({ tenantId: null, userId: erin, platform: true }, (q) => q.query<{ r: string }>("select platform_reinvite_first_admin($1) as r", [id])))[0].r).toBe("not-active");
      await admin.query("update public.tenants set status = 'Active' where id = $1", [c.id]);
    });

    it("GAP-078 follow-up (0032): platform_companies() keeps its columns and security and adds the open admin invitations; only an open admin invitation or one for the address stops a new first admin", async () => {
      // the function as 0006 made it, with one column added last: the same security, settings and grants (the previous release reads it by name)
      const shape = async (fn: string) => (await admin.query(`select p.prosecdef as definer, p.provolatile as volatility, p.proconfig as config, pg_get_function_result(p.oid) as result,
          (select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end order by 1), '{}') from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) as execute
        from pg_proc p where p.proname = $1 and p.pronamespace = 'public'::regnamespace`, [fn])).rows;
      expect(await shape("platform_companies")).toEqual([{ definer: true, volatility: "s", config: ["search_path=public, pg_temp"], execute: ["selvara_app"],
        result: "TABLE(id uuid, ref text, name text, status text, created_ms bigint, members bigint, admins bigint, pending_invites bigint, pending_admin_invites bigint)" }]);
      expect((await shape("platform_companies"))[0].execute).toEqual((await shape("platform_create_company"))[0].execute); // granted with it in 0006
      expect(await shape("platform_reinvite_open_invite")).toEqual([{ definer: true, volatility: "s", config: ["search_path=public, pg_temp"], execute: ["selvara_app"], result: "text" }]);
      expect(await code(app.tx({ tenantId: A, userId: alex }, (q) => q.query("select * from platform_companies()")))).toBe("42501"); // still platform staff only
      // a company with no admin: invitations of each kind, live and run out (still Pending), as the company's admins would have left them
      const D = randomUUID();
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-reinvite', 'Company R', $2)", [D, now]);
      const invite = async (email: string, role: string, live = true) => (await admin.query<{ id: string }>(
        "insert into public.invitations (tenant_id, email, role, invited_by, created_ms, expires_ms) values ($1, $2, $3, $4, $5::bigint - 72 * 3600000, $5) returning id",
        [D, email, role, alex, live ? at() + 3600_000 : at() - 3600_000])).rows[0].id;
      const row = async () => (await app.tx({ tenantId: null, userId: sid, platform: true }, (q) => q.query("select * from platform_companies() where ref = 'cust-reinvite'")))[0];
      expect(await row()).toEqual({ id: D, ref: "cust-reinvite", name: "Company R", status: "Active", created_ms: String(now), members: "0", admins: "0", pending_invites: "0", pending_admin_invites: "0" });
      await invite("emp@r.example.test", "employee"); await invite("old.emp@r.example.test", "employee", false); await invite("old.admin@r.example.test", "admin", false);
      expect(await row()).toMatchObject({ pending_invites: "1", pending_admin_invites: "0" });
      expect((await plat.companies(sid)).find((x) => x.ref === "cust-reinvite")).toMatchObject({ members: 0, admins: 0, pendingInvites: 1, pendingAdminInvites: 0 });
      // platform_reinvite_open_invite: an elevated platform super admin only
      const open = (ctx: { tenantId: string | null; userId: string; platform?: boolean }, email: string) => app.tx(ctx, async (q) => (await q.query<{ r: string | null }>("select platform_reinvite_open_invite($1, $2) as r", [D, email]))[0].r);
      expect(await code(open({ tenantId: A, userId: alex }, "x@r.example.test"))).toBe("42501");                       // a company admin
      expect(await code(open({ tenantId: null, userId: alex, platform: true }, "x@r.example.test"))).toBe("42501");    // claims the platform flag
      expect(await code(open({ tenantId: null, userId: sid, platform: true }, "x@r.example.test"))).toBe("42501");     // support
      expect(await plat.endElevation(drew, at(), log(drew)("platform.elevation.ended", "drew"))).toBe(true);
      expect(await code(open({ tenantId: null, userId: drew, platform: true }, "x@r.example.test"))).toBe("42501");    // super, not elevated
      expect(await plat.startElevation(drew, plain, at(), log(drew)("platform.elevation.started", "drew"), SESS)).toBeTruthy();
      const erinCtx = { tenantId: null, userId: erin, platform: true };
      expect(await open(erinCtx, "x@r.example.test")).toBeNull();                       // an open employee invitation for another address does not stop it
      expect(await open(erinCtx, " Emp@R.example.test ")).toBe("address-invite");       // one for the address does, whatever its role
      expect(await open(erinCtx, "old.admin@r.example.test")).toBeNull();               // invitations that ran out never count
      expect(await plat.reinviteOpenInvite(erin, D, "emp@r.example.test")).toBe("address-invite");
      expect(await plat.reinviteOpenInvite(erin, D, "boss@r.example.test")).toBeNull();
      // the approval (0031's function, then 0032's to tell which): for the employee's address it stays pending, with the vote undone
      const votes = async (aid: string) => (await admin.query("select count(*)::int as n from public.approval_votes where approval_id = $1", [aid])).rows[0].n;
      const ask = (adminEmail: string) => plat.requestApproval(drew, { kind: "platform-company-admin-invite", title: `Invite a new first admin: ${adminEmail}`, subject: D,
        payload: { companyId: D, ref: "cust-reinvite", adminEmail, reason: "The company has no admin left" }, ttlMs: 3600_000 }, at(), log(drew)("approval.platform-company-admin-invite.requested", adminEmail));
      const same = await ask("emp@r.example.test");
      expect(await plat.decideApproval({ id: erin, role: "super" }, same, true, "Approving for the employee's address", at(), log(erin))).toEqual({ ok: false, code: 409, error: REINVITE_REFUSED["address-invite"] });
      expect(await votes(same)).toBe(0);
      expect(await plat.decideApproval({ id: erin, role: "super" }, same, false, "Rejected: that address has an invitation", at(), log(erin))).toEqual({ ok: true, status: "Rejected" });
      // for another address the open employee invitation does not stop it: approved, the invitations that ran out marked Expired
      const boss = await ask("boss@r.example.test");
      expect(await plat.decideApproval({ id: erin, role: "super" }, boss, true, "The customer named the new admin", at(), log(erin))).toEqual({ ok: true, status: "Approved" });
      expect((await admin.query("select email, role, status from public.invitations where tenant_id = $1 order by email", [D])).rows.map((x) => [x.email, x.role, x.status]))
        .toEqual([["boss@r.example.test", "admin", "Pending"], ["emp@r.example.test", "employee", "Pending"], ["old.admin@r.example.test", "admin", "Expired"], ["old.emp@r.example.test", "employee", "Expired"]]);
      expect(await row()).toMatchObject({ pending_invites: "2", pending_admin_invites: "1" });
      // now an open admin invitation stops any address, its own included, and the approver reads which
      expect(await open(erinCtx, "x@r.example.test")).toBe("admin-invite");
      expect(await open(erinCtx, "emp@r.example.test")).toBe("admin-invite");
      const later = await ask("someone@r.example.test");
      expect(await plat.decideApproval({ id: erin, role: "super" }, later, true, "Approving a second first admin", at(), log(erin))).toEqual({ ok: false, code: 409, error: REINVITE_REFUSED["admin-invite"] });
      expect(await votes(later)).toBe(0);
      expect(await plat.decideApproval({ id: erin, role: "super" }, later, false, "Rejected: an admin invitation is open", at(), log(erin))).toEqual({ ok: true, status: "Rejected" });
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'tenant.admin_invited'", [D])).rows[0].n).toBe(1);
    });

    it("the platform audit log holds only platform entries and its chain verifies; the functions are not exposed to the public API roles", async () => {
      const entries = await plat.auditLog(sid, 500);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.some((x) => x.action === "tenant.created" || x.action === "tenant.suspended")).toBe(false);
      expect(entries[0].seq).toBeGreaterThan(entries[entries.length - 1].seq);
      expect(await plat.verifyAudit(sid)).toBeNull();
      expect(await code(app.tx({ tenantId: A, userId: alex }, (q) => q.query("select platform_audit_verify()")))).toBe("42501");
      const exposed = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role')) r(rolname)
        where p.proname like 'platform_%' and p.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows;
      expect(exposed).toEqual([]);
    });
  });

  describe("support access (migration 0007, src/server/support.ts)", () => {
    let sup: PgSupport; let plat: PgPlatform; let sam = ""; let kim = ""; let grant = "";
    const at = () => Date.now();
    const entry = (actorId: string, tenantId: string | null, action: string): AuditRow => ({ at: at(), actor: "Someone", actorId, tenantId, action, target: "test", cat: "Access", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
    const plain = { reason: "Customer asked for help with SSO", ticket: "SUP-77", minutes: 30 };
    const asStaff = (userId: string, tenantId: string | null) => ({ tenantId, userId, platform: true });
    beforeAll(async () => {
      sup = new PgSupport(app); plat = new PgPlatform(app); sam = randomUUID(); kim = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, 'sam@platform.example.test'), ($2, 'kim@platform.example.test')", [sam, kim]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'sam@platform.example.test', 'Sam Hayes', 'Active', $3), ($2, 'kim@platform.example.test', 'Kim Rowe', 'Active', $3)", [sam, kim, now]);
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'support', $3), ($2, 'support', $3)", [sam, kim, now]);
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null"); // from the tests above
    });

    it("without a session, the platform flag with a company in the context shows nothing of that company", async () => {
      const r = await app.tx(asStaff(drew, A), async (q) => ({ m: (await q.query("select 1 from memberships")).length, s: (await q.query("select 1 from tenant_settings")).length, a: (await q.query("select 1 from audit_log where tenant_id is not null")).length }));
      expect(r).toEqual({ m: 0, s: 0, a: 0 });
      expect(await sup.view(sam, A, "members", "198.51.100.7")).toBeNull();
      expect(await sup.open(sam, A, plain, "198.51.100.7", at(), entry(sam, null, "platform.support.started"))).toBe("no-grant");
    });

    it("only the company gives a grant (8 hours at most), and platform staff can neither give nor change one", async () => {
      expect(await code(app.tx(ctxA(), (q) => q.query("insert into support_grants (tenant_id, reason, granted_by, created_ms, expires_ms) values ($1, 'Too long a grant here', $2, $3, $4)", [A, alex, at(), at() + 9 * 3600_000])))).toBe("23514");
      expect(await code(app.tx(asStaff(sam, null), (q) => q.query("insert into support_grants (tenant_id, reason, granted_by, created_ms, expires_ms) values ($1, 'Granting myself access', $2, $3, $4)", [A, sam, at(), at() + 3600_000])))).toBe("42501");
      grant = (await sup.grant(A, alex, { reason: "Help with the SSO setup", hours: 1 }, at(), entry(alex, A, "support.grant.created")))!;
      expect(grant).toBeTruthy();
      expect(await sup.grant(A, alex, { reason: "A second one at once", hours: 1 }, at(), entry(alex, A, "support.grant.created"))).toBeNull();
      expect(await sup.grants(B, casey)).toEqual([]); // another company does not see it
      expect((await sup.liveGrants(sam)).map((g) => [g.ref, g.grantedBy])).toEqual([["cust-a", "Alex Kim"]]);
      expect(await code(app.tx(ctxB(), (q) => q.query("select * from platform_support_grants()")))).toBe("42501");
    });

    it("a support session shows that company only, read-only, and writes each view to the company's log", async () => {
      const s = await sup.open(sam, A, plain, "198.51.100.7", at(), entry(sam, null, "platform.support.started"));
      expect(typeof s === "object" && s.company.ref).toBe("cust-a");
      expect(await sup.open(sam, A, plain, "198.51.100.7", at(), entry(sam, null, "x"))).toBe("busy"); expect(await sup.ended(sam, at())).toBeNull(); expect(await sup.ended(kim, at())).toBeNull();
      expect(await plat.elevation(sam, at(), SESS)).toBeNull(); // not a platform elevation
      const m = await sup.view(sam, A, "members", "198.51.100.9");
      const names = m && m.what === "members" ? m.members.map((x) => x.name) : [];
      expect(names).toEqual(expect.arrayContaining(["Alex Kim", "Blair Ng"])); expect(names).not.toContain("Casey Ito");
      expect(await sup.view(sam, B, "members", "198.51.100.9")).toBeNull(); // another company: nothing
      expect(await sup.view(kim, A, "members", "198.51.100.9")).toBeNull(); // another staff member without a session
      expect(await app.tx(asStaff(sam, B), (q) => q.query("select 1 from memberships"))).toEqual([]);
      // read-only, whatever the query: inserts are refused, updates match nothing
      for (const sql of ["insert into memberships (tenant_id, user_id, role, status, created_ms) values ($1, '" + sam + "', 'admin', 'Active', 1)",
        "insert into support_grants (tenant_id, reason, granted_by, created_ms, expires_ms) values ($1, 'Granting myself more time', '" + sam + "', 1, 2)",
        "insert into invitations (tenant_id, email, role, invited_by, created_ms, expires_ms) values ($1, 'x@y.example.test', 'admin', '" + sam + "', 1, 2)",
        "insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id) values (1, 'x', 'x', 'x', 'Access', 'ws', 'x', $1)",
        "insert into approvals (tenant_id, kind, title, approver_roles, requested_by, created_ms, expires_ms, domain) values ($1, 'team-role', 'x', '{admin}', '" + sam + "', 1, 2, 'ws')"])
        expect(await code(app.tx(asStaff(sam, A), (q) => q.query(sql, [A])))).toBe("42501");
      for (const sql of ["update memberships set role = 'viewer' where tenant_id = $1 returning 1", "update tenant_settings set version = version + 1 where tenant_id = $1 returning 1",
        "update support_grants set expires_ms = expires_ms + 1 where tenant_id = $1 returning 1", "update invitations set status = 'Revoked' where tenant_id = $1 returning 1"])
        expect(await app.tx(asStaff(sam, A), (q) => q.query(sql, [A]))).toEqual([]);
      expect((await admin.query("select role from public.memberships where user_id = $1", [blair])).rows[0].role).toBe("owner");
      expect(await code(app.tx(asStaff(sam, A), (q) => q.query("select add_company_admin('cust-a', 'blair@a.example.test')")))).toBe("42501");
      const log = await sup.accessLog(A, alex);
      expect(log.map((x) => x.action)).toEqual(expect.arrayContaining(["support.access.started", "support.viewed"]));
      expect(log.find((x) => x.action === "support.access.started")!.actor).toBe("Sam Hayes (Selvara platform)");
      expect(await sup.close(sam, "ended by platform staff", "198.51.100.7", at(), entry(sam, null, "platform.support.ended"))).toBe(true);
      expect(await sup.view(sam, A, "members", "198.51.100.9")).toBeNull();
      expect(await sup.close(sam, "again", "198.51.100.7", at(), entry(sam, null, "x"))).toBe(false); expect(await sup.ended(sam, at())).toMatchObject({ why: "self" });
    });

    it("revoking the grant ends a live session at once; the support entries keep the company's chain intact", async () => {
      await sup.open(kim, A, plain, "198.51.100.7", at(), entry(kim, null, "platform.support.started"));
      expect(await sup.view(kim, A, "settings", "198.51.100.7")).toEqual(expect.objectContaining({ what: "settings" }));
      // the grant check stands on its own, even if the trigger that closes the sessions did not run
      await admin.query("alter table public.support_grants disable trigger support_grant_revoked");
      await admin.query("update public.support_grants set revoked_ms = $2, revoked_by = $3 where id = $1", [grant, at(), alex]);
      expect(await sup.view(kim, A, "settings", "198.51.100.7")).toBeNull();
      await admin.query("update public.support_grants set revoked_ms = null, revoked_by = null where id = $1", [grant]);
      await admin.query("alter table public.support_grants enable trigger support_grant_revoked");
      expect(await sup.view(kim, A, "settings", "198.51.100.7")).toEqual(expect.objectContaining({ what: "settings" }));
      // a company that is suspended meanwhile ended nothing itself; its members are still read, so a notice can wait for them
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [A]);
      expect(await sup.session(kim, at())).toBeNull(); expect(await sup.ended(kim, at())).toMatchObject({ why: "inactive" });
      const dir = new PgDirectory(app); expect((await dir.members(A, "", "Active")).map((m) => m.userId)).toContain(alex); expect(await dir.membership(A, alex, alex)).toBeNull();
      await admin.query("update public.tenants set status = 'Active' where id = $1", [A]); expect(await sup.ended(kim, at())).toBeNull();
      expect(await sup.revoke(A, alex, grant, at(), entry(alex, A, "support.grant.revoked"))).toBe(true);
      expect(await sup.view(kim, A, "settings", "198.51.100.7")).toBeNull();
      expect(await sup.session(kim, at())).toBeNull(); expect(await sup.ended(kim, at())).toMatchObject({ why: "company" }); // the page says that the company ended it
      expect((await admin.query("select count(*)::int as n from public.elevations where grant_id = $1 and ended_ms is null", [grant])).rows[0].n).toBe(0);
      expect(await sup.liveGrants(sam)).toEqual([]);
      expect(Number((await admin.query("select public.audit_verify($1) as bad", [A])).rows[0].bad)).toBe(2); // the tampering test above; nothing new breaks
      const exposed = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role')) r(rolname)
        where p.proname in ('platform_support_grants', 'platform_open_workspace', 'platform_close_workspace', 'support_viewed', 'support_grant_revoked')
        and p.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows;
      expect(exposed).toEqual([]);
    });
  });

  describe("workspace records (migration 0008, src/server/ws/store.ts)", () => {
    let ws: PgWsStore;
    const me = (userId: string, tenantId: string, name = "Someone", role = "admin"): Actor => ({ id: userId, name, role, tenantId, ip: "198.51.100.7" });
    beforeAll(() => { ws = new PgWsStore(app, new MemoryStore(() => Date.now())); });

    it("someone without an account (a vendor contact, a public Trust Center visitor, an API key) writes and is audited with no user id", async () => {
      const visitor: Actor = { id: "", name: "Visitor v•••@vendor.example", role: "viewer", tenantId: A, ip: "203.0.113.20" };
      await ws.tx(visitor, Date.now(), async (t) => {
        await t.insert("trust-chat", "TC-VIS-1", { q: "Do you encrypt data at rest?" });
        const rec = (await t.get<{ q: string }>("trust-chat", "TC-VIS-1"))!; await t.update("trust-chat", "TC-VIS-1", { q: rec.data.q, a: "Yes" }, rec.version);
        await t.audit("trust.question.asked", "Do you encrypt data at rest? (public page)", "Policy");
      });
      const row = (await admin.query("select updated_by from public.ws_records where tenant_id = $1 and kind = 'trust-chat' and id = 'TC-VIS-1'", [A])).rows[0];
      expect(row.updated_by).toBeNull();
      expect((await admin.query("select actor, actor_id from public.audit_log where tenant_id = $1 and action = 'trust.question.asked'", [A])).rows[0]).toEqual({ actor: "Visitor v•••@vendor.example", actor_id: null });
    });
    it("a company's records are its own; versions refuse a stale copy; ids come from a per-company counter", async () => {
      await ws.tx(me(alex, A), Date.now(), async (t) => {
        await t.insert("control", "GOV-1", { id: "GOV-1", title: "Company A control" });
        expect(await t.next("evidence", 208)).toBe(209); expect(await t.next("evidence", 208)).toBe(210);
        await t.audit("control.created", "GOV-1, Company A control");
      });
      expect(await ws.tx(me(casey, B), Date.now(), (t) => t.list("control"))).toEqual([]);
      expect(await ws.tx(me(casey, B), Date.now(), (t) => t.next("evidence", 208))).toBe(209); // B's own sequence
      expect(await app.tx(ctxB(), (q) => q.query("select * from ws_records where tenant_id = $1", [A]))).toEqual([]);
      expect(await code(app.tx(ctxB(), (q) => q.query("insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'control', 'X-1', '{}', 1, 1)", [A])))).toBe("42501");
      await expect(ws.tx(me(alex, A), Date.now(), (t) => t.update("control", "GOV-1", { id: "GOV-1", title: "stale" }, 7))).rejects.toBeInstanceOf(WsConflict);
      await expect(ws.tx(me(alex, A), Date.now(), (t) => t.insert("control", "GOV-1", {}))).rejects.toBeInstanceOf(WsConflict);
      await ws.tx(me(alex, A), Date.now(), async (t) => { const r = (await t.get<{ title: string }>("control", "GOV-1"))!; await t.update("control", "GOV-1", { ...r.data, title: "Renamed" }, r.version); });
      expect((await ws.tx(me(blair, A), Date.now(), (t) => t.get<{ title: string }>("control", "GOV-1")))!.data.title).toBe("Renamed");
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'control.created'", [A])).rows[0].n).toBe(1);
      // a failed unit of work leaves nothing behind, audit entry included
      await expect(ws.tx(me(alex, A), Date.now(), async (t) => { await t.insert("control", "GOV-2", {}); await t.audit("control.created", "GOV-2"); throw new WsRefused("no"); })).rejects.toBeInstanceOf(WsRefused);
      expect(await ws.tx(me(alex, A), Date.now(), (t) => t.get("control", "GOV-2"))).toBeNull();
    });
    it("records are never deleted or moved: removal keeps the row, the guard refuses rewrites", async () => {
      expect(await code(app.tx(ctxA(), (q) => q.query("delete from ws_records where tenant_id = $1", [A])))).toBe("42501");
      expect(await code(app.tx(ctxA(), (q) => q.query("update ws_records set id = 'GOV-9', version = version + 1 where tenant_id = $1 and id = 'GOV-1'", [A])))).toBe("42501");
      expect(await code(app.tx(ctxA(), (q) => q.query("update ws_records set data = '{}' where tenant_id = $1 and id = 'GOV-1'", [A])))).toBe("40001"); // version must move on
      await ws.tx(me(alex, A), Date.now(), async (t) => { const r = (await t.get("control", "GOV-1"))!; await t.remove("control", "GOV-1", r.version); });
      expect(await ws.tx(me(alex, A), Date.now(), (t) => t.get("control", "GOV-1"))).toBeNull();
      expect((await admin.query("select deleted_ms from public.ws_records where tenant_id = $1 and id = 'GOV-1'", [A])).rows[0].deleted_ms).not.toBeNull();
      expect(await code(app.tx(ctxA(), (q) => q.query("update ws_records set data = '{}', version = version + 1 where tenant_id = $1 and id = 'GOV-1'", [A])))).toBe("42501");
    });
    it("module requests use the approvals engine: the database refuses a self-vote, and Team never sees them", async () => {
      const ap = await ws.tx(me(alex, A, "Alex Kim"), Date.now(), (t) => t.request({ kind: "control.exception", title: "Exception for GOV-3", subject: "GOV-3", payload: {}, needs: 1, approverRoles: ["admin", "owner"], forbid: [blair], ttlMs: 3600_000 }));
      await expect(ws.tx(me(alex, A), Date.now(), (t) => t.vote(ap.id, "Approving my own request"))).rejects.toBeInstanceOf(WsRefused);
      await expect(ws.tx(me(blair, A, "Blair Ng", "owner"), Date.now(), (t) => t.vote(ap.id, "I am the control owner"))).rejects.toBeInstanceOf(WsRefused);
      expect((await new PgDirectory(app).approvals(A, alex)).some((x) => x.id === ap.id)).toBe(false);
      expect((await ws.tx(me(casey, B), Date.now(), (t) => t.approvals(["control.exception"])))).toEqual([]);
      expect(await ws.tx(me(casey, B), Date.now(), (t) => t.approval(ap.id, ["control.exception"]))).toBeNull();
    });
    it("the company audit log (migration 0009): a company admin reads and verifies only their own chain; other roles cannot verify", async () => {
      await ws.tx(me(casey, B, "Casey B"), Date.now(), (t) => t.audit("audit.created", "AUD-01 Company B engagement", "Audit"));
      const page = await ws.tx(me(casey, B), Date.now(), (t) => t.auditPage(null, 50));
      expect(page[0]).toMatchObject({ action: "audit.created", cat: "Audit", v: 3, piiHash: expect.stringMatching(/^[0-9a-f]{64}$/) }); expect(page[0].hash).toMatch(/^[0-9a-f]{64}$/);
      expect(page.every((e) => !/Company A/.test(e.target))).toBe(true);
      expect(await ws.tx(me(casey, B), Date.now(), (t) => t.auditVerify())).toBeNull();
      expect(await ws.tx(me(alex, A), Date.now(), (t) => t.auditVerify())).toBe(2); // the tampering test above, A's own chain only
      expect(await code(ws.tx(me(blair, A, "Blair", "owner"), Date.now(), (t) => t.auditVerify()))).toBe("42501"); // owners are not admins
    });
    it("a period of the company audit log (GAP-071): only entries made in it, newest first, of the session's company only", async () => {
      const t0 = now - 10 * 86_400_000; const DAY = 86_400_000; const morgan = me(casey, B, "Morgan B", "auditor"); // the role is the app's; the database sees the company
      for (const [at, target] of [[t0 - 1, "AUD-01: before the period"], [t0, "AUD-01: in the period"], [t0 + 1000, "AUD-01: also in the period"], [t0 + DAY, "AUD-01: after the period"]] as [number, string][])
        await ws.tx(me(casey, B, "Casey B"), at, (t) => t.audit("audit.pbc.added", target, "Audit"));
      await ws.tx(me(alex, A, "Alex Kim"), t0 + 500, (t) => t.audit("audit.pbc.added", "AUD-01: Company A, inside the same hours", "Audit"));
      const page = await ws.tx(morgan, now, (t) => t.auditPeriod(t0, t0 + DAY, null, 50));
      expect(page.map((e) => e.target)).toEqual(["AUD-01: also in the period", "AUD-01: in the period"]); // the end is excluded, the start included
      expect(page[0].chainN).toBeGreaterThan(page[1].chainN); expect(page[0]).toMatchObject({ v: 3, cat: "Audit" }); expect(page[0].hash).toMatch(/^[0-9a-f]{64}$/);
      expect((await ws.tx(morgan, now, (t) => t.auditPeriod(t0, t0 + DAY, page[0].chainN, 50))).map((e) => e.target)).toEqual(["AUD-01: in the period"]);
      expect(await ws.tx(morgan, now, (t) => t.auditPeriod(t0, t0 + DAY, null, 1))).toHaveLength(1);
      expect((await ws.tx(me(alex, A), now, (t) => t.auditPeriod(t0, t0 + DAY, null, 50))).map((e) => e.target)).toEqual(["AUD-01: Company A, inside the same hours"]);
    });
    it("a request about a contractor (a non-uuid id) is stored: only member ids go into the uuid forbid list", async () => {
      const ap = await ws.tx(me(alex, A, "Alex Kim"), Date.now(), (t) => t.request({ kind: "offboard", title: "Offboard Grace Lin", subject: "Grace Lin", payload: { personId: "PP-1" }, needs: 1, approverRoles: ["admin", "owner"], forbid: ["PP-1", blair], ttlMs: 3600_000 }));
      expect(ap.forbid).toEqual([blair]);
    });
    it("platform staff never write workspace records, and never read them, even in a support session (GAP-015, 0031)", async () => {
      expect(await app.tx({ tenantId: A, userId: drew, platform: true }, (q) => q.query("select id from ws_records"))).toEqual([]);
      expect(await code(app.tx({ tenantId: A, userId: drew, platform: true }, (q) => q.query("insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'control', 'P-1', '{}', 1, 1)", [A])))).toBe("42501");
      expect(await code(app.tx({ tenantId: A, userId: drew, platform: true }, (q) => q.query("insert into ws_counters (tenant_id, kind, n) values ($1, 'x', 1)", [A])))).toBe("42501");      // inside a live support session (the customer's grant): the records are neither read nor written
      const wes = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, 'wes@platform.example.test')", [wes]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'wes@platform.example.test', 'Wes Lane', 'Active', $2)", [wes, now]);
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'support', $2)", [wes, now]);
      const sup = new PgSupport(app); const at = Date.now(); const log = (actorId: string, tenantId: string | null): AuditRow => ({ at, actor: "x", actorId, tenantId, action: "x", target: "x", cat: "Access", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
      await sup.grant(A, alex, { reason: "Help with the controls register", hours: 1 }, at, log(alex, A));
      expect(typeof (await sup.open(wes, A, { reason: "Customer asked about controls", ticket: "SUP-9", minutes: 10 }, "198.51.100.7", at, log(wes, null)))).toBe("object");
      await ws.tx(me(alex, A), Date.now(), (t) => t.insert("control", "SUP-1", { id: "SUP-1" }));
      expect(await app.tx({ tenantId: A, userId: wes, platform: true }, (q) => q.query("select id from ws_records where id = 'SUP-1'"))).toEqual([]);
      expect(await app.tx({ tenantId: A, userId: wes, platform: true }, (q) => q.query("select kind from ws_counters where tenant_id = $1", [A]))).toEqual([]);
      expect((await app.tx({ tenantId: A, userId: wes, platform: true }, (q) => q.query("select user_id from memberships where tenant_id = $1", [A]))).length).toBeGreaterThan(0); // what support does read
      expect((await app.tx(ctxA(), (q) => q.query("select id from ws_records where id = 'SUP-1'"))).length).toBe(1); // the company itself, as before
      for (const sql of ["insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'control', 'P-2', '{}', 1, 1)", "insert into ws_counters (tenant_id, kind, n) values ($1, 'y', 1)"])
        expect(await code(app.tx({ tenantId: A, userId: wes, platform: true }, (q) => q.query(sql, [A])))).toBe("42501");
      expect(await app.tx({ tenantId: A, userId: wes, platform: true }, (q) => q.query("update ws_records set data = '{}', version = version + 1 where tenant_id = $1 returning id", [A]))).toEqual([]);
      await sup.close(wes, "done", "198.51.100.7", Date.now(), log(wes, null));
    });
  });

  describe("offboarding in the directory (production programme group 2)", () => {
    it("removes an active member, never the last admin, and only in the actor's company", async () => {
      const dir = new PgDirectory(app); const e = (action: string): AuditRow => ({ at: Date.now(), actor: "Someone", actorId: alex, tenantId: A, action, target: "x", cat: "Access", space: "ws", ip: "198.51.100.7" });
      const lone = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, 'lone@b.example.test')", [lone]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'lone@b.example.test', 'Lone Admin', 'Active', $2)", [lone, now]);
      const C = randomUUID(); await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-off', 'Company Off', $2)", [C, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [C, lone, now]);
      expect(await dir.removeMember(C, lone, lone, "test", Date.now(), { ...e("member.removed"), tenantId: C, actorId: lone })).toBe("last-admin");
      expect(await dir.removeMember(A, alex, lone, "not here", Date.now(), e("member.removed"))).toBe("not-active"); // another company's member
      const temp = randomUUID();
      await admin.query("insert into auth.users (id, email) values ($1, 'temp@a.example.test')", [temp]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'temp@a.example.test', 'Temp Person', 'Active', $2)", [temp, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Active', $3)", [A, temp, now]);
      expect(await dir.removeMember(A, alex, temp, "Leaver", Date.now(), e("member.removed"))).toBe("ok");
      expect((await admin.query("select status, reason from public.memberships where tenant_id = $1 and user_id = $2", [A, temp])).rows[0]).toEqual({ status: "Removed", reason: "Leaver" });
      expect(await dir.membership(A, temp)).toEqual(expect.objectContaining({ status: "Removed" }));
    });
    it("BP-028: suspends an active member, never the owner or the last admin, only in the actor's company; only resuming ends it", async () => {
      const dir = new PgDirectory(app); const e = (action: string): AuditRow => ({ at: Date.now(), actor: "Someone", actorId: alex, tenantId: A, action, target: "x", cat: "Access", space: "ws", ip: "198.51.100.7" });
      const add = async (tenant: string, name: string, role: string) => {
        const id = randomUUID(); await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@a.example.test`]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, `${id}@a.example.test`, name, now]);
        await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, $3, 'Active', $4)", [tenant, id, role, now]); return id;
      };
      const S = randomUUID(); await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-sus', 'Company Sus', $2)", [S, now]);
      const owner = await add(S, "Owner Person", "admin"); const other = await add(S, "Other Admin", "admin"); const pat = await add(S, "Pat Member", "analyst"); // 0034: the first admin is the owner
      const eS = (action: string): AuditRow => ({ ...e(action), tenantId: S, actorId: owner });
      expect(await dir.suspendMember(S, other, owner, "Checking sign-ins", now, eS("member.suspended"))).toBe("owner");
      expect(await dir.suspendMember(A, alex, pat, "Checking sign-ins", now, e("member.suspended"))).toBe("not-active"); // another company's member
      expect(await dir.suspendMember(S, owner, pat, "Checking sign-ins", now, eS("member.suspended"))).toBe("ok");
      expect(await dir.membership(S, pat)).toEqual(expect.objectContaining({ status: "Suspended" }));
      expect((await dir.members(S, owner)).find((m) => m.userId === pat)).toMatchObject({ status: "Suspended", reason: "Checking sign-ins" });
      expect(await dir.suspendMember(S, owner, pat, "Again", now, eS("member.suspended"))).toBe("not-active");
      expect(await dir.provisionMember(S, pat, now, eS("scim.user.created"))).toBe("already"); // the identity provider does not end it
      expect(await dir.membership(S, pat)).toEqual(expect.objectContaining({ status: "Suspended" }));
      expect(await dir.resumeMember(S, owner, pat, "analyst", now, eS("member.resumed"))).toBe(true);
      expect(await dir.resumeMember(S, owner, pat, "analyst", now, eS("member.resumed"))).toBe(false);
      expect((await admin.query("select status, role from public.memberships where tenant_id = $1 and user_id = $2", [S, pat])).rows[0]).toEqual({ status: "Active", role: "analyst" });
      expect(await dir.suspendMember(S, owner, other, "Checking sign-ins", now, eS("member.suspended"))).toBe("ok");
      expect(await dir.suspendMember(S, other, owner, "Checking sign-ins", now, eS("member.suspended"))).toBe("owner"); // the only admin left is the owner
      expect(await dir.suspendMember(S, owner, pat, "Checking sign-ins", now, eS("member.suspended"))).toBe("ok");
      expect(await dir.removeMember(S, owner, pat, "Leaver", now, eS("member.removed"))).toBe("ok"); // a suspended person can still be offboarded
    });
  });

  describe("platform records: billing and rates (migration 0010, src/server/platstore.ts)", () => {
    let ps: PgPlatStore; let ivy = ""; let pat = "";
    beforeAll(async () => {
      ps = new PgPlatStore(app); ivy = randomUUID(); pat = randomUUID();
      for (const [id, email, name] of [[ivy, "ivy@platform.example.test", "Ivy Rowe"], [pat, "pat@platform.example.test", "Pat Lane"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'support', $3)", [ivy, pat, now]);
    });
    const ins = (ctx: Parameters<Db["tx"]>[0], kind: string, id: string, tenant: string | null) => code(app.tx(ctx, (q) => q.query("insert into platform_records (kind, id, tenant_id, data, created_ms, updated_ms) values ($1, $2, $3, '{}', $4, $4)", [kind, id, tenant, now])));

    it("only an elevated super admin (or the verified webhook, for payments) writes; a company reads only its own rows", async () => {
      expect(await ins({ tenantId: null, userId: ivy, platform: true }, "billing-account", "x1", A)).toBe("42501"); // super, not elevated
      expect(await ins({ tenantId: null, userId: pat, platform: true }, "billing-account", "x1", A)).toBe("42501"); // support
      expect(await ins(ctxA(), "billing-account", "x1", A)).toBe("42501"); // a company admin, directly
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Billing run for the month', 'FIN-1', $2, $3)", [ivy, Date.now() - 1000, Date.now() + 1800_000]);
      await ps.tx({ id: ivy, name: "Ivy Rowe", ip: "198.51.100.7" }, Date.now(), async (t) => {
        await t.insert("billing-account", A, A, { plan: "Starter" }); await t.insert("billing-invoice", "INV-T-1", A, { total: 100 }); await t.insert("billing-price", "current", null, { plans: {} });
        expect(await t.next("invoice-2026", 0)).toBe(1);
        await t.audit("invoice.issued", "INV-T-1 test", "Billing", A); // also into Company A's own log, as "Platform"
      });
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'invoice.issued' and actor = 'Platform'", [A])).rows[0].n).toBe(1);
      expect(await ps.company(A, alex, Date.now(), (v) => v.list("billing-invoice"))).toHaveLength(1);
      expect(await ps.company(B, casey, Date.now(), (v) => v.list("billing-invoice"))).toEqual([]);
      expect(await ps.company(B, casey, Date.now(), (v) => v.prices())).toEqual({ plans: {} }); // the price list is the same for everyone
      // platform staff who may not write (support) read the real records: a read-only unit of work reads without a row lock, which under
      // row level security would also apply the write policy and hide them
      expect((await ps.tx({ id: pat, name: "Pat Lane", ip: "198.51.100.8" }, Date.now(), (t) => t.get("billing-price", "current"), { read: true }))?.data).toEqual({ plans: {} });
      expect(await ps.tx({ id: pat, name: "Pat Lane", ip: "198.51.100.8" }, Date.now(), (t) => t.get("billing-price", "current"))).toBeNull(); // a locking read: hidden
      // the webhook flag: only payments and provider events, only with the platform flag
      expect(await ins({ tenantId: null, userId: null, platform: true, system: "billing-webhook" }, "billing-entry", "E-T-1", A)).toBe("ok");
      expect(await ins({ tenantId: null, userId: null, platform: true, system: "billing-webhook" }, "billing-rate", "XX", null)).toBe("42501");
      expect(await ins({ tenantId: null, userId: null, system: "billing-webhook" }, "billing-entry", "E-T-2", A)).toBe("42501");
      // a company's own billing request: its admins only, its own company only, fixed kinds
      expect(await code(ps.company(A, alex, Date.now(), (v) => v.request("billing-plan-request", "PR-T-1", { plan: "Enterprise" })))).toBe("ok");
      expect(await code(ps.company(A, blair, Date.now(), (v) => v.request("billing-plan-request", "PR-T-2", { plan: "Enterprise" })))).toBe("42501"); // owner, not admin
      expect((await admin.query("select tenant_id from public.platform_records where kind = 'billing-plan-request' and id = 'PR-T-1'")).rows[0].tenant_id).toBe(A);
      // records keep their company and versions increase by one
      expect(await code(ps.tx({ id: ivy, name: "Ivy Rowe", ip: "198.51.100.7" }, Date.now(), (t) => t.update("billing-invoice", "INV-T-1", { total: 1 }, 7)))).toMatch(/WsConflict|Someone changed/);
      // the company list for MFA resets is for platform staff only
      expect(await code(app.tx(ctxA(), (q) => q.query("select * from platform_company_admins()")))).toBe("42501");
      expect((await app.tx({ tenantId: null, userId: pat, platform: true }, (q) => q.query("select * from platform_company_admins()"))).some((x) => x.user_id === alex)).toBe(true);
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null and user_id = $1", [ivy]);
    });
  });

  describe("Help centre questions (0011)", () => {
    it("the asker sees only their own questions, staff see all and answer, and nothing is changed or deleted that should not be", async () => {
      const desk = new PgHelpDesk(app); const at = Date.now();
      const e = (actorId: string, tenantId: string | null) => (ref: string): AuditRow => ({ at, actor: "x", actorId, tenantId, action: "help.test", target: ref, cat: "Access", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
      const q = await desk.ask(A, alex, { company: "Company A", asker: "Alex Kim", topic: "risk", subject: "How do I score a risk?", body: "Is likelihood 1 to 5?" }, at, e(alex, A));
      expect(q).toMatchObject({ status: "Open", asker: "Alex Kim", messages: [{ by: "Alex Kim", staff: false, text: "Is likelihood 1 to 5?" }] });
      // a colleague and another company see nothing; a colleague cannot add to it or close it
      expect(await desk.mine(A, blair)).toEqual([]);
      expect(await app.tx(ctxA(blair), (q2) => q2.query("select id from support_questions"))).toEqual([]);
      expect(await app.tx(ctxB(), (q2) => q2.query("select id from support_messages"))).toEqual([]);
      expect(await desk.followUp(A, blair, "Blair Ng", q.id, "me too", at, e(blair, A))).toBeNull();
      // nobody asks on someone else's behalf or in another company, and staff cannot ask
      expect(await code(app.tx(ctxA(), (q2) => q2.query("insert into support_questions (tenant_id, asker_id, asker_name, company_name, topic, subject, created_ms, updated_ms) values ($1, $2, 'Blair Ng', 'Company A', 'risk', 'Pretending to be Blair', $3, $3)", [A, blair, at])))).toBe("42501");
      expect(await code(app.tx(ctxA(), (q2) => q2.query("insert into support_questions (tenant_id, asker_id, asker_name, company_name, topic, subject, created_ms, updated_ms) values ($1, $2, 'Alex Kim', 'Company B', 'risk', 'Asking in another company', $3, $3)", [B, alex, at])))).toBe("42501");
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q2) => q2.query("insert into support_questions (tenant_id, asker_id, asker_name, company_name, topic, subject, created_ms, updated_ms) values ($1, $2, 'Drew Platt', 'Company A', 'risk', 'Staff asking a question', $3, $3)", [A, drew, at])))).toBe("42501");
      // the asker cannot mark their own question answered, nor post as staff
      expect(await code(app.tx(ctxA(), (q2) => q2.query("update support_questions set status = 'Answered' where id = $1", [q.id])))).toBe("42501");
      expect(await code(app.tx(ctxA(), (q2) => q2.query("insert into support_messages (question_id, author_id, author_name, staff, body, at_ms) values ($1, $2, 'Alex Kim', true, 'Official answer', $3)", [q.id, alex, at])))).toBe("42501");
      // platform staff see it (with the flag only) and answer it
      expect((await desk.inbox(drew, 1)).questions.map((x) => x.id)).toContain(q.id);
      expect(await app.tx({ tenantId: null, userId: drew }, (q2) => q2.query("select id from support_questions"))).toEqual([]);
      expect(await desk.answer(drew, "Drew Platt", q.id, "Yes, 1 to 5.", at - 1, at + 1, e(drew, null))).toBe("unseen"); // the question came after what they read
      expect(await desk.setStatus(drew, q.id, "Closed", at - 1, at + 1, e(drew, null))).toBe("unseen");
      expect(await desk.answer(drew, "Drew Platt", q.id, "Yes, 1 to 5.", at, at + 1, e(drew, null))).toMatchObject({ status: "Answered", messages: [{ staff: false }, { staff: true, byId: drew }] });
      // the subject and who asked never change; messages are never changed or deleted; questions are never deleted
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q2) => q2.query("update support_questions set subject = 'Changed by staff' where id = $1", [q.id])))).toBe("42501");
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q2) => q2.query("update support_messages set body = 'rewritten' where question_id = $1", [q.id])))).toBe("42501");
      expect(await code(app.tx(ctxA(), (q2) => q2.query("delete from support_questions where id = $1", [q.id])))).toBe("42501");
      // the asker follows up and closes; then cannot write to it
      expect((await desk.followUp(A, alex, "Alex Kim", q.id, "Thanks!", at + 2, e(alex, A)))?.status).toBe("Open");
      expect((await desk.closeMine(A, alex, q.id, at + 3, e(alex, A)))?.status).toBe("Closed");
      expect(await code(app.tx(ctxA(), (q2) => q2.query("insert into support_messages (question_id, author_id, author_name, staff, body, at_ms) values ($1, $2, 'Alex Kim', false, 'After closing', $3)", [q.id, alex, at + 4])))).toBe("42501");
      expect((await desk.mine(A, alex))[0].messages.length).toBe(3);
      expect(await desk.setStatus(drew, q.id, "Closed", at, at + 5, e(drew, null))).toBeNull(); // closed already, whatever was read
      const rest = (await desk.inbox(drew, 1)).questions; expect(rest.map((x) => x.id)).toContain(q.id);
    });
  });

  describe("CSP violation reports (0012)", () => {
    it("anyone adds only through csp_report_add, which counts and caps; only platform staff read; nobody writes the table directly", async () => {
      const csp = new PgCspReports(app); const at = Date.now();
      const e = { directive: "script-src-elem", blocked: "inline", page: "/ws/overview", source: "/_next/static/chunks/app.js", line: 3 };
      expect(await csp.add(e, at)).toBe("stored");
      expect(await csp.add(e, at + 1)).toBe("counted");
      // read: platform staff with the flag only; not a company member, not staff without the flag, not anonymous
      expect(await csp.list(drew)).toMatchObject([{ ...e, hits: 2, firstAt: at, lastAt: at + 1 }]);
      expect(await app.tx(ctxA(), (q) => q.query("select id from csp_reports"))).toEqual([]);
      expect(await app.tx({ tenantId: null, userId: drew }, (q) => q.query("select id from csp_reports"))).toEqual([]);
      expect(await app.tx({ tenantId: null, userId: null }, (q) => q.query("select id from csp_reports"))).toEqual([]);
      // no direct insert, update or delete, for anyone
      expect(await code(app.tx({ tenantId: null, userId: null }, (q) => q.query("insert into csp_reports (directive, blocked, page, source, line, first_ms, last_ms) values ('img-src', 'data', '/', '', 0, $1, $1)", [at])))).toBe("42501");
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query("update csp_reports set hits = 0")))).toBe("42501");
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query("delete from csp_reports")))).toBe("42501");
      // the checks hold even through the function: a malformed directive or page is refused
      expect(await code(csp.add({ ...e, directive: "Script Src" }, at))).not.toBe("ok");
      expect(await code(csp.add({ ...e, page: "https://elsewhere.example.test/" }, at))).not.toBe("ok");
      // rows not seen for 30 days are removed on the next report
      await csp.add({ ...e, line: 4 }, at + 31 * 86_400_000);
      expect((await csp.list(drew)).map((r) => r.line)).toEqual([4]);
      await admin.query("delete from public.csp_reports");
    });
  });

  describe("company email domains for requests to join (0013)", () => {
    it("joinPolicy reads the list and name by company id alone; only that company's context writes it; the database checks the list", async () => {
      const dir = new PgDirectory(app);
      const entry = (tenantId: string, actorId: string, action: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId, action, target: "target", cat: "Access", space: "ws", ip: "198.51.100.7" });
      expect(await dir.joinPolicy(A)).toMatchObject({ domains: [] });
      await dir.setJoinDomains(A, alex, ["acme.example", "mail.acme.example"], now, entry(A, alex, "team.join_domains.changed"));
      const pol = await dir.joinPolicy(A);
      expect(pol.domains).toEqual(["acme.example", "mail.acme.example"]); expect(pol.company.length).toBeGreaterThan(0);
      expect((await dir.joinPolicy(B)).domains).toEqual([]); // the other company's list is its own
      // another company's context can neither read nor change it
      expect(await app.tx(ctxA(), (q) => q.query("select join_domains from tenant_settings where tenant_id = $1", [B]))).toEqual([]);
      expect(await app.tx(ctxA(), (q) => q.query("update tenant_settings set join_domains = '{x.example}' where tenant_id = $1 returning 1", [B]))).toEqual([]);
      // the check constraint refuses what is not a lower-case domain, and more than 20
      for (const bad of [["Acme.example"], ["acme"], ["*.acme.example"], ["acme.example,evil.example"], Array.from({ length: 21 }, (_, i) => `d${i}.example`)])
        expect(await code(admin.query("update public.tenant_settings set join_domains = $2 where tenant_id = $1", [A, bad]))).toMatch(/check constraint/);
      await admin.query("update public.tenant_settings set join_domains = '{}' where tenant_id = $1", [A]);
    });
  });

  describe("audit entries that can be erased without breaking the chain (0014)", () => {
    const put = (action: string, actor: string, actorId: string, target: string) => app.tx(ctxA(), (q) => q.query(
      "insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, $2, $3, $4, 'Access', 'ws', '198.51.100.9', $5, $6) returning seq",
      [now, actor, action, target, A, actorId]));
    const verifyA = async () => (await admin.query("select public.audit_verify($1) as bad", [A])).rows[0].bad;
    const elevate = async () => {
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Erasure test elevation', 'OPS-14', $2, $3)", [drew, Date.now(), Date.now() + 3600_000]);
    };
    it("new entries are salted (version 2 from 0014, version 3 from 0024), and the chain verifies (older version 1 entries too)", async () => {
      // repair the chain the tamper test above broke on purpose, so this scope can be verified again
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      await admin.query("delete from public.audit_log where tenant_id = $1", [A]); await admin.query("delete from public.audit_chain where scope = $1", [A]);
      await admin.query("alter table public.audit_log enable trigger audit_log_no_change");
      // a version 1 entry as 0003 wrote it (the new trigger is set aside for this one row)
      await admin.query("alter table public.audit_log disable trigger audit_log_chain");
      const h1 = (await admin.query(`select encode(sha256(convert_to(concat_ws(chr(31), $1::text, '1', repeat('0', 64), $2::text, $3::text, 'Old Actor', 'old.action', 'old target', 'Access', 'ws', '198.51.100.1', '', ''), 'UTF8')), 'hex') as h`, [A, String(now), alex])).rows[0].h;
      await admin.query("insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id, chain_n, prev_hash, hash) values ($1, 'Old Actor', 'old.action', 'old target', 'Access', 'ws', '198.51.100.1', $2, $3, 1, repeat('0', 64), $4)", [now, A, alex, h1]);
      await admin.query("insert into public.audit_chain (scope, n, last_hash) values ($1, 1, $2)", [A, h1]);
      await admin.query("alter table public.audit_log enable trigger audit_log_chain");
      await put("member.role.changed", "Alex Kim", alex, "Blair Ng <blair@a.example.test>: viewer → owner");
      await put("evidence.added", "Blair Ng", blair, "Access review Q3");
      const rows = (await admin.query("select chain_n, hash_v, pii_salt is not null as salted, pii_hash from public.audit_log where tenant_id = $1 order by chain_n", [A])).rows;
      expect(rows.map((r) => [Number(r.chain_n), r.hash_v, r.salted])).toEqual([[1, 1, false], [2, 3, true], [3, 3, true]]);
      expect(await verifyA()).toBeNull();
    });
    it("a changed personal field is detected through the salted hash; nothing else may change an entry", async () => {
      await expect(admin.query("update public.audit_log set actor = 'Someone Else' where tenant_id = $1 and chain_n = 2", [A])).rejects.toThrow(/append-only/);
      // even inside a redaction context, only the personal fields may change, and only while dropping the salt
      for (const sql of ["update public.audit_log set action = 'edited', pii_salt = null, redacted_ms = 1 where tenant_id = $1 and chain_n = 2",
        "update public.audit_log set actor = 'Edited' where tenant_id = $1 and chain_n = 2"]) { // another column; the salt kept
        await admin.query("begin"); await admin.query("select set_config('app.audit_redact', 'on', true)");
        await expect(admin.query(sql, [A])).rejects.toThrow(/append-only/);
        await admin.query("rollback");
      }
      // a database administrator who goes around the trigger is caught by the salted hash
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      await admin.query("update public.audit_log set target = 'Blair Ng: viewer → admin' where tenant_id = $1 and chain_n = 2", [A]);
      expect(Number(await verifyA())).toBe(2);
      await admin.query("update public.audit_log set target = 'Blair Ng <blair@a.example.test>: viewer → owner' where tenant_id = $1 and chain_n = 2", [A]);
      await admin.query("alter table public.audit_log enable trigger audit_log_no_change");
      expect(await verifyA()).toBeNull();
    });
    it("audit_redact_person: elevated super admins only; replaces the person, drops the salt; the chain still verifies", async () => {
      const call = (ctx: { tenantId: string | null; userId: string; platform?: boolean }) => app.tx(ctx, (q) => q.query<{ n: number }>(
        "select public.audit_redact_person($1, $2, $3, $4) as n", [blair, ["Blair Ng"], ["blair@a.example.test"], "Former member · M-1a2b3c"]));
      expect(await code(call(ctxA()))).toBe("42501");                                        // a company admin
      expect(await code(call({ tenantId: null, userId: drew, platform: true }))).toBe("42501"); // super admin, not elevated
      await elevate();
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query("select public.audit_redact_person($1, '{}', '{}', 'Blair')", [blair])))).not.toBe("ok"); // pseudonym format
      const r = await call({ tenantId: null, userId: drew, platform: true });
      expect(Number(r[0].n)).toBe(2); // the entry Blair made, and the one that names Blair
      const rows = (await admin.query("select chain_n, actor, target, ip, pii_salt is null as shredded, redacted_ms is not null as redacted from public.audit_log where tenant_id = $1 order by chain_n", [A])).rows;
      expect(rows[1]).toMatchObject({ actor: "Alex Kim", target: "Former member · M-1a2b3c <[erased address]>: viewer → owner", ip: "198.51.100.9", shredded: true, redacted: true });
      expect(rows[2]).toMatchObject({ actor: "Former member · M-1a2b3c", target: "Access review Q3", ip: "", shredded: true, redacted: true });
      expect(rows[0]).toMatchObject({ actor: "Old Actor", shredded: true, redacted: false }); // version 1: never touched
      expect(JSON.stringify(rows)).not.toMatch(/Blair|blair@/);
      expect(await verifyA()).toBeNull();
      // a redacted entry cannot be redacted again or changed further
      expect(Number((await call({ tenantId: null, userId: drew, platform: true }))[0].n)).toBe(0);
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
    });
    it("GAP-070 (0031): only whole words, only in the person's own companies and the platform's log; each log lists its redacted entries", async () => {
      const ivo = randomUUID(); const pseudo = "Former member · M-0a1b2c3d";
      await admin.query("insert into auth.users (id, email) values ($1, 'ivo.bell@a.example.test')", [ivo]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'ivo.bell@a.example.test', 'Ivo Bell', 'Active', $2)", [ivo, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Removed', $3)", [A, ivo, now]);
      const ins = (ctx: { tenantId: string | null; userId: string; platform?: boolean }, tenant: string | null, actor: string, actorId: string, target: string) => app.tx(ctx, (q) => q.query<{ seq: string }>(
        "insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, $2, 'test.entry', $3, 'Access', $4, '198.51.100.9', $5, $6) returning seq", [now, actor, target, tenant ? "ws" : "admin", tenant, actorId]));
      const own = (await ins(ctxA(), A, "Ivo Bell", ivo, "Badge export"))[0].seq;
      const named = (await ins(ctxA(), A, "Alex Kim", alex, "Ivo Bell <ivo.bell@a.example.test>: employee → owner"))[0].seq;
      const longer = (await ins(ctxA(), A, "Alex Kim", alex, "Ivo Bellamy joined; mail ivo.bell@a.example.test.uk"))[0].seq; // a longer name and a longer address
      const other = (await ins(ctxB(), B, "Casey Ito", casey, "Ivo Bell from the supplier called"))[0].seq;               // a company Ivo never belonged to
      const plat = (await ins({ tenantId: null, userId: drew, platform: true }, null, "Drew Platt", drew, "MFA reset for Ivo Bell (ticket OPS-77)"))[0].seq;
      await elevate();
      const r = await app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query<{ n: number }>("select public.audit_redact_person($1, $2, $3, $4) as n", [ivo, ["Ivo Bell"], ["ivo.bell@a.example.test"], pseudo]));
      expect(Number(r[0].n)).toBe(3);
      const row = async (seq: string) => (await admin.query("select tenant_id, chain_n, actor, target, ip, pii_salt is null as shredded from public.audit_log where seq = $1", [seq])).rows[0];
      expect(await row(own)).toMatchObject({ actor: pseudo, target: "Badge export", ip: "", shredded: true });
      expect(await row(named)).toMatchObject({ actor: "Alex Kim", target: `${pseudo} <[erased address]>: employee → owner`, shredded: true });
      expect(await row(longer)).toMatchObject({ target: "Ivo Bellamy joined; mail ivo.bell@a.example.test.uk", shredded: false });
      expect(await row(other)).toMatchObject({ target: "Ivo Bell from the supplier called", shredded: false });
      expect(await row(plat)).toMatchObject({ target: `MFA reset for ${pseudo} (ticket OPS-77)`, shredded: true });
      const listed = async (scope: string | null) => (await admin.query("select actor, actor_id, target from public.audit_log where action = 'privacy.audit.redacted' and tenant_id is not distinct from $1 and starts_with(target, $2)", [scope, pseudo])).rows;
      const nA = [(await row(own)).chain_n, (await row(named)).chain_n].map(Number).sort((a, b) => a - b);
      expect(await listed(A)).toEqual([{ actor: "Platform", actor_id: null, target: `${pseudo}: entries ${nA.join(", ")} redacted (names and addresses replaced, salts removed)` }]);
      expect(await listed(null)).toEqual([{ actor: "Platform", actor_id: null, target: `${pseudo}: entries ${Number((await row(plat)).chain_n)} redacted (names and addresses replaced, salts removed)` }]);
      expect(await listed(B)).toEqual([]);
      for (const scope of [A, B, "platform"]) expect((await admin.query("select public.audit_verify($1) as bad", [scope])).rows[0].bad).toBeNull();
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
    });
  });

  describe("account erasure (0015)", () => {
    it("erase_person: elevated super admins only; refuses an active member; erases the person everywhere; the chain still verifies", async () => {
      const gwen = "00000000-0000-4000-8000-0000000000e1";
      await admin.query("insert into auth.users (id, email) values ($1, 'gwen.o@a.example.test')", [gwen]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms, decided_by, reason) values ($1, 'gwen.o@a.example.test', 'Gwen O''Hara', 'Active', $2, 'Alex Kim', 'Confirmed with HR')", [gwen, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Active', $3)", [A, gwen, now]);
      await admin.query("insert into public.sessions (id_hash, user_id, device, ip, created_ms, last_seen_ms, expires_ms) values ('erasure-test-session', $1, 'Chrome', '198.51.100.9', $2, $2, $3)", [gwen, now, now + 3600_000]);
      await app.tx(ctxA(), async (q) => {
        await q.query("insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'control', 'C-ERASE', $2, $3, $3)", [A, JSON.stringify({ title: "Badge access review", owner: "Gwen O'Hara", contact: "gwen.o@a.example.test" }), now]);
        await q.query("insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'control', 'C-OTHER', $2, $3, $3)", [A, JSON.stringify({ title: "Unrelated", owner: "Alex Kim" }), now]);
        await q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, 'Gwen O''Hara', 'evidence.added', 'Badge export', 'Evidence', 'ws', '198.51.100.9', $2, $3)", [now, A, gwen]);
      });
      const erase = (ctx: { tenantId: string | null; userId: string; platform?: boolean }) => app.tx(ctx, (q) => q.query<{ r: { auditEntries: number; records: number; companies: number } }>("select public.erase_person($1, 'Former member · M-0e1e1e1e') as r", [gwen]));
      const asDrew = { tenantId: null, userId: drew, platform: true };
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
      expect(await code(erase(asDrew))).toBe("42501");   // not elevated
      expect(await code(erase(ctxA()))).toBe("42501");   // a company admin
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Erasure test elevation', 'OPS-15', $2, $3)", [drew, Date.now(), Date.now() + 3600_000]);
      expect(await code(erase(asDrew))).toBe("42501");   // no approved erasure scheduled (0018 checks that first)
      expect(await code(app.tx(asDrew, (q) => q.query("select public.erase_person($1, 'Former member · M-0e1e1e1e')", [drew])))).toBe("42501"); // platform staff: nothing scheduled either
      await admin.query("update public.memberships set status = 'Removed' where user_id = $1", [gwen]); // offboarded by the company
      // GAP-088 (0018): the database checks the four-eyes approval and the 14 days that follow it, not the server alone
      const block = async () => (await admin.query<{ b: string | null }>("select public.erase_person_block($1, public.app_now_ms()) as b", [gwen])).rows[0].b;
      const day = 86_400_000; const eappr = randomUUID();
      expect(await block()).toBe("no erasure is scheduled for this person");
      expect(await code(erase(asDrew))).toBe("42501");
      await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms) values ('account-erasure', $1, $2, $3, $3)", [gwen, JSON.stringify({ userId: gwen, status: "Scheduled", approvalId: eappr }), now]);
      expect(await block()).toBe("the scheduled erasure has no approved request");
      await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-account-erase', 'Erase an account', 1, '{super}', $2, 'Pending', $3, $4, 'admin', $5)", [eappr, alex, now, now + 3_600_000, JSON.stringify({ userId: gwen })]);
      await admin.query("update public.approvals set status = 'Approved' where id = $1", [eappr]);
      expect(await block()).toBe("the request was not approved by a second super admin");
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Identity and ticket checked')", [eappr, blair, Date.now() - 13 * day]);
      expect(await block()).toBe("the 14 days after the approval have not passed");
      expect(await code(erase(asDrew))).toBe("42501");
      await admin.query("update public.approval_votes set at_ms = $2 where approval_id = $1", [eappr, Date.now() - 15 * day]);
      await admin.query("update public.approvals set payload = $2 where id = $1", [eappr, JSON.stringify({ userId: drew })]);
      expect(await block()).toBe("the approved request is about someone else");
      await admin.query("update public.approvals set payload = $2 where id = $1", [eappr, JSON.stringify({ userId: gwen })]);
      await admin.query("update public.platform_records set data = jsonb_set(data, '{status}', '\"Cancelled\"'), version = version + 1 where kind = 'account-erasure' and id = $1", [gwen]);
      expect(await block()).toBe("no erasure is scheduled for this person");
      await admin.query("update public.platform_records set data = jsonb_set(data, '{status}', '\"Scheduled\"'), version = version + 1 where kind = 'account-erasure' and id = $1", [gwen]);
      expect(await block()).toBeNull();
      // approved and due, but the person is an active member again: refused by the erasure's own checks
      await admin.query("update public.memberships set status = 'Active' where user_id = $1", [gwen]);
      expect(await code(erase(asDrew))).toBe("55000");
      await admin.query("update public.memberships set status = 'Suspended' where user_id = $1", [gwen]); // 0049: a suspended one too
      expect(await code(erase(asDrew))).toBe("55000");
      await admin.query("update public.memberships set status = 'Removed' where user_id = $1", [gwen]);
      // the unchecked body cannot be reached by the application role
      expect(await code(app.tx(asDrew, (q) => q.query("select public.erase_person_unchecked($1, 'Former member · M-0e1e1e1e')", [gwen])))).toBe("42501");
      const r = (await erase(asDrew))[0].r;
      expect(r).toEqual({ auditEntries: 1, records: 1, companies: 1 });
      const prof = (await admin.query("select email, person, status, decided_by, reason from public.profiles where id = $1", [gwen])).rows[0];
      expect(prof).toEqual({ email: "erased-000000000000400080000000000000e1@erased.invalid", person: "Former member · M-0e1e1e1e", status: "Erased", decided_by: null, reason: null });
      const rec = (await admin.query("select data, version from public.ws_records where tenant_id = $1 and id = 'C-ERASE'", [A])).rows[0];
      expect(rec).toEqual({ data: { title: "Badge access review", owner: "Former member · M-0e1e1e1e", contact: "[erased address]" }, version: 2 });
      expect((await admin.query("select version from public.ws_records where tenant_id = $1 and id = 'C-OTHER'", [A])).rows[0].version).toBe(1); // untouched
      expect((await admin.query("select count(*)::int as n from public.sessions where user_id = $1", [gwen])).rows[0].n).toBe(0);
      const log = (await admin.query("select actor, target from public.audit_log where tenant_id = $1 and action in ('evidence.added', 'privacy.erasure.completed') order by chain_n", [A])).rows;
      expect(log.slice(-2)).toEqual([{ actor: "Former member · M-0e1e1e1e", target: "Badge export" }, { actor: "Platform", target: "Former member · M-0e1e1e1e: 1 workspace record(s) updated" }]);
      expect((await admin.query("select public.audit_verify($1) as bad", [A])).rows[0].bad).toBeNull();
      expect(await code(erase(asDrew))).toBe("55000");   // once
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
    });
  });

  describe("retention settings and legal holds (0016)", () => {
    it("stores per company, applies an approved shorter period and a hold release in the database, and the check refuses bad values", async () => {
      const dir = new PgDirectory(app); const at = Date.now();
      const log = (tenantId: string, actorId: string) => (action: string, target: string): AuditRow => ({ at, actor: "Someone", actorId, tenantId, action, target, cat: "Access", space: "ws", ip: "198.51.100.7" });
      const ivy = "00000000-0000-4000-8000-0000000000f1";
      await admin.query("insert into auth.users (id, email) values ($1, 'ivy.park@a.example.test')", [ivy]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'ivy.park@a.example.test', 'Ivy Park', 'Active', $2)", [ivy, at]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [A, ivy, at]);
      expect(await dir.retentionOf(A, alex)).toEqual({});
      await dir.setRetentionEntry(A, alex, "issues", { months: 48 }, at, log(A, alex)("team.retention.changed", "Closed issues: 36 → 48 months"));
      await dir.setRetentionEntry(A, alex, "evidence", { hold: { by: "Alex Kim", byId: alex, at, reason: "Litigation notice" } }, at, log(A, alex)("team.retention.hold_placed", "Control evidence"));
      expect(await dir.retentionOf(A, alex)).toEqual({ issues: { months: 48 }, evidence: { hold: { by: "Alex Kim", byId: alex, at, reason: "Litigation notice" } } });
      expect(await dir.retentionOf(B, casey)).toEqual({}); // the other company's are its own
      expect(await app.tx(ctxA(), (q) => q.query("select retention from tenant_settings where tenant_id = $1", [B]))).toEqual([]);
      // a shorter period, approved by another admin, applied in the decision's transaction
      const sid = await dir.requestApproval(A, alex, { kind: "team-retention", title: "Keep closed issues for 24 months instead of 48", subject: "issues", payload: { id: "issues", months: 24, reason: "Agreed with compliance" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 3600_000 }, at, log(A, alex)("approval.team-retention.requested", "issues"));
      expect(await dir.decideApproval(A, { id: ivy, role: "admin" }, sid, true, "Checked the regulator list", at, log(A, ivy))).toEqual({ ok: true, status: "Approved" });
      // releasing the hold (not by the placer), which removes the kind's entry when nothing else is stored
      const hid = await dir.requestApproval(A, ivy, { kind: "team-hold", title: "Release the legal hold on control evidence", subject: "evidence", payload: { id: "evidence", reason: "Litigation ended" }, needs: 1, approverRoles: ["admin"], forbid: [alex], ttlMs: 3600_000 }, at, log(A, ivy)("approval.team-hold.requested", "evidence"));
      expect(await dir.decideApproval(A, { id: alex, role: "admin" }, hid, true, "I placed it, but", at, log(A, alex))).toEqual(expect.objectContaining({ ok: false }));
      expect(await dir.retentionOf(A, alex)).toEqual({ issues: { months: 24 }, evidence: { hold: { by: "Alex Kim", byId: alex, at, reason: "Litigation notice" } } });
      await admin.query("update public.memberships set role = 'admin' where tenant_id = $1 and user_id = $2", [A, blair]);
      expect(await dir.decideApproval(A, { id: blair, role: "admin" }, hid, true, "The litigation has ended", at, log(A, blair))).toEqual({ ok: true, status: "Approved" });
      expect(await dir.retentionOf(A, alex)).toEqual({ issues: { months: 24 } });
      const acts = (await admin.query("select action from public.audit_log where tenant_id = $1 and action like 'team.retention.%' order by chain_n", [A])).rows.map((r) => r.action);
      expect(acts).toEqual(["team.retention.changed", "team.retention.hold_placed", "team.retention.changed", "team.retention.hold_released"]);
      for (const bad of ['{"nonsense": {}}', '{"issues": {"months": 0}}', '{"issues": {"months": "48"}}', '{"issues": 5}', '[]'])
        expect(await code(admin.query("update public.tenant_settings set retention = $2::jsonb where tenant_id = $1", [A, bad]))).toMatch(/check constraint/);
      await admin.query("update public.memberships set role = 'owner' where tenant_id = $1 and user_id = $2", [A, blair]);
      await admin.query("update public.tenant_settings set retention = '{}' where tenant_id = $1", [A]);
    });
  });

  describe("trusted office networks (0029, GAP-064)", () => {
    it("are stored per company, added only by another admin's approval, read at sign-in for the person's own active companies, and checked", async () => {
      const dir = new PgDirectory(app); const at = Date.now(); const NET = "203.0.113.0/24";
      const log = (tenantId: string, actorId: string) => (action: string, target: string): AuditRow => ({ at, actor: "Someone", actorId, tenantId, action, target, cat: "Access", space: "ws", ip: "198.51.100.7" });
      const ines = "00000000-0000-4000-8000-0000000000f9";
      await admin.query("insert into auth.users (id, email) values ($1, 'ines.ruiz@a.example.test')", [ines]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'ines.ruiz@a.example.test', 'Ines Ruiz', 'Active', $2)", [ines, at]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [A, ines, at]);
      const mig = readFileSync(path.join(MIGRATIONS, "0029_trusted_networks.sql"), "utf8"); await admin.query(mig); await admin.query(mig); // safe to run again
      expect((await admin.query("select count(*)::int as n from public.schema_version where version = 29")).rows[0].n).toBe(1);
      expect(await dir.trustedNets(A, alex)).toEqual([]);
      const ask = (by: string, id: string) => dir.requestApproval(A, by, { kind: "team-network", title: `Trust office network ${NET} (Head office)`, subject: NET, payload: { id, net: NET, label: "Head office" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 3600_000 },
        at, log(A, by)("approval.team-network.requested", `Trust office network ${NET} (Head office)`));
      const rid = await ask(alex, "TN-db1");
      expect(await dir.decideApproval(A, { id: alex, role: "admin" }, rid, true, "Approving my own request", at, log(A, alex))).toEqual(expect.objectContaining({ ok: false, code: 403 }));
      expect(await dir.trustedNets(A, alex)).toEqual([]); // nothing is trusted until another admin approves
      expect(await dir.decideApproval(A, { id: ines, role: "admin" }, rid, true, "Our head office range", at, log(A, ines))).toEqual({ ok: true, status: "Approved" });
      expect(await dir.trustedNets(A, alex)).toEqual([{ id: "TN-db1", net: NET, label: "Head office", requestedBy: "Alex Kim", approvedBy: "Ines Ruiz", at }]);
      // at sign-in, before a company is chosen: the networks of the person's own active companies only (row level security, 0004)
      expect(await dir.trustedNetsOf(blair)).toEqual([NET]);
      expect(await dir.trustedNetsOf(casey)).toEqual([]);
      expect(await dir.trustedNetsOf(drew)).toEqual([]);
      expect(await dir.trustedNets(B, casey)).toEqual([]);
      expect(await app.tx(ctxB(), (q) => q.query("select trusted_nets from tenant_settings where tenant_id = $1", [A]))).toEqual([]);
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [A]); expect(await dir.trustedNetsOf(blair)).toEqual([]);
      await admin.query("update public.tenants set status = 'Active' where id = $1", [A]);
      // the same network approved twice: refused when applied, and the vote is rolled back with it
      const dup = await ask(ines, "TN-db2");
      expect(await dir.decideApproval(A, { id: alex, role: "admin" }, dup, true, "Approving the second one", at, log(A, alex))).toEqual(expect.objectContaining({ ok: false, code: 409 }));
      expect((await dir.approvals(A, alex)).find((x) => x.id === dup)).toMatchObject({ status: "Pending", votes: [] });
      // removing: another company's admin can't; the company's own admin can, at once, audited in the same transaction
      expect(await dir.removeTrustedNet(B, casey, "TN-db1", at, (n) => log(B, casey)("team.network.removed", n.net))).toBeNull();
      expect(await dir.removeTrustedNet(A, alex, "TN-db1", at, (n) => log(A, alex)("team.network.removed", `${n.net} (${n.label})`))).toMatchObject({ id: "TN-db1", net: NET });
      expect(await dir.trustedNetsOf(blair)).toEqual([]);
      const acts = (await admin.query("select action from public.audit_log where tenant_id = $1 and (action like 'team.network.%' or action like 'approval.team-network.%') order by chain_n", [A])).rows.map((r) => r.action);
      expect(acts).toEqual(["approval.team-network.requested", "approval.team-network.approved", "team.network.trusted", "approval.team-network.requested", "team.network.removed"]);
      // the database keeps the value an array of at most 20 distinct, well-formed entries
      const many = JSON.stringify(Array.from({ length: 21 }, (_, i) => ({ id: `TN-${i}`, net: `198.51.100.${i}`, label: "Branch" })));
      for (const bad of ['{}', '[5]', '[{"id":"x","label":"Office","net":"203.0.113.5/24"}]', '[{"id":"x","label":"Office","net":"010.0.0.1"}]', '[{"id":"x","label":"Office","net":"10.0.0.0/16"}]',
        '[{"label":"Office","net":"10.0.0.1"}]', '[{"id":"x","label":"","net":"10.0.0.1"}]', '[{"id":"a","label":"A","net":"10.0.0.1"},{"id":"b","label":"B","net":"10.0.0.1"}]', many])
        expect(await code(admin.query("update public.tenant_settings set trusted_nets = $2::jsonb where tenant_id = $1", [A, bad]))).toMatch(/check constraint/);
      await admin.query("update public.memberships set status = 'Removed' where tenant_id = $1 and user_id = $2", [A, ines]);
    });
  });

  describe("general request rate limit (0019)", () => {
    it("rate_hit counts per key in a fixed window, starts again after it, refuses bad keys, and only the service role may call it", async () => {
      const hit = async (key: string, t: number) => (await admin.query<{ n: number }>("select public.rate_hit('rate', $1, 60000, $2) as n", [key, t])).rows[0].n;
      const t0 = 1_900_000_000_000;
      for (let i = 1; i <= 5; i++) expect(await hit("r|s:test-session", t0 + i)).toBe(i);
      expect(await hit("r|s:other-session", t0)).toBe(1);
      expect(await hit("w|s:test-session", t0)).toBe(1); // writes are counted apart from reads
      expect(await hit("r|s:test-session", t0 + 60_000)).toBe(6); // still the window that started at t0 + 1
      expect(await hit("r|s:test-session", t0 + 60_001)).toBe(1); // the next window
      const row = (await admin.query("select value, expires_ms from public.kv where ns = 'rate' and key = 'r|s:test-session'")).rows[0];
      expect(row).toEqual({ value: { start: t0 + 60_001, n: 1 }, expires_ms: String(t0 + 120_001) });
      expect(await code(admin.query("select public.rate_hit('Rate!', 'k', 60000, 1)"))).toMatch(/invalid rate key/);
      expect(await code(admin.query("select public.rate_hit('rate', '', 60000, 1)"))).toMatch(/invalid rate key/);
      const may = async (role: string) => (await admin.query<{ x: boolean }>("select has_function_privilege($1, 'public.rate_hit(text, text, bigint, bigint)', 'execute') as x", [role])).rows[0].x;
      expect({ service: await may("service_role"), app: await may("selvara_app"), anon: await may("anon"), authenticated: await may("authenticated") })
        .toEqual({ service: true, app: false, anon: false, authenticated: false });
      await admin.query("delete from public.kv where ns = 'rate'");
    });
  });

  describe("retention purge job (0017)", () => {
    it("matches the shared defaults, runs only as the job, reports first, deletes only when switched on with four-eyes after 30 days", async () => {
      const plat = new PgPlatform(app); const at = Date.now(); const M = 30.5 * 86_400_000;
      const defs = (await admin.query("select kind, months, floor from public.retention_defaults() order by kind")).rows;
      expect(defs).toEqual([...RETENTION_DEFS].map((d) => ({ kind: d.id, months: d.months, floor: d.floor })).sort((a, b) => a.kind.localeCompare(b.kind)));
      // only the job may call it
      expect(await code(app.tx({ tenantId: null, userId: alex }, (q) => q.query("select public.retention_purge(false)")))).toBe("42501");
      expect(await code(app.tx({ tenantId: null, userId: null, platform: true }, (q) => q.query("select public.retention_purge(false)")))).toBe("42501");
      expect(await code(app.tx({ tenantId: null, userId: null, platform: true, system: "billing-webhook" }, (q) => q.query("select public.retention_purge(false)")))).toBe("42501");
      // synthetic records in company A, and a hold on closed issues in company B
      const ws = (t: string, kind: string, id: string, data: object, updated: number, deleted: number | null = null) =>
        admin.query("insert into public.ws_records (tenant_id, kind, id, data, version, created_ms, updated_ms, deleted_ms) values ($1, $2, $3, $4, 1, $5, $5, $6)", [t, kind, id, JSON.stringify(data), updated, deleted]);
      await ws(A, "issue", "PG-ISS-OLD", { status: "Closed" }, at - 40 * M);
      await ws(A, "issue", "PG-ISS-NEW", { status: "Closed" }, at - 1 * M);
      await ws(A, "issue", "PG-ISS-OPEN", { status: "Open" }, at - 40 * M);
      await ws(A, "risk", "PG-RSK-OLD", { status: "Closed", files: [{ path: `${A}/RISK/old.pdf` }, { path: `${B}/RISK/not-theirs.pdf` }] }, at - 90 * M);
      await ws(A, "access-review", "PG-AR-OLD", { status: "Complete" }, at - 40 * M);
      await ws(A, "contractor-left", "PG-CL-OLD", { id: "PG-CL-OLD", email: "lee@contractor.example.test" }, at - 40 * M); // 0049: as access reviews, 36 months
      await ws(A, "contractor", "PG-CO-OLD", { id: "PG-CO-OLD", name: "Lee Contractor", email: "lee@contractor.example.test" }, at - 60 * M); // their record, removed that day
      await ws(A, "contractor", "PG-CO-REC", { id: "PG-CO-REC", name: "Max Contractor" }, at - 60 * M); // removed lately
      await ws(A, "contractor", "PG-CO-USE", { id: "PG-CO-USE", name: "Kai Contractor" }, at - 60 * M); // still here
      await admin.query("update public.ws_records set deleted_ms = case id when 'PG-CO-OLD' then $1::bigint else $2::bigint end, version = version + 1 where id in ('PG-CO-OLD', 'PG-CO-REC')", [at - 40 * M, at - 2 * M]);
      await ws(A, "contractor-left", "PG-CL-NEW", { id: "PG-CL-NEW", email: "max@contractor.example.test" }, at - 30 * M);
      await ws(A, "evidence-tombstone", "PG-EV-OLD", { id: "PG-EV-OLD" }, at - 90 * M);
      await ws(A, "trust-nda-acceptance", "PG-NDA-OLD", { id: "PG-NDA-OLD", accountId: "TA-1" }, at - 90 * M); // 0049: past 84 months
      await ws(A, "trust-nda-acceptance", "PG-NDA-NEW", { id: "PG-NDA-NEW", accountId: "TA-1" }, at - 70 * M);
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      await ws(A, "policy", "PG-POL", { versions: [{ v: "1.0", status: "Superseded", supersededAt: day(at - 125 * M) }, { v: "2.0", status: "Superseded", supersededAt: day(at - 2 * M) }, { v: "3.0", status: "Published" }] }, at - 2 * M);
      await ws(B, "issue", "PG-ISS-HELD", { status: "Closed" }, at - 40 * M);
      await admin.query("insert into public.tenant_settings (tenant_id, retention, updated_ms) values ($1, $2, $3) on conflict (tenant_id) do update set retention = $2", [B, JSON.stringify({ issues: { hold: { by: "Casey", byId: casey, at, reason: "Regulator inquiry" } } }), at]);
      const ned = "00000000-0000-4000-8000-0000000000f2", ola = "00000000-0000-4000-8000-0000000000f3";
      for (const [id, email, name] of [[ned, "ned.rowe@a.example.test", "Ned Rowe"], [ola, "ola.berg@a.example.test", "Ola Berg"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, at]);
      }
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms, decided_ms, rejected) values ($1, $2, 'employee', 'Removed', $3, $3, true), ($1, $4, 'employee', 'Removed', $3, $3, false)", [A, ned, at - 5 * M, ola]);
      await admin.query("insert into public.sessions (id_hash, user_id, device, ip, created_ms, last_seen_ms, expires_ms, revoked_ms, tenant_id) values ($1, $2, 'Test', '198.51.100.7', $3, $3, $3, $3, $4), ($5, $2, 'Test', '198.51.100.7', $6, $6, $7, null, $4)",
        ["a".repeat(64), alex, at - 13 * M, A, "b".repeat(64), at, at + 86_400_000]);
      await admin.query("insert into public.kv (ns, key, value, expires_ms) values ('purge-test', 'old', '1', $1), ('purge-test', 'live', '1', $2)", [at - 1000, at + 3_600_000]);

      // report only: nothing is deleted, the run is recorded and logged
      const r1 = await plat.retentionPurge(at);
      expect(r1.block).toBe("deletion is not switched on"); expect(r1.report.mode).toBe("report"); expect(r1.paths).toEqual([]);
      const a1 = r1.report.companies.find((c) => c.tenantId === A)!; const b1 = r1.report.companies.find((c) => c.tenantId === B)!;
      expect([a1.kinds.issues.due, a1.kinds.risks.due, a1.kinds.access.due, a1.kinds.evidence.due, a1.kinds.policies.due, a1.kinds.joins.due, a1.kinds.security.due]).toEqual([1, 1, 3, 1, 1, 1, 1]);
      expect(a1.kinds.nda.due).toBe(1);
      expect(a1.kinds.audit).toEqual(expect.objectContaining({ kept: true, deleted: 0 }));
      expect(b1.kinds.issues).toEqual(expect.objectContaining({ held: true, due: 1, deleted: 0 })); expect(b1.held).toEqual(["issues"]);
      expect(r1.report.platform.expired).toBeGreaterThanOrEqual(1);
      expect((await admin.query("select count(*)::int as n from public.ws_records where id like 'PG-%'")).rows[0].n).toBe(15);
      expect((await admin.query("select data->>'mode' as m from public.platform_records where kind = 'purge-run' and id = $1", [r1.report.id])).rows).toEqual([{ m: "report" }]);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id is null and action = 'retention.purge.run'")).rows[0].n).toBe(1);

      // the switch, checked by the database: an approved request, a second super admin's vote, and 30 days of reports first
      const block = async () => (await app.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query<{ b: string | null }>("select public.retention_deletion_block(public.app_now_ms()) as b")))[0].b;
      const appr = randomUUID();
      await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms) values ('purge-settings', 'settings', $1, $2, $2)", [JSON.stringify({ deletion: "on", approvalId: appr }), at]);
      expect(await block()).toBe("no approved request to switch deletion on");
      await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain) values ($1, 'platform-purge-delete', 'Switch on retention deletion', 1, '{super}', $2, 'Pending', $3, $4, 'admin')", [appr, alex, at, at + 3_600_000]);
      await admin.query("update public.approvals set status = 'Approved' where id = $1", [appr]);
      expect(await block()).toBe("the request was not approved by a second super admin");
      expect(await code(admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Approving my own request')", [appr, alex, at]))).toMatch(/segregation of duties/);
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Thirty days of reports reviewed')", [appr, blair, at]);
      expect(await block()).toBe("the first 30 days are report-only");
      expect(await code(app.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query("select public.retention_purge(true)")))).toBe("42501");
      // thirty days later: the stamp trigger (0025) keeps created_ms as it was inserted, so the test goes around it as a database owner would
      await admin.query("alter table public.platform_records disable trigger platform_records_stamp");
      await admin.query("update public.platform_records set created_ms = $1, version = version + 1 where kind = 'purge-run'", [at - 31 * 86_400_000]);
      await admin.query("alter table public.platform_records enable trigger platform_records_stamp");
      expect(await block()).toBeNull();

      // deletion: only what is past its period, not held; files of this company only; each deletion in the company's log
      const r2 = await plat.retentionPurge(at);
      expect(r2.block).toBeNull(); expect(r2.report.mode).toBe("delete"); expect(r2.paths).toEqual([`${A}/RISK/old.pdf`]);
      const left = (await admin.query("select id from public.ws_records where id like 'PG-%' order by id")).rows.map((x) => x.id);
      expect(left).toEqual(["PG-CL-NEW", "PG-CO-REC", "PG-CO-USE", "PG-ISS-HELD", "PG-ISS-NEW", "PG-ISS-OPEN", "PG-NDA-NEW", "PG-POL"]);
      const pol = (await admin.query("select data, version from public.ws_records where id = 'PG-POL'")).rows[0];
      expect(pol.data.versions.map((v: { v: string }) => v.v)).toEqual(["2.0", "3.0"]); expect(pol.version).toBe(2);
      expect((await admin.query("select user_id from public.memberships where tenant_id = $1 and user_id = any($2)", [A, [ned, ola]])).rows.map((x) => x.user_id)).toEqual([ola]);
      expect((await admin.query("select id_hash from public.sessions where id_hash = any($1) order by id_hash", [["a".repeat(64), "b".repeat(64)]])).rows.map((x) => x.id_hash)).toEqual(["b".repeat(64)]);
      expect((await admin.query("select key from public.kv where ns = 'purge-test'")).rows).toEqual([{ key: "live" }]);
      const purged = (await admin.query("select target from public.audit_log where tenant_id = $1 and action = 'retention.purged' order by chain_n", [A])).rows.map((x) => x.target);
      expect(purged.find((x) => x.startsWith("issues:"))).toBe("issues: 1 deleted, older than 36 months (issue:PG-ISS-OLD)");
      expect(purged.find((x) => x.startsWith("nda:"))).toBe("nda: 1 deleted, older than 84 months (trust-nda-acceptance:PG-NDA-OLD)"); // BP-037
      expect(purged.find((x) => x.startsWith("access:"))).toBe("access: 3 deleted, older than 36 months (access-review:PG-AR-OLD, contractor:PG-CO-OLD, contractor-left:PG-CL-OLD)"); // BP-017
      expect(purged.length).toBe(8);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'retention.purged'", [B])).rows[0].n).toBe(0);
      expect(r2.report.companies.find((c) => c.tenantId === B)!.kinds.issues.deleted).toBe(0);
      expect((await app.tx(ctxA(), (q) => q.query<{ bad: string | null }>("select public.company_audit_verify() as bad")))[0].bad).toBeNull(); // the chain still verifies

      await admin.query("delete from public.platform_records where kind in ('purge-run', 'purge-settings')");
      await admin.query("delete from public.ws_records where id like 'PG-%'");
      await admin.query("update public.tenant_settings set retention = '{}' where tenant_id = $1", [B]);
    });

    it("0026 (WS10, D13): files of earlier evidence versions past the evidence period are purged; the evidence, newer files and held companies stay", async () => {
      const plat = new PgPlatform(app); const at = Date.now(); const M = 30.5 * 86_400_000;
      const iso = (ms: number) => new Date(ms).toISOString();
      const ev = (t: string, id: string, data: object) => admin.query("insert into public.ws_records (tenant_id, kind, id, data, version, created_ms, updated_ms) values ($1, 'evidence', $2, $3, 1, $4, $4)", [t, id, JSON.stringify(data), at - 100 * M]);
      await ev(A, "PG-EV-VER", { id: "PG-EV-VER", ver: 3, attachments: [{ id: "f3", name: "current.pdf", path: `${A}/PG-EV-VER/f3.pdf` }],
        retained: [{ id: "f1", name: "old.pdf", path: `${A}/PG-EV-VER/f1.pdf`, ver: 1, removedInVer: 2, removedAt: iso(at - 90 * M) },
          { id: "f2", name: "recent.pdf", path: `${A}/PG-EV-VER/f2.pdf`, ver: 2, removedInVer: 3, removedAt: iso(at - 2 * M) },
          { id: "fx", name: "foreign.pdf", path: `${B}/elsewhere.pdf`, ver: 1, removedInVer: 2, removedAt: iso(at - 90 * M) }] });
      await ev(B, "PG-EV-HELD", { id: "PG-EV-HELD", ver: 2, attachments: [], retained: [{ id: "g1", name: "held.pdf", path: `${B}/PG-EV-HELD/g1.pdf`, ver: 1, removedInVer: 2, removedAt: iso(at - 90 * M) }] });
      await admin.query("insert into public.tenant_settings (tenant_id, retention, updated_ms) values ($1, $2, $3) on conflict (tenant_id) do update set retention = $2", [B, JSON.stringify({ evidence: { hold: { by: "Casey", byId: casey, at, reason: "Regulator inquiry" } } }), at]);
      // report only: counted, nothing changed
      const r1 = await plat.retentionPurge(at);
      expect(r1.report.mode).toBe("report");
      expect(r1.report.companies.find((c) => c.tenantId === A)!.kinds.evidence).toEqual(expect.objectContaining({ due: 2, deleted: 0, held: false }));
      expect(r1.report.companies.find((c) => c.tenantId === B)!.kinds.evidence).toEqual(expect.objectContaining({ due: 1, deleted: 0, held: true }));
      expect((await admin.query("select jsonb_array_length(data->'retained') as n from public.ws_records where id = 'PG-EV-VER'")).rows[0].n).toBe(3);
      // deletion switched on (an approved request with a second super admin's vote) after 30 days of reports
      const appr = randomUUID();
      await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain) values ($1, 'platform-purge-delete', 'Switch on retention deletion', 1, '{super}', $2, 'Approved', $3, $4, 'admin')", [appr, alex, at, at + 3_600_000]);
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Thirty days of reports reviewed')", [appr, blair, at]);
      await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms) values ('purge-settings', 'settings', $1, $2, $2)", [JSON.stringify({ deletion: "on", approvalId: appr }), at]);
      await admin.query("alter table public.platform_records disable trigger platform_records_stamp");
      await admin.query("update public.platform_records set created_ms = $1, version = version + 1 where kind = 'purge-run'", [at - 31 * 86_400_000]);
      await admin.query("alter table public.platform_records enable trigger platform_records_stamp");
      const r2 = await plat.retentionPurge(at);
      expect(r2.report.mode).toBe("delete");
      expect(r2.paths).toEqual([`${A}/PG-EV-VER/f1.pdf`]); // this company's file only, and only the one past the period
      const kept = (await admin.query("select data, version, deleted_ms from public.ws_records where id = 'PG-EV-VER'")).rows[0];
      expect(kept.deleted_ms).toBeNull(); expect(kept.version).toBe(2);
      expect(kept.data.retained.map((f: { id: string }) => f.id)).toEqual(["f2"]); expect(kept.data.attachments.map((f: { id: string }) => f.id)).toEqual(["f3"]);
      expect((await admin.query("select jsonb_array_length(data->'retained') as n from public.ws_records where id = 'PG-EV-HELD'")).rows[0].n).toBe(1); // held
      const purged = (await admin.query("select target from public.audit_log where tenant_id = $1 and action = 'retention.purged' and target like 'evidence: % earlier evidence versions%'", [A])).rows.map((x) => x.target);
      expect(purged).toEqual([expect.stringMatching(/^evidence: 2 file\(s\) of earlier evidence versions deleted, removed from use more than 84 months ago \(PG-EV-VER\)$/)]);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'retention.purged' and target like 'evidence:%'", [B])).rows[0].n).toBe(0);
      expect((await app.tx(ctxA(), (q) => q.query<{ bad: string | null }>("select public.company_audit_verify() as bad")))[0].bad).toBeNull();

      await admin.query("delete from public.platform_records where kind in ('purge-run', 'purge-settings')");
      await admin.query("delete from public.ws_records where id like 'PG-%'");
      await admin.query("update public.tenant_settings set retention = '{}' where tenant_id = $1", [B]);
    });
  });

  describe("audit chain head and exported heads (0020, GAP-069)", () => {
    const D = randomUUID(); const dee = randomUUID(), eli = randomUUID(); // company D: an admin and an employee, a chain of its own
    const ctxD = (userId = dee) => ({ tenantId: D, userId });
    const write = (n: number) => app.tx(ctxD(), async (q) => { for (let i = 0; i < n; i++) await q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, 'Dee Park', 'head.test', $2, 'Test', 'ws', '198.51.100.7', $3, $4)", [now + i, `entry ${i}`, D, dee]); });
    const verifyD = async () => (await admin.query("select public.audit_verify($1) as bad", [D])).rows[0].bad;
    const statusD = async () => (await admin.query("select public.audit_chain_status($1) as s", [D])).rows[0].s as { firstBad: number | null; reason: string | null; entries: number; head: { n: number; hash: string } };
    const check = (n: number | null, hash: string | null, ctx = ctxD()) => app.tx(ctx, (q) => q.query<{ c: { firstBad: number | null; reason: string | null; anchor?: { contained: boolean; reason: string } } }>("select public.company_audit_check($1, $2) as c", [n, hash]));
    const raw = async (sql: string, args: unknown[]) => { // what a database owner can do: bypass the append-only trigger
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      try { await admin.query(sql, args); } finally { await admin.query("alter table public.audit_log enable trigger audit_log_no_change"); }
    };
    beforeAll(async () => {
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-d', 'Company D', $2)", [D, now]);
      for (const [id, email, person] of [[dee, "dee@d.example.test", "Dee Park"], [eli, "eli@d.example.test", "Eli Moss"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'employee', 'Active', $4)", [D, dee, eli, now]);
    });

    it("verification compares the newest entry with the head: removing the newest entries (audit_chain left alone) is reported", async () => {
      await write(4);
      expect(await verifyD()).toBeNull();
      const s = await statusD(); expect(s).toMatchObject({ firstBad: null, reason: null, entries: 4, head: { n: 4 } });
      const ws = new PgWsStore(app, new MemoryStore());
      const head = await ws.tx({ id: eli, name: "Eli Moss", role: "employee", tenantId: D, ip: "198.51.100.7" }, Date.now(), (t) => t.auditHead()); // any member reads the head
      expect(head).toMatchObject({ scope: D, n: 4, hash: s.head.hash });
      await raw("delete from public.audit_log where tenant_id = $1 and chain_n in (3, 4)", [D]);
      expect(Number(await verifyD())).toBe(3);
      expect(await statusD()).toMatchObject({ firstBad: 3, reason: "head-ahead", entries: 2, head: { n: 4, hash: s.head.hash } });
      expect((await ws.tx({ id: dee, name: "Dee Park", role: "admin", tenantId: D, ip: "198.51.100.7" }, Date.now(), (t) => t.auditVerify()))).toBe(3); // the company verify (0009) reports it
      const c = await ws.tx({ id: dee, name: "Dee Park", role: "admin", tenantId: D, ip: "198.51.100.7" }, Date.now(), (t) => t.auditCheck({ n: 4, hash: s.head.hash }));
      expect(c).toMatchObject({ firstBad: 3, reason: "head-ahead", anchor: { n: 4, contained: false, reason: "missing" } });
    });

    it("an exported head detects a chain whose head was rewound and rewritten, which verification alone cannot", async () => {
      const old = (await statusD()).head; // n 4: the head an export recorded before the newest entries were removed
      const two = (await admin.query("select hash from public.audit_log where tenant_id = $1 and chain_n = 2", [D])).rows[0].hash;
      await admin.query("update public.audit_chain set n = 2, last_hash = $2 where scope = $1", [D, two]); // the owner rewinds the head too
      expect(await verifyD()).toBeNull(); // consistent again inside the database
      expect((await check(old.n, old.hash))[0].c).toMatchObject({ firstBad: null, anchor: { contained: false, reason: "beyond-head" } });
      await write(2); // new entries 3 and 4, different from the removed ones
      expect(await verifyD()).toBeNull();
      expect((await check(old.n, old.hash))[0].c).toMatchObject({ firstBad: null, anchor: { contained: false, reason: "hash-differs" } });
      const now4 = (await statusD()).head;
      expect((await check(now4.n, now4.hash))[0].c).toMatchObject({ firstBad: null, anchor: { n: 4, contained: true, reason: "ok" } });
      expect((await check(2, two))[0].c.anchor).toMatchObject({ contained: true });
    });

    it("a replaced newest entry and a missing entry between two are reported", async () => {
      const h = (await statusD()).head;
      await admin.query("update public.audit_chain set last_hash = $2 where scope = $1", [D, "f".repeat(64)]);
      expect(await statusD()).toMatchObject({ firstBad: 4, reason: "head-hash" });
      await admin.query("update public.audit_chain set last_hash = $2 where scope = $1", [D, h.hash]);
      expect(await verifyD()).toBeNull();
      await raw("delete from public.audit_log where tenant_id = $1 and chain_n = 2", [D]);
      expect(await statusD()).toMatchObject({ firstBad: 2, reason: "gap" });
      await admin.query("update public.audit_chain set n = 6 where scope = $1", [D]);
      expect(await statusD()).toMatchObject({ firstBad: 2, reason: "gap" }); // the first problem is reported
    });

    it("who may call what: the head for any member, the check for the company's admins, platform staff for the platform; the internals for nobody", async () => {
      expect(await code(check(null, null, ctxD(eli)))).toBe("42501"); // an employee does not verify
      expect(await code(check(null, null, { tenantId: D, userId: alex }))).toBe("42501"); // not a member of D
      expect(await code(app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query("select public.company_audit_head()")))).toBe("42501");
      expect(await code(app.tx(ctxD(), (q) => q.query("select public.company_audit_check(1, 'not-a-hash')")))).toBe("22023");
      expect(await code(app.tx(ctxD(), (q) => q.query("select public.platform_audit_head()")))).toBe("42501");
      const plat = new PgPlatform(app);
      const ph = await plat.auditHead(drew, Date.now());
      expect(ph).toMatchObject({ scope: "platform", n: expect.any(Number), hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(await plat.checkAudit(drew, { n: ph.n, hash: ph.hash })).toMatchObject({ firstBad: null, anchor: { contained: true, reason: "ok" } });
      expect((await plat.checkAudit(drew, null)).anchor).toBeUndefined();
      const exposed = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role'), ('selvara_app')) r(rolname)
        where p.proname in ('audit_chain_status', 'audit_anchor_status', 'audit_head') and p.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows;
      expect(exposed).toEqual([]);
      const pub = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role')) r(rolname)
        where p.proname in ('company_audit_head', 'company_audit_check', 'platform_audit_head', 'platform_audit_check') and p.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows;
      expect(pub).toEqual([]);
    });
  });

  describe("companies and platform staff are written only with an elevation (0021, GAP-079)", () => {
    const vera = randomUUID(), ugo = randomUUID(); // a super admin and a support account of their own, with no elevation from earlier tests
    const ctxP = (userId: string) => ({ tenantId: null, userId, platform: true });
    const statusOf = async (id: string) => (await admin.query("select status from public.tenants where id = $1", [id])).rows[0].status;
    beforeAll(async () => {
      for (const [id, email, person] of [[vera, "vera@platform.example.test", "Vera Lund"], [ugo, "ugo@platform.example.test", "Ugo Diaz"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'support', $3)", [vera, ugo, now]);
    });

    it("a platform transaction without an elevation cannot add or change a company", async () => {
      for (const who of [vera, ugo]) {
        expect(await app.tx(ctxP(who), (q) => q.query("update tenants set status = 'Suspended' where id = $1 returning id", [B]))).toEqual([]);
        expect(await code(app.tx(ctxP(who), (q) => q.query("insert into tenants (ref, name, created_ms) values ('cust-x', 'Company X', $1)", [now])))).toBe("42501");
        expect(await code(app.tx(ctxP(who), (q) => q.query("delete from tenants where id = $1", [B])))).toBe("42501");
      }
      expect(await statusOf(B)).toBe("Active");
      expect(await app.tx(ctxA(), (q) => q.query("update tenants set status = 'Suspended' where id = $1 returning id", [A]))).toEqual([]); // a company admin, as before
      // support holding an elevation is still not an elevated super admin
      expect(await new PgPlatform(app).startElevation(ugo, { reason: "Looking into a support ticket", ticket: "SUP-9", minutes: 10 }, Date.now(), { at: Date.now(), actor: "Ugo Diaz", actorId: ugo, tenantId: null, action: "platform.elevation.started", target: "test", cat: "Access", space: "admin", ip: "198.51.100.7" }, SESS)).toBeTruthy();
      expect(await app.tx(ctxP(ugo), (q) => q.query("update tenants set status = 'Suspended' where id = $1 returning id", [B]))).toEqual([]);
      expect(await statusOf(B)).toBe("Active");
    });

    it("no application transaction writes platform staff, elevated or not; reading staff roles still works", async () => {
      const plat = new PgPlatform(app);
      await plat.startElevation(vera, { reason: "Checking the platform staff rules", ticket: "SEC-77", minutes: 10 }, Date.now(), { at: Date.now(), actor: "Vera Lund", actorId: vera, tenantId: null, action: "platform.elevation.started", target: "test", cat: "Access", space: "admin", ip: "198.51.100.7" }, SESS);
      for (const who of [vera, ugo]) {
        expect(await code(app.tx(ctxP(who), (q) => q.query("insert into platform_staff (user_id, role, created_ms) values ($1, 'super', $2)", [alex, now])))).toBe("42501");
        expect(await code(app.tx(ctxP(who), (q) => q.query("update platform_staff set role = 'super' where user_id = $1", [ugo])))).toBe("42501");
        expect(await code(app.tx(ctxP(who), (q) => q.query("delete from platform_staff where user_id = $1", [ugo])))).toBe("42501");
      }
      expect(await code(app.tx({ tenantId: null, userId: ugo }, (q) => q.query("update platform_staff set status = 'Suspended' where user_id = $1", [ugo])))).toBe("42501"); // not even one's own row
      const may = async (priv: string) => (await admin.query<{ x: boolean }>("select has_table_privilege('selvara_app', 'public.platform_staff', $1) as x", [priv])).rows[0].x;
      expect({ select: await may("SELECT"), insert: await may("INSERT"), update: await may("UPDATE"), delete: await may("DELETE") }).toEqual({ select: true, insert: false, update: false, delete: false });
      expect((await admin.query("select role from public.platform_staff where user_id = $1", [ugo])).rows[0].role).toBe("support");
      expect(await new PgDirectory(app).platformRole(vera)).toBe("super"); // the server's reads (directory.ts, platform.ts)
      expect(await plat.superAdmins(ugo)).toEqual(expect.arrayContaining([vera]));
    });

    it("the existing paths still work: an elevated super admin changes a company through the checked function, and may write it directly", async () => {
      // vera holds a live elevation from the test above
      expect((await app.tx(ctxP(vera), (q) => q.query<{ ok: boolean }>("select platform_set_company_status($1, 'Suspended', 'testing 0021 restrictive policies') as ok", [B])))[0].ok).toBe(true);
      expect(await statusOf(B)).toBe("Suspended");
      expect(await app.tx(ctxP(vera), (q) => q.query("update tenants set status = 'Active' where id = $1 returning id", [B]))).toEqual([{ id: B }]);
      expect(await statusOf(B)).toBe("Active");
      expect(await code(app.tx(ctxP(vera), (q) => q.query("delete from tenants where id = $1", [B])))).toBe("42501"); // never deleted
      // the policy follows the elevation: once ended, the same write changes nothing
      await new PgPlatform(app).endElevation(vera, Date.now(), { at: Date.now(), actor: "Vera Lund", actorId: vera, tenantId: null, action: "platform.elevation.ended", target: "test", cat: "Access", space: "admin", ip: "198.51.100.7" });
      expect(await app.tx(ctxP(vera), (q) => q.query("update tenants set name = 'Renamed' where id = $1 returning id", [B]))).toEqual([]);
      expect(await code(app.tx(ctxP(vera), (q) => q.query("select platform_set_company_status($1, 'Suspended', 'testing 0021 restrictive policies')", [B])))).toBe("42501");
      expect((await admin.query("select name, status from public.tenants where id = $1", [B])).rows[0]).toEqual({ name: "Company B", status: "Active" });
    });
    it("running 0020 and 0021 again changes nothing", async () => {
      const policies = async () => (await admin.query("select tablename, policyname, permissive, cmd from pg_policies where tablename in ('tenants', 'platform_staff') order by 1, 2")).rows;
      const before = { p: await policies(), v: (await admin.query("select count(*)::int as n from public.schema_version")).rows[0].n, plat: (await admin.query("select public.audit_verify('platform') as bad")).rows[0].bad };
      // 0024 replaces 0020's chain check (chain version 3): migrations are run again in their order, so 0024 follows
      for (const f of ["0020_audit_chain_head.sql", "0021_platform_tables_elevated.sql", "0024_audit_structured.sql"]) await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8"));
      expect({ p: await policies(), v: (await admin.query("select count(*)::int as n from public.schema_version")).rows[0].n, plat: (await admin.query("select public.audit_verify('platform') as bad")).rows[0].bad }).toEqual(before);
      expect(before.p.filter((x) => x.permissive === "RESTRICTIVE").map((x) => `${x.tablename}.${x.policyname}`)).toEqual(expect.arrayContaining(["platform_staff.app_platform_staff_no_ins", "tenants.app_tenants_elevated_upd"]));
    });
  });

  describe("closing a company (0022, GAP-077)", () => {
    const C = randomUUID(), E = randomUUID(); // a company to close and delete, and one whose closure is cancelled
    const rita = randomUUID(), sam = randomUUID(), cara = randomUUID(), cole = randomUUID(); // two super admins; an admin and an employee of C
    const day = 86_400_000; const close = randomUUID(), cancel = randomUUID();
    const job = { tenantId: null, userId: null, platform: true, system: "retention-purge" as const };
    const asP = (userId: string) => ({ tenantId: null, userId, platform: true });
    const block = async (t = C) => (await admin.query<{ b: string | null }>("select public.company_close_block($1, public.app_now_ms()) as b", [t])).rows[0].b;
    const del = (ctx: Parameters<Db["tx"]>[0] = job) => app.tx(ctx, (q) => q.query<{ r: Record<string, unknown> }>("select public.close_company_delete($1) as r", [C]));
    const count = async (sql: string, ...args: unknown[]) => (await admin.query<{ n: number }>(`select count(*)::int as n from ${sql}`, args)).rows[0].n;
    beforeAll(async () => {
      for (const [id, email, person] of [[rita, "rita.moss@platform.example.test", "Rita Moss"], [sam, "sam.okafor@platform.example.test", "Sam Okafor"], [cara, "cara.lin@c.example.test", "Cara Lin"], [cole, "cole.hart@c.example.test", "Cole Hart"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'super', $3)", [rita, sam, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-close', 'Company C', $3), ($2, 'cust-keep', 'Company E', $3)", [C, E, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'employee', 'Active', $4)", [C, cara, cole, now]);
      // the company's workspace, settings, an invitation, a request with a vote, its audit log; and billing the platform keeps
      await app.tx({ tenantId: C, userId: cara }, async (q) => {
        await q.query("insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'evidence', 'EV-C1', $2, $3, $3), ($1, 'risk', 'R-C1', '{\"title\":\"Vendor lock-in\"}', $3, $3)",
          [C, JSON.stringify({ files: [{ path: `${C}/EV/report.pdf` }, { path: `${A}/EV/not-theirs.pdf` }] }), now]);
        await q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, 'Cara Lin', 'evidence.added', 'Report', 'Evidence', 'ws', '198.51.100.9', $2, $3)", [now, C, cara]);
      });
      await admin.query("insert into public.tenant_settings (tenant_id, retention, updated_ms) values ($1, '{}', $2)", [C, now]);
      await admin.query("insert into public.invitations (id, tenant_id, email, role, status, invited_by, created_ms, expires_ms) values ($1, $2, 'new@c.example.test', 'employee', 'Pending', $3, $4, $5)", [randomUUID(), C, cara, now, now + day]);
      const wsA = randomUUID();
      await admin.query("insert into public.approvals (id, tenant_id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain) values ($1, $2, 'q.send', 'Send a questionnaire', 1, '{admin}', $3, 'Pending', $4, $5, 'ws')", [wsA, C, cole, now, now + day]);
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Read every answer')", [wsA, cara, now]);
      await admin.query("insert into public.platform_records (kind, id, tenant_id, data, created_ms, updated_ms) values ('billing-account', $1::text, $1::uuid, '{\"plan\":\"Professional\"}', $2, $2), ('billing-invoice', 'INV-C-1', $1::uuid, '{\"total\":1200}', $2, $2)", [C, now]);
    });

    it("only the purge job may delete, and only after an approved closure by a second super admin and 30 days; the deletion keeps billing; a rerun changes nothing", async () => {
      // only the job
      expect(await code(del({ tenantId: C, userId: cara }))).toBe("42501");
      expect(await code(del(asP(rita)))).toBe("42501");
      expect(await code(del({ ...job, system: "billing-webhook" as never }))).toBe("42501");
      // refused without an approval
      expect(await block()).toBe("no approved closure is open for this company");
      expect(await code(del())).toBe("42501");
      await admin.query("insert into public.platform_records (kind, id, tenant_id, data, created_ms, updated_ms) values ('company-closure', $1::text, $1::uuid, $2, $3, $3)", [C, JSON.stringify({ status: "Window", approvalId: close, previousStatus: "Active" }), now]);
      expect(await block()).toBe("the closure has no approved request");
      await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-company-close', 'Close company C', 1, '{super}', $2, 'Pending', $3, $4, 'admin', $5)", [close, rita, now, now + day, JSON.stringify({ companyId: C })]);
      // closing without a second super admin's vote is refused, even elevated
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Closing company C at contract end', 'OPS-22', $3, $4), ($2, 'Closing company C at contract end', 'OPS-22', $3, $4)", [rita, sam, Date.now() - 1000, Date.now() + 3_500_000]);
      expect(await code(app.tx(asP(sam), (q) => q.query("select public.platform_close_company($1, $2)", [C, close])))).toBe("42501");
      await admin.query("update public.approvals set status = 'Approved' where id = $1", [close]);
      expect(await block()).toBe("the request was not approved by a second super admin");
      // refused by the requester: the approvals guard (0003) never records their vote
      expect(await code(admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Approving my own request')", [close, rita, Date.now()]))).toMatch(/segregation of duties/);
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Contract end confirmed')", [close, sam, Date.now() - 29 * day]);
      expect(await block()).toBe("the company is not suspended for its closure");
      // the approval's own step: an elevated super admin suspends it (not without an elevation)
      expect(await code(app.tx({ tenantId: null, userId: cara, platform: true }, (q) => q.query("select public.platform_close_company($1, $2)", [C, close])))).toBe("42501");
      await admin.query("update public.platform_records set data = jsonb_set(data, '{status}', '\"Cancelled\"'), version = version + 1 where kind = 'company-closure' and id = $1", [C]);
      expect((await app.tx(asP(sam), (q) => q.query<{ p: string }>("select public.platform_close_company($1, $2) as p", [C, close])))[0].p).toBe("Active");
      await admin.query("update public.platform_records set data = jsonb_set(data, '{status}', '\"Window\"'), version = version + 1 where kind = 'company-closure' and id = $1", [C]);
      expect((await admin.query("select status from public.tenants where id = $1", [C])).rows[0].status).toBe("Suspended");
      // during the window: no reactivation over it; the admin (only they, only for themselves) may export; refused before 30 days
      expect((await app.tx(asP(sam), (q) => q.query<{ ok: boolean }>("select public.platform_set_company_status($1, 'Active', 'Customer renewed the contract') as ok", [C])))[0].ok).toBe(false);
      const access = await app.tx({ tenantId: null, userId: cara }, (q) => q.query<{ ref: string; role: string; export_until: string }>("select ref, role, export_until from public.closing_company_access($1)", [cara]));
      expect(access.map((x) => [x.ref, x.role])).toEqual([["cust-close", "admin"]]); expect(Number(access[0].export_until)).toBeGreaterThan(Date.now());
      expect(await app.tx({ tenantId: null, userId: cole }, (q) => q.query("select * from public.closing_company_access($1)", [cole]))).toEqual([]); // an employee
      expect(await app.tx({ tenantId: null, userId: cole }, (q) => q.query("select * from public.closing_company_access($1)", [cara]))).toEqual([]); // someone else
      expect(await block()).toBe("the 30-day export window has not ended");
      expect(await code(del())).toBe("42501");
      expect(await count("public.ws_records where tenant_id = $1", C)).toBe(2);

      // BP-010 (0047): a hold placed in the window stops the deletion on the day, whatever the kind or the shape stored, until it is released
      const retention = (r: object) => admin.query("update public.tenant_settings set retention = $2 where tenant_id = $1", [C, JSON.stringify(r)]);
      const held = { by: "Cara Lin", byId: cara, at: now, reason: "Regulator asked to keep it" };
      await retention({ audit: { hold: held } }); // placed before the 30 days have passed
      expect(await block()).toBe("the 30-day export window has not ended");
      await admin.query("update public.approval_votes set at_ms = $2 where approval_id = $1", [close, Date.now() - 31 * day]);
      expect(await block()).toBe("a legal hold is active (audit)"); expect(await code(del())).toBe("42501");
      await retention({ issues: { months: 48, hold: held }, evidence: { hold: held }, risks: { months: 96 } });
      expect(await block()).toBe("a legal hold is active (evidence, issues)"); expect(await code(del())).toBe("42501");
      expect(await count("public.ws_records where tenant_id = $1", C)).toBe(2); expect(await count("public.audit_log where tenant_id = $1", C)).toBe(2);
      expect((await new PgPlatform(app).companyHolds(rita)).get(C)).toEqual(["evidence", "issues"]); // platform staff: the kinds only
      expect((await app.tx(asP(rita), (q) => new PgPlatform(app).companyHolds(rita, q))).has(E)).toBe(false); // inside a decision's transaction too
      for (const ctx of [asP(cara), { tenantId: C, userId: cara }, job]) expect(await code(app.tx(ctx, (q) => q.query("select * from public.platform_company_holds()")))).toBe("42501");
      await retention({ issues: { months: 48 } }); // both released: the changed period stays, the other kinds go

      // after 30 days: deleted, platform entry first, billing kept
      expect(await block()).toBeNull();
      const before = (await admin.query<{ n: string }>("select max(seq) as n from public.audit_log")).rows[0].n;
      const r = await new PgPlatform(app).deleteClosedCompany(C);
      expect(r).toMatchObject({ tenantId: C, deleted: true, already: false, paths: [`${C}/EV/report.pdf`] });
      expect(r.result).toMatchObject({ records: 2, memberships: 2, invitations: 1, requests: 1, settings: 1, auditEntries: 2 }); // evidence.added and tenant.closing
      for (const t of ["ws_records", "ws_counters", "approvals", "invitations", "memberships", "tenant_settings", "audit_log"]) expect(await count(`public.${t} where tenant_id = $1`, C), t).toBe(0);
      expect(await count("public.audit_chain where scope = $1", C)).toBe(0);
      expect((await admin.query("select status from public.tenants where id = $1", [C])).rows[0].status).toBe("Closed");
      expect(await count("public.platform_records where tenant_id = $1 and kind like 'billing-%'", C)).toBe(2);
      expect((await admin.query("select data->>'status' as s from public.platform_records where kind = 'company-closure' and id = $1", [C])).rows[0].s).toBe("Deleted");
      const plog = (await admin.query("select action from public.audit_log where seq > $1 and tenant_id is null order by seq", [before])).rows.map((x) => x.action);
      expect(plog).toEqual(["platform.company.deleting", "platform.company.deleted"]);
      expect((await admin.query("select public.audit_verify('platform') as bad")).rows[0].bad).toBeNull();
      expect((await app.tx(ctxA(), (q) => q.query<{ bad: string | null }>("select public.company_audit_verify() as bad")))[0].bad).toBeNull(); // another company's chain
      expect(await count("public.memberships where tenant_id = $1", A)).toBeGreaterThan(0);
      // idempotent: a second run changes nothing
      const last = (await admin.query<{ n: string }>("select max(seq) as n from public.audit_log")).rows[0].n;
      const again = await new PgPlatform(app).deleteClosedCompany(C);
      expect(again).toMatchObject({ deleted: false, already: true, paths: [] });
      expect((await admin.query<{ n: string }>("select max(seq) as n from public.audit_log")).rows[0].n).toBe(last); // not even a log entry
      expect(await count("public.audit_log where action = 'platform.company.deleted'")).toBe(1);
      // the audit log stays append-only for everyone else
      expect(await code(admin.query("delete from public.audit_log where tenant_id = $1", [A]))).toMatch(/append-only/);
    });

    it("a cancellation needs a second super admin and gives the company back its status; the functions are the application role's only", async () => {
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [E]);
      await admin.query("insert into public.platform_records (kind, id, tenant_id, data, created_ms, updated_ms) values ('company-closure', $1::text, $1::uuid, $2, $3, $3)", [E, JSON.stringify({ status: "Window", approvalId: randomUUID(), previousStatus: "Active" }), now]);
      await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-company-close-cancel', 'Cancel closing E', 1, '{super}', $2, 'Approved', $3, $4, 'admin', $5)", [cancel, rita, now, now + day, JSON.stringify({ companyId: E })]);
      expect(await code(app.tx(asP(sam), (q) => q.query("select public.platform_cancel_company_close($1, $2)", [E, cancel])))).toBe("42501"); // no second super admin's vote
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Customer renewed the contract')", [cancel, sam, Date.now()]);
      expect(await code(app.tx({ tenantId: null, userId: cara, platform: true }, (q) => q.query("select public.platform_cancel_company_close($1, $2)", [E, cancel])))).toBe("42501"); // not an elevated super admin
      expect((await app.tx(asP(sam), (q) => q.query<{ b: string }>("select public.platform_cancel_company_close($1, $2) as b", [E, cancel])))[0].b).toBe("Active");
      expect((await admin.query("select status from public.tenants where id = $1", [E])).rows[0].status).toBe("Active");
      const priv = async (role: string, fn: string) => (await admin.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, fn])).rows[0].ok;
      for (const fn of ["public.close_company_delete(uuid)", "public.company_close_block(uuid, bigint)", "public.platform_close_company(uuid, uuid)", "public.platform_cancel_company_close(uuid, uuid)", "public.closing_company_access(uuid)"]) {
        expect(await priv("selvara_app", fn), fn).toBe(true);
        for (const r of ["anon", "authenticated", "service_role"]) expect(await priv(r, fn), `${r} ${fn}`).toBe(false);
      }
      expect(await priv("selvara_app", "public.company_close_approved_ms(uuid, text)")).toBe(false);
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
    });

    it("is safe to run again", async () => {
      for (const f of ["0022_company_closure.sql", "0024_audit_structured.sql", "0047_closure_hold_scheduler_run.sql"]) await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8")); // 0024 replaces 0022's append-only guard and 0047 its company_close_block: run again in order
      expect((await admin.query("select has_function_privilege('selvara_app', 'public.company_held_kinds(uuid)', 'execute') as ok")).rows[0].ok).toBe(false); // internal
      expect((await admin.query("select status from public.tenants where id = $1", [C])).rows[0].status).toBe("Closed");
    });
  });

  describe("signed audit checkpoint: every head for the job, the check for platform staff (0023, LOG-05)", () => {
    const F = randomUUID(); const fay = randomUUID(); // a company with a chain of its own and its admin
    const job = { tenantId: null, userId: null, platform: true, system: "retention-purge" as const };
    const plat = () => new PgPlatform(app);
    type Head = { scope: string; companyRef: string; n: number; hash: string };
    const heads = () => app.tx(job, (q) => q.query<{ h: Head[] }>("select public.audit_checkpoint_heads() as h")).then((r) => r[0].h);
    const writeF = (n: number, tag: string) => app.tx({ tenantId: F, userId: fay }, async (q) => { for (let i = 0; i < n; i++) await q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, 'Fay Lund', 'checkpoint.test', $2, 'Test', 'ws', '198.51.100.7', $3, $4)", [now + i, `${tag} ${i}`, F, fay]); });
    const raw = async (sql: string, args: unknown[]) => { // a database owner, past the append-only trigger
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      try { await admin.query(sql, args); } finally { await admin.query("alter table public.audit_log enable trigger audit_log_no_change"); }
    };
    const lineF = async (cp: Head[]) => (await plat().checkCheckpoint(drew, cp)).find((l) => l.scope === F)!;
    let cp: Head[] = [];
    beforeAll(async () => {
      await admin.query("insert into auth.users (id, email) values ($1, 'fay@f.example.test')", [fay]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'fay@f.example.test', 'Fay Lund', 'Active', $2)", [fay, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-f', 'Company F', $2)", [F, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [F, fay, now]);
      await writeF(5, "first");
    });

    it("audit_checkpoint_heads: every chain's head, platform first, for the purge job only", async () => {
      cp = await heads();
      const chains = (await admin.query<{ scope: string; n: string; last_hash: string }>("select scope, n, last_hash from public.audit_chain where n > 0")).rows;
      expect(cp).toHaveLength(chains.length);
      expect(cp[0]).toMatchObject({ scope: "platform", companyRef: "platform" });
      for (const c of chains) expect(cp.find((h) => h.scope === c.scope)).toMatchObject({ n: Number(c.n), hash: c.last_hash });
      expect(cp.find((h) => h.scope === F)).toMatchObject({ companyRef: "cust-f", n: 5 });
      const refs = cp.slice(1).map((h) => h.companyRef); expect(refs).toEqual([...refs].sort());
      expect(await plat().checkpointHeads(Date.now())).toEqual(cp);
      for (const ctx of [{ tenantId: F, userId: fay }, { tenantId: null, userId: drew, platform: true }, { tenantId: null, userId: null, platform: true, system: "billing-webhook" as const }, { tenantId: F, userId: fay, system: "retention-purge" as const }]) {
        expect(await code(app.tx(ctx, (q) => q.query("select public.audit_checkpoint_heads()")))).toBe("42501");
      }
    });

    it("platform_audit_checkpoint_check: intact, then removed, rewound, rewritten and changed-before-the-head chains, per scope", async () => {
      const all = await plat().checkCheckpoint(drew, cp);
      expect(all.map((l) => l.companyRef)).toEqual(cp.map((h) => h.companyRef));
      for (const s of ["platform", F]) expect(all.find((l) => l.scope === s)).toMatchObject({ contained: true, reason: "ok", chain: { firstBad: null } });
      // each line agrees with the chain's own verification (company D's chain was broken by the 0020 tests above)
      for (const l of all) expect(l.contained).toBe((await admin.query("select public.audit_verify($1) as bad", [l.scope])).rows[0].bad === null);
      const f = cp.find((h) => h.scope === F)!;
      // the newest entry removed, audit_chain left alone: the entry is missing
      const saved = (await admin.query("select * from public.audit_log where tenant_id = $1 and chain_n = 5", [F])).rows[0];
      await raw("delete from public.audit_log where tenant_id = $1 and chain_n = 5", [F]);
      expect(await lineF(cp)).toMatchObject({ contained: false, reason: "missing" });
      // and the head rewound with it: beyond the head
      const four = (await admin.query("select hash from public.audit_log where tenant_id = $1 and chain_n = 4", [F])).rows[0].hash;
      await admin.query("update public.audit_chain set n = 4, last_hash = $2 where scope = $1", [F, four]);
      expect(await lineF(cp)).toMatchObject({ contained: false, reason: "beyond-head", chain: { firstBad: null } });
      // a new entry 5 in its place: the chain verifies inside the database, the checkpoint says it was rewritten
      await writeF(1, "rewritten");
      expect(await lineF(cp)).toMatchObject({ contained: false, reason: "hash-differs", chain: { firstBad: null } });
      expect(saved.hash).toBe(f.hash);
      // a new checkpoint holds the chain as it is now; then an earlier entry is changed: the head is there, the chain is not intact up to it
      const cp2 = await heads(); expect(await lineF(cp2)).toMatchObject({ contained: true, reason: "ok" });
      await raw("update public.audit_log set target = 'changed by the owner' where tenant_id = $1 and chain_n = 2", [F]);
      expect(await lineF(cp2)).toMatchObject({ contained: false, reason: "broken-before", chain: { firstBad: 2 } });
      // a scope this database does not have, and a company deleted at the end of its contract
      const stranger = randomUUID();
      expect((await plat().checkCheckpoint(drew, [{ scope: stranger, companyRef: "x", n: 3, hash: "a".repeat(64) }]))[0]).toMatchObject({ contained: false, reason: "no-chain", companyStatus: null });
      await admin.query("delete from public.audit_chain where scope = $1", [F]); await admin.query("update public.tenants set status = 'Closed' where id = $1", [F]);
      expect(await lineF(cp)).toMatchObject({ contained: false, reason: "no-chain", companyStatus: "Closed" });
    });

    it("platform staff only; malformed lines are refused; the functions belong to the application role alone", async () => {
      const check = (ctx: Parameters<Db["tx"]>[0], v: unknown) => app.tx(ctx, (q) => q.query("select public.platform_audit_checkpoint_check($1::jsonb)", [JSON.stringify(v)]));
      const one = [{ scope: "platform", n: 1, hash: "a".repeat(64) }];
      expect(await code(check({ tenantId: A, userId: alex }, one))).toBe("42501");
      expect(await code(check(job, one))).toBe("42501"); // the job has no person, so no platform role
      expect(await code(check({ tenantId: null, userId: alex, platform: true }, one))).toBe("42501"); // not platform staff
      const staff = { tenantId: null, userId: drew, platform: true };
      for (const bad of [{ scope: "platform" }, [{ scope: "platform", n: "1", hash: "a".repeat(64) }], [{ scope: "platform", n: 1.5, hash: "a".repeat(64) }], [{ scope: "platform", n: 1, hash: "XYZ" }], [{ scope: "", n: 1, hash: "a".repeat(64) }],
        [{ scope: randomUUID(), n: 0, hash: "a".repeat(64) }], Array.from({ length: 10_001 }, () => one[0])]) {
        expect(await code(check(staff, bad))).toBe("22023");
      }
      const exposed = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role')) r(rolname)
        where p.proname in ('audit_checkpoint_heads', 'platform_audit_checkpoint_check') and p.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows;
      expect(exposed).toEqual([]);
      const granted = (await admin.query(`select p.proname from pg_proc p where p.proname in ('audit_checkpoint_heads', 'platform_audit_checkpoint_check') and p.pronamespace = 'public'::regnamespace
        and has_function_privilege('selvara_app', p.oid, 'execute') order by 1`)).rows.map((x) => x.proname);
      expect(granted).toEqual(["audit_checkpoint_heads", "platform_audit_checkpoint_check"]);
      const defs = (await admin.query(`select p.proname, p.prosecdef, p.proconfig from pg_proc p where p.proname in ('audit_checkpoint_heads', 'platform_audit_checkpoint_check') and p.pronamespace = 'public'::regnamespace`)).rows;
      for (const x of defs) { expect(x.prosecdef).toBe(true); expect(x.proconfig).toEqual(["search_path=public, pg_temp"]); }
    });

    it("is safe to run again", async () => {
      await admin.query(readFileSync(path.join(MIGRATIONS, "0023_audit_checkpoint.sql"), "utf8"));
      expect((await admin.query("select count(*)::int as n from public.schema_version where version = 23")).rows[0].n).toBe(1);
      expect((await heads()).find((h) => h.scope === "platform")).toBeTruthy();
      expect((await plat().checkCheckpoint(drew, cp.filter((h) => h.scope === "platform")))[0]).toMatchObject({ scope: "platform" });
    });
  });

  describe("the daily check of every audit chain, for the scheduled jobs only (0048, BP-032)", () => {
    const G = randomUUID(); const gus = randomUUID(); // a company with a chain of its own and its admin
    const job = { tenantId: null, userId: null, platform: true, system: "retention-purge" as const };
    const plat = () => new PgPlatform(app); const step = (full: boolean, max: number) => plat().auditChainStep(G, full, max);
    const due = async () => (await plat().auditChainDue()).find((c) => c.scope === G);
    const writeG = (n: number) => app.tx({ tenantId: G, userId: gus }, async (q) => { for (let i = 0; i < n; i++) await q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, 'Gus Test', 'chain.test', $2, 'Test', 'ws', '198.51.100.7', $3, $4)", [now + i, `entry ${i}`, G, gus]); });
    const raw = async (sql: string, args: unknown[]) => { // a database owner, past the append-only trigger
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      try { await admin.query(sql, args); } finally { await admin.query("alter table public.audit_log enable trigger audit_log_no_change"); }
    };
    /** The approved repair: as drew, a platform super admin, with a live elevation. */
    const clear = async (at: number, elevated = true) => {
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
      if (elevated) await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Audit chain repair test', 'SEC-32', $2, $3)", [drew, Date.now() - 1000, Date.now() + 3500_000]);
      try { return await app.tx({ tenantId: null, userId: drew, platform: true }, (q) => plat().auditChainClear(q, drew, G, at)); }
      finally { await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null"); }
    };
    const repaired = async () => { expect(await clear((await due())!.broken!.at)).toBe(true); };
    const target = (n: number, text: string) => raw("update public.audit_log set target = $3 where tenant_id = $1 and chain_n = $2", [G, n, text]);
    beforeAll(async () => {
      await admin.query("insert into auth.users (id, email) values ($1, 'gus@g49.example.test')", [gus]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'gus@g49.example.test', 'Gus Test', 'Active', $2)", [gus, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-g49', 'Company G', $2)", [G, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [G, gus, now]);
      await writeG(5);
    });
    afterAll(async () => { // no broken chain is left for the tests below
      await admin.query("delete from public.audit_chain where scope = $1", [G]); await admin.query("update public.tenants set status = 'Closed' where id = $1", [G]);
      await admin.query("delete from public.platform_records where kind = 'audit-chain-check'");
    });

    it("verifies in steps, keeps its place, and then reads the new entries only", async () => {
      expect(await due()).toEqual({ scope: G, companyRef: "cust-g49", tailAt: null, fullAt: null, fullOpen: false, broken: null, acceptedAt: null });
      expect(await step(true, 2)).toEqual({ firstBad: null, reason: null, entries: 2, done: false });
      expect(await due()).toMatchObject({ tailAt: null, fullAt: null, fullOpen: true });
      expect(await step(true, 2)).toMatchObject({ entries: 2, done: false });
      expect(await step(true, 2)).toEqual({ firstBad: null, reason: null, entries: 1, done: true });
      const d1 = (await due())!; expect(d1.fullOpen).toBe(false); expect(d1.fullAt).toBeGreaterThan(0); expect(d1.tailAt).toBe(d1.fullAt);
      await writeG(2); expect(await step(false, 100)).toEqual({ firstBad: null, reason: null, entries: 2, done: true });
      expect(await step(false, 100)).toEqual({ firstBad: null, reason: null, entries: 0, done: true });
      expect((await plat().auditChainStep("platform", true, 10_000)).firstBad).toBeNull();
    });
    it("agrees with audit_chain_status on every other chain, structured and redacted entries included", async () => {
      for (const c of (await plat().auditChainDue()).filter((x) => x.scope !== G)) {
        const full = (await admin.query("select public.audit_chain_status($1) as c", [c.scope])).rows[0].c;
        const w = (await admin.query("select public.audit_chain_walk($1, 0, repeat('0', 64), 10000) as w", [c.scope])).rows[0].w;
        expect({ firstBad: w.firstBad, reason: w.reason }, c.scope).toEqual({ firstBad: full.firstBad, reason: full.reason });
      }
    });
    it("finds a new entry that was changed, an old one at the full check only, removed entries and a rewritten head; it stays broken until its repair is recorded", async () => {
      const was = async (n: number) => (await admin.query("select target from public.audit_log where tenant_id = $1 and chain_n = $2", [G, n])).rows[0].target as string;
      await writeG(1); const t8 = await was(8); await target(8, "changed");
      expect(await step(false, 100)).toMatchObject({ firstBad: 8, reason: "entry", done: false }); expect(await step(false, 100)).toMatchObject({ firstBad: 8 });
      await target(8, t8); expect(await step(false, 100)).toEqual({ firstBad: 8, reason: "entry", entries: 0, done: false }); // it verifies again: still broken
      expect(await step(true, 100)).toMatchObject({ firstBad: 8 }); const found = (await due())!.broken!; expect(found).toMatchObject({ n: 8, reason: "entry" });
      expect(await code(clear(found.at, false))).toBe("42501"); expect(await clear(found.at - 1)).toBe(false); await repaired(); expect(await clear(found.at)).toBe(false);
      expect(await due()).toMatchObject({ broken: null, tailAt: null, fullAt: null, acceptedAt: expect.any(Number) }); // so the next run verifies all of it
      expect(await step(true, 100)).toMatchObject({ firstBad: null, entries: 8, done: true });
      const t2 = await was(2); await target(2, "changed");
      expect((await step(false, 100)).firstBad).toBeNull(); expect(await step(true, 100)).toMatchObject({ firstBad: 2, reason: "entry" });
      await target(2, t2); await repaired(); expect(await step(true, 100)).toMatchObject({ firstBad: null, done: true });
      const head = (await admin.query("select n, last_hash from public.audit_chain where scope = $1", [G])).rows[0];
      await admin.query("update public.audit_chain set n = n + 1 where scope = $1", [G]); expect(await step(false, 100)).toMatchObject({ firstBad: 9, reason: "head-ahead" });
      await admin.query("update public.audit_chain set n = n - 1 where scope = $1", [G]); await repaired(); expect((await step(true, 100)).firstBad).toBeNull();
      await admin.query("update public.audit_chain set n = $2, last_hash = $3 where scope = $1", [G, head.n, "a".repeat(64)]); expect(await step(false, 100)).toMatchObject({ firstBad: 8, reason: "head-hash" });
      await admin.query("update public.audit_chain set last_hash = $2 where scope = $1", [G, head.last_hash]); await repaired(); expect((await step(true, 100)).firstBad).toBeNull();
    });
    it("a chain rewritten whole, head included, is found by the tail check and by the full check, and stays broken on every later run", async () => {
      const forge = async (text: string) => { // the entries again with their own hashes, by the triggers, as a database owner could
        await raw("delete from public.audit_log where tenant_id = $1", [G]); await admin.query("delete from public.audit_chain where scope = $1", [G]);
        await admin.query(`insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) select $3::bigint + i, 'Gus Test', 'chain.test', $4, 'Test', 'ws', '198.51.100.7', $1, $2 from generate_series(1, 8) i order by i`, [G, gus, now, text]);
        expect((await admin.query("select public.audit_chain_status($1) as c", [G])).rows[0].c.firstBad).toBeNull(); // it verifies on its own
      };
      await forge("forged once"); expect(await step(true, 100)).toMatchObject({ firstBad: 8, reason: "hash-differs", done: false });
      for (const full of [true, false, true]) expect(await step(full, 100)).toMatchObject({ firstBad: 8, reason: "hash-differs" });
      await repaired(); expect(await step(true, 100)).toMatchObject({ firstBad: null, done: true });
      await forge("forged twice"); expect(await step(false, 100)).toMatchObject({ firstBad: 8, reason: "hash-differs" }); expect(await step(true, 100)).toMatchObject({ firstBad: 8 });
      await repaired(); expect(await step(true, 100)).toMatchObject({ firstBad: null, done: true });
    });
    it("compares with an earlier checkpoint's lines; a company closed and deleted is left out", async () => {
      const line = async () => { const h = (await admin.query("select n, last_hash from public.audit_chain where scope = $1", [G])).rows[0]; return { scope: G, companyRef: "cust-g49", n: Number(h.n), hash: String(h.last_hash) }; };
      const cp = await line(); expect(await plat().auditChainAnchors([cp])).toEqual([]);
      expect(await plat().auditChainAnchors([{ ...cp, hash: "b".repeat(64) }])).toEqual([{ scope: G, companyRef: "cust-g49", n: cp.n, reason: "hash-differs" }]);
      expect((await due())!.broken).toMatchObject({ n: cp.n, reason: "checkpoint: hash-differs" }); expect((await step(true, 100)).firstBad).toBe(cp.n); // recorded: a clean pass does not remove it
      expect(await plat().auditChainAnchors([{ ...cp, n: cp.n + 5 }])).toMatchObject([{ scope: G, reason: "beyond-head" }]); expect((await due())!.broken!.reason).toBe("checkpoint: hash-differs"); // the first one stays
      await repaired(); expect((await step(true, 100)).firstBad).toBeNull();
      await raw("delete from public.audit_log where tenant_id = $1", [G]); await admin.query("delete from public.audit_chain where scope = $1", [G]);
      expect(await due()).toBeDefined(); expect((await step(false, 100)).reason).toBe("missing"); expect(await plat().auditChainAnchors([cp])).toHaveLength(1); // gone, and the company is not closed
      await admin.query("update public.tenants set status = 'Closed' where id = $1", [G]);
      expect(await due()).toBeUndefined(); expect(await plat().auditChainAnchors([cp])).toEqual([]);
    });
    it("only the scheduled jobs may call them, the walk is internal, bad input is refused, and the file is safe to run again", async () => {
      const calls = ["select public.audit_chain_check_due()", "select public.audit_chain_check_step('platform', true, 10)", "select public.audit_chain_check_anchors('[]'::jsonb)"];
      for (const ctx of [{ tenantId: A, userId: alex }, { tenantId: null, userId: drew, platform: true }, { tenantId: null, userId: null, platform: true, system: "billing-webhook" as const }, { tenantId: A, userId: alex, system: "retention-purge" as const }]) {
        for (const sql of calls) expect(await code(app.tx(ctx, (q) => q.query(sql))), sql).toBe("42501");
      }
      expect(await code(app.tx(job, (q) => q.query("select public.audit_chain_walk('platform', 0, repeat('0', 64), 10)")))).toBe("42501");
      expect(await code(plat().auditChainStep("platform", true, 0))).toBe("22023"); expect(await code(plat().auditChainStep("", true, 10))).toBe("22023");
      expect(await code(app.tx(job, (q) => q.query(`select public.audit_chain_check_anchors('[{"scope":"platform"}]'::jsonb)`)))).toBe("22023");
      await admin.query(readFileSync(path.join(MIGRATIONS, "0048_audit_chain_daily_check.sql"), "utf8"));
      expect((await admin.query("select count(*)::int as n from public.schema_version where version = 49")).rows[0].n).toBe(1);
      const fns = ["audit_chain_walk(text, bigint, text, integer)", "audit_chain_check_due()", "audit_chain_check_step(text, boolean, integer)", "audit_chain_check_anchors(jsonb)", "audit_chain_check_clear(text, bigint)"];
      for (const fn of fns) for (const role of ["anon", "authenticated", "service_role", "selvara_app"]) {
        expect((await admin.query("select has_function_privilege($1, $2, 'execute') as ok", [role, `public.${fn}`])).rows[0].ok, `${role} ${fn}`).toBe(role === "selvara_app" && fn !== fns[0]);
      }
    });
  });

  describe("structured audit entries, chain version 3 (0024, WS7)", () => {
    const D = randomUUID(); const dana = randomUUID(), quinn = randomUUID(); // a company of its own: Dana (admin) and Quinn (owner)
    let ws: PgWsStore;
    const me = (userId: string, name: string, role = "admin"): Actor => ({ id: userId, name, role, tenantId: D, ip: "198.51.100.40" });
    const verifyD = async () => (await admin.query("select public.audit_verify($1) as bad", [D])).rows[0].bad;
    const rows = async () => (await admin.query("select chain_n, hash_v, record_kind, record_id, on_behalf_of, changes, pii_salt is not null as salted from public.audit_log where tenant_id = $1 order by chain_n", [D])).rows;
    const raw = async (sql: string, args: unknown[]) => { // a database owner, past the append-only trigger
      await admin.query("alter table public.audit_log disable trigger audit_log_no_change");
      try { await admin.query(sql, args); } finally { await admin.query("alter table public.audit_log enable trigger audit_log_no_change"); }
    };
    beforeAll(async () => {
      for (const [id, email, name] of [[dana, "dana@d.example.test", "Dana Reyes"], [quinn, "quinn@d.example.test", "Quinn Doyle"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-nw', 'Northwind Payments', $2)", [D, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'owner', 'Active', $4)", [D, dana, quinn, now]);
      ws = new PgWsStore(app, new MemoryStore(() => Date.now()));
      // an entry as 0003 wrote it (version 1) and one as 0014 wrote it (version 2), each with the chain trigger set aside for that row
      await admin.query("alter table public.audit_log disable trigger audit_log_chain");
      const h1 = (await admin.query(`select encode(sha256(convert_to(concat_ws(chr(31), $1::text, '1', repeat('0', 64), $2::text, $3::text, 'Dana Reyes', 'risk.created', 'R-1: Vendor lock-in', 'Control', 'ws', '198.51.100.1', '', ''), 'UTF8')), 'hex') as h`, [D, String(now), dana])).rows[0].h;
      await admin.query("insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id, chain_n, prev_hash, hash) values ($1, 'Dana Reyes', 'risk.created', 'R-1: Vendor lock-in', 'Control', 'ws', '198.51.100.1', $2, $3, 1, repeat('0', 64), $4)", [now, D, dana, h1]);
      const salt = randomBytes(16);
      const pii = (await admin.query("select public.audit_pii_hash($1, 'Dana Reyes', 'R-1: Open → In review', '198.51.100.1') as p", [salt])).rows[0].p;
      const h2 = (await admin.query("select public.audit_hash_v2($1, 2, $2, $3, $4, 'risk.submitted', 'Control', 'ws', null, null, $5) as h", [D, h1, now + 1, dana, pii])).rows[0].h;
      await admin.query("insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id, chain_n, prev_hash, hash, hash_v, pii_salt, pii_hash) values ($1, 'Dana Reyes', 'risk.submitted', 'R-1: Open → In review', 'Control', 'ws', '198.51.100.1', $2, $3, 2, $4, $5, 2, $6, $7)", [now + 1, D, dana, h1, h2, salt, pii]);
      await admin.query("insert into public.audit_chain (scope, n, last_hash) values ($1, 2, $2)", [D, h2]);
      await admin.query("alter table public.audit_log enable trigger audit_log_chain");
    });

    it("version 1 and 2 entries still verify beside version 3 entries, which carry the record, the delegator and the changes", async () => {
      expect(await verifyD()).toBeNull();
      const committed: Committed[] = [];
      await ws.tx({ ...me(dana, "Dana Reyes"), committed }, Date.now(), async (t) => {
        await t.insert("risk", "R-2", { id: "R-2", title: "Card data in logs", status: "Open", ownerId: dana });
        await t.audit("risk.created", "R-2: Card data in logs");
        const r = (await t.get<{ status: string; ownerId: string }>("risk", "R-2"))!;
        await t.update("risk", "R-2", { ...r.data, status: "In review", ownerId: quinn }, r.version);
        await t.audit("risk.submitted", "R-2 submitted for review", "Control", false, { onBehalfOf: quinn, changes: { note: { from: null, to: "Reviewed with Quinn Doyle" } } });
        await t.audit("evidence.viewed.elsewhere", "no record here", "Control", false, { record: null });
      });
      const rs = await rows();
      expect(rs.map((r) => [Number(r.chain_n), r.hash_v])).toEqual([[1, 1], [2, 2], [3, 3], [4, 3], [5, 3]]);
      expect(rs[2]).toMatchObject({ record_kind: "risk", record_id: "R-2", on_behalf_of: null, changes: { status: { from: null, to: "Open" }, ownerId: { from: null, to: dana } }, salted: true });
      expect(rs[3]).toMatchObject({ record_kind: "risk", record_id: "R-2", on_behalf_of: quinn,
        changes: { status: { from: "Open", to: "In review" }, ownerId: { from: dana, to: quinn }, note: { from: null, to: "Reviewed with Quinn Doyle" } } });
      expect(rs[4]).toMatchObject({ record_kind: null, record_id: null, changes: null });
      expect(await verifyD()).toBeNull();
      // after the commit, each entry is handed on with the record it names, as stored (WS1: the delegation expiries to tell are read from these)
      expect(committed).toEqual([{ action: "risk.created", target: "R-2: Card data in logs", recordKind: "risk", recordId: "R-2" },
        { action: "risk.submitted", target: "R-2 submitted for review", recordKind: "risk", recordId: "R-2" }, { action: "evidence.viewed.elsewhere", target: "no record here" }]);
      // the record's Activity reads its own entries by index, and the older entries by their text
      const act = await ws.tx(me(dana, "Dana Reyes"), Date.now(), (t) => t.recordAudit({ kind: "risk", id: "R-2", legacy: ["risk."], before: null, limit: 50 }));
      expect(act.map((e) => e.chainN)).toEqual([4, 3]);
      const old = await ws.tx(me(dana, "Dana Reyes"), Date.now(), (t) => t.recordAudit({ kind: "risk", id: "R-1", legacy: ["risk."], before: null, limit: 50 }));
      expect(old.map((e) => [e.chainN, e.v])).toEqual([[2, 2], [1, 1]]);
      expect(await app.tx({ tenantId: A, userId: alex }, (q) => q.query("select seq from audit_log where tenant_id = $1", [D]))).toEqual([]); // another company sees none of it
      expect((await admin.query("select indexdef from pg_indexes where indexname = 'audit_log_record'")).rows[0].indexdef).toMatch(/\(tenant_id, record_kind, record_id, seq\)/);
    });

    it("the company audit log's page carries the delegator (on_behalf_of) of each entry that has one, as the app reads it (WS1)", async () => {
      const page = await ws.tx(me(dana, "Dana Reyes"), Date.now(), (t) => t.auditPage(null, 50));
      expect(page.map((e) => [e.chainN, e.onBehalfOf ?? null])).toEqual([[5, null], [4, quinn], [3, null], [2, null], [1, null]]);
      expect(page.filter((e) => "onBehalfOf" in e).map((e) => e.chainN)).toEqual([4]); // only where there is one
      expect((await ws.tx(me(dana, "Dana Reyes"), Date.now(), (t) => t.auditPage(5, 1))).map((e) => [e.chainN, e.onBehalfOf])).toEqual([[4, quinn]]);
      // another company's page holds none of it
      expect(await ws.tx({ id: alex, name: "Alex Kim", role: "admin", tenantId: A, ip: "198.51.100.40" }, Date.now(), async (t) => (await t.auditPage(null, 500)).filter((e) => e.onBehalfOf === quinn))).toEqual([]);
    });

    it("changing the record, the delegator or the changes of an entry, or giving an older entry any of them, breaks verification", async () => {
      for (const [col, val, n] of [["record_id", "R-9", 3], ["record_kind", "issue", 3], ["on_behalf_of", dana, 4], ["changes", JSON.stringify({ status: { from: "Open", to: "Closed" } }), 4],
        ["record_id", "R-1", 2], ["changes", "{}", 1]] as [string, string, number][]) {
        const before = (await admin.query(`select ${col} as v, record_kind as k from public.audit_log where tenant_id = $1 and chain_n = $2`, [D, n])).rows[0];
        const extra = col === "record_id" && before.k == null ? ", record_kind = 'risk'" : "";
        await raw(`update public.audit_log set ${col} = $3${extra} where tenant_id = $1 and chain_n = $2`, [D, n, val]);
        expect(Number(await verifyD()), `${col} on entry ${n}`).toBe(n);
        await raw(`update public.audit_log set ${col} = $3${extra ? ", record_kind = null" : ""} where tenant_id = $1 and chain_n = $2`, [D, n, before.v]);
      }
      expect(await verifyD()).toBeNull();
      // the database refuses half a reference and malformed changes
      expect(await code(app.tx({ tenantId: D, userId: dana }, (q) => q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, record_kind) values (1, 'Dana Reyes', 'x.y', 't', 'Control', 'ws', '-', $1, 'risk')", [D])))).toBe("23514");
      expect(await code(app.tx({ tenantId: D, userId: dana }, (q) => q.query("insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, changes) values (1, 'Dana Reyes', 'x.y', 't', 'Control', 'ws', '-', $1, '[1]')", [D])))).toBe("23514");
      // nobody changes an entry, not even inside a redaction, except its personal fields
      await expect(admin.query("update public.audit_log set record_id = 'R-3' where tenant_id = $1 and chain_n = 4", [D])).rejects.toThrow(/append-only/);
      await admin.query("begin"); await admin.query("select set_config('app.audit_redact', 'on', true)");
      await expect(admin.query("update public.audit_log set record_id = 'R-3', pii_salt = null, redacted_ms = 1 where tenant_id = $1 and chain_n = 4", [D])).rejects.toThrow(/append-only/);
      await admin.query("rollback");
    });

    it("erasing a person rewrites their name in a version 3 entry's changes and target; the record and the ids stay; the chain still verifies", async () => {
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Erasure test elevation', 'OPS-24', $2, $3)", [drew, Date.now(), Date.now() + 3600_000]);
      const n = await app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query<{ n: number }>("select public.audit_redact_person($1, $2, $3, $4) as n", [quinn, ["Quinn Doyle"], ["quinn@d.example.test"], "Former member · M-0d0e0f"]));
      expect(Number(n[0].n)).toBe(1); // the entry whose changes name Quinn
      const e = (await admin.query("select record_kind, record_id, on_behalf_of, changes, pii_salt is null as shredded, redacted_ms is not null as redacted from public.audit_log where tenant_id = $1 and chain_n = 4", [D])).rows[0];
      expect(e).toMatchObject({ record_kind: "risk", record_id: "R-2", on_behalf_of: quinn, shredded: true, redacted: true });
      expect(e.changes.note).toEqual({ from: null, to: "Reviewed with Former member · M-0d0e0f" });
      expect(e.changes.ownerId).toEqual({ from: dana, to: quinn }); // ids are pseudonymous: the profile is pseudonymised by the erasure itself (0015)
      expect(await verifyD()).toBeNull();
      // a redacted entry's changes are trusted through pii_hash, which the chain covers; its record still is not
      await raw("update public.audit_log set record_id = 'R-7' where tenant_id = $1 and chain_n = 4", [D]);
      expect(Number(await verifyD())).toBe(4);
      await raw("update public.audit_log set record_id = 'R-2' where tenant_id = $1 and chain_n = 4", [D]);
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
    });

    it("the signed checkpoint's heads and check cover version 3 chains; running 0024 again changes nothing", async () => {
      const heads = await app.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query<{ h: { scope: string; companyRef: string; n: number; hash: string }[] }>("select public.audit_checkpoint_heads() as h")).then((r) => r[0].h);
      const mine = heads.find((h) => h.scope === D)!; expect(mine.n).toBe(5);
      expect((await new PgPlatform(app).checkCheckpoint(drew, [mine]))[0]).toMatchObject({ scope: D, contained: true, reason: "ok" });
      await admin.query(readFileSync(path.join(MIGRATIONS, "0024_audit_structured.sql"), "utf8"));
      expect((await admin.query("select count(*)::int as n from public.schema_version where version = 24")).rows[0].n).toBe(1);
      expect(await verifyD()).toBeNull();
      expect((await rows()).map((r) => r.hash_v)).toEqual([1, 2, 3, 3, 3]);
    });
  });

  describe("server stamps on every record (0025, WS7)", () => {
    const E = randomUUID(); const eli = randomUUID(), fin = randomUUID();
    let ws: PgWsStore;
    const me = (userId: string, name: string): Actor => ({ id: userId, name, role: "admin", tenantId: E, ip: "198.51.100.41" });
    const row = async (id: string) => (await admin.query("select created_ms, created_by, created_backfilled, updated_ms, updated_by, version from public.ws_records where tenant_id = $1 and id = $2", [E, id])).rows[0];
    beforeAll(async () => {
      for (const [id, email, name] of [[eli, "eli@e.example.test", "Eli Marsh"], [fin, "fin@e.example.test", "Fin Okafor"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-stamps', 'Company E', $2)", [E, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'owner', 'Active', $4)", [E, eli, fin, now]);
      ws = new PgWsStore(app, new MemoryStore(() => Date.now()));
    });

    it("the database sets who created and changed a record; get and list return the stamps; a browser's `_stamps` are never stored", async () => {
      const t0 = Date.now() - 60_000;
      await ws.tx(me(eli, "Eli Marsh"), t0, async (t) => { await t.insert("issue", "ISS-1", { id: "ISS-1", status: "Open", _stamps: { createdAt: "1999-01-01T00:00:00.000Z", createdBy: "Mallory" } }); });
      expect(await row("ISS-1")).toMatchObject({ created_ms: String(t0), created_by: eli, created_backfilled: false, updated_ms: String(t0), updated_by: eli });
      const t1 = t0 + 30_000;
      const got = await ws.tx(me(fin, "Fin Okafor"), t1, async (t) => {
        const r = (await t.get<Record<string, unknown>>("issue", "ISS-1"))!;
        expect(r.stamps).toEqual({ createdAt: new Date(t0).toISOString(), createdBy: eli, createdByName: "Eli Marsh", updatedAt: new Date(t0).toISOString(), updatedBy: eli, updatedByName: "Eli Marsh", backfilled: false });
        expect(r.data._stamps).toEqual({ createdAt: new Date(t0).toISOString(), createdBy: "Eli Marsh", updatedAt: new Date(t0).toISOString(), updatedBy: "Eli Marsh" });
        await t.update("issue", "ISS-1", { ...r.data, status: "Closed" }, r.version);
        return (await t.list<Record<string, unknown>>("issue"))[0];
      });
      expect(got.stamps).toMatchObject({ createdBy: eli, updatedAt: new Date(t1).toISOString(), updatedBy: fin, updatedByName: "Fin Okafor" });
      expect((await admin.query("select data from public.ws_records where tenant_id = $1 and id = 'ISS-1'", [E])).rows[0].data).toEqual({ id: "ISS-1", status: "Closed" });
      expect(await row("ISS-1")).toMatchObject({ created_ms: String(t0), created_by: eli, updated_ms: String(t1), updated_by: fin });
    });

    it("created_ms and created_by never change; updated_by is the session's person; updated_ms never goes back", async () => {
      await app.tx({ tenantId: E, userId: fin }, (q) => q.query("update ws_records set created_ms = 1, created_by = $2, updated_ms = 2, updated_by = $3, created_backfilled = true, version = version + 1 where tenant_id = $1 and id = 'ISS-1'", [E, fin, eli]));
      const r = await row("ISS-1");
      expect(r).toMatchObject({ created_by: eli, created_backfilled: false, updated_by: fin, version: 3 });
      expect(Number(r.created_ms)).toBeGreaterThan(1); expect(Number(r.updated_ms)).toBeGreaterThan(2);
      // a platform job (an erasure, a purge) changes a record as "System"
      await admin.query("begin"); await admin.query("select set_config('app.platform', 'on', true), set_config('app.user_id', $1, true)", [drew]);
      await admin.query("update public.ws_records set data = data || '{\"note\": \"erased\"}', version = version + 1 where tenant_id = $1 and id = 'ISS-1'", [E]);
      await admin.query("commit");
      expect(await row("ISS-1")).toMatchObject({ created_by: eli, updated_by: null });
      // platform records keep their writer too (an elevated super admin, or nobody for the webhook)
      await admin.query("begin"); await admin.query("select set_config('app.user_id', $1, true)", [drew]);
      await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms, updated_by) values ('stamp-test', 'S-1', '{}', 5, 5, $1)", [eli]);
      await admin.query("commit");
      expect((await admin.query("select created_by, updated_by, created_ms from public.platform_records where kind = 'stamp-test'")).rows[0]).toEqual({ created_by: drew, updated_by: drew, created_ms: "5" });
      await admin.query("delete from public.platform_records where kind = 'stamp-test'");
    });

    it("the backfill takes the creator from the audit entry of the same instant, else leaves it unknown; running 0025 again changes nothing", async () => {
      // the database as it was before 0025: the columns and triggers are taken away, records and entries are written as the server wrote them
      await admin.query("drop trigger ws_records_stamp on public.ws_records; drop trigger platform_records_stamp on public.platform_records");
      await admin.query("alter table public.ws_records drop column created_by, drop column created_backfilled; alter table public.platform_records drop column created_by, drop column created_backfilled");
      const at = Date.now() - 86_400_000;
      const rec = (id: string, ms: number) => admin.query("insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms, updated_by) values ($1, 'risk', $2, '{}', $3, $3, null)", [E, id, ms]);
      const log = (ms: number, who: string, name: string, target: string) => admin.query("insert into public.audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id) values ($1, $2, 'risk.created', $3, 'Control', 'ws', '198.51.100.9', $4, $5)", [ms, name, target, E, who]);
      await rec("R-BF1", at); await log(at, eli, "Eli Marsh", "R-BF1: Data residency"); await log(at, fin, "Fin Okafor", "R-BF10: something else at the same instant");
      await rec("R-BF2", at + 1); await log(at + 1, fin, "Fin Okafor", "Imported 1 risk");
      await rec("R-BF3", at + 2); await log(at + 2, eli, "Eli Marsh", "two people"); await log(at + 2, fin, "Fin Okafor", "at the same instant");
      await rec("R-BF4", at + 3);
      await admin.query(readFileSync(path.join(MIGRATIONS, "0025_record_timestamps.sql"), "utf8"));
      const got = (await admin.query("select id, created_by, created_backfilled, version from public.ws_records where tenant_id = $1 and id like 'R-BF%' order by id", [E])).rows;
      expect(got).toEqual([{ id: "R-BF1", created_by: eli, created_backfilled: true, version: 1 }, { id: "R-BF2", created_by: fin, created_backfilled: true, version: 1 },
        { id: "R-BF3", created_by: null, created_backfilled: true, version: 1 }, { id: "R-BF4", created_by: null, created_backfilled: true, version: 1 }]);
      expect((await row("ISS-1")).created_backfilled).toBe(true); // it existed too; its entry has no actor at that instant here
      await admin.query(readFileSync(path.join(MIGRATIONS, "0025_record_timestamps.sql"), "utf8"));
      expect((await admin.query("select id, created_by, created_backfilled, version from public.ws_records where tenant_id = $1 and id like 'R-BF%' order by id", [E])).rows).toEqual(got);
      expect((await admin.query("select count(*)::int as n from public.schema_version where version = 25")).rows[0].n).toBe(1);
      // the trigger is back: a new record is the session's person's, not backfilled
      await ws.tx(me(fin, "Fin Okafor"), Date.now(), (t) => t.insert("risk", "R-NEW", { id: "R-NEW" }));
      expect(await row("R-NEW")).toMatchObject({ created_by: fin, created_backfilled: false });
    });
  });

  describe("notification feed columns and the reminder job's companies (0027, phase 4)", () => {
    const G = randomUUID(), H = randomUUID(); const gus = randomUUID();
    const job = { tenantId: null, userId: null, platform: true, system: "retention-purge" as const };
    const tenants = () => app.tx(job, (q) => q.query<{ t: string[] }>("select public.evidence_request_tenants() as t")).then((r) => r[0].t);
    const migration = () => readFileSync(path.join(MIGRATIONS, "0027_notice_feed.sql"), "utf8");
    let ws: PgWsStore;
    beforeAll(async () => {
      await admin.query("insert into auth.users (id, email) values ($1, 'gus@g.example.test')", [gus]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'gus@g.example.test', 'Gus Varga', 'Active', $2)", [gus, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-g', 'Company G', $3), ($2, 'cust-h', 'Company H', $3)", [G, H, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $3, 'admin', 'Active', $4), ($2, $3, 'admin', 'Active', $4)", [G, H, gus, now]);
      ws = new PgWsStore(app, new MemoryStore(() => Date.now()));
    });

    it("notices gain an optional company, an internal link and a read time; old rows stay valid; the application role still cannot read them", async () => {
      const cols = (await admin.query<{ column_name: string; is_nullable: string }>("select column_name, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'notices' order by column_name")).rows;
      expect(cols.filter((c) => ["tenant_id", "link", "read_ms"].includes(c.column_name)).map((c) => [c.column_name, c.is_nullable])).toEqual([["link", "YES"], ["read_ms", "YES"], ["tenant_id", "YES"]]);
      await admin.query("insert into public.notices (id, user_id, at_ms, text) values ('old1', $1, $2, 'An account notice')", [gus, now]);
      await admin.query("insert into public.notices (id, user_id, at_ms, text, tenant_id, link) values ('new1', $1, $2, 'About G', $3, '/ws/work/ER-1')", [gus, now, G]);
      for (const bad of ["https://evil.example/x", "//evil.example", "/ws/../admin", "/ws/./x", "/elsewhere/x", "/ws/work/ER-1?x=1", "/ws/" + "a".repeat(200)]) {
        expect(await code(admin.query("insert into public.notices (id, user_id, at_ms, text, link) values ($1, $2, $3, 'x', $4)", [`bad${randomUUID().slice(0, 8)}`, gus, now, bad])), bad).toBe("error: new row for relation \"notices\" violates check constraint \"notices_link_internal\"");
      }
      expect(await code(admin.query("insert into public.notices (id, user_id, at_ms, text, tenant_id) values ('x9', $1, $2, 'x', $3)", [gus, now, randomUUID()]))).toMatch(/foreign key/);
      await admin.query("update public.notices set read_ms = $2 where id = $1", ["new1", now]);
      expect((await admin.query("select read_ms from public.notices where id = 'new1'")).rows[0].read_ms).toBe(String(now));
      expect(await code(app.tx({ tenantId: G, userId: gus }, (q) => q.query("select * from notices")))).toBe("42501");
      expect(await code(app.tx({ tenantId: G, userId: gus }, (q) => q.query("update notices set read_ms = 1")))).toBe("42501");
    });

    it("evidence_request_tenants: the active companies with requests waiting for their assignee, for the scheduled jobs only", async () => {
      const put = (tenantId: string, id: string, status: string) => ws.tx({ id: gus, name: "Gus Varga", role: "admin", tenantId, ip: "198.51.100.51" }, Date.now(), (t) => t.insert("evidence-request", id, { id, status }));
      await put(G, "ER-1", "Open"); await put(H, "ER-1", "Submitted");
      expect(await tenants()).toContain(G); expect(await tenants()).not.toContain(H); // submitted: nothing to remind
      await put(H, "ER-2", "Rejected"); expect(await tenants()).toEqual(expect.arrayContaining([G, H]));
      expect(await new PgPlatform(app).evidenceRequestTenants()).toEqual(await tenants());
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [H]);
      expect(await tenants()).not.toContain(H); // a suspended company is left alone
      await admin.query("update public.tenants set status = 'Active' where id = $1", [H]);
      for (const ctx of [{ tenantId: G, userId: gus }, { tenantId: null, userId: drew, platform: true }, { tenantId: null, userId: null, platform: true, system: "billing-webhook" as const }, { tenantId: G, userId: gus, system: "retention-purge" as const }]) {
        expect(await code(app.tx(ctx, (q) => q.query("select public.evidence_request_tenants()")))).toBe("42501");
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect((await admin.query("select has_function_privilege($1, 'public.evidence_request_tenants()', 'execute') as ok", [role])).rows[0].ok).toBe(false);
      }
    });

    it("is safe to run again, and records schema 27", async () => {
      const before = (await admin.query("select count(*)::int as n from public.notices")).rows[0].n;
      await admin.query(migration()); await admin.query(migration());
      expect((await admin.query("select count(*)::int as n from public.notices")).rows[0].n).toBe(before);
      expect((await admin.query("select count(*)::int as n from public.schema_version where version = 27")).rows[0].n).toBe(1);
      expect((await admin.query("select count(*)::int as n from pg_constraint where conname in ('notices_link_internal', 'notices_read_after')")).rows[0].n).toBe(2);
      expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(27); // paging phase 2: 0028 (tests/db/paging2.test.ts) records 28
    });
  });

  describe("what ran out is recorded (Low batch 3a: GAP-086, GAP-081, GAP-065; no migration)", () => {
    const K = randomUUID(); let kai = ""; let lou = ""; let mo = ""; let plat: PgPlatform; let pdir: PgDirectory;
    const job = { tenantId: null, userId: null, platform: true, system: "retention-purge" as const };
    const sys = (tenantId: string | null) => (action: string, target: string): AuditRow => ({ at: Date.now(), actor: "System", actorId: null, tenantId, action, target, cat: "Access", space: tenantId ? "ws" : "admin", ip: "system" });
    const entries = async (like: string) => (await admin.query<{ actor: string; actor_id: string | null; tenant_id: string | null; target: string }>(
      "select actor, actor_id, tenant_id, target from public.audit_log where action like $1 order by seq", [like])).rows;
    beforeAll(async () => {
      plat = new PgPlatform(app); pdir = new PgDirectory(app); kai = randomUUID(); lou = randomUUID(); mo = randomUUID();
      for (const [id, email, name] of [[kai, "kai@platform.example.test", "Kai Rowe"], [lou, "lou@platform.example.test", "Lou Park"], [mo, "mo@k.example.test", "Mo Diaz"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'super', $3)", [kai, lou, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-k', 'Company K', $2)", [K, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [K, mo, now]);
    });

    it("GAP-086: the holder closes their own elevation that ran out, with one entry; nobody else can close it", async () => {
      const t0 = Date.now() - 40 * 60_000;
      const e = await plat.startElevation(kai, { reason: "Customer onboarding for a new contract", ticket: "OPS-301", minutes: 30 }, t0, sys(null)("platform.elevation.started", "kai"), SESS);
      expect(e).toBeTruthy(); expect(await plat.elevation(kai, Date.now(), SESS)).toBeNull(); // past its end
      // row level security: another super admin (and a company admin) cannot close it
      expect(await code(app.tx({ tenantId: null, userId: lou, platform: true }, (q) => q.query("update elevations set ended_ms = expires_ms where user_id = $1 and ended_ms is null", [kai])))).toBe("42501"); // the new row must still be the person's own (0003)
      expect(await plat.closeRanOut(lou, Date.now(), (x) => sys(null)("platform.elevation.expired", `lou ${x.ticket}`))).toBe(0);
      expect((await admin.query("select ended_ms from public.elevations where id = $1", [e!.id])).rows[0].ended_ms).toBeNull();
      const n = await plat.closeRanOut(kai, Date.now(), (x) => sys(null)("platform.elevation.expired", `Kai Rowe: elevation ran out (ticket ${x.ticket})`));
      expect(n).toBe(1);
      expect(Number((await admin.query("select ended_ms from public.elevations where id = $1", [e!.id])).rows[0].ended_ms)).toBe(e!.expiresAt); // at its end time
      expect(await plat.closeRanOut(kai, Date.now(), (x) => sys(null)("platform.elevation.expired", `again ${x.ticket}`))).toBe(0); // once
      expect(await entries("platform.elevation.expired")).toEqual([{ actor: "System", actor_id: null, tenant_id: null, target: "Kai Rowe: elevation ran out (ticket OPS-301)" }]);
    });

    it("GAP-081: platform requests past their expiry are marked Expired by a staff request and by the daily job (no person), 50 at most a sweep, oldest first", async () => {
      const t0 = Date.now() - 25 * 3600_000;
      const ask = (n: number, at: number) => plat.requestApproval(kai, { kind: "platform-company-suspend", title: `Suspend cust-k (${n})`, subject: `${K}-${n}`, payload: { companyId: K, ref: "cust-k", reason: "Testing the expiry sweep" }, ttlMs: 24 * 3600_000 }, at, sys(null)("approval.platform-company-suspend.requested", `${n}`));
      const old: string[] = []; for (let i = 0; i < 53; i++) old.push(await ask(i, t0 + i));
      const fresh = await ask(999, Date.now());
      const status = async (id: string) => (await admin.query("select status from public.approvals where id = $1", [id])).rows[0].status;
      expect(await plat.sweepApprovals(lou, Date.now(), sys(null), 2)).toHaveLength(2); // a staff request's sweep (here 2 at most)
      expect([await status(old[0]), await status(old[1]), await status(old[2])]).toEqual(["Expired", "Expired", "Pending"]);
      expect(await plat.sweepApprovals(null, Date.now(), sys(null))).toHaveLength(50); // the daily job: no person, the job's own context
      expect(await plat.sweepApprovals(null, Date.now(), sys(null))).toHaveLength(1);
      expect(await plat.sweepApprovals(null, Date.now(), sys(null))).toHaveLength(0);
      expect(await status(fresh)).toBe("Pending");
      const out = await entries("approval.platform-company-suspend.expired");
      expect(out.map((x) => x.target)).toEqual(old.map((id, i) => `Suspend cust-k (${i}) (${id})`));
      expect(out.every((x) => x.actor === "System" && x.actor_id === null && x.tenant_id === null)).toBe(true);
      // a company's own requests are never swept by the platform's sweep, and a company admin cannot sweep the platform's
      expect(await code(app.tx({ tenantId: K, userId: mo }, (q) => q.query("update approvals set status = 'Expired' where id = $1 returning id", [fresh]).then((r) => { if (r.length) throw new Error("changed"); })))).toBe("ok");
      expect(await status(fresh)).toBe("Pending");
      expect(await code(app.tx(job, (q) => q.query("select 1")))).toBe("ok");
    });

    it("GAP-065: a company's Team requests and invitations that ran out are marked Expired in that company only, with System entries", async () => {
      const t0 = Date.now() - 80 * 3600_000; const hash = (n: number) => `${"a".repeat(63)}${n}`;
      const req = await pdir.requestApproval(K, mo, { kind: "team-invite", title: "Invite ned@k.example.test as admin", subject: "ned@k.example.test", payload: { email: "ned@k.example.test", role: "admin" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 72 * 3600_000 }, t0, sys(K)("approval.team-invite.requested", "ned"));
      const inv = (await pdir.createInvitation(K, mo, { email: "ola@k.example.test", role: "employee", tokenHash: hash(7) }, t0, sys(K)("member.invited", "ola")))!;
      const live = (await pdir.createInvitation(K, mo, { email: "pia@k.example.test", role: "employee", tokenHash: hash(8) }, Date.now(), sys(K)("member.invited", "pia")))!;
      const other = (await pdir.createInvitation(A, alex, { email: "quin@a.example.test", role: "employee", tokenHash: hash(9) }, t0, sys(A)("member.invited", "quin")))!;
      const d = { dir: pdir, now: () => Date.now(), ws: new PgWsStore(app, new MemoryStore(() => Date.now())) } as unknown as Parameters<typeof sweepTeam>[0];
      expect(await sweepTeam(d, K, mo)).toEqual({ requests: 1, invitations: 1 });
      const st = async (table: string, id: string) => (await admin.query(`select status from public.${table} where id = $1`, [id])).rows[0].status;
      expect([await st("approvals", req), await st("invitations", inv), await st("invitations", live), await st("invitations", other)]).toEqual(["Expired", "Expired", "Pending", "Pending"]);
      expect(Number((await admin.query("select decided_ms from public.invitations where id = $1", [inv])).rows[0].decided_ms)).toBe(t0 + 72 * 3600_000);
      expect(await sweepTeam(d, K, mo)).toEqual({ requests: 0, invitations: 0 }); // once
      expect(await entries("approval.team-invite.expired")).toEqual([{ actor: "System", actor_id: null, tenant_id: K, target: `Invite ned@k.example.test as admin (${req})` }]);
      expect(await entries("member.invitation.expired")).toEqual([{ actor: "System", actor_id: null, tenant_id: K, target: `ola@k.example.test (employee); ${inv}` }]);
      // the hourly job sweeps as the company, with no person
      const late = await pdir.requestApproval(K, mo, { kind: "team-invite", title: "Invite rae@k.example.test as admin", subject: "rae@k.example.test", payload: { email: "rae@k.example.test", role: "admin" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 72 * 3600_000 }, t0, sys(K)("approval.team-invite.requested", "rae"));
      expect(await sweepTeam(d, K, "")).toEqual({ requests: 1, invitations: 0 }); expect(await st("approvals", late)).toBe("Expired");
      // a member of another company sweeping company K's rows changes nothing
      expect(await pdir.sweepInvitations(K, alex, Date.now(), sys(K)).catch(() => 0)).toBe(0);
    });

    it("the hourly job marks a company's Team requests without a person, and whoever asked is told once", async () => {
      const t0 = Date.now() - 80 * 3600_000; const notices = new MemoryStore(() => Date.now()); const told = notices.notices;
      const id = await pdir.requestApproval(K, mo, { kind: "team-invite", title: "Invite uma@k.example.test as admin", subject: "uma@k.example.test", payload: { email: "uma@k.example.test", role: "admin" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 72 * 3600_000 }, t0, sys(K)("approval.team-invite.requested", "uma"));
      const d = { dir: pdir, now: () => Date.now(), ws: new PgWsStore(app, notices) } as unknown as Parameters<typeof sweepTeam>[0];
      expect(await sweepTeam(d, K, "")).toMatchObject({ requests: 1 }); await sweepTeam(d, K, "");
      expect((await admin.query("select status from public.approvals where id = $1", [id])).rows[0].status).toBe("Expired");
      expect(told).toEqual([expect.objectContaining({ userId: mo, tenantId: K, text: expect.stringContaining("Invite uma@k.example.test as admin"), link: "/ws/team/requests" })]);
    });

    it("GAP-086 follow-up (0030): the daily job closes ran-out elevations of holders who never came back, by the database's clock, each with one entry", async () => {
      const mig = readFileSync(path.join(MIGRATIONS, "0030_elevation_expiry_job.sql"), "utf8"); await admin.query(mig); await admin.query(mig); // safe to run again
      const may = async (role: string) => (await admin.query("select has_function_privilege($1, 'public.close_ran_out_elevations(integer)', 'execute') as ok", [role])).rows[0].ok;
      expect([await may("selvara_app"), await may("anon"), await may("authenticated"), await may("service_role")]).toEqual([true, false, false, false]);
      const ren = randomUUID(); const sol = randomUUID(); const minute = 60_000; const t = Date.now();
      for (const [id, email, name] of [[ren, "ren@platform.example.test", "Ren Ito"], [sol, "sol@platform.example.test", "Sol Vega"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      const elevation = async (user: string, ticket: string, start: number, end: number, tenant: string | null = null, grant: string | null = null) =>
        String((await admin.query("insert into public.elevations (user_id, tenant_id, grant_id, reason, ticket, started_ms, expires_ms) values ($1, $2, $3, 'Customer onboarding for a new contract', $4, $5, $6) returning id",
          [user, tenant, grant, ticket, start, end])).rows[0].id);
      const ended = async (id: string) => (await admin.query("select ended_ms from public.elevations where id = $1", [id])).rows[0].ended_ms;
      const lou1 = await elevation(lou, "OPS-401", t - 50 * minute, t - 20 * minute); // the oldest
      const kai1 = await elevation(kai, "OPS-402", t - 40 * minute, t - 10 * minute);
      const live = await elevation(ren, "OPS-403", t - 10 * minute, t + 20 * minute); // still running
      const grant = String((await admin.query("insert into public.support_grants (tenant_id, reason, granted_by, created_ms, expires_ms) values ($1, 'Help with an import question', $2, $3, $4) returning id", [K, mo, t - 60 * minute, t + 60 * minute])).rows[0].id);
      const support = await elevation(sol, "SUP-404", t - 50 * minute, t - 20 * minute, K, grant); // a support session: ends with its grant (0007)

      // the scheduled jobs only: a platform super admin, a company admin and a request without the platform flag are refused
      for (const ctx of [{ tenantId: null, userId: lou, platform: true }, { tenantId: K, userId: mo }, { tenantId: null, userId: null, system: "retention-purge" as const }])
        expect(await code(app.tx(ctx, (q) => q.query("select * from public.close_ran_out_elevations(50)")))).toBe("42501");
      expect([await ended(lou1), await ended(kai1)]).toEqual([null, null]);

      // the database's clock decides: a caller's time far in the future closes nothing that is still running
      const entry = (x: { person: string; ticket: string }) => sys(null)("platform.elevation.expired", `${x.person}: ran out (ticket ${x.ticket})`);
      expect(await plat.closeAllRanOut(t + 24 * 3600_000, entry, 50)).toBe(2);
      expect([Number(await ended(lou1)), Number(await ended(kai1))]).toEqual([t - 20 * minute, t - 10 * minute]); // at their end times
      expect([await ended(live), await ended(support)]).toEqual([null, null]);
      expect((await entries("platform.elevation.expired")).filter((x) => /OPS-40/.test(x.target))).toEqual([
        { actor: "System", actor_id: null, tenant_id: null, target: "Lou Park: ran out (ticket OPS-401)" },
        { actor: "System", actor_id: null, tenant_id: null, target: "Kai Rowe: ran out (ticket OPS-402)" }]);
      expect(await plat.closeAllRanOut(Date.now(), entry, 50)).toBe(0); // once
      expect(await plat.closeRanOut(kai, Date.now(), (x) => sys(null)("platform.elevation.expired", `Kai Rowe: ran out (ticket ${x.ticket})`))).toBe(0); // nothing left for the holder to record when they come back

      // at most the limit, oldest first; a row the holder's own request is closing at that moment is skipped, never recorded twice
      const lou2 = await elevation(lou, "OPS-405", t - 30 * minute, t - 5 * minute); const kai2 = await elevation(kai, "OPS-406", t - 28 * minute, t - 3 * minute);
      expect((await app.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query("select ticket from public.close_ran_out_elevations(1)"))).map((r) => r.ticket)).toEqual(["OPS-405"]);
      await admin.query("begin"); // stands in for the holder's own request, mid-way through closing that row
      try {
        await admin.query("select 1 from public.elevations where id = $1 for update", [kai2]);
        expect(await plat.closeAllRanOut(Date.now(), entry, 50)).toBe(0);
      } finally { await admin.query("rollback"); }
      expect(await plat.closeAllRanOut(Date.now(), entry, 50)).toBe(1);
      expect([Number(await ended(lou2)), Number(await ended(kai2))]).toEqual([t - 5 * minute, t - 3 * minute]);
      expect((await entries("platform.elevation.expired")).filter((x) => /OPS-406/.test(x.target))).toHaveLength(1);
    });
  });

  describe("the platform log a page at a time (Low batch 3b: GAP-083; no migration)", () => {
    let plat: PgPlatform; let nia = ""; let mo2 = ""; const K2 = randomUUID();
    const row = (at: number, action: string, target: string, tenantId: string | null = null): AuditRow => ({ at, actor: "Platform job", actorId: null, tenantId, action, target, cat: "System", space: tenantId ? "ws" : "admin", ip: "system" });
    beforeAll(async () => {
      plat = new PgPlatform(app); nia = randomUUID(); mo2 = randomUUID();
      for (const [id, email, name] of [[nia, "nia@platform.example.test", "Nia Holt"], [mo2, "mo2@k2.example.test", "Mo Reyes"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, name, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'support', $2)", [nia, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-k2', 'Company K2', $2)", [K2, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [K2, mo2, now]);
    });

    it("pages by entry number within a range of days, keeps one exact action, and never returns a company's entries", async () => {
      const day0 = Date.UTC(2031, 0, 10); const D = 86_400_000; // days of their own, after every other test's entries
      await app.tx({ tenantId: null, userId: nia, platform: true }, async (q) => {
        for (let k = 0; k < 4; k++) {
          await q.query(auditSql, auditArgs(row(day0 + k * D, "platform.test.a", `a${k}`)));
          await q.query(auditSql, auditArgs(row(day0 + k * D + D - 1, "platform.test.b", `b${k}`)));
        }
      });
      await app.tx(ctxB(casey), (q) => q.query(auditSql, auditArgs(row(day0 + D + 5, "platform.test.a", "company B's own", B))));
      const range = { from: day0 + D, to: day0 + 3 * D };
      const p1 = await plat.auditPage(nia, { ...range, before: null, limit: 3 });
      expect(p1.map((e) => e.target)).toEqual(["b2", "a2", "b1"]);
      const p2 = await plat.auditPage(nia, { ...range, before: p1[2].seq, limit: 3 });
      expect(p2.map((e) => e.target)).toEqual(["a1"]); // the range's last entry; company B's entry of that day is not the platform's
      expect((await plat.auditPage(nia, { ...range, before: null, limit: 10, action: "platform.test.a" })).map((e) => e.target)).toEqual(["a2", "a1"]);
      expect(await plat.auditPage(nia, { ...range, before: null, limit: 10, action: "platform.test" })).toEqual([]); // exact, not a prefix
      expect((await plat.auditPage(nia, { from: 0, to: Number.MAX_SAFE_INTEGER, before: null, limit: 1, action: "platform.test.b" })).map((e) => e.target)).toEqual(["b3"]);
      // a company admin reads none of the platform's entries this way (the platform flag is the server's, never the company's)
      expect(await code(app.tx({ tenantId: K2, userId: mo2 }, (q) => q.query("select count(*)::int as n from audit_log where tenant_id is null and action like 'platform.test.%'").then((r) => { if (Number(r[0].n) !== 0) throw new Error("read the platform's entries"); })))).toBe("ok");
    });
  });

  describe("Billing admin, a company role (0033, owner decision 2026-12-06)", () => {
    // a company of its own, so no other test's member counts change: an admin, two Billing admins (one suspended) and a Member
    const C = randomUUID(); let rae = "", robin = "", sol = "", tom = "";
    let dir: PgDirectory; let ps: PgPlatStore;
    const log = (actorId: string) => (action: string, target: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId: C, action, target, cat: "Access", space: "ws", ip: "198.51.100.7" });
    const roleChecks = async (table: string) => (await admin.query("select conname from pg_constraint where conrelid = $1::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%role%' and conname like '%role_check' order by conname", [`public.${table}`])).rows.map((r) => r.conname);
    beforeAll(async () => {
      dir = new PgDirectory(app); ps = new PgPlatStore(app);
      [rae, robin, sol, tom] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      for (const [id, email, person] of [[rae, "rae@c.example.test", "Rae Holt"], [robin, "robin@c.example.test", "Robin Vale"], [sol, "sol@c.example.test", "Sol Park"], [tom, "tom@c.example.test", "Tom Reyes"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-c-billing', 'Company C', $2)", [C, now]);
      await admin.query(`insert into public.memberships (tenant_id, user_id, role, status, created_ms) values
        ($1, $2, 'admin', 'Active', $6), ($1, $3, 'billing', 'Active', $6), ($1, $4, 'billing', 'Suspended', $6), ($1, $5, 'employee', 'Active', $6)`, [C, rae, robin, sol, tom, now]);
    });

    it("memberships and invitations accept the role, and still refuse a role that does not exist; running 0033 again changes nothing", async () => {
      expect((await dir.membership(C, robin))!.role).toBe("billing");
      expect(await code(admin.query("update public.memberships set role = 'finance' where tenant_id = $1 and user_id = $2", [C, tom]))).toMatch(/memberships_role_check/);
      // a role change and an invitation as the server makes them, through the application role and row level security
      expect(await dir.setRole(C, rae, tom, "employee", "billing", now, log(rae)("member.role.changed", "Tom Reyes: employee → billing"))).toBe(true);
      expect((await dir.membership(C, tom))!.role).toBe("billing");
      expect(await dir.setRole(C, rae, tom, "billing", "employee", now, log(rae)("member.role.changed", "Tom Reyes: billing → employee"))).toBe(true);
      const inv = await dir.createInvitation(C, rae, { email: "new.billing@c.example.test", role: "billing", tokenHash: null }, now, log(rae)("member.invited", "new.billing"));
      expect((await admin.query("select role from public.invitations where id = $1", [inv])).rows[0].role).toBe("billing");
      expect(await code(admin.query("insert into public.invitations (tenant_id, email, role, invited_by, created_ms, expires_ms) values ($1, 'x@c.example.test', 'finance', $2, $3, $4)", [C, rae, now, now + 1000]))).toMatch(/invitations_role_check/);
      expect([await roleChecks("memberships"), await roleChecks("invitations")]).toEqual([["memberships_role_check"], ["invitations_role_check"]]);
      await admin.query(readFileSync(path.join(MIGRATIONS, "0033_billing_admin_role.sql"), "utf8")); // safe to run more than once
      expect([await roleChecks("memberships"), await roleChecks("invitations")]).toEqual([["memberships_role_check"], ["invitations_role_check"]]);
      expect((await admin.query("select name from public.schema_version where version = 33")).rows[0].name).toBe("0033_billing_admin_role");
    });

    it("company_billing_request accepts an active Billing admin of the session's company, and nobody it did not accept before", async () => {
      const ask = (tenant: string, user: string, id: string) => code(ps.company(tenant, user, now, (v) => v.request("billing-plan-request", id, { plan: "Enterprise" })));
      expect(await ask(C, robin, "PR-C-1")).toBe("ok");
      expect(await ask(C, rae, "PR-C-2")).toBe("ok"); // the company admin, as before
      expect(await ask(C, sol, "PR-C-3")).toBe("42501"); // a suspended Billing admin
      expect(await ask(C, tom, "PR-C-4")).toBe("42501"); // a Member
      expect(await ask(C, casey, "PR-C-5")).toBe("42501"); // not a member of the company (an admin of another one)
      expect(await ask(A, robin, "PR-C-6")).toBe("42501"); // a Billing admin of another company
      expect(await code(ps.company(C, robin, now, (v) => v.request("billing-checkout", "CO-C-1", { invoiceId: "INV-C-1", session: "cs_test_c" })))).toBe("ok");
      expect(await code(app.tx({ tenantId: C, userId: robin }, (q) => q.query("select company_billing_request('X-C-1', 'billing-account', '{}', $1)", [now])))).toBe("22023"); // the same two kinds only
      expect(await code(app.tx({ tenantId: C, userId: robin }, (q) => q.query("insert into platform_records (kind, id, tenant_id, data, created_ms, updated_ms) values ('billing-account', 'X-C-2', $1, '{}', $2, $2)", [C, now])))).toBe("42501"); // never a direct write
      const rows = (await admin.query("select id, tenant_id, updated_by from public.platform_records where id like 'PR-C-%' or id like 'CO-C-%' order by id")).rows;
      expect(rows.map((r) => [r.id, r.tenant_id, r.updated_by])).toEqual([["CO-C-1", C, robin], ["PR-C-1", C, robin], ["PR-C-2", C, rae]]);
      // nothing more: the audit chain check stays with company admins, and platform staff list only admins and owners for MFA resets
      for (const fn of ["company_audit_verify()", "company_audit_check(null, null)"]) expect(await code(app.tx({ tenantId: C, userId: robin }, (q) => q.query(`select ${fn}`)))).toBe("42501");
      expect((await app.tx({ tenantId: null, userId: drew, platform: true }, (q) => q.query("select user_id from platform_company_admins()"))).some((x) => x.user_id === robin)).toBe(false);
    });
  });

  describe("Company Owner, deputy and platform-assisted approval (0034, DECISIONS.md role journeys review)", () => {
    // a company of its own: three admins (Ola first), a Member; Zed is an elevated platform super admin, Vic one without an elevation
    const O = randomUUID(); let ola = "", pat = "", quin = "", mel = "", zed = "", vic = "";
    let dir: PgDirectory; let plat: PgPlatform;
    const log = (actorId: string) => (action: string, target: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId: O, action, target, cat: "Access", space: "ws", ip: "198.51.100.7" });
    const des = async () => Object.fromEntries((await admin.query("select user_id, designation from public.memberships where tenant_id = $1 and designation is not null", [O])).rows.map((r) => [r.designation, r.user_id]));
    const entries = async (action: string) => (await admin.query("select actor, target from public.audit_log where tenant_id = $1 and action = $2 order by seq", [O, action])).rows as { actor: string; target: string }[];
    const ask = async (requester: string, kind: string, subject: string, payload: Record<string, unknown>, forbid: string[] = []) =>
      dir.requestApproval(O, requester, { kind: kind as "team-invite", title: `${kind} ${subject}`, subject, payload, needs: 1, approverRoles: ["platform"], forbid, ttlMs: 3600_000 }, now, log(requester)(`approval.${kind}.requested`, subject));
    const decide = (userId: string, id: string, approve: boolean, reason = "Verified with the customer on a call") =>
      plat.assistDecide(userId, id, approve, reason, now, { at: now, actor: "Zed", actorId: userId, tenantId: null, action: approve ? "platform.assist.approved" : "platform.assist.rejected", target: id, cat: "Platform", space: "admin", ip: "198.51.100.7" });
    beforeAll(async () => {
      dir = new PgDirectory(app); plat = new PgPlatform(app);
      [ola, pat, quin, mel, zed, vic] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      for (const [id, email, person] of [[ola, "ola@o.example.test", "Ola Berg"], [pat, "pat@o.example.test", "Pat Lund"], [quin, "quin@o.example.test", "Quin Moss"], [mel, "mel@o.example.test", "Mel Shaw"],
        [zed, "zed@platform.example.test", "Zed Hale"], [vic, "vic@platform.example.test", "Vic Rowe"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'super', $3)", [zed, vic, now]);
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Deciding assisted requests', 'OPS-34', $2, $3)", [zed, Date.now() - 1000, Date.now() + 1800_000]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-owner', 'Company O', $2)", [O, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $3)", [O, ola, now]);
    });

    it("the first admin becomes Company Owner without an entry; one owner and one deputy, active admins only", async () => {
      expect(await des()).toEqual({ owner: ola });
      expect(await entries("company.owner.succeeded")).toEqual([]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($1, $3, 'admin', 'Active', $6), ($1, $4, 'employee', 'Active', $6)", [O, pat, quin, mel, now + 1, now + 2]);
      expect(await des()).toEqual({ owner: ola }); // nothing moves while there is an owner
      expect(await code(admin.query("update public.memberships set designation = 'owner' where tenant_id = $1 and user_id = $2", [O, pat]))).toMatch(/memberships_one_owner/);
      await admin.query("update public.memberships set designation = 'deputy' where tenant_id = $1 and user_id = $2", [O, mel]); // not an admin: cleared before it is written
      expect(await des()).toEqual({ owner: ola });
      // through the application role: the deputy, then its row level security (another company's admin changes nothing)
      expect(await dir.setDeputy(O, ola, pat, now, log(ola)("company.deputy.set", "Pat Lund"))).toBe(true);
      expect(await dir.designations(O, ola)).toEqual({ owner: ola, deputy: pat });
      expect(await dir.setDeputy(O, ola, mel, now, log(ola)("company.deputy.set", "Mel Shaw"))).toBe(false); // not an admin
      expect(await dir.designations(O, ola)).toEqual({ owner: ola, deputy: pat });
      expect((await dir.members(O, ola)).find((m) => m.userId === pat)!.designation).toBe("deputy");
    });

    it("succession: the owner leaving makes the deputy owner, else the longest-serving admin; each audited", async () => {
      expect(await dir.setRole(O, pat, ola, "admin", "employee", now, log(pat)("member.role.changed", "Ola Berg: admin → employee"))).toBe(false); // the Company Owner keeps admin
      expect(await des()).toEqual({ owner: ola, deputy: pat }); expect(await entries("member.role.changed")).toEqual([]);
      await admin.query("update public.memberships set role = 'employee' where tenant_id = $1 and user_id = $2", [O, ola]);
      expect(await des()).toEqual({ owner: pat });
      expect((await entries("company.owner.succeeded")).map((e) => [e.actor, e.target])).toEqual([["System", "Pat Lund became Company Owner (Ola Berg left the role; the deputy succeeded)"]]);
      await admin.query("update public.memberships set status = 'Removed' where tenant_id = $1 and user_id = $2", [O, pat]);
      expect(await des()).toEqual({ owner: quin }); // no deputy left: the longest-serving active admin
      expect((await entries("company.owner.succeeded")).at(-1)!.target).toBe("Quin Moss became Company Owner (Pat Lund left the role; no deputy: the longest-serving admin succeeded)");
      // a transfer through the four-eyes engine moves both at once, without a succession in between
      await admin.query("update public.memberships set role = 'admin', status = 'Active' where tenant_id = $1 and user_id in ($2, $3)", [O, ola, pat]);
      const t = await dir.requestApproval(O, quin, { kind: "team-owner", title: "Make Ola Berg owner", subject: "owner", payload: { to: ola, toName: "Ola Berg", fromName: "Quin Moss" }, needs: 1, approverRoles: ["admin"], forbid: [ola], ttlMs: 3600_000 }, now, log(quin)("approval.team-owner.requested", "owner"));
      expect(await dir.decideApproval(O, { id: pat, role: "admin" }, t, true, "Agreed at the board meeting", now, log(pat))).toEqual({ ok: true, status: "Approved" });
      expect(await des()).toEqual({ owner: ola });
      expect((await entries("company.owner.transferred")).at(-1)!.target).toBe("Quin Moss → Ola Berg; requested by Quin Moss, approved by Pat Lund");
    });

    it("0050: the Company Owner keeps admin: a role request about them is refused and closed, and a transfer closes the open ones about the new owner", async () => {
      const req = (requester: string, kind: string, title: string, subject: string, payload: Record<string, unknown>, forbid: string[]) =>
        dir.requestApproval(O, requester, { kind: kind as "team-role", title, subject, payload, needs: 1, approverRoles: ["admin"], forbid, ttlMs: 3600_000 }, now, log(requester)(`approval.${kind}.requested`, title));
      const status = async (id: string) => (await admin.query("select status, decided_reason from public.approvals where id = $1", [id])).rows[0] as { status: string; decided_reason: string | null };
      const demote = (requester: string, id: string, name: string) => req(requester, "team-role", `Change ${name} from admin to employee`, id, { userId: id, name, from: "admin", to: "employee" }, [id]);
      // Ola is the owner: refused and closed in the decision, without the approval, its vote or the change
      const a = await demote(pat, ola, "Ola Berg"); const before = (await entries("approval.team-role.approved")).length;
      expect(await dir.decideApproval(O, { id: quin, role: "admin" }, a, true, "Agreed at the board meeting", now, log(quin))).toEqual({ ok: false, code: 409, error: expect.stringMatching(/Company Owner keeps the admin role.*closed/) });
      expect(await status(a)).toEqual({ status: "Withdrawn", decided_reason: "closed: the person is now the Company Owner" });
      expect((await entries("approval.team-role.withdrawn")).at(-1)!.target).toMatch(/Ola Berg.*closed: the person is now the Company Owner/);
      expect(await entries("approval.team-role.approved")).toHaveLength(before); expect((await admin.query("select 1 from public.approval_votes where approval_id = $1", [a])).rows).toEqual([]);
      expect((await dir.membership(O, ola))!.role).toBe("admin"); expect((await des()).owner).toBe(ola);
      // a transfer to Pat closes the role and offboarding requests about Pat, not the one about Quin
      const role = await demote(ola, pat, "Pat Lund"); const leave = await req(ola, "offboard", "Offboard Pat Lund", pat, { personId: pat, person: "Pat Lund" }, [pat]); const other = await demote(ola, quin, "Quin Moss");
      const t = await req(ola, "team-owner", "Make Pat Lund owner", "owner", { to: pat, toName: "Pat Lund", fromName: "Ola Berg" }, [pat]);
      expect(await dir.decideApproval(O, { id: quin, role: "admin" }, t, true, "Agreed at the board meeting", now, log(quin))).toEqual({ ok: true, status: "Approved" });
      expect((await des()).owner).toBe(pat); expect([await status(role), await status(leave), await status(other)].map((x) => x.status)).toEqual(["Withdrawn", "Withdrawn", "Pending"]);
      expect((await entries("approval.offboard.withdrawn")).at(-1)!.target).toMatch(/Offboard Pat Lund.*closed: the person is now the Company Owner/);
      expect(await dir.decideApproval(O, { id: quin, role: "admin" }, role, true, "Agreed at the board meeting", now, log(quin))).toEqual({ ok: false, code: 409, error: "Request is withdrawn." });
      // a transfer that cannot be applied closes nothing
      const keep = await demote(pat, ola, "Ola Berg"); const bad = await req(quin, "team-owner", "Make Ola Berg owner", "owner", { to: ola, toName: "Ola Berg", fromName: "Quin Moss" }, [ola]);
      expect(await dir.decideApproval(O, { id: pat, role: "admin" }, bad, true, "Agreed at the board meeting", now, log(pat))).toMatchObject({ ok: false, code: 409 });
      expect((await status(keep)).status).toBe("Pending");
      await admin.query("update public.approvals set status = 'Withdrawn' where tenant_id = $1 and status = 'Pending'", [O]);

      // decided by platform staff: Pat is the owner and the only admin who is not excluded
      await admin.query("update public.memberships set role = 'employee' where tenant_id = $1 and user_id = $2", [O, quin]);
      const p = await ask(ola, "team-role", pat, { userId: pat, name: "Pat Lund", from: "admin", to: "employee" }, [pat]);
      expect(await decide(zed, p, true)).toBe("conflict"); expect((await status(p)).status).toBe("Withdrawn"); expect((await dir.membership(O, pat))!.role).toBe("admin");
      expect((await entries("approval.team-role.withdrawn")).at(-1)).toMatchObject({ actor: "Platform", target: expect.stringMatching(/closed: the person is now the Company Owner/) });
      const about = await demote(pat, ola, "Ola Berg"); const back = await ask(pat, "team-owner", "owner", { to: ola, toName: "Ola Berg", fromName: "Pat Lund" }, [ola]);
      expect(await decide(zed, back, true)).toBe("ok"); expect((await des()).owner).toBe(ola); expect((await status(about)).status).toBe("Withdrawn");
      await admin.query("update public.memberships set role = 'admin' where tenant_id = $1 and user_id = $2", [O, quin]);
      // safe to run again
      await admin.query(readFileSync(path.join(MIGRATIONS, "0050_owner_keeps_admin_and_mfa_people.sql"), "utf8"));
    });

    it("0050: platform staff see whose MFA they may reset: admins and owners, and every active member who belongs to more than one company, counting what can come back", async () => {
      const P = randomUUID(); const people = () => app.tx({ tenantId: null, userId: vic, platform: true }, (q) => q.query("select * from platform_mfa_reset_people()"));
      const rows = async (id: string) => (await plat.mfaResetPeople(vic)).filter((x) => x.userId === id).map((x) => [x.tenantId, x.role]).sort();
      expect(await rows(mel)).toEqual([]); expect(await rows(ola)).toEqual([[O, "admin"]]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-second', 'Company P', $2)", [P, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'viewer', 'Active', $3)", [P, mel, now]);
      expect(await rows(mel)).toEqual([[O, "employee"], [P, "viewer"]].sort()); expect((await people()).length).toBeGreaterThan(2);
      // the person's own company rule and this list count the same memberships (server/directory.ts inSeveralCompanies)
      const mStatus = (x: string) => admin.query("update public.memberships set status = $3 where tenant_id = $1 and user_id = $2", [P, mel, x]); const tStatus = (x: string) => admin.query("update public.tenants set status = $2 where id = $1", [P, x]);
      const several = () => dir.inSeveralCompanies(mel); expect(await several()).toBe(true); expect(await dir.inSeveralCompanies(ola)).toBe(false);
      await mStatus("Suspended"); expect(await rows(mel)).toEqual([[O, "employee"]]); expect(await several()).toBe(true); // served from the company they are active in
      await tStatus("Suspended"); expect(await rows(mel)).toEqual([[O, "employee"]]); expect(await several()).toBe(true);
      await mStatus("Active"); expect(await rows(mel)).toEqual([[O, "employee"], [P, "viewer"]].sort()); expect(await several()).toBe(true);
      await tStatus("Active"); for (const over of ["Removed", "Pending"]) { await mStatus(over); expect(await rows(mel), over).toEqual([]); expect(await several(), over).toBe(false); }
      await mStatus("Active"); await tStatus("Closed"); expect(await rows(mel)).toEqual([]); expect(await several()).toBe(false);
      expect(await code(plat.mfaResetPeople(ola))).toBe("42501"); expect(await code(app.tx({ tenantId: O, userId: ola }, (q) => q.query("select * from platform_mfa_reset_people()")))).toBe("42501");
      for (const fn of ["platform_mfa_reset_people()", "platform_assist_decide(uuid, boolean, text)"]) for (const role of ["anon", "authenticated", "service_role", "selvara_app"])
        expect((await admin.query("select has_function_privilege($1, $2, 'execute') as ok", [role, `public.${fn}`])).rows[0].ok, `${role} ${fn}`).toBe(role === "selvara_app");
      await admin.query("delete from public.memberships where tenant_id = $1", [P]);
    });

    it("platform_assist_decide: an elevated super admin only, people decisions only, refused once the company has an approver of its own", async () => {
      await admin.query("update public.memberships set role = 'employee' where tenant_id = $1 and user_id in ($2, $3)", [O, pat, quin]); // Ola alone
      const inv = await ask(ola, "team-invite", "new.admin@o.example.test", { email: "new.admin@o.example.test", role: "admin" });
      // company admins cannot vote on it: the request names no company role
      expect(await dir.decideApproval(O, { id: pat, role: "employee" }, inv, true, "I am not an admin here", now, log(pat))).toEqual(expect.objectContaining({ ok: false }));
      const list = await plat.assistRequests(zed);
      expect(list.find((x) => x.id === inv)).toEqual(expect.objectContaining({ ref: "cust-owner", company: "Company O", kind: "team-invite", requester: "Ola Berg", requestedBy: ola, detail: { email: "new.admin@o.example.test", role: "admin" } }));
      expect(await code(plat.assistRequests(ola))).toBe("42501"); // not platform staff
      expect(await code(decide(vic, inv, true))).toBe("42501"); // no elevation
      expect(await code(decide(zed, inv, true, "short"))).toBe("22023");
      expect(await decide(zed, inv, true)).toBe("ok");
      expect((await admin.query("select role, status, approval_id from public.invitations where tenant_id = $1 and email = 'new.admin@o.example.test'", [O])).rows).toEqual([{ role: "admin", status: "Pending", approval_id: inv }]);
      expect((await entries("member.invited")).at(-1)).toEqual({ actor: "Platform", target: "new.admin@o.example.test (admin); requested by the company, approved by Selvara platform staff (platform-assisted)" });
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id is null and action = 'platform.assist.approved' and target = $1", [inv])).rows[0].n).toBe(1);
      expect(await decide(zed, inv, true)).toBe("not-found"); // decided
      // a grant, rejected; then one the company could decide itself once a second admin is back
      const g = await ask(ola, "team-role", mel, { userId: mel, name: "Mel Shaw", from: "employee", to: "admin" }, [mel]);
      expect(await decide(zed, g, false)).toBe("ok");
      expect((await dir.membership(O, mel))!.role).toBe("employee");
      const g2 = await ask(ola, "team-role", mel, { userId: mel, name: "Mel Shaw", from: "employee", to: "admin" }, [mel]);
      await admin.query("update public.memberships set role = 'admin' where tenant_id = $1 and user_id = $2", [O, pat]);
      expect(await decide(zed, g2, true)).toBe("has-approver");
      expect((await dir.membership(O, mel))!.role).toBe("employee");
      // configuration is never platform-assisted: a request of another kind is not listed and not decided
      const net = await ask(ola, "team-network", "203.0.113.0/24", { id: "TN-1", net: "203.0.113.0/24", label: "Office" });
      expect((await plat.assistRequests(zed)).some((x) => x.id === net)).toBe(false);
      expect(await decide(zed, net, true)).toBe("not-found");
    });

    it("0044: a member's manager is stored, read with the members, never the member themselves, and changed only from the value read", async () => {
      expect(await dir.setManager(O, ola, mel, null, pat, now, log(ola)("member.manager.set", "Mel Shaw: manager Pat Lund"))).toBe(true);
      expect((await dir.members(O, ola, "Active")).find((m) => m.userId === mel)!.manager).toBe(pat);
      expect(await dir.setManager(O, ola, mel, null, quin, now, log(ola)("member.manager.set", "stale"))).toBe(false); // it is Pat now
      expect(await code(admin.query("update public.memberships set manager = user_id where tenant_id = $1 and user_id = $2", [O, mel]))).toMatch(/memberships_manager_check/);
      expect(await dir.setManager(O, ola, mel, pat, null, now, log(ola)("member.manager.cleared", "Mel Shaw: no manager"))).toBe(true);
      expect((await dir.members(O, ola, "Active")).find((m) => m.userId === mel)!.manager).toBeNull();
      expect((await entries("member.manager.set")).map((x) => x.target)).toEqual(["Mel Shaw: manager Pat Lund"]);
    });

    it("0045: credential storage is counted by shape for platform super admins, never a hash or a secret, and says when it cannot read", async () => {
      await expect(plat.credentialStorage(ola)).rejects.toThrow(); // a company admin: platform super admins only
      // this stand-in's auth tables have no password column and no factors table yet: unreadable, not a failure
      expect(await plat.credentialStorage(zed)).toEqual([{ kind: "password", shape: "unreadable", n: 0 }, { kind: "totp", shape: "unreadable", n: 0 }]);
      await admin.query("alter table auth.users add column if not exists encrypted_password text");
      await admin.query("create table if not exists auth.mfa_factors (id uuid primary key, user_id uuid, factor_type text, status text, secret text)");
      try {
        const u = [randomUUID(), randomUUID(), randomUUID()];
        for (const [i, id] of u.entries()) await admin.query("insert into auth.users (id, email, encrypted_password) values ($1, $2, $3)", [id, `cred${i}@company.example.test`, i < 2 ? `$2a$10$${"x".repeat(53)}` : `$2a$12$${"y".repeat(53)}`]);
        await admin.query("insert into auth.mfa_factors values ($1, $2, 'totp', 'verified', $3), ($4, $5, 'totp', 'verified', $6), ($7, $8, 'totp', 'unverified', $9)",
          [randomUUID(), u[0], '{"key_id":"k1","alg":"aes-gcm-hkdf","nonce":"bm9uY2U","data":"Y2lwaGVy"}', randomUUID(), u[1], "JBSWY3DPEHPK3PXP", randomUUID(), u[2], "JBSWY3DPEHPK3PXP"]);
        const rows = await plat.credentialStorage(zed);
        expect(rows.filter((r) => r.kind === "password").sort((a, b) => a.shape.localeCompare(b.shape))).toEqual([{ kind: "password", shape: "bcrypt-10", n: 2 }, { kind: "password", shape: "bcrypt-12", n: 1 }]);
        expect(rows.filter((r) => r.kind === "totp").sort((a, b) => a.shape.localeCompare(b.shape))).toEqual([{ kind: "totp", shape: "encrypted", n: 1 }, { kind: "totp", shape: "plain", n: 1 }]); // unverified not counted
        expect(JSON.stringify(rows)).not.toMatch(/JBSW|\$2a|cred0/);
        for (const role of ["anon", "authenticated", "service_role"]) expect((await admin.query("select has_function_privilege($1, 'public.platform_credential_storage()', 'execute') as ok", [role])).rows[0].ok).toBe(false);
      } finally {
        await admin.query("drop table if exists auth.mfa_factors"); await admin.query("delete from auth.users where email like 'cred%@company.example.test'"); await admin.query("alter table auth.users drop column if exists encrypted_password");
      }
    });

    it("0043: single sign-on required, and no other setting, is platform-assisted; checked again and written in the decision", async () => {
      await admin.query("update public.memberships set role = 'employee' where tenant_id = $1 and user_id in ($2, $3)", [O, pat, quin]); // Ola alone
      const gov = async () => (await admin.query("select governance -> 'values' -> 'sso.enforce' as v from public.tenant_settings where tenant_id = $1", [O])).rows[0]?.v;
      const setting = (key: string, from: string, to: string) => ask(ola, "team-setting", key, { key, from, to, reason: "Single sign-on is our identity control now" });
      const on = await setting("sso.enforce", "off", "domain");
      expect((await plat.assistRequests(zed)).find((x) => x.id === on)).toEqual(expect.objectContaining({ kind: "team-setting", detail: { key: "sso.enforce", from: "off", to: "domain" } }));
      expect(await decide(zed, on, true)).toBe("ok");
      expect(await gov()).toEqual(expect.objectContaining({ v: "domain", version: 1, by: "Ola Berg", byId: ola, at: expect.any(Number), reason: "Single sign-on is our identity control now" }));
      expect((await entries("governance.setting.changed")).at(-1)).toEqual({ actor: "Platform",
        target: "Single sign-on required: Off → People in the verified domains; reason: Single sign-on is our identity control now; requested by the company, approved by Selvara platform staff (platform-assisted)" });
      // the value in force is no longer the one the request started from
      const stale = await setting("sso.enforce", "off", "all");
      expect(await decide(zed, stale, true)).toBe("conflict");
      expect(await decide(zed, stale, false)).toBe("ok");
      // Selvara locked the setting since the request
      await admin.query("insert into public.governance_platform (tenant_id, tier, locks, updated_ms) values ($1, 'standard', '{\"sso.enforce\": \"Under review\"}'::jsonb, $2) on conflict (tenant_id) do update set locks = excluded.locks", [O, now]);
      const locked = await setting("sso.enforce", "domain", "off");
      expect(await decide(zed, locked, true)).toBe("conflict");
      await admin.query("update public.governance_platform set locks = '{}'::jsonb where tenant_id = $1", [O]);
      expect(await decide(zed, locked, true)).toBe("ok");
      expect((await gov()).v).toBe("off"); expect((await gov()).version).toBe(2);
      // a value the setting does not have
      expect(await decide(zed, await setting("sso.enforce", "off", "sometimes"), true)).toBe("conflict");
      // any other setting is neither listed nor decided by the platform
      const jit = await setting("sso.jit", "off", "on");
      expect((await plat.assistRequests(zed)).some((x) => x.id === jit)).toBe(false);
      expect(await decide(zed, jit, true)).toBe("not-found");
      await admin.query("update public.memberships set role = 'admin' where tenant_id = $1 and user_id in ($2, $3)", [O, pat, quin]);
    });
    it("what the notices are sent by reads without a person: admins, owner, company name, super admins, a pending member, and the link of an approved invitation (System); a suspended company too", async () => {
      expect(await dir.admins(O, "")).toEqual(expect.arrayContaining([pat, quin])); expect((await dir.designations(O, "")).owner).toBe((await dir.designations(O, pat)).owner);
      expect((await dir.joinPolicy(O)).company).toBe("Company O"); expect(await plat.superAdmins("")).toEqual(expect.arrayContaining([zed, vic]));
      const system: AuditRow = { at: now, actor: "System", actorId: null, tenantId: O, action: "member.invitation.link_created", target: "rae", cat: "Access", space: "ws", ip: "system" };
      const id = (await dir.createInvitation(O, pat, { email: "rae@o.example.test", role: "admin", tokenHash: null }, Date.now(), log(pat)("member.invited", "rae")))!;
      expect((await dir.invitations(O, "")).find((x) => x.id === id)).toMatchObject({ status: "Pending" });
      expect(await dir.setInvitationLink(A, "", id, "d".repeat(64), Date.now(), { ...system, tenantId: A })).toBeNull(); // never another company's
      expect(await dir.setInvitationLink(O, "", id, "d".repeat(64), Date.now(), system)).toMatchObject({ id, email: "rae@o.example.test" }); expect((await entries("member.invitation.link_created")).at(-1)).toEqual({ actor: "System", target: "rae" });
      expect(await dir.inPausedCompany(pat)).toBe(false); expect(await dir.suspendedIn(pat)).toEqual([]);
      await admin.query("update public.memberships set status = 'Suspended' where tenant_id = $1 and user_id = $2", [O, quin]); // the person themselves only, by the company's name
      try { expect(await dir.suspendedIn(quin)).toEqual(["Company O"]); expect(await dir.suspendedIn(pat)).toEqual([]); } finally { await admin.query("update public.memberships set status = 'Active' where tenant_id = $1 and user_id = $2", [O, quin]); }
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [O]);
      try {
        expect(await dir.inPausedCompany(pat)).toBe(true); expect(await dir.inPausedCompany(zed)).toBe(false);
        expect((await dir.members(O, "", "Active")).filter((m) => m.role === "admin").map((m) => m.userId)).toEqual(expect.arrayContaining([pat, quin])); // the admins of a closing company
      } finally { await admin.query("update public.tenants set status = 'Active' where id = $1", [O]); }
    });
  });

  describe("governance settings registry (0035)", () => {
    // a company of its own: two admins; Zoe and Yan are platform super admins with live elevations
    const G = randomUUID(); let gia = "", hal = "", zoe = "", yan = "";
    let dir: PgDirectory; let plat: PgPlatform;
    const log = (actorId: string, tenantId: string | null = G) => (action: string, target: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId, action, target, cat: "Access", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
    beforeAll(async () => {
      dir = new PgDirectory(app); plat = new PgPlatform(app);
      [gia, hal, zoe, yan] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      for (const [id, email, person] of [[gia, "gia@g.example.test", "Gia Lowe"], [hal, "hal@g.example.test", "Hal Byrne"], [zoe, "zoe@platform.example.test", "Zoe Kerr"], [yan, "yan@platform.example.test", "Yan Ortiz"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'super', $3)", [zoe, yan, now]);
      await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Setting a customer tier', 'OPS-35', $3, $4), ($2, 'Setting a customer tier', 'OPS-35', $3, $4)", [zoe, yan, Date.now() - 1000, Date.now() + 1800_000]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-gov', 'Company G', $2)", [G, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'admin', 'Active', $4)", [G, gia, hal, now]);
    });

    it("a company's settings: written by its admins through row level security; another company reads and writes nothing", async () => {
      expect(await dir.governanceOf(G, gia)).toEqual({ company: { values: {}, delegates: [] }, platform: { tier: "standard", locks: {} } });
      await dir.setGovernance(G, gia, { values: { "risk.maxAcceptanceMonths": { v: 6, version: 1, by: "Gia Lowe", byId: gia, at: now } }, delegates: [hal] }, now, log(gia)("governance.setting.changed", "tightened"));
      expect((await dir.governanceOf(G, gia)).company.values["risk.maxAcceptanceMonths"].v).toBe(6);
      expect((await app.tx(ctxA(), (q) => q.query("select governance from tenant_settings where tenant_id = $1", [G])))).toEqual([]); // another company
      expect(await code(admin.query("update public.tenant_settings set governance = '[]'::jsonb where tenant_id = $1", [G]))).toMatch(/tenant_settings_governance_check/);
      // the platform row: never written by the company, not even its own row
      expect(await code(app.tx({ tenantId: G, userId: gia }, (q) => q.query("insert into governance_platform (tenant_id, tier, updated_ms) values ($1, 'standard', $2)", [G, now])))).toBe("42501");
    });

    it("a loosening applies when a second admin approves, only from the value in force when it was asked", async () => {
      const ask = () => dir.requestApproval(G, gia, { kind: "team-setting", title: "Loosen", subject: "risk.maxAcceptanceMonths", payload: { key: "risk.maxAcceptanceMonths", from: 6, to: 12, reason: "Committee agreed in December" }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 3600_000 }, now, log(gia)("approval.team-setting.requested", "Loosen"));
      const id = await ask();
      expect(await dir.decideApproval(G, { id: hal, role: "admin" }, id, true, "Agreed in the committee", now, log(hal))).toEqual({ ok: true, status: "Approved" });
      expect((await dir.governanceOf(G, gia)).company.values["risk.maxAcceptanceMonths"]).toMatchObject({ v: 12, version: 2, byId: gia });
      const stale = await ask(); // asked from 6, but 12 is in force now
      expect(await dir.decideApproval(G, { id: hal, role: "admin" }, stale, true, "Agreed in the committee", now, log(hal))).toEqual(expect.objectContaining({ ok: false, code: 409 }));
    });

    it("platform_set_governance: only for an approved request, by the super admin who approved it, and the company's log records it", async () => {
      const id = await plat.requestApproval(zoe, { kind: "platform-governance", title: "Set governance", subject: G, payload: { companyId: G, ref: "cust-gov", tier: "regulated", locks: { "risk.maxAcceptanceMonths": "Required by the regulator" }, reason: "Signed the regulated plan" }, ttlMs: 3600_000 }, now, log(zoe, null)("approval.platform-governance.requested", "Set governance"));
      expect(await code(app.tx({ tenantId: null, userId: zoe, platform: true }, (q) => q.query("select platform_set_governance($1)", [id])))).toBe("42501"); // not approved yet
      expect(await plat.decideApproval({ id: zoe, role: "super" }, id, true, "Checked the order form", now, log(zoe, null))).toEqual(expect.objectContaining({ ok: false })); // the requester
      expect(await plat.decideApproval({ id: yan, role: "super" }, id, true, "Checked the order form", now, log(yan, null))).toEqual({ ok: true, status: "Approved" });
      expect((await dir.governanceOf(G, gia)).platform).toEqual({ tier: "regulated", locks: { "risk.maxAcceptanceMonths": "Required by the regulator" } });
      expect(await plat.companyGovernance(zoe, G)).toEqual({ tier: "regulated", locks: { "risk.maxAcceptanceMonths": "Required by the regulator" } });
      expect((await admin.query("select actor, target from public.audit_log where tenant_id = $1 and action = 'governance.platform.changed'", [G])).rows).toEqual([{ actor: "Platform", target: `Plan tier standard → regulated; locked: risk.maxAcceptanceMonths; set by Selvara platform staff (${id})` }]);
      // applied once, by the approver only, with the request's own values: nothing to pass in, nothing to apply again
      for (const who of [yan, zoe]) expect(await code(app.tx({ tenantId: null, userId: who, platform: true }, (q) => q.query("select platform_set_governance($1)", [id])))).toBe("42501");
      expect((await dir.governanceOf(G, gia)).platform.tier).toBe("regulated");
    });
  });

  describe("the scheduler (0036)", () => {
    const S = randomUUID(); const sue = randomUUID(); const ian = randomUUID();
    const job = { tenantId: null, userId: null, platform: true, system: "retention-purge" as const };
    let ws: PgWsStore;
    beforeAll(async () => {
      ws = new PgWsStore(app, new MemoryStore(() => Date.now()));
      for (const [id, email, person] of [[sue, "sue@s.example.test", "Sue Park"], [ian, "ian@s.example.test", "Ian Moss"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-sched', 'Company S', $2)", [S, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'employee', 'Active', $4)", [S, sue, ian, now]);
    });
    it("scheduler_tenants and scheduler_log: for the scheduled jobs only, active companies, and only the scheduler's two entries", async () => {
      const ids = (await app.tx(job, (q) => q.query<{ t: string[] }>("select public.scheduler_tenants() as t")))[0].t;
      expect(ids).toContain(S);
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [S]);
      expect(await new PgPlatform(app).schedulerTenants()).not.toContain(S);
      await admin.query("update public.tenants set status = 'Active' where id = $1", [S]);
      for (const ctx of [{ tenantId: S, userId: sue }, { tenantId: null, userId: null, platform: true, system: "billing-webhook" as const }, { tenantId: S, userId: sue, system: "retention-purge" as const }]) {
        expect(await code(app.tx(ctx, (q) => q.query("select public.scheduler_tenants()")))).toBe("42501");
        expect(await code(app.tx(ctx, (q) => q.query("select public.scheduler_log('system.job.run', 'x', 1)")))).toBe("42501");
      }
      expect(await code(app.tx(job, (q) => q.query("select public.scheduler_log('retention.purged', 'x', 1)")))).toBe("22023");
      const at = Date.now();
      await new PgPlatform(app).jobLog("system.job.run", "a synthetic run", at);
      expect((await admin.query("select actor, tenant_id, space from public.audit_log where action = 'system.job.run' and at_ms = $1", [at])).rows).toEqual([{ actor: "System", tenant_id: null, space: "admin" }]);
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect((await admin.query("select has_function_privilege($1, 'public.scheduler_tenants()', 'execute') as ok", [role])).rows[0].ok).toBe(false);
      }
    });
    it("0047 (BP-011): the last completed run and the last one with the daily jobs are kept by the scheduled jobs only; none reads as null", async () => {
      const plat = new PgPlatform(app);
      await admin.query("delete from public.platform_records where kind = 'scheduler-run'");
      expect(await plat.lastRuns()).toEqual({ last: null, daily: null });
      const run = { at: now, finishedAt: now + 5, companies: 2, jobs: { "issue-sla": { done: 1, failed: 0 } } };
      await plat.recordRun(run); expect(await plat.lastRuns()).toEqual({ last: run, daily: null });
      const daily = { ...run, daily: true, jobs: { "issue-sla": { done: 0, failed: 2 } } };
      await plat.recordRun(daily); expect(await plat.lastRuns()).toEqual({ last: daily, daily });
      const later = { ...run, finishedAt: now + 10, jobs: { "issue-sla": { done: 0, failed: 1 } } };
      await plat.recordRun(later); expect(await plat.lastRuns()).toEqual({ last: later, daily }); // an hourly run leaves the daily one
      expect((await admin.query("select count(*)::int as n from public.platform_records where kind = 'scheduler-run'")).rows[0].n).toBe(2);
      for (const ctx of [{ tenantId: S, userId: sue }, { tenantId: null, userId: null, platform: true, system: "billing-webhook" as const }, { tenantId: S, userId: sue, system: "retention-purge" as const }]) {
        expect(await code(app.tx(ctx, (q) => q.query("select public.scheduler_record_run($1::jsonb)", [JSON.stringify(run)])))).toBe("42501");
      }
      expect(await code(app.tx({ tenantId: S, userId: sue }, (q) => q.query("select public.scheduler_last_run()")))).toBe("42501");
      expect(await code(app.tx(job, (q) => q.query("select public.scheduler_record_run('{}'::jsonb)")))).toBe("22023");
      for (const fn of ["public.scheduler_record_run(jsonb)", "public.scheduler_last_run()", "public.platform_company_holds()", "public.company_held_kinds(uuid)"]) for (const role of ["anon", "authenticated", "service_role"]) {
        expect((await admin.query("select has_function_privilege($1, $2, 'execute') as ok", [role, fn])).rows[0].ok, `${role} ${fn}`).toBe(false);
      }
    });
    it("a job runs inside each company as System, and tells and records once", async () => {
      const { runTick } = await import("@/server/scheduler");
      await ws.tx({ id: sue, name: "Sue Park", role: "admin", tenantId: S, ip: "198.51.100.61" }, Date.now(), (t) => t.insert("issue", "ISS-1", { id: "ISS-1", title: "Synthetic issue", sev: "High", status: "Open", owner: "Ian Moss", ownerId: ian, createdBy: "Sue Park", createdById: sue, dueDate: "2020-01-01", tasks: [] }));
      const d = { dir: new PgDirectory(app), plat: new PgPlatform(app), ws, now: () => Date.now() } as unknown as Parameters<typeof runTick>[0];
      const first = await runTick(d, ["issue-sla"]); const second = await runTick(d, ["issue-sla"]);
      expect(first.jobs["issue-sla"]).toEqual({ done: 2, failed: 0 }); // overdue, and escalated (years past due)
      expect(second.jobs["issue-sla"]).toEqual({ done: 0, failed: 0 });
      const entries = (await admin.query("select actor, action from public.audit_log where tenant_id = $1 and action like 'issue.%' order by at_ms, action desc", [S])).rows;
      expect(entries).toEqual([{ actor: "System", action: "issue.overdue" }, { actor: "System", action: "issue.escalated" }]);
      expect((await admin.query("select count(*)::int as n from public.ws_records where tenant_id = $1 and kind = 'job-stamp'", [S])).rows[0].n).toBe(2);
    });
  });

  describe("duties (0037)", () => {
    const D = randomUUID(); const ann = randomUUID(); const bo = randomUUID(); const cy = randomUUID();
    let dir: PgDirectory;
    const log = (actorId: string) => (action: string, target: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId: D, action, target, cat: "Access", space: "ws", ip: "198.51.100.7" });
    beforeAll(async () => {
      dir = new PgDirectory(app);
      for (const [id, email, person] of [[ann, "ann@d.example.test", "Ann Roy"], [bo, "bo@d.example.test", "Bo Diaz"], [cy, "cy@d.example.test", "Cy Lam"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-duty', 'Company D', $2)", [D, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($1, $3, 'admin', 'Active', $5), ($1, $4, 'owner', 'Active', $5)", [D, ann, bo, cy, now]);
    });
    it("stores only known extra duties, written by the company's admins; another company sees nothing", async () => {
      expect(await dir.setDuties(D, ann, cy, [], ["privacy_officer"], now, log(ann)("member.duty.granted", "Cy Lam: Privacy Officer"))).toBe(true);
      expect((await dir.members(D, ann, "Active")).find((m) => m.userId === cy)!.duties).toEqual(["privacy_officer"]);
      expect(await dir.setDuties(D, ann, cy, [], ["risk_committee"], now, log(ann)("member.duty.granted", "stale"))).toBe(false); // not what is stored now
      expect(await code(admin.query("update public.memberships set duties = '{workspace_admin}' where tenant_id = $1 and user_id = $2", [D, cy]))).toMatch(/memberships_duties_check/);
      expect(await app.tx(ctxA(), (q) => q.query("select duties from memberships where tenant_id = $1", [D]))).toEqual([]);
    });
    it("a member whose role holds no duties, or who leaves, loses them", async () => {
      await admin.query("update public.memberships set role = 'auditor' where tenant_id = $1 and user_id = $2", [D, cy]);
      expect((await admin.query("select duties from public.memberships where tenant_id = $1 and user_id = $2", [D, cy])).rows[0].duties).toEqual([]);
      await admin.query("update public.memberships set role = 'owner' where tenant_id = $1 and user_id = $2", [D, cy]);
    });
    it("a team-duty request applies when a second admin approves, checked again against the plan tier", async () => {
      const ask = (duty: string) => dir.requestApproval(D, ann, { kind: "team-duty", title: `Give ${duty}`, subject: cy, payload: { userId: cy, name: "Cy Lam", duty, reason: "Joins the committee" }, needs: 1, approverRoles: ["admin"], forbid: [cy], ttlMs: 3600_000 }, now, log(ann)("approval.team-duty.requested", duty));
      const id = await ask("risk_committee");
      expect(await dir.decideApproval(D, { id: bo, role: "admin" }, id, true, "Board minute confirms it", now, log(bo))).toEqual({ ok: true, status: "Approved" });
      expect((await dir.members(D, ann, "Active")).find((m) => m.userId === cy)!.duties).toEqual(["risk_committee"]);
      await admin.query("insert into public.governance_platform (tenant_id, tier, locks, updated_ms) values ($1, 'regulated', '{}'::jsonb, $2)", [D, now]);
      const toxic = await ask("control_tester"); // Control Owner (the owner role) and Control Tester on the Regulated tier
      expect(await dir.decideApproval(D, { id: bo, role: "admin" }, toxic, true, "Board minute confirms it", now, log(bo))).toEqual(expect.objectContaining({ ok: false, code: 409 }));
    });
  });

  describe("outside access (0038)", () => {
    const E = randomUUID(); const eva = randomUUID(); const oli = randomUUID(); const ada = randomUUID();
    let dir: PgDirectory;
    beforeAll(async () => {
      dir = new PgDirectory(app);
      for (const [id, email, person] of [[eva, "eva@e.example.test", "Eva Moss"], [oli, "oli@e.example.test", "Oli Park"], [ada, "ada@e.example.test", "Ada Lin"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-out', 'Company E', $2)", [E, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Active', $5), ($1, $3, 'auditor', 'Active', $5), ($1, $4, 'admin', 'Active', $5)", [E, eva, oli, ada, now]);
    });
    it("records a member's activity at most once an hour, and lists it", async () => {
      await dir.touchMember(E, eva, now);
      await dir.touchMember(E, eva, now + 600_000); // within the hour: unchanged
      expect((await dir.members(E, eva, "Active")).find((m) => m.userId === eva)!.lastActive).toBe(now);
      await dir.touchMember(E, eva, now + 3_700_000);
      expect((await dir.members(E, eva, "Active")).find((m) => m.userId === eva)!.lastActive).toBe(now + 3_700_000);
    });
    it("the system ends an External Auditor's membership, with no person as decider, and never an admin's or another role's", async () => {
      const entry = (target: string): AuditRow => ({ at: now, actor: "System", actorId: null, tenantId: E, action: "member.auditor.expired", target, cat: "Access", space: "ws", ip: "system" });
      expect(await dir.expireMember(E, eva, "auditor", "No live engagement", now, entry("wrong role"))).toBe(false);
      expect(await dir.expireMember(E, ada, "admin", "No live engagement", now, entry("an admin"))).toBe(false);
      expect(await dir.expireMember(E, oli, "auditor", "No live engagement for 30 days", now, entry("Oli Park"))).toBe(true);
      expect((await admin.query("select status, decided_by from public.memberships where tenant_id = $1 and user_id = $2", [E, oli])).rows[0]).toEqual({ status: "Removed", decided_by: null });
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'member.auditor.expired'", [E])).rows[0].n).toBe(1);
    });
  });

  describe("verified domains (0040, SSO phase S1)", () => {
    const F = randomUUID(); const G = randomUUID(); const fay = randomUUID(); const fin = randomUUID(); const gus = randomUUID();
    let dir: PgDirectory;
    const pgCode = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return String((e as { code?: unknown }).code); } };
    const entry = (tenantId: string, actorId: string | null, action: string): AuditRow => ({ at: now, actor: "Someone", actorId, tenantId, action, target: "target", cat: "Access", space: "ws", ip: "198.51.100.7" });
    const row = (id: string, domain: string) => ({ id, domain, challenge: "c".repeat(32), status: "Pending" as const, createdBy: "Someone", createdAt: now, verifiedAt: null, lastCheckAt: null, failures: 0 });
    const verified = { status: "Verified" as const, failures: 0, verifiedAt: now, lastCheckAt: now };
    beforeAll(async () => {
      dir = new PgDirectory(app);
      for (const [id, email, person] of [[fay, "fay@dom-f.example.test", "Fay Lee"], [fin, "fin@dom-f.example.test", "Fin Roe"], [gus, "gus@dom-g.example.test", "Gus Hale"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-dom-f', 'Company F', $3), ($2, 'cust-dom-g', 'Company G', $3)", [F, G, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $6), ($1, $3, 'employee', 'Active', $6), ($4, $5, 'admin', 'Active', $6)", [F, fay, fin, G, gus, now]);
    });
    it("lets a company's admin add, verify and remove its own domains, with their entries", async () => {
      expect(await dir.addDomain(F, fay, row("DOM-f0000001", "f.example.test"), now, entry(F, fay, "team.domain.added"))).toBe(true);
      expect(await dir.addDomain(F, fay, row("DOM-f0000002", "f.example.test"), now, entry(F, fay, "team.domain.added"))).toBe(false); // the same domain twice
      expect(await dir.checkDomain(F, fay, "DOM-f0000001", { status: "Pending", failures: 0 }, verified, now, entry(F, fay, "team.domain.verified"))).toBe("ok");
      expect(await dir.checkDomain(F, fay, "DOM-f0000001", { status: "Pending", failures: 0 }, verified, now, null)).toBe("changed"); // a stale copy
      expect((await dir.domains(F, fay)).map((x) => [x.domain, x.status])).toEqual([["f.example.test", "Verified"]]);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action like 'team.domain.%'", [F])).rows[0].n).toBe(2);
    });
    it("keeps a domain Verified in one company at most, though the other company cannot see it", async () => {
      expect(await dir.addDomain(G, gus, row("DOM-g0000001", "f.example.test"), now, entry(G, gus, "team.domain.added"))).toBe(true); // claims may coexist
      expect(await dir.domains(G, gus)).toHaveLength(1); // only its own row
      expect(await dir.checkDomain(G, gus, "DOM-g0000001", { status: "Pending", failures: 0 }, verified, now, entry(G, gus, "team.domain.verified"))).toBe("taken");
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'team.domain.verified'", [G])).rows[0].n).toBe(0); // rolled back with it
      expect(await pgCode(admin.query("update public.company_domains set status = 'Verified', verified_ms = $2 where tenant_id = $1", [G, now]))).toBe("23505"); // even for the owner of the database
      // F removes it; then G may verify it
      expect((await dir.removeDomain(F, fay, "DOM-f0000001", now, () => entry(F, fay, "team.domain.removed")))?.domain).toBe("f.example.test");
      expect(await dir.checkDomain(G, gus, "DOM-g0000001", { status: "Pending", failures: 0 }, verified, now, null)).toBe("ok");
    });
    it("lists the active members of this company whose address is in none of its verified domains", async () => {
      expect(await dir.membersOutside(F, [])).toEqual([{ name: "Fay Lee", email: "fay@dom-f.example.test" }, { name: "Fin Roe", email: "fin@dom-f.example.test" }]);
      expect(await dir.membersOutside(F, ["dom-f.example.test"])).toEqual([]); expect(await dir.membersOutside(G, ["dom-f.example.test"])).toEqual([{ name: "Gus Hale", email: "gus@dom-g.example.test" }]);
    });
    it("hides them from other companies and refuses writes by members who are not admins", async () => {
      await dir.addDomain(F, fay, row("DOM-f0000003", "f2.example.test"), now, entry(F, fay, "team.domain.added"));
      expect(await app.tx({ tenantId: G, userId: gus }, (q) => q.query("select id from company_domains where tenant_id = $1", [F]))).toEqual([]);
      expect(await app.tx({ tenantId: F, userId: gus }, (q) => q.query("select id from company_domains"))).toEqual([]); // not a member of F
      expect((await app.tx({ tenantId: F, userId: fin }, (q) => q.query("select id from company_domains"))).length).toBe(1); // a member reads them
      expect(await app.tx({ tenantId: F, userId: fin }, (q) => q.query("delete from company_domains where tenant_id = $1 returning id", [F]))).toEqual([]);
      expect(await code(app.tx({ tenantId: F, userId: fin }, (q) => q.query("insert into company_domains (tenant_id, id, domain, challenge, created_by_name, created_ms, updated_ms) values ($1, 'DOM-x0000001', 'x.example.test', $2, 'Fin', $3, $3)", [F, "c".repeat(32), now])))).toBe("42501");
      expect(await code(app.tx({ tenantId: G, userId: gus }, (q) => q.query("insert into company_domains (tenant_id, id, domain, challenge, created_by_name, created_ms, updated_ms) values ($1, 'DOM-x0000002', 'x.example.test', $2, 'Gus', $3, $3)", [F, "c".repeat(32), now])))).toBe("42501");
    });
    it("lets the scheduler (no person) record a re-check, and refuses malformed rows", async () => {
      expect(await dir.domains(F, "")).toHaveLength(1);
      expect(await dir.checkDomain(F, "", "DOM-f0000003", { status: "Pending", failures: 0 }, { status: "Pending", failures: 0, verifiedAt: null, lastCheckAt: now }, now, null)).toBe("ok");
      expect(await pgCode(admin.query("update public.company_domains set status = 'Verified', verified_ms = null where tenant_id = $1", [F]))).toBe("23514");
      expect(await pgCode(admin.query("update public.company_domains set domain = 'Not A Domain' where tenant_id = $1", [F]))).toBe("23514");
    });
  });
  describe("provisioning by the identity provider (0041, SSO phase S4)", () => {
    const S = randomUUID(); const sam = randomUUID(); const sky = randomUUID(); const sol = randomUUID();
    let dir: PgDirectory;
    const pgCode = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return String((e as { code?: unknown }).code); } };
    const entry = (action: string): AuditRow => ({ at: now, actor: "SCIM (token Okta)", actorId: null, tenantId: S, action, target: "target", cat: "Access", space: "ws", ip: "203.0.113.9" });
    beforeAll(async () => {
      dir = new PgDirectory(app);
      for (const [id, email, person] of [[sam, "sam@scim-s.example.test", "Sam Ito"], [sky, "sky@scim-s.example.test", "Sky Moe"], [sol, "sol@scim-s.example.test", "Sol Paz"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-scim-s', 'Company S', $2)", [S, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $4), ($1, $3, 'admin', 'Active', $4)", [S, sam, sky, now]);
    });
    it("adds a person as Member with the source 'scim', restores a removed one, and leaves an active member as they are", async () => {
      expect(await dir.provisionMember(S, sol, now, entry("member.provisioned"))).toBe("added");
      expect((await admin.query("select role, status, source from public.memberships where tenant_id = $1 and user_id = $2", [S, sol])).rows[0]).toEqual({ role: "employee", status: "Active", source: "scim" });
      expect(await dir.provisionMember(S, sol, now, entry("member.provisioned"))).toBe("already");
      expect(await dir.provisionMember(S, sam, now, entry("member.provisioned"))).toBe("already"); // an admin keeps their role
      expect((await admin.query("select role from public.memberships where tenant_id = $1 and user_id = $2", [S, sam])).rows[0].role).toBe("admin");
      // the system (no person) ends a membership: decided_by stays empty
      expect(await dir.removeMember(S, "", sol, "Deprovisioned", now, entry("member.removed"))).toBe("ok");
      expect((await admin.query("select status, decided_by from public.memberships where tenant_id = $1 and user_id = $2", [S, sol])).rows[0]).toEqual({ status: "Removed", decided_by: null });
      expect(await dir.provisionMember(S, sol, now, entry("member.provisioned"))).toBe("restored");
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'member.provisioned'", [S])).rows[0].n).toBe(2);
    });
    it("withdraws every open role or duty request about one person, as the system, in that company only", async () => {
      const ask = (kind: "team-role" | "team-duty" | "team-setting", subject: string) => dir.requestApproval(S, sam, { kind, title: `${kind} for ${subject.slice(0, 4)}`, subject, payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 3600_000 }, now, entry(`approval.${kind}.requested`));
      const [role, duty, setting, other] = [await ask("team-role", sol), await ask("team-duty", sol), await ask("team-setting", sol), await ask("team-role", sky)];
      expect(await dir.withdrawAccessRequests(randomUUID(), sol, (action, target) => ({ ...entry(action), target }))).toBe(0);
      expect(await dir.withdrawAccessRequests(S, sol, (action, target) => ({ ...entry(action), target }))).toBe(2);
      const st = new Map((await admin.query("select id, status from public.approvals where tenant_id = $1", [S])).rows.map((x) => [x.id, x.status])); expect([role, duty, setting, other].map((x) => st.get(x))).toEqual(["Withdrawn", "Withdrawn", "Pending", "Pending"]);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action in ('approval.team-role.withdrawn', 'approval.team-duty.withdrawn')", [S])).rows[0].n).toBe(2);
    });
    it("keeps a deleted person's link record, out of every read, and uses it again", async () => {
      const ws = new PgWsStore(app, new MemoryStore(() => now)); const idp = { id: "", name: "SCIM (token Okta)", role: "system", tenantId: S, ip: "203.0.113.9" };
      const on = { id: sol, userName: "sol@scim-s.example.test", externalId: "00u7", active: true }; const over = { id: sol, userName: "", externalId: null, active: false, removedAt: now };
      const seen = () => ws.tx(idp, now, async (t) => [await t.count("scim-user", { gone: false }), (await t.find("scim-user", { userName: on.userName, gone: false }, { limit: 1 })).length]);
      await ws.tx(idp, now, (t) => t.insert("scim-user", sol, on)); expect(await seen()).toEqual([1, 1]);
      await ws.tx(idp, now, async (t) => t.update("scim-user", sol, over, (await t.get("scim-user", sol))!.version)); expect(await seen()).toEqual([0, 0]);
      expect(await ws.tx(idp, now, (t) => t.count("scim-user", { gone: true }))).toBe(1);
      await ws.tx(idp, now, async (t) => t.update("scim-user", sol, on, (await t.get("scim-user", sol))!.version)); expect(await seen()).toEqual([1, 1]);
      // why it is kept: the id of a removed record can never be used again
      await ws.tx(idp, now, async (t) => t.remove("scim-user", sol, (await t.get("scim-user", sol))!.version));
      await expect(ws.tx(idp, now, (t) => t.insert("scim-user", sol, on))).rejects.toThrow(/already taken/);
    });
    it("refuses an unknown source", async () => {
      expect(await pgCode(admin.query("update public.memberships set source = 'csv' where tenant_id = $1", [S]))).toBe("23514");
    });
    it("lets the system change a provisioned member's role from their groups (SSO phase S5), with its entry", async () => {
      expect(await dir.setRole(S, "", sol, "employee", "analyst", now, entry("member.role.changed"))).toBe(true);
      expect((await admin.query("select role from public.memberships where tenant_id = $1 and user_id = $2", [S, sol])).rows[0].role).toBe("analyst");
      expect(await dir.setRole(S, "", sol, "employee", "owner", now, entry("member.role.changed"))).toBe(false); // a stale "from"
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id = $1 and action = 'member.role.changed'", [S])).rows[0].n).toBe(1);
    });
  });

  describe("single sign-on sessions (0042, SSO phase S2b)", () => {
    const H = randomUUID(); const J = randomUUID(); const hal = randomUUID();
    const pgCode = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return String((e as { code?: unknown }).code); } };
    beforeAll(async () => {
      await admin.query("insert into auth.users (id, email) values ($1, 'hal@sso-h.example.test')", [hal]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'hal@sso-h.example.test', 'Hal Ode', 'Active', $2)", [hal, now]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-sso-h', 'Company H', $3), ($2, 'cust-sso-j', 'Company J', $3)", [H, J, now]);
      await admin.query("insert into public.company_domains (tenant_id, id, domain, challenge, status, created_by_name, created_ms, updated_ms, verified_ms) values ($1, 'DOM-h0000001', 'sso-h.example.test', $3, 'Verified', 'Someone', $4, $4, $4), ($2, 'DOM-j0000001', 'sso-j.example.test', $3, 'Pending', 'Someone', $4, $4, null)", [H, J, "c".repeat(32), now]);
    });
    it("finds the company of a Verified domain only, for the server only", async () => {
      const dir = new PgDirectory(app);
      expect(await dir.ssoTenantOfDomain("SSO-H.example.test ")).toBe(H);
      expect(await dir.ssoTenantOfDomain("sso-j.example.test")).toBeNull(); // not verified
      expect(await dir.ssoTenantOfDomain("nobody.example.test")).toBeNull();
      await admin.query("update public.tenants set status = 'Suspended' where id = $1", [H]);
      expect(await dir.ssoTenantOfDomain("sso-h.example.test")).toBeNull(); // a suspended company has no single sign-on
      await admin.query("update public.tenants set status = 'Active' where id = $1", [H]);
      expect((await admin.query("select has_function_privilege('authenticated', 'public.sso_tenant_of_domain(text)', 'execute') as ok")).rows[0].ok).toBe(false);
      expect((await admin.query("select has_function_privilege('anon', 'public.sso_tenant_of_domain(text)', 'execute') as ok")).rows[0].ok).toBe(false);
    });
    it("records how a session signed in, and refuses any other method", async () => {
      await admin.query("insert into public.sessions (id_hash, user_id, device, ip, created_ms, last_seen_ms, expires_ms, tenant_id, auth_method, sso_connection) values ('sso-session-1', $1, 'Test', '198.51.100.7', $2, $2, $3, $4, 'sso', 'oidc-0001')", [hal, now, now + 3600_000, H]);
      expect((await admin.query("select auth_method, sso_connection from public.sessions where id_hash = 'sso-session-1'")).rows[0]).toEqual({ auth_method: "sso", sso_connection: "oidc-0001" });
      // 0046 (CONTROLS AUTH-30): a sign-in link by email is the third method; anything else is still refused
      expect(await pgCode(admin.query("update public.sessions set auth_method = 'magic' where id_hash = 'sso-session-1'"))).toBe("ok");
      expect(await pgCode(admin.query("update public.sessions set auth_method = 'token' where id_hash = 'sso-session-1'"))).toBe("23514");
    });
  });

  describe("NDA acceptance records (0049)", () => {
    it("are never changed or removed, by a member's transaction or a direct update; other records still are", async () => {
      const at = Date.now(); const ins = (id: string, kind: string) => admin.query("insert into public.ws_records (tenant_id, kind, id, data, version, created_ms, updated_ms) values ($1, $2, $3, $4, 1, $5, $5)", [A, kind, id, JSON.stringify({ id, accountId: "TA-1" }), at]);
      await ins("NA-DB1", "trust-nda-acceptance"); await ins("TA-DB1", "trust-account");
      for (const set of ["data = '{}'::jsonb, version = version + 1", `deleted_ms = ${at}, version = version + 1`, "version = version + 1"]) {
        await expect(admin.query(`update public.ws_records set ${set} where tenant_id = $1 and id = 'NA-DB1'`, [A])).rejects.toThrow(/kept as it was written/);
        expect(await code(app.tx({ tenantId: A, userId: alex }, (q) => q.query(`update public.ws_records set ${set} where tenant_id = $1 and id = 'NA-DB1'`, [A])))).toBe("42501");
      }
      expect((await admin.query("select data, version from public.ws_records where tenant_id = $1 and id = 'NA-DB1'", [A])).rows).toEqual([{ data: { id: "NA-DB1", accountId: "TA-1" }, version: 1 }]);
      await admin.query("update public.ws_records set data = '{}'::jsonb, version = version + 1 where tenant_id = $1 and id = 'TA-DB1'", [A]);
      await admin.query("delete from public.ws_records where tenant_id = $1 and id in ('NA-DB1', 'TA-DB1')", [A]);
    });
    it("a company may set their period and a legal hold, and an unknown kind is still refused", async () => {
      const ok = async (v: object) => (await admin.query<{ x: boolean }>("select public.valid_retention($1) as x", [JSON.stringify(v)])).rows[0].x;
      expect(await ok({ nda: { months: 96, hold: { by: "Casey", at: 1 } } })).toBe(true); expect(await ok({ nda: { months: 0 } })).toBe(false); expect(await ok({ ndas: { months: 84 } })).toBe(false);
    });
  });

  describe("the reset of an ordinary member that nobody else in the company could approve (0052)", () => {
    // a company of its own: Ama its only admin, Bo a Member; Zoe and Yan are elevated platform super admins (Yan is a member here too), Una is not elevated
    const R = randomUUID(); const R2 = randomUUID(); const [ama, bo, cy, zoe, yan, una] = Array.from({ length: 6 }, () => randomUUID()); const HOUR = 3600_000;
    const MIG = readFileSync(path.join(MIGRATIONS, "0052_assisted_member_resets.sql"), "utf8"); let plat: PgPlatform;
    const WHY = "Checked with the company on a call"; const log = async () => (await admin.query("select actor, action, target, cat from public.audit_log where tenant_id = $1 and (action like 'approval.%' or action like 'person.%') order by seq", [R])).rows as { actor: string; action: string; target: string; cat: string }[];
    const ask = async (kind = "mfa-reset-member", over: { person?: string; roles?: string[]; ends?: number; by?: string } = {}) => { const person = over.person ?? bo; const id = randomUUID();
      await admin.query("insert into public.approvals (id, tenant_id, domain, kind, title, subject_ref, payload, needs, approver_roles, forbid, requested_by, status, created_ms, expires_ms) values ($1, $2, 'ws', $3, 'Reset MFA for Bo Lind', 'Bo Lind', $4, 1, $5, $6, $7, 'Pending', $8, $9)",
        [id, R, kind, JSON.stringify({ personId: person, person: "Bo Lind", reason: "Lost authenticator device", reasonText: "Called back on the number on file", ticket: "SEC-12", checks: [true, true, true], other: "not for Selvara" }), over.roles ?? ["platform"], [person], over.by ?? ama, Date.now() - HOUR, over.ends ?? Date.now() + HOUR]); return id; };
    const decide = (who: string, id: string, approve = true, why = WHY, apply = async () => {}) => plat.resetDecide(who, id, approve, why, Date.now(), { at: Date.now(), actor: "Zoe", actorId: who, tenantId: null, action: approve ? "platform.assist.approved" : "platform.assist.rejected", target: id, cat: "Platform", space: "admin", ip: "198.51.100.7" }, apply);
    const status = async (id: string) => (await admin.query("select status from public.approvals where id = $1", [id])).rows[0].status;
    const member = (id: string, set: string) => admin.query(`update public.memberships set ${set} where tenant_id = $1 and user_id = $2`, [R, id]);
    beforeAll(async () => {
      plat = new PgPlatform(app);
      for (const [id, email, person] of [[ama, "ama@reset52.example.test", "Ama Boro"], [bo, "bo@reset52.example.test", "Bo Lind"], [cy, "cy@reset52.example.test", "Cy Dahl"], [zoe, "zoe@staff52.example.test", "Zoe Hart"], [yan, "yan@staff52.example.test", "Yan Moe"], [una, "una@staff52.example.test", "Una Fry"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]); await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $4), ($2, 'super', $4), ($3, 'super', $4)", [zoe, yan, una, now]);
      for (const x of [zoe, yan]) await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Deciding assisted requests', 'OPS-52', $2, $3)", [x, Date.now() - 1000, Date.now() + 1800_000]);
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-reset', 'Company R', $3), ($2, 'cust-reset2', 'Company R2', $3)", [R, R2, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($1, $3, 'employee', 'Active', $5), ($1, $4, 'employee', 'Suspended', $5)", [R, ama, bo, yan, now]);
    });

    it("the functions of the people decisions neither list nor decide one, and a company member cannot vote on it", async () => {
      const id = await ask(); const own = (q: string, args: unknown[] = []) => app.tx({ tenantId: null, userId: zoe, platform: true }, (t) => t.query(q, args));
      expect((await own("select id from platform_assist_requests()")).some((x) => x.id === id)).toBe(false); expect((await own("select platform_assist_decide($1, true, $2) as r", [id, WHY]))[0].r).toBe("not-found");
      expect(await own("select id from approvals where id = $1", [id])).toEqual([]);
      expect(await code(app.tx({ tenantId: R, userId: bo }, (q) => q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, $4)", [id, bo, now, WHY])))).toBe("42501");
      expect(await status(id)).toBe("Pending"); await admin.query("delete from public.approvals where id = $1", [id]);
    });
    it("a super admin reads the request only, and an elevated one decides it: both entries of the company's log, one of Selvara's, once", async () => {
      const id = await ask(); const row = (await plat.assistRequests(zoe)).find((x) => x.id === id)!;
      expect(row).toMatchObject({ ref: "cust-reset", company: "Company R", kind: "mfa-reset-member", requester: "Ama Boro", requestedBy: ama, detail: { name: "Bo Lind" }, reset: { own: false, payload: { person: "Bo Lind", personId: bo, reason: "Lost authenticator device", ticket: "SEC-12", checks: [true, true, true] } } });
      expect(row.reset!.payload).not.toHaveProperty("other"); expect((await plat.assistRequests(yan)).find((x) => x.id === id)!.reset!.own).toBe(true);
      expect(await code(plat.assistRequests(ama))).toBe("42501"); expect(await code(decide(una, id))).toBe("42501"); expect(await code(decide(ama, id))).toBe("42501"); expect(await code(decide(zoe, id, true, "short"))).toBe("22023");
      expect(await decide(yan, id)).toBe("own"); expect(await decide(yan, id, false)).toBe("own"); // a member of the company, suspended included
      await expect(decide(zoe, id, true, WHY, async () => { throw new Error("the authentication service is not reachable"); })).rejects.toThrow(); expect(await status(id)).toBe("Pending"); expect(await log()).toEqual([]); // nothing is kept
      let applied = 0; expect(await decide(zoe, id, true, WHY, async () => { applied++; await admin.query("insert into public.notices (id, user_id, at_ms, text) values ($1, $2, $3, 'test')", [randomUUID().slice(0, 12), bo, now]); })).toBe("ok"); expect(applied).toBe(1); // written on another connection meanwhile
      expect(await status(id)).toBe("Approved"); expect(await decide(zoe, id)).toBe("not-found");
      expect(await log()).toEqual([{ actor: "Platform", action: "approval.mfa-reset-member.approved", cat: "Approval", target: `Reset MFA for Bo Lind (${id}); by Selvara platform staff (platform-assisted); reason: ${WHY}` },
        { actor: "Platform", action: "person.mfa.reset", cat: "Access", target: "Bo Lind; approved by Selvara platform staff (platform-assisted); reason: Lost authenticator device; ticket SEC-12; effects applied: sessions revoked, factors removed, user notified, re-enrolment forced, recovery codes invalidated" }]);
      expect((await admin.query("select count(*)::int as n from public.audit_log where tenant_id is null and action = 'platform.assist.approved' and target = $1", [id])).rows[0].n).toBe(1);
      expect(Number((await admin.query("select public.audit_verify($1) as bad", [R])).rows[0].bad)).toBe(0);
    });
    it("a rejection, a recovery and one that ran out are recorded in the same way", async () => {
      const no = await ask("password-recovery-member"); expect(await decide(zoe, no, false)).toBe("ok"); const yes = await ask("password-recovery-member"); expect(await decide(zoe, yes)).toBe("ok");
      const late = await ask("mfa-reset-member", { ends: Date.now() - 1000 }); expect((await plat.assistRequests(zoe)).some((x) => x.id === late)).toBe(false); expect(await decide(zoe, late)).toBe("expired");
      expect((await log()).slice(2).map((x) => [x.actor, x.action])).toEqual([["Platform", "approval.password-recovery-member.rejected"], ["Platform", "person.password.recovery.rejected"], ["Platform", "approval.password-recovery-member.approved"], ["Platform", "person.password.recovery"],
        ["System", "approval.mfa-reset-member.expired"], ["System", "person.mfa.reset.expired"]]);
    });
    it("is refused while the company has somebody who could approve it, a Process Owner included, also to reject it", async () => {
      const id = await ask(); await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'owner', 'Active', $3)", [R, cy, now]);
      expect(await decide(zoe, id)).toBe("has-approver"); expect(await decide(zoe, id, false)).toBe("has-approver"); await member(cy, "role = 'admin'"); expect(await decide(zoe, id)).toBe("has-approver");
      await member(cy, "status = 'Suspended'"); expect(await status(id)).toBe("Pending"); expect(await decide(zoe, id)).toBe("ok"); await admin.query("delete from public.memberships where tenant_id = $1 and user_id = $2", [R, cy]);
    });
    it("is refused when the person is an admin or owner now, left or joined another company, or when the requester is no admin any more", async () => {
      const id = await ask(); let applied = 0; const yes = () => decide(zoe, id, true, WHY, async () => { applied++; });
      for (const [change, back] of [["role = 'owner'", "role = 'employee'"], ["status = 'Suspended'", "status = 'Active'"]]) { await member(bo, change); expect(await yes(), change).toBe("conflict"); await member(bo, back); }
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Suspended', $3)", [R2, bo, now]); expect(await yes()).toBe("conflict"); await admin.query("delete from public.memberships where tenant_id = $1", [R2]);
      const other = await ask("mfa-reset-member", { by: bo, person: cy }); expect(await decide(zoe, other)).toBe("has-approver"); // Ama could decide what somebody else asked
      expect(applied).toBe(0); expect(await decide(zoe, id, false)).toBe("ok");
    });
    it("two super admins who decide at once decide it once, and the reset is made once", async () => {
      const zed = randomUUID(); await admin.query("insert into auth.users (id, email) values ($1, 'zed@staff52.example.test')", [zed]); await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, 'zed@staff52.example.test', 'Zed Orr', 'Active', $2)", [zed, now]);
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $2)", [zed, now]); await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Deciding assisted requests', 'OPS-53', $2, $3)", [zed, Date.now() - 1000, Date.now() + 1800_000]);
      const id = await ask(); const before = (await log()).length; let applied = 0; const slow = async () => { applied++; await new Promise((r) => setTimeout(r, 100)); };
      const out = await Promise.all([decide(zoe, id, true, WHY, slow), decide(zed, id, true, WHY, slow)]); expect(out.sort()).toEqual(["not-found", "ok"]); expect(applied).toBe(1); expect(await log()).toHaveLength(before + 2);
      expect((await admin.query("select count(*)::int as n from public.approval_votes where approval_id = $1", [id])).rows[0].n).toBe(1);
    });
    it("never decides a request the company decides itself; the migration runs twice, and only the application calls its functions", async () => {
      const id = await ask("mfa-reset-member", { roles: ["admin", "owner"] }); expect(await decide(zoe, id)).toBe("not-found"); expect(await status(id)).toBe("Pending"); const off = await ask("offboard"); expect(await decide(zoe, off)).toBe("not-found");
      const rows = (await admin.query("select count(*)::int as n from public.approvals")).rows[0].n; await admin.query(MIG); await admin.query(MIG); expect((await admin.query("select count(*)::int as n from public.approvals")).rows[0].n).toBe(rows);
      for (const fn of ["platform_reset_requests()", "platform_reset_decide(uuid, boolean, text)"]) for (const role of ["anon", "authenticated", "service_role", "selvara_app"])
        expect((await admin.query("select has_function_privilege($1, $2, 'execute') as ok", [role, `public.${fn}`])).rows[0].ok, `${role} ${fn}`).toBe(role === "selvara_app");
    });
  });

  describe("governance rights and the end of support sessions (0051)", () => {
    // two companies of their own; Ivy and Joy are platform support staff
    const H = randomUUID(); const H2 = randomUUID(); const [nia, ode, pia, ivy, joy] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const MIG = readFileSync(path.join(MIGRATIONS, "0051_governance_rights_and_support_ends.sql"), "utf8"); const minute = 60_000;
    let dir: PgDirectory; let sup: PgSupport; let plat: PgPlatform;
    const log = (actorId: string, tenantId: string | null = H) => (action: string, target = "test"): AuditRow => ({ at: Date.now(), actor: "Someone", actorId, tenantId, action, target, cat: "Access", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
    const delegates = async (t = H) => (await admin.query("select governance -> 'delegates' as d from public.tenant_settings where tenant_id = $1", [t])).rows[0].d;
    const removed = async (t = H) => (await admin.query("select actor, actor_id, space, target from public.audit_log where tenant_id = $1 and action = 'governance.delegate.removed' order by seq", [t])).rows;
    const delegate = (...ids: string[]) => dir.setGovernance(H, nia, { values: {}, delegates: ids }, Date.now(), log(nia)("governance.delegate.added"));
    const member = (id: string, set: string, t = H) => admin.query(`update public.memberships set ${set} where tenant_id = $1 and user_id = $2`, [t, id]);
    beforeAll(async () => {
      dir = new PgDirectory(app); sup = new PgSupport(app); plat = new PgPlatform(app);
      for (const [id, email, person] of [[nia, "nia@rights.example.test", "Nia Cole"], [ode, "ode@rights.example.test", "Ode Lind"], [pia, "pia@rights.example.test", "Pia Rask"], [ivy, "ivy.stone@platform.example.test", "Ivy Stone"], [joy, "joy.amara@platform.example.test", "Joy Amara"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, now]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'support', $3), ($2, 'support', $3)", [ivy, joy, now]);
      await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null and tenant_id is not null"); // from the tests above
      await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-rights', 'Company H', $3), ($2, 'cust-other', 'Company H2', $3)", [H, H2, now]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $6), ($1, $3, 'admin', 'Active', $7), ($1, $4, 'admin', 'Active', $7), ($5, $3, 'admin', 'Active', $6)", [H, nia, ode, pia, H2, now, now + 1]);
    });

    it("a delegated right ends with the active admin role, in the same transaction, once, and only in that company", async () => {
      await dir.setGovernance(H2, ode, { values: {}, delegates: [ode] }, Date.now(), log(ode, H2)("governance.delegate.added"));
      const system = (who: string) => ({ actor: "System", actor_id: null, space: "ws", target: `${who}; no longer an active Company Admin` });
      await delegate(ode, pia); expect((await dir.governanceOf(H, nia)).company.delegates).toEqual([ode, pia]);
      await dir.setRole(H, nia, ode, "admin", "employee", Date.now(), log(nia)("member.role.changed")); // the server's own path
      expect(await delegates()).toEqual([pia]); expect(await removed()).toEqual([system("Ode Lind")]);
      await member(ode, "role = 'admin'"); expect(await delegates()).toEqual([pia]); // the role alone does not bring it back
      expect(await dir.suspendMember(H, nia, pia, "Under review by the people team", Date.now(), log(nia)("member.suspended"))).toBe("ok");
      expect(await delegates()).toEqual([]); expect(await removed()).toEqual([system("Ode Lind"), system("Pia Rask")]);
      await member(pia, "status = 'Active'"); expect((await dir.governanceOf(H, nia)).company.delegates).toEqual([]);
      await delegate(ode); expect(await dir.removeMember(H, nia, ode, "Left the company", Date.now(), log(nia)("member.removed"))).toBe("ok");
      expect(await delegates()).toEqual([]); expect(await removed()).toHaveLength(3);
      expect(await delegates(H2)).toEqual([ode]); expect(await removed(H2)).toEqual([]); // the other company's own list
      expect(Number((await admin.query("select public.audit_verify($1) as bad", [H])).rows[0].bad)).toBe(0);
    });

    it("a stored list keeps only active admins, whatever writes it, and leaves the settings as they are", async () => {
      await dir.setGovernance(H, nia, { values: { "risk.maxAcceptanceMonths": { v: 6, version: 1, by: "Nia Cole", byId: nia, at: now } }, delegates: [ode, pia, randomUUID()] }, Date.now(), log(nia)("governance.setting.changed"));
      expect(await delegates()).toEqual([pia]); expect((await dir.governanceOf(H, nia)).company.values["risk.maxAcceptanceMonths"].v).toBe(6);
    });

    it("the migration takes off the rights left over from before, once, each recorded; running it again changes nothing", async () => {
      await admin.query("alter table public.tenant_settings disable trigger settings_delegates_active");
      await admin.query("update public.tenant_settings set governance = jsonb_set(governance, '{delegates}', $2::jsonb) where tenant_id = $1", [H, JSON.stringify([ode, pia])]);
      await admin.query("alter table public.tenant_settings enable trigger settings_delegates_active");
      expect((await dir.governanceOf(H, nia)).company.delegates).toEqual([pia]); // the server counts active admins only
      const before = (await removed()).length;
      await admin.query(MIG); await admin.query(MIG);
      expect(await delegates()).toEqual([pia]); expect((await removed()).slice(before).map((x) => x.target)).toEqual(["Ode Lind; no longer an active Company Admin"]);
      expect(await delegates(H2)).toEqual([ode]);
      const open = (await admin.query(`select r.rolname, p.proname from pg_proc p cross join (values ('anon'), ('authenticated'), ('service_role'), ('selvara_app')) r(rolname)
        where p.proname in ('settings_delegates_active', 'membership_settings_right_end', 'support_session_ended', 'close_ran_out_support_session') and p.pronamespace = 'public'::regnamespace and has_function_privilege(r.rolname, p.oid, 'execute')`)).rows;
      expect(open).toEqual([{ rolname: "selvara_app", proname: "close_ran_out_support_session" }]);
    });

    it("the billing contact who left: a member whose membership ended, by address, in that company only", async () => {
      const left = (email: string, t = H) => dir.leftMember(t, "", email); const REMOVED = "status = 'Removed', decided_ms = 1700000000000";
      await member(ode, `${REMOVED}, rejected = false`); expect(await left("ODE@rights.example.test")).toEqual({ id: ode, at: 1700000000000 }); expect(await left("ode@rights.example.test", H2)).toBeNull(); // an admin there
      await member(ode, "status = 'Suspended'"); expect(await left("ode@rights.example.test")).toBeNull();
      await member(ode, `${REMOVED}, rejected = true, invited_by = null, source = null, last_active_ms = null`); expect(await left("ode@rights.example.test")).toBeNull(); // a declined request to join
      await member(ode, "last_active_ms = 1699999999999"); expect(await left("ode@rights.example.test")).toEqual({ id: ode, at: null }); // a member once, whose later request to join was declined
      await member(ode, "status = 'Pending'"); expect(await left("ode@rights.example.test")).toEqual({ id: ode, at: null }); await member(ode, `${REMOVED}, rejected = false`);
      expect(await left("finance@rights.example.test")).toBeNull();
    });

    describe("support sessions", () => {
      const ends = async (ticket: string) => (await admin.query("select action, actor, tenant_id, space, target from public.audit_log where action in ('support.access.ended', 'platform.support.ended') and target ilike '%ticket ' || $1 || '%' order by seq", [ticket])).rows;
      const pair = (ticket: string, who: string, cause: string) => [
        { action: "support.access.ended", actor: "System", tenant_id: H, space: "ws", target: `Ticket ${ticket}; ${who} (Selvara platform): ${cause}` },
        { action: "platform.support.ended", actor: "System", tenant_id: null, space: "admin", target: `cust-rights; ticket ${ticket}; ${who} (Selvara platform): ${cause}` }];
      const REVOKED = "the company revoked the support grant"; const ranOut = (t: number) => `ran out at ${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
      const grant = async () => (await sup.grant(H, nia, { reason: "Help with an import question", hours: 1 }, Date.now(), log(nia)("support.grant.created")))!;
      const open = async (who: string, ticket: string) => expect(typeof (await sup.open(who, H, { reason: "Customer asked for help", ticket, minutes: 30 }, "198.51.100.7", Date.now(), log(who, null)("platform.support.started")))).toBe("object");
      /** Moves a session into the past: it ran out some minutes ago and nobody came back. */
      const lapse = async (ticket: string, ago: number) => { const t = Date.now() - ago * minute; await admin.query("update public.elevations set started_ms = $2::bigint - 60000, expires_ms = $2::bigint where ticket = $1", [ticket, t]); return t; };
      let g = "";

      it("a revoke ends every session on the grant and records each, once, in both logs", async () => {
        g = await grant(); await open(ivy, "SUP-511"); await open(joy, "SUP-512");
        expect(await sup.revoke(H, nia, g, Date.now(), log(nia)("support.grant.revoked"))).toBe(true);
        expect(await ends("SUP-511")).toEqual(pair("SUP-511", "Ivy Stone", REVOKED)); expect(await ends("SUP-512")).toEqual(pair("SUP-512", "Joy Amara", REVOKED));
      });
      it("the scheduled jobs record a session that ran out, the oldest first; a live one is left alone, and nobody else may call it", async () => {
        g = await grant(); await open(ivy, "SUP-513"); await open(joy, "SUP-514"); const t = await lapse("SUP-513", 20);
        for (const ctx of [{ tenantId: null, userId: ivy, platform: true }, { tenantId: H, userId: nia }, { tenantId: null, userId: null, system: "retention-purge" as const }])
          expect(await code(app.tx(ctx, (q) => q.query("select public.close_ran_out_support_session()")))).toBe("42501");
        expect(await sup.closeRanOut(null, Date.now())).toBe(1); expect(await sup.closeRanOut(null, Date.now())).toBe(0);
        expect(await ends("SUP-513")).toEqual(pair("SUP-513", "Ivy Stone", ranOut(t))); expect(await ends("SUP-514")).toEqual([]);
        expect(Number((await admin.query("select ended_ms from public.elevations where ticket = 'SUP-513'")).rows[0].ended_ms)).toBe(t);
        // a revoke after that adds no second end
        expect(await sup.close(joy, "ended by platform staff", "198.51.100.7", Date.now(), log(joy, null)("platform.support.ended", "cust-rights; ticket SUP-514"))).toBe(true);
        expect((await ends("SUP-514")).map((x) => [x.action, x.actor])).toEqual([["support.access.ended", "Joy Amara (Selvara platform)"], ["platform.support.ended", "Someone"]]);
        expect(await sup.revoke(H, nia, g, Date.now(), log(nia)("support.grant.revoked"))).toBe(true);
        expect(await ends("SUP-513")).toHaveLength(2); expect(await ends("SUP-514")).toHaveLength(2);
      });
      it("the end of a session on a company deleted since is recorded in the platform's log only: nothing is written for the company again", async () => {
        const Z = randomUUID(); const t = Date.now() - 10 * minute; const past = t - 40 * minute;
        await admin.query("insert into public.tenants (id, ref, name, created_ms, status) values ($1, 'cust-gone', 'Company Gone', $2, 'Closed')", [Z, now]);
        const grantId = (await admin.query("insert into public.support_grants (tenant_id, reason, granted_by, created_ms, expires_ms) values ($1, 'Help with an import question', $2, $3, $4) returning id", [Z, nia, past, t])).rows[0].id;
        await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms, tenant_id, grant_id) values ($1, 'Customer asked for help', 'SUP-519', $2, $3, $4, $5)", [ivy, past, t, Z, grantId]);
        expect(await sup.closeRanOut(null, Date.now())).toBe(1); expect(Number((await admin.query("select ended_ms from public.elevations where ticket = 'SUP-519'")).rows[0].ended_ms)).toBe(t);
        expect(await ends("SUP-519")).toEqual([{ action: "platform.support.ended", actor: "System", tenant_id: null, space: "admin", target: `cust-gone; ticket SUP-519; Ivy Stone (Selvara platform): ${ranOut(t)}` }]);
        for (const [table, col] of [["audit_log", "tenant_id"], ["audit_chain", "scope"]]) expect((await admin.query(`select count(*)::int as n from public.${table} where ${col}::text = $1`, [Z])).rows[0].n, table).toBe(0);
      });
      it("the holder's next request, or their next session or elevation, records it too, once", async () => {
        g = await grant(); await open(ivy, "SUP-515"); const a = await lapse("SUP-515", 5);
        expect(await sup.closeRanOut(joy, Date.now())).toBe(0); expect(await ends("SUP-515")).toEqual([]); // another person's own
        expect(await sup.closeRanOut(ivy, Date.now())).toBe(1); expect(await ends("SUP-515")).toEqual(pair("SUP-515", "Ivy Stone", ranOut(a)));
        await open(ivy, "SUP-516"); const b = await lapse("SUP-516", 4); await open(ivy, "SUP-517");
        expect(await ends("SUP-516")).toEqual(pair("SUP-516", "Ivy Stone", ranOut(b)));
        const c = await lapse("SUP-517", 3); await admin.query("update public.platform_staff set role = 'super' where user_id = $1", [ivy]);
        expect(await plat.startElevation(ivy, { reason: "Setting a customer tier", ticket: "OPS-518", minutes: 15 }, Date.now(), log(ivy, null)("platform.elevation.started"), SESS)).not.toBeNull();
        expect(await ends("SUP-517")).toEqual(pair("SUP-517", "Ivy Stone", ranOut(c)));
        await plat.endElevation(ivy, Date.now(), log(ivy, null)("platform.elevation.ended")); expect(await ends("OPS-518")).toEqual([]); // an elevation is not a support session
        expect(Number((await admin.query("select public.audit_verify($1) as bad", [H])).rows[0].bad)).toBe(0);
      });
    });
  });

  describe("schema check and request context", () => {
    it("works at the current schema and fails closed when the database is older than the code", async () => {
      expect(await app.schemaVersion()).toBe(SCHEMA_VERSION);
      await admin.query("delete from public.schema_version where version = $1", [SCHEMA_VERSION]);
      const stale = dbFromEnv(appUrl); // a new server instance: the check is cached per instance
      expect(await code(stale.ensureSchema())).toBe("SCHEMA_OUTDATED");
      await stale.close();
      await admin.query("insert into public.schema_version (version, name, applied_ms) values ($1, 'restored by the test', $2)", [SCHEMA_VERSION, now]);
    });
    it("refuses a tenant or user id that is not a uuid (no injection through the context)", async () => {
      expect(await code(app.tx({ tenantId: "x' or true --", userId: null }, (q) => q.query("select 1")))).toBe("BAD_CONTEXT");
    });
    it("a failed unit of work leaves nothing behind", async () => {
      await code(app.tx(ctxA(), async (q) => { await q.query("update memberships set role = 'viewer' where user_id = $1", [blair]); throw new Error("boom"); }));
      expect(await app.tx(ctxA(), (q) => q.query<{ role: string }>("select role from memberships where user_id = $1", [blair]))).toEqual([{ role: "owner" }]);
    });
  });
});

describe.runIf(!URL_)("database tests", () => {
  // Locally they are skipped without a database; in CI a missing database must fail, never pass silently.
  it.runIf(!!process.env.CI)("needs TEST_DATABASE_URL in CI", () => { throw new Error("TEST_DATABASE_URL is not set: the database tests did not run"); });
  it.skipIf(!!process.env.CI)("skipped: set TEST_DATABASE_URL to a throwaway Postgres to run them (CI does)", () => {});
});
