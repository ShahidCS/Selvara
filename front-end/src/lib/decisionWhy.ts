/* Why the signed-in person cannot decide a pending request, for its decision buttons. In production the server answers for the reader, with the
   decision's own rule (ws/common.ts approvalsView `block`: their id, role, duties and plan tier); a request that came without an answer, and
   the demonstration, which has no duties, use the engine's own check (lib/approvals.ts whyCannotApprove). Presentation only: the
   decision is checked again on the server. */
import { whyCannotApprove, type Approval } from "./approvals";
import { API_ON } from "./rbac";

export function decisionWhy(a: Approval): string | null {
  const { block } = a as Approval & { block?: string | null };
  if (!API_ON || block === undefined || a.status !== "Pending" || a.expiresAt <= Date.now()) return whyCannotApprove(a);
  return block;
}
