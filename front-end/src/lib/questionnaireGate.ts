/* The send gate of an inbound questionnaire (owner decision of 2026-12-06, item 10): a questionnaire is sent only when every question is
   answered, or is marked N/A with a note. A question marked mandatory needs a real answer: N/A does not count for it, even with a note.
   There is no override for any role. BP-036: an answer also needs the customer's own question, and one copied from the answer library counts
   only while that library answer is verified and unchanged (`block`, worked out by lib/answerLibrary.ts answerBlock). Pure and shared, so the server (server/ws/questionnaires.ts) and the demonstration build
   (features/questionnaires/services/questionnaires.ts) count and word it the same way, and the screen shows the same reason. */
import type { AnswerBlock } from "./answerLibrary";

/** What the gate reads from one question's entry: its number, its answer text, whether it is N/A (with its note) or mandatory, and why the
 *  answer that is there does not count (BP-036). */
export interface GateEntry { n: number; a: string; na?: boolean; note?: string; mandatory?: boolean; block?: AnswerBlock | null }
/** Why one question still needs an answer. */
export type MissingWhy = "unanswered" | "na-note" | "mandatory-na" | AnswerBlock;
export interface QuestionnaireGate {
  total: number;
  /** Questions with a real answer (mandatory or not). */ answered: number;
  /** Questions that are not mandatory, marked N/A with a note. */ naNoted: number;
  /** Questions that still need an answer (all three reasons, and the questions with no draft yet). */ missing: number;
  /** Questions with no answer: an empty draft, or no draft yet. */ unanswered: number;
  /** Questions marked N/A without a note. */ naNoNote: number;
  /** Mandatory questions marked N/A (with or without a note). */ mandatoryNa: number;
  /** Answers that do not count yet, by reason (BP-036). */ blocked: Record<AnswerBlock, number>;
  /** Questions with no draft yet (they come after the drafted ones). */ undrafted: number;
  /** The drafted questions that still need an answer, in order, each with the reason. */ items: { n: number; why: MissingWhy }[];
}

export const noteOf = (x: { note?: unknown }) => (typeof x.note === "string" ? x.note.trim() : "");
/** Why this question still needs an answer, or null when it counts for the send. */
export function whyMissing(x: GateEntry): MissingWhy | null {
  if (x.block === "no-question") return x.block;
  if (x.na) return x.mandatory ? "mandatory-na" : noteOf(x) ? null : "na-note";
  return String(x.a ?? "").trim() ? x.block ?? null : "unanswered";
}
/** The screen's words for each reason. */
export const MISSING_TEXT: Record<MissingWhy, string> = { unanswered: "No answer yet", "na-note": "N/A needs a note", "mandatory-na": "Mandatory: N/A is not enough",
  "no-question": "The customer's question is missing", unverified: "Library answer not verified", changed: "Library answer changed since", unconfirmed: "From a similar question, to confirm" };

/** Counts a questionnaire of `total` questions from the entries drafted so far (questions without an entry have no answer yet). */
export function questionnaireGate(list: readonly GateEntry[], total: number): QuestionnaireGate {
  const seen = new Set<number>(); const items: { n: number; why: MissingWhy }[] = [];
  let answered = 0, naNoted = 0;
  for (const x of list) {
    if (!(x.n >= 1 && x.n <= total) || seen.has(x.n)) continue;
    seen.add(x.n);
    const why = whyMissing(x);
    if (why) items.push({ n: x.n, why });
    else if (x.na) naNoted++;
    else answered++;
  }
  items.sort((p, q) => p.n - q.n);
  const undrafted = Math.max(0, total - seen.size);
  const count = (w: MissingWhy) => items.filter((x) => x.why === w).length;
  const unanswered = count("unanswered") + undrafted, naNoNote = count("na-note"), mandatoryNa = count("mandatory-na");
  const blocked = { "no-question": count("no-question"), unverified: count("unverified"), changed: count("changed"), unconfirmed: count("unconfirmed") };
  return { total, answered, naNoted, missing: undrafted + items.length, blocked, unanswered, naNoNote, mandatoryNa, undrafted, items };
}

/** The refusal, saying how many questions still need an answer and why, for example "3 questions still need an answer: 2 unanswered,
 *  1 mandatory question marked N/A". Null when the questionnaire may be sent. */
export function gateMessage(g: QuestionnaireGate): string | null {
  if (!g.missing) return null;
  const parts: string[] = [];
  if (g.unanswered) parts.push(`${g.unanswered} unanswered`);
  if (g.naNoNote) parts.push(`${g.naNoNote} marked N/A without a note`);
  if (g.mandatoryNa) parts.push(`${g.mandatoryNa} mandatory question${g.mandatoryNa === 1 ? "" : "s"} marked N/A`);
  if (g.blocked["no-question"]) parts.push(`${g.blocked["no-question"]} without the customer's question`);
  if (g.blocked.unverified) parts.push(`${g.blocked.unverified} from a library answer that is not verified`);
  if (g.blocked.changed) parts.push(`${g.blocked.changed} from a library answer that changed since`);
  if (g.blocked.unconfirmed) parts.push(`${g.blocked.unconfirmed} from a similar library question, to confirm`);
  return `${g.missing} question${g.missing === 1 ? " still needs" : "s still need"} an answer: ${parts.join(", ")}`;
}

/** The longest N/A note kept. */
export const NA_NOTE_MAX = 1000;
/** Refused when someone marks a mandatory question N/A. */
export const MANDATORY_NA = (n: number) => `Question ${n} is mandatory, so it needs a real answer. N/A is not enough.`;
/** Refused when someone unmarks a mandatory question of a questionnaire already sent. */
export const UNMARK_SENT = "A question cannot be unmarked as mandatory once the questionnaire has been sent.";
