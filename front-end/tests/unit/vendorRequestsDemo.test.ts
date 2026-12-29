import { beforeEach, describe, expect, it } from "vitest";
import { actionableFor } from "@/lib/approvalsWaiting";
import { demoNoticesFor } from "@/lib/demoNotices";
import { VENDOR_REQS, VENDOR_REQS_DECIDED } from "@/lib/requests";
import { roleOf } from "@/lib/rbac";
import { getActor } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { approveRequest, dismissRequest } from "@/features/vendors/services/vendors";
import { requestVendor } from "@/features/work/services/vendorRequest";

/** The demonstration follows the server's rules for a request for a new vendor (tests/unit/vendorRequests.test.ts). */
const as = (role: string) => { appStore.set({ role }); return getActor().name; };
const tasks = (role: string) => { as(role); return actionableFor(role).tasks.filter((t) => t.kind === "vendor-request").map((t) => t.title); };
const mine = (role: string) => { as(role); return (actionableFor(role).vendorRequests ?? []).map((q) => [q.name, q.status]); };
const heard = (role: string) => demoNoticesFor(roleOf(role).person).map((n) => n.text);
const ask = (role: string, name: string, crit = "Medium") => { as(role); return requestVendor({ name, cat: "Cloud", crit, reason: "Synthetic purpose", data: false }); };
beforeEach(() => { VENDOR_REQS.splice(0); VENDOR_REQS_DECIDED.splice(0); });

describe("a request for a new vendor in the demonstration", () => {
  it("is told to and waits for the admins and owners, and is followed by the person who asked", async () => {
    const { id } = await ask("employee", "Example Analytics");
    for (const r of ["admin", "admin2", "owner"]) { expect(tasks(r), r).toEqual(["Decide vendor request: Example Analytics"]); expect(heard(r).filter((x) => x.includes("Example Analytics"))).toHaveLength(1); }
    for (const r of ["employee", "analyst"]) { expect(tasks(r), r).toEqual([]); expect(heard(r).filter((x) => x.includes("Example Analytics"))).toEqual([]); }
    expect(mine("employee")).toEqual([["Example Analytics", "Pending"]]); expect(mine("admin")).toEqual([]);
    as("admin"); expect(await approveRequest(id)).toMatchObject({ ok: true, pending: false });
    expect(mine("employee")).toEqual([["Example Analytics", "Approved"]]); expect(tasks("owner")).toEqual([]);
    expect(heard("employee")).toContain("Your request for the vendor Example Analytics was approved.");
  });
  it("the person who declines their own request is not told what they did", async () => {
    const { id } = await ask("admin", "Example Ledger"); as("admin"); expect(await dismissRequest(id, "Not needed any more")).toMatchObject({ ok: true });
    expect(mine("admin")).toContainEqual(["Example Ledger", "Rejected"]); expect(heard("admin").filter((x) => x.includes("Example Ledger"))).toEqual([]);
  });
  it("never waits for the person who asked; a declined one keeps its state", async () => {
    const { id } = await ask("admin", "Example Hosting"); expect(tasks("admin")).toEqual([]); expect(tasks("admin2")).toHaveLength(1);
    as("admin2"); expect(await dismissRequest(id, "A similar vendor is in use")).toMatchObject({ ok: true });
    expect(mine("admin")).toEqual([["Example Hosting", "Rejected"]]); expect(heard("admin")).toContain("Your request for the vendor Example Hosting was declined: A similar vendor is in use.");
  });
});
