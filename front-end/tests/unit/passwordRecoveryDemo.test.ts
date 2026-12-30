import { BY_CONTACT } from "./contactOnRecord";
import { beforeEach, describe, expect, it } from "vitest";
import { decideApproval } from "@/lib/approvalFlow";
import { approvals } from "@/lib/approvals";
import { WS_AUDIT } from "@/lib/audit";
import { DATA } from "@/lib/data";
import { RECOVERY, RECOVERY_ADMIN, RECOVERY_MEMBER, RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { TENANT_ADMINS } from "@/lib/platform";
import { appStore } from "@/lib/store";
import { linkUntil, requestAdminRecovery, withdrawRecoveryLink } from "@/services/mfa";
import { requestPasswordRecovery, recoveryWhy } from "@/services/people";
import { suspendMember } from "@/services/team";

/* The demonstration follows the server's rule for a password forgotten before an authenticator was added (passwordRecovery.test.ts). Synthetic people only. */
const f = (approver: string, over = {}) => ({ checks: { callback: true, sponsor: true, idCheck: true }, reason: RECOVERY_REASONS[0], reasonText: "Called back on the number on file", ticket: "SEC-9", approver, ...over });
const as = (role: string) => appStore.set({ role });
const last = () => approvals.get().list[0];
beforeEach(() => { approvals.set({ list: [] }); as("admin"); DATA.people = [...DATA.people.filter((p) => !String(p.id).startsWith("PT-")), { id: "PT-1", name: "Riley Test", role: "Member", dept: "Support", device: "Compliant", mfa: false }, { id: "PT-2", name: "Kai Test", role: "Member", dept: "Support", device: "Compliant", mfa: true }]; });

describe("password recovery in the demonstration", () => {
  it("a company admin asks, the named approver decides, and the requester may withdraw the unused link", async () => {
    await requestPasswordRecovery({ ...f("Owen Hart"), personId: "PT-1" }); const id = last().id; expect(last().kind).toBe(RECOVERY_MEMBER);
    await expect(requestPasswordRecovery({ ...f("Owen Hart"), personId: "PT-1" })).rejects.toThrow(/already pending/);
    expect(() => decideApproval(id, true, "Read the request and the checks")).toThrow(); expect(linkUntil(last())).toBeNull();
    as("owner"); decideApproval(id, true, "Read the request and the checks"); expect(linkUntil(last())! - Date.now()).toBeGreaterThan(RECOVERY.LINK_MS - 5_000);
    expect(() => withdrawRecoveryLink(id)).toThrow(/Only the requester/); as("admin"); withdrawRecoveryLink(id); expect(last().status).toBe("Withdrawn"); expect(linkUntil(last())).toBeNull();
    const rows = WS_AUDIT.filter((x) => x.action.startsWith("person.password.recovery")); expect(rows.length).toBeGreaterThanOrEqual(3); expect(JSON.stringify(rows)).not.toContain("number on file");
  });
  it("a newer request ends an earlier link", async () => {
    await requestPasswordRecovery({ ...f("Owen Hart"), personId: "PT-1" }); const first = last(); as("owner"); decideApproval(first.id, true, "Read the request and the checks"); as("admin");
    await requestPasswordRecovery({ ...f("Owen Hart"), personId: "PT-1" }); expect(linkUntil(approvals.get().list.find((a) => a.id === first.id)!)).toBeNull();
  });
  it("is checked again when it is approved, and a suspension ends the unused link", async () => {
    const riley = DATA.people.find((p) => p.id === "PT-1")!; const yes = (id: string) => { as("owner"); try { return decideApproval(id, true, "Read the request and the checks"); } finally { as("admin"); } };
    await requestPasswordRecovery({ ...f("Owen Hart"), personId: "PT-1" }); const id = last().id;
    riley.mfa = true; expect(() => yes(id)).toThrow(/has an authenticator.*Reject this request/); riley.mfa = false;
    riley.suspended = { at: Date.now(), reason: "On leave for a month" }; expect(() => yes(id)).toThrow(/suspended.*Reject this request/); expect(last().status).toBe("Pending"); delete riley.suspended;
    yes(id); expect(linkUntil(last())).not.toBeNull(); await suspendMember("PT-1", "On leave for a month"); expect(linkUntil(approvals.get().list.find((a) => a.id === id)!)).toBeNull();
  });
  it("refuses someone with an authenticator, another role, a missing check and another reason", async () => {
    await expect(requestPasswordRecovery({ ...f("Owen Hart"), personId: "PT-2" })).rejects.toThrow(/has an authenticator/); expect(recoveryWhy(DATA.people.find((p) => p.id === "PT-1"))).toBeNull();
    await expect(requestPasswordRecovery({ ...f("Owen Hart", { reason: "Other" }), personId: "PT-1" })).rejects.toThrow(/valid reason/);
    await expect(requestPasswordRecovery({ ...f("Owen Hart", { checks: { callback: true, sponsor: false, idCheck: true } }), personId: "PT-1" })).rejects.toThrow(/identity checks/);
    as("owner"); await expect(requestPasswordRecovery({ ...f("Jordan Avery"), personId: "PT-1" })).rejects.toThrow(/Not permitted/); expect(approvals.get().list).toHaveLength(0);
  });
  it("Selvara staff ask for a company's admin without an authenticator", async () => {
    as("support"); const [on, off] = [TENANT_ADMINS.find((a) => a.mfa === "Enrolled")!, TENANT_ADMINS.find((a) => a.mfa !== "Enrolled") ?? TENANT_ADMINS[0]]; const was = off.mfa; off.mfa = "Not enrolled";
    try {
      await expect(requestAdminRecovery({ ...f("Dana Whitfield"), adminId: on.id })).rejects.toThrow(/has an authenticator/);
      await requestAdminRecovery({ ...f("Dana Whitfield"), confirmation: BY_CONTACT.confirmation as never, adminId: off.id }); expect(last()).toMatchObject({ kind: RECOVERY_ADMIN, subject: off.name, domain: "admin", status: "Pending" });
    } finally { off.mfa = was; }
  });
});
