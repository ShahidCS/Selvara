/* The retrospective decision on an emergency change, taken in the policy viewer on the version the server served (WS6). Used by the policy page and
   by My Work, for a Compliance Lead whose role does not open Policies (BP-003). */
import { openPolicyViewer } from "@/components/kit/PolicyViewer";
import type { LayerApi } from "@/components/shell/LayerProvider";
import * as svc from "./services/policies";

export function openEmergencyReview(L: LayerApi, policyId: string, exId: string, title: string, initial?: "approve" | "reject") {
  openPolicyViewer(L, title, { load: () => svc.openException(policyId, exId), initial, decide: async (r, d) => {
    if (d.kind !== "exception") throw new Error("Only an emergency change is decided here.");
    await svc.decideException(policyId, d.id, d.decision, d.reason, r.hash);
    return d.decision === "approve" ? "Emergency change approved retrospectively" : "Emergency change rejected";
  } });
}
