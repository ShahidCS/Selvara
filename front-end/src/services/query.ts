/* Paging phase 2: one page of a workspace list from the server, GET /api/ws/query/<dataset> (server/ws/query.ts): the rows of the page,
   where the next page starts, the totals, the tab counts and the KPIs, with the server applying the role and scope rules, the tab, the
   search and the filters. Only in the production build (NEXT_PUBLIC_API_MODE=http); the demonstration keeps its in-browser tables. No
   screen reads a list this way yet: phase 3 switches them one module at a time (the shared DataTable's `source`). */
import type { ServerPage } from "@/lib/dataTable";
import { API_BASE, API_MODE, apiFetch } from "./http";

/** Whether lists can be read a page at a time from the server (the production build). */
export const serverLists = (): boolean => API_MODE === "http" && !!API_BASE;
/** One page of a list; `query` is the table's view and cursor (lib/dataTable.ts serverQuery). */
export const queryPage = <T,>(dataset: string, query: string, signal?: AbortSignal): Promise<ServerPage<T>> =>
  apiFetch<ServerPage<T>>(`/ws/query/${encodeURIComponent(dataset)}?${query}`, signal ? { signal } : {});
