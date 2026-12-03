import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { ackHistory, ackOf } from "@/lib/me";
import { demoNoticesFor } from "@/lib/demoNotices";
import { WS_AUDIT } from "@/lib/audit";
import { BINDING_BROKEN, NOT_READ, STAFF_REJECT, STALE_READ } from "@/lib/policyReading";
import { acknowledge } from "@/services/me";
import { ackStatusFor, contentHashOf, feedbackOnPolicy, liveText, myFeedback, readPolicy, replyFeedback, sendFeedback } from "@/services/policyReading";
import {
  approveVersion, createPolicy, deferDecision, findPolicy, openForReview, publishVersion, rejectVersion, returnToDraft, savePolicy, submitForReview, workVersion,
} from "@/features/policies/services/policies";
import { contentHash } from "@/server/ws/policyReading";

/* WS6 in the demonstration build: the same rules as the server (tests/unit/ws6-read-before-ack.test.ts) on the in-browser records, so the demo
   behaves as production does. Nothing is acknowledged, remarked or decided on a version that was not served to the person; staff never reject;
   the approval is bound to the content it approved. Synthetic personas and policies only. */
const as = (role: string) => appStore.set({ role });
const FAKE = "f".repeat(64);
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
afterEach(() => as("admin"));

/** Jordan Avery (admin) drafts a policy and submits it to Owen Hart (owner). */
async function inReview(name: string, body: string) {
  as("admin");
  const { id } = await createPolicy({ name, body, cycle: 12 });
  await submitForReview(id, "Owen Hart");
  return id;
}

describe("the content hash", () => {
  it("is the same in the browser and on the server", async () => {
    const v = { name: "Clean desk", body: "Lock screens.\nClear desks at night." };
    expect(await contentHashOf(v)).toBe(await contentHash(v));
    expect(await contentHashOf(v)).not.toBe(await contentHashOf({ ...v, body: v.body + " " })); // any change of the text is another version
  });
});

describe("demonstration: reading before acknowledging", () => {
  it("refuses an acknowledgement the policy was not served for, records the served one once, and the status follows", async () => {
    as("employee"); // Priya Nair
    const p = DATA.policies.find((x) => x.id === "P-014")!;
    const known = await contentHashOf(liveText(p)!); // knowing the hash is not reading it: nothing was served
    await expect(acknowledge("Priya Nair", { id: "P-014", ver: String(p.ver), hash: known })).rejects.toThrow(NOT_READ);
    await expect(acknowledge("Priya Nair", { id: "P-014", ver: String(p.ver), hash: FAKE })).rejects.toThrow(STALE_READ);
    expect(ackOf("Priya Nair", "P-014")).toBeNull();
    const r = await readPolicy("P-014");
    expect(r).toMatchObject({ mode: "read", id: "P-014", ver: String(p.ver), owner: p.owner, ackStatus: "Not acknowledged", ack: null });
    expect(r.hash).toMatch(/^[0-9a-f]{64}$/);
    await expect(acknowledge("Priya Nair", { id: "P-014", ver: "0.9", hash: r.hash })).rejects.toThrow(STALE_READ); // another version
    const a = await acknowledge("Priya Nair", r);
    expect(a).toMatchObject({ ver: String(p.ver), hash: r.hash });
    expect(await acknowledge("Priya Nair", r)).toEqual(a); // once per version: never overwritten
    expect(ackHistory("Priya Nair", "P-014")).toHaveLength(1);
    expect(logged("policy.acknowledged").filter((e) => e.target.startsWith("P-014"))).toHaveLength(1);
    expect(ackStatusFor("Priya Nair", "P-014")).toBe("Acknowledged");
  });
  it("an auditor never acknowledges", async () => {
    as("auditor");
    await expect(acknowledge("Morgan Blake", { id: "P-014", ver: "2.1", hash: FAKE })).rejects.toThrow(/Auditors do not acknowledge/);
  });
});

describe("demonstration: remarks and concerns", () => {
  it("a concern needs the version read and some text; the owner is told, answers, and only the writer and the owner take part", async () => {
    as("employee");
    const known = await contentHashOf(liveText(DATA.policies.find((x) => x.id === "P-007"))!);
    await expect(sendFeedback({ id: "P-007", hash: known }, "concern", "Section 3 conflicts with the backup schedule")).rejects.toThrow(NOT_READ);
    const r = await readPolicy("P-007"); // owned by J. Avery (Jordan Avery)
    await expect(sendFeedback(r, "concern", "too short")).rejects.toThrow("A concern of at least 10 characters is required.");
    const f = await sendFeedback(r, "concern", "Section 3 conflicts with the backup schedule");
    expect(f).toMatchObject({ type: "concern", policyId: "P-007", ver: r.ver, hash: r.hash, by: "Priya Nair", status: "Open" });
    expect(ackStatusFor("Priya Nair", "P-007")).toBe("Concern raised");
    expect(demoNoticesFor("Jordan Avery").some((n) => /raised a concern about policy P-007/.test(n.text) && n.path === "/ws/policies/P-007")).toBe(true);
    expect(logged("policy.concern.raised").at(-1)!.target).not.toContain("backup schedule"); // the text is for the owner, not the audit log
    as("owner"); // Owen Hart: neither the writer nor the owner
    expect(feedbackOnPolicy(findPolicy("P-007"))).toEqual([]);
    await expect(replyFeedback(f.id, "Not my policy at all")).rejects.toThrow("Remark not found.");
    as("admin"); // Jordan Avery, the owner
    expect(feedbackOnPolicy(findPolicy("P-007")).find((x) => x.id === f.id)).toMatchObject({ canRespond: true });
    expect(await replyFeedback(f.id, "The schedule changes next quarter.")).toMatchObject({ status: "Answered", thread: [expect.objectContaining({ by: "Jordan Avery", byOwner: true })] });
    expect(demoNoticesFor("Priya Nair").some((n) => /responded to your concern/.test(n.text))).toBe(true);
    as("employee");
    expect(myFeedback().find((x) => x.id === f.id)).toMatchObject({ status: "Answered" });
    expect(await replyFeedback(f.id, "Thanks, understood.")).toMatchObject({ status: "Open" });
  });
});

describe("demonstration: deciding on the version read", () => {
  it("approve and publish need the version served to the approver; the author never approves, however much they read", async () => {
    const id = await inReview("Remote access policy", "Use the company VPN.");
    as("admin"); // Jordan Avery: the author and owner
    const mine = await openForReview(id); expect(mine.actsAsApprover).toBe(false);
    await expect(approveVersion(id, { reason: "Approving my own policy", hash: mine.hash })).rejects.toThrow(/Segregation of duties/);
    as("owner"); // Owen Hart, the named approver
    await expect(approveVersion(id, { reason: "Reviewed against ISO A.5.10", hash: mine.hash })).rejects.toThrow(NOT_READ); // read by someone else
    const r = await openForReview(id);
    expect(r).toMatchObject({ mode: "review", ver: "0.1", status: "In review", actsAsApprover: true, previous: null });
    expect((await approveVersion(id, { reason: "Reviewed against ISO A.5.10", hash: r.hash })).ver).toBe("1.0");
    await expect(publishVersion(id)).rejects.toThrow(NOT_READ);
    expect((await publishVersion(id, r.hash)).ver).toBe("1.0"); // read as 0.1, the same content
  });
  it("an approval is bound to its content: changed after it, publishing returns the version to review", async () => {
    const id = await inReview("Visitor policy", "Sign in at reception.");
    as("owner");
    const r = await openForReview(id);
    await approveVersion(id, { reason: "Reviewed with facilities", hash: r.hash });
    workVersion(findPolicy(id))!.body = "Changed after approval.";
    const again = await openForReview(id); expect(again.bindingBroken).toBe(true);
    await expect(publishVersion(id, again.hash)).rejects.toThrow(BINDING_BROKEN);
    expect(workVersion(findPolicy(id))).toMatchObject({ status: "In review" });
    expect(workVersion(findPolicy(id))!.approvedHash).toBeUndefined();
  });
  it("reject: staff never reject a published policy; a reason of at least 15 characters, on the version read", async () => {
    const id = await inReview("Printing policy", "Collect prints at once.");
    as("owner"); const r0 = await openForReview(id);
    await approveVersion(id, { reason: "Reviewed with facilities", hash: r0.hash }); await publishVersion(id, r0.hash);
    as("admin"); await savePolicy(id, { name: "Printing policy", body: "Collect prints at once. Shred waste.", cycle: 12, note: "Add the shredding rule" }); await submitForReview(id, "Owen Hart");
    as("employee");
    await expect(rejectVersion(id, { reason: "I do not agree with it", hash: FAKE })).rejects.toThrow(STAFF_REJECT);
    as("owner");
    const r = await openForReview(id); expect(r.previous).toMatchObject({ ver: "1.0", body: "Collect prints at once." });
    await expect(rejectVersion(id, { reason: "Too vague here", hash: r.hash })).rejects.toThrow("A rejection reason of at least 15 characters is required.");
    await expect(rejectVersion(id, { reason: "Shredding needs a vendor", hash: FAKE })).rejects.toThrow(STALE_READ);
    expect(await rejectVersion(id, { reason: "Shredding needs a vendor", hash: r.hash })).toBe(true);
    expect(workVersion(findPolicy(id))).toMatchObject({ status: "Draft" });
    expect(findPolicy(id).changeLog.at(-1)).toMatchObject({ action: "Rejected", reason: "Shredding needs a vendor" });
  });
  it("request changes needs the version read; the owner withdraws without reading; save and decide later is private", async () => {
    const id = await inReview("Clear screen policy", "Lock the screen when away.");
    as("owner");
    await expect(returnToDraft(id, "Please add the timeout")).rejects.toThrow(NOT_READ);
    const r = await openForReview(id);
    expect(await deferDecision(id, { remarks: "Check the timeout value", hash: r.hash })).toHaveProperty("at");
    expect((await openForReview(id)).draft).toMatchObject({ remarks: "Check the timeout value", stale: false });
    as("admin2"); expect((await openForReview(id)).draft).toBeNull(); // Casey Morgan does not see Owen's notes
    expect(logged("policy.decision.deferred").at(-1)!.target).not.toContain("timeout");
    as("owner"); expect(await returnToDraft(id, "Please add the timeout", r.hash)).toBe(true);
    const id2 = await inReview("Badge policy", "Wear your badge.");
    as("admin"); expect(await returnToDraft(id2, "Withdrawn to add a rule")).toBe(true); // the owner withdraws: nothing to read
  });
});
