import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* Security batch 1 of docs/rbac-gap-report.md (GAP-032, 038, 041, 066 exports; GAP-082 platform log export; GAP-067 company API reads;
   GAP-090 evidence retention on deletion; GAP-091 a manual Pass needs independent evidence) through `handle`, as /api runs them, against the
   in-memory stand-ins. Each test shows the gap closed and the legitimate path still working. Synthetic people and companies only. */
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
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function v1(path: string, key: string, ip = "198.51.100.9") {
  const r: Req = { method: "GET", path: path.split("/").filter(Boolean), body: {}, ip, cookies: {}, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function login(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock });
  if (role === "support") dir.staff.set(id, role); else dir.addMember(ACME, id, role);
  return { id, cookie: await login(email) };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}
const exportOf = (action: string, count: unknown, cookie: string) => call("POST", "ws/exports", { action, count }, cookie);

describe("table exports are recorded before the file is built (GAP-032, GAP-038, GAP-041, GAP-066)", () => {
  it("'Export selected' on the risk register writes risk.selection.exported with a count the server checks", async () => {
    const { jordan, priya } = await team();
    for (const title of ["Vendor outage", "Payroll error"]) expect((await call("POST", "ws/risks", { title, score: 4 }, jordan.cookie)).status).toBe(200);
    expect((await exportOf("risk.selection.exported", 2, jordan.cookie)).status).toBe(204);
    expect(log("risk.selection.exported").map((x) => x.target)).toEqual(["2 of 2 risks, selected rows (CSV)"]);
    expect(err(await exportOf("risk.selection.exported", 3, jordan.cookie))).toMatch(/does not match your records/); // more than exist
    expect((await exportOf("risk.selection.exported", 0, jordan.cookie)).status).toBe(400);
    expect((await exportOf("risk.selection.exported", 1, priya.cookie)).status).toBe(403); // an employee does not see the register
    expect(log("risk.selection.exported")).toHaveLength(1);
  });
  it("the workforce (people) export is personal data: recorded for those who see People, refused for others", async () => {
    const { jordan, owen, priya } = await team();
    expect((await call("POST", "ws/people/contractors", { name: "Grace Lin", role: "GRC Lead", dept: "External" }, jordan.cookie)).status).toBe(200);
    expect((await exportOf("people.workforce.exported", 5, owen.cookie)).status).toBe(204); // 4 members + 1 contractor
    expect(log("people.workforce.exported")[0]).toMatchObject({ target: "5 of 5 people, selected rows (CSV)", actor: "Owen Hart", tenantId: ACME });
    expect((await exportOf("people.workforce.exported", 6, owen.cookie)).status).toBe(400);
    expect((await exportOf("people.workforce.exported", 1, priya.cookie)).status).toBe(403);
  });
  it("the access inventory export counts what the person sees: all grants for admins and owners, their own for an employee", async () => {
    const { jordan, casey, priya } = await team();
    expect((await call("POST", "ws/access/grants", { userId: priya.id, system: "HR System", level: "Read", reason: "Found in the HR system export" }, jordan.cookie)).status).toBe(204);
    expect((await call("POST", "ws/access/grants", { userId: casey.id, system: "Wiki", level: "Read", reason: "Found in the wiki admin export" }, jordan.cookie)).status).toBe(204);
    expect((await exportOf("access.inventory.exported", 2, jordan.cookie)).status).toBe(204);
    expect((await exportOf("access.inventory.exported", 2, priya.cookie)).status).toBe(400); // she sees one grant, her own
    expect((await exportOf("access.inventory.exported", 1, priya.cookie)).status).toBe(204);
    expect(log("access.inventory.exported").map((x) => `${x.actor}: ${x.target}`)).toEqual(["Jordan Avery: 2 of 2 access grants, selected rows (CSV)", "Priya Nair: 1 of 1 access grants, selected rows (CSV)"]);
  });
  it("member and invitation exports are company admins' only, like the lists", async () => {
    const { jordan, owen } = await team();
    expect((await exportOf("team.members.exported", 4, jordan.cookie)).status).toBe(204);
    expect(log("team.members.exported")[0].target).toBe("4 of 4 members, selected rows (CSV)");
    expect((await exportOf("team.members.exported", 1, owen.cookie)).status).toBe(403);
    expect((await exportOf("team.invitations.exported", 1, jordan.cookie)).status).toBe(400); // none exist
    expect((await call("POST", "team/invitations", { email: "nina@acme.example", role: "employee" }, jordan.cookie)).status).toBeLessThan(300);
    expect((await exportOf("team.invitations.exported", 1, jordan.cookie)).status).toBe(204);
    expect(log("team.invitations.exported")[0].target).toBe("1 of 1 invitations, selected rows (CSV)");
  });
});

describe("the platform audit log export (GAP-082)", () => {
  it("pages through the whole range, not only the newest 300, and records adminlog.exported with the range and row count", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    await team(); // company members: their own entries stay out of the platform export
    const day = 86_400_000; const start = Date.parse(`${isoDay(clock - 10 * day)}T00:00:00Z`);
    for (let i = 0; i < 1_234; i++) await store.audit({ at: start + i * 60_000, actor: "Platform job", action: "platform.test.entry", target: `#${i}`, cat: "System", space: "admin", ip: "system" });
    await store.audit({ at: start - day, actor: "Platform job", action: "platform.test.entry", target: "before the range", cat: "System", space: "admin", ip: "system" });
    await store.audit({ at: start + 1_000, actor: "Jordan Avery", action: "company.entry", target: "a company's own entry", cat: "System", space: "ws", ip: "system", tenantId: ACME });
    expect(body<{ entries: unknown[] }>(await call("GET", "admin/audit", {}, sam.cookie)).entries).toHaveLength(300); // the screen: newest 300
    const from = isoDay(start); const to = isoDay(start + 2 * day);
    const res = await call("POST", "admin/audit/export", { from, to }, sam.cookie);
    expect(res.status).toBe(200);
    const rows = body<{ entries: { target: string; action: string }[] }>(res).entries.filter((e) => e.action === "platform.test.entry");
    expect(rows).toHaveLength(1_234); expect(rows.map((e) => e.target)).not.toContain("before the range");
    expect(body<{ entries: { target: string }[] }>(res).entries.map((e) => e.target)).not.toContain("a company's own entry");
    const entry = log("adminlog.exported");
    expect(entry).toHaveLength(1); expect(entry[0]).toMatchObject({ actor: "Sam Hayes", tenantId: null });
    expect(entry[0].target).toMatch(new RegExp(`^\\d+ entries, ${from} to ${to} \\(UTC\\), CSV; chain head \\d+ [0-9a-f]{16}$`)); // GAP-069 (batch 3): the head the export carries
    expect(Number(entry[0].target.split(" ")[0])).toBe(body<{ entries: unknown[] }>(res).entries.length);
  });
  it("refuses company members and a bad range, and writes nothing then", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const { jordan } = await team();
    expect((await call("POST", "admin/audit/export", { from: "2027-01-01", to: "2027-01-10" }, jordan.cookie)).status).toBe(403);
    expect((await call("POST", "admin/audit/export", { from: "2027-01-10", to: "2027-01-01" }, sam.cookie)).status).toBe(400);
    expect((await call("POST", "admin/audit/export", { from: "yesterday", to: "2027-01-01" }, sam.cookie)).status).toBe(400);
    expect(log("adminlog.exported")).toEqual([]);
  });
});

describe("reads through the company API are audited per key and hour (GAP-067)", () => {
  it("the first read of an hour is audited at once; the hour's totals when it is over (next read, the API screen, or revoke)", async () => {
    const { jordan } = await team();
    for (const title of ["Vendor outage", "Payroll error"]) await call("POST", "ws/risks", { title, score: 4 }, jordan.cookie);
    const k = body<{ id: string; full: string }>(await call("POST", "ws/api-keys", { label: "Reporting", scope: "Read", days: 30 }, jordan.cookie));
    expect((await v1("v1/risks", k.full)).status).toBe(200);
    expect(log("api.records.read").map((x) => x.target)).toEqual([expect.stringMatching(new RegExp(`^key Reporting \\(${k.id}\\): first read of the .* UTC hour, risks \\(2 records\\) from 198\\.51\\.100\\.9`))]);
    expect(log("api.records.read")[0].actor).toBe("API key Reporting");
    await v1("v1/risks", k.full, "203.0.113.5"); await v1("v1/controls", k.full);
    expect(log("api.records.read")).toHaveLength(1); expect(log("api.records.read.hourly")).toEqual([]); // the hour is not over
    clock += 3_600_000; // the next hour: its first read closes the last one
    expect((await v1("v1/issues", k.full)).status).toBe(200);
    expect(log("api.records.read.hourly").map((x) => x.target)).toEqual([expect.stringMatching(new RegExp(`^key Reporting \\(${k.id}\\), .* UTC hour: 3 reads, 4 records \\(risks 4, controls 0\\) from 198\\.51\\.100\\.9, 203\\.0\\.113\\.5$`))]);
    expect(log("api.records.read")).toHaveLength(2);
    // an hour that nobody reads after: the API screen closes it; a revoked key's current hour is closed at once
    clock += 3_600_000;
    const cookie = await login("jordan@acme.example");
    expect((await call("GET", "ws/data/api", {}, cookie)).status).toBe(200);
    expect(log("api.records.read.hourly")).toHaveLength(2);
    expect((await v1("v1/risks", k.full)).status).toBe(200);
    expect((await call("POST", `ws/api-keys/${k.id}/revoke`, {}, cookie)).status).toBe(200);
    expect(log("api.records.read.hourly")).toHaveLength(3); expect(log("api.records.read.hourly")[2].target).toMatch(/: 1 read, 2 records \(risks 2\)/);
    expect([...ws.rows.values()].filter((r) => r.kind === "api-read-hour" && !r.deleted)).toEqual([]); // nothing left unaudited
  });
  it("a refused call (a key that does not match) records no read", async () => {
    const { jordan } = await team();
    const k = body<{ full: string }>(await call("POST", "ws/api-keys", { label: "Reporting", scope: "Read", days: 30 }, jordan.cookie));
    expect((await v1("v1/risks", k.full.slice(0, -1) + (k.full.endsWith("A") ? "B" : "A"))).status).toBe(401);
    expect(log("api.records.read")).toEqual([]);
  });
});

describe("approved evidence deletion keeps the retention period (GAP-090)", () => {
  const evRow = (id: string) => [...ws.rows.values()].find((r) => r.kind === "evidence" && r.id === id)!;
  const age = (id: string, day: string) => { (evRow(id).data as { history: { at: string }[] }).history[0].at = day; };
  it("evidence younger than the period is refused with the day it becomes deletable; an old item is deleted as before", async () => {
    const { jordan, casey } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Firewall config", type: "PDF" }, jordan.cookie)).id;
    const today = isoDay(clock);
    const r = await call("POST", `ws/evidence/${id}/delete-requests`, { reason: "Superseded by a newer screenshot" }, jordan.cookie);
    expect(r.status).toBe(403);
    expect(err(r)).toBe(`Control evidence is kept for 84 months: this item can be deleted from ${String(Number(today.slice(0, 4)) + 7)}${today.slice(4)}. An item uploaded by mistake can be deleted earlier if deletion is requested within 30 days of upload (until ${isoDay(clock + 30 * 86_400_000)}), as "Uploaded in error" or "Contains data that must not be kept".`);
    age(id, "2019-11-02"); // older than 84 months
    expect((await call("POST", `ws/evidence/${id}/delete-requests`, { reason: "Superseded by a newer screenshot" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/evidence/${id}/delete-requests/approve`, { reason: "Checked the newer one" }, casey.cookie)).status).toBe(200);
    expect(log("evidence.deleted")).toHaveLength(1); expect(log("evidence.deleted.uploaded_in_error")).toEqual([]);
  });
  it("an item uploaded by mistake: within 30 days, as uploaded in error, still with a second admin, audited apart", async () => {
    const { jordan, casey } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Wrong export", type: "CSV" }, jordan.cookie)).id;
    const req = await call("POST", `ws/evidence/${id}/delete-requests`, { reason: "Exported the wrong company's records", category: "unlawful" }, jordan.cookie);
    expect(req.status).toBe(200);
    expect(log("evidence.delete.requested")[0].target).toMatch(/Contains data that must not be kept within 30 days of upload, before the retention period ends/);
    expect((await call("POST", `ws/evidence/${id}/delete-requests/approve`, { reason: "Checked the export" }, jordan.cookie)).status).toBe(403); // still four-eyes
    expect((await call("POST", `ws/evidence/${id}/delete-requests/approve`, { reason: "Checked the export" }, casey.cookie)).status).toBe(200);
    expect(log("evidence.deleted")).toEqual([]);
    expect(log("evidence.deleted.uploaded_in_error")[0].target).toMatch(new RegExp(`^${id} v1; Contains data that must not be kept, before the retention period ends .*requested by Jordan Avery, approved by Casey Morgan`));
    // after 30 days the exception no longer applies
    const late = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Old wrong export", type: "CSV" }, jordan.cookie)).id;
    age(late, isoDay(clock - 31 * 86_400_000));
    const r = await call("POST", `ws/evidence/${late}/delete-requests`, { reason: "Exported the wrong company's records", category: "error" }, jordan.cookie);
    expect(r.status).toBe(403); expect(err(r)).toMatch(/The exception for an item uploaded by mistake applies only when deletion is requested within 30 days of upload \(until \d{4}-\d{2}-\d{2}\)\.$/);
  });
  it("is checked again on approval: a period lengthened meanwhile refuses it with the new date", async () => {
    const { jordan, casey } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Old screenshot", type: "Screenshot" }, jordan.cookie)).id;
    age(id, "2019-11-02");
    expect((await call("POST", `ws/evidence/${id}/delete-requests`, { reason: "Superseded by a newer screenshot" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", "team/retention/evidence", { months: 120, reason: "Regulator asks for ten years" }, casey.cookie)).status).toBe(200); // longer applies at once
    const r = await call("POST", `ws/evidence/${id}/delete-requests/approve`, { reason: "Checked the newer one" }, casey.cookie);
    expect(r.status).toBe(403); expect(err(r)).toMatch(/^Control evidence is kept for 120 months: this item can be deleted from 2029-11-02\./);
    expect(log("evidence.deleted")).toEqual([]);
  });
});

describe("a manual Pass needs evidence accepted by someone other than the control owner (GAP-091)", () => {
  it("the owner sets Needs evidence or Fail alone, Pass only with linked evidence accepted by another person", async () => {
    const { jordan, casey, owen } = await team();
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
    const pass = () => call("POST", "ws/controls/GOV-1/status", { status: "Pass", reason: "Policy approved by the board" }, owen.cookie);
    const p1 = await pass(); expect(p1.status).toBe(403); expect(err(p1)).toMatch(/^Pass needs at least one evidence item linked to this control and accepted by someone other than the control owner/);
    expect((await call("POST", "ws/controls/GOV-1/status", { status: "Fail", reason: "Minutes for Q3 are missing" }, owen.cookie)).status).toBe(200);
    expect((await call("POST", "ws/controls/GOV-1/status", { status: "Needs evidence", reason: "Waiting for the Q3 minutes" }, owen.cookie)).status).toBe(200);
    // evidence accepted by the owner does not count
    const own = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Board minutes Q3", type: "PDF", controls: ["GOV-1"] }, jordan.cookie)).id;
    expect((await call("POST", `ws/evidence/${own}/review`, { decision: "Accepted" }, owen.cookie)).status).toBe(200);
    expect((await pass()).status).toBe(403);
    // accepted by someone else, but not linked to this control: does not count either
    const other = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Board minutes Q2", type: "PDF" }, owen.cookie)).id;
    expect((await call("POST", `ws/evidence/${other}/review`, { decision: "Accepted" }, casey.cookie)).status).toBe(200);
    expect((await pass()).status).toBe(403);
    // linking it changes what was accepted: it goes back to review, and counts once someone other than the owner accepts it again
    expect((await call("PATCH", `ws/evidence/${other}`, { name: "Board minutes Q2", controls: ["GOV-1"] }, owen.cookie)).status).toBe(200);
    expect(log("evidence.review.reset")).toHaveLength(1);
    expect((await pass()).status).toBe(403);
    expect((await call("PATCH", `ws/evidence/${other}`, { name: "Board minutes Q2", controls: ["NOPE-1"] }, owen.cookie)).status).toBe(400);
    expect((await call("POST", `ws/evidence/${other}/review`, { decision: "Accepted" }, casey.cookie)).status).toBe(200);
    expect((await pass()).status).toBe(200);
    expect(log("control.status.changed").at(-1)!.target).toBe(`GOV-1: Needs evidence → Pass by Owen Hart: Policy approved by the board; evidence ${other} accepted by Casey Morgan`);
  });
});
