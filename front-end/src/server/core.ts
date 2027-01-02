/* Server-only. The production authentication API (contract: docs/security/CONTROLS.md). Every rule the demonstration build shows in the browser is
   enforced here: generic errors, account lockout presets, network blocking (24 hours at most), the proof-of-work challenge, address reputation,
   trusted office networks, TOTP through Supabase Auth, recovery codes, passkeys (required for platform super admins, an alternative to the
   code for everyone else), sessions (HttpOnly cookie, idle and absolute limits), re-authentication, password reset with the second factor,
   requests to join with admin approval, owner alerts and an append-only audit log. Since slice 2a (docs/architecture/BACKEND_FOUNDATION.md)
   a session belongs to one company and the person's role comes from their membership there (or from platform staff), checked again on every
   request; join requests, lockout settings and the member list are per company. Handlers take a plain request and return a plain response,
   so they are tested without a network. */
import { PLATFORM_STAFF } from "@/lib/assistedReset";
import { scalarText } from "@/server/text";
import { NOT_YOU, sendMail } from "./mail";
import { supportContact } from "./supportContact";
import { vendorPortalRoutes } from "./vendorportal";
import { trustPublicRoutes } from "./trustpublic";
import { appLabel, CHALLENGE, CUSTOM_BOUNDS, LOCKOUT, MFA, passkeyGone, passkeyLabel, PASSKEY_NEEDS_APP, REAUTH_MS, RESET, SSO_APP_AGAIN, type LockoutRule } from "@/lib/accountSecurity";
import { checkPassword, POLICY } from "@/lib/credentials";
import { IP_POLICY, LEVEL_LABEL, REPUTATION } from "@/lib/ipGuard";
import { netCovers, trustedNetBlock, TRUSTED_NETS_MAX } from "@/lib/trustedNets";
import { generateRecoveryCodes } from "@/lib/me";
import { DUTIES, DUTY_HELP, DUTY_LABEL, dutiesOf, dutyChangeBlock, dutyNeedsSecondAdmin, EXTRA_DUTIES, isDuty, PRIVILEGED_DUTIES, TOXIC, type Duty } from "@/lib/duties";
import { recordedOnly } from "@/lib/dutyEffect";
import { changeOf, effective, effectiveAll, GOVERNANCE, needsSecondAdmin, labelOf, SETTINGS_WHO, settingChangeBlock, settingDef, settingsEditor, tierDefault, tierLimit, withSetting, type SettingValue } from "@/lib/governance";
import { flagGovernanceChange } from "./ws/audits";
import { managerBlock } from "@/lib/managers";
import { approvalSeatRefusal, seatRefusal } from "./seats";
import { seatCounts } from "@/lib/seats";
import { accessSuspended, SUSPENDED_INVITE_MSG } from "@/lib/suspension";
import { TEAM_REQUESTS } from "@/lib/requestPath";
import { approvalBlock, ASSIST_NOW_YOURS, assistNowYours, normaliseName, INVITE_TTL_H, grantNeedsSecondAdmin, isAssignableRole, nameBlock, reasonBlock, roleName, ROLE_LABEL, ROLE_REQUEST_TTL_H, roleChangeBlock, roleChangeNeedsSecondAdmin, secondAdminBlock, deputyBlock, transferBlock, OWNER_KEEPS_ADMIN, PLATFORM_APPROVER, isAssisted, isAssistedSetting, DESIGNATION_LABEL, HOLD_NOBODY, NEED_SECOND_ADMIN_SETTING } from "@/lib/rules";
import { requestReason } from "@/lib/requestReason";
import { isEmail } from "@/lib/security";
import { domainAllowed, parseJoinDomains } from "@/lib/emailDomains";
import { MAGIC_BAD, MAGIC_LINK, MAGIC_TOKEN_RE } from "@/lib/magicLink";
import { settingOf } from "@/lib/governance";
import { governanceIn, modAllowed } from "./ws/common";
import { resolveRetention, retentionChange } from "@/lib/retention";
import { isDisposable } from "./disposable";
import { challengeHost, challengeValue, domainClaimBlock, normalDomain, outsideInvited, recheckDue, SSO_PLAN_REFUSED, type CompanyDomain } from "@/lib/ssoDomains";
import { lookupChallenge, newDomainId, proves } from "./domains";
import { billingAccountOf, ssoEntitled } from "./entitlement";
import { findMatch, recordMatch } from "./aliasMatch";
import { checkRegistration, verifyAssertion } from "@/lib/webauthn";
import { openRecoveryLink, restoreRecoveryLink, takeRecoveryLink } from "./passwordRecovery";
import { NO_FACTOR_RESET, RECOVERY_BAD } from "@/lib/passwordRecovery";
import { randomId, same, seal, sha256Hex, unseal } from "./crypto";
import { adminRoutes } from "./admin";
import { notByPassword, ssoNotEnough, stepUpRoutes } from "./stepup";
import { SUPPORT_SESSION_ROUTES, supportRoutes } from "./support";
import { helpRoutes } from "./helpdesk";
import { workspaceRoutes } from "./ws/routes";
import { v1Routes } from "./ws/apikeys";
import { SCIM_READ_ROUTES, SCIM_WRITE_ROUTES, scimRoutes } from "./scim";
import { scimGroupRoutes, syncAfterResume } from "./scimGroups";
import { scimError } from "@/lib/scim";
import { joinNotice } from "@/lib/actionable";
import { admin8Routes, stripeWebhook } from "./admin8";
import { logFailure, logSecurityEvent, logSignInRefused, PasswordRefused, passwordRefusedMessage } from "./errors";
import { createHmac } from "node:crypto";
import { guardBody, ResponseLeak } from "./responseGuard";
import { CSP_PER_HOUR, rawReports, reduceReport } from "./cspReport";
import { MEMBER_LIST_MAX, refuse as decisionRefusal, type Company, type Lockout, type Log, type Outcome } from "./directory";
import type { Deps, Profile, SessionRow } from "./types";
import { cronPurge } from "./purge";
import { breakGlassAfterSave } from "./sso/breakGlass";
import { afterLoss, leadsHeld } from "./ws/afterLoss";
import { deciderBlock } from "./ws/incidentStore";
import { breakGlassUsed, endUncoveredSessions, domainNeeded, enforceBlock, outsideRefusal, requirementNotice, SSO_REQUIRED, ssoRequirement } from "./sso/enforce";
import { tellDuties, tellResumed, tellRoleChanged } from "./memberNotices";
import { settleRequirement } from "./sso/planPause";
import { begin as ssoBegin, clearCookie as ssoClear, connectionOf, identityBlock, noteAdminSignIn, personOf as ssoPersonOf, recordTest, suspendedText, returned as ssoReturned, trustsIdpMfa } from "./sso/connection";
import { endLostElevation, recordRanOut, sweepTeam } from "./expiry";
import { tellAssistWaiting, tellOnce, tellPeople } from "./platformNotices";
import { teamAsked, teamDecided } from "./teamOutcome";
import { adminsChanged } from "./adminsLeft";
import { noticeRoutes } from "./notices";
import { confirmGate } from "./ws/decisionGate";
import { ACCESS_CHANGE_STEP_UP_MSG, ACCOUNT_PURPOSE, ACCOUNT_STEP_UP_MSG, APPROVE_STEP_UP_MSG, approvalNeedsStepUp, approvePurpose, enterCompanyMsg, enterCompanyPurpose, dutyPurpose, rolePurpose } from "@/lib/privilegedRequests";
import { cronReminders } from "./ws/evidenceRequests";
import { cronTick, jobsReady } from "./scheduler";
import { companyZone, userZone, zoneOf } from "./ws/timezone";
import { noticeLink, WsRefused, type Actor as WsActor } from "./ws/store";
import { closingMay, closingOnly, type ClosingAccess } from "./closure";
import { otherCompany } from "./pageCompany";

export interface Req { method: string; path: string[]; body: Record<string, unknown>; headers: Record<string, string | undefined>; cookies: Record<string, string>; ip: string; /** Paging phase 2: the query string's parameters, each with its values in order (read by the dataset query route, ws/query.ts, and the support inbox's `pages`, helpdesk.ts). */ query?: Record<string, string[]>; /** The company the page was loaded for, as its header says (lib/companyHeader.ts); null when an HTTP request did not say. The API route sets it on every request; undefined only for calls made inside the server, which have no page. Compared with the session (`otherCompany`), never used to decide access. */ company?: string | null; /** Raw bytes, only for the upload routes (RAW_ROUTES). */ raw?: Uint8Array; /** The matched route pattern ("POST ws/exports"), set by handle(). */ route?: string; /** Phase 3c-1c: set only by the export route on the list routes it runs (never from the request): the kinds whose list reached the store's limit are added (server/ws/store.ts WS_LIST_LIMIT). */ capped?: Set<string> }
/** headers: response headers a handler may add; the API route passes on only those named in RESPONSE_HEADERS (and, with `bytes`, those in
 *  FILE_RESPONSE_HEADERS). bytes: a file's bytes instead of a JSON body, only from the file routes (BYTES_ROUTES, server/files/serve.ts). */
export interface Res { status: number; body?: unknown; cookies?: string[]; headers?: Record<string, string>; bytes?: Uint8Array }
export const RESPONSE_HEADERS = new Set(["clear-site-data", "retry-after"]);
/** The headers a file answer sets (WS2, phase 1b): its type and name, nosniff, the sandbox CSP of inline bytes, caching and CORP. (Paging
 *  phase 2b: an export is never cut short any more, so phase 3c-1c's x-export-truncated and x-export-row-limit are gone.) */
export const FILE_RESPONSE_HEADERS = new Set(["content-type", "content-length", "content-disposition", "content-security-policy", "x-content-type-options", "cache-control", "cross-origin-resource-policy", "x-selvara-download-ref"]); // phase 3b: a protected download's reference
/** The only routes that answer with a file's bytes (server/files/serve.ts); any other route returning bytes is an error. */
export const BYTES_ROUTES = new Set(["GET files/:surface/:record/:file/:as", "GET trust-public/:ref/files/:id/:as", "GET vendor-portal/files/:q/:as", /* WS3: a server-built export (ws/exports.ts) */ "POST ws/exports/:dataset",
  /* reports and documents whose export a company admin allowed once (ws/packs.ts packDone); every other answer of theirs is a guarded JSON body */ "POST ws/reports/generate", "POST ws/overview/board-pack", "POST ws/audits/:id/report", "POST ws/exports"]);
/** Paging phase 2: the query string's parameters (each name with its values, in order), from the URL itself: never the catch-all path. All
 *  of them (none is dropped: the URL's own size limit bounds them); the dataset query route (server/ws/query.ts) refuses too many, unknown
 *  names and repeated ones. */
export function queryOf(url: string | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  const at = (url ?? "").indexOf("?"); if (at < 0) return out;
  for (const [k, v] of new URLSearchParams((url ?? "").slice(at + 1))) (out[k] ??= []).push(v);
  return out;
}
const ok = (body?: unknown, cookies?: string[]): Res => ({ status: body === undefined ? 204 : 200, body, cookies });
const err = (status: number, error: string): Res => ({ status, body: { error } });
export const SIGNIN_FAILED = "Email or password is incorrect.";
export const NO_COMPANY = "Your account is not an active member of any company yet. Ask a company admin to approve your request to join.";
/** Owner decision 2026-12-29: said only after a correct password, and never why the company's workspace is paused. */
export const COMPANY_PAUSED = "Access to this company's workspace is paused. Contact Selvara support.";
/** Said only after a correct password too: a suspended person reads that, and never why (lib/suspension.ts). */
const noCompany = async (d: Deps, userId: string) => {
  if (await d.dir.inPausedCompany(userId)) return err(409, COMPANY_PAUSED);
  const at = await d.dir.suspendedIn(userId); return err(409, at.length ? accessSuspended(at) : NO_COMPANY);
};
const THROTTLED = "Too many attempts. Wait a few minutes, then try again.";
export const COOKIE = "__Host-sv";
const MIN = 60_000;
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max);
const norm = (e: unknown) => s(e, 254).trim().toLowerCase();
const PRIVILEGED = new Set(["admin", "super", "support"]);
/** SEC-8: who a failed sign-in concerns, when there is no user id: a keyed hash of the address, never the address. */
const subjectOf = (d: Deps, email: string) => createHmac("sha256", d.secret).update(`log-subject|${email}`).digest("hex").slice(0, 16);

/* ---------- access: which company and role a person works with ---------- */
/** What a session may do: a company role (in `company`) or a platform role (no company). Never taken from the request. */
export interface Access { role: string; platform: boolean; company: Company | null; /** GAP-077: the company is closing; until then its admins and owners may only read and export. */ closing?: { exportUntil: number } }
/** At sign-in: platform staff work on the platform; everyone else in the company they used last, or the first of their active companies. */
async function accessAtSignIn(d: Deps, userId: string): Promise<Access | null> {
  const pr = await d.dir.platformRole(userId); if (pr) return { role: pr, platform: true, company: null };
  const list = await d.dir.companiesOf(userId);
  if (!list.length) { const cl = (await d.plat.closingAccess(userId, d.now()))[0]; return cl ? closingOf(cl) : null; } // GAP-077: the export window
  const last = await d.store.kvGet<string>("lastCompany", userId);
  const pick = list.find((c) => c.company.id === last) || list[0];
  return { role: pick.role, platform: false, company: pick.company };
}
/** For a running session: the membership must still be active (a removed or suspended person loses access at their next request). */
async function accessOf(d: Deps, userId: string, tenantId: string | null | undefined): Promise<Access | null> {
  if (!tenantId) { const pr = await d.dir.platformRole(userId); return pr ? { role: pr, platform: true, company: null } : null; }
  const m = await d.dir.membership(tenantId, userId);
  if (m && m.status === "Active") return { role: m.role, platform: false, company: m.company };
  const cl = (await d.plat.closingAccess(userId, d.now())).find((x) => x.tenantId === tenantId); // GAP-077: a closing company's export window
  return cl ? closingOf(cl) : null;
}
const closingOf = (cl: ClosingAccess): Access => ({ role: cl.role, platform: false, company: { id: cl.tenantId, ref: cl.ref, name: cl.name }, closing: { exportUntil: cl.exportUntil } });
const isSuper = (a: Access) => a.platform && a.role === "super";
const companyView = (c: Company | null) => (c ? { ref: c.ref, name: c.name } : null);

/* ---------- audit and alerts ---------- */
/** Who did it, for the audit log: workspace events go to the company's log, platform events to the platform log. */
interface Actor { name: string; id?: string; tenantId?: string | null; platform?: boolean }
const actorOf = (p: Profile, a: Access | null): Actor => ({ name: p.person, id: p.id, tenantId: a?.company?.id ?? null, platform: !!a?.platform });
const entry = (d: Deps, r: Req, a: Actor, action: string, target: string, cat = "Access") =>
  ({ at: d.now(), actor: a.name, actorId: a.id ?? null, tenantId: a.tenantId ?? null, action, target, cat, space: a.platform ? "admin" as const : "ws" as const, ip: r.ip });
async function audit(d: Deps, r: Req, a: Actor, action: string, target: string) { await d.store.audit(entry(d, r, a, action, target)); }
const notify = (d: Deps, userId: string, text: string, link?: string, tenantId?: string) => d.store.insertNotice({ id: randomId(9), userId, at: d.now(), text, ...(link ? { link: noticeLink(link) } : {}), ...(tenantId ? { tenantId } : {}) });

/* ---------- network guard ---------- */
interface IpRec { fails: number[]; level: number; until: number; lastBlockAt: number; blocks: number; acts: Record<string, number[]> }
const ipRec = async (d: Deps, ip: string): Promise<IpRec> => (await d.store.kvGet<IpRec>("ip", ip)) || { fails: [], level: 0, until: 0, lastBlockAt: 0, blocks: 0, acts: {} };
/** GAP-064 (AUTH-07): true when an active company the person is an active member of trusts this address (migration 0029; a second company
 *  admin approved it). A trusted network only lifts the network block and the challenge step for that company's own members: accounts still
 *  lock and MFA still applies. Never for an unknown person, and never for platform staff, whose sign-in protection no company can relax. */
async function trustedFor(d: Deps, ip: string, userId: string | null | undefined): Promise<boolean> {
  if (!userId || (await d.dir.platformRole(userId))) return false;
  return (await d.dir.trustedNetsOf(userId)).some((n) => netCovers(n, ip));
}
const reputable = (ip: string) => !REPUTATION.some((r) => ip.startsWith(r.prefix));
/** `trust`: trustedFor the person this request is for (false when nobody is known yet). */
async function blocked(d: Deps, ip: string, trust = false): Promise<boolean> { if (trust) return false; return (await ipRec(d, ip)).until > d.now(); }
async function ipFail(d: Deps, r: Req, trust = false) {
  const rec = await ipRec(d, r.ip); const now = d.now();
  rec.fails = rec.fails.filter((t) => now - t < IP_POLICY.WINDOW_MS); rec.fails.push(now);
  const threshold = reputable(r.ip) ? IP_POLICY.THRESHOLD : Math.ceil(IP_POLICY.THRESHOLD / 2);
  if (rec.fails.length >= threshold && !trust) {
    const next = rec.lastBlockAt && now - rec.lastBlockAt < IP_POLICY.RESET_MS ? Math.min(rec.level + 1, IP_POLICY.LADDER.length) : 1;
    rec.level = next; rec.until = now + IP_POLICY.LADDER[next - 1]; rec.lastBlockAt = now; rec.blocks += 1; rec.fails = [];
    await d.store.audit({ at: now, actor: "Sign-in protection", action: "auth.ip.blocked", target: `${r.ip}: ${LEVEL_LABEL[next - 1]}`, cat: "Security", space: "admin", ip: r.ip });
    // an index of blocked addresses, so platform staff can list them (Admin Console, Platform security)
    const idx = (await d.store.kvGet<string[]>("ipblocks", "index")) ?? []; if (!idx.includes(r.ip)) await d.store.kvSet("ipblocks", "index", [r.ip, ...idx].slice(0, 500));
  }
  await d.store.kvSet("ip", r.ip, rec, IP_POLICY.RESET_MS);
}
async function allow(d: Deps, ip: string, act: string, max: number, windowMs: number): Promise<boolean> {
  const rec = await ipRec(d, ip); const now = d.now(); const list = (rec.acts[act] || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now); rec.acts[act] = list; await d.store.kvSet("ip", ip, rec, IP_POLICY.RESET_MS); return true;
}
const BLOCKED_MSG = "Sign-in from your network is blocked for a while after repeated failed attempts.";

/* ---------- account lockout ---------- */
const ruleOf = (st: Lockout | null | undefined): LockoutRule => {
  if (st?.preset === "custom" && st.custom) return { label: "Custom", attempts: st.custom.attempts, lockMs: st.custom.minutes * MIN, note: "" };
  return LOCKOUT[(st?.preset as keyof typeof LOCKOUT) || "standard"] || LOCKOUT.standard;
};
/** Platform staff: strict. Everyone else: the strictest lockout of the companies they belong to (fewest attempts, then the longest lock). */
async function lockRule(d: Deps, p: Profile | null): Promise<LockoutRule> {
  if (!p) return LOCKOUT.standard;
  if (await d.dir.platformRole(p.id)) return LOCKOUT.strict;
  const rules = (await d.dir.lockoutsOf(p.id)).map(ruleOf);
  return rules.reduce((a, b) => (b.attempts < a.attempts || (b.attempts === a.attempts && b.lockMs > a.lockMs) ? b : a), rules[0] ?? LOCKOUT.standard);
}
async function locked(d: Deps, email: string) { const f = await d.store.kvGet<{ n: number; until: number }>("lock", email); return !!f && f.until > d.now(); }
async function accountFail(d: Deps, r: Req, email: string, p: Profile | null) {
  const rule = await lockRule(d, p);
  const f = (await d.store.kvGet<{ n: number; until: number }>("lock", email)) || { n: 0, until: 0 }; f.n += 1;
  if (f.n >= rule.attempts) { f.until = d.now() + rule.lockMs; f.n = 0; logSecurityEvent({ event: "auth.account.locked", ip: r.ip, ...(p ? { userId: p.id } : { subject: subjectOf(d, email) }) }, d.now()); if (p) await notify(d, p.id, `Your account was locked for ${rule.lockMs / MIN} minutes after ${rule.attempts} failed sign-in attempts.`); }
  await d.store.kvSet("lock", email, f, 24 * 60 * MIN);
  if (p) await d.store.kvSet("failedSince", p.id, ((await d.store.kvGet<number>("failedSince", p.id)) || 0) + 1);
}
const lockCount = async (d: Deps, email: string) => (await d.store.kvGet<{ n: number }>("lock", email))?.n || 0;

/* ---------- challenge ---------- */
async function challengeNeeded(d: Deps, r: Req, email: string, trust = false) {
  if (trust) return false;
  const rec = await ipRec(d, r.ip); const recent = rec.fails.filter((t) => d.now() - t < IP_POLICY.WINDOW_MS).length;
  return !reputable(r.ip) || recent >= CHALLENGE.AFTER_FAILS || (await lockCount(d, email)) >= CHALLENGE.AFTER_FAILS;
}
async function challengeOk(d: Deps, c: unknown): Promise<boolean> {
  const v = c as { seed?: unknown; nonce?: unknown } | undefined; if (!v || typeof v.seed !== "string" || !Number.isInteger(v.nonce)) return false;
  const live = await d.store.kvGet<number>("challenge", v.seed); await d.store.kvDel("challenge", v.seed);
  return !!live && (await sha256Hex(`${v.seed}:${v.nonce}`)).startsWith("0".repeat(CHALLENGE.DIGITS));
}

/* ---------- sessions ---------- */
/** `orPasskey` (GAP-076): a person who is not a platform super admin and has a passkey may give it instead of the authenticator code; the
 *  ticket then also holds a challenge for it. It is never set for a super admin, whose passkey is required and comes first. */
/** SSO phase S2b: `tenantId` and `sso` (the connection id) when the first step was the company's single sign-on; the session then works in that
 *  company and records the method. `access`/`refresh` are then a Supabase session minted only for the second step (empty when the company
 *  trusts the identity provider's second factor, method "idp"). */
interface Ticket { userId: string; email: string; access: string; refresh: string; method: "totp" | "enroll" | "passkey" | "idp"; tenantId?: string; sso?: string; /** AUTH-30: the first step was a sign-in link sent to the person's own email address, not their password. */ via?: "magic"; /** SSO phase S3: a password sign-in by a break-glass admin into a company that requires single sign-on (alerted at finish). */ breakGlass?: boolean; factorId?: string; challenge?: string; register?: boolean; orPasskey?: boolean; tries: number; alerted?: boolean; expires: number }
async function loadTicket(d: Deps, id: unknown): Promise<Ticket | null> {
  if (typeof id !== "string" || id.length > 100) return null;
  const raw = await d.store.kvGet<string>("ticket", id); if (!raw) return null;
  const t = await unseal<Ticket>(d.secret, raw); return t && t.expires > d.now() && t.tries < MFA.TRIES ? t : null;
}
const saveTicket = async (d: Deps, id: string, t: Ticket) => d.store.kvSet("ticket", id, await seal(d.secret, t), MFA.TICKET_MS);
const device = (r: Req) => { const ua = r.headers["user-agent"] || ""; const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser"; const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "an unknown system"; return `${b} on ${os}`; };
const cookie = (v: string, maxAgeS: number) => `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeS}`;
/** I6: the audit Detail says how the person signed in (the Actor column already names them). */
const SIGN_IN_METHOD: Record<string, string> = { totp: "an authenticator code", enroll: "a newly added authenticator app", passkey: "a passkey", idp: "the identity provider's second factor" };
/** BP-030: whether this browser and system are new for the account: in none of its kept sessions, and not the last sign-in's. Never on a first
 *  sign-in (there is nothing to compare with). Read before the new session is stored, so a device is told about once. */
async function newDevice(d: Deps, userId: string, dev: string, last: { device: string } | null): Promise<boolean> {
  try { if (last?.device === dev) return false; const h = await d.store.deviceHistory(userId, dev); return !h.seen && (h.any || !!last); }
  catch (e) { logFailure("sign-in (new device)", e); return false; } // the alert never stops a sign-in
}
async function tellNewDevice(d: Deps, r: Req, p: Profile, acc: Access): Promise<void> {
  try {
    const when = `${new Date(d.now()).toISOString().slice(0, 16).replace("T", " ")} UTC`;
    await notify(d, p.id, `Your account signed in from a browser or device it has not used before: ${device(r)}, ${when}. ${NOT_YOU}`);
    await audit(d, r, actorOf(p, acc), "auth.new_device", `First sign-in from ${device(r)}; the person was told`);
    await sendMail(d, p.email, { t: "new-device", when, device: device(r), link: `${d.site.origin}/auth/security` }, { tenantId: acc.company?.id ?? null, actor: "Selvara (sign-in alert)", ip: r.ip });
  } catch (e) { logFailure("sign-in (new device)", e); }
}
async function finish(d: Deps, r: Req, ticketId: string, t: Ticket, extra: Record<string, unknown> = {}): Promise<Res> {
  // AUTH-30: a lock set since the link was opened holds (checked before a completed sign-in clears it)
  if (t.via === "magic" && (await locked(d, t.email))) { await d.store.kvDel("ticket", ticketId); if (t.access) await d.auth.signOut({ access: t.access, refresh: t.refresh }); return err(423, THROTTLED); }
  await d.store.kvDel("ticket", ticketId);
  // a sign-in with something of the person's own (password, app or passkey) ends the count of wrong passwords; one on the provider's word alone keeps it
  if (!t.sso || t.method === "totp" || t.method === "passkey") await d.store.kvDel("lock", t.email);
  const rec = await ipRec(d, r.ip); rec.fails = []; await d.store.kvSet("ip", r.ip, rec, IP_POLICY.RESET_MS);
  if (t.access) await d.auth.signOut({ access: t.access, refresh: t.refresh }); // the Supabase session was only for the MFA step
  const p = await d.store.profileById(t.userId) as Profile;
  // SSO phase S3: single sign-on may have become required since the password step
  if (!t.sso && t.tenantId) { const req = await ssoRequirement(d, t.tenantId, p, r.ip); if (req && (!req.breakGlass || t.via === "magic")) return { status: 409, body: { error: SSO_REQUIRED, sso: true } }; t.breakGlass = !!req; }
  // AUTH-30: the company may have turned sign-in links off, or the person may have left it, since the link was opened
  if (t.via === "magic" && !(t.tenantId && (await magicAllowedIn(d, t.tenantId, p, r.ip)))) return err(400, MAGIC_BAD);
  // SSO: the session works in the company whose single sign-on was used, and only while the person is an active member of it
  const acc = t.tenantId ? await accessOf(d, p.id, t.tenantId) : await accessAtSignIn(d, p.id); if (!acc || (t.tenantId && acc.closing)) return t.sso ? err(409, (await suspendedText(d, t.tenantId, p.id)) ?? NO_COMPANY) : t.via === "magic" ? err(409, NO_COMPANY) : noCompany(d, p.id);
  if (t.tenantId) await d.store.kvSet("lastCompany", p.id, t.tenantId);
  const previous = await d.store.kvGet<{ at: number; ip: string; device: string }>("last", p.id); const failedSince = (await d.store.kvGet<number>("failedSince", p.id)) || 0;
  await d.store.kvSet("last", p.id, { at: d.now(), ip: r.ip, device: device(r) }); await d.store.kvSet("failedSince", p.id, 0);
  if (failedSince >= CHALLENGE.AFTER_FAILS) await notify(d, p.id, `Signed in after ${failedSince} failed attempts since your last sign-in. If you did not make them, change your password.`);
  const isNew = await newDevice(d, p.id, device(r), previous);
  const sid = randomId(32); const now = d.now(); const absolute = POLICY.absoluteHours * 60 * MIN;
  await d.store.insertSession({ idHash: await sha256Hex(sid), userId: p.id, device: device(r), ip: r.ip, createdAt: now, lastSeen: now, expiresAt: now + absolute, tenantId: acc.company?.id ?? null, authMethod: t.sso ? "sso" : t.via === "magic" ? "magic" : "password", ssoConnection: t.sso ?? null });
  await d.store.kvSet("reauth", await sha256Hex(sid), now, REAUTH_MS);
  if (t.sso && t.method === "idp") await d.store.kvSet("sso-mfa", await sha256Hex(sid), t.sso, REAUTH_MS); // BP-029: ssoFirstApp
  if (t.sso && t.tenantId && acc.role === "admin") await noteAdminSignIn(d, t.tenantId, t.sso, p, r.ip);
  if (t.breakGlass && t.tenantId) await breakGlassUsed(d, t.tenantId, p, r.ip, "signed in", (action, target) => audit(d, r, actorOf(p, acc), action, target), (u, text, to, at) => notify(d, u, text, to, at));
  await audit(d, r, actorOf(p, acc), "auth.signed_in", `Signed in ${t.sso ? "through single sign-on and " : t.via === "magic" ? "with an emailed sign-in link and " : "with "}${"recoveryLeft" in extra ? "a recovery code" : SIGN_IN_METHOD[t.method] ?? "a second step"} · ${device(r)}`);
  if (isNew) await tellNewDevice(d, r, p, acc);
  return ok({ roleId: acc.role, who: p.person, person: p.person, me: await personMark(p.id), company: companyView(acc.company), previous, failedSince, ...(acc.closing ? { closing: acc.closing } : {}), ...extra }, [cookie(sid, absolute / 1000)]);
}
/** Whether a single sign-on session is in the company of the connection that opened it. The connection is read once per session and company
 *  on each server instance: both are fixed for as long as they match (turning a connection off or replacing it ends its sessions). */
const homes = new Set<string>();
async function atHome(d: Deps, row: SessionRow, ip: string): Promise<boolean> {
  if (!row.ssoConnection || !row.tenantId) return false;
  const key = `${row.idHash}:${row.tenantId}:${row.ssoConnection}`; if (homes.has(key)) return true;
  if ((await connectionOf(d, row.tenantId, ip))?.id !== row.ssoConnection) return false;
  if (homes.size >= 5_000) homes.clear();
  homes.add(key); return true;
}
/** The signed-in session, person and access, enforcing the idle limit (15 minutes for privileged roles, 30 otherwise), the absolute limit and the
 *  membership: a session whose person is no longer an active member of its company (or no longer platform staff) ends. */
export async function current(d: Deps, r: Req): Promise<Ctx | null> {
  const sid = r.cookies[COOKIE]; if (!sid || sid.length > 100) return null;
  const h = await sha256Hex(sid); const row = await d.store.sessionByHash(h); if (!row || row.revokedAt) return null;
  const p = await d.store.profileById(row.userId); if (!p || p.status !== "Active") return null;
  const a = await accessOf(d, p.id, row.tenantId);
  const end = async (why: string) => { await d.store.updateSession(h, { revokedAt: d.now(), revokedWhy: why }); if (!row.tenantId) await endLostElevation(d, p.id); return null; }; // a platform session's elevation ends with it
  if (!a) return end("Access removed");
  // AUTH-30: a person made a Company Admin while signed in with an emailed link signs in again, with their password or single sign-on
  if (row.authMethod === "magic" && a.role === "admin") return end("Role changed");
  // a single sign-on session works only in the company whose connection opened it (switchCompany makes it a password session elsewhere)
  if (row.authMethod === "sso" && !(await atHome(d, row, r.ip))) return end("Sign in again for this company");
  const idle = (PRIVILEGED.has(a.role) ? POLICY.idleMinutesPrivileged : POLICY.idleMinutes) * MIN;
  if (row.expiresAt <= d.now() || d.now() - row.lastSeen > idle) return end("Expired");
  await d.store.updateSession(h, { lastSeen: d.now() }); row.lastSeen = d.now();
  return { s: row, p, a };
}
export interface Ctx { s: SessionRow; p: Profile; a: Access }
/** The password confirmed in the last few minutes. Signing in counts, single sign-on too, so someone without a Selvara password can add a
 *  passkey (BP-029); not for a person in several companies (accountGate). */
const recentAuth = async (d: Deps, s: SessionRow) => { const at = await d.store.kvGet<number>("reauth", s.idHash); return !!at && d.now() - at < REAUTH_MS; };
/** Before a change to the ways a person proves who they are (recovery codes, passkeys): the password confirmed in the last few minutes, or,
 *  where single sign-on does not stand in for it (stepup.ts ssoNotEnough), the password with a second step the account already has. */
const accountGate = async (d: Deps, r: Req, c: Pick<Ctx, "s" | "p">, purpose: string): Promise<Res | null> =>
  (await ssoNotEnough(d, c.s)) ? confirmGate(d, r, c, purpose, ACCOUNT_STEP_UP_MSG) : (await recentAuth(d, c.s)) ? null : err(403, "Confirm your password first.");
/** The person entered their password again in this session. */
const passwordConfirmed = (d: Deps, s: SessionRow) => d.store.kvSet("reauth", s.idHash, d.now(), REAUTH_MS);

/** BP-029: whether this session may add the person's first authenticator app without a password: it began within REAUTH_MS, through the company's
 *  connection, which is still on, and the identity provider reported a second factor the company trusts (trustsIdpMfa). Someone who joined
 *  through single sign-on has a password nobody knows, so without this they could never confirm a privileged change. Any other single
 *  sign-on already adds the app at the second step (codeStep), without a password too. */
async function ssoFirstApp(d: Deps, me: SessionRow, userId: string, ip: string): Promise<boolean> {
  if (me.authMethod !== "sso" || !me.ssoConnection || !me.tenantId || (await d.store.kvGet<string>("sso-mfa", me.idHash)) !== me.ssoConnection) return false;
  if ((await d.auth.listTotp(userId)).length || (await d.store.passkeysOf(userId)).length) return false;
  const conn = await connectionOf(d, me.tenantId, ip); return conn?.id === me.ssoConnection && conn.status === "Active";
}

/* ---------- handlers ---------- */
type H = (d: Deps, r: Req) => Promise<Res>;
const challenge: H = async (d) => { const seed = randomId(16); await d.store.kvSet("challenge", seed, 1, CHALLENGE.TTL_MS); return ok({ seed, digits: CHALLENGE.DIGITS }); };

const signIn: H = async (d, r) => {
  const email = norm(r.body.email); const password = s(r.body.password, 1024);
  const p = isEmail(email) ? await d.store.profileByEmail(email) : null; const trust = await trustedFor(d, r.ip, p?.id);
  if (await blocked(d, r.ip, trust)) return err(403, BLOCKED_MSG);
  if (await locked(d, email)) { await ipFail(d, r, trust); return err(423, THROTTLED); }
  if ((await challengeNeeded(d, r, email, trust)) && !(await challengeOk(d, r.body.challenge))) return err(428, "Challenge required.");
  if (!p && isEmail(email)) logSignInRefused("no-profile"); // an auth user without a Selvara profile (SUPABASE.md section 5)
  const res = p && p.status !== "Rejected" ? await d.auth.signInWithPassword(email, password) : null;
  if (!p || !res) {
    logSecurityEvent({ event: "auth.sign-in.failed", route: "POST auth/sign-in", ip: r.ip, ...(p ? { userId: p.id } : { subject: subjectOf(d, email) }) }, d.now());
    await ipFail(d, r, trust); await accountFail(d, r, email, p); return (await blocked(d, r.ip, trust)) ? err(403, BLOCKED_MSG) : err(401, SIGNIN_FAILED); }
  if (p.status === "Pending") { await d.auth.signOut(res); return err(409, "Your request to join is waiting for a company admin to approve it."); }
  if (p.status === "Rejected") { await d.auth.signOut(res); return err(409, "Your request to join was not approved. Ask a company admin."); }
  const acc = await accessAtSignIn(d, p.id); if (!acc) { await d.auth.signOut(res); return noCompany(d, p.id); }
  // SSO phase S3: a company that requires single sign-on is not entered with a password (break-glass admins excepted); a person in several
  // companies is signed in to the one they used last that does not require it
  let tenantId: string | undefined; let breakGlass = false;
  if (!acc.platform && acc.company && !acc.closing) {
    const list = await d.dir.companiesOf(p.id); const last = await d.store.kvGet<string>("lastCompany", p.id);
    const ordered = [...list.filter((x) => x.company.id === last), ...list.filter((x) => x.company.id !== last)];
    let found = false;
    for (const x of ordered) { const req = await ssoRequirement(d, x.company.id, p, r.ip); if (!req || req.breakGlass) { tenantId = x.company.id; breakGlass = !!req; found = true; break; } }
    if (!found) { await d.auth.signOut(res); logSecurityEvent({ event: "auth.sso.required", route: "POST auth/sign-in", ip: r.ip, userId: p.id }, d.now()); return { status: 409, body: { error: SSO_REQUIRED, sso: true } }; }
  }
  const tid = randomId(24); const t: Ticket = { userId: p.id, email, access: res.access, refresh: res.refresh, method: "totp", tries: 0, expires: d.now() + MFA.TICKET_MS, ...(tenantId ? { tenantId, breakGlass } : {}) };
  if (isSuper(acc)) {
    const keys = await d.store.passkeysOf(p.id); t.method = "passkey"; t.challenge = randomId(32); t.register = keys.length === 0;
    await saveTicket(d, tid, t);
    return ok({ step: "passkey", ticket: tid, register: t.register, challenge: t.challenge, rpId: d.site.rpId, allow: keys.map((k) => k.id), email, name: p.person });
  }
  return codeStep(d, tid, t, res);
};
/** The second step for everyone but a platform super admin: the authenticator app (added now if the person has none), or a passkey instead. */
async function codeStep(d: Deps, tid: string, t: Ticket, res: { access: string; refresh: string }): Promise<Res> {
  const factor = await d.auth.verifiedTotpFactor(res);
  if (!factor) { const en = await d.auth.enrollTotp(res, appLabel("", 0)); t.method = "enroll"; t.factorId = en.factorId; await saveTicket(d, tid, t); return ok({ step: "enroll", ticket: tid, secret: en.secret, uri: en.uri }); }
  t.factorId = factor;
  // GAP-076 (owner's decision "Either one"): a passkey, when the person has added one, or the authenticator code completes the second step.
  // The authenticator app stays required (enrolment above, and Your account refuses removing the last one), with its recovery codes.
  const keys = await d.store.passkeysOf(t.userId);
  if (keys.length) { t.orPasskey = true; t.challenge = randomId(32); }
  await saveTicket(d, tid, t);
  return ok({ step: "mfa", ticket: tid, method: "totp", ...(keys.length ? { passkey: { challenge: t.challenge, rpId: d.site.rpId, allow: keys.map((k) => k.id) } } : {}) });
}

/* ---------- SSO phase S2b: sign-in through the company's identity provider (server/sso/connection.ts) ---------- */
const SSO_NONE = "Single sign-on is not set up for this email address. Sign in with your password.";
/** Starts single sign-on for an email address whose domain is a Verified domain of a company whose connection is on. */
const ssoStart: H = async (d, r) => {
  const email = norm(r.body.email); if (!isEmail(email)) return err(400, "Enter your work email address.");
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, undefined))) return err(403, BLOCKED_MSG);
  if ((await d.store.hit("sso-start", r.ip, 10 * MIN)) > 30) return err(429, THROTTLED);
  const tenantId = await d.dir.ssoTenantOfDomain(email.split("@").pop()!);
  if (!tenantId || !ssoEntitled(await billingAccountOf(d, { tenantId, id: "" }))) return err(404, SSO_NONE);
  const conn = await connectionOf(d, tenantId, r.ip); if (!conn || conn.status !== "Active") return err(404, SSO_NONE);
  try { const b = await ssoBegin(d, conn, { tenantId, mode: "signin", email }); return ok({ url: b.url }, [b.cookie]); }
  catch (e) { logFailure("POST auth/sso/start", e); return err(502, "Selvara could not reach your company's identity provider. Try again, or sign in with your password."); }
};
/** The browser came back from the identity provider (the /sso/callback page posts the query string). */
const ssoCallback: H = async (d, r) => {
  const back = await ssoReturned(d, r);
  const refuse = (status: number, error: string, userId?: string) => { logSecurityEvent({ event: "auth.sso.refused", route: "POST auth/sso/callback", ip: r.ip, status, ...(userId ? { userId } : {}) }, d.now()); return { status, body: { error }, cookies: [ssoClear] } satisfies Res; };
  if (back.ok === false) return refuse(back.status, back.error);
  const { pending, conn, id } = back;
  if (pending.mode === "test") {
    const c = await current(d, r); if (!c || c.p.id !== pending.testerId || c.s.tenantId !== pending.tenantId) return refuse(403, "Sign in to Selvara as the admin who started the test, then test again.");
    const test = await recordTest(d, r, pending, conn, id);
    return { status: 200, body: { test: { ok: test.ok, detail: test.detail, email: test.email, name: test.name, mfa: test.mfa } }, cookies: [ssoClear] };
  }
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, undefined))) return refuse(403, BLOCKED_MSG);
  if (!ssoEntitled(await billingAccountOf(d, { tenantId: pending.tenantId, id: "" }))) return refuse(409, SSO_NONE);
  const block = await identityBlock(d, pending.tenantId, id); if (block) return refuse(403, block);
  const who = await ssoPersonOf(d, r, conn, pending.tenantId, id); if ("error" in who) return refuse(403, who.error);
  const p = await d.store.profileById(who.userId); if (!p || p.status !== "Active") return refuse(403, "This account is not active. Ask a company admin.");
  if (await locked(d, p.email)) return refuse(423, THROTTLED, p.id);
  const m = await d.dir.membership(pending.tenantId, p.id); if (!m || m.status !== "Active") return refuse(403, (await suspendedText(d, pending.tenantId, p.id)) ?? "You are not an active member of this company. Ask a company admin.", p.id);
  const tid = randomId(24); const t: Ticket = { userId: p.id, email: p.email, access: "", refresh: "", method: "idp", tenantId: pending.tenantId, sso: conn.id, tries: 0, expires: d.now() + MFA.TICKET_MS };
  if (await trustsIdpMfa(d, pending.tenantId, conn, id, m.role)) { const out = await finish(d, r, tid, t); return { ...out, cookies: [...(out.cookies ?? []), ssoClear] }; }
  const res = await d.auth.sessionFor(p.id); if (!res) return refuse(409, "Selvara could not start the second step. Try again, or sign in with your password.", p.id);
  t.access = res.access; t.refresh = res.refresh; t.method = "totp";
  const out = await codeStep(d, tid, t, res); return { ...out, cookies: [...(out.cookies ?? []), ssoClear] };
};
/* ---------- email-first sign-in, sign-in links by email and the invitation page's context (CONTROLS AUTH-30, AUTH-31) ---------- */
/** Which first step the sign-in page shows for an address: the company's single sign-on, or the password. Decided by the address's domain
 *  alone (a verified domain of a company whose connection is on, what `auth/sso/start` already answers), never by whether an account
 *  exists, so it cannot be used to find accounts. It grants nothing: every later step checks again. */
const signInMethod: H = async (d, r) => {
  const email = norm(r.body.email); if (!isEmail(email)) return err(400, "Enter your work email address.");
  if ((await d.store.hit("sign-in-method", r.ip, 10 * MIN)) > 60) return err(429, THROTTLED);
  const tenantId = await d.dir.ssoTenantOfDomain(email.split("@").pop()!);
  let sso = false;
  if (tenantId && ssoEntitled(await billingAccountOf(d, { tenantId, id: "" }))) { const conn = await connectionOf(d, tenantId, r.ip); sso = !!conn && conn.status === "Active"; }
  return ok({ method: sso ? "sso" : "password" });
};
/** AUTH-30: whether a sign-in link may sign this person in to this company now: never platform staff, never a person who is a Company
 *  Admin of any company (owner's decision 2026-12-24: a mailbox must not stand in for an administrator's password; "any company", because
 *  a session can switch company), an active member, the company's setting on, and no single sign-on requirement. */
async function magicAllowedIn(d: Deps, tenantId: string, p: { id: string; email: string }, ip: string): Promise<boolean> {
  if (await d.dir.platformRole(p.id)) return false;
  if ((await d.dir.companiesOf(p.id)).some((c) => c.role === "admin")) return false;
  const m = await d.dir.membership(tenantId, p.id); if (!m || m.status !== "Active") return false;
  if (settingOf<string>(await governanceIn(d, { tenantId, id: "" }), "auth.magicLink") !== "on") return false;
  return !(await ssoRequirement(d, tenantId, p, ip));
}
interface MagicRec { userId: string; tenantId: string; expires: number }
/** Emails a single-use sign-in link. A well-formed request within the limits gets the same 202 whether or not a link was sent, so the
 *  answer says nothing about accounts or a company's setting (its response time is not equalised: CONTROLS AUTH-30, residual risk). A link is sent only to an active person with a confirmed authenticator (the link replaces the password, never the second
 *  step) whose account is not locked, for the company they used last that allows it. One live link per person: a new one ends the old. */
const magicRequest: H = async (d, r) => {
  const email = norm(r.body.email); if (!isEmail(email)) return err(400, "Enter a valid work email address.");
  const p = await d.store.profileByEmail(email);
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, p?.id))) return err(403, BLOCKED_MSG);
  // both limits count in the database in one step (store.hit), so requests sent at the same moment cannot pass them together
  if ((await d.store.hit("magic-ip", r.ip, 60 * MIN)) > MAGIC_LINK.IP_MAX_PER_HOUR) return err(429, "Too many sign-in link requests from your network. Try again in an hour.");
  if (!p || p.status !== "Active" || (await locked(d, email)) || !(await d.auth.mfaEnrolled(p.id))) return { status: 202 };
  const list = await d.dir.companiesOf(p.id); const last = await d.store.kvGet<string>("lastCompany", p.id);
  let tenantId: string | null = null;
  for (const x of [...list.filter((c) => c.company.id === last), ...list.filter((c) => c.company.id !== last)]) if (await magicAllowedIn(d, x.company.id, p, r.ip)) { tenantId = x.company.id; break; }
  if (!tenantId || (await d.store.hit("magic-acct", p.id, 60 * MIN)) > MAGIC_LINK.MAX_PER_HOUR) return { status: 202 };
  const token = randomId(32); const hash = await sha256Hex(token);
  const old = await d.store.kvGet<string>("magicOf", p.id); if (old) await d.store.kvDel("magic", old);
  await d.store.kvSet("magic", hash, { userId: p.id, tenantId, expires: d.now() + MAGIC_LINK.LINK_MS } satisfies MagicRec, MAGIC_LINK.LINK_MS);
  await d.store.kvSet("magicOf", p.id, hash, MAGIC_LINK.LINK_MS);
  // the token travels in the address's fragment, which browsers never send to a server, so it stays out of request logs and referrers
  const sent = await sendMail(d, email, { t: "magic-link", link: `${d.site.origin}/login#magic=${token}`, minutes: MAGIC_LINK.LINK_MIN }, { tenantId, actor: "Selvara (sign-in link)", ip: r.ip });
  if (!sent.sent) { await d.store.kvDel("magic", hash); await d.store.kvDel("magicOf", p.id); return { status: 202 }; }
  await audit(d, r, { name: p.person, id: p.id, tenantId }, "auth.magic_link.requested", "Sign-in link requested by email");
  return { status: 202 };
};
/** The page a sign-in link opens posts its token (after the person presses Continue, so a mail scanner that only loads the page uses
 *  nothing). The token is taken out of the store in the same step (single use). Everything the request checked is checked again, since
 *  the company's setting, the membership or a lock may have changed. A valid link gives the second step, never a session. */
const magicVerify: H = async (d, r) => {
  const token = s(r.body.token, 100);
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, undefined))) return err(403, BLOCKED_MSG);
  if ((await d.store.hit("magic-verify", r.ip, 10 * MIN)) > 30) return err(429, THROTTLED);
  const hash = await sha256Hex(token); const rec = MAGIC_TOKEN_RE.test(token) ? await d.store.kvTake<MagicRec>("magic", hash) : null;
  const refuse = (userId?: string): Res => { logSecurityEvent({ event: "auth.magic-link.refused", route: "POST auth/magic-link/verify", ip: r.ip, status: 400, ...(userId ? { userId } : {}) }, d.now()); return err(400, MAGIC_BAD); };
  if (!rec || rec.expires <= d.now()) return refuse();
  // only the person's newest link works, also when several were asked for at the same moment
  if ((await d.store.kvGet<string>("magicOf", rec.userId)) !== hash) return refuse(rec.userId);
  await d.store.kvDel("magicOf", rec.userId);
  const p = await d.store.profileById(rec.userId);
  if (!p || p.status !== "Active" || (await locked(d, p.email)) || !(await magicAllowedIn(d, rec.tenantId, p, r.ip))) return refuse(rec.userId);
  const res = await d.auth.sessionFor(p.id); if (!res) return refuse(p.id);
  // never a first sign-in: adding the authenticator needs the password, so a mailbox alone can never enrol a second factor
  if (!(await d.auth.verifiedTotpFactor(res))) { await d.auth.signOut(res); return refuse(p.id); }
  await notify(d, p.id, "A sign-in link sent to your email address was opened. If this was not you, change your email password and tell your company admin: nobody can finish signing in without your second step.");
  await audit(d, r, { name: p.person, id: p.id, tenantId: rec.tenantId }, "auth.magic_link.opened", `Sign-in link opened; the second step follows · ${device(r)}`);
  const tid = randomId(24); const t: Ticket = { userId: p.id, email: p.email, access: res.access, refresh: res.refresh, method: "totp", tenantId: rec.tenantId, via: "magic", tries: 0, expires: d.now() + MFA.TICKET_MS };
  return codeStep(d, tid, t, res);
};
/** AUTH-31: what the invitation page shows before the person accepts. Only the holder of a valid link gets an answer, and it never holds
 *  the invited address: typing it stays part of accepting (joinByInvite). */
const INVITE_BAD = "This invitation link is not valid or has expired. Ask your company admin for a new one.";
const inviteContext: H = async (d, r) => {
  const token = s(r.body.token, 100);
  if (await blocked(d, r.ip)) return err(403, BLOCKED_MSG);
  if ((await d.store.hit("invite-context", r.ip, 10 * MIN)) > 30) return err(429, THROTTLED);
  const c = MAGIC_TOKEN_RE.test(token) ? await d.dir.invitationContext(await sha256Hex(token)) : null;
  if (!c || c.expiresAt <= d.now()) return err(404, INVITE_BAD);
  const inv = await d.dir.invitationByToken(await sha256Hex(token));
  if (inv && (await outsideRefusal(d, inv.tenantId, inv.email))) return err(409, outsideInvited(c.company)); // single sign-on required for everyone, since it was sent
  return ok({ company: c.company, role: ROLE_LABEL[c.role] ?? "Member", invitedBy: c.invitedBy, expiresAt: c.expiresAt });
};
/** The support address for someone who cannot sign in: the same answer for everybody, signed in or not (supportContact.ts). */
const supportContactGet: H = async () => ok({ email: supportContact() });
async function wrongSecond(d: Deps, r: Req, tid: string, t: Ticket): Promise<Res> {
  t.tries += 1; logSecurityEvent({ event: "auth.second-step.failed", ip: r.ip, userId: t.userId }, d.now());
  const trust = await trustedFor(d, r.ip, t.userId);
  await ipFail(d, r, trust); const p = await d.store.profileById(t.userId); await accountFail(d, r, t.email, p);
  if (!t.alerted && t.method !== "enroll" && p) { t.alerted = true; await notify(d, p.id, t.via === "magic" ? "Someone opened a sign-in link sent to your email address but then failed the second step. If this was not you, change your email password now and tell your company admin." : "Someone entered your correct password but then failed the second step. If this was not you, change your password now."); }
  if (await locked(d, t.email)) { await d.store.kvDel("ticket", tid); return err(423, THROTTLED); }
  if (t.tries >= MFA.TRIES) { await d.store.kvDel("ticket", tid); return err(400, "Too many wrong codes. Start again."); }
  await saveTicket(d, tid, t);
  return (await blocked(d, r.ip, trust)) ? err(403, BLOCKED_MSG) : err(400, "That code is not correct.");
}
const verify: H = async (d, r) => {
  const tid = s(r.body.ticket, 100); const t = await loadTicket(d, tid); if (!t || t.method === "passkey") return err(400, "This sign-in has expired. Start again.");
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, t.userId))) return err(403, BLOCKED_MSG);
  const code = s(r.body.code, 20).trim();
  // an empty code is not an attempt: no try is used, nothing is counted against the account or the address, no alert is sent
  if (!code) return err(400, r.body.recovery === true ? "Enter a recovery code." : "Enter the 6-digit code.");
  if (r.body.recovery === true && t.method === "totp") {
    const left = await redeemRecovery(d, t.userId, code); if (left < 0) return wrongSecond(d, r, tid, t);
    await notify(d, t.userId, `A recovery code was used to sign in. ${left} left.`);
    return finish(d, r, tid, t, { recoveryLeft: left });
  }
  // Enrolment confirms the new app; afterwards a code from any of the person's apps (at most two) is accepted.
  if (!/^\d{6}$/.test(code) || !(t.method === "enroll" ? await d.auth.verifyTotp(t, t.factorId as string, code) : await d.auth.verifyAnyTotp(t, code))) return wrongSecond(d, r, tid, t);
  if (t.method === "enroll") {
    const codes = generateRecoveryCodes(MFA.RECOVERY_CODES); await storeRecovery(d, t.userId, codes);
    await d.store.kvSet("mfa", t.userId, { enrolledAt: d.now() });
    await notify(d, t.userId, "An authenticator app was added to your account and new recovery codes were issued.");
    return finish(d, r, tid, t, { recoveryCodes: codes });
  }
  return finish(d, r, tid, t);
};
async function storeRecovery(d: Deps, userId: string, codes: string[]) {
  await d.store.replaceRecovery(userId, await Promise.all(codes.map(async (c) => { const salt = randomId(8); return { userId, salt, hash: await sha256Hex(salt + ":" + c.toUpperCase().replace(/[^A-Z0-9]/g, "")) }; })));
}
async function redeemRecovery(d: Deps, userId: string, code: string): Promise<number> {
  const n = code.toUpperCase().replace(/[^A-Z0-9]/g, ""); if (n.length < 8) return -1;
  const rows = await d.store.recoveryOf(userId);
  for (const row of rows) if (!row.usedAt && same(await sha256Hex(row.salt + ":" + n), row.hash)) { await d.store.markRecoveryUsed(userId, row.hash); return rows.filter((x) => !x.usedAt).length - 1; }
  return -1;
}
const passkeyStep: H = async (d, r) => {
  const tid = s(r.body.ticket, 100); const t = await loadTicket(d, tid);
  // a super admin's passkey step, or (GAP-076) a member's code step that offered a passkey instead; never after a super admin's passkey
  if (!t || !t.challenge || !(t.method === "passkey" || (t.method === "totp" && t.orPasskey))) return err(400, "This sign-in has expired. Start again.");
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, t.userId))) return err(403, BLOCKED_MSG);
  const reg = r.body.register as { id: string; publicKey: string; clientDataJSON: string } | undefined;
  const as = r.body.assertion as { id: string; authenticatorData: string; clientDataJSON: string; signature: string } | undefined;
  const p = await d.store.profileById(t.userId) as Profile;
  if (reg) {
    if (!t.register || typeof reg.id !== "string" || typeof reg.publicKey !== "string" || !checkRegistration(s(reg.clientDataJSON, 4096), { challenge: t.challenge, origin: d.site.origin })) return wrongSecond(d, r, tid, t);
    await d.store.insertPasskey({ id: s(reg.id, 512), userId: t.userId, publicKey: s(reg.publicKey, 1024), signCount: 0, createdAt: d.now(), label: device(r) });
    await notify(d, t.userId, `A passkey was added to your account (${device(r)}).`); await audit(d, r, actorOf(p, await accessAtSignIn(d, p.id)), "auth.passkey.added", `Passkey added at first sign-in · ${device(r)}`);
    return afterPasskey(d, r, tid, t);
  }
  if (!as) return wrongSecond(d, r, tid, t);
  const key = (await d.store.passkeysOf(t.userId)).find((k) => k.id === as.id); if (!key) return wrongSecond(d, r, tid, t);
  const count = await verifyAssertion(as, { ...key }, { challenge: t.challenge, origin: d.site.origin, rpId: d.site.rpId });
  if (count === null) return wrongSecond(d, r, tid, t);
  await d.store.updatePasskey(key.id, { signCount: count });
  if (t.orPasskey) { t.method = "passkey"; return finish(d, r, tid, t); } // GAP-076: instead of the code, so nothing follows
  return afterPasskey(d, r, tid, t);
};
/** A platform super admin who also added an authenticator app gives its code after the passkey: an extra step, never instead of the passkey. */
async function afterPasskey(d: Deps, r: Req, tid: string, t: Ticket): Promise<Res> {
  const apps = await d.auth.listTotp(t.userId); if (!apps.length) return finish(d, r, tid, t);
  t.method = "totp"; t.factorId = apps[0].id; delete t.challenge; await saveTicket(d, tid, t);
  return ok({ step: "mfa", ticket: tid, method: "totp" });
}
/** Readiness of the module database: 200 when DATABASE_URL works and the schema is current, 503 otherwise (the reason goes to the log only).
 *  WS5: `scanner` says whether uploads are scanned for malware ("configured", "not configured" or "misconfigured"); it never makes the app
 *  not ready (the deploy check, .github/scripts/smoke-ready.sh, reads only `ready`), the production go-live checklist requires "configured". */
const ready: H = async (d, r) => {
  if (!d.db) return err(503, "The database is not configured.");
  try { await d.db.ensureSchema(); return ok({ ready: true, scanner: d.scannerState ?? (d.scanner ? "configured" : "not configured") }); }
  catch (e) { logFailure("GET system/ready", e, r.headers["x-vercel-id"]); return err(503, "The database is not ready."); }
};
/** An opaque mark of the person, the same at every sign-in: the browser ties unsaved text to it (lib/sessionEnd.ts). It opens nothing. */
const personMark = async (id: string) => (await sha256Hex(`person-mark|${id}`)).slice(0, 24);
/** The session's person, role and company, and the other companies they may switch to. */
const sessionInfo: H = async (d, r) => {
  const c = await current(d, r); if (!c) return err(401, "Signed out.");
  const companies = c.a.platform ? [] : (await d.dir.companiesOf(c.p.id)).map((x) => ({ ...companyView(x.company), role: x.role }));
  // WS7: the zones times are shown in (the person's own, else the company's default; the browser's when neither is set)
  const company = c.a.company && !c.a.platform ? await companyZone(d, { id: c.p.id, name: c.p.person, role: c.a.role, tenantId: c.a.company.id, ip: r.ip }).catch(() => null) : null;
  const timeZone = { user: await userZone(d, c.p.id), company };
  // duties (0037): what the screens may show beyond the role (an Internal Auditor's read-only modules); the server checks every request again
  if (c.a.company && !c.a.platform) { // phase 3a (0038): the member was active (dormant accounts, job 17); never blocks the session
    try { await d.dir.touchMember(c.a.company.id, c.p.id, d.now()); } catch (e) { logFailure("auth/session (activity)", e); }
  }
  const f = c.a.company && !c.a.platform ? await d.dir.dutyFacts(c.a.company.id, c.p.id) : null;
  const duties = f ? dutiesOf(c.a.role, f.duties, f.tier === "regulated" ? "regulated" : "standard").effective : [];
  return ok({ roleId: c.a.role, who: c.p.person, me: await personMark(c.p.id), company: companyView(c.a.company), companies, timeZone, duties, ...(c.a.closing ? { closing: c.a.closing } : {}) }); // GAP-077: the export window
};
const signOut: H = async (d, r) => {
  const c = await current(d, r);
  if (c) {
    await d.store.updateSession(c.s.idHash, { revokedAt: d.now(), revokedWhy: "Signed out" }); await audit(d, r, actorOf(c.p, c.a), "auth.signed_out", `Session ended · ${device(r)}`);
    if (c.a.platform) { // signing out ends an elevation or a support session (the company's log records the end of a support session)
      await d.sup.close(c.p.id, "signed out", r.ip, d.now(), entry(d, r, actorOf(c.p, c.a), "platform.support.ended", "signed out"));
      await recordRanOut(d, c.p, c.a.role); // GAP-086: one that ran out is recorded as expired, not as ended
      await d.plat.endElevation(c.p.id, d.now(), entry(d, r, actorOf(c.p, c.a), "platform.elevation.ended", "signed out"));
    }
  }
  // The browser also clears this site's cache and storage (preferences, cached pages): a shared computer keeps nothing of the session.
  return { ...ok(undefined, [cookie("", 0)]), headers: { "Clear-Site-Data": '"cache", "storage"' } };
};
/** The company's active admins are told of a new request to join, once per person in a week; it is a task in their My Work until one of them
 *  decided it. The person who asked gets the same answer, whatever happens here. */
const tellJoinRequest = async (d: Deps, tenantId: string, company: string, userId: string, who: string) => {
  try { if (await tellOnce(d, `${tenantId}:join-${userId}`)) await tellPeople(d, (await d.dir.admins(tenantId, "")).filter((x) => x !== userId), { tenantId, link: "/ws/team/members", text: joinNotice(who, company || "your company") }); }
  catch (e) { logFailure("join request notice", e); }
};
/** A request to join names the company by its code. The answer is the same whether or not the email or the code is known, so neither can be
 *  probed. A new person's account stays unconfirmed in Supabase (it cannot sign in) until an admin of that company approves; a person who is
 *  already active elsewhere keeps their password and gets a pending membership. Platform staff cannot join a company this way. */
const join: H = async (d, r) => {
  // EDGE-5: the name in NFC, at most 80 characters (never half an emoji)
  const name = normaliseName(Array.from(s(r.body.name, 400)).slice(0, 80).join("")); const email = norm(r.body.email); const password = s(r.body.password, 1024); const code = s(r.body.company, 40).trim().toLowerCase();
  const invite = s(r.body.invite, 100).trim();
  const bad = nameBlock(name); if (bad) return err(400, bad);
  if (!isEmail(email)) return err(400, "Enter a valid work email address.");
  // EDGE-20: a throwaway address is refused openly (this says nothing about any company or account)
  if (!invite && isDisposable(email)) return err(400, "Use your work email address. Temporary (disposable) email addresses cannot be used.");
  if (!invite && !/^[a-z0-9][a-z0-9-]{2,39}$/.test(code)) return err(400, "Enter your company code. Your company admin can tell you what it is.");
  const pw = checkPassword(password, { email, name }); if (!pw.ok) return err(400, pw.errors[0] || "Choose a stronger password.");
  if (await blocked(d, r.ip)) return err(403, BLOCKED_MSG);
  if (!(await allow(d, r.ip, "join", IP_POLICY.JOIN_MAX, IP_POLICY.JOIN_WINDOW_MS))) return err(429, "Too many requests to join from your network. Try again in an hour.");
  if (invite) { await joinByInvite(d, r, { name, email, password, token: invite }); return { status: 202 }; }
  const tenantId = await d.dir.companyByCode(code); if (!tenantId) return { status: 202 };
  // EDGE-20: a company that accepts only its own email domains. The answer stays the same 202 (codes cannot be probed); the person is told by
  // email, which only the address's owner reads. Nothing is created, so the admins see no request.
  const policy = await d.dir.joinPolicy(tenantId);
  if (!domainAllowed(email, policy.domains)) {
    await sendMail(d, email, { t: "join-domain", company: policy.company || "This company" }, { tenantId, actor: "Selvara (request to join)", ip: r.ip });
    return { status: 202 };
  }
  const existing = await d.store.profileByEmail(email);
  let userId = existing?.id;
  if (!existing || existing.status === "Rejected") {
    if (existing) {
      try { await d.auth.setPassword(existing.id, password); }
      catch (e) { if (!(e instanceof PasswordRefused)) throw e; await joinPasswordRefused(d, r, e, email, tenantId, policy.company, "join"); return { status: 202 }; }
      await d.store.updateProfile(existing.id, { status: "Pending", requestedAt: d.now(), person: name });
    }
    else {
      // EDGE-2: a second, simultaneous request for the same new email (a double tap) finds the account the first one just made, and answers the same
      try { userId = await d.auth.createUser(email, password, name); await d.store.insertProfile({ id: userId, email, person: name, status: "Pending", requestedAt: d.now() }); }
      catch (e) {
        if (e instanceof PasswordRefused) { await joinPasswordRefused(d, r, e, email, tenantId, policy.company, "join"); return { status: 202 }; } // GAP-075: nothing was created
        const now = await d.store.profileByEmail(email);
        // the account exists but its profile is still being written by the other request (or an earlier attempt left an auth user without a
        // profile, which the operator sees in the log): the person gets the same answer as always
        if (!now) { logFailure("POST auth/join-requests", e); return { status: 202 }; }
        userId = now.id;
      }
    }
  } else if (await d.dir.platformRole(existing.id)) return { status: 202 };
  const who = existing && existing.status === "Active" ? existing.person : name;
  const added = await d.dir.requestToJoin(tenantId, userId as string, d.now(), entry(d, r, { name: `${who} (not signed in)`, id: userId, tenantId }, "team.join.requested", `${who} <${email}>`));
  if (added) await tellJoinRequest(d, tenantId, policy.company, userId as string, who);
  // a request to join never ends a suspension: the answer stays the same, and the person is told by email what does, never why
  else if ((await d.dir.membership(tenantId, userId as string))?.status === "Suspended") await sendMail(d, email, { t: "join-suspended", company: policy.company || "the company" }, { tenantId, actor: "Selvara (request to join)", ip: r.ip });
  return { status: 202 };
};
/** Joining with an invitation link (slice 2c): the token's hash names one pending invitation, and the email must be the invited one. The answer
 *  is the same 202 whatever happens, so neither the token nor the email nor a password can be tested this way. A new account is confirmed at
 *  once (an admin invited it); a person who already has an active account proves it with their own password, which is never changed here. */
async function joinByInvite(d: Deps, r: Req, i: { name: string; email: string; password: string; token: string }): Promise<void> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(i.token)) return;
  const inv = await d.dir.invitationByToken(await sha256Hex(i.token));
  if (!inv || inv.email !== i.email || inv.expiresAt <= d.now()) return;
  if (await outsideRefusal(d, inv.tenantId, i.email)) return; // the invitation page says so (inviteContext); it stays open
  const existing = await d.store.profileByEmail(i.email);
  if (existing && (await d.dir.platformRole(existing.id))) return;
  let userId: string; let who = i.name;
  try {
    if (existing?.status === "Active") {
      // as everywhere the current password is asked for: refused while the account is locked, and a wrong one counts towards the lock. Not
      // counted against the network, whose block would show in the answer.
      const t = (await locked(d, i.email)) ? null : await d.auth.signInWithPassword(i.email, i.password);
      if (!t || t.userId !== existing.id) {
        if (!(await locked(d, i.email))) { logSecurityEvent({ event: "auth.reauth.failed", ip: r.ip, userId: existing.id }, d.now()); await accountFail(d, r, i.email, existing); }
        // the page's answer stays the same; the person is told by email, which only the address's owner reads (sendMail limits how many)
        await sendMail(d, i.email, { t: "invite-password", company: (await d.dir.joinPolicy(inv.tenantId)).company || "This company" }, { tenantId: inv.tenantId, actor: "Selvara (invitation)", ip: r.ip });
        return;
      }
      await d.auth.signOut(t); userId = existing.id; who = existing.person;
    } else if (existing) { userId = existing.id; await d.auth.setPassword(userId, i.password); await d.store.updateProfile(userId, { person: i.name }); }
    else { userId = await d.auth.createUser(i.email, i.password, i.name); await d.store.insertProfile({ id: userId, email: i.email, person: i.name, status: "Pending", requestedAt: d.now() }); }
  } catch (e) {
    // GAP-075: the password was refused before anything changed; the invitation stays open
    if (!(e instanceof PasswordRefused)) throw e;
    await joinPasswordRefused(d, r, e, i.email, inv.tenantId, (await d.dir.joinPolicy(inv.tenantId)).company, "invite"); return;
  }
  const done = await d.dir.acceptInvitation(inv.tenantId, userId, inv.id, d.now(), entry(d, r, { name: `${who} (not signed in)`, id: userId, tenantId: inv.tenantId }, "member.invitation.accepted", `${who} <${i.email}> as ${inv.role}`));
  if (done && existing?.status !== "Active") { await d.auth.confirmUser(userId); await d.store.updateProfile(userId, { status: "Active", decidedBy: "Invitation", reason: "Accepted an invitation" }); }
  if (done && existing?.status === "Active") {
    const others = (await d.dir.companiesOf(userId)).some((m) => m.company.id !== inv.tenantId);
    await notify(d, userId, `You joined ${(await d.dir.joinPolicy(inv.tenantId)).company || "a company"} as ${ROLE_LABEL[inv.role] ?? "Member"}.${others ? " To work there, open your account menu and choose it under Switch company." : ""}`);
  }
}
/** GAP-075: Supabase Auth refused the password chosen on a request to join or an invitation (with leaked-password protection on: found in breach
 *  data). The answer stays the same 202, so company codes, accounts and invitations cannot be probed with it; the person is told by email,
 *  which only the address's owner reads, and asks again with another password. Nothing was created or changed. */
async function joinPasswordRefused(d: Deps, r: Req, e: PasswordRefused, email: string, tenantId: string, company: string, via: "join" | "invite"): Promise<void> {
  logSecurityEvent({ event: e.breached ? "auth.password.breached" : "auth.password.refused", route: "POST auth/join-requests", ip: r.ip, status: 202, subject: subjectOf(d, email) }, d.now());
  await sendMail(d, email, { t: "password-refused", via, company: company || "This company", breached: e.breached }, { tenantId, actor: via === "join" ? "Selvara (request to join)" : "Selvara (invitation)", ip: r.ip });
}
/** GAP-075: the same refusal on a reset or a change, where the person has already proved who they are: they are told at once (400). */
function passwordRefusedAnswer(d: Deps, r: Req, e: PasswordRefused, route: string, userId: string): Res {
  logSecurityEvent({ event: e.breached ? "auth.password.breached" : "auth.password.refused", route, ip: r.ip, status: 400, userId }, d.now());
  return err(400, passwordRefusedMessage(e));
}
const resetRequest: H = async (d, r) => {
  const email = norm(r.body.email); if (!isEmail(email)) return err(400, "Enter a valid work email address.");
  const p = await d.store.profileByEmail(email);
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, p?.id))) return err(403, BLOCKED_MSG);
  if (!(await allow(d, r.ip, "reset", RESET.MAX_PER_HOUR, 60 * MIN))) return err(429, "Too many reset requests from your network. Try again in an hour.");
  if (p && p.status === "Active" && (await allow(d, "acct:" + p.id, "reset", RESET.MAX_PER_HOUR, 60 * MIN))) {
    await d.store.kvSet("resetReq", p.id, d.now(), RESET.LINK_MS); // SEC-17: the server's own record of the request
    await d.auth.sendResetEmail(email, `${d.site.origin}/login`);
    await notify(d, p.id, "A password reset was requested for your account. If this was not you, you can ignore it: your password has not changed.");
    await audit(d, r, actorOf(p, await accessAtSignIn(d, p.id)), "auth.password.reset_requested", "Password reset link requested by email");
  }
  return { status: 202 };
};
/** The reset link from Supabase's email brings a short recovery session; the page sends it as `token` (base64url JSON of access and refresh). */
async function recoveryOf(d: Deps, token: unknown): Promise<{ userId: string; t: { access: string; refresh: string }; used: string } | null> {
  try {
    const t = JSON.parse(Buffer.from(s(token, 8192), "base64url").toString()) as { access: string; refresh: string };
    if (typeof t.access !== "string" || typeof t.refresh !== "string") return null;
    const used = await sha256Hex(t.access); if (await d.store.kvGet("resetUsed", used)) return null;
    const userId = await d.auth.userOfRecovery(t); if (!userId) return null;
    // SEC-17: only within RESET.LINK_MS of a request this server recorded, and never after the password has changed since
    const askedAt = await d.store.kvGet<number>("resetReq", userId); if (!askedAt || d.now() - askedAt > RESET.LINK_MS) return null;
    return { userId, t, used };
  } catch { return null; }
}
const resetCheck: H = async (d, r) => ok({ valid: !!(await recoveryOf(d, r.path[3])) });
const resetDo: H = async (d, r) => {
  const rec = await recoveryOf(d, r.body.token); if (!rec) return err(400, "This link is not valid or has expired. Ask for a new one.");
  const p = await d.store.profileById(rec.userId); if (!p || p.status !== "Active") return err(400, "This link is not valid or has expired. Ask for a new one.");
  const tries = ((await d.store.kvGet<number>("resetTries", rec.used)) || 0);
  if (tries >= RESET.CODE_TRIES) return err(400, "Too many wrong codes. Ask for a new link.");
  const code = s(r.body.code, 20).trim(); const factor = await d.auth.verifiedTotpFactor(rec.t);
  if (!factor) return err(400, NO_FACTOR_RESET);
  const second = (/^\d{6}$/.test(code) && (await d.auth.verifyTotp(rec.t, factor, code))) || (await redeemRecovery(d, rec.userId, code)) >= 0;
  if (!second) { await d.store.kvSet("resetTries", rec.used, tries + 1, 60 * MIN); return err(400, tries + 1 >= RESET.CODE_TRIES ? "Too many wrong codes. Ask for a new link." : "That code is not correct."); }
  const pw = checkPassword(s(r.body.password, 1024), { email: p.email, name: p.person }); if (!pw.ok) return err(400, pw.errors[0] || "Choose a stronger password.");
  try { await d.auth.setPassword(p.id, s(r.body.password, 1024)); }
  catch (e) { if (e instanceof PasswordRefused) return passwordRefusedAnswer(d, r, e, "POST auth/password/reset", p.id); throw e; } // the link stays usable
  await d.store.kvSet("resetUsed", rec.used, 1, 24 * 60 * MIN); await d.store.kvDel("resetReq", p.id);
  await d.auth.signOut(rec.t);
  let ended = 0; for (const x of await d.store.sessionsOf(p.id)) if (!x.revokedAt) { ended++; await d.store.updateSession(x.idHash, { revokedAt: d.now(), revokedWhy: "Password reset" }); }
  await endLostElevation(d, p.id);
  await d.store.kvDel("lock", p.email);
  await notify(d, p.id, `Your password was reset${ended ? ` and ${ended} session${ended === 1 ? " was" : "s were"} signed out` : ""}. If this was not you, contact your administrator now.`);
  await audit(d, r, actorOf(p, await accessAtSignIn(d, p.id)), "auth.password.reset", "Password set with an emailed reset link");
  return ok();
};

/** An approved password recovery (passwordRecovery.ts; owner decision of 2026-12-29), for someone without an authenticator: whether its link still
 *  opens, then the new password, once. It never signs anybody in: the next sign-in asks for the new password and sets up an authenticator. */
const recoveryGate = async (d: Deps, r: Req): Promise<Res | null> => {
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, undefined))) return err(403, BLOCKED_MSG);
  return (await d.store.hit("recover-verify", r.ip, 10 * MIN)) > 30 ? err(429, THROTTLED) : null;
};
const recoveryCheck: H = async (d, r) => (await recoveryGate(d, r)) ?? ok({ valid: !!(await openRecoveryLink(d, s(r.body.token, 100), r.ip)) });
const recoveryDo: H = async (d, r) => {
  const no = await recoveryGate(d, r); if (no) return no;
  const refuse = (userId?: string): Res => { logSecurityEvent({ event: "auth.recovery.refused", route: "POST auth/account-recovery", ip: r.ip, status: 400, ...(userId ? { userId } : {}) }, d.now()); return err(400, RECOVERY_BAD); };
  const x = await openRecoveryLink(d, s(r.body.token, 100), r.ip); const p = x && (await d.store.profileById(x.link.userId)); if (!x || !p) return refuse();
  const next = s(r.body.password, 1024); const pw = checkPassword(next, { email: p.email, name: p.person }); if (!pw.ok) return err(400, pw.errors[0] || "Choose a stronger password.");
  if (!(await takeRecoveryLink(d, x.hash))) return refuse(p.id); // used or ended at this moment
  try { await d.auth.setPassword(p.id, next); }
  catch (e) { await restoreRecoveryLink(d, x.hash, x.link); if (e instanceof PasswordRefused) return passwordRefusedAnswer(d, r, e, "POST auth/account-recovery", p.id); throw e; } // the link stays usable
  await d.store.kvDel("resetReq", p.id); await d.store.kvDel("lock", p.email);
  let ended = 0; for (const q of await d.store.sessionsOf(p.id)) if (!q.revokedAt) { ended++; await d.store.updateSession(q.idHash, { revokedAt: d.now(), revokedWhy: "Password recovery" }); }
  await endLostElevation(d, p.id);
  await notify(d, p.id, `You chose a new password with an approved recovery link${ended ? `; ${ended} session${ended === 1 ? " was" : "s were"} signed out` : ""}. If this was not you, tell your company admin now.`);
  const text = `${p.person} chose a new password with an approved recovery link; request ${x.link.requestId}; they add an authenticator at the next sign-in`;
  await audit(d, r, { name: p.person, id: p.id, tenantId: x.link.tenantId }, "auth.password.recovered", text);
  if (x.link.platform) await audit(d, r, { name: p.person, id: p.id, tenantId: null, platform: true }, "auth.password.recovered", text);
  return ok();
};

/* ---------- signed-in endpoints ---------- */
/** A signed-in route. The page's company must be the session's (ACC-13): checked before anything else runs, for the account, workspace and platform
 *  routes alike. Left out: /auth/* (signing in, switching company, the session itself) and the two support session routes, which compare the
 *  company that session is open for (support.ts). Routes that do not use the session cookie (API keys, SCIM, webhooks, the vendor portal, the
 *  Trust Center, scheduled jobs) never come through here. GAP-077: in a closing company's export window a session may read (GET), use the export routes and place a
 *  legal hold or decide a flagged export (closure.ts closingMay), nothing else. */
const signed = (h: (d: Deps, r: Req, c: Ctx) => Promise<Res>): H => async (d, r) => {
  const c = await current(d, r); if (!c) return err(401, "Sign in first.");
  const other = r.path[0] === "auth" || SUPPORT_SESSION_ROUTES.has(r.route ?? "") ? null : otherCompany(r, c.a.company?.ref ?? null);
  if (other) {
    // one line for monitoring when a change was refused (a tab left open also asks for its notices every minute: reads are not logged); a page
    // from before an update, which names no company, has its own event
    if (r.method !== "GET") logSecurityEvent({ event: r.company === null ? "session.page.outdated" : "session.company.mismatch", route: r.route, status: 409, ip: r.ip, userId: c.p.id, session: c.s.idHash.slice(0, 16), requestId: r.headers["x-vercel-id"] }, d.now());
    return other;
  }
  if (c.a.closing && r.method !== "GET" && !closingMay(r.route ?? "", r.path)) return err(403, closingOnly(c.a.closing.exportUntil));
  return h(d, r, c);
};
const security = signed(async (d, r, { s: me, p, a }) => {
  const sessions = (await d.store.sessionsOf(p.id)).filter((x) => !x.revokedAt && x.expiresAt > d.now());
  const recovery = await d.store.recoveryOf(p.id); const mfa = await d.store.kvGet<{ enrolledAt: number }>("mfa", p.id); const apps = await d.auth.listTotp(p.id); const own = await ssoNotEnough(d, me);
  return ok({
    email: p.email, person: p.person, demo: false, thisSignIn: await d.store.kvGet("last", p.id),
    sessions: sessions.map((x) => ({ id: x.idHash.slice(0, 16), device: x.device, ip: x.ip, startedAt: x.createdAt, current: x.idHash === me.idHash, expiresAt: x.expiresAt })),
    notices: (await d.store.noticesOf(p.id, 20)).map((n) => ({ id: n.id, at: n.at, text: n.text })),
    mfa: apps.length ? { enrolledAt: mfa?.enrolledAt ?? apps[0].createdAt, codesLeft: recovery.filter((x) => !x.usedAt).length } : null,
    authenticators: apps.map((x) => ({ id: x.id, label: x.label, addedAt: x.createdAt })), authenticatorsMax: MFA.MAX_APPS,
    passkeys: (await d.store.passkeysOf(p.id)).map((k) => ({ id: k.id, label: k.label, createdAt: k.createdAt })), passkeyRequired: isSuper(a),
    ...(me.authMethod === "sso" ? { sso: { fresh: apps.length ? !own && (await recentAuth(d, me)) : await ssoFirstApp(d, me, p.id, r.ip), ...(own ? { ownPassword: true } : {}) } } : {}),
  });
});
/* Guided tours (per person, on their account): how often a module's walkthrough starts by itself, and which version of each the person
   has finished or skipped. A display preference only: no record, no audit entry. */
const TOUR_FREQ = ["first", "updates", "off"] as const;
type TourPrefs = { freq: (typeof TOUR_FREQ)[number]; seen: Record<string, number> };
const tourPrefs = async (d: Deps, id: string): Promise<TourPrefs> => (await d.store.kvGet<TourPrefs>("tours", id)) ?? { freq: "first", seen: {} };
const getTours = signed(async (d, _r, { p }) => ok(await tourPrefs(d, p.id)));
/* WS7: the person's own time zone for showing times (an IANA name, or null for the company's default). Kept with the person, audited with
   the value before and after (in the session's company log, or the platform's). */
const getZone = signed(async (d, _r, { p }) => ok({ timeZone: await userZone(d, p.id) }));
const putZone = signed(async (d, r, { p, a }) => {
  let tz: string | null;
  try { tz = zoneOf(r.body.timeZone); } catch (e) { if (e instanceof WsRefused) return err(400, e.message); throw e; }
  const before = await userZone(d, p.id); if (before === tz) return ok({ timeZone: tz });
  if (tz) await d.store.kvSet("time-zone", p.id, tz); else await d.store.kvDel("time-zone", p.id);
  await d.store.audit({ ...entry(d, r, actorOf(p, a), "account.time_zone.changed", `${before ?? "company default"} → ${tz ?? "company default"}`, "Access"), changes: { timeZone: { from: before, to: tz } } });
  return ok({ timeZone: tz });
});
const putTours = signed(async (d, r, { p }) => {
  const cur = await tourPrefs(d, p.id); const b = r.body;
  if (b.freq !== undefined) { if (!TOUR_FREQ.includes(b.freq as TourPrefs["freq"])) return err(400, "Unknown tour setting."); cur.freq = b.freq as TourPrefs["freq"]; }
  if (b.reset === true) cur.seen = {};
  if (b.seen !== undefined) {
    if (!b.seen || typeof b.seen !== "object" || Array.isArray(b.seen)) return err(400, "Invalid tour progress.");
    for (const [k, v] of Object.entries(b.seen as Record<string, unknown>)) {
      if (!/^[a-z]{2,20}(\.[a-z]{2,12})?$/.test(k) || !Number.isInteger(v) || (v as number) < 1 || (v as number) > 1000) return err(400, "Invalid tour progress.");
      cur.seen[k] = v as number;
    }
    if (Object.keys(cur.seen).length > 200) return err(400, "Invalid tour progress."); // a module or a role group's variant of it (`vendors.manage`)
  }
  await d.store.kvSet("tours", p.id, cur); return ok(cur);
});
const reauth = signed(async (d, r, { s: me, p }) => {
  const trust = await trustedFor(d, r.ip, p.id); if (await blocked(d, r.ip, trust)) return err(403, BLOCKED_MSG);
  if (await locked(d, p.email)) return err(423, THROTTLED);
  const res = await d.auth.signInWithPassword(p.email, s(r.body.password, 1024));
  if (!res) { logSecurityEvent({ event: "auth.reauth.failed", ip: r.ip, userId: p.id }, d.now()); await ipFail(d, r, trust); await accountFail(d, r, p.email, p); return err(400, "That password is not correct."); }
  await d.auth.signOut(res); await passwordConfirmed(d, me); return ok();
});
const changePassword = signed(async (d, r, { s: me, p, a }) => {
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, p.id))) return err(403, BLOCKED_MSG);
  if (await locked(d, p.email)) return err(423, THROTTLED);
  const res = await d.auth.signInWithPassword(p.email, s(r.body.current, 1024));
  if (!res) { logSecurityEvent({ event: "auth.reauth.failed", ip: r.ip, userId: p.id }, d.now()); await ipFail(d, r, await trustedFor(d, r.ip, p.id)); await accountFail(d, r, p.email, p); return err(400, "That password is not correct."); }
  await d.auth.signOut(res);
  const next = s(r.body.next, 1024); const pw = checkPassword(next, { email: p.email, name: p.person }); if (!pw.ok) return err(400, pw.errors[0] || "Choose a stronger password.");
  if (next === s(r.body.current, 1024)) return err(400, "Choose a password you are not using now.");
  try { await d.auth.setPassword(p.id, next); }
  catch (e) { if (e instanceof PasswordRefused) return passwordRefusedAnswer(d, r, e, "POST me/password", p.id); throw e; } // nothing changed
  await passwordConfirmed(d, me); await d.store.kvDel("resetReq", p.id); // SEC-17: outstanding reset links die
  let ended = 0; for (const x of await d.store.sessionsOf(p.id)) if (!x.revokedAt && x.idHash !== me.idHash) { ended++; await d.store.updateSession(x.idHash, { revokedAt: d.now(), revokedWhy: "Password changed" }); }
  await endLostElevation(d, p.id);
  await notify(d, p.id, `Your password was changed${ended ? ` and ${ended} other session${ended === 1 ? " was" : "s were"} signed out` : ""}. If this was not you, reset it now.`);
  await audit(d, r, actorOf(p, a), "auth.password.changed", "Password changed after re-entering the current one"); return ok();
});
const newCodes = signed(async (d, r, { s: me, p, a }) => {
  const no = await accountGate(d, r, { s: me, p }, ACCOUNT_PURPOSE.codes); if (no) return no;
  if (!(await d.store.kvGet("mfa", p.id))) return err(400, "Add an authenticator app first.");
  const codes = generateRecoveryCodes(MFA.RECOVERY_CODES); await storeRecovery(d, p.id, codes);
  await notify(d, p.id, "New recovery codes were issued. The old ones no longer work."); await audit(d, r, actorOf(p, a), "recovery.codes.regenerated", "New recovery codes issued; earlier codes no longer work");
  return ok({ codes });
});
/* Authenticator apps from Your account (owner decision 2026-11-24). Each change needs the password again and a code from an app the person
   already uses; a lost app is replaced with a recovery code instead, which removes every app first. At most MFA.MAX_APPS apps. The set-up
   key and URI are returned once (responseGuard.ts ALLOWED); the session tokens wait sealed until the first code from the new app confirms it. */
type AppSetup = { factorId: string; access: string; refresh: string; label: string; replaces?: string; tries: number; expires: number; /** BP-029 */ sso?: boolean };
const failAuth = async (d: Deps, r: Req, p: Profile) => { logSecurityEvent({ event: "auth.reauth.failed", ip: r.ip, userId: p.id }, d.now()); await ipFail(d, r, await trustedFor(d, r.ip, p.id)); await accountFail(d, r, p.email, p); };
const appAdd = signed(async (d, r, { s: me, p, a }) => {
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, p.id))) return err(403, BLOCKED_MSG);
  const prev = await d.store.kvGet<string>("appadd", me.idHash); // a set-up left unfinished ends here
  if (prev) { const o = await unseal<AppSetup>(d.secret, prev); await d.store.kvDel("appadd", me.idHash); if (o) await d.auth.signOut(o); }
  const sso = me.authMethod === "sso" && !r.body.password && r.body.recovery !== true && r.body.replaces === undefined;
  const first = sso && (await ssoFirstApp(d, me, p.id, r.ip));
  if (sso && !first && !(await d.auth.listTotp(p.id)).length) return err(409, SSO_APP_AGAIN);
  if (!first && (await locked(d, p.email))) return err(423, THROTTLED);
  const res = first ? await d.auth.sessionFor(p.id) : await d.auth.signInWithPassword(p.email, s(r.body.password, 1024));
  if (!res && first) return err(409, SSO_APP_AGAIN);
  if (!res) { await failAuth(d, r, p); return err(400, "That password is not correct."); }
  const apps = await d.auth.listTotp(p.id); const code = s(r.body.code, 20).trim(); const recovery = r.body.recovery === true;
  const replaces = typeof r.body.replaces === "string" ? s(r.body.replaces, 100) : undefined;
  const stop = async (status: number, m: string) => { await d.auth.signOut(res); return err(status, m); };
  if (replaces !== undefined && !apps.some((x) => x.id === replaces)) return stop(404, "Authenticator app not found.");
  if (!recovery && replaces === undefined && apps.length >= MFA.MAX_APPS) return stop(409, `You already have ${MFA.MAX_APPS} authenticator apps. Replace or remove one first.`);
  const label = appLabel(r.body.label, replaces !== undefined ? apps.length - 1 : recovery ? 0 : apps.length);
  let en: { factorId: string; secret: string; uri: string; access: string; refresh: string } | null;
  if (recovery) {
    const left = await redeemRecovery(d, p.id, code); if (left < 0) { await failAuth(d, r, p); return stop(400, "That recovery code is not correct or was already used."); }
    for (const x of apps) await d.auth.removeTotp(p.id, x.id);
    await notify(d, p.id, `A recovery code was used to replace your authenticator app${apps.length === 1 ? "" : "s"}. ${left} recovery code${left === 1 ? "" : "s"} left.`);
    await audit(d, r, actorOf(p, a), "auth.totp.removed_with_recovery_code", "Authenticator app removed using a recovery code");
    en = { ...(await d.auth.enrollTotp(res, label)), access: res.access, refresh: res.refresh };
  } else if (apps.length) {
    if (!/^\d{6}$/.test(code)) return stop(400, "Enter the 6-digit code from an authenticator app you already use.");
    en = await d.auth.enrollTotpStepUp(res, code, label); if (!en) { await failAuth(d, r, p); return stop(400, "That code is not correct."); }
  } else en = { ...(await d.auth.enrollTotp(res, label)), access: res.access, refresh: res.refresh }; // no app yet: the password (or the fresh single sign-on) is the check
  const setup: AppSetup = { factorId: en.factorId, access: en.access, refresh: en.refresh, label, replaces: recovery ? undefined : replaces, tries: 0, expires: d.now() + MFA.SETUP_MS, ...(first ? { sso: true } : {}) };
  await d.store.kvSet("appadd", me.idHash, await seal(d.secret, setup), MFA.SETUP_MS);
  return ok({ secret: en.secret, uri: en.uri, label });
});
const appVerify = signed(async (d, r, { s: me, p, a }) => {
  const raw = await d.store.kvGet<string>("appadd", me.idHash); const t = raw ? await unseal<AppSetup>(d.secret, raw) : null;
  if (!t || t.expires <= d.now()) return err(400, "This set-up has expired. Start again.");
  const code = s(r.body.code, 20).trim();
  if (!/^\d{6}$/.test(code) || !(await d.auth.verifyTotp(t, t.factorId, code))) {
    t.tries += 1; await ipFail(d, r, await trustedFor(d, r.ip, p.id));
    if (t.tries >= MFA.TRIES) { await d.store.kvDel("appadd", me.idHash); await d.auth.signOut(t); return err(400, "Too many wrong codes. Start again."); }
    await d.store.kvSet("appadd", me.idHash, await seal(d.secret, t), Math.max(1000, t.expires - d.now())); return err(400, "That code is not correct.");
  }
  await d.store.kvDel("appadd", me.idHash);
  if (t.replaces) await d.auth.removeTotp(p.id, t.replaces);
  await d.auth.signOut(t);
  if (!(await d.store.kvGet("mfa", p.id))) await d.store.kvSet("mfa", p.id, { enrolledAt: d.now() });
  let codes: string[] | undefined;
  if (!(await d.store.recoveryOf(p.id)).some((x) => !x.usedAt)) { codes = generateRecoveryCodes(MFA.RECOVERY_CODES); await storeRecovery(d, p.id, codes); }
  await notify(d, p.id, `An authenticator app ("${t.label}") was ${t.replaces ? "added in place of another one" : "added"}${codes ? " and new recovery codes were issued" : ""}. If this was not you, change your password now.`);
  await audit(d, r, actorOf(p, a), t.replaces ? "auth.totp.replaced" : "auth.totp.added", `Authenticator app "${t.label}" ${t.replaces ? "added in place of another" : "added"}${codes ? "; recovery codes issued" : ""}${t.sso ? "; confirmed by a fresh single sign-on" : ""}`);
  return ok(codes ? { recoveryCodes: codes } : {});
});
const appRemove = signed(async (d, r, { p, a }) => {
  if (await blocked(d, r.ip, await trustedFor(d, r.ip, p.id))) return err(403, BLOCKED_MSG);
  if (await locked(d, p.email)) return err(423, THROTTLED);
  const id = s(r.path[2], 100); const apps = await d.auth.listTotp(p.id);
  if (!apps.some((x) => x.id === id)) return err(404, "Authenticator app not found.");
  if (apps.length <= 1 && !isSuper(a)) return err(400, "Your account needs an authenticator app. Add another one first, or use Replace.");
  const res = await d.auth.signInWithPassword(p.email, s(r.body.password, 1024));
  if (!res) { await failAuth(d, r, p); return err(400, "That password is not correct."); }
  const code = s(r.body.code, 20).trim(); const good = /^\d{6}$/.test(code) && !!(await d.auth.verifyAnyTotp(res, code)); await d.auth.signOut(res);
  if (!good) { await failAuth(d, r, p); return err(400, "That code is not correct."); }
  await d.auth.removeTotp(p.id, id);
  await notify(d, p.id, "An authenticator app was removed from your account. If this was not you, change your password now.");
  await audit(d, r, actorOf(p, a), "auth.totp.removed", "Authenticator app removed"); return ok();
});
const revokeOthers = signed(async (d, r, { s: me, p, a }) => {
  let n = 0; for (const x of await d.store.sessionsOf(p.id)) if (!x.revokedAt && x.idHash !== me.idHash) { n++; await d.store.updateSession(x.idHash, { revokedAt: d.now(), revokedWhy: "Signed out from another session" }); }
  await endLostElevation(d, p.id);
  if (n) await notify(d, p.id, `${n} other session${n === 1 ? " was" : "s were"} signed out from ${device(r)}.`);
  await audit(d, r, actorOf(p, a), "session.others.revoked", `${n} other session${n === 1 ? "" : "s"} signed out · from ${device(r)}`); return ok(n);
});
const passkeyOptions = signed(async (d, r, { s: me, p, a }) => {
  const no = await accountGate(d, r, { s: me, p }, ACCOUNT_PURPOSE.addPasskey); if (no) return no;
  // GAP-076: for everyone but a platform super admin a passkey is an alternative to the authenticator app, never a replacement for it
  if (!isSuper(a) && !(await d.auth.listTotp(p.id)).length) return err(409, PASSKEY_NEEDS_APP);
  const challenge = randomId(32); await d.store.kvSet("pkadd", me.idHash, challenge, 5 * MIN);
  return ok({ challenge, rpId: d.site.rpId, exclude: (await d.store.passkeysOf(p.id)).map((k) => k.id), email: p.email, name: p.person });
});
const passkeyAdd = signed(async (d, r, { s: me, p, a }) => {
  const challenge = await d.store.kvGet<string>("pkadd", me.idHash); await d.store.kvDel("pkadd", me.idHash);
  if (challenge && !isSuper(a) && !(await d.auth.listTotp(p.id)).length) return err(409, PASSKEY_NEEDS_APP);
  if (!challenge || !checkRegistration(s(r.body.clientDataJSON, 4096), { challenge, origin: d.site.origin })) return err(400, "That passkey could not be verified.");
  const label = passkeyLabel(r.body.label, device(r), await d.store.passkeysOf(p.id));
  await d.store.insertPasskey({ id: s(r.body.id, 512), userId: p.id, publicKey: s(r.body.publicKey, 1024), signCount: 0, createdAt: d.now(), label });
  await notify(d, p.id, `A passkey was added to your account (${label}).`); await audit(d, r, actorOf(p, a), "auth.passkey.added", `Passkey added · ${label}`); return ok();
});
const passkeyDelete = signed(async (d, r, { s: me, p, a }) => {
  const no = await accountGate(d, r, { s: me, p }, ACCOUNT_PURPOSE.removePasskey); if (no) return no;
  const keys = await d.store.passkeysOf(p.id); const id = s(r.path[2], 512);
  const key = keys.find((k) => k.id === id); if (!key) return err(404, "Passkey not found.");
  if (isSuper(a) && keys.length <= 1) return err(400, "Platform super admins must keep at least one passkey.");
  await d.store.deletePasskey(id); const gone = passkeyGone(key); await notify(d, p.id, gone.notice); await audit(d, r, actorOf(p, a), "auth.passkey.removed", gone.audit); return ok();
});

/** Switches the session to another company the person is an active member of (D1: one company per session). Platform staff reach a company
 *  only through an elevated session, never this way. Audited in the company switched to, whose log names no other company. */
const switchCompany = signed(async (d, r, { s: me, p, a }) => {
  if (a.platform) return err(403, "Platform staff open a company workspace only through an elevated session.");
  const code = s(r.body.company, 40).trim().toLowerCase();
  const to = (await d.dir.companiesOf(p.id)).find((x) => x.company.ref === code); if (!to) return err(404, "Company not found.");
  // SSO phase S3 (V-006-6): a company that requires single sign-on is entered only from a session that came through its connection
  const req = await ssoRequirement(d, to.company.id, p, r.ip);
  if (req && !req.breakGlass && me.ssoConnection !== req.conn.id) return { status: 409, body: { error: `${to.company.name} signs in with single sign-on. Sign out, then choose Use single sign-on with your work email.`, sso: true } };
  // SOD_MATRIX section 38, CONTROLS AUTH-24: a session opened by one company's single sign-on (or by a method not recorded) enters another
  // company only once the person confirms with their Selvara password and their own second step, for that company; never on the provider's word
  const confirmed = to.company.id !== me.tenantId && notByPassword(me);
  if (confirmed) { const no = await confirmGate(d, r, { s: me, p }, enterCompanyPurpose(to.company.ref), enterCompanyMsg(to.company.name)); if (no) return no; }
  if (req?.breakGlass && me.ssoConnection !== req.conn.id) await breakGlassUsed(d, to.company.id, p, r.ip, "switched into the company", (action, target) => audit(d, r, actorOf(p, { role: to.role, platform: false, company: to.company }), action, target), (u, text, to, at) => notify(d, u, text, to, at));
  // AUTH-30: a session that began with a sign-in link enters only a company that allows sign-in links (the link never widens to a company
  // that has the setting off)
  if (me.authMethod === "magic" && !(await magicAllowedIn(d, to.company.id, p, r.ip))) return err(409, `${to.company.name} does not allow sign-in links. Sign out, then sign in with your password.`);
  // the identity provider vouches for the person in its own company only: from then on the session stands on their own password
  await d.store.updateSession(me.idHash, { tenantId: to.company.id, ...(confirmed ? { authMethod: "password", ssoConnection: null } : {}) }); await d.store.kvSet("lastCompany", p.id, to.company.id);
  if (confirmed) await passwordConfirmed(d, me);
  const here = to.company.id === me.tenantId; const first = here ? null : await d.store.kvGet<string>("session-home", me.idHash); // the company the session began in, kept from its first switch
  if (!here && !first) await d.store.kvSet("session-home", me.idHash, me.tenantId, Math.max(1, me.expiresAt - d.now()));
  const how = here ? "already in this company" : first === to.company.id ? "returned from another company" : "entered from another company";
  const next: Access = { role: to.role, platform: false, company: to.company };
  await audit(d, r, actorOf(p, next), "auth.company.switched", `${to.company.ref}: ${confirmed ? "from a session opened by another company's single sign-on, confirmed with the Selvara password and the person's own second step" : how}`);
  if (confirmed) await notify(d, p.id, `Your session opened by single sign-on entered ${to.company.name}, confirmed with your password and second step. ${NOT_YOU}`);
  return ok({ roleId: next.role, company: companyView(next.company) });
});

/* ---------- company admin endpoints (the session's company only) ---------- */
type AdminCtx = Ctx & { company: Company };
const admin = (h: (d: Deps, r: Req, c: AdminCtx) => Promise<Res>) => signed(async (d, r, c) => (c.a.role === "admin" && !c.a.platform && c.a.company ? h(d, r, { ...c, company: c.a.company }) : err(403, "Not permitted.")));
const memberList = admin(async (d, _r, { p: me, company }) => ok((await d.dir.members(company.id, me.id)).filter((m) => m.status !== "Removed").slice(0, MEMBER_LIST_MAX)
  .map((m) => ({ id: m.userId, name: m.person, email: m.email, role: m.role, status: m.status, since: m.since, me: m.userId === me.id, designation: m.designation ?? null, manager: m.manager ?? null,
    ...(m.status === "Suspended" ? { suspended: { at: m.decidedAt ?? m.since, reason: m.reason ?? "" } } : {}) }))));
/** Pending requests to join. EDGE-20: each says when it looks like the same mailbox as a request this company rejected or a member it removed
 *  (aliasMatch.ts); the admin decides, with a reason. */
const joinList = admin(async (d, _r, { p: me, company }) => ok(await Promise.all((await d.dir.members(company.id, me.id, "Pending")).slice(0, MEMBER_LIST_MAX).map(async (x) => {
  const match = await findMatch(d, company.id, x.email);
  return { id: x.userId, name: x.person, email: x.email, requestedAt: x.since, ...(match ? { match } : {}) };
}))));
const joinDecide = admin(async (d, r, { p: me, a, company }) => {
  const id = s(r.path[2], 100); const decision = r.path[3]; const why = s(r.body.reason).trim();
  if (decision !== "approve" && decision !== "reject") return err(404, "Not found.");
  if (why.length < 10) return err(400, "Give a reason of at least 10 characters.");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return err(404, "Request not found.");
  if (id === me.id) return err(403, "Segregation of duties: you cannot decide your own request to join.");
  const m = await d.dir.membership(company.id, id); if (!m) return err(404, "Request not found."); // another company's person: not found, never forbidden
  if (m.status !== "Pending") return err(409, "That request has already been decided.");
  const p = await d.store.profileById(id); if (!p) return err(404, "Request not found.");
  const approve = decision === "approve";
  if (approve) { const full = await seatRefusal(d, company.id, me.id, "member"); if (full) return err(409, full); } // gap G4: joins as Member
  if (approve) { const out = await outsideRefusal(d, company.id, p.email); if (out) return err(409, out); }
  // EDGE-20: an approval of a flagged request says so in the audit log
  const match = approve ? await findMatch(d, company.id, p.email) : null;
  const flagged = match ? `; matches a ${match.kind === "rejected" ? "request rejected" : "member removed"} on ${new Date(match.at).toISOString().slice(0, 10)}` : "";
  const done = await d.dir.decide(company.id, me.id, id, approve ? "Active" : "Removed", why, d.now(),
    entry(d, r, actorOf(me, a), approve ? "team.join.approved" : "team.join.rejected", `${p.person} <${p.email}> as Member; reason: ${why}${flagged}`));
  if (!done) return err(409, "That request has already been decided.");
  if (!approve) await recordMatch(d, company.id, p.email, "rejected", why);
  // A new person's account becomes usable with their first approval; a rejection leaves it unconfirmed (it still cannot sign in).
  if (approve && p.status !== "Active") { await d.auth.confirmUser(p.id); await d.store.updateProfile(p.id, { status: "Active", decidedBy: me.person, reason: why }); }
  // the applicant learns the outcome by email when email is set up (the admin's reason is not sent)
  const mail = await sendMail(d, p.email, { t: "join-decided", company: company.name, approved: approve, link: `${d.site.origin}/login` }, { tenantId: company.id, actor: me.person, ip: r.ip });
  return ok({ id, status: approve ? "Active" : "Rejected", emailed: mail.sent });
});
/** The company's lockout setting, for the Team & Rules page. */
const lockoutGet = admin(async (d, _r, { p: me, company }) => ok({ lockout: await d.dir.lockoutOf(company.id, me.id), joinDomains: (await d.dir.joinPolicy(company.id)).domains }));
const lockoutSet = admin(async (d, r, { p: me, a, company }) => {
  // EDGE-20: the email domains requests to join are accepted from (empty: any). Audited with the list before and after.
  if ("joinDomains" in r.body) {
    const parsed = parseJoinDomains(r.body.joinDomains); if ("error" in parsed) return err(400, parsed.error);
    const before = (await d.dir.joinPolicy(company.id)).domains;
    if (before.join(",") === parsed.domains.join(",")) return ok();
    const show = (x: string[]) => (x.length ? x.join(", ") : "any domain");
    await d.dir.setJoinDomains(company.id, me.id, parsed.domains, d.now(), entry(d, r, actorOf(me, a), "team.join_domains.changed", `${show(before)} → ${show(parsed.domains)}`));
    return ok();
  }
  const preset = s(r.body.lockout, 20); const custom = r.body.custom as { attempts?: unknown; minutes?: unknown } | undefined;
  if (!["standard", "strict", "pci", "custom"].includes(preset)) return err(400, "Choose one of the listed presets.");
  let value: Lockout = { preset };
  if (preset === "custom") {
    const n = Number(custom?.attempts), m = Number(custom?.minutes);
    if (!Number.isInteger(n) || !Number.isInteger(m) || n < CUSTOM_BOUNDS.attempts[0] || n > CUSTOM_BOUNDS.attempts[1] || m < CUSTOM_BOUNDS.minutes[0] || m > CUSTOM_BOUNDS.minutes[1]) return err(400, "Custom lockout: 3 to 10 attempts and 15 to 60 minutes.");
    value = { preset, custom: { attempts: n, minutes: m } };
  }
  await d.dir.setLockout(company.id, me.id, value, d.now(), entry(d, r, actorOf(me, a), "team.lockout.changed", preset === "custom" ? `custom: ${value.custom!.attempts} attempts, ${value.custom!.minutes} minutes` : preset));
  return ok();
});

/* ---------- data retention and legal holds (EDGE-19, migration 0016; lib/retention.ts; SOD_MATRIX section 14) ---------- */
const RET_KINDS = ["team-retention", "team-hold"];
const retentionRows = async (d: Deps, tenantId: string, me: string) => resolveRetention(await d.dir.retentionOf(tenantId, me));
const secondAdmin = async (d: Deps, tenantId: string, me: string, not: string[] = []) => (await d.dir.admins(tenantId, me)).some((x) => x !== me && !not.includes(x));
const retentionGet = admin(async (d, _r, { p: me, company }) => {
  const now = d.now(); const pend = (await d.dir.approvals(company.id, me.id)).filter((x) => RET_KINDS.includes(x.kind) && x.status === "Pending" && x.expiresAt > now);
  return ok((await retentionRows(d, company.id, me.id)).map((t) => ({ ...t,
    pendingMonths: Number(pend.find((x) => x.kind === "team-retention" && x.subject === t.id)?.payload.months ?? 0) || null,
    releaseRequested: pend.some((x) => x.kind === "team-hold" && x.subject === t.id) })));
});
/** Longer applies at once; shorter (never below the minimum) waits for a second company admin. */
const retentionSet = admin(async (d, r, { p: me, a, company }) => {
  const id = s(r.path[2], 20); const why = s(r.body.reason).trim(); const short = reasonBlock(why); if (short) return err(400, short);
  const row = (await retentionRows(d, company.id, me.id)).find((x) => x.id === id); if (!row) return err(404, "Unknown record type.");
  const ch = retentionChange(id, r.body.months, row.months); if ("error" in ch) return err(400, ch.error);
  if (!ch.shorter) {
    const stored = (await d.dir.retentionOf(company.id, me.id))[id] ?? {};
    await d.dir.setRetentionEntry(company.id, me.id, id, { ...stored, months: ch.months }, d.now(), entry(d, r, actorOf(me, a), "team.retention.changed", `${row.label}: ${row.months} → ${ch.months} months; reason: ${why}`));
    return ok({ pending: false });
  }
  if (await d.dir.pendingApproval(company.id, me.id, "team-retention", id, d.now())) return err(409, "A shorter period for these records is already awaiting approval.");
  if (!(await secondAdmin(d, company.id, me.id))) return err(409, NEED_SECOND_ADMIN_SETTING);
  const title = `Keep ${row.label.toLowerCase()} for ${ch.months} months instead of ${row.months}`;
  const ap = await d.dir.requestApproval(company.id, me.id, { kind: "team-retention", title, subject: id, payload: { id, months: ch.months, reason: why }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 72 * HOUR },
    d.now(), entry(d, r, actorOf(me, a), "approval.team-retention.requested", `${title}; reason: ${why}`));
  await teamAsked(d, { tenantId: company.id, by: { id: me.id, name: me.person }, title });
  return { status: 202, body: { pending: true, id: ap } };
});
/** A legal hold applies at once; releasing it waits for a company admin other than the one who placed it (and other than the requester). */
const retentionHold = admin(async (d, r, { p: me, a, company }) => {
  const id = s(r.path[2], 20); const act = r.path[3]; const why = s(r.body.reason).trim(); const short = reasonBlock(why); if (short) return err(400, short);
  if (act !== "hold" && act !== "release") return err(404, "Not found.");
  const row = (await retentionRows(d, company.id, me.id)).find((x) => x.id === id); if (!row) return err(404, "Unknown record type.");
  if (act === "hold") {
    if (row.hold) return err(409, "A legal hold is already in place.");
    const stored = (await d.dir.retentionOf(company.id, me.id))[id] ?? {};
    await d.dir.setRetentionEntry(company.id, me.id, id, { ...stored, hold: { by: me.person, byId: me.id, at: d.now(), reason: why } }, d.now(), entry(d, r, actorOf(me, a), "team.retention.hold_placed", `${row.label}; reason: ${why}`));
    return ok({ pending: false });
  }
  if (!row.hold) return err(409, "There is no legal hold.");
  if (await d.dir.pendingApproval(company.id, me.id, "team-hold", id, d.now())) return err(409, "Releasing this hold is already awaiting approval.");
  if (!(await secondAdmin(d, company.id, me.id, [row.hold.byId]))) return err(409, HOLD_NOBODY);
  const title = `Release the legal hold on ${row.label.toLowerCase()}`;
  const ap = await d.dir.requestApproval(company.id, me.id, { kind: "team-hold", title, subject: id, payload: { id, reason: why }, needs: 1, approverRoles: ["admin"], forbid: [row.hold.byId], ttlMs: 72 * HOUR },
    d.now(), entry(d, r, actorOf(me, a), "approval.team-hold.requested", `${title}; reason: ${why}`));
  await teamAsked(d, { tenantId: company.id, by: { id: me.id, name: me.person }, title, forbid: [row.hold.byId] });
  return { status: 202, body: { pending: true, id: ap } };
});

/* ---------- trusted office networks (GAP-064, migration 0029; lib/trustedNets.ts; CONTROLS AUTH-07; SOD_MATRIX section 12) ---------- */
const NET_KIND = "team-network";
const pendingNets = async (d: Deps, tenantId: string, me: string) => {
  const now = d.now(); return (await d.dir.approvals(tenantId, me)).filter((x) => x.kind === NET_KIND && x.status === "Pending" && x.expiresAt > now);
};
/** The company's trusted networks, the requests waiting for a second admin, and the address this request came from (to help the admin). */
const netList = admin(async (d, r, { p: me, company }) => ok({
  networks: await d.dir.trustedNets(company.id, me.id),
  pending: (await pendingNets(d, company.id, me.id)).map((x) => ({ approvalId: x.id, net: String(x.payload.net), label: String(x.payload.label), requestedBy: x.requestedByName, expiresAt: x.expiresAt })),
  yourAddress: r.ip,
}));
/** Trusting a network weakens a control, so a different company admin approves it (Team, Requests); nothing is trusted until then. */
const netRequest = admin(async (d, r, { p: me, a, company }) => {
  const net = s(r.body.net, 40).trim(); const label = s(r.body.label, 200).trim();
  const listed = [...(await d.dir.trustedNets(company.id, me.id)).map((n) => n.net), ...(await pendingNets(d, company.id, me.id)).map((x) => String(x.payload.net))];
  const why = trustedNetBlock(net, label, listed); if (why) return err(listed.includes(net) || listed.length >= TRUSTED_NETS_MAX ? 409 : 400, why);
  if (!(await secondAdmin(d, company.id, me.id))) return err(409, NEED_SECOND_ADMIN_SETTING);
  const id = "TN-" + randomId(6); const title = `Trust office network ${net} (${label})`;
  const ap = await d.dir.requestApproval(company.id, me.id, { kind: NET_KIND, title, subject: net, payload: { id, net, label }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 72 * HOUR },
    d.now(), entry(d, r, actorOf(me, a), "approval.team-network.requested", title));
  await teamAsked(d, { tenantId: company.id, by: { id: me.id, name: me.person }, title });
  return { status: 202, body: { id, net, label, requestedBy: me.person, status: "Pending", approvalId: ap } };
});
/** Removing one tightens the control, so it applies at once (audited). */
const netRemove = admin(async (d, r, { p: me, a, company }) => {
  const gone = await d.dir.removeTrustedNet(company.id, me.id, s(r.path[2], 40), d.now(), (n) => entry(d, r, actorOf(me, a), "team.network.removed", `${n.net} (${n.label})`));
  return gone ? ok({ ...gone, status: "Removed" }) : err(404, "Network not found.");
});

/* ---------- verified email domains for single sign-on (SSO phase S1, migration 0040; lib/ssoDomains.ts; SOD_MATRIX section 35) ---------- */
/** Who may manage them: the Company Owner or an admin they delegated settings to (decision D8), on a plan with SSO (D1). Null: allowed. */
const domainsBlock = async (d: Deps, tenantId: string, me: string) => {
  if (!ssoEntitled(await billingAccountOf(d, { tenantId, id: me }))) return err(403, SSO_PLAN_REFUSED);
  const { company: gov } = await d.dir.governanceOf(tenantId, me); const owner = (await d.dir.designations(tenantId, me)).owner;
  return settingsEditor({ isAdmin: true, isOwner: owner === me, delegated: gov.delegates.includes(me) }) ? null : err(403, SETTINGS_WHO);
};
const domainView = (x: CompanyDomain, now: number) => ({ ...x, host: challengeHost(x.domain), value: challengeValue(x.challenge), recheckDue: recheckDue(x, now) });
/** The company's domains with the record each needs; whether the plan includes SSO and whether this admin may change them. */
const domainList = admin(async (d, _r, { p: me, company }) => {
  const entitled = ssoEntitled(await billingAccountOf(d, { tenantId: company.id, id: me.id }));
  const block = entitled ? await domainsBlock(d, company.id, me.id) : null; const now = d.now();
  return ok({ entitled, canEdit: entitled && !block, domains: entitled ? (await d.dir.domains(company.id, me.id)).map((x) => domainView(x, now)) : [] });
});
/** Adds a domain as Pending with a new random challenge; nothing trusts it until Verify finds the record. */
const domainAdd = admin(async (d, r, { p: me, a, company }) => {
  const no = await domainsBlock(d, company.id, me.id); if (no) return no;
  const domain = normalDomain(s(r.body.domain, 260)); const listed = (await d.dir.domains(company.id, me.id)).map((x) => x.domain);
  const why = domainClaimBlock(domain, listed) ?? (isDisposable(`x@${domain}`) ? `${domain} is a disposable email domain, not your company's own.` : null);
  if (why) return err(listed.includes(domain) ? 409 : 400, why);
  const row: CompanyDomain = { id: newDomainId(), domain, challenge: randomId(24), status: "Pending", createdBy: me.person, createdAt: d.now(), verifiedAt: null, lastCheckAt: null, failures: 0 };
  if (!(await d.dir.addDomain(company.id, me.id, row, d.now(), entry(d, r, actorOf(me, a), "team.domain.added", `${domain}: publish TXT ${challengeHost(domain)} to verify it`)))) return err(409, `${domain} is already listed.`);
  return ok(domainView(row, d.now()));
});
/** Looks the record up now. Found: Verified (unless another company verified the domain first). Not found: the domain stays as it was. */
const domainVerify = admin(async (d, r, { p: me, a, company }) => {
  const no = await domainsBlock(d, company.id, me.id); if (no) return no;
  const x = (await d.dir.domains(company.id, me.id)).find((y) => y.id === s(r.path[2], 40)); if (!x) return err(404, "Domain not found.");
  const found = proves(await lookupChallenge(d, x.domain), x); const now = d.now();
  if (found === null) return err(503, "The DNS lookup did not answer. Try again in a minute.");
  if (!found) return err(409, `No matching TXT record at ${challengeHost(x.domain)} yet. DNS changes can take up to an hour to appear; check the value and try again.`);
  const next = { status: "Verified" as const, failures: 0, verifiedAt: x.status === "Verified" ? x.verifiedAt : now, lastCheckAt: now };
  const done = await d.dir.checkDomain(company.id, me.id, x.id, { status: x.status, failures: x.failures }, next, now,
    x.status === "Verified" ? null : entry(d, r, actorOf(me, a), "team.domain.verified", `${x.domain}: TXT ${challengeHost(x.domain)} found`));
  if (done === "taken") {
    await audit(d, r, actorOf(me, a), "team.domain.verify_refused", `${x.domain}: already verified by another company`);
    return err(409, `${x.domain} is verified by another company. If it is yours, contact Selvara support with proof of ownership.`);
  }
  if (done === "changed") return err(409, "This domain changed meanwhile. Reload and try again.");
  await settleRequirement(d, company.id, r.ip); // people at this domain are inside now
  return ok(domainView({ ...x, ...next }, now));
});
/** Removing one is immediate (it narrows what single sign-on accepts) and audited. */
const domainRemove = admin(async (d, r, { p: me, a, company }) => {
  const no = await domainsBlock(d, company.id, me.id); if (no) return no;
  const used = await domainNeeded(d, company.id, s(r.path[2], 40)); if (used) return err(409, used); // members at this domain could not sign in
  const gone = await d.dir.removeDomain(company.id, me.id, s(r.path[2], 40), d.now(), (x) => entry(d, r, actorOf(me, a), "team.domain.removed", `${x.domain} (was ${x.status})`));
  return gone ? ok({ id: gone.id, domain: gone.domain, status: "Removed" }) : err(404, "Domain not found.");
});

/* ---------- role changes, invitations and the four-eyes requests behind them (slice 2c) ---------- */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR = 3600_000;
const inviteLink = (d: Deps, token: string) => `${d.site.origin}/login#invite=${token}`;
/** With email configured, the invitation goes to the person and the link is not shown to the admin; otherwise (or if sending failed) the
 *  admin gets the link once, to send themselves, as before. The email names the role by its display name (Member, not the id `employee`). */
async function inviteOut(d: Deps, r: Req, c: { p: Profile; company: Company }, email: string, role: string, token: string, expiresAt: number) {
  const link = inviteLink(d, token);
  const m = await sendMail(d, email, { t: "invite", company: c.company.name, role: ROLE_LABEL[role] ?? role, link, expires: new Date(expiresAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" }, { tenantId: c.company.id, actor: c.p.person, ip: r.ip });
  // The link goes only by email (owner decision 2026-11-24; design ruling DA-09): it is never returned to the inviter's browser.
  return m.sent ? { emailed: true, email, expiresAt } : { emailed: false, mail: m.reason, expiresAt };
}
/** A people decision Selvara makes because the company has no second admin: the platform's super admins are told it waits. */
const askSelvara = (d: Deps, r: Req, c: { p: Profile; company: Company }, id: string, kind: string, hours: number) =>
  tellAssistWaiting(d, { id, kind, company: c.company.name, ref: c.company.ref, requestedBy: c.p.id, expiresAt: d.now() + hours * HOUR }, { name: c.p.person, ip: r.ip });
const outcome = (o: Outcome): Res => ("error" in o ? err(o.code, o.error) : ok({ status: o.status }));
const logFor = (d: Deps, r: Req, c: Ctx): Log => (action, target) => entry(d, r, actorOf(c.p, c.a), action, target);
const wsActor = (c: { p: Profile; a: Ctx["a"]; company: Company }, r: Req): WsActor => ({ id: c.p.id, name: c.p.person, role: c.a.role, tenantId: c.company.id, ip: r.ip });
/** Grants or changes a member's role. A change between employee-level roles applies at once; any change that gives or takes away admin or
 *  owner needs a second admin (SOD_MATRIX section 3, Team): otherwise one admin could demote the others alone, and a demoted person is no
 *  longer privileged when offboarded. Giving the Billing admin role needs a second admin too (owner decision 2026-12-06); taking it away
 *  follows the role given (rules.ts roleChangeNeedsSecondAdmin). */
const roleChange = admin(async (d, r, c) => {
  const { p: me, company } = c; const id = s(r.path[2], 100); const to = s(r.body.role, 20);
  if (!UUID_RE.test(id)) return err(404, "Member not found.");
  const m = await d.dir.membership(company.id, id); if (!m || m.status !== "Active") return err(404, "Member not found."); // another company's person: not found
  const who = await d.store.profileById(id); if (!who) return err(404, "Member not found.");
  const admins = await d.dir.admins(company.id, me.id);
  const why = roleChangeBlock({ self: id === me.id, from: m.role, to, valid: isAssignableRole(to), fromIsAdmin: m.role === "admin", toIsAdmin: to === "admin", admins: admins.length,
    pending: await d.dir.pendingApproval(company.id, me.id, "team-role", id, d.now()) });
  if (why) return err(id === me.id ? 403 : isAssignableRole(to) ? 409 : 400, why);
  if (m.role === "admin" && to !== "admin" && (await d.dir.designations(company.id, me.id)).owner === id) return err(409, OWNER_KEEPS_ADMIN);
  if (!seatCounts(m.role)) { const full = await seatRefusal(d, company.id, me.id, to); if (full) return err(409, full); } // gap G4: an outside role taking a seat
  // Decision 4 (2026-12-17): with no eligible second admin, Selvara platform staff decide this people decision (platform-assisted approval)
  // Grants only: taking admin away from the only other admin through the platform would let one admin push out the other.
  const needsSecond = roleChangeNeedsSecondAdmin(m.role, to); const none = needsSecond ? secondAdminBlock(admins.filter((x) => x !== me.id && x !== id).length, true) : null;
  if (none && !grantNeedsSecondAdmin(to)) return err(409, none);
  const decides = needsSecond ? null : await deciderBlock(d, wsActor(c, r), id, { role: to }); if (decides) return err(409, decides);
  const confirm = await confirmGate(d, r, c, rolePurpose(id, to), ACCESS_CHANGE_STEP_UP_MSG); if (confirm) return confirm; // BP-029
  if (!needsSecond) {
    const had = await leadsHeld(d, company.id, id);
    const done = await d.dir.setRole(company.id, me.id, id, m.role, to, d.now(), entry(d, r, actorOf(me, c.a), "member.role.changed", `${who.person}: ${m.role} → ${to}`));
    if (!done) return err(409, "The member's role changed meanwhile, or no admin would remain. Reload and try again.");
    await tellRoleChanged(d, company.id, { userId: id, from: m.role, to });
    return ok({ pending: false, ...(await afterLoss(d, wsActor(c, r), { id, name: who.person, admin: m.role === "admin" }, "has another role now", had)) });
  }
  const assisted = !!none;
  const title = grantNeedsSecondAdmin(to) ? `Grant ${roleName(to)} to ${who.person}` : `Change ${who.person} from ${roleName(m.role)} to ${roleName(to)}`;
  const ap = await d.dir.requestApproval(company.id, me.id, { kind: "team-role", title, subject: id, payload: { userId: id, name: who.person, from: m.role, to }, needs: 1, approverRoles: assisted ? [PLATFORM_APPROVER] : ["admin"], forbid: [id], ttlMs: ROLE_REQUEST_TTL_H * HOUR },
    d.now(), entry(d, r, actorOf(me, c.a), "approval.team-role.requested", assisted ? `${title}; platform-assisted` : title));
  if (assisted) await askSelvara(d, r, c, ap, "team-role", ROLE_REQUEST_TTL_H);
  else await teamAsked(d, { tenantId: company.id, by: { id: me.id, name: me.person }, title, forbid: [id] });
  return { status: 202, body: { pending: true, id: ap, assisted } };
});
/** What an admin (`me`) reads about a request sent to Selvara once the company has an admin who could decide it (SOD_MATRIX section 23), or null. */
const nowYours = (x: { approverRoles: string[]; requestedBy: string; requestedByName: string; forbid: string[] }, admins: readonly string[], me: string) => (isAssisted(x.approverRoles) && admins.some((y) => y !== x.requestedBy && !x.forbid.includes(y)) ? (x.requestedBy === me ? ASSIST_NOW_YOURS : assistNowYours(x.requestedByName)) : null);
/** The company's four-eyes requests, with what the viewer may do on each (the shared rule explains a refusal before it happens). */
const approvalList = admin(async (d, _r, { p: me, a, company }) => {
  await sweepTeam(d, company.id, me.id); // GAP-065: what ran out is recorded before it is listed
  const now = d.now(); const admins = await d.dir.admins(company.id, me.id);
  return ok((await d.dir.approvals(company.id, me.id)).filter((x) => x.kind.startsWith("team-")).map((x) => {
    const status = x.status === "Pending" && x.expiresAt <= now ? "Expired" : x.status;
    const block = status === "Pending" ? nowYours(x, admins, me.id) ?? approvalBlock({ key: me.id, base: a.role }, { status, expiresAt: x.expiresAt, approverRoles: x.approverRoles, requestedBy: x.requestedBy, forbid: x.forbid, votes: x.votes.map((v) => v.by) }, now) : null;
    const rejectedBy = status !== "Rejected" ? undefined : x.rejectedBy || (isAssisted(x.approverRoles) ? PLATFORM_STAFF : undefined);
    return { id: x.id, kind: x.kind, title: x.title, requestedBy: x.requestedByName, status, createdAt: x.createdAt, expiresAt: x.expiresAt, reason: x.decidedReason ?? null, ...(rejectedBy ? { rejectedBy } : {}), asked: requestReason(x.payload), assisted: isAssisted(x.approverRoles),
      votes: x.votes.map((v) => ({ by: isAssisted(x.approverRoles) ? PLATFORM_STAFF : v.byName, at: v.at, reason: v.reason })), mine: x.requestedBy === me.id, block };
  }));
});
const approvalDecide = admin(async (d, r, c) => {
  const id = s(r.path[2], 100); const decision = r.path[3];
  if (!["approve", "reject", "withdraw"].includes(decision)) return err(404, "Not found.");
  if (!UUID_RE.test(id)) return err(404, "Request not found.");
  const actor = { id: c.p.id, role: c.a.role };
  await sweepTeam(d, c.company.id, c.p.id); // one that ran out meanwhile is recorded, and whoever asked told, before it is refused
  if (decision === "withdraw") { const o = await d.dir.withdrawApproval(c.company.id, actor, id, d.now(), logFor(d, r, c)); return outcome(o); }
  const why = s(r.body.reason).trim(); const short = reasonBlock(why); if (short) return err(400, short);
  let enforcing = false; const ap = (await d.dir.approvals(c.company.id, c.p.id)).find((x) => x.id === id);
  const ours = ap?.status === "Pending" ? nowYours(ap, await d.dir.admins(c.company.id, c.p.id), c.p.id) : null; if (ours) return err(403, ours);
  if (decision === "approve") { // SSO phase S3: requiring single sign-on is checked again when it is approved
    enforcing = ap?.kind === SETTING_KIND && ap.payload.key === "sso.enforce" && ap.payload.to !== "off";
    if (enforcing) { const b = await enforceBlock(d, c.company.id, r.ip, ap!.payload.to); if (b) return err(409, b); }
    if (!ap) return err(404, "Request not found."); // not among the requests Team lists: its kind is not known, so it is not approved
    const full = await approvalSeatRefusal(d, c.company.id, c.p.id, ap.kind, ap.payload); if (full) return err(409, full); // the plan's seats, again
    const joining = ap.kind === "team-invite" ? ap.subject : ap.kind === "team-resume" ? ((await d.store.profileById(ap.subject))?.email ?? "") : "";
    if (joining) { const out = await outsideRefusal(d, c.company.id, joining); if (out) return err(409, out); }
    // BP-029: once this person may decide it, a privileged request needs a fresh authenticator code or passkey for exactly this request
    if (approvalNeedsStepUp(ap.kind) && !decisionRefusal(ap, actor, d.now())) { const confirm = await confirmGate(d, r, c, approvePurpose(ap.id), APPROVE_STEP_UP_MSG); if (confirm) return confirm; }
  }
  const whose = ap && (ap.kind === "team-role" || ap.kind === DUTY_KIND) ? String(ap.payload.userId) : ""; const had = whose ? await leadsHeld(d, c.company.id, whose) : [];
  const o = await d.dir.decideApproval(c.company.id, actor, id, decision === "approve", why, d.now(), logFor(d, r, c));
  if (o.ok && o.status === "Approved" && ap?.kind === OWNER_KIND) await adminsChanged(d, { tenantId: c.company.id, id: c.p.id, ip: r.ip }, ap.requestedBy);
  // single sign-on required, or no longer: the break-glass list and a pause for the plan first, then the password sessions of the people now covered end
  const warn = o.ok && o.status === "Approved" && enforcing ? await breakGlassAfterSave(d, { tenantId: c.company.id, id: c.p.id, ip: r.ip }) : {};
  if (o.ok && o.status === "Approved" && enforcing) await endUncoveredSessions(d, c.company.id, r.ip, c.p.id);
  else if (o.ok && o.status === "Approved" && ap?.kind === SETTING_KIND && ap.payload.key === "sso.enforce") await settleRequirement(d, c.company.id, r.ip);
  if (o.ok && o.status === "Approved" && ap?.kind === "team-resume") { await tellResumed(d, c.company.id, String(ap.payload.userId)); await syncAfterResume(d, c.company.id, r.ip, String(ap.payload.userId), c.p.person); }
  if (o.ok && o.status === "Approved" && ap?.kind === "team-role") await tellRoleChanged(d, c.company.id, { userId: whose, from: String(ap.payload.from), to: String(ap.payload.to) });
  if (o.ok && o.status === "Approved" && ap?.kind === DUTY_KIND) await tellDuties(d, c.company.id, { userId: whose, added: [ap.payload.duty as Duty] });
  const lost = o.ok && o.status === "Approved" && whose ? await afterLoss(d, wsActor(c, r), { id: whose, name: String(ap!.payload.name), admin: ap!.kind === "team-role" }, ap!.kind !== "team-role" ? "has other duties now" : ap!.payload.from === "admin" ? "is no longer a company admin" : "has another role now", had) : null;
  if (o.ok && ap) await teamDecided(d, { tenantId: c.company.id, company: c.company.name, a: ap, approved: o.status === "Approved", by: c.p.person, reason: why, ip: r.ip }); // once the decision has taken effect
  if (o.ok && lost) return ok({ status: o.status, ...lost });
  if (o.ok && o.status === "Approved" && ap?.kind === SETTING_KIND) await flagGovernanceChange(d, c.company.id, ap.title).catch(() => undefined); // gap G4: to the auditors of a covered period
  return o.ok ? ok({ status: o.status, ...warn }) : outcome(o);
});
const inviteList = admin(async (d, _r, { p: me, company }) => {
  await sweepTeam(d, company.id, me.id); // GAP-065
  const now = d.now();
  return ok((await d.dir.invitations(company.id, me.id)).map((i) => ({ ...i, status: i.status === "Pending" && i.expiresAt <= now ? "Expired" : i.status })));
});
/** Invites a person by email. The link is shown once, to the admin, who sends it to the person; only its hash is stored. An admin, owner or
 *  Billing admin invitation is created only when a second admin approves it, and then an admin creates its link. */
const inviteCreate = admin(async (d, r, c) => {
  const { p: me, company } = c; const email = norm(r.body.email); const role = s(r.body.role, 20); const now = d.now();
  if (!isEmail(email)) return err(400, "Enter a valid email address.");
  if (!isAssignableRole(role)) return err(400, "Choose a valid role.");
  const ex = await d.store.profileByEmail(email);
  const had = ex ? (await d.dir.membership(company.id, ex.id))?.status : null;
  if (had === "Active") return err(409, "That person is already a member.");
  if (had === "Suspended") return err(409, SUSPENDED_INVITE_MSG); // BP-028: an invitation never ends a suspension
  if ((await d.dir.pendingApproval(company.id, me.id, "team-invite", email, now)) || (await d.dir.invitations(company.id, me.id)).some((i) => i.email === email && i.status === "Pending" && i.expiresAt > now))
    return err(409, "An invitation for this email is already pending.");
  const full = await seatRefusal(d, company.id, me.id, role); if (full) return err(409, full); // gap G4: the plan's seats
  const out = await outsideRefusal(d, company.id, email); if (out) return err(409, out);
  if (grantNeedsSecondAdmin(role)) {
    const assisted = !!secondAdminBlock((await d.dir.admins(company.id, me.id)).filter((x) => x !== me.id).length); // decision 4: platform-assisted
    const title = `Invite ${email} as ${roleName(role)}`;
    const id = await d.dir.requestApproval(company.id, me.id, { kind: "team-invite", title, subject: email, payload: { email, role }, needs: 1, approverRoles: assisted ? [PLATFORM_APPROVER] : ["admin"], forbid: [], ttlMs: INVITE_TTL_H * HOUR },
      now, entry(d, r, actorOf(me, c.a), "approval.team-invite.requested", assisted ? `${title}; platform-assisted` : title));
    if (assisted) await askSelvara(d, r, c, id, "team-invite", INVITE_TTL_H);
    else await teamAsked(d, { tenantId: company.id, by: { id: me.id, name: me.person }, title });
    return { status: 202, body: { pending: true, id, assisted } };
  }
  const token = randomId(32);
  const id = await d.dir.createInvitation(company.id, me.id, { email, role, tokenHash: await sha256Hex(token) }, now, entry(d, r, actorOf(me, c.a), "member.invited", `${email} (${role})`));
  if (!id) return err(409, "An invitation for this email is already pending.");
  return ok({ pending: false, id, ...(await inviteOut(d, r, c, email, role, token, now + INVITE_TTL_H * HOUR)) });
});
/** `link` replaces the invitation's link (the old one stops working) and shows the new one once; `revoke` ends the invitation. */
const inviteAction = admin(async (d, r, c) => {
  const id = s(r.path[2], 100); const action = r.path[3]; const now = d.now();
  if (action !== "link" && action !== "revoke") return err(404, "Not found.");
  if (!UUID_RE.test(id)) return err(404, "Invitation not found.");
  const i = (await d.dir.invitations(c.company.id, c.p.id)).find((x) => x.id === id); if (!i) return err(404, "Invitation not found.");
  if (i.status !== "Pending" || i.expiresAt <= now) return err(409, "This invitation is no longer pending.");
  if (action === "revoke") {
    const done = await d.dir.revokeInvitation(c.company.id, c.p.id, id, now, entry(d, r, actorOf(c.p, c.a), "member.invitation.revoked", `${i.email} (${i.role}); ${id}`));
    return done ? ok() : err(409, "This invitation is no longer pending.");
  }
  const out = await outsideRefusal(d, c.company.id, i.email); if (out) return err(409, out);
  const token = randomId(32);
  const v = await d.dir.setInvitationLink(c.company.id, c.p.id, id, await sha256Hex(token), now, entry(d, r, actorOf(c.p, c.a), "member.invitation.link_created", `${i.email} (${i.role}); ${id}`));
  return v ? ok(await inviteOut(d, r, c, i.email, i.role, token, v.expiresAt)) : err(409, "This invitation is no longer pending.");
});

/* ---------- Company Owner and deputy (migration 0034; DECISIONS.md "Role journeys review" 3 to 5; SOD_MATRIX section 23) ---------- */
const OWNER_KIND = "team-owner";
/** Tells every other active company admin, so a change to who holds the Company Owner role never goes unnoticed; never the person who acted. */
const tellAdmins = async (d: Deps, tenantId: string, me: string, text: string, link = "/ws/team") => { for (const id of await d.dir.admins(tenantId, me)) if (id !== me) await notify(d, id, text, link, tenantId); };
/** Who is Company Owner and deputy, and the transfer waiting for approval, if any (Team & Rules). */
const ownerGet = admin(async (d, _r, { p: me, company }) => {
  const des = await d.dir.designations(company.id, me.id); const now = d.now();
  const pend = (await d.dir.approvals(company.id, me.id)).find((x) => x.kind === OWNER_KIND && x.status === "Pending" && x.expiresAt > now);
  return ok({ ...des, you: des.owner === me.id ? "owner" : des.deputy === me.id ? "deputy" : null,
    pending: pend ? { id: pend.id, to: String(pend.payload.to), toName: String(pend.payload.toName), assisted: isAssisted(pend.approverRoles), expiresAt: pend.expiresAt } : null });
});
/** The Company Owner appoints a deputy (another active admin) or clears it (`userId` null). Applies at once: it grants no right of its own,
 *  only the first claim to succeed the owner. Audited, and every other admin is told. */
const deputySet = admin(async (d, r, c) => {
  const { p: me, company } = c; const raw = r.body.userId; const id = raw === null || raw === undefined || raw === "" ? null : s(raw, 100);
  if (id !== null && !UUID_RE.test(id)) return err(404, "Member not found.");
  const des = await d.dir.designations(company.id, me.id);
  const m = id ? await d.dir.membership(company.id, id) : null;
  if (id && (!m || m.status !== "Active")) return err(404, "Member not found.");
  const why = deputyBlock({ actorIsOwner: des.owner === me.id, target: id ? { activeAdmin: m?.role === "admin", isOwner: des.owner === id, isDeputy: des.deputy === id } : null, hasDeputy: !!des.deputy });
  if (why) return err(des.owner === me.id ? 409 : 403, why);
  const name = (await d.store.profileById((id ?? des.deputy)!))?.person ?? "";
  const done = await d.dir.setDeputy(company.id, me.id, id, d.now(), entry(d, r, actorOf(me, c.a), id ? "company.deputy.set" : "company.deputy.removed", name));
  if (!done) return err(409, "The member's role changed meanwhile. Reload and try again.");
  await tellAdmins(d, company.id, me.id, id ? `${me.person} appointed ${name} ${DESIGNATION_LABEL.deputy} of ${company.name}.` : `${me.person} removed ${name} as ${DESIGNATION_LABEL.deputy} of ${company.name}.`);
  return ok({ deputy: id });
});
/** The Company Owner asks to hand the role to another active admin. A third admin approves it (never the requester or the new owner); with
 *  none, Selvara platform staff do (platform-assisted, decision 4). The old owner stays an admin. */
const ownerTransfer = admin(async (d, r, c) => {
  const { p: me, company } = c; const id = s(r.body.userId, 100); const why = s(r.body.reason).trim(); const short = reasonBlock(why); if (short) return err(400, short);
  if (!UUID_RE.test(id)) return err(404, "Member not found.");
  const m = await d.dir.membership(company.id, id); if (!m || m.status !== "Active") return err(404, "Member not found.");
  const who = await d.store.profileById(id); if (!who) return err(404, "Member not found.");
  const des = await d.dir.designations(company.id, me.id);
  const block = transferBlock({ actorIsOwner: des.owner === me.id, self: id === me.id, targetActiveAdmin: m.role === "admin", pending: await d.dir.pendingApproval(company.id, me.id, OWNER_KIND, "owner", d.now()) });
  if (block) return err(des.owner === me.id ? 409 : 403, block);
  const assisted = !(await secondAdmin(d, company.id, me.id, [id]));
  const title = `Make ${who.person} ${DESIGNATION_LABEL.owner} in place of ${me.person}`;
  const ap = await d.dir.requestApproval(company.id, me.id, { kind: OWNER_KIND, title, subject: "owner", payload: { to: id, toName: who.person, fromName: me.person, reason: why }, needs: 1,
    approverRoles: assisted ? [PLATFORM_APPROVER] : ["admin"], forbid: [id], ttlMs: 72 * HOUR },
    d.now(), entry(d, r, actorOf(me, c.a), "approval.team-owner.requested", `${title}; reason: ${why}${assisted ? "; platform-assisted" : ""}`));
  if (assisted) await askSelvara(d, r, c, ap, OWNER_KIND, 72);
  await tellAdmins(d, company.id, me.id, `${me.person} asked to make ${who.person} ${DESIGNATION_LABEL.owner} of ${company.name}.`, TEAM_REQUESTS);
  return { status: 202, body: { pending: true, id: ap, assisted } };
});

/* ---------- governance settings registry (migration 0035; lib/governance.ts; DECISIONS.md "Role journeys review" 6 to 8; SOD_MATRIX section 24) ---------- */
const SETTING_KIND = "team-setting";
/** The settings, each with its value in force, default, the tier's limit, any lock, its version and a pending change; who may change them. */
const governanceGet = admin(async (d, r, { p: me, company }) => {
  const { company: c, platform: pl } = await d.dir.governanceOf(company.id, me.id); const now = d.now();
  const owner = (await d.dir.designations(company.id, me.id)).owner;
  const pend = (await d.dir.approvals(company.id, me.id)).filter((x) => x.kind === SETTING_KIND && x.status === "Pending" && x.expiresAt > now);
  const paused = (await requirementNotice(d, company.id, r.ip))?.text; // "Single sign-on required" is kept while the plan does not include it
  return ok({
    tier: pl.tier, canEdit: settingsEditor({ isAdmin: true, isOwner: owner === me.id, delegated: c.delegates.includes(me.id) }), isOwner: owner === me.id, delegates: c.delegates, alone: !(await secondAdmin(d, company.id, me.id)),
    settings: GOVERNANCE.map((def) => {
      const st = c.values[def.key]; const p = pend.find((x) => x.subject === def.key);
      return { ...def, value: effective(def, pl, c), default: tierDefault(def, pl.tier), limit: tierLimit(def, pl.tier), locked: pl.locks[def.key] ?? null,
        version: st?.version ?? 0, setBy: st?.by ?? null, setAt: st?.at ?? null, reason: st?.reason ?? null, ...(paused && def.key === "sso.enforce" ? { paused } : {}),
        pending: p ? { id: p.id, to: p.payload.to, requestedBy: p.requestedByName, expiresAt: p.expiresAt, assisted: isAssisted(p.approverRoles) } : null };
    }),
  });
});
/** Tightening applies at once; loosening waits for a second company admin (never the requester). Configuration is never platform-assisted,
 *  except "Single sign-on required" in a company with one admin (migration 0043). */
const governanceSet = admin(async (d, r, c) => {
  const { p: me, company } = c; const key = s(r.path[2], 80); const def = settingDef(key); const reason = s(r.body.reason).trim(); const now = d.now();
  const { company: gov, platform: pl } = await d.dir.governanceOf(company.id, me.id);
  const owner = (await d.dir.designations(company.id, me.id)).owner;
  if (!settingsEditor({ isAdmin: true, isOwner: owner === me.id, delegated: gov.delegates.includes(me.id) })) return err(403, SETTINGS_WHO);
  const from = def ? effective(def, pl, gov) : undefined; const to = r.body.value;
  const block = settingChangeBlock({ def, platform: pl, from, to, reason, pending: !!def && (await d.dir.pendingApproval(company.id, me.id, SETTING_KIND, def.key, now)) });
  if (block) return err(!def ? 404 : pl.locks[key] !== undefined ? 409 : 400, block);
  const value = to as SettingValue; const text = `${def!.label}: ${labelOf(def!, from!)} → ${labelOf(def!, value)}`;
  // SSO phase S3: requiring single sign-on needs an active connection an admin signed in through, and a break-glass admin (checked again on approval)
  if (def!.key === "sso.enforce" && value !== "off") { const b = await enforceBlock(d, company.id, r.ip, value); if (b) return err(409, b); }
  if (!needsSecondAdmin(def!, from!, value)) {
    await d.dir.setGovernance(company.id, me.id, withSetting(gov, def!.key, value, { by: me.person, byId: me.id }, now, reason || undefined), now,
      entry(d, r, actorOf(me, c.a), "governance.setting.changed", `${text}${reason ? `; reason: ${reason}` : ""}; tightened`));
    await flagGovernanceChange(d, company.id, `${text} (tightened)`).catch(() => undefined); // gap G4: to the auditors of a covered period
    return ok({ pending: false, value });
  }
  // Migration 0043 (SSO plan D8): a company with one admin could never change "Single sign-on required", so that one setting is decided by
  // Selvara platform staff while the company has no second admin. Every other setting still waits for a second company admin.
  const assisted = !(await secondAdmin(d, company.id, me.id));
  if (assisted && !isAssistedSetting(def!.key)) return err(409, NEED_SECOND_ADMIN_SETTING);
  const title = `${changeOf(def!, from!, value) === "loosen" ? "Loosen" : "Change"} ${def!.label.toLowerCase()}: ${labelOf(def!, from!)} → ${labelOf(def!, value)}`;
  const id = await d.dir.requestApproval(company.id, me.id, { kind: SETTING_KIND, title, subject: def!.key, payload: { key: def!.key, from, to: value, reason }, needs: 1, approverRoles: assisted ? [PLATFORM_APPROVER] : ["admin"], forbid: [], ttlMs: 72 * HOUR },
    now, entry(d, r, actorOf(me, c.a), "approval.team-setting.requested", `${title}; reason: ${reason}${assisted ? "; platform-assisted" : ""}`));
  if (assisted) await askSelvara(d, r, c, id, SETTING_KIND, 72);
  for (const x of await d.dir.admins(company.id, me.id)) if (x !== me.id) await notify(d, x, `${me.person} asked to ${changeOf(def!, from!, value) === "loosen" ? "loosen" : "change"} a governance setting of ${company.name}: ${def!.label}. A second admin decides it (Team & Rules › Requests).`, TEAM_REQUESTS, company.id);
  return { status: 202, body: { pending: true, id, assisted } };
});
/* ---------- A member's manager (gap G4; migration 0044) ---------- */
/** Sets or clears a member's manager, who is told when the member's work is overdue (scheduler job 1). Any company admin; it grants nothing,
 *  so it applies at once and is audited. `managerId` null clears it. */
const managerSet = admin(async (d, r, c) => {
  const { p: me, company } = c; const id = s(r.path[2], 100); const raw = r.body.managerId; const now = d.now();
  if (!UUID_RE.test(id)) return err(404, "Member not found.");
  if (raw !== null && (typeof raw !== "string" || !UUID_RE.test(raw))) return err(400, "Choose a member, or none.");
  const to = raw as string | null; const members = await d.dir.members(company.id, me.id, "Active");
  const m = members.find((x) => x.userId === id); if (!m) return err(404, "Member not found.");
  const why = managerBlock(members, id, to); if (why) return err(409, why);
  const from = m.manager ?? null; if (from === to) return ok({ manager: to });
  const boss = members.find((x) => x.userId === to);
  const done = await d.dir.setManager(company.id, me.id, id, from, to, now, entry(d, r, actorOf(me, c.a), to ? "member.manager.set" : "member.manager.cleared", to ? `${m.person}: manager ${boss!.person}` : `${m.person}: no manager`));
  return done ? ok({ manager: to }) : err(409, "The member changed meanwhile. Reload and try again.");
});
/* ---------- Duties: the split role model (migration 0037; SOD_MATRIX section 25) ---------- */
const DUTY_KIND = "team-duty";
/** Every active member's duties: from their role (the preset, by the plan tier) and the extras added to them; what is not in force and why. */
const dutiesGet = admin(async (d, _r, { p: me, company }) => {
  const g = await d.dir.governanceOf(company.id, me.id); const tier = g.platform.tier; const settings = effectiveAll(g.platform, g.company); const now = d.now();
  const pend = (await d.dir.approvals(company.id, me.id)).filter((x) => x.kind === DUTY_KIND && x.status === "Pending" && x.expiresAt > now);
  const members = (await d.dir.members(company.id, me.id, "Active")).map((m) => {
    const p = pend.find((x) => x.subject === m.userId); const v = dutiesOf(m.role, m.duties ?? [], tier);
    return { id: m.userId, name: m.person, role: m.role, me: m.userId === me.id, ...v, recordedOnly: recordedOnly({ role: m.role, tier, effective: v.effective, settings, opens: (x) => modAllowed(m.role, x) }),
      pending: p ? { id: p.id, duty: String(p.payload.duty ?? ""), requestedBy: p.requestedByName, expiresAt: p.expiresAt } : null };
  });
  return ok({ tier, duties: DUTIES.map((x) => ({ id: x, label: DUTY_LABEL[x], help: DUTY_HELP[x], extra: EXTRA_DUTIES.includes(x), privileged: PRIVILEGED_DUTIES.includes(x) })),
    toxic: TOXIC.map(([a, b, why]) => ({ a, b, why })), members });
});
/** Adds or removes one extra duty. Removing, and adding a duty that decides nothing, apply at once; adding Compliance Lead, Risk Committee
 *  member, Internal Auditor or Privacy Officer waits for a second company admin (never the requester or the member). On the Regulated tier a toxic combination
 *  is refused. Never platform-assisted. */
const dutyChange = admin(async (d, r, c) => {
  const { p: me, company } = c; const id = s(r.path[2], 100); const duty = s(r.body.duty, 40); const on = r.body.on === true; const reason = s(r.body.reason).trim(); const now = d.now();
  if (!UUID_RE.test(id)) return err(404, "Member not found.");
  const m = (await d.dir.members(company.id, me.id, "Active")).find((x) => x.userId === id); if (!m) return err(404, "Member not found.");
  const g = await d.dir.governanceOf(company.id, me.id); const tier = g.platform.tier; const stored = m.duties ?? [];
  const block = dutyChangeBlock({ self: id === me.id, role: m.role, duty, on, stored, tier, pending: await d.dir.pendingApproval(company.id, me.id, DUTY_KIND, id, now) });
  if (block) return err(id === me.id ? 403 : isDuty(duty) ? 409 : 400, block);
  const decides = on ? null : await deciderBlock(d, wsActor(c, r), id, { duty }); if (decides) return err(409, decides);
  const label = DUTY_LABEL[duty as keyof typeof DUTY_LABEL];
  const needsSecond = on && dutyNeedsSecondAdmin(duty as never);
  if (needsSecond) {
    const short = reasonBlock(reason); if (short) return err(400, short);
    if (!(await secondAdmin(d, company.id, me.id, [id]))) return err(409, `Adding ${label} needs a second Company Admin to approve it, and your company has none who may. Resume or invite one in Team & Rules first. Duties are never decided by Selvara staff.`);
  }
  const confirm = await confirmGate(d, r, c, dutyPurpose(id, duty, on), ACCESS_CHANGE_STEP_UP_MSG); if (confirm) return confirm; // BP-029
  if (!needsSecond) {
    const next = on ? [...stored, duty] : stored.filter((x) => x !== duty);
    const had = await leadsHeld(d, company.id, id);
    const done = await d.dir.setDuties(company.id, me.id, id, stored, next, now, entry(d, r, actorOf(me, c.a), on ? "member.duty.granted" : "member.duty.removed", `${m.person}: ${label}${reason ? `; reason: ${reason}` : ""}`));
    if (!done) return err(409, "The member's duties changed meanwhile. Reload and try again.");
    await tellDuties(d, company.id, { userId: id, [on ? "added" : "removed"]: [duty as Duty], by: me.person });
    return ok({ pending: false, ...(await afterLoss(d, wsActor(c, r), { id, name: m.person, admin: false }, on ? "has other duties now" : `no longer holds the ${label} duty`, had)) });
  }
  const title = `Give ${label} to ${m.person}`;
  const ap = await d.dir.requestApproval(company.id, me.id, { kind: DUTY_KIND, title, subject: id, payload: { userId: id, name: m.person, duty, reason }, needs: 1, approverRoles: ["admin"], forbid: [id], ttlMs: ROLE_REQUEST_TTL_H * HOUR },
    now, entry(d, r, actorOf(me, c.a), "approval.team-duty.requested", `${title}; reason: ${reason}`));
  for (const x of await d.dir.admins(company.id, me.id)) if (x !== me.id && x !== id) await notify(d, x, `${me.person} asked to give ${m.person} the ${label} duty. Another admin decides it (Team & Rules › Requests).`, TEAM_REQUESTS, company.id);
  return { status: 202, body: { pending: true, id: ap } };
});
/** The Company Owner delegates managing settings to another active company admin, or takes it back. Audited; the admin is told. */
const governanceDelegate = admin(async (d, r, c) => {
  const { p: me, company } = c; const id = s(r.body.userId, 100); const on = r.body.delegated === true;
  if ((await d.dir.designations(company.id, me.id)).owner !== me.id) return err(403, "Only the Company Owner delegates governance settings.");
  if (!UUID_RE.test(id) || id === me.id) return err(id === me.id ? 409 : 404, id === me.id ? "The Company Owner manages settings already." : "Member not found.");
  const m = await d.dir.membership(company.id, id); if (!m || m.status !== "Active") return err(404, "Member not found.");
  if (on && m.role !== "admin") return err(409, "Only an active Company Admin can manage governance settings.");
  const { company: gov } = await d.dir.governanceOf(company.id, me.id);
  if (gov.delegates.includes(id) === on) return err(409, on ? "They already manage governance settings." : "They do not manage governance settings.");
  const name = (await d.store.profileById(id))?.person ?? "";
  const next = { ...gov, delegates: on ? [...gov.delegates, id] : gov.delegates.filter((x) => x !== id) };
  await d.dir.setGovernance(company.id, me.id, next, d.now(), entry(d, r, actorOf(me, c.a), on ? "governance.delegate.added" : "governance.delegate.removed", name));
  await notify(d, id, on ? `${me.person} asked you to manage the governance settings of ${company.name}.` : `${me.person} took back managing the governance settings of ${company.name}.`, "/ws/team/governance", company.id);
  return ok({ delegates: next.delegates });
});

/** CSP violation reports from browsers (cspReport.ts, migration 0012). No sign-in and no origin check (the browser sends them on its own);
 *  at most CSP_PER_HOUR requests an hour from one address are looked at. Always 204: a sender learns nothing, and nothing is echoed. */
const cspIn: H = async (d, r) => {
  if (!d.csp || !(await allow(d, r.ip, "csp", CSP_PER_HOUR, 60 * MIN))) return ok();
  for (const raw of rawReports(r.body)) {
    const e = reduceReport(raw, d.site.origin); if (!e) continue;
    try { if ((await d.csp.add(e, d.now())) === "full") break; } catch (x) { logFailure("POST csp-report", x, r.headers["x-vercel-id"]); break; }
  }
  return ok();
};
/** Platform staff: the reduced CSP reports of the last 30 days (Admin Console, Platform Security). */
const cspList = signed(async (d, r, c) => (c.a.platform ? ok({ reports: d.csp ? await d.csp.list(c.p.id) : [] }) : err(403, "Not permitted.")));

/** Method + path -> handler. Paths are relative to /api. */
export const ROUTES: Record<string, H> = {
  "POST auth/challenge": challenge, "POST auth/sign-in": signIn, "POST auth/sso/start": ssoStart, "POST auth/sso/callback": ssoCallback, "POST auth/sign-in/verify": verify, "POST auth/sign-in/passkey": passkeyStep,
  "POST auth/sign-in/method": signInMethod, "POST auth/magic-link/request": magicRequest, "POST auth/magic-link/verify": magicVerify, "POST auth/invitations/context": inviteContext, "GET auth/support-contact": supportContactGet,
  "GET system/ready": ready, /* BP-011: for an outside monitor; counted by the general rate limit */ "GET system/jobs": (d: Deps) => jobsReady(d), "GET auth/session": sessionInfo, "POST auth/sign-out": signOut, "POST auth/join-requests": join,
  "POST auth/password/reset-request": resetRequest, "GET auth/password/reset/:token": resetCheck, "POST auth/password/reset": resetDo, "POST auth/account-recovery/check": recoveryCheck, "POST auth/account-recovery": recoveryDo,
  "GET me/security": security, "GET me/tours": getTours, "PUT me/tours": putTours, "GET me/time-zone": getZone, "PUT me/time-zone": putZone, "POST auth/company": switchCompany, "GET team/members": memberList, "POST me/reauth": reauth, "POST me/password": changePassword, "POST me/recovery-codes": newCodes,
  "POST me/sessions/revoke-others": revokeOthers, "POST me/authenticators": appAdd, "POST me/authenticators/verify": appVerify, "POST me/authenticators/:id/remove": appRemove, "POST me/passkeys/options": passkeyOptions, "POST me/passkeys": passkeyAdd, "DELETE me/passkeys/:id": passkeyDelete,
  "GET team/join-requests": joinList, "POST team/join-requests/:id/:decision": joinDecide, "POST team/settings": lockoutSet, "GET team/settings": lockoutGet,
  "GET team/retention": retentionGet, "POST team/retention/:id": retentionSet, "POST team/retention/:id/:action": retentionHold,
  "GET team/domains": domainList, "POST team/domains": domainAdd, "POST team/domains/:id/verify": domainVerify, "DELETE team/domains/:id": domainRemove,
  "GET team/trusted-networks": netList, "POST team/trusted-networks": netRequest, "DELETE team/trusted-networks/:id": netRemove,
  "POST team/members/:id/role": roleChange, "GET team/duties": dutiesGet, "POST team/members/:id/duties": dutyChange, "POST team/members/:id/manager": managerSet, "GET team/approvals": approvalList, "POST team/approvals/:id/:decision": approvalDecide,
  "GET team/owner": ownerGet, "GET team/governance": governanceGet, "POST team/governance/delegates": governanceDelegate, "POST team/governance/:key": governanceSet, "POST team/deputy": deputySet, "POST team/owner-transfer": ownerTransfer,
  "GET team/invitations": inviteList, "POST team/invitations": inviteCreate, "POST team/invitations/:id/:action": inviteAction,
  "POST csp-report": cspIn, "GET admin/security/csp-reports": cspList,
};
const helperEntry = (d: Deps, r: Req, p: Profile, a: Access, action: string, target: string) => entry(d, r, actorOf(p, a), action, target);
Object.assign(ROUTES, adminRoutes({ signed, entry: helperEntry, randomId, sha256Hex }), supportRoutes({ signed, companyAdmin: admin, entry: helperEntry }));
Object.assign(ROUTES, helpRoutes({ signed, entry: helperEntry, notify: async (d, u, t, l) => { await notify(d, u, t, l); } }));
Object.assign(ROUTES, workspaceRoutes({ signed, route: (m, p) => match(m, p) }), vendorPortalRoutes(), trustPublicRoutes());
Object.assign(ROUTES, stepUpRoutes({ signed, entry: helperEntry, randomId, sha256Hex, blocked: async (d, ip, userId) => blocked(d, ip, await trustedFor(d, ip, userId)), locked, fail: failAuth }));
Object.assign(ROUTES, v1Routes(), scimRoutes(), scimGroupRoutes(), noticeRoutes({ signed }));
Object.assign(ROUTES, admin8Routes({ signed, entry: helperEntry }), { "POST billing/stripe/webhook": stripeWebhook, "GET cron/purge": (d: Deps, r: Req) => cronPurge(d, r),
  /* the hourly scheduler (ROLE_JOURNEYS_REVIEW.md section 13.4; CRON_SECRET; vercel.json) */ "GET cron/tick": (d: Deps, r: Req) => cronTick(d, r),
  /* WS4: evidence request reminders and overdue notices (CRON_SECRET; not scheduled in vercel.json until the owner decides, D9) */ "GET cron/reminders": (d: Deps, r: Req) => cronReminders(d, r), "POST cron/reminders": (d: Deps, r: Req) => cronReminders(d, r) });
/** Payment-provider webhooks: signed by the provider over the raw body (JSON), never by the session cookie. */
const WEBHOOK_ROUTES = new Set(["POST billing/stripe/webhook"]);
/** The company API (/api/v1): authenticated by an API key in the Authorization header, never by the session cookie, so the cross-site check does not apply. */
const KEY_ROUTES = new Set(["POST v1/events", "POST billing/stripe/webhook", /* the scheduled job's bearer secret */ "POST cron/reminders", /* SSO phase S4: a SCIM token (server/scim.ts) */ ...SCIM_WRITE_ROUTES]);
/** SCIM clients send application/scim+json (RFC 7644), or JSON; a DELETE may send no body and no type. */
const SCIM_WRITES = new Set(SCIM_WRITE_ROUTES);
/** Browser reports (CSP): no origin check, and the browser's own content types instead of JSON. */
const REPORT_ROUTES = new Set(["POST csp-report"]);
/** The sign-in steps log their own failures (with who they concern), so the generic 401 event skips them. */
const SIGN_IN_ROUTES = new Set(["POST auth/sso/callback", "POST auth/magic-link/verify", "POST auth/sign-in", "POST auth/sign-in/verify", "POST auth/sign-in/passkey", "POST auth/sign-out"]);
/** Routes that take raw bytes (application/octet-stream) instead of JSON: evidence file uploads (pages/api/[...path].ts reads them). */
export const RAW_ROUTES = new Set(["POST ws/evidence/:id/files", "POST ws/evidence-requests/:id/files", "POST ws/kb-docs", "POST ws/trust/resources/:id/file", "POST vendor-portal/files/:q"]);

/* ---------- the general request rate limit (owner's decision 2026-11-30; migration 0019) ---------- */
/** Every API request counts against its client in a one-minute window: the session when signed in (people behind one company network are
 *  not limited together), the network address otherwise. Writes have a lower limit than reads. Sign-in, join, password reset, codes, the
 *  Trust Center and the vendor portal keep their own, stricter limits on top. Not counted: the readiness check, the scheduled purge, inbound
 *  payment webhooks, the key-authenticated company API (limited per key and hour in ws/apikeys.ts) and browsers' CSP reports (limited per
 *  address and hour, and always answered 204 so a sender learns nothing). */
export const RATE = { WINDOW_MS: 60_000, READS: 600, WRITES: 120, ANON_READS: 300, ANON_WRITES: 60 } as const;
export const RATE_LIMITED = "Too many requests. Wait a minute, then try again.";
const UNCOUNTED = new Set(["GET system/ready", "GET cron/purge", "GET cron/tick", "GET cron/reminders", "POST cron/reminders", "GET v1/:collection", ...SCIM_READ_ROUTES, ...WEBHOOK_ROUTES, ...KEY_ROUTES, ...REPORT_ROUTES]);
async function overLimit(d: Deps, r: Req, key: string): Promise<Res | null> {
  if (UNCOUNTED.has(key)) return null;
  const write = r.method !== "GET"; const cookie = r.cookies[COOKIE];
  const who = cookie ? `s:${(await sha256Hex(cookie)).slice(0, 32)}` : `ip:${r.ip}`;
  const max = cookie ? (write ? RATE.WRITES : RATE.READS) : (write ? RATE.ANON_WRITES : RATE.ANON_READS);
  let n: number;
  try { n = await d.store.hit("rate", `${write ? "w" : "r"}|${who}`, RATE.WINDOW_MS); }
  catch (e) { logFailure(`${key} (rate limit)`, e, r.headers["x-vercel-id"]); return null; } // the limiter never takes the service down
  return n > max ? { status: 429, body: { error: RATE_LIMITED }, headers: { "retry-after": "60" } } : null;
}

/** Finds the handler for a request; `:name` segments match anything. */
export function route(method: string, path: string[]): H | null { return match(method, path)?.[1] ?? null; }
function match(method: string, path: string[]): [string, H] | null {
  for (const [k, h] of Object.entries(ROUTES)) {
    const [m, p] = k.split(" "); const parts = p.split("/");
    if (m === method && parts.length === path.length && parts.every((x, i) => x.startsWith(":") || x === path[i])) return [k, h];
  }
  return null;
}
/** Origin check for every state-changing request (the cookie is SameSite=Strict too): a request from another site is refused. */
export async function handle(d: Deps, r: Req): Promise<Res> {
  const out = await dispatch(d, r);
  return r.path[0] === "scim" ? scimShaped(out) : out;
}
/** SSO phase S6: identity providers read every SCIM answer's error in SCIM's own message (RFC 7644 section 3.12), also the refusals made
 *  here before a SCIM handler runs (an unknown path, the content type, the rate limit, an unexpected failure). */
function scimShaped(out: Res): Res {
  const b = out.body as { error?: unknown; schemas?: unknown } | undefined;
  return out.status >= 400 && b && typeof b.error === "string" && !b.schemas ? { ...out, body: scimError(out.status, b.error) } : out;
}
async function dispatch(d: Deps, r: Req): Promise<Res> {
  const found = match(r.method, r.path); if (!found) return err(404, "Not found.");
  const [key, h] = found; r.route = key; // the matched pattern, for the checks that depend on the route (GAP-077)
  if (r.method !== "GET") {
    if (REPORT_ROUTES.has(key)) {
      if (r.raw || !/^application\/(csp-report|reports\+json)/.test(r.headers["content-type"] || "")) return err(415, "Send a CSP report.");
    } else {
      if (!KEY_ROUTES.has(key) && r.headers.origin !== d.site.origin) return err(403, "Cross-site request refused.");
      const raw = RAW_ROUTES.has(key); const hook = WEBHOOK_ROUTES.has(key);
      if (hook) { if (!r.raw || !/^application\/json/.test(r.headers["content-type"] || "")) return err(415, "Send JSON."); }
      else if (SCIM_WRITES.has(key)) { if (r.raw || !(/^application\/(scim\+)?json/.test(r.headers["content-type"] || "") || (r.method === "DELETE" && !r.headers["content-type"]))) return err(415, "Send application/scim+json."); }
      else if (raw ? !r.raw || r.headers["content-type"] !== "application/octet-stream" : !/^application\/json/.test(r.headers["content-type"] || "")) return err(415, raw ? "Send the file's bytes." : "Send JSON.");
      if (!raw && !hook && r.raw) return err(415, "Send JSON.");
    }
  }
  // The person sees a generic message; the function log gets the route pattern, the failing step and Supabase's code (errors.ts), never values.
  let out: Res;
  const limited = await overLimit(d, r, key);
  if (limited) out = limited; // logged below as a security event, like the routes' own 429s
  else try { out = await h(d, r); } catch (e) { logFailure(key, e, r.headers["x-vercel-id"]); return err(500, "Something went wrong. Please try again."); }
  // SEC-8: refusals that matter for security monitoring (the person still gets the same answer)
  const cookieSent = !!r.cookies[COOKIE];
  if (out.status === 403 || out.status === 422 || out.status === 423 || out.status === 429 || (out.status === 401 && cookieSent && !SIGN_IN_ROUTES.has(key))) {
    logSecurityEvent({ event: out.status === 401 ? "auth.session.invalid" : out.status === 403 ? "access.denied" : out.status === 422 ? "upload.refused" : out.status === 423 ? "auth.locked" : "rate.limited",
      route: key, status: out.status, ip: r.ip, ...(cookieSent ? { session: (await sha256Hex(r.cookies[COOKIE])).slice(0, 16) } : {}), requestId: r.headers["x-vercel-id"] }, d.now());
  }
  // A file's bytes leave only through the file routes, and never together with a JSON body.
  if (out.bytes && (!BYTES_ROUTES.has(key) || out.body !== undefined)) { logFailure(key, new Error("bytes from a route that does not serve files"), r.headers["x-vercel-id"]); return err(500, "Something went wrong. Please try again."); }
  // The last check before a body leaves the server (responseGuard.ts): credential fields and secret-looking values are removed.
  if (out.body !== undefined) {
    const g = guardBody(key, out.body);
    if (g.hits.length) {
      if (process.env.NODE_ENV === "test") throw new ResponseLeak(g.hits);
      logFailure(key, new ResponseLeak(g.hits.map((x) => ({ ...x }))), r.headers["x-vercel-id"]);
      out = { ...out, body: g.body };
    }
  }
  return out;
}
