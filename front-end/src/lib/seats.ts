/* Gap G4 (ROLE_JOURNEYS_REVIEW G11 and X4): the plan's seat limit, enforced on the server.
   A seat is an internal member: an active member, or an open invitation, in any role but the outside ones (auditor, vendor, viewer), which
   never count. The limit is the plan's seats on the price list, and applies only to a company with a billing account (a company without one
   has no plan to hold it to). Module entitlements are not enforced: see docs/architecture/ROLE_JOURNEYS_REVIEW.md, X4. */
import { OUTSIDE_ROLES } from "./managers";

export const seatCounts = (role: string) => !(OUTSIDE_ROLES as readonly string[]).includes(role);
/** What a seat count holds, next to every figure of it. */
export const SEATS_CAPTION = "Members and open invitations; auditors, vendors and viewers take none";
export interface SeatFacts { plan: string; seats: number; used: number }

/** Why one more internal seat cannot be taken, or null when it can (or the role takes no seat, or there is no limit). */
export function seatBlock(facts: SeatFacts | null, role: string): string | null {
  if (!facts || !seatCounts(role) || !Number.isFinite(facts.seats) || facts.seats <= 0) return null;
  if (facts.used + 1 <= facts.seats) return null;
  return `The ${facts.plan} plan includes ${facts.seats} seat${facts.seats === 1 ? "" : "s"}, and ${facts.used} ${facts.used === 1 ? "is" : "are"} taken (active members and open invitations; auditors, vendors and viewers take none). Remove a member or revoke an invitation, or ask a billing admin to change the plan (Billing).`;
}
