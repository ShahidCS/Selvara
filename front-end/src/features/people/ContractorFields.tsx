/* BP-017: the details kept about a contractor, the same fields when one is added and when a record without them is completed. */
import { useState } from "react";
import { Icon, Listbox } from "@/components/ui";
import { useLayer, LayerFoot } from "@/hooks/useLayer";
import { canSponsor, contractorBlock, type ContractorDetails, type ContractorField } from "@/lib/contractors";
import { DATA } from "@/lib/data";
import { API_ON } from "@/lib/rbac";
import { sodMessage } from "@/lib/approvalFlow";
import { bumpData } from "@/lib/store";
import * as svc from "@/services/people";
import { wsMeta } from "@/services/ws";

export const NO_DETAILS: ContractorDetails = { email: "", company: "", vendorId: "", sponsorId: "", endDate: "" };
export type DetailError = { field: ContractorField | null; msg: string } | null;
const INPUT: Record<ContractorField, string> = { email: "pc-email", company: "pc-company", sponsorId: "pc-sponsor", endDate: "pc-end" };
export const today = () => new Date().toISOString().slice(0, 10);
/** Checks the fields and moves the focus to the first one to correct. */
export function checkDetails(v: ContractorDetails): DetailError {
  const e = contractorBlock(v, today()); if (e) document.getElementById(INPUT[e.field])?.focus();
  return e;
}
const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;

export function ContractorFields({ v, set, err }: { v: ContractorDetails; set: (p: Partial<ContractorDetails>) => void; err: DetailError }) {
  const people: { id: string; name: string }[] = API_ON ? wsMeta.get().members.filter((m) => canSponsor(m.role)) : svc.demoSponsors();
  const vendors: { id?: string; name: string }[] = DATA.vendors.filter((x: { id?: string }) => x.id);
  const bad = (f: ContractorField) => (err?.field === f ? { "aria-invalid": true as const, "aria-describedby": "pc-derr" } : {});
  const msg = (f: ContractorField) => (err?.field === f ? <p className="errmsg" id="pc-derr" role="alert" style={{ margin: "4px 0 0" }}><Icon name="alert" /><span>{err.msg}</span></p> : null);
  return (
    <>
      <div className="field"><label htmlFor="pc-email">Work email <Req /></label><input className="input" id="pc-email" type="email" maxLength={254} placeholder="name@company.example" value={v.email} onChange={(e) => set({ email: e.target.value })} {...bad("email")} />{msg("email")}</div>
      <p className="field help">They do not sign in to Selvara. After they leave, your connected directories are checked for an account with this address.</p>
      {vendors.length ? <div className="field"><label htmlFor="pc-vendor">Vendor</label>
        <Listbox id="pc-vendor" label="Vendor" value={v.vendorId ?? ""} onChange={(id) => set({ vendorId: id, company: id ? vendors.find((x) => x.id === id)?.name ?? "" : "" })} options={[{ value: "", label: "Not in the vendor register" }, ...vendors.map((x) => ({ value: String(x.id), label: x.name }))]} /></div> : null}
      <div className="field"><label htmlFor="pc-company">Company <Req /></label><input className="input" id="pc-company" maxLength={120} placeholder="e.g. Northwind Consulting" disabled={!!v.vendorId} value={v.company} onChange={(e) => set({ company: e.target.value })} {...bad("company")} />{msg("company")}</div>
      <div className="field"><label htmlFor="pc-sponsor">Sponsor <Req /></label>
        <Listbox id="pc-sponsor" label="Sponsor" value={v.sponsorId} onChange={(id) => set({ sponsorId: id })} invalid={err?.field === "sponsorId"} describedBy={err?.field === "sponsorId" ? "pc-derr" : undefined} options={[{ value: "", label: "Choose a member" }, ...people.map((p) => ({ value: p.id, label: p.name }))]} />{msg("sponsorId")}</div>
      <div className="field"><label htmlFor="pc-end">End date <Req /></label><input className="input" id="pc-end" type="date" min={today()} value={v.endDate} onChange={(e) => set({ endDate: e.target.value })} {...bad("endDate")} />{msg("endDate")}</div>
      <p className="field help">The sponsor is told 14 days before and on the day. Nobody is removed automatically.</p>
    </>
  );
}

/** Completes or changes the details of a contractor already on record. */
export function ContractorDetailsForm({ id, start, close }: { id: string; start: Partial<ContractorDetails>; close: () => void }) {
  const L = useLayer();
  const [v, setV] = useState<ContractorDetails>({ ...NO_DETAILS, ...Object.fromEntries(Object.entries(start).filter(([, x]) => x)) }); const [err, setErr] = useState<DetailError>(null); const [busy, setBusy] = useState(false);
  const save = async () => {
    const e = checkDetails(v); setErr(e); if (e || busy) return; setBusy(true);
    try { await svc.saveContractorDetails(id, v); close(); L.toast("Contractor details saved"); bumpData(); }
    catch (x) { setErr({ field: null, msg: sodMessage(x, "Could not save the details") }); setBusy(false); }
  };
  return (
    <>
      <div><ContractorFields v={v} set={(p) => { setV((s) => ({ ...s, ...p })); setErr(null); }} err={err} />
        {err && !err.field ? <p className="field help errmsg" role="alert"><Icon name="alert" /><span>{err.msg}</span></p> : null}</div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={save}>Save details</button></LayerFoot>
    </>
  );
}
