/* Server-only. Closing a company at the end of its contract (GAP-077, owner's decision; docs/security/DATA_RETENTION.md section 4;
   migration 0022). Only platform super admins, each with a live elevation (which the passkey step-up starts, GAP-084):
   1. One asks to close a company, with a reason and a ticket (a platform request, kind platform-company-close).
   2. A different one approves it (four eyes; never the requester). In that decision the database suspends the company
      (platform_close_company: members lose access) and the closure is recorded (platform record company-closure, status Window).
   3. For 30 days the company's active admins and owners can still sign in, to read and export its data, and little else
      (closing_company_access; core.ts lets such a session use reads and the routes of CLOSING_WRITES). BP-010: a company admin may also place
      a legal hold, which only stops the deletion, and allow once or refuse a flagged export another person asked for (closingMay). A block
      on exports with secret-looking values that was in force before stays in force.
   4. During those 30 days two super admins can cancel the closure (a request one asks and another approves): the company gets back the
      status it had and its people their access.
   5. After them, the daily purge job (cron/purge, purge.ts) deletes the company through the database (close_company_delete), which
      checks the approved request and the 30 days again, writes a platform audit entry first, deletes the workspace records, requests,
      invitations, memberships, settings and the company's audit chain, keeps billing, marks the company Closed; the job then removes the
      files those records named from storage.
   BP-010 (migration 0047): a legal hold on any kind of the company's records refuses the request, its approval and the deletion. A closure
   whose window ended under a hold can still be cancelled (four eyes): the company's admins, who have no access by then, get it back and can
   release the hold.
   Every step is in the platform's audit log; the company's own log records the closure and its cancellation while it exists. */
import type { ApprovalRow } from "./directory";
import { logFailure, UpstreamError } from "./errors";
import { connectionOf } from "./sso/connection";
import { MemoryPlatform } from "./platform";
import { MemoryPlatStore, type PActor, type PTx, type PlatStore } from "./platstore";
import type { Tx } from "./db";
import type { Deps } from "./types";
import { MemoryWsStore, WsRefused, rewindAudit } from "./ws/store";
import type { MemoryDirectory } from "./directory";
import type { MemoryStore } from "./memory";
import type { AuditRow } from "./types";
import { CLOSURE_KIND } from "./closing";
import { closeHoldBlock, heldKinds } from "@/lib/retention";

export const CLOSE_KIND = "platform-company-close";
export const CANCEL_CLOSE_KIND = "platform-company-close-cancel";
export const CLOSURE_REC = CLOSURE_KIND;
export const EXPORT_WINDOW_MS = 30 * 86_400_000;
export const CLOSE_SYSTEM: PActor = { id: null, name: "Company closure job", ip: "system", system: "retention-purge" };
/** Routes a session in a closing company's export window may use besides reads (GET): the exports, recorded in the company's log. */
export const CLOSING_WRITES = new Set(["POST ws/exports", "POST ws/exports/:dataset", "POST me/step-up/options", "POST me/step-up", "POST ws/auditlog/exports", "POST ws/auditlog/packages", "POST ws/auditlog/verify", "POST ws/auditlog/checkpoint", "POST auth/sign-out", "POST me/reauth"]);
/** Whether a session in the export window may make this change: the routes above, placing a legal hold (never releasing one), and deciding one
 *  flagged export, allow once or refuse, so that it can leave (its own rule stays: a company admin other than the person who asked). Blocking
 *  exports, and lifting a block, stay closed. */
export const closingMay = (route: string, path: string[]) => CLOSING_WRITES.has(route) || (route === "POST team/retention/:id/:action" && path[3] === "hold")
  || (route === "POST ws/export-flags/:id/:decision" && (path[3] === "allow" || path[3] === "refuse"));
export const closingOnly = (until: number) => `This company is closing. Until ${new Date(until).toISOString().slice(0, 16).replace("T", " ")} UTC its admins and owners can only read and export its data; its admins can also decide a flagged export and place a legal hold.`;

export interface ClosureRecord {
  tenantId: string; ref: string; name: string; status: "Window" | "Cancelled" | "Deleted";
  reason: string; ticket: string; requestedBy: string; approvedBy: string; approvalId: string; approvedAt: number; exportUntil: number; previousStatus: string;
  cancelledAt?: number; cancelledBy?: string; cancelReason?: string; cancelApprovalId?: string;
  deletedAt?: number; result?: Record<string, number>;
}
export interface ClosingAccess { tenantId: string; ref: string; name: string; role: string; exportUntil: number }
export interface CloseDeletion { tenantId: string; ref?: string; deleted: boolean; already: boolean; result?: Record<string, number>; paths: string[] }

/** The platform's records (the stand-in's, in the tests: shared with the in-memory platform, which reads the closures there). */
export const pstoreOf = (d: Deps): PlatStore => {
  const ps = (d.pstore ??= new MemoryPlatStore(d.store));
  if (d.plat instanceof MemoryPlatform) { d.plat.pstore ??= ps; d.plat.ws ??= d.ws; }
  return ps;
};
const refusedBy = (e: unknown): never => {
  if (e instanceof UpstreamError && e.code && ["42501", "55000", "P0002"].includes(e.code)) throw new WsRefused("The company can no longer be changed as requested (its status or closure changed meanwhile). Reject this request.", 409);
  throw e;
};

/** The closures, newest first, with the time left in the export window. */
export async function listClosures(t: PTx) {
  return (await t.list<ClosureRecord>(CLOSURE_REC)).map((x) => ({ ...x.data, msLeft: x.data.status === "Window" ? Math.max(0, x.data.exportUntil - t.now) : 0, due: x.data.status === "Window" && t.now >= x.data.exportUntil }))
    .sort((a, b) => b.approvedAt - a.approvedAt);
}
export async function openClosure(t: PTx, tenantId: string) { const r = await t.get<ClosureRecord>(CLOSURE_REC, tenantId); return r && r.data.status === "Window" ? r : null; }

/** What an approved closure request does, in the decision's transaction: the company is suspended (by the database) and the closure kept. */
export async function applyClose(d: Deps, q: Tx | null, t: PTx, a: ApprovalRow, approvers: string, deciderId: string) {
  const p = a.payload as Record<string, unknown>; const tenantId = String(p.companyId);
  if (await openClosure(t, tenantId)) throw new WsRefused("A closure is already open for this company. Reject this request.", 409);
  const held = closeHoldBlock(String(p.name), (await d.plat.companyHolds(deciderId, q)).get(tenantId) ?? []); // BP-010: placed since the request
  if (held) throw new WsRefused(`${held} Reject this request, or approve it once the hold is released.`, 409);
  const prev = await d.plat.closeCompany(q, deciderId, tenantId, a.id, t.now).catch(refusedBy);
  const rec: ClosureRecord = { tenantId, ref: String(p.ref), name: String(p.name), status: "Window", reason: String(p.reason), ticket: String(p.ticket), requestedBy: a.requestedByName,
    approvedBy: approvers, approvalId: a.id, approvedAt: t.now, exportUntil: t.now + EXPORT_WINDOW_MS, previousStatus: prev };
  const cur = await t.get<ClosureRecord>(CLOSURE_REC, tenantId);
  if (cur) await t.update(CLOSURE_REC, tenantId, rec, cur.version); else await t.insert(CLOSURE_REC, tenantId, tenantId, rec);
  await t.audit("platform.company.closing", `${rec.ref} (${rec.name}): suspended; export window until ${new Date(rec.exportUntil).toISOString().slice(0, 10)}, then deleted; ticket ${rec.ticket}; reason: ${rec.reason}; requested by ${a.requestedByName}; approved by ${approvers}`, "Access");
}
/** What an approved cancellation does: the company gets back the status it had, the closure is kept as Cancelled. */
export async function applyCancelClose(d: Deps, q: Tx | null, t: PTx, a: ApprovalRow, approvers: string, deciderId: string) {
  const p = a.payload as Record<string, unknown>; const tenantId = String(p.companyId);
  const cur = await openClosure(t, tenantId); if (!cur) throw new WsRefused("No closure is open for this company any more. Reject this request.", 409);
  if (t.now >= cur.data.exportUntil && !(await d.plat.companyHolds(deciderId, q)).get(tenantId)) throw new WsRefused("The export window has ended; the company is being deleted. Reject this request.", 409);
  const back = await d.plat.cancelCompanyClose(q, deciderId, tenantId, a.id, t.now).catch(refusedBy);
  const next: ClosureRecord = { ...cur.data, status: "Cancelled", cancelledAt: t.now, cancelledBy: approvers, cancelReason: String(p.reason), cancelApprovalId: a.id };
  await t.update(CLOSURE_REC, tenantId, next, cur.version);
  await t.audit("platform.company.closure_cancelled", `${next.ref} (${next.name}): closure cancelled, status ${back} again; ticket ${String(p.ticket)}; reason: ${String(p.reason)}; requested by ${a.requestedByName}; approved by ${approvers}`, "Access");
}

/** The purge job's part: every closure whose export window has ended is deleted by the database, then its files are removed. */
export async function deleteDueClosures(d: Deps): Promise<{ companies: number; files: number; filesFailed: number; refused: string[] }> {
  const now = d.now(); const ps = pstoreOf(d);
  const due = (await ps.tx(CLOSE_SYSTEM, now, (t) => t.list<ClosureRecord>(CLOSURE_REC), { read: true })).filter((x) => x.data.status === "Window" && now >= x.data.exportUntil);
  let companies = 0, files = 0, filesFailed = 0; const refused: string[] = [];
  for (const c of due) {
    // SSO phase S6: the company's SAML provider in Supabase Auth goes with it (read before the records are deleted)
    const sso = await connectionOf(d, c.data.tenantId, "system").catch(() => null);
    let out: CloseDeletion;
    try { out = await d.plat.deleteClosedCompany(c.id, now); }
    catch (e) { if (e instanceof UpstreamError && e.code === "42501") { refused.push(`${c.data.ref}: ${e.message}`.slice(0, 300)); continue; } throw e; }
    if (!out.deleted) continue;
    if (sso?.protocol === "saml" && sso.saml && d.saml) await d.saml.remove(sso.saml.providerId).catch((e) => logFailure("purge (SAML provider)", e));
    companies++; files += out.paths.length;
    if (out.paths.length && d.files.configured) {
      for (let i = 0; i < out.paths.length; i += 100) { const part = out.paths.slice(i, i + 100); try { await d.files.remove(part); } catch { filesFailed += part.length; } }
    }
  }
  return { companies, files, filesFailed, refused };
}

/* ---------------- the in-memory stand-in's database part (the tests'): the same checks as migration 0022 ---------------- */
/** As company_close_approved_ms: the first vote on the approved closure request by someone other than the requester. */
export function memoryApprovedAt(plat: MemoryPlatform, tenantId: string, approvalId: string): number | null {
  const a = plat.requests.find((x) => x.id === approvalId && x.kind === CLOSE_KIND && x.status === "Approved" && x.payload.companyId === tenantId);
  const votes = (a?.votes ?? []).filter((v) => v.by !== a!.requestedBy).map((v) => v.at);
  return votes.length ? Math.min(...votes) : null;
}
/** As company_close_block (0022, 0047). */
export async function memoryCloseBlock(plat: MemoryPlatform, dir: MemoryDirectory, tenantId: string, now: number): Promise<string | null> {
  const rec = plat.pstore ? await plat.pstore.tx(CLOSE_SYSTEM, now, (t) => t.get<ClosureRecord>(CLOSURE_REC, tenantId), { read: true }) : null;
  if (!rec || rec.data.status !== "Window") return "no approved closure is open for this company";
  const a = plat.requests.find((x) => x.id === rec.data.approvalId && x.kind === CLOSE_KIND && x.status === "Approved");
  if (!a) return "the closure has no approved request";
  if (a.payload.companyId !== tenantId) return "the approved request is about another company";
  const at = memoryApprovedAt(plat, tenantId, a.id); if (at === null) return "the request was not approved by a second super admin";
  if (dir.companies.get(tenantId)?.status !== "Suspended") return "the company is not suspended for its closure";
  if (at > now - EXPORT_WINDOW_MS) return "the 30-day export window has not ended";
  const held = heldKinds(dir.retention.get(tenantId)); if (held.length) return `a legal hold is active (${held.sort().join(", ")})`; // 0047
  return null;
}
/** As close_company_delete, over the stand-ins: the platform entry first, then the company's records, people, settings and log. */
export async function memoryDeleteCompany(plat: MemoryPlatform, dir: MemoryDirectory, store: MemoryStore, ws: unknown, tenantId: string, now: number): Promise<CloseDeletion> {
  const ps = plat.pstore; if (!ps) throw new Error("the stand-in needs the platform store");
  const rec = await ps.tx(CLOSE_SYSTEM, now, (t) => t.get<ClosureRecord>(CLOSURE_REC, tenantId), { read: true });
  if (rec?.data.status === "Deleted") return { tenantId, deleted: false, already: true, paths: [] };
  const bad = await memoryCloseBlock(plat, dir, tenantId, now); if (bad) throw new UpstreamError("db.close_company_delete", "42501", 403, `company deletion refused: ${bad}`);
  const co = dir.companies.get(tenantId)!;
  const sys = (action: string, target: string): AuditRow => ({ at: now, actor: "System", actorId: null, tenantId: null, action, target, cat: "Data", space: "admin", ip: "system" });
  await store.audit(sys("platform.company.deleting", `${co.ref} (${co.name}): closure ${rec!.data.approvalId} approved and 30-day export window ended; deleting the workspace, files, settings, memberships and audit log; billing records are kept`));
  const paths = new Set<string>(); let records = 0;
  if (ws instanceof MemoryWsStore) {
    const walk = (v: unknown): void => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (k === "path" && typeof x === "string" && x.startsWith(`${tenantId}/`)) paths.add(x); else walk(x); } };
    for (const [k, r] of [...ws.rows]) if (r.tenantId === tenantId) { walk(r.data); ws.rows.delete(k); records++; }
  }
  const members = dir.memberships.filter((m) => m.tenantId === tenantId).length; dir.memberships = dir.memberships.filter((m) => m.tenantId !== tenantId);
  const invitations = dir.invites.filter((i) => i.tenantId === tenantId).length; dir.invites = dir.invites.filter((i) => i.tenantId !== tenantId);
  const auditEntries = store.auditLog.filter((x) => x.tenantId === tenantId).length;
  const keep = store.auditLog.filter((x) => x.tenantId !== tenantId); store.auditLog.length = 0; store.auditLog.push(...keep); rewindAudit(store, keep.length);
  co.status = "Closed";
  const result = { records, memberships: members, invitations, auditEntries, files: paths.size };
  await ps.tx(CLOSE_SYSTEM, now, async (t) => { const r = await t.get<ClosureRecord>(CLOSURE_REC, tenantId); await t.update(CLOSURE_REC, tenantId, { ...r!.data, status: "Deleted", deletedAt: now, result }, r!.version); });
  await store.audit(sys("platform.company.deleted", `${co.ref} (${co.name}): ${records} workspace record(s), ${members} membership(s), ${invitations} invitation(s) and ${auditEntries} audit entries deleted; ${paths.size} file(s) to remove from storage; billing kept`));
  return { tenantId, ref: co.ref, deleted: true, already: false, result, paths: [...paths] };
}
