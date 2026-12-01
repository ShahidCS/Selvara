/* Server-only. Whether a company is closing (GAP-077 follow-ups, owner-approved): its closure was approved and its 30-day export window is open
   (platform record company-closure, status Window, server/closure.ts, migration 0022). While it is, everything outside the workspace that
   speaks for the company is refused with "not available": the vendor portal (every step and every questionnaire route), the public Trust
   Center (page, requests, NDA, documents), Trust Center documents for members outside administration, the company's API keys and its
   outgoing webhooks. Billing stops too (server/billing.ts). Cancelling the closure gives everything back at once: the record is then
   Cancelled. An ordinary suspension (owner decision) also stops the vendor portal (companyStopped) and billing; the public Trust Center
   and the API already refuse a company that is not Active.
   The record is read in the company's own context (row level security lets a company read its own platform rows, migration 0010), so this
   works for visitors and API keys, who have no platform role. A failed read is not "not closing": the error goes up and the request fails
   (deny by default). */
import { MemoryPlatStore, type PlatStore } from "./platstore";
import type { Deps } from "./types";

/** The platform record of a company's closure (server/closure.ts CLOSURE_REC). */
export const CLOSURE_KIND = "company-closure";
/** The only words a refusal says: nothing about why, or until when. */
export const NOT_AVAILABLE = "This is not available.";
const storeOf = (d: Deps): PlatStore => (d.pstore ??= new MemoryPlatStore(d.store));

/** The company's closure record as the company may read it: its status and the end of the export window. Null when it has none. */
export async function closureOf(d: Deps, tenantId: string): Promise<{ status: string; exportUntil: number } | null> {
  if (!tenantId) return null;
  const rows = await storeOf(d).company(tenantId, "", d.now(), (v) => v.list<{ status?: unknown; exportUntil?: unknown }>(CLOSURE_KIND));
  const r = rows.find((x) => x.id === tenantId) ?? rows[0];
  return r ? { status: String(r.data.status ?? ""), exportUntil: Number(r.data.exportUntil ?? 0) } : null;
}
/** True while the company is in its closure export window (approved, not cancelled, not yet deleted). */
export async function companyClosing(d: Deps, tenantId: string): Promise<boolean> { return (await closureOf(d, tenantId))?.status === "Window"; }
/** Owner decision (after the batch 4 follow-ups): the vendor portal serves only an Active company that is not closing. A suspended company
 *  (with or without a closure), a closed one and one whose status cannot be read are refused (deny by default); reactivating it, or cancelling
 *  its closure, gives the portal back. */
export async function companyStopped(d: Deps, tenantId: string): Promise<boolean> {
  if (!tenantId || (await d.dir.companyStatus(tenantId)) !== "Active") return true;
  return companyClosing(d, tenantId);
}
