import Link from "next/link";
import { Empty, Icon, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { modAllowed } from "@/lib/rbac";
import { useApp } from "@/lib/store";
import type { IncidentView, NoticeView } from "@/lib/incidentApi";
import { hoursText, SEND_NOTE } from "@/lib/incidentRules";
import { INCIDENT_RULES_PATH, opensIncidents } from "@/lib/incidents";
import type { Run } from "../lib/useIncident";
import { useMinute } from "../lib/clock";
import { byDeadline } from "../lib/shown";
import { askNotice, askSent, askWaive } from "./dialogs";
import { Acts, Deadline, NoticeChip } from "./parts";

/** Also true of a rule somebody confirms while the report waits. */
const AGAIN = "when triage starts and when the severity is set.";
/** Why a report has no notice yet: only the answer yes asks the rules at once. */
const BEFORE_TRIAGE: Record<IncidentView["personalData"], string> = {
  yes: `None of your notification rules applies yet. They are checked again ${AGAIN}`,
  unknown: "Your rules are checked when triage starts, or as soon as somebody answers that personal data was involved. The time already runs from when you became aware.",
  no: "Your rules are checked when triage starts. The time already runs from when you became aware.",
};
/** Said once: on its own, or as the start of why nobody marks the notice as not needed. */
const ASKED = "The breach decision asks for this notice.";
function Notice({ x, run, n, now }: { x: IncidentView; run: Run; n: NoticeView; now: number }) {
  const L = useLayer(); const role = useApp((s) => s.role); const settled = n.status === "Sent" || n.status === "Not needed"; const acts = x.next !== null && n.status !== "Not needed";
  return (
    <li data-testid="incident-notice">
      <div className="inc-notice-h"><h3>{n.name}</h3><NoticeChip s={n.state} /></div>
      <dl className="meta-grid lstart">
        <dt>Tell</dt><dd>{n.recipientLabel}</dd>
        <dt>Deadline</dt><dd className={n.state === "Overdue" ? "inc-late" : undefined}><Deadline at={n.dueAt} now={now} settled={settled} />{n.hours !== null ? <span className="cell-sub">{hoursText(n.hours)} after you became aware</span> : null}</dd>
        <dt>Comes from</dt><dd>{n.source}</dd>
      </dl>
      {n.waiting ? <p className="field help" style={{ margin: 0 }}><Icon name="gauge" /> {x.status === "Reported" ? "Nobody has started the triage yet" : "The breach decision is still missing"}. The time already runs, and you can send this notice and record it before {x.status === "Reported" ? "the triage and the breach decision" : "the decision"}.</p> : null}
      {n.requiredBy && !(acts && n.can.waive?.startsWith(ASKED)) ? <p className="field help" style={{ margin: 0 }}>{ASKED}</p> : null}
      {n.sends.map((s) => <div key={s.at} className="inc-send"><Icon name="check" /><div><strong>Sent <When at={s.sentAt} /></strong>{s.late ? ", after the deadline" : ""}<span className="cell-sub">{s.channel}{s.reference ? `, reference ${s.reference}` : ""}. Recorded by {s.by}, <When at={s.at} />.</span>{s.note ? <p className="inc-text">{s.note}</p> : null}
        {s.evidenceId ? <span className="cell-sub">Evidence: {modAllowed(role, "ws", "evidence") ? <Link href={`/ws/evidence/${encodeURIComponent(s.evidenceId)}`}>{s.evidenceId}</Link> : s.evidenceId}</span> : null}</div></div>)}
      {n.waivedWhy ? <p className="field help" style={{ margin: 0 }}>Not needed{n.waivedBy ? `, recorded by ${n.waivedBy}` : ""}{n.waivedAt ? <>, <When at={n.waivedAt} /></> : null}: {n.waivedWhy}</p> : null}
      {!acts ? null : <Acts acts={[
        { label: n.sends.length ? "Record another" : "Record as sent", name: `${n.sends.length ? "Record another sending of" : "Record as sent"}: ${n.name}`, icon: "check", primary: !n.sends.length, why: n.can.send, run: () => askSent(L, x, run, n) },
        n.status === "Sent" ? null : { label: "Mark as not needed", name: `Mark as not needed: ${n.name}`, why: n.can.waive, run: () => askWaive(L, run, n) },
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
          {x.notices.length ? <><ul className="inc-stack" aria-label="Notices">{byDeadline(x.notices).map((n) => <Notice key={n.id} x={x} run={run} n={n} now={now} />)}</ul>{x.status === "Reported" ? <p className="field help" style={{ margin: "14px 0 0" }}>Your notification rules are checked again {AGAIN}</p> : null}</>
            : <Empty compact icon="bell" title="No notices">{final ? "Nobody had to be told." : x.status === "Reported" ? BEFORE_TRIAGE[x.personalData] : "None of your notification rules applies. Add a notice by hand if somebody has to be told."}</Empty>}
        </div></section>
    </div>
  );
}
