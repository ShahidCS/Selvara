/* Server-only. The Admin Console's data (slice 3a, migration 0006): time-boxed elevation, companies as platform staff see them, platform
   approvals (four-eyes, domain 'admin', no company) and the platform audit log. Every query runs as `selvara_app` with the platform flag set;
   creating, suspending and reactivating a company and creating its first admin's link go through database functions that check, in the
   database, that the caller is an active platform super admin with a live elevation. MemoryPlatform is the stand-in for the server tests. */
import type { ChainAnchorMiss, ChainBroken, ChainDue, ChainStep } from "./auditChainJob";
import type { StorageRow } from "@/lib/credentialStorage";
import { createHash } from "node:crypto";
import { isAssistRequest, isAssisted, withdrawBlock } from "@/lib/rules";
import { isAssistedReset } from "@/lib/assistedReset";
import { DEFAULT_PLATFORM, platformGovernanceOf } from "@/lib/governance";
import type { Db, Tx } from "./db";
import { ApplyConflict, auditArgs, auditSql, loadApprovals, names, refuse, REJECT_SQL, type ApprovalRow, type Log, type MemoryDirectory, type Outcome } from "./directory";
import { UpstreamError } from "./errors";
import { guardStandIn, holding } from "./connGuard";
import type { AuditRow, Store } from "./types";
import { MemoryWsStore, WsConflict, WsRefused } from "./ws/store";
import { heldKinds, resolveRetention } from "@/lib/retention";
import { PLATFORM_DECISION, type PlatStore } from "./platstore";
import { NOT_ON, PURGE_SYSTEM, purgeState, type PurgeReport } from "./purge";
import type { MemoryStore } from "./memory";
import { CANCEL_CLOSE_KIND, CLOSE_SYSTEM, CLOSURE_REC, EXPORT_WINDOW_MS, memoryApprovedAt, memoryDeleteCompany } from "./closure";
import { chainCheckOf, isoUtc } from "./ws/store";
import { SWEEP_MAX } from "./expiry";
import type { ChainCheck, ChainHead, ExpectedHead } from "@/lib/auditHead";
import { lastRunsOf, type LastRuns, type SchedulerRun } from "@/lib/schedulerRun";
import { lineReason, type CheckpointHead, type CheckpointLineResult, type CheckpointReason } from "@/lib/auditCheckpoint";

/** Phase 4a (migration 0039): the keyed hash an elevation is bound to, from the asking session's own hash (never the session id). */
export const elevationSession = (sessionIdHash: string) => createHash("sha256").update(`platform-elevation|${sessionIdHash}`).digest("hex");
export interface ElevationRow { id: string; reason: string; ticket: string; startedAt: number; expiresAt: number }
export type CompanyStatus = "Active" | "Suspended" | "Closed";
/** `pendingInvites`: the company's invitations still open, of any role; `pendingAdminInvites`: those for the admin role (0032). */
export interface PlatformCompany { id: string; ref: string; name: string; status: CompanyStatus; createdAt: number; members: number; admins: number; pendingInvites: number; pendingAdminInvites: number }
export interface PlatformAuditRow { seq: number; at: number; actor: string; action: string; target: string; ip: string; chainN: number | null; hash: string | null }
export interface AuditPageQuery { from: number; to: number; before: number | null; limit: number; /** GAP-083: one exact action, or every action. */ action?: string | null }
export type PlatformKind = "platform-company-create" | "platform-company-suspend" | "platform-company-reactivate" | "platform-company-admin-invite" | (string & {});
/** GAP-078: inviting a new first admin to an active company that has no active admin (its first admin's invitation ran out, or its admins left). */
export const REINVITE_KIND = "platform-company-admin-invite";
/** GAP-078 (owner decision 2026-12-06; 0032 platform_reinvite_open_invite): the open invitation that stops a new first admin for an address.
 *  Only these two: an open invitation of another role, for another address, never does. */
export type ReinviteOpenInvite = "admin-invite" | "address-invite";
/** What platform_reinvite_first_admin (0031) answers when the company changed after the request: the request stays pending, with the reason.
 *  Its 'pending-invite' is told apart with platform_reinvite_open_invite (0032), so the approver reads which invitation is open. */
export const REINVITE_REFUSED: Record<string, string> = {
  "not-active": "The company is no longer active. Reject this request.",
  "has-admin": "The company has an active admin now. Reject this request: its admins invite people from Team & Rules.",
  "admin-invite": "The company has an open admin invitation now. Reject this request, and use Email first admin to send that invitation.",
  "address-invite": "This address has an open invitation to the company now, for another role. Reject this request, and ask again for another address or once that invitation has run out.",
  "pending-invite": "The company has an open admin invitation, or one for this address, now. Reject this request, or use Email first admin.",
};
/** The rule of platform_reinvite_open_invite (0032), for the in-memory stand-in: an open admin invitation first, then one for the address. */
const openInviteIn = (invites: { tenantId: string; role: string; email: string; status: string; expiresAt: number }[], companyId: string, email: string, at: number): ReinviteOpenInvite | null => {
  const open = invites.filter((i) => i.tenantId === companyId && i.status === "Pending" && i.expiresAt > at); const e = email.trim().toLowerCase();
  return open.some((i) => i.role === "admin") ? "admin-invite" : open.some((i) => i.email === e) ? "address-invite" : null;
};
/** platform_reinvite_open_invite's answer (0032), or null for none (or anything else). */
const openInviteOf = (v: unknown): ReinviteOpenInvite | null => (v === "admin-invite" || v === "address-invite" ? v : null);
/** `forbid`: people who may never approve (the requester always excluded); a payload's `named` approver is enforced by the admin routes. */
/** A request a sweep marked Expired. */
export type SweptRequest = Pick<ApprovalRow, "id" | "kind" | "title" | "requestedBy">;
export interface NewPlatformApproval { kind: PlatformKind; title: string; subject: string; payload: Record<string, unknown>; ttlMs: number; forbid?: string[] }
/** The change an approved request of a group 8 kind makes, inside the decision's transaction (Pg) or before the in-memory decision is kept. */
export type ApplyExtra = (q: Tx | null, a: ApprovalRow, approvers: string) => Promise<void>;
/** Migration 0035: a company's plan tier and locked governance settings, set by platform staff (four-eyes). */
export const GOVERNANCE_KIND = "platform-governance";
const COMPANY_KINDS = ["platform-company-create", "platform-company-suspend", "platform-company-reactivate", REINVITE_KIND, GOVERNANCE_KIND];

/** Decision 4 (migration 0034): a company's people decision waiting for platform staff, because the company has no second admin who could
 *  decide it. Only what the decision needs: never workspace data. */
export interface AssistRequest { id: string; tenantId: string; ref: string; company: string; kind: string; title: string; requestedBy: string; requester: string; createdAt: number; expiresAt: number;
  detail: { email?: string; role?: string; name?: string; from?: string; to?: string; toName?: string; key?: string };
  /** An ordinary member's MFA reset or password recovery (0052, lib/assistedReset.ts): what the request keeps, and whether the reader asked for
   *  it, is the person or belongs to the company, so another super admin decides it. */
  reset?: { payload: Record<string, unknown>; own: boolean } }
/** platform_assist_decide's answer (0034). */
export type AssistAnswer = "ok" | "not-found" | "expired" | "has-approver" | "conflict";
/** platform_reset_decide's (0052). */
export type ResetAnswer = AssistAnswer | "own";
export const ASSIST_REFUSED: Record<Exclude<AssistAnswer, "ok">, { code: number; error: string }> = {
  "not-found": { code: 404, error: "Request not found, or already decided." },
  expired: { code: 409, error: "This request expired. The company asks again if it still needs it." },
  "has-approver": { code: 409, error: "The company now has a second admin who can decide this. It decides the request itself (they withdraw it and ask again)." },
  conflict: { code: 409, error: "The change can no longer be made (the person's role, membership or invitation changed, or the setting changed or was locked). Reject this request." },
};
const oldestFirst = (a: AssistRequest, b: AssistRequest) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
type Asked = ApprovalRow & { tenantId: string };
/** What platform staff read of a reset's request (0052). */
const keep = (p: Record<string, unknown>) => Object.fromEntries(["person", "personId", "reason", "reasonText", "ticket", "checks"].filter((k) => p[k] != null).map((k) => [k, structuredClone(p[k])]));
export interface Platform {
  /** The person's live, unexpired elevation, or null. Phase 4a (migration 0039): `session` is the keyed hash of the session asking
   *  (elevationSession); an elevation started in another session, or before 0039, is null for it. `null` asks about any session (only to
   *  say that one is live elsewhere, never to allow a change). */
  elevation(userId: string, at: number, session: string | null): Promise<ElevationRow | null>;
  /** Starts an elevation for this session. Null when one is already live. */
  startElevation(userId: string, e: { reason: string; ticket: string; minutes: number }, at: number, entry: AuditRow, session: string): Promise<ElevationRow | null>;
  endElevation(userId: string, at: number, entry: AuditRow): Promise<boolean>;
  /** GAP-086: closes the person's own platform elevations that ran out (at their end time), each with the entry built from it, in one
   *  transaction. Row level security lets a person close only their own (0003), so this runs on their next request and at sign-out. */
  closeRanOut(userId: string, at: number, entry: (e: ElevationRow) => AuditRow): Promise<number>;
  /** GAP-086 follow-up (migration 0030): the daily job closes the platform elevations of any holder that ran out (a holder who never came back),
   *  at most `limit` (1 to 50), oldest first, each with the entry built from it, in one transaction. In Postgres the database's own clock decides
   *  what ran out (close_ran_out_elevations, the scheduled jobs' context only); rows a holder's request is closing are skipped. */
  closeAllRanOut(at: number, entry: (e: RanOutRow) => AuditRow, limit?: number): Promise<number>;
  /** GAP-081: marks pending platform requests past their expiry Expired, oldest first and at most `limit`, each with approval.<kind>.expired,
   *  in one transaction. Rows another request is deciding or sweeping are skipped (SKIP LOCKED). `actorId` null: the daily job. Returns what it
   *  marked, so that each requester is told (platformNotices.ts). */
  sweepApprovals(actorId: string | null, at: number, log: Log, limit?: number): Promise<SweptRequest[]>;
  /** `pendingInvites` and `pendingAdminInvites` count invitations still open at `at` (Pg reads its own clock, as platform_companies() in 0006
   *  and 0032 does). */
  companies(userId: string, at: number): Promise<PlatformCompany[]>;
  /** GAP-078 (0032 platform_reinvite_open_invite): the open invitation that stops a new first admin for `email` in the company: an admin
   *  invitation for any address, then an invitation of another role for that address; null when neither. An elevated platform super admin
   *  only (anyone else: 42501); Pg reads its own clock. */
  reinviteOpenInvite(userId: string, companyId: string, email: string, at: number): Promise<ReinviteOpenInvite | null>;
  pendingApproval(userId: string, kind: PlatformKind, subject: string, at: number): Promise<boolean>;
  /** Platform requests are decided by another platform super admin (one vote). */
  requestApproval(userId: string, a: NewPlatformApproval, at: number, entry: AuditRow): Promise<string>;
  approvals(userId: string): Promise<ApprovalRow[]>;
  /** Paging phase 1c: one platform request by its id (null when there is none), however many newer requests there are: `approvals` holds only
   *  the newest 200, so a check that needs a specific request (the named approver) reads it here. */
  approval(userId: string, id: string): Promise<ApprovalRow | null>;
  decideApproval(actor: { id: string; role: string }, id: string, approve: boolean, reason: string, at: number, log: Log, extra?: ApplyExtra): Promise<Outcome>;
  /** `approved`: the caller has just ended what an approved request gave and nobody had used yet (admin8.ts mfaWithdraw), so it is withdrawn too. */
  withdrawApproval(actor: { id: string; role: string }, id: string, at: number, log: Log, approved?: boolean): Promise<Outcome>;
  /** Sets the link of a new company's pending admin invitation. Null when there is none (accepted, revoked, expired or not from the platform). */
  adminInviteLink(userId: string, companyId: string, tokenHash: string, at: number, entry: AuditRow): Promise<{ email: string; expiresAt: number } | null>;
  /** The platform's own audit entries (no company), newest first. */
  auditLog(userId: string, limit: number): Promise<PlatformAuditRow[]>;
  /** GAP-082: one page of the platform's own entries recorded in [from, to) (ms), newest first, older than the position `before` (exclusive;
   *  null for the newest). The export route pages through the whole range with it; GAP-083: the list too, and `action` keeps one exact action. */
  auditPage(userId: string, q: AuditPageQuery): Promise<PlatformAuditRow[]>;
  /** Active platform super admins (to know whether a second one can approve). */
  superAdmins(userId: string): Promise<string[]>;
  /** The first chain position that does not verify, or null when the whole platform chain verifies. */
  verifyAudit(userId: string): Promise<number | null>;
  /** GAP-069: the head of the platform chain (entry number and hash), to record in an export. Platform staff (0020). */
  auditHead(userId: string, at: number): Promise<ChainHead>;
  /** GAP-069: the full check of the platform chain (every entry, then the newest against the head), with an exported head when given. */
  checkAudit(userId: string, expect: ExpectedHead | null): Promise<ChainCheck>;
  /** EDGE-19: the database part of an approved erasure (migration 0015 erase_person); an elevated super admin. */
  erasePerson(userId: string, person: string, pseudonym: string): Promise<{ auditEntries: number; records: number; companies: number }>;
  /** EDGE-19 step 2: one run of the retention purge job (migration 0017 retention_purge, as the job: no person). Deletes only when the
   *  database allows it (retention_deletion_block is null); otherwise reports. `now` is used by the stand-in only (the database uses its clock). */
  retentionPurge(now: number): Promise<import("./purge").PurgeOutcome>;
  /** GAP-077 (0022 platform_close_company): in the approval of a closure request, the company is suspended. Returns the status it had. */
  closeCompany(q: Tx | null, deciderId: string, tenantId: string, approvalId: string, at: number): Promise<string>;
  /** GAP-077 (0022 platform_cancel_company_close): in the approval of a cancellation, the company gets back its earlier status (returned). */
  cancelCompanyClose(q: Tx | null, deciderId: string, tenantId: string, approvalId: string, at: number): Promise<string>;
  /** GAP-077 (0022 closing_company_access): the closing companies whose data this person (an active admin or owner) may still export. */
  closingAccess(userId: string, at: number): Promise<import("./closure").ClosingAccess[]>;
  /** GAP-077 (0022 close_company_delete): the deletion of a company whose export window ended, as the purge job (no person). */
  deleteClosedCompany(tenantId: string, at: number): Promise<import("./closure").CloseDeletion>;
  /** BP-010 (0047 platform_company_holds): the companies with a legal hold and the kinds of record held (never the reason). Platform staff.
   *  `q`: inside a platform decision's own transaction, by the person deciding. */
  companyHolds(userId: string, q?: Tx | null): Promise<Map<string, string[]>>;
  /** LOG-05 (0023 audit_checkpoint_heads): every chain's head, platform first, as the purge job (no person). */
  checkpointHeads(at: number): Promise<CheckpointHead[]>;
  /** WS4 (0027 evidence_request_tenants): the active companies with evidence requests waiting for their assignee, for the reminder job (as the
   *  scheduled jobs: no person). Company ids only. */
  evidenceRequestTenants(): Promise<string[]>;
  /** The scheduler (0036 scheduler_tenants): every active company's id, for the scheduled jobs only. */
  schedulerTenants(): Promise<string[]>;
  /** The scheduler (0036 scheduler_log): a run (`system.job.run`) or a failure (`system.job.failed`) in the platform's log, written by System. */
  jobLog(action: "system.job.run" | "system.job.failed", target: string, at: number): Promise<void>;
  /** BP-011 (0047 scheduler_record_run, scheduler_last_run): the scheduler's last completed run and the last one that had the daily jobs, kept
   *  by the scheduled jobs only. Null for one that never completed. */
  recordRun(run: SchedulerRun): Promise<void>;
  lastRuns(): Promise<LastRuns>;
  /** BP-032 (0048 audit_chain_check_due, _step, _anchors): the daily check of every chain, for the scheduled jobs only (server/auditChainJob.ts). */
  auditChainDue(): Promise<ChainDue[]>;
  /** `now` is used by the stand-in only (the database uses its clock). */
  auditChainStep(scope: string, full: boolean, max: number, now: number): Promise<ChainStep>;
  auditChainAnchors(heads: CheckpointHead[], now: number): Promise<ChainAnchorMiss[]>;
  /** BP-032 (0048 audit_chain_check_clear): in the approval of a request, ends the broken record found at `foundAt`. False: it has none. */
  auditChainClear(q: Tx | null, deciderId: string, scope: string, foundAt: number, at: number): Promise<boolean>;
  /** LOG-05 (0023 platform_audit_checkpoint_check): a verified checkpoint's lines against the chains now. Platform staff. */
  checkCheckpoint(userId: string, heads: CheckpointHead[]): Promise<CheckpointLineResult[]>;
  /** What waits for platform staff in every company, oldest first: people decisions (decision 4, 0034 platform_assist_requests) and the resets of
   *  ordinary members (0052 platform_reset_requests). Super admins. */
  assistRequests(userId: string, at: number): Promise<AssistRequest[]>;
  /** Gap G5 (0045 platform_credential_storage): how Supabase Auth stores passwords and TOTP secrets, counted by shape. Super admins. */
  credentialStorage(userId: string): Promise<StorageRow[]>;
  /** Decision 4 (0034 platform_assist_decide): an elevated super admin decides one, in one transaction with the change, the company's
   *  entries and `entry` in the platform log (written only when it was decided). Checks again, under a lock, that the company has no eligible
   *  approver of its own. */
  assistDecide(userId: string, id: string, approve: boolean, reason: string, at: number, entry: AuditRow): Promise<AssistAnswer>;
  /** The same for the reset of an ordinary member (0052 platform_reset_decide). `apply` makes an approved reset before the decision commits: when it
   *  fails, the decision is undone too and can be made again. */
  resetDecide(userId: string, id: string, approve: boolean, reason: string, at: number, entry: AuditRow, apply: () => Promise<void>): Promise<ResetAnswer>;
  /** Migration 0035: the plan tier and locked settings Selvara set for a company (defaults when none). Platform staff. */
  companyGovernance(userId: string, companyId: string): Promise<import("@/lib/governance").PlatformGovernance>;
  /** Every company's admins and owners (for admin-level MFA resets, 0010): no other member. */
  /** Who platform staff may reset the MFA of (0050): company admins and owners, and every active member of more than one company, once for
   *  each of their companies. */
  mfaResetPeople(userId: string): Promise<{ tenantId: string; ref: string; company: string; userId: string; person: string; email: string; role: string }[]>;
}

const CONFLICT: Record<string, string> = {
  "23505": "That company code was taken after the request. Reject this request and ask again with another code.",
  "22023": "The request can no longer be applied (its details are not valid any more, or the admin email now belongs to platform staff). Reject this request.",
  "42501": "Elevate to make changes.",
};
/** A rule's refusal while applying (the group 8 kinds raise the workspace store's refusals): the request stays pending, with the reason. */
const refusal = (e: unknown): string | null => (e instanceof WsRefused || e instanceof WsConflict ? e.message : null);
const elev = (r: Record<string, unknown>): ElevationRow => ({ id: String(r.id), reason: String(r.reason), ticket: String(r.ticket), startedAt: Number(r.started_ms), expiresAt: Number(r.expires_ms) });
/** An elevation the daily job closed (0030): whose it was, by name (the name 0030 falls back to when the profile has none). */
export interface RanOutRow extends ElevationRow { userId: string; person: string }
const NO_NAME = "A platform super admin";
const ranOut = (r: Record<string, unknown>): RanOutRow => ({ ...elev(r), userId: String(r.user_id), person: typeof r.person === "string" && r.person ? r.person : NO_NAME });
const byEnd = (a: { expiresAt: number; id: string }, b: { expiresAt: number; id: string }) => a.expiresAt - b.expiresAt || a.id.localeCompare(b.id);
const sweepLimit = (limit: number) => Math.max(1, Math.min(SWEEP_MAX, Math.floor(limit)));

export class PgPlatform implements Platform {
  constructor(private db: Db) {}
  private tx<T>(userId: string, work: (q: Tx) => Promise<T>) { return this.db.tx({ tenantId: null, userId, platform: true }, work); }
  async elevation(userId: string, at: number, session: string | null) {
    const r = await this.tx(userId, (q) => q.query("select * from elevations where user_id = $1 and tenant_id is null and ended_ms is null and expires_ms > $2 order by started_ms desc limit 1", [userId, at]));
    return r[0] && (session === null || r[0].session_hash === session) ? elev(r[0]) : null;
  }
  async startElevation(userId: string, e: { reason: string; ticket: string; minutes: number }, at: number, entry: AuditRow, session: string) {
    return this.tx(userId, async (q) => {
      await q.query("update elevations set ended_ms = expires_ms where user_id = $1 and ended_ms is null and expires_ms <= $2", [userId, at]); // ran out: close it
      const r = await q.query(`insert into elevations (user_id, reason, ticket, started_ms, expires_ms, session_hash) values ($1, $2, $3, $4, $5, $6)
        on conflict (user_id) where ended_ms is null do nothing returning *`, [userId, e.reason, e.ticket, at, at + e.minutes * 60_000, session]);
      if (!r.length) return null;
      await q.query(auditSql, auditArgs(entry));
      return elev(r[0]);
    });
  }
  async endElevation(userId: string, at: number, entry: AuditRow) {
    return this.tx(userId, async (q) => {
      const r = await q.query("update elevations set ended_ms = least($2, expires_ms) where user_id = $1 and tenant_id is null and ended_ms is null returning id, expires_ms", [userId, at]);
      if (r.some((x) => Number(x.expires_ms) > at)) await q.query(auditSql, auditArgs(entry)); // only a live one is worth an entry
      return r.length > 0;
    });
  }
  async closeRanOut(userId: string, at: number, entry: (e: ElevationRow) => AuditRow) {
    return this.tx(userId, async (q) => {
      const r = await q.query("update elevations set ended_ms = expires_ms where user_id = $1 and tenant_id is null and ended_ms is null and expires_ms <= $2 returning *", [userId, at]);
      for (const x of r.map(elev).sort((a, b) => a.expiresAt - b.expiresAt)) await q.query(auditSql, auditArgs(entry(x)));
      return r.length;
    });
  }
  async closeAllRanOut(_at: number, entry: (e: RanOutRow) => AuditRow, limit = SWEEP_MAX) {
    return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => {
      const r = await q.query("select * from public.close_ran_out_elevations($1)", [sweepLimit(limit)]);
      for (const x of r.map(ranOut).sort(byEnd)) await q.query(auditSql, auditArgs(entry(x)));
      return r.length;
    });
  }
  async sweepApprovals(actorId: string | null, at: number, log: Log, limit = SWEEP_MAX) {
    return this.db.tx({ tenantId: null, userId: actorId, platform: true, ...(actorId ? {} : { system: "retention-purge" as const }) }, async (q) => {
      const r = await q.query<{ id: string; kind: string; title: string; created_ms: string; requested_by: string }>(`update approvals a set status = 'Expired' from (
          select id from approvals where tenant_id is null and domain = 'admin' and status = 'Pending' and expires_ms <= $1 order by created_ms, id limit $2 for update skip locked
        ) x where a.id = x.id returning a.id, a.kind, a.title, a.created_ms, a.requested_by`, [at, Math.max(1, Math.min(SWEEP_MAX, Math.floor(limit)))]);
      for (const a of r.sort((x, y) => Number(x.created_ms) - Number(y.created_ms) || x.id.localeCompare(y.id))) await q.query(auditSql, auditArgs(log(`approval.${a.kind}.expired`, `${a.title} (${a.id})`)));
      return r.map((a) => ({ id: a.id, kind: a.kind, title: a.title, requestedBy: a.requested_by }));
    });
  }
  async companies(userId: string) {
    const r = await this.tx(userId, (q) => q.query("select * from platform_companies()"));
    return r.map((x) => ({ id: String(x.id), ref: String(x.ref), name: String(x.name), status: x.status as CompanyStatus, createdAt: Number(x.created_ms), members: Number(x.members), admins: Number(x.admins), pendingInvites: Number(x.pending_invites), pendingAdminInvites: Number(x.pending_admin_invites) }));
  }
  async reinviteOpenInvite(userId: string, companyId: string, email: string) { // the database's clock decides
    const r = await this.tx(userId, (q) => q.query<{ r: string | null }>("select platform_reinvite_open_invite($1, $2) as r", [companyId, email]));
    return openInviteOf(r[0]?.r);
  }
  async companyGovernance(userId: string, companyId: string) {
    const r = await this.tx(userId, (q) => q.query<{ tier: string; locks: unknown }>("select tier, locks from governance_platform where tenant_id = $1", [companyId]));
    return platformGovernanceOf(r[0] ?? null);
  }
  async credentialStorage(userId: string) {
    const r = await this.tx(userId, (q) => q.query("select * from platform_credential_storage()"));
    return r.map((x) => ({ kind: String(x.kind), shape: String(x.shape), n: Number(x.n) }));
  }
  async assistRequests(userId: string): Promise<AssistRequest[]> { // the database's clock decides what is still open
    const [people, resets] = await this.tx(userId, async (q) => [await q.query("select * from platform_assist_requests()"), await q.query("select * from platform_reset_requests()")]);
    const row = (x: Record<string, unknown>) => ({ id: String(x.id), tenantId: String(x.tenant_id), ref: String(x.ref), company: String(x.company), kind: String(x.kind), title: String(x.title), requestedBy: String(x.requested_by), requester: String(x.requester),
      createdAt: Number(x.created_ms), expiresAt: Number(x.expires_ms) });
    return [...people.map((x) => ({ ...row(x), detail: (x.payload ?? {}) as AssistRequest["detail"] })), ...resets.map((x) => { const payload = (x.payload ?? {}) as Record<string, unknown>; return { ...row(x), detail: { name: String(payload.person ?? "") }, reset: { payload, own: x.own === true } }; })].sort(oldestFirst);
  }
  async resetDecide(userId: string, id: string, approve: boolean, reason: string, _at: number, entry: AuditRow, apply: () => Promise<void>) {
    return this.tx(userId, async (q) => {
      const r = ((await q.query<{ r: string }>("select platform_reset_decide($1, $2, $3) as r", [id, approve, reason]))[0]?.r ?? "not-found") as ResetAnswer;
      if (r === "ok") { if (approve) await apply(); await q.query(auditSql, auditArgs(entry)); } // the platform's log is locked last: `apply` writes on other connections
      return r;
    });
  }
  async assistDecide(userId: string, id: string, approve: boolean, reason: string, _at: number, entry: AuditRow) {
    return this.tx(userId, async (q) => {
      const r = ((await q.query<{ r: string }>("select platform_assist_decide($1, $2, $3) as r", [id, approve, reason]))[0]?.r ?? "not-found") as AssistAnswer;
      if (r === "ok") await q.query(auditSql, auditArgs(entry));
      return r;
    });
  }
  async pendingApproval(userId: string, kind: PlatformKind, subject: string, at: number) {
    const r = await this.tx(userId, (q) => q.query("select 1 from approvals where tenant_id is null and domain = 'admin' and kind = $1 and subject_ref = $2 and status = 'Pending' and expires_ms > $3 limit 1", [kind, subject, at]));
    return r.length > 0;
  }
  async requestApproval(userId: string, a: NewPlatformApproval, at: number, entry: AuditRow) {
    return this.tx(userId, async (q) => {
      const r = await q.query<{ id: string }>(`insert into approvals (tenant_id, kind, title, subject_ref, payload, needs, approver_roles, forbid, requested_by, created_ms, expires_ms, domain)
        values (null, $1, $2, $3, $4, 1, '{super}', $8::uuid[], $5, $6, $7, 'admin') returning id`, [a.kind, a.title, a.subject, JSON.stringify(a.payload), userId, at, at + a.ttlMs, (a.forbid ?? []).filter((x) => /^[0-9a-f-]{36}$/i.test(x))]);
      await q.query(auditSql, auditArgs({ ...entry, target: `${entry.target} (${r[0].id})` }));
      return r[0].id;
    });
  }
  async approvals(userId: string) { return this.tx(userId, (q) => loadApprovals(q, null)); }
  async approval(userId: string, id: string) { return /^[0-9a-f-]{36}$/i.test(id) ? this.tx(userId, async (q) => (await loadApprovals(q, null, id))[0] ?? null) : null; }
  async decideApproval(actor: { id: string; role: string }, id: string, approve: boolean, reason: string, at: number, log: Log, extra?: ApplyExtra): Promise<Outcome> {
    return this.tx(actor.id, async (q) => {
      const a = (await loadApprovals(q, null, id))[0];
      if (a && a.status === "Pending" && a.expiresAt <= at) { await q.query("update approvals set status = 'Expired' where id = $1", [id]); await q.query(auditSql, auditArgs(log(`approval.${a.kind}.expired`, `${a.title} (${a.id})`))); }
      const no = refuse(a, actor, at); if (no) return no;
      if (!approve) {
        await q.query(REJECT_SQL, [id, reason, actor.id]);
        await q.query(auditSql, auditArgs(log(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`)));
        return { ok: true, status: "Rejected" } as Outcome;
      }
      await q.query("savepoint decide");
      try {
        await q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, $4)", [id, actor.id, at, reason]);
        await q.query("update approvals set status = 'Approved', decided_reason = $2 where id = $1", [id, reason]);
        await q.query(auditSql, auditArgs(log(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`)));
        const me = (await q.query<{ person: string }>("select person from profiles where id = $1", [actor.id]))[0]?.person;
        if (COMPANY_KINDS.includes(a.kind)) await applyPg(q, a, log, names(a, me));
        else if (extra) await extra(q, a, names(a, me)); else throw new ApplyConflict("This request cannot be applied here.");
        return { ok: true, status: "Approved" } as Outcome;
      } catch (e) {
        const msg = e instanceof ApplyConflict ? e.message : e instanceof UpstreamError && e.code && CONFLICT[e.code] ? CONFLICT[e.code] : refusal(e);
        if (!msg) throw e;
        await q.query("rollback to savepoint decide"); return { ok: false, code: 409, error: msg } as Outcome;
      }
    });
  }
  async withdrawApproval(actor: { id: string; role: string }, id: string, _at: number, log: Log, approved = false): Promise<Outcome> {
    return this.tx(actor.id, async (q) => {
      const a = (await loadApprovals(q, null, id))[0]; if (!a) return { ok: false, code: 404, error: "Request not found." } as Outcome;
      const why = withdrawBlock({ key: actor.id, base: actor.role }, approved && a.status === "Approved" ? { ...a, status: "Pending" } : a); if (why) return { ok: false, code: a.status !== "Pending" ? 409 : 403, error: why } as Outcome;
      await q.query("update approvals set status = 'Withdrawn' where id = $1", [id]);
      await q.query(auditSql, auditArgs(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`)));
      return { ok: true, status: "Withdrawn" } as Outcome;
    });
  }
  async adminInviteLink(userId: string, companyId: string, tokenHash: string, _at: number, entry: AuditRow) {
    return this.tx(userId, async (q) => {
      const r = await q.query<{ email: string; expires_ms: string }>("select * from platform_admin_invite_link($1, $2)", [companyId, tokenHash]);
      if (!r.length) return null;
      await q.query(auditSql, auditArgs(entry));
      return { email: r[0].email, expiresAt: Number(r[0].expires_ms) };
    });
  }
  async auditLog(userId: string, limit: number) {
    const r = await this.tx(userId, (q) => q.query(`select seq, at_ms, actor, action, target, ip, chain_n, hash from audit_log where tenant_id is null order by seq desc limit ${Math.min(Math.max(1, limit | 0), 500)}`));
    return r.map((x) => ({ seq: Number(x.seq), at: Number(x.at_ms), actor: String(x.actor), action: String(x.action), target: String(x.target), ip: String(x.ip), chainN: x.chain_n == null ? null : Number(x.chain_n), hash: (x.hash as string | null) ?? null }));
  }
  async auditPage(userId: string, q: AuditPageQuery) {
    const r = await this.tx(userId, (x) => x.query(`select seq, at_ms, actor, action, target, ip, chain_n, hash from audit_log where tenant_id is null and at_ms >= $1 and at_ms < $2 and ($3::bigint is null or seq < $3::bigint) and ($5::text is null or action = $5::text) order by seq desc limit $4`,
      [q.from, q.to, q.before, Math.min(Math.max(1, q.limit | 0), 1000), q.action ?? null]));
    return r.map((x) => ({ seq: Number(x.seq), at: Number(x.at_ms), actor: String(x.actor), action: String(x.action), target: String(x.target), ip: String(x.ip), chainN: x.chain_n == null ? null : Number(x.chain_n), hash: (x.hash as string | null) ?? null }));
  }
  async superAdmins(userId: string) {
    const r = await this.tx(userId, (q) => q.query<{ user_id: string }>("select user_id from platform_staff where role = 'super' and status = 'Active'"));
    return r.map((x) => x.user_id);
  }
  async verifyAudit(userId: string) {
    const r = await this.tx(userId, (q) => q.query<{ bad: string | null }>("select platform_audit_verify() as bad"));
    return r[0]?.bad == null ? null : Number(r[0].bad);
  }
  async auditHead(userId: string, at: number) {
    const r = await this.tx(userId, (q) => q.query<{ h: { scope: string; n: number; hash: string } }>("select platform_audit_head() as h"));
    return { scope: String(r[0].h.scope), n: Number(r[0].h.n), hash: String(r[0].h.hash), at: isoUtc(at) };
  }
  async checkAudit(userId: string, expect: ExpectedHead | null) {
    const r = await this.tx(userId, (q) => q.query<{ c: Record<string, unknown> }>("select platform_audit_check($1, $2) as c", [expect?.n ?? null, expect?.hash ?? null]));
    return chainCheckOf(r[0].c);
  }
  async schedulerTenants() {
    return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => {
      const r = await q.query<{ t: string[] | null }>("select public.scheduler_tenants() as t");
      return (r[0]?.t ?? []).map(String);
    });
  }
  async jobLog(action: "system.job.run" | "system.job.failed", target: string, at: number) {
    await this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => { await q.query("select public.scheduler_log($1, $2, $3)", [action, target.slice(0, 1000), at]); });
  }
  async recordRun(run: SchedulerRun) {
    await this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => { await q.query("select public.scheduler_record_run($1::jsonb)", [JSON.stringify(run)]); });
  }
  async lastRuns() {
    const r = await this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query<{ r: unknown }>("select public.scheduler_last_run() as r"));
    return lastRunsOf(r[0]?.r);
  }
  async evidenceRequestTenants() {
    return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => {
      const r = await q.query<{ t: string[] | null }>("select public.evidence_request_tenants() as t");
      return (r[0]?.t ?? []).map(String);
    });
  }
  async checkpointHeads(at?: number) { void at; // the database reads the chains as they are
    return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => {
      const r = await q.query<{ h: Record<string, unknown>[] | null }>("select public.audit_checkpoint_heads() as h");
      return (r[0]?.h ?? []).map((x) => ({ scope: String(x.scope), companyRef: String(x.companyRef), n: Number(x.n), hash: String(x.hash) }));
    });
  }
  private job<T extends Record<string, unknown>>(sql: string, args: unknown[] = []) { return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, (q) => q.query<T>(sql, args)); }
  async auditChainDue() {
    const r = await this.job<{ d: Record<string, unknown>[] }>("select public.audit_chain_check_due() as d"); const ms = (v: unknown) => (v == null ? null : Number(v));
    return (r[0]?.d ?? []).map((x): ChainDue => ({ scope: String(x.scope), companyRef: String(x.companyRef), tailAt: ms(x.tailAt), fullAt: ms(x.fullAt), fullOpen: x.fullOpen === true, acceptedAt: ms(x.acceptedAt),
      broken: x.broken ? { n: Number((x.broken as ChainBroken).n), reason: String((x.broken as ChainBroken).reason), at: Number((x.broken as ChainBroken).at) } : null }));
  }
  async auditChainStep(scope: string, full: boolean, max: number) {
    const s = (await this.job<{ s: Record<string, unknown> }>("select public.audit_chain_check_step($1, $2, $3) as s", [scope, full, max]))[0].s;
    return { firstBad: s.firstBad == null ? null : Number(s.firstBad), reason: s.reason == null ? null : String(s.reason), entries: Number(s.entries), done: s.done === true };
  }
  async auditChainAnchors(heads: CheckpointHead[]) {
    const r = await this.job<{ a: Record<string, unknown>[] }>("select public.audit_chain_check_anchors($1::jsonb) as a", [JSON.stringify(heads.map((h) => ({ scope: h.scope, n: h.n, hash: h.hash })))]);
    return (r[0]?.a ?? []).map((x): ChainAnchorMiss => ({ scope: String(x.scope), companyRef: String(x.companyRef), n: Number(x.n), reason: String(x.reason) }));
  }
  async auditChainClear(q: Tx | null, _deciderId: string, scope: string, foundAt: number) {
    return (await q!.query<{ ok: boolean }>("select public.audit_chain_check_clear($1, $2) as ok", [scope, foundAt]))[0]?.ok === true;
  }
  async checkCheckpoint(userId: string, heads: CheckpointHead[]) {
    const r = await this.tx(userId, (q) => q.query<{ c: Record<string, unknown>[] }>("select public.platform_audit_checkpoint_check($1::jsonb) as c", [JSON.stringify(heads.map((h) => ({ scope: h.scope, n: h.n, hash: h.hash })))]));
    return (r[0]?.c ?? []).map((x, i): CheckpointLineResult => {
      const ch = x.chain as { firstBad: unknown; reason: unknown } | undefined;
      return { scope: String(x.scope), companyRef: heads[i]?.companyRef ?? String(x.scope), n: Number(x.n), hash: String(x.hash), contained: x.contained === true, reason: String(x.reason) as CheckpointReason,
        ...(ch ? { chain: { firstBad: ch.firstBad == null ? null : Number(ch.firstBad), reason: ch.reason == null ? null : String(ch.reason) } } : {}), companyStatus: x.companyStatus == null ? null : String(x.companyStatus) };
    });
  }
  async erasePerson(userId: string, person: string, pseudonym: string) {
    const r = await this.tx(userId, (q) => q.query<{ r: { auditEntries: number; records: number; companies: number } }>("select public.erase_person($1, $2) as r", [person, pseudonym]));
    return r[0].r;
  }
  async retentionPurge(now?: number) { void now; // the database uses its own clock
    return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => {
      const b = await q.query<{ b: string | null }>("select public.retention_deletion_block(public.app_now_ms()) as b");
      const block = b[0]?.b ?? null;
      const r = await q.query<{ r: PurgeReport & { paths: string[] } }>("select public.retention_purge($1) as r", [block === null]);
      const { paths, ...report } = r[0].r;
      return { report, block, paths };
    });
  }
  async closeCompany(q: Tx | null, _deciderId: string, tenantId: string, approvalId: string) {
    const r = await q!.query<{ prev: string }>("select public.platform_close_company($1, $2) as prev", [tenantId, approvalId]); return String(r[0].prev);
  }
  async cancelCompanyClose(q: Tx | null, _deciderId: string, tenantId: string, approvalId: string) {
    const r = await q!.query<{ back: string }>("select public.platform_cancel_company_close($1, $2) as back", [tenantId, approvalId]); return String(r[0].back);
  }
  async companyHolds(userId: string, q?: Tx | null) {
    const read = (x: Tx) => x.query<{ tenant_id: string; kinds: string[] }>("select tenant_id, kinds from public.platform_company_holds()");
    return new Map((await (q ? read(q) : this.tx(userId, read))).map((x) => [String(x.tenant_id), x.kinds.map(String)]));
  }
  async closingAccess(userId: string) {
    const r = await this.db.tx({ tenantId: null, userId }, (q) => q.query("select * from public.closing_company_access($1)", [userId]));
    return r.map((x) => ({ tenantId: String(x.tenant_id), ref: String(x.ref), name: String(x.name), role: String(x.role), exportUntil: Number(x.export_until) }));
  }
  async deleteClosedCompany(tenantId: string) {
    return this.db.tx({ tenantId: null, userId: null, platform: true, system: "retention-purge" }, async (q) => {
      const r = await q.query<{ r: { tenantId: string; ref?: string; deleted: boolean; already: boolean; result?: Record<string, number>; paths: string[] } }>("select public.close_company_delete($1) as r", [tenantId]);
      return { ...r[0].r, paths: r[0].r.paths ?? [] };
    });
  }
  async mfaResetPeople(userId: string) {
    const r = await this.tx(userId, (q) => q.query("select * from platform_mfa_reset_people()"));
    return r.map((x) => ({ tenantId: String(x.tenant_id), ref: String(x.ref), company: String(x.company), userId: String(x.user_id), person: String(x.person), email: String(x.email), role: String(x.role) }));
  }
}

/** The change an approved platform request makes, in the decision's transaction (the database functions check the elevation again). */
async function applyPg(q: Tx, a: ApprovalRow, log: Log, approvers: string) {
  const p = a.payload; const by = `requested by ${a.requestedByName}, approved by ${approvers}`;
  if (a.kind === "platform-company-create") {
    await q.query("select platform_create_company($1, $2, $3, $4, $5)", [p.ref, p.name, p.adminEmail, a.requestedBy, a.id]);
    await q.query(auditSql, auditArgs(log("platform.company.created", `${p.ref}: ${p.name}; first admin invited: ${p.adminEmail}; ${by}`)));
  } else if (a.kind === "platform-company-suspend" || a.kind === "platform-company-reactivate") {
    const to = a.kind === "platform-company-suspend" ? "Suspended" : "Active";
    const r = await q.query<{ ok: boolean }>("select platform_set_company_status($1, $2, $3) as ok", [p.companyId, to, String(p.reason ?? "")]);
    if (!r[0]?.ok) throw new ApplyConflict(`The company is no longer ${to === "Suspended" ? "active" : "suspended"}. Reject this request.`);
    await q.query(auditSql, auditArgs(log(to === "Suspended" ? "platform.company.suspended" : "platform.company.reactivated", `${p.ref}; reason: ${p.reason}; ${by}`)));
  } else if (a.kind === GOVERNANCE_KIND) {
    const r = await q.query<{ ok: boolean }>("select platform_set_governance($1) as ok", [a.id]); // reads the company, tier and locks from the request
    if (!r[0]?.ok) throw new ApplyConflict("The company is closed. Reject this request.");
    await q.query(auditSql, auditArgs(log("platform.company.governance_set", governanceText(p, by))));
  } else if (a.kind === REINVITE_KIND) {
    // the database reads the company and the address from the approved request itself, checks them again, and writes the company's own entry
    const r = await q.query<{ r: string }>("select platform_reinvite_first_admin($1) as r", [a.id]);
    let out = String(r[0]?.r ?? "");
    if (out === "pending-invite") { // which invitation is open (0032), read in the same transaction, for the company the request names
      const w = await q.query<{ r: string | null }>("select platform_reinvite_open_invite($1, $2) as r", [a.subject, String(p.adminEmail ?? "")]);
      out = openInviteOf(w[0]?.r) ?? out;
    }
    if (out !== "ok") throw new ApplyConflict(REINVITE_REFUSED[out] ?? "The request can no longer be applied. Reject this request.");
    await q.query(auditSql, auditArgs(log("platform.company.admin_invited", reinviteText(p, by))));
  } else throw new ApplyConflict("Unknown request.");
}

/** The platform log's entry for an applied GAP-078 request. */
const governanceText = (p: Record<string, unknown>, by: string) => `${p.ref}: plan tier ${p.tier}; locked: ${Object.keys((p.locks ?? {}) as object).sort().join(", ") || "none"}; reason: ${p.reason}; ${by}`;
const reinviteText = (p: Record<string, unknown>, by: string) => `${p.ref}: no active admin; new first admin invited: ${String(p.adminEmail).trim().toLowerCase()}; reason: ${p.reason}; ${by}`;

/** In-memory platform for the server tests, over the in-memory directory (companies and invitations live there). */
export class MemoryPlatform implements Platform {
  /** Platform elevations, and support sessions (slice 3b: `tenantId` and `grantId` set, kept here because one person holds one live elevation of either kind). */
  elevations: (ElevationRow & { userId: string; endedAt?: number; tenantId?: string; grantId?: string; session?: string })[] = [];
  requests: ApprovalRow[] = [];
  /** A second connection inside a unit of work is refused (connGuard.ts). Closing a company and cancelling its closure are the database's
   *  functions on the decision's own transaction (`q`), so they join the decision of the person deciding. */
  constructor(private store: Store, private dir: MemoryDirectory) {
    guardStandIn(this, "plat", {
      closeCompany: (_q: Tx | null, deciderId: string) => [null, deciderId],
      cancelCompanyClose: (_q: Tx | null, deciderId: string) => [null, deciderId],
      companyHolds: (userId: string) => [null, userId],
      auditChainClear: (_q: Tx | null, deciderId: string) => [null, deciderId],
    });
  }
  private async person(id: string) { return (await this.store.profileById(id))?.person ?? ""; }
  /** The stand-in's chain number and hash of an entry (MemoryStore), or none. */
  private sealOf(x: AuditRow) { const s = (this.store as MemoryStore).sealOfEntry?.(x); return { chainN: s?.n ?? null, hash: s?.hash ?? null }; }
  private live(userId: string, at: number) { return this.elevations.find((e) => e.userId === userId && !e.tenantId && !e.endedAt && e.expiresAt > at) ?? null; }
  /** Any live elevation, platform or support session (the database's one-live-per-person index). */
  anyLive(userId: string, at: number) { return this.elevations.find((e) => e.userId === userId && !e.endedAt && e.expiresAt > at) ?? null; }
  /** What the database functions check: an active super admin with a live elevation. */
  private elevatedSuper(userId: string, at: number) { return this.dir.staff.get(userId) === "super" && !!this.live(userId, at); }
  async elevation(userId: string, at: number, session: string | null) { const e = this.live(userId, at); return e && (session === null || e.session === session) ? { id: e.id, reason: e.reason, ticket: e.ticket, startedAt: e.startedAt, expiresAt: e.expiresAt } : null; }
  async startElevation(userId: string, e: { reason: string; ticket: string; minutes: number }, at: number, entry: AuditRow, session: string) {
    for (const e of this.elevations) if (e.userId === userId && e.tenantId && e.expiresAt <= at) await this.supportEnded(e, at, e.expiresAt);
    if (this.anyLive(userId, at)) return null;
    const row = { id: `e${this.elevations.length + 1}`, userId, reason: e.reason, ticket: e.ticket, startedAt: at, expiresAt: at + e.minutes * 60_000, session };
    this.elevations.push(row); await this.store.audit(entry); return this.elevation(userId, at, session);
  }
  /** As 0051's trigger: a support session that ran out, or whose grant the company revoked, is closed and recorded in both logs (a deleted
   *  company has none any more). */
  async supportEnded(e: (typeof this.elevations)[number], at: number, endedAt: number) {
    if (e.endedAt || !e.tenantId) return; e.endedAt = Math.min(endedAt, e.expiresAt);
    const cause = e.endedAt >= e.expiresAt ? `ran out at ${new Date(e.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : "the company revoked the support grant";
    const what = `${e.ticket}; ${(await this.person(e.userId)) || "Platform staff"} (Selvara platform): ${cause}`; const row = { at, actor: "System", cat: "Access", ip: "database" };
    if (this.dir.companies.get(e.tenantId)?.status !== "Closed") await this.store.audit({ ...row, action: "support.access.ended", target: `Ticket ${what}`, space: "ws", tenantId: e.tenantId });
    await this.store.audit({ ...row, action: "platform.support.ended", target: `${this.dir.companies.get(e.tenantId)?.ref ?? "company"}; ticket ${what}`, space: "admin", tenantId: null });
  }
  async endElevation(userId: string, at: number, entry: AuditRow) { const e = this.live(userId, at); if (!e) return false; e.endedAt = at; await this.store.audit(entry); return true; }
  async closeRanOut(userId: string, at: number, entry: (e: ElevationRow) => AuditRow) {
    const due = this.elevations.filter((e) => e.userId === userId && !e.tenantId && !e.endedAt && e.expiresAt <= at).sort((a, b) => a.expiresAt - b.expiresAt);
    for (const e of due) { e.endedAt = e.expiresAt; await this.store.audit(entry({ id: e.id, reason: e.reason, ticket: e.ticket, startedAt: e.startedAt, expiresAt: e.expiresAt })); }
    return due.length;
  }
  async closeAllRanOut(at: number, entry: (e: RanOutRow) => AuditRow, limit = SWEEP_MAX) {
    const due = this.elevations.filter((e) => !e.tenantId && !e.endedAt && e.expiresAt <= at).sort(byEnd).slice(0, sweepLimit(limit));
    for (const e of due) {
      e.endedAt = e.expiresAt;
      const person = (await this.store.profileById(e.userId))?.person ?? NO_NAME;
      await this.store.audit(entry({ id: e.id, reason: e.reason, ticket: e.ticket, startedAt: e.startedAt, expiresAt: e.expiresAt, userId: e.userId, person }));
    }
    return due.length;
  }
  async sweepApprovals(_actorId: string | null, at: number, log: Log, limit = SWEEP_MAX) {
    const due = this.requests.filter((a) => a.status === "Pending" && a.expiresAt <= at).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).slice(0, Math.max(1, Math.min(SWEEP_MAX, Math.floor(limit))));
    for (const a of due) { a.status = "Expired"; await this.store.audit(log(`approval.${a.kind}.expired`, `${a.title} (${a.id})`)); }
    return due.map(({ id, kind, title, requestedBy }) => ({ id, kind, title, requestedBy }));
  }
  async companies(_userId: string, at: number) {
    return [...this.dir.companies.values()].map((c) => {
      const ms = this.dir.memberships.filter((m) => m.tenantId === c.id && m.status === "Active");
      const open = this.dir.invites.filter((i) => i.tenantId === c.id && i.status === "Pending" && i.expiresAt > at);
      return { id: c.id, ref: c.ref, name: c.name, status: c.status, createdAt: 0, members: ms.length, admins: ms.filter((m) => m.role === "admin").length, pendingInvites: open.length, pendingAdminInvites: open.filter((i) => i.role === "admin").length };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  async reinviteOpenInvite(userId: string, companyId: string, email: string, at: number) { // as platform_reinvite_open_invite (0032)
    if (!this.elevatedSuper(userId, at)) throw new UpstreamError("db.platform_reinvite_open_invite", "42501", 403, "an elevated platform super admin is required");
    return openInviteIn(this.dir.invites, companyId, email, at);
  }
  async companyGovernance(_userId: string, companyId: string) { return structuredClone(this.dir.govPlatform.get(companyId) ?? DEFAULT_PLATFORM); }
  /** The stand-in has no Supabase Auth tables: the tests set what the measurement returns. */
  credentialRows: StorageRow[] = [];
  /** As platform_credential_storage (0045). */
  async credentialStorage(userId: string) {
    if (this.dir.staff.get(userId) !== "super") throw new UpstreamError("db.platform_credential_storage", "42501", 403, "platform super admins only");
    return structuredClone(this.credentialRows);
  }
  /** As platform_assist_requests (0034). */
  async assistRequests(userId: string, at: number) {
    if (this.dir.staff.get(userId) !== "super") throw new UpstreamError("db.platform_assist_requests", "42501", 403, "platform super admins only");
    const pick = (p: Record<string, unknown>) => Object.fromEntries(["email", "role", "name", "from", "to", "toName", "key"].filter((k) => p[k] != null).map((k) => [k, String(p[k])]));
    return this.dir.requests.filter((a) => a.status === "Pending" && a.expiresAt > at && isAssisted(a.approverRoles) && isAssistRequest(a))
      .map((a) => ({ ...this.assistRow(a), detail: pick(a.payload) as AssistRequest["detail"] } as AssistRequest)).concat(this.resets().filter((a) => a.status === "Pending" && a.expiresAt > at)
        .map((a) => ({ ...this.assistRow(a), detail: { name: String(a.payload.person ?? "") }, reset: { payload: keep(a.payload), own: this.resetOwn(a, userId) } })))
      .sort(oldestFirst).slice(0, 400);
  }
  private assistRow(a: Asked) { const c = this.dir.companies.get(a.tenantId)!; return { id: a.id, tenantId: a.tenantId, ref: c.ref, company: c.name, kind: a.kind, title: a.title, requestedBy: a.requestedBy, requester: a.requestedByName, createdAt: a.createdAt, expiresAt: a.expiresAt }; }
  /** The resets sent to platform staff (0052), among the companies' own requests (ws/store.ts). */
  private resets(): Asked[] { return ((this.store as MemoryStore).workspaceRequests?.() ?? []).filter((a) => isAssisted(a.approverRoles) && isAssistedReset(a.kind)); }
  private resetOwn(a: Asked, userId: string) { return a.requestedBy === userId || a.payload.personId === userId || a.forbid.includes(userId) || this.dir.memberships.some((m) => m.tenantId === a.tenantId && m.userId === userId && (m.status === "Active" || m.status === "Suspended")); }
  /** As platform_reset_decide (0052). */
  async resetDecide(userId: string, id: string, approve: boolean, reason: string, at: number, entry: AuditRow, apply: () => Promise<void>): Promise<ResetAnswer> {
    if (!this.elevatedSuper(userId, at)) throw new UpstreamError("db.platform_reset_decide", "42501", 403, "an elevated platform super admin is required");
    const a = this.resets().find((x) => x.id === id); if (!a || a.status !== "Pending") return "not-found";
    const uid = String(a.payload.personId); const person = String(a.payload.person ?? ""); const verb = a.kind === "mfa-reset-member" ? "person.mfa.reset" : "person.password.recovery"; const why = reason.trim();
    const both = async (actor: string, status: string, how: string, action: string, target: string) => { for (const [x, text, cat] of [[`approval.${a.kind}.${status}`, `${a.title} (${a.id})${how}`, "Approval"], [action, target, "Access"]]) await this.store.audit({ at, actor, action: x, target: text, cat, space: "ws", ip: "database", tenantId: a.tenantId }); };
    if (a.expiresAt <= at) { a.status = "Expired"; await both("System", "expired", "", `${verb}.expired`, person); return "expired"; }
    if (this.resetOwn(a, userId)) return "own";
    const active = this.dir.memberships.filter((m) => m.tenantId === a.tenantId && m.status === "Active"); const how = `; by Selvara platform staff (platform-assisted); reason: ${why}`;
    if (active.some((m) => (m.role === "admin" || m.role === "owner") && m.userId !== a.requestedBy && m.userId !== uid && !a.forbid.includes(m.userId))) return "has-approver";
    if (!approve) { a.status = "Rejected"; a.decidedReason = why; await both("Platform", "rejected", how, `${verb}.rejected`, `${person}; reason: ${why}`); await this.store.audit(entry); return "ok"; }
    if (!active.some((m) => m.userId === uid && m.role !== "admin" && m.role !== "owner") || !active.some((m) => m.userId === a.requestedBy && m.role === "admin") || (await this.dir.inSeveralCompanies(uid))) return "conflict";
    if (a.status !== "Pending") return "not-found"; // decided meanwhile (the database locks the request); taken here, and given back when the reset fails
    a.status = "Approved";
    try { await holding({ owner: null, what: "a platform decision (d.plat.resetDecide)", tenantId: null, userId, handle: PLATFORM_DECISION, chains: new Set([a.tenantId]) }, apply); } // it wrote into the company's log
    catch (e) { a.status = "Pending"; throw e; }
    a.votes.push({ by: userId, byName: await this.person(userId), at, reason: why }); a.decidedReason = why;
    await both("Platform", "approved", how, verb, `${person}; approved by Selvara platform staff (platform-assisted); reason: ${a.payload.reason}; ticket ${a.payload.ticket}; ${a.kind === "mfa-reset-member" ? "effects applied: sessions revoked, factors removed, user notified, re-enrolment forced, recovery codes invalidated" : "a single-use link goes to the person's own email address"}`);
    await this.store.audit(entry); return "ok";
  }
  /** As platform_assist_decide (0034): the stand-in applies the change through the directory's own rules. */
  async assistDecide(userId: string, id: string, approve: boolean, reason: string, at: number, entry: AuditRow): Promise<AssistAnswer> {
    if (!this.elevatedSuper(userId, at)) throw new UpstreamError("db.platform_assist_decide", "42501", 403, "an elevated platform super admin is required");
    const a = this.dir.requests.find((x) => x.id === id && isAssisted(x.approverRoles) && isAssistRequest(x));
    if (!a || a.status !== "Pending") return "not-found";
    const sys = (action: string, target: string, actor = "System"): AuditRow => ({ at, actor, action, target, cat: "Access", space: "ws", ip: "database", tenantId: a.tenantId });
    if (a.expiresAt <= at) { a.status = "Expired"; await this.store.audit(sys(`approval.${a.kind}.expired`, `${a.title} (${a.id})`)); return "expired"; }
    if ((await this.dir.admins(a.tenantId)).some((x) => x !== a.requestedBy && !a.forbid.includes(x))) return "has-approver";
    const why = reason.trim(); const P = "Platform";
    if (!approve) {
      a.status = "Rejected"; a.decidedReason = why;
      await this.store.audit(sys(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); platform-assisted; reason: ${why}`, P)); await this.store.audit(entry); return "ok";
    }
    const applied = await this.dir.applyAssisted(a, at, (action, target) => sys(action, target, P));
    if (!applied) return "conflict";
    a.votes.push({ by: userId, byName: await this.person(userId), at, reason: why }); a.status = "Approved"; a.decidedReason = why;
    await this.store.audit(sys(`approval.${a.kind}.approved`, `${a.title} (${a.id}); platform-assisted; reason: ${why}`, P));
    await this.store.audit(sys(applied.action, `${applied.target}; requested by the company, approved by Selvara platform staff (platform-assisted)`, P));
    await this.store.audit(entry); return "ok";
  }
  async pendingApproval(_userId: string, kind: PlatformKind, subject: string, at: number) { return this.requests.some((a) => a.kind === kind && a.subject === subject && a.status === "Pending" && a.expiresAt > at); }
  async requestApproval(userId: string, a: NewPlatformApproval, at: number, entry: AuditRow) {
    const id = `c0000000-0000-4000-8000-${String(this.requests.length + 1).padStart(12, "0")}`;
    this.requests.unshift({ id, kind: a.kind, title: a.title, subject: a.subject, payload: a.payload, needs: 1, approverRoles: ["super"], forbid: a.forbid ?? [], requestedBy: userId, requestedByName: await this.person(userId), status: "Pending", createdAt: at, expiresAt: at + a.ttlMs, votes: [] });
    await this.store.audit({ ...entry, target: `${entry.target} (${id})` }); return id;
  }
  async approvals() { return structuredClone(this.requests.slice(0, 200)); } // as the database: the newest 200
  async approval(_userId: string, id: string) { const a = this.requests.find((x) => x.id === id); return a ? structuredClone(a) : null; }
  async decideApproval(actor: { id: string; role: string }, id: string, approve: boolean, reason: string, at: number, log: Log, extra?: ApplyExtra): Promise<Outcome> {
    const a = this.requests.find((x) => x.id === id);
    if (a && a.status === "Pending" && a.expiresAt <= at) { a.status = "Expired"; await this.store.audit(log(`approval.${a.kind}.expired`, `${a.title} (${a.id})`)); }
    const no = refuse(a, actor, at); if (no || !a) return no!;
    if (!approve) { a.status = "Rejected"; a.decidedReason = reason; a.rejectedBy = await this.person(actor.id); await this.store.audit(log(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`)); return { ok: true, status: "Rejected" }; }
    if (!this.elevatedSuper(actor.id, at)) return { ok: false, code: 409, error: CONFLICT["42501"] };
    const p = a.payload; const who = await this.person(actor.id); const by = `requested by ${a.requestedByName}, approved by ${names(a, who)}`;
    let after: () => Promise<void>;
    if (!COMPANY_KINDS.includes(a.kind)) {
      if (!extra) return { ok: false, code: 409, error: "This request cannot be applied here." };
      const approvers = names(a, who); // before this vote is added, as the database path reads it
      a.votes.push({ by: actor.id, byName: who, at, reason }); a.status = "Approved"; a.decidedReason = reason;
      // the change runs as the database's decision runs it: in the decision's transaction, which holds its connection (connGuard.ts)
      try { await holding({ owner: null, what: "a platform decision (d.plat.decideApproval)", tenantId: null, userId: actor.id, handle: PLATFORM_DECISION, chains: new Set() }, () => extra(null, a, approvers)); }
      catch (e) { const m = refusal(e); if (!m) throw e; a.votes.pop(); a.status = "Pending"; delete a.decidedReason; return { ok: false, code: 409, error: m }; }
      await this.store.audit(log(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`));
      return { ok: true, status: "Approved" };
    }
    if (a.kind === "platform-company-create") {
      if ([...this.dir.companies.values()].some((c) => c.ref === p.ref)) return { ok: false, code: 409, error: CONFLICT["23505"] };
      after = async () => {
        const tid = this.dir.addCompany(String(p.ref), String(p.name));
        this.dir.invites.unshift({ tenantId: tid, id: `d0000000-0000-4000-8000-${String(this.dir.invites.length + 1).padStart(12, "0")}`, email: String(p.adminEmail), role: "admin", status: "Pending", invitedBy: a.requestedByName, invitedById: a.requestedBy, createdAt: at, expiresAt: at + 72 * 3600_000, approvalId: a.id, tokenHash: null });
        await this.store.audit({ ...log("tenant.created", `${p.ref}: ${p.name}; first admin invited: ${p.adminEmail}`), actor: "Platform", actorId: null, tenantId: tid, space: "ws" });
        await this.store.audit(log("platform.company.created", `${p.ref}: ${p.name}; first admin invited: ${p.adminEmail}; ${by}`));
      };
    } else if (a.kind === GOVERNANCE_KIND) { // as platform_set_governance (0035)
      const c = this.dir.companies.get(String(p.companyId));
      if (!c || c.status === "Closed") return { ok: false, code: 409, error: "The company is closed. Reject this request." };
      after = async () => {
        const before = this.dir.govPlatform.get(c.id)?.tier ?? "standard"; const locks = (p.locks ?? {}) as Record<string, string>;
        this.dir.govPlatform.set(c.id, { tier: p.tier === "regulated" ? "regulated" : "standard", locks: { ...locks } });
        await this.store.audit({ ...log("governance.platform.changed", `Plan tier ${before} → ${p.tier}; locked: ${Object.keys(locks).sort().join(", ") || "none"}; set by Selvara platform staff (${a.id})`), actor: "Platform", actorId: null, tenantId: c.id, space: "ws", ip: "database" });
        await this.store.audit(log("platform.company.governance_set", governanceText(p, by)));
      };
    } else if (a.kind === REINVITE_KIND) { // as platform_reinvite_first_admin (0031)
      const c = this.dir.companies.get(String(p.companyId)); const e = String(p.adminEmail).trim().toLowerCase();
      const staffEmail = await this.store.profileByEmail(e); if (staffEmail && this.dir.staff.has(staffEmail.id)) return { ok: false, code: 409, error: CONFLICT["22023"] };
      const no = !c || c.status !== "Active" ? "not-active" : this.dir.memberships.some((m) => m.tenantId === c.id && m.role === "admin" && m.status === "Active") ? "has-admin"
        : openInviteIn(this.dir.invites, c.id, e, at); // 0031's 'pending-invite', told apart as 0032 does
      if (no || !c) return { ok: false, code: 409, error: REINVITE_REFUSED[no ?? "not-active"] };
      after = async () => {
        for (const i of this.dir.invites) if (i.tenantId === c.id && i.status === "Pending" && i.expiresAt <= at) i.status = "Expired";
        this.dir.invites.unshift({ tenantId: c.id, id: `d0000000-0000-4000-8000-${String(this.dir.invites.length + 1).padStart(12, "0")}`, email: e, role: "admin", status: "Pending", invitedBy: a.requestedByName, invitedById: a.requestedBy, createdAt: at, expiresAt: at + 72 * 3600_000, approvalId: a.id, tokenHash: null });
        await this.store.audit({ ...log("tenant.admin_invited", `${c.ref}: no active admin; new first admin invited: ${e}`), actor: "Platform", actorId: null, tenantId: c.id, space: "ws" });
        await this.store.audit(log("platform.company.admin_invited", reinviteText(p, by)));
      };
    } else {
      const to = a.kind === "platform-company-suspend" ? "Suspended" : "Active"; const c = this.dir.companies.get(String(p.companyId));
      const closing = c && this.pstore ? (await this.pstore.tx(CLOSE_SYSTEM, at, (t) => t.get<{ status: string }>(CLOSURE_REC, c.id), { read: true }))?.data.status === "Window" : false; // as 0022
      if (!c || c.status === to || c.status === "Closed" || closing) return { ok: false, code: 409, error: `The company is no longer ${to === "Suspended" ? "active" : "suspended"}. Reject this request.` };
      after = async () => {
        c.status = to;
        await this.store.audit({ ...log(to === "Suspended" ? "tenant.suspended" : "tenant.reactivated", `${p.ref}; reason: ${p.reason}`), actor: "Platform", actorId: null, tenantId: c.id, space: "ws" });
        await this.store.audit(log(to === "Suspended" ? "platform.company.suspended" : "platform.company.reactivated", `${p.ref}; reason: ${p.reason}; ${by}`));
      };
    }
    a.votes.push({ by: actor.id, byName: who, at, reason }); a.status = "Approved"; a.decidedReason = reason;
    await this.store.audit(log(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`));
    await after(); return { ok: true, status: "Approved" };
  }
  async withdrawApproval(actor: { id: string; role: string }, id: string, _at: number, log: Log, approved = false): Promise<Outcome> {
    const a = this.requests.find((x) => x.id === id); if (!a) return { ok: false, code: 404, error: "Request not found." };
    const why = withdrawBlock({ key: actor.id, base: actor.role }, approved && a.status === "Approved" ? { ...a, status: "Pending" } : a); if (why) return { ok: false, code: a.status !== "Pending" ? 409 : 403, error: why };
    a.status = "Withdrawn"; await this.store.audit(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`)); return { ok: true, status: "Withdrawn" };
  }
  async adminInviteLink(userId: string, companyId: string, tokenHash: string, at: number, entry: AuditRow) {
    if (!this.elevatedSuper(userId, at)) return null;
    const i = this.dir.invites.find((x) => x.tenantId === companyId && x.role === "admin" && x.status === "Pending" && x.expiresAt > at && x.approvalId && this.requests.some((r) => r.id === x.approvalId && (r.kind === "platform-company-create" || r.kind === REINVITE_KIND)));
    if (!i) return null;
    i.tokenHash = tokenHash; i.linkAt = at; await this.store.audit(entry); return { email: i.email, expiresAt: i.expiresAt };
  }
  async auditLog(_userId: string, limit: number) {
    return (this.store as unknown as { auditLog: AuditRow[] }).auditLog.map((x, i) => ({ x, i })).filter(({ x }) => !x.tenantId).reverse().slice(0, limit)
      .map(({ x, i }) => ({ seq: i + 1, at: x.at, actor: x.actor, action: x.action, target: x.target, ip: x.ip, ...this.sealOf(x) }));
  }
  async auditPage(_userId: string, q: AuditPageQuery) {
    return (this.store as unknown as { auditLog: AuditRow[] }).auditLog.map((x, i) => ({ x, seq: i + 1 })).filter(({ x, seq }) => !x.tenantId && x.at >= q.from && x.at < q.to && (q.before === null || seq < q.before) && (!q.action || x.action === q.action))
      .reverse().slice(0, q.limit).map(({ x, seq }) => ({ seq, at: x.at, actor: x.actor, action: x.action, target: x.target, ip: x.ip, ...this.sealOf(x) }));
  }
  async superAdmins() { return [...this.dir.staff.entries()].filter(([, r]) => r === "super").map(([id]) => id); }
  /** As audit_checkpoint_heads (0023): every chain with entries, platform first, then by company code. */
  async schedulerTenants() { // as 0036: every active company
    return [...this.dir.companies.values()].filter((c) => c.status === "Active").map((c) => c.id).sort();
  }
  async jobLog(action: "system.job.run" | "system.job.failed", target: string, at: number) {
    await this.store.audit({ at, actor: "System", actorId: null, tenantId: null, action, target: target.slice(0, 1000), cat: "System", space: "admin", ip: "system" });
  }
  private jobRuns: LastRuns = { last: null, daily: null };
  async recordRun(run: SchedulerRun) { this.jobRuns = { last: structuredClone(run), daily: run.daily ? structuredClone(run) : this.jobRuns.daily }; }
  async lastRuns() { return lastRunsOf(structuredClone(this.jobRuns)); }
  async evidenceRequestTenants() { // as 0027: active companies with a request waiting for its assignee
    const rows = this.ws instanceof MemoryWsStore ? [...this.ws.rows.values()] : [];
    const ids = new Set(rows.filter((r) => r.kind === "evidence-request" && !r.deleted && ["Open", "Rejected"].includes(String((r.data as { status?: unknown }).status))).map((r) => r.tenantId));
    return [...ids].filter((id) => this.dir.companies.get(id)?.status === "Active").sort();
  }
  async checkpointHeads() {
    const st = this.store as MemoryStore; const ref = (scope: string) => (scope === "platform" ? "platform" : this.dir.companies.get(scope)?.ref ?? scope);
    return [...st.heads].filter(([, h]) => h.n > 0).map(([scope, h]) => ({ scope, companyRef: ref(scope), n: h.n, hash: h.hash }))
      .sort((a, b) => Number(a.scope !== "platform") - Number(b.scope !== "platform") || a.companyRef.localeCompare(b.companyRef) || a.scope.localeCompare(b.scope));
  }
  /** As 0048: where each chain's check stands, one step of it, and the lines of a checkpoint the chains no longer contain. */
  chainState = new Map<string, { tail?: ExpectedHead; tailAt?: number; full?: ExpectedHead; fullAt?: number; broken?: ChainBroken; acceptedAt?: number }>();
  private closed(scope: string) { return this.dir.companies.get(scope)?.status === "Closed"; }
  async auditChainDue() {
    const st = this.store as MemoryStore; const all = [...new Set([...[...st.heads].filter(([, h]) => h.n > 0).map(([k]) => k), ...this.chainState.keys()])].filter((k) => st.heads.has(k) || !this.closed(k));
    return all.map((scope): ChainDue => { const s = this.chainState.get(scope); return { scope, companyRef: this.dir.companies.get(scope)?.ref ?? scope, tailAt: s?.tailAt ?? null, fullAt: s?.fullAt ?? null, fullOpen: !!s?.full, broken: s?.broken ?? null, acceptedAt: s?.acceptedAt ?? null }; });
  }
  async auditChainStep(scope: string, full: boolean, max: number, now: number) {
    const st = this.store as MemoryStore; const s = { ...(this.chainState.get(scope) ?? {}) }; const whole = full || !s.tail;
    if (s.broken) return { firstBad: s.broken.n, reason: s.broken.reason, entries: 0, done: false };
    const place = (whole ? s.full : s.tail) ?? { n: 0, hash: "0".repeat(64) }; let w = st.auditWalk(scope, place, max);
    if (whole && w.done && s.tail?.n) { const a = st.auditStatus(scope, s.tail).anchor!; if (!a.contained) w = { ...w, firstBad: s.tail.n, reason: a.reason, done: false }; }
    if (w.firstBad === null) {
      if (!whole) s.tail = w.at; else if (w.done) { delete s.full; s.tail = w.at; s.fullAt = now; } else s.full = w.at;
      if (w.done) s.tailAt = now;
    } else s.broken = { n: w.firstBad, reason: w.reason ?? "entry", at: now };
    this.chainState.set(scope, s); return { firstBad: w.firstBad, reason: w.reason, entries: w.entries, done: w.done };
  }
  async auditChainAnchors(heads: CheckpointHead[], now: number) {
    const st = this.store as MemoryStore;
    return heads.filter((h) => st.heads.has(h.scope) || !this.closed(h.scope)).flatMap((h): ChainAnchorMiss[] => {
      const a = st.auditStatus(h.scope, h).anchor!; if (a.contained) return [];
      const s = this.chainState.get(h.scope) ?? {}; this.chainState.set(h.scope, { ...s, broken: s.broken ?? { n: h.n, reason: `checkpoint: ${a.reason}`, at: now } });
      return [{ scope: h.scope, companyRef: h.companyRef, n: h.n, reason: a.reason }];
    });
  }
  async auditChainClear(_q: Tx | null, deciderId: string, scope: string, foundAt: number, at: number) {
    if (!this.elevatedSuper(deciderId, at)) throw new UpstreamError("db.audit_chain_check_clear", "42501", 403, "an elevated platform super admin is required");
    if (this.chainState.get(scope)?.broken?.at !== foundAt) return false;
    const h = (this.store as MemoryStore).heads.get(scope); this.chainState.set(scope, { acceptedAt: at, ...(h ? { tail: { n: h.n, hash: h.hash } } : {}) }); return true;
  }
  /** As platform_audit_checkpoint_check (0023). */
  async checkCheckpoint(_userId: string, heads: CheckpointHead[]) {
    const st = this.store as MemoryStore;
    return heads.map((h): CheckpointLineResult => {
      const companyStatus = h.scope === "platform" ? null : this.dir.companies.get(h.scope)?.status ?? null;
      if (!st.heads.has(h.scope)) return { ...h, contained: false, reason: "no-chain", companyStatus };
      const c = st.auditStatus(h.scope, { n: h.n, hash: h.hash }); const reason = lineReason(c.anchor, c.firstBad, h.n);
      return { ...h, contained: reason === "ok", reason, chain: { firstBad: c.firstBad, reason: c.reason }, companyStatus };
    });
  }
  async verifyAudit() { return (this.store as MemoryStore).auditStatus?.("platform").firstBad ?? null; }
  async auditHead(_userId: string, at: number) { return { scope: "platform", ...((this.store as MemoryStore).auditHead?.("platform") ?? { n: 0, hash: "0".repeat(64) }), at: isoUtc(at) }; }
  async checkAudit(_userId: string, expect: ExpectedHead | null) { return (this.store as MemoryStore).auditStatus("platform", expect); }
  /** The stand-in does what erase_person does to the data it keeps (profiles, credentials, the audit list); workspace records are covered
   *  by the database tests. */
  async erasePerson(userId: string, person: string, pseudonym: string) {
    if (!this.live(userId, Date.now())) throw new PassThroughErasure("an elevated platform super admin is required", "42501");
    const st = this.store as unknown as import("./memory").MemoryStore; const p = st.profiles.get(person);
    if (!p) throw new PassThroughErasure("no such person", "P0002");
    if (p.status === "Erased") throw new PassThroughErasure("already erased", "55000");
    if (this.dir.memberships.some((m) => m.userId === person && (m.status === "Active" || m.status === "Suspended"))) throw new PassThroughErasure("still a member", "55000");
    if (this.dir.staff.has(person)) throw new PassThroughErasure("active platform staff", "55000");
    // GAP-070, as audit_redact_person (0031): whole words only, in the logs of the companies the person belonged to or was invited to and in
    // the platform's own log; an entry the person made in any log; each log then records the numbers of its redacted entries
    let n = 0; const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const word = (x: string, g: boolean) => new RegExp(`(?<![\\p{L}\\p{N}_])(?<![\\p{L}\\p{N}_][.+-])${esc(x)}(?![\\p{L}\\p{N}_])(?![.+-][\\p{L}\\p{N}_])`, g ? "giu" : "iu");
    const terms = [p.email, p.person].map((x) => x.trim()).filter((x) => x.length >= 3).sort((a, b) => b.length - a.length);
    const scopes = new Set([...this.dir.memberships.filter((m) => m.userId === person).map((m) => m.tenantId), ...this.dir.invites.filter((i) => i.email.toLowerCase() === p.email.toLowerCase()).map((i) => i.tenantId)]);
    const done = new Map<string, number[]>();
    for (const e of st.auditLog) {
      const hit = e.actorId === person || ((!e.tenantId || scopes.has(e.tenantId)) && terms.some((x) => word(x, false).test(e.target)));
      if (!hit) continue;
      if (e.actorId === person) { e.actor = pseudonym; e.ip = ""; }
      for (const x of terms) e.target = e.target.replace(word(x, true), x.includes("@") ? "[erased address]" : pseudonym);
      n++; const k = e.tenantId ?? "platform"; const cn = this.sealOf(e).chainN; if (cn !== null) done.set(k, [...(done.get(k) ?? []), cn]);
    }
    for (const [k, nums] of [...done.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const list = [...nums].sort((a, b) => a - b); const more = Math.max(list.length - 200, 0);
      await this.store.audit({ at: Date.now(), actor: "Platform", actorId: null, tenantId: k === "platform" ? null : k, action: "privacy.audit.redacted", cat: "Access", space: k === "platform" ? "admin" : "ws", ip: "system",
        target: `${pseudonym}: entries ${list.slice(0, 200).join(", ")}${more ? ` and ${more} more` : ""} redacted (names and addresses replaced, salts removed)` });
    }
    for (const [k, s] of st.sessions) if (s.userId === person) st.sessions.delete(k);
    st.passkeys = st.passkeys.filter((x) => x.userId !== person); st.recovery = st.recovery.filter((x) => x.userId !== person); st.notices = st.notices.filter((x) => x.userId !== person);
    Object.assign(p, { person: pseudonym, email: `erased-${person.replace(/-/g, "")}@erased.invalid`, status: "Erased", decidedBy: undefined, reason: undefined });
    return { auditEntries: n, records: 0, companies: new Set(this.dir.memberships.filter((m) => m.userId === person).map((m) => m.tenantId)).size };
  }
  /** The stand-in records a run and applies the same switch (settings and the 30 days); what is past its period is covered by the
   *  database tests of 0017, so its report is empty. */
  pstore?: PlatStore; /** GAP-077: the workspace records' stand-in, for a closed company's deletion. */ ws?: unknown; private runs = 0;
  async closeCompany(_q: Tx | null, deciderId: string, tenantId: string, approvalId: string, at: number) {
    if (!this.elevatedSuper(deciderId, at)) throw new UpstreamError("db.platform_close_company", "42501", 403, "an elevated platform super admin is required");
    if (memoryApprovedAt(this, tenantId, approvalId) === null) throw new UpstreamError("db.platform_close_company", "42501", 403, "closure refused");
    const c = this.dir.companies.get(tenantId); if (!c) throw new UpstreamError("db.platform_close_company", "P0002", 404, "no such company");
    if (c.status === "Closed") throw new UpstreamError("db.platform_close_company", "55000", 409, "the company is already closed");
    const open = this.pstore ? await this.pstore.tx(CLOSE_SYSTEM, at, (t) => t.get<{ status: string }>(CLOSURE_REC, tenantId), { read: true }) : null;
    if (open?.data.status === "Window") throw new UpstreamError("db.platform_close_company", "55000", 409, "a closure is already open");
    const prev = c.status; c.status = "Suspended";
    await this.store.audit({ at, actor: "Platform", actorId: null, tenantId, action: "tenant.closing", target: `${c.ref}: closure approved; access suspended; admins and owners may export the data for 30 days, then it is deleted`, cat: "Access", space: "ws", ip: "database" });
    return prev;
  }
  async cancelCompanyClose(_q: Tx | null, deciderId: string, tenantId: string, approvalId: string, at: number) {
    if (!this.elevatedSuper(deciderId, at)) throw new UpstreamError("db.platform_cancel_company_close", "42501", 403, "an elevated platform super admin is required");
    const a = this.requests.find((x) => x.id === approvalId && x.kind === CANCEL_CLOSE_KIND && x.status === "Approved" && x.payload.companyId === tenantId);
    if (!a || !a.votes.some((v) => v.by !== a.requestedBy)) throw new UpstreamError("db.platform_cancel_company_close", "42501", 403, "cancellation refused");
    const rec = this.pstore ? await this.pstore.tx(CLOSE_SYSTEM, at, (t) => t.get<{ status: string; previousStatus: string }>(CLOSURE_REC, tenantId), { read: true }) : null;
    if (rec?.data.status !== "Window") throw new UpstreamError("db.platform_cancel_company_close", "55000", 409, "no closure is open");
    const c = this.dir.companies.get(tenantId)!; const back = rec.data.previousStatus === "Suspended" ? "Suspended" : "Active";
    if (c.status === "Suspended") c.status = back;
    await this.store.audit({ at, actor: "Platform", actorId: null, tenantId, action: "tenant.closure_cancelled", target: `${c.ref}: closure cancelled; status ${back}`, cat: "Access", space: "ws", ip: "database" });
    return back;
  }
  async companyHolds() { // as 0047
    return new Map([...this.dir.companies.keys()].map((id): [string, string[]] => [id, heldKinds(this.dir.retention.get(id)).sort()]).filter(([, k]) => k.length > 0));
  }
  async closingAccess(userId: string, at: number) {
    if (!this.pstore) return [];
    const recs = await this.pstore.tx(CLOSE_SYSTEM, at, (t) => t.list<{ status: string; approvalId: string }>(CLOSURE_REC), { read: true });
    const out: import("./closure").ClosingAccess[] = [];
    for (const r of recs) {
      const c = this.dir.companies.get(r.id); if (r.data.status !== "Window" || c?.status !== "Suspended") continue;
      const m = this.dir.memberships.find((x) => x.tenantId === r.id && x.userId === userId && x.status === "Active" && (x.role === "admin" || x.role === "owner")); if (!m) continue;
      const approved = memoryApprovedAt(this, r.id, r.data.approvalId); if (approved === null || approved + EXPORT_WINDOW_MS <= at) continue;
      out.push({ tenantId: c.id, ref: c.ref, name: c.name, role: m.role, exportUntil: approved + EXPORT_WINDOW_MS });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  async deleteClosedCompany(tenantId: string, at: number) { return memoryDeleteCompany(this, this.dir, this.store as MemoryStore, this.ws, tenantId, at); }
  async retentionPurge(now: number) {
    const ps = this.pstore; if (!ps) throw new Error("the stand-in needs the platform store");
    // the companies' evidence periods, which the database reads inside its own function, are read before the stand-in's unit of work
    const periods = new Map<string, ReturnType<typeof resolveRetention>[number]>();
    if (this.ws instanceof MemoryWsStore) for (const c of this.dir.companies.values()) periods.set(c.id, resolveRetention(await this.dir.retentionOf(c.id)).find((x) => x.id === "evidence")!);
    return ps.tx(PURGE_SYSTEM, now, async (t) => {
      const s = await purgeState(t);
      const block = s.settings?.deletion !== "on" ? NOT_ON : s.deletionFrom === null || now < s.deletionFrom ? "the first 30 days are report-only" : null;
      const id = `PR-${now}-${++this.runs}`;
      const report: PurgeReport = { id, at: now, mode: block ? "report" : "delete", due: 0, deleted: 0, files: 0, companies: [],
        platform: { months: 12, sessions: 0, notices: 0, cspReports: 0, expired: 0, deleted: !block } };
      // 0026 (WS10, decision D13), as the database does it: files of earlier evidence versions removed from use longer ago than the company's
      // evidence period; skipped under a legal hold; reported, and deleted only when deletion is on. The rest of the purge is the database's.
      const paths: string[] = [];
      const rows = this.ws instanceof MemoryWsStore ? this.ws.rows : null;
      for (const c of rows ? this.dir.companies.values() : []) {
        const ev = periods.get(c.id)!;
        const cut = new Date(now); cut.setUTCMonth(cut.getUTCMonth() - ev.months); const day = cut.toISOString().slice(0, 10);
        let due = 0, deleted = 0;
        for (const r of rows!.values()) {
          if (r.tenantId !== c.id || r.kind !== "evidence" || r.deleted) continue;
          const data = r.data as { retained?: { path?: string; removedAt?: string }[] }; const old = (data.retained ?? []).filter((f) => String(f.removedAt ?? "").slice(0, 10) < day);
          if (!old.length) continue; due += old.length;
          if (block || ev.hold) continue;
          data.retained = (data.retained ?? []).filter((f) => !old.includes(f)); r.version += 1; r.updated = now; deleted += old.length;
          for (const f of old) if (f.path && f.path.startsWith(`${c.id}/`)) paths.push(f.path);
        }
        if (!due) continue;
        report.due += ev.hold ? 0 : due; report.deleted += deleted;
        report.companies.push({ tenantId: c.id, ref: c.ref, name: c.name, held: ev.hold ? ["evidence"] : [], kinds: { evidence: { months: ev.months, held: !!ev.hold, due, deleted } } });
        if (deleted) await this.store.audit({ at: now, actor: "System", actorId: null, tenantId: c.id, action: "retention.purged", target: `evidence: ${deleted} file(s) of earlier evidence versions deleted, removed from use more than ${ev.months} months ago`, cat: "Data", space: "ws", ip: "system" });
      }
      report.files = paths.length;
      await t.insert("purge-run", id, null, report);
      await t.audit("retention.purge.run", `${id}: ${block ? "report only" : "delete"}; ${report.due} past their period, ${report.deleted} deleted, ${paths.length} file(s) to remove`, "Data");
      return { report, block, paths };
    });
  }
  /** As platform_mfa_reset_people (0050). */
  async mfaResetPeople() {
    const out = []; const active = this.dir.memberships.filter((x) => x.status === "Active");
    for (const m of active) {
      if (m.role !== "admin" && m.role !== "owner" && !(await this.dir.inSeveralCompanies(m.userId))) continue;
      const c = this.dir.companies.get(m.tenantId); const p = await this.store.profileById(m.userId); if (!c || !p || c.status === "Closed") continue;
      out.push({ tenantId: c.id, ref: c.ref, company: c.name, userId: p.id, person: p.person, email: p.email, role: m.role });
    }
    return out;
  }
}

/** The stand-in's refusals carry the database's error codes, as UpstreamError does for Postgres. */
export class PassThroughErasure extends Error { constructor(message: string, public code: string) { super(message); } }
