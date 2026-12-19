import { useEffect, useState } from "react";
import { Chip, Icon } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import * as svc from "@/services/team";

/* SSO phase S2b (docs/architecture/SSO_SCIM_PLAN.md sections 4.2 and 4.3; SOD_MATRIX section 38): the company's single sign-on connection
   (OpenID Connect). The Company Owner, or an admin they delegated settings to, enters the provider's details, tests the connection by signing
   in at the provider (the test changes nobody's access) and turns it on; any company admin can turn it off at once. The server checks every
   rule again; the client secret is never shown after it is saved. */

const STATUS: Record<svc.SsoConnectionView["status"], React.ReactNode> = {
  Draft: <Chip cls="warn" icon="clock">Not tested</Chip>,
  Tested: <Chip cls="info" icon="check">Tested, off</Chip>,
  Active: <Chip cls="ok" icon="shieldcheck">On</Chip>,
  Disabled: <Chip cls="bad" icon="x">Turned off</Chip>,
};

export function ApiSsoConnection() {
  const L = useLayer();
  const [data, setData] = useState<svc.SsoView | null>(null); const [loadErr, setLoadErr] = useState("");
  const [editing, setEditing] = useState(false); const [busy, setBusy] = useState<string | null>(null);
  const load = () => svc.getSso().then((x) => { setData(x); setLoadErr(""); }, (e) => setLoadErr(apiMessage(e, "Could not load single sign-on")));
  useEffect(() => { void load(); }, []);
  if (loadErr) return <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {loadErr}</p>;
  if (!data) return <p className="field help" aria-busy="true">Loading single sign-on…</p>;
  if (!data.entitled) return null; // the domains section above already says the plan does not include it
  const c = data.connection;
  const noEdit = data.canEdit ? null : "Only the Company Owner, or an admin they asked to manage settings, sets up single sign-on.";
  const test = async () => {
    setBusy("test");
    try { window.location.assign((await svc.testSso()).url); } catch (x) { L.toast(apiMessage(x, "Could not start the test"), "bad"); setBusy(null); }
  };
  const activate = async () => {
    setBusy("on");
    try { await svc.activateSso(); L.toast("Single sign-on is on"); } catch (x) { L.toast(apiMessage(x, "Could not turn single sign-on on"), "bad"); }
    finally { setBusy(null); await load(); }
  };
  const disable = () => L.openModal("Turn off single sign-on", (close) => <Disable close={close} done={load} />);
  const testOk = !!c?.test?.ok && c.test.fresh;
  const onWhy = !data.verifiedDomains ? "Verify at least one email domain first." : !testOk ? `Test the connection first: it needs a test that passed in the last ${data.testDays} days.` : null;
  return (
    <section aria-labelledby="sso-conn-h" style={{ marginTop: 24 }}>
      <div className="sectitle" id="sso-conn-h">Single sign-on connection</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        People in your verified domains sign in through your identity provider (OpenID Connect). Register Selvara at the provider as a web application with this redirect address, then enter the issuer, client id and client secret it gives you. Test the connection by signing in at the provider: the test changes nobody&apos;s access. Only a connection that passed a test in the last {data.testDays} days can be turned on. Selvara links each person the first time they sign in, by the email address of an active member; nobody new joins this way.
        {" "}After single sign-on, people still confirm with {data.mfa === "idp" ? "the identity provider's second factor when its sign-in says one was used, or otherwise their Selvara authenticator or passkey" : "their Selvara authenticator app or passkey"} (Governance: Second step after single sign-on).
      </p>
      <p className="field help" style={{ margin: "0 0 12px" }}><span style={{ color: "var(--muted)" }}>Redirect address </span><span className="num" style={{ overflowWrap: "anywhere" }}>{data.redirectUri}</span></p>
      {c ? (
        <div className="card" style={{ marginBottom: 12 }}><div className="c-body" style={{ display: "grid", gap: 6 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span className="strong">OpenID Connect</span>{STATUS[c.status]}</div>
          <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", margin: 0 }}>
            <dt style={{ color: "var(--muted)" }}>Issuer</dt><dd className="num" style={{ margin: 0, overflowWrap: "anywhere" }}>{c.issuer}</dd>
            <dt style={{ color: "var(--muted)" }}>Client id</dt><dd className="num" style={{ margin: 0, overflowWrap: "anywhere" }}>{c.clientId}</dd>
            <dt style={{ color: "var(--muted)" }}>Client secret</dt><dd className="num" style={{ margin: 0 }}>Saved, ending {c.secretHint}</dd>
            <dt style={{ color: "var(--muted)" }}>Last test</dt><dd style={{ margin: 0 }}>{c.test ? (
              <span style={{ color: c.test.ok ? "var(--ok-ink)" : "var(--bad-ink)" }}><Icon name={c.test.ok ? "check" : "alert"} /> {c.test.ok ? "Passed" : "Failed"} {utcMin(c.test.at)} by {c.test.by}: {c.test.detail}{c.test.ok && !c.test.fresh ? ` (older than ${data.testDays} days: test again)` : ""}{c.test.ok ? ` Second factor reported: ${c.test.mfa ? "yes" : "no"}.` : ""}</span>
            ) : "Not tested yet"}</dd>
            {c.status === "Active" && c.activatedAt ? <><dt style={{ color: "var(--muted)" }}>Turned on</dt><dd style={{ margin: 0 }}>{utcMin(c.activatedAt)} by {c.activatedBy}</dd></> : null}
            {c.status === "Disabled" && c.disabledAt ? <><dt style={{ color: "var(--muted)" }}>Turned off</dt><dd style={{ margin: 0 }}>{utcMin(c.disabledAt)} by {c.disabledBy}</dd></> : null}
          </dl>
        </div></div>
      ) : <p className="field help">No connection yet.</p>}
      {noEdit ? <p className="field help"><Icon name="access" /> {noEdit}</p> : null}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {data.canEdit && c?.status !== "Active" ? <button type="button" className="btn btn-secondary" onClick={() => setEditing(true)}><Icon name={c ? "access" : "plus"} />{c ? "Change connection" : "Set up connection"}</button> : null}
        {data.canEdit && c && c.status !== "Disabled" ? <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void test()}>{busy === "test" ? "Opening the provider…" : "Test connection"}</button> : null}
        {data.canEdit && c && c.status !== "Active" && c.status !== "Disabled" ? <button type="button" className="btn btn-primary" disabled={!!busy || !!onWhy} aria-describedby={onWhy ? "sso-on-why" : undefined} onClick={() => void activate()}>Turn on single sign-on</button> : null}
        {c?.status === "Active" ? <button type="button" className="btn btn-danger" onClick={disable}>Turn off single sign-on</button> : null}
      </div>
      {data.canEdit && c && c.status !== "Active" && c.status !== "Disabled" && onWhy ? <p className="field help" id="sso-on-why" style={{ marginTop: 6 }}><Icon name="clock" /> {onWhy}</p> : null}
      {editing ? <Edit c={c} close={() => setEditing(false)} done={load} /> : null}
      {c ? <Enforcement data={data} c={c} done={load} /> : null}
    </section>
  );
}

function Edit({ c, close, done }: { c: svc.SsoConnectionView | null; close: () => void; done: () => Promise<void> }) {
  const L = useLayer();
  const [issuer, setIssuer] = useState(c?.issuer ?? ""); const [clientId, setClientId] = useState(c?.clientId ?? ""); const [secret, setSecret] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    if (!/^https:\/\//.test(issuer.trim())) { setErr("Enter the issuer as an https address."); return; }
    if (!clientId.trim()) { setErr("Enter the client id."); return; }
    if (!c && !secret.trim()) { setErr("Enter the client secret."); return; }
    setBusy(true);
    try { await svc.saveSso({ issuer: issuer.trim(), clientId: clientId.trim(), clientSecret: secret.trim() }); setSecret(""); L.toast("Connection saved. Test it next."); close(); await done(); }
    catch (x) { setErr(apiMessage(x, "Could not save the connection")); }
    finally { setBusy(false); }
  };
  return (
    <form onSubmit={save} noValidate className="card" style={{ marginTop: 12, maxWidth: 560 }}><div className="c-body" style={{ display: "grid", gap: 8 }}>
      <div className="field" style={{ margin: 0 }}><label htmlFor="sso-iss">Issuer</label>
        <input className="input" id="sso-iss" placeholder="https://login.example.com/tenant/v2.0" maxLength={400} autoComplete="off" spellCheck={false} value={issuer} onChange={(e) => setIssuer(e.target.value)} /></div>
      <div className="field" style={{ margin: 0 }}><label htmlFor="sso-cid">Client id</label>
        <input className="input" id="sso-cid" maxLength={200} autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} /></div>
      <div className="field" style={{ margin: 0 }}><label htmlFor="sso-sec">Client secret</label>
        <input className="input" id="sso-sec" type="password" maxLength={500} autoComplete="off" spellCheck={false} placeholder={c ? `Saved, ending ${c.secretHint}. Leave empty to keep it.` : ""} value={secret} onChange={(e) => setSecret(e.target.value)} />
        <p className="field help" style={{ margin: "4px 0 0" }}>Kept encrypted. It is never shown again.</p></div>
      {c ? <p className="field help" style={{ margin: 0 }}><Icon name="alert" /> Saving changes the connection back to Not tested: test it again before turning it on.</p> : null}
      {err ? <p role="alert" style={{ color: "var(--bad-ink)", margin: 0 }}><Icon name="alert" /> {err}</p> : null}
      <div style={{ display: "flex", gap: 8 }}><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Checking the provider…" : "Save connection"}</button></div>
    </div></form>
  );
}

function Disable({ close, done }: { close: () => void; done: () => Promise<void> }) {
  const L = useLayer(); const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const go = async () => {
    if (reason.trim().length < 10) { setErr("Say why (at least 10 characters)."); return; }
    setBusy(true); setErr("");
    try { await svc.disableSso(reason.trim()); close(); L.toast("Single sign-on is off"); await done(); }
    catch (x) { setErr(apiMessage(x, "Could not turn single sign-on off")); setBusy(false); }
  };
  return (
    <>
      <p style={{ marginTop: 0 }}>Every session that came through single sign-on ends now, and people sign in with their Selvara password and second step. The other company admins are told. To turn it on again, test the connection first.</p>
      <div className="field"><label htmlFor="sso-off-why">Reason</label>
        <textarea className="input" id="sso-off-why" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={!!err} aria-describedby={err ? "sso-off-err" : undefined} /></div>
      {err ? <p id="sso-off-err" role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" disabled={busy} onClick={() => void go()}>Turn off single sign-on</button></LayerFoot>
    </>
  );
}

const ENFORCE: Record<svc.SsoView["enforce"], string> = { off: "Not required", domain: "Required for people in the verified domains", all: "Required for everyone" };
/** SSO phase S3: what requiring single sign-on needs, and the break-glass admins. Requiring it, and joining at the first sign-in, are the
 *  governance settings "Single sign-on required" and "Join at the first single sign-on" (Team & Rules › Governance; a second admin approves). */
function Enforcement({ data, c, done }: { data: svc.SsoView; c: svc.SsoConnectionView; done: () => Promise<void> }) {
  const L = useLayer();
  const [picked, setPicked] = useState<string[]>(c.breakGlass.map((b) => b.userId)); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const changed = picked.slice().sort().join() !== c.breakGlass.map((b) => b.userId).sort().join();
  const save = async () => {
    setBusy(true); setErr("");
    try { await svc.setBreakGlass(picked); L.toast("Break-glass admins saved"); await done(); } catch (x) { setErr(apiMessage(x, "Could not save the break-glass admins")); } finally { setBusy(false); }
  };
  const ready = [
    { ok: c.status === "Active", text: "Single sign-on is on" },
    { ok: !!c.adminSignIn, text: c.adminSignIn ? `A company admin signed in through it (${c.adminSignIn.by}, ${utcMin(c.adminSignIn.at)})` : "A company admin has signed in to Selvara through it" },
    { ok: c.breakGlass.length > 0, text: c.breakGlass.length ? `Break-glass admins: ${c.breakGlass.map((b) => b.name).join(" and ")}` : "At least one break-glass admin is named" },
  ];
  return (
    <section aria-labelledby="sso-enf-h" style={{ marginTop: 20 }}>
      <div className="sectitle" id="sso-enf-h">Requiring single sign-on</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        Now: <span className="strong">{ENFORCE[data.enforce]}</span>; joining at the first single sign-on is <span className="strong">{data.jit === "on" ? "on (as Member)" : "off"}</span>. Change them in Team &amp; Rules › Governance (Identity); a second admin approves every change to the requirement. Requiring it needs:
      </p>
      <ul style={{ listStyle: "none", padding: 0, margin: "0 0 12px", display: "grid", gap: 4 }}>
        {ready.map((x) => <li key={x.text} style={{ color: x.ok ? "var(--ok-ink)" : "var(--muted)" }}><Icon name={x.ok ? "check" : "clock"} /> {x.ok ? "" : "Still needed: "}{x.text}</li>)}
      </ul>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="strong" style={{ marginBottom: 4 }}>Break-glass admins (at most {data.breakGlassMax})</legend>
        <p className="field help" style={{ margin: "0 0 6px" }}>They keep their Selvara password and second step while single sign-on is required, for an outage of the identity provider. Every use is audited and every admin is told. A passkey is recommended for them.</p>
        {data.admins.map((a) => {
          const on = picked.includes(a.id); const full = !on && picked.length >= data.breakGlassMax;
          return (
            <label key={a.id} style={{ display: "flex", gap: 8, alignItems: "center", margin: "2px 0" }}>
              <input type="checkbox" checked={on} disabled={!data.canEdit || full} onChange={() => setPicked((p) => (on ? p.filter((x) => x !== a.id) : [...p, a.id]))} />{a.name}
            </label>
          );
        })}
      </fieldset>
      {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {err}</p> : null}
      {data.canEdit ? <button type="button" className="btn btn-secondary" style={{ marginTop: 8 }} disabled={busy || !changed} onClick={() => void save()}>Save break-glass admins</button> : null}
    </section>
  );
}
