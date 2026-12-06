import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Mailer, MailMessage } from "@/server/mail";
import type { Payments } from "@/server/billing";
import { billingStop } from "@/server/billing";
import { CLOSURE_REC } from "@/server/closure";
import { VCOOKIE } from "@/server/visitor";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { REAUTH_MS } from "@/lib/accountSecurity";
import { testAuthenticator } from "./passkeyHelper";

/* The approved follow-ups of security batch 4 through `handle`, as /api runs them, against the in-memory stand-ins, a stand-in mailer, webhook
   sender and payment provider (nothing leaves the test):
   1. a vendor portal contact's authenticator reset, four eyes (a company admin asks, a different admin or owner approves, never the requester);
   2. while a company is closing (its closure's export window) the vendor portal, the public Trust Center, Trust Center documents for members
      outside administration, the company's API keys and its webhooks are not available; cancelling the closure gives them back;
   3. billing stops for a closing company (no invoice, no payment link) and starts again when the closure is cancelled.
   Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = []; const posts: string[] = []; const checkouts: string[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
const PAY: Payments = { mode: "test", webhookSecret: "whsec_test", checkout: async (inv, amount) => { checkouts.push(`${inv.id}:${amount}`); return { id: `cs_test_${checkouts.length}`, url: `https://checkout.example.test/c/${checkouts.length}` }; }, expire: async () => undefined, refund: async () => "re_test_1" };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; posts.length = 0; checkouts.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    mail: MAIL, payments: PAY, pstore: new MemoryPlatStore(store),
    hooks: { resolve: async (u) => ({ url: new URL(u), address: "203.0.113.10", family: 4 }), post: async (_t, b) => { posts.push(b); return { status: 200, ms: 5 }; } } };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookies: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", ...headers } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
const cookieOf = (r: Res, name = COOKIE) => ({ [name]: r.cookies![0].match(new RegExp(`${name}=([^;]*)`))![1] });
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, c: cookieOf(v) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const last = () => sent[sent.length - 1];
const reauth = async (c: Record<string, string>) => expect((await call("POST", "me/reauth", { password: PW }, c)).status).toBe(204);

/* ---------- the vendor portal: a contact invited by email who signs in with an authenticator app ---------- */
const EMAIL = "contact@vendor.example";
const tokenOf = (m: MailMessage) => /#t=([A-Za-z0-9_-]+)/.exec(m.text)![1];
const codeOf = (m: MailMessage) => /code for .* is (\d{6})/.exec(m.text)![1];
async function invite(admin: { c: Record<string, string> }) {
  await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, admin.c);
  const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, admin.c)).vendors[0].id;
  const q = body<{ id: string }>(await call("POST", `ws/vendors/${vendorId}/questionnaire/email`, { email: EMAIL }, admin.c));
  return { qid: q.id, token: tokenOf(last()) };
}
/** The link and the emailed code: a portal session with the second step still to give. */
async function emailed(token: string) {
  await call("POST", "vendor-portal/verify-email", { token, email: EMAIL });
  const r = await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: codeOf(last()) }); expect(r.status).toBe(200);
  return { mfa: body<{ mfa: string }>(r).mfa, c: cookieOf(r, VCOOKIE) };
}
/** Adds an authenticator app in a pending session: the signed-in session, the app's secret and the recovery codes. */
async function enrol(s: { c: Record<string, string> }) {
  const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, s.c));
  const ok = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(en.secret, clock) }, s.c); expect(ok.status).toBe(200);
  return { c: cookieOf(ok, VCOOKIE), secret: en.secret, codes: body<{ recoveryCodes: string[] }>(ok).recoveryCodes };
}
const mfaRecord = () => [...(d.ws as MemoryWsStore).rows.values()].find((r) => r.kind === "vendor-mfa")!.data as { secret: string; codes: unknown[]; gen?: number };
type Ap = { id: string; kind: string; status: string; requestedBy: string };
const vendorApprovals = async (c: Record<string, string>) => body<{ approvals: Ap[]; portalContacts: { email: string; mfa: boolean; resetPending: string | null }[] }>(await call("GET", "ws/data/vendors", {}, c));
const pendingReset = async (c: Record<string, string>) => (await vendorApprovals(c)).approvals.find((a) => a.kind === "vendor.portal.mfa-reset" && a.status === "Pending")!;

describe("follow-up 1: a vendor contact's authenticator reset, four eyes", () => {
  async function team() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Lin");
    const olive = await member("olive@acme.example", "owner", "Olive Grant"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    const q = await invite(jordan);
    return { jordan, casey, olive, priya, ...q };
  }

  it("a company admin asks with a reason and the password confirmed; a different admin approves; the key and recovery codes go, every open session ends, the contact is emailed", async () => {
    const t = await team();
    const signedIn = await enrol(await emailed(t.token)); // session A: signed in with the app
    expect((await call("GET", "vendor-portal/questionnaire", {}, signedIn.c)).status).toBe(200);
    const pending = await emailed(t.token); expect(pending.mfa).toBe("challenge"); // session B: the emailed code only
    expect((await vendorApprovals(t.jordan.c)).portalContacts).toEqual([{ email: EMAIL, vendors: ["Example Vendor Ltd"], mfa: true, resetPending: null }]);

    const ask = (c: Record<string, string>, b: Record<string, unknown> = { email: EMAIL, reason: "Lost the phone and the recovery codes" }) => call("POST", "ws/vendor-contacts/mfa-reset", b, c);
    expect(err(await ask(t.olive.c))).toMatch(/admin/); // an owner approves, never asks
    expect((await ask(t.priya.c)).status).toBe(403); // no Vendors module
    expect((await ask(t.jordan.c, { email: EMAIL, reason: "lost" })).status).toBe(400); // a reason of at least 10 characters
    clock += REAUTH_MS + 1000; // the sign-in no longer counts as a recent password
    expect(err(await ask(t.jordan.c))).toBe("Confirm your password first.");
    await reauth(t.jordan.c);
    expect((await ask(t.jordan.c, { email: "someone@vendor.example", reason: "Lost the phone and the recovery codes" })).status).toBe(404); // not a contact of the company
    const asked = await ask(t.jordan.c); expect(asked.status).toBe(200);
    expect(log("vendor.portal.mfa.reset_requested")[0].target).toMatch(/^Vendor contact c•••@vendor\.example \(Example Vendor Ltd\); reason: Lost the phone and the recovery codes; request /);
    expect((await ask(t.jordan.c)).status).toBe(400); // one open request per contact
    expect(mfaRecord().secret).not.toBe(""); // nothing happens before the approval

    const a = await pendingReset(t.casey.c); expect(a.requestedBy).toBe("Jordan Avery");
    expect((await call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked with the vendor by phone" }, t.jordan.c)).status).toBe(403); // never the requester
    expect(err(await call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked with the vendor by phone" }, t.casey.c))).toBe("Confirm your password first.");
    await reauth(t.casey.c);
    expect(body(await call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked with the vendor by phone" }, t.casey.c))).toEqual({ status: "Approved" });

    const rec = mfaRecord(); expect(rec.secret).toBe(""); expect(rec.codes).toEqual([]);
    expect(log("vendor.portal.mfa.reset_approved")[0].target).toMatch(/requested by Jordan Avery; approved by Casey Lin; request /);
    expect(log("vendor.portal.mfa.reset")[0].target).toMatch(/authenticator app and recovery codes removed, open portal sessions ended/);
    const mail = last(); expect(mail.to).toBe(EMAIL); expect(mail.subject).toMatch(/reset your authenticator app/);
    expect(mail.text).not.toContain(signedIn.secret); expect(mail.text).not.toContain(signedIn.codes[0]); expect(mail.text).not.toMatch(/otpauth|https?:/);
    // no open portal session survives: the signed-in one and the one still at the second step both end
    expect((await call("GET", "vendor-portal/questionnaire", {}, signedIn.c)).status).toBe(401);
    expect((await call("POST", "vendor-portal/mfa/verify", { code: await totpAt(signedIn.secret, clock + 30_000) }, pending.c)).status).toBe(401);
    // the old recovery codes are gone too; the next sign-in adds an app again
    const again = await emailed(t.token); expect(again.mfa).toBe("enroll");
    expect((await call("POST", "vendor-portal/mfa/verify", { code: signedIn.codes[1], recovery: true }, again.c)).status).toBe(409);
    const fresh = await enrol(again); expect((await call("GET", "vendor-portal/questionnaire", {}, fresh.c)).status).toBe(200);
    expect((await vendorApprovals(t.jordan.c)).portalContacts[0]).toMatchObject({ mfa: true, resetPending: null });
  });

  it("an owner may decide; a rejection changes nothing and is in the log; a contact without an app has nothing to reset", async () => {
    const t = await team();
    const first = await emailed(t.token); expect(first.mfa).toBe("enroll");
    await reauth(t.jordan.c);
    expect(err(await call("POST", "ws/vendor-contacts/mfa-reset", { email: EMAIL, reason: "Lost the phone and the recovery codes" }, t.jordan.c))).toMatch(/no authenticator app yet/);
    const s = await enrol(first);
    expect((await call("POST", "ws/vendor-contacts/mfa-reset", { email: EMAIL, reason: "Lost the phone and the recovery codes" }, t.jordan.c)).status).toBe(200);
    const a = await pendingReset(t.olive.c);
    expect(body(await call("POST", `ws/four-eyes/${a.id}/reject`, { reason: "The vendor did not confirm the request" }, t.olive.c))).toEqual({ status: "Rejected" });
    expect(log("vendor.portal.mfa.reset_rejected")[0].target).toMatch(/; reason: The vendor did not confirm the request$/);
    expect(mfaRecord().secret).not.toBe(""); expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(200);
    // asked again, the owner approves (with the password confirmed)
    await call("POST", "ws/vendor-contacts/mfa-reset", { email: EMAIL, reason: "Lost the phone and the recovery codes" }, t.jordan.c);
    await reauth(t.olive.c);
    expect(body(await call("POST", `ws/four-eyes/${(await pendingReset(t.olive.c)).id}/approve`, { reason: "Confirmed with the vendor by phone" }, t.olive.c))).toEqual({ status: "Approved" });
    expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(401);
  });
});

/* ---------- a closing company ---------- */
/** The company's closure record as the platform keeps it (server/closure.ts): Window while the export window is open, Cancelled afterwards. */
async function closure(status: "Window" | "Cancelled") {
  await d.pstore!.tx({ id: null, name: "Test", ip: "system" }, clock, async (t) => {
    const cur = await t.get(CLOSURE_REC, ACME); const data = { tenantId: ACME, ref: "acme-eu", name: "Acme Test Co", status, exportUntil: clock + 30 * DAY };
    if (cur) await t.update(CLOSURE_REC, ACME, data, cur.version); else await t.insert(CLOSURE_REC, ACME, ACME, data);
  });
}
const NA = "This is not available.";

describe("follow-up 2: while a company is closing, nothing outside the workspace speaks for it", () => {
  it("the vendor portal refuses every step and every questionnaire route; cancelling the closure gives it back", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const q = await invite(jordan);
    const s = await enrol(await emailed(q.token)); const p = await emailed(q.token);
    await closure("Window");
    for (const [path, b, c] of [["vendor-portal/open", { token: q.token }, {}], ["vendor-portal/verify-email", { token: q.token, email: EMAIL }, {}], ["vendor-portal/verify-code", { token: q.token, email: EMAIL, code: "123456" }, {}],
      ["vendor-portal/mfa/verify", { code: "123456" }, p.c], ["vendor-portal/mfa/enroll", {}, p.c], ["vendor-portal/draft", { items: {} }, s.c], ["vendor-portal/submit", {}, s.c]] as const) {
      const r = await call("POST", path, b as Record<string, unknown>, c as Record<string, string>); expect(r.status, path).toBe(403); expect(err(r), path).toBe(NA);
    }
    const file = await handle(d, { method: "POST", path: ["vendor-portal", "files", "G1"], body: { name: "policy.pdf" }, raw: new TextEncoder().encode("%PDF-1.4 test"), ip: "198.51.100.7", cookies: s.c,
      headers: { origin: ORIGIN, "content-type": "application/octet-stream", "user-agent": "Mozilla/5.0 Chrome/140" } });
    expect(file.status).toBe(403); expect(err(file)).toBe(NA);
    const g = await call("GET", "vendor-portal/questionnaire", {}, s.c); expect(g.status).toBe(403); expect(err(g)).toBe(NA);
    await closure("Cancelled");
    expect((await call("POST", "vendor-portal/open", { token: q.token })).status).toBe(200);
    expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(200);
  });

  it("the public Trust Center, Trust Center documents for members outside administration, API keys and webhooks are not available", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Lin");
    const vera = await member("vera@acme.example", "viewer", "Vera Holt");
    // an API key, and an approved webhook for new issues
    const key = body<{ full: string }>(await call("POST", "ws/api-keys", { label: "Reporting", scope: "Read", days: 30 }, jordan.c)).full;
    const v1 = () => call("GET", "v1/issues", {}, {}, { authorization: `Bearer ${key}` });
    const w = body<{ id: string }>(await call("POST", "ws/webhooks", { url: "https://hooks.example.com/grc", events: ["issue.created"] }, jordan.c));
    const hook = body<{ approvals: Ap[] }>(await call("GET", "ws/data/api", {}, casey.c)).approvals.find((a) => a.kind === "api.webhook" && a.status === "Pending")!;
    expect((await call("POST", `ws/four-eyes/${hook.id}/approve`, { reason: "Our SIEM endpoint, checked" }, casey.c)).status).toBe(200);
    expect((await call("POST", `ws/webhooks/${w.id}/secret`, {}, jordan.c)).status).toBe(200);
    const issue = (title: string) => call("POST", "ws/issues", { title, ownerId: jordan.id }, jordan.c);
    // before: everything answers
    expect((await v1()).status).toBe(200); await issue("Before the closure"); expect(posts).toHaveLength(1);
    expect(err(await call("GET", "trust-public/acme-eu"))).toBe("This Trust Center is not public.");
    expect((await call("POST", "ws/trust/questions", { q: "Do you encrypt data at rest?" }, vera.c)).status).toBe(200);
    expect((await call("GET", "files/trust/TR-404/TR-404/download", {}, vera.c)).status).toBe(404);

    await closure("Window");
    const api = await v1(); expect(api.status).toBe(403); expect(err(api)).toBe(NA);
    await issue("During the closure"); expect(posts).toHaveLength(1); // nothing delivered
    expect(body<{ error: string }>(await call("POST", `ws/webhooks/${w.id}/test`, {}, jordan.c)).error).toBe("Not available"); expect(posts).toHaveLength(1);
    for (const [m, path, b] of [["GET", "trust-public/acme-eu", {}], ["POST", "trust-public/acme-eu/code", { email: "buyer@customer.example" }], ["POST", "trust-public/acme-eu/requests", { reason: "Vendor review for our audit" }],
      ["POST", "trust-public/acme-eu/nda", {}], ["GET", "trust-public/acme-eu/files/TR-1/download", {}]] as const) {
      const r = await call(m, path, b as Record<string, unknown>); expect(r.status, path).toBe(403); expect(err(r), path).toBe("This Trust Center is not available.");
    }
    for (const [m, path, b] of [["GET", "files/trust/TR-404/TR-404/download", {}], ["POST", "ws/trust/questions", { q: "Do you encrypt data at rest?" }], ["POST", "ws/trust/nda", {}], ["POST", "ws/trust/access-requests", { reason: "Needed for our vendor review" }]] as const) {
      const r = await call(m, path, b as Record<string, unknown>, vera.c); expect(r.status, path).toBe(403); expect(err(r), path).toBe(NA);
    }
    expect((await call("GET", "files/trust/TR-404/TR-404/download", {}, jordan.c)).status).toBe(404); // administration is not refused here

    await closure("Cancelled"); // everything comes back
    expect((await v1()).status).toBe(200); await issue("After the cancellation"); expect(posts).toHaveLength(2);
    expect(err(await call("GET", "trust-public/acme-eu"))).toBe("This Trust Center is not public.");
    expect((await call("POST", "ws/trust/questions", { q: "Do you encrypt data at rest?" }, vera.c)).status).toBe(200);
  });

  it("an ordinary suspension (no closure) also stops the vendor portal, open sessions included; reactivation gives it back (owner decision)", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const key = body<{ full: string }>(await call("POST", "ws/api-keys", { label: "Reporting", scope: "Read", days: 30 }, jordan.c)).full;
    const q = await invite(jordan); const s = await enrol(await emailed(q.token)); const p = await emailed(q.token);
    dir.companies.get(ACME)!.status = "Suspended"; // no closure record
    for (const [path, b, c] of [["vendor-portal/open", { token: q.token }, {}], ["vendor-portal/verify-email", { token: q.token, email: EMAIL }, {}], ["vendor-portal/verify-code", { token: q.token, email: EMAIL, code: "123456" }, {}],
      ["vendor-portal/mfa/verify", { code: "123456" }, p.c], ["vendor-portal/mfa/enroll", {}, p.c], ["vendor-portal/mfa/confirm", { code: "123456" }, p.c], ["vendor-portal/draft", { items: {} }, s.c], ["vendor-portal/submit", {}, s.c]] as const) {
      const r = await call("POST", path, b as Record<string, unknown>, c as Record<string, string>); expect(r.status, path).toBe(403); expect(err(r), path).toBe(NA);
    }
    const g = await call("GET", "vendor-portal/questionnaire", {}, s.c); expect(g.status).toBe(403); expect(err(g)).toBe(NA);
    // the public Trust Center and the API answer as for an unknown company; members lose access (unchanged)
    expect(err(await call("GET", "trust-public/acme-eu"))).toBe("This Trust Center is not public.");
    expect((await call("GET", "v1/issues", {}, {}, { authorization: `Bearer ${key}` })).status).toBe(401);
    expect((await call("GET", "ws/data/vendors", {}, jordan.c)).status).toBe(401);
    // a company whose status is anything but Active is refused (deny by default)
    dir.companies.get(ACME)!.status = "Closed";
    expect(err(await call("POST", "vendor-portal/open", { token: q.token }))).toBe(NA);
    dir.companies.get(ACME)!.status = "Active"; // reactivated
    expect((await call("POST", "vendor-portal/open", { token: q.token })).status).toBe(200);
    expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(200);
  });
});

/* ---------- billing: two elevated super admins close the company (server/closure.ts) ---------- */
async function superAdmin(email: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.staff.set(id, "super");
  const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const c = cookieOf(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }));
  const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, c)).challenge;
  expect((await call("POST", "admin/elevation", { reason: "Month-end billing for the customers", ticket: "FIN-77", minutes: 60, assertion: await key.assert(ch) }, c)).status).toBe(200);
  return { id, c };
}
const M = { reason: "Agreed with the customer on the phone", ticket: "FIN-1234" };
const decideAdmin = (c: Record<string, string>, id: string) => call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the contract end and the ticket" }, c);
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("follow-up 3: billing stops for a closing or closed company", () => {
  it("no new invoice and no payment link during the closure (refusals audited, issued invoices kept); a cancelled closure bills again", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const eli = await superAdmin("eli@platform.example", "Eli Brandt");
    expect((await call("POST", "admin/billing/accounts", { tenantId: ACME, plan: "Professional", cycle: "Monthly", currency: "USD", country: "US", method: "Invoice and bank transfer", contactName: "Accounts Team", contactEmail: "accounts@acme.example", address: "1 Test Street", ...M }, dana.c)).status).toBe(200);
    const first = body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: day(clock) }, dana.c)).issued; expect(first).toHaveLength(1);
    // the closure: Dana asks, Eli approves
    const cl = body<{ id: string }>(await call("POST", "admin/closures", { ref: "acme-eu", reason: "Contract ended on the agreed date, export offered", ticket: "OPS-77" }, dana.c)).id;
    expect(body(await decideAdmin(eli.c, cl))).toEqual({ status: "Approved" });
    const during = body<{ issued: string[]; skipped: string[] }>(await call("POST", "admin/billing/issue", { upTo: day(clock + 31 * DAY) }, dana.c));
    expect(during.issued).toEqual([]); expect(during.skipped).toEqual(["acme-eu: the company is closing"]);
    expect(log("invoice.refused")[0].target).toBe(`acme-eu: no invoice issued up to ${day(clock + 31 * DAY)}, the company is closing; requested by Dana Whitfield`);
    const link = await call("POST", `admin/billing/invoices/${first[0]}/payment-link/create`, {}, dana.c);
    expect(link.status).toBe(409); expect(err(link)).toMatch(/^Billing has stopped for this company/); expect(checkouts).toEqual([]);
    expect(log("invoice.payment_link.refused")).toHaveLength(1);
    const kept = await d.pstore!.tx({ id: null, name: "Test", ip: "system" }, clock, (t) => t.list("billing-invoice"), { read: true }); expect(kept.map((x) => x.id)).toEqual(first);
    // cancelled (Eli asks, Dana approves): billing as before
    const cc = body<{ id: string }>(await call("POST", `admin/closures/${ACME}/cancel`, { reason: "Customer renewed the contract after all", ticket: "OPS-78" }, eli.c)).id;
    expect(body(await decideAdmin(dana.c, cc))).toEqual({ status: "Approved" });
    expect(body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: day(clock + 31 * DAY) }, dana.c)).issued).toHaveLength(1);
    expect((await call("POST", `admin/billing/invoices/${first[0]}/payment-link/create`, {}, dana.c)).status).toBe(200);
  });

  it("an ordinary suspension stops billing too (refusals audited, issued invoices and corrections kept); reactivation bills again (owner decision)", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const eli = await superAdmin("eli@platform.example", "Eli Brandt");
    expect((await call("POST", "admin/billing/accounts", { tenantId: ACME, plan: "Professional", cycle: "Monthly", currency: "USD", country: "US", method: "Invoice and bank transfer", contactName: "Accounts Team", contactEmail: "accounts@acme.example", address: "1 Test Street", ...M }, dana.c)).status).toBe(200);
    const first = body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: day(clock) }, dana.c)).issued; expect(first).toHaveLength(1);
    // suspended (Dana asks, Eli approves); no closure
    const sid = body<{ id: string }>(await call("POST", "admin/companies/acme-eu/suspend", { reason: "Unpaid invoices for three months" }, dana.c)).id;
    expect(body(await decideAdmin(eli.c, sid))).toEqual({ status: "Approved" }); expect(dir.companies.get(ACME)!.status).toBe("Suspended");
    const during = body<{ issued: string[]; skipped: string[] }>(await call("POST", "admin/billing/issue", { upTo: day(clock + 31 * DAY) }, dana.c));
    expect(during.issued).toEqual([]); expect(during.skipped).toEqual(["acme-eu: the company is suspended"]);
    expect(log("invoice.refused")[0].target).toBe(`acme-eu: no invoice issued up to ${day(clock + 31 * DAY)}, the company is suspended; requested by Dana Whitfield`);
    const link = await call("POST", `admin/billing/invoices/${first[0]}/payment-link/create`, {}, dana.c);
    expect(link.status).toBe(409); expect(err(link)).toMatch(/^Billing has stopped for this company/); expect(checkouts).toEqual([]);
    expect(log("invoice.payment_link.refused")[0].target).toMatch(/: the company is suspended; requested by Dana Whitfield$/);
    // corrections on an issued invoice stay allowed (a small credit, by one elevated super admin)
    expect((await call("POST", `admin/billing/invoices/${first[0]}/credit`, { amount: "10", ...M }, dana.c)).status).toBe(200);
    // reactivated (Eli asks, Dana approves): billing as before
    const rid = body<{ id: string }>(await call("POST", "admin/companies/acme-eu/reactivate", { reason: "Customer paid the outstanding invoices" }, eli.c)).id;
    expect(body(await decideAdmin(dana.c, rid))).toEqual({ status: "Approved" }); expect(dir.companies.get(ACME)!.status).toBe("Active");
    expect(body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: day(clock + 31 * DAY) }, dana.c)).issued).toHaveLength(1);
    expect((await call("POST", `admin/billing/invoices/${first[0]}/payment-link/create`, {}, dana.c)).status).toBe(200);
  });

  it("a closed (deleted) company is never billed again", async () => {
    await d.pstore!.tx({ id: null, name: "Test", ip: "system" }, clock, async (t) => {
      await t.insert(CLOSURE_REC, ACME, ACME, { tenantId: ACME, status: "Deleted" });
      expect(await billingStop(t, ACME)).toBe("the company is closed");
      await t.update(CLOSURE_REC, ACME, { tenantId: ACME, status: "Cancelled" }, 1);
      expect(await billingStop(t, ACME)).toBeNull();
      expect(await billingStop(t, ACME, "Active")).toBeNull();
      expect(await billingStop(t, ACME, "Suspended")).toBe("the company is suspended");
      expect(await billingStop(t, ACME, "Closed")).toBe("the company is closed");
      expect(await billingStop(t, ACME, null)).toBe("the company is not active"); // not listed: deny by default
    });
  });
});
