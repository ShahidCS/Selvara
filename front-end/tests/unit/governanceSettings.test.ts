import { riskRulesBefore4d } from "./riskRulesBefore4d";
import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { changeOf, effective, settingChangeBlock, settingDef, strictRank, tierLimit, withinLimit, type CompanyGovernance, type PlatformGovernance } from "@/lib/governance";
import { validateAcceptExpiry } from "@/lib/riskBoard";
import { testAuthenticator } from "./passkeyHelper";

/* Governance settings registry (DECISIONS.md "Role journeys review" 1, 6 to 8; migration 0035; SOD_MATRIX section 24). The rules, the company
   and platform routes, and the risk settings in force on the server. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(async () => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock };
  await riskRulesBefore4d(dir, ACME, clock); // phase 4d defaults set back for these older tests
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "super") dir.staff.set(id, "super"); else dir.addMember(ACME, id, role);
  return id;
}
async function member(email: string, role: string, name: string) {
  const id = await person(email, role, name);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return { id, cookie: cookieOf(v) };
}
async function superAdmin(email: string, name: string) {
  const id = await person(email, "super", name); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
  expect((await call("POST", "admin/elevation", { reason: "Setting a customer's governance tier", ticket: "OPS-35", minutes: 30, assertion: await key.assert(ch.challenge) }, cookie)).status).toBe(200);
  return { id, cookie };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
type Setting = { key: string; value: string | number; version: number; locked: string | null; limit: string | number; pending: { id: string } | null };
const gov = async (cookie: string) => body<{ tier: string; canEdit: boolean; isOwner: boolean; delegates: string[]; settings: Setting[] }>(await call("GET", "team/governance", {}, cookie));
const valueOf = async (cookie: string, key: string) => (await gov(cookie)).settings.find((s) => s.key === key)!.value;
const OWNER_ACCEPT = "risk.ownerMayAccept"; const MONTHS = "risk.maxAcceptanceMonths";
const LOOSEN = "Our risk committee agreed this in its December meeting";
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);

describe("governance rules", () => {
  const P: PlatformGovernance = { tier: "standard", locks: {} }; const R: PlatformGovernance = { tier: "regulated", locks: {} };
  const C = (values: CompanyGovernance["values"] = {}): CompanyGovernance => ({ values, delegates: [] });
  const owner = settingDef(OWNER_ACCEPT)!; const months = settingDef(MONTHS)!;
  it("ranks values strictest first and tells a tightening from a loosening", () => {
    expect([strictRank(owner, "never"), strictRank(owner, "alone"), strictRank(owner, "sometimes")]).toEqual([0, 2, -1]);
    expect([strictRank(months, 3), strictRank(months, 24), strictRank(months, 2), strictRank(months, 6.5)]).toEqual([0, 21, -1, -1]);
    expect([changeOf(owner, "alone", "never"), changeOf(months, 6, 12), changeOf(months, 6, 6)]).toEqual(["tighten", "loosen", "same"]);
  });
  it("the tier gives the default and, in Regulated, the least strict value allowed", () => {
    expect([tierLimit(owner, "standard"), tierLimit(owner, "regulated"), tierLimit(months, "standard")]).toEqual(["alone", "concurrence", 24]);
    expect([withinLimit(owner, "regulated", "alone"), withinLimit(owner, "regulated", "never"), withinLimit(months, "regulated", 18)]).toEqual([false, true, false]);
  });
  it("in force: the company's value within the limit, else the default; an unknown stored value reads as the strictest (deny by default)", () => {
    const at = { version: 1, by: "Test", byId: "u", at: 0 };
    expect(effective(owner, P, C())).toBe("concurrence");
    expect(effective(owner, P, C({ [OWNER_ACCEPT]: { v: "alone", ...at } }))).toBe("alone");
    expect(effective(owner, R, C({ [OWNER_ACCEPT]: { v: "alone", ...at } }))).toBe("concurrence"); // the tier changed since: the limit applies
    expect(effective(owner, P, C({ [OWNER_ACCEPT]: { v: "whenever", ...at } }))).toBe("never");
    expect(effective(months, P, C({ [MONTHS]: { v: 99, ...at } }))).toBe(3);
  });
  it("a change is refused when locked, invalid, beyond the tier, unchanged, already pending, or loosened without a reason", () => {
    const base = { def: owner, platform: P, from: "concurrence" as const, reason: "", pending: false };
    expect(settingChangeBlock({ ...base, platform: { tier: "standard", locks: { [OWNER_ACCEPT]: "Required by our regulator" } }, to: "never" })).toMatch(/locked this setting.*regulator/);
    expect(settingChangeBlock({ ...base, to: "maybe" })).toBe("Choose one of the listed options.");
    expect(settingChangeBlock({ ...base, platform: R, to: "alone" })).toMatch(/Regulated.*With second-line concurrence/);
    expect(settingChangeBlock({ ...base, to: "concurrence" })).toBe("That is already the value in force.");
    expect(settingChangeBlock({ ...base, to: "never", pending: true })).toMatch(/already awaiting approval/);
    expect(settingChangeBlock({ ...base, to: "alone", reason: "short" })).toMatch(/at least 15 characters/);
    expect(settingChangeBlock({ ...base, to: "never" })).toBeNull(); // tightening needs no reason
    expect(settingChangeBlock({ ...base, def: undefined, to: "x" })).toBe("Unknown setting.");
  });
  it("the longest acceptance follows the setting (12 months as before when none)", () => {
    const now = new Date(clock);
    expect(validateAcceptExpiry(day(200), now)).toBeNull();
    expect(validateAcceptExpiry(day(200), now, 6)).toMatch(/cannot exceed 6 months/);
  });
});

describe("governance settings on the server", () => {
  it("the Company Owner edits; another admin does so only once delegated; tightening applies at once, audited", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const owen = await member("owen@company.example", "owner", "Owen Hart");
    expect((await gov(jordan.cookie))).toMatchObject({ tier: "standard", canEdit: true, isOwner: true });
    expect((await gov(casey.cookie)).canEdit).toBe(false);
    expect((await call("GET", "team/governance", {}, owen.cookie)).status).toBe(403); // Team & Rules is for company admins
    expect((await call("POST", `team/governance/${MONTHS}`, { value: 6 }, casey.cookie)).status).toBe(403);
    expect((await call("POST", "team/governance/delegates", { userId: casey.id, delegated: true }, casey.cookie)).status).toBe(403); // only the owner
    expect(error(await call("POST", "team/governance/delegates", { userId: owen.id, delegated: true }, jordan.cookie))).toMatch(/active Company Admin/);
    expect(body(await call("POST", "team/governance/delegates", { userId: casey.id, delegated: true }, jordan.cookie))).toEqual({ delegates: [casey.id] });
    expect(store.notices.filter((n) => n.userId === casey.id && /asked you to manage the governance settings/.test(n.text)).map((n) => n.link)).toEqual(["/ws/team/governance"]); // it opens the settings it names
    expect(log("governance.delegate.added").at(-1)!.target).toBe("Casey Morgan");
    expect(body(await call("POST", `team/governance/${MONTHS}`, { value: 6 }, casey.cookie))).toEqual({ pending: false, value: 6 });
    const s = (await gov(jordan.cookie)).settings.find((x) => x.key === MONTHS)!;
    expect([s.value, s.version]).toEqual([6, 1]);
    expect(log("governance.setting.changed").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actorId: casey.id, target: "Longest acceptance: 12 months → 6 months; tightened" }));
    expect(body(await call("POST", "team/governance/delegates", { userId: casey.id, delegated: false }, jordan.cookie))).toEqual({ delegates: [] });
    expect((await call("POST", `team/governance/${MONTHS}`, { value: 3 }, casey.cookie)).status).toBe(403);
    expect((await call("POST", "team/governance/risk.unknown", { value: 3 }, jordan.cookie)).status).toBe(404);
  });

  it("loosening waits for a second company admin, never the requester, and is never decided by Selvara staff", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    expect(error(await call("POST", `team/governance/${OWNER_ACCEPT}`, { value: "alone", reason: LOOSEN }, jordan.cookie))).toMatch(/never decided by Selvara staff/);
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    expect(error(await call("POST", `team/governance/${OWNER_ACCEPT}`, { value: "alone", reason: "too short" }, jordan.cookie))).toMatch(/at least 15 characters/);
    const req = await call("POST", `team/governance/${OWNER_ACCEPT}`, { value: "alone", reason: LOOSEN }, jordan.cookie);
    expect(req.status).toBe(202); const id = body<{ id: string }>(req).id;
    expect(await valueOf(jordan.cookie, OWNER_ACCEPT)).toBe("concurrence"); // nothing changes on request
    expect(store.notices.some((n) => n.userId === casey.id && /loosen a governance setting/.test(n.text))).toBe(true);
    expect(error(await call("POST", `team/governance/${OWNER_ACCEPT}`, { value: "alone", reason: LOOSEN }, jordan.cookie))).toMatch(/already awaiting approval/);
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Agreed by the risk committee" }, jordan.cookie)).status).toBe(403);
    expect(body(await call("POST", `team/approvals/${id}/approve`, { reason: "Agreed by the risk committee" }, casey.cookie))).toEqual({ status: "Approved" });
    expect(await valueOf(jordan.cookie, OWNER_ACCEPT)).toBe("alone");
    expect(log("governance.setting.changed").at(-1)!.target).toBe(`The risk's owner may record its acceptance: With second-line concurrence → Alone; reason: ${LOOSEN}; requested by Jordan Avery, approved by Casey Morgan`);
  });

  it("platform staff set the tier and lock a setting through a second super admin; the company cannot go past them", async () => {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    await member("casey@company.example", "admin", "Casey Morgan");
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    expect((await call("POST", "admin/companies/acme-eu/governance", { tier: "gold", reason: "Customer signed the regulated plan", ticket: "OPS-48" }, dana.cookie)).status).toBe(400);
    expect((await call("POST", "admin/companies/acme-eu/governance", { tier: "regulated", locks: { "risk.nope": "Regulator requires it" }, reason: "Customer signed the regulated plan", ticket: "OPS-48" }, dana.cookie)).status).toBe(400);
    expect(error(await call("POST", "admin/companies/acme-eu/governance", { tier: "regulated", locks: {}, reason: "Customer signed the regulated plan" }, dana.cookie))).toMatch(/ticket/);
    const req = await call("POST", "admin/companies/acme-eu/governance", { tier: "regulated", locks: { [MONTHS]: "Required by the customer's regulator" }, reason: "Customer signed the regulated plan", ticket: "OPS-48" }, dana.cookie);
    expect(req.status).toBe(202); const id = body<{ id: string }>(req).id;
    expect((await gov(jordan.cookie)).tier).toBe("standard"); // nothing changes on request
    // the approver reads which settings are locked and why, against what is in force
    const row = body<{ id: string; governance?: unknown }[]>(await call("GET", "admin/approvals", {}, ravi.cookie)).find((x) => x.id === id)!;
    expect(row.governance).toEqual({ from: "standard", to: "regulated", locks: [{ label: settingDef(MONTHS)!.label, area: settingDef(MONTHS)!.area, reason: "Required by the customer's regulator", isNew: true }], released: [] });
    expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the signed order form" }, dana.cookie)).status).toBe(403); // the requester
    expect(body(await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the signed order form" }, ravi.cookie))).toEqual({ status: "Approved" });
    const g = await gov(jordan.cookie);
    expect(g.tier).toBe("regulated"); expect(g.settings.find((x) => x.key === MONTHS)!.locked).toBe("Required by the customer's regulator");
    expect(log("governance.platform.changed").at(-1)).toEqual(expect.objectContaining({ tenantId: ACME, actor: "Platform" }));
    expect(log("platform.company.governance_set").at(-1)!.tenantId).toBeNull();
    expect(error(await call("POST", `team/governance/${MONTHS}`, { value: 6 }, jordan.cookie))).toMatch(/locked this setting/);
    expect(error(await call("POST", `team/governance/${OWNER_ACCEPT}`, { value: "alone", reason: LOOSEN }, jordan.cookie))).toMatch(/Regulated/);
    expect(body<{ tier: string; locks: Record<string, string> }>(await call("GET", "admin/companies/acme-eu/governance", {}, ravi.cookie))).toMatchObject({ tier: "regulated", locks: { [MONTHS]: "Required by the customer's regulator" } });
  });
});

describe("risk acceptance by the risk's owner follows the setting", () => {
  async function setup() {
    const jordan = await member("jordan@company.example", "admin", "Jordan Avery");
    const casey = await member("casey@company.example", "admin", "Casey Morgan");
    const owen = await member("owen@company.example", "owner", "Owen Hart");
    const ana = await member("ana@company.example", "analyst", "Ana Silva");
    // Jordan records the risk, owned by Owen, residual 6 (Medium)
    expect((await call("POST", "ws/risks", { title: "Shadow IT tools", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 3 }, jordan.cookie)).status).toBe(200);
    return { jordan, casey, owen, ana };
  }
  const risk = async (cookie: string) => body<{ risks: { id: string; status: string; acceptance?: Record<string, unknown>; pendingAcceptance?: { approvalId: string } }[] }>(await call("GET", "ws/data/risk", {}, cookie)).risks.find((r) => r.id === "RK-01")!;
  const set = async (cookie: string, key: string, value: unknown) => dir.setGovernance(ACME, "x", { values: { ...(await dir.governanceOf(ACME)).company.values, [key]: { v: value as string, version: 1, by: "Test", byId: "x", at: clock } }, delegates: [] }, clock, { at: clock, actor: "Test", tenantId: ACME, action: "governance.setting.changed", target: key, cat: "Access", space: "ws", ip: "test" }).then(() => cookie);

  it("with concurrence (the default): the owner records it, a second-line person who did not contribute concurs, then it applies", async () => {
    const { jordan, owen, ana } = await setup();
    expect(body(await call("POST", "ws/risks/RK-01/accept", { why: "Within appetite for this quarter", until: day(90) }, owen.cookie))).toMatchObject({ ok: true, pending: true });
    expect((await risk(owen.cookie)).status).not.toBe("Accepted");
    expect(error(await call("POST", "ws/risks/RK-01/concurrence/decision", { decision: "approve", reason: "Checked the compensating controls" }, owen.cookie))).toMatch(/Not permitted|Segregation/);
    expect(error(await call("POST", "ws/risks/RK-01/concurrence/decision", { decision: "approve", reason: "Checked the compensating controls" }, jordan.cookie))).toMatch(/Segregation of duties/); // edited it
    expect(body(await call("POST", "ws/risks/RK-01/concurrence/decision", { decision: "approve", reason: "Checked the compensating controls" }, ana.cookie))).toEqual({ ok: true });
    expect((await risk(owen.cookie))).toMatchObject({ status: "Accepted", acceptance: { by: "Owen Hart, Process Owner", ownerAccepted: "concurrence", concurredBy: "Ana Silva" } });
    expect(log("risk.accepted").at(-1)!.target).toMatch(/owner's acceptance, concurred by Ana Silva/);
  });

  it("never: refused as before; alone: the owner records it at once, unless they edited or submitted it; the longest acceptance applies", async () => {
    const { owen } = await setup();
    await set(owen.cookie, OWNER_ACCEPT, "never");
    expect(error(await call("POST", "ws/risks/RK-01/accept", { why: "Within appetite for this quarter" }, owen.cookie))).toMatch(/Segregation of duties: you own/);
    await set(owen.cookie, OWNER_ACCEPT, "alone");
    expect(body(await call("POST", "ws/risks/RK-01/accept", { why: "Within appetite for this quarter", until: day(90) }, owen.cookie))).toMatchObject({ ok: true, pending: false });
    expect((await risk(owen.cookie))).toMatchObject({ status: "Accepted", acceptance: { ownerAccepted: "alone" } });
  });

  it("the longest acceptance comes from the setting", async () => {
    const { casey } = await setup();
    await set(casey.cookie, MONTHS, 3);
    expect(error(await call("POST", "ws/risks/RK-01/accept", { why: "Within appetite for this quarter", until: day(120) }, casey.cookie))).toMatch(/cannot exceed 3 months/);
    expect(body(await call("POST", "ws/risks/RK-01/accept", { why: "Within appetite for this quarter" }, casey.cookie))).toMatchObject({ pending: false });
    expect((await risk(casey.cookie)).acceptance!.until).toBe(day(91));
  });
});
