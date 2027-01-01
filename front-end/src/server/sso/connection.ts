/* Server-only. SSO phases S2b and S2: a company's single sign-on connection (OpenID Connect, or SAML 2.0 through Supabase Auth, saml.ts) and
   the link between an identity provider's subject and a Selvara person (docs/architecture/SSO_SCIM_PLAN.md sections 4.2 and 4.3; SOD_MATRIX
   section 38; CONTROLS AUTH-24). Draft for security review.
   - One connection per company. The Company Owner, or an admin they delegated settings to, enters the issuer, client id and client secret (the
     secret is sealed with the server's key and never shown again), then tests it: the test signs the admin in at the provider, shows what it
     sent, and changes nobody's access. Only a connection that passed a test in the last 30 days can be turned on. Any company admin can turn it
     off at once (an emergency): every session that came through it ends.
   - Sign-in: the email's domain is a Verified domain of a company whose connection is on (Professional or Enterprise). The browser is sent to
     the provider with PKCE, `state` and `nonce`; the state is kept on the server for 10 minutes, bound to the browser by a cookie, and used
     once. On return the token is checked (oidc.ts), then: the email is in one of the company's Verified domains, the provider did not say it is
     unverified, and the person is found by the link of this subject, or (first time) by the email of an active member of the company, who is
     then linked, audited and emailed. Nobody else gets in (joining at first sign-in, JIT, is phase S3). Platform staff never sign in this way.
   - SAML (phase S2): the admin gives the identity provider's metadata (URL or XML); Selvara registers it in Supabase Auth (its own ACS URL and
     entity id, shown to the admin for the identity provider) and keeps the certificate's expiry for the notices at 30 and 7 days (job 23). The
     start and the return are the same as above, with Supabase's code flow: the state is the browser's cookie (Supabase sends back only a code),
     and the code is worth nothing without the verifier kept here.
   - The company's connection, its tests and the links are workspace records (no tokens, no assertion; only a hash of the subject). */
import { createHash, randomBytes } from "node:crypto";
import { settingOf, settingsEditor, SETTINGS_WHO } from "@/lib/governance";
import type { PlanPause } from "@/lib/ssoRequirement";
import type { JobCount } from "@/lib/schedulerRun";
import { Turns } from "../runTime";
import { inVerifiedDomain, SSO_PLAN_REFUSED } from "@/lib/ssoDomains";
import type { Req, Res } from "../core";
import type { Deps, Profile } from "../types";
import { accessSuspended } from "@/lib/suspension";
import { randomId } from "../crypto";
import { billingAccountOf, ssoEntitled } from "../entitlement";
import { logFailure } from "../errors";
import { sendMail } from "../mail";
import { governanceIn, invalid, missing, ok, refuse, str, wsRoute, type WsHelpers } from "../ws/common";
import { LEFT_SUSPENDED, type LeftSuspended } from "../ws/people";
import { WsConflict, type Actor, type WsTx } from "../ws/store";
import { seal, unseal } from "../ws/webhooks";
import { breakGlassAfterSave } from "./breakGlass";
import { BREAK_GLASS_MAX, endUncoveredSessions, enforceOf, isPaused, requiredBlock, requirementNotice } from "./enforce";
import { configOf, finishOf, forgetConfig, GOOGLE_ISSUER, issuerBlock, OidcError, pinnedFetch, startOf, type OidcIdentity } from "./oidc";
import { certificatesOf, metadataBlock, metadataUrlBlock, pkce, SAML_XML_MAX, SamlError, type SamlInput, type SamlProvider } from "./saml";
import { seatRefusalAsCompany, seatRefused } from "../seats";

export type SsoStatus = "Draft" | "Tested" | "Active" | "Disabled";
export interface SsoTest { at: number; by: string; byId: string; ok: boolean; email: string; name: string; mfa: boolean; detail: string }
export interface SsoConnection {
  /** `issuer`: the OpenID Connect issuer, or the SAML identity provider's entity id. `clientId`, `secret` and `secretHint` are empty for SAML. */
  id: string; protocol: "oidc" | "saml"; status: SsoStatus; issuer: string; clientId: string; /** Sealed (ws/webhooks seal); never sent to a browser. */ secret: string; secretHint: string;
  /** SSO phase S2: the provider registered in Supabase Auth, the addresses the identity provider needs, and its signing certificate's expiry. */
  saml?: { providerId: string; acsUrl: string; spEntityId: string; metadataUrl?: string; certNotAfter: number | null; certSubject: string; /** Days before the expiry already told (30, 7). */ certTold?: number[] };
  createdBy: string; createdAt: number; updatedBy: string; updatedAt: number; test?: SsoTest; activatedBy?: string; activatedAt?: number; disabledBy?: string; disabledAt?: number;
  /** SSO phase S3: the company admins who keep their password while single sign-on is required (at most two). */
  breakGlass?: { userId: string; name: string }[];
  /** SSO phase S3: the first company admin who signed in to Selvara through this connection (required before enforcement). */
  adminSignIn?: { at: number; by: string; byId: string };
  /** The requirement is paused for the plan, or waits after its return (planPause.ts). */
  pause?: PlanPause;
  /** The pause ended, and the open sessions of the people it covers are still to be ended (planPause.ts). */
  ending?: true;
}
/** The link of a provider subject to a person (keyed by a hash of the connection and the subject). */
export interface SsoLink { id: string; connectionId: string; userId: string; email: string; linkedAt: number; how: "email" | "jit" }

export const SSO_STATE_MS = 10 * 60_000;
/** A connection is turned on only after a test that passed within this many days. */
export const SSO_TEST_DAYS = 30;
export const SSO_COOKIE = "selvara_sso";
const KEY = "main";
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const linkId = (connectionId: string, subject: string) => hash(`selvara-sso-link|${connectionId}|${subject}`).slice(0, 40);
export const redirectUri = (d: Deps) => `${d.site.origin}/sso/callback`;
const net = (d: Deps) => d.ssoFetch ?? pinnedFetch;
/** A connection's identity provider for messages and audit entries (an entity id need not be a URL). */
export const idpOf = (c: SsoConnection) => { try { return new URL(c.issuer).host; } catch { return c.issuer.slice(0, 80); } };
const PROTOCOL = { oidc: "OpenID Connect", saml: "SAML" } as const;
const clientOf = (d: Deps, c: SsoConnection) => ({ issuer: c.issuer, clientId: c.clientId, clientSecret: unseal(d.secret, c.secret) });
export const system = (tenantId: string, ip: string): Actor => ({ id: "", name: "Single sign-on", role: "system", tenantId, ip });
/** The connection record; a removed connection (phase S6) is kept as `{ removed }` (the record stays for the audit trail) and reads as none. */
export const getConn = async (t: WsTx) => { const r = await t.get<SsoConnection & { removed?: number }>("sso-connection", KEY); return r && !r.data.removed ? r : null; };
/** Writes the connection in its one record, over a removed one too. */
const putConn = async (t: WsTx, next: SsoConnection) => { const raw = await t.get("sso-connection", KEY); if (raw) await t.update("sso-connection", KEY, next, raw.version); else await t.insert("sso-connection", KEY, next); };
export async function connectionOf(d: Deps, tenantId: string, ip: string): Promise<SsoConnection | null> {
  return d.ws.tx(system(tenantId, ip), d.now(), async (t) => (await getConn(t))?.data ?? null);
}
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/* ---------------- the start and the return of a sign-in (or a test) ---------------- */
interface Pending { tenantId: string; connectionId: string; state: string; nonce: string; verifier: string; binding: string; mode: "signin" | "test"; testerId?: string; tester?: string; email?: string; at: number }
const cookieOf = (v: string, maxAge: number) => `${SSO_COOKIE}=${v}; Path=/api/auth/sso; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
/** Starts a sign-in (or an admin's test): the provider's address for the browser, and the cookie that binds the state to this browser. */
export async function begin(d: Deps, c: SsoConnection, p: { tenantId: string; mode: "signin" | "test"; testerId?: string; tester?: string; email?: string }): Promise<{ url: string; cookie: string }> {
  if (c.protocol === "saml") { // the state is the cookie: Supabase sends back only a code
    if (!d.saml || !c.saml) throw new OidcError("SAML single sign-on is not available now.");
    const { verifier, challenge } = pkce(); const binding = randomBytes(24).toString("base64url");
    let url; try { url = await d.saml.start(c.saml.providerId, redirectUri(d), challenge); } catch (e) { throw new OidcError(e instanceof SamlError ? e.message : "Selvara could not start single sign-on."); }
    const pending: Pending = { ...p, connectionId: c.id, state: "", nonce: "", verifier, binding: hash(binding), at: d.now() };
    await d.store.kvSet("sso", hash(`saml|${binding}`), seal(d.secret, JSON.stringify(pending)), SSO_STATE_MS);
    return { url, cookie: cookieOf(binding, SSO_STATE_MS / 1000) };
  }
  let start;
  try { start = await startOf(await configOf(clientOf(d, c), net(d), d.now()), redirectUri(d), p.email); }
  catch (e) { throw new OidcError(e instanceof OidcError ? e.message : "Selvara could not reach the identity provider."); }
  const binding = randomBytes(24).toString("base64url");
  const pending: Pending = { ...p, connectionId: c.id, state: start.state, nonce: start.nonce, verifier: start.verifier, binding: hash(binding), at: d.now() };
  await d.store.kvSet("sso", hash(start.state), seal(d.secret, JSON.stringify(pending)), SSO_STATE_MS);
  return { url: start.url, cookie: cookieOf(binding, SSO_STATE_MS / 1000) };
}
export const clearCookie = cookieOf("", 0);
export type Returned = { ok: true; pending: Pending; conn: SsoConnection; id: OidcIdentity } | { ok: false; status: number; error: string };
/** The browser came back (`query`: the callback page's query string). The state is used once and must be this browser's. */
export async function returned(d: Deps, r: Req): Promise<Returned> {
  const query = str(r.body.query, 4096); const params = new URLSearchParams(query.startsWith("?") ? query.slice(1) : query);
  if (!params.has("state")) return samlReturned(d, r, params);
  const state = params.get("state") ?? ""; if (!state || state.length > 200) return { ok: false, status: 400, error: "This sign-in has expired. Start again." };
  const raw = await d.store.kvTake<string>("sso", hash(state)); if (!raw) return { ok: false, status: 400, error: "This sign-in has expired. Start again." };
  let pending: Pending; try { pending = JSON.parse(unseal(d.secret, raw)) as Pending; } catch { return { ok: false, status: 400, error: "This sign-in has expired. Start again." }; }
  const bound = r.cookies[SSO_COOKIE]; if (!bound || hash(bound) !== pending.binding) return { ok: false, status: 400, error: "Start single sign-on again from this browser." };
  if (params.get("error")) return { ok: false, status: 401, error: params.get("error") === "access_denied" ? "The identity provider did not let you in. Ask your company admin." : "The identity provider refused the sign-in. Try again, or ask your company admin." };
  const conn = await connectionOf(d, pending.tenantId, r.ip);
  if (!conn || conn.id !== pending.connectionId || conn.status === "Disabled" || (pending.mode === "signin" && conn.status !== "Active")) return { ok: false, status: 409, error: "Single sign-on is not available for this company now. Sign in with your password." };
  try {
    const id = await finishOf(await configOf(clientOf(d, conn), net(d), d.now()), `${redirectUri(d)}?${params.toString()}`, pending);
    return { ok: true, pending, conn, id };
  } catch (e) { return { ok: false, status: 401, error: e instanceof OidcError ? e.message : "The identity provider's answer could not be verified." }; }
}

/** SAML (phase S2): Supabase came back with a code (or an error) and no state: the pending sign-in is this browser's cookie, used once. A
 *  response the identity provider sent unasked has no pending sign-in here and goes no further. */
async function samlReturned(d: Deps, r: Req, params: URLSearchParams): Promise<Returned> {
  const expired = { ok: false as const, status: 400, error: "This sign-in has expired. Start again." };
  const bound = r.cookies[SSO_COOKIE]; if (!bound || bound.length > 100) return expired;
  const raw = await d.store.kvTake<string>("sso", hash(`saml|${bound}`)); if (!raw) return expired;
  let pending: Pending; try { pending = JSON.parse(unseal(d.secret, raw)) as Pending; } catch { return expired; }
  if (hash(bound) !== pending.binding) return expired;
  if (params.get("error")) return { ok: false, status: 401, error: params.get("error") === "access_denied" ? "The identity provider did not let you in. Ask your company admin." : "The identity provider refused the sign-in. Try again, or ask your company admin." };
  const code = params.get("code") ?? ""; if (!code || code.length > 200) return expired;
  const conn = await connectionOf(d, pending.tenantId, r.ip);
  if (!conn || conn.id !== pending.connectionId || conn.protocol !== "saml" || !conn.saml || !d.saml || conn.status === "Disabled" || (pending.mode === "signin" && conn.status !== "Active")) return { ok: false, status: 409, error: "Single sign-on is not available for this company now. Sign in with your password." };
  try {
    const id = await d.saml.exchange(conn.saml.providerId, code, pending.verifier, async (userId) => !!(await d.store.profileById(userId)));
    if (id.issuer !== conn.issuer) return { ok: false, status: 401, error: "The single sign-on answer came from another identity provider." };
    return { ok: true, pending, conn, id };
  } catch (e) { return { ok: false, status: 401, error: e instanceof SamlError ? e.message : "The identity provider's answer could not be verified." }; }
}

/** Why this identity may not sign in to this company (null: it may), before the person is looked up. */
export async function identityBlock(d: Deps, tenantId: string, id: OidcIdentity): Promise<string | null> {
  if (!id.subject) return "The identity provider sent no subject.";
  if (!id.email) return "The identity provider sent no email address. Ask your admin to release the email claim to Selvara.";
  if (id.emailVerified === false) return "The identity provider says this email address is not verified.";
  const domains = await d.dir.domains(tenantId, "");
  if (!inVerifiedDomain(id.email, domains)) return "This email address is not in one of the company's verified domains.";
  // SSO phase S6: Google's issuer signs in every Google account; only an account of the company's own Google Workspace counts (its `hd` claim)
  if (id.issuer === GOOGLE_ISSUER && !(id.hostedDomain && inVerifiedDomain(`x@${id.hostedDomain}`, domains))) return "Google did not say this account belongs to your company's Google Workspace (no hosted domain in a verified domain).";
  return null;
}

/** What a suspended member reads once the company's identity provider has said who they are, or null. */
export async function suspendedText(d: Deps, tenantId: string | undefined, userId: string): Promise<string | null> {
  const m = tenantId ? await d.dir.membership(tenantId, userId) : null; return m?.status === "Suspended" ? accessSuspended([m.company.name]) : null;
}
/** The person this identity signs in as: the linked one, or (first time) the active member with this email, who is then linked and emailed. */
export async function personOf(d: Deps, r: Req, conn: SsoConnection, tenantId: string, id: OidcIdentity): Promise<{ userId: string } | { error: string }> {
  const ms = await d.dir.members(tenantId, "", "Active"); const company = (await d.dir.joinPolicy(tenantId)).company;
  const key = linkId(conn.id, id.subject);
  const link = await d.ws.tx(system(tenantId, r.ip), d.now(), async (t) => (await t.get<SsoLink>("sso-link", key))?.data ?? null);
  if (link) return ms.some((m) => m.userId === link.userId) ? { userId: link.userId } : { error: (await suspendedText(d, tenantId, link.userId)) ?? `You are not an active member of ${company} now. Ask a company admin.` };
  let p = await d.store.profileByEmail(id.email);
  if (p && (await d.dir.platformRole(p.id))) return { error: "Selvara staff accounts do not sign in through a company's single sign-on." };
  const m = p && p.status === "Active" ? ms.find((x) => x.userId === p!.id) : undefined;
  let how: SsoLink["how"] = "email";
  if (!p || !m) {
    const suspended = p && (await suspendedText(d, tenantId, p.id)); if (suspended) return { error: suspended };
    // SSO phase S3: joining at the first single sign-on (sso.jit, a loosening a second admin approved), as Member only
    const gov = await governanceIn(d, { tenantId, id: "" });
    if (settingOf<string>(gov, "sso.jit") !== "on") return { error: `There is no Selvara account for ${id.email} in ${company}. Ask a company admin to add you.` };
    const joined = await joinAtFirstSignIn(d, r, tenantId, conn, id, p);
    if ("error" in joined) return joined;
    p = joined.profile; how = "jit";
  }
  const person = p;
  const made = await d.ws.tx(system(tenantId, r.ip), d.now(), async (t) => {
    if (await t.get("sso-link", key)) return false;
    // one link per person and connection: a second subject for the same person is refused (the provider re-created the account; an admin checks)
    if ((await t.find<SsoLink>("sso-link", {}, { limit: 20_000 })).some((x) => x.data.userId === person.id && x.data.connectionId === conn.id)) return "taken" as const;
    await t.insert("sso-link", key, { id: key, connectionId: conn.id, userId: person.id, email: id.email, linkedAt: t.now, how } satisfies SsoLink);
    await t.audit("sso.identity.linked", `${person.person} <${id.email}>: the identity provider's account was linked at their first single sign-on${how === "jit" ? " (joined as Member)" : ""}`, "Access");
    return true;
  });
  if (made === "taken") return { error: "Your Selvara account is already linked to another account at this identity provider. Ask a company admin." };
  if (made) await sendMail(d, id.email, { t: "sso-linked", company, when: `${new Date(d.now()).toISOString().slice(0, 16).replace("T", " ")} UTC`, device: str(r.headers["user-agent"], 80) || "an unknown device", link: `${d.site.origin}/login` }, { tenantId, actor: "Single sign-on", ip: r.ip });
  return { userId: person.id };
}

/** SSO phase S3 (JIT): a verified-domain address with no membership here becomes a Member. A new address gets an account with a password nobody
 *  knows (they sign in through single sign-on, or reset it); an account that was never approved has its password replaced (its chooser is not
 *  proven); an erased or Selvara staff account is refused; someone an admin removed or suspended here never joins this way. */
async function joinAtFirstSignIn(d: Deps, r: Req, tenantId: string, conn: SsoConnection, id: OidcIdentity, existing: Profile | null): Promise<{ profile: Profile } | { error: string }> {
  const company = (await d.dir.joinPolicy(tenantId)).company;
  const name = (id.name || [id.givenName, id.familyName].filter(Boolean).join(" ") || id.email.split("@")[0]).slice(0, 120);
  let p = existing;
  if (p?.status === "Erased") return { error: "This address belonged to an erased account. Contact Selvara support." };
  if (p) {
    const was = await d.dir.membership(tenantId, p.id);
    const left = was ? null : await d.ws.tx({ id: "", name: "Single sign-on", role: "system", tenantId, ip: r.ip }, d.now(), (t) => t.get<LeftSuspended>(LEFT_SUSPENDED, p!.id)); // the membership itself may be gone
    if ((was && was.status !== "Active") || left?.data.stands) return { error: `A company admin of ${company} removed or suspended your membership. Ask them to add you again.` };
  }
  const full = await seatRefusalAsCompany(d, tenantId, "member"); // gap G4
  if (full) { await seatRefused(d, { tenantId, email: id.email, actor: "Single sign-on", how: "single sign-on", ip: r.ip }); return { error: `${company} has no free seat for you. Ask a company admin.` }; }
  if (p) {
    if (p.status !== "Active") { await d.auth.setPassword(p.id, unknowable()); await d.auth.confirmUser(p.id); await d.store.updateProfile(p.id, { status: "Active", decidedBy: "Single sign-on", reason: "Joined at the first single sign-on" }); }
  } else {
    try { const uid = await d.auth.createUser(id.email, unknowable(), name); await d.auth.confirmUser(uid); await d.store.insertProfile({ id: uid, email: id.email, person: name, status: "Active", requestedAt: d.now(), decidedBy: "Single sign-on", reason: "Joined at the first single sign-on" }); }
    catch { /* created by a parallel sign-in */ }
    p = await d.store.profileByEmail(id.email); if (!p) return { error: "Your account is being created. Try again in a moment." };
  }
  await d.dir.provisionMember(tenantId, p.id, d.now(), { at: d.now(), actor: "Single sign-on", actorId: null, tenantId, action: "member.provisioned", target: `${p.person} <${id.email}> joined as Member at their first single sign-on (connection ${conn.id})`, cat: "Access", space: "ws", ip: r.ip }, "jit");
  for (const x of (await d.dir.members(tenantId, "", "Active")).filter((x) => x.role === "admin")) await d.store.insertNotice({ id: randomId(9), userId: x.userId, at: d.now(), text: `${p.person} <${id.email}> joined ${company} as Member at their first single sign-on.` });
  return { profile: (await d.store.profileById(p.id)) ?? p };
}
const unknowable = () => randomBytes(32).toString("base64url") + "Aa1!";

/** Records the first company admin who signed in to Selvara through this connection (enforcement needs one). */
export async function noteAdminSignIn(d: Deps, tenantId: string, connId: string, who: { id: string; person: string }, ip: string) {
  await d.ws.tx(system(tenantId, ip), d.now(), async (t) => {
    const rec = await getConn(t); if (!rec || rec.data.id !== connId || rec.data.adminSignIn) return;
    await t.update("sso-connection", KEY, { ...rec.data, adminSignIn: { at: t.now, by: who.person, byId: who.id } } satisfies SsoConnection, rec.version);
    await t.audit("sso.connection.admin_signed_in", `${who.person}, a company admin, signed in through single sign-on for the first time: single sign-on can now be required`, "Access");
  });
}

/** Whether this sign-in may skip Selvara's second step: the company trusts the provider's MFA, a test showed the provider reports it, this
 *  token says one was used, and the person is not a company admin on the Regulated plan. */
export async function trustsIdpMfa(d: Deps, tenantId: string, conn: SsoConnection, id: OidcIdentity, role: string): Promise<boolean> {
  if (!id.mfa || !conn.test?.mfa) return false;
  const gov = await governanceIn(d, { tenantId, id: "" });
  if (settingOf<string>(gov, "sso.mfa") !== "idp") return false;
  return !(role === "admin" && (await d.dir.governanceOf(tenantId, "")).platform.tier === "regulated");
}

/** Records an admin's test (no link, no session). */
export async function recordTest(d: Deps, r: Req, p: Pending, conn: SsoConnection, id: OidcIdentity) {
  const block = await identityBlock(d, p.tenantId, id);
  const test: SsoTest = { at: d.now(), by: p.tester ?? "", byId: p.testerId ?? "", ok: !block, email: id.email, name: id.name || [id.givenName, id.familyName].filter(Boolean).join(" "), mfa: id.mfa, detail: block ?? "The connection works." };
  await d.ws.tx({ ...system(p.tenantId, r.ip), id: p.testerId ?? "", name: p.tester ?? "Single sign-on", role: "admin" }, d.now(), async (t) => {
    const rec = (await getConn(t)) ?? missing("Connection"); const c = rec!.data;
    if (c.id !== conn.id) invalid("The connection changed during the test. Test it again.");
    const next: SsoConnection = { ...c, test, status: c.status === "Draft" && test.ok ? "Tested" : c.status };
    await t.update("sso-connection", KEY, next, rec!.version);
    await t.audit("sso.connection.tested", `${test.ok ? "Passed" : "Failed"}: ${test.detail} (signed in at the provider as ${id.email || "no email"}; second factor reported: ${id.mfa ? "yes" : "no"})`, "Access");
  });
  return test;
}

/* ---------------- Team & Rules › Single sign-on: the connection ---------------- */
/** `admins`: the company's active admins; the break-glass list shows only them (a list saved earlier may name somebody else). */
const view = (c: SsoConnection | null, now: number, admins: readonly string[]) => c ? {
  id: c.id, protocol: c.protocol, status: c.status, issuer: c.issuer, clientId: c.clientId, secretHint: c.secretHint, updatedBy: c.updatedBy, updatedAt: c.updatedAt,
  saml: c.saml ? { acsUrl: c.saml.acsUrl, spEntityId: c.saml.spEntityId, metadataUrl: c.saml.metadataUrl ?? null, certNotAfter: c.saml.certNotAfter, certDaysLeft: c.saml.certNotAfter == null ? null : Math.floor((c.saml.certNotAfter - now) / 86_400_000), certSubject: c.saml.certSubject } : null,
  test: c.test ? { at: c.test.at, by: c.test.by, ok: c.test.ok, email: c.test.email, name: c.test.name, mfa: c.test.mfa, detail: c.test.detail, fresh: now - c.test.at < SSO_TEST_DAYS * 86_400_000 } : null,
  activatedBy: c.activatedBy ?? null, activatedAt: c.activatedAt ?? null, disabledBy: c.disabledBy ?? null, disabledAt: c.disabledAt ?? null,
  breakGlass: (c.breakGlass ?? []).filter((b) => admins.includes(b.userId)), adminSignIn: c.adminSignIn ? { at: c.adminSignIn.at, by: c.adminSignIn.by } : null,
} : null;

export function ssoAdminRoutes(h: WsHelpers) {
  const route = (fn: Parameters<typeof wsRoute>[2]) => wsRoute(h, "team", async (d, r, c) => { refuse(c.actor.role === "admin" ? null : "Only a company admin manages single sign-on."); return fn(d, r, c); });
  const editor = async (d: Deps, a: Actor) => {
    const { company: gov } = await d.dir.governanceOf(a.tenantId, a.id); const owner = (await d.dir.designations(a.tenantId, a.id)).owner;
    return settingsEditor({ isAdmin: true, isOwner: owner === a.id, delegated: gov.delegates.includes(a.id) });
  };
  const gate = async (d: Deps, a: Actor) => { if (!ssoEntitled(await billingAccountOf(d, { tenantId: a.tenantId, id: a.id }))) refuse(SSO_PLAN_REFUSED); if (!(await editor(d, a))) refuse(SETTINGS_WHO); };

  const data = route(async (d, r, c) => {
    const entitled = ssoEntitled(await billingAccountOf(d, { tenantId: c.actor.tenantId, id: c.actor.id })); const edits = await editor(d, c.actor); const canEdit = entitled && edits;
    const requirement = await requirementNotice(d, c.actor.tenantId, r.ip);
    const gov = await governanceIn(d, { tenantId: c.actor.tenantId, id: "" });
    const verified = (await d.dir.domains(c.actor.tenantId, c.actor.id)).filter((x) => x.status === "Verified").length;
    const conn = await d.ws.tx(c.actor, d.now(), async (t) => (await getConn(t))?.data ?? null);
    const admins = (await d.dir.members(c.actor.tenantId, c.actor.id, "Active")).filter((m) => m.role === "admin").map((m) => ({ id: m.userId, name: m.person }));
    return ok({ entitled, canEdit, canBreakGlass: edits && (entitled || !!requirement), requirement, redirectUri: redirectUri(d), verifiedDomains: verified, mfa: settingOf<string>(gov, "sso.mfa"), enforce: settingOf<string>(gov, "sso.enforce"), jit: settingOf<string>(gov, "sso.jit"),
      samlAvailable: !!d.saml, testDays: SSO_TEST_DAYS, breakGlassMax: BREAK_GLASS_MAX, admins, connection: view(conn, d.now(), admins.map((m) => m.id)) });
  });
  /** Creates or changes the connection (not while it is on). The provider's discovery document is read first, so a wrong issuer fails here. */
  const save = route(async (d, r, c) => {
    await gate(d, c.actor);
    if (r.body.protocol === "saml") return saveSaml(d, r, c.actor);
    const issuer = str(r.body.issuer, 400).trim().replace(/\/+$/, ""); const clientId = str(r.body.clientId, 200).trim(); const secret = str(r.body.clientSecret, 500).trim();
    const bad = issuerBlock(issuer); if (bad) invalid(bad);
    if (!clientId) invalid("Enter the client id the identity provider gave Selvara.");
    const cur = await d.ws.tx(c.actor, d.now(), async (t) => (await getConn(t))?.data ?? null);
    if (cur?.status === "Active") invalid("Turn single sign-on off before changing the connection.");
    if (!secret && !cur) invalid("Enter the client secret.");
    const plain = secret || unseal(d.secret, cur!.secret);
    try { await configOf({ issuer, clientId, clientSecret: plain }, net(d), d.now()); } catch (e) { invalid(e instanceof OidcError ? e.message : "Selvara could not read the identity provider's discovery document."); }
    if (cur?.protocol === "oidc") forgetConfig(clientOf(d, cur));
    const out = await d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = await getConn(t); if (rec?.data.status === "Active") invalid("Turn single sign-on off before changing the connection.");
      // another protocol or provider: a new connection id, so no link of the old provider's subjects applies to the new one
      const same = rec?.data.protocol === "oidc" && rec.data.issuer === issuer;
      const next: SsoConnection = { id: same ? rec!.data.id : `oidc-${randomBytes(6).toString("hex")}`, protocol: "oidc", status: "Draft", issuer, clientId, secret: seal(d.secret, plain), secretHint: `…${plain.slice(-4)}`,
        createdBy: rec?.data.createdBy ?? c.actor.name, createdAt: rec?.data.createdAt ?? t.now, updatedBy: c.actor.name, updatedAt: t.now,
        ...(rec?.data.breakGlass ? { breakGlass: rec.data.breakGlass } : {}) }; // a changed connection needs an admin to sign in through it again before it is required
      await putConn(t, next);
      await t.audit(rec ? "sso.connection.changed" : "sso.connection.created", `OpenID Connect, issuer ${new URL(issuer).host}, client id ${clientId.slice(0, 60)}${secret ? "; new client secret" : ""}; test it before turning it on`, "Access");
      return { next, old: rec?.data ?? null };
    });
    if (out.old?.protocol === "saml" && out.old.saml && d.saml) await d.saml.remove(out.old.saml.providerId).catch((e) => logFailure("sso (remove SAML provider)", e));
    return ok(view(out.next, d.now(), await d.dir.admins(c.actor.tenantId, c.actor.id)));
  });
  /** SSO phase S2: creates or changes a SAML connection (not while it is on). Supabase Auth parses the metadata, so wrong metadata fails here. */
  const saveSaml = async (d: Deps, r: Req, a: Actor): Promise<Res> => {
    if (!d.saml) invalid("SAML single sign-on is not available on this deployment. Use OpenID Connect, or ask Selvara support.");
    const metadataUrl = str(r.body.metadataUrl, 1000).trim(); const metadataXml = typeof r.body.metadataXml === "string" ? r.body.metadataXml : "";
    if (metadataXml.length > SAML_XML_MAX) invalid("The metadata is larger than 256 KB. Give its metadata URL instead.");
    if (metadataUrl && metadataXml.trim()) invalid("Give the metadata URL or paste the metadata XML, not both.");
    const bad = metadataUrl ? metadataUrlBlock(metadataUrl) : metadataBlock(metadataXml); if (bad) invalid(bad);
    const input: SamlInput = metadataUrl ? { metadataUrl } : { metadataXml };
    const cur = await d.ws.tx(a, d.now(), async (t) => (await getConn(t))?.data ?? null);
    if (cur?.status === "Active") invalid("Turn single sign-on off before changing the connection.");
    let prov: SamlProvider; let retire: string | null = null; let made: string | null = null;
    const samlRefused = (e: unknown): never => invalid(e instanceof SamlError ? e.message : "Selvara could not register the identity provider. Try again.");
    try {
      if (cur?.protocol === "saml" && cur.saml) {
        try { prov = await d.saml!.update(cur.saml.providerId, input); }
        catch (e) { // another identity provider (Supabase keeps the entity id of a provider): register it anew, retire the old one once saved
          if (!(e instanceof SamlError && /entity ?id/i.test(e.message))) throw e;
          prov = await d.saml!.register(input); made = prov.providerId; retire = cur.saml.providerId;
        }
      } else { prov = await d.saml!.register(input); made = prov.providerId; }
    } catch (e) { return samlRefused(e); }
    const cert = certificatesOf(prov!.metadataXml || metadataXml)[0];
    let out: { next: SsoConnection; old: SsoConnection | null };
    try {
      out = await d.ws.tx(a, d.now(), async (t) => {
        const rec = await getConn(t); if (rec?.data.status === "Active") invalid("Turn single sign-on off before changing the connection.");
        const same = rec?.data.protocol === "saml" && rec.data.issuer === prov.idpEntityId;
        const next: SsoConnection = { id: same ? rec!.data.id : `saml-${randomBytes(6).toString("hex")}`, protocol: "saml", status: "Draft", issuer: prov.idpEntityId, clientId: "", secret: "", secretHint: "",
          saml: { providerId: prov.providerId, acsUrl: prov.acsUrl, spEntityId: prov.spEntityId, ...(metadataUrl ? { metadataUrl } : {}), certNotAfter: cert?.notAfter ?? null, certSubject: cert?.subject.slice(0, 120) ?? "" },
          createdBy: rec?.data.createdBy ?? a.name, createdAt: rec?.data.createdAt ?? t.now, updatedBy: a.name, updatedAt: t.now,
          ...(rec?.data.breakGlass ? { breakGlass: rec.data.breakGlass } : {}) };
        await putConn(t, next);
        await t.audit(rec ? "sso.connection.changed" : "sso.connection.created", `SAML, identity provider ${idpOf(next)}, metadata ${metadataUrl ? `from ${new URL(metadataUrl).host}` : "pasted"}${cert ? `; signing certificate valid until ${day(cert.notAfter)}` : "; no signing certificate found"}; test it before turning it on`, "Access");
        return { next, old: rec?.data ?? null };
      });
    } catch (e) { if (made) await d.saml!.remove(made).catch(() => undefined); throw e; } // not saved: the new registration goes
    if (retire) await d.saml!.remove(retire).catch((e) => logFailure("sso (remove SAML provider)", e));
    if (out.old?.protocol === "oidc") forgetConfig(clientOf(d, out.old));
    return ok(view(out.next, d.now(), await d.dir.admins(a.tenantId, a.id)));
  };
  /** The admin's test: returns the provider's address; the result is recorded when the browser comes back (auth/sso/callback). */
  const test = route(async (d, _r, c) => {
    await gate(d, c.actor);
    const conn = await d.ws.tx(c.actor, d.now(), async (t) => (await getConn(t))?.data ?? null); if (!conn || conn.status === "Disabled") invalid("Save the connection first.");
    try { const b = await begin(d, conn!, { tenantId: c.actor.tenantId, mode: "test", testerId: c.actor.id, tester: c.actor.name }); return { status: 200, body: { url: b.url }, cookies: [b.cookie] } satisfies Res; }
    catch (e) { return invalid(e instanceof OidcError ? e.message : "Selvara could not reach the identity provider."); }
  });
  /** Turns single sign-on on: a test passed in the last 30 days and a Verified domain are needed. Every company admin is told. */
  const activate = route(async (d, r, c) => {
    await gate(d, c.actor);
    if (!(await d.dir.domains(c.actor.tenantId, c.actor.id)).some((x) => x.status === "Verified")) invalid("Verify at least one email domain first.");
    const block = await requiredBlock(d, c.actor.tenantId, await connectionOf(d, c.actor.tenantId, r.ip)); if (block) invalid(block); // single sign-on is still set as required
    const admins = (await d.dir.members(c.actor.tenantId, c.actor.id, "Active")).filter((m) => m.role === "admin" && m.userId !== c.actor.id).map((m) => m.userId);
    const out = await d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = (await getConn(t)) ?? missing("Connection"); const cur = rec!.data;
      if (cur.status === "Active") invalid("Single sign-on is already on.");
      if (!cur.test?.ok || t.now - cur.test.at >= SSO_TEST_DAYS * 86_400_000) invalid(`Test the connection first: it needs a test that passed in the last ${SSO_TEST_DAYS} days.`);
      const next: SsoConnection = { ...cur, status: "Active", activatedBy: c.actor.name, activatedAt: t.now, updatedBy: c.actor.name, updatedAt: t.now };
      await t.update("sso-connection", KEY, next, rec!.version);
      await t.audit("sso.connection.activated", `Single sign-on turned on (${PROTOCOL[cur.protocol]}, ${idpOf(cur)}; last test passed ${day(cur.test.at)} by ${cur.test.by})`, "Access");
      for (const x of admins) await t.notify(x, `${c.actor.name} turned on single sign-on for your company. People in its verified domains can now sign in through the identity provider.`, "/ws/team/sso");
      return next;
    });
    const warn = await breakGlassAfterSave(d, { ...c.actor, ip: r.ip }); // the break-glass list, and a plan that returned while the connection was off
    await endUncoveredSessions(d, c.actor.tenantId, r.ip, c.actor.id); // when single sign-on is already required, it is in force again from now
    return ok({ ...view(out, d.now(), await d.dir.admins(c.actor.tenantId, c.actor.id)), ...warn });
  });
  /** Turns it off at once (any company admin: an emergency); every session that came through it ends. */
  const disable = route(async (d, r, c) => {
    const reason = str(r.body.reason, 300).trim(); if (reason.length < 10) invalid("Say why single sign-on is turned off (at least 10 characters).");
    const admins = (await d.dir.members(c.actor.tenantId, c.actor.id, "Active")).filter((m) => m.role === "admin" && m.userId !== c.actor.id).map((m) => m.userId);
    const out = await d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = (await getConn(t)) ?? missing("Connection"); const cur = rec!.data;
      if (cur.status !== "Active") invalid("Single sign-on is not on.");
      const next: SsoConnection = { ...cur, status: "Disabled", disabledBy: c.actor.name, disabledAt: t.now, updatedBy: c.actor.name, updatedAt: t.now };
      await t.update("sso-connection", KEY, next, rec!.version);
      await t.audit("sso.connection.disabled", `Single sign-on turned off; reason: ${reason}`, "Access");
      for (const x of admins) await t.notify(x, `${c.actor.name} turned off single sign-on for your company. Sessions that came through it ended; people sign in with their Selvara password.`, "/ws/team/sso");
      return next;
    });
    if (out.protocol === "oidc") forgetConfig(clientOf(d, out));
    const ended = await d.store.revokeSsoSessions(out.id, "Single sign-on turned off", d.now());
    await d.ws.tx(c.actor, d.now(), (t) => t.audit("sso.sessions.ended", `${ended} session(s) that came through single sign-on ended`, "Access"));
    return ok(view(out, d.now(), await d.dir.admins(c.actor.tenantId, c.actor.id)));
  });
  /** SSO phase S3: names the break-glass admins (at most two active company admins). While single sign-on is required, at least one stays. Someone who
   *  stopped being an active admin while the list was being saved comes off it again (breakGlass.ts). */
  const breakGlass = route(async (d, r, c) => {
    if (await isPaused(d, c.actor.tenantId)) { if (!(await editor(d, c.actor))) refuse(SETTINGS_WHO); } else await gate(d, c.actor); // the list is kept up to date while the plan does not include it
    const ids = Array.isArray(r.body.userIds) ? [...new Set(r.body.userIds.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 100)))] : null;
    if (!ids) invalid("Choose the break-glass admins.");
    if (ids!.length > BREAK_GLASS_MAX) invalid(`Name at most ${BREAK_GLASS_MAX} break-glass admins.`);
    const all = await d.dir.members(c.actor.tenantId, c.actor.id, "Active");
    const chosen = ids!.map((x) => all.find((m) => m.userId === x));
    if (chosen.some((m) => !m || m.role !== "admin")) invalid("A break-glass admin must be an active company admin.");
    if (!chosen.length && (await enforceOf(d, c.actor.tenantId)) !== "off") invalid("Single sign-on is required: keep at least one break-glass admin, or stop requiring it first.");
    const list = chosen.map((m) => ({ userId: m!.userId, name: m!.person }));
    const others = all.filter((m) => m.role === "admin" && m.userId !== c.actor.id).map((m) => m.userId);
    const out = await d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = (await getConn(t)) ?? missing("Connection");
      const next: SsoConnection = { ...rec!.data, breakGlass: list, updatedBy: c.actor.name, updatedAt: t.now };
      await t.update("sso-connection", KEY, next, rec!.version);
      const names = list.map((x) => x.name).join(" and ") || "nobody";
      await t.audit("sso.breakglass.changed", `Break-glass admins: ${names}`, "Access");
      for (const x of others) await t.notify(x, `${c.actor.name} named the break-glass admins for single sign-on: ${names}. They keep their password while single sign-on is required.`, "/ws/team/sso");
      return next;
    });
    const warn = await breakGlassAfterSave(d, c.actor);
    return ok({ ...view(out, d.now(), await d.dir.admins(c.actor.tenantId, c.actor.id)), ...warn });
  });
  /** SSO phase S6: removes a connection that is off (not on): the connection, its links and its break-glass list go, and a SAML provider is
   *  removed from Supabase Auth (its entity id is free again). Requiring single sign-on needs a connection, so it has nothing to require after. */
  const remove = route(async (d, r, c) => {
    await gate(d, c.actor);
    const reason = str(r.body.reason, 300).trim(); if (reason.length < 10) invalid("Say why the connection is removed (at least 10 characters).");
    const admins = (await d.dir.members(c.actor.tenantId, c.actor.id, "Active")).filter((m) => m.role === "admin" && m.userId !== c.actor.id).map((m) => m.userId);
    const gone = await d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = (await getConn(t)) ?? missing("Connection"); const cur = rec!.data;
      if (cur.status === "Active") invalid("Turn single sign-on off before removing the connection.");
      await t.update("sso-connection", KEY, { removed: t.now, removedBy: c.actor.name }, rec!.version);
      const links = (await t.find<SsoLink>("sso-link", {}, { limit: 20_000 })).filter((x) => x.data.connectionId === cur.id);
      for (const l of links) await t.remove("sso-link", l.id, l.version);
      await t.audit("sso.connection.removed", `${PROTOCOL[cur.protocol]} connection to ${idpOf(cur)} removed with ${links.length} linked account(s); reason: ${reason}`, "Access");
      for (const x of admins) await t.notify(x, `${c.actor.name} removed the single sign-on connection. People sign in with their Selvara password; a new connection needs a test before it is turned on.`, "/ws/team/sso");
      return cur;
    });
    if (gone.protocol === "saml" && gone.saml && d.saml) await d.saml.remove(gone.saml.providerId).catch((e) => logFailure("sso (remove SAML provider)", e));
    if (gone.protocol === "oidc") forgetConfig(clientOf(d, gone));
    return ok({ removed: true });
  });
  return { "POST ws/sso/connection/remove": remove, "POST ws/sso/break-glass": breakGlass, "GET ws/data/sso": data, "POST ws/sso/connection": save, "POST ws/sso/connection/test": test, "POST ws/sso/connection/activate": activate, "POST ws/sso/connection/disable": disable };
}

/* ---------------- job 23: the SAML signing certificate's expiry ---------------- */
export const CERT_NOTICE_DAYS = [30, 7] as const;
/** Job 23 (daily): a SAML connection's signing certificate expires in 30 or 7 days (or has expired): every company admin is told once per stage.
 *  The certificate is read again from the metadata Supabase holds, which it refreshes from a metadata URL itself. A company whose check
 *  stopped with an error is counted as failed (BP-011); a conflict waits for the next run. */
export async function samlCertificateExpiry(d: Deps, turns = new Turns()): Promise<JobCount> {
  let n = 0, failed = 0; const now = d.now();
  for (const tenantId of turns.of(await d.plat.schedulerTenants())) {
    try {
      const conn = await connectionOf(d, tenantId, "system"); if (conn?.protocol !== "saml" || !conn.saml || conn.status === "Disabled") continue;
      let notAfter = conn.saml.certNotAfter; let subject = conn.saml.certSubject;
      if (d.saml) { const prov = await d.saml.get(conn.saml.providerId); const c = prov ? certificatesOf(prov.metadataXml)[0] : undefined; if (c) { notAfter = c.notAfter; subject = c.subject.slice(0, 120); } }
      if (notAfter == null) continue;
      const left = Math.floor((notAfter - now) / 86_400_000);
      const changed = notAfter !== conn.saml.certNotAfter; const told = changed ? [] : conn.saml.certTold ?? [];
      const stage = CERT_NOTICE_DAYS.filter((x) => left < x && !told.includes(x)).at(-1);
      if (stage === undefined && !changed) continue;
      const admins = (await d.dir.members(tenantId, "", "Active")).filter((m) => m.role === "admin").map((m) => m.userId);
      const sent = await d.ws.tx({ ...system(tenantId, "system"), name: "System" }, now, async (t) => {
        const rec = await getConn(t); if (!rec || rec.data.id !== conn.id || !rec.data.saml) return false;
        const next: SsoConnection = { ...rec.data, saml: { ...rec.data.saml, certNotAfter: notAfter, certSubject: subject, certTold: stage === undefined ? told : [...told, ...CERT_NOTICE_DAYS.filter((x) => x >= stage)] } };
        await t.update("sso-connection", KEY, next, rec.version);
        if (stage === undefined) { await t.audit("sso.certificate.renewed", `The identity provider's signing certificate is now valid until ${day(notAfter!)}`, "Access"); return false; }
        const when = left < 0 ? `expired on ${day(notAfter!)}` : `expires on ${day(notAfter!)} (in ${left} day${left === 1 ? "" : "s"})`;
        await t.audit("sso.certificate.expiring", `The identity provider's signing certificate${subject ? ` (${subject})` : ""} ${when}`, "Access");
        for (const x of admins) await t.notify(x, `Your identity provider's SAML signing certificate ${when}. Renew it at the identity provider, then save its metadata again in Settings › Single sign-on and test the connection; single sign-on fails after the expiry.`, "/ws/team/sso");
        return true;
      });
      if (sent) n++;
    } catch (e) { if (e instanceof WsConflict) continue; failed++; logFailure("cron/tick (saml-certificate)", e); }
  }
  return { done: n, failed };
}
