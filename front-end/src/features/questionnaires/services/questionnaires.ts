/* Questionnaires API stubs (source lines 3443-3478). Caller does wsLog/toast/bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3): SENDING a questionnaire externally ("Mark complete" in the source) is a four-eyes step: the author submits it for review and
 * a reviewer (admin/owner) who is not the author and has not edited it approves the send (approvals engine). VERIFYING an answer approves its content:
 * it needs admin/owner, a verifier who is not the answer's author/editor, and is audited. Making it public is a separate four-eyes request (BP-039). Violations throw SodError.
 * The real API MUST enforce this, vendor-portal isolation (a vendor sees only its own questionnaire), required-answer checks and progress arithmetic.
 * SEND GATE (owner decision of 2026-12-06, item 10; lib/questionnaireGate.ts, the same function and words as the server): submitting for review, and
 * approving the send, are refused unless every question is answered or marked N/A with a note, and every mandatory question has a real answer (N/A
 * is not enough). No role overrides it. N/A without a note is saved but counts as missing. Marking a question mandatory or unmarking it: the roles
 * that work on questionnaires, never while the review is pending or once sent; audited, naming the question; the person becomes an editor.
 * DRAFTING (BP-036) and VISIBILITY (BP-039): lib/answerLibrary.ts, the same functions and words as the server. */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { approvals, getApproval, requestApproval, type Approval } from "@/lib/approvals";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertNotSelf, assertRole, getActor, sodReason, SodError } from "@/lib/sod";
import { clampText } from "@/lib/security";
import { ANSWER_LIB, VENDOR_Q, type AnswerLibEntry } from "@/lib/trustData";
import { answerBlock, answerShown, draftFor, isPublicAnswer, LIBRARY_CHANGED, librarySource, needQuestions, PUBLISH_CHANGED, PUBLISH_MAX, PUBLISH_PENDING, publishBlock, questionsBlock, questionsPlan, withQuestions,
  type AnswerBlock, type AnswerShown, type AnswerVisibility, type LibraryRef, type LibrarySource, type StoredSuggestion, type Suggestion } from "@/lib/answerLibrary";
import { tellDemo } from "@/lib/demoTell";
import { questionnaireGivenText } from "@/lib/workItems";
import { ASSIGNEES_TOO_MANY, QUESTIONNAIRE_ASSIGNEES_MAX, STALE_COPY, answerVisibilityBlock, assigneesStale } from "@/lib/rulesWs";
import { DEMO_WRITTEN, demoQuestions } from "@/features/questionnaires/data/demoQuestions";
import { NO_SEND_REVIEWER } from "@/lib/requestPath";
import { apiFetch, viaApi } from "@/services/http";
import { assertDeciders } from "@/services/deciders";
import { readAgain } from "@/services/readAgain";
import { wsPost, wsUpload } from "@/services/ws";
import { API_ON, ROLES } from "@/lib/rbac";
import { roleReason } from "@/lib/grcSod";
import { gateMessage, MANDATORY_NA, NA_NOTE_MAX, questionnaireGate, UNMARK_SENT, type QuestionnaireGate } from "@/lib/questionnaireGate";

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
/** A person a questionnaire is assigned to, by member id (the server sends the same). */
export interface Assignee { id: string; name: string }
/** The demonstration's members to choose from: the workspace personas, by their persona id (production: the company's members). */
export const demoMembers = (): (Assignee & { role: string })[] => ROLES.filter((r) => r.spaces.includes("ws") && r.tenant).map((r) => ({ id: r.id, name: r.person, role: r.id.replace(/\d+$/, "") }));
/** Everyone who wrote or changed this questionnaire: they can never be its reviewer. */
/** Phase 4f: whether the signed-in person sees this questionnaire. A Member sees only those they wrote, edited or were assigned (by name in the
 *  demonstration; in production the server sends only those, so every row it sent is visible). */
export const qVisible = (q: any): boolean => {
  if (API_ON) return true;
  const a = getActor(); if (a.base !== "employee") return true;
  return [...qContributors(q), ...((q.assignees || []) as Assignee[]).map((x) => x.name)].includes(a.name);
};
export const qContributors = (q: any): string[] => [q.author, ...(q.editors || [])].filter(Boolean);

registerApprovalHandler("q.send", {
  apply: (ap) => {
    const q = DATA.questionnaires.find((x) => x.qid === payloadStr(ap, "qid")); if (!q) throw new SodError("Questionnaire not found.");
    // GAP-051: what is sent is what the reviewer saw. The request carries the answers' content; approving refuses anything else (deny by default).
    const content = payloadStr(ap, "content");
    if (!content) throw new SodError("This request was made before answers were kept question by question. Reject it; the author submits it for review again.");
    if (content !== answersContent(answersOf(q) ?? [])) throw new SodError("The answers changed after this review was requested. Reject it; the author submits it for review again.");
    const why = sendBlock(q); if (why) throw new SodError(`${why}. Reject this request.`); // item 10: the gate again at the send, deny by default
    q.sentContent = content; q.status = "Complete"; q.due = "Submitted"; q.sentBy = ap.requestedBy; q.reviewedBy = ap.approvals.map((x) => x.by).join(", "); delete q.pendingSend;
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
  if (!["admin", "owner"].includes(getActor().base)) return "Only admin or owner can verify answers.";
  return sodReason("you wrote or edited this answer, so a different admin or owner must verify it", a.author, a.editedBy);
}
export function verifyAnswer(i: number) {
  return viaApi(() => {
    assertRole("verifying an answer", "admin", "owner");
    const a = ANSWER_LIB[i]; if (!a) throw new SodError("Answer not found.");
    if (a.verified) return a;
    assertNotSelf("you wrote or edited this answer, so a different admin or owner must verify it", a.author, a.editedBy);
    a.verified = true; a.verifiedBy = getActor().name; return a;
  }, () => wsPost<any>(`/ws/answer-library/${encodeURIComponent(ANSWER_LIB[i]?.id ?? "")}/verify`, {}));
}
export function addAnswer(q: string, a: string) {
  return viaApi(() => { work("adding an answer"); ANSWER_LIB.unshift({ q, a, verified: false, uses: 0, author: getActor().name, visibility: "internal" }); return { q }; }, () => wsPost<any>("/ws/answer-library", { q, a }));
}
/** GAP-052: why the person cannot edit library answers (the roles that work on questionnaires), or null. */
export const editAnswerBlock = (): string | null => roleReason("editing a library answer", "admin", "owner", "employee");
/** GAP-052: changes a library answer. A verified answer becomes unverified until a different admin or owner verifies it again; a public one
 *  leaves the public page until then and, when its wording changed, until it is published again (the server does the same: POST ws/answer-library/:id). */
export function editAnswer(i: number, q: string, a: string) {
  const wasVerified = !!ANSWER_LIB[i]?.verified;
  return viaApi(() => {
    work("editing a library answer");
    const x = ANSWER_LIB[i]; if (!x) throw new SodError("Answer not found."); const wasPublic = isPublicAnswer(x);
    const qq = clampText(q, 300), aa = clampText(a, 2000); if (!qq || !aa) throw new SodError("Question and answer are required.");
    Object.assign(x, { q: qq, a: aa, verified: false, editedBy: getActor().name }); delete x.verifiedBy;
    wsLog("answer.edited", `${qq.slice(0, 40)}${wasPublic ? ` (off the public page until verified again${answerShown(x) === "republish" ? " and published again" : ""})` : wasVerified ? " (unverified until verified again)" : ""}`, "Vendor");
    return { wasVerified };
  }, async () => { await wsPost<unknown>(`/ws/answer-library/${encodeURIComponent(ANSWER_LIB[i]?.id ?? "")}`, { q, a }); return { wasVerified }; });
}
/** BP-039: who may see a library answer now (the server sends it; the demonstration works it out from the same rule). */
export const shownOf = (a: AnswerLibEntry): AnswerShown => (API_ON ? a.shown ?? "internal" : answerShown(a));
const answersIn = (ap: Approval) => (Array.isArray(ap.payload.answers) ? ap.payload.answers : []) as { id: string; wording?: string }[];
/** The open request to make this answer public, if any. */
export const publishPending = (a: AnswerLibEntry): boolean => (API_ON ? !!a.pendingPublish : approvals.get().list.some((x) => x.kind === "q.publish" && x.status === "Pending" && x.expiresAt > Date.now() && answersIn(x).some((y) => y.id === idOf(a))));
/** The library answers a publication request names, for its approver to read. */
export const answersOfRequest = (ap: Approval): AnswerLibEntry[] => answersIn(ap).flatMap((x) => { const a = ANSWER_LIB.find((y) => idOf(y) === x.id); return a ? [a] : []; });
/** Why the signed-in person cannot choose who sees library answers (null = may). */
export const visibilityBlock = (): string | null => answerVisibilityBlock(getActor().base);
const wording = (x: { q: string; a: string }) => JSON.stringify([x.q, x.a]);
registerApprovalHandler("q.publish", { apply: (ap) => {
  const asked = answersIn(ap); const good = answersOfRequest(ap).filter((a) => a.verified && asked.some((x) => x.id === idOf(a) && x.wording === wording(a)));
  if (!asked.length || good.length !== asked.length) throw new SodError(PUBLISH_CHANGED(asked.length - good.length || 1));
  const by = ap.approvals.map((x) => x.by).join(", ");
  for (const a of good) { a.visibility = "public"; a.published = { q: a.q, a: a.a, by, at: new Date().toISOString().slice(0, 10) }; wsLog("answer.published", `${idOf(a)} ${a.q.slice(0, 80)} → Public (approved by ${by}; requested by ${ap.requestedBy})`, "Vendor"); }
} });
/** BP-039: "public" asks a second admin or owner (not whoever wrote or edited one of them) to approve; "internal" is immediate. Several at once. */
export function setAnswerVisibility(list: AnswerLibEntry[], to: AnswerVisibility) {
  return viaApi<{ visibility: AnswerVisibility; count: number; pending: boolean }>(() => {
    const no = visibilityBlock(); if (no) throw new SodError(no);
    if (!list.length) throw new SodError("Choose at least one answer."); if (list.length > PUBLISH_MAX) throw new SodError(`Choose at most ${PUBLISH_MAX} answers at once.`);
    const one = list.length === 1;
    if (to === "internal") {
      if (list.some(publishPending)) throw new SodError(PUBLISH_PENDING);
      const change = list.filter((a) => a.visibility !== "internal"); if (!change.length) throw new SodError(one ? "This answer is already internal." : "These answers are already internal.");
      for (const a of change) { const was = a.visibility; a.visibility = "internal"; delete a.published; wsLog(was ? "answer.made_internal" : "answer.kept_internal", `${idOf(a)} ${a.q.slice(0, 80)} → Internal`, "Vendor"); }
      return { visibility: to, count: change.length, pending: false };
    }
    for (const a of list) { const why = publishBlock(a, publishPending(a)); if (why) throw new SodError(one ? why : `"${a.q.slice(0, 80)}": ${why}`); }
    requestApproval({ kind: "q.publish", title: one ? `Make the library answer "${list[0].q.slice(0, 100)}" public` : `Make ${list.length} library answers public`, subject: one ? idOf(list[0]) : "answer-library",
      payload: { answers: list.map((a) => ({ id: idOf(a), wording: wording(a) })) }, needs: 1, approverRoles: ["admin", "owner"], forbid: list.flatMap((a) => [a.author, a.editedBy]).filter(Boolean) });
    return { visibility: to, count: list.length, pending: true };
  }, () => wsPost("/ws/answer-visibility", { ids: list.map((a) => a.id ?? ""), visibility: to }));
}
export function importQuestionnaire(name: string, total: number, due: string, questions: string[] = []) {
  return viaApi(() => {
    work("importing a questionnaire"); const bad = questionsBlock(questions); if (bad) throw new SodError(bad);
    if (questions.length > total) throw new SodError(`You gave ${questions.length} questions for a questionnaire of ${total}.`);
    const q: any = { name, prog: "0 / " + total, status: "Not started", due: due || "TBD", author: getActor().name, editors: [], questions: [...questions], answers: [] }; qid(q); DATA.questionnaires.unshift(q); return { name };
  }, () => wsPost<any>("/ws/questionnaires", { name, total, due, ...(questions.length ? { questions } : {}) }));
}
/** GAP-051: where an answer came from: a library answer (its id, the version of the library record it was copied from, and whether it is
 *  verified), typed by a person, or nothing yet. The same shape as the server's (server/ws/questionnaires.ts). */
export type QSource = LibrarySource | { kind: "written"; by: string; byId?: string } | { kind: "none" };
/** One answered question as the reviewer sees it: the answer and where it came from. Item 10: `na` (the answer is then empty) with the `note`
 *  saying why, and `mandatory` (it needs a real answer; N/A is not enough). BP-036: `block`, why an answer that is there does not count for
 *  the send, and `suggest`, an answer offered but not used. */
export interface QAnswer { n: number; q: string; a: string; source: QSource; at?: number; na?: boolean; note?: string; mandatory?: boolean; block?: AnswerBlock | null; suggest?: Suggestion | StoredSuggestion }
/** An answer as the screens show it: a suggestion carries its text. */
export type ShownAnswer = Omit<QAnswer, "suggest"> & { suggest?: Suggestion };
/** A library answer's id. The demonstration numbers its answers the first time it needs one (the server assigns its own). */
const idOf = (a: AnswerLibEntry): string => {
  if (!a.id && !API_ON) for (const x of ANSWER_LIB) if (!x.id) x.id = `AL-${ANSWER_LIB.reduce((m, y) => Math.max(m, Number(/^AL-(\d+)$/.exec(y.id ?? "")?.[1] ?? 0)), 0) + 1}`;
  return a.id ?? "";
};
const refOf = (a: AnswerLibEntry): LibraryRef => ({ id: idOf(a), version: 1, q: a.q, a: a.a, verified: !!a.verified });
const libRefs = () => ANSWER_LIB.map(refOf);
/** The customer's questions the demonstration holds. Its seeded questionnaires (no author) had only a count: theirs are synthetic. */
const demoAsked = (q: any): string[] => (q.questions ??= q.author ? [] : demoQuestions(totalOf(q)));
/** BP-036: how many of the customer's questions are known (the server sends the number, never the list twice). */
export const knownOf = (q: any): number => (API_ON ? Number(q?.questionsKnown ?? 0) : demoAsked(q).length);
/** GAP-051: the content a review approves: every answer's number, question, text and source, in order, and an N/A with its note. */
export const answersContent = (list: QAnswer[]) => JSON.stringify(list.map((x) => {
  const row = [x.n, x.q, x.a, x.source.kind === "library" ? `library:${x.source.id}@${x.source.version}` : x.source.kind === "written" ? `written:${x.source.by}` : "none"];
  return x.na ? [...row, "N/A", x.note ?? ""] : row;
}));
/** Where an answer came from, in words. */
export const sourceText = (x: QAnswer) => (x.na ? `Marked N/A${x.source.kind === "written" ? ` by ${x.source.by}` : ""}${(x.note ?? "").trim() ? ", with a note" : ", no note yet"}` : x.source.kind === "library" ? `Library answer ${x.source.id}, version ${x.source.version}${x.block === "changed" ? ", changed since" : x.source.verified ? ", verified" : ", not verified"}` : x.source.kind === "written" ? `Written by ${x.source.by}` : "No source");
/** Each drafted question with its answer, so the author and the reviewer see what is sent (B3, D2-27). The demonstration fills in the ones
 *  its seeded progress counts as answered, once; after that the drafts are the record (as on the server).
 *  Production: the answers the server kept, or null for a questionnaire whose answers were not kept. */
export function answersOf(q: any): QAnswer[] | null {
  if (API_ON) return Array.isArray(q?.answers) ? q.answers : null;
  if (!q) return [];
  if (!Array.isArray(q.answers)) {
    const [a] = splitProg(q.prog); const lib = libRefs(); const list: QAnswer[] = [];
    for (const [k, asked] of demoAsked(q).slice(0, a || 0).entries()) {
      const d = draftFor(asked, lib.filter((x) => x.verified)); // the seeded progress counts these, so each has an answer that counts
      list.push(d.a ? { n: k + 1, q: asked, a: d.a, source: d.source } : { n: k + 1, q: asked, a: DEMO_WRITTEN.a, source: { kind: "written", by: DEMO_WRITTEN.by } });
    }
    q.answers = list;
  }
  return q.answers;
}
/** BP-036: the answers with why each does not count yet and the suggestions' text, as the server sends them. */
export function shownAnswers(q: any): ShownAnswer[] | null {
  const list = answersOf(q); if (list === null || API_ON) return list as ShownAnswer[] | null;
  const lib = new Map(libRefs().map((x) => [x.id, x])); const sent = q?.status === "Complete"; const known = q ? knownOf(q) : 0;
  return list.map(({ suggest, ...x }) => {
    const block = sent ? null : answerBlock(x, known, (id) => lib.get(id)); const s = x.source; const l = suggest?.kind === "library" ? lib.get(suggest.id) : undefined;
    const offer: Suggestion | undefined = suggest?.kind === "written" ? suggest : l ? { kind: "library", ...l } : undefined;
    return { ...x, ...(s.kind === "library" && !sent ? { source: { ...s, verified: !!lib.get(s.id)?.verified } } : {}), ...(block ? { block } : {}), ...(offer ? { suggest: offer } : {}) };
  });
}
/** The number of questions (the server's `total`; the demonstration keeps it in `prog`). */
export const totalOf = (q: any): number => Number(q?.total) || splitProg(q?.prog)[1] || 0;
/** Item 10: the send gate over the drafted answers (what still needs an answer, and why); the same function as the server. */
export const gateOf = (q: any): QuestionnaireGate => questionnaireGate(shownAnswers(q) ?? [], totalOf(q));
/** Item 10: why this questionnaire cannot be submitted for review or sent yet (null = it can). Shared with the screen, which shows it under the
 *  disabled button. No role overrides it. */
export const sendBlock = (q: any): string | null => gateMessage(gateOf(q));
/** The demonstration's progress, as the server counts it: the questions that count for the send (answered, or N/A with a note). */
const recount = (q: any) => { const g = gateOf(q); q.prog = `${g.total - g.missing} / ${g.total}`; };
/** BP-036: why nothing can be drafted now (null = it can): the customer's next question is not known. */
export function draftBlock(q: any): string | null {
  const list = answersOf(q) ?? []; const known = knownOf(q), total = totalOf(q);
  return list.some((x) => x.n > known) || (known < total && list.length >= known) ? needQuestions(known, total) : null;
}
/** BP-036: adds the customer's questions a questionnaire does not have yet, after the ones it has (the server: POST ws/questionnaires/:id/questions).
 *  `asked`: the number of questions in all; without it the total stays, or grows to hold the list, and never goes down. */
export function addQuestions(i: number, given: string[], asked?: number) {
  return viaApi<{ added: number; total: number }>(() => {
    work("adding questions");
    const q = DATA.questionnaires[i]; if (!q || !qVisible(q)) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is awaiting review and cannot be edited.");
    const known = demoAsked(q);
    const bad = questionsBlock(given, known); if (bad) throw new SodError(bad);
    const plan = questionsPlan(answersOf(q) ?? [], known.length, given.length, totalOf(q), asked); if (plan.refuse) throw new SodError(plan.refuse); const { all, total, change } = plan;
    q.answers = withQuestions(answersOf(q) ?? [], known.length, given, total, libRefs()); q.questions = [...known, ...given]; q.prog = `0 / ${total}`; recount(q);
    q.editors = Array.from(new Set([...(q.editors || []), getActor().name]));
    if (given.length) wsLog("questionnaire.questions.added", `${q.name}: questions ${known.length + 1} to ${all} of ${total} added by ${getActor().name}${change ? `; ${change}` : ""}`, "Vendor");
    else wsLog("questionnaire.total.changed", `${q.name}: ${change} by ${getActor().name}`, "Vendor");
    return { added: given.length, total };
  }, () => wsPost(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/questions`, { questions: given, ...(asked === undefined ? {} : { total: asked }) }));
}
export function advanceQuestionnaire(i: number) {
  return viaApi(() => {
    work("answering questions");
    const q = DATA.questionnaires[i]; if (!q || !qVisible(q)) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is awaiting review and cannot be edited.");
    const b = totalOf(q); const list = answersOf(q) ?? []; // the answers so far
    const why = draftBlock(q); if (why) throw new SodError(why);
    if (list.length >= b) throw new SodError("Every question has a draft. Change any answer that needs it, then submit it for review.");
    const to = Math.min(b, knownOf(q), list.length + 10); const lib = libRefs(); const asked = demoAsked(q);
    while (list.length < to) { const q1 = asked[list.length]; list.push({ n: list.length + 1, q: q1, ...draftFor(q1, lib) }); } // drafts for the next ten questions
    recount(q); q.status = "In progress"; // never Complete by answering: sending needs the review (as on the server)
    const me = getActor().name; q.editors = Array.from(new Set([...(q.editors || []), me])); qid(q);
    return { q, a: splitProg(q.prog)[0], b };
  }, () => wsPost<any>(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/advance`, {}));
}
/** What one answer becomes: typed, a library answer, or N/A with a note saying why (item 10; the note may come later, but N/A without one
 *  counts as missing). */
export type AnswerInput = { text: string } | { lib: number } | /** a suggested library answer, accepted as it was read */ { libId: string; version: number } | { na: true; note: string };
/** GAP-051: changes one answer, typed by the signed-in person (source: written by them) or taken from a library answer (its id and version).
 *  Item 10: or marks it N/A (the answer is then empty; the source is the person), refused for a mandatory question.
 *  Refused once sent or while the review is pending; the person becomes one of its editors, who can never review it. */
export function setAnswer(i: number, n: number, v: AnswerInput) {
  return viaApi(() => {
    work("answering questions");
    const q = DATA.questionnaires[i]; if (!q || !qVisible(q)) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is awaiting review and cannot be edited.");
    const x = (answersOf(q) ?? []).find((y) => y.n === n); if (!x) throw new SodError("Answer not found.");
    if (n > knownOf(q)) throw new SodError(needQuestions(knownOf(q), totalOf(q)));
    if ("na" in v) {
      if (x.mandatory) throw new SodError(MANDATORY_NA(n));
      const note = clampText(v.note, NA_NOTE_MAX);
      x.a = ""; x.na = true; if (note) x.note = note; else delete x.note; x.source = { kind: "written", by: getActor().name };
    } else if ("lib" in v || "libId" in v) {
      const lib = "lib" in v ? ANSWER_LIB[v.lib] : ANSWER_LIB.find((l) => idOf(l) === v.libId); if (!lib) throw new SodError("Library answer not found.");
      const ref = refOf(lib); if ("libId" in v && v.version !== ref.version) throw new SodError(LIBRARY_CHANGED);
      x.a = lib.a; x.source = librarySource(ref); delete x.na; delete x.note;
    } else {
      const t = clampText(v.text, 4000); if (!t) throw new SodError("Write the answer, or choose one from the library.");
      x.a = t; x.source = { kind: "written", by: getActor().name }; delete x.na; delete x.note;
    }
    delete x.suggest; x.at = Date.now(); q.editors = Array.from(new Set([...(q.editors || []), getActor().name])); recount(q);
    return { n };
  }, () => wsPost<{ n: number }>(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/answers/${n}`, "na" in v ? { na: true, note: v.note } : "lib" in v ? { libraryId: ANSWER_LIB[v.lib]?.id ?? "" } : "libId" in v ? { libraryId: v.libId, version: v.version } : { a: v.text }));
}
/** Item 10: why the signed-in person cannot mark (or, with `unmark`, unmark) this questionnaire's questions as mandatory (null = may). Shared
 *  with the screen; the service and the server decide. */
export function mandatoryBlock(q: any, unmark = false): string | null {
  const role = roleReason(unmark ? "unmarking a mandatory question" : "marking a question mandatory", "admin", "owner", "employee"); if (role) return role;
  if (q?.status === "Complete") return unmark ? UNMARK_SENT : "This questionnaire has already been sent.";
  if (API_ON ? !!q?.pendingSend : stillPending(q?.pendingSend)) return "This questionnaire is awaiting review and cannot be edited.";
  return null;
}
/** Item 10: marks a drafted question mandatory (it then needs a real answer; N/A is not enough) or unmarks it. The roles that work on
 *  questionnaires (no one edits the questions themselves); never while the review is pending, never once sent (unmarking a sent questionnaire's
 *  question is refused). The person becomes an editor, so they never review the send. Audited, naming the question (the server does the same:
 *  POST ws/questionnaires/:id/questions/:n/mandatory). */
export function setMandatory(i: number, n: number, on: boolean) {
  return viaApi(() => {
    work(on ? "marking a question mandatory" : "unmarking a mandatory question");
    const q = DATA.questionnaires[i]; if (!q || !qVisible(q)) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError(on ? "This questionnaire has already been sent." : UNMARK_SENT);
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is awaiting review and cannot be edited.");
    const x = (answersOf(q) ?? []).find((y) => y.n === n); if (!x) throw new SodError("Question not found.");
    if (!!x.mandatory === on) throw new SodError(on ? `Question ${n} is already mandatory.` : `Question ${n} is not mandatory.`);
    if (on) x.mandatory = true; else delete x.mandatory;
    const me = getActor().name; q.editors = Array.from(new Set([...(q.editors || []), me])); recount(q);
    wsLog(on ? "questionnaire.mandatory.marked" : "questionnaire.mandatory.unmarked", `${q.name} Q${n}: "${String(x.q).slice(0, 120)}" ${on ? "marked mandatory" : "no longer mandatory"} by ${me}`, "Vendor");
    return { n, mandatory: on };
  }, () => wsPost<{ n: number; mandatory: boolean }>(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/questions/${n}/mandatory`, { mandatory: on }));
}
/** Phase 4f (review section 6.4): an admin or owner gives a questionnaire to members (the list is replaced). In production a Member then sees
 *  only the questionnaires they wrote, edited or were given; the server checks each member and records the change. `was`:
 *  the member ids the person started from; when somebody changed the list meanwhile the change is refused and the records are read again. */
export function assignQuestionnaire(i: number, people: Assignee[], was?: string[]) {
  return viaApi<{ qid: string; assignees: string[] }>(() => {
    assertRole("assigning questionnaires", "admin", "owner");
    const q = DATA.questionnaires[i]; if (!q) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (people.length > QUESTIONNAIRE_ASSIGNEES_MAX) throw new SodError(ASSIGNEES_TOO_MANY);
    if (assigneesStale(q.assignees, was)) throw new SodError(STALE_COPY);
    const had = ((q.assignees ?? []) as Assignee[]).map((x) => x.name);
    q.assignees = people.map((x) => ({ id: x.id, name: x.name })); const names = people.map((x) => x.name);
    wsLog("questionnaire.assigned", `${q.name} to ${q.assignees.length ? names.join(", ") : "nobody"}`, "Vendor");
    tellDemo(names.filter((n) => !had.includes(n)), "questionnaires", "/ws/questionnaires", questionnaireGivenText(getActor().name, q.name, /\d/.test(String(q.due)) ? q.due : ""));
    return { qid: qid(q), assignees: names };
  }, () => wsPost<{ qid: string; assignees: string[] }>(`/ws/questionnaires/${encodeURIComponent(DATA.questionnaires[i]?.qid ?? "")}/assign`, { ids: people.map((x) => x.id), was }).catch(readAgain));
}
/** Source "Mark complete" (sent to the customer). Now: submit for review. A reviewer other than the author/editors approves the send. */
export function requestSend(i: number) {
  return viaApi<{ name: string; prog: string }>(() => {
    work("submitting a questionnaire for review");
    const q = DATA.questionnaires[i]; if (!q || !qVisible(q)) throw new SodError("Questionnaire not found.");
    if (q.status === "Complete") throw new SodError("This questionnaire has already been sent.");
    if (stillPending(q.pendingSend)) throw new SodError("This questionnaire is already awaiting review.");
    const why = sendBlock(q); if (why) throw new SodError(why); // item 10: no override for any role
    assertDeciders(["admin", "owner"], qContributors(q), NO_SEND_REVIEWER);
    const me = getActor().name; q.editors = Array.from(new Set([...(q.editors || []), me]));
    // GAP-051: the request carries the content the reviewer reads; the approval sends that content or nothing
    const ap = requestApproval({ kind: "q.send", title: `Send questionnaire "${clampText(q.name, 100)}" externally (${q.prog})`, subject: q.name, payload: { qid: qid(q), content: answersContent(answersOf(q) ?? []) }, needs: 1, approverRoles: ["admin", "owner"], forbid: qContributors(q) });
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
/** The answers this page changed, each with the revision it saw (lib/answerRevisions.ts); a newer one on the server is kept (409). */
export interface AnswerChange { i: number; a: string; rev: number }
/** How many required questions still need an answer, and each answer's revision after the save. */
export interface AnswersSaved { missing: number; revs: number[] }
export const saveAssigned = (id: string, changes: AnswerChange[]) => wsPost<AnswersSaved>(`/ws/vendor-questionnaires/${encodeURIComponent(id)}/answers`, { changes });
export const submitAssigned = (id: string, changes: AnswerChange[]) => wsPost<AnswersSaved>(`/ws/vendor-questionnaires/${encodeURIComponent(id)}/submit`, { changes });
