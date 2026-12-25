import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { WS_AUDIT } from "@/lib/audit";
import { SodError } from "@/lib/sod";
import { endElevation, startElevation } from "@/lib/elevation";
import { CUSTOMERS } from "@/lib/platform";
import { totpAt } from "@/lib/totp";
import { applyServerSession } from "@/lib/session";
import * as vp from "@/features/vendorportal/services/vendorPortal";
import { MFA_RESET_KIND, requestContactMfaReset } from "@/features/vendors/services/vendors";
import { BILLING_STOPPED, dueCustomers, invoiceAction, issueInvoices } from "@/features/billing/services/billing-admin";
import { decide } from "@/services/sodApprovals";
import { ClosingBanner, closingText } from "@/components/kit/ClosingBanner";
import "./demoConfirm";

/* The approved follow-ups of security batch 4 in the browser: the closing banner (from the server's session), and the demonstration build's
   mirror of the vendor contact's authenticator reset (four eyes) and of the billing stop for a closing company. Synthetic data only. */
const as = (role: string) => appStore.set({ role });
afterEach(() => { approvals.set({ list: [] }); endElevation("ended"); vp.resetVendorDemo(); as("admin"); });

describe("the workspace banner while the company is closing", () => {
  const until = Date.UTC(2027, 1, 14, 8, 0);
  it("tells admins and owners until when they can read and export, with an icon and a label, not colour alone", () => {
    const out = html(<ClosingBanner exportUntil={until} role="admin" />);
    expect(out).toContain("This company is closing. You can read and export data until 2027-02-14 08:00 UTC.");
    expect(out).toContain("Closing"); expect(out).toMatch(/<svg/); expect(out).toContain('role="status"');
    expect(html(<ClosingBanner exportUntil={until} role="owner" />)).toContain(closingText(until));
    expect(out).toContain("You can also place a legal hold"); // BP-010: admins only
    expect(html(<ClosingBanner exportUntil={until} role="owner" />)).not.toContain("legal hold");
    expect(html(<ClosingBanner exportUntil={until} role="employee" />)).toBe("");
  });
  it("takes the end of the window from the server's session, and drops it with the next session that has none", () => {
    applyServerSession("admin", "Jordan Avery", { ref: "acme-eu", name: "Acme Test Co" }, [], { exportUntil: until });
    expect(appStore.get().closing).toEqual({ exportUntil: until });
    applyServerSession("admin", "Jordan Avery", { ref: "acme-eu", name: "Acme Test Co" }, []);
    expect(appStore.get().closing).toBeNull();
  });
});

describe("demonstration: a vendor contact's authenticator reset, four eyes", () => {
  async function signedIn() {
    await vp.verifyEmail("contact@vendor.example"); await vp.verifyCode("123456");
    const en = await vp.mfaEnroll(); expect((await vp.mfaConfirm(await totpAt(en.secret, Date.now()))).ok).toBe(true);
    expect(vp.demoSignedIn()).toBe(true);
  }
  it("an admin asks; never the requester, a different admin or owner approves; the app and the session end", async () => {
    await signedIn();
    as("owner"); await expect(requestContactMfaReset("contact@vendor.example", "Lost the phone and the codes")).rejects.toBeInstanceOf(SodError);
    as("admin");
    await expect(requestContactMfaReset("contact@vendor.example", "short")).rejects.toThrow("Give a reason of at least 10 characters.");
    await expect(requestContactMfaReset("other@vendor.example", "Lost the phone and the codes")).rejects.toThrow("Vendor contact not found.");
    const { id } = await requestContactMfaReset("contact@vendor.example", "Lost the phone and the codes");
    await expect(requestContactMfaReset("contact@vendor.example", "Lost the phone and the codes")).rejects.toThrow(/already waiting/);
    expect(approvals.get().list.find((a) => a.id === id)).toMatchObject({ kind: MFA_RESET_KIND, status: "Pending" });
    await expect(decide(id, "approve", "Approving my own request")).rejects.toBeInstanceOf(SodError);
    expect(vp.demoPortalContact().mfa).toBe(true);
    as("owner"); await decide(id, "approve", "Confirmed with the vendor by phone");
    expect(vp.demoPortalContact().mfa).toBe(false); expect(vp.demoSignedIn()).toBe(false);
    await expect(vp.saveDraft({ answers: {}, comments: {}, fileNames: {} })).rejects.toThrow();
    expect(WS_AUDIT.map((e) => e.action)).toEqual(expect.arrayContaining(["vendor.portal.mfa.reset_requested", "vendor.portal.mfa.reset_approved", "vendor.portal.mfa.reset"]));
    // the next sign-in adds an app again
    vp.resetVendorDemo(); await vp.verifyEmail("contact@vendor.example");
    expect(await vp.verifyCode("123456")).toEqual({ status: "ok", mfa: "enroll" });
  });
  it("a rejection keeps the app, and is in the log", async () => {
    await signedIn();
    const { id } = await requestContactMfaReset("contact@vendor.example", "Lost the phone and the codes");
    as("owner"); await decide(id, "reject", "The vendor did not confirm it");
    expect(vp.demoPortalContact().mfa).toBe(true);
    expect(WS_AUDIT.some((e) => e.action === "vendor.portal.mfa.reset_rejected")).toBe(true);
  });
});

describe("demonstration: billing stops for a closing customer", () => {
  it("no invoice run and no payment retry while the closure is open; billed again once it is cancelled", async () => {
    as("super"); expect(startElevation("super", "Month-end billing for the customers", 15, "FIN-77")).toMatchObject({ ok: true });
    const c = CUSTOMERS["cust-102"] as { closure?: { status: string }; invoices: { id: string; status: string }[] };
    const past = c.invoices.find((i) => i.status === "Past due")!;
    c.closure = { status: "Window" };
    expect(dueCustomers()).not.toContain(c);
    expect(await issueInvoices()).toBe(dueCustomers().length);
    await expect(invoiceAction("cust-102", past.id, "Retry")).rejects.toThrow(BILLING_STOPPED);
    c.closure = { status: "Cancelled" };
    expect(dueCustomers()).toContain(c);
    expect(await invoiceAction("cust-102", past.id, "Retry")).toMatchObject({ id: past.id });
    delete c.closure;
  });
  it("an ordinary suspension stops billing too, and reactivation bills again (owner decision)", async () => {
    as("super"); expect(startElevation("super", "Month-end billing for the customers", 15, "FIN-77")).toMatchObject({ ok: true });
    const c = CUSTOMERS["cust-102"] as { status: string; invoices: { id: string; status: string }[] };
    const past = c.invoices.find((i) => i.status === "Past due")!; const before = c.status;
    c.status = "Suspended";
    expect(dueCustomers()).not.toContain(c);
    await expect(invoiceAction("cust-102", past.id, "Retry")).rejects.toThrow(BILLING_STOPPED);
    c.status = before;
    expect(dueCustomers()).toContain(c);
    expect(await invoiceAction("cust-102", past.id, "Retry")).toMatchObject({ id: past.id });
  });
});
