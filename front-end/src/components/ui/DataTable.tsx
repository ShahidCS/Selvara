import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { ACTIONS_W, CHECKBOX_W, COLUMN_WIDTHS, COL_DEFAULT, COL_MAX, COL_MIN, saveSessionWidth, sessionWidths } from "@/lib/columnWidths";
import { useLayer } from "@/hooks/useLayer";
import { useData, useModState } from "@/lib/store";
import { useLargeText } from "@/hooks/useLargeText";
import { useServerRows } from "@/hooks/useServerRows";
import type { ExportFilter } from "@/lib/exportDatasets";
import {
  ALL, nextSort, pageInfo, pageWindow, queryRows, selectionState, serverViewOf, toggleAll, toggleOne, type TableState,
} from "@/lib/dataTable";
import { Icon } from "./Icon";
import { Select } from "./Select";

export interface DTColumn<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** The column is left out while this is true for every row (for example a "Proposed" column when nothing is proposed). */
  emptyWhen?: (row: T) => boolean;
  /** Plain value used for sorting and for "Export selected". Without `value` or `sortBy` the column is not sortable; without `value` it is not exported. */
  value?: (row: T) => string | number;
  /** Sort key when the text order is not the natural order (for example Critical, High, Medium, Low). Defaults to `value`. */
  sortBy?: (row: T) => string | number;
  align?: "end";
  /** Hide the header text visually (it stays for screen readers); for action columns. */
  hideHeader?: boolean;
  defaultHidden?: boolean;
  /** Locked columns cannot be hidden from the Columns menu. */
  locked?: boolean;
  /** Keep the cell on one line (IDs such as R-014, short statuses): it never breaks as "R-" / "014" on a narrow screen. */
  nowrap?: boolean;
  /** R13: a muted second line under the cell (a linked control, a role, a size). */
  sub?: (row: T) => ReactNode;
  /** I2: default width in px; otherwise COLUMN_WIDTHS[key] (lib/columnWidths.ts); otherwise an equal share of what is left. */
  width?: number;
  /** A3: this column takes the room the others leave (the title or control statement). Defaults to the `title` or `name` column. */
  grow?: boolean;
  /** Never cut: the column is at least as wide as its widest value on the rows shown (a rating with its label, a due state). The title column gives up the room. */
  fit?: boolean;
}
export interface DTTab<T> { key: string; label: string; match: (row: T) => boolean }
export interface DTFilter<T> {
  key: string; label: string; options: string[]; get: (row: T) => string;
  /** Display text for an option when it differs from its value (for example a framework id and its name). */
  labels?: Record<string, string>;
  /** Match rule for a row that has several values for this field. Defaults to `get(row) === option`. */
  test?: (row: T, option: string) => boolean;
  /** R15: a less-used filter, offered under "+ Add filter" until it is added or has a value. */
  more?: boolean;
}
/** A bulk action on the selected rows (decision D6): only tables with a real bulk action offer selection at all (WS3). */
export interface DTBulk<T> { label: string; icon?: string; run: (rows: T[]) => void; disabled?: boolean; title?: string }
/** WS3: the table's one Export action, in its toolbar: the server builds the file from the list (components/kit/TableExport.tsx). It gets the
 *  table's tab, search and filters, and the rows the table holds (used by the demonstration build only). */
export interface DTExport<T> { run: (filter: ExportFilter, rows: readonly T[]) => void }
export interface DTRowAction<T> { label: string; run: (row: T) => void; /** A reason the action is unavailable; shown and the item is disabled. */ whyNot?: string | null }

export interface DataTableProps<T> {
  /** State key: tab, filters, sort, page, columns and selection persist per id while the app is open. */
  id: string;
  /** Accessible name of the table and of the controls around it. */
  label: string;
  rows: readonly T[];
  rowKey: (row: T) => string;
  columns: DTColumn<T>[];
  tabs?: DTTab<T>[];
  /** Adds a search box. Return the text a row should be found by (names, ids, owners). */
  searchText?: (row: T) => string;
  filters?: DTFilter<T>[];
  bulk?: DTBulk<T>[];
  rowActions?: (row: T) => DTRowAction<T>[];
  onOpen?: (row: T) => void;
  sizes?: number[];
  /** WS3: the table's Export action (useTableExport), or null/absent when the person may not export this table. There is no per-selection
   *  export: the server exports what the table's filter shows (decision D8). */
  export?: DTExport<T> | null;
  /** The other documents this screen exports (a Statement of Applicability, a matrix), offered with the list's own export under the one
   *  Export button. Each runs through its own service, which decides who may export and writes the audit entry. */
  exportMore?: (ExportItem | null | false | undefined)[];
  /** A guided-tour anchor on the Export button. */
  exportTour?: string;
  /** Shown when the list itself is empty (no search or filter on): say what will appear here, e.g. "No events yet". */
  emptyText?: string;
  /** Human name of a row for the "Select …" and "Actions for …" labels (a person's name rather than a user id). Defaults to `rowKey`. */
  rowLabel?: (row: T) => string;
  /** The row shown in a detail panel beside the table: highlighted and marked aria-current. */
  activeKey?: string;
  /** C2: the one next step offered when the list itself is empty ("Add vendor"). */
  emptyAction?: { label: string; run: () => void };
  /** Paging phase 2: in the production build, the table reads its list from the server a page at a time (GET /api/ws/query/<dataset>,
   *  services/query.ts) instead of `rows`: the server applies the tab, the search and the filters, and answers the totals and the tab
   *  counts; the rows keep the list's default order (no column sort). Change `version` after the list changed, to load the page again. The
   *  demonstration build keeps `rows`. No screen sets it yet (phase 3 switches them one module at a time). */
  source?: { dataset: string; version?: number } | null;
}

/** A cell with its optional second line (R13); an empty second line is left out. */
function subOf<T>(c: DTColumn<T>, r: T): ReactNode {
  const sub = c.sub?.(r);
  return sub === null || sub === undefined || sub === "" ? c.render(r) : <><div className="cell-main">{c.render(r)}</div><span className="cell-sub">{sub}</span></>;
}
const initial = (sizes: number[], cols: DTColumn<unknown>[]): TableState => ({
  tab: ALL, q: "", filters: {}, sort: null, page: 1, size: sizes[0], hidden: cols.filter((c) => c.defaultHidden).map((c) => c.key), selected: [],
});

function ColumnsMenu<T>({ id, cols, sizes, close }: { id: string; cols: DTColumn<T>[]; sizes: number[]; close: () => void }) {
  const [st, setSt] = useModState<TableState>(`dt.${id}`, initial(sizes, cols as DTColumn<unknown>[]));
  return (
    <>
      <div className="ph">Columns</div>
      {cols.map((c) => {
        const on = !st.hidden.includes(c.key);
        return (
          <button key={c.key} role="menuitemcheckbox" aria-checked={on} disabled={c.locked}
            onClick={() => setSt({ ...st, hidden: on ? [...st.hidden, c.key] : st.hidden.filter((k) => k !== c.key) })}>
            <Icon name={on ? "check" : "blank"} />{c.header || "Actions"}
          </button>
        );
      })}
      <div className="div" />
      <button role="menuitem" onClick={close}>Done</button>
    </>
  );
}

/** Measurements of one view of a table before its widths are taken as they are (React stops a page at 50 nested updates). */
const MAX_PASSES = 12;
export function DataTable<T>(p: DataTableProps<T>) {
  const L = useLayer();
  const sizes = p.sizes || [10, 25, 50];
  const [st, setSt] = useModState<TableState>(`dt.${p.id}`, initial(sizes, p.columns as DTColumn<unknown>[]));
  const patch = (x: Partial<TableState>) => setSt({ ...st, ...x });
  // paging phase 2: the page from the server (null: the table's own rows, as in the demonstration build)
  const srv = useServerRows<T>(p.source?.dataset ?? null, serverViewOf(st), st.page, p.source?.version ?? 0);
  const held = srv ? srv.rows : p.rows; // the rows the table holds: the selection, the bulk actions and the empty columns work on these

  const cols = p.columns.filter((c) => !st.hidden.includes(c.key) && !(c.emptyWhen && held.length > 0 && held.every(c.emptyWhen)));
  const measureKey = JSON.stringify([st.tab, st.q, st.filters, st.sort, st.page, st.size, held.length, srv?.page, cols.map((c) => c.key)]);
  const tab = p.tabs?.find((t) => t.key === st.tab) || null;
  // I2, I3: fixed column widths (session overrides, then the column's own, then the shared defaults); the rest share what is left
  const [colW, setColW] = useState<Record<string, number>>({});
  useEffect(() => { setColW(sessionWidths(p.id)); }, [p.id]); // eslint-disable-line react-hooks/set-state-in-effect -- read this session's widths once, in the browser
  const baseOf = (c: DTColumn<T>) => c.width ?? COLUMN_WIDTHS[c.key] ?? COL_DEFAULT;
  // The table is as wide as its container (spare room shared in proportion) or as wide as its columns, whichever is more; a wider table
  // scrolls inside its container. Measured in pixels: a percentage width resolves against the wrong box inside the page's flex layout.
  const wrapRef = useRef<HTMLDivElement>(null); const [wrapW, setWrapW] = useState(0);
  useEffect(() => {
    const el = wrapRef.current; if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWrapW(el.clientWidth)); ro.observe(el); return () => ro.disconnect();
  }, []);
  // A3: what must show whole, measured from the rendered rows at the current text size: a column holding status chips is at least as wide
  // as its widest chip, and the Actions column is exactly as wide as its buttons (one action inline, two or more in a "More actions" menu).
  const tblRef = useRef<HTMLTableElement>(null); const [need, setNeed] = useState<Record<string, number>>({});
  // What each column's text needs to show whole, on the rows now rendered (its heading included): used only to move spare room between columns.
  const [want, setWant] = useState<Record<string, number>>({});
  // Within one view of the table (the same rows, page, container width and text size) a column's measured need only grows: a width that is
  // within a pixel or two of its text would otherwise read as cut on one pass and as fitting on the next, and the columns would never settle.
  // `passes` is the backstop: content that still answers differently on every pass keeps the last widths instead of looping until React stops
  // the page (the Audit log did, on wide screens).
  const wantSeen = useRef<{ key: string; vals: Record<string, number>; passes: number }>({ key: "", vals: {}, passes: 0 });
  const dataV = useData(); const largeText = useLargeText(); // re-measure when records change or the text size does
  useLayoutEffect(() => {
    const t = tblRef.current; if (!t) return;
    const next: Record<string, number> = {}; let seenAct = false;
    const full: Record<string, number> = {};
    // the content's own width: its scroll width when it is cut, otherwise the box of its text. Neither depends on the column's width.
    // Content that is not cut never asks for more than the cell has: a value that stretches with its column (a field, a bar, wrapped text)
    // would otherwise ask for a little more on every measurement and the widths would never settle.
    const natural = (cell: HTMLElement, box: HTMLElement) => {
      const one = box.children.length === 1 ? (box.firstElementChild as HTMLElement) : null;
      const cut = box.scrollWidth > box.clientWidth + 1 || (!!one && one.scrollWidth > one.clientWidth + 1);
      const cs = getComputedStyle(cell); const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      if (cut) {
        // The box's scroll width is the text's only when the box itself is cut; when only the element inside is, it is the column's own width
        // and says nothing about the text. An element capped by its own max-width stays cut however wide the column is: it asks for its cap.
        const boxCut = box.scrollWidth > box.clientWidth + 1; const mw = one ? getComputedStyle(one).maxWidth : "";
        const cap = mw.endsWith("px") ? parseFloat(mw) : Infinity;
        const capped = !!one && !boxCut && one.offsetWidth < box.clientWidth - 1; // it does not fill its box, so the column is not what cuts it
        const own = !one ? 0 : capped ? one.offsetWidth : Math.min(one.scrollWidth, cap);
        return Math.ceil((boxCut ? Math.max(Math.min(box.scrollWidth, cap), own) : own) + pad) + 2;
      }
      const r = document.createRange(); r.selectNodeContents(box);
      return Math.min(Math.ceil(r.getBoundingClientRect().width + pad) + 2, Math.floor(cell.getBoundingClientRect().width));
    };
    t.querySelectorAll<HTMLElement>("thead th[data-k]").forEach((th) => { const k = th.dataset.k as string; full[k] = Math.max(full[k] || 0, natural(th, (th.firstElementChild as HTMLElement) || th)); });
    t.querySelectorAll<HTMLElement>("tbody td[data-k]").forEach((td) => {
      const k = td.dataset.k as string; let w = 0;
      if (k !== "act") full[k] = Math.max(full[k] || 0, natural(td, td.querySelector<HTMLElement>(".dt-c") || td));
      if (k === "act") { const a = td.querySelector<HTMLElement>(".dt-c-act"); w = a && a.childNodes.length ? a.scrollWidth : 0; seenAct = true; }
      else {
        const chips = td.querySelectorAll<HTMLElement>(".chip"); if (!chips.length) return;
        // a cell of chips only (a status, or a status and a marker such as "Draft"): the whole group; a chip beside other text: the chip itself
        const root = td.querySelector<HTMLElement>(".cell-main") || td.querySelector<HTMLElement>(".dt-c");
        let rest = root?.textContent || ""; chips.forEach((ch) => { rest = rest.replace(ch.textContent || "", ""); });
        // the chips' own widths plus the gaps between them: never the cell's width, so a wider column cannot make the next measurement wider
        if (root && !rest.trim()) { const list = [...chips]; w = list.reduce((a, ch, i) => a + ch.scrollWidth + (i ? Math.max(0, ch.getBoundingClientRect().left - list[i - 1].getBoundingClientRect().right) : 0), 0); }
        else {
          // a chip after a short value (a score, an icon): that value and the chip; after long text (a title): the chip alone, so a title
          // column is never sized by its text
          const left = root ? root.getBoundingClientRect().left : 0;
          chips.forEach((ch) => { const off = ch.getBoundingClientRect().left - left; w = Math.max(w, ch.scrollWidth + (off > 0 && off <= 64 ? off : 0)); });
        }
      }
      if (!w) return;
      const cs = getComputedStyle(td); const total = Math.ceil(w + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)) + 2;
      if (total > (next[k] || 0)) next[k] = total;
    });
    if (seenAct) next.act = Math.max(next.act || 0, ACTIONS_W); // at least the width of its "Actions" header, also when no row has an action
    const keys = Object.keys(next);
    const viewKey = `${measureKey}|${wrapW}|${largeText}|${dataV}`;
    const passes = wantSeen.current.key === viewKey ? wantSeen.current.passes + 1 : 0;
    if (passes > MAX_PASSES) return;
    if (wantSeen.current.key === viewKey) for (const k of Object.keys(wantSeen.current.vals)) full[k] = Math.max(full[k] || 0, wantSeen.current.vals[k]);
    wantSeen.current = { key: viewKey, vals: full, passes };
    const fk = Object.keys(full);
    if (keys.length !== Object.keys(need).length || keys.some((k) => next[k] !== need[k])) setNeed(next); // eslint-disable-line react-hooks/set-state-in-effect -- a layout measurement, set only when it changed (no loop: the measured sizes do not depend on the column widths)
    if (fk.length !== Object.keys(want).length || fk.some((k) => full[k] !== want[k])) setWant(full); // a layout measurement, set only when it changed
  }, [need, want, measureKey, wrapW, largeText, dataV]);
  // When the default widths do not fit, they shrink together (to 70% at most); only a table that still does not fit scrolls. A column the
  // person resized keeps exactly their width; the Actions column is as wide as its buttons; a chip column never shrinks below its widest
  // chip (A3). Spare room goes to the title column.
  const fixedW = (p.bulk?.length ? CHECKBOX_W : 0) + (p.rowActions ? ACTIONS_W : 0); // the checkbox column shows only when the table has a bulk action
  const fixedOf = (c: DTColumn<T>): number | null => colW[c.key] ?? (c.key === "act" ? (need.act ?? baseOf(c)) : null);
  const growKey = (cols.find((c) => c.grow) || cols.find((c) => (c.key === "title" || c.key === "name") && c.grow !== false))?.key;
  const grows = (c: DTColumn<T>) => c.key === growKey && fixedOf(c) === null;
  const flex = cols.filter((c) => fixedOf(c) === null);
  const keptW = fixedW + cols.reduce((a, c) => a + (fixedOf(c) ?? 0), 0);
  // The widths are planned twice at most: with the never-cut columns at their full width, and, if the table would then be wider than its
  // container, without that rule, so a narrow window keeps every column in view as before and a wide one shows the ratings whole.
  const plan = (useFit: boolean) => {
    const minOf = (c: DTColumn<T>) => Math.max(need[c.key] ?? 0, useFit && c.fit ? Math.min(want[c.key] ?? 0, COL_MAX) : 0);
  // The other text columns shrink first (to 70% at most), then the title column (A3: the title keeps the room the others leave). A chip
  // column whose share would cut its chip is pinned at its chip width and the rest share what is left.
  // A table with a never-cut column lets its title give up more room (to half) before the table scrolls: a rating's label matters more than
  // the end of a title, which the tooltip still shows in full.
  const growFloor = useFit && cols.some((c) => c.fit) ? 0.5 : 0.7;
  const pinned = new Set<string>(); let scale = 1, growScale = 1;
  for (let i = 0; i < 4; i++) {
    const free = flex.filter((c) => !pinned.has(c.key) && !grows(c));
    const pinW = flex.filter((c) => pinned.has(c.key)).reduce((a, c) => a + minOf(c), 0);
    const growBase = flex.filter(grows).reduce((a, c) => a + baseOf(c), 0);
    const scalable = free.reduce((a, c) => a + baseOf(c), 0);
    const room = wrapW - keptW - pinW;
    scale = wrapW && scalable && scalable + growBase > room ? Math.max(0.7, (room - growBase) / scalable) : 1;
    growScale = wrapW && growBase && scalable * scale + growBase > room ? Math.max(growFloor, (room - scalable * scale) / growBase) : 1;
    const more = free.filter((c) => Math.floor(baseOf(c) * scale) < minOf(c));
    if (!more.length) break; more.forEach((c) => pinned.add(c.key));
  }
  const own = (c: DTColumn<T>) => fixedOf(c) ?? (pinned.has(c.key) ? minOf(c) : Math.max(minOf(c), Math.floor(baseOf(c) * (grows(c) ? growScale : scale))));
  const sumW = fixedW + cols.reduce((a, c) => a + own(c), 0);
  const spare = growKey && colW[growKey] === undefined && wrapW > sumW ? wrapW - sumW : 0;
  const startW = (c: DTColumn<T>) => own(c) + (c.key === growKey ? spare : 0);
  // A table with no title column to take the spare room: the room first goes to the columns whose text is cut, and what is left is shared
  // in proportion, as the browser would share it. (Without this the browser shares all of it evenly, wherever the text is cut.)
  const loose = !spare && wrapW > sumW ? wrapW - sumW : 0;
  const open = (c: DTColumn<T>) => fixedOf(c) === null;
  const short = (c: DTColumn<T>) => (loose && open(c) && want[c.key] !== undefined ? Math.max(0, Math.min(want[c.key], COL_MAX) - startW(c)) : 0);
  const shortAll = loose ? cols.reduce((a, c) => a + short(c), 0) : 0; const given = Math.min(loose, shortAll);
  const topped = (c: DTColumn<T>) => startW(c) + (given > 0 ? (short(c) * given) / shortAll : 0);
  const openAll = loose ? cols.reduce((a, c) => a + (open(c) ? topped(c) : 0), 0) : 0;
  const firstW = (c: DTColumn<T>) => (loose && open(c) && openAll ? topped(c) + ((loose - given) * topped(c)) / openAll : startW(c));
  // Spare room goes where text is cut: a column wider than its text gives up what it does not use, in proportion, to the columns whose
  // text does not fit. Nothing is taken from a column the person resized, from Actions, or from a column that has no measurement yet, and
  // no column drops below its text, its heading or its chips. When no text is cut, the widths are exactly as before.
  const movable = (c: DTColumn<T>) => fixedOf(c) === null && want[c.key] !== undefined;
  const lack = (c: DTColumn<T>) => (movable(c) ? Math.max(0, Math.min(want[c.key], COL_MAX) - firstW(c)) : 0);
  const extra = (c: DTColumn<T>) => (movable(c) ? Math.max(0, firstW(c) - Math.max(want[c.key], minOf(c), COL_MIN)) : 0);
  const lackAll = cols.reduce((a, c) => a + lack(c), 0); const extraAll = cols.reduce((a, c) => a + extra(c), 0);
  const moved = Math.min(lackAll, extraAll);
  return (c: DTColumn<T>) => (moved > 0 ? Math.floor(firstW(c) + (lack(c) * moved) / lackAll - (extra(c) * moved) / extraAll) : firstW(c));
  };
  const fitPlan = plan(true);
  const widthOf = cols.some((c) => c.fit) && wrapW > 0 && fixedW + cols.reduce((a, c) => a + fitPlan(c), 0) > wrapW + 1 ? plan(false) : fitPlan;
  const resizeTo = (key: string, px: number, save: boolean) => {
    const w = Math.round(Math.min(COL_MAX, Math.max(COL_MIN, px)));
    setColW((m) => ({ ...m, [key]: w })); if (save) saveSessionWidth(p.id, key, w);
  };
  const valueOf = (key: string) => { const c = p.columns.find((x) => x.key === key); return c?.sortBy || c?.value; };
  const rows = srv ? srv.rows : queryRows(p.rows, { tab, search: p.searchText ? { q: st.q || "", text: p.searchText } : null, filters: (p.filters || []).map((f) => ({ key: f.key, get: f.get, test: f.test ? (r: T, want: string) => f.test!(r, want) : undefined })), state: st, value: valueOf });
  const shown = srv ? srv.matched : rows.length; const of = srv ? srv.total : p.rows.length; // how many match the view, of how many
  const info = srv ? pageInfo(srv.matched, srv.page, st.size) : pageInfo(rows.length, st.page, st.size);
  const pageRows = srv ? srv.rows : rows.slice(info.from ? info.from - 1 : 0, info.to);
  const pageIds = pageRows.map(p.rowKey);
  const live = new Set(held.map(p.rowKey));
  const selected = st.selected.filter((id) => live.has(id));
  const sel = selectionState(pageIds, selected);
  const selectable = !!p.bulk?.length; // WS3: selection only where a real bulk action exists
  // "Clear filters" is offered only for a search or a filter chip; a status tab is not a filter to clear (it has its own All tab)
  const filtered = !!(st.q || "").trim() || Object.values(st.filters).some((v) => v && v !== ALL);
  const nameOf = p.rowLabel || p.rowKey;
  const reset = () => patch({ q: "", filters: {}, page: 1, added: [] });
  // R15: filters marked `more` stay under "+ Add filter" until added (or set); the visible sort label opens a sort menu
  const added = st.added || [];
  const shownFilter = (f: DTFilter<T>) => !f.more || added.includes(f.key) || (st.filters[f.key] && st.filters[f.key] !== ALL);
  const hiddenFilters = (p.filters || []).filter((f) => !shownFilter(f));
  const canSort = (c: DTColumn<T>) => !srv && !!(c.value || c.sortBy); // a server list keeps its default order
  const sortable = p.columns.filter(canSort);
  const sortCol = st.sort && !srv ? p.columns.find((c) => c.key === st.sort!.key) : null;
  const tabCount = (t: DTTab<T>) => (srv ? (t.key === ALL ? srv.total : srv.tabs?.[t.key] ?? 0) : p.rows.filter(t.match).length);
  // a page not reached yet cannot be opened directly on a server list (each page starts where the one before ended)
  const reach = srv ? srv.reach : Infinity;
  const addFilter = (ev: React.MouseEvent) => L.popover(ev, (close) => (
    <>{hiddenFilters.map((f) => <button key={f.key} role="menuitem" onClick={() => { close(); patch({ added: [...added, f.key] }); }}>{f.label}</button>)}</>
  ), { label: "Add filter", align: "start" });
  const sortMenu = (ev: React.MouseEvent) => L.popover(ev, (close) => (
    <>
      <div className="ph">Sort by</div>
      <button role="menuitemradio" aria-checked={!st.sort} onClick={() => { close(); patch({ sort: null, page: 1 }); }}><Icon name={!st.sort ? "check" : "blank"} />Default order</button>
      {sortable.flatMap((c) => (["asc", "desc"] as const).map((dir) => {
        const on = st.sort?.key === c.key && st.sort.dir === dir;
        return <button key={c.key + dir} role="menuitemradio" aria-checked={on} onClick={() => { close(); patch({ sort: { key: c.key, dir }, page: 1 }); }}><Icon name={on ? "check" : "blank"} />{c.header}, {dir === "asc" ? "ascending" : "descending"}</button>;
      }))}
    </>
  ), { label: "Sort rows", role: "menu" });

  const headCb = useRef<HTMLInputElement>(null);
  useEffect(() => { if (headCb.current) headCb.current.indeterminate = sel === "some"; }, [sel]);

  const pickFilter = (ev: React.MouseEvent, f: DTFilter<T>) => L.popover(ev, (close) => (
    <>
      {[ALL, ...f.options].map((o) => {
        const on = (st.filters[f.key] || ALL) === o;
        return <button key={o} role="option" aria-selected={on} onClick={() => { patch({ filters: { ...st.filters, [f.key]: o }, page: 1 }); close(); }}><Icon name={on ? "check" : "blank"} />{f.labels?.[o] ?? o}</button>;
      })}
    </>
  ), { role: "listbox", label: f.label, align: "start" });

  const rowMenu = (ev: React.MouseEvent, r: T) => {
    const acts = p.rowActions?.(r) || [];
    L.popover(ev, (close) => (
      <>{acts.map((a) => <button key={a.label} role="menuitem" disabled={!!a.whyNot} title={a.whyNot || undefined} onClick={() => { close(); a.run(r); }}>{a.label}</button>)}</>
    ), { label: `Actions for ${nameOf(r)}` });
  };

  /** WS3: what the table shows (tab, search, filters), sent with the export so the server applies the same view to its own list. */
  const exportNow = () => p.export?.run({ tab: st.tab && st.tab !== ALL ? st.tab : null, q: (st.q || "").trim(), filters: Object.fromEntries(Object.entries(st.filters).filter(([, v]) => v && v !== ALL)) }, srv ? [] : p.rows);

  const onRowClick = (e: React.MouseEvent, r: T) => {
    if (!p.onOpen || (e.target as HTMLElement).closest("button,a,input,select,label,textarea")) return;
    p.onOpen(r);
  };
  const onRowKey = (e: React.KeyboardEvent, r: T) => {
    if (!p.onOpen || e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); p.onOpen(r); }
  };

  const span = cols.length + (selectable ? 1 : 0) + (p.rowActions ? 1 : 0);
  return (
    <div className="dt">
      {p.tabs ? (
        <div className="dt-tabs"><div className="tabs" role="tablist" aria-label={`${p.label} status`}>
          {[{ key: ALL, label: ALL, match: () => true } as DTTab<T>, ...p.tabs].map((t) => (
            <button key={t.key} className="tab" role="tab" aria-selected={st.tab === t.key} onClick={() => patch({ tab: t.key, page: 1 })}>
              {t.label} <span className="dt-n">{tabCount(t)}</span>
            </button>
          ))}
        </div></div>
      ) : null}

      <div className="dt-bar" role="group" aria-label={`${p.label} filters`}>
        {p.searchText ? (
          <label className="dt-search"><span className="vh">Search {p.label}</span><Icon name="search" />
            <input type="search" className="dt-search-in" placeholder="Search" value={st.q || ""} onChange={(e) => patch({ q: e.target.value, page: 1 })} />
          </label>
        ) : null}
        {(p.filters || []).filter(shownFilter).map((f) => {
          const v = st.filters[f.key] || ALL;
          return (
            <button key={f.key} className={`fchip${v !== ALL ? " on" : ""}`} aria-haspopup="listbox" onClick={(e) => pickFilter(e, f)}>
              {f.label}: <b>{f.labels?.[v] ?? v}</b><Icon name="chevd" />
            </button>
          );
        })}
        {hiddenFilters.length ? <button className="fchip add" aria-haspopup="menu" onClick={addFilter}><Icon name="plus" />Add filter</button> : null}
        {filtered ? <button className="btn btn-ghost sm" onClick={reset}>Clear filters</button> : null}
        <span className="dt-spacer" />
        <span className="dt-end"><span className="dt-sum vh" role="status" aria-live="polite">{srv?.loading && !srv.rows.length ? "Loading rows" : shown === of ? `${shown} row${shown === 1 ? "" : "s"}` : `${shown} of ${of} row${of === 1 ? "" : "s"}`}{sortCol ? `, sorted by ${sortCol.header}` : ""}</span>
        {sortable.length ? <button className="dt-sortbtn" aria-haspopup="menu" onClick={sortMenu}><span className="dt-sortlbl">Sorted by <b>{sortCol ? sortCol.header : "default order"}</b></span><span className="vh">{sortCol ? `, ${st.sort!.dir === "asc" ? "ascending" : "descending"}` : ""}. Change sort</span><Icon name="swap" /></button> : null}
        <ExportMenu sm of={p.label} tour={p.exportTour} items={[p.export ? (p.exportMore?.length ? { label: `List of ${p.label.toLowerCase()}`, note: `${shown} shown, with current filters`, format: "CSV", run: exportNow } : { label: "Export", run: exportNow }) : null, ...(p.exportMore || [])]} />
        <button className="icon-btn" aria-label="Columns" aria-haspopup="menu" onClick={(e) => L.popover(e, (close) => <ColumnsMenu id={p.id} cols={p.columns} sizes={sizes} close={close} />, { label: "Columns" })}><Icon name="rows" /></button></span>
      </div>

      {/* WS3: the bulk actions sit in the table's own toolbar row while rows are selected (never a floating bar, never an export) */}
      {selectable && selected.length ? (
        <div className="dt-selbar" role="toolbar" aria-label={`Actions for ${selected.length} selected`}>
          <span className="dt-selbar-n" role="status" aria-live="polite">{selected.length} selected</span>
          {(p.bulk || []).map((b) => (
            <button key={b.label} type="button" className="btn btn-secondary sm" disabled={b.disabled} title={b.title} onClick={() => b.run(held.filter((r) => selected.includes(p.rowKey(r))))}>{b.icon ? <Icon name={b.icon} /> : null}{b.label}</button>
          ))}
          <button type="button" className="btn btn-ghost sm" onClick={() => patch({ selected: [] })}><Icon name="x" />Clear selection</button>
        </div>
      ) : null}

      <div className="tbl-wrap" ref={wrapRef}>
        <table ref={tblRef} className="tbl dt-fixed" aria-label={p.label} aria-busy={srv?.loading || undefined} style={{ width: Math.max(wrapW, fixedW + cols.reduce((a, c) => a + widthOf(c), 0)) || undefined }}>
          <colgroup>
            {selectable ? <col style={{ width: CHECKBOX_W }} /> : null}
            {cols.map((c) => <col key={c.key} style={{ width: widthOf(c) }} />)}
            {p.rowActions ? <col style={{ width: ACTIONS_W }} /> : null}
          </colgroup>
          <thead>
            <tr>
              {selectable ? (
                <th scope="col" className="dt-cb"><label className="dt-cb-hit"><input ref={headCb} type="checkbox" aria-label="Select all rows" checked={sel === "all"} onChange={() => patch({ selected: toggleAll(pageIds, selected) })} /></label></th>
              ) : null}
              {cols.map((c) => {
                const s = st.sort && st.sort.key === c.key ? st.sort.dir : null;
                return (
                  <th key={c.key} data-k={c.key} scope="col" className={`${c.align === "end" ? "r " : ""}${c.nowrap ? "nw " : ""}${canSort(c) ? "sortable" : ""}`} aria-sort={canSort(c) ? (s === "asc" ? "ascending" : s === "desc" ? "descending" : "none") : undefined}>
                    {canSort(c) ? (
                      <button className="th-sort" onClick={() => patch({ sort: nextSort(st.sort, c.key), page: 1 })}>
                        {c.header}<Icon name="chevd" className={`th-car${s ? " on" : ""}${s === "asc" ? " up" : ""}`} />
                      </button>
                    ) : c.hideHeader ? <span className="vh">{c.header}</span> : c.header || <span className="vh">{c.key === "act" ? "Actions" : c.key}</span>}
                    <ColResizer header={c.header} width={widthOf(c)} onResize={(px, save) => resizeTo(c.key, px, save)} />
                  </th>
                );
              })}
              {p.rowActions ? <th scope="col" className="r dt-act">Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr><td colSpan={span} className="dt-empty">{/* H2: "no results" only when a search or filter is on; otherwise there is simply nothing yet */}
                {/* C2: no results echo the search and offer to clear it, with a suggestion; an empty list says why and offers one next step */}
                {srv?.error ? (
                  <span role="alert">{srv.error}{" "}<button type="button" className="linkbtn inline" onClick={srv.retry}>Try again</button></span>
                ) : srv?.loading ? <span role="status">Loading {p.label.toLowerCase()}…</span>
                : (st.q || "").trim() ? (
                  <span role="status">No results for “{(st.q || "").trim()}”{Object.values(st.filters).some((v) => v && v !== ALL) || tab ? " in this view" : ""}. Check the spelling, or search for a shorter word or an ID.{" "}
                    <button type="button" className="linkbtn inline" onClick={() => patch({ q: "", page: 1 })}>Clear search</button>
                    {Object.values(st.filters).some((v) => v && v !== ALL) ? <>{" "}<button type="button" className="linkbtn inline" onClick={reset}>Clear all filters</button></> : null}</span>
                ) : filtered ? <span role="status">Nothing matches these filters. Try fewer filters. <button type="button" className="linkbtn inline" onClick={reset}>Clear filters</button></span>
                  : tab ? <span>Nothing is {tab.label.toLowerCase()} right now. <button type="button" className="linkbtn inline" onClick={() => patch({ tab: ALL, page: 1 })}>Show all</button></span>
                  : <span>{p.emptyText || "Nothing here yet."}{p.emptyAction ? <>{" "}<button type="button" className="linkbtn inline" onClick={p.emptyAction.run}>{p.emptyAction.label}</button></> : null}</span>}</td></tr>
            ) : pageRows.map((r) => {
              const id = p.rowKey(r); const on = selected.includes(id);
              return (
                <tr key={id} className={`${p.onOpen ? "clickable" : ""}${on ? " dt-sel" : ""}${p.activeKey === id ? " cur" : ""}`} aria-current={p.activeKey === id ? "true" : undefined}
                  tabIndex={p.onOpen ? 0 : undefined} onClick={(e) => onRowClick(e, r)} onKeyDown={(e) => onRowKey(e, r)}>
                  {selectable ? <td className="dt-cb"><label className="dt-cb-hit"><input type="checkbox" aria-label={`Select ${nameOf(r)}`} checked={on} onChange={() => patch({ selected: toggleOne(id, selected) })} /></label></td> : null}
                  {cols.map((c) => { const t = c.value ? String(c.value(r)) : undefined; return <td key={c.key} data-k={c.key} className={[c.align === "end" ? "r" : "", c.nowrap ? "nw" : ""].filter(Boolean).join(" ") || undefined}><div className={c.key === "act" ? "dt-c dt-c-act" : "dt-c"} title={c.key === "act" ? undefined : t}>{subOf(c, r)}</div></td>; })}
                  {p.rowActions ? <td className="r dt-act"><button className="icon-btn" aria-label={`Actions for ${nameOf(r)}`} aria-haspopup="menu" onClick={(e) => rowMenu(e, r)}><Icon name="more" /></button></td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {info.total ? <div className="dt-foot">
        <span className="dt-sum">{info.total ? `Showing ${info.from} to ${info.to} of ${info.total}` : "No rows"}</span>
        <nav className="pg" aria-label="Pagination">
          <button className="pg-b" aria-label="Previous page" disabled={info.page <= 1} onClick={() => patch({ page: info.page - 1 })}><Icon name="chevl" /></button>
          {pageWindow(info.page, info.pages).map((n, i) => n === null ? <span key={"g" + i} className="pg-gap" aria-hidden="true">…</span> : (
            <button key={n} className="pg-b" aria-label={`Page ${n}`} aria-current={n === info.page ? "page" : undefined} disabled={n > reach} title={n > reach ? "Open the pages before it first" : undefined} onClick={() => patch({ page: n })}>{n}</button>
          ))}
          <button className="pg-b" aria-label="Next page" disabled={info.page >= info.pages || info.page >= reach} onClick={() => patch({ page: info.page + 1 })}><Icon name="chevron" /></button>
        </nav>
        <label className="dt-rows">Rows
          <Select compact inline value={st.size} onChange={(e) => patch({ size: Number(e.target.value), page: 1 })}>{sizes.map((n) => <option key={n} value={n}>{n}</option>)}</Select>
        </label>
      </div> : null}
    </div>
  );
}

/** I3: the handle on a column's right edge. Drag it, or focus it and use ArrowLeft and ArrowRight (16 px a step), to resize the column for
 *  this session. A focusable separator, as WAI-ARIA describes for a window splitter. */
function ColResizer({ header, width, onResize }: { header: string; width: number; onResize: (px: number, save: boolean) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const down = (e: RPointerEvent<HTMLSpanElement>) => {
    e.preventDefault(); e.stopPropagation();
    const th = e.currentTarget.parentElement as HTMLElement;
    start.current = { x: e.clientX, w: th.getBoundingClientRect().width }; e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: RPointerEvent<HTMLSpanElement>) => { if (start.current) onResize(start.current.w + e.clientX - start.current.x, false); };
  const up = (e: RPointerEvent<HTMLSpanElement>) => { if (!start.current) return; onResize(start.current.w + e.clientX - start.current.x, true); start.current = null; };
  const key = (e: RKeyboardEvent<HTMLSpanElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault(); e.stopPropagation();
    const th = e.currentTarget.parentElement as HTMLElement;
    onResize(th.getBoundingClientRect().width + (e.key === "ArrowRight" ? 16 : -16), true);
  };
  return <span className="col-rs" role="separator" aria-orientation="vertical" aria-label={`Resize column ${header}`} aria-valuenow={Math.round(width)} aria-valuemin={COL_MIN} aria-valuemax={COL_MAX} tabIndex={0}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start.current = null; }} onKeyDown={key} onClick={(e) => e.stopPropagation()} />;
}

/** An action shown as its icon. Its label opens out on hover and on keyboard focus, and always shows where there is no hover (a touch
 *  screen); the accessible name is always the full label. For low-consequence actions only (view, download, export, edit): a decision such
 *  as approve, deny or revoke keeps a visible label. */
export function IconAction({ icon, label, name, onClick, sm, disabled, title, tour, popup }: { icon: string; label: string; /** The accessible name when the label alone is not enough ("Export Controls"). */ name?: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; sm?: boolean; disabled?: boolean; title?: string; tour?: string; popup?: boolean }) {
  return <button type="button" className={`btn btn-secondary ix${sm ? " sm" : ""}`} aria-label={name || label} aria-haspopup={popup ? "menu" : undefined} data-tour={tour} disabled={disabled} title={title} onClick={onClick}><Icon name={icon} /><span className="ix-l">{label}</span></button>;
}

/** Everything a screen exports, under one Export button: one document exports at once, two or more open a menu. Who may export, the step-up
 *  and the audit entry stay with each item's own service. */
export interface ExportItem { label: string; run: () => void; whyNot?: string | null; /** What the file holds, in a few words ("141 shown, with current filters"). */ note?: string; /** The file's format, shown at the end of the row ("CSV"). */ format?: string }
export function ExportMenu({ items, of, sm, tour }: { items: (ExportItem | null | false | undefined)[]; /** What is exported, for the button's name ("Export Controls"). */ of: string; sm?: boolean; tour?: string }) {
  const L = useLayer();
  const list = items.filter(Boolean) as ExportItem[];
  if (!list.length) return null;
  if (list.length === 1) return <span className="dt-export"><IconAction icon="download" label={list[0].label} name={list[0].label === "Export" ? `Export ${of}` : list[0].label} sm={sm} tour={tour} disabled={!!list[0].whyNot} title={list[0].whyNot || undefined} onClick={list[0].run} /></span>;
  const open = (ev: React.MouseEvent) => L.popover(ev, (close) => (
    <><div className="ph">Export</div>{list.map((a) => (
      <button key={a.label + (a.format ?? "")} type="button" role="menuitem" className="xm-i" disabled={!!a.whyNot} title={a.whyNot || undefined} onClick={() => { close(); a.run(); }}>
        <Icon name="download" /><span className="xm-t">{a.label}{a.note ? <span className="xm-n">{a.note}</span> : null}</span>{a.format ? <span className="xm-f">{a.format}</span> : null}
      </button>
    ))}</>
  ), { label: `Export ${of}`, role: "menu" });
  return <span className="dt-export"><IconAction icon="download" label="Export" name={`Export ${of}`} sm={sm} tour={tour} popup onClick={open} /></span>;
}

/** A3: the actions of one table row. One action shows as a button; two or more fold into a "More actions" menu, so the Actions column stays
 *  narrow and the row's status and title keep their room. An unavailable action stays in the list, disabled, with its reason. */
export interface RowAction { label: string; run: () => void; icon?: string; /** The button's or item's accessible name when the label alone is not enough ("Revoke key Build bot"). */ name?: string; whyNot?: string | null; primary?: boolean }
export function RowActions({ of, actions, tour }: { /** The row's name, for "More actions for …". */ of: string; actions: (RowAction | null | false | undefined)[]; /** A guided-tour anchor on the button. */ tour?: string }) {
  const L = useLayer();
  const list = actions.filter(Boolean) as RowAction[];
  if (!list.length) return null;
  if (list.length === 1) {
    const a = list[0];
    return <button type="button" className={`btn ${a.primary ? "btn-primary" : "btn-ghost"} sm`} data-tour={tour} aria-label={a.name} disabled={!!a.whyNot} title={a.whyNot || undefined} onClick={a.run}>{a.icon ? <Icon name={a.icon} /> : null}{a.label}</button>;
  }
  const open = (ev: React.MouseEvent) => L.popover(ev, (close) => (
    <>{list.map((a) => (
      <button key={a.label} type="button" role="menuitem" aria-label={a.name} disabled={!!a.whyNot} title={a.whyNot || undefined} onClick={() => { close(); a.run(); }}>
        <Icon name={a.icon || "blank"} />{a.label}{a.whyNot ? <span className="vh">, unavailable: {a.whyNot}</span> : null}
      </button>
    ))}</>
  ), { label: `More actions for ${of}`, role: "menu" });
  return <button type="button" className="icon-btn" data-tour={tour} aria-label={`More actions for ${of}`} aria-haspopup="menu" title="More actions" onClick={open}><Icon name="more" /></button>;
}
