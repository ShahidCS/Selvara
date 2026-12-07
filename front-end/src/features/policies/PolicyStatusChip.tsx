import { Chip } from "@/components/ui";
import { POLICY_STATUS_CHIP, type PolicyStatus } from "@/lib/policyStatus";

/** A policy status in the spec boards' words (lib/policyStatus.ts), with its own icon and its label: never colour alone. */
export function PolicyStatusChip({ s }: { s: PolicyStatus }) {
  const c = POLICY_STATUS_CHIP[s] ?? POLICY_STATUS_CHIP.Draft;
  return <Chip cls={c.cls} icon={c.icon}>{s}</Chip>;
}

/** The working version beside a policy in force (or an approved version not yet published): "v4.3 awaiting approval". */
export function WorkVersionChip({ ver, s, live }: { ver: string; s: "Draft" | "In review" | "Awaiting approval" | "Approved"; live: boolean }) {
  if (s === "Approved") return <Chip cls="neutral" icon="clock">v{ver} approved, not yet published</Chip>;
  if (!live) return null; // the policy's own status already says it
  const c = POLICY_STATUS_CHIP[s];
  return <Chip cls={c.cls} icon={c.icon}>v{ver} {s.toLowerCase()}</Chip>;
}
