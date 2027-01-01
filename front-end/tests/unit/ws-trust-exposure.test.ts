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
import { onePagePdf } from "./pdfFixture";

/* Security fix F1-02: what the Trust Center shows to people outside the company. Sections the company does not publish are left out of
   what the server sends (the anonymous page and the Viewer/Vendor view); the live control status needs a second admin to be shown;
   documents under NDA are counted, never named, until granted; each viewer accepts the NDA for themselves; accounts reference documents by
   id, so a rename never changes access; records from before are migrated when read. Synthetic people, companies and addresses only. */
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
describe("Trust Center sections (F1-02)", () => {
  it("leaves hidden sections out of the anonymous page and the member view; live control status is off by default", async () => {
    const { jordan, val, data, page } = await setup();
    const both = async () => [await page(), (await data(val.c)).public];
    expect((await data()).sections).toEqual({ faq: true, subprocessors: true, updates: true, documents: true, controls: false });
    for (const p of await both()) { for (const k of ["faq", "subprocessors", "updates", "documents", "ndaCount"]) expect(p, k).toHaveProperty(k); expect(p).not.toHaveProperty("controls"); }
    for (const section of ["faq", "subprocessors", "updates", "documents"]) expect((await call("POST", "ws/trust/sections", { section, on: false }, jordan.c)).body).toMatchObject({ on: false, pending: false });
    for (const p of await both()) for (const k of ["faq", "subprocessors", "updates", "documents", "ndaCount", "controls"]) expect(p, k).not.toHaveProperty(k);
    expect(JSON.stringify(await page())).not.toContain("ISO certificate");
    expect((await data(val.c)).resources).toEqual([]); // nothing to open either
    expect((await call("GET", `trust-public/acme-eu/files/${(await data()).resources[0].id}/download`)).status).toBe(404);
    expect((await call("POST", "ws/trust/sections", { section: "faq", on: false }, jordan.c)).status).toBe(400); // already hidden
    expect((await call("POST", "ws/trust/sections", { section: "faq", on: true }, val.c)).status).toBe(403); // admins and owners only
    expect((await call("POST", "ws/trust/sections", { section: "faq", on: true }, jordan.c)).body).toMatchObject({ on: true, pending: false }); // on again at once
    expect(await page()).toHaveProperty("faq");
    expect(log("trust.section.changed").map((x) => x.target)).toContain("Frequently asked questions → hidden");
    expect((await data()).modeHist.map((x) => x.change)).toContain("Frequently asked questions hidden from visitors");
  });
  it("shows the live control status only after a different admin or owner approves; the requester cannot; hiding it is immediate", async () => {
    const { jordan, casey, val, data, page } = await setup();
    expect((await call("POST", "ws/trust/sections", { section: "controls", on: true }, jordan.c)).body).toMatchObject({ on: false, pending: true });
    expect((await call("POST", "ws/trust/sections", { section: "controls", on: true }, casey.c)).body).toEqual({ error: "Showing the live control status is already awaiting approval." });
    const ap = (await data()).approvals.find((x) => x.kind === "trust.section-controls")!;
    expect((await data()).sectionsPending).toBe(ap.id);
    expect((await call("POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Approving my own request" }, jordan.c)).status).toBe(403);
    expect(await page()).not.toHaveProperty("controls");
    expect((await call("POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Agreed to publish our posture" }, casey.c)).status).toBe(200);
    expect(await page()).toHaveProperty("controls"); expect((await data(val.c)).public).toHaveProperty("controls");
    expect((await data()).sections.controls).toBe(true);
    expect((await call("POST", "ws/trust/sections", { section: "controls", on: false }, jordan.c)).body).toMatchObject({ on: false, pending: false });
    expect(await page()).not.toHaveProperty("controls");
    expect(log("trust.section.requested")).toHaveLength(1); expect(log("trust.section.changed").map((x) => x.target)).toEqual([expect.stringMatching(/^Live control status → shown \(approved by Casey Morgan/), "Live control status → hidden"]);
  });
});

describe("Documents under NDA (F1-02)", () => {
  it("are counted, not named, until granted; the approver chooses which; names appear once granted", async () => {
    const { jordan, casey, data, page, visit, iso, soc, pen } = await setup();
    const names = (p: Page) => (p.documents ?? []).map((x) => x.name);
    expect(names(await page())).toEqual(["ISO certificate"]); expect((await page()).ndaCount).toBe(2);
    const vc = await visit("buyer@customer.example");
    expect(names(await page(vc))).toEqual(["ISO certificate"]); expect((await page(vc)).ndaCount).toBe(2); // verified, nothing granted yet
    expect((await call("POST", "trust-public/acme-eu/requests", { reason: "short" }, vc)).status).toBe(400); // a reason is required
    expect((await call("POST", "trust-public/acme-eu/requests", { resourceId: soc.id, reason: "Vendor due diligence" }, vc)).status).toBe(404); // cannot name one
    expect((await call("POST", "trust-public/acme-eu/requests", { resourceId: "TRS-99", reason: "Vendor due diligence" }, vc)).status).toBe(404); // same answer
    expect(body<{ queued: boolean }>(await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO }, vc)).queued).toBe(true);
    expect((await page(vc)).visitor!.requests.map((x) => x.resource)).toEqual(["Documents under NDA"]);
    const rq = (await data()).requests[0];
    expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: [] }, casey.c)).body).toEqual({ error: "Select at least one document under NDA to grant." });
    expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: [iso.id] }, casey.c)).status).toBe(400); // public: nothing to grant
    expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: [soc.id] }, casey.c)).status).toBe(200);
    const after = await page(vc);
    expect(names(after)).toEqual(["ISO certificate", "SOC 2 report"]); expect(after.ndaCount).toBe(1); expect(JSON.stringify(after)).not.toContain("Pen test summary");
    expect(after.visitor!.account).toEqual({ company: "Customer", nda: "Pending", access: ["SOC 2 report"], until: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(after.visitor!.requests[0].resource).toBe("Documents under NDA: SOC 2 report");
    expect(names(await page())).toEqual(["ISO certificate"]); // still nothing named for anyone else
    expect((await call("GET", `trust-public/acme-eu/files/${pen.id}/download`, {}, vc)).status).toBe(404); // not granted
    expect(log("trust.access.approved").at(-1)!.target).toContain("SOC 2 report");
    void jordan;
  });
  it("a member viewer sees the same: no names before the grant, then only what was granted", async () => {
    const { casey, val, data, soc } = await setup();
    const docs = async () => ((await data(val.c)).public as Page).documents!.map((x) => x.name);
    expect(await docs()).toEqual(["ISO certificate"]); expect((await data(val.c)).resources.map((x) => x.name)).toEqual(["ISO certificate"]);
    expect(body<{ queued: boolean }>(await call("POST", "ws/trust/access-requests", { reason: "Annual supplier review" }, val.c)).queued).toBe(true);
    await call("POST", `ws/trust/requests/${(await data()).requests[0].id}/approve`, { resourceIds: [soc.id] }, casey.c);
    expect(await docs()).toEqual(["ISO certificate", "SOC 2 report"]);
  });
});

describe("NDA per person and stable references (F1-02)", () => {
  it("one person's NDA never covers a colleague at the same company", async () => {
    const { casey, data, page, visit, soc } = await setup();
    const a = await visit("ana@customer.example"); const b = await visit("ben@customer.example");
    for (const c of [a, b]) {
      await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO }, c);
      const rq = (await data()).requests[0]; expect((await call("POST", `ws/trust/requests/${rq.id}/approve`, { resourceIds: [soc.id] }, casey.c)).status).toBe(200);
    }
    const acc = (await data()).accounts; expect(acc).toHaveLength(1); // one account for the company
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, a)).status).toBe(200);
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, a)).status).toBe(409); // already accepted, by them
    expect((await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, a)).status).toBe(200);
    expect(body<{ error: string }>(await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, b))).toEqual({ error: "Accept the NDA first." });
    expect((await page(b)).visitor!.account!.nda).toBe("Pending");
    expect((await data()).accounts[0].people).toMatchObject([{ email: "ana@customer.example", nda: expect.stringMatching(/^Accepted /), access: ["SOC 2 report"], until: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }, { email: "ben@customer.example", nda: "Pending", access: ["SOC 2 report"], until: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }]); // each granted it (GAP-061)
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, b)).status).toBe(200);
    expect((await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, b)).status).toBe(200);
    // the address is not the stored reference: the account keeps a keyed hash for each visitor
    const stored = await ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, async (t) => (await t.list<{ people: { key: string }[] }>("trust-account"))[0].data.people.map((p) => p.key));
    for (const k of stored) { expect(k).toMatch(/^e:[0-9a-f]{40}$/); expect(k).not.toContain("customer"); }
  });
  it("a rename never changes access", async () => {
    const { casey, data, visit, soc } = await setup();
    const vc = await visit("buyer@customer.example");
    await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO }, vc);
    await call("POST", `ws/trust/requests/${(await data()).requests[0].id}/approve`, { resourceIds: [soc.id] }, casey.c);
    await call("POST", "trust-public/acme-eu/nda", { version: 0 }, vc);
    await ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, async (t) => { const r = (await t.get<{ name: string }>("trust-resource", soc.id))!; await t.update("trust-resource", r.id, { ...r.data, name: "SOC 2 Type II report 2026" }, r.version); });
    expect((await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, vc)).status).toBe(200);
    expect((await data()).accounts[0]).toMatchObject({ accessIds: [soc.id], access: ["SOC 2 Type II report 2026"] });
  });
  it("migrates accounts from before: names become ids, unknown names are dropped and logged, an account-wide NDA counts for nobody", async () => {
    const { val, data, page, visit, soc } = await setup();
    await ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, async (t) => {
      await t.insert("trust-account", "TA-90", { id: "TA-90", company: "Customer", domain: "customer.example", nda: "Accepted 2026-10-01 by Val Viewer", viewers: ["buyer@customer.example", "val@customer.example"], access: ["SOC 2 report", "Retired policy"], status: "Active" });
    });
    const vc = await visit("buyer@customer.example");
    const p = await page(vc);
    expect(p.visitor!.account).toEqual({ company: "Customer", nda: "Pending", access: ["SOC 2 report"] });
    expect((await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, vc)).body).toEqual({ error: "Accept the NDA first." });
    expect(log("trust.account.access.dropped").map((x) => x.target)).toEqual(['Customer: "Retired policy" matches no document, access removed']);
    const stored = await ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, async (t) => (await t.get<{ access: string[]; people: { key: string; email: string }[] }>("trust-account", "TA-90"))!.data);
    expect(stored.access).toEqual([soc.id]); // saved back as ids
    expect(stored.people.find((x) => x.email === "val@customer.example")!.key).toBe(`u:${val.id}`); // a member is held by user id
    // the member viewer from the old record keeps the grant and accepts the NDA for themselves
    expect((await call("GET", `files/trust/${soc.id}/${soc.id}/download`, {}, val.c)).body).toEqual({ error: "Accept the NDA first." });
    expect((await call("POST", "ws/trust/nda", { version: 0 }, val.c)).status).toBe(200);
    expect((await call("GET", `files/trust/${soc.id}/${soc.id}/download`, {}, val.c)).status).toBe(200);
    expect((await data()).accounts[0].people).toEqual([{ key: expect.stringMatching(/^e:/), email: "buyer@customer.example", nda: "Pending", access: ["SOC 2 report"] }, { key: `u:${val.id}`, email: "val@customer.example", nda: expect.stringMatching(/^Accepted /), access: ["SOC 2 report"] }]); // viewers from before keep what the account held (GAP-061)
    expect(log("trust.account.access.dropped")).toHaveLength(1); // migrated once
  });
});

describe("versioned NDA (phase 3c)", () => {
  const TERMS = "Test terms for the synthetic company. ".repeat(8);
  async function granted() {
    const s = await setup(); const vc = await s.visit("buyer@customer.example");
    await call("POST", "trust-public/acme-eu/requests", { reason: "Vendor due diligence", ...WHO }, vc);
    await call("POST", `ws/trust/requests/${(await s.data()).requests[0].id}/approve`, { resourceIds: [s.soc.id] }, s.casey.c);
    return { ...s, vc, dl: async () => (await call("GET", `trust-public/acme-eu/files/${s.soc.id}/download`, {}, vc)).status };
  }
  it("a visitor reads the version in force and accepts that version; a stale version is refused", async () => {
    const { vc, page, dl } = await granted();
    const v = (await page(vc)).visitor as unknown as { ndaTerms: { version: number; text: string } };
    expect(v.ndaTerms.version).toBe(0); expect(v.ndaTerms.text).toMatch(/non-disclosure/i);
    expect((await call("POST", "trust-public/acme-eu/nda", {}, vc)).status).toBe(409); // no version read
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 1 }, vc)).status).toBe(409); // not the version in force
    expect(await dl()).toBe(403);
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, vc)).status).toBe(200);
    expect(await dl()).toBe(200);
    expect(log("trust.nda.accepted").at(-1)!.target).toMatch(/: version 0 \(sha256 [0-9a-f]{16}\), until \d{4}-\d\d-\d\d$/);
  });
  it("a new version, once a second admin or owner approves it, asks everyone again; only admins and owners publish one, and earlier versions are kept", async () => {
    const { jordan, val, vc, page, data, dl, approve } = await granted();
    await call("POST", "trust-public/acme-eu/nda", { version: 0 }, vc); expect(await dl()).toBe(200);
    expect((await call("POST", "ws/trust/nda-terms", { text: TERMS }, val.c)).status).toBe(403); // a viewer never publishes
    expect((await call("POST", "ws/trust/nda-terms", { text: "too short" }, jordan.c)).status).toBe(400);
    expect((await call("POST", "ws/trust/nda-terms", { text: TERMS }, jordan.c)).status).toBe(200);
    expect(await dl()).toBe(200); expect((await page(vc)).visitor!.account!.nda).toBe("Accepted"); // BP-035: nothing changes until it is approved
    await approve("trust.nda");
    expect((await call("POST", "ws/trust/nda-terms", { text: TERMS }, jordan.c)).status).toBe(400); // the same wording again
    expect(await dl()).toBe(403); // version 0 no longer opens documents
    expect((await page(vc)).visitor!.account!.nda).toBe("Again");
    expect((await data()).accounts[0].people[0].nda).toBe("New version, to accept again");
    const nda = (await data() as unknown as { nda: { version: number; text: string; versions: { version: number }[] } }).nda;
    expect(nda).toMatchObject({ version: 1, text: TERMS.trim() }); expect(nda.versions.map((x) => x.version)).toEqual([1]);
    expect(log("trust.nda.version.published")).toHaveLength(1);
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, vc)).status).toBe(409);
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 1 }, vc)).status).toBe(200);
    expect(await dl()).toBe(200);
  });
  it("an acceptance lapses after trust.ndaMonths (12 by default) and is accepted again", async () => {
    const { page, visit, soc, vc } = await granted();
    await call("POST", "trust-public/acme-eu/nda", { version: 0 }, vc);
    const dl = async (c: Cookies) => (await call("GET", `trust-public/acme-eu/files/${soc.id}/download`, {}, c)).status;
    clock += 60 * 86_400_000; let c = await visit("buyer@customer.example"); expect(await dl(c)).toBe(200); // the grant (90 days) and the NDA are both live
    // a long grant: move the grant's end out, then pass the NDA's 12 months
    await ws.tx({ id: "", name: "t", role: "admin", tenantId: ACME, ip: "x" }, clock, async (t) => { const r = (await t.list<{ people: { until?: number }[] }>("trust-account"))[0]; r.data.people[0].until = clock + 400 * 86_400_000; await t.update("trust-account", r.id, r.data, r.version); });
    clock += 310 * 86_400_000; c = await visit("buyer@customer.example"); expect(await dl(c)).toBe(403);
    expect((await page(c)).visitor!.account!.nda).toBe("Again");
    expect((await call("POST", "trust-public/acme-eu/nda", { version: 0 }, c)).status).toBe(200);
    expect(await dl(c)).toBe(200);
  });
});

describe("Library answers (BP-039)", () => {
  it("only a public answer reaches the page, the member view and the chatbot; not a verified one, an edited one, or any while the FAQ is hidden", async () => {
    const { jordan, casey, val, data, page, visit } = await setup(); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    await call("POST", "ws/trust/chatbot", { enabled: true }, jordan.c); const guest = await visit("buyer@customer.example"); const Q = "Where is customer data hosted?";
    const seen = async () => {
      const faq = [(await page()).faq, (await data(val.c)).public.faq] as ({ q: string; a: string }[] | undefined)[];
      const bot = [await call("POST", "trust-public/acme-eu/questions", { q: Q }, guest), await call("POST", "ws/trust/questions", { q: Q }, val.c)].map((r) => { expect(r.status).toBe(200); return body<{ ans: string | null }>(r).ans; });
      expect(faq[1]).toEqual(faq[0]); expect(bot[1]).toBe(bot[0]); return { faq: faq[0], bot: bot[0] };
    };
    const none = { faq: [], bot: null }; const id = body<{ id: string }>(await call("POST", "ws/answer-library", { q: Q, a: "In the EU." }, priya.c)).id;
    await call("POST", `ws/answer-library/${id}/verify`, {}, jordan.c); expect(await seen()).toEqual(none); // verified is internal
    const rec = ws.rows.get([...ws.rows.keys()].find((x) => x.includes(`answer\u0000${id}`))!)! as { data: Record<string, unknown> };
    delete rec.data.visibility; expect(await seen()).toEqual(none); // verified before answers had a visibility
    rec.data.visibility = "public"; expect(await seen()).toEqual(none); // without the approved wording: deny by default
    delete rec.data.visibility;
    const publish = async () => { expect((await call("POST", "ws/answer-visibility", { ids: [id], visibility: "public" }, jordan.c)).status).toBe(200); expect(await seen()).toEqual(none);
      const a = body<{ approvals: { id: string; kind: string }[] }>(await call("GET", "ws/data/questionnaires", {}, jordan.c)).approvals.find((x) => x.kind === "q.publish")!;
      expect((await call("POST", `ws/four-eyes/${a.id}/approve`, { reason: "Checked and agreed with the team" }, casey.c)).status).toBe(200); };
    await publish(); expect(await seen()).toEqual({ faq: [{ q: Q, a: "In the EU." }], bot: "In the EU." });
    expect(JSON.stringify(await page())).not.toContain("Casey Morgan"); // the question and the answer only
    await call("POST", "ws/trust/sections", { section: "faq", on: false }, jordan.c); expect(await seen()).toEqual({ faq: undefined, bot: null });
    await call("POST", "ws/trust/sections", { section: "faq", on: true }, jordan.c); expect((await seen()).bot).toBe("In the EU.");
    await call("POST", `ws/answer-library/${id}`, { q: Q, a: "In the EU and the UK." }, priya.c); expect(await seen()).toEqual(none);
    await call("POST", `ws/answer-library/${id}/verify`, {}, jordan.c); expect(await seen()).toEqual(none); // changed wording: published again first
    await publish(); expect((await seen()).bot).toBe("In the EU and the UK.");
    await call("POST", "ws/answer-visibility", { ids: [id], visibility: "internal" }, casey.c); expect(await seen()).toEqual(none);
  });
});
