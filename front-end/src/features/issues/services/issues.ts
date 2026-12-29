/* Issues API stubs (see services/audits.ts for the pattern). Contract: docs/security/SOD_MATRIX.md section 3 (Issue).
 * Rules live here (SodError, deny by default); the UI mirrors them via the `whyCannot*` helpers. The real API must enforce them again. */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { getActor, SodError } from "@/lib/sod";
import { getApproval, requestApproval, sweepExpired, withdraw as engineWithdraw } from "@/lib/approvals";
import { approve as engineApprove, reject as engineReject } from "@/lib/approverReason";
import { decisionWhy } from "@/lib/decisionWhy";
import { guard, isoDay, reasonText, roleReason, samePerson, selfReason } from "@/lib/grcSod";
import { closureSignedOff, issueContentBlock, issueDeleteBlock, issueHasWork, issueReasonBlock } from "@/lib/rulesWs";
import { NO_CLOSURE_VERIFIER } from "@/lib/requestPath";
import { viaApi } from "@/services/http";
import { assertDeciders } from "@/services/deciders";
import { wsPost } from "@/services/ws";
import { followFindingDemo, nextId } from "@/services/audits";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const ISSUE_STATUSES = ["Open", "In progress", "Closed"];
export const ISSUE_SEVS = ["Critical", "High", "Medium", "Low"];
export const isHighSev = (sev: unknown) => sev === "High" || sev === "Critical";
const WRITERS = ["admin", "owner", "analyst"];
/** Production: the same change on the server (under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const enc = encodeURIComponent;

export const issFind = (id: string) => DATA.issues.find((i) => i.id === id);
export function issInit(i: any) {
  if (!i.tasks) i.tasks = [];
  if (i.rootCause === undefined) i.rootCause = "";
  if (i.corrective === undefined) i.corrective = "";
  if (!i.linkedControls) i.linkedControls = [];
  if (!i.linkedRisks) i.linkedRisks = [];
  return i;
}


const need = (id: string) => { const i = issFind(id); if (!i) throw new SodError("Issue not found."); return issInit(i); };
export const whyCannotWrite = (): string | null => roleReason("changing issues", ...WRITERS);
/** Owner, due date and severity can be changed after creation only by admin/owner. */
export const whyCannotEditCore = (): string | null => roleReason("changing owner, due date or severity", "admin", "owner");
export function pendingClosure(i: any) {
  sweepExpired();
  const a = i.closure ? getApproval(i.closure.approvalId) : undefined;
  return a && a.status === "Pending" ? a : undefined;
}
export function whyCannotProposeClose(i: any): string | null {
  if (i.status === "Closed") return "Already closed.";
  if (pendingClosure(i)) return "A closure is already awaiting verification.";
  return whyCannotWrite();
}
/** Verifier must be a different person from the assignee, the owner and the proposer. */
export function whyCannotVerify(i: any): string | null {
  const a = pendingClosure(i); if (!a) return "No closure is awaiting verification.";
  return roleReason("verifying a closure", ...WRITERS) || selfReason("the verifier cannot be the assignee, the owner or the person who proposed the closure", i.owner, i.assignee, a.requestedBy) || decisionWhy(a);
}
export const whyCannotDelete = (i: any): string | null => issueDeleteBlock({ sev: i.sev, status: i.status, worked: issueHasWork(i),
  referenced: DATA.audits.some((a: any) => (a.findings || []).some((f: any) => f.issue === i.id)), role: getActor().base });
/** BP-001: root cause, tasks and links are frozen while a closure waits for its verifier and once the issue is closed. */
export const whyCannotEditContent = (i: any): string | null => whyCannotWrite() || issueContentBlock(i.status, !!pendingClosure(i));
/** Reopening a closed issue: an admin or owner. */
export const whyCannotReopen = (): string | null => roleReason("reopening an issue", "admin", "owner");

/** `ownerId` (a member) and a due date (YYYY-MM-DD) in production; the demonstration keeps a typed owner and due text. */
export interface IssueInput { title: string; sev: string; owner: string; due: string; ownerId?: string; /** On creation: the control the issue is about, linked at once. */ control?: string }
export function createIssue(input: IssueInput) {
  return viaApi(() => {
    guard(whyCannotWrite());
    const me = getActor(); const about = input.control ? DATA.controls.find((c) => c.id === input.control) : undefined; if (input.control && !about) throw new SodError("That control was not found, or it is archived. Open the issue without it.");
    const id = nextId("R-", 60, DATA.issues);
    DATA.issues.unshift({ id, title: input.title, sev: ISSUE_SEVS.includes(input.sev) ? input.sev : "High", status: "Open", owner: input.owner || me.name, due: input.due || "Due 14d", createdBy: me.name, ...(about ? { linkedControls: [about.id] } : {}) });
    wsLog("issue.created", `${id} (${input.sev}) by ${me.name}`, "Control"); if (about) wsLog("issue.linked", `${id} → ${about.id}`, "Control");
    return { id };
  }, () => post<{ id: string }>("/issues", input));
}
/** WS3 (decision D6): the demonstration build's owner change for one issue (the Issues list's bulk "Assign owner"), with the server's rules
 *  (POST ws/issues/<id>/owner): an admin or owner, never while a closure waits for verification. */
export function setIssueOwnerDemo(id: string, owner: string) {
  const i = need(id); guard(whyCannotEditCore());
  if (pendingClosure(i)) throw new SodError("Withdraw the pending closure before changing the owner.");
  if (!owner.trim()) throw new SodError("Choose a member whose role can work on this.");
  if (i.owner === owner) return i;
  const from = i.owner; i.owner = owner;
  wsLog("issue.owner.changed", `${i.id}: ${from} → ${owner} by ${getActor().name}`, "Control");
  return i;
}
export function updateIssue(id: string, input: IssueInput) {
  return viaApi(() => {
    const i = need(id); guard(whyCannotWrite());
    const core = i.sev !== input.sev || i.owner !== input.owner || i.due !== input.due;
    if (core) {
      guard(whyCannotEditCore());
      if (pendingClosure(i)) throw new SodError("Withdraw the pending closure before changing owner, due date or severity.");
      if (!ISSUE_SEVS.includes(input.sev)) throw new SodError("Unknown severity.");
      // as on the server: four-eyes on closing High/Critical cannot be side-stepped by lowering the severity (open, or closed and then reopened)
      if (isHighSev(i.sev) && !isHighSev(input.sev)) throw new SodError("A High or Critical issue keeps its severity, open or closed: its closure always needs a different person to verify the fix.");
    }
    const was = `${i.sev}/${i.owner}/${i.due}`;
    i.title = input.title; i.sev = input.sev; i.owner = input.owner; i.due = input.due; // source keeps owner/due as typed (may be empty)
    wsLog("issue.updated", `${i.id}` + (core ? ` core fields ${was} → ${i.sev}/${i.owner}/${i.due} by ${getActor().name}` : " title"), "Control");
    return true;
  }, () => post<boolean>(`/issues/${enc(id)}`, input));
}
/** Only an issue raised in error, with nothing recorded on it, and with a reason. */
export function deleteIssue(id: string, reason: string) {
  return viaApi(() => {
    const i = need(id); guard(whyCannotDelete(i)); const why = String(reason ?? "").trim().slice(0, 500); guard(issueReasonBlock("deleting", why));
    DATA.issues = DATA.issues.filter((x) => x.id !== id);
    wsLog("issue.deleted", `${id} (${i.sev}) by ${getActor().name}; reason: ${why}`, "Control"); return true;
  }, () => post<boolean>(`/issues/${enc(id)}/delete`, { reason }));
}
/** Direct status moves. Closing High/Critical is refused here: it needs the verification step. Reopening needs admin/owner and a reason, and
 *  keeps the closure and its verification in the issue's closure history (BP-001). */
export function setIssueStatus(id: string, status: string, reason = "") {
  return viaApi(() => {
    const i = need(id); guard(whyCannotWrite());
    if (!ISSUE_STATUSES.includes(status)) throw new SodError("Unknown status.");
    if (status === "Closed" && isHighSev(i.sev)) throw new SodError("High/Critical issues are closed only after a different person verifies the fix.");
    if (i.status === "Closed") guard(roleReason("reopening an issue", "admin", "owner"));
    if (pendingClosure(i)) throw new SodError("A closure is awaiting verification.");
    const from = i.status as string; const me = getActor().name; let why = "";
    if (from === "Closed") { // a reopened issue is no longer verified
      why = String(reason ?? "").trim().slice(0, 500); guard(issueReasonBlock("reopening", why));
      const signed = closureSignedOff(i);
      i.closures = [...(i.closures ?? []), { ...(signed ? { closure: signed } : {}), ...(i.verification ? { verification: i.verification } : {}), ...(i.closedBy ? { closedBy: i.closedBy } : {}), reopenedBy: me, reopenedAt: isoDay(), reason: why }];
      delete i.verification; delete i.closure; delete i.closedBy;
    }
    if (status === "Closed") { i.closedBy = { by: me, at: isoDay() }; delete i.rejected; }
    i.status = status; i.progressed = true;
    wsLog("issue.status.changed", `${i.id}: ${from} → ${status} by ${getActor().name}` + (status === "Closed" && samePerson(getActor().name, i.createdBy) ? " (closer is the creator)" : "") + (why ? `; reason: ${why}` : ""), "Control");
    if (status === "Closed") followFindingDemo(i.id, true, "closed"); else if (from === "Closed") followFindingDemo(i.id, false, "reopened");
    return { from };
  }, () => post<{ from: string } | null>(`/issues/${enc(id)}/status`, { status, reason }));
}
/** Propose closing a High/Critical issue. Closure happens only when a different person verifies it with a note. */
export function proposeClosure(id: string, note: string) {
  return viaApi(() => {
    const i = need(id); guard(whyCannotProposeClose(i));
    if (!isHighSev(i.sev)) throw new SodError("Only High/Critical issues need verification; move the status directly.");
    const n = reasonText(note, 10, "A description of the fix"); assertDeciders(["admin", "owner", "analyst"], [i.owner, i.assignee], NO_CLOSURE_VERIFIER);
    const a = requestApproval({ kind: "issue.close", title: `Verify closure of ${i.id} ${i.title}`, subject: i.id, payload: { issueId: i.id, note: n }, needs: 1, approverRoles: ["admin", "owner", "analyst"], forbid: [i.owner, i.assignee].filter(Boolean), ttlHours: 24 * 14 });
    i.closure = { approvalId: a.id, by: a.requestedBy, at: isoDay(), note: n }; delete i.rejected;
    wsLog("issue.closure.proposed", `${i.id} (${i.sev}) ${a.id} by ${a.requestedBy}`, "Control");
    return a.id;
  }, () => post<string>(`/issues/${enc(id)}/closure`, { note }));
}
export function decideClosure(id: string, decision: "verify" | "reject", note: string) {
  return viaApi(() => {
    const i = need(id); guard(whyCannotVerify(i)); const a = pendingClosure(i)!;
    const n = reasonText(note, 10, "A verification note"); const me = getActor().name;
    if (decision === "reject") { engineReject(a.id, n); i.rejected = { by: me, at: isoDay(), note: n }; wsLog("issue.closure.rejected", `${i.id} ${a.id} by ${me}: ${n}`, "Control"); return false; }
    engineApprove(a.id, n);
    const from = i.status; i.status = "Closed"; i.verification = { by: me, at: isoDay(), note: n, approvalId: a.id, proposedBy: a.requestedBy };
    wsLog("issue.closed.verified", `${i.id} (${i.sev}): ${from} → Closed; proposed by ${a.requestedBy}, verified by ${me} (${a.id})`, "Control");
    followFindingDemo(i.id, true, "closed after the fix was verified");
    return true;
  }, () => post<boolean>(`/issues/${enc(id)}/closure/decision`, { decision, note }));
}
export function withdrawClosure(id: string) {
  return viaApi(() => {
    const i = need(id); const a = pendingClosure(i); if (!a) throw new SodError("No closure is awaiting verification.");
    engineWithdraw(a.id); wsLog("issue.closure.withdrawn", `${i.id} ${a.id}`, "Control"); return true;
  }, () => post<boolean>(`/issues/${enc(id)}/closure/withdraw`, {}));
}
export function saveRca(id: string, rootCause: string, corrective: string) {
  return viaApi(() => { const i = need(id); guard(whyCannotEditContent(i)); i.rootCause = rootCause; i.corrective = corrective; return true; },
    () => post<boolean>(`/issues/${enc(id)}/rca`, { rootCause, corrective }));
}
export function addTask(id: string, text: string) {
  return viaApi(() => { const i = need(id); guard(whyCannotEditContent(i)); i.tasks.push({ text, done: false }); return true; }, () => post<boolean>(`/issues/${enc(id)}/tasks`, { text }));
}
export function toggleTask(id: string, ti: number) {
  return viaApi(() => { const i = need(id); guard(whyCannotEditContent(i)); if (!i.tasks[ti]) return false; i.tasks[ti].done = !i.tasks[ti].done; return true; },
    () => post<boolean>(`/issues/${enc(id)}/tasks/${ti}/toggle`, {}));
}
export function linkIssue(id: string, kind: "control" | "risk", value: string) {
  return viaApi(() => {
    const i = need(id); guard(whyCannotEditContent(i)); const arr: string[] = kind === "control" ? i.linkedControls : i.linkedRisks;
    if (!arr.includes(value)) arr.push(value);
    return true;
  }, () => post<boolean>(`/issues/${enc(id)}/links`, { kind, value }));
}
