/* BP-029 in the demonstration: the same rule as the server (server/ws/decisionGate.ts). Approving a privileged request, and changing a role, asks
   the person to confirm it is them; the token from the "Confirm it's you" prompt is for that one change and works once. */
import { REASON_MIN } from "@/lib/rules";
import { STEP_UP_REQUIRED } from "@/lib/exportPolicy";
import { ACCESS_CHANGE_STEP_UP_MSG, APPROVE_STEP_UP_MSG, approvalNeedsStepUp, approvePurpose } from "@/lib/privilegedRequests";
import { takeDemoToken } from "./exports";
import { ApiError, confirmIdentity } from "./http";

/** Runs `change` once the person confirmed it is them for `purpose`; cancelled, it is refused as the server refuses it. */
export async function demoConfirmed<T>(purpose: string, change: () => T, msg = ACCESS_CHANGE_STEP_UP_MSG): Promise<T> {
  if (!takeDemoToken((await confirmIdentity(purpose)) ?? undefined, purpose)) throw new ApiError(403, msg, STEP_UP_REQUIRED);
  return change();
}
/** A decision on a workspace request: `block` is why this person may not decide it (then, as with a short reason, the decision itself says so
 *  and nothing is asked). Rejecting and withdrawing never ask. */
export function demoDecision<T>(a: { id: string; kind: string } | undefined, approve: boolean, block: string | null, reason: string, decide: () => T): T | Promise<T> {
  if (!a || !approve || block || reason.trim().length < REASON_MIN || !approvalNeedsStepUp(a.kind)) return decide();
  return demoConfirmed(approvePurpose(a.id), decide, APPROVE_STEP_UP_MSG);
}
