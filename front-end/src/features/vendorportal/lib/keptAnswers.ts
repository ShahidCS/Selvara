/* Answers typed in the vendor portal that could not be saved because the session had ended. They wait in this tab (sessionStorage, at most 2
   hours) for the same contact on the same questionnaire: the record names both with the server's opaque mark (`page`, lib/vendorPage.ts).
   Reading it removes it; for any other contact or questionnaire it is removed without being shown. The server decides on each answer again when
   it is saved, so an answer somebody else changed meanwhile is shown next to this one, to choose. */
import type { Edits } from "@/lib/answerRevisions";

/** The questionnaire this page shows, as every change names it; "" before one is open. */
let mark = "";
export const pageMark = () => mark; export const setPageMark = (m: string) => { mark = m; };

const KEY = "selvara.vendor-answers"; const TTL_MS = 2 * 3_600_000;
interface Kept<V> { page: string; at: number; edits: Edits<V> }
export function keepAnswers<V>(page: string, edits: Edits<V>) {
  const mine = Object.entries(edits).filter(([, e]) => e.dirty).map(([id, e]) => [id, { value: e.value, rev: e.rev, dirty: true }] as const);
  if (!page || !mine.length) return;
  try { sessionStorage.setItem(KEY, JSON.stringify({ page, at: Date.now(), edits: Object.fromEntries(mine) } satisfies Kept<V>)); } catch { /* storage off: nothing is kept */ }
}
export function clearAnswers() { try { sessionStorage.removeItem(KEY); } catch { /* nothing kept */ } }
/** The kept answers of this contact on this questionnaire that can still change (`can`). */
export function takeAnswers<V>(page: string, can: readonly string[]): Edits<V> {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEY) || "null") as Kept<V> | null; clearAnswers();
    if (!k || !page || k.page !== page || typeof k.at !== "number" || Date.now() - k.at > TTL_MS || !k.edits || typeof k.edits !== "object") return {};
    return Object.fromEntries(Object.entries(k.edits).filter(([id, e]) => can.includes(id) && !!e && typeof e === "object" && !!e.value));
  } catch { return {}; }
}
