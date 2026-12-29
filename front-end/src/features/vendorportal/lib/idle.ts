/* The page's sign-out follows the session: it ends 15 minutes after the last request the server answered. Typing and scrolling alone do not
   renew it; a saved change does. The tabs of one browser share the session, so they share the time (localStorage: a time, nothing else). A tab
   that was asleep looks again as soon as it is shown. */
import { IDLE_MS } from "@/features/vendorportal/lib/vendorSubmission";

/** The page ends a little before the server, so the last change can still be saved and the session signed out. */
export const LEAD_MS = 15_000;
const KEY = "selvara.vendor-seen"; let seen = 0;
/** The server answered a request of this session just now. */
export function sessionSeen() { seen = Date.now(); try { localStorage.setItem(KEY, String(seen)); } catch { /* storage off: this tab's own time counts */ } }
const lastSeen = () => { let other = 0; try { other = Number(localStorage.getItem(KEY)) || 0; } catch { /* this tab's own time counts */ } const now = Date.now(); return Math.max(...[seen, other].filter((x) => x <= now), 0); }; // a time in the future is not one the server answered at
/** Calls `end` once, when the session ends. Returns the function that stops it. */
export function watchIdle(end: () => void): () => void {
  let t = 0; let over = false;
  const look = () => {
    window.clearTimeout(t); if (over) return; const left = lastSeen() + IDLE_MS - LEAD_MS - Date.now();
    if (left > 0) t = window.setTimeout(look, left); else { over = true; end(); }
  };
  look(); document.addEventListener("visibilitychange", look);
  return () => { over = true; window.clearTimeout(t); document.removeEventListener("visibilitychange", look); };
}
