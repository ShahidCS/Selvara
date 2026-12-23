import { RECORD_TITLE_MAX } from "@/lib/rulesWs";
import { API_ON } from "@/lib/rbac";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FormActions, FormMessage, FormSection, Page } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { ANSWER_LIB } from "@/lib/trustData";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { bumpData, setModState } from "@/lib/store";
import { useGo } from "@/lib/route";
import { clampText } from "@/lib/security";
import { FAIL_MSG, fmtDay, parseDay, uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/questionnaires/services/questionnaires";
import { useMembers } from "@/components/kit/MemberSelect";

const LIST = "/ws/questionnaires";
const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
const back = { href: LIST, label: "Questionnaires" };

/** `/ws/questionnaires/import`: import a questionnaire. Same fields, validation and service call as the dialog it replaces. */
export function ImportFormPage() {
  const L = useLayer(); const go = useGo();
  const [due0] = useState(() => (API_ON ? new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10) : "2026-11-30")); // a real date in both modes
  const [name, setName] = useState(""); const [total, setTotal] = useState("120"); const [due, setDue] = useState(due0); const [questions, setQuestions] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const dirty = !busy && (name !== "" || total !== "120" || due !== due0 || questions !== "");
  const { allowLeave } = useUnsavedGuard(dirty, L);
  const ref = useRef<HTMLInputElement>(null); useEffect(() => { ref.current?.focus(); }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = clampText(name, 160);
    if (!n) { setErr("Name is required."); ref.current?.focus(); return; }
    const tot = Math.min(100000, Math.max(1, parseInt(total, 10) || 120));
    setBusy(true);
    try {
      const dd = parseDay(due); // the demo stores dates as "30 Nov 2026", like its seeded rows
      const qs = questions.split(/\r?\n/).map((x) => clampText(x, 300)).filter(Boolean).slice(0, 1000);
      if (qs.length > tot) { setBusy(false); setErr(`You gave ${qs.length} questions for a questionnaire of ${tot}.`); return; }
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
            <div className="field"><label htmlFor="qi-total">Total questions</label><input className="input" id="qi-total" type="number" min={1} max={100000} value={total} onChange={(e) => setTotal(e.target.value)} /></div>
            <div className="field"><label htmlFor="qi-due">Due</label><input className="input" id="qi-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          </div>
          {API_ON ? <div className="field"><label htmlFor="qi-qs">Questions (optional, one per line)</label><textarea className="input" id="qi-qs" rows={5} maxLength={300000} style={{ resize: "vertical" }} value={questions} onChange={(e) => setQuestions(e.target.value)} aria-describedby="qi-qs-help" />
            <p className="field help" id="qi-qs-help">Each answer is drafted from the library answer to the same question. Without questions, the library&apos;s answers are drafted in order.</p></div> : null}
        </FormSection>
        <FormActions><button type="button" className="btn btn-secondary" onClick={() => go(LIST)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>Import</button></FormActions>
      </form></div>
    </Page>
  );
}

/** `/ws/questionnaires/answer`: add an answer to the library. It is unverified until a different admin or owner verifies it. */
/** GAP-052: edit a library answer (from its drawer). A verified answer leaves the public Trust Center chatbot until a different admin or
 *  owner verifies it again; the dialog says so before saving. */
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
        {cur.verified ? <p className="field help" role="note" style={{ margin: "0 0 12px" }}>This answer is verified and published to your public Trust Center chatbot. Saving a change unpublishes it until a different admin or owner verifies it again.</p> : null}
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
    <Page title="Add answer" sub="A new answer is unverified until a different admin or owner verifies it; verified answers feed the public Trust Center chatbot." back={back}>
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
 *  then sees only the questionnaires they wrote, edited or were given (the server decides). */
export function AssignForm({ i, current, close, L }: { i: number; current: string[]; close: () => void; L: LayerApi }) {
  const members = useMembers().filter((m) => ["admin", "owner", "employee"].includes(m.role));
  const [picked, setPicked] = useState<string[]>(() => members.filter((m) => current.includes(m.name)).map((m) => m.id));
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      const names = members.filter((m) => picked.includes(m.id)).map((m) => m.name);
      await svc.assignQuestionnaire(i, picked, names);
      L.toast(names.length ? `Assigned to ${names.join(", ")}` : "No one is assigned now"); bumpData(); close();
    } catch (x) { setErr(uiMessage(x)); setBusy(false); }
  };
  return (
    <form onSubmit={submit} noValidate>
      {err ? <FormMessage id="qa-err">{err}</FormMessage> : null}
      <fieldset className="field"><legend>Assigned to</legend>
        {members.length ? members.map((m) => (
          <label key={m.id} style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
            <input type="checkbox" checked={picked.includes(m.id)} onChange={() => toggle(m.id)} />{m.name}
          </label>
        )) : <p className="field help">Loading members…</p>}
        <p className="field help">A Member sees only the questionnaires they wrote, worked on or were given. Admins and owners see them all.</p>
      </fieldset>
      <LayerFoot><button type="button" className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></LayerFoot>
    </form>
  );
}
