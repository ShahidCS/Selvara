/* A8 (A2-2): keep work when a session ends. When the session ends (the demo's session check, or a 401 from the API in production), the page's
   address, why the session ended and, while a form has unsaved changes, the values of its fields are kept in this tab's sessionStorage. The
   sign-in page says why, and after the SAME person signs in again they return to that page and the fields are filled back in.

   What is kept: only fields with an id on the page itself (not dialogs), never passwords, codes, secrets or tokens, at most 60 fields of 20,000
   characters each, for 2 hours, in this tab only (sessionStorage is cleared when the tab closes and is never sent anywhere). A different person
   signing in on the same tab gets nothing and the record is deleted. */
import { getMe } from "@/lib/audit";
import { appStore } from "@/lib/store";
import { POLICY } from "@/lib/credentials";

const KEY = "selvara.resume";
const TTL_MS = 2 * 3_600_000;
const MAX_FIELDS = 60, MAX_CHARS = 20_000;
/** Field ids that are never kept: passwords, one-time codes, secrets, keys and tokens. */
const SENSITIVE = /pass|secret|token|otp|totp|code|recovery|key|pin\b|cvc|card/i;
/** Where a person may be sent back to: a page of the app itself, nothing else (no other site, no protocol, no `//`). */
const SAFE_PATH = /^\/(ws|admin|help|auth)(\/[A-Za-z0-9._~%-]+)*\/?(\?[A-Za-z0-9._~%=&-]*)?$/;

export interface Resume { path: string; who: string; at: number; why: string; fields?: Record<string, string> }

/* forms with unsaved changes (useUnsavedGuard counts them), so fields are only kept when there is work to keep */
let openDrafts = 0;
export const draftOpened = () => { openDrafts += 1; return () => { openDrafts = Math.max(0, openDrafts - 1); }; };

const personKey = () => { const me = getMe(); return `${me.name}|${appStore.get().role}`; };

/** The values of the page's own form fields, by id (never the sensitive ones). */
export function captureFields(root: ParentNode | null = typeof document === "undefined" ? null : document.getElementById("content")): Record<string, string> {
  const out: Record<string, string> = {};
  if (!root) return out;
  let n = 0;
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input[id], textarea[id], select[id]").forEach((el) => {
    if (n >= MAX_FIELDS || el.closest("[data-no-draft]") || SENSITIVE.test(el.id) || el.disabled) return;
    const type = (el as HTMLInputElement).type;
    if (type === "password" || type === "hidden" || type === "file" || el.getAttribute("autocomplete") === "one-time-code") return;
    const v = type === "checkbox" || type === "radio" ? String((el as HTMLInputElement).checked) : el.value;
    out[el.id] = v.slice(0, MAX_CHARS); n++;
  });
  return out;
}

/** What to keep, read while the page is still on screen. */
export function snapshot(): Omit<Resume, "why" | "at"> {
  return { path: window.location.pathname + window.location.search, who: personKey(), fields: openDrafts > 0 ? captureFields() : undefined };
}
/** The session has ended: keep the snapshot taken before the page went away. */
export function keepForResume(s: Omit<Resume, "why" | "at">, why: string) {
  if (!SAFE_PATH.test(s.path) || s.path.includes("//")) return;
  try { sessionStorage.setItem(KEY, JSON.stringify({ ...s, why, at: Date.now() } satisfies Resume)); } catch { /* storage off: nothing is kept */ }
}

/** The kept record, if it is fresh and well formed. */
export function peekResume(): Resume | null {
  try {
    const r = JSON.parse(sessionStorage.getItem(KEY) || "null") as Resume | null;
    if (!r || typeof r.path !== "string" || typeof r.who !== "string" || typeof r.at !== "number" || Date.now() - r.at > TTL_MS || !SAFE_PATH.test(r.path)) { clearResume(); return null; }
    return r;
  } catch { return null; }
}
export function clearResume() { try { sessionStorage.removeItem(KEY); } catch { /* nothing kept */ } }

/** After signing in: the page to return to, only for the same person. Another person's record is deleted. */
export function resumePathFor(allowed: (path: string) => boolean): string | null {
  const r = peekResume(); if (!r) return null;
  if (r.who !== personKey() || !allowed(r.path)) { clearResume(); return null; }
  return r.path;
}

/** On the page the person returned to: put the kept values back (React-controlled fields get an input event), then delete the record. */
export function restoreFields(path: string): number {
  const r = peekResume(); if (!r) return 0;
  if (r.who !== personKey() || r.path !== path) { clearResume(); return 0; }
  if (!r.fields) { clearResume(); return 0; }
  let n = 0;
  for (const [id, v] of Object.entries(r.fields)) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (!el || SENSITIVE.test(id) || typeof v !== "string") continue;
    const type = (el as HTMLInputElement).type;
    if (type === "checkbox" || type === "radio") { if (String((el as HTMLInputElement).checked) !== v) (el as HTMLInputElement).click(); n++; continue; }
    if (el.value === v) continue;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    n++;
  }
  clearResume();
  return n;
}
/** Whether a kept record waits for this page (the shell restores it once the form has rendered). */
export const resumeWaitsFor = (path: string) => { const r = peekResume(); return !!r && r.path === path && !!r.fields; };

/** WS1: the session rules, in words. Shown on Your account › Security (no longer repeated on the sign-in page after a session ends). */
export const SESSION_RULES = `Sessions end after ${POLICY.idleMinutesPrivileged} minutes without activity for admin roles, ${POLICY.idleMinutes} minutes for other roles, and after ${POLICY.absoluteHours} hours at most.`;
/** The message after a session ended for no reason the browser knows (idle, the server no longer accepts it). */
export const SESSION_ENDED = "Your session ended. Sign in to continue.";
/** Why the session was ended, for the reasons the app records (lib/session.ts revokeSessions): a short sentence each. */
const REVOKED: Record<string, string> = {
  "password changed": "You were signed out because your password was changed. Sign in to continue.",
  "password reset": "You were signed out because your password was reset. Sign in to continue.",
  "signed out from another session": "You were signed out from another session. Sign in to continue.",
  "signed out": "You were signed out. Sign in to continue.",
};
/** Why the session ended, in one short sentence for the sign-in page (WS1: the rules themselves are on Your account › Security). Kinds:
 *  "demo-limit" and "limit" (the session's absolute length, demo), "revoked:<reason>" (ended from another session or by a password change,
 *  demo), "ended" (production: the server no longer accepts the session, idle or past its limit). */
export function whyText(why: string): string {
  if (why === "demo-limit") return "Your demo session reached its 1-hour limit. Sign in to continue.";
  if (why === "limit") return `Your session reached its ${POLICY.absoluteHours}-hour limit. Sign in to continue.`;
  if (why.startsWith("revoked:")) { const r = why.slice(8).trim().toLowerCase(); return REVOKED[r] ?? `You were signed out${r ? ` (${r.slice(0, 60)})` : ""}. Sign in to continue.`; }
  return SESSION_ENDED;
}
