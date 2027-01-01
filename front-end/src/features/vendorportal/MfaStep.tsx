import { useEffect, useRef, useState } from "react";
import { AuthenticatorSetup } from "@/components/kit/AuthenticatorSetup";
import { DemoCodeNotice } from "@/components/kit/DemoCodeNotice";
import type { MfaResult, SecondStep } from "@/features/vendorportal/services/vendorPortal";
import { Section, H1, Lead, ErrLine } from "./parts";
import { unlessTyped } from "@/lib/unlessTyped";

/** Step 3 (GAP-055): the second step, before any questionnaire data is shown. A contact without an authenticator app adds one (scan the QR code
 *  or type the key, then confirm with a code) and is shown their recovery codes once; afterwards each sign-in asks for a code from the app or
 *  a recovery code. The checks are on the server (server/vendorportal.ts); this only collects the code. `demoCode` (demonstration build only)
 *  reads the code an authenticator app would show now. `onRestart` starts an expired set-up again, with a new key, in the same session. */
export default function MfaStep({ mode, setup, account, submit, onDone, onEnded, onRestart, demoCode }: {
  mode: SecondStep; setup: { secret: string; uri: string } | null; account?: string;
  submit: (code: string, recovery: boolean) => Promise<MfaResult>; onDone: (r: Extract<MfaResult, { ok: true }>) => void; onEnded: (why: string) => void; onRestart: () => Promise<void>;
  demoCode?: () => Promise<string>;
}) {
  const [code, setCode] = useState(""); const [recovery, setRecovery] = useState(false); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false); const [shown, setShown] = useState(""); const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, [recovery, mode]);
  useEffect(() => {
    if (!demoCode) return;
    let on = true; const tick = () => { demoCode().then((c) => { if (on) setShown(c); }, () => undefined); };
    tick(); const t = window.setInterval(tick, 5_000); return () => { on = false; window.clearInterval(t); };
  }, [demoCode, setup]);
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    const c = code.trim();
    if (!c) { setErr(recovery ? "Enter a recovery code." : "Enter the 6-digit code."); ref.current?.focus(); return; } // not an attempt
    if (!recovery && !/^\d{6}$/.test(c)) { setErr("Enter the 6-digit code."); ref.current?.focus(); return; }
    setBusy(true); setErr("");
    try {
      const r = await submit(c, recovery);
      setCode(unlessTyped(code, ""));
      if (r.ok === false) { if (r.ended) { onEnded(r.error); return; } setErr(r.error); if (r.expired) setExpired(true); else ref.current?.focus(); } else { onDone(r); return; }
    } catch { setErr("Something went wrong. Please try again."); }
    setBusy(false);
  };
  const enroll = mode === "enroll";
  const restart = async () => {
    if (busy) return; setBusy(true); setCode("");
    try { await onRestart(); setExpired(false); setErr(""); } catch { setErr("Something went wrong. Please try again."); }
    setBusy(false);
  };
  return (
    <Section narrow={620}>
      <form onSubmit={go} noValidate style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <H1>{enroll ? "Add an authenticator app" : "Enter your authenticator code"}</H1>
        <Lead>{enroll
          ? "Your answers and evidence are confidential, so an authenticator app is required before the questionnaire opens. Add Selvara to an app such as Microsoft Authenticator, Google Authenticator or 1Password, then enter the 6-digit code it shows. You will use it each time you return."
          : recovery ? "Enter one of your recovery codes. Each works once." : "Enter the 6-digit code from the authenticator app you added for this portal."}</Lead>
        {enroll && setup && !expired ? <AuthenticatorSetup secret={setup.secret} uri={setup.uri} email={account} /> : null}
        {demoCode && shown ? <DemoCodeNotice heading="Demo only." statement="There is no phone in this demonstration. The code your authenticator app would show now:" code={shown} closing="Real vendor contacts read it from their app." /> : null}
        <div className="field">
          <label htmlFor="vp-mfa">{recovery ? "Recovery code" : "Authentication code"}</label>
          <input ref={ref} id="vp-mfa" className="input num t-code-entry" type="text" disabled={expired} inputMode={recovery ? "text" : "numeric"} autoComplete="one-time-code" maxLength={recovery ? 12 : 6} spellCheck={false}
            aria-invalid={!!err} aria-describedby={err ? "vp-mfa-err" : undefined} value={code}
            onChange={(e) => { setCode(recovery ? e.target.value.toUpperCase().slice(0, 12) : e.target.value.replace(/\D/g, "").slice(0, 6)); setErr(""); }}
            style={{ letterSpacing: recovery ? "var(--type-tracking-code)" : undefined, height: "3rem", width: recovery ? "14rem" : "11.25rem" }} />
          <ErrLine msg={err} id="vp-mfa-err" />
        </div>
        {expired ? <><p style={{ margin: 0 }}>You get a new key to scan. Remove the entry you added before from your app.</p>
          <button type="button" className="btn btn-primary lg" disabled={busy} style={{ height: "3rem", borderRadius: 999, alignSelf: "flex-start", padding: "0 18px" }} onClick={() => void restart()}>Start again</button></> : <button type="submit" className="btn btn-primary lg" disabled={busy || (enroll && !setup)} style={{ height: "3rem", borderRadius: 999, alignSelf: "flex-start", padding: "0 18px" }}>{busy ? "Checking…" : enroll ? "Verify and continue" : "Verify"}</button>}
        {!enroll ? <button type="button" className="linkbtn" style={{ alignSelf: "flex-start" }} onClick={() => { setRecovery((v) => !v); setCode(""); setErr(""); }}>{recovery ? "Use your authenticator app" : "Use a recovery code instead"}</button> : null}
      </form>
    </Section>
  );
}

/** Shown once, right after the authenticator app was added. The codes live only in this component's state; the server keeps salted hashes. */
export function RecoveryCodesStep({ codes, onContinue }: { codes: string[]; onContinue: () => void }) {
  const [saved, setSaved] = useState(false); const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <Section narrow={620}>
      <h1 ref={ref} tabIndex={-1} style={{ margin: 0, fontSize: "var(--type-headline-lg-size)", lineHeight: "var(--type-headline-lg-lh)", fontWeight: 300, letterSpacing: "var(--type-headline-lg-track)" }}>Save your recovery codes</h1>
      <Lead>If you lose your authenticator app, each code signs you in once. They are shown only now; Selvara keeps only a scrambled copy.</Lead>
      <ul aria-label="Recovery codes" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(8.5rem, 1fr))", gap: 6, fontFamily: "var(--mono, monospace)" }}>
        {codes.map((c) => <li key={c} className="tagchip" style={{ fontSize: "var(--type-body-sm-size)", textAlign: "center" }}>{c}</li>)}
      </ul>
      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "var(--type-body-sm-size)" }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have stored my recovery codes</label>
      <button type="button" className="btn btn-primary" style={{ alignSelf: "flex-start" }} disabled={!saved} onClick={onContinue}>Continue to the questionnaire</button>
    </Section>
  );
}
