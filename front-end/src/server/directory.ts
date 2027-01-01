/* Server-only. Companies, memberships, platform staff and per-company settings (migrations 0003 and 0004). The production directory runs every
   query as `selvara_app` inside a transaction that carries the person and, where one is chosen, the company (db.ts), so row level security
   refuses another company's rows even if a query here forgot its filter. Changes write their audit entry in the same transaction.
   MemoryDirectory is the stand-in for the server tests. */
import { companyGovernanceOf, DEFAULT_PLATFORM, effective, labelOf, NO_GOVERNANCE, platformGovernanceOf, settingDef, validValue, withinLimit, withSetting, type CompanyGovernance, type PlatformGovernance, type SettingValue } from "@/lib/governance";
import { resolveRetention, retentionDef, type RetentionSettings } from "@/lib/retention";
import { approvalBlock, INVITE_TTL_H, isAssistedSetting, isDesignation, OWNER_KEEPS_ADMIN, successorOf, withdrawBlock, type Designation } from "@/lib/rules";
import { approvalRecordedText } from "@/lib/requestReason";
import { trustedNetBlock } from "@/lib/trustedNets";
import { canHoldDuties, dutyChangeBlock, DUTY_LABEL, isDuty } from "@/lib/duties";
import { guardStandIn } from "./connGuard";
import { UpstreamError } from "./errors";
import type { MemoryStore } from "./memory";
import type { CompanyDomain, DomainStatus } from "@/lib/ssoDomains";
import type { Db, Tx } from "./db";
import type { AuditRow, Store } from "./types";

export interface Company { id: string; ref: string; name: string }
export type MemberStatus = "Pending" | "Active" | "Suspended" | "Removed";
export interface Membership { company: Company; role: string; status: MemberStatus }
export interface MemberRow { userId: string; person: string; email: string; role: string; status: MemberStatus; since: number; decidedAt?: number; /** Company Owner or deputy (0034). */ designation?: Designation | null; /** Extra duties (0037). */ duties?: string[]; /** Last sign-in or session start (0038; UTC ms). */ lastActive?: number; /** BP-028: why they are suspended (Suspended only; since `decidedAt`). */ reason?: string; /** Their manager's user id (0044). */ manager?: string | null }
/** The addresses of people who left the company (the leavers check). */
export interface Leavers { emails: string[]; /** BP-020: their names, for the AI PII blocker */ names: string[]; cut: boolean }
export interface Lockout { preset: string; custom?: { attempts: number; minutes: number } }
export type PlatformRole = "super" | "support";
export type ApprovalStatus = "Pending" | "Approved" | "Rejected" | "Withdrawn" | "Expired";
export interface ApprovalVote { by: string; byName: string; at: number; reason: string }
/** A four-eyes request in a company (approvals and approval_votes, migration 0003). `subject` is the member's id (team-role) or email (team-invite). */
export interface ApprovalRow { id: string; kind: string; title: string; subject: string | null; payload: Record<string, unknown>; needs: number; approverRoles: string[]; forbid: string[]; requestedBy: string; requestedByName: string; status: ApprovalStatus; createdAt: number; expiresAt: number; decidedReason?: string; /** Who rejected it (their name now); unknown for an older one. */ rejectedBy?: string; votes: ApprovalVote[] }
export interface NewApproval { kind: "team-role" | "team-invite" | "team-owner" | "team-setting" | "team-duty" | "team-retention" | "team-hold" | "team-network" | "team-resume"; title: string; subject: string; payload: Record<string, unknown>; needs: 1 | 2; approverRoles: string[]; forbid: string[]; ttlMs: number }
/** GAP-064: one of a company's trusted office networks, approved by a second company admin (migration 0029; lib/trustedNets.ts). */
export interface TrustedNetRow { id: string; net: string; label: string; requestedBy: string; approvedBy: string; at: number }
export type InvitationStatus = "Pending" | "Accepted" | "Revoked" | "Expired";
export interface InvitationRow { id: string; email: string; role: string; status: InvitationStatus; invitedBy: string; createdAt: number; expiresAt: number; linkAt?: number; approvalId?: string }
/** The result of a decision: done, or refused with the HTTP status and the reason (404 for another company's request, never 403). */
export type Outcome = { ok: true; status: ApprovalStatus } | { ok: false; code: 403 | 404 | 409; error: string };
/** What a domain check records (SSO phase S1). */
export interface DomainCheck { status: DomainStatus; failures: number; verifiedAt: number | null; lastCheckAt: number }
/** Builds an audit entry for the acting person (core.ts knows the name, address and company). */
export type Log = (action: string, target: string) => AuditRow;

export interface Directory {
  /** The person's platform role, if they are active platform staff. */
  platformRole(userId: string): Promise<PlatformRole | null>;
  /** The active companies the person is an active member of, by name. */
  companiesOf(userId: string): Promise<{ company: Company; role: string }[]>;
  /** Whether the person is still a member of any company, active or suspended (BP-028): not offboarded, so not erased (erasure.ts). */
  holdsMembership(userId: string): Promise<boolean>;
  /** Whether the person is an active member of a company whose workspace is paused: suspended, or closing (which suspends it). */
  inPausedCompany(userId: string): Promise<boolean>;
  /** The names of the companies in which the person's membership is suspended, for the person themselves once they have proved who they are. */
  suspendedIn(userId: string): Promise<string[]>;
  /** Whether the person belongs to more than one company, counting every membership that can come back: active or suspended, in a company
   *  that is not closed (a suspended or closing company may be opened again). One that ended, or was never accepted, does not count. */
  inSeveralCompanies(userId: string): Promise<boolean>;
  /** The person's membership in one company (any status), or null. `actorId`: read for a member of that company who is acting (the
   *  company's memberships are theirs to read), so that from inside their workspace unit of work it joins it (Db.within; connGuard.ts). */
  membership(tenantId: string, userId: string, actorId?: string): Promise<Membership | null>;
  /** The id of the active company with this code, or null. */
  companyByCode(code: string): Promise<string | null>;
  /** Adds a pending membership (or reopens a removed one). False when the person already has one. */
  requestToJoin(tenantId: string, userId: string, at: number, entry: AuditRow): Promise<boolean>;
  /** Every member of the company (with this status, when given), by name: rules, jobs and notices read them, so none is ever left out. A page
   *  that lists people shows the first MEMBER_LIST_MAX of them. */
  members(tenantId: string, actorId: string, status?: MemberStatus): Promise<MemberRow[]>;
  /** Active members whose address is in none of these domains, by name (server/sso/enforce.ts). */
  membersOutside(tenantId: string, domains: readonly string[]): Promise<{ name: string; email: string }[]>;
  /** BP-008: who left the company, newest first (an integration's leavers check). A rejected request to join is not a leaver, unless the
   *  row shows the person was a member at some time. `cut`: more than LEAVERS_MAX left, so the list is not all of them. */
  leavers(tenantId: string, actorId: string): Promise<Leavers>;
  /** The person with this address whose membership ended, and when (`at` null: they asked to join again, which waits or was declined), or null: a member, active or
   *  suspended, someone who never was one, or nobody. A declined request to join is no membership (as `leavers`). */
  leftMember(tenantId: string, actorId: string, email: string): Promise<{ id: string; at: number | null } | null>;
  /** Decides a pending membership. False when it is no longer pending. */
  decide(tenantId: string, actorId: string, userId: string, to: "Active" | "Removed", reason: string, at: number, entry: AuditRow): Promise<boolean>;
  /** The company's own lockout setting (standard when none is stored). */
  lockoutOf(tenantId: string, actorId: string): Promise<Lockout>;
  /** Lockout settings of every company the person is an active member of. */
  lockoutsOf(userId: string): Promise<Lockout[]>;
  setLockout(tenantId: string, actorId: string, lockout: Lockout, at: number, entry: AuditRow): Promise<void>;
  /** EDGE-20: the email domains this company accepts requests to join from (empty: any; migration 0013) and its name. Read without a
   *  signed-in person, for a request to join that named the company's code. */
  joinPolicy(tenantId: string): Promise<{ domains: string[]; company: string }>;
  /** The company's status (Active, Suspended or Closed), read in its own context without a person (vendor portal visitors), or null. */
  companyStatus(tenantId: string): Promise<string | null>;
  setJoinDomains(tenantId: string, actorId: string, domains: string[], at: number, entry: AuditRow): Promise<void>;
  /** EDGE-19: the company's stored retention settings and legal holds (migration 0016; lib/retention.ts resolves them against the defaults). */
  /** Migration 0035: the company's governance settings and what the platform set for it (tier, locks). */
  governanceOf(tenantId: string, actorId: string): Promise<{ company: CompanyGovernance; platform: PlatformGovernance }>;
  /** Writes the company's governance document (a tightening, or the delegates), with its entry, in one transaction. */
  setGovernance(tenantId: string, actorId: string, next: CompanyGovernance, at: number, entry: AuditRow): Promise<void>;
  retentionOf(tenantId: string, actorId: string): Promise<RetentionSettings>;
  /** Replaces one kind's stored entry (null removes it), with its audit entry, in one transaction. */
  setRetentionEntry(tenantId: string, actorId: string, kind: string, value: RetentionSettings[string] | null, at: number, entry: AuditRow): Promise<void>;
  /** GAP-064: the company's trusted office networks (migration 0029). A new one is added only by an approved team-network request. */
  trustedNets(tenantId: string, actorId: string): Promise<TrustedNetRow[]>;
  /** The trusted networks of the active companies the person is an active member of, read at sign-in before a company is chosen (the member
   *  policy of 0004, as lockoutsOf). */
  trustedNetsOf(userId: string): Promise<string[]>;
  /** Removes one at once, with its audit entry (built from the entry removed), in one transaction. Null when it is not listed. */
  removeTrustedNet(tenantId: string, actorId: string, id: string, at: number, entry: (n: TrustedNetRow) => AuditRow): Promise<TrustedNetRow | null>;
  /** SSO phase S1 (migration 0040; lib/ssoDomains.ts): the company's email domains, by name. `actorId` "" is the scheduler. */
  domains(tenantId: string, actorId: string): Promise<CompanyDomain[]>;
  /** SSO phase S2b (0042): the active company whose Verified domain this is, or null (the sign-in page has no company yet). */
  ssoTenantOfDomain(domain: string): Promise<string | null>;
  /** Adds one (Pending), with its entry, in one transaction. False when the company listed the same domain meanwhile. */
  addDomain(tenantId: string, actorId: string, row: CompanyDomain, at: number, entry: AuditRow): Promise<boolean>;
  /** Records a check: the new status, failures and times, only if the domain is still as `from` says. "taken": another company has it
   *  Verified (the database's unique rule); "changed": it changed or went meanwhile. The entry (when given) is written with it. */
  checkDomain(tenantId: string, actorId: string, id: string, from: { status: DomainStatus; failures: number }, next: DomainCheck, at: number, entry: AuditRow | null): Promise<"ok" | "taken" | "changed">;
  /** Removes one at once, with its entry (built from the row removed). Null when it is not listed. */
  removeDomain(tenantId: string, actorId: string, id: string, at: number, entry: (d: CompanyDomain) => AuditRow): Promise<CompanyDomain | null>;

  /* Role changes and invitations (slice 2c, migration 0005). */
  /** Ids of the company's active admins. */
  admins(tenantId: string, actorId: string): Promise<string[]>;
  /** Changes an active member's role from `from` to `to`. False when the member or their role changed meanwhile, or the change would leave no admin. */
  setRole(tenantId: string, actorId: string, userId: string, from: string, to: string, at: number, entry: AuditRow): Promise<boolean>;
  /** True when an unexpired request of this kind is open for this subject. */
  pendingApproval(tenantId: string, actorId: string, kind: string, subject: string, at: number): Promise<boolean>;
  requestApproval(tenantId: string, actorId: string, a: NewApproval, at: number, entry: AuditRow): Promise<string>;
  /** The company's most recent requests (100), newest first. */
  approvals(tenantId: string, actorId: string): Promise<ApprovalRow[]>;
  /** Records a vote or a rejection under a row lock; the last vote applies the change in the same transaction (or nothing happens). */
  decideApproval(tenantId: string, actor: { id: string; role: string }, id: string, approve: boolean, reason: string, at: number, log: Log): Promise<Outcome>;
  withdrawApproval(tenantId: string, actor: { id: string; role: string }, id: string, at: number, log: Log): Promise<Outcome>;
  /** The person left through the identity provider: the system withdraws every open request to give them a role or a duty, each with its entry,
   *  so none is approved for them should they be created again. Returns how many. */
  withdrawAccessRequests(tenantId: string, subject: string, log: Log): Promise<number>;
  invitations(tenantId: string, actorId: string): Promise<InvitationRow[]>;
  /** GAP-065: marks the company's pending invitations past their expiry Expired, oldest first and at most 50, each with its entry
   *  (member.invitation.expired), in one transaction. Rows another request holds are skipped. Returns how many. Its Team requests are marked
   *  by expiry.ts sweepTeam, which tells whoever asked. */
  sweepInvitations(tenantId: string, actorId: string, at: number, log: Log): Promise<number>;
  /** A new pending invitation (72 hours). Null when one is already pending for the email. */
  createInvitation(tenantId: string, actorId: string, inv: { email: string; role: string; tokenHash: string | null; approvalId?: string }, at: number, entry: AuditRow): Promise<string | null>;
  /** Replaces the invitation's link (the old one stops working). Null when it is not pending or has expired. */
  setInvitationLink(tenantId: string, actorId: string, id: string, tokenHash: string, at: number, entry: AuditRow): Promise<InvitationRow | null>;
  revokeInvitation(tenantId: string, actorId: string, id: string, at: number, entry: AuditRow): Promise<boolean>;
  /** The pending invitation with this link, in an active company, or null. */
  invitationByToken(tokenHash: string): Promise<{ id: string; tenantId: string; email: string; role: string; expiresAt: number } | null>;
  /** AUTH-31: what the invitation page shows the holder of a valid link before they accept: the company's name, the role, who invited them
   *  and when it expires. Never the invited address (typing it stays part of accepting) and no id. Migration 0046. */
  invitationContext(tokenHash: string): Promise<{ company: string; role: string; invitedBy: string; expiresAt: number } | null>;
  /** Uses the invitation: the person becomes an active member with the invited role. False when it was used, revoked or expired meanwhile, or
   *  the person is already an active member. */
  acceptInvitation(tenantId: string, userId: string, id: string, at: number, entry: AuditRow): Promise<boolean>;
  /** The company's Company Owner and deputy (0034): user ids, or null. */
  designations(tenantId: string, actorId: string): Promise<{ owner: string | null; deputy: string | null }>;
  /** Appoints the deputy (an active admin who is not the owner), replacing the current one, or clears it (`userId` null). False when the
   *  member is not an active admin, or is the owner. */
  setDeputy(tenantId: string, actorId: string, userId: string | null, at: number, entry: AuditRow): Promise<boolean>;
  /** Duties (0037): the member's role, extra duties and the company's plan tier, in one read (every workspace request, before its unit of work). */
  dutyFacts(tenantId: string, userId: string): Promise<{ role: string; duties: string[]; tier: string } | null>;
  /** Duties (0037): replaces a member's extra duties, only while they are still `from` and the member is active. */
  setDuties(tenantId: string, actorId: string, userId: string, from: string[], to: string[], at: number, entry: AuditRow): Promise<boolean>;
  /** Gap G4 (0044): sets or clears an active member's manager when it is still `from`; false when the member or the value changed. */
  setManager(tenantId: string, actorId: string, userId: string, from: string | null, to: string | null, at: number, entry: AuditRow): Promise<boolean>;
  /** Offboarding (production programme group 2): the active member leaves the company. Refused when they are its last admin. */
  removeMember(tenantId: string, actorId: string, userId: string, reason: string, at: number, entry: AuditRow): Promise<"ok" | "last-admin" | "not-active">;
  /** BP-028: an active member's access stops (status Suspended, with the reason). Refused for the last admin and the Company Owner. Called in
   *  the workspace unit of work that ends their delegations, which it joins (Db.within). */
  suspendMember(tenantId: string, actorId: string, userId: string, reason: string, at: number, entry: AuditRow): Promise<"ok" | "last-admin" | "owner" | "not-active">;
  /** BP-028: a suspended member is active again with the role they had. False when they are not suspended (any more) with that role. */
  resumeMember(tenantId: string, actorId: string, userId: string, role: string, at: number, entry: AuditRow): Promise<boolean>;
  /** SSO phase S4 (SCIM, migration 0041): the company's identity provider adds the person, or restores them after they left, as a Member
   *  (`employee`, source `scim`), decided by the system (no person). "already": they are an active member (their role is kept), or a suspended one (BP-028: only an admin resumes them). */
  /** `source` "jit" (SSO phase S3): joined at the first single sign-on (the server first checks there is no removed or suspended membership). */
  provisionMember(tenantId: string, userId: string, at: number, entry: AuditRow, source?: "scim" | "jit"): Promise<"added" | "restored" | "already">;
  /** Phase 3a (0038): records that the member was active (signed in, or opened the app), at most once an hour. */
  touchMember(tenantId: string, userId: string, at: number): Promise<void>;
  /** Phase 3a: the scheduler ends a membership that ran out (an External Auditor with no live engagement, job 18): only while it is still
   *  active with that role, decided by the system (no person). */
  expireMember(tenantId: string, userId: string, role: string, reason: string, at: number, entry: AuditRow): Promise<boolean>;
}

/** Thrown when an approved change can no longer be applied. The Postgres directory catches it inside the transaction and rolls back to a savepoint
 *  taken before the vote, so the vote and the change are undone together. */
export class ApplyConflict extends Error {}
/** An approved change the rules no longer allow at all, whoever decides it: the request is closed (Withdrawn, with `why`) instead of left open. */
export class ClosedConflict extends ApplyConflict {
  constructor(message: string, readonly why: string) { super(`${message} This request was closed.`); }
}
/** SOD_MATRIX section 23: the Company Owner keeps the admin role, so no request takes it from them, whenever it was made. */
export const OWNER_NOW = "closed: the person is now the Company Owner";
const ownerKeeps = () => new ClosedConflict(OWNER_KEEPS_ADMIN, OWNER_NOW);
const ROLE_CHANGED = "The member's role or status changed since the request, or no admin would remain. Reject this request and ask again.";
/** The request kinds Team & Rules decides; other modules' requests are never decided through it. */
/** The requests that give one person more access. */
const ACCESS_KINDS = ["team-role", "team-duty"];
export const TEAM_KINDS = ["team-role", "team-invite", "team-owner", "team-setting", "team-duty", "team-retention", "team-hold", "team-network", "team-resume"];
/** GAP-065: the most invitations one sweep marks; the rest wait for the next read. */
export const TEAM_SWEEP_MAX = 50;
const INVITE_MS = INVITE_TTL_H * 3600_000;
const facts = (a: ApprovalRow) => ({ status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) });
/** The engine's rules, shared by both directories: who may decide (rules.ts), then expiry and state. */
export function refuse(a: ApprovalRow | undefined, actor: { id: string; role: string }, at: number): Outcome | null {
  if (!a) return { ok: false, code: 404, error: "Request not found." };
  if (a.status === "Expired" || (a.status === "Pending" && a.expiresAt <= at)) return { ok: false, code: 409, error: "Request has expired." };
  if (a.status !== "Pending") return { ok: false, code: 409, error: `Request is ${a.status.toLowerCase()}.` };
  const why = approvalBlock({ key: actor.id, base: actor.role }, facts(a), at);
  return why ? { ok: false, code: 403, error: why } : null;
}
export const names = (a: ApprovalRow, extra?: string) => [...a.votes.map((v) => v.byName), ...(extra ? [extra] : [])].join(", ");

/** The most people one page lists (Members, People, the requests to join). A limit of the page only: no rule reads a list cut at it. */
export const MEMBER_LIST_MAX = 500;
/** The most invitations the Invitations list reads, newest first. */
const INVITATION_LIST_MAX = 500;
/** BP-008: the most people who left that one leavers check compares; with more, the check cannot pass. */
export const LEAVERS_MAX = 5000;
export const auditSql = "insert into audit_log (at_ms, actor, action, target, cat, space, ip, tenant_id, actor_id, record_kind, record_id, on_behalf_of, changes) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)";
/** The entry's columns. The structured fields (0024) are written only together: a record needs both its kind and id. */
export const auditArgs = (a: AuditRow) => {
  const rec = a.recordKind && a.recordId ? [a.recordKind, a.recordId] : [null, null];
  return [a.at, a.actor, a.action, a.target, a.cat, a.space, a.ip, a.tenantId ?? null, a.actorId ?? null, ...rec, a.onBehalfOf ?? null, a.changes && Object.keys(a.changes).length ? JSON.stringify(a.changes) : null];
};
const row = (r: Record<string, unknown>): MemberRow => ({ ...(r.status === "Suspended" && r.reason ? { reason: String(r.reason) } : {}), userId: String(r.user_id), person: String(r.person), email: String(r.email), role: String(r.role), status: r.status as MemberStatus, since: Number(r.created_ms), decidedAt: r.decided_ms == null ? undefined : Number(r.decided_ms), designation: isDesignation(r.designation) ? r.designation : null, duties: Array.isArray(r.duties) ? (r.duties as unknown[]).map(String) : [], ...(r.last_active_ms == null ? {} : { lastActive: Number(r.last_active_ms) }), manager: r.manager == null ? null : String(r.manager) });

export class PgDirectory implements Directory {
  constructor(private db: Db) {}
  async platformRole(userId: string) {
    const r = await this.db.tx({ tenantId: null, userId }, (q) => q.query<{ role: PlatformRole }>("select role from platform_staff where user_id = $1 and status = 'Active'", [userId]));
    return r[0]?.role ?? null;
  }
  async companiesOf(userId: string) {
    const r = await this.db.tx({ tenantId: null, userId }, (q) => q.query<{ id: string; ref: string; name: string; role: string }>(
      "select t.id, t.ref, t.name, m.role from memberships m join tenants t on t.id = m.tenant_id where m.user_id = $1 and m.status = 'Active' and t.status = 'Active' order by t.name, t.ref", [userId]));
    return r.map((x) => ({ company: { id: x.id, ref: x.ref, name: x.name }, role: x.role }));
  }
  async holdsMembership(userId: string) {
    return (await this.db.tx({ tenantId: null, userId }, (q) => q.query("select 1 from memberships where user_id = $1 and status in ('Active', 'Suspended') limit 1", [userId]))).length > 0;
  }
  async inPausedCompany(userId: string) {
    return (await this.db.tx({ tenantId: null, userId }, (q) => q.query("select 1 from memberships m join tenants t on t.id = m.tenant_id where m.user_id = $1 and m.status = 'Active' and t.status = 'Suspended' limit 1", [userId]))).length > 0;
  }
  async suspendedIn(userId: string) {
    // the membership is the person's to read, the company is not (0004): its name comes from the company's own context
    const ids = await this.db.tx({ tenantId: null, userId }, (q) => q.query<{ tenant_id: string }>("select tenant_id from memberships where user_id = $1 and status = 'Suspended'", [userId]));
    const names: string[] = []; for (const x of ids) { const { company } = await this.joinPolicy(String(x.tenant_id)); if (company) names.push(company); }
    return names.sort((a, b) => a.localeCompare(b));
  }
  async inSeveralCompanies(userId: string) {
    // the person's own memberships; a company they are suspended in is not theirs to read (0004), so it counts by the membership alone (closing
    // a company for good deletes its memberships, 0022)
    return (await this.db.tx({ tenantId: null, userId }, (q) => q.query("select 1 from memberships m left join tenants t on t.id = m.tenant_id where m.user_id = $1 and m.status in ('Active', 'Suspended') and t.status is distinct from 'Closed' limit 2", [userId]))).length > 1;
  }
  async membership(tenantId: string, userId: string, actorId?: string) {
    const r = await this.db.within({ tenantId, userId: actorId ?? userId }, (q) => q.query<{ role: string; status: MemberStatus; ref: string; name: string }>(
      "select m.role, m.status, t.ref, t.name from memberships m join tenants t on t.id = m.tenant_id where m.tenant_id = $1 and m.user_id = $2 and t.status = 'Active'", [tenantId, userId]));
    return r[0] ? { company: { id: tenantId, ref: r[0].ref, name: r[0].name }, role: r[0].role, status: r[0].status } : null;
  }
  async companyByCode(code: string) {
    const r = await this.db.tx({ tenantId: null, userId: null }, (q) => q.query<{ id: string | null }>("select tenant_id_by_ref($1) as id", [code]));
    return r[0]?.id ?? null;
  }
  async requestToJoin(tenantId: string, userId: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId }, async (q) => {
      const r = await q.query(`insert into memberships (tenant_id, user_id, role, status, created_ms) values ($1, $2, 'employee', 'Pending', $3)
        on conflict (tenant_id, user_id) do update set status = 'Pending', role = 'employee', created_ms = $3, decided_by = null, decided_ms = null, reason = null, rejected = false
        where memberships.status = 'Removed' returning user_id`, [tenantId, userId, at]);
      if (r.length) await q.query(auditSql, auditArgs(entry));
      return r.length === 1;
    });
  }
  async members(tenantId: string, actorId: string, status?: MemberStatus) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query(
      `select m.user_id, p.person, p.email, m.role, m.status, m.created_ms, m.decided_ms, m.designation, m.duties, m.last_active_ms, m.manager, m.reason from memberships m join profiles p on p.id = m.user_id
       where m.tenant_id = $1 and ($2::text is null or m.status = $2) order by p.person, m.user_id`, [tenantId, status ?? null]));
    return r.map(row);
  }
  async membersOutside(tenantId: string, domains: readonly string[]) {
    return this.db.tx({ tenantId, userId: "" }, (q) => q.query<{ name: string; email: string }>(
      `select p.person as name, p.email from memberships m join profiles p on p.id = m.user_id
       where m.tenant_id = $1 and m.status = 'Active' and not (lower(split_part(p.email, '@', 2)) = any($2::text[])) order by p.person, p.email`, [tenantId, [...domains]]));
  }
  async leavers(tenantId: string, actorId: string) {
    // `rejected` alone does not say the person never was a member: before BP-008 it stayed set when they were invited or provisioned later, and
    // a former member can ask to join again and be rejected. An invitation, a provisioning source or any activity shows a membership.
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ email: string; person: string }>(
      `select p.email, p.person from memberships m join profiles p on p.id = m.user_id
       where m.tenant_id = $1 and m.status = 'Removed' and (not m.rejected or m.invited_by is not null or m.source is not null or m.last_active_ms is not null)
       order by m.decided_ms desc nulls last limit $2`, [tenantId, LEAVERS_MAX + 1]));
    const kept = r.slice(0, LEAVERS_MAX); return { emails: kept.map((x) => String(x.email)), names: kept.map((x) => String(x.person ?? "")), cut: r.length > LEAVERS_MAX };
  }
  async leftMember(tenantId: string, actorId: string, email: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ user_id: string; status: string; rejected: boolean; decided_ms: string | null }>(
      `select m.user_id, m.status, m.rejected, m.decided_ms from memberships m join profiles p on p.id = m.user_id where m.tenant_id = $1 and lower(p.email) = lower($2)
       and ((m.status = 'Removed' and not m.rejected) or (m.status in ('Removed', 'Pending') and (m.invited_by is not null or m.source is not null or m.last_active_ms is not null))) limit 1`, [tenantId, email.trim()]));
    return r[0] ? { id: String(r[0].user_id), at: r[0].status === "Removed" && !r[0].rejected ? Number(r[0].decided_ms ?? 1) : null } : null;
  }
  async decide(tenantId: string, actorId: string, userId: string, to: "Active" | "Removed", reason: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query("update memberships set status = $3, decided_by = $4, reason = $5, decided_ms = $6, rejected = ($3 = 'Removed') where tenant_id = $1 and user_id = $2 and status = 'Pending' returning user_id",
        [tenantId, userId, to, actorId, reason, at]);
      if (r.length) await q.query(auditSql, auditArgs(entry));
      return r.length === 1;
    });
  }
  async lockoutOf(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ lockout: Lockout }>("select lockout from tenant_settings where tenant_id = $1", [tenantId]));
    return r[0]?.lockout ?? { preset: "standard" };
  }
  async lockoutsOf(userId: string) {
    const r = await this.db.tx({ tenantId: null, userId }, (q) => q.query<{ lockout: Lockout }>(
      "select s.lockout from tenant_settings s join memberships m on m.tenant_id = s.tenant_id where m.user_id = $1 and m.status = 'Active'", [userId]));
    return r.map((x) => x.lockout);
  }
  async setLockout(tenantId: string, actorId: string, lockout: Lockout, at: number, entry: AuditRow) {
    await this.db.tx({ tenantId, userId: actorId }, async (q) => {
      await q.query(`insert into tenant_settings (tenant_id, lockout, updated_by, updated_ms) values ($1, $2, $3, $4)
        on conflict (tenant_id) do update set lockout = excluded.lockout, updated_by = excluded.updated_by, updated_ms = excluded.updated_ms, version = tenant_settings.version + 1`,
        [tenantId, JSON.stringify(lockout), actorId, at]);
      await q.query(auditSql, auditArgs(entry));
    });
  }
  async joinPolicy(tenantId: string) {
    const r = await this.db.tx({ tenantId, userId: null }, (q) => q.query<{ join_domains: string[] | null; name: string }>(
      "select s.join_domains, t.name from tenants t left join tenant_settings s on s.tenant_id = t.id where t.id = $1", [tenantId]));
    return { domains: r[0]?.join_domains ?? [], company: r[0]?.name ?? "" };
  }
  async companyStatus(tenantId: string) {
    // row level security lets a company context read its own tenants row (0003 app_tenants)
    const r = await this.db.tx({ tenantId, userId: null }, (q) => q.query<{ status: string }>("select status from tenants where id = $1", [tenantId]));
    return r[0]?.status ?? null;
  }
  async governanceOf(tenantId: string, actorId: string) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const c = await q.query<{ governance: unknown }>("select governance from tenant_settings where tenant_id = $1", [tenantId]);
      const p = await q.query<{ tier: string; locks: unknown }>("select tier, locks from governance_platform where tenant_id = $1", [tenantId]);
      const company = companyGovernanceOf(c[0]?.governance);
      if (company.delegates.length) { // only active company admins count, as the database keeps it (0051)
        const a = await q.query<{ user_id: string }>("select user_id from memberships where tenant_id = $1 and role = 'admin' and status = 'Active' and user_id::text = any($2::text[])", [tenantId, company.delegates]);
        company.delegates = company.delegates.filter((x) => a.some((m) => m.user_id === x));
      }
      return { company, platform: platformGovernanceOf(p[0] ?? null) };
    });
  }
  async setGovernance(tenantId: string, actorId: string, next: CompanyGovernance, at: number, entry: AuditRow) {
    await this.db.tx({ tenantId, userId: actorId }, async (q) => {
      await writeGovernance(q, tenantId, actorId, next, at);
      await q.query(auditSql, auditArgs(entry));
    });
  }
  async retentionOf(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ retention: RetentionSettings }>("select retention from tenant_settings where tenant_id = $1", [tenantId]));
    return r[0]?.retention ?? {};
  }
  async setRetentionEntry(tenantId: string, actorId: string, kind: string, value: RetentionSettings[string] | null, at: number, entry: AuditRow) {
    await this.db.tx({ tenantId, userId: actorId }, async (q) => {
      await writeRetention(q, tenantId, actorId, kind, value, at);
      await q.query(auditSql, auditArgs(entry));
    });
  }
  async trustedNets(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ trusted_nets: TrustedNetRow[] }>("select trusted_nets from tenant_settings where tenant_id = $1", [tenantId]));
    return r[0]?.trusted_nets ?? [];
  }
  async trustedNetsOf(userId: string) {
    const r = await this.db.tx({ tenantId: null, userId }, (q) => q.query<{ net: string }>(
      `select distinct e ->> 'net' as net from tenant_settings s join memberships m on m.tenant_id = s.tenant_id join tenants t on t.id = s.tenant_id
        cross join lateral jsonb_array_elements(s.trusted_nets) as e where m.user_id = $1 and m.status = 'Active' and t.status = 'Active'`, [userId]));
    return r.map((x) => x.net);
  }
  async removeTrustedNet(tenantId: string, actorId: string, id: string, at: number, entry: (n: TrustedNetRow) => AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const cur = await lockTrustedNets(q, tenantId); const gone = cur.find((n) => n.id === id); if (!gone) return null;
      await writeTrustedNets(q, tenantId, actorId, cur.filter((n) => n.id !== id), at);
      await q.query(auditSql, auditArgs(entry(gone)));
      return gone;
    });
  }
  async ssoTenantOfDomain(domain: string) {
    const r = await this.db.tx({ tenantId: null, userId: null }, (q) => q.query<{ id: string | null }>("select sso_tenant_of_domain($1) as id", [domain]));
    return r[0]?.id ?? null;
  }
  async domains(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query(
      `select id, domain, challenge, status, created_by_name, created_ms, verified_ms, last_check_ms, failures from company_domains where tenant_id = $1 order by domain limit 100`, [tenantId]));
    return r.map(domainRowOf);
  }
  async addDomain(tenantId: string, actorId: string, row: CompanyDomain, at: number, entry: AuditRow) {
    try {
      await this.db.tx({ tenantId, userId: actorId }, async (q) => {
        await q.query(`insert into company_domains (tenant_id, id, domain, challenge, status, created_by, created_by_name, created_ms, failures, updated_ms) values ($1, $2, $3, $4, 'Pending', $5, $6, $7, 0, $7)`,
          [tenantId, row.id, row.domain, row.challenge, actorId || null, row.createdBy, at]);
        await q.query(auditSql, auditArgs(entry));
      });
      return true;
    } catch (e) { if (e instanceof UpstreamError && e.code === "23505") return false; throw e; }
  }
  async checkDomain(tenantId: string, actorId: string, id: string, from: { status: DomainStatus; failures: number }, next: DomainCheck, at: number, entry: AuditRow | null) {
    try {
      return await this.db.tx({ tenantId, userId: actorId }, async (q) => {
        const done = await q.query(`update company_domains set status = $4, failures = $5, verified_ms = $6, last_check_ms = $7, updated_ms = $8
          where tenant_id = $1 and id = $2 and status = $3 and failures = $9 returning id`, [tenantId, id, from.status, next.status, next.failures, next.verifiedAt, next.lastCheckAt, at, from.failures]);
        if (!done.length) return "changed" as const;
        if (entry) await q.query(auditSql, auditArgs(entry));
        return "ok" as const;
      });
    } catch (e) { if (e instanceof UpstreamError && e.code === "23505") return "taken"; throw e; }
  }
  async removeDomain(tenantId: string, actorId: string, id: string, _at: number, entry: (d: CompanyDomain) => AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query(`delete from company_domains where tenant_id = $1 and id = $2
        returning id, domain, challenge, status, created_by_name, created_ms, verified_ms, last_check_ms, failures`, [tenantId, id]);
      if (!r.length) return null;
      const gone = domainRowOf(r[0]); await q.query(auditSql, auditArgs(entry(gone))); return gone;
    });
  }
  async setJoinDomains(tenantId: string, actorId: string, domains: string[], at: number, entry: AuditRow) {
    await this.db.tx({ tenantId, userId: actorId }, async (q) => {
      await q.query(`insert into tenant_settings (tenant_id, join_domains, updated_by, updated_ms) values ($1, $2, $3, $4)
        on conflict (tenant_id) do update set join_domains = excluded.join_domains, updated_by = excluded.updated_by, updated_ms = excluded.updated_ms, version = tenant_settings.version + 1`,
        [tenantId, domains, actorId, at]);
      await q.query(auditSql, auditArgs(entry));
    });
  }
  async admins(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ user_id: string }>("select user_id from memberships where tenant_id = $1 and role = 'admin' and status = 'Active'", [tenantId]));
    return r.map((x) => x.user_id);
  }
  async setRole(tenantId: string, actorId: string, userId: string, from: string, to: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => { const done = (await changeRole(q, tenantId, userId, from, to)) === "ok"; if (done) await q.query(auditSql, auditArgs(entry)); return done; });
  }
  async pendingApproval(tenantId: string, actorId: string, kind: string, subject: string, at: number) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query("select 1 from approvals where tenant_id = $1 and kind = $2 and subject_ref = $3 and status = 'Pending' and expires_ms > $4 limit 1", [tenantId, kind, subject, at]));
    return r.length > 0;
  }
  async requestApproval(tenantId: string, actorId: string, a: NewApproval, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query<{ id: string }>(`insert into approvals (tenant_id, kind, title, subject_ref, payload, needs, approver_roles, forbid, requested_by, created_ms, expires_ms, domain)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ws') returning id`, [tenantId, a.kind, a.title, a.subject, JSON.stringify(a.payload), a.needs, a.approverRoles, a.forbid, actorId, at, at + a.ttlMs]);
      await q.query(auditSql, auditArgs({ ...entry, target: `${entry.target} (${r[0].id})` }));
      return r[0].id;
    });
  }
  async approvals(tenantId: string, actorId: string) { return this.db.tx({ tenantId, userId: actorId }, (q) => loadApprovals(q, tenantId, undefined, TEAM_KINDS)); }
  async decideApproval(tenantId: string, actor: { id: string; role: string }, id: string, approve: boolean, reason: string, at: number, log: Log): Promise<Outcome> {
    try {
      return await this.db.tx({ tenantId, userId: actor.id }, async (q) => {
        const a = (await loadApprovals(q, tenantId, id, TEAM_KINDS))[0];
        if (a && a.status === "Pending" && a.expiresAt <= at) {
          await q.query("update approvals set status = 'Expired' where id = $1", [id]); await q.query(auditSql, auditArgs(log(`approval.${a.kind}.expired`, `${a.title} (${a.id})`)));
        }
        const no = refuse(a, actor, at); if (no) return no;
        await q.query("savepoint decide");
        try { return await this.vote(q, tenantId, a, actor, approve, reason, at, log); }
        catch (e) {
          if (!(e instanceof ApplyConflict)) throw e;
          await q.query("rollback to savepoint decide");
          if (e instanceof ClosedConflict) {
            await q.query("update approvals set status = 'Withdrawn', decided_reason = $2 where id = $1", [id, e.why]);
            await q.query(auditSql, auditArgs(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id}); ${e.why}`)));
          }
          return { ok: false, code: 409, error: e.message } as Outcome;
        }
      });
    } catch (e) { if (e instanceof ApplyConflict) return { ok: false, code: 409, error: e.message }; throw e; }
  }
  private async vote(q: Tx, tenantId: string, a: ApprovalRow, actor: { id: string; role: string }, approve: boolean, reason: string, at: number, log: Log): Promise<Outcome> {
    const id = a.id;
    if (!approve) {
      await q.query(REJECT_SQL, [id, reason, actor.id]);
      await q.query(auditSql, auditArgs(log(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`)));
      return { ok: true, status: "Rejected" };
    }
    await q.query("insert into approval_votes (approval_id, by_user, at_ms, reason) values ($1, $2, $3, $4)", [id, actor.id, at, reason]);
    if (a.votes.length + 1 < a.needs) { await q.query(auditSql, auditArgs(log(`approval.${a.kind}.approval.recorded`, approvalRecordedText(a, reason)))); return { ok: true, status: "Pending" }; }
    await q.query("update approvals set status = 'Approved', decided_reason = $2 where id = $1", [id, reason]);
    await q.query(auditSql, auditArgs(log(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`)));
    await applyPg(q, tenantId, a, at, log, names(a, (await q.query<{ person: string }>("select person from profiles where id = $1", [actor.id]))[0]?.person));
    return { ok: true, status: "Approved" };
  }
  async withdrawAccessRequests(tenantId: string, subject: string, log: Log): Promise<number> {
    return this.db.tx({ tenantId, userId: "" }, async (q) => {
      const r = await q.query<{ id: string; kind: string; title: string }>("update approvals set status = 'Withdrawn' where tenant_id = $1 and subject_ref = $2 and kind = any($3) and status = 'Pending' returning id, kind, title", [tenantId, subject, ACCESS_KINDS]);
      for (const a of r) await q.query(auditSql, auditArgs(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`)));
      return r.length;
    });
  }
  async withdrawApproval(tenantId: string, actor: { id: string; role: string }, id: string, at: number, log: Log): Promise<Outcome> {
    return this.db.tx({ tenantId, userId: actor.id }, async (q) => {
      const a = (await loadApprovals(q, tenantId, id, TEAM_KINDS))[0]; if (!a) return { ok: false, code: 404, error: "Request not found." };
      const why = withdrawBlock({ key: actor.id, base: actor.role }, a); if (why) return { ok: false, code: a.status !== "Pending" ? 409 : 403, error: why };
      await q.query("update approvals set status = 'Withdrawn' where id = $1", [id]);
      await q.query(auditSql, auditArgs(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`)));
      return { ok: true, status: "Withdrawn" };
    });
  }
  async invitations(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query(`select i.id, i.email, i.role, i.status, coalesce(p.person, '') as person, i.created_ms, i.expires_ms, i.link_ms, i.approval_id
      from invitations i left join profiles p on p.id = i.invited_by where i.tenant_id = $1 order by i.created_ms desc limit $2`, [tenantId, INVITATION_LIST_MAX]));
    return r.map(inv);
  }
  async sweepInvitations(tenantId: string, actorId: string, at: number, log: Log) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const inv = await q.query<{ id: string; email: string; role: string; created_ms: string }>(`update invitations i set status = 'Expired', decided_ms = i.expires_ms from (
          select id from invitations where tenant_id = $1 and status = 'Pending' and expires_ms <= $2 order by created_ms, id limit $3 for update skip locked
        ) x where i.id = x.id returning i.id, i.email, i.role, i.created_ms`, [tenantId, at, TEAM_SWEEP_MAX]);
      for (const x of inv.sort((a, b) => Number(a.created_ms) - Number(b.created_ms) || a.id.localeCompare(b.id))) await q.query(auditSql, auditArgs(log("member.invitation.expired", `${x.email} (${x.role}); ${x.id}`)));
      return inv.length;
    });
  }
  async createInvitation(tenantId: string, actorId: string, i: { email: string; role: string; tokenHash: string | null; approvalId?: string }, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => { const id = await insertInvitation(q, tenantId, actorId, i, at); if (id) await q.query(auditSql, auditArgs({ ...entry, target: `${entry.target}; ${id}` })); return id; });
  }
  async setInvitationLink(tenantId: string, actorId: string, id: string, tokenHash: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query("update invitations set token_hash = $3, link_ms = $4 where tenant_id = $1 and id = $2 and status = 'Pending' and expires_ms > $4 returning id", [tenantId, id, tokenHash, at]);
      if (!r.length) return null;
      await q.query(auditSql, auditArgs(entry));
      return (await q.query(`select i.id, i.email, i.role, i.status, coalesce(p.person, '') as person, i.created_ms, i.expires_ms, i.link_ms, i.approval_id from invitations i left join profiles p on p.id = i.invited_by where i.id = $1`, [id])).map(inv)[0];
    });
  }
  async revokeInvitation(tenantId: string, actorId: string, id: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query("update invitations set status = 'Revoked', token_hash = null, decided_ms = $3 where tenant_id = $1 and id = $2 and status = 'Pending' returning id", [tenantId, id, at]);
      if (r.length) await q.query(auditSql, auditArgs(entry));
      return r.length === 1;
    });
  }
  async invitationByToken(tokenHash: string) {
    const r = await this.db.tx({ tenantId: null, userId: null }, (q) => q.query<{ id: string; tenant_id: string; email: string; role: string; expires_ms: string }>("select * from invitation_by_token($1)", [tokenHash]));
    return r[0] ? { id: r[0].id, tenantId: r[0].tenant_id, email: r[0].email, role: r[0].role, expiresAt: Number(r[0].expires_ms) } : null;
  }
  async invitationContext(tokenHash: string) {
    const r = await this.db.tx({ tenantId: null, userId: null }, (q) => q.query<{ company: string; role: string; invited_by: string; expires_ms: string }>("select * from invitation_context($1)", [tokenHash]));
    return r[0] ? { company: r[0].company, role: r[0].role, invitedBy: r[0].invited_by, expiresAt: Number(r[0].expires_ms) } : null;
  }
  async designations(tenantId: string, actorId: string) {
    const r = await this.db.tx({ tenantId, userId: actorId }, (q) => q.query<{ user_id: string; designation: string }>("select user_id, designation from memberships where tenant_id = $1 and designation is not null", [tenantId]));
    return { owner: r.find((x) => x.designation === "owner")?.user_id ?? null, deputy: r.find((x) => x.designation === "deputy")?.user_id ?? null };
  }
  async dutyFacts(tenantId: string, userId: string) {
    const r = await this.db.within({ tenantId, userId }, (q) => q.query<{ role: string; duties: string[]; tier: string | null }>(
      "select m.role, m.duties, g.tier from memberships m left join governance_platform g on g.tenant_id = m.tenant_id where m.tenant_id = $1 and m.user_id = $2 and m.status = 'Active'", [tenantId, userId]));
    return r[0] ? { role: r[0].role, duties: (r[0].duties ?? []).map(String), tier: r[0].tier ?? "standard" } : null;
  }
  async setDuties(tenantId: string, actorId: string, userId: string, from: string[], to: string[], at: number, entry: AuditRow) {
    void at;
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query("update memberships set duties = $4::text[] where tenant_id = $1 and user_id = $2 and status = 'Active' and duties = $3::text[] returning user_id", [tenantId, userId, from, to]);
      if (r.length) await q.query(auditSql, auditArgs(entry));
      return r.length === 1;
    });
  }
  async setManager(tenantId: string, actorId: string, userId: string, from: string | null, to: string | null, at: number, entry: AuditRow) {
    void at;
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      const r = await q.query("update memberships set manager = $4 where tenant_id = $1 and user_id = $2 and status = 'Active' and manager is not distinct from $3::uuid returning user_id", [tenantId, userId, from, to]);
      if (r.length) await q.query(auditSql, auditArgs(entry));
      return r.length === 1;
    });
  }
  async setDeputy(tenantId: string, actorId: string, userId: string | null, at: number, entry: AuditRow) {
    void at;
    return this.db.tx({ tenantId, userId: actorId }, async (q) => {
      // the new deputy, locked, is checked before anything changes: a refusal leaves the old deputy in place
      if (userId && !(await q.query("select 1 from memberships where tenant_id = $1 and user_id = $2 and role = 'admin' and status = 'Active' and designation is null for update", [tenantId, userId])).length) return false;
      await q.query("select set_config('app.designating', 'on', true)"); // a deliberate change: the succession trigger stays out of it (0034)
      await q.query("update memberships set designation = null where tenant_id = $1 and designation = 'deputy'", [tenantId]);
      if (userId) await q.query("update memberships set designation = 'deputy' where tenant_id = $1 and user_id = $2", [tenantId, userId]);
      await q.query(auditSql, auditArgs(entry));
      return true;
    });
  }
  /** Offboarding calls it inside its workspace unit of work (people.ts offboardIn): it joins that transaction (Db.within, the same company and
   *  person), so the membership ends with the person's records or not at all, on one connection, and its entry never waits for the audit
   *  chain lock that transaction already holds (connGuard.ts). Called on its own, it is a transaction of its own. */
  async removeMember(tenantId: string, actorId: string, userId: string, reason: string, at: number, entry: AuditRow) {
    return this.db.within({ tenantId, userId: actorId }, async (q) => { const r = await removeActive(q, tenantId, actorId, userId, reason, at); if (r === "ok") await q.query(auditSql, auditArgs(entry)); return r; });
  }
  async suspendMember(tenantId: string, actorId: string, userId: string, reason: string, at: number, entry: AuditRow) {
    return this.db.within({ tenantId, userId: actorId }, async (q) => {
      const admins = await q.query<{ user_id: string; designation: string | null }>("select user_id, designation from memberships where tenant_id = $1 and role = 'admin' and status = 'Active' order by user_id for update", [tenantId]);
      if (admins.some((x) => x.user_id === userId && x.designation === "owner")) return "owner" as const;
      if (admins.length === 1 && admins[0].user_id === userId) return "last-admin" as const;
      const r = await q.query("update memberships set status = 'Suspended', decided_by = $3::uuid, decided_ms = $4, reason = $5 where tenant_id = $1 and user_id = $2 and status = 'Active' and designation is distinct from 'owner' returning user_id", [tenantId, userId, actorId, at, reason]);
      if (!r.length) return "not-active" as const;
      await q.query(auditSql, auditArgs(entry)); return "ok" as const;
    });
  }
  async resumeMember(tenantId: string, actorId: string, userId: string, role: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: actorId }, async (q) => { const done = await resumePg(q, tenantId, actorId, userId, role, at); if (done) await q.query(auditSql, auditArgs(entry)); return done; });
  }
  async provisionMember(tenantId: string, userId: string, at: number, entry: AuditRow, source: "scim" | "jit" = "scim") {
    return this.db.tx({ tenantId, userId: "" }, async (q) => {
      const r = await q.query<{ was: string | null }>(`insert into memberships (tenant_id, user_id, role, status, reason, created_ms, decided_ms, source)
        values ($1, $2, 'employee', 'Active', $4, $3, $3, $5)
        on conflict (tenant_id, user_id) do update set role = 'employee', status = 'Active', reason = excluded.reason, decided_ms = excluded.decided_ms, decided_by = null, source = excluded.source, duties = '{}', rejected = false
        where memberships.status not in ('Active', 'Suspended') returning (xmax <> 0)::text as was`, [tenantId, userId, at, source === "jit" ? "Joined at the first single sign-on" : "Added by the identity provider (SCIM)", source]);
      if (!r.length) return "already" as const;
      await q.query(auditSql, auditArgs(entry));
      return r[0].was === "true" ? "restored" as const : "added" as const;
    });
  }
  async touchMember(tenantId: string, userId: string, at: number) {
    await this.db.tx({ tenantId, userId }, (q) => q.query("update memberships set last_active_ms = $3::bigint where tenant_id = $1 and user_id = $2 and status = 'Active' and (last_active_ms is null or last_active_ms < $3::bigint - 3600000)", [tenantId, userId, at]));
  }
  async expireMember(tenantId: string, userId: string, role: string, reason: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId: "" }, async (q) => {
      const r = await q.query("update memberships set status = 'Removed', rejected = false, decided_by = null, decided_ms = $4, reason = $5 where tenant_id = $1 and user_id = $2 and status = 'Active' and role = $3 and role <> 'admin' returning user_id", [tenantId, userId, role, at, reason]);
      if (r.length) await q.query(auditSql, auditArgs(entry));
      return r.length === 1;
    });
  }
  async acceptInvitation(tenantId: string, userId: string, id: string, at: number, entry: AuditRow) {
    return this.db.tx({ tenantId, userId }, async (q) => {
      await q.query("savepoint accept");
      try { return await acceptPg(q, tenantId, userId, id, at, entry); }
      catch (e) { if (!(e instanceof ApplyConflict)) throw e; await q.query("rollback to savepoint accept"); return false; }
    });
  }
}

async function acceptPg(q: Tx, tenantId: string, userId: string, id: string, at: number, entry: AuditRow): Promise<boolean> {
  const i = await q.query<{ role: string }>(`update invitations set status = 'Accepted', token_hash = null, decided_ms = $3, accepted_by = $4
    where tenant_id = $1 and id = $2 and status = 'Pending' and expires_ms > $3 returning role`, [tenantId, id, at, userId]);
  if (!i.length) return false;
  const m = await q.query(`insert into memberships (tenant_id, user_id, role, status, invited_by, reason, created_ms, decided_ms)
    select $1, $2, $3, 'Active', invited_by, 'Accepted an invitation', $4, $4 from invitations where id = $5
    on conflict (tenant_id, user_id) do update set role = excluded.role, status = 'Active', invited_by = excluded.invited_by, reason = excluded.reason, decided_ms = excluded.decided_ms, decided_by = null, rejected = false
    where memberships.status not in ('Active', 'Suspended') returning user_id`, [tenantId, userId, i[0].role, at, id]);
  if (!m.length) throw new ApplyConflict("already a member");
  await q.query(auditSql, auditArgs(entry));
  return true;
}

const inv = (r: Record<string, unknown>): InvitationRow => ({ id: String(r.id), email: String(r.email), role: String(r.role), status: r.status as InvitationStatus, invitedBy: String(r.person), createdAt: Number(r.created_ms), expiresAt: Number(r.expires_ms), linkAt: r.link_ms == null ? undefined : Number(r.link_ms), approvalId: (r.approval_id as string | null) ?? undefined });
/** Locks the company's admin rows first, so two concurrent demotions cannot both pass the last-admin check. */
async function removeActive(q: Tx, tenantId: string, actorId: string, userId: string, reason: string, at: number): Promise<"ok" | "last-admin" | "not-active"> {
  const admins = await q.query<{ user_id: string }>("select user_id from memberships where tenant_id = $1 and role = 'admin' and status = 'Active' order by user_id for update", [tenantId]);
  if (admins.length === 1 && admins[0].user_id === userId) return "last-admin";
  const r = await q.query("update memberships set status = 'Removed', rejected = false, decided_by = nullif($3::text, '')::uuid, decided_ms = $4, reason = $5 where tenant_id = $1 and user_id = $2 and status in ('Active', 'Suspended') returning user_id", [tenantId, userId, actorId, at, reason]); // the system (SCIM, phase S4) has no id
  return r.length ? "ok" : "not-active";
}
/** BP-028: ends a suspension; the member keeps the role they had (extra duties and the deputy designation ended with it, 0034 and 0037). */
async function resumePg(q: Tx, tenantId: string, actorId: string, userId: string, role: string, at: number): Promise<boolean> {
  return (await q.query("update memberships set status = 'Active', decided_by = $3::uuid, decided_ms = $4, reason = 'Resumed after a suspension' where tenant_id = $1 and user_id = $2 and status = 'Suspended' and role = $5 returning user_id", [tenantId, userId, actorId, at, role])).length === 1;
}
/** Changes an active member's role from `from` to `to`. "changed": they no longer have that role, or no admin would remain. "owner": it would
 *  take admin from the Company Owner, who transfers that role first (never allowed, whoever asks). */
async function changeRole(q: Tx, tenantId: string, userId: string, from: string, to: string): Promise<"ok" | "changed" | "owner"> {
  const admins = await q.query<{ user_id: string; designation: string | null }>("select user_id, designation from memberships where tenant_id = $1 and role = 'admin' and status = 'Active' order by user_id for update", [tenantId]);
  if (to !== "admin" && admins.some((x) => x.user_id === userId && x.designation === "owner")) return "owner";
  if (from === "admin" && to !== "admin" && admins.length <= 1) return "changed";
  const r = await q.query("update memberships set role = $4 where tenant_id = $1 and user_id = $2 and status = 'Active' and role = $3 returning user_id", [tenantId, userId, from, to]);
  return r.length === 1 ? "ok" : "changed";
}
/** The new Company Owner's open role and offboarding requests are closed with the transfer that makes them the owner: they were asked about
 *  an admin, not about the owner. Called before the memberships are changed (a role request is locked before them too, so no two decisions
 *  wait on each other); a transfer that cannot be applied undoes it with the rest. */
async function withdrawAboutOwner(q: Tx, tenantId: string, userId: string, log: Log) {
  const r = await q.query<{ id: string; kind: string; title: string }>(`update approvals set status = 'Withdrawn', decided_reason = $3 where tenant_id = $1 and domain = 'ws' and status = 'Pending'
    and ((kind = 'team-role' and subject_ref = $2) or (kind = 'offboard' and payload ->> 'personId' = $2)) returning id, kind, title`, [tenantId, userId, OWNER_NOW]);
  for (const a of r) await q.query(auditSql, auditArgs(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id}); ${OWNER_NOW}`)));
}
async function insertInvitation(q: Tx, tenantId: string, actorId: string, i: { email: string; role: string; tokenHash: string | null; approvalId?: string }, at: number) {
  const r = await q.query<{ id: string }>(`insert into invitations (tenant_id, email, role, token_hash, invited_by, approval_id, created_ms, expires_ms, link_ms)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id`, [tenantId, i.email, i.role, i.tokenHash, actorId, i.approvalId ?? null, at, at + INVITE_MS, i.tokenHash ? at : null]);
  return r[0]?.id ?? null;
}
/** A company's requests (domain ws), or the platform's (tenant null, domain admin). With an id: that one request, locked for the decision. */
/** A company's (or, with no company, the platform's) most recent requests, newest first. `kinds` limits them to those kinds, so one module's
 *  requests never push another's out of the window. */
export async function loadApprovals(q: Tx, tenantId: string | null, id?: string, kinds?: string[]): Promise<ApprovalRow[]> {
  const rows = await q.query(`select a.*, coalesce(p.person, '') as requester from approvals a left join profiles p on p.id = a.requested_by
    where ${tenantId ? "a.tenant_id = $1 and a.domain = 'ws'" : "a.tenant_id is null and $1::uuid is null and a.domain = 'admin'"} and ($2::uuid is null or a.id = $2)
      and ($3::text[] is null or a.kind = any($3::text[]))
    order by a.created_ms desc limit 200 ${id ? "for update of a" : ""}`, [tenantId, id ?? null, kinds ?? null]);
  return approvalRows(q, rows);
}
/** At most this many ids in one statement (callers may pass more: they are looked up in chunks). */
const BY_ID_CHUNK = 500;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Paging phase 1c: a company's workspace requests (domain ws) with these ids and of these kinds, without a lock and without the newest-200
 *  window of `loadApprovals`: a request a record names is found however many newer requests there are. An id that is not a uuid, or names no
 *  request of this company and these kinds, is left out (row level security also binds the company). */
export async function loadWsApprovalsById(q: Tx, tenantId: string, ids: string[], kinds: string[]): Promise<ApprovalRow[]> {
  const want = [...new Set(ids.filter((x) => typeof x === "string" && UUID_SHAPE.test(x)).map((x) => x.toLowerCase()))];
  const out: ApprovalRow[] = [];
  for (let i = 0; i < want.length; i += BY_ID_CHUNK) {
    const rows = await q.query(`select a.*, coalesce(p.person, '') as requester from approvals a left join profiles p on p.id = a.requested_by
      where a.tenant_id = $1 and a.domain = 'ws' and a.id = any($2::uuid[]) and a.kind = any($3::text[]) order by a.created_ms, a.id`, [tenantId, want.slice(i, i + BY_ID_CHUNK), kinds]);
    out.push(...(await approvalRows(q, rows)));
  }
  return out;
}
/** Paging phase 1c: a company's pending workspace requests of these kinds, oldest first: those that ran out (`expired`: expires_ms <= now) or
 *  those still open (expires_ms > now), at most `limit`. Uses the (tenant_id, status, created_ms) index; never the newest-200 window.
 *  Hotfix (v0.4.12): the expired ones are read for the sweep, which marks them at once: they are locked, and rows another request is
 *  sweeping or deciding are skipped (SKIP LOCKED), so concurrent requests never wait on each other's sweep or mark a request twice. */
export async function loadWsPendingApprovals(q: Tx, tenantId: string, kinds: string[] | null, expired: boolean, now: number, limit: number): Promise<ApprovalRow[]> {
  const rows = await q.query(`select a.*, coalesce(p.person, '') as requester from approvals a left join profiles p on p.id = a.requested_by
    where a.tenant_id = $1 and a.domain = 'ws' and a.status = 'Pending' and ($2::text[] is null or a.kind = any($2::text[]))
      and (($3::boolean and a.expires_ms <= $4) or (not $3::boolean and a.expires_ms > $4))
    order by a.created_ms, a.id limit $5${expired ? " for update of a skip locked" : ""}`, [tenantId, kinds, expired, now, Math.max(1, Math.min(10_000, Math.floor(limit)))]);
  return approvalRows(q, rows);
}
/** Rejects a request. Votes hold approvals only, so who rejected goes with the request, by id: `approvalRows` reads their name from the profile, as
 *  a vote's, and takes the id out of the payload again. */
export const REJECT_SQL = "update approvals set status = 'Rejected', decided_reason = $2, payload = payload || jsonb_build_object('rejectedBy', $3::text) where id = $1";
/** The requests' rows with their votes, as the server uses them. */
async function approvalRows(q: Tx, rows: Record<string, unknown>[]): Promise<ApprovalRow[]> {
  if (!rows.length) return [];
  const votes = await q.query(`select v.approval_id, v.by_user, coalesce(p.person, '') as person, v.at_ms, v.reason from approval_votes v left join profiles p on p.id = v.by_user
    where v.approval_id = any($1::uuid[]) order by v.at_ms`, [rows.map((r) => r.id)]);
  const rejecter = (r: Record<string, unknown>) => { const by = r.status === "Rejected" ? (r.payload as Record<string, unknown> | null)?.rejectedBy : null; return typeof by === "string" && UUID_SHAPE.test(by) ? by : ""; };
  const ids = [...new Set(rows.map(rejecter).filter(Boolean))];
  const names = new Map(ids.length ? (await q.query<{ id: string; person: string }>("select id, person from profiles where id = any($1::uuid[])", [ids])).map((p) => [p.id, p.person]) : []);
  const plain = (payload: unknown) => { const { rejectedBy: _by, ...rest } = (payload ?? {}) as Record<string, unknown>; return void _by, rest; };
  return rows.map((r) => ({
    id: String(r.id), kind: String(r.kind), title: String(r.title), subject: (r.subject_ref as string | null) ?? null, payload: plain(r.payload),
    needs: Number(r.needs), approverRoles: r.approver_roles as string[], forbid: (r.forbid as string[]) ?? [], requestedBy: String(r.requested_by), requestedByName: String(r.requester),
    status: r.status as ApprovalStatus, createdAt: Number(r.created_ms), expiresAt: Number(r.expires_ms), decidedReason: (r.decided_reason as string | null) ?? undefined, ...(names.get(rejecter(r)) ? { rejectedBy: names.get(rejecter(r)) } : {}),
    votes: votes.filter((v) => v.approval_id === r.id).map((v) => ({ by: String(v.by_user), byName: String(v.person), at: Number(v.at_ms), reason: String(v.reason) })),
  }));
}
const RESUME_CHANGED = "The member is no longer suspended with the role they had. Reject this request.";
const dutyName = (x: unknown) => (isDuty(x) ? DUTY_LABEL[x] : String(x));
/** The change an approved request makes, in the decision's transaction. */
async function applyPg(q: Tx, tenantId: string, a: ApprovalRow, at: number, log: Log, approvers: string) {
  const p = a.payload;
  if (a.kind === "team-role") {
    const done = await changeRole(q, tenantId, String(p.userId), String(p.from), String(p.to));
    if (done === "owner") throw ownerKeeps();
    if (done !== "ok") throw new ApplyConflict(ROLE_CHANGED);
    await q.query(auditSql, auditArgs(log("member.role.changed", `${p.name}: ${p.from} → ${p.to}; requested by ${a.requestedByName}, approved by ${approvers}`)));
  } else if (a.kind === "team-resume") {
    if (!(await resumePg(q, tenantId, a.requestedBy, String(p.userId), String(p.role), at))) throw new ApplyConflict(RESUME_CHANGED);
    await q.query(auditSql, auditArgs(log("member.resumed", `${p.name}; reason: ${p.reason}; requested by ${a.requestedByName}, approved by ${approvers}`)));
  } else if (a.kind === "team-invite") {
    const id = await insertInvitation(q, tenantId, a.requestedBy, { email: String(p.email), role: String(p.role), tokenHash: null, approvalId: a.id }, at);
    if (!id) throw new ApplyConflict("An invitation for this email is already pending. Reject this request.");
    await q.query(auditSql, auditArgs(log("member.invited", `${p.email} (${p.role}); ${id}; requested by ${a.requestedByName}, approved by ${approvers}`)));
  } else if (a.kind === "team-owner") {
    await withdrawAboutOwner(q, tenantId, String(p.to), log);
    await q.query("select set_config('app.designating', 'on', true)"); // both updates or neither, without the succession trigger in between (0034)
    const was = await q.query("update memberships set designation = null where tenant_id = $1 and user_id = $2 and designation = 'owner' returning user_id", [tenantId, a.requestedBy]);
    if (!was.length) throw new ApplyConflict("The requester is no longer the Company Owner. Reject this request.");
    const now = await q.query("update memberships set designation = 'owner' where tenant_id = $1 and user_id = $2 and role = 'admin' and status = 'Active' returning user_id", [tenantId, String(p.to)]);
    if (!now.length) throw new ApplyConflict("The new Company Owner is no longer an active admin. Reject this request.");
    await q.query("select set_config('app.designating', '', true)");
    await q.query(auditSql, auditArgs(log("company.owner.transferred", `${p.fromName} → ${p.toName}; requested by ${a.requestedByName}, approved by ${approvers}`)));
  } else if (a.kind === "team-duty") {
    const m = (await q.query<{ role: string; duties: string[] }>("select role, duties from memberships where tenant_id = $1 and user_id = $2 and status = 'Active' for update", [tenantId, String(p.userId)]))[0];
    const tier = platformGovernanceOf((await q.query<{ tier: string; locks: unknown }>("select tier, locks from governance_platform where tenant_id = $1", [tenantId]))[0] ?? null).tier;
    const block = m ? dutyChangeBlock({ self: false, role: m.role, duty: p.duty, on: true, stored: m.duties ?? [], tier, pending: false }) : "The member is no longer active.";
    if (block) throw new ApplyConflict(`${block} Reject this request.`);
    await q.query("update memberships set duties = array_append(duties, $3) where tenant_id = $1 and user_id = $2", [tenantId, String(p.userId), String(p.duty)]);
    await q.query(auditSql, auditArgs(log("member.duty.granted", `${p.name}: ${dutyName(p.duty)}; requested by ${a.requestedByName}, approved by ${approvers}`)));
  } else if (a.kind === "team-setting") {
    const cur = companyGovernanceOf((await q.query<{ governance: unknown }>("select governance from tenant_settings where tenant_id = $1 for update", [tenantId]))[0]?.governance);
    const plat = platformGovernanceOf((await q.query<{ tier: string; locks: unknown }>("select tier, locks from governance_platform where tenant_id = $1", [tenantId]))[0] ?? null);
    const r = applySettingApproval(a, cur, plat, approvers, at);
    await writeGovernance(q, tenantId, a.requestedBy, r.value, at);
    await q.query(auditSql, auditArgs(log("governance.setting.changed", r.target)));
  } else if (a.kind === "team-retention" || a.kind === "team-hold") {
    const cur = (await q.query<{ retention: RetentionSettings }>("select retention from tenant_settings where tenant_id = $1 for update", [tenantId]))[0]?.retention ?? {};
    const r = applyRetentionApproval(a, cur, approvers);
    await writeRetention(q, tenantId, a.requestedBy, String(p.id), r.value, at);
    await q.query(auditSql, auditArgs(log(r.action, r.target)));
  } else if (a.kind === "team-network") {
    const n = applyNetworkApproval(a, await lockTrustedNets(q, tenantId), approvers, at);
    await writeTrustedNets(q, tenantId, a.requestedBy, n.value, at);
    await q.query(auditSql, auditArgs(log(n.action, n.target)));
  } else throw new ApplyConflict("Unknown request.");
}
/** GAP-064: the company's trusted networks, locked for the change that follows in the same transaction. */
const num = (x: unknown) => (x == null ? null : Number(x));
const domainRowOf = (x: Record<string, unknown>): CompanyDomain => ({ id: String(x.id), domain: String(x.domain), challenge: String(x.challenge), status: x.status as DomainStatus,
  createdBy: String(x.created_by_name), createdAt: Number(x.created_ms), verifiedAt: num(x.verified_ms), lastCheckAt: num(x.last_check_ms), failures: Number(x.failures) });
const lockTrustedNets = async (q: Tx, tenantId: string) =>
  (await q.query<{ trusted_nets: TrustedNetRow[] }>("select trusted_nets from tenant_settings where tenant_id = $1 for update", [tenantId]))[0]?.trusted_nets ?? [];
async function writeTrustedNets(q: Tx, tenantId: string, actorId: string, value: TrustedNetRow[], at: number) {
  await q.query(`insert into tenant_settings (tenant_id, trusted_nets, updated_by, updated_ms) values ($1, $2, $3, $4)
    on conflict (tenant_id) do update set trusted_nets = excluded.trusted_nets, updated_by = excluded.updated_by, updated_ms = excluded.updated_ms, version = tenant_settings.version + 1`,
    [tenantId, JSON.stringify(value), actorId, at]);
}
/** What an approved team-network request adds, checked again against the company's current networks (they may have changed since). */
export function applyNetworkApproval(a: ApprovalRow, cur: TrustedNetRow[], approvers: string, at: number): { value: TrustedNetRow[]; action: string; target: string } {
  const p = a.payload; const net = String(p.net ?? ""); const label = String(p.label ?? "");
  const why = trustedNetBlock(net, label, cur.map((n) => n.net)); if (why) throw new ApplyConflict(`${why} Reject this request.`);
  const added: TrustedNetRow = { id: String(p.id), net, label, requestedBy: a.requestedByName, approvedBy: approvers, at };
  return { value: [...cur, added], action: "team.network.trusted", target: `${net} (${label}); requested by ${a.requestedByName}, approved by ${approvers}` };
}
/** Writes one kind's entry of a company's retention settings (null removes it). */
async function writeGovernance(q: Tx, tenantId: string, actorId: string, next: CompanyGovernance, at: number) {
  await q.query(`insert into tenant_settings (tenant_id, governance, updated_by, updated_ms) values ($1, $2::jsonb, $3, $4)
    on conflict (tenant_id) do update set governance = excluded.governance, updated_by = excluded.updated_by, updated_ms = excluded.updated_ms, version = tenant_settings.version + 1`,
    [tenantId, JSON.stringify(next), actorId, at]);
}
/** What an approved loosening changes: the value in force must still be the one the request started from (else it is rejected and asked again). */
export function applySettingApproval(a: ApprovalRow, cur: CompanyGovernance, platform: PlatformGovernance, approvers: string, at: number): { value: CompanyGovernance; target: string } {
  const p = a.payload; const def = settingDef(String(p.key));
  if (!def) throw new ApplyConflict("Unknown setting. Reject this request.");
  if (platform.locks[def.key] !== undefined) throw new ApplyConflict("Selvara locked this setting since the request. Reject this request.");
  const to = p.to as SettingValue;
  if (!validValue(def, to) || !withinLimit(def, platform.tier, to)) throw new ApplyConflict("The plan no longer allows this value. Reject this request.");
  if (effective(def, platform, cur) !== p.from) throw new ApplyConflict("The setting changed since the request. Reject this request and ask again.");
  return { value: withSetting(cur, def.key, to, { by: a.requestedByName, byId: a.requestedBy }, at, String(p.reason ?? "")),
    target: `${def.label}: ${labelOf(def, p.from as SettingValue)} → ${labelOf(def, to)}; reason: ${p.reason}; requested by ${a.requestedByName}, approved by ${approvers}` };
}
async function writeRetention(q: Tx, tenantId: string, actorId: string, kind: string, value: RetentionSettings[string] | null, at: number) {
  await q.query(`insert into tenant_settings (tenant_id, retention, updated_by, updated_ms) values ($1, case when $3::jsonb is null then '{}'::jsonb else jsonb_build_object($2::text, $3::jsonb) end, $4, $5)
    on conflict (tenant_id) do update set retention = case when $3::jsonb is null then tenant_settings.retention - $2::text else jsonb_set(tenant_settings.retention, array[$2::text], $3::jsonb) end,
      updated_by = excluded.updated_by, updated_ms = excluded.updated_ms, version = tenant_settings.version + 1`, [tenantId, kind, value ? JSON.stringify(value) : null, actorId, at]);
}
/** What an approved shorter period or hold release changes, checked again against the current settings (it may have changed since). */
export function applyRetentionApproval(a: ApprovalRow, cur: RetentionSettings, approvers: string): { value: RetentionSettings[string] | null; action: string; target: string } {
  const p = a.payload; const id = String(p.id); const d = retentionDef(id); if (!d) throw new ApplyConflict("Unknown record type. Reject this request.");
  const row = resolveRetention(cur).find((x) => x.id === id)!; const entry = { ...(cur[id] ?? {}) };
  if (a.kind === "team-retention") {
    const m = Number(p.months);
    if (!Number.isInteger(m) || m < d.floor || m >= row.months) throw new ApplyConflict("The period changed since the request. Reject this request and ask again.");
    entry.months = m;
    return { value: entry, action: "team.retention.changed", target: `${d.label}: ${row.months} → ${m} months; requested by ${a.requestedByName}, approved by ${approvers}; reason: ${String(p.reason)}` };
  }
  if (!row.hold) throw new ApplyConflict("There is no legal hold any more. Reject this request.");
  delete entry.hold;
  return { value: Object.keys(entry).length ? entry : null, action: "team.retention.hold_released", target: `${d.label}; requested by ${a.requestedByName}, approved by ${approvers}; reason: ${String(p.reason)}` };
}

/** A stand-in's domain row without its company. */
const plainDomain = (x: CompanyDomain & { tenantId: string }): CompanyDomain => {
  const out: Partial<CompanyDomain & { tenantId: string }> = structuredClone(x); delete out.tenantId; return out as CompanyDomain;
};
/** In-memory directory for the server tests. Audit entries go to the store's log, as the real one writes them to audit_log. */
export class MemoryDirectory implements Directory {
  companies = new Map<string, Company & { status: "Active" | "Suspended" | "Closed" }>();
  memberships: { tenantId: string; userId: string; role: string; status: MemberStatus; since: number; decidedAt?: number; decidedBy?: string; reason?: string; designation?: Designation | null; duties?: string[]; lastActive?: number; /** 0041 */ source?: string; /** 0044 */ manager?: string | null; /** 0017 */ rejected?: boolean; /** 0003 */ invitedBy?: string }[] = [];
  staff = new Map<string, PlatformRole>();
  lockouts = new Map<string, Lockout>();
  /** Inside a workspace unit of work every call is refused as a second connection (connGuard.ts), except ending or suspending a membership and reading
   *  one for the acting member, which join it in the database (Db.within) when they act for the same company and person. */
  constructor(private store: Store) {
    (store as MemoryStore).teamRequests = () => this.requests;
    (store as MemoryStore).memberRoles = (tenantId) => this.memberships.filter((m) => m.tenantId === tenantId && m.status === "Active").map((m) => ({ userId: m.userId, role: m.role }));
    guardStandIn(this, "dir", {
      removeMember: (tenantId: string, actorId: string) => [tenantId, actorId],
      suspendMember: (tenantId: string, actorId: string) => [tenantId, actorId],
      membership: (tenantId: string, userId: string, actorId?: string) => [tenantId, actorId ?? userId],
    }, ["addCompany", "addMember"]);
  }
  /** Test helper: a company with an id, code and name. */
  addCompany(ref: string, name: string) { const id = `00000000-0000-4000-8000-${String(this.companies.size + 1).padStart(12, "0")}`; this.companies.set(id, { id, ref, name, status: "Active" }); return id; }
  /** Test helper. Like 0034's backfill, a company's first active admin is its Company Owner (no audit entry: the company existed before). */
  addMember(tenantId: string, userId: string, role: string, status: MemberStatus = "Active") {
    const since = this.memberships.filter((m) => m.tenantId === tenantId).length; // insertion order stands for created_ms
    const owner = role === "admin" && status === "Active" && !this.memberships.some((m) => m.tenantId === tenantId && m.designation === "owner");
    this.memberships.push({ tenantId, userId, role, status, since, designation: owner ? "owner" : null });
  }
  /** As 0034's triggers: a member who is no longer an active admin loses their designation; a company with an active admin and no owner gets
   *  one (deputy first, then the longest-serving admin), written to its log. `lost`: the member who held the owner role, if that is why. */
  private async succession(tenantId: string, at: number, lost?: string) {
    await this.endSettingsRights(tenantId, at);
    for (const m of this.memberships) if (m.tenantId === tenantId && m.designation && (m.role !== "admin" || m.status !== "Active")) m.designation = null;
    if (this.memberships.some((m) => m.tenantId === tenantId && m.designation === "owner")) return;
    const admins = this.memberships.filter((m) => m.tenantId === tenantId && m.role === "admin" && m.status === "Active");
    const next = successorOf(admins.map((m) => ({ userId: m.userId, since: m.since, designation: m.designation ?? null }))); if (!next) return;
    const m = admins.find((x) => x.userId === next)!; const wasDeputy = m.designation === "deputy"; m.designation = "owner";
    if (!lost) return; // as 0034: succession is audited, a company's first owner is not
    const who = await this.person(next) || "A company admin"; const prev = (await this.person(lost)) || "the previous owner";
    await this.store.audit({ at, actor: "System", action: "company.owner.succeeded",
      target: `${who} became Company Owner (${prev} left the role; ${wasDeputy ? "the deputy succeeded)" : "no deputy: the longest-serving admin succeeded)"}`,
      cat: "Access", space: "ws", ip: "database", tenantId });
  }
  /** As 0051's trigger on the settings: only active company admins are delegates. */
  private async activeOnly(tenantId: string, gov: CompanyGovernance): Promise<CompanyGovernance> {
    const admins = await this.admins(tenantId); const g = structuredClone(gov); return { ...g, delegates: g.delegates.filter((x) => admins.includes(x)) };
  }
  /** As 0051's trigger on the memberships: a member who is no longer an active admin no longer manages governance settings. */
  private async endSettingsRights(tenantId: string, at: number) {
    const gov = this.governance.get(tenantId); if (!gov?.delegates.length) return;
    const admins = await this.admins(tenantId); const gone = gov.delegates.filter((x) => !admins.includes(x)); if (!gone.length) return;
    this.governance.set(tenantId, await this.activeOnly(tenantId, gov));
    for (const id of gone) await this.store.audit({ at, actor: "System", action: "governance.delegate.removed", target: `${(await this.person(id)) || "A member"}; no longer an active Company Admin`, cat: "Access", space: "ws", ip: "database", tenantId });
  }
  private ownerOf = (tenantId: string) => this.memberships.find((m) => m.tenantId === tenantId && m.designation === "owner")?.userId;
  private company(id: string) { const c = this.companies.get(id); return c && c.status === "Active" ? { id: c.id, ref: c.ref, name: c.name } : null; }
  async platformRole(userId: string) { return this.staff.get(userId) ?? null; }
  async companiesOf(userId: string) {
    return this.memberships.filter((m) => m.userId === userId && m.status === "Active").flatMap((m) => { const c = this.company(m.tenantId); return c ? [{ company: c, role: m.role }] : []; })
      .sort((a, b) => a.company.name.localeCompare(b.company.name));
  }
  async inPausedCompany(userId: string) { return this.memberships.some((m) => m.userId === userId && m.status === "Active" && this.companies.get(m.tenantId)?.status === "Suspended"); }
  async suspendedIn(userId: string) { return this.memberships.filter((m) => m.userId === userId && m.status === "Suspended").flatMap((m) => this.companies.get(m.tenantId)?.name ?? []).sort((a, b) => a.localeCompare(b)); }
  async inSeveralCompanies(userId: string) { return this.memberships.filter((m) => m.userId === userId && (m.status === "Active" || m.status === "Suspended") && this.companies.get(m.tenantId)?.status !== "Closed").length > 1; }
  async holdsMembership(userId: string) { return this.memberships.some((m) => m.userId === userId && (m.status === "Active" || m.status === "Suspended")); }
  async membership(tenantId: string, userId: string) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId); const c = this.company(tenantId);
    return m && c ? { company: c, role: m.role, status: m.status } : null;
  }
  async companyByCode(code: string) { const c = [...this.companies.values()].find((x) => x.ref === code.trim().toLowerCase() && x.status === "Active"); return c?.id ?? null; }
  async requestToJoin(tenantId: string, userId: string, at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId);
    if (m && m.status !== "Removed") return false;
    if (m) Object.assign(m, { role: "employee", status: "Pending", since: at, decidedAt: undefined, decidedBy: undefined, reason: undefined });
    else this.memberships.push({ tenantId, userId, role: "employee", status: "Pending", since: at });
    await this.store.audit(entry); return true;
  }
  async members(tenantId: string, _actorId: string, status?: MemberStatus) {
    const out: MemberRow[] = [];
    for (const m of this.memberships.filter((x) => x.tenantId === tenantId && (!status || x.status === status))) {
      const p = await this.store.profileById(m.userId); if (p) out.push({ userId: m.userId, person: p.person, email: p.email, role: m.role, status: m.status, since: m.since, decidedAt: m.decidedAt, designation: m.designation ?? null, duties: [...(m.duties ?? [])], ...(m.lastActive === undefined ? {} : { lastActive: m.lastActive }), manager: m.manager ?? null, ...(m.status === "Suspended" && m.reason ? { reason: m.reason } : {}) });
    }
    return out.sort((a, b) => a.person.localeCompare(b.person));
  }
  async membersOutside(tenantId: string, domains: readonly string[]) {
    return (await this.members(tenantId, "", "Active")).filter((m) => !domains.includes(m.email.toLowerCase().split("@").pop()!)).map((m) => ({ name: m.person, email: m.email }));
  }
  async leftMember(tenantId: string, _actorId: string, email: string) {
    const p = await this.store.profileByEmail(email.trim().toLowerCase()); const m = p && this.memberships.find((x) => x.tenantId === tenantId && x.userId === p.id);
    if (!m || !((m.status === "Removed" && !m.rejected) || ((m.status === "Removed" || m.status === "Pending") && (m.invitedBy || m.source || m.lastActive !== undefined)))) return null;
    return { id: m.userId, at: m.status === "Removed" && !m.rejected ? m.decidedAt ?? 1 : null };
  }
  async leavers(tenantId: string) {
    const emails: string[] = []; const names: string[] = [];
    const left = this.memberships.filter((x) => x.tenantId === tenantId && x.status === "Removed" && (!x.rejected || x.invitedBy || x.source || x.lastActive !== undefined));
    for (const m of left.sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0))) { const p = await this.store.profileById(m.userId); if (p) { emails.push(p.email); names.push(p.person); } }
    return { emails: emails.slice(0, LEAVERS_MAX), names: names.slice(0, LEAVERS_MAX), cut: emails.length > LEAVERS_MAX };
  }
  async decide(tenantId: string, actorId: string, userId: string, to: "Active" | "Removed", reason: string, at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Pending"); if (!m) return false;
    Object.assign(m, { status: to, decidedBy: actorId, reason, decidedAt: at, rejected: to === "Removed" }); await this.store.audit(entry); return true;
  }
  async lockoutOf(tenantId: string) { return this.lockouts.get(tenantId) ?? { preset: "standard" }; }
  async lockoutsOf(userId: string) { return (await this.companiesOf(userId)).map((c) => this.lockouts.get(c.company.id) ?? { preset: "standard" }); }
  async setLockout(tenantId: string, _actorId: string, lockout: Lockout, _at: number, entry: AuditRow) { this.lockouts.set(tenantId, lockout); await this.store.audit(entry); }
  joinDomains = new Map<string, string[]>();
  retention = new Map<string, RetentionSettings>();
  nets = new Map<string, TrustedNetRow[]>();
  governance = new Map<string, CompanyGovernance>();
  /** What the platform set per company (governance_platform, 0035): written by MemoryPlatform when a platform-governance request is approved. */
  govPlatform = new Map<string, PlatformGovernance>();
  async governanceOf(tenantId: string) {
    return { company: await this.activeOnly(tenantId, this.governance.get(tenantId) ?? NO_GOVERNANCE), platform: structuredClone(this.govPlatform.get(tenantId) ?? DEFAULT_PLATFORM) };
  }
  async setGovernance(tenantId: string, _actorId: string, next: CompanyGovernance, _at: number, entry: AuditRow) {
    this.governance.set(tenantId, await this.activeOnly(tenantId, next)); await this.store.audit(entry);
  }
  async retentionOf(tenantId: string) { return structuredClone(this.retention.get(tenantId) ?? {}); }
  async setRetentionEntry(tenantId: string, _actorId: string, kind: string, value: RetentionSettings[string] | null, _at: number, entry: AuditRow) {
    const cur = this.retention.get(tenantId) ?? {}; if (value) cur[kind] = structuredClone(value); else delete cur[kind]; this.retention.set(tenantId, cur); await this.store.audit(entry);
  }
  async joinPolicy(tenantId: string) { return { domains: [...(this.joinDomains.get(tenantId) ?? [])], company: this.companies.get(tenantId)?.name ?? "" }; }
  async trustedNets(tenantId: string) { return structuredClone(this.nets.get(tenantId) ?? []); }
  async trustedNetsOf(userId: string) { return [...new Set((await this.companiesOf(userId)).flatMap((c) => (this.nets.get(c.company.id) ?? []).map((n) => n.net)))]; }
  async removeTrustedNet(tenantId: string, _actorId: string, id: string, _at: number, entry: (n: TrustedNetRow) => AuditRow) {
    const cur = this.nets.get(tenantId) ?? []; const gone = cur.find((n) => n.id === id); if (!gone) return null;
    this.nets.set(tenantId, cur.filter((n) => n.id !== id)); await this.store.audit(entry(gone)); return structuredClone(gone);
  }
  /** SSO phase S1: every company's domains in one list, so the stand-in keeps the database's rule that a domain is Verified once at most. */
  domainRows: (CompanyDomain & { tenantId: string })[] = [];
  async ssoTenantOfDomain(domain: string) {
    const row = this.domainRows.find((x) => x.domain === domain.trim().toLowerCase() && x.status === "Verified");
    return row && this.companies.get(row.tenantId)?.status === "Active" ? row.tenantId : null;
  }
  async domains(tenantId: string) {
    return this.domainRows.filter((x) => x.tenantId === tenantId).map(plainDomain).sort((a, b) => a.domain.localeCompare(b.domain));
  }
  async addDomain(tenantId: string, _actorId: string, row: CompanyDomain, _at: number, entry: AuditRow) {
    if (this.domainRows.some((x) => x.tenantId === tenantId && x.domain === row.domain)) return false;
    this.domainRows.push({ ...structuredClone(row), status: "Pending", failures: 0, verifiedAt: null, lastCheckAt: null, tenantId }); await this.store.audit(entry); return true;
  }
  async checkDomain(tenantId: string, _actorId: string, id: string, from: { status: DomainStatus; failures: number }, next: DomainCheck, _at: number, entry: AuditRow | null) {
    const x = this.domainRows.find((r) => r.tenantId === tenantId && r.id === id);
    if (!x || x.status !== from.status || x.failures !== from.failures) return "changed" as const;
    if (next.status === "Verified" && this.domainRows.some((r) => r !== x && r.domain === x.domain && r.status === "Verified")) return "taken" as const;
    Object.assign(x, next); if (entry) await this.store.audit(entry); return "ok" as const;
  }
  async removeDomain(tenantId: string, _actorId: string, id: string, _at: number, entry: (d: CompanyDomain) => AuditRow) {
    const i = this.domainRows.findIndex((r) => r.tenantId === tenantId && r.id === id); if (i < 0) return null;
    const gone = plainDomain(this.domainRows.splice(i, 1)[0]); await this.store.audit(entry(gone)); return gone;
  }
  async companyStatus(tenantId: string) { return this.companies.get(tenantId)?.status ?? null; }
  async setJoinDomains(tenantId: string, _actorId: string, domains: string[], _at: number, entry: AuditRow) { this.joinDomains.set(tenantId, [...domains]); await this.store.audit(entry); }

  requests: (ApprovalRow & { tenantId: string })[] = [];
  invites: (InvitationRow & { tenantId: string; tokenHash: string | null; invitedById: string })[] = [];
  private uuid(n: number, kind: string) { return `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`; }
  private async person(id: string) { return (await this.store.profileById(id))?.person ?? ""; }
  async admins(tenantId: string) { return this.memberships.filter((m) => m.tenantId === tenantId && m.role === "admin" && m.status === "Active").map((m) => m.userId); }
  private change(tenantId: string, userId: string, from: string, to: string): "ok" | "changed" | "owner" {
    if (to !== "admin" && this.ownerOf(tenantId) === userId) return "owner";
    if (from === "admin" && to !== "admin" && this.memberships.filter((m) => m.tenantId === tenantId && m.role === "admin" && m.status === "Active").length <= 1) return "changed";
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active" && x.role === from); if (!m) return "changed";
    m.role = to; if (!canHoldDuties(to)) m.duties = []; return "ok";
  }
  /** As withdrawAboutOwner: the offboarding requests are in the workspace stand-in, which shares this store. */
  private async withdrawAboutOwner(tenantId: string, userId: string, log: Log) {
    const elsewhere = (this.store as MemoryStore).workspaceRequests?.() ?? [];
    const open = [...this.requests.filter((x) => x.kind === "team-role" && x.subject === userId), ...elsewhere.filter((x) => x.kind === "offboard" && x.payload.personId === userId)].filter((x) => x.tenantId === tenantId && x.status === "Pending");
    for (const x of open) { x.status = "Withdrawn"; x.decidedReason = OWNER_NOW; await this.store.audit(log(`approval.${x.kind}.withdrawn`, `${x.title} (${x.id}); ${OWNER_NOW}`)); }
  }
  /** As ClosedConflict in the database's decision: the request is closed and the decision refused. */
  async closeAboutOwner(a: ApprovalRow, log: Log): Promise<Outcome> {
    a.status = "Withdrawn"; a.decidedReason = OWNER_NOW; await this.store.audit(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id}); ${OWNER_NOW}`));
    return { ok: false, code: 409, error: ownerKeeps().message };
  }
  async setRole(tenantId: string, _actorId: string, userId: string, from: string, to: string, at: number, entry: AuditRow) {
    const ok = this.change(tenantId, userId, from, to) === "ok";
    if (ok) { await this.store.audit(entry); await this.succession(tenantId, at); } return ok;
  }
  async designations(tenantId: string) {
    const d = (k: Designation) => this.memberships.find((m) => m.tenantId === tenantId && m.designation === k)?.userId ?? null;
    return { owner: d("owner"), deputy: d("deputy") };
  }
  async dutyFacts(tenantId: string, userId: string) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active");
    return m ? { role: m.role, duties: [...(m.duties ?? [])], tier: (this.govPlatform.get(tenantId) ?? DEFAULT_PLATFORM).tier } : null;
  }
  async setDuties(tenantId: string, _actorId: string, userId: string, from: string[], to: string[], _at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active");
    if (!m || JSON.stringify(m.duties ?? []) !== JSON.stringify(from)) return false;
    m.duties = [...to]; await this.store.audit(entry); return true;
  }
  async setManager(tenantId: string, _actorId: string, userId: string, from: string | null, to: string | null, _at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active");
    if (!m || (m.manager ?? null) !== from || to === userId) return false;
    m.manager = to; await this.store.audit(entry); return true;
  }
  async setDeputy(tenantId: string, _actorId: string, userId: string | null, _at: number, entry: AuditRow) {
    const t = userId ? this.memberships.find((m) => m.tenantId === tenantId && m.userId === userId && m.role === "admin" && m.status === "Active" && !m.designation) : null;
    if (userId && !t) return false;
    for (const m of this.memberships) if (m.tenantId === tenantId && m.designation === "deputy") m.designation = null;
    if (t) t.designation = "deputy";
    await this.store.audit(entry); return true;
  }
  async pendingApproval(tenantId: string, _actorId: string, kind: string, subject: string, at: number) { return this.requests.some((a) => a.tenantId === tenantId && a.kind === kind && a.subject === subject && a.status === "Pending" && a.expiresAt > at); }
  async requestApproval(tenantId: string, actorId: string, a: NewApproval, at: number, entry: AuditRow) {
    const id = this.uuid(this.requests.length + 1, "a");
    this.requests.unshift({ tenantId, id, kind: a.kind, title: a.title, subject: a.subject, payload: a.payload, needs: a.needs, approverRoles: a.approverRoles, forbid: a.forbid, requestedBy: actorId, requestedByName: await this.person(actorId), status: "Pending", createdAt: at, expiresAt: at + a.ttlMs, votes: [] });
    await this.store.audit({ ...entry, target: `${entry.target} (${id})` }); return id;
  }
  async approvals(tenantId: string) { return this.requests.filter((a) => a.tenantId === tenantId).map(({ tenantId: _t, ...a }) => (void _t, structuredClone(a))); }
  async decideApproval(tenantId: string, actor: { id: string; role: string }, id: string, approve: boolean, reason: string, at: number, log: Log): Promise<Outcome> {
    const a = this.requests.find((x) => x.tenantId === tenantId && x.id === id);
    if (a && a.status === "Pending" && a.expiresAt <= at) { a.status = "Expired"; await this.store.audit(log(`approval.${a.kind}.expired`, `${a.title} (${a.id})`)); }
    const no = refuse(a, actor, at); if (no || !a) return no!;
    if (!approve) { a.status = "Rejected"; a.decidedReason = reason; a.rejectedBy = await this.person(actor.id); await this.store.audit(log(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`)); return { ok: true, status: "Rejected" }; }
    const who = await this.person(actor.id);
    if (a.votes.length + 1 < a.needs) { a.votes.push({ by: actor.id, byName: who, at, reason }); await this.store.audit(log(`approval.${a.kind}.approval.recorded`, approvalRecordedText(a, reason))); return { ok: true, status: "Pending" }; }
    const p = a.payload; const approvers = names(a, who);
    // apply first: a change that can no longer be made leaves the request untouched, as the rolled-back transaction does
    if (a.kind === "team-role") {
      const done = this.change(tenantId, String(p.userId), String(p.from), String(p.to));
      if (done === "owner") return this.closeAboutOwner(a, log);
      if (done !== "ok") return { ok: false, code: 409, error: ROLE_CHANGED };
    } else if (a.kind === "team-resume") {
      if (!this.resume(tenantId, a.requestedBy, String(p.userId), String(p.role), at)) return { ok: false, code: 409, error: RESUME_CHANGED };
    } else if (a.kind === "team-invite") {
      if (this.invites.some((x) => x.tenantId === tenantId && x.email === p.email && x.status === "Pending")) return { ok: false, code: 409, error: "An invitation for this email is already pending. Reject this request." };
    } else if (a.kind === "team-owner") {
      const from = this.memberships.find((m) => m.tenantId === tenantId && m.userId === a.requestedBy && m.designation === "owner");
      const to = this.memberships.find((m) => m.tenantId === tenantId && m.userId === String(p.to) && m.role === "admin" && m.status === "Active");
      if (!from) return { ok: false, code: 409, error: "The requester is no longer the Company Owner. Reject this request." };
      if (!to) return { ok: false, code: 409, error: "The new Company Owner is no longer an active admin. Reject this request." };
      await this.withdrawAboutOwner(tenantId, to.userId, log); from.designation = null; to.designation = "owner";
    } else if (a.kind === "team-duty") {
      const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === String(p.userId) && x.status === "Active");
      const block = m ? dutyChangeBlock({ self: false, role: m.role, duty: p.duty, on: true, stored: m.duties ?? [], tier: (this.govPlatform.get(tenantId) ?? DEFAULT_PLATFORM).tier, pending: false }) : "The member is no longer active.";
      if (block) return { ok: false, code: 409, error: `${block} Reject this request.` };
      m!.duties = [...(m!.duties ?? []), String(p.duty)];
    }
    let retention: ReturnType<typeof applyRetentionApproval> | null = null; let network: ReturnType<typeof applyNetworkApproval> | null = null;
    let setting: ReturnType<typeof applySettingApproval> | null = null;
    try {
      if (a.kind === "team-setting") setting = applySettingApproval(a, this.governance.get(tenantId) ?? NO_GOVERNANCE, this.govPlatform.get(tenantId) ?? DEFAULT_PLATFORM, names(a, who), at);
      if (a.kind === "team-retention" || a.kind === "team-hold") retention = applyRetentionApproval(a, this.retention.get(tenantId) ?? {}, names(a, who));
      if (a.kind === "team-network") network = applyNetworkApproval(a, this.nets.get(tenantId) ?? [], names(a, who), at);
    } catch (e) { if (e instanceof ApplyConflict) return { ok: false, code: 409, error: e.message }; throw e; }
    a.votes.push({ by: actor.id, byName: who, at, reason }); a.status = "Approved"; a.decidedReason = reason;
    await this.store.audit(log(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`));
    if (a.kind === "team-role") { await this.store.audit(log("member.role.changed", `${p.name}: ${p.from} → ${p.to}; requested by ${a.requestedByName}, approved by ${approvers}`)); await this.succession(tenantId, at); }
    else if (a.kind === "team-resume") await this.store.audit(log("member.resumed", `${p.name}; reason: ${p.reason}; requested by ${a.requestedByName}, approved by ${approvers}`));
    else if (a.kind === "team-duty") await this.store.audit(log("member.duty.granted", `${p.name}: ${dutyName(p.duty)}; requested by ${a.requestedByName}, approved by ${approvers}`));
    else if (a.kind === "team-owner") await this.store.audit(log("company.owner.transferred", `${p.fromName} → ${p.toName}; requested by ${a.requestedByName}, approved by ${approvers}`));
    else if (setting) { this.governance.set(tenantId, await this.activeOnly(tenantId, setting.value)); await this.store.audit(log("governance.setting.changed", setting.target)); }
    else if (network) { this.nets.set(tenantId, network.value); await this.store.audit(log(network.action, network.target)); }
    else if (retention) { const cur = this.retention.get(tenantId) ?? {}; if (retention.value) cur[String(p.id)] = retention.value; else delete cur[String(p.id)]; this.retention.set(tenantId, cur); await this.store.audit(log(retention.action, retention.target)); }
    else { const iid = await this.addInvite(tenantId, a.requestedBy, { email: String(p.email), role: String(p.role), tokenHash: null, approvalId: a.id }, at); await this.store.audit(log("member.invited", `${p.email} (${p.role}); ${iid}; requested by ${a.requestedByName}, approved by ${approvers}`)); }
    return { ok: true, status: "Approved" };
  }
  /** As the change platform_assist_decide (0034) makes for an approved platform-assisted request: the entry's action and text, or null
   *  when the change can no longer be made (the request stays pending). */
  async applyAssisted(a: ApprovalRow & { tenantId: string }, at: number, log: Log): Promise<{ action: string; target: string } | null> {
    const p = a.payload; const t = a.tenantId;
    if (a.kind === "team-invite") {
      const email = String(p.email ?? "").trim().toLowerCase(); const prof = await this.store.profileByEmail(email);
      if (!email || !p.role || (prof && this.memberships.some((m) => m.tenantId === t && m.userId === prof.id && m.status === "Active")) || (prof && this.staff.has(prof.id))) return null;
      for (const x of this.invites) if (x.tenantId === t && x.email === email && x.status === "Pending" && x.expiresAt <= at) x.status = "Expired";
      const id = await this.addInvite(t, a.requestedBy, { email, role: String(p.role), tokenHash: null, approvalId: a.id }, at); if (!id) return null;
      return { action: "member.invited", target: `${email} (${p.role})` };
    }
    if (a.kind === "team-role") {
      const done = this.change(t, String(p.userId), String(p.from), String(p.to));
      if (done === "owner") await this.closeAboutOwner(a, log);
      if (done !== "ok") return null;
      await this.succession(t, at);
      return { action: "member.role.changed", target: `${p.name ?? ""}: ${p.from} → ${p.to}` };
    }
    if (a.kind === "team-owner") {
      const from = this.memberships.find((m) => m.tenantId === t && m.userId === a.requestedBy && m.designation === "owner");
      const to = this.memberships.find((m) => m.tenantId === t && m.userId === String(p.to) && m.role === "admin" && m.status === "Active");
      if (!from || !to) return null;
      await this.withdrawAboutOwner(t, to.userId, log); from.designation = null; to.designation = "owner";
      return { action: "company.owner.transferred", target: `${p.fromName ?? ""} → ${p.toName ?? ""}` };
    }
    if (a.kind === "team-setting" && isAssistedSetting(String(p.key ?? ""))) { // as 0043: the setting is checked again, then written
      try {
        const def = settingDef(String(p.key))!; const r = applySettingApproval(a, this.governance.get(t) ?? NO_GOVERNANCE, this.govPlatform.get(t) ?? DEFAULT_PLATFORM, "", at);
        this.governance.set(t, await this.activeOnly(t, r.value));
        return { action: "governance.setting.changed", target: `${def.label}: ${labelOf(def, p.from as SettingValue)} → ${labelOf(def, p.to as SettingValue)}; reason: ${String(p.reason ?? "")}` };
      } catch (e) { if (e instanceof ApplyConflict) return null; throw e; }
    }
    return null;
  }
  async withdrawAccessRequests(tenantId: string, subject: string, log: Log): Promise<number> {
    const open = this.requests.filter((x) => x.tenantId === tenantId && x.subject === subject && ACCESS_KINDS.includes(x.kind) && x.status === "Pending");
    for (const a of open) { a.status = "Withdrawn"; await this.store.audit(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`)); }
    return open.length;
  }
  async withdrawApproval(tenantId: string, actor: { id: string; role: string }, id: string, _at: number, log: Log): Promise<Outcome> {
    const a = this.requests.find((x) => x.tenantId === tenantId && x.id === id); if (!a) return { ok: false, code: 404, error: "Request not found." };
    const why = withdrawBlock({ key: actor.id, base: actor.role }, a); if (why) return { ok: false, code: a.status !== "Pending" ? 409 : 403, error: why };
    a.status = "Withdrawn"; await this.store.audit(log(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`)); return { ok: true, status: "Withdrawn" };
  }
  private async addInvite(tenantId: string, actorId: string, i: { email: string; role: string; tokenHash: string | null; approvalId?: string }, at: number) {
    if (this.invites.some((x) => x.tenantId === tenantId && x.email === i.email && x.status === "Pending")) return null;
    const id = this.uuid(this.invites.length + 1, "b");
    this.invites.unshift({ tenantId, id, email: i.email, role: i.role, status: "Pending", invitedBy: await this.person(actorId), invitedById: actorId, createdAt: at, expiresAt: at + INVITE_MS, linkAt: i.tokenHash ? at : undefined, approvalId: i.approvalId, tokenHash: i.tokenHash });
    return id;
  }
  private view(x: (typeof this.invites)[number]): InvitationRow { const { tenantId: _t, tokenHash: _h, invitedById: _i, ...v } = x; void _t; void _h; void _i; return { ...v }; }
  async invitations(tenantId: string) { return this.invites.filter((x) => x.tenantId === tenantId).map((x) => this.view(x)); }
  async sweepInvitations(tenantId: string, _actorId: string, at: number, log: Log) {
    const oldest = <T extends { createdAt: number; id: string }>(a: T, b: T) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    const inv = this.invites.filter((x) => x.tenantId === tenantId && x.status === "Pending" && x.expiresAt <= at).sort(oldest).slice(0, TEAM_SWEEP_MAX);
    for (const x of inv) { x.status = "Expired"; await this.store.audit(log("member.invitation.expired", `${x.email} (${x.role}); ${x.id}`)); }
    return inv.length;
  }
  async createInvitation(tenantId: string, actorId: string, i: { email: string; role: string; tokenHash: string | null; approvalId?: string }, at: number, entry: AuditRow) {
    const id = await this.addInvite(tenantId, actorId, i, at); if (id) await this.store.audit({ ...entry, target: `${entry.target}; ${id}` }); return id;
  }
  async setInvitationLink(tenantId: string, _actorId: string, id: string, tokenHash: string, at: number, entry: AuditRow) {
    const x = this.invites.find((v) => v.tenantId === tenantId && v.id === id && v.status === "Pending" && v.expiresAt > at); if (!x) return null;
    x.tokenHash = tokenHash; x.linkAt = at; await this.store.audit(entry); return this.view(x);
  }
  async revokeInvitation(tenantId: string, _actorId: string, id: string, at: number, entry: AuditRow) {
    const x = this.invites.find((v) => v.tenantId === tenantId && v.id === id && v.status === "Pending"); if (!x) return false;
    x.status = "Revoked"; x.tokenHash = null; void at; await this.store.audit(entry); return true;
  }
  async invitationByToken(tokenHash: string) {
    const x = this.invites.find((v) => v.tokenHash === tokenHash && v.status === "Pending" && this.company(v.tenantId));
    return x ? { id: x.id, tenantId: x.tenantId, email: x.email, role: x.role, expiresAt: x.expiresAt } : null;
  }
  async invitationContext(tokenHash: string) {
    const x = this.invites.find((v) => v.tokenHash === tokenHash && v.status === "Pending" && this.company(v.tenantId));
    return x ? { company: this.company(x.tenantId)!.name, role: x.role, invitedBy: x.invitedBy, expiresAt: x.expiresAt } : null;
  }
  async removeMember(tenantId: string, actorId: string, userId: string, reason: string, at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && (x.status === "Active" || x.status === "Suspended")); if (!m) return "not-active" as const;
    if (m.role === "admin" && m.status === "Active" && (await this.admins(tenantId)).length <= 1) return "last-admin" as const;
    const lost = m.designation === "owner" ? userId : undefined;
    Object.assign(m, { status: "Removed", rejected: false, decidedBy: actorId, decidedAt: at, reason, duties: [] }); await this.store.audit(entry); await this.succession(tenantId, at, lost); return "ok" as const;
  }
  async suspendMember(tenantId: string, actorId: string, userId: string, reason: string, at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active"); if (!m) return "not-active" as const;
    if (m.designation === "owner") return "owner" as const;
    if (m.role === "admin" && (await this.admins(tenantId)).length <= 1) return "last-admin" as const;
    Object.assign(m, { status: "Suspended", decidedBy: actorId, decidedAt: at, reason, duties: [] }); await this.store.audit(entry); await this.succession(tenantId, at); return "ok" as const;
  }
  private resume(tenantId: string, actorId: string, userId: string, role: string, at: number) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Suspended" && x.role === role); if (!m) return false;
    Object.assign(m, { status: "Active", decidedBy: actorId, decidedAt: at, reason: "Resumed after a suspension" }); return true;
  }
  async resumeMember(tenantId: string, actorId: string, userId: string, role: string, at: number, entry: AuditRow) {
    const done = this.resume(tenantId, actorId, userId, role, at); if (done) await this.store.audit(entry); return done;
  }
  async provisionMember(tenantId: string, userId: string, at: number, entry: AuditRow, source: "scim" | "jit" = "scim") {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId);
    if (m?.status === "Active" || m?.status === "Suspended") return "already" as const;
    const reason = source === "jit" ? "Joined at the first single sign-on" : "Added by the identity provider (SCIM)";
    if (m) Object.assign(m, { role: "employee", status: "Active", decidedAt: at, decidedBy: undefined, reason, duties: [], designation: null, source, rejected: false });
    else this.memberships.push({ tenantId, userId, role: "employee", status: "Active", since: at, decidedAt: at, reason, source });
    await this.store.audit(entry); return m ? "restored" as const : "added" as const;
  }
  async touchMember(tenantId: string, userId: string, at: number) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active");
    if (m && (m.lastActive === undefined || m.lastActive < at - 3_600_000)) m.lastActive = at;
  }
  async expireMember(tenantId: string, userId: string, role: string, reason: string, at: number, entry: AuditRow) {
    const m = this.memberships.find((x) => x.tenantId === tenantId && x.userId === userId && x.status === "Active" && x.role === role && x.role !== "admin"); if (!m) return false;
    Object.assign(m, { status: "Removed", rejected: false, decidedBy: undefined, decidedAt: at, reason, duties: [] }); await this.store.audit(entry); return true;
  }
  async acceptInvitation(tenantId: string, userId: string, id: string, at: number, entry: AuditRow) {
    const x = this.invites.find((v) => v.tenantId === tenantId && v.id === id && v.status === "Pending" && v.expiresAt > at); if (!x) return false;
    const m = this.memberships.find((v) => v.tenantId === tenantId && v.userId === userId);
    if (m?.status === "Active" || m?.status === "Suspended") return false;
    x.status = "Accepted"; x.tokenHash = null;
    if (m) Object.assign(m, { role: x.role, status: "Active", decidedAt: at, decidedBy: undefined, reason: "Accepted an invitation", invitedBy: x.invitedBy, rejected: false });
    else this.memberships.push({ tenantId, userId, role: x.role, status: "Active", since: at, decidedAt: at, reason: "Accepted an invitation", invitedBy: x.invitedBy });
    await this.store.audit(entry); await this.succession(tenantId, at); return true;
  }
}
