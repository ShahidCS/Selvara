import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/format", async (orig) => ({ ...(await orig<typeof import("@/lib/format")>()), downloadText: () => true })); // the demonstration's download, not a browser here
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type WsTxOptions } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { EXPORT_DATASETS, applyExportFilter, filterNames, type ExportFilter } from "@/lib/exportDatasets";
import { EXPORT_MAX_BYTES, EXPORT_MAX_ROWS, EXPORT_TOO_LARGE, STEP_UP_REQUIRED, exportTooManyBytesMsg, exportTooManyRowsMsg } from "@/lib/exportPolicy";
import { csvCell } from "@/lib/format";
import { EVIDENCE_TYPES, ISSUE_SEVERITIES, ISSUE_STATES } from "@/lib/rulesWs";
import { totpAt } from "@/lib/totp";
import { appStore } from "@/lib/store";
import { WS_AUDIT } from "@/lib/audit";
import { exportTable, resetExportDemo } from "@/services/exports";
import { acceptStored } from "./evidenceFixtures";

/* Paging phase 2b (owner decision 1 of phase 2): a table export reads every row of its view, never cut short.
   - The lists read a page at a time (issues, evidence, risks, the account inventory) are exported from one read-only snapshot with the same
     scope, tab, filters and search as the list (server/ws/query.ts queryAll): 12,000 rows come out whole; the file is the one the list's own
     rows gave for a list within the old limit.
   - More than 25,000 rows or a file over 4 MB is refused (400, EXPORT_TOO_LARGE, the reason) and the refusal audited (data.export.refused:
     counts and the filters' names, never a value); exactly 25,000 is a file.
   - The step-up, the export permission and the External Auditor's scope behave as before; a view the list would refuse is refused before a
     step-up is used. The demonstration build applies the same limits.
   Through `handle`, as /api runs it, against the in-memory stand-ins. Synthetic people and records only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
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
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name: person, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  return { jordan: await member("jordan@northwind.example", "admin", "Jordan Avery"), owen: await member("owen@northwind.example", "owner", "Owen Hart"),
    ana: await member("ana@northwind.example", "analyst", "Ana Silva"), mo: await member("morgan@auditfirm.example", "auditor", "Morgan Blake") };
}
const body = <T,>(r: Res) => r.body as T;
const text = (r: Res) => new TextDecoder().decode(r.bytes!);
const lines = (r: Res) => text(r).split("\r\n");
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
const exp = (dataset: string, who: Who, extra: Record<string, unknown> = {}) => call("POST", `ws/exports/${dataset}`, extra, who.cookie);
async function stepUp(who: Who, purpose: string) {
  const r = await call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: await code(who.email) }, who.cookie);
  expect(r.status).toBe(200); return body<{ token: string }>(r).token;
}
/** Puts a record straight into the company's store (as the server wrote it), created at `at`. */
const put = (kind: string, id: string, data: Record<string, unknown>, at: number) => ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data, version: 1, created: at });
/** Issues R-<from> to R-<to - 1>, created a millisecond apart (R-0 the oldest), each `title(i)`. */
function issues(to: number, from = 0, title = (i: number) => `Synthetic issue ${i}`) {
  const base = clock - 40 * DAY;
  for (let i = from; i < to; i++) put("issue", `R-${i}`, { id: `R-${i}`, title: title(i), sev: ISSUE_SEVERITIES[i % ISSUE_SEVERITIES.length], status: ISSUE_STATES[i % ISSUE_STATES.length],
    owner: "Ana Silva", ownerId: "", dueDate: day((i % 30) - 10), createdBy: "Jordan Avery", createdById: "", tasks: [], rootCause: "", corrective: "", linkedControls: [], linkedRisks: [] }, base + i);
}
/** A CSV line's first cell (every cell is quoted: lib/format.ts csvCell). */
const ID = (line: string) => line.split(",")[0].replace(/^"|"$/g, "");

describe("paging phase 2b: an export reads every row of its view", () => {
  it("12,000 issues export whole, newest first, from one read-only snapshot after the module's sweep; a file over 4 MB is refused and audited", async () => {
    const { owen } = await team();
    issues(12_000, 0, (i) => `Synthetic issue ${i} ${"about a quarterly access review of the payroll system and its privileged accounts ".repeat(2)}`.trim());
    const tx = vi.spyOn(ws, "tx");
    const r = await exp("issues", owen); expect(r.status).toBe(200);
    const all = lines(r); expect(all).toHaveLength(12_001); // the header and every row: past the store's old 5,000
    expect(all.slice(1).map(ID)).toEqual(Array.from({ length: 12_000 }, (_, k) => `R-${11_999 - k}`)); // each once, as the list shows them (newest first)
    expect(r.bytes!.length).toBeLessThanOrEqual(EXPORT_MAX_BYTES);
    // the rows came from one read-only unit of work (repeatable read, read only), after the sweep's own unit of work
    const modes = tx.mock.calls.map((c) => (c[3] as WsTxOptions | undefined)?.readOnly === true);
    expect(modes.filter(Boolean)).toHaveLength(1); expect(modes.indexOf(true)).toBeGreaterThan(0); expect(modes[modes.indexOf(true) - 1]).toBe(false);
    tx.mockRestore();
    expect(logged("data.exported").at(-1)).toMatchObject({ actorId: owen.id, cat: "Data", target: expect.stringMatching(/^Issues: 12000 of 12000 rows, CSV; filters: none; file [A-Za-z0-9-]+\.csv$/) });
    // the same rows as JSON make a file over 4 MB: refused with the reason, audited, no file; the CSV above was not
    const j = await exp("issues", owen, { format: "json" }); expect(j.status).toBe(400); expect(j.bytes).toBeUndefined();
    const e = body<{ error: string; code: string }>(j); expect(e.code).toBe(EXPORT_TOO_LARGE);
    const refused = logged("data.export.refused"); expect(refused).toHaveLength(1);
    const bytes = Number(/^Issues: 12000 rows, (\d+) bytes, more than 4194304 bytes, JSON; filters: none; no file made$/.exec(refused[0].target)?.[1]);
    expect(bytes).toBeGreaterThan(EXPORT_MAX_BYTES); expect(e.error).toBe(exportTooManyBytesMsg(bytes));
    expect(e.error).toMatch(/^This export would be \d+\.\d MB, more than the 4 MB one file can hold, so no file was made\. Narrow it with the table's tabs, filters or search, then export again\.$/);
    expect(refused[0]).toMatchObject({ actorId: owen.id, cat: "Data", tenantId: ACME });
    // narrowed, it is a file again
    const high = await exp("issues", owen, { format: "json", filter: { filters: { sev: "High" } } }); expect(high.status).toBe(200);
    expect((JSON.parse(text(high)) as unknown[]).length).toBe(12_000 / ISSUE_SEVERITIES.length);
  }, 120_000);

  it("exactly 25,000 rows is a file; one more is refused with the count and audited (counts and filter names, never a value); a narrower view is a file", async () => {
    const { owen } = await team();
    issues(EXPORT_MAX_ROWS);
    const at = await exp("issues", owen); expect(at.status).toBe(200); expect(lines(at)).toHaveLength(EXPORT_MAX_ROWS + 1);
    expect(logged("data.export.refused")).toEqual([]);
    issues(EXPORT_MAX_ROWS + 1, EXPORT_MAX_ROWS);
    const exported = logged("data.exported").length;
    const over = await exp("issues", owen); expect(over.status).toBe(400); expect(over.bytes).toBeUndefined();
    expect(body(over)).toEqual({ error: exportTooManyRowsMsg(EXPORT_MAX_ROWS + 1), code: EXPORT_TOO_LARGE });
    expect(exportTooManyRowsMsg(EXPORT_MAX_ROWS + 1)).toBe("This export would hold 25,001 rows, more than the 25,000 one file can hold, so no file was made. Narrow it with the table's tabs, filters or search, then export again.");
    expect(logged("data.export.refused")).toEqual([expect.objectContaining({ actorId: owen.id, cat: "Data", tenantId: ACME, target: "Issues: 25001 of 25001 rows match, more than 25000 rows, CSV; filters: none; no file made" })]);
    // a filter that still matches every row: refused too; the entry names the filter, never its value
    const all = await exp("issues", owen, { filter: { filters: { owner: "Ana Silva" } } }); expect(all.status).toBe(400);
    expect(logged("data.export.refused").at(-1)!.target).toBe("Issues: 25001 of 25001 rows match, more than 25000 rows, CSV; filters: owner; no file made");
    expect(JSON.stringify(logged("data.export.refused"))).not.toContain("Ana Silva");
    expect(logged("data.exported")).toHaveLength(exported); // no file was made
    // a tab: a file with exactly that tab's rows
    const open = await exp("issues", owen, { filter: { tab: ISSUE_STATES[0] } }); expect(open.status).toBe(200);
    const want = Array.from({ length: EXPORT_MAX_ROWS + 1 }, (_, i) => i).filter((i) => i % ISSUE_STATES.length === 0).reverse().map((i) => `R-${i}`);
    expect(lines(open).slice(1).map(ID)).toEqual(want);
  }, 120_000);

  it("the file is the one the list's own rows gave (the four lists, with tabs, filters and search), and a filter never widens the scope", async () => {
    const t = await team();
    // about 120 of each, with the odd values a long-lived company has
    for (let i = 0; i < 120; i++) {
      const at = clock - 20 * DAY + Math.floor(i / 3) * 1000; const o = [t.jordan, t.ana, { id: "", name: "Former Member" }][i % 3];
      put("issue", `R-${i}`, { id: `R-${i}`, title: `${["Access", "Payroll", "Vendor", "Backup"][i % 4]} review ${i}`, sev: [...ISSUE_SEVERITIES, "Informational"][i % 5], status: [...ISSUE_STATES, "Reopened"][i % 5],
        owner: o.name, ownerId: o.id, ...(i % 7 ? { dueDate: day((i % 20) - 8) } : {}), createdBy: t.jordan.name, createdById: t.jordan.id, tasks: [], linkedControls: i % 2 ? ["CTL-1"] : [], linkedRisks: [] }, at);
      put("evidence", `EV-${i}`, { id: `EV-${i}`, name: `${["Access", "Firewall", "Backup"][i % 3]} export ${i}`, type: [...EVIDENCE_TYPES, null][i % (EVIDENCE_TYPES.length + 1)], updated: day(-(i % 9)), by: o.name, byId: o.id,
        note: "", ver: 1 + (i % 3), history: [], review: [{ status: "Accepted", by: t.jordan.name, byId: t.jordan.id }, { status: "Rejected", by: t.jordan.name, byId: t.jordan.id }, {}][i % 3], controls: [], attachments: [] }, at);
      const l = 1 + (i % 5), im = 1 + ((i * 3) % 5), rl = 1 + ((i * 2) % 5), ri = 1 + ((i * 7) % 5);
      put("risk", `RK-${i}`, { id: `RK-${i}`, title: `${["Firewall", "Vendor", "MFA"][i % 3]} risk ${i}`, ...(i % 4 ? { desc: "Synthetic description" } : {}), cat: ["Cyber", "Operational", "Compliance"][i % 3],
        team: ["Security", "Legal"][i % 2], jur: ["Global", "EU", "UK"][i % 3], register: "Information Security", owner: o.name, ownerId: o.id, l, i: im, rl, ri, ...(i % 5 ? { cl: Math.max(rl, l - 1), ci: Math.max(ri, im - 1) } : {}),
        status: ["Open", "In review", "Accepted", "Closed"][i % 4], treat: "Mitigate", review: "Approved", linked: [], identified: day(-40), reviewed: day(-10), history: [], actions: [] }, at);
      put("grant", `G-${i}`, { id: `G-${i}`, userId: i % 4 ? o.id : null, user: i % 4 ? o.name : "Build bot", system: ["Payroll", "VPN", "HR System"][i % 3], level: ["Read", "Write", "Admin"][i % 3],
        status: ["Active", "Revoked"][i % 2], granted: day(-50 + (i % 30)) }, at);
    }
    /** The file as phase 3c-1c built it: the list route's rows for this person, the table's filter applied in memory, the dataset's columns. */
    async function before(dataset: string, who: Who, f: ExportFilter): Promise<string> {
      const ds = EXPORT_DATASETS[dataset]; const r = await call("GET", ds.list!, {}, who.cookie); expect(r.status).toBe(200);
      const rows = applyExportFilter(ds, ds.rows(r.body), f, { mine: (x) => x.ownerId === who.id });
      return [ds.columns.map((c) => csvCell(c.header)).join(","), ...rows.map((x) => ds.columns.map((c) => csvCell(c.value(x) ?? "")).join(","))].join("\r\n");
    }
    const views: Record<string, ExportFilter[]> = {
      issues: [{}, { tab: "Open" }, { tab: "All" }, { filters: { sev: "High" } }, { filters: { owner: "Former Member", due: "Overdue" } }, { filters: { due: "Due this week" } }, { filters: { due: "Later", sev: "All" } }],
      evidence: [{}, { tab: "Pending review" }, { tab: "Accepted", q: "access" }, { filters: { type: EVIDENCE_TYPES[0] } }, { q: "ev-1" }, { q: "BACKUP export", filters: { by: "Ana Silva" } }],
      risks: [{}, { filters: { rating: "High" } }, { filters: { status: "Open", cat: "Cyber" } }, { filters: { mine: "yes" } }, { filters: { cell: "cur:2:2" } }, { filters: { cell: "inh:3:4" } }, { q: "firewall risk" }, { filters: { jur: "EU", team: "Legal" }, q: "rk-1" }],
      access: [{}, { filters: { system: "VPN" } }, { filters: { status: "Revoked" }, q: "build" }, { q: "hr system admin" }],
    };
    let rows = 0;
    for (const [dataset, list] of Object.entries(views)) for (const f of list) {
      const extra = { filter: f, ...(dataset === "access" ? { stepUp: await stepUp(t.jordan, "export:access") } : {}) }; // the account inventory needs a step-up by default
      const r = await exp(dataset, t.jordan, extra); expect(r.status, `${dataset} ${JSON.stringify(f)}: ${JSON.stringify(r.body ?? "")}`).toBe(200);
      const want = await before(dataset, t.jordan, f); expect(text(r), `${dataset} ${JSON.stringify(f)}`).toBe(want); rows += want.split("\r\n").length - 1;
    }
    expect(rows, "the views are not empty").toBeGreaterThan(600);
    // the export permission is unchanged: an analyst may not export by default, whatever list their role opens
    for (const ds of ["issues", "risks"]) expect((await exp(ds, t.ana)).status, ds).toBe(403);
  }, 120_000);

  it("an External Auditor's export holds only the evidence shared with their live engagement, whatever the filter", async () => {
    const t = await team();
    for (let i = 0; i < 30; i++) put("evidence", `EV-${i}`, { id: `EV-${i}`, name: `Access export ${i}`, type: "PDF", updated: day(-1), by: t.ana.name, byId: t.ana.id, note: "", ver: 1, history: [], review: {}, controls: [], attachments: [] }, clock - DAY + i);
    expect((await exp("evidence", t.mo)).status).toBe(403); // no live engagement yet (as before)
    const aud = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie)).id;
    acceptStored(d.ws, "EV-3", "EV-4", "EV-8", "EV-12"); // BP-013: only accepted evidence is shared
    for (const id of ["EV-3", "EV-4", "EV-8", "EV-12"]) expect((await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id, on: true }, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: t.mo.id, until: day(30) }, t.jordan.cookie)).status).toBe(200);
    const r = await exp("evidence", t.mo); expect(r.status).toBe(200);
    expect(lines(r).slice(1).map(ID).sort()).toEqual(["EV-12", "EV-3", "EV-4", "EV-8"]);
    expect(text(r)).not.toContain(t.ana.id);
    const q = await exp("evidence", t.mo, { filter: { q: "EV-1" } }); expect(lines(q).slice(1).map(ID)).toEqual(["EV-12"]); // a search stays inside what is shared
    expect(logged("data.exported").at(-1)).toMatchObject({ actorId: t.mo.id, target: expect.stringMatching(/^Evidence: 1 of 4 rows, CSV; filters: search “EV-1”; file /) });
    for (const ds of ["issues", "risks", "access"]) expect((await exp(ds, t.mo)).status, ds).toBe(403); // no other list (as before)
  });

  it("the step-up stays first for an export on its list; a view the list would refuse is refused before a step-up is used; a refusal after a step-up is a Security entry", async () => {
    const t = await team();
    for (let i = 0; i < 9_000; i++) put("grant", `G-${i}`, { id: `G-${i}`, userId: t.ana.id, user: t.ana.name, system: `Synthetic system ${i % 7} ${"with a very long descriptive name ".repeat(14)}`, level: "Read",
      status: i % 7 === 3 ? "Revoked" : "Active", granted: day(-3) }, clock - DAY + i);
    // no step-up: asked for one first (nothing counted, nothing audited as refused)
    const ask = await exp("access", t.jordan); expect(ask.status).toBe(403); expect(body<{ code: string }>(ask).code).toBe(STEP_UP_REQUIRED);
    expect(logged("data.export.refused")).toEqual([]);
    // a search the list would refuse (more than 8 words): refused before the step-up (no token asked for or used)
    const words = await exp("access", t.jordan, { filter: { q: "a b c d e f g h i" } }); expect(words.status).toBe(400); expect(body<{ error: string }>(words).error).toBe("Search for at most 8 words.");
    const bad = await exp("risks", t.jordan, { filter: { filters: { rating: "Severe" } } }); expect(bad.status).toBe(400); expect(body<{ error: string }>(bad).error).toBe("Unknown value for the rating filter.");
    // with the step-up: over 4 MB, refused and audited as Security (the step-up was confirmed), the token used once
    const token = await stepUp(t.jordan, "export:access");
    const big = await exp("access", t.jordan, { stepUp: token }); expect(big.status).toBe(400); expect(body<{ code: string }>(big).code).toBe(EXPORT_TOO_LARGE);
    expect(logged("data.export.refused")).toEqual([expect.objectContaining({ actorId: t.jordan.id, cat: "Security", target: expect.stringMatching(/^Account inventory: 9000 rows, \d+ bytes, more than 4194304 bytes, CSV; filters: none; step-up confirmed; no file made$/) })]);
    expect((await exp("access", t.jordan, { stepUp: token })).status).toBe(403); // used once
    // narrowed, with a new step-up: the file
    const one = await exp("access", t.jordan, { filter: { filters: { status: "Revoked" } }, stepUp: await stepUp(t.jordan, "export:access") });
    expect(one.status).toBe(200); expect(lines(one)).toHaveLength(1 + Math.ceil((9_000 - 3) / 7));
    expect(logged("data.exported").at(-1)).toMatchObject({ cat: "Security", target: expect.stringMatching(/^Account inventory: 1286 of 9000 rows, CSV; filters: status = Revoked; file .*; step-up confirmed$/) });
  }, 120_000);

  it("the filter's names for a refusal's entry: never a value", () => {
    expect(filterNames({})).toBe("none"); expect(filterNames({ tab: "All", q: "  ", filters: { sev: "All", owner: "" } })).toBe("none");
    expect(filterNames({ tab: "Open", q: "Jordan's payroll", filters: { sev: "High", owner: "Ana Silva" } })).toBe("tab, search, sev, owner");
  });
});

describe("paging phase 2b in the demonstration build: the same limits", () => {
  it("over 25,000 rows or 4 MB is refused with the reason and logged; exactly 25,000 is a file", async () => {
    resetExportDemo(); appStore.set({ role: "admin" });
    const row = (i: number, title = `Synthetic issue ${i}`) => ({ id: `R-${i}`, title, sev: "Low", owner: "Ana Silva", due: "Due 3d", status: "Open", linkedControls: [], linkedRisks: [] });
    const many = Array.from({ length: EXPORT_MAX_ROWS + 1 }, (_, i) => row(i));
    await expect(exportTable("issues", {}, many, async () => null)).rejects.toMatchObject({ status: 400, code: EXPORT_TOO_LARGE, message: exportTooManyRowsMsg(EXPORT_MAX_ROWS + 1) });
    const refused = () => WS_AUDIT.filter((e) => e.action === "data.export.refused");
    expect(refused().at(-1)).toMatchObject({ cat: "Data", target: "Issues: 25001 of 25001 rows match, more than 25000 rows, CSV; filters: none; no file made" });
    expect((await exportTable("issues", {}, many.slice(0, EXPORT_MAX_ROWS), async () => null))!.rows).toBe(EXPORT_MAX_ROWS);
    const wide = Array.from({ length: 2_000 }, (_, i) => row(i, `Synthetic issue ${i} ${"x".repeat(2_200)}`));
    await expect(exportTable("issues", { tab: "Open" }, wide, async () => null)).rejects.toMatchObject({ status: 400, code: EXPORT_TOO_LARGE, message: expect.stringMatching(/^This export would be 4\.\d MB, more than the 4 MB/) });
    expect(refused().at(-1)!.target).toMatch(/^Issues: 2000 rows, \d+ bytes, more than 4194304 bytes, CSV; filters: tab; no file made$/);
  }, 60_000);
});
