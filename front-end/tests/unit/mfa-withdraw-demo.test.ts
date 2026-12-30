import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { withdrawApproval, withdrawNeedsElevation } from "@/lib/approvalFlow";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { elevationActive } from "@/lib/elevation";
import { MFA_REQUESTS, TENANT_ADMINS } from "@/lib/platform";
import { hasSponsor, KIND_ADMIN, PENDING, requestReset, syncMfa } from "@/services/mfa";

/* Demonstration build: the requester of an admin MFA reset (Platform Support included) withdraws their own pending request without an
   elevation, as production does (server/admin8.ts, mfaWithdraw); nobody else can. Synthetic personas only. */
const as = (role: string) => appStore.set({ role });
afterEach(() => as("admin"));

async function supportAsks() {
  as("support"); syncMfa();
  const adm = TENANT_ADMINS.find((a) => hasSponsor(a) && a.mfa !== "Reset pending" && !MFA_REQUESTS.some((r) => r.status === PENDING && r.subject === a.name));
  expect(adm).toBeTruthy();
  await requestReset({ adminId: adm.id, reason: "Lost authenticator device", reasonText: "Phone lost while travelling", ticket: "SEC-4242", approver: "Dana Whitfield", checks: { callback: true, sponsor: true, idCheck: true } });
  const a = approvals.get().list.find((x) => x.kind === KIND_ADMIN && x.status === "Pending" && x.subject === adm.name)!;
  expect(a).toBeTruthy();
  return { a, adm };
}

describe("demonstration: withdrawing an MFA reset request", () => {
  it("Platform Support withdraws its own pending request without an elevation, and it is audited", async () => {
    const { a, adm } = await supportAsks();
    expect(elevationActive()).toBe(false);
    expect(withdrawNeedsElevation(a)).toBe(false);
    const before = ADMIN_AUDIT.length;
    expect(withdrawApproval(a.id).status).toBe("Withdrawn");
    expect(ADMIN_AUDIT.slice(before).some((e) => e.action === `approval.${KIND_ADMIN}.withdrawn`)).toBe(true);
    syncMfa();
    expect(MFA_REQUESTS.find((r) => r.approvalId === a.id)?.status).not.toBe(PENDING);
    expect(TENANT_ADMINS.find((x) => x.id === adm.id)?.mfa).not.toBe("Reset pending");
  });

  it("nobody but the requester can withdraw it", async () => {
    const { a } = await supportAsks();
    for (const role of ["super", "super2", "admin", "auditor"]) {
      as(role);
      expect(() => withdrawApproval(a.id), role).toThrow(/Only the requester/);
    }
    expect(approvals.get().list.find((x) => x.id === a.id)?.status).toBe("Pending");
    as("support"); withdrawApproval(a.id);
  });

  it("other admin-domain kinds still need an elevation to withdraw", async () => {
    const { a } = await supportAsks();
    expect(withdrawNeedsElevation({ ...a, kind: "some-other-admin-kind" })).toBe(true);
    withdrawApproval(a.id);
  });
});
