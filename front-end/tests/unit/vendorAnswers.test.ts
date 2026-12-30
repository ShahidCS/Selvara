import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
import type { PortalQuestionnaire } from "@/server/vendorportal";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { presetQuestions } from "@/lib/vendorPolicy";
import { afterSave, answerSave, chooseAnswer, conflictIds, newerItems, shownValue, unsaved, withEdit, type Edits } from "@/lib/answerRevisions";
import { onePagePdf } from "./pdfFixture";

/* Questionnaire answers saved by more than one page or person (lib/answerRevisions.ts): the vendor portal (a contact and their colleagues) and a
   member's questionnaire. A save stores the answers it changed; an answer changed meanwhile is kept and named, and a page that sends no
   revisions never replaces a newer answer. Also the size of a full set of answers through the real /api handler, and colleagues' access when
   the company changes the contact. Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const IP = "198.51.100.7";
let clock = 0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
vi.mock("@/server/env", async (o) => ({ ...(await o<object>()), deps: () => d }));
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: MAIL, pstore: new MemoryPlatStore(store), scanner: { scan: async () => ({ clean: true, engine: "Test scanner" }) } } as Deps;
});
type Jar = Record<string, string>;
const HEAD = { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" };
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: Jar = {}, raw?: Uint8Array, query?: Record<string, string[]>): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: IP, cookies, raw, query, headers: { ...HEAD, ...(raw ? { "content-type": "application/octet-stream" } : {}) } } as Req);
/** The same request through src/pages/api/[...path].ts, which reads the body and holds its size limits. */
async function api(method: string, path: string, body: unknown, cookies: Jar, page?: string): Promise<{ status: number; body: Record<string, unknown>; bytes: number }> {
  const run = (await import("@/pages/api/[...path]")).default as unknown as (q: unknown, r: unknown) => Promise<void>; const buf = Buffer.from(JSON.stringify(body));
  const req = Object.assign(Readable.from([buf]), { method, url: `/api/${path}`, query: { path: path.split("/") }, headers: { ...HEAD, "x-selvara-company": "acme-eu", ...(page === undefined ? {} : { "x-vendor-page": page }), cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") }, socket: { remoteAddress: IP } });
  const out = { status: 0, body: {} as Record<string, unknown>, bytes: buf.length }; const res: Record<string, unknown> = {};
  Object.assign(res, { setHeader: () => res, status: (s: number) => { out.status = s; return res; }, json: (b: Record<string, unknown>) => { out.body = b; }, end: () => undefined });
  await run(req, res); return out;
}
const jar = (r: Res, name = COOKIE): Jar => ({ [name]: r.cookies![0].match(new RegExp(`${name}=([^;]*)`))![1] });
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action).map((x) => x.target);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  return { id, c: jar(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) })) };
}
const tokenTo = (to: string) => /#t=([A-Za-z0-9_-]+)/.exec([...sent].reverse().find((m) => m.to === to && /#t=/.test(m.text))!.text)![1];
const codeTo = (to: string) => /code for .* is (\d{6})/.exec([...sent].reverse().find((m) => m.to === to && /code for/.test(m.text))!.text)![1];
/** The first step of a portal sign-in: the emailed code, before the authenticator app. */
async function firstStep(email: string, token = tokenTo(email)) {
  await call("POST", "vendor-portal/verify-email", { token, email });
  const r = await call("POST", "vendor-portal/verify-code", { token, email, code: codeTo(email) }); expect(r.status).toBe(200); return jar(r, VCOOKIE);
}
async function signIn(email: string) {
  const p = await firstStep(email); const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, p));
  const ok = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(en.secret, clock) }, p); expect(ok.status).toBe(200); return jar(ok, VCOOKIE);
}
type Items = Record<string, { answer: string; comment: string; rev: number; file: { name: string; id: string } | null }>;
type View = { page: string; items: Items; status: string; conflicts?: string[]; error?: string; collaborators: { email: string }[] };
const LEAD = "contact@vendor.example"; const HELP = "helper@vendor.example"; const QS = presetQuestions("Critical").map((q) => q.id);
/** A Critical vendor's questionnaire (40 questions) sent by email; its contact and one colleague signed in. */
async function portal() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Test");
  const vid = body<{ id: string }>(await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Critical", data: false }, jordan.c)).id;
  const qid = body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: LEAD }, jordan.c)).id;
  const lead = await signIn(LEAD); expect((await call("POST", "vendor-portal/collaborators", { email: HELP }, lead)).status).toBe(200);
  return { jordan, vid, qid, lead, help: await signIn(HELP) };
}
const get = async (c: Jar) => body<View>(await call("GET", "vendor-portal/questionnaire", {}, c));
const draft = async (c: Jar, items: Record<string, unknown>) => { const r = await call("POST", "vendor-portal/draft", { items }, c); return { ...body<View>(r), status: r.status }; };
/** What a page that sends no revisions sends: every question, as the page holds it. */
const everything = (v: View, change: Record<string, { answer: string; comment: string }> = {}) => Object.fromEntries(QS.map((id) => [id, change[id] ?? { answer: v.items[id].answer, comment: v.items[id].comment }]));
/** The stored questionnaire, to set up a state. */
const stored = (qid: string, change: (q: PortalQuestionnaire) => void) => d.ws.tx({ id: "", name: "Test", role: "system", tenantId: ACME, ip: "" }, clock, async (t) => {
  const rec = (await t.get<PortalQuestionnaire>("vendor-questionnaire", qid))!; change(rec.data); await t.update("vendor-questionnaire", qid, rec.data, rec.version);
});

describe("the vendor portal: a contact and a colleague answer at the same time", () => {
  it("a save stores only what the page changed; the answers a colleague saved meanwhile stay and come back in the reply", async () => {
    const { lead, help } = await portal(); const page = await get(lead);
    const ten = Object.fromEntries(QS.slice(0, 10).map((id) => [id, { answer: "P", comment: `Colleague on ${id}`, rev: 0 }]));
    expect((await draft(help, ten)).status).toBe(200);
    const r = await draft(lead, { [QS[20]]: { answer: "N", comment: "", rev: page.items[QS[20]].rev } });
    expect(r.status).toBe(200); expect(QS.filter((id) => r.items[id].answer)).toHaveLength(11); expect(r.items[QS[0]]).toMatchObject({ comment: `Colleague on ${QS[0]}`, rev: 1 });
  });
  it("an answer changed by both is a conflict that names the question and keeps the saved answer; the person's choice is then saved", async () => {
    const { lead, help } = await portal(); const [a, b] = QS;
    expect((await draft(help, { [a]: { answer: "Y", comment: "Colleague's answer", rev: 0 } })).status).toBe(200);
    const r = await draft(lead, { [a]: { answer: "N", comment: "Contact's answer", rev: 0 }, [b]: { answer: "P", comment: "", rev: 0 } });
    expect(r).toMatchObject({ status: 409, conflicts: [a], error: `The answer to ${a} changed after you opened this page, so the newer answer was kept. Choose which one to keep.` });
    expect(r.items[a]).toMatchObject({ answer: "Y", comment: "Colleague's answer", rev: 1 }); expect(r.items[b].answer).toBe("P"); // the rest of the save is stored
    expect(log("vendor.portal.draft_conflict")).toEqual([expect.stringMatching(new RegExp(`: ${a} changed since the page was opened; the saved answers were kept$`))]);
    expect(JSON.stringify(store.auditLog)).not.toContain("Contact's answer"); // ids only, never the text
    expect((await draft(lead, { [a]: { answer: "N", comment: "Contact's answer", rev: 1 } })).items[a]).toMatchObject({ answer: "N", rev: 2 });
    expect((await draft(help, { [a]: { answer: "N", comment: "Contact's answer", rev: 1 } })).status).toBe(200); // the same words: nothing to decide
    for (const rev of [null, "2", 1.5, 99]) expect((await draft(help, { [a]: { answer: "P", comment: "", rev } })).status, String(rev)).toBe(409); // not the saved revision
  });
  it("a page that sends no revisions sends every answer: it saves its own and never replaces a newer one", async () => {
    const { lead, help } = await portal(); const page = await get(lead); const [a, b, c] = QS;
    expect((await draft(help, { [a]: { answer: "Y", comment: "Colleague's answer", rev: 0 } })).status).toBe(200);
    const one = await draft(lead, everything(page, { [b]: { answer: "N", comment: "Pla" } }));
    expect(one).toMatchObject({ status: 409, conflicts: [a], error: `This page is out of date, so your change to ${a} was not saved. Copy your text, then reload the page.` });
    expect(one.items[a].comment).toBe("Colleague's answer"); expect(one.items[b].comment).toBe("Pla");
    // the same page goes on typing in its own answer
    expect((await draft(lead, everything(page, { [b]: { answer: "N", comment: "Planned" } }))).items[b].comment).toBe("Planned");
    // once someone changed it on a page with revisions, the page without them does not
    await draft(help, { [b]: { answer: "P", comment: "Partly in place", rev: 2 } });
    const last = await draft(lead, everything(page, { [b]: { answer: "N", comment: "Planned now" }, [c]: { answer: "NA", comment: "" } }));
    expect(last.conflicts).toEqual([a, b]); expect(last.items[b].comment).toBe("Partly in place"); expect(last.items[c].answer).toBe("NA");
  });
  it("answers stored without a revision count as revision 0 and are not replaced by a page that sends none", async () => {
    const { qid, lead } = await portal(); const page = await get(lead); const [a] = QS;
    await stored(qid, (q) => { q.portal!.items[a] = { answer: "Y", comment: "Stored earlier" }; });
    expect((await draft(lead, everything(page))).items[a].comment).toBe("Stored earlier");
    expect((await get(lead)).items[a].rev).toBe(0);
    expect((await draft(lead, { [a]: { answer: "P", comment: "Changed", rev: 0 } })).items[a]).toMatchObject({ comment: "Changed", rev: 1 });
  });
  it("an attached file stays through a colleague's and the contact's changes, and a clarification round goes on with the revisions", async () => {
    const { jordan, qid, lead, help } = await portal(); const [a, b] = QS;
    expect((await call("POST", `vendor-portal/files/${a}`, { name: "policy.pdf" }, help, onePagePdf())).status).toBe(200);
    expect((await draft(lead, { [a]: { answer: "Y", comment: "See the policy", rev: 0 } })).items[a]).toMatchObject({ rev: 1, file: { name: "policy.pdf" } });
    expect((await draft(help, { [a]: { answer: "N", comment: "Older page", rev: 0 } })).items[a].file).toMatchObject({ name: "policy.pdf" });
    const v = await get(lead); expect((await draft(lead, Object.fromEntries(QS.slice(1).map((id) => [id, { answer: "N", comment: "Not yet", rev: v.items[id].rev }])))).status).toBe(200);
    expect((await call("POST", "vendor-portal/submit", {}, lead)).status).toBe(200);
    expect((await draft(lead, { [b]: { answer: "P", comment: "Late", rev: 1 } })).status).toBe(409); // locked
    await call("POST", `ws/vendor-questionnaires/${qid}/reopen`, { note: "Please explain the plan", questions: [b] }, jordan.c); clock += 31_000;
    const re = await get(lead); expect(re.status).toBe("Reopened"); expect(re.items[b].rev).toBe(1);
    const r = await draft(lead, { [b]: { answer: "P", comment: "Rolling out next quarter", rev: 1 }, [a]: { answer: "N", comment: "Not reopened", rev: 1 } });
    expect(r.items[b]).toMatchObject({ comment: "Rolling out next quarter", rev: 2 }); expect(r.items[a]).toMatchObject({ comment: "See the policy", file: { name: "policy.pdf" } });
    expect((await call("POST", "vendor-portal/submit", {}, lead)).status).toBe(200);
  });
});

describe("the vendor portal: evidence files attached from more than one page", () => {
  const attach = async (c: Jar, q: string, name: string, had?: string) => { const r = await call("POST", `vendor-portal/files/${q}`, { name }, c, onePagePdf(), had === undefined ? undefined : { had: [had] }); return { ...body<View>(r), status: r.status }; };
  const names = () => [...(d.files as MemoryFileStore).files.keys()].length;
  it("a file attached meanwhile stays, the later one is not kept, and the page gets the questionnaire as it is now; once shown, it can be replaced", async () => {
    const { lead, help } = await portal(); const [a] = QS; expect((await get(lead)).items[a].file).toBeNull();
    const theirs = await attach(help, a, "colleague-evidence.pdf", ""); expect(theirs.status).toBe(200); expect(names()).toBe(1);
    const r = await attach(lead, a, "contact.pdf", "");
    expect(r).toMatchObject({ status: 409, error: `colleague-evidence.pdf was attached to ${a} after you opened this page, so your file was not added. To use yours instead, choose Replace file.` });
    expect(r.items[a].file).toEqual(theirs.items[a].file); expect(names()).toBe(1); expect((await get(help)).items[a].file!.name).toBe("colleague-evidence.pdf");
    expect(log("vendor.portal.file_conflict")).toEqual([expect.stringMatching(new RegExp(` ${a}: colleague-evidence.pdf was attached since the page was opened and stays; contact.pdf was not added$`))]);
    const next = await attach(lead, a, "contact.pdf", r.items[a].file!.id); expect(next).toMatchObject({ status: 200 }); expect(next.items[a].file!.name).toBe("contact.pdf"); expect(names()).toBe(1);
    expect(log("vendor.portal.file_added").at(-1)).toMatch(/: contact\.pdf, in place of colleague-evidence\.pdf$/);
    // and the colleague's page, now behind, does not replace the contact's file
    expect((await attach(help, a, "again.pdf", theirs.items[a].file!.id)).status).toBe(409); expect((await get(lead)).items[a].file!.name).toBe("contact.pdf");
    expect(JSON.stringify(next)).not.toContain("vendor-q/"); // the storage path is never sent
  });
  it("a page that names no file adds one where there is none and never replaces one", async () => {
    const { lead } = await portal(); const [a] = QS; expect((await attach(lead, a, "first.pdf")).status).toBe(200);
    expect(await attach(lead, a, "second.pdf")).toMatchObject({ status: 409, error: `This page is out of date, so your file was not added. ${a} already has a file (first.pdf). Reload the page, then replace it if needed.` });
    expect((await get(lead)).items[a].file!.name).toBe("first.pdf");
  });
});

describe("a member's questionnaire open in two places", () => {
  const open = async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test"); const vee = await member("vee@vendor.example", "vendor", "Vee Test");
    const vid = body<{ id: string }>(await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, jordan.c)).id;
    return { jordan, vee, qid: body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire`, { contactId: vee.id }, jordan.c)).id };
  };
  const mine = async (c: Jar) => body<{ assigned: { answers: string[]; status: string; marks?: { rev?: number }[] }[] }>(await call("GET", "ws/data/questionnaires", {}, c)).assigned[0];
  it("saves the changed answers only; a stale one is kept, named and stops the submission until the person chooses", async () => {
    const { vee, qid } = await open(); const path = `ws/vendor-questionnaires/${qid}`;
    expect((await call("POST", `${path}/answers`, { changes: [{ i: 0, a: "First tab", rev: 0 }] }, vee.c)).body).toEqual({ missing: 11, revs: [1, ...Array(11).fill(0)] });
    expect((await call("POST", `${path}/answers`, { changes: [{ i: 1, a: "Second tab", rev: 0 }] }, vee.c)).body).toMatchObject({ missing: 10 });
    const rest = Array.from({ length: 12 }, (_, i) => ({ i, a: `Answer ${i + 1}`, rev: i === 1 ? 1 : 0 }));
    const r = await call("POST", `${path}/submit`, { changes: rest }, vee.c);
    expect(r).toMatchObject({ status: 409, body: { conflicts: [0], error: expect.stringMatching(/^The answer to Q1 changed/) } }); expect(body<{ answers: string[] }>(r).answers.slice(0, 2)).toEqual(["First tab", "Answer 2"]);
    expect(await mine(vee.c)).toMatchObject({ status: "Sent" }); expect(log("vendor.questionnaire.draft_conflict")).toHaveLength(1);
    expect((await call("POST", `${path}/submit`, { changes: [{ i: 0, a: "Answer 1", rev: 1 }] }, vee.c)).status).toBe(200);
    expect(await mine(vee.c)).toMatchObject({ status: "Submitted" });
  });
  it("a page that sends no revisions sends every answer: a blank or an older one never replaces what is saved", async () => {
    const { vee, qid } = await open(); const path = `ws/vendor-questionnaires/${qid}`; const old = Array.from({ length: 12 }, () => "");
    await call("POST", `${path}/answers`, { changes: [{ i: 0, a: "Newer answer", rev: 0 }] }, vee.c);
    const r = await call("POST", `${path}/answers`, { answers: old.map((_, i) => (i === 5 ? "From the page without revisions" : "")) }, vee.c);
    expect(r).toMatchObject({ status: 409, body: { conflicts: [0] } }); expect((await mine(vee.c)).answers).toMatchObject({ 0: "Newer answer", 5: "From the page without revisions" });
    expect((await call("POST", `${path}/answers`, { nothing: true }, vee.c)).status).toBe(400);
  });
});

describe("a full set of long answers through the /api handler", () => {
  const LONG = "\u0645\u0631\u062d\u0628\u0627\u20ac"; // Arabic letters and a three-byte sign
  const text = (n: number) => LONG.repeat(Math.ceil(n / LONG.length)).slice(0, n);
  it("the portal's draft takes 40 comments of 2,000 characters in any script; other portal routes keep the usual limit", async () => {
    const { lead } = await portal();
    const all = (comment: string) => Object.fromEntries(QS.map((id) => [id, { answer: "P", comment }]));
    const { page } = await get(lead); const r = await api("POST", "vendor-portal/draft", { items: all(text(2000)) }, lead, page);
    expect(r.bytes).toBeGreaterThan(160_000); expect(r.status).toBe(200); expect(Object.values((r.body as unknown as View).items).every((i) => i.comment.length === 2000)).toBe(true);
    expect((await api("POST", "vendor-portal/draft", { items: all("\u20ac".repeat(2000)) }, lead, page)).status).toBe(200); // three bytes a character
    expect((await api("POST", "vendor-portal/draft", { items: { [QS[0]]: { answer: "P", comment: "a".repeat(700 * 1024) } } }, lead)).status).toBe(413);
    for (const p of ["vendor-portal/submit", "vendor-portal/collaborators", "vendor-portal/draft/more"]) expect((await api("POST", p, { pad: "a".repeat(17 * 1024) }, lead)).status, p).toBe(413);
  });
  it("a member's draft and submission take 40 answers of 4,000 characters; the other questionnaire routes keep the usual limit", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Test"); const vee = await member("vee@vendor.example", "vendor", "Vee Test");
    const vid = body<{ id: string }>(await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c)).id;
    const path = `ws/vendor-questionnaires/${body<{ id: string }>(await call("POST", `ws/vendors/${vid}/questionnaire`, { contactId: vee.id }, jordan.c)).id}`;
    const changes = (rev: number) => QS.map((_, i) => ({ i, a: text(4000 - rev), rev }));
    expect(await api("POST", `${path}/answers`, { changes: changes(0) }, vee.c)).toMatchObject({ status: 200, body: { missing: 0 } });
    for (const p of ["cancel", "contact", "reopen"]) expect((await api("POST", `${path}/${p}`, { pad: "a".repeat(17 * 1024) }, jordan.c)).status, p).toBe(413);
    expect((await api("POST", `${path}/submit`, { changes: changes(1) }, vee.c)).status).toBe(200);
  });
});

describe("the company changes the contact: colleagues the earlier contact added lose access", () => {
  const change = (qid: string, email: string, c: Jar) => call("POST", `ws/vendor-questionnaires/${qid}/contact`, { email }, c);
  it.each([["another domain", "lead@newowner.example"], ["the same domain", "second@vendor.example"]])("to %s: their session, link and code stop, it is audited, and the new contact adds colleagues again", async (_n, next) => {
    const { jordan, qid, lead, help } = await portal(); const link = tokenTo(HELP); const first = tokenTo(LEAD);
    await call("POST", "vendor-portal/collaborators", { email: "third@vendor.example" }, lead); const third = await firstStep("third@vendor.example"); // the authenticator still to add
    const page = async () => body<{ questionnaires: { portal: { colleagues: number } }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).questionnaires[0].portal.colleagues;
    expect(await page()).toBe(2); expect((await change(qid, next, jordan.c)).status).toBe(200); expect(await page()).toBe(0);
    expect(log("vendor.portal.collaborators_ended")).toEqual([`Example Vendor Ltd (${qid}): h•••@vendor.example, t•••@vendor.example, because the contact changed`]);
    expect((await call("POST", "vendor-portal/draft", { items: { [QS[0]]: { answer: "N", comment: "x", rev: 0 } } }, help)).status).toBe(404);
    expect((await call("GET", "vendor-portal/questionnaire", {}, help)).status).toBe(401); // the session itself has ended
    expect((await call("POST", "vendor-portal/mfa/enroll", {}, third)).status).toBe(404);
    expect((await call("GET", "vendor-portal/questionnaire", {}, lead)).status).toBe(404);
    for (const token of [link, first]) { expect((await call("POST", "vendor-portal/open", { token })).status).toBe(404); expect((await call("POST", "vendor-portal/verify-email", { token, email: HELP })).status).toBe(404); }
    const now = await signIn(next); expect((await get(now)).collaborators).toEqual([]);
    const again = `again@${next.split("@")[1]}`; expect((await call("POST", "vendor-portal/collaborators", { email: again }, now)).status).toBe(200);
    expect(await get(await signIn(again))).toMatchObject({ status: "Sent" });
    if (next.endsWith("vendor.example")) { await call("POST", "vendor-portal/collaborators", { email: HELP }, now); expect((await call("POST", "vendor-portal/open", { token: link })).status).toBe(404); expect((await call("POST", "vendor-portal/open", { token: tokenTo(HELP) })).status).toBe(200); }
  });
  it("a colleague outside the contact's domain opens nothing, also one already on the questionnaire", async () => {
    const { jordan, qid, help } = await portal(); await stored(qid, (q) => { q.portal!.email = "lead@newowner.example"; q.contact = "lead@newowner.example"; });
    expect((await call("GET", "vendor-portal/questionnaire", {}, help)).status).toBe(404); expect((await call("POST", "vendor-portal/open", { token: tokenTo(HELP) })).status).toBe(404);
    expect(body<{ portalContacts: { email: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).portalContacts.map((x) => x.email)).toEqual(["lead@newowner.example"]);
  });
});

describe("what a page holds (lib/answerRevisions.ts)", () => {
  it("sends only unsaved answers, keeps what is typed during a save, and shows the server's newer answer to an untouched question", () => {
    let e: Edits<string> = withEdit({}, "G1", "He", 0); const out = unsaved(e); expect(out.map(([id]) => id)).toEqual(["G1"]);
    e = withEdit(e, "G1", "Hello ", 0); e = afterSave(e, out, () => 1); expect(e.G1).toEqual({ value: "Hello ", rev: 1, dirty: true });
    e = afterSave(e, unsaved(e), () => 2); expect(unsaved(e)).toEqual([]);
    expect(shownValue(e.G1, "Hello", 2)).toBe("Hello "); // as typed, while nobody changed it
    expect(shownValue(e.G1, "Hel", 1)).toBe("Hello "); expect(withEdit(e, "G1", "Hello!", 1).G1.rev).toBe(2); // the page's copy of the server is older than its own save
    expect(shownValue(e.G1, "Someone else's", 3)).toBe("Someone else's"); expect(shownValue(undefined, "Saved", 4)).toBe("Saved");
    expect(newerItems({ G1: { rev: 3 }, A1: { rev: 1 } }, { G1: { rev: 2 }, A1: { rev: 5 } }, (_o, n) => n)).toEqual({ G1: { rev: 3 }, A1: { rev: 5 } });
  });
  it("a conflict waits for the person: it is not sent again until they choose their own answer, on the newest revision", () => {
    let e: Edits<string> = withEdit({}, "G1", "Mine", 0); e = afterSave(e, unsaved(e), () => 4, ["G1"]);
    expect(conflictIds(e)).toEqual(["G1"]); expect(unsaved(e)).toEqual([]); expect(shownValue(e.G1, "Theirs", 4)).toBe("Mine");
    expect(unsaved(chooseAnswer(e, "G1", true, 4))).toEqual([["G1", { value: "Mine", rev: 4, dirty: true }]]); expect(chooseAnswer(e, "G1", false, 4)).toEqual({});
  });
  it("the server's decision for one answer", () => {
    const at = (rev: number | undefined, old?: string, blank = false) => ({ mark: { rev, old }, blank });
    expect(answerSave(at(3), { same: true, blank: false, rev: 1 }, "me")).toBe("same"); expect(answerSave(at(3), { same: false, blank: false, rev: 3 }, "me")).toBe("save"); expect(answerSave(at(3), { same: false, blank: false, rev: 2 }, "me")).toBe("conflict");
    expect(answerSave(at(undefined, undefined, true), { same: false, blank: false }, "me")).toBe("save"); expect(answerSave(at(undefined), { same: false, blank: false }, "me")).toBe("conflict");
    expect(answerSave(at(1, "me"), { same: false, blank: false }, "me")).toBe("save"); expect(answerSave(at(1, "me"), { same: false, blank: true }, "me")).toBe("conflict"); expect(answerSave(at(1, "you"), { same: false, blank: false }, "me")).toBe("conflict");
  });
});

describe("the vendor portal: one browser, two questionnaires", () => {
  /** A second company asks the same contact; both links and the session for the first. */
  async function two() {
    const first = await portal(); const link1 = tokenTo(LEAD); const other = dir.addCompany("contoso", "Contoso Bank"); const id = await auth.createUser("casey@contoso.example", PW, "Casey Morgan"); await auth.confirmUser(id);
    await store.insertProfile({ id, email: "casey@contoso.example", person: "Casey Morgan", status: "Active", requestedAt: clock }); dir.addMember(other, id, "admin");
    const st = await call("POST", "auth/sign-in", { email: "casey@contoso.example", password: PW }); const casey = jar(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code("casey@contoso.example") }));
    const vid = body<{ id: string }>(await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "Low", data: false }, casey)).id;
    expect((await call("POST", `ws/vendors/${vid}/questionnaire/email`, { email: LEAD }, casey)).status).toBe(200); return { ...first, link1, link2: tokenTo(LEAD) };
  }
  const link = async (token: string, c: Jar = {}) => { const r = await call("POST", "vendor-portal/link", { token }, c); return { status: r.status, ...body<Record<string, unknown>>(r) }; };
  it("opening a link says only whether the open session is for it: no name, date or question of the other questionnaire", async () => {
    const { lead, help, link1, link2 } = await two();
    expect(await link(link2, lead)).toEqual({ status: 200, session: "other", works: true, mail: true });
    expect(await link(link1, lead)).toEqual({ status: 200, session: "same", works: true, mail: true });
    expect(await link(link1, help)).toEqual({ status: 200, session: "other", works: true, mail: true }); // the contact's own link, in a colleague's session
    expect(await link(link2)).toEqual({ status: 200, session: "none", works: true, mail: true });
    expect(await link("x".repeat(43), lead)).toEqual({ status: 200, session: "other", works: false, mail: true });
    const half = await firstStep(LEAD, link2); expect(await link(link2, half)).toMatchObject({ session: "none" }); // the authenticator step is not done yet
  });
  it("after the first submission its link still opens the session it belongs to; a link that ended starts nothing", async () => {
    const { lead, link1, link2, qid } = await two(); await stored(qid, (q) => { q.portal!.linkUsed = true; });
    expect(await link(link1, lead)).toMatchObject({ session: "same", works: false });
    clock += 31 * 86_400_000; expect(await link(link2)).toMatchObject({ session: "none", works: false });
  });
  it("a change names the questionnaire its page shows; for another one, or for none, it is refused and nothing is saved", async () => {
    const { lead, link2 } = await two(); const one = await get(lead); const next = await firstStep(LEAD, link2);
    const en = await call("POST", "vendor-portal/mfa/enroll", {}, next); const ok = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(body<{ secret: string }>(en).secret, clock) }, next); const second = jar(ok, VCOOKIE); const two2 = await get(second);
    expect(two2.page).toMatch(/^[0-9a-f]{24}$/); expect(two2.page).not.toBe(one.page); const answer = { items: { G1: { answer: "N", comment: "For the first company", rev: 0 } } }; const before = store.auditLog.length;
    const wrong = await api("POST", "vendor-portal/draft", answer, second, one.page); expect(wrong).toMatchObject({ status: 409, body: { code: "OTHER_QUESTIONNAIRE" } }); expect(String(wrong.body.error)).toContain("nothing was saved");
    expect((await api("POST", "vendor-portal/submit", {}, second, one.page)).status).toBe(409); expect((await api("POST", "vendor-portal/collaborators", { email: HELP }, second, one.page)).status).toBe(409);
    expect(await api("POST", "vendor-portal/draft", answer, second)).toMatchObject({ status: 409, body: { code: "PAGE_OUTDATED" } });
    expect(store.auditLog.slice(before).filter((x) => /draft|submitted|collaborator/.test(x.action))).toEqual([]); expect((await get(second)).items.G1.comment ?? "").toBe("");
    expect((await api("POST", "vendor-portal/draft", answer, second, two2.page)).status).toBe(200); expect((await get(second)).items.G1.comment).toBe("For the first company");
    expect((await api("GET", "vendor-portal/questionnaire", {}, second)).status).toBe(200); // a page that is only loading says nothing yet
    // signing out on the first questionnaire's page leaves the second one's session; its own page, or a page that names none, ends it
    expect(await api("POST", "vendor-portal/sign-out", {}, second, one.page)).toMatchObject({ status: 409, body: { code: "OTHER_QUESTIONNAIRE" } }); expect((await get(second)).page).toBe(two2.page);
    expect((await api("POST", "vendor-portal/sign-out", {}, second, two2.page)).status).toBe(204); expect((await call("GET", "vendor-portal/questionnaire", {}, second)).status).toBe(401);
    expect((await api("POST", "vendor-portal/sign-out", {}, second, two2.page)).status).toBe(204); expect((await api("POST", "vendor-portal/sign-out", {}, lead)).status).toBe(204); expect((await call("GET", "vendor-portal/questionnaire", {}, lead)).status).toBe(401);
  });
});
