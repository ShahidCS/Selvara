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
import { AUDITOR_READ_MODS } from "@/lib/duties";
import { totpAt } from "@/lib/totp";

/* What the Internal Auditor duty reads (docs/security/SOD_MATRIX.md section 25): the full records of the programme modules, the Overview without
   the figures that stand in for closed modules, and the company's audit log, read only. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
const body = <T,>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  return { id, name, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
type Who = Awaited<ReturnType<typeof member>>;
async function people() {
  return { jordan: await member("jordan@acme.example.test", "admin", "Jordan Avery"), casey: await member("casey@acme.example.test", "admin", "Casey Morgan"),
    owen: await member("owen@acme.example.test", "owner", "Owen Hart"), ana: await member("ana@acme.example.test", "analyst", "Ana Silva"), priya: await member("priya@acme.example.test", "employee", "Priya Nair") };
}
type People = Awaited<ReturnType<typeof people>>;
async function give(p: People, who: Who) {
  const r = await call("POST", `team/members/${who.id}/duties`, { duty: "internal_auditor", on: true, reason: "Named by the audit committee" }, p.jordan.cookie); expect(r.status).toBe(202);
  expect((await call("POST", `team/approvals/${body<{ id: string }>(r).id}/approve`, { reason: "Resolution checked" }, p.casey.cookie)).status).toBe(200);
}
const drop = async (p: People, who: Who) => expect((await call("POST", `team/members/${who.id}/duties`, { duty: "internal_auditor", on: false }, p.jordan.cookie)).status).toBe(200);
async function records(p: People) {
  const seed = async (path: string, b: Record<string, unknown>) => { const r = await call("POST", path, b, p.jordan.cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); };
  await seed("ws/frameworks", { short: "Internal", name: "Internal Baseline", version: "2026", kind: "Framework", region: "EU", lines: ["Encrypt data at rest"] });
  await seed("ws/controls/adopt", { ids: ["GOV-1"], ownerId: p.owen.id });
  await seed("ws/risks", { title: "Ransomware on file shares", ownerId: p.owen.id });
  await seed("ws/issues", { title: "Stale admin accounts", sev: "Medium", ownerId: p.owen.id });
  await seed("ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false });
  await seed("ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" });
}
const regulated = () => dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
/** The routes behind the 18 modules: Application Security reads the assets of its neighbours and has no data route of its own. */
const DATA_MODS = AUDITOR_READ_MODS.filter((m) => m !== "appsec");

describe("the registers an Internal Auditor reads", () => {
  it("answers every module's data route, and the Overview sends no stand-in figures for a module the duty opens", async () => {
    const p = await people(); await records(p); await give(p, p.priya); await give(p, p.ana);
    for (const who of [p.priya, p.ana]) {
      for (const m of DATA_MODS) { const r = await call("GET", `ws/data/${m}`, {}, who.cookie); expect(r.status, `${who.name}: ${m} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200); }
      expect(body(await call("GET", "ws/data/overview", {}, who.cookie))).toEqual({});
    }
    expect(body<{ risks: { title: string; owner: string }[] }>(await call("GET", "ws/data/risk", {}, p.priya.cookie)).risks[0]).toMatchObject({ title: "Ransomware on file shares", owner: "Owen Hart" });
    expect(body<{ audits: { name: string; findings: unknown[] }[] }>(await call("GET", "ws/data/audits", {}, p.ana.cookie)).audits[0]).toMatchObject({ name: "ISO 27001 surveillance", findings: [] });
  });
  it("without the duty the Overview still sends figures only: no titles, no owners, and an empty findings list on each audit", async () => {
    const p = await people(); await records(p); await give(p, p.priya); await drop(p, p.priya);
    const o = body<Record<string, Record<string, unknown>[]>>(await call("GET", "ws/data/overview", {}, p.priya.cookie));
    expect(Object.keys(o).sort()).toEqual(["audits", "controls", "frameworks", "issues", "risks", "vendors"]);
    expect(o.risks[0]).toMatchObject({ id: "#1", title: "", owner: "" }); expect(o.issues[0]).toMatchObject({ id: "#1", title: "", owner: "" });
    expect(o.audits[0]).toMatchObject({ id: "#1", name: "", auditor: "", findings: [] });
    expect(JSON.stringify(o)).not.toMatch(/Ransomware|Stale admin|Example Vendor|surveillance|Owen Hart/);
    const a = body<Record<string, unknown>>(await call("GET", "ws/data/overview", {}, p.ana.cookie)); expect(Object.keys(a).sort()).toEqual(["audits", "frameworks"]); // a Risk Analyst: what their role does not open
  });
});

describe("the Activity an Internal Auditor reads", () => {
  const RECORDS = [["control", "GOV-1"], ["risk", "R-"], ["issue", "ISS-"], ["vendor", "V-"], ["audit", "AUD-"], ["fw", "iso27001"]] as const;
  const idOf = (kind: string, start: string) => (d.ws as MemoryWsStore & { rows: Map<string, { kind: string; id: string }> }).rows.values().find((r) => r.kind === kind && (r.id.startsWith(start) || kind !== "control"))?.id ?? start;
  const act = async (who: Who, kind: string, id: string) => call("GET", `ws/activity/${kind}/${encodeURIComponent(id)}`, {}, who.cookie);
  it("of records in every module the duty opens, read only, for as long as the duty is in force", async () => {
    const p = await people(); await records(p);
    const list = RECORDS.map(([k, s]) => [k, k === "fw" ? s : idOf(k, s)] as const);
    for (const [k, id] of list) expect((await act(p.priya, k, id)).status, k).toBe(403);
    await give(p, p.priya); await give(p, p.ana);
    for (const who of [p.priya, p.ana]) for (const [k, id] of list) { const r = await act(who, k, id); expect(r.status, `${who.name}: ${k} ${error(r)}`).toBe(200); if (k !== "fw") expect(body<{ entries: { actor: string }[] }>(r).entries[0].actor).toBe("Jordan Avery"); }
    expect(JSON.stringify((await act(p.priya, "risk", list[1][1])).body)).not.toContain(p.owen.id); // names, never member ids
    await drop(p, p.priya); for (const [k, id] of list) expect((await act(p.priya, k, id)).status, k).toBe(403);
  });
  it("not of modules the duty does not open, nor of records their module does not show them", async () => {
    const p = await people(); await give(p, p.priya);
    const put = (kind: string, id: string, data: Record<string, unknown>) => d.ws.tx({ id: "", name: "System", role: "system", tenantId: ACME, ip: "" }, clock, (t) => t.insert(kind, id, data));
    for (const [k, id] of [["webhook", "WH-1"], ["integration", "INT-1"], ["agent", "AG-1"], ["delegation", "DLG-1"]]) { await put(k, id, { id }); expect((await act(p.priya, k, id)).status, k).toBe(403); }
    for (const [k, id, x] of [["access-review", "ARV-1", {}], ["vendor-request", "VR-1", {}], ["trust-request", "TR-1", {}], ["trust-resource", "TD-1", {}], ["grant", "GR-1", { userId: p.owen.id }], ["access-request", "AR-1", { userId: p.owen.id, requesterId: p.owen.id }],
      ["questionnaire", "Q-1", { authorId: p.owen.id, editors: [], assignees: [] }]] as const) { await put(k, id, { id, ...x }); expect((await act(p.priya, k, id)).status, k).toBe(404); expect((await act(p.jordan, k, id)).status, k).toBe(200); }
    await put("grant", "GR-2", { id: "GR-2", userId: p.priya.id }); expect((await act(p.priya, "grant", "GR-2")).status).toBe(200); // their own, as before
  });
  it("withholds why somebody was suspended from everyone but a company admin", async () => {
    const p = await people(); await give(p, p.priya); await records(p); const why = "Reported lost laptop pending investigation";
    await d.ws.tx({ id: p.jordan.id, name: p.jordan.name, role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.audit("member.suspended", `Ana Silva; reason: ${why}`, "Access", false, { record: { kind: "control", id: "GOV-1" } }));
    for (const [who, sees] of [[p.priya, false], [p.owen, false], [p.jordan, true]] as const) { const r = JSON.stringify((await act(who, "control", "GOV-1")).body); expect(r).toContain("Ana Silva"); expect(r.includes(why), who.name).toBe(sees); }
  });
});

describe("the audit log an Internal Auditor reads", () => {
  type Log = { entries: { action: string; target: string }[]; packages?: unknown; ropaApprovals?: unknown; ropa?: unknown };
  const WHY = "Reported lost laptop pending investigation";
  for (const tier of ["standard", "regulated"] as const) it(`reads the entries and nothing else on the ${tier} plan; suspension reasons are withheld`, async () => {
    const p = await people(); await give(p, p.priya); if (tier === "regulated") regulated();
    expect((await call("POST", `ws/members/${p.ana.id}/suspend`, { reason: WHY }, p.jordan.cookie)).status).toBeLessThan(300);
    const r = await call("GET", "ws/data/auditlog", {}, p.priya.cookie); expect(r.status, error(r)).toBe(200);
    const log = body<Log>(r); const row = log.entries.find((e) => e.action === "member.suspended")!;
    expect(row.target).toMatch(/Ana Silva/); expect(JSON.stringify(log)).not.toContain(WHY);
    for (const k of ["packages", "ropaApprovals", "ropa"] as const) expect(log).not.toHaveProperty(k);
    const admin = body<Log>(await call("GET", "ws/data/auditlog", {}, p.jordan.cookie)); // a company admin's answer is unchanged
    expect(admin.entries.find((e) => e.action === "member.suspended")!.target).toContain(WHY); expect(admin).toMatchObject({ packages: [], ropaApprovals: [], ropa: [] });
  });
  it("verifies, exports, packages and decides nothing, and opens no RoPA register", async () => {
    const p = await people(); await give(p, p.priya); await give(p, p.owen); const n = store.auditLog.length;
    for (const who of [p.priya, p.owen]) {
      for (const path of ["verify", "checkpoint", "exports", "packages"]) expect((await call("POST", `ws/auditlog/${path}`, { format: "csv" }, who.cookie)).status, path).toBe(403);
      expect((await call("GET", "ws/ropa", {}, who.cookie)).status).toBe(403);
      expect((await call("POST", "ws/ropa", { name: "Payroll" }, who.cookie)).status).toBe(403);
      expect((await call("POST", "ws/exports/ropa", {}, who.cookie)).status).toBe(403);
    }
    expect(store.auditLog.slice(n).filter((e) => /auditlog\.|data\.exported/.test(e.action))).toHaveLength(0);
  });
  it("is refused without the duty, after it is removed, while the member is suspended, and when the plan makes it ineffective", async () => {
    const p = await people(); const read = async (who: Who) => (await call("GET", "ws/data/auditlog", {}, who.cookie)).status;
    for (const who of [p.owen, p.ana, p.priya]) expect(await read(who)).toBe(403);
    await give(p, p.priya); expect(await read(p.priya)).toBe(200);
    await drop(p, p.priya); expect(await read(p.priya)).toBe(403);
    await give(p, p.owen); await give(p, p.ana); expect(await read(p.owen)).toBe(200); expect(await read(p.ana)).toBe(200);
    expect((await call("POST", `ws/members/${p.ana.id}/suspend`, { reason: WHY }, p.jordan.cookie)).status).toBeLessThan(300);
    expect(await read(p.ana)).toBeGreaterThanOrEqual(401);
    // Regulated: a duty held beside Compliance Lead is not in force (a stored toxic combination)
    const m = dir.memberships.find((x) => x.userId === p.owen.id)! as unknown as { duties: string[] }; m.duties = ["compliance_lead", "internal_auditor"];
    regulated(); expect(await read(p.owen)).toBe(403);
  });
});
