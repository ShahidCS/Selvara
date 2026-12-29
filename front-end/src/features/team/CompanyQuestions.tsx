import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, Skeleton, IconAction } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { useClosingWhy } from "@/components/kit/ClosingBanner";
import { questionInput, type CustomQuestion } from "@/lib/vendorQuestions";
import { useData } from "@/lib/store";
import * as svc from "@/services/vendorQuestions";

/* Custom vendor questions, a paid add-on (Team & Rules › Vendor rules, company admins): the company's own questions, added after the tier's
   question set to every vendor questionnaire sent while the add-on is on. Each change is recorded in the audit log. Questionnaires already
   sent keep the questions they were sent with. Without the add-on the list is kept and nothing can change (the Selvara team turns it on).
   The server decides every change (server/ws/vendorQuestions.ts); the demonstration applies the same rules (services/vendorQuestions.ts). */
export function CompanyQuestions() {
  const v = useData(); const L = useLayer(); const closing = useClosingWhy();
  const [cur, setCur] = useState<svc.VendorQuestionsView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.getVendorQuestions().then((x) => { if (on) { setCur(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the company's questions")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!cur) return <Skeleton />;
  const active = cur.questions.filter((q) => q.status === "Active").length; const full = active >= cur.limits.active;
  const off = cur.on ? null : "The custom vendor questions add-on is not turned on for your company.";
  const retire = (q: CustomQuestion) => L.openModal("Retire question", (close) => <Retire q={q} close={close} />);
  return (
    <div data-testid="company-questions">
      <div className="sectitle" style={{ marginTop: 20, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span>Company questions</span>
        {cur.on ? <Chip cls="ok" icon="check">Add-on on</Chip> : <Chip cls="neutral" icon="pause">Add-on off</Chip>}
      </div>
      <p className="field help" style={{ margin: "0 0 12px" }}>
        Your company&apos;s own questions, asked after the tier&apos;s question set in every vendor questionnaire sent from now on. Every question needs an answer; one with evidence asks for a file when the answer is Yes. Questionnaires already sent keep their questions. At most {cur.limits.active} active questions; a retired question stays listed and is no longer asked.
      </p>
      {off ? <div className="banner info" role="status" style={{ marginBottom: 12, display: "flex", gap: 8, alignItems: "center" }}><Icon name="help" />Custom vendor questions is a paid add-on. Ask the Selvara team to turn it on. {cur.questions.length ? "Your questions are kept but are not added to questionnaires, and they cannot be changed." : ""}</div> : null}
      <DataTable<CustomQuestion> id="company-questions" label="Company questions" rows={cur.questions} rowKey={(q) => q.id} rowLabel={(q) => q.id}
        emptyText={cur.on ? "No company questions yet. Add one to ask it in every questionnaire sent from now on." : "No company questions."}
        columns={[
          { key: "id", header: "ID", locked: true, value: (q) => Number(q.id.slice(3)), render: (q) => <span className="strong num">{q.id}</span> },
          { key: "text", header: "Question", value: (q) => q.text, render: (q) => q.text },
          { key: "evidence", header: "Evidence when Yes", value: (q) => q.evidence, render: (q) => q.evidence || <span className="field help" style={{ margin: 0 }}>None</span> },
          { key: "status", header: "Status", value: (q) => q.status, render: (q) => q.status === "Active" ? <Chip cls="ok" icon="check">Active</Chip> : <Chip cls="neutral" icon="x">Retired</Chip> },
          { key: "changed", header: "Last change", value: (q) => (q.retiredAt ? "Retired" : q.changedAt ? "Edited" : "Added"), render: (q) => (q.retiredAt ? "Retired" : q.changedAt ? "Edited" : "Added") },
          { key: "changedBy", header: "Changed by", value: (q) => (q.retiredAt ? q.retiredBy : q.changedAt ? q.changedBy : q.addedBy) ?? "", render: (q) => (q.retiredAt ? q.retiredBy : q.changedAt ? q.changedBy : q.addedBy) },
          { key: "changedOn", header: "Changed on", nowrap: true, value: (q) => q.retiredAt ?? q.changedAt ?? q.addedAt, render: (q) => <span className="num">{utcMin(q.retiredAt ?? q.changedAt ?? q.addedAt)}</span> },
        ]}
        rowActions={(q) => [
          { label: "Edit", run: () => L.openModal("Edit question", (close) => <QuestionForm q={q} limits={cur.limits} close={close} />), whyNot: closing ?? off ?? (q.status !== "Active" ? "A retired question cannot be edited." : null) },
          { label: "Retire", run: retire, whyNot: closing ?? off ?? (q.status !== "Active" ? "Already retired." : null) },
        ]} />
      <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <IconAction icon="plus" label="Add question" sm disabled={!!closing || !!off || full} title={closing ?? off ?? (full ? `At most ${cur.limits.active} active questions. Retire one first.` : undefined)} onClick={() => L.openModal("Add question", (close) => <QuestionForm limits={cur.limits} close={close} />)} />
        <span className="field help" style={{ margin: 0 }}>{active} of {cur.limits.active} active</span>
      </div>
    </div>
  );
}

function QuestionForm({ q, limits, close }: { q?: CustomQuestion; limits: svc.VendorQuestionsView["limits"]; close: () => void }) {
  const L = useLayer();
  const [text, setText] = useState(q?.text ?? ""); const [evidence, setEvidence] = useState(q?.evidence ?? "");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    const want = questionInput({ text, evidence }); if ("error" in want) { setErr(want.error); return; } // the same rule as the server, before the request
    if (q && want.text === q.text && want.evidence === q.evidence) { setErr("Nothing changed."); return; }
    setBusy(true);
    try {
      const out = q ? await svc.editVendorQuestion(q.id, want.text, want.evidence) : await svc.addVendorQuestion(want.text, want.evidence);
      close(); L.toast(q ? `${out.id} changed: questionnaires sent from now on ask the new text` : `${out.id} added: asked in every questionnaire sent from now on`);
    } catch (e) { setErr(apiMessage(e, q ? "Could not change the question" : "Could not add the question")); setBusy(false); }
  };
  return (
    <div>
      {q ? <p className="field help" style={{ marginTop: 0 }}>{q.id}. Questionnaires already sent keep the text they were sent with.</p> : null}
      <div className="field"><label htmlFor="cq-text">Question ({limits.min} to {limits.max} characters)</label>
        <textarea className="input" id="cq-text" data-focus rows={3} maxLength={limits.max} value={text} onChange={(e) => { setText(e.target.value); setErr(""); }} aria-describedby="cq-err" /></div>
      <div className="field"><label htmlFor="cq-ev">Evidence to ask for when the answer is Yes (optional, at most {limits.evidenceMax} characters)</label>
        <input className="input" id="cq-ev" maxLength={limits.evidenceMax} value={evidence} onChange={(e) => { setEvidence(e.target.value); setErr(""); }} aria-describedby="cq-ev-help cq-err" />
        <span className="field help" id="cq-ev-help">With evidence, a Yes needs a file attached before the vendor can submit.</span></div>
      <p className="field help errmsg" id="cq-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{q ? "Save" : "Add question"}</button>
      </LayerFoot>
    </div>
  );
}

function Retire({ q, close }: { q: CustomQuestion; close: () => void }) {
  const L = useLayer(); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; setBusy(true);
    try { await svc.retireVendorQuestion(q.id); close(); L.toast(`${q.id} retired: no longer asked`); } catch (e) { setErr(apiMessage(e, "Could not retire the question")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 6px" }}><strong>{q.id}</strong>: {q.text}</p>
      <p className="field help" style={{ marginTop: 0 }}>It stays listed and is no longer asked in questionnaires sent from now on. Questionnaires already sent keep it. A retired question cannot be brought back; add it again if you need it.</p>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={go}>Retire</button>
      </LayerFoot>
    </div>
  );
}
