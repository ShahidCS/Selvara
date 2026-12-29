import { Chip } from "@/components/ui";
import { vendorGateRenewing, type VendorGate } from "@/lib/rulesWs";

/** Next to the status of a vendor in use whose gate is being approved again, after it was raised to Critical (lib/rulesWs.ts VendorGateRenewal). */
export const AwaitingGate = ({ v }: { v: VendorGate }) =>
  (vendorGateRenewing(v) ? <Chip cls="warn" icon="clock">Awaiting gate approval</Chip> : null);
