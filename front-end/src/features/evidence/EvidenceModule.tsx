import { useState } from "react";
import { useRecordField } from "@/hooks/useRecordField";
import { DataTable, Icon, KpiStrip, KpiTile, Page, Segmented, type DTColumn, Person, Select } from "@/components/ui";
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
import { hasRole } from "@/lib/sod";
import { acceptedWithoutFile, WITHOUT_FILE } from "@/lib/evidenceVersions";
import { RelTime, When } from "@/components/ui";
import { whenSortKey } from "@/lib/format";
import { useModState } from "@/lib/store";
import { useSyncExternalStore } from "react";
import { ErStatusChip, openRequestEvidence } from "@/components/kit/EvidenceRequestForm";
import { erMeta, requestPath, setOverdueAt, setReminderDays, visibleRequests, whyCannotRequest, type EvRequest } from "@/services/evidenceRequests";
import { ER_ID, ER_REMINDER, ER_STATUSES, erAuditor, erCoRequesters, erOverdueAtOf } from "@/lib/evidenceRequests";
import { EvidenceRequestPage } from "@/features/work";
import { useZonePrefs } from "@/lib/timeZone";
import { apiMessage } from "@/components/kit/serverRequests";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ev = any;
/** `/ws/evidence` is the register; `/new`, `/:id` and `/:id/edit` are pages; `/ER-n` is an evidence request (phase 4c: an external auditor's
 *  requests open here, as they have no My Work; the page and the server apply the same rules wherever it opens). */
export default function EvidenceModule() {
  const { param, sub } = useRoute();
  if (param === "new") return <EvidenceFormPage />;
  if (param && ER_ID.test(param)) return <EvidenceRequestPage key={param} id={param} />;
  if (param && sub === "edit") return <EvidenceFormPage key={param} id={param} />;
  if (param) return <EvidenceDetail key={param} id={param} />;
  return <EvidenceList />;
}

function EvidenceList() {
  useData(); const role = useApp((s) => s.role);
  const go = useGo();
  const writeWhy = whyCannotWrite(); const L = useLayer(); const exportEv = useTableExport("evidence");
  DATA.evidence.forEach(evInit);
  const evidence: Ev[] = scoped("evidence", DATA.evidence); // an external auditor: only what is shared with them, and only its accepted version (BP-013)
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
  // WS4: the company's evidence requests, beside the register (the Evidence library: company admins and owners); phase 4c: an external
  // auditor's own requests (only those they made, in their live scope)
  const [view, setView] = useModState<"evidence" | "requests">("evidence.view", "evidence");
  const askWhy = whyCannotRequest(); const showRequests = !askWhy || erAuditor(role);
  if (showRequests && view === "requests") return <RequestsView seg={<ViewSeg view={view} setView={setView} />} />;
  return (
    <Page mod="evidence" acts={<>
      {!askWhy ? <button className="btn btn-secondary" onClick={() => openRequestEvidence(L, {}, (rid) => go(requestPath(encodeURIComponent(rid))))}><Icon name="user" />Request evidence</button> : null}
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
            filters={[{ key: "type", label: "Type", options: EVIDENCE_TYPES, get: (e: Ev) => e.type }, { key: "by", label: "Collected by", options: owners, get: (e: Ev) => e.by }, { key: "by", label: "Collected by", options: Array.from(new Set(evidence.map((e: Ev) => String(e.by)))).sort(), get: (e: Ev) => String(e.by), more: true },
              // BP-016: accepted before a file was needed; for the admins and owners who can have it fixed
              ...(hasRole(role, "admin", "owner") ? [{ key: "files", label: "Files", options: [WITHOUT_FILE], get: (e: Ev) => (acceptedWithoutFile(e) ? WITHOUT_FILE : ""), more: true }] : [])]}
            onOpen={(e) => go(`/ws/evidence/${encodeURIComponent(e.id)}`)} export={exportEv}
            bulk={writeWhy ? undefined : [{ label: "Assign reviewer", icon: "user", run: (rows) => openBulkAssign(L, { title: "Assign reviewer", noun: rows.length === 1 ? "evidence item" : "evidence items", ids: rows.map((e: Ev) => String(e.id)),
              pick: { label: "Reviewer", help: "A company admin, owner or risk analyst who did not collect, version or attach to the evidence. They are told, and decide with the usual review rules.", demoPeople: demoPeople() },
              run: ({ person }) => runBulk("evidence.reviewer", "Evidence: assign reviewer", rows.map((e: Ev) => String(e.id)), { reviewerId: person!.id }, (id) => assignReviewerDemo(id, person!.name)) }) }]} />
        </div>
      </div>
    </Page>
  );
}

function ViewSeg({ view, setView }: { view: "evidence" | "requests"; setView: (v: "evidence" | "requests") => void }) {
  return (
    <div className="seg" role="tablist" aria-label="Evidence views" data-tour="evidence-views" style={{ alignSelf: "flex-start" }}>
      <button role="tab" aria-selected={view === "evidence"} onClick={() => setView("evidence")}>Evidence</button>
      <button role="tab" aria-selected={view === "requests"} onClick={() => setView("requests")}>Requests</button>
    </div>
  );
}
/** WS4: every evidence request of the company (status in words and an icon), and the settings for company admins (the reminder; phase 4c:
 *  when Overdue starts). An external auditor sees only the requests they made. */
function RequestsView({ seg }: { seg: React.ReactNode }) {
  useData(); const role = useApp((s) => s.role); const go = useGo(); const L = useLayer();
  const rows: EvRequest[] = visibleRequests(); const auditor = erAuditor(role); const askWhy = whyCannotRequest();
  const days = useSyncExternalStore(erMeta.subscribe, () => erMeta.get().reminderDays, () => erMeta.get().reminderDays);
  const cols: DTColumn<EvRequest>[] = [
    { key: "id", header: "ID", nowrap: true, value: (x) => x.id, locked: true, render: (x) => <span className="strong num">{x.id}</span> },
    // phase 4c follow-up: an engagement-level request names its engagement; a joined one its co-requesters
    { key: "title", header: "Request", value: (x) => x.title, render: (x) => x.title },
    { key: "engagement", header: "Engagement", emptyWhen: (x) => !x.engagementId, value: (x) => x.engagementId ? `${x.engagementId} ${x.engagementName ?? ""}`.trim() : "", render: (x) => x.engagementId ? <span data-testid="er-row-engagement"><Icon name="audits" /> {x.engagementId} {x.engagementName}</span> : <span style={{ color: "var(--muted)" }}>—</span> },
    { key: "assignee", header: "Assigned to", value: (x) => x.assignee, render: (x) => <Person name={x.assignee} /> },
    { key: "requester", header: "Requested by", value: (x) => x.requester, render: (x) => x.requester },
    { key: "co", header: "Also requested by", emptyWhen: (x) => !erCoRequesters(x).length, value: (x) => erCoRequesters(x).map((c) => c.name).join(", "), render: (x) => erCoRequesters(x).map((c) => c.name).join(", ") || <span style={{ color: "var(--muted)" }}>—</span> },
    { key: "due", header: "Due", value: (x) => x.due, sortBy: (x) => x.dueAt, render: (x) => x.dueTime ? <When at={x.dueAt} /> : x.due },
    { key: "status", header: "Status", value: (x) => x.status, render: (x) => <ErStatusChip s={x.status} /> },
  ];
  const n = (s: string) => rows.filter((x) => x.status === s).length;
  const change = async (v: number) => { try { await setReminderDays(v); L.toast(v ? `Reminder ${v} day${v === 1 ? "" : "s"} before the due date` : "Reminders switched off"); } catch (e) { L.toast(apiMessage(e, "Could not save the setting."), false); } };
  return (
    <Page mod="evidence" acts={askWhy ? undefined : <button className="btn btn-primary" onClick={() => openRequestEvidence(L, {}, (rid) => go(requestPath(encodeURIComponent(rid))))}><Icon name="user" />Request evidence</button>}>
      {seg}
      {auditor ? <p className="field help" style={{ margin: 0 }}>{askWhy ?? "The requests you made or joined for your engagements, their controls and requirements. Someone at the company reviews what is submitted: an external auditor never reviews it."}</p> : null}
      <KpiStrip label="Evidence request summary">
        <KpiTile label="Open" value={n("Open") + n("Rejected")} caption="Waiting for the assignee" />
        <KpiTile label="Overdue" value={n("Overdue")} delta={n("Overdue") ? { tone: "bad", text: "Past due" } : undefined} caption="Past their due date" />
        <KpiTile label="Submitted" value={n("Submitted")} caption="Waiting for review" />
        <KpiTile label="Accepted" value={n("Accepted")} caption="Closed" />
      </KpiStrip>
      {role.replace(/\d+$/, "") === "admin" ? (
        <div className="field" style={{ maxWidth: 360 }}><label htmlFor="er-remind">Reminder before the due date</label>
          <Select id="er-remind" value={days} onChange={(e) => void change(Number(e.target.value))} aria-describedby="er-remind-help">
            {Array.from({ length: ER_REMINDER.max - ER_REMINDER.min + 1 }, (_, i) => i + ER_REMINDER.min).map((v) => <option key={v} value={v}>{v === 0 ? "No reminder" : `${v} day${v === 1 ? "" : "s"} before`}</option>)}
          </Select>
          <p className="field help" id="er-remind-help">The assignee is reminded in Selvara and by email. Once the deadline has passed, the requester and the control owner are told.</p></div>
      ) : null}
      {role.replace(/\d+$/, "") === "admin" ? <OverdueSetting /> : null}
      <div className="card"><div className="c-body flush scroll" style={{ padding: 0 }}>
        <DataTable<EvRequest> id="evidence-requests" label="Evidence requests" rows={rows} rowKey={(x) => x.id} columns={cols} searchText={(x) => `${x.id} ${x.title} ${x.assignee} ${x.requester} ${x.engagementId ?? ""} ${x.engagementName ?? ""}`}
          tabs={ER_STATUSES.map((s) => ({ key: s, label: s === "Rejected" ? "Returned" : s, match: (x: EvRequest) => x.status === s }))}
          onOpen={(x) => go(requestPath(encodeURIComponent(x.id)))} emptyText={auditor ? "You have not requested evidence yet. Open your engagement, or a control or requirement of it, and choose Request evidence." : "No evidence requests yet. Ask a colleague for evidence with Request evidence."} />
      </div></div>
    </Page>
  );
}

/** Phase 4c (owner decision 3): when a request becomes Overdue, for requests made (or given a new due date) from now on. Company admins only;
 *  the server checks and records it with the value before and after. Existing requests keep their deadline. */
function OverdueSetting() {
  const L = useLayer(); const zone = useZonePrefs().company;
  const at = useSyncExternalStore(erMeta.subscribe, () => erMeta.get().overdueAt, () => erMeta.get().overdueAt);
  const [mode, setMode, modeSaved] = useRecordField<"end-of-day" | "time">(null, at === "end-of-day" ? "end-of-day" : "time");
  const [time, setTime, timeSaved] = useRecordField<string>(null, at === "end-of-day" ? "17:00" : at); const [err, setErr] = useState("");
  const save = async (v: string) => {
    if (!erOverdueAtOf(v)) { setErr("Enter a time from 00:00 to 23:59."); return; }
    setErr("");
    try { const r = await setOverdueAt(v); modeSaved(); timeSaved(); L.toast(r.overdueAt === "end-of-day" ? "Overdue from the end of the due day" : `Overdue from ${r.overdueAt} on the due day`); }
    catch (e) { setErr(apiMessage(e, "Could not save the setting.")); }
  };
  const pick = (m: "end-of-day" | "time") => { setMode(m); if (m === "end-of-day") void save("end-of-day"); };
  return (
    <div className="field" style={{ maxWidth: 520 }} data-testid="er-overdue">
      <span className="flab" aria-hidden="true">Overdue starts</span>
      <Segmented<"end-of-day" | "time"> label="Overdue starts" value={mode} onChange={pick} options={[{ value: "end-of-day", label: "End of the due day" }, { value: "time", label: "At a set time" }]} />
      {mode === "time" ? (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", marginTop: 6 }}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="er-overdue-time">Time on the due day (24-hour)</label>
            <input className="input" type="time" id="er-overdue-time" value={time} onChange={(e) => { setTime(e.target.value); setErr(""); }} aria-describedby="er-overdue-help er-overdue-err" /></div>
          <button type="button" className="btn btn-secondary" onClick={() => void save(time)}>Save time</button>
        </div>
      ) : null}
      <p className="field help errmsg" id="er-overdue-err" role="alert" style={{ display: err ? "flex" : "none", margin: "4px 0 0" }}><Icon name="alert" /><span>{err}</span></p>
      <p className="field help" id="er-overdue-help">In the company&apos;s time zone ({zone ? zone.replace(/_/g, " ") : "UTC: none is set in Team & Rules"}). Applies to requests made, or given a new due date, after the change; existing requests keep their deadline.</p>
    </div>
  );
}
