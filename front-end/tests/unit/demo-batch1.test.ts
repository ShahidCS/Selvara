import { afterEach, describe, expect, it } from "vitest";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { recordTableExport } from "@/services/exports";
import { createEvidence, decideDelete, deleteRetention, evInit, requestDelete, reviewEvidence, updateEvidence } from "@/features/evidence/services/evidence";
import { setControlStatus, whyCannotSetStatus, whyCannotSetStatusTo } from "@/features/controls/services/controls";
import "@/features/team/services/governance"; // registers the retention period the evidence rules read

/* Security batch 1 in the demonstration build: the same rules as the server (tests/unit/ws-batch1.test.ts). Synthetic data only. */
afterEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);

describe("demonstration: table exports are logged (GAP-032, GAP-038, GAP-041, GAP-066)", () => {
  it("'Export selected' writes the same action as production, with the count", async () => {
    await recordTableExport("people.workforce.exported", 3, 10);
    await recordTableExport("access.inventory.exported", 2, 2);
    expect(logged("people.workforce.exported").at(-1)).toMatchObject({ target: "3 of 10 people, selected rows (CSV)", cat: "Access" });
    expect(logged("access.inventory.exported").at(-1)!.target).toBe("2 of 2 access grants, selected rows (CSV)");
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
    expect(whyCannotSetStatusTo(c, "Pass")).toMatch(/^Pass needs at least one evidence item linked to this control/);
    await expect(setControlStatus(c.id, "Pass", "Policy approved by the board")).rejects.toThrow(/^Pass needs at least one evidence item/);
    expect(await setControlStatus(c.id, "Fail", "Minutes for Q3 are missing")).toBe(true);
    // collected by Jordan, accepted by the owner: does not count
    appStore.set({ role: "admin" }); const { id } = await createEvidence({ name: "Board minutes Q3", type: "PDF", note: "", controls: [c.id] });
    appStore.set({ role: "owner" }); await reviewEvidence(id, "Accepted", "");
    expect(whyCannotSetStatusTo(c, "Pass")).not.toBeNull();
    // the links changed: back to review; accepted by Casey: counts
    appStore.set({ role: "admin" }); await updateEvidence(id, { name: "Board minutes Q3", type: "PDF", note: "", controls: [c.id] });
    appStore.set({ role: "admin2" }); await reviewEvidence(id, "Accepted", "");
    appStore.set({ role: "owner" });
    expect(whyCannotSetStatusTo(c, "Pass")).toBeNull();
    expect(await setControlStatus(c.id, "Pass", "Policy approved by the board")).toBe(true);
    expect(logged("control.status.changed").at(-1)!.target).toBe(`${c.id}: Fail → Pass by Owen Hart: Policy approved by the board; evidence ${id} accepted by Casey Morgan`);
  });
});
