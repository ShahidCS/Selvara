/* The answer library's shared rules (BP-036, BP-039). Pure, used by the server (server/ws/questionnaires.ts, server/ws/trust.ts) and the
   demonstration build (features/questionnaires, features/trust), so both decide the same way.
   - Questions: they come from the customer. A list or a question over the limit is refused with the reason, never cut.
   - Drafting: only the library answer to the same question is filled in. A similar question's answer is a suggestion a person must accept.
     Without either, the answer stays empty.
   - Sources: an answer copied from the library counts for the send only while that library answer is verified and unchanged since, unless a
     person saved the text as their own (it is then written by them).
   - Visibility: verifying approves the content only. An answer is internal until a second admin or owner approves making it public, and
     public only while it is verified and worded exactly as it was approved. */

/* ---- the customer's questions ---- */
export const QUESTION_MAX = 2000;
export const QUESTIONS_MAX = 1000;
/** All questions of one questionnaire together, in bytes of JSON (they travel in one request and one record). */
export const QUESTIONS_BYTES_MAX = 900_000;
/** The text box's own limit. A browser cuts a longer paste without a word, so it is far above what is allowed: text cut there is still too
 *  much and is refused with the reason. */
export const QUESTIONS_TEXT_MAX = 5_000_000;
/** The requests that carry them (an import, or questions added later) and the size their body may have; every other request keeps the usual limit. */
export const QUESTIONS_BODY_MAX = 1024 * 1024;
export const isQuestionsWrite = (method: string | undefined, path: readonly string[]) => method === "POST" && path[0] === "ws" && path[1] === "questionnaires" && (path.length === 2 || (path.length === 4 && path[3] === "questions"));
/** The questions in a list or a pasted text (one per line), trimmed, without the blank ones; never cut. */
export const questionsOf = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\r?\n/) : []).map((x) => (typeof x === "string" || typeof x === "number" ? String(x).trim() : "")).filter(Boolean);
const count = (n: number) => n.toLocaleString("en-US");
/** Why this list is refused, or null. `known`: the questions the questionnaire already has. */
export function questionsBlock(list: readonly string[], known: readonly string[] = []): string | null {
  if (list.length > QUESTIONS_MAX) return `You gave ${count(list.length)} questions; one list holds at most ${count(QUESTIONS_MAX)}. Nothing was saved. Give the first ${count(QUESTIONS_MAX)}, then add the rest on the questionnaire's page.`;
  const long = list.findIndex((x) => x.length > QUESTION_MAX);
  if (long >= 0) return `Question ${count(known.length + long + 1)} has ${count(list[long].length)} characters; a question holds at most ${count(QUESTION_MAX)}. Nothing was saved. Shorten it or split it into separate questions.`;
  if (new TextEncoder().encode(JSON.stringify([...known, ...list])).length > QUESTIONS_BYTES_MAX) return "These questions are too long together for one questionnaire. Nothing was saved. Split them into two questionnaires.";
  return null;
}
/** Refused while the customer's own question is not known: nothing is drafted, answered or sent without it. */
export const needQuestions = (known: number, total: number) => (known
  ? `Questions ${known + 1} to ${total} have no text yet. Add the customer's questions first.`
  : "This questionnaire has no questions yet. Add the customer's questions first.");

/* ---- matching ---- */
/** A question as it is compared: case, spacing and punctuation do not matter; the letters, marks, digits and symbols of any script do. */
export const normQuestion = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{S}]+/gu, " ").trim();
/** A library answer as a questionnaire refers to it. */
export interface LibraryRef { id: string; version: number; q: string; a: string; verified: boolean }
/** The library's answer to `asked`: the same question (`exact`), or the closest one where one question contains the other and is at least a
 *  third of its length. A verified answer comes before an unverified one. Null when nothing matches. */
export function matchAnswer(asked: string, lib: readonly LibraryRef[]): { hit: LibraryRef; exact: boolean } | null {
  const want = normQuestion(asked); if (!want) return null;
  let best: { hit: LibraryRef; score: number } | null = null;
  for (const x of lib) {
    const have = normQuestion(x.q); if (!have) continue;
    let score = 0;
    if (have === want) score = 2;
    else if (have.includes(want) || want.includes(have)) { const r = Math.min(have.length, want.length) / Math.max(have.length, want.length); if (r >= 1 / 3) score = r; }
    if (score && (!best || score > best.score || (score === best.score && x.verified && !best.hit.verified))) best = { hit: x, score };
  }
  return best ? { hit: best.hit, exact: best.score === 2 } : null;
}

/* ---- where an answer came from ---- */
/** `q`: the library question it was copied from (missing on answers drafted before BP-036). */
export interface LibrarySource { kind: "library"; id: string; version: number; verified: boolean; q?: string }
/** An answer offered but not used: a similar library question's, or the text a person wrote before the customer's question was known. */
export type StoredSuggestion = { kind: "library"; id: string } | { kind: "written"; a: string; by: string };
/** A suggestion as the screen shows it (a library one with its text now). */
export type Suggestion = ({ kind: "library" } & LibraryRef) | { kind: "written"; a: string; by: string };
export const librarySource = (x: LibraryRef): LibrarySource => ({ kind: "library", id: x.id, version: x.version, verified: x.verified, q: x.q });
/** The draft for one question: filled in only from the same question; a similar one is suggested; else it needs an answer. */
export function draftFor(asked: string, lib: readonly LibraryRef[]): { a: string; source: LibrarySource | { kind: "none" }; suggest?: StoredSuggestion } {
  const m = matchAnswer(asked, lib);
  if (m?.exact) return { a: m.hit.a, source: librarySource(m.hit) };
  return { a: "", source: { kind: "none" }, ...(m ? { suggest: { kind: "library", id: m.hit.id } as const } : {}) };
}
/** Why an answer that is there does not count for the send: the customer's question is not known; its library answer is not verified, or
 *  changed since; or it was drafted from a similar question before those had to be accepted. */
export type AnswerBlock = "no-question" | "unverified" | "changed" | "unconfirmed";
type Entry = { n: number; q: string; a: string; na?: boolean; source?: { kind: string; id?: string; q?: string } | unknown };
export function answerBlock(x: Entry, known: number, lib: (id: string) => LibraryRef | undefined): AnswerBlock | null {
  if (x.n > known) return "no-question";
  const s = x.source as { kind?: string; id?: string; q?: string } | undefined;
  if (x.na || s?.kind !== "library" || !x.a.trim()) return null;
  const cur = lib(s.id ?? "");
  if (!cur || cur.a !== x.a || (s.q !== undefined && s.q !== cur.q)) return "changed";
  if (s.q === undefined && normQuestion(x.q) !== normQuestion(cur.q)) return "unconfirmed";
  return cur.verified ? null : "unverified";
}
/** Refused when a person accepts a library answer that changed after they read it. */
export const LIBRARY_CHANGED = "This library answer changed after you opened it. Read it again, then accept it.";

/** Adds the customer's questions from number `known + 1` on. A draft made while a question was not known was not an answer to it: a library
 *  draft is made again for the real question; what a person wrote (or an N/A note) stays as a suggestion they can accept; an entry whose
 *  question turns out to be the same is kept. Entries beyond `total` go (there is no such question). */
export function withQuestions<T extends Entry & { suggest?: StoredSuggestion; note?: string }>(list: readonly T[], known: number, given: readonly string[], total: number, lib: readonly LibraryRef[]): T[] {
  return list.filter((x) => x.n <= total).map((x) => {
    const q = x.n > known ? given[x.n - known - 1] : undefined; if (q === undefined) return x;
    if (normQuestion(q) === normQuestion(x.q)) return { ...x, q };
    const { na: _na, note, suggest: _s, ...rest } = x; void _na; void _s;
    const s = x.source as { kind?: string; by?: string } | undefined; const text = x.na ? (note ? `Not applicable. ${note}` : "") : x.a;
    if (s?.kind === "written" && text.trim()) return { ...rest, q, a: "", source: { kind: "none" }, suggest: { kind: "written", a: text, by: s.by ?? "" } } as unknown as T;
    return { ...rest, q, ...draftFor(q, lib) } as unknown as T;
  });
}

/** The total a form offers for a list of `count` questions: what the person typed, else never less than `atLeast` (the questionnaire's total
 *  now, or a longer list just refused). */
export const listTotal = (typed: string | null, count: number, atLeast: number): string => typed ?? String(Math.max(count, atLeast));
/** What adding `given` questions after the `known` ones does to the total. It never goes down unless `asked` says so: without it the total
 *  stays, or grows to hold the list. No questions with another total only corrects the total. `refuse`: why not. `change`: for the audit
 *  entry, with what a lower total removes. */
export function questionsPlan(list: readonly (Entry & { suggest?: StoredSuggestion })[], known: number, given: number, was: number, asked?: number) {
  const all = known + given, least = Math.max(1, all); const total = asked ?? Math.max(was, all);
  const gone = list.filter((x) => x.n > total); const written = gone.filter((x) => (x.source as { kind?: string } | undefined)?.kind === "written" || x.suggest?.kind === "written").length;
  const refuse = !given && (asked === undefined || total === was) ? "Paste the customer's questions, one per line."
    : !Number.isFinite(total) || total < least || total > 100000 ? `Enter the number of questions in all (${least} to 100,000).` : null;
  const change = total === was ? "" : `total ${was} to ${total}${gone.length ? `, ${gone.length} draft${gone.length === 1 ? "" : "s"} removed (${written} written by a person)` : ""}`;
  return { total, all, drafts: gone.length, written, refuse, change };
}
/** Said before a lower total is saved, or null. */
export const lowerTotalText = (was: number, p: { total: number; drafts: number; written: number; refuse: string | null }): string | null => (p.refuse || p.total >= was ? null
  : `This lowers the total from ${count(was)} to ${count(p.total)}${p.drafts ? ` and removes ${count(p.drafts)} draft${p.drafts === 1 ? "" : "s"}, ${count(p.written)} written by a person.` : ". No drafts are removed."}`);

/* ---- who may see a library answer (BP-039) ---- */
export type AnswerVisibility = "internal" | "public";
export interface AnswerVisible { q: string; a: string; verified: boolean;
  /** Missing on an answer from before BP-039: internal until an admin or owner decides. */ visibility?: AnswerVisibility;
  /** The wording a second admin or owner approved for the public page. */ published?: { q: string; a: string; by: string; at: string } }
/** public: visitors see it. paused: made public, not verified now. republish: made public, but the wording changed since. confirm: verified
 *  before answers had a visibility, internal until someone decides. internal: the default. */
export type AnswerShown = "public" | "paused" | "republish" | "confirm" | "internal";
export function answerShown(x: AnswerVisible): AnswerShown {
  if (x.visibility === "public" && x.published) return x.published.q !== x.q || x.published.a !== x.a ? "republish" : x.verified ? "public" : "paused";
  return x.verified && x.visibility === undefined ? "confirm" : "internal";
}
/** Whether visitors (the public FAQ and the chatbot) may read it. Deny by default. */
export const isPublicAnswer = (x: AnswerVisible): boolean => answerShown(x) === "public";
export const SHOWN_LABEL: Record<AnswerShown, string> = { public: "Public", paused: "Not shown until verified", republish: "Internal, publish again", confirm: "Internal, to confirm", internal: "Internal" };
/** The most answers one request asks to make public (its approver reads each of them). */
export const PUBLISH_MAX = 50;
/** Why this answer cannot be asked to become public, or null. */
export const publishBlock = (x: AnswerVisible, pending: boolean): string | null => (pending ? "Making this answer public is already awaiting approval."
  : !x.verified ? "Only a verified answer can be made public. Have it verified first." : isPublicAnswer(x) ? "This answer is already public." : null);
export const PUBLISH_CHANGED = (n: number) => `${n === 1 ? "An answer in this request" : `${n} answers in this request`} changed or ${n === 1 ? "is" : "are"} no longer verified. Reject it; an admin or owner asks again.`;
export const PUBLISH_PENDING = "Making this answer public is awaiting approval. Withdraw or reject that request instead.";
