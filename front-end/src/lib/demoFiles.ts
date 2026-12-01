/* The demonstration build only (WS2): files a person chose in this browser tab to try the attachment viewer. Their bytes stay in this
   tab's memory (never uploaded, never stored; gone on reload); the demonstration's own records name files that have no bytes at all, and
   the viewer says so. Production files live on the server and are fetched from it each time. */
const files = new Map<string, Blob>();
let n = 0;
/** Keeps a chosen file's bytes for this tab; the id goes on the demonstration attachment. */
export function keepDemoFile(blob: Blob): string { const id = `local-${++n}`; files.set(id, blob); return id; }
/** The bytes kept for this id in this tab, or null (a demonstration record's file, or the tab was reloaded). */
export const demoFile = (id: unknown): Blob | null => (typeof id === "string" ? files.get(id) ?? null : null);
export const dropDemoFile = (id: unknown) => { if (typeof id === "string") files.delete(id); };
