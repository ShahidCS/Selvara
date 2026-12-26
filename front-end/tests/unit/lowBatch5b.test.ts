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
import { AI_CLASS_WEIGHT, aiObligationsRaised, aiReviewAgain } from "@/lib/rulesWs";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { runTest, syncAllTests } from "@/features/controls/services/controls";
import { confirmEu, saveEuDraft } from "@/features/ai/services/ai";
import { acknowledgesPolicies } from "@/server/ws/policies";
import { giveFile } from "./evidenceFixtures";

/* Low batch 5b: GAP-006 Run now and Sync all re-evaluate controls from the results as recorded and never re-stamp a result's time (a test's
   "last evaluated" is kept apart from when its result was recorded); GAP-044 a confirmed EU AI Act class that asks more of an Approved system
   sends it back to In review; GAP-018 a policy's acknowledgement count and reminders cover only the roles that acknowledge (admin, owner,
   analyst, employee). Through `handle`, as /api runs it, against the in-memory stand-ins; the demonstration's services after. Synthetic
   people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, query?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`),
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
type Who = { id: string; email: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const lee = await member("lee@acme.example", "analyst", "Lee Park");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, ana, lee, priya };
}
/** Moves the clock on by `days` and signs everyone in again (the earlier sessions have ended). */
async function later(days: number, people: Who[]) { clock += days * 86400_000; for (const p of people) p.cookie = await signIn(p.email); }

/** A member who never signs in here (an external auditor, a vendor contact, a viewer): only in the company's directory. */
async function bystander(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role); return { id };
}
const row = (kind: string, id: string) => ws.rows.get(`${ACME}\u0000${kind}\u0000${id}`)!;
type Test = { id: string; result: string; last: string; evaluated?: string };
const testOf = async (cookie: string, id: string) => body<{ tests: Test[] }>(await call("GET", "ws/data/controls", {}, cookie)).tests.find((x) => x.id === id)!;

describe("GAP-006: Run now and Sync all never make a result look new", () => {
  it("Run now re-evaluates from the recorded result: the result's time stays, the evaluation is stamped and audited", async () => {
    const { jordan, casey, ana, lee } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: casey.id }, jordan.cookie);
    const id = body<{ id: string }>(await call("POST", "ws/tests", { name: "Board minutes check", control: "GOV-1", source: "Manual" }, jordan.cookie)).id;
    // phase 4c: a Pass names accepted evidence linked to the control
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] }, jordan.cookie)).id;
    giveFile(d.ws, ev);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, lee.cookie)).status).toBe(200);
    expect((await call("POST", `ws/tests/${id}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, ana.cookie)).status).toBe(200);
    const recorded = (await testOf(jordan.cookie, id)).last;
    expect(recorded).toMatch(/UTC$/);
    await later(30, [jordan, ana]);
    expect((await call("POST", `ws/tests/${id}/run`, {}, ana.cookie)).status).toBe(200);
    const t1 = await testOf(jordan.cookie, id);
    expect(t1).toMatchObject({ result: "Pass", last: recorded }); // before GAP-006 the run re-stamped this to today
    expect(t1.evaluated).toMatch(/UTC$/); expect(t1.evaluated).not.toBe(recorded);
    expect(log("test.run").at(-1)?.target).toBe(`${id} Board minutes check: re-evaluated from its result Pass (recorded ${recorded})`);
    // a new result moves the result's time; the evaluation stays as it was
    await later(1, [jordan, ana]);
    expect((await call("POST", `ws/tests/${id}/result`, { result: "Fail", note: "Q4 minutes are missing" }, ana.cookie)).status).toBe(200);
    const t2 = await testOf(jordan.cookie, id);
    expect(t2.last).not.toBe(recorded); expect(t2.evaluated).toBe(t1.evaluated);
  });
  it("an integration's test is never re-stamped by Run now, and Sync all stamps only manual tests' evaluation", async () => {
    const { jordan, casey, ana } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: casey.id }, jordan.cookie);
    const id = body<{ id: string }>(await call("POST", "ws/tests", { name: "Access review evidence", control: "GOV-1", source: "Manual" }, jordan.cookie)).id;
    expect(id).toBeTruthy();
    // an integration's automated check, as its sync records it
    const at = { id: "AT-OKTA-1", name: "MFA enforced", source: "Okta", controls: ["GOV-1"], logic: "x", result: "Pass", cadence: "Daily (integration)", last: "2027-01-10 08:00 UTC", items: [], syncedAt: clock };
    const t0 = row("test", id); ws.rows.set(`${ACME}\u0000test\u0000AT-OKTA-1`, { ...t0, id: "AT-OKTA-1", data: at, version: 1 });
    expect((await call("POST", "ws/tests/AT-OKTA-1/run", {}, ana.cookie)).status).toBe(200);
    expect((await testOf(jordan.cookie, "AT-OKTA-1")).last).toBe("2027-01-10 08:00 UTC"); // GAP-006: only its sync records it
    const before = (await testOf(jordan.cookie, id)).last;
    await later(2, [jordan, ana]);
    expect((await call("POST", "ws/tests/sync", {}, ana.cookie)).status).toBe(200);
    const m = await testOf(jordan.cookie, id); const a = await testOf(jordan.cookie, "AT-OKTA-1");
    expect(m.last).toBe(before); expect(m.evaluated).toMatch(/UTC$/);
    expect(a.last).toBe("2027-01-10 08:00 UTC"); expect(a.evaluated).not.toBe(m.evaluated); // the sync skips automated tests, as before
    expect(log("tests.synced").at(-1)?.target).toMatch(/^\d+ tests re-evaluated from their recorded results$/);
  });
});

describe("GAP-044: a heavier confirmed class sends an Approved AI system back to In review", () => {
  type Sys = { id: string; status: string; euClass: string; tier: string };
  const sys = async (cookie: string, id: string) => body<{ systems: Sys[] }>(await call("GET", "ws/data/ai", {}, cookie)).systems.find((x) => x.id === id)!;
  const classify = async (by: Who, id: string, q: Record<string, unknown>) =>
    expect((await call("POST", `ws/ai/systems/${id}/eu-classification`, { area: "Employment & worker management", role: "Deployer", ...q }, by.cookie)).status).toBe(200);
  it("a lighter class keeps it Approved; High-risk sends it back to In review, audited, the owner told, and the review then needs an impact assessment", async () => {
    const { jordan, casey, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/ai/systems", { name: "Support chatbot", ownerId: owen.id, tier: "Medium" }, jordan.cookie)).id;
    await classify(jordan, id, { transparency: true });
    expect((await call("POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, casey.cookie)).status).toBe(200);
    expect((await call("POST", `ws/ai/systems/${id}/review`, {}, casey.cookie)).body).toMatchObject({ completed: true });
    expect(await sys(jordan.cookie, id)).toMatchObject({ status: "Approved", euClass: "Limited risk" });
    // lighter: stays Approved
    await classify(jordan, id, {});
    expect(body<{ note: string; reviewAgain: boolean }>(await call("POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, casey.cookie))).toMatchObject({ reviewAgain: false });
    expect(await sys(jordan.cookie, id)).toMatchObject({ status: "Approved", euClass: "Minimal risk" });
    expect(log("ai.review.started")).toHaveLength(0);
    // heavier: back to In review
    await classify(jordan, id, { high: true });
    const r = body<{ note: string; reviewAgain: boolean }>(await call("POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, casey.cookie));
    expect(r).toMatchObject({ reviewAgain: true }); expect(r.note).toMatch(/^It is back in review: the class High-risk asks more than Minimal risk\./);
    expect(await sys(jordan.cookie, id)).toMatchObject({ status: "In review", euClass: "High-risk", tier: "High" });
    expect(log("ai.review.started").map((e) => [e.actor, e.target])).toEqual([["Casey Morgan", `${id} Support chatbot: ${aiReviewAgain("Minimal risk", "High-risk")}`]]);
    expect(store.notices.filter((n) => n.userId === owen.id && n.text.includes("back in review")).map((n) => n.text)).toEqual([`AI system ${id} Support chatbot: ${aiReviewAgain("Minimal risk", "High-risk")}.`]);
    expect(body<{ error: string }>(await call("POST", `ws/ai/systems/${id}/review`, {}, casey.cookie)).error).toMatch(/impact assessment/);
  });
  it("an In review system's confirmation changes nothing about its status; a system classified for the first time stays In review", async () => {
    const { jordan, casey, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/ai/systems", { name: "CV screening", ownerId: owen.id, tier: "Medium" }, jordan.cookie)).id;
    await classify(jordan, id, { prohibited: true });
    expect(body<{ reviewAgain: boolean }>(await call("POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, casey.cookie)).reviewAgain).toBe(false);
    expect((await sys(jordan.cookie, id)).status).toBe("In review"); expect(log("ai.review.started")).toHaveLength(0);
  });
  it("the shared rule: a heavier class or a new High tier asks more; an unknown earlier class counts as lighter", () => {
    expect(Object.keys(AI_CLASS_WEIGHT)).toEqual(["Minimal risk", "Limited risk", "High-risk", "Prohibited"]);
    expect(aiObligationsRaised({ cls: "Limited risk", tier: "Medium" }, { cls: "High-risk", tier: "High" })).toBe(true);
    expect(aiObligationsRaised({ cls: "Minimal risk", tier: "Low" }, { cls: "Limited risk", tier: "Medium" })).toBe(true);
    expect(aiObligationsRaised({ cls: "High-risk", tier: "Medium" }, { cls: "High-risk", tier: "High" })).toBe(true);
    expect(aiObligationsRaised({ cls: "Not classified", tier: "Low" }, { cls: "Minimal risk", tier: "Low" })).toBe(true);
    expect(aiObligationsRaised({}, { cls: "Minimal risk", tier: "Low" })).toBe(true);
    expect(aiObligationsRaised({ cls: "High-risk", tier: "High" }, { cls: "Limited risk", tier: "Medium" })).toBe(false);
    expect(aiObligationsRaised({ cls: "Limited risk", tier: "Medium" }, { cls: "Limited risk", tier: "Medium" })).toBe(false);
    expect(aiReviewAgain("", "High-risk")).toBe("the confirmed EU AI Act class High-risk asks more than the earlier classification; the system is back in review");
  });
});

describe("GAP-018: a policy's acknowledgements count and remind only the people who acknowledge", () => {
  it("the required count and the reminder leave out external auditors, vendor contacts and viewers", async () => {
    const t = await team(); // two admins, an owner, two analysts and an employee: six who acknowledge
    await bystander("aud@acme.example", "auditor", "Alex Reed"); const vee = await bystander("vee@vendor.example", "vendor", "Val Ortiz"); const vic = await bystander("vic@acme.example", "viewer", "Vic Lane");
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Acceptable use", body: "Use company systems for work.", cycle: 12 }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    const r = body<{ hash: string }>(await call("POST", `ws/policies/${id}/review`, {}, t.owen.cookie));
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, t.owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: r.hash }, t.owen.cookie)).status).toBe(200);
    const count = async () => body<{ policies: { id: string; acceptance: { required: number; done: number } }[] }>(await call("GET", "ws/data/policies", {}, t.jordan.cookie)).policies.find((p) => p.id === id)!.acceptance;
    expect(await count()).toEqual({ required: 6, done: 0 }); // before GAP-018: 9, which never reached 100%
    const v = body<{ hash: string; ver: string }>(await call("POST", `ws/me/policies/${id}/view`, {}, t.ana.cookie));
    expect((await call("POST", "ws/me/acknowledgements", { policyId: id, hash: v.hash, ver: v.ver }, t.ana.cookie)).status).toBe(200);
    expect(await count()).toEqual({ required: 6, done: 1 });
    expect(body<number>(await call("POST", `ws/policies/${id}/remind`, {}, t.owen.cookie))).toBe(5);
    const told = new Set(store.notices.filter((n) => n.text.startsWith(`Please read and acknowledge policy ${id}`)).map((n) => n.userId));
    expect(told).toEqual(new Set([t.jordan.id, t.casey.id, t.owen.id, t.lee.id, t.priya.id]));
    for (const x of [vee, vic]) expect(told.has(x.id)).toBe(false);
    expect(log("policy.acceptance.reminded").at(-1)?.target).toBe(`${id} v1.0, 5 outstanding`);
  });
  it("the roles that acknowledge are the ones that open My Account, where an acknowledgement is made", () => {
    expect(["admin", "owner", "analyst", "employee", "auditor", "vendor", "viewer"].filter(acknowledgesPolicies)).toEqual(["admin", "owner", "analyst", "employee"]);
  });
});

describe("the demonstration follows the same rules", () => {
  beforeEach(() => { appStore.set({ role: "admin" }); });
  it("GAP-006: Run now and Sync all stamp the evaluation, never the result's time; Sync all leaves integration tests alone", async () => {
    DATA.tests.push({ id: "TST-D1", name: "Manual check", source: "Manual", controls: [], logic: "x", result: "Pass", cadence: "Quarterly", last: "2025-01-01 09:00 UTC", items: [] },
      { id: "AT-D1", name: "Okta MFA", source: "Okta", controls: [], logic: "x", result: "Pass", cadence: "Daily (integration)", last: "2025-01-02 09:00 UTC", items: [] });
    const m = DATA.tests.find((x: { id: string }) => x.id === "TST-D1"); const a = DATA.tests.find((x: { id: string }) => x.id === "AT-D1");
    await runTest("TST-D1"); expect(m.last).toBe("2025-01-01 09:00 UTC"); expect(m.evaluated).toBeTruthy();
    await syncAllTests(); expect(a.last).toBe("2025-01-02 09:00 UTC"); expect(a.evaluated).toBeUndefined();
  });
  it("GAP-044: an Approved system whose new class asks more goes back to In review", async () => {
    DATA.ai.push({ id: "AI-D1", name: "Demo scoring", purpose: "x", tier: "Medium", status: "Approved", owner: "Someone Else", euClass: "Limited risk", euState: { state: "Confirmed", draftBy: "Someone Else", by: "Someone Else (Admin)", at: "2025-01-01" }, guardrail: "Standard" });
    expect((await saveEuDraft("AI-D1", { prohibited: false, high: true, transparency: false, area: "Employment & worker management", role: "Deployer" })).ok).toBe(true);
    const a = DATA.ai.find((x: { id: string }) => x.id === "AI-D1");
    expect(a.euDraft).toMatchObject({ fromCls: "Limited risk", tier: "High" });
    a.euState.draftBy = "Another Person"; // drafted by someone else, so this admin may confirm
    expect(await confirmEu("AI-D1")).toEqual({ ok: true, note: "It is back in review: the class High-risk asks more than Limited risk." });
    expect(a).toMatchObject({ status: "In review", euClass: "High-risk", tier: "High" });
  });
});
