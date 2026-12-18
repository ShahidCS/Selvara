import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { SodError } from "@/lib/sod";
import { riskCloseRoleBlock, accessRequestBlock } from "@/lib/rulesWs";
import { ACCESS_REQUESTS, ACCESS_REVIEWS } from "@/lib/requests";
import { actionableFor, approvalsWaiting } from "@/lib/approvalsWaiting";
import { closeBlock, closeRisk } from "@/features/risk/services/risks";
import { createRequest, requestsForOthers, visibleGrants, visibleRequests, visibleReviews } from "@/services/access";
import * as audits from "@/services/audits";
import { proposeIssueClosureDemo } from "@/features/work/services/ownedDemo";
import { decideClosure, proposeClosure } from "@/features/issues/services/issues";

/* Demonstration follow-ups: the demo build enforces the same rule as production (server/ws) in five places, with the shared rule functions.
   Synthetic data only: Priya Nair is the Member persona, Sam Lee the Risk Analyst, Jordan Avery a Company Admin, Owen Hart a Control Owner,
   Morgan Blake the External Auditor. */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
/* eslint-disable @typescript-eslint/no-explicit-any */
const START = { risks: clone(DATA.risks), issues: clone(DATA.issues), access: clone(DATA.access), audits: clone(DATA.audits), reqs: clone(ACCESS_REQUESTS), revs: clone(ACCESS_REVIEWS) };
const as = (role: string) => appStore.set({ role });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action).map((e) => e.target);
const fill = (arr: unknown[], from: unknown[]) => { arr.length = 0; arr.push(...clone(from)); };
beforeEach(() => {
  DATA.risks = clone(START.risks); DATA.issues = clone(START.issues); DATA.access = clone(START.access); DATA.audits = clone(START.audits);
  fill(ACCESS_REQUESTS, START.reqs); fill(ACCESS_REVIEWS, START.revs); approvals.set({ list: [] });
});
afterEach(() => { approvals.set({ list: [] }); as("admin"); });

/** A risk anyone may otherwise close: open, no treatment actions, last edited by someone none of the personas is. */
const closable = (id = "RK-T1") => { const r: any = { id, title: "Test risk", status: "Open", review: "Draft", owner: "A. Rivera", lastEditedBy: "A. Rivera", l: 2, i: 2, rl: 1, ri: 1, cl: 1, ci: 1, treat: "Mitigate", actions: [], linked: [], log: [] }; DATA.risks.push(r); return r; };

describe("1. closing a risk: a Company Admin or Control Owner only (riskCloseRoleBlock, as server/ws/risk.ts)", () => {
  it("a Risk Analyst sees why on the disabled action and the service refuses with SodError, without closing or logging", async () => {
    const r = closable(); as("analyst");
    expect(closeBlock(r)).toBe(riskCloseRoleBlock("analyst"));
    expect(closeBlock(r)).toBe("Not permitted: closing a risk requires admin or owner.");
    const n = logged("risk.closed").length;
    await expect(closeRisk(r.id, "No longer relevant")).rejects.toBeInstanceOf(SodError);
    await expect(closeRisk(r.id, "No longer relevant")).rejects.toThrow("Not permitted: closing a risk requires admin or owner.");
    expect(r.status).toBe("Open"); expect(logged("risk.closed")).toHaveLength(n);
  });
  it("a Company Admin and a Control Owner close it (both personas of each role), with the audit entry", async () => {
    for (const role of ["admin", "admin2", "owner", "owner2"]) {
      const r = closable(`RK-T-${role}`); as(role);
      expect(closeBlock(r), role).toBeNull();
      expect(await closeRisk(r.id, "Risk retired with the system")).toEqual({ ok: true });
      expect(r.status).toBe("Closed");
      expect(logged("risk.closed").at(-1)).toBe(`${r.id} — Risk retired with the system`);
    }
  });
  it("the segregation-of-duties rules still apply to the roles that may close", () => {
    const r = closable(); r.lastEditedBy = "Jordan Avery"; as("admin");
    expect(closeBlock(r)).toBe("Segregation of duties: you last edited this risk, so a different person must close it.");
  });
});

describe("2. what a Member sees in Access (as GET ws/data/access serves it)", () => {
  it("a Member sees only their own grants and requests, and no reviews", () => {
    as("employee");
    expect(visibleGrants("employee").map((g) => g.user)).toEqual(["Priya Nair"]);
    expect(visibleRequests("employee").map((r) => r.id)).toEqual(["AR-01"]);
    expect(visibleReviews("employee")).toEqual([]);
  });
  it("a request a Member raised for themselves joins their list; one raised by an admin for them is theirs too", async () => {
    as("employee"); await createRequest({ system: "Payroll", level: "Read", user: "Priya Nair", reason: "" });
    as("admin"); await createRequest({ system: "Wiki", level: "Read", user: "Priya Nair", reason: "" });
    await createRequest({ system: "Wiki", level: "Read", user: "Noah Kim", reason: "" });
    as("employee");
    const ar01 = START.reqs.find((r: any) => r.id === "AR-01")!.system;
    expect(visibleRequests("employee").map((r) => [r.system, r.user])).toEqual([["Wiki", "Priya Nair"], ["Payroll", "Priya Nair"], [ar01, "Priya Nair"]]);
    expect(visibleRequests("employee").some((r) => r.user === "Noah Kim" || r.user === "Sam Lee")).toBe(false);
  });
  it("Company Admins and Control Owners see every grant, request and review", () => {
    for (const role of ["admin", "owner"]) {
      as(role);
      expect(visibleGrants(role)).toHaveLength(DATA.access.length);
      expect(visibleRequests(role)).toHaveLength(ACCESS_REQUESTS.length);
      expect(visibleReviews(role)).toHaveLength(ACCESS_REVIEWS.length);
    }
  });
});

describe("3. an engagement leaves the auditor's list when its access ends (as server/ws/audits.ts liveFor)", () => {
  it("the lead sees the engagement only while access is granted, and what it shares goes with it", async () => {
    as("auditor");
    expect(audits.visibleAudits().map((a) => a.id)).toEqual(["AUD-06"]); // AUD-01 and AUD-04 are Morgan's, no access granted yet; AUD-06 is the seeded live one (phase 4f)
    as("admin"); await audits.grantAuditorAccess("AUD-01"); await audits.setShared("AUD-01", "controls", "GOV-1", true);
    as("auditor");
    expect(audits.visibleAudits().map((a) => a.id)).toEqual(["AUD-01", "AUD-06"]);
    expect(audits.auditorScope()!.controls.has("GOV-1")).toBe(true);
    as("admin"); await audits.revokeAuditorAccess("AUD-01", "Conflict of interest found at the audit firm");
    as("auditor");
    expect(audits.visibleAudits().map((a) => a.id)).toEqual(["AUD-06"]); // only the seeded live one is left
    expect(audits.auditorMaySee(audits.findAudit("AUD-01"))).toBe(false);
    expect(audits.auditorScope()!.controls.has("GOV-1")).toBe(false);
    // the lead's actions are refused with the server's words (its auditor routes answer 403, the list 404s the engagement)
    await expect(audits.raiseInformationRequest("AUD-01", "Access review export")).rejects.toThrow("Auditor access for this engagement has ended.");
  });
  it("completing the engagement ends it too; management still sees every engagement", async () => {
    as("admin"); await audits.grantAuditorAccess("AUD-01"); await audits.endAuditorAccess("AUD-01", "Engagement finished for this year");
    as("auditor"); expect(audits.visibleAudits().map((a) => a.id)).not.toContain("AUD-01");
    for (const role of ["admin", "owner"]) { as(role); expect(audits.visibleAudits()).toHaveLength(DATA.audits.length); }
  });
});

describe("4. requesting access for someone else: an admin or owner only (accessRequestBlock, as server/ws/access.ts)", () => {
  it("a Risk Analyst and a Member request for themselves only, refused with the server's words and nothing recorded", async () => {
    for (const role of ["analyst", "employee", "billing"]) {
      as(role); expect(requestsForOthers(role), role).toBe(false);
      const n = ACCESS_REQUESTS.length;
      await expect(createRequest({ system: "Payroll", level: "Read", user: "Noah Kim", reason: "" })).rejects.toBeInstanceOf(SodError);
      await expect(createRequest({ system: "Payroll", level: "Read", user: "Noah Kim", reason: "" })).rejects.toThrow("Members can only request access for themselves.");
      expect(ACCESS_REQUESTS).toHaveLength(n);
    }
    expect(accessRequestBlock({ system: "Payroll", level: "Read", reason: "", forOther: true, employee: true })).toBe("Members can only request access for themselves.");
  });
  it("a Risk Analyst requests for themselves (named in full or as a short name), audited", async () => {
    as("analyst");
    expect(await createRequest({ system: "Payroll", level: "Read", user: "S. Lee", reason: "" })).toMatchObject({ system: "Payroll" });
    expect(ACCESS_REQUESTS[0]).toMatchObject({ user: "S. Lee", requester: "Sam Lee", status: "Pending" });
    expect(logged("access.requested").at(-1)).toBe("Payroll (Read) for S. Lee");
  });
  it("a Company Admin or Control Owner requests for anyone", async () => {
    for (const role of ["admin", "owner"]) {
      as(role); expect(requestsForOthers(role)).toBe(true);
      await createRequest({ system: `Payroll ${role}`, level: "Read", user: "Noah Kim", reason: "" });
      expect(ACCESS_REQUESTS[0]).toMatchObject({ user: "Noah Kim", system: `Payroll ${role}` });
    }
  });
});

describe("5. a pending issue closure is in the verifier's My Work (as server/ws/insight.ts lists the issue.close request)", () => {
  it("a closure a Member proposes from My Work is a decision waiting for the Risk Analyst, opening the issue's page", () => {
    as("analyst"); const before = approvalsWaiting("analyst");
    as("employee"); const { approvalId } = proposeIssueClosureDemo("R-041", "Completion is at 96% after the reminders.");
    expect(actionableFor("employee").tasks.some((t) => t.id === `approval:${approvalId}`)).toBe(false); // never the proposer's own
    as("analyst");
    const t = actionableFor("analyst").tasks.find((x) => x.id === `approval:${approvalId}`);
    expect(t).toMatchObject({ kind: "approval", title: "Verify closure of R-041 Awareness training below 95% target", detail: "Requested by Priya Nair", path: "/ws/issues/R-041", decision: true, sev: "Medium" });
    expect(t!.due).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(approvalsWaiting("analyst")).toBe(before + 1);
    // Company Admins and Control Owners are verifiers too; a Member (no Issues) never is
    as("admin"); expect(actionableFor("admin").tasks.some((x) => x.id === `approval:${approvalId}`)).toBe(true);
    as("owner"); expect(actionableFor("owner").tasks.some((x) => x.id === `approval:${approvalId}`)).toBe(true);
  });
  it("a closure proposed in Issues is listed too, never for the issue's owner, and leaves once it is decided", async () => {
    as("analyst"); const id = await proposeClosure("R-014", "Patched and rescanned, no findings left.");
    expect(actionableFor("analyst").tasks.some((x) => x.id === `approval:${id}`)).toBe(false); // the proposer
    as("owner"); expect(actionableFor("owner").tasks.some((x) => x.id === `approval:${id}`)).toBe(false); // Owen Hart owns R-014
    as("admin"); expect(actionableFor("admin").tasks.some((x) => x.id === `approval:${id}`)).toBe(true);
    expect(await decideClosure("R-014", "verify", "Checked the rescan report")).toBe(true);
    expect(actionableFor("admin").tasks.some((x) => x.id === `approval:${id}`)).toBe(false);
  });
});
