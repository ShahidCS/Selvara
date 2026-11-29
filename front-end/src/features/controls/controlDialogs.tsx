import { useState } from "react";
import { DATA, FW_SHORT } from "@/lib/data";
import { bumpData } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { getActor } from "@/lib/sod";
import { downloadText } from "@/lib/format";
import { BusyButton, StatusChip, SelectList } from "@/components/ui";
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
export async function ctrlWorkpaper(L: LayerApi, id: string) {
  try {
    const txt = await svc.exportWorkpaper(id);
    downloadText(id + "-workpaper.txt", txt);
    wsLog("control.workpaper.exported", id, "Control");
    L.toast("Workpaper exported");
  } catch (e) { L.toast(uiMessage(e), false); }
}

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
  const [fw, setFw] = useState(DATA.frameworks[0]?.id ?? "");
  return (
    <>
      {c ? <p style={{ margin: "0 0 10px" }}>For <strong>{c.title}</strong> ({c.id}).</p> : null}
      <div className="grid2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div className="field"><label htmlFor="cm-fw">Framework</label><SelectList id="cm-fw" value={fw} onChange={(e) => setFw(e.target.value)}>{DATA.frameworks.map((f) => <option key={f.id} value={f.id}>{FW_SHORT[f.id] || f.id}</option>)}</SelectList><input type="hidden" ref={h.ref("fw")} value={fw} readOnly /></div>
        <div className="field"><label htmlFor="cm-ref">Requirement code {REQ}</label><input className="input" id="cm-ref" placeholder="e.g. A.8.9" ref={h.ref("ref")} aria-invalid={err} aria-describedby={err ? "cm-err" : undefined} />
          <p className="field help" id="cm-err" role={err ? "alert" : undefined} style={{ color: "var(--bad-ink)", display: err ? "block" : "none", margin: 0 }}>Requirement code is required.</p></div>
      </div>
    </>
  );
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
      wsLog("control.mapping.added", id + " → " + FW_SHORT[fw] + " " + ref, "Control");
      L.closeLayer(); L.toast("Mapping added"); bumpData();
    } catch (e) { L.toast(uiMessage(e), false); }
  };
  L.openModal("Add mapping", <MappingBody h={h} c={c} />,
    <><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><BusyButton onClick={submit}>Add mapping</BusyButton></>);
}
