import { beforeEach, describe, expect, it } from "vitest";
import { body, world, type Who, type World } from "./identityHarness";

/* A company's active Company Admins are told when Selvara changes its plan tier or the settings it locks (SOD_MATRIX sections 2 and 24):
   once, when the change has applied, without who decided it or why. Synthetic people and companies only. */
let x: World; let ravi: Who; let erin: Who; let casey: Who; let kit: Who;
beforeEach(async () => {
  x = world(); ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); erin = await x.staff("erin@platform.example", "Erin Hale", "super");
  casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"], [x.CONTOSO, "admin"]); kit = await x.member("kit@northwind.example", "Kit Moss", [x.NORTH, "employee"]); x.outbox.length = 0;
});
const ask = async (tier: string, locks: Record<string, string> = {}) => { const ref = (await x.d.plat.companies("", x.w.clock)).find((c) => c.id === x.NORTH)!.ref;
  const r = await x.call("POST", `admin/companies/${ref}/governance`, { tier, locks, reason: "Synthetic reason: the regulator asked", ticket: "OPS-48" }, ravi.cookie); expect(r.status).toBe(202); return body<{ id: string }>(r).id; };
const decide = async (id: string, d: "approve" | "reject") => expect((await x.call("POST", `admin/approvals/${id}/${d}`, { reason: "Checked with the account team" }, erin.cookie)).status).toBe(200);
const told = (who: Who) => x.told(who.id, /^Selvara changed/);

describe("a change of a company's plan tier or locks", () => {
  it("is told to its active admins, once, in that company, with the old and the new tier and where to read it", async () => {
    const id = await ask("regulated", { "risk.maxAcceptanceMonths": "Required by the regulator" }); expect(told(casey)).toEqual([]);
    await decide(id, "approve");
    expect(told(casey)).toEqual([expect.objectContaining({ tenantId: x.NORTH, link: "/ws/team/governance", text: "Selvara changed the plan tier of Northwind Test from Standard to Regulated, and locks 1 setting. Read what applies now in Team & Rules, Governance." })]);
    expect(told(kit)).toEqual([]);
    const mail = x.outbox.filter((m) => m.to === casey.email); expect(mail).toHaveLength(1); expect(mail[0].subject).toBe("Northwind Test: Selvara changed your plan tier"); expect(mail[0].text).toContain("/ws/team/governance?company=northwind");
    for (const t of [mail[0].text, told(casey)[0].text]) expect(t).not.toMatch(/Ravi|Erin|regulator|account team/);
    expect((await x.call("POST", `admin/approvals/${id}/approve`, { reason: "Checked with the account team" }, ravi.cookie)).status).not.toBe(200); expect(told(casey)).toHaveLength(1);
  });
  it("a company that cannot be read once the change has applied never turns the decision into an error", async () => {
    const id = await ask("regulated"); const was = x.d.plat.companies.bind(x.d.plat); const apply = x.d.plat.decideApproval.bind(x.d.plat);
    x.d.plat.decideApproval = async (...a) => { const out = await apply(...a); x.d.plat.companies = async () => { throw new Error("the database is busy"); }; return out; };
    await decide(id, "approve"); x.d.plat.companies = was; expect((await x.d.plat.companyGovernance("", x.NORTH)).tier).toBe("regulated");
  });
  it("is kept as a notice while the company is suspended, and no email goes", async () => {
    const id = await ask("regulated"); x.dir.companies.get(x.NORTH)!.status = "Suspended"; await decide(id, "approve");
    expect(told(casey)).toHaveLength(1); expect(x.outbox.filter((m) => m.to === casey.email)).toEqual([]);
  });
  it("is told when only the locks change, and never when it is rejected", async () => {
    await decide(await ask("regulated"), "reject"); expect(told(casey)).toEqual([]); expect(x.outbox.filter((m) => m.to === casey.email)).toEqual([]);
    await decide(await ask("standard", { "risk.maxAcceptanceMonths": "Required by the regulator" }), "approve");
    expect(told(casey).map((n) => n.text)).toEqual(["Selvara changed which settings it locks for Northwind Test: 1 locked now. Read what applies now in Team & Rules, Governance."]);
    expect(x.outbox.filter((m) => m.to === casey.email).map((m) => m.subject)).toEqual(["Northwind Test: Selvara changed your locked settings"]);
  });
});
