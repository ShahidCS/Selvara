import { Facts } from "@/components/ui";
import type { ResetReview } from "@/lib/resetReview";

/** What the requester recorded, read before an MFA reset is decided (lib/resetReview.ts). */
export function ResetFacts({ r }: { r: ResetReview }) {
  const none = "Not recorded";
  return <Facts className="facts-lines" items={[["Ticket", r.ticket || none], ["Reason", r.reason || none], ["Identity checks confirmed", r.checks.length ? r.checks.join("; ") : none], ...(r.contact ? [["Confirmed by", `${r.contact.who}. The company has no other active Company Admin. The requester confirmed that this is not the person who is locked out.`], ["Record that names them", r.contact.record]] as [string, string][] : []), ["Requester's notes", r.notes || none]]} />;
}
