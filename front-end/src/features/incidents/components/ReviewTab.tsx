import Link from "next/link";
import { useState } from "react";
import { BusyButton, Empty, Icon, StatusChip, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useRecordField } from "@/hooks/useRecordField";
import { uiMessage } from "@/lib/grcSod";
import type { IncidentView } from "@/lib/incidentApi";
import { REVIEW_FIELDS, REVIEW_LABEL, reviewInputBlock, type ReviewField } from "@/lib/incidentSteps";
import { LIMITS } from "@/lib/incidents";
import type { Run } from "../lib/useIncident";
import { useUnsaved } from "../lib/unsaved";
import { recordHref } from "../lib/records";
import { askAction, askClose } from "./dialogs";
import { ErrorText, TextField } from "./fields";
import { Acts, RequestCard, Written } from "./parts";

const HELP: Record<ReviewField, string> = { impact: "Who and what was affected, and for how long.", rootCause: "Why it could happen.", lessons: "What you would do differently.", noActionsWhy: "Only when no action is created below." };
function ReviewForm({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const [err, setErr] = useState("");
  const impact = useRecordField(x, x.impact), rootCause = useRecordField(x, x.rootCause), lessons = useRecordField(x, x.lessons), noActionsWhy = useRecordField(x, x.noActionsWhy);
  const f = { impact, rootCause, lessons, noActionsWhy }; const changed = REVIEW_FIELDS.filter((k) => f[k][0].trim() !== x[k].trim());
  useUnsaved("review", changed.length > 0);
  const save = async () => {
    const body = Object.fromEntries(changed.map((k) => [k, f[k][0].trim()])) as Partial<Record<ReviewField, string>>; const no = reviewInputBlock(body); if (no) { setErr(no); return; }
    setErr(""); try { await run("review", body); for (const k of changed) f[k][2](body[k] ?? ""); L.toast("Review saved"); } catch (e) { setErr(uiMessage(e)); }
  };
  return (
    <section className="card"><div className="c-head"><h2>Review</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {REVIEW_FIELDS.map((k) => <TextField key={k} id={`rv-${k}`} label={REVIEW_LABEL[k]} limit={LIMITS.review} help={HELP[k]} value={f[k][0]} onChange={(v) => { f[k][1](v); setErr(""); }} />)}
      <ErrorText id="rv-err" text={err} />
      <div className="btngrp"><BusyButton className="btn btn-primary sm" disabled={!changed.length} onClick={save}>Save the review</BusyButton><span className="field help" role="status">{changed.length ? "Not saved yet." : "Nothing to save."}</span></div>
    </div></section>
  );
}
function ReviewRead({ x }: { x: IncidentView }) {
  const filled = REVIEW_FIELDS.filter((k) => x[k].trim());
  return (
    <section className="card"><div className="c-head"><h2>Review</h2></div><div className="c-body">
      {x.can.review && x.next ? <p className="field help inc-lock"><Icon name="lock" /><span>{x.can.review}</span></p> : null}
      {filled.length ? <dl className="inc-qa">{filled.map((k) => <div key={k}><dt>{REVIEW_LABEL[k]}</dt><dd><Written>{x[k]}</Written></dd></div>)}</dl> : <p className="field help" style={{ margin: 0 }}>{x.next ? "The review opens once the incident is in review: impact, root cause, lessons and actions." : "No review was written."}</p>}
    </div></section>
  );
}
export function ReviewTab({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const final = x.next === null; const q = x.requests.find((r) => r.what.kind === "close"); const inReview = x.status === "In review";
  return (
    <div className="rec-grid">
      <div className="rec-main">
        {x.can.review ? <ReviewRead x={x} /> : <ReviewForm x={x} run={run} />}
        <section className="card"><div className="c-head"><h2>Actions</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {x.actions.length ? <ul className="inc-rows flat" aria-label="Actions">{x.actions.map((a) => <li key={a.id}><span className="inc-rows-t">{a.opens ? <Link href={recordHref("issue", a.id)}>{a.title}</Link> : a.title}<span className="cell-sub">{a.id}{a.dueDate ? <>, due <When at={a.dueDate} /></> : null}</span></span>{a.status ? <StatusChip s={a.status} /> : <span className="muted">Issue deleted</span>}</li>)}</ul>
            : <Empty compact icon="issues" title={x.next ? "No actions yet" : "No actions"}>{!x.next ? "No action was created for this incident." : inReview ? "Create an action, or say in the review why none is needed." : "Actions are created during the review. Each one becomes an issue."}</Empty>}
          {inReview ? <Acts acts={[{ label: "Create an action", icon: "plus", why: x.can.action, run: () => askAction(L, x, run) }]} /> : null}
        </div></section>
      </div>
      <div className="rec-side">
        {q && q.what.kind === "close" ? <RequestCard q={q}><div><strong>Outcome: {q.what.outcomeKind}</strong><Written>{q.what.text}</Written></div></RequestCard> : null}
        {final ? (
          <section className="card"><div className="c-head"><h2>Outcome</h2></div><div className="c-body"><p style={{ margin: "0 0 6px" }}><strong>{x.outcomeKind ?? x.status}</strong></p><Written empty="No outcome was written.">{x.outcome}</Written>{x.closedAt ? <p className="field help" style={{ margin: "8px 0 0" }}><When at={x.closedAt} />{x.closedBy ? `, by ${x.closedBy}` : ""}</p> : null}</div></section>
        ) : q ? null : (
          <section className="card" data-testid="incident-closing"><div className="c-head"><h2>Before it can be closed</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {x.gaps.length ? <ul className="inc-gaps" aria-label="Still missing">{x.gaps.map((g) => <li key={g.text}><Icon name="dot" /><span>{g.text}</span></li>)}</ul> : <p style={{ margin: 0 }}><Icon name="check" /> Nothing is missing.</p>}
            {/* while something is missing the list above is the reason */}
            {x.gaps.length ? null : <Acts acts={[{ label: "Ask to close", icon: "check", primary: true, why: x.can.close, run: () => askClose(L, x, run) }]} />}
            {x.next && !x.gaps.length ? null : <p className="field help" style={{ margin: 0 }}>A second person then approves the closure.</p>}
          </div></section>
        )}
      </div>
    </div>
  );
}
