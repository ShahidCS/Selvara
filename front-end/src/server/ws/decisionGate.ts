/* Server-only. BP-029: approving a privileged request, and asking for a role or duty change, needs a step-up token for exactly that request or
   change (server/stepup.ts: an authenticator code or a passkey, bound to the session, the person and the purpose, used once). The answer names
   the purpose, so the screen asks for the confirmation and sends the same change again (services/http.ts). Called after the request's own rules,
   so someone who may not decide it is told why instead of being asked to confirm. */
import { APPROVE_STEP_UP_MSG, approvalNeedsStepUp, approvePurpose } from "@/lib/privilegedRequests";
import { STEP_UP_FAILED_MSG, STEP_UP_REQUIRED } from "@/lib/exportPolicy";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import { sha256Hex } from "../crypto";
import { logSecurityEvent } from "../errors";
import { consumeStepUp } from "../stepup";
import { WsRefused } from "./store";

type Who = Pick<Ctx, "s" | "p">;
/** Null when the request carries a valid token for `purpose` (used up either way); otherwise the 403 answer, and nothing changes. */
export async function confirmGate(d: Deps, r: Req, c: Who, purpose: string, msg: string): Promise<Res | null> {
  if (await consumeStepUp(d, c, purpose, r.body.stepUp, sha256Hex)) return null;
  logSecurityEvent({ event: "privileged.step_up.required", route: r.route ?? "", status: 403, ip: r.ip, userId: c.p.id }, d.now());
  return { status: 403, body: { error: r.body.stepUp ? STEP_UP_FAILED_MSG : msg, code: STEP_UP_REQUIRED, purpose } };
}
/** Before the vote on a request in a workspace route: refuses (undoing the unit of work) when its kind is privileged and the token is not
 *  there. The answer keeps the code and the purpose (common.ts wsRoute). */
export async function approvalStepUp(d: Deps, r: Req, c: Who, a: { id: string; kind: string }): Promise<void> {
  if (!approvalNeedsStepUp(a.kind)) return;
  const no = await confirmGate(d, r, c, approvePurpose(a.id), APPROVE_STEP_UP_MSG); if (no) throw Object.assign(new WsRefused(APPROVE_STEP_UP_MSG), { answer: no });
}
