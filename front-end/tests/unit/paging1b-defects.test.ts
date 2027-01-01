import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, WS_LIST_LIMIT, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { SWEEP_MAX } from "@/server/ws/common";
import { actsAs } from "@/server/ws/delegation";
import { REVIEW_MAX } from "@/server/ws/access";
import { SNAPSHOT_MAX } from "@/server/ws/risk";
import { drainOutbox } from "@/server/trustpublic";
import type { Mailer, MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* Paging phase 1b: the remaining correctness-critical checks and sweeps no longer depend on the store's list limit (the oldest 5,000 records
   of a kind). Each test fills a kind past the limit with older records and makes the record that matters the newest (record #5,001), then
   checks the rule through `handle`, as /api runs it: the Trust Center's limits, unsubscribe and update emails (every subscriber, continued
   across runs); evidence requests' overdue, reminder and one-open rules; access review and register snapshot populations (complete or
   refused); control status from tests, the manual-status rule and Pass evidence; uniqueness and one-open rules; and the sweeps (each
   touching only what is due, at most SWEEP_MAX a request, continued by the next). Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const CRON = "c".repeat(40); const HOUR = 3600_000; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
let onSend: () => void = () => undefined;
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); onSend(); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; onSend = () => undefined;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws; ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, mail: MAIL, cronSecret: CRON };
});
afterEach(() => { vi.useRealTimers(); });
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, cookies: Record<string, string> = {}, headers: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : cookies,
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", ...headers } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
type Who = { id: string; name: string; cookie: string };
async function member(email: string, role: string, name: string): Promise<Who> {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const row = (kind: string, id: string) => ws.rows.get(`${ACME}\u0000${kind}\u0000${id}`);
const dataOf = <T,>(kind: string, id: string) => row(kind, id)!.data as T;
/** Seeds `n` records of `kind` straight into the stand-in, all older than anything the test does next (so they fill the list's limit). */
function fill(kind: string, n: number, make: (i: number) => Record<string, unknown>, prefix = "OLD") {
  const base = clock - 365 * DAY;
  for (let i = 1; i <= n; i++) { const id = `${prefix}-${i}`; ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data: { id, ...make(i) }, version: 1, created: base + i }); }
}
/** One record, created now: the newest of its kind (the one past the list's limit). */
function newest(kind: string, id: string, data: Record<string, unknown>) { clock += 1; ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data: { id, ...data }, version: 1, created: clock }); }
const sys = (): Actor => ({ id: "", name: "Test", role: "admin", tenantId: ACME, ip: "198.51.100.7" });
const listed = async (kind: string) => (await ws.tx(sys(), clock, (t) => t.list(kind))).map((x) => x.id);

/* ---------------- Trust Center ---------------- */
const SETTINGS = (on = true) => ({ chatbot: true, blocked: [], unblocked: {}, ...(on ? { publicPage: { on: true, name: "Acme Test Co", ref: "acme-eu", since: "2027-01-01", by: "Jordan Avery" } } : {}) });
async function publicPage() { await ws.tx(sys(), clock, async (t) => { const s = await t.get("trust-settings", "settings"); if (s) await t.update("trust-settings", "settings", SETTINGS(), s.version); else await t.insert("trust-settings", "settings", SETTINGS()); }); }
const VCOOKIE_RE = /^([^=]+)=([^;]*)/;
async function visitor(email: string) {
  await call("POST", "trust-public/acme-eu/code", { email });
  const v = await call("POST", "trust-public/acme-eu/verify", { email, code: /is (\d{6})/.exec(sent[sent.length - 1].text)![1] });
  const m = VCOOKIE_RE.exec(v.cookies![0])!; return { [m[1]]: m[2] };
}
const oldRequest = (i: number) => ({ who: `someone${i}@other${i % 50}.example`, whoId: "", company: "Other", resource: "Documents under NDA", resourceId: "", reason: "Older request", at: "2026-01-01", atMs: clock - 100 * DAY + i, status: "Denied" });

/** BP-038: what a visitor states about themselves with a request (synthetic). */
const WHO = { name: "Bea Buyer", company: "Customer Test Ltd", relationship: "customer" };
describe("paging phase 1b: Trust Center limits past the list's limit", () => {
  it("a member's 3 requests an hour and one pending request count requests past the first 5,000", async () => {
    const vera = await member("vera@acme.example", "viewer", "Vera Lind");
    fill("trust-request", WS_LIST_LIMIT + 1, oldRequest);
    for (let i = 1; i <= 3; i++) newest("trust-request", `TR-N${i}`, { who: "vera@acme.example", whoId: vera.id, company: "Acme", resource: "Documents under NDA", resourceId: "", reason: "Recent request", at: "2027-01-01", atMs: clock, status: "Denied" });
    expect(await listed("trust-request")).not.toContain("TR-N3"); // the list stops at the oldest 5,000
    const r = await call("POST", "ws/trust/access-requests", { reason: "Need the penetration test summary" }, vera.cookie);
    expect(r.status).toBe(400); expect(body<{ error: string }>(r).error).toMatch(/Too many requests/);
    for (let i = 1; i <= 3; i++) (row("trust-request", `TR-N${i}`)!.data as { atMs: number }).atMs = clock - HOUR - 1; // over an hour ago now
    newest("trust-request", "TR-P", { who: "vera@acme.example", whoId: vera.id, company: "Acme", resource: "Documents under NDA", resourceId: "", reason: "Pending one", at: "2027-01-01", atMs: clock, status: "Pending" });
    expect(body<{ queued: boolean }>(await call("POST", "ws/trust/access-requests", { reason: "Need the penetration test summary" }, vera.cookie)).queued).toBe(false);
    expect([...ws.rows.values()].filter((x) => x.kind === "trust-request" && (x.data as { whoId: string }).whoId === vera.id)).toHaveLength(4); // nothing added
  });
  it("a member's 20 questions an hour count questions past the first 5,000", async () => {
    const vera = await member("vera@acme.example", "viewer", "Vera Lind");
    fill("trust-chat", WS_LIST_LIMIT + 1, (i) => ({ at: "2026-01-01", atMs: clock - 100 * DAY + i, who: "Someone", whoId: `other-${i}`, q: "Old question", a: "Old answer", answered: true }));
    for (let i = 1; i <= 20; i++) newest("trust-chat", `TC-N${i}`, { at: "2027-01-01", atMs: clock, who: "Vera Lind", whoId: vera.id, q: "Do you encrypt backups?", a: "Yes", answered: true });
    const r = await call("POST", "ws/trust/questions", { q: "Do you encrypt data at rest?" }, vera.cookie);
    expect(r.status).toBe(400); expect(body<{ error: string }>(r).error).toMatch(/Too many questions/);
  });
  it("a visitor's 3 requests an hour and their organisation's 10 pending requests count requests past the first 5,000", async () => {
    await member("jordan@acme.example", "admin", "Jordan Avery"); await publicPage();
    fill("trust-request", WS_LIST_LIMIT + 1, oldRequest);
    const vc = await visitor("reader@customer.example");
    for (let i = 1; i <= 3; i++) newest("trust-request", `TR-V${i}`, { ...oldRequest(i), who: "reader@customer.example", atMs: clock });
    const r = await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence for our audit", ...WHO }, undefined, vc);
    expect(r.status).toBe(429); expect(body<{ error: string }>(r).error).toMatch(/Too many requests/);
    for (let i = 1; i <= 10; i++) newest("trust-request", `TR-D${i}`, { ...oldRequest(i), who: `colleague${i}@customer.example`, atMs: clock - 2 * HOUR, status: "Pending" });
    const vc2 = await visitor("second@customer.example");
    const r2 = await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence for our audit", ...WHO }, undefined, vc2);
    expect(r2.status).toBe(429); expect(body<{ error: string }>(r2).error).toMatch(/organisation has many requests/);
  });
  it("unsubscribes subscriber #5,001 by the token in their email", async () => {
    fill("trust-sub", WS_LIST_LIMIT + 1, (i) => ({ email: `sub${i}@customer.example`, at: "2026-01-01", token: `old-token-${String(i).padStart(20, "0")}` }));
    newest("trust-sub", "v-newest", { email: "newest@customer.example", at: "2027-01-01", token: "newest-token-0123456789abcdef" });
    expect((await call("POST", "trust-public/acme-eu/unsubscribe", { token: "newest-token-0123456789abcdef" })).status).toBe(200);
    expect(dataOf<{ email: string; token: string }>("trust-sub", "v-newest")).toMatchObject({ email: "", token: "" }); // a tombstone without the address
    expect((await call("POST", "trust-public/acme-eu/unsubscribe", { token: "newest-token-0123456789abcdef" })).status).toBe(404);
    expect(dataOf<{ token: string }>("trust-sub", "OLD-5001").token).not.toBe(""); // nobody else
  });
  it("an update email reaches every subscriber, in batches continued by the scheduled job, never cut at 2,000", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "owner", "Casey Morgan"); await publicPage();
    fill("trust-sub", WS_LIST_LIMIT + 1, (i) => ({ email: `sub${i}@customer.example`, at: "2026-01-01", token: `tok-${String(i).padStart(24, "0")}` }));
    newest("trust-sub", "v-newest", { email: "newest@customer.example", at: "2027-01-01", token: "tok-newest-000000000000000" });
    newest("trust-sub", jordan.id, { userId: jordan.id, at: "2027-01-01" }); // a member's subscription: no address, never emailed
    await call("POST", "ws/trust/resources", { name: "SOC 2 report", access: "On request, NDA" }, jordan.cookie);
    const res = body<{ resources: { id: string }[] }>(await call("GET", "ws/data/trust", {}, jordan.cookie)).resources[0];
    await ws.tx(sys(), clock, async (t) => { const x = (await t.get<object>("trust-resource", res.id))!; await t.update("trust-resource", res.id, { ...x.data, file: { path: `${ACME}/TRUST/a.pdf`, name: "a.pdf", size: 1, type: "application/pdf" } }, x.version); });
    await call("POST", `ws/trust/resources/${res.id}/visibility`, {}, jordan.cookie);
    const ap = body<{ approvals: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/data/trust", {}, jordan.cookie)).approvals.find((a) => a.kind === "trust.publish" && a.status === "Pending")!;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); onSend = () => { vi.setSystemTime(Date.now() + 40); }; // each email takes 40 ms of the budget
    sent.length = 0;
    expect((await call("POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Checked and agreed with the team" }, casey.cookie)).status).toBe(200);
    expect(log("trust.updates.queued").at(-1)!.target).toMatch(/^TF-1: SOC 2 report; 5002 subscriber\(s\), 5002 email\(s\)$/);
    const first = sent.length; expect(first).toBeGreaterThan(0); expect(first).toBeLessThan(5002); // the 15 seconds after the approval
    expect(dataOf<{ done: boolean }>("trust-fanout", "TF-1").done).toBe(false);
    expect(await store.kvGet<string[]>("trust-fanout-due", "all")).toEqual([ACME]);
    let runs = 0;
    while (!log("trust.updates.sent").length && runs < 100) { runs++; expect((await call("GET", "cron/reminders", {}, undefined, {}, { authorization: `Bearer ${CRON}` })).status).toBe(200); }
    expect(runs).toBeGreaterThan(1); // continued across scheduled runs
    const to = sent.map((m) => m.to); expect(to).toHaveLength(5002); expect(new Set(to).size).toBe(5002); // each subscriber once
    expect(to).toContain("newest@customer.example"); expect(to).toContain("sub5001@customer.example");
    expect(dataOf("trust-fanout", "TF-1")).toMatchObject({ done: true, sent: 5002, failed: 0 });
    expect(log("trust.updates.sent")[0].target).toMatch(/^TF-1: 5002 email\(s\) sent, 0 not sent, to 5002 subscriber\(s\) at the start/);
    expect(JSON.stringify(log("trust.updates.queued").concat(log("trust.updates.sent")))).not.toContain("@customer.example"); // never an address
    expect(await store.kvGet<string[]>("trust-fanout-due", "all")).toEqual([]);
    await drainOutbox(d, ACME, 5_000); expect(sent).toHaveLength(5002); // nothing is sent twice
  }, 120_000);
  it("a page turned off stops the run, audited", async () => {
    await publicPage();
    newest("trust-sub", "v-a", { email: "a@customer.example", at: "2027-01-01", token: "tok-a-000000000000000000000" });
    await ws.tx(sys(), clock, async (t) => {
      await t.insert("trust-fanout", "TF-9", { id: "TF-9", titles: ["ISO certificate"], at: clock, by: "Jordan Avery", subscribers: 1, cursor: null, sent: 0, failed: 0, passes: 0, done: false });
      const s = (await t.get("trust-settings", "settings"))!; await t.update("trust-settings", "settings", SETTINGS(false), s.version);
    });
    await store.kvSet("trust-fanout-due", "all", [ACME]);
    await drainOutbox(d, ACME, 5_000);
    expect(sent).toEqual([]); expect(dataOf("trust-fanout", "TF-9")).toMatchObject({ done: true, stopped: true });
    expect(log("trust.updates.stopped")[0].target).toMatch(/^TF-9: the public page was turned off/);
  });
});

/* ---------------- Evidence requests ---------------- */
const erBase = (assigneeId: string, requesterId: string) => ({ title: "Old request", controlId: "CTL-X", controlTitle: "Old control", fw: null, ref: null, requester: "Jordan Avery", requesterId, assignee: "Priya Nair", assigneeId,
  due: "2026-01-01", dueAt: clock - 300 * DAY, dueTime: null, instructions: "Upload it", types: [], status: "Accepted", evidenceIds: [], drafts: [], submissions: [], rejection: null, cancelled: null, events: [], notified: { reminder: null, overdue: null } });
describe("paging phase 1b: evidence requests past the list's limit", () => {
  it("request #5,001 goes Overdue and another gets its reminder (the scheduled job); the one-open rule sees it", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Quarterly access review", domain: "Identity & Access", ownerId: jordan.id }, jordan.cookie)).id;
    fill("evidence-request", WS_LIST_LIMIT + 1, () => erBase(priya.id, jordan.id), "ER-OLD");
    newest("evidence-request", "ER-9001", { ...erBase(priya.id, jordan.id), title: "Late one", controlId: ctl, status: "Open", due: "2027-01-01", dueAt: clock - 1 });
    newest("evidence-request", "ER-9002", { ...erBase(priya.id, jordan.id), title: "Due soon", controlId: "CTL-OTHER", status: "Open", due: "2027-01-03", dueAt: clock + DAY });
    const r = body<{ overdue: number; reminders: number }>(await call("GET", "cron/reminders", {}, undefined, {}, { authorization: `Bearer ${CRON}` }));
    expect(r).toMatchObject({ overdue: 1, reminders: 1 });
    expect(dataOf<{ status: string }>("evidence-request", "ER-9001").status).toBe("Overdue");
    expect(dataOf<{ notified: { reminder: number | null } }>("evidence-request", "ER-9002").notified.reminder).toBe(clock);
    // one open request per person and control: ER-9001 (now Overdue) is past the limit and still refuses a second
    const dup = await call("POST", "ws/evidence-requests", { controlId: ctl, assigneeId: priya.id, due: new Date(clock + 10 * DAY).toISOString().slice(0, 10), instructions: "Upload the signed Q4 access review record and the reviewer list." }, jordan.cookie);
    expect(dup.status).toBe(400); expect(body<{ error: string }>(dup).error).toMatch(/ER-9001/);
  });
  it("one sweep marks at most SWEEP_MAX requests Overdue; the next request continues, past the list's limit", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    fill("evidence-request", WS_LIST_LIMIT, () => erBase(priya.id, jordan.id), "ER-OLD");
    for (let i = 1; i <= SWEEP_MAX + 20; i++) newest("evidence-request", `ER-L${i}`, { ...erBase(priya.id, jordan.id), status: "Open", dueAt: clock - 1 });
    const overdue = () => [...ws.rows.values()].filter((x) => x.kind === "evidence-request" && (x.data as { status: string }).status === "Overdue").length;
    expect((await call("GET", "ws/data/evidence-requests", {}, jordan.cookie)).status).toBe(200);
    expect(overdue()).toBe(SWEEP_MAX);
    await call("GET", "ws/data/evidence-requests", {}, jordan.cookie);
    expect(overdue()).toBe(SWEEP_MAX + 20); expect(dataOf<{ status: string }>("evidence-request", `ER-L${SWEEP_MAX + 20}`).status).toBe("Overdue");
    expect(log("evidence.request.overdue")).toHaveLength(SWEEP_MAX + 20); // each once
  }, 60_000);
});

/* ---------------- Populations ---------------- */
describe("paging phase 1b: access review and register snapshot populations are complete or refused", () => {
  it("a review over the ceiling is refused and audited; one under it includes grant #5,001", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    fill("grant", REVIEW_MAX, (i) => ({ userId: `other-${i}`, user: `Other ${i}`, system: "Wiki", level: "Read", status: "Active", granted: "2026-01-01" }));
    newest("grant", "G-LAST", { userId: "other-x", user: "Other X", system: "Payroll", level: "Admin", status: "Active", granted: "2027-01-01" }); // grant #5,001, privileged
    const over = await call("POST", "ws/access/reviews", { name: "Q1 all accounts", scope: "All accounts" }, jordan.cookie);
    expect(over.status).toBe(400); expect(body<{ error: string }>(over).error).toMatch(/holds 5,001 accounts, more than the 5,000 one access review can hold/);
    expect(log("access.review.refused")[0].target).toMatch(/^Q1 all accounts; by Jordan Avery; All accounts; 5001 account\(s\) in scope/);
    expect([...ws.rows.values()].filter((x) => x.kind === "access-review")).toEqual([]); // nothing frozen
    const ok = await call("POST", "ws/access/reviews", { name: "Q1 privileged", scope: "Privileged accounts only" }, jordan.cookie);
    expect(ok.status).toBe(200);
    const rev = [...ws.rows.values()].find((x) => x.kind === "access-review")!.data as { accounts: { grantId: string }[] };
    expect(rev.accounts.map((a) => a.grantId)).toEqual(["G-LAST"]);
  });
  it("a snapshot over the ceiling is refused and audited; one under it includes risk #5,001", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    fill("risk", SNAPSHOT_MAX, (i) => ({ title: `Older risk ${i}`, status: "Open", review: "Draft", owner: "Owen Hart", ownerId: "x", l: 2, i: 2, rl: 1, ri: 1, history: [], actions: [], linked: [] }));
    newest("risk", "RK-LAST", { title: "Ransomware", status: "Open", review: "Approved", owner: "Owen Hart", ownerId: "x", l: 4, i: 4, rl: 2, ri: 2, history: [], actions: [], linked: [] });
    const over = await call("POST", "ws/risks/snapshots", { scope: "all" }, jordan.cookie);
    expect(over.status).toBe(400); expect(body<{ error: string }>(over).error).toMatch(/holds 5,001 risks, more than the 5,000 one snapshot can hold/);
    expect(log("risk.register.snapshot.refused")[0].target).toMatch(/^All risks: 5001 risks/);
    const ok = body<{ count: number }>(await call("POST", "ws/risks/snapshots", { scope: "approved" }, jordan.cookie));
    expect(ok.count).toBe(1);
    const snap = [...ws.rows.values()].find((x) => x.kind === "risk-snapshot")!.data as { content: { id: string }[] };
    expect(snap.content.map((x) => x.id)).toEqual(["RK-LAST"]);
  });
});

/* ---------------- Assurance ---------------- */
const oldTest = (i: number) => ({ name: `Old test ${i}`, source: "Manual", controls: [`CTL-OLD-${i}`], logic: "x", result: "Pass", cadence: "Quarterly", last: "2026-01-01", items: [] });
describe("paging phase 1b: control status and its rules read every linked test and evidence item", () => {
  async function setup() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    const ctl = body<{ id: string }>(await call("POST", "ws/controls", { title: "Backups are tested", domain: "Operations", ownerId: owen.id }, jordan.cookie)).id;
    return { jordan, owen, ctl };
  }
  it("a failing test #5,001 moves its control and makes its status follow the tests (no manual override)", async () => {
    const { jordan, owen, ctl } = await setup();
    fill("test", WS_LIST_LIMIT + 1, oldTest, "T-OLD");
    newest("test", "T-LAST", { name: "Restore drill", source: "Manual", controls: [ctl], logic: "x", result: "Fail", cadence: "Quarterly", last: "2027-01-01", items: [] });
    await call("POST", "ws/tests/sync", {}, jordan.cookie); // re-evaluates every manual test and re-derives their controls
    expect(dataOf<{ status: string }>("control", ctl).status).toBe("Fail");
    expect(dataOf<{ last: string; evaluated: string }>("test", "T-LAST")).toMatchObject({ last: "2027-01-01", evaluated: expect.stringMatching(/UTC$/) }); // the sync reached it; GAP-006: the result's time stays
    const r = await call("POST", `ws/controls/${ctl}/status`, { status: "Pass", reason: "Checked by hand this quarter" }, owen.cookie);
    expect(r.status).toBe(403); expect(body<{ error: string }>(r).error).toMatch(/Status follows 1 automated test/);
  });
  it("evidence #5,001 accepted by someone else backs a manual Pass", async () => {
    const { jordan, owen, ctl } = await setup();
    fill("evidence", WS_LIST_LIMIT + 1, (i) => ({ name: `Old ${i}`, type: "PDF", controls: [`CTL-OLD-${i}`], review: { status: "Accepted", by: "Jordan Avery", byId: jordan.id }, attachments: [], history: [] }), "EV-OLD");
    newest("evidence", "EV-LAST", { name: "Restore report", type: "PDF", controls: [ctl], review: { status: "Accepted", by: "Jordan Avery", byId: jordan.id }, attachments: [{ id: "f1", name: "restore.pdf" }], history: [] });
    const r = await call("POST", `ws/controls/${ctl}/status`, { status: "Pass", reason: "Restore report reviewed and accepted" }, owen.cookie);
    expect(r.status).toBe(200); expect(log("control.status.changed").at(-1)!.target).toMatch(/evidence EV-LAST accepted by Jordan Avery/);
  });
  it("the stale automated test #5,001 and the expired exception on control #5,001 are swept", async () => {
    const { jordan, ctl } = await setup();
    fill("test", WS_LIST_LIMIT + 1, oldTest, "T-OLD");
    newest("test", "AT-LAST", { name: "MFA enforced", source: "Okta", controls: [ctl], logic: "x", result: "Pass", cadence: "Daily", last: "2027-01-01", items: [{ item: "a", result: "Pass" }], syncedAt: clock - 4 * DAY });
    fill("control", WS_LIST_LIMIT + 1, (i) => ({ title: `Old control ${i}`, domain: "Operations", owner: "Owen Hart", ownerId: "x", status: "Pass", map: {} }), "CTL-OLD");
    const ap = await ws.tx({ ...sys(), id: jordan.id, name: "Jordan Avery" }, clock, async (t) => { const a = await t.request({ kind: "control.exception", title: "Exception", subject: "CTL-EX", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 14 * DAY }); await t.setApproval(a.id, "Approved"); return a.id; });
    newest("control", "CTL-EX", { title: "Encryption at rest", domain: "Cryptography", owner: "Owen Hart", ownerId: "x", status: "Needs evidence", map: {}, exceptions: [{ id: "EX-1", requestedBy: "Owen Hart", requestedById: "x", at: "2026-12-01", reason: "Migration", compensating: "Manual key rotation weekly", expires: "2027-01-01", expiresAt: clock - 1, approvalId: ap }] });
    expect((await call("GET", "ws/data/controls", {}, jordan.cookie)).status).toBe(200);
    expect(dataOf<{ result: string }>("test", "AT-LAST").result).toBe("Needs data");
    expect(dataOf<{ status: string }>("control", ctl).status).toBe("Needs evidence"); // it followed its test
    expect(dataOf<{ exceptions: { expiryLogged?: boolean }[] }>("control", "CTL-EX").exceptions[0].expiryLogged).toBe(true);
    expect(log("control.exception.expired").map((e) => e.target)).toEqual(["CTL-EX EX-1 expired 2027-01-01"]);
  });
});

/* ---------------- Uniqueness and one-open rules ---------------- */
describe("paging phase 1b: uniqueness and one-open rules see record #5,001", () => {
  it("access: the same pending request, a contractor by id, a grant in an open review", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    fill("access-request", WS_LIST_LIMIT + 1, (i) => ({ userId: `other-${i}`, user: `Other ${i}`, requester: "Other", requesterId: `other-${i}`, system: "Wiki", level: "Read", reason: "x", status: "Denied", stage: "", at: 1 }));
    newest("access-request", "AR-LAST", { userId: priya.id, user: "Priya Nair", requester: "Priya Nair", requesterId: priya.id, system: "CRM", level: "Write", reason: "Sales work", status: "Pending", stage: "", at: clock });
    const dup = await call("POST", "ws/access/requests", { system: "crm", level: "Write", reason: "Sales work" }, priya.cookie);
    expect(dup.status).toBe(400); expect(body<{ error: string }>(dup).error).toBe("The same access request is already pending.");
    fill("contractor", WS_LIST_LIMIT + 1, (i) => ({ name: `Contractor ${i}`, role: "Contractor", dept: "IT", contractor: true, addedBy: "Jordan Avery", addedAt: 1 }), "C-OLD");
    newest("contractor", "C-LAST", { name: "Sam Contractor", role: "Contractor", dept: "IT", contractor: true, addedBy: "Jordan Avery", addedAt: clock });
    expect((await call("POST", "ws/access/requests", { userId: "C-LAST", system: "Wiki", level: "Read", reason: "Documentation work" }, jordan.cookie)).status).toBe(200);
    fill("access-review", WS_LIST_LIMIT + 1, (i) => ({ name: `Old review ${i}`, scope: "All accounts", status: "Complete", createdBy: "x", createdById: "x", at: 1, accounts: [{ id: `r${i}`, grantId: `G-${i}`, userId: null, user: "x", system: "Wiki", level: "Read", decision: "Keep" }] }), "REV-OLD");
    newest("grant", "G-OPEN", { userId: priya.id, user: "Priya Nair", system: "CRM", level: "Read", status: "Active", granted: "2027-01-01" });
    newest("access-review", "REV-LAST", { name: "Open review", scope: "Selected accounts", status: "Open", createdBy: "x", createdById: "x", at: clock, accounts: [{ id: "REV-LAST-1", grantId: "G-OPEN", userId: priya.id, user: "Priya Nair", system: "CRM", level: "Read", decision: "" }] });
    const rc = body<{ done: number; results: { status: number; error?: string }[] }>(await call("POST", "ws/access/recertifications", { ids: ["G-OPEN"] }, jordan.cookie));
    expect(rc.done).toBe(0); expect(rc.results[0]).toMatchObject({ status: 409, error: "Already in an open access review (REV-LAST Open review)." });
  });
  it("vendors: names are unique without case (ASCII and not), one pending request per name, one waiting questionnaire", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    await member("val@vendor.example", "vendor", "Val Vendor");
    fill("vendor", WS_LIST_LIMIT + 1, (i) => ({ name: `Old Vendor ${i}`, cat: "SaaS", tier: "Low", status: "Active", gate: "Approved", certs: [], findings: [], monitoring: [], apps: [], reassessments: [], nextReview: "2027-06-01", score: 70 }), "V-OLD");
    newest("vendor", "V-LAST", { name: "Acme Cloud", cat: "SaaS", tier: "Low", status: "Active", gate: "Approved", certs: [], findings: [], monitoring: [], apps: [], reassessments: [], nextReview: "2027-06-01", score: 70 });
    newest("vendor", "V-ACCENT", { name: "Émile Systèmes", cat: "SaaS", tier: "Low", status: "Active", gate: "Approved", certs: [], findings: [], monitoring: [], apps: [], reassessments: [], nextReview: "2027-06-01", score: 70 });
    for (const name of ["ACME CLOUD", "émile systèmes"]) {
      const r = await call("POST", "ws/vendors", { name, cat: "SaaS", tier: "Low", data: false }, jordan.cookie);
      expect(r.status, name).toBe(400); expect(body<{ error: string }>(r).error).toMatch(/is already in the inventory/);
    }
    fill("vendor-request", WS_LIST_LIMIT + 1, (i) => ({ name: `Old ${i}`, cat: "SaaS", reason: "x", requester: "x", requesterId: "x", data: false, crit: "Low", at: "2026-01-01", status: "Rejected" }), "VR-OLD");
    newest("vendor-request", "VR-LAST", { name: "Brand New Tool", cat: "SaaS", reason: "x", requester: "Priya Nair", requesterId: priya.id, data: false, crit: "Low", at: "2027-01-01", status: "Pending" });
    const vr = await call("POST", "ws/vendor-requests", { name: "brand new tool", reason: "Team planning" }, priya.cookie);
    expect(vr.status).toBe(400); expect(body<{ error: string }>(vr).error).toBe("A request for this vendor is already waiting.");
    for (let i = 1; i <= 19; i++) newest("vendor-request", `VR-P${i}`, { name: `Pending tool ${i}`, cat: "SaaS", reason: "x", requester: "Priya Nair", requesterId: priya.id, data: false, crit: "Low", at: "2027-01-01", status: "Pending" });
    const many = await call("POST", "ws/vendor-requests", { name: "One more tool", reason: "Team planning" }, priya.cookie);
    expect(many.status).toBe(400); expect(body<{ error: string }>(many).error).toMatch(/You have 20 vendor requests waiting/);
    fill("vendor-questionnaire", WS_LIST_LIMIT + 1, (i) => ({ vendorId: `V-OLD-${i}`, vendor: "x", contact: "x", contactId: "x", customer: "Acme", questions: [], answers: [], status: "Submitted", sentBy: "x", sentById: "x", at: "2026-01-01" }), "VQ-OLD");
    newest("vendor-questionnaire", "VQ-LAST", { vendorId: "V-LAST", vendor: "Acme Cloud", contact: "Val Vendor", contactId: "x", customer: "Acme", questions: [], answers: [], status: "Sent", sentBy: "x", sentById: "x", at: "2027-01-01",
      portal: { email: "contact@vendor.example", due: "2027-02-01", expiresAt: clock + 30 * DAY, dead: false, version: 1, items: {}, history: [] } });
    const contacts = (await d.dir.members(ACME, jordan.id, "Active")).filter((m) => m.role === "vendor");
    const q = await call("POST", "ws/vendors/V-LAST/questionnaire", { contactId: contacts[0].userId }, jordan.cookie);
    expect(q.status).toBe(400); expect(body<{ error: string }>(q).error).toBe("A questionnaire is already waiting for this vendor's answers.");
    // the portal contact of questionnaire #5,001 is the company's contact (not "not found")
    expect((await call("POST", "me/reauth", { password: PW }, jordan.cookie)).status).toBeLessThan(300);
    const mfa = await call("POST", "ws/vendor-contacts/mfa-reset", { email: "contact@vendor.example", reason: "Lost their phone on a trip" }, jordan.cookie);
    expect(mfa.status).toBe(400); expect(body<{ error: string }>(mfa).error).toMatch(/no authenticator app yet/);
  });
  it("delegations: one live delegation and no loops, acting as a delegate, and the expiry sweep, past the list's limit", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    fill("delegation", WS_LIST_LIMIT + 1, (i) => ({ from: "Other", fromId: `other-${i}`, to: "Another", toId: `another-${i}`, reason: "Leave", createdAt: 1, until: clock - DAY, endedLogged: true }), "DG-OLD");
    newest("delegation", "DG-LIVE", { from: "Jordan Avery", fromId: jordan.id, to: "Casey Morgan", toId: casey.id, reason: "Annual leave", createdAt: clock, until: clock + 5 * DAY });
    const again = await call("POST", "ws/delegations", { toId: casey.id, days: 3, reason: "Conference week" }, jordan.cookie);
    // WS1: every rule, these two included, is checked before a step-up is asked for (and again inside the unit of work)
    expect(again.status).toBe(400); expect(body<{ error: string }>(again).error).toMatch(/already have an active delegation/);
    const loop = await call("POST", "ws/delegations", { toId: jordan.id, days: 3, reason: "Conference week" }, casey.cookie);
    expect(loop.status).toBe(400); expect(body<{ error: string }>(loop).error).toMatch(/has delegated to you/);
    expect(await ws.tx({ ...sys(), id: casey.id, name: "Casey Morgan", role: "admin" }, clock, (t) => actsAs(t, t.actor, jordan.id))).toMatchObject({ ok: true, onBehalfOf: "Jordan Avery" });
    newest("delegation", "DG-ENDED", { from: "Jordan Avery", fromId: jordan.id, to: "Casey Morgan", toId: casey.id, reason: "Earlier leave", createdAt: clock - 10 * DAY, until: clock - 1 });
    await call("GET", "ws/data/me", {}, jordan.cookie);
    expect(dataOf<{ endedLogged?: boolean }>("delegation", "DG-ENDED").endedLogged).toBe(true);
    expect(log("delegation.expired").map((e) => e.target)).toEqual([expect.stringMatching(/^DG-ENDED: Jordan Avery → Casey Morgan, ran out at /)]);
    expect(log("delegation.expired")[0]).toMatchObject({ actor: "System", recordKind: "delegation", recordId: "DG-ENDED" });
    // WS1: exactly the delegation this sweep recorded is told after it committed, never the 5,001 older ones recorded before
    expect(store.notices.filter((n) => /ran out at/.test(n.text)).map((n) => n.userId).sort()).toEqual([jordan.id, casey.id].sort());
    expect(sent.filter((m) => m.subject.startsWith("Delegation ran out")).map((m) => m.to).sort()).toEqual(["casey@acme.example", "jordan@acme.example"]);
    expect(dataOf<{ expiryNotified?: boolean }>("delegation", "DG-ENDED").expiryNotified).toBe(true);
    expect(dataOf<{ expiryNotified?: boolean }>("delegation", "DG-OLD-1").expiryNotified).toBeUndefined();
    const mine = body<{ delegations: { id: string }[] }>(await call("GET", "ws/data/me", {}, jordan.cookie)).delegations.map((x) => x.id);
    expect(mine).toEqual(["DG-LIVE", "DG-ENDED"]); // every delegation of the person, oldest first
  });
  it("the risk import's staged file #5,001 is found when it is approved; a pending acceptance and an expired one on risk #5,001 are swept", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan"); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    fill("risk-import", WS_LIST_LIMIT + 1, () => ({ fileName: "old.csv", rows: [], nNew: 0, nUpd: 0, importer: "x", importerId: "x", approvalId: "00000000-0000-4000-8000-000000000000", applied: true }), "IM-OLD");
    fill("risk", WS_LIST_LIMIT + 1, (i) => ({ title: `Older risk ${i}`, status: "Open", review: "Draft", owner: "Owen Hart", ownerId: owen.id, l: 2, i: 2, rl: 1, ri: 1, history: [], actions: [], linked: [] }));
    newest("risk", "RK-UPD", { title: "Phishing", status: "Open", review: "Draft", owner: "Owen Hart", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 2, history: [], actions: [], linked: [] });
    const r = body<{ staged?: boolean; approvalId?: string }>(await call("POST", "ws/risks/import", { fileName: "reg.csv", scale: "1-5", rows: [{ id: "RK-UPD", title: "Phishing, updated" }] }, jordan.cookie));
    expect(r.staged).toBe(true);
    expect(body<{ nUpd: number }>(await call("POST", `ws/risk-imports/${r.approvalId}/approve`, { reason: "Checked the file against the register" }, casey.cookie)).nUpd).toBe(1);
    expect(dataOf<{ title: string }>("risk", "RK-UPD").title).toBe("Phishing, updated");
    newest("risk", "RK-PEND", { title: "Supplier outage", status: "Open", review: "Approved", owner: "Owen Hart", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 2, history: [], actions: [], linked: [],
      pendingAcceptance: { by: "Owen Hart", at: "2027-01-01", until: "2027-06-01", note: "x", comp: "x", recordedBy: "Owen Hart", recordedById: owen.id, score: 4, board: { ref: "BRD-7", date: "2027-01-01", body: "Board", minutes: "m" }, approvalId: "00000000-0000-4000-8000-0000000000ff" } });
    newest("risk", "RK-ACC", { title: "Legacy system", status: "Accepted", review: "Approved", owner: "Owen Hart", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 2, history: [], actions: [], linked: [],
      acceptance: { by: "Owen Hart", at: "2026-01-01", until: "2026-12-31", note: "x", comp: "x", recordedBy: "Owen Hart", recordedById: owen.id, score: 4 } });
    await call("GET", "ws/data/risk", {}, jordan.cookie);
    expect(dataOf<{ pendingAcceptance?: unknown }>("risk", "RK-PEND").pendingAcceptance).toBeUndefined(); // its request does not exist: withdrawn
    expect(log("risk.board-evidence.withdrawn").map((e) => e.target)).toEqual(["RK-PEND — Board ref BRD-7, approval 00000000-0000-4000-8000-0000000000ff"]);
    expect(dataOf<{ status: string; acceptance: { expiredLogged?: boolean } }>("risk", "RK-ACC")).toMatchObject({ status: "Expired", acceptance: { expiredLogged: true } }); // GAP-033
    expect(log("risk.acceptance.expired").map((e) => e.target)).toEqual(["RK-ACC: accepted by Owen Hart until 2026-12-31; status Expired"]);
  });
  it("policies: the acknowledgement reminder skips acknowledgement #5,001; an emergency change on policy #5,001 lapses", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    const pol = (extra: Record<string, unknown> = {}) => ({ name: "Acceptable use", status: "Active", ver: "1.0", owner: "Jordan Avery", ownerId: jordan.id, creator: "Jordan Avery", creatorId: jordan.id, review: "2028-01-01", body: "Text",
      versions: [{ ver: "1.0", name: "Acceptable use", status: "Published", body: "Text", note: "", cycle: 12, author: "Jordan Avery", authorId: jordan.id, editors: [], editorIds: [], lastEditor: "Jordan Avery", lastEditorId: jordan.id, createdAt: "2026-01-01" }],
      changeLog: [], exceptions: [], mappedControls: [], ...extra });
    newest("policy", "POL-1", pol());
    fill("policy-ack", WS_LIST_LIMIT + 1, (i) => ({ policyId: "POL-OTHER", userId: `other-${i}`, name: "Other", ver: "1.0", at: "2026-01-01" }), "ACK-OLD");
    newest("policy-ack", `POL-1:${priya.id}`, { policyId: "POL-1", userId: priya.id, name: "Priya Nair", ver: "1.0", at: "2027-01-01" });
    newest("policy-ack", `POL-1:${jordan.id}`, { policyId: "POL-1", userId: jordan.id, name: "Jordan Avery", ver: "1.0", at: "2027-01-01" });
    expect(body<number>(await call("POST", "ws/policies/POL-1/remind", {}, jordan.cookie))).toBe(0); // both acknowledged: nobody outstanding
    fill("policy", WS_LIST_LIMIT + 1, () => pol(), "POL-OLD");
    const ap = await ws.tx({ ...sys(), id: jordan.id, name: "Jordan Avery" }, clock, (t) => t.request({ kind: "policy.emergency", title: "Emergency change", subject: "POL-EMG", payload: {}, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: 30 * DAY }));
    newest("policy", "POL-EMG", pol({ exceptions: [{ id: "PEX-1", ver: "1.0", by: "Jordan Avery", byId: jordan.id, at: "2026-12-01", reason: "Urgent", dueBy: "2026-12-02", approvalId: ap.id, status: "Pending" }] }));
    await call("GET", "ws/data/me", {}, priya.cookie);
    expect(dataOf<{ exceptions: { status: string }[] }>("policy", "POL-EMG").exceptions[0].status).toBe("Expired");
    expect(log("policy.exception.expired").map((e) => e.target)[0]).toMatch(/^POL-EMG v1\.0 PEX-1:/);
  });
  it("assistant: agent #5,001 acting with a lapsed certification is lowered", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    fill("agent", WS_LIST_LIMIT + 1, (i) => ({ name: `Old agent ${i}`, trigger: "Evidence overdue", runsAs: "Suggests only", autonomy: "Suggests only", status: "Paused", createdBy: "x", createdById: "x", createdAt: 1 }), "AG-OLD");
    newest("agent", "AG-LAST", { name: "Overdue nudger", trigger: "Evidence overdue", runsAs: "Suggests only", autonomy: "Acts (logged)", status: "Active", createdBy: "Jordan Avery", createdById: jordan.id, createdAt: clock, certifiedUntil: clock - 1, certifiedBy: "Casey Morgan" });
    expect((await call("GET", "ws/data/assistant", {}, jordan.cookie)).status).toBe(200);
    expect(dataOf<{ autonomy: string; certifiedUntil?: number }>("agent", "AG-LAST")).toMatchObject({ autonomy: "Suggests only" });
    expect(log("assistant.agent.autonomy_lowered").map((e) => e.target)).toEqual(["Overdue nudger: Acts (logged) → Suggests only automatically, certification lapsed"]);
  });
});
