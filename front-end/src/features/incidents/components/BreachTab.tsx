import { useState } from "react";
import { BusyButton, Chip, Empty, FormMessage, Icon, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useRecordField } from "@/hooks/useRecordField";
import { uiMessage } from "@/lib/grcSod";
import type { DecisionView, IncidentView } from "@/lib/incidentApi";
import { isOpenNotice } from "@/lib/incidentRules";
import { ASSESSMENT_FIELDS, ASSESSMENT_LABEL, LIMITS, assessmentInputBlock, type Assessment, type AssessmentField } from "@/lib/incidents";
import type { Run } from "../lib/useIncident";
import { breachChip } from "../lib/shown";
import { useUnsaved } from "../lib/unsaved";
import { askDecide, askNewDecision, askPersonalData } from "./dialogs";
import { ErrorText, TextField } from "./fields";
import { Acts, RequestCard, Written } from "./parts";

/** The six questions. Only the answers that changed are sent, and what is typed while a save runs stays. */
function AssessmentForm({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const [err, setErr] = useState(""); const was = (k: AssessmentField) => x.assessment[k] ?? "";
  const dataKinds = useRecordField(x, was("dataKinds")), people = useRecordField(x, was("people")), peopleCount = useRecordField(x, was("peopleCount")), consequences = useRecordField(x, was("consequences")), measures = useRecordField(x, was("measures")), recommendation = useRecordField(x, was("recommendation"));
  const f = { dataKinds, people, peopleCount, consequences, measures, recommendation }; const changed = ASSESSMENT_FIELDS.filter((k) => f[k][0].trim() !== was(k).trim());
  useUnsaved("assessment", changed.length > 0);
  const save = async () => {
    const body: Assessment = Object.fromEntries(changed.map((k) => [k, f[k][0].trim()])); const no = assessmentInputBlock(body); if (no) { setErr(no); return; }
    setErr(""); try { await run("assessment", body); for (const k of changed) f[k][2](body[k] ?? ""); L.toast("Assessment saved"); } catch (e) { setErr(uiMessage(e)); }
  };
  return (
    <section className="card"><div className="c-head"><h2>Assessment</h2><span className="sub">Draft for the people who decide</span></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {ASSESSMENT_FIELDS.map((k) => <TextField key={k} id={`ba-${k}`} label={ASSESSMENT_LABEL[k]} limit={LIMITS.assessment} rows={k === "peopleCount" ? 1 : 3} oneLine={k === "peopleCount"} value={f[k][0]} onChange={(v) => { f[k][1](v); setErr(""); }} />)}
      <ErrorText id="ba-err" text={err} />
      <div className="btngrp"><BusyButton className="btn btn-primary sm" disabled={!changed.length} onClick={save}>Save the assessment</BusyButton><span className="field help" role="status">{changed.length ? "Not saved yet." : "Nothing to save."}</span></div>
    </div></section>
  );
}
const AssessmentRead = ({ x }: { x: IncidentView }) => (
  <section className="card"><div className="c-head"><h2>Assessment</h2></div><div className="c-body">
    {x.can.assessment ? <p className="field help inc-lock"><Icon name="lock" /><span>{x.can.assessment}</span></p> : null}
    {ASSESSMENT_FIELDS.some((k) => x.assessment[k]?.trim()) ? <dl className="inc-qa">{ASSESSMENT_FIELDS.filter((k) => x.assessment[k]?.trim()).map((k) => <div key={k}><dt>{ASSESSMENT_LABEL[k]}</dt><dd><Written>{x.assessment[k] ?? ""}</Written></dd></div>)}</dl> : <p className="field help" style={{ margin: 0 }}>No assessment was written.</p>}
  </div></section>
);
export function DecisionText({ d }: { d: DecisionView }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}><strong>{d.outcomeText}</strong>{d.inForce ? <Chip cls="ok" icon="check">In force</Chip> : <Chip cls="neutral" icon="archive">Replaced</Chip>}</div>
      <Written>{d.reasons}</Written>
      <p className="field help" style={{ margin: 0 }}>Decided by {d.decider} as {d.asLabel}, <When at={d.at} />.{d.fallbackWhy ? ` ${d.fallbackWhy}` : ""}</p>
      {d.confirmedBy ? <p className="field help" style={{ margin: 0 }}>Confirmed by {d.confirmedBy}, <When at={d.confirmedAt} />.{d.confirmedWhy ? ` ${d.confirmedWhy}` : ""}</p> : null}
      <p className="field help" style={{ margin: 0 }}>At that time: severity {d.severity ?? "not set"}, type {d.type ?? "not set"}, aware since <When at={d.awareAt} />.</p>
    </div>
  );
}

export function BreachTab({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const final = x.next === null; const q = x.requests.find((r) => r.what.kind === "breach"); const chip = breachChip(x, !!q);
  return (
    <div className="rec-grid">
      <div className="rec-main">{x.can.assessment ? <AssessmentRead x={x} /> : <AssessmentForm x={x} run={run} />}</div>
      <div className="rec-side">
        {q && q.what.kind === "breach" ? <RequestCard q={q}><div><strong>{q.what.outcomeText}</strong><Written>{q.what.reasons}</Written></div><p className="field help" style={{ margin: 0 }}>Decided by {q.what.decider} as {q.what.asLabel}.{q.what.fallbackWhy ? ` ${q.what.fallbackWhy}` : ""}</p></RequestCard> : null}
        <section className="card" data-testid="incident-decision"><div className="c-head"><h2>Breach decision</h2><Chip cls={chip.cls} icon={chip.icon}>{chip.text}</Chip></div>
          <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <p className="field help" style={{ margin: 0 }}>Personal data involved: <strong>{x.personalDataText}</strong></p>
            {x.status === "Reported" && x.personalData === "yes" ? <p className="field help" style={{ margin: 0 }}>Somebody decides this once triage has started.{x.notices.some(isOpenNotice) ? " The deadlines already run: see Notifications. A notice can be sent and recorded before the decision." : ""}</p> : null}
            {x.breach.nobody && x.breach.deciders ? <FormMessage>{x.breach.deciders}</FormMessage> : x.breach.deciders ? <p className="field help" style={{ margin: 0 }}>{x.breach.deciders}</p> : null}
            {final ? null : <Acts acts={[
              !x.breach.open ? null : x.breach.nobody ? null : { label: x.breach.current ? "Decide again" : "Decide", icon: "gauge", primary: !x.breach.current, why: x.can.decide, run: () => askDecide(L, x, run) },
              x.breach.current ? { label: "Ask for a new decision", icon: "refresh", why: x.can["ask-decision"], run: () => askNewDecision(L, x, run) } : null,
              x.personalData === "yes" || (x.personalDataCan.yes && x.personalData !== "unknown") ? null : { label: "Personal data was involved", icon: "flag", why: x.personalDataCan.yes, run: () => askPersonalData(L, x, run, "yes") },
            ]} />}
          </div></section>
        <section className="card"><div className="c-head"><h2>Decisions</h2></div><div className="c-body">
          {x.decisions.length ? <ol className="inc-stack" aria-label="Decisions, newest first">{x.decisions.map((d) => <li key={d.id}><DecisionText d={d} /></li>)}</ol> : <Empty compact icon="gauge" title="No decision yet">Decisions are kept with the reasons and are never changed. A new one replaces the one before.</Empty>}
        </div></section>
      </div>
    </div>
  );
}
