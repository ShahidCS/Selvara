/* An AI system's signals in the demonstration build. AI governance (features/ai) fills them when a system is first shown (aiInit); My Work's
   owner path (lib/approvalsWaiting.ts and the work feature's demo store) reads them before that may have happened. Both use these helpers, so
   every screen shows the same list. Production: the server's signals (server/ws/ai.ts). Synthetic text only. */

export interface DemoSignal { id?: string; at: string | number; sev: string; source: string; text: string; rec: string; status: string; ref?: string; reason?: string; by?: string }

/** The signals a system of this tier starts with. */
export function aiTierSignals(tier: string): DemoSignal[] {
  if (tier === "High") return [
    { at: "2d ago", sev: "Review", source: "Model monitoring", text: "Precision drift +1.8% vs validation baseline", rec: "Re-validate before the next decision cycle", status: "Open" },
    { at: "3w ago", sev: "Info", source: "Device monitor", text: "Scheduled training-data refresh logged", rec: "Confirm data lineage is recorded", status: "Open" },
  ];
  if (tier === "Medium") return [{ at: "1w ago", sev: "Info", source: "DLP", text: "Prompt contained a customer reference once; auto-redacted", rec: "Remind the team of the acceptable-use policy", status: "Open" }];
  return [];
}
/** The system's signals, without changing it (a screen reads this while it renders): its own, else the ones its tier starts with. */
export const aiSignalsOf = (a: { signals?: DemoSignal[]; tier?: unknown }): DemoSignal[] => a.signals ?? aiTierSignals(String(a.tier ?? ""));
/** A signal's id on the owner path: its own, else its place in the list (the demonstration never removes or reorders a signal). */
export const demoSignalId = (s: { id?: unknown }, i: number): string => (s.id ? String(s.id) : `SG-${i + 1}`);
