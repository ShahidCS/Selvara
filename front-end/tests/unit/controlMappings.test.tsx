import { vi } from "vitest";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { body, error, world, type Who, type World } from "./identityHarness";
import { WS_AUDIT } from "@/lib/audit";
import { DATA, FRAMEWORK_REQS } from "@/lib/data";
import { fwEdits, reqCtrl, seedReqCtrl } from "@/lib/frameworks";
import { appStore } from "@/lib/store";
import { RequirementsSatisfied } from "@/features/controls/MappingViews";
import { addMapping, removeMapping } from "@/features/controls/services/controls";

/* A mapped requirement code can be taken off the control it was added to, by whoever may add one, with an entry in the audit log. The
   requirement's own map follows for a catalogue code. Synthetic people and companies only. */
type Maps = Record<string, string[]>;

describe("removing a mapped code on the server", () => {
  let x: World; let jordan: Who; let ana: Who; let id: string;
  beforeEach(async () => {
    x = world(); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]); ana = await x.member("ana@northwind.example", "Ana Silva", [x.NORTH, "analyst"]);
    id = body<{ id: string }>(await x.call("POST", "ws/controls", { title: "Quarterly access review", domain: "Identity & Access" }, jordan.cookie)).id;
    for (const ref of ["CC6.1", "CC9.99x"]) expect((await x.call("POST", `ws/controls/${id}/mappings`, { fw: "soc2", ref }, jordan.cookie)).status).toBe(200);
  });
  const off = (who: Who, ref: string) => x.call("POST", `ws/controls/${id}/mappings`, { fw: "soc2", ref, on: false }, who.cookie);
  const map = async () => body<{ controls: { id: string; map: Maps }[] }>(await x.call("GET", "ws/data/controls", {}, jordan.cookie)).controls.find((c) => c.id === id)!.map;
  const reqs = async () => body<{ state: Record<string, { reqCtrl: Maps }> }>(await x.call("GET", "ws/data/frameworks", {}, jordan.cookie)).state.soc2.reqCtrl;
  it("a code outside the catalogue, and a catalogue code on both sides, each audited once", async () => {
    expect((await off(jordan, "CC9.99x")).status).toBe(200); expect(await map()).toEqual({ soc2: ["CC6.1"] });
    expect((await off(jordan, "CC6.1")).status).toBe(200); expect(await map()).toEqual({}); expect((await reqs())["CC6.1"]).toBeUndefined();
    expect((await off(jordan, "CC6.1")).status).toBe(200); // it is off already
    expect(x.log("control.mapping.removed").map((e) => [e.actor, e.target])).toEqual([["Jordan Avery", `${id} ✕ soc2 CC9.99x`], ["Jordan Avery", `${id} ✕ soc2 CC6.1`]]);
  });
  it("only a role that may add one", async () => {
    const r = await off(ana, "CC9.99x"); expect(r.status).toBe(403); expect(error(r)).toContain("changing controls"); expect((await map()).soc2).toHaveLength(2); expect(x.log("control.mapping.removed")).toHaveLength(0);
  });
  it("a framework the control does not map changes nothing and writes no entry", async () => {
    for (const fw of ["iso27001", "no-such-framework", "constructor", "__proto__"]) { const r = await x.call("POST", `ws/controls/${id}/mappings`, { fw, ref: "CC6.1", on: false }, jordan.cookie); expect(r.status, fw).toBe(200); expect(body<Maps>(r), fw).toEqual({ soc2: ["CC6.1", "CC9.99x"] }); }
    expect(x.log("control.mapping.removed")).toHaveLength(0);
  });
  it("not on an archived control", async () => {
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const c = (await t.get<Record<string, unknown>>("control", id))!; await t.update("control", id, { ...c.data, archived: { at: "2026-12-01", by: "Jordan Avery", reason: "Replaced by another control" } }, c.version); });
    expect((await off(jordan, "CC9.99x")).status).toBe(403);
  });
});

describe("the demonstration and the control's page", () => {
  const FW = "soc2"; const c = () => DATA.controls[0]; let was: Maps;
  beforeEach(() => { appStore.set({ role: "admin" }); fwEdits.set({ NA: {}, MOD: {}, SCOPE: {}, SNOOZE: {}, REQ_CTRL: null }); was = structuredClone(c().map); seedReqCtrl(); });
  it("adds a code once and removes it, on both sides for a catalogue code", async () => {
    const free = FRAMEWORK_REQS[FW].r.map((r) => r[0]).find((r) => !(c().map[FW] ?? []).includes(r) && !(reqCtrl()[FW][r] ?? []).includes(c().id))!;
    try {
      for (const ref of [free, free, "CC9.99x"]) await addMapping(c().id, FW, ref);
      expect(c().map[FW].filter((r: string) => r === free)).toHaveLength(1); expect(reqCtrl()[FW][free]).toContain(c().id);
      for (const ref of [free, "CC9.99x"]) await removeMapping(c().id, FW, ref);
      expect(c().map[FW] ?? []).toEqual(was[FW] ?? []); expect(reqCtrl()[FW][free] ?? []).not.toContain(c().id);
      expect(WS_AUDIT.filter((e) => e.action === "control.mapping.removed").map((e) => e.target)).toEqual([`${c().id} ✕ ${FW} ${free}`, `${c().id} ✕ ${FW} CC9.99x`]);
    } finally { c().map = was; }
    appStore.set({ role: "analyst" }); await expect(removeMapping(c().id, FW, "CC6.1")).rejects.toThrow(/changing controls/);
  });
  it("each code has its Remove button for whoever may map, and none for the others", () => {
    const row = { id: "C-1", title: "Access review", map: { soc2: ["CC6.1", "CC9.99x"] } };
    const page = renderToStaticMarkup(<RequirementsSatisfied c={row} onRemove={() => {}} />); const read = renderToStaticMarkup(<RequirementsSatisfied c={row} />);
    for (const ref of ["CC6.1", "CC9.99x"]) { expect(page).toContain(`aria-label="Remove SOC 2 ${ref} from C-1"`); expect(read).not.toContain("Remove"); }
  });
  it("a role that does not open Frameworks reads the codes as plain text", () => {
    const row = { id: "C-1", title: "Access review", map: { soc2: ["CC6.1"] } };
    expect(renderToStaticMarkup(<RequirementsSatisfied c={row} />)).toContain('aria-label="Open SOC 2 requirement CC6.1"');
    appStore.set({ role: "analyst" }); const t = renderToStaticMarkup(<RequirementsSatisfied c={row} />); expect(t).not.toContain("<button"); expect(t).toContain("CC6.1");
  });
});
