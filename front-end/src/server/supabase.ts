/* Server-only. Supabase Auth and Postgres behind the AuthProvider and Store interfaces. Two clients: the public (anon) key for password sign-in,
   TOTP and reset emails as the user; the service key for admin actions and the tables. The service key never reaches the browser: this file is
   imported only by pages/api. Schema: supabase/migrations/0001_selvara_auth.sql to 0005_team_changes.sql. */
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { logSignInRefused, passwordRefusal, upstream } from "./errors";
import type { AuthProvider, NoticeRow, PasskeyRow, Profile, RecoveryRow, SessionRow, Store, AuditRow } from "./types";

const OPTS = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
export interface SupabaseEnv { url: string; anonKey: string; serviceKey: string }
type T = { access: string; refresh: string };
/** Supabase needs a unique name per factor: the person's label plus a short suffix, which the account page leaves out. */
const friendly = (label: string) => `${label.slice(0, 40)} · ${Date.now().toString(36)}`;
const labelOf = (name: string | undefined) => (name || "Authenticator app").replace(/ · [a-z0-9]+$/, "");

export class SupabaseAuth implements AuthProvider {
  constructor(private env: SupabaseEnv) {}
  private anon() { return createClient(this.env.url, this.env.anonKey, OPTS); }
  private service() { return createClient(this.env.url, this.env.serviceKey, OPTS); }
  private async as(t: T): Promise<SupabaseClient> { const c = this.anon(); const { error } = await c.auth.setSession({ access_token: t.access, refresh_token: t.refresh }); if (error) throw upstream("auth.session", error); return c; }
  async signInWithPassword(email: string, password: string) {
    const { data, error } = await this.anon().auth.signInWithPassword({ email, password });
    if (error || !data.session || !data.user) { logSignInRefused("auth-refused", error); return null; }
    return { userId: data.user.id, access: data.session.access_token, refresh: data.session.refresh_token };
  }
  /** A one-time sign-in link made by the admin API (never emailed) and redeemed at once by the server: the only Supabase way to open a session
   *  for a person without their password. Called only after the identity provider's token was checked (server/sso.ts). */
  async sessionFor(userId: string) {
    const svc = this.service();
    const { data: u, error: e1 } = await svc.auth.admin.getUserById(userId); if (e1 || !u.user?.email) return null;
    const { data: link, error: e2 } = await svc.auth.admin.generateLink({ type: "magiclink", email: u.user.email }); if (e2 || !link.properties?.hashed_token) { logSignInRefused("sso-link-refused", e2); return null; }
    const { data, error } = await this.anon().auth.verifyOtp({ token_hash: link.properties.hashed_token, type: "magiclink" });
    if (error || !data.session) { logSignInRefused("sso-session-refused", error); return null; }
    return { access: data.session.access_token, refresh: data.session.refresh_token };
  }
  async verifiedTotpFactor(t: T) { const { data } = await (await this.as(t)).auth.mfa.listFactors(); return data?.totp?.find((f) => f.status === "verified")?.id ?? null; }
  async enrollTotp(t: T, label: string) {
    const c = await this.as(t);
    const { data: list } = await c.auth.mfa.listFactors();
    for (const f of list?.all ?? []) if (f.status !== "verified") await c.auth.mfa.unenroll({ factorId: f.id }); // a half-finished set-up
    const { data, error } = await c.auth.mfa.enroll({ factorType: "totp", friendlyName: friendly(label) });
    if (error || !data || data.type !== "totp") throw upstream("auth.totp-enroll", error);
    return { factorId: data.id, secret: data.totp.secret, uri: data.totp.uri };
  }
  async verifyTotp(t: T, factorId: string, code: string) { const { error } = await (await this.as(t)).auth.mfa.challengeAndVerify({ factorId, code }); return !error; }
  async signOut(t: T) { try { await (await this.as(t)).auth.signOut({ scope: "local" }); } catch { /* already gone */ } }
  async createUser(email: string, password: string, person: string) {
    const { data, error } = await this.service().auth.admin.createUser({ email, password, email_confirm: false, user_metadata: { name: person } });
    if (error || !data.user) throw passwordRefusal(error) ?? upstream("auth.create-user", error); return data.user.id; // GAP-075: a refused password is the person's to fix
  }
  async mfaEnrolled(userId: string) {
    const { data, error } = await this.service().auth.admin.mfa.listFactors({ userId }); if (error) throw upstream("auth.mfa-list", error);
    return (data?.factors ?? []).some((f) => f.status === "verified");
  }
  async setBanned(userId: string, banned: boolean) {
    const { error } = await this.service().auth.admin.updateUserById(userId, { ban_duration: banned ? "876000h" : "none" }); if (error) throw upstream("auth.ban", error);
  }
  async scrubUser(userId: string, placeholderEmail: string) {
    await this.resetMfa(userId);
    const password = randomBytes(32).toString("base64url");
    const { error } = await this.service().auth.admin.updateUserById(userId, { email: placeholderEmail, email_confirm: true, password, user_metadata: {}, ban_duration: "876000h" });
    if (error) throw upstream("auth.scrub", error);
  }
  async resetMfa(userId: string) {
    const { data, error } = await this.service().auth.admin.mfa.listFactors({ userId }); if (error) throw upstream("auth.mfa-list", error);
    for (const f of data?.factors ?? []) { const r = await this.service().auth.admin.mfa.deleteFactor({ id: f.id, userId }); if (r.error) throw upstream("auth.mfa-delete", r.error); }
  }
  async listTotp(userId: string) {
    const { data, error } = await this.service().auth.admin.mfa.listFactors({ userId }); if (error) throw upstream("auth.mfa-list", error);
    return (data?.factors ?? []).filter((f) => f.factor_type === "totp" && f.status === "verified")
      .map((f) => ({ id: f.id, label: labelOf(f.friendly_name), createdAt: Date.parse(f.created_at) || 0 })).sort((a, b) => a.createdAt - b.createdAt);
  }
  async removeTotp(userId: string, factorId: string) { const r = await this.service().auth.admin.mfa.deleteFactor({ id: factorId, userId }); if (r.error) throw upstream("auth.mfa-delete", r.error); }
  private async tryCode(c: SupabaseClient, code: string, only?: string[]) {
    const { data } = await c.auth.mfa.listFactors();
    for (const f of data?.totp ?? []) if (f.status === "verified" && (!only || only.includes(f.id))) { const { error } = await c.auth.mfa.challengeAndVerify({ factorId: f.id, code }); if (!error) return f.id; }
    return null;
  }
  async verifyAnyTotp(t: T, code: string, only?: string[]) { return this.tryCode(await this.as(t), code, only); }
  async enrollTotpStepUp(t: T, code: string, label: string) {
    const c = await this.as(t); if (!(await this.tryCode(c, code))) return null; // the session is now at the two-step level
    const { data: list } = await c.auth.mfa.listFactors();
    for (const f of list?.all ?? []) if (f.status !== "verified") await c.auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await c.auth.mfa.enroll({ factorType: "totp", friendlyName: friendly(label) });
    if (error || !data || data.type !== "totp") throw upstream("auth.totp-enroll", error);
    const { data: ses } = await c.auth.getSession(); if (!ses.session) throw upstream("auth.session", null);
    return { factorId: data.id, secret: data.totp.secret, uri: data.totp.uri, access: ses.session.access_token, refresh: ses.session.refresh_token };
  }
  async confirmUser(id: string) { const { error } = await this.service().auth.admin.updateUserById(id, { email_confirm: true }); if (error) throw upstream("auth.confirm-user", error); }
  async setPassword(id: string, password: string) { const { error } = await this.service().auth.admin.updateUserById(id, { password }); if (error) throw passwordRefusal(error) ?? upstream("auth.set-password", error); }
  async sendResetEmail(email: string, redirectTo: string) { await this.anon().auth.resetPasswordForEmail(email, { redirectTo }); }
  async userOfRecovery(t: T) {
    const { data, error } = await this.anon().auth.getUser(t.access); if (error || !data.user) return null;
    try { // only a session opened from a reset link counts (amr "recovery")
      const claims = JSON.parse(Buffer.from(t.access.split(".")[1], "base64url").toString()) as { amr?: { method: string }[] };
      return claims.amr?.some((m) => m.method === "recovery") ? data.user.id : null;
    } catch { return null; }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Notice ids are short random letters, digits, "-" and "_" (core.ts, ws/store.ts). */
const NOTICE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const P = (r: Record<string, unknown>): Profile => ({ id: String(r.id), email: String(r.email), person: String(r.person), status: r.status as Profile["status"], requestedAt: Number(r.requested_ms), decidedBy: (r.decided_by as string) ?? undefined, reason: (r.reason as string) ?? undefined });
const S = (r: Record<string, unknown>): SessionRow => ({ idHash: String(r.id_hash), userId: String(r.user_id), device: String(r.device), ip: String(r.ip), createdAt: Number(r.created_ms), lastSeen: Number(r.last_seen_ms), expiresAt: Number(r.expires_ms), revokedAt: r.revoked_ms == null ? undefined : Number(r.revoked_ms), revokedWhy: (r.revoked_why as string) ?? undefined, tenantId: (r.tenant_id as string | null) ?? null, authMethod: (r.auth_method as SessionRow["authMethod"]) ?? null, ssoConnection: (r.sso_connection as string | null) ?? null });
const snake = (o: Record<string, unknown>, map: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([k, v]) => k in map && v !== undefined).map(([k, v]) => [map[k], v]));
const PMAP = { id: "id", email: "email", person: "person", status: "status", requestedAt: "requested_ms", decidedBy: "decided_by", reason: "reason" };
const SMAP = { idHash: "id_hash", userId: "user_id", device: "device", ip: "ip", createdAt: "created_ms", lastSeen: "last_seen_ms", expiresAt: "expires_ms", revokedAt: "revoked_ms", revokedWhy: "revoked_why", tenantId: "tenant_id", authMethod: "auth_method", ssoConnection: "sso_connection" };
/** Unwraps a database result; a failure carries the table and Supabase's code and status (see errors.ts). */
const check = <X,>(r: { data: X; error: unknown; status?: number }, table = "?"): X => { if (r.error) throw upstream(`db.${table}`, r.error, r.status); return r.data; };

const noticeRow = (n: NoticeRow) => ({ id: n.id, user_id: n.userId, at_ms: n.at, text: n.text, ...(n.tenantId ? { tenant_id: n.tenantId } : {}), ...(n.link ? { link: n.link } : {}) });
export class SupabaseStore implements Store {
  private db: SupabaseClient;
  constructor(env: SupabaseEnv, private now: () => number = Date.now) { this.db = createClient(env.url, env.serviceKey, OPTS); }
  async profileByEmail(e: string) { const d = check(await this.db.from("profiles").select("*").eq("email", e).maybeSingle(), "profiles"); return d ? P(d) : null; }
  async profileById(id: string) { const d = check(await this.db.from("profiles").select("*").eq("id", id).maybeSingle(), "profiles"); return d ? P(d) : null; }
  async insertProfile(p: Profile) { check(await this.db.from("profiles").insert(snake(p as unknown as Record<string, unknown>, PMAP)), "profiles"); }
  async updateProfile(id: string, patch: Partial<Profile>) { check(await this.db.from("profiles").update(snake(patch as Record<string, unknown>, PMAP)).eq("id", id), "profiles"); }
  async pendingProfiles() { return (check(await this.db.from("profiles").select("*").eq("status", "Pending").order("requested_ms"), "profiles") ?? []).map(P); }
  async kvGet<X>(ns: string, key: string) { const d = check(await this.db.from("kv").select("value, expires_ms").eq("ns", ns).eq("key", key).maybeSingle(), "kv"); if (!d || (d.expires_ms && Number(d.expires_ms) <= this.now())) return null; return d.value as X; }
  async kvSet(ns: string, key: string, value: unknown, ttl?: number) { check(await this.db.from("kv").upsert({ ns, key, value, expires_ms: ttl ? this.now() + ttl : null }), "kv"); }
  async kvDel(ns: string, key: string) { check(await this.db.from("kv").delete().eq("ns", ns).eq("key", key), "kv"); }
  /** One delete that returns the row it removed: of two requests at once, only one gets the value (single use). */
  async kvTake<X>(ns: string, key: string) {
    const d = check(await this.db.from("kv").delete().eq("ns", ns).eq("key", key).select("value, expires_ms"), "kv") as { value: unknown; expires_ms: unknown }[] | null;
    const row = d?.[0]; if (!row || (row.expires_ms && Number(row.expires_ms) <= this.now())) return null; return row.value as X;
  }
  async hit(ns: string, key: string, windowMs: number) { return Number(check(await this.db.rpc("rate_hit", { p_ns: ns, p_key: key, p_window_ms: windowMs, p_now: this.now() }), "rate_hit")); }
  async insertSession(s: SessionRow) { check(await this.db.from("sessions").insert(snake(s as unknown as Record<string, unknown>, SMAP)), "sessions"); }
  async sessionByHash(h: string) { const d = check(await this.db.from("sessions").select("*").eq("id_hash", h).maybeSingle(), "sessions"); return d ? S(d) : null; }
  async updateSession(h: string, patch: Partial<SessionRow>) { check(await this.db.from("sessions").update(snake(patch as Record<string, unknown>, SMAP)).eq("id_hash", h), "sessions"); }
  async sessionsOf(u: string) { return (check(await this.db.from("sessions").select("*").eq("user_id", u).order("last_seen_ms", { ascending: false }).limit(50), "sessions") ?? []).map(S); }
  async deviceHistory(u: string, device: string) {
    const rows = check(await this.db.from("sessions").select("id_hash").eq("user_id", u).limit(1), "sessions") as unknown[] | null; if (!rows?.length) return { any: false, seen: false };
    return { any: true, seen: !!(check(await this.db.from("sessions").select("id_hash").eq("user_id", u).eq("device", device).limit(1), "sessions") as unknown[] | null)?.length };
  }
  async revokeSsoSessions(connection: string, why: string, at: number) {
    return (check(await this.db.from("sessions").update({ revoked_ms: at, revoked_why: why }).eq("sso_connection", connection).is("revoked_ms", null).select("id_hash"), "sessions") ?? []).length;
  }
  async insertNotice(n: NoticeRow) { check(await this.db.from("notices").insert(noticeRow(n)), "notices"); }
  async insertNotices(ns: readonly NoticeRow[]) { if (ns.length) check(await this.db.from("notices").insert(ns.map((n) => ({ tenant_id: null, link: null, ...noticeRow(n) }))), "notices"); } // the same columns in every row
  /* Phase 4a (0027): the feed. The company comes from the session (a uuid, checked again before it is put in a filter); a notice id from the
     request only ever matches the person's own rows. */
  private scopeFilter(tenantId: string | null): string | null {
    if (tenantId === null) return null;
    if (!UUID_RE.test(tenantId)) throw upstream("db.notices", { code: "BAD_CONTEXT", message: "tenant is not a uuid" });
    return `tenant_id.is.null,tenant_id.eq.${tenantId}`;
  }
  async noticeFeed(u: string, tenantId: string | null, before: { at: number; id: string } | null, limit: number) {
    if (before && (!Number.isSafeInteger(before.at) || !NOTICE_ID.test(before.id))) return [];
    const f = this.scopeFilter(tenantId);
    let q = this.db.from("notices").select("id, at_ms, text, tenant_id, link, read_ms").eq("user_id", u);
    q = f ? q.or(f) : q.is("tenant_id", null);
    if (before) q = q.or(`at_ms.lt.${before.at},and(at_ms.eq.${before.at},id.lt.${before.id})`);
    const rows = check(await q.order("at_ms", { ascending: false }).order("id", { ascending: false }).limit(limit), "notices") ?? [];
    return rows.map((r) => ({ id: String(r.id), userId: u, at: Number(r.at_ms), text: String(r.text), tenantId: (r.tenant_id as string | null) ?? null, link: (r.link as string | null) ?? null, readAt: r.read_ms == null ? null : Number(r.read_ms) }));
  }
  async noticeUnread(u: string, tenantId: string | null) {
    const f = this.scopeFilter(tenantId);
    const q = this.db.from("notices").select("id", { count: "exact", head: true }).eq("user_id", u).is("read_ms", null);
    const r = await (f ? q.or(f) : q.is("tenant_id", null));
    check(r, "notices"); return Number(r.count ?? 0);
  }
  async markNoticesRead(u: string, tenantId: string | null, ids: string[] | "all", at: number) {
    if (ids !== "all" && (!ids.length || ids.some((x) => !NOTICE_ID.test(x)))) return 0;
    const f = this.scopeFilter(tenantId);
    let q = this.db.from("notices").update({ read_ms: at }).eq("user_id", u).is("read_ms", null);
    q = f ? q.or(f) : q.is("tenant_id", null);
    if (ids !== "all") q = q.in("id", ids);
    return (check(await q.select("id"), "notices") ?? []).length;
  }
  async noticesOf(u: string, limit: number) { return (check(await this.db.from("notices").select("*").eq("user_id", u).order("at_ms", { ascending: false }).limit(limit), "notices") ?? []).map((r) => ({ id: String(r.id), userId: u, at: Number(r.at_ms), text: String(r.text) })); }
  async audit(a: AuditRow) { check(await this.db.from("audit_log").insert({ at_ms: a.at, actor: a.actor, action: a.action, target: a.target, cat: a.cat, space: a.space, ip: a.ip, tenant_id: a.tenantId ?? null, actor_id: a.actorId ?? null }), "audit_log"); }
  async passkeysOf(u: string) { return (check(await this.db.from("passkeys").select("*").eq("user_id", u), "passkeys") ?? []).map((r) => ({ id: String(r.id), userId: u, publicKey: String(r.public_key), signCount: Number(r.sign_count), createdAt: Number(r.created_ms), label: String(r.label) })); }
  async insertPasskey(p: PasskeyRow) { check(await this.db.from("passkeys").insert({ id: p.id, user_id: p.userId, public_key: p.publicKey, sign_count: p.signCount, created_ms: p.createdAt, label: p.label }), "passkeys"); }
  async updatePasskey(id: string, patch: Partial<PasskeyRow>) { if (patch.signCount !== undefined) check(await this.db.from("passkeys").update({ sign_count: patch.signCount }).eq("id", id), "passkeys"); }
  async deletePasskey(id: string) { check(await this.db.from("passkeys").delete().eq("id", id), "passkeys"); }
  async recoveryOf(u: string) { return (check(await this.db.from("recovery_codes").select("*").eq("user_id", u), "recovery_codes") ?? []).map((r) => ({ userId: u, salt: String(r.salt), hash: String(r.hash), usedAt: r.used_ms == null ? undefined : Number(r.used_ms) })); }
  async replaceRecovery(u: string, rows: RecoveryRow[]) { check(await this.db.from("recovery_codes").delete().eq("user_id", u), "recovery_codes"); check(await this.db.from("recovery_codes").insert(rows.map((r) => ({ user_id: u, salt: r.salt, hash: r.hash }))), "recovery_codes"); }
  async markRecoveryUsed(u: string, hash: string) { const d = check(await this.db.from("recovery_codes").update({ used_ms: this.now() }).eq("user_id", u).eq("hash", hash).is("used_ms", null).select("hash"), "recovery_codes"); return (d ?? []).length === 1; }
}
