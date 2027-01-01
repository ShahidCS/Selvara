import Link from "next/link";
import { Chip, Empty, Icon, IconAction, Person, Stepper, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useGo } from "@/lib/route";
import { useApp } from "@/lib/store";
import { OP_LABEL, type IncidentView, type RelatedView } from "@/lib/incidentApi";
import { INCIDENT_STATES, incPathFor, opensIncidents } from "@/lib/incidents";
import type { Run } from "../lib/useIncident";
import { recordHref } from "../lib/records";
import { askAware, askDetails, askLead, askLink, askMerge, askNotIncident, askPeople, askPersonalData, askRestrict, askUnname, askUnrestrict, moveTo } from "./dialogs";
import { Acts, Severity, Written } from "./parts";

export const reportHref = (role: string, followUpOf?: string) => `${opensIncidents(role) ? "/ws/incidents/new" : "/ws/work/report-incident"}${followUpOf ? `?followUpOf=${followUpOf}` : ""}`;
const Related = ({ r, role }: { r: RelatedView; role: string }) => (r.opens ? <Link href={incPathFor(role, r.id)}>{r.id}</Link> : <>another incident</>);

export function DetailsTab({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const go = useGo(); const role = useApp((s) => s.role); const final = x.next === null;
  const canName = !x.can.people; const closed = x.closedAt !== null;
  return (
    <div className="inc-details">
      {x.step >= 0 ? <section className="card inc-steps"><div className="c-body"><Stepper label="Progress of the incident" steps={INCIDENT_STATES.map((s) => ({ key: s, label: s }))} current={x.status === "Closed" ? INCIDENT_STATES.length : x.step} futureLabel="Later" /></div></section> : null}
    <div className="rec-grid">
      <div className="rec-main">
        <section className="card"><div className="c-head"><h2>What happened</h2>{x.can.details ? null : <div className="r"><IconAction sm icon="edit" label="Edit details" onClick={() => askDetails(L, x, run)} /></div>}</div>
          <div className="c-body"><Written>{x.description}</Written></div></section>
        <section className="card"><div className="c-head"><h2>Linked records</h2>{x.can.attach ? null : <div className="r"><button className="btn btn-secondary sm" onClick={() => askLink(L, x, run)}><Icon name="plus" />Link a record</button></div>}</div>
          <div className="c-body flush">
            {x.links.length ? <ul className="inc-rows" aria-label="Linked records">{x.links.map((l) => (
              <li key={l.kind + l.id}><Chip cls="neutral">{l.label}</Chip>
                <span className="inc-rows-t">{l.opens ? <Link href={recordHref(l.kind, l.id)}>{l.name ?? l.id}</Link> : l.id}{l.opens && l.name && !/^[0-9a-f]{8}-/i.test(l.id) && l.id !== l.name ? <span className="cell-sub">{l.id}</span> : l.opens ? null : <span className="cell-sub">Your role does not open this record.</span>}</span>
                {x.can.attach && x.links.length < 50 ? null : <button className="btn btn-ghost sm" aria-label={`Remove the link to ${l.name ?? l.id}`} onClick={() => void run("detach", { kind: l.kind, id: l.id }).then(() => L.toast("Link removed"), (e: Error) => L.toast(e.message, false))}>Remove</button>}</li>))}</ul>
              : <div className="c-body"><Empty compact icon="frameworks" title="Nothing linked yet">Link the risks, vendors, controls, issues or AI systems it touches.</Empty></div>}
          </div></section>
        {x.mergedInto || x.followUpOf || x.followUps.length ? (
          <section className="card"><div className="c-head"><h2>Related incidents</h2></div><div className="c-body"><dl className="meta-grid lstart">
            {x.mergedInto ? <><dt>Merged into</dt><dd><Related r={x.mergedInto} role={role} /></dd></> : null}
            {x.followUpOf ? <><dt>Follows up</dt><dd><Related r={x.followUpOf} role={role} /></dd></> : null}
            {x.followUps.length ? <><dt>Followed up by</dt><dd>{x.followUps.map((r, i) => <span key={r.id}>{i ? ", " : ""}<Related r={r} role={role} /></span>)}</dd></> : null}
          </dl></div></section>
        ) : null}
      </div>
      <aside className="rec-side" aria-label="Facts and actions">
        <section className="card"><div className="c-head"><h2>Facts</h2></div><div className="c-body">
          <dl className="meta-grid lstart">
            <dt>Severity</dt><dd><Severity level={x.severity} /></dd>
            <dt>Type</dt><dd>{x.type ?? <span className="muted">Not set</span>}</dd>
            <dt>Lead</dt><dd>{x.lead ? <Person name={x.lead} size={22} /> : <span className="muted">Nobody yet</span>}</dd>
            <dt>Personal data</dt><dd>{x.personalDataText}</dd>
            <dt>Reported by</dt><dd>{x.reporter}</dd>
            <dt>Reported</dt><dd><When at={x.reportedAt} /></dd>
            <dt>Noticed</dt><dd><When at={x.noticedAt} /></dd>
            <dt>You became aware</dt><dd><When at={x.awareAt} /></dd>
            {closed ? <><dt>Ended</dt><dd><When at={x.closedAt} />{x.closedBy ? <>, by {x.closedBy}</> : null}</dd></> : null}
          </dl>
          {final ? null : <div style={{ marginTop: 12 }}><Acts acts={[
            { label: x.lead ? "Change the lead" : "Set the lead", icon: "user", why: x.can.lead, run: () => askLead(L, x, run) },
            { label: OP_LABEL.aware, icon: "clock", why: x.can.aware, run: () => askAware(L, x, run) },
          ]} /></div>}
        </div></section>
        {final || (x.personalData !== "unknown" && x.personalDataCan.yes && x.personalDataCan.no) ? null : (
          <section className="card"><div className="c-head"><h2>Was personal data involved?</h2></div><div className="c-body">
            <p className="field help" style={{ margin: "0 0 10px" }}>{x.personalData === "unknown" ? "Nobody has answered this yet." : `The answer is: ${x.personalDataText}.`}</p>
            <Acts acts={[x.personalData === "yes" ? null : { label: "Yes", name: "Yes, personal data was involved", why: x.personalDataCan.yes, run: () => askPersonalData(L, x, run, "yes") },
              x.personalData === "no" ? null : { label: "No", name: "No personal data was involved", why: x.personalDataCan.no, run: () => askPersonalData(L, x, run, "no") }]} />
          </div></section>)}
        <section className="card"><div className="c-head"><h2>Who sees it</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <p className="field help" style={{ margin: 0 }}>{x.restricted ? "Restricted: only Company Admins, the lead and the people named here see it." : "Company Admins, Process Owners, the lead and the people named here see it."}</p>
          {x.named.length ? <ul className="inc-people" aria-label="People named">{x.named.map((m) => <li key={m.id}><Person name={m.name} size={22} />{canName ? <button className="btn btn-ghost sm" aria-label={`Take ${m.name} off this incident`} onClick={() => askUnname(L, x, run, m)}>Take off</button> : null}</li>)}</ul> : null}
          {final ? null : <Acts acts={[{ label: "Name somebody", icon: "plus", why: x.can.people, run: () => askPeople(L, x, run) },
            x.restricted ? { label: "Lift the restriction", icon: "unlock", why: x.can.unrestrict, run: () => askUnrestrict(L, x, run) } : { label: "Make restricted", icon: "lock", why: x.can.restrict, run: () => askRestrict(L, x, run) }]} />}
        </div></section>
        <section className="card"><div className="c-head"><h2>Other actions</h2></div><div className="c-body">
          <Acts acts={final ? [{ label: "Report a follow-up", icon: "flag", why: x.can["follow-up"], run: () => go(reportHref(role, x.id)) }] : [
            ...x.moves.filter((m) => m.to !== x.next?.to).map((m) => ({ label: m.label, icon: "refresh", why: m.why, run: () => moveTo(L, x, run, m) })),
            ["Reported", "Triage", "Investigating"].includes(x.status) ? { label: "Merge", icon: "copy", why: x.can.merge, run: () => askMerge(L, x, run) } : null,
            { label: "Not an incident", icon: "x", why: x.can["not-incident"], run: () => askNotIncident(L, x, run) },
          ]} />
        </div></section>
      </aside>
    </div>
    </div>
  );
}
