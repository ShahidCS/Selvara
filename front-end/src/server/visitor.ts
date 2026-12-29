/* Server-only. Verified visitors (production programme group 8b): people without a Selvara account who prove an email address with a
   one-time code, for the standalone vendor portal and the public Trust Center. Both need email: without it they say so and do nothing.
   - A code is 6 digits, works once, for 10 minutes, at most 5 tries; only its hash is kept. At most 5 codes an hour per address and 30 an hour
     per network address; the answer is the same whether or not a code was sent (no address enumeration).
   - A verified visitor gets a session of their own (cookie `__Host-vv`, HttpOnly, Secure, SameSite=Strict) bound to one company, one purpose
     and one subject: 15 minutes idle, 8 hours at most, ended by signing out. It is never a member session and opens nothing else.
   - GAP-055: a vendor portal session starts without its second step (`mfa` unset); the portal opens the questionnaire only once the vendor
     contact has given a code from their authenticator app (or a recovery code), which replaces the session with a new one (upgradeVisitor). */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Req, Res } from "./core";
import { sendMail } from "./mail";
import type { Deps } from "./types";

export const VCOOKIE = "__Host-vv";
export type Purpose = "vendor-portal" | "trust";
export interface Visitor { tenantId: string; purpose: Purpose; subject: string; email: string; created: number; last: number; /** GAP-055: the vendor contact's second step (authenticator app) was given in this session. */ mfa?: boolean;
  /** The vendor contact's authenticator this session belongs to (its generation; 0: none yet). A reset of that authenticator, or a new one,
   *  ends the session (server/vendorportal.ts). */ mfaGen?: number }
const CODE_MS = 10 * 60_000; const IDLE_MS = 15 * 60_000; const MAX_MS = 8 * 3600_000; const HOUR = 3600_000;
const h = (v: string) => createHash("sha256").update(v).digest("hex");
const codeKey = (v: Omit<Visitor, "created" | "last">) => h(`${v.purpose}|${v.tenantId}|${v.subject}|${v.email}`).slice(0, 40);

async function under(d: Deps, bucket: string, key: string, max: number): Promise<boolean> {
  const now = d.now(); const list = ((await d.store.kvGet<number[]>(bucket, key)) ?? []).filter((t) => now - t < HOUR);
  if (list.length >= max) return false;
  await d.store.kvSet(bucket, key, [...list, now], HOUR); return true;
}
const CODES_PER_HOUR = 5;
/** Counts one more code asked for: from this network address (30 an hour) and to this email address (whatever page asks). Also when none is
 *  sent, so that the answer stays the same. False: a limit is reached (the caller says "wait"). */
export const codeAsked = async (d: Deps, r: Req, email: string): Promise<boolean> => (await under(d, "vcode-ip", h(r.ip).slice(0, 32), 30)) && (await under(d, "vcode-to", h(email).slice(0, 32), CODES_PER_HOUR));
/** Sends a code to `email` for this purpose and subject. Returns false only when the limits refused it (the caller says "wait"). */
export async function sendCode(d: Deps, r: Req, v: Omit<Visitor, "created" | "last">, purposeText: string): Promise<boolean> {
  if (!(await codeAsked(d, r, v.email))) return false;
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await d.store.kvSet("vcode", codeKey(v), { hash: h(code), exp: d.now() + CODE_MS }, CODE_MS);
  await sendMail(d, v.email, { t: "code", code, purpose: purposeText }, { tenantId: v.tenantId, actor: "Visitor", ip: r.ip });
  return true;
}
/** The one answer to a code that does not open the page: a wrong, used or expired one, one try too many, or an address no code was sent to. It
 *  never says which, so it does not show whether the address is the invited one. */
export const CODE_REFUSED = "That code did not work. Check it, or ask for a new one: a code works for 10 minutes and 5 tries.";
/** A wrong code tried against a live code: which of its 5 tries it was, and whether it ended the code. */
export interface WrongCode { attempt: number; ended: boolean }
/** Checks a code; on success the visitor's session cookie. Every try is counted first, atomically, in the company's own counter (one
 *  per code, `insert … on conflict … returning` in the database), so tries sent in parallel cannot exceed 5; the fifth ends the code. At most
 *  60 checks an hour from one network address. A wrong code against a live code says which try it was (`wrong`), so the caller can record it;
 *  the hourly limit, an expired or missing code and tries past the fifth do not (no live code was tried), so at most 5 a code are reported.
 *  The person gets CODE_REFUSED in every case but the hourly limit. */
export async function checkCode(d: Deps, r: Req, v: Omit<Visitor, "created" | "last">, code: string, extra?: () => Promise<Pick<Visitor, "mfaGen">>): Promise<{ ok: true; cookie: string } | { ok: false; error: string; wrong?: WrongCode }> {
  if (!(await under(d, "vcheck-ip", h(r.ip).slice(0, 32), 60))) return { ok: false, error: "Too many attempts. Wait an hour, then try again." };
  const k = codeKey(v); const rec = await d.store.kvGet<{ hash: string; exp: number }>("vcode", k);
  if (!rec || rec.exp < d.now()) return { ok: false, error: CODE_REFUSED };
  const n = await d.ws.tx({ id: "", name: "Visitor", role: "viewer", tenantId: v.tenantId, ip: r.ip }, d.now(), (t) => t.next(`vc-${h(`${k}|${rec.exp}`).slice(0, 32)}`, 0));
  if (n > 5) { await d.store.kvDel("vcode", k); return { ok: false, error: CODE_REFUSED }; }
  const a = Buffer.from(h(String(code).replace(/\D/g, "").slice(0, 6))); const b = Buffer.from(rec.hash);
  if (!timingSafeEqual(a, b)) {
    if (n >= 5) await d.store.kvDel("vcode", k);
    return { ok: false, error: CODE_REFUSED, wrong: { attempt: n, ended: n >= 5 } };
  }
  await d.store.kvDel("vcode", k);
  const token = randomBytes(32).toString("base64url"); const now = d.now();
  await d.store.kvSet("vsess", h(token), { ...v, ...(extra ? await extra() : {}), created: now, last: now } satisfies Visitor, MAX_MS);
  return { ok: true, cookie: `${VCOOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_MS / 1000}` };
}
/** The visitor of this request for `purpose`, or null (none, expired, idle, or for something else). Each use renews the idle time. */
export async function visitorOf(d: Deps, r: Req, purpose: Purpose): Promise<Visitor | null> {
  const token = r.cookies[VCOOKIE]; if (!token || token.length > 100) return null;
  const k = h(token); const v = await d.store.kvGet<Visitor>("vsess", k); const now = d.now();
  if (!v || v.purpose !== purpose || now - v.last > IDLE_MS || now - v.created > MAX_MS) return null;
  v.last = now; await d.store.kvSet("vsess", k, v, Math.max(1000, v.created + MAX_MS - now));
  return v;
}
/** GAP-055: replaces this request's visitor session with a new token carrying `patch` (the second step done), keeping its start time, and
 *  returns the new cookie. The old token stops working at once. Null when there is no live session. */
export async function upgradeVisitor(d: Deps, r: Req, purpose: Purpose, patch: Partial<Pick<Visitor, "mfa" | "mfaGen">>): Promise<string | null> {
  const v = await visitorOf(d, r, purpose); if (!v) return null;
  await d.store.kvDel("vsess", h(r.cookies[VCOOKIE]));
  const token = randomBytes(32).toString("base64url"); const now = d.now();
  await d.store.kvSet("vsess", h(token), { ...v, ...patch, last: now } satisfies Visitor, Math.max(1000, v.created + MAX_MS - now));
  return `${VCOOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.max(1, Math.floor((v.created + MAX_MS - now) / 1000))}`;
}
/** Ends this request's visitor session (no answer: used when the second step failed too often). */
export async function dropVisitor(d: Deps, r: Req) { const token = r.cookies[VCOOKIE]; if (token && token.length <= 100) await d.store.kvDel("vsess", h(token)); }
export async function endVisitor(d: Deps, r: Req): Promise<Res> {
  const token = r.cookies[VCOOKIE]; if (token && token.length <= 100) await d.store.kvDel("vsess", h(token));
  return { status: 204, cookies: [`${VCOOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`] };
}
/** Personal and disposable mail domains are refused where a work address is needed (vendor contacts, Trust Center requests). */
const PERSONAL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|proton|protonmail|pm|gmx|mail|yandex|zoho|qq|163|126|hey|fastmail|tutanota)\.[a-z.]+$/;
const DISPOSABLE = /(mailinator|guerrillamail|10minutemail|tempmail|temp-mail|trashmail|yopmail|sharklasers|throwaway|discard)/;
export function workEmailBlock(email: string): string | null {
  const dom = email.split("@")[1] ?? "";
  if (DISPOSABLE.test(dom)) return "Temporary email addresses cannot be used.";
  if (PERSONAL.test(dom)) return "Personal email addresses cannot be used. Use your company email.";
  return null;
}
