import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { guardBody } from "@/server/responseGuard";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { STEP_UP_REQUIRED, canExportModule } from "@/lib/exportPolicy";
import { EXPORT_DATASETS, STEP_UP_DEFAULT, frameworkRows, needsStepUp, stepUpInput, stepUpListOf, type ExportDataset } from "@/lib/exportDatasets";
import { csvCell } from "@/lib/format";

/* Phase 3c-1: the company's step-up setting (owner decision D1 of phase 3: stricter at once, relaxing with a second company admin, the server
   decides every export from it) and the exports of the tables that had none (group A: frameworks and their requirements, control tests, the
   cross-framework matrix, the AI inventory, questionnaires and the answer library, commitments, audit engagements). Through `handle`, as
   /api runs it, against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("northwind", "Northwind Payments");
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
  return { jordan, casey, owen, ana, priya, mo };
}
const body = <T,>(r: Res) => r.body as T;
const csv = (r: Res) => new TextDecoder().decode(r.bytes!);
const lines = (r: Res) => csv(r).split("\r\n");
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const exp = (dataset: string, who: Who, extra: Record<string, unknown> = {}) => call("POST", `ws/exports/${dataset}`, extra, who.cookie);
async function stepUp(who: Who, purpose: string) {
  const r = await call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: await code(who.email) }, who.cookie);
  expect(r.status).toBe(200); return body<{ token: string }>(r).token;
}
const setStepUp = (who: Who, datasets: string[], reason?: string) => call("POST", "ws/export-settings/step-up", { datasets, ...(reason ? { reason } : {}) }, who.cookie);
const settings = async (who: Who) => body<{ stepUp: { id: string; on: boolean; byDefault: boolean }[]; requests: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/export-settings", {}, who.cookie));
/** The file the list routes would give this person, built with the dataset's own columns: what the export must equal. */
async function expected(ds: ExportDataset, who: Who): Promise<string> {
  const bodies: unknown[] = [];
  for (const p of [ds.list!, ...(ds.also ?? [])]) { const r = await call("GET", p, {}, who.cookie); expect(r.status).toBe(200); bodies.push(r.body); }
  const rows = ds.rows(bodies[0], bodies.slice(1));
  return [ds.columns.map((c) => csvCell(c.header)).join(","), ...rows.map((x) => ds.columns.map((c) => csvCell(c.value(x))).join(","))].join("\r\n");
}
const GROUP_A = ["frameworks", "framework-requirements", "control-tests", "controls-matrix", "ai-systems", "questionnaires", "answers", "commitments", "audits"];

describe("the step-up setting (phase 3c-1, owner decision D1)", () => {
  it("defaults to today's sensitive list; a missing or malformed setting is the default; unknown exports always need one", () => {
    for (const id of ["access", "people", "team-members", "team-invitations", "ropa", "auditlog"]) expect(STEP_UP_DEFAULT).toContain(id);
    for (const id of GROUP_A) expect(STEP_UP_DEFAULT).not.toContain(id);
    expect(stepUpListOf(undefined)).toEqual([...STEP_UP_DEFAULT]); expect(stepUpListOf("x")).toEqual([...STEP_UP_DEFAULT]); expect(stepUpListOf([])).toEqual([...STEP_UP_DEFAULT]);
    expect(needsStepUp({ access: "no" }, "access")).toBe(true); // not a decision: the default stands
    expect(needsStepUp({ access: false }, "access")).toBe(false); expect(needsStepUp({ controls: true }, "controls")).toBe(true);
    expect(needsStepUp({}, "something-new")).toBe(true); expect(needsStepUp({ "something-new": false }, "something-new")).toBe(true);
    expect(stepUpInput(["controls", "nope"])).toEqual({ error: "Unknown export: nope." }); expect(stepUpInput("controls")).toHaveProperty("error");
    expect(stepUpInput(["controls", "access", "controls"])).toEqual({ list: ["controls", "access"] });
  });

  it("stricter applies at once and is audited; the server then asks for a step-up on that export", async () => {
    const { jordan, owen } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    const s0 = await settings(jordan);
    expect(s0.stepUp.find((x) => x.id === "controls")).toMatchObject({ on: false, byDefault: false }); expect(s0.stepUp.find((x) => x.id === "access")).toMatchObject({ on: true, byDefault: true });
    expect((await exp("controls", owen)).status).toBe(200);
    const r = await setStepUp(jordan, [...STEP_UP_DEFAULT, "controls"]);
    expect(r.status).toBe(200); expect(body<{ pending: string | null; stepUp: string[] }>(r)).toMatchObject({ pending: null, stepUp: expect.arrayContaining(["controls", "access"]) });
    expect(logged("export.stepup.tightened").at(-1)).toMatchObject({ actorId: jordan.id, tenantId: ACME, cat: "Security", recordKind: "export-settings", recordId: "step-up", at: clock,
      changes: { stepUp: { from: [...STEP_UP_DEFAULT], to: expect.arrayContaining(["controls"]) } } });
    const no = await exp("controls", owen); expect(no.status).toBe(403); expect(body<{ code: string }>(no).code).toBe(STEP_UP_REQUIRED);
    const ok = await exp("controls", owen, { stepUp: await stepUp(owen, "export:controls") }); expect(ok.status).toBe(200);
    expect(logged("data.exported").at(-1)).toMatchObject({ actorId: owen.id, cat: "Security", target: expect.stringMatching(/step-up confirmed$/) });
    // what the client is told (the button still shows; the server asks for the step-up)
    expect(body<{ datasets: Record<string, { allowed: boolean; sensitive: boolean }> }>(await call("GET", "ws/exports/access", {}, owen.cookie)).datasets.controls).toEqual({ allowed: true, sensitive: true });
  });

  it("relaxing needs a second company admin: a request the requester cannot approve; it applies only on approval, audited", async () => {
    const { jordan, casey, owen } = await team();
    await call("POST", "ws/access/grants", { userId: owen.id, system: "Jira", level: "Read", reason: "Found in the Jira admin console" }, jordan.cookie);
    const without = STEP_UP_DEFAULT.filter((x) => x !== "access");
    expect((await setStepUp(jordan, without)).status).toBe(400); // a reason is needed
    const r = await setStepUp(jordan, without, "Auditors download the inventory weekly");
    expect(r.status).toBe(202); const id = body<{ pending: string }>(r).pending;
    expect(logged("approval.export.stepup.relax.requested").at(-1)).toMatchObject({ actorId: jordan.id });
    expect((await settings(jordan)).requests.find((x) => x.id === id)).toMatchObject({ kind: "export.stepup.relax", status: "Pending" });
    // not applied yet
    expect(body<{ code: string }>(await exp("access", jordan)).code).toBe(STEP_UP_REQUIRED);
    expect((await setStepUp(jordan, without, "Auditors download the inventory weekly")).status).toBe(400); // one waiting request at a time
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Approving my own request" }, jordan.cookie)).status).toBe(403); // never the requester
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Weekly download, agreed" }, owen.cookie)).status).toBe(403); // not a company admin
    expect(body<{ code: string }>(await exp("access", jordan)).code).toBe(STEP_UP_REQUIRED);
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Weekly download, agreed" }, casey.cookie)).status).toBe(200);
    expect(logged("export.stepup.relaxed").at(-1)).toMatchObject({ actorId: casey.id, cat: "Security", recordId: "step-up",
      changes: { stepUp: { from: [...STEP_UP_DEFAULT], to: without } }, target: expect.stringMatching(/requested by Jordan Avery, approved by Casey Morgan/) });
    const ok = await exp("access", jordan); expect(ok.status).toBe(200); expect(lines(ok)).toHaveLength(2);
    expect(logged("data.exported").at(-1)).toMatchObject({ cat: "Data" }); expect(logged("data.exported").at(-1)!.target).not.toMatch(/step-up/);
    expect((await settings(jordan)).stepUp.find((x) => x.id === "access")).toMatchObject({ on: false, byDefault: true });
    // the audit log's own exports follow the setting too
    expect(body<{ code: string }>(await call("POST", "ws/auditlog/exports", { format: "csv" }, jordan.cookie)).code).toBe(STEP_UP_REQUIRED);
    const r2 = await setStepUp(casey, without.filter((x) => x !== "auditlog"), "The log export is signed already");
    await call("POST", `ws/four-eyes/${body<{ pending: string }>(r2).pending}/approve`, { reason: "Signed chain heads, agreed" }, jordan.cookie);
    expect((await call("POST", "ws/auditlog/exports", { format: "csv" }, jordan.cookie)).status).toBe(200);
  });

  it("a change that adds and takes off: the addition applies now, the removal waits; a rejected or withdrawn request changes nothing", async () => {
    const { jordan, casey } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    const want = [...STEP_UP_DEFAULT.filter((x) => x !== "people"), "controls"];
    const r = await setStepUp(jordan, want, "People exports go to HR weekly");
    expect(r.status).toBe(202); expect(body<{ stepUp: string[] }>(r).stepUp).toEqual(expect.arrayContaining(["controls", "people"]));
    expect(body<{ code: string }>(await exp("controls", jordan)).code).toBe(STEP_UP_REQUIRED);
    const id = body<{ pending: string }>(r).pending;
    expect((await call("POST", `ws/four-eyes/${id}/reject`, { reason: "Keep the step-up for people" }, casey.cookie)).status).toBe(200);
    expect(body<{ code: string }>(await exp("people", jordan)).code).toBe(STEP_UP_REQUIRED);
    const w = body<{ pending: string }>(await setStepUp(jordan, STEP_UP_DEFAULT.filter((x) => x !== "people").concat("controls"), "People exports go to HR weekly")).pending;
    expect((await call("POST", `ws/four-eyes/${w}/withdraw`, {}, jordan.cookie)).status).toBe(200);
    expect(stepUpListOf(Object.fromEntries((await settings(jordan)).stepUp.map((x) => [x.id, x.on])))).toContain("people");
  });

  it("deny by default: only company admins change it, unknown exports are refused, nothing changed is refused, relaxing needs a second admin", async () => {
    const solo = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const owen = await member("owen@northwind.example", "owner", "Owen Hart");
    expect((await setStepUp(owen, [...STEP_UP_DEFAULT, "controls"])).status).toBe(403);
    expect((await call("GET", "ws/export-settings", {}, owen.cookie)).status).toBe(403);
    const u = await setStepUp(solo, [...STEP_UP_DEFAULT, "nothing"]); expect(u.status).toBe(400); expect(body<{ error: string }>(u).error).toBe("Unknown export: nothing.");
    expect((await setStepUp(solo, [...STEP_UP_DEFAULT])).status).toBe(400); // nothing changed
    expect((await call("POST", "ws/export-settings/step-up", { datasets: "access" }, solo.cookie)).status).toBe(400);
    const n = await setStepUp(solo, [], "Nobody needs it any more"); expect(n.status).toBe(400); expect(body<{ error: string }>(n).error).toMatch(/No other company admin/);
    expect(logged("export.stepup.tightened")).toHaveLength(0); // the refused changes wrote nothing
    expect(stepUpListOf(Object.fromEntries((await settings(solo)).stepUp.map((x) => [x.id, x.on])))).toEqual([...STEP_UP_DEFAULT]);
  });
});

describe("group A exports (phase 3c-1): frameworks, requirements, tests, matrix, AI, questionnaires, answers, commitments, audits", () => {
  async function seed() {
    const t = await team(); const { jordan, owen } = t;
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"], ownerId: owen.id }, jordan.cookie);
    expect((await call("POST", "ws/tests", { name: "=cmd|' /C calc'!A0", control: "GOV-1" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/tests", { name: "MFA on admin accounts", control: "IAM-1" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/ai/systems", { name: "Support chatbot", ownerId: owen.id, model: "Model A", provider: "Vendor B" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/questionnaires", { name: "Customer DDQ", total: 10 }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/answer-library", { q: "Do you encrypt data at rest?", a: "+Yes, with AES-256" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/commitments", { name: "@SUM(1)", detail: "Notify within 48 hours" }, jordan.cookie)).status).toBe(200);
    const aud = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id;
    await call("POST", "ws/audits", { name: "SOC 2 readiness", fw: "SOC 2" }, jordan.cookie);
    return { ...t, aud };
  }

  it("each is the list the person sees, through the dataset's columns, audited, with unknown filters refused", async () => {
    const { jordan, owen } = await seed();
    for (const id of GROUP_A) {
      const ds = EXPORT_DATASETS[id];
      for (const who of id === "ai-systems" || id === "commitments" || id === "questionnaires" || id === "answers" || id.startsWith("framework") || id.startsWith("control") || id === "audits" ? [jordan, owen] : [jordan]) {
        const r = await exp(id, who); expect(r.status, `${id} as ${who.name}`).toBe(200);
        expect(csv(r), `${id} as ${who.name}`).toBe(await expected(ds, who));
        expect(r.headers!["content-disposition"]).toMatch(new RegExp(`^attachment; filename="northwind-${id}-\\d{8}T\\d{6}Z\\.csv"$`));
        expect(logged("data.exported").at(-1)).toMatchObject({ actorId: who.id, tenantId: ACME, cat: "Data", target: expect.stringMatching(new RegExp(`^${ds.label}: \\d+ of \\d+ rows, CSV; filters: none; file `)) });
      }
      expect((await exp(id, jordan, { filter: { filters: { nope: "x" } } })).status, id).toBe(400);
    }
    // a few shapes, spelled out
    expect(lines(await exp("control-tests", jordan))[0]).toBe('"Test","Name","Source","Supports controls","Cadence","Result recorded","Last evaluated","Result"');
    expect(csv(await exp("control-tests", jordan))).toContain(`"'=cmd|' /C calc'!A0"`); // neutralised
    expect(csv(await exp("answers", jordan))).toContain(`"'+Yes, with AES-256"`); expect(csv(await exp("commitments", jordan))).toContain(`"'@SUM(1)"`);
    const fw = await exp("frameworks", jordan, { filter: { q: "27001" } });
    expect(lines(fw)[0]).toBe('"Framework","Name","Full name","Type","Region","Publisher","Version","Requirements","Readiness","Status","Scope","Next audit"');
    expect(lines(fw).some((l) => l.startsWith('"iso27001"'))).toBe(true);
    const req = await exp("framework-requirements", jordan, { filter: { tab: "Not met", filters: { fw: "iso27001" } } });
    expect(lines(req).length).toBeGreaterThan(1); expect(lines(req).slice(1).every((l) => /^"[^"]*ISO[^"]*",/.test(l) && l.includes('"Not met"'))).toBe(true);
    const mx = await exp("controls-matrix", jordan, { filter: { filters: { fws: "none" } } }); expect(lines(mx)).toHaveLength(1);
    expect(lines(await exp("controls-matrix", jordan, { filter: { filters: { fws: "iso27001" } } })).length).toBeGreaterThan(1);
    expect(lines(await exp("audits", jordan, { filter: { q: "SOC" } }))).toHaveLength(2);
  });

  it("default permission: Owner and Company Admin where the role opens the module; analysts and employees are refused; auditors only within a live engagement", async () => {
    const { jordan, ana, priya, mo, aud } = await seed();
    for (const id of ["control-tests", "controls-matrix"]) { const r = await exp(id, ana); expect(r.status).toBe(403); expect(body<{ error: string }>(r).error).toMatch(/permission to export Controls/); }
    for (const id of ["frameworks", "framework-requirements", "ai-systems", "commitments", "audits"]) expect((await exp(id, ana)).status, id).toBe(403); // modules analysts do not open
    for (const id of ["questionnaires", "answers"]) { const r = await exp(id, priya); expect(r.status).toBe(403); expect(body<{ error: string }>(r).error).toMatch(/permission to export Questionnaires/); }
    expect(canExportModule({}, "owner", "ai")).toBe(true); expect(canExportModule({}, "auditor", "ai")).toBe(false); expect(canExportModule({}, "auditor", "frameworks")).toBe(true);
    // an external auditor: nothing before a live engagement; then only the engagement's framework, shared controls and their tests, and the engagement
    const before = await exp("frameworks", mo); expect(before.status).toBe(403); expect(body<{ error: string }>(before).error).toMatch(/live engagement/);
    await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie);
    await call("POST", `ws/audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true }, jordan.cookie);
    for (const id of ["frameworks", "framework-requirements", "control-tests", "controls-matrix", "audits"]) {
      const r = await exp(id, mo); expect(r.status, id).toBe(200); expect(csv(r), id).toBe(await expected(EXPORT_DATASETS[id], mo));
    }
    expect(lines(await exp("frameworks", mo)).slice(1).map((l) => l.split(",")[0])).toEqual(['"iso27001"']);
    expect(lines(await exp("audits", mo))).toHaveLength(2); expect(csv(await exp("audits", mo))).not.toContain("SOC 2 readiness");
    const tests = csv(await exp("control-tests", mo)); expect(tests).toContain("GOV-1"); expect(tests).not.toContain("MFA on admin accounts");
    expect(csv(await exp("framework-requirements", mo))).not.toContain("IAM-1");
    for (const id of ["ai-systems", "questionnaires", "answers", "commitments"]) expect((await exp(id, mo)).status, id).toBe(403); // modules auditors never open
  });

  it("readiness counts met requirements out of those that apply, from the controls the person sees", () => {
    const fw = { library: [{ id: "iso27001", name: "ISO 27001", title: "", publisher: "", version: "2022", kind: "Standard", region: "Global" }],
      state: { iso27001: { scope: true, reqCtrl: { "A.5.1": ["C-1"], "A.5.2": ["C-2"] }, na: { "A.5.3": { reason: "Not relevant", by: "x", date: "" } } } } };
    const all = frameworkRows(fw, { controls: [{ id: "C-1", status: "Pass" }, { id: "C-2", status: "Fail" }] })[0];
    expect(all).toMatchObject({ id: "iso27001", scope: "In scope", state: "Active" }); expect(all.ready).toMatch(/^\d+%$/);
    expect(frameworkRows(fw, { controls: [] })[0].ready).toBe("Not assessed"); // nothing the person sees is assessed
  });

  it("no export column is credential-shaped, and a secret typed into a record never leaves in the file", async () => {
    for (const ds of Object.values(EXPORT_DATASETS)) {
      const g = guardBody("POST ws/exports/:dataset", { cells: [Object.fromEntries(ds.columns.map((c) => [c.header, "plain"]))] });
      expect(g.hits, ds.id).toEqual([]);
    }
    for (const id of GROUP_A) for (const c of EXPORT_DATASETS[id].columns) expect(c.header, `${id}: ${c.header}`).not.toMatch(/secret|token|password|key|prefix|url|e-?mail/i);
    const { jordan, owen } = await team();
    const fake = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_"); // built at run time: a synthetic value of a provider secret key's shape
    await call("POST", "ws/ai/systems", { name: "Fraud model", ownerId: owen.id, model: fake }, jordan.cookie);
    // phase 3c-1c (owner decision 1): no longer redacted in the file: the export is refused and flagged for a company admin's review
    const r = await exp("ai-systems", jordan); expect(r.status).toBe(403); expect(r.bytes).toBeUndefined();
    expect(body<{ code: string; error: string }>(r)).toMatchObject({ code: "EXPORT_FLAGGED", error: expect.stringMatching(/^Export refused: 1 value looks like a secret \(Model in AI-\d+\)/) });
    expect(JSON.stringify(r.body)).not.toContain(fake);
    expect(logged("data.exported")).toHaveLength(0); expect(logged("export.secret.flagged").at(-1)!.target).not.toContain(fake);
  });
});

const GROUP_B = ["integrations", "api-keys", "webhooks", "agents", "invoices", "approvals"];
describe("group B exports (phase 3c-1): integrations, API keys, webhooks, Assistant agents, invoices, four-eyes requests", () => {
  async function seed() {
    const t = await team(); const { jordan, ana } = t;
    expect((await call("POST", "ws/integrations/okta/start", {}, jordan.cookie)).status).toBe(200); // a connection with a key pair (sealed key, public JWK)
    const key = await call("POST", "ws/api-keys", { label: "Build bot", scope: "Read", days: 90 }, jordan.cookie); expect(key.status).toBe(200);
    expect((await call("POST", "ws/api-keys", { label: "Deploy writer", scope: "Read/Write", days: 30 }, jordan.cookie)).status).toBe(200); // waits for approval
    expect((await call("POST", "ws/webhooks", { url: "https://hooks.example.test/in/T0KENinPATH?sig=abc123", events: ["control.failed", "risk.updated"] }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/assistant/agents", { name: "=Weekly digest" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `team/members/${ana.id}/role`, { role: "admin" }, jordan.cookie)).status).toBe(202); // a four-eyes request
    return { ...t, full: body<{ full: string }>(key).full };
  }

  it("step-up by default; each is the list the company admin sees, without keys, prefixes, secrets, endpoint paths or configuration", async () => {
    const { jordan, full } = await seed();
    for (const id of GROUP_B) expect(STEP_UP_DEFAULT, id).toContain(id);
    for (const id of GROUP_B) {
      const ds = EXPORT_DATASETS[id];
      const no = await exp(id, jordan); expect(no.status, id).toBe(403); expect(body<{ code: string }>(no).code, id).toBe(STEP_UP_REQUIRED);
      const r = await exp(id, jordan, { stepUp: await stepUp(jordan, `export:${id}`) }); expect(r.status, id).toBe(200);
      expect(csv(r), id).toBe(await expected(ds, jordan));
      expect(logged("data.exported").at(-1), id).toMatchObject({ actorId: jordan.id, cat: "Security", target: expect.stringMatching(new RegExp(`^${ds.label}: \\d+ of \\d+ rows, CSV; filters: none; file northwind-${id}-\\d{8}T\\d{6}Z\\.csv; step-up confirmed$`)) });
      expect((await exp(id, jordan, { stepUp: await stepUp(jordan, `export:${id}`), filter: { filters: { nope: "x" } } })).status, id).toBe(400);
      const text = csv(r);
      expect(guardBody("x", { lines: text.split("\r\n") }).hits, id).toEqual([]); // nothing secret-shaped in the file
      for (const bad of [full, full.slice(0, 16), "T0KENinPATH", "sig=abc", "BEGIN", "\"kty\"", "sealed", "kid"]) expect(text, `${id}: ${bad}`).not.toContain(bad);
    }
    const keys = csv(await exp("api-keys", jordan, { stepUp: await stepUp(jordan, "export:api-keys") }));
    expect(keys.split("\r\n")[0]).toBe('"ID","Label","Scope","Created","Expires","Last used","Calls","Requested by","Status"');
    expect(keys).toContain('"Build bot"'); expect(keys).toContain('"Deploy writer"'); expect(keys).toContain('"Pending approval"');
    const hooks = csv(await exp("webhooks", jordan, { stepUp: await stepUp(jordan, "export:webhooks") }));
    expect(hooks).toContain('"hooks.example.test"'); expect(hooks).toContain('"control.failed risk.updated"');
    expect(csv(await exp("agents", jordan, { stepUp: await stepUp(jordan, "export:agents") }))).toContain(`"'=Weekly digest"`); // neutralised
    const reqs = csv(await exp("approvals", jordan, { stepUp: await stepUp(jordan, "export:approvals") }));
    expect(reqs.split("\r\n")).toHaveLength(2); expect(reqs).toContain('"team-role"'); expect(reqs).toContain('"Jordan Avery"');
    const ints = csv(await exp("integrations", jordan, { stepUp: await stepUp(jordan, "export:integrations") }));
    expect(ints).toContain('"Okta"'); expect(ints).toContain('"Setting up"');
    for (const ds of GROUP_B) for (const c of EXPORT_DATASETS[ds].columns) expect(c.header, `${ds}: ${c.header}`).not.toMatch(/secret|token|password|prefix|url|e-?mail|config|jwk|key$/i);
  });

  it("company admins only (these modules open for no other role); a relaxed export no longer needs the step-up after the second admin approves", async () => {
    const { jordan, casey, owen, mo } = await seed();
    for (const id of GROUP_B) { expect((await exp(id, owen)).status, id).toBe(403); expect((await exp(id, mo)).status, id).toBe(403); }
    for (const m of ["integrations", "api", "assistant", "billingws", "approvals"]) { expect(canExportModule({}, "admin", m)).toBe(true); expect(canExportModule({}, "owner", m)).toBe(false); }
    // narrowing to "admin" is all there is; a company admin always keeps it. GAP-068: an Owner opens the AI Assistant for its decisions, so
    // a company may widen its export to Owners (a second admin approves); by default it is a Company Admin's alone
    const mods = body<{ modules: { id: string; roles: string[]; choices: string[]; defaults: string[] }[] }>(await call("GET", "ws/export-settings", {}, jordan.cookie)).modules.filter((m) => ["integrations", "api", "assistant", "billingws", "approvals"].includes(m.id));
    expect(mods.map((m) => m.choices)).toEqual([["admin"], ["admin"], ["admin", "owner"], ["admin"], ["admin"]]);
    expect(mods.map((m) => m.roles)).toEqual([["admin"], ["admin"], ["admin"], ["admin"], ["admin"]]);
    expect(mods.find((m) => m.id === "assistant")!.defaults).toEqual(["admin"]);
    const r = await setStepUp(jordan, STEP_UP_DEFAULT.filter((x) => x !== "invoices"), "Finance downloads invoices monthly");
    expect(r.status).toBe(202);
    expect(body<{ code: string }>(await exp("invoices", jordan)).code).toBe(STEP_UP_REQUIRED);
    await call("POST", `ws/four-eyes/${body<{ pending: string }>(r).pending}/approve`, { reason: "Monthly finance download" }, casey.cookie);
    const ok = await exp("invoices", jordan); expect(ok.status).toBe(200); expect(lines(ok)[0]).toBe('"Invoice","Issued","Period","Due","Currency","Total","Still due","Status"');
    expect(logged("data.exported").at(-1)).toMatchObject({ cat: "Data" });
  });

  it("the invoice and webhook columns: amounts from minor units, the endpoint's host only", () => {
    const inv = EXPORT_DATASETS.invoices; const row = inv.rows({ invoices: [{ id: "INV-1", issued: "2026-11-01", from: "2026-11-01", to: "2026-11-30", due: "2026-12-01", currency: "EUR", total: 123450, outstanding: 0, status: "Paid" }] })[0];
    expect(inv.columns.map((c) => c.value(row))).toEqual(["INV-1", "2026-11-01", "2026-11-01 to 2026-11-30", "2026-12-01", "EUR", "1234.50", "0.00", "Paid"]);
    const hook = EXPORT_DATASETS.webhooks; expect(hook.columns[1].value({ url: "https://a.example.test:8443/x/y?z=1" })).toBe("a.example.test:8443"); expect(hook.columns[1].value({ url: "not a url" })).toBe("");
  });
});
