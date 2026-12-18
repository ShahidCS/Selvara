import type { MemoryDirectory } from "@/server/directory";

/* Phase 4d changed the defaults of risk acceptance (an Approved review first, no analyst acceptance). Tests written before it, about other
   rules, set those two settings back to their looser values for their company, as a company may on the Standard plan (each a loosening a
   second admin approves in the product; written straight to the directory here). A High residual still needs a second person: that has no
   "off" value. Synthetic company only. */
export async function riskRulesBefore4d(dir: MemoryDirectory, tenantId: string, at: number) {
  const g = await dir.governanceOf(tenantId);
  const v = (x: string) => ({ v: x, version: 1, by: "Test Setup", byId: "", at, reason: "Rules before phase 4d for this test" });
  await dir.setGovernance(tenantId, "", { ...g.company, values: { ...g.company.values, "risk.acceptNeedsApproved": v("optional"), "risk.analystMayAccept": v("yes") } }, at,
    { at, actor: "Test Setup", actorId: "", tenantId, action: "settings.changed", target: "risk", cat: "Security", space: "ws", ip: "198.51.100.7" });
}
