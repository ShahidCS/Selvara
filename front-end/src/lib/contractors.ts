/* BP-017: what the company keeps about a contractor, shared by the server (server/ws/people.ts) and the screens. A contractor has no Selvara
   account; the email is how the connectors' leavers check finds their accounts elsewhere once they have left. A contractor added before
   this has none of these details: People says so and an admin or owner completes them. Nobody is removed at the end date. */
import { seatCounts } from "./seats";
import { isEmail } from "./security";

/** The sponsor is told this many days before the end, and on the day. */
export const CONTRACTOR_NOTICE_DAYS = 14;
export interface ContractorDetails { email: string; company: string; vendorId?: string; sponsorId: string; endDate: string }

/** Who can sponsor a contractor: the company's own people, not an External Auditor, Vendor Contact or Trust Center Visitor. */
export const canSponsor = (role: string) => seatCounts(role);
export const SPONSOR_MSG = "Choose a sponsor: an active member of your company, not an external auditor, vendor contact or visitor.";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: string) => { if (!DAY.test(v)) return false; const d = new Date(v + "T00:00:00Z"); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
export type ContractorField = "email" | "company" | "sponsorId" | "endDate";
/** The first detail that is missing or wrong, with what to do about it, or null. Uniqueness, the vendor and the sponsor are looked up by the caller. */
export function contractorBlock(c: ContractorDetails, today: string): { field: ContractorField; msg: string } | null {
  if (!isEmail(c.email)) return { field: "email", msg: "Enter the contractor's work email." };
  if (!c.vendorId && c.company.trim().length < 2) return { field: "company", msg: "Enter the company they work for, or choose a vendor." };
  if (!c.sponsorId) return { field: "sponsorId", msg: SPONSOR_MSG };
  if (!isDay(c.endDate)) return { field: "endDate", msg: "Enter the day the engagement ends." };
  if (c.endDate < today) return { field: "endDate", msg: "The end date must be today or later." };
  return null;
}
export const CONTRACTOR_IS_MEMBER = "This person is a member of your company now. Offboard this contractor record instead of changing it.";
export const CONTRACTOR_EMAIL_TAKEN = "This email already belongs to a member or an active contractor.";
/** Whether something is missing (a contractor added before these were asked for), and whether the end date has passed. */
export function contractorState(c: { email?: string; company?: string; sponsorId?: string; endDate?: string }, today: string): { detailsMissing: boolean; ended: boolean } {
  return { detailsMissing: !c.email || !c.company || !c.sponsorId || !c.endDate, ended: !!c.endDate && c.endDate < today };
}
