import { useState, useSyncExternalStore } from "react";
import { Empty, FormMessage, Icon, Page, StatusChip } from "@/components/ui";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { wsLog } from "@/lib/audit";
import { clampText } from "@/lib/security";
import { DEMO_VENDOR_Q_TIER, VENDOR_Q, setVendorAnswer } from "@/lib/trustData";
import { presetText } from "@/lib/vendorPolicy";
import * as svc from "@/features/questionnaires/services/questionnaires";
import { API_ON } from "@/lib/rbac";
import { g4Meta, type WsVendorQ } from "@/services/ws";
import { AnswerConflict } from "@/components/kit/AnswerConflict";
import { conflictIds } from "@/lib/answerRevisions";
import { blanks, memberSheets, pickAnswer, savedAt, sendAnswers, sheetOf, shownAnswers, typeAnswer } from "./lib/memberAnswers";

const FAIL = "Something went wrong. Please try again.";
const MAXLEN = 4000;
const PORTAL_TITLE = "Security questionnaires";
const PORTAL_SUB = "Questionnaires your customers sent you to answer";
/** Error summary above the submit buttons; each missing answer is also marked under its question. */
function MissingSummary({ n }: { n: number }) {
  return n ? <div style={{ margin: "12px 0 0" }}><FormMessage id="vq-sum">{n === 1 ? "1 required question still needs an answer." : `${n} required questions still need answers.`} They are marked below their question.</FormMessage></div> : null;
}
const focusFirst = (miss: number[]) => { if (miss.length) document.getElementById("vq-" + miss[0])?.focus(); };

/** Vendor role view of Questionnaires (source vendorPortal / vendorSaveDraft / vendorSubmit, lines 3460-3467). */
export default function VendorPortal({ L }: { L: LayerApi }) { return API_ON ? <VendorPortalLive L={L} /> : <VendorPortalDemo L={L} />; }

/** Production: the questionnaires a customer sent to this member (role Vendor), answered here and locked once submitted. */
function VendorPortalLive({ L }: { L: LayerApi }) {
  const list = useSyncExternalStore(g4Meta.subscribe, () => g4Meta.get().assigned, () => g4Meta.get().assigned);
  const open = useSyncExternalStore(memberSheets.subscribe, () => memberSheets.get().open, () => ""); const setOpen = (id: string) => memberSheets.set({ open: id });
  const q = list.find((x) => x.id === open) ?? list.find((x) => x.status !== "Submitted") ?? list[0];
  return (
    <Page mod="questionnaires" title={PORTAL_TITLE} sub={PORTAL_SUB} acts={<span className="tag"><Icon name="access" />Vendor portal</span>}>
      <div className="scroll" style={{ overflow: "auto" }}><div style={{ maxWidth: 760, margin: "0 auto" }}>
        {!list.length ? <Empty icon="questionnaires" title="No questionnaires yet">When a customer sends you a security questionnaire, it appears here.</Empty> : null}
        {list.length > 1 ? <div className="btngrp" data-tour="questionnaires-portal-list" style={{ marginBottom: 12, flexWrap: "wrap" }}>{list.map((x) => <button key={x.id} className={`btn sm ${x.id === q?.id ? "btn-primary" : "btn-secondary"}`} onClick={() => setOpen(x.id)}>{x.customer}: {x.vendor} ({x.status})</button>)}</div> : null}
        {q ? <AssignedForm key={q.id + q.status} q={q} L={L} /> : null}
      </div></div>
    </Page>
  );
}
/** The same questionnaire may be open elsewhere: a save sends only the answers changed here, each with the revision it was based on, and an
 *  answer that changed meanwhile is shown next to the person's own, to choose. What was typed is kept in ./lib/memberAnswers.ts, since a save
 *  reloads the data and rebuilds this screen. */
function AssignedForm({ q, L }: { q: WsVendorQ; L: LayerApi }) {
  const sheet = useSyncExternalStore(memberSheets.subscribe, () => sheetOf(q.id), () => sheetOf(q.id));
  const locked = q.status === "Submitted"; const edits = locked ? {} : sheet.edits; const miss = sheet.miss; const submitting = sheet.busy === "submitting";
  const ans = shownAnswers(q, sheet); const answered = ans.filter((a) => a.trim()).length;
  const waiting = conflictIds(edits); const dirty = Object.values(edits).some((e) => e.dirty);
  const run = async (submit: boolean, msg: string) => {
    const r = await sendAnswers(q.id, submit);
    if (r.ok) { L.toast(msg); return; }
    if (r.message) L.toast(r.message, false);
    if (r.miss.length) window.setTimeout(() => focusFirst(r.miss), 0); // after the fields are open again
  };
  const choose = (i: number, mine: boolean) => { pickAnswer(q, i, mine); window.setTimeout(() => document.getElementById("vq-" + i)?.focus(), 0); };
  return (
    <>
      <div className="card" data-tour="questionnaires-portal" style={{ background: "var(--accent-weak)", borderColor: "transparent", marginBottom: 14 }}><div className="c-body" style={{ padding: 18 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><div style={{ fontWeight: 600, fontSize: "var(--type-title-lg-size)" }}>Security questionnaire — {q.customer}</div><StatusChip s={locked ? "Complete" : q.status === "Reopened" ? "Review" : "Pending"} /></div>
        <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", marginTop: 2 }}>About {q.vendor}, sent {q.at} by {q.sentBy}. {answered}/{q.questions.length} answered.</div>
        {q.status === "Reopened" && q.note ? <p className="field help" style={{ margin: "8px 0 0" }}>Clarification requested: {q.note}</p> : null}
        {locked ? <p className="field help" style={{ margin: "8px 0 0" }}>Submitted {q.submittedAt}. Your customer can reopen it if they need more.</p> : null}
      </div></div>
      {q.questions.map((x, i) => (
        <div className="card" key={i} style={{ marginBottom: 10 }}><div className="c-body">
          <label htmlFor={"vq-" + i} style={{ display: "block", fontWeight: 500, marginBottom: 6 }}>{i + 1}. {x.q} {x.required ? <span style={{ color: "var(--bad-ink)" }}>*</span> : <span className="meta">(optional)</span>}</label>
          {edits[i]?.conflict ? <AnswerConflict name={`question ${i + 1}`} saved={savedAt(q, sheet, i) || "No answer"} mine={edits[i].value || "No answer"} onSaved={() => choose(i, false)} onMine={() => choose(i, true)} /> : null}
          <textarea className="input" id={"vq-" + i} rows={2} maxLength={MAXLEN} readOnly={locked || submitting || edits[i]?.conflict} style={{ resize: "vertical" }} value={ans[i] ?? ""} onChange={(e) => typeAnswer(q, i, e.target.value.slice(0, MAXLEN))} placeholder="Your answer…"
            aria-invalid={!!miss?.includes(i) && !ans[i]?.trim()} aria-describedby={miss?.includes(i) && !ans[i]?.trim() ? "vq-" + i + "-err" : undefined} />
          {miss?.includes(i) && !ans[i]?.trim() ? <FormMessage id={"vq-" + i + "-err"}>This question needs an answer.</FormMessage> : null}
        </div></div>
      ))}
      {!locked ? <MissingSummary n={(miss || []).filter((i) => !ans[i]?.trim()).length} /> : null}
      {!locked ? <div data-tour="questionnaires-portal-submit" style={{ display: "flex", gap: 8, margin: "12px 0 24px", flexWrap: "wrap" }}>
        <button className="btn btn-secondary" disabled={waiting.length > 0 || submitting} onClick={() => run(false, "Draft saved")}><Icon name="check" />Save draft</button>
        <button className="btn btn-primary" disabled={waiting.length > 0 || submitting} onClick={() => run(true, "Questionnaire submitted to " + q.customer)}><Icon name="check" />Submit to {q.customer}</button>
        <span role="status" className="t-body-sm" style={{ alignSelf: "center", color: "var(--muted)" }}>{submitting ? "Submitting…" : sheet.busy ? "Saving…" : dirty ? "You have changes that are not saved yet." : ""}</span>
      </div> : null}
    </>
  );
}

function VendorPortalDemo({ L }: { L: LayerApi }) {
  const [ans, setAns] = useState<string[]>(() => VENDOR_Q.map((q) => q.a));
  const answered = ans.filter((a) => a.trim()).length;
  const total = VENDOR_Q.length;
  // source mutated VENDOR_Q[i].a on every input event
  const set = (i: number, v: string) => { const n = v.slice(0, MAXLEN); setVendorAnswer(i, n); setAns((p) => p.map((x, j) => (j === i ? n : x))); };
  const clean = () => ans.map((a) => clampText(a, MAXLEN));
  const [miss, setMiss] = useState<number[] | null>(null);
  const saveDraft = async () => { try { await svc.saveVendorAnswers(clean()); L.toast("Draft saved"); } catch { L.toast(FAIL, false); } };
  const submit = async () => {
    try {
      const missing = await svc.submitVendorQuestionnaire(clean());
      if (missing) { const m = blanks(VENDOR_Q, ans); setMiss(m); focusFirst(m); return; }
      setMiss(null);
      wsLog("vendor.questionnaire.submitted", "ACME security questionnaire", "Vendor");
      L.toast("Questionnaire submitted to ACME Ltd");
    } catch { L.toast(FAIL, false); }
  };
  return (
    <Page mod="questionnaires" title={PORTAL_TITLE} sub={PORTAL_SUB} acts={<span className="tag"><Icon name="access" />Vendor portal</span>}>
      <div className="scroll" style={{ overflow: "auto" }}><div style={{ maxWidth: 760, margin: "0 auto" }}>
        <div className="card" data-tour="questionnaires-portal" style={{ background: "var(--accent-weak)", borderColor: "transparent", marginBottom: 14 }}><div className="c-body" style={{ padding: 18 }}>
          <div style={{ fontWeight: 600, fontSize: "var(--type-title-lg-size)" }}>Security questionnaire — ACME Ltd</div>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)", marginTop: 2 }}>Requested from your organisation: {presetText(DEMO_VENDOR_Q_TIER)}. {answered}/{total} answered.</div>
          <div className="bar-track" style={{ marginTop: 10 }}>{answered > 0 ? <span className="bar-fill" style={{ width: `${Math.round((answered / total) * 100)}%`, background: "var(--accent)" }}></span> : null}</div>
        </div></div>
        {VENDOR_Q.map((q, i) => (
          <div className="card" key={i} style={{ marginBottom: 10 }}><div className="c-body">
            <label htmlFor={"vq-" + i} style={{ display: "block", fontWeight: 500, marginBottom: 6 }}>{i + 1}. {q.q} {q.required ? <span style={{ color: "var(--bad-ink)" }}>*</span> : <span className="meta">(optional)</span>}</label>
            <textarea className="input" id={"vq-" + i} rows={2} maxLength={MAXLEN} style={{ resize: "vertical" }} value={ans[i] ?? ""} onChange={(e) => set(i, e.target.value)} placeholder="Your answer…"
              aria-invalid={!!miss?.includes(i) && !ans[i]?.trim()} aria-describedby={miss?.includes(i) && !ans[i]?.trim() ? "vq-" + i + "-err" : undefined} />
            {miss?.includes(i) && !ans[i]?.trim() ? <FormMessage id={"vq-" + i + "-err"}>This question needs an answer.</FormMessage> : null}
          </div></div>
        ))}
        <MissingSummary n={(miss || []).filter((i) => !ans[i]?.trim()).length} />
        <div data-tour="questionnaires-portal-submit" style={{ display: "flex", gap: 8, margin: "12px 0 24px", flexWrap: "wrap" }}>
          <button className="btn btn-secondary" onClick={saveDraft}><Icon name="check" />Save draft</button>
          <button className="btn btn-primary" onClick={submit}><Icon name="check" />Submit to ACME Ltd</button>
        </div>
      </div></div>
    </Page>
  );
}
