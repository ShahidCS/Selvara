import type { MemoryWsStore, WsStore } from "@/server/ws/store";

/** An item with a file that a reviewer accepted (the stored record only), for tests about something else than the review. */
export function acceptStored(ws: WsStore, ...ids: string[]) {
  for (const id of ids) { giveFile(ws, id); for (const r of (ws as MemoryWsStore).rows.values()) if (r.kind === "evidence" && r.id === id) (r.data as { review: unknown }).review = { status: "Accepted", by: "Lee Park", byId: "lee", at: "2027-01-10T09:00:00.000Z" }; }
}
/** BP-013: an engagement that shares evidence nobody accepted, as it could before (the stored record only). */
export function shareAsBefore(ws: WsStore, audit: string, id: string) {
  for (const r of (ws as MemoryWsStore).rows.values()) if (r.kind === "audit" && r.id === audit) { const a = r.data as { shared?: { controls?: string[]; evidence?: string[]; policies?: string[] } }; a.shared = { ...a.shared, evidence: [...(a.shared?.evidence ?? []), id] }; }
}
/** BP-016: only evidence with a file is accepted. Puts one scanned file on the stored item, as if its collector had uploaded it, for tests
 *  about something else (the upload and the scan have their own tests). Does nothing when the item already has a file. Returns the id. */
export function giveFile(ws: WsStore, id: string, scan = "Clean"): string {
  for (const r of (ws as MemoryWsStore).rows.values()) {
    if (r.kind !== "evidence" || r.id !== id) continue;
    const e = r.data as { by: string; byId: string; updated: string; attachments: unknown[] };
    if (!e.attachments.length) e.attachments.push({ id: `file-${id}`, name: "evidence.pdf", size: "1 KB", bytes: 1000, by: e.by, byId: e.byId, at: e.updated, path: `x/${id}/evidence.pdf`, sha256: "0".repeat(64), type: "application/pdf", scan: { status: scan } });
  }
  return id;
}
