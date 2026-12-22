import { Chip, DataTable, Icon, Page, StatusChip, Table, type DTColumn } from "@/components/ui";
import { AttachmentActions } from "@/components/kit/Attachment";
import { memberFile } from "@/services/files";
import { useLayer } from "@/hooks/useLayer";
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { bumpData, useApp, useData, useModState } from "@/lib/store";
import { ANSWER_LIB, KB_DOCS } from "@/lib/trustData";
import * as svc from "@/features/questionnaires/services/questionnaires";
import { ApprovalsPanel, WhyNot, attempt } from "@/components/kit/sodKit";
import { askReason } from "@/components/kit/ReasonDialog";
import { UploadHint, uploadAccept, uploadProblem, useUploadLimit } from "@/components/kit/UploadHint";
import type { Approval } from "@/lib/approvals";
import { QuestionnaireAnswers } from "./QuestionnaireAnswers";
import { useGo, useRoute } from "@/lib/route";
import { AddAnswerPage, EditAnswerForm, ImportFormPage } from "./QuestionnaireForms";
import { QuestionnaireDetail } from "./QuestionnaireDetail";
import VendorPortal from "./VendorPortal";
import { API_ON } from "@/lib/rbac";
import { useSyncExternalStore } from "react";
import { DueCell } from "./QuestionnaireDetail";
import { useTableExport } from "@/components/kit/TableExport";

/** True below 600px: the answer library then stacks each answer under its question instead of a squeezed column. */
const NARROW = "(max-width: 600px)";
const subNarrow = (cb: () => void) => { if (typeof window === "undefined" || !window.matchMedia) return () => {}; const m = window.matchMedia(NARROW); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); };
const useNarrow = () => useSyncExternalStore(subNarrow, () => typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(NARROW).matches, () => false);

const VIEWS: [string, string][] = [["flight", "In flight"], ["library", "Answer library"], ["kb", "Knowledge base"]];

/** Questionnaires (source REND.questionnaires, lines 3443-3478). The "vendor" role gets the vendor portal instead. */
export default function QuestionnairesModule() {
  const { param } = useRoute();
  const role = useApp((s) => s.role);
  const L = useLayer();
  if (role === "vendor") return <VendorPortal L={L} />;
  if (param === "import") return <ImportFormPage />;
  if (param === "answer") return <AddAnswerPage />;
  if (param) return <QuestionnaireDetail id={param} />;
  return <QuestionnairesList />;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Quest = any;
type Answer = (typeof ANSWER_LIB)[number];

function QuestionnairesList() {
  useData();
  const L = useLayer(); const go = useGo(); const uploadMax = useUploadLimit();
  const [view, setView] = useModState("questionnaires.view", "flight");
  const narrow = useNarrow();
  DATA.questionnaires.forEach((q: Quest) => svc.qidOf(q));
  const exportQ = useTableExport("questionnaires"); const exportA = useTableExport("answers"); // phase 3c-1

  const flightCols: DTColumn<Quest>[] = [
    { key: "name", header: "Questionnaire", value: (q) => q.name, locked: true, render: (q) => <span className="strong">{q.name}</span> },
    { key: "prog", header: "Progress", value: (q) => svc.qPct(q.prog), render: (q) => <span style={{ whiteSpace: "nowrap" }}><span className="bar-track" style={{ width: 90, display: "inline-block", verticalAlign: "middle" }}>{svc.qPct(q.prog) > 0 ? <span className="bar-fill" style={{ width: `${svc.qPct(q.prog)}%`, background: "var(--accent)" }} /> : null}</span> <span className="num" style={{ fontSize: "var(--type-caption-size)" }}>{q.prog}</span></span> },
    { key: "due", header: "Due", value: (q) => (q.status === "Complete" ? "" : q.due), render: (q) => <DueCell q={q} /> },
    { key: "status", header: "Status", value: (q) => q.status, render: (q) => <StatusChip s={q.status === "Complete" ? "Completed" : q.status} /> },
  ];
  const libCols: DTColumn<Answer>[] = [
    { key: "q", header: narrow ? "Question and answer" : "Question", value: (a) => a.q, locked: true, render: (a) => narrow
      ? <span style={{ display: "block", minWidth: 180 }}><span className="strong" style={{ display: "block" }}>{a.q}</span><span style={{ display: "block", marginTop: 4, fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{a.a}</span></span>
      : <span className="strong" style={{ display: "block", maxWidth: 260 }}>{a.q}</span> },
    ...(narrow ? [] : [{ key: "a", header: "Answer", value: (a: Answer) => a.a, render: (a: Answer) => <span style={{ display: "block", maxWidth: 340, color: "var(--muted)" }}>{a.a}</span> }]),
    { key: "verified", header: "Verified", value: (a) => (a.verified ? "Verified" : "Unverified"), render: (a) => (a.verified ? <Chip cls="ok" icon="check">Verified</Chip> : <Chip cls="warn" icon="clock">Unverified</Chip>) },
    { key: "uses", header: "Uses", value: (a) => a.uses, align: "end", render: (a) => <span className="num">{a.uses}</span> },
    { key: "act", header: "Actions", align: "end", locked: true, render: (a) => a.verified
      ? <span style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{a.verifiedBy ? "by " + a.verifiedBy : ""}</span>
      : <button className="btn btn-ghost sm" aria-label={`Review answer: ${a.q}`} onClick={() => openAnswer(a)}><Icon name="eye" />Review</button> },
  ];
  /** The reviewer reads every answer before approving the send (D2-27). */
  const reviewSend = (ap: Approval) => { const q = DATA.questionnaires.find((x: Quest) => svc.qidOf(x) === ap.payload.qid); return q ? <QuestionnaireAnswers q={q} /> : null; };
  /** A library answer opens in full; Verify is there, under the text, and asks first because it publishes the answer to the public chatbot (D2-28). */
  const openAnswer = (a: Answer) => {
    const i = ANSWER_LIB.indexOf(a); const why = a.verified ? null : svc.verifyBlockReason(a); const editWhy = svc.editAnswerBlock();
    L.openDrawer("Library answer", a.verified ? <Chip cls="ok" icon="check">Verified{a.verifiedBy ? ` by ${a.verifiedBy}` : ""}</Chip> : <Chip cls="warn" icon="clock">Unverified</Chip>, (
      <div>
        <div className="sectitle" style={{ marginTop: 0 }}>Question</div>
        <p style={{ margin: "0 0 14px", fontWeight: 600 }}>{a.q}</p>
        <div className="sectitle">Answer</div>
        <p style={{ margin: "0 0 14px", whiteSpace: "pre-wrap", lineHeight: "var(--type-body-md-lh)" }}>{a.a}</p>
        <dl className="meta-grid lstart"><dt>Written by</dt><dd>{a.author || "Not recorded"}</dd>{a.editedBy ? <><dt>Last edited by</dt><dd>{a.editedBy}</dd></> : null}<dt>Used</dt><dd>{a.uses} times</dd></dl>
        {a.verified ? null : <p className="field help" style={{ margin: "14px 0 0" }}>Verifying publishes this answer to your public Trust Center chatbot.</p>}
        <WhyNot id="vf-why" text={why} />
      </div>
    ), <>
      {/* GAP-052: the answer can be corrected here; a verified one is unpublished until verified again */}
      {editWhy ? null : <button className="btn btn-secondary" onClick={() => L.openModal("Edit library answer", <EditAnswerForm i={i} L={L} />)}><Icon name="edit" />Edit</button>}
      {a.verified ? null : <button className="btn btn-primary" disabled={!!why} aria-describedby={why ? "vf-why" : undefined} onClick={() => verify(i)}><Icon name="check" />Verify and publish to chatbot</button>}
    </>);
  };
  const verify = (i: number) => { const a = ANSWER_LIB[i]; if (!a) return; askReason(L, { title: "Verify and publish this answer?", label: "", confirm: "Verify and publish",
    intro: <><p style={{ margin: "0 0 8px" }}>Visitors to your public Trust Center can get this answer from its chatbot, word for word:</p><blockquote style={{ margin: 0, padding: "8px 12px", borderLeft: "3px solid var(--line)", whiteSpace: "pre-wrap" }}>{a.a}</blockquote></>,
    run: async () => {
      await svc.verifyAnswer(i);
      wsLog("answer.verified", a.q.slice(0, 40) + " (author " + (a.author || "unknown") + "; published to the public chatbot)", "Vendor");
      return "Answer verified and published to the chatbot";
    } }); };
  const acts = view === "flight"
    ? <button className="btn btn-primary" data-tour="questionnaires-import" onClick={() => go("/ws/questionnaires/import")}><Icon name="plus" />Import questionnaire</button>
    : view === "library"
      ? <button className="btn btn-primary" data-tour="questionnaires-add-answer" onClick={() => go("/ws/questionnaires/answer")}><Icon name="plus" />Add answer</button>
      : API_ON ? <label className="btn btn-secondary" data-tour="questionnaires-upload" style={{ cursor: "pointer" }}><Icon name="plus" />Upload document
          <input type="file" style={{ display: "none" }} aria-label="Upload document" aria-describedby="kb-upload-hint" {...uploadAccept("kb")} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const bad = uploadProblem(f, "kb", uploadMax); if (bad) { L.toast(bad, false); return; } attempt(L, async () => { const r = await svc.uploadKbDoc(f); L.toast(`${r.name} added to the knowledge base`); bumpData(); }); }} /></label>
      : <button className="btn btn-secondary" data-tour="questionnaires-upload" onClick={() => L.toast("Upload document (demo)")}><Icon name="plus" />Upload document</button>;

  let body;
  if (view === "flight") {
    body = (
      <>
      <div style={{ padding: "12px 12px 0" }}><ApprovalsPanel prefix="q." title="Questionnaires awaiting review before sending" review={reviewSend} /></div>
      <DataTable<Quest> id="questionnaires" label="Questionnaires" export={exportQ} rows={DATA.questionnaires.filter(svc.qVisible)} rowKey={(q) => svc.qidOf(q)} columns={flightCols} searchText={(q) => String(q.name)}
        tabs={["Not started", "In progress", "Complete"].map((st) => ({ key: st, label: st === "Complete" ? "Completed" : st, match: (q: Quest) => q.status === st }))}
        onOpen={(q) => go(`/ws/questionnaires/${encodeURIComponent(svc.qidOf(q))}`)} />
      </>
    );
  } else if (view === "library") {
    body = (
      <DataTable<Answer> id="answer-library" label="Answer library" export={exportA} rows={ANSWER_LIB} rowKey={(a) => a.id ?? String(ANSWER_LIB.indexOf(a))} columns={libCols} searchText={(a) => `${a.q} ${a.a}`} onOpen={openAnswer}
        tabs={[{ key: "Verified", label: "Verified", match: (a: Answer) => !!a.verified }, { key: "Unverified", label: "Unverified", match: (a: Answer) => !a.verified }]} />
    );
  } else {
    body = (
      <div style={{ padding: 12 }} data-tour="questionnaires-kb">
        <div style={{ marginBottom: 8 }}><UploadHint surface="kb" id="kb-upload-hint" note={API_ON ? "Each document's name and content are checked before it is stored." : undefined} /></div>
        <Table cols={[{ t: "Document" }, { t: "Type" }, { t: "" }]}>
          {!KB_DOCS.length ? <tr><td colSpan={3} style={{ color: "var(--muted)" }}>No documents yet. Upload policies and reports you use to answer questionnaires.</td></tr> : null}
          {KB_DOCS.map((d, i) => (
            <tr key={i}><td className="strong"><Icon name="evidence" /> {d.name}</td><td>{d.type}</td><td className="r"><AttachmentActions file={{ name: d.name, base: API_ON && d.id ? memberFile("kb", d.id, d.id) : undefined, can: d.can }} /></td></tr>
          ))}
        </Table>
      </div>
    );
  }
  return (
    <Page mod="questionnaires" acts={acts}>
      <div className="card">
        <div className="c-head"><div className="seg" role="tablist" data-tour="questionnaires-views">{VIEWS.map((v) => <button key={v[0]} role="tab" aria-selected={view === v[0]} onClick={() => setView(v[0])}>{v[1]}</button>)}</div></div>
        <div className="c-body flush scroll" style={{ padding: 0 }} id="qBody">{body}</div>
      </div>
    </Page>
  );
}
