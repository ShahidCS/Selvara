import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { onePagePdf } from "./pdfFixture";

/* WS10 (phase 3b): removing a file from evidence never destroys it. It makes a new version without the file, with a note; the file stays in
   the version history, served by the same file endpoint with the same permissions; review starts again and the remover cannot accept the new
   version; bytes go only with the two-admin deletion or, once out of use longer than the evidence period, with the retention purge (decision
   D13, which respects legal holds and the report-only mode). Through `handle` against the in-memory stand-ins; synthetic people only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const CRON = "c".repeat(40); const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let plat: MemoryPlatform;
let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws; files = new MemoryFileStore();
  ACME = dir.addCompany("northwind", "Northwind Payments"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, cronSecret: CRON, pstore: new MemoryPlatStore(store) };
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
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error: string }).error;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const pdf = (n: number) => onePagePdf(`synthetic test file ${n}`);
type Ev = { id: string; ver: number; review: { status: string }; attachments: { id: string; name: string }[]; retained: { id: string; name: string; ver: number; removedInVer: number; removedBy: string; note: string; removedById?: string }[]; history: { ver: number; by: string; note: string }[] };
const evidence = async (cookie: string) => body<{ evidence: Ev[] }>(await call("GET", "ws/data/evidence", {}, cookie)).evidence;
async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const cam = await member("cam@globex.example", "admin", "Cam Ortiz", GLOBEX);
  return { jordan, casey, owen, ana, mo, cam };
}
/** Jordan collects evidence with two files. */
async function seed(jordan: { cookie: string }) {
  const id = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Firewall rules Q4", type: "PDF" }, jordan.cookie)).id;
  const a = body<{ id: string }>(await call("POST", `ws/evidence/${id}/files`, { name: "rules.pdf" }, jordan.cookie, pdf(1))).id;
  const b = body<{ id: string }>(await call("POST", `ws/evidence/${id}/files`, { name: "rules-annex.pdf" }, jordan.cookie, pdf(2))).id;
  return { id, a, b };
}
const remove = (id: string, f: string, cookie: string, note?: string) => call("POST", `ws/evidence/${id}/files/${f}/remove`, note === undefined ? {} : { note }, cookie);
const get = (id: string, f: string, cookie: string, as = "download") => call("GET", `files/evidence/${id}/${f}/${as}`, {}, cookie);

describe("removing an evidence file makes a new version (WS10)", () => {
  it("needs a note; the new version has no file, the old one keeps it viewable and downloadable; nothing leaves storage", async () => {
    const { jordan } = await team(); const { id, a } = await seed(jordan);
    expect(files.files.size).toBe(2);
    expect(err(await remove(id, a, jordan.cookie))).toMatch(/at least 10 characters/);
    expect(err(await remove(id, a, jordan.cookie, "too short"))).toMatch(/at least 10 characters/);
    const r = await remove(id, a, jordan.cookie, "x".repeat(400)); // long notes are cut at 300
    expect(r.status).toBe(200); expect(body<{ ver: number }>(r).ver).toBe(2);
    const e = (await evidence(jordan.cookie))[0];
    expect(e.ver).toBe(2); expect(e.attachments.map((x) => x.name)).toEqual(["rules-annex.pdf"]);
    expect(e.retained).toMatchObject([{ id: a, name: "rules.pdf", ver: 1, removedInVer: 2, removedBy: "Jordan Avery" }]); expect(e.retained[0].note).toHaveLength(300);
    expect(e.history.at(-1)).toMatchObject({ ver: 2, by: "Jordan Avery" }); expect(e.history.at(-1)!.note).toMatch(/^Removed rules\.pdf: x+$/);
    expect(JSON.stringify(e)).not.toContain(`${ACME}/`); // storage paths stay on the server
    expect(files.files.size).toBe(2); // the bytes stay
    // the earlier version's file is served as before, and its view and download are audited against the earlier version
    const got = await get(id, a, jordan.cookie); expect(got.status).toBe(200); expect(Buffer.from(got.bytes!).equals(Buffer.from(pdf(1)))).toBe(true);
    expect(logged("file.downloaded").at(-1)!.target).toMatch(/v1 \(earlier version\)/);
    expect((await get(id, a, jordan.cookie, "view")).status).toBe(200);
    const entry = logged("evidence.attachment.removed").at(-1)!;
    expect(entry).toMatchObject({ recordKind: "evidence", recordId: id, changes: { ver: { from: 1, to: 2 }, files: { from: ["rules.pdf", "rules-annex.pdf"], to: ["rules-annex.pdf"] } } });
    expect(entry.target).toMatch(/kept as part of v1 \(not deleted\)/);
  });

  it("the new version goes back to review, and the person who removed the file cannot accept it (SoD); another reviewer can", async () => {
    const { jordan, casey, owen } = await team(); const { id, a } = await seed(jordan);
    expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", unscannedAck: true }, casey.cookie)).status).toBe(200);
    expect((await remove(id, a, owen.cookie, "Annex replaces the main rules file")).status).toBe(200);
    const e = (await evidence(jordan.cookie))[0];
    expect(e.review.status).toBe("Pending review"); expect(logged("evidence.review.reset").at(-1)!.target).toMatch(/Accepted → Pending review/);
    const self = await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted" }, owen.cookie);
    expect(self.status).toBe(403); expect(err(self)).toMatch(/Segregation of duties/);
    expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", unscannedAck: true }, casey.cookie)).status).toBe(200);
  });

  it("earlier files keep the evidence's permissions: a Risk Analyst as an Owner, an auditor only for shared evidence, no member ids; other companies get nothing", async () => {
    const { jordan, casey, ana, mo, cam } = await team(); const { id, a, b } = await seed(jordan);
    await remove(id, a, jordan.cookie, "Superseded by the annex file");
    expect((await get(id, a, ana.cookie)).status).toBe(200); // GAP-013: a Risk Analyst opens Evidence and its earlier files, as an Owner does
    expect((await get(id, a, cam.cookie)).status).toBe(404); // another company's record does not exist for them
    expect((await get(id, a, mo.cookie)).status).toBe(404); // not shared with an engagement of theirs
    const { id: aud } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie));
    await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: new Date(clock + 30 * DAY).toISOString().slice(0, 10) }, jordan.cookie);
    expect((await call("POST", `ws/evidence/${id}/review`, { decision: "Accepted", unscannedAck: true }, casey.cookie)).status).toBe(200);
    await call("POST", `ws/audits/${aud}/shared`, { kind: "evidence", id, on: true }, jordan.cookie);
    // BP-013: the auditor gets the accepted version's file, never one of an earlier version
    expect((await get(id, b, mo.cookie)).status).toBe(200); expect((await get(id, a, mo.cookie)).status).toBe(404);
    const seen = (await evidence(mo.cookie))[0]; expect(seen.retained).toEqual([]); expect(JSON.stringify(seen)).not.toContain(jordan.id);
    expect((await remove(id, b, mo.cookie, "An auditor cannot do this")).status).toBe(403);
    expect((await get(id, "no-such-file", jordan.cookie)).status).toBe(404);
  });

  it("hard deletion only through the two-admin request: it removes every version's files, and earlier files are not served again", async () => {
    const { jordan, casey } = await team(); const { id, a, b } = await seed(jordan);
    await remove(id, a, jordan.cookie, "Superseded by the annex file");
    expect((await call("POST", `ws/evidence/${id}/delete-requests`, { reason: "Uploaded to the wrong company workspace", category: "error" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/evidence/${id}/delete-requests/approve`, { reason: "Wrong workspace, confirmed" }, jordan.cookie)).status).toBe(403); // never the requester
    expect(files.files.size).toBe(2);
    expect((await call("POST", `ws/evidence/${id}/delete-requests/approve`, { reason: "Wrong workspace, confirmed" }, casey.cookie)).status).toBe(200);
    expect(files.files.size).toBe(0);
    expect((await get(id, a, jordan.cookie)).status).toBe(404); expect((await get(id, b, jordan.cookie)).status).toBe(404);
    const tomb = [...ws.rows.values()].find((r) => r.kind === "evidence-tombstone")!.data as { files: { name: string }[] };
    expect(tomb.files.map((f) => f.name).sort()).toEqual(["rules-annex.pdf", "rules.pdf"]);
  });
});

describe("the retention purge covers earlier evidence versions (decision D13)", () => {
  const cron = () => call("GET", "cron/purge", {}, undefined, undefined, { authorization: `Bearer ${CRON}` });
  /** Deletion switched on and the report-only month over (as the platform's four-eyes would leave it). */
  async function deletionOn() {
    await d.pstore!.tx({ id: null, name: "Test", ip: "system" }, clock, async (t) => {
      await t.insert("purge-run", "PR-first", null, { id: "PR-first", at: clock - 40 * DAY, mode: "report", due: 0, deleted: 0, files: 0, companies: [], platform: {} });
      await t.insert("purge-settings", "settings", null, { deletion: "on", at: clock, by: "Test", reason: "test" });
    });
  }
  it("a file out of use longer than the evidence period is deleted with its bytes; a newer one stays; report-only mode deletes nothing", async () => {
    const { jordan } = await team(); const { id, a } = await seed(jordan);
    await remove(id, a, jordan.cookie, "Superseded by the annex file");
    clock += 85 * 31 * DAY; // past the default 84 months
    const report = await cron(); expect(report.status).toBe(200);
    expect(body<{ mode: string; due: number; deleted: number }>(report)).toMatchObject({ mode: "report", due: 1, deleted: 0 });
    expect(files.files.size).toBe(2);
    await deletionOn();
    const run = body<{ mode: string; deleted: number; files: number }>(await cron());
    expect(run).toMatchObject({ mode: "delete", deleted: 1, files: 1 });
    expect(files.files.size).toBe(1);
    expect(logged("retention.purged").at(-1)).toMatchObject({ tenantId: ACME, actor: "System", target: expect.stringMatching(/^evidence: 1 file\(s\) of earlier evidence versions deleted/) });
    const lee = await member("lee@northwind.example", "admin", "Lee Park"); // the earlier sessions ended long ago
    const e = (await evidence(lee.cookie))[0]; expect(e.retained).toEqual([]); expect(e.attachments).toHaveLength(1); // the evidence stays in use
    expect((await get(id, a, lee.cookie)).status).toBe(404); // and the purged file is not served again
  });
  it("a legal hold on evidence keeps earlier versions' files", async () => {
    const { jordan, casey } = await team(); const { id, a } = await seed(jordan);
    await remove(id, a, jordan.cookie, "Superseded by the annex file");
    expect((await call("POST", "team/retention/evidence/hold", { reason: "Regulator inquiry REF-1234 opened" }, casey.cookie)).status).toBe(200);
    clock += 85 * 31 * DAY; await deletionOn();
    const run = body<{ deleted: number }>(await cron()); expect(run.deleted).toBe(0);
    expect(files.files.size).toBe(2);
    const st = await member("lee@northwind.example", "admin", "Lee Park"); // the earlier sessions ended long ago
    expect((await get(id, a, st.cookie)).status).toBe(200);
  });
});
