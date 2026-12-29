import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { RISK_SNAPSHOTS, liveAudits, riskFindR, snapshotSharedWith } from "@/lib/risk";
import { TRUST, viewersOf } from "@/lib/trustData";
import { addMapping, exportControlList } from "@/features/controls/services/controls";
import { reviewEvidence, updateEvidence } from "@/features/evidence/services/evidence";
import { mapControl as mapPolicyControl } from "@/features/policies/services/policies";
import { addAction, changeRiskOwner, mapControl, saveScores, takeSnapshot } from "@/features/risk/services/risks";
import { approveRequest } from "@/features/trust/services/trust";
import { offboardPerson } from "@/services/people";
import { addSharedDemo, advanceStage, auditorAskedFor, freezePopulations, setShared, setSnapshotShared } from "@/services/audits";
import { openAfterFreeze } from "@/lib/rulesWs";
import { keepAccepted } from "@/lib/evidenceVersions";
import { submitRequest } from "@/services/evidenceRequests";

/* Security batch 2 in the demonstration build: the same rules as the server (tests/unit/ws-batch2.test.ts). Synthetic data only. */
afterEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const CLOSED = "This risk is closed, so it can no longer be changed.";

describe("demonstration: an approved risk goes back to Draft on a material change; a closed risk is final (GAP-030)", () => {
  it("resets the review and clears the approver on a score or control change, and refuses any change to a closed risk", async () => {
    appStore.set({ role: "analyst" });
    const r = riskFindR("RK-02")!; r.review = "Approved"; r.approvedBy = "Casey Morgan";
    const res = await saveScores("RK-02", { rl: r.rl === 5 ? 4 : r.rl + 1 });
    expect(res).toMatchObject({ ok: true, reviewReset: true });
    expect(r.review).toBe("Draft"); expect(r.approvedBy).toBeUndefined();
    expect(logged("risk.review.reset").at(-1)!.target).toBe("RK-02: scores changed after approval by Casey Morgan; review back to Draft");
    r.review = "Approved"; const ctl = DATA.controls.find((c) => !(r.linked || []).includes(c.id))!.id;
    expect(await mapControl("RK-02", ctl)).toMatchObject({ ok: true, reviewReset: true });
    const closed = riskFindR("RK-04")!; closed.status = "Closed";
    await expect(saveScores("RK-04", { l: 1 })).rejects.toThrow(CLOSED);
    await expect(addAction("RK-04", { text: "Another action", owner: "", due: "" })).rejects.toThrow(CLOSED);
  });
});

describe("demonstration: offboarding hands over risk work; a risk's owner is changed directly (GAP-037)", () => {
  it("moves the leaver's open risks, actions, issues and AI systems to the successor and logs it", async () => {
    appStore.set({ role: "admin" });
    const leaver = DATA.people.find((p) => p.name === "Alex Rivera")!;
    const mine = (owner: unknown) => /Rivera/.test(String(owner));
    const before = { risks: DATA.risks.filter((r) => mine(r.owner) && r.status !== "Closed").map((r) => r.id), issues: DATA.issues.filter((x) => mine(x.owner)).map((x) => x.id), ai: DATA.ai.filter((x) => mine(x.owner)).map((x) => x.id) };
    expect(before.risks.length).toBeGreaterThan(0); expect(before.issues.length).toBeGreaterThan(0); expect(before.ai.length).toBeGreaterThan(0);
    DATA.archivedControls.push({ id: "GOV-90", title: "Archived earlier", owner: leaver.name, archived: { at: "2026-11-01", by: "Jordan Avery", byId: "", reason: "Replaced by GOV-2" } });
    const r = await offboardPerson(leaver.id, DATA.people.find((p) => p.name === "Owen Hart")!.id);
    if (r.pending) { appStore.set({ role: "admin2" }); const a = approvals.get().list.find((x) => x.kind === "offboard" && x.status === "Pending")!; (await import("@/lib/approvals")).approve(a.id, "Checked the handover list"); (await import("@/lib/approvalFlow")).settle(); }
    for (const id of before.risks) expect(riskFindR(id)!.owner).toBe("Owen Hart");
    for (const id of before.issues) expect(DATA.issues.find((x) => x.id === id)!.owner).toBe("Owen Hart");
    for (const id of before.ai) expect(DATA.ai.find((x) => x.id === id)!.owner).toBe("Owen Hart");
    expect(DATA.archivedControls.find((x) => x.id === "GOV-90")!.owner).toBe("Owen Hart"); DATA.archivedControls = DATA.archivedControls.filter((x) => x.id !== "GOV-90"); // an archived control too: it may be restored
    expect(logged("person.offboarded").at(-1)!.target).toMatch(new RegExp(`^Alex Rivera, items → Owen Hart; .*${before.risks.length} risk\\(s\\), .*${before.issues.length} issue\\(s\\) and ${before.ai.length} AI system\\(s\\) transferred`));
  });
  it("changes a risk's owner for admins and owners only, with a reason, never to oneself or to someone who left", async () => {
    appStore.set({ role: "analyst" });
    await expect(changeRiskOwner("RK-06", { name: "Owen Hart" }, "Moved to the IT team")).rejects.toThrow(/Not permitted/);
    appStore.set({ role: "owner" });
    await expect(changeRiskOwner("RK-06", { name: "Owen Hart" }, "Moved to the IT team")).rejects.toThrow(/^Segregation of duties: you cannot make yourself the owner of a risk/);
    expect(await changeRiskOwner("RK-06", { name: "Alex Rivera" }, "Moved to the privacy team")).toMatchObject({ ok: false, msg: "Choose an active member of your company." }); // offboarded above
    expect(await changeRiskOwner("RK-06", { name: "Jordan Avery" }, "short")).toMatchObject({ ok: false });
    riskFindR("RK-06")!.review = "Approved";
    expect(await changeRiskOwner("RK-06", { name: "Jordan Avery" }, "Moved to the security team")).toMatchObject({ ok: true, owner: "Jordan Avery", reviewReset: true });
    expect(riskFindR("RK-06")).toMatchObject({ owner: "Jordan Avery", review: "Draft", lastEditedBy: "Owen Hart" });
    expect(logged("risk.owner.changed").at(-1)!.target).toBe("RK-06: P. Nair → Jordan Avery by Owen Hart: Moved to the security team");
  });
});

describe("demonstration: snapshots are shared by choice; frozen populations are a lock (GAP-021, GAP-025)", () => {
  it("a snapshot taken while an auditor has access is shared with no engagement until management shares it", async () => {
    appStore.set({ role: "admin" });
    const a = DATA.audits.find((x) => x.id === "AUD-03")!; a.auditorAccess = "granted";
    expect(liveAudits().map((x) => x.id)).toContain("AUD-03");
    expect((await takeSnapshot("all")).ok).toBe(true);
    const s = RISK_SNAPSHOTS[0];
    expect(snapshotSharedWith(s)).toEqual([]);
    await setSnapshotShared("AUD-03", s.id, true);
    expect(snapshotSharedWith(s)).toEqual([`AUD-03 ${a.name}`]);
    expect(logged("audit.snapshot.shared").at(-1)!.target).toBe(`AUD-03 ${a.name}: risk register snapshot ${s.id} by Jordan Avery`);
  });
  it("refuses changes to the shared records while populations are frozen, naming the engagement, until it is complete", async () => {
    appStore.set({ role: "admin" });
    const a = DATA.audits.find((x) => x.id === "AUD-05")!; // Reporting
    const ev = DATA.evidence[0]; const pol = DATA.policies.find((p) => p.id === "P-001")!;
    ev.review = { status: "Accepted", by: "Owen Hart" }; // BP-013: only accepted evidence is shared
    await setShared("AUD-05", "controls", "GOV-1", true); await setShared("AUD-05", "evidence", ev.id, true); await setShared("AUD-05", "policies", pol.id, true);
    await freezePopulations("AUD-05");
    const lock = (kind: string, id: string) => `${kind} ${id} is locked: populations are frozen for the engagement AUD-05 ${a.name}, which shares it with the auditor. It can change again once that engagement is complete.`;
    await expect(addMapping("GOV-1", "iso27001", "A.5.2")).rejects.toThrow(lock("Control", "GOV-1"));
    await expect(updateEvidence(ev.id, { name: ev.name + " (edited)", type: ev.type, note: "" })).rejects.toThrow(lock("Evidence", ev.id));
    await expect(mapPolicyControl(pol.id, "GOV-2")).rejects.toThrow(lock("Policy", pol.id));
    expect(logged("audit.populations.change_refused").slice(-3).map((e) => e.target.split(":")[0])).toEqual(["control GOV-1", `evidence ${ev.id}`, `policy ${pol.id}`]);
    expect(await addMapping("GOV-2", "iso27001", "A.5.2")).toBeTruthy(); // not shared with the engagement
    // BP-002: what is shared is closed too, risk register snapshots included; evidence an auditor asked for may still be added
    expect(a.frozenItems).toEqual({ controls: ["GOV-1"], evidence: [ev.id], policies: [pol.id], snapshots: [] });
    const closed = `the engagement AUD-05 ${a.name}: its populations are frozen, so what it shares stays as it is until it is complete.`;
    await expect(setShared("AUD-05", "controls", "GOV-1", false)).rejects.toThrow(`Control GOV-1 cannot be withdrawn from ${closed}`);
    await expect(setShared("AUD-05", "controls", "GOV-2", true)).rejects.toThrow(`Control GOV-2 cannot be shared with ${closed}`);
    await expect(setSnapshotShared("AUD-05", RISK_SNAPSHOTS[0].id, true)).rejects.toThrow(`cannot be shared with ${closed}`);
    expect(logged("audit.populations.change_refused").at(-1)!.target).toMatch(/^risk register snapshot .*: sharing by Jordan Avery refused; populations frozen for AUD-05/);
    const asked = DATA.evidence[1];
    await expect(setShared("AUD-05", "evidence", asked.id, true)).rejects.toThrow("Only evidence an auditor asked for");
    expect(addSharedDemo("AUD-05", "evidence", asked.id, "x")).toBe("frozen");
    const reqs = DATA.evidenceRequests as unknown[];
    reqs.unshift({ id: "ER-900", status: "Submitted", byAuditor: true, requester: "Morgan Blake", engagementId: "AUD-05", evidenceIds: [asked.id] });
    try { await setShared("AUD-05", "evidence", asked.id, true); } finally { reqs.shift(); }
    expect(logged("audit.shared.added").at(-1)!.target).toBe(`AUD-05 ${a.name}: evidence ${asked.id} by Jordan Avery; added after the freeze`);
    // evidence added after the freeze is still reviewed, and submitted again once returned; accepted, it is locked like the rest
    const late = { id: "EV-990", name: "Late minutes", type: "PDF", by: "Priya Nair", ver: 1, attachments: [], history: [{ ver: 1, at: "2026-11-01", by: "Priya Nair", note: "" }], review: { status: "Pending review" }, controls: [], requestIds: ["ER-901"] };
    DATA.evidence.push(late as never);
    const req = { id: "ER-901", title: "Late minutes", status: "Submitted", byAuditor: true, requester: "Morgan Blake", assignee: "Priya Nair", engagementId: "AUD-05", controlId: null, types: [], due: "2099-01-01", dueAt: 4e12, evidenceIds: ["EV-990"], drafts: [] as unknown[], submissions: [{ n: 1, evidenceId: "EV-990", ver: 1, by: "Priya Nair", files: [] }], events: [], rejection: null };
    reqs.unshift(req); a.shared.evidence.push("EV-990"); // as one shared before BP-013, while it was not reviewed yet
    const mark = `; added after the freeze of AUD-05 ${a.name}`;
    // what the evidence box offers after the freeze: not what an admin asked for, nor a cancelled request
    expect([{}, { byAuditor: false, requester: "Jordan Avery" }, { status: "Cancelled" }].map((x) => { const old = { ...req }; Object.assign(req, x); try { return auditorAskedFor(a, "EV-990"); } finally { Object.assign(req, old); } })).toEqual([true, false, false]);
    // held by another engagement's own freeze: locked, whatever this one allows
    const other = { id: "AUD-X", name: "Other", stage: "Fieldwork", populationsFrozen: true, frozenItems: { evidence: ["EV-990"] } };
    expect([openAfterFreeze([a], "EV-990", late)?.id, openAfterFreeze([a, other], "EV-990", { ...late, accepted: {} }), openAfterFreeze([a], "EV-990", { review: { status: "Accepted" } })]).toEqual(["AUD-05", null, null]);
    expect(openAfterFreeze([a, other], "EV-990", late)?.id).toBe("AUD-X"); // unless no version of it was ever accepted (BP-013)
    keepAccepted(ev); ev.review = { status: "Pending review" }; // a version accepted before it was frozen
    await expect(reviewEvidence(ev.id, "Rejected", "Not the final version")).rejects.toThrow(lock("Evidence", ev.id));
    await reviewEvidence("EV-990", "Rejected", "The wrong quarter was uploaded");
    expect(logged("evidence.rejected").at(-1)!.target).toBe(`EV-990 v1 by Jordan Avery (collector Priya Nair)${mark}`);
    const again = async () => { req.drafts = [{ id: "f1", name: "right.pdf", size: "1 KB", by: "Priya Nair", at: "" }]; appStore.set({ role: "employee" }); try { return await submitRequest("ER-901", ""); } finally { appStore.set({ role: "admin" }); } };
    expect(await again()).toEqual({ evidenceId: "EV-990", ver: 2 });
    expect(logged("evidence.version.created").at(-1)!.target).toBe(`EV-990 v2 by Priya Nair for evidence request ER-901${mark}`);
    await reviewEvidence("EV-990", "Accepted", "", true);
    req.status = "Rejected"; await expect(again()).rejects.toThrow(lock("Evidence", "EV-990")); expect(req.drafts).toHaveLength(1); // refused before anything changes
    reqs.shift();
    await advanceStage("AUD-05", "Closing with the report delivered"); // Complete releases the lock
    expect(await addMapping("GOV-1", "iso27001", "A.5.2")).toBeTruthy();
  });
});

describe("demonstration: the Controls export is the Control list, not a Statement of Applicability (BP-006)", () => {
  it("names itself on every row and lists every control", async () => {
    const [head, ...rows] = (await exportControlList()).content.trim().split(/\r?\n/);
    expect(head).toMatch(/^"?Doc"?,"?Control"?,/);
    expect(rows).toHaveLength(DATA.controls.length); expect(rows.every((r) => /^"?Control list"?,/.test(r))).toBe(true);
  });
});

describe("demonstration: Trust Center documents are granted per person (GAP-061)", () => {
  it("approving grants the chosen documents to the requester only; colleagues already on the account keep what it held", async () => {
    appStore.set({ role: "admin" });
    const soc = DATA.trust.findIndex((t) => /SOC 2/.test(t.name)); const pen = DATA.trust.findIndex((t) => /Penetration/.test(t.name));
    TRUST.requests.unshift({ id: "TR-90", who: "n.new@globex.example", company: "Globex Corp", resource: "Documents under NDA", reason: "Annual supplier review", at: "2026-11-01" });
    await approveRequest("TR-90", [pen]);
    const acc = TRUST.accounts.find((x) => x.domain === "globex.example")!;
    expect(viewersOf(acc).map((p) => `${p.email}: ${(p.access ?? []).join(", ")}`)).toEqual([
      "a.lee@globex.example: SOC 2 Type II, Pen-test summary", "r.ortiz@globex.example: SOC 2 Type II, Pen-test summary", `n.new@globex.example: ${DATA.trust[pen].name}`,
    ]);
    TRUST.requests.unshift({ id: "TR-91", who: "m.park@contoso.example", company: "Contoso", resource: "Documents under NDA", reason: "Vendor due diligence", at: "2026-11-01" });
    await approveRequest("TR-91", [soc]);
    expect(viewersOf(TRUST.accounts.find((x) => x.domain === "contoso.example")!).map((p) => p.access)).toEqual([[DATA.trust[soc].name]]);
  });
});
