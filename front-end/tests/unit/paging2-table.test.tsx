import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { DataTable, type DTColumn } from "@/components/ui/DataTable";
import { ALL, SERVER_PAGE_MAX, ServerPager, serverQuery, serverViewOf, type ServerPage, type ServerView } from "@/lib/dataTable";
import { serverLists } from "@/services/query";

/* Paging phase 2: the shared table's optional server source (DataTable `source`, hooks/useServerRows.ts, services/query.ts). The view it
   sends (only what is set; the page size within the server's limit), the cursor walk (only pages reached can be opened; a new view starts
   again; a cursor the server refuses starts the view again once), and the demonstration build's table unchanged by it. Synthetic rows. */
vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({ popover: () => undefined }) })); // the shell's menus are not part of this markup
const st = (x: Partial<{ tab: string; q: string; filters: Record<string, string>; size: number }>) => ({ tab: ALL, q: "", filters: {}, size: 25, ...x });

describe("paging phase 2: the view a server table sends", () => {
  it("sends only what is set: no All tab or filter, the search's words once, the page size between 1 and 100", () => {
    expect(serverViewOf(st({}))).toEqual({ tab: null, q: "", filters: {}, limit: 25 });
    expect(serverViewOf(st({ tab: "Open", q: "  access   review ", filters: { sev: "High", owner: ALL, due: "", b: "x" }, size: 50 })))
      .toEqual({ tab: "Open", q: "access review", filters: { b: "x", sev: "High" }, limit: 50 });
    expect(serverViewOf(st({ size: 500 })).limit).toBe(SERVER_PAGE_MAX); expect(serverViewOf(st({ size: 0 })).limit).toBe(1); expect(serverViewOf(st({ size: Number.NaN })).limit).toBe(1);
    // the filter order never makes two views of the same rows look different (cursors are per view)
    expect(JSON.stringify(serverViewOf(st({ filters: { a: "1", b: "2" } })))).toBe(JSON.stringify(serverViewOf(st({ filters: { b: "2", a: "1" } }))));
  });
  it("the query string carries the view and the cursor, encoded", () => {
    const v: ServerView = { tab: "In progress", q: "R-1 & co", filters: { owner: "Ana Silva", sev: "High" }, limit: 50 };
    const q = new URLSearchParams(serverQuery(v, "abc.def"));
    expect([...q.entries()]).toEqual([["limit", "50"], ["tab", "In progress"], ["q", "R-1 & co"], ["owner", "Ana Silva"], ["sev", "High"], ["cursor", "abc.def"]]);
    expect(serverQuery({ tab: null, q: "", filters: {}, limit: 10 }, null)).toBe("limit=10");
  });
});

/** A server list of `n` rows: each page's cursor is where it ends; a cursor not issued is refused (400), as the server does. */
function fakeServer(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({ id: `R-${i + 1}` })); const asked: string[] = []; const issued = new Set<string>(); let failNext: number | null = null;
  const fetchPage = async (dataset: string, query: string): Promise<ServerPage<{ id: string }>> => {
    asked.push(`${dataset}?${query}`);
    if (failNext !== null) { const status = failNext; failNext = null; throw Object.assign(new Error(status === 400 ? "This page link is no longer valid." : "Down"), { status }); }
    const q = new URLSearchParams(query); const limit = Number(q.get("limit")); const cursor = q.get("cursor");
    if (cursor && !issued.has(cursor)) throw Object.assign(new Error("This page link is no longer valid."), { status: 400 });
    const from = cursor ? Number(cursor.split(":")[1]) : 0; const page = rows.slice(from, from + limit);
    const next = from + limit < n ? `${q.get("tab") ?? ""}:${from + limit}` : null; if (next) issued.add(next);
    return { rows: page, next, limit, total: n, matched: n, tabs: null, kpis: { total: n } };
  };
  return { fetchPage, asked, issued, fail: (status: number) => { failNext = status; } };
}
const view = (x: Partial<ServerView> = {}): ServerView => ({ tab: null, q: "", filters: {}, limit: 5, ...x });

describe("paging phase 2: walking a server list by its cursors", () => {
  it("each page starts where the one before ended; a page not reached yet loads the furthest one reachable", async () => {
    const s = fakeServer(23); const pager = new ServerPager(s.fetchPage);
    const ids = (x: { ans: ServerPage<{ id: string }> }) => x.ans.rows.map((r) => r.id);
    const p1 = await pager.load("issues", view(), 1); expect([p1.page, p1.reach, ids(p1)]).toEqual([1, 2, ["R-1", "R-2", "R-3", "R-4", "R-5"]]);
    const p4 = await pager.load("issues", view(), 4); expect([p4.page, p4.reach]).toEqual([2, 3]); // page 4 is not reached yet: page 2
    expect(ids(p4)[0]).toBe("R-6");
    for (let n = 3; n <= 5; n++) await pager.load("issues", view(), n);
    const last = await pager.load("issues", view(), 5); expect([last.page, last.reach, ids(last)]).toEqual([5, 5, ["R-21", "R-22", "R-23"]]); // the last page has no next
    const back = await pager.load("issues", view(), 2); expect([back.page, back.reach, ids(back)[0]]).toEqual([2, 5, "R-6"]); // the pages reached stay reachable
    expect(s.asked.every((q) => q.startsWith("issues?limit=5"))).toBe(true);
  });
  it("another tab, search, filter or page size starts again from page 1, with no cursor of the old view", async () => {
    const s = fakeServer(23); const pager = new ServerPager(s.fetchPage);
    await pager.load("issues", view(), 1); await pager.load("issues", view(), 2);
    for (const v of [view({ tab: "Open" }), view({ q: "x" }), view({ filters: { sev: "High" } }), view({ limit: 10 })]) {
      s.asked.length = 0; const x = await pager.load("issues", v, 3);
      expect(x.page).toBe(1); expect(s.asked).toHaveLength(1); expect(s.asked[0]).not.toContain("cursor=");
    }
    s.asked.length = 0; const other = await pager.load("risks", view(), 2); expect(other.page).toBe(1); expect(s.asked[0]).toBe("risks?limit=5");
  });
  it("a cursor the server refuses (400) starts the view again from page 1, once; any other failure is the caller's to show", async () => {
    const s = fakeServer(23); const pager = new ServerPager(s.fetchPage);
    await pager.load("issues", view(), 1); await pager.load("issues", view(), 2);
    s.issued.clear(); // the server's key changed: every cursor it gave is refused now
    const again = await pager.load("issues", view(), 3); expect([again.page, again.ans.rows[0]]).toEqual([1, { id: "R-1" }]);
    s.fail(400); await expect(pager.load("issues", view(), 1)).rejects.toThrow("no longer valid"); // page 1 has no cursor: nothing to start again from
    await pager.load("issues", view(), 2); s.fail(503); await expect(pager.load("issues", view(), 2)).rejects.toThrow("Down");
  });
});

describe("paging phase 2: the demonstration build's table is unchanged by a server source", () => {
  type Row = { id: string; title: string; status: string };
  const rows: Row[] = Array.from({ length: 30 }, (_, i) => ({ id: `R-${i + 1}`, title: `Synthetic issue ${i + 1}`, status: i % 3 ? "Open" : "Closed" }));
  const cols: DTColumn<Row>[] = [{ key: "id", header: "ID", render: (r) => r.id, value: (r) => r.id }, { key: "title", header: "Title", render: (r) => r.title, value: (r) => r.title }];
  const props = { label: "Issues", rows, rowKey: (r: Row) => r.id, columns: cols, tabs: [{ key: "Open", label: "Open", match: (r: Row) => r.status === "Open" }], searchText: (r: Row) => r.title };
  it("without a server (no API) the table shows its own rows, exactly as without a source", () => {
    expect(serverLists()).toBe(false);
    const plain = html(<DataTable id="t-plain" {...props} />); const sourced = html(<DataTable id="t-plain" {...props} source={{ dataset: "issues" }} />);
    expect(sourced).toBe(plain); expect(plain).toContain("R-1"); expect(plain).toContain("30 rows"); expect(plain).not.toContain("aria-busy");
  });
});
