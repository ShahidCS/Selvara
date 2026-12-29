import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { Vendor } from "@/server/ws/vendors";
import { vendorGateRenewalNeeded, vendorGateStands, vendorStatusAfterAssessment } from "@/lib/rulesWs";
import { totpAt } from "@/lib/totp";

/* Raising a vendor whose gate is Approved to Critical (lib/rulesWs.ts vendorGateRenewalNeeded): the gate is approved again by the Critical
   number of people, under its usual rules, and the vendor stays in use, marked, until it is decided. Through `handle`, as /api runs it.
   Synthetic people, companies and vendors only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
const post = (cookie: string, path: string, body: Record<string, unknown> = {}) => call("POST", `ws/${path}`, body, cookie);
const body = <T,>(r: Res) => r.body as T;
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await totpAt(secret, clock) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example.test", "owner", "Owen Hart"); const taylor = await member("taylor@acme.example.test", "owner", "Taylor Reed");
  const ana = await member("ana@acme.example.test", "analyst", "Ana Silva"); const vee = await member("vee@vendorco.example.test", "vendor", "Vee Contact");
  return { jordan, casey, owen, taylor, ana, vee };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
type VData = { vendors: Vendor[]; requests: unknown[]; approvals: { id: string; kind: string }[]; questionnaires: { id: string; status: string }[] };
const vdata = async (cookie: string) => body<VData>(await call("GET", "ws/data/vendors", {}, cookie));
const vendor = async (cookie: string, id = "V-001") => (await vdata(cookie)).vendors.find((v) => v.id === id)!;
const add = (cookie: string, tier = "High", name = "Ledgerly") => post(cookie, "vendors", { name, tier, data: false });
const assess = (cookie: string, outcome = "Approved, continue", id = "V-001") => post(cookie, `vendors/${id}/reassessments`, { score: "80", outcome });
const gate = (cookie: string, decision = "Approved", reason = "Failed the sanctions screening") => post(cookie, "vendors/V-001/gate", decision === "Blocked" ? { decision, reason } : { decision });
const reopen = (cookie: string, reason = "The screening hit was a false match") => post(cookie, "vendors/V-001/gate/reopen", { reason });
const decide = (cookie: string, id: string, decision = "approve") => post(cookie, `four-eyes/${id}/${decision}`, { reason: "Checked the documents" });

const sub = async (cookie: string) => body<{ public: { subprocessors?: { name: string }[] } }>(await call("GET", "ws/data/trust", {}, cookie)).public.subprocessors!.map((x) => x.name);
const open = async (cookie: string, kind: string) => (await vdata(cookie)).approvals.filter((a) => a.kind === kind);
const told = (id: string) => store.notices.filter((n) => n.userId === id && /raised to the Critical tier/.test(n.text));
const tier = async (asker: string, approver: string, to: string) => {
  expect((await post(asker, "vendors/V-001/tier", { tier: to })).status).toBe(200);
  expect((await decide(approver, (await open(asker, "vendor.tier"))[0].id)).status).toBe(200);
};
/** A Low vendor that receives personal data, its gate approved by one other person, then raised to Critical: Casey asks, Owen approves. */
async function raised(from = "Low") {
  const x = await team(); await post(x.jordan.cookie, "vendors", { name: "Ledgerly", tier: from, data: true });
  expect((await gate(x.casey.cookie)).status).toBe(200); expect(await vendor(x.casey.cookie)).toMatchObject({ gate: "Approved", status: "Active" });
  await tier(x.casey.cookie, x.owen.cookie, "Critical"); return x;
}

describe("a vendor in use is raised to Critical", () => {
  it("its gate waits for approval again, it stays in use and marked, it is audited, and every active admin and owner is told", async () => {
    const { jordan, casey, owen, taylor, ana } = await raised(); const v = await vendor(casey.cookie);
    expect(v).toMatchObject({ tier: "Critical", gate: "Pending", status: "Active", gateRenewal: { from: "Low", requestedBy: "Casey Morgan", approvedBy: "Owen Hart" } });
    expect(log("vendor.gate.renewal_required").map((x) => x.target)).toEqual(["Ledgerly: raised from Low to Critical, so its approved gate is pending again (3 people); it stays in use meanwhile"]);
    for (const u of [jordan, casey, owen, taylor]) expect(told(u.id), u.id).toMatchObject([{ link: "/ws/vendors/V-001" }]);
    expect(told(ana.id)).toEqual([]); expect(await sub(casey.cookie)).toEqual(["Ledgerly"]); // still a sub-processor in use
  });
  it("the gate takes the Critical number of people and its usual rules; there is one request at a time", async () => {
    const { jordan, casey, owen, taylor } = await raised();
    expect((await gate(jordan.cookie)).status).toBe(403); // added the vendor
    expect((await gate(casey.cookie)).body).toMatchObject({ pending: true }); expect((await gate(owen.cookie)).status).toBe(400);
    const list = await open(casey.cookie, "vendor.gate") as { id: string; title?: string; needs?: number }[]; expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ needs: 2, title: "Approve the onboarding gate again for Ledgerly, raised to Critical (in use; a rejection blocks the gate)" });
    for (const u of [casey, jordan]) expect((await decide(u.cookie, list[0].id)).status).toBe(403);
    expect((await decide(owen.cookie, list[0].id)).status).toBe(200); expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "Active" });
    expect((await decide(taylor.cookie, list[0].id)).status).toBe(200); const v = await vendor(casey.cookie);
    expect(v).toMatchObject({ gate: "Approved", status: "Active" }); expect(v.gateRenewal).toBeUndefined();
  });
  it("a rejection blocks the gate with its reason and ends the use; a withdrawn request leaves it in use and waiting", async () => {
    const { casey, owen } = await raised(); await gate(casey.cookie); let id = (await open(casey.cookie, "vendor.gate"))[0].id;
    expect((await decide(casey.cookie, id, "withdraw")).status).toBe(200); expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "Active", gateRenewal: { from: "Low" } });
    await gate(casey.cookie); id = (await open(casey.cookie, "vendor.gate"))[0].id;
    expect((await post(owen.cookie, `four-eyes/${id}/reject`, { reason: "No recent assurance report" })).status).toBe(200); const v = await vendor(casey.cookie);
    expect(v).toMatchObject({ gate: "Blocked", status: "In review", gateReason: "The new approval as a Critical vendor was rejected: No recent assurance report" }); expect(v.gateRenewal).toBeUndefined();
    expect(log("vendor.gate.blocked").at(-1)!.target).toContain("No recent assurance report"); expect(await sub(casey.cookie)).toEqual([]);
    await reopen(casey.cookie); expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "In review" }); // a first approval from here
  });
  it("a first approval that is rejected leaves the gate Pending, as before", async () => {
    const { jordan, casey, owen } = await team(); await add(jordan.cookie, "Critical"); await gate(casey.cookie);
    await post(owen.cookie, `four-eyes/${(await open(casey.cookie, "vendor.gate"))[0].id}/reject`, { reason: "Documents are missing" });
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "Needs evidence" });
  });
  it("lowering the tier and raising it again reopens the gate each time; other changes, and a gate that is not Approved, do not", async () => {
    const { casey, owen, taylor } = await raised(); await gate(casey.cookie); const id = (await open(casey.cookie, "vendor.gate"))[0].id;
    for (const u of [owen, taylor]) await decide(u.cookie, id);
    await tier(casey.cookie, owen.cookie, "Low"); expect(await vendor(casey.cookie)).toMatchObject({ tier: "Low", gate: "Approved" });
    await tier(casey.cookie, owen.cookie, "High"); expect((await vendor(casey.cookie)).gate).toBe("Approved"); expect(log("vendor.gate.renewal_required")).toHaveLength(1);
    await tier(casey.cookie, owen.cookie, "Critical"); expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "Active", gateRenewal: { from: "High" } }); expect(log("vendor.gate.renewal_required")).toHaveLength(2);
    // blocked meanwhile, then raised once more: nothing is reopened by itself
    await gate(casey.cookie, "Blocked"); await tier(casey.cookie, owen.cookie, "Low"); await tier(casey.cookie, owen.cookie, "Critical");
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Blocked", status: "In review" }); expect(log("vendor.gate.renewal_required")).toHaveLength(2);
  });
  it("an assessment while it waits keeps the vendor in use, unless it escalates", async () => {
    const { casey, ana } = await raised(); expect((await assess(ana.cookie)).status).toBe(200); expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "Active" });
    expect((await assess(ana.cookie, "Escalate, remediation required")).status).toBe(200); expect((await vendor(casey.cookie)).status).toBe("In review");
  });
  it("a vendor that is not in use when it is raised keeps its status, and nothing says it stays in use", async () => {
    const { jordan, casey, owen, ana } = await team(); await add(jordan.cookie); await gate(casey.cookie); await assess(ana.cookie, "Escalate, remediation required");
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Approved", status: "In review" }); await tier(casey.cookie, owen.cookie, "Critical");
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "In review", gateRenewal: { from: "High" } });
    expect(log("vendor.gate.renewal_required").map((x) => x.target)).toEqual(["Ledgerly: raised from High to Critical, so its approved gate is pending again (3 people); its status stays In review"]);
    expect(told(owen.id).map((n) => n.text)).toEqual(["Ledgerly was raised to the Critical tier. Its status stays In review, and its onboarding gate must be approved again by 3 people. Request approval on the vendor's page."]);
    await gate(casey.cookie); expect((await open(casey.cookie, "vendor.gate"))[0]).toMatchObject({ title: "Approve the onboarding gate again for Ledgerly, raised to Critical (in review; a rejection blocks the gate)" });
  });
  it("reopening a gate removes an earlier renewal: the vendor needs a first approval again", async () => {
    const { casey, owen, ana } = await raised(); await gate(casey.cookie); await post(owen.cookie, `four-eyes/${(await open(casey.cookie, "vendor.gate"))[0].id}/reject`, { reason: "No recent assurance report" });
    const rec = (d.ws as MemoryWsStore).rows.get(`${ACME}\u0000vendor\u0000V-001`)!; (rec.data as Vendor).gateRenewal = { at: "2026-01-05", from: "Low", requestedBy: "Casey Morgan", approvedBy: "Owen Hart" };
    expect((await reopen(casey.cookie)).status).toBe(200); expect((await vendor(casey.cookie)).gateRenewal).toBeUndefined(); expect(await sub(casey.cookie)).toEqual([]);
    expect((await assess(ana.cookie)).status).toBe(200); expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "In review" });
  });
  it("a renewal from before the gate was reopened counts for nothing; one after it does", async () => {
    const { casey, ana } = await raised(); const data = (d.ws as MemoryWsStore).rows.get(`${ACME}\u0000vendor\u0000V-001`)!.data as Vendor;
    Object.assign(data, { status: "In review", gateRenewal: { ...data.gateRenewal!, at: "2026-01-05" }, gateReopened: { by: "Casey Morgan", byId: casey.id, at: "2026-02-10", reason: "The screening hit was a false match" } });
    expect(await sub(casey.cookie)).toEqual([]); expect((await assess(ana.cookie)).status).toBe(200); expect((await vendor(casey.cookie)).status).toBe("In review");
    data.gateRenewal!.at = "2026-03-01"; const now = (d.ws as MemoryWsStore).rows.get(`${ACME}\u0000vendor\u0000V-001`)!.data as Vendor; now.gateRenewal!.at = "2026-03-01"; expect(await sub(casey.cookie)).toEqual(["Ledgerly"]);
  });
  it("the rules", () => {
    expect(vendorGateRenewalNeeded("Approved", "High", "Critical")).toBe(true);
    for (const [g, f, t] of [["Pending", "High", "Critical"], ["Blocked", "High", "Critical"], [undefined, "High", "Critical"], ["Approved", "Critical", "Critical"], ["Approved", "Low", "High"]] as const) expect(vendorGateRenewalNeeded(g, f, t)).toBe(false);
    expect([{ gate: "Approved" }, { gate: "Pending", gateRenewal: { at: "2026-03-01" } }, { gate: "Pending" }, { gate: "Blocked", gateRenewal: { at: "2026-03-01" } }, {}].map(vendorGateStands)).toEqual([true, true, false, false, false]);
    const at = (renewal: string, reopened: string) => ({ gate: "Pending", gateRenewal: { at: renewal }, gateReopened: { at: reopened } });
    expect([at("2026-01-05", "2026-02-10"), at("2026-02-10", "2026-02-10"), at("2026-03-01", "2026-02-10")].map(vendorGateStands)).toEqual([false, true, true]);
    expect(vendorStatusAfterAssessment({ gate: "Pending" }, "Approved, continue")).toBe("In review"); expect(vendorStatusAfterAssessment({ gate: "Pending", gateRenewal: { at: "2026-03-01" } }, "Approved, continue")).toBe("Active");
    expect(vendorStatusAfterAssessment(at("2026-01-05", "2026-02-10"), "Approved, continue")).toBe("In review");
  });
});
