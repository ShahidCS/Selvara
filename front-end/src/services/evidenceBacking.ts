/* BP-007 in the demonstration build: when accepted evidence stops counting (it was edited, versioned, lost a file or a control, or was
 * deleted), a control set to Pass by hand that no other independent evidence supports moves to Needs evidence. The server does the same, for
 * test results too (server/ws/assurance.ts, evidenceStopped); the demonstration's test results never name evidence, so only controls without
 * tests are affected here. A control held frozen for an engagement is decided when that engagement completes (GAP-025). */
import { DATA, testsForControl } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { independentEvidence } from "@/lib/rulesWs";
import { frozenReason } from "./audits";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Returns whether the Pass fell. */
export function backingLost(id: string, why: string): boolean {
  const c: any = DATA.controls.find((x) => x.id === id); if (!c || c.status !== "Pass" || testsForControl(id).length) return false;
  if (independentEvidence((DATA.evidence || []) as any[], id, (e) => !!e.review?.by && e.review.by === c.owner).length) return false;
  if (frozenReason("control", id)) { c.backingLost = why; wsLog("control.status.held", `${id}: Pass kept while its populations are frozen: ${why} and no other independent evidence supports it`, "Control", "System"); return false; }
  c.status = "Needs evidence";
  wsLog("control.status.changed", `${id}: Pass → Needs evidence by System: ${why} and no other independent evidence supports it`, "Control", "System");
  return true;
}
/** Called after the change. `controls`: the item's links before it; `counted`: whether it was accepted before it. */
export function evidenceStoppedDemo(e: { id: string; controls?: string[] }, x: { why: string; counted: boolean; controls?: string[] }) {
  if (x.counted) for (const id of new Set([...(x.controls ?? []), ...(e.controls ?? [])])) backingLost(id, `evidence ${e.id} ${x.why}`);
}
/** An engagement completed: the controls it held frozen are decided now. */
export function controlsReleasedDemo(ids: readonly string[]) {
  for (const id of ids) { const c: any = DATA.controls.find((x) => x.id === id); const why = c?.backingLost; if (why) { delete c.backingLost; backingLost(id, why); } }
}
