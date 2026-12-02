/* WS3 (decision D6): bulk actions on the rows selected in a table. Production: one request (POST /ws/bulk/<action>, or the access
   recertification route) and the server runs the single-record route for each record, with its own permission, SoD and audit entry, and says
   what happened to each. The demonstration build runs the same single-record service for each record, catching each refusal, so the outcome
   reads the same. A refusal of one record never stops the others. */
import { wsLog } from "@/lib/audit";
import { SodError } from "@/lib/sod";
import { bumpData } from "@/lib/store";
import { API_BASE, API_MODE, ApiError } from "@/services/http";
import { wsPost } from "@/services/ws";

/** `outcome`: what was done when it was not the usual change (an external auditor's evidence request "joined ER-4"). */
export interface BulkItem { id: string; ok: boolean; status?: number; error?: string; outcome?: string }
export interface BulkOutcome { done: number; failed: number; results: BulkItem[] }
const reason = (e: unknown) => (e instanceof SodError || (e instanceof ApiError && e.status > 0 && e.status < 500) ? (e as Error).message : "Not done.");

/** Runs `action` on `ids`: `params` go to the server; `one` is the demonstration build's single-record service (throws on a refusal). */
export function runBulk(action: string, label: string, ids: string[], params: Record<string, unknown>, one: (id: string) => unknown | Promise<unknown>, path = `/ws/bulk/${encodeURIComponent(action)}`): Promise<BulkOutcome> {
  const demo = async (): Promise<BulkOutcome> => {
    const results: BulkItem[] = [];
    for (const id of ids) {
      try {
        const out = await one(id) as { ok?: boolean; msg?: string; outcome?: string } | undefined;
        if (out && typeof out === "object" && out.ok === false) results.push({ id, ok: false, error: out.msg || "Not done." });
        else results.push({ id, ok: true, ...(out && typeof out === "object" && typeof out.outcome === "string" ? { outcome: out.outcome } : {}) });
      } catch (e) { results.push({ id, ok: false, error: reason(e) }); }
    }
    const done = results.filter((x) => x.ok).length;
    wsLog("bulk.action.completed", `${label}: ${done} of ${ids.length} done${done < ids.length ? `; refused: ${results.filter((x) => !x.ok).map((x) => x.id).slice(0, 20).join(", ")}` : ""}`, "Data");
    bumpData();
    return { done, failed: ids.length - done, results };
  };
  return API_MODE === "http" && API_BASE ? wsPost<BulkOutcome>(path, { ids, ...params }) /* then the workspace is reloaded */ : demo();
}
