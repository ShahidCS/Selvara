/* Database tests for incidents as the server runs them (server/ws/incidents.ts; docs/security/SOD_MATRIX.md section 41): its real routes over the real
   workspace store and company directory, against a real Postgres with row level security. The in-memory stand-ins run one unit of work after the other,
   so what only a database shows is tested here: two people acting at the same moment (one is refused, nothing is half written), two sweeps at once
   (each reminder once), the scope of the list, its counts, the export and My Work as SQL against the rule of the page, for every role, the requests in
   the approvals table with its own guard, another company, and rows of release 0.9.0. Signing in, sessions and notices stay in the stand-ins. Synthetic
   people and companies only.

   Run: TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/selvara_test npm run test:db
   The URL must name a THROWAWAY database and a superuser: the tests drop and recreate its schemas. Never point it at Supabase. */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { COOKIE, queryOf, type Req, type Res } from "@/server/core";
import { type Db, dbFromEnv } from "@/server/db";
import { PgDirectory } from "@/server/directory";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { PgPlatform } from "@/server/platform";
import { PgPlatStore } from "@/server/platstore";
import { PgSupport } from "@/server/support";
import { MemoryFileStore } from "@/server/ws/files";
import type { Where } from "@/server/ws/fields";
import { sweepIncidents } from "@/server/ws/incidents";
import { PgWsStore, type Actor } from "@/server/ws/store";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { withSetting } from "@/lib/governance";
import type { IncidentAnswer, IncidentView, LinkedAnswer, OpAnswer } from "@/lib/incidentApi";
import { BREACH_SETTING, type BreachSetting } from "@/lib/incidentDecision";
import { incidentKpis, inTab, INCIDENT_TABS, kpiWheres, tabWhere } from "@/lib/incidentSteps";
import { asIncident, incidentScope, isOldRow, seesIncident } from "@/lib/incidents";
import { totpAt } from "@/lib/totp";
import { handle, mintStepUp } from "../unit/confirmedHandle";

const URL_ = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");
const NOW = Date.now(); const HOUR = 3_600_000, DAY = 24 * HOUR;
const PW = "Lantern-orbit-Quince-71";
type Name = "ada" | "ben" | "cleo" | "rosa" | "omar" | "ana" | "eve" | "bill" | "aud" | "ven" | "vis" | "cara";
const PEOPLE: [Name, string, string][] = [["ada", "Ada Admin", "admin"], ["ben", "Ben Admin", "admin"], ["cleo", "Cleo Admin", "admin"], ["rosa", "Rosa Owner", "owner"], ["omar", "Omar Owner", "owner"], ["ana", "Ana Analyst", "analyst"],
  ["eve", "Eve Member", "employee"], ["bill", "Bill Billing", "billing"], ["aud", "Aud Itor", "auditor"], ["ven", "Ven Dor", "vendor"], ["vis", "Vis Itor", "viewer"]];
const NAMES = PEOPLE.map(([k]) => k);
const SECRET = "Payroll laptop stolen"; const REASONS = "The synthetic data on it was not encrypted.";
const BREACH = { breach: true, authority: true, people: false, customers: false }, NONE = { breach: false, authority: false, people: false, customers: false };

let admin: Client; let app: Db; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let A = "", B = ""; const outbox: MailMessage[] = [];
const who = {} as Record<Name, { id: string; email: string; role: string; cookie: string }>;
const rows = async <T = Record<string, unknown>,>(sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows as T[];
const error = (r: Res) => (r.body as { error?: string } | undefined)?.error ?? "";
const call = (method: string, p: string, body: Record<string, unknown>, cookie?: string, headers: Record<string, string> = {}): Promise<Res> => {
  const [at, q] = p.split("?"); const r: Req = { method, path: at.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(q === undefined ? undefined : `?${q}`),
    headers: { origin: "https://app.example.test", "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", ...headers } };
  return handle(d, r);
};
const get = (by: Name, p: string) => call("GET", p, {}, who[by].cookie);
/** One operation; `v`: the version of the incident the person has on their screen. */
const op = (by: Name, id: string, name: string, b: Record<string, unknown> = {}, v?: number) => call("POST", `ws/incidents/${id}/${name}`, b, who[by].cookie, v === undefined ? {} : { "x-record-version": String(v) });
const did = async (by: Name, id: string, name: string, b: Record<string, unknown> = {}) => { const r = await op(by, id, name, b); expect(`${name}: ${r.status} ${error(r)}`).toBe(`${name}: 200 `); return r.body as OpAnswer & Record<string, string>; };
const view = async (by: Name, id: string) => { const r = await get(by, `ws/incidents/${id}`); expect(error(r)).toBe(""); return r.body as IncidentView; };
const report = async (by: Name = "eve", over: Record<string, unknown> = {}) => { const r = await call("POST", "ws/incident-reports", { title: SECRET, description: "A synthetic laptop was taken from a desk.", noticedAt: d.now() - 1000, personalData: "unknown", restricted: false, ...over }, who[by].cookie);
  expect(error(r)).toBe(""); return (r.body as { id: string }).id; };
const vote = (by: Name, requestId: string, decision: "approve" | "reject" | "withdraw", reason = "Checked and agreed by me") => call("POST", `ws/four-eyes/${requestId}/${decision}`, { reason }, who[by].cookie);
const triaged = async (over: Record<string, unknown> = {}) => { const id = await report("eve", over); await did("ada", id, "move", { to: "Triage" }); return id; };
const investigated = async (lead: Name = "rosa", over: Record<string, unknown> = {}) => { const id = await triaged(over); await did("ada", id, "details", { severity: "Low", type: "Other" }); await did("ada", id, "lead", { memberId: who[lead].id }); await did("ada", id, "move", { to: "Investigating" }); return id; };
/** Ready to be closed: reviewed, and decided as no breach by Ben. */
const reviewed = async (lead: Name = "rosa", over: Record<string, unknown> = {}) => {
  const id = await investigated(lead, over); await did("ada", id, "move", { to: "Contained", note: "It was locked from afar." }); await did("ada", id, "move", { to: "Recovered", note: "A new laptop was issued." }); await did("ada", id, "move", { to: "In review" });
  await did("ben", id, "decide", { outcome: NONE, reasons: REASONS }); await did("ada", id, "review", { impact: "Nobody was harmed at all.", rootCause: "The desk was not locked.", lessons: "Lock the desks at night.", noActionsWhy: "The desks are locked now." }); return id;
};
const setting = async (v: BreachSetting) => { const cur = (await d.dir.governanceOf(A, who.ada.id)).company;
  await d.dir.setGovernance(A, who.ada.id, withSetting(cur, BREACH_SETTING, v, { by: "test", byId: who.ada.id }, d.now()), d.now(), { at: d.now(), actor: "test", action: "governance.set", target: BREACH_SETTING, cat: "Access", space: "ws", ip: "test", tenantId: A }); };
const duties = (by: Name, ...xs: string[]) => admin.query("update public.memberships set duties = $3 where tenant_id = $1 and user_id = $2", [A, who[by].id, xs]);

/* what the database holds, read as its owner */
const stored = async (id: string, tenant = A) => (await rows<{ data: Record<string, unknown>; version: number }>("select data, version from public.ws_records where tenant_id = $1 and kind = 'incident' and id = $2", [tenant, id]))[0];
const family = async (id: string) => (await rows<{ id: string; kind: string; data: Record<string, unknown> }>("select id, kind, data from public.ws_records where tenant_id = $1 and kind <> 'incident' and data ->> 'incidentId' = $2 order by length(id), id", [A, id]));
const eventsOf = async (id: string) => (await family(id)).filter((x) => x.kind === "incident-event").map((x) => x.data as { code: string; at: number; byId: string; text: string });
const auditOf = async (id: string) => (await rows<{ action: string }>("select action from public.audit_log where tenant_id = $1 and record_kind = 'incident' and record_id = $2 order by seq", [A, id])).map((x) => x.action);
/** All there is of an incident: for "nothing changed". */
const whole = async (id: string) => JSON.stringify([await stored(id), await family(id), await auditOf(id), await rows("select id, status from public.approvals where tenant_id = $1 and subject_ref = $2 order by created_ms, id", [A, id])]);
/** The entries are numbered 1, 2, 3, ... and each has its audit entry (".applied" is the four-eyes engine's own, foureyes.ts). */
const inOrder = async (id: string) => { const xs = (await family(id)).filter((x) => x.kind === "incident-event"); expect(xs.map((x) => x.id)).toEqual(xs.map((_, i) => `${id}.e${i + 1}`)); expect((await auditOf(id)).filter((a) => a.startsWith("incident.") && !a.endsWith(".applied"))).toEqual(xs.map((x) => `incident.${x.data.code}`)); };
const put = (tenant: string, kind: string, id: string, data: object, at = NOW) => admin.query("insert into public.ws_records (tenant_id, kind, id, data, version, created_ms, updated_ms) values ($1, $2, $3, $4, 1, $5, $5)", [tenant, kind, id, JSON.stringify({ id, ...data }), at]);
/** A row as release 0.9.0 writes it. */
const clock = (startedAt: number, more: object = {}) => ({ summary: "A laptop was lost on a train", startedAt, started: "1 Jan 2027", startedBy: "Rosa Owner", startedById: who.rosa.id, deadline: startedAt + 48 * HOUR, ...more });
const actorOf = (k: Name): Actor => ({ id: who[k].id, name: k, role: who[k].role, tenantId: k === "cara" ? B : A, ip: "198.51.100.7" });
const system = (): Actor => ({ id: "", name: "System", role: "system", tenantId: A, ip: "system" });

describe.runIf(!!URL_)("incidents on Postgres", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: URL_ }); await admin.connect();
    await admin.query("drop schema if exists public cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;");
    await admin.query(readFileSync(path.join(__dirname, "bootstrap.sql"), "utf8"));
    for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) await admin.query(readFileSync(path.join(MIGRATIONS, f), "utf8"));
    const pw = randomBytes(24).toString("base64url"); // a throwaway login for this run only
    await admin.query(`alter role selvara_app with login password '${pw}'`);
    const u = new URL(URL_!); u.username = "selvara_app"; u.password = pw; app = dbFromEnv(u.toString());
    auth = new MemoryAuth(); store = new MemoryStore(); store.hit = async () => 1; // the limits on requests a minute and emails an hour are not what is tested here
    d = { auth, store, dir: new PgDirectory(app), plat: new PgPlatform(app), sup: new PgSupport(app), ws: new PgWsStore(app, store), pstore: new PgPlatStore(app), files: new MemoryFileStore(), site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40),
      now: () => Date.now(), mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } } as Deps;
    [A, B] = (await rows<{ id: string }>("insert into public.tenants (id, ref, name, created_ms) values (gen_random_uuid(), 'north', 'North Test', $1), (gen_random_uuid(), 'contoso', 'Contoso Test', $1) returning id", [NOW])).map((x) => x.id);
    for (const [k, person, role] of [...PEOPLE, ["cara", "Cara Admin", "admin"]] as [Name, string, string][]) {
      const email = `${k}@${k === "cara" ? "contoso" : "north"}.example.test`; const id = await auth.createUser(email, PW, person); await auth.confirmUser(id); await store.insertProfile({ id, email, person, status: "Active", requestedAt: NOW });
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, email]); await admin.query("insert into public.profiles (id, email, person, status, requested_ms) values ($1, $2, $3, 'Active', $4)", [id, email, person, NOW]);
      await admin.query("insert into public.memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, $3, 'Active', $4)", [k === "cara" ? B : A, id, role, NOW]);
      const st = (await call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string }; const v = await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await totpAt(auth.secretOf(email)!, Date.now()) });
      expect(`${k} ${v.status} ${error(v)}`).toBe(`${k} 200 `); who[k] = { id, email, role, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
    }
    await setting("admin"); // the tests that need another way to decide a breach choose it themselves
  }, 120_000);
  afterAll(async () => { await app?.close(); await admin?.end(); });

  describe("two people at the same moment", () => {
    it("with the same copy on their screens: one change is stored whole, the other is refused (409) and leaves nothing", async () => {
      const id = await triaged(); await did("ada", id, "details", { type: "Other" }); await did("ada", id, "lead", { memberId: who.rosa.id }); const v = (await view("ada", id))._v; const before = await eventsOf(id);
      // High also makes the customer notice due, which the personal data question only made wait: the incident and its notice change together
      const two = await Promise.all([op("ada", id, "details", { severity: "High" }, v), op("omar", id, "details", { severity: "Low", title: "Omar's own title" }, v)]);
      expect(two.map((r) => r.status).sort()).toEqual([200, 409]); expect(error(two.find((r) => r.status === 409)!)).toMatch(/Someone changed this record|changed/i);
      const row = await stored(id); expect(row.version).toBe(v + 1); const added = (await eventsOf(id)).slice(before.length);
      if (two[0].status === 200) { expect(row.data).toMatchObject({ severity: "High", title: SECRET }); expect(added.map((e) => [e.code, e.byId])).toEqual([["severity.changed", who.ada.id], ["notice.changed", who.ada.id]]); }
      else { expect(row.data).toMatchObject({ severity: "Low", title: "Omar's own title" }); expect(added.map((e) => [e.code, e.byId])).toEqual([["details.changed", who.omar.id], ["severity.changed", who.omar.id]]); }
      expect((await family(id)).filter((x) => x.kind === "incident-notice").map((x) => x.data.status)).toEqual([two[0].status === 200 ? "Due" : "Waiting for decision"]);
      await inOrder(id);
    });
    it("the same step twice: it is taken once, and its notices are made once", async () => {
      for (let i = 0; i < 3; i++) {
        const id = await report(); const two = await Promise.all([op("ada", id, "move", { to: "Triage" }), op("ben", id, "move", { to: "Triage" })]); // neither says which copy it holds: the second waits, and then the step is not there any more
        expect(two.map((r) => r.status).sort()).toEqual([200, 403]); expect((await eventsOf(id)).map((e) => e.code)).toEqual(["reported", "status.changed", "notice.added", "assessment.opened"]);
        expect((await family(id)).filter((x) => x.kind === "incident-notice").map((x) => x.id)).toEqual([`${id}.n1`]); await inOrder(id);
      }
    });
    it("a report with personal data is stored with its deadlines in one go, and two people who start its triage at once add none twice", async () => {
      const id = await report("eve", { personalData: "yes" }); const notices = async () => (await family(id)).filter((x) => x.kind === "incident-notice"); const at = (await stored(id)).data as { awareAt: number }; expect(await stored(id)).toMatchObject({ data: { status: "Reported", nextDueAt: at.awareAt + 48 * HOUR } });
      expect((await notices()).map((x) => [x.id, x.data.ruleId, x.data.status, x.data.dueAt])).toEqual([[`${id}.n1`, "NR-0", "Waiting for decision", at.awareAt + 48 * HOUR]]); expect((await eventsOf(id)).map((e) => e.code)).toEqual(["reported", "notice.added"]);
      const two = await Promise.all([op("ada", id, "move", { to: "Triage" }), op("ben", id, "move", { to: "Triage" })]); expect(two.map((r) => r.status).sort()).toEqual([200, 403]); expect(await notices()).toHaveLength(1); await inOrder(id);
    });
    it("two decisions at once: both are kept, in order, and the later one replaces the earlier", async () => {
      const id = await investigated(); const two = await Promise.all([op("ben", id, "decide", { outcome: BREACH, reasons: REASONS }), op("cleo", id, "decide", { outcome: NONE, reasons: REASONS })]); expect(two.map((r) => `${r.status} ${error(r)}`)).toEqual(["200 ", "200 "]);
      const ds = (await family(id)).filter((x) => x.kind === "incident-decision").map((x) => x.data); expect(ds.map((x) => [x.id, x.supersedes ?? null])).toEqual([[`${id}.d1`, null], [`${id}.d2`, `${id}.d1`]]); await inOrder(id);
      // with the copy of the other on the screen, the second is refused instead
      const other = await investigated(); const v = (await view("ben", other))._v; const r = await Promise.all([op("ben", other, "decide", { outcome: BREACH, reasons: REASONS }, v), op("cleo", other, "decide", { outcome: NONE, reasons: REASONS }, v)]);
      expect(r.map((x) => x.status).sort()).toEqual([200, 409]); expect((await family(other)).filter((x) => x.kind === "incident-decision")).toHaveLength(1);
    });
    it("twelve notes at once: each has its own number, and none is lost", async () => {
      const id = await report(); const r = await Promise.all(Array.from({ length: 12 }, (_, i) => op((["ada", "ben", "rosa"] as const)[i % 3], id, "note", { text: `Note ${i}` }))); expect(r.map((x) => `${x.status} ${error(x)}`)).toEqual(Array(12).fill("200 "));
      expect((await eventsOf(id)).slice(1).map((e) => e.text).sort()).toEqual(Array.from({ length: 12 }, (_, i) => `Note ${i}`).sort()); expect((await stored(id)).version).toBe(13); await inOrder(id);
    });
    it("two merges into each other: one is done, the other refused, and neither waits for ever", async () => {
      for (let i = 0; i < 3; i++) {
        const a = await report("ana"), b = await report("ana"); for (const k of [a, b]) expect((await op("ada", k, "move", { to: "Triage" })).status).toBe(200); const why = "The same laptop was reported twice."; const r = await Promise.all([op("ada", a, "merge", { into: b, why }), op("ben", b, "merge", { into: a, why })]); expect(r.filter((x) => x.status === 200), r.map(error).join("; ")).toHaveLength(1);
        const [x, y] = [(await stored(a)).data, (await stored(b)).data]; expect([x.status, y.status].sort()).toEqual(["Merged", "Triage"]); expect(x.status === "Merged" ? x.mergedInto : y.mergedInto).toBe(x.status === "Merged" ? b : a); await inOrder(a); await inOrder(b);
      }
    });
    it("a change that fails late leaves nothing: no state, no notice, no entry, no audit entry, no message", async () => {
      const id = await report(); await put(A, "incident-event", `${id}.e3`, { incidentId: id, at: NOW, code: "note", text: "A number somebody else took" }); // the third entry of the move finds its number taken, after the notice and two entries were written
      await admin.query("insert into public.ws_records (tenant_id, kind, id, data, version, created_ms, updated_ms) values ($1, 'incident-event', $2, '{}', 1, $3, $3)", [A, `${id}.e5`, NOW]); const was = await whole(id); const told = store.notices.length, sent = outbox.length;
      const r = await op("ada", id, "move", { to: "Triage" }); expect(r.status).toBe(409); expect(await whole(id)).toBe(was); expect(store.notices).toHaveLength(told); expect(outbox).toHaveLength(sent);
    });
    it("the limit of 20 waiting reports holds when many arrive together", async () => {
      for (let i = 0; i < 18; i++) await report("bill"); const many = await Promise.all(Array.from({ length: 6 }, () => call("POST", "ws/incident-reports", { title: "One more", description: "Something else went wrong." }, who.bill.cookie)));
      expect(many.map((r) => r.status).sort()).toEqual([200, 200, 403, 403, 403, 403]); expect((await rows("select id from public.ws_records where tenant_id = $1 and kind = 'incident' and data ->> 'reporterId' = $2", [A, who.bill.id]))).toHaveLength(20);
      await admin.query("update public.ws_records set data = data || '{\"status\":\"Not an incident\"}', version = version + 1 where tenant_id = $1 and kind = 'incident' and data ->> 'reporterId' = $2", [A, who.bill.id]);
    });
  });

  describe("reminders", () => {
    it("two sweeps at once, and people opening the page meanwhile, stamp and tell each reminder once", async () => {
      await sweepIncidents(d, system()); // what the other tests left
      const late = await investigated("rosa", { noticedAt: d.now() - 50 * HOUR }); // its 48 hours are over
      const half = await investigated("omar", { noticedAt: d.now() - 25 * HOUR }); // more than half of them are gone
      await admin.query("update public.ws_records set data = data || jsonb_build_object('notified', '{}'::jsonb), version = version + 1 where tenant_id = $1 and kind = 'incident-notice' and data ->> 'incidentId' = any($2)", [A, [late, half]]);
      const waits = await report(); await admin.query("update public.ws_records set data = data || jsonb_build_object('reportedAt', $3::bigint), version = version + 1 where tenant_id = $1 and id = $2", [A, waits, NOW - 2 * DAY]);
      const was = { late: (await eventsOf(late)).filter((e) => e.code === "notice.reminder").length, half: (await eventsOf(half)).filter((e) => e.code === "notice.reminder").length }; store.notices.length = 0; outbox.length = 0;
      await Promise.all([sweepIncidents(d, system()), sweepIncidents(d, system()), get("ada", `ws/incidents/${late}`), get("rosa", "ws/data/incidents"), get("omar", "ws/data/actionable")]);
      const again = await sweepIncidents(d, system()); expect(again).toEqual({ changed: 0, more: false, failed: 0 });
      const entries = async (id: string, code: string) => (await eventsOf(id)).filter((e) => e.code === code); expect(await entries(late, "notice.reminder")).toHaveLength(was.late + 1); expect(await entries(half, "notice.reminder")).toHaveLength(was.half + 1); expect(await entries(waits, "triage.waiting")).toHaveLength(1);
      for (const [id, stamp] of [[late, "overdue"], [half, "half"]] as const) { const n = (await family(id)).find((x) => x.kind === "incident-notice")!.data as { notified: Record<string, number> }; expect(Object.keys(n.notified)).toEqual([stamp]); expect((await auditOf(id)).filter((a) => a === "incident.notice.reminder")).toHaveLength(was[id === late ? "late" : "half"] + 1); await inOrder(id); }
      const told = (k: Name, id: string) => store.notices.filter((n) => n.userId === who[k].id && new RegExp(`\\b${id}\\b`).test(n.text)).length; const mails = (k: Name, id: string) => outbox.filter((m) => m.to === who[k].email && new RegExp(`\\b${id}\\b`).test(`${m.subject} ${m.text}`)).length; // on its own, or in the one email that lists several
      for (const id of [late, half, waits]) { for (const k of ["ada", "ben", "cleo", "rosa", "omar"] as const) expect([k, id, told(k, id), mails(k, id)]).toEqual([k, id, 1, 1]); for (const k of ["ana", "eve", "bill", "aud", "ven", "vis"] as const) expect([k, told(k, id), mails(k, id)]).toEqual([k, 0, 0]); }
    });
    it("a deadline's reminder leaves the report's own row alone, is not given again that day, and whoever has the report open starts its triage", async () => {
      const id = await report("eve", { personalData: "yes", noticedAt: d.now() - 50 * HOUR }); await admin.query("update public.ws_records set data = data || jsonb_build_object('reportedAt', $3::bigint), version = version + 1 where tenant_id = $1 and id = $2", [A, id, NOW - 2 * DAY]);
      const was = await stored(id); store.notices.length = 0; await sweepIncidents(d, system()); expect(await stored(id)).toEqual(was); expect((await eventsOf(id)).filter((e) => /reminder|waiting/.test(e.code)).map((e) => e.code)).toEqual(["notice.reminder"]); expect(store.notices.filter((n) => n.userId === who.rosa.id && n.text.startsWith(`${id}:`))).toHaveLength(1);
      expect(await sweepIncidents(d, system())).toEqual({ changed: 0, more: false, failed: 0 }); const r = await op("ada", id, "move", { to: "Triage" }, was.version); expect(`${r.status} ${error(r)}`).toBe("200 "); await inOrder(id);
    });
    it("a sweep while somebody writes: the change and the reminder are both there, once", async () => {
      for (let i = 0; i < 3; i++) {
        const id = await investigated("rosa", { noticedAt: d.now() - 50 * HOUR }); const before = (await eventsOf(id)).length; const had = (await eventsOf(id)).filter((e) => e.code === "notice.reminder").length;
        const [n] = await Promise.all([op("ben", id, "note", { text: "Written at the same moment" }), sweepIncidents(d, system())]); expect(`${n.status} ${error(n)}`).toBe("200 "); await sweepIncidents(d, system());
        const now = await eventsOf(id); expect(now.filter((e) => e.code === "notice.reminder")).toHaveLength(1); expect(now.filter((e) => e.code === "note")).toHaveLength(1); expect(now).toHaveLength(before + 1 + (1 - had)); await inOrder(id);
      }
    });
  });

  describe("who sees what, as the database answers it", () => {
    it("the list, its counts, the export, links and My Work say what the page says, for every role", async () => {
      await sweepIncidents(d, system()); await put(A, "risk", "R-1", { title: "Synthetic risk" });
      // beside what the other tests left: open to managers, restricted, restricted with each kind of person on it, merged, and rows of 0.9.0
      const link = async (id: string) => { await did("ada", id, "attach", { kind: "risk", id: "R-1" }); return id; }; const R = { restricted: true };
      await link(await investigated("ana")); const hidden = await link(await investigated("ada", { ...R, title: "Zebra matter" })); const led = await link(await investigated("eve", R)); const owned = await link(await investigated("omar", R));
      const named = await link(await investigated("ada", R)); await did("ada", named, "people", { add: [who.ana.id, who.bill.id, who.rosa.id] }); await did("ada", await investigated("rosa", { noticedAt: d.now() - 30 * HOUR }), "people", { add: [who.eve.id, who.bill.id] });
      await put(A, "incident", "INC-9001", clock(NOW - 10 * HOUR)); await put(A, "incident", "INC-9002", clock(NOW - 30 * HOUR)); await put(A, "incident", "INC-9003", clock(NOW - 300 * HOUR, { closedAt: NOW - 290 * HOUR, closedBy: "Rosa Owner", outcome: "It was found" })); await put(A, "incident", "INC-9004", { ...clock(NOW), restricted: "true" });
      await put(A, "incident", "INC-9005", { status: "Triage", title: "A list that is no list", restricted: true, leadId: null, accessIds: who.rosa.id, reportedAt: NOW, awareAt: NOW }); // names nobody: a text that looks like an id is not a list of people
      await sweepIncidents(d, system()); const all = (await rows<{ id: string; data: Record<string, unknown> }>("select id, data from public.ws_records where tenant_id = $1 and kind = 'incident' and deleted_ms is null", [A])); expect(all.length).toBeGreaterThan(30);
      const sorted = (xs: Iterable<string>) => [...xs].sort(); let some = 0;
      for (const k of NAMES) {
        const p = { id: who[k].id, role: who[k].role }; const mine = all.filter((x) => seesIncident(p, asIncident(x.data))); const ids = sorted(mine.map((x) => x.id)); const xs = mine.map((x) => asIncident(x.data)); some += ids.length ? 1 : 0;
        // the page of each incident: the record, the reporter's own receipt, or nothing
        for (const x of all) { const r = await get(k, `ws/incidents/${x.id}`); const kind = r.status === 200 ? (r.body as IncidentAnswer).kind : r.status; expect(`${k} ${x.id} ${kind}`).toBe(`${k} ${x.id} ${ids.includes(x.id) ? "record" : !["aud", "ven", "vis"].includes(k) && asIncident(x.data).reporterId === p.id ? "receipt" : 404}`); }
        // the same rule as SQL: the rows, and every count
        const scope = incidentScope(p); const now = d.now();
        if (scope) {
          const got = await d.ws.tx(actorOf(k), now, async (t) => ({ found: (await t.find("incident", scope as Where)).map((r) => r.id), n: await t.count("incident", scope as Where), by: await t.countBy("incident", scope as Where, "status"),
            tabs: (await t.countMany("incident", scope as Where, Object.fromEntries(INCIDENT_TABS.map((tab) => [tab, tabWhere(tab, now) as Where])))).counts, kpis: (await t.countMany("incident", scope as Where, kpiWheres(now) as Record<string, Where>)).counts }), { readOnly: true });
          expect(sorted(got.found), k).toEqual(ids); expect(got.n).toBe(ids.length); expect(got.by.reduce((n, g) => n + g.n, 0)).toBe(ids.length); for (const g of got.by) expect([k, g.value, g.n]).toEqual([k, g.value, xs.filter((x) => x.status === g.value).length]);
          expect(got.tabs).toEqual(Object.fromEntries(INCIDENT_TABS.map((tab) => [tab, xs.filter((x) => inTab(x, tab, now)).length]))); expect(got.kpis).toEqual(incidentKpis(xs, now));
        } else expect(ids).toEqual([]);
        // the list and the export: the module's people only
        const opens = ["ada", "ben", "cleo", "rosa", "omar"].includes(k); const list = await get(k, "ws/query/incidents?limit=200"); const exp = await call("POST", "ws/exports/incidents", { stepUp: await mintStepUp(d, who[k].cookie, "export:incidents") }, who[k].cookie);
        expect([k, list.status, exp.status]).toEqual([k, opens ? 200 : 403, opens ? 200 : 403]);
        if (opens) {
          const b = list.body as { rows: { id: string }[]; total: number; kpis: Record<string, number>; tabs: Record<string, number> }; expect(sorted(b.rows.map((r) => r.id))).toEqual(ids); expect(b.total).toBe(ids.length); expect(b.kpis).toMatchObject(incidentKpis(xs, now)); expect(b.tabs).toMatchObject({ Open: xs.filter((x) => inTab(x, "Open", now)).length });
          expect(sorted(new Set(new TextDecoder().decode(exp.bytes).match(/INC-\d+/g) ?? []))).toEqual(ids); const q = (await get(k, "ws/query/incidents?q=zebra")).body as { rows: { id: string }[]; matched: number }; expect([q.rows.map((r) => r.id), q.matched]).toEqual(ids.includes(hidden) ? [[hidden], 1] : [[], 0]);
          expect(((await get(k, "ws/data/incidents")).body as { counts: Record<string, number> }).counts).toEqual(incidentKpis(xs, now));
        }
        // links on another record, and My Work
        const linked = await get(k, "ws/incidents/linked/risk/R-1"); if (linked.status === 200) expect(sorted((linked.body as LinkedAnswer).incidents.map((i) => i.id)), k).toEqual(ids.filter((id) => (all.find((x) => x.id === id)!.data.links as unknown[] | undefined)?.length)); else expect(linked.status).toBe(403);
        const work = await get(k, "ws/data/actionable"); if (work.status === 200) { const w = work.body as Record<string, unknown>; const text = JSON.stringify({ ...w, incidentReports: [] }); for (const id of text.match(/INC-\d+/g) ?? []) expect([k, ids.includes(id) ? id : `${id} is in My Work`]).toEqual([k, id]); }
      }
      expect(some).toBeGreaterThan(6); for (const id of [hidden, led, owned, named]) expect((await get("vis", `ws/incidents/${id}`)).status).toBe(404);
    }, 110_000);
    it("a restricted one is in no list, count, export, link, Activity or task of a Process Owner who is not on it, and comes and goes with their name", async () => {
      const id = await reviewed("ada", { restricted: true, title: "Quokka matter" }); await did("ada", id, "attach", { kind: "risk", id: "R-1" }); await did("ada", id, "close", { kind: "Resolved", text: "All of it was put right." });
      const places = async (k: Name) => { const exp = await call("POST", "ws/exports/incidents", { stepUp: await mintStepUp(d, who[k].cookie, "export:incidents") }, who[k].cookie); expect(exp.status).toBe(200);
        const at: [string, string][] = [["list", "ws/query/incidents?limit=200"], ["module", "ws/data/incidents"], ["links", "ws/incidents/linked/risk/R-1"], ["work", "ws/data/actionable"], ["activity", `ws/activity/incident/${id}`]]; const out = [...(new TextDecoder().decode(exp.bytes).includes(id) ? ["export"] : [])];
        for (const [what, p] of at) { const r = await get(k, p); if (r.status === 200 && JSON.stringify(r.body).includes(id)) out.push(what); } return out.sort(); };
      expect(await places("rosa")).toEqual([]); expect(await places("cleo")).toEqual(["activity", "export", "links", "list", "module", "work"]);
      const q = (await view("ada", id)).requests[0].id; expect((await vote("rosa", q, "approve")).status).toBe(404); await vote("ada", q, "withdraw"); await did("ada", id, "people", { add: [who.rosa.id] }); await did("ada", id, "close", { kind: "Resolved", text: "All of it was put right." });
      expect(await places("rosa")).toEqual(["activity", "export", "links", "list", "module", "work"]); await vote("ada", (await view("ada", id)).requests[0].id, "withdraw"); await did("ada", id, "people", { remove: [who.rosa.id] }); expect(await places("rosa")).toEqual([]);
    });
  });

  describe("requests that a second person decides, in the approvals table", () => {
    const requestOf = async (id: string) => (await rows<{ id: string; kind: string; title: string; status: string; needs: number; approver_roles: string[]; forbid: string[]; payload: Record<string, unknown> }>("select * from public.approvals where tenant_id = $1 and subject_ref = $2 order by created_ms desc, id limit 1", [A, id]))[0];
    const votesOf = async (q: string) => (await rows<{ by_user: string }>("select by_user from public.approval_votes where approval_id = $1", [q])).map((x) => x.by_user);
    it("closing: the lead asks, two people approve at once, one of them closes it; the lead and the requester never do", async () => {
      const id = await reviewed("rosa"); const { requestId } = await did("ada", id, "close", { kind: "Resolved", text: "All of it was put right." }); const q = await requestOf(id); expect(q).toMatchObject({ id: requestId, kind: "incident.close", title: `Close ${id}`, status: "Pending", needs: 1, approver_roles: ["admin", "owner"], forbid: [who.rosa.id] });
      for (const k of ["ada", "rosa"] as const) expect((await vote(k, requestId, "approve")).status, k).toBe(403); expect((await vote("ana", requestId, "approve")).status).toBeGreaterThanOrEqual(403);
      // the database refuses them too, whatever the server asks for
      for (const k of ["ada", "rosa"] as const) await expect(app.tx({ tenantId: A, userId: who[k].id }, (t) => t.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Agreed by myself alone')", [requestId, who[k].id, NOW]))).rejects.toMatchObject({ code: "42501" });
      const frozen = await op("ada", id, "note", { text: "One more thing" }); expect(frozen.status).toBe(403); expect(error(frozen)).toMatch(/waiting for a decision/); const before = (await eventsOf(id)).length;
      const two = await Promise.all([vote("omar", requestId, "approve"), vote("ben", requestId, "approve")]); expect(two.filter((r) => r.status === 200), two.map(error).join("; ")).toHaveLength(1); const by = two[0].status === 200 ? who.omar.id : who.ben.id;
      expect(await votesOf(requestId)).toEqual([by]); expect((await requestOf(id)).status).toBe("Approved"); expect((await stored(id)).data).toMatchObject({ status: "Closed", closedById: by, outcomeKind: "Resolved", outcomeText: "All of it was put right.", summary: id, startedBy: "", nextDueAt: null, needsDecision: false }); expect((await eventsOf(id)).slice(before).map((e) => e.code)).toEqual(["closed"]); await inOrder(id);
    });
    it("approving and withdrawing at once: one of them counts", async () => {
      for (let i = 0; i < 3; i++) {
        const id = await reviewed("rosa"); const { requestId } = await did("ada", id, "close", { kind: "Resolved", text: "All of it was put right." }); const r = await Promise.all([vote("omar", requestId, "approve"), vote("ada", requestId, "withdraw")]); expect(r.filter((x) => x.status === 200), r.map(error).join("; ")).toHaveLength(1);
        const closed = r[0].status === 200; expect([(await stored(id)).data.status, (await requestOf(id)).status]).toEqual(closed ? ["Closed", "Approved"] : ["In review", "Withdrawn"]); expect((await eventsOf(id)).at(-1)!.code).toBe(closed ? "closed" : "close.ended"); await inOrder(id);
      }
    });
    it("a former lead never approves closing, on the page, in the table or when they became it after the request was made", async () => {
      const id = await reviewed("omar"); await did("ada", id, "lead", { memberId: who.rosa.id }); const { requestId } = await did("ada", id, "close", { kind: "Resolved", text: "All of it was put right." }); expect((await requestOf(id)).forbid.sort()).toEqual([who.omar.id, who.rosa.id].sort());
      const r = await vote("omar", requestId, "approve"); expect(`${r.status} ${error(r)}`).toMatch(/^403 .*(led this incident|Segregation)/); await expect(app.tx({ tenantId: A, userId: who.omar.id }, (t) => t.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, 'Agreed by a former lead')", [requestId, who.omar.id, NOW]))).rejects.toMatchObject({ code: "42501" });
      expect((await vote("ben", requestId, "approve")).status).toBe(200); expect((await stored(id)).data).toMatchObject({ status: "Closed", leadId: who.rosa.id, ledIds: [who.omar.id, who.rosa.id] });
    });
    it("a breach decided by two: a proposal until a second Company Admin confirms it with reasons of their own, once", async () => {
      await setting("two"); await duties("ana", "privacy_officer");
      try {
        const id = await investigated("rosa", { restricted: true }); expect((await view("ana", id)).path).toBe(`/ws/work/${id}`); // named by her duty when the assessment opened
        const no = await op("ben", id, "decide", { outcome: BREACH, reasons: REASONS }); expect(no.status).toBe(403); const first = await did("ana", id, "decide", { outcome: BREACH, reasons: REASONS }); expect(first.status).toBe("Waiting"); const q = await requestOf(id);
        expect(q).toMatchObject({ kind: "incident.breach", status: "Pending", approver_roles: ["admin"], payload: { deciderId: who.ana.id, as: "privacy_officer", setting: "two", outcome: BREACH } }); expect(q.title).not.toContain("Payroll"); expect(q.forbid.sort()).toEqual([who.ana.id, who.rosa.id].sort());
        expect((await family(id)).filter((x) => x.kind === "incident-decision")).toEqual([]); expect((await stored(id)).data.needsDecision).toBe(true); for (const k of ["ana", "rosa", "omar"] as const) expect([k, (await vote(k, q.id, "approve")).status >= 403]).toEqual([k, true]);
        const two = await Promise.all([vote("ben", q.id, "approve", "Ben agrees with the officer"), vote("cleo", q.id, "approve", "Cleo agrees with the officer")]); expect(two.filter((r) => r.status === 200), two.map(error).join("; ")).toHaveLength(1); const [by, why] = two[0].status === 200 ? [who.ben.id, "Ben agrees with the officer"] : [who.cleo.id, "Cleo agrees with the officer"];
        const ds = (await family(id)).filter((x) => x.kind === "incident-decision").map((x) => x.data); expect(ds).toHaveLength(1); expect(ds[0]).toMatchObject({ id: `${id}.d1`, deciderId: who.ana.id, confirmedById: by, confirmedWhy: why, setting: "two", outcome: BREACH }); expect(await votesOf(q.id)).toEqual([by]);
        expect((await stored(id)).data.needsDecision).toBe(false); expect((await family(id)).filter((x) => x.kind === "incident-notice").map((x) => [x.data.recipient, x.data.status]).sort()).toEqual([["authority", "Due"], ["customers", "Not needed"]]); await inOrder(id);
        // refused: nothing is decided, and it is asked again
        const other = await investigated("rosa"); await did("ana", other, "decide", { outcome: NONE, reasons: REASONS }); expect((await vote("ben", (await requestOf(other)).id, "reject", "The reasons are too thin")).status).toBe(200); expect((await requestOf(other)).status).toBe("Rejected");
        expect((await family(other)).filter((x) => x.kind === "incident-decision")).toEqual([]); expect((await did("ana", other, "decide", { outcome: NONE, reasons: REASONS })).status).toBe("Waiting");
      } finally { await setting("admin"); await duties("ana"); }
    });
    it("the audit chain of the company is whole after all of it", async () => { expect((await rows("select public.audit_verify($1) as bad", [A]))[0].bad).toBeNull(); });
  });

  it("another company sees nothing of it: not by the routes, the store or its own SQL", async () => {
    const id = await investigated("rosa"); await put(B, "incident", "INC-1", clock(NOW)); expect(await view("cara", "INC-1")).toMatchObject({ title: "A laptop was lost on a train" }); // her own INC-1, not company A's
    const miss = await get("cara", `ws/incidents/${id}`); const none = await get("cara", "ws/incidents/INC-77777"); expect([miss.status, miss.body]).toEqual([404, none.body]);
    for (const [name, b] of [["note", { text: "Hello" }], ["move", { to: "Contained", note: "It was contained." }], ["decide", { outcome: NONE, reasons: REASONS }]] as const) expect([name, (await op("cara", id, name, b)).status]).toEqual([name, 404]);
    expect(((await get("cara", "ws/query/incidents")).body as { rows: { id: string }[]; total: number })).toMatchObject({ rows: [{ id: "INC-1" }], total: 1 }); expect(JSON.stringify((await get("cara", "ws/data/actionable")).body)).not.toContain(id); expect(((await get("cara", "ws/data/incidents")).body as { decisions: unknown[] }).decisions).toEqual([]);
    const asCara = <T,>(sql: string, args: unknown[] = []) => app.tx({ tenantId: B, userId: who.cara.id }, (t) => t.query(sql, args)) as Promise<T[]>;
    expect(await asCara("select id from ws_records where kind like 'incident%'")).toEqual([{ id: "INC-1" }]); expect(await asCara("select id from approvals")).toEqual([]); expect(await asCara("select seq from audit_log where tenant_id = $1", [A])).toEqual([]);
    expect(await asCara("update ws_records set data = '{}', version = version + 1 where id = $1 returning id", [id])).toEqual([]); await expect(asCara("insert into ws_records (tenant_id, kind, id, data, created_ms, updated_ms) values ($1, 'incident', 'INC-70000', '{}', 1, 1)", [A])).rejects.toMatchObject({ code: "42501" });
    const sent = store.notices.length; await sweepIncidents(d, { ...system(), tenantId: B }); expect(store.notices.slice(sent).every((n) => n.userId === who.cara.id)).toBe(true);
  });

  describe("rows of release 0.9.0", () => {
    it("an open one is listed, opened and reminded; its first change stores the new form with the clock's customer notice, once", async () => {
      const id = "INC-9101"; await put(A, "incident", id, clock(NOW - 10 * HOUR)); const v = await view("rosa", id); expect(v).toMatchObject({ title: "A laptop was lost on a train", status: "Investigating", reporter: "Rosa Owner", personalData: "unknown", awareAt: NOW - 10 * HOUR, leadId: null });
      expect(v.notices).toMatchObject([{ recipient: "customers", dueAt: NOW + 38 * HOUR }]); expect(isOldRow((await stored(id)).data)).toBe(true); expect(await family(id)).toEqual([]); // reading it changes nothing
      const two = await Promise.all([op("rosa", id, "details", { severity: "Medium" }), op("omar", id, "details", { type: "Lost or stolen device" })]); expect(two.map((r) => `${r.status} ${error(r)}`)).toEqual(["200 ", "200 "]); // both first changes, one after the other
      const row = (await stored(id)).data; expect(isOldRow(row)).toBe(false); expect(asIncident(row)).toMatchObject({ status: "Investigating", severity: "Medium", type: "Lost or stolen device", legacy: true, legacyDeadline: NOW + 38 * HOUR, nextDueAt: NOW + 38 * HOUR, needsDecision: true });
      const ns = (await family(id)).filter((x) => x.kind === "incident-notice"); expect(ns.filter((n) => n.data.recipient === "customers" && n.data.dueAt === NOW + 38 * HOUR)).toHaveLength(1); expect((await eventsOf(id)).filter((e) => e.code === "assessment.opened")).toHaveLength(1); await inOrder(id);
    });
    it("one that runs on its old clock gets its reminder from two sweeps at once, once", async () => {
      const id = "INC-9102"; await put(A, "incident", id, clock(NOW - 49 * HOUR)); await Promise.all([sweepIncidents(d, system()), sweepIncidents(d, system())]); await sweepIncidents(d, system());
      expect((await eventsOf(id)).filter((e) => e.code === "notice.reminder")).toHaveLength(1); expect((await family(id)).filter((x) => x.kind === "incident-notice").map((x) => Object.keys(x.data.notified as object))).toEqual([["overdue"]]); await inOrder(id);
    });
    it("a closed one is shown as it was closed, by one person, and never changes; a closing time that 0.9.0 writes into a new record does not close it", async () => {
      const id = "INC-9103"; await put(A, "incident", id, clock(NOW - 300 * HOUR, { closedAt: NOW - 290 * HOUR, closedBy: "Rosa Owner", outcome: "It was found at the office" })); const v = await view("ada", id);
      expect(v).toMatchObject({ status: "Closed", closedAt: NOW - 290 * HOUR, closedBy: "Rosa Owner", outcome: "It was found at the office", personalDataText: "Not recorded", decisions: [], notices: [] }); expect(v.legacyText).toMatch(/One person closed it/); const was = await whole(id); expect((await op("ada", id, "note", { text: "Something new" })).status).toBe(403); expect(await whole(id)).toBe(was);
      const now = await investigated("rosa"); await admin.query("update public.ws_records set data = data || jsonb_build_object('closedAt', $3::bigint, 'closedBy', 'Rosa Owner', 'outcome', 'Closed by the old version'), version = version + 1 where tenant_id = $1 and id = $2", [A, now, NOW]);
      expect(await view("ada", now)).toMatchObject({ status: "Investigating", closedAt: null, outcome: "" }); expect(((await get("ada", `ws/query/incidents?tab=Open&q=${now}`)).body as { matched: number }).matched).toBe(1); await did("ada", now, "note", { text: "Still open here" }); expect((await stored(now)).data.closedAt).toBeNull();
    });
  });
});

describe.runIf(!URL_)("incidents on Postgres", () => {
  it.runIf(!!process.env.CI)("needs TEST_DATABASE_URL in CI", () => { throw new Error("TEST_DATABASE_URL is not set: the database tests did not run"); });
  it.skipIf(!!process.env.CI)("skipped: set TEST_DATABASE_URL to a throwaway Postgres to run them (CI does)", () => {});
});
