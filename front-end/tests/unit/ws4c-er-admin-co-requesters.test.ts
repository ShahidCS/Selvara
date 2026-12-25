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
import { ER_JOIN_HIDDEN, erCoAddBlock, erCoAdminBlock, erCoRemoveBlock, erCoRequesters, erInScopeOf, erOutsideScope } from "@/lib/evidenceRequests";
import { onePagePdf } from "./pdfFixture";

/* Phase 4c follow-up 3 (WS4): a Company Admin adds an External Auditor to an existing open evidence request as a co-requester, and removes one
   an admin added, through `handle` against the in-memory stand-ins. Only a company admin (not an owner, analyst, employee or the auditor);
   only an active External Auditor of the company with a live engagement, and only when everything the request names is inside that scope;
   never the requester or someone already on it; one who withdrew is added again (reactivated). The due date never changes. The auditor is
   told in the app and by email (title, due date, link only), the assignee and the requester in the app. Removal takes the request out of the
   auditor's sight at once. Every change audited with the co-requesters before and after. Also: only a company admin (not an owner) cancels
   an auditor's engagement-level request once its engagement has ended. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let clock = 1_800_000_000_000; // 2027-01-15T08:00:00Z
let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let mail: MailMessage[];
let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); mail = [];
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws;
  ACME = dir.addCompany("northwind", "Northwind Payments"); dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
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
type Co = { name: string; note: string; due: string; userId?: string; withdrawn: { reason: string } | null; added: { by: string; at: string } | null; removed: { by: string; reason: string } | null };
type ER = { id: string; title: string; status: string; requester: string; due: string; dueAt: number; coRequesters: Co[]; submissions: { files: { id: string }[] }[];
  events: { status: string; note?: string }[]; you: { requester: boolean; coRequester: boolean } };
type ErList = { requests: ER[]; assignees?: { id: string; name: string }[]; auditors?: { id: string; name: string }[] };
const listOf = async (u: Who) => body<ErList>(await call("GET", "ws/data/evidence-requests", {}, u.cookie));
const one = (u: Who, id: string) => call("GET", `ws/evidence-requests/${id}`, {}, u.cookie);
const upload = (u: Who, id: string, name: string, bytes: Uint8Array) => call("POST", `ws/evidence-requests/${id}/files`, { name }, u.cookie, bytes);
const submit = (u: Who, id: string) => call("POST", `ws/evidence-requests/${id}/submit`, { note: "" }, u.cookie);
const add = (by: Who, id: string, who: Who | string, note = "") => call("POST", `ws/evidence-requests/${id}/co-requesters`, { auditorId: typeof who === "string" ? who : who.id, note }, by.cookie);
const remove = (by: Who, id: string, who: Who, reason = "Added to the wrong request by mistake") => call("POST", `ws/evidence-requests/${id}/co-requesters/${who.id}/remove`, { reason }, by.cookie);
const INS = "Upload the signed Q4 access review record and the reviewer list.";
const MO_INS = "Please include the reviewer sign-off page for the sampled quarter.";
const ADMIN_NOTE = "Morgan samples this control for the surveillance audit.";
const stored = (id: string) => [...ws.rows.values()].find((r) => r.kind === "evidence-request" && r.id === id)!.data as { notified: { reminder: number | null; overdue: number | null }; dueAt: number; coRequesters?: unknown[] };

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
const ask = (by: Who, to: Who, target: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  call("POST", "ws/evidence-requests", { ...target, assigneeId: to.id, due: due(12), instructions: INS, ...extra }, by.cookie);
async function refOf(u: Who, name: string) { return (await listOf(u)).assignees!.find((p) => p.name === name)!.id; }
const auditorAsks = async (u: Who, to: string, target: Record<string, unknown>) =>
  call("POST", "ws/evidence-requests", { ...target, assigneeId: await refOf(u, to), due: due(10), instructions: MO_INS }, u.cookie);
const idOf = (r: Res) => body<{ id: string }>(r).id;

describe("a company admin adds an External Auditor to an open request (follow-up 3)", () => {
  it("adds them as a co-requester: stored with the admin's note, the due date unchanged; the auditor, assignee and requester told; audited", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const er = idOf(await ask(t.owen, t.priya, { controlId: c })); // an owner's request: the requester is told too
    const before = stored(er); const dueAt = before.dueAt; const notified = { ...before.notified };
    const n0 = store.notices.length; const m0 = mail.length;
    const r = await add(t.jordan, er, t.mo, ADMIN_NOTE);
    expect(r.status).toBe(200); expect(body(r)).toMatchObject({ added: "Morgan Blake", due: due(12) });
    const x = body<ER>(await one(t.jordan, er));
    expect(x.coRequesters).toEqual([expect.objectContaining({ name: "Morgan Blake", userId: t.mo.id, note: ADMIN_NOTE, due: due(12), withdrawn: null, removed: null, added: expect.objectContaining({ by: "Jordan Avery" }) })]);
    // the due date does not change (nor its deadline or reminder stamps)
    expect(x.due).toBe(due(12)); expect(stored(er).dueAt).toBe(dueAt); expect(stored(er).notified).toEqual(notified);
    expect(x.events.at(-1)).toMatchObject({ status: "Added", note: `Morgan Blake added as a co-requester; due ${due(12)} unchanged` });
    // told: the auditor (their page under Evidence), the assignee and the original requester, in the app
    const fresh = store.notices.slice(n0);
    expect(fresh.find((n) => n.userId === t.mo.id)).toMatchObject({ link: `/ws/evidence/${er}` });
    expect(fresh.find((n) => n.userId === t.mo.id)!.text).toBe(`Jordan Avery added you to the evidence request ${er} for ${x.title}, due ${due(12)}.`);
    expect(fresh.find((n) => n.userId === t.priya.id)).toMatchObject({ link: `/ws/work/${er}` });
    expect(fresh.find((n) => n.userId === t.priya.id)!.text).toMatch(/added Morgan Blake \(external auditor\) as a co-requester/);
    expect(fresh.find((n) => n.userId === t.owen.id)!.text).toMatch(new RegExp(`added Morgan Blake \\(external auditor\\) as a co-requester of your request ${er}`));
    expect(fresh.filter((n) => n.userId === t.jordan.id)).toEqual([]);
    // and the auditor by email: the title, the due date and the link only (never the admin's note)
    const m = mail.slice(m0); expect(m).toHaveLength(1); expect(m[0].to).toBe("morgan@auditfirm.example");
    expect(m[0].subject).toBe(`Added to an evidence request: ${x.title}`);
    expect(m[0].text).toContain(`${ORIGIN}/ws/evidence/${er}`); expect(m[0].text).toContain(due(12)); expect(m[0].text).not.toContain(ADMIN_NOTE);
    // audited: the admin is the actor; the co-requesters by user id before and after; no due date change
    const e = logged("evidence.request.coRequester.added").at(-1)!;
    expect(e).toMatchObject({ actorId: t.jordan.id, tenantId: ACME, recordKind: "evidence-request", recordId: er, changes: { coRequesterIds: { from: [], to: [t.mo.id] } } });
    expect(e.changes).not.toHaveProperty("due"); expect(e.target).toMatch(/added as a co-requester by Jordan Avery \(company admin\)/); expect(e.target).not.toContain(ADMIN_NOTE);
    expect(typeof e.at).toBe("number");
  });

  it("the added auditor then finds the request, its submissions, files and Activity (no member ids); never reviews or cancels it", async () => {
    const t = await team(); const c = await control(t, t.casey); await engagement(t, [c]);
    const er = idOf(await ask(t.jordan, t.priya, { controlId: c }));
    expect((await one(t.mo, er)).status).toBe(404); expect((await listOf(t.mo)).requests).toEqual([]);
    expect((await add(t.jordan, er, t.mo)).status).toBe(200);
    const l = await listOf(t.mo); expect(l.requests.map((y) => y.id)).toEqual([er]); expect(JSON.stringify(l.requests)).not.toMatch(UUID);
    const seen = body<ER>(await one(t.mo, er)); expect(seen.you).toMatchObject({ coRequester: true, requester: false });
    expect(seen.coRequesters[0]).toMatchObject({ name: "Morgan Blake", added: { by: "Jordan Avery" } }); expect(seen.coRequesters[0].userId).toBeUndefined();
    const f = idOf(await upload(t.priya, er, "review.pdf", pdf(1)));
    const ev = body<{ evidenceId: string }>(await submit(t.priya, er)).evidenceId;
    // BP-013: answered and under the company's review; the file only once a reviewer accepts it
    expect(noticesOf(t.mo).at(-1)!.text).toMatch(/answered the request/); expect(body<ER>(await one(t.mo, er)).submissions).toEqual([]);
    expect((await call("GET", `files/evidence-request/${er}/${f}/download`, {}, t.mo.cookie)).status).toBe(404);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }, t.jordan.cookie)).status).toBe(200);
    expect(body<ER>(await one(t.mo, er)).submissions[0].files.map((y) => y.id)).toEqual([f]);
    expect((await call("GET", `files/evidence-request/${er}/${f}/download`, {}, t.mo.cookie)).status).toBe(200);
    const act = await call("GET", `ws/activity/evidence-request/${er}`, {}, t.mo.cookie);
    expect(act.status).toBe(200); expect(JSON.stringify(body(act))).toContain("Co-requesters"); expect(JSON.stringify(body(act))).toContain("Request co-requester added");
    for (const u of [t.mo, t.jordan, t.priya, t.casey]) expect(JSON.stringify(body(act))).not.toContain(u.id); // names, never member ids
    for (const what of ["reassign", "cancel"]) expect((await call("POST", `ws/evidence-requests/${er}/${what}`, { assigneeId: await refOf(t.mo, "Sam Lee"), reason: "Not needed for the audit" }, t.mo.cookie)).status).toBe(403);
  });

  it("only a company admin: owners, analysts, employees and the auditor are refused (403), and nothing changes", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const er = idOf(await ask(t.jordan, t.priya, { controlId: c }));
    for (const u of [t.owen, t.ana, t.priya, t.mo]) {
      const r = await add(u, er, t.mo);
      expect(r.status, u.email).toBe(403); expect(err(r)).toBe(erCoAdminBlock("owner"));
    }
    // another company admin may (not only the requester)
    expect((await add(t.casey, er, t.mo)).status).toBe(200);
    for (const u of [t.owen, t.ana, t.priya, t.mo]) expect((await remove(u, er, t.mo)).status, u.email).toBe(403);
    expect(logged("evidence.request.coRequester.added")).toHaveLength(1); expect(logged("evidence.request.coRequester.removed")).toHaveLength(0);
  });

  it("refuses a member who is not an External Auditor, an auditor with no live engagement, an unknown person, and anything outside the auditor's scope", async () => {
    const t = await team(); const c = await control(t); const hidden = await control(t); const eng = await engagement(t, [c]);
    const other = await engagement(t, [], t.rio, "SOC 2 readiness");
    const er = idOf(await ask(t.jordan, t.priya, { controlId: c }));
    // not an auditor
    for (const [u, name] of [[t.sam, "Sam Lee"], [t.casey, "Casey Morgan"], [t.owen, "Owen Hart"]] as const) {
      const r = await add(t.jordan, er, u); expect(r.status).toBe(400); expect(err(r)).toBe(`${name} is not an external auditor: only an external auditor can be added as a co-requester.`);
    }
    // unknown or another company's person
    expect(err(await add(t.jordan, er, "00000000-0000-4000-8000-000000000000"))).toBe("Choose an external auditor of your company.");
    expect((await add(t.jordan, er, "")).status).toBe(400);
    // no live engagement: Rio's ends
    expect((await call("POST", `ws/audits/${other}/auditor-access/end`, {}, t.jordan.cookie)).status).toBe(200);
    const none = await add(t.jordan, er, t.rio); expect(none.status).toBe(400); expect(err(none)).toBe("Rio Tanaka has no live engagement. Grant them auditor access to an engagement first.");
    // a control not shared with Morgan's engagement
    const er2 = idOf(await ask(t.jordan, t.priya, { controlId: hidden }));
    const out = await add(t.jordan, er2, t.mo); expect(out.status).toBe(400);
    expect(err(out)).toBe(`control ${hidden} is outside Morgan Blake's live engagement scope. Share it with their engagement first.`);
    // every target it names: the control is in scope, the SOC 2 requirement is not
    const er3 = idOf(await call("POST", "ws/evidence-requests", { controlId: c, fw: "soc2", ref: "CC6.1", assigneeId: t.sam.id, due: due(10), instructions: INS }, t.jordan.cookie));
    const both = await add(t.jordan, er3, t.mo); expect(both.status).toBe(400); expect(err(both)).toBe("requirement CC6.1 (soc2) is outside Morgan Blake's live engagement scope. Share it with their engagement first.");
    // an engagement-level request for another engagement
    const er5 = idOf(await ask(t.jordan, t.priya, { engagementId: eng, title: "Q3 board minutes" }));
    expect((await add(t.jordan, er5, t.mo)).status).toBe(200); // their own engagement: inside
    const rioEng = await engagement(t, [], t.rio, "PCI DSS readiness");
    const er6 = idOf(await ask(t.jordan, t.priya, { engagementId: rioEng, title: "Firewall review minutes" }));
    const eOut = await add(t.jordan, er6, t.mo); expect(eOut.status).toBe(400); expect(err(eOut)).toBe(`engagement ${rioEng} is outside Morgan Blake's live engagement scope. Share it with their engagement first.`);
    for (const id of [er, er2, er3, er6]) expect(body<ER>(await one(t.jordan, id)).coRequesters).toEqual([]);
    expect(logged("evidence.request.coRequester.added")).toHaveLength(1);
  });

  it("refuses the requester and someone already on it, by name; a closed, cancelled or accepted request is refused", async () => {
    const t = await team(); const c1 = await control(t, t.casey); const c2 = await control(t); const c3 = await control(t); const c4 = await control(t, t.casey);
    await engagement(t, [c1, c2, c3, c4]);
    // the auditor made it
    const mine = idOf(await auditorAsks(t.mo, "Priya Nair", { controlId: c1 }));
    const r1 = await add(t.jordan, mine, t.mo); expect(r1.status).toBe(400); expect(err(r1)).toBe("Morgan Blake made this request.");
    // already a co-requester (joined by themselves, or added)
    const joined = idOf(await ask(t.jordan, t.priya, { controlId: c2 }));
    expect((await auditorAsks(t.mo, "Priya Nair", { controlId: c2 })).status).toBe(200);
    const r2 = await add(t.jordan, joined, t.mo); expect(r2.status).toBe(400); expect(err(r2)).toBe("Morgan Blake is already a co-requester of this request.");
    expect((await add(t.jordan, mine, t.rio)).status).toBe(400); // Rio: no engagement at all
    // cancelled
    const cancelled = idOf(await ask(t.jordan, t.sam, { controlId: c3 }));
    expect((await call("POST", `ws/evidence-requests/${cancelled}/cancel`, { reason: "The sample was already provided" }, t.jordan.cookie)).status).toBe(200);
    const r3 = await add(t.jordan, cancelled, t.mo); expect(r3.status).toBe(403); expect(err(r3)).toBe("This request is already cancelled.");
    // accepted (closed)
    const acc = idOf(await ask(t.owen, t.sam, { controlId: c4 }));
    await upload(t.sam, acc, "review.pdf", pdf(2)); const ev = body<{ evidenceId: string }>(await submit(t.sam, acc)).evidenceId;
    expect((await add(t.jordan, acc, t.mo)).status).toBe(200); // Submitted: still open
    expect((await remove(t.jordan, acc, t.mo)).status).toBe(200);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted", unscannedAck: true }, t.owen.cookie)).status).toBe(200);
    expect(body<ER>(await one(t.jordan, acc)).status).toBe("Accepted");
    const r4 = await add(t.jordan, acc, t.mo); expect(r4.status).toBe(403); expect(err(r4)).toBe("This request is already accepted.");
    expect(logged("evidence.request.coRequester.added")).toHaveLength(1);
  });

  it("an auditor who withdrew is added again: the entry reactivated, audited; so is one who was removed", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const er = idOf(await ask(t.jordan, t.priya, { controlId: c }));
    expect((await auditorAsks(t.mo, "Priya Nair", { controlId: c })).status).toBe(200);
    expect((await call("POST", `ws/evidence-requests/${er}/withdraw`, { reason: "Covered by another sample already" }, t.mo.cookie)).status).toBe(200);
    expect((await one(t.mo, er)).status).toBe(404);
    const r = await add(t.jordan, er, t.mo, ADMIN_NOTE); expect(r.status).toBe(200);
    const x = body<ER>(await one(t.jordan, er));
    expect(x.coRequesters).toHaveLength(1); // the same entry, active again
    expect(x.coRequesters[0]).toMatchObject({ userId: t.mo.id, withdrawn: null, removed: null, note: ADMIN_NOTE, added: { by: "Jordan Avery" } });
    expect(x.events.map((e) => e.status)).toEqual(["Open", "Joined", "Withdrawn", "Added"]); // what happened before stays in the timeline
    const e = logged("evidence.request.coRequester.added").at(-1)!;
    expect(e.target).toMatch(/added again \(withdrew earlier\)/); expect(e.changes).toMatchObject({ coRequesterIds: { from: [], to: [t.mo.id] } });
    expect((await one(t.mo, er)).status).toBe(200);
    // removed, then added again
    expect((await remove(t.jordan, er, t.mo)).status).toBe(200);
    expect((await add(t.casey, er, t.mo)).status).toBe(200);
    expect(logged("evidence.request.coRequester.added").at(-1)!.target).toMatch(/added again \(removed earlier\)/);
    expect(body<ER>(await one(t.jordan, er)).coRequesters).toHaveLength(1);
    expect((await one(t.mo, er)).status).toBe(200);
  });

  it("the list sends a company admin the eligible auditors (live engagement), by member id; nobody else receives it", async () => {
    const t = await team(); const c = await control(t);
    expect((await listOf(t.jordan)).auditors).toEqual([]);
    const other = await engagement(t, [c]);
    expect((await listOf(t.jordan)).auditors).toEqual([{ id: t.mo.id, name: "Morgan Blake" }]);
    await engagement(t, [], t.rio, "SOC 2 readiness");
    expect((await listOf(t.casey)).auditors!.map((a) => a.name)).toEqual(["Morgan Blake", "Rio Tanaka"]);
    expect((await call("POST", `ws/audits/${other}/auditor-access/end`, {}, t.jordan.cookie)).status).toBe(200);
    expect((await listOf(t.jordan)).auditors!.map((a) => a.name)).toEqual(["Rio Tanaka"]);
    for (const u of [t.owen, t.priya, t.ana, t.mo]) expect((await listOf(u)).auditors).toBeUndefined();
  });
});

describe("a company admin removes an auditor an admin added", () => {
  it("removed with a reason: the auditor loses access at once (404) and is told; the due date stays; audited", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const er = idOf(await ask(t.owen, t.priya, { controlId: c }, { due: due(12) }));
    expect((await add(t.jordan, er, t.mo)).status).toBe(200);
    const f = idOf(await upload(t.priya, er, "review.pdf", pdf(1))); await submit(t.priya, er);
    expect((await call("GET", `files/evidence-request/${er}/${f}/download`, {}, t.mo.cookie)).status).toBe(404); // BP-013: under review
    // a reason of at least 10 characters
    expect((await remove(t.jordan, er, t.mo, "mistake")).status).toBe(400);
    const n0 = store.notices.length;
    const r = await remove(t.casey, er, t.mo); // any company admin, not only the one who added
    expect(r.status).toBe(200); expect(body(r)).toEqual({ removed: "Morgan Blake" });
    // no access any more: the request, its list, its files and its Activity
    expect((await one(t.mo, er)).status).toBe(404); expect((await listOf(t.mo)).requests).toEqual([]);
    expect((await call("GET", `files/evidence-request/${er}/${f}/download`, {}, t.mo.cookie)).status).toBe(404);
    expect((await call("GET", `ws/activity/evidence-request/${er}`, {}, t.mo.cookie)).status).toBe(404);
    // the entry stays for the record, marked; the due date stays
    const x = body<ER>(await one(t.jordan, er));
    expect(x.coRequesters[0]).toMatchObject({ name: "Morgan Blake", removed: { by: "Casey Morgan", reason: "Added to the wrong request by mistake" } });
    expect(x.due).toBe(due(12)); expect(x.events.at(-1)).toMatchObject({ status: "Removed" });
    // told: the auditor without a link (they cannot open it now); the assignee and the requester
    const fresh = store.notices.slice(n0);
    const toMo = fresh.find((n) => n.userId === t.mo.id)!; expect(toMo.text).toBe(`Casey Morgan removed you from the evidence request ${er} for ${x.title}. You no longer see it.`); expect(toMo.link ?? null).toBeNull();
    expect(fresh.find((n) => n.userId === t.priya.id)!.text).toMatch(/removed Morgan Blake/); expect(fresh.find((n) => n.userId === t.owen.id)!.text).toMatch(/removed Morgan Blake/);
    // audited: the admin, the co-requesters before and after, the reason
    const e = logged("evidence.request.coRequester.removed").at(-1)!;
    expect(e).toMatchObject({ actorId: t.casey.id, tenantId: ACME, recordKind: "evidence-request", recordId: er, changes: { coRequesterIds: { from: [t.mo.id], to: [] } } });
    expect(e.target).toMatch(/reason: Added to the wrong request by mistake/); expect(e.changes).not.toHaveProperty("due");
    // gone already: not found
    expect((await remove(t.jordan, er, t.mo)).status).toBe(404);
  });

  it("one who joined by themselves is theirs to withdraw: a company admin cannot remove them; an unknown co-requester is not found", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const er = idOf(await ask(t.jordan, t.priya, { controlId: c }));
    expect((await auditorAsks(t.mo, "Priya Nair", { controlId: c })).status).toBe(200);
    const r = await remove(t.jordan, er, t.mo); expect(r.status).toBe(403); expect(err(r)).toBe("Morgan Blake joined this request themselves: only they can withdraw from it.");
    expect((await remove(t.jordan, er, t.rio)).status).toBe(404);
    expect((await one(t.mo, er)).status).toBe(200);
  });
});

describe("the join refusal and the cancel of an ended engagement's request", () => {
  it("the refusal of a hidden duplicate now points to an action that exists: a company admin then adds the auditor", async () => {
    const t = await team(); const c = await control(t); await engagement(t, [c]);
    const soc = idOf(await call("POST", "ws/evidence-requests", { controlId: c, fw: "soc2", ref: "CC6.1", assigneeId: t.sam.id, due: due(10), instructions: INS }, t.jordan.cookie));
    const r = await auditorAsks(t.mo, "Sam Lee", { controlId: c });
    expect(r.status).toBe(400); expect(err(r)).toBe(ER_JOIN_HIDDEN); expect(ER_JOIN_HIDDEN).toMatch(/Ask a company admin to add you to it\.$/);
    // the admin can add them only when the requirement is in their scope too (here it is not): refused, with the reason
    expect(err(await add(t.jordan, soc, t.mo))).toMatch(/requirement CC6.1 \(soc2\) is outside/);
    // on a request inside their scope the admin adds them
    const er = idOf(await ask(t.jordan, t.priya, { controlId: c }));
    expect((await add(t.jordan, er, t.mo)).status).toBe(200); expect((await one(t.mo, er)).status).toBe(200);
  });

  it("only a company admin (not an owner) cancels an auditor's request whose engagement has ended", async () => {
    const t = await team(); const eng = await engagement(t, []);
    const er = idOf(await auditorAsks(t.mo, "Priya Nair", { engagementId: eng, title: "Q3 board minutes" }));
    expect((await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.owen.cookie)).status).toBe(403); // live: the requester's
    expect((await call("POST", `ws/audits/${eng}/auditor-access/end`, {}, t.jordan.cookie)).status).toBe(200);
    const owner = await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.owen.cookie);
    expect(owner.status).toBe(403); expect(err(owner)).toBe("Only the requester or a company admin can cancel this request.");
    expect((await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.ana.cookie)).status).toBe(404); // an analyst does not see it
    expect((await call("POST", `ws/evidence-requests/${er}/cancel`, { reason: "The engagement has ended now" }, t.jordan.cookie)).status).toBe(200);
    expect(logged("evidence.request.cancelled").at(-1)).toMatchObject({ actorId: t.jordan.id, recordId: er });
  });
});

describe("the shared rules", () => {
  it("erCoAdminBlock, erCoAddBlock, erCoRemoveBlock, erOutsideScope (agrees with erInScopeOf), erCoRequesters", () => {
    expect(erCoAdminBlock("admin")).toBeNull(); expect(erCoAdminBlock("admin2")).toBeNull();
    for (const r of ["owner", "owner2", "analyst", "employee", "auditor", "vendor", ""]) expect(erCoAdminBlock(r)).not.toBeNull();
    const ok = { status: "Open" as const, name: "Morgan Blake", auditor: true, requester: false, onIt: false, live: true, outside: [] };
    expect(erCoAddBlock(ok)).toBeNull();
    for (const s of ["Open", "Submitted", "Rejected", "Overdue"] as const) expect(erCoAddBlock({ ...ok, status: s })).toBeNull();
    for (const s of ["Accepted", "Cancelled"] as const) expect(erCoAddBlock({ ...ok, status: s })).toBe(`This request is already ${s.toLowerCase()}.`);
    expect(erCoAddBlock({ ...ok, auditor: false })).toMatch(/not an external auditor/); expect(erCoAddBlock({ ...ok, requester: true })).toMatch(/made this request/);
    expect(erCoAddBlock({ ...ok, onIt: true })).toMatch(/already a co-requester/); expect(erCoAddBlock({ ...ok, live: false })).toMatch(/no live engagement/);
    expect(erCoAddBlock({ ...ok, outside: ["control C-2", "requirement CC6.1 (soc2)"] })).toBe("control C-2 and requirement CC6.1 (soc2) are outside Morgan Blake's live engagement scope. Share it with their engagement first.");
    expect(erCoRemoveBlock({ name: "Morgan Blake", added: { by: "Jordan Avery" } })).toBeNull(); expect(erCoRemoveBlock({ name: "Morgan Blake" })).toMatch(/withdraw/);
    const s = { controls: new Set(["C-1"]), frameworks: new Set(["iso27001"]), engagements: new Set(["AUD-01"]) };
    const cases = [{ controlId: "C-1" }, { controlId: "C-2" }, { controlId: "C-1", fw: "iso27001", ref: "A.5.15" }, { controlId: "C-1", fw: "soc2", ref: "CC6.1" }, { fw: "soc2", ref: "CC6.1" },
      { engagementId: "AUD-01" }, { engagementId: "AUD-02" }, { engagementId: "AUD-01", controlId: "C-1" }, {}];
    for (const x of cases) expect(erOutsideScope(s, x).length === 0, JSON.stringify(x)).toBe(erInScopeOf(s, x));
    expect(erOutsideScope(s, { controlId: "C-2", fw: "soc2", ref: "CC6.1" })).toEqual(["control C-2", "requirement CC6.1 (soc2)"]);
    expect(erCoRequesters({ coRequesters: [{ withdrawn: null, removed: null }, { withdrawn: { at: "", reason: "" } }, { removed: { at: "" } }] })).toHaveLength(1);
  });
});
