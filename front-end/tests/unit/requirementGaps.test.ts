import { beforeEach, describe, expect, it } from "vitest";
import { body, world, type Who, type World } from "./identityHarness";
import { DATA, FRAMEWORK_REQS } from "@/lib/data";
import { fwEdits, fwGaps, reqCtrl, seedReqCtrl } from "@/lib/frameworks";
import { appStore } from "@/lib/store";
import { exportGapAssessment } from "@/features/frameworks/services/frameworks";
import { WS_AUDIT } from "@/lib/audit";

/* What counts as an open gap: a requirement not met, partially met or not assessed; never one marked not applicable. One rule for the page,
   the gap assessment and the audit log. Synthetic data only. */
type File = { file?: { content: string }; content?: string };
const lines = (f: File) => (f.file?.content ?? f.content ?? "").split("\r\n").slice(1);

describe("open gaps on the server", () => {
  let x: World; let jordan: Who; let owen: Who;
  beforeEach(async () => {
    x = world(); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]); owen = await x.member("owen@northwind.example", "Owen Hart", [x.NORTH, "owner"]);
  });
  const post = async (path: string, b: Record<string, unknown>) => { const r = await x.call("POST", `ws/${path}`, b, jordan.cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r; };
  it("the gap assessment and the audit log leave out what is not applicable and hold the rest that is not met", async () => {
    const fw = body<{ id: string }>(await post("frameworks", { name: "Tiny rule", short: "Tiny", version: "1.0", kind: "Custom", region: "Global", lines: ["Keep a register", "Review it", "Print it", "Publish it", "Retire it"] })).id;
    await post("controls/adopt", { ids: ["GOV-1", "GOV-2"], ownerId: owen.id });
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => {
      const s = await t.get<{ id: string; reqCtrl: Record<string, string[]>; na: Record<string, unknown> }>("fw", fw); const c = (await t.get<{ status: string }>("control", "GOV-1"))!;
      await t.update("control", "GOV-1", { ...c.data, status: "Pass" }, c.version);
      const data = { ...(s?.data ?? { id: fw, scope: true, snooze: false, mod: {} }), reqCtrl: { R1: ["GOV-1"], R2: ["GOV-1", "GOV-2"], R5: ["GOV-2"] }, na: { R3: { reason: "Nothing is printed", by: "Jordan Avery", date: "2026-12-01" } } };
      if (s) await t.update("fw", fw, data, s.version); else await t.insert("fw", fw, data);
    });
    const rows = lines(body<File>(await post("exports", { action: "framework.gap.exported", fw })));
    expect(rows.map((l) => l.split(",").slice(1, 5).join("|").replace(/"/g, ""))).toEqual(["R2|Review it|General|Partially met", "R4|Publish it|General|Not assessed", "R5|Retire it|General|Not met"]);
    expect(x.log("framework.gap.exported").at(-1)!.target).toMatch(/^Tiny rule, 3 gaps; 3 rows;/);
  });
});

describe("open gaps in the demonstration", () => {
  it("the page's figure is the number of rows in the file and in the log", async () => {
    fwEdits.set({ NA: {}, MOD: {}, SCOPE: {}, SNOOZE: {}, REQ_CTRL: null }); seedReqCtrl(); appStore.set({ role: "admin" });
    const FW = "iso27001"; const [r1, r2, r3, r4, r5] = FRAMEWORK_REQS[FW].r.map((r) => r[0]); const pass = DATA.controls.find((c) => c.status === "Pass")!.id; const weak = DATA.controls.find((c) => c.status !== "Pass")!.id;
    const all = FRAMEWORK_REQS[FW].r.map((r) => r[0]); for (const id of all) reqCtrl()[FW][id] = [pass];
    Object.assign(reqCtrl()[FW], { [r2]: [pass, weak], [r3]: [], [r4]: [], [r5]: [weak] }); fwEdits.get().NA[FW] = { [r3]: { reason: "Out of scope for this entity", by: "J. Avery", date: "2026-11-01" } };
    expect(fwGaps(FW)).toEqual({ n: 3, notMet: 1, partly: 1, notAssessed: 1 }); expect(r1).toBeTruthy();
    const st = (id: string) => (id === r2 ? "Partially met" : id === r3 ? "Not applicable" : id === r4 ? "Not assessed" : id === r5 ? "Not met" : "Met");
    const f = await exportGapAssessment(FW, "ISO 27001", FRAMEWORK_REQS[FW].r.map((r) => ({ fw: FW, fwName: "ISO 27001", ref: r[0], title: r[1], group: "", groupName: "", guidance: "", status: st(r[0]), controls: "", naReason: "" }))) as unknown as File;
    expect(lines(f)).toHaveLength(3); expect(WS_AUDIT.find((e) => e.action === "framework.gap.exported")!.target).toMatch(/^ISO 27001, 3 gaps/);
  });
});
