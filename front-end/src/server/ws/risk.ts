/* Server-only. The risk register on the server (production programme group 3; inventory group 3, section 1): risks with their review workflow,
   scores, mapped controls, treatment actions, acceptance on the ISO/IEC 27005 ladder, Board-approved acceptance above 15 verified by a second
   person (four-eyes request `risk.board-evidence`), closing, interested parties, register snapshots and the import of a register (an import
   that changes existing risks waits for a second admin, request `risk.import`). People are compared by user id. Deliberate differences from the
   demonstration, decided for production: approve and request changes only on a submitted risk, and requesting changes returns the risk to Open;
   submit only from a draft; close only an open risk; reopen only an accepted one; an import never sets a status (the workflow does) and never
   creates a closed or accepted risk; a snapshot keeps the frozen register and a SHA-256 seal; parties have ids, link only existing risks and
   are not duplicated; an acceptance that runs out is recorded once, its owner told and the risk becomes Expired (GAP-033). The approver of a
   staged import, and its importer, read what approving does, row by row (owner decision 2026-12-06, item 5): an updated risk's fields that
   change with their current and imported values, every value of a new risk, and whether a risk changed since the import was staged (the
   staged record keeps each risk's version). */
import { createHash } from "node:crypto";
import { ROLE_LABEL, approvalBlock, reasonBlock } from "@/lib/rules";
import { acceptDays, validateAcceptExpiry, validateBoardEvidence } from "@/lib/riskBoard";
import { DUTY_LABEL, auditorKeptOut, dutiesOf, isDuty, isNoRole } from "@/lib/duties";
import { appetiteOf, settingOf, type OwnerAccept, type SettingValue } from "@/lib/governance";
import {
  RISK_BOARD_TTL_H, RISK_CATEGORIES, RISK_IMPORT_MAX_ROWS, RISK_IMPORT_TTL_H, RISK_SCORES, RISK_TREATMENTS, isoDayOf,
  riskAwaits, type RiskAcceptRules, RISK_ACCEPT_NOT_APPROVED, RISK_ANALYST_ACCEPT_BLOCK, riskAcceptRoleBlock, riskAcceptSodBlock, riskBand, riskCloseBlock, riskCloseRoleBlock, riskClosedBlock, riskDecideBlock, riskEditBlock, riskOwnerRoleBlock, riskReviewResetNote, riskReviewResets, RISK_CONTENT_LABEL, RISK_DESC_MAX, riskContentBlock, riskContentChanged, riskContentError, type RiskContent, RISK_OWNER_SELF,
  RISK_EXPIRED_CLOSE, RISK_EXPIRED_SUBMIT, riskAcceptedBy, riskCreateTreatBlock, riskRequiredAuthority, riskScore, riskSubmitBlock, roleBlock, SNAPSHOT_READ,
  recordTitleBlock,
  ACCEPTANCE_AUTHORITY, archivedControlBlock, RISK_DECIDE_NOT_APPROVED, riskAcceptPendingBlock, riskNoDeciderText,
} from "@/lib/rulesWs";
import { RISK_REVIEW_NOTE_MAX, RISK_REVIEW_OWNER_ONLY, riskReviewBlock, riskReviewNoteBlock, riskReviewedLine, acceptanceEndedText, acceptancesEndedText } from "@/lib/riskReview";
import { RISK_NO_REGISTER_ADMIN, requestDecidedText } from "@/lib/requestPath";
import type { Deps } from "../types";
import type { ApprovalRow, MemberRow } from "../directory";
import { liveEngagements, sharedSnapshotsOf, type Audit } from "./audits";
import { IMPORT_DIFF_GONE, IMPORT_DIFF_PAGE, IMPORT_WAITING_NOTE, importChanges, importDiffBlock, importDiffCounts, type ImportDiff, type ImportDiffRow, type ImportDiffSince, type ImportDiffValues } from "@/lib/riskImportDiff";
import { checkedWritten, convertedCount, convertedText, importScaleBlock, isImportScale, scaleLogText, type ImportScale, type WrittenScores } from "@/lib/riskImportScale";
import { approvalsView, approversAmong, asMember, assertApprovers, tellAbout, tellAboutRecord, decidingRole, opensRequest, invalid, memberIn, membersOf, missing, modAllowed, namesOf, ok, refuse, str, sweepApprovals, sweepDue, txt, wsRoute, type Member, type WsHelpers, baseOf, governanceIn } from "./common";
import { WsConflict, type Actor, type Rec, type WsTx } from "./store";
import type { ProgressNote } from "./issues";

/** A member who may own risk work: someone whose role opens the risk register or My Work (never a vendor or viewer account). */
export async function workOwner(d: Deps, a: Actor, v: { id?: unknown; name?: unknown }, mod: string, fallbackSelf = true) {
  return workOwnerIn(await membersOf(d, a), a, v, mod, fallbackSelf);
}
/** workOwner among members read before the unit of work (membersOf; connGuard.ts). */
export function workOwnerIn(ms: readonly Member[], a: Actor, v: { id?: unknown; name?: unknown }, mod: string, fallbackSelf = true) {
  const m = memberIn(ms, a, v, fallbackSelf);
  const role = ms.find((x) => x.id === m.id)?.role ?? "";
  if (!modAllowed(role, mod) && !modAllowed(role, "work")) invalid("Choose a member whose role can work on this.");
  return m;
}

/** `notes` (GAP-028): progress notes the action's owner adds from My Work when their role cannot open Risk (newest last). */
export interface RiskAction { text: string; owner: string; ownerId?: string; due: string; done: boolean; cancelled?: boolean; cancelReason?: string; at?: string; notes?: ProgressNote[] }
/** `by`: who accepted: at residual 15 or less the recorder's name and app role ("Jane Doe, Company Admin", GAP-034), above 15 "Board / CEO"
 *  with verified evidence. `recordedRole`: the recorder's app role. `required`: the ladder title the residual band requires (shown, not chosen). */
export interface Acceptance {
  by: string; at: string; until: string; note: string; comp: string; recordedBy: string; recordedById: string; score: number; recordedRole?: string; required?: string;
  board?: { ref: string; date: string; body: string; minutes: string; verifiedBy?: string; verifiedById?: string; verifiedAt?: string; approvalId?: string };
  /** Gap G4: the duty the second person must hold (`risk.authority.*`; absent or "any": none). */ authority?: string;
  approvalId?: string; expiredLogged?: boolean; invalidatedAt?: string; invalidatedReason?: string;
  /** Recorded by the risk's owner under the governance setting (0035): "concurrence" waits for, then names, the concurring person. */
  ownerAccepted?: "alone" | "concurrence";
  /** Phase 4d: the acceptance waits for a second person (`risk.fourEyesFrom`); "committee" for a High residual (the Risk Committee route). */
  second?: "second" | "committee"; secondBy?: string; secondById?: string; secondAt?: string; concurredBy?: string; concurredById?: string; concurredAt?: string;
}
export interface Risk {
  id: string; title: string; desc: string; cat: string; register: string; owner: string; ownerId: string;
  l: number; i: number; cl: number; ci: number; rl: number; ri: number; status: "Open" | "In review" | "Accepted" | "Expired" | "Closed"; treat: string;
  review: "Draft" | "Submitted" | "Approved" | "Changes requested"; linked: string[]; identified: string; reviewed: string;
  history: { ts: string; by: string; a: string }[]; actions: RiskAction[]; planned?: string;
  acceptance?: Acceptance; pendingAcceptance?: Acceptance; invalidatedAcceptance?: Acceptance;
  lastEditedBy?: string; lastEditedById?: string; submittedBy?: string; submittedById?: string; imported?: boolean;
  /** Who approved the review (cleared when a material change sends it back to Draft, GAP-030). */ approvedBy?: string; approvedById?: string; approvedAt?: string;
}
export interface RiskParty { id: string; party: string; req: string; loc: string; links: string[] }
/** `shared` is kept on older records only; whether a snapshot is shared, and with which engagements, is read from the engagements (GAP-021). */
export interface RiskSnapshot { id: string; at: string; count: number; scope: string; hash: string; sha256: string; by: string; byId: string; shared?: boolean; content: unknown[] }
interface ImportRow { id: string; title: string; cat: string; owner: string; l: number; i: number; rl: number; ri: number; treat: string; status: string; due: string; controls: string; /** the converted scores, as the file writes them (lib/riskImportScale.ts) */ was?: WrittenScores }
/** `versions`: the version of each existing risk the file updates, when it was staged (owner decision 2026-12-06, item 5: the approver is
 *  told when a risk changed since). Imports staged before it was kept have none. */
interface StagedImport { id: string; fileName: string; rows: ImportRow[]; nNew: number; nUpd: number; importer: string; importerId: string; approvalId: string; applied: boolean; versions?: Record<string, number>; /** the scale the importer chose for the scores (absent: staged before it was recorded) */ scale?: ImportScale }

export const RISK_KINDS = ["risk.board-evidence", "risk.import", "risk.owner-acceptance", "risk.acceptance.second", "risk.acceptance.committee"];
/** Phase 4d: a second person on an acceptance from a residual band (governance `risk.fourEyesFrom`); a High residual goes to the Risk Committee. */
export const SECOND_KIND = "risk.acceptance.second", COMMITTEE_KIND = "risk.acceptance.committee";
const BAND_RANK: Record<string, number> = { Low: 0, Medium: 1, High: 2, Extreme: 3 };
const FROM_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };
export const needsSecond = (residual: number, from: string) => BAND_RANK[riskBand(residual)] >= (FROM_RANK[from] ?? 0);
/** Governance (migration 0035, risk.ownerMayAccept "concurrence"): the risk's owner records the acceptance and a second-line person concurs. */
export const CONCUR_KIND = "risk.owner-acceptance";
const CONCUR_ROLES = ["admin", "analyst"];
/** Paging phase 1b: the most risks one register snapshot holds. A snapshot is complete or it is not taken: more is refused (audited,
 *  risk.register.snapshot.refused), never sealed with only part of the register. */
export const SNAPSHOT_MAX = 5000;
const RISK_SCAN_MAX = 100_000;
export const snapshotTooLarge = (n: number | null) => `The register holds ${n === null ? `more than ${SNAPSHOT_MAX.toLocaleString("en-GB")} risks in this scope` : `${n.toLocaleString("en-GB")} risks`}, more than the ${SNAPSHOT_MAX.toLocaleString("en-GB")} one snapshot can hold, so no snapshot was taken. Contact your Selvara administrator.`;
const BOARD = "Board / CEO";
const sRes = (r: Risk) => r.rl * r.ri;
/** Open for counts and lists: not Accepted or Closed (an Expired risk is open again: its acceptance ran out, GAP-033). */
const isOpen = (r: Risk) => r.status !== "Accepted" && r.status !== "Closed";
const roleLabel = (role: string) => ROLE_LABEL[role] ?? role;
/** GAP-033: an expired acceptance that a new acceptance or a reopen replaces is kept as `invalidatedAcceptance`, with why it ended. */
function retireExpired(t: WsTx, r: Risk, then: string) {
  if (r.status !== "Expired" || !r.acceptance) return;
  r.invalidatedAcceptance = { ...r.acceptance, invalidatedAt: isoDayOf(t.now), invalidatedReason: `expired on ${r.acceptance.until}; ${then}` };
  delete r.acceptance;
}
const openActions = (r: Risk) => (r.actions ?? []).filter((a) => !a.done && !a.cancelled);
const BANDS = ["Low", "Medium", "High", "Extreme"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isIso = (v: string) => ISO.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));
const neutral = (s: string) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s);

async function load(t: WsTx, id: string): Promise<Rec<Risk>> { return (await t.get<Risk>("risk", str(id, 40))) ?? missing("Risk"); }
const log = (t: WsTx, r: Risk, a: string, system = false) => { (r.history ??= []).push({ ts: isoDayOf(t.now), by: system ? "System" : t.actor.name, a: a.slice(0, 500) }); };
const touch = (t: WsTx, r: Risk) => { r.lastEditedBy = t.actor.name; r.lastEditedById = t.actor.id; };
const save = (t: WsTx, rec: Rec<Risk>) => t.update("risk", rec.id, rec.data, rec.version);
/** Marks every action's completion day once the last open one is done or cancelled, with a line in the history. */
const allDoneCheck = (t: WsTx, r: Risk) => { if (r.actions.every((x) => x.done || x.cancelled)) { r.actions.forEach((x) => { x.at ??= isoDayOf(t.now); }); log(t, r, "All treatment actions complete; exposure at residual"); } };
export const ACTION_NOTES_MAX = 100;
/** The open treatment action `n` of a risk that is not closed, for the owner path (GAP-028). */
export function openActionOf(r: Risk, n: unknown): RiskAction {
  refuse(riskClosedBlock(r.status));
  const i = Number(n); const a = Number.isInteger(i) && i >= 0 ? r.actions?.[i] : undefined; if (!a) return missing("Action");
  if (a.cancelled) invalid("This action was cancelled.");
  if (a.done) invalid("This action is already done.");
  return a;
}
/** GAP-028: the action's owner marks it done from My Work. Unlike the register's tick it does not make them the risk's last editor (that
 *  would let the real last editor approve their own changes), and it is never undone here: reopening stays with the roles that open Risk. */
export async function actionDoneIn(t: WsTx, rec: Rec<Risk>, n: unknown, via: string) {
  const r = rec.data; const a = openActionOf(r, n);
  a.done = true; log(t, r, `Action done: ${a.text} (${via})`); allDoneCheck(t, r);
  await save(t, rec); await t.audit("risk.action.done", `${r.id}: ${a.text}; ${via}`, "Risk");
  return a;
}
/** GAP-028: a progress note on the action (1 to 1,000 characters), kept on the action, in the risk's history and in the audit log. */
export async function actionNoteIn(t: WsTx, rec: Rec<Risk>, n: unknown, textIn: unknown, via: string) {
  const r = rec.data; const a = openActionOf(r, n); const text = txt(textIn, 1000); if (!text) invalid("Write the progress note.");
  if ((a.notes ??= []).length >= ACTION_NOTES_MAX) invalid(`An action can have at most ${ACTION_NOTES_MAX} progress notes.`);
  a.notes.push({ at: t.now, by: t.actor.name, byId: t.actor.id, text });
  log(t, r, `Progress on "${a.text.slice(0, 80)}": ${text}`);
  await save(t, rec); await t.audit("risk.action.noted", `${r.id}: ${a.text.slice(0, 80)}: ${text.slice(0, 200)}; ${via}`, "Risk");
  return a;
}

/** BP-024: a text before and after for the audit log, which keeps 300 characters of a value: a long one from just before the first difference. */
function changedPart(from: string, to: string): { from: string; to: string } {
  if (from.length <= 300 && to.length <= 300) return { from, to };
  let k = 0; while (k < from.length && k < to.length && from[k] === to[k]) k++;
  const at = Math.max(0, k - 40); return at ? { from: "…" + from.slice(at), to: "…" + to.slice(at) } : { from, to };
}
/** GAP-030: a material change to an approved risk sends its review back to Draft and clears the approver, in the history and the log. */
export async function reviewReset(t: WsTx, r: Risk, what: string): Promise<boolean> {
  if (!riskReviewResets(r.review)) return false;
  const by = r.approvedBy; r.review = "Draft"; delete r.approvedBy; delete r.approvedById; delete r.approvedAt;
  log(t, r, riskReviewResetNote(what, by));
  await t.audit("risk.review.reset", `${r.id}: ${what} changed after approval${by ? ` by ${by}` : ""}; review back to Draft`, "Risk");
  return true;
}
/** GAP-037: moves a risk to a new owner (the owner route, and offboarding), in its history; the owner is part of what was approved, so an
 *  approved risk goes back to Draft for the new owner to submit (GAP-030). The owner route is refused while an acceptance waits for a decision;
 *  offboarding is not, so it cancels the waiting acceptance and tells the people concerned. Returns whether the review was reset. */
export async function riskOwnerChanged(t: WsTx, r: Risk, to: { id: string; name: string }, why: string): Promise<boolean> {
  const from = r.owner; const fromId = r.ownerId; r.owner = to.name; r.ownerId = to.id;
  log(t, r, `Owner changed: ${from} → ${to.name} (${why.slice(0, 200)})`);
  if (r.pendingAcceptance) await cancelPending(t, r, `the owner changed (${why.slice(0, 200)})`, fromId);
  return reviewReset(t, r, "owner");
}
/** Tells the owner of an acceptance's risk and whoever recorded it that it ended, with the risk's page. */
const riskPath = (id: string) => `/ws/risk/${id}`;
const tellEnded = (t: WsTx, r: Risk, acc: Acceptance, why: string) => tellAboutRecord(t, [r.ownerId, acc.recordedById], "risk", riskPath(r.id), acceptanceEndedText(r, why));
/** Owner decision 2026-12-29: the risk's owner records a review that changed nothing. It does not make them the last editor, and the scores and
 *  the approval stay (lib/riskReview.ts). `via`: from My Work, for an owner whose role does not open the register. */
export async function reviewedIn(t: WsTx, rec: Rec<Risk>, noteIn: unknown, via = "") {
  const r = rec.data; if (r.ownerId !== t.actor.id) refuse(RISK_REVIEW_OWNER_ONLY);
  const why = riskReviewBlock(r); if (why) invalid(why);
  const note = txt(noteIn, RISK_REVIEW_NOTE_MAX); const bad = riskReviewNoteBlock(note); if (bad) invalid(bad);
  r.reviewed = isoDayOf(t.now); log(t, r, riskReviewedLine(note)); await save(t, rec);
  await t.audit("risk.reviewed", `${r.id}: ${note}${via ? `; ${via}` : ""}`, "Risk");
  return { reviewed: r.reviewed };
}
/** The highest band index an acceptance covers: the band it was accepted at. */
const capIdx = (acc: Acceptance) => BANDS.indexOf(riskBand(acc.score));
/** Why the risk's acceptance no longer holds at its residual (above the accepted band, or above 15 without Board evidence), or "" when it
 *  holds or the risk is not accepted. Pure: revalidate applies it, the import's diff only says it (importDiffOf). */
function acceptanceBreach(r: Risk): string {
  if (r.status !== "Accepted" || !r.acceptance) return "";
  const acc = r.acceptance; const sc = sRes(r);
  if (BANDS.indexOf(riskBand(sc)) > capIdx(acc)) return `residual rose to ${riskBand(sc)} (${sc}), above the accepted band`;
  if (sc > 15 && !acc.board) return `residual ${sc} is above 15 and has no Board approval evidence`;
  return "";
}
/** After a score change: an acceptance that no longer holds goes away (kept as `invalidatedAcceptance`) and the risk is Open again; its owner and
 *  whoever recorded it are told (`ended`: collected instead, for an import that tells each person once). */
async function revalidate(t: WsTx, r: Risk, ended?: Ended[]): Promise<string | null> {
  const why = acceptanceBreach(r); if (!why) return null;
  const acc = r.acceptance!;
  r.invalidatedAcceptance = { ...acc, invalidatedAt: isoDayOf(t.now), invalidatedReason: why };
  delete r.acceptance; r.status = "Open"; r.treat = "Mitigate";
  log(t, r, "Acceptance invalidated: " + why);
  await t.audit("risk.acceptance.invalidated", `${r.id}: ${why}${acc.board ? ` (Board ref ${acc.board.ref})` : ""}`, "Risk");
  if (ended) ended.push({ id: r.id, title: r.title, why, who: [r.ownerId, acc.recordedById] }); else await tellEnded(t, r, acc, why);
  return why;
}
interface Ended { id: string; title: string; why: string; who: (string | undefined)[] }
/** One notice for each person whose acceptances an import ended. */
async function tellAllEnded(t: WsTx, ended: readonly Ended[]) {
  for (const id of new Set(ended.flatMap((x) => x.who))) { const theirs = ended.filter((x) => x.who.includes(id)); await tellAboutRecord(t, [id], "risk", theirs.length === 1 ? riskPath(theirs[0].id) : "/ws/risk", theirs.length === 1 ? acceptanceEndedText(theirs[0], theirs[0].why) : acceptancesEndedText(theirs.map((x) => x.id))); }
}
const govOf = governanceIn;
/** Drops an acceptance waiting for a decision, withdraws its request and tells the person who recorded it and the risk's owner (never the
 *  person acting, nor `gone`, someone who is leaving). */
async function cancelPending(t: WsTx, r: Risk, why: string, gone?: string) {
  const p = r.pendingAcceptance; if (!p) return;
  const a = p.approvalId ? await t.approval(p.approvalId, RISK_KINDS) : null;
  if (a && a.status === "Pending") await t.setApproval(a.id, "Withdrawn", why.slice(0, 300));
  delete r.pendingAcceptance; log(t, r, "Pending acceptance cancelled: " + why);
  await t.audit("risk.acceptance.pending_cancelled", `${r.id}: ${why} (${p.board?.ref ?? ""}, ${p.approvalId ?? ""})`, "Risk");
  await tellAboutRecord(t, [p.recordedById, r.ownerId].filter((id) => id !== gone), "risk", riskPath(r.id), `The acceptance of risk ${r.id} ${r.title.slice(0, 80)} that was waiting for a decision was cancelled: ${why}.`);
}
/** What an acceptance waits for: its Board evidence to be verified, a second-line concurrence with its owner's acceptance, a second person's
 *  approval, or (a High residual) the Risk Committee's; with the request each one makes. */
type Waiting = "board" | "concurrence" | "second" | "committee";
const waitingFor = (p: Acceptance): Waiting => (p.board ? "board" : p.second ?? "concurrence");
const ASKS: Record<Waiting, { kind: string; approverRoles: string[] }> = {
  board: { kind: "risk.board-evidence", approverRoles: ["admin", "owner"] }, concurrence: { kind: CONCUR_KIND, approverRoles: CONCUR_ROLES },
  second: { kind: SECOND_KIND, approverRoles: ["admin", "owner"] }, committee: { kind: COMMITTEE_KIND, approverRoles: ["admin", "owner"] },
};
/** Whether a request is for the decision of a risk acceptance (acceptanceDecision), not an import. */
export const isAcceptanceKind = (kind: string): boolean => Object.values(ASKS).some((x) => x.kind === kind);
const DECIDE_SOD: Record<Waiting, string> = {
  board: "Segregation of duties: you recorded, own or last edited this risk, so you cannot verify its Board evidence.",
  concurrence: "Segregation of duties: you recorded, own, edited or submitted this risk, so you cannot concur with its acceptance.",
  second: "Segregation of duties: you recorded, own, edited or submitted this risk, so you cannot approve its acceptance.",
  committee: "Segregation of duties: you recorded, own, edited or submitted this risk, so you cannot approve its acceptance.",
};
/** What a person who decides by duty alone is told when nothing of that risk waits for them. */
export const NOTHING_TO_DECIDE = "No acceptance is waiting for your decision.";
/** Who that acceptance needs, in words and by plan, for the refusal of someone else's decision and when the company has nobody who could make it. */
function decidersInWords(w: Waiting, regulated: boolean, authority: string | undefined): string {
  const who = w === "board" || w === "committee" ? (regulated ? "a Risk Committee member" : "a Company Admin, a Process Owner or a Risk Committee member")
    : w === "second" ? (regulated ? "a Process Owner or a Compliance Lead" : "a Company Admin or a Process Owner") : regulated ? "a Risk Analyst or a Compliance Lead" : "a Company Admin or a Risk Analyst";
  return isDuty(authority) && !who.endsWith(DUTY_LABEL[authority]) ? `${who} who holds the ${DUTY_LABEL[authority]} duty` : who;
}
/** Why this person cannot approve, and why they cannot reject, the acceptance that waits on this risk (null: they may). The one rule for the
 *  decision routes and for the buttons (riskData sends it with each waiting acceptance): never the person who recorded it, the risk's owner,
 *  its last editor or its submitter; then their role or duty and the shared approval rule. Approving also needs the acceptance authority the
 *  company set when it was recorded (gap G4) and, when the company requires it, a review that is Approved now. A rejection needs neither. */
export interface AcceptanceDecision { approve: string | null; reject: string | null }
export function acceptanceDecision(me: Actor, r: Risk, a: ApprovalRow | null | undefined, gov: Record<string, SettingValue>, now: number): AcceptanceDecision {
  const p = r.pendingAcceptance; if (!p || !a) { const none = "No acceptance is waiting for a decision."; return { approve: none, reject: none }; }
  const w = waitingFor(p); const base = baseOf(me, a);
  const never = [p.recordedById, r.ownerId, r.lastEditedById, r.submittedById].includes(me.id) ? DECIDE_SOD[w]
    : !isNoRole(base) && !a.approverRoles.includes(base) ? `This acceptance is decided by ${decidersInWords(w, me.tier === "regulated", p.authority)}.`
    : approvalBlock({ key: me.id, base }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, now);
  const approve = never ?? (isDuty(p.authority) && !(me.duties ?? []).includes(p.authority) ? `This acceptance is approved by a ${DUTY_LABEL[p.authority]} (Team & Rules › Governance, Risk; Team & Rules › Duties).`
    : settingOf<string>(gov, "risk.acceptNeedsApproved") === "required" && r.review !== "Approved" ? RISK_DECIDE_NOT_APPROVED : null);
  return { approve, reject: never };
}
/** The active members who could decide the acceptance being recorded, by the decision's own rule (`rows`: read before the unit of work). With
 *  none it is refused, naming who is missing: a request nobody can decide would only expire. */
function decidersOf(me: Actor, rows: readonly MemberRow[], w: Waiting, forbid: readonly string[], authority?: string): Member[] {
  const tier = me.tier ?? "standard"; const duties = new Map(rows.map((m) => [m.userId, dutiesOf(m.role, m.duties ?? [], tier).effective]));
  const who = approversAmong(rows, me, "risk", ASKS[w]).filter((m) => !forbid.includes(m.id) && (!isDuty(authority) || (duties.get(m.id) ?? []).includes(authority)));
  const auditor = rows.some((m) => m.userId !== me.id && m.status === "Active" && auditorKeptOut(duties.get(m.userId) ?? [], ASKS[w].kind)); // one is left out of the decision: said, so the answer is not taken for wrong
  if (!who.length) invalid(riskNoDeciderText(`${decidersInWords(w, tier === "regulated", authority)}${auditor ? " who is not an Internal Auditor" : ""}`));
  return who;
}
/** Tells the people who may decide it that an acceptance waits, with a link to where they decide: the register, or My Work when their role does
 *  not open it (or does not decide there). */
async function tellDeciders(t: WsTx, r: Risk, who: readonly Member[], a: ApprovalRow) {
  const by = new Date(a.expiresAt).toISOString().slice(0, 16).replace("T", " ");
  for (const m of who) await t.notify(m.id, `${t.actor.name} recorded an acceptance of risk ${r.id} ${r.title.slice(0, 80)} that waits for a decision you may make. It expires ${by} UTC.`, modAllowed(m.role, "risk") && a.approverRoles.includes(m.role) ? riskPath(r.id) : "/ws/work");
}
function finalize(t: WsTx, r: Risk, by: { id: string; name: string }) {
  const p = r.pendingAcceptance!;
  retireExpired(t, r, "accepted again with Board evidence");
  r.status = "Accepted"; r.treat = "Accept";
  r.acceptance = { ...p, board: { ...p.board!, verifiedBy: by.name, verifiedById: by.id, verifiedAt: isoDayOf(t.now), approvalId: p.approvalId } };
  delete r.pendingAcceptance;
  log(t, r, `Board evidence ${p.board!.ref} verified by ${by.name}; risk accepted`);
}

/** Requests that ran out, pending acceptances whose request ended elsewhere, staged imports that ended, and acceptances past their date. Each
 *  request is read by the id its record names (paging phase 1c): one is taken as withdrawn only when the company truly has no such request,
 *  never because newer requests pushed it out of the newest 200. Paging phase 1b: only the records concerned are read (risks with a pending
 *  acceptance, staged imports not applied, accepted risks whose acceptance ran out and is not recorded yet), never the oldest 5,000 of a list;
 *  at most SWEEP_MAX expiries are recorded in one request and the next continues. */
export async function sweepRisk(t: WsTx) {
  await sweepApprovals(t, RISK_KINDS);
  const today = isoDayOf(t.now);
  await t.scan<Risk>("risk", { pendingAcceptance: true }, async (batch) => {
    const aps = new Map((await t.approvalsById(batch.map((x) => x.data.pendingAcceptance?.approvalId).filter((x): x is string => !!x), RISK_KINDS)).map((a) => [a.id, a]));
    for (const rec of batch) {
      const r = rec.data; const p = r.pendingAcceptance; if (!p) continue;
      const a = p.approvalId ? aps.get(p.approvalId) : undefined;
      const st = !a ? "Withdrawn" : a.status === "Pending" && a.expiresAt <= t.now ? "Expired" : a.status;
      if (st === "Pending" || st === "Approved") continue;
      delete r.pendingAcceptance;
      if (p.second) {
        log(t, r, `Second approval request ${st.toLowerCase()}; the acceptance is not effective`, true);
        await t.audit(`risk.acceptance.second_${st.toLowerCase()}`, `${r.id}, approval ${p.approvalId}`, "Risk", true);
      } else if (p.ownerAccepted === "concurrence") {
        log(t, r, `Concurrence request ${st.toLowerCase()}; the owner's acceptance is not effective`, true);
        await t.audit(`risk.acceptance.concurrence_${st.toLowerCase()}`, `${r.id}, approval ${p.approvalId}`, "Risk", true);
      } else {
        log(t, r, `Board evidence ${p.board?.ref} ${st.toLowerCase()}; acceptance not effective`, true);
        await t.audit(`risk.board-evidence.${st.toLowerCase()}`, `${r.id} — Board ref ${p.board?.ref}, approval ${p.approvalId}`, "Risk", true);
      }
      if (st === "Expired") await tellAboutRecord(t, [p.recordedById], "risk", riskPath(r.id), `Nobody decided the acceptance you recorded for risk ${r.id} ${r.title.slice(0, 80)} in time, so it did not take effect. Record it again if the risk is still to be accepted.`, true);
      await save(t, rec);
    }
  });
  /* GAP-033: an accepted risk whose acceptance is past its date becomes Expired, once, with its audit entry and the owner told. A risk whose
     expiry was recorded before Expired existed (expiredLogged) only changes status, with its own history line and audit entry. */
  await sweepDue<Risk>(t, "risk", { status: "Accepted", acceptanceUntil: { lt: today } }, async (rec) => {
    const r = rec.data; const acc = r.acceptance;
    if (!(r.status === "Accepted" && acc && acc.until < today)) return false;
    r.status = "Expired";
    if (!acc.expiredLogged) {
      acc.expiredLogged = true;
      log(t, r, `Acceptance expired on ${acc.until}; the risk is Expired: accept it again or reopen it`, true);
      await t.audit("risk.acceptance.expired", `${r.id}: accepted by ${acc.by} until ${acc.until}; status Expired`, "Risk", true);
      await tellAboutRecord(t, [r.ownerId], "risk", riskPath(r.id), `The acceptance of risk ${r.id} ${r.title.slice(0, 80)} expired on ${acc.until}. Accept it again or reopen it.`, true);
    } else {
      log(t, r, `Status set to Expired: the acceptance expired on ${acc.until}`, true);
      await t.audit("risk.acceptance.expired", `${r.id}: status Expired (the expiry on ${acc.until} was recorded earlier)`, "Risk", true);
    }
    await save(t, rec); return true;
  });
  await t.scan<StagedImport>("risk-import", { applied: false }, async (batch) => {
    const aps = new Map((await t.approvalsById(batch.map((x) => x.data.approvalId).filter((x): x is string => typeof x === "string" && !!x), RISK_KINDS)).map((a) => [a.id, a]));
    for (const rec of batch) {
      const x = rec.data; if (x.applied) continue;
      const a = aps.get(x.approvalId);
      if (!a || (a.status !== "Pending" && a.status !== "Approved") || a.expiresAt <= t.now && a.status === "Pending") { await t.remove("risk-import", rec.id, rec.version); }
    }
  });
}

/** The register as the screens read it. `names`: the members' names, read before the unit of work (namesOf; connGuard.ts), as is `gov`. Each
 *  waiting acceptance comes with `decide`: why the reader cannot approve or reject it now, or null (never stored). */
export async function riskData(t: WsTx, names: Map<string, string>, gov: Record<string, SettingValue>) {
  await sweepRisk(t);
  const risks = (await t.list<Risk>("risk")).map((x) => x.data);
  const asked = new Map((await t.approvalsById(risks.map((r) => r.pendingAcceptance?.approvalId).filter((x): x is string => !!x), RISK_KINDS)).map((a) => [a.id, a]));
  const audits = (await t.list<Audit>("audit")).map((x) => x.data);
  /* GAP-021: a snapshot is shared only with the engagements management shared it with */
  const sharedWith = (id: string) => audits.filter((a) => sharedSnapshotsOf(a).includes(id)).map((a) => `${a.id} ${a.name}`);
  const snapshots = (await t.list<RiskSnapshot>("risk-snapshot")).map((x) => { const { content: _c, ...s } = x.data; void _c; const w = sharedWith(s.id); return { ...s, shared: w.length > 0, sharedWith: w }; }).reverse();
  return {
    risks: risks.map((r) => (r.pendingAcceptance ? { ...r, pendingAcceptance: { ...r.pendingAcceptance, decide: acceptanceDecision(t.actor, r, asked.get(r.pendingAcceptance.approvalId ?? ""), gov, t.now) } } : r)),
    parties: (await t.list<RiskParty>("risk-party")).map((x) => x.data),
    snapshots, approvals: await approvalsView(t, RISK_KINDS, names),
    /** engagements whose auditor has live access: the screen warns before a snapshot is taken */ liveAudits: liveEngagements(audits, t.now),
  };
}

function newRisk(t: WsTx, id: string, f: { title: string; desc: string; cat: string; owner: { id: string; name: string }; l: number; i: number; rl: number; ri: number; treat: string }): Risk {
  const today = isoDayOf(t.now);
  return {
    id, title: f.title, desc: f.desc, cat: f.cat, register: "Information Security", owner: f.owner.name, ownerId: f.owner.id,
    l: f.l, i: f.i, rl: f.rl, ri: f.ri, cl: Math.max(f.rl, f.l - 1), ci: Math.max(f.ri, f.i - 1), status: "Open", treat: f.treat, review: "Draft", linked: [],
    identified: today, reviewed: today, history: [], actions: [], lastEditedBy: t.actor.name, lastEditedById: t.actor.id,
  };
}
const nextRiskId = async (t: WsTx) => { for (;;) { const id = `RK-${String(await t.next("risk", 0)).padStart(2, "0")}`; if (!(await t.get("risk", id))) return id; } };
/** Creates a risk (also used by other modules: an AI signal). It starts as a Draft for its owner to review, with its own audit entry. */
export async function createRiskIn(t: WsTx, f: { title: string; desc: string; cat: string; owner: { id: string; name: string }; l: number; i: number; rl: number; ri: number; source: string }) {
  const id = await nextRiskId(t);
  const risk = newRisk(t, id, { ...f, treat: "Mitigate" }); log(t, risk, `Risk identified from ${f.source}`);
  await t.insert("risk", id, risk); await t.audit("risk.created", `${id} ${f.title}`, "Risk");
  await tellAboutRecord(t, [f.owner.id], "risk", riskPath(id), `${t.actor.name} made you the owner of risk ${id} ${f.title.slice(0, 80)}.`);
  return risk;
}

/** Why an imported owner was not set (GAP-035): shown in the import's entry and by the screen. */
export const NO_OWNER_WHY = "not one member of that name whose role can work on risks";
/** GAP-035: an owner named in the file must be the only member of that name, and their role must open Risk or My Work (workOwnerIn's rule, as
 *  when a risk is created). null: the file names nobody ("Unassigned"); false: the owner is not set (a new risk is Unassigned, an updated one
 *  keeps its owner, and the row counts). Shared by applyRows and the approver's diff (importDiffOf). */
function importOwner(members: readonly Member[], name: string): { id: string; name: string } | null | false {
  if (name.toLowerCase() === "unassigned") return null; // the file names nobody
  const hits = members.filter((m) => m.name.toLowerCase() === name.toLowerCase()); const m = hits.length === 1 ? hits[0] : null;
  if (m && (modAllowed(m.role, "risk") || modAllowed(m.role, "work"))) return { id: m.id, name: m.name };
  return false;
}
/** The values an import row sets on an existing risk, set on `r`; returns the lines for its history, in order. Shared by applyRows and the
 *  approver's diff (importDiffOf, on a copy), so the diff shows what approving does. */
function importInto(r: Risk, a: ImportRow, o: { id: string; name: string } | null, today: string): string[] {
  const conv = convertedText(a.was, a); const lines: string[] = conv ? [conv] : [];
  r.title = a.title; r.cat = a.cat; r.l = a.l; r.i = a.i; r.rl = a.rl; r.ri = a.ri; r.cl = Math.max(a.rl, a.l - 1); r.ci = Math.max(a.ri, a.i - 1);
  if (o) { r.owner = o.name; r.ownerId = o.id; }
  // GAP-031: an import never sets Accept (the acceptance workflow does), and an accepted or expired risk keeps its treatment
  if (r.status !== "Accepted" && r.status !== "Expired") { if (a.treat === "Accept") { if (r.treat !== "Accept") lines.push("Import asked for treatment Accept; treatment kept (record an acceptance through the workflow)"); } else r.treat = a.treat; }
  if (a.status && a.status !== r.status) lines.push(`Import asked for status ${a.status}; status kept (use the workflow to change it)`);
  if (a.due) r.planned = a.due;
  if (a.controls) r.desc = ((r.desc ? r.desc + " · " : "") + "Existing controls: " + a.controls).slice(0, 2000);
  r.reviewed = today;
  return lines;
}
/** The new risk an import row makes (`id` "" when one is assigned on approval); an import never creates an accepted risk (GAP-031). */
function importedRisk(t: WsTx, id: string, a: ImportRow, o: { id: string; name: string } | null, editor: { id: string; name: string }): Risk {
  const r = newRisk(t, id, { title: a.title, desc: a.controls ? "Existing controls: " + a.controls : "", cat: a.cat, owner: o ?? { id: "", name: "Unassigned" }, l: a.l, i: a.i, rl: a.rl, ri: a.ri, treat: a.treat === "Accept" ? "Mitigate" : a.treat });
  r.imported = true; r.lastEditedBy = editor.name; r.lastEditedById = editor.id; if (a.due) r.planned = a.due;
  return r;
}
/** Applies an import's rows (re-validated on the server) as `editor`. Existing ids update, others are new; an import never sets a status.
 *  `updates` false (an import applied at once, without the `risk.import` approval): a row whose risk exists by now refuses the whole import,
 *  so an update is never applied without its second admin (paging phase 1a; deny by default). */
async function applyRows(t: WsTx, rows: ImportRow[], fileName: string, editor: { id: string; name: string }, members: readonly Member[], updates: boolean, scale: ImportScale | undefined) {
  let nNew = 0, nUpd = 0, nClosed = 0, nWaiting = 0, nNoOwner = 0; const today = isoDayOf(t.now); const added = new Set<string>(); const ended: Ended[] = []; // risks this import created (a later row may repeat one), and the acceptances it ended
  const ownerOf = (name: string) => { const o = importOwner(members, name); if (o === false) nNoOwner++; return o || null; };
  for (const a of rows) {
    const rec = a.id ? await t.get<Risk>("risk", a.id) : null;
    if (rec && !updates && !added.has(rec.id)) throw new WsConflict("The register changed while the file was imported. Import it again.");
    if (rec) {
      const r = rec.data;
      if (riskClosedBlock(r.status)) { nClosed++; continue; } // GAP-030: a closed risk is final, an import leaves it as it is
      if (riskAcceptPendingBlock(r)) { nWaiting++; continue; } // nobody decides on content that moved: left as it is until the acceptance is decided
      for (const line of importInto(r, a, a.owner ? ownerOf(a.owner) : null, today)) log(t, r, line);
      r.lastEditedBy = editor.name; r.lastEditedById = editor.id;
      log(t, r, `Updated by import (${fileName})`);
      await reviewReset(t, r, `content (import ${fileName})`);
      await revalidate(t, r, ended);
      await save(t, rec); nUpd++;
    } else {
      const id = a.id && ID_RE.test(a.id) ? a.id : await nextRiskId(t);
      if (await t.get("risk", id)) continue;
      const r = importedRisk(t, id, a, a.owner ? ownerOf(a.owner) : null, editor);
      log(t, r, `Imported from ${fileName}`); const conv = convertedText(a.was, a); if (conv) log(t, r, conv);
      await t.insert("risk", id, r); added.add(id); nNew++;
    }
  }
  await tellAllEnded(t, ended);
  await t.audit("risk.register.imported", `${nNew} new, ${nUpd} updated (${fileName})${nClosed ? `; ${nClosed} closed risk${nClosed === 1 ? "" : "s"} left unchanged` : ""}${nWaiting ? `; ${nWaiting} risk${nWaiting === 1 ? "" : "s"} with an acceptance awaiting a decision left unchanged` : ""}${nNoOwner ? `; ${nNoOwner} owner${nNoOwner === 1 ? "" : "s"} not set (${NO_OWNER_WHY})` : ""}${scaleLogText(scale, convertedCount(rows))}`, "Risk");
  return { nNew, nUpd, ...(nClosed ? { nClosed } : {}), ...(nWaiting ? { nWaiting } : {}), ...(nNoOwner ? { nNoOwner } : {}) };
}
/** Owner decision 2026-12-06 (item 5): what approving a staged import does, row by row, from its rows and the register as it is now, with
 *  applyRows' own rules on copies (importOwner, importInto, importedRisk, the review reset, the acceptance check): nothing is written. An
 *  updated risk shows the fields that change, from its current values (never the ones it had when staged) to the imported ones; a new risk
 *  every value; a closed one is left unchanged. `since` compares each risk's version with the one staged. People by name (`names`). */
async function importDiffOf(t: WsTx, x: StagedImport, members: readonly Member[], names: Map<string, string>): Promise<ImportDiffRow[]> {
  const today = isoDayOf(t.now); const editor = { id: x.importerId, name: x.importer };
  const recs = new Map((await t.getMany<Risk>("risk", [...new Set(x.rows.map((a) => a.id).filter(Boolean))])).map((r) => [r.id, r]));
  const work = new Map<string, Risk>(); // the risks as the earlier rows of this file leave them (a later row may repeat an id)
  const person = (id: string | undefined, name: string | undefined) => (id && names.get(id)) || name || "";
  const shown = (r: Risk): ImportDiffValues => ({ ownerKey: r.ownerId ?? "", values: {
    title: r.title, desc: r.desc ?? "", cat: r.cat, owner: person(r.ownerId, r.owner) || "Unassigned",
    l: String(r.l), i: String(r.i), cl: String(r.cl), ci: String(r.ci), rl: String(r.rl), ri: String(r.ri), treat: r.treat, planned: r.planned ?? "", status: r.status, review: r.review,
  } });
  return x.rows.map((a, k): ImportDiffRow => {
    const rec = a.id ? recs.get(a.id) : undefined; const earlier = a.id ? work.get(a.id) : undefined; const cur = earlier ?? rec?.data;
    const staged = a.id ? x.versions?.[a.id] : undefined;
    const since: ImportDiffSince = earlier ? null : !x.versions ? (rec ? "unknown" : null) : staged !== undefined ? (!rec ? "removed" : rec.version !== staged ? "changed" : "same") : rec ? "created" : null;
    const notes: string[] = earlier ? ["An earlier row of this file also changes this risk; this row applies after it."] : [];
    const o = a.owner ? importOwner(members, a.owner) : null;
    if (o === false) notes.push(`Owner not set: the file names "${a.owner}", and there is ${NO_OWNER_WHY}.`);
    if (cur && riskClosedBlock(cur.status)) return { n: k + 1, id: cur.id, title: cur.title, kind: "closed", changes: [], unchanged: 0, since, notes: [...notes, "Closed risks are final: the import leaves this one unchanged."] };
    if (cur && riskAcceptPendingBlock(cur)) return { n: k + 1, id: cur.id, title: cur.title, kind: "waiting", changes: [], unchanged: 0, since, notes: [...notes, IMPORT_WAITING_NOTE] };
    if (cur) {
      const next = structuredClone(cur);
      notes.push(...importInto(next, a, o || null, today));
      if (riskReviewResets(next.review)) next.review = "Draft"; // GAP-030 (reviewReset): shown as the Review field's change
      const why = acceptanceBreach(next);
      if (why) { next.status = "Open"; next.treat = "Mitigate"; notes.push(`The acceptance no longer holds (${why}), so the risk becomes Open.`); }
      work.set(next.id, next);
      return { n: k + 1, id: next.id, title: next.title, kind: "update", ...importChanges(shown(cur), shown(next)), since, notes };
    }
    const r = importedRisk(t, a.id, a, o || null, editor);
    const conv = convertedText(a.was, a); if (conv) notes.push(conv);
    if (since === "removed") notes.push("Approving adds it again as a new risk with this ID.");
    if (a.treat === "Accept") notes.push("The file asks for treatment Accept; a new risk starts as Mitigate (record an acceptance through the workflow).");
    if (a.status && a.status !== "Open") notes.push(`The file asks for status ${a.status}; a new risk starts Open (use the workflow to change it).`);
    if (a.id) work.set(a.id, r); else notes.push("An ID is assigned when the import is approved.");
    return { n: k + 1, id: a.id, title: r.title, kind: "new", ...importChanges(null, shown(r)), since, notes };
  });
}
/** One imported row, checked again: lengths, enums, 1..5 scores, a real date, a valid id, the converted scores on the file's scale (refused
 *  before this by importScaleBlock when one does not match). */
function cleanRow(x: Record<string, unknown>, scale: ImportScale | undefined): ImportRow | null {
  const title = neutral(txt(x.title, 500)); if (!title) return null;
  const cat = RISK_CATEGORIES.find((c) => c.toLowerCase() === txt(x.cat, 60).toLowerCase()) ?? "Operational";
  const treat = (RISK_TREATMENTS as readonly string[]).includes(String(x.treat)) ? String(x.treat) : "Mitigate";
  const id = txt(x.id, 40); const due = txt(x.due, 10); const now = { l: riskScore(x.l), i: riskScore(x.i), rl: riskScore(x.rl), ri: riskScore(x.ri) };
  const was = scale ? checkedWritten(x.was, now, scale) : null;
  return {
    id: ID_RE.test(id) ? id : "", title, cat, owner: neutral(txt(x.owner, 100)), ...now, treat,
    status: ["Open", "In review", "Accepted", "Closed"].includes(String(x.status)) ? String(x.status) : "", due: isIso(due) && due >= "1900-01-01" && due <= "2200-12-31" ? due : "", controls: neutral(txt(x.controls, 500)),
    ...(was && Object.keys(was).length ? { was } : {}),
  };
}

/** An import that changes risks, with nobody but the person importing who could decide it. */
export { RISK_NO_REGISTER_ADMIN };

export function riskRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** A change by someone who may edit risks, on one risk, in one unit of work. A closed risk is final (GAP-030): refused before anything else,
   *  except by the routes that answer a closed risk in their own words (`closedOk`). `members`: the company's members, read before the unit
   *  of work (connGuard.ts) for the changes that name a person; `rows` are theirs with their duties. `material`: a change to what an acceptance
   *  is decided on (scores, mapped controls, treatment actions, the owner, the review), refused while one waits for a decision. */
  const edit = (fn: (d: Deps, t: WsTx, rec: Rec<Risk>, body: Record<string, unknown>, path: string[], members: Member[], gov: Record<string, SettingValue>, rows: MemberRow[]) => Promise<unknown>, opts: { closedOk?: boolean; members?: boolean; gov?: boolean; material?: boolean } = {}) => wsRoute(h, "risk", async (d, r, c) => {
    refuse(riskEditBlock(c.actor.role));
    const rows = opts.members ? await d.dir.members(c.actor.tenantId, c.actor.id, "Active") : []; const members = rows.map(asMember);
    const gov = opts.gov ? await govOf(d, c.actor) : {}; // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepRisk(t); const rec = await load(t, r.path[2]);
      if (!opts.closedOk) refuse(riskClosedBlock(rec.data.status));
      if (opts.material) { const why = riskAcceptPendingBlock(rec.data); if (why) invalid(why); }
      const out = await fn(d, t, rec, r.body, r.path, members, gov, rows); return ok({ ok: true, ...(out as object) });
    });
  });

  const acceptRulesOf = (gov: Parameters<typeof appetiteOf>[0]): RiskAcceptRules => ({ needsApproved: settingOf<string>(gov, "risk.acceptNeedsApproved") === "required", analystMay: settingOf<string>(gov, "risk.analystMayAccept") === "yes" });
  /* reading also records expiries; when two people load at the same moment one of them retries once instead of seeing a conflict */
  const data = wsRoute(h, "risk", async (d, _r, c) => {
    const names = namesOf(await membersOf(d, c.actor)); // read before the unit of work (connGuard.ts)
    const gov = await govOf(d, c.actor); const appetite = appetiteOf(gov); // phase 4d: appetite per category, as the company sets it
    const acceptRules = acceptRulesOf(gov); // the form is off with the reason the accept route gives
    try { return ok({ ...(await tx(d, c, (t) => riskData(t, names, gov))), appetite, acceptRules }); }
    catch (e) { if (!(e instanceof WsConflict)) throw e; return ok({ ...(await tx(d, c, (t) => riskData(t, names, gov))), appetite, acceptRules }); }
  });
  const create = wsRoute(h, "risk", async (d, r, c) => {
    refuse(riskEditBlock(c.actor.role));
    const title = txt(r.body.title, 200); if (!title) invalid("Risk title is required."); { const bad = recordTitleBlock("Risk title", title); if (bad) invalid(bad); }
    const treatBad = riskCreateTreatBlock(r.body.treat); if (treatBad) invalid(treatBad); // GAP-031
    const owner = await workOwner(d, c.actor, { id: r.body.ownerId, name: r.body.owner }, "risk");
    return tx(d, c, async (t) => {
      const id = await nextRiskId(t);
      const cat = (RISK_CATEGORIES as readonly string[]).includes(String(r.body.cat)) ? String(r.body.cat) : RISK_CATEGORIES[0];
      const treat = (RISK_TREATMENTS as readonly string[]).includes(String(r.body.treat)) ? String(r.body.treat) : "Mitigate";
      const risk = newRisk(t, id, { title, desc: txt(r.body.desc, 1000), cat, owner, l: riskScore(r.body.l), i: riskScore(r.body.i), rl: riskScore(r.body.rl), ri: riskScore(r.body.ri), treat });
      log(t, risk, "Risk identified and entered");
      await t.insert("risk", id, risk);
      await t.audit("risk.created", `${id} ${title}`, "Risk");
      await tellAboutRecord(t, [owner.id], "risk", riskPath(id), `${t.actor.name} made you the owner of risk ${id} ${title.slice(0, 80)}.`);
      return ok({ ok: true, id });
    });
  });
  /** BP-024: the title, description, category and treatment (a field left out keeps its value), with the values before and after in the audit
   *  log. An approved risk goes back to Draft; Accept is entered and left only through the acceptance and reopen routes. */
  const content = edit(async (_d, t, rec, b) => {
    const r = rec.data; { const why = riskContentBlock(r); if (why) invalid(why); }
    const given = (k: keyof RiskContent, max: number) => (b[k] === undefined ? r[k] ?? "" : txt(b[k], max));
    const next: RiskContent = { title: given("title", 200), desc: given("desc", RISK_DESC_MAX), cat: given("cat", 40), treat: given("treat", 20) };
    { const bad = riskContentError(r, next); if (bad) invalid(bad); }
    const changed = riskContentChanged(r, next); const names = changed.map((k) => RISK_CONTENT_LABEL[k]).join(", ");
    const changes = Object.fromEntries(changed.map((k) => [k, changedPart(r[k] ?? "", next[k])]));
    Object.assign(r, Object.fromEntries(changed.map((k) => [k, next[k]]))); touch(t, r); log(t, r, `Edited: ${names}`);
    const reset = await reviewReset(t, r, names); await save(t, rec);
    await t.audit("risk.edited", `${r.id}: ${names} changed`, "Risk", false, { record: { kind: "risk", id: r.id }, changes });
    return { changed, reviewReset: reset };
  });
  const scoreR = edit(async (_d, t, rec, b) => {
    const r = rec.data; const field = str(b.field, 4);
    if (!(RISK_SCORES as readonly string[]).includes(field)) invalid("Invalid score field");
    const v = riskScore(b.value); (r as unknown as Record<string, number>)[field] = v;
    r.reviewed = isoDayOf(t.now); touch(t, r); log(t, r, `Score updated (${field}=${v})`);
    const reviewWasReset = await reviewReset(t, r, "scores");
    const invalidated = await revalidate(t, r);
    await save(t, rec); await t.audit("risk.scored", `${r.id} ${field}=${v}`, "Risk");
    return { value: v, invalidated: invalidated ?? "", reviewReset: reviewWasReset };
  }, { material: true });
  /* A6 (owner decision): the six scores are saved together, only with an explicit Save, and saving still makes the person the last editor
     (SOD_MATRIX). Undo sends the scores from before with `expect`, the scores the save left: if anyone changed them since, it is refused (409). */
  const scoresR = edit(async (_d, t, rec, b) => {
    const r = rec.data; const cur = r as unknown as Record<string, number>;
    const set = (v: unknown, all: boolean): Record<string, number> => {
      if (!v || typeof v !== "object" || Array.isArray(v)) invalid("Scores are required.");
      const o = v as Record<string, unknown>; const out: Record<string, number> = {};
      for (const k of Object.keys(o)) { if (!(RISK_SCORES as readonly string[]).includes(k)) invalid("Invalid score field"); out[k] = riskScore(o[k]); }
      if (all && RISK_SCORES.some((f) => out[f] === undefined)) invalid("Invalid scores");
      return out;
    };
    const next = set(b.scores, false); const expect = b.expect === undefined ? null : set(b.expect, true); const undo = b.undo === true;
    if (expect && RISK_SCORES.some((f) => cur[f] !== expect[f])) throw new WsConflict("The scores were changed again after your save, so it cannot be undone. Check the current scores.");
    const before = Object.fromEntries(RISK_SCORES.map((f) => [f, cur[f]]));
    const changed = RISK_SCORES.filter((f) => next[f] !== undefined && next[f] !== cur[f]);
    if (!changed.length) invalid("No score changed.");
    for (const f of changed) cur[f] = next[f];
    const what = changed.map((f) => `${f}=${cur[f]}`).join(", ");
    r.reviewed = isoDayOf(t.now); touch(t, r); log(t, r, `${undo ? "Score change undone" : "Scores updated"} (${what})`);
    const reviewWasReset = await reviewReset(t, r, "scores");
    const invalidated = await revalidate(t, r);
    await save(t, rec); await t.audit(undo ? "risk.scored.reverted" : "risk.scored", `${r.id} ${what}`, "Risk");
    return { before, changed, invalidated: invalidated ?? "", reviewReset: reviewWasReset };
  }, { material: true });
  const mapC = edit(async (_d, t, rec, b) => {
    const r = rec.data; const cid = str(b.controlId, 40);
    const c = cid ? await t.get<{ id: string; archived?: unknown }>("control", cid) : null; if (!c) invalid("Control not found"); refuse(archivedControlBlock(c!.data));
    if ((r.linked ??= []).includes(cid)) invalid("Control already mapped");
    r.linked.push(cid); touch(t, r); log(t, r, "Mapped control " + cid); const reset = await reviewReset(t, r, "mapped controls"); await save(t, rec);
    await t.audit("risk.control.mapped", `${r.id} ← ${cid}`, "Risk");
    return { reviewReset: reset };
  }, { material: true });
  const unmapC = edit(async (_d, t, rec, _b, p) => {
    const r = rec.data; const cid = str(p[4], 40);
    if (!(r.linked ?? []).includes(cid)) invalid("That control is not mapped.");
    r.linked = r.linked.filter((x) => x !== cid); touch(t, r); log(t, r, "Unmapped control " + cid); const reset = await reviewReset(t, r, "mapped controls"); await save(t, rec);
    await t.audit("risk.control.unmapped", `${r.id} ✕ ${cid}`, "Risk");
    return { reviewReset: reset };
  }, { material: true });
  const addAct = edit(async (_d, t, rec, b, _p, members) => {
    const r = rec.data; const text = txt(b.text, 300); if (!text) invalid("Action is required.");
    const who = b.ownerId || b.owner ? workOwnerIn(members, t.actor, { id: b.ownerId, name: b.owner }, "risk", false) : null;
    const due = txt(b.due, 10);
    (r.actions ??= []).push({ text, owner: who?.name ?? "", ownerId: who?.id, due: isIso(due) ? due : "", done: false });
    touch(t, r); log(t, r, "Action added: " + text); const reset = await reviewReset(t, r, "treatment actions"); await save(t, rec);
    await t.audit("risk.action.added", `${r.id}: ${text}`, "Risk");
    await tellAboutRecord(t, [who?.id], "risk", riskPath(r.id), `${t.actor.name} gave you a treatment action on risk ${r.id}: ${text.slice(0, 120)}`);
    return { text, reviewReset: reset };
  }, { members: true, material: true });
  const actionAt = (r: Risk, p: string[]) => { const n = Number(p[4]); const a = Number.isInteger(n) ? r.actions?.[n] : undefined; return a ?? missing("Action"); };
  const toggleAct = edit(async (_d, t, rec, _b, p) => {
    const r = rec.data; const a = actionAt(r, p);
    if (a.cancelled) invalid("This action was cancelled.");
    if (r.pendingAcceptance) { // as the owner path: progress is recorded and does not make the person the last editor; nothing done is opened again
      if (a.done) invalid(riskAcceptPendingBlock(r)!);
      await actionDoneIn(t, rec, p[4], "while an acceptance waits for a decision"); return { done: true, text: a.text };
    }
    a.done = !a.done; touch(t, r); allDoneCheck(t, r);
    await save(t, rec); await t.audit(`risk.action.${a.done ? "done" : "reopened"}`, `${r.id}: ${a.text}`, "Risk");
    return { done: a.done, text: a.text };
  });
  const cancelAct = edit(async (_d, t, rec, b, p) => {
    const r = rec.data; const a = actionAt(r, p);
    if (a.done || a.cancelled) invalid("This action is already done or cancelled.");
    const why = txt(b.reason, 300); if (why.length < 10) invalid("Give a reason of at least 10 characters.");
    a.cancelled = true; a.cancelReason = why; touch(t, r); log(t, r, `Action cancelled: ${a.text} (${why})`); const reset = await reviewReset(t, r, "treatment actions"); await save(t, rec);
    await t.audit("risk.action.cancelled", `${r.id}: ${a.text}`, "Risk");
    return { text: a.text, reviewReset: reset };
  }, { material: true });
  const submit = edit(async (_d, t, rec) => {
    const r = rec.data; if (r.status === "Expired") invalid(RISK_EXPIRED_SUBMIT); // GAP-033: accept it again or reopen it
    const mapped = r.linked ?? []; const gone = (await t.getMany<{ archived?: unknown }>("control", mapped)).filter((x) => x.data.archived).length; // BP-015: an archived control does not count
    const bad = riskSubmitBlock(r.review, mapped.length - gone, gone); if (bad) invalid(bad);
    if (!isOpen(r)) invalid("Only an open risk can be submitted.");
    r.review = "Submitted"; r.status = "In review"; r.submittedBy = t.actor.name; r.submittedById = t.actor.id; touch(t, r); log(t, r, "Submitted for approval");
    await save(t, rec); await t.audit("risk.submitted", r.id, "Risk");
  }, { material: true });
  const decideReview = (approve: boolean) => wsRoute(h, "risk", async (d, r, c) => tx(d, c, async (t) => {
    const rec = await load(t, r.path[2]); const x = rec.data;
    refuse(riskDecideBlock({ role: c.actor.role, review: x.review, isEditorOrSubmitter: x.lastEditedById === c.actor.id || x.submittedById === c.actor.id, approve }));
    if (approve) {
      x.review = "Approved"; x.approvedBy = c.actor.name; x.approvedById = c.actor.id; x.approvedAt = isoDayOf(t.now);
      if (x.status === "In review") x.status = "Open"; log(t, x, "Approved"); await save(t, rec); await t.audit("risk.approved", x.id, "Risk");
      await tellAboutRecord(t, [x.submittedById, x.ownerId], "risk", riskPath(x.id), `${c.actor.name} approved risk ${x.id} ${x.title.slice(0, 80)}.`);
    }
    else {
      const note = txt(r.body.note, 500); if (!note) invalid("A note is required to request changes");
      x.review = "Changes requested"; if (x.status === "In review") x.status = "Open"; log(t, x, "Changes requested: " + note); await save(t, rec);
      await t.audit("risk.changes_requested", `${x.id}: ${note.slice(0, 200)}`, "Risk");
      await tellAboutRecord(t, [x.submittedById, x.ownerId], "risk", riskPath(x.id), `${c.actor.name} asked for changes to risk ${x.id}: ${note.slice(0, 120)}`);
    }
    return ok({ ok: true });
  }));
  const accept = edit(async (_d, t, rec, b, _p, _m, gov, rows) => {
    const r = rec.data; const me = t.actor;
    if (!isOpen(r)) invalid("This risk is already accepted or closed.");
    if (r.pendingAcceptance) invalid(r.pendingAcceptance.second ? "An acceptance is already awaiting a second approval." : r.pendingAcceptance.ownerAccepted === "concurrence" ? "An acceptance is already awaiting concurrence." : "An acceptance is already awaiting evidence verification.");
    if (r.review === "Submitted") invalid("The risk is awaiting approval. Decide the review first.");
    // phase 4d (review item 8): the assessment is approved before it is accepted; the second line does not accept (governance settings)
    const rules = acceptRulesOf(gov);
    if (rules.needsApproved && r.review !== "Approved") invalid(RISK_ACCEPT_NOT_APPROVED);
    if (me.role === "analyst" && !rules.analystMay) refuse(RISK_ANALYST_ACCEPT_BLOCK);
    refuse(riskAcceptRoleBlock(me.role, sRes(r)));
    const months = settingOf<number>(gov, "risk.maxAcceptanceMonths"); const mode = settingOf<OwnerAccept>(gov, "risk.ownerMayAccept");
    const isOwner = r.ownerId === me.id; const contributed = [r.lastEditedById, r.submittedById].includes(me.id); const sc0 = sRes(r);
    // governance (0035): the owner may record it alone (never as its editor or submitter: reviewer ≠ contributor) or with a second-line
    // concurrence (the concurring person is the independent one); never above 15, which is the Board's
    const ownerPath = isOwner && sc0 <= 15 && (mode === "concurrence" || (mode === "alone" && !contributed)) ? mode as "alone" | "concurrence" : null;
    if (!ownerPath) refuse(riskAcceptSodBlock(isOwner || contributed));
    const why = txt(b.why, 1000), comp = txt(b.comp, 500), until = txt(b.until, 10); const sc = sRes(r); const now = new Date(t.now);
    const forbid = [r.ownerId, r.lastEditedById, r.submittedById, me.id].filter((x): x is string => !!x); // none of them decides it
    if (!why) invalid("A rationale is required.");
    if (sc > 15) {
      refuse(roleBlock(me.role, "recording a Board-approved acceptance", "admin") ? "Only a company admin can record Board-approved acceptance." : null);
      const ev = validateBoardEvidence(b.board as never, now); if (!ev.ok) invalid(ev.msg!);
      if (why.length < 20) invalid("Give a reason of at least 20 characters.");
      const bad = validateAcceptExpiry(until, now, months); if (bad) invalid(bad);
      const e = ev.value!; const who = decidersOf(me, rows, "board", forbid);
      const ap = await t.request({
        ...ASKS.board, title: `Verify Board evidence ${e.ref} for ${r.id}`, subject: r.id, needs: 1, forbid, ttlMs: RISK_BOARD_TTL_H * 3600_000,
        payload: { riskId: r.id, ref: e.ref, date: e.date, body: e.body, minutes: e.minutes, residual: sc },
      });
      r.pendingAcceptance = { by: BOARD, at: isoDayOf(t.now), until, note: why, comp, recordedBy: me.name, recordedById: me.id, recordedRole: roleLabel(me.role), required: BOARD, score: sc, board: e, approvalId: ap.id };
      log(t, r, `Board evidence ${e.ref} recorded for acceptance; awaiting verification (${ap.id})`); await save(t, rec);
      await t.audit("risk.board-evidence.recorded", `${r.id} — Board ref ${e.ref} (${e.date}, ${e.body}), approval ${ap.id}`, "Risk");
      await tellDeciders(t, r, who, ap);
      return { pending: true, approvalId: ap.id, awaiting: riskAwaits(r.pendingAcceptance) };
    }
    /* GAP-034: the acceptance names the person recording it and their app role; the ladder title is only what the band requires */
    const role = roleLabel(me.role); const by = riskAcceptedBy(me.name, role); const required = riskRequiredAuthority(sc);
    if (until) { const e = validateAcceptExpiry(until, now, months); if (e) invalid(e); }
    const acc: Acceptance = { by, at: isoDayOf(t.now), until: until || isoDayOf(t.now + acceptDays(months) * 86400_000), note: why, comp, recordedBy: me.name, recordedById: me.id, recordedRole: role, required, score: sc,
      ...(ownerPath ? { ownerAccepted: ownerPath } : {}) };
    if (ownerPath === "concurrence") {
      const who = decidersOf(me, rows, "concurrence", forbid);
      const ap = await t.request({ ...ASKS.concurrence, title: `Concur with ${me.name} accepting their own risk ${r.id}`, subject: r.id, needs: 1, forbid, ttlMs: RISK_BOARD_TTL_H * 3600_000, payload: { riskId: r.id, residual: sc, until: acc.until } });
      r.pendingAcceptance = { ...acc, approvalId: ap.id };
      log(t, r, `Acceptance recorded by its owner ${me.name}; awaiting second-line concurrence (${ap.id})`); await save(t, rec);
      await t.audit("risk.acceptance.concurrence_requested", `${r.id} — ${by} (residual ${sc}), approval ${ap.id}`, "Risk");
      await tellDeciders(t, r, who, ap);
      return { pending: true, approvalId: ap.id, awaiting: riskAwaits(r.pendingAcceptance) };
    }
    if (needsSecond(sc, settingOf<string>(gov, "risk.fourEyesFrom"))) { // phase 4d: four-eyes; High goes to the Risk Committee
      const w = riskBand(sc) === "High" ? "committee" : "second"; const kind = ASKS[w].kind;
      const authority = settingOf<string>(gov, ACCEPTANCE_AUTHORITY[kind]);
      const who = isDuty(authority) ? ` by a ${DUTY_LABEL[authority]}` : ""; const deciders = decidersOf(me, rows, w, forbid, authority);
      const ap = await t.request({ ...ASKS[w], title: `${kind === COMMITTEE_KIND ? "Risk Committee: approve" : "Approve"} the acceptance of risk ${r.id} (residual ${sc})`, subject: r.id, needs: 1, forbid, ttlMs: RISK_BOARD_TTL_H * 3600_000, payload: { riskId: r.id, residual: sc, until: acc.until, ...(who ? { authority } : {}) } });
      r.pendingAcceptance = { ...acc, approvalId: ap.id, second: w, ...(who ? { authority } : {}) };
      log(t, r, `Acceptance recorded by ${me.name}; awaiting ${kind === COMMITTEE_KIND ? "the Risk Committee" : "a second approval"}${who} (${ap.id})`); await save(t, rec);
      await t.audit("risk.acceptance.second_requested", `${r.id} — ${by} (residual ${sc}, band requires ${required}), approval ${ap.id}${kind === COMMITTEE_KIND ? ", Risk Committee" : ""}${who ? `; to be approved${who}` : ""}`, "Risk");
      await tellDeciders(t, r, deciders, ap);
      return { pending: true, approvalId: ap.id, awaiting: riskAwaits(r.pendingAcceptance) };
    }
    retireExpired(t, r, "accepted again");
    r.status = "Accepted"; r.treat = "Accept";
    r.acceptance = acc;
    log(t, r, `Risk accepted by ${by}${ownerPath ? " (its owner, as the company's settings allow)" : ""} (the ${riskBand(sc)} residual requires ${required})`); await save(t, rec);
    await t.audit("risk.accepted", `${r.id} — ${by} (residual ${sc}, band requires ${required})${ownerPath ? "; recorded by the risk's owner alone (governance setting)" : ""}`, "Risk");
    return { pending: false };
  }, { gov: true, members: true });
  /** The acceptance of the risk in the path that waits for one of `ws`, with its request. Someone whose role does not open the register and who
   *  may not decide this request by duty learns nothing about the risk, not even that it exists: a person whose duty decides such requests gets
   *  one answer for every risk with nothing for them to decide (it expired, a colleague decided it, there is no such risk). */
  const waitingOn = async (t: WsTx, id: string, ws: Waiting[], none: string) => {
    const me = t.actor; const opens = modAllowed(me.role, "risk"); const rec = await t.get<Risk>("risk", str(id, 40));
    const p = rec?.data.pendingAcceptance; const a = p?.approvalId ? await t.approval(p.approvalId, RISK_KINDS) : null;
    if (!opens && !(p && a && ws.includes(waitingFor(p)) && opensRequest(me, "risk", a))) { if (ws.some((w) => opensRequest(me, "risk", ASKS[w]))) invalid(NOTHING_TO_DECIDE); refuse("Not permitted."); }
    if (!rec) return missing("Risk");
    if (!p || !ws.includes(waitingFor(p))) return invalid(none);
    return { rec, x: rec.data, p, a: a ?? missing("Approval request") };
  };
  /** Governance (0035): a Company Admin or Risk Analyst who did not own, edit, submit or record the risk concurs with (or declines) the owner's
   *  acceptance, with a reason. The residual must not have changed meanwhile. */
  const concurDecide = wsRoute(h, "risk", async (d, r, c) => {
    const me = c.actor; const decision = str(r.body.decision, 10); if (decision !== "approve" && decision !== "reject") invalid("Choose approve or reject.");
    const gov = await govOf(d, me); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepRisk(t);
      const { rec, x, p, a } = await waitingOn(t, r.path[2], ["concurrence"], "No acceptance is waiting for concurrence.");
      refuse(acceptanceDecision(me, x, a, gov, t.now)[decision]);
      const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
      if (decision === "reject") {
        await t.setApproval(a.id, "Rejected", reason); await t.audit(`approval.${CONCUR_KIND}.rejected`, `${a.title} (${a.id}); reason: ${reason}`, "Approval");
        delete x.pendingAcceptance; log(t, x, `Concurrence declined by ${me.name}: ${reason}`); await save(t, rec);
        await t.audit("risk.acceptance.concurrence_declined", `${x.id}, approval ${a.id}`, "Risk");
        await tellAboutRecord(t, [p.recordedById], "risk", riskPath(x.id), `${me.name} did not concur with your acceptance of risk ${x.id}: ${reason.slice(0, 120)}`);
        return ok({ ok: true });
      }
      await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason);
      await t.audit(`approval.${CONCUR_KIND}.approved`, `${a.title} (${a.id}); reason: ${reason}`, "Approval");
      if (sRes(x) !== p.score) await cancelPending(t, x, "residual score changed before the concurrence");
      else {
        retireExpired(t, x, "accepted again with concurrence");
        x.status = "Accepted"; x.treat = "Accept"; x.acceptance = { ...p, concurredBy: me.name, concurredById: me.id, concurredAt: isoDayOf(t.now) }; delete x.pendingAcceptance;
        log(t, x, `${me.name} concurred; risk accepted by its owner ${p.recordedBy}`);
        await t.audit("risk.accepted", `${x.id} — ${p.by} (residual ${p.score}, band requires ${p.required}); owner's acceptance, concurred by ${me.name} (approval ${a.id})`, "Risk");
        await tellAboutRecord(t, [p.recordedById], "risk", riskPath(x.id), `${me.name} concurred with your acceptance of risk ${x.id}.`);
      }
      await save(t, rec);
      return ok({ ok: true });
    });
  }, { decides: true });
  /** Phase 4d: the second person on an acceptance (or, for a High residual, a Risk Committee member) approves or rejects it, with a reason.
   *  Never the owner, an editor, the submitter or the person who recorded it; the residual must not have changed meanwhile. */
  const secondDecide = wsRoute(h, "risk", async (d, r, c) => {
    const me = c.actor; const decision = str(r.body.decision, 10); if (decision !== "approve" && decision !== "reject") invalid("Choose approve or reject.");
    const gov = await govOf(d, me); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepRisk(t);
      const { rec, x, p, a } = await waitingOn(t, r.path[2], ["second", "committee"], "No acceptance is waiting for a second approval.");
      refuse(acceptanceDecision(me, x, a, gov, t.now)[decision]);
      const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
      if (decision === "reject") {
        await t.setApproval(a.id, "Rejected", reason); await t.audit(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`, "Approval");
        delete x.pendingAcceptance; log(t, x, `Acceptance not approved by ${me.name}: ${reason}`); await save(t, rec);
        await t.audit("risk.acceptance.second_rejected", `${x.id}, approval ${a.id}`, "Risk");
        await tellAboutRecord(t, [p.recordedById], "risk", riskPath(x.id), `${me.name} did not approve your acceptance of risk ${x.id}: ${reason.slice(0, 120)}`);
        return ok({ ok: true });
      }
      await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason);
      await t.audit(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`, "Approval");
      if (sRes(x) !== p.score) await cancelPending(t, x, "residual score changed before the second approval");
      else {
        retireExpired(t, x, "accepted again with a second approval");
        const { second: _s, ...acc } = p; void _s;
        x.status = "Accepted"; x.treat = "Accept"; x.acceptance = { ...acc, second: p.second, secondBy: me.name, secondById: me.id, secondAt: isoDayOf(t.now) }; delete x.pendingAcceptance;
        log(t, x, `${me.name} approved; risk accepted by ${p.recordedBy}`);
        await t.audit("risk.accepted", `${x.id} — ${p.by} (residual ${p.score}, band requires ${p.required}); approved by ${me.name}${p.second === "committee" ? " for the Risk Committee" : ""} (approval ${a.id})`, "Risk");
        await tellAboutRecord(t, [p.recordedById], "risk", riskPath(x.id), `${me.name} approved your acceptance of risk ${x.id}.`);
      }
      await save(t, rec);
      return ok({ ok: true });
    });
  }, { decides: true, committee: true });
  const boardDecide = wsRoute(h, "risk", async (d, r, c) => {
    const me = c.actor; const decision = str(r.body.decision, 10); if (decision !== "approve" && decision !== "reject") invalid("Choose approve or reject.");
    const gov = await govOf(d, me); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepRisk(t);
      const { rec, x, p, a } = await waitingOn(t, r.path[2], ["board"], "No evidence is waiting for verification.");
      refuse(acceptanceDecision(me, x, a, gov, t.now)[decision]);
      const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
      if (decision === "reject") {
        await t.setApproval(a.id, "Rejected", reason); await t.audit("approval.risk.board-evidence.rejected", `${a.title} (${a.id}); reason: ${reason}`, "Approval");
        delete x.pendingAcceptance; log(t, x, `Board evidence ${p.board!.ref} rejected: ${reason}`); await save(t, rec);
        await t.audit("risk.board-evidence.rejected", `${x.id} — Board ref ${p.board!.ref}, approval ${a.id}`, "Risk");
        await tellAboutRecord(t, [p.recordedById], "risk", riskPath(x.id), `${me.name} rejected the Board evidence ${p.board!.ref} for risk ${x.id}: ${reason.slice(0, 120)}`);
        return ok({ ok: true });
      }
      await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason);
      await t.audit("approval.risk.board-evidence.approved", `${a.title} (${a.id}); reason: ${reason}`, "Approval");
      await t.audit("risk.board-evidence.verified", `${x.id} — Board ref ${p.board!.ref}, approval ${a.id}`, "Risk");
      if (sRes(x) !== p.score) await cancelPending(t, x, "residual score changed before the evidence was verified");
      else { finalize(t, x, me); await t.audit("risk.accepted", `${x.id} — ${BOARD} (Board ref ${p.board!.ref}, approval ${a.id}, recorded by ${p.recordedBy})`, "Risk"); await tellAboutRecord(t, [p.recordedById], "risk", riskPath(x.id), `${me.name} verified the Board evidence ${p.board!.ref} for risk ${x.id}. The risk is accepted.`); }
      await save(t, rec);
      return ok({ ok: true });
    });
  }, { committee: true });
  /** The person who recorded an acceptance withdraws it while it waits for a decision, whatever it waits for. */
  const boardWithdraw = wsRoute(h, "risk", async (d, r, c) => tx(d, c, async (t) => {
    await sweepRisk(t);
    const rec = await load(t, r.path[2]); const x = rec.data; const p = x.pendingAcceptance; if (!p) return invalid("No acceptance is waiting for a decision.");
    if (p.recordedById !== c.actor.id) refuse(p.board ? "Only the person who recorded the evidence can withdraw it." : "Only the person who recorded the acceptance can withdraw it.");
    const a = await t.approval(p.approvalId!, RISK_KINDS);
    if (a?.status === "Pending") { await t.setApproval(a.id, "Withdrawn"); await t.audit(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`, "Approval"); }
    delete x.pendingAcceptance; log(t, x, p.board ? `Board evidence ${p.board.ref} withdrawn by recorder` : "Acceptance withdrawn by recorder"); await save(t, rec);
    if (p.board) await t.audit("risk.board-evidence.withdrawn", `${x.id} — Board ref ${p.board.ref}, approval ${p.approvalId}`, "Risk");
    else await t.audit("risk.acceptance.withdrawn", `${x.id}, approval ${p.approvalId}`, "Risk");
    return ok({ ok: true });
  }));
  /** GAP-037: a direct, audited change of the risk's owner (admins and owners, with a reason). The new owner is an active member whose role can
   *  work on risks (a removed person is not one), never the person making the change. Saving makes them the last editor. */
  const owner = edit(async (_d, t, rec, b, _p, members) => {
    const r = rec.data; const me = t.actor;
    refuse(riskOwnerRoleBlock(me.role));
    const to = workOwnerIn(members, me, { id: b.ownerId, name: b.owner }, "risk", false);
    if (to.id === r.ownerId) invalid("That person already owns this risk.");
    if (to.id === me.id) refuse(RISK_OWNER_SELF);
    const why = txt(b.reason, 300); if (why.length < 10) invalid("Give a reason of at least 10 characters.");
    const from = r.owner; touch(t, r);
    const reset = await riskOwnerChanged(t, r, to, why); await save(t, rec);
    await t.audit("risk.owner.changed", `${r.id}: ${from} → ${to.name} by ${me.name}: ${why}`, "Risk");
    await tellAboutRecord(t, [to.id], "risk", riskPath(r.id), `${me.name} made you the owner of risk ${r.id} ${r.title.slice(0, 80)}.`);
    return { owner: to.name, reviewReset: reset };
  }, { members: true, material: true });
  const reopen = edit(async (_d, t, rec, b) => {
    const r = rec.data; if ((r.status !== "Accepted" && r.status !== "Expired") || !r.acceptance) invalid("Only an accepted or expired risk can be reopened."); const acc = r.acceptance!;
    const why = txt(b.reason, 300); const then = why ? `reopened: ${why}` : `reopened by ${t.actor.name}`;
    if (r.status === "Expired") { retireExpired(t, r, then); if (r.pendingAcceptance) await cancelPending(t, r, "risk reopened"); }
    else r.invalidatedAcceptance = { ...r.acceptance!, invalidatedAt: isoDayOf(t.now), invalidatedReason: then };
    r.status = "Open"; r.treat = "Mitigate"; delete r.acceptance; touch(t, r); log(t, r, "Risk reopened" + (why ? ": " + why : "")); await save(t, rec);
    await t.audit("risk.reopened", r.id + (why ? ` — ${why.slice(0, 80)}` : ""), "Risk"); await tellEnded(t, r, acc, then);
  });
  const reviewed = wsRoute(h, "risk", async (d, r, c) => tx(d, c, async (t) => { await sweepRisk(t); return ok({ ok: true, ...(await reviewedIn(t, await load(t, r.path[2]), r.body.note)) }); }));
  const close = edit(async (_d, t, rec, b) => {
    const r = rec.data; const me = t.actor;
    if (!isOpen(r)) invalid(r.status === "Closed" ? "This risk is already closed." : "Reopen the accepted risk before closing it.");
    if (r.status === "Expired") invalid(RISK_EXPIRED_CLOSE); // GAP-033
    refuse(riskCloseRoleBlock(me.role));
    if (r.review === "Submitted") invalid("The risk is awaiting approval. Decide the review first.");
    refuse(riskCloseBlock({ openActions: openActions(r).length, isLastEditor: r.lastEditedById === me.id, isOwner: r.ownerId === me.id, hasActions: (r.actions ?? []).length > 0 }));
    const why = txt(b.reason, 300);
    if (r.pendingAcceptance) await cancelPending(t, r, "risk closed");
    r.status = "Closed"; log(t, r, "Risk closed" + (why ? ": " + why : "")); await save(t, rec);
    await t.audit("risk.closed", r.id + (why ? ` — ${why.slice(0, 80)}` : ""), "Risk");
  }, { closedOk: true });

  /* ----- interested parties ----- */
  const party = wsRoute(h, "risk", async (d, r, c) => {
    refuse(riskEditBlock(c.actor.role));
    const name = txt(r.body.party, 200); if (!name) invalid("Party name required");
    return tx(d, c, async (t) => {
      if ((await t.list<RiskParty>("risk-party")).some((x) => x.data.party.toLowerCase() === name.toLowerCase())) invalid("That interested party is already listed.");
      const id = `IP-${await t.next("risk-party", 0)}`;
      await t.insert("risk-party", id, { id, party: name, req: txt(r.body.req, 500) || "—", loc: txt(r.body.loc, 100) || "Global", links: [] } satisfies RiskParty);
      await t.audit("risk.party.added", name, "Risk");
      return ok({ ok: true, party: name, id });
    });
  });
  const partyLink = (on: boolean) => wsRoute(h, "risk", async (d, r, c) => {
    refuse(riskEditBlock(c.actor.role));
    return tx(d, c, async (t) => {
      const rec = (await t.get<RiskParty>("risk-party", str(r.path[2], 20))) ?? missing("Interested party"); const p = rec.data;
      const rid = on ? str(r.body.riskId, 40) : str(r.path[4], 40);
      if (on) { if (!(await t.get("risk", rid))) missing("Risk"); if (p.links.includes(rid)) invalid("That risk is already linked."); p.links.push(rid); }
      else { if (!p.links.includes(rid)) invalid("That risk is not linked."); p.links = p.links.filter((x) => x !== rid); }
      await t.update("risk-party", rec.id, p, rec.version);
      await t.audit(on ? "risk.party.linked" : "risk.party.unlinked", `${p.party} ${on ? "←" : "✕"} ${rid}`, "Risk");
      return ok({ ok: true, party: p.party });
    });
  });

  /* ----- snapshots ----- */
  const snapshot = wsRoute(h, "risk", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "taking a register snapshot", "admin"));
    const scope = r.body.scope === "approved" ? "approved" : "all";
    const out = await tx(d, c, async (t) => {
      // paging phase 1b: the whole register, read a batch at a time (never the oldest 5,000 of a list); a snapshot of more than SNAPSHOT_MAX
      // risks is refused and the refusal audited, so a sealed snapshot is always complete
      const total = scope === "all" ? await t.count("risk") : null; const pool: Risk[] = []; let over = total !== null && total > SNAPSHOT_MAX;
      if (!over) await t.scan<Risk>("risk", {}, (b) => {
        for (const x of b) if (scope === "all" || x.data.review === "Approved") { if (pool.length >= SNAPSHOT_MAX) { over = true; return false; } pool.push(x.data); }
        return true;
      }, { batch: 1000, max: RISK_SCAN_MAX });
      if (over) {
        await t.audit("risk.register.snapshot.refused", `${scope === "approved" ? "Approved risks" : "All risks"}: ${total ?? `more than ${SNAPSHOT_MAX}`} risks, more than one snapshot holds (${SNAPSHOT_MAX}); nothing sealed`, "Risk");
        return { refused: snapshotTooLarge(total) };
      }
      const content = pool.map((x) => ({ id: x.id, title: x.title, cat: x.cat, owner: x.owner, l: x.l, i: x.i, cl: x.cl, ci: x.ci, rl: x.rl, ri: x.ri, treat: x.treat, status: x.status, review: x.review, reviewed: x.reviewed, linked: x.linked, acceptance: x.acceptance ? { by: x.acceptance.by, until: x.acceptance.until, board: x.acceptance.board?.ref ?? null } : null }));
      const sha256 = createHash("sha256").update(JSON.stringify(content)).digest("hex");
      const id = `RS-${String(await t.next("risk-snapshot", 0)).padStart(3, "0")}`;
      // GAP-021: shared with no engagement until management shares it from the engagement (server/ws/audits.ts), whatever access is live now
      const at = new Date(t.now).toISOString().slice(0, 16).replace("T", " ");
      await t.insert("risk-snapshot", id, { id, at, count: pool.length, scope: scope === "approved" ? "Approved risks" : "All risks", hash: sha256.slice(0, 12), sha256, by: c.actor.name, byId: c.actor.id, content } satisfies RiskSnapshot);
      await t.audit("risk.register.snapshot", `${pool.length} risks (${scope}), SHA-256 ${sha256}`, "Risk");
      return { ok: true, count: pool.length, scope, hash: sha256.slice(0, 12) };
    });
    if ("refused" in out) return invalid(out.refused); // after the refusal's entry committed
    return ok(out);
  });
  /** A stored snapshot's frozen content, for download (admins). */
  const snapshotGet = wsRoute(h, "risk", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, SNAPSHOT_READ, "admin"));
    return tx(d, c, async (t) => {
      const s = (await t.get<RiskSnapshot>("risk-snapshot", str(r.path[3], 20))) ?? missing("Snapshot");
      await t.audit("risk.register.snapshot.downloaded", `${s.id} (SHA-256 ${s.data.sha256})`, "Risk");
      return ok(s.data);
    });
  });

  /* ----- import ----- */
  const imp = wsRoute(h, "risk", async (d, r, c) => {
    if (riskEditBlock(c.actor.role)) refuse("Not permitted: importing risks requires an editing role.");
    const fileName = txt(r.body.fileName, 120) || "import";
    const raw = Array.isArray(r.body.rows) ? (r.body.rows as Record<string, unknown>[]) : [];
    if (!raw.length) invalid("There are no rows to import.");
    if (raw.length > RISK_IMPORT_MAX_ROWS) invalid(`At most ${RISK_IMPORT_MAX_ROWS} rows can be imported at once.`);
    const given = raw.filter((x) => x && typeof x === "object");
    { const bad = importScaleBlock(given, r.body.scale); if (bad) invalid(bad); } // the person's choice for the whole file (owner decision 2026-12-29)
    const scale = isImportScale(r.body.scale) ? r.body.scale : undefined;
    const rows = given.map((x) => cleanRow(x, scale)).filter((x): x is ImportRow => !!x);
    const all = await d.dir.members(c.actor.tenantId, c.actor.id, "Active"); const ms = all.map(asMember); // with their roles (GAP-035) and duties, read before the unit of work (connGuard.ts)
    const asked = { kind: "risk.import", approverRoles: ["admin"] };
    return tx(d, c, async (t) => {
      // paging phase 1a: the rows' own ids are looked up (every risk of the company, not the first 5,000 of a list), so an update to any
      // existing risk is counted and waits for the second admin
      const found = await t.getMany<Risk>("risk", rows.map((x) => x.id).filter(Boolean));
      const existing = new Set(found.map((x) => x.id));
      const nUpd = rows.filter((x) => x.id && existing.has(x.id)).length; const nNew = rows.length - nUpd;
      if (!nUpd) return ok(await applyRows(t, rows, fileName, c.actor, ms, false, scale));
      assertApprovers(c.actor, approversAmong(all, c.actor, "risk", asked), { ...asked, forbid: [], needs: 1, none: RISK_NO_REGISTER_ADMIN });
      const id = `IM-${await t.next("risk-import", 0)}`;
      const ap = await t.request({
        ...asked, title: `Risk import ${fileName}: ${nNew} new, ${nUpd} update${nUpd !== 1 ? "s" : ""}`, subject: fileName, needs: 1,
        forbid: [], ttlMs: RISK_IMPORT_TTL_H * 3600_000, payload: { importId: id, fileName, nNew, nUpd, ids: rows.filter((x) => x.id && existing.has(x.id)).slice(0, 50).map((x) => x.id) },
      });
      // the version of each risk the file updates, so its approver is told when one changed after staging (owner decision 2026-12-06, item 5)
      const versions = Object.fromEntries(found.map((x) => [x.id, x.version]));
      await t.insert("risk-import", id, { id, fileName, rows, nNew, nUpd, importer: c.actor.name, importerId: c.actor.id, approvalId: ap.id, applied: false, versions, ...(scale ? { scale } : {}) } satisfies StagedImport);
      await t.audit("risk.import.staged", `${ap.id}: ${nNew} new, ${nUpd} updates (${fileName}) awaiting approval${scaleLogText(scale, convertedCount(rows))}`, "Risk");
      return ok({ nNew, nUpd, staged: true, approvalId: ap.id });
    });
  });
  const impDecide = wsRoute(h, "risk", async (d, r, c) => {
    const me = c.actor; const decision = str(r.path[3], 10);
    if (!["approve", "reject", "withdraw"].includes(decision)) missing("Action");
    const ms = await membersOf(d, me); // the roles as they are when the rows are applied (GAP-035)
    return tx(d, c, async (t) => {
      await sweepRisk(t);
      const a = (await t.approval(str(r.path[2], 60), ["risk.import"])) ?? missing("Request");
      const rec = (await t.find<StagedImport>("risk-import", { approvalId: a.id })).find((x) => x.data.approvalId === a.id); // by its request (paging phase 1b)
      if (decision === "withdraw") {
        if (a.requestedBy !== me.id) refuse("Only the person who imported the file can withdraw it.");
        if (a.status !== "Pending") invalid(`Request is ${a.status.toLowerCase()}.`);
        await t.setApproval(a.id, "Withdrawn"); await t.audit("approval.risk.import.withdrawn", `${a.title} (${a.id})`, "Approval");
        if (rec) await t.remove("risk-import", rec.id, rec.version);
        await t.audit("risk.import.withdrawn", `${a.id}: ${a.payload.fileName} not applied`, "Risk");
        return ok({ nNew: 0, nUpd: 0 });
      }
      refuse(roleBlock(decidingRole(me, a), "deciding a risk import", "admin"));
      refuse(approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now));
      const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
      if (decision === "reject") {
        await t.setApproval(a.id, "Rejected", reason); await t.audit("approval.risk.import.rejected", `${a.title} (${a.id}); reason: ${reason}`, "Approval");
        if (rec) await t.remove("risk-import", rec.id, rec.version);
        await t.audit("risk.import.rejected", `${a.id}: ${a.payload.fileName} not applied`, "Risk"); await tellAbout(t, a.requestedBy, a, requestDecidedText(me.name, a.title, "rejected", reason));
        return ok({ nNew: 0, nUpd: 0 });
      }
      if (!rec || rec.data.applied) invalid("The staged import is no longer available.");
      await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason);
      await t.audit("approval.risk.import.approved", `${a.title} (${a.id}); reason: ${reason}`, "Approval");
      const res = await applyRows(t, rec!.data.rows, rec!.data.fileName, { id: rec!.data.importerId, name: rec!.data.importer }, ms, true, rec!.data.scale);
      await t.remove("risk-import", rec!.id, rec!.version); // applied once: the staged rows go
      await t.audit("risk.import.approved", `${a.id}: applied ${res.nNew} new, ${res.nUpd} updated (${rec!.data.fileName})`, "Risk"); await tellAbout(t, a.requestedBy, a, requestDecidedText(me.name, a.title, "approved"));
      return ok(res);
    });
  }, { decides: true });
  /** Owner decision 2026-12-06 (item 5): what approving a staged import does, row by row (importDiffOf), a page of IMPORT_DIFF_PAGE rows
   *  from `from`, with the file name, who staged it and when. Only the person who staged it, or an admin who could decide it now
   *  (importDiffBlock); anyone else is refused, and another company's request is not found. One read-only unit of work: like the other
   *  approval details (approvalsView, an evidence request's page) the read is not audited; the decision is. */
  const impDiff = wsRoute(h, "risk", async (d, r, c) => {
    const me = c.actor; const from = r.path[4] === undefined ? 0 : Number(r.path[4]);
    if (!Number.isInteger(from) || from < 0 || from >= RISK_IMPORT_MAX_ROWS) invalid("Choose a row of the import.");
    const ms = await membersOf(d, me); const names = namesOf(ms); // read before the unit of work (connGuard.ts)
    return ok(await d.ws.tx(me, d.now(), async (t): Promise<ImportDiff> => {
      const a = (await t.approval(str(r.path[2], 60), ["risk.import"])) ?? missing("Request");
      refuse(importDiffBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now));
      const staged = (await t.find<StagedImport>("risk-import", { approvalId: a.id })).find((x) => x.data.approvalId === a.id);
      if (!staged || staged.data.applied) return invalid(IMPORT_DIFF_GONE);
      const x = staged.data; const rows = await importDiffOf(t, x, ms, names);
      return { approvalId: a.id, fileName: x.fileName, stagedBy: names.get(x.importerId) ?? x.importer, stagedAt: a.createdAt, expiresAt: a.expiresAt, mine: a.requestedBy === me.id,
        counts: importDiffCounts(rows), from, page: IMPORT_DIFF_PAGE, rows: rows.slice(from, from + IMPORT_DIFF_PAGE), scale: x.scale, converted: convertedCount(x.rows) };
    }, { readOnly: true }));
  }, { decides: true });

  return {
    "GET ws/data/risk": data, "POST ws/risks": create, "POST ws/risks/snapshots": snapshot, "GET ws/risks/snapshots/:id": snapshotGet,
    "POST ws/risks/import": imp, "POST ws/risk-imports/:id/:decision": impDecide, "GET ws/risk-imports/:id": impDiff, "GET ws/risk-imports/:id/from/:n": impDiff,
    "POST ws/risks/:id/edit": content, "POST ws/risks/:id/score": scoreR, "POST ws/risks/:id/scores": scoresR, "POST ws/risks/:id/reviewed": reviewed, "POST ws/risks/:id/controls": mapC, "POST ws/risks/:id/controls/:cid/delete": unmapC,
    "POST ws/risks/:id/actions": addAct, "POST ws/risks/:id/actions/:n/toggle": toggleAct, "POST ws/risks/:id/actions/:n/cancel": cancelAct,
    "POST ws/risks/:id/submit": submit, "POST ws/risks/:id/approve": decideReview(true), "POST ws/risks/:id/request-changes": decideReview(false),
    "POST ws/risks/:id/accept": accept, "POST ws/risks/:id/concurrence/decision": concurDecide, "POST ws/risks/:id/second-approval/decision": secondDecide, "POST ws/risks/:id/board-evidence/decision": boardDecide, "POST ws/risks/:id/board-evidence/withdraw": boardWithdraw,
    "POST ws/risks/:id/reopen": reopen, "POST ws/risks/:id/owner": owner, "POST ws/risks/:id/close": close,
    "POST ws/risk-parties": party, "POST ws/risk-parties/:id/links": partyLink(true), "POST ws/risk-parties/:id/links/:rid/delete": partyLink(false),
  };
}
