import { useState } from "react";
import { Empty, Page, Segmented, Skeleton, Icon } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { ServerElevationBanner, useServerElevation } from "@/components/kit/admin/ServerElevation";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { ELEVATION_REASON_MIN, elevationBlock } from "@/lib/rules";
import { getAssertion, passkeysSupported } from "@/lib/webauthn";
import { bumpData } from "@/lib/store";
import { unlessTyped } from "@/lib/unlessTyped";
import * as svc from "@/services/platform";

/* Elevated Access in production (slice 3a): a platform super admin starts a time-boxed elevation with a reason and a ticket (60 minutes at
   most, one at a time) before any Admin Console change; signing out or "End now" ends it. The server records it and refuses every change
   without it. A platform elevation never opens a company's workspace: that is a support session on a customer's grant (slice 3b, Customers & Usage).
   GAP-084: starting it needs a fresh confirmation with the person's passkey (fingerprint, face, PIN or security key) on a challenge the server
   issued for this session and this purpose; the server verifies it and records that it was given. */
const DURATIONS = ["15", "30", "60"] as const;

export function ApiElevation() {
  const s = useServerElevation(); const L = useLayer();
  const [reason, setReason] = useState(""); const [ticket, setTicket] = useState(""); const [minutes, setMinutes] = useState<string>("30");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const start = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return;
    const t = ticket.trim().toUpperCase(); const bad = elevationBlock({ reason, ticket: t, minutes: Number(minutes) });
    if (bad) { setErr(bad); return; } // checked before the passkey is asked for; the server checks it again
    if (!passkeysSupported()) { setErr("This browser cannot use passkeys. Use a current version of Chrome, Edge, Safari or Firefox."); return; }
    setBusy(true); setErr("");
    try {
      const ch = await svc.elevationChallenge();
      const assertion = await getAssertion({ challenge: ch.challenge, rpId: ch.rpId, allow: ch.allow });
      await svc.startElevation(reason, t, Number(minutes), assertion); setReason(unlessTyped(reason, "")); setTicket(unlessTyped(ticket, "")); bumpData(); L.toast(`Elevated for ${minutes} minutes`);
    }
    catch (x) { setErr(x instanceof DOMException ? "The passkey request was cancelled or timed out. Try again." : apiMessage(x, "Could not start the elevation")); }
    setBusy(false);
  };
  const endOther = async () => { setBusy(true); try { await svc.endElevation(); bumpData(); L.toast("The other elevation ended. You can elevate here now."); } catch (x) { L.toast(apiMessage(x, "Could not end the elevation"), false); } setBusy(false); };
  const end = async () => { try { await svc.endElevation(); bumpData(); L.toast("Elevation ended"); } catch (x) { L.toast(apiMessage(x, "Could not end the elevation"), false); } };
  if (s.loaded && !s.canElevate) return <Page mod="elevation"><Empty icon="access" title="Support accounts do not elevate">You can browse the Admin Console. Changes are made by platform super admins, each with an elevated session.</Empty></Page>;
  return (
    <Page mod="elevation" sub="Time-boxed elevation for platform changes: reason, ticket, 60 minutes at most.">
      <div className="card" data-tour="elevation-request"><div className="c-body scroll">
        {s.el ? <ServerElevationBanner s={s} /> : null}
        {s.el ? (
          <>
            <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "6px 16px", margin: "0 0 12px" }}>
              <dt>Started</dt><dd className="num">{utcMin(s.el.startedAt)}</dd>
              <dt>Ends</dt><dd className="num">{utcMin(s.el.expiresAt)}</dd>
              <dt>Ticket</dt><dd>{s.el.ticket}</dd>
              <dt>Reason</dt><dd>{s.el.reason}</dd>
            </dl>
            <button className="btn btn-secondary" onClick={end}>End now</button>
          </>
        ) : s.elsewhere ? (
          <div className="advisory" role="status"><Icon name="shieldcheck" /><span>You are elevated in another session (another tab, browser or device). An elevation works only in the session that started it. End it to elevate here; the end is recorded in the platform audit log. <button type="button" className="btn btn-secondary sm" style={{ marginInlineStart: 8 }} disabled={busy} onClick={() => void endOther()}>End the other elevation</button></span></div>
        ) : s.loaded ? (
          <form onSubmit={start} noValidate className="fields-cap">
            <p className="field help" style={{ marginTop: 0 }}>Changes in the Admin Console need an elevated session: one at a time, 60 minutes at most, with the reason and ticket recorded in the platform audit log. You confirm it with your passkey. Signing out ends it.</p>
            <div className="field"><label htmlFor="el-reason">Reason (at least {ELEVATION_REASON_MIN} characters)</label><textarea className="input" id="el-reason" rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="el-err" /></div>
            <div className="field"><label htmlFor="el-ticket">Ticket</label><input className="input" id="el-ticket" maxLength={13} autoComplete="off" placeholder="SEC-1234" value={ticket} onChange={(e) => { setTicket(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="el-err" /></div>
            <div className="field"><Segmented<string> label="Duration" value={minutes} onChange={setMinutes} options={DURATIONS.map((m) => ({ value: m, label: `${m} minutes` }))} /></div>
            <p className="field help errmsg" id="el-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Waiting for your passkey…" : "Confirm with passkey and elevate"}</button>
          </form>
        ) : <Skeleton />}
      </div></div>
    </Page>
  );
}
