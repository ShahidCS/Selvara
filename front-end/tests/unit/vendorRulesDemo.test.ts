import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals, getApproval } from "@/lib/approvals";
import { decideApproval } from "@/lib/approvalKit";
import { VENDOR_REQS } from "@/lib/requests";
import { VENDOR_Q, DEMO_VENDOR_Q_TIER } from "@/lib/trustData";
import { decideVendorRulesRequest, getVendorRules, resetVendorRules, setCriticalPeople, setVendorCadence, vendorRules } from "@/services/vendorSettings";
import { approveRequest, changeTier, createVendor, reassess, sendQuestionnaire, setGate } from "@/features/vendors/services/vendors";
import { VENDOR_TIERS, highTier, tierCadence, tierWindow } from "@/features/vendors/lib/vendors";
import { INVITE, QUESTIONS } from "@/features/vendorportal/lib/vendorSubmission";
import "./demoConfirm";

/* The demonstration build follows the same vendor rules as the server (owner decisions of 2026-12-06; tests/unit/vendorTiers.test.ts):
   four tiers, the company's reassessment cadence, the number of people a Critical onboarding takes (a lowering approved by the second
   company admin persona, never the requester) and the question set presets by tier. Personas from data/roles.json: Jordan Avery (admin),
   Casey Morgan (admin2), Owen Hart (owner), Taylor Reed (owner2), Priya Nair (employee). */
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const as = (role: string) => appStore.set({ role });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const vByName = (name: string) => DATA.vendors.find((x: any) => x.name === name) as any;
beforeEach(() => { resetVendorRules(); approvals.set({ list: [] }); as("admin"); });
afterEach(() => { resetVendorRules(); approvals.set({ list: [] }); as("admin"); });

describe("demonstration: tiers and cadence", () => {
  it("has the four tiers, the High chip weight and the default cadence", async () => {
    expect(VENDOR_TIERS).toEqual(["Critical", "High", "Medium", "Low"]);
    expect(["Critical", "High", "Medium", "Low"].map(highTier)).toEqual([true, true, false, false]);
    expect((await getVendorRules())).toMatchObject({ cadence: { Critical: 6, High: 12, Medium: 24, Low: 36 }, criticalPeople: 3, requests: [] });
    expect(tierCadence("High")).toBe("Reassessment every 12 months");
    expect(tierWindow("Low")).toBe("Due in 36 months");
    // no seeded vendor is left on a tier outside the four
    expect(DATA.vendors.every((v: { tier: string }) => VENDOR_TIERS.includes(v.tier))).toBe(true);
  });

  it("a company admin changes the cadence at once, recorded; refusals for other roles and bad values; new due dates use it", async () => {
    as("owner"); await expect(setVendorCadence({ Critical: 3, High: 12, Medium: 24, Low: 36 })).rejects.toThrow(/Only a company admin/);
    as("admin");
    await expect(setVendorCadence({ Critical: 0, High: 12, Medium: 24, Low: 36 })).rejects.toThrow();
    await expect(setVendorCadence({ Critical: 13, High: 12, Medium: 24, Low: 36 })).rejects.toThrow();
    await expect(setVendorCadence({ Critical: 6, High: 12, Medium: 24, Low: 36 })).rejects.toThrow(/Nothing changed/);
    const before = logged("vendor.settings.cadence.changed").length;
    expect(await setVendorCadence({ Critical: 3, High: 12, Medium: 18, Low: 36 })).toEqual({ cadence: { Critical: 3, High: 12, Medium: 18, Low: 36 } });
    expect(logged("vendor.settings.cadence.changed")).toHaveLength(before + 1);
    expect(logged("vendor.settings.cadence.changed").at(-1)!.target).toMatch(/Critical 6 → 3 months, Medium 24 → 18 months by Jordan Avery/);
    expect(vendorRules.get().cadence).toEqual({ Critical: 3, High: 12, Medium: 18, Low: 36 });
    expect(await createVendor({ name: "Demo Vault Ltd", cat: "Cloud", tier: "Critical", score: "70", data: false })).toMatchObject({ ok: true });
    expect(vByName("Demo Vault Ltd").due).toBe("Due in 3 months");
    await reassess(vByName("Demo Vault Ltd").id, { score: "80", outcome: "Approved", by: "" });
    expect(vByName("Demo Vault Ltd").due).toBe("Due in 3 months");
  });
});

describe("demonstration: how many people a Critical onboarding takes", () => {
  const request = (id: string, name: string) => VENDOR_REQS.push({ id, name, cat: "Payments", reason: "Payments ledger", requester: "Priya Nair", data: false, crit: "Critical", at: "01 Dec 2026" });

  it("default 3: the initiator and two other approvers; raising applies at once and is recorded", async () => {
    request("VR-T1", "Demo Ledger Ltd");
    const r = await approveRequest("VR-T1"); expect(r).toMatchObject({ ok: true, pending: true, people: 3 });
    const ap = getApproval(VENDOR_REQS.find((x) => x.id === "VR-T1").pendingApproval)!;
    expect(ap.needs).toBe(2);
    expect(() => decideApproval(ap.id, "approve", "Checked the contract")).toThrow(); // the initiator
    as("owner"); decideApproval(ap.id, "approve", "Checked the contract");
    expect(getApproval(ap.id)!.status).toBe("Pending");
    as("owner2"); decideApproval(ap.id, "approve", "Checked the contract");
    expect(getApproval(ap.id)!.status).toBe("Approved");
    expect(vByName("Demo Ledger Ltd")).toBeTruthy();
    // raising
    as("owner"); await expect(setCriticalPeople(4)).rejects.toThrow(/Only a company admin/);
    as("admin"); await expect(setCriticalPeople(6)).rejects.toThrow(/Choose 2 to 5 people/);
    expect(await setCriticalPeople(4)).toEqual({ criticalPeople: 4, pending: null });
    expect(logged("vendor.settings.critical_approvers.raised").at(-1)!.target).toMatch(/3 → 4 people \(the initiator and three other approvers\) by Jordan Avery/);
    expect(await createVendor({ name: "Demo Clearing Ltd", cat: "Payments", tier: "Critical", score: "70", data: false })).toMatchObject({ ok: true });
    as("admin2"); expect(await setGate(vByName("Demo Clearing Ltd").id, "Approved")).toEqual({ ok: false,
      msg: "This needs approval from 3 other people, and only 2 active people could approve it now. Resume or invite an admin or owner first, or ask for fewer approvers." }); // Jordan added it
    request("VR-T4", "Demo Custody Ltd"); expect(await approveRequest("VR-T4")).toMatchObject({ ok: true, pending: true, people: 4 });
    expect(getApproval(VENDOR_REQS.find((x) => x.id === "VR-T4").pendingApproval)!.needs).toBe(3);
  });

  it("lowering: a reason, a second company admin approves, never the requester; minimum 2; an open request keeps its count", async () => {
    request("VR-T2", "Demo Payroll Ltd");
    as("owner"); await approveRequest("VR-T2"); // opened at 3 people
    const open = getApproval(VENDOR_REQS.find((x) => x.id === "VR-T2").pendingApproval)!;
    as("admin");
    await expect(setCriticalPeople(1, "We are a small team")).rejects.toThrow(/Choose 2 to 5 people/);
    await expect(setCriticalPeople(2)).rejects.toThrow(/reason/);
    const r = await setCriticalPeople(2, "We are a small team and two people are enough");
    expect(r.criticalPeople).toBe(3); expect(r.pending).toBeTruthy();
    await expect(setCriticalPeople(2, "Asking a second time for the same change")).rejects.toThrow(/already waiting/);
    expect(logged("vendor.settings.critical_approvers.lowering_requested").at(-1)!.target).toMatch(/3 → 2 people by Jordan Avery/);
    const view = await getVendorRules();
    expect(view.requests.map((x) => [x.from, x.to, x.status, x.mine, x.block])).toEqual([[3, 2, "Pending", true, "You asked for this: another company admin decides."]]);
    await expect(decideVendorRulesRequest(r.pending!, "approve", "Agreed at the risk committee")).rejects.toThrow(); // never the requester
    as("owner"); expect(() => decideApproval(r.pending!, "approve", "Agreed at the risk committee")).toThrow(); // a company admin decides
    expect(vendorRules.get().criticalPeople).toBe(3);
    as("admin2"); expect((await getVendorRules()).requests[0].block).toBeNull();
    await decideVendorRulesRequest(r.pending!, "approve", "Agreed at the risk committee");
    expect(vendorRules.get().criticalPeople).toBe(2);
    expect(logged("vendor.settings.critical_approvers.lowered").at(-1)!.target).toMatch(/3 → 2 people \(the initiator and one other approver\); requested by Jordan Avery, approved by Casey Morgan/);
    // the open request still needs two approvals
    expect(open.needs).toBe(2);
    as("owner2"); decideApproval(open.id, "approve", "Checked the contract");
    expect(getApproval(open.id)!.status).toBe("Pending");
    as("admin"); decideApproval(open.id, "approve", "Checked the contract");
    expect(getApproval(open.id)!.status).toBe("Approved");
    // a new one: the initiator counts as the first approver, one other approver finishes it
    request("VR-T3", "Demo Treasury Ltd");
    as("owner"); expect(await approveRequest("VR-T3")).toMatchObject({ pending: true, people: 2 });
    const next = getApproval(VENDOR_REQS.find((x) => x.id === "VR-T3").pendingApproval)!;
    expect(next.needs).toBe(1);
    as("owner2"); decideApproval(next.id, "approve", "Checked the contract");
    expect(getApproval(next.id)!.status).toBe("Approved");
    expect(vByName("Demo Treasury Ltd")).toBeTruthy();
  });

  it("a rejected or withdrawn lowering changes nothing and is recorded", async () => {
    const a = await setCriticalPeople(2, "We are a small team and two people are enough");
    as("admin2"); await decideVendorRulesRequest(a.pending!, "reject", "Three people stays our standard");
    expect(logged("vendor.settings.critical_approvers.lowering_rejected").length).toBeGreaterThan(0);
    as("admin"); const b = await setCriticalPeople(2, "Asking again after the committee");
    await decideVendorRulesRequest(b.pending!, "withdraw");
    expect(logged("vendor.settings.critical_approvers.lowering_withdrawn").length).toBeGreaterThan(0);
    expect(vendorRules.get().criticalPeople).toBe(3);
  });
});

describe("demonstration: question set presets by tier", () => {
  it("a questionnaire takes its tier's preset and keeps it when the tier changes", async () => {
    expect(await createVendor({ name: "Demo Print Ltd", cat: "Print", tier: "Low", score: "70", data: false })).toMatchObject({ ok: true });
    expect(await createVendor({ name: "Demo Core Ltd", cat: "Cloud", tier: "Critical", score: "70", data: false })).toMatchObject({ ok: true });
    expect(await sendQuestionnaire(vByName("Demo Core Ltd").id)).toMatchObject({ ok: true, preset: "full" });
    expect(await sendQuestionnaire(vByName("Demo Print Ltd").id)).toMatchObject({ ok: true, preset: "short" });
    expect(vByName("Demo Core Ltd").questionnaires[0].questions).toHaveLength(40);
    const low = vByName("Demo Print Ltd"); expect(low.questionnaires[0]).toMatchObject({ preset: "short", tier: "Low" });
    expect(low.questionnaires[0].questions).toHaveLength(12);
    expect(logged("vendor.questionnaire.sent").at(-1)!.target).toMatch(/Short assessment \(12 questions\), Low tier/);
    // Low → High, approved by someone who did not add it
    expect(await changeTier(low.id, "High")).toMatchObject({ ok: true, pending: true });
    as("owner"); decideApproval(low.tierPending, "approve", "The contract now covers customer data");
    expect(low.tier).toBe("High");
    expect(low.questionnaires[0]).toMatchObject({ preset: "short", tier: "Low" }); expect(low.questionnaires[0].questions).toHaveLength(12);
    expect(await sendQuestionnaire(low.id)).toMatchObject({ ok: true, preset: "full" });
    expect(low.questionnaires[1].questions).toHaveLength(40);
  });

  it("the in-workspace vendor persona answers the short preset; the standalone portal invite is for a Critical vendor", () => {
    expect(DEMO_VENDOR_Q_TIER).toBe("Medium");
    expect(VENDOR_Q).toHaveLength(12);
    expect(INVITE).toMatchObject({ tier: "Critical" });
    expect(QUESTIONS).toHaveLength(40);
  });
});
