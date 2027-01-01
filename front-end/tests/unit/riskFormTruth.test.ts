import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { body, error, world, type Who, type World } from "./identityHarness";
import { EXPORT_DATASETS } from "@/lib/exportDatasets";
import { riskAcceptRecordedText, setAcceptRules } from "@/lib/riskData";
import { RISK_ACCEPT_NOT_APPROVED, RISK_ANALYST_ACCEPT_BLOCK, riskAcceptSodBlock, riskWhoAcceptsText } from "@/lib/rulesWs";
import { getActor } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { handle } from "@/server/core";
import { project } from "@/server/ws/assistant";
import { acceptPeopleBlock, acceptRoleBlock } from "@/features/risk/services/risks";

/* A risk shows only what a person recorded, its acceptance form is off with the server's reason when the company's settings refuse it, and the
   answer to a recorded acceptance names the decision it waits for. Synthetic people and companies only. */
let x: World; let jordan: Who; let casey: Who; let owen: Who; let ana: Who; let sam: Who;
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); owen = await m("owen", "Owen Hart", "owner"); ana = await m("ana", "Ana Silva", "analyst"); sam = await m("sam", "Sam Lee", "analyst");
  await x.call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
});
afterEach(() => { setAcceptRules(undefined); appStore.set({ role: "admin" }); });
const ok = (r: { status: number; body?: unknown }) => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r; };
const post = (who: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", `ws/${path}`, b, who.cookie);
type Row = Record<string, unknown> & { id: string; review: string; l: number; i: number; rl: number; ri: number };
type Data = { risks: Row[]; acceptRules: { needsApproved: boolean; analystMay: boolean; ownerMay: "never" | "concurrence" | "alone"; months: number } };
const data = async (who: Who) => body<Data>(ok(await x.call("GET", "ws/data/risk", {}, who.cookie)));
async function risk(rl: number, ri: number, approve = true) {
  const id = body<{ id: string }>(ok(await post(sam, "risks", { title: "Legacy VPN", desc: "Remote access", cat: "Technology", ownerId: owen.id, l: 5, i: 5, rl, ri }))).id;
  if (approve) { ok(await post(sam, `risks/${id}/controls`, { controlId: "GOV-1" })); ok(await post(sam, `risks/${id}/submit`)); ok(await post(casey, `risks/${id}/approve`)); }
  return id;
}
const accept = (who: Who, id: string, more: Record<string, unknown> = {}) => post(who, `risks/${id}/accept`, { why: "Compensating controls cover the exposure until the migration", until: new Date(x.w.clock + 60 * 86400_000).toISOString().slice(0, 10), ...more });

describe("a risk shows only what a person recorded", () => {
  it("no team or region is stored with a new risk, exported, sent to the AI model or read by a company key", async () => {
    const id = await risk(2, 2); const r = (await data(ana)).risks.find((y) => y.id === id)!;
    expect(r).not.toHaveProperty("team"); expect(r).not.toHaveProperty("jur");
    const older = { ...r, team: "Engineering", jur: "Global" }; const ds = EXPORT_DATASETS.risks;
    expect(ds.columns.map((c) => c.header)).not.toEqual(expect.arrayContaining(["Team"])); expect(ds.columns.map((c) => c.header)).not.toContain("Jurisdiction");
    expect(ds.search!(older)).not.toContain("Engineering"); expect(Object.keys(ds.filters!)).not.toEqual(expect.arrayContaining(["team"]));
    expect(project(older)).toMatchObject({ title: "Legacy VPN" }); expect(JSON.stringify(project(older))).not.toMatch(/Engineering|Global/);
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const rec = (await t.get<Record<string, unknown>>("risk", id))!; await t.update("risk", id, { ...rec.data, team: "Engineering", jur: "Global" }, rec.version); });
    for (const path of ["ws/data/risk", "ws/query/risks"]) { const r1 = ok(await x.call("GET", path, {}, ana.cookie)); expect(JSON.stringify(r1.body), path).toContain("Legacy VPN"); expect(JSON.stringify(r1.body), path).not.toMatch(/"(team|jur)":/); }
    const key = body<{ full: string }>(ok(await post(jordan, "api-keys", { label: "Reporting", scope: "Read" }))).full;
    const v1 = await handle(x.d, { method: "GET", path: ["v1", "risks"], body: {}, ip: x.w.ip, cookies: {}, query: {}, headers: { authorization: `Bearer ${key}` } }); expect(v1.status).toBe(200); expect(JSON.stringify(v1.body)).toContain("Legacy VPN"); expect(JSON.stringify(v1.body)).not.toMatch(/"team"|"jur"/);
  });
});

describe("the acceptance form knows the company's settings", () => {
  it("an analyst, and a review that is not approved, are refused by the form with the server's own words", async () => {
    const id = await risk(1, 3); const draft = await risk(1, 3, false); const d = await data(ana); expect(d.acceptRules).toEqual({ needsApproved: true, analystMay: false, ownerMay: "concurrence", months: 12 }); setAcceptRules(d.acceptRules);
    const of = (k: string) => d.risks.find((y) => y.id === k)!;
    appStore.set({ role: "analyst" }); expect(acceptRoleBlock(of(id))).toBe(RISK_ANALYST_ACCEPT_BLOCK); expect(error(await accept(ana, id))).toBe(RISK_ANALYST_ACCEPT_BLOCK);
    appStore.set({ role: "admin" }); expect(acceptRoleBlock(of(draft))).toBe(RISK_ACCEPT_NOT_APPROVED); expect(error(await accept(jordan, draft))).toBe(RISK_ACCEPT_NOT_APPROVED); expect(acceptRoleBlock(of(id))).toBeNull();
  });
  it("a company that allows both offers both", async () => {
    for (const [k, v] of [["risk.analystMayAccept", "yes"], ["risk.acceptNeedsApproved", "optional"]]) await x.setting(x.NORTH, k, v);
    const id = await risk(1, 3, false); const d = await data(ana); expect(d.acceptRules).toMatchObject({ needsApproved: false, analystMay: true }); setAcceptRules(d.acceptRules);
    appStore.set({ role: "analyst" }); expect(acceptRoleBlock(d.risks.find((y) => y.id === id)!)).toBeNull(); ok(await accept(ana, id));
  });
});

describe("who the acceptance form is open to", () => {
  const as = (who: Who, name: string) => { appStore.set({ role: who === owen ? "owner" : "admin" }); expect(getActor().name).toBe(name); };
  it("its owner, its editors and everyone else get the same answer from the form and from the server, under every setting", async () => {
    for (const mode of ["never", "concurrence", "alone"] as const) {
      await x.setting(x.NORTH, "risk.ownerMayAccept", mode);
      const own = async (edited: boolean) => { const id = await risk(1, 3); if (edited) { ok(await post(owen, `risks/${id}/scores`, { scores: { l: 4 } })); ok(await post(owen, `risks/${id}/submit`)); ok(await post(casey, `risks/${id}/approve`)); } return id; };
      for (const edited of [false, true]) {
        const id = await own(edited); const d = await data(jordan); expect(d.acceptRules.ownerMay).toBe(mode); setAcceptRules(d.acceptRules); const r = d.risks.find((y) => y.id === id)!;
        expect(r.review).toBe("Approved"); expect(r.lastEditedBy).toBe(edited ? "Owen Hart" : "Sam Lee");
        const allowed = mode === "concurrence" || (mode === "alone" && !edited); const why = `${mode}, edited: ${edited}`;
        as(owen, "Owen Hart"); expect(acceptPeopleBlock(r), why).toBe(allowed ? null : riskAcceptSodBlock(true));
        const said = await accept(owen, id); expect(said.status, why).toBe(allowed ? 200 : 403); if (!allowed) expect(error(said)).toBe(riskAcceptSodBlock(true));
        as(jordan, "Jordan Avery"); expect(acceptPeopleBlock(r)).toBeNull();
      }
    }
  });
  it("above 15 the owner never records it, and the demonstration keeps its own rule", async () => {
    const id = await risk(4, 5); const d = await data(jordan); setAcceptRules(d.acceptRules); const r = d.risks.find((y) => y.id === id)!;
    as(owen, "Owen Hart"); expect(acceptPeopleBlock(r)).toBe(riskAcceptSodBlock(true)); setAcceptRules(undefined); expect(acceptPeopleBlock({ ...r, rl: 1, ri: 2 })).toBe(riskAcceptSodBlock(true));
  });
  it("the page says who may accept, in the company's own rule", () => {
    expect(riskWhoAcceptsText("never")).toBe("Whoever owns, last edited or submitted a risk cannot accept it.");
    expect(riskWhoAcceptsText("concurrence")).toBe("Whoever last edited or submitted a risk cannot accept it. Its owner can, and a Company Admin or Risk Analyst who did not work on it must then concur.");
    expect(riskWhoAcceptsText("alone")).toBe("Whoever last edited or submitted a risk cannot accept it. Its owner can, if they did neither.");
  });
  it("the company's longest acceptance reaches the form", async () => { await x.setting(x.NORTH, "risk.maxAcceptanceMonths", 3); expect((await data(ana)).acceptRules.months).toBe(3); });
});

describe("the answer to a recorded acceptance", () => {
  it("names the decision it waits for: the committee, a second person, concurrence or the Board evidence", async () => {
    const waits = async (r: Promise<{ status: number; body?: unknown }>) => body<{ awaiting: string }>(ok(await r)).awaiting;
    expect(await waits(accept(jordan, await risk(3, 4)))).toBe("committee");
    expect(await waits(accept(jordan, await risk(4, 5), { board: { ref: `BRD-${new Date(x.w.clock).getUTCFullYear()}-04`, date: new Date(x.w.clock - 86400_000).toISOString().slice(0, 10), body: "Board of Directors", minutes: "Minutes item 5" } }))).toBe("board");
    await x.setting(x.NORTH, "risk.fourEyesFrom", "low"); await x.setting(x.NORTH, "risk.ownerMayAccept", "concurrence");
    expect(await waits(accept(jordan, await risk(2, 2)))).toBe("second"); expect(await waits(accept(owen, await risk(2, 2)))).toBe("concurrence");
    expect((["board", "committee", "second", "concurrence"] as const).map((k) => riskAcceptRecordedText(k))).toEqual(["Board evidence recorded. Someone else now verifies it.", "Acceptance recorded. It waits for the Risk Committee.",
      "Acceptance recorded. It waits for a second person's approval.", "Acceptance recorded. It waits for the second line to concur."]);
  });
});
