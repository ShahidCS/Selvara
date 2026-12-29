import { useEffect, useState } from "react";
import { Chip, Empty, Listbox, Skeleton, Switch, IconAction, Icon } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { changeHelp, labelOf, SETTING_LOOSEN_REASON_MIN, SETTINGS_WHO, settingDef, TIER_LABEL, validValue } from "@/lib/governance";
import { bumpData, useData } from "@/lib/store";
import * as svc from "@/services/team";

/* Team & Rules › Governance (migration 0035; SOD_MATRIX section 24). Company settings that change how controls work, under the plan's limits
   and any lock Selvara set. The Company Owner, or an admin they delegated to, changes them: a stricter value applies at once, a looser one
   waits for a second admin (lib/governance.ts changeHelp). Selvara staff never decide a company's settings, except "Single sign-on required" while it has one admin. Every rule is the server's; this screen only carries the choice. */

export function Governance({ members }: { members: svc.MemberRow[] | null }) {
  const v = useData(); const L = useLayer();
  const [g, setG] = useState<svc.GovernanceInfo | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.governance().then((x) => { if (on) { setG(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the governance settings")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!g) return <Skeleton rows={4} />;
  const alone = !!members && !members.some((m) => m.role === "admin" && m.status === "Active" && !m.me);
  const areas = Array.from(new Set(g.settings.map((s) => s.area)));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p className="field help" style={{ margin: 0 }}>Plan: <strong>{TIER_LABEL[g.tier]}</strong>. {SETTINGS_WHO} A stricter value applies at once; a looser one, and any change of &quot;Single sign-on required&quot;, needs a second admin&apos;s approval (Requests). Every change is in the audit log.</p>
      {!g.canEdit ? <p style={{ margin: 0 }}><Chip cls="info" icon="lock">View only</Chip> You can see these settings but not change them.</p> : null}
      {areas.map((a) => (
        <section key={a} aria-labelledby={`gov-${a}`}>
          <h3 id={`gov-${a}`} style={{ margin: "0 0 6px" }}>{a}</h3>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
            {g.settings.filter((s) => s.area === a).map((s) => <SettingRow key={s.key} s={s} canEdit={g.canEdit} onEdit={() => L.openModal(s.label, (close) => <SettingForm s={s} alone={alone} close={close} />)} />)}
          </ul>
        </section>
      ))}
      {g.isOwner ? <Delegates g={g} members={members} /> : null}
    </div>
  );
}

function SettingRow({ s, canEdit, onEdit }: { s: svc.GovernanceSetting; canEdit: boolean; onEdit: () => void }) {
  const def = settingDef(s.key); const show = (x: string | number) => (def ? labelOf(def, x) : String(x));
  return (
    <li className="card" style={{ padding: 12, display: "flex", gap: 12, alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap" }}>
      <div style={{ flex: "1 1 320px", minWidth: 0 }}>
        <div className="strong">{s.label}</div>
        <div style={{ margin: "2px 0" }}>{show(s.value)}{s.value === s.default ? <span style={{ color: "var(--muted)" }}> (plan default)</span> : null}</div>
        <div className="field help" style={{ margin: 0 }}>{s.help}</div>
        <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", marginTop: 4 }}>
          Plan limit: {show(s.limit)}.{s.setBy && s.setAt ? ` Last changed by ${s.setBy}, ${utcMin(s.setAt)}.` : ""}
        </div>
        {s.locked !== null ? <div style={{ marginTop: 4 }}><Chip cls="info" icon="lock">Set by Selvara</Chip> Your plan fixes this value; it cannot be changed here.</div> : null}
        {s.paused ? <div style={{ marginTop: 4 }}><Chip cls="warn" icon="clock">Paused</Chip> {s.paused}</div> : null}
        {s.pending ? <div style={{ marginTop: 4 }}><Chip cls="warn" icon="clock">Pending</Chip> {s.pending.requestedBy} asked to change it to {show(s.pending.to)}; {s.pending.assisted ? "Selvara platform staff decide, as the company has no second admin" : "a second admin decides"} (Requests).</div> : null}
      </div>
      {canEdit ? <IconAction icon="edit" label="Change" sm disabled={s.locked !== null || !!s.pending} name={`Change: ${s.label}`} onClick={onEdit} /> : null}
    </li>
  );
}

function SettingForm({ s, alone, close }: { s: svc.GovernanceSetting; /** The company has no second admin. */ alone: boolean; close: () => void }) {
  const L = useLayer(); const def = settingDef(s.key);
  const [val, setVal] = useState(String(s.value)); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const to: string | number = s.kind === "int" ? Number(val) : val;
  const valid = !!def && val.trim() !== "" && validValue(def, to);
  const { second, text } = def && valid ? changeHelp(def, s.value, to, alone) : { second: false, text: "Not an allowed value." };
  const go = async () => {
    if (busy) return;
    if (second && reason.trim().length < SETTING_LOOSEN_REASON_MIN) { setErr(`Give a reason of at least ${SETTING_LOOSEN_REASON_MIN} characters.`); return; }
    setBusy(true);
    try {
      const r = await svc.setGovernanceSetting(s.key, to, reason.trim()); close(); bumpData();
      L.toast(r.pending ? (r.assisted ? "Request sent: with no second admin, Selvara platform staff decide it (Requests)" : "Request sent: a second admin approves it (Requests)") : `${s.label}: ${def ? labelOf(def, to) : val}`);
    } catch (e) { setErr(apiMessage(e, "Could not change the setting")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ margin: "0 0 8px" }}>{s.help}</p>
      <div className="field"><label htmlFor="gov-val">Value</label>
        {s.kind === "enum"
          ? <Listbox id="gov-val" label="Value" value={val} onChange={(x) => { setVal(x); setErr(""); }} describedBy="gov-help gov-err" options={(s.options ?? []).map((o) => ({ value: o.value, label: o.label }))} />
          : <input className="input" id="gov-val" type="number" inputMode="numeric" min={s.min} max={s.max} value={val} onChange={(e) => { setVal(e.target.value); setErr(""); }} aria-describedby="gov-help gov-err" />}
      </div>
      <div className="field"><label htmlFor="gov-reason">Reason{second ? ` (at least ${SETTING_LOOSEN_REASON_MIN} characters)` : " (optional)"}</label>
        <textarea className="input" id="gov-reason" rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="gov-help gov-err" /></div>
      <p className="field help" id="gov-help">
        {s.kind === "int" ? `From ${s.min} to ${s.max} ${s.unit}; your plan allows up to ${def ? labelOf(def, s.limit) : s.limit}. ` : ""}
        {text}
      </p>
      <p className="field help errmsg" id="gov-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !valid || to === s.value} onClick={go}>{second ? "Request change" : "Apply"}</button>
      </LayerFoot>
    </>
  );
}

/** The Company Owner lets other active admins manage these settings, or takes it back. */
function Delegates({ g, members }: { g: svc.GovernanceInfo; members: svc.MemberRow[] | null }) {
  const L = useLayer(); const [busy, setBusy] = useState("");
  const admins = (members ?? []).filter((m) => m.role === "admin" && m.status === "Active" && !m.me);
  const flip = async (m: svc.MemberRow, on: boolean) => {
    if (busy) return; setBusy(m.id);
    try { await svc.setGovernanceDelegate(m.id, on); bumpData(); L.toast(on ? `${m.name} can now manage governance settings` : `${m.name} no longer manages governance settings`); }
    catch (e) { L.toast(apiMessage(e, "Could not change who manages settings"), false); }
    setBusy("");
  };
  return (
    <section aria-labelledby="gov-del" className="card" style={{ padding: 12 }}>
      <h3 id="gov-del" style={{ margin: "0 0 6px" }}>Who manages these settings</h3>
      <p className="field help" style={{ margin: "0 0 8px" }}>You manage them as Company Owner. You can let other Company Admins manage them too; they are told, and it is audited.</p>
      {members === null ? <Skeleton rows={2} /> : admins.length === 0 ? <Empty icon="user" title="No other Company Admins">Make another member a Company Admin first.</Empty>
        : admins.map((m) => <Switch key={m.id} id={`gov-d-${m.id}`} label={m.name} hint={m.email} checked={g.delegates.includes(m.id)} disabled={!!busy} onChange={(on) => flip(m, on)} />)}
    </section>
  );
}
