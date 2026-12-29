/* A completed access review says how many revocations were applied and how many are left to do by hand, in the same words on the server's answer
   and in the demonstration. */
import { beforeEach, describe, expect, it } from "vitest";
import { ACCESS_REVIEWS } from "@/lib/requests";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { completeReview, reviewDoneText } from "@/services/access";

const row = (user: string, decision: string) => ({ user, system: "Synthetic wiki", level: "Read", decision, revoked: false });
beforeEach(() => { appStore.set({ role: "admin" }); });

describe("completing an access review", () => {
  it("counts the revocations applied and those with no matching access, and the message names both", async () => {
    DATA.access.push({ user: "Sample Holder", system: "Synthetic wiki", level: "Read", status: "Active" } as never);
    ACCESS_REVIEWS.push({ id: "REV-T1", name: "Synthetic review", scope: "All accounts", status: "Open", createdBy: "System", accounts: [row("Sample Holder", "Revoke"), row("Sample Absent", "Revoke"), row("Sample Kept", "Keep")] } as never);
    const r = await completeReview("REV-T1");
    expect(r).toEqual({ name: "Synthetic review", revocations: 2, revoked: 1, manual: 1 });
    expect(reviewDoneText(r!)).toBe("Review completed. 1 of 2 revocations applied. 1 has no matching access here: remove it by hand in its system.");
  });
  it("says so when nothing was revoked, or everything was applied", () => {
    expect(reviewDoneText({ revocations: 0, revoked: 0, manual: 0 })).toBe("Review completed. No access was revoked.");
    expect(reviewDoneText({ revocations: 1, revoked: 1, manual: 0 })).toBe("Review completed. 1 of 1 revocation applied.");
    expect(reviewDoneText({ revocations: 3, revoked: 1, manual: 2 })).toBe("Review completed. 1 of 3 revocations applied. 2 have no matching access here: remove them by hand in their systems.");
  });
});
