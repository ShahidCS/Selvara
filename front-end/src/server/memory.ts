/* Server-only. In-memory stand-ins for Supabase Auth and Postgres, used by the server tests (and usable for local development without a project).
   They behave like the real services where the handlers depend on it: unconfirmed users cannot sign in, TOTP is verified with a used-step check,
   and recovery sessions come from a reset email. */
import { newSecret, otpauthUri, verifyTotp } from "@/lib/totp";
import { createHash } from "node:crypto";
import { anchorCheck, headCheck, type ChainCheck, type ExpectedHead } from "@/lib/auditHead";
import { randomId, sha256Hex } from "./crypto";
import { chainFree } from "./connGuard";
import { PasswordRefused } from "./errors";
import type { ApprovalRow } from "./directory";
import type { AuthProvider, NoticeRow, PasskeyRow, Profile, RecoveryRow, SessionRow, Store, AuditRow } from "./types";
import { identityOfUser, SamlError, spOf, type SamlBroker } from "./sso/saml";

const ZERO = "0".repeat(64);
/** The stand-in's chain hash (SHA-256 over the entry's fields and the previous hash; the database's own formula is in migrations 0003, 0014
 *  and 0024). Like chain version 3, it covers the structured fields (record, on behalf of, changes). */
const sealOf = (scope: string, n: number, prev: string, a: AuditRow) =>
  createHash("sha256").update(JSON.stringify([scope, n, prev, a.at, a.actorId ?? "", a.actor, a.action, a.target, a.cat, a.space, a.ip,
    a.recordKind ?? "", a.recordId ?? "", a.onBehalfOf ?? "", a.changes ?? null])).digest("hex");
const scopeOf = (a: AuditRow) => a.tenantId ?? "platform";

type MFactor = { id: string; secret: string; verified: boolean; lastStep: number; label: string; createdAt: number };
interface MUser { id: string; email: string; salt: string; hash: string; confirmed: boolean; factors: MFactor[]; banned?: boolean; name?: string }
export class MemoryAuth implements AuthProvider {
  constructor(private now: () => number = Date.now) {}
  /** GAP-075: Supabase Auth's password checks when a password is set, as the real service runs them: longer than 72 bytes is refused (bcrypt), and
   *  with leaked-password protection on, a password in breach data is refused as "pwned". Tests put the breached passwords here. */
  breached = new Set<string>();
  private passwordCheck(password: string) {
    if (new TextEncoder().encode(password).length > 72) throw new Error("Password cannot be longer than 72 characters"); // as Supabase Auth
    if (this.breached.has(password)) throw new PasswordRefused(["pwned"]);
  }
  users = new Map<string, MUser>(); tokens = new Map<string, { userId: string; recovery: boolean; aal2?: boolean }>(); outbox: { email: string; token: string }[] = [];
  private byEmail(e: string) { return [...this.users.values()].find((u) => u.email === e); }
  private tok(userId: string, recovery = false) { const access = randomId(16), refresh = randomId(16); this.tokens.set(access, { userId, recovery }); return { access, refresh }; }
  private user(t: { access: string }) { const x = this.tokens.get(t.access); return x ? this.users.get(x.userId) : undefined; }
  async signInWithPassword(email: string, password: string) {
    const u = this.byEmail(email); if (!u || !u.confirmed || u.banned || (await sha256Hex(u.salt + password)) !== u.hash) return null;
    return { userId: u.id, ...this.tok(u.id) };
  }
  async sessionFor(userId: string) { const u = this.users.get(userId); return !u || !u.confirmed || u.banned ? null : this.tok(u.id); }
  async verifiedTotpFactor(t: { access: string }) { return this.user(t)?.factors.find((f) => f.verified)?.id ?? null; }
  /** As Supabase: a half-finished set-up is replaced, and a person with a confirmed app needs a two-step session to add another. */
  async enrollTotp(t: { access: string }, label: string) {
    const u = this.user(t); if (!u) throw new Error("no session");
    if (u.factors.some((f) => f.verified) && !this.tokens.get(t.access)?.aal2) throw new Error("aal2 required");
    u.factors = u.factors.filter((f) => f.verified); const secret = newSecret();
    const f: MFactor = { id: randomId(8), secret, verified: false, lastStep: -1, label, createdAt: this.now() }; u.factors.push(f);
    return { factorId: f.id, secret, uri: otpauthUri(secret, u.email) };
  }
  async verifyTotp(t: { access: string }, factorId: string, code: string) {
    const u = this.user(t); const f = u?.factors.find((x) => x.id === factorId); if (!f) return false;
    const step = await verifyTotp(f.secret, code, f.lastStep, this.now()); if (step === null) return false;
    f.lastStep = step; f.verified = true; const x = this.tokens.get(t.access); if (x) x.aal2 = true; return true;
  }
  async verifyAnyTotp(t: { access: string }, code: string, only?: string[]) {
    const u = this.user(t); if (!u) return null;
    for (const f of u.factors.filter((x) => x.verified && (!only || only.includes(x.id)))) if (await this.verifyTotp(t, f.id, code)) return f.id;
    return null;
  }
  async enrollTotpStepUp(t: { access: string; refresh: string }, code: string, label: string) {
    if (!(await this.verifyAnyTotp(t, code))) return null;
    return { ...(await this.enrollTotp(t, label)), access: t.access, refresh: t.refresh };
  }
  async listTotp(userId: string) { return (this.users.get(userId)?.factors ?? []).filter((f) => f.verified).map((f) => ({ id: f.id, label: f.label, createdAt: f.createdAt })); }
  async removeTotp(userId: string, factorId: string) { const u = this.users.get(userId); if (u) u.factors = u.factors.filter((f) => f.id !== factorId); }
  async signOut(t: { access: string }) { this.tokens.delete(t.access); }
  async createUser(email: string, password: string, _person?: string) { void _person; this.passwordCheck(password); if (this.byEmail(email)) throw new Error("A user with this email address has already been registered"); /* as Supabase Auth */ const id = crypto.randomUUID(); /* a uuid, as Supabase Auth issues */ const salt = randomId(8); const u: MUser = { id, email, salt, hash: "", confirmed: false, factors: [] }; this.users.set(id, u); /* reserved before any await: the email is unique at once, as in Supabase */ u.hash = await sha256Hex(salt + password); return id; }
  async confirmUser(id: string) { const u = this.users.get(id); if (u) u.confirmed = true; }
  async setPassword(id: string, password: string) { this.passwordCheck(password); const u = this.users.get(id); if (u) u.hash = await sha256Hex(u.salt + password); }
  async sendResetEmail(email: string) { const u = this.byEmail(email); if (u) { const t = this.tok(u.id, true); this.outbox.push({ email, token: Buffer.from(JSON.stringify(t)).toString("base64url") }); } }
  async userOfRecovery(t: { access: string }) { const x = this.tokens.get(t.access); return x?.recovery ? x.userId : null; }
  async mfaEnrolled(userId: string) { return !!this.users.get(userId)?.factors.some((f) => f.verified); }
  async resetMfa(userId: string) { const u = this.users.get(userId); if (u) u.factors = []; }
  async setBanned(userId: string, banned: boolean) { const u = this.users.get(userId); if (u) u.banned = banned; }
  async scrubUser(userId: string, placeholderEmail: string) { const u = this.users.get(userId); if (u) Object.assign(u, { email: placeholderEmail, salt: randomId(8), hash: randomId(16), factors: [], banned: true, name: undefined }); }
  /** Test helper: the secret of the newest authenticator app (the one being set up, or the last one added). */
  secretOf(email: string) { return this.byEmail(email)?.factors.at(-1)?.secret; }
  /** Test helper: every authenticator app's secret, oldest first. */
  secretsOf(email: string) { return (this.byEmail(email)?.factors ?? []).map((f) => f.secret); }
}

export class MemoryStore implements Store {
  profiles = new Map<string, Profile>(); kv = new Map<string, { v: unknown; exp: number }>(); sessions = new Map<string, SessionRow>();
  notices: NoticeRow[] = []; auditLog: AuditRow[] = []; passkeys: PasskeyRow[] = []; recovery: RecoveryRow[] = [];
  /** The workspace stand-in's requests (ws/store.ts MemoryWsStore sets it): in the database they share one table with Team & Rules' requests. */
  workspaceRequests?: () => (ApprovalRow & { tenantId: string })[];
  /** And the directory stand-in's requests of Team & Rules (directory.ts MemoryDirectory sets it), for the same reason. */
  teamRequests?: () => (ApprovalRow & { tenantId: string })[];
  /** The directory stand-in's active members (directory.ts MemoryDirectory sets it): in the database a unit of work reads them itself. */
  memberRoles?: (tenantId: string) => { userId: string; role: string }[];
  constructor(private now: () => number = Date.now) {}
  async profileByEmail(e: string) { return [...this.profiles.values()].find((p) => p.email === e) || null; }
  async profileById(id: string) { return this.profiles.get(id) || null; }
  async insertProfile(p: Profile) { this.profiles.set(p.id, { ...p }); }
  async updateProfile(id: string, patch: Partial<Profile>) { const p = this.profiles.get(id); if (p) Object.assign(p, patch); }
  async pendingProfiles() { return [...this.profiles.values()].filter((p) => p.status === "Pending"); }
  async kvGet<T>(ns: string, key: string) { const x = this.kv.get(ns + "|" + key); if (!x || (x.exp && x.exp <= this.now())) return null; return structuredClone(x.v) as T; }
  async kvSet(ns: string, key: string, v: unknown, ttl?: number) { this.kv.set(ns + "|" + key, { v: structuredClone(v), exp: ttl ? this.now() + ttl : 0 }); }
  async hit(ns: string, key: string, windowMs: number) { // as rate_hit (0019): a fixed window that starts with its first request
    const k = ns + "|" + key; const now = this.now(); const x = this.kv.get(k) as { v: { start: number; n: number } } | undefined;
    const v = x && x.v.start + windowMs > now ? { start: x.v.start, n: x.v.n + 1 } : { start: now, n: 1 };
    this.kv.set(k, { v, exp: v.start + windowMs }); return v.n;
  }
  async kvDel(ns: string, key: string) { this.kv.delete(ns + "|" + key); }
  async kvTake<T>(ns: string, key: string) { const k = ns + "|" + key; const x = this.kv.get(k); this.kv.delete(k); if (!x || (x.exp && x.exp <= this.now())) return null; return structuredClone(x.v) as T; }
  async insertSession(s: SessionRow) { this.sessions.set(s.idHash, { ...s }); }
  async sessionByHash(h: string) { const s = this.sessions.get(h); return s ? { ...s } : null; }
  async updateSession(h: string, patch: Partial<SessionRow>) { const s = this.sessions.get(h); if (s) Object.assign(s, patch); }
  async sessionsOf(u: string) { return [...this.sessions.values()].filter((s) => s.userId === u).map((s) => ({ ...s })); }
  async deviceHistory(u: string, device: string) { const all = await this.sessionsOf(u); return { any: all.length > 0, seen: all.some((s) => s.device === device) }; }
  async revokeSsoSessions(connection: string, why: string, at: number) { let n = 0; for (const s of this.sessions.values()) if (s.ssoConnection === connection && !s.revokedAt) { s.revokedAt = at; s.revokedWhy = why; n += 1; } return n; }
  async insertNotice(n: NoticeRow) { this.notices.push(n); }
  async insertNotices(ns: readonly NoticeRow[]) { for (const n of ns) await this.insertNotice(n); }
  async noticesOf(u: string, limit: number) { return this.notices.filter((n) => n.userId === u).sort((a, b) => b.at - a.at).slice(0, limit); }
  /** As the database's feed (0027): the person's own, of the session's company or about their account, newest first (then by id). */
  private feed(u: string, tenantId: string | null) {
    return this.notices.filter((n) => n.userId === u && (n.tenantId == null || (tenantId !== null && n.tenantId === tenantId)))
      .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }
  async noticeFeed(u: string, tenantId: string | null, before: { at: number; id: string } | null, limit: number) {
    return this.feed(u, tenantId).filter((n) => !before || n.at < before.at || (n.at === before.at && n.id < before.id)).slice(0, limit).map((n) => ({ ...n }));
  }
  async noticeUnread(u: string, tenantId: string | null) { return this.feed(u, tenantId).filter((n) => n.readAt == null).length; }
  async markNoticesRead(u: string, tenantId: string | null, ids: string[] | "all", at: number) {
    let n = 0;
    for (const x of this.feed(u, tenantId)) if (x.readAt == null && (ids === "all" || ids.includes(x.id))) { x.readAt = at; n++; }
    return n;
  }
  /** An entry written for a company whose workspace unit of work is open in this call chain, from outside it (the REST client is another
   *  connection), would wait for that unit of work's chain lock in the database (migration 0024): refused here (connGuard.ts). */
  async audit(a: AuditRow) { chainFree("store.audit", a.tenantId); this.auditLog.push(a); this.seal(a); }
  /* A hash chain per scope as the database keeps it (GAP-069): each entry's number and hash, and the head (audit_chain). Removing entries
     from auditLog leaves the head where it was, as deleting rows leaves audit_chain; a rolled-back unit of work uses truncateAudit. */
  private sealed = new WeakMap<AuditRow, { n: number; hash: string; prev: string }>();
  heads = new Map<string, { n: number; hash: string }>();
  private seal(a: AuditRow) {
    const scope = scopeOf(a); const h = this.heads.get(scope) ?? { n: 0, hash: ZERO }; const n = h.n + 1; const hash = sealOf(scope, n, h.hash, a);
    this.sealed.set(a, { n, hash, prev: h.hash }); this.heads.set(scope, { n, hash });
  }
  /** Undoes the entries of a failed unit of work (the stand-ins' rollback): the head goes back with them. */
  truncateAudit(len: number) {
    this.auditLog.length = len; this.heads.clear();
    for (const a of this.auditLog) { const x = this.sealed.get(a); if (x) this.heads.set(scopeOf(a), { n: x.n, hash: x.hash }); }
  }
  /** The chain number and hash of an entry (undefined for one that was never sealed). */
  sealOfEntry(a: AuditRow) { const x = this.sealed.get(a); return x ? { ...x } : undefined; }
  auditHead(scope: string) { return { ...(this.heads.get(scope) ?? { n: 0, hash: ZERO }) }; }
  /** As audit_chain_status (0020): every entry recomputed in order, then the newest against the head; and an exported head, when given. */
  auditStatus(scope: string, expect?: ExpectedHead | null): ChainCheck {
    let prev = ZERO; let last = { n: 0, hash: ZERO }; let entries = 0; let bad: number | null = null; let reason: "entry" | "gap" = "entry";
    for (const a of this.auditLog) {
      if (scopeOf(a) !== scope) continue;
      const x = this.sealed.get(a);
      if (x && x.n !== last.n + 1) { bad = last.n + 1; reason = "gap"; break; }
      if (!x || x.prev !== prev || x.hash !== sealOf(scope, x.n, prev, a)) { bad = x?.n ?? last.n + 1; break; }
      prev = x.hash; last = { n: x.n, hash: x.hash }; entries += 1;
    }
    const head = this.heads.get(scope) ?? null;
    const h = bad !== null ? { firstBad: bad, reason } : headCheck(last, head);
    const out: ChainCheck = { ...h, entries, head: head ? { ...head } : { n: 0, hash: ZERO } };
    if (expect) {
      const found = new Map<number, string>();
      for (const a of this.auditLog) { const x = this.sealed.get(a); if (x && scopeOf(a) === scope) found.set(x.n, x.hash); }
      out.anchor = anchorCheck((n) => found.get(n), head?.n ?? 0, expect);
    }
    return out;
  }
  /** As audit_chain_walk (0048): at most `max` entries after a verified one, then the head at the newest. */
  auditWalk(scope: string, from: ExpectedHead, max: number): { firstBad: number | null; reason: string | null; at: ExpectedHead; entries: number; done: boolean } {
    const rows = this.auditLog.filter((a) => scopeOf(a) === scope).map((a) => ({ a, x: this.sealed.get(a) })).filter((r) => r.x) as { a: AuditRow; x: { n: number; hash: string; prev: string } }[];
    const bad = (firstBad: number, reason: string, entries = 0) => ({ firstBad, reason, at: from, entries, done: false });
    if (from.n > 0) { const got = rows.find((r) => r.x.n === from.n)?.x.hash; if (got !== from.hash) return bad(from.n, got ? "hash-differs" : "missing"); }
    let at = { n: from.n, hash: from.n ? from.hash : ZERO }; let entries = 0;
    for (const { a, x } of rows.filter((r) => r.x.n > from.n).slice(0, max)) {
      if (x.n !== at.n + 1) return bad(at.n + 1, "gap", entries);
      if (x.prev !== at.hash || x.hash !== sealOf(scope, x.n, at.hash, a)) return bad(x.n, "entry", entries);
      at = { n: x.n, hash: x.hash }; entries++;
    }
    if (entries === max) return { firstBad: null, reason: null, at, entries, done: false };
    const h = headCheck(at, this.heads.get(scope) ?? null); return h.firstBad === null ? { firstBad: null, reason: null, at, entries, done: true } : bad(h.firstBad, h.reason ?? "head", entries);
  }
  async passkeysOf(u: string) { return this.passkeys.filter((p) => p.userId === u).map((p) => ({ ...p })); }
  async insertPasskey(p: PasskeyRow) { this.passkeys.push({ ...p }); }
  async updatePasskey(id: string, patch: Partial<PasskeyRow>) { const p = this.passkeys.find((x) => x.id === id); if (p) Object.assign(p, patch); }
  async deletePasskey(id: string) { this.passkeys = this.passkeys.filter((p) => p.id !== id); }
  async recoveryOf(u: string) { return this.recovery.filter((r) => r.userId === u).map((r) => ({ ...r })); }
  async replaceRecovery(u: string, rows: RecoveryRow[]) { this.recovery = [...this.recovery.filter((r) => r.userId !== u), ...rows]; }
  async markRecoveryUsed(u: string, hash: string) { const r = this.recovery.find((x) => x.userId === u && x.hash === hash && !x.usedAt); if (!r) return false; r.usedAt = this.now(); return true; }
}

/** SSO phase S2: Supabase Auth's SAML service provider for the tests (server/sso/saml.ts), with the identity provider's side as helpers: `answer`
 *  is the identity provider signing the person in and Supabase sending the browser back with a code. It keeps Supabase's rules that matter here:
 *  one provider per entity id, the entity id of a provider never changes, the code is used once and needs the verifier, and the identity is the
 *  provider's own (`sso:<id>`). `metadataAt` answers metadata URLs. Synthetic hosts only. */
export class MemorySaml implements SamlBroker {
  providers = new Map<string, { entityId: string; xml: string }>(); metadataAt = new Map<string, string>(); calls: string[] = []; deleted: string[] = [];
  private flows = new Map<string, { providerId: string; challenge: string; redirectTo: string }>();
  private codes = new Map<string, { providerId: string; challenge: string; userId: string; data: Record<string, unknown> }>();
  constructor(private authUrl = "https://auth.example.test") {}
  private xmlOf(p: { metadataUrl?: string; metadataXml?: string }) {
    const xml = p.metadataUrl ? this.metadataAt.get(p.metadataUrl) : p.metadataXml;
    if (!xml) throw new SamlError("The sign-in service refused the metadata: Unable to fetch metadata_url");
    const entityId = xml.match(/entityID="([^"]+)"/)?.[1]; if (!entityId) throw new SamlError("The sign-in service refused the metadata: SAML Metadata does not contain an EntityID");
    return { xml, entityId };
  }
  private view(id: string) { const p = this.providers.get(id)!; return { providerId: id, idpEntityId: p.entityId, metadataXml: p.xml, ...spOf(this.authUrl, id) }; }
  async register(p: { metadataUrl?: string; metadataXml?: string }) {
    this.calls.push("register"); const m = this.xmlOf(p);
    if ([...this.providers.values()].some((x) => x.entityId === m.entityId)) throw new SamlError(`The sign-in service refused the metadata: SAML Identity Provider with this EntityID (${m.entityId}) already exists`);
    const id = crypto.randomUUID(); this.providers.set(id, { entityId: m.entityId, xml: m.xml }); return this.view(id);
  }
  async update(id: string, p: { metadataUrl?: string; metadataXml?: string }) {
    this.calls.push("update"); const cur = this.providers.get(id); if (!cur) throw new SamlError("Selvara could not update the identity provider (sign-in service 404).");
    const m = this.xmlOf(p); if (m.entityId !== cur.entityId) throw new SamlError(`The sign-in service refused the metadata: SAML Metadata can be updated only if the EntityID matches for the provider`);
    cur.xml = m.xml; return this.view(id);
  }
  async get(id: string) { return this.providers.has(id) ? this.view(id) : null; }
  async remove(id: string) { this.calls.push("remove"); this.providers.delete(id); }
  async start(providerId: string, redirectTo: string, codeChallenge: string) {
    if (!this.providers.has(providerId)) throw new SamlError("Selvara could not start single sign-on with the identity provider.");
    const flow = crypto.randomUUID(); this.flows.set(flow, { providerId, challenge: codeChallenge, redirectTo });
    return `https://idp.saml.test/sso?SAMLRequest=synthetic&RelayState=${flow}`;
  }
  /** Test helper: the identity provider signs the person in and Supabase sends the browser to Selvara's callback: the query Selvara receives.
   *  `attrs`: the subject and the mapped attributes (`amr` goes to custom claims); `entityId` forges another issuer. */
  answer(url: string, attrs: { sub: string; email: string; name?: string; given_name?: string; family_name?: string; amr?: string[] }, opts: { error?: string; entityId?: string } = {}) {
    const flow = this.flows.get(new URL(url).searchParams.get("RelayState") ?? ""); if (!flow) throw new Error("no such SAML flow");
    this.flows.delete(new URL(url).searchParams.get("RelayState")!);
    if (opts.error) return `?error=${opts.error}&error_description=synthetic`;
    const code = crypto.randomUUID(); const { amr, ...claims } = attrs;
    this.codes.set(code, { providerId: flow.providerId, challenge: flow.challenge, userId: crypto.randomUUID(),
      data: { iss: opts.entityId ?? this.providers.get(flow.providerId)!.entityId, ...claims, email_verified: true, custom_claims: amr ? { amr } : {} } });
    return `?code=${code}`;
  }
  async exchange(providerId: string, code: string, verifier: string, keep: (userId: string) => Promise<boolean>) {
    const c = this.codes.get(code); this.codes.delete(code);
    if (!c || (await sha256B64url(verifier)) !== c.challenge) throw new SamlError("The identity provider's answer could not be verified. Start again.");
    try { return identityOfUser({ identities: [{ provider: `sso:${c.providerId}`, identity_data: c.data }] }, providerId); }
    finally { if (!(await keep(c.userId))) this.deleted.push(c.userId); }
  }
}
const sha256B64url = async (v: string) => createHash("sha256").update(v).digest("base64url");
