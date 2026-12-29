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
import { VCOOKIE } from "@/server/visitor";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { presetQuestions } from "@/lib/vendorPolicy";

/* Low findings, batch 6a: vendor questionnaires (SOD_MATRIX section 3, Vendor; CONTROLS ACC-20), through `handle`, as /api runs it, against the
   in-memory stand-ins:
   - GAP-054: a clarification (or a new link for a reopened questionnaire) starts a new sign-in in the vendor portal; the link the submission
     used stays refused;
   - GAP-047 (owner's decision: both): an open questionnaire can be cancelled with a reason (kept, marked Cancelled; its link and sessions stop;
     another can then be sent), and given another contact before it is submitted (by email a new link to the new address, the earlier link
     and session stop; to a member another Vendor-role member, the earlier contact no longer sees it).
   Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
const MIN = 60_000; const HOUR = 60 * MIN; const IP = "198.51.100.7";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    mail: MAIL, pstore: new MemoryPlatStore(store) } as Deps;
});
type Jar = Record<string, string>;
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: Jar = {}): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: IP, cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
const jar = (r: Res, name = COOKIE): Jar => ({ [name]: r.cookies![0].match(new RegExp(`${name}=([^;]*)`))![1] });
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const c = jar(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) }));
  return { id, c };
}
const tokenTo = (to: string) => /#t=([A-Za-z0-9_-]+)/.exec([...sent].reverse().find((m) => m.to === to && /#t=/.test(m.text))!.text)![1];
const codeTo = (to: string) => /code for .* is (\d{6})/.exec([...sent].reverse().find((m) => m.to === to && /code for/.test(m.text))!.text)![1];
type Q = { id: string; status: string; contact: string; contactId: string; cancelledBy?: string; cancelReason?: string; portal?: { email: string; linkLive: boolean; items: Record<string, { answer: string }> } };
const qs = async (c: Jar) => body<{ questionnaires: Q[] }>(await call("GET", "ws/data/vendors", {}, c)).questionnaires;
async function addVendor(admin: { c: Jar }, name = "Example Vendor Ltd") {
  await call("POST", "ws/vendors", { name, cat: "Cloud", tier: "High", data: false }, admin.c);
  return body<{ vendors: { id: string; name: string }[] }>(await call("GET", "ws/data/vendors", {}, admin.c)).vendors.find((v) => v.name === name)!.id;
}
/** The portal sign-in from an emailed link: the address, the emailed code, then the authenticator (added the first time). */
async function portalSignIn(email: string, token: string, secret?: string) {
  expect((await call("POST", "vendor-portal/open", { token })).status).toBe(200);
  await call("POST", "vendor-portal/verify-email", { token, email });
  const r = await call("POST", "vendor-portal/verify-code", { token, email, code: codeTo(email) }); expect(r.status).toBe(200);
  const p = jar(r, VCOOKIE);
  if (!secret) {
    const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, p));
    const ok = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(en.secret, clock) }, p); expect(ok.status).toBe(200);
    return { c: jar(ok, VCOOKIE), secret: en.secret };
  }
  clock += 31_000; // a newer step than the last one used
  const ok = await call("POST", "vendor-portal/mfa/verify", { code: await totpAt(secret, clock) }, p); expect(ok.status).toBe(200);
  return { c: jar(ok, VCOOKIE), secret };
}
// the vendor is High tier, so its questionnaire is the full preset (owner decision of 2026-12-06)
const allNo = () => Object.fromEntries(presetQuestions("High").map((q) => [q.id, { answer: "N", comment: "Not in place yet" }]));

describe("GAP-054: a clarification link starts a new sign-in", () => {
  const EMAIL = "contact@vendor.example";
  async function submitted() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test");
    const vid = await addVendor(jordan);
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: EMAIL }, jordan.c)).id;
    const first = tokenTo(EMAIL); const s = await portalSignIn(EMAIL, first);
    expect((await call("POST", "vendor-portal/draft", { items: allNo() }, s.c)).status).toBe(200);
    expect((await call("POST", "vendor-portal/submit", {}, s.c)).status).toBe(200);
    expect((await call("POST", "vendor-portal/sign-out", {}, s.c)).status).toBeLessThan(300); // the earlier session is gone
    return { jordan, qid, first, secret: s.secret };
  }
  it("after a clarification is asked, the new link opens, the contact signs in again and sends the clarification", async () => {
    const { jordan, qid, first, secret } = await submitted();
    expect((await call("POST", "vendor-portal/open", { token: first })).status).toBe(404); // the submission's link: refused
    expect(body<{ emailed: boolean }>(await call("POST", `ws/vendor-questionnaires/${qid}/reopen`, { note: "Please explain the plan for G1", questions: ["G1"] }, jordan.c)).emailed).toBe(true);
    const next = tokenTo(EMAIL); expect(next).not.toBe(first);
    clock += 9 * HOUR; // long after any earlier session could still be open
    const s = await portalSignIn(EMAIL, next, secret); // before the fix: "This link no longer works"
    const view = body<{ status: string; clarify: string[] }>(await call("GET", "vendor-portal/questionnaire", {}, s.c));
    expect(view).toMatchObject({ status: "Reopened", clarify: ["G1"] });
    expect((await call("POST", "vendor-portal/draft", { items: { G1: { answer: "P", comment: "Rolling out by next quarter" } } }, s.c)).status).toBe(200);
    expect((await call("POST", "vendor-portal/submit", {}, s.c)).status).toBe(200);
    expect(log("vendor.questionnaire.clarified")).toHaveLength(1);
    expect((await call("POST", "vendor-portal/open", { token: next })).status).toBe(404); // and that link is used now
    expect((await call("POST", "vendor-portal/open", { token: first })).status).toBe(404);
  });
  it("a new link for a reopened questionnaire starts a sign-in too", async () => {
    const { jordan, qid, secret } = await submitted();
    await call("POST", `ws/vendor-questionnaires/${qid}/reopen`, { note: "Please explain the plan for B1", questions: ["B1"] }, jordan.c);
    const clarify = tokenTo(EMAIL);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/link`, {}, jordan.c)).status).toBe(200);
    const fresh = tokenTo(EMAIL); expect(fresh).not.toBe(clarify);
    expect((await call("POST", "vendor-portal/open", { token: clarify })).status).toBe(404); // replaced
    await portalSignIn(EMAIL, fresh, secret);
  });
});

describe("GAP-047: cancel an open questionnaire", () => {
  const EMAIL = "contact@vendor.example";
  it("by email: a reason, admins and owners only; the record stays Cancelled, the link and session stop, and another can be sent", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test"); const priya = await member("priya@acme.example", "employee", "Priya Test");
    const vid = await addVendor(jordan);
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: EMAIL }, jordan.c)).id;
    const token = tokenTo(EMAIL); const s = await portalSignIn(EMAIL, token);
    expect((await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: EMAIL }, jordan.c)).status).toBe(400); // one open at a time
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "Contact left the vendor" }, priya.c)).status).toBe(403);
    expect(body<{ error: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "left" }, jordan.c)).error).toMatch(/reason of at least 10/);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "The contact left the vendor" }, jordan.c)).status).toBe(200);
    expect((await qs(jordan.c)).find((q) => q.id === qid)).toMatchObject({ status: "Cancelled", cancelledBy: "Jordan Test", cancelReason: "The contact left the vendor", portal: { linkLive: false } });
    expect(log("vendor.questionnaire.cancelled").map((x) => x.target)).toEqual([`Example Vendor Ltd (${qid}), waiting for answers, sent to ${EMAIL}; reason: The contact left the vendor`]);
    expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(404); // the open session stops
    expect((await call("POST", "vendor-portal/draft", { items: allNo() }, s.c)).status).toBe(401); // the session ended at the request before
    expect((await call("POST", "vendor-portal/open", { token })).status).toBe(404);
    expect(body<{ error: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "The contact left the vendor" }, jordan.c)).error).toBe("This questionnaire was already cancelled.");
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/link`, {}, jordan.c)).status).toBe(400);
    expect((await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: "new.contact@vendor.example" }, jordan.c)).status).toBe(200); // before the fix: refused forever
  });
  it("a submitted questionnaire stays on record; a reopened one can be cancelled", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test");
    const vid = await addVendor(jordan);
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: EMAIL }, jordan.c)).id;
    const s = await portalSignIn(EMAIL, tokenTo(EMAIL));
    await call("POST", "vendor-portal/draft", { items: allNo() }, s.c); await call("POST", "vendor-portal/submit", {}, s.c);
    expect(body<{ error: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "No longer needed here" }, jordan.c)).error).toMatch(/submitted questionnaire stays on record/);
    await call("POST", `ws/vendor-questionnaires/${qid}/reopen`, { note: "Please explain the plan for G1", questions: ["G1"] }, jordan.c);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "The vendor will not answer this" }, jordan.c)).status).toBe(200);
    expect(log("vendor.questionnaire.cancelled")[0].target).toContain("reopened for clarification");
  });
  it("to a member: the contact no longer sees it, cannot answer it, and is told", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test"); const vee = await member("vee@vendor.example", "vendor", "Vee Test");
    const vid = await addVendor(jordan);
    expect((await call("POST", `ws/vendors/${vid}/questionnaire`, { contactId: vee.id }, jordan.c)).status).toBe(200);
    const assigned = async () => body<{ assigned: { id: string }[] }>(await call("GET", "ws/data/questionnaires", {}, vee.c)).assigned;
    const qid = (await assigned())[0].id;
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/cancel`, { reason: "Sent to the wrong vendor contact" }, jordan.c)).status).toBe(200);
    expect(await assigned()).toEqual([]);
    expect(body<{ error: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/answers`, { answers: ["x"] }, vee.c)).error).toBe("Your customer cancelled this questionnaire.");
    expect(store.notices.some((n) => n.userId === vee.id && /cancelled the security questionnaire for Example Vendor Ltd/.test(n.text))).toBe(true);
  });
});

describe("GAP-047: another contact before submission", () => {
  const OLD = "old.contact@vendor.example"; const NEW = "new.contact@vendor.example";
  it("by email: the new address gets a new link, the earlier link and session stop, and the saved answers stay", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test"); const casey = await member("casey@acme.example", "owner", "Casey Test");
    const vid = await addVendor(jordan);
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: OLD }, jordan.c)).id;
    const oldToken = tokenTo(OLD); const s = await portalSignIn(OLD, oldToken);
    await call("POST", "vendor-portal/draft", { items: { G1: { answer: "Y", comment: "Policy approved" } } }, s.c);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { contactId: "someone" }, casey.c)).status).toBe(400); // sent by email: an address
    expect(body<{ error: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { email: OLD }, casey.c)).error).toMatch(/already the contact's address/);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { email: "someone@gmail.com" }, casey.c)).status).toBe(400); // a work address
    const res = await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { email: NEW }, casey.c);
    expect(body<{ contact: string; emailed: boolean }>(res)).toMatchObject({ contact: NEW, emailed: true });
    expect(log("vendor.questionnaire.contact_changed").map((x) => x.target)).toEqual([`Example Vendor Ltd (${qid}): ${OLD} → ${NEW}; a new link was sent to the new address and the earlier link no longer works`]);
    expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(404); // the earlier contact's session
    expect((await call("POST", "vendor-portal/open", { token: oldToken })).status).toBe(404);
    const n = await portalSignIn(NEW, tokenTo(NEW)); // their own authenticator
    const view = body<{ items: Record<string, { answer: string; comment: string }> }>(await call("GET", "vendor-portal/questionnaire", {}, n.c));
    expect(view.items.G1).toMatchObject({ answer: "Y", comment: "Policy approved" });
    expect((await qs(jordan.c)).find((q) => q.id === qid)).toMatchObject({ status: "Sent", contact: NEW, portal: { email: NEW, linkLive: true } });
  });
  it("to a member: another Vendor-role member answers it; the earlier contact no longer sees it", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test"); const priya = await member("priya@acme.example", "employee", "Priya Test");
    const vee = await member("vee@vendor.example", "vendor", "Vee Test"); const val = await member("val@vendor.example", "vendor", "Val Test");
    const vid = await addVendor(jordan);
    await call("POST", `ws/vendors/${vid}/questionnaire`, { contactId: vee.id }, jordan.c);
    const assigned = async (c: Jar) => body<{ assigned: { id: string }[] }>(await call("GET", "ws/data/questionnaires", {}, c)).assigned;
    const qid = (await assigned(vee.c))[0].id;
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { contactId: priya.id }, jordan.c)).status).toBe(400); // not the Vendor role
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { email: "val@vendor.example" }, jordan.c)).status).toBe(400); // sent to a member: a member
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { contactId: val.id }, priya.c)).status).toBe(403);
    expect(body<{ contact: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { contactId: val.id }, jordan.c)).contact).toBe("Val Test");
    expect(await assigned(vee.c)).toEqual([]);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/answers`, { answers: ["x"] }, vee.c)).status).toBe(404);
    expect((await assigned(val.c)).map((q) => q.id)).toEqual([qid]);
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/submit`, { answers: presetQuestions("High").map((x) => `Answer to ${x.id}`) }, val.c)).status).toBe(200);
    expect(store.notices.some((n) => n.userId === val.id && /asked you to answer the security questionnaire/.test(n.text))).toBe(true);
    expect(store.notices.some((n) => n.userId === vee.id && /to another contact/.test(n.text))).toBe(true);
    expect(body<{ error: string }>(await call("POST", `ws/vendor-questionnaires/${qid}/contact`, { contactId: vee.id }, jordan.c)).error).toMatch(/submitted/);
  });
});

describe("phase 3c: vendor collaborators (access ends at submission)", () => {
  const LEAD = "contact@vendor.example"; const HELP = "helper@vendor.example";
  async function sentQ() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test");
    const vid = await addVendor(jordan);
    const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: LEAD }, jordan.c)).id;
    const lead = await portalSignIn(LEAD, tokenTo(LEAD));
    return { jordan, qid, lead };
  }
  it("the contact adds a colleague at the same domain, who answers but never submits, adds or sees others", async () => {
    const { lead } = await sentQ();
    expect((await call("POST", "vendor-portal/collaborators", { email: "someone@other.example" }, lead.c)).status).toBe(400); // another domain
    expect((await call("POST", "vendor-portal/collaborators", { email: LEAD }, lead.c)).status).toBe(409);
    const add = await call("POST", "vendor-portal/collaborators", { email: HELP }, lead.c); expect(add.status).toBe(200);
    expect(body<{ sent: boolean; collaborators: { email: string }[] }>(add)).toMatchObject({ sent: true, collaborators: [{ email: HELP }] });
    expect(log("vendor.portal.collaborator_added")).toHaveLength(1);
    const help = await portalSignIn(HELP, tokenTo(HELP)); // their own link, code and authenticator
    const seen = body<{ lead: boolean; collaborators: unknown[] }>(await call("GET", "vendor-portal/questionnaire", {}, help.c));
    expect(seen).toMatchObject({ lead: false, collaborators: [] });
    expect((await call("POST", "vendor-portal/draft", { items: allNo() }, help.c)).status).toBe(200);
    expect((await call("POST", "vendor-portal/collaborators", { email: "third@vendor.example" }, help.c)).status).toBe(403);
    expect((await call("POST", "vendor-portal/submit", {}, help.c)).status).toBe(403);
    // the lead submits what the colleague saved; the colleague's access ends then
    expect((await call("POST", "vendor-portal/submit", {}, lead.c)).status).toBe(200);
    expect((await call("GET", "vendor-portal/questionnaire", {}, help.c)).status).toBe(404);
    expect((await call("POST", "vendor-portal/draft", { items: allNo() }, help.c)).status).toBe(401); // the session ended at the request before
    expect(log("vendor.portal.collaborators_ended")).toHaveLength(1);
    expect((await call("POST", "vendor-portal/collaborators", { email: "late@vendor.example" }, lead.c)).status).toBe(409); // after submission
  });
  it("a removed colleague's link and session stop at once; at most five help at a time", async () => {
    const { lead } = await sentQ();
    await call("POST", "vendor-portal/collaborators", { email: HELP }, lead.c);
    const token = tokenTo(HELP); const help = await portalSignIn(HELP, token);
    expect((await call("POST", "vendor-portal/collaborators/remove", { email: HELP }, lead.c)).status).toBe(200);
    expect((await call("GET", "vendor-portal/questionnaire", {}, help.c)).status).toBe(404);
    expect((await call("POST", "vendor-portal/open", { token })).status).toBe(404);
    expect(log("vendor.portal.collaborator_removed")).toHaveLength(1);
    for (const n of [1, 2, 3, 4, 5]) expect((await call("POST", "vendor-portal/collaborators", { email: `help${n}@vendor.example` }, lead.c)).status).toBe(200);
    expect((await call("POST", "vendor-portal/collaborators", { email: "help6@vendor.example" }, lead.c)).status).toBe(409);
  });
  it("a wrong address on a colleague's link ends only that link", async () => {
    const { lead } = await sentQ();
    await call("POST", "vendor-portal/collaborators", { email: HELP }, lead.c); const token = tokenTo(HELP);
    for (let i = 0; i < 3; i++) await call("POST", "vendor-portal/verify-email", { token, email: `x${i}@vendor.example` });
    expect((await call("POST", "vendor-portal/open", { token })).status).toBe(404);
    expect((await call("GET", "vendor-portal/questionnaire", {}, lead.c)).status).toBe(200); // the contact is unaffected
  });
});
