import { NO_VENDOR_LEAD, deciderBase, decidesByDuty } from "@/lib/duties";
import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, ROUTES, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { approversFor, assertApprovers } from "@/server/ws/common";
import type { Deps } from "@/server/types";
import type { Actionable } from "@/lib/actionable";
import type { Vendor } from "@/server/ws/vendors";
import { FOUR_EYES_DECIDED_IN, vendorActiveOnApproval, vendorAssessBlock, vendorAssessedBy, vendorManageBlock } from "@/lib/rulesWs";
import { modAllowed } from "@/lib/rbac";
import { totpAt } from "@/lib/totp";

/* Follow-ups of 2026-12-25: BP-023 (a blocked gate can be reopened), BP-024 (a risk's content is edited on screen), BP-025 (overdue vendors in
   My Work), BP-026 (Active only behind an approved gate) and BP-027 (a risk analyst assesses vendors and decides nothing), through `handle`
   as /api runs it. Synthetic people, companies and vendors only. */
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
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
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
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
type VData = { vendors: Vendor[]; requests: unknown[]; portalContacts: unknown[]; approvals: { id: string; kind: string }[]; questionnaires: { id: string; status: string }[] };
const vdata = async (cookie: string) => body<VData>(await call("GET", "ws/data/vendors", {}, cookie));
const vendor = async (cookie: string, id = "V-001") => (await vdata(cookie)).vendors.find((v) => v.id === id)!;
const add = (cookie: string, tier = "High", name = "Ledgerly") => post(cookie, "vendors", { name, tier, data: false });
const assess = (cookie: string, outcome = "Approved, continue", id = "V-001") => post(cookie, `vendors/${id}/reassessments`, { score: "80", outcome });
const gate = (cookie: string, decision = "Approved", reason = "Failed the sanctions screening") => post(cookie, "vendors/V-001/gate", decision === "Blocked" ? { decision, reason } : { decision });
const reopen = (cookie: string, reason = "The screening hit was a false match") => post(cookie, "vendors/V-001/gate/reopen", { reason });
const decide = (cookie: string, id: string, decision = "approve") => post(cookie, `four-eyes/${id}/${decision}`, { reason: "Checked the documents" });
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const ASSESSOR = "Segregation of duties: you recorded an assessment of this vendor, so a different admin or owner must approve its onboarding gate.";
const BLOCKED = "The onboarding gate is blocked. Reopen the gate with a reason before it can be approved.";

describe("a Critical gate request needs enough people who could approve it", () => {
  const status = (id: string, s: "Active" | "Suspended") => { dir.memberships.find((m) => m.userId === id)!.status = s; };
  it("refused when fewer active admins and owners are left than it needs, not counting the requester, who added or assessed the vendor, or anyone suspended", async () => {
    const { jordan, casey, owen, taylor } = await team(); await add(jordan.cookie, "Critical"); await assess(owen.cookie); // 3 people: 2 approvals
    expect(err(await gate(casey.cookie))).toBe("This needs approval from 2 other people, and only 1 active person could approve it now. Resume or invite an admin or owner first, or ask for fewer approvers.");
    status(taylor.id, "Suspended"); expect(await gate(casey.cookie)).toMatchObject({ status: 400, body: { error: "Nobody could approve this: it needs an active admin or owner other than you who did not request, add or assess this vendor. Resume or invite one first." } });
    expect(log("vendor.gate.approval_requested")).toHaveLength(0); expect((await vdata(casey.cookie)).approvals).toEqual([]);
    expect((await gate(casey.cookie, "Blocked")).status).toBe(200); // blocking needs nobody else
  });
  it("accepted, and approved, in a company where exactly enough people are left", async () => {
    const { jordan, casey, owen, taylor } = await team(); await add(jordan.cookie, "Critical");
    expect((await gate(casey.cookie)).status).toBe(200); const a = (await vdata(casey.cookie)).approvals[0];
    for (const u of [owen, taylor]) expect((await decide(u.cookie, a.id)).status).toBe(200);
    expect((await vendor(casey.cookie)).gate).toBe("Approved");
  });
  it("a company that asks for two people needs one other: accepted with one left, refused with none", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
    await d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.insert("company-settings", "vendors", { criticalPeople: 2 })); // Vendor settings: two people
    const ana = await member("ana@acme.example.test", "admin", "Ana Silva"); await add(ana.cookie, "Critical"); status(ana.id, "Suspended");
    status(casey.id, "Suspended"); expect((await gate(jordan.cookie)).status).toBe(400);
    status(casey.id, "Active"); expect((await gate(jordan.cookie)).status).toBe(200);
    expect((await decide(casey.cookie, (await vdata(jordan.cookie)).approvals[0].id)).status).toBe(200); expect((await vendor(jordan.cookie)).gate).toBe("Approved");
  });
  it("a tier change and a waiver are refused when nobody else could approve them: no other active admin or owner, or on the Regulated plan only an analyst with the duty", async () => {
    const { jordan, casey, owen, taylor, ana } = await team(); await add(owen.cookie, "High"); const NOBODY = "Nobody could approve this: it needs an active admin or owner other than you who did not request or add this vendor. Resume or invite one first.";
    const asks = () => Promise.all([post(casey.cookie, "vendors/V-001/tier", { tier: "Low" }), post(casey.cookie, "vendors/V-001/waivers", { type: "SOC 2", reason: "Report due next month", expires: day(60) })]);
    status(jordan.id, "Suspended"); status(taylor.id, "Suspended"); for (const r of await asks()) expect(r).toMatchObject({ status: 400, body: { error: NOBODY } });
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); dir.memberships.find((m) => m.userId === ana.id)!.duties = ["compliance_lead"];
    for (const r of await asks()) expect(r).toMatchObject({ status: 400, body: { error: NO_VENDOR_LEAD } });
    expect((await vdata(casey.cookie)).approvals).toEqual([]);
    dir.govPlatform.delete(ACME); status(jordan.id, "Active"); for (const r of await asks()) expect(r.status).toBe(200);
  });
  it("a Critical vendor request is refused when fewer people are left than it needs", async () => {
    const { jordan, casey, owen, taylor } = await team(); const q = { id: "VR-90", name: "Lumen Test", crit: "Critical", cat: "Data", status: "Pending", requester: "Owen Hart", requesterId: owen.id, at: day(0) };
    await d.ws.tx({ id: owen.id, name: "Owen Hart", role: "owner", tenantId: ACME, ip: "" }, clock, (t) => t.insert("vendor-request", "VR-90", q));
    const ask = () => post(casey.cookie, "vendor-requests/VR-90/approve", {}); status(taylor.id, "Suspended");
    expect(err(await ask())).toMatch(/^This needs approval from 2 other people, and only 1 active person/); expect((await vdata(jordan.cookie)).approvals).toEqual([]);
    status(taylor.id, "Active"); expect((await ask()).status).toBe(200);
  });
  it("an assessment from before the member id was kept leaves its assessor out too, by name, as the decision does", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan"); const ana = await member("ana@acme.example.test", "admin", "Ana Silva");
    const me = { id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "" };
    await d.ws.tx(me, clock, (t) => t.insert("company-settings", "vendors", { criticalPeople: 2 })); await add(ana.cookie, "Critical"); await assess(casey.cookie);
    await d.ws.tx(me, clock, async (t) => { const x = (await t.get<Vendor>("vendor", "V-001"))!; for (const a of x.data.reassessments) delete a.recordedById; await t.update("vendor", "V-001", x.data, x.version); });
    expect(await gate(jordan.cookie)).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^Nobody could approve this/) } }); expect((await vdata(jordan.cookie)).approvals).toEqual([]);
    const owen = await member("owen@acme.example.test", "owner", "Owen Hart"); expect((await gate(jordan.cookie)).status).toBe(200); const a = (await vdata(jordan.cookie)).approvals[0];
    expect((await decide(casey.cookie, a.id)).status).toBe(403); expect((await decide(owen.cookie, a.id)).status).toBe(200); expect((await vendor(jordan.cookie)).gate).toBe("Approved");
  });
  it("on the Regulated plan a Compliance Lead counts; a Risk Analyst with the duty and a company admin without it do not", async () => {
    const { jordan, casey, owen, taylor, ana } = await team(); const eligible = () => approversFor(d, { id: casey.id, name: "Casey Morgan", role: "admin", tenantId: ACME, ip: "", tier: "regulated" }, "vendors", { kind: "vendor.gate", approverRoles: ["admin", "owner"] });
    status(taylor.id, "Suspended"); expect((await eligible()).map((m) => m.id)).toEqual([owen.id]);
    dir.memberships.find((m) => m.userId === ana.id)!.duties = ["compliance_lead"]; expect((await eligible()).map((m) => m.id)).toEqual([owen.id]);
    dir.memberships.find((m) => m.userId === ana.id)!.role = "employee"; const now = await eligible(); expect(now.map((m) => m.id).sort()).toEqual([ana.id, owen.id].sort());
    const me = { id: casey.id, name: "Casey Morgan", role: "admin", tenantId: ACME, ip: "", tier: "regulated" as const }; const x = { kind: "vendor.gate", needs: 1, none: "none" };
    expect(() => assertApprovers(me, now, { ...x, forbid: [owen.id, jordan.id] })).not.toThrow(); expect(() => assertApprovers(me, now, { ...x, forbid: [owen.id, ana.id] })).toThrow(/^No Compliance Lead/);
    // some could approve, but too few: the way out names people who count on this plan, never one more Company Admin
    const few = { ...x, forbid: [ana.id], needs: 2 }; const start = "This needs approval from 2 other people, and only 1 active person could approve it now.";
    expect(() => assertApprovers(me, now, few)).toThrow(`${start} Invite or resume a Process Owner, or give a colleague who is not a Risk Analyst the Compliance Lead duty in Team & Rules › Duties, or ask for fewer approvers.`);
    expect(() => assertApprovers(me, now, { ...few, kind: "assistant.agent.recertify" })).toThrow(`${start} Resume or invite an admin or owner first, or ask for fewer approvers.`);
    expect(() => assertApprovers({ ...me, tier: "standard" }, now, few)).toThrow(`${start} Resume or invite an admin or owner first, or ask for fewer approvers.`);
  });
});

describe("BP-023: a blocked gate", () => {
  it.each(["Critical", "High", "Medium", "Low"])("%s: approval is refused until an admin or owner reopens it with a reason; the history stays", async (tier) => {
    const { jordan, casey, ana } = await team(); await add(jordan.cookie, tier);
    await post(casey.cookie, "vendors/V-001/certificates", { type: "ISO 27001", expires: day(200) });
    await post(ana.cookie, "vendors/V-001/findings", { title: "No pen test on file", sev: "High" }); await assess(ana.cookie);
    expect(err(await reopen(casey.cookie))).toBe("Only a blocked onboarding gate can be reopened.");
    expect((await gate(casey.cookie, "Blocked")).status).toBe(200);
    expect(await gate(casey.cookie)).toMatchObject({ status: 400, body: { error: BLOCKED } });
    expect(err(await reopen(casey.cookie, "too short"))).toBe("Give a reason of at least 10 characters for reopening.");
    expect((await reopen(ana.cookie)).status).toBe(403);
    expect((await reopen(casey.cookie)).status).toBe(200);
    const v = await vendor(casey.cookie);
    expect(v).toMatchObject({ gate: "Pending", status: "In review", gateReopened: { by: "Casey Morgan", reason: "The screening hit was a false match", blocked: "Failed the sanctions screening" } });
    expect([v.certs.length, v.findings.length, v.reassessments.length]).toEqual([1, 1, 1]);
    const e = log("vendor.gate.reopened"); expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ target: "Ledgerly; reason: The screening hit was a false match; it was blocked because: Failed the sanctions screening", recordKind: "vendor", recordId: "V-001", changes: { gate: { from: "Blocked", to: "Pending" } } });
    expect((await gate(casey.cookie)).body).toMatchObject({ pending: tier === "Critical" });
  });
  it("a block withdraws a pending Critical approval, and that approval stays withdrawn after the gate is reopened", async () => {
    const { jordan, casey, owen } = await team(); await add(jordan.cookie, "Critical"); await gate(casey.cookie);
    const a = (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate")!;
    await gate(owen.cookie, "Blocked"); await reopen(owen.cookie);
    expect((await decide(owen.cookie, a.id)).status).not.toBe(200); expect((await vendor(casey.cookie)).gate).toBe("Pending");
  });
});

describe("BP-026: Active only behind an approved gate", () => {
  it("an assessment leaves a vendor In review while its gate is Pending or Blocked, and Active once it is Approved", async () => {
    const { jordan, casey, owen } = await team(); await add(jordan.cookie);
    expect((await assess(owen.cookie)).body).toMatchObject({ status: "In review" });
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending", status: "In review" });
    await gate(casey.cookie, "Blocked"); await assess(owen.cookie); expect((await vendor(casey.cookie)).status).toBe("In review");
    await reopen(casey.cookie); await gate(casey.cookie);
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Approved", status: "Active" }); // assessed, nothing outstanding
    await assess(owen.cookie, "Escalate, remediation required"); expect((await vendor(casey.cookie)).status).toBe("In review");
    await assess(owen.cookie); expect((await vendor(casey.cookie)).status).toBe("Active");
  });
  it("approving the gate does not make a vendor Active while its assessment escalates or a questionnaire waits for answers", async () => {
    const { jordan, casey, owen, vee } = await team(); await add(jordan.cookie);
    await assess(owen.cookie, "Escalate, remediation required"); await gate(casey.cookie);
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Approved", status: "In review" });
    await post(jordan.cookie, "vendors", { name: "Northgate", tier: "Low", data: false }); await assess(owen.cookie, "Approved, continue", "V-002");
    await post(owen.cookie, "vendors/V-002/questionnaire", { contactId: vee.id });
    await post(casey.cookie, "vendors/V-002/gate", { decision: "Approved" });
    expect(await vendor(casey.cookie, "V-002")).toMatchObject({ gate: "Approved", status: "In review" });
  });
  it("the rule on records without the new fields", () => {
    expect(vendorActiveOnApproval({ status: "Needs evidence" }, false)).toBe(true);
    expect(vendorActiveOnApproval({ status: "In review" }, false)).toBe(false);
    expect(vendorActiveOnApproval({ status: "In review", gateReopened: {} }, false)).toBe(true);
    expect(vendorActiveOnApproval({ status: "In review", reassessments: [{ outcome: "Approved, continue" }] }, true)).toBe(false);
  });
});

describe("BP-027: a risk analyst assesses vendors and decides nothing", () => {
  /** The vendor actions of the server open to a risk analyst. Every other one is refused: a new vendor route is refused until it is listed here. */
  const ASSESS = ["POST ws/vendors/:id/findings", "POST ws/vendors/:id/reassessments", "POST ws/vendors/:id/questionnaire", "POST ws/vendors/:id/questionnaire/email", "POST ws/vendor-questionnaires/:id/link"];
  const fill = (k: string) => k.replace("ws/vendors/:id", "ws/vendors/V-001").replace("ws/vendor-questionnaires/:id", "ws/vendor-questionnaires/VQ-1").replace("ws/vendor-requests/:id", "ws/vendor-requests/VR-01").replace(/:\w+/g, "x");
  it.each(["standard", "regulated"] as const)("on the %s plan every vendor action not listed is refused, on the server", async (tier) => {
    dir.govPlatform.set(ACME, { tier, locks: {} });
    const { jordan, ana, vee } = await team(); await add(jordan.cookie);
    await post(jordan.cookie, "vendors/V-001/questionnaire", { contactId: vee.id });
    const writes = Object.keys(ROUTES).filter((k) => /^(POST|PUT|PATCH|DELETE) ws\/vendor/.test(k) && k !== "POST ws/vendor-requests"); // that one is My Work's
    expect(writes.length).toBeGreaterThan(20); for (const k of ASSESS) expect(writes).toContain(k);
    const before = JSON.stringify(await vendor(jordan.cookie));
    for (const k of writes.filter((x) => !ASSESS.includes(x))) { const [m, p] = fill(k).split(" "); expect((await call(m, p, {}, ana.cookie)).status, k).toBe(403); }
    expect(JSON.stringify(await vendor(jordan.cookie))).toBe(before);
    for (const k of ASSESS) { const [m, p] = fill(k).split(" "); expect((await call(m, p, {}, ana.cookie)).status, k).not.toBe(403); }
  });
  it("sends a questionnaire, records a finding and an assessment; other roles below owner cannot", async () => {
    const { jordan, ana, vee } = await team(); const eve = await member("eve@acme.example.test", "employee", "Eve Member"); await add(jordan.cookie);
    expect((await post(ana.cookie, "vendors/V-001/questionnaire", { contactId: vee.id })).status).toBe(200);
    expect((await post(ana.cookie, "vendors/V-001/findings", { title: "No pen test on file", sev: "High" })).status).toBe(200);
    expect((await assess(ana.cookie)).status).toBe(200);
    expect((await vendor(jordan.cookie)).reassessments[0]).toMatchObject({ recordedBy: "Ana Silva", recordedById: ana.id });
    expect((await assess(eve.cookie)).status).toBe(403); expect((await assess(vee.cookie)).status).toBe(403);
    for (const r of ["employee", "auditor", "vendor", "viewer", "billing", ""]) { expect(vendorAssessBlock(r), r).not.toBeNull(); expect(modAllowed(r, "ws", "vendors", true), r).toBe(false); }
    expect(vendorManageBlock("analyst")).toBe("Not permitted: vendor decisions requires admin or owner.");
  });
  it("sees the vendors and their gate, tier and waiver approvals, not the vendor requests, portal contacts or authenticator resets", async () => {
    const { jordan, casey, ana } = await team(); await add(jordan.cookie, "Critical"); await gate(casey.cookie);
    await post(casey.cookie, "vendor-requests", { name: "Spam Tools", reason: "Trial of a new tool", crit: "Critical" });
    const rq = (await vdata(jordan.cookie)).requests[0] as { id: string }; await post(jordan.cookie, `vendor-requests/${rq.id}/approve`);
    expect((await vdata(jordan.cookie)).approvals.map((a) => a.kind).sort()).toEqual(["vendor.gate", "vendor.request.critical"]);
    const x = await vdata(ana.cookie);
    expect(x.vendors).toHaveLength(1); expect(x.requests).toEqual([]); expect(x.portalContacts).toEqual([]); expect(x.approvals.map((a) => a.kind)).toEqual(["vendor.gate"]);
    expect((await decide(ana.cookie, x.approvals[0].id)).status).toBe(403);
    expect(FOUR_EYES_DECIDED_IN["vendor.gate"] ?? "vendors").toBe("vendors");
  });
  it("whoever recorded an assessment never approves the gate: directly, as the initiator, or as an approver", async () => {
    const { jordan, casey, owen, taylor } = await team(); await add(jordan.cookie); await member("pat@acme.example.test", "admin", "Pat Quinn"); // two are left who could approve V-002
    await assess(casey.cookie);
    expect(await gate(casey.cookie)).toMatchObject({ status: 403, body: { error: "Segregation of duties: you recorded an assessment of this vendor, so a different admin or owner must approve its onboarding gate." } });
    expect((await gate(owen.cookie)).status).toBe(200);
    await post(jordan.cookie, "vendors", { name: "Core Ledger", tier: "Critical", data: false }); await assess(taylor.cookie, "Approved, continue", "V-002");
    expect((await post(taylor.cookie, "vendors/V-002/gate", { decision: "Approved" })).status).toBe(403);
    expect((await post(casey.cookie, "vendors/V-002/gate", { decision: "Approved" })).status).toBe(200);
    const a = (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate")!;
    expect((await decide(taylor.cookie, a.id)).status).toBe(403); // excluded by the request itself
  });
  it("nor when the assessment is recorded while the approval is open", async () => {
    const { jordan, casey, owen, taylor } = await team(); await post(jordan.cookie, "vendors", { name: "Core Ledger", tier: "Critical", data: false });
    await gate(casey.cookie); const a = (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate")!;
    const no = "Segregation of duties: you are approving this vendor's onboarding gate, so a different person must record the assessment.";
    expect(err(await assess(casey.cookie))).toBe(no); // started it
    await decide(owen.cookie, a.id); expect(err(await assess(owen.cookie))).toBe(no); // voted
    await assess(taylor.cookie); // not a party to it yet, and so no longer an approver
    const r = await decide(taylor.cookie, a.id); expect(r.status).toBe(403); expect(err(r)).toBe(ASSESSOR);
    expect(await vendor(casey.cookie)).toMatchObject({ gate: "Pending" });
  });
  it("an assessor's vote is refused at once, whatever its order: the task leaves their My Work and the others can still approve", async () => {
    const { jordan, casey, owen, taylor } = await team(); const pat = await member("pat@acme.example.test", "admin", "Pat Quinn");
    await post(jordan.cookie, "vendors", { name: "Core Ledger", tier: "Critical", data: false }); await gate(casey.cookie);
    type Ap = { id: string; kind: string; forbid: string[]; approvals: unknown[] };
    const ap = async () => (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate") as Ap; const id = (await ap()).id;
    const offered = async (c: string) => body<Actionable>(await call("GET", "ws/data/actionable", {}, c)).tasks.some((t) => t.id === `approval:${id}`);
    expect(await offered(taylor.cookie)).toBe(true);
    expect((await assess(taylor.cookie)).status).toBe(200); expect((await assess(taylor.cookie)).status).toBe(200);
    expect(await offered(taylor.cookie)).toBe(false); expect(await offered(owen.cookie)).toBe(true);
    expect((await ap()).forbid).toContain("Taylor Reed"); // the screens' buttons read this list
    const e = log("approval.vendor.gate.excluded"); expect(e).toHaveLength(1); expect(e[0]).toMatchObject({ actor: "Taylor Reed", recordKind: "vendor", recordId: "V-001" });
    for (const x of ["approve", "reject"]) expect(await decide(taylor.cookie, id, x)).toMatchObject({ status: 403, body: { error: ASSESSOR } });
    expect((await ap()).approvals).toHaveLength(0);
    expect((await decide(owen.cookie, id)).body).toMatchObject({ status: "Pending" }); expect((await decide(pat.cookie, id)).body).toMatchObject({ status: "Approved" });
    expect((await vendor(casey.cookie)).gate).toBe("Approved");
  });
  it("nor on a request whose own list does not name the assessor (an assessment from before the rule, kept by name only)", async () => {
    const { jordan, casey, taylor } = await team(); await post(jordan.cookie, "vendors", { name: "Core Ledger", tier: "Critical", data: false }); await gate(casey.cookie);
    await d.ws.tx(sys(), clock, async (t) => { const r = (await t.get<Vendor>("vendor", "V-001"))!; r.data.reassessments.push({ at: day(0), by: "Taylor Reed", recordedBy: "Taylor Reed", score: 80, outcome: "Approved, continue" }); await t.update("vendor", "V-001", r.data, r.version); });
    const a = (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate")!;
    expect(await decide(taylor.cookie, a.id)).toMatchObject({ status: 403, body: { error: ASSESSOR } });
  });
  it("on the Regulated plan, not even an analyst who decides by the Compliance Lead duty approves the gate of a vendor they assessed", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
    const { jordan, casey, ana } = await team(); dir.memberships.find((m) => m.userId === ana.id)!.duties = ["compliance_lead"];
    await add(jordan.cookie, "Critical"); await assess(ana.cookie);
    expect((await gate(ana.cookie)).status).toBe(403); expect((await gate(casey.cookie)).status).toBe(200);
    const a = (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate")!;
    expect((await decide(ana.cookie, a.id)).status).toBe(403); expect((await vendor(casey.cookie)).gate).toBe("Pending");
  });
  it("on the Regulated plan, an analyst who also holds Compliance Lead approves nothing about a vendor, assessed by them or not", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
    const { jordan, casey, ana } = await team(); dir.memberships.find((m) => m.userId === ana.id)!.duties = ["compliance_lead"];
    await add(jordan.cookie, "Critical"); expect((await gate(casey.cookie)).status).toBe(200);
    const a = (await vdata(casey.cookie)).approvals.find((x) => x.kind === "vendor.gate")!;
    expect((await decide(ana.cookie, a.id)).status).toBe(403); expect((await vendor(casey.cookie)).gate).toBe("Pending");
    for (const k of ["vendor.gate", "vendor.tier", "vendor.waiver", "vendor.request.critical", "vendor.settings.critical-approvers"]) {
      expect(deciderBase("analyst", ["compliance_lead"], "regulated", k, ["admin", "owner"]), k).toBe("analyst");
      expect(decidesByDuty("analyst", ["compliance_lead"], "regulated", k, ["admin", "owner"]), k).toBe(false);
    }
    // the duty still decides the rest of the programme, and vendors for a colleague with another role
    expect(deciderBase("analyst", ["compliance_lead"], "regulated", "issue.close", ["admin", "owner"])).toBe("admin");
    expect(deciderBase("employee", ["compliance_lead"], "regulated", "vendor.gate", ["admin", "owner"])).toBe("admin");
  });
  it("an assessment recorded before the recorder's id was kept is matched by name", () => {
    expect(vendorAssessedBy({ reassessments: [{ recordedBy: "Casey Morgan" }] }, { id: "u1", name: "Casey Morgan" })).toBe(true);
    expect(vendorAssessedBy({ reassessments: [{ recordedBy: "Casey Morgan", recordedById: "u2" }] }, { id: "u1", name: "Casey Morgan" })).toBe(false);
    expect(vendorAssessedBy({}, { id: "u1", name: "Casey Morgan" })).toBe(false);
  });
  it("has no other way in: no API key, no AI Assistant, no vendor rules, no Trust Center", async () => {
    const { ana } = await team();
    expect((await post(ana.cookie, "api-keys", { name: "Vendor sync", scopes: ["vendors"] })).status).toBe(403);
    const ask = Object.keys(ROUTES).filter((k) => /^POST ws\/(assistant|trust)/.test(k) && !k.endsWith("/file")); // an upload is refused by its content type first expect(ask.length).toBeGreaterThan(3);
    for (const k of ask) expect((await call("POST", fill(k).slice(5), {}, ana.cookie)).status, k).toBe(403);
    expect((await call("GET", "ws/data/vendor-settings", {}, ana.cookie)).status).not.toBe(200);
  });
});

describe("BP-025: overdue vendors in My Work", () => {
  it("are a task for the company admins and for an owner or analyst who requested the vendor; not when blocked", async () => {
    const { jordan, casey, owen, taylor, ana } = await team(); await add(jordan.cookie, "Critical");
    const put = (id: string, over: object) => d.ws.tx(sys(), clock, (t) => t.insert("vendor", id, { id, name: `Vendor ${id}`, cat: "Cloud", tier: "High", score: 70, status: "Active", gate: "Approved", nextReview: day(-9), certs: [], findings: [], monitoring: [], apps: [], reassessments: [], ...over }));
    await put("V-901", { requestedById: ana.id }); await put("V-902", { gate: "Blocked" }); await put("V-903", { requestedById: owen.id, nextReview: day(0) });
    const mine = async (c: string) => body<Actionable>(await call("GET", "ws/data/actionable", {}, c)).tasks.filter((t) => t.kind === "vendor-review");
    for (const c of [jordan, casey, ana]) expect(await mine(c.cookie)).toEqual([{ id: "vendor-review:V-901", kind: "vendor-review", title: "Reassess vendor V-901 Vendor V-901", detail: "High tier, reassessment overdue", path: "/ws/vendors/V-901", due: day(-9), decision: false, sev: "High" }]);
    expect(await mine(owen.cookie)).toEqual([]); expect(await mine(taylor.cookie)).toEqual([]);
    await assess(ana.cookie, "Approved, continue", "V-901"); expect(await mine(ana.cookie)).toEqual([]); // the assessment moves the date
  });
});

describe("BP-024: a risk's content is edited on screen", () => {
  type R = { id: string; title: string; desc: string; cat: string; treat: string; status: string; review: string; approvedBy?: string; lastEditedBy: string; history: { a: string }[] };
  const risk = async (c: string, id: string) => body<{ risks: R[] }>(await call("GET", "ws/data/risk", {}, c)).risks.find((r) => r.id === id)!;
  const edit = (c: string, id: string, b: Record<string, unknown>) => post(c, `risks/${id}/edit`, b);
  async function setup() {
    const t = await team(); await post(t.jordan.cookie, "controls/adopt", { ids: ["GOV-1"] });
    const id = body<{ id: string }>(await post(t.ana.cookie, "risks", { title: "Ransomware on file shares", desc: "First text", cat: "Technology", treat: "Mitigate", ownerId: t.owen.id, l: 3, i: 3, rl: 2, ri: 2 })).id;
    await post(t.ana.cookie, `risks/${id}/controls`, { controlId: "GOV-1" });
    return { ...t, id };
  }
  const patch = (id: string, over: object) => d.ws.tx(sys(), clock, async (t) => { const r = (await t.get<object>("risk", id))!; await t.update("risk", id, { ...r.data, ...over }, r.version); });
  it("changes the fields given, with the values before and after in the audit log and the editor on the record", async () => {
    const { ana, casey, id } = await setup();
    expect((await edit(casey.cookie, id, { title: "Ransomware on shared drives", desc: "Second text", cat: "Operational", treat: "Transfer" })).body).toMatchObject({ ok: true, reviewReset: false });
    expect(await risk(ana.cookie, id)).toMatchObject({ title: "Ransomware on shared drives", desc: "Second text", cat: "Operational", treat: "Transfer", lastEditedBy: "Casey Morgan" });
    expect(log("risk.edited")[0]).toMatchObject({ target: `${id}: title, description, category, treatment changed`, recordKind: "risk", recordId: id,
      changes: { title: { from: "Ransomware on file shares", to: "Ransomware on shared drives" }, desc: { from: "First text", to: "Second text" }, cat: { from: "Technology", to: "Operational" }, treat: { from: "Mitigate", to: "Transfer" } } });
    expect((await edit(ana.cookie, id, { desc: "" })).status).toBe(200); expect(await risk(ana.cookie, id)).toMatchObject({ title: "Ransomware on shared drives", desc: "" });
  });
  it("shows where a long description changed", async () => {
    const { ana, id } = await setup(); const long = "a".repeat(500);
    await edit(ana.cookie, id, { desc: `${long} one` }); await edit(ana.cookie, id, { desc: `${long} two` });
    const c = log("risk.edited").at(-1)!.changes!.desc as { from: string; to: string };
    expect(c.from).toMatch(/^…a{39} one$/); expect(c.to).toMatch(/^…a{39} two$/);
  });
  it("refuses bad values, an unchanged form, a closed risk and a role that does not edit risks", async () => {
    const { ana, casey, vee, id } = await setup();
    for (const [b, msg] of [[{ title: "" }, "Risk title is required."], [{ title: "x".repeat(81) }, "Risk title: 80 characters at most (this one has 81)."], [{ cat: "Weather" }, "Choose a category from the list."],
      [{ treat: "Ignore" }, "Choose a treatment from the list."], [{}, "Nothing was changed."], [{ title: "Ransomware on file shares" }, "Nothing was changed."]] as const) expect(await edit(ana.cookie, id, b), msg).toMatchObject({ status: 400, body: { error: msg } });
    expect((await edit(vee.cookie, id, { desc: "Another text" })).status).toBe(403);
    await patch(id, { title: "y".repeat(120) }); expect((await edit(ana.cookie, id, { desc: "Keeps an older long title" })).status).toBe(200);
    await patch(id, { status: "Closed" }); expect((await edit(casey.cookie, id, { desc: "Another text" })).status).toBe(403);
    expect(log("risk.edited")).toHaveLength(1);
  });
  it("sends an approved risk back to Draft, and is refused while the review or an acceptance waits for a decision", async () => {
    const { ana, casey, id } = await setup(); await post(ana.cookie, `risks/${id}/submit`);
    expect(await edit(casey.cookie, id, { desc: "Changed while submitted" })).toMatchObject({ status: 400, body: { error: "The risk is awaiting approval. Decide the review first." } });
    expect((await post(casey.cookie, `risks/${id}/approve`)).status).toBe(200);
    expect((await edit(ana.cookie, id, { cat: "Compliance" })).body).toMatchObject({ reviewReset: true });
    const r = await risk(ana.cookie, id); expect(r).toMatchObject({ review: "Draft", cat: "Compliance" }); expect(r.approvedBy).toBeUndefined();
    expect(log("risk.review.reset").at(-1)!.target).toContain("category changed after approval by Casey Morgan");
await patch(id, { rl: 4, ri: 5, review: "Approved" });
    const acc = await post(casey.cookie, `risks/${id}/accept`, { why: "The Board accepted this exposure for the quarter", until: day(30), board: { ref: "BRD-2027-04", date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" } });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    expect(err(await edit(ana.cookie, id, { desc: "Changed while accepting" }))).toBe("An acceptance of this risk is awaiting a decision. Decide or withdraw it first.");
  });
  it("Accept is entered and left only through the acceptance and reopen routes", async () => {
    const { ana, id } = await setup();
    expect(err(await edit(ana.cookie, id, { treat: "Accept" }))).toBe("Accept is recorded through the acceptance workflow, not by changing the treatment.");
    await patch(id, { status: "Accepted", treat: "Accept", acceptance: { by: "Board / CEO", at: day(0), until: day(90), note: "Within appetite", comp: "", recordedBy: "Casey Morgan", recordedById: "x", score: 4 } });
    expect(err(await edit(ana.cookie, id, { treat: "Mitigate" }))).toBe("This risk's treatment is Accept, which changes only when the accepted risk is reopened.");
    expect((await edit(ana.cookie, id, { desc: "Clearer wording" })).status).toBe(200);
    expect(await risk(ana.cookie, id)).toMatchObject({ status: "Accepted", treat: "Accept", desc: "Clearer wording" });
    expect((await post(ana.cookie, `risks/${id}/reopen`, { reason: "The context changed" })).status).toBe(200);
    expect((await edit(ana.cookie, id, { treat: "Avoid" })).status).toBe(200);
  });
});
