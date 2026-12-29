/* Database tests for one connection per unit of work (src/server/connGuard.ts), against a real Postgres as the server runs it (the selvara_app
   role, row level security, the audit chain of migration 0024). With a pool of one connection: a directory read inside a workspace unit of
   work cannot get a second one; ending a membership and reading one for the person acting join the unit of work instead (Db.within). With a
   pool of two: an audit entry for the same company, written on a second connection, waits for the chain lock the unit of work holds until the
   statement time-out, which is how offboarding failed before it joined the unit of work.
   Two emergency publications of one policy at the same moment: the record's lock lets one through, and the other is refused by the rule.
   The Admin Console's platform store (PgPlatStore): once its unit of work wrote into a company's log, an entry for that company on another
   connection waits for the chain lock (why an approved admin MFA reset emails after its decision commits). On a pool of one: a platform
   read inside its unit of work cannot get a second connection
   (the billing list read the companies this way); an erasure completes in three steps on one connection, with the database's own check
   still seeing it Scheduled while it is being completed, a cancellation refused meanwhile, and a retry after the person was erased recorded
   without counts (a second erase_person refuses with 55000).

   Run: TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/selvara_test npm run test:db
   The URL must name a THROWAWAY database and a superuser: the tests drop and recreate its schemas. Never point it at Supabase. */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, Pool } from "pg";
import { Db } from "@/server/db";
import { PgDirectory, auditArgs, auditSql } from "@/server/directory";
import { PgWsStore, type Actor } from "@/server/ws/store";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { PgPlatform } from "@/server/platform";
import { PgPlatStore, type PActor } from "@/server/platstore";
import { cancelErasure, completeErasure, type ErasureRecord } from "@/server/erasure";
import { UpstreamError } from "@/server/errors";
import { WsRefused } from "@/server/ws/store";
import type { AuditRow, Deps, Profile } from "@/server/types";
import { policyRoutes } from "@/server/ws/policies";
import type { Ctx, Req } from "@/server/core";

const URL_ = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");
const T0 = 1_800_000_000_000;

let admin: Client; let appUrl = ""; const dbs: Db[] = [];
const A = randomUUID();
const alex = randomUUID(), blair = randomUUID(), cleo = randomUUID(), dev = randomUUID();
const alexA: Actor = { id: alex, name: "Alex Kim", role: "admin", tenantId: A, ip: "198.51.100.7" };
const entry = (action: string): AuditRow => ({ at: T0, actor: "Alex Kim", actorId: alex, tenantId: A, action, target: "x", cat: "Access", space: "ws", ip: "198.51.100.7" });
/** The server's Db on a pool of `max` connections, with short time-outs so a wait fails fast. */
const dbOf = (max: number, statementMs = 2_000) => { const db = new Db(new Pool({ connectionString: appUrl, max, connectionTimeoutMillis: 1_000, statement_timeout: statementMs })); dbs.push(db); return db; };
const statusOf = async (userId: string) => (await admin.query<{ status: string }>("select status from public.memberships where tenant_id = $1 and user_id = $2", [A, userId])).rows[0]?.status;
const chainOk = async () => (await admin.query("select public.audit_verify($1) as bad", [A])).rows[0].bad === null;

describe.runIf(!!URL_)("one connection per unit of work (Postgres)", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL_ }); await admin.connect();
    await admin.query("drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;");
    await admin.query(readFileSync(path.join(__dirname, "bootstrap.sql"), "utf8"));
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8"));
    const pw = randomBytes(24).toString("base64url"); // a throwaway login for this run only
    await admin.query(`alter role selvara_app with login password '${pw}'`);
    for (const [id, email, person] of [[alex, "alex@a.example.test", "Alex Kim"], [blair, "blair@a.example.test", "Blair Ng"], [cleo, "cleo@a.example.test", "Cleo Park"], [dev, "dev@a.example.test", "Dev Rao"]]) {
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, T0]);
    }
    await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-a', 'Company A', $2)", [A, T0]);
    await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($1, $3, 'employee', 'Active', $5), ($1, $4, 'employee', 'Active', $5), ($1, $6, 'employee', 'Active', $5)",
      [A, alex, blair, cleo, T0, dev]);
    const u = new URL(URL_!); u.username = "selvara_app"; u.password = pw; appUrl = u.toString();
  });
  afterAll(async () => { for (const db of dbs) await db.close(); await admin?.end(); });

  it("with one connection, a directory read inside a unit of work cannot get a second one: the pool times out", async () => {
    const db = dbOf(1); const ws = new PgWsStore(db, new MemoryStore(() => T0)); const dir = new PgDirectory(db);
    await expect(ws.tx(alexA, T0, () => dir.members(A, alex))).rejects.toThrow();
    expect((await dir.members(A, alex)).length).toBe(4); // read before the unit of work: fine
  });

  it("ending a membership joins the unit of work: one connection, one transaction, the audit chain intact", async () => {
    const db = dbOf(1); const ws = new PgWsStore(db, new MemoryStore(() => T0)); const dir = new PgDirectory(db);
    const out = await ws.tx(alexA, T0, async (t) => {
      await t.audit("person.offboarded", "Blair Ng, items → Alex Kim", "Access"); // the unit of work holds the company's chain lock from here
      return dir.removeMember(A, alex, blair, "Leaver", T0, entry("member.removed"));
    });
    expect(out).toBe("ok"); expect(await statusOf(blair)).toBe("Removed");
    const log = (await admin.query<{ action: string }>("select action from public.audit_log where tenant_id = $1 order by seq", [A])).rows.map((x) => x.action);
    expect(log.slice(-2)).toEqual(["person.offboarded", "member.removed"]); expect(await chainOk()).toBe(true);
  });

  it("when the unit of work fails after ending the membership, the membership stays", async () => {
    const db = dbOf(1); const ws = new PgWsStore(db, new MemoryStore(() => T0)); const dir = new PgDirectory(db);
    await expect(ws.tx(alexA, T0, async () => { expect(await dir.removeMember(A, alex, cleo, "Leaver", T0, entry("member.removed"))).toBe("ok"); throw new Error("a later step failed"); })).rejects.toThrow(); // rolled back (Db.tx reports it as db.tx)
    expect(await statusOf(cleo)).toBe("Active");
  });

  it("a refused removal inside the unit of work leaves the unit of work usable (its savepoint is rolled back)", async () => {
    const db = dbOf(1); const ws = new PgWsStore(db, new MemoryStore(() => T0)); const dir = new PgDirectory(db);
    const out = await ws.tx(alexA, T0, async (t) => {
      const r = await dir.removeMember(A, alex, randomUUID(), "Leaver", T0, entry("member.removed")); // nobody: refused, nothing written
      await t.audit("test.after", "still in the unit of work", "System"); return r;
    });
    expect(out).toBe("not-active"); expect(await chainOk()).toBe(true);
  });

  it("a membership read for the person acting joins their unit of work", async () => {
    const db = dbOf(1); const ws = new PgWsStore(db, new MemoryStore(() => T0)); const dir = new PgDirectory(db);
    expect((await ws.tx(alexA, T0, () => dir.membership(A, dev, alex)))?.status).toBe("Active");
    expect(await ws.tx(alexA, T0, () => dir.membership(A, randomUUID(), alex))).toBeNull();
  });

  it("with two connections, an audit entry for the same company written on the second waits for the chain lock until the statement time-out", async () => {
    const db = dbOf(2, 1_500); const ws = new PgWsStore(db, new MemoryStore(() => T0));
    const started = Date.now();
    await expect(ws.tx(alexA, T0, async (t) => {
      await t.audit("test.first", "holds the chain lock", "System");
      await db.tx({ tenantId: A, userId: alex }, (q) => q.query(auditSql, auditArgs(entry("test.second"))));
    })).rejects.toThrow();
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
    expect((await admin.query("select count(*)::int as n from public.audit_log where action in ('test.first', 'test.second')")).rows[0].n).toBe(0); // neither committed
    expect(await chainOk()).toBe(true);
  });

  it("two admins publish the same policy as an emergency change at the same moment: one goes through, the other reads that it waits", async () => {
    const db = dbOf(4); const d = { ws: new PgWsStore(db, new MemoryStore(() => T0)), dir: new PgDirectory(db), now: () => T0 } as unknown as Deps;
    const routes = policyRoutes({ signed: (run) => (deps, r) => run(deps, r, { p: { id: r.cookies.who, person: r.cookies.who === alex ? "Alex Kim" : "Cleo Park" }, a: { role: "admin", platform: null, company: { id: A } } } as unknown as Ctx) });
    const req = (method: string, path: string, body: Record<string, unknown>, who: string): Req => ({ method, path: path.split("/"), body, ip: "198.51.100.7", headers: {}, cookies: { who } });
    const id = ((await routes["POST ws/policies"](d, req("POST", "ws/policies", { name: "Access policy", body: "Lock your screen." }, alex))).body as { id: string }).id;
    const publish = (who: string) => routes["POST ws/policies/:id/:what"](d, req("POST", `ws/policies/${id}/emergency`, { reason: "Active incident on the estate, act now" }, who));
    await admin.query("begin"); await admin.query("select 1 from public.ws_records where tenant_id = $1 and kind = 'policy' and id = $2 for update", [A, id]); // both reach the record before either changes it
    const both = Promise.all([publish(alex), publish(cleo)]); await new Promise((r) => setTimeout(r, 400)); await admin.query("commit");
    const answers = (await both).sort((a, b) => a.status - b.status);
    expect(answers.map((r) => r.status), JSON.stringify(answers)).toEqual([200, 403]); expect((answers[1].body as { error: string }).error).toMatch(/^Emergency change PX-1 \(v1\.0\) of this policy still waits for its retrospective approval/);
    const p = (await admin.query<{ data: { exceptions: { status: string }[] } }>("select data from public.ws_records where tenant_id = $1 and kind = 'policy' and id = $2", [A, id])).rows[0].data;
    expect(p.exceptions.map((x) => x.status)).toEqual(["Pending"]);
    expect((await admin.query("select count(*)::int as n from public.approvals where tenant_id = $1 and kind = 'policy.emergency'", [A])).rows[0].n).toBe(1); expect(await chainOk()).toBe(true);
  });

  describe("the Admin Console's platform store (Postgres)", () => {
    const ivy = randomUUID(), una = randomUUID(); const DAY = 86_400_000;
    const ivyP: PActor = { id: ivy, name: "Ivy Rowe", ip: "198.51.100.7" }; const unaP: PActor = { id: una, name: "Una Berg", ip: "198.51.100.8" };
    beforeAll(async () => {
      for (const [id, email, person] of [[ivy, "ivy@platform.example.test", "Ivy Rowe"], [una, "una@platform.example.test", "Una Berg"]]) {
        await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
        await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, T0]);
      }
      await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'super', $3)", [ivy, una, T0]);
      for (const id of [ivy, una]) await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Erasure test elevation', 'PRIV-15', $2, $3)", [id, Date.now() - 1000, Date.now() + 1800_000]);
    });
    /** A person who left Company A, with a record naming them, whose erasure Ivy asked for and Una approved 15 days ago: due now. */
    async function due(email: string, person: string) {
      const id = randomUUID(); const appr = randomUUID(); const now = Date.now();
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, T0]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Removed', $3)", [A, id, T0]);
      await admin.query("insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'control', $2, $3, $4, $4)", [A, `C-${id.slice(0, 8)}`, JSON.stringify({ title: "Badge access review", owner: person }), T0]);
      await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-account-erase', 'Erase an account', 1, '{super}', $2, 'Approved', $3, $4, 'admin', $5)", [appr, ivy, now - 16 * DAY, now - 15 * DAY, JSON.stringify({ userId: id })]);
      await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Identity and ticket checked')", [appr, una, now - 15 * DAY]);
      const rec: ErasureRecord = { userId: id, pseudonym: `Former member · M-${id.replace(/-/g, "").slice(0, 8)}`, email: "x•••@a.example.test", status: "Scheduled", reason: "Erasure request from the person", ticket: "PRIV-15",
        requestedBy: "Ivy Rowe", approvedBy: "Una Berg", approvalId: appr, scheduledAt: now - 15 * DAY, dueAt: now - DAY };
      await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms) values ('account-erasure', $1, $2, $3, $3)", [id, JSON.stringify(rec), now - 15 * DAY]);
      return id;
    }
    /** The server's services on one pool connection; the profiles as the REST store reads them (from the database). */
    function services(db: Db) {
      const store = new MemoryStore(); const auth = new MemoryAuth();
      store.profileById = async (id: string) => {
        const r = (await admin.query<{ id: string; email: string; person: string; status: Profile["status"] }>("select id, email, person, status from public.profiles where id = $1", [id])).rows[0];
        return r ? { ...r, requestedAt: T0 } : null;
      };
      const d = { store, auth, dir: new PgDirectory(db), plat: new PgPlatform(db), now: () => Date.now(), secret: "x".repeat(40) } as unknown as Deps;
      return { d, ps: new PgPlatStore(db), plat: d.plat as PgPlatform, auth };
    }
    const recordOf = async (id: string) => (await admin.query<{ data: ErasureRecord }>("select data from public.platform_records where kind = 'account-erasure' and id = $1", [id])).rows[0].data;
    const statusOfProfile = async (id: string) => (await admin.query<{ status: string }>("select status from public.profiles where id = $1", [id])).rows[0].status;
    const codeOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof UpstreamError ? e.code : e instanceof WsRefused ? `refused ${e.status}` : String(e); } };

    it("a platform unit of work that wrote into a company's log holds that company's chain lock: an entry for it on another connection waits until the time-out", async () => {
      const db = dbOf(2, 1_500); const ps = new PgPlatStore(db); const started = Date.now();
      await expect(ps.tx(ivyP, Date.now(), async (t) => {
        await t.audit("test.platform.first", "the platform's entry in Company A's log (as an approved admin MFA reset writes it)", "Authentication", A);
        await db.tx({ tenantId: A, userId: alex }, (q) => q.query(auditSql, auditArgs(entry("test.email.sent")))); // as the email's entry, written by the REST store
      })).rejects.toThrow();
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
      expect((await admin.query("select count(*)::int as n from public.audit_log where action in ('test.platform.first', 'test.email.sent')")).rows[0].n).toBe(0); // neither committed
    });

    it("with one connection, a platform read inside a platform store unit of work cannot get a second one; read before it, it works", async () => {
      const { ps, plat } = services(dbOf(1));
      await expect(ps.tx(ivyP, Date.now(), () => plat.companies(ivy), { read: true })).rejects.toThrow();
      expect((await plat.companies(ivy)).map((x) => x.ref)).toEqual(["cust-a"]);
    });

    it("an erasure completes on one connection: marked (the database still sees it Scheduled), erased, recorded; a cancel meanwhile is refused", async () => {
      const gwen = await due("gwen.o@a.example.test", "Gwen Ortiz"); const { d, ps, plat } = services(dbOf(1));
      let reached!: () => void; const atErase = new Promise<void>((r) => { reached = r; });
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      const erase = plat.erasePerson.bind(plat); plat.erasePerson = async (...a) => { reached(); await gate; return erase(...a); };
      const running = completeErasure(d, ps, ivyP, gwen);
      await atErase;
      expect(await recordOf(gwen)).toMatchObject({ status: "Scheduled", completing: { by: "Ivy Rowe" } });
      expect((await admin.query("select public.erase_person_block($1, public.app_now_ms()) as b", [gwen])).rows[0].b).toBeNull(); // still erasable
      expect(await codeOf(ps.tx(unaP, Date.now(), (t) => cancelErasure(d, t, gwen, "Una Berg", "The person withdrew the request")))).toBe("refused 409");
      release();
      const done = await running;
      expect(done).toMatchObject({ status: "Completed", completedBy: "Ivy Rowe", result: { auditEntries: 0, records: 1, companies: 1 } }); expect(done.completing).toBeUndefined();
      expect(await recordOf(gwen)).toEqual(done); expect(await statusOfProfile(gwen)).toBe("Erased");
      const entry = (await admin.query<{ target: string }>("select target from public.audit_log where tenant_id is null and action = 'privacy.erasure.completed' order by seq desc limit 1")).rows[0];
      expect(entry.target).toMatch(/^Former member · M-[0-9a-f]{8} \(x•••@a\.example\.test\): 0 audit entries, 1 workspace record\(s\) in 1 company; ticket PRIV-15$/);
    });

    it("completing again after it stopped once the person was erased: a second erase_person refuses (55000), so it is recorded without counts", async () => {
      const hal = await due("hal.p@a.example.test", "Hal Price"); const { d, ps, plat, auth } = services(dbOf(1));
      const scrub = auth.scrubUser.bind(auth); let fail = true;
      auth.scrubUser = async (...a) => { if (fail) { fail = false; throw new Error("the sign-in service did not answer"); } return scrub(...a); };
      await expect(completeErasure(d, ps, ivyP, hal)).rejects.toThrow(/did not answer/);
      expect(await statusOfProfile(hal)).toBe("Erased"); expect(await recordOf(hal)).toMatchObject({ status: "Scheduled", completing: { by: "Ivy Rowe" } });
      expect(await codeOf(plat.erasePerson(ivy, hal, (await recordOf(hal)).pseudonym))).toBe("55000"); // already erased
      const done = await completeErasure(d, ps, unaP, hal);
      expect(done).toMatchObject({ status: "Completed", completedBy: "Una Berg", resultNote: expect.stringMatching(/counts are not known/) }); expect(done.result).toBeUndefined();
      expect(await recordOf(hal)).toEqual(done);
      const entry = (await admin.query<{ target: string }>("select target from public.audit_log where tenant_id is null and action = 'privacy.erasure.completed' order by seq desc limit 1")).rows[0];
      expect(entry.target).toMatch(/: completed on a retry; .*counts are not known.*; ticket PRIV-15$/);
      expect((await admin.query("select public.audit_verify('platform') as p, public.audit_verify($1) as a", [A])).rows[0]).toEqual({ p: null, a: null }); // both chains intact
    });
  });
});
