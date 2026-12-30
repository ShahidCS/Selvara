import { afterEach, describe, expect, it } from "vitest";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { WS_AUDIT } from "@/lib/audit";
import { demoNoticesFor } from "@/lib/demoNotices";
import { cancelRequest, type EvRequest } from "@/services/evidenceRequests";
import { sweepExceptions } from "@/features/controls/services/controls";
import { delegations } from "@/lib/delegation";
import { sweepDelegations } from "@/services/delegation";

/* The demonstration keeps the server's rules (auditorNotices.test.ts): an external auditor hears about an evidence request while they may open
   it, and what time ends is recorded as System, whoever has the page open. Synthetic data only. */
const as = (role: string) => appStore.set({ role });
afterEach(() => { as("admin"); approvals.set({ list: [] }); });
const request = (id: string, engagementId: string) => ({ id, title: `Minutes ${id}`, controlId: null, controlTitle: null, fw: null, ref: null, requester: "Jordan Avery", assignee: "Priya Nair", byAuditor: false, engagementId, engagementName: "Access controls", due: "2099-01-01", dueAt: 4e12,
  instructions: "Send the signed minutes", types: [], status: "Open", evidenceIds: [], drafts: [], submissions: [], rejection: null, cancelled: null, events: [], coRequesters: [{ userId: "Morgan Blake", name: "Morgan Blake", at: "", note: "", due: "2099-01-01" }] }) as unknown as EvRequest;

describe("demonstration: notices to an external auditor", () => {
  it("a co-requester hears that a request was cancelled while the engagement's access is live, not after it ended", async () => {
    const a = DATA.audits.find((x) => x.id === "AUD-06")!; const was = a.auditorAccess; as("admin");
    try {
      for (const [id, access, n] of [["ER-960", "granted", 1], ["ER-961", "ended", 0]] as const) {
        a.auditorAccess = access; DATA.evidenceRequests.unshift(request(id, "AUD-06")); await cancelRequest(id, "The engagement moved on");
        expect(demoNoticesFor("Morgan Blake").filter((x) => x.text.includes(`Minutes ${id}`)).length, access).toBe(n);
        expect(demoNoticesFor("Priya Nair").filter((x) => x.text.includes(`Minutes ${id}`)).length).toBe(1);
      }
    } finally { a.auditorAccess = was; DATA.evidenceRequests.splice(0, 2); }
  });
});

describe("demonstration: what time ends is recorded as System", () => {
  it("an exception that ran out, whoever has the control open", () => {
    const c = DATA.controls[0]; const was = c.exceptions; as("viewer");
    approvals.set({ list: [{ id: "APR-X", kind: "control.exception", title: "", subject: c.id, payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], requestedBy: "Jordan Avery", requestedAt: 0, expiresAt: 0, status: "Approved", approvals: [] }] } as never);
    c.exceptions = [{ id: "APR-X", requestedBy: "Jordan Avery", at: "2026-01-01", reason: "", compensating: "", expires: "2026-02-01", approvalId: "APR-X" }];
    try { sweepExceptions(); expect(WS_AUDIT.filter((e) => e.action === "control.exception.expired").map((e) => [e.actor, e.cat])).toEqual([["System", "Control"]]); } finally { c.exceptions = was; }
  });
  it("a delegation that ran out", () => {
    const was = delegations.get().list; as("viewer"); delegations.set({ list: [{ id: "DLG-X", from: "Owen Hart", to: "Jordan Avery", fromRoleId: "", toRoleId: "", until: 1, reason: "" } as never] });
    try { sweepDelegations(); expect(WS_AUDIT.filter((e) => e.action === "delegation.expired" && e.target.startsWith("DLG-X")).map((e) => e.actor)).toEqual(["System"]); } finally { delegations.set({ list: was }); }
  });
});
