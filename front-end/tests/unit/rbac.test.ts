import { describe, expect, it } from "vitest";
import { ROLES, SERVER_READY, firstMod, landingPath, modAllowed } from "@/lib/rbac";

/* Decision D4 (docs/architecture/BACKEND_FOUNDATION.md section 10): in production only modules with a server API are shown. */
describe("module access in production (API mode) and in the demonstration", () => {
  it("the demonstration keeps every module the role lists", () => {
    expect(modAllowed("admin", "ws", "controls", false)).toBe(true);
    expect(modAllowed("employee", "ws", "policies", false)).toBe(true);
    expect(modAllowed("employee", "ws", "team", false)).toBe(false);
    expect(landingPath("admin", "ws", false)).toBe("/ws/overview");
    expect(landingPath("super", "admin", false)).toBe("/admin/customers");
  });

  it("production hides modules without a server API, even for roles that list every module", () => {
    expect(modAllowed("admin", "ws", "controls", true)).toBe(true); // production programme group 1
    expect(modAllowed("admin", "ws", "policies", true)).toBe(true); // group 2
    expect(modAllowed("admin", "ws", "risk", true)).toBe(true); // group 3
    expect(modAllowed("admin", "ws", "overview", true)).toBe(true);
    expect(modAllowed("admin", "ws", "vendors", true)).toBe(true); // group 4
    expect(modAllowed("admin", "ws", "audits", true)).toBe(true); // group 5
    expect(modAllowed("admin", "ws", "ai", true)).toBe(true); // group 6
    expect(modAllowed("admin", "ws", "integrations", true)).toBe(true); // group 7
    expect(modAllowed("super", "admin", "billing", true)).toBe(true); // group 8a
    expect(modAllowed("support", "admin", "security", true)).toBe(true);
    expect(modAllowed("admin", "ws", "billingws", true)).toBe(true);
    expect(modAllowed("super", "admin", "customers", true)).toBe(true); // Admin Console, slice 3a
    expect(modAllowed("admin", "ws", "team", true)).toBe(true);
  });

  it("production still denies by role: a module on the server is not opened to a role that does not list it", () => {
    expect(SERVER_READY.ws).toContain("team");
    expect(modAllowed("employee", "ws", "team", true)).toBe(false);
    expect(modAllowed("viewer", "ws", "team", true)).toBe(false);
  });

  it("BP-027 (owner decision 2026-12-25): a Risk Analyst opens Vendors, in the demonstration and in production; no other role gained it, and nothing else opened to them", () => {
    for (const apiOn of [false, true]) {
      expect(ROLES.filter((r) => modAllowed(r.id, "ws", "vendors", apiOn)).map((r) => r.id).filter((r) => !["admin", "admin2", "owner", "owner2"].includes(r))).toEqual(["analyst"]);
      for (const m of ["trust", "team", "api", "audits", "billingws"]) expect(modAllowed("analyst", "ws", m, apiOn), m).toBe(false);
    }
  });

  it("production lands company roles on the Overview (a Member on My Work), platform staff on Customers & Usage, and a role with nothing on the server yet on its account page", () => {
    expect(landingPath("admin", "ws", true)).toBe("/ws/overview");
    expect(firstMod("admin", "ws", true)).toBe("overview");
    for (const r of ["owner", "auditor", "analyst"]) expect(landingPath(r, "ws", true)).toBe("/ws/overview");
    expect(landingPath("employee", "ws", true)).toBe("/ws/work"); // a Member lands on My Work (owner decision 2026-12-06)
    expect(landingPath("vendor", "ws", true)).toBe("/ws/questionnaires"); expect(landingPath("viewer", "ws", true)).toBe("/ws/trust");
    expect(landingPath("super", "admin", true)).toBe("/admin/customers");
    expect(landingPath("support", "admin", true)).toBe("/admin/customers");
    expect(modAllowed("support", "admin", "elevation", true)).toBe(false); // support never elevates
    expect(modAllowed("support", "admin", "adminlog", true)).toBe(true);
  });

  /* Owner decision 2026-12-06: a Member (role id `employee`) lands on My Work after sign-in; every other role is unchanged. */
  it("every role's landing page, in the demonstration and in production, from either space", () => {
    const want: Record<string, string> = {
      super: "/admin/customers", super2: "/admin/customers", support: "/admin/customers",
      admin: "/ws/overview", admin2: "/ws/overview", owner: "/ws/overview", owner2: "/ws/overview", analyst: "/ws/overview", auditor: "/ws/overview",
      employee: "/ws/work", vendor: "/ws/questionnaires", viewer: "/ws/trust", billing: "/ws/billingws",
    };
    expect(Object.keys(want).sort()).toEqual(ROLES.map((r) => r.id).sort()); // a new persona needs its landing page stated here
    for (const r of ROLES) for (const apiOn of [false, true]) for (const space of ["ws", "admin"]) expect(`${r.id} ${apiOn} ${space} ${landingPath(r.id, space, apiOn)}`).toBe(`${r.id} ${apiOn} ${space} ${want[r.id]}`);
  });
  it("the Member's landing page is My Work only because the role opens it; the Overview stays open to them", () => {
    for (const apiOn of [false, true]) { expect(modAllowed("employee", "ws", "work", apiOn)).toBe(true); expect(modAllowed("employee", "ws", "overview", apiOn)).toBe(true); }
    expect(modAllowed("vendor", "ws", "work", false)).toBe(false); // the rule is for the Member alone: the vendor contact keeps Questionnaires
  });
});
