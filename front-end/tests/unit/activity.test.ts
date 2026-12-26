import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { LIB_REQS } from "@/server/ws/catalogue";
import { Tracker, diffRecord, cleanChanges } from "@/server/ws/structured";
import type { Deps } from "@/server/types";
import type { ActivityPage } from "@/lib/activity";
import { actionText, activityRoleAllowed, fieldLabel } from "@/lib/activity";
import { totpAt } from "@/lib/totp";
import { acceptStored } from "./evidenceFixtures";

/* WS7 (phase 2): every workspace audit entry names the record it is about, who the actor acted for by delegation and what changed, field by
   field, from what was really stored; every record carries server stamps; and GET ws/activity/<kind>/<id> serves one record's entries to
   those who may see the record, and to nobody else. Through `handle`, as /api runs it, against the in-memory stand-ins. Synthetic people. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Northwind Payments"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name: person, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
const last = (action: string) => store.auditLog.filter((x) => x.action === action).at(-1)!;
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const pdf = new TextEncoder().encode("%PDF-1.7\nsynthetic test file\n");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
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
const activity = (path: string, cookie: string) => call("GET", `ws/activity/${path}`, {}, cookie);

describe("structured audit entries (0024)", () => {
  it("name the record and the key fields that changed, from what was stored; people by id, values by value", async () => {
    const { jordan, owen, ana } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/issues", { title: "Stale admin accounts", sev: "Medium", ownerId: owen.id, due: day(10) }, jordan.cookie)).id;
    expect(last("issue.created")).toMatchObject({ recordKind: "issue", recordId: id, changes: { status: { from: null, to: "Open" }, sev: { from: null, to: "Medium" }, ownerId: { from: null, to: owen.id }, dueDate: { from: null, to: day(10) } } });
    expect((await call("POST", `ws/issues/${id}`, { title: "Stale admin accounts", sev: "Low", ownerId: ana.id }, jordan.cookie)).status).toBe(200);
    expect(last("issue.updated").changes).toEqual({ sev: { from: "Medium", to: "Low" }, ownerId: { from: owen.id, to: ana.id } });
    expect((await call("POST", `ws/issues/${id}/status`, { status: "In progress" }, jordan.cookie)).status).toBe(200);
    expect(last("issue.status.changed")).toMatchObject({ recordKind: "issue", recordId: id, changes: { status: { from: "Open", to: "In progress" } } });
    // a title-only edit changes no key field: the entry names the record without changes
    expect((await call("POST", `ws/issues/${id}`, { title: "Stale admin accounts (EU)" }, jordan.cookie)).status).toBe(200);
    expect(last("issue.updated")).toMatchObject({ recordKind: "issue", recordId: id }); expect(last("issue.updated").changes).toBeUndefined();
  });

  it("a file served, a requirement marked not applicable, a control mapped and an approval by delegation carry their record, changes and delegator", async () => {
    const { jordan, casey, owen } = await team();
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Board minutes Q3", type: "Report" }, jordan.cookie)).id;
    const f = body<{ id: string }>(await call("POST", `ws/evidence/${ev}/files`, { name: "minutes.pdf" }, jordan.cookie, pdf)).id;
    expect(last("evidence.attachment.added")).toMatchObject({ recordKind: "evidence", recordId: ev, changes: { files: { from: [], to: ["minutes.pdf"] } } });
    expect((await call("GET", `files/evidence/${ev}/${f}/download`, {}, casey.cookie)).status).toBe(200);
    expect(last("file.downloaded")).toMatchObject({ recordKind: "evidence", recordId: ev, changes: { fileId: { from: null, to: f }, file: { from: null, to: "minutes.pdf" } } });
    const req = LIB_REQS.iso27001.r[0][0];
    expect((await call("POST", `ws/frameworks/iso27001/requirements/${req}/na`, { on: true, reason: "No physical premises: fully remote company" }, jordan.cookie)).status).toBe(204);
    expect(last("framework.req.na")).toMatchObject({ recordKind: "fw-req", recordId: `iso27001:${req}`, changes: { notApplicable: { from: null, to: "No physical premises: fully remote company" } } });
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    expect((await call("POST", `ws/frameworks/iso27001/requirements/${req}/map`, { control: "GOV-1", on: true }, jordan.cookie)).status).toBe(204);
    expect(last("framework.req.map")).toMatchObject({ recordKind: "fw-req", recordId: `iso27001:${req}`, changes: { controls: { to: expect.arrayContaining(["GOV-1"]) } } });
    // Casey (the named approver) delegates to Owen, who approves the policy on her behalf
    const tok = (await call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await code("casey@northwind.example") }, casey.cookie)).body as { token: string }; // WS1
    expect((await call("POST", "ws/delegations", { toId: owen.id, days: 3, reason: "Annual leave week", stepUp: tok.token }, casey.cookie)).status).toBe(200);
    expect(last("delegation.created")).toMatchObject({ recordKind: "delegation", changes: { until: { from: null, to: expect.any(Number) } } });
    const p = body<{ id: string }>(await call("POST", "ws/policies", { name: "Backup policy", body: "Back up daily" }, jordan.cookie)).id;
    await call("POST", `ws/policies/${p}/submit`, { approverId: casey.id }, jordan.cookie);
    expect(last("policy.submitted")).toMatchObject({ recordKind: "policy", recordId: p, changes: { approverId: { from: null, to: casey.id } } });
    const read = body<{ hash: string }>(await call("POST", `ws/policies/${p}/review`, {}, owen.cookie)).hash; // WS6: opened first
    expect((await call("POST", `ws/policies/${p}/approve`, { reason: "Approved while Casey is away", hash: read }, owen.cookie)).status).toBe(200);
    const e = last("policy.approved");
    expect(e).toMatchObject({ actorId: owen.id, onBehalfOf: casey.id, recordKind: "policy", recordId: p });
    expect(Object.entries(e.changes!).some(([k, v]) => k.startsWith("versions[") && v.to === "Approved")).toBe(true);
  });

  it("the tracker: an explicit record wins, `null` names none, two written records of a kind with no id in the text name none", () => {
    const t = new Tracker();
    t.write("risk", "R-1", { status: "Open" }, { status: "Closed" }); t.write("risk", "R-2", { status: "Open" }, { status: "Accepted" });
    expect(t.claim("risk.register.imported", "2 risks").record).toBeNull();
    expect(t.claim("risk.closed", "R-2 closed by Jordan Avery")).toEqual({ record: { kind: "risk", id: "R-2" }, changes: { status: { from: "Open", to: "Accepted" } } });
    expect(t.claim("risk.closed", "R-1", { record: null }).record).toBeNull();
    expect(t.claim("evidence.viewed", "R-1", { record: { kind: "evidence", id: "EV-1" } }).record).toEqual({ kind: "evidence", id: "EV-1" });
    // the longest action prefix decides between kinds; a read record is named only when the text names it
    t.read("vendor", "V-1"); t.write("vendor-questionnaire", "VQ-1", null, { status: "Sent" });
    expect(t.claim("vendor.questionnaire.sent", "VQ-1 to Sam Lee").record).toEqual({ kind: "vendor-questionnaire", id: "VQ-1" });
    expect(t.claim("vendor.tier.changed", "V-1: Medium → High").record).toEqual({ kind: "vendor", id: "V-1" });
    expect(t.claim("vendor.tier.changed", "a vendor").record).toBeNull();
    // values as recorded: short text, short lists, no objects; created records record only the fields they have
    expect(diffRecord("issue", null, { status: "Open", sev: "", dueDate: "2026-12-31", ownerId: "u-1" })).toEqual({ status: { from: null, to: "Open" }, dueDate: { from: null, to: "2026-12-31" }, ownerId: { from: null, to: "u-1" } });
    expect(diffRecord("control", { map: { iso: ["A.1"] } }, { map: { iso: ["A.1", "A.2"], soc2: ["CC1"] } })).toEqual({ "map[iso]": { from: ["A.1"], to: ["A.1", "A.2"] }, "map[soc2]": { from: null, to: ["CC1"] } });
    expect(cleanChanges({ "bad key!": { from: 1, to: 2 }, note: { from: "x".repeat(400), to: null }, obj: { from: { a: 1 }, to: null } as never })).toEqual({ note: { from: "x".repeat(300) + "…", to: null } });
  });
});

describe("server stamps on every record (0025)", () => {
  it("are set by the server, returned on every record as `_stamps`, never stored, and a browser's copy is ignored", async () => {
    const { jordan, casey } = await team();
    const me = (u: { id: string; name: string }): Actor => ({ id: u.id, name: u.name, role: "admin", tenantId: ACME, ip: "198.51.100.7" });
    const t0 = clock;
    await ws.tx(me(jordan), t0, (t) => t.insert("issue", "R-900", { id: "R-900", title: "Synthetic", _stamps: { createdAt: "1999-01-01T00:00:00.000Z", createdBy: "Mallory" } }));
    clock += 60_000;
    await ws.tx(me(casey), clock, async (t) => { const r = (await t.get<Record<string, unknown>>("issue", "R-900"))!; await t.update("issue", "R-900", { ...r.data, title: "Synthetic (edited)", _stamps: { updatedBy: "Mallory" } }, r.version); });
    const row = ws.rows.get(`${ACME}\u0000issue\u0000R-900`)!;
    expect(row.data).toEqual({ id: "R-900", title: "Synthetic (edited)" });
    const got = body<{ issues: { id: string; _stamps: unknown }[] }>(await call("GET", "ws/data/issues", {}, jordan.cookie)).issues.find((x) => x.id === "R-900")!;
    expect(got._stamps).toEqual({ createdAt: new Date(t0).toISOString(), createdBy: "Jordan Avery", updatedAt: new Date(clock).toISOString(), updatedBy: "Casey Morgan" });
    expect(JSON.stringify(got._stamps)).not.toMatch(UUID);
  });
});

describe("GET ws/activity/<kind>/<id>", () => {
  it("serves a record's entries newest first, with names instead of ids and the delegator by name", async () => {
    const { jordan, owen, ana } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/issues", { title: "Stale admin accounts", sev: "Medium", ownerId: owen.id, due: day(10) }, jordan.cookie)).id;
    await call("POST", `ws/issues/${id}`, { title: "Stale admin accounts", sev: "Low", ownerId: ana.id }, jordan.cookie);
    await call("POST", `ws/issues/${id}/status`, { status: "In progress" }, ana.cookie);
    const r = await activity(`issue/${id}`, ana.cookie); expect(r.status).toBe(200);
    const page = body<ActivityPage>(r);
    expect(page.entries.map((e) => e.action)).toEqual(["issue.status.changed", "issue.updated", "issue.created"]);
    expect(page.entries[0]).toMatchObject({ actor: "Ana Silva", onBehalfOf: null, text: "Status changed", changes: [{ field: "status", label: "Status", from: "Open", to: "In progress" }] });
    expect(page.entries[1].changes).toEqual([{ field: "sev", label: "Severity", from: "Medium", to: "Low" }, { field: "ownerId", label: "Owner", from: "Owen Hart", to: "Ana Silva" }]);
    expect(page.entries[0].at).toBe(new Date(clock).toISOString()); expect(page.next).toBeNull();
    expect(JSON.stringify(page)).not.toMatch(UUID); // never a member id
  });

  it("pages 50 at a time, older entries through /before/<n>", async () => {
    const { jordan } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/issues", { title: "T0", sev: "Medium" }, jordan.cookie)).id;
    for (let i = 1; i <= 55; i++) await call("POST", `ws/issues/${id}`, { title: `T${i}` }, jordan.cookie);
    const p1 = body<ActivityPage>(await activity(`issue/${id}`, jordan.cookie));
    expect(p1.entries).toHaveLength(50); expect(p1.next).toBe(p1.entries[49].n);
    const p2 = body<ActivityPage>(await activity(`issue/${id}/before/${p1.next}`, jordan.cookie));
    expect(p2.entries).toHaveLength(6); expect(p2.next).toBeNull(); expect(p2.entries.at(-1)!.action).toBe("issue.created");
    expect((await activity(`issue/${id}/before/abc`, jordan.cookie)).status).toBe(400);
  });

  it("deny by default: another company, an unknown kind or record are 404; a role without the module, or with a narrower view, is 403", async () => {
    const { jordan, priya, cam, ana } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/issues", { title: "Stale admin accounts", sev: "Medium" }, jordan.cookie)).id;
    const p = body<{ id: string }>(await call("POST", "ws/policies", { name: "Backup policy", body: "Back up daily" }, jordan.cookie)).id;
    expect((await activity(`issue/${id}`, cam.cookie)).status).toBe(404);             // another company: the record does not exist for them
    expect((await activity(`issue/${id}`, priya.cookie)).status).toBe(403);            // an employee does not open Issues
    expect((await activity(`policy/${p}`, priya.cookie)).status).toBe(403);            // an employee sees published policies only, not the whole record
    expect((await activity(`policy/${p}`, ana.cookie)).status).toBe(403);              // an analyst does not open Policies
    expect((await activity("issue/R-999", jordan.cookie)).status).toBe(404);
    expect((await activity(`nothing/${id}`, jordan.cookie)).status).toBe(404);
    expect((await activity(`constructor/${id}`, jordan.cookie)).status).toBe(404);
    expect((await activity(`issue/${"x".repeat(200)}`, jordan.cookie)).status).toBe(404);
    expect((await call("GET", `ws/activity/issue/${id}`)).status).toBe(401);            // signed out
  });

  it("an external auditor sees Activity only for what is shared with their live engagement", async () => {
    const { jordan, mo } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] }, jordan.cookie);
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Board minutes Q3", type: "Report" }, jordan.cookie)).id;
    const { id: aud } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie));
    expect((await activity(`evidence/${ev}`, mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie)).status).toBe(200);
    expect((await activity(`evidence/${ev}`, mo.cookie)).status).toBe(404);             // live access, nothing shared yet
    acceptStored(d.ws, ev);
    await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }, jordan.cookie);
    await call("POST", `ws/audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true }, jordan.cookie);
    const r = await activity(`evidence/${ev}`, mo.cookie); expect(r.status).toBe(200);
    expect(body<ActivityPage>(r).entries).toEqual([]); // BP-013: when versions were accepted or expired, never how they were made
    expect((await activity("control/GOV-1", mo.cookie)).status).toBe(200);
    expect((await activity("control/IAM-1", mo.cookie)).status).toBe(404);              // not shared
    expect((await activity(`audit/${aud}`, mo.cookie)).status).toBe(200);              // their own engagement
    expect((await activity("fw/iso27001", mo.cookie)).status).toBe(200);
    expect((await activity("fw/soc2", mo.cookie)).status).toBe(404);                   // not their engagement's framework
    expect(JSON.stringify(body(r))).not.toMatch(UUID);
  });

  it("finds entries written before 0024 by their text, marked as such; a control's Activity includes the requirement mappings that name it", async () => {
    const { jordan } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/issues", { title: "Stale admin accounts", sev: "Medium" }, jordan.cookie)).id;
    const old = { at: clock - 86_400_000, actor: "Jordan Avery", actorId: jordan.id, tenantId: ACME, cat: "Control", space: "ws" as const, ip: "198.51.100.7", legacyV: 2 as const };
    await store.audit({ ...old, action: "issue.rca.saved", target: `${id}: root cause recorded` });
    await store.audit({ ...old, action: "risk.created", target: `${id}: a risk entry that starts with the same id` }); // another kind's action
    const page = body<ActivityPage>(await activity(`issue/${id}`, jordan.cookie));
    expect(page.entries.map((e) => [e.action, !!e.legacy])).toEqual([["issue.rca.saved", true], ["issue.created", false]]);
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"] }, jordan.cookie);
    const req = LIB_REQS.iso27001.r[1][0];
    await call("POST", `ws/frameworks/iso27001/requirements/${req}/map`, { control: "GOV-1", on: true }, jordan.cookie);
    expect(body<ActivityPage>(await activity("control/GOV-1", jordan.cookie)).entries.map((e) => e.action)).toContain("framework.req.map");
    expect(body<ActivityPage>(await activity(`fw-req/iso27001:${req}`, jordan.cookie)).entries[0].changes[0]).toMatchObject({ label: "Controls", to: expect.stringContaining("GOV-1") });
  });
});

describe("Activity wording (lib/activity.ts)", () => {
  it("labels fields and actions, and hides the tab from roles that could never open it", () => {
    expect(fieldLabel("ownerId")).toBe("Owner"); expect(fieldLabel("map[ISO27001]")).toBe("Mapping ISO27001"); expect(fieldLabel("versions[1.0]")).toBe("Version 1.0"); expect(fieldLabel("reviewerIds")).toBe("Reviewer");
    expect(actionText("issue.closure.proposed")).toBe("Closure proposed"); expect(actionText("approval.evidence.delete.approved")).toBe("Delete approved"); expect(actionText("file.viewed")).toBe("File viewed");
    expect(activityRoleAllowed("admin2", "risk")).toBe(true); expect(activityRoleAllowed("employee", "policy")).toBe(false); expect(activityRoleAllowed("admin", "constructor")).toBe(false);
  });
});
