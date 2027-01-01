import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { SecondConnection, connectionFree, holding } from "@/server/connGuard";
import type { Mailer, MailMessage } from "@/server/mail";
import type { AuditRow, Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* One connection per unit of work (server/connGuard.ts). A request that reads the directory (or the platform, support, the help desk) from
   inside its workspace unit of work holds two pool connections: with the pool's three, two or three such requests at once wait for each other
   until the pool's time-out. A second connection that writes the same company's audit log (ending a membership, an email's log entry) waits
   for the chain lock its own unit of work holds until it commits, which never happens: production offboarding failed after the statement
   time-out, every time. The stand-ins refuse a second connection loudly, so each of these fails here if it comes back. Synthetic people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = ""; let OTHER = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("other-co", "Other Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40),
    now: () => clock, pstore: new MemoryPlatStore(store), mail: null };
});
const PW = "Lantern-orbit-Quince-71";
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
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name: person, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}
const actor = (p: { id: string; name: string }, role = "admin", tenantId = ACME): Actor => ({ id: p.id, name: p.name, role, tenantId, ip: "198.51.100.7" });
const entry = (tenantId: string | null): AuditRow => ({ at: clock, actor: "Test", actorId: null, tenantId, action: "test.entry", target: "x", cat: "System", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;

describe("the guard: a second connection inside a unit of work is refused", () => {
  it("a directory or platform call inside a workspace unit of work is refused; outside one it runs", async () => {
    const { jordan } = await team();
    await expect(ws.tx(actor(jordan), clock, () => dir.members(ACME, jordan.id))).rejects.toThrow(SecondConnection);
    await expect(ws.tx(actor(jordan), clock, () => dir.companiesOf(jordan.id))).rejects.toThrow(/dir\.companiesOf asked for a second database connection inside a workspace unit of work/);
    await expect(ws.tx(actor(jordan), clock, () => d.plat.superAdmins(jordan.id))).rejects.toThrow(SecondConnection);
    expect((await dir.members(ACME, jordan.id)).length).toBe(4); // on its own: one connection
  });
  it("ending a membership joins the unit of work of the same company and person, never another's", async () => {
    const { jordan, casey, priya, owen } = await team();
    expect(await ws.tx(actor(jordan), clock, () => dir.removeMember(ACME, jordan.id, priya.id, "Left", clock, entry(ACME)))).toBe("ok");
    await expect(ws.tx(actor(jordan), clock, () => dir.removeMember(ACME, casey.id, owen.id, "Left", clock, entry(ACME)))).rejects.toThrow(SecondConnection); // another person
    await expect(ws.tx(actor(jordan), clock, () => dir.removeMember(OTHER, jordan.id, owen.id, "Left", clock, entry(OTHER)))).rejects.toThrow(SecondConnection); // another company
  });
  it("a membership read for the person acting joins their unit of work; for anyone else it is refused", async () => {
    const { jordan, priya } = await team();
    expect((await ws.tx(actor(jordan), clock, () => d.dir.membership(ACME, priya.id, jordan.id)))?.status).toBe("Active");
    await expect(ws.tx(actor(jordan), clock, () => dir.membership(ACME, priya.id))).rejects.toThrow(SecondConnection);
  });
  it("an audit entry for the same company written on another connection is refused: it would wait for the chain lock until the unit of work commits", async () => {
    const { jordan } = await team();
    await expect(ws.tx(actor(jordan), clock, () => store.audit(entry(ACME)))).rejects.toThrow(/an audit entry for the same company, written on another connection/);
    await ws.tx(actor(jordan), clock, async (t) => { await t.audit("test.in.unit", "its own entry", "System"); await store.audit(entry(OTHER)); await store.audit(entry(null)); });
    await store.audit(entry(ACME)); // outside the unit of work
    expect(log("test.in.unit")).toHaveLength(1);
  });
  it("only what the unit of work awaits is marked: another request at the same time is not refused", async () => {
    const { jordan } = await team();
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const open = ws.tx(actor(jordan), clock, async () => { await gate; return "done"; });
    expect((await dir.members(ACME, jordan.id)).length).toBe(4); // another async call chain, while the unit of work is open
    release(); expect(await open).toBe("done");
    expect(() => connectionFree("x")).not.toThrow();
    await expect(holding({ owner: null, what: "a test unit of work", tenantId: ACME, userId: jordan.id }, async () => connectionFree("y"))).rejects.toThrow(SecondConnection);
  });
});

describe("routes take one connection", () => {
  it("every module's data read, for an admin, an employee and a viewer", async () => {
    const { jordan, priya } = await team();
    const vic = await member("vic@acme.example", "viewer", "Vic Stone");
    const reads = ["access", "actionable", "ai", "api", "assistant", "auditlog", "audits", "commitments", "controls", "evidence", "evidence-requests", "frameworks", "incidents", "integrations",
      "issues", "me", "overview", "people", "people-approvals", "policies", "questionnaires", "reports", "risk", "trust", "vendors"].map((x) => `ws/data/${x}`).concat("ws/export-settings");
    const failed: string[] = [];
    for (const [who, cookie] of [["admin", jordan.cookie], ["employee", priya.cookie], ["viewer", vic.cookie]] as const)
      for (const path of reads) { const r = await call("GET", path, {}, cookie); if (r.status >= 500) failed.push(`${who} ${path}: ${r.status}`); }
    expect(failed).toEqual([]);
  });
  it("offboarding ends the membership in the same unit of work as the person's records (directly, and on a second approver's approval)", async () => {
    const { jordan, casey, owen, priya } = await team();
    expect(body(await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: jordan.id }, jordan.cookie))).toEqual({ pending: false, revoked: 0 });
    expect((await dir.membership(ACME, priya.id))?.status).toBe("Removed");
    const off = await call("POST", `ws/people/${owen.id}/offboard`, { transferToId: jordan.id }, casey.cookie); expect(off.status).toBe(202); // an owner: privileged
    expect(body(await call("POST", `ws/approvals/${body<{ id: string }>(off).id}/approve`, { reason: "Leaver confirmed by HR" }, jordan.cookie))).toEqual({ status: "Approved" });
    expect((await dir.membership(ACME, owen.id))?.status).toBe("Removed");
    expect(log("person.offboarded")).toHaveLength(2);
  });
  it("an approved member MFA reset with email set up: the decision commits, then the email goes and is logged", async () => {
    d.mail = MAIL;
    const { jordan, casey, priya } = await team();
    const a = body<{ id: string }>(await call("POST", `ws/people/${priya.id}/mfa-reset`, { checks: [true, true, true], reason: "Lost authenticator device", reasonText: "Phone lost on a trip", ticket: "SEC-12", approverId: casey.id }, jordan.cookie));
    expect(body(await call("POST", `ws/approvals/${a.id}/approve`, { reason: "Identity confirmed by call-back" }, casey.cookie))).toEqual({ status: "Approved" });
    expect(await auth.mfaEnrolled(priya.id)).toBe(false);
    expect(sent.map((m) => m.to)).toEqual(["priya@acme.example"]);
    const at = (action: string) => store.auditLog.findIndex((x) => x.action === action);
    expect(at("email.sent")).toBeGreaterThan(at("person.mfa.reset")); // after the decision's entries
  });
  it("a Trust Center account from before F1-02 (viewers, no people) is brought up to date inside the read: the member check joins it", async () => {
    const { jordan, priya } = await team();
    await ws.tx(actor(jordan), clock, (t) => t.insert("trust-account", "TA-1", { id: "TA-1", company: "Customer Ltd", domain: "acme.example", nda: "Pending", viewers: ["priya@acme.example", "val@customer.example"], access: [], status: "Active" }));
    expect((await call("GET", "ws/data/trust", {}, jordan.cookie)).status).toBe(200);
    const acct = [...ws.rows.values()].find((r) => r.kind === "trust-account")!.data as { people: { key: string; email: string }[] };
    expect(acct.people.map((p) => p.key.slice(0, 2))).toEqual(["u:", "e:"]); expect(acct.people[0].key).toBe(`u:${priya.id}`);
  });
  it("assigning work names a member read before the unit of work: an issue's and a risk's owner, a treatment action's owner", async () => {
    const { jordan, casey, priya } = await team();
    const issue = body<{ id: string }>(await call("POST", "ws/issues", { title: "Backups not tested", sev: "Medium", ownerId: jordan.id }, jordan.cookie)).id;
    expect(body(await call("POST", `ws/issues/${issue}/owner`, { ownerId: priya.id }, jordan.cookie))).toEqual({ owner: "Priya Nair" });
    const risk = body<{ id: string }>(await call("POST", "ws/risks", { title: "Supplier outage", ownerId: jordan.id, l: 3, i: 3 }, jordan.cookie)).id;
    expect((await call("POST", `ws/risks/${risk}/actions`, { text: "Second supplier", ownerId: priya.id, due: "" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/risks/${risk}/owner`, { ownerId: casey.id, reason: "Casey runs supplier management now" }, jordan.cookie)).status).toBe(200);
  });
});
