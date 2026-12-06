import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryPlatStore } from "@/server/platstore";
import type { Payments } from "@/server/billing";
import type { NetResponse } from "@/server/integrations/net";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Mailer, MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { testAuthenticator, type TestKey } from "./passkeyHelper";

/* Owner decisions of 2026-12-05 and 2026-12-06 on the Admin Console's controls, through `handle` as /api runs them, against the in-memory
   stand-ins: every void needs a second elevated super admin (as a write-off); every platform export (the log, the RoPA register, an evidence
   package) is a request a different elevated super admin approves, after which only the requester downloads it, once, within 24 hours; and
   a wrong emailed code on the public Trust Center is recorded like the vendor portal's. A tenant user's role change by platform staff has no
   server action (platform staff never change a company's roles there), so it is covered in the demonstration build only
   (demoSodDecisions.test.ts). Synthetic people, companies, amounts and addresses only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const IP = "198.51.100.7";
const MIN = 60_000; const HOUR = 3_600_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const feeds: { re: RegExp; res: NetResponse }[] = []; const sent: MailMessage[] = [];
const PAY: Payments = { mode: "test", webhookSecret: "whsec_test", checkout: async (inv) => ({ id: `cs_test_${inv.id}`, url: `https://checkout.stripe.example/c/${inv.id}` }), expire: async () => undefined, refund: async () => "re_test_1" };
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
const used = new Map<string, number>(); const KEYS = new Map<string, TestKey>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); KEYS.clear(); feeds.length = 0; sent.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws;
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store), net: async (url: string): Promise<NetResponse> => feeds.find((f) => f.re.test(url))?.res ?? { status: 404, headers: {}, text: "" }, payments: PAY, mail: MAIL } as Deps;
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, cookies: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: IP, cookies: cookie ? { [COOKIE]: cookie } : cookies,
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, (r.body as { error?: string }).error];
const log = (a: string) => store.auditLog.filter((x) => x.action === a);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
/** A company member or a support account (password and an authenticator app). */
async function account(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock });
  if (role === "support") dir.staff.set(id, role); else dir.addMember(ACME, id, role);
  const signIn = async () => {
    const st = await call("POST", "auth/sign-in", { email, password: PW });
    const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) }); expect(v.status).toBe(200);
    return cookieOf(v);
  };
  const who = { id, cookie: await signIn(), again: async () => { who.cookie = await signIn(); } };
  return who;
}
/** A platform super admin (the first sign-in registers the passkey; `again` signs in once more with it, after the idle limit). */
async function superAdmin(email: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.staff.set(id, "super");
  const key = await testAuthenticator("app.example.test", ORIGIN);
  const st = (await call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  KEYS.set(cookieOf(res), key);
  const who = { id, cookie: cookieOf(res), again: async () => {
    const s2 = (await call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
    const r2 = await call("POST", "auth/sign-in/passkey", { ticket: s2.ticket, assertion: await key.assert(s2.challenge) }); expect(r2.status).toBe(200);
    who.cookie = cookieOf(r2); KEYS.set(who.cookie, key);
  } };
  return who;
}
/** An elevation with its passkey step-up (GAP-084). */
async function elevate(cookie: string) {
  const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
  const r = await call("POST", "admin/elevation", { reason: "Monthly billing run for customers", ticket: "FIN-101", minutes: 60, assertion: await KEYS.get(cookie)!.assert(ch.challenge) }, cookie);
  expect(r.status).toBe(200);
}
/** Two elevated super admins, a support account and a company admin. */
async function team() {
  const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
  const sam = await account("sam@platform.example", "support", "Sam Hayes"); const jordan = await account("jordan@acme.example", "admin", "Jordan Avery");
  await elevate(dana.cookie); await elevate(ravi.cookie);
  return { dana, ravi, sam, jordan };
}
/** After the clock moves past the idle limit (15 minutes for platform staff): everyone signs in again, the super admins elevate again. */
async function later(t: Awaited<ReturnType<typeof team>>) {
  await t.dana.again(); await t.ravi.again(); await t.sam.again(); await elevate(t.dana.cookie); await elevate(t.ravi.cookie);
}
type Request = { id: string; kind: string; status: string; block: string | null; title: string };
const requests = async (cookie: string) => body<Request[]>(await call("GET", "admin/approvals", {}, cookie));
const decide = (cookie: string, id: string, decision = "approve", reason = "Checked the ticket and the request") => call("POST", `admin/approvals/${id}/${decision}`, { reason }, cookie);

/* ---------------- 1. every void ---------------- */
const M = { reason: "Agreed with the customer on the phone", ticket: "FIN-1234" };
type Inv = { id: string; status: string; total: number; outstanding: number; currency: string };
const invoices = async (cookie: string) => body<{ invoices: Inv[] }>(await call("GET", "admin/billing", {}, cookie)).invoices;
/** One open invoice of USD 490 (Starter, monthly), far below the USD 1,000 threshold. */
async function smallInvoice(cookie: string) {
  const day = new Date(clock).toISOString().slice(0, 10);
  feeds.push({ re: /ecb\.europa\.eu/, res: { status: 200, headers: {}, text: `<gesmes:Envelope><Cube><Cube time='${day}'><Cube currency='USD' rate='1.1000'/></Cube></Cube></gesmes:Envelope>` } });
  feeds.push({ re: /open\.er-api\.com/, res: { status: 200, headers: {}, text: JSON.stringify({ result: "success", time_last_update_unix: Math.floor(clock / 1000), rates: { USD: 1, EUR: 0.909 } }) } });
  await call("POST", "admin/rates/refresh", {}, cookie);
  expect((await call("POST", "admin/billing/accounts", { tenantId: ACME, plan: "Starter", cycle: "Monthly", currency: "USD", country: "US", method: "Invoice and bank transfer", contactName: "Accounts Team", contactEmail: "accounts@acme.example", address: "1 Test Street", ...M }, cookie)).status).toBe(200);
  expect(body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: day }, cookie)).issued).toHaveLength(1);
  const inv = (await invoices(cookie))[0]; expect([inv.currency, inv.total, inv.status]).toEqual(["USD", 49000, "Open"]); return inv;
}

describe("owner decision 2026-12-06: every void needs a second elevated super admin, as a write-off does", () => {
  it("a void of USD 490 is a request; the requester cannot approve it; another elevated super admin approves and it is applied", async () => {
    const t = await team(); const inv = await smallInvoice(t.dana.cookie);
    const voidIt = (b: Record<string, unknown>, cookie = t.dana.cookie) => call("POST", `admin/billing/invoices/${inv.id}/void`, b, cookie);
    expect((await voidIt({ reason: "Too short", ticket: "FIN-1234" })).status).toBe(400); // the write-off rules: 15 characters and a ticket
    expect((await voidIt({ reason: M.reason })).status).toBe(400);
    expect((await voidIt(M, t.sam.cookie)).status).toBe(403); // support reads only
    const r = await voidIt(M); expect(r.status).toBe(202); expect(body<{ pending: boolean }>(r).pending).toBe(true);
    expect((await invoices(t.dana.cookie))[0].status).toBe("Open"); // nothing changes until it is approved
    expect(log("approval.billing.void.requested")).toHaveLength(1); expect(log("invoice.void.applied")).toEqual([]);
    const ap = (await requests(t.ravi.cookie)).find((a) => a.kind === "billing.void" && a.status === "Pending")!;
    expect(ap.title).toMatch(new RegExp(`^Void 490\\.00 USD on ${inv.id} `));
    expect((await requests(t.dana.cookie)).find((a) => a.id === ap.id)!.block).not.toBeNull(); // the requester is told why not
    expect((await decide(t.dana.cookie, ap.id)).status).toBe(403); // never the requester
    expect((await decide(t.sam.cookie, ap.id)).status).toBe(403); // never support
    expect(err(await decide(t.ravi.cookie, ap.id, "approve", "ok"))).toEqual([400, "Give a reason of at least 10 characters."]);
    expect((await decide(t.ravi.cookie, ap.id)).status).toBe(200);
    expect((await invoices(t.dana.cookie))[0].status).toBe("Void");
    expect(log("approval.billing.void.approved")).toHaveLength(1);
    const applied = log("invoice.void.applied"); expect(applied.map((x) => x.tenantId)).toEqual([null, ACME]); // the platform log and the company's own
    expect(applied.every((x) => x.target.includes(`approved (${ap.id}); by requested by Dana Whitfield; approved by Ravi Shah`))).toBe(true);
    expect((await voidIt(M)).status).toBe(409); // already void
  });
  it("a rejected void leaves the invoice open; a void request nobody decides expires after 24 hours", async () => {
    const t = await team(); const inv = await smallInvoice(t.dana.cookie);
    expect((await call("POST", `admin/billing/invoices/${inv.id}/void`, M, t.dana.cookie)).status).toBe(202);
    const ap = (await requests(t.ravi.cookie)).find((a) => a.kind === "billing.void")!;
    expect((await decide(t.ravi.cookie, ap.id, "reject", "Not agreed with the customer")).status).toBe(200);
    expect((await invoices(t.dana.cookie))[0].status).toBe("Open"); expect(log("approval.billing.void.rejected")).toHaveLength(1);
    expect((await call("POST", `admin/billing/invoices/${inv.id}/void`, M, t.dana.cookie)).status).toBe(202);
    const next = (await requests(t.ravi.cookie)).find((a) => a.kind === "billing.void" && a.status === "Pending")!;
    clock += 24 * HOUR + MIN; await later(t);
    expect(err(await decide(t.ravi.cookie, next.id))).toEqual([409, "Request has expired."]);
    expect(log("approval.billing.void.expired")).toHaveLength(1); expect((await invoices(t.ravi.cookie))[0].status).toBe("Open");
  });
});

/* ---------------- 3. platform exports ---------------- */
const REASON = "Quarterly evidence for the external auditor";
const ask = (cookie: string, b: Record<string, unknown>) => call("POST", "admin/audit/export-requests", { reason: REASON, ...b }, cookie);
const download = (cookie: string, id: string) => call("POST", `admin/audit/export-requests/${id}/download`, {}, cookie);
type Exp = { id: string; status: string; mine: boolean; approvedBy: string | null; downloadUntil: number | null; download: string | null; requestedBy: string; reason: string };
const exportsOf = async (cookie: string) => body<Exp[]>(await call("GET", "admin/audit/export-requests", {}, cookie));
const today = () => new Date(clock).toISOString().slice(0, 10);

describe("owner decision 2026-12-05: platform exports need a second elevated super admin, then one download by the requester", () => {
  it("asking: what, the days or the format, and a reason; one open request per person and export; nothing leaves on asking", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    expect(err(await ask(dana.cookie, { what: "ropa", format: "csv" }))).toEqual([409, expect.stringMatching(/^No other platform super admin can approve this\./)]);
    const ravi = await superAdmin("ravi@platform.example", "Ravi Shah"); void ravi;
    const sam = await account("sam@platform.example", "support", "Sam Hayes"); const jordan = await account("jordan@acme.example", "admin", "Jordan Avery");
    expect(err(await ask(sam.cookie, { what: "everything" }))).toEqual([400, "Choose what to export: the platform log, the RoPA register or an evidence package."]);
    expect(err(await ask(sam.cookie, { what: "ropa", format: "xlsx" }))).toEqual([400, "Choose JSON or CSV."]);
    expect(err(await ask(sam.cookie, { what: "log", from: "2027-01-10", to: "2027-01-01" }))).toEqual([400, "The first day must be on or before the last day."]);
    expect(err(await ask(sam.cookie, { what: "package", from: today(), to: today(), reason: "short" }))).toEqual([400, "Give a reason of at least 10 characters."]);
    expect(err(await ask(sam.cookie, { what: "ropa", format: "csv", reason: "" }))).toEqual([400, "Give a reason of at least 10 characters."]);
    expect((await ask(jordan.cookie, { what: "ropa", format: "csv" })).status).toBe(403); // company members never
    expect(log("approval.platform-audit-export.requested")).toEqual([]);
    const r = await ask(sam.cookie, { what: "log", from: today(), to: today() }); expect(r.status).toBe(202); // support asks, no elevation
    expect(err(await ask(sam.cookie, { what: "log", from: today(), to: today() }))).toEqual([409, "You already asked for this export. It is waiting for approval."]);
    expect((await ask(dana.cookie, { what: "log", from: today(), to: today() })).status).toBe(202); // another person may ask for the same
    const req = log("approval.platform-audit-export.requested");
    expect(req).toHaveLength(2); expect(req[0]).toMatchObject({ actor: "Sam Hayes", tenantId: null, target: `Export the platform log, ${today()} to ${today()} (UTC), CSV; reason: ${REASON} (${body<{ id: string }>(r).id})` });
    expect(log("adminlog.exported")).toEqual([]); expect(log("platform.export.downloaded")).toEqual([]);
  });

  it("the requester never approves their own export; support never approves; the approver must be elevated; a decision needs a reason", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const sam = await account("sam@platform.example", "support", "Sam Hayes");
    await elevate(dana.cookie);
    const id = body<{ id: string }>(await ask(dana.cookie, { what: "ropa", format: "json" })).id;
    expect((await decide(dana.cookie, id)).status).toBe(403); // the requester, elevated: never
    expect((await decide(sam.cookie, id)).status).toBe(403); // support
    expect(err(await decide(ravi.cookie, id))).toEqual([403, expect.stringMatching(/elevat/i)]); // not elevated
    await elevate(ravi.cookie);
    expect(err(await decide(ravi.cookie, id, "approve", "fine"))).toEqual([400, "Give a reason of at least 10 characters."]);
    expect((await download(dana.cookie, id)).status).toBe(409); // still waiting
    expect((await decide(ravi.cookie, id)).status).toBe(200);
    expect(log("approval.platform-audit-export.approved")).toEqual([expect.objectContaining({ actor: "Ravi Shah" })]);
  });

  it("once approved only the requester downloads it, once, within 24 hours; the file's own entry and the download are recorded", async () => {
    const t = await team();
    for (let i = 0; i < 3; i++) await store.audit({ at: clock - i * MIN, actor: "Platform job", action: "platform.test.entry", target: `#${i}`, cat: "System", space: "admin", ip: "system" });
    const id = body<{ id: string }>(await ask(t.sam.cookie, { what: "log", from: today(), to: today() })).id;
    expect(err(await download(t.sam.cookie, id))).toEqual([409, "This export is waiting for a second platform super admin to approve it."]);
    expect((await exportsOf(t.sam.cookie)).find((x) => x.id === id)).toMatchObject({ status: "Pending", mine: true, download: null, reason: REASON });
    expect((await decide(t.ravi.cookie, id)).status).toBe(200);
    const mine = (await exportsOf(t.sam.cookie)).find((x) => x.id === id)!;
    expect(mine).toMatchObject({ status: "Approved", approvedBy: "Ravi Shah", download: "Ready", downloadUntil: clock + 24 * HOUR });
    expect((await exportsOf(t.dana.cookie)).find((x) => x.id === id)).toMatchObject({ mine: false, download: null }); // others never see it as theirs
    expect(err(await download(t.dana.cookie, id))).toEqual([403, "Only the person who asked for this export can download it."]);
    expect(err(await download(t.ravi.cookie, id))).toEqual([403, "Only the person who asked for this export can download it."]); // the approver neither
    expect((await download(t.jordan.cookie, id)).status).toBe(403);
    expect(log("adminlog.exported")).toEqual([]);
    const before = store.auditLog.length;
    const r = await download(t.sam.cookie, id); expect(r.status).toBe(200);
    const file = body<{ what: string; entries: { target: string }[]; chainHead: { n: number; hash: string } }>(r);
    expect(file.what).toBe("log"); expect(file.entries.map((e) => e.target)).toEqual(expect.arrayContaining(["#0", "#1", "#2"])); expect(file.chainHead.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(store.auditLog.length).toBe(before + 2);
    expect(log("adminlog.exported")).toEqual([expect.objectContaining({ actor: "Sam Hayes", tenantId: null, target: expect.stringMatching(new RegExp(`^\\d+ entries, ${today()} to ${today()} \\(UTC\\), CSV; chain head \\d+ [0-9a-f]{16}$`)) })]);
    expect(log("platform.export.downloaded")).toEqual([expect.objectContaining({ actor: "Sam Hayes", tenantId: null, ip: IP,
      target: `Export the platform log, ${today()} to ${today()} (UTC), CSV (${id}); requested by Sam Hayes; approved by Ravi Shah` })]);
    expect(err(await download(t.sam.cookie, id))).toEqual([409, "This export was already downloaded. Ask again for another copy."]); // once
    expect((await exportsOf(t.sam.cookie)).find((x) => x.id === id)!.download).toBe("Downloaded");
    expect(log("adminlog.exported")).toHaveLength(1);
    // the same export again is a new request
    expect((await ask(t.sam.cookie, { what: "log", from: today(), to: today() })).status).toBe(202);
  });

  it("the RoPA register and an evidence package go the same way, each recorded with its own entry when made", async () => {
    const t = await team();
    const ropa = body<{ id: string }>(await ask(t.sam.cookie, { what: "ropa", format: "csv" })).id;
    const pkg = body<{ id: string }>(await ask(t.dana.cookie, { what: "package", from: today(), to: today() })).id;
    expect((await decide(t.ravi.cookie, ropa)).status).toBe(200); expect((await decide(t.ravi.cookie, pkg)).status).toBe(200);
    expect(log("ropa.exported")).toEqual([]); expect(log("evidence.package.generated")).toEqual([]);
    const a = body<{ what: string; format: string; activities: unknown[] }>(await download(t.sam.cookie, ropa));
    expect(a).toMatchObject({ what: "ropa", format: "csv" }); expect(a.activities).toHaveLength(17);
    expect(log("ropa.exported")).toEqual([expect.objectContaining({ actor: "Sam Hayes", target: "17 activities, CSV" })]);
    const b = body<{ what: string; id: string; fileName: string; content: string }>(await download(t.dana.cookie, pkg));
    expect(b.what).toBe("package"); expect(b.fileName).toBe(`${b.id}.json`); expect(JSON.parse(b.content)).toMatchObject({ package: b.id, generatedBy: "Dana Whitfield" });
    expect(log("evidence.package.generated")).toEqual([expect.objectContaining({ actor: "Dana Whitfield", target: expect.stringMatching(new RegExp(`^${b.id}: `)) })]);
    expect(log("platform.export.downloaded").map((x) => x.actor)).toEqual(["Sam Hayes", "Dana Whitfield"]);
  });

  it("the download window ends 24 hours after the approval, and nothing is made then", async () => {
    const t = await team();
    const id = body<{ id: string }>(await ask(t.sam.cookie, { what: "ropa", format: "json" })).id;
    clock += 2 * HOUR; await later(t); expect((await decide(t.ravi.cookie, id)).status).toBe(200); const approvedAt = clock;
    clock = approvedAt + 24 * HOUR - MIN; await t.sam.again(); expect((await exportsOf(t.sam.cookie)).find((x) => x.id === id)!.download).toBe("Ready");
    clock = approvedAt + 24 * HOUR;
    expect(err(await download(t.sam.cookie, id))).toEqual([410, "The download window ended 24 hours after the approval. Ask for the export again."]);
    expect((await exportsOf(t.sam.cookie)).find((x) => x.id === id)!.download).toBe("Window ended");
    expect(log("ropa.exported")).toEqual([]); expect(log("platform.export.downloaded")).toEqual([]);
  });

  it("a request nobody decides expires after 24 hours (recorded); a rejected or withdrawn one is never downloaded", async () => {
    const t = await team();
    const late = body<{ id: string }>(await ask(t.sam.cookie, { what: "ropa", format: "csv" })).id;
    clock += 24 * HOUR + MIN; await later(t);
    expect((await exportsOf(t.sam.cookie)).find((x) => x.id === late)!.status).toBe("Expired");
    expect(log("approval.platform-audit-export.expired")).toEqual([expect.objectContaining({ target: expect.stringContaining(late) })]);
    expect(err(await decide(t.ravi.cookie, late))).toEqual([409, "Request has expired."]);
    expect(err(await download(t.sam.cookie, late))).toEqual([409, "This export request was expired. Ask again."]);
    // rejected
    const no = body<{ id: string }>(await ask(t.sam.cookie, { what: "ropa", format: "csv" })).id;
    expect((await decide(t.ravi.cookie, no, "reject", "No audit is planned this quarter")).status).toBe(200);
    expect(err(await download(t.sam.cookie, no))).toEqual([409, "This export request was rejected. Ask again."]);
    expect(log("approval.platform-audit-export.rejected")).toHaveLength(1);
    // withdrawn: only by the requester (support too, without elevation)
    const w = body<{ id: string }>(await ask(t.sam.cookie, { what: "ropa", format: "json" })).id;
    expect((await call("POST", `admin/audit/export-requests/${w}/withdraw`, {}, t.dana.cookie)).status).toBe(403);
    expect((await call("POST", `admin/audit/export-requests/${w}/withdraw`, {}, t.sam.cookie)).status).toBe(200);
    expect(log("approval.platform-audit-export.withdrawn")).toHaveLength(1);
    expect(err(await decide(t.ravi.cookie, w))).toEqual([409, "Request is withdrawn."]);
    expect((await download(t.sam.cookie, w)).status).toBe(409);
    expect((await call("POST", "admin/audit/export-requests/not-a-uuid/download", {}, t.sam.cookie)).status).toBe(404);
    expect(log("ropa.exported")).toEqual([]);
  });

  it("is checked again at approval: a requester who is no longer platform staff cannot have the export approved", async () => {
    const t = await team();
    const id = body<{ id: string }>(await ask(t.sam.cookie, { what: "ropa", format: "csv" })).id;
    dir.staff.delete(t.sam.id);
    expect(err(await decide(t.ravi.cookie, id))).toEqual([409, "Sam Hayes is no longer platform staff. Reject this request."]);
    expect(log("approval.platform-audit-export.approved")).toEqual([]);
    expect((await decide(t.ravi.cookie, id, "reject", "The requester left the platform team")).status).toBe(200);
  });
});

/* ---------------- 4. wrong Trust Center codes ---------------- */
const EMAIL = "buyer@customer.example";
const sys = (): Actor => ({ id: "", name: "Test", role: "admin", tenantId: ACME, ip: IP });
async function publicPage() {
  const s = { chatbot: true, blocked: [], unblocked: {}, publicPage: { on: true, name: "Acme Test Co", ref: "acme-eu", since: "2027-01-01", by: "Jordan Avery" } };
  await ws.tx(sys(), clock, async (t) => { const cur = await t.get("trust-settings", "settings"); if (cur) await t.update("trust-settings", "settings", s, cur.version); else await t.insert("trust-settings", "settings", s); });
}
const codeOf = () => /is (\d{6})/.exec(sent[sent.length - 1].text)![1];

describe("owner decision 2026-12-05: a wrong emailed code on the public Trust Center is recorded, as on the vendor portal", () => {
  it("each wrong code against the live code is recorded (attempt n of 5); the fifth ends the code; never the code, only the masked address", async () => {
    await publicPage();
    // no code was sent to this address: a try writes nothing
    expect((await call("POST", "trust-public/acme-eu/verify", { email: "someone@customer.example", code: "123456" })).status).toBe(400);
    expect(log("trust.visitor.code_failed")).toEqual([]);
    expect((await call("POST", "trust-public/acme-eu/code", { email: EMAIL })).status).toBe(200); const good = codeOf();
    const wrong = String((Number(good) + 1) % 1_000_000).padStart(6, "0");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (let i = 1; i <= 4; i++) expect(err(await call("POST", "trust-public/acme-eu/verify", { email: EMAIL, code: wrong }))).toEqual([400, "That code did not work."]);
      expect(err(await call("POST", "trust-public/acme-eu/verify", { email: EMAIL, code: wrong }))).toEqual([400, "Too many wrong codes. Ask for a new one."]);
      expect(err(await call("POST", "trust-public/acme-eu/verify", { email: EMAIL, code: good }))).toEqual([400, "That code has expired. Ask for a new one."]); // the fifth ended it
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((x) => x.includes("trust-public.code.failed"));
      expect(lines).toHaveLength(5);
      expect(lines.every((x) => !x.includes(EMAIL) && !x.includes(wrong) && JSON.parse(x).subject.length === 16)).toBe(true); // a keyed hash, never the address
    } finally { warn.mockRestore(); }
    const failed = log("trust.visitor.code_failed");
    expect(failed.map((x) => x.target)).toEqual([1, 2, 3, 4].map((n) => `Public page: emailed code not accepted (attempt ${n} of 5)`)
      .concat("Public page: emailed code not accepted (attempt 5 of 5); that code no longer works, a new one is needed"));
    expect(failed.every((x) => x.tenantId === ACME && x.actorId === null && /^Visitor \S+@customer\.example$/.test(x.actor) && !x.actor.includes("buyer@") && x.ip === IP)).toBe(true);
    expect(store.auditLog.some((x) => x.target.includes(wrong) || x.target.includes(good) || x.target.includes(EMAIL) || x.actor.includes(EMAIL))).toBe(false); // neither code, nor the address
    // a new code: one wrong try, then the right one
    clock += MIN; await call("POST", "trust-public/acme-eu/code", { email: EMAIL }); const next = codeOf();
    await call("POST", "trust-public/acme-eu/verify", { email: EMAIL, code: String((Number(next) + 1) % 1_000_000).padStart(6, "0") });
    expect((await call("POST", "trust-public/acme-eu/verify", { email: EMAIL, code: next })).status).toBe(200);
    expect(log("trust.visitor.code_failed").map((x) => x.target.slice(-16))).toEqual(["(attempt 1 of 5)", "(attempt 2 of 5)", "(attempt 3 of 5)", "(attempt 4 of 5)", "ew one is needed", "(attempt 1 of 5)"]);
    expect(log("trust.visitor.verified")).toHaveLength(1);
  });
});
