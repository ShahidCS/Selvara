/* Platform admin audit log service (prototype: alogVerify, alogExport, ropaExport, evidencePackage, alogRows).
 * Read-only viewer plus append-only side effects. There is deliberately NO edit/delete function. The real API MUST: keep the log append-only
 * server-side with HMAC/signed seals (FNV-1a here is a demo), take actor/role/IP from the authenticated request (never client values), authorize
 * (platform admins only), rate-limit exports, enforce retention (PA-15: 7 years) and sign evidence packages. */
import { ADMIN_AUDIT, adminLog, chainEntry, lastHash, verifyChain, type AdminEntry } from "@/lib/adminAudit";
import { decideAdminApproval } from "@/lib/adminApprovals";
import { approvals, getApproval, requestApproval, sweepExpired, withdraw, type Approval } from "@/lib/approvals";
import { getMe, hashStr } from "@/lib/audit";
import { csvCell, downloadText, nowStampUTC } from "@/lib/format";
import { CUSTOMERS, ROPA } from "@/lib/platform";
import { downloadRopa } from "@/lib/ropa";
import { modAllowed } from "@/lib/rbac";
import { reasonBlock } from "@/lib/rules";
import { SodError, getActor, isSamePerson } from "@/lib/sod";
import { appStore, bumpData } from "@/lib/store";
import { clampText, safeFileName } from "@/lib/security";
import { ApiError, apiFetch, viaApi } from "@/services/http";

export const DEMO_HASH_NOTE = "Demo seal: 32-bit FNV-1a chaining shows tamper evidence but is NOT a cryptographic guarantee. A real system needs server-side append-only storage with HMAC or signatures.";
export const canAdminLog = (roleId: string) => modAllowed(roleId, "admin", "adminlog");
const guard = () => { if (!canAdminLog(appStore.get().role)) throw new ApiError(403, "Forbidden"); };
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
const AUDIT_OPTS = { categories: ["Audit"], basis: "Legal obligation" };

export interface AlogFilter { q: string; tenant: string; basis: string }
/** Prototype: alogRows (newest first). */
export function alogRows(f: AlogFilter): AdminEntry[] {
  const q = f.q.toLowerCase();
  return ADMIN_AUDIT.filter((l) => {
    if (f.tenant !== "All" && (l.tenant || "") !== f.tenant) return false;
    if (f.basis !== "All" && l.basis !== f.basis) return false;
    if (q && !`${l.actor} ${l.action} ${l.object} ${l.ip} ${l.role}`.toLowerCase().includes(q)) return false;
    return true;
  }).slice().reverse();
}
/** One display format for people in the log: the initial form used by the seed entries ("Dana Whitfield" shows as "D. Whitfield").
 *  Display only: the stored entry, search and exports keep the actor exactly as recorded. */
export function actorDisplay(actor: string): string {
  const m = /^([A-Z])[a-z'-]+ (.+)$/.exec(actor.trim());
  return m ? `${m[1]}. ${m[2]}` : actor;
}
export const tenantName = (t?: string) => (t ? (CUSTOMERS[t] ? CUSTOMERS[t].name : t) : "Platform");
/** Sealed only if the hash matches the fields AND the link points at the predecessor's hash. */
export function linkOk(l: AdminEntry, i: number): boolean {
  const prev = i === 0 ? "0".repeat(8) : ADMIN_AUDIT[i - 1].hash;
  return l.prev === prev && l.hash === chainEntry(l, l.prev, l.seq);
}

export function verify() {
  return viaApi<boolean>(() => { guard(); const ok = verifyChain(); adminLog("adminlog.chain.verified", ok ? "intact, " + ADMIN_AUDIT.length + " entries" : "BROKEN", AUDIT_OPTS); return ok; }, () => post<boolean>("/admin/audit/verify", {}));
}

/* ---- Owner decision 2026-12-05: every export (the log, the RoPA register, an evidence package) is a request that a DIFFERENT elevated super
 * admin approves (the shared admin approvals, 24 hours; never the requester). The requester then downloads it once, within 24 hours of the
 * approval. The request, the decision and the download are in the admin log; the file's own entry (adminlog.exported, ropa.exported,
 * evidence.package.generated) is written when the file is made, as before. The server does the same (src/server/admin.ts). */
export const EXPORT_KIND = "platform-audit-export";
export const EXPORT_WINDOW_MS = 24 * 3600_000;
export type ExportWhat = "log" | "ropa" | "package";
export type ExportFormat = "json" | "csv";
interface ExportPayload { what: ExportWhat; format: ExportFormat; filter: AlogFilter; reason: string }
const WHAT_TEXT: Record<ExportWhat, string> = { log: "the admin log", ropa: "the RoPA register", package: "an evidence package of the admin log" };
export const exportTitle = (what: ExportWhat, format: ExportFormat) => `Export ${WHAT_TEXT[what]}${what === "package" ? "" : ", " + format.toUpperCase()}`;
const DOWNLOADED = new Set<string>(); // demo: each approved export downloads once (the server takes a single-use grant)

/** Asks for an export with a reason (10+ characters). Anyone who may read the admin log asks (no elevation: asking changes nothing). */
export function requestExport(what: ExportWhat, format: ExportFormat, reasonRaw: string, filter: AlogFilter = { q: "", tenant: "All", basis: "All" }) {
  return viaApi<Approval>(() => {
    guard();
    if (!(["log", "ropa", "package"] as string[]).includes(what)) throw new ApiError(400, "Choose what to export.");
    const fmt: ExportFormat = what === "package" ? "json" : format; if (fmt !== "json" && fmt !== "csv") throw new ApiError(400, "Choose JSON or CSV.");
    const reason = clampText(reasonRaw, 300); const short = reasonBlock(reason); if (short) throw new SodError(short);
    sweepExpired();
    const me = getActor().name; const subject = `${me}:${what}:${fmt}`;
    if (approvals.get().list.some((a) => a.kind === EXPORT_KIND && a.status === "Pending" && a.subject === subject)) throw new SodError("You already asked for this export. It is waiting for approval.");
    const p: ExportPayload = { what, format: fmt, filter, reason };
    return requestApproval({ kind: EXPORT_KIND, title: `${exportTitle(what, fmt)}; reason: ${reason}`, subject, payload: { ...p }, approverRoles: ["super"], forbid: [me], needs: 1, domain: "admin" });
  }, () => post<Approval>("/admin/audit/export-requests", { what, format, reason: reasonRaw }));
}
/** Approve or reject: a different elevated super admin, reason 10+ characters (adminApprovals.ts). Approval only lets the requester download. */
export function decideExport(id: string, ok: boolean, reason: string) {
  return viaApi<Approval>(() => { sweepExpired(); return decideAdminApproval(EXPORT_KIND, id, ok, reason, () => undefined, () => undefined); },
    () => post<Approval>(`/admin/approvals/${encodeURIComponent(id)}/${ok ? "approve" : "reject"}`, { reason }));
}
/** The requester withdraws their own pending export request (asking needed no elevation, so neither does withdrawing). */
export function withdrawExport(id: string) {
  return viaApi<Approval>(() => {
    guard(); const a = getApproval(id); if (!a || a.kind !== EXPORT_KIND) throw new SodError("Export request not found.");
    return withdraw(id);
  }, () => post<Approval>(`/admin/audit/export-requests/${encodeURIComponent(id)}/withdraw`, {}));
}
export interface ExportItem { a: Approval; approvedBy: string | null; until: number | null; download: "Ready" | "Downloaded" | "Window ended" | null }
const approvalOf = (a: Approval) => a.approvals.find((v) => !isSamePerson(v.by, a.requestedBy)) ?? null;
/** Your export requests, newest first, with what you may still do (pure: safe while rendering). */
export function myExports(): ExportItem[] {
  const me = getActor().name; const now = Date.now();
  return approvals.get().list.filter((a) => a.kind === EXPORT_KIND && isSamePerson(a.requestedBy, me)).map((a) => {
    const v = a.status === "Approved" ? approvalOf(a) : null; const until = v ? Date.parse(v.at) + EXPORT_WINDOW_MS : null;
    return { a, approvedBy: v?.by ?? null, until, download: !v ? null : DOWNLOADED.has(a.id) ? "Downloaded" : until! > now ? "Ready" : "Window ended" };
  });
}
/** Downloads an approved export: only the requester, once, within 24 hours of the approval. The file's own entry and
 *  platform.export.downloaded are written. Returns what was downloaded (a package's reference, otherwise the format). */
export function downloadExport(id: string) {
  return viaApi<string>(() => {
    guard(); const a = getApproval(id); if (!a || a.kind !== EXPORT_KIND || a.domain !== "admin") throw new SodError("Export request not found.");
    if (!isSamePerson(getActor().name, a.requestedBy)) throw new SodError("Only the person who asked for this export can download it.");
    const v = a.status === "Approved" ? approvalOf(a) : null;
    if (!v) throw new SodError(a.status === "Pending" ? "This export is waiting for a second platform super admin to approve it." : `This export request was ${a.status.toLowerCase()}. Ask again.`);
    if (Date.now() >= Date.parse(v.at) + EXPORT_WINDOW_MS) throw new SodError("The download window ended 24 hours after the approval. Ask for the export again.");
    if (DOWNLOADED.has(id)) throw new SodError("This export was already downloaded. Ask again for another copy.");
    DOWNLOADED.add(id);
    const p = a.payload as unknown as ExportPayload;
    const out = p.what === "ropa" ? ropaFile(p.format) : p.what === "package" ? packageFile() : logFile(p.format, p.filter);
    adminLog("platform.export.downloaded", `${exportTitle(p.what, p.format)} (${a.id}); requested by ${a.requestedBy}; approved by ${v.by}`, AUDIT_OPTS); bumpData();
    return out;
  }, () => post<string>(`/admin/audit/export-requests/${encodeURIComponent(id)}/download`, {}));
}

const COLS = ["seq", "at", "actor", "role", "tenant", "action", "object", "before", "after", "basis", "categories", "ip", "hash", "prev"] as const;
function logFile(fmt: ExportFormat, f: AlogFilter) {
  const rows = alogRows(f).slice().reverse(); const cn = ADMIN_AUDIT.length;
  if (fmt === "json") downloadText(safeFileName("admin-audit-log.json"), JSON.stringify(rows, null, 2));
  else downloadText(safeFileName("admin-audit-log.csv"), [COLS.join(",")].concat(rows.map((r) => COLS.map((c) => csvCell(c === "categories" ? (r.categories || []).join("|") : r[c])).join(","))).join("\n"));
  adminLog("adminlog.exported", rows.length + " of " + cn + " entries, " + fmt.toUpperCase(), { ...AUDIT_OPTS, after: `filter: tenant=${f.tenant}, basis=${f.basis}, text=${f.q ? "set" : "none"}; approved export request` });
  return fmt.toUpperCase();
}
function ropaFile(fmt: ExportFormat) {
  downloadRopa(fmt);
  adminLog("ropa.exported", ROPA.length + " activities, " + fmt.toUpperCase(), AUDIT_OPTS);
  return fmt.toUpperCase();
}
export interface AdminExport { id: string; at: string; by: string; entries: number; sha: string }
const EXPORTS: AdminExport[] = []; // append-only register
export const exportsRegister = (): readonly AdminExport[] => EXPORTS;
function packageFile() {
  const id = "EXP-" + String(EXPORTS.length + 1).padStart(3, "0");
  const payload = JSON.stringify({ entries: ADMIN_AUDIT, ropa: ROPA });
  const sha = hashStr(payload) + hashStr(payload.split("").reverse().join("")) + hashStr(id);
  const manifest = { package: id, generatedUTC: nowStampUTC(), generatedBy: getMe().name, entries: ADMIN_AUDIT.length, ropaActivities: ROPA.length, anchoredHead: lastHash(), hash: sha, algorithm: "FNV-1a (demo, not cryptographic)", note: "Sample evidence package for illustration. Requires reviewer sign-off." };
  EXPORTS.push({ id, at: nowStampUTC(), by: getMe().name, entries: ADMIN_AUDIT.length, sha });
  downloadText(safeFileName(id + "-manifest.json"), JSON.stringify(manifest, null, 2));
  adminLog("evidence.package.generated", id + ", " + ADMIN_AUDIT.length + " entries", AUDIT_OPTS);
  return id;
}
