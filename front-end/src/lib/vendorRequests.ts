/* A request for a new vendor (My Work, "Request a new vendor"), shared by the server and the demonstration: who is told, the task of the people
   who may decide it (an admin or owner, never the person who asked), and what the person who asked sees of their own requests. */
import type { ActionItem } from "./actionable";
import { vendorManageBlock } from "./rulesWs";

export interface VendorRequestFacts { id: string; name: string; crit: string; requester: string; at: string; status: string; decisionReason?: string }
/** One of the person's own requests: its name, tier, day, state and why it was declined, nothing about who decides it. */
export interface OwnVendorRequest { id: string; name: string; tier: string; at: string; status: "Pending" | "Approved" | "Rejected"; reason?: string }
export const VENDOR_REQUEST_STATE: Record<OwnVendorRequest["status"], { label: string; cls: string; icon: string }> = {
  Pending: { label: "Waiting for a decision", cls: "warn", icon: "clock" }, Approved: { label: "Approved", cls: "ok", icon: "check" }, Rejected: { label: "Declined", cls: "bad", icon: "x" },
};
/** How many decided requests the person still sees, newest first; every waiting one is shown. */
export const DECIDED_SHOWN = 5;
export const VENDOR_REQUESTS_PATH = "/ws/vendors";
/** Whether this person may decide the request (the decision checks it again). */
export const decidesVendorRequest = (role: string, own: boolean) => !own && !vendorManageBlock(role);
export const vendorRequestNotice = (q: Pick<VendorRequestFacts, "name" | "crit" | "requester">) => `${q.requester} asked for a new vendor: ${q.name} (${q.crit} tier). Approve or decline it in Vendors.`;
/** What the person who asked is told once it is decided. */
export const vendorRequestDecided = (name: string, approved: boolean, note = "") => `Your request for the vendor ${name} was ${approved ? "approved" : "declined"}${note ? `: ${note.slice(0, 120)}` : ""}.`;
export const vendorRequestTask = (q: VendorRequestFacts): ActionItem => ({ id: `vendor-request:${q.id}`, kind: "vendor-request", title: `Decide vendor request: ${q.name}`, detail: `${q.crit} tier, requested by ${q.requester} on ${q.at}`,
  path: VENDOR_REQUESTS_PATH, due: null, decision: true, sev: q.crit === "Critical" || q.crit === "High" ? "High" : "Medium" });
/** The person, without the team the demonstration's records may carry ("P. Nair, Support"). */
export const requesterOf = (requester: unknown) => String(requester ?? "").split(",")[0].trim();
/** The person's own requests, oldest first as they are kept: the waiting ones, then the newest decided ones. */
export function ownVendorRequests(mine: readonly VendorRequestFacts[]): OwnVendorRequest[] {
  const all = mine.map((q): OwnVendorRequest => ({ id: q.id, name: q.name, tier: q.crit, at: q.at, status: q.status === "Approved" || q.status === "Rejected" ? q.status : "Pending",
    ...(q.status === "Rejected" && q.decisionReason ? { reason: q.decisionReason } : {}) })).reverse();
  return [...all.filter((q) => q.status === "Pending"), ...all.filter((q) => q.status !== "Pending").slice(0, DECIDED_SHOWN)];
}
