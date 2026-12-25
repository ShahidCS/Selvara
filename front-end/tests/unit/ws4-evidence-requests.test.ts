import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* WS4 (phase 4): evidence requests, request → assign → notify → upload → review, through `handle` against the in-memory stand-ins. Deny by
   default: another company's request does not exist; an assignee outside the Evidence library sees only their own request and uploads (list,
   detail and the file endpoint); only the requester reassigns or cancels; the assignee and the contributors never review; returning needs a
   reason; reminders and the overdue notice are sent once; the job needs CRON_SECRET; emails carry only the title, the due date and the link.
   Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const CRON = "c".repeat(40); const DAY = 86_400_000;
let clock = 1_800_000_000_000; // 2027-01-15T08:00:00Z
let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let mail: MailMessage[];
let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); mail = [];
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws; files = new MemoryFileStore();
  ACME = dir.addCompany("northwind", "Northwind Payments"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    cronSecret: CRON, pstore: new MemoryPlatStore(store), mail: { provider: "resend", from: "Selvara <no-reply@example.test>", async send(m) { mail.push(m); } } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array, headers: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140", ...headers } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
/** Signs in again (days later the earlier session has ended). */
async function again(u: { email: string }) {
  const st = await call("POST", "auth/sign-in", { email: u.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(u.email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
type Who = Awaited<ReturnType<typeof member>>;
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error: string }).error;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const noticesOf = (u: Who) => store.notices.filter((n) => n.userId === u.id);
const pdf = (n: number) => new TextEncoder().encode(`%PDF-1.7\nsynthetic request file ${n}\n`);
const csv = () => new TextEncoder().encode("system,owner\nledger,Jordan Avery\n");
type ER = { id: string; title: string; status: string; assignee: string; requester: string; due: string; instructions: string; types: string[]; evidenceIds: string[];
  drafts: { id: string; name: string }[]; submissions: { n: number; by: string; evidenceId: string; ver: number; files: { id: string; name: string }[]; note: string }[];
  rejection: { reason: string } | null; cancelled: { reason: string } | null; events: { status: string; at: string; by: string }[]; you: { requester: boolean; assignee: boolean; library: boolean }; assigneeId?: string };
const list = async (u: Who) => body<{ requests: ER[]; reminderDays: number }>(await call("GET", "ws/data/evidence-requests", {}, u.cookie)).requests;
const one = async (u: Who, id: string) => call("GET", `ws/evidence-requests/${id}`, {}, u.cookie);
const due = (days: number) => new Date(clock + days * DAY).toISOString().slice(0, 10);

async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const taylor = await member("taylor@northwind.example", "owner", "Taylor Reed");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const sam = await member("sam@northwind.example", "employee", "Sam Lee");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const cam = await member("cam@globex.example", "admin", "Cam Ortiz", GLOBEX);
  return { jordan, casey, owen, taylor, priya, sam, ana, mo, cam };
}
/** Jordan adds a control owned by Owen (the requests are about it). */
async function control(jordan: Who, owen: Who) {
  const r = await call("POST", "ws/controls", { title: "Quarterly access review", domain: "Access control", ownerId: owen.id }, jordan.cookie);
  expect(r.status).toBeLessThan(300);
  return body<{ id: string }>(r).id;
}
async function ask(by: Who, to: Who, controlId: string, extra: Record<string, unknown> = {}) {
  return call("POST", "ws/evidence-requests", { controlId, assigneeId: to.id, due: due(10), instructions: "Upload the signed Q4 access review record and the reviewer list.", ...extra }, by.cookie);
}
const upload = (u: Who, id: string, name: string, bytes: Uint8Array) => call("POST", `ws/evidence-requests/${id}/files`, { name }, u.cookie, bytes);
const submit = (u: Who, id: string, note = "") => call("POST", `ws/evidence-requests/${id}/submit`, { note }, u.cookie);
const review = (u: Who, ev: string, decision: string, note = "") => call("POST", `ws/evidence/${ev}/review`, { decision, note, unscannedAck: true }, u.cookie);

describe("creating a request (WS4)", () => {
  it("a company admin or owner asks an eligible member; the assignee is told in the app and by email (title, due date and link only)", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    for (const who of [t.priya, t.ana]) expect((await ask(who, t.sam, c)).status).toBe(403); // employees and analysts do not request
    expect((await ask(t.mo, t.priya, c)).status).toBe(403); // an external auditor without a live engagement cannot request (phase 4c: ws4c test)
    expect(err(await ask(t.jordan, t.jordan, c))).toMatch(/someone other than yourself/);
    expect(err(await ask(t.jordan, t.mo, c))).toMatch(/cannot be asked for evidence/);
    expect(err(await ask(t.jordan, t.cam, c))).toMatch(/active member of your company/); // another company's member
    expect(err(await ask(t.jordan, t.priya, c, { instructions: "short" }))).toMatch(/Instructions are required/);
    expect(err(await ask(t.jordan, t.priya, c, { due: "2020-01-01" }))).toMatch(/cannot be in the past/);
    expect(err(await ask(t.jordan, t.priya, c, { due: due(400) }))).toMatch(/at most a year/);
    expect(err(await ask(t.jordan, t.priya, c, { types: ["exe"] }))).toMatch(/allowed list/);
    expect((await ask(t.jordan, t.priya, "C-NOPE")).status).toBe(404);
    expect(err(await call("POST", "ws/evidence-requests", { assigneeId: t.priya.id, due: due(5), instructions: "Upload the record of the review." }, t.jordan.cookie))).toMatch(/control or the framework requirement/);
    mail.length = 0;
    const r = await ask(t.jordan, t.priya, c, { types: ["pdf", ".XLSX"] });
    expect(r.status).toBe(201); const id = body<{ id: string }>(r).id; expect(id).toMatch(/^ER-\d+$/);
    expect(err(await ask(t.jordan, t.priya, c))).toBe(`Priya Nair already has an open request for this evidence: ${id} (/ws/work/${id}).`);
    const x = (await list(t.jordan)).find((q) => q.id === id)!;
    expect(x).toMatchObject({ status: "Open", assignee: "Priya Nair", requester: "Jordan Avery", types: ["pdf", "xlsx"], due: due(10) });
    expect(x.title).toMatch(new RegExp(`^Evidence for ${c} Quarterly access review$`));
    expect(x.events).toMatchObject([{ status: "Open", by: "Jordan Avery" }]); expect(x.events[0].at).toMatch(/Z$/);
    expect(noticesOf(t.priya).at(-1)).toMatchObject({ link: `/ws/work/${id}`, tenantId: ACME });
    expect(mail).toHaveLength(1); const m = mail[0];
    expect(m.to).toBe("priya@northwind.example"); expect(m.subject).toBe(`Evidence requested: ${x.title}`);
    expect(m.text).toContain(x.title); expect(m.text).toContain(due(10)); expect(m.text).toContain(`${ORIGIN}/ws/work/${id}`);
    for (const part of [m.text, m.html, m.subject]) { expect(part).not.toContain("signed Q4 access review"); expect(part).not.toContain("Jordan"); }
    const e = logged("evidence.request.created").at(-1)!;
    expect(e).toMatchObject({ recordKind: "evidence-request", recordId: id, actorId: t.jordan.id, tenantId: ACME });
    expect(e.changes).toMatchObject({ status: { from: null, to: "Open" }, assigneeId: { from: null, to: t.priya.id }, due: { from: null, to: due(10) } });
  });

  it("a framework requirement without a control works too", async () => {
    const t = await team();
    const r = await call("POST", "ws/evidence-requests", { fw: "iso27001", ref: "6.2", assigneeId: t.owen.id, due: due(3), instructions: "Upload the approved security objectives and plans." }, t.jordan.cookie);
    expect(r.status).toBe(201);
    expect((await list(t.owen))[0]).toMatchObject({ fw: "iso27001", ref: "6.2", title: "Evidence for ISO/IEC 27001:2022 6.2" });
    expect((await call("POST", "ws/evidence-requests", { fw: "iso27001", ref: "99.9", assigneeId: t.owen.id, due: due(3), instructions: "Upload the approved security objectives." }, t.jordan.cookie)).status).toBe(400);
  });
});

describe("who sees a request (least privilege)", () => {
  it("another company's request does not exist; an assignee without the Evidence library sees only their own requests and uploads", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.priya, c)).id;
    const b = body<{ id: string }>(await ask(t.jordan, t.sam, c)).id;
    // another company
    expect((await one(t.cam, a)).status).toBe(404); expect(await list(t.cam)).toEqual([]);
    expect((await upload(t.cam, a, "x.pdf", pdf(1))).status).toBe(404);
    expect((await submit(t.cam, a)).status).toBe(404);
    // the auditor (phase 4c): only the requests they made in their live scope, so none here
    expect(await list(t.mo)).toEqual([]); expect((await one(t.mo, a)).status).toBe(404);
    // Priya sees her request, not Sam's
    expect((await list(t.priya)).map((x) => x.id)).toEqual([a]);
    expect((await one(t.priya, b)).status).toBe(404);
    expect(body<ER>(await one(t.priya, a))).toMatchObject({ id: a, you: { assignee: true, requester: false, library: false } });
    expect(body<ER>(await one(t.priya, a)).assigneeId).toBeUndefined(); // no member ids outside the library
    expect((await list(t.jordan)).map((x) => x.id).sort()).toEqual([a, b].sort()); // the library sees all
    // uploads: Priya's draft is hers; Sam cannot open it; the evidence file route stays closed to employees
    const f = body<{ id: string }>(await upload(t.priya, a, "review.pdf", pdf(1))).id;
    expect((await upload(t.sam, a, "x.pdf", pdf(2))).status).toBe(404); // not his request: not found
    expect((await call("GET", `files/evidence-request/${a}/${f}/download`, {}, t.priya.cookie)).status).toBe(200);
    expect((await call("GET", `files/evidence-request/${a}/${f}/download`, {}, t.sam.cookie)).status).toBe(404);
    expect((await call("GET", `files/evidence-request/${a}/${f}/download`, {}, t.cam.cookie)).status).toBe(404);
    expect((await call("GET", `files/evidence-request/${a}/${f}/download`, {}, t.mo.cookie)).status).toBe(404); // not their request
    expect((await call("GET", `files/evidence-request/${a}/${f}/view`, {}, t.jordan.cookie)).status).toBe(200);
    expect(logged("file.downloaded").at(-1)).toMatchObject({ recordKind: "evidence-request", recordId: a });
    // submitted: the evidence is created, but Priya still cannot open the Evidence library or its file route
    const ev = body<{ evidenceId: string }>(await submit(t.priya, a, "Signed by the CISO")).evidenceId;
    expect((await call("GET", "ws/data/evidence", {}, t.priya.cookie)).status).toBe(403);
    expect((await call("GET", `files/evidence/${ev}/${f}/download`, {}, t.priya.cookie)).status).toBe(403);
    expect((await call("GET", `files/evidence-request/${a}/${f}/download`, {}, t.priya.cookie)).status).toBe(200); // her own submitted file
    // an admin attaches another file to that evidence: it is not part of Priya's request view
    const other = body<{ id: string }>(await call("POST", `ws/evidence/${ev}/files`, { name: "admin-notes.pdf" }, t.jordan.cookie, pdf(3))).id;
    expect((await call("GET", `files/evidence-request/${a}/${other}/download`, {}, t.priya.cookie)).status).toBe(404);
    // the Activity of the request: the assignee and the library; not another employee; not the auditor (not their request)
    expect((await call("GET", `ws/activity/evidence-request/${a}`, {}, t.priya.cookie)).status).toBe(200);
    expect((await call("GET", `ws/activity/evidence-request/${a}`, {}, t.sam.cookie)).status).toBe(404);
    expect((await call("GET", `ws/activity/evidence-request/${a}`, {}, t.mo.cookie)).status).toBe(404);
    const act = body<{ entries: { action: string }[] }>(await call("GET", `ws/activity/evidence-request/${a}`, {}, t.jordan.cookie)).entries.map((x) => x.action);
    expect(act).toEqual(expect.arrayContaining(["evidence.request.created", "evidence.request.file.added", "evidence.request.submitted", "file.downloaded"]));
  });

  it("after a reassignment the new assignee sees neither the earlier assignee's submission nor their files", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.priya, c)).id;
    const f = body<{ id: string }>(await upload(t.priya, a, "review.pdf", pdf(1))).id;
    const ev = body<{ evidenceId: string }>(await submit(t.priya, a)).evidenceId;
    expect((await review(t.jordan, ev, "Rejected", "The reviewer list is missing a signature")).status).toBe(200);
    expect((await call("POST", `ws/evidence-requests/${a}/reassign`, { assigneeId: t.sam.id, reason: "Priya moved to another team" }, t.jordan.cookie)).status).toBe(200);
    const seen = body<ER>(await one(t.sam, a));
    expect(seen.submissions).toEqual([]); expect(seen.evidenceIds).toEqual([]); expect(seen.status).toBe("Rejected");
    expect((await call("GET", `files/evidence-request/${a}/${f}/download`, {}, t.sam.cookie)).status).toBe(404);
    expect((await one(t.priya, a)).status).toBe(404); // no longer hers
  });
});

describe("answering and reviewing", () => {
  it("expected file types are enforced, drafts can be discarded, and submitting creates evidence waiting for the requester's review", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.priya, c, { types: ["pdf"] })).id;
    expect(err(await submit(t.priya, a))).toMatch(/at least one file/);
    const bad = await upload(t.priya, a, "owners.csv", csv());
    expect(bad.status).toBe(422); expect(err(bad)).toMatch(/expects pdf files/);
    expect(logged("file.refused").at(-1)!.target).toMatch(/type-not-expected/);
    expect((await upload(t.priya, a, "evil.exe", pdf(9))).status).toBe(422); // the platform check (WS5) still applies
    expect((await upload(t.jordan, a, "x.pdf", pdf(9))).status).toBe(403); // only the assignee uploads
    const f1 = body<{ id: string }>(await upload(t.priya, a, "review.pdf", pdf(1))).id;
    const f2 = body<{ id: string }>(await upload(t.priya, a, "draft.pdf", pdf(2))).id;
    const before = files.files.size;
    expect((await call("POST", `ws/evidence-requests/${a}/files/${f2}/remove`, {}, t.priya.cookie)).status).toBe(204);
    expect(files.files.size).toBe(before - 1); // a draft never became evidence: its bytes go
    expect(logged("evidence.request.file.discarded")).toHaveLength(1);
    const s = await submit(t.priya, a, "Signed by the CISO");
    expect(s.status).toBe(200); const { evidenceId: ev } = body<{ evidenceId: string; ver: number }>(s);
    const x = (await list(t.jordan)).find((q) => q.id === a)!;
    expect(x).toMatchObject({ status: "Submitted", evidenceIds: [ev] }); expect(x.submissions[0]).toMatchObject({ n: 1, by: "Priya Nair", ver: 1, files: [{ id: f1, name: "review.pdf" }], note: "Signed by the CISO" });
    const e = body<{ evidence: { id: string; by: string; review: { status: string }; controls: string[]; requestIds: string[]; reviewer?: { name: string }; attachments: { id: string }[] }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((y) => y.id === ev)!;
    expect(e).toMatchObject({ by: "Priya Nair", review: { status: "Pending review" }, controls: [c], requestIds: [a], reviewer: { name: "Jordan Avery" } });
    expect(e.attachments.map((y) => y.id)).toEqual([f1]);
    expect(noticesOf(t.jordan).at(-1)).toMatchObject({ link: `/ws/evidence/${ev}` });
    expect(err(await submit(t.priya, a))).toMatch(/Already submitted/);
    const sub = logged("evidence.request.submitted").at(-1)!;
    expect(sub).toMatchObject({ recordKind: "evidence-request", recordId: a, changes: { status: { from: "Open", to: "Submitted" } } });
    expect(logged("evidence.created").at(-1)).toMatchObject({ recordKind: "evidence", recordId: ev });
  });

  it("segregation of duties: the assignee and the contributors never review; returning needs a reason; resubmitting makes a new version; accepting closes", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.owen, c)).id; // Owen (an owner) is the assignee
    await upload(t.owen, a, "review.pdf", pdf(1));
    const ev = body<{ evidenceId: string }>(await submit(t.owen, a)).evidenceId;
    const self = await review(t.owen, ev, "Accepted");
    expect(self.status).toBe(403); expect(err(self)).toMatch(/Segregation of duties/); // the contributor rule
    const noReason = await review(t.jordan, ev, "Rejected", "short");
    expect(noReason.status).toBe(400); expect(err(noReason)).toMatch(/at least 10 characters/);
    expect((await review(t.jordan, ev, "Rejected", "The reviewer list is missing")).status).toBe(200);
    let x = (await list(t.jordan)).find((q) => q.id === a)!;
    expect(x.status).toBe("Rejected"); expect(x.rejection).toMatchObject({ reason: "The reviewer list is missing" });
    expect(noticesOf(t.owen).at(-1)!.text).toMatch(/^Returned:/);
    expect(logged("evidence.request.returned").at(-1)).toMatchObject({ recordKind: "evidence-request", recordId: a, changes: { status: { from: "Submitted", to: "Rejected" } } });
    // reassigned to Taylor (an owner, never a contributor): as the request's assignee she still may not review its evidence
    expect((await call("POST", `ws/evidence-requests/${a}/reassign`, { assigneeId: t.taylor.id, reason: "Owen is on leave this month" }, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: t.taylor.id }, t.jordan.cookie)).status).toBe(403);
    await upload(t.taylor, a, "review-v2.pdf", pdf(2));
    expect(body<{ ver: number }>(await submit(t.taylor, a, "Added the signatures")).ver).toBe(2);
    expect(err(await review(t.taylor, ev, "Accepted"))).toMatch(/Segregation of duties/);
    const e = body<{ evidence: { id: string; ver: number; attachments: { name: string }[]; retained: { name: string; ver: number }[]; review: { status: string } }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((y) => y.id === ev)!;
    expect(e).toMatchObject({ ver: 2, review: { status: "Pending review" } });
    expect(e.attachments.map((f) => f.name)).toEqual(["review-v2.pdf"]); expect(e.retained).toMatchObject([{ name: "review.pdf", ver: 1 }]); // kept, as WS10
    // a reviewer who is neither: Casey accepts, the request closes
    expect((await review(t.casey, ev, "Accepted")).status).toBe(200);
    x = (await list(t.jordan)).find((q) => q.id === a)!;
    expect(x.status).toBe("Accepted"); expect(x.events.map((v) => v.status)).toEqual(["Open", "Submitted", "Rejected", "Reassigned", "Submitted", "Accepted"]);
    expect(noticesOf(t.taylor).at(-1)!.text).toMatch(/^Accepted:/);
    expect(logged("evidence.request.accepted").at(-1)).toMatchObject({ recordKind: "evidence-request", recordId: a, actorId: t.casey.id, changes: { status: { from: "Submitted", to: "Accepted" } } });
    expect(err(await upload(t.taylor, a, "late.pdf", pdf(3)))).toMatch(/accepted/);
  });
});

describe("requester actions", () => {
  it("only the requester reassigns or cancels, with a reason; the people affected are told", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.priya, c)).id;
    await upload(t.priya, a, "draft.pdf", pdf(1));
    for (const who of [t.casey, t.owen, t.priya]) {
      expect((await call("POST", `ws/evidence-requests/${a}/reassign`, { assigneeId: t.sam.id, reason: "Somebody else should do it" }, who.cookie)).status).toBe(403);
      expect((await call("POST", `ws/evidence-requests/${a}/cancel`, { reason: "Not needed any more" }, who.cookie)).status).toBe(403);
    }
    expect((await call("POST", `ws/evidence-requests/${a}/reassign`, { assigneeId: t.sam.id, reason: "short" }, t.jordan.cookie)).status).toBe(400);
    expect(err(await call("POST", `ws/evidence-requests/${a}/reassign`, { assigneeId: t.priya.id, reason: "Somebody else should do it" }, t.jordan.cookie))).toMatch(/already assigned/);
    const filesBefore = files.files.size; mail.length = 0;
    const r = await call("POST", `ws/evidence-requests/${a}/reassign`, { assigneeId: t.sam.id, reason: "Priya moved to another team", due: due(20) }, t.jordan.cookie);
    expect(r.status).toBe(200);
    expect(files.files.size).toBe(filesBefore - 1); // Priya's unsubmitted draft is discarded
    expect(noticesOf(t.priya).at(-1)!.text).toMatch(/reassigned/); expect(noticesOf(t.priya).at(-1)!.link ?? null).toBeNull(); // she can no longer open it
    expect(noticesOf(t.sam).at(-1)).toMatchObject({ link: `/ws/work/${a}` });
    expect(mail.map((m) => m.to)).toEqual(["sam@northwind.example"]);
    expect(logged("evidence.request.reassigned").at(-1)).toMatchObject({ recordKind: "evidence-request", recordId: a, changes: { assigneeId: { from: t.priya.id, to: t.sam.id }, due: { from: due(10), to: due(20) } } });
    // cancel
    expect((await call("POST", `ws/evidence-requests/${a}/cancel`, {}, t.jordan.cookie)).status).toBe(400);
    expect((await call("POST", `ws/evidence-requests/${a}/cancel`, { reason: "The control was retired this quarter" }, t.jordan.cookie)).status).toBe(200);
    expect(noticesOf(t.sam).at(-1)!.text).toMatch(/cancelled/);
    const x = (await list(t.jordan)).find((q) => q.id === a)!;
    expect(x).toMatchObject({ status: "Cancelled", cancelled: { reason: "The control was retired this quarter" } });
    expect(err(await call("POST", `ws/evidence-requests/${a}/cancel`, { reason: "The control was retired this quarter" }, t.jordan.cookie))).toMatch(/already cancelled/);
    expect((await upload(t.sam, a, "late.pdf", pdf(2))).status).toBe(403);
    expect(logged("evidence.request.cancelled").at(-1)).toMatchObject({ changes: { status: { from: "Open", to: "Cancelled" } } });
  });
});

describe("reminders, overdue and the job", () => {
  const job = (auth?: string, method = "GET") => call(method, "cron/reminders", {}, undefined, undefined, auth === undefined ? {} : { authorization: auth });
  it("the job needs CRON_SECRET", async () => {
    expect((await job()).status).toBe(403);
    expect((await job("Bearer wrong")).status).toBe(403);
    expect((await job(`Bearer ${CRON}`)).status).toBe(200);
    expect((await job(`Bearer ${CRON}`, "POST")).status).toBe(200);
    d.cronSecret = null; expect((await job(`Bearer ${CRON}`)).status).toBe(503);
  });

  it("a reminder N days before the due date, once; overdue at the due date, requester and control owner told once", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.priya, c, { due: due(5) })).id;
    const day = due(5); const dueAt = Date.parse(day + "T00:00:00Z") + DAY; // the end of the due day (no company time zone: UTC)
    const run = async () => body<{ companies: number; overdue: number; reminders: number }>(await job(`Bearer ${CRON}`));
    expect(await run()).toMatchObject({ companies: 1, overdue: 0, reminders: 0 }); // too early
    clock = dueAt - 2 * DAY + 1000; mail.length = 0; const before = noticesOf(t.priya).length; t.jordan.cookie = await again(t.jordan);
    expect(await run()).toMatchObject({ reminders: 1, overdue: 0 });
    expect(noticesOf(t.priya)).toHaveLength(before + 1); expect(noticesOf(t.priya).at(-1)!.text).toMatch(/^Reminder:/);
    expect(mail).toHaveLength(1); expect(mail[0].subject).toBe(`Reminder: evidence due ${day}`);
    expect(await run()).toMatchObject({ reminders: 0 }); // once
    expect((await list(t.jordan)).length).toBe(1); // a read sweeps too: nothing more
    expect(noticesOf(t.priya)).toHaveLength(before + 1); expect(logged("evidence.request.reminder.sent")).toHaveLength(1);
    expect(logged("evidence.request.reminder.sent")[0]).toMatchObject({ actor: "System", recordKind: "evidence-request", recordId: a });
    // the due date passes: a read shows Overdue at once (the job has not run yet)
    clock = dueAt + 1000; mail.length = 0; for (const u of [t.jordan, t.priya]) u.cookie = await again(u); // days later: new sessions
    const ownerBefore = noticesOf(t.owen).length; const reqBefore = noticesOf(t.jordan).length;
    expect((await list(t.priya))[0].status).toBe("Overdue");
    expect(noticesOf(t.owen)).toHaveLength(ownerBefore + 1); expect(noticesOf(t.jordan)).toHaveLength(reqBefore + 1);
    expect(noticesOf(t.jordan).at(-1)!.text).toMatch(/^Overdue:/);
    expect(mail.map((m) => m.to).sort()).toEqual(["jordan@northwind.example", "owen@northwind.example"]);
    expect(mail.every((m) => !m.text.includes("signed Q4 access review"))).toBe(true);
    // once only: the job and further reads send nothing more
    expect(await run()).toMatchObject({ overdue: 0 }); await list(t.jordan); await one(t.priya, a);
    expect(noticesOf(t.owen)).toHaveLength(ownerBefore + 1); expect(noticesOf(t.jordan)).toHaveLength(reqBefore + 1);
    expect(logged("evidence.request.overdue")).toHaveLength(1);
    expect(logged("evidence.request.overdue")[0]).toMatchObject({ actor: "System", changes: { status: { from: "Open", to: "Overdue" } } });
    // still answerable while overdue; returning it later does not send the overdue notice again
    await upload(t.priya, a, "late.pdf", pdf(1)); const ev = body<{ evidenceId: string }>(await submit(t.priya, a)).evidenceId;
    await review(t.jordan, ev, "Rejected", "Missing the second signature");
    expect((await list(t.jordan)).find((q) => q.id === a)!.status).toBe("Overdue");
    expect(logged("evidence.request.overdue")).toHaveLength(2); expect(noticesOf(t.owen)).toHaveLength(ownerBefore + 1);
  });

  it("company admins set the reminder (0 switches it off), audited; others cannot", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    expect((await call("POST", "ws/evidence-request-settings", { reminderDays: 5 }, t.owen.cookie)).status).toBe(403);
    expect((await call("POST", "ws/evidence-request-settings", { reminderDays: 99 }, t.jordan.cookie)).status).toBe(400);
    expect(body<{ reminderDays: number }>(await call("POST", "ws/evidence-request-settings", { reminderDays: 0 }, t.jordan.cookie)).reminderDays).toBe(0);
    expect(logged("evidence.request.settings.changed").at(-1)).toMatchObject({ changes: { reminderDays: { from: 2, to: 0 } } });
    expect(body<{ reminderDays: number }>(await call("GET", "ws/evidence-request-settings", {}, t.priya.cookie)).reminderDays).toBe(0);
    await ask(t.jordan, t.priya, c, { due: due(1) }); clock += DAY / 2;
    expect(body<{ reminders: number }>(await call("GET", "cron/reminders", {}, undefined, undefined, { authorization: `Bearer ${CRON}` })).reminders).toBe(0);
  });

  it("the daily purge job runs the reminders too", async () => {
    const t = await team(); const c = await control(t.jordan, t.owen);
    await ask(t.jordan, t.priya, c, { due: due(1) });
    clock += 3 * DAY;
    const r = await call("GET", "cron/purge", {}, undefined, undefined, { authorization: `Bearer ${CRON}` });
    expect(r.status).toBe(200); expect((r.body as { reminders?: { overdue: number } }).reminders).toMatchObject({ overdue: 1 });
  });
});

describe("the Controls bulk action and the control route (WS4, 4b)", () => {
  it("one request per selected control, each through the control's own route; refusals are reported per control", async () => {
    const t = await team(); const c1 = await control(t.jordan, t.owen); const c2 = await control(t.jordan, t.owen);
    const params = { assigneeId: t.priya.id, due: due(7), instructions: "Upload the signed Q4 access review record.", types: ["pdf"] };
    expect((await call("POST", `ws/controls/${c1}/evidence-request`, params, t.ana.cookie)).status).toBe(403); // an analyst opens Controls but does not request
    expect((await call("POST", `ws/controls/${c1}/evidence-request`, params, t.jordan.cookie)).status).toBe(201);
    const r = await call("POST", "ws/bulk/controls.request-evidence", { ids: [c1, c2, "C-NOPE"], ...params }, t.owen.cookie);
    expect(r.status).toBe(200);
    const out = body<{ done: number; failed: number; results: { id: string; ok: boolean; error?: string }[] }>(r);
    expect(out.done).toBe(1); expect(out.failed).toBe(2);
    expect(out.results.find((x) => x.id === c1)!.error).toMatch(/already has an open request/);
    expect(out.results.find((x) => x.id === "C-NOPE")!.ok).toBe(false);
    expect((await list(t.priya)).map((x) => x.id).length).toBe(2);
    expect(logged("bulk.action.completed").at(-1)!.target).toMatch(/^Controls: request evidence: 1 of 3 done/);
    expect((await call("POST", "ws/bulk/controls.request-evidence", { ids: [c2], ...params }, t.priya.cookie)).status).toBe(403); // no Controls
  });
});

describe("submitting again replaces evidence a Pass rests on (BP-007)", () => {
  it("evidence returned, then accepted, then submitted again: the Pass that named it needs data and the control follows", async () => {
    const t = await team(); const ctl = await control(t.jordan, t.owen);
    const a = body<{ id: string }>(await ask(t.jordan, t.priya, ctl)).id;
    await upload(t.priya, a, "review.pdf", pdf(1)); const ev = body<{ evidenceId: string }>(await submit(t.priya, a)).evidenceId;
    expect((await review(t.jordan, ev, "Rejected", "The reviewer list is missing")).status).toBe(200);
    expect((await review(t.jordan, ev, "Accepted")).status).toBe(200); // the reviewer changed their mind; the request stays returned
    const test = body<{ id: string }>(await call("POST", "ws/tests", { name: "Access review done", control: ctl }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/tests/${test}/result`, { result: "Pass", note: "Checked the signed record", evidenceId: ev }, t.ana.cookie)).status).toBe(200);
    const view = async () => body<{ tests: { id: string; result: string }[]; controls: { id: string; status: string }[] }>(await call("GET", "ws/data/controls", {}, t.jordan.cookie));
    expect((await view()).controls.find((x) => x.id === ctl)!.status).toBe("Pass");
    await upload(t.priya, a, "review-2.pdf", pdf(2)); expect((await submit(t.priya, a)).status).toBe(200);
    const v = await view(); expect([v.tests.find((x) => x.id === test)!.result, v.controls.find((x) => x.id === ctl)!.status]).toEqual(["Needs data", "Needs evidence"]);
  });
});
