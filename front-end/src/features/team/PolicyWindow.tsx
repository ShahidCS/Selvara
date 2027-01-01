import { useEffect, useState } from "react";
import { Chip, Icon, Segmented, Skeleton, StatusChip, When } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage } from "@/components/kit/serverRequests";
import { REASON_MIN } from "@/lib/rules";
import { policyWindowText } from "@/lib/rulesWs";
import { useData } from "@/lib/store";
import { unlessTyped } from "@/lib/unlessTyped";
import * as svc from "@/services/policyWindow";

/* Owner decision 2026-12-06 (evening, "make it configurable"): the policy approval window, in Team & Rules › Policy approvals. How long the
   named approver has to decide a policy version waiting in the approvals queue; when it lapses the version returns to draft for its owner.
   24 hours by default, whole hours from 24 to 336 (14 days). Only a company admin changes it. A shorter window applies at once; a longer one
   waits for a second company admin (never the requester), one request at a time. A change applies to requests opened from then on: an open
   request keeps its expiry. The service decides every change again (services/policyWindow.ts, server/ws/policyWindow.ts). */
const SHORT: Record<number, string> = { 24: "24 h", 48: "48 h", 72: "72 h", 168: "7 days", 336: "14 days" };
const shortText = (h: number) => SHORT[h] ?? policyWindowText(h);

export function PolicyWindow({ manage }: { manage: boolean }) {
  const v = useData(); const L = useLayer();
  const [cur, setCur] = useState<svc.PolicyWindowView | null>(null); const [err, setErr] = useState("");
  const [pick, setPick] = useState<number | null>(null); const [reason, setReason] = useState(""); const [formErr, setFormErr] = useState(""); const [busy, setBusy] = useState(false);
  const load = () => svc.getPolicyWindow().then((x) => { setCur(x); setErr(""); }, (e) => setErr(apiMessage(e, "Could not load the policy approval window")));
  useEffect(() => { let on = true; svc.getPolicyWindow().then((x) => { if (on) { setCur(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the policy approval window")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!cur) return <Skeleton />;
  const chosen = pick ?? cur.hours;
  const longer = chosen > cur.hours;
  const waiting = cur.requests.find((r) => r.status === "Pending");
  const choices = cur.choices.includes(cur.hours) ? cur.choices : [...cur.choices, cur.hours].sort((a, b) => a - b);
  const save = async () => {
    if (busy) return;
    if (chosen === cur.hours) { setFormErr(`The policy approval window is already ${policyWindowText(cur.hours)}.`); return; }
    if (longer && reason.trim().length < REASON_MIN) { setFormErr(`A longer window needs a reason of at least ${REASON_MIN} characters (a second company admin reads it).`); return; }
    setBusy(true);
    try {
      const out = await svc.setPolicyWindow(chosen, reason.trim());
      setPick(unlessTyped(pick, null)); setReason(unlessTyped(reason, "")); setFormErr("");
      L.toast(out.pending ? "Sent for approval: a second company admin decides" : `Policy approval window: ${policyWindowText(out.hours)}`);
      await load();
    } catch (e) { setFormErr(apiMessage(e, "Could not change the policy approval window")); }
    setBusy(false);
  };
  return (
    <div data-testid="policy-approval-window">
      <div className="sectitle" style={{ marginTop: 0 }}>Policy approval window</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>How long a policy&apos;s named approver has to decide a version waiting in the approvals queue. If they do not decide in time, the version returns to draft for its owner, who submits it again. {policyWindowText(cur.defaultHours)} by default. A change applies to requests opened from then on: a request already waiting keeps its own deadline. A shorter window applies at once; a longer one waits for a second company admin. Every change is recorded in the audit log with the value before and after.</p>
      <p style={{ margin: "0 0 8px" }}>Now: <strong>{policyWindowText(cur.hours)}</strong>{waiting ? <> <Chip cls="warn" icon="clock">Lengthening to {policyWindowText(waiting.hours)} waits for approval</Chip></> : null}</p>
      {manage ? (
        <>
          <Segmented<string> label="Policy approval window" value={String(chosen)} onChange={(x) => { setPick(Number(x)); setFormErr(""); }}
            options={choices.map((h) => ({ value: String(h), label: shortText(h), text: policyWindowText(h) }))} />
          {longer ? <div className="field" style={{ marginTop: 10 }}><label htmlFor="pw-reason">Why lengthen it to {policyWindowText(chosen)}? (at least {REASON_MIN} characters)</label><textarea className="input" id="pw-reason" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setFormErr(""); }} /></div> : null}
          <p className="field help" style={{ margin: "6px 0 0" }}>{chosen === cur.hours ? "" : longer ? `Lengthening to ${policyWindowText(chosen)} waits for a second company admin; the window stays ${policyWindowText(cur.hours)} until then.` : `Shortening to ${policyWindowText(chosen)} applies at once to requests opened from now on.`}</p>
          <p className="field help errmsg" role="alert" style={{ display: formErr ? "flex" : "none" }}><Icon name="alert" /><span>{formErr}</span></p>
          <div className="btngrp" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-primary sm" disabled={busy || chosen === cur.hours} onClick={save}>{longer ? "Ask for approval" : "Save"}</button>
            {chosen !== cur.hours ? <button type="button" className="btn btn-ghost sm" onClick={() => { setPick(null); setReason(""); setFormErr(""); }}>Cancel</button> : null}
          </div>
        </>
      ) : <p className="field help" style={{ margin: 0 }}>Only a company admin can change it.</p>}
      <div className="sectitle" style={{ marginTop: 20 }}>Requests for a second company admin</div>
      {cur.requests.length ? (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 8 }}>
          {cur.requests.map((r) => (
            <li key={r.id} className="card" style={{ boxShadow: "none", padding: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: "1 1 260px" }}><strong>{r.title}</strong>
                <span className="field help" style={{ display: "block", margin: 0 }}>Requested by {r.requestedBy} on <When at={r.createdAt} />{r.reason ? `. Reason: ${r.reason}` : ""}{r.status === "Pending" ? <>. Lapses <When at={r.expiresAt} /></> : null}</span></span>
              {r.status === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <StatusChip s={r.status} />}
              {r.status === "Pending" && manage ? (r.mine
                ? <><span className="field help" style={{ margin: 0 }}>{r.block}</span><button type="button" className="btn btn-ghost sm" aria-label={`Withdraw: ${r.title}`} onClick={async () => { try { await svc.decidePolicyWindowRequest(r.id, "withdraw"); L.toast("Request withdrawn"); await load(); } catch (e) { L.toast(apiMessage(e, "Could not withdraw the request"), false); } }}><Icon name="x" />Withdraw</button></>
                : r.block ? <span className="field help" style={{ margin: 0 }}>{r.block}</span>
                : <span className="btngrp">
                    <button type="button" className="btn btn-secondary sm" aria-label={`Approve: ${r.title}`} onClick={() => L.openModal("Approve request", (close) => <Decide r={r} decision="approve" close={close} done={load} />)}><Icon name="check" />Approve</button>
                    <button type="button" className="btn btn-ghost sm" aria-label={`Reject: ${r.title}`} onClick={() => L.openModal("Reject request", (close) => <Decide r={r} decision="reject" close={close} done={load} />)}><Icon name="x" />Reject</button>
                  </span>) : null}
            </li>
          ))}
        </ul>
      ) : <p className="field help" style={{ margin: 0 }}>No requests yet. A request to lengthen the window appears here for a second company admin.</p>}
    </div>
  );
}

function Decide({ r, decision, close, done }: { r: svc.PolicyWindowRequest; decision: "approve" | "reject"; close: () => void; done: () => Promise<unknown> }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true);
    try { await svc.decidePolicyWindowRequest(r.id, decision, reason.trim()); close(); L.toast(decision === "approve" ? `Approved: the policy approval window is ${policyWindowText(r.hours)} for requests opened from now on` : "Request rejected"); await done(); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 6px" }}><strong>{r.title}</strong></p>
      <p className="field help" style={{ marginTop: 0 }}>Requested by {r.requestedBy} on <When at={r.createdAt} />.{r.reason ? ` Reason: ${r.reason}` : ""}</p>
      <div className="field"><label htmlFor="pwd-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="pwd-reason" data-focus rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className={`btn ${decision === "approve" ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{decision === "approve" ? "Approve" : "Reject"}</button>
      </LayerFoot>
    </div>
  );
}
