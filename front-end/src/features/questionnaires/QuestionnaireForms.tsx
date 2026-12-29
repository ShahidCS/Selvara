import { RECORD_TITLE_MAX, assigneesStale } from "@/lib/rulesWs";
import { API_ON } from "@/lib/rbac";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FormActions, FormMessage, FormSection, Icon, Page } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { ANSWER_LIB } from "@/lib/trustData";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { bumpData, setModState, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { clampText } from "@/lib/security";
import { FAIL_MSG, fmtDay, parseDay, uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/questionnaires/services/questionnaires";
import { listTotal, lowerTotalText, QUESTION_MAX, QUESTIONS_MAX, QUESTIONS_TEXT_MAX, questionsBlock, questionsOf, questionsPlan } from "@/lib/answerLibrary";
import { useMembers } from "@/components/kit/MemberSelect";

const LIST = "/ws/questionnaires";
const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
const back = { href: LIST, label: "Questionnaires" };
const QS_HELP = `At most ${QUESTIONS_MAX.toLocaleString("en-US")} questions of ${QUESTION_MAX.toLocaleString("en-US")} characters. A question gets the library answer to the same question; a similar one is only suggested, and the rest need an answer.`;

/** `/ws/questionnaires/import`: import a questionnaire. Same fields, validation and service call as the dialog it replaces. */
export function ImportFormPage() {
  const L = useLayer(); const go = useGo();
  const [due0] = useState(() => (API_ON ? new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10) : "2026-11-30")); // a real date in both modes
  const [name, setName] = useState(""); const [total, setTotal] = useState("120"); const [totalSet, setTotalSet] = useState(false); const [due, setDue] = useState(due0); const [questions, setQuestions] = useState("");
  const [err, setErr] = useState(""); const [qsErr, setQsErr] = useState(""); const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(0); // the length of a list refused as too long: the total stays that when the list is given in parts
  const pasted = questionsOf(questions).length; const totalNow = listTotal(totalSet || !pasted ? total : null, pasted, refused); // counted from the list until someone types it
  const dirty = !busy && (name !== "" || total !== "120" || due !== due0 || questions !== "");
  const { allowLeave } = useUnsavedGuard(dirty, L);
  const ref = useRef<HTMLInputElement>(null); useEffect(() => { ref.current?.focus(); }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = clampText(name, 160);
    if (!n) { setErr("Name is required."); ref.current?.focus(); return; }
    const tot = Math.min(100000, Math.max(1, parseInt(totalNow, 10) || 120));
    const qs = questionsOf(questions); // BP-036: refused with the reason, never cut
    const bad = questionsBlock(qs) ?? (qs.length > tot ? `You gave ${qs.length} questions for a questionnaire of ${tot}.` : null);
    if (bad) { setErr(""); setQsErr(bad); if (qs.length > QUESTIONS_MAX) setRefused(qs.length); document.getElementById("qi-qs")?.focus(); return; }
    setBusy(true);
    try {
      const dd = parseDay(due); // the demo stores dates as "30 Nov 2026", like its seeded rows
      await svc.importQuestionnaire(n, tot, clampText(API_ON || !dd ? due : fmtDay(dd), 40), qs);
      wsLog("questionnaire.imported", n, "Vendor"); allowLeave(); L.toast("Questionnaire imported"); bumpData();
      const made = DATA.questionnaires[0]; go(made ? `${LIST}/${encodeURIComponent(svc.qidOf(made))}` : LIST);
    } catch (x) { setBusy(false); setErr(""); L.toast(uiMessage(x) || FAIL_MSG, false); }
  };
  return (
    <Page title="Import questionnaire" sub="A customer's security questionnaire to answer from the library." back={back}>
      <div className="scroll rec-scroll"><form className="rec-form" onSubmit={submit} noValidate>
        <FormSection n={1} title="Questionnaire" note="Who sent it and how big it is.">
          <div className="field"><label htmlFor="qi-name">Name <Req /></label><input ref={ref} className="input" id="qi-name" maxLength={RECORD_TITLE_MAX} placeholder="e.g. Acme, CAIQ" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!err} aria-describedby={err ? "qi-err" : undefined} />{err ? <FormMessage id="qi-err">{err}</FormMessage> : null}</div>
          <div className="grid2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div className="field"><label htmlFor="qi-total">Total questions</label><input className="input" id="qi-total" type="number" min={1} max={100000} value={totalNow} onChange={(e) => { setTotal(e.target.value); setTotalSet(true); setQsErr(""); }} aria-describedby="qi-total-help" /><p className="field help" id="qi-total-help">Counted from your list. When more questions follow, enter the full number.</p></div>
            <div className="field"><label htmlFor="qi-due">Due</label><input className="input" id="qi-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          </div>
          <div className="field"><label htmlFor="qi-qs">The customer&apos;s questions (one per line)</label><textarea className="input" id="qi-qs" maxLength={QUESTIONS_TEXT_MAX} rows={5} style={{ resize: "vertical" }} value={questions} onChange={(e) => { setQuestions(e.target.value); setQsErr(""); }} aria-invalid={!!qsErr} aria-describedby={qsErr ? "qi-qs-err qi-qs-help" : "qi-qs-help"} />
            {qsErr ? <FormMessage id="qi-qs-err">{qsErr}</FormMessage> : null}
            <p className="field help" id="qi-qs-help">{QS_HELP} You can also add them later; nothing is drafted without them.</p></div>
        </FormSection>
        <FormActions><button type="button" className="btn btn-secondary" onClick={() => go(LIST)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>Import</button></FormActions>
      </form></div>
    </Page>
  );
}

/** BP-036: the customer's questions a questionnaire does not have yet, added after the ones it has, and the total corrected. The total never
 *  goes down unless the person types a lower one, and the form then says what is removed. */
export function AddQuestionsForm({ i, close, L }: { i: number; close: () => void; L: LayerApi }) {
  const q = DATA.questionnaires[i]; const known = svc.knownOf(q);
  const [text, setText] = useState(""); const [total, setTotal] = useState<string | null>(null); const [refused, setRefused] = useState(0); const [err, setErr] = useState(""); const [totalErr, setTotalErr] = useState(""); const [busy, setBusy] = useState(false);
  const was = svc.totalOf(q); const list = questionsOf(text); const totalNow = listTotal(total, known + list.length, Math.max(was, refused));
  const asked = total !== null || refused > Math.max(was, known + list.length) ? Math.trunc(Number(totalNow)) : undefined; // sent only when it is not the one the server works out
  const plan = questionsPlan(svc.answersOf(q) ?? [], known, list.length, was, asked); const lower = lowerTotalText(was, plan);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const bad = questionsBlock(list) ?? (list.length || plan.total !== was ? null : plan.refuse); if (bad) { setErr(bad); if (list.length > QUESTIONS_MAX) setRefused(known + list.length); document.getElementById("aq-qs")?.focus(); return; }
    if (plan.refuse) { setTotalErr(plan.refuse); document.getElementById("aq-total")?.focus(); return; }
    setBusy(true);
    try { const r = await svc.addQuestions(i, list, asked); L.toast(r.added ? `${r.added} question${r.added === 1 ? "" : "s"} added` : `Total changed to ${r.total}`); bumpData(); close(); }
    catch (x) { setErr(uiMessage(x)); setBusy(false); }
  };
  return (
    <form onSubmit={submit} noValidate>
      <p className="field help" style={{ marginTop: 0 }}>{known ? `The questionnaire has questions 1 to ${known}. These follow, in order.` : "Paste them in the customer's order, from question 1."} Earlier drafts are made again for the real questions; what a person wrote stays as a suggestion to accept.</p>
      <div className="field"><label htmlFor="aq-qs">Questions (one per line)</label><textarea className="input" id="aq-qs" maxLength={QUESTIONS_TEXT_MAX} data-focus rows={8} style={{ resize: "vertical" }} value={text} onChange={(e) => { setText(e.target.value); setErr(""); setTotalErr(""); }} aria-invalid={!!err} aria-describedby={err ? "aq-err aq-help" : "aq-help"} />
        {err ? <FormMessage id="aq-err">{err}</FormMessage> : null}
        <p className="field help" id="aq-help">{QS_HELP} Leave this empty to change only the total.</p></div>
      <div className="field"><label htmlFor="aq-total">Total questions in the questionnaire</label><input className="input" id="aq-total" type="number" min={1} max={100000} value={totalNow} onChange={(e) => { setTotal(e.target.value); setErr(""); setTotalErr(""); }} aria-invalid={!!totalErr} aria-describedby={totalErr ? "aq-total-err aq-total-help" : "aq-total-help"} />
        {totalErr ? <FormMessage id="aq-total-err">{totalErr}</FormMessage> : null}
        <p className="field help" id="aq-total-help">It stays at {was} unless you paste more or change it. Raise it when more questions follow; lower it when the customer&apos;s list is shorter.</p>
        <div role="status">{lower ? <p className="field help" style={{ display: "flex", gap: 6, alignItems: "center" }}><Icon name="alert" /><span>{lower}</span></p> : null}</div></div>
      <LayerFoot><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>{list.length || total === null ? "Add questions" : "Change the total"}</button></LayerFoot>
    </form>
  );
}

/** `/ws/questionnaires/answer`: add an answer to the library. It is unverified until a different admin or owner verifies it. */
/** GAP-052: edit a library answer (from its drawer). A verified answer is unverified until a different admin or owner verifies it again,
 *  and a public one leaves the public page meanwhile; the dialog says so before saving. */
export function EditAnswerForm({ i, L }: { i: number; L: LayerApi }) {
  const cur = ANSWER_LIB[i];
  const [q, setQ] = useState(cur?.q ?? ""); const [a, setA] = useState(cur?.a ?? ""); const [err, setErr] = useState(""); const [errField, setErrField] = useState<"" | "q" | "a">("");
  useEffect(() => { if (errField) document.getElementById("qe-" + errField)?.focus(); }, [errField, err]);
  if (!cur) return <p style={{ margin: 0 }}>This answer is no longer in the library.</p>;
  const inv = (f: string) => ({ "aria-invalid": !!err && errField === f, "aria-describedby": err && errField === f ? "qe-err" : undefined });
  const errMsg = (f: string) => (err && errField === f ? <FormMessage id="qe-err">{err}</FormMessage> : null);
  const save = async () => {
    const qq = clampText(q, 300), aa = clampText(a, 2000);
    if (!qq) { setErrField("q"); setErr("Question is required."); return; }
    if (!aa) { setErrField("a"); setErr("Answer is required."); return; }
    if (qq === cur.q && aa === cur.a) { L.closeLayer(); return; }
    try {
      const r = await svc.editAnswer(i, qq, aa);
      L.closeLayer(); L.toast(r.wasVerified ? "Answer saved; it is unverified until a different admin or owner verifies it again" : "Answer saved"); bumpData();
    } catch (x) { L.toast(uiMessage(x) || FAIL_MSG, false); }
  };
  return (
    <>
      <div>
        {cur.verified ? <p className="field help" role="note" style={{ margin: "0 0 12px" }}>{svc.shownOf(cur) === "public" ? "This answer is public. Saving a change takes it off your public Trust Center page until a different admin or owner verifies it again and its new wording is published again." : "This answer is verified. Saving a change makes it unverified until a different admin or owner verifies it again."}</p> : null}
        <div className="field"><label htmlFor="qe-q">Question <Req /></label><input className="input" id="qe-q" data-focus maxLength={300} value={q} onChange={(e) => { setQ(e.target.value); setErr(""); }} {...inv("q")} />{errMsg("q")}</div>
        <div className="field"><label htmlFor="qe-a">Answer <Req /></label><textarea className="input" id="qe-a" rows={6} maxLength={2000} style={{ resize: "vertical" }} value={a} onChange={(e) => { setA(e.target.value); setErr(""); }} {...inv("a")} />{errMsg("a")}</div>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button><button className="btn btn-primary" onClick={save}>Save changes</button></LayerFoot>
    </>
  );
}
export function AddAnswerPage() {
  const L = useLayer(); const go = useGo();
  const [q, setQ] = useState(""); const [a, setA] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const dirty = !busy && (q !== "" || a !== "");
  const { allowLeave } = useUnsavedGuard(dirty, L);
  const ref = useRef<HTMLInputElement>(null); useEffect(() => { ref.current?.focus(); }, []);
  /** Which field the message is about: it sits under that field, which alone is marked invalid and gets focus. */
  const [errField, setErrField] = useState<"" | "q" | "a">("");
  useEffect(() => { if (errField) document.getElementById("qa-" + errField)?.focus(); }, [errField, err]);
  const errMsg = (f: string) => (err && errField === f ? <FormMessage id="qa-err">{err}</FormMessage> : null);
  const inv = (f: string) => ({ "aria-invalid": !!err && errField === f, "aria-describedby": err && errField === f ? "qa-err" : undefined });
  const fieldErr = (f: "q" | "a", m: string) => { setErrField(f); setErr(m); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const qq = clampText(q, 300), aa = clampText(a, 2000);
    if (!qq) { fieldErr("q", "Question is required."); return; }
    if (!aa) { fieldErr("a", "Answer is required."); return; }
    setErrField("");
    setBusy(true);
    try {
      await svc.addAnswer(qq, aa);
      wsLog("answer.added", qq.slice(0, 40), "Vendor"); allowLeave(); L.toast("Answer added to library");
      setModState("questionnaires.view", "library"); bumpData(); go(LIST);
    } catch (x) { setBusy(false); setErr(""); L.toast(uiMessage(x) || FAIL_MSG, false); }
  };
  return (
    <Page title="Add answer" sub="A new answer is unverified until a different admin or owner verifies it. It is internal unless it is made public, which needs a second approval." back={back}>
      <div className="scroll rec-scroll"><form className="rec-form" onSubmit={submit} noValidate>
        <FormSection n={1} title="Question and answer">
          <div className="field"><label htmlFor="qa-q">Question <Req /></label><input ref={ref} className="input" id="qa-q" maxLength={300} placeholder="e.g. Do you run background checks?" value={q} onChange={(e) => { setQ(e.target.value); setErr(""); }} {...inv("q")} />{errMsg("q")}</div>
          <div className="field"><label htmlFor="qa-a">Answer <Req /></label><textarea className="input" id="qa-a" rows={5} maxLength={2000} style={{ resize: "vertical" }} value={a} onChange={(e) => { setA(e.target.value); setErr(""); }} {...inv("a")} />{errMsg("a")}</div>
        </FormSection>
        {err && !errField ? <FormMessage id="qa-err">{err}</FormMessage> : null}
        <FormActions><button type="button" className="btn btn-secondary" onClick={() => go(LIST)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>Add to library</button></FormActions>
      </form></div>
    </Page>
  );
}

/** Phase 4f (review section 6.4): who works on a questionnaire. Admins and owners choose among the members who work on questionnaires; a Member
 *  then sees only the questionnaires they wrote, edited or were given (the server decides). The dialog shows the people it is assigned to now,
 *  with the person's own ticks on top. Someone who cannot work on questionnaires now stays on the list until they are taken off. */
export function AssignForm({ qid, close, L }: { qid: string; close: () => void; L: LayerApi }) {
  useData(); const listed = useMembers(); const members = (API_ON ? listed : svc.demoMembers()).filter((m) => ["admin", "owner", "employee"].includes(m.role));
  const [ticks, setTicks] = useState<Record<string, boolean>>({}); // what the person changed, by member id: two people may share a name
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const at = () => DATA.questionnaires.findIndex((x) => svc.qidOf(x) === qid); const now = (): svc.Assignee[] => DATA.questionnaires[at()]?.assignees ?? [];
  const current = now(); const was = current.map((x) => x.id); const offered = members.map((m) => ({ id: m.id, name: m.name, note: "" }));
  const people = [...offered, ...current.filter((x) => !members.some((m) => m.id === x.id)).map((x) => ({ ...x, note: "Cannot work on questionnaires now. Stays on the list until you untick them." }))];
  const on = (id: string) => ticks[id] ?? was.includes(id); const picked = people.filter((x) => on(x.id));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      const r = await svc.assignQuestionnaire(at(), picked.map((m) => ({ id: m.id, name: m.name })), was);
      L.toast(r.assignees.length ? `Assigned to ${r.assignees.join(", ")}` : "No one is assigned now"); bumpData(); close();
    } catch (x) {
      setErr(assigneesStale(now(), was) ? "Somebody changed who this is assigned to since you opened it. The list now shows the people it is assigned to, with your changes. Check it and save again." : uiMessage(x)); setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      {err ? <FormMessage id="qa-err">{err}</FormMessage> : null}
      <fieldset className="field"><legend>Assigned to</legend>
        {members.length ? people.map((m) => (
          <div key={m.id} style={{ marginTop: 6 }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={on(m.id)} onChange={(e) => setTicks((t) => ({ ...t, [m.id]: e.target.checked }))} aria-describedby={m.note ? `qa-note-${m.id}` : undefined} />{m.name}
            </label>
            {m.note ? <p className="field help" id={`qa-note-${m.id}`} style={{ margin: "2px 0 0 24px" }}><Icon name="alert" /> {m.note}</p> : null}
          </div>
        )) : <p className="field help">Loading members…</p>}
        <p className="field help">A Member sees only the questionnaires they wrote, worked on or were given. Admins and owners see them all.</p>
      </fieldset>
      <LayerFoot><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy || !members.length}>{busy ? "Saving…" : "Save"}</button></LayerFoot>
    </form>
  );
}
