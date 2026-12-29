import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
import { LayerProvider } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { demoNoticesFor } from "@/lib/demoNotices";
import { WS_AUDIT } from "@/lib/audit";
import { EVIDENCE_NO_FILE, EVIDENCE_NOT_SCANNED_ACK } from "@/lib/evidenceVersions";
import { ER_ANSWERED_TEXT, ER_UNDER_REVIEW } from "@/lib/evidenceRequests";
import { scoped, setShared, sharedSeen } from "@/services/audits";
import { submitRequest, viewOf, type EvRequest } from "@/services/evidenceRequests";
import { addAttachment, createEvidence, createVersion, findEvidence, reviewEvidence, updateEvidence } from "@/features/evidence/services/evidence";
import { archiveControl, assignControlOwnerDemo, controlImpact, createControl, createTest, deactivateTest, decideRestore, deleteControl, pendingRestore, requestRestore, runTest, setControlStatus } from "@/features/controls/services/controls";
import { ControlDetail } from "@/features/controls/ControlDetail";
import { EvidenceDetail } from "@/features/evidence/EvidenceDetail";
import { EvidenceRequestPage } from "@/features/work";
import RiskDetail from "@/features/risk/RiskDetail";
import { submitRisk } from "@/features/risk/services/risks";
import { riskMapped } from "@/lib/risk";
import { RISK_ONLY_ARCHIVED } from "@/lib/rulesWs";
import { activityOf, stampsOf } from "@/services/activity";

/* BP-013 to BP-016 in the demonstration build: the same rules as the server (tests/unit/bpAssurance.test.ts), and what the screens say.
   Synthetic data only. Jordan Avery and Casey Morgan are company admins, Owen Hart an owner, Morgan Blake the external auditor of AUD-06. */
const as = (role: string) => appStore.set({ role });
afterEach(() => { as("admin"); approvals.set({ list: [] }); });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const page = (role: string, el: React.ReactElement) => { as(role); return html(<LayerProvider>{el}</LayerProvider>); };
const latest = (who: string) => demoNoticesFor(who)[0]?.text ?? "";
async function item(controls: string[] = [], file = true) { as("admin"); const { id } = await createEvidence({ name: "Board minutes", type: "PDF", note: "", controls }) as { id: string }; if (file) await addAttachment(id, "minutes.pdf"); return id; }

describe("demonstration: an auditor sees accepted evidence only (BP-013)", () => {
  it("refuses to share what is not accepted, and keeps the auditor on the accepted version while a newer one waits", async () => {
    const id = await item(); await expect(setShared("AUD-06", "evidence", id, true)).rejects.toThrow(`Evidence ${id} is not accepted yet.`);
    as("admin2"); await reviewEvidence(id, "Accepted", "", true); as("admin"); await setShared("AUD-06", "evidence", id, true);
    await updateEvidence(id, { name: "Board minutes, new draft", type: "PDF", note: "" }); await addAttachment(id, "draft.pdf"); await createVersion(id, "Corrected minutes");
    as("auditor"); expect(findEvidence(id)).toMatchObject({ name: "Board minutes", ver: 1, attachments: [{ name: "minutes.pdf" }], review: { status: "Accepted" } });
    expect(scoped("evidence", DATA.evidence).find((e) => e.id === id)!.name).toBe("Board minutes");
    // EV-204 is shared but nobody accepted it: the auditor is not told of it
    expect(findEvidence("EV-204")).toBeUndefined(); const a = DATA.audits.find((x) => x.id === "AUD-06")!; expect(sharedSeen(a).evidence).not.toContain("EV-204"); as("admin"); expect(sharedSeen(a).evidence).toContain("EV-204");
  });
  it("what answers an engagement-level request is shared when a reviewer accepts it; until then the auditor sees only that it was answered", async () => {
    const x = { id: "ER-950", title: "Signed board minutes", controlId: null, controlTitle: null, fw: null, ref: null, requester: "Morgan Blake", assignee: "Priya Nair", byAuditor: true, engagementId: "AUD-06", engagementName: "Access controls", due: "2099-01-01", dueAt: 4e12,
      instructions: "Send the signed minutes", types: [], status: "Open", evidenceIds: [], drafts: [{ id: "f9", localId: "f9", name: "signed.pdf", size: "1 KB", by: "Priya Nair", at: "" }], submissions: [], rejection: null, cancelled: null, events: [] } as unknown as EvRequest;
    DATA.evidenceRequests.unshift(x); as("employee"); const { evidenceId: ev } = await submitRequest("ER-950", "The signed copy") as { evidenceId: string };
    const a = DATA.audits.find((y) => y.id === "AUD-06")!; expect(a.shared.evidence).not.toContain(ev); expect(latest("Morgan Blake")).toBe(ER_ANSWERED_TEXT("Priya Nair", x.title));
    as("auditor"); const seen = JSON.stringify(viewOf(x)); for (const hidden of [ev, "signed.pdf", "The signed copy"]) expect(seen).not.toContain(hidden); expect(viewOf(x).status).toBe("Submitted");
    const shown = page("auditor", <EvidenceRequestPage id="ER-950" />); expect(shown).toContain(ER_UNDER_REVIEW.replace("'", "&#x27;")); expect(shown).not.toContain("signed.pdf");
    as("admin2"); await reviewEvidence(ev, "Accepted", "", true); expect(a.shared.evidence).toContain(ev);
    expect(logged("audit.shared.added").at(-1)!.target).toBe(`AUD-06 ${a.name}: evidence ${ev} shared with the engagement when Casey Morgan accepted it for evidence request ER-950`);
    as("auditor"); expect(viewOf(x).submissions[0].files[0].name).toBe("signed.pdf"); DATA.evidenceRequests.shift();
  });
});

describe("demonstration: a control's last test goes (owner decision 2026-12-29)", () => {
  it("a Pass falls to Needs evidence and its owner is told, unless other independent evidence supports it", async () => {
    for (const backed of [false, true]) {
      as("admin"); const { id } = await createControl({ title: `Restores are tested ${backed}`, domain: "Operations", owner: "Owen Hart" }) as { id: string }; const c = DATA.controls.find((x) => x.id === id)!;
      const { id: test } = await createTest({ name: "Restore test", control: id } as Parameters<typeof createTest>[0]) as { id: string }; DATA.tests.find((x) => x.id === test)!.result = "Pass"; c.status = "Pass";
      if (backed) { const ev = await item([id]); as("admin2"); await reviewEvidence(ev, "Accepted", "", true); as("admin"); }
      await deactivateTest(test); expect(c.status).toBe(backed ? "Pass" : "Needs evidence");
      const told = demoNoticesFor("Owen Hart").filter((n) => n.text.includes(`Restores are tested ${backed}`) && n.text.includes("Needs evidence")).map((n) => n.text);
      expect(told).toEqual(backed ? [] : [`Control ${id} Restores are tested false, which you own, moved from Pass to Needs evidence: its last test was deactivated. Link another check, or add evidence and have someone other than you accept it.`]);
      DATA.controls.splice(DATA.controls.indexOf(c), 1); for (const e of DATA.evidence) e.controls = (e.controls ?? []).filter((k: string) => k !== id); // the next control takes its number
    }
    expect(logged("control.status.changed").at(-1)!.actor).toBe("System");
  });
});

describe("demonstration: corrections found in review", () => {
  it("evidence frozen before anyone accepted it can get its file and be accepted; the auditor's history and stamps tell of no newer version", async () => {
    const a = DATA.audits.find((x) => x.id === "AUD-06")!; const id = await item([], false); a.shared.evidence.push(id); a.populationsFrozen = true; a.frozenItems = { controls: [], evidence: [id], policies: [], snapshots: [] };
    try {
      await addAttachment(id, "minutes.pdf"); expect(logged("evidence.attachment.added").at(-1)!.target).toContain(`; allowed while the populations of AUD-06 ${a.name} are frozen`);
      as("admin2"); await reviewEvidence(id, "Accepted", "", true); as("admin"); await expect(createVersion(id, "Corrected")).rejects.toThrow(/populations are frozen/);
    } finally { a.populationsFrozen = false; delete a.frozenItems; }
    await createVersion(id, "Corrected minutes"); as("auditor"); const seen = findEvidence(id); expect(stampsOf("evidence", seen, false)).toMatchObject({ updatedBy: "Casey Morgan" });
    const own = (await activityOf("evidence", id)).entries; expect(own.map((e) => e.action)).toEqual(["evidence.accepted"]); expect(own[0].detail).not.toContain("AUD-06");
    as("admin"); expect((await activityOf("evidence", id)).entries.map((e) => e.action)).toContain("evidence.version.created");
  });
  it("an archived control: its test is not run, it does not count as mapped to a risk, a waiting restore stops its deletion", async () => {
    as("admin"); const { id } = await createControl({ title: "Minutes are filed", domain: "Governance", owner: "Owen Hart" }) as { id: string }; const { id: t } = await createTest({ name: "Filed", source: "", control: id, logic: "" }) as { id: string };
    const { id: spare } = await createControl({ title: "Added by mistake", domain: "Governance", owner: "Owen Hart" }) as { id: string };
    const r = DATA.risks.find((x) => x.status === "Open")!; const was = { linked: r.linked, review: r.review }; Object.assign(r, { linked: [id], review: "Draft" });
    await archiveControl(id, "Replaced by GOV-2"); await archiveControl(spare, "Added by mistake"); await expect(runTest(t)).rejects.toThrow("Every control this test covers is archived. Restore one first.");
    expect(riskMapped(r)).toEqual([]); expect(await submitRisk(r.id)).toEqual({ ok: false, msg: RISK_ONLY_ARCHIVED });
    const shown = page("admin", <RiskDetail id={r.id} />); expect(shown).toContain("Every mapped control is archived."); expect(shown).toContain("Minutes are filed"); Object.assign(r, was);
    as("admin"); await requestRestore(spare, "It is needed again"); expect((await controlImpact(spare)).deleteBlock).toContain("a request to restore it waits for approval"); await expect(deleteControl(spare, "It was added by mistake")).rejects.toThrow(/waits for approval/);
    await decideRestore(spare, "withdraw"); await deleteControl(spare, "It was added by mistake"); expect(DATA.archivedControls.some((c) => c.id === spare)).toBe(false);
    DATA.archivedControls = DATA.archivedControls.filter((c) => c.id !== id); DATA.archivedTests = DATA.archivedTests.filter((x) => x.id !== t);
  });
});

describe("demonstration: control owners are told (BP-014)", () => {
  it("of a control that now fails, once, and of a change of owner", async () => {
    as("admin"); const { id } = await createControl({ title: "Minutes are signed", domain: "Governance", owner: "Owen Hart" }) as { id: string };
    const { id: t } = await createTest({ name: "Minutes check", source: "", control: id, logic: "" }) as { id: string }; const x = DATA.tests.find((y) => y.id === t)!;
    const n = () => demoNoticesFor("Owen Hart").filter((y) => y.text.startsWith(`Control ${id}`) && y.text.includes("now fails")).length;
    x.result = "Fail"; await runTest(t); await runTest(t); expect(n()).toBe(1);
    x.result = "Pass"; as("owner"); await runTest(t); x.result = "Fail"; await runTest(t); expect(n()).toBe(1); // Owen ran it himself
    as("admin"); assignControlOwnerDemo(id, "Casey Morgan"); expect(latest("Casey Morgan")).toBe(`Jordan Avery made you the owner of control ${id} Minutes are signed.`); expect(latest("Owen Hart")).toContain("You no longer own it.");
  });
});

describe("demonstration: suspended people are not relied on (BP-028)", () => {
  const suspend = (name: string) => { const people = DATA.people; DATA.people = [...people, { name, suspended: { at: 1, reason: "Checked" } } as unknown as (typeof people)[number]]; return () => { DATA.people = people; }; };
  it("a control that now fails is told to the company admins while its owner is suspended", async () => {
    as("admin"); const { id } = await createControl({ title: "Minutes are dated", domain: "Governance", owner: "Owen Hart" }) as { id: string };
    const { id: t } = await createTest({ name: "Dates check", source: "", control: id, logic: "" }) as { id: string }; const x = DATA.tests.find((y) => y.id === t)!;
    const n = (who: string) => demoNoticesFor(who).filter((y) => y.text.startsWith(`Control ${id} Minutes are dated now fails, and its owner, Owen Hart, is not an active member now.`)).length;
    const undo = suspend("Owen Hart"); const again = async () => { x.result = "Pass"; await runTest(t); x.result = "Fail"; await runTest(t); };
    try { await again(); expect([n("Casey Morgan"), n("Jordan Avery")]).toEqual([1, 0]); const both = suspend("Casey Morgan"); await again(); both(); expect([n("Casey Morgan"), n("Jordan Avery")]).toEqual([1, 1]); } finally { undo(); } // Jordan ran it: told only when alone
    expect(demoNoticesFor("Owen Hart").some((y) => y.text.includes(id) && y.text.includes("now fails"))).toBe(false);
  });
  it("evidence submitted again while its reviewer, who asked for it, is suspended names nobody, and the admins are told", async () => {
    const x = { id: "ER-951", title: "Signed minutes", controlId: null, controlTitle: null, fw: null, ref: null, requester: "Owen Hart", assignee: "Priya Nair", due: "2099-01-01", dueAt: 4e12, instructions: "Send them", types: [], status: "Open", evidenceIds: [],
      drafts: [{ id: "g1", localId: "g1", name: "a.pdf", size: "1 KB", by: "Priya Nair", at: "" }], submissions: [], rejection: null, cancelled: null, events: [] } as unknown as EvRequest;
    DATA.evidenceRequests.unshift(x); as("employee"); const { evidenceId: ev } = await submitRequest("ER-951", "") as { evidenceId: string }; const e = DATA.evidence.find((y) => y.id === ev)!; expect(e.reviewer?.name).toBe("Owen Hart");
    as("admin2"); await reviewEvidence(ev, "Rejected", "The wrong quarter was uploaded"); const undo = suspend("Owen Hart");
    try {
      as("employee"); x.drafts = [{ id: "g2", localId: "g2", name: "b.pdf", size: "1 KB", by: "Priya Nair", at: "" }] as never; await submitRequest("ER-951", "");
      expect(e.reviewer).toBeUndefined(); expect(logged("evidence.reviewer.unassigned").at(-1)!.target).toContain("not an active member"); expect(latest("Casey Morgan")).toBe(`Evidence ${ev} for Signed minutes (requested by Owen Hart) needs a reviewer. Assign one.`);
    } finally { undo(); DATA.evidenceRequests.shift(); }
  });
});

describe("demonstration: archive, restore and delete a control (BP-015)", () => {
  it("leaves the lists with a reason, is read-only, and comes back when a second person approves", async () => {
    as("admin"); const { id } = await createControl({ title: "Minutes are kept", domain: "Governance", owner: "Owen Hart" }) as { id: string }; const { id: t } = await createTest({ name: "Kept", source: "", control: id, logic: "" }) as { id: string };
    expect((await controlImpact(id)).use.tests).toEqual([`${t} Kept`]); await expect(archiveControl(id, "short")).rejects.toThrow(/at least 10 characters/);
    DATA.evidenceRequests.unshift({ id: "ER-960", controlId: id, status: "Open" }); await expect(archiveControl(id, "Replaced by GOV-2")).rejects.toThrow(/evidence request ER-960/); DATA.evidenceRequests.shift();
    await archiveControl(id, "Replaced by GOV-2"); expect([DATA.controls.some((c) => c.id === id), DATA.tests.some((y) => y.id === t)]).toEqual([false, false]);
    await expect(setControlStatus(id, "Fail", "Minutes are missing")).rejects.toThrow(`Control ${id} is archived. Restore it first.`); await expect(createEvidence({ name: "M", type: "PDF", note: "", controls: [id] })).rejects.toThrow("is archived. Restore it first.");
    const shown = page("admin", <ControlDetail id={id} />); expect(shown).toContain("data-testid=\"control-archived\""); expect(shown).toContain("Replaced by GOV-2"); expect(shown).toContain("Kept"); // its history and tests stay readable
    await requestRestore(id, "It is needed again"); await expect(decideRestore(id, "approve", "Checked with the board")).rejects.toThrow(); expect(DATA.archivedControls.some((c) => c.id === id)).toBe(true);
    expect(page("admin2", <ControlDetail id={id} />)).toContain("asked to restore it"); as("admin2"); await decideRestore(id, "approve", "Checked with the board");
    expect([DATA.controls.some((c) => c.id === id), DATA.tests.some((y) => y.id === t), DATA.archivedControls.length, !!pendingRestore(id)]).toEqual([true, true, 0, false]);
    await expect(deleteControl(id, "It was added by mistake")).rejects.toThrow(/linked to tests 1/);
  });
  it("a restored Pass that nothing supports any more falls to Needs evidence, and its owner is told with the restore", async () => {
    as("admin"); const { id } = await createControl({ title: "Keys are rotated", domain: "Operations", owner: "Owen Hart" }) as { id: string }; const c = DATA.controls.find((x) => x.id === id)!; c.status = "Pass";
    await archiveControl(id, "Replaced by GOV-2"); await requestRestore(id, "It is needed again"); as("admin2"); await decideRestore(id, "approve", "Checked with the board"); expect(DATA.controls.find((x) => x.id === id)!.status).toBe("Needs evidence");
    expect(demoNoticesFor("Owen Hart").map((n) => n.text)).toContain(`Control ${id} Keys are rotated, which you own, was restored. No check or accepted evidence supports its Pass now, so it moved to Needs evidence.`);
    DATA.controls = DATA.controls.filter((x) => x.id !== id);
  });
  it("deletes only a control that nothing ever named; a frozen one is not archived", async () => {
    as("admin"); const { id } = await createControl({ title: "Added twice", domain: "Governance", owner: "Owen Hart" }) as { id: string };
    await expect(deleteControl("GOV-1", "It was added by mistake")).rejects.toThrow(/came from the library/); await deleteControl(id, "It was added by mistake"); expect(DATA.controls.some((c) => c.id === id)).toBe(false);
    const a = DATA.audits.find((x) => x.id === "AUD-06")!; a.populationsFrozen = true;
    try { await expect(archiveControl("IAM-1", "Replaced by GOV-2")).rejects.toThrow(/populations are frozen/); } finally { a.populationsFrozen = false; }
  });
});

describe("demonstration: accepted evidence has a file (BP-016)", () => {
  it("refuses one without a file or without the reviewer's confirmation, and says so on the page", async () => {
    const bare = await item([], false); as("admin2"); await expect(reviewEvidence(bare, "Accepted", "", true)).rejects.toThrow(EVIDENCE_NO_FILE);
    const shown = page("admin2", <EvidenceDetail id={bare} />); expect(shown).toContain(EVIDENCE_NO_FILE); expect(shown).toMatch(/<button[^>]*disabled=""[^>]*title="This evidence has no file[^>]*>.*?Accept/);
    const id = await item(); as("admin2"); await expect(reviewEvidence(id, "Accepted", "")).rejects.toThrow(EVIDENCE_NOT_SCANNED_ACK); await reviewEvidence(id, "Accepted", "", true);
    expect(logged("evidence.accepted").at(-1)!.target).toMatch(/1 file not scanned for malware, confirmed by the reviewer$/);
  });
  it("one accepted without a file earlier supports no new Pass", async () => {
    as("admin"); const { id: c } = await createControl({ title: "Minutes are read", domain: "Governance", owner: "Owen Hart" }) as { id: string }; const ev = await item([c], false); DATA.evidence.find((e) => e.id === ev)!.review = { status: "Accepted", by: "Casey Morgan" };
    as("owner"); await expect(setControlStatus(c, "Pass", "The board approved it")).rejects.toThrow(/evidence item with a file/); expect(page("admin", <EvidenceDetail id={ev} />)).toContain("Accepted without a file, before a file was needed.");
  });
});
