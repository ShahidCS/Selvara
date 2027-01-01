import { DataTable, Icon, IconAction, KpiStrip, KpiTile, Page, StatusChip, Table, type DTColumn } from "@/components/ui";
import Link from "next/link";
import { useLayer } from "@/hooks/useLayer";
import { DATA } from "@/lib/data";
import { API_ON, modAllowed } from "@/lib/rbac";
import { askReason } from "@/components/kit/ReasonDialog";
import { hasRole } from "@/lib/sod";
import { useApp, useData } from "@/lib/store";
import { STANDARD_TERMS } from "@/lib/trustData";
import * as svc from "@/features/commitments/services/commitments";
import { ImportContractForm, openAnalysis } from "./CommitmentLayers";
import { useTableExport } from "@/components/kit/TableExport";
import { useMyMemberId } from "@/components/kit/MemberSelect";
import { COMMITMENT_SELF_REVIEW_BLOCK } from "@/lib/rulesWs";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Commitment = any;
/** Commitments and standard terms (source REND.commitments, lines 3479-3495). Incidents have their own module; this page only points to it. */
export default function CommitmentsModule() {
  useData();
  const L = useLayer();
  const role = useApp((s) => s.role); const can = hasRole(role, "admin", "owner"); const incidents = modAllowed(role, "ws", "incidents");
  const why = can ? undefined : "Only a company admin or process owner can import a contract.";
  const exportCm = useTableExport("commitments"); // phase 3c-1
  const meId = useMyMemberId();
  /** GAP-058: the importer may not review their own import; until the signed-in person is known, nobody is assumed to be them (the server decides). */
  const selfReview = (c: Commitment): string | undefined => (meId && c.byId === meId ? COMMITMENT_SELF_REVIEW_BLOCK : undefined);
  const cols: DTColumn<Commitment>[] = [
    { key: "name", header: "Commitment", value: (c) => c.name, locked: true, render: (c) => <span className="strong">{c.name}</span> },
    { key: "detail", header: "Detail", value: (c) => c.detail, render: (c) => c.detail },
    { key: "status", header: "Status", value: (c) => c.status, render: (c) => <StatusChip s={c.status} /> },
    ...(API_ON ? [{ key: "act", header: "", value: () => "", render: (c: Commitment) => (c.status === "Review" && can ? <button className="btn btn-ghost sm" aria-label={"Mark " + c.name + " reviewed"} disabled={!!selfReview(c)} title={selfReview(c)} onClick={() => askReason(L, { title: "Review commitment", intro: <><strong>{c.name}</strong> needs review.</>, label: "What did you check?", confirm: "Mark reviewed",
      run: async (note) => { await svc.reviewCommitment(c.id, note); return c.name + " reviewed"; } })}>Mark reviewed</button> : c.reviewedBy ? <span className="sub">by {c.reviewedBy}</span> : null) }] as DTColumn<Commitment>[] : []),
  ];
  return (
    <Page mod="commitments" acts={
      <button className="btn btn-secondary" data-tour="commitments-import" disabled={!can} title={why} onClick={() => L.openModal("Import contract", <ImportContractForm L={L} />)}><Icon name="plus" />Import contract</button>
    }>
      <KpiStrip label="Commitments summary">
        <KpiTile label="Commitments" value={DATA.commitments.length} caption="Made to customers in contracts" />
        <KpiTile label="Standard terms" value={STANDARD_TERMS.length} caption="Offered to every customer" />
      </KpiStrip>
      <div className="scroll" style={{ flex: "1 1 auto" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingRight: 2 }}>
          {incidents ? <p className="sub" style={{ margin: 0 }}>Security incidents, and telling customers about them, are in <Link href="/ws/incidents">Incidents</Link>.</p> : null}
          <div className="card" data-tour="commitments-terms">
            <div className="c-head"><h2>Standard terms</h2></div>
            <div className="c-body flush" style={{ padding: 0 }}>
              <Table cols={[{ t: "Term" }, { t: "Commitment" }]}>
                {STANDARD_TERMS.map((t) => <tr key={t.term}><td className="strong">{t.term}</td><td>{t.val}</td></tr>)}
              </Table>
            </div>
          </div>
          <div className="card" data-tour="commitments-table">
            <div className="c-head"><h2>Commitments</h2><div className="r"><IconAction sm icon="search" label="Run contract analysis" tour="commitments-analysis" onClick={() => openAnalysis(L)} /></div></div>
            <div className="c-body flush" style={{ padding: 0 }}>
              <DataTable<Commitment> id="commitments" label="Commitments" export={exportCm} rows={DATA.commitments} rowKey={(c) => c.id ?? c.name} columns={cols} searchText={(c) => `${c.name} ${c.detail}`}
                filters={[{ key: "status", label: "Status", options: Array.from(new Set<string>(DATA.commitments.map((c: Commitment) => String(c.status)))), get: (c: Commitment) => c.status }]} />
            </div>
          </div>
        </div>
      </div>
    </Page>
  );
}
