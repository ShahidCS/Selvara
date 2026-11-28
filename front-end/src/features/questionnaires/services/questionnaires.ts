/* Questionnaires API stubs (source lines 3443-3478). Caller does wsLog/toast/bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3): SENDING a questionnaire externally ("Mark complete" in the source) is a four-eyes step: the author submits it for review and
 * a reviewer (admin/owner) who is not the author and has not edited it approves the send (approvals engine). VERIFYING an answer publishes it to the PUBLIC Trust Center
 * chatbot, so it needs admin/owner, a verifier who is not the answer's author/editor, and is audited. Violations throw SodError.
 * The real API MUST enforce this, vendor-portal isolation (a vendor sees only its own questionnaire), required-answer checks and progress arithmetic. */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { getApproval, requestApproval } from "@/lib/approvals";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertNotSelf, assertRole, getActor, sodReason, SodError } from "@/lib/sod";
import { clampText } from "@/lib/security";
import { ANSWER_LIB, VENDOR_Q } from "@/lib/trustData";
import { apiFetch, viaApi } from "@/services/http";
import { wsPost, wsUpload } from "@/services/ws";
import { API_ON } from "@/lib/rbac";

/* eslint-disable @typescript-eslint/no-explicit-any */
const stillPending = (id?: string) => !!id && getApproval(id)?.status === "Pending";
/** Questionnaire work (import, answer, submit for review): the workspace roles that can open the module. Vendors only use the portal view. */
const work = (what: string) => assertRole(what, "admin", "owner", "employee");
/** Lazily gives every record a stable id (the source addressed them by array index only). The id comes from the name (as vendor ids do), so the same
 *  record has the same address after a reload or in a shared link; a numeric suffix keeps ids unique. The server assigns its own ids in production. */
export const qidOf = (q: any): string => qid(q);
const qid = (q: any): string => {
  if (q.qid) return q.qid;
  const base = "Q-" + (String(q.name ?? "").replace(/[^a-z0-9]+/gi, "").slice(0, 8).toUpperCase() || "X");
  let id = base, n = 2;
  while (DATA.questionnaires.some((x: any) => x !== q && x.qid === id)) id = base + n++;
  q.qid = id; return id;
};
/** Everyone who wrote or changed this questionnaire: they can never be its reviewer. */
export const qContributors = (q: any): string[] => [q.author, ...(q.editors || [])].filter(Boolean);

registerApprovalHandler("q.send", {
  apply: (ap) => {
    const q = DATA.questionnaires.find((x) => x.qid === payloadStr(ap, "qid")); if (!q) throw new SodError("Questionnaire not found.");
    // what is sent is what the reviewer saw: the answers so far (the count is no longer set to "all answered" here)
    answersOf(q); q.status = "Complete"; q.due = "Submitted"; q.sentBy = ap.requestedBy; q.reviewedBy = ap.approvals.map((x) => x.by).join(", "); delete q.pendingSend;
    wsLog("questionnaire.completed", `${q.name} (sent externally; author ${q.author || ap.requestedBy}; reviewed by ${q.reviewedBy})`, "Vendor");
  },
  closed: (ap) => { const q = DATA.questionnaires.find((x) => x.qid === payloadStr(ap, "qid")); if (q) delete q.pendingSend; },
});

const send = <T,>(method: string, path: string, body?: unknown) =>
  apiFetch<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

/** source qPct */
export function qPct(prog: unknown): number {
  const [a, b] = String(prog).split("/").map((x) => parseInt(x, 10));
  return b ? Math.round((a / b) * 100) : 0;
}
export const splitProg = (prog: unknown): [number, number] => {
  const [a, b] = String(prog).split("/").map((x) => parseInt(x, 10));
  return [a, b];
};
/** Why the signed-in person cannot verify this answer (null = may). Shared with the UI so the button shows the same reason. */
export function verifyBlockReason(a: { author?: string; editedBy?: string }): string | null {
  if (!["admin", "owner"].includes(getActor().base)) return "Only admin or owner can verify answers (verified answers feed the public chatbot).";
  return sodReason("you wrote or edited this answer, so a different admin or owner must verify it", a.author, a.editedBy);
}
export function verifyAnswer(i: number) {
  return viaApi(() => {
    assertRole("verifying an answer (it is published to the public Trust Center chatbot)", "admin", "owner");
    const a = ANSWER_LIB[i]; if (!a) throw new SodError("Answer not found.");
    if (a.verified) return a;
    assertNotSelf("you wrote or edited this answer, so a different admin or owner must verify it", a.author, a.editedBy);
    a.verified = true; a.verifiedBy = getActor().name; return a;
  }, () => wsPost<any>(`/ws/answer-library/${encodeURIComponent(ANSWER_LIB[i]?.id ?? "")}/verify`, {}));
}
export function addAnswer(q: string, a: string) {
  return viaApi(() => { work("adding an answer"); ANSWER_LIB.unshift({ q, a, verified: false, uses: 0, author: getActor().name }); return { q }; }, () => wsPost<any>("/ws/answer-library", { q, a }));
}
export function importQuestionnaire(name: string, total: number, due: string) {
  return viaApi(() => { work("importing a questionnaire"); const q: any = { name, prog: "0 / " + total, status: "Not started", due: due || "TBD", author: getActor().name, editors: [] }; qid(q); DATA.questionnaires.unshift(q); return { name }; },
    () => wsPost<any>("/ws/questionnaires", { name, total, due }));
}
/** One answered question as the reviewer sees it: the answer, and the library answer it was drafted from (`source`, empty when none was used). */
export interface QAnswer { n: number; q: string; a: string; source: string; verified: boolean }
/** A draft made from the answer library. Demonstration only and synthetic: the imported file's own questions are not kept, so the library
 *  question stands in for question `n`. */
const draftFromLibrary = (n: number): QAnswer => {
  const lib = ANSWER_LIB.length ? ANSWER_LIB[(n - 1) % ANSWER_LIB.length] : null;
  return lib ? { n, q: lib.q, a: lib.a, source: lib.id ?? "Answer library", verified: !!lib.verified } : { n, q: `Question ${n}`, a: "", source: "", verified: false };
};
/** Each answered question with its answer, so the author and the reviewer see what is sent (B3, D2-27). The demonstration drafts one from the
 *  answer library for every answered question (also the ones answered before drafts were kept). Production does not keep answers question by
 *  question yet: null. */
export function answersOf(q: any): QAnswer[] | null {
  if (API_ON) return Array.isArray(q?.answers) ? q.answers : null;
  if (!q) return [];
  const [a] = splitProg(q.prog);
  if (!Array.isArray(q.answers)) q.answers = [];
  while (q.answers.length < (a || 0)) q.answers.push(draftFromLibrary(q.answers.length + 1));
  return q.answers;
}
export function advanceQuestionnaire(i: number) {
  return viaApi(() => {
    work("answering questions");
    const q = DATA.questionnaires[i]; if (!q) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is awaiting review and cannot be edited.");
    const [a0, b] = splitProg(q.prog);
    answersOf(q); // the answers so far, before the count moves on
    const a = Math.min(b, a0 + 10);
    q.prog = a + " / " + b; q.status = a >= b ? "Complete" : "In progress";
    answersOf(q); // drafts for the questions just answered
    const me = getActor().name; q.editors = Array.from(new Set([...(q.editors || []), me])); qid(q);
    return { q, a, b };
  }, () => wsPost<any>(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/advance`, {}));
}
/** Source "Mark complete" (sent to the customer). Now: submit for review. A reviewer other than the author/editors approves the send. */
export function requestSend(i: number) {
  return viaApi<{ name: string; prog: string }>(() => {
    work("submitting a questionnaire for review");
    const q = DATA.questionnaires[i]; if (!q) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is already awaiting review.");
    const me = getActor().name; q.editors = Array.from(new Set([...(q.editors || []), me]));
    const ap = requestApproval({ kind: "q.send", title: `Send questionnaire "${clampText(q.name, 100)}" externally (${q.prog})`, subject: q.name, payload: { qid: qid(q) }, needs: 1, approverRoles: ["admin", "owner"], forbid: qContributors(q) });
    q.pendingSend = ap.id; return { name: q.name as string, prog: String(q.prog) };
  }, () => wsPost<any>(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/send-for-review`, {}));
}
/** Store the answers; returns how many required questions are still unanswered. */
const storeAnswers = (answers: string[]) => {
  VENDOR_Q.forEach((q, i) => { if (answers[i] !== undefined) q.a = answers[i]; });
  return VENDOR_Q.filter((q) => q.required && !q.a.trim()).length;
};
export function saveVendorAnswers(answers: string[]) {
  return viaApi(() => storeAnswers(answers), () => send<number>("PUT", "/vendor-questionnaire/answers", { answers }));
}
export function submitVendorQuestionnaire(answers: string[]) {
  return viaApi(() => storeAnswers(answers), () => send<number>("POST", "/vendor-questionnaire/submit", { answers }));
}

/* ---- production only: knowledge-base files and the Vendor-role member's own questionnaires (server/ws/questionnaires.ts, vendors.ts) ---- */
export const uploadKbDoc = (file: File) => wsUpload<{ id: string; name: string }>("/ws/kb-docs", file);
export const kbDocLink = (id: string) => apiFetch<{ url: string }>(`/ws/kb-docs/${encodeURIComponent(id)}/link`);
export const saveAssigned = (id: string, answers: string[]) => wsPost<number>(`/ws/vendor-questionnaires/${encodeURIComponent(id)}/answers`, { answers });
export const submitAssigned = (id: string, answers: string[]) => wsPost<number>(`/ws/vendor-questionnaires/${encodeURIComponent(id)}/submit`, { answers });
