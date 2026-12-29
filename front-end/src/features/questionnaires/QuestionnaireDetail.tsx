import { Chip, Empty, Icon, KpiStrip, KpiTile, Page, Ring, StatusChip, ExportMenu, IconAction } from "@/components/ui";
import { parseDay } from "@/lib/grcSod";
import { useLayer } from "@/hooks/useLayer";
import { DATA } from "@/lib/data";
import { API_ON } from "@/lib/rbac";
import { wsLog } from "@/lib/audit";
import { bumpData, useApp, useData } from "@/lib/store";
import { getApproval } from "@/lib/approvals";
import { MISSING_TEXT, type QuestionnaireGate } from "@/lib/questionnaireGate";
import * as svc from "@/features/questionnaires/services/questionnaires";
import { WhyNot, attempt } from "@/components/kit/sodKit";
import { EditAnswer, QuestionnaireAnswers, answerAnchor } from "./QuestionnaireAnswers";
import { AddQuestionsForm, AssignForm } from "./QuestionnaireForms";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A due date that has passed while the questionnaire is still open. */
export const qOverdue = (q: any): boolean => { if (q.status === "Complete") return false; const d = parseDay(q.due); if (!d) return false; const t = new Date(); t.setHours(0, 0, 0, 0); return d.getTime() < t.getTime(); };
/** Whole days past the due date; 0 when it is not overdue. */
export const qOverdueDays = (q: any): number => { if (!qOverdue(q)) return 0; const d = parseDay(q.due); if (!d) return 0; const t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((t.getTime() - d.getTime()) / 86_400_000); };
/** Due column and field: the date, flagged with an icon and a word when it has passed; a dash once the questionnaire is sent. */
export function DueCell({ q }: { q: any }) {
  if (q.status === "Complete") return <span style={{ color: "var(--muted)" }}>—</span>;
  const late = qOverdueDays(q);
  return late > 0 ? <span style={{ display: "inline-flex", gap: 6, alignItems: "center", whiteSpace: "nowrap" }}>{q.due}<Chip cls="bad" icon="alert">Overdue {late}d</Chip></span> : <>{q.due}</>;
}

/** The longest list of missing questions shown at once; the rest are counted. */
const MISSING_SHOWN = 50;
/** Moves to question `n` in the Answers list and gives it focus, so a keyboard or screen reader user lands on it too. */
const jumpTo = (n: number) => { const el = document.getElementById(answerAnchor(n)); if (!el) return; el.scrollIntoView({ block: "center" }); el.focus({ preventScroll: true }); };

/** Item 10: what still needs an answer before the questionnaire can be sent, each drafted question a link to it, with the reason in words
 *  and an icon. Questions with no draft yet are counted in one line (Answer next 10 drafts them). */
export function WhatsMissing({ q, g, onDraft, draftWhy }: { q: any; g: QuestionnaireGate; onDraft: () => void; draftWhy: string | null }) {
  const list = svc.answersOf(q) ?? []; const text = (n: number) => list.find((x) => x.n === n)?.q ?? `Question ${n}`;
  const shown = g.items.slice(0, MISSING_SHOWN); const first = g.total - g.undrafted + 1;
  return (
    <div className="card"><div className="c-head"><h2>What&apos;s missing</h2><span className="tag">{g.missing}</span></div><div className="c-body">
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Questions that still need an answer">
        {shown.map((m) => (
          <li key={m.n} style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", padding: "6px 0", borderTop: m.n === shown[0].n ? undefined : "1px solid var(--line)" }}>
            <button type="button" className="linkbtn" style={{ flex: "1 1 240px", minWidth: 0, textAlign: "start" }} onClick={() => jumpTo(m.n)}><span className="num" style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)" }}>Q{m.n}</span> {text(m.n)}</button>
            <Chip cls={m.why === "na-note" || m.why === "unverified" || m.why === "changed" || m.why === "unconfirmed" ? "warn" : "bad"} icon="alert">{MISSING_TEXT[m.why]}</Chip>
          </li>
        ))}
        {g.items.length > shown.length ? <li style={{ padding: "6px 0", borderTop: "1px solid var(--line)", color: "var(--muted)" }}>{`And ${g.items.length - shown.length} more drafted questions, marked in the list below.`}</li> : null}
        {g.undrafted ? (
          <li style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", padding: "6px 0", borderTop: shown.length ? "1px solid var(--line)" : undefined }}>
            <span style={{ flex: "1 1 240px", minWidth: 0 }}>{g.undrafted === 1 ? `Question ${first} has no draft yet.` : `Questions ${first} to ${g.total} (${g.undrafted}) have no draft yet.`}</span>
            <Chip cls="bad" icon="alert">No answer yet</Chip>
            {draftWhy ? null : <button type="button" className="btn btn-ghost sm" onClick={onDraft}><Icon name="edit" />Draft the next 10 answers</button>}
          </li>
        ) : null}
      </ul>
    </div></div>
  );
}

/** A questionnaire as a page (`/ws/questionnaires/:id`): completion, what is left and the actions. Same service calls as the old drawer; sending it to the customer is
 *  approved by an admin or owner who did not write or edit it. Item 10: Submit for review stays visible but is disabled, with the reason, until
 *  every question is answered or marked N/A with a note and every mandatory question has a real answer; the service and the server decide. */
export function QuestionnaireDetail({ id }: { id: string }) {
  useData(); const role = useApp((s) => s.role);
  const L = useLayer();
  const back = { href: "/ws/questionnaires", label: "Questionnaires" };
  const i = DATA.questionnaires.findIndex((x) => svc.qidOf(x) === id);
  const q = i >= 0 && svc.qVisible(DATA.questionnaires[i]) ? DATA.questionnaires[i] : undefined; // phase 4f: a Member's others read as not found
  if (!q) return <Page title="Questionnaire not found" back={back}><Empty icon="questionnaires" title="No such questionnaire">There is no questionnaire with the ID &ldquo;{id}&rdquo;. It may have been removed, or the link may be wrong.</Empty></Page>;
  const sent = q.status === "Complete";
  const g = svc.gateOf(q);
  const [done, total] = svc.splitProg(q.prog);
  const pct = svc.qPct(q.prog);
  const waiting = getApproval(q.pendingSend)?.status === "Pending";
  const status = sent ? "Completed" : q.status;
  const sendWhy = sent || waiting ? null : svc.sendBlock(q);
  const markWhy = svc.mandatoryBlock(q), unmarkWhy = svc.mandatoryBlock(q, true);
  const advance = () => attempt(L, async () => {
    await svc.advanceQuestionnaire(i);
    wsLog("questionnaire.updated", q.name + " " + q.prog, "Vendor"); L.toast("Progress updated"); bumpData();
  });
  /** GAP-051: one answer typed or taken from the library, with its source kept; the editor can no longer review the send. Item 10: or N/A with a note. */
  const editAnswer = (x: svc.ShownAnswer) => L.openModal(`Answer to question ${x.n}`, (close) => <EditAnswer x={x} close={close} onSave={async (v) => {
    await svc.setAnswer(i, x.n, v);
    wsLog("questionnaire.answer.changed", `${q.name} Q${x.n}${"na" in v ? " (N/A)" : ""}`, "Vendor"); L.toast("na" in v ? (v.note.trim() ? "Marked N/A with your note" : "Marked N/A; add a note before it can be sent") : "Answer saved"); bumpData();
  }} />);
  /** Item 10: mark or unmark a question as mandatory (the service audits it). */
  const toggleMandatory = (x: svc.ShownAnswer) => attempt(L, async () => {
    await svc.setMandatory(i, x.n, !x.mandatory);
    L.toast(x.mandatory ? `Question ${x.n} is no longer mandatory` : `Question ${x.n} is mandatory: it needs a real answer`); bumpData();
  });
  const complete = () => attempt(L, async () => {
    await svc.requestSend(i);
    wsLog("questionnaire.send_requested", q.name + " (" + q.prog + ")", "Vendor"); L.toast("Submitted for review; a different admin or owner must approve sending it"); bumpData();
  });
  /** BP-036: takes a suggested answer: a library one as it was read, or a colleague's earlier text, then recorded as written by this person. */
  const accept = (x: svc.ShownAnswer) => attempt(L, async () => {
    const o = x.suggest; if (!o) return;
    await svc.setAnswer(i, x.n, o.kind === "library" ? { libId: o.id, version: o.version } : { text: o.a });
    wsLog("questionnaire.answer.changed", `${q.name} Q${x.n} (suggestion accepted)`, "Vendor"); L.toast("Suggestion accepted"); bumpData();
  });
  const editable = !sent && !waiting;
  const needQs = sent ? null : svc.draftBlock(q); // BP-036: nothing is drafted without the customer's questions
  const addQs = () => L.openModal("Add the customer's questions", (close) => <AddQuestionsForm i={i} close={close} L={L} />);
  // phase 4f: admins and owners give a questionnaire to members (a hint; the server decides)
  const canAssign = !sent && /^(admin|owner|super)/i.test(role);
  const assignees: svc.Assignee[] = q.assignees ?? [];
  const assign = () => L.openModal("Assign questionnaire", (close) => <AssignForm i={i} current={assignees} close={close} L={L} />);
  return (
    <Page title={q.name} rid={q.id} sub={sent ? "Sent to the customer" : undefined} back={back} acts={<>
      <StatusChip s={status} />
      {!sent ? (<>
        <button className="btn btn-secondary" disabled={waiting || !!needQs} title={needQs ?? undefined} aria-describedby={needQs ? "qs-need" : undefined} onClick={advance}><Icon name="edit" />Answer next 10</button>
        <button className="btn btn-primary" disabled={waiting || !!sendWhy} aria-describedby={sendWhy ? "qs-why" : undefined} title={sendWhy ?? undefined} onClick={complete}><Icon name="check" />{waiting ? "Awaiting review" : "Submit for review"}</button>
      </>) : API_ON ? <span className="sub">Sent by {q.sentBy}, reviewed by {q.reviewedBy}</span> : <ExportMenu of="responses" items={[{ label: "Export responses", run: () => L.toast("Exported responses (demo)") }]} />}
    </>}>
      <RecordTabs kind="questionnaire" id={id} stamps={stampsOf("questionnaire", q, API_ON)}>
      <div className="scroll rec-scroll">
        <div className="rec-grid" style={{ gridTemplateColumns: "minmax(0,1fr)" }}>
          <div className="rec-main">
            <div className="card"><div className="c-head"><h2>Completion</h2></div><div className="c-body">
              <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                <Ring pct={pct} size={76} color="var(--accent)" />
                <dl className="fact-cols" style={{ flex: "1 1 320px" }}>
                  <div><dt>Assigned to</dt><dd><span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>{assignees.length ? assignees.map((x) => x.name).join(", ") : "Nobody yet"}{canAssign ? <IconAction sm icon="edit" label={assignees.length ? "Change" : "Assign"} name={assignees.length ? "Change who it is assigned to" : "Assign the questionnaire"} onClick={assign} /> : null}</span></dd></div>
                  <div><dt>Progress</dt><dd><span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>{done} of {total} count for the send{editable && !needQs ? <IconAction sm icon="plus" label="Add questions" name="Add questions or change the total" onClick={addQs} /> : null}</span></dd></div>
                  <div><dt>Due</dt><dd><DueCell q={q} /></dd></div>
                </dl>
              </div>
              {sent && !g.answered && !g.naNoted ? null : (
                <div style={{ marginTop: 12 }}>
                  <KpiStrip label="Progress">
                    <KpiTile label="Answered" value={g.answered} caption="A real answer" />
                    <KpiTile label="N/A with a note" value={g.naNoted} caption="Not mandatory" />
                    <KpiTile label="Missing" value={g.missing} delta={sent ? undefined : g.missing ? { tone: "bad", text: "Needs an answer" } : { tone: "ok", text: "None" }} caption={g.missing ? "Unanswered, or the answer does not count yet" : "Every question counts"} />
                  </KpiStrip>
                </div>
              )}
              {needQs ? <div className="banner warn" id="qs-need" role="note" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}><Icon name="alert" /><span style={{ flex: "1 1 240px", minWidth: 0 }}>{needQs}</span>
                {editable ? <button type="button" className="btn btn-secondary sm" onClick={addQs}><Icon name="plus" />Add questions</button> : null}</div> : null}
              {!sent ? <p className="field help" style={{ margin: "12px 0 0" }}>It can be sent when every question is answered or marked N/A with a note. A mandatory question needs a real answer. An answer from the library counts while that library answer is verified and unchanged, unless you save the text as your own. Sending it to the customer is then approved by an admin or owner who did not write or edit it. They approve these answers: if any changes after the review is asked for, the send is refused and it is reviewed again.</p> : null}
              {sendWhy ? <p className="t-body-sm" id="qs-why" style={{ margin: "8px 0 0", display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: 6, alignItems: "start", color: "var(--muted)" }}><Icon name="alert" style={{ width: 16, height: 16, marginTop: 2, color: "var(--bad-ink)" }} /><span><span className="strong">Submit for review is not available yet.</span> {sendWhy}.</span></p> : null}
              {waiting ? <WhyNot text="Awaiting review by someone other than the author. It cannot be edited meanwhile." /> : null}
            </div></div>
            {!sent && g.missing ? <WhatsMissing q={q} g={g} onDraft={advance} draftWhy={waiting ? "Awaiting review." : needQs} /> : null}
            <div className="card"><div className="c-head"><h2>Answers</h2><span className="sub">{sent ? "As sent to the customer" : "What the reviewer sees before approving"}</span></div><div className="c-body">
              <QuestionnaireAnswers q={q} onEdit={editable ? editAnswer : undefined} onAccept={editable ? accept : undefined} onMandatory={!markWhy || !unmarkWhy ? { mark: !markWhy, unmark: !unmarkWhy, run: toggleMandatory } : undefined} />
            </div></div>
          </div>
        </div>
      </div>
      </RecordTabs>
    </Page>
  );
}
