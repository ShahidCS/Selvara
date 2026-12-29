import { useEffect, useState } from "react";
import { FormMessage, Icon, Segmented, Switch } from "@/components/ui";
import { apiMessage } from "@/components/kit/serverRequests";
import { ReasonTicket, reasonTicketError } from "@/components/kit/admin/ReasonTicket";
import { useLayer } from "@/hooks/useLayer";
import { labelOf, locksBlock, settingDef, TIER_LABEL, TIERS, tierDefault, tierLimit, type Tier } from "@/lib/governance";
import { bumpData } from "@/lib/store";
import * as svc from "@/services/platform";

/** SOD_MATRIX section 24: an elevated super admin asks to set a company's plan tier and to lock settings; another super admin approves under
 *  Requests, where each lock is listed, and only then does it apply. The server checks every rule. */
export function GovernanceForm({ c, close }: { c: svc.PlatformCompany; close: () => void }) {
  const L = useLayer();
  const [g, setG] = useState<svc.CompanyGovernanceInfo | null>(null); const [tier, setTier] = useState<Tier>("standard"); const [locks, setLocks] = useState<Record<string, string>>({});
  const [reason, setReason] = useState(""); const [ticket, setTicket] = useState(""); const [err, setErr] = useState(""); const [rt, setRt] = useState<{ field: "reason" | "ticket"; msg: string } | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { let on = true; svc.companyGovernance(c.ref).then((x) => { if (on) { setG(x); setTier(x.tier); setLocks(x.locks); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the company's settings")); }); return () => { on = false; }; }, [c.ref]);
  if (!g) return err ? <FormMessage id="gf-err">{err}</FormMessage> : <p style={{ color: "var(--muted)" }}>Loading settings…</p>;
  const set = (key: string, on: boolean) => { setErr(""); setLocks((x) => { const n = { ...x }; if (on) n[key] = g.locks[key] ?? ""; else delete n[key]; return n; }); };
  const go = async () => {
    if (busy) return; const bad = locksBlock(locks); if (bad) { setErr(bad); return; }
    const miss = reasonTicketError(reason, ticket); setRt(miss); if (miss) return;
    setBusy(true); setErr("");
    try { await svc.requestCompanyGovernance(c.ref, tier, locks, reason.trim(), ticket.trim()); close(); bumpData(); L.toast("Request sent: another platform super admin approves it under Requests"); }
    catch (e) { setErr(apiMessage(e, "Could not send the request")); setBusy(false); }
  };
  const areas = [...new Set(g.settings.map((x) => x.area))]; const n = Object.keys(locks).length;
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>Nothing changes until another platform super admin approves. The company&apos;s own audit log records it.</p>
      {g.pending ? <p className="field help"><Icon name="clock" /> A request for this company is already waiting. Decide or withdraw it under Requests first.</p> : null}
      <div className="field"><span id="gf-tier" className="strong">Plan tier</span>
        <div style={{ marginTop: 6 }}><Segmented<Tier> label="Plan tier" value={tier} onChange={setTier} options={TIERS.map((t) => ({ value: t, label: TIER_LABEL[t] }))} /></div>
        <p className="field help">Regulated sets stricter defaults and limits. A company value outside the new limit moves to the limit.</p></div>
      <p className="strong" style={{ margin: "12px 0 0" }}>Locked settings ({n})</p>
      <p className="field help" style={{ marginTop: 4 }}>A locked setting stays at its value in force, and the company reads your reason beside it. Do not name other companies or people in it.</p>
      {areas.map((a) => (
        <details key={a} open={g.settings.some((x) => x.area === a && locks[x.key] !== undefined) || undefined} style={{ margin: "6px 0" }}>
          <summary>{a} ({g.settings.filter((x) => x.area === a && locks[x.key] !== undefined).length} of {g.settings.filter((x) => x.area === a).length} locked)</summary>
          {g.settings.filter((x) => x.area === a).map((x) => { const def = settingDef(x.key); const id = `gf-${x.key.replace(/\W/g, "-")}`; return (
            <div key={x.key} style={{ padding: "4px 0" }}>
              <Switch id={id} label={`Lock: ${x.label}`} checked={locks[x.key] !== undefined} onChange={(on) => set(x.key, on)}
                hint={def ? `${TIER_LABEL[tier]} default: ${labelOf(def, tierDefault(def, tier))}; least strict allowed: ${labelOf(def, tierLimit(def, tier))}` : undefined} />
              {locks[x.key] !== undefined ? <div className="field"><label htmlFor={`${id}-why`}>Reason for the lock (at least 10 characters)</label><input className="input" id={`${id}-why`} maxLength={300} value={locks[x.key]} onChange={(e) => { const v = e.target.value; setErr(""); setLocks((y) => ({ ...y, [x.key]: v })); }} /></div> : null}
            </div>); })}
        </details>
      ))}
      <ReasonTicket p="gf" reason={reason} setReason={(v) => { setReason(v); setRt(null); }} ticket={ticket} setTicket={(v) => { setTicket(v); setRt(null); }} err={rt} />
      {err ? <FormMessage id="gf-err">{err}</FormMessage> : null}
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || g.pending} onClick={go}>Request change</button>
      </div>
    </>
  );
}
