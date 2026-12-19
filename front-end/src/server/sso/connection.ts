/* Server-only. SSO phase S2b: a company's single sign-on connection (OpenID Connect first; SAML follows after the Supabase spike, S0/S2) and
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
   - The company's connection, its tests and the links are workspace records (no tokens, no assertion; only a hash of the subject). */
import { createHash, randomBytes } from "node:crypto";
import { settingOf, settingsEditor, SETTINGS_WHO } from "@/lib/governance";
import { inVerifiedDomain, SSO_PLAN_REFUSED } from "@/lib/ssoDomains";
import type { Req, Res } from "../core";
import type { Deps, Profile } from "../types";
import { randomId } from "../crypto";
import { billingAccountOf, ssoEntitled } from "../entitlement";
import { sendMail } from "../mail";
import { governanceIn, invalid, missing, ok, refuse, str, wsRoute, type WsHelpers } from "../ws/common";
import type { Actor, WsTx } from "../ws/store";
import { seal, unseal } from "../ws/webhooks";
import { BREAK_GLASS_MAX, enforceOf } from "./enforce";
import { configOf, finishOf, forgetConfig, issuerBlock, OidcError, pinnedFetch, startOf, type OidcIdentity } from "./oidc";

export type SsoStatus = "Draft" | "Tested" | "Active" | "Disabled";
export interface SsoTest { at: number; by: string; byId: string; ok: boolean; email: string; name: string; mfa: boolean; detail: string }
export interface SsoConnection {
  id: string; protocol: "oidc"; status: SsoStatus; issuer: string; clientId: string; /** Sealed (ws/webhooks seal); never sent to a browser. */ secret: string; secretHint: string;
  createdBy: string; createdAt: number; updatedBy: string; updatedAt: number; test?: SsoTest; activatedBy?: string; activatedAt?: number; disabledBy?: string; disabledAt?: number;
  /** SSO phase S3: the company admins who keep their password while single sign-on is required (at most two). */
  breakGlass?: { userId: string; name: string }[];
  /** SSO phase S3: the first company admin who signed in to Selvara through this connection (required before enforcement). */
  adminSignIn?: { at: number; by: string; byId: string };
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
const clientOf = (d: Deps, c: SsoConnection) => ({ issuer: c.issuer, clientId: c.clientId, clientSecret: unseal(d.secret, c.secret) });
const system = (tenantId: string, ip: string): Actor => ({ id: "", name: "Single sign-on", role: "system", tenantId, ip });
const getConn = async (t: WsTx) => (await t.get<SsoConnection>("sso-connection", KEY)) ?? null;
export async function connectionOf(d: Deps, tenantId: string, ip: string): Promise<SsoConnection | null> {
  return d.ws.tx(system(tenantId, ip), d.now(), async (t) => (await getConn(t))?.data ?? null);
}
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/* ---------------- the start and the return of a sign-in (or a test) ---------------- */
interface Pending { tenantId: string; connectionId: string; state: string; nonce: string; verifier: string; binding: string; mode: "signin" | "test"; testerId?: string; tester?: string; email?: string; at: number }
const cookieOf = (v: string, maxAge: number) => `${SSO_COOKIE}=${v}; Path=/api/auth/sso; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
/** Starts a sign-in (or an admin's test): the provider's address for the browser, and the cookie that binds the state to this browser. */
export async function begin(d: Deps, c: SsoConnection, p: { tenantId: string; mode: "signin" | "test"; testerId?: string; tester?: string; email?: string }): Promise<{ url: string; cookie: string }> {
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

/** Why this identity may not sign in to this company (null: it may), before the person is looked up. */
export async function identityBlock(d: Deps, tenantId: string, id: OidcIdentity): Promise<string | null> {
  if (!id.subject) return "The identity provider sent no subject.";
  if (!id.email) return "The identity provider sent no email address. Ask your admin to release the email claim to Selvara.";
  if (id.emailVerified === false) return "The identity provider says this email address is not verified.";
  if (!inVerifiedDomain(id.email, await d.dir.domains(tenantId, ""))) return "This email address is not in one of the company's verified domains.";
  return null;
}

/** The person this identity signs in as: the linked one, or (first time) the active member with this email, who is then linked and emailed. */
export async function personOf(d: Deps, r: Req, conn: SsoConnection, tenantId: string, id: OidcIdentity): Promise<{ userId: string } | { error: string }> {
  const ms = await d.dir.members(tenantId, "", "Active"); const company = (await d.dir.joinPolicy(tenantId)).company;
  const key = linkId(conn.id, id.subject);
  const link = await d.ws.tx(system(tenantId, r.ip), d.now(), async (t) => (await t.get<SsoLink>("sso-link", key))?.data ?? null);
  if (link) return ms.some((m) => m.userId === link.userId) ? { userId: link.userId } : { error: `You are not an active member of ${company} now. Ask a company admin.` };
  let p = await d.store.profileByEmail(id.email);
  if (p && (await d.dir.platformRole(p.id))) return { error: "Selvara staff accounts do not sign in through a company's single sign-on." };
  const m = p && p.status === "Active" ? ms.find((x) => x.userId === p!.id) : undefined;
  let how: SsoLink["how"] = "email";
  if (!p || !m) {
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
    if (was && was.status !== "Active") return { error: `A company admin of ${company} removed or suspended your membership. Ask them to add you again.` };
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
const view = (c: SsoConnection | null, now: number) => c ? {
  id: c.id, protocol: c.protocol, status: c.status, issuer: c.issuer, clientId: c.clientId, secretHint: c.secretHint, updatedBy: c.updatedBy, updatedAt: c.updatedAt,
  test: c.test ? { at: c.test.at, by: c.test.by, ok: c.test.ok, email: c.test.email, name: c.test.name, mfa: c.test.mfa, detail: c.test.detail, fresh: now - c.test.at < SSO_TEST_DAYS * 86_400_000 } : null,
  activatedBy: c.activatedBy ?? null, activatedAt: c.activatedAt ?? null, disabledBy: c.disabledBy ?? null, disabledAt: c.disabledAt ?? null,
  breakGlass: c.breakGlass ?? [], adminSignIn: c.adminSignIn ? { at: c.adminSignIn.at, by: c.adminSignIn.by } : null,
} : null;

export function ssoAdminRoutes(h: WsHelpers) {
  const route = (fn: Parameters<typeof wsRoute>[2]) => wsRoute(h, "team", async (d, r, c) => { refuse(c.actor.role === "admin" ? null : "Only a company admin manages single sign-on."); return fn(d, r, c); });
  const editor = async (d: Deps, a: Actor) => {
    const { company: gov } = await d.dir.governanceOf(a.tenantId, a.id); const owner = (await d.dir.designations(a.tenantId, a.id)).owner;
    return settingsEditor({ isAdmin: true, isOwner: owner === a.id, delegated: gov.delegates.includes(a.id) });
  };
  const gate = async (d: Deps, a: Actor) => { if (!ssoEntitled(await billingAccountOf(d, { tenantId: a.tenantId, id: a.id }))) refuse(SSO_PLAN_REFUSED); if (!(await editor(d, a))) refuse(SETTINGS_WHO); };

  const data = route(async (d, _r, c) => {
    const entitled = ssoEntitled(await billingAccountOf(d, { tenantId: c.actor.tenantId, id: c.actor.id })); const canEdit = entitled && (await editor(d, c.actor));
    const gov = await governanceIn(d, { tenantId: c.actor.tenantId, id: "" });
    const verified = (await d.dir.domains(c.actor.tenantId, c.actor.id)).filter((x) => x.status === "Verified").length;
    const conn = await d.ws.tx(c.actor, d.now(), async (t) => (await getConn(t))?.data ?? null);
    const admins = (await d.dir.members(c.actor.tenantId, c.actor.id, "Active")).filter((m) => m.role === "admin").map((m) => ({ id: m.userId, name: m.person }));
    return ok({ entitled, canEdit, redirectUri: redirectUri(d), verifiedDomains: verified, mfa: settingOf<string>(gov, "sso.mfa"), enforce: settingOf<string>(gov, "sso.enforce"), jit: settingOf<string>(gov, "sso.jit"),
      testDays: SSO_TEST_DAYS, breakGlassMax: BREAK_GLASS_MAX, admins, connection: view(conn, d.now()) });
  });
  /** Creates or changes the connection (not while it is on). The provider's discovery document is read first, so a wrong issuer fails here. */
  const save = route(async (d, r, c) => {
    await gate(d, c.actor);
    const issuer = str(r.body.issuer, 400).trim().replace(/\/+$/, ""); const clientId = str(r.body.clientId, 200).trim(); const secret = str(r.body.clientSecret, 500).trim();
    const bad = issuerBlock(issuer); if (bad) invalid(bad);
    if (!clientId) invalid("Enter the client id the identity provider gave Selvara.");
    const cur = await d.ws.tx(c.actor, d.now(), async (t) => (await getConn(t))?.data ?? null);
    if (cur?.status === "Active") invalid("Turn single sign-on off before changing the connection.");
    if (!secret && !cur) invalid("Enter the client secret.");
    const plain = secret || unseal(d.secret, cur!.secret);
    try { await configOf({ issuer, clientId, clientSecret: plain }, net(d), d.now()); } catch (e) { invalid(e instanceof OidcError ? e.message : "Selvara could not read the identity provider's discovery document."); }
    if (cur) forgetConfig(clientOf(d, cur));
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = await getConn(t); if (rec?.data.status === "Active") invalid("Turn single sign-on off before changing the connection.");
      const next: SsoConnection = { id: rec?.data.id ?? `oidc-${randomBytes(6).toString("hex")}`, protocol: "oidc", status: "Draft", issuer, clientId, secret: seal(d.secret, plain), secretHint: `…${plain.slice(-4)}`,
        createdBy: rec?.data.createdBy ?? c.actor.name, createdAt: rec?.data.createdAt ?? t.now, updatedBy: c.actor.name, updatedAt: t.now,
        ...(rec?.data.breakGlass ? { breakGlass: rec.data.breakGlass } : {}) }; // a changed connection needs an admin to sign in through it again before it is required
      if (rec) await t.update("sso-connection", KEY, next, rec.version); else await t.insert("sso-connection", KEY, next);
      await t.audit(rec ? "sso.connection.changed" : "sso.connection.created", `OpenID Connect, issuer ${new URL(issuer).host}, client id ${clientId.slice(0, 60)}${secret ? "; new client secret" : ""}; test it before turning it on`, "Access");
      return ok(view(next, t.now));
    });
  });
  /** The admin's test: returns the provider's address; the result is recorded when the browser comes back (auth/sso/callback). */
  const test = route(async (d, _r, c) => {
    await gate(d, c.actor);
    const conn = await d.ws.tx(c.actor, d.now(), async (t) => (await getConn(t))?.data ?? null); if (!conn || conn.status === "Disabled") invalid("Save the connection first.");
    try { const b = await begin(d, conn!, { tenantId: c.actor.tenantId, mode: "test", testerId: c.actor.id, tester: c.actor.name }); return { status: 200, body: { url: b.url }, cookies: [b.cookie] } satisfies Res; }
    catch (e) { return invalid(e instanceof OidcError ? e.message : "Selvara could not reach the identity provider."); }
  });
  /** Turns single sign-on on: a test passed in the last 30 days and a Verified domain are needed. Every company admin is told. */
  const activate = route(async (d, _r, c) => {
    await gate(d, c.actor);
    if (!(await d.dir.domains(c.actor.tenantId, c.actor.id)).some((x) => x.status === "Verified")) invalid("Verify at least one email domain first.");
    const admins = (await d.dir.members(c.actor.tenantId, c.actor.id, "Active")).filter((m) => m.role === "admin" && m.userId !== c.actor.id).map((m) => m.userId);
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = (await getConn(t)) ?? missing("Connection"); const cur = rec!.data;
      if (cur.status === "Active") invalid("Single sign-on is already on.");
      if (!cur.test?.ok || t.now - cur.test.at >= SSO_TEST_DAYS * 86_400_000) invalid(`Test the connection first: it needs a test that passed in the last ${SSO_TEST_DAYS} days.`);
      const next: SsoConnection = { ...cur, status: "Active", activatedBy: c.actor.name, activatedAt: t.now, updatedBy: c.actor.name, updatedAt: t.now };
      await t.update("sso-connection", KEY, next, rec!.version);
      await t.audit("sso.connection.activated", `Single sign-on turned on (issuer ${new URL(cur.issuer).host}; last test passed ${day(cur.test.at)} by ${cur.test.by})`, "Access");
      for (const x of admins) await t.notify(x, `${c.actor.name} turned on single sign-on for your company. People in its verified domains can now sign in through the identity provider.`);
      return ok(view(next, t.now));
    });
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
      for (const x of admins) await t.notify(x, `${c.actor.name} turned off single sign-on for your company. Sessions that came through it ended; people sign in with their Selvara password.`);
      return next;
    });
    forgetConfig(clientOf(d, out));
    const ended = await d.store.revokeSsoSessions(out.id, "Single sign-on turned off", d.now());
    await d.ws.tx(c.actor, d.now(), (t) => t.audit("sso.sessions.ended", `${ended} session(s) that came through single sign-on ended`, "Access"));
    return ok(view(out, d.now()));
  });
  /** SSO phase S3: names the break-glass admins (at most two active company admins). While single sign-on is required, at least one stays. */
  const breakGlass = route(async (d, r, c) => {
    await gate(d, c.actor);
    const ids = Array.isArray(r.body.userIds) ? [...new Set(r.body.userIds.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 100)))] : null;
    if (!ids) invalid("Choose the break-glass admins.");
    if (ids!.length > BREAK_GLASS_MAX) invalid(`Name at most ${BREAK_GLASS_MAX} break-glass admins.`);
    const all = await d.dir.members(c.actor.tenantId, c.actor.id, "Active");
    const chosen = ids!.map((x) => all.find((m) => m.userId === x));
    if (chosen.some((m) => !m || m.role !== "admin")) invalid("A break-glass admin must be an active company admin.");
    if (!chosen.length && (await enforceOf(d, c.actor.tenantId)) !== "off") invalid("Single sign-on is required: keep at least one break-glass admin, or stop requiring it first.");
    const list = chosen.map((m) => ({ userId: m!.userId, name: m!.person }));
    const others = all.filter((m) => m.role === "admin" && m.userId !== c.actor.id).map((m) => m.userId);
    return d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = (await getConn(t)) ?? missing("Connection");
      const next: SsoConnection = { ...rec!.data, breakGlass: list, updatedBy: c.actor.name, updatedAt: t.now };
      await t.update("sso-connection", KEY, next, rec!.version);
      const names = list.map((x) => x.name).join(" and ") || "nobody";
      await t.audit("sso.breakglass.changed", `Break-glass admins: ${names}`, "Access");
      for (const x of others) await t.notify(x, `${c.actor.name} named the break-glass admins for single sign-on: ${names}. They keep their password while single sign-on is required.`);
      return ok(view(next, t.now));
    });
  });
  return { "POST ws/sso/break-glass": breakGlass, "GET ws/data/sso": data, "POST ws/sso/connection": save, "POST ws/sso/connection/test": test, "POST ws/sso/connection/activate": activate, "POST ws/sso/connection/disable": disable };
}
