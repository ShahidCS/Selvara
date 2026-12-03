import { useEffect, useState } from "react";
import { ServerPager, type ServerPage, type ServerView } from "@/lib/dataTable";
import { ApiError } from "@/services/http";
import { queryPage, serverLists } from "@/services/query";

/** Paging phase 2: one page of a table that reads its list from the server (the shared DataTable's `source`): the page's rows, the page
 *  shown and how far the pages reached go, the list's total and how many match the view, the tab counts, and whether it is loading or
 *  failed. Null in the demonstration build (no server: the table keeps its own rows) or without a dataset. */
export interface ServerRows<T> {
  rows: T[]; page: number; reach: number; total: number; matched: number; tabs: Record<string, number> | null;
  loading: boolean; error: string | null; retry: () => void;
}
const LOAD_FAILED = "This list could not be loaded. Try again.";
/** Waits this long after the last change before asking, so typing in the search box asks once for the words typed. */
const PAUSE_MS = 150;

export function useServerRows<T>(dataset: string | null, view: ServerView, page: number, version = 0): ServerRows<T> | null {
  const on = !!dataset && serverLists();
  const key = on ? JSON.stringify([dataset, view, version]) : "";
  const [pager] = useState(() => new ServerPager<T>(queryPage));
  const [tries, setTries] = useState(0);
  const [got, setGot] = useState<{ key: string; want: number; tries: number; page: number; reach: number; ans: ServerPage<T> | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    const [ds, v] = JSON.parse(key) as [string, ServerView];
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      pager.load(ds, v, page, ctl.signal).then(
        (x) => { if (!ctl.signal.aborted) setGot({ key, want: page, tries, page: x.page, reach: x.reach, ans: x.ans, error: null }); },
        (e) => { if (!ctl.signal.aborted) setGot({ key, want: page, tries, page, reach: 1, ans: null, error: e instanceof ApiError && e.message ? e.message : LOAD_FAILED }); });
    }, PAUSE_MS);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [key, page, tries, pager]);
  if (!on) return null;
  const cur = got && got.key === key ? got : null; // what was loaded for this view: it stays on screen while another page loads
  return {
    rows: cur?.ans?.rows ?? [], page: cur?.page ?? 1, reach: cur?.reach ?? 1, total: cur?.ans?.total ?? 0, matched: cur?.ans?.matched ?? 0, tabs: cur?.ans?.tabs ?? null,
    loading: !cur || cur.want !== page || cur.tries !== tries, error: cur?.error ?? null, retry: () => setTries((n) => n + 1),
  };
}
