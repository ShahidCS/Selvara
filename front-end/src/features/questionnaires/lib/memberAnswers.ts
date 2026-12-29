/* A member's answers to a customer's questionnaire, as typed on this page, on top of what the server holds (lib/answerRevisions.ts).
   Kept beside the screen and in memory only: a save reloads the workspace data, and the screen is rebuilt while it loads, so what was typed
   during a save would otherwise be gone. One request at a time for each questionnaire: a submission asked for during a save waits for it, then
   sends what is still unsaved on the revisions that save made. Emptied when the person signs out or another person, role or company opens. */
import { ApiError } from "@/services/http";
import { g4Meta, type WsVendorQ } from "@/services/ws";
import { appStore, createStore } from "@/lib/store";
import { uiMessage } from "@/lib/grcSod";
import { afterSave, chooseAnswer, conflictIds, revOf, shownValue, unsaved, withEdit, type Edits } from "@/lib/answerRevisions";
import * as svc from "@/features/questionnaires/services/questionnaires";

interface Saved { answers: string[]; revs: number[] }
export interface Sheet { edits: Edits<string>; /** the answers as a refused save returned them (newer than the loaded ones) */ got: Saved | null; busy: "" | "saving" | "submitting"; /** required questions still blank at the last attempt to submit */ miss: number[] | null }
const EMPTY: Sheet = { edits: {}, got: null, busy: "", miss: null };
/** The last request of each questionnaire (a new one starts when it has ended). */
const queue = new Map<string, Promise<unknown>>();
/** Whose answers these are. */
const whoNow = () => { const s = appStore.get(); return s.signedIn ? `${s.company?.ref ?? ""}|${s.role}|${s.who ?? ""}` : ""; };
/** `open`: the questionnaire chosen in the list of several. */
export const memberSheets = createStore<{ who: string; open: string; by: Record<string, Sheet> }>({ who: whoNow(), open: "", by: {} });
appStore.subscribe(() => { const who = whoNow(); if (memberSheets.get().who !== who) { queue.clear(); memberSheets.set({ who, open: "", by: {} }); } });

export const sheetOf = (id: string): Sheet => memberSheets.get().by[id] ?? EMPTY;
const put = (id: string, change: Partial<Sheet>) => memberSheets.set((s) => ({ by: { ...s.by, [id]: { ...(s.by[id] ?? EMPTY), ...change } } }));

/** The newest revision and saved answer this page knows. */
export const revAt = (q: WsVendorQ, s: Sheet, i: number) => Math.max(revOf(q.marks?.[i]), s.got?.revs[i] ?? 0);
export const savedAt = (q: WsVendorQ, s: Sheet, i: number) => ((s.got?.revs[i] ?? -1) > revOf(q.marks?.[i]) ? s.got!.answers[i] : q.answers[i]) ?? "";
/** What each field shows. A submitted questionnaire shows what was submitted. */
export const shownAnswers = (q: WsVendorQ, s: Sheet) => q.questions.map((_, i) => (q.status === "Submitted" ? savedAt(q, s, i) : shownValue(s.edits[i], savedAt(q, s, i), revAt(q, s, i))));
/** Indexes of required questions left blank. */
export const blanks = (qs: { required?: boolean }[], ans: string[]) => qs.map((x, i) => (x.required && !String(ans[i] ?? "").trim() ? i : -1)).filter((i) => i >= 0);

export const typeAnswer = (q: WsVendorQ, i: number, v: string) => { const s = sheetOf(q.id); put(q.id, { edits: withEdit(s.edits, String(i), v, revAt(q, s, i)) }); };
export const pickAnswer = (q: WsVendorQ, i: number, mine: boolean) => { const s = sheetOf(q.id); put(q.id, { edits: chooseAnswer(s.edits, String(i), mine, revAt(q, s, i)) }); };

/** The answers as the server has them now, from a save that met newer ones (409 with `conflicts`); null for any other refusal. */
const conflictOf = (e: unknown): (Saved & { conflicts: number[] }) | null => {
  const b = e instanceof ApiError && e.status === 409 ? (e.body as Partial<Saved & { conflicts: number[] }> | undefined) : undefined;
  return b && Array.isArray(b.conflicts) && Array.isArray(b.answers) && Array.isArray(b.revs) ? (b as Saved & { conflicts: number[] }) : null;
};
export interface Outcome { ok: boolean; /** what to tell the person; "" when an earlier message already did */ message: string; /** required questions left blank (a refused submission) */ miss: number[] }
async function send(id: string, submit: boolean): Promise<Outcome> {
  const start = sheetOf(id);
  if (conflictIds(start.edits).length) return { ok: false, message: "", miss: [] }; // the save before it met a newer answer: the person chooses first
  const sent = unsaved(start.edits); const changes = sent.map(([i, e]) => ({ i: Number(i), a: e.value, rev: e.rev }));
  try {
    const r = await (submit ? svc.submitAssigned(id, changes) : svc.saveAssigned(id, changes));
    put(id, submit ? { edits: {}, got: null, miss: null } : { edits: afterSave(sheetOf(id).edits, sent, (i) => r.revs[Number(i)] ?? 0), miss: null });
    return { ok: true, message: "", miss: [] };
  } catch (e) {
    const c = conflictOf(e);
    if (c) { put(id, { got: { answers: c.answers, revs: c.revs }, edits: afterSave(sheetOf(id).edits, sent, (i) => c.revs[Number(i)] ?? 0, c.conflicts.map(String)) }); return { ok: false, message: uiMessage(e), miss: [] }; }
    const q = g4Meta.get().assigned.find((x) => x.id === id); const miss = submit && q ? blanks(q.questions, shownAnswers(q, sheetOf(id))) : [];
    if (submit) put(id, { miss }); return { ok: false, message: uiMessage(e), miss };
  }
}
/** Saves or submits what is unsaved, after the request under way. While a submission is on its way the answers cannot change. */
export async function sendAnswers(id: string, submit: boolean): Promise<Outcome> {
  const before = queue.get(id); const who = whoNow(); put(id, { busy: submit ? "submitting" : sheetOf(id).busy || "saving" });
  const job = (async () => { await before?.catch(() => undefined); return who === whoNow() ? send(id, submit) : { ok: false, message: "", miss: [] }; })();
  queue.set(id, job);
  try { return await job; } finally { if (queue.get(id) === job) { queue.delete(id); put(id, { busy: "" }); } }
}
