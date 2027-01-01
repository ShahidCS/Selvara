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
import { exportFileName, STEP_UP_NO_FACTOR, STEP_UP_REQUIRED, exportRolesOf, canExportModule } from "@/lib/exportPolicy";
import { applyExportFilter, EXPORT_DATASETS, filterBlock } from "@/lib/exportDatasets";
import { csvCell } from "@/lib/format";
import { testAuthenticator } from "./passkeyHelper";
import { giveFile } from "./evidenceFixtures";

/* WS3 (phase 3a): the server-built export, the company's export permission (narrow at once, widen with a second company admin), the step-up
   for sensitive exports, and the bulk actions on selected rows. Through `handle`, as /api runs it, against the in-memory stand-ins. Synthetic
   people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("northwind", "Northwind Payments"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
interface Who { id: string; name: string; email: string; cookie: string }
async function member(email: string, role: string, person: string, company = ACME): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name: person, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const cam = await member("cam@globex.example", "admin", "Cam Ortiz", GLOBEX);
  return { jordan, casey, owen, ana, priya, mo, cam };
}
const body = <T,>(r: Res) => r.body as T;
const csv = (r: Res) => new TextDecoder().decode(r.bytes!);
const lines = (r: Res) => csv(r).split("\r\n");
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const exp = (dataset: string, who: Who, extra: Record<string, unknown> = {}) => call("POST", `ws/exports/${dataset}`, extra, who.cookie);
/** A step-up with the person's authenticator app (password and a fresh code), for one action. */
async function stepUp(who: Who, purpose: string) {
  const r = await call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: await code(who.email) }, who.cookie);
  expect(r.status).toBe(200); return body<{ token: string }>(r).token;
}

describe("the export (server-built, audited, permission per module)", () => {
  it("builds the file from the list the person sees, applies the table's filter, neutralises formulas and names the file safely", async () => {
    const { jordan, owen } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] }, jordan.cookie);
    const evil = body<{ id: string }>(await call("POST", "ws/controls", { title: "=HYPERLINK(\"https://evil.example\",\"x\")", domain: "Governance", ownerId: owen.id }, jordan.cookie)).id;
    for (const t of ["+SUM(A1)", "-2+3", "@cmd", "\tTabbed", "\rReturn"]) await call("POST", "ws/controls", { title: t, ownerId: owen.id }, jordan.cookie);
    const r = await exp("controls", jordan);
    expect(r.status).toBe(200);
    expect(r.headers!["content-type"]).toBe("text/csv; charset=utf-8");
    expect(r.headers!["content-disposition"]).toBe(`attachment; filename="northwind-controls-${new Date(clock).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}.csv"`);
    expect(r.headers!["x-content-type-options"]).toBe("nosniff"); expect(r.headers!["cache-control"]).toBe("private, no-store");
    const rows = lines(r);
    expect(rows[0]).toBe('"Control","Title","Domain","Mapped to","Owner","Status"');
    expect(rows).toHaveLength(1 + 2 + 6);
    const row = rows.find((x) => x.startsWith(`"${evil}"`))!;
    expect(row).toContain(`"'=HYPERLINK(""https://evil.example"",""x"")"`); // the leading apostrophe; quotes doubled
    for (const t of ["'+SUM(A1)", "'-2+3", "'@cmd"]) // (titles are trimmed on the way in: tab and CR are covered by the cell rule below)
    expect(csv(r)).toContain(`"${t}"`);
    // the table's own filter: one search word and the status tab; a filter key the dataset does not know is refused
    const f = await exp("controls", jordan, { filter: { q: "GOV-1", tab: "Needs evidence" } });
    expect(lines(f)).toHaveLength(2); expect(lines(f)[1]).toMatch(/^"GOV-1"/);
    expect((await exp("controls", jordan, { filter: { filters: { nope: "x" } } })).status).toBe(400);
    // every export is audited: who, which dataset, filters, row count, file name (the time is the entry's own, the server's)
    const e = logged("data.exported").at(-1)!;
    expect(e).toMatchObject({ actor: "Jordan Avery", actorId: jordan.id, tenantId: ACME, cat: "Data", at: clock });
    expect(e.target).toMatch(/^Controls: 1 of 8 rows, CSV; filters: tab Needs evidence; search “GOV-1”; file northwind-controls-\d{8}T\d{6}Z\.csv$/);
    expect(logged("data.exported")).toHaveLength(2); // the refused one is not
  });

  it("no permission is 403, a module the role does not open is 403, an unknown dataset 404; another company's rows never appear", async () => {
    const { jordan, ana, priya, owen, cam } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    const a = await exp("controls", ana); expect(a.status).toBe(403); expect(body<{ error: string }>(a).error).toMatch(/permission to export Controls/); // analyst: opens it, may not export
    expect((await exp("risks", priya)).status).toBe(403);   // an employee does not open the risk register
    expect((await exp("team-members", owen)).status).toBe(403); // the team module is company admins' only
    expect((await exp("nothing", jordan)).status).toBe(404);
    expect((await exp("controls", owen)).status).toBe(200); // the default: admin, owner, auditor
    const g = await exp("controls", cam); expect(g.status).toBe(200); expect(lines(g)).toHaveLength(1); // Globex has no controls; Northwind's never appear
    expect(logged("data.exported").map((x) => x.tenantId)).toEqual([ACME, GLOBEX]);
  });

  it("an external auditor exports only within a live engagement, and only what it shares", async () => {
    const { jordan, casey, mo } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] }, jordan.cookie);
    const ev1 = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Board minutes Q3", type: "Report" }, jordan.cookie)).id;
    await call("POST", "ws/evidence", { name: "Payroll extract (not shared)", type: "Report" }, jordan.cookie);
    const r0 = await exp("evidence", mo); expect(r0.status).toBe(403); expect(body<{ error: string }>(r0).error).toMatch(/live engagement/);
    const { id: aud } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie));
    await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie);
    giveFile(d.ws, ev1); expect((await call("POST", `ws/evidence/${ev1}/review`, { decision: "Accepted" }, casey.cookie)).status).toBe(200); // BP-013: only accepted evidence is shared
    await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id: ev1, on: true }, jordan.cookie);
    const r = await exp("evidence", mo); expect(r.status).toBe(200);
    expect(lines(r)).toHaveLength(2); expect(csv(r)).toContain("Board minutes Q3"); expect(csv(r)).not.toContain("Payroll");
    const c = await exp("controls", mo); expect(lines(c)).toHaveLength(1); // no control shared
  });

  it("a live engagement without a framework and with nothing shared yet lets its auditor export, with their own records only", async () => {
    const { jordan, mo } = await team(); await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    const { id: aud } = body<{ id: string }>(await call("POST", "ws/audits", { name: "Synthetic penetration test", fw: "-" }, jordan.cookie));
    await call("POST", "ws/audits", { name: "Another engagement", fw: "ISO 27001" }, jordan.cookie);
    const may = async () => body<{ datasets: Record<string, { allowed: boolean }> }>(await call("GET", "ws/exports/access", {}, mo.cookie)).datasets.audits.allowed;
    expect(await may()).toBe(false); expect((await exp("audits", mo)).status).toBe(403);
    await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie);
    expect(await may()).toBe(true); const r = await exp("audits", mo); expect(r.status).toBe(200); expect(lines(r)).toHaveLength(2); expect(csv(r)).not.toContain("Another engagement");
    for (const ds of ["controls", "evidence"]) { const x = await exp(ds, mo); expect(x.status).toBe(200); expect(lines(x)).toHaveLength(1); }
    await call("POST", `ws/audits/${aud}/auditor-access/revoke`, { reason: "The test was cancelled" }, jordan.cookie); expect(await may()).toBe(false); expect((await exp("audits", mo)).status).toBe(403);
  });

  it("the shared CSV cell and file name rules", () => {
    for (const [v, out] of [["=1+1", "\"'=1+1\""], ["+1", "\"'+1\""], ["-1", "\"'-1\""], ["@x", "\"'@x\""], ["\tx", "\"'\tx\""], ["\rx", "\"'\rx\""], ["a\"b", '"a""b"'], ["plain", '"plain"']]) expect(csvCell(v)).toBe(out);
    expect(exportFileName("Northwind Payments/../x", "team members", Date.UTC(2026, 11, 2, 10, 15, 0))).toBe("northwind-payments-x-team-members-20261202T101500Z.csv");
    expect(exportFileName("", "", 0)).toBe("company-export-19700101T000000Z.csv");
    expect(filterBlock(EXPORT_DATASETS.issues, { filters: { sev: "High" } })).toBeNull();
    expect(filterBlock(EXPORT_DATASETS.issues, JSON.parse('{ "filters": { "__proto__": "x" } }'))).toMatch(/Unknown filter/); expect(filterBlock(EXPORT_DATASETS.issues, { filters: { constructor: "x" } })).toMatch(/Unknown filter/);
    expect(filterBlock(EXPORT_DATASETS.issues, { q: "x" })).toMatch(/cannot be searched/);
    const rows = [{ id: "R-1", sev: "High", status: "Open", due: "Overdue 2d" }, { id: "R-2", sev: "Low", status: "Closed", due: "Due 30d" }];
    expect(applyExportFilter(EXPORT_DATASETS.issues, rows, { tab: "Open", filters: { due: "Overdue" } }, { mine: () => true }).map((x) => x.id)).toEqual(["R-1"]);
  });
});

describe("export permission (decision D8)", () => {
  it("narrowing applies at once and is audited; widening waits for a second company admin; the requester never approves", async () => {
    const { jordan, casey, owen } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    expect((await call("GET", "ws/export-settings", {}, owen.cookie)).status).toBe(403); // admins only
    const s = body<{ modules: { id: string; roles: string[] }[] }>(await call("GET", "ws/export-settings", {}, jordan.cookie));
    expect(s.modules.find((m) => m.id === "controls")!.roles).toEqual(["admin", "owner", "auditor"]);
    expect(s.modules.find((m) => m.id === "risk")!.roles).toEqual(["admin", "owner"]); // auditors never open the risk register
    // narrow: the owner loses it at once
    expect((await call("POST", "ws/export-settings", { module: "controls", roles: ["admin", "auditor"] }, owen.cookie)).status).toBe(403);
    expect((await call("POST", "ws/export-settings", { module: "controls", roles: ["admin", "auditor"] }, jordan.cookie)).status).toBe(200);
    expect(logged("export.permission.narrowed").at(-1)).toMatchObject({ actorId: jordan.id, recordKind: "export-settings", recordId: "controls", cat: "Security",
      changes: { roles: { from: ["admin", "owner", "auditor"], to: ["admin", "auditor"] } } });
    expect((await exp("controls", owen)).status).toBe(403);
    // the company admin always keeps it
    await call("POST", "ws/export-settings", { module: "controls", roles: [] }, jordan.cookie);
    expect((await exp("controls", jordan)).status).toBe(200);
    // widen: a request, not applied yet; a reason is needed; the requester cannot approve it
    expect((await call("POST", "ws/export-settings", { module: "controls", roles: ["admin", "owner"] }, jordan.cookie)).status).toBe(400); // no reason
    const w = await call("POST", "ws/export-settings", { module: "controls", roles: ["admin", "owner"], reason: "Owners prepare the board pack" }, jordan.cookie);
    expect(w.status).toBe(202); const id = body<{ pending: string }>(w).pending;
    expect((await exp("controls", owen)).status).toBe(403);
    expect((await call("POST", "ws/export-settings", { module: "controls", roles: ["admin", "owner"], reason: "Owners prepare the board pack" }, jordan.cookie)).status).toBe(400); // one at a time
    const self = await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Approving my own request" }, jordan.cookie);
    expect(self.status).toBe(403);
    expect((await exp("controls", owen)).status).toBe(403);
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Board pack needs it, agreed" }, owen.cookie)).status).toBe(403); // not an approver role
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Board pack needs it, agreed" }, casey.cookie)).status).toBe(200);
    expect(logged("export.permission.widened").at(-1)).toMatchObject({ actorId: casey.id, changes: { roles: { from: ["admin"], to: ["admin", "owner"] } } });
    expect((await exp("controls", owen)).status).toBe(200);
  });

  it("widening needs a second company admin to exist", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const r = await call("POST", "ws/export-settings", { module: "risk", roles: ["admin", "owner", "analyst"], reason: "Analysts maintain the register" }, jordan.cookie);
    expect(r.status).toBe(400); expect(body<{ error: string }>(r).error).toMatch(/No other company admin/);
    expect(exportRolesOf({ risk: ["admin", "owner", "vendor", "auditor"] }, "risk")).toEqual(["admin", "owner"]); // unknown or not-opening roles never stored
    expect(canExportModule({}, "admin2", "controls")).toBe(true); expect(canExportModule({}, "analyst", "controls")).toBe(false);
  });
});

describe("step-up for sensitive exports (decision D10)", () => {
  it("is required, used once, bound to the session and the action, and expires", async () => {
    const { jordan } = await team();
    const r0 = await exp("access", jordan); expect(r0.status).toBe(403); expect(body<{ code: string }>(r0).code).toBe(STEP_UP_REQUIRED);
    expect((await exp("team-members", jordan)).status).toBe(403);
    expect((await exp("ropa", jordan)).status).toBe(403);
    const tok = await stepUp(jordan, "export:access");
    expect(logged("auth.step_up.confirmed").at(-1)).toMatchObject({ actorId: jordan.id, cat: "Security" });
    const ok1 = await exp("access", jordan, { stepUp: tok }); expect(ok1.status).toBe(200);
    expect(logged("data.exported").at(-1)).toMatchObject({ cat: "Security" }); expect(logged("data.exported").at(-1)!.target).toMatch(/step-up confirmed/);
    const replay = await exp("access", jordan, { stepUp: tok }); expect(replay.status).toBe(403); expect(body<{ code: string }>(replay).code).toBe(STEP_UP_REQUIRED); // used once
    // bound to the action: a token for the people export does not open the access export (and is gone after the try)
    const forPeople = await stepUp(jordan, "export:people");
    expect((await exp("access", jordan, { stepUp: forPeople })).status).toBe(403);
    expect((await exp("people", jordan, { stepUp: forPeople })).status).toBe(403);
    // bound to the session: another session of the same person cannot use it
    const st = await call("POST", "auth/sign-in", { email: jordan.email, password: PW });
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(jordan.email) });
    const other = v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
    const t2 = await stepUp(jordan, "export:access");
    expect((await call("POST", "ws/exports/access", { stepUp: t2 }, other)).status).toBe(403);
    // expires after five minutes
    const t3 = await stepUp(jordan, "export:access"); clock += 5 * 60_000 + 1;
    expect((await exp("access", jordan, { stepUp: t3 })).status).toBe(403);
    // a wrong code, a reused code, a wrong password: refused and audited
    const c = await code(jordan.email);
    expect((await call("POST", "me/step-up", { purpose: "export:access", method: "totp", password: PW, code: c }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "me/step-up", { purpose: "export:access", method: "totp", password: PW, code: c }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "me/step-up", { purpose: "export:access", method: "totp", password: "wrong-password-1", code: await code(jordan.email) }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "me/step-up", { purpose: "../../etc", method: "totp", password: PW, code: "123456" }, jordan.cookie)).status).toBe(400);
    expect(logged("auth.step_up.refused").length).toBeGreaterThanOrEqual(2);
  });

  it("a passkey works too; someone with neither an app nor a passkey is told to add one", async () => {
    const { jordan } = await team();
    const key = await testAuthenticator("app.example.test", ORIGIN); const reg = key.register("x");
    await store.insertPasskey({ id: reg.id, userId: jordan.id, publicKey: reg.publicKey, signCount: 0, createdAt: clock, label: "Test key" });
    const o = body<{ challenge: string; passkey: boolean }>(await call("POST", "me/step-up/options", { purpose: "export:access" }, jordan.cookie));
    expect(o.passkey).toBe(true);
    // an assertion over another purpose's challenge is refused
    const wrong = await call("POST", "me/step-up", { purpose: "export:people", method: "passkey", assertion: await key.assert(o.challenge) }, jordan.cookie);
    expect(wrong.status).toBe(403);
    const o2 = body<{ challenge: string }>(await call("POST", "me/step-up/options", { purpose: "export:access" }, jordan.cookie));
    const r = await call("POST", "me/step-up", { purpose: "export:access", method: "passkey", assertion: await key.assert(o2.challenge) }, jordan.cookie);
    expect(r.status).toBe(200);
    expect((await exp("access", jordan, { stepUp: body<{ token: string }>(r).token })).status).toBe(200);
    // no factor
    await store.deletePasskey(reg.id); for (const f of await auth.listTotp(jordan.id)) await auth.removeTotp(jordan.id, f.id);
    const n = await call("POST", "me/step-up/options", { purpose: "export:access" }, jordan.cookie);
    expect(n.status).toBe(409); expect(body<{ code: string; error: string }>(n)).toMatchObject({ code: STEP_UP_NO_FACTOR, error: expect.stringMatching(/Your account/) });
  });

  it("the filter never widens what the list shows: an employee given the access export gets their own grants only", async () => {
    const { jordan, casey, priya, owen } = await team();
    await call("POST", "ws/access/grants", { userId: priya.id, system: "Jira", level: "Read", reason: "Found in the Jira admin console" }, jordan.cookie);
    await call("POST", "ws/access/grants", { userId: owen.id, system: "Jira", level: "Read", reason: "Found in the Jira admin console" }, jordan.cookie);
    const w = await call("POST", "ws/export-settings", { module: "access", roles: ["admin", "owner", "employee"], reason: "Staff check their own access" }, jordan.cookie);
    await call("POST", `ws/four-eyes/${body<{ pending: string }>(w).pending}/approve`, { reason: "Own access only, agreed" }, casey.cookie);
    const r = await exp("access", priya, { stepUp: await stepUp(priya, "export:access"), filter: { filters: { system: "Jira" } } });
    expect(r.status).toBe(200); expect(lines(r)).toHaveLength(2); expect(csv(r)).toContain("Priya Nair"); expect(csv(r)).not.toContain("Owen Hart");
    const all = await exp("access", jordan, { stepUp: await stepUp(jordan, "export:access") });
    expect(lines(all)).toHaveLength(3);
  });

  it("the audit log's own export and evidence package pass the same permission and step-up", async () => {
    const { jordan } = await team();
    const r0 = await call("POST", "ws/auditlog/exports", { format: "csv" }, jordan.cookie); expect(r0.status).toBe(403); expect(body<{ code: string }>(r0).code).toBe(STEP_UP_REQUIRED);
    const r = await call("POST", "ws/auditlog/exports", { format: "csv", stepUp: await stepUp(jordan, "export:auditlog") }, jordan.cookie); expect(r.status).toBe(200);
    expect((await call("POST", "ws/auditlog/packages", {}, jordan.cookie)).status).toBe(403);
    await call("POST", "ws/export-settings", { module: "auditlog", roles: ["admin"] }, jordan.cookie);
    expect((await call("POST", "ws/auditlog/packages", { stepUp: await stepUp(jordan, "export:auditlog") }, jordan.cookie)).status).toBe(200); // admins always keep it
  });
});

describe("bulk actions (decision D6)", () => {
  it("controls: assign owner runs the single route per record; partial failures and SoD are reported per record, each audited", async () => {
    const { jordan, owen, ana } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"], ownerId: ana.id }, jordan.cookie);
    const r = await call("POST", "ws/bulk/controls.owner", { ids: ["GOV-1", "IAM-1", "NOPE-9"], ownerId: owen.id }, jordan.cookie);
    expect(r.status).toBe(200);
    expect(body<{ done: number; failed: number; results: { id: string; ok: boolean; status: number }[] }>(r)).toMatchObject({ done: 2, failed: 1,
      results: [{ id: "GOV-1", ok: true }, { id: "IAM-1", ok: true }, { id: "NOPE-9", ok: false, status: 404 }] });
    expect(logged("control.owner.changed").map((x) => x.recordId)).toEqual(["GOV-1", "IAM-1"]);
    expect(logged("bulk.action.completed").at(-1)!.target).toBe("Controls: assign owner: 2 of 3 done; refused: NOPE-9");
    // SoD per record: nobody makes themselves the owner
    const self = body<{ results: { ok: boolean; error: string }[] }>(await call("POST", "ws/bulk/controls.owner", { ids: ["GOV-1"], ownerId: jordan.id }, jordan.cookie));
    expect(self.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/Segregation of duties/) });
    // deny by default: an analyst may not change owners; a role without the module is refused outright; unknown action 404
    expect(body<{ done: number }>(await call("POST", "ws/bulk/controls.owner", { ids: ["GOV-1"], ownerId: owen.id }, ana.cookie)).done).toBe(0);
    expect((await call("POST", "ws/bulk/risks.owner", { ids: ["R-1"], ownerId: owen.id }, (await member("pat@northwind.example", "employee", "Pat Lee")).cookie)).status).toBe(403);
    expect((await call("POST", "ws/bulk/controls.delete", { ids: ["GOV-1"] }, jordan.cookie)).status).toBe(404);
    expect((await call("POST", "ws/bulk/controls.owner", { ids: [], ownerId: owen.id }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/bulk/controls.owner", { ids: Array.from({ length: 101 }, (_, i) => `C-${i}`), ownerId: owen.id }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/bulk/controls.owner", { ids: ["../../x"], ownerId: owen.id }, jordan.cookie)).status).toBe(400);
  });

  it("risks and issues: assign owner, with the single route's own rules (a reason for risks, the owner's role)", async () => {
    const { jordan, owen, ana, mo } = await team();
    const r1 = body<{ id: string }>(await call("POST", "ws/risks", { title: "Vendor outage", ownerId: ana.id }, jordan.cookie)).id;
    const r2 = body<{ id: string }>(await call("POST", "ws/risks", { title: "Payroll fraud", ownerId: ana.id }, jordan.cookie)).id;
    expect(body<{ done: number }>(await call("POST", "ws/bulk/risks.owner", { ids: [r1, r2], ownerId: owen.id }, jordan.cookie)).done).toBe(0); // no reason
    const ok = body<{ done: number }>(await call("POST", "ws/bulk/risks.owner", { ids: [r1, r2], ownerId: owen.id, reason: "Owen leads vendor risk now" }, jordan.cookie));
    expect(ok.done).toBe(2); expect(logged("risk.owner.changed")).toHaveLength(2);
    const i1 = body<{ id: string }>(await call("POST", "ws/issues", { title: "Stale admin accounts", sev: "Medium", ownerId: ana.id }, jordan.cookie)).id;
    const i2 = body<{ id: string }>(await call("POST", "ws/issues", { title: "Missing backups", sev: "Low", ownerId: ana.id }, jordan.cookie)).id;
    const bad = body<{ results: { ok: boolean }[] }>(await call("POST", "ws/bulk/issues.owner", { ids: [i1], ownerId: mo.id }, jordan.cookie)); // an external auditor cannot work on issues
    expect(bad.results[0].ok).toBe(false);
    const res = body<{ done: number }>(await call("POST", "ws/bulk/issues.owner", { ids: [i1, i2], ownerId: owen.id }, jordan.cookie));
    expect(res.done).toBe(2); expect(logged("issue.owner.changed").map((x) => x.recordId)).toEqual([i1, i2]);
    expect(logged("issue.owner.changed")[0].changes).toEqual({ ownerId: { from: ana.id, to: owen.id } });
    expect(body<{ done: number }>(await call("POST", "ws/bulk/issues.owner", { ids: [i1], ownerId: ana.id }, ana.cookie)).done).toBe(0); // analysts do not change owners
  });

  it("evidence: assign reviewer, never a contributor (SoD); the reviewer is told; SoD applies again when they decide", async () => {
    const { jordan, owen, casey, priya } = await team();
    const e1 = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Board minutes Q3", type: "Report" }, jordan.cookie)).id;
    const e2 = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Access review Q3", type: "Report" }, owen.cookie)).id;
    const r = body<{ done: number; results: { id: string; ok: boolean; error?: string }[] }>(await call("POST", "ws/bulk/evidence.reviewer", { ids: [e1, e2], reviewerId: owen.id }, jordan.cookie));
    expect(r.done).toBe(1); expect(r.results[1]).toMatchObject({ id: e2, ok: false, error: expect.stringMatching(/Segregation of duties/) }); // Owen collected e2
    expect(logged("evidence.reviewer.assigned")[0]).toMatchObject({ recordId: e1, changes: { reviewerId: { from: null, to: owen.id } } });
    expect((await store.noticesOf(owen.id, 5)).some((n) => n.text.includes(e1))).toBe(true);
    expect(body<{ results: { ok: boolean }[] }>(await call("POST", "ws/bulk/evidence.reviewer", { ids: [e2], reviewerId: priya.id }, jordan.cookie)).results[0].ok).toBe(false); // not a reviewer role
    // the assigned reviewer decides with the same SoD as anyone: Owen now versions e1 (a contributor) and can no longer accept it
    await call("POST", `ws/evidence/${e1}/versions`, { note: "Added the signed page" }, owen.cookie);
    expect((await call("POST", `ws/evidence/${e1}/review`, { decision: "Accepted" }, owen.cookie)).status).toBe(403);
    giveFile(d.ws, e1);
    expect((await call("POST", `ws/evidence/${e1}/review`, { decision: "Accepted" }, casey.cookie)).status).toBe(200);
    expect(body<{ results: { ok: boolean; error: string }[] }>(await call("POST", "ws/bulk/evidence.reviewer", { ids: [e1], reviewerId: casey.id }, jordan.cookie)).results[0].error).toBe("Already accepted.");
  });

  it("access: start recertification creates one access review for the selected grants, reporting each grant", async () => {
    const { jordan, owen, priya, ana } = await team();
    await call("POST", "ws/access/grants", { userId: priya.id, system: "Jira", level: "Read", reason: "Found in the Jira admin console" }, jordan.cookie);
    await call("POST", "ws/access/grants", { userId: owen.id, system: "Jira", level: "Read", reason: "Found in the Jira admin console" }, jordan.cookie);
    const grants = body<{ grants: { id: string }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie)).grants.map((g) => g.id);
    expect((await call("POST", "ws/access/recertifications", { ids: grants }, priya.cookie)).status).toBe(403);
    expect((await call("POST", "ws/access/recertifications", { ids: grants }, ana.cookie)).status).toBe(403);
    const r = body<{ review: string; done: number; results: { id: string; ok: boolean; status: number }[] }>(await call("POST", "ws/access/recertifications", { ids: [grants[0], "G-999"] }, jordan.cookie));
    expect(r).toMatchObject({ done: 1, results: [{ id: grants[0], ok: true }, { id: "G-999", ok: false, status: 404 }] });
    expect(logged("access.recertification.started")).toHaveLength(1); expect(logged("access.recertification.started")[0]).toMatchObject({ recordKind: "grant", recordId: grants[0] });
    const again = body<{ done: number; results: { ok: boolean; status: number; error: string }[] }>(await call("POST", "ws/access/recertifications", { ids: grants }, owen.cookie));
    expect(again.done).toBe(1); expect(again.results[0]).toMatchObject({ ok: false, status: 409, error: expect.stringContaining(r.review) });
    const reviews = body<{ reviews: { id: string; scope: string; accounts: unknown[] }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie)).reviews;
    expect(reviews.map((v) => [v.scope, v.accounts.length])).toEqual([["Selected accounts", 1], ["Selected accounts", 1]]);
  });
});
