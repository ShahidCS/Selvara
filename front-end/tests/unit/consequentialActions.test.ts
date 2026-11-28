import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { endElevation, startElevation } from "@/lib/elevation";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { custInit, findCustomer, findUser, toggleModule, userAction } from "@/services/customers";

/* A6 (E2-18): a chargeable add-on is confirmed with a reason, and the service refuses it without one; suspending a tenant user is undone through
   the same audited, elevation-checked service call. Platform persona: super = a platform super admin. Synthetic data only. */
const as = (role: string) => appStore.set({ role });
const last = (action: string) => ADMIN_AUDIT.filter((e) => e.action === action).at(-1);
const REASON = "Customer signed the Audits add-on order";
beforeEach(() => { as("super"); endElevation("ended"); expect(startElevation("super", "Customer success change for a test", 15, "SEC-1234")).toMatchObject({ ok: true }); });
afterEach(() => { endElevation("ended"); as("admin"); });

describe("customer module entitlements", () => {
  it("turning on a module outside the plan needs a reason, which is recorded with the change", async () => {
    const c = custInit(findCustomer("cust-102")); // Contoso Exchange, Professional: Audits is an add-on
    expect(c.modules).not.toContain("Audits");
    await expect(toggleModule("cust-102", "Audits")).rejects.toBeInstanceOf(SodError);
    await expect(toggleModule("cust-102", "Audits", "too short")).rejects.toBeInstanceOf(SodError);
    expect(c.modules).not.toContain("Audits");
    expect(await toggleModule("cust-102", "Audits", REASON)).toEqual({ had: false });
    expect(c.modules).toContain("Audits");
    expect(last("customer.module.enabled")).toMatchObject({ object: "Contoso Exchange: Audits", tenant: "cust-102" });
    expect(last("customer.module.enabled")?.after).toContain("Chargeable add-on; reason: " + REASON);
    // turning it off, or a module in the plan back on, needs no reason
    expect(await toggleModule("cust-102", "Audits")).toEqual({ had: true });
    expect(await toggleModule("cust-102", "Trust Center")).toEqual({ had: true });
    expect(await toggleModule("cust-102", "Trust Center")).toEqual({ had: false });
  });
  it("is refused without an elevated session, reason or not", async () => {
    endElevation("ended");
    await expect(toggleModule("cust-102", "AI Governance", REASON)).rejects.toBeInstanceOf(SodError);
    as("support");
    await expect(toggleModule("cust-102", "AI Governance", REASON)).rejects.toBeInstanceOf(SodError);
    expect(custInit(findCustomer("cust-102")).modules).not.toContain("AI Governance");
  });
});

describe("suspending a tenant user, and its Undo", () => {
  it("the Undo reactivates through the service, audited, and is refused once the elevation has ended", async () => {
    const u = findUser("U-06")!; // Ayesha Khan, Contoso Exchange's Company Admin
    await userAction("cust-102", "U-06", "suspend");
    expect(u.status).toBe("Suspended");
    expect(last("user.suspended")).toMatchObject({ object: "Ayesha Khan, Contoso Exchange", tenant: "cust-102" });
    await userAction("cust-102", "U-06", "activate"); // what the toast's Undo runs
    expect(u.status).toBe("Active");
    expect(last("user.reactivated")).toMatchObject({ object: "Ayesha Khan, Contoso Exchange", tenant: "cust-102" });
    await userAction("cust-102", "U-06", "suspend");
    endElevation("ended");
    await expect(userAction("cust-102", "U-06", "activate")).rejects.toBeInstanceOf(SodError);
    expect(u.status).toBe("Suspended");
  });
});
