/* Commitments API stubs (source lines 3479-3495). Caller does wsLog/toast/bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3): importing a contract needs admin/owner (assertRole -> SodError); in production somebody else reviews it. Incidents
 * are a module of their own (services/incidents.ts). */
import { DATA } from "@/lib/data";
import { assertRole } from "@/lib/sod";
import { viaApi } from "@/services/http";
import { wsPost } from "@/services/ws";

export interface AnalysisRow { commitment: string; clause: string; finding: string }

export function importContract(name: string, detail: string) {
  return viaApi(() => { assertRole("importing a contract", "admin", "owner"); DATA.commitments.unshift({ name, detail: detail || "Imported contract", status: "Review" }); return { name }; },
    () => wsPost<unknown>("/ws/commitments", { name, detail }));
}
/** The demonstration's analysis is static text (null here); production compares each commitment with the standard terms. */
export function runContractAnalysis() {
  return viaApi<AnalysisRow[] | null>(() => null, () => wsPost<AnalysisRow[]>("/ws/commitments/analysis", {}));
}
/** Production: an admin or owner other than the importer marks a commitment reviewed, with a note. */
export const reviewCommitment = (id: string, note: string) => wsPost<unknown>(`/ws/commitments/${encodeURIComponent(id)}/review`, { note });
