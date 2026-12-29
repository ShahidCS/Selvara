import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type WsTx } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { controlTestDue } from "@/server/controlJobs";
import { followTests } from "@/server/ws/assurance";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { auditorVersion, evidenceFilesBlock, keepAccepted, EVIDENCE_NO_FILE, EVIDENCE_NOT_SCANNED_ACK } from "@/lib/evidenceVersions";
import { onePagePdf } from "./pdfFixture";
import { acceptStored, giveFile, shareAsBefore } from "./evidenceFixtures";

/* BP-013 (an auditor sees accepted evidence only), BP-014 (control owners are told), BP-015 (a control is archived, restored by two people,
   and deleted only when nothing ever named it) and BP-016 (accepted evidence has a file) through `handle`, as /api runs them, against the
   in-memory stand-ins. Synthetic people, companies and files only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie = "", raw?: Uint8Array, query?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`), raw, headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/130" } };
  return handle(d, r);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(secret, clock) });
  return { id, name: person, role, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
type Who = Awaited<ReturnType<typeof member>>;
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string } | undefined)?.error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const told = (u: Who) => store.notices.filter((n) => n.userId === u.id).map((n) => n.text);
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
const ok = async (r: Promise<Res>) => { const x = await r; expect(x.status, err(x)).toBeLessThan(300); return x; };
const refused = async (r: Promise<Res>, status: number, text: string | RegExp) => { const x = await r; expect(err(x)).toMatch(text); expect(x.status).toBe(status); };
const post = (u: Who, path: string, b: Record<string, unknown> = {}) => call("POST", `ws/${path}`, b, u.cookie);
const get = async <T,>(u: Who, path: string) => body<T>(await ok(call("GET", `ws/${path}`, {}, u.cookie)));
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart"); const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  await ok(post(jordan, "controls/adopt", { ids: ["GOV-1", "GOV-2", "IAM-1"], ownerId: owen.id }));
  return { jordan, casey, owen, mo };
}
const evidence = async (u: Who, name: string, controls: string[] = []) => body<{ id: string }>(await ok(post(u, "evidence", { name, type: "Report", controls }))).id;
const upload = async (u: Who, id: string, name: string) => body<{ id: string }>(await ok(call("POST", `ws/evidence/${id}/files`, { name }, u.cookie, onePagePdf(name)))).id;
const accept = (u: Who, id: string, b: Record<string, unknown> = {}) => post(u, `evidence/${id}/review`, { decision: "Accepted", ...b });
async function engagement(jordan: Who, mo: Who) {
  const aud = body<{ id: string }>(await ok(post(jordan, "audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }))).id;
  await ok(post(jordan, `audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) })); return aud;
}
type Ev = { id: string; name: string; ver: number; review: { status: string }; attachments: { id: string }[]; reviewer?: unknown };

describe("BP-013: an auditor sees accepted evidence only", () => {
  it("management cannot share evidence that is not accepted", async () => {
    const { jordan, casey, mo } = await team(); const aud = await engagement(jordan, mo); const ev = await evidence(jordan, "Board minutes"); await upload(jordan, ev, "minutes.pdf");
    const share = () => post(jordan, `audits/${aud}/shared`, { kind: "evidence", id: ev, on: true });
    await refused(share(), 403, `Evidence ${ev} is not accepted yet. It can be shared with an auditor once a reviewer accepts it.`);
    await ok(post(casey, `evidence/${ev}/review`, { decision: "Rejected", note: "The wrong quarter was uploaded" })); await refused(share(), 403, /not accepted yet/);
    await ok(accept(casey, ev, { unscannedAck: true })); await ok(share());
  });
  it("while a newer version waits for review, every route keeps to the last accepted one", async () => {
    const { jordan, casey, mo } = await team(); const aud = await engagement(jordan, mo);
    const ev = await evidence(jordan, "Access review Q3"); const f1 = await upload(jordan, ev, "q3.pdf");
    await ok(accept(casey, ev, { unscannedAck: true })); await ok(post(jordan, `audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }));
    // renamed, a file added, the accepted file removed, a reviewer named
    await ok(call("PATCH", `ws/evidence/${ev}`, { name: "Access review Q4 draft", type: "Report", note: "Not final" }, jordan.cookie));
    const f2 = await upload(jordan, ev, "q4-draft.pdf"); await ok(post(jordan, `evidence/${ev}/files/${f1}/remove`, { note: "Replaced by the Q4 export" }));
    await ok(post(jordan, `evidence/${ev}/reviewer`, { reviewerId: casey.id }));
    const own = (await get<{ evidence: Ev[] }>(jordan, "data/evidence")).evidence[0]; expect(own).toMatchObject({ name: "Access review Q4 draft", ver: 2, review: { status: "Pending review" } });
    const seen = (await get<{ evidence: Ev[] }>(mo, "data/evidence")).evidence;
    expect(seen).toHaveLength(1); expect(seen[0]).toMatchObject({ name: "Access review Q3", ver: 1, review: { status: "Accepted" } }); expect(seen[0].attachments.map((x) => x.id)).toEqual([f1]);
    const page = await call("GET", "ws/query/evidence", {}, mo.cookie); const act = await call("GET", `ws/activity/evidence/${ev}`, {}, mo.cookie);
    const file = await call("POST", "ws/exports/evidence", {}, mo.cookie); expect([page.status, act.status, file.status]).toEqual([200, 200, 200]);
    const all = [JSON.stringify(seen), JSON.stringify(body<{ rows: unknown[] }>(page).rows), JSON.stringify(act.body), new TextDecoder().decode(file.bytes!)];
    for (const x of all) for (const hidden of ["Q4", "q4-draft", f2, "Pending review", "Not final"]) expect(x).not.toContain(hidden);
    expect(all[1]).toContain("Access review Q3"); expect(all[3]).toContain("Access review Q3");
    // a search for the draft's name finds nothing, and a filter for what waits is empty
    expect(body<{ rows: unknown[]; tabs: Record<string, number> }>(page).tabs["Pending review"]).toBe(0);
    const dl = (f: string) => call("GET", `files/evidence/${ev}/${f}/download`, {}, mo.cookie); expect([(await dl(f1)).status, (await dl(f2)).status]).toEqual([200, 404]);
    // accepted: the newer version replaces it
    await ok(accept(casey, ev, { unscannedAck: true })); expect((await get<{ evidence: Ev[] }>(mo, "data/evidence")).evidence[0]).toMatchObject({ name: "Access review Q4 draft", ver: 2 });
    expect([(await dl(f1)).status, (await dl(f2)).status]).toEqual([404, 200]);
  });
  it("evidence shared before this rule, still unreviewed, stays shared but is not shown until it is accepted", async () => {
    const { jordan, casey, mo } = await team(); const aud = await engagement(jordan, mo); const ev = await evidence(jordan, "Board minutes"); const f = await upload(jordan, ev, "minutes.pdf"); shareAsBefore(ws, aud, ev);
    const shared = async (u: Who) => (await get<{ audits: { shared: { evidence: string[] } }[] }>(u, "data/audits")).audits[0].shared.evidence;
    expect([await shared(jordan), await shared(mo)]).toEqual([[ev], []]); expect((await get<{ evidence: Ev[] }>(mo, "data/evidence")).evidence).toEqual([]);
    expect((await call("GET", `files/evidence/${ev}/${f}/download`, {}, mo.cookie)).status).toBe(404); expect((await call("GET", `ws/activity/evidence/${ev}`, {}, mo.cookie)).status).toBe(404);
    await ok(accept(casey, ev, { unscannedAck: true })); expect(await shared(mo)).toEqual([ev]); expect((await get<{ evidence: Ev[] }>(mo, "data/evidence")).evidence).toHaveLength(1);
  });
  it("evidence shared and frozen before anyone accepted it can still get its file and be accepted; once a version was accepted it is locked", async () => {
    const { jordan, casey, mo } = await team(); const aud = await engagement(jordan, mo); const ev = await evidence(jordan, "Board minutes"); shareAsBefore(ws, aud, ev);
    const done = await evidence(jordan, "Access review"); giveFile(ws, done); await ok(accept(casey, done)); await ok(post(jordan, `audits/${aud}/shared`, { kind: "evidence", id: done, on: true }));
    await ok(post(jordan, `evidence/${done}/versions`, { note: "Q4 export" })); await ok(post(jordan, `audits/${aud}/populations/freeze`)); const lock = /is locked: populations are frozen/;
    await refused(accept(casey, done), 409, lock); await refused(post(jordan, `evidence/${done}/versions`, { note: "Again" }), 409, lock); // the auditor sees its accepted version
    await refused(accept(casey, ev, { unscannedAck: true }), 403, EVIDENCE_NO_FILE);
    const wrong = await upload(jordan, ev, "draft.pdf"); await upload(jordan, ev, "minutes.pdf"); await ok(post(jordan, `evidence/${ev}/files/${wrong}/remove`, { note: "The wrong file was added" })); await ok(post(jordan, `evidence/${ev}/versions`, { note: "Signed copy" }));
    const mark = `; allowed while the populations of ${aud} ISO 27001 surveillance are frozen, as no version of it was accepted before`;
    for (const x of ["evidence.attachment.added", "evidence.attachment.removed", "evidence.version.created"]) expect(log(x).at(-1)!.target.endsWith(mark), x).toBe(true);
    await refused(call("PATCH", `ws/evidence/${ev}`, { name: "Other", type: "PDF" }, jordan.cookie), 409, lock); await refused(post(jordan, `evidence/${ev}/delete-requests`, { reason: "It is no longer needed here" }), 409, lock);
    await ok(accept(casey, ev, { unscannedAck: true })); expect((await get<{ evidence: Ev[] }>(mo, "data/evidence")).evidence.map((x) => [x.name, x.ver]).sort()).toEqual([["Access review", 1], ["Board minutes", 3]]);
    await refused(upload(jordan, ev, "late.pdf").then(() => ({ status: 200, body: {} }), () => post(jordan, `evidence/${ev}/versions`, { note: "Again" })), 409, lock);
  });
  it("evidence of a request that is closed, left without a file while frozen and never kept as accepted, can get its file again; one still open cannot", async () => {
    const { jordan, casey, mo } = await team(); const aud = await engagement(jordan, mo); const ev = await evidence(jordan, "Board minutes"); shareAsBefore(ws, aud, ev);
    const sys = { id: "", name: "System", role: "system", tenantId: ACME, ip: "" };
    const request = (status: string) => d.ws.tx(sys, clock, async (t) => {
      const e = (await t.get<Record<string, unknown>>("evidence", ev))!; await t.update("evidence", ev, { ...e.data, requestIds: ["ER-90"] }, e.version);
      const x = await t.get<Record<string, unknown>>("evidence-request", "ER-90"); const next = { id: "ER-90", status, evidenceIds: [ev] }; if (x) await t.update("evidence-request", "ER-90", next, x.version); else await t.insert("evidence-request", "ER-90", next);
    });
    await ok(post(jordan, `audits/${aud}/populations/freeze`)); const add = () => post(jordan, `evidence/${ev}/versions`, { note: "Signed copy" });
    for (const s of ["Open", "Overdue", "Rejected", "Submitted"]) { await request(s); await refused(add(), 409, /is locked: populations are frozen/); }
    await request("Accepted"); await ok(add()); await upload(jordan, ev, "minutes.pdf"); await ok(accept(casey, ev, { unscannedAck: true }));
  });
  it("nothing tells the auditor that a newer version waits: not the record's stamps, a test's note or the history", async () => {
    const { jordan, casey, owen, mo } = await team(); const aud = await engagement(jordan, mo); const ev = await evidence(jordan, "Access review", ["GOV-1", "GOV-2"]); giveFile(ws, ev);
    await ok(post(jordan, `evidence/${ev}/reviewer`, { reviewerId: casey.id })); await ok(accept(casey, ev));
    for (const c of ["GOV-1", "GOV-2"]) await ok(post(jordan, `audits/${aud}/shared`, { kind: "controls", id: c, on: true })); await ok(post(jordan, `audits/${aud}/shared`, { kind: "evidence", id: ev, on: true }));
    const test = body<{ id: string }>(await ok(post(jordan, "tests", { name: "Minutes check", control: "GOV-1" }))).id;
    await ok(post(jordan, `tests/${test}/result`, { result: "Pass", note: "Read the signed minutes", evidenceId: ev, population: 4, sample: 2 }));
    if ((await get<{ tests: { pending?: unknown }[] }>(jordan, "data/controls")).tests[0].pending) await ok(post(casey, `tests/${test}/signoff`, { decision: "confirm", note: "Checked the sample" }));
    await ok(post(owen, "controls/GOV-2/status", { status: "Pass", reason: "The board approved the policy" }));
    const row = async () => (await get<{ evidence: Record<string, unknown>[] }>(mo, "data/evidence")).evidence[0]; const before = await row();
    clock += 5 * 60_000; await ok(post(jordan, `evidence/${ev}/versions`, { note: "Q4 export" }));
    expect(await row()).toEqual(before); // the same answer, its stamps and its version included
    const page = body<{ rows: Record<string, unknown>[] }>(await ok(call("GET", "ws/query/evidence", {}, mo.cookie))).rows[0]; expect([page._v, page._stamps]).toEqual([before._v, before._stamps]);
    const inside = await get<{ tests: { note: string }[] }>(jordan, "data/controls"); expect(inside.tests[0].note).toContain(`(${ev}) has a new version`);
    const seen = await get<{ tests: { result: string; note: string; evidenceId?: string }[] }>(mo, "data/controls"); expect(seen.tests[0]).toMatchObject({ result: "Needs data", note: "The evidence this Pass named no longer supports it. Test again." }); expect("evidenceId" in seen.tests[0]).toBe(false);
    const acts = await Promise.all([`test/${test}`, "control/GOV-1", "control/GOV-2"].map(async (x) => JSON.stringify(await get(mo, `activity/${x}`))));
    for (const x of [JSON.stringify(seen), ...acts]) for (const hidden of ["new version", "waits for review", "Q4 export"]) expect(x).not.toContain(hidden);
    expect(acts[0]).toContain("Pass → Needs data, the evidence it named no longer supports it"); expect(acts[2]).toContain("Pass → Needs evidence by System: no unexpired independent evidence supports it");
  });
  it("the reviewer is told when what an auditor asked for could not be shared; the auditor is not", async () => {
    const { jordan, casey, mo } = await team(); const aud = await engagement(jordan, mo);
    const er = body<{ id: string }>(await ok(post(casey, "evidence-requests", { engagementId: aud, title: "Board minutes", assigneeId: jordan.id, due: day(10), instructions: "Send the signed board minutes" }))).id;
    for (const r of ws.rows.values()) if (r.kind === "evidence-request" && r.id === er) Object.assign(r.data as object, { byAuditor: true, requester: mo.name, requesterId: mo.id });
    await ok(call("POST", `ws/evidence-requests/${er}/files`, { name: "minutes.pdf" }, jordan.cookie, onePagePdf("minutes"))); const ev = body<{ evidenceId: string }>(await ok(post(jordan, `evidence-requests/${er}/submit`))).evidenceId;
    for (const r of ws.rows.values()) if (r.kind === "audit") (r.data as { stage: string }).stage = "Complete";
    await ok(accept(casey, ev, { unscannedAck: true })); const text = `Evidence ${ev} for Board minutes, which the auditor Morgan Blake asked for, was accepted. It was not shared with ${aud}: the engagement is complete.`;
    expect([told(casey).includes(text), told(jordan).includes(text), told(mo).some((x) => x.includes("not shared"))]).toEqual([true, true, false]);
  });
  it("the projection: nothing without an accepted version; the kept one is not replaced by a second change; no reviewer of what waits", () => {
    const e = { id: "EV-1", name: "One", type: "PDF", updated: "2027-01-01", ver: 1, reviewer: { name: "Casey Morgan" }, attachments: [{ id: "a", name: "a.pdf" }], retained: [] as { id: string; name: string }[], history: [{ ver: 1, note: "First" }], review: { status: "Pending review" } as { status: string } };
    expect(auditorVersion(e)).toBeNull(); keepAccepted(e); expect(auditorVersion(e)).toBeNull();
    e.review = { status: "Accepted" }; keepAccepted(e); e.name = "Two"; e.review = { status: "Pending review" }; keepAccepted(e); e.name = "Three"; e.ver = 2; e.history.push({ ver: 2, note: "Second" });
    const v = auditorVersion(e)!; expect(v).toMatchObject({ name: "One", ver: 1, review: { status: "Accepted" }, history: [{ ver: 1, note: "First" }] }); expect("reviewer" in v).toBe(false); expect("accepted" in v).toBe(false);
  });
});

describe("BP-014: control owners are told", () => {
  const follow = (u: Who, ids: string[], results: Record<string, string>) => ws.tx({ id: u.id, name: u.name, role: u.role, tenantId: ACME, ip: "", ua: "" } as never, clock, async (t: WsTx) => {
    for (const [id, result] of Object.entries(results)) { const x = await t.get<{ result: string }>("test", id); await t.update("test", id, { ...x!.data, result }, x!.version); }
    await followTests(t, ids, dir.memberships.filter((m) => m.status === "Active").map((m) => ({ id: m.userId, name: "", role: m.role })));
  });
  it("one notice an owner for all that fail together, not again while they fail, never to the person who did it", async () => {
    const { jordan, casey, owen } = await team(); const ids = ["GOV-1", "GOV-2", "IAM-1"]; const tests: string[] = [];
    for (const c of ids) tests.push(body<{ id: string }>(await ok(post(jordan, "tests", { name: `Check of ${c}`, control: c }))).id);
    await ok(post(jordan, "controls/IAM-1/owner", { ownerId: casey.id }));
    const fails = (u: Who) => told(u).filter((x) => /now fails?/.test(x)); const all = (r: string) => Object.fromEntries(tests.map((x) => [x, r]));
    await follow(jordan, ids, all("Fail"));
    expect(fails(owen)).toEqual(["2 controls you own now fail: GOV-1, GOV-2. Open each one to see which test failed."]);
    expect(fails(casey)).toHaveLength(1); expect(fails(casey)[0]).toMatch(/^Control IAM-1 .*, which you own, now fails\./); expect(fails(jordan)).toEqual([]);
    await follow(jordan, ids, all("Fail")); expect([fails(owen).length, fails(casey).length]).toEqual([1, 1]); // still failing: not repeated
    await follow(jordan, ids, all("Pass")); await follow(casey, ids, all("Fail")); expect([fails(owen).length, fails(casey).length]).toEqual([2, 1]); // Casey ran it
  });
  it("BP-028: while the owner is suspended the company admins are told instead, once, and the owner again when they are back", async () => {
    const { jordan, casey, owen } = await team(); const ana = await member("ana@acme.example", "analyst", "Ana Silva"); const tests: string[] = [];
    for (const c of ["GOV-1", "GOV-2"]) tests.push(body<{ id: string }>(await ok(post(jordan, "tests", { name: `Check of ${c}`, control: c }))).id);
    const all = (r: string) => Object.fromEntries(tests.map((x) => [x, r])); const fails = (u: Who) => told(u).filter((x) => /now fails?[ ,.:]/.test(x));
    await ok(post(jordan, `members/${owen.id}/suspend`, { reason: "Unusual sign-ins are being checked" }));
    // through the route: a person records the Fail
    await ok(post(ana, `tests/${tests[0]}/result`, { result: "Fail", note: "The minutes are missing" }));
    const text = /^Control GOV-1 .* now fails, and its owner, Owen Hart, is not an active member now\./;
    expect(fails(owen)).toEqual([]); for (const u of [jordan, casey]) { expect(fails(u)).toHaveLength(1); expect(fails(u)[0]).toMatch(text); }
    expect(store.notices.find((n) => n.userId === casey.id && text.test(n.text))!.link).toBe("/ws/controls/GOV-1");
    await follow(jordan, ["GOV-1", "GOV-2"], all("Pass")); await follow(jordan, ["GOV-1", "GOV-2"], all("Fail"));
    expect(fails(casey).at(-1)).toBe("2 controls now fail, and their owner, Owen Hart, is not an active member now: GOV-1, GOV-2. Open each one to see which test failed."); expect(fails(jordan)).toHaveLength(1); // Jordan did it
    // the only admin left is told although they did it: nobody else would be
    const c = dir.memberships.find((m) => m.userId === casey.id)!; c.status = "Suspended"; await follow(jordan, ["GOV-1", "GOV-2"], all("Pass")); await follow(jordan, ["GOV-1", "GOV-2"], all("Fail"));
    expect([fails(jordan).length, fails(casey).length]).toEqual([2, 2]); c.status = "Active";
    dir.memberships.find((m) => m.userId === owen.id)!.status = "Active";
    await follow(jordan, ["GOV-1", "GOV-2"], all("Pass")); await follow(jordan, ["GOV-1", "GOV-2"], all("Fail")); expect([fails(owen).length, fails(casey).length]).toEqual([1, 2]);
  });
  it("the old and the new owner are told of a change, and a successor at offboarding; never the person who made it", async () => {
    const { jordan, casey, owen } = await team();
    await ok(post(jordan, "controls/GOV-1/owner", { ownerId: casey.id }));
    expect(told(casey).at(-1)).toMatch(/^Jordan Avery made you the owner of control GOV-1 /); expect(told(owen).at(-1)).toMatch(/^Jordan Avery made Casey Morgan the owner of control GOV-1 .* You no longer own it\.$/);
    const n = store.notices.length; await ok(post(casey, "controls/GOV-1/owner", { ownerId: owen.id })); expect(store.notices.slice(n).map((x) => x.userId)).toEqual([owen.id]); // Casey gave it away herself
  });
});

describe("BP-015: archive, restore and delete a control", () => {
  type Ctl = { controls: { id: string }[]; archivedControls: { id: string; archived: { by: string; reason: string } }[]; tests: { id: string }[]; archivedTests: { id: string }[] };
  const REASON = "Replaced by GOV-2 after the review";
  it("shows what it is linked to, needs a reason, and takes the control out of lists, coverage, exports and jobs; its record stays readable", async () => {
    const { jordan, owen, mo } = await team(); const aud = await engagement(jordan, mo); await ok(post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true }));
    const test = body<{ id: string }>(await ok(post(jordan, "tests", { name: "Board minutes check", control: "GOV-1" }))).id; const ev = await evidence(jordan, "Board minutes", ["GOV-1"]);
    await ok(post(jordan, "frameworks/iso27001/scope", { on: true })); await ok(post(jordan, "frameworks/iso27001/requirements/A.5.2/map", { control: "GOV-1" }));
    const i = await get<{ use: Record<string, string[]>; archiveBlock: null; deleteBlock: string }>(jordan, "controls/GOV-1/impact");
    expect(i.use).toMatchObject({ tests: [`${test} Board minutes check`], evidence: [`${ev} Board minutes`], audits: [`${aud} ISO 27001 surveillance`] }); expect(i.use.requirements.some((x) => x.endsWith("A.5.2"))).toBe(true);
    expect(i.archiveBlock).toBeNull(); expect(i.deleteBlock).toMatch(/came from the library/);
    await refused(post(jordan, "controls/GOV-1/archive", { reason: "short" }), 400, /at least 10 characters/); expect((await call("GET", "ws/controls/GOV-1/impact", {}, mo.cookie)).status).toBe(403);
    await ok(post(jordan, "controls/GOV-1/archive", { reason: REASON }));
    expect(log("control.archived").at(-1)!.target).toMatch(new RegExp(`^GOV-1 .* by Jordan Avery: ${REASON}; linked when archived: .*tests 1`)); expect(told(owen).at(-1)).toMatch(/^Jordan Avery archived control GOV-1/);
    const c = await get<Ctl>(jordan, "data/controls"); expect(c.controls.map((x) => x.id)).not.toContain("GOV-1"); expect(c.archivedControls).toMatchObject([{ id: "GOV-1", archived: { by: "Jordan Avery", reason: REASON } }]);
    expect([c.tests, c.archivedTests.map((x) => x.id)]).toEqual([[], [test]]); expect((await call("GET", "ws/activity/control/GOV-1", {}, jordan.cookie)).status).toBe(200);
    expect(JSON.stringify((await get<{ state: Record<string, { reqCtrl: unknown }> }>(jordan, "data/frameworks")).state.iso27001.reqCtrl)).not.toContain("GOV-1");
    // the scheduled test reminder leaves it out
    await ws.tx({ id: jordan.id, name: jordan.name, role: "admin", tenantId: ACME, ip: "", ua: "" } as never, clock, async (t: WsTx) => { const x = await t.get<Record<string, unknown>>("test", test); await t.update("test", test, { ...x!.data, nextDue: day(1) }, x!.version); });
    const n = store.notices.length; await ws.tx({ id: jordan.id, name: jordan.name, role: "admin", tenantId: ACME, ip: "", ua: "" } as never, clock, (t: WsTx) => controlTestDue(t, { members: [{ id: owen.id, name: owen.name, role: "owner" }, { id: jordan.id, name: jordan.name, role: "admin" }] } as unknown as Parameters<typeof controlTestDue>[1])); expect(store.notices.length).toBe(n);
  });
  it("nothing on it changes, and nothing new names it, until it is restored", async () => {
    const { jordan, casey, owen, mo } = await team(); const aud = await engagement(jordan, mo); await ok(post(jordan, "controls/GOV-1/archive", { reason: REASON })); const text = "Control GOV-1 is archived. Restore it first.";
    await refused(post(owen, "controls/GOV-1/attestation", { note: "Reviewed" }), 403, text); await refused(post(jordan, "controls/GOV-1/owner", { ownerId: casey.id }), 403, text);
    await refused(post(owen, "controls/GOV-1/status", { status: "Fail", reason: "Minutes are missing for Q3" }), 403, text); await refused(post(jordan, "tests", { name: "Check", control: "GOV-1" }), 403, text);
    await refused(post(jordan, "evidence", { name: "Minutes", type: "PDF", controls: ["GOV-1"] }), 403, text); await refused(post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true }), 403, text);
    await refused(post(jordan, "frameworks/iso27001/requirements/A.5.2/map", { control: "GOV-1" }), 403, text);
    await refused(post(jordan, "evidence-requests", { controlId: "GOV-1", assigneeId: owen.id, due: day(10), instructions: "Send the signed board minutes" }), 403, text);
    await refused(post(jordan, "controls/GOV-1/archive", { reason: REASON }), 409, /already archived/);
  });
  it("is refused while an audit holds it frozen and while a request about it is open", async () => {
    const { jordan, casey, owen, mo } = await team(); const aud = await engagement(jordan, mo); await ok(post(jordan, `audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true })); await ok(post(jordan, `audits/${aud}/populations/freeze`));
    await refused(post(jordan, "controls/GOV-1/archive", { reason: REASON }), 409, /^Control GOV-1 is locked: populations are frozen/); expect((await get<{ archiveBlock: string }>(jordan, "controls/GOV-1/impact")).archiveBlock).toMatch(/populations are frozen/);
    const er = body<{ id: string }>(await ok(post(jordan, "evidence-requests", { controlId: "GOV-2", assigneeId: owen.id, due: day(10), instructions: "Send the signed board minutes" }))).id;
    await refused(post(casey, "controls/GOV-2/archive", { reason: REASON }), 409, `Control GOV-2 cannot be archived while a request about it is open: evidence request ${er}. Decide, close or cancel it first.`);
    await ok(post(jordan, `evidence-requests/${er}/cancel`, { reason: "It is no longer needed" })); await ok(post(casey, "controls/GOV-2/archive", { reason: REASON }));
    const ex = body<string>(await ok(post(jordan, "controls/IAM-1/exceptions", { reason: "The rollout is late", expires: day(60), compensating: "Weekly manual review of all sign-ins" })));
    await refused(post(jordan, "controls/IAM-1/archive", { reason: REASON }), 409, `exception request ${ex}`);
  });
  it("comes back only when a second admin or owner approves; its requester cannot", async () => {
    const { jordan, casey, owen } = await team(); await ok(post(jordan, "controls/GOV-1/archive", { reason: REASON }));
    await refused(post(jordan, "controls/GOV-2/restore", { reason: "It is needed again" }), 400, "Control GOV-2 is not archived."); await refused(post(jordan, "controls/GOV-1/restore", { reason: "again" }), 400, /at least 10 characters/);
    const a = body<{ approvalId: string }>(await ok(post(jordan, "controls/GOV-1/restore", { reason: "It is needed again" }))).approvalId;
    await refused(post(casey, "controls/GOV-1/restore", { reason: "It is needed again" }), 400, /already waits for approval/); expect((await get<Ctl>(jordan, "data/controls")).archivedControls).toHaveLength(1); // asked is not restored
    expect((await post(jordan, `four-eyes/${a}/approve`, { reason: "Checked with the board" })).status).toBe(403); expect((await get<Ctl>(jordan, "data/controls")).archivedControls).toHaveLength(1);
    await ok(post(casey, `four-eyes/${a}/approve`, { reason: "Checked with the board" }));
    const c = await get<Ctl>(jordan, "data/controls"); expect(c.archivedControls).toEqual([]); expect(c.controls.map((x) => x.id)).toContain("GOV-1");
    expect(log("control.restored").at(-1)!.target).toMatch(/^GOV-1 approved by Casey Morgan; requested by Jordan Avery; archived /); expect(told(owen).at(-1)).toMatch(/was restored\.$/);
  });
  it("a restored Pass that nothing supports any more falls to Needs evidence, and its owner is told with the restore", async () => {
    const { jordan, casey, owen } = await team(); await ok(post(jordan, "controls/GOV-1/archive", { reason: REASON }));
    for (const r of ws.rows.values()) if (r.kind === "control" && r.id === "GOV-1") (r.data as { status: string }).status = "Pass";
    const a = body<{ approvalId: string }>(await ok(post(jordan, "controls/GOV-1/restore", { reason: "It is needed again" }))).approvalId; await ok(post(casey, `four-eyes/${a}/approve`, { reason: "Checked with the board" }));
    expect((await get<{ controls: { id: string; status: string }[] }>(jordan, "data/controls")).controls.find((x) => x.id === "GOV-1")!.status).toBe("Needs evidence");
    expect(told(owen).at(-1)).toMatch(/^Control GOV-1 .*, which you own, was restored\. No check or accepted evidence supports its Pass now, so it moved to Needs evidence\.$/);
  });
  it("a test that covers only archived controls takes no result, sign-off, run or frequency", async () => {
    const { jordan, casey } = await team(); const test = body<{ id: string }>(await ok(post(jordan, "tests", { name: "Minutes check", control: "GOV-1" }))).id; await ok(post(jordan, "controls/GOV-1/archive", { reason: REASON }));
    for (const [what, b] of [["result", { result: "Fail", note: "The minutes are missing" }], ["signoff", { decision: "confirm", note: "Checked the sample" }], ["run", {}], ["frequency", { frequency: "Monthly" }]] as const)
      await refused(post(casey, `tests/${test}/${what}`, b), 403, "Every control this test covers is archived. Restore one first.");
    for (const r of ws.rows.values()) if (r.kind === "test" && r.id === test) (r.data as { controls: string[] }).controls.push("GOV-2"); // one in use is enough
    await ok(post(casey, `tests/${test}/result`, { result: "Fail", note: "The minutes are missing" }));
  });
  it("a risk mapped only to archived controls is not submitted", async () => {
    const { jordan } = await team(); const risk = body<{ id: string }>(await ok(post(jordan, "risks", { title: "Minutes are lost", desc: "Board minutes are not kept", cat: "Compliance", l: 3, i: 3, rl: 2, ri: 2, treat: "Mitigate" }))).id;
    await ok(post(jordan, `risks/${risk}/controls`, { control: "GOV-1", controlId: "GOV-1", id: "GOV-1" })); await ok(post(jordan, "controls/GOV-1/archive", { reason: REASON }));
    await refused(post(jordan, `risks/${risk}/submit`), 400, "Every control mapped to this risk is archived. Map a control that is in use before submitting.");
    await ok(post(jordan, `risks/${risk}/controls`, { control: "GOV-2", controlId: "GOV-2", id: "GOV-2" })); await ok(post(jordan, `risks/${risk}/submit`));
  });
  it("is not deleted while a restore waits; once that is withdrawn it is", async () => {
    const { jordan } = await team(); const id = body<{ id: string }>(await ok(post(jordan, "controls", { title: "Added twice by mistake", domain: "Governance" }))).id; await ok(post(jordan, `controls/${id}/archive`, { reason: REASON }));
    const a = body<{ approvalId: string }>(await ok(post(jordan, `controls/${id}/restore`, { reason: "It is needed again" }))).approvalId; const why = `Control ${id} cannot be deleted while a request to restore it waits for approval. Reject or withdraw that request first.`;
    expect((await get<{ deleteBlock: string }>(jordan, `controls/${id}/impact`)).deleteBlock).toBe(why); await refused(post(jordan, `controls/${id}/delete`, { reason: "It was added by mistake" }), 409, why);
    await ok(post(jordan, `four-eyes/${a}/withdraw`)); await ok(post(jordan, `controls/${id}/delete`, { reason: "It was added by mistake" }));
  });
  it("only a custom control that nothing ever named is deleted, with a reason", async () => {
    const { jordan, casey } = await team(); const make = async (title: string) => body<{ id: string }>(await ok(post(jordan, "controls", { title, domain: "Governance" }))).id;
    const slip = await make("Added twice by mistake"); const linked = await make("Board minutes are kept"); const tried = await make("Minutes are signed");
    await refused(post(jordan, `controls/${slip}/delete`, { reason: "oops" }), 400, /at least 10 characters/); await refused(post(jordan, "controls/GOV-1/delete", { reason: "It was added by mistake" }), 409, /came from the library, so it is archived, not deleted/);
    // evidence linked, then unlinked: it was used once, so it stays
    const ev = await evidence(jordan, "Minutes", [linked]); await refused(post(jordan, `controls/${linked}/delete`, { reason: "It was added by mistake" }), 409, /it is linked to evidence 1\. Archive it instead/);
    await ok(call("PATCH", `ws/evidence/${ev}`, { name: "Minutes", type: "PDF", controls: [] }, jordan.cookie)); await refused(post(jordan, `controls/${linked}/delete`, { reason: "It was added by mistake" }), 409, /was recorded on it\. Archive it instead/);
    await ok(post(jordan, "tests", { name: "Check", control: tried })); await refused(post(casey, `controls/${tried}/delete`, { reason: "It was added by mistake" }), 409, /linked to tests 1/);
    await ok(post(jordan, `controls/${slip}/delete`, { reason: "It was added by mistake" })); expect(log("control.deleted").at(-1)!.target).toMatch(new RegExp(`^${slip} Added twice by mistake .*by Jordan Avery: It was added by mistake$`));
    expect((await get<Ctl>(jordan, "data/controls")).controls.map((x) => x.id)).not.toContain(slip);
  });
});

describe("BP-016: accepted evidence has a file", () => {
  it("is not accepted without a file, with one that failed or awaits its scan, or unscanned without the reviewer's confirmation", async () => {
    const { jordan, casey } = await team(); const ev = await evidence(jordan, "Board minutes");
    await refused(accept(casey, ev, { unscannedAck: true }), 403, EVIDENCE_NO_FILE);
    await ok(post(casey, `evidence/${ev}/review`, { decision: "Rejected", note: "There is no file attached" })); // returning it needs none
    await upload(jordan, ev, "minutes.pdf"); await refused(accept(casey, ev), 403, EVIDENCE_NOT_SCANNED_ACK); await refused(accept(casey, ev, { unscannedAck: "yes" }), 403, EVIDENCE_NOT_SCANNED_ACK);
    await ok(accept(casey, ev, { unscannedAck: true })); expect(log("evidence.accepted").at(-1)!.target).toMatch(/; 1 file not scanned for malware, confirmed by the reviewer$/);
    const two = await evidence(jordan, "Access review"); giveFile(ws, two); await ok(accept(casey, two)); expect(log("evidence.accepted").at(-1)!.target).not.toContain("not scanned");
    for (const [scan, text] of [["Pending", /has not finished/], ["Infected", /did not clear/], ["Failed", /did not clear/]] as const) { const id = await evidence(jordan, `Export ${scan}`); giveFile(ws, id, scan); await refused(accept(casey, id, { unscannedAck: true }), 403, text); }
    expect(evidenceFilesBlock({ attachments: [{ name: "a.pdf" }] }, false)).toBe(EVIDENCE_NOT_SCANNED_ACK); // a file stored before scans were recorded
  });
  it("what was accepted without a file stays accepted, supports no new Pass, and is found by the admins' filter", async () => {
    const { jordan, casey, owen } = await team(); const ev = await evidence(jordan, "Board minutes", ["GOV-1"]); acceptStored(ws, ev);
    const bare = () => { for (const r of ws.rows.values()) if (r.kind === "evidence" && r.id === ev) (r.data as { attachments: unknown[] }).attachments = []; }; bare();
    const pass = () => post(owen, "controls/GOV-1/status", { status: "Pass", reason: "The board approved the policy" });
    await refused(pass(), 403, /^Pass needs at least one evidence item with a file/); expect((await get<{ evidence: Ev[] }>(jordan, "data/evidence")).evidence[0].review.status).toBe("Accepted");
    const test = body<{ id: string }>(await ok(post(jordan, "tests", { name: "Minutes check", control: "GOV-2" }))).id; await ok(call("PATCH", `ws/evidence/${ev}`, { name: "Board minutes", type: "Report", controls: ["GOV-1", "GOV-2"] }, jordan.cookie)); acceptStored(ws, ev); bare();
    await refused(post(casey, `tests/${test}/result`, { result: "Pass", note: "Read the minutes", evidenceId: ev }), 403, /evidence item with a file/);
    const other = await evidence(jordan, "Access review"); acceptStored(ws, other);
    const q = await ok(call("GET", "ws/query/evidence", {}, jordan.cookie, undefined, new URLSearchParams({ files: "Accepted without a file" }).toString()));
    expect(body<{ rows: Ev[] }>(q).rows.map((x) => x.id)).toEqual([ev]);
    giveFile(ws, ev); await ok(pass());
  });
});
