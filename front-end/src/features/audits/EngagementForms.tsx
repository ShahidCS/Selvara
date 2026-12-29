import { useState } from "react";
import { Chip, Segmented, SelectList, StatusChip, Icon } from "@/components/ui";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { bumpData } from "@/lib/store";
import { uiMessage } from "@/lib/grcSod";
import { AUDIT_TYPES, ENGAGEMENT_TEST_RESULTS, auditPeriodText } from "@/lib/rulesWs";
import { HAND_OVER_LABEL } from "@/lib/engagementWork";
import { API_ON } from "@/lib/rbac";
import * as svc from "@/services/audits";

/* Phase 4e (ROLE_JOURNEYS_REVIEW.md section 1.1 item 7): the engagement type and period (management), the auditor's verdict on shared
   evidence, the auditor's control tests, and the lead auditor's access. The server enforces every rule; these forms explain. */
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

/** The items a sample picked, in words. */
export const itemsText = (picked: number[], max = 40): string => `${picked.slice(0, max).join(", ")}${picked.length > max ? `, and ${picked.length - max} more` : ""}`;
/** A test's result as a chip with its icon and word; a sample without a result says so. */
export const TestResultChip = ({ result }: { result?: string }) => (!result ? <Chip cls="info" icon="clock">Sample drawn</Chip> : <StatusChip s={result === "Exception" ? "Fail" : result} />);
const num = (v: string) => v.replace(/\D/g, "");
function SampleFields({ population, sample, set }: { population: string; sample: string; set: (x: { population?: string; sample?: string }) => void }) {
  return (
    <div style={{ display: "flex", gap: 12 }}>
      <div className="field" style={{ flex: 1 }}><label htmlFor="et-pop">Population</label><input className="input" id="et-pop" inputMode="numeric" value={population} onChange={(e) => set({ population: num(e.target.value) })} /></div>
      <div className="field" style={{ flex: 1 }}><label htmlFor="et-s">Sample size</label><input className="input" id="et-s" inputMode="numeric" value={sample} onChange={(e) => set({ sample: num(e.target.value) })} /></div>
    </div>
  );
}

/* A control test has two steps (owner decision 2026-12-29): the sample is drawn and stored, then its result is recorded. */
function DrawForm({ L, a, close }: { L: LayerApi; a: any; close: () => void }) {
  const controls: string[] = svc.sharedOf(a).controls;
  const [ctrl, setCtrl] = useState<string>(controls[0] ?? ""); const [procedure, setProcedure] = useState(""); const [size, setSize] = useState({ population: "", sample: "" });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { const r = await svc.drawEngagementSample(a.id, { controlId: ctrl, procedure, population: Number(size.population), sample: Number(size.sample) }); close(); L.toast(`${r.id}: sample drawn, items ${itemsText(r.picked, 20)}`); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="et-c">Control (shared with this engagement)</label><SelectList className="select" id="et-c" data-focus value={ctrl} onChange={(e) => { setCtrl(e.target.value); setErr(""); }}>{controls.map((x) => <option key={x} value={x}>{x}</option>)}</SelectList></div>
      <div className="field"><label htmlFor="et-p">Procedure (at least 10 characters)</label><textarea className="input" id="et-p" rows={2} maxLength={1000} style={{ resize: "vertical" }} value={procedure} onChange={(e) => { setProcedure(e.target.value); setErr(""); }} aria-describedby="et-err" /></div>
      <SampleFields {...size} set={(x) => { setSize({ ...size, ...x }); setErr(""); }} />
      <p className="field help">Selvara picks the items and keeps them with the test. Look at those items, then record the result. Drawing the sample again needs a reason, which the audit log keeps.</p>
      <Err id="et-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Draw sample" />
    </>
  );
}
export const openDrawSample = (L: LayerApi, a: any) => L.openModal("Draw a sample for a control test", (close) => <DrawForm L={L} a={a} close={close} />);

/** What is kept with a control test: its sampled items in full, the seed that picked them, who drew it and who recorded its result. */
export function TestFacts({ t }: { t: any }) {
  const who = (by?: string, at?: string) => [by, at].filter(Boolean).join(", ");
  return (
    <dl className="meta-grid lstart">
      <dt>Control</dt><dd>{t.ctrl}</dd><dt>Sample</dt><dd>{t.sample} of {t.population}</dd>
      <dt>Items</dt><dd className="num" style={{ overflowWrap: "anywhere" }}>{(t.picked ?? []).join(", ")}</dd>
      <dt>Seed</dt><dd className="num" style={{ overflowWrap: "anywhere" }}>{t.seed}</dd>
      {who(t.by, t.at) ? <><dt>Sample drawn by</dt><dd>{who(t.by, t.at)}</dd></> : null}
      <dt>Result</dt><dd><TestResultChip result={t.result} /></dd>
      {t.result && who(t.resultBy, t.resultAt) ? <><dt>Result recorded by</dt><dd>{who(t.resultBy, t.resultAt)}</dd></> : null}
    </dl>
  );
}
export const openTestFacts = (L: LayerApi, t: any) => L.openModal(`Details of ${t.id}`, <TestFacts t={t} />);

function ResultForm({ L, a, t, close }: { L: LayerApi; a: any; t: any; close: () => void }) {
  const [result, setResult] = useState<string>("Pass"); const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { await svc.recordEngagementResult(a.id, t.id, { result, note, seed: t.seed }); close(); L.toast(`${t.id}: ${result} recorded`); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><strong>{t.ctrl}</strong>: {t.procedure}</p>
      <p style={{ margin: "0 0 10px" }}>Sample of {t.sample} from {t.population}, items <span className="num">{t.picked.join(", ")}</span>.</p>
      <div className="field"><Segmented<string> label="Result" value={result} onChange={(v) => { setResult(v); setErr(""); }} options={ENGAGEMENT_TEST_RESULTS.map((x) => ({ value: x, label: x }))} /></div>
      <div className="field"><label htmlFor="et-n">{result === "Exception" ? "The exception (at least 10 characters)" : "Note (optional)"}</label><textarea className="input" id="et-n" data-focus rows={2} maxLength={1000} style={{ resize: "vertical" }} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} aria-describedby="et-err" /></div>
      <p className="field help">The result is for these items and is recorded once.</p>
      <Err id="et-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Record result" />
    </>
  );
}
export const openTestResult = (L: LayerApi, a: any, t: any) => L.openModal(`Result of ${t.id}`, (close) => <ResultForm L={L} a={a} t={t} close={close} />);

function RedrawForm({ L, a, t, close }: { L: LayerApi; a: any; t: any; close: () => void }) {
  const [reason, setReason] = useState(""); const [size, setSize] = useState({ population: String(t.population), sample: String(t.sample) }); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { const r = await svc.redrawEngagementSample(a.id, t.id, { reason, population: Number(size.population), sample: Number(size.sample) }); close(); L.toast(`${r.id}: sample drawn again, items ${itemsText(r.picked, 20)}`); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}>Replaces the sample of <strong>{t.id}</strong> on {t.ctrl} with a new one. The audit log keeps your reason, the earlier sample and the new one.</p>
      <SampleFields {...size} set={(x) => { setSize({ ...size, ...x }); setErr(""); }} />
      <div className="field"><label htmlFor="et-r">Reason for drawing again (at least 10 characters)</label><textarea className="input" id="et-r" data-focus rows={2} maxLength={500} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-describedby="et-err" /></div>
      <Err id="et-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Draw again" />
    </>
  );
}
export const openRedrawSample = (L: LayerApi, a: any, t: any) => L.openModal(`Draw the sample of ${t.id} again`, (close) => <RedrawForm L={L} a={a} t={t} close={close} />);

/** Management gives the lead auditor access (owner decision 2026-12-29): the dialog says what they will see, and an earlier auditor's work is
 *  handed over only when the box is ticked. */
function GrantForm({ L, a, close }: { L: LayerApi; a: any; close: () => void }) {
  const people = svc.leadCandidates(a); const [who, setWho] = useState<string>(people[0]?.id ?? ""); const [until, setUntil] = useState(""); const [hand, setHand] = useState(false);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const earlier = who ? svc.earlierWorkFor(a, who) : "";
  const save = async () => {
    if (busy) return; if (!who) { setErr("Invite the external auditor in Team & Rules with the Auditor role first."); return; } if (API_ON && !until) { setErr("Choose a date."); return; } setBusy(true);
    try { await svc.grantAuditorAccess(a.id, who, until, !!earlier && hand); close(); L.toast("Auditor access granted"); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}>{people.length ? <>For <strong>{a.name}</strong>. The auditor leads this engagement: they raise requests, draft findings, close requests and generate the report. You can then assign more auditors to the same access. {API_ON ? "Access ends by itself on its last day." : ""}</> : "Invite the external auditor in Team & Rules with the Auditor role first."}</p>
      {people.length ? <div className="field"><label htmlFor="ga-who">External auditor</label><SelectList className="select" id="ga-who" data-focus value={who} onChange={(e) => { setWho(e.target.value); setHand(false); setErr(""); }}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectList></div> : null}
      {API_ON ? <div className="field"><label htmlFor="ga-until">Access ends on</label><input className="input" id="ga-until" type="date" value={until} onChange={(e) => { setUntil(e.target.value); setErr(""); }} aria-describedby="ga-err" /></div> : null}
      <div className="sectitle" id="ga-sees">They will see</div>
      <ul aria-labelledby="ga-sees" style={{ margin: "0 0 10px", paddingLeft: 18 }}>{svc.grantShows(a).map((x) => <li key={x}>{x}</li>)}{earlier && hand ? <li>The earlier work: {earlier}</li> : null}</ul>
      {earlier ? <div className="field"><label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={hand} onChange={(e) => setHand(e.target.checked)} />{HAND_OVER_LABEL}</label>
        <p className="field help">{hand ? "They see the earlier auditor's work listed above." : `They will not see an earlier auditor's work: ${earlier}. You keep seeing it.`}</p></div> : null}
      <Err id="ga-err" err={err} />
      <Actions close={close} busy={busy} save={save} label="Grant access" />
    </>
  );
}
export const openGrantAccess = (L: LayerApi, a: any) => L.openModal("Send to auditor", (close) => <GrantForm L={L} a={a} close={close} />);
