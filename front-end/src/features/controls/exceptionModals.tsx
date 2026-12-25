import { Icon, SelectList } from "@/components/ui";
import { useState, type ReactNode } from "react";
import { LayerFoot } from "@/components/shell/LayerProvider";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { clampText } from "@/lib/security";
import { uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/controls/services/controls";
import { DATA } from "@/lib/data";

export const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
export const Err = ({ t }: { t: string }) => <p className="field help errmsg" role="alert" style={{ display: t ? "flex" : "none" }}><Icon name="alert" /><span>{t}</span></p>;

function ReasonForm({ L, label, confirm, intro, run, done }: { L: LayerApi; label: string; confirm: string; intro?: ReactNode; run: (r: string) => Promise<string>; done: () => void }) {
  const [reason, setReason] = useState(""); const [err, setErr] = useState("");
  const submit = async () => {
    if (clampText(reason, 500).length < 10) { setErr("Give a reason of at least 10 characters."); return; }
    try { const m = await run(clampText(reason, 500)); L.closeLayer(); L.toast(m); done(); } catch (e) { L.toast(uiMessage(e), false); }
  };
  return (
    <>
      <div>{intro ? <p style={{ margin: "0 0 10px" }}>{intro}</p> : null}<div className="field"><label htmlFor="cx-r">{label} <Req /></label><textarea className="input" id="cx-r" data-focus rows={3} maxLength={500} style={{ resize: "vertical" }} value={reason} onChange={(e) => setReason(e.target.value)} /></div><Err t={err} /></div>
      <LayerFoot><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><button className="btn btn-primary" onClick={submit}>{confirm}</button></LayerFoot>
    </>
  );
}
/** `intro` is the first line of the dialog: which record the decision is about (the title is only the action). */
export const openReasonModal = (L: LayerApi, title: string, label: string, confirm: string, run: (r: string) => Promise<string>, done: () => void, intro?: ReactNode) =>
  L.openModal(title, <ReasonForm L={L} label={label} confirm={confirm} intro={intro} run={run} done={done} />);

/** Manual status change (only for controls without automated tests). */
function StatusForm({ L, id, done }: { L: LayerApi; id: string; done: () => void }) {
  const c = DATA.controls.find((x) => x.id === id);
  const [status, setStatus] = useState(c ? c.status : "Needs evidence"); const [reason, setReason] = useState(""); const [err, setErr] = useState("");
  // GAP-091: Pass needs evidence linked to the control and accepted by someone other than its owner (the server checks the same)
  const passWhy = c ? svc.whyCannotSetStatusTo(c, status) : null; const backing = c && status === "Pass" ? svc.newPassEvidence(c) : [];
  const submit = async () => {
    if (passWhy) { setErr(passWhy); return; }
    if (clampText(reason, 500).length < 10) { setErr("Give a reason of at least 10 characters."); return; }
    try { await svc.setControlStatus(id, status, clampText(reason, 500)); L.closeLayer(); L.toast("Status updated"); done(); } catch (e) { L.toast(uiMessage(e), false); }
  };
  return (
    <>
      <div>
        {c ? <p style={{ margin: "0 0 10px" }}>For <strong>{c.title}</strong> ({c.id}).</p> : null}
        <div className="field"><label htmlFor="cs-st">Status</label><SelectList className="select" id="cs-st" data-focus value={status} onChange={(e) => { setStatus(e.target.value); setErr(""); }} aria-describedby="cs-pass">{svc.CONTROL_STATUSES.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
        {passWhy ? <p className="field help" id="cs-pass" role="note"><Icon name="alert" /> {passWhy}</p>
          : backing.length ? <p className="field help" id="cs-pass" role="note"><Icon name="check" /> Supported by {backing.map((e) => `${e.id} (accepted by ${e.review.by})`).join(", ")}.</p> : null}
        <div className="field"><label htmlFor="cs-r">Reason <Req /></label><textarea className="input" id="cs-r" rows={2} maxLength={500} style={{ resize: "vertical" }} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <Err t={err} />
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><button className="btn btn-primary" disabled={!!passWhy} onClick={submit}>Save status</button></LayerFoot>
    </>
  );
}
export const openStatusModal = (L: LayerApi, id: string, done: () => void) => L.openModal("Change status", <StatusForm L={L} id={id} done={done} />);
