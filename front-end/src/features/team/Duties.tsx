import { useEffect, useState } from "react";
import { Chip, Icon, Listbox, Skeleton, IconAction } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage } from "@/components/kit/serverRequests";
import { DUTY_LABEL, dutyChangeBlock, isDuty, type Duty } from "@/lib/duties";
import { RECORDED_ONLY, RECORDED_ONLY_HELP } from "@/lib/dutyEffect";
import { REASON_MIN, ROLE_LABEL } from "@/lib/rules";
import { TIER_LABEL } from "@/lib/governance";
import { bumpData, useData } from "@/lib/store";
import * as svc from "@/services/team";

/* Team & Rules › Duties (migration 0037; SOD_MATRIX section 25). Each member's role gives a set of duties; an admin adds others. Adding Compliance
   Lead, Risk Committee member or Internal Auditor waits for a second admin. On the Regulated plan, combinations that break segregation of
   duties are refused, and one held from before is shown as not in force. The server decides every rule; this screen explains them. */

const idle = (m: svc.MemberDuties, x: string) => !!m.recordedOnly?.includes(x);
const label = (x: string) => (isDuty(x) ? DUTY_LABEL[x] : x);

export function Duties() {
  const v = useData(); const L = useLayer();
  const [info, setInfo] = useState<svc.DutiesInfo | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.duties().then((x) => { if (on) { setInfo(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the duties")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!info) return <Skeleton rows={4} />;
  const remove = async (m: svc.MemberDuties, duty: string) => {
    try { const r = await svc.changeDuty(m.id, duty, false, ""); bumpData(); L.toast(`${m.name} no longer holds ${label(duty)}${r.warning ? `. ${r.warning}` : ""}`); }
    catch (e) { L.toast(apiMessage(e, "Could not remove the duty"), false); }
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p className="field help" style={{ margin: 0 }}>
        Plan: <strong>{TIER_LABEL[info.tier]}</strong>. A member&apos;s role gives its duties; you can add others. Adding Compliance Lead, Risk Committee member or Internal Auditor needs a second admin&apos;s approval (Requests). Nobody changes their own duties.
        {" "}A duty marked <strong>{RECORDED_ONLY.toLowerCase()}</strong> does not open a module or let the member decide anything yet.
        {info.tier === "regulated" ? " On the Regulated plan, some duties cannot be held together (below)." : ""}
      </p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {info.members.map((m) => (
          <li key={m.id} className="card" style={{ padding: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
              <div><span className="strong">{m.name}</span>{m.me ? " (you)" : ""} <span style={{ color: "var(--muted)" }}>· {ROLE_LABEL[m.role] ?? m.role}</span></div>
              {!m.me ? <IconAction icon="plus" label="Add a duty" sm disabled={!!m.pending} name={`Add a duty: ${m.name}`} onClick={() => L.openModal(`Add a duty for ${m.name}`, (close) => <AddDuty info={info} m={m} close={close} />)} /> : null}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
              {m.effective.length === 0 ? <span style={{ color: "var(--muted)" }}>No duties.</span> : null}
              {m.effective.map((x) => (
                <span key={x} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                  <Chip cls={m.preset.includes(x) ? "neutral" : "info"} icon={m.preset.includes(x) ? "dot" : "plus"}>{label(x)}{m.preset.includes(x) ? "" : idle(m, x) ? " (added, recorded only)" : " (added)"}</Chip>
                  {!m.preset.includes(x) && !m.me ? <button className="btn btn-ghost sm" aria-label={`Remove ${label(x)} from ${m.name}`} onClick={() => remove(m, x)}><Icon name="x" /></button> : null}
                </span>
              ))}
            </div>
            {m.inactive.map((x) => (
              <div key={x.duty} style={{ marginTop: 6, fontSize: "var(--type-body-sm-size)" }}>
                <Chip cls="bad" icon="alert">Not in force</Chip> {label(x.duty)}: {x.why}
                {!m.me ? <button className="btn btn-ghost sm" onClick={() => remove(m, x.duty)}>Remove</button> : null}
              </div>
            ))}
            {m.pending ? <div style={{ marginTop: 6, fontSize: "var(--type-body-sm-size)" }}><Chip cls="warn" icon="clock">Pending</Chip> {m.pending.requestedBy} asked to add {label(m.pending.duty)}; another admin decides (Requests).</div> : null}
          </li>
        ))}
      </ul>
      {info.tier === "regulated" ? (
        <section aria-labelledby="toxic-h" className="card" style={{ padding: 12 }}>
          <h3 id="toxic-h" style={{ margin: "0 0 6px" }}>Duties one person cannot hold together</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>{info.toxic.map((t) => <li key={t.a + t.b}><strong>{label(t.a)}</strong> and <strong>{label(t.b)}</strong>: {t.why}.</li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}

export function AddDuty({ info, m, close }: { info: svc.DutiesInfo; m: svc.MemberDuties; close: () => void }) {
  const L = useLayer();
  const options = info.duties.filter((x) => x.extra && !m.effective.includes(x.id)).map((x) => {
    const why = dutyChangeBlock({ self: false, role: m.role, duty: x.id, on: true, stored: m.extra, tier: info.tier, pending: false });
    return { value: x.id, label: x.label + (x.privileged ? " (needs a second admin)" : "") + (idle(m, x.id) ? " (recorded only)" : ""), disabled: why ?? undefined };
  });
  const first = options.find((o) => !o.disabled)?.value ?? "";
  const [duty, setDuty] = useState(first); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const def = info.duties.find((x) => x.id === duty);
  const go = async () => {
    if (busy || !duty) return;
    if (def?.privileged && reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true);
    try {
      const r = await svc.changeDuty(m.id, duty, true, reason.trim()); close(); bumpData();
      L.toast(r.pending ? `Request sent: another admin approves giving ${m.name} ${label(duty)} (Requests)` : `${m.name} now holds ${label(duty)}${r.warning ? `. ${r.warning}` : ""}`);
    } catch (e) { setErr(apiMessage(e, "Could not add the duty")); setBusy(false); }
  };
  if (!first) return <><p>{m.name} cannot take any other duty: their role holds none, or each one is held already or not allowed with their duties.</p><LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button></LayerFoot></>;
  return (
    <>
      <div className="field"><label htmlFor="duty-pick">Duty</label>
        <Listbox id="duty-pick" label="Duty" value={duty} onChange={(x) => { setDuty(x as Duty); setErr(""); }} describedBy={`duty-help duty-err${idle(m, duty) ? " duty-idle" : ""}`} options={options} /></div>
      <p className="field help" id="duty-help">{def?.help}</p>
      {idle(m, duty) ? <p className="banner info" role="note" id="duty-idle"><Icon name="alert" /><span><strong>{RECORDED_ONLY}.</strong> {RECORDED_ONLY_HELP}</span></p> : null}
      <div className="field"><label htmlFor="duty-reason">Reason{def?.privileged ? ` (at least ${REASON_MIN} characters)` : " (optional)"}</label>
        <textarea className="input" id="duty-reason" rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="duty-help duty-err" /></div>
      <p className="field help errmsg" id="duty-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !duty} onClick={go}>{def?.privileged ? "Request" : "Add duty"}</button>
      </LayerFoot>
    </>
  );
}
