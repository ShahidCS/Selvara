import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { approvals } from "@/lib/approvals";
import { decideApproval } from "@/lib/approvalKit";
import { demoNoticesFor } from "@/lib/demoNotices";
import { ACCESS_REQUESTS } from "@/lib/requests";
import { createRequest, decideRequest } from "@/services/access";
import { decideDelete, requestDelete, reviewEvidence } from "@/features/evidence/services/evidence";
import { decideException, exceptionsOf, requestException } from "@/features/controls/services/controls";
import { activityOf, stampsOf } from "@/services/activity";
import { approveVersion, createPolicy, openForReview, publishVersion, submitForReview } from "@/features/policies/services/policies";
import { requestWaiver, setGate, createVendor } from "@/features/vendors/services/vendors";

/* The demonstration tells whoever asked what was decided, by the server's rule (tests/unit/decisionNotices.test.ts). Synthetic personas: Jordan
   Avery and Casey Morgan (Company Admins), Owen Hart (Control Owner), Sam Lee (Risk Analyst), Priya Nair (Member). */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)); const START = clone({ ev: DATA.evidence, c: DATA.controls, v: DATA.vendors });
const as = (role: string) => appStore.set({ role });
const reset = () => { const s = clone(START); DATA.evidence = s.ev; DATA.controls = s.c; DATA.vendors = s.v; approvals.set({ list: [] }); as("admin"); };
beforeEach(reset); afterEach(reset);
const told = (who: string, re: RegExp) => demoNoticesFor(who).filter((x) => re.test(x.text)); const WHY = "It does not show the period under review";
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

describe("the outcome reaches whoever asked, in the demonstration", () => {
  it("rejected evidence and a rejected deletion", async () => {
    const e: any = { id: "EV-N1", name: "Quarter minutes", type: "Record", ver: 1, by: "Sam Lee", updated: day(0), collected: day(0), controls: ["GOV-1"], fresh: "Fresh", versions: [{ v: 1, at: day(0), by: "Sam Lee" }], review: { status: "Pending review" } }; DATA.evidence.push(e);
    await reviewEvidence("EV-N1", "Rejected", WHY); expect(told("Sam Lee", /rejected evidence EV-N1/)).toMatchObject([{ text: expect.stringContaining(WHY), path: "/ws/evidence/EV-N1" }]);
    await requestDelete("EV-N1", "Uploaded to the wrong record by mistake", "error"); as("admin2"); await decideDelete("EV-N1", "reject", "It supports an open audit"); expect(told("Jordan Avery", /Casey Morgan rejected "Delete evidence EV-N1/)).toHaveLength(1);
  });
  it("a control exception keeps who rejected it and why", async () => {
    const c: any = DATA.controls[0]; await requestException(c.id, { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day(30) }); const x = c.exceptions.at(-1);
    as("admin2"); await decideException(c.id, x.id, "reject", WHY); expect(x).toMatchObject({ decidedBy: "Casey Morgan", decidedReason: WHY }); expect(told("Jordan Avery", /rejected "Exception for/)).toMatchObject([{ path: `/ws/controls/${c.id}` }]);
  });
  it.each([["approve", "approved"], ["reject", "rejected"]] as const)("an external auditor reads the outcome of a control exception (%s), never who decided it or why", async (how, word) => {
    const c: any = DATA.controls[0]; await requestException(c.id, { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day(30) }); const x = c.exceptions.at(-1);
    as("admin2"); await decideException(c.id, x.id, how, WHY); expect(exceptionsOf(c).at(-1)).toMatchObject({ decidedBy: "Casey Morgan" }); expect(stampsOf("control", c, false)?.updatedBy).toBe("Casey Morgan");
    as("auditor"); expect(exceptionsOf(c).at(-1)).toMatchObject({ id: x.id, reason: "Vendor patch not yet released" }); expect(JSON.stringify(exceptionsOf(c))).not.toMatch(/Casey Morgan|period under review/);
    const seen = (await activityOf("control", c.id)).entries.filter((e) => e.detail.includes(x.id) && e.action !== "control.exception.requested"); expect(seen.map((e) => [e.action, e.actor])).toEqual([[`control.exception.${word}`, "The company"]]);
    expect(JSON.stringify(seen)).not.toMatch(/Casey Morgan|period under review/); expect(stampsOf("control", c, false)?.updatedBy).toBe("The company");
  });
  it("an access request, at both stages", async () => {
    as("employee"); const a = (await createRequest({ system: "reporting tool", level: "Read", user: "", reason: "Month-end close" })).id, b = (await createRequest({ system: "ledger", level: "Admin", user: "", reason: "Month-end close" })).id;
    as("owner"); await decideRequest(a, "Denied", WHY); await decideRequest(b, "Approved", "Needed for the close"); as("admin2"); await decideRequest(b, "Denied", "Their role does not need it");
    expect(ACCESS_REQUESTS.find((r) => r.id === b)).toMatchObject({ status: "Denied" }); for (const id of [a, b]) expect(told("Priya Nair", new RegExp(`request ${id} .*was denied`))).toMatchObject([{ path: "/ws/access/requests" }]);
    expect(told("Owen Hart", /Casey Morgan rejected "Second approval/)).toHaveLength(1);
  });
  it("a vendor waiver, and a vendor blocked while its approval waited", async () => {
    await createVendor({ name: "Example Vendor Ltd", cat: "Cloud", tier: "Critical", data: false } as any); const v: any = DATA.vendors.find((x: any) => x.name === "Example Vendor Ltd"); as("owner");
    await requestWaiver(v.id, { type: "SOC 2", reason: "Report due next month", expires: day(60) }); await setGate(v.id, "Approved"); as("admin2");
    decideApproval(approvals.get().list.find((x) => x.kind === "vendor.waiver")!.id, "reject", WHY); await setGate(v.id, "Blocked", "It lost its certification");
    expect(told("Owen Hart", /rejected "Waive SOC 2/)).toMatchObject([{ text: expect.stringContaining(WHY), path: `/ws/vendors/${v.id}` }]); expect(told("Owen Hart", /blocked vendor Example/)).toHaveLength(1);
  });
  it("a policy approved, then published", async () => {
    const { id } = await createPolicy({ name: "Synthetic laptop policy", body: "Laptops are encrypted and locked when nobody uses them.", cycle: 12 }); await submitForReview(id, "Owen Hart");
    as("owner"); const r = await openForReview(id); await approveVersion(id, { reason: "Read against the standard", hash: r.hash }); await publishVersion(id, r.hash);
    for (const w of ["approved", "published"]) expect(told("Jordan Avery", new RegExp(`Owen Hart ${w} policy ${id} `))).toMatchObject([{ path: `/ws/policies/${id}` }]);
  });
});
