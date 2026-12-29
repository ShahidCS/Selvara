import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { ROLES } from "@/lib/rbac";
import { WS_AUDIT } from "@/lib/audit";
import { approvals, getApproval } from "@/lib/approvals";
import { decideApproval } from "@/lib/approvalKit";
import { addCert, addFinding, changeTier, createVendor, reassess, reopenGate, requestWaiver, sendQuestionnaire, setGate } from "@/features/vendors/services/vendors";
import { vendorRules } from "@/services/vendorSettings";
import { acceptRisk, addAction, cancelAction, changeRiskOwner, decideBoardEvidence, editRisk, mapControl, saveScores, submitRisk, syncBoardEvidence, toggleAction, unmapControl, withdrawBoardEvidence } from "@/features/risk/services/risks";
import { applyImport, importDiffRows, type Parsed } from "@/features/risk/import/convert";
import { demoNoticesFor } from "@/lib/demoNotices";
import { RISK_EDIT_ACCEPT_PENDING } from "@/lib/rulesWs";
import { getActor } from "@/lib/sod";
import { offboardPerson } from "@/services/people";

/* The in-browser demonstration follows the server's rules for BP-023, BP-024, BP-026 and BP-027 (tests/unit/bpVendorsRisk.test.ts).
   Personas from data/roles.json; synthetic data only. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const RISKS = clone(DATA.risks); const VENDORS = clone(DATA.vendors);
const as = (role: string) => appStore.set({ role });
const reset = () => { DATA.risks = clone(RISKS); DATA.vendors = clone(VENDORS); approvals.set({ list: [] }); as("admin"); };
beforeEach(reset); afterEach(reset);
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const add = async (name: string, tier = "High") => { as("admin"); const r: any = await createVendor({ name, cat: "Cloud", tier, data: false } as any); expect(r.ok).toBe(true); return DATA.vendors.find((v: any) => v.name === name) as any; };
const A = { score: "80", outcome: "Approved, continue", by: "" };
const reassessAs = async (role: string, id: string) => { as(role); expect(await reassess(id, A)).toMatchObject({ ok: true }); };

describe("vendors in the demonstration", () => {
  it("a Critical gate request is refused when suspended people leave too few who could approve it", async () => {
    const v = await add("Test Ledger", "Critical"); const people = clone(DATA.people); as("owner");
    try {
      for (const name of ROLES.filter((r) => /^(admin|owner)/.test(r.id) && r.tenant).map((r) => r.person)) DATA.people.push({ name, suspended: { at: 1, reason: "Checked" } } as any);
      expect(await setGate(v.id, "Approved")).toMatchObject({ ok: false, msg: expect.stringMatching(/^(Nobody could approve this|This needs approval from)/) }); expect(approvals.get().list).toEqual([]);
    } finally { DATA.people = people; }
    expect(await setGate(v.id, "Approved")).toMatchObject({ ok: true, pending: true });
  });
  it("BP-023: a block needs a reason, a blocked gate is not approved, and reopening needs a reason and keeps the history", async () => {
    const v = await add("Test Ledger"); as("admin2");
    expect(await setGate(v.id, "Blocked", "short")).toEqual({ ok: false, msg: "Give a reason of at least 10 characters for blocking." });
    expect(await reopenGate(v.id, "A long enough reason")).toEqual({ ok: false, msg: "Only a blocked onboarding gate can be reopened." });
    await addFinding(v.id, { title: "No pen test", sev: "High" }); expect(await setGate(v.id, "Blocked", "Failed the screening")).toMatchObject({ ok: true });
    expect(await setGate(v.id, "Approved")).toEqual({ ok: false, msg: "The onboarding gate is blocked. Reopen the gate with a reason before it can be approved." });
    expect(await reopenGate(v.id, "short")).toMatchObject({ ok: false });
    as("analyst"); await expect(reopenGate(v.id, "The screening was a false match")).rejects.toThrow();
    as("admin2"); const n = logged("vendor.gate.reopened").length;
    expect(await reopenGate(v.id, "The screening was a false match")).toMatchObject({ ok: true });
    expect(v).toMatchObject({ gate: "Pending", status: "In review" }); expect(v.findings).toHaveLength(1); expect(logged("vendor.gate.reopened")).toHaveLength(n + 1);
    expect(await setGate(v.id, "Approved")).toMatchObject({ ok: true }); expect(v.gate).toBe("Approved");
  });
  it("BP-023: a block withdraws a pending Critical approval", async () => {
    const v = await add("Test Core", "Critical"); as("admin2"); await setGate(v.id, "Approved"); const ap = v.gatePending;
    as("owner"); await setGate(v.id, "Blocked", "Failed the screening");
    expect(getApproval(ap)?.status).toBe("Withdrawn"); expect(v.gatePending).toBeUndefined();
  });
  it("BP-026 and BP-027: an analyst's assessment leaves the vendor In review until the gate is approved, by someone who did not assess", async () => {
    const v = await add("Test Assess"); as("analyst");
    expect(await sendQuestionnaire(v.id)).toMatchObject({ ok: true }); expect(await addFinding(v.id, { title: "No pen test", sev: "High" })).toMatchObject({ ok: true });
    expect(await reassess(v.id, A)).toMatchObject({ ok: true, status: "In review" });
    for (const f of [() => setGate(v.id, "Approved"), () => setGate(v.id, "Blocked", "Failed the screening"), () => addCert(v.id, { type: "ISO 27001", expires: "2027-12-01" }), () => changeTier(v.id, "Low"),
      () => requestWaiver(v.id, { type: "ISO 27001", reason: "A long enough reason", expires: "2027-12-01", approver: "Casey Morgan" } as any)]) await expect((async () => f())()).rejects.toThrow(/Not permitted/);
    as("owner"); await reassess(v.id, A); await expect(setGate(v.id, "Approved")).rejects.toThrow(/you recorded an assessment of this vendor/);
    as("admin2"); await setGate(v.id, "Approved"); expect(v).toMatchObject({ gate: "Approved", status: "Active" });
  });
  it("BP-027: on a Critical vendor an assessor cannot approve, and whoever started the approval cannot assess", async () => {
    const v = await add("Test Critical", "Critical"); as("owner"); await reassess(v.id, A); const rules = vendorRules.get();
    as("admin2"); expect(await setGate(v.id, "Approved")).toEqual({ ok: false, msg: "This needs approval from 2 other people, and only 1 active person could approve it now. Resume or invite an admin or owner first, or ask for fewer approvers." });
    vendorRules.set({ criticalPeople: 2 }); await setGate(v.id, "Approved"); const ap = v.gatePending; vendorRules.set(rules);
    await expect(reassess(v.id, A)).rejects.toThrow(/you are approving this vendor's onboarding gate/);
    as("owner"); await expect((async () => decideApproval(ap, "approve", "Checked the documents"))()).rejects.toThrow();
    expect(v.gate).toBe("Pending");
  });
  it("BP-027: an assessment recorded while the approval is open takes the assessor off it before any vote", async () => {
    const v = await add("Test Order", "Critical"); as("admin2"); await setGate(v.id, "Approved"); const ap = v.gatePending;
    as("owner"); const n = logged("approval.vendor.gate.excluded").length; expect(await reassess(v.id, A)).toMatchObject({ ok: true }); await reassess(v.id, A);
    expect(logged("approval.vendor.gate.excluded")).toHaveLength(n + 1);
    await expect((async () => decideApproval(ap, "approve", "Checked the documents"))()).rejects.toThrow(/Segregation of duties/);
    expect(getApproval(ap)).toMatchObject({ status: "Pending", approvals: [] });
  });
  it("a vendor in use that is raised to Critical stays in use while its gate is approved again; a rejection blocks it", async () => {
    const v = await add("Test Raise"); as("admin2"); await setGate(v.id, "Approved"); expect(v).toMatchObject({ gate: "Approved", status: "Active" });
    const people = ROLES.filter((r) => /^(admin|owner)/.test(r.id) && r.tenant).map((r) => r.person); const n = logged("vendor.gate.renewal_required").length;
    const raise = async () => { as("admin2"); await changeTier(v.id, "Critical"); const id = v.tierPending; as("owner"); await decideApproval(id, "approve", "Checked the documents"); };
    await raise(); expect(v).toMatchObject({ tier: "Critical", gate: "Pending", status: "Active", gateRenewal: { from: "High" } }); expect(logged("vendor.gate.renewal_required")).toHaveLength(n + 1);
    for (const p of people) expect(demoNoticesFor(p).some((x) => x.text.startsWith("Test Raise was raised to the Critical tier.") && x.path === `/ws/vendors/${v.id}`), p).toBe(true);
    as("admin2"); expect(await setGate(v.id, "Approved")).toMatchObject({ ok: true, pending: true }); const ap = v.gatePending; expect(getApproval(ap)!.title).toMatch(/raised to Critical \(in use; a rejection blocks the gate\)$/);
    expect(await setGate(v.id, "Approved")).toMatchObject({ ok: false }); // one request at a time
    await reassessAs("analyst", v.id); expect(v.status).toBe("Active");
    as("owner"); await decideApproval(ap, "reject", "No recent assurance report"); expect(v).toMatchObject({ gate: "Blocked", status: "In review", gateReason: "The new approval as a Critical vendor was rejected: No recent assurance report" }); expect(v.gateRenewal).toBeUndefined();
  });
  it("reopening a gate removes an earlier renewal", async () => {
    const v = await add("Test Reopen"); as("admin2"); await setGate(v.id, "Blocked", "Failed the screening"); v.gateRenewal = { at: "2026-01-05", from: "High", requestedBy: "Casey Morgan", approvedBy: "Owen Hart" };
    expect(await reopenGate(v.id, "The screening hit was a false match")).toMatchObject({ ok: true }); expect(v).toMatchObject({ gate: "Pending", status: "In review" }); expect(v.gateRenewal).toBeUndefined();
  });
  it("a vendor in review that is raised to Critical keeps its status, and the notice does not say that it is in use", async () => {
    const v = await add("Test Review"); as("admin2"); await setGate(v.id, "Approved"); as("analyst"); await reassess(v.id, { ...A, outcome: "Escalate, remediation required" }); expect(v).toMatchObject({ gate: "Approved", status: "In review" });
    as("admin2"); await changeTier(v.id, "Critical"); as("owner"); await decideApproval(v.tierPending, "approve", "Checked the documents"); expect(v).toMatchObject({ gate: "Pending", status: "In review", gateRenewal: { from: "High" } });
    expect(logged("vendor.gate.renewal_required").find((x) => x.target.startsWith("Test Review"))!.target).toMatch(/its status stays In review$/);
    const owner = ROLES.find((r) => r.id === "owner")!.person; expect(demoNoticesFor(owner).find((x) => x.text.startsWith("Test Review"))!.text).toContain("Its status stays In review, and its onboarding gate");
  });
  it("other roles assess nothing", async () => {
    const v = await add("Test Member"); as("employee"); await expect(reassess(v.id, A)).rejects.toThrow(); await expect(addFinding(v.id, { title: "x", sev: "Low" })).rejects.toThrow();
  });
});

describe("BP-024: editing a risk in the demonstration", () => {
  const put = (over: object) => { const r: any = { id: "RK-T1", title: "Test risk", desc: "First text", cat: "Technology", treat: "Mitigate", status: "Open", review: "Draft", owner: "A. Rivera", lastEditedBy: "A. Rivera", l: 2, i: 2, rl: 1, ri: 1, cl: 1, ci: 1, actions: [], linked: [], log: [], ...over }; DATA.risks.push(r); return r; };
  const F = { title: "Test risk", desc: "Second text", cat: "Operational", treat: "Transfer" };
  it("changes the content, returns an approved risk to Draft and logs the values before and after", async () => {
    const r = put({ review: "Approved", approvedBy: "Casey Morgan" }); as("analyst");
    expect(await editRisk("RK-T1", F)).toEqual({ ok: true, changed: ["desc", "cat", "treat"], reviewReset: true });
    expect(r).toMatchObject({ ...F, review: "Draft" });
    const line = logged("risk.edited").find((e) => e.target.startsWith("RK-T1"))!.target;
    expect(line).toContain("description: First text → Second text"); expect(line).toContain("treatment: Mitigate → Transfer");
  });
  it("is refused while the review or an acceptance is pending, for Accept, with nothing changed and for a role that does not edit risks", async () => {
    const r = put({ review: "Submitted" }); as("analyst");
    expect(await editRisk("RK-T1", F)).toEqual({ ok: false, msg: "The risk is awaiting approval. Decide the review first." });
    r.review = "Draft"; r.pendingAcceptance = { score: 1 }; expect(await editRisk("RK-T1", F)).toMatchObject({ ok: false, msg: expect.stringMatching(/awaiting a decision/) });
    delete r.pendingAcceptance; expect(await editRisk("RK-T1", { ...F, treat: "Accept" })).toMatchObject({ ok: false, msg: expect.stringMatching(/acceptance workflow/) });
    expect(await editRisk("RK-T1", { title: r.title, desc: r.desc, cat: r.cat, treat: r.treat })).toEqual({ ok: false, msg: "Nothing was changed." });
    r.treat = "Accept"; expect(await editRisk("RK-T1", F)).toMatchObject({ ok: false, msg: expect.stringMatching(/only when the accepted risk is reopened/) });
    r.treat = "Mitigate"; as("employee"); expect(await editRisk("RK-T1", F)).toMatchObject({ ok: false }); expect(r.desc).toBe("First text");
  });
});

describe("an acceptance that waits, in the demonstration", () => {
  const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  const put = () => { const r: any = { id: "RK-T2", title: "Core outage", desc: "", cat: "Technology", treat: "Mitigate", status: "Open", review: "Approved", owner: "A. Rivera", lastEditedBy: "A. Rivera", l: 5, i: 5, rl: 4, ri: 4, cl: 4, ci: 4,
    actions: [{ text: "Second site", owner: "A. Rivera", due: "", done: false }], linked: [DATA.controls[0].id], history: [] }; DATA.risks.push(r); return r; };
  const record = async () => { as("admin"); expect(await acceptRisk("RK-T2", { why: "The Board accepted this exposure for the year", until: day(60), comp: "", board: { ref: "BRD-2026-04", date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" } })).toMatchObject({ ok: true, pending: true }); };
  const nameOf = (role: string) => { as(role); return getActor().name; };
  it("nothing it rests on changes, an import leaves the risk as it is, and the recorder can withdraw it", async () => {
    const r = put(); await record(); const was = clone(r); const held = { ok: false, msg: RISK_EDIT_ACCEPT_PENDING };
    expect([await saveScores("RK-T2", { rl: 5 }), await mapControl("RK-T2", DATA.controls[1].id), await unmapControl("RK-T2", DATA.controls[0].id), await addAction("RK-T2", { text: "More", owner: "A. Rivera", due: "" }), await cancelAction("RK-T2", 0, "No longer needed here"),
      await changeRiskOwner("RK-T2", { name: "Casey Morgan" }, "Moves to another team"), await submitRisk("RK-T2")]).toEqual(Array(7).fill(held));
    const rows = [{ row: 2, result: "Update", title: r.title, id: r.id, _apply: { id: r.id, mode: "Update", title: r.title, cat: r.cat, owner: r.owner, l: 1, i: 1, rl: 1, ri: 1, treat: "Mitigate", status: "Open", due: "", controls: "" } }] as unknown as Parsed[];
    expect(importDiffRows(rows, undefined, undefined, "register.csv")[0]).toMatchObject({ kind: "waiting", changes: [] });
    expect(applyImport(rows, "register.csv", () => undefined)).toEqual({ nNew: 0, nUpd: 0, nWaiting: 1 }); expect(r).toEqual(was);
    expect(await withdrawBoardEvidence("RK-T2")).toEqual({ ok: true }); expect((await saveScores("RK-T2", { rl: 5 })).ok).toBe(true);
  });
  it("tells the people who may verify it, and the recorder when nobody did in time", async () => {
    const r = put(); await record(); const text = /recorded Board evidence for risk RK-T2/;
    expect(demoNoticesFor(nameOf("admin2")).filter((n) => text.test(n.text))).not.toHaveLength(0); expect(demoNoticesFor(nameOf("admin")).filter((n) => text.test(n.text))).toHaveLength(0);
    expect(demoNoticesFor(nameOf("analyst")).filter((n) => text.test(n.text))).toHaveLength(0);
    getApproval(r.pendingAcceptance.approvalId)!.expiresAt = Date.now() - 1; syncBoardEvidence(); expect(r.pendingAcceptance).toBeUndefined();
    expect(demoNoticesFor(nameOf("admin")).some((n) => /RK-T2 .*in time, so it did not take effect/.test(n.text))).toBe(true);
    await record(); as("admin2"); expect(await decideBoardEvidence("RK-T2", "approve", "Minutes and register checked")).toEqual({ ok: true }); expect(r.status).toBe("Accepted");
    const done = /verified the Board evidence .* for risk RK-T2\. The risk is accepted\./; expect(["admin", "admin2"].map((x) => demoNoticesFor(nameOf(x)).filter((n) => done.test(n.text)).length)).toEqual([1, 0]);
  });
  it("ticking an action done records progress only, and a done action is not opened again", async () => {
    const r = put(); await record(); as("admin2");
    expect(await toggleAction("RK-T2", 0)).toMatchObject({ ok: true, done: true }); expect(r.lastEditedBy).toBe("A. Rivera"); expect(r.pendingAcceptance).toBeDefined();
    expect(await toggleAction("RK-T2", 0)).toEqual({ ok: false, msg: RISK_EDIT_ACCEPT_PENDING }); expect(r.actions[0].done).toBe(true);
    expect(await decideBoardEvidence("RK-T2", "approve", "Minutes and register checked")).toEqual({ ok: true }); // the person who ticked it still decides
  });
  it("offboarding the risk's owner cancels it, withdraws the request and tells the recorder and the new owner", async () => {
    const people = clone(DATA.people), issues = clone(DATA.issues), controls = clone(DATA.controls), policies = clone(DATA.policies), access = clone(DATA.access), ai = clone(DATA.ai);
    try {
      const recorder = nameOf("admin"); const leaver = "Sam Testowner", next = "Kim Testnext";
      DATA.people.push({ id: "PE-T1", name: leaver, role: "Engineer", accounts: [] } as any, { id: "PE-T2", name: next, role: "Engineer", wsRole: "Process Owner", accounts: [] } as any);
      const r = put(); r.owner = leaver; await record(); const ap = r.pendingAcceptance.approvalId; const n = logged("risk.acceptance.pending_cancelled").length;
      as("admin2"); expect(await offboardPerson("PE-T1", "PE-T2")).toMatchObject({ pending: false });
      expect(r).toMatchObject({ owner: next, review: "Draft", status: "Open" }); expect(r.pendingAcceptance).toBeUndefined(); expect(getApproval(ap)!.status).toBe("Withdrawn"); expect(logged("risk.acceptance.pending_cancelled")).toHaveLength(n + 1);
      const text = /acceptance of risk RK-T2 .*was cancelled: the owner changed/; for (const x of [recorder, next]) expect(demoNoticesFor(x).filter((y) => text.test(y.text)), x).toHaveLength(1);
      expect(await decideBoardEvidence("RK-T2", "approve", "Minutes and register checked")).toMatchObject({ ok: false }); expect(r.status).toBe("Open");
    } finally { Object.assign(DATA, { people, issues, controls, policies, access, ai }); }
  });
});
