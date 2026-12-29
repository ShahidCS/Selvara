import { beforeEach, describe, expect, it } from "vitest";
import { createAdminApproval } from "@/lib/adminApprovals";
import { approvals } from "@/lib/approvals";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { endElevation, startElevation } from "@/lib/elevation";
import { appStore } from "@/lib/store";
import { requestedText } from "@/lib/requestReason";
import { decidedBy } from "@/components/kit/serverRequests";
import { body, error, world, type Who, type World } from "./identityHarness";

/* What the record of a platform request holds: why it was asked and its ticket in the platform's own log (SOD_MATRIX section 1, principle 2),
   who rejected it, and what amount its title names. Synthetic people, companies and amounts only. */
let x: World; let ravi: Who; let erin: Who;
const WHY = { reason: "Synthetic reason: the contract ended", ticket: "OPS-4411" };
beforeEach(async () => { x = world(); ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); erin = await x.staff("erin@platform.example", "Erin Hale", "super"); });
const co = async (id = x.NORTH) => (await x.d.plat.companies("", x.w.clock)).find((c) => c.id === id)!;
const asked = (kind: string) => x.log(`approval.${kind}.requested`).map((e) => e.target);
type Row = { id: string; kind: string; title: string; status: string; reason: string | null; rejectedBy?: string; votes: { by: string }[] };
const list = async (cookie = ravi.cookie) => body<Row[]>(await x.call("GET", "admin/approvals", {}, cookie));
const account = (over: Record<string, unknown> = {}) => x.call("POST", "admin/billing/accounts", { tenantId: x.NORTH, plan: "Professional", cycle: "Monthly", currency: "USD", country: "US", method: "Invoice and bank transfer", contactName: "Accounts Team", contactEmail: "accounts@northwind.example", address: "1 Test Street", ...WHY, ...over }, ravi.cookie);
const invoice = async () => { expect((await account()).status).toBe(200); await x.call("POST", "admin/billing/issue", { upTo: new Date(x.w.clock).toISOString().slice(0, 10) }, ravi.cookie);
  return body<{ invoices: { id: string; total: number }[] }>(await x.call("GET", "admin/billing", {}, ravi.cookie)).invoices[0]; };

describe("the platform log of a request", () => {
  it("names the ticket once and the reason", () => {
    expect(requestedText("Close company acme; ticket OPS-1", { reason: "The contract ended", ticket: "OPS-1" })).toBe("Close company acme; ticket OPS-1; reason: The contract ended");
    expect(requestedText("Override Test: 2 per USD", { reason: "Agreed", ticket: "OPS-1", details: "a note" })).toBe("Override Test: 2 per USD; ticket OPS-1; reason: Agreed");
    expect(requestedText("Close company acme; ticket OPS-12", { ticket: "OPS-1" })).toBe("Close company acme; ticket OPS-12; ticket OPS-1");
    expect(requestedText("Create company acme", {})).toBe("Create company acme");
  });
  it("holds both for a closure, a voided invoice and an erasure", async () => {
    expect((await x.call("POST", "admin/closures", { ref: (await co()).ref, ...WHY }, ravi.cookie)).status).toBe(202);
    const inv = await invoice(); expect((await x.call("POST", `admin/billing/invoices/${inv.id}/void`, WHY, ravi.cookie)).status).toBe(202);
    const casey = await x.person("casey@left.example", "Casey Morgan");
    expect((await x.call("POST", "admin/erasures", { email: "casey@left.example", ...WHY }, ravi.cookie)).status).toBe(202); expect(casey).toBeTruthy();
    for (const kind of ["platform-company-close", "billing.void", "platform-account-erase"]) {
      const t = asked(kind); expect(t, kind).toHaveLength(1); expect(t[0]).toContain(`; reason: ${WHY.reason}`); expect(t[0].split(WHY.ticket)).toHaveLength(2);
    }
  });
  it("never holds the person's name or address in a reason about their erasure", async () => {
    await x.person("casey@left.example", "Casey Morgan"); const ask = (reason: string) => x.call("POST", "admin/erasures", { email: "casey@left.example", ticket: "OPS-1", reason }, ravi.cookie);
    for (const reason of ["Casey Morgan asked for it by letter", "Asked for by morgan, casey in a letter", "Letter from Casey@Left.example of today"]) { const r = await ask(reason); expect(r.status, reason).toBe(400); expect(error(r)).toMatch(/Leave the person's name and address out/); }
    const ok = await ask("The person asked for it by letter"); expect(ok.status).toBe(202); const id = body<{ id: string }>(ok).id;
    expect((await x.call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the letter from Casey Morgan" }, erin.cookie)).status).toBe(400);
    expect((await x.call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the letter and the ticket" }, erin.cookie)).status).toBe(200);
    expect(JSON.stringify(x.store.auditLog.filter((e) => /eras/.test(e.action)))).not.toMatch(/Casey Morgan|casey@left/i);
  });
  it("holds the reason in the demonstration too", () => {
    approvals.set({ list: [] }); appStore.set({ role: "super" }); expect(startElevation("super", "Customer change agreed on a call", 15, "OPS-77")).toMatchObject({ ok: true });
    try {
      createAdminApproval({ kind: "test-admin.request", title: "Close company Test Co", subject: "t", payload: { reason: WHY.reason }, ticket: WHY.ticket });
      const e = ADMIN_AUDIT.filter((a) => a.action === "approval.test-admin.request.requested.reason"); expect(e).toHaveLength(1);
      expect(JSON.stringify(e[0])).toContain(`ticket ${WHY.ticket}; reason: ${WHY.reason}`);
    } finally { approvals.set({ list: [] }); endElevation("ended"); appStore.set({ role: "admin" }); }
  });
});

describe("who rejected a request", () => {
  it("is in the platform's list, and not in what the request asks for", async () => {
    const id = body<{ id: string }>(await x.call("POST", `admin/companies/${(await co()).ref}/suspend`, { reason: WHY.reason }, ravi.cookie)).id;
    expect((await list())[0].rejectedBy).toBeUndefined();
    expect((await x.call("POST", `admin/approvals/${id}/reject`, { reason: "The customer paid this morning" }, erin.cookie)).status).toBe(200);
    expect((await list())[0]).toMatchObject({ status: "Rejected", rejectedBy: "Erin Hale", reason: "The customer paid this morning", votes: [] });
  });
  it("is in the company's list, also when Selvara decided", async () => {
    const jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]); const kit = await x.member("kit@northwind.example", "Kit Moss", [x.NORTH, "admin"]);
    const invite = async (who: Who, email: string) => body<{ id: string }>(await x.call("POST", "team/invitations", { email, role: "admin" }, who.cookie)).id;
    const id = await invite(jordan, "new.admin@northwind.example"); expect((await x.call("POST", `team/approvals/${id}/reject`, { reason: "Not needed any more" }, kit.cookie)).status).toBe(200);
    const mine = async (who: Who) => body<Row[]>(await x.call("GET", "team/approvals", {}, who.cookie));
    expect((await mine(jordan))[0]).toMatchObject({ status: "Rejected", rejectedBy: "Kit Moss" });
    const sam = await x.member("sam@contoso.example", "Sam Hayes", [x.CONTOSO, "admin"]); const solo = await invite(sam, "second@contoso.example");
    expect((await x.call("POST", `admin/assisted-requests/${solo}/reject`, { reason: "Could not confirm this person" }, erin.cookie)).status).toBe(200);
    expect((await mine(sam))[0]).toMatchObject({ status: "Rejected", rejectedBy: "Selvara platform staff" });
  });
});

describe("the Decided by column", () => {
  it("names who approved, who rejected, and points to the log for a rejection that does not say", () => {
    expect(decidedBy({ status: "Approved", votes: [{ by: "Erin Hale", at: 1, reason: "Checked" }] })).toBe("Erin Hale");
    expect(decidedBy({ status: "Rejected", votes: [], rejectedBy: "Erin Hale" })).toBe("Erin Hale");
    expect(decidedBy({ status: "Rejected", votes: [] })).toBe("See the audit log"); expect(decidedBy({ status: "Pending", votes: [] })).toBe("");
  });
});

describe("the title of a billing request", () => {
  it("names the amount asked for, and separately what was already applied without a second person", async () => {
    const inv = await invoice(); const credit = (amount: number) => x.call("POST", `admin/billing/invoices/${inv.id}/credit`, { amount, ...WHY }, ravi.cookie);
    expect((await credit(600)).status).toBe(200); expect((await credit(500)).status).toBe(202);
    const t = (await list()).find((a) => a.kind === "billing.credit")!.title;
    expect(t).toMatch(/^Credit 500\.00 USD on /); expect(t).toMatch(/, with 600\.00 USD already applied without a second person$/); expect(t).not.toMatch(/about|1,100/);
  });
});
