import { BusyButton, Icon } from "@/components/ui";
import { attempt } from "@/components/kit/sodKit";
import { useLayer } from "@/hooks/useLayer";
import type { IncidentView } from "@/lib/incidentApi";
import type { Run } from "../lib/useIncident";
import { askClose, askDetails, askLead, moveTo } from "./dialogs";

export type TabKey = "details" | "timeline" | "breach" | "notices" | "review" | "activity";
/** What moves the incident on, who does it and what is missing. It stays in view above every tab. */
export function NextStepCard({ x, run, open }: { x: IncidentView; run: Run; open: (t: TabKey) => void }) {
  const L = useLayer(); const n = x.next; if (!n) return null;
  const closing = x.requests.find((q) => q.what.kind === "close"); const move = x.moves.find((m) => m.to === n.to); const canDetails = !x.can.details; const canLead = !x.can.lead;
  const why = n.to === "Closed" ? x.can.close : move?.why ?? null;
  const go = closing ? { label: closing.block ? "See the request" : "Decide", run: () => open("review") }
    : n.to === "Closed" ? (why ? null : { label: "Ask to close", run: () => askClose(L, x, run) })
      : move ? (why ? null : { label: move.label, run: () => moveTo(L, x, run, move) }) : x.status === "In review" ? { label: "Open the review", run: () => open("review") } : null;
  return (
    <section className="card inc-next" aria-labelledby="inc-next-h" data-testid="incident-next">
      <div className="inc-next-t">
        <h2 id="inc-next-h" className="eyebrow" tabIndex={-1}>Next step</h2>
        <p className="inc-next-w">{n.text}</p>
        <p className="field help" style={{ margin: 0 }}><Icon name="user" /> {n.who}</p>
        {n.missing.length ? <div className="inc-missing"><span className="flab">Still missing</span><ul>{n.missing.map((m) => <li key={m}>{m}</li>)}</ul></div> : null}
        {/* the rule's own words when the person cannot take the step, unless the list above already says what is missing */}
        {why && !(n.missing.length && (x.status === "Triage" || n.to === "Closed") && canDetails) ? <p className="field help inc-lock"><Icon name="lock" /><span>{why}</span></p> : null}
        {n.also.length ? <ul className="inc-also" aria-label="Also waiting">{n.also.map((a) => <li key={a}><Icon name="alert" /><span>{a}</span></li>)}</ul> : null}
      </div>
      <div className="btngrp">
        {go ? <BusyButton className="btn btn-primary" onClick={() => attempt(L, go.run)}>{go.label}</BusyButton> : null}
        {!go && x.status === "Triage" && canDetails && (!x.severity || !x.type) ? <button className="btn btn-primary" onClick={() => askDetails(L, x, run)}>Fill in the details</button> : !go && x.status === "Triage" && canLead && !x.lead ? <button className="btn btn-primary" onClick={() => askLead(L, x, run)}>Choose a lead</button> : null}
        {x.breach.missing && !x.can.decide ? <button className="btn btn-secondary" onClick={() => open("breach")}>Decide the breach question</button> : null}
      </div>
    </section>
  );
}
