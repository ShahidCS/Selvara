import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { NO_CLOSURE_VERIFIER, NO_EXCEPTION_DECIDER, NO_PUBLISH_APPROVER, NO_SEND_REVIEWER, RISK_NO_REGISTER_ADMIN } from "@/lib/requestPath";
import { appStore } from "@/lib/store";
import { TRUST } from "@/lib/trustData";
import { requestException } from "@/features/controls/services/controls";
import { proposeClosure } from "@/features/issues/services/issues";
import { answersOf, requestSend } from "@/features/questionnaires/services/questionnaires";
import { commitRiskImport } from "@/features/risk/services/riskImport";
import { setSection, toggleVisibility } from "@/features/trust/services/trust";
import { proposeIssueClosureDemo } from "@/features/work/services/ownedDemo";

/* A request that nobody could decide is refused when it is made, in the demonstration by the server's rule (tests/unit/decisionNotices.test.ts).
   Synthetic personas: Jordan Avery asks, everybody else who could decide is suspended. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const START = clone({ people: DATA.people, issues: DATA.issues, controls: DATA.controls, questionnaires: DATA.questionnaires, risks: DATA.risks, trust: DATA.trust, sections: TRUST.sections });
const reset = () => { const { sections, ...d } = clone(START); Object.assign(DATA, d); TRUST.sections = sections; approvals.set({ list: [] }); appStore.set({ role: "admin" }); };
const alone = (on: boolean, ...more: string[]) => { for (const name of [...more, "Casey Morgan", "Owen Hart", "Taylor Reed", "Sam Lee"]) { const p: any = DATA.people.find((x: any) => x.name === name); if (p) p.suspended = !on; else DATA.people.push({ id: `PE-${name}`, name, role: "", accounts: [], suspended: !on } as any); } };
beforeEach(reset); afterEach(reset);
const day = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10); const NOTE = "The restore test ran and passed";

describe("a request that nobody could decide, in the demonstration", () => {
  it("is refused saying who is missing, and accepted once somebody could decide it", async () => {
    const issue = (id: string, owner: string): any => ({ id, title: "Backups are not tested", sev: "High", status: "Open", owner, assignee: owner, due: day, created: day, createdBy: "Sam Lee" });
    DATA.issues.unshift(issue("I-T1", "Priya Nair"), issue("I-T2", "Priya Nair")); const c: any = DATA.controls[0]; TRUST.sections = { ...TRUST.sections, controls: false };
    const q: any = DATA.questionnaires[0]; Object.assign(q, { status: "In review", prog: "1 / 1", author: "Jordan Avery", editors: [], questions: ["Do you test your backups?"], pendingSend: undefined });
    q.answers = [{ n: 1, q: "Do you test your backups?", a: "Every quarter.", source: { kind: "written", by: "Jordan Avery" } }]; expect(answersOf(q)).toHaveLength(1);
    DATA.trust.unshift({ name: "Security overview", access: "On request, NDA", editedBy: "Jordan Avery" } as any); const r: any = DATA.risks[0]; const row: any = { result: "Update", _apply: { mode: "Update", id: r.id, title: r.title, l: 2, i: 2 } };
    const asks: [string, () => Promise<unknown>][] = [[NO_CLOSURE_VERIFIER, () => Promise.resolve(proposeClosure("I-T1", NOTE))],
      [NO_EXCEPTION_DECIDER, () => Promise.resolve(requestException(c.id, { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day }))],
      [NO_SEND_REVIEWER, () => Promise.resolve(requestSend(0))], [NO_PUBLISH_APPROVER, () => Promise.resolve(toggleVisibility(DATA.trust.findIndex((d: any) => d.name === "Security overview")))], [NO_PUBLISH_APPROVER, () => Promise.resolve(setSection("controls", true))],
      [RISK_NO_REGISTER_ADMIN, () => commitRiskImport([row], "risks.csv", "1-5")]];
    alone(false); for (const [why, ask] of asks) await expect(ask(), why).rejects.toThrow(why);
    expect(approvals.get().list).toHaveLength(0); expect(q.editors).toEqual([]);
    alone(true); for (const [why, ask] of asks) await expect(ask(), why).resolves.toBeDefined(); expect(approvals.get().list).toHaveLength(asks.length);
    alone(false, "Jordan Avery"); appStore.set({ role: "employee" }); expect(() => proposeIssueClosureDemo("I-T2", NOTE)).toThrow(NO_CLOSURE_VERIFIER); alone(true, "Jordan Avery"); expect(proposeIssueClosureDemo("I-T2", NOTE).approvalId).toBeTruthy();
  });
});
