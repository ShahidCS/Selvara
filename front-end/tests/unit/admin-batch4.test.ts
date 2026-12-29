import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";

/* Security batch 4 of docs/rbac-gap-report.md through `handle`, as /api runs them, against the in-memory stand-ins (the database half is
   proven in tests/db, migration 0022): GAP-077, closing a company. Two elevated platform super admins (never the same one) close it; it is
   suspended at once, its admins and owners may only read and export for 30 days, two super admins can cancel meanwhile, and afterwards the
   daily purge job deletes its workspace, people, settings, files and audit log, keeping billing. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const CRON = "c".repeat(40); const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform; let files: MemoryFileStore; let ACME = ""; let OTHER = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  plat = new MemoryPlatform(store, dir); files = new MemoryFileStore();
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("globex-eu", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files, site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock, cronSecret: CRON, pstore: new MemoryPlatStore(store) };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, headers: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", ...headers } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T,>(r: Res) => r.body as T;
/** WS3: the audit log's exports need a fresh step-up (an authenticator code with the password), used once. */
const su = async (email: string, cookie: string) => body<{ token: string }>(await call("POST", "me/step-up", { purpose: "export:auditlog", method: "totp", password: PW, code: await code(email) }, cookie)).token;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, role: string, name: string, tenant = ACME) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "super") dir.staff.set(id, role); else dir.addMember(tenant, id, role);
  return id;
}
async function signIn(email: string): Promise<Res> {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  if (st.status !== 200) return st;
  return call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
}
async function member(email: string, role: string, name: string, tenant = ACME) { const id = await person(email, role, name, tenant); return { id, cookie: cookieOf(await signIn(email)) }; }
/** A platform super admin with a passkey, elevated through the passkey step-up (GAP-084). */
async function superAdmin(email: string, name: string) {
  const id = await person(email, "super", name); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const me = { id, cookie: cookieOf(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) })), elevate: async () => {
    const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, me.cookie)).challenge;
    expect((await call("POST", "admin/elevation", { reason: "End of contract for a customer", ticket: "OPS-77", minutes: 60, assertion: await key.assert(ch) }, me.cookie)).status).toBe(200);
  }, /** Signs in again with the passkey (after days have passed) and elevates. */ again: async () => {
    const s2 = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
    me.cookie = cookieOf(await call("POST", "auth/sign-in/passkey", { ticket: s2.ticket, assertion: await key.assert(s2.challenge) })); await me.elevate();
  } };
  return me;
}
const REASON = { reason: "Contract ended on the agreed date, export offered", ticket: "OPS-77" };
const requests = async (cookie: string) => body<{ id: string; kind: string; status: string; block: string | null }[]>(await call("GET", "admin/approvals", {}, cookie));
const decide = (cookie: string, id: string, decision: string) => call("POST", `admin/approvals/${id}/${decision}`, { reason: "Checked the contract end and the ticket" }, cookie);
const cron = () => call("GET", "cron/purge", {}, undefined, { authorization: `Bearer ${CRON}` });
const closures = async (cookie: string) => body<{ tenantId: string; status: string; exportUntil: number; msLeft: number; previousStatus: string }[]>(await call("GET", "admin/closures", {}, cookie));

async function setup() {
  const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const eli = await superAdmin("eli@platform.example", "Eli Brandt");
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
  const gus = await member("gus@globex.example", "admin", "Gus Ortega", OTHER);
  // workspace content with a file, and a billing account and invoice the platform keeps
  await d.ws.tx({ id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, clock, async (t) => {
    await t.insert("evidence", "EV-1", { id: "EV-1", name: "Badge export", files: [{ name: "badges.pdf", path: `${ACME}/EV/badges.pdf` }] });
    await t.audit("evidence.added", "Badge export");
  });
  await files.put(`${ACME}/EV/badges.pdf`, new Uint8Array([1, 2, 3]), "application/pdf");
  await d.pstore!.tx({ id: null, name: "Test", ip: "system" }, clock, async (t) => {
    await t.insert("billing-account", ACME, ACME, { id: ACME, plan: "Professional" });
    await t.insert("billing-invoice", "INV-1001", ACME, { id: "INV-1001", tenantId: ACME, total: 120000 });
  });
  return { dana, eli, jordan, priya, gus };
}
/** Dana asks, Eli approves: the closure opens. */
async function close(p: Awaited<ReturnType<typeof setup>>) {
  await p.dana.elevate(); await p.eli.elevate();
  const asked = await call("POST", "admin/closures", { ref: "acme-eu", ...REASON }, p.dana.cookie); expect(asked.status).toBe(202);
  const id = body<{ id: string }>(asked).id;
  expect((await decide(p.dana.cookie, id, "approve")).status).toBe(403); // never one's own request
  expect((await decide(p.eli.cookie, id, "approve")).body).toEqual({ status: "Approved" });
  return id;
}

describe("closing a company: four eyes, suspended at once, 30 days of read and export for its admins (GAP-077)", () => {
  it("needs a live elevation and a second super admin; the requester can never approve", async () => {
    const p = await setup();
    expect((await call("POST", "admin/closures", { ref: "acme-eu", ...REASON }, p.dana.cookie)).status).toBe(403); // not elevated
    await p.dana.elevate();
    expect((await call("POST", "admin/closures", { ref: "acme-eu", reason: "short", ticket: "OPS-77" }, p.dana.cookie)).status).toBe(400);
    const id = body<{ id: string }>(await call("POST", "admin/closures", { ref: "acme-eu", ...REASON }, p.dana.cookie)).id;
    expect((await call("POST", "admin/closures", { ref: "acme-eu", ...REASON }, p.dana.cookie)).status).toBe(409); // one open request
    expect((await requests(p.dana.cookie)).find((x) => x.id === id)!.block).toMatch(/own request/i);
    expect((await decide(p.dana.cookie, id, "approve")).status).toBe(403);
    expect((await decide(p.eli.cookie, id, "approve")).status).toBe(403); // Eli is not elevated
    expect(dir.companies.get(ACME)!.status).toBe("Active");
    await p.eli.elevate();
    expect((await decide(p.eli.cookie, id, "approve")).body).toEqual({ status: "Approved" });
    expect(dir.companies.get(ACME)!.status).toBe("Suspended");
    const listed = body<{ id: string; closing: boolean }[]>(await call("GET", "admin/companies", {}, p.dana.cookie)); expect(listed.filter((x) => x.closing).map((x) => x.id)).toEqual([ACME]); // its row leads to the closure
    const c = (await closures(p.dana.cookie)).find((x) => x.tenantId === ACME)!;
    expect(c).toMatchObject({ status: "Window", previousStatus: "Active" }); expect(c.exportUntil - c.msLeft).toBe(clock);
    expect(log("platform.company.closing")).toHaveLength(1); expect(log("tenant.closing")[0].tenantId).toBe(ACME);
  });

  it("members lose access; admins and owners may read and export only, until the window ends", async () => {
    const p = await setup(); await close(p);
    expect((await call("GET", "ws/data/auditlog", {}, p.priya.cookie)).status).toBe(401); // an employee's session ends
    expect((await signIn("priya@acme.example")).status).toBe(409); // and cannot sign in
    expect((await call("GET", "ws/data/auditlog", {}, p.jordan.cookie)).status).toBe(200); // the admin reads
    expect((await call("POST", "ws/auditlog/exports", { format: "json", stepUp: await su("jordan@acme.example", p.jordan.cookie) }, p.jordan.cookie)).status).toBe(200); // and exports
    const write = await call("POST", "ws/answer-library", { q: "Encryption at rest?", a: "Yes" }, p.jordan.cookie);
    expect(write.status).toBe(403); expect(err(write)).toMatch(/^This company is closing\. Until .* UTC its admins and owners can only read and export its data; its admins can also decide a flagged export and place a legal hold\.$/);
    const again = await signIn("jordan@acme.example"); expect(again.status).toBe(200); // a new sign-in in the window
    const until = (await closures(p.dana.cookie)).find((x) => x.tenantId === ACME)!.exportUntil;
    expect(body<{ closing?: { exportUntil: number } }>(again).closing?.exportUntil).toBe(until);
    expect((await call("GET", "ws/data/auditlog", {}, p.gus.cookie)).status).toBe(200); // another company is untouched
    clock = until + 1000;
    expect((await call("GET", "ws/data/auditlog", {}, cookieOf(again))).status).toBe(401); // the window ended
    expect((await signIn("jordan@acme.example")).status).toBe(409);
  });

  it("in the window a different company admin decides a flagged export, so a document or a table can leave; nothing else opens", async () => {
    const p = await setup(); const casey = await member("casey@acme.example", "admin", "Casey Morgan"); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    const key = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_"); // synthetic, built at run time
    expect((await call("POST", "ws/controls", { title: `Rotate ${key}`, domain: "Governance", ownerId: owen.id }, p.jordan.cookie)).status).toBe(200);
    expect((await call("POST", "ws/commitments", { name: "Backup report", detail: `Sent with ${key}`, type: "Contractual", due: "2027-06-30" }, p.jordan.cookie)).status).toBe(200);
    await close(p);
    const decideFlag = (cookie: string, id: string, decision: string) => call("POST", `ws/export-flags/${id}/${decision}`, { note: "A test key, already revoked" }, cookie);
    const flagged = (r: Res) => { expect([r.status, body<{ code?: string }>(r).code], JSON.stringify(r.body)).toEqual([403, "EXPORT_FLAGGED"]); return body<{ flags: { id: string }[] }>; };
    const newest = async () => body<{ flags: { id: string; status: string }[] }>(await call("GET", "ws/export-settings", {}, casey.cookie)).flags.find((f) => f.status === "Pending")!.id;
    const told = (userId: string) => store.notices.filter((n) => n.userId === userId && /EXF-/.test(n.text)).at(-1)!.text;
    for (const run of [() => call("POST", "ws/exports", { action: "controls.soa.exported" }, p.jordan.cookie), () => call("POST", "ws/exports/commitments", { format: "csv" }, p.jordan.cookie)]) {
      flagged(await run()); const id = await newest();
      expect(told(casey.id)).toMatch(new RegExp(`^Review ${id}: .* Allow it once or refuse it\\.$`)); // what the window allows, and no more
      const own = await decideFlag(p.jordan.cookie, id, "allow"); expect(own.status).toBe(403); expect(err(own)).toMatch(/your own|another company admin/i);
      expect((await decideFlag(owen.cookie, id, "allow")).status).toBe(403); // not a company admin
      for (const other of ["block-person", "block-company"]) { const no = await decideFlag(casey.cookie, id, other); expect(no.status).toBe(403); expect(err(no)).toMatch(/^This company is closing/); }
      expect((await decideFlag(casey.cookie, id, "allow")).status).toBe(200); expect((await run()).status).toBe(200);
      flagged(await run()); expect((await decideFlag(casey.cookie, await newest(), "refuse")).status).toBe(200); // allowed once
      expect(told(p.jordan.id)).toMatch(/refused your .* export .*While the company is closing its records cannot be changed\. Contact Casey Morgan if you still need the export\.$/);
    }
    expect(err(await call("POST", "ws/export-flags/unblock", { scope: "company", reason: "The records were cleaned" }, casey.cookie))).toMatch(/^This company is closing/);
    expect(err(await call("POST", "ws/controls", { title: "Another", domain: "Governance" }, casey.cookie))).toMatch(/^This company is closing/);
  });
  it("a block in force when the closure starts stays in force: a flagged export is refused at once, for everyone", async () => {
    const p = await setup(); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const key = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_"); // synthetic, built at run time
    expect((await call("POST", "ws/commitments", { name: "Backup report", detail: `Sent with ${key}`, type: "Contractual", due: "2027-06-30" }, p.jordan.cookie)).status).toBe(200);
    const run = (cookie: string) => call("POST", "ws/exports/commitments", { format: "csv" }, cookie); const status = (r: Res) => body<{ flag: { id: string; status: string } }>(r).flag;
    const first = status(await run(p.jordan.cookie)); expect(first.status).toBe("Pending");
    expect((await call("POST", `ws/export-flags/${first.id}/block-company`, {}, casey.cookie)).status).toBe(200);
    await close(p);
    for (const cookie of [p.jordan.cookie, casey.cookie]) expect(status(await run(cookie)).status).toBe("Blocked-company");
    expect((await call("POST", `ws/export-flags/${status(await run(p.jordan.cookie)).id}/allow`, {}, casey.cookie)).status).toBe(400); // decided already
    expect((await call("POST", "ws/export-flags/unblock", { scope: "company", reason: "The records were cleaned" }, casey.cookie)).status).toBe(403);
  });
  it("BP-010: a legal hold refuses the closure when it is asked for and when it is approved, and both screens show it", async () => {
    const p = await setup(); await p.dana.elevate(); await p.eli.elevate();
    const hold = (kind: string) => call("POST", `team/retention/${kind}/hold`, { reason: "Litigation hold, matter 12" }, p.jordan.cookie);
    const ask = () => call("POST", "admin/closures", { ref: "acme-eu", ...REASON }, p.dana.cookie);
    const id = body<{ id: string }>(await ask()).id; // asked for before any hold
    expect((await hold("evidence")).status).toBe(200); expect((await hold("audit")).status).toBe(200);
    const row = body<{ id: string; holds?: string[] }[]>(await call("GET", "admin/approvals", {}, p.eli.cookie)).find((x) => x.id === id)!;
    expect(row.holds).toEqual(["Audit logs", "Control evidence"]); expect(JSON.stringify(row)).not.toContain("matter 12"); // never the reason
    const no = await decide(p.eli.cookie, id, "approve");
    expect(no.status).toBe(409); expect(err(no)).toMatch(/^Acme Test Co is under a legal hold \(Audit logs, Control evidence\)\. .*Reject this request/);
    expect(dir.companies.get(ACME)!.status).toBe("Active"); expect(await closures(p.dana.cookie)).toEqual([]);
    expect((await decide(p.eli.cookie, id, "reject")).body).toEqual({ status: "Rejected" });
    const again = await ask(); expect(again.status).toBe(409); expect(err(again)).toBe("Acme Test Co is under a legal hold (Audit logs, Control evidence). It cannot be closed until its admins release the hold.");
    const list = body<{ ref: string; holds: string[] }[]>(await call("GET", "admin/companies", {}, p.dana.cookie));
    expect(list.map((x) => [x.ref, x.holds]).sort()).toEqual([["acme-eu", ["Audit logs", "Control evidence"]], ["globex-eu", []]]);
    dir.companies.get(ACME)!.status = "Suspended"; expect(err(await ask())).toMatch(/release the hold\. The company is suspended: reactivate it first, so its admins can sign in\.$/);
    dir.companies.get(ACME)!.status = "Active";
    // a period without a hold (what a released hold can leave) does not refuse
    dir.retention.set(ACME, { audit: { months: 96 } }); expect((await ask()).status).toBe(202);
  });
  it("BP-010: a hold placed in the export window stops the deletion until it is released, and the closure can still be cancelled", async () => {
    const p = await setup(); await close(p);
    expect((await call("POST", "team/retention/audit/hold", { reason: "Regulator asked to keep it" }, p.jordan.cookie)).status).toBe(200);
    expect((await call("POST", "team/retention/audit/release", { reason: "Regulator asked to keep it" }, p.jordan.cookie)).status).toBe(403); // placing only
    expect((await call("POST", "team/retention/audit", { months: 120, reason: "Longer than before" }, p.jordan.cookie)).status).toBe(403);
    clock += 31 * DAY; await p.dana.again(); await p.eli.again();
    const run = body<{ companiesDeleted: number; closuresRefused: string[] }>(await cron());
    expect(run.companiesDeleted).toBe(0); expect(run.closuresRefused).toHaveLength(1);
    expect(dir.memberships.some((m) => m.tenantId === ACME)).toBe(true); expect(store.auditLog.some((x) => x.tenantId === ACME)).toBe(true);
    expect((await closures(p.dana.cookie)).find((x) => x.tenantId === ACME)).toMatchObject({ status: "Window", due: true, holds: ["Audit logs"] });
    // the window has ended, so the admins have no access: cancelling (four eyes) is still possible while the hold stops the deletion
    const cancel = body<{ id: string }>(await call("POST", `admin/closures/${ACME}/cancel`, REASON, p.dana.cookie)).id;
    expect((await decide(p.eli.cookie, cancel, "approve")).body).toEqual({ status: "Approved" });
    expect(dir.companies.get(ACME)!.status).toBe("Active");
  });
  it("BP-010: once the hold is released the deletion runs", async () => {
    const p = await setup(); await close(p);
    dir.retention.set(ACME, { audit: { hold: { by: "Jordan Avery", byId: p.jordan.id, at: clock, reason: "Regulator asked to keep it" } } });
    clock += 31 * DAY; expect(body<{ companiesDeleted: number }>(await cron()).companiesDeleted).toBe(0);
    dir.retention.set(ACME, {}); expect(body<{ companiesDeleted: number }>(await cron()).companiesDeleted).toBe(1);
  });

  it("a suspension or reactivation never runs over an open closure; only its cancellation (four eyes) gives access back", async () => {
    const p = await setup(); await close(p);
    expect((await call("POST", "admin/companies/acme-eu/reactivate", { reason: "Customer renewed the contract" }, p.dana.cookie)).status).toBe(409);
    const cid = body<{ id: string }>(await call("POST", `admin/closures/${ACME}/cancel`, { reason: "Customer renewed the contract after all", ticket: "OPS-78" }, p.eli.cookie)).id;
    expect((await decide(p.eli.cookie, cid, "approve")).status).toBe(403); // the requester again
    expect((await decide(p.dana.cookie, cid, "approve")).body).toEqual({ status: "Approved" });
    expect(dir.companies.get(ACME)!.status).toBe("Active");
    expect((await closures(p.dana.cookie)).find((x) => x.tenantId === ACME)!.status).toBe("Cancelled");
    expect((await signIn("priya@acme.example")).status).toBe(200);
    clock += 31 * DAY;
    expect(body<{ companiesDeleted: number }>(await cron()).companiesDeleted).toBe(0); // nothing to delete
    expect(dir.memberships.some((m) => m.tenantId === ACME)).toBe(true);
  });

  it("after 30 days the purge job deletes the workspace, people, files and audit log, keeps billing, writes the platform entry first; a rerun changes nothing", async () => {
    const p = await setup(); await close(p);
    clock += 29 * DAY;
    expect(body<{ companiesDeleted: number }>(await cron()).companiesDeleted).toBe(0); // still in the window
    expect(dir.memberships.some((m) => m.tenantId === ACME)).toBe(true);
    clock += 1 * DAY + 1000; await p.eli.again();
    expect((await call("POST", `admin/closures/${ACME}/cancel`, REASON, p.eli.cookie)).status).toBe(409); // too late to cancel
    const before = store.auditLog.filter((x) => x.tenantId === ACME).length; expect(before).toBeGreaterThan(0);
    const run = body<{ companiesDeleted: number }>(await cron()); expect(run.companiesDeleted).toBe(1);
    expect(dir.companies.get(ACME)!.status).toBe("Closed");
    expect([...(d.ws as MemoryWsStore).rows.values()].filter((r) => r.tenantId === ACME)).toEqual([]);
    expect(dir.memberships.filter((m) => m.tenantId === ACME)).toEqual([]);
    expect(store.auditLog.filter((x) => x.tenantId === ACME)).toEqual([]);
    expect(files.files.has(`${ACME}/EV/badges.pdf`)).toBe(false);
    const order = store.auditLog.filter((x) => !x.tenantId && x.action.startsWith("platform.company.delet")).map((x) => x.action);
    expect(order).toEqual(["platform.company.deleting", "platform.company.deleted"]);
    expect(log("platform.company.deleted")[0].target).toMatch(/^acme-eu \(Acme Test Co\): 1 workspace record\(s\), 2 membership\(s\).*billing kept$/);
    const kept = await d.pstore!.tx({ id: null, name: "Test", ip: "system" }, clock, async (t) => [(await t.list("billing-account")).length, (await t.list("billing-invoice")).length], { read: true });
    expect(kept).toEqual([1, 1]);
    expect((await closures(p.eli.cookie)).find((x) => x.tenantId === ACME)!.status).toBe("Deleted");
    expect(dir.memberships.some((m) => m.tenantId === OTHER)).toBe(true); // another company is untouched
    expect(body<{ companiesDeleted: number }>(await cron()).companiesDeleted).toBe(0); // idempotent
    expect(log("platform.company.deleted")).toHaveLength(1);
    expect((await signIn("jordan@acme.example")).status).toBe(409); // nobody can work in it any more
  });
});
