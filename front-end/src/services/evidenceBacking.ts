/* BP-007 in the demonstration build: when accepted evidence stops counting (it was edited, versioned, lost a file or a control, or was
 * deleted), a control set to Pass by hand that no other independent evidence supports moves to Needs evidence. The server does the same, for
 * test results too (server/ws/assurance.ts, evidenceStopped); the demonstration's test results never name evidence, so only controls without
 * tests are affected here. A control held frozen for an engagement is decided when that engagement completes (GAP-025). */
import { DATA, testsForControl } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { independentEvidence, controlsLostAdminText, controlsLostText } from "@/lib/rulesWs";
import { notifyDemo } from "@/lib/demoNotices";
import { eligiblePeople, iAm } from "@/lib/grcSod";
import { modAllowed, ROLES } from "@/lib/rbac";
import { isSamePerson } from "@/lib/sod";
import { demoSuspended } from "@/lib/teamRoles";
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
  const why = `evidence ${e.id} ${x.why}`; if (x.counted) tellLost([...new Set([...(x.controls ?? []), ...(e.controls ?? [])])].filter((id) => backingLost(id, why)).map((id) => ({ id, why })));
}
/** An engagement completed: the controls it held frozen are decided now. */
export function controlsReleasedDemo(ids: readonly string[]) {
  const fell: { id: string; why: string }[] = [];
  for (const id of ids) { const c: any = DATA.controls.find((x) => x.id === id); const why = c?.backingLost; if (why) { delete c.backingLost; if (backingLost(id, why)) fell.push({ id, why }); } }
  tellLost(fell);
}
/** One notice an owner for all of these controls of theirs, never to the person acting (who reads it on the page). */
export function tellOwners(list: any[], text: (mine: any[], opens: boolean) => string, adminText: (mine: any[], owner: string) => string): void {
  for (const owner of new Set(list.filter((c) => c.owner && !iAm(c.owner)).map((c) => String(c.owner)))) {
    const mine = list.filter((c) => c.owner === owner); const link = mine.length === 1 ? `/ws/controls/${encodeURIComponent(mine[0].id)}` : "/ws/controls";
    const role = ROLES.find((p) => isSamePerson(p.person, owner))?.id; const opens = !role || modAllowed(role, "ws", "controls");
    if (!demoSuspended(owner)) { notifyDemo(owner, text(mine, opens), opens ? link : null); continue; }
    // BP-028, as the server: the admins are told while the owner is suspended; the one acting too when there is no other
    const admins = eligiblePeople("admin").map((p) => p.name).filter((p) => !demoSuspended(p)); const others = admins.filter((p) => !iAm(p));
    for (const p of others.length ? others : admins) notifyDemo(p, adminText(mine, owner), link);
  }
}
/** As the server's tellLost: the owners of the controls that left Pass because evidence stopped counting. */
const tellLost = (fell: { id: string; why: string }[]) => tellOwners(fell.map((x) => ({ ...DATA.controls.find((c) => c.id === x.id)!, why: x.why })), controlsLostText, controlsLostAdminText);
