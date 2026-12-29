/* The support inbox's rules (Admin Console, Support questions), shared by the server (server/helpdesk.ts) and the demonstration
   (services/help.ts): which questions one read holds, and that staff act on a question only after they have read its last reply. */
import { sentence } from "./format";

/** The answered and closed questions one page holds. Open questions are never cut: they always come first, in full. */
export const INBOX_PAGE = 200;
/** The most pages one read asks for. */
export const INBOX_PAGES_MAX = 50;
/** The pages asked for ("1" or nothing: the first). */
export const inboxPages = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n >= 1 ? Math.min(n, INBOX_PAGES_MAX) : 1; };
type Row = { id: string; status: string; updatedAt: number };
/** Every open question, the one waiting longest first, then the answered and closed ones, newest first. `more`: older ones were left out. */
export function inboxOrder<T extends Row>(all: readonly T[], pages: number): { questions: T[]; more: boolean } {
  const open = all.filter((q) => q.status === "Open").sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
  const rest = all.filter((q) => q.status !== "Open").sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return { questions: [...open, ...rest.slice(0, INBOX_PAGE * pages)], more: rest.length > INBOX_PAGE * pages };
}
export const REPLY_UNSEEN = "The person has replied since you opened this question. Read the reply, then try again.";
export const SEEN_MISSING = "Reload the page, then try again.";
/** Why staff cannot answer, close or reopen yet: the person wrote after `seen`, the time of the last change on the staff member's screen. */
export const unseenReply = (messages: readonly { at: number; staff: boolean }[], seen: number) => messages.some((m) => !m.staff && m.at > seen);
/** What support did to a question that its asker is told of, once each, in the company they asked in. */
export type AskerEvent = "answered" | "closed" | "reopened";
export const askerText = (e: AskerEvent, ref: string, subject: string): string => { const s = subject.slice(0, 80); const end = sentence(s);
  return e === "answered" ? `Selvara support answered your question ${ref}: ${s}` : e === "closed" ? `Selvara support closed your question ${ref}: ${end} Ask a new question if you need more help.` : `Selvara support opened your question ${ref} again: ${end} You can reply to it.`; };
/** The asker's page, open at the question. */
export const questionPath = (id: string) => `/help/questions/${id}`;
