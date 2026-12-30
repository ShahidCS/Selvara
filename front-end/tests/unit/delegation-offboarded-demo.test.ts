import { describe, expect, it } from "vitest";
import { decideApproval } from "@/lib/approvalFlow";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { eligibleDelegates } from "@/services/delegation";
import { offboardPerson } from "@/services/people";

/* SOD_MATRIX section 9 in the demonstration: only an active Company Admin or Process Owner is offered as a delegate. Synthetic personas. */
describe("demonstration: who can be a delegate", () => {
  it("not a person who was offboarded", async () => {
    appStore.set({ role: "admin" }); expect(eligibleDelegates()).toContain("Owen Hart");
    const p = DATA.people.find((x) => x.name === "Owen Hart")!; const r = await offboardPerson(p.id, "Jordan Avery");
    if (r.pending) { appStore.set({ role: "admin2" }); decideApproval(approvals.get().list.find((a) => a.kind === "offboard" && a.status === "Pending")!.id, true, "Checked with the head of the team"); appStore.set({ role: "admin" }); }
    expect(DATA.people.some((x) => x.name === "Owen Hart")).toBe(false); expect(eligibleDelegates()).not.toContain("Owen Hart");
  });
});
