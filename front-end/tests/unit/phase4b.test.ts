import { describe, expect, it } from "vitest";
import { canExportModule, defaultExportRoles, exportRolesOf } from "@/lib/exportPolicy";
import { effective, GOVERNANCE, NO_GOVERNANCE } from "@/lib/governance";

/* Phase 4b (ROLE_JOURNEYS_REVIEW.md section 1.1 items 10 and 11): the External Auditor is not in the export defaults on the Regulated plan, and
   files from outside the company need a scanner unless a Standard company accepts them unscanned. */
describe("auditor export by plan", () => {
  it("is in the defaults on Standard, not on Regulated; a company that adds them keeps them", () => {
    expect(defaultExportRoles("evidence", "standard")).toContain("auditor");
    expect(defaultExportRoles("evidence", "regulated")).not.toContain("auditor");
    expect(canExportModule(null, "auditor", "evidence", "standard")).toBe(true);
    expect(canExportModule(null, "auditor", "evidence", "regulated")).toBe(false);
    expect(canExportModule(null, "admin", "evidence", "regulated")).toBe(true);
    expect(exportRolesOf({ evidence: ["admin", "auditor"] }, "evidence", "regulated")).toEqual(["admin", "auditor"]); // widened, with a second admin
  });
});

describe("unscanned files from outside", () => {
  const def = GOVERNANCE.find((x) => x.key === "upload.outsideUnscanned")!;
  const chose = (v: string) => ({ ...NO_GOVERNANCE, values: { [def.key]: { v, version: 1, by: "Test Admin", byId: "u1", at: 0 } } });
  it("are refused by default; a Standard company may accept them, a Regulated one may not", () => {
    expect(effective(def, { tier: "standard", locks: {} }, NO_GOVERNANCE)).toBe("refuse");
    expect(effective(def, { tier: "standard", locks: {} }, chose("accept"))).toBe("accept");
    expect(effective(def, { tier: "regulated", locks: {} }, chose("accept"))).toBe("refuse");
  });
});
