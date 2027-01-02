import { useEffect, useMemo } from "react";
import { DataTable, Icon, KpiStrip, KpiTile, Page, Person, StatusChip, When, type DTColumn } from "@/components/ui";
import { useMembers } from "@/components/kit/MemberSelect";
import { useTableExport } from "@/components/kit/TableExport";
import { INCIDENT_SEARCH, INCIDENT_TABS, KPI_LABEL, inTab, type IncidentRow } from "@/lib/incidentSteps";
import { untilText } from "@/lib/incidentRules";
import { INCIDENT_RULES_PATH, INCIDENT_STATUSES, INCIDENT_TYPES, SEVERITIES, incPath } from "@/lib/incidents";
import { API_ON } from "@/lib/rbac";
import { useGo } from "@/lib/route";
import { useData } from "@/lib/store";
import { incidentRows, incidentsModule, sweepDemoIncidents } from "@/services/incidents";
import { useMinute } from "../lib/clock";
import { RestrictedChip, Severity } from "./parts";

const rank = (s: string | null) => { const i = s ? (SEVERITIES as readonly string[]).indexOf(s) : -1; return i < 0 ? 9 : i; };
/** The nearest open deadline: how far away it is, and when. Late is said in words and with an icon, not by colour alone. */
function NextDue({ x, now }: { x: IncidentRow; now: number }) {
  if (x.nextDueAt === null) return <span className="muted">None</span>;
  const late = x.nextDueAt <= now;
  return <span className={late ? "inc-late" : undefined}>{late ? <><Icon name="alert" /> Overdue, </> : null}{untilText(x.nextDueAt, now)}</span>;
}
const columns = (now: number): DTColumn<IncidentRow>[] => [
  { key: "title", header: "Incident", locked: true, width: 250, value: (x) => x.title, render: (x) => <span className="strong" style={{ whiteSpace: "normal" }}>{x.title}</span>, sub: (x) => <span className="inc-sub"><span className="num">{x.id}</span>{x.restricted ? <RestrictedChip /> : null}{x.needsDecision ? <span><Icon name="gauge" /> Breach decision needed</span> : null}</span> },
  { key: "sev", header: "Severity", fit: true, width: 120, value: (x) => x.severity ?? "", sortBy: (x) => rank(x.severity), render: (x) => <span className="inc-sev"><Severity level={x.severity} /></span> },
  { key: "status", header: "Status", fit: true, value: (x) => x.status, sortBy: (x) => INCIDENT_STATUSES.indexOf(x.status), render: (x) => <StatusChip s={x.status} /> },
  { key: "owner", header: "Lead", width: 165, value: (x) => x.lead ?? "", render: (x) => (x.lead ? <Person name={x.lead} size={22} /> : <span className="muted">Nobody yet</span>) },
  { key: "due", header: "Next deadline", width: 200, value: (x) => x.nextDueAt ?? "", sortBy: (x) => x.nextDueAt ?? Number.MAX_SAFE_INTEGER, render: (x) => <NextDue x={x} now={now} />, sub: (x) => (x.nextDueAt === null ? null : <span className="inc-due"><When at={x.nextDueAt} /></span>) },
  { key: "at", header: "Reported", width: 125, value: (x) => x.reportedAt, render: (x) => <When at={x.reportedAt} stack /> },
  { key: "type", header: "Type", width: 200, defaultHidden: true, value: (x) => x.type ?? "", render: (x) => x.type ?? <span className="muted">Not set</span> },
];

export function IncidentList() {
  const version = useData(); const go = useGo(); const now = useMinute(); const m = incidentsModule(); const rows = incidentRows(); const members = useMembers(); const exp = useTableExport("incidents");
  useEffect(() => { sweepDemoIncidents(); }, []); // the demonstration gives its reminders when somebody opens the list, as the server does
  const cols = useMemo(() => columns(now), [now]);
  const leads = API_ON ? members.map((p) => p.name) : rows.flatMap((x) => (x.lead ? [x.lead] : [])); const leadNames = [...new Set(leads)].sort((a, b) => a.localeCompare(b));
  const k = m?.counts; const n = (v: number | undefined) => v ?? "…"; const why = m ? m.can.report : null;
  return (
    <Page mod="incidents" acts={<>
      <button className="btn btn-secondary" data-tour="incidents-rules" onClick={() => go(INCIDENT_RULES_PATH)}><Icon name="bell" />Notification rules</button>
      <button className="btn btn-secondary" data-tour="incidents-decisions" onClick={() => go("/ws/incidents/decisions")}><Icon name="gauge" />Breach decisions</button>
      {why ? null : <button className="btn btn-primary" data-tour="incidents-add" onClick={() => go("/ws/incidents/new")}><Icon name="plus" />New incident</button>}
    </>}>
      <KpiStrip label="Incidents summary">
        <KpiTile label={KPI_LABEL.open} value={n(k?.open)} caption="Not ended yet" />
        <KpiTile label={KPI_LABEL.triage} value={n(k?.triage)} delta={k?.triage ? { tone: "watch", text: "To read" } : undefined} caption="Nobody has looked yet" />
        <KpiTile label={KPI_LABEL.decision} value={n(k?.decision)} delta={k?.decision ? { tone: "watch", text: "To decide" } : undefined} caption="May involve personal data" />
        <KpiTile label={KPI_LABEL.soon} value={n(k?.soon)} delta={k?.soon ? { tone: "watch", text: "Soon" } : undefined} caption="Incidents with a notice due" />
        <KpiTile label={KPI_LABEL.overdue} value={n(k?.overdue)} delta={k?.overdue ? { tone: "bad", text: "Overdue" } : undefined} caption="Incidents with a late notice" />
      </KpiStrip>
      <div className="card inc-list" data-tour="incidents-table"><div className="c-body flush">
        <DataTable<IncidentRow> id="incidents" label="Incidents" rows={rows} source={{ dataset: "incidents", version }} rowKey={(x) => x.id} rowLabel={(x) => `${x.id} ${x.title}`} columns={cols}
          tabs={INCIDENT_TABS.map((t) => ({ key: t, label: t, match: (x: IncidentRow) => inTab(x, t, now || Date.now()) }))} searchText={INCIDENT_SEARCH}
          filters={[{ key: "severity", label: "Severity", options: [...SEVERITIES], get: (x) => x.severity ?? "" }, { key: "status", label: "Status", options: [...INCIDENT_STATUSES], get: (x) => x.status },
            { key: "lead", label: "Lead", options: leadNames, get: (x) => x.lead ?? "" }, { key: "type", label: "Type", options: [...INCIDENT_TYPES], get: (x) => x.type ?? "", more: true }]}
          onOpen={(x) => go(incPath(x.id))} export={exp} emptyText="No incidents yet. Reports from My Work appear here." emptyAction={why ? undefined : { label: "New incident", run: () => go("/ws/incidents/new") }} />
      </div></div>
    </Page>
  );
}
