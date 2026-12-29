/* Server-only. Questionnaires on the server (production programme group 4; inventory group 4, section 3): security questionnaires customers
   send us, the answer library and the knowledge base. Admins, owners and employees work on them; sending one externally needs a reviewer who
   is an admin or owner and neither its author nor anyone who worked on it (four-eyes `q.send`); verifying a library answer approves its
   content, so it is done by an admin or owner who did not write or edit it. Deliberate differences from the demonstration,
   decided for production: a questionnaire is Complete (sent) only through the review, never by answering; it is submitted for review only
   when every question is answered; the due date is a real date; library answers have ids and editing one makes it unverified again;
   knowledge-base documents are real files (the evidence store; type, size and content checked) viewed and downloaded through the server
   (GET files/kb/<id>/<id>/<as>, server/files/). A member
   with the Vendor role sees only the questionnaires sent to them (vendors.ts).
   GAP-051 (owner's decision): each answer is kept question by question with where it came from (the library answer and the version of that
   record it was copied from, or the person who wrote it), and the send reviewer reads those answers. The request for review carries a
   fingerprint of the answers (SHA-256 over question, answer and source, in order); the approval sends exactly that content and is refused if
   the answers differ from it. Answers cannot change while the review is pending or after the send. A request made before answers were kept
   (no fingerprint) is refused when someone tries to approve it: it is rejected and submitted again (deny by default). A questionnaire
   answered before this release has no stored answers, so its progress starts again from the first question.
   Send gate (owner decision of 2026-12-06, item 10; lib/questionnaireGate.ts, the same in the demonstration build): it is submitted for
   review, and the review sends it, only when every question is answered or marked N/A with a note, and every question marked mandatory
   has a real answer (N/A is not enough). No role overrides it. N/A without a note can be saved (people work in steps) but counts as
   missing. The people who work on questionnaires mark a drafted question mandatory or unmark it (audited, naming the question; they
   become editors, so they never review the send), never while the review is pending, and a sent questionnaire's questions are never
   unmarked. A questionnaire already sent is not changed; one still in progress meets the gate at its next submission.
   BP-036 (lib/answerLibrary.ts, shared with the demonstration): drafting needs the customer's own questions. Only the library answer to the
   same question is filled in; a similar question's answer is a suggestion a person accepts; without either the answer stays empty. An answer
   copied from the library counts for the send only while that library answer is verified and unchanged, checked at submission and again at the
   approval, unless a person saved the text as their own. A questionnaire from before this rule keeps its drafts; the ones made without the
   customer's question do not count until the questions are added (POST .../questions), and a draft from a similar question until it is
   accepted. Nothing stored is rewritten by reading it. Adding questions never lowers the total unless the request names a lower one; the
   audit entry then says from what to what, and how many drafts went.
   BP-039 (owner decision 2026-12-25): each library answer has a visibility, internal unless a second admin or owner approved making it public
   (four-eyes `q.publish`, never the person who asked, wrote or edited it; one request may name several answers). The approval binds to the
   wording: a changed one is internal until published again, and an unverified one is not shown. Making it internal is immediate, by one admin
   or owner. Answers verified before this rule have no visibility and count as internal until someone decides. */
import { questionnaireGivenText } from "@/lib/workItems";
import { NO_SEND_REVIEWER } from "@/lib/requestPath";
import { createHash } from "node:crypto";
import { answerShown, answerBlock, draftFor, isPublicAnswer, LIBRARY_CHANGED, librarySource, needQuestions, PUBLISH_CHANGED, PUBLISH_MAX, PUBLISH_PENDING, publishBlock, questionsBlock, questionsOf, questionsPlan, withQuestions,
  type AnswerVisibility, type LibraryRef, type LibrarySource, type StoredSuggestion, type Suggestion } from "@/lib/answerLibrary";
import { ASSIGNEES_TOO_MANY, QUESTIONNAIRE_ASSIGNEES_MAX, STALE_COPY, answerVerifyBlock, answerVisibilityBlock, assigneesStale, isoDayOf, questionnaireAssignBlock, questionnaireAssigneeOnly, questionnaireWorkBlock, vendorAnswerBlock, recordTitleBlock } from "@/lib/rulesWs";
import { gateMessage, MANDATORY_NA, NA_NOTE_MAX, questionnaireGate, UNMARK_SENT } from "@/lib/questionnaireGate";
import type { Deps } from "../types";
import { approvalsView, approversAmong, approversFor, assertApprovers, noApproverText, invalid, membersOf, missing, namesOf, ok, refuse, str, sweepApprovals, txt, wsRoute, type Member, type WsHelpers } from "./common";
import { acceptUpload, uploadLimitMb, type ScanRecord } from "../upload";
import { uploadLimitBytes } from "@/lib/uploadPolicy";
import { pendingOf, registerFourEyes } from "./foureyes";
import { WsConflict, WsRefused, type Actor, type Rec, type WsTx } from "./store";
import { fileCan } from "@/lib/fileAccess";
import type { FileSurfaceDef } from "../files/routes";
import type { VendorQuestionnaire } from "./vendors";
import { idList } from "../vendorportal";

/** GAP-051: where an answer came from: a library answer (its id, the version of the library record copied and whether it was verified then),
 *  typed by a person, or nothing found yet. */
export type QSource = LibrarySource | { kind: "written"; by: string; byId: string } | { kind: "none" };
export interface QAnswer { n: number; q: string; a: string; source: QSource; at: number;
  /** Marked not applicable (the answer is then empty); `note` says why. Owner decision of 2026-12-06 (item 10). */ na?: boolean; note?: string;
  /** The question needs a real answer: N/A does not count for it. */ mandatory?: boolean;
  /** BP-036: an answer offered but not used; a person accepts it. */ suggest?: StoredSuggestion }
export interface Questionnaire { qid: string; name: string; total: number; answered: number; status: "Not started" | "In progress" | "Complete"; dueDate: string; author: string; authorId: string; editors: { id: string; name: string }[]; sentBy?: string; reviewedBy?: string;
  /** The customer's own questions, in order, given at import or added later; nothing is drafted for a question that is not known. */ questions?: string[];
  /** GAP-051: the answers, question by question (absent on questionnaires created before this release). */ answers?: QAnswer[];
  /** The fingerprint of the answers that were approved and sent. */ sentHash?: string;
  /** Phase 4f (review section 6.4): the members an admin or owner gave it to. A Member works only on the questionnaires they wrote, edited or
   *  were given; admins and owners see them all. */ assignees?: { id: string; name: string }[] }
export interface Answer { id: string; q: string; a: string; verified: boolean; uses: number; author: string; authorId: string; editedBy?: string; editedById?: string; editorIds?: string[]; verifiedBy?: string; verifiedById?: string;
  /** BP-039 (lib/answerLibrary.ts answerShown): missing on an answer from before it, which counts as internal. */ visibility?: AnswerVisibility;
  /** The wording that was approved for the public page, and by whom. */ published?: { q: string; a: string; by: string; at: string } }
export interface KbDoc { id: string; name: string; type: string; size: number; path: string; by: string; at: string; /** WS5 */ sha256?: string; scan?: ScanRecord }
export const Q_KINDS = ["q.send", "q.publish"];
const SEND = { kind: "q.send", approverRoles: ["admin", "owner"] };
const sourceTag = (x: QSource) => (x.kind === "library" ? `library:${x.id}@${x.version}` : x.kind === "written" ? `written:${x.byId}` : "none");
/** GAP-051: the fingerprint the review binds to: every answer's number, question, text and source, in order, and an N/A with its note
 *  (only for N/A answers, so the fingerprint of an answer set without N/A is the one it had before N/A existed). */
export const answersHash = (list: QAnswer[]) => createHash("sha256").update(JSON.stringify(list.map((x) => (x.na ? [x.n, x.q, x.a, sourceTag(x.source), "N/A", x.note ?? ""] : [x.n, x.q, x.a, sourceTag(x.source)])))).digest("hex");
/** The answers kept for a questionnaire (a questionnaire not yet sent from before this release has none: its progress starts again). */
const answersOf = (q: Questionnaire): QAnswer[] => { if (!Array.isArray(q.answers)) { q.answers = []; if (q.status !== "Complete") { q.answered = 0; if (q.status === "In progress") q.status = "Not started"; } } return q.answers; };
const countAnswered = (q: Questionnaire) => { q.answered = answersOf(q).filter((x) => !x.na && x.a.trim()).length; };
/** BP-036: library answers by id, as they are now. */
type Lib = ReadonlyMap<string, LibraryRef>;
const refOf = (r: Rec<Answer>): LibraryRef => ({ id: r.id, version: r.version, q: r.data.q, a: r.data.a, verified: r.data.verified });
/** The whole library, for drafting. */
const library = async (t: WsTx) => (await t.list<Answer>("answer")).map(refOf);
const libMap = (rs: Rec<Answer>[]): Lib => new Map(rs.map((r) => [r.id, refOf(r)]));
/** The library answers this questionnaire's answers were copied from. */
const libOf = async (t: WsTx, q: Questionnaire): Promise<Lib> => libMap(await t.getMany<Answer>("answer", answersOf(q).flatMap((x) => (x.source.kind === "library" ? [x.source.id] : []))));
const knownOf = (q: Questionnaire) => q.questions?.length ?? 0;
/** The answers with why each does not count yet (BP-036); one already sent is not checked again. */
const entriesOf = (q: Questionnaire, lib: Lib) => answersOf(q).map((x) => ({ ...x, block: q.status === "Complete" ? null : answerBlock(x, knownOf(q), (id) => lib.get(id)) }));
/** The send gate over the answers kept (item 10): what still needs an answer, and why. */
const gateOf = (q: Questionnaire, lib: Lib) => questionnaireGate(entriesOf(q, lib), q.total);
const fmt = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : iso || "TBD");
/** `prog` counts the questions that count for the send: answered, or N/A with a note (not mandatory). A questionnaire sent before answers
 *  were kept has none: its count is the one it was sent with. */
const progOf = (q: Questionnaire, lib: Lib) => `${q.status === "Complete" && !answersOf(q).length ? q.answered : q.total - gateOf(q, lib).missing} / ${q.total}`;
/** One answer as the screens show it: why it does not count yet, whether its library answer is verified now, and a suggestion with its text. */
const answerRow = (q: Questionnaire, x: QAnswer & { block: ReturnType<typeof answerBlock> }, lib: Lib) => {
  const { suggest, block, source, ...rest } = x; let src: QSource = source; let offer: Suggestion | undefined;
  if (source.kind === "library") { const { q: _q, ...s } = source; void _q; src = { ...s, verified: q.status === "Complete" ? s.verified : !!lib.get(s.id)?.verified }; }
  if (suggest?.kind === "library") { const l = lib.get(suggest.id); if (l) offer = { kind: "library", ...l }; } else offer = suggest;
  return { ...rest, source: src, ...(block ? { block } : {}), ...(offer ? { suggest: offer } : {}) };
};
export const qView = ({ questions, ...q }: Questionnaire, pending: { id: string; payload: Record<string, unknown> }[], lib: Lib) => (answersOf(q), {
  ...q, answers: entriesOf({ ...q, questions }, lib).map((x) => answerRow(q, x, lib)), questionsKnown: questions?.length ?? 0, prog: progOf({ ...q, questions }, lib), due: q.status === "Complete" ? "Submitted" : fmt(q.dueDate), editors: q.editors.map((e) => e.name),
  pendingSend: pending.find((a) => a.payload.qid === q.qid)?.id,
});
async function load(t: WsTx, id: string): Promise<Rec<Questionnaire>> { return (await t.get<Questionnaire>("questionnaire", str(id, 20))) ?? missing("Questionnaire"); }
/** Phase 4f: whether this person may see and work on the questionnaire (a Member: only their own, edited or assigned ones). */
export const questionnaireVisible = (q: Questionnaire, a: { id: string; role: string }) =>
  !questionnaireAssigneeOnly(a.role) || q.authorId === a.id || q.editors.some((e) => e.id === a.id) || (q.assignees ?? []).some((e) => e.id === a.id);
const editor = (q: Questionnaire, a: Actor) => { if (!q.editors.some((e) => e.id === a.id)) q.editors.push({ id: a.id, name: a.name }); };

registerFourEyes("q.send", { mod: "questionnaires", apply: async (_d, t, a, by) => {
  const rec = await load(t, String(a.payload.qid)); const q = rec.data;
  if (q.status === "Complete") invalid("This questionnaire has already been sent.");
  // GAP-051: the approval sends the content the reviewer read, nothing else (a request from before answers were kept carries no fingerprint)
  const hash = typeof a.payload.hash === "string" ? a.payload.hash : "";
  if (!hash) throw new WsRefused("This request was made before answers were kept question by question, so there is nothing to approve. Reject it; the author submits it for review again.", 409);
  const list = answersOf(q);
  if (answersHash(list) !== hash) throw new WsRefused("The answers changed after this review was requested. Reject it; the author submits it for review again.", 409);
  const why = gateMessage(gateOf(q, await libOf(t, q))); // BP-036: its library answers as they are now; item 10: the gate again at the send, deny by default
  if (why) throw new WsRefused(`${why}. Reject this request.`, 409);
  q.status = "Complete"; q.sentBy = a.requestedByName; q.reviewedBy = by; q.sentHash = hash; await t.update("questionnaire", rec.id, q, rec.version);
  const naSent = list.filter((x) => x.na).length;
  await t.audit("questionnaire.completed", `${q.name} (sent externally; ${list.length} answers${naSent ? ` (${naSent} N/A with a note)` : ""}, content ${hash.slice(0, 12)}; author ${q.author}; reviewed by ${by})`, "Vendor");
} });

/** BP-039: the wording a request to make an answer public names, so the approval publishes exactly what was asked for. */
const wordingHash = (x: { q: string; a: string }) => createHash("sha256").update(JSON.stringify([x.q, x.a])).digest("hex");
registerFourEyes("q.publish", { mod: "questionnaires", apply: async (_d, t, a, by) => {
  const asked = (Array.isArray(a.payload.answers) ? a.payload.answers : []) as { id: string; hash: string }[];
  const recs = new Map((await t.getMany<Answer>("answer", asked.map((x) => x.id))).map((r) => [r.id, r]));
  const good = asked.flatMap((x) => { const r = recs.get(x.id); return r?.data.verified && wordingHash(r.data) === x.hash ? [r] : []; });
  if (!asked.length || good.length !== asked.length) throw new WsRefused(PUBLISH_CHANGED(asked.length - good.length || 1), 409);
  for (const r of good) {
    const x = r.data; x.visibility = "public"; x.published = { q: x.q, a: x.a, by, at: isoDayOf(t.now) }; await t.update("answer", r.id, x, r.version);
    await t.audit("answer.published", `${r.id} ${x.q.slice(0, 80)} → Public (approved by ${by}; requested by ${a.requestedByName})`, "Vendor");
  }
} });
/** The open request to make this answer public, if any. */
const publishing = (pending: { id: string; kind: string; payload: Record<string, unknown> }[], id: string) =>
  pending.find((a) => a.kind === "q.publish" && Array.isArray(a.payload.answers) && a.payload.answers.some((x: { id?: unknown }) => x?.id === id))?.id;
/** A library answer as the screens show it: who may see it now, without the stored copy of the approved wording. */
const answerView = ({ published: _p, visibility: _v, ...x }: Answer, shown: ReturnType<typeof answerShown>, pendingPublish?: string) => (void _p, void _v, { ...x, shown, ...(pendingPublish ? { pendingPublish } : {}) });

export function questionnaireRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const work = (fn: (d: Deps, t: WsTx, rec: Rec<Questionnaire>, b: Record<string, unknown>, path: string[], approvers: Member[]) => Promise<unknown>, asks?: typeof SEND) => wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(questionnaireWorkBlock(c.actor.role));
    const approvers = asks ? await approversFor(d, c.actor, "questionnaires", asks) : []; // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepApprovals(t, Q_KINDS); const rec = await load(t, r.path[2]);
      if (!questionnaireVisible(rec.data, c.actor)) missing("Questionnaire"); // phase 4f: deny by default, the same answer as a missing one
      return ok(await fn(d, t, rec, r.body, r.path, approvers));
    });
  });

  const data = wsRoute(h, "questionnaires", async (d, _r, c) => {
    const names = namesOf(questionnaireWorkBlock(c.actor.role) ? [] : await membersOf(d, c.actor)); // before the unit of work (connGuard.ts)
    return ok(await tx(d, c, async (t) => {
    // GAP-057: only a member whose role is still Vendor reads what was sent to them (a former contact moved to Member sees none of it)
    const assigned = vendorAnswerBlock(c.actor.role) ? [] : (await t.list<VendorQuestionnaire>("vendor-questionnaire")).map((x) => x.data).filter((x) => x.contactId === c.actor.id && x.status !== "Cancelled").reverse(); // GAP-047: a cancelled one is no longer theirs to answer
    // GAP-056 (owner's decision): a vendor contact opening the questionnaires sent to them is recorded (which ones, never the answers)
    if (assigned.length) await t.audit("vendor.questionnaire.viewed", `${idList(assigned.map((x) => `${x.vendor} (${x.id})`))} by ${c.actor.name}`, "Vendor", false,
      { record: assigned.length === 1 ? { kind: "vendor-questionnaire", id: assigned[0].id } : null });
    if (questionnaireWorkBlock(c.actor.role)) return { questionnaires: [], answers: [], docs: [], approvals: [], assigned, filesConfigured: false }; // the Vendor role: only what was sent to them
    await sweepApprovals(t, Q_KINDS);
    const pending = await pendingOf(t, Q_KINDS); const answers = await t.list<Answer>("answer"); const lib = libMap(answers);
    return {
      questionnaires: (await t.list<Questionnaire>("questionnaire")).filter((x) => questionnaireVisible(x.data, c.actor)).map((x) => qView(x.data, pending, lib)).reverse(),
      answers: answers.map((x) => answerView(x.data, answerShown(x.data), publishing(pending, x.id))).reverse(),
      // file locations stay on the server; WS2: what the viewer offers on each document (a hint; GET files/kb/... decides)
      docs: (await t.list<KbDoc>("kb-doc")).map(({ data: { path: _p, ...x } }) => (void _p, { ...x, can: fileCan("kb", c.actor.role) })).reverse(),
      approvals: await approvalsView(t, Q_KINDS, names), assigned, filesConfigured: d.files.configured, uploadMax: uploadLimitBytes(await uploadLimitMb(t)),
    };
    }));
  });
  const create = wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(questionnaireWorkBlock(c.actor.role));
    const name = txt(r.body.name, 160); if (!name) invalid("Name is required."); { const bad = recordTitleBlock("Questionnaire name", name); if (bad) invalid(bad); }
    const total = Math.trunc(Number(r.body.total)); if (!Number.isFinite(total) || total < 1 || total > 100000) invalid("Enter the number of questions (1 to 100,000).");
    const due = txt(r.body.due, 10); if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due + "T00:00:00Z")))) invalid("Enter a valid due date.");
    const questions = questionsOf(r.body.questions); { const bad = questionsBlock(questions); if (bad) invalid(bad); } // BP-036: refused, never cut
    if (questions.length > total) invalid(`You gave ${questions.length} questions for a questionnaire of ${total}.`);
    return tx(d, c, async (t) => {
      const qid = `Q-${await t.next("questionnaire", 0)}`;
      await t.insert("questionnaire", qid, { qid, name, total, answered: 0, status: "Not started", dueDate: due, author: c.actor.name, authorId: c.actor.id, editors: [], answers: [], ...(questions.length ? { questions } : {}) } satisfies Questionnaire);
      await t.audit("questionnaire.imported", `${name} (${total} questions)`, "Vendor");
      return ok({ name, qid });
    });
  });
  const editable = async (t: WsTx, q: Questionnaire) => {
    if (q.status === "Complete") invalid("This questionnaire has already been sent.");
    if ((await pendingOf(t, Q_KINDS)).some((a) => a.payload.qid === q.qid)) invalid("This questionnaire is awaiting review and cannot be edited.");
  };
  /** "Answer next 10": drafts the next ten of the customer's questions and keeps each answer with its source (GAP-051). BP-036: a question gets
   *  the library answer to the same question; a similar one is only suggested; otherwise it has none and is written by hand. Refused where the
   *  customer's question is not known. Never Complete here: sending needs the review. */
  const advance = work(async (_d, t, rec) => {
    const q = rec.data; await editable(t, q);
    const list = answersOf(q); const known = knownOf(q); const have = new Set(list.map((x) => x.n));
    if (list.some((x) => x.n > known) || (known < q.total && have.size >= known)) invalid(needQuestions(known, q.total));
    if (have.size >= q.total) invalid("Every question has a draft. Change any answer that needs it, then submit it for review.");
    const lib = await library(t);
    const from = list.length + 1; const to = Math.min(known, list.length + 10);
    for (let n = from; n <= to; n++) { const asked = q.questions![n - 1]; list.push({ n, q: asked, ...draftFor(asked, lib), at: t.now }); }
    countAnswered(q); q.status = "In progress"; editor(q, t.actor);
    await t.update("questionnaire", rec.id, q, rec.version);
    await t.audit("questionnaire.updated", `${q.name}: ${list.length} of ${q.total} drafted, ${q.answered} answered`, "Vendor");
    return { a: q.answered, b: q.total };
  });
  /** BP-036: adds the customer's questions a questionnaire does not have yet (imported without them, or a longer list given in parts), in
   *  order after the ones it has. What was drafted while a question was not known is drafted again for the real question; what a person wrote
   *  stays as a suggestion they can accept. `total`: the number of questions in all, when it is not the one the questionnaire has (it grows by
   *  itself to hold the list); without questions it only corrects the total. */
  const addQuestions = work(async (_d, t, rec, b) => {
    const q = rec.data; await editable(t, q);
    const known = q.questions ?? []; const given = questionsOf(b.questions);
    const bad = questionsBlock(given, known); if (bad) invalid(bad);
    const plan = questionsPlan(answersOf(q), known.length, given.length, q.total, b.total === undefined ? undefined : Math.trunc(Number(b.total)));
    if (plan.refuse) invalid(plan.refuse); const { all, total, change } = plan;
    q.answers = withQuestions(answersOf(q), known.length, given, total, await library(t));
    q.questions = [...known, ...given]; q.total = total; countAnswered(q); editor(q, t.actor);
    await t.update("questionnaire", rec.id, q, rec.version);
    if (given.length) await t.audit("questionnaire.questions.added", `${q.name}: questions ${known.length + 1} to ${all} of ${total} added by ${t.actor.name}${change ? `; ${change}` : ""}`, "Vendor");
    else await t.audit("questionnaire.total.changed", `${q.name}: ${change} by ${t.actor.name}`, "Vendor");
    return { added: given.length, total };
  });
  /** GAP-051: one answer, typed (source: written by this person) or taken from a library answer (source: that answer and its version).
   *  Item 10: or marked N/A (`na: true`) with a note saying why; the answer is then empty and the source is this person. N/A without a
   *  note is saved but counts as missing; a mandatory question cannot be marked N/A. */
  const answer = work(async (_d, t, rec, b, path) => {
    const q = rec.data; await editable(t, q);
    const list = answersOf(q); const n = Math.trunc(Number(str(path[4], 6))); const x = list.find((y) => y.n === n); if (!x) missing("Answer");
    if (n > knownOf(q)) invalid(needQuestions(knownOf(q), q.total)); // BP-036: an answer needs its question
    const libId = str(b.libraryId, 20); const na = b.na === true; let note = "";
    if (na) {
      if (x!.mandatory) invalid(MANDATORY_NA(n));
      note = txt(b.note, NA_NOTE_MAX);
      x!.a = ""; x!.na = true; if (note) x!.note = note; else delete x!.note; x!.source = { kind: "written", by: t.actor.name, byId: t.actor.id };
    } else if (libId) {
      const l = (await t.get<Answer>("answer", libId)) ?? missing("Library answer");
      if (b.version !== undefined && Number(b.version) !== l.version) throw new WsRefused(LIBRARY_CHANGED, 409); // accepted as it was read
      x!.a = l.data.a; x!.source = librarySource(refOf(l)); delete x!.na; delete x!.note;
    } else {
      const a = txt(b.a, 4000); if (!a) invalid("Write the answer, or choose one from the library.");
      x!.a = a; x!.source = { kind: "written", by: t.actor.name, byId: t.actor.id }; delete x!.na; delete x!.note;
    }
    delete x!.suggest; x!.at = t.now; countAnswered(q); editor(q, t.actor);
    await t.update("questionnaire", rec.id, q, rec.version);
    await t.audit("questionnaire.answer.changed", `${q.name} Q${n}: ${na ? `marked N/A by ${t.actor.name} (${note ? "with a note" : "no note yet"})` : x!.source.kind === "library" ? `from library answer ${libId} (version ${(x!.source as { version: number }).version})` : `written by ${t.actor.name}`}`, "Vendor");
    return { n, answered: q.answered, total: q.total };
  });
  /** Item 10: marks a drafted question mandatory (it then needs a real answer; N/A is not enough) or unmarks it. The people who work on
   *  questionnaires do it (no one edits the questions themselves); they become editors, so they never review the send. Refused while the
   *  review is pending and once the questionnaire is sent (unmarking a sent questionnaire's question is never allowed). Audited, naming
   *  the question. */
  const mandatory = work(async (_d, t, rec, b, path) => {
    const q = rec.data; const on = b.mandatory;
    if (typeof on !== "boolean") invalid("Say whether the question is mandatory.");
    if (q.status === "Complete") invalid(on ? "This questionnaire has already been sent." : UNMARK_SENT);
    await editable(t, q);
    const n = Math.trunc(Number(str(path[4], 6))); const x = answersOf(q).find((y) => y.n === n); if (!x) missing("Question");
    if (!!x!.mandatory === on) invalid(on ? `Question ${n} is already mandatory.` : `Question ${n} is not mandatory.`);
    if (on) x!.mandatory = true; else delete x!.mandatory;
    editor(q, t.actor);
    await t.update("questionnaire", rec.id, q, rec.version);
    await t.audit(on ? "questionnaire.mandatory.marked" : "questionnaire.mandatory.unmarked", `${q.name} Q${n}: "${x!.q.slice(0, 120)}" ${on ? "marked mandatory" : "no longer mandatory"} by ${t.actor.name}`, "Vendor");
    return { n, mandatory: on };
  });
  const send = work(async (_d, t, rec, _b, _p, approvers) => {
    const q = rec.data;
    if (q.status === "Complete") invalid("This questionnaire has already been sent.");
    if ((await pendingOf(t, Q_KINDS)).some((a) => a.payload.qid === q.qid)) invalid("This questionnaire is already awaiting review.");
    const list = answersOf(q); countAnswered(q);
    const g = gateOf(q, await libOf(t, q)); const why = gateMessage(g); if (why) invalid(why); // item 10: no override for any role
    const hash = answersHash(list); // GAP-051: the review approves this content
    const na = g.naNoted ? `, ${g.naNoted} N/A with a note` : "";
    editor(q, t.actor);
    assertApprovers(t.actor, approvers, { ...SEND, forbid: [q.authorId, ...q.editors.map((e) => e.id)], needs: 1, none: NO_SEND_REVIEWER });
    await t.update("questionnaire", rec.id, q, rec.version);
    await t.request({ kind: "q.send", title: `Send questionnaire "${q.name.slice(0, 100)}" externally (${q.answered} answers${na}, content ${hash.slice(0, 12)})`, subject: q.qid, payload: { qid: q.qid, hash, answers: list.length }, needs: 1,
      approverRoles: ["admin", "owner"], forbid: [q.authorId, ...q.editors.map((e) => e.id)], ttlMs: 24 * 3600_000 });
    await t.audit("questionnaire.send_requested", `${q.name} (${q.answered} / ${q.total}${na}; content ${hash.slice(0, 12)})`, "Vendor", false, { record: { kind: "questionnaire", id: q.qid } });
    return { name: q.name, prog: `${q.total - g.missing} / ${q.total}` };
  }, SEND);
  const addAnswer = wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(questionnaireWorkBlock(c.actor.role));
    const q = txt(r.body.q, 300); const a = txt(r.body.a, 2000); if (!q || !a) invalid("Question and answer are required.");
    return tx(d, c, async (t) => {
      const id = `AL-${await t.next("answer", 0)}`;
      await t.insert("answer", id, { id, q, a, verified: false, uses: 0, author: c.actor.name, authorId: c.actor.id, visibility: "internal" } satisfies Answer);
      await t.audit("answer.added", q.slice(0, 40), "Vendor");
      return ok({ q, id });
    });
  });
  const editAnswer = wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(questionnaireWorkBlock(c.actor.role));
    const q = txt(r.body.q, 300); const a = txt(r.body.a, 2000); if (!q || !a) invalid("Question and answer are required.");
    return tx(d, c, async (t) => {
      const rec = (await t.get<Answer>("answer", str(r.path[2], 20))) ?? missing("Answer"); const x = rec.data;
      const was = x.verified, wasPublic = isPublicAnswer(x); x.q = q; x.a = a; x.verified = false; x.editedBy = c.actor.name; x.editedById = c.actor.id; x.editorIds = [...new Set([...(x.editorIds ?? []), c.actor.id])]; delete x.verifiedBy; delete x.verifiedById;
      await t.update("answer", rec.id, x, rec.version);
      await t.audit("answer.edited", `${q.slice(0, 40)}${wasPublic ? ` (off the public page until verified again${answerShown(x) === "republish" ? " and published again" : ""})` : was ? " (unverified until verified again)" : ""}`, "Vendor");
      return ok(answerView(x, answerShown(x)));
    });
  });
  const verify = wsRoute(h, "questionnaires", async (d, r, c) => tx(d, c, async (t) => {
    const rec = (await t.get<Answer>("answer", str(r.path[2], 20))) ?? missing("Answer"); const x = rec.data;
    refuse(answerVerifyBlock(c.actor.role, x.authorId === c.actor.id || (x.editorIds ?? [x.editedById]).includes(c.actor.id))); // everyone who ever edited it
    if (x.verified) invalid("This answer is already verified.");
    x.verified = true; x.verifiedBy = c.actor.name; x.verifiedById = c.actor.id; await t.update("answer", rec.id, x, rec.version);
    await t.audit("answer.verified", `${x.q.slice(0, 40)} (author ${x.author}${isPublicAnswer(x) ? "; public again, as approved before" : ""})`, "Vendor");
    return ok(answerView(x, answerShown(x)));
  }));
  /** BP-039: who may see library answers, one or several at once. "public": a request a second admin or owner approves (never whoever wrote or
   *  edited one of them); each must be verified. "internal": immediate, by one person; it also settles the answers verified before answers had
   *  a visibility. */
  const visibility = wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(answerVisibilityBlock(c.actor.role));
    const to = r.body.visibility; if (to !== "public" && to !== "internal") invalid("Choose internal or public.");
    const ids = [...new Set((Array.isArray(r.body.ids) ? r.body.ids : []).map((x) => str(x, 20)).filter(Boolean))];
    if (!ids.length) invalid("Choose at least one answer."); if (ids.length > PUBLISH_MAX) invalid(`Choose at most ${PUBLISH_MAX} answers at once.`);
    const rows = to === "public" ? await d.dir.members(c.actor.tenantId, c.actor.id, "Active") : []; // before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepApprovals(t, Q_KINDS);
      const recs = await t.getMany<Answer>("answer", ids); if (recs.length !== ids.length) missing("Answer");
      const pending = await pendingOf(t, Q_KINDS); const one = recs.length === 1;
      if (to === "internal") {
        if (recs.some((x) => publishing(pending, x.id))) invalid(PUBLISH_PENDING);
        const change = recs.filter((x) => x.data.visibility !== "internal"); if (!change.length) invalid(one ? "This answer is already internal." : "These answers are already internal.");
        for (const x of change) {
          const was = x.data.visibility; x.data.visibility = "internal"; delete x.data.published; await t.update("answer", x.id, x.data, x.version);
          await t.audit(was ? "answer.made_internal" : "answer.kept_internal", `${x.id} ${x.data.q.slice(0, 80)} → Internal`, "Vendor");
        }
        return ok({ visibility: "internal", count: change.length, pending: false });
      }
      for (const x of recs) { const why = publishBlock(x.data, !!publishing(pending, x.id)); if (why) invalid(one ? why : `"${x.data.q.slice(0, 80)}": ${why}`); }
      const forbid = [...new Set(recs.flatMap((x) => [x.data.authorId, x.data.editedById, ...(x.data.editorIds ?? [])]).filter((x): x is string => !!x))];
      const ask = { kind: "q.publish", approverRoles: ["admin", "owner"] };
      if (!approversAmong(rows, c.actor, "questionnaires", ask).some((m) => !forbid.includes(m.id)))
        invalid(noApproverText(c.actor, "q.publish", `Nobody could approve this: it needs an admin or owner other than you who did not write or edit ${one ? "this answer" : "any of these answers. Ask for fewer at once"}.`));
      await t.request({ ...ask, title: one ? `Make the library answer "${recs[0].data.q.slice(0, 100)}" public` : `Make ${recs.length} library answers public`, subject: one ? recs[0].id : "answer-library",
        payload: { answers: recs.map((x) => ({ id: x.id, hash: wordingHash(x.data) })) }, needs: 1, forbid, ttlMs: 24 * 3600_000 });
      await t.audit("answer.publication_requested", `${recs.map((x) => x.id).join(", ")}: ${recs.map((x) => x.data.q.slice(0, 40)).join("; ")}`.slice(0, 1000), "Vendor");
      return ok({ visibility: "public", count: recs.length, pending: true });
    });
  });
  /** A knowledge-base document: the file's bytes, checked and stored privately under the company. */
  const upload = wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(questionnaireWorkBlock(c.actor.role));
    if (!d.files.configured) invalid("File storage is not set up yet. Ask your administrator to configure it.");
    const f = await acceptUpload(d, c.actor, r, "kb"); // WS5: name, type, size, content, malware scan
    return tx(d, c, async (t) => {
      if ((await t.list("kb-doc")).length >= 500) invalid("The knowledge base holds at most 500 documents.");
      const id = `KB-${await t.next("kb-doc", 0)}`; const path = `${c.actor.tenantId}/KB/${crypto.randomUUID()}.${f.ext}`;
      await d.files.put(path, f.bytes, f.type);
      await t.insert("kb-doc", id, { id, name: f.name, type: f.ext.toUpperCase(), size: f.size, path, by: c.actor.name, at: isoDayOf(t.now), sha256: f.sha256, scan: f.scan } satisfies KbDoc);
      await t.audit("kb.document.uploaded", `${f.name} (${id}; malware scan: ${f.scan.status})`, "Vendor");
      return ok({ id, name: f.name });
    });
  });
  /** Phase 4f: an admin or owner gives a questionnaire to members (replacing the list). Each must be an active member who works on
   *  questionnaires, or already be on the list: someone who cannot work on them now stays until they are taken off. `was`: the member ids the
   *  person started from; when the list is no longer that one the change is refused. */
  const assign = wsRoute(h, "questionnaires", async (d, r, c) => {
    refuse(questionnaireAssignBlock(c.actor.role));
    const ids = [...new Set((Array.isArray(r.body.ids) ? r.body.ids : []).map((x) => str(x, 64)).filter(Boolean))]; if (ids.length > QUESTIONNAIRE_ASSIGNEES_MAX) invalid(ASSIGNEES_TOO_MANY);
    const members = await membersOf(d, c.actor); // before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const rec = await load(t, str(r.path[2], 20)); const q = rec.data;
      if (q.status === "Complete") invalid("This questionnaire has already been sent.");
      if (assigneesStale(q.assignees, r.body.was)) throw new WsConflict(STALE_COPY);
      const had = new Set((q.assignees ?? []).map((x) => x.id));
      q.assignees = ids.map((id) => {
        const m = members.find((x) => x.id === id); if (m && !questionnaireWorkBlock(m.role)) return { id: m.id, name: m.name };
        return q.assignees?.find((x) => x.id === id) ?? invalid(m ? "Only admins, owners and members work on questionnaires." : "Choose active members of this company.");
      });
      await t.update("questionnaire", rec.id, q, rec.version);
      await t.audit("questionnaire.assigned", `${q.name} (${q.qid}) to ${q.assignees.length ? q.assignees.map((x) => x.name).join(", ") : "nobody"}`, "Vendor");
      for (const x of q.assignees) if (!had.has(x.id) && x.id !== c.actor.id) await t.notify(x.id, questionnaireGivenText(c.actor.name, q.name, q.dueDate), `/ws/questionnaires/${encodeURIComponent(q.qid)}`);
      return ok({ qid: q.qid, assignees: q.assignees.map((x) => x.name) });
    });
  });
  return {
    "POST ws/questionnaires/:id/assign": assign,
    "GET ws/data/questionnaires": data, "POST ws/questionnaires": create, "POST ws/questionnaires/:id/advance": advance, "POST ws/questionnaires/:id/answers/:n": answer, "POST ws/questionnaires/:id/questions/:n/mandatory": mandatory,
    "POST ws/questionnaires/:id/questions": addQuestions, "POST ws/questionnaires/:id/send-for-review": send, "POST ws/answer-visibility": visibility,
    "POST ws/answer-library": addAnswer, "POST ws/answer-library/:id": editAnswer, "POST ws/answer-library/:id/verify": verify,
    "POST ws/kb-docs": upload,
  };
}

/** WS2: a knowledge-base document for the viewer or a download: the people who work on questionnaires (the role rule in lib/fileAccess.ts
 *  mirrors questionnaireWorkBlock, checked again here). A document holds one file, so its file id is the document id. */
export const kbFiles: FileSurfaceDef = {
  mod: "questionnaires",
  async find(t: WsTx, a: Actor, id: string, fileId: string) {
    refuse(questionnaireWorkBlock(a.role));
    const rec = (await t.get<KbDoc>("kb-doc", str(id, 20))) ?? missing("Document"); if (fileId !== rec.id) missing("File");
    return { surface: "kb", recordId: rec.id, recordVersion: rec.version, fileId: rec.id, name: rec.data.name, path: rec.data.path, sha256: rec.data.sha256, cat: "Vendor" };
  },
};
