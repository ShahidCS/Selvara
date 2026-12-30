/* The demonstration's side of the server's rule (server/ws/common.ts assertApprovers): a request that nobody could decide is refused when it is
   made, saying who is missing. The people are the personas; somebody whose access is suspended decides nothing. */
import { fewApproversText } from "@/lib/rulesWs";
import { demoSuspended } from "@/lib/teamRoles";
import { SodError } from "@/lib/sod";
import { eligibleApprovers } from "./mfa";

/** `forbid`: who may not decide this request, besides the person asking; `none`: what the person is told; `needs`: how many must approve it. */
export function assertDeciders(roles: string[], forbid: readonly unknown[], none: string, needs = 1): void {
  const left = eligibleApprovers(roles, ...forbid).filter((x) => !demoSuspended(x)).length; if (left < needs) throw new SodError(left ? fewApproversText(needs, left) : none);
}
