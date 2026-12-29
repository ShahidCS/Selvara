/* A8 (A2-2): keep work when a session ends. When the session ends (the demo's session check, or a 401 from the API in production), the page's
   address, why the session ended and, while a form has unsaved changes, the values of its fields are kept in this tab's sessionStorage. The
   sign-in page says why, and after the SAME person signs in again, in the SAME company, they return to that page and the fields are filled
   back in. A form counts as unsaved until its save has succeeded, so a save that finds the session ended keeps the text too
   (hooks/useUnsavedGuard.ts). On a page without such a form, the fields the person typed in and has not saved are kept.

   A dialog the person typed in is not on the page they return to: its text waits until they open the same dialog there again.

   What is kept: only fields with an id, never passwords, codes, secrets, tokens or a field marked
   data-no-draft, at most 300 fields of 20,000 characters each, for 2 hours, in this tab only (sessionStorage is cleared when the tab closes
   and is never sent anywhere). Another person, or the same person in another company, gets nothing and the record is deleted; so does
   signing out. */
import { getMe } from "@/lib/audit";
import { appStore } from "@/lib/store";
import { POLICY } from "@/lib/credentials";
import { API_ON } from "@/lib/rbac";
import { pageCompany, pagePerson } from "@/lib/pageCompany";
import { RESTORE_EVENT } from "@/lib/restoreEvent";

const KEY = "selvara.resume";
const TTL_MS = 2 * 3_600_000;
const MAX_FIELDS = 300, MAX_CHARS = 20_000;
/** Field ids that are never kept: passwords, one-time codes, secrets, keys and tokens. */
const SENSITIVE = /pass|secret|token|otp|totp|code|recovery|key|pin\b|cvc|card/i;
/** Where a person may be sent back to: a page of the app itself, nothing else (no other site, no protocol, no `//`). */
const SAFE_PATH = /^\/(ws|admin|help|auth)(\/[A-Za-z0-9._~%-]+)*\/?(\?[A-Za-z0-9._~%=&-]*)?$/;

export interface Resume { path: string; who: string; /** whose text it is: the person and the company (ownerKey); fields are never kept or given back without it */ owner?: string; at: number; why: string; fields?: Record<string, string>; /** an open dialog the person typed in, by its title */ dialog?: { title: string; fields: Record<string, string> } }

/* forms with unsaved changes (useUnsavedGuard counts them), so fields are only kept when there is work to keep */
let openDrafts = 0;
export const draftOpened = () => { openDrafts += 1; return () => { openDrafts = Math.max(0, openDrafts - 1); }; };

const personKey = () => { const me = getMe(); return `${me.name}|${appStore.get().role}`; };
/** The person and the company the page's text belongs to. "" while the server has not said who is signed in: nothing typed is kept then. */
const ownerKey = (): string => {
  if (!API_ON) return `demo|${personKey()}`;
  const person = pagePerson(), company = pageCompany(); return person && company ? `${person}|${company}` : "";
};
const mine = (r: Resume) => r.who === personKey() && (!r.owner || r.owner === ownerKey());

/* Fields the person typed in, outside a guarded form: kept until a save that carried their text has succeeded. */
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const typed = new WeakSet<Element>();
const isSearch = (el: Element) => (el as HTMLInputElement).type === "search" || !!el.closest('[role="search"]');
/** Notes each field the person types in (the shell installs it once). */
export function watchTyping(): () => void {
  const note = (e: Event) => { const el = e.target; if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !isSearch(el))) typed.add(el); };
  document.addEventListener("input", note, true); return () => document.removeEventListener("input", note, true);
}
/** Every text in a request's body, trimmed. */
export function textsIn(body: unknown, out = new Set<string>()): Set<string> {
  if (typeof body === "string" || typeof body === "number") out.add(String(body).trim());
  else if (body && typeof body === "object") for (const v of Object.values(body)) textsIn(v, out);
  return out;
}
/** A change was saved: the fields whose text it carried are no longer unsaved. */
export function noteSaved(body: unknown) {
  if (typeof document === "undefined") return;
  const sent = textsIn(body);
  document.querySelectorAll<Field>("input[id], textarea[id]").forEach((el) => { if (typed.has(el) && sent.has(el.value.trim())) typed.delete(el); });
}

/** The values of the page's own form fields, by id (never the sensitive ones, nor one that only shows something to copy). `all` false: only
 *  the ones the person typed in. The shared list (components/ui Listbox) is a button that names its value. */
export function captureFields(root: ParentNode | null = typeof document === "undefined" ? null : document.getElementById("content"), all = true): Record<string, string> {
  const out: Record<string, string> = {};
  if (!root) return out;
  let n = 0;
  root.querySelectorAll<Field | HTMLButtonElement>("input[id], textarea[id], select[id], button[id][data-lb-value]").forEach((el) => {
    if (n >= MAX_FIELDS || el.closest("[data-no-draft]") || SENSITIVE.test(el.id) || isSearch(el)) return;
    if (!typed.has(el) && (!all || el.disabled || (el as HTMLInputElement).readOnly)) return;
    if (el.dataset?.lbValue !== undefined) { out[el.id] = el.dataset.lbValue; n++; return; }
    const type = (el as HTMLInputElement).type;
    if (type === "password" || type === "hidden" || type === "file" || el.getAttribute("autocomplete") === "one-time-code") return;
    const v = type === "checkbox" || type === "radio" ? String((el as HTMLInputElement).checked) : el.value;
    out[el.id] = v.slice(0, MAX_CHARS); n++;
  });
  return out;
}

/** The open dialog, when the person typed in it. */
function typedDialog(): Resume["dialog"] {
  const el = document.querySelector('#layer [role="dialog"][aria-label]');
  if (!el || !Object.keys(captureFields(el, false)).length) return undefined;
  return { title: el.getAttribute("aria-label") ?? "", fields: captureFields(el) };
}
/** What to keep, read while the page is still on screen. */
export function snapshot(): Omit<Resume, "why" | "at"> {
  const owner = ownerKey(); const fields = owner ? captureFields(undefined, openDrafts > 0) : {};
  return { path: window.location.pathname + window.location.search, who: personKey(), owner: owner || undefined, fields: Object.keys(fields).length ? fields : undefined, dialog: owner ? typedDialog() : undefined };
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

/** After signing in: the page to return to, only for the same person in the same company. Any other record is deleted. */
export function resumePathFor(allowed: (path: string) => boolean): string | null {
  const r = peekResume(); if (!r) return null;
  if (!mine(r) || !allowed(r.path)) { clearResume(); return null; }
  return r.path;
}

/** On the page the person returned to: put the kept values back (React-controlled fields get an input event). A value put back leaves the
 *  record; one whose field is not on the page yet waits for the next call. `last`: the record is deleted whatever is left. */
export function restoreFields(path: string, last = true): number {
  const r = peekResume(); if (!r) return 0;
  if (!mine(r) || r.path !== path || !r.owner) { clearResume(); return 0; }
  const { n, left } = putBack(r.fields ?? {}); const waits = !last && Object.keys(left).length > 0;
  if (!waits && !r.dialog) clearResume(); else save({ ...r, fields: waits ? left : undefined });
  return n;
}
/** The title of the dialog whose text waits on this page. */
export const keptDialog = (path: string): string | null => { const r = peekResume(); return r && mine(r) && r.owner && r.path === path && r.dialog ? r.dialog.title : null; };
/** The person opened that dialog again: its text goes back in and the record is deleted. False while another dialog, or none, is open. */
export function restoreDialog(path: string): boolean {
  const title = keptDialog(path); if (title === null) return false;
  const el = document.querySelector('#layer [role="dialog"][aria-label]'); const fields = peekResume()!.dialog!.fields;
  if (el?.getAttribute("aria-label") !== title || !Object.keys(fields).some((id) => el.querySelector(`#${CSS.escape(id)}`))) return false;
  clearResume(); return putBack(fields).n > 0;
}
const save = (r: Resume) => { try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch { clearResume(); } };
/** Puts these values into the fields that are on screen; `left`: the ones whose field is not. */
function putBack(fields: Record<string, string>): { n: number; left: Record<string, string> } {
  let n = 0; const left: Record<string, string> = {};
  for (const [id, v] of Object.entries(fields)) {
    if (SENSITIVE.test(id) || typeof v !== "string") continue;
    const el = document.getElementById(id) as Field | HTMLButtonElement | null;
    if (!el) { left[id] = v; continue; }
    if (el instanceof HTMLButtonElement) { if (el.dataset.lbValue !== undefined && el.dataset.lbValue !== v) { el.dispatchEvent(new CustomEvent(RESTORE_EVENT, { detail: v })); n++; } continue; }
    const type = (el as HTMLInputElement).type;
    if (type === "checkbox" || type === "radio") { if (String((el as HTMLInputElement).checked) !== v) { (el as HTMLInputElement).click(); n++; } continue; }
    if (el.value === v) continue;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    n++;
  }
  return { n, left };
}
/** Whether any field the record names is on the page now. */
export const keptFieldsHere = (): boolean => Object.keys(peekResume()?.fields ?? {}).some((id) => !!document.getElementById(id));
/** Whether a kept record waits for this page (the shell restores it once the form has rendered). */
export const resumeWaitsFor = (path: string) => { const r = peekResume(); return !!r && r.path === path && (!!r.fields || !!r.dialog); };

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
