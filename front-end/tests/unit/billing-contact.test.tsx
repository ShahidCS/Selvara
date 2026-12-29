import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { billingContactLeftNotice, BILLING_CONTACT_LEFT } from "@/lib/billingContact";
import { BillingContactLeft } from "@/components/kit/billingContact";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { endElevation, startElevation } from "@/lib/elevation";
import { CUSTOMERS } from "@/lib/platform";
import { appStore } from "@/lib/store";
import { createUser, removeUser } from "@/services/customers";
import { MemoryPlatStore } from "@/server/platstore";
import { runTick } from "@/server/scheduler";
import { Company, type Who } from "./companyFixture";

/* SOD_MATRIX section 22: when the billing contact's membership ends they stay the named contact, Company Admins and Billing admins are told at
   once, it is recorded, and a warning stands beside the contact until it is changed. Synthetic people only. */
const DAY = 86_400_000; let c: Company; let jordan: Who; let casey: Who; let bo: Who; let sam: Who; let kim: Who; let ps: MemoryPlatStore;
const account = (name: string, email: string) => ({ tenantId: c.id, ref: "northwind", company: "Northwind Payments", plan: "Starter", cycle: "Monthly", currency: "USD", country: "US", contact: { name, email }, address: "", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "Test", at: c.clock });
const setContact = (name: string, email: string) => ps.tx({ id: null, name: "Test", ip: "system" }, c.clock, async (t) => { const r = await t.get("billing-account", c.id); const x = account(name, email); if (r) await t.update("billing-account", c.id, x, r.version); else await t.insert("billing-account", c.id, c.id, x); });
beforeEach(async () => {
  c = new Company(); ps = new MemoryPlatStore(c.store); c.d.pstore = ps;
  jordan = await c.member("Jordan", "admin"); casey = await c.member("Casey", "admin"); bo = await c.member("Bo", "billing"); sam = await c.member("Sam", "employee"); kim = await c.staff("Kim", "support");
  c.dir.memberships.find((m) => m.userId === jordan.id)!.designation = "owner";
  await setContact(sam.person, sam.email);
});
const left = async () => [(await c.ok<{ account: { contactLeft: boolean } }>("GET", "ws/data/billingws", {}, bo)).account.contactLeft, (await c.ok<{ left: boolean }>("GET", `admin/billing/accounts/${c.id}/contact`, {}, kim)).left];
const NOTICE = () => billingContactLeftNotice(sam.person);
const told = (w: Who) => c.told(w).filter((x) => x === NOTICE()).length;
const offboard = (who: Who, by = jordan) => c.ok("POST", `ws/people/${who.id}/offboard`, { transferToId: jordan.id, transferTo: jordan.person }, by === jordan ? casey : by);

describe("the billing contact leaves the company", () => {
  it("stays the contact, with a warning beside them, one entry, and a notice to the Company Admins and Billing admins", async () => {
    expect(await left()).toEqual([false, false]); await offboard(sam);
    expect(await left()).toEqual([true, true]);
    expect((await c.ok<{ account: { contact: object } }>("GET", "ws/data/billingws", {}, bo)).account.contact).toEqual({ name: sam.person, email: sam.email });
    expect([jordan, casey, bo, sam].map(told)).toEqual([1, 1, 1, 0]);
    expect(c.logged("billing.contact.left")).toEqual([expect.objectContaining({ actor: "System", tenantId: c.id, target: expect.stringContaining(sam.person) })]);
  });
  it("ends when the contact is changed or the person is a member again; a next departure is told again", async () => {
    await offboard(sam); await setContact("Finance team", "finance@northwind.example"); expect(await left()).toEqual([false, false]);
    await setContact(sam.person, sam.email.toUpperCase()); expect(await left()).toEqual([true, true]);
    const m = c.dir.memberships.find((x) => x.userId === sam.id)!; m.status = "Active"; expect(await left()).toEqual([false, false]);
    c.clock += 60_000; await offboard(sam); expect(c.logged("billing.contact.left")).toHaveLength(2);
  });
  it("says nothing about a contact who was never a member, a member who is suspended, or a person whose request to join was declined", async () => {
    await setContact("Finance team", "finance@northwind.example"); await offboard(sam);
    expect(await left()).toEqual([false, false]); expect(c.logged("billing.contact.left")).toEqual([]);
    const pat = await c.member("Pat", "employee"); await setContact(pat.person, pat.email); const m = c.dir.memberships.find((x) => x.userId === pat.id)!;
    m.status = "Suspended"; expect(await left()).toEqual([false, false]);
    Object.assign(m, { status: "Removed", rejected: true, lastActive: undefined, source: undefined, invitedBy: undefined }); expect(await left()).toEqual([false, false]);
  });
  it("is told by the daily job for a contact who left before, once, and after an External Auditor's membership ran out", async () => {
    const at = { at: c.clock, actor: "Test", action: "test", target: "", cat: "Access", space: "ws" as const, ip: "system", tenantId: c.id };
    await c.dir.removeMember(c.id, "", sam.id, "Left the company", c.clock, at); expect(c.logged("billing.contact.left")).toEqual([]); expect(await left()).toEqual([true, true]);
    const four = () => { c.clock = Math.ceil((c.clock - 4 * 3_600_000) / DAY) * DAY + 4 * 3_600_000 + 420_000; };
    four(); await runTick(c.d); expect([jordan, casey, bo].map(told)).toEqual([1, 1, 1]);
    c.clock += 60_000; four(); await runTick(c.d); expect(c.logged("billing.contact.left")).toHaveLength(1);
  });
  it("keeps the warning after the person's account is erased, until the contact is changed or the address is a member's again", async () => {
    await offboard(sam); c.store.profiles.get(sam.id)!.email = "erased-1@erased.invalid"; expect(await left()).toEqual([true, true]);
    await setContact("Finance team", "finance@northwind.example"); expect(await left()).toEqual([false, false]);
    await setContact(sam.person, sam.email); expect(await left()).toEqual([true, true]);
    const id = "00000000-0000-4000-8000-0000000000aa"; await c.store.insertProfile({ id, email: sam.email, person: sam.person, status: "Active", requestedAt: c.clock }); expect(await left()).toEqual([true, true]);
    c.dir.addMember(c.id, id, "employee"); expect(await left()).toEqual([false, false]);
  });
  it("is told once for one departure, also when a later request to join is declined", async () => {
    await offboard(sam); const m = c.dir.memberships.find((x) => x.userId === sam.id)!;
    const at = { at: c.clock, actor: "Test", action: "test", target: "", cat: "Access", space: "ws" as const, ip: "system", tenantId: c.id };
    m.lastActive = c.clock; await c.dir.requestToJoin(c.id, sam.id, c.clock, at); expect(await left()).toEqual([true, true]);
    c.clock += 60_000; await c.dir.decide(c.id, casey.id, sam.id, "Removed", "Not needed any more", c.clock, at);
    const { tellContactLeft } = await import("@/server/billingContact"); await tellContactLeft(c.d, { id: "", name: "System", role: "system", tenantId: c.id, ip: "system" });
    expect(await left()).toEqual([true, true]); expect(c.logged("billing.contact.left")).toHaveLength(1); expect([jordan, casey, bo].map(told)).toEqual([1, 1, 1]);
  });
  it("is shown to platform staff only, and the Admin Console answer holds nothing else about the company", async () => {
    await offboard(sam); expect((await c.call("GET", `admin/billing/accounts/${c.id}/contact`, {}, jordan)).status).toBe(403);
    expect(await c.ok("GET", `admin/billing/accounts/${c.id}/contact`, {}, kim)).toEqual({ left: true });
    expect((await c.call("GET", "admin/billing/accounts/00000000-0000-4000-8000-000000000000/contact", {}, kim)).status).toBe(404);
  });
});

it("in the demonstration a removed user who is the billing contact stays the contact with the warning, until they are added again", async () => {
  appStore.set({ role: "super" }); expect(startElevation("super", "Customer change agreed on a call", 15, "OPS-77")).toMatchObject({ ok: true }); const n0 = ADMIN_AUDIT.length;
  const u = await createUser("cust-101", { name: "Robin Vale", email: "robin@northwind.example", role: "Process Owner", country: "United Kingdom" });
  const acc = CUSTOMERS["cust-101"]; const before = acc.contact; acc.contact = { name: u.name, email: "Robin@northwind.example" };
  try {
    await removeUser("cust-101", u.id); expect(acc.contact).toEqual({ name: "Robin Vale", email: "Robin@northwind.example", left: true });
    expect(ADMIN_AUDIT.slice(n0).filter((e) => e.action === "billing.contact.left")).toHaveLength(1); expect(ADMIN_AUDIT.find((e) => e.action === "billing.contact.left")).toMatchObject({ object: "Robin Vale: no longer a member; still the billing contact until it is changed" });
    await createUser("cust-101", { name: "Robin Vale", email: "robin@northwind.example", role: "Process Owner", country: "United Kingdom" }); expect(acc.contact.left).toBeUndefined();
  } finally { acc.contact = before; endElevation("ended"); appStore.set({ role: "admin" }); }
});
it("the warning has an icon and words, not colour alone", () => {
  const html = renderToStaticMarkup(<BillingContactLeft />); expect(html).toContain(BILLING_CONTACT_LEFT); expect(html).toContain("<svg");
});
