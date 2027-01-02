/* Server-only. Paging phase 2: the dataset query layer. GET /api/ws/query/<dataset> answers one page of a workspace list with its totals,
   its tab counts and its KPIs, filtered, searched and paged in the database (store.ts `page` and `countMany`), so a list never has to be
   read whole. No screen uses it yet (phase 3 switches them one module at a time); the demonstration build keeps its in-browser tables.

   Query string: `limit` (1 to 100, default 50; clamped), `cursor` (the `next` of the page before), `tab`, `q` (search words), `sort`
   (`newest` or `oldest`), and the dataset's own filters by name (`sev=High`). A name the dataset does not declare, a value outside a filter's
   fixed options, a parameter given twice, an unknown sort or tab, or a cursor that does not verify is refused (400); nothing is guessed.

   Who sees what is exactly what the module's data route answers (GET ws/data/<module>), with its own functions: the role must open the module
   (modAllowed), an External Auditor sees only the evidence shared with their live engagements (audits.ts auditorScope) and never member ids
   (withoutMemberIds), and on the account inventory only admins and owners see every grant (others their own). The scope is a where the
   request's conditions are added to (`$and`), so a filter can never widen it.

   Field names come only from the registry below (each dataset declares its filters, tabs, search fields and KPIs in code over reviewed fields
   of ws/fields.ts); a request's text is only ever a value, sent as a parameter. Search is each word in any declared field, ignoring case
   (owner decision 5 of phase 2: no accent folding; the browser's own tables also ignore accents, so "resume" finds "Résumé" there and not
   here). Every count is exact (owner decision 3).

   A cursor is opaque and tamper-evident: the last row's place (created time and id), signed with an HMAC (a key derived from the app's secret
   with its own label) over the company, the person, the dataset and the whole view (tab, search, filters, sort). Another person's, another
   company's, another view's or an altered cursor is refused (400): start again from the first page.

   One read-only snapshot (repeatable read, read only) answers the page, the totals, the tab counts and the KPIs, so they agree. Reads are not
   audited, as the data routes' are not. The route does not run the modules' sweeps (expired acceptances, approvals): the data routes and the
   scheduled jobs still do; phase 3 decides how a paged screen runs them.

   Paging phase 2b: a table's export of one of these datasets reads every record of the table's view the same way (`queryAll`, used by
   ws/exports.ts): the same scope, tab, filters and search, the module's sweeps first (as its data route), then one read-only snapshot that
   counts the view and reads it a batch at a time. A view over the export's limit is counted, not read, and the export is refused. */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { ISSUE_SEVERITIES, ISSUE_STATES, localDayOf, riskRecorded } from "@/lib/rulesWs";
import { fileCan } from "@/lib/fileAccess";
import type { ExportFilter } from "@/lib/exportDatasets";
import type { Deps } from "../types";
import type { Req } from "../core";
import { invalid, missing, modAllowed, ok, refuse, sweepApprovals, wsRoute, type WsHelpers } from "./common";
import { auditorScope, withoutMemberIds } from "./audits";
import { ISSUE_KINDS, issueView, type Issue } from "./issues";
import { DEL, auditorRow, evidenceView, type Evidence } from "./evidence";
import { sweepRisk } from "./risk";
import { sweepAccess } from "./access";
import { PAGE_DEFAULT, PAGE_MAX, WsConflict, type Actor, type Rec, type ScanCursor, type WsTx } from "./store";
import { compileWhere, type Where } from "./fields";
import { WITHOUT_FILE } from "@/lib/evidenceVersions";
import { INCIDENT_KIND, INCIDENT_STATUSES, INCIDENT_TYPES, SEVERITIES, incidentScope } from "@/lib/incidents";
import { INCIDENT_TABS, incidentRow, kpiWheres, tabWhere } from "@/lib/incidentSteps";

/** What a dataset's functions know about the request: who asks, when, and the day it is for them (their time zone, as the data routes). */
export interface QueryCtx { actor: Actor; now: number; today: string }
/** A filter: the where for one value, and (when the screen offers a fixed list) the only values it takes. */
export interface QueryFilter { options?: readonly string[]; where: (v: string, c: QueryCtx) => Where }
/** What the viewer may see of a dataset: the where every read adds (`$and`), and how a page's records are answered. `records` (BP-013, an
 *  External Auditor's evidence): the records themselves, oldest first and as the viewer sees them; the view is then worked out from these
 *  and never from the stored fields, so no tab, filter, search or count tells of a version that is not accepted. */
export interface QueryScope { where: Where; view: (rows: Rec<Record<string, unknown>>[], c: QueryCtx) => unknown[]; auditor: boolean; records?: Rec<Record<string, unknown>>[] }
export interface QueryDataset {
  /** The module the role must open (modAllowed), as its data route. */ mod: string;
  /** The record kind. */ kind: string;
  /** The name the module's data route answers the list under (an export's dataset reads its rows from it: lib/exportDatasets.ts `rows`). */ key: string;
  /** Paging phase 2b: what the module's data route runs before it reads (its sweeps), run by an export before its snapshot so the file holds
   *  what the list would show. */ sweep: (t: WsTx) => Promise<unknown>;
  /** The order the module's list shows by default. */ order: "newest" | "oldest";
  /** The viewer's scope, or null when they see none of it (the answer is then empty). */
  scope: (t: WsTx, c: QueryCtx) => Promise<QueryScope | null>;
  /** The status tabs: their keys and the where of each. */
  tabs?: { keys: readonly string[]; where: (k: string, c: QueryCtx) => Where };
  filters: Readonly<Record<string, QueryFilter>>;
  /** Reviewed text fields the search looks in. */ search: readonly string[];
  /** The KPI strip: each KPI is how many records of the scope match its where (`total`, the whole scope, is always there). */
  kpis: (c: QueryCtx) => Record<string, Where>;
}

/** Adds an ISO day and a number of days (UTC calendar arithmetic, as issueDueText counts days). */
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** The Issues list's due buckets (R15) from the stored due day: issueDueText says "Overdue Nd" before today, "Due today" today and "Due Nd"
 *  after, and the list's bucket is "Due this week" for "Due 1d" to "Due 7d" only ("Due today" is "Later", as the list buckets it); a due
 *  date that is not a day is always "Later". */
const dueWhere = (bucket: string, today: string): Where => {
  const week = addDays(today, 7);
  if (bucket === "Overdue") return { dueIsDay: true, dueDate: { lt: today } };
  if (bucket === "Due this week") return { dueIsDay: true, dueDate: { gt: today, lte: week } };
  return { $or: [{ dueIsDay: false }, { dueDate: today }, { dueDate: { gt: week } }] };
};
const OPEN_ISSUE: Where = { status: { not: "Closed" } };
const OPEN_RISK: Where = { status: { notIn: ["Accepted", "Closed"] } };
const eq = (field: string): QueryFilter => ({ where: (v) => ({ [field]: v }) });
const BANDS = ["Extreme", "High", "Medium", "Low"] as const;
const REVIEW_TABS = ["Pending review", "Accepted", "Rejected"] as const;
const reviewWhere = (k: string): Where => (k === "Pending review" ? { $or: [{ reviewStatus: null }, { reviewStatus: k }] } : { reviewStatus: k });
const plain = (rows: Rec<Record<string, unknown>>[]) => rows.map((x) => x.data);

/** The datasets. Each mirrors its module's data route (scope and view) and the table's tabs, filters and search (lib/exportDatasets.ts, the
 *  definitions the browser's tables and exports use; tests/unit/paging2-query.test.ts checks they select the same rows). */
export const QUERY_DATASETS: Readonly<Record<string, QueryDataset>> = {
  issues: {
    mod: "issues", kind: "issue", key: "issues", order: "newest", sweep: (t) => sweepApprovals(t, ISSUE_KINDS),
    scope: async () => ({ where: {}, auditor: false, view: (rows, c) => rows.map((x) => issueView(x.data as unknown as Issue, c.now, c.actor.tz)) }),
    tabs: { keys: ISSUE_STATES, where: (k) => ({ status: k }) },
    filters: {
      sev: { options: ISSUE_SEVERITIES, where: (v) => ({ sev: v }) }, owner: eq("owner"),
      due: { options: ["Overdue", "Due this week", "Later"], where: (v, c) => dueWhere(v, c.today) },
    },
    search: ["id", "title", "owner"], // the Issues table has no search box today (nor its export): phase 3 adds one with these fields
    // the Issues KPI strip: open issues, overdue (open), high or critical (open), in progress
    kpis: (c) => ({ open: OPEN_ISSUE, overdue: { $and: [OPEN_ISSUE, dueWhere("Overdue", c.today)] }, highOrCritical: { $and: [OPEN_ISSUE, { sev: { in: ["High", "Critical"] } }] }, inProgress: { status: "In progress" } }),
  },
  evidence: {
    mod: "evidence", kind: "evidence", key: "evidence", order: "newest", sweep: (t) => sweepApprovals(t, DEL),
    scope: async (t, c) => {
      const s = await auditorScope(t); const can = fileCan("evidence", c.actor.role);
      const view = (rows: Rec<Record<string, unknown>>[]) => rows.map((x) => evidenceView(x as unknown as Rec<Evidence>, can));
      if (!s) return { where: {}, auditor: false, view };
      if (!s.evidence.size) return null; // an External Auditor: only the evidence shared with their live engagements, in its accepted version
      const records = (await t.getMany<Evidence>("evidence", [...s.evidence])).map((x) => auditorRow(x) as unknown as Rec<Record<string, unknown>>);
      return { where: {}, auditor: true, view, records };
    },
    // the review states; evidence never reviewed has no state and is "Pending review" (lib/exportDatasets.ts reviewStatus)
    tabs: { keys: REVIEW_TABS, where: reviewWhere },
    filters: { type: eq("type"), by: eq("by"), files: { options: [WITHOUT_FILE], where: () => ({ reviewStatus: "Accepted", noFile: true }) } }, // BP-016
    search: ["id", "name", "type", "by"],
    kpis: () => ({ pendingReview: reviewWhere("Pending review"), accepted: reviewWhere("Accepted"), rejected: reviewWhere("Rejected") }),
  },
  risks: {
    mod: "risk", kind: "risk", key: "risks", order: "oldest", sweep: sweepRisk, // the register's sweep ends board evidence that expired (risk.ts)
    scope: async () => ({ where: {}, auditor: false, view: (rows) => plain(rows).map(riskRecorded) }),
    filters: {
      rating: { options: BANDS, where: (v) => ({ curBand: v }) },
      status: eq("status"), cat: eq("cat"),
      cell: { where: (v) => { // a heat-map cell: "inh|res|cur:<likelihood>:<impact>", open risks only (lib/exportDatasets.ts)
        const m = /^(inh|res|cur):([1-5]):([1-5])$/.exec(v); if (!m) invalid("Unknown heat-map cell.");
        const [l, i] = m![1] === "inh" ? ["l", "i"] : m![1] === "res" ? ["rl", "ri"] : ["curL", "curI"];
        return { ...OPEN_RISK, [l]: { gte: Number(m![2]), lte: Number(m![2]) }, [i]: { gte: Number(m![3]), lte: Number(m![3]) } };
      } },
      mine: { options: ["yes"], where: (_v, c) => ({ ownerId: c.actor.id }) }, // "Only mine": the person's own risks, by member id
    },
    search: ["id", "title", "cat", "desc"],
    // open risks (not Accepted or Closed), and how many of them are in each current rating band
    kpis: () => ({ open: OPEN_RISK, ...Object.fromEntries(BANDS.map((b) => [b.toLowerCase(), { $and: [OPEN_RISK, { curBand: b }] }])) }),
  },
  access: {
    mod: "access", kind: "grant", key: "grants", order: "oldest", sweep: sweepAccess,
    // a person who does not decide access sees their own grants only (as GET ws/data/access)
    scope: async (_t, c) => ({ where: ["admin", "owner"].includes(c.actor.role) ? {} : { userId: c.actor.id }, auditor: false, view: plain }),
    filters: { system: eq("system"), status: eq("status") },
    search: ["user", "system", "level"],
    kpis: () => ({}),
  },
  /* Incidents: the scope is who sees one (lib/incidents.ts seesIncident as a filter), so a restricted incident is in no row, count or search of
     somebody it is hidden from. Overdue and due soon are worked out when they are read, so its export needs no sweep first. */
  incidents: {
    mod: "incidents", kind: INCIDENT_KIND, key: "incidents", order: "newest", sweep: async () => undefined,
    scope: async (_t, c) => { const mine = incidentScope(c.actor); return mine && { where: mine as Where, auditor: false, view: (rows) => plain(rows).map(incidentRow) }; },
    tabs: { keys: INCIDENT_TABS, where: (k, c) => tabWhere(k, c.now) as Where },
    filters: { severity: { options: SEVERITIES, where: (v) => ({ severity: v }) }, status: { options: INCIDENT_STATUSES, where: (v) => ({ status: v }) }, type: { options: INCIDENT_TYPES, where: (v) => ({ type: v }) }, lead: eq("lead") },
    search: ["id", "title", "lead"],
    kpis: (c) => kpiWheres(c.now) as Record<string, Where>,
  },
};
/** The request's view, checked. */
export interface View { limit: number; cursor: string | null; tab: string | null; words: string[]; sort: "newest" | "oldest"; filters: [string, string][] }
const RESERVED = new Set(["limit", "cursor", "tab", "q", "sort"]);
export const QUERY_WORDS_MAX = 8; export const QUERY_PARAMS_MAX = 24; const VALUE_MAX = 200; const WORD_MAX = 100; const CURSOR_MAX = 400;
const BAD_CURSOR = "This page link is no longer valid. Start again from the first page.";

/** Reads the query string against the dataset's declared names; anything else is refused (400). */
export function viewOf(ds: QueryDataset, q: Record<string, string[]> | undefined): View {
  const params = q ?? {}; const names = Object.keys(params);
  if (names.length > QUERY_PARAMS_MAX) invalid("Too many parameters for this list.");
  const one = (k: string): string | null => {
    const v = Object.hasOwn(params, k) ? params[k] : undefined; if (!v) return null;
    if (v.length !== 1) invalid(`Give ${k.slice(0, 40)} once.`);
    if (v[0].length > (k === "cursor" ? CURSOR_MAX : VALUE_MAX)) invalid(`The ${k.slice(0, 40)} is too long.`);
    return v[0] === "" ? null : v[0]; // an empty parameter is one not given (as a form sends an empty field)
  };
  const filters: [string, string][] = [];
  for (const k of names) {
    if (RESERVED.has(k)) continue;
    if (!Object.hasOwn(ds.filters, k)) invalid(`Unknown filter for this list: ${k.slice(0, 40)}.`);
    const v = one(k); if (v === null || v === "All" || v === "all") continue; // the table's "All": no filter (as lib/exportDatasets.ts applyExportFilter)
    const f = ds.filters[k]; if (f.options && !f.options.includes(v)) invalid(`Unknown value for the ${k.slice(0, 40)} filter.`);
    filters.push([k, v]);
  }
  const rawLimit = one("limit"); const n = rawLimit === null ? PAGE_DEFAULT : Number(rawLimit);
  if (!Number.isFinite(n)) invalid("The limit is a number of rows.");
  const sort = one("sort") ?? ds.order; if (sort !== "newest" && sort !== "oldest") invalid("Sort by newest or oldest.");
  const tab = one("tab"); const tabKey = tab && tab !== "All" ? tab : null;
  if (tabKey && !ds.tabs?.keys.includes(tabKey)) invalid("Unknown tab for this list.");
  const words = (one("q") ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length > QUERY_WORDS_MAX) invalid(`Search for at most ${QUERY_WORDS_MAX} words.`);
  if (words.some((w) => w.length > WORD_MAX)) invalid(`Search for words of at most ${WORD_MAX} characters.`);
  return { limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(n))), cursor: one("cursor"), tab: tabKey, words, sort: sort as View["sort"], filters: filters.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) };
}

/* ---------- cursors: the last row's place, signed over who asks and the whole view ---------- */
let derived: { from: string; key: Buffer } | null = null;
const keyOf = (d: Deps) => { if (derived?.from !== d.secret) derived = { from: d.secret, key: Buffer.from(hkdfSync("sha256", d.secret, "selvara", "ws-query-cursor/v1", 32)) }; return derived.key; };
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
/** What a cursor is bound to: the company, the person, the dataset and the view (never the page size, which may change between pages). */
const boundTo = (a: Actor, dataset: string, v: View) => JSON.stringify([a.tenantId, a.id, dataset, v.sort, v.tab, v.words, v.filters]);
const macOf = (d: Deps, bound: string, payload: string) => createHmac("sha256", keyOf(d)).update(`${bound}\u0000${payload}`).digest();
export function signCursor(d: Deps, a: Actor, dataset: string, v: View, at: ScanCursor): string {
  const payload = b64(JSON.stringify([at.createdMs, at.id])); return `${payload}.${b64(macOf(d, boundTo(a, dataset, v), payload))}`;
}
/** The place a cursor names, or a refusal (400) when it was not signed for this person, company, dataset and view, or was changed. */
export function readCursor(d: Deps, a: Actor, dataset: string, v: View, cursor: string): ScanCursor {
  const m = /^([A-Za-z0-9_-]{1,300})\.([A-Za-z0-9_-]{43})$/.exec(cursor); if (!m) return invalid(BAD_CURSOR);
  const want = macOf(d, boundTo(a, dataset, v), m[1]); const got = Buffer.from(m[2], "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return invalid(BAD_CURSOR);
  let x: unknown; try { x = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")); } catch { return invalid(BAD_CURSOR); }
  if (!Array.isArray(x) || x.length !== 2 || !Number.isSafeInteger(x[0]) || typeof x[1] !== "string" || !x[1] || x[1].length > 160) return invalid(BAD_CURSOR);
  return { createdMs: x[0] as number, id: x[1] as string };
}

/** The view's conditions (its tab, filters and search words), each added to the scope (`$and`), so none can widen it. */
function partsOf(ds: QueryDataset, v: View, c: QueryCtx): Where[] {
  const parts: Where[] = [];
  if (v.tab && ds.tabs) parts.push(ds.tabs.where(v.tab, c));
  for (const [k, x] of v.filters) parts.push(ds.filters[k].where(x, c));
  for (const w of v.words) parts.push({ $or: ds.search.map((f) => ({ [f]: { has: w } })) });
  return parts;
}
/** The records of a scope that carries its own (`records`) which match, oldest first. */
const matching = (kind: string, rows: Rec<Record<string, unknown>>[], ...parts: Where[]) => { if (!parts.length) return [...rows]; const w = compileWhere(kind, { $and: parts }, 1); return rows.filter((x) => w.test(x.data, x.id)); };
const datasetOf = (dataset: string): QueryDataset | null => (Object.hasOwn(QUERY_DATASETS, dataset) ? QUERY_DATASETS[dataset] : null);
const ctxOf = (d: Deps, actor: Actor): QueryCtx => { const now = d.now(); return { actor, now, today: localDayOf(now, actor.tz) }; };

/** The answer: one page, where the next starts, the scope's total, how many match the view, the tab counts and the KPIs. */
export interface QueryAnswer { rows: unknown[]; next: string | null; limit: number; total: number; matched: number; tabs: Record<string, number> | null; kpis: Record<string, number> }

export async function runQuery(d: Deps, r: Req, actor: Actor, dataset: string): Promise<QueryAnswer> {
  const ds = datasetOf(dataset); if (!ds) return missing("List");
  if (!modAllowed(actor.role, ds.mod)) refuse("Not permitted.");
  const v = viewOf(ds, r.query);
  const after = v.cursor ? readCursor(d, actor, dataset, v, v.cursor) : null;
  const c = ctxOf(d, actor);
  const kpiWheres = ds.kpis(c); const tabKeys = ds.tabs?.keys ?? [];
  return d.ws.tx(actor, c.now, async (t) => {
    const scope = await ds.scope(t, c);
    if (!scope) { // nothing of it is theirs
      const zero = (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, 0]));
      return { rows: [], next: null, limit: v.limit, total: 0, matched: 0, tabs: ds.tabs ? zero(tabKeys) : null, kpis: zero(["total", ...Object.keys(kpiWheres)]) };
    }
    const parts = partsOf(ds, v, c);
    if (scope.records) { // BP-013
      const all = scope.records; const count = (w: Where) => matching(ds.kind, all, w).length;
      const hits = matching(ds.kind, all, ...parts); if (v.sort === "newest") hits.reverse();
      const from = after ? hits.findIndex((x) => x.id === after.id) + 1 : 0; if (after && !from) return invalid(BAD_CURSOR);
      const rows = hits.slice(from, from + v.limit); const more = from + v.limit < hits.length;
      return { rows: withoutMemberIds(scope.view(rows, c)), next: more ? signCursor(d, actor, dataset, v, { createdMs: 0, id: rows[rows.length - 1].id }) : null, limit: v.limit, total: all.length, matched: hits.length,
        tabs: ds.tabs ? Object.fromEntries(tabKeys.map((k) => [k, count(ds.tabs!.where(k, c))])) : null, kpis: { total: all.length, ...Object.fromEntries(Object.entries(kpiWheres).map(([k, w]) => [k, count(w)])) } };
    }
    const page = await t.page<Record<string, unknown>>(ds.kind, { $and: [scope.where, ...parts] }, { limit: v.limit, after, sort: v.sort === "newest" ? "desc" : "asc" });
    // one read of the scope counts it all: the total, the view's matches, each tab and each KPI (names stay here, never in the statement)
    const named: Record<string, Where> = {};
    tabKeys.forEach((k, i) => { named[`tab${i}`] = ds.tabs!.where(k, c); });
    for (const [k, w] of Object.entries(kpiWheres)) named[`kpi.${k}`] = w;
    if (parts.length) named.matched = { $and: parts };
    const n = await t.countMany(ds.kind, scope.where, named);
    const rows = scope.view(page.rows, c);
    const out: QueryAnswer = {
      rows: scope.auditor ? withoutMemberIds(rows) : rows, next: page.next ? signCursor(d, actor, dataset, v, page.next) : null, limit: v.limit,
      total: n.total, matched: parts.length ? n.counts.matched : n.total, tabs: ds.tabs ? Object.fromEntries(tabKeys.map((k, i) => [k, n.counts[`tab${i}`]])) : null,
      kpis: { total: n.total, ...Object.fromEntries(Object.keys(kpiWheres).map((k) => [k, n.counts[`kpi.${k}`]])) },
    };
    return out;
  }, { readOnly: true });
}

/* ---------- paging phase 2b: a table's export reads every record of its view ---------- */
/** The datasets whose export reads the database with the table's view (server/ws/exports.ts); the other exports still read their list. */
export const isQueryDataset = (dataset: string) => datasetOf(dataset) !== null;
/** A table export's filter (lib/exportDatasets.ts ExportFilter: its tab, search and filters) as this dataset's view, checked as a query
 *  string is (an unknown filter, value or tab, or too many search words: 400). The export route checks it before a step-up is used. */
export function exportViewOf(dataset: string, f: ExportFilter): View {
  const ds = datasetOf(dataset); if (!ds) return missing("List");
  const named: [string, string[]][] = [];
  if (f.tab) named.push(["tab", [f.tab]]);
  if (f.q) named.push(["q", [f.q]]);
  for (const [k, v] of Object.entries(f.filters ?? {})) {
    if (RESERVED.has(k)) invalid(`Unknown filter for this export: ${k.slice(0, 40)}.`);
    named.push([k, [v]]);
  }
  return viewOf(ds, Object.fromEntries(named)); // own properties only, whatever the names (viewOf refuses those the dataset does not declare)
}
/** What an export reads: every record of the view (`rows`), or null when there are more than the export may hold (only the counts then). */
export interface QueryAll { rows: unknown[] | null; total: number; matched: number }
/** Records a statement while an export reads (the most the store's scan takes). */
export const EXPORT_SCAN_BATCH = 1000;
/** Paging phase 2b: every record of a view, for an export, with the same scope, tab, filters and search as the list (`runQuery`): the
 *  module's sweeps first (as its data route runs them), then one read-only snapshot (repeatable read, read only) that counts the view and,
 *  when it holds at most `max` records, reads them all a batch at a time in the list's order. More than `max` is never cut: the answer says
 *  how many there are, and the caller refuses the export. The records are answered as the list answers them (an External Auditor's without
 *  member ids). */
export async function queryAll(d: Deps, actor: Actor, dataset: string, v: View, max: number): Promise<QueryAll> {
  const ds = datasetOf(dataset); if (!ds) return missing("List");
  if (!modAllowed(actor.role, ds.mod)) refuse("Not permitted.");
  const c = ctxOf(d, actor);
  const sweep = () => d.ws.tx(actor, c.now, (t) => ds.sweep(t));
  try { await sweep(); } catch (e) { if (!(e instanceof WsConflict)) throw e; await sweep(); } // another request swept the same record: once more, as the risk data route
  return d.ws.tx(actor, c.now, async (t): Promise<QueryAll> => {
    const scope = await ds.scope(t, c);
    if (!scope) return { rows: [], total: 0, matched: 0 }; // nothing of it is theirs
    const parts = partsOf(ds, v, c);
    if (scope.records) { // BP-013
      const hits = matching(ds.kind, scope.records, ...parts); if (v.sort === "newest") hits.reverse();
      return { rows: hits.length > max ? null : withoutMemberIds(scope.view(hits, c)), total: scope.records.length, matched: hits.length };
    }
    const n = await t.countMany(ds.kind, scope.where, parts.length ? { matched: { $and: parts } } : {});
    const matched = parts.length ? n.counts.matched : n.total;
    if (matched > max) return { rows: null, total: n.total, matched };
    const recs: Rec<Record<string, unknown>>[] = [];
    if (matched) await t.scan<Record<string, unknown>>(ds.kind, { $and: [scope.where, ...parts] }, (b) => { recs.push(...b); }, { batch: EXPORT_SCAN_BATCH, max, order: v.sort === "newest" ? "desc" : "asc" });
    const rows = scope.view(recs, c);
    return { rows: scope.auditor ? withoutMemberIds(rows) : rows, total: n.total, matched };
  }, { readOnly: true });
}

export function queryRoutes(h: WsHelpers) {
  return { "GET ws/query/:dataset": wsRoute(h, null, async (d, r, c) => ok(await runQuery(d, r, c.actor, String(r.path[2] ?? "")))) };
}
