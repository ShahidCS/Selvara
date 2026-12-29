/* Server-only. Interfaces the auth handlers depend on, so they run against Supabase in production and against an in-memory stand-in in tests. */
/** A person (profiles). Their access comes from memberships and platform_staff, never from the profile (profiles.role was dropped in 0005). */
export interface Profile { id: string; email: string; person: string; status: "Pending" | "Active" | "Rejected" | "Erased"; requestedAt: number; decidedBy?: string; reason?: string }
export interface SessionRow { idHash: string; userId: string; device: string; ip: string; createdAt: number; lastSeen: number; expiresAt: number; revokedAt?: number; revokedWhy?: string; /** The company this session works in (null for platform staff). */ tenantId?: string | null;
  /** SSO phase S2b (0042): how the person proved who they are first, and the company connection a single sign-on session came through. */ authMethod?: "password" | "sso" | "magic" | null; ssoConnection?: string | null }
/** An in-app notice for one person. Phase 4a (migration 0027): the company it is about (null or absent: the person's own account), the
 *  internal page of its record, and when the person marked it read (null or absent: unread). */
export interface NoticeRow { id: string; userId: string; at: number; text: string; tenantId?: string | null; link?: string | null; readAt?: number | null }
/** A feed page's last notice: the next page starts after it (newest first, then by id). */
export interface NoticeCursor { at: number; id: string }
export interface AuditRow { at: number; actor: string; action: string; target: string; cat: string; space: "ws" | "admin"; ip: string; /** Company log (null: platform log). */ tenantId?: string | null; actorId?: string | null;
  /** Structured fields (migration 0024, chain version 3): the record the entry is about, the person acted for by delegation, and what changed. */
  recordKind?: string | null; recordId?: string | null; onBehalfOf?: string | null; changes?: AuditChanges | null;
  /** The stand-ins only: an entry as it was written before 0024 (chain version 1 or 2), for tests of the older entries. */ legacyV?: 1 | 2 }
/** What an entry changed, field by field. People are named by user id (fields ending in "Id" or "Ids"), never by name or address. */
export type AuditChanges = Record<string, { from: unknown; to: unknown }>;
export interface PasskeyRow { id: string; userId: string; publicKey: string; signCount: number; createdAt: number; label: string }
export interface RecoveryRow { userId: string; salt: string; hash: string; usedAt?: number }

/** Supabase Auth (or the test stand-in): identities, password hashes and authenticator (TOTP) factors. */
export interface AuthProvider {
  /** Password check. Returns tokens for a short-lived Supabase session (used only for the MFA step, then signed out). */
  signInWithPassword(email: string, password: string): Promise<{ userId: string; access: string; refresh: string } | null>;
  /** SSO phase S2b: a short-lived session for a person whose identity provider already proved who they are (no password), used only for the
   *  second step and then signed out, as after a password. Null when the account cannot sign in (blocked, unknown). */
  sessionFor(userId: string): Promise<{ access: string; refresh: string } | null>;
  verifiedTotpFactor(t: { access: string; refresh: string }): Promise<string | null>;
  enrollTotp(t: { access: string; refresh: string }, label: string): Promise<{ factorId: string; secret: string; uri: string }>;
  verifyTotp(t: { access: string; refresh: string }, factorId: string, code: string): Promise<boolean>;
  signOut(t: { access: string; refresh: string }): Promise<void>;
  createUser(email: string, password: string, person: string): Promise<string>;
  confirmUser(userId: string): Promise<void>;
  setPassword(userId: string, password: string): Promise<void>;
  /** Emails a password-reset link (Supabase's mailer). Does nothing for unknown emails. */
  sendResetEmail(email: string, redirectTo: string): Promise<void>;
  /** The user of a recovery session from a reset link, or null. */
  userOfRecovery(t: { access: string; refresh: string }): Promise<string | null>;
  /** Whether the person has a verified authenticator (admin API, no session needed). */
  mfaEnrolled(userId: string): Promise<boolean>;
  /** Removes every authenticator factor of the person (an approved MFA reset): they enrol again at their next sign-in. */
  resetMfa(userId: string): Promise<void>;
  /** EDGE-19: blocks (or unblocks) every sign-in of the account (admin API); an account being erased is blocked during its grace period. */
  setBanned(userId: string, banned: boolean): Promise<void>;
  /** EDGE-19: empties the sign-in account at erasure: a placeholder address, a random password, no name and no authenticators; it stays
   *  blocked. It is not deleted, because the profile and the records keep pointing at its id. */
  scrubUser(userId: string, placeholderEmail: string): Promise<void>;
  /** The person's confirmed authenticator apps (admin API, no session needed). */
  listTotp(userId: string): Promise<{ id: string; label: string; createdAt: number }[]>;
  /** Removes one authenticator app of the person (admin API). */
  removeTotp(userId: string, factorId: string): Promise<void>;
  /** Which confirmed authenticator app `code` belongs to, or null. A correct code raises this session to two-step level. `only`: the ids of
   *  the apps that count; any other is not tried. */
  verifyAnyTotp(t: { access: string; refresh: string }, code: string, only?: string[]): Promise<string | null>;
  /** Adds another authenticator app when one is already confirmed: `code` from a confirmed app first (Supabase needs the two-step level
   *  to enrol another), then a new unconfirmed app. Null when the code is wrong. Returns the session tokens to confirm the new app with. */
  enrollTotpStepUp(t: { access: string; refresh: string }, code: string, label: string): Promise<{ factorId: string; secret: string; uri: string; access: string; refresh: string } | null>;
}
/** Supabase Postgres (or the test stand-in). Only the server reaches it, with the service key; row level security denies everyone else. */
export interface Store {
  profileByEmail(email: string): Promise<Profile | null>;
  profileById(id: string): Promise<Profile | null>;
  insertProfile(p: Profile): Promise<void>;
  updateProfile(id: string, patch: Partial<Profile>): Promise<void>;
  pendingProfiles(): Promise<Profile[]>;
  kvGet<T>(ns: string, key: string): Promise<T | null>;
  kvSet(ns: string, key: string, value: unknown, ttlMs?: number): Promise<void>;
  kvDel(ns: string, key: string): Promise<void>;
  /** Reads and removes an entry in one step (null when absent or expired): a value that must be used once, such as a step-up challenge. */
  kvTake<T>(ns: string, key: string): Promise<T | null>;
  /** Counts one request in a fixed window (atomic in the database, migration 0019 rate_hit) and returns the window's count so far. */
  hit(ns: string, key: string, windowMs: number): Promise<number>;
  insertSession(s: SessionRow): Promise<void>;
  sessionByHash(h: string): Promise<SessionRow | null>;
  updateSession(h: string, patch: Partial<SessionRow>): Promise<void>;
  sessionsOf(userId: string): Promise<SessionRow[]>;
  /** BP-030: whether the person has any earlier session, and one with this device label ("Chrome on Windows"), ended sessions included. */
  deviceHistory(userId: string, device: string): Promise<{ any: boolean; seen: boolean }>;
  /** SSO phase S2b: ends every open session that came through this connection (it was disabled); returns how many. */
  revokeSsoSessions(connection: string, why: string, at: number): Promise<number>;
  insertNotice(n: NoticeRow): Promise<void>;
  /** Several at once, in one statement (all or none): a unit of work's notices (ws/store.ts). */
  insertNotices(ns: readonly NoticeRow[]): Promise<void>;
  noticesOf(userId: string, limit: number): Promise<NoticeRow[]>;
  /** Phase 4a: the person's notices for the session's company and their account notices (tenantId null: account notices only), newest first,
   *  after `before` (the previous page's last one). */
  noticeFeed(userId: string, tenantId: string | null, before: NoticeCursor | null, limit: number): Promise<NoticeRow[]>;
  /** How many of them are unread. */
  noticeUnread(userId: string, tenantId: string | null): Promise<number>;
  /** Marks the person's own unread notices read (`ids`, or every one in the feed's scope with "all"); returns how many changed. A notice id
   *  that is not theirs, or is outside the scope, changes nothing. */
  markNoticesRead(userId: string, tenantId: string | null, ids: string[] | "all", at: number): Promise<number>;
  audit(a: AuditRow): Promise<void>;
  passkeysOf(userId: string): Promise<PasskeyRow[]>;
  insertPasskey(p: PasskeyRow): Promise<void>;
  updatePasskey(id: string, patch: Partial<PasskeyRow>): Promise<void>;
  deletePasskey(id: string): Promise<void>;
  recoveryOf(userId: string): Promise<RecoveryRow[]>;
  replaceRecovery(userId: string, rows: RecoveryRow[]): Promise<void>;
  markRecoveryUsed(userId: string, hash: string): Promise<boolean>;
}
/** `dir` holds companies, memberships and platform staff (directory.ts); `db` is the company-scoped Postgres access (db.ts) behind it, absent in
 *  the in-memory tests. */
export interface Deps { auth: AuthProvider; store: Store; dir: import("./directory").Directory; /** The Admin Console's data (platform.ts). */ plat: import("./platform").Platform; /** Support access to company workspaces (support.ts). */ sup: import("./support").Support; /** Questions to Selvara support from the Help centre (helpdesk.ts); absent in tests that do not use it. */ help?: import("./helpdesk").HelpDesk; /** The workspace modules' records (ws/store.ts) and evidence files (ws/files.ts). */ ws: import("./ws/store").WsStore; files: import("./ws/files").FileStore; site: { origin: string; rpId: string }; secret: string; /** EDGE-20: key of the alias match HMAC (MATCH_KEY_SECRET); absent: derived from `secret` (aliasMatch.ts). */ matchSecret?: string; now: () => number; db?: import("./db").Db;
  /** The AI model (server/claude.ts); absent until the owner adds the key. */ ai?: import("./claude").AiClient;
  /** Outgoing webhook delivery (server/ws/webhooks.ts); tests use a stand-in. */ hooks?: import("./ws/webhooks").HookSender;
  /** Integrations (group 7): the network the connectors use and the platform credentials; both default to the real ones, tests use stand-ins. */ net?: import("./integrations/net").Net; intEnv?: import("./integrations/providers").IntegrationEnv;
  /** Group 8: the platform's own records (billing, rates) and the payment provider (undefined: from the environment; null: none). */ pstore?: import("./platstore").PlatStore; payments?: import("./billing").Payments | null;
  /** Group 8b: email delivery (undefined: from the environment; null: none, the "not configured" state). */ mail?: import("./mail").Mailer | null;
  /** WS5: the malware scanner (server/upload/scanner.ts; absent or null: not configured, uploads record "Not scanned") and how it is set up, for GET system/ready. */
  scanner?: import("./upload/scanner").Scanner | null; scannerState?: import("./upload/scanner").ScannerState;
  /** SSO phase S1: the TXT records at a DNS name (undefined: Node's resolver, server/domains.ts). Tests use a stand-in. */ txt?: (host: string) => Promise<string[][]>;
  /** SSO phase S2b: the network the OpenID Connect relying party uses (undefined: the pinned https fetch, server/sso/oidc.ts). Tests use a stand-in identity provider. */ ssoFetch?: import("./sso/oidc").OidcFetch;
  /** SSO phase S2: SAML through Supabase Auth (server/sso/saml.ts); absent: SAML connections are refused. Tests use MemorySaml. */ saml?: import("./sso/saml").SamlBroker;
  /** CSP violation reports (cspReport.ts, migration 0012); absent: reports are accepted and dropped. */ csp?: import("./cspReport").CspReports;
  /** The retention purge job's secret (purge.ts; undefined: CRON_SECRET from the environment; null: not configured). */ cronSecret?: string | null;
  /** BP-032: whether this is the production deployment, where a day without a signed checkpoint is a failed job (undefined: VERCEL_ENV). */ production?: boolean;
  /** LOG-05: the signed audit checkpoint's keys and email (checkpoint.ts); each undefined: from the environment; null: not set. Tests use keys made at test time. */
  checkpoint?: { signingKey?: string | null; publicKeys?: string | null; email?: string | null } }
