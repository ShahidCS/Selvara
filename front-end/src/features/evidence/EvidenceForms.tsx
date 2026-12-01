import { useEffect, useSyncExternalStore } from "react";
import { Icon, Listbox } from "@/components/ui";
import { getRetention } from "@/services/team";
import { API_ON } from "@/lib/rbac";
import { UploadHint, uploadAccept, uploadProblem, useUploadLimit } from "@/components/kit/UploadHint";
import { wsMeta } from "@/services/ws";
import { keepDemoFile } from "@/lib/demoFiles";
import { useState } from "react";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { bumpData } from "@/lib/store";
import { clampText } from "@/lib/security";
import { uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/evidence/services/evidence";

export const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;

/** Step 1 of deletion (admin + reason). A second, different admin must approve before anything is removed. */
export function DeleteEvidence({ id, close }: { id: string; close: () => void }) {
  const L = useLayer();
  const e = svc.findEvidence(id);
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [category, setCategory] = useState("retention");
  // GAP-090: the company's retention period for control evidence (production: the server's settings; the server checks again either way)
  const [months, setMonths] = useState<number | undefined>(undefined);
  useEffect(() => { if (!API_ON) return; let on = true; getRetention().then((rows) => { const m = rows.find((x) => x.id === "evidence")?.months; if (on && m) setMonths(m); }, () => undefined); return () => { on = false; }; }, []);
  const rule = e ? svc.deleteRetention(e, category, undefined, months) : null;
  const why = e ? svc.whyCannotRequestDelete(e) || rule?.block || null : "Evidence not found.";
  const submit = async () => {
    if (clampText(reason, 500).length < 15) { setErr("Give a reason of at least 15 characters."); return; }
    try { await svc.requestDelete(id, clampText(reason, 500), category); close(); L.toast("Deletion requested; a second admin must approve"); bumpData(); } catch (x) { L.toast(uiMessage(x), false); }
  };
  return (
    <>
      <div>
        <p style={{ margin: "0 0 8px" }}>{e ? <>Request deletion of <strong>{e.name}</strong> ({id}) with its attachments and history. Nothing is deleted until a second admin approves.</> : "Evidence not found."}</p>
        <div className="field"><label htmlFor="ev-del-c">Why delete it</label>
          <Listbox id="ev-del-c" value={category} onChange={(v) => { setCategory(v); setErr(""); }} describedBy="ev-del-rule" options={Object.entries(svc.EVIDENCE_DELETE_REASONS).map(([value, label]) => ({ value, label }))} /></div>
        {why ? <p className="field help" id="ev-del-rule" role="note"><Icon name="alert" /> {why}</p>
          : rule?.exception ? <p className="field help" id="ev-del-rule" role="note"><Icon name="clock" /> This item is kept until {rule.deletableFrom} under the retention period. Because it went in by mistake and you ask within {svc.EVIDENCE_ERROR_DAYS} days of upload, it can be deleted now: a second admin still approves, and the deletion is recorded as uploaded in error.</p>
          : rule ? <p className="field help" id="ev-del-rule" role="note"><Icon name="check" /> The retention period ended on {rule.deletableFrom}.</p> : null}
        <div className="field"><label htmlFor="ev-del-r">Reason <Req /></label><textarea className="input" id="ev-del-r" data-focus rows={3} maxLength={500} style={{ resize: "vertical" }} value={reason} onChange={(x) => setReason(x.target.value)} /></div>
        <p className="field help" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" disabled={!!why} onClick={submit}>Request deletion</button></LayerFoot>
    </>
  );
}

/** Confirms removing one attachment, naming the file: removal is recorded in the evidence history and cannot be undone here. */
export function ConfirmRemoveFile({ file, evidence, close, run }: { file: string; evidence: string; close: () => void; run: () => void }) {
  return (
    <>
      <div><p style={{ margin: 0 }}>Remove <strong>{file}</strong> from {evidence}? The removal is recorded in the audit log. To restore the file you would need to attach it again.</p></div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" data-focus onClick={() => { close(); run(); }}>Remove file</button></LayerFoot>
    </>
  );
}

/** Reviewer decision on a pending deletion (approve = second admin) or on collected evidence (accept / reject). */
export function ReasonModal({ title, label, min, confirm, danger, close, run }: { title?: string; label: string; min: number; confirm: string; danger?: boolean; close: () => void; run: (reason: string) => Promise<string> }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState("");
  const submit = async () => {
    const r = clampText(reason, 500);
    if (r.length < min) { setErr(`${label} must be at least ${min} characters.`); return; }
    try { const m = await run(r); close(); L.toast(m); bumpData(); } catch (x) { L.toast(uiMessage(x), false); }
  };
  return (
    <>
      <div>
        {title ? <p style={{ margin: "0 0 8px" }}>{title}</p> : null}
        <div className="field"><label htmlFor="ev-rs">{label}{min ? <> <Req /></> : null}</label><textarea className="input" id="ev-rs" data-focus rows={3} maxLength={500} style={{ resize: "vertical" }} value={reason} onChange={(x) => setReason(x.target.value)} /></div>
        <p className="field help" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={submit}>{confirm}</button></LayerFoot>
    </>
  );
}

/** Attach file modal (source evAttach/evDoAttach). The prototype attaches a typed file name only; no file content is read or uploaded. */
export function AttachFile({ id, close }: { id: string; close: () => void }) {
  if (API_ON) return <UploadFile id={id} close={close} />;
  return <AttachName id={id} close={close} />;
}
/** Production: a real file, checked here for type and size and again on the server (content too), stored privately for the company. */
function UploadFile({ id, close }: { id: string; close: () => void }) {
  const L = useLayer(); const configured = useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().filesConfigured, () => false);
  const [file, setFile] = useState<File | null>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const max = useUploadLimit();
  const submit = async () => {
    if (busy) return; if (!file) { setErr("Choose a file."); return; }
    const bad = uploadProblem({ name: file.name, size: file.size }, "evidence", max); if (bad) { setErr(bad); return; }
    setBusy(true);
    try { await svc.uploadAttachment(id, file); close(); L.toast("File attached"); } catch (x) { setErr(uiMessage(x)); setBusy(false); }
  };
  if (!configured) return <><p style={{ margin: 0 }}>File uploads aren&apos;t available yet. Contact your platform administrator.</p><LayerFoot><button className="btn btn-secondary" onClick={close}>Close</button></LayerFoot></>;
  return (
    <>
      <div>
        <div className="field"><label htmlFor="ev-file">File <Req /></label><input className="input" id="ev-file" data-focus type="file" {...uploadAccept("evidence")} onChange={(x) => { setFile(x.target.files?.[0] ?? null); setErr(""); }} aria-invalid={!!err} aria-describedby="ev-filehelp ev-fnerr" /></div>
        <UploadHint surface="evidence" id="ev-filehelp" note="Stored privately for your company; the file's name and content are checked, pictures are saved again without their metadata." />
        <p className="field help" id="ev-fnerr" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? "Uploading…" : "Upload"}</button></LayerFoot>
    </>
  );
}
/** The demonstration: a typed file name, or (WS2) a file chosen from this computer so the viewer has real bytes to show. A chosen file stays
 *  in this browser tab's memory only (lib/demoFiles.ts): it is never uploaded or stored, and it is gone after a reload. */
function AttachName({ id, close }: { id: string; close: () => void }) {
  const L = useLayer();
  const [fn, setFn] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const max = useUploadLimit();
  const submit = async () => {
    const raw = fn.trim();
    if (!raw) { setErr("File name is required."); return; }
    // WS5: the same name and type rules as a real upload (lib/uploadPolicy.ts); the demonstration keeps only the name, or a chosen file in this tab.
    const bad = uploadProblem({ name: raw, size: file ? file.size : 1 }, "evidence", max); if (bad) { setErr(bad); return; }
    const name = raw.normalize("NFC");
    const e = svc.findEvidence(id);
    if (!e) { close(); return; }
    try {
      await svc.addAttachment(id, name, file ? { id: keepDemoFile(file), bytes: file.size } : undefined);
      close(); L.toast("File attached"); bumpData();
    } catch (x) { L.toast(uiMessage(x), false); }
  };
  return (
    <>
      <div>
        <div className="field"><label htmlFor="ev-fn">File name <Req /></label><input className="input" id="ev-fn" data-focus maxLength={120} placeholder="e.g. access-review-q4.pdf" value={fn} onChange={(x) => setFn(x.target.value)} aria-invalid={!!err} aria-describedby={err ? "ev-fnerr" : undefined} /></div>
        <div className="field"><label htmlFor="ev-demo-file">Or choose a file to try the viewer (optional)</label><input className="input" id="ev-demo-file" type="file" {...uploadAccept("evidence")} aria-describedby="ev-demo-filehelp" onChange={(x) => { const f = x.target.files?.[0] ?? null; setFile(f); if (f) setFn(f.name); setErr(""); }} />
          <p className="field help" id="ev-demo-filehelp">It stays in this browser tab only: nothing is uploaded or stored, and it is gone when the page reloads.</p></div>
        <UploadHint surface="evidence" note="Synthetic attachment for the prototype. No file is uploaded." />
        <p className="field help" id="ev-fnerr" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={submit}>Attach</button></LayerFoot>
    </>
  );
}

/** New version modal (source evNewVersion/evDoVersion). */
export function NewVersion({ id, close }: { id: string; close: () => void }) {
  const L = useLayer();
  const [note, setNote] = useState("");
  const [err, setErr] = useState(false);
  const submit = async () => {
    const n = clampText(note, 300);
    if (!n) { setErr(true); return; }
    if (!svc.findEvidence(id)) { close(); return; }
    try {
      const e = await svc.createVersion(id, n);
      close(); L.toast("Version v" + e.ver + " created"); bumpData();
    } catch (x) { L.toast(uiMessage(x), false); }
  };
  return (
    <>
      <div>
        <div className="field"><label htmlFor="ev-vnote">What changed <Req /></label><input className="input" id="ev-vnote" data-focus maxLength={300} placeholder="e.g. Refreshed export for Q4" value={note} onChange={(x) => setNote(x.target.value)} aria-invalid={err} aria-describedby={err ? "ev-vnerr" : undefined} /></div>
        <p className="field help" id="ev-vnerr" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>A note is required.</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={submit}>Create version</button></LayerFoot>
    </>
  );
}
