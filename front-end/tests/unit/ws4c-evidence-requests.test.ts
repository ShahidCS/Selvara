import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { LIB_REQS } from "@/server/ws/catalogue";
import type { MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { erDueAt, erInScope, erOverdueAtOf } from "@/lib/evidenceRequests";
import { onePagePdf } from "./pdfFixture";

/* Phase 4c (WS4, owner decisions 1, 3 and 5), through `handle` against the in-memory stand-ins:
   - an external auditor requests evidence only for controls and framework requirements inside their live engagement scope (404 outside it,
     403 without a live engagement), sees only the requests they made (list, detail, Activity, files submitted for them), never member ids,
     is never the reviewer and never accepts or returns; the reviewer is the control's owner when they may review, else unassigned for a
     company admin; they reassign and cancel only their own requests; the Controls bulk action applies the same rule per control;
   - the company setting for when Overdue starts (end of the due day, or a time of day), company admins only, audited with before and after,
     applied to new requests and to a changed due date only;
   - one open request per person and control: the refusal names and links the open request; the bulk action lists the control as skipped.
   Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000; const HOUR = 3_600_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let clock = 1_800_000_000_000; // 2027-01-15T08:00:00Z
let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let mail: MailMessage[];
let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); mail = [];
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws; files = new MemoryFileStore();
  ACME = dir.addCompany("northwind", "Northwind Payments"); dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    cronSecret: "c".repeat(40), pstore: new MemoryPlatStore(store), mail: { provider: "resend", from: "Selvara <no-reply@example.test>", async send(m) { mail.push(m); } } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
type Who = Awaited<ReturnType<typeof member>>;
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error: string }).error;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const noticesOf = (u: Who) => store.notices.filter((n) => n.userId === u.id);
const pdf = (n: number) => onePagePdf(`synthetic request file ${n}`);
const due = (days: number) => new Date(clock + days * DAY).toISOString().slice(0, 10);
type ER = { id: string; status: string; requester: string; assignee: string; due: string; dueAt: number; dueTime: string | null; evidenceIds: string[];
  drafts: { id: string }[]; submissions: { files: { id: string }[] }[]; you: { requester: boolean; assignee: boolean; library: boolean } };
type ErList = { requests: ER[]; reminderDays: number; overdueAt: string; assignees?: { id: string; name: string }[] };
const listOf = async (u: Who) => body<ErList>(await call("GET", "ws/data/evidence-requests", {}, u.cookie));
const one = (u: Who, id: string) => call("GET", `ws/evidence-requests/${id}`, {}, u.cookie);
const upload = (u: Who, id: string, name: string, bytes: Uint8Array) => call("POST", `ws/evidence-requests/${id}/files`, { name }, u.cookie, bytes);
const submit = (u: Who, id: string) => call("POST", `ws/evidence-requests/${id}/submit`, { note: "" }, u.cookie);
const INS = "Upload the signed Q4 access review record and the reviewer list.";

async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const sam = await member("sam@northwind.example", "employee", "Sam Lee");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  return { jordan, casey, owen, priya, sam, ana, mo };
}
type Team = Awaited<ReturnType<typeof team>>;
/** Jordan adds a control owned by `owner` (default Owen). */
async function control(t: Team, owner: Who = t.owen) {
  const r = await call("POST", "ws/controls", { title: "Quarterly access review", domain: "Access control", ownerId: owner.id }, t.jordan.cookie);
  expect(r.status).toBeLessThan(300); return body<{ id: string }>(r).id;
}
/** An ISO 27001 engagement with Morgan's access live for 30 days and `controls` shared with it. */
async function engagement(t: Team, controls: string[]) {
  const { id } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, t.jordan.cookie));
  expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: t.mo.id, until: due(30) }, t.jordan.cookie)).status).toBe(200);
  for (const c of controls) expect((await call("POST", `ws/audits/${id}/shared`, { kind: "controls", id: c, on: true }, t.jordan.cookie)).status).toBe(200);
  return id;
}
/** The reference the auditor uses for a person (never a member id). */
async function refOf(mo: Who, name: string) { return (await listOf(mo)).assignees!.find((p) => p.name === name)!.id; }
async function moAsks(t: Team, to: string, target: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return call("POST", "ws/evidence-requests", { ...target, assigneeId: await refOf(t.mo, to), due: due(10), instructions: INS, ...extra }, t.mo.cookie);
}

describe("an external auditor requests evidence (decision 1)", () => {
  it("only for controls and requirements inside their live engagement scope; out of scope is 404, no engagement is refused; analysts still cannot", async () => {
    const t = await team(); const inC = await control(t); const outC = await control(t);
    // no live engagement: refused, and no one to ask
    const none = await call("POST", "ws/evidence-requests", { controlId: inC, assigneeId: "m-anything", due: due(10), instructions: INS }, t.mo.cookie);
    expect(none.status).toBe(403); expect(err(none)).toMatch(/only within a live engagement/);
    expect((await listOf(t.mo)).requests).toEqual([]);
    await engagement(t, [inC]);
    // the people they may ask: names and references only, no member ids, never themselves or another auditor
    const people = (await listOf(t.mo)).assignees!;
    expect(people.map((p) => p.name)).toEqual(["Ana Silva", "Casey Morgan", "Jordan Avery", "Owen Hart", "Priya Nair", "Sam Lee"]);
    expect(JSON.stringify(people)).not.toMatch(UUID);
    expect((await call("GET", "ws/members", {}, t.mo.cookie)).body).toEqual([]); // the member list stays closed to them
    // a member id instead of a reference is not accepted from an auditor
    expect((await call("POST", "ws/evidence-requests", { controlId: inC, assigneeId: t.priya.id, due: due(10), instructions: INS }, t.mo.cookie)).status).toBe(400);
    // in scope: a shared control, and a requirement of the engagement's framework
    const r1 = await moAsks(t, "Priya Nair", { controlId: inC }); expect(r1.status).toBe(201);
    const r2 = await moAsks(t, "Owen Hart", { fw: "iso27001", ref: "6.2" }); expect(r2.status).toBe(201);
    expect(logged("evidence.request.created").at(-1)).toMatchObject({ actorId: t.mo.id, recordKind: "evidence-request" });
    expect(logged("evidence.request.created").at(-1)!.target).toMatch(/\(external auditor\)/);
    // out of scope: a control not shared, a requirement of another framework, a control that does not exist: all "not found"
    expect((await moAsks(t, "Priya Nair", { controlId: outC })).status).toBe(404);
    const soc = (LIB_REQS.soc2?.r ?? [])[0]?.[0] as string;
    expect((await moAsks(t, "Priya Nair", { fw: "soc2", ref: soc })).status).toBe(404);
    expect((await moAsks(t, "Priya Nair", { controlId: "C-NOPE" })).status).toBe(404);
    expect((await moAsks(t, "Priya Nair", { controlId: inC, fw: "soc2", ref: soc })).status).toBe(404); // every target it names must be in scope
    expect((await call("POST", `ws/controls/${outC}/evidence-request`, { assigneeId: await refOf(t.mo, "Priya Nair"), due: due(10), instructions: INS }, t.mo.cookie)).status).toBe(404);
    // their own duplicate is refused, naming their request (follow-up decision A: theirs to see)
    expect(err(await moAsks(t, "Priya Nair", { controlId: inC }))).toBe(`You already requested this evidence: ${body<{ id: string }>(r1).id} (/ws/evidence/${body<{ id: string }>(r1).id}).`);
    // analysts and employees still cannot request
    for (const who of [t.ana, t.priya]) expect((await call("POST", "ws/evidence-requests", { controlId: inC, assigneeId: t.sam.id, due: due(10), instructions: INS }, who.cookie)).status).toBe(403);
    // the assignee is told as for any request: title, due date and link only
    expect(noticesOf(t.priya).at(-1)).toMatchObject({ link: `/ws/work/${body<{ id: string }>(r1).id}` });
    expect(mail.at(-1)!.text).toContain(`${ORIGIN}/ws/work/${body<{ id: string }>(r2).id}`);
  });

  it("sees only the requests they made (list, detail, Activity, submitted files), within scope, never member ids", async () => {
    const t = await team(); const c = await control(t); const aud = await engagement(t, [c]);
    const mine = body<{ id: string }>(await moAsks(t, "Priya Nair", { controlId: c })).id;
    const theirs = body<{ id: string }>(await call("POST", "ws/evidence-requests", { controlId: c, assigneeId: t.sam.id, due: due(10), instructions: INS }, t.jordan.cookie)).id;
    const l = await listOf(t.mo);
    expect(l.requests.map((x) => x.id)).toEqual([mine]);
    expect(l.requests[0]).toMatchObject({ requester: "Morgan Blake", assignee: "Priya Nair", you: { requester: true, assignee: false, library: false } });
    expect(JSON.stringify(l.requests)).not.toMatch(UUID);
    expect((await one(t.mo, theirs)).status).toBe(404);
    expect((await one(t.mo, mine)).status).toBe(200);
    expect(JSON.stringify(body(await one(t.mo, mine)))).not.toMatch(UUID);
    // Activity: their own request; not someone else's
    const act = await call("GET", `ws/activity/evidence-request/${mine}`, {}, t.mo.cookie);
    expect(act.status).toBe(200); expect(JSON.stringify(body(act))).not.toMatch(UUID);
    expect((await call("GET", `ws/activity/evidence-request/${theirs}`, {}, t.mo.cookie)).status).toBe(404);
    // files: never a draft; the files submitted for their request; nothing of another request
    const draft = body<{ id: string }>(await upload(t.priya, mine, "review.pdf", pdf(1))).id;
    expect((await call("GET", `files/evidence-request/${mine}/${draft}/download`, {}, t.mo.cookie)).status).toBe(404);
    expect(body<ER>(await one(t.mo, mine)).drafts).toEqual([]);
    const ev = body<{ evidenceId: string }>(await submit(t.priya, mine)).evidenceId;
    // BP-013: answered and under the company's review: no file, file name or evidence id, in the request, its Activity or its files
    const waiting = JSON.stringify([body(await one(t.mo, mine)), body(await call("GET", `ws/activity/evidence-request/${mine}`, {}, t.mo.cookie))]);
    expect(waiting).toContain("under the company's review"); for (const x of [draft, "review.pdf", ev]) expect(waiting).not.toContain(x);
    expect((await call("GET", `files/evidence-request/${mine}/${draft}/download`, {}, t.mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }, t.jordan.cookie)).status).toBe(200);
    const seen = body<ER>(await one(t.mo, mine));
    expect(seen.status).toBe("Accepted"); expect(seen.submissions[0].files.map((f) => f.id)).toEqual([draft]);
    expect((await call("GET", `files/evidence-request/${mine}/${draft}/download`, {}, t.mo.cookie)).status).toBe(200);
    expect(logged("file.downloaded").at(-1)).toMatchObject({ actorId: t.mo.id, recordKind: "evidence-request", recordId: mine });
    const other = body<{ id: string }>(await upload(t.sam, theirs, "other.pdf", pdf(2))).id; await submit(t.sam, theirs);
    expect((await call("GET", `files/evidence-request/${theirs}/${other}/download`, {}, t.mo.cookie)).status).toBe(404);
    // the notice to the auditor links to their page under Evidence (they have no My Work)
    expect(noticesOf(t.mo).at(-1)).toMatchObject({ link: `/ws/evidence/${mine}` });
    // the engagement ends: the request no longer exists for them (list, detail, Activity, files)
    expect((await call("POST", `ws/audits/${aud}/auditor-access/end`, {}, t.jordan.cookie)).status).toBe(200);
    expect((await listOf(t.mo)).requests).toEqual([]);
    expect((await one(t.mo, mine)).status).toBe(404);
    expect((await call("GET", `ws/activity/evidence-request/${mine}`, {}, t.mo.cookie)).status).toBe(404);
    expect((await call("GET", `files/evidence-request/${mine}/${draft}/download`, {}, t.mo.cookie)).status).toBe(404);
  });

  it("is never the reviewer and cannot accept or return; the control's owner reviews when they may", async () => {
    const t = await team(); const c = await control(t); const aud = await engagement(t, [c]);
    const id = body<{ id: string }>(await moAsks(t, "Priya Nair", { controlId: c })).id;
    await upload(t.priya, id, "review.pdf", pdf(1));
    const ev = body<{ evidenceId: string }>(await submit(t.priya, id)).evidenceId;
    const e = body<{ evidence: { id: string; reviewer?: { name: string; userId: string } }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((x) => x.id === ev)!;
    expect(e.reviewer).toMatchObject({ name: "Owen Hart", userId: t.owen.id }); // the control's owner, not the auditor
    expect(logged("evidence.reviewer.assigned").at(-1)!.target).toMatch(/Owen Hart \(the owner of /);
    expect(noticesOf(t.owen).at(-1)!.text).toMatch(/Review it\.$/);
    // the auditor cannot decide: evidence that waits for its review does not exist for them (404; BP-013: nor can it be shared yet)
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, t.mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }, t.jordan.cookie)).status).toBe(403);
    // and cannot be named reviewer
    const named = await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: t.mo.id }, t.jordan.cookie);
    expect(named.status).toBe(403); expect(err(named)).toMatch(/cannot review evidence/);
    // the owner accepts: the auditor's request closes and they are told
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }, t.owen.cookie)).status).toBe(200);
    expect(noticesOf(t.mo).at(-1)).toMatchObject({ link: `/ws/evidence/${id}` });
    // once shared, their role still never reviews
    await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }, t.jordan.cookie);
    for (const decision of ["Accepted", "Rejected"]) expect((await call("POST", `ws/evidence/${ev}/review`, { decision, note: "Not what was asked for here" }, t.mo.cookie)).status).toBe(403);
    expect(body<ER>(await one(t.mo, id)).status).toBe("Accepted");
  });

  it("BP-028: a suspended reviewer counts as no reviewer: My Work asks an admin for another, and a new submission does not go to them", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const a = body<{ id: string }>(await moAsks(t, "Priya Nair", { controlId: c })).id; await upload(t.priya, a, "review.pdf", pdf(1)); const ev = body<{ evidenceId: string }>(await submit(t.priya, a)).evidenceId;
    const evOf = async (u: Who) => body<{ evidence: { id: string; reviewer?: { name: string; inactive?: boolean } }[] }>(await call("GET", "ws/data/evidence", {}, u.cookie)).evidence.find((y) => y.id === ev)!;
    const task = async (u: Who) => body<{ tasks: { id: string }[] }>(await call("GET", "ws/data/actionable", {}, u.cookie)).tasks.some((x) => x.id === `assign-reviewer:${ev}`);
    expect((await evOf(t.jordan)).reviewer!.name).toBe("Owen Hart"); expect((await evOf(t.jordan)).reviewer).not.toHaveProperty("inactive"); expect(await task(t.jordan)).toBe(false);
    const owen = dir.memberships.find((m) => m.userId === t.owen.id)!; owen.status = "Suspended";
    expect((await evOf(t.jordan)).reviewer).toMatchObject({ name: "Owen Hart", inactive: true }); expect(await task(t.jordan)).toBe(true); expect(await task(t.ana)).toBe(false);
    // the auditor's request is returned and answered again while Owen is suspended
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Rejected", note: "The wrong quarter was uploaded" }, t.casey.cookie)).status).toBe(200);
    await upload(t.priya, a, "review-q4.pdf", pdf(2)); const n = noticesOf(t.owen).length; expect((await submit(t.priya, a)).status).toBe(200);
    expect((await evOf(t.jordan)).reviewer).toBeUndefined(); expect(noticesOf(t.owen)).toHaveLength(n); expect(logged("evidence.reviewer.unassigned").at(-1)!.target).toMatch(/not an active member/);
    for (const u of [t.jordan, t.casey]) expect(noticesOf(u).at(-1)!.text).toMatch(new RegExp(`Evidence ${ev} .*external auditor Morgan Blake\\) needs a reviewer`));
    expect(await task(t.jordan)).toBe(true); expect((await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: t.casey.id }, t.jordan.cookie)).status).toBe(200); expect(await task(t.jordan)).toBe(false);
  });
  it("BP-028: a colleague's request whose requester is suspended: nobody is named, and the admins are told", async () => {
    const t = await team(); const c = await control(t);
    const id = body<{ id: string }>(await call("POST", "ws/evidence-requests", { controlId: c, assigneeId: t.priya.id, due: due(10), instructions: INS }, t.owen.cookie)).id;
    await upload(t.priya, id, "review.pdf", pdf(1)); const ev = body<{ evidenceId: string }>(await submit(t.priya, id)).evidenceId;
    await call("POST", `ws/evidence/${ev}/review`, { decision: "Rejected", note: "The wrong quarter was uploaded" }, t.casey.cookie);
    dir.memberships.find((m) => m.userId === t.owen.id)!.status = "Suspended";
    await upload(t.priya, id, "review-q4.pdf", pdf(2)); expect((await submit(t.priya, id)).status).toBe(200);
    expect(noticesOf(t.jordan).at(-1)!.text).toMatch(new RegExp(`^Evidence ${ev} .*requested by Owen Hart\\) needs a reviewer`));
  });
  it("BP-028: the same when the named reviewer is active but has since added a file to the evidence", async () => {
    const t = await team(); const c = await control(t);
    const id = body<{ id: string }>(await call("POST", "ws/evidence-requests", { controlId: c, assigneeId: t.priya.id, due: due(10), instructions: INS }, t.owen.cookie)).id;
    await upload(t.priya, id, "review.pdf", pdf(1)); const ev = body<{ evidenceId: string }>(await submit(t.priya, id)).evidenceId;
    expect((await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: t.casey.id }, t.jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/evidence/${ev}/files`, { name: "notes.pdf" }, t.casey.cookie, pdf(3))).status).toBeLessThan(300);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Rejected", note: "The wrong quarter was uploaded" }, t.jordan.cookie)).status).toBe(200);
    dir.memberships.find((m) => m.userId === t.owen.id)!.status = "Suspended";
    await upload(t.priya, id, "review-q4.pdf", pdf(2)); expect((await submit(t.priya, id)).status).toBe(200);
    expect(logged("evidence.reviewer.unassigned").at(-1)).toMatchObject({ recordKind: "evidence", recordId: ev });
    for (const u of [t.jordan, t.casey]) expect(noticesOf(u).at(-1)!.text).toMatch(new RegExp(`^Evidence ${ev} .*requested by Owen Hart\\) needs a reviewer`));
  });
  it("reviewer left unassigned for a company admin when the control's owner is the assignee or a contributor", async () => {
    const t = await team(); const c = await control(t); const c2 = await control(t); await engagement(t, [c, c2]);
    // the owner is the assignee: nobody reviews yet; every company admin is told and My Work lists it
    const a = body<{ id: string }>(await moAsks(t, "Owen Hart", { controlId: c })).id;
    await upload(t.owen, a, "review.pdf", pdf(1)); const ev = body<{ evidenceId: string }>(await submit(t.owen, a)).evidenceId;
    const evOf = async (x: string) => body<{ evidence: { id: string; reviewer?: { name: string } }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((y) => y.id === x)!;
    expect((await evOf(ev)).reviewer).toBeUndefined();
    for (const u of [t.jordan, t.casey]) expect(noticesOf(u).at(-1)!.text).toMatch(new RegExp(`Evidence ${ev} .*needs a reviewer`));
    const tasks = body<{ tasks: { id: string; kind: string; path: string }[] }>(await call("GET", "ws/data/actionable", {}, t.jordan.cookie)).tasks;
    expect(tasks).toContainEqual(expect.objectContaining({ id: `assign-reviewer:${ev}`, kind: "evidence-review", path: `/ws/evidence/${ev}` }));
    const ownerTasks = body<{ tasks: { id: string }[] }>(await call("GET", "ws/data/actionable", {}, t.owen.cookie)).tasks;
    expect(ownerTasks.some((x) => x.id === `assign-reviewer:${ev}`)).toBe(false); // company admins assign
    // an admin assigns Casey; the task goes
    expect((await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: t.casey.id }, t.jordan.cookie)).status).toBe(200);
    expect(body<{ tasks: { id: string }[] }>(await call("GET", "ws/data/actionable", {}, t.jordan.cookie)).tasks.some((x) => x.id === `assign-reviewer:${ev}`)).toBe(false);
    // the owner becomes a contributor (adds a file to the evidence): on the next submission they may not review it, so it is unassigned again
    const b = body<{ id: string }>(await moAsks(t, "Priya Nair", { controlId: c2 })).id;
    await upload(t.priya, b, "v1.pdf", pdf(2)); const ev2 = body<{ evidenceId: string }>(await submit(t.priya, b)).evidenceId;
    expect((await evOf(ev2)).reviewer).toMatchObject({ name: "Owen Hart" });
    expect((await call("POST", `ws/evidence/${ev2}/files`, { name: "owner-notes.pdf" }, t.owen.cookie, pdf(3))).status).toBeLessThan(300);
    expect((await call("POST", `ws/evidence/${ev2}/review`, { decision: "Rejected", note: "The reviewer list is missing" }, t.jordan.cookie)).status).toBe(200);
    await upload(t.priya, b, "v2.pdf", pdf(4)); await submit(t.priya, b);
    expect((await evOf(ev2)).reviewer).toBeUndefined();
    expect(logged("evidence.reviewer.unassigned").at(-1)).toMatchObject({ recordKind: "evidence", recordId: ev2 });
  });

  it("reassigns and cancels only their own requests, with a reason", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const mine = body<{ id: string }>(await moAsks(t, "Priya Nair", { controlId: c })).id;
    const theirs = body<{ id: string }>(await call("POST", "ws/evidence-requests", { controlId: c, assigneeId: t.sam.id, due: due(10), instructions: INS }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/evidence-requests/${theirs}/cancel`, { reason: "Not needed for the audit" }, t.mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/evidence-requests/${mine}/cancel`, { reason: "Not needed for the audit" }, t.jordan.cookie)).status).toBe(403); // not the requester
    expect((await call("POST", `ws/evidence-requests/${mine}/reassign`, { assigneeId: await refOf(t.mo, "Sam Lee"), reason: "short" }, t.mo.cookie)).status).toBe(400);
    const r = await call("POST", `ws/evidence-requests/${mine}/reassign`, { assigneeId: await refOf(t.mo, "Sam Lee"), reason: "Priya is on leave this month" }, t.mo.cookie);
    expect(r.status).toBe(200); expect(body<{ assignee: string }>(r).assignee).toBe("Sam Lee");
    expect(logged("evidence.request.reassigned").at(-1)).toMatchObject({ actorId: t.mo.id, recordId: mine });
    expect((await call("POST", `ws/evidence-requests/${mine}/cancel`, {}, t.mo.cookie)).status).toBe(400);
    expect((await call("POST", `ws/evidence-requests/${mine}/cancel`, { reason: "The sample was already provided" }, t.mo.cookie)).status).toBe(200);
    expect(logged("evidence.request.cancelled").at(-1)).toMatchObject({ actorId: t.mo.id, changes: { status: { from: "Open", to: "Cancelled" } } });
  });

  it("the Controls bulk action applies the same rule to each control", async () => {
    const t = await team(); const inC = await control(t); const outC = await control(t); await engagement(t, [inC]);
    const params = { assigneeId: await refOf(t.mo, "Priya Nair"), due: due(7), instructions: INS };
    const r = await call("POST", "ws/bulk/controls.request-evidence", { ids: [inC, outC], ...params }, t.mo.cookie);
    expect(r.status).toBe(200);
    const out = body<{ done: number; failed: number; results: { id: string; ok: boolean; status: number }[] }>(r);
    expect(out).toMatchObject({ done: 1, failed: 1 });
    expect(out.results.find((x) => x.id === outC)).toMatchObject({ ok: false, status: 404 });
    expect((await listOf(t.mo)).requests).toHaveLength(1);
  });
});

describe("when Overdue starts (decision 3)", () => {
  const set = (u: Who, b: Record<string, unknown>) => call("POST", "ws/evidence-request-settings", b, u.cookie);
  it("company admins only; bad values refused; audited with before and after", async () => {
    const t = await team();
    for (const u of [t.owen, t.mo, t.priya]) expect((await set(u, { overdueAt: "17:00" })).status).toBe(403);
    for (const v of ["24:00", "7:00", "17:60", "noon", "", 1700, null, "end of day"]) {
      const r = await set(t.jordan, { overdueAt: v }); expect(r.status, String(v)).toBe(400); expect(err(r)).toMatch(/00:00 to 23:59/);
    }
    expect((await set(t.jordan, {})).status).toBe(400);
    expect(body<{ overdueAt: string }>(await call("GET", "ws/evidence-request-settings", {}, t.priya.cookie)).overdueAt).toBe("end-of-day");
    expect(body(await set(t.jordan, { overdueAt: "17:00" }))).toEqual({ reminderDays: 2, overdueAt: "17:00" });
    const e = logged("evidence.request.settings.changed").at(-1)!;
    expect(e).toMatchObject({ actorId: t.jordan.id, tenantId: ACME, cat: "Security", changes: { overdueAt: { from: "end-of-day", to: "17:00" } } });
    expect(e.target).toMatch(/the end of the due day → 17:00 on the due day \(UTC;/);
    expect(body<ErList>(await call("GET", "ws/evidence-request-settings", {}, t.priya.cookie)).overdueAt).toBe("17:00");
    const n = logged("evidence.request.settings.changed").length;
    await set(t.jordan, { overdueAt: "17:00" }); expect(logged("evidence.request.settings.changed")).toHaveLength(n); // no change, no entry
    expect(body(await set(t.jordan, { overdueAt: "end-of-day", reminderDays: 3 }))).toEqual({ reminderDays: 3, overdueAt: "end-of-day" });
    expect(logged("evidence.request.settings.changed").at(-1)!.changes).toEqual({ reminderDays: { from: 2, to: 3 }, overdueAt: { from: "17:00", to: "end-of-day" } });
  });

  it("the deadline: 17:00 or the end of the due day in the company's zone; existing requests keep theirs; a new due date takes the new setting", async () => {
    const t = await team(); const c = await control(t); const c2 = await control(t);
    expect((await call("POST", "ws/time-zone", { timeZone: "Asia/Karachi" }, t.jordan.cookie)).status).toBe(200); // UTC+5, no daylight saving
    const ask = async (to: Who, ctl: string, days = 10) => body<{ id: string }>(await call("POST", "ws/evidence-requests", { controlId: ctl, assigneeId: to.id, due: due(days), instructions: INS }, t.jordan.cookie)).id;
    const before = await ask(t.priya, c); // end of day in Karachi: the next midnight there, 19:00 UTC
    const x0 = body<ER>(await one(t.jordan, before));
    expect(x0).toMatchObject({ dueTime: null, dueAt: Date.parse(`${due(10)}T00:00:00Z`) + DAY - 5 * HOUR });
    await call("POST", "ws/evidence-request-settings", { overdueAt: "17:00" }, t.jordan.cookie);
    const after = await ask(t.sam, c);
    expect(body<ER>(await one(t.jordan, after))).toMatchObject({ dueTime: "17:00", dueAt: Date.parse(`${due(10)}T12:00:00Z`) }); // 17:00 PKT
    expect(body<ER>(await one(t.jordan, before)).dueAt).toBe(x0.dueAt); // unchanged
    // a changed due date takes the setting as it is now
    const r = await call("POST", `ws/evidence-requests/${before}/reassign`, { assigneeId: t.owen.id, reason: "Priya moved to another team", due: due(12) }, t.jordan.cookie);
    expect(r.status).toBe(200);
    expect(body<ER>(await one(t.jordan, before))).toMatchObject({ due: due(12), dueTime: "17:00", dueAt: Date.parse(`${due(12)}T12:00:00Z`) });
    // a reassignment that keeps the due date keeps the deadline
    await call("POST", "ws/evidence-request-settings", { overdueAt: "09:30" }, t.jordan.cookie);
    await call("POST", `ws/evidence-requests/${before}/reassign`, { assigneeId: t.priya.id, reason: "Priya is back from leave" }, t.jordan.cookie);
    expect(body<ER>(await one(t.jordan, before)).dueAt).toBe(Date.parse(`${due(12)}T12:00:00Z`));
    // today, with the set time already gone (13:00 in Karachi now), is refused: it would be overdue at once
    await call("POST", "ws/evidence-request-settings", { overdueAt: "12:30" }, t.jordan.cookie);
    const late = await call("POST", "ws/evidence-requests", { controlId: c2, assigneeId: t.priya.id, due: due(0), instructions: INS }, t.jordan.cookie);
    expect(late.status).toBe(400); expect(err(late)).toMatch(/already passed/);
    // overdue at 17:00 PKT on the due day, not at its end
    const dueAfter = due(10); clock = Date.parse(`${dueAfter}T12:00:00Z`) + 1000; t.jordan.cookie = await signIn(t.jordan.email);
    expect(body<ER>(await one(t.jordan, after)).status).toBe("Overdue"); expect(body<ER>(await one(t.jordan, before)).status).toBe("Open");
    // the reminder lead time is unchanged: still days before the deadline
    expect((await listOf(t.jordan)).reminderDays).toBe(2);
  });

  it("the shared rule: values, a UTC deadline with no zone, and the scope check", () => {
    expect(erOverdueAtOf("00:00")).toBe("00:00"); expect(erOverdueAtOf("23:59")).toBe("23:59"); expect(erOverdueAtOf("end-of-day")).toBe("end-of-day");
    for (const v of ["24:00", "9:00", "12:5", "12:00:00", " 12:00", undefined]) expect(erOverdueAtOf(v)).toBeNull();
    expect(erDueAt("2027-03-01", "17:00")).toBe(Date.parse("2027-03-01T17:00:00Z"));
    expect(erDueAt("2027-03-01", "end-of-day")).toBe(Date.parse("2027-03-02T00:00:00Z"));
    expect(erDueAt("2027-07-01", "17:00", "Europe/London")).toBe(Date.parse("2027-07-01T16:00:00Z")); // summer time
    const s = { controls: new Set(["C-1"]), frameworks: new Set(["iso27001"]) };
    expect(erInScope(s, { controlId: "C-1" })).toBe(true); expect(erInScope(s, { fw: "iso27001" })).toBe(true);
    expect(erInScope(s, { controlId: "C-1", fw: "soc2" })).toBe(false); expect(erInScope(s, { controlId: "C-2" })).toBe(false); expect(erInScope(s, {})).toBe(false);
  });
});

describe("one open request per person and control (decision 5)", () => {
  it("the refusal names and links the open request; the bulk action lists the control as skipped with that reason", async () => {
    const t = await team(); const c1 = await control(t); const c2 = await control(t);
    const params = { assigneeId: t.priya.id, due: due(7), instructions: INS };
    const first = body<{ id: string }>(await call("POST", `ws/controls/${c1}/evidence-request`, params, t.jordan.cookie)).id;
    const again = await call("POST", "ws/evidence-requests", { controlId: c1, ...params }, t.owen.cookie);
    expect(again.status).toBe(400);
    expect(err(again)).toBe(`Priya Nair already has an open request for this evidence: ${first} (/ws/work/${first}).`);
    const r = body<{ done: number; failed: number; results: { id: string; ok: boolean; error?: string }[] }>(await call("POST", "ws/bulk/controls.request-evidence", { ids: [c1, c2], ...params }, t.jordan.cookie));
    expect(r).toMatchObject({ done: 1, failed: 1 });
    expect(r.results.find((x) => x.id === c1)).toMatchObject({ ok: false, error: `Priya Nair already has an open request for this evidence: ${first} (/ws/work/${first}).` });
    // a requirement too; once the first is closed, a new one may be made
    const fw = { fw: "iso27001", ref: "6.2", ...params };
    const q = body<{ id: string }>(await call("POST", "ws/evidence-requests", fw, t.jordan.cookie)).id;
    expect(err(await call("POST", "ws/evidence-requests", fw, t.jordan.cookie))).toContain(`(/ws/work/${q})`);
    await call("POST", `ws/evidence-requests/${q}/cancel`, { reason: "Asked for the wrong requirement" }, t.jordan.cookie);
    expect((await call("POST", "ws/evidence-requests", fw, t.jordan.cookie)).status).toBe(201);
  });
});
