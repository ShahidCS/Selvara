import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, Segmented, Skeleton, StatusChip, IconAction } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { CADENCE_DEFAULTS, CADENCE_MAX, CADENCE_MIN, CRITICAL_PEOPLE, VENDOR_TIER_LIST, cadenceChanges, cadenceInput, othersText, peopleText, presetText, type VendorTier } from "@/lib/vendorPolicy";
import { REASON_MIN } from "@/lib/rules";
import { useData } from "@/lib/store";
import * as svc from "@/services/vendorSettings";
import { WhileClosing } from "@/components/kit/ClosingBanner";
import { CompanyQuestions } from "./CompanyQuestions";

/* Owner decisions of 2026-12-06, in Team & Rules (company admins): the reassessment cadence by vendor tier, and how many people a Critical
   vendor's onboarding takes. A cadence change applies at once. Raising the number of people applies at once; lowering it waits for a second
   company admin's approval, never the requester's. Every change is recorded in the audit log. The server decides every change
   (server/ws/vendorSettings.ts); the demonstration applies the same rules (services/vendorSettings.ts). */
export function VendorRules({ manage }: { manage: boolean }) {
  const v = useData(); const L = useLayer();
  const [cur, setCur] = useState<svc.VendorRulesView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.getVendorRules().then((x) => { if (on) { setCur(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the vendor rules")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!cur) return <Skeleton />;
  const lowering = cur.requests.some((r) => r.status === "Pending");
  const rows = VENDOR_TIER_LIST.map((t) => ({ tier: t, months: cur.cadence[t], def: CADENCE_DEFAULTS[t] }));
  return (
    <div data-testid="vendor-rules">
      <div className="sectitle" style={{ marginTop: 0 }}>Reassessment cadence</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>How often each vendor tier is reassessed, in whole months from {CADENCE_MIN} to {CADENCE_MAX}. A higher tier is never reviewed less often than a lower one. A change applies to the next review dates set from then on (a vendor added, reassessed or moved to another tier); dates already set stay. Every change is recorded in the audit log.</p>
      <DataTable<(typeof rows)[number]> id="vendor-cadence" label="Reassessment cadence by tier" rows={rows} rowKey={(r) => r.tier} columns={[
        { key: "tier", header: "Tier", width: 116, grow: false, locked: true, value: (r) => r.tier, render: (r) => <span className="strong">{r.tier}</span> },
        { key: "months", header: "Every", width: 116, value: (r) => r.months, render: (r) => `${r.months} months` },
        { key: "def", header: "Default", width: 116, grow: false, value: (r) => r.def, render: (r) => `${r.def} months` },
        { key: "q", header: "Questionnaire", grow: true, value: (r) => presetText(r.tier), render: (r) => presetText(r.tier) },
      ]} />
      {manage ? <WhileClosing><div style={{ marginTop: 8 }}><IconAction icon="edit" label="Change cadence" sm onClick={() => L.openModal("Reassessment cadence", (close) => <EditCadence cur={cur.cadence} close={close} />)} /></div></WhileClosing> : null}

      <div className="sectitle" style={{ marginTop: 20 }}>Critical vendor onboarding</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>How many people a Critical vendor&apos;s onboarding takes: the admin or owner who starts the approval, then other admins or owners, each a different person and never the person who requested or added the vendor. From {CRITICAL_PEOPLE.min} to {CRITICAL_PEOPLE.max}; the default is {CRITICAL_PEOPLE.default}. Raising it applies at once. Lowering it needs a second company admin&apos;s approval. A request already open keeps the number it started with.</p>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }} data-testid="critical-people">
        <span className="strong">{cur.criticalPeople} people</span><span className="field help" style={{ margin: 0 }}>({peopleText(cur.criticalPeople)})</span>
        {cur.criticalPeople < CRITICAL_PEOPLE.default ? <Chip cls="warn" icon="alert">Below the default</Chip> : <Chip cls="ok" icon="check">Default or stricter</Chip>}
        {lowering ? <Chip cls="warn" icon="clock">Lowering waits for approval</Chip> : null}
        {manage ? <WhileClosing><button type="button" className="btn btn-secondary sm" onClick={() => L.openModal("Critical vendor onboarding", (close) => <EditPeople cur={cur.criticalPeople} close={close} />)}><Icon name="edit" />Change</button></WhileClosing> : null}
      </div>

      <div className="sectitle" style={{ marginTop: 20 }}>Requests for a second company admin</div>
      {cur.requests.length ? (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 8 }}>
          {cur.requests.map((r) => (
            <li key={r.id} className="card" style={{ boxShadow: "none", padding: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: "1 1 260px" }}><strong>{r.title}</strong><span className="field help" style={{ display: "block", margin: 0 }}>Requested by {r.requestedBy} on {utcMin(r.createdAt)}</span></span>
              {r.status === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <StatusChip s={r.status} />}
              {r.status === "Pending" && manage ? <WhileClosing>{r.mine
                ? <button type="button" className="btn btn-ghost sm" aria-label={`Withdraw: ${r.title}`} onClick={async () => { try { await svc.decideVendorRulesRequest(r.id, "withdraw"); L.toast("Request withdrawn"); } catch (e) { L.toast(apiMessage(e, "Could not withdraw the request"), false); } }}><Icon name="x" />Withdraw</button>
                : r.block ? <span className="field help" style={{ margin: 0 }}>{r.block}</span>
                : <span className="btngrp">
                    <button type="button" className="btn btn-secondary sm" aria-label={`Approve: ${r.title}`} onClick={() => L.openModal("Approve request", (close) => <Decide r={r} decision="approve" close={close} />)}><Icon name="check" />Approve</button>
                    <button type="button" className="btn btn-ghost sm" aria-label={`Reject: ${r.title}`} onClick={() => L.openModal("Reject request", (close) => <Decide r={r} decision="reject" close={close} />)}><Icon name="x" />Reject</button>
                  </span>}</WhileClosing> : null}
            </li>
          ))}
        </ul>
      ) : <p className="field help" style={{ margin: 0 }}>No requests yet. A request to lower the number of people a Critical vendor&apos;s onboarding takes appears here for a second company admin.</p>}
      {manage ? <CompanyQuestions /> : null}
    </div>
  );
}

function EditCadence({ cur, close }: { cur: Record<VendorTier, number>; close: () => void }) {
  const L = useLayer();
  const [val, setVal] = useState<Record<string, string>>(() => Object.fromEntries(VENDOR_TIER_LIST.map((t) => [t, String(cur[t])])));
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    const want = cadenceInput(val); if ("error" in want) { setErr(want.error); return; } // the same rule as the server, before the request
    if (!cadenceChanges(cur, want.cadence).length) { setErr("Nothing changed."); return; }
    setBusy(true);
    try { await svc.setVendorCadence(want.cadence); close(); L.toast(`Reassessment cadence changed: ${cadenceChanges(cur, want.cadence).join(", ")}`); }
    catch (e) { setErr(apiMessage(e, "Could not change the cadence")); setBusy(false); }
  };
  return (
    <div>
      <p className="field help" style={{ marginTop: 0 }}>Whole months from {CADENCE_MIN} to {CADENCE_MAX}. A higher tier is never reviewed less often than a lower one.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10 }}>
        {VENDOR_TIER_LIST.map((t, i) => (
          <div className="field" key={t}><label htmlFor={`vc-${t}`}>{t} (months)</label>
            <input className="input" id={`vc-${t}`} data-focus={i === 0 ? true : undefined} inputMode="numeric" type="number" min={CADENCE_MIN} max={CADENCE_MAX} step={1} value={val[t]} onChange={(e) => { setVal({ ...val, [t]: e.target.value }); setErr(""); }} />
            <span className="field help">Default {CADENCE_DEFAULTS[t]}</span></div>
        ))}
      </div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>Save</button>
      </LayerFoot>
    </div>
  );
}

const PEOPLE = Array.from({ length: CRITICAL_PEOPLE.max - CRITICAL_PEOPLE.min + 1 }, (_, i) => String(CRITICAL_PEOPLE.min + i));
function EditPeople({ cur, close }: { cur: number; close: () => void }) {
  const L = useLayer();
  const [n, setN] = useState(String(cur)); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const want = Number(n); const lower = want < cur;
  const save = async () => {
    if (busy) return;
    if (want === cur) { setErr("Nothing changed."); return; }
    if (lower && reason.trim().length < REASON_MIN) { setErr(`Lowering needs a reason of at least ${REASON_MIN} characters (a second company admin reads it).`); return; }
    setBusy(true);
    try {
      const out = await svc.setCriticalPeople(want, reason.trim()); close();
      L.toast(out.pending ? "Sent for approval: a second company admin decides" : `A Critical vendor's onboarding now takes ${want} people`);
    } catch (e) { setErr(apiMessage(e, "Could not change the number of people")); setBusy(false); }
  };
  return (
    <div>
      <p className="field help" style={{ marginTop: 0 }}>Now: {cur} people ({peopleText(cur)}).</p>
      <Segmented<string> label="People a Critical vendor's onboarding takes" value={n} onChange={(x) => { setN(x); setErr(""); }} options={PEOPLE.map((x) => ({ value: x, label: x, text: `${x} people` }))} />
      <p className="field help" style={{ margin: "8px 0 0" }}>{want === cur ? "No change." : `${want} people: ${peopleText(want)}. ${lower ? `Lowering waits for a second company admin's approval; until then each new request needs ${othersText(cur)}.` : "Applies at once to new requests."} A request already open keeps the number it started with.`}</p>
      {lower ? <div className="field"><label htmlFor="vp-reason">Why lower it? (at least {REASON_MIN} characters)</label><textarea className="input" id="vp-reason" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div> : null}
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{lower ? "Ask for approval" : "Save"}</button>
      </LayerFoot>
    </div>
  );
}

function Decide({ r, decision, close }: { r: svc.VendorRulesRequest; decision: "approve" | "reject"; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true);
    try { await svc.decideVendorRulesRequest(r.id, decision, reason.trim()); close(); L.toast(decision === "approve" ? `Approved: a Critical vendor's onboarding now takes ${r.to} people` : "Request rejected"); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 6px" }}><strong>{r.title}</strong></p>
      <p className="field help" style={{ marginTop: 0 }}>Requested by {r.requestedBy} on {utcMin(r.createdAt)}. A request already open keeps the number it started with.</p>
      <div className="field"><label htmlFor="vd-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="vd-reason" data-focus rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className={`btn ${decision === "approve" ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{decision === "approve" ? "Approve" : "Reject"}</button>
      </LayerFoot>
    </div>
  );
}
