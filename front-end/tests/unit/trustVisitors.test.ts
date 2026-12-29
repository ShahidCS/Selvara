/* What people outside a company are told and offered on its Trust Center: documents become public only with a file, updates go out only while
   the page shows documents, an ended account tells its people once, an unanswered question promises nothing, and a document opens by the
   type of its file. */
import { beforeEach, describe, expect, it } from "vitest";
import { drainOutbox, runTrustUpdates } from "@/server/trustpublic";
import { runTick } from "@/server/scheduler";
import { settleNda, type Account } from "@/server/ws/trust";
import { WsConflict } from "@/server/ws/store";
import { body, errorOf } from "./companyFixture";
import { REASON, TrustCompany } from "./trustFixture";
import { NEEDS_FILE, noAnswerText } from "@/lib/trustSections";

let c: TrustCompany;
beforeEach(async () => { c = await TrustCompany.start(); });
const setting = <T,>(work: (s: Record<string, unknown>) => T) => c.ws.tx({ id: "", name: "t", role: "admin", tenantId: c.id, ip: "x" }, c.clock, async (t) => { const r = (await t.get("trust-settings", "settings"))!; work(r.data as Record<string, unknown>); await t.update("trust-settings", "settings", r.data, r.version); });
const raw = <T,>(work: Parameters<typeof c.ws.tx<T>>[2]) => c.ws.tx({ id: "", name: "t", role: "admin", tenantId: c.id, ip: "x" }, c.clock, work);

describe("a document is made public with its file", () => {
  it("a new document cannot start as public, and one without a file cannot be asked to become public", async () => {
    const r = await c.call("POST", "ws/trust/resources", { name: "SOC 2 report", access: "Public" }, c.jordan);
    expect(r.status).toBe(400); expect(errorOf(r)).toBe(NEEDS_FILE); expect((await c.data()).resources).toEqual([]);
    const { id } = await c.ok<{ id: string }>("POST", "ws/trust/resources", { name: "SOC 2 report" }, c.jordan);
    const v = await c.call("POST", `ws/trust/resources/${id}/visibility`, {}, c.jordan); expect(v.status).toBe(400); expect(errorOf(v)).toBe(NEEDS_FILE);
    expect((await c.data()).approvals).toEqual([]);
    expect((await c.attach(id)).status).toBe(200); await c.makePublic(id); expect((await c.data()).resources[0].access).toBe("Public");
  });
  it("a request raised earlier for a document without a file is refused when it is approved, and stays open to be withdrawn", async () => {
    await c.pageOn(); const reader = await c.visit("reader@customer.example"); await c.visitor("POST", "subscribe", {}, reader);
    const id = await c.doc("SOC 2 report"); await c.ok("POST", `ws/trust/resources/${id}/visibility`, {}, c.jordan);
    await raw(async (t) => { const x = (await t.get<Record<string, unknown>>("trust-resource", id))!; delete x.data.file; await t.update("trust-resource", id, x.data, x.version); });
    const r = await c.approve("trust.publish"); expect(r.status).toBe(403); expect(errorOf(r)).toMatch(/^Attach the document's file first/);
    expect((await c.data()).resources[0].access).toBe("On request, NDA"); expect(c.mails("reader@customer.example", /update$/)).toEqual([]);
    const ap = (await c.data()).approvals.find((x) => x.kind === "trust.publish")!; expect(ap.status).toBe("Pending");
    expect((await c.call("POST", `ws/four-eyes/${ap.id}/withdraw`, {}, c.jordan)).status).toBe(200); expect((await c.attach(id)).status).toBe(200);
  });
  it("one already public without a file stays listed, and an email still waiting for it is not sent", async () => {
    await c.pageOn(); const reader = await c.visit("reader@customer.example"); await c.visitor("POST", "subscribe", {}, reader);
    await raw(async (t) => {
      await t.insert("trust-resource", "TRS-9", { id: "TRS-9", name: "Old policy pack", access: "Public", status: "Active", editedBy: "J", editedById: "x", at: "2026-01-01" });
      await t.insert("trust-fanout", "TF-9", { id: "TF-9", titles: ["Old policy pack"], at: c.clock, by: "J", subscribers: 1, cursor: null, sent: 0, failed: 0, passes: 0, done: false });
    });
    await drainOutbox(c.d, c.id, 5_000); expect(c.mails("reader@customer.example", /update$/)).toEqual([]);
    expect(c.logged("trust.updates.stopped")).toHaveLength(1);
    expect((await c.page()).documents).toEqual([{ id: "TRS-9", name: "Old policy pack", access: "Public", file: false, open: true }]);
  });
});

describe("updates name documents only while the page shows them", () => {
  async function subscribed() { await c.pageOn(); const reader = await c.visit("reader@customer.example"); await c.visitor("POST", "subscribe", {}, reader); return reader; }
  const documents = (on: boolean) => c.ok("POST", "ws/trust/sections", { section: "documents", on }, c.jordan);
  const updates = () => c.mails("reader@customer.example", /update$/).map((m) => /published: ([^.]+)/.exec(m.text)?.[1] ?? m.text);

  it("no email, and no name under Updates, while the Documents section is hidden; nothing is sent once it is shown again", async () => {
    await subscribed(); await documents(false); const id = await c.doc("Old report"); await c.makePublic(id);
    expect(updates()).toEqual([]); const p = await c.page(); expect(p.documents).toBeUndefined(); expect(p.updates).toEqual([]);
    await documents(true); await runTrustUpdates(c.d, 5_000); await c.data(); expect(updates()).toEqual([]);
    expect((await c.page()).updates).toEqual([{ at: expect.any(String), title: "Old report published" }]);
    await c.makePublic(await c.doc("New report")); expect(updates()).toHaveLength(1);
  });
  it("an email run that waits ends when the section is hidden, also when it is shown again before the next run", async () => {
    await subscribed(); await c.makePublic(await c.doc("Bridge letter")); expect(updates()).toHaveLength(1);
    await raw((t) => t.insert("trust-fanout", "TF-9", { id: "TF-9", titles: ["Bridge letter"], at: c.clock, by: "J", subscribers: 1, cursor: null, sent: 0, failed: 0, passes: 0, done: false }));
    await c.d.store.kvSet("trust-outbox", c.id, [{ to: "reader@customer.example", title: "Bridge letter", token: "t".repeat(32) }], 60_000);
    await documents(false); await documents(true); await runTrustUpdates(c.d, 5_000); await drainOutbox(c.d, c.id, 5_000);
    expect(updates()).toHaveLength(1); expect(c.logged("trust.updates.stopped").map((x) => x.target)).toEqual([expect.stringContaining("TF-9: the Documents section was hidden")]);
  });
  it("a waiting run stops at its next batch when the section was hidden by other means", async () => {
    await subscribed(); await c.makePublic(await c.doc("Bridge letter"));
    await raw((t) => t.insert("trust-fanout", "TF-9", { id: "TF-9", titles: ["Bridge letter"], at: c.clock, by: "J", subscribers: 1, cursor: null, sent: 0, failed: 0, passes: 0, done: false }));
    await setting((s) => { s.sections = { documents: false }; }); await drainOutbox(c.d, c.id, 5_000);
    expect(updates()).toHaveLength(1); expect(c.logged("trust.updates.stopped")).toHaveLength(1);
  });
});

describe("a document made public again", () => {
  it("is announced once to each subscriber, also when an earlier announcement still waits", async () => {
    await c.pageOn(); const reader = await c.visit("reader@customer.example"); await c.visitor("POST", "subscribe", {}, reader);
    const a = await c.doc("Bridge letter"); await c.doc("Other report"); await c.d.store.kvSet("trust-outbox-lock", c.id, 1, 600_000); // another request is sending
    await c.makePublic(a); await c.ok("POST", `ws/trust/resources/${a}/visibility`, {}, c.jordan); expect(c.mails("reader@customer.example", /update$/)).toEqual([]);
    await c.makePublic(a); await c.d.store.kvDel("trust-outbox-lock", c.id); await runTrustUpdates(c.d, 5_000); await runTrustUpdates(c.d, 5_000);
    expect(c.mails("reader@customer.example", /update$/)).toHaveLength(1); expect(c.logged("trust.updates.stopped")).toHaveLength(1); expect(c.logged("trust.updates.sent")).toHaveLength(1);
  });
});

describe("two pieces of work at once", () => {
  it("an announcement is still queued when another request saves the waiting one at the same moment", async () => {
    await c.pageOn(); const reader = await c.visit("reader@customer.example"); await c.visitor("POST", "subscribe", {}, reader); const id = await c.doc("Bridge letter");
    const real = c.ws.tx.bind(c.ws); let left = 2; const busy = () => c.logged("trust.visibility.changed").length > 0 && left-- > 0;
    c.ws.tx = (async (...a: Parameters<typeof real>) => { if (busy()) throw new WsConflict(); return real(...a); }) as typeof c.ws.tx;
    try { await c.makePublic(id); } finally { c.ws.tx = real; }
    expect(left).toBeLessThan(0); expect(c.mails("reader@customer.example", /update$/)).toHaveLength(1);
  });
});

describe("revoking a whole account", () => {
  it("tells each person once that their access ended, without the reason, and signs visitors out", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report");
    const val = await c.member("Val", "viewer"); // northwind.example, its own account
    await c.ok("POST", "ws/trust/access-requests", { reason: "Vendor due diligence" }, val); await c.grantNewest([soc]);
    const ana = await c.granted("ana@customer.example", [soc]); await c.granted("ben@customer.example", [soc]);
    const accounts = (await c.data()).accounts; expect(accounts).toHaveLength(2);
    for (const a of accounts) await c.ok("POST", `ws/trust/accounts/${a.id}/revoke`, { reason: REASON }, c.jordan);
    for (const to of ["ana@customer.example", "ben@customer.example", "val@northwind.example"]) {
      const m = c.mails(to, /access/i).filter((x) => /ended/i.test(x.text)); expect(m, to).toHaveLength(1); expect(m[0].text).not.toContain(REASON);
    }
    expect(c.told(val).filter((x) => x === "Your access to the Trust Center's documents under NDA was ended.")).toHaveLength(1);
    expect((await c.page(ana)).visitor).toBeNull();
    expect((await c.call("POST", `ws/trust/accounts/${accounts[0].id}/revoke`, { reason: REASON }, c.jordan)).status).toBe(400); // once
    expect(c.sent.filter((m) => /was ended|has ended|ended/i.test(m.text) && m.to === "ana@customer.example")).toHaveLength(1);
  });
  it("tells nobody whose documents had already ended, and never the person who revokes", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report"); await c.granted("ana@customer.example", [soc]); const n = () => c.mails("ana@customer.example", /access/i).length;
    await raw(async (t) => { const [a] = await t.list<{ people: { access: string[]; key: string }[] }>("trust-account"); a.data.people[0].access = []; a.data.people.push({ key: `u:${c.jordan.id}`, email: c.jordan.email, access: [soc] } as never); await t.update("trust-account", a.id, a.data, a.version); });
    const before = n(); const told = c.told(c.jordan).length; await c.ok("POST", `ws/trust/accounts/${(await c.data()).accounts[0].id}/revoke`, { reason: REASON }, c.jordan);
    expect(n()).toBe(before); expect(c.told(c.jordan)).toHaveLength(told); expect(c.mails(c.jordan.email, /access/i)).toEqual([]);
  });
});

describe("who is told that access ended", () => {
  it("a member who can no longer open the workspace is not told, by any of the three ways", async () => {
    await c.pageOn(); const [soc, pen] = [await c.doc("SOC 2 report"), await c.doc("Pen test")]; const people = [await c.member("Val", "viewer"), await c.member("Vic", "viewer"), await c.member("Vera", "viewer")];
    for (const p of people) { await c.ok("POST", "ws/trust/access-requests", { reason: "Vendor due diligence" }, p); await c.grantNewest([soc, pen]); }
    const { id } = (await c.data()).accounts[0]; const before = people.map((p) => c.told(p).length); const mail = () => people.map((p) => c.sent.filter((m) => m.to === p.email && /ended|no longer/i.test(m.text)).length);
    for (const p of [people[1], people[2]]) expect(await c.dir.suspendMember(c.id, c.jordan.id, p.id, "On leave for a while", c.clock, { action: "x", target: "x", cat: "Access" } as never)).toBe("ok");
    const why = { reason: REASON }; await c.ok("POST", `ws/trust/accounts/${id}/viewers/documents/remove`, { viewer: `u:${people[1].id}`, resourceId: pen, ...why }, c.jordan);
    await c.ok("POST", `ws/trust/accounts/${id}/viewers/revoke`, { viewer: `u:${people[1].id}`, ...why }, c.jordan); await c.ok("POST", `ws/trust/accounts/${id}/revoke`, why, c.jordan);
    expect(mail()).toEqual([1, 0, 0]); expect(people.map((p, i) => c.told(p).length - before[i])).toEqual([1, 0, 0]);
  });
  it("one viewer who holds nothing any more is not told a second time", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report"); await c.granted("ana@customer.example", [soc]); const a = (await c.data()).accounts[0]; const viewer = a.people[0].key; const n = () => c.mails("ana@customer.example", /access changed/i).length;
    await c.ok("POST", `ws/trust/accounts/${a.id}/viewers/documents/remove`, { viewer, resourceId: soc, reason: REASON }, c.jordan); expect(n()).toBe(1);
    await c.ok("POST", `ws/trust/accounts/${a.id}/viewers/revoke`, { viewer, reason: REASON }, c.jordan); expect(n()).toBe(1); expect(c.logged("trust.viewer.revoked")).toHaveLength(1);
  });
});

describe("messages the daily job and a new NDA send", () => {
  const DAY = 86_400_000;
  it("while the public page is off, a visitor whose access ends is sent to their contact, with no link", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report"); await c.granted("ana@customer.example", [soc]); await c.ok("POST", "ws/trust/public-page", { enabled: false }, c.jordan);
    const [acc] = await raw((t) => t.list<Account>("trust-account")); const until = acc.data.people![0].until!; const mails = () => c.mails("ana@customer.example", /Trust Center access end/);
    c.clock = until - 10 * DAY; await runTick(c.d, ["trust-grant-expiry"], () => c.clock); c.clock = until + DAY; await runTick(c.d, ["trust-grant-expiry"], () => c.clock);
    expect(mails()).toHaveLength(2); for (const m of mails()) { expect(m.text).toContain("your contact at the company"); expect(m.text).not.toMatch(/on the Trust Center|\/trust\//); }
  });
  it("a new NDA version is sent to the active members and visitors who must accept it, not to a suspended member", async () => {
    await c.pageOn(); const soc = await c.doc("SOC 2 report"); const [val, vic] = [await c.member("Val", "viewer"), await c.member("Vic", "viewer")];
    for (const p of [val, vic]) { await c.ok("POST", "ws/trust/access-requests", { reason: "Vendor due diligence" }, p); await c.grantNewest([soc]); await c.ok("POST", "ws/trust/nda", { version: 0 }, p); }
    expect(await c.dir.suspendMember(c.id, c.jordan.id, vic.id, "On leave for a while", c.clock, { action: "x", target: "x", cat: "Access" } as never)).toBe("ok");
    await setting((s) => { s.nda = [{ version: 1, text: "x".repeat(300), sha256: "a".repeat(64), at: "2026-01-01", atMs: c.clock, by: "J", byId: "x" }]; s.ndaTell = true; });
    await settleNda(c.d, c.id); const n = (p: { email: string }) => c.mails(p.email, /NDA/).length; const before = [n(val), n(vic)]; await settleNda(c.d, c.id);
    expect([n(val), n(vic)]).toEqual(before); expect(c.told(val).filter((x) => /new version \(1\)/.test(x))).toHaveLength(1); expect(c.told(vic).filter((x) => /new version/.test(x))).toEqual([]);
    expect(c.sent.filter((m) => m.to === vic.email && /new version|version 1/.test(m.text))).toEqual([]);
  });
});

describe("a question without a published answer", () => {
  it("promises no reply and says what to do instead; nothing new is kept about who asked", async () => {
    await c.pageOn(); await c.doc("SOC 2 report"); const ask = async (cookie = "") => body<{ ans: string | null; reply: string }>(await c.visitor("POST", "questions", { q: "Which hypervisor do you run?" }, cookie));
    const guest = await ask(); const known = await ask(await c.visit("reader@customer.example")); const val = await c.member("Val", "viewer");
    const member = await c.ok<{ reply: string }>("POST", "ws/trust/questions", { q: "Which hypervisor do you run?" }, val);
    expect(guest.reply).toBe(noAnswerText({ documents: true, known: false })); expect(known.reply).toBe(noAnswerText({ documents: true, known: true })); expect(member.reply).toBe(known.reply);
    for (const x of [guest, known, member]) { expect(x.reply).not.toMatch(/will reply|passed to/i); expect(x.reply).toContain("your contact at the company"); }
    const chats = await raw(async (t) => (await t.list<Record<string, unknown>>("trust-chat")).map((x) => x.data));
    expect(chats.map((x) => x.who)).toEqual(expect.arrayContaining(["anonymous", "customer.example", "Val Test"])); expect(JSON.stringify(chats)).not.toContain("reader@");
    await c.ok("POST", "ws/trust/sections", { section: "documents", on: false }, c.jordan); expect((await ask()).reply).toBe(noAnswerText({ documents: false, known: false }));
  });
});

describe("the next step an unanswered question names", () => {
  it("documents are named only when they can be asked for on the page", async () => {
    await c.pageOn(); const ask = async () => body<{ reply: string }>(await c.visitor("POST", "questions", { q: "Which hypervisor do you run?" })).reply; const contact = noAnswerText({ documents: false, known: false });
    const val = await c.member("Val", "viewer"); const member = async () => (await c.ok<{ reply: string }>("POST", "ws/trust/questions", { q: "Which hypervisor do you run?" }, val)).reply;
    expect(await ask()).toBe(contact); expect(await member()).toBe(contact); // no document under NDA is listed
    const id = await c.doc("SOC 2 report"); expect(await ask()).toBe(noAnswerText({ documents: true, known: false }));
    const mail = c.d.mail; c.d.mail = undefined; expect(await ask()).toBe(contact); c.d.mail = mail; // no address can be confirmed
    await c.makePublic(id); expect(await ask()).toBe(contact); expect(await member()).toBe(contact);
  });
});

describe("a document opens by the type of its file", () => {
  it("the page gets the file's type and what may be done with it, never its name, and only for a document they may open", async () => {
    await c.pageOn(); const pub = await c.doc("SOC 2 summary", "internal-draft-7.pdf"); await c.makePublic(pub); const nda = await c.doc("Pen test", "acme-internal.pdf"); const notes = await c.doc("Release notes", "notes.txt", new TextEncoder().encode("Synthetic notes"));
    const cookie = await c.granted("ana@customer.example", [nda, notes]); const by = async (id: string) => (await c.page(cookie)).documents!.find((x) => x.id === id)!;
    expect(await by(pub)).toMatchObject({ type: "pdf", can: { view: true, download: true } }); expect((await by(nda)).type).toBeUndefined(); // the NDA first
    expect((await c.visitor("POST", "nda", { version: 0 }, cookie)).status).toBe(200);
    expect(await by(nda)).toMatchObject({ open: true, type: "pdf", can: { view: true, download: true } }); expect(await by(notes)).toMatchObject({ type: "txt", can: { view: false, download: true } }); // a stamped copy is never previewed as text
    expect(JSON.stringify(await c.page(cookie))).not.toMatch(/internal|notes\.txt/);
    const val = await c.member("Val", "viewer"); expect((await c.data(val)).public.documents.find((x) => x.id === pub)).toMatchObject({ type: "pdf", can: { view: true, download: true } }); expect(JSON.stringify(await c.data(val))).not.toContain("internal-draft");
  });
  it("on the Regulated plan a highly sensitive document is offered to view only, and the server agrees", async () => {
    c.dir.govPlatform.set(c.id, { tier: "regulated", locks: {} }); await c.pageOn(); const id = await c.doc("Pen test"); await c.ok("POST", `ws/trust/resources/${id}/sensitivity`, { sensitive: true }, c.jordan);
    const cookie = await c.granted("ana@customer.example", [id]); await c.visitor("POST", "nda", { version: 0 }, cookie);
    expect((await c.page(cookie)).documents![0]).toMatchObject({ type: "pdf", can: { view: true, download: false } });
    expect((await c.visitor("GET", `files/${id}/view`, {}, cookie)).status).toBe(200); expect((await c.visitor("GET", `files/${id}/download`, {}, cookie)).status).toBe(403);
  });
  it("on the Regulated plan a document under NDA that cannot be stamped is offered neither way, as the server refuses both", async () => {
    await c.pageOn(); const id = await c.doc("Release notes", "notes.txt", new TextEncoder().encode("Synthetic notes")); const val = await c.member("Val", "viewer");
    const cookie = await c.granted("ana@customer.example", [id]); await c.visitor("POST", "nda", { version: 0 }, cookie); await c.ok("POST", "ws/trust/access-requests", { reason: "Vendor due diligence" }, val); await c.grantNewest([id]); await c.ok("POST", "ws/trust/nda", { version: 0 }, val);
    c.dir.govPlatform.set(c.id, { tier: "regulated", locks: {} }); const none = { type: "txt", can: { view: false, download: false } };
    expect((await c.page(cookie)).documents![0]).toMatchObject(none); expect((await c.visitor("GET", `files/${id}/download`, {}, cookie)).status).toBe(422);
    expect((await c.data(val)).public.documents[0]).toMatchObject(none);
  });
});
