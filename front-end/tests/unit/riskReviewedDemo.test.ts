import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { demoNoticesFor } from "@/lib/demoNotices";
import { actionableFor } from "@/lib/approvalsWaiting";
import { requestApproval, approvals, sweepExpired } from "@/lib/approvals";
import { approve, reject } from "@/lib/approverReason";
import { WS_AUDIT } from "@/lib/audit";
import { approveRisk, recordReview, requestChanges, reopenRisk, saveScores } from "@/features/risk/services/risks";
import { recordRiskReview } from "@/features/work/services/owned";
import { RISK_REVIEW_OWNER_ONLY } from "@/lib/riskReview";
import { RISK_EDIT_ACCEPT_PENDING } from "@/lib/rulesWs";

/* The demonstration follows the server's rules for a review that changes nothing and for what people are told about their risks and requests
   (tests/unit/riskReviewed.test.ts, requestNotices.test.ts). Synthetic personas: Jordan Avery and Casey Morgan (Company Admins), Owen Hart
   (Control Owner), Sam Lee (Risk Analyst), Priya Nair (Member). */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const START = clone(DATA.risks); const as = (role: string) => appStore.set({ role }); let n = 0;
beforeEach(() => { DATA.risks = clone(START); as("admin"); });
afterEach(() => { DATA.risks = clone(START); as("admin"); });
const risk = (o: Record<string, unknown> = {}) => { const r: any = { id: `RK-V${++n}`, title: "Legacy VPN", status: "Open", review: "Approved", owner: "Owen Hart", lastEditedBy: "Sam Lee", submittedBy: "Sam Lee", l: 4, i: 4, cl: 3, ci: 3, rl: 1, ri: 3, treat: "Mitigate", linked: ["GOV-1"], history: [], actions: [], reviewed: "2020-01-01", _n: true, ...o }; DATA.risks.push(r); return r; };
const told = (who: string, re: RegExp) => demoNoticesFor(who).filter((x) => re.test(x.text));
const NOTE = "Checked the gateway list; the exposure is the same.";

describe("the demonstration's Record review", () => {
  it("the owner only, with a note: the day moves and everything else stays", async () => {
    const r = risk(); await expect(recordReview(r.id, NOTE)).rejects.toThrow(RISK_REVIEW_OWNER_ONLY);
    as("owner"); expect(actionableFor("owner").tasks.find((t) => t.id === `risk-due:${r.id}`)).toMatchObject({ kind: "risk-due", path: "/ws/risk/RK-V1" });
    expect(await recordReview(r.id, "same")).toMatchObject({ ok: false }); expect(await recordReview(r.id, NOTE)).toMatchObject({ ok: true });
    expect(r).toMatchObject({ review: "Approved", lastEditedBy: "Sam Lee", rl: 1, ri: 3 }); expect(r.reviewed > "2025").toBe(true); expect(r.history.at(-1).a).toBe(`Reviewed without a change: ${NOTE}`);
    expect(actionableFor("owner").tasks.some((t) => t.id === `risk-due:${r.id}`)).toBe(false); expect(WS_AUDIT.some((e: any) => e.action === "risk.reviewed" && e.target.startsWith(r.id))).toBe(true);
    expect(await recordReview(risk({ pendingAcceptance: { approvalId: "x" } }).id, NOTE)).toMatchObject({ ok: false, msg: RISK_EDIT_ACCEPT_PENDING });
  });
  it("a Member who owns a risk records it from My Work", async () => {
    const r = risk({ owner: "Priya Nair" }); as("employee"); const w = actionableFor("employee");
    expect(w.tasks.find((t) => t.id === `risk-due:${r.id}`)).toMatchObject({ path: null, own: `review:${r.id}` }); expect(w.owned!.reviews).toHaveLength(1);
    await recordRiskReview(r.id, NOTE); expect(r.history.at(-1).a).toContain(NOTE); await expect(recordRiskReview(risk().id, NOTE)).rejects.toThrow("not found");
  });
});
describe("the demonstration's notices about risks and requests", () => {
  it("an acceptance that a score change or a reopen ends: the owner and whoever recorded it", async () => {
    const acc = { by: "Jordan Avery, Company Admin", at: "2026-01-01", until: "2099-01-01", note: "x", comp: "", recordedBy: "Jordan Avery", score: 3 };
    const a = risk({ status: "Accepted", treat: "Accept", acceptance: acc }), b = risk({ status: "Accepted", treat: "Accept", acceptance: acc }); as("analyst");
    await saveScores(a.id, { rl: 3, ri: 4 }); await reopenRisk(b.id, "The migration is delayed");
    for (const r of [a, b]) for (const w of ["Owen Hart", "Jordan Avery"]) expect(told(w, new RegExp(`acceptance of risk ${r.id} `))).toMatchObject([{ path: `/ws/risk/${r.id}` }]); expect(told("Sam Lee", /acceptance of risk/)).toHaveLength(0);
  });
  it("a review's outcome: whoever submitted it and the owner", async () => {
    const a = risk({ review: "Submitted", status: "In review" }), b = risk({ review: "Submitted", status: "In review" }); await approveRisk(a.id); await requestChanges(b.id, "Say who is exposed");
    for (const w of ["Sam Lee", "Owen Hart"]) { expect(told(w, new RegExp(`approved risk ${a.id}`))).toHaveLength(1); expect(told(w, new RegExp(`changes to risk ${b.id}: Say who`))).toHaveLength(1); } expect(told("Jordan Avery", /approved risk/)).toHaveLength(0);
  });
  it("a request that was decided, with the reason of a rejection, or that ran out", () => {
    as("analyst"); const ask = (kind: string, title: string) => requestApproval({ kind, title, subject: "EV-1", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlHours: 72 });
    const no = ask("evidence.delete", "Delete evidence EV-1"), yes = ask("evidence.delete", "Delete evidence EV-2"), late = ask("evidence.delete", "Delete evidence EV-3"); as("admin");
    reject(no.id, "It supports an open audit"); approve(yes.id, "Checked against the retention rule"); late.expiresAt = Date.now() - 1; approvals.set((s) => ({ list: [...s.list] })); sweepExpired(); sweepExpired();
    expect(told("Sam Lee", /Delete evidence/).map((x) => x.text).sort()).toEqual(['Jordan Avery approved "Delete evidence EV-2".', 'Jordan Avery rejected "Delete evidence EV-1": It supports an open audit', 'Nobody decided "Delete evidence EV-3" in time, so it expired. Ask again if it is still needed.']);
    expect(told("Sam Lee", /EV-1/)[0].path).toBe("/ws/evidence/EV-1");
  });
});
