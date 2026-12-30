/* The tabs of one browser share the portal session. Before a link to another questionnaire ends it, the tabs that still show the open one save
   their answers and say which could not be saved; afterwards they close. Only question ids are passed between the tabs, never an answer. */
type Message = { kind: "save"; ask: string; from: string } | { kind: "saving"; ask: string; tab: string } | { kind: "saved"; ask: string; tab: string; left: string[] } | { kind: "closed"; from: string };
const NAME = "selvara.vendor-portal";
/** This tab: a message it sent itself is not for it. */
const TAB = crypto.randomUUID();
const channel = (): BroadcastChannel | null => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(NAME));

/** A tab with an open questionnaire answers the others. Returns the function that stops it. */
export function answerTabs(on: { save: () => Promise<string[]>; closed: () => void }, tab = TAB): () => void {
  const c = channel(); if (!c) return () => undefined;
  c.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data;
    if ((m.kind !== "closed" && m.kind !== "save") || m.from === tab) return;
    if (m.kind === "closed") { on.closed(); return; }
    c.postMessage({ kind: "saving", ask: m.ask, tab } satisfies Message);
    void on.save().then((left) => c.postMessage({ kind: "saved", ask: m.ask, tab, left } satisfies Message)).catch(() => undefined); // closed meanwhile
  };
  return () => c.close();
}
/** Asks the other tabs to save, and gives the questions that are still not saved in one of them. `sure` is false when a tab did not finish. */
export function saveOtherTabs(first = 600, most = 15_000): Promise<{ left: string[]; sure: boolean }> {
  const c = channel(); if (!c) return Promise.resolve({ left: [], sure: true });
  return new Promise((resolve) => {
    const ask = crypto.randomUUID(); const busy = new Set<string>(); const left = new Set<string>(); let heard = false;
    const done = () => { window.clearTimeout(end); c.close(); resolve({ left: [...left], sure: !busy.size }); };
    const end = window.setTimeout(done, most);
    window.setTimeout(() => { heard = true; if (!busy.size) done(); }, first); // nobody answered, or everybody has finished
    c.onmessage = (e: MessageEvent<Message>) => {
      const m = e.data; if ((m.kind !== "saving" && m.kind !== "saved") || m.ask !== ask) return;
      if (m.kind === "saving") { busy.add(m.tab); return; }
      busy.delete(m.tab); m.left.forEach((id) => left.add(id)); if (heard && !busy.size) done();
    };
    c.postMessage({ kind: "save", ask, from: TAB } satisfies Message);
  });
}
/** The session ended here: the other tabs close their questionnaire. */
export function closeOtherTabs() { const c = channel(); c?.postMessage({ kind: "closed", from: TAB } satisfies Message); c?.close(); }
