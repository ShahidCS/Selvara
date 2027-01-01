import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ControlDetail } from "@/features/controls/ControlDetail";
import { TestFormPage } from "@/features/controls/ControlForms";
import * as controls from "@/features/controls/services/controls";
import { createIssue } from "@/features/issues/services/issues";
import { IssueFormPage } from "@/features/issues/IssueFormPage";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { engagement } from "./engagementFixture";

/* A failing control says who works on it: the open issues linked to it, or that there is none, with a new issue one step away. A manual test can
   support any control. Synthetic data only. */
const L = { toast: () => undefined, openModal: () => undefined, close: () => undefined }; vi.mock("@/hooks/useLayer", () => ({ useLayer: () => L })); vi.mock("@/components/shell/LayerProvider", () => ({ useLayer: () => L }));
vi.mock("next/router", () => ({ useRouter: () => ({ asPath: "/ws/controls", push: () => undefined, events: { on: () => undefined, off: () => undefined } }) }));
const kept = { controls: DATA.controls, issues: DATA.issues, tests: DATA.tests }; const ctl = (id: string, o: object = {}) => ({ id, title: `Control ${id}`, domain: "Operations", owner: "Owen Hart", status: "Fail", map: {}, ...o });
const as = (role: string) => appStore.set({ role }); const page = (id: string) => renderToStaticMarkup(<ControlDetail id={id} />);
beforeEach(() => { as("owner"); DATA.controls = [ctl("AC-1"), ctl("AC-2")]; DATA.tests = []; DATA.issues = []; vi.stubGlobal("window", { location: { search: "?control=AC-1" }, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), addEventListener: () => undefined, removeEventListener: () => undefined }); });
afterAll(() => { Object.assign(DATA, kept); vi.unstubAllGlobals(); });

describe("the page of a failing control", () => {
  it("says why it fails and that no open issue is linked, and offers one to whoever may write issues", () => {
    let h = page("AC-1"); expect(h).toContain("The control is marked as failing."); expect(h).toContain("No open issue is linked to this control."); expect(h).toContain("Open issue"); expect(h).not.toContain("Remediation is tracked");
    DATA.tests = [{ id: "T-1", name: "MFA enforced", result: "Fail", controls: ["AC-1"], cadence: "Daily" }]; h = page("AC-1"); expect(h).toContain("A mapped test is failing.");
  });
  it("lists the open issues linked to it, and only those", () => {
    DATA.issues = [{ id: "R-61", title: "Enforce MFA", status: "Open", linkedControls: ["AC-1"] }, { id: "R-62", title: "Old finding", status: "Closed", linkedControls: ["AC-1"] }, { id: "R-63", title: "Unrelated", status: "Open", linkedControls: ["AC-2"] }, { id: "R-64", title: "From an earlier release", status: "Open" }] as never;
    const h = page("AC-1"); expect(h).toContain('href="/ws/issues/R-61"'); for (const id of ["R-62", "R-63", "R-64"]) expect(h).not.toContain(id); expect(h).not.toContain("No open issue");
  });
  it("a role that does not open Issues reads the status alone; a control that passes says nothing of issues", () => {
    as("auditor"); const h = page("AC-1"); expect(h).not.toContain("No open issue"); expect(h).not.toContain("Open issue");
    as("owner"); DATA.controls = [ctl("AC-1", { status: "Pass" })]; expect(page("AC-1")).not.toContain("No open issue");
  });
  it("the new issue starts with the control's name and is linked to it when created (demonstration)", async () => {
    const f = renderToStaticMarkup(<IssueFormPage />); expect(f).toContain("AC-1 fails: Control AC-1"); expect(f).toContain("Linked control");
    const { id } = await createIssue({ title: "AC-1 fails", sev: "High", owner: "Owen Hart", due: "Due 14d", control: "AC-1" }) as { id: string }; expect(DATA.issues.find((i) => i.id === id)!.linkedControls).toEqual(["AC-1"]);
    await expect(Promise.resolve().then(() => createIssue({ title: "x", sev: "High", owner: "", due: "", control: "AC-9" }))).rejects.toThrow(/not found, or it is archived/);
  });
  it("on the server: linked at once and recorded; an unknown control is refused and nothing is created", async () => {
    const { co, jordan, owen } = await engagement(); const { id: c } = await co.ok(jordan, "POST", "controls", { title: "MFA is enforced", domain: "Access Control" }) as { id: string };
    const { id } = await co.ok(jordan, "POST", "issues", { title: "MFA is off", ownerId: owen.id, due: co.day(14), control: c }) as { id: string };
    const seen = async () => (await co.ok(jordan, "GET", "data/issues") as { issues: { id: string; linkedControls: string[] }[] }).issues; expect((await seen()).find((x) => x.id === id)!.linkedControls).toEqual([c]);
    expect(co.log("issue.linked").map((x) => x.target)).toEqual([`${id} → ${c}`]); const n = (await seen()).length;
    expect((await co.try(jordan, "issues", { title: "Unknown control", ownerId: owen.id, due: co.day(14), control: "ZZ-9" }))[0]).toBe(404); expect(await seen()).toHaveLength(n);
  });
});
describe("a new manual test", () => {
  it("can support every control, named by ID and title in the order of the IDs", () => {
    DATA.controls = Array.from({ length: 60 }, (_, i) => ctl(`OPS-${60 - i}`)); expect(controls.whyCannotManage()).toBeNull(); const h = renderToStaticMarkup(<TestFormPage />);
    const opts = [...h.matchAll(/<option value="(OPS-\d+)"[^>]*>([^<]*)</g)]; expect(opts).toHaveLength(60); expect(opts[0].slice(1)).toEqual(["OPS-1", "OPS-1 Control OPS-1"]); expect(opts[59][1]).toBe("OPS-60");
  });
});
