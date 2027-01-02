/* Small parts of the incident pages: the actions with the reasons of the ones that are not possible now, a request that waits, a severity. */
import type { ReactNode } from "react";
import { BusyButton, Chip, Icon, SeverityBars, When } from "@/components/ui";
import { attempt } from "@/components/kit/sodKit";
import { useLayer } from "@/hooks/useLayer";
import type { NoticeState, RequestView } from "@/lib/incidentApi";
import { untilText } from "@/lib/incidentRules";
import { askRequest } from "./dialogs";

export interface Act { label: string; icon?: string; /** why it is not possible now, or null */ why: string | null; run: () => Promise<void> | void; primary?: boolean; danger?: boolean; name?: string }
/** Buttons for what the person can do now. What they cannot do is listed below in words, once for each reason. */
export function Acts({ acts, title }: { acts: (Act | null | false | undefined)[]; /** said before the reasons */ title?: string }) {
  const L = useLayer(); const list = acts.filter(Boolean) as Act[]; const can = list.filter((a) => !a.why); const not = new Map<string, string[]>();
  for (const a of list) if (a.why) not.set(a.why, [...(not.get(a.why) ?? []), a.label]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {can.length ? <div className="btngrp">{can.map((a) => <BusyButton key={a.label} className={`btn ${a.primary ? "btn-primary" : a.danger ? "btn-danger" : "btn-secondary"} sm`} aria-label={a.name} onClick={() => attempt(L, a.run)}>{a.icon ? <Icon name={a.icon} /> : null}{a.label}</BusyButton>)}</div> : null}
      {not.size ? <ul className="inc-why" aria-label={title ?? "Not possible now"}>{[...not].map(([why, labels]) => <li key={why}><Icon name="lock" /><span><strong>{labels.join(", ")}:</strong> {why}</span></li>)}</ul> : null}
    </div>
  );
}
export const Severity = ({ level }: { level: string | null }) => (level ? <SeverityBars level={level} /> : <span className="muted">Not set</span>);
export const RestrictedChip = () => <Chip cls="bad" icon="lock" title="Only Company Admins, the lead and the people named on it see this incident">Restricted</Chip>;
/** What a notice is called now. Its own colours: a questionnaire or a document that was "sent" elsewhere may still wait for an answer. */
const NOTICE: Record<NoticeState, [string, string]> = { Overdue: ["bad", "alert"], "Due within 24 hours": ["warn", "clock"], Due: ["info", "clock"], "Waiting for decision": ["warn", "gauge"], Sent: ["ok", "check"], "Sent late": ["warn", "check"], "Not needed": ["neutral", "x"] };
export const NoticeChip = ({ s }: { s: NoticeState }) => <Chip cls={NOTICE[s][0]} icon={NOTICE[s][1]}>{s}</Chip>;
/** A deadline in the page's time zone, with how far away it is. */
export const Deadline = ({ at, now, settled }: { at: number | null; now: number; settled?: boolean }) => (at === null ? <>No fixed time</> : <><When at={at} />{settled ? null : <> ({untilText(at, now)})</>}</>);

/** A request that waits for a second person: what it asks for, and Approve, Reject or Withdraw, or the reason why not. */
export function RequestCard({ q, children }: { q: RequestView; children: ReactNode }) {
  const L = useLayer();
  return (
    <section className="card inc-request" aria-label={q.title} data-testid="incident-request">
      <div className="c-head"><h2>{q.title}</h2><Chip cls="warn" icon="clock">Waiting for approval</Chip></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="field help" style={{ margin: 0 }}>Asked by {q.requestedBy}, <When at={q.createdAt} />. It runs out on <When at={q.expiresAt} />.</p>
        {children}
        {q.mine ? <p className="field help" style={{ margin: 0 }}>You asked for this, so somebody else decides.</p> : q.block ? <p className="field help" style={{ margin: 0 }}>{q.block}</p> : null}
        <div className="btngrp">
          {!q.block && !q.mine ? <><button className="btn btn-primary btn-decide sm" onClick={() => askRequest(L, q, "approve")}><Icon name="check" />Approve</button><button className="btn btn-secondary sm" onClick={() => askRequest(L, q, "reject")}>Reject</button></> : null}
          {q.mine ? <button className="btn btn-secondary sm" onClick={() => askRequest(L, q, "withdraw")}>Withdraw</button> : null}
        </div>
      </div>
    </section>
  );
}
/** A text a person wrote, with its line breaks. */
export const Written = ({ children, empty = "Nothing written yet." }: { children: string; empty?: string }) => (children.trim() ? <p className="inc-text">{children}</p> : <p className="field help" style={{ margin: 0 }}>{empty}</p>);
