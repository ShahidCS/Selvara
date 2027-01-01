/* Server-only. Account erasure (EDGE-19; owner's decisions 2026-11-26; docs/security/DATA_RETENTION.md section 3).
   Only platform super admins, each with a live elevation:
   1. One asks to erase an account (reason, ticket). The person must no longer be a member of any company, active or suspended (the company offboards
      them first, which hands over their work and access) and must not be platform staff.
   2. A second super admin approves (the platform four-eyes engine). From then the account is blocked at once: every session ends and
      sign-in is refused. The erasure is scheduled 14 days later.
   3. During those 14 days a super admin can cancel it (with a reason): the account is unblocked.
   4. After them, a super admin completes it: the record is marked as being completed (from then it cannot be cancelled), the database
      erases the person (migration 0015 erase_person: audit log, workspace records, credentials, profile), the sign-in account is emptied
      (it stays blocked) and the person's short-lived sign-in records are removed, then the record is marked Completed (completeErasure).
   Each step is in the platform's audit log; companies' logs get "privacy.erasure.completed" with the pseudonym only. The erasure record
   keeps the pseudonym and a masked address, never the address itself. */
import { createHmac } from "node:crypto";
import { maskEmail } from "./mail";
import type { ApprovalRow } from "./directory";
import type { PActor, PTx, PlatStore } from "./platstore";
import type { Deps } from "./types";
import { WsConflict, WsRefused } from "./ws/store";
import { namesThem } from "@/lib/soleAdmin";

export const ERASE_KIND = "platform-account-erase";
export const ERASURE_GRACE_MS = 14 * 86_400_000;
const REC = "account-erasure";

export interface ErasureRecord {
  userId: string; pseudonym: string; email: string; status: "Scheduled" | "Cancelled" | "Completed";
  reason: string; ticket: string; requestedBy: string; approvedBy: string; approvalId: string;
  scheduledAt: number; dueAt: number; cancelledAt?: number; cancelledBy?: string; cancelReason?: string;
  /** Being completed (completeErasure, step 1): from then it cannot be cancelled. The stored status stays Scheduled, which the database's own
   *  check reads before it erases anyone (0018 erase_person_block); the list shows it as Completing. Removed when it is Completed. */
  completing?: { at: number; by: string };
  completedAt?: number; completedBy?: string; result?: { auditEntries: number; records: number; companies: number };
  /** Why `result` is missing: the person was erased by an attempt that stopped before it was recorded, so the counts are not known. */
  resultNote?: string;
}
/** How the list and the screen show a record: one being completed is Completing. */
export type ErasureStatus = ErasureRecord["status"] | "Completing";
export const erasureStatus = (x: ErasureRecord): ErasureStatus => (x.status === "Scheduled" && x.completing ? "Completing" : x.status);
const COUNTS_UNKNOWN = "the person was erased by an earlier attempt that stopped before it was recorded, so the counts are not known here (each company's own log has its privacy.erasure.completed entry)";

/** A stable pseudonym for the person, which cannot be traced back without the server's secret. */
export const pseudonymOf = (d: Deps, userId: string) => `Former member · M-${createHmac("sha256", d.secret).update(`erasure\u0000${userId}`).digest("hex").slice(0, 8)}`;

/** Why this person cannot be asked to be erased now, or null. */
export async function eraseBlock(d: Deps, userId: string): Promise<string | null> {
  const p = await d.store.profileById(userId);
  if (!p) return "No account with that email address.";
  if (p.status === "Erased") return "This account is already erased.";
  if (await d.dir.platformRole(userId)) return "Platform staff cannot be erased this way. Remove them from the platform staff first.";
  if ((await d.dir.companiesOf(userId)).length) return "This person is still an active member of a company. The company offboards them first (People, Offboard), which hands over their work and access.";
  if (await d.dir.holdsMembership(userId)) return "This person is still a member of a company: their access, or the company, is suspended. The company offboards them first (People, Offboard), which hands over their work and access."; // BP-028
  return null;
}

/** What an approved erasure request records, in the decision's transaction: the erasure is scheduled, with its entry. Whether the person
 *  may be erased is read before the decision (admin8.ts group8Check: the directory is another pool connection); the account is blocked
 *  after this (blockForErasure). Returns the person. */
export async function applyErasure(t: PTx, a: ApprovalRow, approvers: string, pseudonym: string): Promise<string> {
  const p = a.payload as Record<string, unknown>; const userId = String(p.userId);
  const prev = await t.get<ErasureRecord>(REC, userId);
  if (prev && prev.data.status === "Scheduled") throw new WsRefused("An erasure is already scheduled for this account. Reject this request.", 409);
  const rec: ErasureRecord = { userId, pseudonym, email: String(p.email), status: "Scheduled", reason: String(p.reason), ticket: String(p.ticket),
    requestedBy: a.requestedByName, approvedBy: approvers, approvalId: a.id, scheduledAt: t.now, dueAt: t.now + ERASURE_GRACE_MS };
  if (prev) await t.update(REC, userId, rec, prev.version); else await t.insert(REC, userId, null, rec);
  await t.audit("privacy.erasure.scheduled", `${rec.pseudonym} (${rec.email}): blocked now, erased after ${new Date(rec.dueAt).toISOString().slice(0, 10)}; ticket ${rec.ticket}; requested by ${rec.requestedBy}; approved by ${approvers}`, "Access");
  return userId;
}
/** The account of an approved erasure is blocked at once and every session ends (in the decision, after its record: safe to repeat). */
export async function blockForErasure(d: Deps, userId: string, at: number) {
  await d.auth.setBanned(userId, true);
  for (const s of await d.store.sessionsOf(userId)) if (!s.revokedAt) await d.store.updateSession(s.idHash, { revokedAt: at, revokedWhy: "Account erasure" });
}

/** The erasure records, read inside the platform store's unit of work. */
export async function erasureRecords(t: PTx): Promise<ErasureRecord[]> { return (await t.list<ErasureRecord>(REC)).map((r) => r.data); }
/** The erasure records, newest first, with the person's current name while they still exist: the names are read after the unit of work
 *  that read the records (connGuard.ts). */
export async function listErasures(d: Deps, records: ErasureRecord[], now: number) {
  const out = [];
  for (const x of records) {
    const p = x.status === "Scheduled" ? await d.store.profileById(x.userId) : null;
    out.push({ ...x, status: erasureStatus(x), person: p && p.status !== "Erased" ? p.person : x.pseudonym, due: x.status === "Scheduled" && now >= x.dueAt });
  }
  return out.sort((a, b) => b.scheduledAt - a.scheduledAt);
}

export async function requestErasure(d: Deps, email: string): Promise<{ userId: string; masked: string } | { error: string }> {
  const p = await d.store.profileByEmail(email.trim().toLowerCase());
  if (!p) return { error: "No account with that email address." };
  const bad = await eraseBlock(d, p.id); if (bad) return { error: bad };
  return { userId: p.id, masked: maskEmail(p.email) };
}

/** The logs and the request keep why an erasure was asked for, decided or cancelled, so that text does not say who it is about. Null: it does not. */
export async function erasureReasonBlock(d: Deps, userId: string, reason: string): Promise<string | null> {
  const p = await d.store.profileById(userId); if (!p) return null;
  return namesThem(reason, p.person) || reason.toLowerCase().includes(p.email.toLowerCase()) ? "Leave the person's name and address out of the reason: the log keeps it after the erasure." : null;
}

export async function cancelErasure(d: Deps, t: PTx, userId: string, by: string, reason: string) {
  const r = await t.get<ErasureRecord>(REC, userId);
  if (!r || r.data.status !== "Scheduled") throw new WsRefused("No erasure is scheduled for this account.", 404);
  // only a Scheduled one: an erasure being completed may already have erased the person (completeErasure)
  if (r.data.completing) throw new WsRefused("This erasure is being completed and can no longer be cancelled.", 409);
  const next: ErasureRecord = { ...r.data, status: "Cancelled", cancelledAt: t.now, cancelledBy: by, cancelReason: reason };
  await t.update(REC, userId, next, r.version);
  await d.auth.setBanned(userId, false);
  await t.audit("privacy.erasure.cancelled", `${next.pseudonym} (${next.email}); reason: ${reason}`, "Access");
}

/** Completes a scheduled erasure once its grace period has ended, in three steps, so that no platform store unit of work is open while the
 *  directory, the platform and the sign-in service are used (connGuard.ts), and a cancellation never meets an erasure half done:
 *  1. a short unit of work marks the record as being completed (only a Scheduled record that is due, against its version); from then
 *     cancelling it is refused;
 *  2. outside any unit of work: the checks (eraseBlock), the erasure (the database's own transaction: erase_person, which checks the approved
 *     request and the 14 days again and refuses a member or staff, 55000), the sign-in account and the short-lived sign-in records. A
 *     refusal here takes the mark off again (it can be cancelled or completed later), and nothing was erased;
 *  3. a short unit of work marks it Completed with the result and writes the entry.
 *  Completing it again after a failure between the steps finishes it. When the person is already erased (a second erase_person refuses with
 *  55000 "already erased"), the erasure is not run again: the sign-in account and records are cleared again (safe to repeat) and the record
 *  and its entry say that the counts are not known. */
export async function completeErasure(d: Deps, ps: PlatStore, actor: PActor, userId: string): Promise<ErasureRecord> {
  const rec = await ps.tx(actor, d.now(), async (t) => {
    const r = await t.get<ErasureRecord>(REC, userId);
    if (!r || r.data.status !== "Scheduled") throw new WsRefused("No erasure is scheduled for this account.", 404);
    if (t.now < r.data.dueAt) throw new WsRefused(`The 14 days end on ${new Date(r.data.dueAt).toISOString().slice(0, 16).replace("T", " ")} UTC. It can be completed after that.`, 409);
    if (r.data.completing) return r.data; // an earlier attempt stopped between the steps: this one finishes it
    const next: ErasureRecord = { ...r.data, completing: { at: t.now, by: actor.name } };
    await t.update(REC, userId, next, r.version);
    return next;
  });
  // 2. the person's account and data, outside any platform store unit of work
  const erased = async () => (await d.store.profileById(userId))?.status === "Erased";
  const refuse = async (why: string): Promise<never> => {
    if (!(await erased())) await ps.tx(actor, d.now(), async (t) => { // nothing was erased: the record is Scheduled again
      const r = await t.get<ErasureRecord>(REC, userId); if (!r || r.data.status !== "Scheduled" || !r.data.completing) return;
      const { completing, ...back } = r.data; void completing; await t.update(REC, userId, back, r.version);
    });
    throw new WsRefused(why, 409);
  };
  let result: ErasureRecord["result"];
  const before = await d.store.profileById(userId);
  if (before?.status !== "Erased") {
    const bad = await eraseBlock(d, userId); if (bad) await refuse(bad);
    if (before) await d.store.kvDel("lock", before.email); // first: once the person is erased, a retry no longer knows the address
    try { result = await d.plat.erasePerson(actor.id ?? "", userId, rec.pseudonym); }
    catch (e) {
      const code = (e as { code?: string }).code; if (code !== "55000" && code !== "P0002") throw e;
      if (!(await erased())) await refuse("The account can no longer be erased as scheduled. Check its memberships and staff role.");
      // erased by another attempt at the same moment: recorded below, without counts
    }
  }
  await d.auth.scrubUser(userId, `erased-${userId.replace(/-/g, "")}@erased.invalid`);
  await d.store.kvDel("resetReq", userId); await d.store.kvDel("failedSince", userId);
  // 3. recorded as Completed (a record being completed cannot have been cancelled meanwhile)
  return ps.tx(actor, d.now(), async (t) => {
    const r = await t.get<ErasureRecord>(REC, userId);
    if (r?.data.status === "Completed") return r.data; // recorded by another attempt at the same moment
    if (!r || r.data.status !== "Scheduled" || !r.data.completing) throw new WsConflict("Someone changed this record meanwhile. Reload and try again.");
    const { completing, ...rest } = r.data; void completing;
    const next: ErasureRecord = { ...rest, status: "Completed", completedAt: t.now, completedBy: actor.name, ...(result ? { result } : { resultNote: `Completed on a retry: ${COUNTS_UNKNOWN}.` }) };
    await t.update(REC, userId, next, r.version);
    await t.audit("privacy.erasure.completed", result
      ? `${next.pseudonym} (${next.email}): ${result.auditEntries} audit entr${result.auditEntries === 1 ? "y" : "ies"}, ${result.records} workspace record(s) in ${result.companies} compan${result.companies === 1 ? "y" : "ies"}; ticket ${next.ticket}`
      : `${next.pseudonym} (${next.email}): completed on a retry; ${COUNTS_UNKNOWN}; ticket ${next.ticket}`, "Access");
    return next;
  });
}
