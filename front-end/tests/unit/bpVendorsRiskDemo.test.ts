import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { ROLES } from "@/lib/rbac";
import { WS_AUDIT } from "@/lib/audit";
import { approvals, getApproval } from "@/lib/approvals";
import { decideApproval } from "@/lib/approvalKit";
import { addCert, addFinding, changeTier, createVendor, reassess, reopenGate, requestWaiver, sendQuestionnaire, setGate } from "@/features/vendors/services/vendors";
import { vendorRules } from "@/services/vendorSettings";
import { editRisk } from "@/features/risk/services/risks";

/* The in-browser demonstration follows the server's rules for BP-023, BP-024, BP-026 and BP-027 (tests/unit/bpVendorsRisk.test.ts).
   Personas from data/roles.json; synthetic data only. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const RISKS = clone(DATA.risks); const VENDORS = clone(DATA.vendors);
const as = (role: string) => appStore.set({ role });
const reset = () => { DATA.risks = clone(RISKS); DATA.vendors = clone(VENDORS); approvals.set({ list: [] }); as("admin"); };
beforeEach(reset); afterEach(reset);
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const add = async (name: string, tier = "High") => { as("admin"); const r: any = await createVendor({ name, cat: "Cloud", tier, data: false } as any); expect(r.ok).toBe(true); return DATA.vendors.find((v: any) => v.name === name) as any; };
const A = { score: "80", outcome: "Approved, continue", by: "" };

describe("vendors in the demonstration", () => {
  it("a Critical gate request is refused when suspended people leave too few who could approve it", async () => {
    const v = await add("Test Ledger", "Critical"); const people = clone(DATA.people); as("owner");
    try {
      for (const name of ROLES.filter((r) => /^(admin|owner)/.test(r.id) && r.tenant).map((r) => r.person)) DATA.people.push({ name, suspended: { at: 1, reason: "Checked" } } as any);
      expect(await setGate(v.id, "Approved")).toMatchObject({ ok: false, msg: expect.stringMatching(/^(Nobody could approve this|This needs approval from)/) }); expect(approvals.get().list).toEqual([]);
    } finally { DATA.people = people; }
    expect(await setGate(v.id, "Approved")).toMatchObject({ ok: true, pending: true });
  });
  it("BP-023: a block needs a reason, a blocked gate is not approved, and reopening needs a reason and keeps the history", async () => {
    const v = await add("Test Ledger"); as("admin2");
    expect(await setGate(v.id, "Blocked", "short")).toEqual({ ok: false, msg: "Give a reason of at least 10 characters for blocking." });
    expect(await reopenGate(v.id, "A long enough reason")).toEqual({ ok: false, msg: "Only a blocked onboarding gate can be reopened." });
    await addFinding(v.id, { title: "No pen test", sev: "High" }); expect(await setGate(v.id, "Blocked", "Failed the screening")).toMatchObject({ ok: true });
    expect(await setGate(v.id, "Approved")).toEqual({ ok: false, msg: "The onboarding gate is blocked. Reopen the gate with a reason before it can be approved." });
    expect(await reopenGate(v.id, "short")).toMatchObject({ ok: false });
    as("analyst"); await expect(reopenGate(v.id, "The screening was a false match")).rejects.toThrow();
    as("admin2"); const n = logged("vendor.gate.reopened").length;
    expect(await reopenGate(v.id, "The screening was a false match")).toMatchObject({ ok: true });
    expect(v).toMatchObject({ gate: "Pending", status: "In review" }); expect(v.findings).toHaveLength(1); expect(logged("vendor.gate.reopened")).toHaveLength(n + 1);
    expect(await setGate(v.id, "Approved")).toMatchObject({ ok: true }); expect(v.gate).toBe("Approved");
  });
  it("BP-023: a block withdraws a pending Critical approval", async () => {
    const v = await add("Test Core", "Critical"); as("admin2"); await setGate(v.id, "Approved"); const ap = v.gatePending;
    as("owner"); await setGate(v.id, "Blocked", "Failed the screening");
    expect(getApproval(ap)?.status).toBe("Withdrawn"); expect(v.gatePending).toBeUndefined();
  });
  it("BP-026 and BP-027: an analyst's assessment leaves the vendor In review until the gate is approved, by someone who did not assess", async () => {
    const v = await add("Test Assess"); as("analyst");
    expect(await sendQuestionnaire(v.id)).toMatchObject({ ok: true }); expect(await addFinding(v.id, { title: "No pen test", sev: "High" })).toMatchObject({ ok: true });
    expect(await reassess(v.id, A)).toMatchObject({ ok: true, status: "In review" });
    for (const f of [() => setGate(v.id, "Approved"), () => setGate(v.id, "Blocked", "Failed the screening"), () => addCert(v.id, { type: "ISO 27001", expires: "2027-12-01" }), () => changeTier(v.id, "Low"),
      () => requestWaiver(v.id, { type: "ISO 27001", reason: "A long enough reason", expires: "2027-12-01", approver: "Casey Morgan" } as any)]) await expect((async () => f())()).rejects.toThrow(/Not permitted/);
    as("owner"); await reassess(v.id, A); await expect(setGate(v.id, "Approved")).rejects.toThrow(/you recorded an assessment of this vendor/);
    as("admin2"); await setGate(v.id, "Approved"); expect(v).toMatchObject({ gate: "Approved", status: "Active" });
  });
  it("BP-027: on a Critical vendor an assessor cannot approve, and whoever started the approval cannot assess", async () => {
    const v = await add("Test Critical", "Critical"); as("owner"); await reassess(v.id, A); const rules = vendorRules.get();
    as("admin2"); expect(await setGate(v.id, "Approved")).toEqual({ ok: false, msg: "This needs approval from 2 other people, and only 1 active person could approve it now. Resume or invite an admin or owner first, or ask for fewer approvers." });
    vendorRules.set({ criticalPeople: 2 }); await setGate(v.id, "Approved"); const ap = v.gatePending; vendorRules.set(rules);
    await expect(reassess(v.id, A)).rejects.toThrow(/you are approving this vendor's onboarding gate/);
    as("owner"); await expect((async () => decideApproval(ap, "approve", "Checked the documents"))()).rejects.toThrow();
    expect(v.gate).toBe("Pending");
  });
  it("BP-027: an assessment recorded while the approval is open takes the assessor off it before any vote", async () => {
    const v = await add("Test Order", "Critical"); as("admin2"); await setGate(v.id, "Approved"); const ap = v.gatePending;
    as("owner"); const n = logged("approval.vendor.gate.excluded").length; expect(await reassess(v.id, A)).toMatchObject({ ok: true }); await reassess(v.id, A);
    expect(logged("approval.vendor.gate.excluded")).toHaveLength(n + 1);
    await expect((async () => decideApproval(ap, "approve", "Checked the documents"))()).rejects.toThrow(/Segregation of duties/);
    expect(getApproval(ap)).toMatchObject({ status: "Pending", approvals: [] });
  });
  it("other roles assess nothing", async () => {
    const v = await add("Test Member"); as("employee"); await expect(reassess(v.id, A)).rejects.toThrow(); await expect(addFinding(v.id, { title: "x", sev: "Low" })).rejects.toThrow();
  });
});

describe("BP-024: editing a risk in the demonstration", () => {
  const put = (over: object) => { const r: any = { id: "RK-T1", title: "Test risk", desc: "First text", cat: "Technology", treat: "Mitigate", status: "Open", review: "Draft", owner: "A. Rivera", lastEditedBy: "A. Rivera", l: 2, i: 2, rl: 1, ri: 1, cl: 1, ci: 1, actions: [], linked: [], log: [], ...over }; DATA.risks.push(r); return r; };
  const F = { title: "Test risk", desc: "Second text", cat: "Operational", treat: "Transfer" };
  it("changes the content, returns an approved risk to Draft and logs the values before and after", async () => {
    const r = put({ review: "Approved", approvedBy: "Casey Morgan" }); as("analyst");
    expect(await editRisk("RK-T1", F)).toEqual({ ok: true, changed: ["desc", "cat", "treat"], reviewReset: true });
    expect(r).toMatchObject({ ...F, review: "Draft" });
    const line = logged("risk.edited").find((e) => e.target.startsWith("RK-T1"))!.target;
    expect(line).toContain("description: First text → Second text"); expect(line).toContain("treatment: Mitigate → Transfer");
  });
  it("is refused while the review or an acceptance is pending, for Accept, with nothing changed and for a role that does not edit risks", async () => {
    const r = put({ review: "Submitted" }); as("analyst");
    expect(await editRisk("RK-T1", F)).toEqual({ ok: false, msg: "The risk is awaiting approval. Decide the review first." });
    r.review = "Draft"; r.pendingAcceptance = { score: 1 }; expect(await editRisk("RK-T1", F)).toMatchObject({ ok: false, msg: expect.stringMatching(/awaiting a decision/) });
    delete r.pendingAcceptance; expect(await editRisk("RK-T1", { ...F, treat: "Accept" })).toMatchObject({ ok: false, msg: expect.stringMatching(/acceptance workflow/) });
    expect(await editRisk("RK-T1", { title: r.title, desc: r.desc, cat: r.cat, treat: r.treat })).toEqual({ ok: false, msg: "Nothing was changed." });
    r.treat = "Accept"; expect(await editRisk("RK-T1", F)).toMatchObject({ ok: false, msg: expect.stringMatching(/only when the accepted risk is reopened/) });
    r.treat = "Mitigate"; as("employee"); expect(await editRisk("RK-T1", F)).toMatchObject({ ok: false }); expect(r.desc).toBe("First text");
  });
});
