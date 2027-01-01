/* GAP-028/GAP-045, the owner path from My Work in the demonstration build (owner decision 2026-12-06, option A). The same changes, rules and
   messages as the server (server/ws/owned.ts, with issues.ts, risk.ts and ai.ts there), on the in-browser demo data. Deny by default:
   - only a role that opens My Work and cannot open the record's module ("You can open Issues: update it there.");
   - only the record's owner. The demonstration names people, so the signed-in persona is compared by name; another person's record answers
     "not found", the same as one that does not exist. An archived AI system is read-only;
   - the server's limits: a progress note of 1 to 1,000 characters (at most 100 per record), a fix description of 10 to 500, a dismissal
     reason of 10 to 300; nothing on a closed issue, a closed risk, or a done or cancelled action;
   - a closure proposal is the same `issue.close` four-eyes request as in Issues: the issue stays open until someone other than the owner and
     the proposer verifies it there (lib/approvals.ts never lets the requester decide, and `forbid` names the owner); only the proposer
     withdraws it;
   - every change writes a demo audit entry ending "; by the owner from My Work".
   The screens read what the person owns from lib/approvalsWaiting.ts (actionableFor, `owned`); services/owned.ts picks this or the server. */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { getApproval, requestApproval, sweepExpired, withdraw as engineWithdraw } from "@/lib/approvals";
import { modAllowed } from "@/lib/rbac";
import { getActor, isSamePerson, SodError, type Actor } from "@/lib/sod";
import { guard, isoDay } from "@/lib/grcSod";
import { aiDescribeStale, type AiDescription } from "@/lib/actionable";
import { ISSUE_CLOSE_TTL_H, STALE_COPY, ownerPathBlock, riskClosedBlock } from "@/lib/rulesWs";
import { riskLog, riskNorm, todayIso } from "@/lib/risk";
import { aiSignalsOf, demoSignalId } from "@/lib/aiSignals";
import { recordReviewDemo } from "@/lib/riskReviewDemo";
import { NO_CLOSURE_VERIFIER } from "@/lib/requestPath";
import { nextId } from "@/services/audits";
import { assertDeciders } from "@/services/deciders";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The audit entries' ending, as on the server (server/ws/owned.ts OWNER_VIA). */
export const OWNER_VIA = "by the owner from My Work";
/** At most this many progress notes on one issue or action (the server's ISSUE_NOTES_MAX and ACTION_NOTES_MAX). */
export const NOTES_MAX = 100;
const AI_CAT = "AI governance";
const WHERE = { issues: "Issues", risk: "Risk", ai: "AI governance" } as const;

/** The server's text handling (server/ws/common.ts str and txt): a scalar only, cut to `max` characters, and trimmed for `txt`. */
const str = (v: unknown, max: number) => (v === null || v === undefined || typeof v === "object" || typeof v === "function" ? "" : String(v)).slice(0, max);
const txt = (v: unknown, max: number) => str(v, max * 2).trim().slice(0, max);
const refuse = (msg: string): never => { throw new SodError(msg); };
const notFound = (what: string): never => refuse(`${what} not found.`);

/** The signed-in person, when their role opens My Work and cannot open `mod` (the server's `owned` route wrapper). */
function ownerFor(mod: keyof typeof WHERE): Actor {
  const me = getActor();
  if (!modAllowed(me.roleId, "ws", "work")) refuse("Not permitted.");
  guard(ownerPathBlock(modAllowed(me.roleId, "ws", mod), WHERE[mod]));
  return me;
}

/* ---- issues ---- */
function myIssue(id: unknown): { i: any; me: Actor } {
  const me = ownerFor("issues"); sweepExpired();
  const i = DATA.issues.find((x) => x.id === str(id, 40));
  return i && isSamePerson(i.owner, me.name) ? { i, me } : notFound("Issue");
}
/** The issue's closure request while it waits for a verifier. */
function pendingOf(i: any) {
  const a = i.closure ? getApproval(String(i.closure.approvalId)) : undefined;
  return a && a.status === "Pending" && a.expiresAt > Date.now() ? a : undefined;
}
/** A progress note on an issue the person owns (the server's issueNoteIn). */
export function addIssueNoteDemo(id: string, textIn: unknown): true {
  const { i, me } = myIssue(id);
  const text = txt(textIn, 1000); if (!text) refuse("Write the progress note.");
  if (i.status === "Closed") refuse("This issue is closed.");
  const notes: any[] = (i.notes ??= []);
  if (notes.length >= NOTES_MAX) refuse(`An issue can have at most ${NOTES_MAX} progress notes.`);
  notes.push({ at: Date.now(), by: me.name, text });
  wsLog("issue.progress.noted", `${i.id}: ${text.slice(0, 200)}; ${OWNER_VIA}`, "Control");
  return true;
}
/** Proposes closing the issue, at any severity (the owner's role cannot move the status): the `issue.close` request that a different person
 *  verifies in Issues (the server's proposeClosureIn with anySeverity). The issue stays open. */
export function proposeIssueClosureDemo(id: string, noteIn: unknown): { approvalId: string } {
  const { i } = myIssue(id);
  if (i.status === "Closed") refuse("Already closed.");
  if (pendingOf(i)) refuse("A closure is already awaiting verification.");
  const note = txt(noteIn, 500); if (note.length < 10) refuse("A description of the fix of at least 10 characters is required.");
  assertDeciders(["admin", "owner", "analyst"], [i.owner, i.assignee], NO_CLOSURE_VERIFIER);
  const a = requestApproval({ kind: "issue.close", title: `Verify closure of ${i.id} ${i.title}`.slice(0, 200), subject: i.id, payload: { issueId: i.id, note }, needs: 1,
    approverRoles: ["admin", "owner", "analyst"], forbid: [i.owner, i.assignee].filter(Boolean), ttlHours: ISSUE_CLOSE_TTL_H });
  i.closure = { approvalId: a.id, by: a.requestedBy, at: isoDay(), note }; delete i.rejected;
  wsLog("issue.closure.proposed", `${i.id} (${i.sev}) ${a.id} by ${a.requestedBy}; ${OWNER_VIA}`, "Control");
  return { approvalId: a.id };
}
/** Withdraws the pending closure: only the person who proposed it (the server's withdrawClosureIn). */
export function withdrawIssueClosureDemo(id: string): true {
  const { i, me } = myIssue(id);
  const a = pendingOf(i); if (!a) return refuse("No closure is awaiting verification.");
  if (!isSamePerson(a.requestedBy, me.name)) refuse("Only the person who proposed the closure can withdraw it.");
  engineWithdraw(a.id); // audited approval.issue.close.withdrawn
  wsLog("issue.closure.withdrawn", `${i.id} ${a.id}; ${OWNER_VIA}`, "Control");
  return true;
}

/* ---- risk treatment actions ---- */
/** An open action the person owns, on a risk that is not closed (the server's myRisk, then openActionOf). */
function myAction(riskId: unknown, n: unknown): { r: any; a: any; me: Actor } {
  const me = ownerFor("risk");
  const r = DATA.risks.find((x) => x.id === str(riskId, 40)); const k = Number(n);
  const a = r && Number.isInteger(k) && k >= 0 ? r.actions?.[k] : undefined;
  if (!r || !a || !isSamePerson(a.owner, me.name)) return notFound("Action");
  guard(riskClosedBlock(r.status));
  if (a.cancelled) refuse("This action was cancelled.");
  if (a.done) refuse("This action is already done.");
  return { r, a, me };
}
const history = (r: any, line: string) => riskLog(r, line.slice(0, 500));
/** A progress note on the action, kept on it, in the risk's history and in the audit log (the server's actionNoteIn). */
export function addActionNoteDemo(riskId: string, n: number, textIn: unknown): true {
  const { r, a, me } = myAction(riskId, n);
  const text = txt(textIn, 1000); if (!text) refuse("Write the progress note.");
  const notes: any[] = (a.notes ??= []);
  if (notes.length >= NOTES_MAX) refuse(`An action can have at most ${NOTES_MAX} progress notes.`);
  notes.push({ at: Date.now(), by: me.name, text });
  history(r, `Progress on "${String(a.text).slice(0, 80)}": ${text}`);
  wsLog("risk.action.noted", `${r.id}: ${String(a.text).slice(0, 80)}: ${text.slice(0, 200)}; ${OWNER_VIA}`, "Risk");
  return true;
}
/** Marks the action done (the server's actionDoneIn): one way (reopening stays in the register), and it does not make the owner the risk's
 *  last editor, so the real last editor still cannot approve their own changes. */
export function markActionDoneDemo(riskId: string, n: number): true {
  const { r, a } = myAction(riskId, n);
  a.done = true; history(r, `Action done: ${a.text} (${OWNER_VIA})`);
  if (r.actions.every((x: any) => x.done || x.cancelled)) { r.actions.forEach((x: any) => { x.at ??= todayIso(); }); history(r, "All treatment actions complete; exposure at residual"); }
  wsLog("risk.action.done", `${r.id}: ${a.text}; ${OWNER_VIA}`, "Risk");
  return true;
}

/** The owner's review of a risk that changed nothing (server/ws/owned.ts riskReviewed). */
export function recordRiskReviewDemo(id: string, note: string): true {
  const me = ownerFor("risk"); const r = DATA.risks.find((x) => x.id === str(id, 40)); if (!r || !isSamePerson(r.owner, me.name)) notFound("Risk");
  const out = recordReviewDemo(r, note, OWNER_VIA); if (!out.ok) refuse(out.msg!);
  return true;
}

/* ---- AI systems ---- */
function mySystem(id: unknown): { a: any; me: Actor } {
  const me = ownerFor("ai");
  const a = DATA.ai.find((x) => x.id === str(id, 20));
  if (!a || !isSamePerson(a.owner, me.name)) return notFound("AI system");
  if (a.status === "Archived") refuse("This AI system is archived and read-only.");
  return { a, me };
}
/** The system's name, purpose and basis (the server's aiDescribeIn): a field that is not sent stays, an empty name keeps the old one, and a
 *  field that is no longer what the person started from (`was`) is refused. */
export function describeAiSystemDemo(id: string, f: AiDescription & { was?: AiDescription }): true {
  const { a } = mySystem(id); const old = String(a.name);
  if (aiDescribeStale(a, { ...f })) refuse(STALE_COPY);
  if (f.name !== undefined) a.name = txt(f.name, 120) || a.name;
  if (f.purpose !== undefined) a.purpose = txt(f.purpose, 200);
  if (f.basis !== undefined) a.basis = txt(f.basis, 200);
  wsLog("ai.updated", `${a.id} ${old}${old !== a.name ? ` → ${a.name}` : ""}; ${OWNER_VIA}`, AI_CAT);
  return true;
}
/** Triages an open signal (the server's aiTriageIn): a draft risk or an issue owned by the system's owner (the person), or dismissed with a
 *  reason. What is raised must be something the owner's role can work on. */
export function triageAiSignalDemo(id: string, sid: string, what: unknown, reason?: unknown): { ref: string } {
  const { a, me } = mySystem(id);
  const list = aiSignalsOf(a); const k = list.findIndex((s, x) => demoSignalId(s, x) === str(sid, 20));
  const s = k >= 0 ? list[k] : notFound("Signal");
  if (s.status !== "Open") refuse("This signal was already triaged.");
  const ownerCan = (mod: string) => { if (!modAllowed(me.roleId, "ws", mod) && !modAllowed(me.roleId, "ws", "work")) refuse("The system's owner cannot work on this: change the system's owner first."); };
  const ref = demoSignalId(s, k); const source = `AI signal ${ref} on ${a.id}`;
  const title = `AI signal: ${String(s.text).slice(0, 120)} (${String(a.name).slice(0, 60)})`.slice(0, 200);
  if (what === "risk") {
    ownerCan("risk");
    let n = DATA.risks.length + 1; while (DATA.risks.some((x) => x.id === "RK-" + String(n).padStart(2, "0"))) n++;
    const id = "RK-" + String(n).padStart(2, "0"); const today = todayIso();
    const r: any = { id, title, desc: `${s.text}\nRecommended: ${s.rec}`.slice(0, 1000), cat: "AI", owner: a.owner, l: 3, i: 3, rl: 2, ri: 2, treat: "Mitigate", status: "Open", review: "Draft",
      linked: [], identified: today, reviewed: today, source, history: [{ ts: today, by: me.name, a: `Risk identified from ${source}` }] };
    riskNorm(r); DATA.risks.push(r);
    a.signals = list; s.status = "Risk raised"; s.ref = id;
    wsLog("risk.created", `${id} ${title}`, "Risk");
    wsLog("ai.signal.risk_raised", `${a.id} ${a.name}: ${ref} → ${id}; ${OWNER_VIA}`, AI_CAT);
  } else if (what === "issue") {
    ownerCan("issues");
    const id = nextId("R-", 60, DATA.issues); const sev = s.sev === "Info" ? "Low" : s.sev === "Alert" ? "High" : "Medium";
    DATA.issues.unshift({ id, title, sev, status: "Open", owner: a.owner, due: "Due 14d", createdBy: me.name, source });
    a.signals = list; s.status = "Issue raised"; s.ref = id;
    wsLog("issue.created", `${id} (${sev}) by ${me.name}`, "Control");
    wsLog("ai.signal.issue_raised", `${a.id} ${a.name}: ${ref} → ${id}; ${OWNER_VIA}`, AI_CAT);
  } else if (what === "dismiss") {
    const why = txt(reason, 300); if (why.length < 10) refuse("Give a reason of at least 10 characters.");
    a.signals = list; s.status = "Dismissed"; s.reason = why; s.by = me.name;
    wsLog("ai.signal.dismissed", `${a.id} ${a.name}: ${ref}: ${why}; ${OWNER_VIA}`, AI_CAT);
  } else notFound("Action");
  return { ref: s.ref ?? "" };
}
