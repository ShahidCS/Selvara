import { beforeEach, describe, expect, it } from "vitest";
import type { Account } from "@/server/billing";
import type { PTx } from "@/server/platstore";
import { planChoice } from "@/lib/billingText";
import { body, world, type Who, type World } from "./identityHarness";

/* Keeping the current plan while a change waits for the next period: the usual plan request, which the Selvara team accepts or declines.
   Accepting it cancels the change. Synthetic people and companies only. */
let x: World; let blair: Who; let ravi: Who; let acc: () => Promise<Account>;
beforeEach(async () => {
  x = world(); ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]);
  blair = await x.member("blair@northwind.example", "Blair Lane", [x.NORTH, "billing"]);
  const tx = <T,>(work: (t: PTx) => Promise<T>) => x.d.pstore!.tx({ id: null, name: "test", ip: "test" }, x.w.clock, work); acc = () => tx(async (t) => (await t.get<Account>("billing-account", x.NORTH))!.data);
  const seed: Account = { tenantId: x.NORTH, ref: "northwind", company: "Northwind Test", plan: "Professional", cycle: "Monthly", currency: "USD", country: "GB", contact: { name: "Blair Lane", email: blair.email }, address: "123 Test Street", method: "Bank transfer",
    status: "Active", nextPeriod: "2027-02-01", pendingPlan: { plan: "Starter", requestedBy: "Blair Lane", at: x.w.clock, source: "PR-0" }, createdBy: "Ravi Shah", at: x.w.clock };
  await tx((t) => t.insert("billing-account", x.NORTH, x.NORTH, seed));
});
const ask = (plan: string) => x.call("POST", "ws/billing/plan-request", { plan }, blair.cookie);
const decide = async (id: string, d: "accept" | "decline") => expect((await x.call("POST", `admin/billing/plan-requests/${id}/${d}`, { reason: "Agreed with the account team" }, ravi.cookie)).status).toBe(200);

describe("keeping the current plan while a change is pending", () => {
  it("is asked for as a plan request; accepting it cancels the pending change and says so", async () => {
    const r = await ask("Professional"); expect(r.status).toBe(200);
    expect(x.log("billing.plan_change.requested").map((e) => e.target)).toEqual([expect.stringMatching(/^Keep Professional; cancels the change to Starter \(PR-/)]);
    expect(x.told(ravi.id, /Northwind Test asks to keep the Professional plan\./)).toHaveLength(1);
    await decide(body<{ id: string }>(r).id, "accept"); expect(await acc()).toMatchObject({ plan: "Professional" }); expect((await acc()).pendingPlan).toBeUndefined();
    expect([...new Set(x.log("billing.plan_change.accepted").map((e) => e.target))]).toEqual(["northwind: keeps Professional, the change to Starter is cancelled; Agreed with the account team"]);
    expect(x.told(blair.id, /^Selvara accepted that you keep the Professional plan\. The change to Starter is cancelled\./)).toHaveLength(1);
    expect(x.outbox.filter((m) => m.to === blair.email && /plan request was accepted/.test(m.subject))[0].text).toMatch(/you keep the Professional plan/);
    expect((await ask("Professional")).status).toBe(400); // nothing is pending any more
  });
  it("leaves the pending change when it is declined", async () => {
    await decide(body<{ id: string }>(await ask("Professional")).id, "decline"); expect((await acc()).pendingPlan).toMatchObject({ plan: "Starter" });
    expect(x.told(blair.id, /^Selvara declined keeping the Professional plan\. The change to Starter still applies from the next billing period\./)).toHaveLength(1);
  });
  it("declining another plan says that the pending change still applies", async () => {
    await decide(body<{ id: string }>(await ask("Enterprise")).id, "decline"); expect(x.told(blair.id, /^Selvara declined the change to the Enterprise plan\. The change to Starter still applies from the next billing period\./)).toHaveLength(1);
  });
  it("refuses the plan that is already coming", async () => {
    const r = await ask("Starter"); expect(r.status).toBe(400); expect(body<{ error: string }>(r).error).toBe("You change to that plan from your next period already.");
  });
  it("the form offers the current plan only while a change is pending, and marks the one that is coming", () => {
    expect(planChoice("Professional", "Professional", null)).toEqual({ mark: "current", why: "That is already your plan" }); expect(planChoice("Starter", "Professional", null)).toEqual({ mark: "", why: undefined });
    expect(planChoice("Professional", "Professional", "Starter")).toEqual({ mark: "current; choose it to keep it", why: undefined }); expect(planChoice("Starter", "Professional", "Starter")).toEqual({ mark: "from your next period", why: "You change to that plan from your next period already" });
  });
});
