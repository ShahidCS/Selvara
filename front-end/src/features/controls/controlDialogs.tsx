import { useState } from "react";
import { DATA, FRAMEWORK_REQS, FW_SHORT } from "@/lib/data";
import { bumpData } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { getActor } from "@/lib/sod";
import { saveDocument } from "@/components/kit/TableExport";
import { BusyButton, Icon, StatusChip, SelectList } from "@/components/ui";
import { askReason } from "@/components/kit/ReasonDialog";
import { codeTitle } from "./MappingViews";
import type { LayerApi } from "@/components/shell/LayerProvider";
import * as svc from "@/features/controls/services/controls";
import { uiMessage } from "@/lib/grcSod";
import { FormHandle, newForm, val, useErrFlag, REQ } from "./modalForm";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const testChip = (r: string) => <StatusChip s={r === "Pass" ? "Pass" : r === "Fail" ? "Fail" : "Needs evidence"} />;

export async function ctrlJira(L: LayerApi, id: string) {
  try {
    const { key } = await svc.createTicket(id);
    wsLog("control.jira.created", key + " for " + id, "Control");
    L.toast("Created Tasklane ticket " + key + " (demo)");
  } catch (e) { L.toast(uiMessage(e), false); }
}
export const ctrlWorkpaper = (L: LayerApi, id: string) => saveDocument(L, "control.workpaper.exported", (token) => svc.exportWorkpaper(id, token), "Workpaper exported");

/* ---------------- attestation modal ---------------- */
function AttestBody({ h, c }: { h: FormHandle; c: any }) {
  const err = useErrFlag(h);
  return (
    <>
      <p style={{ margin: "0 0 6px" }}>For <strong>{c.title}</strong> ({c.id}).</p>
      <p style={{ margin: "0 0 8px" }}>The control owner confirms this control is designed appropriately and operating as intended for the current period.</p>
      <div className="field"><label htmlFor="ca-by">Attested by</label><input className="input" id="ca-by" value={getActor().name} readOnly /><p className="field help">Only the control owner ({c.owner}) can attest; the name is set from your sign-in.</p></div>
      <div className="field"><label htmlFor="ca-note">Statement {REQ}</label><textarea className="input" id="ca-note" rows={2} maxLength={500} style={{ resize: "vertical" }} placeholder="e.g. Reviewed configuration and evidence; control operating effectively" ref={h.ref("note")} aria-invalid={err} aria-describedby={err ? "ca-err" : undefined} />
        <p className="field help" id="ca-err" role={err ? "alert" : undefined} style={{ color: "var(--bad-ink)", display: err ? "block" : "none", margin: 0 }}>A statement is required.</p></div>
    </>
  );
}
export function openAttestModal(L: LayerApi, id: string) {
  const c = DATA.controls.find((x) => x.id === id)!;
  const h = newForm();
  const submit = async () => {
    const note = val(h, "note").trim();
    if (!note) { h.showErr?.(); h.els.note?.focus(); return; }
    try {
      await svc.attestControl(id, note);
      L.closeLayer(); L.toast("Attestation recorded"); bumpData();
    } catch (e) { L.toast(uiMessage(e), false); }
  };
  L.openModal("Record attestation", <AttestBody h={h} c={c} />,
    <><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><BusyButton onClick={submit}>Attest</BusyButton></>);
}

/* ---------------- add-mapping modal ---------------- */
function MappingBody({ h, c }: { h: FormHandle; c: any }) {
  const err = useErrFlag(h);
  // G1: the shared listbox; the form handle still reads the value from a field it registered (a hidden input holding the choice)
  const [fw, setFw] = useState(DATA.frameworks[0]?.id ?? ""); const [ref, setRef] = useState("");
  const code = ref.trim(); const unknown = !!code && !codeTitle(fw, code); // the server keeps an unknown code too; it is only marked and never counts towards readiness
  return (
    <>
      {c ? <p style={{ margin: "0 0 10px" }}>For <strong>{c.title}</strong> ({c.id}).</p> : null}
      <div className="grid2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div className="field"><label htmlFor="cm-fw">Framework</label><SelectList id="cm-fw" value={fw} onChange={(e) => setFw(e.target.value)}>{DATA.frameworks.map((f) => <option key={f.id} value={f.id}>{FW_SHORT[f.id] || f.id}</option>)}</SelectList><input type="hidden" ref={h.ref("fw")} value={fw} readOnly /></div>
        <div className="field"><label htmlFor="cm-ref">Requirement code {REQ}</label><input className="input" id="cm-ref" placeholder="e.g. A.8.9" list="cm-codes" maxLength={40} autoComplete="off" value={ref} onChange={(e) => setRef(e.target.value)} ref={h.ref("ref")} aria-invalid={err} aria-describedby={err ? "cm-err" : "cm-known"} />
          <datalist id="cm-codes">{(FRAMEWORK_REQS[fw]?.r ?? []).map((r) => <option key={r[0]} value={r[0]}>{r[1]}</option>)}</datalist>
          <p className="field help" id="cm-known" role="status" style={{ margin: 0, color: unknown ? "var(--warn-ink)" : undefined }}>{unknown ? <><Icon name="alert" /> {FW_SHORT[fw] || fw} has no requirement {code}. Check the code, or add it anyway: it is marked Unresolved and does not count towards readiness.</> : codeTitle(fw, code) ?? "Start typing to see this framework's codes."}</p>
          <p className="field help" id="cm-err" role={err ? "alert" : undefined} style={{ color: "var(--bad-ink)", display: err ? "block" : "none", margin: 0 }}>Requirement code is required.</p></div>
      </div>
    </>
  );
}
/** Takes one mapped code off a control, after a confirmation that names it. */
export function openUnmap(L: LayerApi, id: string, fw: string, ref: string) {
  askReason(L, { title: "Remove mapping?", label: "", confirm: "Remove mapping", danger: true, focusCancel: true,
    intro: <><strong>{FW_SHORT[fw] || fw} {ref}</strong> is taken off control <strong>{id}</strong>. The audit log records it. You can add it again.</>,
    run: async () => { await svc.removeMapping(id, fw, ref); return "Mapping removed"; } });
}
export function openMappingModal(L: LayerApi, id: string) {
  const c = DATA.controls.find((x) => x.id === id);
  const h = newForm();
  const submit = async () => {
    const ref = val(h, "ref").trim();
    if (!ref) { h.showErr?.(); h.els.ref?.focus(); return; }
    const fw = val(h, "fw");
    try {
      await svc.addMapping(id, fw, ref);
      L.closeLayer(); L.toast("Mapping added"); bumpData();
    } catch (e) { L.toast(uiMessage(e), false); }
  };
  L.openModal("Add mapping", <MappingBody h={h} c={c} />,
    <><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><BusyButton onClick={submit}>Add mapping</BusyButton></>);
}
