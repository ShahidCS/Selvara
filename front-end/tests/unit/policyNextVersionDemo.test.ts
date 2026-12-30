import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { actionableFor } from "@/lib/approvalsWaiting";
import { emergencyNotesOf, nextApprovalFor } from "@/lib/policyApprovals";
import { nextApprovalLog, nextApprovalNote, nextApprovalText } from "@/lib/policyEmergency";
import {
  approveVersion, changeApprover, createPolicy, emergencyPublish, findPolicy, openForReview, returnToDraft, savePolicy, setApprover, submitForReview, whyCannotApprove, workVersion,
} from "@/features/policies/services/policies";

/* The demonstration build follows the server's rules (policyNextVersion.test.ts). Synthetic personas only: Jordan Avery and Casey Morgan (admins),
   Owen Hart and the second owner. */
const as = (role: string) => appStore.set({ role }); const people = DATA.people;
const suspend = (...names: string[]) => { DATA.people = [...people.filter((p: { name: string }) => !names.includes(p.name)), ...names.map((name) => ({ name, suspended: { at: 1, reason: "Left the site" } }))] as typeof DATA.people; };
afterEach(() => { DATA.people = people; approvals.set({ list: [] }); as("admin"); });
const REASON = "Active incident on the estate, act now"; const LAST = (action: string) => WS_AUDIT.filter((e) => e.action === action).at(-1)!.target;
const OWNERS = ["Owen Hart", "Taylor Reed"];
const BLOCK = nextApprovalText("PX-1 (v1.0)");
/** Jordan owns the policy and wrote the text; Casey published it as emergency change PX-1; Jordan wrote the next version. */
async function undecided(name: string) {
  as("admin"); const { id } = await createPolicy({ name, body: "First text.", cycle: 12 }) as { id: string };
  as("admin2"); await emergencyPublish(id, REASON); as("admin"); await savePolicy(id, { name, body: "Next text.", cycle: 12, note: "The next version" }); return id;
}
const listed = (role: string, id: string) => { as(role); return actionableFor(role).tasks.some((t) => t.id === `approval:${workVersion(findPolicy(id))!.requestId}`); };

describe("demonstration: the next version while an emergency change is undecided", () => {
  it("its publisher is neither named nor approves while somebody else could", async () => {
    const id = await undecided("Next policy A"); await expect(submitForReview(id, "Casey Morgan")).rejects.toThrow(BLOCK);
    expect(nextApprovalFor(findPolicy(id))).toEqual({ change: "PX-1 (v1.0)", people: ["Casey Morgan", "Jordan Avery"], sole: false });
    await submitForReview(id, "Owen Hart"); await expect(setApprover(id, "Casey Morgan")).rejects.toThrow(BLOCK);
    as("owner"); const r = await openForReview(id); expect(r.nextNote).toBeUndefined(); await approveVersion(id, { reason: "Reviewed with the security team", hash: r.hash });
    as("admin"); findPolicy(id).owner = "Owen Hart"; await expect(changeApprover(id, "Casey Morgan", "The approver left the team")).rejects.toThrow(BLOCK);
  });
  it("when nobody else could approve it, they may, and the window and the log say so; it is checked again at the decision", async () => {
    const id = await undecided("Next policy B"); suspend(...OWNERS); await submitForReview(id, "Casey Morgan"); expect(LAST("policy.submitted")).toContain(nextApprovalLog("Casey Morgan", "PX-1 (v1.0)"));
    DATA.people = people; expect(listed("admin2", id)).toBe(false); expect(whyCannotApprove(findPolicy(id))).toBe(BLOCK); const r = await openForReview(id); expect(r).toMatchObject({ actsAsApprover: true, approveWhy: BLOCK });
    await expect(approveVersion(id, { reason: "Reviewed with the security team", hash: r.hash })).rejects.toThrow(BLOCK);
    suspend(...OWNERS); expect(listed("admin2", id)).toBe(true); expect(await openForReview(id)).toMatchObject({ nextNote: nextApprovalNote("Casey Morgan", "PX-1 (v1.0)") });
    await approveVersion(id, { reason: "Reviewed with the security team", hash: r.hash }); expect(LAST("policy.approved")).toContain(nextApprovalLog("Casey Morgan", "PX-1 (v1.0)"));
  });
  it("they can still send it back", async () => {
    const id = await undecided("Next policy C"); suspend(...OWNERS); await submitForReview(id, "Casey Morgan"); DATA.people = people; as("admin2");
    await returnToDraft(id, "The scope needs another line", (await openForReview(id)).hash); expect(workVersion(findPolicy(id))!.status).toBe("Draft");
  });
});

describe("demonstration: an emergency change nobody could decide now", () => {
  it("is accepted with a warning before and after", async () => {
    as("admin"); const { id } = await createPolicy({ name: "Lone policy", body: "First text.", cycle: 12 }) as { id: string }; expect(emergencyNotesOf(findPolicy(id))).toEqual({ publish: null, waiting: {} });
    suspend("Casey Morgan", ...OWNERS); expect(emergencyNotesOf(findPolicy(id)).publish).toMatch(/^Nobody in your company can decide this emergency change now\./);
    const x = await emergencyPublish(id, REASON) as { warning?: string }; expect(x.warning).toMatch(/can decide emergency change PX-1 \(v1\.0\) now\./); expect(LAST("policy.emergency.published")).toMatch(/nobody in the company can decide it now/);
    expect(emergencyNotesOf(findPolicy(id)).waiting).toEqual({ "PX-1": x.warning }); DATA.people = people; expect(emergencyNotesOf(findPolicy(id)).waiting).toEqual({});
  });
});
