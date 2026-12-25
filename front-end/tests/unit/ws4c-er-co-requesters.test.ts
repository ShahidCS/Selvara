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
import { ER_JOIN_HIDDEN, erEarlierDue, erInScopeOf, erSameTarget, erSameTitle } from "@/lib/evidenceRequests";
import { onePagePdf } from "./pdfFixture";
import { shareAsBefore } from "./evidenceFixtures";

/* Phase 4c follow-up (WS4, owner decisions A and B), through `handle` against the in-memory stand-ins:
   A. an external auditor's duplicate of an open request someone else made joins it as a co-requester (note, notices, audit; the earlier due
      date wins while it waits for its assignee, with its reminder again); refused without naming it when the open request names something
      outside their scope; named when it is already theirs; a co-requester sees what the requester sees, never reassigns, cancels or reviews,
      may withdraw (audited) and is told on cancel and reassign; other requesters are still refused; the bulk action says "joined ER-n";
   B. engagement-level requests ("Q3 board minutes"): the auditor for their own live engagement only, company admins and owners for any of the
      company's; one open request per assignee, engagement and title; what is submitted is shared with the engagement (audited); an auditor's
      has no reviewer until a company admin assigns one; when the engagement ends the auditor loses sight of it, it stays for the company and
      a company admin may cancel it; My Work counts it once.
   Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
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
type ER = { id: string; title: string; status: string; requester: string; assignee: string; due: string; dueAt: number; evidenceIds: string[]; engagementId: string | null; engagementName: string | null;
  orphan: boolean; coRequesters: { name: string; note: string; due: string; userId?: string; withdrawn: { reason: string } | null }[];
  submissions: { files: { id: string }[] }[]; events: { status: string; note?: string }[]; you: { requester: boolean; assignee: boolean; library: boolean; coRequester: boolean } };
type ErList = { requests: ER[]; assignees?: { id: string; name: string }[] };
const listOf = async (u: Who) => body<ErList>(await call("GET", "ws/data/evidence-requests", {}, u.cookie));
const one = (u: Who, id: string) => call("GET", `ws/evidence-requests/${id}`, {}, u.cookie);
const upload = (u: Who, id: string, name: string, bytes: Uint8Array) => call("POST", `ws/evidence-requests/${id}/files`, { name }, u.cookie, bytes);
const submit = (u: Who, id: string) => call("POST", `ws/evidence-requests/${id}/submit`, { note: "" }, u.cookie);
const INS = "Upload the signed Q4 access review record and the reviewer list.";
const MO_INS = "Please include the reviewer sign-off page for the sampled quarter.";
/** The stored record (the server's own copy), for the fields no screen receives (reminder stamps). */
const stored = (id: string) => [...ws.rows.values()].find((r) => r.kind === "evidence-request" && r.id === id)!.data as { notified: { reminder: number | null; overdue: number | null }; dueAt: number };

async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const sam = await member("sam@northwind.example", "employee", "Sam Lee");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const rio = await member("rio@otherfirm.example", "auditor", "Rio Tanaka");
  return { jordan, casey, owen, priya, sam, ana, mo, rio };
}
type Team = Awaited<ReturnType<typeof team>>;
async function control(t: Team, owner: Who = t.owen) {
  const r = await call("POST", "ws/controls", { title: "Quarterly access review", domain: "Access control", ownerId: owner.id }, t.jordan.cookie);
  expect(r.status).toBeLessThan(300); return body<{ id: string }>(r).id;
}
/** An ISO 27001 engagement with `who`'s access live for 30 days and `controls` shared with it. */
async function engagement(t: Team, controls: string[], who: Who = t.mo, name = "ISO 27001 surveillance") {
  const { id } = body<{ id: string }>(await call("POST", "ws/audits", { name, fw: "ISO 27001" }, t.jordan.cookie));
  expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: who.id, until: due(30) }, t.jordan.cookie)).status).toBe(200);
  for (const c of controls) expect((await call("POST", `ws/audits/${id}/shared`, { kind: "controls", id: c, on: true }, t.jordan.cookie)).status).toBe(200);
  return id;
}
async function refOf(u: Who, name: string) { return (await listOf(u)).assignees!.find((p) => p.name === name)!.id; }
async function asks(t: Team, u: Who, to: string, target: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return call("POST", "ws/evidence-requests", { ...target, assigneeId: await refOf(u, to), due: due(10), instructions: MO_INS, ...extra }, u.cookie);
}
const jordanAsks = (t: Team, to: Who, target: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  call("POST", "ws/evidence-requests", { ...target, assigneeId: to.id, due: due(10), instructions: INS, ...extra }, t.jordan.cookie);
const idOf = (r: Res) => body<{ id: string }>(r).id;
const tasksOf = async (u: Who) => body<{ tasks: { id: string }[]; counts: { open: number; badge: number } }>(await call("GET", "ws/data/actionable", {}, u.cookie));

describe("an external auditor's duplicate joins the open request (decision A)", () => {
  it("joins as a co-requester: stored with their note, the assignee and the requester told, audited with before and after", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const er = idOf(await jordanAsks(t, t.priya, { controlId: c }, { due: due(12) }));
    const n0 = store.notices.length; const m0 = mail.length;
    const r = await asks(t, t.mo, "Priya Nair", { controlId: c }); // due(10): earlier
    expect(r.status).toBe(200); expect(body(r)).toMatchObject({ id: er, joined: true, outcome: `joined ${er}`, due: due(10) });
    // one request, with the auditor as a co-requester and their instructions as a note
    const x = body<ER>(await one(t.jordan, er));
    expect(x.coRequesters).toEqual([expect.objectContaining({ name: "Morgan Blake", note: MO_INS, due: due(10), userId: t.mo.id, withdrawn: null })]);
    expect(x).toMatchObject({ requester: "Jordan Avery", due: due(10) });
    expect(x.events.at(-1)).toMatchObject({ status: "Joined" });
    expect((await listOf(t.jordan)).requests.filter((y) => y.id === er)).toHaveLength(1);
    expect((await listOf(t.jordan)).requests).toHaveLength(1);
    // the assignee sees the note (no member ids)
    const forPriya = body<ER>(await one(t.priya, er));
    expect(forPriya.coRequesters[0]).toMatchObject({ name: "Morgan Blake", note: MO_INS }); expect(forPriya.coRequesters[0].userId).toBeUndefined();
    // the auditor sees it as theirs to follow, without member ids
    const forMo = await one(t.mo, er); expect(forMo.status).toBe(200);
    expect(body<ER>(forMo).you).toMatchObject({ coRequester: true, requester: false }); expect(JSON.stringify(body(forMo))).not.toMatch(UUID);
    expect((await listOf(t.mo)).requests.map((y) => y.id)).toEqual([er]);
    // told: the assignee (in the app, and by email with the title, due date and link only, as the date moved) and the original requester
    const fresh = store.notices.slice(n0);
    expect(fresh.find((n) => n.userId === t.priya.id)).toMatchObject({ link: `/ws/work/${er}` });
    expect(fresh.find((n) => n.userId === t.priya.id)!.text).toMatch(/Morgan Blake also asked you for .*The due date is now/);
    expect(fresh.find((n) => n.userId === t.jordan.id)!.text).toMatch(new RegExp(`Morgan Blake \\(external auditor\\) joined your request ${er}`));
    const m = mail.slice(m0); expect(m).toHaveLength(1); expect(m[0].to).toBe("priya@northwind.example");
    expect(m[0].text).toContain(`${ORIGIN}/ws/work/${er}`); expect(m[0].text).toContain(due(10)); expect(m[0].text).not.toContain(MO_INS);
    // audited: the record, the actor, the due date and the co-requesters before and after
    const e = logged("evidence.request.joined").at(-1)!;
    expect(e).toMatchObject({ actorId: t.mo.id, tenantId: ACME, recordKind: "evidence-request", recordId: er,
      changes: { due: { from: due(12), to: due(10) }, coRequesterIds: { from: [], to: [t.mo.id] } } });
    expect(logged("evidence.request.created")).toHaveLength(1);
    // Activity shows it, by name
    const act = JSON.stringify(body(await call("GET", `ws/activity/evidence-request/${er}`, {}, t.mo.cookie)));
    expect(act).toContain("Co-requesters"); expect(act).toContain("Morgan Blake"); expect(act).not.toMatch(UUID);
  });

  it("the earlier due date wins and its reminder is sent again; a later or equal one keeps the request's; a submitted request keeps its date", async () => {
    const t = await team(); const c1 = await control(t); const c2 = await control(t); const c3 = await control(t); await engagement(t, [c1, c2, c3]);
    // earlier: the reminder already sent for the old date starts again for the new one
    const a = idOf(await jordanAsks(t, t.priya, { controlId: c1 }, { due: due(10) }));
    const start = clock; clock = start + 9 * DAY; for (const u of [t.jordan, t.mo, t.sam]) u.cookie = await signIn(u.email);
    await listOf(t.jordan); expect(logged("evidence.request.reminder.sent")).toHaveLength(1);
    expect(stored(a).notified.reminder).not.toBeNull();
    const earlier = new Date(clock).toISOString().slice(0, 10); // today: still before its end
    expect(body(await asks(t, t.mo, "Priya Nair", { controlId: c1 }, { due: earlier }))).toMatchObject({ joined: true, due: earlier });
    expect(stored(a).notified).toEqual({ reminder: null, overdue: null });
    expect(stored(a).dueAt).toBe(Date.parse(`${earlier}T00:00:00Z`) + DAY); // the end of the new due day (UTC company)
    await listOf(t.jordan); expect(logged("evidence.request.reminder.sent")).toHaveLength(2);
    // later: the request keeps its date (and its reminder stamp)
    const b = idOf(await jordanAsks(t, t.priya, { controlId: c2 }, { due: due(3) }));
    const before = stored(b).notified.reminder;
    const later = await asks(t, t.mo, "Priya Nair", { controlId: c2 }, { due: due(20) });
    expect(body(later)).toMatchObject({ joined: true, due: due(3) });
    expect(body<ER>(await one(t.jordan, b)).due).toBe(due(3)); expect(stored(b).notified.reminder).toBe(before);
    expect(logged("evidence.request.joined").at(-1)!.target).toMatch(/kept/); expect(logged("evidence.request.joined").at(-1)!.changes).not.toHaveProperty("due");
    expect(body<ER>(await one(t.jordan, b)).coRequesters[0].due).toBe(due(20)); // what they asked for is kept on their entry
    // a submitted request keeps its date
    const s = idOf(await jordanAsks(t, t.sam, { controlId: c3 }, { due: due(12) }));
    await upload(t.sam, s, "review.pdf", pdf(1)); await submit(t.sam, s);
    expect(body(await asks(t, t.mo, "Sam Lee", { controlId: c3 }, { due: due(2) }))).toMatchObject({ joined: true, due: due(12) });
    expect(body<ER>(await one(t.jordan, s))).toMatchObject({ status: "Submitted", due: due(12) });
    expect(logged("evidence.request.joined").at(-1)!.target).toMatch(/already submitted/);
  });

  it("refused without naming the request when it names something outside the auditor's scope; named when it is already theirs", async () => {
    const t = await team(); const c = await control(t); const c2 = await control(t); await engagement(t, [c, c2]);
    // the open request names the control and a SOC 2 requirement, which the ISO 27001 engagement does not cover
    const er = idOf(await call("POST", "ws/evidence-requests", { controlId: c, fw: "soc2", ref: "CC6.1", assigneeId: t.priya.id, due: due(10), instructions: INS }, t.jordan.cookie));
    const r = await asks(t, t.mo, "Priya Nair", { controlId: c });
    expect(r.status).toBe(400); expect(err(r)).toBe(ER_JOIN_HIDDEN); expect(err(r)).not.toContain(er); expect(err(r)).not.toMatch(/ER-\d/);
    expect(body<ER>(await one(t.jordan, er)).coRequesters).toEqual([]); expect(logged("evidence.request.joined")).toHaveLength(0);
    // their own request: named
    const mine = idOf(await asks(t, t.mo, "Sam Lee", { controlId: c2 }));
    expect(err(await asks(t, t.mo, "Sam Lee", { controlId: c2 }))).toBe(`You already requested this evidence: ${mine} (/ws/evidence/${mine}).`);
    // one they joined: named too, and not joined twice
    const jer = idOf(await jordanAsks(t, t.sam, { controlId: c }));
    expect((await asks(t, t.mo, "Sam Lee", { controlId: c })).status).toBe(200);
    expect(err(await asks(t, t.mo, "Sam Lee", { controlId: c }))).toBe(`You already requested this evidence: ${jer} (/ws/evidence/${jer}).`);
    expect(body<ER>(await one(t.jordan, jer)).coRequesters).toHaveLength(1);
  });

  it("other requesters are still refused, naming and linking the open request (an auditor's too)", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const mine = idOf(await asks(t, t.mo, "Priya Nair", { controlId: c }));
    const again = await call("POST", "ws/evidence-requests", { controlId: c, assigneeId: t.priya.id, due: due(5), instructions: INS }, t.owen.cookie);
    expect(again.status).toBe(400); expect(err(again)).toBe(`Priya Nair already has an open request for this evidence: ${mine} (/ws/work/${mine}).`);
    expect(body<ER>(await one(t.jordan, mine)).coRequesters).toEqual([]);
  });

  it("a co-requester sees submissions, files and Activity; never reassigns, cancels or reviews; is told on reassign and cancel; withdraws with a reason", async () => {
    const t = await team(); const c = await control(t, t.casey); const aud = await engagement(t, [c]);
    const er = idOf(await jordanAsks(t, t.priya, { controlId: c }));
    await asks(t, t.mo, "Priya Nair", { controlId: c });
    const f = idOf(await upload(t.priya, er, "review.pdf", pdf(1)));
    expect((await call("GET", `files/evidence-request/${er}/${f}/download`, {}, t.mo.cookie)).status).toBe(404); // never a draft
    const ev = body<{ evidenceId: string }>(await submit(t.priya, er)).evidenceId;
    expect(noticesOf(t.mo).at(-1)).toMatchObject({ link: `/ws/evidence/${er}` }); expect(noticesOf(t.mo).at(-1)!.text).toMatch(/answered the request/);
    // BP-013: under the company's review, so no submission, file or evidence id
    const seen = body<ER>(await one(t.mo, er)); expect(seen).toMatchObject({ status: "Submitted", submissions: [], evidenceIds: [] }); expect(JSON.stringify(seen)).not.toContain(ev); expect(noticesOf(t.mo).at(-1)!.text).not.toContain(ev);
    expect((await call("GET", `files/evidence-request/${er}/${f}/download`, {}, t.mo.cookie)).status).toBe(404);
    expect((await call("GET", `ws/activity/evidence-request/${er}`, {}, t.mo.cookie)).status).toBe(200);
    // the reviewer is the requester (an admin), never the co-requester; the auditor cannot decide or be named
    const e = body<{ evidence: { id: string; reviewer?: { userId: string } }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((y) => y.id === ev)!;
    expect(e.reviewer?.userId).toBe(t.jordan.id);
    expect((await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }, t.jordan.cookie)).status).toBe(403); // BP-013
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, t.mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/evidence/${ev}/reviewer`, { reviewerId: t.mo.id }, t.jordan.cookie)).status).toBe(403);
    // returned: told
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Rejected", note: "The reviewer list is missing" }, t.jordan.cookie)).status).toBe(200);
    expect(noticesOf(t.mo).at(-1)!.text).toMatch(/returned the evidence/);
    // reassign and cancel are the requester's: the co-requester is refused, then told when the requester does them
    for (const what of ["reassign", "cancel"]) expect((await call("POST", `ws/evidence-requests/${er}/${what}`, { assigneeId: await refOf(t.mo, "Sam Lee"), reason: "Not needed for the audit" }, t.mo.cookie)).status).toBe(403);
    expect((await call("POST", `ws/evidence-requests/${er}/reassign`, { assigneeId: t.sam.id, reason: "Priya is on leave this month" }, t.jordan.cookie)).status).toBe(200);
    expect(noticesOf(t.mo).at(-1)).toMatchObject({ link: `/ws/evidence/${er}` }); expect(noticesOf(t.mo).at(-1)!.text).toMatch(/reassigned .* to Sam Lee/);
    // withdraw: a reason is required; the due date stays; audited; they no longer see it
    expect((await call("POST", `ws/evidence-requests/${er}/withdraw`, { reason: "short" }, t.mo.cookie)).status).toBe(400);
    expect((await call("POST", `ws/evidence-requests/${er}/withdraw`, { reason: "Covered by another sample already" }, t.sam.cookie)).status).toBe(403); // the assignee
    const w = await call("POST", `ws/evidence-requests/${er}/withdraw`, { reason: "Covered by another sample already" }, t.mo.cookie);
    expect(w.status).toBe(200);
    expect(logged("evidence.request.withdrawn").at(-1)).toMatchObject({ actorId: t.mo.id, recordId: er, changes: { coRequesterIds: { from: [t.mo.id], to: [] } } });
    expect(body<ER>(await one(t.jordan, er)).coRequesters[0].withdrawn).toMatchObject({ reason: "Covered by another sample already" });
    expect((await one(t.mo, er)).status).toBe(404);
    expect(noticesOf(t.jordan).some((n) => /Morgan Blake is no longer a co-requester/.test(n.text))).toBe(true);
    // a second auditor-free request: cancelling tells the co-requester
    const c2 = await control(t); await call("POST", `ws/audits/${aud}/shared`, { kind: "controls", id: c2, on: true }, t.jordan.cookie);
    const er2 = idOf(await jordanAsks(t, t.priya, { controlId: c2 }));
    await asks(t, t.mo, "Priya Nair", { controlId: c2 });
    expect((await call("POST", `ws/evidence-requests/${er2}/cancel`, { reason: "The sample was already provided" }, t.jordan.cookie)).status).toBe(200);
    expect(noticesOf(t.mo).at(-1)).toMatchObject({ link: `/ws/evidence/${er2}` }); expect(noticesOf(t.mo).at(-1)!.text).toMatch(/cancelled the request/);
    expect((await call("POST", `ws/evidence-requests/${er2}/withdraw`, { reason: "Covered by another sample already" }, t.mo.cookie)).status).toBe(403); // closed
  });

  it("the Controls bulk action says which controls joined an open request; My Work counts the request once", async () => {
    const t = await team(); const c1 = await control(t); const c2 = await control(t); await engagement(t, [c1, c2]);
    const er = idOf(await jordanAsks(t, t.priya, { controlId: c1 }));
    const r = body<{ done: number; failed: number; results: { id: string; ok: boolean; outcome?: string }[] }>(await call("POST", "ws/bulk/controls.request-evidence",
      { ids: [c1, c2], assigneeId: await refOf(t.mo, "Priya Nair"), due: due(7), instructions: MO_INS }, t.mo.cookie));
    expect(r).toMatchObject({ done: 2, failed: 0 });
    expect(r.results.find((x) => x.id === c1)).toMatchObject({ ok: true, outcome: `joined ${er}` });
    expect(r.results.find((x) => x.id === c2)!.outcome).toBeUndefined();
    const w = await tasksOf(t.priya);
    expect(w.tasks.filter((x) => x.id === `er:${er}`)).toHaveLength(1); expect(w.tasks.filter((x) => x.id.startsWith("er:"))).toHaveLength(2);
    expect(w.counts.open).toBe(2);
  });
});

describe("engagement-level requests (decision B)", () => {
  const ENG = (id: string, title = "Q3 board minutes") => ({ engagementId: id, title });

  it("the auditor for their own live engagement only (other: 404, none: 403); company admins and owners for any; analysts never", async () => {
    const t = await team(); const c = await control(t);
    expect((await call("POST", "ws/evidence-requests", { ...ENG("AUD-01"), assigneeId: "m-anything", due: due(10), instructions: MO_INS }, t.mo.cookie)).status).toBe(403);
    const mine = await engagement(t, [c]); const other = await engagement(t, [], t.rio, "SOC 2 readiness");
    const ok = await asks(t, t.mo, "Priya Nair", ENG(mine)); expect(ok.status).toBe(201);
    const x = body<ER>(await one(t.mo, idOf(ok)));
    expect(x).toMatchObject({ title: "Q3 board minutes", engagementId: mine, engagementName: "ISO 27001 surveillance", status: "Open", orphan: false });
    expect(logged("evidence.request.created").at(-1)!.target).toMatch(new RegExp(`for engagement ${mine} ISO 27001 surveillance`));
    expect((await asks(t, t.mo, "Priya Nair", ENG(other, "Policy sign-offs"))).status).toBe(404);
    expect((await asks(t, t.mo, "Priya Nair", ENG("AUD-99", "Policy sign-offs"))).status).toBe(404);
    // a title is required; an engagement request names no control
    expect((await asks(t, t.mo, "Priya Nair", ENG(mine, "  "))).status).toBe(400);
    expect((await asks(t, t.mo, "Priya Nair", { ...ENG(mine, "Policy sign-offs"), controlId: c })).status).toBe(400);
    // company admins and owners: any engagement of the company; analysts and employees: never
    expect((await jordanAsks(t, t.sam, ENG(other, "Penetration test report"))).status).toBe(201);
    expect((await call("POST", "ws/evidence-requests", { ...ENG(mine, "Vendor list"), assigneeId: t.sam.id, due: due(9), instructions: INS }, t.owen.cookie)).status).toBe(201);
    for (const u of [t.ana, t.priya]) expect((await call("POST", "ws/evidence-requests", { ...ENG(mine, "Vendor list 2"), assigneeId: t.sam.id, due: due(9), instructions: INS }, u.cookie)).status).toBe(403);
    // the auditor's list shows only theirs (the engagement named), no member ids
    const l = await listOf(t.mo); expect(l.requests.map((y) => y.title)).toEqual(["Q3 board minutes"]); expect(JSON.stringify(l.requests)).not.toMatch(UUID);
    // a completed engagement takes no new request
    expect((await call("POST", `ws/audits/${other}/auditor-access/end`, {}, t.jordan.cookie)).status).toBe(200);
    const done = await jordanAsks(t, t.sam, ENG(other, "Late report")); expect(done.status).toBe(400); expect(err(done)).toMatch(/complete and locked/);
  });

  it("one open request per assignee, engagement and title: an admin is refused, the auditor joins", async () => {
    const t = await team(); const eng = await engagement(t, []);
    const first = idOf(await jordanAsks(t, t.priya, ENG(eng)));
    const dup = await jordanAsks(t, t.priya, ENG(eng, "  q3 BOARD   minutes ")); // the same title, trimmed and in any case
    expect(dup.status).toBe(400); expect(err(dup)).toBe(`Priya Nair already has an open request for this evidence: ${first} (/ws/work/${first}).`);
    expect((await jordanAsks(t, t.priya, ENG(eng, "Q4 board minutes"))).status).toBe(201); // another title
    expect((await jordanAsks(t, t.sam, ENG(eng))).status).toBe(201); // another person
    const j = await asks(t, t.mo, "Priya Nair", ENG(eng, "Q3 Board Minutes"));
    expect(j.status).toBe(200); expect(body(j)).toMatchObject({ id: first, joined: true });
    expect(body<ER>(await one(t.mo, first)).you.coRequester).toBe(true);
  });

  it("what is submitted is shared with the engagement when a reviewer accepts it (audited; BP-013); an auditor's has no reviewer until a company admin assigns one; counted once in My Work", async () => {
    const t = await team(); const eng = await engagement(t, []);
    const er = idOf(await asks(t, t.mo, "Priya Nair", ENG(eng)));
    const w = await tasksOf(t.priya); expect(w.tasks.filter((x) => x.id === `er:${er}`)).toHaveLength(1);
    await upload(t.priya, er, "minutes.pdf", pdf(1));
    const ev = body<{ evidenceId: string }>(await submit(t.priya, er)).evidenceId;
    expect(logged("audit.shared.added")).toHaveLength(0); // not yet
    const sees = async () => [body<{ audits: { id: string; shared: { evidence: string[] } }[] }>(await call("GET", "ws/data/audits", {}, t.mo.cookie)).audits.find((y) => y.id === eng)!.shared.evidence,
      body<{ evidence: { id: string }[] }>(await call("GET", "ws/data/evidence", {}, t.mo.cookie)).evidence.map((y) => y.id)];
    expect(await sees()).toEqual([[], []]);
    // no control owner: nobody reviews yet; company admins are told and get the task (once each)
    const e = body<{ evidence: { id: string; reviewer?: unknown; controls: string[] }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((y) => y.id === ev)!;
    expect(e.reviewer).toBeUndefined(); expect(e.controls).toEqual([]);
    for (const u of [t.jordan, t.casey]) {
      expect(noticesOf(u).at(-1)!.text).toMatch(new RegExp(`Evidence ${ev} .*needs a reviewer`));
      expect((await tasksOf(u)).tasks.filter((x) => x.id === `assign-reviewer:${ev}`)).toHaveLength(1);
    }
    expect((await tasksOf(t.priya)).tasks.filter((x) => x.id.startsWith("er:"))).toHaveLength(0);
    // an admin's own engagement-level request: the requester reviews, as for any request
    const er2 = idOf(await jordanAsks(t, t.sam, ENG(eng, "Risk committee minutes")));
    await upload(t.sam, er2, "risk.pdf", pdf(2)); const ev2 = body<{ evidenceId: string }>(await submit(t.sam, er2)).evidenceId;
    const e2 = body<{ evidence: { id: string; reviewer?: { userId: string } }[] }>(await call("GET", "ws/data/evidence", {}, t.jordan.cookie)).evidence.find((y) => y.id === ev2)!;
    expect(e2.reviewer?.userId).toBe(t.jordan.id);
    // accepted: shared with the engagement, as management shares, and in the auditor's scope now
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }, t.jordan.cookie)).status).toBe(200);
    const shared = logged("audit.shared.added").at(-1)!;
    expect(shared).toMatchObject({ actorId: t.jordan.id, recordKind: "audit", recordId: eng, cat: "Audit" });
    expect(shared.target).toBe(`${eng} ISO 27001 surveillance: evidence ${ev} shared with the engagement when Jordan Avery accepted it for evidence request ${er}`);
    expect(logged("evidence.request.accepted").at(-1)!.target).toContain(`; shared with ${eng}`);
    expect(await sees()).toEqual([[ev], [ev]]);
  });

  it("BP-002: after the freeze only evidence an auditor asked for is added, recorded as added after the freeze; an admin's request adds nothing", async () => {
    const t = await team(); const c = await control(t); const eng = await engagement(t, [c]);
    const early = idOf(await jordanAsks(t, t.sam, { controlId: c })); await upload(t.sam, early, "early.pdf", pdf(1)); const evJordan = body<{ evidenceId: string }>(await submit(t.sam, early)).evidenceId;
    expect((await call("POST", `ws/audits/${eng}/populations/freeze`, {}, t.jordan.cookie)).status).toBe(200);
    const shared = async () => body<{ audits: { shared: { evidence: string[] } }[] }>(await call("GET", "ws/data/audits", {}, t.jordan.cookie)).audits[0].shared.evidence;
    const accept = async (id: string) => expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", unscannedAck: true }, t.jordan.cookie)).status).toBe(200);
    // an engagement-level request by the auditor: shared when it is accepted (BP-013), marked
    const er = idOf(await asks(t, t.mo, "Priya Nair", ENG(eng))); await upload(t.priya, er, "minutes.pdf", pdf(2));
    const ev = body<{ evidenceId: string }>(await submit(t.priya, er)).evidenceId;
    expect(await shared()).toEqual([]); await accept(ev); expect(await shared()).toEqual([ev]);
    expect(logged("audit.shared.added").at(-1)!.target).toBe(`${eng} ISO 27001 surveillance: evidence ${ev} shared with the engagement when Jordan Avery accepted it for evidence request ${er}; added after the freeze`);
    expect((await call("PATCH", `ws/evidence/${ev}`, { name: "Changed", type: "PDF", note: "" }, t.jordan.cookie)).status).toBe(409); // locked with the rest
    // the same request by a company admin: collected, never shared; a company admin adding the auditor to it does not change that
    const own = idOf(await jordanAsks(t, t.priya, ENG(eng, "Q4 risk minutes"))); await upload(t.priya, own, "risk.pdf", pdf(3));
    expect((await call("POST", `ws/evidence-requests/${own}/co-requesters`, { auditorId: t.mo.id, note: "" }, t.jordan.cookie)).status).toBeLessThan(300);
    const evOwn = body<{ evidenceId: string }>(await submit(t.priya, own)).evidenceId; await call("POST", `ws/evidence/${evOwn}/reviewer`, { reviewerId: t.casey.id }, t.jordan.cookie);
    expect((await call("POST", `ws/evidence/${evOwn}/review`, { decision: "Accepted", unscannedAck: true }, t.casey.cookie)).status).toBe(200);
    expect(await shared()).toEqual([ev]);
    expect(logged("evidence.request.accepted").at(-1)!.target).toContain(`not shared with ${eng} (its populations are frozen and no auditor asked for it)`);
    expect(noticesOf(t.jordan).map((n) => n.text).join("\n")).toContain(`It was not shared with ${eng}: its populations are frozen and no auditor asked for it.`);
    // management sharing by hand: refused for what no auditor asked for, allowed for the evidence of the auditor's own control request
    for (const id of [evJordan, evOwn]) {
      const r = await call("POST", `ws/audits/${eng}/shared`, { kind: "evidence", id }, t.jordan.cookie);
      expect([r.status, err(r)]).toEqual([409, `Evidence ${id} cannot be shared with the engagement ${eng} ISO 27001 surveillance: its populations are frozen, so what it shares stays as it is until it is complete. Only evidence an auditor asked for through an evidence request can still be added.`]);
    }
    const ctl = idOf(await asks(t, t.mo, "Priya Nair", { controlId: c })); await upload(t.priya, ctl, "review.pdf", pdf(4));
    const evCtl = body<{ evidenceId: string }>(await submit(t.priya, ctl)).evidenceId;
    const early2 = await call("POST", `ws/audits/${eng}/shared`, { kind: "evidence", id: evCtl }, t.jordan.cookie); // BP-013: not before it is accepted
    expect([early2.status, err(early2)]).toEqual([403, `Evidence ${evCtl} is not accepted yet. It can be shared with an auditor once a reviewer accepts it.`]); await accept(evCtl);
    expect((await call("POST", `ws/audits/${eng}/shared`, { kind: "evidence", id: evCtl }, t.jordan.cookie)).status).toBe(200);
    expect(await shared()).toEqual([ev, evCtl]);
    expect(logged("audit.shared.added").at(-1)!.target).toBe(`${eng} ISO 27001 surveillance: evidence ${evCtl} by Jordan Avery; added after the freeze`);
  });
  it("BP-002: evidence shared before BP-013, while unreviewed, stays shared: added after the freeze it can be returned, submitted again and accepted; nothing else about it changes, and once accepted it is locked", async () => {
    const t = await team(); const c = await control(t); const eng = await engagement(t, [c]);
    const make = async (extra: Record<string, unknown>, n: number) => { const er = idOf(await asks(t, t.mo, "Priya Nair", extra)); await upload(t.priya, er, `f${n}.pdf`, pdf(n)); const ev = body<{ evidenceId: string }>(await submit(t.priya, er)).evidenceId; if (extra.engagementId) shareAsBefore(ws, eng, ev); return { er, ev }; };
    const before = await make(ENG(eng, "Q2 board minutes"), 1); // shared, not yet reviewed, when the populations are frozen
    expect((await call("POST", `ws/audits/${eng}/populations/freeze`, {}, t.jordan.cookie)).status).toBe(200);
    const review = (id: string, decision: string, note = "") => call("POST", `ws/evidence/${id}/review`, { decision, note, unscannedAck: true }, t.jordan.cookie);
    const lock = (id: string) => `Evidence ${id} is locked: populations are frozen for the engagement ${eng} ISO 27001 surveillance, which shares it with the auditor. It can change again once that engagement is complete.`;
    const mark = `; added after the freeze of ${eng} ISO 27001 surveillance`;
    // frozen without an accepted version: the auditor sees nothing of it, so it is returned, submitted again and accepted as well
    const held = `; allowed while the populations of ${eng} ISO 27001 surveillance are frozen, as no version of it was accepted before`;
    expect((await review(before.ev, "Rejected", "The signature page is missing")).status).toBe(200); expect(logged("evidence.rejected").at(-1)!.target).toContain(held);
    expect((await call("POST", `ws/evidence/${before.ev}/versions`, { note: "New version" }, t.jordan.cookie)).status).toBe(409); // only through its request
    await upload(t.priya, before.er, "signed.pdf", pdf(9)); expect(body(await submit(t.priya, before.er))).toMatchObject({ evidenceId: before.ev, ver: 2 });
    expect((await review(before.ev, "Accepted")).status).toBe(200); expect(body<ER>(await one(t.priya, before.er)).status).toBe("Accepted");
    expect(body<{ evidence: { id: string }[] }>(await call("GET", "ws/data/evidence", {}, t.mo.cookie)).evidence.map((y) => y.id)).toEqual([before.ev]);
    const act = JSON.stringify(body(await call("GET", `ws/activity/evidence/${before.ev}`, {}, t.mo.cookie))); expect(act).toContain("v2 by Jordan Avery"); expect(act).not.toContain("allowed while");
    const r0 = await review(before.ev, "Rejected", "Changed my mind about this one"); expect([r0.status, err(r0)]).toEqual([409, lock(before.ev)]);
    const { er, ev } = await make(ENG(eng), 2);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", note: "" }, t.priya.cookie)).status).toBe(403); // the collector still never reviews
    expect((await review(ev, "Rejected", "The wrong quarter was uploaded")).status).toBe(200);
    expect(logged("evidence.rejected").at(-1)!.target).toBe(`${ev} v1 by Jordan Avery (collector Priya Nair)${mark}`);
    expect(body<ER>(await one(t.priya, er)).status).toBe("Rejected");
    // returned: only the request's own new submission changes it
    for (const r of [await call("PATCH", `ws/evidence/${ev}`, { name: "Changed", type: "PDF", note: "" }, t.jordan.cookie), await call("POST", `ws/evidence/${ev}/versions`, { note: "New version" }, t.jordan.cookie),
      await call("POST", `ws/evidence/${ev}/delete-requests`, { reason: "Uploaded to the wrong request", category: "error" }, t.jordan.cookie), await call("POST", `ws/audits/${eng}/shared`, { kind: "evidence", id: ev, on: false }, t.jordan.cookie)]) expect(r.status).toBe(409);
    await upload(t.priya, er, "right.pdf", pdf(3)); expect(body(await submit(t.priya, er))).toMatchObject({ evidenceId: ev, ver: 2 });
    expect(logged("evidence.version.created").at(-1)!.target).toBe(`${ev} v2 by Priya Nair for evidence request ${er}${mark}`);
    expect((await review(ev, "Accepted")).status).toBe(200);
    expect(logged("evidence.accepted").at(-1)!.target).toMatch(new RegExp(`^${ev} v2 by Jordan Avery .*${mark}$`));
    expect(body<ER>(await one(t.priya, er)).status).toBe("Accepted");
    const again = await review(ev, "Rejected", "Changed my mind about this one"); expect([again.status, err(again)]).toEqual([409, lock(ev)]);
    // an engagement frozen before the list was stored: what came later cannot be told apart, but nobody accepted it, so it is reviewed
    const late = await make({ controlId: c }, 4);
    shareAsBefore(ws, eng, late.ev);
    const rec = [...ws.rows.values()].find((r) => r.kind === "audit" && r.id === eng)!.data as Record<string, unknown>; const kept = rec.frozenItems; delete rec.frozenItems;
    expect((await review(late.ev, "Accepted")).status).toBe(200); expect((await review(late.ev, "Rejected", "Changed my mind about this one")).status).toBe(409);
    rec.frozenItems = kept;
  });
  it("when the engagement ends the auditor loses sight of the request; it stays for the assignee and company admins, and a company admin may cancel it", async () => {
    const t = await team(); const eng = await engagement(t, []);
    const er = idOf(await asks(t, t.mo, "Priya Nair", ENG(eng)));
    expect((await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "Not needed any more for this" }, t.jordan.cookie)).status).toBe(403); // live: the requester's
    const own = idOf(await jordanAsks(t, t.sam, ENG(eng, "Board pack"))); // a company admin's own: stays theirs to cancel
    expect((await call("POST", `ws/audits/${eng}/auditor-access/end`, {}, t.jordan.cookie)).status).toBe(200);
    expect(body<ER>(await one(t.casey, own)).orphan).toBe(false);
    expect((await call("POST", `ws/evidence-requests/${own}/cancel`, { reason: "The engagement has ended now" }, t.casey.cookie)).status).toBe(403);
    expect((await listOf(t.mo)).requests).toEqual([]); expect((await one(t.mo, er)).status).toBe(404);
    expect((await call("GET", `ws/activity/evidence-request/${er}`, {}, t.mo.cookie)).status).toBe(404);
    expect(body<ER>(await one(t.priya, er)).status).toBe("Open");
    expect(body<ER>(await one(t.jordan, er))).toMatchObject({ status: "Open", orphan: true });
    // an owner (not a company admin) and the assignee may not cancel it; a company admin may
    expect((await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.owen.cookie)).status).toBe(403);
    expect((await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.priya.cookie)).status).toBe(403);
    const r = await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.casey.cookie);
    expect(r.status).toBe(200);
    expect(logged("evidence.request.cancelled").at(-1)).toMatchObject({ actorId: t.casey.id, recordId: er, changes: { status: { from: "Open", to: "Cancelled" } } });
    expect(logged("evidence.request.cancelled").at(-1)!.target).toMatch(/company admin; engagement .* no longer live/);
    expect(noticesOf(t.priya).at(-1)!.text).toMatch(/cancelled the request/);
  });

  it("the shared rules", () => {
    const s = { controls: new Set(["C-1"]), frameworks: new Set(["iso27001"]), engagements: new Set(["AUD-01"]) };
    expect(erInScopeOf(s, { engagementId: "AUD-01" })).toBe(true); expect(erInScopeOf(s, { engagementId: "AUD-02" })).toBe(false);
    expect(erInScopeOf(s, { engagementId: "AUD-01", controlId: "C-1" })).toBe(false); expect(erInScopeOf({ controls: s.controls, frameworks: s.frameworks }, { engagementId: "AUD-01" })).toBe(false);
    expect(erInScopeOf(s, { controlId: "C-1" })).toBe(true);
    expect(erSameTitle(" Q3  board minutes", "q3 BOARD minutes ")).toBe(true); expect(erSameTitle("Q3 board minutes", "Q4 board minutes")).toBe(false);
    const ctl = { controlId: null, fw: null, ref: null, engagementId: "AUD-01", title: "Q3 board minutes" };
    expect(erSameTarget(ctl, { ...ctl, title: "q3 board minutes" })).toBe(true); expect(erSameTarget(ctl, { ...ctl, engagementId: "AUD-02" })).toBe(false);
    expect(erSameTarget(ctl, { controlId: null, fw: "iso27001", ref: "6.2", engagementId: null, title: "Q3 board minutes" })).toBe(false);
    expect(erEarlierDue({ status: "Open", due: "2027-02-10" }, "2027-02-01")).toBe(true); expect(erEarlierDue({ status: "Submitted", due: "2027-02-10" }, "2027-02-01")).toBe(false);
    expect(erEarlierDue({ status: "Rejected", due: "2027-02-10" }, "2027-02-10")).toBe(false);
  });
});
