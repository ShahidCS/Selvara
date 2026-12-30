import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { approvals, type Approval } from "@/lib/approvals";
import { actionableFor, decisionsFor } from "@/lib/approvalsWaiting";
import { policyApprovalsFor } from "@/lib/policyApprovals";
import { NOT_READ, STALE_READ } from "@/lib/policyReading";
import { POLICY_APPROVE_KIND, policyReviewExpired } from "@/lib/rulesWs";
import {
  approveVersion, changeApprover, createPolicy, emergencyPublish, findPolicy, lapseReviews, openForReview, publishVersion, rejectVersion, returnToDraft, savePolicy,
  setApprover, submitForReview, workVersion,
} from "@/features/policies/services/policies";

/* Owner decision 2026-12-06 (item 7) in the demonstration build: the same rules as the server (tests/unit/policy-approvals-queue.test.ts) on
   the in-browser records and the in-memory approvals engine (lib/approvals.ts). Submitting opens one request addressed to the named approver
   with the queue's standard expiry; the approver decides it from My Work on the version served to them; withdraw, re-submit, changes
   requested, rejection, a renamed approver and an emergency change close the open request with a reason; a request that runs out returns the
   version to draft; a version in review without a request is still decided on its record. Synthetic personas and policies only. */
const as = (role: string) => appStore.set({ role });
const FAKE = "f".repeat(64); const H = 3600_000;
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
afterEach(() => as("admin"));
/** The policy approval requests of a policy (the engine's store is shared by the file: each test uses its own policy). */
const reqsOf = (id: string) => approvals.get().list.filter((a) => a.kind === POLICY_APPROVE_KIND && a.subject === id).slice().reverse();
const openOf = (id: string) => reqsOf(id).filter((a) => a.status === "Pending");
const work = (id: string) => workVersion(findPolicy(id)!)!;
const reason = "Reviewed against ISO A.5.10";
/** Jordan Avery (admin) drafts a policy and submits it to Owen Hart (owner). */
async function inReview(name: string, body = `${name}: the rule text.`, approver = "Owen Hart") {
  as("admin");
  const { id } = await createPolicy({ name, body, cycle: 12 });
  await submitForReview(id, approver);
  return id;
}

describe("demonstration: policy approvals through the approvals queue", () => {
  it("submitting opens one request addressed to the named approver, with the queue's standard expiry", async () => {
    const id = await inReview("Queue demo submit");
    const rs = reqsOf(id); expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({ kind: "policy.approve", status: "Pending", requestedBy: "Jordan Avery", approverRoles: ["admin", "owner"], needs: 1, payload: { policyId: id, approver: "Owen Hart" } });
    expect(rs[0].forbid).toContain("Jordan Avery");
    expect(rs[0].expiresAt - rs[0].createdAt).toBe(24 * H);
    expect(work(id)).toMatchObject({ status: "In review", approver: "Owen Hart", requestId: rs[0].id });
    expect(logged("approval.policy.approve.requested").some((e) => e.target.includes(rs[0].id))).toBe(true);
  });

  it("the named approver decides it from My Work; nobody else sees it there; the version keeps the outcome", async () => {
    const id = await inReview("Queue demo decide"); const a = reqsOf(id)[0];
    as("owner");
    const item = actionableFor("owner").tasks.find((x) => x.id === `approval:${a.id}`);
    expect(item).toMatchObject({ kind: "policy-approve", path: `/ws/policies/${id}`, decision: true });
    expect(item!.due).toBe(new Date(a.expiresAt - 1).toISOString().slice(0, 10));
    expect(decisionsFor("owner").some((d) => d.id === a.id)).toBe(true);
    for (const role of ["admin", "admin2", "employee"]) { as(role); expect(policyApprovalsFor(role).some((x) => x.a.id === a.id), role).toBe(false); expect(actionableFor(role).tasks.some((x) => x.id === `approval:${a.id}`), role).toBe(false); }
    as("owner");
    const r = await openForReview(id); expect(r.actsAsApprover).toBe(true);
    expect((await approveVersion(id, { reason, hash: r.hash })).ver).toBe("1.0");
    expect(a).toMatchObject({ status: "Approved" }); expect(a.approvals.map((x) => x.by)).toEqual(["Owen Hart"]);
    expect(work(id)).toMatchObject({ status: "Approved", approvedBy: "Owen Hart", approvedHash: r.hash, requestId: a.id });
    expect(logged("approval.policy.approve.approved").some((e) => e.target.includes(a.id))).toBe(true);
    expect(actionableFor("owner").tasks.some((x) => x.id === `approval:${a.id}`)).toBe(false);
    expect((await publishVersion(id, r.hash)).ver).toBe("1.0");
  });

  it("the owner, another admin and staff are refused; a request that is not open refuses even the named approver", async () => {
    const id = await inReview("Queue demo refuse"); const a = reqsOf(id)[0];
    as("admin"); const mine = await openForReview(id); expect(mine.actsAsApprover).toBe(false); // Jordan: the owner and submitter
    await expect(approveVersion(id, { reason, hash: mine.hash })).rejects.toThrow(/Segregation of duties/);
    as("admin2"); const c = await openForReview(id); expect(c.actsAsApprover).toBe(false); // Casey Morgan
    await expect(approveVersion(id, { reason, hash: c.hash })).rejects.toThrow("Only the named approver (Owen Hart) can do this.");
    as("employee"); await expect(approveVersion(id, { reason, hash: FAKE })).rejects.toThrow();
    expect(a).toMatchObject({ status: "Pending", approvals: [] });
    as("owner"); const r = await openForReview(id);
    (a as Approval).status = "Rejected"; // closed elsewhere: the version still names it
    await expect(approveVersion(id, { reason, hash: r.hash })).rejects.toThrow("Request is rejected.");
    expect(work(id).status).toBe("In review");
  });

  it("deciding without the version served to the approver is refused, and nothing is written to the request", async () => {
    const id = await inReview("Queue demo unread"); const a = reqsOf(id)[0];
    as("owner");
    await expect(approveVersion(id, { reason })).rejects.toThrow(NOT_READ);
    await expect(approveVersion(id, { reason, hash: FAKE })).rejects.toThrow(STALE_READ);
    await expect(rejectVersion(id, { reason: "Scope is missing here", hash: FAKE })).rejects.toThrow(STALE_READ);
    expect(a).toMatchObject({ status: "Pending", approvals: [] }); expect(work(id).status).toBe("In review");
  });

  it("a request that runs out expires; the version returns to draft with an audit entry, and a decision is refused with the reason", async () => {
    const id = await inReview("Queue demo expiry"); const a = reqsOf(id)[0];
    as("owner"); const r = await openForReview(id);
    a.expiresAt = Date.now() - 1; // the queue's 24 hours have passed
    expect(actionableFor("owner").tasks.some((x) => x.id === `approval:${a.id}`)).toBe(false);
    await expect(approveVersion(id, { reason, hash: r.hash })).rejects.toThrow(policyReviewExpired());
    expect(a.status).toBe("Expired"); expect(work(id).status).toBe("Draft"); expect(work(id).requestId).toBeUndefined(); expect(work(id).approver).toBeUndefined();
    expect(findPolicy(id)!.changeLog.at(-1)).toMatchObject({ by: "Deadline passed", action: "Review request expired" });
    expect(logged("policy.review.expired").filter((e) => e.target.startsWith(id)).map((e) => e.actor)).toEqual(["System"]);
    expect(logged("approval.policy.approve.expired").some((e) => e.target.includes(a.id))).toBe(true);
    expect(lapseReviews().has(id)).toBe(false); // once
    await expect(approveVersion(id, { reason, hash: r.hash })).rejects.toThrow(); // a draft: nothing to approve
    // the owner submits it again: a new request
    as("admin"); await submitForReview(id, "Owen Hart"); expect(openOf(id)).toHaveLength(1); expect(openOf(id)[0].id).not.toBe(a.id);
  });

  it("the screen's sweep (lapseReviews) returns a version whose request ran out to draft", async () => {
    const id = await inReview("Queue demo sweep"); const a = reqsOf(id)[0];
    expect(lapseReviews().has(id)).toBe(false);
    a.expiresAt = Date.now() - 1;
    expect(lapseReviews().has(id)).toBe(true); expect(work(id).status).toBe("Draft");
  });

  it("withdraw, re-submit after a content change, changes requested and rejection close the open request with a reason: one open request per version", async () => {
    const id = await inReview("Queue demo cycle", "Use company systems for work."); const r1 = reqsOf(id)[0];
    as("admin"); expect(await returnToDraft(id, "Withdrawn to add a rule")).toBe(true);
    expect(r1).toMatchObject({ status: "Withdrawn", decidedReason: "Withdrawn from review by the policy owner: Withdrawn to add a rule" });
    expect(work(id).requestId).toBeUndefined(); expect(openOf(id)).toEqual([]);
    await savePolicy(id, { name: "Queue demo cycle", body: "Use company systems for work. No personal cloud storage.", cycle: 12, note: "Add the cloud storage rule" });
    await submitForReview(id, "Owen Hart"); const r2 = openOf(id)[0]; expect(openOf(id)).toHaveLength(1); expect(r2.id).not.toBe(r1.id);
    as("owner"); let r = await openForReview(id);
    expect(await returnToDraft(id, "Name the storage services", r.hash)).toBe(true);
    expect(r2).toMatchObject({ status: "Rejected", decidedReason: "Changes requested: Name the storage services" });
    expect(work(id).status).toBe("Draft"); expect(openOf(id)).toEqual([]);
    as("admin"); await submitForReview(id, "Owen Hart"); const r3 = openOf(id)[0];
    as("owner"); r = await openForReview(id);
    expect(await rejectVersion(id, { reason: "Out of scope for this year", hash: r.hash })).toBe(true);
    expect(r3).toMatchObject({ status: "Rejected", decidedReason: "Out of scope for this year" }); expect(openOf(id)).toEqual([]);
    expect(reqsOf(id)).toHaveLength(3);
  });

  it("renaming the approver moves the request; GAP-020 on an approved version keeps the decided request and opens none", async () => {
    const id = await inReview("Queue demo rename"); const r1 = reqsOf(id)[0];
    as("admin"); expect(await setApprover(id, "Casey Morgan")).toBe(true);
    expect(r1).toMatchObject({ status: "Withdrawn", decidedReason: "Superseded: the approver is now Casey Morgan (was Owen Hart)" });
    const r2 = openOf(id)[0]; expect(openOf(id)).toHaveLength(1); expect(r2.payload).toMatchObject({ approver: "Casey Morgan" });
    as("owner"); expect(actionableFor("owner").tasks.some((x) => x.id === `approval:${r2.id}`)).toBe(false);
    as("admin2"); expect(actionableFor("admin2").tasks.some((x) => x.id === `approval:${r2.id}`)).toBe(true);
    const c = await openForReview(id); await approveVersion(id, { reason, hash: c.hash });
    expect(r2.status).toBe("Approved");
    as("admin"); expect(await changeApprover(id, "Owen Hart", "Casey is on extended leave")).toBeTruthy();
    expect(reqsOf(id)).toHaveLength(2); expect(r2.status).toBe("Approved"); expect(openOf(id)).toEqual([]);
    expect(work(id)).toMatchObject({ status: "Approved", approvedBy: "Casey Morgan", approver: "Owen Hart" });
  });

  it("the emergency path is unchanged: its own request; the in-review version's open request is closed as superseded", async () => {
    const id = await inReview("Queue demo emergency"); const r1 = reqsOf(id)[0];
    as("admin"); const { exId } = await emergencyPublish(id, "Active ransomware incident, contain now");
    expect(r1).toMatchObject({ status: "Withdrawn", decidedReason: `Superseded: published as emergency change ${exId}` });
    expect(openOf(id)).toEqual([]); expect(reqsOf(id)).toHaveLength(1);
    expect(approvals.get().list.filter((a) => a.kind === "policy.emergency" && a.subject === id && a.status === "Pending")).toHaveLength(1);
  });
});

describe("demonstration: a version in review from before the change (no approval request)", () => {
  async function legacy(name: string) {
    const id = await inReview(name); const w = work(id); const rid = w.requestId!; delete w.requestId;
    approvals.set((s) => ({ list: s.list.filter((a) => a.id !== rid) }));
    return id;
  }
  it("is decided on its record with the policy rules, never expires and is not made a request", async () => {
    const id = await legacy("Queue demo legacy");
    expect(lapseReviews().has(id)).toBe(false);
    as("admin2"); const c = await openForReview(id);
    await expect(approveVersion(id, { reason, hash: c.hash })).rejects.toThrow("Only the named approver (Owen Hart) can do this.");
    as("owner"); await expect(approveVersion(id, { reason })).rejects.toThrow(NOT_READ);
    const r = await openForReview(id); expect(r.actsAsApprover).toBe(true);
    expect((await approveVersion(id, { reason, hash: r.hash })).ver).toBe("1.0");
    expect(work(id)).toMatchObject({ status: "Approved", approvedBy: "Owen Hart" }); expect(work(id).requestId).toBeUndefined();
    expect(reqsOf(id)).toEqual([]);
  });
  it("gets its first request when the owner names the approver again", async () => {
    const id = await legacy("Queue demo legacy rename");
    as("admin"); await setApprover(id, "Owen Hart");
    expect(openOf(id)).toHaveLength(1); expect(work(id).requestId).toBe(openOf(id)[0].id);
  });
});
