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
import { useModState } from "@/lib/store";
import { useSyncExternalStore } from "react";
import { ErStatusChip, openRequestEvidence } from "@/components/kit/EvidenceRequestForm";
import { erMeta, setReminderDays, visibleRequests, whyCannotRequest, type EvRequest } from "@/services/evidenceRequests";
import { ER_REMINDER, ER_STATUSES } from "@/lib/evidenceRequests";
import { apiMessage } from "@/components/kit/serverRequests";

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
  // WS4: the company's evidence requests, beside the register (the Evidence library: company admins and owners; never an auditor)
  const [view, setView] = useModState<"evidence" | "requests">("evidence.view", "evidence");
  const askWhy = whyCannotRequest(); const showRequests = !askWhy;
  if (showRequests && view === "requests") return <RequestsView seg={<ViewSeg view={view} setView={setView} />} />;
  return (
    <Page mod="evidence" acts={<>
      {showRequests ? <button className="btn btn-secondary" onClick={() => openRequestEvidence(L, {}, (rid) => go(`/ws/work/${encodeURIComponent(rid)}`))}><Icon name="user" />Request evidence</button> : null}
      <button className="btn btn-primary" data-tour={writeWhy ? undefined : "evidence-add"} disabled={!!writeWhy} title={writeWhy || undefined} onClick={() => go("/ws/evidence/new")}><Icon name="plus" />Add evidence</button>
    </>}>
      {showRequests ? <ViewSeg view={view} setView={setView} /> : null}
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

function ViewSeg({ view, setView }: { view: "evidence" | "requests"; setView: (v: "evidence" | "requests") => void }) {
  return (
    <div className="seg" role="tablist" aria-label="Evidence views" style={{ alignSelf: "flex-start" }}>
      <button role="tab" aria-selected={view === "evidence"} onClick={() => setView("evidence")}>Evidence</button>
      <button role="tab" aria-selected={view === "requests"} onClick={() => setView("requests")}>Requests</button>
    </div>
  );
}
/** WS4: every evidence request of the company (status in words and an icon), and the reminder setting for company admins. */
function RequestsView({ seg }: { seg: React.ReactNode }) {
  useData(); const role = useApp((s) => s.role); const go = useGo(); const L = useLayer();
  const rows: EvRequest[] = visibleRequests();
  const days = useSyncExternalStore(erMeta.subscribe, () => erMeta.get().reminderDays, () => erMeta.get().reminderDays);
  const cols: DTColumn<EvRequest>[] = [
    { key: "id", header: "ID", nowrap: true, value: (x) => x.id, locked: true, render: (x) => <span className="strong num">{x.id}</span> },
    { key: "title", header: "Request", value: (x) => x.title, render: (x) => x.title },
    { key: "assignee", header: "Assigned to", value: (x) => x.assignee, render: (x) => <Person name={x.assignee} /> },
    { key: "requester", header: "Requested by", value: (x) => x.requester, render: (x) => x.requester },
    { key: "due", header: "Due", value: (x) => x.due, sortBy: (x) => x.due, render: (x) => x.due },
    { key: "status", header: "Status", value: (x) => x.status, render: (x) => <ErStatusChip s={x.status} /> },
  ];
  const n = (s: string) => rows.filter((x) => x.status === s).length;
  const change = async (v: number) => { try { await setReminderDays(v); L.toast(v ? `Reminder ${v} day${v === 1 ? "" : "s"} before the due date` : "Reminders switched off"); } catch (e) { L.toast(apiMessage(e, "Could not save the setting."), false); } };
  return (
    <Page mod="evidence" acts={<button className="btn btn-primary" onClick={() => openRequestEvidence(L, {}, (rid) => go(`/ws/work/${encodeURIComponent(rid)}`))}><Icon name="user" />Request evidence</button>}>
      {seg}
      <KpiStrip label="Evidence request summary">
        <KpiTile label="Open" value={n("Open") + n("Rejected")} caption="Waiting for the assignee" />
        <KpiTile label="Overdue" value={n("Overdue")} delta={n("Overdue") ? { tone: "bad", text: "Past due" } : undefined} caption="Past their due date" />
        <KpiTile label="Submitted" value={n("Submitted")} caption="Waiting for review" />
        <KpiTile label="Accepted" value={n("Accepted")} caption="Closed" />
      </KpiStrip>
      {role.replace(/\d+$/, "") === "admin" ? (
        <div className="field" style={{ maxWidth: 360 }}><label htmlFor="er-remind">Reminder before the due date</label>
          <select className="select" id="er-remind" value={days} onChange={(e) => void change(Number(e.target.value))} aria-describedby="er-remind-help">
            {Array.from({ length: ER_REMINDER.max - ER_REMINDER.min + 1 }, (_, i) => i + ER_REMINDER.min).map((v) => <option key={v} value={v}>{v === 0 ? "No reminder" : `${v} day${v === 1 ? "" : "s"} before`}</option>)}
          </select>
          <p className="field help" id="er-remind-help">The assignee is reminded in Selvara and by email. Once the due date has passed, the requester and the control owner are told.</p></div>
      ) : null}
      <div className="card"><div className="c-body flush scroll" style={{ padding: 0 }}>
        <DataTable<EvRequest> id="evidence-requests" label="Evidence requests" rows={rows} rowKey={(x) => x.id} columns={cols} searchText={(x) => `${x.id} ${x.title} ${x.assignee} ${x.requester}`}
          tabs={ER_STATUSES.map((s) => ({ key: s, label: s === "Rejected" ? "Returned" : s, match: (x: EvRequest) => x.status === s }))}
          onOpen={(x) => go(`/ws/work/${encodeURIComponent(x.id)}`)} emptyText="No evidence requests yet. Ask a colleague for evidence with Request evidence." />
      </div></div>
    </Page>
  );
}
