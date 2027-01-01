import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
import { LayerProvider } from "@/components/shell/LayerProvider";
import { DATA } from "@/lib/data";
import { EXPORT_DATASETS } from "@/lib/exportDatasets";
import { setModState, appStore } from "@/lib/store";
import { getActor } from "@/lib/sod";
import { TEST_SIGNOFF_SELF } from "@/lib/rulesWs";
import ControlsModule from "@/features/controls/ControlsModule";
import { TestDetail } from "@/features/controls/TestDetail";

/* A Pass that waits for sign-off: the person who recorded it, and an owner of a control it covers, neither sign it off nor return it, and both
   buttons say why; the list of tests shows which Passes wait. Synthetic data only. */
type Row = { id: string; result: string; controls: string[]; pending?: { by: string; byId: string; at: string; note: string } };
const t = DATA.tests.find((x: Row) => x.controls.length) as Row; const c = DATA.controls.find((x) => x.id === t.controls[0]) as { id: string; owner: string }; const owner = c.owner;
beforeEach(() => { appStore.set({ role: "admin" }); c.owner = "Somebody Else"; });
afterEach(() => { delete t.pending; c.owner = owner; setModState("controls.view", "controls"); appStore.set({ role: "admin" }); });
const waits = (by: string) => { t.pending = { by, byId: "u-1", at: "2026-11-01", note: "Checked five changes of forty." }; };
const button = (page: string, name: string) => page.match(new RegExp(`<button[^>]*>(?:<svg.*?</svg>)?${name}</button>`))?.[0] ?? "";
const detail = () => html(<LayerProvider><TestDetail id={t.id} /></LayerProvider>);

describe("a Pass awaiting sign-off", () => {
  it("whoever recorded it is offered neither decision, reads why, and how to replace it", () => {
    waits(getActor().name); const p = detail();
    for (const b of ["Sign off", "Return"]) { expect(button(p, b), b).toContain("disabled"); expect(button(p, b), b).toContain(TEST_SIGNOFF_SELF); }
    expect(p).toContain("Record a new result to replace this Pass.");
  });
  it("an owner of a control it covers reads the same reason on both buttons", () => {
    waits("Somebody Else"); c.owner = getActor().name; const p = detail();
    for (const b of ["Sign off", "Return"]) { expect(button(p, b), b).toContain("disabled"); expect(button(p, b), b).toContain(`you own ${c.id}, which this test covers`); }
  });
  it("anyone else who may record results is offered both", () => {
    waits("Somebody Else"); const p = detail(); for (const b of ["Sign off", "Return"]) expect(button(p, b), b).not.toContain("disabled");
  });
  it("the list shows it beside the recorded result, with a tab, and the export follows the tab", () => {
    setModState("controls.view", "tests"); const list = () => html(<LayerProvider><ControlsModule /></LayerProvider>);
    expect(list()).not.toContain("Awaiting sign-off"); waits("Somebody Else");
    expect(list().match(/Awaiting sign-off/g)!.length).toBeGreaterThanOrEqual(2); // the row's chip and the tab
    const ds = EXPORT_DATASETS["control-tests"]; expect((DATA.tests as Row[]).filter((x) => ds.tab!(x, "signoff")).map((x) => x.id)).toEqual([t.id]);
  });
});
