/* Vendor assessment portal service (external, unauthenticated-facing). Every function is a viaApi stub.
 * The attempt counters (3 email / 5 code) below are CLIENT-SIDE DEMO STATE ONLY. A real server must count per invite token AND per IP/device,
 * persist the count, void the token server-side, and answer unknown/expired/voided/mismatched with the same wording and timing.
 * The entered email and code are sent only in the request body, are never logged, stored, or put in a URL, and no wsLog (workspace audit) is used here:
 * reference ids and event names only. The real API takes the invite token from the path/cookie set at link open, never from a query string. */
import invite from "@/features/vendorportal/data/vendorInviteSeed.json";
import { isEmail } from "@/lib/security";
import { mailType, maskEmail, newRef, type Answers, type VendorQuestion } from "@/features/vendorportal/lib/vendorSubmission";
import { apiFetch, viaApi } from "@/services/http";
import { newSecret, otpauthUri, totpAt, verifyTotp } from "@/lib/totp";
import { MFA } from "@/lib/accountSecurity";
import { generateRecoveryCodes } from "@/lib/me";
import { sessionSeen } from "@/features/vendorportal/lib/idle";

export type EmailStatus = "ok" | "invalid" | "personal" | "temporary" | "unverified" | "dead";
export interface VerifyEmailResult { status: EmailStatus; masked?: string }
export type CodeStatus = "ok" | "wrong" | "dead";
/** GAP-055: what the second step is after the emailed code: add an authenticator app (none yet), or enter its code. */
export type SecondStep = "enroll" | "challenge";
export type MfaResult = { ok: true; recoveryCodes?: string[]; recoveryLeft?: number } | { ok: false; error: string; ended?: boolean; /** the set-up on screen is over: it can start again */ expired?: boolean };
export interface DraftItems { answers: Answers; comments: Record<string, string>; fileNames: Record<string, string> }
export interface SubmitResult { ok: boolean; ref?: string; ver?: number }

const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });

/* ---- demo-only state ---- */
/** GAP-055 (demonstration build): the contact's authenticator lives in this page's memory, as the server keeps it per contact. `signedIn` is
 *  set only after the second step; drafts and submissions are refused before it (deny by default, as on the server). */
interface DemoMfa { secret: string; lastStep: number; codes: { code: string; used: boolean }[] }
const demo: { emailFails: number; codeFails: number; mfaFails: number; codeOk: boolean; signedIn: boolean; setup: string | null; mfa: DemoMfa | null } =
  { emailFails: 0, codeFails: 0, mfaFails: 0, codeOk: false, signedIn: false, setup: null, mfa: null };
const EVENTS: { event: string; at: number }[] = []; // reference/event names only, never PII
/** A new visit (sign out, or a new link): counters and the session reset; an authenticator already added stays, as it does on the server. */
export const resetVendorDemo = () => { demo.emailFails = 0; demo.codeFails = 0; demo.mfaFails = 0; demo.codeOk = false; demo.signedIn = false; demo.setup = null; EVENTS.length = 0; };
const TOO_MANY = "Too many wrong codes. Open the link from your email again later.";
const demoWrong = (): MfaResult => { demo.mfaFails += 1; if (demo.mfaFails >= MFA.TRIES) { resetVendorDemo(); return { ok: false, error: TOO_MANY, ended: true }; } return { ok: false, error: "That code is not correct." }; };
/** viaApi for a demonstration step that awaits (the authenticator check uses WebCrypto). */
const viaApiAsync = viaApi as unknown as <U>(mock: () => Promise<U>, real: () => Promise<U>) => Promise<U>;
const needSignedIn = () => { sessionSeen(); if (!demo.signedIn) throw new Error("Enter the code from your authenticator app first."); };

export function verifyEmail(email: string): Promise<VerifyEmailResult> {
  return viaApi<VerifyEmailResult>(() => {
    const em = String(email).trim().toLowerCase();
    if (!isEmail(em)) return { status: "invalid" };
    const t = mailType(em);
    if (t !== "work") return { status: t === "personal" ? "personal" : "temporary" };
    if (em !== invite.invitedEmail) {
      demo.emailFails += 1;
      return demo.emailFails >= 3 ? { status: "dead" } : { status: "unverified" };
    }
    return { status: "ok", masked: maskEmail(em) };
  }, () => post<VerifyEmailResult>("/vendor-portal/verify-email", { email }));
}

export function verifyCode(code: string): Promise<{ status: CodeStatus; mfa?: SecondStep }> {
  return viaApi<{ status: CodeStatus; mfa?: SecondStep }>(() => {
    if (code === "000000") { // demo: the only wrong code
      demo.codeFails += 1;
      return { status: demo.codeFails >= 5 ? "dead" : "wrong" };
    }
    demo.codeOk = true; demo.signedIn = false; demo.mfaFails = 0;
    return { status: "ok", mfa: demo.mfa ? "challenge" : "enroll" }; // GAP-055: the emailed code opens nothing yet
  }, () => post<{ status: CodeStatus; mfa?: SecondStep }>("/vendor-portal/verify-code", { code }));
}

/** GAP-055: starts adding an authenticator app (a contact without one). The key is generated once and shown once. */
export function mfaEnroll(): Promise<{ secret: string; uri: string }> {
  return viaApi(() => {
    if (!demo.codeOk) throw new Error("Your session ended. Open the link from your email again.");
    if (demo.mfa) throw new Error("An authenticator app is already set up for this address. Enter its code.");
    demo.setup = newSecret(); return { secret: demo.setup, uri: otpauthUri(demo.setup, invite.invitedEmail) };
  }, () => post<{ secret: string; uri: string }>("/vendor-portal/mfa/enroll", {}));
}
/** Confirms the new app with a code from it; returns the recovery codes, once. */
export function mfaConfirm(code: string): Promise<MfaResult> {
  return viaApiAsync<MfaResult>(async () => {
    if (!demo.codeOk || !demo.setup) return { ok: false, error: "The set-up has expired. Start again.", expired: true };
    const step = await verifyTotp(demo.setup, code); if (step === null) return demoWrong();
    const codes = generateRecoveryCodes(MFA.RECOVERY_CODES);
    demo.mfa = { secret: demo.setup, lastStep: step, codes: codes.map((c) => ({ code: c.replace(/[^A-Z0-9]/gi, "").toUpperCase(), used: false })) }; demo.setup = null; demo.signedIn = true; demo.mfaFails = 0;
    return { ok: true, recoveryCodes: codes };
  }, () => post<MfaResult>("/vendor-portal/mfa/confirm", { code }).then((r) => ({ ...r, ok: true })));
}
/** The second step at each later sign-in: a code from the authenticator app (never one already used), or a recovery code. */
export function mfaVerify(code: string, recovery = false): Promise<MfaResult> {
  return viaApiAsync<MfaResult>(async () => {
    if (!demo.codeOk || !demo.mfa) return { ok: false, error: "Set up an authenticator app first." };
    if (recovery) {
      const n = code.replace(/[^A-Z0-9]/gi, "").toUpperCase(); const hit = demo.mfa.codes.find((c) => !c.used && c.code === n);
      if (!hit) return demoWrong();
      hit.used = true; demo.signedIn = true; demo.mfaFails = 0; return { ok: true, recoveryLeft: demo.mfa.codes.filter((c) => !c.used).length };
    }
    const step = await verifyTotp(demo.mfa.secret, code, demo.mfa.lastStep); if (step === null) return demoWrong();
    demo.mfa.lastStep = step; demo.signedIn = true; demo.mfaFails = 0; return { ok: true };
  }, () => post<MfaResult>("/vendor-portal/mfa/verify", { code, recovery }).then((r) => ({ ...r, ok: true })));
}
/** Demonstration build only: the code the contact's authenticator app would show now (there is no phone in a demo). */
export const demoCurrentCode = async (): Promise<string> => { const s = demo.setup ?? demo.mfa?.secret; return s ? totpAt(s, Date.now()) : ""; };
export const demoSignedIn = () => demo.signedIn;
/** Demonstration build: the portal's one contact as the company holds it (the invited address), and whether an authenticator app is set up. */
export const demoPortalContact = () => ({ email: invite.invitedEmail, vendor: invite.vendorSubject.split(",")[0], mfa: !!demo.mfa });
/** Demonstration build, as the server's approved reset (server/vendorportal.ts resetContactMfa): the app's key and every recovery code are
 *  removed, and the contact's open portal session ends; they add an app again at their next sign-in. False when there is nothing to reset. */
export function demoResetContactMfa(email: string): boolean {
  if (String(email).trim().toLowerCase() !== invite.invitedEmail || !demo.mfa) return false;
  demo.mfa = null; demo.setup = null; demo.codeOk = false; demo.signedIn = false; demo.mfaFails = 0;
  return true;
}

export function saveDraft(d: DraftItems): Promise<{ ok: boolean }> {
  return viaApi(() => { needSignedIn(); return { ok: true }; }, () => post<{ ok: boolean }>("/vendor-portal/draft", d));
}

export function submit(d: DraftItems): Promise<SubmitResult> {
  return viaApi<SubmitResult>(() => { needSignedIn(); return { ok: true, ref: newRef(), ver: 1 }; }, () => post<SubmitResult>("/vendor-portal/submit", d));
}

export function submitClarification(d: DraftItems & { ref: string; ver: number }): Promise<SubmitResult> {
  return viaApi<SubmitResult>(() => { needSignedIn(); return { ok: true, ref: d.ref, ver: d.ver + 1 }; }, () => post<SubmitResult>("/vendor-portal/clarification", d));
}

export function recordView(step: string): Promise<void> {
  return viaApi<void>(() => { EVENTS.push({ event: "view:" + step, at: Date.now() }); }, async () => { await post<void>("/vendor-portal/view", { step }); });
}

/** Questions the reviewer reopened (demo: from seed). A real API returns this per submission version. */
export const reopenedIds = (qs: VendorQuestion[], map: Record<string, string>) => qs.filter((q) => map[q.id]).map((q) => q.id);
