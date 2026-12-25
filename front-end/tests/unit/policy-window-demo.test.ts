import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import {
  POLICY_APPROVE_KIND, POLICY_WINDOW_ADMIN_ONLY, POLICY_WINDOW_BAD, POLICY_WINDOW_KIND, POLICY_WINDOW_WAITING, policyReviewExpired, policyWindowText, requestWindowH,
} from "@/lib/rulesWs";
import {
  POLICY_STATUSES, POLICY_STATUS_CHIP, isPolicyInForce, policyBaseStatus, policyStatusOf, readPolicyStatus, reviewDayMs, reviewStateOf, workStatusOf,
} from "@/lib/policyStatus";
import { policyStateOf } from "@/lib/exportDatasets";
import { decidePolicyWindowRequest, demoPolicyWindowH, getPolicyWindow, resetPolicyWindowDemo, setPolicyWindow } from "@/services/policyWindow";
import { approveVersion, createPolicy, findPolicy, openForReview, polInit, policyState, publishVersion, submitForReview, workVersion } from "@/features/policies/services/policies";
import "./demoConfirm";

/* Owner decisions A and F (2026-12-06, evening) in the demonstration build: the same rules and messages as the server
   (tests/unit/policy-window.test.ts) on the in-browser records and approvals engine. Synthetic personas and policies only. */
const as = (role: string) => appStore.set({ role });
const H = 3600_000;
/** lib/approvals.ts reads the clock twice (createdAt, then expiresAt), so the span can be a millisecond or two over the window. */
const expectSpan = (r: { createdAt: number; expiresAt: number }, hours: number) => { const d = r.expiresAt - r.createdAt - hours * H; expect(d >= 0 && d < 50, `${d} ms off ${hours} h`).toBe(true); };
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const winReqs = () => approvals.get().list.filter((a) => a.kind === POLICY_WINDOW_KIND);
const reqOf = (id: string) => approvals.get().list.filter((a) => a.kind === POLICY_APPROVE_KIND && a.subject === id)[0];
const reason = "Approvers travel for audits";
beforeEach(() => { resetPolicyWindowDemo(); as("admin"); });
afterEach(() => { resetPolicyWindowDemo(); as("admin"); });
/** Jordan Avery (admin) asks for a longer window and Casey Morgan (admin2) approves it. */
async function lengthen(hours: number) {
  as("admin"); const r = await setPolicyWindow(hours, reason); expect(r.pending).toBeTruthy();
  as("admin2"); await decidePolicyWindowRequest(r.pending!, "approve", "Agreed with the team"); as("admin");
}
async function inReview(name: string) {
  as("admin"); const { id } = await createPolicy({ name, body: `${name}: the rule text.`, cycle: 12 }); await submitForReview(id, "Owen Hart"); return id;
}

describe("demonstration: the policy approval window (owner decision A)", () => {
  it("defaults to 24 hours with the offered choices", async () => {
    expect(await getPolicyWindow()).toEqual({ hours: 24, defaultHours: 24, min: 24, max: 336, choices: [24, 48, 72, 168, 336], requests: [] });
    expect([24, 48, 72, 168, 336].map(policyWindowText)).toEqual(["24 hours", "48 hours", "72 hours", "7 days", "14 days"]);
  });

  it("only a company admin changes it; whole hours from 24 to 336; not the value it already has", async () => {
    for (const role of ["owner", "employee", "auditor"]) { as(role); await expect(setPolicyWindow(48, reason)).rejects.toThrow(POLICY_WINDOW_ADMIN_ONLY); }
    as("admin");
    for (const bad of [0, 23, 337, 30.5, -24, Number.NaN]) await expect(setPolicyWindow(bad, reason)).rejects.toThrow(POLICY_WINDOW_BAD);
    await expect(setPolicyWindow(24)).rejects.toThrow("The policy approval window is already 24 hours.");
    expect(demoPolicyWindowH()).toBe(24); expect(winReqs()).toEqual([]);
  });

  it("a longer window waits for a second, different company admin; one at a time; never the requester", async () => {
    await expect(setPolicyWindow(168)).rejects.toThrow("Give a reason of at least 10 characters.");
    const r = await setPolicyWindow(168, reason); expect(r).toEqual({ hours: 24, pending: expect.any(String) });
    expect(demoPolicyWindowH()).toBe(24);
    const a = winReqs()[0];
    expect(a).toMatchObject({ id: r.pending, status: "Pending", requestedBy: "Jordan Avery", needs: 1, approverRoles: ["admin"], title: "Lengthen the policy approval window: 24 hours → 7 days",
      payload: { hours: 168, from: 24, reason } });
    expectSpan(a, 72);
    expect(logged("approval.policy.window.lengthen.requested").some((e) => e.target.includes(a.id))).toBe(true);
    expect((await getPolicyWindow()).requests).toEqual([expect.objectContaining({ id: a.id, mine: true, block: "You asked for this: another company admin decides." })]);
    await expect(setPolicyWindow(336, "Approvers travel even more")).rejects.toThrow(POLICY_WINDOW_WAITING);
    await expect(decidePolicyWindowRequest(a.id, "approve", "Approving my own request")).rejects.toThrow(/Segregation of duties|your own/);
    as("owner"); await expect(decidePolicyWindowRequest(a.id, "approve", "Not a company admin here")).rejects.toThrow();
    expect(demoPolicyWindowH()).toBe(24); expect(logged("policy.settings.window.changed").filter((e) => e.target.includes(a.id))).toEqual([]);
    as("admin2");
    expect((await getPolicyWindow()).requests).toEqual([expect.objectContaining({ id: a.id, mine: false, block: null })]);
    await expect(setPolicyWindow(336, "Approvers travel even more")).rejects.toThrow(POLICY_WINDOW_WAITING);
    await decidePolicyWindowRequest(a.id, "approve", "Agreed with the team");
    expect(demoPolicyWindowH()).toBe(168); expect(a.status).toBe("Approved");
    const ch = logged("policy.settings.window.changed").at(-1)!;
    expect(ch.cat).toBe("Policy"); expect(ch.actor).toBe("Casey Morgan");
    expect(ch.target).toMatch(/^Policy approval window: 24 hours → 7 days \(for requests opened from now on\); requested by Jordan Avery, approved by Casey Morgan/);
  });

  it("rejection and withdrawal change nothing and are audited", async () => {
    const a = (await setPolicyWindow(72, reason)).pending!;
    as("admin2"); await decidePolicyWindowRequest(a, "reject", "Twenty four hours is enough");
    expect(logged("approval.policy.window.lengthen.rejected").some((e) => e.target.includes(a))).toBe(true);
    as("admin"); const b = (await setPolicyWindow(72, reason)).pending!;
    as("admin2"); await expect(decidePolicyWindowRequest(b, "withdraw")).rejects.toThrow();
    as("admin"); await decidePolicyWindowRequest(b, "withdraw");
    expect(logged("approval.policy.window.lengthen.withdrawn").some((e) => e.target.includes(b))).toBe(true);
    expect(demoPolicyWindowH()).toBe(24);
  });

  it("a shorter window applies at once and is audited", async () => {
    await lengthen(168);
    as("admin2"); expect(await setPolicyWindow(48)).toEqual({ hours: 48, pending: null });
    expect(demoPolicyWindowH()).toBe(48); expect(winReqs()).toHaveLength(1);
    expect(logged("policy.settings.window.changed").at(-1)!.target).toBe("Policy approval window: 7 days → 48 hours (for requests opened from now on) by Casey Morgan");
  });

  it("an open request keeps its expiry, a new one uses the new window, and a lapse names the request's own window", async () => {
    const a = await inReview("Window demo before");
    await lengthen(72);
    const b = await inReview("Window demo after");
    expectSpan(reqOf(a), 24); expect(requestWindowH(reqOf(a))).toBe(24);
    expectSpan(reqOf(b), 72); expect(requestWindowH(reqOf(b))).toBe(72);
    await setPolicyWindow(24); expectSpan(reqOf(b), 72);
    as("owner"); const r = await openForReview(b);
    reqOf(b).expiresAt = Date.now() - 1; // its 72 hours have passed
    await expect(approveVersion(b, { reason: "Reviewed against ISO A.5.10", hash: r.hash })).rejects.toThrow(policyReviewExpired(72));
    expect(workVersion(findPolicy(b)!)!.status).toBe("Draft");
    expect(findPolicy(b)!.changeLog.at(-1)!.reason).toMatch(/^Owen Hart did not decide it within 72 hours; returned to draft/);
  });
});

describe("demonstration: policy status names (owner decision F)", () => {
  const NOW = Date.UTC(2026, 11, 7, 12); // 7 Dec 2026
  const flat = (status: string, review: string) => ({ id: "P-T", name: "Test", status, ver: "1.0", owner: "John Doe", review });

  it("each status has its own icon and a label, in lifecycle order", () => {
    expect(POLICY_STATUSES).toEqual(["Draft", "In review", "Awaiting approval", "Approved", "Review due", "Overdue"]);
    expect(new Set(POLICY_STATUSES.map((s) => POLICY_STATUS_CHIP[s].icon)).size).toBe(6);
  });

  it("a stored Active reads as Approved; unknown reads as Draft", () => {
    expect(readPolicyStatus("Active")).toBe("Approved"); expect(readPolicyStatus("Approved")).toBe("Approved");
    expect(readPolicyStatus("Awaiting approval")).toBe("Awaiting approval"); expect(readPolicyStatus("In review")).toBe("In review");
    expect(readPolicyStatus("Retired")).toBe("Draft"); expect(readPolicyStatus(undefined)).toBe("Draft");
    const p = flat("Active", "15 Mar 2027"); polInit(p);
    expect(p.status).toBe("Approved"); expect(isPolicyInForce(p)).toBe(true); expect(policyStatusOf(p, NOW)).toBe("Approved");
  });

  it("Review due and Overdue are derived from the review date for a policy in force, never stored", () => {
    expect(reviewDayMs("01 Feb 2027")).toBe(Date.UTC(2027, 1, 1)); expect(reviewDayMs("2027-02-01")).toBe(Date.UTC(2027, 1, 1)); expect(reviewDayMs("Not started")).toBeNull();
    expect(reviewStateOf("06 Jan 2027", NOW)).toBe("Review due"); // 30 days ahead
    expect(reviewStateOf("07 Jan 2027", NOW)).toBeNull(); // 31 days ahead
    expect(reviewStateOf("07 Dec 2026", NOW)).toBe("Review due"); // today
    expect(reviewStateOf("06 Dec 2026", NOW)).toBe("Overdue");
    const due = flat("Approved", "20 Dec 2026"); polInit(due); expect(policyStatusOf(due, NOW)).toBe("Review due"); expect(due.status).toBe("Approved");
    const late = flat("Active", "01 Nov 2026"); polInit(late); expect(policyStatusOf(late, NOW)).toBe("Overdue"); expect(late.status).toBe("Approved");
    // not in force: the review date does not apply
    expect(policyStatusOf(flat("Draft", "01 Nov 2026"), NOW)).toBe("Draft");
    // the export says what the register says
    expect(policyStateOf(due, NOW)).toBe("Review due"); expect(policyStateOf(late, NOW)).toBe("Overdue");
  });

  it("Awaiting approval while the working version waits in the queue; In review without a request; Approved once published", async () => {
    const id = await inReview("Status demo");
    const p = findPolicy(id)!;
    expect(policyBaseStatus(p)).toBe("Awaiting approval"); expect(policyState(p)).toBe("Awaiting approval"); expect(p.status).toBe("Awaiting approval");
    expect(workStatusOf(workVersion(p))).toBe("Awaiting approval");
    as("owner"); const r = await openForReview(id);
    await approveVersion(id, { reason: "Reviewed against ISO A.5.10", hash: r.hash });
    expect(policyBaseStatus(p)).toBe("Approved"); expect(isPolicyInForce(p)).toBe(false); // approved, not yet published
    await publishVersion(id, r.hash);
    expect(isPolicyInForce(p)).toBe(true); expect(p.status).toBe("Approved"); expect(["Approved", "Review due", "Overdue"]).toContain(policyState(p));
    // a version in review from before the approvals queue (no request) is In review
    const legacy = { versions: [{ ver: "0.1", status: "In review" }] };
    expect(policyBaseStatus(legacy)).toBe("In review"); expect(workStatusOf(legacy.versions[0])).toBe("In review");
  });

  it("filters and counts use the new names", () => {
    const rows = [flat("Active", "15 Mar 2027"), flat("Approved", "20 Dec 2026"), flat("Active", "01 Nov 2026"), flat("Draft", "Not started"), flat("Awaiting approval", "Pending approval"), flat("In review", "Pending approval")];
    const count = Object.fromEntries(POLICY_STATUSES.map((s) => [s, rows.filter((p) => policyStatusOf(p, NOW) === s).length]));
    expect(count).toEqual({ Draft: 1, "In review": 1, "Awaiting approval": 1, Approved: 1, "Review due": 1, Overdue: 1 });
    expect(rows.filter((p) => isPolicyInForce(p)).length).toBe(3); // the KPI "Approved": in force, due or overdue included
    expect(rows.some((p) => (policyStatusOf(p, NOW) as string) === "Active")).toBe(false);
  });
});
