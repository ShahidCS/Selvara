/* Database tests for one connection per unit of work (src/server/connGuard.ts), against a real Postgres as the server runs it (the selvara_app
   role, row level security, the audit chain of migration 0024). With a pool of one connection: a directory read inside a workspace unit of
   work cannot get a second one; ending a membership and reading one for the person acting join the unit of work instead (Db.within). With a
   pool of two: an audit entry for the same company, written on a second connection, waits for the chain lock the unit of work holds until the
   statement time-out, which is how offboarding failed before it joined the unit of work.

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
import { MemoryStore } from "@/server/memory";
import type { AuditRow } from "@/server/types";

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
});
