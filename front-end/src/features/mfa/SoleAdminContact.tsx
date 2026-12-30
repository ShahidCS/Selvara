import { useState } from "react";
import { SelectList } from "@/components/ui";
import { BILLING_CONTACT_DAYS, CONFIRM_CALLED, CONFIRM_OTHER, CONTACT_KINDS, CONTACT_LABEL, type ConfirmationInput, type ContactKind } from "@/lib/soleAdmin";

/** The billing contact as the server offers it: their name, or why they cannot confirm. */
export interface BillingOffer { billing: { name: string } | null; why: string | null }
/** What the form sends; the server decides whether it is enough (lib/soleAdmin.ts). */
export const useConfirmation = () => useState<ConfirmationInput>({ kind: "signatory", name: "", reference: "", recordDate: "", calledOnRecord: false, notThePerson: false });

/** A company with no other active admin or owner: the contact on record who confirmed the request, in place of the sponsor check. `offer` is null
 *  while it is loading. */
export function SoleAdminContact({ v, set, offer }: { v: ConfirmationInput; set: (v: ConfirmationInput) => void; offer: BillingOffer | null }) {
  const billing = v.kind === "billing"; const noBilling = offer ? offer.why : "Checking the billing contact.";
  const tick = (key: "calledOnRecord" | "notThePerson", label: string) => (
    <label className="listrow" style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer", marginBottom: 6 }}>
      <input type="checkbox" style={{ marginTop: 3 }} checked={v[key] === true} onChange={(e) => set({ ...v, [key]: e.target.checked })} /><span style={{ fontSize: "var(--type-body-sm-size)" }}>{label}</span>
    </label>
  );
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "0 0 14px", minWidth: 0 }}>
      <legend className="sectitle" style={{ padding: 0 }}>Contact who confirmed the request</legend>
      <p className="field help" style={{ margin: "0 0 8px" }}>This company has no other active admin or owner, so a contact on record confirms the request. Call them on a phone number already in Selvara&apos;s records.</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(200px, 100%), 1fr))", gap: 10 }}>
        <div className="field"><label htmlFor="sa-kind">Contact</label>
          <SelectList className="select" id="sa-kind" value={v.kind} onChange={(e) => set({ ...v, kind: e.target.value as ContactKind })}>{CONTACT_KINDS.map((k) => <option key={k} value={k} disabled={k === "billing" && !!noBilling}>{CONTACT_LABEL[k]}</option>)}</SelectList>
          {noBilling ? <span className="help">Billing contact not available. {noBilling}</span> : null}</div>
        {billing ? <div className="field"><span className="help">{offer?.billing?.name ?? ""}, from the billing account. A billing contact changed in the last {BILLING_CONTACT_DAYS} days cannot confirm.</span></div> : <>
          <div className="field"><label htmlFor="sa-name">Contact&apos;s name</label><input className="input" id="sa-name" maxLength={80} autoComplete="off" value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="sa-ref">Record that names them</label><input className="input" id="sa-ref" maxLength={120} placeholder="MSA-2026-0142" autoComplete="off" spellCheck={false} aria-describedby="sa-ref-help" value={v.reference} onChange={(e) => set({ ...v, reference: e.target.value })} /><span className="help" id="sa-ref-help">The agreement or company record. No phone number.</span></div>
          <div className="field"><label htmlFor="sa-date">Date of that record</label><input className="input" id="sa-date" type="date" value={v.recordDate} onChange={(e) => set({ ...v, recordDate: e.target.value })} /><span className="help">Before today.</span></div>
        </>}
      </div>
      <div style={{ marginTop: 8 }}>{tick("calledOnRecord", CONFIRM_CALLED)}{tick("notThePerson", CONFIRM_OTHER)}</div>
    </fieldset>
  );
}
