/* Server-only. WS3 (owner decision D10): a reusable step-up for sensitive actions, stronger than the password re-check (core.ts POST me/reauth):
   a fresh code from the person's authenticator app (with their password: Supabase verifies a code only within a password session, as removing
   an app does) or an assertion from one of their passkeys over a challenge issued for this session and this purpose (as the platform
   elevation's passkey step-up, admin.ts GAP-084).
   - A successful step-up returns a token: random, stored only as its SHA-256, bound to the session, the person and the purpose (the action,
     e.g. "export:access"), valid for STEP_UP_TTL_MS and used once (taken atomically when the action checks it, kvTake). A token presented for
     another action, another session or after it expired is refused and gone.
   - An authenticator code is accepted once (a replayed code within its window is refused), wrong passwords and codes count against the address
     and the account exactly as the other re-checks do, and each confirmation is audited (auth.step_up.confirmed, category Security).
   - Someone with neither an authenticator app nor a passkey is told to add one under Your account (409, STEP_UP_NO_FACTOR).
   - Entering another company from a session opened by single sign-on (lib/privilegedRequests.ts enterCompanyPurpose) needs the Selvara password
     with either second step, refuses while the account is locked, and is audited in the log of the company to be entered: the company whose
     single sign-on opened the session is not told which other companies the person belongs to. Nor is any company when the person switches:
     its log says that they entered from another company, or returned from one to the company the session began in (core.ts switchCompany).
   - The same password and second step protect recovery codes and passkeys for a person in several companies (core.ts accountGate). For both,
     only an authenticator app or passkey the account had before the session began counts: one added during it waits for the next sign-in.
   WS1 (delegation) reuses consumeStepUp with its own purposes: delegation:create, delegation:extend and delegation:end (lib/rulesWs.ts). */
import type { Ctx, Req, Res } from "./core";
import type { AuditRow, Deps, Profile, SessionRow } from "./types";
import { scalarText } from "./text";
import { verifyAssertion } from "@/lib/webauthn";
import { STEP_UP_NO_FACTOR, STEP_UP_TTL_MS, stepUpNoFactorMsg, validPurpose } from "@/lib/exportPolicy";
import { companyOfPurpose, FACTOR_TOO_NEW_MSG, ownPasswordNoFactorMsg, purposeNeedsPassword } from "@/lib/privilegedRequests";
import { logSecurityEvent } from "./errors";

type H = (d: Deps, r: Req) => Promise<Res>;
export interface StepUpHelpers {
  signed: (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => H;
  entry: (d: Deps, r: Req, p: Profile, a: Ctx["a"], action: string, target: string) => AuditRow;
  randomId: (bytes?: number) => string;
  sha256Hex: (s: string) => Promise<string>;
  /** The address is blocked (too many failures), and not a trusted network of a company this person is in. */ blocked: (d: Deps, ip: string, userId: string) => Promise<boolean>;
  /** The account is locked after too many wrong passwords or codes. */ locked: (d: Deps, email: string) => Promise<boolean>;
  /** A wrong password or code: counted against the address and the account, logged. */ fail: (d: Deps, r: Req, p: Profile) => Promise<void>;
}
export const STEP_UP = { NS: "step-up", CHALLENGE_NS: "step-up-ch", CODE_NS: "step-up-code", CLAIM_NS: "step-up-claim", CHALLENGE_TTL_MS: 2 * 60_000, CODE_TTL_MS: 3 * 60_000 } as const;
interface Token { sid: string; userId: string; purpose: string; exp: number; method: "totp" | "passkey" }
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max);
const ok = (body?: unknown): Res => ({ status: body === undefined ? 204 : 200, body });
const err = (status: number, error: string, code?: string): Res => ({ status, body: code ? { error, code } : { error } });
const bySso = (c: Pick<Ctx, "s">) => c.s.authMethod === "sso";
/** Opened by single sign-on, or by a method that was not recorded. */
export const notByPassword = (s: SessionRow): boolean => !!s.ssoConnection || (s.authMethod !== "password" && s.authMethod !== "magic");
/** Whether this session's sign-in does not stand in for the Selvara password: opened by single sign-on (or by a method not recorded), and
 *  the person belongs to several companies. A session opened by single sign-on counts in its connection's company only. A membership that can
 *  come back counts (directory.ts inSeveralCompanies). The rule only asks for more.
 *  "Forgot password" gives the password to someone who never set one and has an authenticator app; someone with a passkey only goes to Selvara
 *  support, who reset the second step, passkeys included, so that an app can be added at the next sign-in. */
export const ssoNotEnough = async (d: Deps, s: SessionRow): Promise<boolean> =>
  notByPassword(s) && (await d.dir.inSeveralCompanies(s.userId));
/** The person's authenticator apps and passkeys that may confirm `purpose`: all of them, or, with the password (purposeNeedsPassword), those
 *  added before the session began. `newer`: some were left out. */
async function factorsFor(d: Deps, c: Pick<Ctx, "s" | "p">, purpose: string) {
  const apps = await d.auth.listTotp(c.p.id); const keys = await d.store.passkeysOf(c.p.id);
  if (!purposeNeedsPassword(purpose)) return { apps, keys, newer: false };
  const before = (x: { createdAt: number }) => x.createdAt > 0 && x.createdAt < c.s.createdAt; const a = apps.filter(before); const k = keys.filter(before);
  return { apps: a, keys: k, newer: a.length + k.length < apps.length + keys.length };
}
const noFactor = async (d: Deps, purpose: string, c: Pick<Ctx, "s">, newer: boolean) =>
  err(409, newer ? FACTOR_TOO_NEW_MSG : purposeNeedsPassword(purpose) || (await ssoNotEnough(d, c.s)) ? ownPasswordNoFactorMsg(purpose) : stepUpNoFactorMsg(purpose, bySso(c)), STEP_UP_NO_FACTOR);
/** The access whose log records a confirmation: the session's, or for entering a company that company's; null when the person is not an
 *  active member of it. */
async function logAccess(d: Deps, c: Ctx, purpose: string): Promise<Ctx["a"] | null> {
  const ref = companyOfPurpose(purpose); if (ref === null) return c.a;
  const to = c.a.platform ? undefined : (await d.dir.companiesOf(c.p.id)).find((x) => x.company.ref === ref);
  return to ? { role: to.role, platform: false, company: to.company } : null;
}

/** Takes the step-up token for this action: true only when it was issued to this session and person, for exactly this purpose, and has not
 *  expired. The token is gone afterwards whatever the answer (single use). */
export async function consumeStepUp(d: Deps, c: Pick<Ctx, "s" | "p">, purpose: string, token: unknown, sha256Hex: (s: string) => Promise<string>): Promise<boolean> {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return false;
  const t = await d.store.kvTake<Token>(STEP_UP.NS, await sha256Hex(token));
  return !!t && t.sid === c.s.idHash && t.userId === c.p.id && t.purpose === purpose && t.exp > d.now();
}

export function stepUpRoutes(h: StepUpHelpers): Record<string, H> {
  /** The ways this person can step up, and for a passkey a challenge bound to this session and purpose (it replaces any earlier one). */
  const options = h.signed(async (d, r, c) => {
    const purpose = s(r.body.purpose, 80); if (!validPurpose(purpose) || !(await logAccess(d, c, purpose))) return err(400, "Unknown action.");
    const { apps, keys, newer } = await factorsFor(d, c, purpose); const totp = apps.length > 0;
    if (!totp && !keys.length) return noFactor(d, purpose, c, newer);
    const sso = { ...(bySso(c) ? { sso: true, ...((await ssoNotEnough(d, c.s)) ? { ownPassword: true } : {}) } : {}), ...(purposeNeedsPassword(purpose) ? { both: true } : {}) }; // the form says what to do without a Selvara password, and asks for it with a passkey
    if (!keys.length) return ok({ totp, passkey: false, ...sso });
    const challenge = h.randomId(32);
    await d.store.kvSet(STEP_UP.CHALLENGE_NS, c.s.idHash, { challenge, purpose, userId: c.p.id }, STEP_UP.CHALLENGE_TTL_MS);
    return ok({ totp, passkey: true, ...sso, challenge, rpId: d.site.rpId, allow: keys.map((k) => k.id), expiresAt: d.now() + STEP_UP.CHALLENGE_TTL_MS });
  });
  const confirm = h.signed(async (d, r, c) => {
    const purpose = s(r.body.purpose, 80); if (!validPurpose(purpose)) return err(400, "Unknown action.");
    const at = await logAccess(d, c, purpose); if (!at) return err(400, "Unknown action.");
    const withPassword = purposeNeedsPassword(purpose);
    if (await h.blocked(d, r.ip, c.p.id)) return err(403, "Too many failed attempts from this network. Try again later.");
    const method = r.body.method === "passkey" ? "passkey" : r.body.method === "totp" ? "totp" : null;
    if ((withPassword || method === "totp") && (await h.locked(d, c.p.email))) return err(423, "Too many attempts. Wait a few minutes, then try again.");
    if (!method) return err(400, "Choose your authenticator app or a passkey.");
    const { apps, keys, newer } = await factorsFor(d, c, purpose);
    const refused = async (status: number, msg: string, detail: string) => {
      logSecurityEvent({ event: "auth.step_up.failed", route: "POST me/step-up", status, ip: r.ip, userId: c.p.id }, d.now());
      await d.store.audit({ ...h.entry(d, r, c.p, at, "auth.step_up.refused", `${purpose}: ${detail}`), cat: "Security" });
      return err(status, msg);
    };
    if (method === "totp") {
      if (!apps.length) return noFactor(d, purpose, c, newer);
      const code = s(r.body.code, 20).trim();
      if (!/^\d{6}$/.test(code)) return err(400, "Enter the 6-digit code from your authenticator app.");
      const res = await d.auth.signInWithPassword(c.p.email, s(r.body.password, 1024));
      if (!res) { await h.fail(d, r, c.p); return refused(400, "That password is not correct.", "wrong password"); }
      const seen = `${c.p.id}:${await h.sha256Hex(code)}`;
      if (await d.store.kvGet(STEP_UP.CODE_NS, seen)) { await d.auth.signOut(res); return refused(400, "That code was already used. Wait for the next code from your app.", "code already used"); }
      const good = !!(await d.auth.verifyAnyTotp(res, code, apps.map((x) => x.id))); await d.auth.signOut(res);
      if (!good) { await h.fail(d, r, c.p); return refused(400, newer ? "That code is not correct. Use an authenticator app or passkey you had before you signed in." : "That code is not correct.", "wrong code"); }
      // two requests at once can both pass the check above: only the first to count the code (atomic, rate_hit) uses it
      if ((await d.store.hit(STEP_UP.CLAIM_NS, seen, STEP_UP.CODE_TTL_MS)) > 1) return refused(400, "That code was already used. Wait for the next code from your app.", "code already used");
      await d.store.kvSet(STEP_UP.CODE_NS, seen, 1, STEP_UP.CODE_TTL_MS);
    } else {
      const as = r.body.assertion as { id?: unknown; authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown } | undefined;
      const given = !!as && typeof as === "object" && [as.id, as.authenticatorData, as.clientDataJSON, as.signature].every((v) => typeof v === "string" && v.length > 0 && v.length <= 4096);
      if (withPassword) { // the password first: a passkey does not replace it here
        if (!s(r.body.password, 1024)) return err(400, "Enter your password.");
        const res = await d.auth.signInWithPassword(c.p.email, s(r.body.password, 1024));
        if (!res) { await h.fail(d, r, c.p); return refused(400, "That password is not correct.", "wrong password"); }
        await d.auth.signOut(res);
      }
      const ch = await d.store.kvTake<{ challenge: string; purpose: string; userId: string }>(STEP_UP.CHALLENGE_NS, c.s.idHash); // one try
      if (!given) return refused(400, "Your passkey could not be verified. Try again.", "no assertion");
      if (!ch || ch.userId !== c.p.id || ch.purpose !== purpose) return refused(403, "Your passkey could not be verified. Try again.", "no live challenge for this session and action");
      const a = as as { id: string; authenticatorData: string; clientDataJSON: string; signature: string };
      const key = keys.find((k) => k.id === a.id); if (!key) return refused(403, "Your passkey could not be verified. Try again.", `not a passkey of this account${withPassword ? " from before this session" : ""}`);
      const count = await verifyAssertion(a, { ...key }, { challenge: ch.challenge, origin: d.site.origin, rpId: d.site.rpId });
      if (count === null) return refused(403, "Your passkey could not be verified. Try again.", "the assertion did not verify");
      await d.store.updatePasskey(key.id, { signCount: count });
    }
    const token = h.randomId(32); const exp = d.now() + STEP_UP_TTL_MS;
    await d.store.kvSet(STEP_UP.NS, await h.sha256Hex(token), { sid: c.s.idHash, userId: c.p.id, purpose, exp, method } satisfies Token, STEP_UP_TTL_MS);
    await d.store.audit({ ...h.entry(d, r, c.p, at, "auth.step_up.confirmed", `${purpose}: ${method === "totp" ? "authenticator code" : withPassword ? "password and passkey" : "passkey"}; valid once for ${STEP_UP_TTL_MS / 60_000} minutes`), cat: "Security" });
    return ok({ token, expiresAt: exp });
  });
  return { "POST me/step-up/options": options, "POST me/step-up": confirm };
}
