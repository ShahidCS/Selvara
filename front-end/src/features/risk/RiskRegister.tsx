/* Risk register tab (source renderRiskReg, lines 2559-2603). */
import { riskNextStep } from "@/lib/insights";
import { DataTable, type DTColumn, Select } from "@/components/ui";
import { DATA } from "@/lib/data";
import { Ib, Lb, RBANDS, RISK_STATUSES, riskOpen, riskPriority, riskRatingOf, sCur, sInh, sRes } from "@/lib/risk";
import { useModState } from "@/lib/store";
import { myMemberId } from "@/components/kit/MemberSelect";
import { wsMeta } from "@/services/ws";
import { API_ON } from "@/lib/rbac";
import { K_RF, K_SEL, RF_INIT, RiskFilter, riskClearFilters, riskOpenDetail } from "./nav";
import { RiskStatusChip, ScoreBars } from "./RiskBits";
import PendingImports from "./PendingImports";
import RiskDetail from "./RiskDetail";
import { norm } from "@/lib/dataTable";
import { SodError } from "@/lib/sod";
import { useLayer } from "@/hooks/useLayer";
import { useTableExport } from "@/components/kit/TableExport";
import { demoPeople, openBulkAssign } from "@/components/kit/BulkAssign";
import { runBulk } from "@/services/bulk";
import * as svc from "./services/risks";

function Sel({ id, val, opts, label, set }: { id: keyof RiskFilter; val: string; opts: string[]; label: string; set: (v: string) => void }) {
  return (
    <label className="field" style={{ flex: "1 1 130px", margin: 0 }}><span className="flab">{label}</span>
      <Select id={`rf-${id}`} value={val} onChange={(e) => set(e.target.value)}>
        <option value="all">All</option>{opts.map((o) => <option key={o} value={o}>{o}</option>)}
      </Select></label>
  );
}

type Risk = (typeof DATA.risks)[number];
const COLS: DTColumn<Risk>[] = [
  { key: "id", fit: true, header: "ID", nowrap: true, locked: true, width: 90, value: (r) => r.id, render: (r) => <span className="strong num">{r.id}</span> },
  { key: "title", header: "Risk", locked: true, value: (r) => r.title, render: (r) => <span className="strong">{r.title}</span> },
  // one field per column (uniform row height): these three were a second line under the title. Category shows by default in place of Team (owner decision 2026-12-22); Team, Parent risk and Source are in the Columns menu, so Status stays in view at 1280px
  { key: "cat", header: "Category", width: 130, value: (r) => r.cat, render: (r) => r.cat },
  { key: "parent", header: "Parent risk", nowrap: true, width: 110, defaultHidden: true, emptyWhen: (r) => !r.parent, value: (r) => r.parent?.id || "", render: (r) => r.parent ? <span className="num">{r.parent.id}</span> : <span style={{ color: "var(--faint)" }}>—</span> },
  { key: "source", header: "Source", width: 110, defaultHidden: true, emptyWhen: (r) => !r.imported, value: (r) => r.imported ? "Imported" : "", render: (r) => r.imported ? <span className="tag">Imported</span> : <span style={{ color: "var(--faint)" }}>—</span> },
  { key: "team", header: "Team", width: 130, defaultHidden: true, value: (r) => r.team, render: (r) => r.team },
  // A3: Jurisdiction is in the Columns menu and the filters, so Status stays in view at 1280px
  { key: "jur", header: "Jurisdiction", width: 120, defaultHidden: true, value: (r) => r.jur, render: (r) => r.jur },
  { key: "inh", fit: true, header: "Inherent", width: 110, value: (r) => sInh(r), render: (r) => <ScoreBars score={sInh(r)} /> },
  { key: "cur", fit: true, header: "Current", width: 110, value: (r) => sCur(r), render: (r) => <ScoreBars score={sCur(r)} /> },
  { key: "res", fit: true, header: "Residual", width: 110, value: (r) => sRes(r), render: (r) => <ScoreBars score={sRes(r)} /> },
  { key: "prio", header: "Priority", width: 90, value: (r) => riskPriority(r), render: (r) => <span className="tag">{riskPriority(r)}</span> },
  { key: "treat", header: "Treatment", width: 110, value: (r) => r.treat, render: (r) => r.treat },
  { key: "status", header: "Status", value: (r) => r.status, render: (r) => <RiskStatusChip s={r.status} /> },
  // A3: shown from the Columns menu, so Status stays in view at 1280px
  { key: "next", header: "Suggested next step", width: 200, defaultHidden: true, value: (r) => riskNextStep(r) || "", render: (r) => riskNextStep(r) || <span style={{ color: "var(--faint)" }}>None</span> },
];

export default function RiskRegister() {
  const [rfRaw, setRf] = useModState<RiskFilter>(K_RF, RF_INIT);
  const [sel] = useModState<string | null>(K_SEL, null);
  const RF = rfRaw;
  const patch = (p: Partial<RiskFilter>) => setRf({ ...RF, ...p });
  const uniq = (f: (r: { cat: string; team: string; jur: string }) => string) => [...new Set(DATA.risks.map(f))].sort();
  const cats = uniq((r) => r.cat), teams = uniq((r) => r.team), jurs = uniq((r) => r.jur);
  const q = (RF.q || "").toLowerCase(); const words = norm(RF.q || "").split(/\s+/).filter(Boolean); const L = useLayer();
  const list = DATA.risks.filter((r) => {
    if (RF.rating !== "all" && riskRatingOf(r) !== RF.rating) return false;
    if (RF.status !== "all" && r.status !== RF.status) return false;
    if (RF.cat !== "all" && r.cat !== RF.cat) return false;
    if (RF.team !== "all" && r.team !== RF.team) return false;
    if (RF.jur !== "all" && r.jur !== RF.jur) return false;
    if (RF.mine && (API_ON ? r.ownerId !== myMemberId(wsMeta.get().members) : !/Avery/.test(r.owner))) return false; // production: the signed-in person; demo: the persona (synthetic surname)
    if (RF.cell) {
      if (!riskOpen(r)) return false;
      const lk = RF.cell.v === "inh" ? r.l : RF.cell.v === "res" ? r.rl : r.cl || r.l;
      const ik = RF.cell.v === "inh" ? r.i : RF.cell.v === "res" ? r.ri : r.ci || r.i;
      if (lk !== RF.cell.l || ik !== RF.cell.i) return false;
    }
    // every word typed, as the shared table search and the server's export match it (lib/dataTable.ts norm)
    if (q && !words.every((w) => norm(r.id + " " + r.title + " " + r.cat + " " + r.team + " " + (r.desc || "")).includes(w))) return false;
    return true;
  }).sort((a, b) => sCur(b) - sCur(a));
  /* WS3: the register's Export sends the filters above the table, so the server exports the same view (lib/exportDatasets.ts "risks") */
  const exportRisks = useTableExport("risks", {
    extra: () => Object.fromEntries(Object.entries({ rating: RF.rating, status: RF.status, cat: RF.cat, team: RF.team, jur: RF.jur, mine: RF.mine ? "yes" : "", cell: RF.cell ? `${RF.cell.v}:${RF.cell.l}:${RF.cell.i}` : "", q: "" })
      .filter(([k, v]) => k !== "q" && v && v !== "all")),
    q: () => RF.q || "", mine: (r) => /Avery/.test(String(r.owner)),
  });
  const ownerWhy = svc.ownerChangeBlock({ status: "Open" });
  const assignOwner = (rows: Risk[]) => openBulkAssign(L, { title: "Assign owner", noun: rows.length === 1 ? "risk" : "risks", ids: rows.map((r) => r.id), reason: true,
    pick: { label: "Owner", help: "Nobody makes themselves a risk's owner. An approved risk goes back to Draft for its new owner.", demoPeople: demoPeople() },
    run: ({ person, reason }) => runBulk("risks.owner", "Risks: assign owner", rows.map((r) => r.id), { ownerId: person!.id, reason }, async (id) => {
      const out = await svc.changeRiskOwner(id, { name: person!.name, id: person!.id }, reason); if (out.ok === false) throw new SodError(out.msg ?? "Not changed."); }) });
  const hasFilter = RF.rating !== "all" || RF.status !== "all" || RF.cat !== "all" || RF.team !== "all" || RF.jur !== "all" || RF.mine || RF.cell || RF.q;
  const cellOk = RF.cell && RF.cell.i >= 1 && RF.cell.i <= 5 && RF.cell.l >= 1 && RF.cell.l <= 5;
  const cellLabel = cellOk && RF.cell ? `Heat cell ${Ib[RF.cell.i - 1]}×${Lb[RF.cell.l - 1]}` : "";

  return (
    <>
      <PendingImports />
      <section className="card"><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div data-tour="risk-filters" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
          <label className="field" style={{ flex: "2 1 220px", margin: 0 }}><span className="flab">Search</span>
            <input className="input" type="search" maxLength={100} value={RF.q} onChange={(e) => patch({ q: e.target.value })} placeholder="ID, title, threat, team" /></label>
          <Sel id="rating" val={RF.rating} opts={RBANDS.map((b) => b.name)} label="Rating" set={(v) => patch({ rating: v })} />
          <Sel id="status" val={RF.status} opts={RISK_STATUSES} label="Status" set={(v) => patch({ status: v })} />
          <Sel id="cat" val={RF.cat} opts={cats} label="Category" set={(v) => patch({ cat: v })} />
          <Sel id="team" val={RF.team} opts={teams} label="Team" set={(v) => patch({ team: v })} />
          <Sel id="jur" val={RF.jur} opts={jurs} label="Jurisdiction" set={(v) => patch({ jur: v })} />
          <button className={`fchip ${RF.mine ? "on" : ""}`} aria-pressed={RF.mine} onClick={() => patch({ mine: !RF.mine })}>Only mine</button>
        </div>
        {RF.cell || hasFilter ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {RF.cell ? <button className="fchip on" onClick={() => patch({ cell: null })}>{cellLabel} ×</button> : null}
            {hasFilter ? <button className="btn btn-ghost sm" onClick={riskClearFilters}>Clear filters</button> : null}
          </div>
        ) : null}
        {/* A3 (C-41): the shared table (sort, pages, columns, export). The filters above stay, because the risk dashboard's click-throughs set them. */}
        <div className="c-body flush" data-tour="risk-table" style={{ padding: 0 }}>
          <DataTable<Risk> id="risk-register" label="Risk register" rows={list} rowKey={(r) => r.id} rowLabel={(r) => `${r.id} ${r.title}`} columns={COLS}
            onOpen={(r) => riskOpenDetail(r.id)} activeKey={sel || undefined} sizes={[25, 50, 100]} export={exportRisks} bulk={ownerWhy ? undefined : [{ label: "Assign owner", icon: "user", run: assignOwner }]}
            emptyText={hasFilter ? "No risks match this view. Clear the filters to see every risk." : "No risks yet."} />
        </div>
      </div></section>
      <div id="riskDetail" data-draft-of={sel || undefined}>{sel ? <RiskDetail id={sel} /> : null}</div>
    </>
  );
}
