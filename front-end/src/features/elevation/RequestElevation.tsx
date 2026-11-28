import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { ELEV_DURATIONS, ELEV_FAIL, ELEV_MAX_MIN, ELEV_REASON_MAX, ELEV_REASON_MIN, validTicket, useElevation } from "@/lib/elevation";
import { clampText } from "@/lib/security";
import { useLayer } from "@/hooks/useLayer";

/** Field errors in the danger colour with an alert icon, so they read differently from the hint they replace. */
const ERR: React.CSSProperties = { color: "var(--bad-ink)", display: "flex", gap: 6, alignItems: "flex-start" };
const ERR_IC: React.CSSProperties = { flex: "none", width: 14, height: 14, marginTop: 2 };
type Step = "form" | "key" | "touch";
/** What is wrong with the ticket reference, so a near miss ("SEC1234") is told what to fix rather than asked again for a reference. */
const ticketError = (t: string) => {
  const v = t.trim();
  if (!v) return ELEV_FAIL.ticket + ".";
  if (/^[A-Z]{2,6}\d{1,6}$/.test(v)) return "Add the dash: use letters, a dash, then digits, such as SEC-1234.";
  return "Use 2 to 6 capital letters, a dash, then up to 6 digits, such as SEC-1234.";
};
/** Request flow: reason (required) -> duration (60 min max) -> SIMULATED hardware-key prompt. No key, credential or challenge is read or generated. */
export function RequestElevation() {
  const L = useLayer(); const el = useElevation();
  const [reason, setReason] = useState(""); const [ticket, setTicket] = useState(""); const [mins, setMins] = useState<number>(30);
  const [step, setStep] = useState<Step>("form"); const [err, setErr] = useState(false); const [terr, setTerr] = useState(false);
  const tm = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (tm.current) clearTimeout(tm.current); }, []);

  if (!el.canElevate) {
    return (
      <div className="card" data-tour="elevation-request"><div className="c-head"><h2>Request elevation</h2></div>
        <div className="c-body"><p className="field help" role="status" style={{ margin: 0 }}>Read-only: only platform super admins can elevate. Support and all other roles stay non-privileged and cannot start an elevated session.</p></div></div>
    );
  }
  if (el.active) {
    return (
      <div className="card" data-tour="elevation-request"><div className="c-head"><h2>Request elevation</h2><div className="r"><span className="chip ok"><Icon name="check" />Elevated</span></div></div>
        <div className="c-body"><dl className="meta-grid lstart" style={{ margin: 0 }}><dt>Ticket</dt><dd className="num">{el.ticket}</dd><dt>Reason</dt><dd>{el.reason}</dd></dl></div></div>
    );
  }
  const next = () => {
    const badR = clampText(reason, ELEV_REASON_MAX).length < ELEV_REASON_MIN; const badT = !validTicket(ticket.trim());
    setErr(badR); setTerr(badT);
    if (badR || badT) { document.getElementById(badR ? "elReason" : "elTicket")?.focus(); return; }
    setStep("key");
  };
  const touch = () => {
    setStep("touch");
    tm.current = setTimeout(() => {
      const r = el.request(reason, mins, ticket.trim());
      if ("why" in r) { setStep("form"); L.toast(ELEV_FAIL[r.why] || "Could not elevate", false); return; }
      setReason(""); setTicket(""); setStep("form"); L.toast("Elevated for " + mins + " min");
    }, 900);
  };
  const cancel = () => { if (tm.current) clearTimeout(tm.current); setStep("form"); };
  return (
    <div className="card" data-tour="elevation-request">
      <div className="c-head"><h2>Request elevation</h2></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {step === "form" ? (
          <>
            <div className={"field" + (err ? " err" : "")}>
              <label htmlFor="elReason">Reason (required, at least {ELEV_REASON_MIN} characters)</label>
              <textarea className="input" id="elReason" maxLength={ELEV_REASON_MAX} aria-invalid={err} aria-describedby="elReasonH" value={reason} onChange={(e) => { setReason(e.target.value.slice(0, ELEV_REASON_MAX)); setErr(false); }} />
              <span className="help" id="elReasonH" style={err ? ERR : undefined}>{err ? <><Icon name="alert" style={ERR_IC} />{ELEV_FAIL.reason + "."}</> : "Recorded in the platform audit log. Maximum " + ELEV_REASON_MAX + " characters."}</span>
            </div>
            <div className={"field" + (terr ? " err" : "")} style={{ maxWidth: 420 }}>
              <label htmlFor="elTicket">Ticket reference (required)</label>
              <input className="input" style={{ maxWidth: 220 }} id="elTicket" maxLength={12} autoComplete="off" placeholder="SEC-1234" aria-invalid={terr} aria-describedby="elTicketH" value={ticket} onChange={(e) => { setTicket(e.target.value.toUpperCase()); setTerr(false); }} />
              <span className="help" id="elTicketH" style={terr ? ERR : undefined}>{terr ? <><Icon name="alert" style={ERR_IC} />{ticketError(ticket)}</> : "2 to 6 capital letters, a dash, up to 6 digits, such as SEC-1234. Recorded in every audit entry of this session."}</span>
            </div>
            <div className="field" style={{ maxWidth: 220 }}>
              <label htmlFor="elMins">Duration (maximum {ELEV_MAX_MIN} minutes)</label>
              <select className="select" id="elMins" value={mins} onChange={(e) => setMins(Number(e.target.value))}>{ELEV_DURATIONS.map((m) => <option key={m} value={m}>{m} minutes</option>)}</select>
            </div>
            <div><button className="btn btn-primary" onClick={next}><Icon name="shieldcheck" />Continue to hardware key</button></div>
          </>
        ) : (
          <>
            <div className="banner warn" role="status"><b>Simulation.</b> This demo does not read a hardware key, network address or role grant. In production the server verifies a hardware security key, an allow-listed network and a just-in-time role before it accepts privileged calls.</div>
            <p style={{ margin: 0 }}>{step === "key" ? "Touch your hardware security key to continue." : "Waiting for the simulated key touch…"}</p>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-primary" disabled={step === "touch"} onClick={touch}><Icon name="shieldcheck" />Simulate key touch</button>
              <button className="btn btn-secondary" onClick={cancel}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
