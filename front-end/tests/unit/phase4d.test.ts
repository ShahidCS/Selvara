import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, queryOf, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { GOVERNANCE, tierDefault, tierLimit } from "@/lib/governance";
import { RISK_ACCEPT_NOT_APPROVED, RISK_ANALYST_ACCEPT_BLOCK, riskNoDeciderText } from "@/lib/rulesWs";
import { NOT_ON_COMMITTEE_WHY } from "@/lib/rules";
import { needsSecond } from "@/server/ws/risk";

/* Phase 4d (ROLE_JOURNEYS_REVIEW.md section 1.1 item 8): a risk is accepted only after an Approved review, a Risk Analyst does not
   record acceptances, a second person approves an acceptance from a residual band (High: the Risk Committee route), and the appetite is
   set per category. Through `handle`, as /api runs it, against the in-memory stand-ins. Synthetic people only. */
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
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const taylor = await member("taylor@acme.example", "owner", "Taylor Reed");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
  return { jordan, casey, owen, taylor, ana };
}
async function setting(by: Who, key: string, v: string | number) {
  const g = await d.dir.governanceOf(ACME, by.id);
  await d.dir.setGovernance(ACME, by.id, { ...g.company, values: { ...g.company.values, [key]: { v, version: 1, by: by.name, byId: by.id, at: clock, reason: "Set for this test case" } } }, clock,
    { at: clock, actor: by.name, actorId: by.id, tenantId: ACME, action: "settings.changed", target: key, cat: "Security", space: "ws", ip: "198.51.100.7" });
}
/** A risk entered by the analyst (owned by Owen), mapped to GOV-1, submitted by the analyst and approved by Casey. */
async function approvedRisk(p: Awaited<ReturnType<typeof team>>, rl: number, ri: number, cat = "Technology", approve = true) {
  const id = body<{ id: string }>(await call("POST", "ws/risks", { title: "Legacy VPN", cat, ownerId: p.owen.id, l: 5, i: 5, rl, ri }, p.ana.cookie)).id;
  expect((await call("POST", `ws/risks/${id}/controls`, { controlId: "GOV-1" }, p.ana.cookie)).status).toBeLessThan(300);
  if (approve) {
    expect((await call("POST", `ws/risks/${id}/submit`, {}, p.ana.cookie)).status).toBeLessThan(300);
    expect((await call("POST", `ws/risks/${id}/approve`, {}, p.casey.cookie)).status).toBeLessThan(300);
  }
  return id;
}
type RiskView = { id: string; status: string; acceptance?: Record<string, unknown>; pendingAcceptance?: { approvalId: string; second?: string } };
const riskOf = async (who: Who, id: string) => body<{ risks: RiskView[] }>(await call("GET", "ws/data/risk", {}, who.cookie)).risks.find((x) => x.id === id)!;
const WHY = "Compensating controls cover the exposure until the migration";
const accept = (who: Who, id: string) => call("POST", `ws/risks/${id}/accept`, { why: WHY }, who.cookie);
const second = (who: Who, id: string, decision = "approve") => call("POST", `ws/risks/${id}/second-approval/decision`, { decision, reason: "Compensating controls checked" }, who.cookie);

describe("the rules", () => {
  it("the settings are in the registry with the review's defaults", () => {
    const get = (k: string) => GOVERNANCE.find((x) => x.key === k)!;
    const row = (k: string) => [tierDefault(get(k), "standard"), tierDefault(get(k), "regulated"), tierLimit(get(k), "regulated")];
    expect(row("risk.acceptNeedsApproved")).toEqual(["required", "required", "required"]);
    expect(row("risk.analystMayAccept")).toEqual(["no", "no", "no"]);
    expect(row("risk.fourEyesFrom")).toEqual(["high", "medium", "medium"]);
    expect(row("risk.appetite.thirdParty").slice(0, 2)).toEqual([11, 11]);
    expect([needsSecond(5, "high"), needsSecond(12, "high"), needsSecond(6, "medium"), needsSecond(3, "low")]).toEqual([false, true, true, true]);
  });
});

describe("acceptance (item 8)", () => {
  it("needs an Approved review, and the analyst does not record it", async () => {
    const p = await team();
    const draft = await approvedRisk(p, 2, 2, "Technology", false);
    expect(err(await accept(p.jordan, draft))).toBe(RISK_ACCEPT_NOT_APPROVED);
    const id = await approvedRisk(p, 2, 2);
    expect(err(await accept(p.ana, id))).toBe(RISK_ANALYST_ACCEPT_BLOCK);
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: false }); // Low: no second person by default
    expect((await riskOf(p.jordan, id)).status).toBe("Accepted");
  });
  it("from the band set, a second person who did not own, edit, submit or record it approves; a rejection leaves it open", async () => {
    const p = await team();
    await setting(p.jordan, "risk.fourEyesFrom", "medium");
    const id = await approvedRisk(p, 2, 3); // residual 6, Medium
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true });
    expect((await riskOf(p.jordan, id)).pendingAcceptance).toMatchObject({ second: "second" });
    expect(err(await second(p.jordan, id))).toMatch(/Segregation of duties/); // recorded it
    expect(err(await second(p.owen, id))).toMatch(/Segregation of duties/); // owns it
    expect(err(await second(p.ana, id))).toMatch(/Segregation of duties/); // edited and submitted it
    expect(err(await accept(p.casey, id))).toBe("An acceptance is already awaiting a second approval.");
    expect((await second(p.taylor, id, "reject")).status).toBe(200);
    expect((await riskOf(p.jordan, id)).status).not.toBe("Accepted");
    expect(log("risk.acceptance.second_rejected")).toHaveLength(1);
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true });
    expect((await second(p.casey, id)).status).toBe(200);
    expect(await riskOf(p.jordan, id)).toMatchObject({ status: "Accepted", acceptance: { secondBy: "Casey Morgan", second: "second" } });
    expect(log("risk.accepted").at(-1)!.target).toMatch(/approved by Casey Morgan \(approval /);
  });
  it("gap G4: the acceptance authority per band names the duty the second person holds, as set when the acceptance was recorded", async () => {
    const p = await team();
    const get = (k: string) => GOVERNANCE.find((x) => x.key === k)!;
    expect([tierDefault(get("risk.authority.medium"), "standard"), tierDefault(get("risk.authority.high"), "standard"), tierDefault(get("risk.authority.high"), "regulated"), tierLimit(get("risk.authority.high"), "regulated")])
      .toEqual(["any", "any", "risk_committee", "risk_committee"]);
    await setting(p.jordan, "risk.fourEyesFrom", "medium"); await setting(p.jordan, "risk.authority.medium", "risk_manager");
    const id = await approvedRisk(p, 2, 3); // residual 6, Medium
    expect(err(await accept(p.jordan, id))).toMatch(/^Nobody could decide this acceptance.* a Company Admin or a Process Owner who holds the Risk Manager duty/); // nobody holds it yet
    const r = await call("POST", `team/members/${p.taylor.id}/duties`, { duty: "risk_manager", on: true, reason: "Second line for the risk programme" }, p.casey.cookie);
    expect(r.status).toBeLessThan(300); p.taylor.cookie = await signIn(p.taylor.email);
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true });
    expect(log("risk.acceptance.second_requested").at(-1)!.target).toMatch(/to be approved by a Risk Manager$/);
    expect(err(await second(p.casey, id))).toMatch(/approved by a Risk Manager/);
    expect((await second(p.casey, id, "reject")).status).toBe(200); // a rejection needs no duty
    // the setting in force when it was recorded decides: changed back to "any" afterwards, a waiting acceptance still needs a Risk Manager
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true });
    await setting(p.jordan, "risk.authority.medium", "any");
    expect(err(await second(p.casey, id))).toMatch(/approved by a Risk Manager/);
    expect((await second(p.taylor, id)).status).toBe(200);
    expect((await riskOf(p.jordan, id)).status).toBe("Accepted");
  });
  it("second approval by a Risk Manager: a Risk Analyst's own duty does not count, the setting says who gives it, and nobody qualifying is said when it is recorded", async () => {
    const p = await team(); const def = GOVERNANCE.find((x) => x.key === "risk.authority.medium")!; // Ana is a Risk Manager by role
    expect(def.help).toContain("a Company Admin or Process Owner (on the Regulated plan, a Process Owner or Compliance Lead) who also holds the Risk Manager duty");
    expect(def.help).toContain("A Risk Analyst holds the duty by role but does not give this approval");
    await setting(p.jordan, "risk.fourEyesFrom", "low"); await setting(p.jordan, "risk.authority.medium", "risk_manager");
    for (const [rl, ri] of [[1, 2], [2, 3]]) { // Low and Medium
      const id = await approvedRisk(p, rl, ri);
      expect(err(await accept(p.jordan, id))).toBe(riskNoDeciderText("a Company Admin or a Process Owner who holds the Risk Manager duty"));
      expect((await riskOf(p.jordan, id)).pendingAcceptance).toBeUndefined();
    }
    expect(log("risk.acceptance.second_requested")).toEqual([]);
    await call("POST", `team/members/${p.casey.id}/duties`, { duty: "risk_manager", on: true, reason: "Second line for the risk programme" }, p.jordan.cookie); p.casey.cookie = await signIn(p.casey.email);
    const id = await approvedRisk(p, 2, 3); expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true });
    expect(err(await second(p.ana, id))).toBeTruthy(); expect((await riskOf(p.jordan, id)).status).toBe("Open");
    expect((await second(p.casey, id)).status).toBe(200); expect((await riskOf(p.jordan, id)).status).toBe("Accepted");
  });
  it("a High residual goes to the Risk Committee: on the Regulated plan only its members decide", async () => {
    const p = await team();
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
    const id = await approvedRisk(p, 3, 4); // residual 12, High
    expect(err(await accept(p.taylor, id))).toBe(riskNoDeciderText("a Risk Committee member")); // the company has none yet
    // Casey asks for Jordan to be a Risk Committee member; a third admin approves
    const other = await member("morgan@acme.example", "admin", "Morgan Lee");
    const r = await call("POST", `team/members/${p.jordan.id}/duties`, { duty: "risk_committee", on: true, reason: "Named by the board resolution" }, p.casey.cookie);
    expect(r.status).toBe(202);
    expect((await call("POST", `team/approvals/${body<{ id: string }>(r).id}/approve`, { reason: "Board resolution checked" }, other.cookie)).status).toBe(200);
    p.jordan.cookie = await signIn(p.jordan.email);
    expect(body(await accept(p.taylor, id))).toMatchObject({ pending: true });
    expect((await riskOf(p.jordan, id)).pendingAcceptance).toMatchObject({ second: "committee" });
    expect(err(await second(p.casey, id))).toBe(NOT_ON_COMMITTEE_WHY);
    expect((await second(p.jordan, id)).status).toBe(200);
    expect(await riskOf(p.jordan, id)).toMatchObject({ status: "Accepted", acceptance: { second: "committee", secondBy: "Jordan Avery" } });
    expect(log("risk.accepted").at(-1)!.target).toMatch(/for the Risk Committee/);
  });
});

describe("appetite per category", () => {
  it("is sent with the register and used by the posture report", async () => {
    const p = await team();
    expect(body<{ appetite: Record<string, number> }>(await call("GET", "ws/data/risk", {}, p.jordan.cookie)).appetite).toMatchObject({ Technology: 11, "Third party": 11, AML: 11 });
    await call("POST", "ws/risks", { title: "Supplier outage", cat: "Third party", ownerId: p.owen.id, l: 3, i: 3, rl: 3, ri: 3 }, p.jordan.cookie); // current 9
    const report = async () => body<{ content: string }>(await call("POST", "ws/reports/generate", { name: "Executive security posture" }, p.jordan.cookie)).content;
    expect(await report()).toMatch(/1 open, 0 above the appetite of their category/);
    await setting(p.jordan, "risk.appetite.thirdParty", 8);
    expect(body<{ appetite: Record<string, number> }>(await call("GET", "ws/data/risk", {}, p.jordan.cookie)).appetite["Third party"]).toBe(8);
    expect(await report()).toMatch(/1 open, 1 above the appetite of their category/);
  });
});
