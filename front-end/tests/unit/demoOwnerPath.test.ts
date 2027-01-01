import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals, approve, getApproval, whyCannotApprove } from "@/lib/approvals";
import { SodError } from "@/lib/sod";
import { STALE_COPY } from "@/lib/rulesWs";
import { actionableFor } from "@/lib/approvalsWaiting";
import { NOTES_MAX, OWNER_VIA, addActionNoteDemo, addIssueNoteDemo, describeAiSystemDemo, markActionDoneDemo, proposeIssueClosureDemo, triageAiSignalDemo, withdrawIssueClosureDemo } from "@/features/work/services/ownedDemo";
import { addIssueNote, proposeIssueClosure, triageAiSignal } from "@/features/work/services/owned";
import { decideClosure, proposeClosure, whyCannotVerify } from "@/features/issues/services/issues";

/* GAP-028/GAP-045 in the demonstration build (owner decision 2026-12-06, option A): the owner path from My Work on the demo data, with the
   server's rules (tests/unit/lowBatch4b.test.ts covers the server): only the record's owner, only when their role cannot open the module,
   the server's validation and messages, a closure proposal that someone else verifies, and a demo audit entry for every change.
   Synthetic data only: Priya Nair is the Employee persona, Sam Lee the Risk Analyst persona. */
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const START = { issues: clone(DATA.issues), risks: clone(DATA.risks), ai: clone(DATA.ai) };
const as = (role: string) => appStore.set({ role });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action).map((e) => `${e.actor}: ${e.target}`);
const issue = (id: string) => DATA.issues.find((x) => x.id === id)!;
const ai = (id: string) => DATA.ai.find((x) => x.id === id)!;
const action = () => DATA.risks.find((r) => r.id === "RK-05")!.actions[0];
const VIA = `; ${OWNER_VIA}`;
beforeEach(() => { DATA.issues = clone(START.issues); DATA.risks = clone(START.risks); DATA.ai = clone(START.ai); as("employee"); });
afterEach(() => { approvals.set({ list: [] }); as("admin"); });

describe("the demonstration gives every persona that cannot open a module something it owns there", () => {
  it("the Employee owns an issue, a treatment action and an AI system with an open signal, each with the owner path", () => {
    const a = actionableFor("employee");
    expect(a.owned?.issues.map((i) => i.id)).toEqual(["R-041"]);
    expect(a.owned?.actions).toEqual([{ riskId: "RK-05", n: 0, text: "Collect sign-off on the platform runbook handover", due: "2027-01-29", notes: [] }]);
    expect(a.owned?.ai.map((s) => [s.id, s.signals.length])).toEqual([["AI-05", 1]]);
    const own = a.tasks.filter((t) => t.own).map((t) => [t.own, t.path, t.kind]);
    expect(own).toEqual(expect.arrayContaining([["issue:R-041", null, "issue"], ["action:RK-05:0", null, "action"], ["ai:AI-05", null, "ai-signal"]]));
    expect(own).toHaveLength(3);
    expect(a.counts.open).toBe(a.tasks.length);
  });
  it("the Risk Analyst (who opens Issues and Risk, not AI governance) owns an AI system; their issues open in Issues", () => {
    as("analyst");
    const a = actionableFor("analyst");
    expect(a.owned?.ai.map((s) => s.id)).toEqual(["AI-07"]);
    expect(a.owned?.issues).toEqual([]); expect(a.owned?.actions).toEqual([]);
    expect(a.tasks.find((t) => t.id === "ai-signal:AI-07")).toMatchObject({ own: "ai:AI-07", path: null, title: "Triage 1 signal: AI-07 Risk narrative drafting assistant" });
  });
  it("roles that open every module have no owner path; roles without My Work have nothing", () => {
    for (const role of ["admin", "admin2", "owner", "owner2"]) { as(role); const a = actionableFor(role); expect(a.owned, role).toEqual({ issues: [], actions: [], ai: [] }); expect(a.tasks.some((t) => t.own), role).toBe(false); }
    as("owner"); expect(actionableFor("owner").tasks.find((t) => t.id === "issue:R-014")?.path).toBe("/ws/issues/R-014");
    for (const role of ["auditor", "vendor", "super", "support"]) expect(actionableFor(role).owned, role).toBeUndefined();
  });
  it("an AI system without signals of its own shows the ones its tier starts with, the same list AI governance fills", () => {
    const s = ai("AI-02"); s.owner = "P. Nair"; delete s.signals; // High tier
    expect(actionableFor("employee").owned?.ai.find((x) => x.id === "AI-02")?.signals.map((x) => [x.id, x.sev])).toEqual([["SG-1", "Review"], ["SG-2", "Info"]]);
    expect(s.signals).toBeUndefined(); // reading does not change the system
    triageAiSignalDemo("AI-02", "SG-2", "dismiss", "Routine refresh, lineage recorded");
    expect(s.signals.map((x: { status: string }) => x.status)).toEqual(["Open", "Dismissed"]);
  });
});

describe("only the owner, only when their role cannot open the module", () => {
  it("another person's record, or one that does not exist, is not found", () => {
    expect(() => addIssueNoteDemo("R-014", "Checked the access list")).toThrow("Issue not found."); // O. Hart's
    expect(() => addIssueNoteDemo("R-999", "Checked the access list")).toThrow("Issue not found.");
    expect(() => proposeIssueClosureDemo("R-014", "Recertified every privileged account")).toThrow("Issue not found.");
    DATA.risks.find((r) => r.id === "RK-02")!.actions = [{ text: "Review standing admin access", owner: "O. Hart", due: "", done: false }];
    expect(() => addActionNoteDemo("RK-02", 0, "Started")).toThrow("Action not found.");
    expect(() => markActionDoneDemo("RK-05", 4)).toThrow("Action not found.");
    expect(() => markActionDoneDemo("RK-05", -1)).toThrow("Action not found.");
    expect(() => describeAiSystemDemo("AI-01", { name: "Renamed" })).toThrow("AI system not found."); // A. Rivera's
    expect(() => triageAiSignalDemo("AI-01", "SG-1", "dismiss", "Not relevant to us")).toThrow("AI system not found.");
    expect(issue("R-014").notes).toBeUndefined(); expect(ai("AI-01").name).toBe("KYC Screening Model v3");
  });
  it("a role that opens the module updates it there, even what it owns; a role without My Work is not permitted", () => {
    as("owner"); // Owen Hart owns R-014 and opens Issues
    expect(() => addIssueNoteDemo("R-014", "Checked the access list")).toThrow("You can open Issues: update it there.");
    as("analyst");
    expect(() => markActionDoneDemo("RK-05", 0)).toThrow("You can open Risk: update it there.");
    as("admin");
    expect(() => describeAiSystemDemo("AI-04", { name: "Renamed" })).toThrow("You can open AI governance: update it there."); // J. Avery's
    as("auditor");
    expect(() => addIssueNoteDemo("R-041", "Checked")).toThrow("Not permitted.");
    expect(WS_AUDIT.some((e) => e.target.endsWith(VIA) && e.actor !== "Priya Nair" && e.actor !== "Sam Lee")).toBe(false);
  });
  it("an archived AI system is read-only", () => {
    ai("AI-05").status = "Archived";
    expect(() => describeAiSystemDemo("AI-05", { name: "Renamed" })).toThrow("This AI system is archived and read-only.");
    expect(actionableFor("employee").owned?.ai).toEqual([]);
  });
});

describe("issues: progress notes and a closure proposal someone else verifies", () => {
  it("adds a note with an audit entry, and refuses an empty note, a closed issue and more than the limit", () => {
    expect(addIssueNoteDemo("R-041", "  Training reminder sent to the three teams below target.  ")).toBe(true);
    expect(issue("R-041").notes).toEqual([{ at: expect.any(Number), by: "Priya Nair", text: "Training reminder sent to the three teams below target." }]);
    expect(logged("issue.progress.noted").at(-1)).toBe(`Priya Nair: R-041: Training reminder sent to the three teams below target.${VIA}`);
    expect(actionableFor("employee").owned?.issues[0].notes.map((n) => n.text)).toEqual(["Training reminder sent to the three teams below target."]);
    expect(() => addIssueNoteDemo("R-041", "   ")).toThrow("Write the progress note.");
    expect(() => addIssueNoteDemo("R-041", { text: "an object" })).toThrow("Write the progress note.");
    addIssueNoteDemo("R-041", "x".repeat(1500));
    expect(issue("R-041").notes.at(-1).text).toHaveLength(1000);
    issue("R-041").notes = Array.from({ length: NOTES_MAX }, (_, k) => ({ at: k, by: "Priya Nair", text: `note ${k}` }));
    expect(() => addIssueNoteDemo("R-041", "One more")).toThrow(`An issue can have at most ${NOTES_MAX} progress notes.`);
    issue("R-041").status = "Closed";
    expect(() => addIssueNoteDemo("R-041", "After closing")).toThrow("This issue is closed.");
  });
  it("a proposal leaves the issue open, waits for a different person, and is never decided by the proposer", async () => {
    expect(() => proposeIssueClosureDemo("R-041", "Done.")).toThrow("A description of the fix of at least 10 characters is required.");
    const { approvalId } = proposeIssueClosureDemo("R-041", "Completion is at 96% after the reminders.");
    const i = issue("R-041"); const a = getApproval(approvalId)!;
    expect(i.status).toBe("Open"); // not closed directly
    expect(a).toMatchObject({ kind: "issue.close", status: "Pending", requestedBy: "Priya Nair", approverRoles: ["admin", "owner", "analyst"], payload: { issueId: "R-041", note: "Completion is at 96% after the reminders." } });
    expect(a.forbid).toContain("P. Nair");
    expect(logged("issue.closure.proposed").at(-1)).toBe(`Priya Nair: R-041 (Medium) ${approvalId} by Priya Nair${VIA}`);
    expect(logged("approval.issue.close.requested").at(-1)).toBe(`Priya Nair: Verify closure of R-041 Awareness training below 95% target (${approvalId})`);
    expect(actionableFor("employee").owned?.issues[0].closure).toMatchObject({ by: "Priya Nair", note: "Completion is at 96% after the reminders.", mine: true });
    expect(() => proposeIssueClosureDemo("R-041", "Proposing a second time")).toThrow("A closure is already awaiting verification.");
    // no self-approval: the proposer and owner never decides it, by the engine or from Issues
    expect(whyCannotApprove(a)).not.toBeNull();
    expect(() => approve(approvalId, "I checked my own fix")).toThrow(SodError);
    expect(whyCannotVerify(i)).not.toBeNull();
    // a colleague who opens Issues verifies it there and the issue closes
    as("admin");
    expect(whyCannotVerify(i)).toBeNull();
    expect(await decideClosure("R-041", "verify", "Checked the completion report")).toBe(true);
    expect(i.status).toBe("Closed"); expect(i.verification).toMatchObject({ by: "Jordan Avery", proposedBy: "Priya Nair" });
    as("employee");
    expect(actionableFor("employee").owned?.issues).toEqual([]);
    expect(() => proposeIssueClosureDemo("R-041", "Closing it again")).toThrow("Already closed.");
  });
  it("a rejected closure shows who rejected it, when and why, until it is proposed again", async () => {
    proposeIssueClosureDemo("R-041", "Completion is at 96% after the reminders."); as("admin"); await decideClosure("R-041", "reject", "Two teams have not finished the training yet");
    as("employee"); expect(actionableFor("employee").owned?.issues[0]).toMatchObject({ closure: null, rejected: { by: "Jordan Avery", note: "Two teams have not finished the training yet" } });
    proposeIssueClosureDemo("R-041", "Both teams have finished it now."); expect(actionableFor("employee").owned?.issues[0].rejected).toBeUndefined();
  });
  it("only the proposer withdraws, and only while it waits", async () => {
    expect(() => withdrawIssueClosureDemo("R-041")).toThrow("No closure is awaiting verification.");
    const { approvalId } = proposeIssueClosureDemo("R-041", "Completion is at 96% after the reminders.");
    expect(withdrawIssueClosureDemo("R-041")).toBe(true);
    expect(getApproval(approvalId)?.status).toBe("Withdrawn");
    expect(logged("issue.closure.withdrawn").at(-1)).toBe(`Priya Nair: R-041 ${approvalId}${VIA}`);
    expect(logged("approval.issue.close.withdrawn").at(-1)).toBe(`Priya Nair: Verify closure of R-041 Awareness training below 95% target (${approvalId})`);
    expect(actionableFor("employee").owned?.issues[0].closure).toBeNull();
    // a High issue an admin proposed to close from Issues: the owner cannot withdraw someone else's proposal
    issue("R-041").sev = "High";
    as("admin"); const id = await proposeClosure("R-041", "Verified the training records myself");
    as("employee");
    expect(() => withdrawIssueClosureDemo("R-041")).toThrow("Only the person who proposed the closure can withdraw it.");
    expect(getApproval(String(id))?.status).toBe("Pending");
    expect(actionableFor("employee").owned?.issues[0].closure).toMatchObject({ by: "Jordan Avery", mine: false });
  });
});

describe("treatment actions: progress notes and done", () => {
  it("notes and marks done the action, in the risk's history and the audit log, without making the owner its last editor", () => {
    const r = DATA.risks.find((x) => x.id === "RK-05")!; const editor = r.lastEditedBy;
    expect(() => addActionNoteDemo("RK-05", 0, "")).toThrow("Write the progress note.");
    expect(addActionNoteDemo("RK-05", 0, "Asked the platform team for their sign-off.")).toBe(true);
    expect(action().notes).toEqual([{ at: expect.any(Number), by: "Priya Nair", text: "Asked the platform team for their sign-off." }]);
    expect(r.history.at(-1)).toMatchObject({ by: "Priya Nair", a: 'Progress on "Collect sign-off on the platform runbook handover": Asked the platform team for their sign-off.' });
    expect(logged("risk.action.noted").at(-1)).toBe(`Priya Nair: RK-05: Collect sign-off on the platform runbook handover: Asked the platform team for their sign-off.${VIA}`);
    expect(markActionDoneDemo("RK-05", 0)).toBe(true);
    expect(action().done).toBe(true); expect(r.lastEditedBy).toBe(editor); expect(r.review).toBe(START.risks.find((x: { id: string }) => x.id === "RK-05").review);
    expect(r.history.map((h: { a: string }) => h.a)).toEqual(expect.arrayContaining([`Action done: Collect sign-off on the platform runbook handover (${OWNER_VIA})`, "All treatment actions complete; exposure at residual"]));
    expect(logged("risk.action.done").at(-1)).toBe(`Priya Nair: RK-05: Collect sign-off on the platform runbook handover${VIA}`);
    expect(actionableFor("employee").owned?.actions).toEqual([]);
    expect(() => markActionDoneDemo("RK-05", 0)).toThrow("This action is already done."); // one way: reopening stays in the register
  });
  it("refuses a cancelled action, a closed risk and too many notes", () => {
    action().notes = Array.from({ length: NOTES_MAX }, (_, k) => ({ at: k, by: "Priya Nair", text: `note ${k}` }));
    expect(() => addActionNoteDemo("RK-05", 0, "One more")).toThrow(`An action can have at most ${NOTES_MAX} progress notes.`);
    action().cancelled = true;
    expect(() => markActionDoneDemo("RK-05", 0)).toThrow("This action was cancelled.");
    action().cancelled = false; DATA.risks.find((x) => x.id === "RK-05")!.status = "Closed";
    expect(() => markActionDoneDemo("RK-05", 0)).toThrow("This risk is closed, so it can no longer be changed.");
    expect(action().done).toBe(false);
  });
});

describe("AI systems: the description and signal triage", () => {
  it("saves the description (an empty name keeps the old one) with an audit entry", () => {
    expect(describeAiSystemDemo("AI-05", { name: "Solstice Assistant", purpose: " Drafting and search ", basis: "No customer data" })).toBe(true);
    expect(ai("AI-05")).toMatchObject({ name: "Solstice Assistant", purpose: "Drafting and search", basis: "No customer data" });
    expect(logged("ai.updated").at(-1)).toBe(`Priya Nair: AI-05 Solstice Assistant (staff use) → Solstice Assistant${VIA}`);
    describeAiSystemDemo("AI-05", { name: "  ", purpose: "", basis: "" });
    expect(ai("AI-05").name).toBe("Solstice Assistant");
    expect(logged("ai.updated").at(-1)).toBe(`Priya Nair: AI-05 Solstice Assistant${VIA}`);
  });
  it("changes only the fields that are sent, and refuses one that changed since the person started", () => {
    const before = { name: ai("AI-05").name, purpose: ai("AI-05").purpose };
    describeAiSystemDemo("AI-05", { basis: "Contract", was: { basis: ai("AI-05").basis } }); expect(ai("AI-05")).toMatchObject({ ...before, basis: "Contract" });
    expect(() => describeAiSystemDemo("AI-05", { basis: "Consent", was: { basis: "No customer data" } })).toThrow(STALE_COPY); expect(ai("AI-05").basis).toBe("Contract");
  });
  it("dismisses a signal with a reason, and refuses a short reason, an unknown signal or action, and a second triage", () => {
    expect(() => triageAiSignalDemo("AI-05", "SG-1", "dismiss", "No")).toThrow("Give a reason of at least 10 characters.");
    expect(() => triageAiSignalDemo("AI-05", "SG-9", "dismiss", "Not relevant to us")).toThrow("Signal not found.");
    expect(() => triageAiSignalDemo("AI-05", "SG-1", "close", "")).toThrow("Action not found.");
    expect(ai("AI-05").signals[0].status).toBe("Open");
    expect(triageAiSignalDemo("AI-05", "SG-1", "dismiss", "Redaction worked; reminder sent")).toEqual({ ref: "" });
    expect(ai("AI-05").signals[0]).toMatchObject({ status: "Dismissed", reason: "Redaction worked; reminder sent", by: "Priya Nair" });
    expect(logged("ai.signal.dismissed").at(-1)).toBe(`Priya Nair: AI-05 Solstice Assistant (staff use): SG-1: Redaction worked; reminder sent${VIA}`);
    expect(() => triageAiSignalDemo("AI-05", "SG-1", "issue")).toThrow("This signal was already triaged.");
    const a = actionableFor("employee");
    expect(a.owned?.ai[0].signals).toEqual([]); expect(a.tasks.some((t) => t.kind === "ai-signal")).toBe(false);
  });
  it("raises an issue the owner then updates from My Work, or a draft risk they own", () => {
    const { ref } = triageAiSignalDemo("AI-05", "SG-1", "issue");
    expect(issue(ref)).toMatchObject({ sev: "Medium", status: "Open", owner: "P. Nair", source: "AI signal SG-1 on AI-05" });
    expect(logged("issue.created").at(-1)).toBe(`Priya Nair: ${ref} (Medium) by Priya Nair`);
    expect(logged("ai.signal.issue_raised").at(-1)).toBe(`Priya Nair: AI-05 Solstice Assistant (staff use): SG-1 → ${ref}${VIA}`);
    expect(actionableFor("employee").tasks.find((t) => t.id === `issue:${ref}`)?.own).toBe(`issue:${ref}`);
    expect(addIssueNoteDemo(ref, "Reminder sent to the support team")).toBe(true);
    ai("AI-05").signals.push({ at: "1d ago", sev: "Alert", source: "DLP", text: "A file with card numbers was pasted", rec: "Report it to the security team", status: "Open" });
    const risk = triageAiSignalDemo("AI-05", "SG-2", "risk").ref;
    expect(DATA.risks.find((r) => r.id === risk)).toMatchObject({ cat: "AI", owner: "P. Nair", review: "Draft", status: "Open", source: "AI signal SG-2 on AI-05" });
    expect(logged("risk.created").at(-1)).toMatch(new RegExp(`^Priya Nair: ${risk} AI signal: A file with card numbers was pasted \\(Solstice Assistant \\(staff use\\)\\)$`));
    expect(logged("ai.signal.risk_raised").at(-1)).toBe(`Priya Nair: AI-05 Solstice Assistant (staff use): SG-2 → ${risk}${VIA}`);
  });
  it("the Risk Analyst triages their own system's signal from My Work", () => {
    as("analyst");
    const { ref } = triageAiSignalDemo("AI-07", "SG-1", "issue");
    expect(issue(ref)).toMatchObject({ owner: "S. Lee", createdBy: "Sam Lee" });
    expect(actionableFor("analyst").tasks.find((t) => t.id === `issue:${ref}`)?.path).toBe(`/ws/issues/${ref}`); // they open Issues
  });
});

describe("the dialogs' service calls use the demo store in the demonstration", () => {
  it("resolves with the change, and a refusal rejects with the store's message", async () => {
    await expect(addIssueNote("R-041", "Reminder sent")).resolves.toBe(true);
    await expect(addIssueNote("R-014", "Not mine")).rejects.toThrow("Issue not found.");
    await expect(proposeIssueClosure("R-041", "short")).rejects.toThrow("A description of the fix of at least 10 characters is required.");
    const out = await proposeIssueClosure("R-041", "Completion is at 96% after the reminders.");
    expect(getApproval(out.approvalId)?.status).toBe("Pending");
    await expect(triageAiSignal("AI-05", "SG-1", "dismiss", "Redaction worked; reminder sent")).resolves.toEqual({ ref: "" });
  });
});
