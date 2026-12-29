import { describe, expect, it } from "vitest";
import { decideApproval } from "@/lib/approvalFlow";
import { approvals, requestApproval } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { appStore } from "@/lib/store";
import { eligibleDelegates } from "@/services/delegation";
import { offboardPerson } from "@/services/people";

/** Offboards Owen Hart, with the second person's approval where it needs one. */
async function offboard(to: string, by = "admin", second = "admin2") {
  appStore.set({ role: by }); const p = DATA.people.find((x) => x.name === "Owen Hart")!; const r = await offboardPerson(p.id, DATA.people.find((x) => x.name === to)!.id);
  if (r.pending) { appStore.set({ role: second }); decideApproval(approvals.get().list.find((a) => a.kind === "offboard" && a.status === "Pending")!.id, true, "Checked with the head of the team"); appStore.set({ role: by }); }
}

/* SOD_MATRIX section 9 in the demonstration: only an active Company Admin or Process Owner is offered as a delegate. Synthetic personas. */
describe("demonstration: the approver a waiting request names has left", () => {
  it("the person who asked is told once to name someone else, not why", async () => {
    appStore.set({ role: "admin2" }); requestApproval({ kind: "mfa-reset-member", title: "Reset MFA for Priya Nair", subject: "Priya Nair", needs: 1, approverRoles: ["admin", "owner"], payload: { approver: "Owen Hart" } });
    requestApproval({ kind: "mfa-reset-member", title: "Reset MFA for Sam Lee", subject: "Sam Lee", needs: 1, approverRoles: ["admin", "owner"], payload: { approver: "Jordan Avery" } });
    const was = DATA.people; await offboard("Jordan Avery", "admin2", "admin"); DATA.people = was;
    const told = demoNoticesFor("Casey Morgan").filter((x) => /can no longer decide/.test(x.text)); expect(told).toHaveLength(1);
    expect(told[0].text).toBe('Owen Hart can no longer decide "Reset MFA for Priya Nair". Withdraw it and ask again, naming someone else.'); expect(demoNoticesFor("Priya Nair").filter((x) => /can no longer/.test(x.text))).toHaveLength(0);
  });
});
describe("demonstration: who can be a delegate", () => {
  it("not a person who was offboarded", async () => {
    appStore.set({ role: "admin" }); expect(eligibleDelegates()).toContain("Owen Hart");
    await offboard("Jordan Avery");
    expect(DATA.people.some((x) => x.name === "Owen Hart")).toBe(false); expect(eligibleDelegates()).not.toContain("Owen Hart");
  });
});
