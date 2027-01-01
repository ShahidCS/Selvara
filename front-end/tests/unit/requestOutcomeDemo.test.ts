import { afterEach, describe, expect, it, vi } from "vitest";
import { appStore } from "@/lib/store";
import { decideApproval, settle, withdrawApproval } from "@/lib/approvalFlow";
import { getActor } from "@/lib/sod";
import { demoNoticesFor } from "@/lib/demoNotices";
import { inviteMember } from "@/services/team";

/* The demonstration tells the requester of a Team request how it ended, as the server does (teamOutcome.test.ts). Synthetic personas only. */
const as = (role: string) => appStore.set({ role });
afterEach(() => as("admin"));
describe("the outcome of a Team request in the demonstration", () => {
  it("reaches the person who asked, once, and never for one they withdrew", async () => {
    as("admin"); const me = getActor().name; const told = (re: RegExp) => demoNoticesFor(me).filter((n) => re.test(n.text));
    const ask = async (email: string) => inviteMember({ email, role: "Company Admin" });
    const { approvals } = await import("@/lib/approvals"); const last = () => approvals.get().list.find((a) => a.kind === "team-invite" && a.status === "Pending")!.id;
    await ask("robin@visitor.example"); const one = last(); as("admin2"); decideApproval(one, true, "They run the compliance team"); settle(); settle();
    expect(told(/robin@visitor\.example/).map((n) => n.path)).toEqual(["/ws/team/requests"]); expect(told(/approved ".*robin@visitor\.example/)).toHaveLength(1);
    as("admin"); await ask("sky@visitor.example"); const two = last(); as("admin2"); decideApproval(two, false, "Not a colleague of ours"); settle(); expect(told(/rejected ".*sky@visitor\.example.*": Not a colleague/)).toHaveLength(1); expect(told(/sky@visitor\.example/)).toHaveLength(1);
    as("admin"); await ask("lee@visitor.example"); withdrawApproval(last()); settle(); expect(told(/lee@visitor\.example/)).toEqual([]);
    as("admin"); await ask("kim@visitor.example"); const now = Date.now(); vi.useFakeTimers({ now: now + 80 * 3600_000 }); settle(); settle(); vi.useRealTimers();
    expect(told(/kim@visitor\.example/).map((n) => n.text)).toEqual([expect.stringMatching(/^Nobody decided ".*kim@visitor\.example.*" in time, so it expired\. Ask again if it is still needed\.$/)]);
  });
});
