import { useState } from "react";
import { Chip, Empty, Segmented, Select, IconAction, Icon } from "@/components/ui";
import { WhyNot } from "@/components/kit/sodKit";
import { ANSWER_LIB } from "@/lib/trustData";
import { MANDATORY_NA, MISSING_TEXT, NA_NOTE_MAX, noteOf } from "@/lib/questionnaireGate";
import type { AnswerBlock } from "@/lib/answerLibrary";
import { shownAnswers, sourceText, type AnswerInput, type ShownAnswer as QAnswer } from "@/features/questionnaires/services/questionnaires";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Where an answer came from, in words and an icon (never colour alone): the library answer and its version (verified or not), or who wrote it.
 *  Item 10: an N/A answer says whether it counts for the send (N/A with a note), needs a note, or is on a mandatory question (never enough). */
const SourceChip = ({ x }: { x: QAnswer }) => {
  if (x.block === "no-question") return <Chip cls="bad" icon="alert">{MISSING_TEXT["no-question"]}</Chip>;
  if (x.na) {
    if (x.mandatory) return <Chip cls="bad" icon="alert">Mandatory: N/A is not enough</Chip>;
    return noteOf(x) ? <Chip cls="neutral" icon="dot">{`N/A, marked by ${x.source?.kind === "written" ? x.source.by : "someone"}`}</Chip> : <Chip cls="warn" icon="alert">N/A needs a note</Chip>;
  }
  if (!x.a.trim()) return <Chip cls="bad" icon="alert">No answer yet</Chip>;
  const s = x.source;
  if (s && typeof s === "object" && s.kind === "library") return x.block === "changed" || x.block === "unconfirmed" ? <Chip cls="warn" icon="alert">{MISSING_TEXT[x.block]}</Chip> : s.verified ? <Chip cls="ok" icon="check">{`Library ${s.id} v${s.version}, verified`}</Chip> : <Chip cls="warn" icon="clock">{`Library ${s.id} v${s.version}, not verified`}</Chip>;
  if (s && typeof s === "object" && s.kind === "written") return <Chip cls="info" icon="edit">{`Written by ${s.by}`}</Chip>;
  return <Chip cls="warn" icon="clock">Source not recorded</Chip>;
};
/** Item 10: a mandatory question carries a marker with an icon and a word, never colour alone. */
export const MandatoryChip = () => <Chip cls="info" icon="flag">Mandatory</Chip>;
/** The element id of question `n` in the list, for the "What's missing" links. */
export const answerAnchor = (n: number) => `qa-q${n}`;

/** BP-036: what to do about an answer that does not count for the send yet. */
const BLOCK_HELP: Record<AnswerBlock, string> = {
  "no-question": "Drafted before the customer's question was known. Add the customer's questions; what a person wrote is kept as a suggestion.",
  unverified: "This library answer is not verified. Have it verified, or open Edit and save the text as your own.",
  changed: "The library answer changed after it was used here. Open Edit to choose it again, or save this text as your own.",
  unconfirmed: "This came from a similar question in the library, not the same one. Open Edit to choose it again, or save this text as your own.",
};
/** Every drafted question with its full answer and source, as the author and the reviewer see it before it is sent (D2-27, GAP-051): the
 *  reviewer approves this content, and the send is refused if it changes after the review was asked for. Full text, not a table: a reviewer
 *  must be able to read each answer, and table cells cut text to one line. `onEdit` (the detail page, while it can still change) adds an
 *  Edit action per answer; `onMandatory` (item 10, for the people who may) adds Mark mandatory or Unmark mandatory;
 *  `onAccept` (BP-036) takes a suggested answer. */
export function QuestionnaireAnswers({ q, onEdit, onAccept, onMandatory }: { q: any; onEdit?: (x: QAnswer) => void; onAccept?: (x: QAnswer) => void; onMandatory?: { mark: boolean; unmark: boolean; run: (x: QAnswer) => void } }) {
  const list = shownAnswers(q);
  if (list === null) return <p className="field help" style={{ margin: 0 }}>The answers of this questionnaire were not kept question by question (it was answered before they were). Its answers start again from the first question.</p>;
  if (!list.length) return <Empty compact icon="questionnaires" title="No questions drafted yet" />;
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label={`Answers, ${q.name}`}>
      {list.map((x) => {
        const toggle = onMandatory && (x.mandatory ? onMandatory.unmark : onMandatory.mark);
        return (
          <li key={x.n} id={answerAnchor(x.n)} tabIndex={-1} className="qa-row" style={{ borderTop: x.n === list[0].n ? undefined : "1px solid var(--line)", scrollMarginTop: 80 }}>
            <div className="qa-main">
            <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
              <span className="num" style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)" }}>Q{x.n}</span>
              <span className="strong" style={{ minWidth: 0 }}>{x.q}</span>
            </div>
            {x.na
              ? <p style={{ margin: "2px 0 0", whiteSpace: "pre-wrap", lineHeight: "var(--type-body-md-lh)", maxWidth: "75ch" }}>{noteOf(x) ? `Not applicable. Note: ${noteOf(x)}` : "Not applicable. N/A needs a note before it can be sent."}</p>
              : <p style={{ margin: "2px 0 0", whiteSpace: "pre-wrap", lineHeight: "var(--type-body-md-lh)", maxWidth: "75ch" }}>{x.a.trim() || (x.suggest ? "No answer yet. A suggestion is below." : "No answer has been drafted for this question.")}</p>}
            {x.block ? <p className="field help" style={{ margin: "4px 0 0" }}>{BLOCK_HELP[x.block]}</p> : null}
            {x.suggest && onAccept ? (
              <div role="group" aria-label={`Suggestion for question ${x.n}`} style={{ margin: "8px 0 0", padding: "8px 12px", borderLeft: "3px solid var(--line)", maxWidth: "75ch" }}>
                <p className="field help" style={{ margin: 0 }}>{x.suggest.kind === "library" ? `Suggestion from a similar library question: "${x.suggest.q}" (${x.suggest.id}, ${x.suggest.verified ? "verified" : "not verified"})` : `Written by ${x.suggest.by || "a colleague"} before this question was added`}</p>
                <p style={{ margin: "4px 0 8px", whiteSpace: "pre-wrap" }}>{x.suggest.a}</p>
                <button type="button" className="btn btn-secondary sm" aria-label={`Accept the suggestion for question ${x.n}`} onClick={() => onAccept(x)}><Icon name="check" />Accept suggestion</button>
              </div>
            ) : null}
            </div>
            <div className="qa-side">
              {x.mandatory ? <MandatoryChip /> : null}
              <SourceChip x={x} />
              {onEdit && x.block !== "no-question" ? <IconAction sm icon="edit" label="Edit" name={`Edit the answer to question ${x.n}`} onClick={() => onEdit(x)} /> : null}
              {toggle ? <IconAction sm icon="flag" label={x.mandatory ? "Unmark mandatory" : "Mark mandatory"} name={`${x.mandatory ? "Unmark" : "Mark"} question ${x.n} ${x.mandatory ? "as mandatory" : "mandatory"}`} onClick={() => onMandatory!.run(x)} /> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type Mode = "write" | "lib" | "na";
/** Changing one answer: type it (recorded as written by you), take a library answer (recorded with its id and version), or mark it N/A with a
 *  note saying why (item 10). N/A can be saved without the note, but it counts as missing until the note is there; a mandatory question
 *  needs a real answer, so N/A is refused for it. */
export function EditAnswer({ x, onSave, close }: { x: QAnswer; onSave: (v: AnswerInput) => Promise<void>; close: () => void }) {
  const [mode, setMode] = useState<Mode>(x.na ? "na" : "write");
  const [text, setText] = useState(x.na ? "" : x.a || x.suggest?.a || ""); const [lib, setLib] = useState(""); const [note, setNote] = useState(x.note ?? "");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const naBlocked = mode === "na" && !!x.mandatory;
  const go = async () => {
    if (busy || naBlocked) return;
    if (mode === "write" && !text.trim()) { setErr("Write the answer, or choose one from the library."); return; }
    if (mode === "lib" && !lib) { setErr("Choose a library answer."); return; }
    setBusy(true);
    try { await onSave(mode === "na" ? { na: true, note } : mode === "lib" ? { lib: Number(lib) } : { text }); close(); } catch (e) { setErr(e instanceof Error && e.message ? e.message : "Could not save the answer."); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>Question {x.n}: {x.q}. Now: {sourceText(x)}.{x.mandatory ? " This question is mandatory: it needs a real answer." : ""}</p>
      <div className="field"><span className="sectitle" style={{ marginTop: 0 }} aria-hidden="true">How to answer</span>
        <Segmented<Mode> label="How to answer" value={mode} onChange={(v) => { setMode(v); setErr(""); }} options={[{ value: "write", label: "Write the answer" }, { value: "lib", label: "Library answer" }, { value: "na", label: "Not applicable (N/A)" }]} /></div>
      {mode === "lib" ? <div className="field"><label htmlFor="qa-lib">Library answer</label>
        <Select id="qa-lib" value={lib} onChange={(e) => { setLib(e.target.value); setErr(""); }}>
          <option value="">Choose an answer</option>
          {ANSWER_LIB.map((l, i) => <option key={l.id ?? i} value={String(i)}>{`${l.q.slice(0, 80)}${l.verified ? " (verified)" : ""}`}</option>)}
        </Select></div> : null}
      {mode === "write" ? <div className="field"><label htmlFor="qa-text">Answer</label><textarea className="input" id="qa-text" data-focus rows={5} maxLength={4000} style={{ resize: "vertical" }} value={text} onChange={(e) => { setText(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "qa-err" : "qa-help"} />
        <p className="field help" id="qa-help">Recorded as written by you. You can then no longer review the send of this questionnaire.</p></div> : null}
      {mode === "na" ? (naBlocked
        ? <WhyNot id="qa-na-why" text={MANDATORY_NA(x.n)} />
        : <div className="field"><label htmlFor="qa-note">Why it does not apply</label><textarea className="input" id="qa-note" rows={3} maxLength={NA_NOTE_MAX} style={{ resize: "vertical" }} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} aria-describedby="qa-note-help" />
          <p className="field help" id="qa-note-help">{note.trim() ? "Recorded as marked N/A by you, with this note." : "N/A needs a note before the questionnaire can be sent. You can save it now and add the note later."}</p></div>) : null}
      <p className="field help errmsg" id="qa-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy || naBlocked} aria-describedby={naBlocked ? "qa-na-why" : undefined} onClick={go}>Save answer</button>
      </div>
    </>
  );
}
