import { useState } from "react";
import { Section, H1, Lead, Hint, ErrLine } from "./parts";
import { MSG } from "@/features/vendorportal/lib/vendorSubmission";
import type { StepOutcome } from "./VerifyEmail";
import { unlessTyped } from "@/lib/unlessTyped";

/** Step 2: 6-digit emailed code. The code lives only in this component's state. Paste allowed; non-digits are stripped. The text is the same
 *  for every address: it never says whether the address is the invited one. `onResend` sends a new code within the server's limits; `onBack`
 *  goes back to the address. */
export default function OtpStep({ masked, onVerify, onResend, onBack, demoHint }: { masked: string; onVerify: (code: string) => Promise<StepOutcome>; onResend: () => Promise<StepOutcome>; onBack: () => void; demoHint?: boolean }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (!/^\d{6}$/.test(code)) { setErr(MSG.codeFormat); return; }
    setBusy(true);
    try { const r = await onVerify(code); if (r.kind === "error") setErr(r.message); setCode(unlessTyped(code, "")); } catch { setErr(MSG.generic); }
    setBusy(false);
  };
  const resend = async () => {
    if (busy) return; setBusy(true); setErr(""); setAgain(false); setCode("");
    try { const r = await onResend(); if (r.kind === "error") setErr(r.message); else setAgain(true); } catch { setErr(MSG.generic); }
    setBusy(false);
  };
  return (
    <Section narrow={560}>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }} noValidate style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <H1>Check your inbox</H1>
        <Lead>If this request was sent to {masked}, a 6-digit code is on its way there. It expires in 10 minutes. If no code arrives, check your junk folder and the address you typed.</Lead>
        <p role="status" style={{ margin: 0 }}>{again ? "A new code was asked for. Use the newest one; earlier codes no longer work." : ""}</p>
        <div className="field">
        <label htmlFor="vp-otp">6-digit code</label>
        <input id="vp-otp" className="input t-code-entry" type="text" name="code" inputMode="numeric" pattern="[0-9]*" autoComplete="one-time-code" maxLength={6}
          aria-invalid={!!err} aria-describedby={err ? "vp-otp-err" : undefined} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setErr(""); }}
          style={{ height: "3rem", width: "11.25rem" }} />
        <ErrLine msg={err} id="vp-otp-err" />
        </div>
        <button type="submit" className="btn btn-primary lg" disabled={busy} style={{ height: "3rem", borderRadius: 999, alignSelf: "flex-start", padding: "0 18px" }}>Verify</button>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="button" className="btn btn-secondary sm" disabled={busy} onClick={() => void resend()}>Send a new code</button>
          <button type="button" className="btn btn-ghost sm" disabled={busy} onClick={onBack}>Use another address</button>
        </div>
        {demoHint ? <Hint>Demo: any 6 digits except <code>000000</code>. Five wrong codes void this link.</Hint> : null}
      </form>
    </Section>
  );
}
