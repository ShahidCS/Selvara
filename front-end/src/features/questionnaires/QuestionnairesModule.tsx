import { Chip, DataTable, Icon, Page, StatusChip, Table, type DTColumn, IconAction } from "@/components/ui";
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
import { approvals, type Approval } from "@/lib/approvals";
import { publishBlock, SHOWN_LABEL } from "@/lib/answerLibrary";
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
  if (param) return <QuestionnaireDetail key={param} id={param} />;
  return <QuestionnairesList />;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Quest = any;
type Answer = (typeof ANSWER_LIB)[number];
/** BP-039: who may see a library answer, in words and an icon. */
const ShownChip = ({ a }: { a: Answer }) => {
  const s = svc.shownOf(a);
  if (s !== "public" && svc.publishPending(a)) return <Chip cls="warn" icon="clock">Internal, publication requested</Chip>;
  return s === "public" ? <Chip cls="info" icon="trust">{SHOWN_LABEL.public}</Chip> : s === "internal" ? <Chip cls="neutral" icon="access">{SHOWN_LABEL.internal}</Chip> : <Chip cls="warn" icon="alert">{SHOWN_LABEL[s]}</Chip>;
};
const SHOWN_HELP: Record<ReturnType<typeof svc.shownOf>, string> = {
  public: "Visitors read this answer on your public Trust Center page and get it from its chatbot, while the page shows its FAQ.",
  paused: "This answer was public. It is not shown until it is verified again.",
  republish: "This answer was public, but its wording changed. It stays internal until it is verified and made public again.",
  confirm: "Verified before answers had a visibility. It is internal until an admin or owner decides.",
  internal: "Only people in your company who work on questionnaires see this answer. Verifying it does not make it public.",
};
/** The answers a request makes public, in full, for its approver. */
const PublishReview = ({ list }: { list: Answer[] }) => (
  <div>{list.map((a) => <div key={a.id ?? a.q} style={{ padding: "8px 0" }}><p className="strong" style={{ margin: 0 }}>{a.q}</p><p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{a.a}</p></div>)}</div>
);

function QuestionnairesList() {
  useData();
  const L = useLayer(); const go = useGo(); const uploadMax = useUploadLimit();
  const [view, setView] = useModState("questionnaires.view", "flight");
  const narrow = useNarrow();
  DATA.questionnaires.forEach((q: Quest) => svc.qidOf(q));
  const exportQ = useTableExport("questionnaires"); const exportA = useTableExport("answers"); // phase 3c-1

  const flightCols: DTColumn<Quest>[] = [
    { key: "name", header: "Questionnaire", grow: false, value: (q) => q.name, locked: true, render: (q) => <span className="strong">{q.name}</span> },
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
    { key: "shown", header: "Visible to", value: (a) => SHOWN_LABEL[svc.shownOf(a)], render: (a) => <ShownChip a={a} /> },
    { key: "uses", header: "Uses", value: (a) => a.uses, align: "end", render: (a) => <span className="num">{a.uses}</span> },
    { key: "act", header: "Actions", align: "end", locked: true, render: (a) => a.verified
      ? <span style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{a.verifiedBy ? "by " + a.verifiedBy : ""}</span>
      : <IconAction icon="eye" label="Review" sm name={`Review answer: ${a.q}`} onClick={() => openAnswer(a)} /> },
  ];
  /** The reviewer reads every answer before approving the send (D2-27). */
  const reviewSend = (ap: Approval) => { const q = DATA.questionnaires.find((x: Quest) => svc.qidOf(x) === ap.payload.qid); return q ? <QuestionnaireAnswers q={q} /> : null; };
  /** A library answer opens in full; Verify is there, under the text, and asks first (D2-28); who may see it is a separate
   *  step there (BP-039). */
  const openAnswer = (a: Answer) => {
    const i = ANSWER_LIB.indexOf(a); const why = a.verified ? null : svc.verifyBlockReason(a); const editWhy = svc.editAnswerBlock();
    const shown = svc.shownOf(a), pending = svc.publishPending(a), visWhy = svc.visibilityBlock(); const canPublish = !visWhy && shown !== "public" && !publishBlock(a, pending);
    L.openDrawer("Library answer", a.verified ? <Chip cls="ok" icon="check">Verified{a.verifiedBy ? ` by ${a.verifiedBy}` : ""}</Chip> : <Chip cls="warn" icon="clock">Unverified</Chip>, (
      <div>
        <div className="sectitle" style={{ marginTop: 0 }}>Question</div>
        <p style={{ margin: "0 0 14px", fontWeight: 600 }}>{a.q}</p>
        <div className="sectitle">Answer</div>
        <p style={{ margin: "0 0 14px", whiteSpace: "pre-wrap", lineHeight: "var(--type-body-md-lh)" }}>{a.a}</p>
        <dl className="meta-grid lstart"><dt>Written by</dt><dd>{a.author || "Not recorded"}</dd>{a.editedBy ? <><dt>Last edited by</dt><dd>{a.editedBy}</dd></> : null}<dt>Used</dt><dd>{a.uses} times</dd><dt>Visible to</dt><dd><ShownChip a={a} /></dd></dl>
        <p className="field help" style={{ margin: "14px 0 0" }}>{SHOWN_HELP[shown]}</p>
        <WhyNot id="vf-why" text={why} />
      </div>
    ), <>
      {/* GAP-052: the answer can be corrected here; a verified one is unpublished until verified again */}
      {editWhy ? null : <IconAction icon="edit" label="Edit" onClick={() => L.openModal("Edit library answer", <EditAnswerForm i={i} L={L} />)} />}
      {visWhy || pending || shown === "internal" ? null : <button className="btn btn-secondary" onClick={() => makeInternal([a])}><Icon name="access" />{shown === "public" ? "Make internal" : "Keep internal"}</button>}
      {!canPublish ? null : <button className="btn btn-secondary" onClick={() => publish([a])}><Icon name="trust" />Request to make public</button>}
      {a.verified ? null : <button className="btn btn-primary" disabled={!!why} aria-describedby={why ? "vf-why" : undefined} onClick={() => verify(i)}><Icon name="check" />Verify answer</button>}
    </>);
  };
  const verify = (i: number) => { const a = ANSWER_LIB[i]; if (!a) return; const again = svc.shownOf(a) === "paused"; askReason(L, { title: "Verify this answer?", label: "", confirm: "Verify answer",
    intro: <><p style={{ margin: "0 0 8px" }}>{again ? "You confirm that this answer is correct. Its wording is the one approved for the public page, so visitors see it again:" : "You confirm that this answer is correct and can be used in questionnaires. It stays internal; making it public is a separate request:"}</p><blockquote style={{ margin: 0, padding: "8px 12px", borderLeft: "3px solid var(--line)", whiteSpace: "pre-wrap" }}>{a.a}</blockquote></>,
    run: async () => {
      await svc.verifyAnswer(i);
      wsLog("answer.verified", a.q.slice(0, 40) + " (author " + (a.author || "unknown") + (again ? "; public again, as approved before" : "") + ")", "Vendor");
      return again ? "Answer verified and public again" : "Answer verified";
    } }); };
  const nOf = (n: number) => (n === 1 ? "this answer" : `these ${n} answers`);
  /** BP-039: a second admin or owner approves; one request may carry several answers. */
  const publish = (list: Answer[]) => askReason(L, { title: `Request to make ${nOf(list.length)} public?`, label: "", confirm: "Send request",
    intro: <><p style={{ margin: "0 0 8px" }}>Once another admin or owner who did not write or edit {list.length === 1 ? "it" : "them"} approves, anyone can read {nOf(list.length)} on your public Trust Center page and get {list.length === 1 ? "it" : "them"} from its chatbot, word for word:</p>
      <div tabIndex={0} role="region" aria-label="Answers to make public" style={{ maxHeight: 280, overflow: "auto", border: "1px solid var(--line)", borderRadius: 10, padding: "4px 12px" }}><PublishReview list={list} /></div></>,
    run: async () => { await svc.setAnswerVisibility(list, "public"); return "Request sent; a different admin or owner must approve it"; } });
  const makeInternal = (list: Answer[]) => askReason(L, { title: `Make ${nOf(list.length)} internal?`, label: "", confirm: "Make internal",
    intro: <p style={{ margin: 0 }}>Only people in your company who work on questionnaires see {list.length === 1 ? "it" : "them"}. This applies at once; making {list.length === 1 ? "it" : "one"} public again needs a new approval.</p>,
    run: async () => { const r = await svc.setAnswerVisibility(list, "internal"); return r.count === 1 ? "The answer is internal" : `${r.count} answers are internal`; } });
  const canShow = !svc.visibilityBlock(); const toConfirm = canShow ? ANSWER_LIB.filter((a) => svc.shownOf(a) === "confirm" && !svc.publishPending(a)).length : 0;
  const acts = view === "flight"
    ? <button className="btn btn-primary" data-tour="questionnaires-import" onClick={() => go("/ws/questionnaires/import")}><Icon name="plus" />Import questionnaire</button>
    : view === "library"
      ? <button className="btn btn-primary" data-tour="questionnaires-add-answer" onClick={() => go("/ws/questionnaires/answer")}><Icon name="plus" />Add answer</button>
      : API_ON ? <label className="btn btn-secondary" data-tour="questionnaires-upload" style={{ cursor: "pointer" }}><Icon name="plus" />Upload document
          <input type="file" style={{ display: "none" }} aria-label="Upload document" aria-describedby="kb-upload-hint" {...uploadAccept("kb")} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const bad = uploadProblem(f, "kb", uploadMax); if (bad) { L.toast(bad, false); return; } attempt(L, async () => { const r = await svc.uploadKbDoc(f); L.toast(`${r.name} added to the knowledge base`); bumpData(); }); }} /></label>
      : <IconAction icon="plus" label="Upload document" tour="questionnaires-upload" onClick={() => L.toast("Upload document (demo)")} />;

  /** BP-039: My Work and the bell open this page, not one view, so a waiting request shows above every view; the library also shows the last decided ones. */
  const showPublish = view === "library" || approvals.get().list.some((a) => a.kind === "q.publish" && a.status === "Pending");
  let body;
  if (view === "flight") {
    body = (
      <>
      <div style={{ padding: "12px 12px 0" }}><ApprovalsPanel prefix="q.send" title="Questionnaires awaiting review before sending" review={reviewSend} /></div>
      <DataTable<Quest> id="questionnaires" label="Questionnaires" export={exportQ} rows={DATA.questionnaires.filter(svc.qVisible)} rowKey={(q) => svc.qidOf(q)} columns={flightCols} searchText={(q) => String(q.name)}
        tabs={["Not started", "In progress", "Complete"].map((st) => ({ key: st, label: st === "Complete" ? "Completed" : st, match: (q: Quest) => q.status === st }))}
        onOpen={(q) => go(`/ws/questionnaires/${encodeURIComponent(svc.qidOf(q))}`)} />
      </>
    );
  } else if (view === "library") {
    body = (
      <DataTable<Answer> id="answer-library" label="Answer library" export={exportA} rows={ANSWER_LIB} rowKey={(a) => a.id ?? String(ANSWER_LIB.indexOf(a))} columns={libCols} searchText={(a) => `${a.q} ${a.a}`} onOpen={openAnswer}
        tabs={[{ key: "Verified", label: "Verified", match: (a: Answer) => !!a.verified }, { key: "Unverified", label: "Unverified", match: (a: Answer) => !a.verified }, ...(canShow ? [{ key: "Confirm", label: "To confirm", match: (a: Answer) => svc.shownOf(a) === "confirm" && !svc.publishPending(a) }] : [])]}
        rowLabel={(a) => a.q} bulk={canShow ? [{ label: "Request to make public", icon: "trust", run: publish }, { label: "Keep internal", icon: "access", run: makeInternal }] : undefined} />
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
      {toConfirm ? <div className="banner warn" role="note" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}><Icon name="alert" /><span style={{ flex: "1 1 260px", minWidth: 0 }}><strong>{toConfirm === 1 ? "1 verified answer waits" : `${toConfirm} verified answers wait`} for a decision on who may see {toConfirm === 1 ? "it" : "them"}.</strong> Until then {toConfirm === 1 ? "it is" : "they are"} internal and not on your public Trust Center page. In the answer library, open To confirm, select answers, then ask to make them public or keep them internal.</span>
        {view === "library" ? null : <button type="button" className="btn btn-secondary sm" onClick={() => setView("library")}>Open the answer library</button>}</div> : null}
      {showPublish ? <ApprovalsPanel prefix="q.publish" title="Answers awaiting approval to become public" review={(ap) => <PublishReview list={svc.answersOfRequest(ap)} />} /> : null}
      <div className="card">
        <div className="c-head"><div className="seg" role="tablist" data-tour="questionnaires-views">{VIEWS.map((v) => <button key={v[0]} role="tab" aria-selected={view === v[0]} onClick={() => setView(v[0])}>{v[1]}</button>)}</div></div>
        <div className="c-body flush scroll" style={{ padding: 0 }} id="qBody">{body}</div>
      </div>
    </Page>
  );
}
