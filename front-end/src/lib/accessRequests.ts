/* A request for access as the person who made it follows it in My Work, whichever modules their role opens. Shared by the server and the
   demonstration: its system, level, day, state and why it was denied, nothing about who decides it. */
import { isoDayOf } from "./rulesWs";
import { DECIDED_SHOWN } from "./vendorRequests";

/** `Expired`: closed without a decision, because its second approval ran out or was withdrawn. */
export type AccessRequestStatus = "Pending" | "Approved" | "Denied" | "Expired";
export interface AccessRequestFacts { id: string; system: string; level: string; user: string; status: string; at?: number; decisionReason?: string; /** for the person who asked themselves */ own?: boolean }
export interface OwnAccessRequest { id: string; system: string; level: string; /** who it is for, when it is somebody else */ person?: string; at: string; status: AccessRequestStatus; reason?: string }
export const ACCESS_REQUEST_STATE: Record<AccessRequestStatus, { label: string; cls: string; icon: string }> = {
  Pending: { label: "Waiting for a decision", cls: "warn", icon: "clock" }, Approved: { label: "Approved", cls: "ok", icon: "check" }, Denied: { label: "Denied", cls: "bad", icon: "x" }, Expired: { label: "Closed without a decision", cls: "neutral", icon: "clock" },
};
const stateOf = (s: string): AccessRequestStatus => (s === "Approved" || s === "Denied" || s === "Expired" ? s : "Pending");
/** The person's own requests, oldest first as they are kept: the waiting ones, then the newest decided ones. */
export function ownAccessRequests(mine: readonly AccessRequestFacts[]): OwnAccessRequest[] {
  const all = mine.map((q): OwnAccessRequest => ({ id: q.id, system: q.system, level: q.level, ...(q.own ? {} : { person: q.user }), at: typeof q.at === "number" ? isoDayOf(q.at) : "", status: stateOf(q.status),
    ...(q.status === "Denied" && q.decisionReason ? { reason: q.decisionReason } : {}) })).reverse();
  return [...all.filter((q) => q.status === "Pending"), ...all.filter((q) => q.status !== "Pending").slice(0, DECIDED_SHOWN)];
}
