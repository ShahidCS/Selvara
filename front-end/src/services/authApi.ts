/* Sign-in, MFA, password reset and account security, the way the pages call them. Mock mode (the public demonstration) runs the browser-side flow in
   lib/session.ts. Production (NEXT_PUBLIC_API_MODE=http) calls the server, which owns every rule: accounts, password hashing (Argon2id), MFA secrets,
   recovery codes, lockout, network blocking, sessions (Secure, HttpOnly, SameSite=Strict cookie) and the audit log. The contract is listed in
   docs/security/CONTROLS.md ("Authentication API contract"). Demo accounts do not exist in production. */
import { RECOVERY_BAD } from "@/lib/passwordRecovery";
import * as local from "@/lib/session";
import { ChallengeRequired, SIGNIN_FAILED, type SignInResult, type SignInStep } from "@/lib/session";
import { acct, activeSessions, issueChallenge, MFA, noticesFor, solveChallenge } from "@/lib/accountSecurity";
import { appStore as store } from "@/lib/store";
import { createPasskey } from "@/lib/webauthn";
import { THROTTLED_MSG } from "@/lib/credentials";
import { API_BASE, API_MODE, ApiError, apiFetch, onCompanyMoved } from "./http";
import { companyTag } from "@/lib/companyHeader";
import { companyChange, pageCompany, sessionCompanyIs } from "@/lib/pageCompany";
import { setZones } from "@/lib/timeZone";
import { setDutyMods } from "@/lib/rbac";
import { AUDITOR_READ_MODS } from "@/lib/duties";

/** Mock mode runs `mock` (sync or async); production calls `real`. */
const mode = <T,>(mock: () => T | Promise<T>, real: () => Promise<T>): Promise<T> => (API_MODE === "http" && API_BASE ? real() : Promise.resolve().then(mock));

export interface Company { ref: string; name: string }
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
/** Server answers are mapped to the same messages the demo shows; details stay on the server. */
function mapError(e: unknown): never {
  if (e instanceof ApiError) {
    if (e.status === 428) throw new ChallengeRequired();
    if (e.status === 401) throw new Error(SIGNIN_FAILED);
    if (e.status === 423 || e.status === 429) throw new Error(THROTTLED_MSG);
    if (e.status === 403) throw new Error("Sign-in from your network is blocked. Ask your administrator to contact platform support.");
  }
  throw e instanceof Error ? e : new Error("Something went wrong. Please try again.");
}
const call = async <T,>(fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (e) { return mapError(e); } };
/** Production: sign-ins this tab has completed (the code, recovery code or passkey step). A session check that was still waiting when one
 *  completed answers for the session before it, so its answer changes nothing (confirmSession): a late 401 or time-out would sign the person
 *  straight out again, and a late success could put back another account's role. A check can be waiting while the person signs in: the
 *  shell's, when it sent a fresh browser to /login, or the sign-in page's own on a page loaded straight onto /login. */
let signIns = 0;
/** Production: whether this page load has asked the server about its session yet (answered or not). The shell asks when it mounts; the sign-in
 *  page, outside the shell, asks only when nothing has, that is when the page was loaded straight onto /login. */
let asked = false;
export const sessionAsked = (): boolean => asked;
/** Production: whether the server has confirmed this browser's session during this page load, and nothing has ended it since. What the browser
 *  remembers from an earlier load is not this: the sign-in page discards that and asks, but it keeps an answer the server has just given. */
let confirmedHere = false;
export const sessionConfirmed = (): boolean => confirmedHere;

/* ACC-13: the tabs of a browser share one session, so switching company, or signing in again, in one of them moves them all. The tab that did it
   tells the others, which then say so and ask to be reloaded (components/shell/CompanyChanged.tsx); the server refuses their requests anyway. */
interface CompanyMessage { ref: string | null; name: string | null; roleId: string | null }
let channel: BroadcastChannel | null = null;
const tabs = () => { if (!channel && typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel("selvara-company"); return channel; };
const tellTabs = (company: Company | null | undefined, roleId: string) => { try { tabs()?.postMessage({ ref: company?.ref ?? null, name: company?.name ?? null, roleId } satisfies CompanyMessage); } catch { /* the server still refuses, and the tab then asks */ } };
/** This tab is switching company itself: a refusal of a request already on its way is expected, and the page reloads next. */
let switching = false;
let checking: Promise<void> | null = null; let checkedAt = 0;
/** Asks the server where the session is now (the name for the message, or that the page is current again). */
function checkCompany(): Promise<void> {
  if (!confirmedHere || switching) return Promise.resolve();
  checkedAt = Date.now();
  return checking ??= apiFetch<{ roleId: string; company?: Company | null }>("/auth/session")
    .then((r) => { if (!switching) sessionCompanyIs(r.company?.ref ?? null, r.company?.name ?? null, r.roleId); }, () => undefined) // no answer: what is on screen stays
    .finally(() => { checking = null; });
}
const CHECK_EVERY_MS = 10_000;
/** The shell watches while it is open: the other tabs' messages, the server's refusals, and coming back to this tab. Returns the clean-up. */
export function watchCompany(): () => void {
  if (API_MODE !== "http" || typeof window === "undefined") return () => undefined;
  const t = tabs(); const onMessage = (e: MessageEvent<CompanyMessage>) => { const m = e.data; if (confirmedHere && m && typeof m === "object") sessionCompanyIs(m.ref ?? null, m.name ?? null, m.roleId ?? null); };
  const back = () => { if (document.visibilityState === "visible" && Date.now() - checkedAt > CHECK_EVERY_MS) void checkCompany(); };
  t?.addEventListener("message", onMessage); document.addEventListener("visibilitychange", back); window.addEventListener("pageshow", back);
  onCompanyMoved(() => { if (switching || !confirmedHere) return; if (!companyChange.get().now) companyChange.set({ now: { name: null, roleId: null } }); void checkCompany(); });
  return () => { t?.removeEventListener("message", onMessage); document.removeEventListener("visibilitychange", back); window.removeEventListener("pageshow", back); onCompanyMoved(null); };
}

/** The proof-of-work check. Production: the server issues the seed and verifies the answer. */
export async function solveSignInChallenge(): Promise<{ seed: string; nonce: number }> {
  const c = await mode(() => issueChallenge(), () => call(() => post<{ seed: string; digits: number }>("/auth/challenge", {})));
  return { seed: c.seed, nonce: await solveChallenge(c.seed, c.digits) };
}
export const signIn = (email: string, password: string, challenge?: { seed: string; nonce: number }) =>
  mode(() => local.signIn(email, password, challenge), () => afterSignOut().then(() => call(() => post<SignInStep>("/auth/sign-in", { email, password, challenge }))));
export async function completeSignIn(ticket: string, code: string, opts: { recovery?: boolean } = {}): Promise<SignInResult> {
  return mode(() => local.completeSignIn(ticket, code, opts), async () => {
    const r = await call(() => post<SignInResult & { who: string | null; company?: Company | null; closing?: { exportUntil: number }; me?: string }>("/auth/sign-in/verify", { ticket, code, recovery: !!opts.recovery }));
    signIns += 1; local.applyServerSession(r.roleId, r.who, r.company ?? null, undefined, r.closing ?? null, r.me ?? null); tellTabs(r.company, r.roleId); return r; // the shell then confirms the session, which also lists the companies
  });
}
/** Passkey step (super admins), or a passkey used instead of the code (everyone else, GAP-076). Production: POST /auth/sign-in/passkey; the
 *  server holds the challenge and the public keys. After the passkey, a super admin who also added an authenticator app gets the code step
 *  (`step: "mfa"`) instead of a session. */
export type PasskeyOutcome = SignInResult | Extract<SignInStep, { step: "mfa" }>;
export async function completePasskey(ticket: string, p: Parameters<typeof local.completePasskey>[1]): Promise<PasskeyOutcome> {
  return mode(() => local.completePasskey(ticket, p), async () => {
    const r = await call(() => post<PasskeyOutcome & { who?: string | null; company?: Company | null; closing?: { exportUntil: number }; me?: string }>("/auth/sign-in/passkey", { ticket, ...p }));
    if ("step" in r) return r;
    signIns += 1; local.applyServerSession(r.roleId, r.who ?? null, r.company ?? null, undefined, r.closing ?? null, r.me ?? null); tellTabs(r.company, r.roleId); return r; // a member may be in a closing company (GAP-077)
  });
}
/** SSO phase S2b: single sign-on is a production service (the server talks to the company's identity provider); the demonstration has none. */
export const ssoAvailable = (): boolean => API_MODE === "http" && !!API_BASE;
const ssoMessage = (e: unknown, fallback: string): never => { throw new Error(e instanceof ApiError && e.message ? e.message : e instanceof Error && e.message ? e.message : fallback); };
/** Starts single sign-on for a work email: the address of the company's identity provider, where the browser goes next. */
export async function ssoStart(email: string): Promise<string> {
  if (!ssoAvailable()) throw new Error("Single sign-on is not available in the demonstration.");
  await afterSignOut();
  try { return (await post<{ url: string }>("/auth/sso/start", { email })).url; } catch (e) { return ssoMessage(e, "Could not start single sign-on."); }
}
/** The browser is back from the identity provider (`query`: the callback page's query string). Answers the second step, a finished sign-in
 *  (the session is applied here), or, for an admin's connection test, its result. */
export type SsoOutcome = { kind: "step"; step: SignInStep } | { kind: "signedIn" } | { kind: "test"; test: { ok: boolean; detail: string; email: string; name: string; mfa: boolean } };
export async function ssoCallback(query: string): Promise<SsoOutcome> {
  let r: (SignInStep | (SignInResult & { who: string | null; company?: Company | null; closing?: { exportUntil: number }; me?: string }) | { test: Extract<SsoOutcome, { kind: "test" }>["test"] });
  try { r = await post<typeof r>("/auth/sso/callback", { query }); } catch (e) { return ssoMessage(e, "Could not finish single sign-on."); }
  if ("test" in r) return { kind: "test", test: r.test };
  if ("step" in r) return { kind: "step", step: r };
  signIns += 1; local.applyServerSession(r.roleId, r.who, r.company ?? null, undefined, r.closing ?? null, r.me ?? null); tellTabs(r.company, r.roleId); return { kind: "signedIn" };
}
/* ---------- email-first sign-in, sign-in links and the invitation page's context (CONTROLS AUTH-30, AUTH-31) ---------- */
/** Which first step the page shows for this address: the company's single sign-on or the password. The server decides by the address's
 *  domain alone; the demonstration build has no single sign-on. A failed lookup shows the password step: it never blocks a sign-in. */
export const signInMethod = (email: string): Promise<"sso" | "password"> =>
  mode<"sso" | "password">(() => "password", () => post<{ method: "sso" | "password" }>("/auth/sign-in/method", { email }).then((r) => (r.method === "sso" ? "sso" : "password"), () => "password"));
/** Asks for a sign-in link. Production answers the same whatever happens and returns no token (it goes only by email); the demonstration
 *  build returns what the email would contain. */
export const requestMagicLink = (email: string): Promise<{ token: string | null }> =>
  mode<{ token: string | null }>(() => local.requestMagicLink(email), () => call(() => post<void>("/auth/magic-link/request", { email })).then(() => ({ token: null })));
/** Opens a sign-in link (single use): the answer is the second step, never a session. */
export const openMagicLink = (token: string): Promise<SignInStep> =>
  mode(() => local.openMagicLink(token), () => afterSignOut().then(() => call(() => post<SignInStep>("/auth/magic-link/verify", { token }))));
export interface InviteContext { company: string; role: string; invitedBy: string; expiresAt: number }
/** The invitation is open but cannot be accepted now; `refused` says why and what to do. */
export interface InviteRefused { refused: string }
/** What the invitation page shows before the person accepts (production only): "invalid" when the server says the link is not valid or has
 *  expired; null when it could not be asked (the network, a limit), in which case the page shows the form without the details. */
export const inviteContext = (token: string): Promise<InviteContext | InviteRefused | "invalid" | null> =>
  mode<InviteContext | InviteRefused | "invalid" | null>(() => null, () => post<InviteContext>("/auth/invitations/context", { token }).then((r) => r, (e: unknown) => (e instanceof ApiError && e.status === 404 ? "invalid" : e instanceof ApiError && e.status === 409 ? { refused: e.message } : null)));
/** The support address the operator published for people who cannot sign in, or null (none, or it could not be asked). */
export const supportContact = (): Promise<string | null> => mode<string | null>(() => null, () => apiFetch<{ email: string | null }>("/auth/support-contact").then((r) => r.email, () => null));
export const requestToJoin = (input: local.JoinInput) => mode(() => local.requestToJoin(input), () => call(() => post<void>("/auth/join-requests", input)));
export const requestReset = (email: string) => mode(() => local.requestReset(email), () => call(() => post<void>("/auth/password/reset-request", { email })).then(() => ({ token: null })));
export const resetLinkValid = (token: string) => mode(() => local.resetLinkValid(token), () => call(() => apiFetch<{ valid: boolean }>(`/auth/password/reset/${encodeURIComponent(token)}`)).then((r) => r.valid));
export const completeReset = (token: string, code: string, password: string) => mode(() => local.completeReset(token, code, password), () => call(() => post<void>("/auth/password/reset", { token, code, password })));
/** An approved password recovery (lib/passwordRecovery.ts): whether its link still opens, then the new password. The demonstration sends no such links. */
export const recoveryLinkValid = (token: string) => mode(() => false, () => post<{ valid: boolean }>("/auth/account-recovery/check", { token }).then((r) => r.valid));
export const recoverPassword = (token: string, password: string) => mode<void>(() => { throw new Error(RECOVERY_BAD); }, () => call(() => post<void>("/auth/account-recovery", { token, password })));
export const reauthenticate = (password: string) => mode(() => local.reauthenticate(password), () => call(() => post<void>("/me/reauth", { password })));
export const changePassword = (current: string, next: string) => mode(() => local.changePassword(current, next), () => call(() => post<void>("/me/password", { current, next })));
export const regenerateRecoveryCodes = () => mode(() => local.regenerateRecoveryCodes(), () => call(() => post<{ codes: string[] }>("/me/recovery-codes", {})).then((r) => r.codes));
/** Production: the longest Sign out waits for the server before this tab signs out anyway. The server's reply can be slow (it ends the session,
 *  writes the audit entry and ends any elevation or support session, and the browser holds a reply that clears site data until it has done
 *  so); without a limit the page stayed where it was until the request timed out. The request still finishes in the background (keepalive). */
export const SIGN_OUT_WAIT_MS = 2_500;
/** A sign-out the server has not answered yet. Its reply clears the session cookie, so a new sign-in waits for it first: otherwise a late
 *  reply could end the session that sign-in just started. */
let pendingSignOut: Promise<void> | null = null;
const afterSignOut = (): Promise<void> => pendingSignOut ?? Promise.resolve();
export async function signOut(): Promise<void> {
  await mode(() => undefined, async () => {
    const req = apiFetch<void>("/auth/sign-out", { method: "POST", body: "{}", keepalive: true }).then(() => undefined, () => undefined);
    const tracked: Promise<void> = req.finally(() => { if (pendingSignOut === tracked) pendingSignOut = null; });
    pendingSignOut = tracked;
    await Promise.race([req, new Promise<void>((r) => setTimeout(r, SIGN_OUT_WAIT_MS))]);
  });
  confirmedHere = false; local.signOut();
}
/** The server's answer about this session (GET auth/session). */
interface SessionInfo { roleId: string; who: string | null; /** an opaque mark of the person (lib/pageCompany.ts) */ me?: string; company?: Company | null; companies?: (Company & { role: string })[]; closing?: { exportUntil: number }; timeZone?: { user: string | null; company: string | null }; duties?: string[] }
function applySession(r: SessionInfo) {
  setDutyMods((r.duties ?? []).includes("internal_auditor") ? AUDITOR_READ_MODS : []); // the Internal Auditor's read-only modules (0037)
  local.applyServerSession(r.roleId, r.who, r.company ?? null, r.companies ?? [], r.closing ?? null, r.me ?? null);
  setZones({ user: r.timeZone?.user ?? null, company: r.timeZone?.company ?? null }); // WS7: the zone times are shown in
}
/** Production: the server refused a module this page's role opens. When the person's role in this company has changed, the page takes the new
 *  role (services/ws.ts then loads the records it opens). No answer, or another company's: the role stays, and the server still refuses. */
export async function refreshRole(): Promise<void> {
  if (!confirmedHere || switching) return; const at = signIns;
  const r = await apiFetch<SessionInfo>("/auth/session").catch(() => null);
  if (r && r.roleId !== store.get().role && at === signIns && confirmedHere && !switching && companyTag(r.company?.ref) === pageCompany()) applySession(r);
}
/** Production: confirms the server session on load (the cookie is HttpOnly, so only the server knows). False means signed out.
 *  `ended` runs, before this tab signs out, only when the server answers 401 to a tab that was signed in: the server ended the session (idle,
 *  its limit, or ended elsewhere), so the sign-in page can say why. A network error, a time-out or any other answer is no such evidence and
 *  records nothing (it would say "Your session ended" when it may not have); a tab that was not signed in has no session to end.
 *  A sign-in this tab completed while the check was waiting is left as it is: the answer is about the session before it (see `signIns`). */
export async function confirmSession(ended?: () => void): Promise<boolean> {
  return mode(() => true, async () => {
    const at = signIns; asked = true;
    try {
      const r = await apiFetch<SessionInfo>("/auth/session");
      if (at !== signIns) return store.get().signedIn;
      // the frame mounted again (back from a page outside it) and the session has moved meanwhile: this page's records are another company's
      if (confirmedHere && pageCompany() !== null && pageCompany() !== companyTag(r.company?.ref)) { sessionCompanyIs(r.company?.ref ?? null, r.company?.name ?? null, r.roleId); return true; }
      applySession(r);
      confirmedHere = true;
      return true;
    }
    catch (e) {
      if (at !== signIns) return store.get().signedIn;
      // /auth/* answers are left out of the session-ended handler (services/http.ts MEMBER_401: a wrong password is a 401 too), so this check
      // says why itself; NetworkError is status 0
      if (e instanceof ApiError && e.status === 401 && store.get().signedIn) ended?.();
      confirmedHere = false; local.signOut(false); return false;
    }
  });
}

/** Production: moves this session to another company the person is an active member of. The server checks the membership again and returns the
 *  role there; the page then reloads so nothing from the previous company stays on screen. */
export async function switchCompany(ref: string): Promise<void> {
  switching = true;
  try {
    const r = await apiFetch<{ roleId: string; company: Company }>("/auth/company", { method: "POST", body: JSON.stringify({ company: ref }) });
    local.applyServerSession(r.roleId, store.get().who, r.company); tellTabs(r.company, r.roleId);
  } finally { switching = false; }
}

/** What the account page shows. Production: GET /me/security. */
export interface AccountView {
  email: string; person: string; demo: boolean;
  thisSignIn: { at: number; ip: string; device: string } | null;
  sessions: { id: string; device: string; ip: string; startedAt: number; current: boolean; expiresAt?: number }[];
  notices: { id: string; at: number; text: string }[];
  mfa: { enrolledAt: number; codesLeft: number } | null;
  passkeys: { id: string; label: string; createdAt: number }[];
  passkeyRequired: boolean;
  /** Authenticator apps (at most `authenticatorsMax`). The set-up key is never part of this view. */
  authenticators: { id: string; label: string; addedAt: number }[];
  authenticatorsMax: number;
  /** BP-029: signed in with single sign-on. `fresh`: within 5 minutes of it, so the first authenticator app, or a passkey, needs no password.
   *  `ownPassword`: single sign-on does not stand in for the password here, so recovery codes and passkeys ask for it with a second step
   *  (server/core.ts accountGate; the "Confirm it's you" prompt opens when the server asks). */
  sso?: { fresh: boolean; ownPassword?: boolean };
}
export function accountView(): Promise<AccountView | null> {
  return mode<AccountView | null>(() => {
    const me = local.currentAccount(); if (!me) return null;
    const a = acct(); const f = a.mfa[me.email];
    return {
      email: me.email, person: me.person, demo: local.isDemoAccount(me.email), thisSignIn: a.last[me.email] || null,
      sessions: activeSessions(me.email).map((x) => ({ id: x.id, device: x.device, ip: x.ip, startedAt: x.startedAt, current: x.id === a.current, expiresAt: x.expiresAt })),
      notices: noticesFor(me.email).slice(0, 20).map((n) => ({ id: n.id, at: n.at, text: n.text })),
      mfa: local.appsOf(f).length ? { enrolledAt: f!.enrolledAt, codesLeft: f!.codes.filter((c) => !c.used).length } : null,
      passkeys: (a.passkeys[me.email] || []).map((k) => ({ id: k.id, label: k.label, createdAt: k.createdAt })), passkeyRequired: local.needsPasskey(store.get().role),
      authenticators: local.appsOf(f).map((x) => ({ id: x.id, label: x.label, addedAt: x.addedAt })), authenticatorsMax: MFA.MAX_APPS,
    };
  }, () => call(() => apiFetch<AccountView>("/me/security")));
}
/** Add a passkey from the account page (password confirmed within 5 minutes). Production: POST /me/passkeys/options then POST /me/passkeys. */
export async function addPasskey(label = ""): Promise<void> {
  return mode(async () => { const o = local.startAddPasskey(); local.finishAddPasskey({ ...await createPasskey(o), label }); }, async () => {
    const o = await call(() => post<{ challenge: string; rpId: string; exclude: string[]; email: string; name: string }>("/me/passkeys/options", {}));
    const reg = await createPasskey(o); await call(() => post<void>("/me/passkeys", { ...reg, label }));
  });
}
export const removePasskey = (id: string) => mode(() => local.removePasskey(id), () => call(() => apiFetch<void>(`/me/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" })));

/* Authenticator apps from Your account. Production: POST /me/authenticators, /me/authenticators/verify, /me/authenticators/:id/remove. Each change
   needs the password again and a code from an app already in use (or, for a lost app, a recovery code). The set-up key comes back once. */
export interface AppSetup { secret: string; uri: string; label: string }
export const startAddAuthenticator = (o: { password: string; code: string; recovery?: boolean; label?: string; replaces?: string }) =>
  mode(() => local.startAddAuthenticator(o), () => post<AppSetup>("/me/authenticators", o));
export const confirmAddAuthenticator = (code: string) =>
  mode(() => local.confirmAddAuthenticator(code), () => post<{ recoveryCodes?: string[] }>("/me/authenticators/verify", { code }));
export const removeAuthenticator = (id: string, password: string, code: string) =>
  mode(() => local.removeAuthenticator(id, password, code), () => post<void>(`/me/authenticators/${encodeURIComponent(id)}/remove`, { password, code }));
