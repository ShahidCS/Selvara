/* Database tests for the Incidents module's records (migration 0053, docs/security/DATA_RETENTION.md), against a real Postgres as the server
   runs it: a timeline entry and a breach decision are written once (no change, removal or deletion, by anybody); the erasure of a person still
   replaces their name inside them, and nothing else; the retention purge takes an incident by the day it ended, with its timeline and
   notices, and never a breach decision (kept for good), an entry of an open one, a held company's records or a notification rule; a closed
   company's deletion still takes them all; and the previous release (0.9.0) still starts and closes its own incident rows at this schema.

   Run: TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/selvara_test npm run test:db
   The URL must name a THROWAWAY database and a superuser: the tests drop and recreate its schemas. Never point it at Supabase. */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { type Db, SCHEMA_VERSION, dbFromEnv } from "@/server/db";
import { MemoryStore } from "@/server/memory";
import { PgPlatform } from "@/server/platform";
import { PgWsStore, type Actor } from "@/server/ws/store";
import { RETENTION_DEFS } from "@/lib/retention";

const URL_ = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");
const sqlOf = (f: string) => readFileSync(path.join(MIGRATIONS, f), "utf8");
const MIG = "0053_incident_records.sql";
const NOW = Date.now(); const DAY = 86_400_000; const M = 30.5 * DAY; // the database uses its own clock
const KEPT = /kept as it was written/;

let admin: Client; let app: Db; let plat: PgPlatform;
const A = randomUUID(), B = randomUUID(), C = randomUUID(); // B holds its incidents; C is closed and deleted
const alex = randomUUID(), casey = randomUUID(), cara = randomUUID(), noor = randomUUID(), rita = randomUUID(), sam = randomUUID(); // Noor leaves A and is erased; Rita and Sam are platform super admins
const alexA: Actor = { id: alex, name: "Alex Kim", role: "admin", tenantId: A, ip: "198.51.100.7" };
const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return "ok"; } catch (e) { return String((e as { code?: unknown }).code); } };
const ws = (tenant: string, kind: string, id: string, data: object, at = NOW) =>
  admin.query("insert into public.ws_records (tenant_id, kind, id, data, version, created_ms, updated_ms) values ($1, $2, $3, $4, 1, $5, $5)", [tenant, kind, id, JSON.stringify({ id, ...data }), at]);
/** An incident's timeline entry, decision and notice, all written at `at`. */
const children = async (tenant: string, inc: string, at: number) => {
  await ws(tenant, "incident-event", `${inc}.e1`, { incidentId: inc, at, by: "Noor Haddad", code: "reported", text: "Reported" }, at);
  await ws(tenant, "incident-decision", `${inc}.d1`, { incidentId: inc, at, decider: "Noor Haddad", outcome: { breach: false }, reasons: "No personal data was in the file.", severity: "High", type: "Lost or stolen device", awareAt: at }, at);
  await ws(tenant, "incident-notice", `${inc}.n1`, { incidentId: inc, status: "Sent", sends: [] }, at);
};
const idsOf = async (tenant: string) => (await admin.query<{ id: string }>("select id from public.ws_records where tenant_id = $1 and kind like 'incident%' order by id collate \"C\"", [tenant])).rows.map((x) => x.id);
const familyOf = (inc: string) => [inc, `${inc}.d1`, `${inc}.e1`, `${inc}.n1`];
const rowOf = async (tenant: string, id: string) => (await admin.query("select data, version, deleted_ms from public.ws_records where tenant_id = $1 and id = $2", [tenant, id])).rows[0];

describe.runIf(!!URL_)("incident records (0053)", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL_ }); await admin.connect();
    await admin.query("drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;");
    await admin.query(readFileSync(path.join(__dirname, "bootstrap.sql"), "utf8"));
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) await admin.query(sqlOf(f));
    const pw = randomBytes(24).toString("base64url"); // a throwaway login for this run only
    await admin.query(`alter role selvara_app with login password '${pw}'`);
    for (const [id, email, person] of [[alex, "alex@a.example.test", "Alex Kim"], [casey, "casey@b.example.test", "Casey Ito"], [cara, "cara@c.example.test", "Cara Lin"], [noor, "noor.haddad@a.example.test", "Noor Haddad"],
      [rita, "rita@platform.example.test", "Rita Moss"], [sam, "sam@platform.example.test", "Sam Okafor"]]) {
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, NOW]);
    }
    await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-a', 'Company A', $4), ($2, 'cust-b', 'Company B', $4), ($3, 'cust-c', 'Company C', $4)", [A, B, C, NOW]);
    await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $7), ($3, $4, 'admin', 'Active', $7), ($5, $6, 'admin', 'Active', $7), ($1, $8, 'employee', 'Removed', $7)", [A, alex, B, casey, C, cara, NOW, noor]);
    await admin.query("insert into public.platform_staff (user_id, role, created_ms) values ($1, 'super', $3), ($2, 'super', $3)", [rita, sam, NOW]);
    const u = new URL(URL_!); u.username = "selvara_app"; u.password = pw; app = dbFromEnv(u.toString()); plat = new PgPlatform(app);
  });
  afterAll(async () => { await app?.close(); await admin?.end(); });

  it("is schema 53, and the retention kind is the one the server knows: 84 months, never less than 60, with a hold", async () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(53);
    expect((await admin.query("select name from public.schema_version where version = 53")).rows).toEqual([{ name: "0053_incident_records" }]);
    expect((await admin.query("select months, floor from public.retention_defaults() where kind = 'incidents'")).rows).toEqual([{ months: 84, floor: 60 }]);
    expect(RETENTION_DEFS.find((d) => d.id === "incidents")).toMatchObject({ months: 84, floor: 60 });
    const ok = async (v: object) => (await admin.query<{ x: boolean }>("select public.valid_retention($1) as x", [JSON.stringify(v)])).rows[0].x;
    expect(await ok({ incidents: { months: 96, hold: { by: "Casey", at: 1 } }, nda: { months: 84 } })).toBe(true);
    expect(await ok({ incidents: { months: 0 } })).toBe(false); expect(await ok({ incident: { months: 84 } })).toBe(false);
  });

  it("a timeline entry and a decision are never changed, removed or deleted; the incident, its notices and the rules still change", async () => {
    await ws(A, "incident", "INC-900", { status: "Triage" }); await children(A, "INC-900", NOW); await ws(A, "incident-rule", "NR-900", { status: "Draft" });
    const sets = ["data = '{}'::jsonb, version = version + 1", "data = data || '{\"text\":\"Other\",\"reasons\":\"Other\"}'::jsonb, version = version + 1", `deleted_ms = ${NOW}, version = version + 1`, "version = version + 1"];
    for (const id of ["INC-900.e1", "INC-900.d1"]) {
      const was = await rowOf(A, id);
      for (const set of sets) {
        await expect(admin.query(`update public.ws_records set ${set} where tenant_id = $1 and id = $2`, [A, id]), set).rejects.toThrow(KEPT); // even the owner of the tables
        expect(await code(app.tx({ tenantId: A, userId: alex }, (q) => q.query(`update public.ws_records set ${set} where tenant_id = $1 and id = $2`, [A, id]))), set).toBe("42501");
      }
      await expect(admin.query("delete from public.ws_records where tenant_id = $1 and id = $2", [A, id])).rejects.toThrow(KEPT);
      expect(await code(app.tx({ tenantId: A, userId: alex }, (q) => q.query("delete from public.ws_records where tenant_id = $1 and id = $2", [A, id])))).toBe("42501");
      // the purge job's settings give the server's role no deletion either: it has no delete on the table
      expect(await code(app.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query("delete from public.ws_records where id = $1", [id])))).toBe("42501");
      expect(await rowOf(A, id)).toEqual(was);
    }
    // through the server's own store: the entry is added, and refused afterwards; the other kinds change as before
    const store = new PgWsStore(app, new MemoryStore(() => NOW));
    await store.tx(alexA, NOW, async (t) => { await t.insert("incident-event", "INC-900.e2", { incidentId: "INC-900", text: "Note" }); });
    await expect(store.tx(alexA, NOW, async (t) => { const r = (await t.get<object>("incident-event", "INC-900.e2"))!; await t.update("incident-event", r.id, { incidentId: "INC-900", text: "Changed" }, r.version); })).rejects.toThrow();
    expect((await rowOf(A, "INC-900.e2")).data).toEqual({ incidentId: "INC-900", text: "Note" });
    for (const [kind, id] of [["incident", "INC-900"], ["incident-notice", "INC-900.n1"], ["incident-rule", "NR-900"]]) {
      await store.tx(alexA, NOW, async (t) => { const r = (await t.get<object>(kind, id))!; await t.update(kind, id, { ...r.data, touched: true }, r.version); });
      expect(await rowOf(A, id)).toMatchObject({ version: 2, data: { touched: true } });
    }
  });

  it("erases a person's name and address inside them, and nothing else, even for the elevated super admin", async () => {
    const day = DAY; const appr = randomUUID(); const pseudo = "Former member · M-0e5353";
    await ws(A, "incident-event", "INC-900.e3", { incidentId: "INC-900", at: NOW, by: "Noor Haddad", byId: noor, code: "note", text: "Noor Haddad (noor.haddad@a.example.test) found the laptop." });
    await ws(A, "incident-decision", "INC-900.d2", { incidentId: "INC-900", at: NOW, decider: "Alex Kim", confirmedBy: "Noor Haddad", reasons: "Agreed with Noor Haddad: the file was encrypted." });
    await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-account-erase', 'Erase an account', 1, '{super}', $2, 'Approved', $3, $4, 'admin', $5)", [appr, rita, NOW, NOW + 3_600_000, JSON.stringify({ userId: noor })]);
    await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Identity and ticket checked')", [appr, sam, NOW - 15 * day]);
    await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms) values ('account-erasure', $1, $2, $3, $3)", [noor, JSON.stringify({ userId: noor, status: "Scheduled", approvalId: appr }), NOW]);
    await admin.query("insert into public.elevations (user_id, reason, ticket, started_ms, expires_ms) values ($1, 'Erasure test elevation', 'OPS-53', $2, $3)", [rita, Date.now() - 1000, Date.now() + 3_500_000]);
    expect((await plat.erasePerson(rita, noor, pseudo)).records).toBe(4); // e1, d1, e3 and d2
    expect((await rowOf(A, "INC-900.e3")).data).toEqual({ id: "INC-900.e3", incidentId: "INC-900", at: NOW, by: pseudo, byId: noor, code: "note", text: `${pseudo} ([erased address]) found the laptop.` });
    expect((await rowOf(A, "INC-900.d2")).data).toMatchObject({ incidentId: "INC-900", decider: "Alex Kim", confirmedBy: pseudo, reasons: `Agreed with ${pseudo}: the file was encrypted.` });
    expect((await admin.query("select count(*)::int as n from public.ws_records where tenant_id = $1 and (data::text like '%Noor Haddad%' or data::text like '%noor.haddad%')", [A])).rows[0].n).toBe(0);
    // the elevation opens the text for the erasure, never a removal, a move to another incident or a deletion
    const asRita = async (sql: string) => { await admin.query("begin"); try { await admin.query("select set_config('app.user_id', $1, true), set_config('app.platform', 'on', true)", [rita]); await admin.query(sql); await admin.query("commit"); return "ok"; } catch (e) { await admin.query("rollback"); return String((e as Error).message); } };
    expect(await asRita(`update public.ws_records set deleted_ms = ${NOW}, version = version + 1 where id = 'INC-900.e3'`)).toMatch(KEPT);
    expect(await asRita(`update public.ws_records set data = data || '{"incidentId":"INC-1"}'::jsonb, version = version + 1 where id = 'INC-900.d2'`)).toMatch(KEPT);
    expect(await asRita("delete from public.ws_records where id = 'INC-900.e3'")).toMatch(KEPT);
    expect(await code(app.tx({ tenantId: A, userId: rita, platform: true }, (q) => q.query("update public.ws_records set data = '{}'::jsonb, version = version + 1 where id = 'INC-900.e3' returning id").then((r) => { if (!r.length) throw Object.assign(new Error("no row"), { code: "no-row" }); })))).not.toBe("ok"); // the server never could
    await admin.query("update public.elevations set ended_ms = expires_ms where ended_ms is null");
  });

  it("the purge takes an incident by the day it ended, with its timeline and notices; never a breach decision, an open one's first entries, a held company's records or a rule", async () => {
    const old = NOW - 90 * M, ago = NOW - 120 * M;
    await ws(A, "incident", "INC-1", { status: "Closed", closedAt: old }, ago); await children(A, "INC-1", ago);
    await ws(A, "incident-event", "INC-1.e2", { incidentId: "INC-1", text: "A late entry goes with its incident" }, NOW - M);
    await ws(A, "incident", "INC-2", { status: "Investigating" }, ago); await children(A, "INC-2", ago); // still open: all of it stays
    const clock = { summary: "Old clock", started: "2019", startedBy: "Alex Kim", startedById: alex, deadline: ago + 2 * DAY };
    await ws(A, "incident", "INC-3", { ...clock, startedAt: ago, closedAt: old, closedBy: "Alex Kim", outcome: "Resolved with the customer" }, ago); // an old row, no status
    await ws(A, "incident", "INC-4", { ...clock, startedAt: ago }, ago); // an old row never closed
    await ws(A, "incident", "INC-5", { ...clock, startedAt: ago, closedAt: NOW - 2 * M }, ago); await children(A, "INC-5", ago); // closed lately
    await ws(A, "incident", "INC-6", { status: "Merged", mergedInto: "INC-2" }, old); await children(A, "INC-6", old); // no closing time: its last change
    await ws(A, "incident", "INC-7", { status: "Not an incident", closedAt: NOW - 70 * M }, ago); await children(A, "INC-7", ago); // inside the 84 months
    await ws(A, "incident", "INC-8", { status: "Closed", closedAt: Math.round(NOW / 1000) }, NOW - M); // a wrong closing time never deletes a recent record
    await ws(A, "incident", "INC-9", { status: "Investigating", closedAt: old }, ago); // a state that says open wins
    await ws(A, "incident-rule", "NR-1", { status: "Retired" }, NOW - 200 * M);
    await ws(A, "incident-event", "INC-99.e1", { incidentId: "INC-99" }, ago); // no such incident: nothing says it ended
    await ws(B, "incident", "INC-1", { status: "Closed", closedAt: old }, ago); await children(B, "INC-1", ago);
    await ws(B, "incident", "INC-3", { status: "Contained" }, ago); await children(B, "INC-3", ago); // another company's INC-3 is still open
    const hold = (v: object) => admin.query("insert into public.tenant_settings (tenant_id, retention, updated_ms) values ($1, $2, $3) on conflict (tenant_id) do update set retention = $2", [B, JSON.stringify(v), NOW]);
    await hold({ incidents: { hold: { by: "Casey Ito", byId: casey, at: NOW, reason: "Regulator inquiry" } } });
    const was = { a: await idsOf(A), b: await idsOf(B) };

    // report only: counted, nothing deleted
    const r1 = await plat.retentionPurge(NOW); const of = (r: typeof r1, t: string) => r.report.companies.find((c) => c.tenantId === t)!;
    expect(r1.report.mode).toBe("report");
    expect(of(r1, A).kinds.incidents).toEqual({ months: 84, held: false, due: 8, deleted: 0 }); // INC-1 with two entries and a notice, INC-3, INC-6 with an entry and a notice; no decision
    expect(of(r1, B).kinds.incidents).toEqual({ months: 84, held: true, due: 3, deleted: 0 }); expect(of(r1, B).held).toEqual(["incidents"]);
    expect({ a: await idsOf(A), b: await idsOf(B) }).toEqual(was);

    // deletion switched on by two super admins, after 30 days of reports
    const appr = randomUUID();
    await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain) values ($1, 'platform-purge-delete', 'Switch on retention deletion', 1, '{super}', $2, 'Approved', $3, $4, 'admin')", [appr, rita, NOW, NOW + 3_600_000]);
    await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Thirty days of reports reviewed')", [appr, sam, NOW]);
    await admin.query("insert into public.platform_records (kind, id, data, created_ms, updated_ms) values ('purge-settings', 'settings', $1, $2, $2)", [JSON.stringify({ deletion: "on", approvalId: appr }), NOW]);
    await admin.query("alter table public.platform_records disable trigger platform_records_stamp");
    await admin.query("update public.platform_records set created_ms = $1, version = version + 1 where kind = 'purge-run'", [NOW - 31 * DAY]);
    await admin.query("alter table public.platform_records enable trigger platform_records_stamp");
    const r2 = await plat.retentionPurge(NOW);
    expect(r2.report.mode).toBe("delete"); expect(of(r2, A).kinds.incidents).toMatchObject({ due: 8, deleted: 8 }); expect(of(r2, B).kinds.incidents).toMatchObject({ due: 3, deleted: 0, held: true });
    const gone = new Set([...familyOf("INC-1"), "INC-1.e2", "INC-3", ...familyOf("INC-6")].filter((id) => !id.endsWith(".d1")));
    expect(await idsOf(A)).toEqual(was.a.filter((id) => !gone.has(id)));
    // a breach decision is kept for good, as it was written, and says alone what it was about: no title, no description
    for (const inc of ["INC-1", "INC-6"]) { expect(await rowOf(A, inc)).toBeUndefined(); const d = await rowOf(A, `${inc}.d1`); expect(d).toMatchObject({ version: 1, deleted_ms: null, data: { incidentId: inc, severity: "High", type: "Lost or stolen device", awareAt: expect.any(Number), reasons: "No personal data was in the file." } }); expect(Object.keys(d.data)).not.toEqual(expect.arrayContaining(["title"])); }
    const job = async (sql: string) => { await admin.query("begin"); try { await admin.query("select set_config('app.platform', 'on', true), set_config('app.system', 'retention-purge', true)"); return String((await admin.query(sql, [A])).rowCount); } catch (e) { return String((e as Error).message); } finally { await admin.query("rollback"); } };
    expect(await job("delete from public.ws_records where tenant_id = $1 and id = 'INC-1.d1'")).toMatch(KEPT); // also with the purge job's own settings
    expect(await job("delete from public.ws_records where tenant_id = $1 and id = 'INC-2.e1'")).toBe("1");
    expect(await idsOf(A)).toEqual(expect.arrayContaining([...familyOf("INC-2"), "INC-4", ...familyOf("INC-5"), ...familyOf("INC-7"), "INC-8", "INC-9", "INC-99.e1", "NR-1"]));
    expect(await idsOf(B)).toEqual(was.b);
    const log = (t: string) => admin.query("select target from public.audit_log where tenant_id = $1 and action = 'retention.purged'", [t]).then((r) => r.rows.map((x) => x.target));
    expect(await log(A)).toEqual(["incidents: 8 deleted, older than 84 months (incident:INC-1, incident:INC-3, incident:INC-6, incident-event:INC-1.e1, incident-event:INC-1.e2, incident-event:INC-6.e1, incident-notice:INC-1.n1, incident-notice:INC-6.n1)"]);
    expect(await log(B)).toEqual([]);

    // the hold released, with a longer period first: kept until that one ends too
    await hold({ incidents: { months: 96 } }); expect(of(await plat.retentionPurge(NOW), B).kinds.incidents).toMatchObject({ months: 96, due: 0, deleted: 0 });
    await hold({}); expect(of(await plat.retentionPurge(NOW), B).kinds.incidents).toMatchObject({ due: 3, deleted: 3 });
    expect(of(await plat.retentionPurge(NOW), B).kinds.incidents).toMatchObject({ due: 0, deleted: 0 }); // the decision left behind is never due
    expect(await idsOf(B)).toEqual(["INC-1.d1", ...familyOf("INC-3")]); // its own INC-3 is open, whatever happened to company A's
    for (const t of [A, B]) expect((await admin.query("select public.audit_verify($1) as bad", [t])).rows[0].bad).toBeNull();
    await admin.query("delete from public.platform_records where kind in ('purge-run', 'purge-settings')");
  });

  it("the deletion of a closed company takes its timeline and decisions too; a hold on incidents stops it", async () => {
    await ws(C, "incident", "INC-1", { status: "Investigating" }); await children(C, "INC-1", NOW); await ws(C, "incident-rule", "NR-1", { status: "In force" });
    const close = randomUUID();
    await admin.query("update public.tenants set status = 'Suspended' where id = $1", [C]);
    await admin.query("insert into public.platform_records (kind, id, tenant_id, data, created_ms, updated_ms) values ('company-closure', $1::text, $1::uuid, $2, $3, $3)", [C, JSON.stringify({ status: "Window", approvalId: close, previousStatus: "Active" }), NOW]);
    await admin.query("insert into public.approvals (id, kind, title, needs, approver_roles, requested_by, status, created_ms, expires_ms, domain, payload) values ($1, 'platform-company-close', 'Close company C', 1, '{super}', $2, 'Approved', $3, $4, 'admin', $5)", [close, rita, NOW, NOW + DAY, JSON.stringify({ companyId: C })]);
    await admin.query("insert into public.approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Contract end confirmed')", [close, sam, NOW - 31 * DAY]);
    await admin.query("insert into public.tenant_settings (tenant_id, retention, updated_ms) values ($1, $2, $3)", [C, JSON.stringify({ incidents: { hold: { by: "Cara Lin", byId: cara, at: NOW, reason: "Regulator inquiry" } } }), NOW]);
    expect((await admin.query("select public.company_close_block($1, public.app_now_ms()) as b", [C])).rows[0].b).toBe("a legal hold is active (incidents)");
    expect(await code(plat.deleteClosedCompany(C))).toBe("42501"); expect(await idsOf(C)).toEqual([...familyOf("INC-1"), "NR-1"]);
    await admin.query("update public.tenant_settings set retention = '{}' where tenant_id = $1", [C]);
    expect(await plat.deleteClosedCompany(C)).toMatchObject({ deleted: true, result: { records: 5 } });
    expect(await idsOf(C)).toEqual([]);
  });

  it("the previous release still starts and closes its own incident rows, and keeps the numbering", async () => {
    const store = new PgWsStore(app, new MemoryStore(() => NOW)); const casB: Actor = { ...alexA, id: casey, name: "Casey Ito", tenantId: B };
    const id = await store.tx(casB, NOW, async (t) => { const n = `INC-${await t.next("incident", 0)}`; await t.insert("incident", "INC-0900", { id: n, summary: "Lost laptop", startedAt: NOW, started: "now", startedBy: "Casey Ito", startedById: casey, deadline: NOW + 2 * DAY }); return n; });
    expect(id).toBe("INC-1");
    await store.tx(casB, NOW, async (t) => { const r = (await t.find<Record<string, unknown>>("incident", { closedAt: null })).find((x) => x.id === "INC-0900")!; await t.update("incident", r.id, { ...r.data, closedAt: NOW, closedBy: "Casey Ito", outcome: "Found at the office" }, r.version); });
    expect(await rowOf(B, "INC-0900")).toMatchObject({ version: 2, deleted_ms: null, data: { summary: "Lost laptop", closedAt: NOW, outcome: "Found at the office" } });
  });

  it("is safe to run twice, and running 0049 again leaves the guard in place until this file is run again", async () => {
    const shape = async () => ({
      fns: (await admin.query("select p.oid::regprocedure::text as f, md5(pg_get_functiondef(p.oid)) as h, p.proacl::text as acl from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1")).rows,
      trg: (await admin.query("select tgname, pg_get_triggerdef(oid) as d, tgenabled from pg_trigger where tgrelid = 'public.ws_records'::regclass and not tgisinternal order by 1")).rows,
      rows: (await admin.query("select count(*)::int as n, md5(string_agg(tenant_id::text || kind || id || version || data::text, ',' order by tenant_id, kind, id)) as h from public.ws_records")).rows,
      versions: (await admin.query("select version, name, applied_ms from public.schema_version order by version")).rows,
    });
    const before = await shape(); await admin.query(sqlOf(MIG)); await admin.query(sqlOf(MIG)); expect(await shape()).toEqual(before);
    expect(before.trg.map((t) => t.tgname)).toEqual(expect.arrayContaining(["ws_records_append_only", "ws_records_guard", "ws_records_incident_log", "ws_records_stamp"]));
    // the read-only check query of docs/guides/SUPABASE.md
    const check = "select (select max(version) from public.schema_version) as version, (select count(*) from pg_trigger where tgname = 'ws_records_incident_log' and tgenabled = 'O') as guard_on, (select months || '/' || floor from public.retention_defaults() where kind = 'incidents') as period, public.valid_retention('{\"incidents\":{\"months\":84}}') as setting_ok, strpos(pg_get_functiondef('public.retention_purge(boolean)'::regprocedure), 'incident_ended_ms') > 0 as purge_ok";
    expect((await admin.query(check)).rows).toEqual([{ version: SCHEMA_VERSION, guard_on: "1", period: "84/60", setting_ok: true, purge_ok: true }]);
    const priv = async (role: string, fn: string) => (await admin.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, `public.${fn}`])).rows[0].ok;
    for (const role of ["anon", "authenticated", "service_role", "selvara_app"]) {
      expect(await priv(role, "retention_purge(boolean)"), role).toBe(role === "selvara_app");
      for (const fn of ["incident_ended_ms(jsonb, bigint)", "ws_records_incident_log()"]) expect(await priv(role, fn), `${role} ${fn}`).toBe(false);
    }
    await admin.query(sqlOf("0049_nda_acceptance_records.sql"));
    await expect(admin.query("delete from public.ws_records where tenant_id = $1 and id = 'INC-2.e1'", [A])).rejects.toThrow(KEPT);
    await expect(admin.query("update public.ws_records set data = '{}'::jsonb, version = version + 1 where tenant_id = $1 and id = 'INC-2.d1'", [A])).rejects.toThrow(KEPT);
    await admin.query(sqlOf(MIG)); expect(await shape()).toEqual(before);
  });
});

describe.runIf(!URL_)("incident records (0053)", () => {
  it.runIf(!!process.env.CI)("needs TEST_DATABASE_URL in CI", () => { throw new Error("TEST_DATABASE_URL is not set: the database tests did not run"); });
  it.skipIf(!!process.env.CI)("skipped: set TEST_DATABASE_URL to a throwaway Postgres to run them (CI does)", () => {});
});
