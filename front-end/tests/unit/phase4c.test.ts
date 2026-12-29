import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { GOVERNANCE, tierDefault, tierLimit } from "@/lib/governance";
import { validityMonths } from "@/server/ws/evidence";
import { nextDueOf, sampleBlock, TEST_EVIDENCE_BLOCK, TEST_PASS_GRACE_DAYS, TEST_SIGNOFF_SELF, testDueState, testPassLapsed } from "@/lib/rulesWs";
import { runTick } from "@/server/scheduler";
import { LAPSES_PER_RUN } from "@/server/controlJobs";
import { giveFile } from "./evidenceFixtures";

/* Phase 4c (ROLE_JOURNEYS_REVIEW.md section 1.1 items 2 and 6): a manual test Pass names accepted evidence, records the population and
   sample, and waits for a second person's sign-off as the company's settings require; a test has a frequency and a next-due day (job 1);
   accepted evidence has a validity day and, once past it, no longer supports a Pass (job 3). Through `handle`, as /api runs it, against
   the in-memory stand-ins. Synthetic people only. */
const ORIGIN = "https://app.example.test";
const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 15, 9, 7);
let clock = T0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = T0; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(undefined),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
type Who = { id: string; email: string; name: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role); await dir.touchMember(ACME, id, clock);
  return { id, email, name: person, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const told = (userId: string) => store.notices.filter((n) => n.userId === userId).map((n) => n.text);
const err = (r: Res) => (r.body as { error?: string })?.error;
const body = <T,>(r: Res) => r.body as T;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const lee = await member("lee@acme.example", "analyst", "Lee Park");
  await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: casey.id }, jordan.cookie);
  const test = body<{ id: string }>(await call("POST", "ws/tests", { name: "Board minutes check", control: "GOV-1", source: "Manual" }, jordan.cookie)).id;
  return { jordan, casey, ana, lee, test };
}
/** Evidence linked to GOV-1, collected by `by` and accepted by `reviewer`. */
async function evidence(by: Who, reviewer: Who, extra: Record<string, unknown> = {}, type = "Record") {
  const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 board minutes", type, controls: ["GOV-1"] }, by.cookie)).id;
  giveFile(d.ws, id);
  expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", ...extra }, reviewer.cookie)).status).toBe(200);
  return id;
}
async function setting(by: Who, key: string, v: string | number) {
  const g = await d.dir.governanceOf(ACME, by.id);
  await d.dir.setGovernance(ACME, by.id, { ...g.company, values: { ...g.company.values, [key]: { v, version: 1, by: by.name, byId: by.id, at: clock, reason: "Set for this test case" } } }, clock,
    { at: clock, actor: by.name, actorId: by.id, tenantId: ACME, action: "settings.changed", target: key, cat: "Security", space: "ws", ip: "198.51.100.7" });
}
type TestView = { id: string; result: string; cadence: string; nextDue?: string; evidenceId?: string; population?: number; sample?: number; pending?: { byId: string }; signedOff?: { id: string } };
const testOf = async (who: Who, id: string) => body<{ tests: TestView[] }>(await call("GET", "ws/data/controls", {}, who.cookie)).tests.find((x) => x.id === id)!;
const controlOf = async (who: Who, id: string) => body<{ controls: { id: string; status: string }[] }>(await call("GET", "ws/data/controls", {}, who.cookie)).controls.find((x) => x.id === id)!;
const evidenceOf = async (who: Who, id: string) => body<{ evidence: { id: string; validUntil?: string }[] }>(await call("GET", "ws/data/evidence", {}, who.cookie)).evidence.find((x) => x.id === id)!;
/** An engagement that shares GOV-1 and freezes its populations; and its completion. */
async function freeze(by: Who) {
  const a = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, by.cookie)).id;
  await call("POST", `ws/audits/${a}/shared`, { kind: "controls", id: "GOV-1" }, by.cookie);
  expect((await call("POST", `ws/audits/${a}/populations/freeze`, {}, by.cookie)).status).toBe(200);
  return a;
}
const finish = async (by: Who, a: string) => { for (let i = 0; i < 3; i++) expect((await call("POST", `ws/audits/${a}/advance`, {}, by.cookie)).status).toBe(200); };
const later = async (days: number, people: Who[]) => { clock += days * DAY; for (const p of people) { p.cookie = await signIn(p.email); await dir.touchMember(ACME, p.id, clock); } };

describe("the rules", () => {
  it("the settings are in the registry with the review's defaults", () => {
    const get = (k: string) => GOVERNANCE.find((x) => x.key === k)!;
    const row = (k: string) => [tierDefault(get(k), "standard"), tierDefault(get(k), "regulated"), tierLimit(get(k), "regulated")];
    expect(row("controls.testEvidence")).toEqual(["required", "required", "required"]);
    expect(row("controls.testSignoff")).toEqual(["off", "all", "high"]);
    expect(row("controls.testSample")).toEqual(["optional", "required", "required"]);
    expect(row("evidence.validityMonths")).toEqual([12, 12, 12]);
    expect(row("evidence.screenshotValidityMonths")).toEqual([3, 3, 3]);
    expect([row("evidence.validityMonths.pentest"), row("evidence.validityMonths.certification"), row("evidence.validityMonths.accessReview")]).toEqual([[12, 12, 12], [12, 12, 12], [3, 3, 3]]);
  });
  it("gap G4: validity follows the evidence's kind; evidence with no kind reads as before (Screenshot: configuration, else Other)", () => {
    const v = (e: { type: string; kind?: string }, s: Record<string, number> = {}) => validityMonths(e, s);
    expect([v({ type: "Screenshot" }), v({ type: "PDF" }), v({ type: "PDF", kind: "pentest" }), v({ type: "CSV", kind: "access-review" }), v({ type: "PDF", kind: "certification" })]).toEqual([3, 12, 12, 3, 12]);
    expect(v({ type: "Screenshot", kind: "other" })).toBe(12);
    expect(v({ type: "Report", kind: "pentest" }, { "evidence.validityMonths.pentest": 6 })).toBe(6);
    expect(v({ type: "Report", kind: "nonsense" }, { "evidence.validityMonths": 9 })).toBe(9);
  });
  it("frequency, due state and sample", () => {
    expect(nextDueOf("Monthly", "2027-01-31")).toBe("2027-02-28");
    expect(nextDueOf("Weekly", "2027-01-15")).toBe("2027-01-22");
    expect(nextDueOf("On demand", "2027-01-15")).toBeUndefined();
    expect([testDueState({ nextDue: "2027-01-14" }, "2027-01-15"), testDueState({ nextDue: "2027-01-15" }, "2027-01-15"), testDueState({}, "2027-01-15")]).toEqual(["Overdue", "Due", null]);
    expect(sampleBlock(undefined, undefined, false)).toBeNull();
    expect(sampleBlock(undefined, undefined, true)).toMatch(/population tested and the sample size/);
    expect(sampleBlock(100, 101, false)).toMatch(/sample is a whole number/);
    expect(sampleBlock(100, 25, true)).toBeNull();
  });
});

describe("a manual test Pass (item 6)", () => {
  it("names accepted, linked evidence that the tester did not accept; a Fail needs none", async () => {
    const { jordan, casey, ana, lee, test } = await team();
    expect(err(await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved" }, ana.cookie))).toBe(TEST_EVIDENCE_BLOCK);
    const own = await evidence(jordan, ana); // accepted by the tester
    expect(err(await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: own }, ana.cookie))).toBe(TEST_EVIDENCE_BLOCK);
    const pending = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Unreviewed", type: "Record", controls: ["GOV-1"] }, jordan.cookie)).id;
    expect(err(await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: pending }, ana.cookie))).toBe(TEST_EVIDENCE_BLOCK);
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Fail", note: "Q3 minutes are missing" }, ana.cookie)).status).toBe(200);
    const ev = await evidence(jordan, lee);
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev, population: 12, sample: 3 }, ana.cookie)).body).toEqual({ pending: false });
    expect(await testOf(jordan, test)).toMatchObject({ result: "Pass", evidenceId: ev, population: 12, sample: 3 });
    expect(log("test.result.recorded").at(-1)!.target).toBe(`${test} Board minutes check: Pass by Ana Silva: Minutes for Q3 approved; sample 3 of 12; evidence ${ev}`);
    void casey;
  });
  it("records the population and sample when the company requires them", async () => {
    const { jordan, ana, lee, test } = await team();
    await setting(jordan, "controls.testSample", "required");
    const ev = await evidence(jordan, lee);
    expect(err(await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie))).toMatch(/population tested and the sample size/);
    expect(err(await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev, population: 5, sample: 9 }, ana.cookie))).toMatch(/sample is a whole number/);
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev, population: 5, sample: 5 }, ana.cookie)).status).toBe(200);
  });
  it("waits for a second person's sign-off: not the tester, not the control's owner", async () => {
    const { jordan, casey, ana, lee, test } = await team();
    await setting(jordan, "controls.testSignoff", "all");
    const ev = await evidence(jordan, lee);
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie)).body).toEqual({ pending: true });
    expect(await testOf(jordan, test)).toMatchObject({ result: "Needs data", pending: { byId: ana.id } });
    expect((await controlOf(jordan, "GOV-1")).status).not.toBe("Pass");
    expect(told(jordan.id).at(-1)).toMatch(/needs someone else's sign-off/);
    expect(err(await call("POST", `ws/tests/${test}/signoff`, { decision: "confirm", note: "Checked the workpaper" }, ana.cookie))).toBe(TEST_SIGNOFF_SELF);
    expect(err(await call("POST", `ws/tests/${test}/signoff`, { decision: "confirm", note: "Checked the workpaper" }, casey.cookie))).toMatch(/you own GOV-1/);
    // returned: the Pass is gone, the tester is told
    expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "return", note: "Sample does not cover December" }, lee.cookie)).status).toBe(200);
    expect((await testOf(jordan, test)).pending).toBeUndefined();
    expect(told(ana.id).at(-1)).toMatch(/returned your Pass/);
    expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "confirm", note: "Checked the workpaper" }, lee.cookie)).status).toBe(409);
    // again, and confirmed
    await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 and December approved", evidenceId: ev }, ana.cookie);
    expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "confirm", note: "Checked the workpaper" }, jordan.cookie)).status).toBe(200);
    expect(await testOf(jordan, test)).toMatchObject({ result: "Pass", signedOff: { id: jordan.id } });
    expect((await controlOf(jordan, "GOV-1")).status).toBe("Pass");
    expect(log("test.result.signed_off").at(-1)!.target).toBe(`${test} Board minutes check: Pass by Ana Silva signed off by Jordan Avery: Checked the workpaper; evidence ${ev}`);
  });
  it("is a decision in My Work for everyone who may sign it off, who are told when it is recorded; the tester hears that it was confirmed", async () => {
    const { jordan, casey, ana, lee, test } = await team(); const owen = await member("owen@acme.example", "owner", "Owen Hart"); await setting(jordan, "controls.testSignoff", "all"); const ev = await evidence(jordan, lee);
    await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie);
    const task = async (who: Who) => body<{ tasks: { id: string; path: string; decision: boolean; title: string }[] }>(await call("GET", "ws/data/actionable", {}, who.cookie)).tasks.filter((x) => x.id === `test-signoff:${test}`);
    for (const who of [jordan, lee, owen]) { expect(await task(who), who.name).toEqual([expect.objectContaining({ path: `/ws/controls/test/${test}`, decision: true, title: `Sign off test ${test} Board minutes check` })]); expect(told(who.id).filter((x) => /needs someone else's sign-off/.test(x)), who.name).toHaveLength(1); }
    for (const who of [ana, casey]) { expect(await task(who), who.name).toEqual([]); expect(told(who.id).filter((x) => /sign-off/.test(x)), who.name).toEqual([]); } // the tester; the owner of a covered control
    expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "confirm", note: "Checked the workpaper" }, lee.cookie)).status).toBe(200);
    expect(told(ana.id).at(-1)).toBe(`Lee Park signed off your Pass on test ${test} Board minutes check. It counts now.`); expect(await task(jordan)).toEqual([]);
  });
  it("keeps waiting: the due notices and the log say so, those who may sign it off are reminded once a week, and it never lapses", async () => {
    const { jordan, casey, ana, lee, test } = await team(); const all = [jordan, casey, ana, lee]; await setting(jordan, "controls.testSignoff", "all"); const ev = await evidence(jordan, lee);
    await call("POST", `ws/tests/${test}/frequency`, { frequency: "Monthly" }, jordan.cookie); await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie);
    const mine = (who: Who) => told(who.id).filter((x) => /waits for sign-off/.test(x)); const run = async () => { await runTick(d, ["control-test-due"]); await runTick(d, ["control-test-due"]); };
    await later(6, all); await run(); expect(mine(jordan)).toEqual([]);
    await later(1, all); await run(); const text = `Test ${test} Board minutes check: a Pass recorded on 2027-01-15 by Ana Silva waits for sign-off`;
    expect(mine(jordan)).toEqual([`${text}. Confirm or return it.`]); expect(mine(lee)).toHaveLength(1); expect([mine(ana), mine(casey)]).toEqual([[], []]);
    await later(24, all); await run(); // the due day, and the fourth week: one notice
    expect(mine(jordan)).toHaveLength(2); expect(mine(jordan)[1]).toBe(`${text}, and the test was due 2027-02-15. Confirm or return it.`);
    expect(log("test.due").at(-1)!.target).toBe(`${test} Board minutes check (Monthly) is due (2027-02-15); a Pass recorded on 2027-01-15 by Ana Silva waits for sign-off`);
    await later(20, all); await run(); expect(log("test.overdue").at(-1)!.target).toBe(`${test} Board minutes check (Monthly): due 2027-02-15, not signed off since; a Pass recorded on 2027-01-15 by Ana Silva waits for sign-off`);
    expect([...told(casey.id), ...told(ana.id)].filter((x) => /[Rr]ecord its result/.test(x))).toEqual([]); expect((await testOf(jordan, test)).pending).toMatchObject({ byId: ana.id });
    await later(40, all); expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "return", note: "Sample does not cover December" }, lee.cookie)).status).toBe(200); await run(); expect(mine(jordan)).toHaveLength(3);
  });
  it("a Pass returned after a due stage: the owners hear of the stage the test is in, and the managers when it is overdue", async () => {
    const { jordan, casey, ana, lee, test } = await team(); const all = [jordan, casey, ana, lee]; await setting(jordan, "controls.testSignoff", "all"); const ev = await evidence(jordan, lee);
    dir.memberships.find((m) => m.userId === casey.id)!.manager = jordan.id; const run = async () => { await runTick(d, ["control-test-due"]); await runTick(d, ["control-test-due"]); };
    const mine = (who: Who) => told(who.id).filter((x) => /ecord its result/.test(x)); const pass = (note: string) => call("POST", `ws/tests/${test}/result`, { result: "Pass", note, evidenceId: ev }, ana.cookie);
    const back = async () => expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "return", note: "Sample does not cover December" }, lee.cookie)).status).toBe(200);
    await call("POST", `ws/tests/${test}/frequency`, { frequency: "Monthly" }, jordan.cookie); await later(25, all); await pass("Minutes for Q3 approved");
    await run(); await later(2, all); await run(); expect(mine(casey)).toEqual([]); // announced 7 days before, while it waited
    await back(); await run(); expect(mine(casey)).toEqual([`Test ${test} Board minutes check is due in 4 days (2027-02-15). Have someone other than you record its result.`]);
    await pass("Minutes for Q3 approved again"); await run(); expect(told(jordan.id).filter((x) => /waits for sign-off/.test(x))).toHaveLength(1); // no second one for the same stage
    await later(12, all); await run(); expect(mine(casey)).toHaveLength(1); expect(log("test.overdue")).toHaveLength(1);
    await back(); await run(); const over = `Test ${test} Board minutes check is overdue: it was due 2027-02-15 (Monthly).`;
    expect(mine(casey).slice(1)).toEqual([`${over} Have someone other than you record its result.`]); expect(mine(jordan)).toEqual([`${over} Record its result, or ask someone who does not own the control.`]); expect(log("test.overdue").at(-1)!.target).toBe(`${test} Board minutes check (Monthly): due 2027-02-15, not recorded since`);
  });
  it("the note of a lapsed Pass follows the newer one: it waits, then it was returned", async () => {
    const { jordan, casey, ana, lee, test } = await team(); const all = [jordan, casey, ana, lee]; const ev = await evidence(jordan, lee); const pass = (note: string) => call("POST", `ws/tests/${test}/result`, { result: "Pass", note, evidenceId: ev }, ana.cookie);
    await call("POST", `ws/tests/${test}/frequency`, { frequency: "Monthly" }, jordan.cookie); expect((await pass("Minutes for Q3 approved")).body).toEqual({ pending: false }); await setting(jordan, "controls.testSignoff", "all");
    await later(40, all); await pass("Minutes for Q4 approved"); await later(10, all); await runTick(d, ["control-test-due"]);
    const note = async () => (await testOf(jordan, test) as unknown as { note: string }).note; expect(await note()).toMatch(/within 14 days\. A Pass recorded on 2027-02-24 waits for sign-off\.$/);
    expect((await call("POST", `ws/tests/${test}/signoff`, { decision: "return", note: "Sample does not cover December" }, lee.cookie)).status).toBe(200); expect(await note()).toMatch(/within 14 days\. Test again\.$/);
  });
  it("a long wait from before is one reminder for all of them; with nobody who may sign off the admins are told", async () => {
    const { jordan, casey, ana, lee, test } = await team(); await setting(jordan, "controls.testSignoff", "all"); const ev = await evidence(jordan, lee);
    const two = body<{ id: string }>(await call("POST", "ws/tests", { name: "Charter check", control: "GOV-1", source: "Manual" }, jordan.cookie)).id;
    for (const id of [test, two]) await call("POST", `ws/tests/${id}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie);
    await later(50, [jordan, casey, ana, lee]); await runTick(d, ["control-test-due"]);
    expect(told(jordan.id).filter((x) => /wait/.test(x))).toEqual([`2 test Passes wait for your sign-off: ${test}, ${two}. Confirm or return each one.`]);
    for (const m of [jordan, lee]) dir.memberships.find((x) => x.userId === m.id)!.status = "Suspended"; await later(7, [casey, ana]); await runTick(d, ["control-test-due"]);
    expect(told(casey.id).at(-1)).toMatch(/^Passes on 2 tests wait for sign-off and nobody can give it: .* Resume or invite one\.$/);
  });
  it("High-risk controls: sign-off only when a High or Extreme risk maps a covered control", async () => {
    const { jordan, ana, lee, test } = await team();
    await setting(jordan, "controls.testSignoff", "high");
    const ev = await evidence(jordan, lee);
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie)).body).toEqual({ pending: false });
    const risk = body<{ id: string }>(await call("POST", "ws/risks", { title: "Board oversight gap", cat: "Governance", ownerId: jordan.id, l: 4, i: 4, rl: 4, ri: 4, treat: "Mitigate" }, jordan.cookie)).id;
    expect((await call("POST", `ws/risks/${risk}/controls`, { controlId: "GOV-1" }, jordan.cookie)).status).toBeLessThan(300);
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q4 approved", evidenceId: ev }, ana.cookie)).body).toEqual({ pending: true });
  });
});

describe("frequency and job 1", () => {
  it("sets the next-due day, moves it with each result, and announces it before, on the day and when overdue", async () => {
    const { jordan, casey, ana, test } = await team();
    expect(err(await call("POST", `ws/tests/${test}/frequency`, { frequency: "Fortnightly" }, jordan.cookie))).toMatch(/Choose a frequency/);
    expect(body(await call("POST", `ws/tests/${test}/frequency`, { frequency: "Monthly" }, jordan.cookie))).toEqual({ nextDue: "2027-02-15" });
    expect(log("test.frequency.set").at(-1)!.target).toBe(`${test} Board minutes check: On demand → Monthly, next due 2027-02-15 by Jordan Avery`);
    await later(24, [jordan, casey, ana]); await runTick(d, ["control-test-due"]); // 7 days before
    expect(told(casey.id).at(-1)).toBe(`Test ${test} Board minutes check is due in 7 days (2027-02-15). Have someone other than you record its result.`);
    await runTick(d, ["control-test-due"]); expect(log("test.due")).toHaveLength(1); // once
    await later(7, [jordan, casey, ana]); await runTick(d, ["control-test-due"]);
    expect(log("test.due")).toHaveLength(2);
    await later(7, [jordan, casey, ana]); await runTick(d, ["control-test-due"]);
    expect(log("test.overdue")).toHaveLength(1); expect(told(jordan.id).at(-1)).toMatch(/is overdue: it was due 2027-02-15/);
    await call("POST", `ws/tests/${test}/result`, { result: "Fail", note: "Minutes still missing" }, ana.cookie);
    expect((await testOf(jordan, test)).nextDue).toBe(nextDueOf("Monthly", iso(clock)));
  });
});

describe("an overdue Pass stops counting after 14 days (BP-004)", () => {
  /** A monthly test on GOV-1 with a result recorded on 2027-01-15 (next due 2027-02-15). */
  async function monthly(result: "Pass" | "Fail") {
    const p = await team(); const ev = await evidence(p.jordan, p.lee);
    await call("POST", `ws/tests/${p.test}/frequency`, { frequency: "Monthly" }, p.jordan.cookie);
    expect((await call("POST", `ws/tests/${p.test}/result`, { result, note: "Minutes for Q3 checked", evidenceId: ev }, p.ana.cookie)).status).toBe(200);
    return { ...p, ev, all: [p.jordan, p.casey, p.ana, p.lee] };
  }
  it("the rule: 14 whole days, only a Pass, never an integration's test or a test without a due day", () => {
    const x = { id: "TST-07", result: "Pass", nextDue: "2027-02-15" };
    expect(TEST_PASS_GRACE_DAYS).toBe(14);
    expect([testPassLapsed(x, "2027-03-01"), testPassLapsed(x, "2027-03-02")]).toEqual([false, true]);
    expect([testPassLapsed({ ...x, result: "Fail" }, "2027-06-01"), testPassLapsed({ ...x, id: "AT-1-gh-2fa" }, "2027-06-01"), testPassLapsed({ id: "TST-07", result: "Pass" }, "2027-06-01")]).toEqual([false, false, false]);
  });
  it("takes away a limited number of Passes a run, longest overdue first; the next run takes the rest", async () => {
    await team();
    await d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" }, clock, async (t) => {
      for (let i = 0; i <= LAPSES_PER_RUN; i++) await t.insert("test", `TST-${1000 + i}`, { id: `TST-${1000 + i}`, name: "Old check", controls: [], cadence: "Monthly", result: "Pass", nextDue: i === 0 ? "2026-12-02" : "2026-12-01" });
    });
    const left = () => d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" }, clock, async (t) => (await t.list<{ id: string; result: string }>("test")).filter((r) => r.data.id.startsWith("TST-1") && r.data.result === "Pass").map((r) => r.data.id));
    await runTick(d, ["control-test-due"]); expect(await left()).toEqual(["TST-1000"]);
    await runTick(d, ["control-test-due"]); expect(await left()).toEqual([]);
  });
  it("tells the owner of several such tests once, for them all", async () => {
    const { casey } = await team(); const sys = { id: "", name: "System", role: "system" as const, tenantId: ACME, ip: "system" };
    await d.ws.tx(sys, clock, async (t) => {
      await t.insert("control", "SYN-1", { id: "SYN-1", title: "Synthetic control", status: "Pass", ownerId: casey.id, owner: "Casey" });
      for (let i = 0; i < 7; i++) await t.insert("test", `TST-${1000 + i}`, { id: `TST-${1000 + i}`, name: "Old check", controls: ["SYN-1"], cadence: "Monthly", result: "Pass", nextDue: "2026-12-01" });
    });
    await runTick(d, ["control-test-due"]); await runTick(d, ["control-test-due"]);
    expect(told(casey.id).filter((x) => x.includes("no longer count"))).toEqual(["The Pass on 7 of your tests no longer counts: TST-1000, TST-1001, TST-1002, TST-1003, TST-1004 and 2 more. They were due more than 14 days ago. Have someone other than you record their results."]);
    expect(log("test.result.lapsed")).toHaveLength(7);
  });
  it("the overdue notice says when; the Pass falls on day 15, the control follows, and a new result restores it", async () => {
    const { jordan, casey, ana, test, ev, all } = await monthly("Pass");
    await later(38, all); await runTick(d, ["control-test-due"]); // 7 days late
    expect(told(casey.id).at(-1)).toBe(`Test ${test} Board minutes check is overdue: it was due 2027-02-15 (Monthly). Have someone other than you record its result. Its Pass stops counting after 2027-03-01.`);
    await later(7, all); await runTick(d, ["control-test-due"]); // the 14th day: it still counts
    expect((await testOf(jordan, test)).result).toBe("Pass"); expect((await controlOf(jordan, "GOV-1")).status).toBe("Pass");
    await later(1, all); await runTick(d, ["control-test-due"]);
    expect((await testOf(jordan, test)).result).toBe("Needs data"); expect((await controlOf(jordan, "GOV-1")).status).toBe("Needs evidence");
    expect(log("test.result.lapsed").map((x) => [x.actor, x.target])).toEqual([["System", `${test} Board minutes check (Monthly): Pass → Needs data by System: due 2027-02-15, no new result within 14 days`]]);
    expect(told(casey.id).at(-1)).toMatch(/no longer counts: it was due 2027-02-15/);
    await runTick(d, ["control-test-due"]); expect(log("test.result.lapsed")).toHaveLength(1); // once
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for February checked", evidenceId: ev }, ana.cookie)).status).toBe(200);
    await runTick(d, ["control-test-due"]);
    expect((await testOf(jordan, test)).result).toBe("Pass"); expect((await controlOf(jordan, "GOV-1")).status).toBe("Pass");
  });
  it("a Fail stays a Fail", async () => {
    const { jordan, test, all } = await monthly("Fail");
    await later(90, all); await runTick(d, ["control-test-due"]);
    expect((await testOf(jordan, test)).result).toBe("Fail"); expect((await controlOf(jordan, "GOV-1")).status).toBe("Fail"); expect(log("test.result.lapsed")).toHaveLength(0);
  });
  it("a control an audit holds frozen keeps its status until the engagement is complete", async () => {
    const { jordan, test, all } = await monthly("Pass"); const a = await freeze(jordan);
    await later(60, all); await runTick(d, ["control-test-due"]);
    expect((await testOf(jordan, test)).result).toBe("Needs data"); expect((await controlOf(jordan, "GOV-1")).status).toBe("Pass");
    await finish(jordan, a); expect((await controlOf(jordan, "GOV-1")).status).toBe("Needs evidence");
  });
});

describe("a Pass falls when the evidence it rests on is changed or deleted (BP-007)", () => {
  const passed = async (hand = false) => {
    const p = await team(); const ev = await evidence(p.jordan, p.lee); const f = body<{ id: string }>(await upload(p.jordan, ev, 1)).id;
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }, p.lee.cookie)).status).toBe(200);
    if (hand) { await call("POST", `ws/tests/${p.test}/deactivate`, {}, p.jordan.cookie); await call("POST", "ws/controls/GOV-1/status", { status: "Pass", reason: "Minutes are approved" }, p.casey.cookie); }
    else await call("POST", `ws/tests/${p.test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, p.ana.cookie);
    expect((await controlOf(p.jordan, "GOV-1")).status).toBe("Pass");
    return { ...p, ev, f };
  };
  const upload = (by: Who, ev: string, n: number) => handle(d, { method: "POST", path: ["ws", "evidence", ev, "files"], body: { name: `minutes-${n}.pdf` }, ip: "198.51.100.7", cookies: { [COOKIE]: by.cookie }, query: queryOf(undefined), raw: new TextEncoder().encode(`%PDF-1.7\nsynthetic ${n}\n`),
    headers: { origin: ORIGIN, "content-type": "application/octet-stream", "user-agent": "Mozilla/5.0 Chrome/140" } });
  type P = Awaited<ReturnType<typeof passed>>;
  const remove = async (p: P) => {
    await call("POST", `ws/evidence/${p.ev}/delete-requests`, { reason: "This is the wrong company's file", category: "error" }, p.jordan.cookie);
    return call("POST", `ws/evidence/${p.ev}/delete-requests/approve`, { reason: "Checked: it is the wrong file" }, p.casey.cookie);
  };
  const paths: [string, (p: P) => Promise<Res>, string][] = [
    ["is edited", (p) => call("PATCH", `ws/evidence/${p.ev}`, { name: "Board minutes", type: "Record", controls: ["GOV-1"] }, p.jordan.cookie), "was edited and waits for review again"],
    ["loses the control link", (p) => call("PATCH", `ws/evidence/${p.ev}`, { name: "Board minutes", type: "Record", controls: [] }, p.jordan.cookie), "was edited and waits for review again"],
    ["gets a new version", (p) => call("POST", `ws/evidence/${p.ev}/versions`, { note: "Corrected minutes" }, p.jordan.cookie), "has a new version that waits for review"],
    ["gets a file", (p) => upload(p.jordan, p.ev, 2), "had a file added and waits for review again"],
    ["loses a file", (p) => call("POST", `ws/evidence/${p.ev}/files/${p.f}/remove`, { note: "This is the wrong file" }, p.jordan.cookie), "had a file removed and waits for review again"],
    ["is deleted", remove, "was deleted"],
  ];
  it.each(paths)("evidence that %s: the test needs data and the control follows", async (_n, act, why) => {
    const p = await passed(); expect((await act(p)).status).toBe(200);
    expect(await testOf(p.jordan, p.test)).toMatchObject({ result: "Needs data", note: `The evidence this Pass named (${p.ev}) ${why}. Test again.` });
    expect((await controlOf(p.jordan, "GOV-1")).status).toBe("Needs evidence");
    expect(log("test.result.reset").map((x) => [x.actor, x.target])).toEqual([["System", `${p.test} Board minutes check: Pass → Needs data, evidence ${p.ev} ${why}`]]);
  });
  it.each(paths)("evidence that %s: a control set to Pass by hand on it alone falls", async (_n, act, why) => {
    const p = await passed(true); expect((await act(p)).status).toBe(200);
    expect((await controlOf(p.jordan, "GOV-1")).status).toBe("Needs evidence");
    expect(log("control.status.changed").at(-1)!.target).toBe(`GOV-1: Pass → Needs evidence by System: evidence ${p.ev} ${why} and no other unexpired independent evidence supports it`);
  });
  it.each(paths)("evidence that %s: a hand-set Pass stays on other valid evidence", async (_n, act) => {
    const p = await passed(true); await evidence(p.jordan, p.lee); expect((await act(p)).status).toBe(200);
    expect((await controlOf(p.jordan, "GOV-1")).status).toBe("Pass");
  });
  it("a Pass that names other evidence, or none (recorded before evidence was named), stays", async () => {
    const p = await passed(); const other = await evidence(p.jordan, p.lee);
    expect((await call("POST", `ws/evidence/${other}/versions`, { note: "Corrected minutes" }, p.jordan.cookie)).status).toBe(200);
    expect((await testOf(p.jordan, p.test)).result).toBe("Pass");
    const row = ws.rows.get(`${ACME}\u0000test\u0000${p.test}`)! as { data: string | { evidenceId?: string } };
    const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data; delete data.evidenceId; if (typeof row.data === "string") row.data = JSON.stringify(data);
    expect((await call("POST", `ws/evidence/${p.ev}/versions`, { note: "Corrected minutes" }, p.jordan.cookie)).status).toBe(200);
    expect((await testOf(p.jordan, p.test)).result).toBe("Pass"); expect(log("test.result.reset")).toHaveLength(0);
  });
  it.each([["a control's held Pass", true], ["a test's Pass", false]])("an external auditor does not get the id of evidence that is not shared with them (%s)", async (_n, hand) => {
    const p = await passed(hand); const aud = await member("ivy@audit.example", "auditor", "Ivy Stone"); const a = await freeze(p.jordan);
    expect((await call("POST", `ws/audits/${a}/auditor-access`, { auditorId: aud.id, until: iso(clock + 20 * DAY) }, p.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/evidence/${p.ev}/versions`, { note: "Corrected minutes" }, p.jordan.cookie)).status).toBe(200);
    const read = async (who: Who, path: string) => JSON.stringify((await call("GET", path, {}, who.cookie)).body);
    expect(await read(p.jordan, "ws/data/controls")).toContain(`${hand ? '"backingLost":"evidence' : "The evidence this Pass named ("}${hand ? " " : ""}${p.ev}`);
    const seen = await read(aud, "ws/data/controls"); expect(seen).toContain("GOV-1"); for (const x of ["backingLost", "evidenceId", p.ev]) expect(seen).not.toContain(x);
    const act = await read(aud, hand ? "ws/activity/control/GOV-1" : `ws/activity/test/${p.test}`);
    expect(act).toContain(hand ? "Pass kept while its populations are frozen: no unexpired independent evidence supports it" : "Pass → Needs data, the evidence it named no longer supports it"); // BP-013: nor why
    for (const x of [p.ev, "new version", "waits for review"]) expect(act).not.toContain(x);
  });
  it("a hand-set control an audit holds frozen keeps its Pass, recorded as held, until the engagement completes; it cannot be released by un-sharing it (BP-002)", async () => {
    const p = await passed(true); const a = await freeze(p.jordan);
    expect((await call("POST", `ws/evidence/${p.ev}/versions`, { note: "Corrected minutes" }, p.jordan.cookie)).status).toBe(200);
    expect((await controlOf(p.jordan, "GOV-1")).status).toBe("Pass"); expect(log("control.status.held")).toHaveLength(1);
    expect((await call("POST", `ws/audits/${a}/shared`, { kind: "controls", id: "GOV-1", on: false }, p.jordan.cookie)).status).toBe(409);
    expect((await controlOf(p.jordan, "GOV-1")).status).toBe("Pass"); await finish(p.jordan, a);
    const c = await controlOf(p.jordan, "GOV-1"); expect(c.status).toBe("Needs evidence"); expect(c).not.toHaveProperty("backingLost");
  });
});

describe("evidence validity and job 3", () => {
  it("is dated on acceptance by type; a reviewer may set an earlier day, never a later one; a change clears it", async () => {
    const { jordan, lee } = await team();
    const ev = await evidence(jordan, lee);
    expect((await evidenceOf(jordan, ev)).validUntil).toBe("2028-01-15");
    const shot = await evidence(jordan, lee, {}, "Screenshot");
    expect((await evidenceOf(jordan, shot)).validUntil).toBe("2027-04-15");
    const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Pen test report", type: "Report", controls: ["GOV-1"] }, jordan.cookie)).id;
    giveFile(d.ws, id);
    expect(err(await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", validUntil: "2028-06-01" }, lee.cookie))).toBe("Valid until must be a day from today to 2028-01-15.");
    giveFile(d.ws, id);
    expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", validUntil: "2027-09-30" }, lee.cookie)).status).toBe(200);
    expect((await evidenceOf(jordan, id)).validUntil).toBe("2027-09-30");
    await call("POST", `ws/evidence/${id}/versions`, { note: "Retest report" }, jordan.cookie);
    expect((await evidenceOf(jordan, id)).validUntil).toBeUndefined();
  });
  it("announces 30 and 7 days before, then the Pass that named it falls to Needs data and the control follows", async () => {
    const { jordan, casey, ana, lee, test } = await team();
    const ev = await evidence(jordan, lee, { validUntil: "2027-03-01" });
    await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie);
    expect((await controlOf(jordan, "GOV-1")).status).toBe("Pass");
    const all = [jordan, casey, ana, lee];
    await later(14, all); await runTick(d, ["evidence-validity"]); // 31 days before: nothing
    expect(log("evidence.validity.due")).toHaveLength(0);
    await later(1, all); await runTick(d, ["evidence-validity"]); await runTick(d, ["evidence-validity"]);
    expect(log("evidence.validity.due")).toHaveLength(1); expect(told(jordan.id).at(-1)).toMatch(/stops counting after 2027-03-01/);
    await later(23, all); await runTick(d, ["evidence-validity"]);
    expect(log("evidence.validity.due")).toHaveLength(2);
    await later(7, all); await runTick(d, ["evidence-validity"]); // the last day: still valid
    expect(log("evidence.expired")).toHaveLength(0);
    await later(1, all); await runTick(d, ["evidence-validity"]);
    expect(log("evidence.expired")).toHaveLength(1);
    expect(await testOf(jordan, test)).toMatchObject({ result: "Needs data" });
    expect((await controlOf(jordan, "GOV-1")).status).toBe("Needs evidence");
    const lost = `Control GOV-1 Security policies are approved, published and accepted, which you own, moved from Pass to Needs evidence: evidence ${ev} expired on 2027-03-01, so its test needs a new result. Open it to see what it needs.`;
    expect(told(casey.id).filter((x) => /moved from Pass/.test(x))).toEqual([lost]); await runTick(d, ["evidence-validity"]); expect(told(casey.id).filter((x) => /moved from Pass/.test(x))).toHaveLength(1);
    // expired evidence no longer backs a new Pass
    expect(err(await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie))).toBe(TEST_EVIDENCE_BLOCK);
  });
  it("the owner of controls that leave Pass is told once for them all; the admins when the owner is not active; nobody when other evidence still supports them", async () => {
    const { jordan, casey, lee } = await team(); await call("POST", "ws/controls/adopt", { ids: ["IAM-1", "IAM-2", "IAM-3"], ownerId: casey.id }, jordan.cookie);
    const accepted = async (controls: string[], validUntil: string) => { const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Access policy", type: "Record", controls }, jordan.cookie)).id; giveFile(d.ws, id); expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", validUntil }, lee.cookie)).status).toBe(200); return id; };
    await accepted(["IAM-1"], "2027-02-01"); await accepted(["IAM-2"], "2027-02-01"); await accepted(["IAM-3"], "2027-02-01"); await accepted(["IAM-3"], "2027-12-01");
    for (const id of ["IAM-1", "IAM-2", "IAM-3"]) expect((await call("POST", `ws/controls/${id}/status`, { status: "Pass", reason: "Evidence accepted this week" }, casey.cookie)).status, id).toBe(200);
    await later(18, [jordan, casey]); await runTick(d, ["evidence-validity"]);
    expect((await controlOf(jordan, "IAM-3")).status).toBe("Pass"); const said = (id: string) => told(id).filter((x) => /from Pass to Needs evidence/.test(x));
    expect(said(casey.id)).toEqual(["2 controls you own moved from Pass to Needs evidence, because evidence they rested on no longer counts: IAM-1, IAM-2. Open each one to see what it needs."]); expect(said(jordan.id)).toEqual([]);
    dir.memberships.find((m) => m.userId === casey.id)!.status = "Suspended"; await later(304, [jordan]); await runTick(d, ["evidence-validity"]);
    expect(said(jordan.id)).toEqual([expect.stringMatching(/^Control IAM-3 .* moved from Pass to Needs evidence: evidence EV-\d+ expired on 2027-12-01\. Its owner, Casey Morgan, is not an active member now\./)]);
  });
  it("the owner is told too when evidence is changed by someone else, never of their own change", async () => {
    const { jordan, casey, lee } = await team(); await call("POST", "ws/controls/adopt", { ids: ["IAM-1"], ownerId: casey.id }, jordan.cookie);
    const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Access policy", type: "Record", controls: ["IAM-1"] }, jordan.cookie)).id; giveFile(d.ws, id);
    const pass = async () => { expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted" }, lee.cookie)).status).toBe(200); expect((await call("POST", "ws/controls/IAM-1/status", { status: "Pass", reason: "Evidence accepted this week" }, casey.cookie)).status).toBe(200); };
    const said = () => told(casey.id).filter((x) => /moved from Pass/.test(x)).length;
    await pass(); await call("PATCH", `ws/evidence/${id}`, { name: "Access policy 2027", type: "Record", controls: ["IAM-1"] }, jordan.cookie); expect([(await controlOf(jordan, "IAM-1")).status, said()]).toEqual(["Needs evidence", 1]);
    await pass(); await call("PATCH", `ws/evidence/${id}`, { name: "Access policy, spring", type: "Record", controls: ["IAM-1"] }, casey.cookie); expect([(await controlOf(jordan, "IAM-1")).status, said()]).toEqual(["Needs evidence", 1]);
  });
  it("dates evidence accepted before phase 4c from its acceptance", async () => {
    const { jordan, lee } = await team();
    const ev = await evidence(jordan, lee);
    const row = ws.rows.get(`${ACME}\u0000evidence\u0000${ev}`)! as { data: string | { validUntil?: string } };
    const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data; delete data.validUntil;
    if (typeof row.data === "string") row.data = JSON.stringify(data);
    expect((await evidenceOf(jordan, ev)).validUntil).toBeUndefined();
    await runTick(d, ["evidence-validity"]);
    expect((await evidenceOf(jordan, ev)).validUntil).toBe("2028-01-15");
    expect(log("evidence.validity.set").at(-1)!.target).toBe(`${ev} v1: valid until 2028-01-15 (accepted 2027-01-15)`);
  });
});
