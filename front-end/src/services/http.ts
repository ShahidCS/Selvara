/* HTTP client. The prototype made no network calls, so everything defaults to "mock" mode (in-memory seeded data).
 * Set NEXT_PUBLIC_API_MODE=http and NEXT_PUBLIC_API_BASE_URL to call a real API. No secrets here; credentials come from the
 * session cookie (credentials: "include"), never from client code or the repo. */
import { guardedWrite } from "@/lib/submitGuard";
import { effectiveZone } from "@/lib/timeZone";
import { COMPANY_CHANGED, COMPANY_HEADER } from "@/lib/companyHeader";
import { pageCompany } from "@/lib/pageCompany";
export const API_MODE = (process.env.NEXT_PUBLIC_API_MODE || "mock") as "mock" | "http";
export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || "").replace(/\/$/, "");
/** Whether calls go to the real API (as `viaApi` decides), for a service whose demonstration branch is asynchronous. */
export const apiLive = (): boolean => API_MODE === "http" && !!API_BASE;

/** `code`: a machine-readable reason some refusals carry (WS3: STEP_UP_REQUIRED, STEP_UP_NO_FACTOR), so a screen can react to it. `purpose`
 *  (BP-029): with STEP_UP_REQUIRED, the one change the confirmation is for: apiFetch asks for it and sends the change again.
 *  `body`: the refusal's whole answer, for a screen that shows more than its message (a conflict: the answers as they are saved now). */
export class ApiError extends Error { constructor(public status: number, message: string, public code?: string, public purpose?: string, public body?: unknown) { super(message); } }

/* EDGE-10, EDGE-11: a dropped connection (airplane mode) or a server that does not answer in time is said plainly, never as a generic failure
   and never as an endless spinner. The message says to check before retrying, since a change may have been saved before the answer was lost. */
export const OFFLINE_MSG = "The connection dropped before Selvara answered. Check your connection, then check whether your change was saved before trying again.";
export const TIMEOUT_MSG = "Selvara did not answer in time. Check your connection, then check whether your change was saved before trying again.";
/** Requests stop after this long: a little more than the server's own limit (maxDuration 60 s); uploads get longer. */
export const REQUEST_TIMEOUT_MS = 65_000; export const UPLOAD_TIMEOUT_MS = 120_000;
export class NetworkError extends ApiError { constructor(message: string) { super(0, message); this.name = "NetworkError"; } }
/** fetch with a time limit; a network failure or a timeout becomes a NetworkError with a message for people. */
/** EDGE-16: the viewer's IANA time zone, so the server counts "today" from the viewer's own day (times stay in UTC). WS7: the zone the
 *  screens show times in (the person's own choice, else the company's default, else the browser's). */
const timeZone = (): string => { try { return effectiveZone(); } catch { return ""; } };
/** ACC-13: every signed-in request, whatever it carries (JSON, a file's bytes, a download, an export), says which company its page was loaded
 *  for; the server refuses it when the session has moved to another company. Not on the sign-in calls, the vendor portal or the Trust Center:
 *  they have no company of the person's. A caller that acts on another company (a support session) names it itself. */
const NO_COMPANY = /^\/(auth|vendor-portal|trust|trust-public)(\/|$)/;
/** What the shell does when the server refuses because the session moved to another company (services/authApi.ts watchCompany). */
let companyMoved: (() => void) | null = null;
export const onCompanyMoved = (fn: (() => void) | null) => { companyMoved = fn; };
export async function netFetch(url: string, init: RequestInit, ms = REQUEST_TIMEOUT_MS): Promise<Response> {
  const tz = timeZone(); const headers = new Headers(init.headers); if (tz && !headers.has("X-Time-Zone")) headers.set("X-Time-Zone", tz);
  const own = pageCompany(); if (own && !headers.has(COMPANY_HEADER) && !NO_COMPANY.test(url.slice(API_BASE.length))) headers.set(COMPANY_HEADER, own);
  let res: Response;
  try { res = await fetch(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(ms) }); }
  catch (e) { throw new NetworkError((e as Error)?.name === "TimeoutError" ? TIMEOUT_MSG : OFFLINE_MSG); }
  if (res.status === 409 && own && headers.get(COMPANY_HEADER) === own) {
    let code: unknown; try { code = (await res.clone().json() as { code?: unknown } | null)?.code; } catch { /* no JSON body: another refusal */ }
    if (code === COMPANY_CHANGED && own === pageCompany()) companyMoved?.();
  }
  return res;
}
/** The server refused because the session moved to another company: the page keeps what it shows (the shell says so). */
export const isCompanyMoved = (e: unknown): boolean => e instanceof ApiError && e.code === COMPANY_CHANGED;

/** BP-029: asks the person to confirm it is them for one change (components/kit/StepUp.tsx IdentityHost); a token, or null when they cancel. */
type Confirmer = (purpose: string) => Promise<string | null>;
let confirmer: Confirmer | null = null;
export const onStepUpNeeded = (fn: Confirmer | null) => { confirmer = fn; };
export const confirmIdentity = (purpose: string): Promise<string | null> => (confirmer ? confirmer(purpose) : Promise.resolve(null));
/** A change the server wants confirmed (every privileged approval, role or duty change, whichever screen sent it) is confirmed, then sent
 *  again once with the token. Cancelled: the server's own refusal stands. */
async function sendConfirmed<T>(path: string, init: RequestInit): Promise<T> {
  try { return await fetchJson<T>(path, init); }
  catch (e) {
    if (!(e instanceof ApiError && e.code === "STEP_UP_REQUIRED" && e.purpose)) throw e;
    const token = await confirmIdentity(e.purpose); if (!token) throw e;
    return fetchJson<T>(path, { ...init, body: JSON.stringify({ ...(init.body ? JSON.parse(String(init.body)) as object : {}), stepUp: token }) });
  }
}
/** EDGE-11: writes still in flight, by method, path and body. A second identical write (a double click, a repeated Enter) gets the
 *  first one's answer instead of reaching the server again. Entries leave when the request ends. */
const inFlight = new Map<string, Promise<unknown>>();
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (API_MODE !== "http" || !API_BASE) throw new ApiError(0, "API is in mock mode");
  const method = (init.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || (init.body !== undefined && init.body !== null && typeof init.body !== "string")) return fetchJson<T>(path, init);
  const key = `${method} ${path} ${init.body ?? ""}`;
  const same = inFlight.get(key); if (same) return same as Promise<T>;
  const p = guardedWrite(() => sendConfirmed<T>(path, init)).then((x) => { if (changeSaved && init.body) changeSaved(JSON.parse(String(init.body))); return x; }).finally(() => inFlight.delete(key));
  inFlight.set(key, p); return p;
}
/** A8: what the shell does when the server no longer accepts the member session (keeps the page and the open form, then goes to sign-in).
 *  Not for the sign-in calls themselves (a wrong password is also a 401) or the vendor portal's own visitor session. */
let sessionEnded: (() => void) | null = null;
export const onSessionEnded = (fn: (() => void) | null) => { sessionEnded = fn; };
/** What the shell does when a change was saved: the text it carried is no longer unsaved (lib/sessionEnd.ts noteSaved). */
let changeSaved: ((body: unknown) => void) | null = null;
export const onChangeSaved = (fn: ((body: unknown) => void) | null) => { changeSaved = fn; };
const MEMBER_401 = (path: string) => !/^\/(auth|vendor-portal|trust)(\/|$)/.test(path);
async function fetchJson<T>(path: string, init: RequestInit): Promise<T> {
  const res = await netFetch(`${API_BASE}${path}`, {
    ...init, credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/json", ...(init.headers || {}) },
  });
  if (res.status === 401 && MEMBER_401(path)) sessionEnded?.();
  if (!res.ok) { let m = `${res.status} ${res.statusText}`; let code: string | undefined; let purpose: string | undefined; let body: unknown; try { const j = await res.json(); body = j; if (j && typeof j.error === "string") m = j.error; if (j && typeof j.code === "string") code = j.code; if (j && typeof j.purpose === "string") purpose = j.purpose; } catch { /* no JSON body */ } throw new ApiError(res.status, m, code, purpose, body); }
  // 202 Accepted comes with a body (a pending approval) or with none (a request to join, a reset or sign-in link: the same answer whatever
  // happened): an empty one is not an error
  if (res.status === 202) return (await res.json().catch(() => undefined)) as T;
  return (res.status === 204 ? undefined : await res.json()) as T;
}
/** Run `mock()` in mock mode, else call the API. Keeps the UI synchronous-feeling in mock mode. */
export async function viaApi<T>(mock: () => T | Promise<T>, real: () => Promise<T>): Promise<T> {
  return API_MODE === "http" && API_BASE ? real() : mock();
}
