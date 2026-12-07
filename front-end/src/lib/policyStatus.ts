/* Policy status names (owner decision 2026-12-06, DECISIONS.md "Open questions answered" item 12, and the evening answer): the spec boards'
   vocabulary (SPEC_BOARDS.md section 2, rows 2.G2 and 2.G7 and "Status vocabulary"): Draft, In review, Awaiting approval, Approved, Review
   due, Overdue. Shared by the server (stored records, exports, the v1 API) and the demonstration (the register, filters, counts).
   - Approved: the policy has a published version in force ("Active" before this change; stored records that say "Active" are read as
     Approved, and new writes say Approved), or its working version was approved and waits to be published, with nothing in force yet.
   - Awaiting approval: the working version waits in the approvals queue for its named approver (it has an open `policy.approve` request,
     owner decision 2026-12-06 item 7). In review: a version in review without a request (submitted before approvals used the queue, or sent
     back to review because its text changed after approval), decided on its record. Draft: the owner is writing it.
   - Review due and Overdue are never stored: an Approved policy in force whose annual review date is within 30 days is Review due, past it
     Overdue.
   Vocabulary and display only: who submits, reviews, approves and publishes is unchanged (SOD_MATRIX section 5). Pure functions, no imports. */

export type PolicyStatus = "Draft" | "In review" | "Awaiting approval" | "Approved" | "Review due" | "Overdue";
/** The statuses in lifecycle order (the register's tabs follow it). */
export const POLICY_STATUSES: readonly PolicyStatus[] = ["Draft", "In review", "Awaiting approval", "Approved", "Review due", "Overdue"];
/** The stored lifecycle status (Review due and Overdue are derived from the review date, never stored). */
export type PolicyBaseStatus = "Draft" | "In review" | "Awaiting approval" | "Approved";
/** How many days before the annual review date a policy is Review due. */
export const POLICY_REVIEW_DUE_DAYS = 30;
/** Status is never colour alone (DESIGN_SYSTEM.md): each status has its own icon and its label. */
export const POLICY_STATUS_CHIP: Record<PolicyStatus, { cls: string; icon: string }> = {
  Draft: { cls: "neutral", icon: "edit" }, "In review": { cls: "warn", icon: "eye" }, "Awaiting approval": { cls: "info", icon: "clock" },
  Approved: { cls: "ok", icon: "check" }, "Review due": { cls: "warn", icon: "calendar" }, Overdue: { cls: "bad", icon: "alert" },
};

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A stored top-level status as read: "Active" (the name before this change) is Approved; anything unknown is Draft (deny by default: never
 *  shown as in force). */
export function readPolicyStatus(s: unknown): PolicyBaseStatus {
  const v = String(s ?? "");
  if (v === "Active" || v === "Approved" || v === "Review due" || v === "Overdue") return "Approved";
  return v === "In review" || v === "Awaiting approval" ? v : "Draft";
}
const versionsOf = (p: any): any[] | null => (Array.isArray(p?.versions) && p.versions.length ? p.versions : null);
/** Whether the policy has a version in force: a published version; for a record without versions (the register's flat copy), its status. */
export function isPolicyInForce(p: any): boolean {
  const vs = versionsOf(p);
  return vs ? vs.some((v) => v?.status === "Published") : readPolicyStatus(p?.status) === "Approved";
}
/** The lifecycle status from the versions: in force is Approved (whatever the working version is doing; the register shows that beside it);
 *  otherwise the working version's: a version in review with an approval request is Awaiting approval. A record without versions: its status. */
export function policyBaseStatus(p: any): PolicyBaseStatus {
  const vs = versionsOf(p); if (!vs) return readPolicyStatus(p?.status);
  if (vs.some((v) => v?.status === "Published")) return "Approved";
  const w = vs.find((v) => v?.status === "Draft" || v?.status === "In review" || v?.status === "Approved");
  if (!w) return readPolicyStatus(p?.status);
  return w.status === "In review" ? (w.requestId ? "Awaiting approval" : "In review") : w.status;
}
/** The working version's status in the same words (null: none): Draft, In review, Awaiting approval or Approved (waiting to be published). */
export function workStatusOf(w: any): PolicyBaseStatus | null {
  if (!w || !["Draft", "In review", "Approved"].includes(w.status)) return null;
  return w.status === "In review" ? (w.requestId ? "Awaiting approval" : "In review") : w.status;
}

const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A review date as stored ("01 Feb 2027", or "2027-02-01"), as the UTC midnight of that day; null when it is not a date ("Not started"). */
export function reviewDayMs(s: unknown): number | null {
  const t = String(s ?? "").trim(); const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (d) return Date.UTC(+d[1], +d[2] - 1, +d[3]);
  const m = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})$/.exec(t); const mi = m ? MON.indexOf(m[2].toLowerCase()) : -1;
  return m && mi >= 0 ? Date.UTC(+m[3], mi, +m[1]) : null;
}
const DAY = 86_400_000;
/** Review due (the review date is today or within 30 days) or Overdue (it has passed), from the review date; null otherwise. */
export function reviewStateOf(review: unknown, now = Date.now()): "Review due" | "Overdue" | null {
  const d = reviewDayMs(review); if (d === null) return null;
  const today = Math.floor(now / DAY) * DAY;
  return d < today ? "Overdue" : d <= today + POLICY_REVIEW_DUE_DAYS * DAY ? "Review due" : null;
}
/** The status the register, its filters and counts, the exports and the bell show. */
export function policyStatusOf(p: any, now = Date.now()): PolicyStatus {
  const b = policyBaseStatus(p);
  return b === "Approved" && isPolicyInForce(p) ? reviewStateOf(p?.review, now) ?? "Approved" : b;
}
