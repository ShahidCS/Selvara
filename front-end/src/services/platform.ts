/* Admin Console in production (NEXT_PUBLIC_API_MODE=http, slice 3a). The server decides every rule: platform staff only, changes only by a
   platform super admin with a live elevation, and company changes through a request another super admin approves. These calls only carry
   the choice. */
import { apiFetch } from "./http";
import type { ApprovalItem } from "./team";
import type { ASSISTED_RESETS } from "@/lib/assistedReset";
import type { ResetReview } from "@/lib/resetReview";
import type { Tier } from "@/lib/governance";
import type { ChainCheck, ChainHead, ExpectedHead } from "@/lib/auditHead";
import type { CheckpointLineResult, CheckpointRefusal } from "@/lib/auditCheckpoint";

const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });

export interface ServerElevation { id: string; reason: string; ticket: string; startedAt: number; expiresAt: number }
/** Phase 4a: `elsewhere` when this person is elevated in another session (it allows nothing in this one). */
export const getElevation = () => apiFetch<{ elevation: ServerElevation | null; canElevate: boolean; elsewhere?: boolean }>("/admin/elevation");
/** GAP-084: the server's challenge for the passkey step-up before an elevation (this session, this purpose, once, 2 minutes). */
export const elevationChallenge = () => post<{ challenge: string; rpId: string; allow: string[]; expiresAt: number }>("/admin/elevation/challenge", {});
export interface PasskeyAssertion { id: string; authenticatorData: string; clientDataJSON: string; signature: string }
/** Starts the elevation with the passkey's answer to that challenge (the server verifies it, with user verification). */
export const startElevation = (reason: string, ticket: string, minutes: number, assertion: PasskeyAssertion) => post<{ elevation: ServerElevation }>("/admin/elevation", { reason, ticket, minutes, assertion });
export const endElevation = () => post<void>("/admin/elevation/end", {});

/** `pendingInvites`: open invitations of any role; `pendingAdminInvites`: open admin invitations (only these stop Invite first admin, GAP-078). */
export interface PlatformCompany { id: string; ref: string; name: string; status: "Active" | "Suspended" | "Closed"; createdAt: number; members: number; admins: number; pendingInvites: number; pendingAdminInvites: number; /** BP-010: the kinds of its records under a legal hold; while there is one it cannot be closed. */ holds?: string[]; /** Its closure is in the export window: only cancelling that closure changes it. */ closing?: boolean }
export const listCompanies = () => apiFetch<PlatformCompany[]>("/admin/companies");
/** A request another platform super admin approves; the company and its first admin's invitation exist only then. */
export const requestCompany = (ref: string, name: string, adminEmail: string) => post<{ pending: true; id: string }>("/admin/companies", { ref, name, adminEmail });
export const requestStatus = (ref: string, action: "suspend" | "reactivate", reason: string) => post<{ pending: true; id: string }>(`/admin/companies/${encodeURIComponent(ref)}/${action}`, { reason });
/** Emails the first admin's invitation link (only its hash is stored; a new one replaces the old). The link never comes back to the browser. */
/** GAP-077: closing a company. A request another elevated super admin approves; the company is then suspended, its admins and owners may export
 *  for 30 days, and the daily purge job deletes it. A cancellation during those 30 days is a request too. */
export interface CompanyClosure { tenantId: string; ref: string; name: string; status: "Window" | "Cancelled" | "Deleted"; reason: string; ticket: string; requestedBy: string; approvedBy: string; approvedAt: number; exportUntil: number; msLeft: number; due: boolean; /** BP-010: legal holds that stop its deletion. */ holds?: string[]; cancelledAt?: number; cancelledBy?: string; cancelReason?: string; deletedAt?: number; result?: Record<string, number> }
export const listClosures = () => apiFetch<CompanyClosure[]>("/admin/closures");
/** The company's tier and locks in force, and the settings a lock can be set on (SOD_MATRIX section 24). */
export interface CompanyGovernanceInfo { ref: string; company: string; tier: Tier; locks: Record<string, string>; pending: boolean; settings: { key: string; area: string; label: string; default: string | number; limit: string | number; locked: string | null }[] }
export const companyGovernance = (ref: string) => apiFetch<CompanyGovernanceInfo>(`/admin/companies/${encodeURIComponent(ref)}/governance`);
export const requestCompanyGovernance = (ref: string, tier: Tier, locks: Record<string, string>, reason: string, ticket: string) => post<{ pending: true; id: string }>(`/admin/companies/${encodeURIComponent(ref)}/governance`, { tier, locks, reason, ticket });
export const requestClose = (ref: string, reason: string, ticket: string) => post<{ pending: true; id: string }>("/admin/closures", { ref, reason, ticket });
export const requestCancelClose = (tenantId: string, reason: string, ticket: string) => post<{ pending: true; id: string }>(`/admin/closures/${encodeURIComponent(tenantId)}/cancel`, { reason, ticket });
/** GAP-078: asks to invite a new first admin to an active company with no active admin, no open admin invitation and no open invitation for
 *  this address. Another elevated platform super admin approves; the invitation exists only then (no link yet: Email first admin sends it). */
export const requestAdminInvite = (ref: string, adminEmail: string, reason: string) => post<{ pending: true; id: string }>(`/admin/companies/${encodeURIComponent(ref)}/admin-invite`, { adminEmail, reason });
export const adminLink = (ref: string) => post<{ emailed?: boolean; mail?: string; email: string; expiresAt: number }>(`/admin/companies/${encodeURIComponent(ref)}/admin-link`, {});

export const listPlatformRequests = () => apiFetch<ApprovalItem[]>("/admin/approvals");
/** Decision 4 (migration 0034): a company's people decision waiting for platform staff (the company has no second admin who could decide it, or
 *  nobody else who could approve a member's MFA reset or password recovery: 0052, with the `review` its approver reads).
 *  The request only: never workspace data. `block` says why this person cannot decide it now (not elevated). */
export interface AssistedRequest { id: string; ref: string; company: string; kind: "team-invite" | "team-role" | "team-owner" | "team-setting" | (typeof ASSISTED_RESETS)[number]; title: string; requester: string; createdAt: number; expiresAt: number;
  detail: { email?: string; role?: string; name?: string; from?: string; to?: string; toName?: string; key?: string }; review?: ResetReview; block: string | null }
export const listAssisted = () => apiFetch<AssistedRequest[]>("/admin/assisted-requests");
export const decideAssisted = (id: string, decision: "approve" | "reject", reason: string) => post<{ status: string; warning?: string }>(`/admin/assisted-requests/${encodeURIComponent(id)}/${decision}`, { reason });
/** Requests whose requester withdraws them without an elevation, as they asked for them (Platform Support too): each has a staff route of its own. */
/** The kinds a person withdraws without an elevation. */
export const WITHDRAW: Record<string, string> = { "mfa-reset-admin": "/admin/mfa/requests", "password-recovery-admin": "/admin/mfa/requests", "platform-audit-export": "/admin/audit/export-requests" };
export const decidePlatformRequest = (id: string, decision: "approve" | "reject" | "withdraw", reason = "", kind = "") => {
  const own = decision === "withdraw" ? WITHDRAW[kind] : undefined;
  return own ? post<{ status: string }>(`${own}/${encodeURIComponent(id)}/withdraw`, {}) : post<{ status: string }>(`/admin/approvals/${encodeURIComponent(id)}/${decision}`, { reason });
};
/** GAP-080: an MFA reset's requester withdraws it through the staff route, which needs no elevation (Platform Support may withdraw its own);
 *  approving and rejecting stay on the elevated decision route. */
export const decideMfaRequest = (id: string, decision: "approve" | "reject" | "withdraw", reason = "") =>
  decision === "withdraw" ? post<{ status: string }>(`/admin/mfa/requests/${encodeURIComponent(id)}/withdraw`, {}) : decidePlatformRequest(id, decision, reason);

export interface PlatformAuditEntry { seq: number; at: number; actor: string; action: string; target: string; ip: string; chainN: number | null; hash: string | null }
/** GAP-083: the list's filters: whole UTC days (YYYY-MM-DD, either or both), the entry a page continues from, and one exact action. */
export interface PlatformAuditQuery { from?: string; to?: string; before?: number; action?: string }
/** The query string for GET /admin/audit: only the filters that are set, each once. */
export const platformAuditPath = (q: PlatformAuditQuery = {}) => {
  const p = new URLSearchParams();
  for (const k of ["from", "to", "before", "action"] as const) { const v = q[k]; if (v !== undefined && v !== "") p.set(k, String(v)); }
  const qs = p.toString(); return qs ? `/admin/audit?${qs}` : "/admin/audit";
};
/** One page (300 entries, newest first; `next` continues it). The first page (no `before`) also carries the chain's verification. */
export const platformAudit = (q: PlatformAuditQuery = {}) =>
  apiFetch<{ entries: PlatformAuditEntry[]; next: number | null; verified?: boolean; firstBad?: number | null }>(platformAuditPath(q));
/** GAP-083: the platform's RoPA register (read-only). */
export interface RopaActivity { id: string; scope: string; name: string; purpose: string; basis: string; subjects: string; data: string; recipients: string; transfers: string; retention: string; tom: string }
export const platformRopa = () => apiFetch<{ activities: RopaActivity[]; note: string }>("/admin/audit/ropa");

/* Owner decision 2026-12-05: the platform's exports (GAP-082 the log for a range of whole UTC days, GAP-083 the RoPA register and an evidence
   package) are requests another elevated super admin approves under Requests; the requester then downloads each once, within 24 hours of the
   approval. The server records the request, the decision and the download, and the file's own entry (adminlog.exported, ropa.exported,
   evidence.package.generated) when it makes the file. */
export type PlatformExportWhat = "log" | "ropa" | "package";
export interface PlatformExportAsk { what: PlatformExportWhat; from?: string; to?: string; format?: "json" | "csv"; reason: string }
export interface PlatformExportRequest {
  id: string; title: string; what: PlatformExportWhat; from: string; to: string; format: "json" | "csv"; reason: string; status: ApprovalItem["status"]; requestedBy: string; mine: boolean;
  createdAt: number; expiresAt: number; approvedBy: string | null; approvedAt: number | null; downloadUntil: number | null; download: "Ready" | "Downloaded" | "Window ended" | null;
}
export type PlatformExportFile =
  | { what: "log"; from: string; to: string; entries: PlatformAuditEntry[]; chainHead: ChainHead }
  | { what: "ropa"; format: "json" | "csv"; activities: RopaActivity[] }
  | { what: "package"; id: string; fileName: string; content: string; entries: number; entriesSha256: string; chainHead: ChainHead };
export const requestPlatformExport = (ask: PlatformExportAsk) => post<{ pending: true; id: string }>("/admin/audit/export-requests", ask);
export const listPlatformExports = () => apiFetch<PlatformExportRequest[]>("/admin/audit/export-requests");
export const downloadPlatformExport = (id: string) => post<PlatformExportFile>(`/admin/audit/export-requests/${encodeURIComponent(id)}/download`, {});
export const withdrawPlatformExport = (id: string) => post<{ status: string }>(`/admin/audit/export-requests/${encodeURIComponent(id)}/withdraw`, {});
/** GAP-069: verifies the platform chain (and the newest entry against its head) and, when given, whether an exported head is still in it. */
export const verifyPlatformAudit = (expectedHead?: ExpectedHead) => post<ChainCheck & { intact: boolean }>("/admin/audit/verify", expectedHead ? { expectedHead } : {});

/* LOG-05: signed audit checkpoints (src/server/checkpoint.ts, migration 0023). */
export interface CheckpointSetup { signing: boolean; kid: string | null; publicKeys: string[]; signingKeyListed: boolean; email: string | null; storage: boolean }
export const listCheckpoints = () => apiFetch<{ checkpoints: { date: string; bytes: number }[]; setup: CheckpointSetup }>("/admin/audit/checkpoints");
/** One stored checkpoint's JSON (read by the server; recorded as adminlog.checkpoint.downloaded). */
export const getCheckpoint = (day: string) => apiFetch<{ fileName: string; content: string }>(`/admin/audit/checkpoints/${encodeURIComponent(day)}`);
export type CheckpointLine = CheckpointLineResult & { label: string; text: string };
export type CheckpointVerification =
  | { valid: false; reason: CheckpointRefusal; message: string; kid?: string }
  | { valid: true; intact: boolean; createdAt: string; environment: string; kid: string; lines: CheckpointLine[] };
/** The signature, then every line against the chains (recorded as adminlog.checkpoint.verified). */
export const verifyCheckpoint = (checkpoint: string) => post<CheckpointVerification>("/admin/audit/checkpoints/verify", { checkpoint });
