import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MyTasks from "@/features/work/MyTasks";
import { LayerProvider } from "@/components/shell/LayerProvider";
import type { Actionable } from "@/lib/actionable";
import { actionableFor } from "@/lib/approvalsWaiting";
import { withdrawApproval } from "@/lib/approvalFlow";
import { ACCESS_REQUEST_STATE } from "@/lib/accessRequests";
import { ACCESS_REQUESTS } from "@/lib/requests";
import { getActor } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { decideRequest, createRequest } from "@/services/access";
import { Company, type Who } from "./companyFixture";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/ws/work", pathname: "/", push: async () => true }) }));

/* My requests in My Work: whoever asked for access or for a new vendor follows it there, whichever modules their role opens. Synthetic data only. */
const work = async (c: Company, w: Who) => c.ok<Actionable>("GET", "ws/data/actionable", {}, w);
const start = async () => { const c = new Company(); return { c, jordan: await c.member("Jordan", "admin", "Avery"), casey: await c.member("Casey", "admin", "Morgan"), bill: await c.member("Bill", "billing", "Reed"), eve: await c.member("Eve", "employee", "Stone") }; };
const day = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
const deny = "Use the shared reports instead";

describe("the requests a person made, in My Work", () => {
  it("shows a Billing admin, and any other role, their own access requests with their state, and why one was denied", async () => {
    const { c, jordan, bill, eve } = await start();
    const ask = (who: Who, system: string) => c.ok<{ id: string }>("POST", "ws/access/requests", { system, level: "Read", reason: "Month-end reporting" }, who);
    const a = await ask(bill, "Invoice archive"); const b = await ask(bill, "Analytics warehouse"); await ask(eve, "Ticket desk");
    const row = (id: string, system: string, status: string) => ({ id, system, level: "Read", at: day, status });
    expect((await work(c, bill)).accessRequests).toEqual([row(b.id, "Analytics warehouse", "Pending"), row(a.id, "Invoice archive", "Pending")]);
    await c.ok("POST", `ws/access/requests/${a.id}/decision`, { decision: "Denied", reason: deny }, jordan); await c.ok("POST", `ws/access/requests/${b.id}/decision`, { decision: "Approved", reason: "Needed for the role" }, jordan);
    const mine = await work(c, bill); expect(mine.accessRequests).toEqual([row(b.id, "Analytics warehouse", "Approved"), { ...row(a.id, "Invoice archive", "Denied"), reason: deny }]);
    expect(JSON.stringify(mine.accessRequests)).not.toContain(jordan.person); expect(mine.counts.open).toBe(0);
    expect((await work(c, eve)).accessRequests?.map((q) => q.system)).toEqual(["Ticket desk"]); expect((await work(c, jordan)).accessRequests).toEqual([]);
  });
  it("names the person a request is for when it is for somebody else", async () => {
    const { c, casey, eve } = await start(); await c.ok("POST", "ws/access/requests", { system: "Ticket desk", level: "Read", reason: "New in the team", userId: eve.id }, casey);
    expect((await work(c, casey)).accessRequests).toEqual([expect.objectContaining({ system: "Ticket desk", person: eve.person })]); expect((await work(c, eve)).accessRequests).toEqual([]);
  });
  it("one closed because its second approval was withdrawn reads as closed without a decision, never as denied or too late", async () => {
    const { c, jordan, casey, bill } = await start(); const { id } = await c.ok<{ id: string }>("POST", "ws/access/requests", { system: "Ledger", level: "Admin", reason: "Month-end corrections" }, bill);
    const { approvalId } = await c.ok<{ approvalId: string }>("POST", `ws/access/requests/${id}/decision`, { decision: "Approved", reason: "Needed for the role" }, jordan); expect((await work(c, bill)).accessRequests?.[0].status).toBe("Pending");
    await c.ok("POST", `ws/approvals/${approvalId}/withdraw`, {}, jordan); const [mine] = (await work(c, bill)).accessRequests!;
    expect(mine).toEqual({ id, system: "Ledger", level: "Admin", at: day, status: "Expired" }); expect(ACCESS_REQUEST_STATE[mine.status].label).toBe("Closed without a decision"); expect((await work(c, casey)).counts.decisions).toBe(0);
  });
  it("says why a vendor request was declined", async () => {
    const { c, casey, bill } = await start(); const { id } = await c.ok<{ id: string }>("POST", "ws/vendor-requests", { name: "Example Analytics", cat: "Cloud", crit: "Medium", reason: "Synthetic purpose" }, bill);
    await c.ok("POST", `ws/vendor-requests/${id}/dismiss`, { reason: "A similar vendor is in use" }, casey);
    expect((await work(c, bill)).vendorRequests).toEqual([expect.objectContaining({ id, status: "Rejected", reason: "A similar vendor is in use" })]);
  });
});

describe("the demonstration", () => {
  beforeEach(() => { ACCESS_REQUESTS.splice(0); });
  const as = (role: string) => { appStore.set({ role }); return getActor().name; };
  it("lists the same requests, and the screen shows state and reason in words", async () => {
    const me = as("billing"); await createRequest({ user: me, system: "Invoice archive", level: "Read", reason: "Month-end reporting" });
    const id = String(ACCESS_REQUESTS[0].id); as("admin"); expect(actionableFor("admin").accessRequests).toEqual([]); await decideRequest(id, "Denied", deny); as("billing");
    expect(actionableFor("billing").accessRequests).toEqual([{ id, system: "Invoice archive", level: "Read", at: day, status: "Denied", reason: deny }]);
    const html = renderToStaticMarkup(<LayerProvider><MyTasks role="billing" /></LayerProvider>);
    expect(html).toContain("My requests"); expect(html).toContain("Access to Invoice archive (Read)"); expect(html).toContain("Denied"); expect(html).toContain(`Reason: ${deny}`);
  });
  it("a withdrawn second approval closes the request without a decision, as on the server", async () => {
    const me = as("billing"); await createRequest({ user: me, system: "Ledger", level: "Admin", reason: "Month-end corrections" }); as("admin");
    await decideRequest(String(ACCESS_REQUESTS[0].id), "Approved", "Needed for the role"); withdrawApproval(String(ACCESS_REQUESTS[0].approvalId)); as("billing");
    const [mine] = actionableFor("billing").accessRequests!; expect(mine.status).toBe("Expired"); expect(mine).not.toHaveProperty("reason");
  });
});
