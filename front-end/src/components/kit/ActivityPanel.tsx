/* A record's Activity (phase 2, WS7), from the company's tamper-evident audit log: who did what, on whose behalf, what changed (before →
   after for the key fields), files viewed or downloaded, acknowledgements and approvals, newest first, older entries on request. The server
   decides who may read it (server/ws/activity.ts); the tab is shown only to roles that could (lib/activity.ts). Replaces the History card. */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Avatar, Empty, Icon } from "@/components/ui";
import { activityDutyAllowed, activityModAllowed, activityRoleAllowed, baseRole, type ActivityEntry, type RecordStamps as Stamps } from "@/lib/activity";
import { API_ON, modAllowed } from "@/lib/rbac";
import { useApp, useData } from "@/lib/store";
import { activityOf } from "@/services/activity";
import { RecordStamps, When } from "@/components/ui/When";
import { apiMessage } from "./serverRequests";

/** Whether the signed-in person could open this kind's Activity, by their role or by the Internal Auditor duty (only that duty opens Audit
 *  Logs to anyone but an admin). The server still checks the record. */
export function useCanSeeActivity(kind: string): boolean {
  const role = useApp((s) => s.role);
  return (activityRoleAllowed(role, kind) && activityModAllowed(kind, (m) => modAllowed(role, "ws", m)))
    || (baseRole(role) !== "admin" && modAllowed(role, "ws", "auditlog") && activityDutyAllowed(kind));
}

function Entry({ e }: { e: ActivityEntry }) {
  return (
    <li className="tl-i">
      <span className="tl-dot" aria-hidden="true" />
      <div className="tl-b">
        <div className="tl-t">{e.text}{e.legacy ? <> <span className="tag" title="Written before record activity was recorded: found by its text, without the fields it changed">Older entry</span></> : null}</div>
        <div className="tl-m">
          <Avatar name={e.actor} size={18} /><span>{e.actor}</span>
          {e.onBehalfOf ? <span className="act-behalf">on behalf of <b>{e.onBehalfOf}</b></span> : null}
          <span aria-hidden="true">·</span><When at={e.at} />
        </div>
        {e.changes.length ? (
          <ul className="act-changes" aria-label="What changed">
            {e.changes.map((c) => (
              <li key={c.field}><span className="act-field">{c.label}</span>: {c.from === null ? <i>none</i> : <span>{c.from}</span>} <span aria-label="changed to">→</span> {c.to === null ? <i>none</i> : <span>{c.to}</span>}</li>
            ))}
          </ul>
        ) : null}
        {e.detail ? <div className="act-detail">{e.detail}</div> : null}
      </div>
    </li>
  );
}

/** The entries of one record, 50 at a time. */
export function ActivityPanel({ kind, id }: { kind: string; id: string }) {
  const v = useData();
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null); const [next, setNext] = useState<number | null>(null);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    activityOf(kind, id).then((p) => { if (on) { setEntries(p.entries); setNext(p.next); setErr(""); } }, (e) => { if (on) { setEntries([]); setErr(apiMessage(e, "Could not load the activity")); } });
    return () => { on = false; };
  }, [kind, id, v]);
  const more = async () => {
    if (next == null || busy) return; setBusy(true);
    try { const p = await activityOf(kind, id, next); setEntries((x) => [...(x ?? []), ...p.entries]); setNext(p.next); } catch (e) { setErr(apiMessage(e, "Could not load older activity")); } finally { setBusy(false); }
  };
  if (entries === null) return <p className="field help" role="status">Loading activity…</p>;
  return (
    <div data-testid="activity-panel">
      {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
      {entries.length ? <ol className="tl" aria-label="Activity, newest first">{entries.map((e) => <Entry key={e.n} e={e} />)}</ol>
        : err ? null : <Empty compact icon="log" title="No activity recorded yet">Changes, approvals, files viewed and acknowledgements appear here.</Empty>}
      {next != null ? <div style={{ marginTop: 10 }}><button className="btn btn-secondary sm" disabled={busy} onClick={() => void more()}><Icon name="clock" />Show older activity</button></div> : null}
      {!API_ON ? <p className="field help" style={{ margin: "10px 0 0" }}>Demonstration: built from this browser&apos;s audit log. In production each entry also says which fields changed, before and after.</p> : null}
    </div>
  );
}

type Layer = { openModal: (title: string, body: (close: () => void) => ReactNode, foot?: undefined, opts?: { wide?: boolean }) => void };
/** A record without a page of its own (an access grant, a Trust Center document, a framework requirement): its Activity in a dialog. */
export function openActivity(L: Layer, kind: string, id: string, title: string) {
  L.openModal(`Activity: ${title}`, () => <ActivityPanel kind={kind} id={id} />, undefined, { wide: true });
}
/** A record page's Details and Activity tabs, with the record's created and modified line above them. Roles that cannot read the record's
 *  Activity see the details only. `children` is the page's details (its scrolling body). */
export function RecordTabs({ kind, id, stamps, children }: { kind: string; id: string; stamps?: Stamps | null; children: ReactNode }) {
  const can = useCanSeeActivity(kind); const [tab, setTab] = useState<"details" | "activity">("details");
  const key = (e: KeyboardEvent<HTMLButtonElement>) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); const t = tab === "details" ? "activity" : "details"; setTab(t); document.getElementById(`rt-${t}`)?.focus(); } };
  return (
    <>
      {stamps || can ? (
        <div className="rec-tabs-bar">
          {can ? (
            <div className="tabs" role="tablist" aria-label="Record">
              {(["details", "activity"] as const).map((t) => (
                <button key={t} id={`rt-${t}`} className="tab" role="tab" aria-selected={tab === t} aria-controls={`rt-panel-${t}`} tabIndex={tab === t ? 0 : -1} onKeyDown={key} onClick={() => setTab(t)}>
                  {t === "details" ? "Details" : "Activity"}
                </button>
              ))}
            </div>
          ) : null}
          <RecordStamps stamps={stamps} />
        </div>
      ) : null}
      {tab === "activity" && can
        ? <div className="scroll rec-scroll" id="rt-panel-activity" role="tabpanel" aria-labelledby="rt-activity"><div className="card"><div className="c-body"><ActivityPanel kind={kind} id={id} /></div></div></div>
        : can ? <div id="rt-panel-details" role="tabpanel" aria-labelledby="rt-details" className="rec-tabpanel">{children}</div> : <>{children}</>}
    </>
  );
}
