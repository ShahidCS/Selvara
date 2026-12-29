/* The demonstration: a decision's reason in the log, after the engine's own entry (lib/approvals.ts). Production writes one entry with both. */
import { adminLog } from "./adminAudit";
import type { Approval } from "./approvals";
import { wsLog } from "./audit";
import { approvalRecordedText } from "./requestReason";

export function logApproverReason(a: Approval, reason: string): void {
  const action = `approval.${a.kind}.reason`; const text = approvalRecordedText(a, reason.trim().slice(0, 300));
  if (a.domain === "admin") adminLog(action, text, { categories: ["Approval"], basis: "Legitimate interest" }); else wsLog(action, text, "Approval");
}
