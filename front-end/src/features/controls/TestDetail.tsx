import { scopedTests } from "@/services/audits";
import { useState } from "react";
import { DATA } from "@/lib/data";
import { API_ON } from "@/lib/rbac";
import { Segmented } from "@/components/ui";
import { evidenceExpired, INTEGRATION_DEACTIVATE_BLOCK, INTEGRATION_RESULT_BLOCK, isIntegrationTest, LAST_CHECK_RULE, TEST_FREQUENCIES, TEST_PASS_GRACE_DAYS, TEST_RESULTS, testDueState, testPassUntil } from "@/lib/rulesWs";
import { Chip, SelectList } from "@/components/ui";
import { iAm } from "@/lib/grcSod";
import { bumpData, useApp, useData } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { uiMessage } from "@/lib/grcSod";
const todayIso = () => new Date().toISOString().slice(0, 10);
import { useGo } from "@/lib/route";
import { Empty, Icon, Page, RowActions, Table, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { askReason } from "@/components/kit/ReasonDialog";
import * as svc from "@/features/controls/services/controls";
import { testChip } from "./controlDialogs";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** An automated test as a page (`/ws/controls/test/:id`). */
export function TestDetail({ id }: { id: string }) {
  useData(); useApp((s) => s.role);
  const L = useLayer(); const go = useGo();
  const back = { href: "/ws/controls", label: "Tests" };
  const t = scopedTests([...DATA.tests, ...DATA.archivedTests]).find((x) => x.id === id); // an auditor: only tests supporting a control in their scope
  if (!t) return <Page title="Test not found" back={back}><Empty icon="controls" title="No such test">There is no test with the ID &ldquo;{id}&rdquo;. It may have been deactivated, or the link may be wrong.</Empty></Page>;
  const runWhy = svc.testArchivedBlock(id) || svc.whyCannotRunTests(), // BP-015
    signWhy = svc.testArchivedBlock(id) || (t.pending ? svc.whyCannotSignOff(t) : null), manageWhy = svc.whyCannotManage();
  const at = isIntegrationTest(t.id); // GAP-007: an integration test is recorded and removed only through its integration
  const dis = (why: string | null) => ({ disabled: !!why, title: why || undefined });
  const run = async () => { try { await svc.runTest(id); wsLog("test.run", t.name, "Control"); L.toast("Re-evaluated " + t.id + " from its latest result"); bumpData(); } catch (e) { L.toast(uiMessage(e), false); } };
  const off = () => askReason(L, { title: `Deactivate ${t.id}?`, label: "", confirm: "Deactivate", danger: true, focusCancel: true, intro: `The test stops and cannot be brought back. ${t.controls.length ? `The controls it supports then follow their other tests. ${LAST_CHECK_RULE} A control an audit holds frozen keeps its status until that audit is complete.` : ""}`,
    run: async () => { await svc.deactivateTest(id); wsLog("test.deactivated", id, "Control"); go("/ws/controls"); return "Test deactivated"; } });

  return (
    <Page title={t.name} rid={t.id} back={back} acts={<>
      {API_ON ? <button className="btn btn-primary" {...dis(runWhy || (at ? INTEGRATION_RESULT_BLOCK : null))} onClick={() => L.openModal("Record a result", (close) => <ResultForm id={t.id} close={close} />)}><Icon name="check" />Record result</button> : null}
      <button className="btn btn-secondary" {...dis(runWhy)} onClick={run}><Icon name="refresh" />Run now</button>
      {/* the two main actions stay in view; the rest are under More actions */}
      <RowActions of={t.name} actions={[
        API_ON && !at ? { label: "Frequency", icon: "clock", whyNot: manageWhy || svc.testArchivedBlock(id), run: () => L.openModal("Test frequency", (close) => <FrequencyForm id={t.id} current={t.cadence} close={close} />) } : null,
        { label: "Deactivate", icon: "x", whyNot: manageWhy || (at ? INTEGRATION_DEACTIVATE_BLOCK : null), run: off },
      ]} />
    </>}>
      <RecordTabs kind="test" id={t.id} stamps={stampsOf("test", t, API_ON)}>
      <div className="scroll rec-scroll">
        <div className="rec-grid">
          <div className="rec-main">
            {t.pending ? <div className="card"><div className="c-head"><h2>Pass awaiting sign-off</h2><Chip cls="warn" icon="clock">Awaiting sign-off</Chip></div><div className="c-body">
              <p style={{ margin: "0 0 8px" }}>{t.pending.by} recorded a Pass <When at={t.pending.at} />: {t.pending.note}</p>
              <dl className="meta-grid">{t.pending.evidenceId ? <><dt>Evidence</dt><dd>{t.pending.evidenceId}</dd></> : null}{t.pending.population ? <><dt>Sample</dt><dd>{t.pending.sample} of {t.pending.population}</dd></> : null}</dl>
              <p className="field help">It moves the controls only once someone other than the tester, and not an owner of a covered control, signs it off.</p>
              {signWhy ? <p className="field help">{signWhy}{iAm(t.pending.by) && !runWhy ? " Record a new result to replace this Pass." : ""}</p> : null}
              <div className="btngrp">
                <button className="btn btn-primary" {...dis(signWhy)} onClick={() => L.openModal("Sign off the Pass", (close) => <SignOffForm id={t.id} decision="confirm" close={close} />)}><Icon name="check" />Sign off</button>
                <button className="btn btn-secondary" {...dis(signWhy)} onClick={() => L.openModal("Return the Pass", (close) => <SignOffForm id={t.id} decision="return" close={close} />)}><Icon name="x" />Return</button>
              </div>
            </div></div> : null}
            <div className="card"><div className="c-head"><h2>Test logic</h2></div><div className="c-body">
              <p className="field help" style={{ margin: 0, fontFamily: "var(--mono,monospace)", background: "var(--surface-2)", padding: 10, borderRadius: 8 }}>{t.logic}</p>
            </div></div>
            <div className="card"><div className="c-head"><h2>Results by item</h2></div><div className="c-body flush" style={{ padding: 0 }}>
              <Table cols={[{ t: "Item" }, { t: "Result" }]}>
                {t.items.length ? t.items.map((it: any, i: number) => <tr key={i}><td>{it.item}</td><td>{testChip(it.result)}</td></tr>) : <tr><td colSpan={2} style={{ color: "var(--muted)" }}>No results yet. Run the test to collect them.</td></tr>}
              </Table>
            </div></div>
          </div>
          <aside className="rec-side">
            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid"><dt>Latest result</dt><dd>{testChip(t.result)}</dd><dt>Frequency</dt><dd>{t.cadence}</dd>{t.nextDue ? <><dt>Next due</dt><dd>{t.nextDue}{(() => { const st = testDueState(t, todayIso()); return st ? <> <Chip cls={st === "Overdue" ? "bad" : "warn"} icon="clock">{st}</Chip></> : null; })()}</dd></> : null}{API_ON && t.nextDue && t.result === "Pass" ? <><dt>Pass counts until</dt><dd>{testPassUntil(t)}</dd></> : null}{t.population ? <><dt>Sample</dt><dd>{t.sample} of {t.population}</dd></> : null}{t.evidenceId ? <><dt>Evidence</dt><dd>{t.evidenceId}</dd></> : null}{t.signedOff ? <><dt>Signed off by</dt><dd>{t.signedOff.name}</dd></> : null}<dt>Result recorded</dt><dd><When at={t.last} /></dd><dt>Last evaluated</dt><dd><When at={t.evaluated} empty="Not since the result" /></dd><dt>Source</dt><dd>{t.source}</dd></dl>
            </div></div>
            <div className="card"><div className="c-head"><h2>Controls this test supports</h2></div><div className="c-body">
              <div className="btngrp">{t.controls.map((c: string) => <button key={c} className="fchip" onClick={() => go(`/ws/controls/${encodeURIComponent(c)}`)}><Icon name="controls" />{c}</button>)}</div>
            </div></div>
          </aside>
        </div>
      </div>
      </RecordTabs>
    </Page>
  );
}

/** Production: a person records what a manual check found, with a note; linked controls follow the result. Phase 4c: a Pass names its
 *  evidence (accepted, unexpired, linked to a covered control, accepted by someone else) and the population and sample checked; it may wait
 *  for a second person's sign-off (the company's settings decide; the server enforces it). */
function ResultForm({ id, close }: { id: string; close: () => void }) {
  const L = useLayer(); const t = DATA.tests.find((x) => x.id === id);
  const [result, setResult] = useState<string>("Pass"); const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [evidenceId, setEvidenceId] = useState(""); const [population, setPopulation] = useState(""); const [sample, setSample] = useState("");
  const usable = ((DATA.evidence || []) as any[]).filter((e) => e.review?.status === "Accepted" && e.attachments?.length && (e.controls || []).some((c: string) => t?.controls.includes(c)) && !evidenceExpired(e, todayIso()) && !iAm(e.review?.by));
  const save = async () => {
    if (busy) return; setBusy(true);
    const extra = result === "Pass" ? { evidenceId: evidenceId || undefined, ...(population || sample ? { population: Number(population), sample: Number(sample) } : {}) } : {};
    try { const r = await svc.recordTestResult(id, result, note, extra); close(); L.toast(r?.pending ? "Pass recorded: it waits for someone else's sign-off" : "Result recorded: " + result); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      {t ? <p style={{ margin: "0 0 10px" }}><strong>{t.name}</strong> ({t.id}){t.result ? `, latest result ${t.result}` : ""}.</p> : null}
      <p className="field help" style={{ marginTop: 0 }}>The owner of a control this test covers cannot record its result: someone else tests it.</p>
      <div className="field"><Segmented<string> label="Result" value={result} onChange={setResult} options={TEST_RESULTS.map((r) => ({ value: r, label: r }))} /></div>
      {result === "Pass" ? <>
        <div className="field"><label htmlFor="tr-ev">Evidence the Pass rests on</label>
          {usable.length ? <SelectList className="select" id="tr-ev" value={evidenceId} onChange={(e) => { setEvidenceId(e.target.value); setErr(""); }}>
            <option value="">None</option>{usable.map((e) => <option key={e.id} value={e.id}>{e.id} {e.name}</option>)}</SelectList>
            : <input className="input" id="tr-ev" placeholder="EV-…" maxLength={40} value={evidenceId} onChange={(e) => { setEvidenceId(e.target.value.trim()); setErr(""); }} />}
          <p className="field help">Accepted, unexpired evidence with a file, linked to a control this test covers, accepted by someone other than you.</p></div>
        <div style={{ display: "flex", gap: 12 }}>
          <div className="field" style={{ flex: 1 }}><label htmlFor="tr-pop">Population</label><input className="input" id="tr-pop" inputMode="numeric" value={population} onChange={(e) => { setPopulation(e.target.value.replace(/\D/g, "")); setErr(""); }} /></div>
          <div className="field" style={{ flex: 1 }}><label htmlFor="tr-sam">Sample checked</label><input className="input" id="tr-sam" inputMode="numeric" value={sample} onChange={(e) => { setSample(e.target.value.replace(/\D/g, "")); setErr(""); }} /></div>
        </div>
      </> : null}
      <div className="field"><label htmlFor="tr-note">What you checked (at least 10 characters)</label><textarea className="input" id="tr-note" data-focus rows={3} maxLength={500} style={{ resize: "vertical" }} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="tr-err" /></div>
      <p className="field help errmsg" id="tr-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>Record result</button>
      </div>
    </>
  );
}

/** Phase 4c: a second person confirms or returns a Pass waiting for sign-off, with a note. */
function SignOffForm({ id, decision, close }: { id: string; decision: "confirm" | "return"; close: () => void }) {
  const L = useLayer(); const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { await svc.signOffTest(id, decision, note); close(); L.toast(decision === "confirm" ? "Pass signed off" : "Pass returned to the tester"); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>{decision === "confirm" ? "You checked the tester's evidence and sample. The controls this test covers follow the Pass." : "The Pass is withdrawn and the tester is told why."}</p>
      <div className="field"><label htmlFor="so-note">{decision === "confirm" ? "What you reviewed" : "Why you return it"} (at least 10 characters)</label><textarea className="input" id="so-note" data-focus rows={3} maxLength={500} style={{ resize: "vertical" }} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="so-err" /></div>
      <p className="field help errmsg" id="so-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>{decision === "confirm" ? "Sign off" : "Return"}</button>
      </div>
    </>
  );
}

/** Phase 4c: how often a manual test is due; the scheduler announces it to the owners of its controls. */
function FrequencyForm({ id, current, close }: { id: string; current: string; close: () => void }) {
  const L = useLayer(); const [f, setF] = useState<string>((TEST_FREQUENCIES as readonly string[]).includes(current) ? current : "Quarterly");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { const r = await svc.setTestFrequency(id, f); close(); L.toast(r?.nextDue ? `Frequency set: next due ${r.nextDue}` : "Frequency set: on demand"); bumpData(); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="tf-f">Frequency</label><SelectList className="select" id="tf-f" data-focus value={f} onChange={(e) => { setF(e.target.value); setErr(""); }}>{TEST_FREQUENCIES.map((x) => <option key={x}>{x}</option>)}</SelectList>
        <p className="field help">The next-due day counts from the latest result. The owners of the controls it covers are told 7 days before and on the day; 7 days late it is Overdue and the admins are told too. More than {TEST_PASS_GRACE_DAYS} days late, a Pass stops counting and the test needs data.</p></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>Save</button>
      </div>
    </>
  );
}
