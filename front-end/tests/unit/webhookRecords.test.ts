import { beforeEach, describe, expect, it } from "vitest";
import { eventOf, refsOf, seal } from "@/server/ws/webhooks";
import { engagement } from "./engagementFixture";

/* Outgoing webhooks: every event the guide names is delivered, once, with the ids of the records it is about and never a name
   (docs/guides/workflows/api.md section 8). Synthetic data only; nothing leaves the test. */
const EVENTS = ["control.failed", "audit.completed", "risk.updated", "access.revoked"];
let f: Awaited<ReturnType<typeof engagement>>; let sent: { event: string; action: string; records: string[] }[]; let raw: string[];
beforeEach(async () => {
  f = await engagement(); sent = []; raw = []; const { co, jordan } = f;
  co.d.hooks = { resolve: async (u) => ({ url: new URL(u), address: "198.51.100.9", family: 4 }), post: async (_t, body) => { raw.push(body); const b = JSON.parse(body); sent.push({ event: b.event, ...b.data }); return { status: 200, ms: 1 }; } };
  await co.ws.tx({ id: jordan.id, name: jordan.name, role: "admin", tenantId: co.id, ip: "" }, co.clock, (t) => t.insert("webhook", "WH-1", { id: "WH-1", url: "https://hooks.example.com/grc", events: EVENTS, status: "Active", approved: true, createdBy: jordan.name, createdById: jordan.id, secret: seal(co.d.secret, "whsec_test"), lastDelivery: "", failures: 0 }));
});
const clear = () => { sent.length = 0; raw.length = 0; };
const test = async (name: string, control = "IAM-1") => (await f.co.post<{ id: string }>(f.jordan, "tests", { name, control })).id;
const put = (kind: string, id: string, data: Record<string, unknown>) => f.co.ws.tx({ id: f.jordan.id, name: f.jordan.name, role: "admin", tenantId: f.co.id, ip: "" }, f.co.clock, (t) => t.insert(kind, id, data));

describe("a failed control", () => {
  it("a failed test is one delivery with the test and the controls it covers, also when its name holds a colon", async () => {
    const id = await test("Backup: restore works"); clear();
    await f.co.post(f.casey, `tests/${id}/result`, { result: "Fail", note: "Two of five restores failed" });
    expect(sent).toEqual([{ event: "control.failed", action: "test.result.recorded", records: [id, "IAM-1"] }]);
  });
  it("a note that says Fail on another result is no failure", async () => {
    const id = await test("Restore: weekly"); clear();
    await f.co.post(f.casey, `tests/${id}/result`, { result: "Needs data", note: "Nothing to check: Fail by default is not used" }); expect(sent).toEqual([]);
  });
  it("a check that already fails and is linked to a control announces the control", async () => {
    await put("test", "AT-1-okta-mfa", { id: "AT-1-okta-mfa", name: "Okta: multi-factor", source: "Okta", controls: [], logic: "x", result: "Fail", cadence: "Daily (integration)", last: "", items: [], syncedAt: f.co.clock }); clear();
    await f.co.post(f.jordan, "integrations/checks/AT-1-okta-mfa/link", { controlId: "IAM-1", on: true });
    expect(sent).toEqual([{ event: "control.failed", action: "control.status.followed-tests", records: ["IAM-1"] }]);
  });
});
describe("a completed audit", () => {
  it("is delivered also while an auditor has access", async () => {
    const { co, jordan, aud, morgan } = f; await f.grant(morgan); clear();
    await co.post(jordan, `audits/${aud}/auditor-access/end`, { reason: "The certification body issued its report" });
    expect(sent).toEqual([{ event: "audit.completed", action: "audit.auditor.access.ended", records: [aud] }]);
  });
  it("access that ends on an engagement that stays open is no completion", () => { expect(eventOf("audit.auditor.access.ended", "AUD-01 ISO: access of Morgan Blake ended")).toBeNull(); });
});
describe("a changed risk", () => {
  it("is delivered when it is edited and when its owner changes, each once", async () => {
    const { co, jordan, owen, casey } = f; const { id } = await co.post<{ id: string }>(jordan, "risks", { title: "Key person leaves", cat: "Operational", l: 3, i: 3, treat: "Mitigate", ownerId: owen.id }); clear();
    await co.post(jordan, `risks/${id}/edit`, { title: "A key person leaves" });
    expect(sent).toEqual([{ event: "risk.updated", action: "risk.edited", records: [id] }]); clear();
    await co.post(jordan, `risks/${id}/owner`, { ownerId: casey.id, reason: "Moved to another team" });
    expect(sent).toEqual([{ event: "risk.updated", action: "risk.owner.changed", records: [id] }]);
  });
});
describe("revoked access", () => {
  it("names the grant by its id, never the person or the system", async () => {
    const { co, jordan, priya } = f; await put("grant", "G-7", { id: "G-7", user: priya.name, userId: priya.id, system: "Vault", level: "Read", since: "2026-01-01" }); clear();
    await co.post(jordan, "access/grants/G-7/revoke", { reason: "No longer needed for the work" });
    expect(sent).toEqual([{ event: "access.revoked", action: "access.revoked", records: ["G-7"] }]); expect(raw[0]).not.toMatch(/Priya|Vault/);
  });
});
it("the id of an integration's check is read whole", () => { expect(refsOf("AT-12-okta-mfa Okta covers IAM-1 and RK-03")).toEqual(["AT-12-okta-mfa", "IAM-1", "RK-03"]); });
