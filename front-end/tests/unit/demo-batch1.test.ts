import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/format", async (orig) => ({ ...(await orig<typeof import("@/lib/format")>()), downloadText: () => true })); // no browser download here
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { confirmStepUp, exportTable, resetExportDemo, stepUpOptions } from "@/services/exports";
import { addAttachment, createEvidence, createVersion, decideDelete, deleteRetention, evInit, removeAttachment, requestDelete, reviewEvidence, updateEvidence } from "@/features/evidence/services/evidence";
import { advanceStage, freezePopulations, setShared } from "@/services/audits";
import { createControl, setControlStatus, whyCannotSetStatus, whyCannotSetStatusTo } from "@/features/controls/services/controls";
import "@/features/team/services/governance"; // registers the retention period the evidence rules read

/* Security batch 1 in the demonstration build: the same rules as the server (tests/unit/ws-batch1.test.ts). Synthetic data only. */
afterEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);

describe("demonstration: table exports are logged (GAP-032, GAP-038, GAP-041, GAP-066; WS3)", () => {
  it("a table's Export applies the same permission, filter, step-up and audit entry as production", async () => {
    resetExportDemo(); appStore.set({ role: "analyst" });
    await expect(exportTable("issues", {}, DATA.issues, async () => null)).rejects.toThrow(/permission to export Issues/); // analysts may not, by default
    appStore.set({ role: "admin" });
    const r = await exportTable("issues", { tab: "Open" }, DATA.issues, async () => null);
    expect(r!.rows).toBe(DATA.issues.filter((i) => i.status === "Open").length);
    expect(logged("data.exported").at(-1)).toMatchObject({ cat: "Data", target: expect.stringMatching(/^Issues: \d+ of \d+ rows, CSV; filters: tab Open; file demo-issues-\d{8}T\d{6}Z\.csv$/) });
    // personal data: a step-up for exactly this export, used once
    expect(await exportTable("people", {}, DATA.people, async () => null)).toBeNull(); // cancelled
    const step = async (purpose: string) => { const o = await stepUpOptions(purpose); return confirmStepUp(purpose, { method: "totp", password: "", code: o.demoCode! }); };
    await expect(exportTable("people", {}, DATA.people, () => step("export:access"))).rejects.toThrow(/not valid any more/);
    expect((await exportTable("people", {}, DATA.people, step))!.rows).toBe(DATA.people.length);
    expect(logged("data.exported").at(-1)).toMatchObject({ cat: "Security" });
  });
});

describe("demonstration: evidence keeps its retention period (GAP-090)", () => {
  it("a recent item is refused with the day it becomes deletable, unless it was uploaded by mistake (second admin, audited apart)", async () => {
    appStore.set({ role: "admin" });
    const { id } = await createEvidence({ name: "Wrong export", type: "CSV", note: "" });
    const e = evInit(DATA.evidence.find((x) => x.id === id));
    expect(deleteRetention(e, "retention").block).toMatch(/^Control evidence is kept for 84 months: this item can be deleted from \d{4}-\d{2}-\d{2}\. An item uploaded by mistake/);
    await expect(requestDelete(id, "Superseded by a newer screenshot")).rejects.toThrow(/^Control evidence is kept for 84 months/);
    await requestDelete(id, "Exported the wrong company's records", "error");
    appStore.set({ role: "admin2" });
    expect(await decideDelete(id, "approve", "Checked the export")).toBe(true);
    expect(logged("evidence.deleted.uploaded_in_error").at(-1)!.target).toMatch(new RegExp(`^${id} v1; Uploaded in error, before the retention period ends`));
  });
  it("an item older than the period is deleted as before; the uploaded-in-error exception ends 30 days after upload", async () => {
    appStore.set({ role: "admin" });
    const old = evInit(DATA.evidence.find((x) => x.id === "EV-205")); old.history[0].at = "2019-01-01"; old.deleteRequest = undefined;
    await requestDelete(old.id, "Superseded by the Q4 access review");
    appStore.set({ role: "admin2" });
    expect(await decideDelete(old.id, "approve", "Checked the Q4 review")).toBe(true);
    expect(logged("evidence.deleted").at(-1)!.target).toMatch(/^EV-205 /);
    appStore.set({ role: "admin" });
    const late = evInit(DATA.evidence.find((x) => x.id === "EV-206")); late.history[0].at = "2026-01-01"; late.deleteRequest = undefined;
    await expect(requestDelete(late.id, "Exported the wrong company's records", "error")).rejects.toThrow(/applies only when deletion is requested within 30 days of upload/);
  });
});

describe("demonstration: a manual Pass needs evidence accepted by someone other than the owner (GAP-091)", () => {
  it("refuses Pass without it, allows Fail, and allows Pass once a different person accepted linked evidence", async () => {
    appStore.set({ role: "owner" });
    const c = DATA.controls.find((x) => { const was = x.owner; x.owner = "Owen Hart"; const ok = !whyCannotSetStatus(x); if (!ok) x.owner = was; return ok; })!;
    expect(c).toBeTruthy();
    expect(whyCannotSetStatusTo(c, "Pass")).toMatch(/^Pass needs at least one evidence item with a file, linked to this control/);
    await expect(setControlStatus(c.id, "Pass", "Policy approved by the board")).rejects.toThrow(/^Pass needs at least one evidence item/);
    expect(await setControlStatus(c.id, "Fail", "Minutes for Q3 are missing")).toBe(true);
    // collected by Jordan, accepted by the owner: does not count
    appStore.set({ role: "admin" }); const { id } = await createEvidence({ name: "Board minutes Q3", type: "PDF", note: "", controls: [c.id] }); await addAttachment(id, "minutes.pdf");
    appStore.set({ role: "owner" }); await reviewEvidence(id, "Accepted", "", true);
    expect(whyCannotSetStatusTo(c, "Pass")).not.toBeNull();
    // the links changed: back to review; accepted by Casey: counts
    appStore.set({ role: "admin" }); await updateEvidence(id, { name: "Board minutes Q3", type: "PDF", note: "", controls: [c.id] });
    appStore.set({ role: "admin2" }); await reviewEvidence(id, "Accepted", "", true);
    appStore.set({ role: "owner" });
    expect(whyCannotSetStatusTo(c, "Pass")).toBeNull();
    expect(await setControlStatus(c.id, "Pass", "Policy approved by the board")).toBe(true);
    expect(logged("control.status.changed").at(-1)!.target).toBe(`${c.id}: Fail → Pass by Owen Hart: Policy approved by the board; evidence ${id} accepted by Casey Morgan`);
  });
});

describe("demonstration: a hand-set Pass falls when its evidence is changed or deleted (BP-007)", () => {
  /** A new control of Owen's, set to Pass on `n` items collected by Jordan and accepted by Casey. */
  async function passed(n: number) {
    appStore.set({ role: "admin" }); const { id: c } = await createControl({ title: "Board minutes are kept", domain: "Governance", owner: "Owen Hart" }) as { id: string }; const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      appStore.set({ role: "admin" }); const { id } = await createEvidence({ name: `Minutes ${i}`, type: "PDF", note: "", controls: [c] }); await addAttachment(id, "minutes.pdf");
      appStore.set({ role: "admin2" }); await reviewEvidence(id, "Accepted", "", true); ids.push(id);
    }
    appStore.set({ role: "owner" }); await setControlStatus(c, "Pass", "Policy approved by the board"); appStore.set({ role: "admin" });
    return { c, ev: ids[0], status: () => DATA.controls.find((x) => x.id === c)!.status };
  }
  const input = { name: "Minutes", type: "PDF", note: "" };
  const paths: [string, (ev: string) => Promise<unknown>][] = [
    ["edited", (ev) => updateEvidence(ev, input)], ["unlinked", (ev) => updateEvidence(ev, { ...input, controls: [] })], ["versioned", (ev) => createVersion(ev, "Corrected minutes")],
    ["given a file", (ev) => addAttachment(ev, "annex.pdf")], ["left without a file", (ev) => removeAttachment(ev, 0, "This is the wrong file")],
    ["deleted", async (ev) => { await requestDelete(ev, "Exported the wrong company's records", "error"); appStore.set({ role: "admin2" }); await decideDelete(ev, "approve", "Checked the export"); }],
  ];
  it.each(paths)("%s: Needs evidence, or still Pass on other independent evidence", async (_n, act) => {
    const one = await passed(1); expect(one.status()).toBe("Pass"); await act(one.ev); expect(one.status()).toBe("Needs evidence");
    expect(logged("control.status.changed").at(-1)!.target).toMatch(new RegExp(`^${one.c}: Pass → Needs evidence by System: evidence ${one.ev} `));
    const two = await passed(2); await act(two.ev); expect(two.status()).toBe("Pass");
  });
  it("a control an engagement holds frozen keeps its Pass until the engagement completes", async () => {
    const { c, ev, status } = await passed(1); const a = DATA.audits.find((x) => x.id === "AUD-05")!;
    await setShared(a.id, "controls", c, true); await freezePopulations(a.id);
    await createVersion(ev, "Corrected minutes"); expect(status()).toBe("Pass"); expect(logged("control.status.held").map((e) => e.actor)).toEqual(["System"]);
    await advanceStage(a.id, "Closing with the report delivered"); expect(status()).toBe("Needs evidence");
  });
});
