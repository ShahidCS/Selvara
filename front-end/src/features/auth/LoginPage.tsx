import { useEffect, useRef, useState } from "react";
import { ENROLL, INVITE, JOIN, MAGIC, SIGN_IN, STEPS } from "./authCopy";
import { AuthLayout, NextSteps, type AuthContext } from "./AuthLayout";
import { forgetLayout, initialsOf, pickLayout } from "./authLogic";
import type { AuthLayoutId } from "./authContent";
import { MAGIC_BAD, MAGIC_SENT, MAGIC_TOKEN_RE } from "@/lib/magicLink";
import { RECOVERY_BAD, RECOVERY_TOKEN_RE } from "@/lib/passwordRecovery";
import { DemoCodeNotice } from "@/components/kit/DemoCodeNotice";
import { LostSecondStep } from "./LostSecondStep";
import { useRouter } from "next/router";
import Link from "next/link";
import { EmailField, ErrP, PwField, emailValid } from "./AuthFields";
import { LENGTH_COPY, checkPassword } from "@/lib/credentials";
import { nameBlock } from "@/lib/rules";
import { Icon, When } from "@/components/ui";
import { allowedSpaces, landingPath, modAllowed, ROLES } from "@/lib/rbac";
import { parseRoute } from "@/lib/route";
import { RESET } from "@/lib/accountSecurity";
import { peekResume, resumePathFor, whyText, type Resume } from "@/lib/sessionEnd";
import { ChallengeRequired, DEMO_DOMAIN, DEMO_ENABLED, DEMO_RESET_NOTE, RESET_SENT, restoreSession, type SignInStep } from "@/lib/session";
import { appStore, loadPersisted, useApp } from "@/lib/store";
import * as auth from "@/services/authApi";
import { createPasskey, getAssertion, passkeysSupported } from "@/lib/webauthn";
import { unlessTyped } from "@/lib/unlessTyped";
import { AuthenticatorSetup } from "@/components/kit/AuthenticatorSetup";

const full = { width: "100%" } as const;
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const codeInput = (v: string) => v.replace(/\D/g, "").slice(0, 6);
/** An empty second-step code is answered here and never sent: it is not a failed attempt (the services refuse it the same way). */
const EMPTY_CODE = "Enter the 6-digit code."; const EMPTY_RECOVERY = "Enter a recovery code.";

/** `/login`: sign in (password, then the second factor), ask to join (a company admin approves), or reset a password. In mock mode the browser runs
 *  the checks (lib/session.ts) and demo accounts exist; in production the server does (services/authApi.ts) and there are no demo accounts. */
/** `sso` (SSO phase S2b): the page the identity provider sends the browser back to (/sso/callback). It posts the answer to the server, takes
 *  it out of the address at once, then goes on as a sign-in: the second step, the start page, or (for an admin's connection test) the result. */
export function LoginPage({ sso = false }: { sso?: boolean } = {}) {
  const router = useRouter();
  const ssoTaken = useRef(false);
  const [back, setBack] = useState<"waiting" | auth.SsoOutcome | { kind: "error"; error: string } | null>(sso ? "waiting" : null);
  const hydrated = useApp((s) => s.hydrated); const signedIn = useApp((s) => s.signedIn); const role = useApp((s) => s.role); const who = useApp((s) => s.who);
  const [mode, setMode] = useState<"signin" | "join" | "forgot" | "reset" | "recover" | "magic">("signin"); const [token, setToken] = useState("");
  // CONTROLS AUTH-31: the layout of this visit (null until the browser has picked), and what the server says about an invitation link
  const [layout, setLayout] = useState<AuthLayoutId | null>(null);
  const [inviteCtx, setInviteCtx] = useState<auth.InviteContext | auth.InviteRefused | "invalid" | "loading" | null>(null);
  const [magicStep, setMagicStep] = useState<SignInStep | null>(null); // AUTH-30: the second step a sign-in link gave
  const [hold, setHold] = useState(false); // keep the page while new recovery codes are on screen
  const [invite, setInvite] = useState("");
  const linkOpen = useRef(false); // the page was opened from an invitation, sign-in, reset or recovery link: it stays, whoever this browser remembers
  // A8: why the last session ended, and whether a form is waiting to be filled back in (this tab only)
  const [ended] = useState<Resume | null>(() => (typeof window === "undefined" ? null : peekResume()));
  useEffect(() => {
    // Demonstration build: the browser restores and checks its own session. Production: what the browser remembers from an earlier load is not
    // trusted, so it is discarded here and the server is asked below. But an answer the server has given during this page load is kept: it
    // used to be discarded too, and because the question had been asked already nothing asked again, which left a signed-in person on this form.
    loadPersisted(ROLES.map((r) => r.id)); if (DEMO_ENABLED || !auth.sessionConfirmed()) restoreSession();
    setLayout(pickLayout()); // eslint-disable-line react-hooks/set-state-in-effect -- once, on arrival: the browser picks the layout and reads the address
    let link = false;
    if (sso) link = true; // the answer is taken below, once the router is ready
    // production: the reset email from Supabase opens /login#access_token=…&refresh_token=…&type=recovery; take it out of the address at once
    const h = new URLSearchParams(window.location.hash.slice(1));
    if (h.get("type") === "recovery" && h.get("access_token") && h.get("refresh_token")) {
      const t = btoa(JSON.stringify({ access: h.get("access_token"), refresh: h.get("refresh_token") })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      window.history.replaceState(null, "", window.location.pathname);
      setToken(t); setMode("reset"); link = true; linkOpen.current = true; // one-time read of the address on arrival
    }
    // production: an invitation link is /login#invite=<token>; the token stays out of server logs (a fragment is never sent) and out of the address
    const inv = h.get("invite");
    if (!DEMO_ENABLED && inv && /^[A-Za-z0-9_-]{43}$/.test(inv)) {
      window.history.replaceState(null, "", window.location.pathname);
      setInvite(inv); setMode("join"); link = true; linkOpen.current = true;
      // AUTH-31: who invited the person, to which company and as what; an invalid or expired link is said at once
      // someone who is signed in is shown the invitation too, and signs out to accept it: the browser's own cookie is asked about once
      setInviteCtx("loading"); void Promise.all([auth.inviteContext(inv), auth.sessionConfirmed() ? true : auth.confirmSession()]).then(([c]) => setInviteCtx(c));
    }
    // AUTH-30: a sign-in link is /login#magic=<token>; like the others it is taken out of the address at once. Nothing is sent until the
    // person presses Continue.
    const mg = h.get("magic");
    if (!DEMO_ENABLED && mg && MAGIC_TOKEN_RE.test(mg)) { window.history.replaceState(null, "", window.location.pathname); setToken(mg); setMode("magic"); link = true; linkOpen.current = true; }
    // an approved password recovery is /login#recover=<token>, for someone who never added an authenticator; taken out of the address at once
    const rc = h.get("recover");
    if (!DEMO_ENABLED && rc && RECOVERY_TOKEN_RE.test(rc)) { window.history.replaceState(null, "", window.location.pathname); setToken(rc); setMode("recover"); link = true; linkOpen.current = true; }
    // production: the session cookie is HttpOnly, so only the server knows whether this browser is still signed in. The page is outside the app
    // shell, whose check never runs here. Arriving from the shell, its check has been made (it applies its own answer, even one still on its
    // way); a page loaded straight onto /login (a bookmark, a reload) asks once, and a session the server confirms goes on below as after a
    // sign-in. A 401, a network error or a time-out leaves the form; nothing is recorded (no `ended`: this tab was not signed in), and why an
    // earlier session ended stays on screen. Not for a reset or recovery link: that is for this page. An invitation asks above.
    if (!DEMO_ENABLED && !link && !appStore.get().signedIn && !auth.sessionAsked()) void auth.confirmSession();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, on arrival
  // SSO: once per page load (React runs an effect twice in development; the state is single use), after the router has put the query in
  // the address; the router then takes it out (the code and state are not left in the address or the history).
  useEffect(() => {
    if (!sso || !router.isReady || ssoTaken.current) return;
    ssoTaken.current = true; const query = window.location.search;
    void router.replace(router.pathname, undefined, { shallow: true });
    // an admin's test: they are signed in already; confirming the session lets "Back to Single sign-on" open the app without a sign-in
    void auth.ssoCallback(query).then((x) => { setBack(x); if (x.kind === "test") void auth.confirmSession(); }, (e: unknown) => setBack({ kind: "error", error: msg(e, "Could not finish single sign-on.") }));
  }, [sso, router]);
  // after signing in: back to the page the session ended on (the same person only, and a page their role opens), else their start page
  useEffect(() => {
    // the page is for that link; "Stay signed in" (toSignIn) goes on from an invitation. A ref, not state: on a full load this runs in the same
    // commit as the reading of the address above, with the sign-in this browser remembered from an earlier load
    if (linkOpen.current) return;
    if (!hydrated || !signedIn || hold || back === "waiting" || (back && back.kind === "test")) return; // an admin's test result stays on screen
    const opens = (p: string) => { const r = parseRoute(p); return r.space === "auth" || (allowedSpaces(role).includes(r.space) && modAllowed(role, r.space, r.mod)); };
    forgetLayout(); // the next visit to the sign-in page picks its layout again
    router.replace(resumePathFor(opens) ?? landingPath(role, "ws"));
  }, [hydrated, signedIn, hold, role, router, back, invite]); // invite: "Stay signed in" goes on
  const first = magicStep ?? (back && back !== "waiting" && back.kind === "step" ? back.step : null);
  const toSignIn = () => { linkOpen.current = false; setInvite(""); setInviteCtx(null); setMagicStep(null); setBack(null); setMode("signin"); }; // a spent sign-in link or single sign-on step never comes back
  const refused = inviteCtx && typeof inviteCtx === "object" && "refused" in inviteCtx ? inviteCtx.refused : ""; const ctx = inviteCtx && typeof inviteCtx === "object" && !("refused" in inviteCtx) ? inviteCtx : null;
  const context: AuthContext = mode === "join" ? (invite ? "invite" : "join") : "signin";
  return (
    <AuthLayout layout={layout} context={context}>
      {mode === "signin" && ended ? (
        <div className="banner info" role="status" style={{ marginBottom: 16 }}>{whyText(ended.why)}{ended.fields || ended.dialog ? " The changes you had not saved are kept, and come back when you return to the page." : ""}</div>
      ) : null}
      {back === "waiting" ? <p className="field help" role="status" aria-busy="true">Finishing single sign-on…</p>
        : back?.kind === "test" ? <SsoTestResult test={back.test} />
        : mode === "signin" ? <SignInForm key={magicStep ? "magic" : back ? "sso" : "pw"} initialStep={first} initialErr={back?.kind === "error" ? back.error : ""} onJoin={() => setMode("join")} onForgot={() => setMode("forgot")} onHold={setHold} onMagic={(t) => { setToken(t); setMode("magic"); }} />
        : mode === "magic" ? <MagicOpen token={token} onBack={toSignIn} onStep={(st) => { linkOpen.current = false; setMagicStep(st); setMode("signin"); }} />
        : mode === "join" && inviteCtx === "loading" ? <p className="field help" role="status" aria-busy="true">Checking the invitation…</p>
        : mode === "join" && inviteCtx === "invalid" ? <InviteInvalid onBack={toSignIn} />
        : mode === "join" && refused ? <InviteInvalid why={refused} onBack={toSignIn} />
        : mode === "join" && invite && signedIn ? <InviteSignedIn who={who} ctx={ctx} onKeep={toSignIn} />
        : mode === "join" ? <JoinForm invite={invite} ctx={ctx} onBack={toSignIn} />
        : mode === "forgot" ? <ForgotForm onBack={toSignIn} onOpen={(t) => { setToken(t); setMode("reset"); }} />
        : <ResetForm token={token} recovery={mode === "recover"} onBack={toSignIn} />}
      {mode === "join" && inviteCtx !== "loading" && inviteCtx !== "invalid" && !refused && !(invite && signedIn) ? <NextSteps of={invite ? "invite" : "join"} /> : null}
    </AuthLayout>
  );
}

/** "Step 2 of 3: Password" above a sign-in step (words, not a bar: the step is never shown by colour alone). */
function StepLabel({ n, label }: { n: 1 | 2 | 3; label?: string }) {
  return <p className="t-overline auth-step">Step {n} of {STEPS.length}: {label ?? STEPS[n - 1]}</p>;
}
/** The address being signed in, with a way back to change it. */
function Identity({ email, onChange }: { email: string; onChange: () => void }) {
  return (<div className="auth-id"><Icon name="user" /><span title={email}>{email}</span><button type="button" className="btn btn-secondary sm" onClick={onChange}>{SIGN_IN.change}</button></div>);
}
/** AUTH-31: who invited the person, to which company and as what. */
function InviteLead({ ctx }: { ctx: auth.InviteContext }) {
  return (
    <div className="auth-invite">
      <span className="auth-avatar" aria-hidden="true">{initialsOf(ctx.invitedBy)}</span>
      <div><p className="t-body-md-em">{ctx.invitedBy ? `${ctx.invitedBy} invited you to ${ctx.company}` : `You are invited to ${ctx.company}`}</p>
        <p className="t-body-sm">Role: {ctx.role}. Expires <When at={ctx.expiresAt} />.</p></div>
    </div>
  );
}
/** An invitation opened while signed in: nothing is accepted here, and the invitation stays open until the person signs out and accepts it. */
export function InviteSignedIn({ who, ctx, onKeep }: { who: string | null; ctx: auth.InviteContext | null; onKeep: () => void }) {
  const ref = useRef<HTMLHeadingElement>(null); useEffect(() => { ref.current?.focus(); }, []);
  const [busy, setBusy] = useState(false);
  return (
    <>
      {ctx ? <InviteLead ctx={ctx} /> : null}
      <h1 className="auth-h" tabIndex={-1} ref={ref}>{INVITE.h}</h1>
      <p className="sub">You are signed in{who ? <> as <b>{who}</b></> : null}. {INVITE.here}</p>
      <button type="button" className="btn btn-primary lg" style={full} disabled={busy} onClick={() => { setBusy(true); void auth.signOut(); }}>{busy ? "Signing out…" : INVITE.out}</button>
      <button type="button" className="btn btn-secondary lg" style={{ ...full, marginTop: 8 }} disabled={busy} onClick={onKeep}>{INVITE.keep}</button>
    </>
  );
}
/** AUTH-31: an invitation link the server does not know, or one that has expired (`why`: what else stops it, in the server's words). */
function InviteInvalid({ onBack, why }: { onBack: () => void; why?: string }) {
  const ref = useRef<HTMLHeadingElement>(null); useEffect(() => { ref.current?.focus(); }, []);
  return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={ref}>{why ? "Invitation on hold" : "Invitation not valid"}</h1>
      <p className="sub">{why || "This invitation link is not valid or has expired. Links work once. Ask your company admin for a new invitation."}</p>
      <button type="button" className="btn btn-secondary lg" style={full} onClick={onBack}>Back to sign in</button>
    </>
  );
}
/** AUTH-30: the page a sign-in link opens. Pressing Continue sends the token (single use); the answer is the second step, never a session. */
function MagicOpen({ token, onBack, onStep }: { token: string; onBack: () => void; onStep: (s: SignInStep) => void }) {
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => { btn.current?.focus(); }, []);
  const bad = err === MAGIC_BAD; // the server refused the link; anything else (no network, a limit) may pass, and the link may still be unused
  const go = async () => {
    if (busy) return; setBusy(true); setErr("");
    try { onStep(await auth.openMagicLink(token)); } catch (x) { setErr(msg(x, "Could not open the sign-in link.")); setBusy(false); }
  };
  return (
    <>
      <StepLabel n={2} label="Sign-in link" />
      <h1 className="auth-h">{bad ? "Sign-in link not valid" : MAGIC.openH}</h1>
      <p className="sub">{bad ? "" : MAGIC.openSub}</p>
      <ErrP id="mg-err" msg={err} mt={0} />
      {bad ? null : <button ref={btn} type="button" className="btn btn-primary lg" style={{ ...full, marginTop: err ? 12 : 0 }} disabled={busy} onClick={() => void go()}>{busy ? "Opening…" : err ? "Try again" : MAGIC.open}</button>}
      <div className="auth-links"><button type="button" className="linkbtn inline" onClick={onBack}>Back to sign in</button></div>
    </>
  );
}

/** Email first (CONTROLS AUTH-31): the address, then the company's single sign-on or the password (or a sign-in link by email, AUTH-30),
 *  then the second step. Which first step is shown comes from the server by the address's domain alone; it grants nothing. */
function SignInForm({ onJoin, onForgot, onHold, onMagic, initialStep = null, initialErr = "" }: { onJoin: () => void; onForgot: () => void; onHold: (v: boolean) => void; onMagic: (token: string) => void; initialStep?: SignInStep | null; initialErr?: string }) {
  const [stage, setStage] = useState<"email" | "password" | "sso">("email");
  const [sent, setSent] = useState<{ token: string | null; demo: boolean } | null>(null); const sentRef = useRef<HTMLHeadingElement>(null); const ssoRef = useRef<HTMLButtonElement>(null);
  const [em, setEm] = useState(""); const [pw, setPw] = useState(""); const [err, setErr] = useState(initialErr); const [forced, setForced] = useState(false); const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<"" | "running" | "failed">("");
  const [step, setStep] = useState<SignInStep | null>(initialStep); const [codes, setCodes] = useState<string[] | null>(null);
  const emRef = useRef<HTMLInputElement>(null); const pwRef = useRef<HTMLInputElement>(null);
  // focus follows the step: the address, then the password (or the single sign-on button), then the confirmation that a link was sent
  useEffect(() => { (sent ? sentRef.current : stage === "email" ? emRef.current : stage === "password" ? pwRef.current : ssoRef.current)?.focus(); }, [stage, sent]);
  const next = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!emailValid(em)) { setForced(true); emRef.current?.focus(); return; }
    setBusy(true); setErr("");
    const m = await auth.signInMethod(em); setBusy(false); setStage(m);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!emailValid(em)) { setStage("email"); setForced(true); return; }
    if (!pw) { setErr("Enter your password."); pwRef.current?.focus(); return; }
    await attempt();
  };
  /** AUTH-30: ask for a sign-in link. The answer is the same whether or not one was sent. */
  const viaLink = async () => {
    if (busy) return; setBusy(true); setErr("");
    try { const r = await auth.requestMagicLink(em); setPw(""); setSent({ token: r.token, demo: em.trim().toLowerCase().endsWith("@" + DEMO_DOMAIN) }); }
    catch (x) { setErr(msg(x, "Could not send the link.")); }
    setBusy(false);
  };
  const attempt = async (challenge?: { seed: string; nonce: number }) => {
    setBusy(true); setErr("");
    try { const st = await auth.signIn(em, pw, challenge); setPw(""); setCheck(""); setStep(st); }
    catch (x) {
      if (x instanceof ChallengeRequired) {
        setBusy(false);
        // first time: run the check at once, nothing to click. Asked again right after a solved check: stop and say so, never loop.
        if (challenge) { setCheck("failed"); setErr("The check did not go through. Try again."); } else await runCheck();
        return;
      }
      setCheck(""); setErr(msg(x, "Could not sign in.")); setPw(unlessTyped(pw, "")); pwRef.current?.focus();
    }
    setBusy(false);
  };
  /** Proof of work: the browser spends a moment hashing, which costs a script running thousands of guesses far more. No third-party service.
   *  Starts by itself; an error (the server could not issue a check, the network dropped) is shown with Try again and Back, never a page that waits forever. */
  const runCheck = async () => {
    setCheck("running"); setErr("");
    let solved: { seed: string; nonce: number };
    try { solved = await auth.solveSignInChallenge(); }
    catch (x) { setCheck("failed"); setErr(msg(x, "The check could not be completed. Try again.")); return; }
    await attempt(solved);
  };
  const restart = () => { setStep(null); setCodes(null); setErr(""); setStage("email"); onHold(false); };
  /** SSO phase S2b: single sign-on for the email typed (production only); the browser goes to the company's identity provider. */
  const viaSso = async () => {
    if (busy) return;
    if (!emailValid(em)) { setForced(true); emRef.current?.focus(); return; }
    setBusy(true); setErr("");
    try { window.location.assign(await auth.ssoStart(em)); } catch (x) { setErr(msg(x, "Could not start single sign-on.")); setBusy(false); }
  };
  if (codes) return <RecoveryCodes codes={codes} done={() => { setCodes(null); onHold(false); }} />;
  if (step) return <><StepLabel n={3} /><SecondStep step={step} onHold={onHold} onCodes={setCodes} onRestart={restart} onNext={setStep} /></>;
  if (sent) return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={sentRef}>{MAGIC.sentH}</h1>
      <p className="sub">{MAGIC_SENT}</p>
      {sent.demo ? <div className="banner info" style={{ margin: "0 0 12px" }}>{MAGIC.demoShared}</div>
        : sent.token ? <>
          <div className="banner warn" style={{ margin: "0 0 12px" }}><b>Demo only.</b> There is no email in this build. The email would contain the link below.</div>
          <button type="button" className="btn btn-primary lg" style={full} onClick={() => onMagic(sent.token as string)}>Open the sign-in link</button>
        </> : null}
      <button type="button" className="btn btn-secondary lg" style={{ ...full, marginTop: 8 }} onClick={() => { setSent(null); setStage("email"); }}>Back to sign in</button>
    </>
  );
  if (check) return (
    <>
      <StepLabel n={2} />
      <h1 className="auth-h">Quick check</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>There were several failed sign-ins. Before you try again, your browser does a short calculation that slows down automated guessing. It takes a moment and needs nothing from you.</p>
      <p className="field help" role="status" aria-live="polite" style={{ margin: "0 0 12px", display: check === "running" ? "block" : "none" }}>{check === "running" ? "Checking…" : ""}</p>
      <ErrP id="li-check-err" msg={check === "failed" ? err : ""} mt={0} />
      {check === "failed" && <button type="button" className="btn btn-primary" style={{ ...full, marginTop: 12 }} onClick={() => void runCheck()}>Try again</button>}
      <button type="button" className="btn btn-secondary" style={{ ...full, marginTop: 8 }} onClick={() => { setCheck(""); setErr(""); setPw(""); setBusy(false); }}>Back</button>
    </>
  );
  if (stage === "sso") return (
    <>
      <StepLabel n={2} label="Single sign-on" />
      <h1 className="auth-h">{SIGN_IN.ssoH}</h1>
      <p className="sub">{SIGN_IN.ssoSub}</p>
      <Identity email={em} onChange={() => { setErr(""); setStage("email"); }} />
      <ErrP id="li-sso-err" msg={err} mt={0} />
      <button ref={ssoRef} type="button" className="btn btn-primary lg" style={{ ...full, marginTop: err ? 12 : 0 }} disabled={busy} onClick={() => void viaSso()}><Icon name="shieldcheck" />{busy ? "Opening…" : SIGN_IN.sso}</button>
      <div className="auth-links"><button type="button" className="linkbtn inline" onClick={() => { setErr(""); setStage("password"); }}>{SIGN_IN.usePw}</button></div>
    </>
  );
  if (stage === "password") return (
    <>
      <StepLabel n={2} />
      <h1 className="auth-h">{SIGN_IN.pwH}</h1>
      <Identity email={em} onChange={() => { setErr(""); setPw(""); setStage("email"); }} />
      <form onSubmit={submit} noValidate>
        {/* the address, for password managers: they fill and save the pair from one form */}
        <input type="email" name="username" autoComplete="username" value={em} readOnly hidden />
        <PwField ref={pwRef} id="li-pw" label="Password" ac="current-password" value={pw} onChange={setPw} invalid={!!err} describedBy={err ? "li-err" : undefined} />
        <ErrP id="li-err" msg={err} />
        <button type="submit" className="btn btn-primary lg" style={{ ...full, marginTop: 12 }} disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <div className="auth-links">
        <button type="button" className="linkbtn inline" onClick={onForgot}>{SIGN_IN.forgot}</button>
        <button type="button" className="linkbtn inline" disabled={busy} onClick={() => void viaLink()}>{SIGN_IN.magic}</button>
        {auth.ssoAvailable() ? <button type="button" className="linkbtn inline" disabled={busy} onClick={() => void viaSso()}>{SIGN_IN.sso}</button> : null}
      </div>
    </>
  );
  return (
    <>
      <StepLabel n={1} />
      <h1 className="auth-h">{SIGN_IN.h}</h1>
      <p className="sub">{SIGN_IN.sub}</p>
      <form onSubmit={next} noValidate>
        <EmailField ref={emRef} id="li-email" label="Work email" value={em} onChange={setEm} forced={forced} onTouch={() => setForced(false)} />
        <ErrP id="li-email-err" msg={err} />
        <button type="submit" className="btn btn-primary lg" style={{ ...full, marginTop: 12 }} disabled={busy}>{busy ? "Checking…" : SIGN_IN.next}</button>
      </form>
      <p className="auth-links">{SIGN_IN.joinLead} <button type="button" className="linkbtn inline" onClick={onJoin}>{SIGN_IN.join}</button></p>
      <div className="auth-links"><button type="button" className="linkbtn inline" onClick={onForgot}>{SIGN_IN.forgot}</button></div>
    </>
  );
}

/** The second step: the authenticator code (or a recovery code), adding an authenticator at the first sign-in, or the demo code. */
function SecondStep({ step, onHold, onCodes, onRestart, onNext }: { step: SignInStep; onHold: (v: boolean) => void; onCodes: (c: string[]) => void; onRestart: () => void; onNext: (s: SignInStep) => void }) {
  if (step.step === "passkey") return <PasskeyStep step={step} onRestart={onRestart} onNext={onNext} />;
  return <CodeStep step={step} onHold={onHold} onCodes={onCodes} onRestart={onRestart} />;
}

/** Platform super admins: a passkey on this device or a security key. The first sign-in adds one. The on-screen code is a demonstration-build fallback only. */
function PasskeyStep({ step, onRestart, onNext }: { step: Extract<SignInStep, { step: "passkey" }>; onRestart: () => void; onNext: (s: SignInStep) => void }) {
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [useCode, setUseCode] = useState(false); const [code, setCode] = useState("");
  const btn = useRef<HTMLButtonElement>(null); const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => { (useCode ? codeRef.current : btn.current)?.focus(); }, [useCode]);
  const supported = passkeysSupported();
  const go = async () => {
    if (busy) return; setBusy(true); setErr("");
    try {
      const r = step.register ? await auth.completePasskey(step.ticket, { register: await createPasskey({ email: step.email, name: step.name, challenge: step.challenge, rpId: step.rpId, exclude: [] }) })
        : await auth.completePasskey(step.ticket, { assertion: await getAssertion({ challenge: step.challenge, rpId: step.rpId, allow: step.allow }) });
      if ("step" in r) { setBusy(false); onNext(r); return; } // an authenticator app was added too: its code comes next
    } catch (x) { const m = x instanceof DOMException ? "The passkey request was cancelled or timed out. Try again." : msg(x, "Could not verify the passkey."); setErr(m); if (/Start again|expired/.test(m)) setTimeout(onRestart, 1500); }
    setBusy(false);
  };
  const submitCode = async (e: React.FormEvent) => { e.preventDefault(); if (!code.trim()) { setErr(EMPTY_CODE); codeRef.current?.focus(); return; } setErr(""); try { await auth.completeSignIn(step.ticket, code); } catch (x) { setErr(msg(x, "Could not verify the code.")); setCode(unlessTyped(code, "")); } };
  return (
    <>
      <h1 className="auth-h">{step.register ? "Add a passkey" : "Use your passkey"}</h1>
      <p className="sub" style={{ margin: "0 0 12px" }}>{step.register ? "Platform administrators sign in with a passkey: your device's fingerprint, face or PIN, or a security key. It cannot be phished. Add one now; you will use it at every sign-in." : "Confirm with the passkey on this device or your security key."}</p>
      {!useCode ? <>
        {supported ? null : <p className="banner warn" style={{ margin: "0 0 12px", fontSize: "var(--type-body-sm-size)" }}>This browser cannot use passkeys. Use a current version of Chrome, Edge, Safari or Firefox.</p>}
        <button ref={btn} type="button" className="btn btn-primary" style={full} disabled={busy || !supported} onClick={go}>{busy ? "Waiting for your passkey…" : step.register ? "Add a passkey" : "Use passkey"}</button>
        <ErrP id="pk-err" msg={err} />
      </> : (
        <form onSubmit={submitCode} noValidate>
          <DemoCodeNotice heading="Demo only." statement="Platform administrators must use a passkey. For this demonstration the code is shown here:" code={step.demoCode ?? ""} />
          <div className="field"><label htmlFor="pk-code">Authentication code</label><input ref={codeRef} className="input num" id="pk-code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(codeInput(e.target.value))} aria-invalid={!!err} aria-describedby={err ? "pk-cerr" : undefined} /></div>
          <ErrP id="pk-cerr" msg={err} />
          <button type="submit" className="btn btn-primary" style={{ ...full, marginTop: 10 }}>Verify</button>
        </form>
      )}
      {step.demoCode ? <div className="auth-links"><button type="button" className="linkbtn inline" onClick={() => { setUseCode((v) => !v); setErr(""); }}>{useCode ? "Use a passkey" : "No passkey on this device? Demo code"}</button></div> : null}
      <div className="auth-links"><button type="button" className="linkbtn inline" onClick={onRestart}>Start again</button></div>
    </>
  );
}

function CodeStep({ step, onHold, onCodes, onRestart }: { step: Exclude<SignInStep, { step: "passkey" }>; onHold: (v: boolean) => void; onCodes: (c: string[]) => void; onRestart: () => void }) {
  const [code, setCode] = useState(""); const [recovery, setRecovery] = useState(false); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [pkErr, setPkErr] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  // GAP-076: a person who added a passkey may use it instead of the code (the server sent a challenge for it); the code keeps working
  const pk = step.step === "mfa" && step.method === "totp" && step.passkey && passkeysSupported() ? step.passkey : null;
  const usePasskey = async () => {
    if (busy || !pk) return; setBusy(true); setErr(""); setPkErr("");
    try { await auth.completePasskey(step.ticket, { assertion: await getAssertion({ challenge: pk.challenge, rpId: pk.rpId, allow: pk.allow }) }); onHold(false); }
    catch (x) {
      const m = x instanceof DOMException ? "The passkey request was cancelled or timed out. Try again, or enter the code." : msg(x, "Could not verify the passkey.");
      setPkErr(m); if (/Start again|expired|Too many/.test(m)) { setBusy(false); setTimeout(onRestart, 1500); return; } }
    setBusy(false);
  };
  useEffect(() => { ref.current?.focus(); }, [recovery]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    if (!code.trim()) { setErr(recovery ? EMPTY_RECOVERY : EMPTY_CODE); ref.current?.focus(); return; } // not an attempt: nothing is counted, alerted or locked
    setBusy(true); setErr(""); setPkErr("");
    // adding an authenticator signs the person in and returns recovery codes: hold the page first, so they are shown before the workspace opens
    if (step.step === "enroll") onHold(true);
    try { const r = await auth.completeSignIn(step.ticket, code, { recovery }); if (r.recoveryCodes) onCodes(r.recoveryCodes); else onHold(false); }
    catch (x) {
      onHold(false); const m = msg(x, "Could not verify the code."); setErr(m); setCode(unlessTyped(code, "")); if (/Start again|expired|Too many/.test(m)) { setBusy(false); setTimeout(onRestart, 1500); return; } ref.current?.focus(); }
    setBusy(false);
  };
  const title = step.step === "enroll" ? ENROLL.h : "Two-step verification";
  return (
    <>
      <h1 className="auth-h">{title}</h1>
      {step.step === "enroll" ? (
        <>
          <p className="sub" style={{ margin: "0 0 10px" }}>{ENROLL.sub}</p>
          <div style={{ margin: "0 0 12px" }}><AuthenticatorSetup secret={step.secret} uri={step.uri} /></div>
        </>
      ) : step.method === "demo" ? (
        <DemoCodeNotice heading="Demo account." statement="Demo accounts have no authenticator, so the code is shown here:" code={step.demoCode} closing="Real accounts use an authenticator app." />
      ) : <p className="sub" style={{ margin: "0 0 12px" }}>{recovery ? "Enter one of your recovery codes. Each works once." : pk ? "Enter the 6-digit code from your authenticator app, or use your passkey." : "Enter the 6-digit code from your authenticator app."}</p>}
      <form onSubmit={submit} noValidate>
        <div className="field"><label htmlFor="mf-code">{recovery ? "Recovery code" : "Authentication code"}</label>
          <input ref={ref} className="input num" id="mf-code" inputMode={recovery ? "text" : "numeric"} autoComplete="one-time-code" maxLength={recovery ? 12 : 6} value={code}
            onChange={(e) => setCode(recovery ? e.target.value.toUpperCase().slice(0, 12) : codeInput(e.target.value))} aria-invalid={!!err} aria-describedby={err ? "mf-err" : undefined} /></div>
        <ErrP id="mf-err" msg={err} />
        <button type="submit" className="btn btn-primary" style={{ ...full, marginTop: 10 }} disabled={busy}>{busy ? "Checking…" : "Verify"}</button>
      </form>
      {pk && !recovery ? <>
        <button type="button" className="btn btn-secondary" style={{ ...full, marginTop: 8 }} disabled={busy} onClick={usePasskey}>Use a passkey instead</button>
        <ErrP id="mf-pkerr" msg={pkErr} />
      </> : null}
      {step.step === "mfa" && step.method === "totp" ? <div className="auth-links"><button type="button" className="linkbtn inline" onClick={() => { setRecovery((r) => !r); setCode(""); setErr(""); }}>{recovery ? "Use your authenticator app" : "Use a recovery code instead"}</button></div> : null}
      {step.step === "mfa" ? <LostSecondStep /> : null}
      <div className="auth-links"><button type="button" className="linkbtn inline" onClick={onRestart}>Start again</button></div>
    </>
  );
}

/** Shown once after an authenticator is added. The codes live only in this component's state. */
function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }) {
  const [saved, setSaved] = useState(false); const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={ref}>Save your recovery codes</h1>
      <p className="sub" style={{ margin: "0 0 12px" }}>If you lose your authenticator, each code signs you in once. They are shown only now; we keep only a scrambled copy.</p>
      <ul aria-label="Recovery codes" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontFamily: "var(--mono, monospace)" }}>{codes.map((c) => <li key={c} className="tagchip" style={{ fontSize: "var(--type-body-sm-size)", textAlign: "center" }}>{c}</li>)}</ul>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, fontSize: "var(--type-body-sm-size)" }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have stored my recovery codes</label>
      <button type="button" className="btn btn-primary" style={{ ...full, marginTop: 12 }} disabled={!saved} onClick={done}>Continue</button>
    </>
  );
}

/** Ask for a reset link. The answer is the same whether or not the account exists. In mock mode there is no email, so the page shows the link. */
function ForgotForm({ onBack, onOpen }: { onBack: () => void; onOpen: (token: string) => void }) {
  const [em, setEm] = useState(""); const [err, setErr] = useState(""); const [forced, setForced] = useState(false);
  const [sent, setSent] = useState<{ token: string | null; demo: boolean } | null>(null);
  const emRef = useRef<HTMLInputElement>(null); const doneRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { (sent ? doneRef.current : emRef.current)?.focus(); }, [sent]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailValid(em)) { setForced(true); emRef.current?.focus(); return; }
    try { const r = await auth.requestReset(em); setSent({ token: r.token, demo: em.trim().toLowerCase().endsWith("@" + DEMO_DOMAIN) }); setErr(""); } catch (x) { setErr(msg(x, "Could not send the link.")); }
  };
  if (sent) return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={doneRef}>Check your email</h1>
      <p className="sub" style={{ margin: "0 0 12px" }}>{RESET_SENT} You will also need your authenticator app or a recovery code.</p>
      {sent.demo ? <div className="banner info" style={{ margin: "0 0 12px", fontSize: "var(--type-body-sm-size)" }}>{DEMO_RESET_NOTE}</div>
        : sent.token ? <>
          <div className="banner warn" style={{ margin: "0 0 12px", fontSize: "var(--type-body-sm-size)" }}><b>Demo only.</b> There is no email in this build. The email would contain the link below.</div>
          <button type="button" className="btn btn-primary" style={full} onClick={() => onOpen(sent.token as string)}>Open the reset link</button>
        </> : null}
      <button type="button" className="btn btn-secondary" style={{ ...full, marginTop: 8 }} onClick={onBack}>Back to sign in</button>
    </>
  );
  return (
    <>
      <h1 className="auth-h">Reset your password</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>We will email you a link. You will also need your authenticator app or a recovery code.</p>
      <form onSubmit={submit} noValidate>
        <EmailField ref={emRef} id="fp-email" label="Work email" value={em} onChange={setEm} forced={forced} onTouch={() => setForced(false)} />
        <ErrP id="fp-err" msg={err} />
        <button type="submit" className="btn btn-primary" style={{ ...full, marginTop: 10 }}>Send link</button>
      </form>
      <div className="auth-links"><button type="button" className="linkbtn inline" onClick={onBack}>Back to sign in</button></div>
    </>
  );
}

/** Finish a reset: the link (single use, 15 minutes) and the second factor. Every session ends; the person then signs in themselves. `recovery`:
 *  the link of an approved password recovery, for someone without an authenticator: no code, and they add an authenticator at the next sign-in. */
function ResetForm({ token, onBack, recovery = false }: { token: string; onBack: () => void; recovery?: boolean }) {
  const [code, setCode] = useState(""); const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [done, setDone] = useState(false); const [busy, setBusy] = useState(false);
  const [valid, setValid] = useState<boolean | null>(null);
  const codeRef = useRef<HTMLInputElement>(null); const doneRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { let on = true; (recovery ? auth.recoveryLinkValid(token) : auth.resetLinkValid(token)).then((v) => { if (on) setValid(v); }, () => { if (on) setValid(false); }); return () => { on = false; }; }, [token, recovery]);
  useEffect(() => { (done ? doneRef.current : codeRef.current)?.focus(); }, [done, valid]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setErr("");
    try { await (recovery ? auth.recoverPassword(token, pw) : auth.completeReset(token, code, pw)); setPw(""); setDone(true); } catch (x) { setErr(msg(x, "Could not reset the password.")); }
    setBusy(false);
  };
  if (valid === null) return <p className="field help" role="status">Checking the link…</p>;
  if (done) return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={doneRef}>{recovery ? "New password set" : "Password reset"}</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>{recovery ? "Sign in with your new password. You set up an authenticator app at that sign-in, and keep the recovery codes it gives you." : "Every session on your account has been signed out. Sign in with your new password."}</p>
      <button type="button" className="btn btn-primary" style={full} onClick={onBack}>Back to sign in</button>
    </>
  );
  if (!valid) return (
    <>
      <h1 className="auth-h">Link not valid</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>{recovery ? RECOVERY_BAD : `This link is not valid or has expired. Links work once, for ${RESET.LINK_MIN} minutes. Ask for a new one.`}</p>
      <button type="button" className="btn btn-secondary" style={full} onClick={onBack}>Back to sign in</button>
    </>
  );
  return (
    <>
      <h1 className="auth-h">Choose a new password</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>{recovery ? "Your company admins or Selvara support approved this after checking who you are. You add an authenticator app at your next sign-in." : "Enter the code from your authenticator app (or a recovery code), then your new password."}</p>
      <form onSubmit={submit} noValidate>
        {recovery ? null : <div className="field"><label htmlFor="rs-code">Authentication or recovery code</label><input ref={codeRef} className="input num" id="rs-code" autoComplete="one-time-code" maxLength={12} value={code} onChange={(e) => setCode(e.target.value.toUpperCase().slice(0, 12))} /></div>}
        <PwField id="rs-pw" label="New password" ac="new-password" value={pw} onChange={setPw} invalid={!!err} describedBy={err ? "rs-err rs-help" : "rs-help"} />
        <p className="field help" id="rs-help" style={{ marginTop: -4 }}>Use {LENGTH_COPY}. Common passwords are refused.</p>
        <ErrP id="rs-err" msg={err} />
        <button type="submit" className="btn btn-primary" style={{ ...full, marginTop: 10 }} disabled={busy}>{recovery ? "Set password" : "Reset password"}</button>
      </form>
      {recovery ? null : <LostSecondStep />}
    </>
  );
}

function JoinForm({ onBack, invite = "", ctx = null }: { onBack: () => void; invite?: string; ctx?: auth.InviteContext | null }) {
  const [name, setName] = useState(""); const [em, setEm] = useState(""); const [pw, setPw] = useState(""); const [company, setCompany] = useState("");
  const [err, setErr] = useState(""); const [forced, setForced] = useState(false); const [busy, setBusy] = useState(false); const [sent, setSent] = useState(false);
  const [nameErr, setNameErr] = useState(""); const [pwErr, setPwErr] = useState("");
  const nameRef = useRef<HTMLInputElement>(null); const emRef = useRef<HTMLInputElement>(null); const pwRef = useRef<HTMLInputElement>(null); const doneRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { (sent ? doneRef.current : nameRef.current)?.focus(); }, [sent]);
  const inFlight = useRef(false); // EDGE-2: a ref, not state: a second tap in the same render must not send a second request
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy || inFlight.current) return;
    // check each field where it is, in order, and put focus on the first one to fix (the service checks the same rules again)
    const nb = nameBlock(name); setNameErr(nb ?? "");
    if (nb) { nameRef.current?.focus(); return; }
    if (!emailValid(em)) { setForced(true); emRef.current?.focus(); return; }
    // an invitation may use an existing account's current password, which the service checks itself; a new password is checked here first
    const pc = invite ? null : checkPassword(pw, { email: em, name }); const pe = !pc || pc.ok ? "" : pc.errors[0] ?? "Choose a stronger password."; setPwErr(pe);
    if (pe) { pwRef.current?.focus(); return; }
    inFlight.current = true; setBusy(true); setErr("");
    try { await auth.requestToJoin({ name, email: em, password: pw, ...(DEMO_ENABLED ? {} : invite ? { invite } : { company }) }); setPw(""); setSent(true); } catch (x) { setErr(msg(x, "Could not send the request.")); }
    finally { inFlight.current = false; setBusy(false); }
  };
  if (sent && invite) return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={doneRef}>{INVITE.sentH}</h1>
      <p className="sub" style={{ margin: "0 0 10px" }}>{INVITE.sentSub}</p>
      <p className="sub" style={{ margin: "0 0 16px" }}>{INVITE.sentNo}</p>
      <button type="button" className="btn btn-primary" style={full} onClick={onBack}>Sign in</button>
    </>
  );
  if (sent) return (
    <>
      <h1 className="auth-h" tabIndex={-1} ref={doneRef}>Request sent</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>If you can join, a company admin will review your request. You can sign in once it is approved. You join as a Member; an admin can change your role later.</p>
      <button type="button" className="btn btn-secondary" style={full} onClick={onBack}>Back to sign in</button>
    </>
  );
  return (
    <>
      {ctx ? <InviteLead ctx={ctx} /> : null}
      <h1 className="auth-h">{invite ? INVITE.h : JOIN.h}</h1>
      <p className="sub" style={{ margin: "0 0 16px" }}>{invite ? INVITE.sub : JOIN.sub}</p>
      <form onSubmit={submit} noValidate>
        <div className="field"><label htmlFor="jn-name">Full name</label><input ref={nameRef} className="input" id="jn-name" autoComplete="name" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); setNameErr(""); }}
          aria-invalid={nameErr ? true : undefined} aria-describedby={nameErr ? "jn-name-err" : undefined} />
          <ErrP id="jn-name-err" msg={nameErr} mt={2} /></div>
        <EmailField ref={emRef} id="jn-email" label="Work email" value={em} onChange={setEm} forced={forced} onTouch={() => setForced(false)} />
        {!DEMO_ENABLED && !invite && (
          <div className="field"><label htmlFor="jn-co">Company code</label>
            <input className="input" id="jn-co" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} aria-describedby="jn-co-help" value={company} onChange={(e) => setCompany(e.target.value)} />
            <p className="field help" id="jn-co-help" style={{ margin: "4px 0 0" }}>Your company admin can tell you your company code.</p></div>
        )}
        <PwField ref={pwRef} id="jn-pw" label="Password" ac="new-password" value={pw} onChange={(v) => { setPw(v); setPwErr(""); }} invalid={!!pwErr} describedBy={pwErr ? "jn-pw-err jn-help" : err ? "jn-err jn-help" : "jn-help"} />
        <ErrP id="jn-pw-err" msg={pwErr} mt={2} />
        <p className="field help" id="jn-help" style={{ marginTop: 4 }}>Use {LENGTH_COPY}. Common passwords are refused.</p>
        <ErrP id="jn-err" msg={err} />
        <button type="submit" className="btn btn-primary" style={{ ...full, marginTop: 10 }} disabled={busy}>{ctx ? `Join ${ctx.company}` : invite ? INVITE.submit : JOIN.submit}</button>
      </form>
      <p className="auth-links">Already have an account? <button type="button" className="linkbtn inline" onClick={onBack}>Sign in</button></p>
    </>
  );
}

/** SSO phase S2b: the result of an admin's connection test (nothing about anyone's access changed). */
function SsoTestResult({ test }: { test: Extract<auth.SsoOutcome, { kind: "test" }>["test"] }) {
  return (
    <>
      <h1 className="auth-h">Single sign-on test</h1>
      <p role="status" style={{ margin: "0 0 12px", color: test.ok ? "var(--ok-ink)" : "var(--bad-ink)" }}><Icon name={test.ok ? "check" : "alert"} /> {test.ok ? "Passed" : "Failed"}: {test.detail}</p>
      <dl className="field help" style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", margin: "0 0 16px" }}>
        <dt>Signed in at the provider as</dt><dd style={{ margin: 0 }}>{test.email || "No email sent"}{test.name ? ` (${test.name})` : ""}</dd>
        <dt>Second factor reported</dt><dd style={{ margin: 0 }}>{test.mfa ? "Yes" : "No"}</dd>
      </dl>
      <Link className="btn btn-primary" style={full} href="/ws/team/sso">Back to Single sign-on</Link>
    </>
  );
}
