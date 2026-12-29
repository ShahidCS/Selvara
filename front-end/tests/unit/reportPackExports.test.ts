import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle, mintStepUp } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { EXPORT_FLAGGED } from "@/lib/exportFlags";
import { LEAD_REPORT_NOTE, STEP_UP_REQUIRED, exportPurpose } from "@/lib/exportPolicy";
import { STEP_UP_DEFAULT, STEP_UP_ITEMS } from "@/lib/exportDatasets";
import { BOARD_PACK, DOCUMENT_PACKS, ENGAGEMENT_REPORT, REPORT_PACKS, packBlock, packPage, packSecrets, packText, scheduleHold } from "@/lib/reportPacks";
import { REPORT_CATALOGUE } from "@/lib/rulesWs";
import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { SCHED_PACKS } from "@/lib/trustData";
import { resetExportDemo, setExportRoles, setStepUpList } from "@/services/exports";
import { exportControlList, exportMatrix, exportWorkpaper } from "@/features/controls/services/controls";
import { exportGapAssessment } from "@/features/frameworks/services/frameworks";
import { createAudit, exportReport } from "@/services/audits";
import { DATA } from "@/lib/data";
import { generateReport, reportBlock, saveSchedule, scheduleHeldFor } from "@/features/reports/services/reports";
import { boardPackHTML, exportedBoardPack } from "@/features/overview/lib/boardPack";

/* Report packs follow the export permission of the data they hold (owner decision of 2026-12-29): the packs, their schedules, the board pack and
   the engagement report pass the checks of a table export. Through `handle`, against the in-memory stand-ins. Synthetic data only; the
   secret-shaped value is built at run time and is not real. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  used.clear();
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme", "Acme Holdings");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
interface Who { id: string; cookie: string }
function code(email: string) { // a code is used once: the clock moves on for the next
  if ((used.get(email) ?? -1) >= Math.floor(clock / 30_000)) clock = (Math.floor(clock / 30_000) + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(auth.secretOf(email)!, clock);
}
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const team = async () => ({ jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"), owen: await member("owen@acme.example", "owner", "Owen Hart"),
  ana: await member("ana@acme.example", "analyst", "Ana Silva") });
type Team = Awaited<ReturnType<typeof team>>;
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, body<{ error: string }>(r).error];
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86_400_000).toISOString().slice(0, 10);
/** Keeps an area's exports for Company Admins only (narrowing takes effect at once). */
const narrow = async (t: Team, mod: string, roles = ["admin"]) => { const r = await call("POST", "ws/export-settings", { module: mod, roles }, t.jordan.cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); };
/** The company's step-up list, set in the store as its route keeps it. */
const stepUpFor = async (t: Team, ...ids: string[]) => { const r = await call("POST", "ws/export-settings/step-up", { datasets: [...new Set([...STEP_UP_DEFAULT, ...ids])] }, t.jordan.cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); };
const generate = (who: Who, name: string, extra: Record<string, unknown> = {}) => call("POST", "ws/reports/generate", { name, ...extra }, who.cookie);
const schedule = (who: Who, name: string, recip = "Board", extra: Record<string, unknown> = {}) => call("POST", "ws/reports/schedules", { name, freq: "Monthly", detail: "1st", recip, ...extra }, who.cookie);
type Data = { schedules: { name: string; heldFor?: string }[]; reports: { name: string; block: string | null }[]; approvals: { id: string; kind: string }[] };
const data = async (who: Who) => body<Data>(await call("GET", "ws/data/reports", {}, who.cookie));
const RISKS = "Risk register export", ACCESS = "Access recertification pack", EXEC = "Executive security posture";
const no = (areas: string) => `This report holds data from ${areas}, which you don't have permission to export. A company admin decides who may export (Team & Rules › Export permissions).`;
const allowOnce = async (t: Team) => { const id = body<{ flags: { id: string; status: string }[] }>(await call("GET", "ws/export-settings", {}, t.casey.cookie)).flags.find((f) => f.status === "Pending")!.id; expect((await call("POST", `ws/export-flags/${id}/allow`, { note: "A test key, already revoked" }, t.casey.cookie)).status).toBe(200); return id; };
const fileOf = (r: Res) => (r.bytes ? (JSON.parse(new TextDecoder().decode(r.bytes)) as { content: string; fileName: string }) : body<{ content: string; fileName: string }>(r));
const KEY = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_"); const KEY2 = ["sk", "live", "Z9x8C7v6B5n4M3a2"].join("_");

describe("the areas of each pack", () => {
  it("every pack of the catalogue names its areas, and every export it repeats is one the step-up list knows", () => {
    expect(Object.keys(REPORT_PACKS).sort()).toEqual(REPORT_CATALOGUE.map((x) => x.name).sort());
    const all = [...Object.values(REPORT_PACKS), BOARD_PACK, ENGAGEMENT_REPORT, ...Object.values(DOCUMENT_PACKS)];
    expect(all.every((p) => !!packPage(p.id)) && packPage("risks") === null).toBe(true); expect(packPage(DOCUMENT_PACKS["framework.gap.exported"].id)).toBe("/ws/frameworks");
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    for (const p of all) { expect(p.areas.length).toBeGreaterThan(0); expect(exportPurpose(p.id)).toMatch(/^[a-z][a-z0-9.-]{1,30}:[a-z][a-z0-9.-]{1,40}$/); }
    const known = new Set(STEP_UP_ITEMS.map((x) => x.id)); for (const p of all) for (const a of p.areas) for (const e of a.exports) expect(known.has(e), `${p.label}: ${e}`).toBe(true);
  });
  it("a pack needs every one of its areas", () => {
    expect(packBlock(REPORT_PACKS[EXEC], {}, "owner")).toBeNull();
    expect(packBlock(REPORT_PACKS[EXEC], { issues: ["admin"] }, "owner")).toBe(no("Issues"));
    expect(packBlock(REPORT_PACKS[EXEC], { issues: ["admin"], risk: ["admin"] }, "owner")).toBe(no("Risk register and Issues"));
    expect(scheduleHold(RISKS, null, "Owen Hart", {})).toBe("Owen Hart set it up and is no longer an active member.");
    expect(scheduleHold(RISKS, { name: "Owen Hart", role: "analyst" }, "Owen Hart", {})).toBe("Owen Hart set it up and can no longer generate reports.");
  });
});

describe("generating a pack", () => {
  it("needs the export permission of its data, says so on the page, and records the data and the rows", async () => {
    const t = await team(); await call("POST", "ws/risks", { title: "Data leak", ownerId: t.owen.id, l: 5, i: 5 }, t.jordan.cookie);
    expect((await generate(t.owen, RISKS)).status).toBe(200);
    expect(log("report.generated").at(-1)).toMatchObject({ target: `${RISKS}: 1 row; data: Risk register`, cat: "System" });
    await narrow(t, "risk");
    const before = log("report.generated").length;
    expect(err(await generate(t.owen, RISKS))).toEqual([403, no("Risk register")]);
    expect(err(await generate(t.owen, EXEC))).toEqual([403, no("Risk register")]);
    expect(log("report.generated")).toHaveLength(before);
    expect((await generate(t.owen, "Vendor risk summary")).status).toBe(200); // another area: unchanged
    expect((await generate(t.jordan, RISKS)).status).toBe(200);
    expect((await data(t.owen)).reports.filter((r) => r.block).map((r) => [r.name, r.block])).toEqual([[EXEC, no("Risk register")], [RISKS, no("Risk register")]]);
    expect((await data(t.jordan)).reports.every((r) => r.block === null)).toBe(true);
  });
  it("asks for the company's fresh confirmation, for this pack only and once", async () => {
    const t = await team(); // the account inventory is on the step-up list unless the company takes it off
    const r = await generate(t.owen, ACCESS); expect([r.status, body<{ code: string }>(r).code]).toEqual([403, STEP_UP_REQUIRED]);
    const other = await mintStepUp(d, t.owen.cookie, exportPurpose("access"));
    expect(body<{ code: string }>(await generate(t.owen, ACCESS, { stepUp: other })).code).toBe(STEP_UP_REQUIRED);
    const token = await mintStepUp(d, t.owen.cookie, exportPurpose(REPORT_PACKS[ACCESS].id));
    expect((await generate(t.owen, ACCESS, { stepUp: token })).status).toBe(200);
    expect(log("report.generated").at(-1)).toMatchObject({ cat: "Security" }); expect(log("report.generated").at(-1)!.target).toMatch(/data: Access; step-up confirmed$/);
    expect(body<{ code: string }>(await generate(t.owen, ACCESS, { stepUp: token })).code).toBe(STEP_UP_REQUIRED);
    expect((await generate(t.owen, RISKS)).status).toBe(200);
  });
  it("a secret-looking value stops it for a company admin's review, and Allow once lets it out once, recorded", async () => {
    const t = await team(); await call("POST", "ws/risks", { title: `Rotate ${KEY}`, ownerId: t.owen.id, l: 5, i: 5 }, t.jordan.cookie);
    const r = await generate(t.owen, RISKS); expect([r.status, body<{ code: string }>(r).code]).toEqual([403, EXPORT_FLAGGED]);
    expect(JSON.stringify(r.body)).not.toContain(KEY); expect(JSON.stringify(store.auditLog)).not.toContain(`file ${KEY}`); expect(log("report.generated")).toHaveLength(0);
    const id = body<{ flags: { id: string }[] }>(await call("GET", "ws/export-settings", {}, t.casey.cookie)).flags[0].id;
    expect((await call("POST", `ws/export-flags/${id}/allow`, { note: "A test key, already revoked" }, t.casey.cookie)).status).toBe(200);
    expect(store.notices.filter((n) => n.userId === t.owen.id).at(-1)!.link).toBe("/ws/reports");
    const out = await generate(t.owen, RISKS); expect(out.status).toBe(200); expect((JSON.parse(new TextDecoder().decode(out.bytes!)) as { content: string }).content).toContain(KEY);
    expect(log("report.generated")[0]).toMatchObject({ target: `${RISKS}: 1 row; data: Risk register; 1 secret-looking value included as allowed once (${id})`, cat: "Security" });
    expect((await generate(t.owen, RISKS)).status).toBe(403);
  });
});

describe("schedules", () => {
  it("what a person may not export they may not schedule, and the confirmation applies", async () => {
    const t = await team(); await narrow(t, "risk");
    expect(err(await schedule(t.owen, RISKS))).toEqual([403, no("Risk register")]);
    expect(body<{ code: string }>(await schedule(t.owen, ACCESS)).code).toBe(STEP_UP_REQUIRED);
    expect((await schedule(t.owen, ACCESS, "Board", { stepUp: await mintStepUp(d, t.owen.cookie, exportPurpose(REPORT_PACKS[ACCESS].id)) })).status).toBe(200);
    expect(log("report.scheduled").at(-1)!.target).toMatch(/; step-up confirmed$/);
    expect((await data(t.jordan)).schedules.map((s) => s.name)).toEqual([ACCESS]);
  });
  it("a saved schedule is held once the person who set it up may no longer export its data, or has left", async () => {
    const t = await team(); expect((await schedule(t.owen, RISKS)).status).toBe(200);
    expect((await data(t.jordan)).schedules[0].heldFor).toBeUndefined();
    await narrow(t, "risk");
    expect((await data(t.jordan)).schedules[0].heldFor).toBe("Owen Hart set it up and may no longer export Risk register.");
    expect((await schedule(t.jordan, RISKS)).status).toBe(200); // set up again by someone who may
    expect((await data(t.owen)).schedules.map((s) => s.heldFor)).toEqual([undefined]);
    expect((await schedule(t.owen, "Vendor risk summary")).status).toBe(200);
    expect((await call("POST", `ws/members/${t.owen.id}/suspend`, { reason: "Contract ended this week" }, t.jordan.cookie)).status).toBeLessThan(300);
    expect((await data(t.jordan)).schedules.find((s) => s.name === "Vendor risk summary")!.heldFor).toBe("Owen Hart set it up and is no longer an active member.");
  });
  it("an outside distribution is checked again when it is approved", async () => {
    const t = await team(); expect((await schedule(t.owen, RISKS, "auditor@firm.example")).status).toBe(200);
    await narrow(t, "risk"); const ap = (await data(t.jordan)).approvals.find((x) => x.kind === "report.distribution")!;
    expect(err(await call("POST", `ws/report-approvals/${ap.id}/approve`, { reason: "Engagement letter signed" }, t.jordan.cookie))).toEqual([403, "This schedule would be held: Owen Hart set it up and may no longer export Risk register. Reject the request, or ask for the permission first."]);
    expect((await data(t.jordan)).schedules).toEqual([]);
    expect((await call("POST", `ws/report-approvals/${ap.id}/reject`, { reason: "No longer permitted" }, t.jordan.cookie)).status).toBe(200);
  });
});

describe("the board pack", () => {
  it("names records only of the areas the person may export, and records them", async () => {
    const t = await team(); await call("POST", "ws/risks", { title: "Data leak", ownerId: t.owen.id, l: 5, i: 5 }, t.jordan.cookie); await call("POST", "ws/issues", { title: "Patch VPN", sev: "High", ownerId: t.owen.id, due: day(3) }, t.jordan.cookie);
    await narrow(t, "issues");
    const o = body<Record<string, unknown>>(await call("POST", "ws/overview/board-pack", {}, t.owen.cookie));
    expect(o).toMatchObject({ risks: [{ title: "Data leak", owner: "Owen Hart", score: 16 }], issues: null, audits: [], left: [{ mod: "issues", why: "You don't have permission to export this data" }] });
    expect(log("overview.boardpack.exported").at(-1)).toMatchObject({ target: "Board & executive pack: 1 row; data: Risk register and Audits; totals only for Issues", cat: "System" });
    const a = await call("POST", "ws/overview/board-pack", {}, t.jordan.cookie); expect(body<{ issues: { title: string }[] }>(a).issues.map((x) => x.title)).toEqual(["Patch VPN"]);
    const an = await call("POST", "ws/overview/board-pack", {}, t.ana.cookie); expect(JSON.stringify(an.body)).not.toMatch(/Data leak|Patch VPN/);
  });
  it("asks for the confirmation and stops a secret-looking value", async () => {
    const t = await team(); await call("POST", "ws/issues", { title: `Rotate ${KEY}`, sev: "High", ownerId: t.owen.id, due: day(3) }, t.jordan.cookie);
    expect(body<{ code: string }>(await call("POST", "ws/overview/board-pack", {}, t.owen.cookie)).code).toBe(EXPORT_FLAGGED);
    await stepUpFor(t, "risks");
    expect(body<{ code: string }>(await call("POST", "ws/overview/board-pack", {}, t.owen.cookie)).code).toBe(STEP_UP_REQUIRED);
  });
});

describe("where a value is found", () => {
  it("a text file lists each value it is given, and everything else is read a line at a time", () => {
    const p = packText(); const f = p.file("a.txt", `Name: ${p.cell("R-1", "Name", "Example")}\nBy ${KEY}\n${p.cell("R-1", "Note", `two\nlines ${KEY2}`)}\nEnd ${p.cell("R-1", "Name", "Other")}`);
    expect(f.content).toBe(`Name: Example\nBy ${KEY}\ntwo\nlines ${KEY2}\nEnd Other`); expect(f.rest).toBe(`Name: …\nBy ${KEY}\n…\n\nEnd …`);
    expect(f.rows).toEqual([{ ref: "R-1", cells: { Name: "Example", Note: `two\nlines ${KEY2}` } }, { ref: "R-1", cells: { Name: "Other" } }]);
    expect(packSecrets(f.rows, { label: "Example file", rest: f.rest })).toEqual({ count: 2, locations: [{ column: "Line 2", record: "Example file" }, { column: "Note", record: "R-1" }] });
  });
  it("words that end a cell or a line are not read together with the next one", async () => {
    const t = await team(); await call("POST", "ws/risks", { title: "Reset the shared password:", ownerId: t.owen.id, l: 5, i: 5 }, t.jordan.cookie);
    for (const name of [RISKS, EXEC]) expect((await generate(t.owen, name)).status, name).toBe(200);
  });
});

const COMMON = { "controls.soa.exported": "controls", "controls.matrix.exported": "controls-matrix", "control.workpaper.exported": "control-tests", "framework.gap.exported": "framework-requirements" } as const;
describe("the documents of Controls and Frameworks", () => {
  const about = { "controls.soa.exported": {}, "controls.matrix.exported": { fws: ["iso27001"] }, "control.workpaper.exported": { target: "GOV-1" }, "framework.gap.exported": { fw: "iso27001" } } as const;
  const doc = (who: Who, action: keyof typeof about, extra: Record<string, unknown> = {}) => call("POST", "ws/exports", { action, ...about[action], ...extra }, who.cookie);
  const actions = Object.keys(about) as (keyof typeof about)[];
  const adopt = async (t: Team) => expect((await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, t.jordan.cookie)).status).toBeLessThan(300);
  it("the server builds each file from its own records and records its rows and data", async () => {
    const t = await team(); await adopt(t); const names = ["control-list.csv", "cross-framework-matrix.csv", "GOV-1-workpaper.txt", "gap-assessment-iso27001.csv"];
    for (const [i, a] of actions.entries()) {
      const r = await doc(t.owen, a); expect(r.status, a).toBe(200); expect(fileOf(r).fileName).toBe(names[i]);
      expect(fileOf(r).content).toContain(a === "framework.gap.exported" ? "Requirement ID" : "GOV-1"); expect(log(a).at(-1)!.target).toMatch(/; \d+ rows?; data: (Controls|Frameworks)$/);
    }
    expect((await doc(t.owen, "controls.matrix.exported", { fws: ["no-such-framework"] })).status).toBe(400); expect((await doc(t.owen, "controls.matrix.exported", { fws: "iso27001" })).status).toBe(400);
    expect((await call("POST", "ws/exports", { action: "constructor" }, t.owen.cookie)).status).toBe(400);
  });
  it("asks for the confirmation when the company's list holds the table export it repeats", async () => {
    const t = await team(); await adopt(t); const on: string[] = [];
    for (const a of ["control.workpaper.exported", "framework.gap.exported", "controls.matrix.exported", "controls.soa.exported"] as const) { // the workpaper repeats the controls too, so it comes first
      expect((await doc(t.owen, a)).status, a).toBe(200); on.push(COMMON[a]); await stepUpFor(t, ...on); const seen = log(a).length; const r = await doc(t.owen, a); expect([r.status, body<{ code: string }>(r).code], a).toEqual([403, STEP_UP_REQUIRED]); expect(log(a)).toHaveLength(seen);
      expect((await doc(t.owen, a, { stepUp: await mintStepUp(d, t.owen.cookie, exportPurpose(DOCUMENT_PACKS[a].id)) })).status, a).toBe(200);
      expect(log(a).at(-1)).toMatchObject({ cat: "Security", target: expect.stringMatching(/; step-up confirmed$/) });
    }
  });
  it("stops a secret-looking value for review, and Allow once covers that document only", async () => {
    const t = await team(); const made = await call("POST", "ws/controls", { title: `Rotate ${KEY}`, domain: "Governance", ownerId: t.owen.id }, t.jordan.cookie); const id = body<{ id: string }>(made).id; await adopt(t);
    const paper = (target: string) => call("POST", "ws/exports", { action: "control.workpaper.exported", target }, t.owen.cookie);
    const r = await doc(t.owen, "controls.soa.exported"); expect([r.status, body<{ code: string }>(r).code]).toEqual([403, EXPORT_FLAGGED]); expect(JSON.stringify(r.body)).not.toContain(KEY); expect(err(r)[1]).toContain(`Title in ${id}`);
    await call("POST", `ws/export-flags/${body<{ flags: { id: string }[] }>(await call("GET", "ws/export-settings", {}, t.casey.cookie)).flags[0].id}/refuse`, {}, t.casey.cookie);
    expect((await paper("GOV-1")).status).toBe(200); expect((await paper(id)).status).toBe(403);
    await allowOnce(t); expect(store.notices.filter((n) => n.userId === t.owen.id).at(-1)!.link).toBe("/ws/controls");
    expect((await doc(t.owen, "controls.soa.exported")).status).toBe(403);
    const out = await paper(id); expect(out.status).toBe(200); expect(fileOf(out).content).toContain(KEY); expect((await paper(id)).status).toBe(403);
  });
  it("the demonstration applies the same checks", async () => {
    resetExportDemo(); appStore.set({ role: "admin" }); const id = DATA.controls[0].id;
    const run = { "controls.soa.exported": () => exportControlList(), "controls.matrix.exported": () => exportMatrix(["iso27001"]), "control.workpaper.exported": () => exportWorkpaper(id), "framework.gap.exported": () => exportGapAssessment("iso27001", "ISO 27001", [{ fwName: "ISO 27001", ref: "A.5.1", title: "Policies", groupName: "", status: "Not met", controls: "", naReason: "" }]) };
    for (const a of actions) { await run[a](); expect(WS_AUDIT.at(-1)).toMatchObject({ action: a, target: expect.stringMatching(/; \d+ rows?; data: (Controls|Frameworks)$/) }); }
    await setStepUpList([...STEP_UP_DEFAULT, ...Object.values(COMMON)]);
    for (const a of actions) await expect(run[a](), a).rejects.toMatchObject({ code: STEP_UP_REQUIRED });
    resetExportDemo(); const c = DATA.controls[0]; const was = c.title; c.title = `Rotate ${KEY}`;
    try { await expect(run["control.workpaper.exported"]()).rejects.toMatchObject({ code: EXPORT_FLAGGED }); await expect(run["controls.soa.exported"]()).rejects.toMatchObject({ code: EXPORT_FLAGGED }); } finally { c.title = was; }
    await setExportRoles("controls", ["admin"]); appStore.set({ role: "owner" }); await expect(run["controls.soa.exported"]()).rejects.toThrow(no("Controls"));
    resetExportDemo(); appStore.set({ role: "admin" });
  });
});

describe("narrowing who may export", () => {
  it("names and records the schedules it holds", async () => {
    const t = await team(); expect((await schedule(t.owen, RISKS)).status).toBe(200); expect((await schedule(t.jordan, EXEC)).status).toBe(200);
    const r = await call("POST", "ws/export-settings", { module: "risk", roles: ["admin"] }, t.jordan.cookie); expect(r.body).toMatchObject({ held: [RISKS] });
    expect(log("export.permission.narrowed").at(-1)!.target).toMatch(/ by Jordan Avery; report schedules held: Risk register export$/);
    expect((await call("POST", "ws/export-settings", { module: "vendors", roles: ["admin"] }, t.jordan.cookie)).body).toMatchObject({ held: [] });
  });
});

describe("the engagement report", () => {
  const engagement = async (t: Team, name = "ISO 27001 surveillance", extra: Record<string, unknown> = {}) => {
    const { id } = body<{ id: string }>(await call("POST", "ws/audits", { name, fw: "ISO 27001", ...extra }, t.jordan.cookie)); return { id, report: (who: Who) => call("POST", `ws/audits/${id}/report`, {}, who.cookie) };
  };
  it("on the Regulated plan the lead keeps it when another role is removed, and loses it when External Auditor is", async () => {
    const t = await team(); const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake"); dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
    const { id, report } = await engagement(t); expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: day(30) }, t.jordan.cookie)).status).toBe(200);
    const audits = async () => body<{ modules: { id: string; roles: string[]; note?: string }[] }>(await call("GET", "ws/export-settings", {}, t.jordan.cookie)).modules.find((m) => m.id === "audits")!;
    expect(await audits()).toMatchObject({ roles: ["admin", "owner"], note: LEAD_REPORT_NOTE });
    await narrow(t, "audits"); expect((await report(mo)).status).toBe(200); expect(err(await report(t.owen))).toEqual([403, no("Audits")]); expect(await audits()).toMatchObject({ roles: ["admin"], note: LEAD_REPORT_NOTE });
    // the company adds External Auditor (a second company admin approves), then takes the role off: that ends it for the lead too
    const ask = await call("POST", "ws/export-settings", { module: "audits", roles: ["admin", "auditor"], reason: "They export the engagement's tables" }, t.jordan.cookie);
    expect((await call("POST", `ws/four-eyes/${body<{ pending: string }>(ask).pending}/approve`, { reason: "Agreed with the firm" }, t.casey.cookie)).status).toBeLessThan(300);
    expect((await audits()).note).toBeUndefined(); expect((await report(mo)).status).toBe(200);
    await narrow(t, "audits"); expect(err(await report(mo))).toEqual([403, no("Audits")]); expect((await audits()).note).toBeUndefined();
  });
  it("Allow once covers only the places the admin was shown: the auditor's field is one of them", async () => {
    const t = await team(); const { id, report } = await engagement(t, `Review ${KEY}`); const r = await report(t.owen); expect(err(r)[1]).toContain(`Name in ${id}`);
    await allowOnce(t);
    // a second value appears in the auditor field before the allowed run
    await d.ws.tx({ id: t.jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, clock, async (w) => { const x = (await w.get<Record<string, unknown>>("audit", id))!; await w.update("audit", id, { ...x.data, auditor: `Firm ${KEY2}` }, x.version); });
    const again = await report(t.owen); expect([again.status, again.bytes]).toEqual([403, undefined]); expect(err(again)[1]).toMatch(new RegExp(`Name in ${id}; Auditor in ${id}`));
    await allowOnce(t); const out = await report(t.owen); expect(out.status).toBe(200); expect(fileOf(out).content).toContain(KEY2);
    expect(log("audit.report.generated").at(-1)!.target).toMatch(/; 2 secret-looking values included as allowed once/);
  });
  it("a scope that ends with the word password is not a value", async () => {
    const t = await team(); const { report } = await engagement(t, "Access review", { scope: "Credentials and password:" }); expect((await report(t.owen)).status).toBe(200);
  });
  it("the demonstration checks the auditor field too", async () => {
    resetExportDemo(); appStore.set({ role: "admin" }); const { id } = (await createAudit({ name: "Example review", fw: "ISO 27001", auditor: `Firm ${KEY}`, scope: "Credentials and password:" } as never)) as unknown as { id: string };
    await expect(exportReport(id)).rejects.toMatchObject({ code: EXPORT_FLAGGED, message: expect.stringContaining(`(Auditor in ${id})`) });
    DATA.audits = DATA.audits.filter((a) => a.id !== id); resetExportDemo();
  });

  it("follows the export permission of Audits, for management and for the lead auditor once the company has chosen", async () => {
    const t = await team(); const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
    const { id } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie));
    const report = (who: Who) => call("POST", `ws/audits/${id}/report`, {}, who.cookie);
    expect(err(await report(mo))).toEqual([404, "Audit not found."]);
    expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: day(30) }, t.jordan.cookie)).status).toBe(200);
    expect((await report(mo)).status).toBe(200); expect((await report(t.owen)).status).toBe(200);
    expect(log("audit.report.generated").at(-1)!.target).toMatch(/^AUD-\d+ ISO 27001 surveillance; chain head \d+; \d+ rows?; data: Audits$/);
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); expect((await report(mo)).status).toBe(200); // the lead keeps the report on the Regulated plan
    dir.govPlatform.delete(ACME);
    await narrow(t, "audits");
    expect(err(await report(mo))).toEqual([403, no("Audits")]); expect(err(await report(t.owen))).toEqual([403, no("Audits")]);
    expect((await report(t.jordan)).status).toBe(200);
  });
});

describe("the demonstration applies the same rules", () => {
  beforeEach(() => { resetExportDemo(); appStore.set({ role: "admin" }); });
  afterEach(() => { resetExportDemo(); appStore.set({ role: "admin" }); });
  it("permission, confirmation, a held schedule and the record", async () => {
    await expect(generateReport(ACCESS)).rejects.toMatchObject({ code: STEP_UP_REQUIRED });
    await setExportRoles("risk", ["admin"]);
    expect(reportBlock(RISKS)).toBeNull(); await generateReport(RISKS);
    expect(WS_AUDIT.at(-1)).toMatchObject({ action: "report.generated" }); expect(WS_AUDIT.at(-1)!.target).toMatch(/^Risk register export: \d+ rows; data: Risk register$/);
    appStore.set({ role: "owner" });
    expect(reportBlock(RISKS)).toBe(no("Risk register")); await expect(generateReport(RISKS)).rejects.toThrow(no("Risk register"));
    await expect(saveSchedule({ name: EXEC, freq: "Monthly", detail: "", recip: "Board", next: "Scheduled" })).rejects.toThrow(no("Risk register"));
    await saveSchedule({ name: "Vendor risk summary", freq: "Monthly", detail: "", recip: "Board", next: "Scheduled" });
    const rec = SCHED_PACKS.find((p) => p.name === "Vendor risk summary")!; expect(scheduleHeldFor(rec)).toBeNull();
    appStore.set({ role: "admin" }); expect((await setExportRoles("vendors", ["admin"])).held).toEqual(["Vendor risk summary"]); expect(WS_AUDIT.at(-1)!.target).toMatch(/; report schedules held: Vendor risk summary$/);
    expect(scheduleHeldFor(rec)).toMatch(/set it up and may no longer export Vendors\.$/);
  });
  it("the board pack names records only of the areas the persona may export", async () => {
    const all = await exportedBoardPack(); expect(all.risks!.length).toBeGreaterThan(0); expect(all.left).toEqual([]);
    await setExportRoles("issues", ["admin"]); appStore.set({ role: "owner" });
    const o = await exportedBoardPack(); expect([o.issues, o.left]).toEqual([null, [{ mod: "issues", why: "You don't have permission to export this data" }]]);
    const html = boardPackHTML("file", o); expect(html).toContain("You don&#39;t have permission to export this data, so the detail is not included."); for (const i of all.issues!) expect(html).not.toContain(`>${i.id}<`);
  });
});
