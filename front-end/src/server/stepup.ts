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
   WS1 (delegation) reuses consumeStepUp with its own purposes: delegation:create, delegation:extend and delegation:end (lib/rulesWs.ts). */
import type { Ctx, Req, Res } from "./core";
import type { AuditRow, Deps, Profile } from "./types";
import { scalarText } from "./text";
import { verifyAssertion } from "@/lib/webauthn";
import { STEP_UP_NO_FACTOR, STEP_UP_TTL_MS, stepUpNoFactorMsg, validPurpose } from "@/lib/exportPolicy";
import { logSecurityEvent } from "./errors";

type H = (d: Deps, r: Req) => Promise<Res>;
export interface StepUpHelpers {
  signed: (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>) => H;
  entry: (d: Deps, r: Req, p: Profile, a: Ctx["a"], action: string, target: string) => AuditRow;
  randomId: (bytes?: number) => string;
  sha256Hex: (s: string) => Promise<string>;
  /** The address is blocked (too many failures). */ blocked: (d: Deps, ip: string) => Promise<boolean>;
  /** A wrong password or code: counted against the address and the account, logged. */ fail: (d: Deps, r: Req, p: Profile) => Promise<void>;
}
export const STEP_UP = { NS: "step-up", CHALLENGE_NS: "step-up-ch", CODE_NS: "step-up-code", CLAIM_NS: "step-up-claim", CHALLENGE_TTL_MS: 2 * 60_000, CODE_TTL_MS: 3 * 60_000 } as const;
interface Token { sid: string; userId: string; purpose: string; exp: number; method: "totp" | "passkey" }
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max);
const ok = (body?: unknown): Res => ({ status: body === undefined ? 204 : 200, body });
const err = (status: number, error: string, code?: string): Res => ({ status, body: code ? { error, code } : { error } });
const bySso = (c: Pick<Ctx, "s">) => c.s.authMethod === "sso";
const noFactor = (purpose: string, c: Pick<Ctx, "s">) => err(409, stepUpNoFactorMsg(purpose, bySso(c)), STEP_UP_NO_FACTOR);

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
    const purpose = s(r.body.purpose, 80); if (!validPurpose(purpose)) return err(400, "Unknown action.");
    const totp = (await d.auth.listTotp(c.p.id)).length > 0; const keys = await d.store.passkeysOf(c.p.id);
    if (!totp && !keys.length) return noFactor(purpose, c);
    const sso = bySso(c) ? { sso: true } : {}; // the form says what to do without a Selvara password
    if (!keys.length) return ok({ totp, passkey: false, ...sso });
    const challenge = h.randomId(32);
    await d.store.kvSet(STEP_UP.CHALLENGE_NS, c.s.idHash, { challenge, purpose, userId: c.p.id }, STEP_UP.CHALLENGE_TTL_MS);
    return ok({ totp, passkey: true, ...sso, challenge, rpId: d.site.rpId, allow: keys.map((k) => k.id), expiresAt: d.now() + STEP_UP.CHALLENGE_TTL_MS });
  });
  const confirm = h.signed(async (d, r, c) => {
    const purpose = s(r.body.purpose, 80); if (!validPurpose(purpose)) return err(400, "Unknown action.");
    if (await h.blocked(d, r.ip)) return err(403, "Too many failed attempts from this network. Try again later.");
    const method = r.body.method === "passkey" ? "passkey" : r.body.method === "totp" ? "totp" : null;
    if (!method) return err(400, "Choose your authenticator app or a passkey.");
    const refused = async (status: number, msg: string, detail: string) => {
      logSecurityEvent({ event: "auth.step_up.failed", route: "POST me/step-up", status, ip: r.ip, userId: c.p.id }, d.now());
      await d.store.audit({ ...h.entry(d, r, c.p, c.a, "auth.step_up.refused", `${purpose}: ${detail}`), cat: "Security" });
      return err(status, msg);
    };
    if (method === "totp") {
      if (!(await d.auth.listTotp(c.p.id)).length) return noFactor(purpose, c);
      const code = s(r.body.code, 20).trim();
      if (!/^\d{6}$/.test(code)) return err(400, "Enter the 6-digit code from your authenticator app.");
      const res = await d.auth.signInWithPassword(c.p.email, s(r.body.password, 1024));
      if (!res) { await h.fail(d, r, c.p); return refused(400, "That password is not correct.", "wrong password"); }
      const seen = `${c.p.id}:${await h.sha256Hex(code)}`;
      if (await d.store.kvGet(STEP_UP.CODE_NS, seen)) { await d.auth.signOut(res); return refused(400, "That code was already used. Wait for the next code from your app.", "code already used"); }
      const good = !!(await d.auth.verifyAnyTotp(res, code)); await d.auth.signOut(res);
      if (!good) { await h.fail(d, r, c.p); return refused(400, "That code is not correct.", "wrong code"); }
      // two requests at once can both pass the check above: only the first to count the code (atomic, rate_hit) uses it
      if ((await d.store.hit(STEP_UP.CLAIM_NS, seen, STEP_UP.CODE_TTL_MS)) > 1) return refused(400, "That code was already used. Wait for the next code from your app.", "code already used");
      await d.store.kvSet(STEP_UP.CODE_NS, seen, 1, STEP_UP.CODE_TTL_MS);
    } else {
      const as = r.body.assertion as { id?: unknown; authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown } | undefined;
      const given = !!as && typeof as === "object" && [as.id, as.authenticatorData, as.clientDataJSON, as.signature].every((v) => typeof v === "string" && v.length > 0 && v.length <= 4096);
      const ch = await d.store.kvTake<{ challenge: string; purpose: string; userId: string }>(STEP_UP.CHALLENGE_NS, c.s.idHash); // one try
      if (!given) return refused(400, "Your passkey could not be verified. Try again.", "no assertion");
      if (!ch || ch.userId !== c.p.id || ch.purpose !== purpose) return refused(403, "Your passkey could not be verified. Try again.", "no live challenge for this session and action");
      const a = as as { id: string; authenticatorData: string; clientDataJSON: string; signature: string };
      const key = (await d.store.passkeysOf(c.p.id)).find((k) => k.id === a.id); if (!key) return refused(403, "Your passkey could not be verified. Try again.", "not a passkey of this account");
      const count = await verifyAssertion(a, { ...key }, { challenge: ch.challenge, origin: d.site.origin, rpId: d.site.rpId });
      if (count === null) return refused(403, "Your passkey could not be verified. Try again.", "the assertion did not verify");
      await d.store.updatePasskey(key.id, { signCount: count });
    }
    const token = h.randomId(32); const exp = d.now() + STEP_UP_TTL_MS;
    await d.store.kvSet(STEP_UP.NS, await h.sha256Hex(token), { sid: c.s.idHash, userId: c.p.id, purpose, exp, method } satisfies Token, STEP_UP_TTL_MS);
    await d.store.audit({ ...h.entry(d, r, c.p, c.a, "auth.step_up.confirmed", `${purpose}: ${method === "totp" ? "authenticator code" : "passkey"}; valid once for ${STEP_UP_TTL_MS / 60_000} minutes`), cat: "Security" });
    return ok({ token, expiresAt: exp });
  });
  return { "POST me/step-up/options": options, "POST me/step-up": confirm };
}
