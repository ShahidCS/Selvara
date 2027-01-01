import { beforeEach, describe, expect, it } from "vitest";
import { body, error, world, type Who, type World } from "./identityHarness";
import type { ActionItem, Owned } from "@/lib/actionable";
import type { Risk } from "@/server/ws/risk";
import { RISK_CLOSED_BLOCK, RISK_EDIT_ACCEPT_PENDING, RISK_EXPIRED_SUBMIT } from "@/lib/rulesWs";
import { RISK_REVIEW_OWNER_ONLY } from "@/lib/riskReview";
import { RISK_NO_REGISTER_ADMIN } from "@/server/ws/risk";

/* What people are told about their risks, and a review that changes nothing (SOD_MATRIX section 25). Through `handle`, as /api runs it.
   Synthetic people and companies only. */
let x: World; let jordan: Who; let casey: Who; let owen: Who; let ana: Who; let priya: Who;
beforeEach(async () => {
  x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
  jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); owen = await m("owen", "Owen Hart", "owner"); ana = await m("ana", "Ana Silva", "analyst"); priya = await m("priya", "Priya Nair", "employee");
  await x.call("POST", "ws/controls/adopt", { ids: ["GOV-1", "GOV-2"], ownerId: owen.id }, jordan.cookie);
});
const ok = (r: { status: number; body?: unknown }, code = 200) => { expect(r.status, JSON.stringify(r.body)).toBe(code); return r; };
const day = (n: number) => new Date(x.w.clock + n * 86400_000).toISOString().slice(0, 10);
const post = (who: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", `ws/${path}`, b, who.cookie);
async function risk(owner = owen, rl = 2, ri = 2) { return body<{ id: string }>(ok(await post(ana, "risks", { title: "Legacy VPN", desc: "Remote access", cat: "Technology", ownerId: owner.id, l: 4, i: 4, rl, ri }))).id; }
async function approved(owner = owen, rl = 2, ri = 2) {
  const id = await risk(owner, rl, ri); ok(await post(ana, `risks/${id}/controls`, { controlId: "GOV-1" })); ok(await post(ana, `risks/${id}/submit`)); ok(await post(casey, `risks/${id}/approve`)); return id;
}
const read = async (id: string) => (await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.get<Risk>("risk", id)))!.data;
const change = (id: string, fn: (r: Risk) => void) => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const rec = (await t.get<Risk>("risk", id))!; fn(rec.data); await t.update("risk", id, rec.data, rec.version); });
const work = async (who: Who) => body<{ tasks: ActionItem[]; owned: Owned }>(ok(await x.call("GET", "ws/data/actionable", {}, who.cookie)));
const NOTE = "Checked the gateway list; the exposure is the same.";
const WHY = "Compensating controls cover the exposure until the migration";
async function accepted(owner = owen, rl = 1, ri = 3) {
  const id = await approved(owner, rl, ri); await change(id, (r) => { r.status = "Accepted"; r.treat = "Accept"; r.acceptance = { by: "Jordan Avery, Company Admin", at: day(0), until: day(90), note: WHY, comp: "", recordedBy: "Jordan Avery", recordedById: jordan.id, score: rl * ri }; });
  return id;
}

describe("a review that changes nothing", () => {
  it("the owner records it with a note: the review day moves, the scores, the approval and the last editor stay", async () => {
    const id = await approved(); await change(id, (r) => { r.reviewed = day(-40); }); const was = await read(id);
    ok(await post(owen, `risks/${id}/reviewed`, { note: NOTE })); const now = await read(id);
    expect(now.reviewed).toBe(day(0));
    for (const k of ["l", "i", "cl", "ci", "rl", "ri", "review", "status", "approvedById", "lastEditedById"] as const) expect(now[k], k).toBe(was[k]);
    expect(now.history.at(-1)).toMatchObject({ by: "Owen Hart", a: `Reviewed without a change: ${NOTE}` });
    expect(x.log("risk.reviewed").map((e) => [e.actor, e.target])).toEqual([["Owen Hart", `${id}: ${NOTE}`]]);
  });
  it("nobody else records it, and not without a note", async () => {
    const id = await approved(); for (const w of [ana, jordan, casey]) { const r = await post(w, `risks/${id}/reviewed`, { note: NOTE }); expect(r.status).toBe(403); expect(error(r)).toBe(RISK_REVIEW_OWNER_ONLY); }
    const r = await post(owen, `risks/${id}/reviewed`, { note: "same" }); expect(r.status).toBe(400); expect(error(r)).toContain("at least 10 characters"); expect(x.log("risk.reviewed")).toHaveLength(0);
  });
  it("a closed risk, an acceptance that ran out and one that waits for a decision keep their own rules", async () => {
    const id = await approved();
    for (const [fn, why] of [[(r: Risk) => { r.status = "Closed"; }, RISK_CLOSED_BLOCK], [(r: Risk) => { r.status = "Expired"; }, RISK_EXPIRED_SUBMIT]] as const) { await change(id, fn); expect(error(await post(owen, `risks/${id}/reviewed`, { note: NOTE }))).toBe(why); }
    const high = await approved(owen, 3, 4); ok(await post(jordan, `risks/${high}/accept`, { why: WHY, until: day(60) })); expect(error(await post(owen, `risks/${high}/reviewed`, { note: NOTE }))).toBe(RISK_EDIT_ACCEPT_PENDING);
  });
  it("an owner whose role does not open the register records it from My Work, on their own risks only", async () => {
    const id = await risk(priya); const other = await risk(owen); await change(id, (r) => { r.reviewed = day(-400); });
    const w = await work(priya); expect(w.tasks.find((t) => t.id === `risk-due:${id}`)).toMatchObject({ kind: "risk-due", path: null, own: `review:${id}`, decision: false });
    expect(w.owned.reviews).toEqual([{ id, title: "Legacy VPN", band: "Medium", reviewed: day(-400) }]);
    expect((await post(priya, `risks/${id}/reviewed`, { note: NOTE })).status).toBe(403);
    ok(await post(priya, `work/owned/risks/${id}/reviewed`, { note: NOTE }), 200); expect((await read(id)).reviewed).toBe(day(0));
    expect(x.log("risk.reviewed")[0].target).toBe(`${id}: ${NOTE}; by the owner from My Work`);
    expect((await work(priya)).tasks.find((t) => t.id === `risk-due:${id}`)).toBeUndefined();
    expect((await post(priya, `work/owned/risks/${other}/reviewed`, { note: NOTE })).status).toBe(404);
    expect((await post(owen, `work/owned/risks/${other}/reviewed`, { note: NOTE })).status).toBe(403); // their role opens Risk: recorded there
  });
  it("My Work lists the review from the day it is due, with the company's cadence", async () => {
    const id = await approved(); await change(id, (r) => { r.reviewed = day(-20); }); expect((await work(owen)).tasks.some((t) => t.kind === "risk-due")).toBe(false);
    await change(id, (r) => { r.reviewed = day(-400); }); const [task] = (await work(owen)).tasks.filter((t) => t.kind === "risk-due");
    expect(task).toMatchObject({ id: `risk-due:${id}`, path: `/ws/risk/${id}`, title: `Review risk ${id} Legacy VPN` }); expect((await work(ana)).tasks.some((t) => t.kind === "risk-due")).toBe(false);
  });
});

describe("a score change that ends an acceptance", () => {
  const ENDED = /^The acceptance of risk/;
  it("tells the owner and whoever recorded it, with the risk's page, and not the person who changed the score", async () => {
    const id = await accepted(); ok(await post(ana, `risks/${id}/scores`, { scores: { rl: 3, ri: 4 } }));
    for (const w of [owen, jordan]) { const n = x.told(w.id, ENDED); expect(n).toHaveLength(1); expect(n[0].text).toMatch(/was withdrawn: residual rose to High \(12\).*The risk is open again/); expect(n[0].link).toBe(`/ws/risk/${id}`); }
    expect(x.told(ana.id, ENDED)).toHaveLength(0); expect((await read(id)).status).toBe("Open");
  });
  it("an owner whose role does not open the register is sent to My Work, and an owner who changed it is not told", async () => {
    const id = await accepted(priya); ok(await post(ana, `risks/${id}/scores`, { scores: { rl: 3, ri: 4 } })); expect(x.told(priya.id, ENDED)[0].link).toBe("/ws/work");
    const mine = await accepted(owen); ok(await post(owen, `risks/${mine}/score`, { field: "rl", value: 5 })); expect(x.told(owen.id, ENDED)).toHaveLength(0); expect(x.told(jordan.id, ENDED)).toHaveLength(2);
  });
  it("an import tells each person once for all of them", async () => {
    const ids: string[] = []; for (let i = 0; i < 5; i++) ids.push(await accepted());
    const rows = ids.map((id) => ({ id, title: "Legacy VPN", cat: "Technology", owner: "Owen Hart", l: 4, i: 4, rl: 4, ri: 4, treat: "Mitigate" }));
    const st = body<{ approvalId: string }>(ok(await post(ana, "risks/import", { fileName: "register.csv", rows, scale: "1-5" })));
    ok(await post(casey, `risk-imports/${st.approvalId}/approve`, { reason: "Compared with the source register" }));
    for (const w of [owen, jordan]) { const n = x.told(w.id, /acceptances of 5 risks|^The acceptance/); expect(n).toHaveLength(1); expect(n[0].text).toContain("and 2 more"); expect(n[0].link).toBe("/ws/risk"); }
  });
});

describe("the outcome of a request about a risk", () => {
  it("whoever submitted the risk, and its owner, are told it was approved, each once and never the person who decided", async () => {
    const id = await approved(); for (const w of [ana, owen]) expect(x.told(w.id, /approved risk/).map((n) => [n.text, n.link])).toEqual([[`Casey Morgan approved risk ${id} Legacy VPN.`, `/ws/risk/${id}`]]); expect(x.told(casey.id, /approved risk/)).toHaveLength(0);
  });
  it("changes asked for, with the reason and the page", async () => {
    const id = await risk(); ok(await post(ana, `risks/${id}/controls`, { controlId: "GOV-1" })); ok(await post(ana, `risks/${id}/submit`)); ok(await post(casey, `risks/${id}/request-changes`, { note: "Say who is exposed" }));
    for (const w of [ana, owen]) expect(x.told(w.id, /asked for changes/)[0]).toMatchObject({ text: `Casey Morgan asked for changes to risk ${id}: Say who is exposed`, link: `/ws/risk/${id}` });
  });
  it("whoever imported a file is told it was rejected and why, or applied", async () => {
    const id = await risk(); const rows = [{ id, title: "Legacy VPN gateway", cat: "Technology", owner: "Owen Hart", l: 4, i: 4, rl: 2, ri: 2, treat: "Mitigate" }];
    const stage = async () => body<{ approvalId: string }>(ok(await post(ana, "risks/import", { fileName: "register.csv", rows, scale: "1-5" }))).approvalId;
    ok(await post(casey, `risk-imports/${await stage()}/reject`, { reason: "The owners are out of date" }));
    expect(x.told(ana.id, /rejected "Risk import/)[0]).toMatchObject({ text: 'Casey Morgan rejected "Risk import register.csv: 0 new, 1 update": The owners are out of date', link: "/ws/risk" });
    ok(await post(casey, `risk-imports/${await stage()}/approve`, { reason: "Compared with the source register" })); expect(x.told(ana.id, /approved "Risk import/)).toHaveLength(1);
  });
  it("an import that changes risks is refused when nobody could decide it", async () => {
    const id = await risk(); const rows = [{ id, title: "Legacy VPN gateway", cat: "Technology", owner: "Owen Hart", l: 4, i: 4, rl: 2, ri: 2, treat: "Mitigate" }];
    x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} });
    const r = await post(ana, "risks/import", { fileName: "register.csv", rows, scale: "1-5" }); expect(r.status).toBe(400); expect(error(r)).toContain("Compliance Lead"); expect(x.log("risk.import.staged")).toHaveLength(0);
    ok(await post(ana, "risks/import", { fileName: "new.csv", rows: [{ ...rows[0], id: "" }], scale: "1-5" })); // new risks need no decision
    x.dir.govPlatform.set(x.NORTH, { tier: "standard", locks: {} }); for (const w of [casey]) ok(await post(jordan, `members/${w.id}/suspend`, { reason: "Unusual sign-ins are being checked" }));
    expect(error(await post(jordan, "risks/import", { fileName: "register.csv", rows, scale: "1-5" }))).toBe(RISK_NO_REGISTER_ADMIN);
  });
});
