import { useEffect, useState } from "react";
import { CardGrid, Chip, Empty, Icon, When, Select } from "@/components/ui";
import { DELEGATION_STEP_UP_COPY, endDelegation } from "@/components/kit/DelegationBanners";
import { withStepUp } from "@/components/kit/StepUpPrompt";
import { apiMessage } from "@/components/kit/serverRequests";
import { useLayer } from "@/hooks/useLayer";
import { canDelegate } from "@/lib/accountSections";
import { DELEGATION, givenBy, givenTo, type Delegation } from "@/lib/delegation";
import { getActor } from "@/lib/sod";
import { useApp, useData } from "@/lib/store";
import { unlessTyped } from "@/lib/unlessTyped";
import * as svc from "@/services/delegation";

const DAYS = [1, 3, 7, 14];

/** WS1, Your account › Out of office & delegation (formerly My Work's Delegation tab): hand your named-approver slot to another admin or owner
 *  for a limited time, extend it within the 14-day maximum, or end it (rules: docs/security/SOD_MATRIX.md section 9). Each change asks for a
 *  fresh step-up first; the server refuses it without one. Shown to admins and owners. */
export function DelegationSection() {
  useData(); const role = useApp((s) => s.role);
  useEffect(() => { svc.sweepDelegations(); }, []);
  if (!canDelegate(role)) return null;
  const me = getActor(); const mine = givenBy(me.name); const received = givenTo(me.name);
  return (
    <CardGrid cols={2} label="Out of office & delegation">
      <section className="card" aria-labelledby="deleg-h" data-tour="account-delegation">
        <div className="c-head"><h2 id="deleg-h">Delegate your approvals</h2></div>
        <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p className="field help" style={{ margin: 0 }}>
            Away? Hand your approver slot for policies and member MFA resets to another admin or owner for up to {DELEGATION.MAX_DAYS} days. You can end it at any time.
          </p>
          <details className="field help" style={{ margin: 0 }}>
            <summary style={{ cursor: "pointer", color: "var(--ink-2)", fontWeight: 500 }}>How delegation works</summary>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
              <li>They keep every rule that applies to them: they cannot decide what they raised, wrote or are the subject of.</li>
              <li>Nothing is delegated for platform approvals, and they cannot pass it on.</li>
              <li>Every decision they make for you is recorded as made on your behalf.</li>
              <li>Starting, extending or ending a delegation asks you to confirm it&apos;s you with your authenticator app or a passkey.</li>
              <li>It lasts at most {DELEGATION.MAX_DAYS} days from its start, extensions included. The person you delegate to and your company&apos;s other admins and owners are told when it starts, is extended, ends or runs out.</li>
              <li>It ends when either of you is no longer an active Company Admin or Process Owner.</li>
            </ul>
          </details>
          {mine ? <Current d={mine} /> : <StartForm />}
        </div>
      </section>
      <section className="card" aria-labelledby="deleg-in-h">
        <div className="c-head"><h2 id="deleg-in-h">Delegated to you</h2>{received.length ? <div className="r"><span className="tag num">{received.length}</span></div> : null}</div>
        <div className="c-body">
          {received.length ? (
            <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 6 }} aria-label="Delegated to you">
              {received.map((d) => <li key={d.id}><b>{d.from}</b> until <When at={d.until} />: you can decide requests that name {d.from} as the approver. {d.reason}</li>)}
            </ul>
          ) : <Empty compact icon="check" title="Nothing delegated to you" />}
        </div>
      </section>
    </CardGrid>
  );
}

/** The live delegation: to whom and until when, extend (within the maximum) and end. */
function Current({ d }: { d: Delegation }) {
  const L = useLayer();
  const room = svc.delegationExtendRoom(d);
  const [days, setDays] = useState(1); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const short = reason.trim().length < DELEGATION.REASON_MIN;
  const extend = async () => {
    if (busy) return; setBusy(true); setErr("");
    try {
      const x = await withStepUp(L, svc.DELEGATION_STEP_UP.extend, DELEGATION_STEP_UP_COPY.extend, (token) => svc.extendDelegation(d.id, { days: Math.min(days, room), reason }, token));
      if (x) { setReason(unlessTyped(reason, "")); setDays(unlessTyped(days, 1)); L.toast(`Delegation extended by ${Math.min(days, room)} day${Math.min(days, room) === 1 ? "" : "s"}`); }
    } catch (e) { setErr(apiMessage(e, "Could not extend the delegation")); }
    setBusy(false);
  };
  return (
    <>
      <div className="banner info" role="status" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <Chip cls="info" icon="swap">Delegated</Chip>
        <span style={{ flex: "1 1 260px" }}><strong>Delegated to {d.to}</strong> until <span className="num"><When at={d.until} /></span>. {d.reason}</span>
        <button type="button" className="btn btn-secondary sm" onClick={() => void endDelegation(L, d.id)}><Icon name="x" />End delegation</button>
      </div>
      {room ? (
        <form onSubmit={(e) => { e.preventDefault(); void extend(); }} noValidate style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", gap: 12, maxWidth: 960 }} aria-label="Extend the delegation">
          <div className="field" style={{ margin: 0 }}><label htmlFor="dg-ext-days">Extend by</label>
            <Select id="dg-ext-days" value={Math.min(days, room)} onChange={(e) => setDays(Number(e.target.value))}>{Array.from({ length: room }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} day{n === 1 ? "" : "s"}</option>)}</Select>
            <p className="field help" style={{ margin: "4px 0 0" }}>At most {room} more day{room === 1 ? "" : "s"}: a delegation lasts at most {DELEGATION.MAX_DAYS} days from its start.</p></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="dg-ext-why">Reason for the extension (at least {DELEGATION.REASON_MIN} characters)</label>
            <textarea className="input" id="dg-ext-why" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby={err ? "dg-ext-err" : undefined} aria-invalid={err ? true : undefined} /></div>
          <p className="errmsg" id="dg-ext-err" role="alert" style={{ display: err ? "flex" : "none", margin: 0, gridColumn: "1 / -1" }}><Icon name="alert" style={{ flex: "0 0 auto" }} /><span>{err}</span></p>
          <div style={{ gridColumn: "1 / -1" }}><button type="submit" className="btn btn-secondary" disabled={short || busy}><Icon name="calendar" />Extend delegation</button></div>
        </form>
      ) : <p className="field help" style={{ margin: 0 }}>This delegation already lasts the {DELEGATION.MAX_DAYS}-day maximum. To cover longer, end it and start a new one.</p>}
    </>
  );
}

/** A new delegation: to whom, for how long, why; then the step-up. */
function StartForm() {
  const L = useLayer();
  const people = svc.eligibleDelegates();
  const [to, setTo] = useState(""); const [days, setDays] = useState(7); const [reason, setReason] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const short = reason.trim().length < DELEGATION.REASON_MIN;
  const start = async () => {
    if (busy) return; setBusy(true); setErr("");
    try {
      const d = await withStepUp(L, svc.DELEGATION_STEP_UP.create, DELEGATION_STEP_UP_COPY.create, (token) => svc.createDelegation({ to: to || people[0] || "", days, reason }, token));
      if (d) { setReason(""); setTo(""); L.toast(`Your approvals are delegated to ${d.to}`); }
    } catch (e) { setErr(apiMessage(e, "Could not start the delegation")); }
    setBusy(false);
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void start(); }} noValidate style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", gap: 12, maxWidth: 960 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignContent: "flex-start" }}>
        <div className="field" style={{ flex: "1 1 200px", margin: 0 }}><label htmlFor="dg-to">Delegate to</label>
          <Select id="dg-to" value={to || people[0] || ""} onChange={(e) => setTo(e.target.value)}>{people.map((p) => <option key={p}>{p}</option>)}</Select></div>
        <div className="field" style={{ flex: "0 1 160px", margin: 0 }}><label htmlFor="dg-days">For</label>
          <Select id="dg-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>{DAYS.map((d) => <option key={d} value={d}>{d} day{d === 1 ? "" : "s"}</option>)}</Select></div>
      </div>
      <div className="field" style={{ margin: 0 }}><label htmlFor="dg-why">Reason (at least {DELEGATION.REASON_MIN} characters)</label>
        <textarea className="input" id="dg-why" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby={err ? "dg-err" : undefined} aria-invalid={err ? true : undefined} /></div>
      <p className="errmsg" id="dg-err" role="alert" style={{ display: err ? "flex" : "none", margin: 0, gridColumn: "1 / -1" }}><Icon name="alert" style={{ flex: "0 0 auto" }} /><span>{err}</span></p>
      <div style={{ gridColumn: "1 / -1" }}><button type="submit" className="btn btn-primary" disabled={short || busy || !people.length}><Icon name="access" />Delegate my approvals</button></div>
    </form>
  );
}
