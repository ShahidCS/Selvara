import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { pendingAdminApprovals } from "@/lib/adminApprovals";
import { approvals, getApproval } from "@/lib/approvals";
import { endElevation, startElevation } from "@/lib/elevation";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { PLANS } from "@/services/billing";
import { PLAN_MODULES } from "@/services/customers";
import { MODULE_PRICING, USAGE_KEYS, USAGE_PRICING, decideFinance, isPricingError, parsePricing, savePricing, withdrawFinance, type PricingInput } from "@/features/billing/services/billing-admin";
import { saveSchedule } from "@/features/reports/services/reports";
import { addFramework } from "@/features/frameworks/services/frameworks";

/* A5 "Validate what forms accept": the services refuse what the forms must not save (deny by default), each refusal naming its field. */
const as = (role: string) => appStore.set({ role });
const elevate = (role: string) => { as(role); const r = startElevation(role, "Quarterly price review with finance", 15, "SEC-1234"); expect(r.ok).toBe(true); };
const REASON = "Price list approved by finance for 2027";

/** The pricing form's raw strings for the current prices, with some changed. */
function raw(change: { plans?: Record<string, string>; modules?: Record<string, string>; usage?: Record<string, string> } = {}) {
  return {
    plans: { ...Object.fromEntries(Object.keys(PLANS).map((k) => [k, String(PLANS[k].price)])), ...change.plans },
    modules: { ...Object.fromEntries(PLAN_MODULES.map((k) => [k, String(MODULE_PRICING[k] || 0)])), ...change.modules },
    usage: { ...Object.fromEntries(USAGE_KEYS.map(([k]) => [k, String(USAGE_PRICING[k])])), ...change.usage },
  };
}
const parsed = (r: ReturnType<typeof raw>): PricingInput => { const v = parsePricing(r); if (isPricingError(v)) throw new Error(v.msg); return v; };

describe("pricing: what the form accepts", () => {
  it("refuses a blank, negative or non-numeric price and names the field (the source saved it as $0)", () => {
    expect(parsePricing(raw({ plans: { Starter: "" } }))).toEqual({ group: "plans", key: "Starter", msg: "Enter a price of 0 or more for Starter." });
    expect(parsePricing(raw({ plans: { Starter: "   " } }))).toEqual({ group: "plans", key: "Starter", msg: "Enter a price of 0 or more for Starter." });
    expect(parsePricing(raw({ plans: { Professional: "-5" } }))).toEqual({ group: "plans", key: "Professional", msg: "Enter a price of 0 or more for Professional." });
    expect(parsePricing(raw({ plans: { Professional: "abc" } }))).toMatchObject({ group: "plans", key: "Professional" });
    expect(parsePricing(raw({ modules: { [PLAN_MODULES[2]]: "-1" } }))).toEqual({ group: "modules", key: PLAN_MODULES[2], msg: `Enter a price of 0 or more for ${PLAN_MODULES[2]}.` });
    expect(parsePricing(raw({ usage: { screenings: "" } }))).toEqual({ group: "usage", key: "screenings", msg: "Enter a price of 0 or more per screening." });
  });
  it("refuses fractions of a dollar for plans and modules, and prices above the maximum", () => {
    expect(parsePricing(raw({ plans: { Starter: "99.5" } }))).toMatchObject({ key: "Starter", msg: "Enter a whole number of dollars for Starter." });
    expect(parsePricing(raw({ plans: { Starter: "1000001" } }))).toMatchObject({ key: "Starter", msg: "Enter a price of 1,000,000 or less for Starter." });
    expect(parsePricing(raw({ usage: { idv: "1000.01" } }))).toMatchObject({ key: "idv", msg: "Enter a price of 1,000 or less per identity verification." });
  });
  it("reports the first problem in form order and accepts 0 and valid prices", () => {
    expect(parsePricing(raw({ plans: { Starter: "" }, usage: { idv: "-1" } }))).toMatchObject({ group: "plans", key: "Starter" });
    const v = parsed(raw({ plans: { Starter: "0" }, usage: { screenings: "0.025" } }));
    expect(v.plans.Starter).toBe(0); expect(v.usage.screenings).toBe(0.03);
  });
});

describe("pricing: a change is four-eyes, as in production", () => {
  beforeEach(() => { approvals.set({ list: [] }); endElevation("ended"); });
  afterEach(() => { endElevation("ended"); as("admin"); });

  it("goes to a pending approval; the prices change only when a different elevated super admin approves, and the audit names both", async () => {
    const before = PLANS.Professional.price; const next = before + 100;
    elevate("super");
    const r = await savePricing(parsed(raw({ plans: { Professional: String(next) } })), REASON, "FIN-1234");
    expect(r.outcome).toBe("pending"); expect(r.message).toBe("Pricing change sent for approval by a second super admin");
    expect(r.approval.kind).toBe("billing.pricing"); expect(r.approval.title).toContain("Professional");
    expect(PLANS.Professional.price).toBe(before); // nothing applied yet
    expect(pendingAdminApprovals("billing.").map((a) => a.id)).toEqual([r.approval.id]); // shown in the Billing page's panel

    // the requester cannot approve their own change
    await expect(decideFinance(r.approval.id, true, "Looks right to me")).rejects.toBeInstanceOf(SodError);
    expect(PLANS.Professional.price).toBe(before);

    // a second super admin must be elevated too
    as("super2");
    await expect(decideFinance(r.approval.id, true, "Matches the finance memo")).rejects.toBeInstanceOf(SodError);
    elevate("super2");
    const done = await decideFinance(r.approval.id, true, "Matches the finance memo");
    expect(done.status).toBe("Approved");
    expect(PLANS.Professional.price).toBe(next);
    const e = ADMIN_AUDIT.filter((x) => x.action === "pricing.updated").pop()!;
    expect(e.actor).toBe("Riley Quinn");
    expect(e.after).toContain(`Professional $${before.toLocaleString("en-US")}`);
    expect(e.after).toContain(`reason: ${REASON}`); expect(e.after).toContain("ticket FIN-1234");
    expect(e.after).toContain("initiator Dana Whitfield"); expect(e.after).toContain("second approver Riley Quinn");
    PLANS.Professional.price = before;
  });

  it("needs a reason, a ticket, valid prices and an actual change; a rejection applies nothing", async () => {
    const before = PLANS.Starter.price;
    elevate("super");
    const v = parsed(raw({ plans: { Starter: String(before + 1) } }));
    await expect(savePricing(v, "too short", "FIN-1234")).rejects.toThrow(/reason of at least 15/);
    await expect(savePricing(v, REASON, "no ticket")).rejects.toThrow(/ticket reference/);
    await expect(savePricing({ ...v, plans: { ...v.plans, Starter: -5 } }, REASON, "FIN-1234")).rejects.toThrow("Enter a price of 0 or more for Starter.");
    await expect(savePricing({ ...v, plans: { ...v.plans, Starter: Number.NaN } }, REASON, "FIN-1234")).rejects.toBeInstanceOf(SodError);
    await expect(savePricing(parsed(raw()), REASON, "FIN-1234")).rejects.toThrow(/Change at least one price/);
    expect(approvals.get().list).toEqual([]);

    const r = await savePricing(v, REASON, "FIN-1234");
    await expect(savePricing(v, REASON, "FIN-1235")).rejects.toThrow(/already waiting/); // one open request for the price list
    elevate("super2");
    await decideFinance(r.approval.id, false, "Not agreed with sales yet");
    expect(getApproval(r.approval.id)!.status).toBe("Rejected"); expect(PLANS.Starter.price).toBe(before);
  });

  it("only an elevated platform super admin can ask, and the requester can withdraw it", async () => {
    const v = parsed(raw({ plans: { Starter: String(PLANS.Starter.price + 2) } }));
    as("super"); await expect(savePricing(v, REASON, "FIN-1234")).rejects.toBeInstanceOf(SodError); // not elevated
    as("support"); await expect(savePricing(v, REASON, "FIN-1234")).rejects.toThrow();
    elevate("super");
    const r = await savePricing(v, REASON, "FIN-1234");
    expect((await withdrawFinance(r.approval.id)).status).toBe("Withdrawn");
  });
});

describe("report schedules need a recipient", () => {
  afterEach(() => as("admin"));
  it("refuses a schedule to nobody and saves one to a group", async () => {
    as("admin");
    const rec = { name: "Executive security posture", freq: "Monthly", detail: "1st of month", next: "Scheduled" };
    for (const recip of ["", "   ", "—", " , ; "]) await expect(saveSchedule({ ...rec, recip })).rejects.toThrow("Add at least one recipient, such as Board or a work email address.");
    expect(await saveSchedule({ ...rec, recip: "Board" })).toMatchObject({ pending: false });
  });
});

describe("a framework needs at least one requirement", () => {
  afterEach(() => as("admin"));
  it("refuses an empty or blank list and adds one with requirements", async () => {
    as("admin");
    const f = { template: null, short: "TEST-FW", name: "Test framework", kind: "Framework", region: "Global", version: "2026" };
    await expect(addFramework({ ...f, lines: [] })).rejects.toThrow("Add at least one requirement, one per line.");
    await expect(addFramework({ ...f, lines: ["", "   "] })).rejects.toThrow("Add at least one requirement, one per line.");
    await expect(addFramework({ ...f, short: " ", lines: ["Access is reviewed every quarter"] })).rejects.toThrow("Give the framework a short name.");
    const id = await addFramework({ ...f, lines: ["Access is reviewed every quarter", ""] });
    expect(typeof id).toBe("string");
    await expect(addFramework({ ...f, lines: ["Another line"] })).rejects.toThrow("That framework is already in the library.");
  });
});
