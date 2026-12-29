import { beforeEach, describe, expect, it, vi } from "vitest";
const calls: { path: string; method?: string }[] = [];
vi.mock("@/services/http", async (orig) => ({ ...(await orig<typeof import("@/services/http")>()), apiFetch: async (path: string, o?: { method?: string }) => { calls.push({ path, method: o?.method }); return { status: "Withdrawn" }; } }));
import { decidePlatformRequest } from "@/services/platform";
import { MFA_CHECKS } from "@/server/admin8";
import { body, world, type Who, type World } from "./identityHarness";

/* Customers & Usage, Requests: a request that needed no elevation to ask for needs none to withdraw. The list sends each withdrawal to the
   route the server keeps for it (GAP-080 for MFA resets), and only its requester can use it. Synthetic people only. */
let x: World; let sam: Who; let ravi: Who; let kit: Who;
beforeEach(async () => { calls.length = 0; x = world(); ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); sam = await x.staff("sam@platform.example", "Sam Hayes", "support"); kit = await x.staff("kit@platform.example", "Kit Moss", "support"); });
/** What the Requests list sends for this row, run against the server as `who`. */
async function withdraw(row: { id: string; kind: string }, who: Who) { calls.length = 0; await decidePlatformRequest(row.id, "withdraw", "", row.kind); return x.call(calls[0].method!, calls[0].path.slice(1), {}, who.cookie); }
const rows = async () => body<{ id: string; kind: string; status: string }[]>(await x.call("GET", "admin/approvals", {}, sam.cookie));

describe("withdrawing your own request from the Requests list", () => {
  it("support withdraws a log export and an MFA reset without an elevation; nobody else can", async () => {
    const casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]); await x.person("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]);
    expect((await x.call("POST", "admin/audit/export-requests", { what: "log", from: "2027-01-01", to: "2027-01-10", format: "csv", reason: "Monthly review of the platform log" }, sam.cookie)).status).toBe(202);
    expect((await x.call("POST", "admin/mfa/requests", { userId: casey.id, tenantId: x.NORTH, checks: [...MFA_CHECKS], reason: "Lost or replaced phone", details: "Called back on the number on file", ticket: "SEC-78", named: ravi.id }, sam.cookie)).status).toBe(202);
    const open = (await rows()).filter((r) => r.status === "Pending"); expect(open.map((r) => r.kind).sort()).toEqual(["mfa-reset-admin", "platform-audit-export"]);
    for (const r of open) { expect((await withdraw(r, kit)).status).toBe(403); expect((await withdraw(r, sam)).status, r.kind).toBe(200); }
    expect((await rows()).map((r) => r.status)).toEqual(["Withdrawn", "Withdrawn"]);
  });
  it("any other request keeps the elevated route", async () => {
    await decidePlatformRequest("r-1", "withdraw", "", "platform-company-suspend"); expect(calls[0].path).toBe("/admin/approvals/r-1/withdraw");
    await decidePlatformRequest("r-1", "reject", "Not needed now", "mfa-reset-admin"); expect(calls[1].path).toBe("/admin/approvals/r-1/reject");
  });
});
