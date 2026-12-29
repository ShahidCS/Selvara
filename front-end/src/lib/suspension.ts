/* BP-028: suspending a member's access and giving it back, the rules shared by the server (server/ws/suspension.ts) and the demonstration.
   One Company Admin suspends, with a reason, at once: a doubt about an account does not wait for a second person. It moves no work and takes
   away no role; extra duties and the deputy designation end, as for anyone who is not an active member, and are given again if still needed.
   Resuming needs a reason, and a second Company Admin when the person holds privileged access. Contract: docs/security/SOD_MATRIX.md. */
import { reasonBlock } from "./rules";

/** The admins are reminded once when a suspension has lasted this long: resume the person or offboard them. */
export const SUSPEND_REMIND_DAYS = 14;
export const RESUME_TTL_H = 72;
export const SUSPENDED_INVITE_MSG = "That person's membership is suspended. Resume it under Members instead of inviting them again.";

/** What a suspended person reads once they have proved who they are (their password, or the company's own identity provider), and never before:
 *  where their access is suspended and who can give it back, never why. */
export const accessSuspended = (companies: readonly string[]) => `Your access to ${companies.length > 1 ? `${companies.slice(0, -1).join(", ")} and ${companies.at(-1)}` : companies[0]} is suspended. Ask a company admin to resume it.`;

/** Only Company Admins read why someone was suspended or resumed. The entry keeps the reason (accountability); every view of the log for
 *  anyone else shows this in its place (withoutSuspensionReason). */
export const REASON_WITHHELD = "reason withheld";
const REASON_ACTIONS = /^(member\.(suspended|resumed|resume\.[a-z_.]+)|approval\.team-resume\..+)$/;
/** The entry without its reason. Everything after the first "; reason: " goes: the reason is free text, so nothing after it can be told apart
 *  from it. */
export function withoutReason<T extends { target: string }>(e: T): T {
  const at = e.target.indexOf("; reason: ");
  return at < 0 ? e : { ...e, target: `${e.target.slice(0, at)}; ${REASON_WITHHELD}` };
}
/** An audit entry as someone who is not a Company Admin of the company may read it. */
export const withoutSuspensionReason = <T extends { action: string; target: string }>(e: T): T => (REASON_ACTIONS.test(e.action) ? withoutReason(e) : e);

export interface SuspendFacts { self: boolean; status: string; owner: boolean; lastAdmin: boolean; reason: string }
/** Why this member cannot be suspended now, or null. */
export function suspendBlock(f: SuspendFacts): string | null {
  if (f.self) return "Segregation of duties: you cannot suspend yourself.";
  if (f.status === "Suspended") return "This member is already suspended.";
  if (f.status !== "Active") return "Only an active member can be suspended.";
  if (f.owner) return "The Company Owner cannot be suspended. Transfer the Company Owner role first (Team & Rules).";
  if (f.lastAdmin) return "The last remaining admin cannot be suspended.";
  return reasonBlock(f.reason);
}
/** Why this member cannot be resumed (or their resumption asked for) now, or null. */
export function resumeBlock(f: { status: string; pending: boolean; reason: string }): string | null {
  if (f.status !== "Suspended") return "This member is not suspended.";
  if (f.pending) return "Resuming this member is already awaiting approval.";
  return reasonBlock(f.reason);
}
