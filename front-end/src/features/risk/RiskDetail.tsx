/* Risk detail / lifecycle panel (source renderRiskDetail + riskSetScore..riskClose, lines 2606-2707).
 * Authority actions (submit / approve / accept) are gated by riskCanEdit / riskCanApprove exactly as in the source; the services re-check
 * the role, but the real API must enforce it and must also enforce segregation of duties (see docs/guides/checklist/risk.md). */
import { LinkedIncidents } from "@/components/kit/LinkedIncidents";
import { useEffect, useRef, useState } from "react";
import { useHeldVersion } from "@/hooks/useRecordField";
import { ExplainCard } from "@/components/kit/ExplainCard";
import { explainRisk } from "@/lib/insights";
import { Chip, Icon, StatusChip, Stepper, Empty, When, RecordStamps, Select, IconAction } from "@/components/ui";
import { openActivity, useCanSeeActivity } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";
import { API_ON } from "@/lib/rbac";
import { useLayer } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import {
  ACCEPT_AUTH, Ib, Lb, RISK_PARTIES, RISK_SCORE_FIELDS, expiresSoon, isoInDays, rband, riskAcceptState, riskAcceptWaits, riskCanApprove, riskCanEdit, riskCtrl, riskCtrlArchived, riskFindR, riskMapped, riskOpen, riskPriority,
  riskScoreEffect, riskScoresOf, sCur, sInh, sRes, type RiskScores,
} from "@/lib/risk";
import { askReason } from "@/components/kit/ReasonDialog";
import { RISK_REVIEW_ASK } from "@/lib/riskReview";
import { formatDay } from "@/lib/format";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { bumpData, setModState, useApp, useData } from "@/lib/store";
import { SOD, getActor, hasRole, isMe, sodReason } from "@/lib/sod";
import { ROLE_LABEL } from "@/lib/rules";
import { RISK_BOARD_LABEL, RISK_EXPIRED_SUBMIT, riskAuthorityText, riskContentBlock, riskWhoAcceptsText } from "@/lib/rulesWs";
import { BOARD_BODIES, acceptDays, riskNeedsBoard } from "@/lib/riskBoard";
import { safeFileName } from "@/lib/security";
import { useOpenControl } from "@/features/controls";
import { attemptR } from "./util";
import * as svc from "@/features/risk/services/risks";
import { acceptMonths, ownerMayAccept, riskAcceptRecordedText } from "@/lib/riskData";
import { riskOpenActions } from "@/lib/risk";
import { unlessTyped } from "@/lib/unlessTyped";
import { BandPill, Req, RiskStatusChip } from "./RiskBits";
import { AddActionForm, CancelActionForm, ChangeOwnerForm, EditRiskForm, REVIEW_RESET_TOAST } from "./RiskForms";
import { K_SEL } from "./nav";

/* eslint-disable @typescript-eslint/no-explicit-any */
const box: React.CSSProperties = { border: "1px solid var(--line)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 8 };
/** GAP-034: who an acceptance at residual 15 or less names: the person recording it and their app role (the server derives the same). */
const recorderLabel = () => { const a = getActor(); return `${a.name}, ${ROLE_LABEL[a.base] ?? a.roleName}`; };

const errStyle: React.CSSProperties = { color: "var(--bad-ink)", fontSize: "var(--type-label-md-size)", fontWeight: 600 };
function AcceptForm({ id, needAuth, scRes, block, onDone }: { id: string; needAuth: string; scRes: number; block: string | null; onDone: () => void }) {
  const L = useLayer();
  const board = riskNeedsBoard(scRes);
  const [until, setUntil] = useState(() => isoInDays(Math.min(180, acceptDays(acceptMonths())))); const [why, setWhy] = useState(""); const [comp, setComp] = useState(""); const [err, setErr] = useState("");
  const [ref, setRef] = useState(""); const [date, setDate] = useState(""); const [body, setBody] = useState<string>(BOARD_BODIES[0]); const [minutes, setMinutes] = useState(""); const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const submit = () => attemptR(L, async () => {
    const res = await svc.acceptRisk(id, { why, until, comp, board: board ? { ref, date, body, minutes, file } : undefined });
    if (!res.ok) { setErr(res.msg || ""); return; }
    setErr("");
    L.toast(res.pending ? riskAcceptRecordedText(res.awaiting) : "Risk " + id + " accepted"); onDone();
  });
  const off = !!block;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, border: "1px solid var(--line)", borderRadius: 12, padding: 12 }}>
      {board ? (
        <>
          <div style={{ fontSize: "var(--type-label-md-size)", color: "var(--warn-ink)", fontWeight: 600 }}>{RISK_BOARD_LABEL}, and this residual is {scRes}. The Board must have approved this acceptance. Enter the evidence; a second person verifies it before the acceptance takes effect.</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <label className="field" style={{ flex: "1 1 150px", margin: 0 }}><span className="flab">Board decision reference</span><input className="input" id="rk-bd-ref" maxLength={20} placeholder="BRD-2026-04" disabled={off} value={ref} onChange={(e) => setRef(e.target.value)} /></label>
            <label className="field" style={{ flex: "1 1 140px", margin: 0 }}><span className="flab">Decision date</span><input className="input" type="date" id="rk-bd-date" disabled={off} value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="field" style={{ flex: "1 1 170px", margin: 0 }}><span className="flab">Approving body</span><Select id="rk-bd-body" disabled={off} value={body} onChange={(e) => setBody(e.target.value)}>{BOARD_BODIES.map((b) => <option key={b}>{b}</option>)}</Select></label>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="field" style={{ flex: "2 1 220px", margin: 0 }}><span className="flab">Minutes reference or file name</span><input className="input" id="rk-bd-min" maxLength={120} disabled={off || !!file} value={file ? safeFileName(file.name) : minutes} onChange={(e) => setMinutes(e.target.value)} /></label>
            <label className="field" style={{ flex: "1 1 160px", margin: 0 }}><span className="flab">Or attach minutes (pdf, docx, png, jpg)</span><input className="input" type="file" id="rk-bd-file" accept=".pdf,.docx,.png,.jpg" disabled={off} onChange={(e) => { const f = e.target.files?.[0]; setFile(f ? { name: f.name, size: f.size } : null); }} /></label>
          </div>
          <p className="field help" style={{ margin: 0 }}>Only the file name is kept. The file itself is not read or stored here.</p>
        </>
      ) : (
        <dl id="rk-acc-auth" style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "2px 12px", fontSize: "var(--type-body-sm-size)" }}>
          <dt style={{ color: "var(--muted)" }}>Accepted by</dt><dd style={{ margin: 0 }} className="strong">{recorderLabel()}</dd>
          <dt style={{ color: "var(--muted)" }}>This rating requires</dt><dd style={{ margin: 0 }}>{riskAuthorityText(needAuth)}</dd>
        </dl>
      )}
      <label className="field" style={{ flex: "0 0 auto", margin: 0, maxWidth: 220 }}><span className="flab">Valid until (within the company maximum)</span><input className="input" type="date" id="rk-acc-until" disabled={off} value={until} onChange={(e) => setUntil(e.target.value)} /></label>
      <label className="field" style={{ margin: 0 }}><span className="flab">{board ? <>Reason (at least 20 characters) <Req /></> : <>Rationale <Req /></>}</span><textarea className="input" id="rk-acc-why" rows={2} maxLength={1000} disabled={off} style={{ resize: "vertical" }} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
      <label className="field" style={{ margin: 0 }}><span className="flab">Compensating controls</span><input className="input" id="rk-acc-comp" maxLength={500} disabled={off} value={comp} onChange={(e) => setComp(e.target.value)} /></label>
      <div id="rk-acc-err" role="alert" style={{ ...errStyle, display: err ? "block" : "none" }}>{err}</div>
      {block ? <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{block}</div> : null}
      <button className="btn btn-secondary sm" style={{ alignSelf: "flex-start" }} disabled={off} title={block || undefined} onClick={submit}>{board ? "Record Board evidence" : "Record acceptance"}</button>
    </div>
  );
}

/** The two decision buttons, their reasons for being off, and Withdraw for the person who recorded the acceptance. What may be done comes from
 *  the service (in production: the server's answer for this person). */
function DecideAcceptance({ r, field, approve, reject, onDecide }: { r: any; field: string; approve: string; reject: string; onDecide: (d: "approve" | "reject", reason: string) => Promise<svc.Res & { done: string }> }) {
  const L = useLayer(); const [reason, setReason] = useState("");
  const why = svc.acceptanceBlocks(r); const mine = isMe(r.pendingAcceptance.recordedBy);
  const fail = (res: svc.Res) => L.toast(res.msg || "Something went wrong. Please try again.", false);
  const decide = (d: "approve" | "reject") => attemptR(L, async () => {
    const res = await onDecide(d, reason); if (!res.ok) { fail(res); return; }
    L.toast(res.done); setReason(""); bumpData();
  });
  const withdraw = () => attemptR(L, async () => {
    const res = await svc.withdrawBoardEvidence(r.id); if (!res.ok) { fail(res); return; }
    L.toast(r.pendingAcceptance?.board ? "Board evidence withdrawn" : "Acceptance withdrawn"); bumpData();
  });
  const off = !!why.approve && !!why.reject; const texts = [...new Set([why.approve, why.reject].filter(Boolean))];
  return (
    <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label className="field" style={{ flex: "1 1 220px", margin: 0 }}><span className="flab">Reason (at least 10 characters)</span><input className="input" id={field} maxLength={300} disabled={off} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <button className="btn btn-primary btn-decide sm" disabled={!!why.approve} title={why.approve || undefined} onClick={() => decide("approve")}>{approve}</button>
        <button className="btn btn-secondary sm" disabled={!!why.reject} title={why.reject || undefined} onClick={() => decide("reject")}>{reject}</button>
        {mine ? <button className="btn btn-ghost sm" onClick={withdraw}>Withdraw</button> : null}
      </div>
      {texts.map((t) => <div key={t} style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{t}</div>)}
    </>
  );
}

/** Governance (0035): an acceptance the risk's owner recorded, waiting for a second-line person to concur. The server checks every rule. */
function ConcurBox({ r }: { r: any }) {
  const p = r.pendingAcceptance;
  const decide = async (d: "approve" | "reject", reason: string) => ({ ...(await svc.decideConcurrence(r.id, d, reason)), done: d === "approve" ? "You concurred. Risk " + r.id + " accepted." : "You did not concur. The acceptance did not take effect." });
  return (
    <div style={{ background: "var(--warn-bg)", borderRadius: 12, padding: 12, fontSize: "var(--type-body-sm-size)", display: "flex", flexDirection: "column", gap: 6 }}>
      <div><Chip cls="warn" icon="clock">{riskAcceptWaits(p)}</Chip></div>
      <div className="strong">Accepted by its owner, {p.by}</div>
      <div>Rationale: {p.note}</div>
      <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Valid until {p.until} · request {p.approvalId}. Your company lets the risk owner record its acceptance when a second-line person who did not own, edit or submit it concurs. It is not effective until then.</div>
      <DecideAcceptance r={r} field="rk-cc-reason" approve="Concur" reject="Do not concur" onDecide={decide} />
    </div>
  );
}

/** The decision on a waiting acceptance. A reason typed for one request belongs to it: the box starts again for another risk or request. */
function VerifyBox({ r }: { r: any }) {
  const p = r.pendingAcceptance; const Box = p.second ? SecondBox : p.ownerAccepted === "concurrence" ? ConcurBox : BoardVerifyBox;
  return <Box key={`${r.id}:${p.approvalId}`} r={r} />;
}

/** Phase 4d: an acceptance waiting for a second person (a Risk Committee member for a High residual). */
function SecondBox({ r }: { r: any }) {
  const p = r.pendingAcceptance; const committee = p.second === "committee";
  const decide = async (d: "approve" | "reject", reason: string) => ({ ...(await svc.decideSecondApproval(r.id, d, reason)), done: d === "approve" ? "Approved. Risk " + r.id + " accepted." : "Not approved. The acceptance did not take effect." });
  return (
    <div style={{ background: "var(--warn-bg)", borderRadius: 12, padding: 12, fontSize: "var(--type-body-sm-size)", display: "flex", flexDirection: "column", gap: 6 }}>
      <div><Chip cls="warn" icon="clock">{riskAcceptWaits(p)}</Chip></div>
      <div className="strong">Accepted by {p.by}</div>
      <div>Rationale: {p.note}</div>
      <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Valid until {p.until} · request {p.approvalId}. Your company asks a second person who did not own, edit, submit or record the risk to approve acceptances from this residual band{committee ? "; a High residual goes to the Risk Committee (on the Regulated plan, only its members decide)" : ""}. It is not effective until then.</div>
      <DecideAcceptance r={r} field="rk-sa-reason" approve="Approve" reject="Do not approve" onDecide={decide} />
    </div>
  );
}

function BoardVerifyBox({ r }: { r: any }) {
  const p = r.pendingAcceptance; const ev = p.board;
  const decide = async (d: "approve" | "reject", reason: string) => ({ ...(await svc.decideBoardEvidence(r.id, d, reason)), done: d === "approve" ? "Evidence verified. Risk " + r.id + " accepted." : "Evidence rejected. The acceptance did not take effect." });
  return (
    <div style={{ background: "var(--warn-bg)", borderRadius: 12, padding: 12, fontSize: "var(--type-body-sm-size)", display: "flex", flexDirection: "column", gap: 6 }}>
      <div><Chip cls="warn" icon="clock">{riskAcceptWaits(p)}</Chip></div>
      <div className="strong">{ev.body} decision {ev.ref} · {ev.date}</div>
      <div>Minutes: {ev.minutes}</div>
      <div>Reason: {p.note}</div>
      <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Recorded by {p.recordedBy} · valid until {p.until} · request {p.approvalId}. The acceptance is not effective until a second person verifies the evidence.</div>
      <DecideAcceptance r={r} field="rk-bd-reason" approve="Verify evidence" reject="Reject evidence" onDecide={decide} />
    </div>
  );
}

/* A6 (owner decision): changing a select only changes the draft. Nothing is saved until Save scores, which says that saving makes you the last
   editor (segregation of duties), and the toast offers Undo. A change that would withdraw an acceptance is confirmed first and cannot be undone. */
function ScoreCard({ id, label, lk, ik, was, fl, fi, canEdit, onSet }: { id: string; label: string; lk: number; ik: number; was: { lk: number; ik: number }; fl: string; fi: string; canEdit: boolean; onSet: (f: string, v: number) => void }) {
  const hint = (now: number, then: number) => (now !== then ? <span className="field help" style={{ margin: 0 }}>Saved: {then}</span> : null);
  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><strong style={{ fontSize: "var(--type-body-sm-size)" }}>{label}</strong><BandPill score={lk * ik} /></div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <label className="field" style={{ margin: 0 }}><span className="flab">Likelihood</span><Select id={`${id}-${fl}`} value={lk} disabled={!canEdit} onChange={(e) => onSet(fl, Number(e.target.value))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {Lb[n - 1]}</option>)}</Select>{hint(lk, was.lk)}</label>
        <label className="field" style={{ margin: 0 }}><span className="flab">Impact</span><Select id={`${id}-${fi}`} value={ik} disabled={!canEdit} onChange={(e) => onSet(fi, Number(e.target.value))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} · {Ib[n - 1]}</option>)}</Select>{hint(ik, was.ik)}</label>
      </div>
    </div>
  );
}
const GROUPS = [{ name: "Inherent", l: "l", i: "i" }, { name: "Current", l: "cl", i: "ci" }, { name: "Residual", l: "rl", i: "ri" }] as const;
/** "Inherent: Extreme (20) → Low (5)" for each group whose score changes. */
const scoreChanges = (a: RiskScores, b: RiskScores) => GROUPS.filter((g) => a[g.l] !== b[g.l] || a[g.i] !== b[g.i]).map((g) => {
  const x = a[g.l] * a[g.i], y = b[g.l] * b[g.i];
  return `${g.name}: ${rband(x).name} (${x}) → ${rband(y).name} (${y})`;
});
/** A refusal in the service's own words, shown in the confirm dialog (lib/grcSod uiMessage shows 4xx messages as they are). */
const refusal = (msg?: string) => Object.assign(new Error(msg || "Something went wrong. Please try again."), { status: 400 });

export default function RiskDetail({ id }: { id: string }) {
  useData();
  const L = useLayer(); const history = useCanSeeActivity("risk");
  const role = useApp((s) => s.role);
  const openCtrl = useOpenControl();
  const [mapSel, setMapSel] = useState(""); const [revNote, setRevNote] = useState(""); const [closeWhy, setCloseWhy] = useState("");
  // what is chosen or typed for one risk is not carried to the next one opened
  const [forId, setForId] = useState(id); if (forId !== id) { setForId(id); setMapSel(""); setRevNote(""); setCloseWhy(""); }
  const openId = useRef(id); useEffect(() => { openId.current = id; }, [id]);
  /** Clears what was sent from its field, only while the panel still shows this risk: what is chosen or typed for another one stays. */
  const sent = (set: (f: (now: string) => string) => void, text: string) => { if (openId.current === id) set(unlessTyped(text, "")); };
  const r = riskFindR(id);
  /* the score draft belongs to one risk: opening another risk starts clean */
  const [draft, setDraft] = useState<{ id: string; s: Partial<RiskScores>; from?: RiskScores; version?: number | null }>({ id, s: {} });
  const saved = r ? riskScoresOf(r) : null;
  const next: RiskScores | null = saved ? { ...saved, ...(draft.id === id ? draft.s : {}) } : null;
  const dirty = !!saved && !!next && RISK_SCORE_FIELDS.some((f) => next[f as keyof RiskScores] !== saved[f as keyof RiskScores]);
  useUnsavedGuard(dirty, L, { stays: true });
  // a score chosen here that somebody else changed meanwhile: saving is refused as a stale copy (hooks/useRecordField.ts)
  const behind = !!saved && draft.id === id && !!draft.from && (Object.keys(draft.s) as (keyof RiskScores)[]).some((f) => draft.from![f] !== saved[f] && draft.s[f] !== saved[f]);
  useHeldVersion(r, behind, draft.version ?? null);
  const closePanel = () => setModState<string | null>(K_SEL, null);
  if (!r) {
    return <section className="card"><div className="c-body" style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
      <span>Risk not found.</span><button className="btn btn-ghost sm" onClick={closePanel}><Icon name="x" />Close</button></div></section>;
  }
  /* GAP-030: a closed risk is final (the service refuses every change); an approved one goes back to Draft on a material change */
  const closed = r.status === "Closed";
  const canEdit = riskCanEdit(role) && !closed, canApprove = riskCanApprove(role);
  const scInh = sInh(r), scCur = sCur(r), scRes = sRes(r);
  const flow = ["Draft", "Submitted", "Approved"]; const curStep = r.review === "Changes requested" ? 0 : flow.indexOf(r.review);
  const links = (r.linked || []).map((cid: string) => ({ cid, c: riskCtrl(cid), old: riskCtrlArchived(cid) }));
  const failing = links.filter((x: any) => x.c && x.c.status !== "Pass");
  const acts: any[] = r.actions || []; const allDone = acts.length > 0 && acts.every((a) => a.done);
  const resBand = rband(scRes).name; const needAuth = ACCEPT_AUTH[resBand];
  const parties = RISK_PARTIES.filter((p) => p.links.includes(r.id));
  const checks: string[] = [];
  if (!riskMapped(r).length) checks.push(links.length ? "every mapped control is archived" : "no control mapped");
  if (scCur < scRes) checks.push("current exposure is below residual — re-check scores");
  if (!r.actions || !r.actions.length) if (r.treat === "Mitigate") checks.push("mitigate decision has no treatment actions");

  /* run a service call; on failure toast its message, on success log + toast + refresh */
  const run = <T extends svc.Res<any>>(fn: () => Promise<T>, ok: (res: T) => void) => attemptR(L, async () => {
    const res = await fn();
    if (!res.ok) { L.toast(res.msg || "Something went wrong. Please try again.", false); return; }
    ok(res); bumpData();
  });
  const sv = saved as RiskScores, nx = next as RiskScores;
  const setScore = (f: string, v: number) => setDraft((d) => { const own = d.id === id && d.from ? d : { s: {}, from: sv, version: typeof r._v === "number" ? r._v : null }; return { ...own, id, s: { ...own.s, [f]: v } }; });
  const discard = () => setDraft({ id, s: {} });
  const effect = riskScoreEffect(r, nx);
  const lockNote = isMe(r.lastEditedBy) ? null : "Saving makes you this risk's last editor, so a different person must then approve it, record its acceptance and close it.";
  /* Undo puts back the scores from before, only if nobody changed them since (the service checks `expect`). Undo is an edit too: you stay the last editor. */
  const undoScores = (before: RiskScores, after: RiskScores) => attemptR(L, async () => {
    const res = await svc.saveScores(r.id, before, { expect: after, undo: true });
    if (!res.ok) { L.toast(res.msg || "Something went wrong. Please try again.", false); return; }
    wsLog("risk.scored.reverted", r.id + " " + (res.changed || []).map((f) => f + "=" + (before as any)[f]).join(", "), "Risk"); bumpData();
    L.toast(res.invalidated ? "Score change undone for " + r.id + ". Acceptance withdrawn: " + res.invalidated + "." : "Score change undone for " + r.id, !res.invalidated);
  });
  const sendScores = async () => {
    const res = await svc.saveScores(r.id, nx);
    if (!res.ok) throw refusal(res.msg);
    wsLog("risk.scored", r.id + " " + (res.changed || []).map((f) => f + "=" + (nx as any)[f]).join(", "), "Risk");
    // a score chosen while the others were being saved stays, now starting from the saved ones
    setDraft((now) => {
      if (now.id !== id) return now;
      const s = now === draft ? {} : Object.fromEntries(Object.entries(now.s).filter(([f, v]) => v !== nx[f as keyof RiskScores]));
      return Object.keys(s).length ? { ...now, from: nx, s } : { id, s };
    }); bumpData();
    return res;
  };
  const saveScores = () => {
    const changes = scoreChanges(sv, nx);
    if (effect.withdraws) {
      askReason(L, { title: "Save scores and withdraw the acceptance?", label: "", danger: true, focusCancel: true,
        confirm: "Save and withdraw acceptance",
        intro: <>
          <ul style={{ margin: "0 0 8px", paddingLeft: 18 }}>{changes.map((c) => <li key={c}>{c}</li>)}</ul>
          <p style={{ margin: "0 0 8px" }}>The acceptance recorded by {r.acceptance?.by} is withdrawn because the {effect.withdraws}. The risk becomes Open again and a new acceptance has to be recorded.</p>
          {lockNote ? <p style={{ margin: "0 0 8px" }}>{lockNote}</p> : null}
          <p style={{ margin: 0 }}><strong>This cannot be undone.</strong></p>
        </>,
        run: async () => { const res = await sendScores(); return "Scores saved for " + r.id + ". The acceptance was withdrawn and the risk is Open again." + (res.reviewReset ? " " + REVIEW_RESET_TOAST : ""); } });
      return;
    }
    attemptR(L, async () => {
      const res = await sendScores();
      const after = { ...nx };
      L.toast("Scores saved for " + r.id + (lockNote ? ". You are now its last editor." : ".") + (res.reviewReset ? " " + REVIEW_RESET_TOAST : ""), "ok", { action: { label: "Undo", run: () => undoScores(res.before as RiskScores, after) } });
    });
  };
  const doMap = () => { const cid = mapSel; if (!cid) return; run(() => svc.mapControl(r.id, cid), (res) => { wsLog("risk.control.mapped", r.id + " ← " + cid, "Risk"); L.toast(cid + " mapped" + (res.reviewReset ? ". " + REVIEW_RESET_TOAST : "")); sent(setMapSel, mapSel); }); };
  const unmap = (cid: string) => run(() => svc.unmapControl(r.id, cid), (res) => { wsLog("risk.control.unmapped", r.id + " ✕ " + cid, "Risk"); L.toast(cid + " unmapped" + (res.reviewReset ? ". " + REVIEW_RESET_TOAST : "")); });
  const toggle = (ai: number) => run(() => svc.toggleAction(r.id, ai), (res) => wsLog("risk.action." + (res.done ? "done" : "reopened"), r.id + ": " + res.text, "Risk"));
  const submit = () => run(() => svc.submitRisk(r.id), () => { wsLog("risk.submitted", r.id, "Risk"); L.toast("Submitted for approval"); });
  const approve = () => run(() => svc.approveRisk(r.id), () => { wsLog("risk.approved", r.id, "Risk"); L.toast("Risk approved"); });
  const cancelAct = (ai: number, text: string) => L.openModal("Cancel treatment action", (close) => <CancelActionForm id={r.id} ai={ai} text={text} close={close} />);
  const approveBlock = sodReason("you edited or submitted this risk, so a different person must approve it", r.lastEditedBy, r.submittedBy);
  const closeBlock = svc.closeBlock(r);
  const openActs = riskOpenActions(r);
  const acState = riskAcceptState(r);
  const reqChanges = () => run(() => svc.requestChanges(r.id, revNote), () => { wsLog("risk.changes_requested", r.id, "Risk"); L.toast("Changes requested"); sent(setRevNote, revNote); });
  const reopen = () => run(() => svc.reopenRisk(r.id), () => { wsLog("risk.reopened", r.id, "Risk"); L.toast("Risk " + r.id + " reopened"); });
  const closeRisk = () => run(() => svc.closeRisk(r.id, closeWhy), () => { L.toast("Risk " + r.id + " closed"); sent(setCloseWhy, closeWhy); });
  const addAction = () => L.openModal("Add treatment action", (close) => <AddActionForm id={r.id} close={close} />);
  const ownerBlock = svc.ownerChangeBlock(r);
  /* BP-024: refused while the review or an acceptance waits for a decision (the button says why) */
  const contentBlock = riskContentBlock(r);
  /* while an acceptance waits for a decision, nothing it is decided on changes (the service refuses it; the buttons say why) */
  const waits = svc.acceptPendingBlock(r); const canChange = canEdit && !waits;
  /* the owner alone records a review that changed nothing: the scores, the approval and the last editor stay */
  const reviewBlock = svc.reviewBlock(r);
  const recordReview = () => askReason(L, { ...RISK_REVIEW_ASK, intro: <>Last reviewed on {formatDay(r.reviewed)}. Record that you reviewed <strong>{r.id} {r.title}</strong> and nothing changed. The scores and the approval stay as they are.</>,
    run: async (note) => { const res = await svc.recordReview(r.id, note); if (!res.ok) throw refusal(res.msg); return "Review recorded for " + r.id; } });
  const editContent = () => L.openModal("Edit risk", (close) => <EditRiskForm risk={r} close={close} />);
  const changeOwner = () => L.openModal("Change risk owner", (close) => <ChangeOwnerForm id={r.id} owner={String(r.owner)} approved={r.review === "Approved"} close={close} />);

  const mapOpts = DATA.controls.filter((c) => !(r.linked || []).includes(c.id));
  const reviewTone = r.review === "Approved" ? "ok" : r.review === "Submitted" ? "warn" : r.review === "Changes requested" ? "bad" : "neutral";

  const accBlock = svc.acceptPeopleBlock(r)
    || (riskNeedsBoard(scRes) && !hasRole(role, "admin") ? "Only a company admin can record Board-approved acceptance." : null) || svc.acceptRoleBlock(r);
  let acceptBlock: React.ReactNode = null;
  if (r.acceptance) {
    const exp: string | undefined = r.acceptance.until; const expired = r.status === "Expired"; const soon = !expired && expiresSoon(exp); const bd = r.acceptance.board;
    acceptBlock = (
      <>
        {expired ? <div role="status" data-testid="risk-acceptance-expired" style={{ display: "flex", gap: 6, alignItems: "flex-start", color: "var(--warn-ink)", fontSize: "var(--type-label-md-size)", fontWeight: 600 }}><Icon name="alert" />This acceptance expired on {exp}. The risk counts as open again: accept it again or reopen it.</div> : null}
        <div style={{ background: expired ? "var(--surface-2)" : "var(--accent-weak)", borderRadius: 12, padding: 12, fontSize: "var(--type-body-sm-size)" }}>
          <div className="strong">{expired ? "Was accepted by " : "Accepted by "}{r.acceptance.by}{bd ? <> <Chip cls="ok" icon="check">Board approved · {bd.ref} · {bd.date}</Chip></> : null}</div>
          {r.acceptance.required && !bd ? <div>The rating required: {riskAuthorityText(r.acceptance.required)}</div> : null}
          {bd ? <div>{bd.body} · minutes: {bd.minutes}{bd.verifiedBy ? " · evidence verified by " + bd.verifiedBy : ""}</div> : null}
          <div>Rationale: {r.acceptance.note}</div>
          {r.acceptance.comp ? <div>Compensating controls: {r.acceptance.comp}</div> : null}
          <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", marginTop: 4 }}>Recorded <When at={r.acceptance.at} />{r.acceptance.recordedBy ? " by " + r.acceptance.recordedBy + (r.acceptance.recordedRole ? ", " + r.acceptance.recordedRole : "") : ""}{exp ? (expired ? " · expired on " : " · valid until ") + exp : ""}{soon ? <> <span style={{ color: "var(--bad-ink)", fontWeight: 600 }}>(expires within 60 days)</span></> : null}</div>
          {riskNeedsBoard(scRes) && !bd ? <div role="alert" style={{ ...errStyle, marginTop: 4 }}>Residual {scRes} is above {SOD.RISK_BOARD_THRESHOLD} and this acceptance has no Board approval evidence.</div> : null}
        </div>
        {expired && r.pendingAcceptance ? <VerifyBox r={r} /> : null}
        {expired && !r.pendingAcceptance && canEdit ? <AcceptForm key={id + ":again:" + needAuth + ":" + riskNeedsBoard(scRes)} id={r.id} needAuth={needAuth} scRes={scRes} block={accBlock} onDone={bumpData} /> : null}
        {canEdit ? <button className="btn btn-secondary sm" style={{ alignSelf: "flex-start" }} onClick={reopen}><Icon name="back" />Reopen risk</button> : null}
      </>
    );
  } else if (r.pendingAcceptance) {
    acceptBlock = <VerifyBox r={r} />;
  } else if (canEdit && riskOpen(r)) {
    acceptBlock = (
      <>
        <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Residual is <strong>{resBand} ({scRes})</strong>. {riskNeedsBoard(scRes)
          ? <>{RISK_BOARD_LABEL}: <strong>Board approval evidence is required</strong> and a second person must verify it.</>
          : <>Lowest authority that can accept: <strong>{riskAuthorityText(needAuth)}</strong>. {RISK_BOARD_LABEL}; this residual is within it.</>} {riskWhoAcceptsText(riskNeedsBoard(scRes) ? "never" : ownerMayAccept())} Acceptance lasts at most {acceptMonths()} months.</div>
        {r.invalidatedAcceptance ? <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--warn-ink)" }}>Previous acceptance was withdrawn on {r.invalidatedAcceptance.invalidatedAt}: {r.invalidatedAcceptance.invalidatedReason}.</div> : null}
        <AcceptForm key={id + ":" + needAuth + ":" + riskNeedsBoard(scRes)} id={r.id} needAuth={needAuth} scRes={scRes} block={accBlock} onDone={bumpData} />
      </>
    );
  } else if (!canEdit && !closed) {
    acceptBlock = <p className="field help" style={{ margin: 0 }}>Read-only: your role cannot record risk acceptance.</p>;
  }

  let wf: React.ReactNode = null;
  if (closed) wf = null;
  else if (r.status === "Expired" && (r.review === "Draft" || r.review === "Changes requested")) {
    wf = <p className="field help" style={{ margin: 0 }}>{RISK_EXPIRED_SUBMIT}</p>; // GAP-033
  } else if (r.review === "Draft" || r.review === "Changes requested") {
    wf = canEdit ? <button className="btn btn-primary sm" disabled={!!waits} title={waits ?? undefined} onClick={submit}>Submit for approval</button> : <p className="field help" style={{ margin: 0 }}>Read-only: your role cannot submit risks for approval.</p>;
  } else if (r.review === "Submitted") {
    wf = canApprove ? (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", background: "var(--surface-2)", borderRadius: 12, padding: 12 }}>
        <label className="field" style={{ flex: "1 1 220px", margin: 0 }}><span className="flab">Note (required to request changes)</span><input className="input" id="rk-rev-note" maxLength={500} value={revNote} onChange={(e) => setRevNote(e.target.value)} /></label>
        <button className="btn btn-primary btn-decide sm" disabled={!!approveBlock} title={approveBlock || undefined} onClick={approve}>Approve</button><button className="btn btn-secondary sm" onClick={reqChanges}>Request changes</button>
        {approveBlock ? <span style={{ flexBasis: "100%", fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{approveBlock}</span> : null}
      </div>
    ) : <p className="field help" style={{ margin: 0 }}>Submitted for approval. Awaiting a company admin.</p>;
  }

  return (
    <section className="card"><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ minWidth: 0, flex: "1 1 420px" }}>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>{r.id} · {r.cat} · {r.register}{r.parent ? " · " + r.parent.id + " " + r.parent.title : ""}</div>
          <h2 style={{ margin: "2px 0 8px", fontSize: "var(--type-headline-md-size)", fontWeight: 400 }}>{r.title}</h2>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Chip cls={reviewTone}>{r.review}</Chip><RiskStatusChip s={r.status} />{acState === "Effective" && r.acceptance?.board ? <Chip cls="ok" icon="check">Board approved · {r.acceptance.board.ref} · {r.acceptance.board.date}</Chip> : null}{r.pendingAcceptance ? <Chip cls="warn" icon="clock">{acState}</Chip> : null}<BandPill score={scInh} label="Inherent" /><BandPill score={scCur} label="Current" /><BandPill score={scRes} label="Residual" /><span className="tag">Priority {riskPriority(r)}</span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)", maxWidth: 280, textAlign: "right" }}>Accountable <strong>{r.owner}</strong></div>
          {canEdit ? <IconAction icon="edit" label="Edit risk" sm disabled={!!contentBlock} title={contentBlock ?? undefined} onClick={editContent} /> : null}
          {!ownerBlock ? <IconAction icon="people" label="Change owner" sm disabled={!!waits} title={waits ?? undefined} onClick={changeOwner} /> : null}
          {reviewBlock !== undefined && !closed ? <IconAction icon="check" label="Record review" sm disabled={!!reviewBlock} title={reviewBlock ?? undefined} onClick={recordReview} /> : null}
          {history ? <IconAction icon="log" label="Activity" sm onClick={() => openActivity(L, "risk", r.id, `${r.id} ${r.title}`)} /> : null}
          <button className="btn btn-ghost sm" onClick={closePanel}><Icon name="x" />Close</button>
        </div>
      </div>
      <RecordStamps stamps={stampsOf("risk", r, API_ON)} />
      <Stepper label="Approval progress" steps={flow.map((s) => ({ key: s, label: s }))} current={Math.max(0, curStep)} />
      {r.desc ? <p style={{ margin: 0, fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)" }}>{r.desc}</p> : null}
      {failing.length ? <div role="alert" style={{ background: "var(--bad-bg)", color: "var(--bad-ink)", borderRadius: 10, padding: "10px 14px", fontSize: "var(--type-label-md-size)", fontWeight: 600, display: "flex", gap: 8, alignItems: "center" }}><Icon name="alert" style={{ flex: "0 0 auto" }} /><span>{failing.length} mapped control{failing.length > 1 ? "s are" : " is"} not passing ({failing.map((x: any) => x.cid).join(", ")}); current exposure relies on {failing.length > 1 ? "them" : "it"}.</span></div> : null}
      {checks.length ? <div style={{ background: "var(--warn-bg)", color: "var(--warn-ink)", borderRadius: 10, padding: "10px 14px", fontSize: "var(--type-body-sm-size)" }}><strong>Data quality:</strong> {checks.join("; ")}.</div> : null}
      {closed ? <p className="field help" role="note" style={{ margin: 0 }}><Icon name="check" /> This risk is closed, so it can no longer be changed. Its history stays.</p>
        : r.review === "Approved" && riskCanEdit(role) ? <p className="field help" role="note" style={{ margin: 0 }}>Approved{r.approvedBy ? " by " + r.approvedBy : ""}. Changing its title, description, category, treatment, scores, mapped controls, treatment actions or owner sends the review back to Draft for approval again.</p> : null}
      {waits && canEdit ? <p className="field help" role="note" style={{ margin: 0 }}><Icon name="clock" /> {waits} Until then its scores, mapped controls, treatment actions and owner stay as they are.</p> : null}
      {wf ? <div>{wf}</div> : null}
      <ExplainCard e={explainRisk(r)} record={{ mod: "risk", id: r.id }} />
      <LinkedIncidents kind="risk" id={r.id} />
      <div className="rgrid3">
        {GROUPS.map((g) => <ScoreCard key={g.name} id={r.id} label={g.name === "Inherent" ? "Inherent (before controls)" : g.name === "Current" ? "Current (with controls)" : "Residual (after treatment)"}
          lk={nx[g.l]} ik={nx[g.i]} was={{ lk: sv[g.l], ik: sv[g.i] }} fl={g.l} fi={g.i} canEdit={canChange} onSet={setScore} />)}
      </div>
      {dirty ? (
        <div role="group" aria-label="Unsaved score changes" style={{ ...box, borderColor: "var(--accent)" }}>
          <strong style={{ fontSize: "var(--type-body-sm-size)" }}>Unsaved score changes</strong>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: "var(--type-body-sm-size)" }}>{scoreChanges(sv, nx).map((c) => <li key={c}>{c}</li>)}</ul>
          {lockNote ? <div style={{ fontSize: "var(--type-caption-size)", color: "var(--ink-2)" }}>{lockNote}</div> : null}
          {effect.withdraws ? <div style={{ fontSize: "var(--type-label-md-size)", color: "var(--warn-ink)", fontWeight: 600 }}>Saving withdraws the acceptance: the {effect.withdraws}.</div> : null}
          <div className="btngrp"><button className="btn btn-primary sm" onClick={saveScores}>Save scores</button><button className="btn btn-ghost sm" onClick={discard}>Discard changes</button></div>
        </div>
      ) : null}
      <div className="rgrid2">
        <div style={box}><h3 style={{ margin: 0, fontSize: "var(--type-body-lg-size)" }}>Mapped platform controls</h3>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>The owner is alerted when a mapped control fails, because the current score relies on it.</div>
          {links.length ? links.map((x: any) => (
            <div key={x.cid} style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderTop: "1px solid var(--line)" }}>
              <button className="linkbtn" disabled={!x.c && !x.old} onClick={() => (x.c || x.old) && openCtrl(x.cid)} style={{ font: "inherit", background: "none", border: 0, textAlign: "left", cursor: x.c || x.old ? "pointer" : "default", color: "var(--ink)", minWidth: 0 }}>
                <span className="num strong">{x.cid}</span> {x.c || x.old ? (x.c || x.old).title : <span style={{ color: "var(--muted)" }}>external control</span>}
              </button>
              <span style={{ display: "flex", gap: 6, alignItems: "center" }}>{x.c ? <StatusChip s={x.c.status} /> : x.old ? <Chip cls="neutral" icon="archive">Archived</Chip> : <Chip cls="neutral">—</Chip>}{canEdit ? <button className="btn btn-ghost sm" aria-label={`Unmap ${x.cid}`} disabled={!!waits} title={waits ?? undefined} onClick={() => unmap(x.cid)}>Unmap</button> : null}</span>
            </div>
          )) : <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--bad-ink)" }}>No platform control mapped. Map at least one before approval.</div>}
          {links.length && !riskMapped(r).length ? <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--bad-ink)" }}>Every mapped control is archived. Map a control that is in use before approval.</div> : null}
          {canEdit ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
              <Select id="rk-mapsel" aria-label="Map a control" boxStyle={{ flex: "1 1 220px" }} value={mapSel} disabled={!!waits} onChange={(e) => setMapSel(e.target.value)}>
                <option value="">Map a control…</option>{mapOpts.map((c) => <option key={c.id} value={c.id}>{c.id} — {c.title}</option>)}
              </Select>
              <button className="btn btn-secondary sm" disabled={!!waits} title={waits ?? undefined} onClick={doMap}>Map control</button>
            </div>
          ) : null}
        </div>
        <div style={box}><h3 style={{ margin: 0, fontSize: "var(--type-body-lg-size)" }}>Treatment actions</h3>
          <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>When every action is done, exposure moves to the residual score.</div>
          {acts.length ? acts.map((a, ai) => (
            <label key={ai} className="listrow" style={{ border: "1px solid var(--line)", borderRadius: 8, marginBottom: 6, display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", cursor: "pointer" }}>
              <input type="checkbox" checked={!!a.done} disabled={!canEdit || !!a.cancelled || (!!waits && !!a.done)} title={(a.done && waits) || undefined} onChange={() => toggle(ai)} />
              <span style={{ flex: 1, minWidth: 0, ...(a.done || a.cancelled ? { textDecoration: "line-through", color: "var(--muted)" } : {}) }}>{a.text}<span style={{ display: "block", fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{a.owner || "Unassigned"}{a.due ? " · due " + a.due : ""}{a.cancelled ? " · cancelled: " + a.cancelReason : ""}</span>
                {/* GAP-028: the owner's latest progress note from My Work (their role cannot open Risk); all of them are in the history */}
                {Array.isArray(a.notes) && a.notes.length ? <span style={{ display: "block", fontSize: "var(--type-caption-size)", color: "var(--ink-2)", textDecoration: "none", overflowWrap: "anywhere" }} data-testid="action-latest-note">Latest note ({a.notes.length}): {String(a.notes[a.notes.length - 1].text).slice(0, 200)}</span> : null}</span>
              {canEdit && !a.done && !a.cancelled ? <button type="button" className="btn btn-ghost sm" aria-label={`Cancel action ${a.text}`} disabled={!!waits} title={waits ?? undefined} onClick={(e) => { e.preventDefault(); cancelAct(ai, a.text); }}>Cancel</button> : null}
            </label>
          )) : <Empty compact icon="risk" title="No treatment actions yet" />}
          {allDone || (acts.length > 0 && openActs.length === 0) ? <div style={{ fontSize: "var(--type-label-md-size)", color: "var(--ok-ink)", fontWeight: 600 }}>All actions complete — exposure at residual.</div> : null}
          {canEdit ? <span style={{ alignSelf: "flex-start" }}><IconAction icon="plus" label="Add action" sm disabled={!!waits} title={waits ?? undefined} onClick={addAction} /></span> : null}
        </div>
      </div>
      <div className="rgrid2">
        <div style={box}><h3 style={{ margin: 0, fontSize: "var(--type-body-lg-size)" }}>Risk acceptance</h3>{acceptBlock}
          {canEdit && riskOpen(r) ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              <label className="field" style={{ flex: "1 1 220px", margin: 0 }}><span className="flab">Reason for closing</span><input className="input" id="rk-close-why" maxLength={300} value={closeWhy} onChange={(e) => setCloseWhy(e.target.value)} /></label>
              <button className="btn btn-ghost sm" disabled={!!closeBlock} title={closeBlock || undefined} onClick={closeRisk}>Close risk</button>
              {closeBlock ? <span style={{ flexBasis: "100%", fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{closeBlock}</span> : null}
            </div>
          ) : null}
        </div>
        <div style={{ ...box, gap: 4 }}><h3 style={{ margin: "0 0 4px", fontSize: "var(--type-body-lg-size)" }}>Interested parties</h3>
          {parties.length ? parties.map((p) => (
            <div key={p.party} style={{ fontSize: "var(--type-body-sm-size)", padding: "5px 0", borderTop: "1px solid var(--line)" }}><strong>{p.party}</strong> <span style={{ color: "var(--muted)" }}>({p.loc})</span><div style={{ fontSize: "var(--type-caption-size)", color: "var(--ink-2)" }}>{p.req}</div></div>
          )) : <Empty compact icon="risk" title="No interested party linked">Link on the Interested parties tab.</Empty>}
          <h3 style={{ margin: "10px 0 4px", fontSize: "var(--type-body-lg-size)" }}>History</h3>
          {(r.history || []).slice().reverse().map((h: any, k: number) => (
            <div key={k} style={{ fontSize: "var(--type-caption-size)", color: "var(--ink-2)", padding: "4px 0", borderTop: "1px solid var(--line)" }}><When at={h.ts} /> · {h.by} · {h.a}</div>
          ))}
        </div>
      </div>
    </div></section>
  );
}
