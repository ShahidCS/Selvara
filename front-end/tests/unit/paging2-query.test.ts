import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, PgWsStore, PAGE_DEFAULT, PAGE_MAX, WsRefused, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { WS_FIELDS } from "@/server/ws/fields";
import { QUERY_DATASETS, QUERY_PARAMS_MAX, QUERY_WORDS_MAX, readCursor, runQuery, signCursor, viewOf, type QueryAnswer } from "@/server/ws/query";
import type { Db, Tx } from "@/server/db";
import type { Deps } from "@/server/types";
import { EXPORT_DATASETS, applyExportFilter, type ExportFilter } from "@/lib/exportDatasets";
import { norm } from "@/lib/dataTable";
import { EVIDENCE_TYPES, ISSUE_SEVERITIES, ISSUE_STATES } from "@/lib/rulesWs";
import { rband, riskNormRows, riskOpen, sCur } from "@/lib/riskData";
import { totpAt } from "@/lib/totp";
import { INCIDENT_STATUSES, INCIDENT_TYPES, SEVERITIES, asIncident, isFinal, seesIncident } from "@/lib/incidents";
import { INCIDENT_TABS, incidentKpis, incidentRow, inTab, type IncidentRow } from "@/lib/incidentSteps";
import { acceptStored } from "./evidenceFixtures";

/* Paging phase 2: GET /api/ws/query/<dataset> (server/ws/query.ts), through `handle` as /api runs it, against the in-memory stand-ins.
   - Scope: the same people see the same records as on the module's data route (role, External Auditor's shared evidence without member
     ids, an employee's own grants), and the refusals (unknown list 404; another role 403; unknown names, values, tabs and sorts, repeated
     parameters and cursors that do not verify 400; the page size clamped).
   - Parity: for every wired dataset, every page walked from the route holds exactly the rows, in the same order and with the same content,
     that the browser's own definitions (lib/exportDatasets.ts, the tables' tabs, filters and search) select from the data route's answer, and
     the totals, tab counts and KPIs are the counts the screens compute.
   - Fuzz: a request's names never become field names (anything undeclared is refused), and its values reach the database only as
     parameters (the statements, from the real Postgres store over a recording connection, hold only the registry's own expressions).
   Synthetic people and records only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = ""; let calls = 0;
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); calls = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "q".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, query?: string): Promise<Res> {
  if (++calls % 400 === 0) clock += 61_000; // the read limit is per minute and person; a long walk moves the clock on
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
const ask = (dataset: string, q: Record<string, string> | string, cookie: string) => call("GET", `ws/query/${dataset}`, {}, cookie, typeof q === "string" ? q : new URLSearchParams(q).toString());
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
  return { id, name: person, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
type Person = Awaited<ReturnType<typeof member>>;
const body = <T,>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
/** Puts a record straight into the company's store (as the server wrote it), created at `at`. */
const put = (kind: string, id: string, data: Record<string, unknown>, at: number) => ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data, version: 1, created: at });

/* ---------- synthetic records with the shapes the server writes, and the odd values a long-lived company has ---------- */
let seed = 7;
const rnd = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const WORDS = ["Access", "review", "REVIEW", "Payroll", "vpn", "Firewall", "backup", "Quarterly", "encryption", "Vendor", "log", "Logging", "Change", "R-7", "privileged", "MFA"];
const text = (n: number) => Array.from({ length: n }, () => pick(WORDS)).join(" ");
const SYSTEMS = ["Payroll", "CRM", "VPN", "Wiki", "Cloud Console", "HR System"];
interface Cast { admin: Person; ana: Person; emp: Person; aud: Person; admin2: Person; own: Person }
async function cast(): Promise<Cast> {
  return { admin: await member("jordan@acme.example", "admin", "Jordan Avery"), ana: await member("ana@acme.example", "analyst", "Ana Silva"),
    emp: await member("eli@acme.example", "employee", "Eli Moss"), aud: await member("morgan@auditfirm.example", "auditor", "Morgan Blake"),
    admin2: await member("riley@acme.example", "admin", "Riley Chen"), own: await member("omar@acme.example", "owner", "Omar Haddad") };
}
/** About 140 of each wired kind, with ties on the created time (three records per millisecond). */
function fill(c: Cast, n = 140) {
  seed = 7; const base = clock - 30 * DAY; const at = (i: number) => base + Math.floor(i / 3) * 1_000;
  const owners = [c.admin, c.ana, { id: "00000000-0000-4000-8000-000000000099", name: "Former Member" }];
  for (let i = 0; i < n; i++) {
    const o = pick(owners); const due = pick([...Array.from({ length: 9 }, (_, k) => day(k * 5 - 20)), day(0), day(7), day(8), "", undefined]);
    put("issue", `R-${60 + i}`, { id: `R-${60 + i}`, title: text(3), sev: pick([...ISSUE_SEVERITIES, "Informational"]), status: pick([...ISSUE_STATES, "Reopened"]), owner: o.name, ownerId: o.id,
      ...(due === undefined ? {} : { dueDate: due }), createdBy: c.admin.name, createdById: c.admin.id, tasks: [], rootCause: text(4), corrective: "", linkedControls: [], linkedRisks: [] }, at(i));
    const rv = pick([{ status: "Accepted", by: c.admin.name, byId: c.admin.id }, { status: "Rejected", by: c.admin.name, byId: c.admin.id }, { status: "Pending review" }, {}]);
    put("evidence", `EV-${i}`, { id: `EV-${i}`, name: text(3), type: pick([...EVIDENCE_TYPES, null]), updated: day(-i % 20), by: o.name, byId: o.id, note: text(2), ver: 1, history: [], review: rv,
      attachments: i % 4 ? [] : [{ id: `f${i}`, name: "export.pdf", path: `${ACME}/EV-${i}/f${i}.pdf`, by: o.name, byId: o.id }] }, at(i));
    const l = 1 + Math.floor(rnd() * 5), im = 1 + Math.floor(rnd() * 5), rl = 1 + Math.floor(rnd() * 5), ri = 1 + Math.floor(rnd() * 5);
    const cur = pick(["set", "set", "random", "zero", "missing"]);
    const cl = cur === "set" ? Math.max(rl, l - 1) : cur === "random" ? 1 + Math.floor(rnd() * 5) : 0; const ci = cur === "set" ? Math.max(ri, im - 1) : cur === "random" ? 1 + Math.floor(rnd() * 5) : 0;
    put("risk", `RK-${String(i).padStart(2, "0")}`, { id: `RK-${String(i).padStart(2, "0")}`, title: text(3), ...(i % 5 ? { desc: text(5) } : {}), cat: pick(["Cyber", "Operational", "Compliance", "Third party"]),
      team: pick(["Security", "Operations", "Legal"]), jur: pick(["Global", "EU", "UK"]), register: "Information Security", owner: o.name, ownerId: o.id, l, i: im, rl, ri,
      ...(cur === "missing" ? {} : { cl, ci }), status: pick(["Open", "In review", "Accepted", "Closed"]), treat: "Mitigate", review: "Approved", linked: [], identified: day(-40), reviewed: day(-10), history: [], actions: [] }, at(i));
    const who = pick([c.admin, c.ana, c.emp, null, { id: "00000000-0000-4000-8000-000000000098", name: "Contractor Lee" }]);
    put("grant", `G-${i}`, { id: `G-${i}`, userId: who?.id ?? null, user: who?.name ?? pick(["Service account", "Build bot"]), system: pick(SYSTEMS), level: pick(["Read", "Write", "Admin"]),
      status: pick(["Active", "Active", "Revoked"]), granted: day(-50 + (i % 30)) }, at(i));
    const started = clock - Math.floor(rnd() * 20) * DAY; const lead = pick([c.admin, c.own, c.ana, null]); const status = pick(INCIDENT_STATUSES); const over = isFinal(status);
    put("incident", `INC-${i + 1}`, i % 7 === 0 // a row of release 0.9.0 and earlier has no state
      ? { id: `INC-${i + 1}`, summary: text(3), startedAt: started, started: day(0), startedBy: c.admin.name, startedById: c.admin.id, deadline: started + 2 * DAY, ...(i % 2 ? { closedAt: started + DAY, closedBy: c.admin.name, outcome: text(4) } : {}) }
      : { id: `INC-${i + 1}`, title: text(3), reportTitle: text(3), description: text(6), status, severity: pick([...SEVERITIES, null]), type: pick([...INCIDENT_TYPES, null]), reporterId: c.emp.id, reporter: c.emp.name, reportedAt: started, noticedAt: started, awareAt: started,
        leadId: lead?.id ?? null, lead: lead?.name ?? null, ledIds: [], restricted: rnd() < 0.3, accessIds: pick([[], [], [c.own.id], [c.emp.id, c.ana.id]]), personalData: pick(["yes", "no", "unknown"]), links: [], nextDueAt: over ? null : pick([null, clock - DAY, clock + DAY / 2, clock + 5 * DAY]), needsDecision: !over && rnd() < 0.4,
        closedAt: over ? clock - DAY : null, outcomeKind: status === "Closed" ? "Resolved" : null }, at(i));
  }
}

/* ---------- the browser's side: the data route's rows and the tables' own definitions ---------- */
const DATA_OF: Record<string, { route: string; ds: string; key: string }> = { issues: { route: "issues", ds: "issues", key: "issues" }, evidence: { route: "evidence", ds: "evidence", key: "evidence" },
  risks: { route: "risk", ds: "risks", key: "risks" }, access: { route: "access", ds: "access", key: "grants" } };
/** The Issues table has no search box today (nor its export): the dataset's search fields, matched as the shared table matches. */
const ISSUE_SEARCH = (i: Record<string, unknown>) => `${i.id} ${i.title} ${i.owner}`;
type Row = Record<string, unknown>;
/** Incidents have no other list: what the rules themselves (lib/incidents.ts seesIncident and asIncident) make of the stored rows. */
const incidentRows = (p: { id: string }, role: string) => [...ws.rows.values()].filter((r) => r.kind === "incident" && seesIncident({ id: p.id, role }, asIncident(r.data as Row))).map((r) => incidentRow(r.data as Row)).reverse() as unknown as Row[];
async function browserRows(dataset: string, p: Person): Promise<Row[]> {
  if (dataset === "incidents") return incidentRows(p, "admin");
  const res = await call("GET", `ws/data/${DATA_OF[dataset].route}`, {}, p.cookie); expect(res.status).toBe(200);
  return (res.body as Record<string, Row[]>)[DATA_OF[dataset].key]; // the answer as sent (the browser normalises risks in its own copy: browserView)
}
function browserView(dataset: string, rows: Row[], q: Record<string, string>, me: Person): Row[] {
  const ds = EXPORT_DATASETS[DATA_OF[dataset]?.ds ?? dataset]; const { tab, q: words, sort, ...filters } = q;
  const timed = dataset === "incidents" && !!tab; // the table's own tab asks the real clock; here the test's
  const f: ExportFilter = { tab: timed ? null : tab ?? null, filters }; if (timed) rows = rows.filter((r) => inTab(r as unknown as IncidentRow, tab, clock));
  const work = dataset === "risks" ? riskNormRows(structuredClone(rows)) : rows; const byId = new Map(rows.map((r) => [String(r.id), r]));
  let out = applyExportFilter(ds, work, f, { mine: (r) => r.ownerId === me.id }) as Row[];
  if (words) { const ws_ = norm(words).split(/\s+/).filter(Boolean); const hay = ds.search ?? ISSUE_SEARCH; out = out.filter((r) => { const h = norm(hay(r as never)); return ws_.every((w) => h.includes(w)); }); }
  out = out.map((r) => byId.get(String(r.id))!); // the rows as the data route sent them
  const order = QUERY_DATASETS[dataset].order; return sort && sort !== order ? [...out].reverse() : out;
}
/** Walks every page of a view; each page holds at most `limit` rows. */
async function walk(dataset: string, q: Record<string, string>, p: Person, limit = 13): Promise<{ rows: Row[]; first: QueryAnswer; pages: number }> {
  const rows: Row[] = []; let next: string | null = null; let first: QueryAnswer | null = null; let pages = 0;
  do {
    const res = await ask(dataset, { ...q, limit: String(limit), ...(next ? { cursor: next } : {}) }, p.cookie);
    expect(res.status, `${dataset} ${JSON.stringify(q)}: ${error(res)}`).toBe(200);
    const a = body<QueryAnswer>(res); first ??= a; pages++;
    expect(a.rows.length).toBeLessThanOrEqual(limit); expect(a.total).toBe(first.total); expect(a.matched).toBe(first.matched); // counts are the same on every page
    rows.push(...(a.rows as Row[])); next = a.next;
  } while (next && pages < 200);
  return { rows, first: first!, pages };
}
const ids = (rows: Row[]) => rows.map((r) => String(r.id));
const countIf = (rows: Row[], f: (r: Row) => boolean) => rows.filter(f).length;

describe("paging phase 2: GET ws/query/<dataset>", () => {
  it("parity: every view of the five wired lists selects the rows, the order, the content and the counts the browser's definitions do", async () => {
    const c = await cast(); fill(c);
    const views: Record<string, Record<string, string>[]> = {
      issues: [{}, { sort: "oldest" }, ...ISSUE_STATES.map((tab) => ({ tab })), { tab: "All" }, ...ISSUE_SEVERITIES.map((sev) => ({ sev })), { owner: "Ana Silva" }, { owner: "Former Member" }, { owner: "nobody" },
        ...["Overdue", "Due this week", "Later"].map((due) => ({ due })), { tab: "Open", sev: "High", due: "Overdue" }, { tab: "In progress", due: "Later", sort: "oldest" },
        { q: "review" }, { q: "REVIEW payroll" }, { q: "r-7" }, { q: "  silva  " }, { q: "R-61" }, { q: "zzz" }, { sev: "All", owner: "all", q: "" }],
      evidence: [{}, { sort: "oldest" }, { tab: "Pending review" }, { tab: "Accepted" }, { tab: "Rejected" }, ...EVIDENCE_TYPES.map((type) => ({ type })), { by: "Jordan Avery" }, { by: "Former Member" },
        { q: "access" }, { q: "ev-1" }, { q: "pdf jordan" }, { tab: "Accepted", type: "PDF", q: "review" }],
      risks: [{}, { sort: "newest" }, ...["Extreme", "High", "Medium", "Low"].map((rating) => ({ rating })), ...["Open", "In review", "Accepted", "Closed"].map((status) => ({ status })),
        { cat: "Cyber" }, { mine: "yes" }, { mine: "yes", rating: "High" },
        ...["inh:3:4", "inh:1:1", "res:2:2", "res:5:5", "cur:3:3", "cur:2:4", "cur:4:2", "cur:5:5", "cur:1:1"].map((cell) => ({ cell })), { cell: "cur:3:3", cat: "Compliance" },
        { q: "firewall" }, { q: "rk-1" }, { q: "MFA log" }, { q: "firewall vendor", status: "Open" }],
      access: [{}, { sort: "newest" }, { system: "VPN" }, { status: "Revoked" }, { system: "Payroll", status: "Active" }, { q: "admin" }, { q: "eli" }, { q: "build bot" }, { q: "hr system read" }],
      incidents: [{}, { sort: "oldest" }, { tab: "All" }, ...INCIDENT_TABS.map((tab) => ({ tab })), ...SEVERITIES.map((severity) => ({ severity })), ...INCIDENT_STATUSES.map((status) => ({ status })), { type: INCIDENT_TYPES[0] }, { type: INCIDENT_TYPES[9] },
        { lead: "Omar Haddad" }, { q: "inc-1" }, { q: "payroll" }, { q: "omar" }, { tab: "Needs action", severity: "High", sort: "oldest" }, { tab: "Open", lead: "Ana Silva" }, { tab: "Closed", q: "review" }],
    };
    let empty = 0, views_ = 0;
    for (const [dataset, list] of Object.entries(views)) {
      const all = await browserRows(dataset, c.admin);
      for (const q of list) {
        const want = browserView(dataset, all, q, c.admin); const got = await walk(dataset, q, c.admin); views_++; if (!want.length) empty++;
        expect(ids(got.rows), `${dataset} ${JSON.stringify(q)}`).toEqual(ids(want));
        expect(got.rows, `${dataset} ${JSON.stringify(q)}: the same content`).toEqual(want);
        expect(got.first.total).toBe(all.length); expect(got.first.matched).toBe(want.length);
      }
      // the same view at the default size and at the largest: one page each (fewer than 100 match), the same rows
      const first = body<QueryAnswer>(await ask(dataset, {}, c.admin.cookie)); expect(first.limit).toBe(PAGE_DEFAULT); expect(first.rows).toHaveLength(Math.min(PAGE_DEFAULT, all.length));
      expect(ids(first.rows as Row[])).toEqual(ids(browserView(dataset, all, {}, c.admin)).slice(0, PAGE_DEFAULT));
    }
    expect(empty, "views that match nothing (the comparison is not empty)").toBeLessThanOrEqual(6); expect(views_).toBeGreaterThan(70);
    // the counts the screens show: tabs over every row, KPIs as the module's strip counts them
    const iss = await browserRows("issues", c.admin); const ia = body<QueryAnswer>(await ask("issues", { sev: "High", q: "review" }, c.admin.cookie));
    expect(ia.tabs).toEqual(Object.fromEntries(ISSUE_STATES.map((s) => [s, countIf(iss, (i) => i.status === s)])));
    const live = iss.filter((i) => i.status !== "Closed");
    expect(ia.kpis).toEqual({ total: iss.length, open: live.length, overdue: countIf(live, (i) => /Overdue/.test(String(i.due))), highOrCritical: countIf(live, (i) => i.sev === "High" || i.sev === "Critical"),
      inProgress: countIf(iss, (i) => i.status === "In progress") });
    const ev = await browserRows("evidence", c.admin); const ea = body<QueryAnswer>(await ask("evidence", { type: "PDF" }, c.admin.cookie));
    const rs = (e: Row) => String((e.review as { status?: string } | undefined)?.status ?? "Pending review");
    expect(ea.tabs).toEqual({ "Pending review": countIf(ev, (e) => rs(e) === "Pending review"), Accepted: countIf(ev, (e) => rs(e) === "Accepted"), Rejected: countIf(ev, (e) => rs(e) === "Rejected") });
    expect(ea.kpis).toEqual({ total: ev.length, pendingReview: ea.tabs!["Pending review"], accepted: ea.tabs!.Accepted, rejected: ea.tabs!.Rejected });
    const rk = riskNormRows(await browserRows("risks", c.admin)); const ra = body<QueryAnswer>(await ask("risks", { cat: "Cyber" }, c.admin.cookie));
    const open = rk.filter((r) => riskOpen(r as never));
    expect(ra.tabs).toBeNull();
    const inc = await browserRows("incidents", c.admin) as unknown as IncidentRow[]; const na = body<QueryAnswer>(await ask("incidents", { severity: "High" }, c.admin.cookie));
    expect(na.tabs).toEqual(Object.fromEntries(INCIDENT_TABS.map((k) => [k, inc.filter((x) => inTab(x, k, clock)).length]))); expect(na.kpis).toEqual({ total: inc.length, ...incidentKpis(inc, clock) });
    expect(ra.kpis).toEqual({ total: rk.length, open: open.length, ...Object.fromEntries(["Extreme", "High", "Medium", "Low"].map((b) => [b.toLowerCase(), countIf(open, (r) => rband(sCur(r as never)).name === b)])) });
    for (const b of ["extreme", "high", "medium", "low"]) expect(ra.kpis[b], `some open risks are ${b}`).toBeGreaterThan(0); // the data reaches every band
  }, 60_000);

  it("scope: a Process Owner reads the incidents that are not restricted and those they lead or are named on, in every row, count and search; nobody else has the list", async () => {
    const c = await cast(); fill(c); const all = incidentRows(c.admin, "admin") as unknown as IncidentRow[]; const mine = incidentRows(c.own, "owner") as unknown as IncidentRow[];
    expect(mine.length).toBeGreaterThan(50); expect(mine.length).toBeLessThan(all.length); expect(mine.some((x) => x.restricted)).toBe(true);
    const got = await walk("incidents", {}, c.own); expect(got.rows).toEqual(mine); expect(got.first.total).toBe(mine.length);
    expect(got.first.tabs).toEqual(Object.fromEntries(INCIDENT_TABS.map((k) => [k, mine.filter((x) => inTab(x, k, clock)).length]))); expect(got.first.kpis).toEqual({ total: mine.length, ...incidentKpis(mine, clock) });
    const hidden = all.find((x) => x.restricted && !mine.some((m) => m.id === x.id))!;
    for (const q of [{ q: hidden.id }, { q: hidden.title, severity: hidden.severity ?? "" }, { tab: "All", status: hidden.status }]) expect(ids((await walk("incidents", q as Record<string, string>, c.own)).rows)).not.toContain(hidden.id);
    expect(ids((await walk("incidents", { q: hidden.id }, c.admin)).rows)).toContain(hidden.id);
    expect(Object.keys(got.rows[0])).not.toEqual(expect.arrayContaining(["description"])); expect(JSON.stringify(got.rows)).not.toContain(c.emp.id); // no free text, no reporter
    for (const p of [c.ana, c.emp, c.aud]) { const r = await ask("incidents", {}, p.cookie); expect([r.status, error(r)]).toEqual([403, "Not permitted."]); }
    for (const [q, msg] of [["severity=Severe", "Unknown value for the severity filter."], ["restricted=yes", "Unknown filter for this list: restricted."], ["reporterId=x", "Unknown filter for this list: reporterId."]]) { const r = await ask("incidents", q, c.admin.cookie); expect([r.status, error(r)]).toEqual([400, msg]); }
  });

  it("scope: an employee sees only their own grants and no other list; an analyst sees risks, issues and evidence (GAP-013), not the account inventory", async () => {
    const c = await cast(); fill(c);
    for (const ds of ["issues", "evidence", "risks"]) { const r = await ask(ds, {}, c.emp.cookie); expect(r.status, ds).toBe(403); expect(error(r)).toBe("Not permitted."); }
    const mine = await walk("access", {}, c.emp); const theirs = await browserRows("access", c.emp);
    expect(mine.rows.length).toBeGreaterThan(0); expect(mine.rows.every((g) => g.userId === c.emp.id)).toBe(true);
    expect(mine.rows).toEqual(theirs); expect(mine.first.total).toBe(theirs.length);
    // a filter or search never widens the scope: another person's system or name finds nothing of theirs
    const other = await walk("access", { q: "Jordan" }, c.emp); expect(other.rows).toEqual([]); expect(other.first.total).toBe(theirs.length);
    for (const ds of ["issues", "risks", "evidence"]) expect((await ask(ds, {}, c.ana.cookie)).status, ds).toBe(200);
    for (const ds of ["access"]) expect((await ask(ds, {}, c.ana.cookie)).status, ds).toBe(403);
    expect(ids((await walk("risks", {}, c.ana)).rows)).toEqual(ids(await browserRows("risks", c.ana)));
    // signed out: no answer at all
    expect((await call("GET", "ws/query/issues", {}, undefined, "")).status).toBe(401);
  });

  it("scope: an External Auditor sees only the evidence shared with their live engagement, never a member id, and no other list", async () => {
    const c = await cast(); fill(c, 30);
    for (const ds of ["issues", "risks", "access"]) expect((await ask(ds, {}, c.aud.cookie)).status, ds).toBe(403);
    // before any engagement is live: an empty list with zero counts (not an error)
    const none = body<QueryAnswer>(await ask("evidence", {}, c.aud.cookie));
    expect(none).toEqual({ rows: [], next: null, limit: PAGE_DEFAULT, total: 0, matched: 0, tabs: { "Pending review": 0, Accepted: 0, Rejected: 0 }, kpis: { total: 0, pendingReview: 0, accepted: 0, rejected: 0 } });
    const aud = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, c.admin.cookie)).id;
    acceptStored(d.ws, "EV-3", "EV-4", "EV-8", "EV-12"); // BP-013: only accepted evidence is shared
    for (const id of ["EV-3", "EV-4", "EV-8", "EV-12"]) expect((await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id, on: true }, c.admin.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: c.aud.id, until: day(30) }, c.admin.cookie)).status).toBe(200);
    const got = await walk("evidence", {}, c.aud, 3);
    expect(ids(got.rows).sort()).toEqual(["EV-12", "EV-3", "EV-4", "EV-8"]); expect(got.pages).toBe(2); expect(got.first.total).toBe(4);
    expect(got.rows).toEqual(await browserRows("evidence", c.aud)); // exactly what their data route answers
    const json = JSON.stringify(got.rows);
    for (const p of [c.admin, c.ana]) expect(json).not.toContain(p.id); // collector and reviewer names stay, member ids do not
    expect(json).not.toContain("/EV-"); // nor a file's storage path
    expect(got.rows.every((e) => e.byId === "")).toBe(true);
    // a search or a filter stays inside what is shared
    const s = body<QueryAnswer>(await ask("evidence", { q: "EV-1" }, c.aud.cookie)); expect(ids(s.rows as Row[])).toEqual(["EV-12"]); expect(s.total).toBe(4);
    const t = body<QueryAnswer>(await ask("evidence", { tab: "Accepted" }, c.aud.cookie));
    expect(Object.values(t.tabs!).reduce((a, b) => a + b, 0)).toBe(4);
    // the access ends: nothing again
    clock += 31 * DAY;
    expect(body<QueryAnswer>(await ask("evidence", {}, (await signInAgain(c.aud)).cookie)).total).toBe(0);
  });

  it("refuses what it does not know (400), a list that does not exist (404), and clamps the page size", async () => {
    const c = await cast(); fill(c, 20);
    const bad: [string, string, string][] = [
      ["issues", "foo=1", "Unknown filter for this list: foo."], ["issues", "__proto__=x", "Unknown filter for this list: __proto__."], ["issues", "constructor=x", "Unknown filter for this list: constructor."],
      ["issues", "status=Open", "Unknown filter for this list: status."], ["issues", "ownerId=u1", "Unknown filter for this list: ownerId."], ["risks", "data->>'status'=x", "Unknown filter for this list: data->>'status'."],
      ["issues", "sev=Informational", "Unknown value for the sev filter."], ["issues", "due=Soon", "Unknown value for the due filter."], ["risks", "rating=Severe", "Unknown value for the rating filter."],
      ["risks", "mine=no", "Unknown value for the mine filter."], ["risks", "cell=cur:9:9", "Unknown heat-map cell."], ["risks", "cell=x' or '1'='1", "Unknown heat-map cell."],
      ["issues", "sev=High&sev=Low", "Give sev once."], ["issues", "tab=Open&tab=Closed", "Give tab once."], ["issues", "limit=5&limit=6", "Give limit once."],
      ["issues", "tab=Bogus", "Unknown tab for this list."], ["risks", "tab=Open", "Unknown tab for this list."], ["issues", "sort=title", "Sort by newest or oldest."], ["issues", "sort=Newest", "Sort by newest or oldest."],
      ["issues", "limit=abc", "The limit is a number of rows."], ["issues", "limit=Infinity", "The limit is a number of rows."],
      ["issues", `q=${Array.from({ length: QUERY_WORDS_MAX + 1 }, (_, i) => `w${i}`).join("+")}`, `Search for at most ${QUERY_WORDS_MAX} words.`], ["issues", `q=${"x".repeat(101)}`, "Search for words of at most 100 characters."],
      ["issues", `owner=${"x".repeat(201)}`, "The owner is too long."], ["issues", Array.from({ length: QUERY_PARAMS_MAX + 1 }, (_, i) => `p${i}=1`).join("&"), "Too many parameters for this list."],
      ["issues", "cursor=abc", "This page link is no longer valid. Start again from the first page."], ["issues", `cursor=${"a".repeat(401)}`, "The cursor is too long."],
    ];
    for (const [ds, q, msg] of bad) { const r = await ask(ds, q, c.admin.cookie); expect([r.status, error(r)], `${ds}?${q}`).toEqual([400, msg]); }
    for (const ds of ["controls", "policies", "vendors", "__proto__", "constructor", "toString", "issues.json", ""]) {
      const r = await call("GET", `ws/query/${ds}`, {}, c.admin.cookie, ""); expect(r.status, ds).toBe(404);
    }
    const lim = async (v: string) => body<QueryAnswer>(await ask("issues", { limit: v }, c.admin.cookie));
    expect((await lim("0")).limit).toBe(1); expect((await lim("-5")).limit).toBe(1); expect((await lim("2.7")).limit).toBe(2); expect((await lim("1000")).limit).toBe(PAGE_MAX);
    expect((await lim("1000")).rows).toHaveLength(20); expect((await lim("3")).rows).toHaveLength(3); expect((await lim("")).limit).toBe(PAGE_DEFAULT);
    // the table's "All" is no filter, as in the browser
    expect((await ask("issues", { tab: "All", sev: "All", due: "all" }, c.admin.cookie)).status).toBe(200);
  });

  it("cursors: the next page continues exactly; a changed, foreign or other-view cursor is refused (400), never followed", async () => {
    const c = await cast(); fill(c);
    const p1 = body<QueryAnswer>(await ask("issues", { limit: "10", tab: "Open" }, c.admin.cookie)); const cur = p1.next!; expect(cur).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const p2 = await ask("issues", { limit: "10", tab: "Open", cursor: cur }, c.admin.cookie); expect(p2.status).toBe(200);
    expect(ids(body<QueryAnswer>(p2).rows as Row[])).not.toContain(ids(p1.rows as Row[])[0]);
    // the page size is not part of the view: the same cursor at another size continues from the same place
    const p2b = body<QueryAnswer>(await ask("issues", { limit: "3", tab: "Open", cursor: cur }, c.admin.cookie)); expect(ids(p2b.rows as Row[])).toEqual(ids(body<QueryAnswer>(p2).rows as Row[]).slice(0, 3));
    const BAD = "This page link is no longer valid. Start again from the first page.";
    const [payload, mac] = cur.split(".");
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);
    const forged = `${Buffer.from(JSON.stringify([9_999_999_999_999, "R-1"])).toString("base64url")}.${mac}`;
    const tries: [Record<string, string>, string, Person][] = [
      [{ tab: "Open" }, `${payload}.${flip(mac, 5)}`, c.admin], [{ tab: "Open" }, `${flip(payload, 2)}.${mac}`, c.admin], [{ tab: "Open" }, forged, c.admin],
      [{ tab: "Closed" }, cur, c.admin], [{}, cur, c.admin], [{ tab: "Open", q: "review" }, cur, c.admin], [{ tab: "Open", sev: "High" }, cur, c.admin], [{ tab: "Open", sort: "oldest" }, cur, c.admin],
      [{ tab: "Open" }, cur, c.admin2], [{ tab: "Open" }, cur, c.ana], [{ tab: "Open" }, `${cur}.x`, c.admin], [{ tab: "Open" }, ` ${cur}`, c.admin],
    ];
    for (const [q, cursor, p] of tries) { const r = await ask("issues", { ...q, cursor }, p.cookie); expect([r.status, error(r)], `${JSON.stringify(q)} ${p.name}`).toEqual([400, BAD]); }
    const other = await ask("risks", { cursor: cur }, c.admin.cookie); expect([other.status, error(other)]).toEqual([400, BAD]); // another dataset
    // another company: the same person and view, signed for one company, refused in another
    const a: Actor = { id: c.admin.id, name: c.admin.name, role: "admin", tenantId: ACME, ip: "198.51.100.7" }; const v = viewOf(QUERY_DATASETS.issues, { tab: ["Open"] });
    const signed = signCursor(d, a, "issues", v, { createdMs: 5, id: "R-1" });
    expect(readCursor(d, a, "issues", v, signed)).toEqual({ createdMs: 5, id: "R-1" });
    expect(() => readCursor(d, { ...a, tenantId: "another-company" }, "issues", v, signed)).toThrow(BAD);
    expect(() => readCursor({ ...d, secret: "r".repeat(40) }, a, "issues", v, signed)).toThrow(BAD); // another deployment's secret
    // a walk ends: the last page has no next
    const w = await walk("issues", { tab: "Open" }, c.admin, 4); expect(w.rows.length).toBe(w.first.matched);
  });
});

/* ---------- fuzz: names never become field names; values are only ever parameters ---------- */
const CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$.-'\";()[]{}<>=*%\\/ éİ \u0000";
const randomText = (n: number) => Array.from({ length: n }, () => CHARS[Math.floor(rnd() * CHARS.length)]).join("");
describe("paging phase 2: fuzz", () => {
  it("a request's parameter names are only ever its declared filters: anything else is refused before any read", () => {
    seed = 11; const special = ["__proto__", "constructor", "prototype", "toString", "hasOwnProperty", "valueOf", "id", "status", "ownerId", "userId", "w.id", "data", "rowId", "dueIsDay", "curBand", "$and", "$or", "sql", "kind", "tenant_id"];
    for (const [name, ds] of Object.entries(QUERY_DATASETS)) {
      const allowed = new Set(["limit", "cursor", "tab", "q", "sort", ...Object.keys(ds.filters)]);
      for (const k of [...special, ...Array.from({ length: 400 }, () => randomText(1 + Math.floor(rnd() * 12)))]) {
        if (allowed.has(k)) continue;
        let refusal: unknown = null; try { viewOf(ds, Object.assign(Object.create(null), { [k]: ["x"] })); } catch (e) { refusal = e; }
        expect(refusal, `${name}: ${JSON.stringify(k)}`).toBeInstanceOf(WsRefused); expect((refusal as WsRefused).status).toBe(400);
      }
    }
  });

  it("values, search words, tabs and cursors reach the database only as parameters, over the registry's own expressions", async () => {
    seed = 13; const statements: { text: string; values: unknown[] }[] = [];
    const db = { tx: async (_c: unknown, work: (q: Tx) => Promise<unknown>) => work({ query: async (text: string, values?: unknown[]) => { statements.push({ text, values: values ?? [] }); return []; } } as Tx) } as unknown as Db;
    const pg = new PgWsStore(db, new MemoryStore(() => clock));
    const deps = { ws: pg, secret: "q".repeat(40), now: () => clock } as unknown as Deps;
    const me: Actor = { id: "00000000-0000-4000-8000-000000000001", name: "Jordan Avery", role: "admin", tenantId: "00000000-0000-4000-8000-0000000000aa", ip: "198.51.100.7" };
    const req = (q: Record<string, string[]>) => ({ method: "GET", path: [], query: q, body: {}, headers: {}, cookies: {}, ip: "198.51.100.7" }) as Req;
    const quoted = (kind: string) => Object.values(WS_FIELDS[kind] ?? {}).map((f) => f.sql).sort((a, b) => b.length - a.length);
    let runs = 0;
    for (let n = 0; n < 300; n++) {
      const [name, ds] = pick(Object.entries(QUERY_DATASETS)); statements.length = 0;
      const marker = `Zq${n}x${randomText(6)}`; const q: Record<string, string[]> = {};
      for (const [k, f] of Object.entries(ds.filters)) if (rnd() < 0.5) q[k] = [f.options ? pick(f.options) : k === "cell" ? pick(["inh:1:2", "cur:5:5", "res:3:1"]) : `${marker}${k}${randomText(4)}`];
      if (rnd() < 0.7) q.q = [`${marker}w1 ${randomText(5).replace(/\s/g, "")} ${marker}w2`];
      if (ds.tabs && rnd() < 0.5) q.tab = [pick(ds.tabs.keys)];
      if (rnd() < 0.3) q.sort = [pick(["newest", "oldest"])];
      let v: ReturnType<typeof viewOf>; try { v = viewOf(ds, q); } catch (e) { expect(e).toBeInstanceOf(WsRefused); continue; } // a word or value outside the limits: refused
      if (rnd() < 0.3) q.cursor = [signCursor(deps, me, name, v, { createdMs: 1_800_000_000_000, id: `${marker}id` })];
      await runQuery(deps, req(q), me, name); runs++;
      expect(statements.length).toBeGreaterThanOrEqual(2); // the page and the counts
      const allowed = quoted(ds.kind);
      for (const s of statements) {
        expect(s.text, "a value in the statement's text").not.toContain(marker); expect(s.text.toLowerCase()).not.toContain(marker.toLowerCase());
        // with the registry's expressions taken out, no quoted text is left: every literal in a statement is one the code chose
        let rest = s.text; for (const x of allowed) rest = rest.split(x).join("");
        expect(rest, `${name}: ${s.text.slice(0, 300)}`).not.toMatch(/'/);
        for (const x of s.values) expect(typeof x === "string" || typeof x === "number" || typeof x === "boolean" || Array.isArray(x) || x === null).toBe(true);
      }
      const values = JSON.stringify(statements.map((s) => s.values));
      const sent = (x: string) => values.includes(JSON.stringify(x).slice(1, -1)) || values.includes(JSON.stringify(x.toLowerCase()).slice(1, -1)); // a search word is sent lowercased
      for (const [k, vs] of Object.entries(q)) for (const x of k === "q" ? vs[0].split(/\s+/) : [vs[0]]) if (k !== "cursor" && x.startsWith(marker)) expect(sent(x), `${k}: ${x}`).toBe(true);
    }
    expect(runs).toBeGreaterThan(150);
  });
});

/** Signs someone in again (their session may have run out while the clock moved on). */
async function signInAgain(p: Person): Promise<Person> {
  const st = await call("POST", "auth/sign-in", { email: p.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(p.email) });
  return { ...p, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
