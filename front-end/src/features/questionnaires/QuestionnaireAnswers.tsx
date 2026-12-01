import { useState } from "react";
import { Chip, Empty, Icon } from "@/components/ui";
import { ANSWER_LIB } from "@/lib/trustData";
import { answersOf, sourceText, type QAnswer } from "@/features/questionnaires/services/questionnaires";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Where an answer came from, in words and an icon (never colour alone): the library answer and its version (verified or not), or who wrote it. */
const SourceChip = ({ x }: { x: QAnswer }) => {
  if (!x.a.trim()) return <Chip cls="bad" icon="alert">No answer yet</Chip>;
  const s = x.source;
  if (s && typeof s === "object" && s.kind === "library") return s.verified ? <Chip cls="ok" icon="check">{`Library ${s.id} v${s.version}, verified`}</Chip> : <Chip cls="warn" icon="clock">{`Library ${s.id} v${s.version}, not verified`}</Chip>;
  if (s && typeof s === "object" && s.kind === "written") return <Chip cls="info" icon="edit">{`Written by ${s.by}`}</Chip>;
  return <Chip cls="warn" icon="clock">Source not recorded</Chip>;
};

/** Every answered question with its full answer and source, as the author and the reviewer see it before it is sent (D2-27, GAP-051): the
 *  reviewer approves this content, and the send is refused if it changes after the review was asked for. Full text, not a table: a reviewer
 *  must be able to read each answer, and table cells cut text to one line. `onEdit` (the detail page, while it can still change) adds an
 *  Edit action per answer. */
export function QuestionnaireAnswers({ q, onEdit }: { q: any; onEdit?: (x: QAnswer) => void }) {
  const list = answersOf(q);
  if (list === null) return <p className="field help" style={{ margin: 0 }}>The answers of this questionnaire were not kept question by question (it was answered before they were). Its answers start again from the first question.</p>;
  if (!list.length) return <Empty compact icon="questionnaires" title="No questions answered yet" />;
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label={`Answers, ${q.name}`}>
      {list.map((x) => (
        <li key={x.n} style={{ padding: "10px 0", borderTop: x.n === list[0].n ? undefined : "1px solid var(--line)" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <span className="num" style={{ color: "var(--muted)", fontSize: ".75rem" }}>Q{x.n}</span>
            <span className="strong" style={{ flex: "1 1 240px", minWidth: 0 }}>{x.q}</span>
            <SourceChip x={x} />
            {onEdit ? <button type="button" className="btn btn-ghost sm" aria-label={`Edit the answer to question ${x.n}`} onClick={() => onEdit(x)}><Icon name="edit" />Edit</button> : null}
          </div>
          <p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", lineHeight: 1.55, maxWidth: "75ch" }}>{x.a.trim() || "No answer has been drafted for this question."}</p>
        </li>
      ))}
    </ol>
  );
}

/** Changing one answer: type it (recorded as written by you) or take a library answer (recorded with its id and version). */
export function EditAnswer({ x, onSave, close }: { x: QAnswer; onSave: (v: { text: string } | { lib: number }) => Promise<void>; close: () => void }) {
  const [text, setText] = useState(x.a); const [lib, setLib] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (!lib && !text.trim()) { setErr("Write the answer, or choose one from the library."); return; }
    setBusy(true);
    try { await onSave(lib ? { lib: Number(lib) } : { text }); close(); } catch (e) { setErr(e instanceof Error && e.message ? e.message : "Could not save the answer."); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>Question {x.n}: {x.q}. Now: {sourceText(x)}.</p>
      <div className="field"><label htmlFor="qa-lib">Use a library answer</label>
        <select className="input" id="qa-lib" value={lib} onChange={(e) => { setLib(e.target.value); setErr(""); }}>
          <option value="">No, I write the answer</option>
          {ANSWER_LIB.map((l, i) => <option key={l.id ?? i} value={String(i)}>{`${l.q.slice(0, 80)}${l.verified ? " (verified)" : ""}`}</option>)}
        </select></div>
      {!lib ? <div className="field"><label htmlFor="qa-text">Answer</label><textarea className="input" id="qa-text" data-focus rows={5} maxLength={4000} style={{ resize: "vertical" }} value={text} onChange={(e) => { setText(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "qa-err" : "qa-help"} />
        <p className="field help" id="qa-help">Recorded as written by you. You can then no longer review the send of this questionnaire.</p></div> : null}
      <p className="field help" id="qa-err" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={go}>Save answer</button>
      </div>
    </>
  );
}
