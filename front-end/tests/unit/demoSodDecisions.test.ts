import { afterEach, describe, expect, it, vi } from "vitest";
import { appStore } from "@/lib/store";
import { SodError } from "@/lib/sod";
import { approvals, getApproval } from "@/lib/approvals";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { endElevation, startElevation } from "@/lib/elevation";
import { CUSTOMERS } from "@/lib/platform";
import { USERS } from "@/lib/tenantUsers";
import { decideFinance, invoiceAction, requestVoid, VOID_KIND } from "@/features/billing/services/billing-admin";
import { decideExport, downloadExport, EXPORT_KIND, myExports, requestExport, withdrawExport } from "@/features/adminlog/services/adminlog";
import { ROLE_VIA_REQUEST, USER_ROLE_KIND, USER_ROLES, decideUserRole, requestUserRole, saveUser } from "@/services/customers";

/* The owner decisions of 2026-12-05 and 2026-12-06 in the demonstration build, with the same rules as the server
   (tests/unit/platformSod.test.ts): every void needs a second elevated super admin; a tenant user's role change by platform staff is a
   request a second elevated super admin approves (the server has no such action); every admin log export is a request a second elevated
   super admin approves, then the requester downloads it once within 24 hours. Synthetic data only. */
const as = (role: string) => appStore.set({ role });
const elevate = (role: string) => { as(role); endElevation("ended"); expect(startElevation(role, "Customer change agreed on a call", 15, "OPS-77")).toMatchObject({ ok: true }); };
const entries = (action: string, since: number) => ADMIN_AUDIT.slice(since).filter((e: { action: string }) => e.action === action) as { action: string; object: string; after?: string }[];
const restore: (() => void)[] = [];
afterEach(() => { vi.useRealTimers(); approvals.set({ list: [] }); endElevation("ended"); as("admin"); while (restore.length) restore.pop()!(); });

describe("demonstration: every void needs a second elevated super admin (owner decision 2026-12-06)", () => {
  it("asks with a reason and a ticket; the requester cannot approve; another elevated super admin approves and the invoice is void", async () => {
    const cid = Object.keys(CUSTOMERS).find((k) => (CUSTOMERS[k].invoices ?? []).some((i: { status: string }) => i.status !== "Void"))!;
    const iv = CUSTOMERS[cid].invoices.find((i: { status: string }) => i.status !== "Void"); const was = iv.status; restore.push(() => { iv.status = was; });
    const n0 = ADMIN_AUDIT.length;
    as("support"); await expect(requestVoid(cid, iv.id, "Agreed with the customer on the phone", "FIN-1234")).rejects.toBeInstanceOf(Error); // support never
    elevate("super");
    await expect(requestVoid(cid, iv.id, "Too short", "FIN-1234")).rejects.toThrow(/at least 15 characters/);
    await expect(requestVoid(cid, iv.id, "Agreed with the customer on the phone", "no ticket")).rejects.toThrow(/ticket/);
    await expect(invoiceAction(cid, iv.id, "Void" as never)).rejects.toThrow(); // no direct void any more
    const r = await requestVoid(cid, iv.id, "Agreed with the customer on the phone", "FIN-1234");
    expect(r.outcome).toBe("pending"); expect(iv.status).toBe(was);
    const id = (r as { approval: { id: string } }).approval.id; expect(getApproval(id)!.kind).toBe(VOID_KIND);
    await expect(requestVoid(cid, iv.id, "Agreed with the customer on the phone", "FIN-1234")).rejects.toThrow(/already waiting/);
    await expect(decideFinance(id, true, "Approving my own request")).rejects.toBeInstanceOf(SodError);
    elevate("super2");
    await expect(decideFinance(id, true, "short")).rejects.toThrow(/at least 10 characters/);
    await decideFinance(id, true, "Checked the ticket with finance");
    expect(iv.status).toBe("Void");
    expect(entries(`approval.${VOID_KIND}.requested`, n0)).toHaveLength(1); expect(entries(`approval.${VOID_KIND}.approved`, n0)).toHaveLength(1);
    const v = entries("invoice.voided", n0); expect(v).toHaveLength(1); expect(v[0].after).toMatch(/initiator .+; second approver .+/);
    await expect(requestVoid(cid, iv.id, "Agreed with the customer on the phone", "FIN-1234")).rejects.toThrow(/already void/);
  });
});

describe("demonstration: a tenant user's role change by platform staff needs a second elevated super admin (owner decision 2026-12-06)", () => {
  it("is a request with a reason; Edit profile cannot change the role; the requester cannot approve; checked again at approval", async () => {
    const u = USERS.find((x) => x.custId && CUSTOMERS[x.custId])!; const from = u.role; restore.push(() => { u.role = from; });
    const to = USER_ROLES.find((r) => r !== from)!; const n0 = ADMIN_AUDIT.length;
    as("support"); await expect(requestUserRole(u.custId, u.id, to, "New duties from next month")).rejects.toBeInstanceOf(Error); // support cannot elevate
    elevate("super");
    await expect(requestUserRole(u.custId, u.id, to, "short")).rejects.toThrow(/at least 10 characters/);
    await expect(requestUserRole(u.custId, u.id, from, "New duties from next month")).rejects.toThrow(/already has/);
    await expect(saveUser(u.custId, u.id, { name: u.name, email: u.email, role: to, country: u.country })).rejects.toThrow(ROLE_VIA_REQUEST);
    const a = await requestUserRole(u.custId, u.id, to, "New duties from next month");
    expect(a.kind).toBe(USER_ROLE_KIND); expect(u.role).toBe(from); expect(a.expiresAt - a.createdAt).toBe(24 * 3600_000);
    expect(() => decideUserRole(a.id, true, "Approving my own request")).toThrow(SodError);
    elevate("super2");
    expect(() => decideUserRole(a.id, true, "short")).toThrow(/at least 10 characters/);
    decideUserRole(a.id, true, "Confirmed with the company admin");
    expect(u.role).toBe(to);
    expect(entries(`approval.${USER_ROLE_KIND}.requested`, n0)).toHaveLength(1); expect(entries(`approval.${USER_ROLE_KIND}.approved`, n0)).toHaveLength(1);
    const ch = entries("user.role.changed", n0); expect(ch).toHaveLength(1); expect(ch[0].after).toMatch(/reason: New duties from next month; requested by .+; approved by .+/);
    // checked again: the role changed meanwhile, so the request is refused
    const b = await requestUserRole(u.custId, u.id, from, "Back to the previous duties");
    u.role = USER_ROLES.find((r) => r !== from && r !== to) ?? from;
    elevate("super");
    expect(() => decideUserRole(b.id, true, "Confirmed with the company admin")).toThrow(/changed since the request/);
  });
  it("a request nobody decides expires after 24 hours and is recorded; a rejection changes nothing", async () => {
    const u = USERS.find((x) => x.custId && CUSTOMERS[x.custId])!; const from = u.role; restore.push(() => { u.role = from; });
    const to = USER_ROLES.find((r) => r !== from)!; const n0 = ADMIN_AUDIT.length;
    elevate("super"); const no = await requestUserRole(u.custId, u.id, to, "New duties from next month");
    elevate("super2"); decideUserRole(no.id, false, "Not agreed with the company admin"); expect(u.role).toBe(from);
    elevate("super"); const a = await requestUserRole(u.custId, u.id, to, "New duties from next month");
    vi.useFakeTimers({ now: Date.now() + 24 * 3600_000 + 60_000 });
    elevate("super2");
    expect(() => decideUserRole(a.id, true, "Confirmed with the company admin")).toThrow(SodError);
    expect(getApproval(a.id)!.status).toBe("Expired"); expect(u.role).toBe(from);
    expect(entries(`approval.${USER_ROLE_KIND}.expired`, n0)).toHaveLength(1); expect(entries(`approval.${USER_ROLE_KIND}.rejected`, n0)).toHaveLength(1);
  });
});

describe("demonstration: admin log exports need a second elevated super admin, then one download (owner decision 2026-12-05)", () => {
  it("asking needs a reason; the requester never approves; only the requester downloads, once; every step is recorded", async () => {
    const n0 = ADMIN_AUDIT.length;
    as("support"); // anyone who may read the log asks, no elevation
    await expect(requestExport("log", "csv", "short")).rejects.toThrow(/at least 10 characters/);
    const a = await requestExport("log", "csv", "Quarterly evidence for the auditor");
    expect(a.kind).toBe(EXPORT_KIND); expect(a.expiresAt - a.createdAt).toBe(24 * 3600_000);
    await expect(requestExport("log", "csv", "Quarterly evidence for the auditor")).rejects.toThrow(/already asked/);
    await expect(downloadExport(a.id)).rejects.toThrow(/waiting for a second/);
    expect(entries("adminlog.exported", n0)).toEqual([]);
    await expect(decideExport(a.id, true, "Approving the request")).rejects.toBeInstanceOf(SodError); // support never decides
    elevate("super");
    await expect(downloadExport(a.id)).rejects.toThrow(/Only the person who asked/); // nor anyone else downloads
    await decideExport(a.id, true, "Checked the reason and the scope");
    await expect(downloadExport(a.id)).rejects.toThrow(/Only the person who asked/); // the approver neither
    as("support");
    expect(myExports().find((x) => x.a.id === a.id)!.download).toBe("Ready");
    expect(await downloadExport(a.id)).toBe("CSV");
    expect(entries("adminlog.exported", n0)).toHaveLength(1);
    const dl = entries("platform.export.downloaded", n0); expect(dl).toHaveLength(1); expect(dl[0].object).toMatch(/requested by .+; approved by .+/);
    await expect(downloadExport(a.id)).rejects.toThrow(/already downloaded/);
    expect(myExports().find((x) => x.a.id === a.id)!.download).toBe("Downloaded");
    // a super admin's own request: never approved by them
    elevate("super"); const own = await requestExport("package", "json", "Evidence package for the auditor");
    await expect(decideExport(own.id, true, "Approving my own request")).rejects.toBeInstanceOf(SodError);
    expect(entries(`approval.${EXPORT_KIND}.requested`, n0)).toHaveLength(2); expect(entries(`approval.${EXPORT_KIND}.approved`, n0)).toHaveLength(1);
  });
  it("the download window ends 24 hours after the approval; a withdrawn request is never downloaded", async () => {
    as("support"); const a = await requestExport("ropa", "json", "Register for the data protection officer");
    elevate("super"); await decideExport(a.id, true, "Checked the reason and the scope");
    vi.useFakeTimers({ now: Date.now() + 24 * 3600_000 });
    as("support"); expect(myExports().find((x) => x.a.id === a.id)!.download).toBe("Window ended");
    await expect(downloadExport(a.id)).rejects.toThrow(/window ended/);
    const w = await requestExport("ropa", "csv", "Register for the data protection officer");
    await withdrawExport(w.id); expect(getApproval(w.id)!.status).toBe("Withdrawn");
    await expect(downloadExport(w.id)).rejects.toThrow(/withdrawn/);
  });
});
