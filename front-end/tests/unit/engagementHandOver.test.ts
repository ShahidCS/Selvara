import { describe, expect, it } from "vitest";
import { engagement, type Who } from "./engagementFixture";
import { acceptStored } from "./evidenceFixtures";
import { mintStepUp } from "./confirmedHandle";
import { STEP_UP_AUDITLOG } from "@/lib/exportDatasets";
import { COOKIE, handle } from "@/server/core";
import { logShareEndedWith } from "@/lib/engagementWork";

/* Owner decision 2026-12-29: an earlier auditor's work on an engagement stays with the company unless it is handed over with the new access,
   the audit log is shared only for as long as the access it was shared for, and the engagement report says what it holds. */
type Work = { irs: { id: string }[]; findings: { id: string; status: string }[]; tests: { id: string }[]; verdicts: Record<string, { by: string }>; earlierHeld?: boolean; logShare?: object };
type Eng = Awaited<ReturnType<typeof engagement>>;
const seen = async (x: Eng, who: Who) => (await x.co.get<{ audits: (Work & { id: string })[] }>(who, "data/audits")).audits.find((a) => a.id === x.aud)!;
const ids = (w: Work) => [...w.irs.map((r) => r.id), ...w.findings.map((r) => r.id), ...w.tests.map((r) => r.id), ...Object.keys(w.verdicts ?? {})].sort();
const activity = async (x: Eng, who: Who) => JSON.stringify((await x.co.get(who, `activity/audit/${x.aud}`)).entries);
const report = async (x: Eng, who: Who) => (await x.co.post<{ content: string }>(who, `audits/${x.aud}/report`)).content;

/** Morgan leads first: an answered request, a declined, an accepted and a drafted finding, a test and a verdict. */
async function worked(before?: (x: Eng) => Promise<unknown>) {
  const x = await engagement(); const { co, jordan, morgan, aud, grant } = x; await before?.(x);
  const { id: ev } = await co.post<{ id: string }>(x.owen, "evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] }); acceptStored(co.d.ws, ev);
  await co.post(jordan, `audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }); await grant(morgan);
  const at = (p: string, b: Record<string, unknown> = {}, who = morgan) => co.post<{ id: string; seed: string }>(who, `audits/${aud}/${p}`, b);
  const ir = (await at("information-requests", { item: "Minutes of the March meeting" })).id; await at(`information-requests/${ir}/respond`, { response: "Held on the shared drive" }, jordan);
  const finding = async (title: string) => (await at("findings", { title, sev: "Medium", rec: "Record the approval" })).id;
  const declined = await finding("Approvals are not dated"); await at(`findings/${declined}/reject`, { reason: "The dates are on the last page" }, jordan);
  const accepted = await finding("The policy list is incomplete"); await at(`findings/${accepted}/issue`, {}, jordan);
  const drafted = await finding("Two meetings have no minutes");
  const t = await at("tests", { controlId: "GOV-1", procedure: "Inspected the minutes of each meeting", population: 12, sample: 4 }); await at(`tests/${t.id}/result`, { result: "Pass", note: "All four were approved", seed: t.seed });
  await at(`evidence/${ev}/verdict`, { verdict: "Insufficient", comment: "The minutes are not signed yet" });
  co.clock += 120_000;
  return { ...x, ev, ir, declined, accepted, drafted, test: t.id, at, earlier: [ir, declined, drafted, t.id, ev].sort() };
}

describe("a new lead auditor and the work of an earlier one", () => {
  it("they do not see it, in any list, file, report or activity; a finding the company accepted is there; management sees everything", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim); await x.co.post(x.jordan, `audits/${x.aud}/auditors`, { auditorId: x.lee.id });
    for (const who of [x.kim, x.lee]) { const a = await seen(x, who); expect(ids(a), who.name).toEqual([x.accepted]); expect(a.earlierHeld).toBe(true); expect(JSON.stringify(a)).not.toContain("not signed yet"); }
    expect(ids(await seen(x, x.jordan))).toEqual([...x.earlier, x.accepted].sort());
    const act = await activity(x, x.kim); for (const id of x.earlier.filter((i) => i !== x.ev)) expect(act, id).not.toContain(id); expect(act).not.toContain("audit.evidence.verdict"); expect(act).toContain(x.accepted);
    expect(await activity(x, x.jordan)).toContain(x.ir);
    const file = await report(x, x.kim); for (const id of x.earlier) expect(file, id).not.toContain(id); expect(file).toContain(x.accepted); expect(file).toContain("Draft findings left out of this report: 0");
    const all = await report(x, x.owen); for (const id of x.earlier.filter((i) => i !== x.drafted)) expect(all, id).toContain(id); expect(all).toContain("Draft findings left out of this report: 1");
    expect(x.co.log("audit.auditor.access.granted").at(0)!.target).not.toContain("earlier work");
    expect(x.co.log("audit.auditor.access.granted").at(-1)!.target).toMatch(/Kim Park until \S+; earlier work not handed over: 1 information request, 2 drafted or declined findings, 1 control test, 1 evidence verdict$/);
  });
  it("nor can they act on it by its id; their own work is theirs, their verdict included", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim);
    expect(await x.co.try(x.kim, `audits/${x.aud}/information-requests/${x.ir}/close`)).toEqual([404, "Request not found."]);
    for (const step of ["result", "redraw"]) expect((await x.co.try(x.kim, `audits/${x.aud}/tests/${x.test}/${step}`, { reason: "The population was counted again", result: "Pass", note: "", seed: "" }))[0]).toBe(404);
    await x.at(`evidence/${x.ev}/verdict`, { verdict: "Sufficient", comment: "" }, x.kim); const { id } = await x.at("information-requests", { item: "The list of members" }, x.kim);
    const a = await seen(x, x.kim); expect(ids(a)).toEqual([x.accepted, x.ev, id].sort()); expect(a.verdicts[x.ev].by).toBe("Kim Park");
    expect(await activity(x, x.kim)).not.toContain("not signed yet");
    // an earlier auditor assigned again sees their own work, the new lead still does not
    await x.co.post(x.jordan, `audits/${x.aud}/auditors`, { auditorId: x.morgan.id });
    expect(ids(await seen(x, x.morgan))).toEqual([x.ir, x.declined, x.drafted, x.accepted, x.test, x.ev, id].sort()); expect(ids(await seen(x, x.kim))).not.toContain(x.ir);
    await x.co.post(x.jordan, `audits/${x.aud}/findings/${x.drafted}/issue`); expect(ids(await seen(x, x.kim))).toContain(x.drafted); // accepted now
  });
  it("management keeps the earlier auditor's verdict beside the new one, on the engagement and in its report; the new lead sees the one that counts", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim); const verdict = (v: string, comment = "") => x.at(`evidence/${x.ev}/verdict`, { verdict: v, comment }, x.kim);
    await verdict("Insufficient", "The approval page is missing"); await verdict("Sufficient");
    type V = { by: string; verdict: string; before?: { by: string; comment: string }[] }; const of = async (who: Who) => (await seen(x, who)).verdicts[x.ev] as V;
    expect(await of(x.jordan)).toMatchObject({ by: "Kim Park", verdict: "Sufficient", before: [{ by: "Morgan Blake", comment: "The minutes are not signed yet" }] }); expect((await of(x.jordan)).before).toHaveLength(1);
    expect((await of(x.kim)).before).toBeUndefined();
    expect(await report(x, x.owen)).toMatch(new RegExp(`${x.ev} \\(version 1\\): Sufficient\\. By Kim Park, \\S+\\n  Earlier: ${x.ev} \\(version 1\\): Insufficient\\. Comment: The minutes are not signed yet\\. By Morgan Blake, `));
    expect(await report(x, x.kim)).not.toContain("Morgan Blake, "); expect(await report(x, x.kim)).not.toContain("not signed yet");
  });
  it("the lead and the assigned auditors see each other's new verdict on evidence an earlier auditor judged; an auditor who returns sees their own", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim); await x.co.post(x.jordan, `audits/${x.aud}/auditors`, { auditorId: x.lee.id });
    const by = async (who: Who) => (await seen(x, who)).verdicts[x.ev]?.by; expect([await by(x.kim), await by(x.lee)]).toEqual([undefined, undefined]);
    await x.at(`evidence/${x.ev}/verdict`, { verdict: "Sufficient", comment: "" }, x.lee); expect([await by(x.kim), await by(x.lee)]).toEqual(["Lee Ward", "Lee Ward"]);
    expect(await report(x, x.kim)).toContain("Sufficient. By Lee Ward"); expect((await seen(x, x.kim)).earlierHeld).toBe(true);
    await x.revoke(); await x.grant(x.morgan); expect((await seen(x, x.morgan)).verdicts[x.ev]).toMatchObject({ by: "Morgan Blake", comment: "The minutes are not signed yet" });
    await x.revoke(); await x.grant(x.kim); expect(await by(x.kim)).toBeUndefined();
  });
  it("where the one thing held back is a verdict, the report still says so once the new lead has given their own", async () => {
    const x = await engagement(); const ev = (await x.co.post<{ id: string }>(x.owen, "evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] })).id; acceptStored(x.co.d.ws, ev);
    await x.co.post(x.jordan, `audits/${x.aud}/shared`, { kind: "evidence", id: ev, on: true }); await x.grant(x.morgan); const give = (who: Who) => x.co.post(who, `audits/${x.aud}/evidence/${ev}/verdict`, { verdict: "Sufficient", comment: "" });
    await give(x.morgan); await x.revoke(); await x.grant(x.kim); await give(x.kim); expect(await report(x, x.kim)).toContain("Left out of this report"); expect((await seen(x, x.kim)).verdicts[ev].by).toBe("Kim Park");
  });
  it("the report says when earlier work is left out of it, and does not when it was handed over or management reads it", async () => {
    const x = await worked(); const line = "Left out of this report: an earlier auditor's work that the company did not hand over"; expect(await report(x, x.morgan)).not.toContain(line);
    await x.revoke(); await x.grant(x.kim); expect(await report(x, x.kim)).toContain(line); expect(await report(x, x.owen)).not.toContain(line);
    await x.revoke(); await x.grant(x.kim, { handOver: true }); expect(await report(x, x.kim)).not.toContain(line);
  });
  it("management hands it over by ticking the box, which the audit log says; only true counts", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim, { handOver: "yes" }); expect(ids(await seen(x, x.kim))).toEqual([x.accepted]);
    await x.revoke(); await x.grant(x.kim, { handOver: true });
    const a = await seen(x, x.kim); expect(ids(a)).toEqual([...x.earlier, x.accepted].sort()); expect(a.earlierHeld).toBe(false);
    expect(await activity(x, x.kim)).toContain(x.ir); expect(await report(x, x.kim)).toContain("Minutes of the March meeting");
    expect(x.co.log("audit.auditor.access.granted").at(-1)!.target).toMatch(/; earlier work handed over: 1 information request, /);
  });
  it("the same lead with access again sees what they saw before", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.morgan); expect(ids(await seen(x, x.morgan))).toEqual([...x.earlier, x.accepted].sort());
    await x.revoke(); await x.grant(x.kim); await x.revoke(); await x.grant(x.kim); expect(ids(await seen(x, x.kim))).toEqual([x.accepted]);
  });
  it("access granted before the rule: the report still says that a verdict was held back once the new lead has judged the same evidence", async () => {
    const x = await engagement(); const ev = (await x.co.post<{ id: string }>(x.owen, "evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] })).id; acceptStored(x.co.d.ws, ev); const line = "Left out of this report";
    await x.co.post(x.jordan, `audits/${x.aud}/shared`, { kind: "evidence", id: ev, on: true }); await x.grant(x.morgan); const give = (who: Who, verdict = "Sufficient") => x.co.post(who, `audits/${x.aud}/evidence/${ev}/verdict`, { verdict, comment: "The approval page is missing" });
    await give(x.morgan, "Insufficient"); await x.revoke(); await x.grant(x.kim);
    await x.co.d.ws.tx({ id: "", name: "System", role: "system", tenantId: x.co.id, ip: "" }, x.co.clock, async (t) => { const r = (await t.get<{ access: { earlier?: object } }>("audit", x.aud))!; delete r.data.access.earlier; await t.update("audit", x.aud, r.data, r.version); });
    expect((await seen(x, x.kim)).earlierHeld).toBe(true); await give(x.kim); await give(x.kim); const own = async () => { const a = await seen(x, x.kim); expect(a.earlierHeld).toBe(true); expect(a.verdicts[ev].by).toBe("Kim Park"); expect(await report(x, x.kim)).toContain(line); };
    await own(); await x.revoke(); await x.grant(x.kim); await own();
  });
  it("access granted before the rule: the work of anybody but its lead and assigned auditors is left out", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim, { handOver: true });
    await x.co.d.ws.tx({ id: "", name: "System", role: "system", tenantId: x.co.id, ip: "" }, x.co.clock, async (t) => { const r = (await t.get<{ access: { earlier?: object } }>("audit", x.aud))!; delete r.data.access.earlier; await t.update("audit", x.aud, r.data, r.version); });
    expect(ids(await seen(x, x.kim))).toEqual([x.accepted]); expect(await activity(x, x.kim)).not.toContain(x.ev + " v1");
    expect(ids(await seen(x, x.jordan))).toContain(x.ir);
  });
});

describe("the shared audit log", () => {
  const share = (x: Eng) => x.co.post(x.jordan, `audits/${x.aud}/log-share`, { from: x.co.day(-1), to: x.co.day(0) });
  const lastShare = (x: Eng) => x.co.log("audit.log.unshared").at(-1)!;
  it("is no longer shared once access is revoked, ends or the engagement is completed, and that is recorded", async () => {
    const x = await engagement(); await x.grant(x.morgan); await share(x); await x.co.get(x.morgan, `audits/${x.aud}/log`);
    await x.revoke(); expect((await seen(x, x.jordan)).logShare).toBeUndefined(); expect(lastShare(x).target).toMatch(/audit log \S+ to \S+; auditor access ended$/); expect(lastShare(x).actor).toBe("Jordan Avery");
    await x.grant(x.kim); expect((await x.co.try(x.kim, `audits/${x.aud}/log`, {}, "GET"))[0]).toBe(404);
    await share(x); await x.co.later(31, x.jordan, x.owen); await x.co.get(x.owen, "data/audits");
    expect((await seen(x, x.jordan)).logShare).toBeUndefined(); expect(lastShare(x).actor).toBe("System"); expect(x.co.log("audit.log.unshared")).toHaveLength(2);
    x.kim.cookie = await x.co.signIn(x.kim); await x.grant(x.kim); await share(x); await x.co.post(x.jordan, `audits/${x.aud}/auditor-access/end`, { reason: "" });
    expect((await seen(x, x.jordan)).logShare).toBeUndefined(); expect(x.co.log("audit.log.unshared")).toHaveLength(3);
  });
  it("is kept for the auditor it is meant for when it is shared before their access, and while another assigned auditor is removed", async () => {
    const x = await engagement(); await share(x); await x.grant(x.morgan); expect((await seen(x, x.jordan)).logShare).toBeDefined();
    await x.co.post(x.jordan, `audits/${x.aud}/auditors`, { auditorId: x.lee.id }); await x.co.post(x.jordan, `audits/${x.aud}/auditors/${x.lee.id}/remove`, { reason: "Moved to another engagement" });
    await x.co.get(x.morgan, `audits/${x.aud}/log`); expect(x.co.log("audit.log.unshared")).toEqual([]);
  });
  it("a share left from an access that ended does not pass to the next auditor", async () => {
    const x = await engagement(); await x.grant(x.morgan); await share(x); const kept = (await seen(x, x.jordan)).logShare; x.co.clock += 120_000; await x.revoke();
    await x.co.d.ws.tx({ id: "", name: "System", role: "system", tenantId: x.co.id, ip: "" }, x.co.clock, async (t) => { const r = (await t.get<{ logShare?: object }>("audit", x.aud))!; r.data.logShare = kept; await t.update("audit", x.aud, r.data, r.version); });
    await x.grant(x.kim); expect((await seen(x, x.jordan)).logShare).toBeUndefined(); expect(lastShare(x).target).toMatch(/auditor access was granted anew$/);
  });
  it("one shared on the last day, after that day ended where the granter is, is for the next auditor", async () => {
    const x = await engagement(); const day = x.co.day(0); const post = (p: string, b: Record<string, unknown>) => handle(x.co.d, { method: "POST", path: `ws/audits/${x.aud}/${p}`.split("/"), body: b, ip: "198.51.100.7", cookies: { [COOKIE]: x.jordan.cookie },
      headers: { origin: "https://app.example.test", "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", "x-time-zone": "Asia/Karachi" } });
    expect((await post("auditor-access", { auditorId: x.morgan.id, until: day })).status).toBe(200); await post("log-share", { from: x.co.day(-1), to: day }); const first = (await seen(x, x.jordan)).logShare;
    x.co.clock = Date.parse(`${day}T20:30:00Z`); x.jordan.cookie = await x.co.signIn(x.jordan); await post("log-share", { from: x.co.day(-2), to: day }); expect(x.co.log("audit.auditor.access.expired")).toHaveLength(1);
    expect((await post("auditor-access", { auditorId: x.kim.id, until: x.co.day(20) })).status).toBe(200); expect((await seen(x, x.jordan)).logShare).toMatchObject({ from: x.co.day(-2) });
    // the rule itself: what was shared while that access was live is not the next auditor's
    const ended = { status: "ended", endedBy: "System", endedAt: day, endedAtStamp: `${day} 23:59`, untilAt: Date.parse(`${day}T19:00:00Z`) };
    expect(logShareEndedWith(ended, first as { at: string })).toBe(true); expect(logShareEndedWith(ended, { at: `${day} 20:30` })).toBe(false); expect(logShareEndedWith({ status: "granted" }, first as { at: string })).toBe(false);
  });
  it("leaves out an earlier auditor's work that was not handed over", async () => {
    const x = await worked(); await x.revoke(); await x.grant(x.kim); await share(x);
    const log = JSON.stringify((await x.co.get(x.kim, `audits/${x.aud}/log`)).entries); expect(log).toContain("audit.auditor.access.granted"); expect(log).toContain(x.accepted);
    for (const id of [x.ir, x.declined, x.drafted, x.test]) expect(log, id).not.toContain(`${id} `); expect(log).not.toContain("audit.evidence.verdict");
  });
});

describe("why an auditor's access ended", () => {
  const LEFT = "Asked for by the audit firm; reason: a note kept here"; const GONE = "The assignment was given to a colleague";
  it("is the company's to read: auditors read that it ended, in Activity, in the shared log and in the evidence package", async () => {
    const x = await engagement(); const { co, jordan, morgan, kim, lee, aud } = x; await x.grant(morgan);
    for (const who of [kim, lee]) await co.post(jordan, `audits/${aud}/auditors`, { auditorId: who.id });
    await co.post(jordan, `audits/${aud}/auditors/${lee.id}/remove`, { reason: GONE }); expect(await activity(x, kim)).toContain("keep their access; reason withheld");
    await co.post(jordan, `audits/${aud}/auditor-access/revoke`, { reason: LEFT }); co.clock += 120_000; await x.grant(kim); await co.post(jordan, `audits/${aud}/auditors`, { auditorId: lee.id });
    await co.post(jordan, `audits/${aud}/log-share`, { from: co.day(-1), to: co.day(0) });
    const seenBy = async (who: Who) => [await activity(x, who), JSON.stringify((await co.get(who, `audits/${aud}/log`)).entries)];
    for (const who of [kim, lee]) for (const text of await seenBy(who)) {
      expect(text, who.name).not.toMatch(/Asked for by|a note kept|given to a colleague/); expect(text).toMatch(/Lee Ward removed by Jordan Avery; [^"]*; reason withheld"/); expect(text).toMatch(/the engagement stays at Fieldwork; assigned auditors' access ended too: Kim Park; reason withheld"/);
    }
    for (const who of [jordan, x.owen]) { const all = await activity(x, who); expect(all, who.name).toContain(LEFT); expect(all).toContain(GONE); }
    expect(JSON.stringify(await co.get(jordan, "data/auditlog"))).toContain(LEFT); expect(co.log("audit.auditor.access.revoked")[0].target).toContain(LEFT);
    const file = await co.post<{ content: string }>(jordan, "auditlog/packages", { stepUp: await mintStepUp(co.d, jordan.cookie, `export:${STEP_UP_AUDITLOG}`) }); expect(file.content).toContain("reason withheld"); expect(file.content).not.toMatch(/a note kept|given to a colleague/);
  });
});

describe("the engagement report", () => {
  it("holds the type and period, the control tests with their sample, the verdicts, and how many draft findings it leaves out", async () => {
    const x = await worked((e) => e.co.post(e.jordan, `audits/${e.aud}/period`, { type: "Type II", periodFrom: "2026-09-01", periodTo: "2027-02-28" })); const file = await report(x, x.morgan);
    expect(file).toContain("Type and period: Type II, 2026-09-01 to 2027-02-28");
    expect(file).toMatch(new RegExp(`Control tests\\n  ${x.test} GOV-1: Pass\\. Procedure: Inspected the minutes of each meeting\\. Sample 4 of 12, items \\d+, \\d+, \\d+, \\d+ \\(seed [0-9a-f]{16}\\)\\. Note: All four were approved\\. By Morgan Blake, \\d{4}-\\d{2}-\\d{2}\\n`));
    expect(file).toMatch(new RegExp(`Evidence verdicts\\n  ${x.ev} \\(version 1\\): Insufficient\\. Comment: The minutes are not signed yet\\. By Morgan Blake, `));
    expect(file).toContain("Draft findings left out of this report: 1"); expect(file).not.toContain("Two meetings have no minutes");
    await x.at("tests", { controlId: "GOV-1", procedure: "Compared approvers with the member list", population: 9, sample: 2 }); expect(await report(x, x.owen)).toContain("GOV-1: sample drawn, result not recorded yet");
  });
});
