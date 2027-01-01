import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { ACCESS_REQUESTS } from "@/lib/requests";
import { actionableFor } from "@/lib/approvalsWaiting";

/* PR 268 remaining item: the demonstration's My Work lists, from the records, what production lists (server/ws/insight.ts) with the same rule
   functions: a risk submitted for approval (riskDecideBlock), the owner's risk follow-ups, and access requests waiting for their first decision
   (accessDecideBlock). Synthetic people: Jordan Avery (Company Admin persona), Owen Hart (Control Owner), Sam Lee (Risk Analyst), Priya Nair
   (Member); "A. Rivera" and "B. Okafor" are none of them. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const START = { risks: clone(DATA.risks), reqs: clone(ACCESS_REQUESTS) };
const as = (role: string) => appStore.set({ role });
beforeEach(() => { DATA.risks = clone(START.risks); ACCESS_REQUESTS.length = 0; as("admin"); });
afterEach(() => { DATA.risks = clone(START.risks); ACCESS_REQUESTS.length = 0; ACCESS_REQUESTS.push(...clone(START.reqs)); as("admin"); });
const risk = (o: Record<string, unknown>) => { const r: any = { id: "RK-T9", title: "Test risk", status: "In review", review: "Submitted", owner: "A. Rivera", lastEditedBy: "A. Rivera", submittedBy: "A. Rivera", l: 2, i: 2, rl: 1, ri: 1, cl: 1, ci: 1, treat: "Mitigate", actions: [], linked: [], log: [], ...o }; DATA.risks.push(r); return r; };
const task = (role: string, id: string) => actionableFor(role).tasks.find((t) => t.id === id);

describe("a risk submitted for approval", () => {
  it("is a decision for a Company Admin who did not edit or submit it", () => {
    risk({});
    const t = task("admin", "risk-review:RK-T9");
    expect(t).toMatchObject({ kind: "risk-review", decision: true, path: "/ws/risk/RK-T9", title: "Approve risk RK-T9 Test risk", detail: "Risk review, submitted by A. Rivera" });
  });
  it("never for its submitter or last editor, nor for a role that does not approve risks, nor once closed", () => {
    risk({ submittedBy: "Jordan Avery" }); expect(task("admin", "risk-review:RK-T9")).toBeUndefined();
    DATA.risks = clone(START.risks); risk({ lastEditedBy: "Jordan Avery" }); expect(task("admin", "risk-review:RK-T9")).toBeUndefined();
    DATA.risks = clone(START.risks); risk({}); as("analyst"); expect(task("analyst", "risk-review:RK-T9")).toBeUndefined();
    as("admin"); DATA.risks = clone(START.risks); risk({ status: "Closed" }); expect(task("admin", "risk-review:RK-T9")).toBeUndefined();
  });
});

describe("the owner's risk follow-ups", () => {
  it("changes requested and an acceptance that ran out are tasks for the owner only", () => {
    risk({ id: "RK-T8", owner: "Sam Lee", review: "Changes requested", status: "Open" });
    risk({ id: "RK-T7", owner: "Sam Lee", review: "Approved", status: "Expired", acceptance: { until: "2026-01-31" } });
    as("analyst");
    expect(task("analyst", "risk-update:RK-T8")).toMatchObject({ kind: "risk-followup", decision: false, title: "Update risk RK-T8 Test risk" });
    expect(task("analyst", "risk-accept:RK-T7")).toMatchObject({ kind: "risk-followup", due: "2026-01-31", sev: "High" });
    as("admin");
    expect(task("admin", "risk-update:RK-T8")).toBeUndefined(); expect(task("admin", "risk-accept:RK-T7")).toBeUndefined();
  });
});

describe("an access request waiting for its first decision", () => {
  it("is a decision for an admin or owner who neither raised it nor benefits from it", () => {
    ACCESS_REQUESTS.push({ id: "AR-T1", user: "B. Okafor", requester: "A. Rivera", system: "Data warehouse", level: "Read", status: "Pending", stage: "" });
    expect(task("admin", "access:AR-T1")).toMatchObject({ kind: "access-request", decision: true, path: "/ws/access/requests", title: "Decide access: B. Okafor → Data warehouse", detail: "Access request AR-T1, requested by A. Rivera" });
    as("owner"); expect(task("owner", "access:AR-T1")).toBeTruthy();
  });
  it("not for its requester or beneficiary, not for other roles, and not at the second stage or once decided", () => {
    ACCESS_REQUESTS.push({ id: "AR-T2", user: "Owen Hart", requester: "A. Rivera", system: "CRM", level: "Admin", status: "Pending" });
    ACCESS_REQUESTS.push({ id: "AR-T3", user: "B. Okafor", requester: "Jordan Avery", system: "CRM", level: "Read", status: "Pending" });
    ACCESS_REQUESTS.push({ id: "AR-T4", user: "B. Okafor", requester: "A. Rivera", system: "CRM", level: "Admin", status: "Pending", stage: "second" });
    ACCESS_REQUESTS.push({ id: "AR-T5", user: "B. Okafor", requester: "A. Rivera", system: "CRM", level: "Read", status: "Approved" });
    as("owner"); expect(task("owner", "access:AR-T2")).toBeUndefined(); // Owen Hart is the beneficiary
    as("admin"); expect(task("admin", "access:AR-T3")).toBeUndefined(); // Jordan Avery raised it
    expect(task("admin", "access:AR-T4")).toBeUndefined(); expect(task("admin", "access:AR-T5")).toBeUndefined();
    as("employee"); expect(actionableFor("employee").tasks.some((t) => t.id.startsWith("access:"))).toBe(false);
  });
});
