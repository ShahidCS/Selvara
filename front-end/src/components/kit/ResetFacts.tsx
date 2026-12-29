import { Facts } from "@/components/ui";
import type { ResetReview } from "@/lib/resetReview";

/** What the requester recorded, read before an MFA reset is decided (lib/resetReview.ts). */
export function ResetFacts({ r }: { r: ResetReview }) {
  const none = "Not recorded";
  return <Facts items={[["Ticket", r.ticket || none], ["Reason", r.reason || none], ["Identity checks confirmed", r.checks.length ? r.checks.join("; ") : none], ["Requester's notes", r.notes || none]]} />;
}
