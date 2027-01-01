/* A8 (A2-2): keep work when a session ends. When the session ends (the demo's session check, or a 401 from the API in production), the page's
   address, why the session ended and, while a form has unsaved changes, the values of its fields are kept in this tab's sessionStorage. The
   sign-in page says why, and after the SAME person signs in again, in the SAME company, they return to that page and the fields are filled
   back in. A form counts as unsaved until its save has succeeded, so a save that finds the session ended keeps the text too
   (hooks/useUnsavedGuard.ts). On a page without such a form, the fields the person typed in and has not saved are kept.

   A dialog the person typed in is not on the page they return to: its text waits until they open the same dialog there again. A dialog of
   the same name that shows something else (another record, or this one after a change) only offers the text. A part of a page that shows one
   record names it with data-draft-of, and its text goes back to that record only.

   What the person typed or chose is put back over what the page shows. A field they did not change only fills an empty one, so a value saved
   by somebody else meanwhile stays.

   What is kept: only fields with an id, never passwords, codes, secrets, tokens, card numbers or a field marked
   data-no-draft, at most 300 fields of 20,000 characters each, for 2 hours, in this tab only (sessionStorage is cleared when the tab closes
   and is never sent anywhere). Another person, or the same person in another company, gets nothing and the record is deleted; so does
   signing out. */
import { getMe } from "@/lib/audit";
import { appStore } from "@/lib/store";
import { POLICY } from "@/lib/credentials";
import { API_ON } from "@/lib/rbac";
import { pageCompany, pagePerson } from "@/lib/pageCompany";
import { CHOICE_EVENT, RESTORE_EVENT } from "@/lib/restoreEvent";

const KEY = "selvara.resume";
const TTL_MS = 2 * 3_600_000;
const MAX_FIELDS = 300, MAX_CHARS = 20_000;
/** Field ids that are never kept: passwords, one-time codes, secrets, keys and tokens. */
const SENSITIVE = /pass|secret|token|otp|totp|code|recovery|key|pin\b|cvc|card/i;
/** What the browser is told such a field holds. It names a password field also while the password is shown as text. */
const SENSITIVE_USE = /password|one-time-code|\bcc-/i;
/** Where a person may be sent back to: a page of the app itself, nothing else (no other site, no protocol, no `//`). */
const SAFE_PATH = /^\/(ws|admin|help|auth)(\/[A-Za-z0-9._~%-]+)*\/?(\?[A-Za-z0-9._~%=&-]*)?$/;

export interface Resume { path: string; who: string; /** whose text it is: the person and the company (ownerKey); fields are never kept or given back without it */ owner?: string; at: number; why: string; fields?: Record<string, string>; /** the ids of the fields the person changed themselves */ own?: string[]; /** the record the fields belong to, when the page's address does not name it */ of?: string; /** the version of the record the text was typed on */ v?: number; /** an open dialog the person typed in: its title, what it showed before the first change, and the choice that change was */ dialog?: { title: string; about: string; from: string; fields: Record<string, string>; own: string[] } }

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

/* Fields the person typed in or chose, until a save that carried their value has succeeded. Outside a guarded form only the text is kept: a
   choice there may be saved the moment it is made, and nothing put back may save by itself. */
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const typed = new WeakSet<Element>(), chosen = new WeakSet<Element>();
const isSearch = (el: Element) => (el as HTMLInputElement).type === "search" || !!el.closest('[role="search"]');
const isTick = (el: Element) => /^(checkbox|radio)$/.test((el as HTMLInputElement).type ?? "");
/** Typed, chosen, or filled for the person from a document (components/kit/PrefillBanner). */
const isOwn = (el: Element) => typed.has(el) || chosen.has(el) || !!el.closest(".field.prefilled");
const DIALOG = '#layer [role="dialog"][aria-label]';
/** What a dialog showed before the person changed anything in it. */
const before = new WeakMap<Element, { about: string; from: string }>();
/** Notes each field the person types in or chooses (the shell installs it once). */
export function watchTyping(): () => void {
  const note = (e: Event) => {
    const el = e.target; if (!(el instanceof Element) || isSearch(el)) return;
    const dialog = el.closest(DIALOG); const text = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !isTick(el));
    if (dialog && !before.has(dialog)) { const from = text || el instanceof HTMLButtonElement ? "" : el.id; before.set(dialog, { about: aboutDialog(dialog, from, text ? el as HTMLInputElement : null), from }); }
    (text ? typed : chosen).add(el);
  };
  document.addEventListener("input", note, true); document.addEventListener(CHOICE_EVENT, note, true);
  return () => { document.removeEventListener("input", note, true); document.removeEventListener(CHOICE_EVENT, note, true); };
}
/** What a dialog is about: its words and the values of its fields, as one short number. `from` is left out; `typing` is the field whose first
 *  character has just been typed, so its value before that counts. */
function aboutDialog(dialog: Element, from: string, typing: HTMLInputElement | HTMLTextAreaElement | null = null): string {
  const words = dialog.cloneNode(true) as Element; words.querySelectorAll('button, input, textarea, select, [role="listbox"], [role="alert"], [role="status"]').forEach((x) => x.remove());
  const shows = [(words.textContent ?? "").replace(/\s+/g, " ").trim()];
  dialog.querySelectorAll<Field | HTMLButtonElement>(FIELDS).forEach((el) => { if (el.id !== from && !isSecret(el) && !isSearch(el)) shows.push(`${el.id}=${el === typing ? typing.defaultValue : valueOf(el)}`); });
  let h = 5381; for (const c of shows.join("\n")) h = (Math.imul(h, 33) ^ c.codePointAt(0)!) >>> 0;
  return h.toString(36);
}
/** Whether something on the page must not be disturbed: a form with unsaved changes, text typed and not saved, a field being typed in, or a
 *  dialog. The page reads its records again by itself only when there is none (lib/refresher.ts). */
export function workInProgress(): boolean {
  if (openDrafts > 0 || document.querySelector('[role="dialog"]')) return true;
  const at = document.activeElement; if (at instanceof HTMLTextAreaElement || (at instanceof HTMLInputElement && !isTick(at))) return true;
  return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].some((el) => !isSearch(el) && !!el.value && (typed.has(el) || !!el.closest(".field.prefilled")));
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
  document.querySelectorAll<Field | HTMLButtonElement>(FIELDS).forEach((el) => { if (!isTick(el) && (typed.has(el) || chosen.has(el)) && sent.has(valueOf(el).trim())) { typed.delete(el); chosen.delete(el); } });
}

/** The fields that can be kept. The shared list (components/ui Listbox) is a button that names its value. */
const FIELDS = "input[id], textarea[id], select[id], button[id][data-lb-value]";
const valueOf = (el: Field | HTMLButtonElement): string => el.dataset?.lbValue ?? (isTick(el) ? String((el as HTMLInputElement).checked) : el.value);
/** Never kept and never filled in, whatever the person typed. */
const isSecret = (el: Element): boolean => SENSITIVE.test(el.id) || SENSITIVE_USE.test(el.getAttribute("autocomplete") ?? "") || /^(password|hidden|file)$/.test((el as HTMLInputElement).type ?? "") || !!el.closest("[data-no-draft]");
/** The values of the page's own form fields, by id (never the sensitive ones, nor one that only shows something to copy). `all` false: only
 *  the ones the person typed in. Of a field they did not change, only a text is of use: it may fill an empty one. */
export function captureFields(root: ParentNode | null = typeof document === "undefined" ? null : document.getElementById("content"), all = true): Record<string, string> { return capture(root, all).fields; }
function capture(root: ParentNode | null, all: boolean): { fields: Record<string, string>; own: string[]; of?: string } {
  const out: { fields: Record<string, string>; own: string[]; of?: string } = { fields: {}, own: [] };
  if (!root) return out;
  const take = (el: Field | HTMLButtonElement, own: boolean) => {
    if (Object.keys(out.fields).length >= MAX_FIELDS || isSecret(el) || isSearch(el)) return;
    const v = valueOf(el); if (!own && (isTick(el) || el.dataset?.lbValue !== undefined || el.type === "select-one" || !v)) return;
    out.fields[el.id] = v.slice(0, MAX_CHARS); if (own) out.own.push(el.id); out.of ??= recordOf(el);
  };
  const els = [...root.querySelectorAll<Field | HTMLButtonElement>(FIELDS)]; const mineOnly = (el: Element) => (all ? isOwn(el) : typed.has(el));
  els.forEach((el) => { if (mineOnly(el)) take(el, true); }); // first, so a long page never leaves out what the person typed
  if (all) els.forEach((el) => { if (!mineOnly(el) && !el.disabled && !(el as HTMLInputElement).readOnly) take(el, false); });
  return out;
}
/** The record a part of the page shows, when the address does not name it. */
const recordOf = (el: Element): string | undefined => (el.closest("[data-draft-of]") as HTMLElement | null)?.dataset?.draftOf || undefined;

/** The open dialog, when the person typed in it. */
function typedDialog(): Resume["dialog"] {
  const el = document.querySelector(DIALOG);
  if (!el || !capture(el, false).own.length) return undefined;
  const { fields, own } = capture(el, true); return { title: el.getAttribute("aria-label") ?? "", ...(before.get(el) ?? { about: "", from: "" }), fields, own };
}
/** What to keep, read while the page is still on screen. `version`: the version of the record an address names (services/ws.ts). */
export function snapshot(version?: (path: string) => number | null): Omit<Resume, "why" | "at"> {
  const owner = ownerKey(); const c = owner ? capture(document.getElementById("content"), openDrafts > 0) : null; const has = !!c && Object.keys(c.fields).length > 0;
  return { path: window.location.pathname + window.location.search, who: personKey(), owner: owner || undefined, ...(has ? { fields: c.fields, own: c.own, of: c.of } : {}), dialog: owner ? typedDialog() : undefined,
    v: version?.(c?.of ? `/ws/record/${encodeURIComponent(c.of)}` : window.location.pathname) ?? undefined };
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
  const { n, left } = putBack(r.fields ?? {}, r.own ?? [], r.of); const waits = !last && Object.keys(left).length > 0;
  if (!waits && !r.dialog) clearResume(); else save({ ...r, fields: waits ? left : undefined });
  return n;
}
/** The title of the dialog whose text waits on this page. */
export const keptDialog = (path: string): string | null => { const r = peekResume(); return r && mine(r) && r.owner && r.path === path && r.dialog ? r.dialog.title : null; };
/** The record the waiting text belongs to, when the page's address does not name it: the page opens it again. */
export const keptRecord = (path: string): string | null => { const r = peekResume(); return r && mine(r) && r.owner && r.path === path ? r.of ?? null : null; };
/** Whether the record was changed after the text was typed. */
export function changedSince(version: (path: string) => number | null): boolean {
  const r = peekResume(); if (r?.v === undefined) return false;
  const now = version(r.of ? `/ws/record/${encodeURIComponent(r.of)}` : r.path.split("?")[0]); return now !== null && now > r.v;
}
/** The person opened a dialog again: "back" when it is the same one, showing the same, and its text is in it (the record is then deleted).
 *  "other": a dialog of that name that shows something else; the text goes in only when the person asks (`asked`). */
export function restoreDialog(path: string, asked = false): "back" | "other" | null {
  const title = keptDialog(path); if (title === null) return null;
  const el = document.querySelector(DIALOG); const kept = peekResume()!.dialog!;
  if (el?.getAttribute("aria-label") !== title || !Object.keys(kept.fields).some((id) => el.querySelector(`#${CSS.escape(id)}`))) return null;
  if (!asked && (before.has(el) || !kept.about || aboutDialog(el, kept.from) !== kept.about)) return "other";
  clearResume(); putBack(kept.fields, kept.own ?? []); return "back";
}
const save = (r: Resume) => { try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch { clearResume(); } };
/** Puts these values into the fields that are on screen; `left`: the ones whose field is not, or is part of another record. */
function putBack(fields: Record<string, string>, own: string[], of?: string): { n: number; left: Record<string, string> } {
  let n = 0; const left: Record<string, string> = {};
  for (const [id, v] of Object.entries(fields)) {
    if (SENSITIVE.test(id) || typeof v !== "string") continue;
    const el = document.getElementById(id) as Field | HTMLButtonElement | null;
    if (!el || recordOf(el) !== of && recordOf(el) !== undefined) { left[id] = v; continue; }
    if (isSecret(el)) continue;
    if (!own.includes(id) && (el.value || isTick(el) || el instanceof HTMLButtonElement || el instanceof HTMLSelectElement)) continue; // the page's own value stays
    if (own.includes(id)) chosen.add(el); // still unsaved
    if (el instanceof HTMLButtonElement) { if (el.dataset.lbValue !== undefined && el.dataset.lbValue !== v) { el.dispatchEvent(new CustomEvent(RESTORE_EVENT, { detail: v })); n++; } continue; }
    if (isTick(el)) { if (String((el as HTMLInputElement).checked) !== v) { (el as HTMLInputElement).click(); n++; } continue; }
    if (el.value === v) continue;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    n++;
  }
  return { n, left };
}
/** Whether any field the record names is on the page now. */
export const keptFieldsHere = (): boolean => Object.keys(peekResume()?.fields ?? {}).some((id) => { const el = document.getElementById(id); return !!el && (recordOf(el) ?? peekResume()?.of) === peekResume()?.of; });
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
