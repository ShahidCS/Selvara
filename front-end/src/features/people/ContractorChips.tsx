import { Chip } from "@/components/ui";
import { contractorState } from "@/lib/contractors";
import { today } from "./ContractorFields";

/** BP-017: what needs attention about a contractor: details never recorded, or an engagement that ended while they are still active. */
export function ContractorChips({ p }: { p: { contractor?: boolean; details?: { email?: string; company?: string; sponsorId?: string; endDate?: string } } }) {
  if (!p.contractor) return null;
  const s = contractorState(p.details ?? {}, today());
  return <>{s.detailsMissing ? <Chip cls="warn" icon="alert">Details missing</Chip> : null}{s.ended ? <Chip cls="bad" icon="clock">Ended, still active</Chip> : null}</>;
}
