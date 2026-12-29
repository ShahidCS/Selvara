/* Questionnaire answers saved by more than one page or person (the vendor portal, and a member's questionnaire). Shared by the server and the
   screens; nothing here is a control on its own: the server decides each save (answerSave) in its own unit of work.
   - Each answer carries a revision, raised by every change. A page sends only the answers it changed, each with the revision it saw. A change
     made on an older revision is a conflict: the saved answer stays, and the person sees both and chooses.
   - An answer from before revisions counts as revision 0.
   - A page opened before revisions sends every answer without one. It only fills answers nobody has given yet, or changes what the same person
     saved from such a page (`old`); any other difference keeps the saved answer. */
export interface AnswerMark { rev?: number; /** who saved it last from a page that sends no revision (an id or a hash, never an address) */ old?: string }
export type SaveVerdict = "same" | "save" | "conflict";
export const revOf = (m: AnswerMark | null | undefined): number => (Number.isInteger(m?.rev) ? m!.rev! : 0);
/** Whether one sent answer is saved. `same`: it says what is saved already; `blank`: the saved and the sent answer are empty. */
export function answerSave(cur: { mark?: AnswerMark | null; blank: boolean }, sent: { same: boolean; blank: boolean; rev?: unknown }, who: string): SaveVerdict {
  if (sent.same) return "same";
  if (sent.rev !== undefined) return Number.isInteger(sent.rev) && sent.rev === revOf(cur.mark) ? "save" : "conflict";
  if (cur.blank && !revOf(cur.mark)) return "save";
  return !sent.blank && !!who && cur.mark?.old === who ? "save" : "conflict";
}
/** The mark of an answer that was just saved. */
export const nextMark = (m: AnswerMark | null | undefined, sentRev: unknown, who: string): AnswerMark => ({ rev: revOf(m) + 1, ...(sentRev === undefined ? { old: who } : {}) });
/** Question ids for a message, at most ten named. */
export const someIds = (ids: readonly string[]) => (ids.length > 10 ? `${ids.slice(0, 10).join(", ")} and ${ids.length - 10} more` : ids.join(", "));
/** Why some answers were not saved, naming them. A page that sent no revisions cannot show the choice, and the server cannot tell whether anyone
 *  else changed those answers: it is only told that it is out of date, and to keep its text before reloading. */
export function conflictText(ids: readonly string[], paged: boolean): string {
  const one = ids.length === 1; const list = someIds(ids);
  if (!paged) return `This page is out of date, so your change${one ? "" : "s"} to ${list} ${one ? "was" : "were"} not saved. Copy your text, then reload the page.`;
  return `The answer${one ? "" : "s"} to ${list} changed after you opened this page, so the newer answer${one ? " was" : "s were"} kept. Choose which one${one ? "" : "s"} to keep.`;
}

/* ---------- the page: what the person typed, on top of what the server holds ---------- */
/** One answer the person changed on this page. `rev`: the revision it started from; `dirty`: not saved yet; `conflict`: the server kept a newer one. */
export interface Edit<V> { value: V; rev: number; dirty: boolean; conflict?: boolean }
export type Edits<V> = Record<string, Edit<V>>;
/** What a field shows: the person's own text while it is unsaved or still the newest (kept as typed: the server trims spaces; also when the page's
 *  copy of the server's answers is older than their own save), else the server's. */
export const shownValue = <V,>(e: Edit<V> | undefined, server: V, serverRev: number): V => (e && (e.dirty || e.rev >= serverRev) ? e.value : server);
/** The person changed one answer. The revision stays that of the first unsaved change, so a newer answer meanwhile is noticed. */
export const withEdit = <V,>(edits: Edits<V>, id: string, value: V, serverRev: number): Edits<V> => {
  const e = edits[id]; return { ...edits, [id]: { value, rev: e?.dirty ? e.rev : Math.max(e?.rev ?? 0, serverRev), dirty: true } };
};
/** What to send: the unsaved answers, without the ones waiting for the person's choice. */
export const unsaved = <V,>(edits: Edits<V>): [string, Edit<V>][] => Object.entries(edits).filter(([, e]) => e.dirty && !e.conflict);
export const conflictIds = <V,>(edits: Edits<V>): string[] => Object.keys(edits).filter((id) => edits[id].conflict);
/** After a save was answered: `sent` is what went out, `revs` the server's revisions now, `conflicts` the answers it kept. An answer typed on
 *  while the save was under way stays unsaved, on the new revision. */
export function afterSave<V>(edits: Edits<V>, sent: [string, Edit<V>][], revs: (id: string) => number, conflicts: readonly string[] = []): Edits<V> {
  const next = { ...edits };
  for (const [id, was] of sent) {
    const now = next[id]; if (!now) continue;
    if (conflicts.includes(id)) next[id] = { ...now, dirty: true, conflict: true };
    else next[id] = now.value === was.value ? { value: now.value, rev: revs(id), dirty: false } : { ...now, rev: revs(id), dirty: true };
  }
  return next;
}
/** The person's choice: their own answer (sent again on the newest revision), or the saved one. */
export function chooseAnswer<V>(edits: Edits<V>, id: string, mine: boolean, serverRev: number): Edits<V> {
  const e = edits[id]; if (!e) return edits;
  if (mine) return { ...edits, [id]: { value: e.value, rev: serverRev, dirty: true } };
  const { [id]: gone, ...rest } = edits; void gone; return rest;
}
/** Two answers of the server that crossed on the way: for each question the one with the higher revision. */
export function newerItems<I extends { rev?: number }>(have: Record<string, I>, got: Record<string, I>, keep: (older: I, newer: I) => I): Record<string, I> {
  return Object.fromEntries(Object.entries(got).map(([id, g]) => { const h = have[id]; return [id, h && revOf(h) > revOf(g) ? keep(g, h) : g]; }));
}
