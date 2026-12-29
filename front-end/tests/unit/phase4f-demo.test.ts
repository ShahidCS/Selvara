import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import * as audits from "@/services/audits";
import * as q from "@/features/questionnaires/services/questionnaires";
import seed from "@/data/billingWsSeed.json";

/* Phase 4f, the demonstration's drift from production (ROLE_JOURNEYS_REVIEW.md gap X4 and section 8): a Member sees only the questionnaires
   they wrote, edited or were assigned; the External Auditor persona has a live engagement to show; the Billing admin's meters count Selvara's
   own units and its seats match the team. Synthetic data only: Priya Nair is the Member persona, Morgan Blake the External Auditor. */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
/* eslint-disable @typescript-eslint/no-explicit-any */
const START = { qs: clone(DATA.questionnaires), audits: clone(DATA.audits) };
const PRIYA = { id: "employee", name: "Priya Nair" };
const as = (role: string) => appStore.set({ role });
beforeEach(() => { DATA.questionnaires = clone(START.qs); DATA.audits = clone(START.audits); });
afterEach(() => as("admin"));

describe("phase 4f demonstration: questionnaires for a Member", () => {
  it("a Member sees and works on only those given to them; admins see them all and assign", async () => {
    as("admin");
    expect(DATA.questionnaires.filter(q.qVisible)).toHaveLength(DATA.questionnaires.length);
    as("employee");
    const mine = DATA.questionnaires.filter(q.qVisible).map((x: any) => x.name);
    expect(mine).toEqual(["Globex, vendor due diligence", "Contoso, CAIQ"]);
    const other = DATA.questionnaires.findIndex((x: any) => x.name === "Northwind, SIG Lite");
    await expect(q.requestSend(other)).rejects.toThrow("Questionnaire not found.");
    await expect(q.assignQuestionnaire(0, [PRIYA])).rejects.toThrow();
    as("admin");
    const contoso = DATA.questionnaires.findIndex((x: any) => x.name === "Contoso, CAIQ");
    expect(DATA.questionnaires[contoso].assignees).toEqual([PRIYA]); // the shape the server sends: who, by member id, and their name
    expect(q.demoMembers()).toEqual(expect.arrayContaining([{ ...PRIYA, role: "employee" }, { id: "owner", name: "Owen Hart", role: "owner" }]));
    await q.assignQuestionnaire(contoso, [PRIYA, { id: "owner", name: "Owen Hart" }]);
    expect(DATA.questionnaires[contoso].assignees).toEqual([PRIYA, { id: "owner", name: "Owen Hart" }]);
    // the list the person started from is no longer the one stored: refused, and nothing changes
    await expect(q.assignQuestionnaire(contoso, [PRIYA], ["employee"])).rejects.toThrow(/changed since you opened it/); await expect(q.assignQuestionnaire(contoso, Array(51).fill(PRIYA))).rejects.toThrow(/at most 50 people/);
    expect(DATA.questionnaires[contoso].assignees).toHaveLength(2);
    await q.assignQuestionnaire(contoso, [], ["owner", "employee"]);
    as("employee");
    expect(DATA.questionnaires.filter(q.qVisible).map((x: any) => x.name)).toEqual(["Globex, vendor due diligence"]);
  });
});

describe("phase 4f demonstration: seed data", () => {
  it("the External Auditor persona has a live engagement with shared records", () => {
    as("auditor");
    expect(audits.visibleAudits().map((a) => a.id)).toEqual(["AUD-06"]);
    const scope = audits.auditorScope()!;
    expect(scope.controls.has("IAM-1")).toBe(true);
  });
  it("the Billing admin's meters are Selvara's own units, and seats match the team", () => {
    const s = (seed as any).SUBSCRIPTION;
    expect(s.usage.map((u: any) => u.k)).not.toEqual(expect.arrayContaining(["Screening checks"]));
    expect(s.usage.map((u: any) => u.k)).not.toContain("Identity verifications");
    expect(s.seatsUsed).toBe(s.usage.find((u: any) => u.k === "Seats").used);
    expect(s.payment.name).toBe("Northwind Payments");
  });
});
