import { BusyButton, FormMessage, SelectList, Icon } from "@/components/ui";
/* Short vendor dialogs: add certificate, flag finding, change tier. The record is a page (VendorDetail); add, reassess and waiver are form pages (VendorForms). */
import { useState } from "react";
import { API_ON } from "@/lib/rbac";
import { LayerFoot, useLayer } from "@/components/shell/LayerProvider";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { bumpData } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { FINDING_SEVS, VENDOR_TIERS, tierCadence, vFind } from "@/features/vendors/lib/vendors";
import { presetText } from "@/lib/vendorPolicy";
import { vendorGateRenewalNeeded, vendorGateStands } from "@/lib/rulesWs";
import { vendorRules } from "@/services/vendorSettings";
import * as svc from "@/features/vendors/services/vendors";
import { attempt } from "@/components/kit/sodKit";
import { reasonBlock } from "@/lib/rules";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
export const errP = (id: string, on: boolean, text: string) => <p className="field help errmsg" id={id} role="alert" style={{ display: on ? "flex" : "none" }}><Icon name="alert" /><span>{text}</span></p>;
export const grid = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 };
const NotFound = () => <p className="field help">Vendor not found.</p>;
const Foot = ({ L, label, onSave }: { L: LayerApi; label: string; onSave: () => unknown }) => (
  <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><BusyButton onClick={onSave}>{label}</BusyButton></LayerFoot>
);
/** Service call: validation refusals show the inline line (`onInvalid(msg)`) or a toast; rule violations (SodError) their message; other exceptions a generic toast (ASVS 7.4.1). */
function useAct() {
  const L = useLayer();
  return (p: () => Promise<svc.Res<any>>, ok: (r: any) => void, onInvalid: (msg: string) => void) => attempt(L, async () => {
    const r = await p();
    if (!r.ok) { if (/required|between 0 and 100|at least 10|within 12 months/.test(r.msg)) onInvalid(r.msg); else L.toast(r.msg, false); return; }
    ok(r);
  });
}

function CertForm({ id }: { id: string }) {
  const L = useLayer(); const act = useAct();
  const [type, setType] = useState(""); const [exp, setExp] = useState(""); const [err, setErr] = useState(false);
  const save = () => act(() => svc.addCert(id, { type, expires: exp }), (r) => { wsLog("vendor.cert.added", r.type + " for " + r.name, "Vendor"); L.closeLayer(); L.toast("Certificate added"); bumpData(); }, () => setErr(true));
  return (
    <>
      <div>
        <div className="field"><label htmlFor="vc-type">Type <Req /></label><input className="input" id="vc-type" data-focus maxLength={120} placeholder="e.g. SOC 2 Type II" value={type} onChange={(e) => setType(e.target.value)} aria-invalid={err} aria-describedby={err ? "vc-err" : undefined} />{errP("vc-err", err, "Type is required.")}</div>
        {API_ON ? <div className="field"><label htmlFor="vc-exp">Expires <Req /></label><input className="input" type="date" id="vc-exp" value={exp} onChange={(e) => setExp(e.target.value)} /></div>
          : <div className="field"><label htmlFor="vc-exp">Expires</label><input className="input" id="vc-exp" maxLength={40} placeholder="e.g. 30 Jun 2027" value={exp} onChange={(e) => setExp(e.target.value)} /></div>}
      </div>
      <Foot L={L} label="Add" onSave={save} />
    </>
  );
}
export const openAddCert = (L: LayerApi, id: string) => L.openModal("Add certificate", () => <CertForm id={id} />);

function FindingForm({ id }: { id: string }) {
  const L = useLayer(); const act = useAct();
  const [title, setTitle] = useState(""); const [sev, setSev] = useState("Medium"); const [err, setErr] = useState(false);
  const save = () => act(() => svc.addFinding(id, { title, sev }), (r) => { wsLog("vendor.finding.flagged", r.title + " (" + r.name + ")", "Vendor"); L.closeLayer(); L.toast("Finding flagged"); bumpData(); }, () => { setErr(true); document.getElementById("vff-title")?.focus(); });
  return (
    <>
      <div>
        <div className="field"><label htmlFor="vff-title">Finding <Req /></label><input className="input" id="vff-title" data-focus maxLength={300} placeholder="e.g. Incident response SLA not evidenced" value={title} onChange={(e) => { setTitle(e.target.value); setErr(false); }} aria-invalid={err} aria-describedby={err ? "vff-err" : undefined} />{err ? <FormMessage id="vff-err">Finding description is required.</FormMessage> : null}</div>
        <div className="field"><label htmlFor="vff-sev">Severity</label><SelectList className="select" id="vff-sev" value={sev} onChange={(e) => setSev(e.target.value)}>{FINDING_SEVS.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
      </div>
      <Foot L={L} label="Flag" onSave={save} />
    </>
  );
}
export const openAddFinding = (L: LayerApi, id: string) => L.openModal("Flag finding", () => <FindingForm id={id} />);

/** GAP-049: an admin or owner changes whether the vendor processes customer data, with a reason; audited. */
function DataForm({ id }: { id: string }) {
  const L = useLayer(); const act = useAct(); const v = vFind(id);
  const to = !(v?.data === true);
  const [why, setWhy] = useState(""); const [err, setErr] = useState("");
  if (!v) return <NotFound />;
  const listed = vendorGateStands(v) ? (to ? " The vendor is in use, so it will be listed as a sub-processor on your public Trust Center." : " It will no longer be listed as a sub-processor on your public Trust Center.") : "";
  const invalid = (m: string) => { setErr(m); document.getElementById("vd-why")?.focus(); };
  // the reason is checked here first, so a short one shows on the field without a refused request (the server checks it again)
  const save = () => { const short = reasonBlock(why); return short ? invalid(short) : act(() => svc.setProcessesData(id, to, why), () => { L.closeLayer(); L.toast(to ? "Recorded as processing customer data" : "Recorded as not processing customer data"); bumpData(); }, invalid); };
  return (
    <>
      <div>
        <p style={{ margin: "0 0 10px" }}><strong>{v.name}</strong> is recorded as {v.data === true ? "processing" : "not processing"} customer or personal data. Record that it {to ? "does" : "does not"}.{listed}</p>
        <div className="field"><label htmlFor="vd-why">Reason <Req /></label><textarea className="input" id="vd-why" data-focus rows={3} maxLength={300} placeholder={to ? "e.g. The new contract adds hosting of customer files" : "e.g. The integration was removed; it no longer receives customer data"} value={why} onChange={(e) => { setWhy(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "vd-err" : "vd-help"} />{err ? <FormMessage id="vd-err">{err}</FormMessage> : <p className="field help" id="vd-help">At least 10 characters. The change and the reason are recorded in the audit log.</p>}</div>
      </div>
      <Foot L={L} label={to ? "Record: processes customer data" : "Record: does not process customer data"} onSave={save} />
    </>
  );
}
export const openChangeData = (L: LayerApi, id: string) => L.openModal("Customer data", () => <DataForm id={id} />);

function TierForm({ id }: { id: string }) {
  const L = useLayer(); const act = useAct(); const v = vFind(id);
  const [t, setT] = useState(String(v?.tier ?? VENDOR_TIERS[0]));
  if (!v) return <NotFound />;
  const save = () => act(() => svc.changeTier(id, t), (r) => {
    if (r.changed) { wsLog("vendor.tier.change_requested", r.name + ": " + r.from + " → " + r.to, "Vendor"); L.toast("Tier change requested; a different admin or owner must approve it"); }
    L.closeLayer(); bumpData();
  }, () => undefined);
  return (
    <>
      <div>
        <p style={{ margin: "0 0 10px" }}><strong>{v.name}</strong> is {v.tier ? `in the ${v.tier} tier` : "not tiered yet"}.</p>
        <div className="field"><label htmlFor="vt-tier">Tier</label><SelectList className="select" id="vt-tier" data-focus value={VENDOR_TIERS.includes(t) ? t : VENDOR_TIERS[0]} onChange={(e) => setT(e.target.value)}>{VENDOR_TIERS.map((x) => <option key={x}>{x}</option>)}</SelectList></div>
        <p className="field help">Tier drives the reassessment cadence ({tierCadence(VENDOR_TIERS.includes(t) ? t : VENDOR_TIERS[0]).toLowerCase()}) and the questionnaire ({presetText(t)}). A tier change is applied only after a different admin or owner approves it. A questionnaire already sent keeps its questions.</p>
        {vendorGateRenewalNeeded(v.gate, String(v.tier), t) ? <p className="field help">Raising this vendor to Critical reopens its approved gate: {vendorRules.get().criticalPeople} people must approve it again. {v.status === "Active" ? "The vendor stays in use meanwhile, marked as awaiting approval." : "The vendor is marked as awaiting approval meanwhile; its status does not change."}</p> : null}
      </div>
      <Foot L={L} label="Request tier change" onSave={save} />
    </>
  );
}
export function openChangeTier(L: LayerApi, id: string) { const v = vFind(id); L.openModal(v ? "Change tier" : "Vendor", () => <TierForm id={id} />); }
