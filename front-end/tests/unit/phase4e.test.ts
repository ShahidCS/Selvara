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
import { auditPeriodBlock, pickSample } from "@/lib/rulesWs";
import { acceptStored } from "./evidenceFixtures";

/* Phase 4e (ROLE_JOURNEYS_REVIEW.md section 1.1 item 7, gaps M1, M2, M3): an engagement has a type and the period it covers; its
   auditor gives a verdict on shared evidence, draws a control test's sample from a stored seed and records its result. Through `handle`, as /api runs
   it, against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test";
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
const err = (r: Res) => (r.body as { error?: string })?.error;
const body = <T,>(r: Res) => r.body as T;
const DAY = 86_400_000;
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
async function setup() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const kim = await member("kim@auditfirm.example", "auditor", "Kim Park");
  expect((await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"], ownerId: owen.id }, jordan.cookie)).status).toBe(200);
  const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] }, owen.cookie)).id;
  const aud = body<{ id: string }>(await call("POST", "ws/audits", { name: "SOC 2 Type II", fw: "SOC 2", type: "Type II", periodFrom: "2027-01-01", periodTo: "2027-06-30" }, jordan.cookie)).id;
  acceptStored(d.ws, ev); // BP-013: only accepted evidence is shared
  for (const [kind, id] of [["controls", "GOV-1"], ["evidence", ev]]) expect((await call("POST", `ws/audits/${aud}/shared`, { kind, id, on: true }, jordan.cookie)).status).toBe(200);
  expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie)).status).toBe(200);
  return { jordan, owen, mo, kim, ev, aud };
}
type Aud = { id: string; type?: string; periodFrom?: string; periodTo?: string; verdicts?: Record<string, { verdict: string; comment: string; by: string; byId?: string; ver: number }>;
  tests: { id: string; ctrl: string; population: number; sample: number; seed: string; picked: number[]; result?: string; byId?: string }[] };
const audit = async (u: Who, id: string) => body<{ audits: Aud[] }>(await call("GET", "ws/data/audits", {}, u.cookie)).audits.find((x) => x.id === id)!;

describe("the rules", () => {
  it("type and period", () => {
    expect(auditPeriodBlock("Type I", "2027-03-31", "2027-03-31")).toBeNull();
    expect(auditPeriodBlock("Type I", "2027-01-01", "2027-03-31")).toMatch(/as of one day/);
    expect(auditPeriodBlock("Type II", "2027-01-01", "2027-02-15")).toMatch(/90 to 366 days/);
    expect(auditPeriodBlock("Type II", "2027-01-01", "2027-06-30")).toBeNull();
    expect(auditPeriodBlock("Type II", "2027-06-30", "2027-01-01")).toMatch(/ends on or after/);
    expect(auditPeriodBlock("Type III", "2027-01-01", "2027-06-30")).toMatch(/Choose Type I/);
    expect(auditPeriodBlock("Internal", "2027-02-30", "2027-06-30")).toMatch(/valid dates/);
  });
  it("the same seed picks the same sample, distinct and in range", () => {
    const a = pickSample("9f86d081884c7d65", 1000, 25);
    expect(a).toEqual(pickSample("9f86d081884c7d65", 1000, 25));
    expect(new Set(a).size).toBe(25); expect(Math.min(...a)).toBeGreaterThanOrEqual(1); expect(Math.max(...a)).toBeLessThanOrEqual(1000);
    expect(pickSample("00000001", 5, 5)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("engagement type and period (M1)", () => {
  it("is set at creation and changed by management until the populations are frozen; the auditor is told", async () => {
    const { jordan, mo, aud } = await setup();
    expect(await audit(jordan, aud)).toMatchObject({ type: "Type II", periodFrom: "2027-01-01", periodTo: "2027-06-30" });
    expect((await call("POST", `ws/audits/${aud}/period`, { type: "Type II", periodFrom: "2027-01-01", periodTo: "2027-12-31" }, mo.cookie)).status).toBe(403);
    expect(err(await call("POST", `ws/audits/${aud}/period`, { type: "Type II", periodFrom: "2027-01-01", periodTo: "2027-01-31" }, jordan.cookie))).toMatch(/90 to 366 days/);
    expect((await call("POST", `ws/audits/${aud}/period`, { type: "Type II", periodFrom: "2027-01-01", periodTo: "2027-12-31" }, jordan.cookie)).status).toBe(200);
    expect(log("audit.period.set").at(-1)!.target).toBe(`${aud}: Type II, 2027-01-01 to 2027-06-30 → Type II, 2027-01-01 to 2027-12-31 by Jordan Avery`);
    expect(store.notices.filter((n) => n.userId === mo.id).at(-1)!.text).toMatch(/now Type II, 2027-01-01 to 2027-12-31/);
    expect((await call("POST", `ws/audits/${aud}/populations/freeze`, {}, jordan.cookie)).status).toBeLessThan(300);
    expect(err(await call("POST", `ws/audits/${aud}/period`, { type: "Type I", periodFrom: "2027-12-31", periodTo: "2027-12-31" }, jordan.cookie))).toBe("The populations are frozen, so the period is fixed.");
  });
});

describe("verdicts on evidence (M2)", () => {
  it("an assigned auditor marks shared evidence Sufficient or Insufficient (with why); management and the collector are told", async () => {
    const { jordan, owen, mo, kim, ev, aud } = await setup();
    expect(err(await call("POST", `ws/audits/${aud}/evidence/${ev}/verdict`, { verdict: "Insufficient", comment: "short" }, mo.cookie))).toMatch(/at least 10 characters/);
    expect((await call("POST", `ws/audits/${aud}/evidence/${ev}/verdict`, { verdict: "Insufficient", comment: "Minutes are unsigned; send the signed copy" }, mo.cookie)).status).toBe(200);
    expect((await audit(jordan, aud)).verdicts![ev]).toMatchObject({ verdict: "Insufficient", by: "Morgan Blake", ver: 1 });
    expect((await audit(mo, aud)).verdicts![ev].byId).toBeUndefined(); // no member ids for the auditor
    expect(store.notices.filter((n) => n.userId === owen.id).at(-1)!.text).toMatch(/found evidence .* insufficient/);
    expect(log("audit.evidence.verdict").at(-1)!.target).toBe(`${aud} ${ev} v1: Insufficient by Morgan Blake: Minutes are unsigned; send the signed copy`);
    // not shared, not assigned, not an auditor
    expect((await call("POST", `ws/audits/${aud}/evidence/EV-999/verdict`, { verdict: "Sufficient" }, mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/audits/${aud}/evidence/${ev}/verdict`, { verdict: "Sufficient" }, kim.cookie)).status).toBe(404);
    expect((await call("POST", `ws/audits/${aud}/evidence/${ev}/verdict`, { verdict: "Sufficient" }, jordan.cookie)).status).toBe(403);
  });
});

describe("engagement test records (M2, M3; two steps, owner decision 2026-12-29)", () => {
  const PROC = "Inspected board minutes for approval of the policy set";
  const setupTests = async () => {
    const x = await setup(); const post = (path: string, b: Record<string, unknown>, who = x.mo) => call("POST", `ws/audits/${x.aud}/tests${path}`, b, who.cookie);
    const draw = (b: Record<string, unknown> = {}, who = x.mo) => post("", { controlId: "GOV-1", procedure: PROC, population: 52, sample: 10, ...b }, who);
    return { ...x, post, draw };
  };
  type Drawn = { id: string; picked: number[]; seed: string };
  it("first the sample, from a stored seed, on a shared control during fieldwork; then its result; an exception is described and management told", async () => {
    const { jordan, mo, aud, post, draw } = await setupTests();
    expect((await draw({ controlId: "IAM-1" })).status).toBe(404); // not shared
    expect(err(await draw({ sample: 60 }))).toMatch(/sample is a whole number/);
    expect(err(await draw({ result: "Pass" }))).toBe("Draw the sample first, then record the result for the items it picked. If this page does not offer that, reload it.");
    expect((await audit(jordan, aud)).tests).toEqual([]);
    const r = body<Drawn>(await draw());
    expect(r.picked).toHaveLength(10); expect(r.picked).toEqual(pickSample(r.seed, 52, 10));
    expect(log("audit.test.sample.drawn").at(0)!.target).toBe(`${aud} ${r.id} GOV-1: sample 10 of 52 (seed ${r.seed}) by Morgan Blake`);
    expect((await audit(jordan, aud)).tests[0]).toMatchObject({ id: r.id, seed: r.seed, picked: r.picked }); expect((await audit(jordan, aud)).tests[0].result).toBeUndefined();
    expect(err(await draw({ procedure: ` ${PROC.toUpperCase()} ` }))).toBe(`${r.id} already has a sample for this control and procedure. Record its result, or draw it again with a reason.`);
    expect(err(await post(`/${r.id}/result`, { result: "Exception", note: "", seed: r.seed }))).toMatch(/Describe the exception/);
    expect(err(await post(`/${r.id}/result`, { result: "Later", note: "", seed: r.seed }))).toBe("Choose Pass or Exception.");
    expect((await post(`/${r.id}/result`, { result: "Exception", note: "Two of ten meetings had no approval minute", seed: r.seed })).status).toBe(200);
    expect(store.notices.filter((n) => n.userId === jordan.id).at(-1)!.text).toMatch(/noted an exception testing GOV-1/);
    expect(log("audit.test.recorded").at(0)!.target).toBe(`${aud} ${r.id} GOV-1: Exception, sample 10 of 52 (seed ${r.seed}) by Morgan Blake`);
    const a = await audit(mo, aud); expect(a.tests[0]).toMatchObject({ result: "Exception", picked: r.picked, seed: r.seed }); expect(a.tests[0].byId).toBeUndefined();
    // recorded once; the sample then stays as it is, and a new test starts with a new sample
    expect(err(await post(`/${r.id}/result`, { result: "Pass", note: "", seed: r.seed }))).toBe("The result of this test is recorded, so its sample stays as it is. Draw a sample for a new test instead.");
    expect((await post(`/${r.id}/redraw`, { reason: "The population was counted again" })).status).toBe(400);
    expect((await draw()).status).toBe(200);
  });
  it("a stored sample is drawn again only with a written reason, kept in the audit log with both seeds; the result is for the sample as it is now", async () => {
    const { jordan, aud, post, draw } = await setupTests(); const r = body<Drawn>(await draw());
    for (const reason of [undefined, "", "too few"]) expect(err(await post(`/${r.id}/redraw`, { reason }))).toBe("A reason for drawing the sample again of at least 10 characters is required.");
    expect(err(await post(`/${r.id}/redraw`, { reason: "The population left out two meetings", population: 5 }))).toMatch(/sample is a whole number/);
    expect((await audit(jordan, aud)).tests[0].seed).toBe(r.seed);
    const n = body<Drawn>(await post(`/${r.id}/redraw`, { reason: "The population left out two meetings", population: 54 }));
    expect(n.seed).not.toBe(r.seed); expect(n.picked).toEqual(pickSample(n.seed, 54, 10));
    expect(log("audit.test.sample.redrawn").at(0)!.target).toBe(`${aud} ${r.id} GOV-1: sample 10 of 52 (seed ${r.seed}) → 10 of 54 (seed ${n.seed}) by Morgan Blake; reason: The population left out two meetings`);
    expect((await audit(jordan, aud)).tests[0]).toMatchObject({ population: 54, seed: n.seed, redraws: [{ seed: r.seed, population: 52, sample: 10, by: "Morgan Blake", reason: "The population left out two meetings" }] });
    const old = await post(`/${r.id}/result`, { result: "Pass", note: "", seed: r.seed });
    expect([old.status, err(old)]).toEqual([409, "The sample was drawn again since you opened it. Open the test again and record the result for the items it lists now."]);
    expect((await post(`/${r.id}/result`, { result: "Pass", note: "" })).status).toBe(409);
    expect((await post(`/${r.id}/result`, { result: "Pass", note: "", seed: n.seed })).status).toBe(200);
  });
  it("only who drew the sample or the lead takes the next step; nobody outside the engagement, and nothing once testing is over", async () => {
    const { jordan, mo, kim, aud, post, draw } = await setupTests(); const r = body<Drawn>(await draw()); const why = { reason: "The population left out two meetings" };
    expect((await post(`/${r.id}/redraw`, why, kim)).status).toBe(404); expect((await post(`/${r.id}/redraw`, why, jordan)).status).toBe(403);
    expect((await call("POST", `ws/audits/${aud}/auditors`, { auditorId: kim.id }, jordan.cookie)).status).toBe(200);
    for (const step of ["redraw", "result"]) expect(err(await post(`/${r.id}/${step}`, { ...why, result: "Pass", note: "", seed: r.seed }, kim))).toBe("Only Morgan Blake or the engagement's lead auditor can do this.");
    expect(err(await draw({}, kim))).toBe(`${r.id} already has a sample for this control and procedure. Morgan Blake or the engagement's lead auditor records its result or draws it again.`);
    const k = body<Drawn>(await draw({ procedure: "Compared the approvers with the board's list" }, kim));
    expect(err(await draw({ procedure: "Compared the approvers with the board's list" }, mo))).toMatch(/Record its result, or draw it again with a reason\.$/); // the lead takes either step
    expect((await post(`/${k.id}/result`, { result: "Pass", note: "", seed: k.seed }, mo)).status).toBe(200); // the lead
    expect((await post(`/ET-99/result`, { result: "Pass", note: "", seed: k.seed })).status).toBe(404);
    expect((await call("POST", `ws/audits/${aud}/auditor-access/revoke`, { reason: "The audit firm changed its people" }, jordan.cookie)).status).toBe(200);
    expect((await post(`/${r.id}/result`, { result: "Pass", note: "", seed: r.seed })).status).toBeGreaterThanOrEqual(400);
  });
});
