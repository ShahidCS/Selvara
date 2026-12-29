/* The demonstration's side of the server's rule (server/ws/common.ts assertApprovers): a request that nobody could decide is refused when it is
   made, saying who is missing. The people are the personas; somebody whose access is suspended decides nothing. */
import { demoSuspended } from "@/lib/teamRoles";
import { SodError } from "@/lib/sod";
import { eligibleApprovers } from "./mfa";

/** `forbid`: who may not decide this request, besides the person asking; `none`: what the person is told. */
export function assertDeciders(roles: string[], forbid: readonly unknown[], none: string): void {
  if (!eligibleApprovers(roles, ...forbid).some((x) => !demoSuspended(x))) throw new SodError(none);
}
