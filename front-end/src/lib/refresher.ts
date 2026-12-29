/* When an open page reads its records again by itself (production): the bell brings a newer notice than the last load knew, or the person comes
   back to the tab after some minutes. It waits while text is unsaved or a dialog is open, in a hidden tab, and for a person who has not acted
   in the last minute, so the page alone keeps no session open. components/shell/KeepFresh.tsx runs it. */
export const STALE_MS = 5 * 60_000;
export const RECENT_MS = 60_000;
export interface RefreshPage { now(): number; visible(): boolean; /** unsaved text, a field being typed in, or an open dialog */ busy(): boolean; load(): void }

export function createRefresher(p: RefreshPage) {
  let known: string | null | undefined; let due = false; let loadedAt = p.now(); let actedAt = p.now();
  const run = () => {
    if (!due || !p.visible() || p.busy() || p.now() - actedAt > RECENT_MS) return;
    due = false; loadedAt = p.now(); p.load();
  };
  return {
    /** The bell was read (every minute, and after each load): the id of its newest notice. */
    notices(newest: string | null) { if (known !== undefined && newest && newest !== known) due = true; known = newest ?? known ?? null; run(); },
    /** The person came back to this tab. */
    back() { actedAt = p.now(); if (p.now() - loadedAt >= STALE_MS) due = true; run(); },
    acted() { actedAt = p.now(); },
    /** The records were read, for whatever reason. */
    loaded() { loadedAt = p.now(); due = false; },
    /** Another company or a sign-out. */
    reset() { known = undefined; due = false; },
  };
}
