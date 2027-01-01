/* Risk register API stubs (see features/issues/services/issues.ts for the pattern). In mock mode they mutate the in-memory DATA exactly as the prototype did.
 * The real API MUST authorize every mutation server-side (edit vs approve vs accept) and enforce segregation of duties; the checks here are a demo. */
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { getMe, hashStr, wsLog } from "@/lib/audit";
import { getApproval, requestApproval, sweepExpired, withdraw as withdrawReq, whyCannotApprove } from "@/lib/approvals";
import { approve as approveReq, reject as rejectReq } from "@/lib/approverReason";
import { SodError, assertNotSelf, assertRole, baseRole, getActor, isMe, isSamePerson } from "@/lib/sod";
import { type BoardEvidence, type BoardEvidenceInput, riskNeedsBoard, validateAcceptExpiry, validateBoardEvidence } from "@/lib/riskBoard";
import { nowStamp } from "@/lib/format";
import { clampText, isIsoDate } from "@/lib/security";
import {
  RISK_CATS, RISK_PARTIES, RISK_SCORE_FIELDS, RISK_SNAPSHOTS, RISK_TREATS,
  isoInDays, rband, riskCancelPending, riskCanApprove, riskCanEdit, riskCtrl, riskFindR, riskLog, riskMapped, riskNorm, riskOpen, riskOpenActions,
  riskResetReview, riskRevalidateAcceptance, riskScoresOf, sCur, sInh, sRes, todayIso, type RiskScores,
} from "@/lib/risk";
import { acceptRules, ownerMayAccept } from "@/lib/riskData";
import { API_ON } from "@/lib/rbac";
import {
  RISK_ACCEPT_NOT_APPROVED, RISK_ANALYST_ACCEPT_BLOCK, type RiskAwaits, RISK_EXPIRED_CLOSE, RISK_EXPIRED_SUBMIT, RISK_ONLY_ARCHIVED, RISK_OWNER_SELF, riskAcceptRoleBlock, riskAcceptSodBlock, riskAcceptedBy, riskOwnerPath, riskCloseRoleBlock, riskClosedBlock, riskCreateTreatBlock, riskOwnerRoleBlock,
  riskRequiredAuthority, RISK_CONTENT_LABEL, RISK_DESC_MAX, riskAcceptPendingBlock, riskNoDeciderText, riskContentBlock, riskContentChanged, riskContentError, type RiskContent,
} from "@/lib/rulesWs";
import { ROLE_LABEL } from "@/lib/rules";
/** A risk submitted for approval is neither accepted nor closed until the review is decided (server/ws/risk.ts accept and close). */
const RISK_AWAITING_REVIEW = "The risk is awaiting approval. Decide the review first.";
/** The role and state rules for recording an acceptance (shown on the disabled form): the role's limit (an analyst up to Medium, an owner or
 *  admin up to High; GAP-034 keeps it in the demonstration too) and no acceptance while the review is awaiting a decision. */
export const acceptRoleBlock = (r: { review?: string; l: number; i: number; rl: number; ri: number }): string | null =>
  (r.review === "Submitted" ? RISK_AWAITING_REVIEW : null) || riskAcceptSettingsBlock(appStore.get().role.replace(/2$/, ""), r.review) || riskAcceptRoleBlock(appStore.get().role.replace(/2$/, ""), sRes(r));
/** Who may record it, for the person signed in: never its last editor or submitter; its owner only as the company's setting allows. */
export const acceptPeopleBlock = (r: { owner?: unknown; lastEditedBy?: unknown; submittedBy?: unknown; l: number; i: number; rl: number; ri: number }): string | null => {
  const isOwner = isMe(r.owner); const contributed = isMe(r.lastEditedBy) || isMe(r.submittedBy);
  return riskOwnerPath(ownerMayAccept(), { isOwner, contributed, residual: sRes(r) }) ? null : riskAcceptSodBlock(isOwner || contributed);
};
/** What the company's settings refuse, in the server's words and before anyone writes a rationale (production sends them with the risks). */
const riskAcceptSettingsBlock = (role: string, review?: string): string | null => {
  const c = acceptRules(); if (!c) return null;
  return role === "analyst" && !c.analystMay ? RISK_ANALYST_ACCEPT_BLOCK : c.needsApproved && review !== "Approved" ? RISK_ACCEPT_NOT_APPROVED : null;
};
import roles from "@/data/roles.json";
import { notifyDemo } from "@/lib/demoNotices";
import { tellDemo } from "@/lib/demoTell";
import { acceptanceEndedText, riskReviewBlock } from "@/lib/riskReview";
import { recordReviewDemo } from "@/lib/riskReviewDemo";
import { selfReason } from "@/lib/grcSod";
import { apiFetch, viaApi } from "@/services/http";
import { wsPost } from "@/services/ws";

/* eslint-disable @typescript-eslint/no-explicit-any */
/* tsconfig is not strict, so a plain flag (not a discriminated union) is used: check `res.ok`, then read the fields. */
export type Res<T = object> = { ok: boolean; msg?: string } & Partial<T>;
const DENIED = { ok: false, msg: "You do not have permission to do this" };
const NOT_FOUND = { ok: false, msg: "Risk not found" };
/** Production: the same change on the server (under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const enc = encodeURIComponent;
const role = () => appStore.get().role;
const edit = () => riskCanEdit(role());
const approve = () => riskCanApprove(role());
/** Record the acting person as last editor (segregation of duties: the last editor can never accept, approve or close this risk). */
const touch = (r: any) => { r.lastEditedBy = getActor().name; };
const BOARD = "Board / CEO";
const score = (v: unknown) => Math.max(1, Math.min(5, Math.trunc(Number(v)) || 1)); // 1..5 int (source: parseInt || 1)
/** GAP-030: a closed risk is final; every change to it is refused (SodError, as the server refuses it). */
const notClosed = (r: any) => { const why = riskClosedBlock(r.status); if (why) throw new SodError(why); };
/** GAP-034: the person recording an acceptance and their app role ("Jane Doe, Company Admin"), as the server records it. */
const recorder = () => { const a = getActor(); const label = ROLE_LABEL[a.base] ?? a.roleName; return { name: a.name, label, by: riskAcceptedBy(a.name, label) }; };
/** GAP-033: an expired acceptance that a new acceptance or a reopen replaces is kept as `invalidatedAcceptance`, with why it ended. */
function retireExpired(r: any, then: string) {
  if (r.status !== "Expired" || !r.acceptance) return;
  r.invalidatedAcceptance = { ...r.acceptance, invalidatedAt: todayIso(), invalidatedReason: "expired on " + r.acceptance.until + "; " + then };
  delete r.acceptance;
}

/** The demonstration's people who may verify this Board evidence: its approver roles, never the person asking or someone the request leaves out. */
const boardDeciders = (a: { approverRoles: string[]; requestedBy: string; forbid: string[] }): string[] =>
  (roles as unknown as { ROLES: { id: string; person: string }[] }).ROLES.filter((x) => a.approverRoles.includes(baseRole(x.id)) && ![a.requestedBy, ...a.forbid].some((y) => isSamePerson(y, x.person))).map((x) => x.person);

export interface RiskInput { title: string; desc: string; cat: string; owner: string; ownerId?: string; l: number; i: number; rl: number; ri: number; treat: string }

export function createRisk(f: RiskInput): Promise<Res<{ id: string }>> {
  return viaApi<Res<{ id: string }>>(() => {
    if (!edit()) return DENIED;
    const title = clampText(f.title, 200); if (!title) return { ok: false, msg: "Risk title is required." };
    const treatBad = riskCreateTreatBlock(f.treat); if (treatBad) return { ok: false, msg: treatBad }; // GAP-031
    const l = score(f.l), i = score(f.i), rl = score(f.rl), ri = score(f.ri);
    let n = DATA.risks.length + 1, id = "RK-" + String(n).padStart(2, "0");
    while (DATA.risks.some((x) => x.id === id)) { n++; id = "RK-" + String(n).padStart(2, "0"); } // source could collide after imports
    const r: any = {
      id, status: "Open", review: "Draft", linked: [], identified: todayIso(), reviewed: todayIso(),
      title, desc: clampText(f.desc, 1000), cat: RISK_CATS.includes(f.cat) ? f.cat : RISK_CATS[0], owner: clampText(f.owner, 100) || "Unassigned",
      l, i, rl, ri, cl: Math.max(rl, l - 1), ci: Math.max(ri, i - 1), treat: RISK_TREATS.includes(f.treat) ? f.treat : "Mitigate",
    };
    riskNorm(r); r.review = "Draft"; touch(r); DATA.risks.push(r);
    return { ok: true, id };
  }, () => post<Res<{ id: string }>>("/risks", f));
}
/** BP-024: change the title, description, category and treatment (server/ws/risk.ts `content`, the same rules: lib/rulesWs.ts). Audited here
 *  with the values before and after, as the server does. */
export function editRisk(id: string, f: RiskContent): Promise<Res<{ changed: string[]; reviewReset: boolean }>> {
  return viaApi<Res<{ changed: string[]; reviewReset: boolean }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    const why = riskContentBlock(r); if (why) return { ok: false, msg: why };
    const next: RiskContent = { title: clampText(f.title, 200), desc: clampText(f.desc, RISK_DESC_MAX), cat: clampText(f.cat, 40), treat: clampText(f.treat, 20) };
    const bad = riskContentError(r, next); if (bad) return { ok: false, msg: bad };
    const changed = riskContentChanged(r, next); const names = changed.map((k) => RISK_CONTENT_LABEL[k]).join(", ");
    const values = changed.map((k) => `${RISK_CONTENT_LABEL[k]}: ${clampText(r[k], 80) || "none"} → ${clampText(next[k], 80) || "none"}`).join("; ");
    for (const k of changed) r[k] = next[k];
    touch(r); riskLog(r, "Edited: " + names); const reviewReset = riskResetReview(r, names);
    wsLog("risk.edited", `${r.id}: ${values}`, "Risk");
    return { ok: true, changed, reviewReset };
  }, () => post<Res<{ changed: string[]; reviewReset: boolean }>>(`/risks/${enc(id)}/edit`, f));
}
export type ScoresSaved = { before: RiskScores; changed: string[]; invalidated: string; reviewReset: boolean };
/** A6 (owner decision): the scores are saved together, only with an explicit Save, and saving still makes the person the last editor (SOD_MATRIX).
 *  `expect` is for Undo: the scores the save left. If anyone changed them since, Undo is refused rather than overwriting their change. */
export function saveScores(id: string, scores: Partial<RiskScores>, o: { expect?: RiskScores; undo?: boolean } = {}): Promise<Res<ScoresSaved>> {
  return viaApi<Res<ScoresSaved>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    if (Object.keys(scores).some((f) => !RISK_SCORE_FIELDS.includes(f))) return { ok: false, msg: "Invalid score field" };
    const before = riskScoresOf(r);
    if (o.expect && RISK_SCORE_FIELDS.some((f) => (before as any)[f] !== (o.expect as any)[f])) return { ok: false, msg: "The scores were changed again after your save, so it cannot be undone. Check the current scores." };
    const next: any = { ...before }; for (const [f, v] of Object.entries(scores)) next[f] = score(v);
    const changed = RISK_SCORE_FIELDS.filter((f) => next[f] !== (before as any)[f]);
    if (!changed.length) return { ok: false, msg: "No score changed." };
    for (const f of changed) r[f] = next[f];
    r.reviewed = todayIso(); touch(r);
    riskLog(r, (o.undo ? "Score change undone (" : "Scores updated (") + changed.map((f) => f + "=" + r[f]).join(", ") + ")");
    const reviewReset = riskResetReview(r, "scores");
    /* an acceptance only holds for the scores it was given on: re-check */
    const invalidated = riskRevalidateAcceptance(r);
    return { ok: true, before, changed, invalidated: invalidated || "", reviewReset };
  }, () => post<Res<ScoresSaved>>(`/risks/${enc(id)}/scores`, { scores, ...(o.expect ? { expect: o.expect } : {}), ...(o.undo ? { undo: true } : {}) }));
}
/** Owner decision 2026-12-29: the risk's owner records a review that changed nothing (lib/riskReview.ts, the server's rule). */
export function recordReview(id: string, noteIn: string): Promise<Res<{ reviewed: string }>> {
  return viaApi<Res<{ reviewed: string }>>(() => recordReviewDemo(riskFindR(id), noteIn), () => post<Res<{ reviewed: string }>>(`/risks/${enc(id)}/reviewed`, { note: noteIn }));
}
/** Why the signed-in person cannot record a review of this risk (null: they may; undefined: they do not own it). */
export const reviewBlock = (r: any): string | null | undefined => (isMe(r.owner) ? riskReviewBlock(r) : undefined);
export function mapControl(id: string, cid: string): Promise<Res<{ reviewReset: boolean }>> {
  return viaApi<Res<{ reviewReset: boolean }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    if (!cid || !riskCtrl(cid)) return { ok: false, msg: "Control not found" };
    r.linked = r.linked || [];
    if (r.linked.includes(cid)) return { ok: false, msg: "Control already mapped" };
    r.linked.push(cid); touch(r); riskLog(r, "Mapped control " + cid);
    return { ok: true, reviewReset: riskResetReview(r, "mapped controls") };
  }, () => post<Res<{ reviewReset: boolean }>>(`/risks/${enc(id)}/controls`, { controlId: cid }));
}
export function unmapControl(id: string, cid: string): Promise<Res<{ reviewReset: boolean }>> {
  return viaApi<Res<{ reviewReset: boolean }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    if (!(r.linked || []).includes(cid)) return { ok: false, msg: "That control is not mapped." };
    r.linked = (r.linked || []).filter((x: string) => x !== cid); touch(r); riskLog(r, "Unmapped control " + cid);
    return { ok: true, reviewReset: riskResetReview(r, "mapped controls") };
  }, () => post<Res<{ reviewReset: boolean }>>(`/risks/${enc(id)}/controls/${enc(cid)}/delete`, {}));
}
export function toggleAction(id: string, ai: number): Promise<Res<{ done: boolean; text: string }>> {
  return viaApi<Res<{ done: boolean; text: string }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r || !r.actions || !r.actions[ai]) return NOT_FOUND; notClosed(r);
    if (r.actions[ai].cancelled) return { ok: false, msg: "This action was cancelled." };
    const waits = riskAcceptPendingBlock(r); // as the server: progress is recorded without making the person the last editor; nothing done is opened again
    if (waits && r.actions[ai].done) return { ok: false, msg: waits };
    r.actions[ai].done = !r.actions[ai].done; if (waits) riskLog(r, `Action done: ${r.actions[ai].text} (while an acceptance waits for a decision)`); else touch(r);
    if (r.actions.every((a: any) => a.done || a.cancelled)) {
      r.actions.forEach((a: any) => { if (!a.at) a.at = todayIso(); });
      riskLog(r, "All treatment actions complete; exposure at residual");
    }
    return { ok: true, done: !!r.actions[ai].done, text: String(r.actions[ai].text) };
  }, () => post<Res<{ done: boolean; text: string }>>(`/risks/${enc(id)}/actions/${ai}/toggle`, {}));
}
export function addAction(id: string, a: { text: string; owner: string; ownerId?: string; due: string }): Promise<Res<{ text: string; reviewReset: boolean }>> {
  return viaApi<Res<{ text: string; reviewReset: boolean }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    const t = clampText(a.text, 300); if (!t) return { ok: false, msg: "Action is required." };
    r.actions = r.actions || [];
    r.actions.push({ text: t, owner: clampText(a.owner, 100), due: isIsoDate(a.due) ? a.due : "", done: false }); touch(r);
    riskLog(r, "Action added: " + t);
    return { ok: true, text: t, reviewReset: riskResetReview(r, "treatment actions") };
  }, () => post<Res<{ text: string; reviewReset: boolean }>>(`/risks/${enc(id)}/actions`, a));
}
export function submitRisk(id: string): Promise<Res> {
  return viaApi<Res>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    if (r.status === "Expired") throw new SodError(RISK_EXPIRED_SUBMIT); // GAP-033: accept it again or reopen it
    if (!riskMapped(r).length) return { ok: false, msg: r.linked?.length ? RISK_ONLY_ARCHIVED : "Map at least one control before submitting" }; // BP-015
    r.review = "Submitted"; r.status = r.status === "Open" ? "In review" : r.status; r.submittedBy = getActor().name; touch(r); riskLog(r, "Submitted for approval");
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/submit`, {}));
}
/** Approval is an authority action (company admin). Segregation of duties: the approver must not be the person who edited or submitted the risk (throws SodError). */
export function approveRisk(id: string): Promise<Res> {
  return viaApi<Res>(() => {
    if (!approve()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND;
    assertNotSelf("you edited or submitted this risk, so a different person must approve it", r.lastEditedBy, r.submittedBy);
    r.review = "Approved"; r.approvedBy = getActor().name; r.approvedAt = todayIso(); if (r.status === "In review") r.status = "Open"; riskLog(r, "Approved");
    tellDemo([r.submittedBy, r.owner], "risk", `/ws/risk/${r.id}`, `${getActor().name} approved risk ${r.id} ${String(r.title).slice(0, 80)}.`);
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/approve`, {}));
}
export function requestChanges(id: string, noteIn: string): Promise<Res> {
  return viaApi<Res>(() => {
    if (!approve()) return DENIED;
    const note = clampText(noteIn, 500); if (!note) return { ok: false, msg: "A note is required to request changes" };
    const r = riskFindR(id); if (!r) return NOT_FOUND;
    r.review = "Changes requested"; riskLog(r, "Changes requested: " + note);
    tellDemo([r.submittedBy, r.owner], "risk", `/ws/risk/${r.id}`, `${getActor().name} asked for changes to risk ${r.id}: ${note.slice(0, 120)}`);
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/request-changes`, { note: noteIn }));
}
/** `by` is not sent: at residual 15 or less the acceptance names the recorder and their role (GAP-034); above 15 the Board / CEO, with evidence. */
export interface AcceptInput { why: string; until: string; comp: string; board?: BoardEvidenceInput }
/** Accept a risk (also an Expired one, GAP-033). Residual <= 15: named as the recorder and their role, within their role's limit, effective at once.
 *  Residual > 15: Board approval evidence is mandatory; it is recorded here and becomes effective only after a SECOND person verifies it
 *  (approvals engine, kind "risk.board-evidence"). Throws SodError for segregation-of-duties / role failures. */
export function acceptRisk(id: string, f: AcceptInput): Promise<Res<{ pending: boolean; approvalId: string; awaiting: RiskAwaits }>> {
  return viaApi<Res<{ pending: boolean; approvalId: string; awaiting: RiskAwaits }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND;
    if (!riskOpen(r)) return { ok: false, msg: "This risk is already accepted or closed." };
    if (r.pendingAcceptance) return { ok: false, msg: "An acceptance is already awaiting evidence verification." };
    if (r.review === "Submitted") return { ok: false, msg: RISK_AWAITING_REVIEW }; // as the server
    assertNotSelf("you own, edited or submitted this risk, so a different person must record its acceptance", r.owner, r.lastEditedBy, r.submittedBy);
    const why = clampText(f.why, 1000), comp = clampText(f.comp, 500), until = f.until;
    const sc = sRes(r); const rec = recorder(); const me = rec.name; const maxUntil = isoInDays(365);
    if (!why) return { ok: false, msg: "A rationale is required." };
    if (riskNeedsBoard(sc)) {
      assertRole("recording a Board-approved acceptance", "admin");
      const ev = validateBoardEvidence(f.board); if (!ev.ok) return { ok: false, msg: ev.msg };
      if (why.length < 20) return { ok: false, msg: "Give a reason of at least 20 characters." };
      const bad = validateAcceptExpiry(until); if (bad) return { ok: false, msg: bad };
      const e: BoardEvidence = ev.value as BoardEvidence;
      const forbid = [r.owner, r.lastEditedBy, r.submittedBy].filter(Boolean); const approverRoles = ["admin", "owner"];
      const deciders = boardDeciders({ approverRoles, requestedBy: me, forbid });
      if (!deciders.length) return { ok: false, msg: riskNoDeciderText("a Company Admin or a Process Owner") }; // as the server: a request nobody can decide is not made
      const ap = requestApproval({
        kind: "risk.board-evidence", title: "Verify Board evidence " + e.ref + " for " + r.id, subject: r.id, needs: 1, approverRoles,
        forbid, ttlHours: 72,
        payload: { riskId: r.id, ref: e.ref, date: e.date, body: e.body, minutes: e.minutes, residual: sc },
      });
      r.pendingAcceptance = { by: BOARD, at: todayIso(), until, note: why, comp, recordedBy: me, recordedRole: rec.label, required: BOARD, score: sc, board: e, approvalId: ap.id };
      riskLog(r, "Board evidence " + e.ref + " recorded for acceptance; awaiting verification (" + ap.id + ")");
      deciders.forEach((x) => notifyDemo(x, `${me} recorded Board evidence for risk ${r.id} ${String(r.title).slice(0, 80)} that waits for your decision.`, `/ws/risk/${r.id}`));
      wsLog("risk.board-evidence.recorded", r.id + " — Board ref " + e.ref + " (" + e.date + ", " + e.body + "), approval " + ap.id, "Risk");
      return { ok: true, pending: true, approvalId: ap.id, awaiting: "board" };
    }
    const required = riskRequiredAuthority(sc);
    const roleBad = riskAcceptRoleBlock(getActor().base, sc); if (roleBad) throw new SodError(roleBad); // GAP-034: the role's limit, as the server
    if (until) { const bad = validateAcceptExpiry(until); if (bad) return { ok: false, msg: bad }; }
    retireExpired(r, "accepted again");
    r.status = "Accepted"; r.treat = "Accept";
    r.acceptance = { by: rec.by, at: todayIso(), until: until || maxUntil, note: why, comp, recordedBy: me, recordedRole: rec.label, required, score: sc };
    riskLog(r, "Risk accepted by " + rec.by + " (the " + rband(sc).name + " residual requires " + required + ")");
    wsLog("risk.accepted", r.id + " — " + rec.by + " (residual " + sc + ", band requires " + required + ")", "Risk");
    return { ok: true, pending: false };
  }, () => post<Res<{ pending: boolean; approvalId: string; awaiting: RiskAwaits }>>(`/risks/${enc(id)}/accept`, f));
}
/** Make a verified Board acceptance effective (called when its approval is Approved). Idempotent. */
function finalizeBoardAcceptance(r: any): void {
  const p = r.pendingAcceptance; if (!p) return;
  const ap = getApproval(p.approvalId);
  if (sRes(r) !== p.score) { riskCancelPending(r, "residual score changed before the evidence was verified"); return; }
  const v = ap && ap.approvals[ap.approvals.length - 1];
  retireExpired(r, "accepted again with Board evidence");
  r.status = "Accepted"; r.treat = "Accept";
  r.acceptance = { ...p, board: { ...p.board, verifiedBy: v?.by || "", verifiedAt: v?.at ? v.at.slice(0, 10) : todayIso(), approvalId: p.approvalId } };
  delete r.pendingAcceptance;
  riskLog(r, "Board evidence " + p.board.ref + " verified by " + (v?.by || "second approver") + "; risk accepted");
  wsLog("risk.accepted", r.id + " — " + BOARD + " (Board ref " + p.board.ref + ", approval " + p.approvalId + ", recorded by " + p.recordedBy + ")", "Risk");
}
/** Why the current person cannot verify the evidence for this risk (null = may verify). For disabling buttons. */
export function boardVerifyBlock(r: any): string | null {
  const p = r.pendingAcceptance; if (!p) return "No evidence is waiting for verification.";
  const ap = getApproval(p.approvalId); if (!ap) return "Verification request not found.";
  return whyCannotApprove(ap);
}
/** Second person verifies (approve) or rejects the recorded Board evidence. Throws SodError. */
export function decideBoardEvidence(id: string, decision: "approve" | "reject", reasonIn: string): Promise<Res> {
  return viaApi<Res>(() => {
    const r = riskFindR(id); if (!r) return NOT_FOUND;
    const p = r.pendingAcceptance; if (!p) return { ok: false, msg: "No evidence is waiting for verification." };
    assertRole("verifying Board evidence", "admin", "owner");
    assertNotSelf("you recorded, own or last edited this risk, so you cannot verify its Board evidence", p.recordedBy, r.owner, r.lastEditedBy, r.submittedBy);
    const reason = clampText(reasonIn, 300); if (reason.length < 10) return { ok: false, msg: "Give a reason of at least 10 characters." };
    if (decision === "approve") {
      const ap = approveReq(p.approvalId, reason);           // engine: second person, approver role, not the requester or a forbidden person
      wsLog("risk.board-evidence.verified", r.id + " — Board ref " + p.board.ref + ", approval " + p.approvalId, "Risk");
      if (ap.status === "Approved") { finalizeBoardAcceptance(r); if (r.status === "Accepted") tellDemo([p.recordedBy], "risk", `/ws/risk/${r.id}`, `${getActor().name} verified the Board evidence ${p.board.ref} for risk ${r.id}. The risk is accepted.`); }
    } else {
      rejectReq(p.approvalId, reason);
      delete r.pendingAcceptance; riskLog(r, "Board evidence " + p.board.ref + " rejected: " + reason);
      tellDemo([p.recordedBy], "risk", `/ws/risk/${r.id}`, `${getActor().name} rejected the Board evidence ${p.board.ref} for risk ${r.id}: ${reason.slice(0, 120)}`);
      wsLog("risk.board-evidence.rejected", r.id + " — Board ref " + p.board.ref + ", approval " + p.approvalId, "Risk");
    }
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/board-evidence/decision`, { decision, reason: reasonIn }));
}
/** Governance (migration 0035, risk.ownerMayAccept "concurrence"): a Company Admin or Risk Analyst who did not own, edit, submit or record the
 *  risk concurs with (or declines) its owner's acceptance. The server decides; the demonstration has no owner acceptance to concur with. */
export function decideConcurrence(id: string, decision: "approve" | "reject", reasonIn: string): Promise<Res> {
  return viaApi<Res>(() => ({ ok: false, msg: "The demonstration has no owner acceptance awaiting concurrence." }),
    () => post<Res>(`/risks/${enc(id)}/concurrence/decision`, { decision, reason: reasonIn }));
}
/** Phase 4d (governance risk.fourEyesFrom): a second person, or for a High residual a Risk Committee member, approves or rejects an acceptance.
 *  The server decides; the demonstration has no acceptance awaiting a second approval. */
export function decideSecondApproval(id: string, decision: "approve" | "reject", reasonIn: string): Promise<Res> {
  return viaApi<Res>(() => ({ ok: false, msg: "The demonstration has no acceptance awaiting a second approval." }),
    () => post<Res>(`/risks/${enc(id)}/second-approval/decision`, { decision, reason: reasonIn }));
}
/** The recorder can withdraw an acceptance that still waits for a decision (production: whatever it waits for). */
export function withdrawBoardEvidence(id: string): Promise<Res> {
  return viaApi<Res>(() => {
    const r = riskFindR(id); if (!r) return NOT_FOUND;
    const p = r.pendingAcceptance; if (!p) return { ok: false, msg: "No evidence is waiting for verification." };
    withdrawReq(p.approvalId);                                   // only the requester can withdraw (throws SodError)
    delete r.pendingAcceptance; riskLog(r, "Board evidence " + p.board.ref + " withdrawn by recorder");
    wsLog("risk.board-evidence.withdrawn", r.id + " — Board ref " + p.board.ref + ", approval " + p.approvalId, "Risk");
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/board-evidence/withdraw`, {}));
}
/** Reconcile pending acceptances with their approval requests (approved elsewhere, rejected, withdrawn or expired). Safe to call repeatedly. */
export function syncBoardEvidence(): void {
  if (API_ON) return; // production: the server applies decisions and expiries (server/ws/risk.ts)
  sweepExpired();
  DATA.risks.forEach((r: any) => {
    const p = r.pendingAcceptance; if (!p) return;
    const ap = getApproval(p.approvalId);
    if (!ap) return;
    if (ap.status === "Approved") finalizeBoardAcceptance(r);
    else if (ap.status !== "Pending") {
      if (ap.status === "Expired") notifyDemo(String(p.recordedBy), `Nobody decided the acceptance you recorded for risk ${r.id} ${String(r.title).slice(0, 80)} in time, so it did not take effect. Record it again if the risk is still to be accepted.`, `/ws/risk/${r.id}`);
      delete r.pendingAcceptance; riskLog(r, "Board evidence " + p.board.ref + " " + ap.status.toLowerCase() + "; acceptance not effective");
      wsLog("risk.board-evidence." + ap.status.toLowerCase(), r.id + " — Board ref " + p.board.ref + ", approval " + p.approvalId, "Risk");
    }
  });
}
export function reopenRisk(id: string, reason = ""): Promise<Res> {
  return viaApi<Res>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    const acc = r.acceptance; const then = reason.trim() ? "reopened: " + clampText(reason, 300) : "reopened by " + getActor().name;
    if (r.status === "Expired") { retireExpired(r, then); if (r.pendingAcceptance) riskCancelPending(r, "risk reopened"); } // GAP-033
    r.status = "Open"; r.treat = "Mitigate"; delete r.acceptance; touch(r); riskLog(r, "Risk reopened");
    if (acc) tellDemo([r.owner, acc.recordedBy], "risk", `/ws/risk/${r.id}`, acceptanceEndedText(r, then));
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/reopen`, { reason }));
}
/** GAP-037: why the signed-in person cannot change a risk's owner (null = may): company admins and owners, on a risk that is not closed. */
export const ownerChangeBlock = (r: { status: string }): string | null => riskOwnerRoleBlock(role().replace(/2$/, "")) || riskClosedBlock(r.status);
/** Why nothing an acceptance is decided on (scores, mapped controls, treatment actions, the owner) can change now, or null (the server refuses it
 *  the same way). */
export const acceptPendingBlock = (r: { pendingAcceptance?: unknown }): string | null => riskAcceptPendingBlock(r);
/** Why the signed-in person cannot approve, and cannot reject, the acceptance that waits on this risk (null: they may). In production the
 *  server answers for them (ws/risk.ts acceptanceDecision, sent with the register); the demonstration knows only Board evidence. */
export function acceptanceBlocks(r: any): { approve: string | null; reject: string | null } {
  const p = r.pendingAcceptance; const unknown = "Reload the page to see whether you may decide this acceptance.";
  if (API_ON) return p?.decide ?? { approve: unknown, reject: unknown }; // no answer: not offered
  const why = selfReason("you recorded, own or last edited this risk, so you cannot verify its Board evidence", p?.recordedBy, r.owner, r.lastEditedBy, r.submittedBy) || boardVerifyBlock(r);
  return { approve: why, reject: why };
}
/** GAP-037: a direct, audited change of the risk's owner, with a reason. The new owner is a current person (production: an active member whose
 *  role can work on risks), never the person making the change. An approved risk goes back to Draft (GAP-030). Throws SodError. */
export function changeRiskOwner(id: string, to: { name: string; id?: string }, reasonIn: string): Promise<Res<{ owner: string; reviewReset: boolean }>> {
  return viaApi<Res<{ owner: string; reviewReset: boolean }>>(() => {
    assertRole("changing a risk's owner", "admin", "owner");
    const r = riskFindR(id); if (!r) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    const p = DATA.people.find((x) => isSamePerson(x.name, to.name));
    if (!p) return { ok: false, msg: "Choose an active member of your company." };
    if (isSamePerson(r.owner, p.name)) return { ok: false, msg: "That person already owns this risk." };
    if (isMe(p.name)) throw new SodError(RISK_OWNER_SELF);
    const why = clampText(reasonIn, 300); if (why.length < 10) return { ok: false, msg: "Give a reason of at least 10 characters." };
    const from = r.owner; r.owner = p.name; touch(r); riskLog(r, "Owner changed: " + from + " → " + p.name + " (" + why + ")");
    const reviewReset = riskResetReview(r, "owner");
    wsLog("risk.owner.changed", r.id + ": " + from + " → " + p.name + " by " + getActor().name + ": " + why, "Risk");
    return { ok: true, owner: String(p.name), reviewReset };
  }, () => post<Res<{ owner: string; reviewReset: boolean }>>(`/risks/${enc(id)}/owner`, { ownerId: to.id, owner: to.name, reason: reasonIn }));
}
/** Cancel a treatment action that is no longer needed (counts as handled for closing). Reason required. */
export function cancelAction(id: string, ai: number, whyIn: string): Promise<Res<{ text: string; reviewReset: boolean }>> {
  return viaApi<Res<{ text: string; reviewReset: boolean }>>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r || !r.actions || !r.actions[ai]) return NOT_FOUND; notClosed(r);
    { const why = riskAcceptPendingBlock(r); if (why) return { ok: false, msg: why }; }
    const a = r.actions[ai]; if (a.done || a.cancelled) return { ok: false, msg: "This action is already done or cancelled." };
    const why = clampText(whyIn, 300); if (why.length < 10) return { ok: false, msg: "Give a reason of at least 10 characters." };
    a.cancelled = true; a.cancelReason = why; touch(r); riskLog(r, "Action cancelled: " + a.text + " (" + why + ")");
    return { ok: true, text: String(a.text), reviewReset: riskResetReview(r, "treatment actions") };
  }, () => post<Res<{ text: string; reviewReset: boolean }>>(`/risks/${enc(id)}/actions/${ai}/cancel`, { reason: whyIn }));
}
/** Why the current person cannot close this risk (null = may close). Used by the UI and re-checked in closeRisk. */
export function closeBlock(r: any): string | null {
  /* Closing is a Company Admin's or Control Owner's (riskCloseRoleBlock; the server refuses it the same way), in the demonstration too. */
  const roleWhy = riskCloseRoleBlock(baseRole(role())); if (roleWhy) return roleWhy;
  if (r.review === "Submitted") return RISK_AWAITING_REVIEW; // as the server, in the demonstration too
  if (r.status === "Expired") return RISK_EXPIRED_CLOSE; // GAP-033
  const open = riskOpenActions(r);
  if (open.length) return "Close or cancel the open actions first.";
  if (r.lastEditedBy && isMe(r.lastEditedBy)) return "Segregation of duties: you last edited this risk, so a different person must close it.";
  if ((r.actions || []).length && isMe(r.owner)) return "Segregation of duties: you own this risk, so a different person must close it.";
  return null;
}
export function closeRisk(id: string, whyIn: string): Promise<Res> {
  return viaApi<Res>(() => {
    if (!edit()) return DENIED;
    const r = riskFindR(id); if (!r) return NOT_FOUND;
    if (r.status === "Closed") return { ok: false, msg: "This risk is already closed." };
    { const why = riskCloseRoleBlock(baseRole(role())); if (why) throw new SodError(why); } // as the server: admin or owner only
    if (r.review === "Submitted") return { ok: false, msg: RISK_AWAITING_REVIEW }; // as the server: decide the review first
    if (r.status === "Expired") return { ok: false, msg: RISK_EXPIRED_CLOSE }; // GAP-033
    if (riskOpenActions(r).length) throw new SodError("Close or cancel the open actions first.");
    assertNotSelf("you last edited this risk, so a different person must close it", r.lastEditedBy);
    if ((r.actions || []).length) assertNotSelf("you own this risk and it has treatment actions, so a different person must close it", r.owner);
    const why = clampText(whyIn, 300);
    if (r.pendingAcceptance) riskCancelPending(r, "risk closed");
    r.status = "Closed"; riskLog(r, "Risk closed" + (why ? ": " + why : ""));
    wsLog("risk.closed", r.id + (why ? " — " + why.slice(0, 80) : ""), "Risk");
    return { ok: true };
  }, () => post<Res>(`/risks/${enc(id)}/close`, { reason: whyIn }));
}

/* ---- interested parties (module-level list, as in the prototype) ---- */
export function linkParty(pi: number, rid: string): Promise<Res<{ party: string }>> {
  return viaApi<Res<{ party: string }>>(() => {
    if (!edit()) return DENIED;
    const p = RISK_PARTIES[pi]; if (!p || !rid) return { ok: false, msg: "Not found" };
    if (!riskFindR(rid)) return NOT_FOUND;
    if (!p.links.includes(rid)) p.links.push(rid);
    return { ok: true, party: p.party };
  }, () => post<Res<{ party: string }>>(`/risk-parties/${enc(RISK_PARTIES[pi]?.id ?? "")}/links`, { riskId: rid }));
}
export function unlinkParty(pi: number, rid: string): Promise<Res<{ party: string }>> {
  return viaApi<Res<{ party: string }>>(() => {
    if (!edit()) return DENIED;
    const p = RISK_PARTIES[pi]; if (!p) return { ok: false, msg: "Not found" };
    p.links = p.links.filter((x) => x !== rid);
    return { ok: true, party: p.party };
  }, () => post<Res<{ party: string }>>(`/risk-parties/${enc(RISK_PARTIES[pi]?.id ?? "")}/links/${enc(rid)}/delete`, {}));
}
export function addParty(f: { party: string; req: string; loc: string }): Promise<Res<{ party: string }>> {
  return viaApi<Res<{ party: string }>>(() => {
    if (!edit()) return DENIED;
    const p = clampText(f.party, 200); if (!p) return { ok: false, msg: "Party name required" };
    RISK_PARTIES.push({ party: p, req: clampText(f.req, 500) || "—", loc: clampText(f.loc, 100) || "Global", links: [] });
    return { ok: true, party: p };
  }, () => post<Res<{ party: string }>>("/risk-parties", f));
}

/* ---- governance snapshots (admin only, like the source) ---- */
export function takeSnapshot(scopeIn: string): Promise<Res<{ count: number; scope: string; hash: string }>> {
  return viaApi<Res<{ count: number; scope: string; hash: string }>>(() => {
    if (!approve()) return DENIED;
    const scope = scopeIn === "approved" ? "approved" : "all";
    const pool = scope === "approved" ? DATA.risks.filter((r) => r.review === "Approved") : DATA.risks;
    const payload = pool.map((r) => [r.id, sInh(r), sCur(r), sRes(r), r.treat, r.status, r.review, r.reviewed].join("|")).join("\n");
    const hash = (hashStr(payload) + hashStr(payload.split("").reverse().join(""))).slice(0, 12);
    /* GAP-021: shared with no engagement until management shares it from the engagement (services/audits setSnapshotShared) */
    const id = "RS-" + String(RISK_SNAPSHOTS.length + 1).padStart(3, "0");
    RISK_SNAPSHOTS.unshift({ id, at: nowStamp(), count: pool.length, scope: scope === "approved" ? "Approved risks" : "All risks", hash, by: getMe().name });
    return { ok: true, count: pool.length, scope, hash };
  }, () => post<Res<{ count: number; scope: string; hash: string }>>("/risks/snapshots", { scope: scopeIn }));
}

/* WS3: the register's CSV is built by the server from its own list (Export in the register's table toolbar, lib/exportDatasets.ts "risks"). */
/** A snapshot's frozen content (production, admins), as JSON text for download. */
export async function snapshotContent(id: string): Promise<string> {
  return JSON.stringify(await apiFetch<unknown>(`/ws/risks/snapshots/${enc(id)}`), null, 2);
}
