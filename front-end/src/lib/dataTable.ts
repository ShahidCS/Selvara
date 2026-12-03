import { csvCell } from "./format";

/* Pure logic of the shared data table (tabs, filter chips, sort, selection, pagination). No React, so it is unit tested directly. */

export type SortDir = "asc" | "desc";
export interface SortState { key: string; dir: SortDir }
export interface TableState {
  tab: string;
  /** Text typed in the table's search box. */
  q: string;
  filters: Record<string, string>;
  sort: SortState | null;
  page: number;
  size: number;
  hidden: string[];
  selected: string[];
  /** Filters the person added with "+ Add filter" (they are hidden until then). */
  added?: string[];
}
export const ALL = "All";

export interface RowQuery<T> {
  /** Case-insensitive, accent-insensitive substring match of every word typed (all words must match). */
  search?: { q: string; text: (r: T) => string } | null;
  tab?: { match: (r: T) => boolean } | null;
  /** `test` overrides equality for a field with several values per row (for example the frameworks a control maps to). */
  filters: { key: string; get: (r: T) => string; test?: (r: T, want: string) => boolean }[];
  state: Pick<TableState, "filters" | "sort">;
  value: (key: string) => ((r: T) => string | number) | undefined;
}

/** Lower-case and strip accents so a search for "cafe" finds "Café". */
export const norm = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const cmp = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });

/** Tab, then filter chips (a chip set to "All" does not filter), then sort. Sorting is stable and never mutates the input. */
export function queryRows<T>(rows: readonly T[], q: RowQuery<T>): T[] {
  let out = rows.filter((r) => (q.tab ? q.tab.match(r) : true));
  const words = q.search ? norm(q.search.q).split(/\s+/).filter(Boolean) : [];
  if (words.length && q.search) { const t = q.search.text; out = out.filter((r) => { const h = norm(t(r)); return words.every((w) => h.includes(w)); }); }
  for (const f of q.filters) {
    const want = q.state.filters[f.key];
    if (want && want !== ALL) out = out.filter((r) => (f.test ? f.test(r, want) : f.get(r) === want));
  }
  const s = q.state.sort; const val = s ? q.value(s.key) : undefined;
  if (s && val) {
    const sign = s.dir === "asc" ? 1 : -1;
    out = out.map((r, i) => [r, i] as const).sort((x, y) => sign * cmp(val(x[0]), val(y[0])) || x[1] - y[1]).map((x) => x[0]);
  }
  return out;
}

/** Click on a sortable header cycles ascending, descending, then back to the original order. */
export function nextSort(cur: SortState | null, key: string): SortState | null {
  if (!cur || cur.key !== key) return { key, dir: "asc" };
  return cur.dir === "asc" ? { key, dir: "desc" } : null;
}

export interface PageInfo { page: number; pages: number; from: number; to: number; total: number }
/** 1-based page; clamps a stale page (for example after a filter shrinks the list). `from` and `to` are 1-based and 0 when the list is empty. */
export function pageInfo(total: number, page: number, size: number): PageInfo {
  const pages = Math.max(1, Math.ceil(total / Math.max(1, size)));
  const p = Math.min(Math.max(1, page), pages);
  const from = total ? (p - 1) * size + 1 : 0;
  const to = Math.min(total, p * size);
  return { page: p, pages, from, to, total };
}

/** Page buttons to render: always first and last, a window around the current page, and null for each gap. */
export function pageWindow(page: number, pages: number, span = 1): (number | null)[] {
  const keep = new Set([1, pages]);
  for (let i = page - span; i <= page + span; i++) if (i >= 1 && i <= pages) keep.add(i);
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  sorted.forEach((n, i) => { if (i && n - sorted[i - 1] > 1) out.push(null); out.push(n); });
  return out;
}

/** Header checkbox state for the rows on the current page. */
export function selectionState(pageIds: readonly string[], selected: readonly string[]): "none" | "some" | "all" {
  if (!pageIds.length) return "none";
  const n = pageIds.filter((id) => selected.includes(id)).length;
  return n === 0 ? "none" : n === pageIds.length ? "all" : "some";
}
export function toggleAll(pageIds: readonly string[], selected: readonly string[]): string[] {
  return selectionState(pageIds, selected) === "all" ? selected.filter((id) => !pageIds.includes(id)) : Array.from(new Set([...selected, ...pageIds]));
}
export const toggleOne = (id: string, selected: readonly string[]): string[] => (selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

/** CSV for "Export selected": every cell goes through the shared `csvCell` (quoting and the spreadsheet formula-injection guard). */
export const toCsv = (head: string[], rows: (string | number)[][]): string => [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");

/* ---------- paging phase 2: a table whose rows come a page at a time from the server (GET /api/ws/query/<dataset>) ---------- */
/** The largest page the server answers (server/ws/store.ts PAGE_MAX): a larger page size is asked for as this. */
export const SERVER_PAGE_MAX = 100;
/** What the server filters by: the table's tab, search and filters (only those set), and its page size. */
export interface ServerView { tab: string | null; q: string; filters: Record<string, string>; limit: number }
/** One page as the server answers it (server/ws/query.ts QueryAnswer). */
export interface ServerPage<T> { rows: T[]; next: string | null; limit: number; total: number; matched: number; tabs: Record<string, number> | null; kpis: Record<string, number> }
export function serverViewOf(st: Pick<TableState, "tab" | "q" | "filters" | "size">): ServerView {
  const filters = Object.fromEntries(Object.entries(st.filters || {}).filter(([, v]) => v && v !== ALL).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { tab: st.tab && st.tab !== ALL ? st.tab : null, q: (st.q || "").trim().replace(/\s+/g, " "), filters, limit: Math.max(1, Math.min(SERVER_PAGE_MAX, Math.floor(st.size) || 1)) };
}
/** The query string for one page: the view and where the page starts (the `next` of the page before; none for the first page). */
export function serverQuery(v: ServerView, cursor: string | null): string {
  const q = new URLSearchParams(); q.set("limit", String(v.limit));
  if (v.tab) q.set("tab", v.tab);
  if (v.q) q.set("q", v.q);
  for (const [k, x] of Object.entries(v.filters)) q.set(k, x);
  if (cursor) q.set("cursor", cursor);
  return q.toString();
}
/** Loads one page of a server list (the dataset and the query string). */
export type ServerFetch<T> = (dataset: string, query: string, signal?: AbortSignal) => Promise<ServerPage<T>>;
/** Walks a server list by its cursors: page 1 starts at the beginning and each page's `next` is where the page after it starts, so only the
 *  pages reached so far and the one after them can be shown; a page further on loads the furthest one reachable. A new view (another tab,
 *  search, filter or page size) starts again from page 1, and so does a cursor the server no longer accepts (400), once. */
export class ServerPager<T> {
  private key = ""; private cursors: (string | null)[] = [null];
  constructor(private readonly fetchPage: ServerFetch<T>) {}
  async load(dataset: string, v: ServerView, page: number, signal?: AbortSignal): Promise<{ page: number; reach: number; ans: ServerPage<T> }> {
    const key = JSON.stringify([dataset, v]); if (key !== this.key) { this.key = key; this.cursors = [null]; }
    const at = Math.max(1, Math.min(Math.floor(page) || 1, this.cursors.length)); const cursor = this.cursors[at - 1];
    let ans: ServerPage<T>;
    try { ans = await this.fetchPage(dataset, serverQuery(v, cursor), signal); }
    catch (e) {
      if (!cursor || (e as { status?: number } | null)?.status !== 400 || key !== this.key) throw e;
      this.cursors = [null]; return this.load(dataset, v, 1, signal);
    }
    if (key !== this.key) return { page: at, reach: at, ans }; // the view changed meanwhile: its own cursors stay as they are
    if (ans.next) this.cursors[at] = ans.next; else this.cursors.length = at;
    return { page: at, reach: this.cursors.length, ans };
  }
}
