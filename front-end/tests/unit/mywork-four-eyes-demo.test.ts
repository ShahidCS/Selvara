import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { approvals, requestApproval } from "@/lib/approvals";
import { actionableFor } from "@/lib/approvalsWaiting";
import { FOUR_EYES_DECIDED_IN, fourEyesPath } from "@/lib/rulesWs";

/* PR 267 remaining item: the demonstration's My Work lists the workspace's own four-eyes kinds as production does (server/ws/insight.ts reads
   the same FOUR_EYES_DECIDED_IN). Synthetic people only: "A. Rivera" and "B. Okafor" are none of the personas; Jordan Avery is the Company
   Admin persona, Owen Hart the Control Owner, Sam Lee the Risk Analyst. */
const as = (role: string) => appStore.set({ role });
beforeEach(() => { approvals.set({ list: [] }); as("admin"); });
afterEach(() => { approvals.set({ list: [] }); as("admin"); });
/** A request made by the Member persona (Priya Nair), so neither the admin nor the owner persona is its requester; `by` overrides the role. */
const ask = (kind: string, o: { subject?: string; approverRoles?: string[]; forbid?: string[]; payload?: Record<string, unknown>; by?: string } = {}) => {
  const back = appStore.get().role; as(o.by ?? "employee");
  try { return requestApproval({ kind, title: `Test ${kind}`, subject: o.subject ?? "X-1", payload: o.payload ?? {}, needs: 1, approverRoles: o.approverRoles ?? ["admin", "owner"], forbid: o.forbid ?? ["A. Rivera"], ttlHours: 24 }); } finally { as(back); }
};
const listed = (role: string, id: string) => actionableFor(role).tasks.find((t) => t.id === `approval:${id}`);

describe("demo My Work lists the four-eyes requests the person may decide, as the server does", () => {
  it.each([
    ["risk.board-evidence", "R-001", "/ws/risk/R-001"], ["risk.import", "import", "/ws/risk"], ["evidence.delete", "EV-01", "/ws/evidence/EV-01"],
    ["control.exception", "C-01", "/ws/controls/C-01"], ["policy.emergency", "POL-01", "/ws/policies/POL-01"], ["offboard", "A. Rivera", "/ws/people"],
  ])("%s is a decision for a Company Admin, opening %s", (kind, subject, path) => {
    const a = ask(kind, { subject });
    const t = listed("admin", a.id);
    expect(t, kind).toBeTruthy();
    expect(t!.decision).toBe(true); expect(t!.path).toBe(path); expect(t!.kind).toBe("approval");
  });
  it("not for the requester, a person in forbid, or a role outside approverRoles", () => {
    const own = ask("evidence.delete", { subject: "EV-02", approverRoles: ["admin"], by: "admin" }); // requested by the admin persona
    expect(listed("admin", own.id)).toBeUndefined();
    const ex = ask("control.exception", { subject: "C-02", forbid: ["Owen Hart"] });
    as("owner"); expect(listed("owner", ex.id)).toBeUndefined(); // Owen Hart is excluded from deciding it
    as("admin"); expect(listed("admin", ex.id)).toBeTruthy();
    const adminOnly = ask("evidence.delete", { subject: "EV-03", approverRoles: ["admin"] });
    as("owner"); expect(listed("owner", adminOnly.id)).toBeUndefined();
  });
  it("only for a role that opens the deciding module (a Risk Analyst does not open People)", () => {
    const a = ask("offboard", { subject: "B. Okafor", approverRoles: ["admin", "owner", "analyst"] });
    as("analyst"); expect(listed("analyst", a.id)).toBeUndefined();
  });
  it("the access second approval is never its first approver's", () => {
    const a = ask("access-request", { subject: "B. Okafor", payload: { firstApprover: "Owen Hart" } });
    as("owner"); expect(listed("owner", a.id)).toBeUndefined();
    as("admin"); const t = listed("admin", a.id); expect(t?.kind).toBe("access-request"); expect(t?.path).toBe("/ws/access/requests");
  });
  it("a decided, withdrawn or expired request is not listed", () => {
    const a = ask("risk.import"); a.status = "Rejected";
    const b = ask("risk.import"); b.expiresAt = Date.now() - 1;
    expect(listed("admin", a.id)).toBeUndefined(); expect(listed("admin", b.id)).toBeUndefined();
  });
  it("the shared list and paths are the ones the server reads", () => {
    expect(Object.keys(FOUR_EYES_DECIDED_IN).sort()).toEqual(["access-request", "control.exception", "control.restore", "evidence.delete", "incident.breach", "incident.close", "incident.rule", "issue.close", "mfa-reset-member", "offboard", "password-recovery-member", "policy.emergency", "report.distribution", "report.domain", "risk.acceptance.committee", "risk.acceptance.second", "risk.board-evidence", "risk.import", "risk.owner-acceptance"]);
    expect(fourEyesPath("issue.close", "issues", "ISS-1", { issueId: "ISS-9" })).toBe("/ws/issues/ISS-9");
    expect(fourEyesPath("risk.import", "risk", "x", {})).toBe("/ws/risk");
  });
});
