/* BP-022, BP-034, BP-035, BP-037, BP-038: who asks for documents under NDA, the lasting NDA record, revoking one viewer, four-eyes NDA
   versions and the privacy notice link. */
import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { drawnText, onePagePdf } from "./pdfFixture";
import { runTick } from "@/server/scheduler";
import { LEGAL_LINKS } from "@/lib/legalLinks";
import { privacyLink, statedIdentity } from "@/lib/trustSections";
import { ndaCurrent, ndaState, type NdaRecord, type Settings } from "@/server/ws/trust";

const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, mail: MAIL };
});
const PW = "Lantern-orbit-Quince-71";
type Cookies = Record<string, string>;
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookies: Cookies = {}, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, raw, headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, c: { [COOKIE]: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] } as Cookies };
}
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const PDF = onePagePdf();
type Page = Record<string, unknown> & { documents?: { id: string; name: string; open: boolean }[]; ndaCount?: number; visitor: { account: { nda: string; access: string[] } | null; requests: { resource: string }[] } | null };
type Data = { resources: { id: string; name: string }[]; approvals: { id: string; kind: string; status: string }[]; requests: { id: string }[]; sections: Record<string, boolean>; sectionsPending: string | null;
  accounts: { id: string; people: { email: string; nda: string }[]; access: string[]; accessIds: string[] }[]; modeHist: { change: string }[]; public: Record<string, unknown> };

async function setup() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "owner", "Casey Morgan");
  const val = await member("val@customer.example", "viewer", "Val Viewer");
  const data = async (c: Cookies = jordan.c) => body<Data>(await call("GET", "ws/data/trust", {}, c));
  const approve = async (kind: string) => { const a = (await data()).approvals.find((x) => x.kind === kind && x.status === "Pending")!; expect((await call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked and agreed with the team" }, casey.c)).status).toBe(200); };
  for (const name of ["ISO certificate", "SOC 2 report", "Pen test summary"]) await call("POST", "ws/trust/resources", { name, access: "On request, NDA" }, jordan.c);
  const [iso, soc, pen] = (await data()).resources;
  for (const x of [iso, soc, pen]) expect((await call("POST", `ws/trust/resources/${x.id}/file`, { name: `${x.id}.pdf` }, jordan.c, PDF)).status).toBe(200);
  await call("POST", `ws/trust/resources/${iso.id}/visibility`, {}, jordan.c); await approve("trust.publish");
  await call("POST", "ws/trust/public-page", { enabled: true }, jordan.c); await approve("trust.public-page");
  const page = async (c: Cookies = {}) => body<Page>(await call("GET", "trust-public/acme-eu", {}, c));
  const visit = async (email: string) => {
    await call("POST", "trust-public/acme-eu/code", { email });
    const v = await call("POST", "trust-public/acme-eu/verify", { email, code: /is (\d{6})/.exec(sent[sent.length - 1].text)![1] });
    return { [VCOOKIE]: v.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] } as Cookies;
  };
  return { jordan, casey, val, data, approve, page, visit, iso, soc, pen };
}

/** BP-038: what a visitor states about themselves with a request (synthetic). */
const WHO = { name: "Bea Buyer", company: "Customer Test Ltd", relationship: "customer" };

const TERMS = "Test terms for the synthetic company. ".repeat(8).trim(); const TERMS2 = "Second test terms for the company. ".repeat(8).trim();
const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const REASON = "Left the customer last week";
const raw = <T,>(work: (t: Parameters<Parameters<MemoryWsStore["tx"]>[2]>[0]) => Promise<T>) => ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, work);
const mails = (to: string, re: RegExp) => sent.filter((m) => m.to === to && re.test(m.subject));
type Row = { id: string; email: string; name: string; org: string; version: number; sha256: string; at: string; ip: string; basis: string };
type Admin = Data & { accounts: { id: string; people: { key: string; email: string; nda: string; access: string[]; stated?: object }[] }[]; requests: { id: string; stated?: object }[]; nda: { version: number; next: { version: number; starts: string; again: boolean } | null; pending: string | null; versions: { version: number }[] }; privacyUrl: string };
/** Two visitors of one customer account, each granted the SOC 2 report and the pen test, with the NDA accepted. */
async function customers() {
  const s = await setup(); const admin = async () => (await s.data()) as Admin;
  const ask = async (email: string, who: object = WHO) => { const c = await s.visit(email); const r = await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...who }, c); return { c, r }; };
  const grant = async () => { const q = (await admin()).requests[0]; expect((await call("POST", `ws/trust/requests/${q.id}/approve`, { resourceIds: [s.soc.id, s.pen.id] }, s.casey.c)).status).toBe(200); };
  const accept = async (c: Cookies, version = 0) => (await call("POST", "trust-public/acme-eu/nda", { version }, c)).status;
  const dl = async (c: Cookies, id = s.soc.id) => (await call("GET", `trust-public/acme-eu/files/${id}/download`, {}, c)).status;
  const ana = (await ask("ana@customer.example")).c; await grant(); const ben = (await ask("ben@customer.example", { ...WHO, name: "Ben Buyer" })).c; await grant();
  expect(await accept(ana)).toBe(200); expect(await accept(ben)).toBe(200);
  const acc = async () => (await admin()).accounts[0]; const key = async (email: string) => ((await admin()).accounts[0].people as { key: string; email: string }[]).find((x) => x.email === email)!.key;
  const records = async () => body<{ records: Row[] }>(await call("GET", `ws/trust/accounts/${(await acc()).id}/nda-records`, {}, s.jordan.c)).records;
  const newNda = (b: object, c = s.jordan.c) => call("POST", "ws/trust/nda-terms", { text: TERMS, ...b }, c);
  return { ...s, admin, ask, grant, accept, dl, ana, ben, acc, key, records, newNda };
}

describe("BP-038: the public request says who is asking", () => {
  it("refuses a request without a full name, a company or a known relationship, and keeps nothing of it", async () => {
    const { visit, data } = await setup(); const c = await visit("bea@customer.example");
    const ask = async (b: object) => body<{ error: string }>(await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO, ...b }, c)).error;
    expect(await ask({ name: "" })).toBe("Enter your full name."); expect(await ask({ name: "12" })).toBe("Enter your full name."); expect(await ask({ name: { a: 1 } })).toBe("Enter your full name.");
    expect(await ask({ company: " " })).toBe("Enter your company's name."); expect(await ask({ relationship: "friend" })).toBe("Choose your relationship with the company.");
    expect(await ask({ name: "x".repeat(121) })).toMatch(/at most 120/); expect((await data()).requests).toEqual([]);
    expect(statedIdentity({ name: " Bea\n Buyer ", company: "C1", relationship: "partner" })).toEqual({ name: "Bea Buyer", org: "C1", relationship: "partner" });
  });
  it("shows them to the approver, keeps them on the viewer and on the NDA record", async () => {
    const { visit, admin, records } = await customers(); expect((await records()).find((x) => x.email === "ana@customer.example")).toMatchObject({ name: "Bea Buyer", org: "Customer Test Ltd" });
    const p = (await admin()).accounts[0].people[0]; expect(p.stated).toEqual({ name: "Bea Buyer", org: "Customer Test Ltd", relationship: "customer" });
    const c = await visit("new@other.example"); await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO, relationship: "prospect" }, c);
    expect((await admin()).requests[0].stated).toEqual({ name: "Bea Buyer", org: "Customer Test Ltd", relationship: "prospect" });
  });
  it("stamps a visitor's copy with what they stated, marked as stated, beside the verified address and the reference", async () => {
    const { soc, ana, ask, grant, accept } = await customers();
    const copy = async (c: Cookies) => { const r = await call("GET", `trust-public/acme-eu/files/${soc.id}/view`, {}, c); expect(r.status).toBe(200); return { ref: r.headers!["x-selvara-download-ref"], lines: (await drawnText(r.bytes as Uint8Array)).map((x) => x.text) }; };
    const a = await copy(ana); expect(a.lines).toHaveLength(2); // the diagonal and the footer
    for (const l of a.lines) expect(l).toMatch(new RegExp(`^CONFIDENTIAL \u00b7 Bea Buyer \\(stated\\) \u00b7 ana@customer\\.example \u00b7 Customer Test Ltd \\(stated\\) \u00b7 [0-9: -]{16} UTC \u00b7 Ref ${a.ref}$`));
    const max = (await ask("max@longname.example", { ...WHO, name: "N".repeat(120), company: "C".repeat(120) })).c; await grant(); expect(await accept(max)).toBe(200);
    const m = await copy(max); for (const l of m.lines) { expect(l).toContain(" \u00b7 max@longname.example \u00b7 "); expect(l.endsWith(`UTC \u00b7 Ref ${m.ref}`)).toBe(true); }
  });
  it("a request and a viewer from before, without them, still work and read as not given", async () => {
    const { admin, casey, visit, soc, dl, accept, jordan } = await customers();
    await raw((t) => t.insert("trust-request", "TR-90", { id: "TR-90", who: "old@older.example", whoId: "", company: "Older", resource: "Documents under NDA", resourceId: "", reason: "Vendor due diligence", at: iso(clock), atMs: clock, status: "Pending" }));
    expect((await admin()).requests[0]).not.toHaveProperty("stated");
    expect((await call("POST", "ws/trust/requests/TR-90/approve", { resourceIds: [soc.id] }, casey.c)).status).toBe(200);
    const c = await visit("old@older.example"); expect(await accept(c)).toBe(200); expect(await dl(c)).toBe(200);
    const file = await call("GET", `trust-public/acme-eu/files/${soc.id}/view`, {}, c); expect((await drawnText(file.bytes as Uint8Array))[0].text).toMatch(/^CONFIDENTIAL \u00b7 old@older\.example \u00b7 Older \u00b7 /); // the account's label
    const all = body<{ records: Row[] }>(await call("GET", "ws/trust/nda-records", {}, jordan.c)).records;
    expect(all.find((x) => x.email === "old@older.example")).toMatchObject({ name: "Not given", org: "Not given" });
  });
});

describe("BP-037: each NDA acceptance is kept as its own record", () => {
  it("holds the signer, the version, the full hash, the time, the address and the basis, and the signer gets a copy", async () => {
    const { records } = await customers(); const x = (await records()).find((r) => r.email === "ana@customer.example")!;
    expect(x).toMatchObject({ id: "NA-1", name: "Bea Buyer", org: "Customer Test Ltd", version: 0, ip: "198.51.100.7", basis: "Email address confirmed with a one-time code" });
    expect(x.sha256).toMatch(/^[0-9a-f]{64}$/); expect(x.at).toMatch(/T.*Z$/);
    const copy = mails("ana@customer.example", /^Your copy of the NDA/); expect(copy).toHaveLength(1); expect(copy[0].text).toContain("Mutual non-disclosure terms"); expect(copy[0].text).toContain(x.sha256);
    expect(mails("ben@customer.example", /^Your copy of the NDA/)).toHaveLength(1);
  });
  it("a member's acceptance is recorded too", async () => {
    const { val, jordan, data, soc, casey } = await setup();
    await call("POST", "ws/trust/access-requests", { reason: "Annual supplier review" }, val.c);
    await call("POST", `ws/trust/requests/${(await data()).requests[0].id}/approve`, { resourceIds: [soc.id] }, casey.c);
    expect((await call("POST", "ws/trust/nda", { version: 0 }, val.c)).body).toEqual({ ok: true, copied: true });
    const all = body<{ records: Row[] }>(await call("GET", "ws/trust/nda-records", {}, jordan.c)).records;
    expect(all).toMatchObject([{ email: "val@customer.example", name: "Val Viewer", version: 0, basis: "Signed in to Selvara as a member" }]);
  });
  it("revoking, approving again, accepting again and a new version never change it", async () => {
    const { records, jordan, acc, ask, grant, accept, newNda, approve } = await customers(); const before = (await records()).map((x) => JSON.stringify(x));
    const kept = async () => { const now = (await records()).map((x) => JSON.stringify(x)); for (const x of before) expect(now).toContain(x); return now.length; };
    expect((await call("POST", `ws/trust/accounts/${(await acc()).id}/revoke`, { reason: "The contract has ended" }, jordan.c)).status).toBe(200); expect(await kept()).toBe(2);
    clock += 1000; const { c } = await ask("ana@customer.example"); await grant(); expect(await accept(c)).toBe(200); expect(await kept()).toBe(3); // revoking signed them out
    await newNda({}); await approve("trust.nda"); expect(await accept(c, 1)).toBe(200); expect(await kept()).toBe(4);
  });
  it("cannot be changed or removed through the store", async () => {
    await customers();
    await expect(raw(async (t) => { const r = (await t.get<NdaRecord>("trust-nda-acceptance", "NA-1"))!; await t.update("trust-nda-acceptance", r.id, { ...r.data, name: "Someone else" }, r.version); })).rejects.toThrow(/cannot be changed/);
    await expect(raw(async (t) => { const r = (await t.get("trust-nda-acceptance", "NA-1"))!; await t.remove("trust-nda-acceptance", r.id, r.version); })).rejects.toThrow(/cannot be changed/);
  });
  it("is read and exported by admins and owners only, and the export is audited and asks for a step-up", async () => {
    const { val, casey, acc, jordan } = await customers(); const id = (await acc()).id;
    expect((await call("GET", `ws/trust/accounts/${id}/nda-records`, {}, val.c)).status).toBe(403); expect((await call("GET", "ws/trust/nda-records", {}, val.c)).status).toBe(403);
    expect((await call("GET", `ws/trust/accounts/${id}/nda-records`, {}, casey.c)).status).toBe(200);
    expect((await call("POST", "ws/exports/nda-records", {}, val.c)).status).toBe(403);
    expect((await call("POST", "ws/exports/nda-records", {}, jordan.c)).body).toMatchObject({ code: "STEP_UP_REQUIRED" });
    const up = await call("POST", "me/step-up", { purpose: "export:nda-records", method: "totp", password: PW, code: await code("jordan@acme.example") }, jordan.c);
    const r = await call("POST", "ws/exports/nda-records", { stepUp: body<{ token: string }>(up).token, filter: { filters: { account: id } } }, jordan.c); expect(r.status, JSON.stringify(r.body)).toBe(200);
    const csv = new TextDecoder().decode(r.bytes as Uint8Array); expect(csv.split("\r\n")).toHaveLength(3); expect(csv).toContain("ana@customer.example"); expect(csv).toMatch(/[0-9a-f]{64}/);
    expect(log("data.exported").at(-1)!.target).toMatch(/^Trust Center NDA records: 2 of 2 rows/);
  });
});

describe("BP-034: one viewer is revoked, or loses one document", () => {
  it("ends that viewer's documents, sessions and open links at once; the colleague keeps theirs", async () => {
    const { ana, ben, dl, acc, key, jordan, page, records, visit } = await customers(); const id = (await acc()).id; const viewer = await key("ana@customer.example");
    const revoke = (b: object) => call("POST", `ws/trust/accounts/${id}/viewers/revoke`, { viewer, reason: REASON, ...b }, jordan.c);
    expect((await revoke({ reason: "short" })).body).toEqual({ error: "Give a reason of at least 10 characters." }); expect((await revoke({ viewer: "e:nobody" })).status).toBe(404); expect(await dl(ana)).toBe(200);
    expect((await revoke({})).status).toBe(200);
    expect(await dl(ana)).toBe(401); expect((await page(ana)).visitor).toBeNull(); // the session ended
    expect(await dl(ben)).toBe(200); expect((await page(ben)).visitor!.account!.access).toEqual(["SOC 2 report", "Pen test summary"]);
    clock += 1000; const again = await visit("ana@customer.example"); expect(await dl(again)).toBe(404); expect((await page(again)).visitor!.account).toBeNull(); // a new session opens nothing
    expect((await acc()).people.map((x) => x.email)).toEqual(["ben@customer.example"]); expect(await records()).toHaveLength(2);
    const e = log("trust.viewer.revoked").at(-1)!; expect(e.target).toContain(REASON); expect(e.target).toContain("SOC 2 report"); expect(e.target).not.toContain("ana@customer.example");
    const m = mails("ana@customer.example", /access changed/); expect(m).toHaveLength(1); expect(m[0].text).not.toContain(REASON);
    expect((await revoke({})).status).toBe(404);
  });
  it("takes one document back; the viewer keeps the other and their session", async () => {
    const { ana, ben, dl, acc, key, jordan, soc, pen, iso: pub } = await customers(); const id = (await acc()).id; const viewer = await key("ana@customer.example");
    const take = (b: object) => call("POST", `ws/trust/accounts/${id}/viewers/documents/remove`, { viewer, resourceId: soc.id, reason: REASON, ...b }, jordan.c);
    expect((await take({ reason: "" })).status).toBe(400); expect((await take({ resourceId: pub.id })).status).toBe(404); // never granted
    expect((await take({})).status).toBe(200); expect(await dl(ana)).toBe(404); expect(await dl(ana, pen.id)).toBe(200); expect(await dl(ben)).toBe(200);
    expect(log("trust.viewer.document_removed").at(-1)!.target).toMatch(/before: SOC 2 report, Pen test summary; now: Pen test summary; reason:/);
    expect(mails("ana@customer.example", /access changed/)[0].text).toContain("SOC 2 report");
  });
  it("a company without a public page is named in its emails by its own name", async () => {
    const { acc, key, jordan, newNda, approve } = await customers(); await call("POST", "ws/trust/public-page", { enabled: false }, jordan.c);
    await raw(async (t) => { const r = (await t.get<Settings>("trust-settings", "settings"))!; delete r.data.publicPage; await t.update("trust-settings", r.id, r.data, r.version); });
    await call("POST", `ws/trust/accounts/${(await acc()).id}/viewers/revoke`, { viewer: await key("ana@customer.example"), reason: REASON }, jordan.c); expect(mails("ana@customer.example", /^Acme Test Co Trust Center: your access changed/)).toHaveLength(1);
    await newNda({}); await approve("trust.nda"); expect(mails("ben@customer.example", /^Acme Test Co: a new version of the NDA/)).toHaveLength(1);
  });
  it("is for admins and owners only, and needs an active account", async () => {
    const { val, acc, key, jordan } = await customers(); const id = (await acc()).id; const viewer = await key("ana@customer.example");
    for (const p of ["revoke", "documents/remove"]) expect((await call("POST", `ws/trust/accounts/${id}/viewers/${p}`, { viewer, reason: REASON }, val.c)).status).toBe(403);
    await call("POST", `ws/trust/accounts/${id}/revoke`, { reason: "The contract has ended" }, jordan.c);
    expect((await call("POST", `ws/trust/accounts/${id}/viewers/revoke`, { viewer, reason: REASON }, jordan.c)).body).toEqual({ error: "Access is already revoked." });
  });
});

describe("BP-035: a new NDA version needs a second person", () => {
  it("is refused when no other active admin or owner could approve it, and accepted once one is active", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "owner", "Casey Morgan"); await member("val@acme.example", "viewer", "Val Viewer");
    const ask = () => call("POST", "ws/trust/nda-terms", { text: TERMS }, jordan.c); const m = dir.memberships.find((x) => x.userId === casey.id)!; const pending = async () => body<Data>(await call("GET", "ws/data/trust", {}, jordan.c)).approvals.filter((x) => x.kind === "trust.nda");
    m.status = "Suspended"; expect(await ask()).toMatchObject({ status: 400, body: { error: "Nobody could approve this: it needs an active admin or owner other than you. Resume or invite one first." } }); expect(await pending()).toEqual([]);
    m.status = "Active"; expect((await ask()).status).toBe(200); expect(await pending()).toHaveLength(1);
  });
  it("the first version too: the requester cannot approve it, and nothing changes until someone else does", async () => {
    const { newNda, admin, jordan, ana, dl, approve } = await customers();
    expect((await newNda({})).body).toEqual({ version: 1, pending: true }); expect((await admin()).nda.version).toBe(0); expect(await dl(ana)).toBe(200);
    const ap = (await admin()).nda.pending!; expect(ap).toBeTruthy(); expect((await newNda({ text: TERMS2 })).body).toMatchObject({ error: expect.stringMatching(/already awaiting approval/) });
    expect((await call("POST", `ws/four-eyes/${ap}/approve`, { reason: "Approving my own wording" }, jordan.c)).status).toBe(403); expect((await admin()).nda.version).toBe(0);
    await approve("trust.nda"); expect((await admin()).nda).toMatchObject({ version: 1, pending: null }); expect(await dl(ana)).toBe(403); // must accept again by default
    expect(log("trust.nda.version.published").at(-1)!.target).toMatch(/requested by Jordan Avery, approved by Casey Morgan/);
    for (const to of ["ana@customer.example", "ben@customer.example"]) expect(mails(to, /new version of the NDA/)).toHaveLength(1); // told once
    await admin(); expect(sent.filter((m) => /new version of the NDA/.test(m.subject))).toHaveLength(2);
    expect((await admin()).approvals.find((x) => x.id === ap)).toMatchObject({ status: "Approved", payload: { text: "" } });
  });
  it("current viewers may keep their acceptance; it still lapses, and the next version can end it", async () => {
    const { newNda, ana, dl, approve, page, accept } = await customers();
    await newNda({ again: false }); await approve("trust.nda"); expect(await dl(ana)).toBe(200); expect((await page(ana)).visitor!.account!.nda).toBe("Accepted");
    expect(sent.filter((m) => /new version of the NDA/.test(m.subject))).toHaveLength(0);
    await newNda({ text: TERMS2 }); await approve("trust.nda"); expect(await dl(ana)).toBe(403); expect(await accept(ana, 1)).toBe(409); expect(await accept(ana, 2)).toBe(200); expect(await dl(ana)).toBe(200);
    // the rule itself: an acceptance of version 0 counts under a kept version 1, a missing choice never keeps it
    const v = { text: "x", sha256: "y", at: "", atMs: 0, by: "", byId: "" }; const p = { key: "k", email: "e", nda: { at: iso(clock), by: "e", version: 0, until: clock + DAY } };
    expect(ndaState(p, ndaCurrent({ nda: [{ ...v, version: 1, keep: true }] }, clock), clock)).toBe("accepted"); expect(ndaState(p, ndaCurrent({ nda: [{ ...v, version: 1 }] }, clock), clock)).toBe("new-version");
    expect(ndaState(p, ndaCurrent({ nda: [{ ...v, version: 1, keep: true }] }, clock), clock + 2 * DAY)).toBe("expired");
  });
  it("starts on its date: on the first read, and the scheduled job records it and emails the viewers", async () => {
    const { newNda, admin, visit, dl, approve, ana } = await customers();
    expect((await newNda({ starts: iso(clock) })).status).toBe(400); expect((await newNda({ starts: "2027-02-31" })).status).toBe(400); expect((await newNda({ starts: iso(clock + 400 * DAY) })).status).toBe(400);
    const starts = iso(clock + 3 * DAY); expect((await newNda({ starts })).status).toBe(200); await approve("trust.nda");
    expect((await admin()).nda).toMatchObject({ version: 0, next: { version: 1, starts, again: true } }); expect(await dl(ana)).toBe(200); expect(mails("ana@customer.example", /new version/)).toHaveLength(0);
    clock = Date.parse(`${starts}T00:00:00Z`) + 1000; const c = await visit("ana@customer.example"); expect(await dl(c)).toBe(403); // in force by the time alone
    await runTick(d, ["trust-grant-expiry"]);
    const s = await raw(async (t) => (await t.get<Settings>("trust-settings", "settings"))!.data); expect(s.ndaNext).toBeUndefined(); expect(s.nda!.map((x) => x.version)).toEqual([1]); expect(s.ndaTell).toBeUndefined();
    expect(mails("ana@customer.example", /new version/)).toHaveLength(1); expect(log("trust.nda.version.published").at(-1)!.target).toContain(`started on ${starts}`);
  });
  it("a scheduled version whose number was taken meanwhile gets the next one, and an acceptance of the other text does not count for it", async () => {
    const { newNda, admin, visit, dl, accept, approve } = await customers(); const starts = iso(clock + 3 * DAY); await newNda({ starts, again: false }); await approve("trust.nda");
    // after a rollback, a server from before BP-035 publishes other wording under the same number and leaves the scheduled one in place
    await raw(async (t) => { const r = (await t.get<Settings>("trust-settings", "settings"))!; r.data.nda = [{ version: 1, text: TERMS2, sha256: "b".repeat(64), at: iso(clock), atMs: clock, by: "Jordan Avery", byId: "x" }]; await t.update("trust-settings", r.id, r.data, r.version); });
    const ana = await visit("ana@customer.example"); expect(await accept(ana, 1)).toBe(200); expect(await dl(ana)).toBe(200); expect((await admin()).nda).toMatchObject({ version: 1, next: { version: 2, again: true } });
    clock = Date.parse(`${starts}T00:00:00Z`) + 1000; const c = await visit("ana@customer.example"); expect(await dl(c)).toBe(403); // by the time alone, before the job records it
    await runTick(d, ["trust-grant-expiry"]); const s = await raw(async (t) => (await t.get<Settings>("trust-settings", "settings"))!.data); expect(s.ndaNext).toBeUndefined(); expect(s.nda!.map((x) => [x.version, x.text])).toEqual([[1, TERMS2], [2, TERMS]]);
    expect(log("trust.nda.version.published").at(-1)!.target).toContain("approved as version 1, a number another version has taken since"); expect(mails("ana@customer.example", /new version/)).toHaveLength(1);
    expect(await dl(c)).toBe(403); expect(await accept(c, 1)).toBe(409); expect(await accept(c, 2)).toBe(200); expect(await dl(c)).toBe(200);
  });
  it("two texts already stored under one number: only an acceptance of the wording in force counts", () => {
    const v = { version: 4, text: "x", at: "", atMs: 0, by: "", byId: "" }; const cur = ndaCurrent({ nda: [{ ...v, sha256: "a" }, { ...v, sha256: "b" }] }, clock);
    const p = (sha256?: string) => ({ key: "k", email: "e", nda: { at: iso(clock), by: "e", version: 4, until: clock + DAY, ...(sha256 ? { sha256 } : {}) } });
    expect(ndaState(p("a"), cur, clock)).toBe("new-version"); expect(ndaState(p("b"), cur, clock)).toBe("accepted");
  });
  it("an approved version that has not started is withdrawn with a reason: the wording and every acceptance stay", async () => {
    const { newNda, admin, approve, jordan, casey, val, visit, dl } = await customers(); const starts = iso(clock + 3 * DAY);
    const drop = (b: object, c = jordan.c) => call("POST", "ws/trust/nda-terms/scheduled/withdraw", { reason: "Legal keeps the current wording", ...b }, c);
    expect((await drop({ sha256: "" })).body).toEqual({ error: "No approved version is waiting to start." });
    await newNda({ starts }); await approve("trust.nda"); const { sha256 } = ((await admin()).nda.next as unknown as { sha256: string });
    expect((await drop({ sha256 }, val.c)).status).toBe(403); expect((await drop({ sha256: "0".repeat(64) })).status).toBe(409); expect((await drop({ sha256, reason: "short" })).body).toEqual({ error: "Give a reason of at least 10 characters." });
    expect((await admin()).nda.next).toMatchObject({ version: 1, starts }); expect((await drop({ sha256 })).body).toEqual({ version: 1 }); expect((await admin()).nda).toMatchObject({ version: 0, next: null });
    const e = log("trust.nda.version.withdrawn"); expect(e).toHaveLength(1); expect(e[0].target).toMatch(new RegExp(`requested by Jordan Avery, approved by Casey Morgan, was to start on ${starts}; version 0 stays in force; reason: Legal keeps`));
    const told = async (id: string) => (await store.noticesOf(id, 100)).map((n) => n.text).filter((x) => x.includes(`was to start on ${starts} was withdrawn`)); expect(await told(casey.id)).toHaveLength(1); expect(await told(jordan.id)).toHaveLength(0); // whoever approved it, not the one who withdrew it
    clock = Date.parse(`${starts}T00:00:00Z`) + 1000; await runTick(d, ["trust-grant-expiry"]); expect(await dl(await visit("ana@customer.example"))).toBe(200); expect(mails("ana@customer.example", /new version/)).toHaveLength(0);
  });
  it("once it has started, a version can no longer be withdrawn", async () => {
    const { newNda, admin, approve, jordan } = await customers(); const starts = iso(clock + DAY); await newNda({ starts }); await approve("trust.nda"); const { sha256 } = ((await admin()).nda.next as unknown as { sha256: string });
    await raw(async (t) => { const r = (await t.get<Settings>("trust-settings", "settings"))!; r.data.ndaNext!.startsMs = clock; await t.update("trust-settings", r.id, r.data, r.version); }); // its moment has come, not yet recorded
    expect((await call("POST", "ws/trust/nda-terms/scheduled/withdraw", { sha256, reason: "Legal keeps the current wording" }, jordan.c)).body).toEqual({ error: "No approved version is waiting to start." });
  });
  it("a request that replaces a scheduled version says so, tells its approver, and is refused when that version changed meanwhile", async () => {
    const { newNda, admin, approve, jordan, casey } = await customers(); const starts = iso(clock + 3 * DAY); await newNda({ starts }); expect((await admin()).approvals.find((x) => x.status === "Pending")).toMatchObject({ payload: { replaces: null } });
    await approve("trust.nda"); await newNda({ text: TERMS2 });
    const ask = async () => (await admin()).approvals.find((x) => x.kind === "trust.nda" && x.status === "Pending") as unknown as { id: string; title: string; payload: { replaces: { starts: string } } };
    expect((await ask()).title).toContain(`replaces the approved version that was to start on ${starts}`); expect((await ask()).payload.replaces).toMatchObject({ starts });
    expect(log("trust.nda.version.requested").at(-1)!.target).toContain(`replaces the approved version that was to start on ${starts}`);
    // the scheduled version is withdrawn before the decision: the approver would no longer approve what the request says
    const { sha256 } = ((await admin()).nda.next as unknown as { sha256: string }); expect((await call("POST", "ws/trust/nda-terms/scheduled/withdraw", { sha256, reason: "Legal keeps the current wording" }, jordan.c)).status).toBe(200);
    const no = await call("POST", `ws/four-eyes/${(await ask()).id}/approve`, { reason: "Checked and agreed with Legal" }, casey.c); expect(no.status).toBe(403); expect(body<{ error: string }>(no).error).toMatch(/waiting to start changed after this request/);
    expect((await call("POST", `ws/four-eyes/${(await ask()).id}/withdraw`, {}, jordan.c)).status).toBe(200);
    // asked again with a version waiting, and approved: it is replaced, in the log and for the person who asked for it
    await newNda({ starts }); await approve("trust.nda"); await newNda({ text: TERMS2 }); await approve("trust.nda");
    expect((await admin()).nda).toMatchObject({ version: 1, next: null }); expect(log("trust.nda.version.published").at(-1)!.target).toContain(`replaces the approved version that was to start on ${starts}`);
    expect((await store.noticesOf(jordan.id, 100)).some((n) => n.text.includes("was replaced by Casey Morgan"))).toBe(true);
  });
  it("a request written against wording that has changed since is refused when approved", async () => {
    const { newNda, admin, casey } = await customers(); await newNda({});
    await raw(async (t) => { const r = (await t.get<Settings>("trust-settings", "settings"))!; r.data.nda = [{ version: 1, text: TERMS2, sha256: "z", at: "", atMs: 0, by: "", byId: "" }]; await t.update("trust-settings", r.id, r.data, r.version); });
    const r = await call("POST", `ws/four-eyes/${(await admin()).nda.pending}/approve`, { reason: "Checked and agreed with Legal" }, casey.c); expect(r.status).toBe(403); expect(body<{ error: string }>(r).error).toMatch(/The NDA changed after this request/);
  });
});

describe("BP-022: legal links and the company's privacy notice", () => {
  it("Selvara's own list stays empty until Legal supplies addresses", () => { expect(LEGAL_LINKS).toEqual([]); });
  it("a company admin sets an https link, shown on the public page and to members; anything else is refused", async () => {
    const { jordan, casey, val, data, page } = await setup(); const set = (url: unknown, c = jordan.c) => call("POST", "ws/trust/privacy-link", { url }, c);
    expect((await page()).privacyUrl).toBe("");
    for (const bad of ["http://acme.example/privacy", "javascript:alert(1)", "https://u:p@acme.example/", "https://localhost/x", "acme.example/privacy", 'https://acme.example/"x']) expect((await set(bad)).status, bad).toBe(400);
    expect((await set("https://acme.example/privacy", casey.c)).status).toBe(403); expect((await set("https://acme.example/privacy", val.c)).status).toBe(403);
    expect((await set("https://acme.example/privacy")).status).toBe(200); expect((await page()).privacyUrl).toBe("https://acme.example/privacy"); expect((await data(val.c)).public.privacyUrl).toBe("https://acme.example/privacy");
    expect(log("trust.privacy_link.changed").at(-1)!.target).toBe("none → https://acme.example/privacy");
    expect((await set("")).status).toBe(200); expect((await page()).privacyUrl).toBe(""); expect(privacyLink("https://acme.example/privacy")).toEqual({ url: "https://acme.example/privacy" });
  });
});
