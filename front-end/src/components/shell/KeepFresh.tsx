import { useEffect } from "react";
import { createRefresher } from "@/lib/refresher";
import { workInProgress } from "@/lib/sessionEnd";
import { appStore } from "@/lib/store";
import { noticeFeed } from "@/services/notices";
import { loadFresh, wsMeta } from "@/services/ws";

/** Production: reads the open page's records again when a newer notice arrives or the person returns to the tab (lib/refresher.ts). */
export function KeepFresh() {
  useEffect(() => {
    const r = createRefresher({ now: () => Date.now(), visible: () => document.visibilityState === "visible" && appStore.get().signedIn, busy: workInProgress, load: () => void loadFresh() });
    const bell = () => { const f = noticeFeed.get(); if (!f.loaded) r.reset(); else if (!f.error) r.notices(f.items[0]?.id ?? null); };
    let loading = wsMeta.get().loading; const loads = () => { const now = wsMeta.get().loading; if (loading && !now) r.loaded(); loading = now; };
    const back = () => { if (document.visibilityState === "visible") r.back(); }; const acted = () => r.acted();
    bell(); const off = [noticeFeed.subscribe(bell), wsMeta.subscribe(loads)];
    document.addEventListener("visibilitychange", back); window.addEventListener("focus", back);
    for (const e of ["pointerdown", "keydown"]) document.addEventListener(e, acted, { capture: true, passive: true });
    return () => {
      off.forEach((f) => f()); document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back);
      for (const e of ["pointerdown", "keydown"]) document.removeEventListener(e, acted, { capture: true });
    };
  }, []);
  return null;
}
