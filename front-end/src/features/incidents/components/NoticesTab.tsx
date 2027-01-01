import Link from "next/link";
import { Empty, Icon, StatusChip, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { modAllowed } from "@/lib/rbac";
import { useApp } from "@/lib/store";
import type { IncidentView, NoticeView } from "@/lib/incidentApi";
import { SEND_NOTE } from "@/lib/incidentRules";
import { INCIDENT_RULES_PATH, opensIncidents } from "@/lib/incidents";
import type { Run } from "../lib/useIncident";
import { useMinute } from "../lib/clock";
import { askNotice, askSent, askWaive } from "./dialogs";
import { Acts, Deadline } from "./parts";

function Notice({ x, run, n, now }: { x: IncidentView; run: Run; n: NoticeView; now: number }) {
  const L = useLayer(); const role = useApp((s) => s.role); const settled = n.status === "Sent" || n.status === "Not needed"; const final = x.next === null;
  return (
    <li data-testid="incident-notice">
      <div className="inc-notice-h"><h3>{n.name}</h3><StatusChip s={n.state} /></div>
      <dl className="meta-grid lstart">
        <dt>Tell</dt><dd>{n.recipientLabel}</dd>
        <dt>Deadline</dt><dd className={n.state === "Overdue" ? "inc-late" : undefined}><Deadline at={n.dueAt} now={now} settled={settled} />{n.hours !== null ? <span className="cell-sub">{n.hours} hours after you became aware</span> : null}</dd>
        <dt>Comes from</dt><dd>{n.source}</dd>
      </dl>
      {n.waiting ? <p className="field help" style={{ margin: 0 }}><Icon name="gauge" /> The breach decision is still missing. The time already runs, and you can send this notice before the decision.</p> : null}
      {n.requiredBy ? <p className="field help" style={{ margin: 0 }}>The breach decision asks for this notice.</p> : null}
      {n.sends.map((s) => <div key={s.at} className="inc-send"><Icon name="check" /><div><strong>Sent <When at={s.sentAt} /></strong>{s.late ? ", after the deadline" : ""}<span className="cell-sub">{s.channel}{s.reference ? `, reference ${s.reference}` : ""}. Recorded by {s.by}, <When at={s.at} />.</span>{s.note ? <p className="inc-text">{s.note}</p> : null}
        {s.evidenceId ? <span className="cell-sub">Evidence: {modAllowed(role, "ws", "evidence") ? <Link href={`/ws/evidence/${encodeURIComponent(s.evidenceId)}`}>{s.evidenceId}</Link> : s.evidenceId}</span> : null}</div></div>)}
      {n.waivedWhy ? <p className="field help" style={{ margin: 0 }}>Not needed{n.waivedBy ? `, recorded by ${n.waivedBy}` : ""}{n.waivedAt ? <>, <When at={n.waivedAt} /></> : null}: {n.waivedWhy}</p> : null}
      {final || n.status === "Not needed" ? null : <Acts acts={[
        { label: n.sends.length ? "Record another" : "Record as sent", name: `${n.sends.length ? "Record another sending of" : "Record as sent"}: ${n.name}`, icon: "check", primary: !n.sends.length, why: n.can.send, run: () => askSent(L, x, run, n) },
        n.status === "Sent" ? null : { label: "Not needed", name: `Not needed: ${n.name}`, why: n.can.waive, run: () => askWaive(L, run, n) },
      ]} />}
    </li>
  );
}
export function NoticesTab({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const role = useApp((s) => s.role); const now = useMinute(); const final = x.next === null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 900 }}>
      <div className="banner info" role="note">{SEND_NOTE}{opensIncidents(role) ? <> The notices come from your <Link href={INCIDENT_RULES_PATH}>notification rules</Link>.</> : null}</div>
      <section className="card"><div className="c-head"><h2>Notices</h2>{x.can.notice || final ? null : <div className="r"><button className="btn btn-secondary sm" onClick={() => askNotice(L, x, run)}><Icon name="plus" />Add a notice</button></div>}</div>
        <div className="c-body">
          {x.can.notice && !final ? <p className="field help inc-lock"><Icon name="lock" /><span>Add a notice: {x.can.notice}</span></p> : null}
          {x.notices.length ? <ul className="inc-stack" aria-label="Notices">{x.notices.map((n) => <Notice key={n.id} x={x} run={run} n={n} now={now} />)}</ul>
            : <Empty compact icon="bell" title="No notices">{final ? "Nobody had to be told." : "None of your notification rules applies. Add a notice by hand if somebody has to be told."}</Empty>}
        </div></section>
    </div>
  );
}
