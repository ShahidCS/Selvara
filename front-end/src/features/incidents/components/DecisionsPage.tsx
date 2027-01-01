import { useState } from "react";
import Link from "next/link";
import { BusyButton, Chip, DataTable, Empty, Page, When, type DTColumn } from "@/components/ui";
import { attempt } from "@/components/kit/sodKit";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import type { RegisterRow } from "@/lib/incidentApi";
import { INCIDENT_RULES_PATH } from "@/lib/incidents";
import { useGo } from "@/lib/route";
import { useData } from "@/lib/store";
import { incidentsModule, moreDecisions } from "@/services/incidents";
import { ListPage } from "./ListPage";
import { DecisionText } from "./BreachTab";

const Count = ({ d }: { d: RegisterRow }) => (d.inForce ? <Chip cls="ok" icon="check">In force</Chip> : <Chip cls="neutral" icon="archive">Replaced</Chip>);
const COLS: DTColumn<RegisterRow>[] = [
  { key: "id", header: "Incident", nowrap: true, locked: true, value: (d) => d.incidentId, render: (d) => <span className="num strong">{d.incidentId}</span>, sub: (d) => (d.gone ? "Deleted after the retention period" : null), width: 130 },
  { key: "title", header: "Decision", value: (d) => d.outcomeText, render: (d) => <span style={{ whiteSpace: "normal" }}>{d.outcomeText}</span> },
  { key: "status", header: "Status", fit: true, value: (d) => (d.inForce ? "In force" : "Replaced"), render: (d) => <Count d={d} /> },
  { key: "by", header: "Decided by", width: 170, value: (d) => d.decider, render: (d) => d.decider, sub: (d) => d.asLabel },
  { key: "who", header: "Confirmed by", width: 150, value: (d) => d.confirmedBy ?? "", render: (d) => d.confirmedBy ?? <span className="muted">Not needed</span> },
  { key: "at", header: "Decided", value: (d) => d.at, render: (d) => <When at={d.at} stack /> },
];
const PAGES_MAX = 20;
/** Every breach decision the person may read, the newest first. Decisions are never changed or deleted. */
export function DecisionsPage() {
  useData(); const L = useLayer(); const go = useGo(); const m = incidentsModule();
  const [more, setMore] = useState<{ rows: RegisterRow[]; next: string | null } | null>(null);
  if (!m) return <ListPage title="Breach decisions" />;
  const seen = new Map([...(more?.rows ?? []), ...m.decisions].map((d) => [d.id, d])); const rows = [...seen.values()].sort((a, b) => b.at - a.at); const next = more ? more.next : m.decisionsNext;
  // a page can hold nothing this person may read, so it goes on to the next one that does (PAGES_MAX at most; the button is there for the rest)
  const load = () => attempt(L, async () => { const got: RegisterRow[] = []; let at = next; for (let i = 0; at && !got.length && i < PAGES_MAX; i++) { const a = await moreDecisions(at); if (!a) return; got.push(...a.decisions); at = a.decisionsNext; } setMore({ rows: [...rows, ...got], next: at }); });
  const older = next ? <BusyButton className="btn btn-secondary sm" onClick={load}>Load older decisions</BusyButton> : null;
  const open = (d: RegisterRow) => L.openModal(`Breach decision, ${d.incidentId}`, (close) => <>
    <DecisionText d={d} />{d.gone ? <p className="field help">The incident was deleted after the retention period. The decision is kept.</p> : null}
    <LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button>{d.path ? <button className="btn btn-primary" onClick={() => { close(); go(d.path!); }}>Open {d.incidentId}</button> : null}</LayerFoot></>, undefined, { wide: true });
  return (
    <Page title="Breach decisions" back={{ href: "/ws/incidents", label: "Incidents" }} sub="Who decided whether an incident was a personal data breach, and why.">
      <div className="banner info" role="note">{m.breach.text} See also your <Link href={INCIDENT_RULES_PATH}>notification rules</Link>.</div>
      {rows.length ? (
        <div className="card inc-list"><div className="c-body flush">
          <DataTable<RegisterRow> id="breachdecisions" label="Breach decisions" rows={rows} rowKey={(d) => d.id} rowLabel={(d) => `${d.incidentId}: ${d.outcomeText}`} columns={COLS} onOpen={open} searchText={(d) => `${d.incidentId} ${d.decider} ${d.confirmedBy ?? ""} ${d.outcomeText}`}
            tabs={[{ key: "In force", label: "In force", match: (d) => d.inForce }, { key: "Replaced", label: "Replaced", match: (d) => !d.inForce }]} />
          {older ? <div style={{ padding: "10px 14px" }}>{older}</div> : null}
        </div></div>
      ) : older ? <Empty icon="gauge" title="Nothing to show yet" action={older}>There is nothing for you on the newest page. Older decisions may be.</Empty>
        : <Empty icon="gauge" title="No breach decisions yet">A decision appears here once somebody decides whether an incident is a personal data breach.</Empty>}
    </Page>
  );
}
