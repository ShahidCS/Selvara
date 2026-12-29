import { BY_CONTACT } from "./contactOnRecord";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryPlatStore } from "@/server/platstore";
import type { Payments } from "@/server/billing";
import type { NetResponse } from "@/server/integrations/net";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { SecondConnection } from "@/server/connGuard";
import type { Mailer, MailMessage } from "@/server/mail";
import type { AuditRow, Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { testAuthenticator, type TestKey } from "./passkeyHelper";

/* One connection per unit of work in the Admin Console (server/connGuard.ts). The platform store's stand-in holds its connection while a unit
   of work runs, and the in-memory platform decision holds the decision's, as the database does: a directory or platform call (another pool
   connection) made inside either is refused (SecondConnection). Every route here runs with that guard on, and answers as it did before
   the reads moved out: the billing list, finance actions below and above the threshold, rate releases and overrides, and account erasure
   (list, request, approval, cancel, completion). The completion is three steps; a cancellation never meets one half done, and completing
   again after a failure between the steps finishes it. Synthetic people, companies and amounts only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform; let pstore: MemoryPlatStore; let ACME = ""; let OTHER = "";
const feeds: { re: RegExp; res: NetResponse }[] = []; const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
const PAY: Payments = { mode: "test", webhookSecret: "whsec_test", checkout: async () => ({ id: "cs_test_1", url: "https://checkout.stripe.example/c/cs_test_1" }), expire: async () => undefined, refund: async () => "re_test_1" };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); feeds.length = 0; sent.length = 0; KEYS.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); plat = new MemoryPlatform(store, dir); pstore = new MemoryPlatStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("other-co", "Other Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40),
    now: () => clock, pstore, mail: null, payments: PAY, net: async (url: string): Promise<NetResponse> => feeds.find((f) => f.re.test(url))?.res ?? { status: 404, headers: {}, text: "" } };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const used = new Map<string, number>();
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function account(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock });
  if (role === "support") dir.staff.set(id, role); else dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  expect(v.status).toBe(200); return { id, cookie: cookieOf(v) };
}
const KEYS = new Map<string, TestKey>();
async function superAdmin(email: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.staff.set(id, "super");
  const key = await testAuthenticator("app.example.test", ORIGIN);
  const st = (await call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  expect(res.status).toBe(200); KEYS.set(cookieOf(res), key); return { id, name: person, cookie: cookieOf(res) };
}
async function elevate(cookie: string) {
  const ch = await call("POST", "admin/elevation/challenge", {}, cookie);
  const assertion = await KEYS.get(cookie)!.assert((ch.body as { challenge: string }).challenge);
  expect((await call("POST", "admin/elevation", { reason: "Monthly billing run for customers", ticket: "FIN-101", minutes: 60, assertion }, cookie)).status).toBe(200);
}
async function team() {
  const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
  const sam = await account("sam@platform.example", "support", "Sam Hayes"); const jordan = await account("jordan@acme.example", "admin", "Jordan Avery");
  await elevate(dana.cookie); await elevate(ravi.cookie);
  return { dana, ravi, sam, jordan };
}
const body = <T,>(r: Res) => r.body as T;
const log = (a: string) => store.auditLog.filter((x) => x.action === a);
const M = { reason: "Agreed with the customer on the phone", ticket: "FIN-1234" };
const approvals = async (cookie: string) => body<{ id: string; kind: string; status: string }[]>(await call("GET", "admin/approvals", {}, cookie));
const decide = (cookie: string, id: string) => call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the ticket and the details" }, cookie);
function rateFeeds() {
  const day = new Date(clock).toISOString().slice(0, 10);
  feeds.push({ re: /ecb\.europa\.eu/, res: { status: 200, headers: {}, text: `<gesmes:Envelope><Cube><Cube time='${day}'><Cube currency='USD' rate='1.1000'/><Cube currency='GBP' rate='0.8800'/></Cube></Cube></gesmes:Envelope>` } });
  feeds.push({ re: /open\.er-api\.com/, res: { status: 200, headers: {}, text: JSON.stringify({ result: "success", time_last_update_unix: Math.floor(clock / 1000), rates: { USD: 1, PKR: 280, AED: 3.6725, SAR: 3.75, GBP: 0.83, EUR: 0.909 } }) } });
}
/** An invoice for Acme in PKR (live rate 280 per USD). */
async function invoice(cookie: string) {
  rateFeeds(); expect((await call("POST", "admin/rates/refresh", {}, cookie)).status).toBe(200);
  expect((await call("POST", "admin/billing/accounts", { tenantId: ACME, plan: "Professional", cycle: "Monthly", currency: "PKR", country: "PK", method: "Invoice and bank transfer", contactName: "Accounts Team", contactEmail: "accounts@acme.example", address: "1 Test Street", ...M }, cookie)).status).toBe(200);
  expect(body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: new Date(clock).toISOString().slice(0, 10) }, cookie)).issued).toHaveLength(1);
  return body<{ invoices: { id: string; outstanding: number }[] }>(await call("GET", "admin/billing", {}, cookie)).invoices[0];
}
const actorOf = (p: { id: string; name: string }) => ({ id: p.id, name: p.name, ip: "198.51.100.7" });

describe("the guard: the platform store's and the platform decision's stand-ins hold their connection", () => {
  it("a platform or directory call, or another unit of work, inside a platform store unit of work is refused; before or after it, it runs", async () => {
    const { dana } = await team();
    await expect(pstore.tx(actorOf(dana), clock, () => d.plat.companies(dana.id, clock))).rejects.toThrow(/plat\.companies asked for a second database connection inside a platform store unit of work/);
    await expect(pstore.tx(actorOf(dana), clock, () => dir.companiesOf(dana.id))).rejects.toThrow(SecondConnection);
    await expect(pstore.tx(actorOf(dana), clock, () => pstore.tx(actorOf(dana), clock, async () => 1))).rejects.toThrow(/pstore\.tx asked for a second database connection/);
    expect((await d.plat.companies(dana.id, clock)).length).toBe(2);
    expect(await pstore.tx(actorOf(dana), clock, async (t) => (await t.list("billing-account")).length)).toBe(0);
  });
  it("inside the platform decision: the directory is refused; the platform store runs as part of the decision for the person deciding only", async () => {
    const { dana, ravi } = await team();
    const ask = async () => plat.requestApproval(dana.id, { kind: "billing.pricing", title: "Test request", subject: `s${plat.requests.length}`, payload: {}, ttlMs: 3600_000 }, clock, { at: clock, actor: "Dana Whitfield", actorId: dana.id, tenantId: null, action: "approval.billing.pricing.requested", target: "Test request", cat: "Billing", space: "admin", ip: "198.51.100.7" });
    const noLog = (): AuditRow => ({ at: clock, actor: "Ravi Shah", actorId: ravi.id, tenantId: null, action: "test", target: "x", cat: "Billing", space: "admin", ip: "198.51.100.7" });
    const as = { id: ravi.id, role: "super" };
    await expect(plat.decideApproval(as, await ask(), true, "Checked the details", clock, noLog, async () => { await dir.companiesOf(ravi.id); })).rejects.toThrow(/dir\.companiesOf asked for a second database connection inside a platform decision/);
    await expect(plat.decideApproval(as, await ask(), true, "Checked the details", clock, noLog, async () => { await pstore.tx(actorOf(dana), clock, async () => 1); })).rejects.toThrow(SecondConnection); // another person's unit of work
    expect(await plat.decideApproval(as, await ask(), true, "Checked the details", clock, noLog, async () => { await pstore.tx(actorOf(ravi), clock, (t) => t.audit("test.in.decision", "joins the decision", "Billing")); })).toEqual({ ok: true, status: "Approved" });
    expect(log("test.in.decision")).toHaveLength(1);
  });
});

describe("the Admin Console's routes take one connection and answer as before", () => {
  it("the billing list reads the companies before its unit of work", async () => {
    const { dana, sam } = await team();
    const b = body<{ companies: { id: string; ref: string; name: string; status: string; hasAccount: boolean }[]; invoices: unknown[] }>(await call("GET", "admin/billing", {}, sam.cookie));
    expect(b.companies).toEqual([{ id: ACME, ref: "acme-eu", name: "Acme Test Co", status: "Active", hasAccount: false }, { id: OTHER, ref: "other-co", name: "Other Test Co", status: "Active", hasAccount: false }]);
    await invoice(dana.cookie);
    const after = body<{ companies: { id: string; hasAccount: boolean }[]; invoices: unknown[]; accounts: unknown[] }>(await call("GET", "admin/billing", {}, sam.cookie));
    expect(after.companies.find((x) => x.id === ACME)!.hasAccount).toBe(true); expect(after.invoices).toHaveLength(1); expect(after.accounts).toHaveLength(1);
  });
  it("finance: below the threshold at once (200); above it a request made after the unit of work (202), once (409); none without a second super admin (409)", async () => {
    const { dana, ravi } = await team(); const inv = await invoice(dana.cookie);
    const below = await call("POST", `admin/billing/invoices/${inv.id}/credit`, { amount: 28000, ...M }, dana.cookie); // PKR 28,000, about USD 100
    expect(below.status).toBe(200); expect(body<{ id: string; outstanding: number }>(below)).toMatchObject({ id: inv.id, outstanding: inv.outstanding - 2_800_000 });
    const above = await call("POST", `admin/billing/invoices/${inv.id}/markpaid`, M, dana.cookie);
    expect(above.status).toBe(202); const id = body<{ pending: boolean; id: string }>(above).id;
    expect(above.body).toEqual({ pending: true, id }); expect(plat.requests.find((x) => x.id === id)).toMatchObject({ kind: "billing.markpaid", subject: inv.id, status: "Pending" });
    expect(log("approval.billing.markpaid.requested")).toHaveLength(1);
    expect(await call("POST", `admin/billing/invoices/${inv.id}/markpaid`, M, dana.cookie)).toEqual({ status: 409, body: { error: "A request for this item is already waiting for approval." } });
    dir.staff.delete(ravi.id); // no second super admin left
    expect(await call("POST", `admin/billing/invoices/${inv.id}/writeoff`, M, dana.cookie)).toEqual({ status: 409, body: { error: "No other platform super admin can approve this. Add a second one first." } });
    dir.staff.set(ravi.id, "super");
    expect((await decide(ravi.cookie, id)).status).toBe(200); // the approved request applies as before
    expect(body<{ invoices: { status: string }[] }>(await call("GET", "admin/billing", {}, dana.cookie)).invoices[0].status).toBe("Paid");
  });
  it("rates: a held rate's release and an override are requests made after the unit of work (202), once (409); rejecting stays at once", async () => {
    const { dana, ravi } = await team(); rateFeeds(); await call("POST", "admin/rates/refresh", {}, dana.cookie);
    const rel = await call("POST", "admin/rates/GB/release", M, dana.cookie);
    expect(rel.status).toBe(202); expect(rel.body).toEqual({ pending: true, id: body<{ id: string }>(rel).id });
    expect(await call("POST", "admin/rates/GB/release", M, dana.cookie)).toEqual({ status: 409, body: { error: "A request for this item is already waiting for approval." } });
    expect(await call("POST", "admin/rates/GB/override", { currency: "GBP", rate: 0.8, taxType: "VAT", taxRate: 20, taxEffective: "2027-01-01", ...M }, dana.cookie)).toEqual({ status: 400, body: { error: "Resolve the held rate first." } });
    const ov = await call("POST", "admin/rates/AE/override", { currency: "AED", rate: 3.6725, taxType: "VAT", taxRate: 0, taxEffective: "2027-01-01", ...M }, dana.cookie);
    expect(ov.status).toBe(202); expect(plat.requests.find((x) => x.id === body<{ id: string }>(ov).id)).toMatchObject({ kind: "rates.override", subject: "AE" });
    expect((await decide(ravi.cookie, body<{ id: string }>(rel).id)).status).toBe(200);
    expect(body<{ rates: { code: string; status: string }[] }>(await call("GET", "admin/rates", {}, dana.cookie)).rates.find((x) => x.code === "GB")!.status).toBe("Applied");
  });
});

/* EDGE-19: account erasure with the guard on. */
describe("account erasure takes one connection; a completion is never cancelled half done", () => {
  type Row = { userId: string; status: string; person: string; pseudonym: string; due: boolean; completing?: { at: number; by: string } };
  const erasures = async (cookie: string) => body<Row[]>(await call("GET", "admin/erasures", {}, cookie));
  const ask = (cookie: string, email: string) => call("POST", "admin/erasures", { email, reason: "Erasure request from the person by email", ticket: "PRIV-12" }, cookie);
  const makeDue = async (userId: string) => pstore.tx({ id: null, name: "test", ip: "test" }, clock, async (t) => { const r = (await t.get<{ dueAt: number }>("account-erasure", userId))!; await t.update("account-erasure", userId, { ...r.data, dueAt: clock - 1 }, r.version); });
  const cancel = (cookie: string, userId: string) => call("POST", `admin/erasures/${userId}/cancel`, { reason: "The person withdrew the request by email" }, cookie);
  const complete = (cookie: string, userId: string) => call("POST", `admin/erasures/${userId}/complete`, {}, cookie);
  /** Priya left Acme; Dana asks to erase her account and Ravi approves; due now unless `due` is false. */
  async function scheduled(due = true) {
    const t = await team(); const priya = await account("priya@acme.example", "employee", "Priya Nair");
    dir.memberships.find((m) => m.userId === priya.id)!.status = "Removed";
    expect((await ask(t.dana.cookie, "priya@acme.example")).status).toBe(202);
    const a = (await approvals(t.dana.cookie)).find((x) => x.kind === "platform-account-erase" && x.status === "Pending")!;
    expect(await decide(t.ravi.cookie, a.id)).toEqual({ status: 200, body: { status: "Approved" } });
    if (due) await makeDue(priya.id);
    return { ...t, priya, approvalId: a.id };
  }
  it("list, request, approval, cancel and completion answer as before", async () => {
    const { dana, ravi, sam, priya } = await scheduled(false);
    expect(await erasures(sam.cookie)).toEqual([expect.objectContaining({ userId: priya.id, status: "Scheduled", person: "Priya Nair", due: false })]);
    expect(await ask(dana.cookie, "priya@acme.example")).toEqual({ status: 409, body: { error: "An erasure is already scheduled for this account." } });
    expect((await call("GET", "auth/session", {}, priya.cookie)).status).toBe(401); // blocked at once by the approval
    expect(await cancel(dana.cookie, priya.id)).toEqual({ status: 204, body: undefined });
    expect((await erasures(sam.cookie))[0].status).toBe("Cancelled");
    expect((await ask(dana.cookie, "priya@acme.example")).status).toBe(202);
    const a = (await approvals(dana.cookie)).find((x) => x.kind === "platform-account-erase" && x.status === "Pending")!;
    expect((await decide(ravi.cookie, a.id)).status).toBe(200); await makeDue(priya.id);
    const done = await complete(dana.cookie, priya.id); expect(done.status).toBe(200);
    expect(Object.keys(done.body as object).sort()).toEqual(["approvalId", "approvedBy", "completedAt", "completedBy", "dueAt", "email", "pseudonym", "reason", "requestedBy", "result", "scheduledAt", "status", "ticket", "userId"]);
    expect(body<{ status: string; result: object }>(done)).toMatchObject({ status: "Completed", completedBy: "Dana Whitfield", result: { auditEntries: expect.any(Number), records: 0, companies: 1 } });
    expect(await complete(dana.cookie, priya.id)).toEqual({ status: 404, body: { error: "No erasure is scheduled for this account." } }); // once
    expect(await cancel(dana.cookie, priya.id)).toEqual({ status: 404, body: { error: "No erasure is scheduled for this account." } });
    expect(log("privacy.erasure.completed").at(-1)!.target).toMatch(/^Former member · M-[0-9a-f]{8} \(p•••@acme\.example\): \d+ audit entr/);
  });
  it("a cancellation while the completion is under way is refused; the completion finishes", async () => {
    const { dana, ravi, sam, priya } = await scheduled();
    let reached!: () => void; const atErase = new Promise<void>((r) => { reached = r; });
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const erase = plat.erasePerson.bind(plat);
    plat.erasePerson = async (...a) => { reached(); await gate; return erase(...a); };
    const running = complete(dana.cookie, priya.id);
    await atErase; // step 1 committed: the record is marked as being completed
    expect(await erasures(sam.cookie)).toEqual([expect.objectContaining({ status: "Completing", due: true, completing: { at: clock, by: "Dana Whitfield" } })]);
    expect(await cancel(ravi.cookie, priya.id)).toEqual({ status: 409, body: { error: "This erasure is being completed and can no longer be cancelled." } });
    release();
    expect(body<{ status: string }>(await running).status).toBe("Completed");
    expect((await erasures(sam.cookie))[0]).toMatchObject({ status: "Completed" });
    expect(log("privacy.erasure.cancelled")).toHaveLength(0); expect(log("privacy.erasure.completed")).toHaveLength(1);
  });
  it("completing again after a failure once the person was erased finishes it, without erasing twice; the counts are said to be unknown", async () => {
    const { dana, ravi, sam, priya } = await scheduled();
    let erased = 0; const erase = plat.erasePerson.bind(plat); plat.erasePerson = async (...a) => { erased++; return erase(...a); };
    const scrub = auth.scrubUser.bind(auth); let fail = true;
    auth.scrubUser = async (...a) => { if (fail) { fail = false; throw new Error("the sign-in service did not answer"); } return scrub(...a); };
    expect((await complete(dana.cookie, priya.id)).status).toBe(500); // erased, then stopped before it was recorded
    expect((await store.profileById(priya.id))!.status).toBe("Erased");
    const [row] = await erasures(sam.cookie); expect(row).toMatchObject({ status: "Completing", person: row.pseudonym });
    expect((await cancel(ravi.cookie, priya.id)).status).toBe(409); // never Cancelled with the person erased
    const done = await complete(ravi.cookie, priya.id);
    expect(done.status).toBe(200); expect(erased).toBe(1);
    expect(body<Record<string, unknown>>(done)).toMatchObject({ status: "Completed", completedBy: "Ravi Shah", resultNote: expect.stringMatching(/^Completed on a retry: .*counts are not known/) });
    expect(body<Record<string, unknown>>(done).result).toBeUndefined(); expect(body<Record<string, unknown>>(done).completing).toBeUndefined();
    expect(log("privacy.erasure.completed")).toHaveLength(1);
    expect(log("privacy.erasure.completed")[0].target).toMatch(/^Former member · M-[0-9a-f]{8} \(p•••@acme\.example\): completed on a retry; .*counts are not known.*; ticket PRIV-12$/);
    expect(auth.users.get(priya.id)!.email).toBe(`erased-${priya.id.replace(/-/g, "")}@erased.invalid`); // the sign-in account emptied on the retry
  });
  it("completing again after a failure before the erasure erases with the counts", async () => {
    const { dana, sam, priya } = await scheduled();
    const erase = plat.erasePerson.bind(plat); let fail = true;
    plat.erasePerson = async (...a) => { if (fail) { fail = false; throw new Error("connection reset"); } return erase(...a); };
    expect((await complete(dana.cookie, priya.id)).status).toBe(500);
    expect((await store.profileById(priya.id))!.status).toBe("Active"); expect((await erasures(sam.cookie))[0].status).toBe("Completing");
    expect(body<{ status: string; result: { companies: number } }>(await complete(dana.cookie, priya.id))).toMatchObject({ status: "Completed", result: { companies: 1 } });
  });
  it("a refused completion leaves the erasure Scheduled (it can still be cancelled), and nothing is erased", async () => {
    const { dana, sam, priya } = await scheduled();
    dir.memberships.find((m) => m.userId === priya.id)!.status = "Active"; // she joined her company again
    expect(await complete(dana.cookie, priya.id)).toEqual({ status: 409, body: { error: "This person is still an active member of a company. The company offboards them first (People, Offboard), which hands over their work and access." } });
    expect((await erasures(sam.cookie))[0]).toMatchObject({ status: "Scheduled" }); expect((await erasures(sam.cookie))[0].completing).toBeUndefined();
    expect((await store.profileById(priya.id))!.status).toBe("Active");
    expect((await cancel(dana.cookie, priya.id)).status).toBe(204);
  });
  it("BP-028: a suspended member is not erased before their company offboards them: refused at the request, the approval and the completion", async () => {
    const t = await team(); const priya = await account("priya@acme.example", "employee", "Priya Nair"); const m = dir.memberships.find((x) => x.userId === priya.id)!;
    const why = "This person is still a member of a company: their access, or the company, is suspended. The company offboards them first (People, Offboard), which hands over their work and access.";
    m.status = "Suspended"; expect(await ask(t.dana.cookie, "priya@acme.example")).toMatchObject({ status: 409, body: { error: why } });
    m.status = "Removed"; expect((await ask(t.dana.cookie, "priya@acme.example")).status).toBe(202);
    const a = (await approvals(t.dana.cookie)).find((x) => x.kind === "platform-account-erase")!;
    m.status = "Suspended"; expect(await decide(t.ravi.cookie, a.id)).toEqual({ status: 409, body: { error: `${why} Reject this request.` } }); expect(await erasures(t.sam.cookie)).toEqual([]);
  });
  it("BP-028: a completion is refused for a suspended member, and the stand-in for the database refuses it too", async () => {
    const { dana, sam, priya } = await scheduled(); const m = dir.memberships.find((x) => x.userId === priya.id)!; m.status = "Suspended";
    const r = await complete(dana.cookie, priya.id); expect(r.status).toBe(409); expect(body<{ error: string }>(r).error).toMatch(/is suspended\. The company offboards them first/);
    expect((await store.profileById(priya.id))!.status).toBe("Active"); expect((await erasures(sam.cookie))[0]).toMatchObject({ status: "Scheduled" });
    dir.holdsMembership = async () => false; expect((await complete(dana.cookie, priya.id)).status).toBe(409); expect((await store.profileById(priya.id))!.status).toBe("Active");
  });
  it("an approved erasure is refused before anything changes when the person may no longer be erased", async () => {
    const t = await team(); const priya = await account("priya@acme.example", "employee", "Priya Nair");
    dir.memberships.find((m) => m.userId === priya.id)!.status = "Removed";
    expect((await ask(t.dana.cookie, "priya@acme.example")).status).toBe(202);
    const a = (await approvals(t.dana.cookie)).find((x) => x.kind === "platform-account-erase")!;
    dir.memberships.find((m) => m.userId === priya.id)!.status = "Active"; // back in her company before the approval
    const before = store.auditLog.length;
    expect(await decide(t.ravi.cookie, a.id)).toEqual({ status: 409, body: { error: "This person is still an active member of a company. The company offboards them first (People, Offboard), which hands over their work and access. Reject this request." } });
    expect(store.auditLog.length).toBe(before); expect(plat.requests.find((x) => x.id === a.id)).toMatchObject({ status: "Pending", votes: [] });
    expect(await erasures(t.sam.cookie)).toEqual([]); expect(auth.users.get(priya.id)!.banned).toBeFalsy();
    expect((await call("GET", "auth/session", {}, priya.cookie)).status).toBe(200); // her session still runs
    expect((await call("POST", `admin/approvals/${a.id}/approve`, { reason: "Checked the ticket and the details" }, t.dana.cookie)).status).toBe(403); // the requester: refused by the rules first, as before
  });
});

describe("an approved admin-level MFA reset is checked before the decision's transaction", () => {
  const ask = (cookie: string, userId: string, named: string) => call("POST", "admin/mfa/requests", { userId, tenantId: ACME, ...BY_CONTACT, reason: "Lost or replaced phone", details: "Called back on the number on file", ticket: "SEC-77", named }, cookie);
  it("refused before anything changes when the person is no longer an admin or owner; applied as before when they are", async () => {
    const t = await team();
    expect((await ask(t.sam.cookie, t.jordan.id, t.ravi.id)).status).toBe(202);
    const a = (await approvals(t.ravi.cookie)).find((x) => x.kind === "mfa-reset-admin")!;
    dir.memberships.find((m) => m.userId === t.jordan.id)!.role = "employee"; // no longer an admin
    const before = store.auditLog.length;
    expect(await decide(t.ravi.cookie, a.id)).toEqual({ status: 409, body: { error: "Jordan Avery is no longer an admin or owner of Acme Test Co, or a member of it and of another company. Reject this request." } });
    expect(store.auditLog.length).toBe(before); expect(plat.requests.find((x) => x.id === a.id)!.status).toBe("Pending");
    expect(await auth.mfaEnrolled(t.jordan.id)).toBe(true); expect((await call("GET", "auth/session", {}, t.jordan.cookie)).status).toBe(200);
    dir.memberships.find((m) => m.userId === t.jordan.id)!.role = "admin";
    expect(await decide(t.ravi.cookie, a.id)).toEqual({ status: 200, body: { status: "Approved" } });
    expect(await auth.mfaEnrolled(t.jordan.id)).toBe(false); expect((await call("GET", "auth/session", {}, t.jordan.cookie)).status).toBe(401);
    expect(log("mfa.reset.approved").map((x) => x.tenantId)).toEqual([null, ACME]);
  });
  it("with email set up, the person is emailed once the decision has committed: its entry in the company's log waits for no chain lock", async () => {
    const t = await team(); d.mail = MAIL;
    expect((await ask(t.sam.cookie, t.jordan.id, t.ravi.id)).status).toBe(202);
    const a = (await approvals(t.ravi.cookie)).find((x) => x.kind === "mfa-reset-admin")!;
    expect(await decide(t.ravi.cookie, a.id)).toEqual({ status: 200, body: { status: "Approved" } });
    expect(sent.map((m) => m.to)).toEqual(["ravi@platform.example", "jordan@acme.example", "jordan@acme.example"]); // the named approver was asked first (platformNotices.test.ts); the person hears when it was asked for (they are the only admin) and when it was done
    const at = (action: string, tenantId: string | null) => store.auditLog.findLastIndex((x) => x.action === action && x.tenantId === tenantId);
    expect(at("email.sent", ACME)).toBeGreaterThan(at("mfa.reset.approved", ACME)); // in the company's log, after the platform's entry there
    expect(at("email.sent", ACME)).toBeGreaterThan(at("approval.mfa-reset-admin.approved", null)); // and after the decision's own entry
  });
  it("the stand-in models the lock: a platform unit of work that wrote into a company's log refuses that company's entry from another connection", async () => {
    const t = await team(); const ravi = actorOf({ id: t.ravi.id, name: "Ravi Shah" });
    const email = (tenantId: string): AuditRow => ({ at: clock, actor: "Platform", actorId: null, tenantId, action: "email.sent", target: "mfa-reset to j•••@acme.example", cat: "Email", space: "ws", ip: "platform" });
    await expect(pstore.tx(ravi, clock, async (tx) => {
      await tx.audit("test.platform.entry", "into Acme's log", "Authentication", ACME); await tx.audit("test.platform.again", "again: the same unit of work", "Authentication", ACME);
      await store.audit(email(ACME)); // as the store's REST client would: another connection
    })).rejects.toThrow(/store\.audit \(an audit entry for the same company, written on another connection\) asked for a second database connection inside a platform store unit of work/);
    expect(log("test.platform.entry")).toEqual([]); // rolled back
    await pstore.tx(ravi, clock, async (tx) => { await tx.audit("test.platform.entry", "into Acme's log", "Authentication", ACME); await store.audit(email(OTHER)); }); // another company's chain is free
    await store.audit(email(ACME)); expect(log("email.sent").map((x) => x.tenantId)).toEqual([OTHER, ACME]); // once it committed
  });
});
