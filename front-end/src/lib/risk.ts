/* Risk Register shared helpers (ISO/IEC 27005): scales, rating bands, colour helpers, normalisation, role gates.
 * Source: prototype lines 2411-2469. Other modules (Overview, Reports, import wizard) import from here. */
import type { CSSProperties } from "react";
import refs from "@/data/riskRef.json";
import { DATA } from "./data";
import { getMe, wsLog } from "./audit";
import { approvals } from "./approvals";
import { appStore } from "./store";
import { SOD } from "./sod";
import { riskNeedsBoard } from "./riskBoard";
import { tellDemo } from "./demoTell";
import { acceptanceEndedText } from "./riskReview";
import { riskReviewResetNote, riskReviewResets } from "./rulesWs";
/* The scores, bands, appetite and the normaliser live in the data layer (lib/riskData.ts), which runs it when risks load. */
export { riskOpen, sInh, sCur, sRes, RISK_APPETITE, RBANDS, rband, CAT_TEAM, RISK_JUR, ACCEPT_AUTH, RISK_ENT, todayIso, riskNorm, aboveAppetite, riskAcceptWaits, riskAcceptState } from "./riskData";
export type { BandName, RBand, RiskEnt } from "./riskData";
import { ACCEPT_AUTH, RBANDS, RISK_APPETITE, rband, sCur, todayIso, riskNorm, type BandName, type RBand } from "./riskData";

/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

export const Lb = ["Rare", "Unlikely", "Possible", "Likely", "Almost certain"];
export const Ib = ["Insignificant", "Minor", "Moderate", "Major", "Severe"];

export const heatColor = (score: number) => rband(score).col;
export const bandTint = (col: string, p: number) => `color-mix(in srgb, ${col} ${p}%, var(--surface))`;
export const bandText = (col: string) => `color-mix(in srgb, ${col} 50%, var(--ink))`;
export const HEAT_P: Record<BandName, number> = { Low: 12, Medium: 20, High: 30, Extreme: 42 };
export const heatFill = (b: RBand) => bandTint(b.col, HEAT_P[b.name]);
export const heatInk = (b: RBand) => `color-mix(in srgb, ${b.col} 34%, var(--ink))`;
export const heatEdge = (b: RBand, sc: number): CSSProperties =>
  sc >= RISK_APPETITE ? { boxShadow: `inset 0 0 0 1.5px ${b.col}`, borderColor: "transparent" } : { borderColor: bandTint(b.col, 30) };

export const riskPriority = (r: any): string => ({ Extreme: "P1", High: "P2", Medium: "P3", Low: "P4" } as Record<string, string>)[rband(sCur(r)).name];
export const riskRatingOf = (r: any): BandName => rband(sCur(r)).name;

export const ACCEPT_RANK = refs.ACCEPT_RANK as Record<string, number>;
export const RISK_CATS = ["Technology", "People", "Third party", "AI", "Operational", "Compliance", "AML"];
export const RISK_TREATS = ["Mitigate", "Transfer", "Accept", "Avoid"];
/** GAP-031: the treatments a new risk can start with; Accept is set only by the acceptance workflow. */
export const RISK_NEW_TREATS = RISK_TREATS.filter((t) => t !== "Accept");
/** GAP-033: Expired is an acceptance that ran out (it counts as open, like In review). */
export const RISK_STATUSES = ["Open", "In review", "Accepted", "Expired", "Closed"];
export const RISK_SCORE_FIELDS = ["l", "i", "cl", "ci", "rl", "ri"];

const PRODUCTION = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http"; // production fills these from the server (services/ws.ts)
export interface RiskParty { id?: string; party: string; req: string; loc: string; links: string[] }
/** Mutable (the prototype mutated this list in place). */
export const RISK_PARTIES: RiskParty[] = PRODUCTION ? [] : clone(refs.RISK_PARTIES);
/** `sharedWith`: the engagements management shared the snapshot with (production sends it; the demonstration reads its engagements). */
export interface RiskSnapshot { id: string; at: string; count: number; scope: string; hash: string; by: string; shared?: boolean; sharedWith?: string[]; sha256?: string }
export const RISK_SNAPSHOTS: RiskSnapshot[] = [];
/** Production: engagements whose auditor's access is live (from the server, with the register). */
export const RISK_LIVE_AUDITS: { id: string; name: string; auditor: string }[] = [];
/** GAP-021: engagements whose auditor has live access now (the Risk screen warns before a snapshot is taken while there is one). */
export const liveAudits = (): { id: string; name: string; auditor: string }[] =>
  PRODUCTION ? RISK_LIVE_AUDITS : (DATA.audits || []).filter((a) => a.auditorAccess === "granted" && a.stage !== "Complete").map((a) => ({ id: String(a.id), name: String(a.name), auditor: String(a.auditor ?? "") }));
/** GAP-021: the engagements a snapshot is shared with: only those management chose (never by time alone). */
export const snapshotSharedWith = (s: RiskSnapshot): string[] =>
  PRODUCTION ? s.sharedWith ?? [] : (DATA.audits || []).filter((a) => (a.sharedSnapshots || []).includes(s.id)).map((a) => `${a.id} ${a.name}`);

const isoPlusDays = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 10);
export const isoInDays = (d: number) => isoPlusDays(d * 864e5);

export const riskNormAll = () => { DATA.risks.forEach(riskNorm); };
export const riskFindR = (id: string) => DATA.risks.find((x) => x.id === id);
export const riskCtrl = (id: string) => DATA.controls.find((c) => c.id === id);
/** BP-015: the archived control of this id (it stays on the risk, readable, and does not count as mapped). */
export const riskCtrlArchived = (id: string) => DATA.archivedControls.find((c) => c.id === id);
/** The mapped controls that count: every one that is not archived. */
export const riskMapped = (r: { linked?: string[] }): string[] => (r.linked || []).filter((id) => !riskCtrlArchived(id));
/** Role gates (prototype riskCanEdit / riskCanApprove). UI-only: the API must enforce them. */
export const riskCanEdit = (role: string = appStore.get().role) => ["super", "admin", "owner", "analyst"].includes(role.replace(/2$/, ""));
export const riskCanApprove = (role: string = appStore.get().role) => ["super", "admin"].includes(role.replace(/2$/, ""));
/** Append to the risk's own history (prototype riskLog). */
export function riskLog(r: any, a: string) {
  r.history = r.history || [];
  r.history.push({ ts: todayIso(), by: getMe().name, a });
}
/** GAP-030 (demonstration, the same rule as server/ws/risk.ts): a material change to an approved risk sends its review back to Draft,
 *  clears the approver and is logged. Returns whether it did. */
export function riskResetReview(r: any, what: string): boolean {
  if (!riskReviewResets(r.review)) return false;
  const by = r.approvedBy; r.review = "Draft"; delete r.approvedBy; delete r.approvedAt;
  riskLog(r, riskReviewResetNote(what, by));
  wsLog("risk.review.reset", `${r.id}: ${what} changed after approval${by ? ` by ${by}` : ""}; review back to Draft`, "Risk");
  return true;
}
/** Acceptance expires within 60 days (prototype `soon`). */
export const expiresSoon = (exp?: string) => !!exp && exp < isoInDays(60);

/* ---- acceptance integrity (owner decision: acceptance threshold 15 is distinct from RISK_APPETITE 11) ---- */
/** Highest rating band index an acceptance covers: the band of the score it was accepted at; legacy records fall back to the band the authority may accept. */
function acceptedCapIdx(acc: any): number {
  if (typeof acc.score === "number") return RBANDS.indexOf(rband(acc.score));
  const rank = ACCEPT_RANK[acc.by] ?? 0; let idx = 0;
  RBANDS.forEach((b, i) => { if ((ACCEPT_RANK[ACCEPT_AUTH[b.name]] ?? 0) <= rank) idx = i; });
  return idx;
}
/** Why an acceptance would no longer hold at residual rl × ri (residual above the accepted band, or above the Board threshold with no
 *  evidence), or "" when it holds or the risk is not accepted. */
function acceptanceBreak(r: any, rl: number, ri: number): string {
  if (r.status !== "Accepted" || !r.acceptance) return "";
  const acc = r.acceptance; const sc = rl * ri;
  if (RBANDS.indexOf(rband(sc)) > acceptedCapIdx(acc)) return "residual rose to " + rband(sc).name + " (" + sc + "), above the accepted band";
  if (riskNeedsBoard(sc) && !acc.board) return "residual " + sc + " is above " + SOD.RISK_BOARD_THRESHOLD + " and has no Board approval evidence";
  return "";
}
/** The six scores of a risk (current falls back to inherent, as the details page shows it). */
export type RiskScores = { l: number; i: number; cl: number; ci: number; rl: number; ri: number };
export const riskScoresOf = (r: any): RiskScores => ({ l: r.l, i: r.i, cl: r.cl || r.l, ci: r.ci || r.i, rl: r.rl, ri: r.ri });
export const RISK_SCORE_LABEL: Record<string, string> = { l: "Inherent likelihood", i: "Inherent impact", cl: "Current likelihood", ci: "Current impact", rl: "Residual likelihood", ri: "Residual impact" };
/** A6: what saving these scores would do beyond the scores themselves, said before the save. `withdraws`: the reason the acceptance would be
 *  withdrawn, which cannot be undone. While an acceptance waits for a decision the scores cannot change at all (riskAcceptPendingBlock). */
export function riskScoreEffect(r: any, next: RiskScores): { withdraws: string } {
  return { withdraws: acceptanceBreak(r, next.rl, next.ri) };
}
/** After any score change: if the acceptance no longer holds (residual above the accepted band, or above the Board threshold with no evidence)
 *  the risk goes back to Open, the reason is logged, and the risk's owner and whoever recorded the acceptance are told (`tell` false: the import
 *  tells each person once for all of them). Returns the reason, or null when the acceptance still holds. */
export function riskRevalidateAcceptance(r: any, tell = true): string | null {
  const why = acceptanceBreak(r, r.rl, r.ri);
  if (!why) return null;
  const acc = r.acceptance;
  r.invalidatedAcceptance = { ...acc, invalidatedAt: todayIso(), invalidatedReason: why };
  delete r.acceptance; r.status = "Open"; r.treat = "Mitigate";
  riskLog(r, "Acceptance invalidated: " + why);
  wsLog("risk.acceptance.invalidated", r.id + ": " + why + (acc.board ? " (Board ref " + acc.board.ref + ")" : ""), "Risk");
  if (tell) tellDemo([r.owner, acc.recordedBy], "risk", "/ws/risk", acceptanceEndedText(r, why));
  return why;
}
/** Drop an acceptance that is waiting for a decision (risk closed or reopened) and withdraw its approval request. */
export function riskCancelPending(r: any, why: string): boolean {
  const p = r.pendingAcceptance; if (!p) return false;
  const ap = approvals.get().list.find((a) => a.id === p.approvalId);
  if (ap && ap.status === "Pending") { ap.status = "Withdrawn"; ap.decidedReason = why.slice(0, 300); approvals.set((s) => ({ list: [...s.list] })); }
  delete r.pendingAcceptance; riskLog(r, "Pending acceptance cancelled: " + why);
  wsLog("risk.acceptance.pending_cancelled", r.id + ": " + why + " (" + (p.board?.ref || "") + ", " + (p.approvalId || "") + ")", "Risk");
  return true;
}
/** Open treatment actions (not done, not cancelled) block closing. */
export const riskOpenActions = (r: any): any[] => (r.actions || []).filter((a: any) => !a.done && !a.cancelled);

export const RISK_CSV_COLS = ["id", "title", "cat", "team", "jur", "owner", "l", "i", "cl", "ci", "rl", "ri", "inherentScore", "currentScore", "residualScore", "rating", "priority", "treat", "status", "review", "identified", "reviewed", "boardRef", "boardDate", "acceptanceState"];
/* friendly header labels so an exported register re-imports cleanly (export -> edit -> re-import by Risk ID) */
export const RISK_CSV_HEADERS = ["Risk ID", "Title", "Category", "Team", "Jurisdiction", "Owner", "Likelihood", "Impact", "Current likelihood", "Current impact", "Residual likelihood", "Residual impact", "Inherent score", "Current score", "Residual score", "Rating", "Priority", "Treatment", "Status", "Review", "Identified", "Reviewed", "Board decision ref", "Board decision date", "Acceptance state"];
