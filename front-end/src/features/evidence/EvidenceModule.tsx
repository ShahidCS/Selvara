import { DataTable, Icon, KpiStrip, KpiTile, Page, type DTColumn, Person } from "@/components/ui";
import { DATA } from "@/lib/data";
import { useApp, useData } from "@/lib/store";
import { useGo, useRoute } from "@/lib/route";
import { assignReviewerDemo, evInit, pendingDelete, whyCannotWrite, EVIDENCE_TYPES, REVIEW_STATES } from "@/features/evidence/services/evidence";
import { useTableExport } from "@/components/kit/TableExport";
import { demoPeople, openBulkAssign } from "@/components/kit/BulkAssign";
import { useLayer } from "@/hooks/useLayer";
import { runBulk } from "@/services/bulk";
import { EvidenceDetail, ReviewChip } from "./EvidenceDetail";
import { EvidenceFormPage } from "./EvidenceFormPage";
import { scoped } from "@/services/audits";
import { RelTime } from "@/components/ui";
import { whenSortKey } from "@/lib/format";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ev = any;
/** `/ws/evidence` is the register; `/new`, `/:id` and `/:id/edit` are pages. */
export default function EvidenceModule() {
  const { param, sub } = useRoute();
  if (param === "new") return <EvidenceFormPage />;
  if (param && sub === "edit") return <EvidenceFormPage id={param} />;
  if (param) return <EvidenceDetail id={param} />;
  return <EvidenceList />;
}

function EvidenceList() {
  useData(); useApp((s) => s.role);
  const go = useGo();
  const writeWhy = whyCannotWrite(); const L = useLayer(); const exportEv = useTableExport("evidence");
  const evidence: Ev[] = scoped("evidence", DATA.evidence); // an external auditor: only what is shared with them
  evidence.forEach(evInit);
  const status = (e: Ev) => String(e.review?.status ?? "Pending review");
  const owners = Array.from(new Set<string>(evidence.map((e: Ev) => String(e.by)))).sort();
  const cols: DTColumn<Ev>[] = [
    { key: "id", header: "ID", nowrap: true, value: (e) => e.id, locked: true, render: (e) => <span className="strong num">{e.id}</span> },
    { key: "name", header: "Evidence", value: (e) => e.name, render: (e) => e.name },
    { key: "type", header: "Type", value: (e) => e.type, render: (e) => e.type },
    { key: "ver", header: "Version", value: (e) => e.ver, render: (e) => `v${e.ver}` },
    { key: "by", header: "Collected by", value: (e) => e.by, render: (e) => <Person name={e.by} /> },
    { key: "updated", header: "Updated", value: (e) => e.updated, sortBy: (e) => whenSortKey(e.updated), render: (e) => <RelTime at={e.updated} /> },
    { key: "review", header: "Review", value: (e) => status(e), render: (e) => <><ReviewChip status={status(e)} />{pendingDelete(e) ? <> <span className="tag">Deletion requested</span></> : null}</> },
  ];
  const n = (s: string) => evidence.filter((e: Ev) => status(e) === s).length;
  return (
    <Page mod="evidence" acts={<button className="btn btn-primary" data-tour={writeWhy ? undefined : "evidence-add"} disabled={!!writeWhy} title={writeWhy || undefined} onClick={() => go("/ws/evidence/new")}><Icon name="plus" />Add evidence</button>}>
      <KpiStrip label="Evidence summary">
        <KpiTile label="Evidence items" value={evidence.length} caption="On record" />
        <KpiTile label="Pending review" value={n("Pending review")} delta={n("Pending review") ? { tone: "watch", text: "Needs a reviewer" } : { tone: "good", text: "None" }} caption="Awaiting review by a second person" />
        <KpiTile label="Accepted" value={n("Accepted")} caption="Reviewed by a second person" />
        <KpiTile label="Rejected" value={n("Rejected")} caption="Needs fixing" />
      </KpiStrip>
      <div className="card" data-tour="evidence-table">
        <div className="c-body flush scroll" style={{ padding: 0 }} id="evList">
          <DataTable<Ev> id="evidence" label="Evidence" rows={evidence} rowKey={(e) => e.id} columns={cols} searchText={(e) => `${e.id} ${e.name} ${e.type} ${e.by}`}
            tabs={REVIEW_STATES.map((s) => ({ key: s, label: s, match: (e: Ev) => status(e) === s }))}
            filters={[{ key: "type", label: "Type", options: EVIDENCE_TYPES, get: (e: Ev) => e.type }, { key: "by", label: "Collected by", options: owners, get: (e: Ev) => e.by }, { key: "by", label: "Collected by", options: Array.from(new Set(evidence.map((e: Ev) => String(e.by)))).sort(), get: (e: Ev) => String(e.by), more: true }]}
            onOpen={(e) => go(`/ws/evidence/${encodeURIComponent(e.id)}`)} export={exportEv}
            bulk={writeWhy ? undefined : [{ label: "Assign reviewer", icon: "user", run: (rows) => openBulkAssign(L, { title: "Assign reviewer", noun: rows.length === 1 ? "evidence item" : "evidence items", ids: rows.map((e: Ev) => String(e.id)),
              pick: { label: "Reviewer", help: "A company admin or owner who did not collect, version or attach to the evidence. They are told, and decide with the usual review rules.", demoPeople: demoPeople() },
              run: ({ person }) => runBulk("evidence.reviewer", "Evidence: assign reviewer", rows.map((e: Ev) => String(e.id)), { reviewerId: person!.id }, (id) => assignReviewerDemo(id, person!.name)) }) }]} />
        </div>
      </div>
    </Page>
  );
}
