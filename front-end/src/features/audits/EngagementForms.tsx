import { useState } from "react";
import { Chip, Segmented, SelectList, Icon } from "@/components/ui";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { bumpData } from "@/lib/store";
import { uiMessage } from "@/lib/grcSod";
import { AUDIT_TYPES, ENGAGEMENT_TEST_RESULTS, auditPeriodText } from "@/lib/rulesWs";
import * as svc from "@/services/audits";

/* Phase 4e (ROLE_JOURNEYS_REVIEW.md section 1.1 item 7): the engagement type and period (management), the auditor's verdict on shared
   evidence and the auditor's control test records. Production only: the server enforces every rule; these forms explain. */
/* eslint-disable @typescript-eslint/no-explicit-any */

/** The engagement's type and period in words, or null before they are set. */
export const engagementText = (a: any): string | null => (a?.type ? auditPeriodText(a.type, a.periodFrom ?? "", a.periodTo ?? "") : null);

function Err({ id, err }: { id: string; err: string }) {
  return <p className="field help errmsg" id={id} role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>;
}
function Actions({ close, busy, save, label }: { close: () => void; busy: boolean; save: () => void; label: string }) {
  return (
    <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
      <button className="btn btn-secondary" onClick={close}>Cancel</button>
      <button className="btn btn-primary" disabled={busy} onClick={save}>{label}</button>
    </div>
  );
}

function PeriodForm({ L, a, close }: { L: LayerApi; a: any; close: () => void }) {
  const [type, setType] = useState<string>(a.type ?? "Type II"); const [from, setFrom] = useState<string>(a.periodFrom ?? ""); const [to, setTo] = useState<string>(a.periodTo ?? "");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { const r = await svc.setEngagementPeriod(a.id, type, from, type === "Type I" ? from : to); close(); L.toast("Engagement: " + r.period); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <div className="field"><Segmented<string> label="Type" value={type} onChange={(v) => { setType(v); setErr(""); }} options={AUDIT_TYPES.map((x) => ({ value: x, label: x }))} /></div>
      <p className="field help">Type I is as of one day. A Type II observation period covers 90 to 366 days. The period is fixed once the populations are frozen.</p>
      <div style={{ display: "flex", gap: 12 }}>
        <div className="field" style={{ flex: 1 }}><label htmlFor="ep-from">{type === "Type I" ? "As of" : "From"}</label><input className="input" id="ep-from" type="date" data-focus value={from} onChange={(e) => { setFrom(e.target.value); setErr(""); }} aria-describedby="ep-err" /></div>
        {type === "Type I" ? null : <div className="field" style={{ flex: 1 }}><label htmlFor="ep-to">To</label><input className="input" id="ep-to" type="date" value={to} onChange={(e) => { setTo(e.target.value); setErr(""); }} aria-describedby="ep-err" /></div>}
      </div>
      <Err id="ep-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Save" />
    </>
  );
}
export const openEngagementPeriod = (L: LayerApi, a: any) => L.openModal("Engagement type and period", (close) => <PeriodForm L={L} a={a} close={close} />);

function VerdictForm({ L, a, evidenceId, close }: { L: LayerApi; a: any; evidenceId: string; close: () => void }) {
  const cur = a.verdicts?.[evidenceId];
  const [verdict, setVerdict] = useState<"Sufficient" | "Insufficient">(cur?.verdict ?? "Sufficient"); const [comment, setComment] = useState<string>(cur?.comment ?? "");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { await svc.setEvidenceVerdict(a.id, evidenceId, verdict, comment); close(); L.toast(`${evidenceId}: ${verdict}`); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <div className="field"><Segmented<"Sufficient" | "Insufficient"> label="Verdict" value={verdict} onChange={(v) => { setVerdict(v); setErr(""); }} options={[{ value: "Sufficient", label: "Sufficient" }, { value: "Insufficient", label: "Insufficient" }]} /></div>
      <div className="field"><label htmlFor="vd-c">{verdict === "Insufficient" ? "What is missing (at least 10 characters)" : "Comment (optional)"}</label><textarea className="input" id="vd-c" data-focus rows={3} maxLength={1000} style={{ resize: "vertical" }} value={comment} onChange={(e) => { setComment(e.target.value); setErr(""); }} aria-describedby="vd-err" /></div>
      <p className="field help">Management and the person who collected it are told. The verdict is for the version you looked at.</p>
      <Err id="vd-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Record verdict" />
    </>
  );
}
export const openVerdict = (L: LayerApi, a: any, evidenceId: string) => L.openModal(`Verdict on ${evidenceId}`, (close) => <VerdictForm L={L} a={a} evidenceId={evidenceId} close={close} />);
/** A verdict as a chip with its icon and word (never colour alone). */
export const VerdictChip = ({ v }: { v?: { verdict: string; ver?: number } }) =>
  !v ? <span style={{ color: "var(--muted)" }}>No verdict</span> : <Chip cls={v.verdict === "Sufficient" ? "ok" : "bad"} icon={v.verdict === "Sufficient" ? "check" : "alert"}>{v.verdict}{v.ver ? ` (v${v.ver})` : ""}</Chip>;

function TestForm({ L, a, close }: { L: LayerApi; a: any; close: () => void }) {
  const controls: string[] = svc.sharedOf(a).controls;
  const [ctrl, setCtrl] = useState<string>(controls[0] ?? ""); const [procedure, setProcedure] = useState(""); const [population, setPopulation] = useState(""); const [sample, setSample] = useState("");
  const [result, setResult] = useState<string>("Pass"); const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try {
      const r = await svc.recordEngagementTest(a.id, { controlId: ctrl, procedure, population: Number(population), sample: Number(sample), result, note });
      close(); L.toast(`${r.id} recorded. Sample items: ${r.picked.slice(0, 20).join(", ")}${r.picked.length > 20 ? ", …" : ""}`); bumpData();
    } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  const num = (v: string) => v.replace(/\D/g, "");
  return (
    <>
      <div className="field"><label htmlFor="et-c">Control (shared with this engagement)</label><SelectList className="select" id="et-c" data-focus value={ctrl} onChange={(e) => { setCtrl(e.target.value); setErr(""); }}>{controls.map((x) => <option key={x} value={x}>{x}</option>)}</SelectList></div>
      <div className="field"><label htmlFor="et-p">Procedure (at least 10 characters)</label><textarea className="input" id="et-p" rows={2} maxLength={1000} style={{ resize: "vertical" }} value={procedure} onChange={(e) => { setProcedure(e.target.value); setErr(""); }} /></div>
      <div style={{ display: "flex", gap: 12 }}>
        <div className="field" style={{ flex: 1 }}><label htmlFor="et-pop">Population</label><input className="input" id="et-pop" inputMode="numeric" value={population} onChange={(e) => { setPopulation(num(e.target.value)); setErr(""); }} /></div>
        <div className="field" style={{ flex: 1 }}><label htmlFor="et-s">Sample size</label><input className="input" id="et-s" inputMode="numeric" value={sample} onChange={(e) => { setSample(num(e.target.value)); setErr(""); }} /></div>
      </div>
      <p className="field help">Selvara picks the sample items from a seed it keeps with the test, so anyone can pick the same items again.</p>
      <div className="field"><Segmented<string> label="Result" value={result} onChange={(v) => { setResult(v); setErr(""); }} options={ENGAGEMENT_TEST_RESULTS.map((x) => ({ value: x, label: x }))} /></div>
      <div className="field"><label htmlFor="et-n">{result === "Exception" ? "The exception (at least 10 characters)" : "Note (optional)"}</label><textarea className="input" id="et-n" rows={2} maxLength={1000} style={{ resize: "vertical" }} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} aria-describedby="et-err" /></div>
      <Err id="et-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Record test" />
    </>
  );
}
export const openEngagementTest = (L: LayerApi, a: any) => L.openModal("Record a control test", (close) => <TestForm L={L} a={a} close={close} />);
