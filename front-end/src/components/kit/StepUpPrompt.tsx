/* WS3 (owner decision D10): the "Confirm it's you" step-up prompt, a fresh code from the person's authenticator app (with their password) or
   a passkey (with the password too, to enter another company from a single sign-on session or, there, to change recovery codes or passkeys),
   for one action. Used by the sensitive exports (TableExport.tsx, the audit log) and, WS1, by starting, extending and ending a delegation. The server decides (server/stepup.ts): the token it returns is bound to this session, this person and this action, works once
   and lapses after 5 minutes. Someone with neither factor is sent to Your account › Security to add one. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import Link from "next/link";
import { DemoCodeNotice } from "@/components/kit/DemoCodeNotice";
import { apiMessage } from "@/components/kit/serverRequests";
import { LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { getAssertion, passkeysSupported } from "@/lib/webauthn";
import { STEP_UP_NO_FACTOR, STEP_UP_NO_FACTOR_MSG, STEP_UP_REQUIRED } from "@/lib/exportPolicy";
import { companyOfPurpose, purposeNeedsPassword } from "@/lib/privilegedRequests";
import { SECURITY_PATH } from "@/lib/accountSections";
import { ApiError } from "@/services/http";
import { confirmStepUp, stepUpOptions, type StepUpOptions } from "@/services/exports";

/** For someone signed in with single sign-on, whose Selvara password may never have been set. */
export const SSO_NO_PASSWORD = "Never set a Selvara password? Sign out and choose Forgot password on the sign-in page: it asks for a code from your app. Or add a passkey under Your account › Security within 5 minutes of signing in.";
/** What the prompt says for one kind of action: why it asks, the demonstration code's line, and the confirm button. */
export interface StepUpCopy { intro: string; demo: string; confirm: string }
export const EXPORT_STEP_UP_COPY: StepUpCopy = {
  intro: "Your company asks for a fresh confirmation before this export. Confirm it's you to continue: the confirmation works once, for this export only, within 5 minutes.",
  demo: "Demo accounts have no authenticator app. Your code for this export:", confirm: "Confirm and export",
};

/** Opens the step-up prompt; resolves with a token for `purpose`, or null when the person cancels. */
export function askStepUp(L: LayerApi, purpose: string, copy: StepUpCopy = EXPORT_STEP_UP_COPY): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false; const finish = (t: string | null) => { if (!done) { done = true; resolve(t); } };
    L.openModal("Confirm it's you", (close) => <StepUpForm purpose={purpose} copy={copy} done={(t) => { finish(t); close(); }} gone={() => finish(null)} />);
  });
}
/** Asks for a step-up, then runs `act` with the token. If the server still answers STEP_UP_REQUIRED (the token lapsed on the way), asks once
 *  more. Resolves null when the person cancels; any other refusal is thrown. */
export async function withStepUp<T>(L: LayerApi, purpose: string, copy: StepUpCopy, act: (token: string) => Promise<T>): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    const token = await askStepUp(L, purpose, copy); if (!token) return null;
    try { return await act(token); }
    catch (e) { if (!(e instanceof ApiError && e.code === STEP_UP_REQUIRED) || attempt > 0) throw e; }
  }
}

/** BP-029: what the prompt says for a privileged approval and for a role or duty change. */
export const APPROVE_STEP_UP_COPY: StepUpCopy = {
  intro: "This request changes access, a key or a safeguard. Confirm it's you to approve it: the confirmation works once, for this request only, within 5 minutes.",
  demo: "Demo accounts have no authenticator app. Your code for this approval:", confirm: "Confirm and approve",
};
export const ACCESS_STEP_UP_COPY: StepUpCopy = {
  intro: "This changes what someone can do in Selvara. Confirm it's you to continue: the confirmation works once, for this change only, within 5 minutes.",
  demo: "Demo accounts have no authenticator app. Your code for this change:", confirm: "Confirm and continue",
};

/** Entering another company from a session opened by single sign-on: the Selvara password, with either second step. */
export const ENTER_STEP_UP_COPY: StepUpCopy = {
  intro: "You signed in with single sign-on, which counts only in the company it belongs to. To enter this company, confirm with your Selvara password and your authenticator app or a passkey.",
  demo: "Demo accounts have no authenticator app. Your code for this change:", confirm: "Confirm and enter",
};
/** Recovery codes and passkeys, from a session opened by single sign-on that does not stand in for the password (server/core.ts accountGate). */
export const ACCOUNT_STEP_UP_COPY: StepUpCopy = {
  intro: "This changes how you prove it's you. Confirm with your Selvara password and an authenticator app or passkey you already use: the confirmation works once, for this change only, within 5 minutes.",
  demo: "Demo accounts have no authenticator app. Your code for this change:", confirm: "Confirm and continue",
};
/** The help under the password when only the Selvara password counts, and not a single sign-on. */
export const OWN_NO_PASSWORD = "Never set a Selvara password? Sign out and choose Forgot password on the sign-in page: it asks for a code from your app.";
/** The same for someone with no authenticator app to confirm with, only a passkey: Forgot password asks for a code from an app. */
export const OWN_NO_PASSWORD_NO_APP = "Never set a Selvara password? Forgot password needs an authenticator app. If your account has none, contact Selvara support.";

/** That help for this person: none unless they signed in with single sign-on. */
export const noPasswordHelp = (o: Pick<StepUpOptions, "sso" | "totp" | "both" | "ownPassword">): string => (!o.sso ? "" : !(o.both || o.ownPassword) ? SSO_NO_PASSWORD : o.totp ? OWN_NO_PASSWORD : OWN_NO_PASSWORD_NO_APP);
/** What the prompt over an open dialog says, by the change the confirmation is for. */
export const copyFor = (purpose: string): StepUpCopy => purpose.startsWith("approve:") ? APPROVE_STEP_UP_COPY : companyOfPurpose(purpose) !== null ? ENTER_STEP_UP_COPY : purpose.startsWith("account:") ? ACCOUNT_STEP_UP_COPY : ACCESS_STEP_UP_COPY;

type FootOf = (p: { children: ReactNode }) => ReactNode;
/** While the ways to confirm load, when they could not be loaded, and when the person has none: each can be cancelled from the screen, so
 *  what was typed underneath is kept. */
export function StepUpNotice({ state, text, cancel, again, Foot, security = true }: { /** whether Your account › Security is where the person goes next */ security?: boolean; state: "loading" | "failed" | "no-factor"; text: string; cancel: () => void; again: () => void; Foot: FootOf }) {
  return (
    <div data-testid={`step-up-${state}`}>
      {state === "loading" ? <p role="status" style={{ color: "var(--muted)", margin: 0 }}>{text}</p>
        : state === "failed" ? <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{text}</span></p>
        : <p role="alert" style={{ margin: 0 }}>{text}</p>}
      <Foot>
        <button type="button" className="btn btn-secondary" onClick={cancel}>Cancel</button>
        {state === "failed" ? <button type="button" className="btn btn-primary" data-focus onClick={again}>Try again</button> : null}
        {state === "no-factor" && security ? <Link className="btn btn-primary" href={SECURITY_PATH} data-focus onClick={cancel}>Go to Your account › Security</Link> : null}
      </Foot>
    </div>
  );
}
/** `Foot`: where the buttons go; the dialog's fixed footer, or (StepUp.tsx IdentityHost, over an open dialog) the end of the form. */
export function StepUpForm({ purpose, copy, done, gone, Foot = LayerFoot }: { purpose: string; copy: StepUpCopy; done: (token: string | null) => void; gone: () => void; Foot?: FootOf }) {
  const [opt, setOpt] = useState<StepUpOptions | null>(null); const [noFactor, setNoFactor] = useState(""); const [loadErr, setLoadErr] = useState(""); const [tries, setTries] = useState(0);
  const [pw, setPw] = useState(""); const [code, setCode] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const goneRef = useRef(gone); goneRef.current = gone; // eslint-disable-line react-hooks/refs -- the latest callback for the unmount below
  // closed with Escape or the close icon: the action is cancelled. WS1: only once it is really gone; React's development mode mounts, unmounts
  // and mounts again at once, which used to cancel the prompt before it was shown (the production build was not affected)
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; setTimeout(() => { if (!live.current) goneRef.current(); }, 0); }; }, []);
  useEffect(() => {
    let on = true;
    stepUpOptions(purpose).then((o) => { if (on) setOpt(o); }, (e) => {
      if (!on) return;
      if (e instanceof ApiError && e.code === STEP_UP_NO_FACTOR) setNoFactor(e.message || STEP_UP_NO_FACTOR_MSG); else setLoadErr(apiMessage(e, "Could not start the confirmation."));
    });
    return () => { on = false; };
  }, [purpose, tries]);
  const demo = !!opt?.demoCode;
  const withCode = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!/^\d{6}$/.test(code.trim())) { setErr("Enter the 6-digit code."); return; }
    if (!demo && !pw) { setErr("Enter your password."); return; }
    setBusy(true); setErr("");
    try { done(await confirmStepUp(purpose, { method: "totp", password: pw, code: code.trim() })); }
    catch (x) { setErr(apiMessage(x, "Could not confirm. Try again.")); setBusy(false); if (demo) void stepUpOptions(purpose).then(setOpt, () => undefined); }
  };
  const withPasskey = async () => {
    if (!opt?.challenge || !opt.rpId || busy) return;
    if (opt.both && !pw) { setErr("Enter your password."); return; }
    setBusy(true); setErr("");
    try { const assertion = await getAssertion({ challenge: opt.challenge, rpId: opt.rpId, allow: opt.allow ?? [] }); done(await confirmStepUp(purpose, { method: "passkey", assertion, ...(opt.both ? { password: pw } : {}) })); }
    catch (x) { setErr(x instanceof ApiError ? apiMessage(x, "Your passkey could not be verified. Try again.") : "Your passkey could not be used. Try again, or use your authenticator app."); setBusy(false); void stepUpOptions(purpose).then(setOpt, () => undefined); }
  };
  if (!opt) return <StepUpNotice state={noFactor ? "no-factor" : loadErr ? "failed" : "loading"} text={noFactor || loadErr || "Preparing the confirmation…"} cancel={() => done(null)} again={() => { setLoadErr(""); setTries((n) => n + 1); }} Foot={Foot} security={!purposeNeedsPassword(purpose)} />;
  return (
    <form onSubmit={(e) => { if (opt.totp) return withCode(e); e.preventDefault(); return withPasskey(); }} noValidate data-testid="step-up">
      <p style={{ margin: "0 0 12px", lineHeight: "var(--type-body-md-lh)" }}>{copy.intro}</p>
      {demo ? <DemoCodeNotice heading="Demo account." statement={copy.demo} code={opt.demoCode!} /> : null}
      {opt.totp || opt.both ? (
        <>
          {!demo ? <div className="field"><label htmlFor="su-x-pw">Password</label><input className="input" id="su-x-pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => { setPw(e.target.value); setErr(""); }} aria-describedby={opt.sso ? "su-x-sso" : undefined} /></div> : null}
          {opt.sso && !demo ? <p className="field help" id="su-x-sso">{noPasswordHelp(opt)}</p> : null}
          {opt.totp ? <div className="field"><label htmlFor="su-x-code">Authentication code</label><input className="input" id="su-x-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
            onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setErr(""); }} aria-invalid={!!err} aria-describedby="su-x-err" data-focus /></div> : null}
        </>
      ) : null}
      <p className="field help errmsg" id="su-x-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <Foot>
        <button type="button" className="btn btn-secondary" onClick={() => done(null)}>Cancel</button>
        {opt.passkey && passkeysSupported() ? <button type="button" className="btn btn-secondary" disabled={busy} onClick={withPasskey}>Use a passkey</button> : null}
        {opt.totp ? <button type="button" className="btn btn-primary" disabled={busy} onClick={(e) => withCode(e as unknown as React.FormEvent)}>{copy.confirm}</button> : null}
      </Foot>
    </form>
  );
}
