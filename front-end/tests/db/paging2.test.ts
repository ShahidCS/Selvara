/* Database tests for paging phase 2, against a real Postgres with row level security, as the server runs them (PgWsStore as the selvara_app
   role): migration 0028 (safe to run twice, records schema 28), the planner using its indexes for pages, and for filters where row level
   security allows (the table owner; see the migration's header), pages and the dataset
   query at 50,000 records of one kind (a page under 200 ms, the query's p95 under 300 ms, a page at most 256 KB at the default size), and the
   read-only snapshot (one consistent read; the database refuses a write in it). Paging phase 2b: an export's read (every row of a view,
   a batch at a time, in one repeatable-read, read-only snapshot; over the limit it only counts). Synthetic data only.

   Run: TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/selvara_test npm run test:db
   The URL must name a THROWAWAY database and a superuser: the tests drop and recreate its schemas. Never point it at Supabase. */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { type Db, type Tx, SCHEMA_VERSION, dbFromEnv } from "@/server/db";
import { PgWsStore, PAGE_DEFAULT, PAGE_MAX, type Actor, type ScanCursor } from "@/server/ws/store";
import { EXPORT_SCAN_BATCH, exportViewOf, queryAll, runQuery, type QueryAnswer } from "@/server/ws/query";
import { EXPORT_MAX_ROWS } from "@/lib/exportPolicy";
import { MemoryStore } from "@/server/memory";
import type { Deps } from "@/server/types";
import type { Req } from "@/server/core";

const URL_ = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");
const MIGRATION = "0028_ws_paging_indexes.sql";
const T0 = 1_800_000_000_000; const N = 50_000;
const A = randomUUID(), B = randomUUID(); const alex = randomUUID(), casey = randomUUID();
const me = (id: string, tenantId: string, name: string, role = "admin"): Actor => ({ id, name, role, tenantId, ip: "198.51.100.7" });
const alexA = () => me(alex, A, "Alex Kim"); const caseyB = () => me(casey, B, "Casey Ito");
let admin: Client; let app: Db; let ws: PgWsStore;
const deps = () => ({ ws, secret: "paging2-db-test-secret-not-a-real-one-0123456789", now: () => T0 + 10_000_000 }) as unknown as Deps;
const ask = (dataset: string, query: Record<string, string> = {}, a = alexA()) =>
  runQuery(deps(), { method: "GET", path: ["ws", "query", dataset], query: Object.fromEntries(Object.entries(query).map(([k, v]) => [k, [v]])), body: {}, headers: {}, cookies: {}, ip: "198.51.100.7" } as Req, a, dataset);
/** The plans of the statements a unit of work sends (EXPLAIN of the same text and values, in the same context, before each runs). */
function explaining(plans: unknown[], db: Db): Db {
  return { tx: (ctx: never, work: (q: Tx) => Promise<unknown>, opts: never) => db.tx(ctx, (q) => work({
    query: async (text: string, values?: unknown[]) => { if (/^\s*select/i.test(text) && /from ws_records w/.test(text)) plans.push((await q.query(`explain (format json) ${text}`, values))[0]); return q.query(text, values); },
  } as Tx), opts) } as unknown as Db;
}
/** Every index a plan (or any node under it) uses, and whether it sorts. */
function walk(plan: unknown): { indexes: string[]; sorts: boolean; seqScan: boolean } {
  const out = { indexes: [] as string[], sorts: false, seqScan: false };
  const go = (n: Record<string, unknown>) => {
    if (typeof n["Index Name"] === "string") out.indexes.push(n["Index Name"]);
    if (n["Node Type"] === "Seq Scan" && n["Relation Name"] === "ws_records") out.seqScan = true;
    if (n["Node Type"] === "Sort" || n["Node Type"] === "Incremental Sort") out.sorts = true;
    for (const p of (n.Plans as Record<string, unknown>[] | undefined) ?? []) go(p);
  };
  go(((plan as Record<string, unknown>)["QUERY PLAN"] as { Plan: Record<string, unknown> }[])[0].Plan); return out;
}
const ms = async (f: () => Promise<unknown>) => { const s = performance.now(); await f(); return performance.now() - s; };
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1];

describe.runIf(!!URL_)("paging phase 2 (Postgres, 50,000 records)", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL_ }); await admin.connect();
    await admin.query("drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;");
    await admin.query(readFileSync(path.join(__dirname, "bootstrap.sql"), "utf8"));
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8"));
    const pw = randomBytes(24).toString("base64url"); // a throwaway login for this run only
    await admin.query(`alter role selvara_app with login password '${pw}'`);
    for (const [id, email, person] of [[alex, "alex@a.example.test", "Alex Kim"], [casey, "casey@b.example.test", "Casey Ito"]]) {
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
      await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, T0]);
    }
    await admin.query("insert into public.tenants (id, ref, name, created_ms) values ($1, 'cust-a', 'Company A', $3), ($2, 'cust-b', 'Company B', $3)", [A, B, T0]);
    await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'admin', 'Active', $5), ($3, $4, 'admin', 'Active', $5)", [A, alex, B, casey, T0]);
    // 50,000 issues in company A (two per millisecond: ties on created), about 1.5 KB each, with statuses, severities, owners and due days;
    // 2,000 in company B with the same ids; 500 removed in A
    const fill = (tenantId: string, n: number, from: number) => admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms, deleted_ms)
      select $1, 'issue', 'R-' || g, jsonb_build_object('id', 'R-' || g, 'title', 'Synthetic issue ' || g || ' about access reviews for system ' || (g % 97),
        'sev', (array['Critical','High','Medium','Low'])[1 + g % 4], 'status', case when g % 101 = 0 then 'Reopened' else (array['Open','In progress','Closed'])[1 + g % 3] end,
        'owner', 'Owner ' || (g % 50), 'ownerId', 'u-' || (g % 50), 'dueDate', to_char(date '2027-01-01' + (g % 120) - 60, 'YYYY-MM-DD'),
        'rootCause', repeat('Synthetic root cause text. ', 40), 'tasks', jsonb_build_array(jsonb_build_object('t', 'Task one', 'done', false), jsonb_build_object('t', 'Task two', 'done', true)),
        'linkedControls', jsonb_build_array('C-' || (g % 30)), 'createdBy', 'Alex Kim', 'createdById', $4::text),
        $3::bigint + (g / 2), $3::bigint + (g / 2), case when $1 = $5::uuid and g % 100 = 0 then $3::bigint + g else null end
      from generate_series(1, $2::int) g`, [tenantId, n, from, alex, A]);
    await fill(A, N + 500, T0); await fill(B, 2_000, T0);
    // the rest of the table, as a live database holds it: other kinds of both companies (grants for the person index; controls as filler)
    await admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms) select $1, 'grant', 'G-' || g,
      jsonb_build_object('id', 'G-' || g, 'userId', 'u-' || (g % 100), 'user', 'Person ' || (g % 100), 'system', 'System ' || (g % 40), 'level', 'Read', 'status', 'Active'), $2::bigint + g, $2::bigint + g
      from generate_series(1, 5000) g`, [A, T0]);
    for (const t of [A, B]) await admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms) select $1, 'control', 'C-' || g,
      jsonb_build_object('id', 'C-' || g, 'title', 'Synthetic control ' || g, 'status', (array['Pass','Fail','Needs evidence'])[1 + g % 3], 'ownerId', 'u-' || (g % 20), 'note', repeat('Control text. ', 60)), $2::bigint + g, $2::bigint + g
      from generate_series(1, 40000) g`, [t, T0]);
    await admin.query("analyze public.ws_records");
    const u = new URL(URL_!); u.username = "selvara_app"; u.password = pw;
    app = dbFromEnv(u.toString()); ws = new PgWsStore(app, new MemoryStore(() => T0));
  }, 300_000);
  afterAll(async () => { await app?.close(); await admin?.end(); });

  it("0028 is safe to run again, records schema 28, and its indexes are there and valid", async () => {
    const sql = readFileSync(path.join(MIGRATIONS, MIGRATION), "utf8");
    await admin.query(sql); await admin.query(sql);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(28); // later migrations raise it (0029: trusted networks)
    expect((await admin.query("select count(*)::int as n from public.schema_version where version = 28")).rows[0].n).toBe(1);
    const idx = (await admin.query<{ name: string; valid: boolean; def: string }>(`select c.relname as name, i.indisvalid as valid, pg_get_indexdef(i.indexrelid) as def from pg_index i
      join pg_class c on c.oid = i.indexrelid where i.indrelid = 'public.ws_records'::regclass and c.relname like 'ws_records_%' order by 1`)).rows;
    const mine = idx.filter((x) => ["ws_records_page", "ws_records_status", "ws_records_owner", "ws_records_user"].includes(x.name));
    expect(mine.map((x) => x.name).sort()).toEqual(["ws_records_owner", "ws_records_page", "ws_records_status", "ws_records_user"]);
    for (const x of mine) { expect(x.valid).toBe(true); expect(x.def).toMatch(/WHERE \(deleted_ms IS NULL\)$/); expect(x.def).toContain('id COLLATE "C"'); }
  });

  it("as the app (row level security): pages read the paging index either way and after a cursor, with no sort; a selective filter reads through an index", async () => {
    const plans: unknown[] = []; const ex = new PgWsStore(explaining(plans, app), new MemoryStore(() => T0));
    const mid: ScanCursor = { createdMs: T0 + 20_000, id: "R-40000" };
    await ex.tx(alexA(), T0, async (t) => {
      await t.page("issue", {}); await t.page("issue", {}, { sort: "desc" }); await t.page("issue", {}, { after: mid }); await t.page("issue", {}, { after: mid, sort: "desc" });
    }, { readOnly: true });
    for (const p of plans) { const w = walk(p); expect(w.indexes, JSON.stringify(p).slice(0, 400)).toContain("ws_records_page"); expect(w.sorts).toBe(false); }
    plans.length = 0;
    await ex.tx(alexA(), T0, async (t) => {
      await t.page("issue", { status: "Open" }); await t.page("issue", { status: "Open" }, { after: mid, sort: "desc" });
      await t.count("issue", { status: "Reopened" }); await t.count("issue", { ownerId: "u-7" }); await t.find("grant", { userId: "u-3" });
    }, { readOnly: true });
    // Under row level security a condition on `w.data ->> ...` is never an index condition (jsonb's ->> is not leakproof, so Postgres checks
    // the company first): the company's records of the kind are read through an index (ws_records_kind or 0028's) and filtered, here never by a
    // sequential read (a count over most of the table may be one). The first page of a tab reads the paging index in order and stops at the page's end.
    for (const p of plans) { const w = walk(p); expect(w.indexes.some((x) => x.startsWith("ws_records_")), w.indexes.join()).toBe(true); expect(w.seqScan).toBe(false); }
    expect(walk(plans[0]).indexes).toContain("ws_records_page"); expect(walk(plans[0]).sorts).toBe(false);
  });

  it("the 0028 expressions are exactly what the field registry sends: without row level security (the table owner) the planner picks them", async () => {
    const plans: unknown[] = []; const owner = dbFromEnv(URL_!); // a superuser: row level security does not apply, so only the expressions decide
    try {
      const ex = new PgWsStore(explaining(plans, owner), new MemoryStore(() => T0));
      await ex.tx(alexA(), T0, async (t) => { await t.count("issue", { status: "Reopened" }); await t.find("issue", { ownerId: "u-7" }); await t.find("grant", { userId: "u-3" }); await t.page("issue", { ownerId: "u-7" }); }, { readOnly: true });
    } finally { await owner.close(); }
    expect(walk(plans[0]).indexes, JSON.stringify(plans[0]).slice(0, 600)).toContain("ws_records_status");
    expect(walk(plans[1]).indexes, JSON.stringify(plans[1]).slice(0, 600)).toContain("ws_records_owner"); // all of one person's records: a bitmap read of the index, then sorted (a few hundred rows)
    expect(walk(plans[2]).indexes, JSON.stringify(plans[2]).slice(0, 600)).toContain("ws_records_user");
    expect(walk(plans[3]).indexes).toContain("ws_records_owner"); expect(walk(plans[3]).sorts).toBe(false); // one person's records, in page order
  });

  it("pages walk all 50,000 records in order without repeating or skipping one, and each page answers in under 200 ms", async () => {
    let after: ScanCursor | null = null; let seen = 0; let last: [number, string] | null = null; const times: number[] = [];
    for (let i = 0; i < 6; i++) { // the first pages, then jump to the middle and the end (a deep page costs the same as the first)
      const from = after;
      const s = performance.now(); const p = await ws.tx(alexA(), T0, (t) => t.page("issue", {}, { limit: PAGE_MAX, after: from }), { readOnly: true }); times.push(performance.now() - s);
      for (const r of p.rows) { const at: [number, string] = [Date.parse(r.stamps!.createdAt), r.id]; if (last) expect(at[0] > last[0] || (at[0] === last[0] && at[1] > last[1])).toBe(true); last = at; }
      seen += p.rows.length; after = i === 2 ? { createdMs: T0 + 24_000, id: "R-48000" } : i === 4 ? { createdMs: T0 + 25_240, id: "R-50480" } : p.next; last = null;
    }
    expect(seen).toBeGreaterThanOrEqual(5 * PAGE_MAX);
    expect(Math.max(...times), times.map((x) => x.toFixed(0)).join(", ")).toBeLessThan(200);
    // every record exactly once: a full walk counts what count() counts
    let total = 0; let cur: ScanCursor | null = null; const ids = new Set<string>();
    for (;;) { const from = cur; const p = await ws.tx(alexA(), T0, (t) => t.page("issue", {}, { limit: PAGE_MAX, after: from }), { readOnly: true }); for (const r of p.rows) ids.add(r.id); total += p.rows.length; cur = p.next; if (!cur) break; }
    expect(total).toBe(N + 500 - (N + 500) / 100); expect(ids.size).toBe(total);
    expect(await ws.tx(alexA(), T0, (t) => t.count("issue"))).toBe(total);
    expect(await ws.tx(caseyB(), T0, (t) => t.count("issue"))).toBe(2_000); // another company's own, never A's
  }, 120_000);

  it("the dataset query at 50,000 records: p95 under 300 ms, a default page at most 256 KB, exact totals, tab counts and KPIs", async () => {
    const views: Record<string, string>[] = [{}, { tab: "Open" }, { tab: "Closed", sev: "High" }, { due: "Overdue" }, { q: "system 42" }, { owner: "Owner 7", sort: "oldest" }, { tab: "In progress", due: "Due this week" }, { q: "R-4999" }];
    const times: number[] = []; let first: QueryAnswer | null = null;
    for (const v of views) await ask("issues", v); // warm: the pool's connection and the planner's caches (steady state is what the budget is for)
    for (let round = 0; round < 5; round++) for (const v of views) {
      let ans: QueryAnswer | null = null; times.push(await ms(async () => { ans = await ask("issues", v); }));
      if (!first) first = ans;
      if (round === 0 && ans!.next) times.push(await ms(() => ask("issues", { ...v, cursor: ans!.next! }))); // the next page too
    }
    expect(p95(times), times.map((x) => x.toFixed(0)).join(", ")).toBeLessThan(300);
    const a = first!;
    expect(a.rows).toHaveLength(PAGE_DEFAULT); expect(a.limit).toBe(PAGE_DEFAULT);
    const bytes = Buffer.byteLength(JSON.stringify(a)); expect(bytes).toBeLessThanOrEqual(256 * 1024);
    const live = N + 500 - (N + 500) / 100;
    expect(a.total).toBe(live); expect(a.matched).toBe(live);
    const byStatus = (await admin.query<{ s: string; n: number }>(`select data ->> 'status' as s, count(*)::int as n from public.ws_records where tenant_id = $1 and kind = 'issue' and deleted_ms is null group by 1`, [A])).rows;
    expect(a.tabs).toEqual(Object.fromEntries(["Open", "In progress", "Closed"].map((s) => [s, byStatus.find((x) => x.s === s)?.n ?? 0])));
    expect(a.kpis.total).toBe(live); expect(a.kpis.open).toBe(live - (a.tabs!.Closed ?? 0));
    const big = await ask("issues", { limit: String(PAGE_MAX) });
    expect(big.rows).toHaveLength(PAGE_MAX); expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThan(512 * 1024);
    console.info(JSON.stringify({ paging2: { p95Ms: Math.round(p95(times)), maxMs: Math.round(Math.max(...times)), defaultPageBytes: bytes, maxPageBytes: Buffer.byteLength(JSON.stringify(big)) } }));
  }, 120_000);

  it("a read-only unit of work reads one snapshot (a change committed meanwhile is not seen) and the database refuses a write in it", async () => {
    const before = await ws.tx(alexA(), T0, (t) => t.count("issue"));
    const seen = await ws.tx(alexA(), T0, async (t) => {
      const a = await t.count("issue");
      await admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'issue', 'NEW-1', '{"status":"Open"}', $2, $2)`, [A, T0 + 99_000]);
      const b = await t.count("issue"); const p = await t.page("issue", {}, { sort: "desc", limit: 1 });
      return { a, b, newest: p.rows[0]?.id };
    }, { readOnly: true });
    expect(seen.a).toBe(before); expect(seen.b).toBe(before); expect(seen.newest).not.toBe("NEW-1");
    expect(await ws.tx(alexA(), T0, (t) => t.count("issue"))).toBe(before + 1); // committed: a new unit of work sees it
    await expect(app.tx({ tenantId: A, userId: alex }, (q) => q.query("update public.ws_records set updated_ms = updated_ms where tenant_id = $1 and id = 'NEW-1'", [A]), { readOnly: true }))
      .rejects.toThrow(); // 25006: cannot execute UPDATE in a read-only transaction
    expect((await admin.query("select current_setting('default_transaction_read_only') as ro")).rows[0].ro).toBe("off"); // only that transaction was read-only
    await admin.query("delete from public.ws_records where tenant_id = $1 and id = 'NEW-1'", [A]);
  });

  /* Paging phase 2b: a table export reads every row of its view from one read-only snapshot (server/ws/query.ts queryAll). */
  it("an export's read: every row of the view a batch at a time in one repeatable-read, read-only snapshot (changes committed while it reads are not in it); over the limit it counts and reads nothing", async () => {
    const seen: { iso?: string; ro?: string; scans: number; statements: string[] } = { scans: 0, statements: [] };
    let during: (() => Promise<unknown>) | null = null;
    // the app's own connection, watched: what each statement of the export's unit of work is, and a change committed by another
    // connection just before the first batch is read (the snapshot was taken at the count, the unit of work's first statement)
    const watched = { tx: (ctx: never, work: (q: Tx) => Promise<unknown>, opts: never) => app.tx(ctx, (q) => work({
      query: async (text: string, values?: unknown[]) => {
        if (/from ws_records w/.test(text)) {
          seen.statements.push(/count\(\*\)/.test(text) ? "count" : /order by w\.created_ms/.test(text) ? "scan" : "other");
          if (/order by w\.created_ms desc/.test(text) && seen.scans++ === 0) {
            const s = (await q.query<{ iso: string; ro: string }>("select current_setting('transaction_isolation') as iso, current_setting('transaction_read_only') as ro"))[0];
            seen.iso = s.iso; seen.ro = s.ro; if (during) { const f = during; during = null; await f(); }
          }
        }
        return q.query(text, values);
      },
    } as Tx), opts) } as unknown as Db;
    const d = { ws: new PgWsStore(watched, new MemoryStore(() => T0)), secret: "paging2-db-test-secret-not-a-real-one-0123456789", now: () => T0 + 10_000_000 } as unknown as Deps;
    const open = async () => (await admin.query<{ n: number }>(`select count(*)::int as n from public.ws_records where tenant_id = $1 and kind = 'issue' and deleted_ms is null and data ->> 'status' = 'Open'`, [A])).rows[0].n;
    const want = await open(); expect(want).toBeGreaterThan(15_000); expect(want).toBeLessThanOrEqual(EXPORT_MAX_ROWS);
    during = async () => { // committed elsewhere while the export reads: a new open issue, and an open one closed
      await admin.query(`insert into public.ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'issue', 'NEW-2B', '{"id":"NEW-2B","status":"Open","title":"Synthetic"}', $2, $2)`, [A, T0 + 5]);
      await admin.query(`update public.ws_records set data = jsonb_set(data, '{status}', '"Closed"'), version = version + 1 where tenant_id = $1 and kind = 'issue' and id = 'R-3'`, [A]);
    };
    const s0 = performance.now();
    const got = await queryAll(d, alexA(), "issues", exportViewOf("issues", { tab: "Open" }), EXPORT_MAX_ROWS);
    const took = performance.now() - s0;
    expect(seen.iso).toBe("repeatable read"); expect(seen.ro).toBe("on");
    expect(got.matched).toBe(want); expect(got.rows).toHaveLength(want); // every row, none twice (below)
    const ids = (got.rows as { id: string; status: string }[]).map((x) => x.id); expect(new Set(ids).size).toBe(want);
    expect(ids).not.toContain("NEW-2B"); expect(ids).toContain("R-3"); // as of one moment: the insert and the close came after it
    expect((got.rows as { id: string; status: string }[]).every((x) => x.status === "Open")).toBe(true);
    expect(seen.scans).toBe(Math.ceil((want + 1) / EXPORT_SCAN_BATCH)); // a batch at a time (the last one finds the end)
    expect(await open()).toBe(want); // committed: one more open, one fewer
    const after = await queryAll(d, alexA(), "issues", exportViewOf("issues", { tab: "Open" }), EXPORT_MAX_ROWS);
    const later = (after.rows as { id: string }[]).map((x) => x.id); expect(later).toContain("NEW-2B"); expect(later).not.toContain("R-3");
    // the whole list is more than one export holds: counted in the snapshot, never read (no batch), and the caller refuses it
    seen.statements = []; seen.scans = 0;
    const all = await queryAll(d, alexA(), "issues", exportViewOf("issues", {}), EXPORT_MAX_ROWS);
    expect(all.rows).toBeNull(); expect(all.matched).toBeGreaterThan(EXPORT_MAX_ROWS); expect(all.total).toBe(all.matched);
    expect(seen.statements.filter((x) => x === "scan")).toEqual([]);
    console.info(JSON.stringify({ paging2b: { exportRows: want, readMs: Math.round(took) } }));
    await admin.query("delete from public.ws_records where tenant_id = $1 and id = 'NEW-2B'", [A]);
    await admin.query(`update public.ws_records set data = jsonb_set(data, '{status}', '"Open"'), version = version + 1 where tenant_id = $1 and kind = 'issue' and id = 'R-3'`, [A]);
  }, 120_000);
});
