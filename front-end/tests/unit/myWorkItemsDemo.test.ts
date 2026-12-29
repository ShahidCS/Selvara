import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { approvals } from "@/lib/approvals";
import { actionableFor } from "@/lib/approvalsWaiting";
import { demoNoticesFor } from "@/lib/demoNotices";
import { tellVendorAsked } from "@/lib/demoTell";
import { VENDOR_REQS } from "@/lib/requests";
import { ANSWER_LIB } from "@/lib/trustData";
import { assignQuestionnaire } from "@/features/questionnaires/services/questionnaires";
import { saveEuDraft, submitFria } from "@/features/ai/services/ai";

/* The demonstration's My Work lists what the server's does (tests/unit/myWorkItems.test.ts, lib/workItems.ts). Synthetic personas: Jordan Avery
   and Casey Morgan (Company Admins), Owen Hart (Control Owner), Sam Lee (Risk Analyst), Priya Nair (Member). */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)); const KEYS = ["ai", "questionnaires", "audits", "evidence", "policies"] as const; const START = clone(KEYS.map((k) => (DATA as any)[k])); const REQS = clone(VENDOR_REQS);
const as = (role: string) => appStore.set({ role });
const reset = () => { const s = clone(START); KEYS.forEach((k, i) => { (DATA as any)[k] = s[i]; }); VENDOR_REQS.splice(0, VENDOR_REQS.length, ...clone(REQS)); approvals.set({ list: [] }); as("admin"); };
beforeEach(reset); afterEach(reset);
const has = (role: string, id: string) => { as(role); return actionableFor(role).tasks.find((t) => t.id.startsWith(id)); };
const told = (who: string, re: RegExp) => demoNoticesFor(who).filter((x) => re.test(x.text));

describe("the demonstration's My Work", () => {
  it("a vendor request waits for the admins and the owner, who are told", () => {
    const q = VENDOR_REQS[0]; for (const r of ["admin", "admin2", "owner"]) expect(has(r, `vendor-request:${q.id}`)).toMatchObject({ kind: "vendor-request", path: "/ws/vendors", decision: true }); for (const r of ["employee", "analyst"]) expect(has(r, "vendor-request")).toBeUndefined();
    as("admin"); VENDOR_REQS.unshift({ ...q, id: "VR-90", name: "Example Mail Ltd", crit: "Low", requester: "Jordan Avery" }); tellVendorAsked(VENDOR_REQS[0]); expect(has("admin", "vendor-request:VR-90")).toBeUndefined(); expect(has("owner", "vendor-request:VR-90")).toBeDefined();
    expect(told("Owen Hart", /new vendor: Example Mail/)).toHaveLength(1); expect(told("Jordan Avery", /new vendor/)).toHaveLength(0); expect(told("Priya Nair", /new vendor/)).toHaveLength(0);
  });
  it("AI governance steps for someone who had no part in them", async () => {
    const a: any = DATA.ai.find((x: any) => x.id === "AI-02"); as("admin"); await saveEuDraft(a.id, { prohibited: false, high: false, transparency: true, area: "", role: "Deployer" } as any);
    expect(has("admin2", `ai-class:${a.id}`)).toMatchObject({ kind: "ai-review", decision: true, path: `/ws/ai/${a.id}` }); expect(has("admin", "ai-class")).toBeUndefined(); expect(has("employee", "ai-class")).toBeUndefined();
    as("admin"); a.fria = { ...a.fria, status: "Complete", summary: "No effect on individuals beyond the order of their tickets.", review: "Draft", by: "Jordan Avery" }; await submitFria(a.id); expect(a.fria.review).toBe("Submitted"); expect(has("owner", `ai-assessment:${a.id}`)).toBeDefined(); expect(has("admin", "ai-assessment")).toBeUndefined();
  });
  it("a questionnaire for its assignee, who is told once; library answers for a second person", async () => {
    expect(has("employee", "questionnaire:")).toMatchObject({ decision: false }); const i = DATA.questionnaires.findIndex((q: any) => q.status !== "Complete"); as("admin");
    await assignQuestionnaire(i, [{ id: "employee", name: "Priya Nair" }, { id: "owner", name: "Owen Hart" }]); expect(told("Owen Hart", /gave you the customer questionnaire/)).toHaveLength(1); expect(told("Priya Nair", /gave you/)).toHaveLength(0);
    const had = ANSWER_LIB.map((x) => x.verified); ANSWER_LIB.forEach((x) => { x.verified = true; }); expect(has("admin", "answers")).toBeUndefined(); ANSWER_LIB.push({ q: "Do you test backups?", a: "Yes.", verified: false, uses: 0, author: "Jordan Avery" });
    expect(has("owner", "answers")).toMatchObject({ title: "Verify 1 library answer" }); expect(has("admin", "answers")).toBeUndefined(); ANSWER_LIB.pop(); ANSWER_LIB.forEach((x, k) => { x.verified = had[k]; });
  });
  it("audit evidence, a policy sent back and rejected evidence for whoever they belong to", () => {
    expect(has("owner", "audit-item:")).toMatchObject({ kind: "audit-item", decision: false }); expect(has("employee", "audit-item:")).toBeUndefined();
    const p: any = DATA.policies.find((x: any) => x.owner === "O. Hart" || x.owner === "Owen Hart"); p.versions = [{ ver: "1.1", name: p.name, status: "Draft", body: "x", editors: [], author: p.owner }]; p.changeLog = [{ ver: "1.1", action: "Submitted for review" }, { ver: "1.1", action: "Changes requested", reason: "Say who reviews it" }];
    expect(has("owner", `policy-submit:${p.id}`)).toMatchObject({ detail: "Changes requested: Say who reviews it" }); p.changeLog.push({ ver: "1.1", action: "Submitted for review" }); expect(has("owner", "policy-submit")).toBeUndefined();
    const e: any = DATA.evidence.find((x: any) => x.id === "EV-205"); e.review = { status: "Rejected", by: "Jordan Avery", note: "It does not show the period" }; expect(has("owner", "evidence-again:EV-205")).toBeDefined(); expect(has("admin", "evidence-again")).toBeUndefined();
  });
});
