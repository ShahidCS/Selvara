import { useEffect, useState } from "react";
import { CardGrid, Chip, Facts, Icon, Segmented, Empty } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { getWelcome, hasRecentAuth, MFA, PASSKEY_NEEDS_APP, REAUTH_MS, SESSION_MS, SSO_APP_AGAIN } from "@/lib/accountSecurity";
import { LENGTH_COPY } from "@/lib/credentials";
import { SESSION_RULES } from "@/lib/sessionEnd";
import { roleOf } from "@/lib/rbac";
import { useApp, useData } from "@/lib/store";
import { resetTourProgress, setTourFreq, TOUR_FREQ_LABEL, useTourPrefs, type TourFreq } from "@/lib/tours";
import * as auth from "@/services/authApi";
import { signOutOthers } from "@/services/me";
import { ErrP, PwField } from "./AuthFields";
import { AuthenticatorSetup } from "@/components/kit/AuthenticatorSetup";
import { bumpData } from "@/lib/store";
import { localWhen, utcWhen } from "@/lib/format";
import { ZonePicker } from "@/components/kit/ZonePicker";
import { browserZone, useZonePrefs, zoneSource } from "@/lib/timeZone";
import { unlessTyped } from "@/lib/unlessTyped";
import { setMyZone } from "@/services/timeZone";

/** A time in the person's own time zone, with UTC in its tooltip. */
const When = ({ ms }: { ms: number }) => <time dateTime={new Date(ms).toISOString()} title={utcWhen(ms)}>{localWhen(ms)}</time>;
const msg = (e: unknown, f: string) => (e instanceof Error && e.message ? e.message : f);

/** The signed-in person's own account, from the server in production (undefined while it loads, null when signed out). */
function useAccountView() {
  const v = useData();
  const [view, setView] = useState<auth.AccountView | null | undefined>(undefined);
  useEffect(() => { let on = true; auth.accountView().then((x) => { if (on) setView(x); }, () => { if (on) setView(null); }); return () => { on = false; }; }, [v]);
  return view;
}
const Loading = () => <p className="field help" role="status">Loading your account…</p>;
const SignedOut = () => <p className="field help">Sign in to see your account.</p>;

/** WS1, Your account › Profile: who you are here (read only), your own time zone and how guided tours start. */
export function ProfileSection() {
  const view = useAccountView(); const role = useApp((s) => s.role); const company = useApp((s) => s.company);
  if (view === undefined) return <Loading />;
  if (!view) return <SignedOut />;
  return (
    <CardGrid cols={2} label="Profile">
      <section className="card" aria-labelledby="ya-me" data-tour="account-profile"><div className="c-head"><h2 id="ya-me">Your profile</h2></div>
        <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Facts items={[["Display name", view.person], ["Email", <span key="e" className="num">{view.email}</span>], ["Role", roleOf(role).name], ["Company", company?.name ?? null]]} />
          {/* WS1: there is no server route to change a display name: it appears on approvals, records and the audit log, so it stays read only here */}
          <p className="field help" style={{ margin: 0 }}>Your name appears on your approvals, records and in the audit log, so it can&apos;t be changed here. If it is wrong, ask Selvara support (Help › Ask Selvara support).</p>
        </div>
      </section>
      <MyTimeZone />
      <GuidedTours />
    </CardGrid>
  );
}

/** WS1, Your account › Security: sign-in history, second factor, sessions and their rules, passkeys, password, recovery codes and security
 *  activity. Sensitive changes need the password again (within 5 minutes). Demo accounts are shown as such and cannot change their shared
 *  password or hold recovery codes. */
export function SecuritySection() {
  const L = useLayer(); const view = useAccountView();
  if (view === undefined) return <Loading />;
  if (!view) return <SignedOut />;
  const w = getWelcome();
  const others = view.sessions.filter((x) => !x.current).length;
  const out = async () => { try { const n = await signOutOthers(); L.toast(n ? `${n} other session${n === 1 ? "" : "s"} signed out` : "No other sessions"); } catch (e) { L.toast(msg(e, "Could not sign out other sessions"), false); } };
  const codes = () => L.openModal("New recovery codes", (close) => <CodesFlow close={close} sso={view.sso} />);
  return (
    <>
      {view.demo ? (
        <div className="banner warn">
          <b>Demo account.</b> Shared and synthetic, for demonstration only. Limited: sessions end after {SESSION_MS.demo / 3_600_000} hour, the password cannot be changed or reset, and there is no authenticator or recovery codes (the second step shows its code on screen). Real accounts, created through Request to join, have all of these.
        </div>
      ) : null}
      <CardGrid cols={2} label="Security">
      <section className="card" aria-labelledby="ya-last"><div className="c-head"><h2 id="ya-last">Sign-in history</h2></div>
        <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "var(--type-body-sm-size)" }}>
          <div><b>{view.person}</b> · <span className="num">{view.email}</span>{view.demo ? <> <Chip cls="warn" icon="alert">Demo account</Chip></> : null}</div>
          <div>This sign-in: {view.thisSignIn ? <><When ms={view.thisSignIn.at} /> from {view.thisSignIn.ip} ({view.thisSignIn.device})</> : "not recorded"}</div>
          <div>Previous sign-in: {w?.previous ? <><When ms={w.previous.at} /> from {w.previous.ip} ({w.previous.device})</> : "none on record"}</div>
          {w?.failedSince ? <div><Chip cls="warn" icon="alert">{w.failedSince} failed attempt{w.failedSince === 1 ? "" : "s"} before this sign-in</Chip></div> : null}
        </div>
      </section>
      <section className="card" aria-labelledby="ya-mfa" data-tour="account-mfa"><div className="c-head"><h2 id="ya-mfa">Two-step verification</h2>{view.authenticators.length ? <div className="r"><span className="tag num">{view.authenticators.length} of {view.authenticatorsMax}</span></div> : null}</div>
        <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: "var(--type-body-sm-size)" }}>
          {view.demo ? <p style={{ margin: 0 }}>Demo accounts have no authenticator: the second step shows its code on screen.</p> : <>
            {view.passkeyRequired ? <p style={{ margin: 0 }}>Your passkey is your second step. You can also add an authenticator app: its code is then asked for after the passkey, as an extra step.</p> : null}
            {view.authenticators.length ? (
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Authenticator apps">
                {view.authenticators.map((x) => (
                  <li key={x.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
                    <div><div style={{ fontWeight: 600 }}><Icon name="access" /> {x.label}</div><div className="sub" style={{ fontSize: "var(--type-caption-size)" }}>Added <When ms={x.addedAt} /></div></div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button className="btn btn-ghost sm" aria-label={`Replace authenticator app: ${x.label}`} onClick={() => L.openModal(`Replace ${x.label}`, (close) => <AddAppFlow close={close} replaces={x} email={view.email} />)}><Icon name="refresh" />Replace</button>
                      <button className="btn btn-ghost sm" aria-label={`Remove authenticator app: ${x.label}`} disabled={view.authenticators.length <= 1 && !view.passkeyRequired} title={view.authenticators.length <= 1 && !view.passkeyRequired ? "Your account needs an authenticator app: add another one first, or use Replace" : undefined} onClick={() => L.openModal(`Remove ${x.label}`, (close) => <RemoveAppFlow close={close} app={x} />)}><Icon name="x" />Remove</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p style={{ margin: 0 }}>{view.passkeyRequired ? "No authenticator app added." : "Not set up yet: you add an authenticator at your next sign-in, or add one now."}</p>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn btn-secondary sm" disabled={view.authenticators.length >= view.authenticatorsMax} title={view.authenticators.length >= view.authenticatorsMax ? `At most ${view.authenticatorsMax} authenticator apps: replace or remove one first` : undefined}
                onClick={() => L.openModal("Add an authenticator app", (close) => <AddAppFlow close={close} email={view.email} needCode={view.authenticators.length > 0} sso={view.sso} />)}><Icon name="plus" />Add an authenticator app</button>
              {view.mfa ? <button className="btn btn-ghost sm" onClick={() => L.openModal("Lost your authenticator?", (close) => <AddAppFlow close={close} email={view.email} recovery />)}>Lost your phone? Use a recovery code</button> : null}
            </div>
            {view.mfa ? <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid var(--line)" }}>
              <span>Recovery codes: <b className="num">{view.mfa.codesLeft}</b> unused</span>
              <button className="btn btn-secondary sm" onClick={codes}>Generate new recovery codes</button>
            </div> : null}
          </>}
        </div>
      </section>

      <section className="card" aria-labelledby="ya-sess" data-tour="account-sessions"><div className="c-head"><h2 id="ya-sess">Active sessions</h2><div className="r"><span className="tag num">{view.sessions.length}</span></div></div>
        <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Active sessions">
            {view.sessions.map((x) => (
              <li key={x.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: "var(--type-body-sm-size)", flexWrap: "wrap" }}>
                <div><div style={{ fontWeight: 600 }}>{x.device}</div><div className="sub" style={{ fontSize: "var(--type-caption-size)" }}>{x.ip} · since <When ms={x.startedAt} />{x.expiresAt ? <> · ends <When ms={x.expiresAt} /></> : null}</div></div>
                {x.current ? <Chip cls="ok" icon="check">This session</Chip> : <Chip cls="neutral" icon="dot">Active</Chip>}
              </li>
            ))}
          </ul>
          <div className="form-acts"><button className="btn btn-danger sm" disabled={!others} aria-describedby={others ? undefined : "ya-out-why"} onClick={out}>Sign out other sessions</button>{others ? null : <span className="field help" id="ya-out-why">No other sessions are signed in.</span>}</div>
        </div>
      </section>

      {/* WS1: the session rules, which the sign-in page no longer repeats after a session ends */}
      <section className="card" aria-labelledby="ya-rules"><div className="c-head"><h2 id="ya-rules">Session rules</h2></div>
        <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "var(--type-body-sm-size)" }}>
          <p style={{ margin: 0 }}>{SESSION_RULES}</p>
          {view.demo ? <p style={{ margin: 0 }}>Demo accounts: a session ends {SESSION_MS.demo / 3_600_000} hour after you sign in.</p> : null}
          <p className="field help" style={{ margin: 0 }}>Sensitive actions ask you to confirm it&apos;s you again: changing your password or recovery codes, approvals that change someone&apos;s access, delegating your approvals and some exports.</p>
        </div>
      </section>

      {/* GAP-076: shown to every real account; demonstration accounts have no authenticator app to fall back on, so they add no passkey */}
      {view.demo && !view.passkeyRequired && !view.passkeys.length ? null : <Passkeys view={view} />}

      {view.demo ? null : <ChangePassword />}

      <section className="card span-all" aria-labelledby="ya-act" data-tour="account-activity"><div className="c-head"><h2 id="ya-act">Security activity</h2></div>
        <div className="c-body">
          {view.notices.length ? (
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Security activity">
              {view.notices.map((n) => <li key={n.id} style={{ display: "flex", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: "var(--type-body-sm-size)" }}><span aria-hidden="true" style={{ color: "var(--warn-ink)" }}><Icon name="access" /></span><span style={{ flex: 1 }}>{n.text}</span><span className="num sub" style={{ fontSize: "var(--type-caption-size)", whiteSpace: "nowrap" }}><When ms={n.at} /></span></li>)}
            </ul>
          ) : <Empty compact icon="check" title="Nothing to report" />}
        </div>
      </section>
      </CardGrid>
    </>
  );
}

/** How often a module's guided tour starts by itself; saved on the person's account (this browser in the demo). */
function GuidedTours() {
  const L = useLayer(); const { prefs, loaded } = useTourPrefs();
  useEffect(() => { if (window.location.hash === "#tours") document.getElementById("tours")?.scrollIntoView({ block: "start" }); }, []);
  const pick = async (f: TourFreq) => { await setTourFreq(f); L.toast(`Guided tours: ${TOUR_FREQ_LABEL[f]}`); };
  const again = async () => { await resetTourProgress(); L.toast("Every tour will start again the next time you open its page"); };
  return (
    <section className="card" id="tours" aria-labelledby="ya-tours" data-tour="account-tours"><div className="c-head"><h2 id="ya-tours">Guided tours</h2></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="field help" style={{ margin: 0 }}>A short walkthrough of a page, in bubbles you move through with Next or skip. Choose when a page&apos;s tour starts by itself. You can always play it again from Help (the question mark at the top), Take the tour of this page.</p>
        <Segmented<TourFreq> label="Start tours" value={prefs.freq} onChange={(f) => void pick(f)} options={(["first", "updates", "off"] as const).map((f) => ({ value: f, label: TOUR_FREQ_LABEL[f] }))} />
        <p className="field help" style={{ margin: 0 }}>{prefs.freq === "first" ? "Each page's tour starts the first time you open the page." : prefs.freq === "updates" ? "Each page's tour starts the first time you open the page, and again when the tour changes in a later release." : "Tours never start by themselves."}{loaded ? "" : " Your setting could not be loaded; tours will not start by themselves until it is."}</p>
        <div><button className="btn btn-secondary sm" onClick={() => void again()}><Icon name="refresh" />Show all tours again</button></div>
      </div>
    </section>
  );
}

/** WS7: the person's own time zone for showing times; without one, the company's default, else this browser's. Saved on the account. */
function MyTimeZone() {
  const L = useLayer(); const prefs = useZonePrefs(); const src = zoneSource(prefs);
  const save = async (tz: string | null) => {
    try { await setMyZone(tz); L.toast(tz ? `Your time zone: ${tz.replace(/_/g, " ")}` : "Your time zone cleared"); } catch (e) { L.toast(msg(e, "Could not change your time zone"), false); }
  };
  return (
    <section className="card" id="time-zone" aria-labelledby="ya-tz" data-tour="account-timezone"><div className="c-head"><h2 id="ya-tz">Time zone</h2></div>
      <div className="c-body" data-testid="my-time-zone">
        <p className="field help" style={{ margin: "0 0 8px" }}>Times are shown in this zone, with its name. {src === "user" ? "You chose it." : src === "company" ? "Now: your company's default." : "Now: this browser's zone (your company has no default)."}</p>
        <ZonePicker id="my-tz" label="Your time zone" value={prefs.user} none={prefs.company ? `Company default (${prefs.company.replace(/_/g, " ")})` : "This browser's zone"} fallback={prefs.company ?? browserZone()} onSave={save} />
      </div>
    </section>
  );
}

function ChangePassword() {
  const L = useLayer();
  const [cur, setCur] = useState(""); const [next, setNext] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setErr("");
    try { await auth.changePassword(cur, next); setCur(unlessTyped(cur, "")); setNext(unlessTyped(next, "")); L.toast("Password changed. Your other sessions were signed out"); } catch (x) { setErr(msg(x, "Could not change the password.")); }
    setBusy(false);
  };
  return (
    <section className="card" aria-labelledby="ya-pw"><div className="c-head"><h2 id="ya-pw">Change password</h2></div>
      <div className="c-body">
        <form onSubmit={submit} noValidate>
          <PwField id="ya-cur" label="Current password" ac="current-password" value={cur} onChange={setCur} />
          <PwField id="ya-new" label="New password" ac="new-password" value={next} onChange={setNext} invalid={!!err} describedBy={err ? "ya-err ya-help" : "ya-help"} />
          <p className="field help" id="ya-help" style={{ marginTop: -4 }}>Use {LENGTH_COPY}. Every other session is signed out.</p>
          <ErrP id="ya-err" msg={err} />
          <button type="submit" className="btn btn-primary sm" style={{ marginTop: 8 }} disabled={busy}>Change password</button>
        </form>
      </div>
    </section>
  );
}

/** Confirm the password (unless confirmed in the last 5 minutes), then show new codes once. Codes live only in this component's state.
 *  `sso.ownPassword`: the server asks for the password with a second step instead ("Confirm it's you" opens over this dialog). */
function CodesFlow({ close, sso }: { close: () => void; sso?: auth.AccountView["sso"] }) {
  const L = useLayer();
  const [ok, setOk] = useState(hasRecentAuth() || !!sso?.ownPassword); const [pw, setPw] = useState(""); const [err, setErr] = useState("");
  const [list, setList] = useState<string[] | null>(null); const [saved, setSaved] = useState(false);
  const confirm = async (e: React.FormEvent) => { e.preventDefault(); setErr(""); try { await auth.reauthenticate(pw); setPw(""); setOk(true); } catch (x) { setErr(msg(x, "Could not confirm your password.")); } };
  const gen = async () => { try { setList(await auth.regenerateRecoveryCodes()); } catch (x) { setErr(msg(x, "Could not generate codes.")); if (!sso?.ownPassword) setOk(false); } };
  if (!ok) return (
    <form onSubmit={confirm} noValidate>
      <p style={{ margin: "0 0 10px", fontSize: "var(--type-body-sm-size)" }}>Confirm your password to continue. It stays confirmed for {REAUTH_MS / 60_000} minutes.</p>
      <PwField id="cf-pw" label="Password" ac="current-password" value={pw} onChange={setPw} invalid={!!err} describedBy={err ? "cf-err" : undefined} />
      <ErrP id="cf-err" msg={err} />
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-primary">Confirm</button></div>
    </form>
  );
  return (
    <div>
      {!list ? <><p style={{ margin: 0, fontSize: "var(--type-body-sm-size)" }}>New codes replace all of your old ones and are shown only once.</p><ErrP id="cg-err" msg={err} />
        <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={gen}>Generate codes</button></div></> : (
        <>
          <ul aria-label="New recovery codes" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontFamily: "var(--mono, monospace)" }}>{list.map((c) => <li key={c} className="tagchip" style={{ fontSize: "var(--type-body-sm-size)", textAlign: "center" }}>{c}</li>)}</ul>
          <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, fontSize: "var(--type-body-sm-size)" }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have stored my recovery codes</label>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}><button className="btn btn-primary" disabled={!saved} onClick={() => { close(); L.toast("New recovery codes saved. Old codes no longer work"); }}>Done</button></div>
        </>
      )}
    </div>
  );
}

/** Passkeys on the account. Required for platform super admins (the last one cannot be removed). For everyone else (GAP-076) a passkey may be
 *  used instead of the authenticator code at sign-in, and the authenticator app stays required as the fallback, so adding one needs an app.
 *  Adding or removing needs the password within 5 minutes. */
const PASSKEY_OPTIONAL = "Optional. At sign-in you can use a passkey instead of your authenticator code: your device's fingerprint, face or PIN, or a security key. Keep your authenticator app: it stays your fallback, with your recovery codes.";
function Passkeys({ view }: { view: auth.AccountView }) {
  const L = useLayer();
  const needsApp = !view.passkeyRequired && !view.authenticators.length;
  const add = () => L.openModal("Add a passkey", (close) => <AddPasskeyFlow close={close} sso={view.sso} />);
  const remove = ({ id, label, createdAt }: { id: string; label: string; createdAt: number }) => L.openModal("Remove passkey", (close) => <><p style={{ margin: "0 0 10px" }}>Passkey <strong>{label}</strong>, added <When ms={createdAt} />, no longer signs you in once it is removed.</p><ConfirmThen close={close} label="Remove passkey" sso={view.sso} danger run={async () => { await auth.removePasskey(id); bumpData(); L.toast("Passkey removed"); }} /></>);
  return (
    <section className="card" aria-labelledby="ya-pk" data-tour="account-passkeys"><div className="c-head"><h2 id="ya-pk">Passkeys</h2>{view.passkeyRequired ? <div className="r">{view.passkeys.length ? <span className="tag">Required for your role</span> : <Chip cls="warn" icon="alert">Required, none added</Chip>}</div> : null}</div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: "var(--type-body-sm-size)" }}>
        {view.passkeyRequired ? null : <p style={{ margin: 0 }}>{PASSKEY_OPTIONAL}</p>}
        {view.passkeys.length ? (
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Passkeys">
            {view.passkeys.map((k) => (
              <li key={k.id} style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
                <div><div style={{ fontWeight: 600 }}>{k.label}</div><div className="sub" style={{ fontSize: "var(--type-caption-size)" }}>Added <When ms={k.createdAt} /></div></div>
                <button className="btn btn-ghost sm" aria-label={`Remove passkey: ${k.label}, added ${localWhen(k.createdAt)}`} disabled={view.passkeyRequired && view.passkeys.length <= 1} title={view.passkeyRequired && view.passkeys.length <= 1 ? "Add another passkey before removing this one" : undefined} onClick={() => remove(k)}><Icon name="x" />Remove</button>
              </li>
            ))}
          </ul>
        ) : <Empty compact icon="shieldcheck" title="No passkey yet">{view.passkeyRequired ? "Add one now, or you will be asked at your next sign-in." : "A passkey cannot be phished, unlike a code."}</Empty>}
        {needsApp ? <p id="ya-pk-app" className="sub" style={{ margin: 0 }}>{PASSKEY_NEEDS_APP}</p> : null}
        <div><button className="btn btn-secondary sm" onClick={add} disabled={needsApp} aria-describedby={needsApp ? "ya-pk-app" : undefined}>Add a passkey</button></div>
      </div>
    </section>
  );
}

/** Adds a passkey, with an optional name: without one it is named after the device (the server numbers equal names). */
function AddPasskeyFlow({ close, sso }: { close: () => void; sso?: auth.AccountView["sso"] }) {
  const L = useLayer(); const [name, setName] = useState("");
  return <ConfirmThen close={close} label="Add a passkey" sso={sso} run={async () => { await auth.addPasskey(name); bumpData(); L.toast("Passkey added"); }}>
    <div className="field"><label htmlFor="pk-label">Name for the new passkey (optional)</label><input className="input" id="pk-label" maxLength={MFA.LABEL_MAX} placeholder="For example: Work laptop" value={name} onChange={(e) => setName(e.target.value)} /></div>
  </ConfirmThen>;
}

/** Adds or replaces an authenticator app: the password, a code from an app already in use (or a recovery code when the app is lost), then the
 *  QR code or set-up key of the new app and its first code. New recovery codes appear here only when none were left. */
function AddAppFlow({ close, email, replaces, recovery, needCode = true, sso }: { close: () => void; email: string; replaces?: { id: string; label: string }; recovery?: boolean; needCode?: boolean; sso?: auth.AccountView["sso"] }) {
  const L = useLayer();
  const [label, setLabel] = useState(replaces?.label ?? ""); const [pw, setPw] = useState(""); const [code, setCode] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<auth.AppSetup | null>(null); const [first, setFirst] = useState(""); const [codes, setCodes] = useState<string[] | null>(null); const [saved, setSaved] = useState(false);
  useEffect(() => () => { setSetup(null); setCodes(null); }, []); // nothing secret stays in memory after the dialog closes
  const askCode = recovery || replaces !== undefined || needCode;
  const noPw = !askCode && !!sso?.fresh; // BP-029: just signed in with single sign-on, and no app yet
  const start = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setErr("");
    try { setSetup(await auth.startAddAuthenticator({ password: pw, code: code.trim(), recovery, label, replaces: replaces?.id })); setPw(""); setCode(""); }
    catch (x) { setErr(msg(x, "Could not start the set-up.")); }
    setBusy(false);
  };
  const confirm = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setErr("");
    try { const r = await auth.confirmAddAuthenticator(first.trim()); setSetup(null); bumpData(); if (r.recoveryCodes) setCodes(r.recoveryCodes); else { close(); L.toast(replaces ? "Authenticator app replaced" : "Authenticator app added"); } }
    catch (x) { const m = msg(x, "Could not confirm the code."); setErr(m); setFirst(unlessTyped(first, "")); if (/Start again|expired/.test(m)) setSetup(null); }
    setBusy(false);
  };
  const actions = (submit: string) => <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>{submit}</button></div>;
  if (codes) return (
    <div>
      <p style={{ margin: "0 0 10px", fontSize: "var(--type-body-sm-size)" }}>Save these recovery codes in a password manager. Each works once if you lose your authenticator. They are shown only now.</p>
      <ul aria-label="New recovery codes" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontFamily: "var(--mono, monospace)" }}>{codes.map((c) => <li key={c} className="tagchip" style={{ fontSize: "var(--type-body-sm-size)", textAlign: "center" }}>{c}</li>)}</ul>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12, fontSize: "var(--type-body-sm-size)" }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have stored my recovery codes</label>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}><button className="btn btn-primary" disabled={!saved} onClick={() => { close(); L.toast("Authenticator app added and recovery codes saved"); }}>Done</button></div>
    </div>
  );
  if (setup) return (
    <form onSubmit={confirm} noValidate>
      <AuthenticatorSetup secret={setup.secret} uri={setup.uri} email={email} />
      <div className="field" style={{ marginTop: 12 }}><label htmlFor="aa-first">6-digit code from the new app</label>
        <input className="input num" id="aa-first" data-focus inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={first} onChange={(e) => setFirst(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-invalid={!!err} aria-describedby={err ? "aa-err2" : undefined} /></div>
      <ErrP id="aa-err2" msg={err} />
      {actions(replaces ? "Replace" : "Add app")}
    </form>
  );
  return (
    <form onSubmit={start} noValidate>
      <p style={{ margin: "0 0 10px", fontSize: "var(--type-body-sm-size)", lineHeight: "var(--type-body-sm-lh)" }}>{recovery ? "Enter your password and one of your recovery codes. Your current authenticator apps are removed, and you set up a new one." : replaces ? `Enter your password and a current code to replace ${replaces.label}. It stops working once the new app is confirmed.` : askCode ? "Enter your password and a current code from an authenticator app you already use." : noPw ? "You have just signed in with single sign-on, so no password is needed. Finish within 5 minutes of signing in." : sso ? SSO_APP_AGAIN : "Enter your password to add an authenticator app."}</p>
      {recovery ? null : <div className="field"><label htmlFor="aa-label">Name for the new app (optional)</label><input className="input" id="aa-label" maxLength={40} placeholder="For example: Work phone" value={label} onChange={(e) => setLabel(e.target.value)} /></div>}
      {noPw ? null : <PwField id="aa-pw" label="Password" ac="current-password" value={pw} onChange={setPw} invalid={!!err} describedBy={err ? "aa-err" : undefined} />}
      {askCode ? <div className="field"><label htmlFor="aa-code">{recovery ? "Recovery code" : "Current 6-digit code"}</label>
        <input className="input num" id="aa-code" inputMode={recovery ? "text" : "numeric"} autoComplete="one-time-code" maxLength={recovery ? 12 : 6} value={code} onChange={(e) => setCode(recovery ? e.target.value.toUpperCase().slice(0, 12) : e.target.value.replace(/\D/g, "").slice(0, 6))} /></div> : null}
      <ErrP id="aa-err" msg={err} />
      {actions("Continue")}
    </form>
  );
}
/** Removes an authenticator app: the password and a current code. */
function RemoveAppFlow({ close, app }: { close: () => void; app: { id: string; label: string } }) {
  const L = useLayer(); const [pw, setPw] = useState(""); const [code, setCode] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setErr("");
    try { await auth.removeAuthenticator(app.id, pw, code.trim()); bumpData(); close(); L.toast(`${app.label} removed`); } catch (x) { setErr(msg(x, "Could not remove the app.")); setCode(unlessTyped(code, "")); }
    setBusy(false);
  };
  return (
    <form onSubmit={go} noValidate>
      <p style={{ margin: "0 0 10px", fontSize: "var(--type-body-sm-size)" }}>Enter your password and a current code from any of your authenticator apps.</p>
      <PwField id="ra-pw" label="Password" ac="current-password" value={pw} onChange={setPw} invalid={!!err} describedBy={err ? "ra-err" : undefined} />
      <div className="field"><label htmlFor="ra-code">Current 6-digit code</label><input className="input num" id="ra-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} /></div>
      <ErrP id="ra-err" msg={err} />
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-danger" disabled={busy}>Remove app</button></div>
    </form>
  );
}

/** Confirm the password (unless confirmed in the last 5 minutes), then run a sensitive change. `sso.ownPassword`: the server asks for the
 *  password with a second step instead ("Confirm it's you" opens over this dialog). */
function ConfirmThen({ close, label, run, danger, sso, children }: { /** Shown above the button once the person confirmed. */ children?: React.ReactNode; close: () => void; label: string; run: () => Promise<void>; danger?: boolean; /** BP-029: a single sign-on in the last 5 minutes counts as the confirmation */ sso?: auth.AccountView["sso"] }) {
  const [ok, setOk] = useState(hasRecentAuth() || !!sso?.fresh || !!sso?.ownPassword); const [pw, setPw] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const confirm = async (e: React.FormEvent) => { e.preventDefault(); setErr(""); try { await auth.reauthenticate(pw); setPw(""); setOk(true); } catch (x) { setErr(msg(x, "Could not confirm your password.")); } };
  const go = async () => { setBusy(true); setErr(""); try { await run(); close(); } catch (x) { setErr(x instanceof DOMException ? "The passkey request was cancelled or timed out." : msg(x, "Could not complete the change.")); if (sso && /^Confirm your password/.test(msg(x, ""))) setOk(false); } setBusy(false); };
  if (!ok) return (
    <form onSubmit={confirm} noValidate>
      <p style={{ margin: "0 0 10px", fontSize: "var(--type-body-sm-size)" }}>Confirm your password to continue. It stays confirmed for {REAUTH_MS / 60_000} minutes.</p>
      {sso ? <p className="field help">Never set a Selvara password? Sign out, sign in again with single sign-on, and do this within 5 minutes.</p> : null}
      <PwField id="ct-pw" label="Password" ac="current-password" value={pw} onChange={setPw} invalid={!!err} describedBy={err ? "ct-err" : undefined} />
      <ErrP id="ct-err" msg={err} />
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-primary">Confirm</button></div>
    </form>
  );
  return (
    <div>
      {children}
      <ErrP id="ct-err2" msg={err} />
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button className="btn btn-secondary" onClick={close}>Cancel</button><button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={busy} onClick={go}>{label}</button></div>
    </div>
  );
}
