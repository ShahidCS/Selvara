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
import { dutyGivenText } from "@/lib/memberNotices";
import { dutiesOf, dutyChangeBlock, presetDuties, toxicWith } from "@/lib/duties";

/* Duties: the split role model (DECISIONS.md "Role journeys review" item 2; migration 0037; SOD_MATRIX section 25). The rules, and the Team
   routes that list and change them. Synthetic people and companies only. */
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
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
type MD = { id: string; name: string; role: string; preset: string[]; extra: string[]; effective: string[]; inactive: { duty: string; why: string }[]; pending: { id: string } | null };
const list = async (cookie: string) => body<{ tier: string; members: MD[] }>(await call("GET", "team/duties", {}, cookie));
const of = async (cookie: string, id: string) => (await list(cookie)).members.find((m) => m.id === id)!;
const regulated = () => dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });

describe("duty rules", () => {
  it("presets by role and tier: the Regulated admin is Workspace Admin only", () => {
    expect(presetDuties("admin", "standard")).toEqual(["workspace_admin", "compliance_lead"]);
    expect(presetDuties("admin", "regulated")).toEqual(["workspace_admin"]);
    expect(presetDuties("owner", "regulated")).toEqual(["control_owner", "policy_owner", "risk_owner", "access_approver"]);
    expect(presetDuties("analyst", "standard")).toEqual(["risk_manager", "control_tester"]);
    expect(presetDuties("auditor", "standard")).toEqual([]);
  });
  it("toxic combinations, and a stored one is not in force on the Regulated tier (deny by default)", () => {
    expect(toxicWith(["workspace_admin"], "compliance_lead")).toMatch(/cannot be held by one person/);
    expect(toxicWith(["control_owner"], "control_tester")).toMatch(/owns controls would also test them/);
    expect(toxicWith(["risk_manager"], "privacy_officer")).toBeNull();
    const owner = dutiesOf("owner", ["control_tester", "risk_committee", "nonsense"], "regulated");
    expect(owner.effective).toContain("risk_committee"); expect(owner.effective).not.toContain("control_tester");
    expect(owner.inactive).toEqual([{ duty: "control_tester", why: expect.stringMatching(/Control Owner and Control Tester/) }]);
    expect(dutiesOf("owner", ["control_tester"], "standard").effective).toContain("control_tester"); // allowed on Standard
    expect(dutiesOf("vendor", ["risk_committee"], "standard").effective).toEqual([]);
  });
  it("who may change what", () => {
    const base = { self: false, role: "owner", on: true, stored: [] as string[], tier: "standard" as const, pending: false };
    expect(dutyChangeBlock({ ...base, self: true, duty: "risk_committee" })).toMatch(/your own duties/);
    expect(dutyChangeBlock({ ...base, duty: "workspace_admin" })).toMatch(/change the role instead/);
    expect(dutyChangeBlock({ ...base, duty: "risk_owner" })).toMatch(/already hold/);
    expect(dutyChangeBlock({ ...base, role: "auditor", duty: "privacy_officer" })).toMatch(/hold no duties/);
    expect(dutyChangeBlock({ ...base, tier: "regulated", duty: "control_tester" })).toMatch(/Regulated plan/);
    expect(dutyChangeBlock({ ...base, on: false, duty: "privacy_officer" })).toMatch(/do not hold/);
    expect(dutyChangeBlock({ ...base, duty: "privacy_officer" })).toBeNull();
  });
});

describe("Team › Duties", () => {
  it("lists every active member's duties, for admins only", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const owen = await member("owen@acme.example.test", "owner", "Owen Hart");
    const me = await of(jordan.cookie, jordan.id); expect(me.effective).toEqual(["workspace_admin", "compliance_lead"]);
    expect((await call("GET", "team/duties", {}, owen.cookie)).status).toBe(403);
  });
  it("adds a duty that decides nothing at once, removes it at once, and tells the member", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const owen = await member("owen@acme.example.test", "owner", "Owen Hart");
    expect(body(await call("POST", `team/members/${owen.id}/duties`, { duty: "control_tester", on: true }, jordan.cookie))).toEqual({ pending: false });
    expect((await of(jordan.cookie, owen.id)).effective).toContain("control_tester");
    expect(log("member.duty.granted")).toHaveLength(1);
    expect(store.notices.some((n) => n.userId === owen.id && /Control Tester/.test(n.text))).toBe(true);
    expect(body(await call("POST", `team/members/${owen.id}/duties`, { duty: "control_tester", on: false }, jordan.cookie))).toEqual({ pending: false });
    expect((await of(jordan.cookie, owen.id)).extra).toEqual([]); expect(log("member.duty.removed")).toHaveLength(1);
  });
  it("Privacy Officer waits for a second admin, because they decide personal data breaches; taking it away does not (owner decision O6 of 2027-01-01)", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan"); const sam = await member("sam@acme.example.test", "employee", "Sam Lee");
    expect(error(await call("POST", `team/members/${sam.id}/duties`, { duty: "privacy_officer", on: true }, jordan.cookie))).toMatch(/at least 10 characters/);
    const asked = await call("POST", `team/members/${sam.id}/duties`, { duty: "privacy_officer", on: true, reason: "Our new Privacy Officer" }, jordan.cookie); expect(asked.status).toBe(202); const { id } = body<{ id: string }>(asked);
    expect((await of(jordan.cookie, sam.id)).effective).not.toContain("privacy_officer");
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Named in the board minutes" }, jordan.cookie)).status).toBe(403);
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Named in the board minutes" }, casey.cookie)).status).toBe(200);
    expect((await of(jordan.cookie, sam.id)).effective).toContain("privacy_officer");
    expect(body(await call("POST", `team/members/${sam.id}/duties`, { duty: "privacy_officer", on: false }, jordan.cookie))).toEqual({ pending: false });
  });
  it("never your own duties", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery");
    expect((await call("POST", `team/members/${jordan.id}/duties`, { duty: "privacy_officer", on: true }, jordan.cookie)).status).toBe(403);
  });
  it("a privileged duty waits for a second admin, never the member or the requester; with none it is refused", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const owen = await member("owen@acme.example.test", "owner", "Owen Hart");
    expect(error(await call("POST", `team/members/${owen.id}/duties`, { duty: "risk_committee", on: true, reason: "Joins the risk committee" }, jordan.cookie))).toMatch(/never decided by Selvara staff/);
    const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
    expect((await call("POST", `team/members/${owen.id}/duties`, { duty: "risk_committee", on: true }, jordan.cookie)).status).toBe(400); // no reason
    const r = await call("POST", `team/members/${owen.id}/duties`, { duty: "risk_committee", on: true, reason: "Joins the risk committee" }, jordan.cookie);
    expect(r.status).toBe(202); const id = body<{ id: string }>(r).id;
    expect((await of(jordan.cookie, owen.id)).effective).not.toContain("risk_committee"); // not yet
    expect((await call("POST", `team/members/${owen.id}/duties`, { duty: "internal_auditor", on: true, reason: "Third line review" }, jordan.cookie)).status).toBe(409); // one open request
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Board minute confirms it" }, jordan.cookie)).status).toBe(403);
    expect(body(await call("POST", `team/approvals/${id}/approve`, { reason: "Board minute confirms it" }, casey.cookie))).toEqual({ status: "Approved" });
    expect((await of(jordan.cookie, owen.id)).effective).toContain("risk_committee");
    expect(log("member.duty.granted")[0].target).toMatch(/Owen Hart: Risk Committee member; requested by Jordan Avery, approved by Casey Morgan/);
    expect(store.notices.filter((n) => n.userId === owen.id && /duty/.test(n.text)).map((n) => [n.text, n.tenantId])).toEqual([[dutyGivenText("Acme Test Co", "risk_committee"), ACME]]); // told once it is in force, without a name or a reason
    expect(dutyGivenText("Acme Test Co", "risk_committee")).toBe("You were given the Risk Committee member duty in Acme Test Co.");
  });
  it("a member hears nothing of a duty that was asked for and rejected", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const owen = await member("owen@acme.example.test", "owner", "Owen Hart"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
    const id = body<{ id: string }>(await call("POST", `team/members/${owen.id}/duties`, { duty: "internal_auditor", on: true, reason: "Third line review" }, jordan.cookie)).id;
    expect(body(await call("POST", `team/approvals/${id}/reject`, { reason: "Another colleague does it" }, casey.cookie))).toEqual({ status: "Rejected" });
    expect(store.notices.filter((n) => n.userId === owen.id && /duty/i.test(n.text))).toEqual([]);
  });
  it("on the Regulated tier a toxic combination is refused, and is checked again when the request is approved", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
    const sam = await member("sam@acme.example.test", "analyst", "Sam Lee");
    regulated();
    expect((await of(jordan.cookie, jordan.id)).effective).toEqual(["workspace_admin"]);
    expect(error(await call("POST", `team/members/${casey.id}/duties`, { duty: "compliance_lead", on: true, reason: "Leads the programme" }, jordan.cookie))).toMatch(/Workspace Admin and Compliance Lead/);
    // asked on Standard, decided after the move to Regulated
    dir.govPlatform.set(ACME, { tier: "standard", locks: {} });
    const id = body<{ id: string }>(await call("POST", `team/members/${sam.id}/duties`, { duty: "risk_committee", on: true, reason: "Joins the committee" }, jordan.cookie)).id;
    regulated();
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Board minute confirms it" }, casey.cookie)).status).toBe(409);
    expect((await of(jordan.cookie, sam.id)).effective).not.toContain("risk_committee");
  });
  it("a member whose role can hold no duties loses their extras", async () => {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const owen = await member("sam@acme.example.test", "analyst", "Sam Lee");
    await call("POST", `team/members/${owen.id}/duties`, { duty: "access_approver", on: true }, jordan.cookie); expect((await of(jordan.cookie, owen.id)).extra).toEqual(["access_approver"]);
    const r = await call("POST", `team/members/${owen.id}/role`, { role: "auditor" }, jordan.cookie); expect(error(r)).toBe(""); expect(r.status).toBe(200);
    expect((await of(jordan.cookie, owen.id)).extra).toEqual([]);
  });
});

describe("slice 2b: decisions and reading by duty", () => {
  const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
  const BOARD_WHY = "Board accepted the residual exposure until the migration completes";
  /** jordan and casey admins, owen and taylor owners, ana analyst, priya member. */
  async function people() {
    const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
    const owen = await member("owen@acme.example.test", "owner", "Owen Hart"); const taylor = await member("taylor@acme.example.test", "owner", "Taylor Reed");
    const ana = await member("ana@acme.example.test", "analyst", "Ana Silva"); const priya = await member("priya@acme.example.test", "employee", "Priya Nair");
    return { jordan, casey, owen, taylor, ana, priya };
  }
  /** Adds a privileged duty: jordan asks, casey approves. */
  async function give(p: Awaited<ReturnType<typeof people>>, id: string, duty: string) {
    const r = await call("POST", `team/members/${id}/duties`, { duty, on: true, reason: "Named by the board resolution" }, p.jordan.cookie); expect(r.status).toBe(202);
    expect(body(await call("POST", `team/approvals/${body<{ id: string }>(r).id}/approve`, { reason: "Board resolution checked" }, p.casey.cookie))).toEqual({ status: "Approved" });
  }
  async function boardCase(p: Awaited<ReturnType<typeof people>>) {
    await call("POST", "ws/risks", { title: "Core banking outage", ownerId: p.owen.id, l: 5, i: 5, rl: 4, ri: 4 }, p.ana.cookie); // residual 16
    // phase 4d: on the Regulated plan the assessment is approved before it is accepted
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: p.owen.id }, p.jordan.cookie);
    expect((await call("POST", "ws/risks/RK-01/controls", { controlId: "GOV-1" }, p.ana.cookie)).status).toBeLessThan(300);
    expect((await call("POST", "ws/risks/RK-01/submit", {}, p.ana.cookie)).status).toBeLessThan(300);
    expect((await call("POST", "ws/risks/RK-01/approve", {}, p.casey.cookie)).status).toBeLessThan(300);
    const board = { ref: "BRD-2026-04", date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" };
    expect(body<{ pending: boolean }>(await call("POST", "ws/risks/RK-01/accept", { why: BOARD_WHY, until: day(90), board }, p.jordan.cookie)).pending).toBe(true);
  }
  const verify = (cookie: string) => call("POST", "ws/risks/RK-01/board-evidence/decision", { decision: "approve", reason: "Minutes and register checked" }, cookie);

  it("Standard: a Risk Committee member verifies Board evidence whatever their role; the others as before", async () => {
    const p = await people(); await give(p, p.priya.id, "risk_committee");
    await boardCase(p);
    expect((await call("GET", "ws/data/risk", {}, p.priya.cookie)).status).toBe(403); // a Member does not open Risk: the duty gives the decision, not the module
    expect((await verify(p.priya.cookie)).status).toBe(200);
  });
  it("Regulated: only a Risk Committee member verifies Board evidence; an admin is told why", async () => {
    const p = await people(); await give(p, p.taylor.id, "risk_committee"); regulated();
    await boardCase(p);
    expect(error(await verify(p.casey.cookie))).toMatch(/Regulated plan .* Risk Committee member/);
    expect((await verify(p.taylor.cookie)).status).toBe(200);
  });
  it("Regulated: a Workspace Admin decides no programme request; workspace requests stay theirs", async () => {
    const { deciderBase } = await import("@/lib/duties");
    expect(deciderBase("admin", ["workspace_admin"], "regulated", "issue.close", ["admin", "owner"])).toBe("not-eligible");
    expect(deciderBase("admin", ["workspace_admin"], "regulated", "api.key", ["admin"])).toBe("admin");
    // SSO: SCIM tokens and group mappings configure the workspace, so a Workspace Admin decides them on Regulated too
    for (const k of ["scim.token", "scim.mapping"]) expect(deciderBase("admin", ["workspace_admin"], "regulated", k, ["admin"])).toBe("admin");
    expect(deciderBase("owner", ["control_owner", "compliance_lead"], "regulated", "control.exception", ["admin"])).toBe("admin");
    expect(deciderBase("admin", ["workspace_admin", "compliance_lead"], "standard", "issue.close", ["admin"])).toBe("admin");
    expect(deciderBase("analyst", ["risk_manager"], "regulated", "risk.board-evidence", ["admin", "owner"])).toBe("not-on-committee");
  });
  it("an Internal Auditor reads programme modules their role does not open, and changes nothing there", async () => {
    const p = await people();
    expect((await call("GET", "ws/data/controls", {}, p.priya.cookie)).status).toBe(403);
    await give(p, p.priya.id, "internal_auditor");
    expect((await call("GET", "ws/data/controls", {}, p.priya.cookie)).status).toBe(200);
    expect(error(await call("POST", "ws/controls", { title: "New control" }, p.priya.cookie))).toMatch(/Internal Auditors read this module/);
    expect((await call("GET", "ws/data/billingws", {}, p.priya.cookie)).status).toBe(403); // not a programme module
  });
  it("the session lists the person's duties, and the screens open the Internal Auditor's read modules only in production", async () => {
    const p = await people();
    expect(body<{ duties: string[] }>(await call("GET", "auth/session", {}, p.priya.cookie)).duties).toEqual([]);
    await give(p, p.priya.id, "internal_auditor");
    expect(body<{ duties: string[] }>(await call("GET", "auth/session", {}, p.priya.cookie)).duties).toEqual(["internal_auditor"]);
    expect(body<{ duties: string[] }>(await call("GET", "auth/session", {}, p.owen.cookie)).duties).toEqual(["control_owner", "policy_owner", "risk_owner", "access_approver"]);
    const { modAllowed, setDutyMods } = await import("@/lib/rbac"); const { AUDITOR_READ_MODS } = await import("@/lib/duties");
    try {
      expect(modAllowed("employee", "ws", "controls", true)).toBe(false);
      setDutyMods(AUDITOR_READ_MODS);
      expect(modAllowed("employee", "ws", "controls", true)).toBe(true);
      expect(modAllowed("employee", "ws", "controls", false)).toBe(false); // the demonstration has no duties
      expect(modAllowed("employee", "ws", "team", true)).toBe(false);
    } finally { setDutyMods([]); }
  });
});
