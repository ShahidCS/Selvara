/* More of what waits for a person in My Work (docs/guides/workflows/work.md): vendor requests, AI governance steps, questionnaires given to
   them, contract commitments and library answers to check, audit evidence they own, and their own work that came back. One definition for the
   server (server/ws/insight.ts) and the demonstration (lib/approvalsWaiting.ts). Each item follows the rule that decides the action, so
   nobody is shown a decision they would be refused. A display aid only: the action checks its rule again. */
import type { ActionItem } from "./actionable";
import { COMMITMENT_SELF_REVIEW_BLOCK, aiReviewEvidenceBlock, answerVerifyBlock, policySubmitBlock, questionnaireWorkBlock, roleBlock, vendorManageBlock } from "./rulesWs";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The person, as the records name them: by member id on the server ("owner" is `ownerId`), by name in the demonstration. */
export interface WorkPerson { role: string; can: (mod: string) => boolean; is: (rec: any, key: string) => boolean; /** one of the people `key` lists ("formerOwner", "editor", "assignee") */ among: (rec: any, key: string) => boolean }
export const serverPerson = (me: { id: string; role: string }, can: (mod: string) => boolean): WorkPerson => ({ role: me.role, can, is: (r, k) => !!r && r[`${k}Id`] === me.id,
  among: (r, k) => ((r?.[`${k}Ids`] ?? r?.[`${k}s`] ?? []) as (string | { id: string })[]).some((x) => (typeof x === "string" ? x : x.id) === me.id) });

const decides = (p: WorkPerson, what: string) => roleBlock(p.role, what, "admin", "owner");
/* Who may take each AI governance decision: an admin or owner who had no part in what is decided, nor owned the system while it was open. */
export const aiConfirmBlock = (p: WorkPerson, a: any): string | null => decides(p, "confirming a classification")
  ?? (p.is(a.euState, "draftBy") || p.is(a, "owner") ? "Segregation of duties: a different person than the drafter or the system owner must confirm this classification."
    : p.among(a.euState, "formerOwner") ? "Segregation of duties: you owned this AI system while this classification was a draft, so a different person must confirm it." : null);
export const aiAssessmentDecideBlock = (p: WorkPerson, a: any, verb: "approve" | "review" = "approve"): string | null => decides(p, "reviewing an impact assessment")
  ?? (p.is(a.fria, "submittedBy") || p.is(a.fria, "by") || p.is(a, "owner") ? `Segregation of duties: a different person than the submitter, the author or the system owner must ${verb} this impact assessment.`
    : p.among(a.fria, "formerOwner") ? `Segregation of duties: you owned this AI system while this impact assessment was open, so a different person must ${verb} it.` : null);
export const aiReviewBlock = (p: WorkPerson, a: any): string | null => decides(p, "completing the review (approval)")
  ?? (p.is(a, "registeredBy") || p.is(a, "owner") ? "Segregation of duties: you registered or own this AI system, so a different admin or owner must complete its review."
    : p.among(a, "formerOwner") ? "Segregation of duties: you owned this AI system during this review, so a different admin or owner must complete it." : null);

const item = (x: Omit<ActionItem, "due" | "decision"> & Partial<Pick<ActionItem, "due" | "decision">>): ActionItem => ({ due: null, decision: true, sev: "Medium", ...x });
/** A colleague's request for a vendor that nobody decided yet (`asked`: its approval is under way, a task of its own). */
export const vendorRequestWork = (p: WorkPerson, q: any, asked: boolean): ActionItem[] => (!p.can("vendors") || (q.status ?? "Pending") !== "Pending" || asked || vendorManageBlock(p.role) || p.is(q, "requester") ? []
  : [item({ id: `vendor-request:${q.id}`, kind: "vendor-request", title: `Decide vendor request ${q.id} ${q.name}`, detail: `${q.crit} tier, requested by ${q.requester}`, path: "/ws/vendors", sev: q.crit === "Critical" || q.crit === "High" ? "High" : "Medium" })]);
/** The step an AI system waits for: its draft class to confirm, its submitted assessment to decide, or its review to complete once nothing is missing. */
export function aiWork(p: WorkPerson, a: any): ActionItem[] {
  if (!p.can("ai") || a.status === "Archived") return [];
  const out: ActionItem[] = []; const add = (step: string, title: string, detail: string) => out.push(item({ id: `ai-${step}:${a.id}`, kind: "ai-review", title: `${title}: ${a.id} ${a.name}`, detail, path: `/ws/ai/${encodeURIComponent(a.id)}` }));
  if (a.euState?.state === "Draft" && !aiConfirmBlock(p, a)) add("class", "Confirm the EU AI Act class", `Proposed by ${a.euState.draftBy || "a colleague"}`);
  if (a.fria?.review === "Submitted" && !aiAssessmentDecideBlock(p, a)) add("assessment", "Decide the impact assessment", `Submitted by ${a.fria.submittedBy || "a colleague"}`);
  if (a.status === "In review" && a.euState?.state === "Confirmed" && a.euClass !== "Prohibited" && !aiReviewEvidenceBlock(a) && !aiReviewBlock(p, a)) add("review", "Complete the review", "Everything it needs is recorded");
  return out;
}
/** A questionnaire given to the person (`asked`: it waits for the approval to send it, so there is nothing to answer now). */
export const questionnaireWork = (p: WorkPerson, q: any, due: string | null, asked: boolean): ActionItem[] => (!p.can("questionnaires") || q.status === "Complete" || asked || questionnaireWorkBlock(p.role) || !p.among(q, "assignee") ? []
  : [item({ id: `questionnaire:${q.qid ?? q.name}`, kind: "questionnaire", title: `Answer ${q.name}`, detail: "Customer questionnaire given to you", path: q.qid ? `/ws/questionnaires/${encodeURIComponent(q.qid)}` : "/ws/questionnaires", due, decision: false })]);
export const commitmentBlock = (p: WorkPerson, c: any): string | null => decides(p, "reviewing a commitment") ?? (p.is(c, "by") ? COMMITMENT_SELF_REVIEW_BLOCK : null);
export const commitmentWork = (p: WorkPerson, c: any): ActionItem[] => (!p.can("commitments") || c.status !== "Review" || commitmentBlock(p, c) ? []
  : [item({ id: `commitment:${c.id}`, kind: "commitment", title: `Review commitment ${c.name}`, detail: `Imported by ${c.by || "a colleague"}`, path: "/ws/commitments", sev: "Low" })]);
/** Library answers to verify: one task for all of them, however many there are. */
export const answerToVerify = (p: WorkPerson, x: any): boolean => p.can("questionnaires") && !x.verified && !answerVerifyBlock(p.role, p.is(x, "author") || p.among(x, "editor") || p.is(x, "editedBy"));
export const answersWork = (n: number): ActionItem[] => (n ? [item({ id: "answers", kind: "answer", title: `Verify ${n} library ${n === 1 ? "answer" : "answers"}`, detail: "Written or changed by a colleague", path: "/ws/questionnaires", sev: "Low" })] : []);
/** Audit evidence a person was named for, until it was received. The page opens for a role that opens Audits; else the line says what is asked. */
export const auditEvidenceWork = (p: WorkPerson, a: any): ActionItem[] => (a.stage === "Complete" ? [] : ((a.pbc ?? []) as any[]).filter((x) => x.status !== "Received" && p.is(x, "owner")).map((x) =>
  item({ id: `pbc:${a.id}:${x.id}`, kind: "audit-evidence", title: String(x.item), detail: `Audit evidence for ${a.name}${p.can("audits") ? "" : "; give it to the person who runs the audit"}`, path: p.can("audits") ? `/ws/audits/${encodeURIComponent(a.id)}` : null, decision: false })));

const BACK = ["Rejected", "Changes requested"];
/** A policy version that came back from its approver, for its owner, until it is submitted again. */
export function returnedPolicyWork(p: WorkPerson, x: any, w: { ver: string; name: string; status: string } | null | undefined): ActionItem[] {
  if (!w || !p.can("policies") || policySubmitBlock(p.role, p.is(x, "owner"), x.owner, w.status)) return [];
  const last = ((x.changeLog ?? []) as { ver: string; action: string; reason?: string }[]).filter((e) => e.ver === w.ver && (BACK.includes(e.action) || e.action === "Submitted for review")).at(-1);
  if (!last || !BACK.includes(last.action)) return [];
  return [item({ id: `policy-submit:${x.id}`, kind: "policy-submit", title: `Change ${w.name} v${w.ver} and submit it again`, detail: `${last.action === "Rejected" ? "Rejected" : "Changes requested"}: ${String(last.reason ?? "").slice(0, 160)}`, path: `/ws/policies/${encodeURIComponent(x.id)}`, decision: false })];
}
/** Evidence the person collected that was rejected (`asked`: it answers a request that came back to them, a task of its own). */
export const rejectedEvidenceWork = (p: WorkPerson, e: any, asked: boolean): ActionItem[] => (!p.can("evidence") || e.review?.status !== "Rejected" || !p.is(e, "by") || asked ? []
  : [item({ id: `evidence-again:${e.id}`, kind: "evidence-update", title: `Replace rejected evidence ${e.id} ${e.name}`, detail: `Rejected: ${String(e.review.note ?? "").slice(0, 160)}`, path: `/ws/evidence/${encodeURIComponent(e.id)}`, decision: false })]);

/** Told to a member who was given a questionnaire, and to those who decide vendor requests. */
export const questionnaireGivenText = (by: string, name: string, due: string): string => `${by} gave you the customer questionnaire ${name.slice(0, 100)}${due ? `, due ${due}` : ""}. Answer it in Questionnaires.`;
export const vendorAskedText = (by: string, q: { id: string; name: string; crit: string }): string => `${by} asked for a new vendor: ${q.name.slice(0, 100)} (${q.crit} tier, ${q.id}). It waits for a decision you may make.`;
