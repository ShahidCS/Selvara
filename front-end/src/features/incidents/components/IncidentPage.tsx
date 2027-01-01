import { useCallback, useState, type KeyboardEvent, type ReactNode } from "react";
import { Chip, Empty, Icon, Page, PageSkeleton, RecordStamps, StatusChip, When } from "@/components/ui";
import { ActivityPanel, useCanSeeActivity } from "@/components/kit/ActivityPanel";
import { useLayer } from "@/hooks/useLayer";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import type { IncidentReceipt, IncidentView } from "@/lib/incidentApi";
import { isOpenNotice } from "@/lib/incidentRules";
import { REPORT_STATE } from "@/lib/incidentSteps";
import { API_ON } from "@/lib/rbac";
import { stampsOf } from "@/services/activity";
import { useKeepFocus } from "../lib/focus";
import { useIncident, type Run } from "../lib/useIncident";
import { Unsaved } from "../lib/unsaved";
import { BreachTab } from "./BreachTab";
import { DetailsTab } from "./DetailsTab";
import { NextStepCard, type TabKey } from "./NextStep";
import { NoticesTab } from "./NoticesTab";
import { RestrictedChip, Severity } from "./parts";
import { ReviewTab } from "./ReviewTab";
import { TimelineTab } from "./TimelineTab";

export interface Back { href: string; label: string }
/** One incident, in the module (/ws/incidents/INC-n) and for people without the module in My Work (/ws/work/INC-n): the record for whoever sees it,
 *  the receipt for its reporter, and the same "not found" for everybody else. */
export function IncidentPage({ id, back }: { id: string; back: Back }) {
  const { answer, error, retry, run } = useIncident(id);
  if (answer === undefined) return error ? <Page title={id} back={back}><div className="empty page-error" role="alert"><div className="ei"><Icon name="alert" /></div><h4>This incident did not load</h4><p>{error}</p><button className="btn btn-primary" onClick={retry}>Try again</button></div></Page> : <PageSkeleton kind="record" label="Loading the incident" />;
  if (answer === null) return <Page title="Incident not found" back={back}><Empty icon="alert" title="No such incident">There is no incident &ldquo;{id}&rdquo; that you can see. The link may be wrong, or you are not named on it.</Empty></Page>;
  return answer.kind === "receipt" ? <Receipt r={answer} back={back} /> : <Record key={answer.id} x={answer} run={run} back={back} stale={error} retry={retry} />;
}

/** What a reporter who does not see the incident reads: their own title, when, and where it stands. */
function Receipt({ r, back }: { r: IncidentReceipt; back: Back }) {
  const s = REPORT_STATE[r.state];
  return (
    <Page title={r.title} rid={r.id} back={back} status={<span className="inc-marks"><Chip cls={s.cls} icon={s.icon}>{r.label}</Chip></span>}>
      <div className="scroll rec-scroll"><section className="card" style={{ maxWidth: 720 }} data-testid="incident-receipt"><div className="c-head"><h2>Your report</h2></div><div className="c-body">
        <p style={{ marginTop: 0 }}>{r.text}</p>
        <dl className="meta-grid lstart"><dt>Reported</dt><dd><When at={r.reportedAt} /></dd><dt>Where it stands</dt><dd>{r.label}</dd></dl>
      </div></section></div>
    </Page>
  );
}

/** What is said once an incident ended, in place of the next step. */
function Ended({ x }: { x: IncidentView }) {
  return <div className="banner info" role="note" data-testid="incident-ended"><strong>{x.status === "Closed" ? "This incident is closed." : x.status === "Merged" ? "This incident was merged into another one." : "This was not an incident."}</strong> It cannot be changed any more.{x.can["follow-up"] ? null : " If something new happens, report a follow-up under Details."}</div>;
}
function Record({ x, run, back, stale, retry }: { x: IncidentView; run: Run; back: Back; stale: string; retry: () => void }) {
  const L = useLayer(); const activity = useCanSeeActivity("incident"); const [tab, setTab] = useState<TabKey>("details");
  const [unsaved, setUnsaved] = useState<Record<string, boolean>>({});
  const tell = useCallback((form: string, on: boolean) => setUnsaved((u) => (!!u[form] === on ? u : { ...u, [form]: on })), []);
  useUnsavedGuard(Object.values(unsaved).some(Boolean), L, { stays: true });
  useKeepFocus(x, () => document.getElementById("inc-next-h") ?? document.getElementById(`inc-tab-${tab}`)); // what comes next, or the open tab once it ended
  const open = x.notices.filter(isOpenNotice).length;
  const tabs: { key: TabKey; label: string; n?: number; dirty?: boolean; body: ReactNode }[] = [
    { key: "details", label: "Details", body: <DetailsTab x={x} run={run} /> },
    { key: "timeline", label: "Timeline", dirty: unsaved.note, body: <TimelineTab x={x} run={run} /> },
    { key: "breach", label: "Breach assessment", dirty: unsaved.assessment, body: <BreachTab x={x} run={run} /> },
    { key: "notices", label: "Notifications", n: open, body: <NoticesTab x={x} run={run} /> },
    { key: "review", label: "Review", dirty: unsaved.review, body: <ReviewTab x={x} run={run} /> },
    ...(activity ? [{ key: "activity" as const, label: "Activity", body: <div className="card"><div className="c-body"><ActivityPanel kind="incident" id={x.id} /></div></div> }] : []),
  ];
  const go = (k: TabKey) => { setTab(k); document.getElementById(`inc-tab-${k}`)?.focus(); };
  const key = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (n >= 0) { e.preventDefault(); go(tabs[n].key); }
  };
  return (
    <Unsaved.Provider value={tell}>
      <Page title={x.title} rid={x.id} back={back} status={<span className="inc-marks"><StatusChip s={x.status} />{x.severity ? <Severity level={x.severity} /> : <span className="muted">Severity not set</span>}{x.restricted ? <RestrictedChip /> : null}</span>}>
        {stale ? <p className="errmsg" role="alert"><Icon name="alert" /><span>The newest version did not load: {stale} <button className="linkbtn inline" onClick={retry}>Try again</button></span></p> : null}
        {x.legacyText ? <div className="banner info" role="note">{x.legacyText}</div> : null}
        {x.next ? <NextStepCard x={x} run={run} open={go} /> : <Ended x={x} />}
        <div className="rec-tabs-bar">
          <div className="tabs" role="tablist" aria-label="Incident">{tabs.map((t, i) => (
            <button key={t.key} id={`inc-tab-${t.key}`} className="tab" role="tab" aria-selected={tab === t.key} aria-controls={`inc-panel-${t.key}`} tabIndex={tab === t.key ? 0 : -1} onKeyDown={(e) => key(e, i)} onClick={() => setTab(t.key)}>
              {t.label}{t.n ? <> <span className="dt-n">{t.n}<span className="vh"> open</span></span></> : null}{t.dirty ? <><span aria-hidden="true"> *</span><span className="vh">, not saved</span></> : null}
            </button>))}</div>
          <RecordStamps stamps={stampsOf("incident", x, API_ON)} />
        </div>
        {/* every tab stays in the page, so what is typed on one is still there after looking at another; Activity is read when it is opened */}
        {tabs.map((t) => (t.key === "activity" && tab !== "activity" ? null : (
          <div key={t.key} id={`inc-panel-${t.key}`} role="tabpanel" aria-labelledby={`inc-tab-${t.key}`} tabIndex={0} className="scroll rec-scroll" style={tab === t.key ? undefined : { display: "none" }}>{t.body}</div>)))}
      </Page>
    </Unsaved.Provider>
  );
}
