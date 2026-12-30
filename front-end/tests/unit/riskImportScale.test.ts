import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import type { ImportDiff } from "@/lib/riskImportDiff";
import { IMPORT_SCALE_MISMATCH, IMPORT_SCALE_MISSING, aboveScaleText, scoreRange, toFive, type ImportScale } from "@/lib/riskImportScale";
import { compute, scoreCells, type Parsed } from "@/features/risk/import/convert";
import { commitRiskImport, riskImportDiff } from "@/features/risk/services/riskImport";
import type { Grid } from "@/features/risk/import/parse";

/* The scale of a risk import (owner decision 2026-12-29): the person chooses it, one scale applies to the whole file, every converted score is
   marked and counted before the import, and the server checks and records the choice; the demonstration does the same. Synthetic data only. */
const grid = (...rows: string[][]): Grid => ({ headers: ["Title", "L", "I", "RL", "RI", "ID"], rows }) as Grid;
const MAP = { title: 0, l: 1, i: 2, rl: 3, ri: 4, id: 5 };
const scores = (p: Parsed) => [p._apply!.l, p._apply!.i, p._apply!.rl, p._apply!.ri];
const run = (g: Grid, scale: ImportScale) => compute(g, MAP, "update", scale);

describe("one scale for the whole file", () => {
  it("on the 1 to 5 scale scores are kept as written, also in a column with none above 3", () => {
    const r = run(grid(["Phishing", "4", "5", "2", "3", ""], ["Outage", "5", "4", "2", "2", ""], ["Drift", "3", "3", "1", "3.0", ""]), "1-5");
    expect(r.parsed.map(scores)).toEqual([[4, 5, 2, 3], [5, 4, 2, 2], [3, 3, 1, 3]]);
    expect(r.counts).toMatchObject({ nConv: 0, nConvRows: 0 }); expect(r.parsed.every((p) => !p._apply!.was)).toBe(true);
  });
  it("on the 1 to 3 scale every column is converted alike, and each changed score is marked and counted", () => {
    const r = run(grid(["Phishing", "3", "2", "2", "1", ""], ["Outage", "1", "1", "1", "1", ""]), "1-3");
    expect(r.parsed.map(scores)).toEqual([[5, 3, 3, 1], [1, 1, 1, 1]]);
    expect(r.parsed[0]._apply!.was).toEqual({ l: "3", i: "2", rl: "2" }); expect(r.parsed[1]._apply!.was).toBeUndefined();
    expect(r.counts).toMatchObject({ nConv: 3, nConvRows: 1 });
  });
  it("words, rounded numbers and numbers below 1 are marked too; a residual that is not a score is said", () => {
    const r = run(grid(["Phishing", "High", "2.4", "0", "n/a", ""]), "1-5");
    expect(scores(r.parsed[0])).toEqual([4, 2, 1, 1]);
    expect(r.parsed[0]._apply!.was).toEqual({ l: "High", i: "2.4", rl: "0" }); expect(r.counts.nConv).toBe(3);
    expect(r.parsed[0].notes).toContain("residual impact not recognised, set 1");
  });
  it("a score above the chosen scale is named with its row, and is never stored as another score", () => {
    const g = grid(["Phishing", "4", "5", "2", "3", ""], ["Outage", "8", "4", "2", "2", ""]); const cells = scoreCells(g, MAP);
    expect(scoreRange(cells, "1-3")).toEqual({ max: 8, above: 4, first: { v: "4", row: 2 } });
    const five = scoreRange(cells, "1-5"); expect(five).toEqual({ max: 8, above: 1, first: { v: "8", row: 3 } });
    expect(aboveScaleText(five.above, five.first!, "1-5")).toBe("1 score is above the 1 to 5 scale (first: 8 in row 3). Choose another scale, or correct the file and choose it again.");
    expect(scoreRange(cells, "1-10").above).toBe(0); expect(toFive("8", "1-5")).toBeNull(); expect(toFive("8", "1-10")).toBe(4); expect(toFive("11", "1-10")).toBeNull();
  });
  it("a file whose scores are words needs no scale", () => {
    expect(scoreRange(scoreCells(grid(["Phishing", "High", "Low", "", "", ""]), MAP), "").max).toBeNull();
    expect(toFive("High", "none")).toBe(4); expect(toFive("3", "none")).toBeNull();
  });
});

const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
beforeEach(() => {
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); ws = new MemoryWsStore(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/"), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
  headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
const target = (action: string) => store.auditLog.filter((x) => x.action === action).at(-1)?.target;
const risk = (id: string) => ws.rows.get(`${ACME}\u0000risk\u0000${id}`)?.data as { l: number; rl: number; ri: number; history: { a: string }[] } | undefined;
const row = { id: "RK-50", title: "Vendor outage", cat: "Third party", l: 5, i: 3, rl: 3, ri: 1, treat: "Mitigate", was: { l: "3", i: "2", rl: "2" } };

describe("the server", () => {
  it("refuses scores without the file's scale, an unknown scale, and a converted score that does not match it", async () => {
    const ana = await member("ana@acme.example", "analyst", "Ana Silva");
    const send = (x: Record<string, unknown>) => call("POST", "ws/risks/import", { fileName: "register.csv", ...x }, ana);
    expect(await send({ rows: [row] })).toMatchObject({ status: 400, body: { error: IMPORT_SCALE_MISSING } });
    expect(await send({ rows: [row], scale: "1-7" })).toMatchObject({ status: 400, body: { error: IMPORT_SCALE_MISSING } });
    expect(await send({ rows: [row], scale: "1-5" })).toMatchObject({ status: 400, body: { error: IMPORT_SCALE_MISMATCH } });
    expect(await send({ rows: [{ ...row, was: { l: "=2+3" } }], scale: "1-3" })).toMatchObject({ status: 400, body: { error: IMPORT_SCALE_MISMATCH } });
    expect(risk("RK-50")).toBeUndefined();
  });
  it("records the scale and the converted scores in the log and in the risk's history", async () => {
    const ana = await member("ana@acme.example", "analyst", "Ana Silva");
    expect(await call("POST", "ws/risks/import", { fileName: "register.csv", scale: "1-3", rows: [row] }, ana)).toMatchObject({ status: 200, body: { nNew: 1 } });
    expect(target("risk.register.imported")).toBe("1 new, 0 updated (register.csv); score scale: 1 to 3, 3 scores converted");
    expect(risk("RK-50")).toMatchObject({ l: 5, rl: 3, ri: 1 });
    expect(risk("RK-50")!.history.some((h) => h.a === "Scores converted to the 1 to 5 scale: likelihood 3 to 5, impact 2 to 3, residual likelihood 2 to 3")).toBe(true);
  });
  it("the approver of a staged import sees the scale, the count and each converted score; one staged without a scale still opens and applies", async () => {
    const ana = await member("ana@acme.example", "analyst", "Ana Silva"), jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    await call("POST", "ws/risks/import", { fileName: "first.csv", scale: "1-5", rows: [{ ...row, was: undefined }] }, ana);
    const st = (await call("POST", "ws/risks/import", { fileName: "second.csv", scale: "1-3", rows: [{ ...row, l: 3, was: { l: "2", i: "2", rl: "2" } }] }, ana)).body as { approvalId: string };
    expect(target("risk.import.staged")).toMatch(/score scale: 1 to 3, 3 scores converted$/);
    const dif = (await call("GET", `ws/risk-imports/${st.approvalId}`, {}, jordan)).body as ImportDiff;
    expect(dif).toMatchObject({ scale: "1-3", converted: 3 }); expect(dif.rows[0].notes.join()).toContain("likelihood 2 to 3");
    const kept = [...ws.rows.values()].find((x) => x.kind === "risk-import" && !x.deleted)!.data as { scale?: string; rows: { was?: unknown }[] };
    delete kept.scale; delete kept.rows[0].was; // staged before the scale was recorded
    const old = (await call("GET", `ws/risk-imports/${st.approvalId}`, {}, jordan)).body as ImportDiff; expect(old.scale).toBeUndefined(); expect(old.converted).toBe(0);
    expect((await call("POST", `ws/risk-imports/${st.approvalId}/approve`, { reason: "Checked against the register" }, jordan)).status).toBe(200);
    expect(target("risk.register.imported")).toBe("0 new, 1 updated (second.csv)"); expect(risk("RK-50")!.l).toBe(3);
  });
});

describe("the demonstration", () => {
  const ids = ["RK-SC1", "RK-SC2"];
  afterEach(() => { approvals.set({ list: [] }); for (const id of ids) { const i = DATA.risks.findIndex((r) => r.id === id); if (i >= 0) DATA.risks.splice(i, 1); } appStore.set({ role: "super" }); });
  it("records the choice and the converted scores, and refuses what the server refuses", async () => {
    appStore.set({ role: "analyst" });
    const { parsed } = run(grid(["Phishing", "3", "2", "2", "1", "RK-SC1"]), "1-3");
    await expect(commitRiskImport(parsed, "demo.csv", "" as ImportScale)).rejects.toThrow(IMPORT_SCALE_MISSING);
    await expect(commitRiskImport(parsed, "demo.csv", "1-5")).rejects.toThrow(IMPORT_SCALE_MISMATCH);
    expect(await commitRiskImport(parsed, "demo.csv", "1-3")).toMatchObject({ nNew: 1 });
    const r = DATA.risks.find((x) => x.id === "RK-SC1") as unknown as { l: number; history: { a: string }[] };
    expect(r.l).toBe(5); expect(r.history.some((h) => h.a.includes("likelihood 3 to 5"))).toBe(true);
    const again = run(grid(["Phishing", "2", "2", "2", "1", "RK-SC1"]), "1-3");
    const st = await commitRiskImport(again.parsed, "demo2.csv", "1-3"); expect(st.staged).toBe(true);
    const dif = await riskImportDiff(st.approvalId!); expect(dif).toMatchObject({ scale: "1-3", converted: 3 }); expect(dif.rows[0].notes.join()).toContain("likelihood 2 to 3");
  });
});
