import { beforeEach, describe, expect, it } from "vitest";
import { latestSession } from "./elevationTestSession";
import { createHash } from "node:crypto";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { AuditRow, Deps } from "@/server/types";
import { LIST_PAGE, PLATFORM_ROPA, dayRange, listQuery, packageId } from "@/server/adminlog";
import { ropaFile } from "@/lib/ropa";
import { packageEntryText, parsePackageEntry } from "@/lib/evidencePackage";
import { platformAuditPath } from "@/services/platform";
import plat from "@/data/platform.json";
import { totpAt } from "@/lib/totp";
import { testAuthenticator } from "./passkeyHelper";

/* Low findings, batch 3b: GAP-083. Audit Logs (Admin Console) in production serves the whole platform log a page at a time (optionally for a
   range of whole UTC days and one exact action), the platform's RoPA register and an evidence package from the server, through `handle` as
   /api runs it, against the in-memory stand-ins (tests/db proves the action filter on Postgres). Reading is for platform staff (no
   elevation). Owner decision 2026-12-05: every file is a request a second elevated super admin approves, and the requester downloads it once
   (platformSod.test.ts proves those rules); the file's own entry is written when it is made. Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
const MIN = 60_000; const DAY = 86_400_000; const IP = "198.51.100.7";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const platform = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat: platform, sup: new MemorySupport(store, dir, platform), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store) } as Deps;
});
type Jar = Record<string, string>;
/** As /api: the path's query string becomes `query` (core.ts queryOf), never part of the path. */
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: Jar = {}): Promise<Res> => {
  const [p, qs] = path.split("?");
  return handle(d, { method, path: p.split("/").filter(Boolean), body, ip: IP, cookies, query: queryOf(qs === undefined ? "" : `?${qs}`), headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
};
const jar = (r: Res): Jar => ({ [COOKIE]: r.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] });
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, (r.body as { error?: string }).error];
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const platformCount = () => store.auditLog.filter((x) => !x.tenantId).length;
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "super" || role === "support") dir.staff.set(id, role); else dir.addMember(ACME, id, role);
  return id;
}
/** A company member or a support account (password and an authenticator app). */
async function member(email: string, role: string, name: string) {
  await person(email, role, name);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  return jar(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) }));
}
/** A platform super admin (the first sign-in registers the passkey). Never elevated here: these are reads. */
async function superAdmin(email: string, name: string) {
  await person(email, "super", name); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  return jar(res);
}
const entry = (at: number, action: string, target: string, tenantId: string | null = null): AuditRow =>
  ({ at, actor: "Platform job", actorId: null, tenantId, action, target, cat: "System", space: tenantId ? "ws" : "admin", ip: "system" });
const REASON = "Quarterly evidence for the external auditor";
let ravi: Jar | null = null;
beforeEach(() => { ravi = null; });
/** The second, elevated platform super admin who approves exports (owner decision 2026-12-05). */
async function approver() {
  if (ravi) return ravi;
  ravi = await superAdmin("ravi@platform.example", "Ravi Test"); const id = (await store.profileByEmail("ravi@platform.example"))!.id;
  expect(await d.plat.startElevation(id, { reason: "Reviewing platform export requests", ticket: "OPS-7", minutes: 60 }, clock, entry(clock, "platform.elevation.started", "OPS-7"), await latestSession(d.store, id))).not.toBeNull();
  return ravi;
}
/** Asks for an export and has the second super admin approve it; the request's id, for the asker's one download. */
async function approved(asker: Jar, ask: Record<string, unknown>) {
  const ok = await approver(); // a second super admin exists before anyone may ask
  const q = await call("POST", "admin/audit/export-requests", { reason: REASON, ...ask }, asker); expect(q.status).toBe(202);
  const id = body<{ id: string }>(q).id;
  expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the range and the reason" }, ok)).status).toBe(200);
  return id;
}
const download = (id: string, who: Jar) => call("POST", `admin/audit/export-requests/${id}/download`, {}, who);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
type Page = { entries: { seq: number; at: number; action: string; target: string }[]; next: number | null; verified?: boolean; firstBad?: number | null };

describe("GAP-083: the platform log, a page at a time", () => {
  it("serves the whole history, 300 a page, newest first; the first page verifies the chain, and a company's entries never appear", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    for (let i = 0; i < 650; i++) await store.audit(entry(clock - (650 - i) * MIN, "platform.test.entry", `#${i}`));
    await store.audit(entry(clock - 5 * MIN, "company.entry", "a company's own entry", ACME));
    const total = platformCount();
    const first = body<Page>(await call("GET", "admin/audit", {}, sam));
    expect(first.entries).toHaveLength(LIST_PAGE); expect(first).toMatchObject({ verified: true, firstBad: null });
    expect(first.next).toBe(first.entries[LIST_PAGE - 1].seq);
    const all = [...first.entries]; let next = first.next; let pages = 1;
    while (next !== null) {
      const p = body<Page>(await call("GET", platformAuditPath({ before: next }), {}, sam));
      expect(p).not.toHaveProperty("verified"); // only the first page verifies the whole chain
      all.push(...p.entries); next = p.next; pages++;
    }
    expect(pages).toBe(Math.ceil(total / LIST_PAGE)); expect(all).toHaveLength(total); // every platform entry, and reading wrote none
    expect(all.map((e) => e.seq)).toEqual([...all.map((e) => e.seq)].sort((a, b) => b - a)); // newest first, no repeats
    expect(new Set(all.map((e) => e.seq)).size).toBe(total);
    expect(all.map((e) => e.target)).not.toContain("a company's own entry");
    expect(all.filter((e) => e.action === "platform.test.entry").map((e) => e.target).slice(-1)).toEqual(["#0"]);
  });

  it("keeps to a range of whole UTC days and to one exact action", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const day0 = Date.parse(`${isoDay(clock - 10 * DAY)}T00:00:00Z`);
    for (let k = 0; k < 6; k++) { // one day before, three days in range, two after
      await store.audit(entry(day0 + k * DAY, "platform.test.a", `day ${k} start`));
      await store.audit(entry(day0 + k * DAY + DAY - 1, "platform.test.b", `day ${k} last millisecond`));
    }
    const from = isoDay(day0 + DAY); const to = isoDay(day0 + 3 * DAY);
    const r = body<Page>(await call("GET", platformAuditPath({ from, to }), {}, sam));
    expect(r.entries.map((e) => e.target)).toEqual(["day 3 last millisecond", "day 3 start", "day 2 last millisecond", "day 2 start", "day 1 last millisecond", "day 1 start"]);
    expect(r.next).toBeNull();
    const a = body<Page>(await call("GET", platformAuditPath({ from, to, action: "platform.test.a" }), {}, sam));
    expect(a.entries.map((e) => e.target)).toEqual(["day 3 start", "day 2 start", "day 1 start"]);
    expect(body<Page>(await call("GET", platformAuditPath({ action: "platform.test" }), {}, sam)).entries).toEqual([]); // exact, not a prefix
    expect(body<Page>(await call("GET", platformAuditPath({ from: isoDay(day0 + 4 * DAY) }), {}, sam)).entries.filter((e) => e.action.startsWith("platform.test")).map((e) => e.target))
      .toEqual(["day 5 last millisecond", "day 5 start", "day 4 last millisecond", "day 4 start"]); // from a day on, with no last day
  });

  it("refuses an unknown, repeated or malformed filter, and company members", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    expect(err(await call("GET", "admin/audit?tenant=acme", {}, sam))).toEqual([400, "Unknown filter."]);
    expect(err(await call("GET", "admin/audit?from=2027-01-01&from=2027-01-02", {}, sam))).toEqual([400, "Give each filter once."]);
    expect(err(await call("GET", "admin/audit?from=2027-02-30", {}, sam))).toEqual([400, "Choose the first day as YYYY-MM-DD."]);
    expect(err(await call("GET", "admin/audit?to=yesterday", {}, sam))).toEqual([400, "Choose the last day as YYYY-MM-DD."]);
    expect(err(await call("GET", "admin/audit?from=2027-01-10&to=2027-01-09", {}, sam))).toEqual([400, "The first day must be on or before the last day."]);
    for (const b of ["0", "-3", "1.5", "abc", "1".repeat(16)]) expect(err(await call("GET", `admin/audit?before=${b}`, {}, sam))).toEqual([400, "That page is not available."]);
    for (const a of ["Bad Action", "x'y", "a".repeat(81), ".start"]) expect(err(await call("GET", platformAuditPath({ action: a }), {}, sam))).toEqual([400, "Unknown action."]);
    expect((await call("GET", "admin/audit", {}, jordan)).status).toBe(403);
    expect((await call("GET", "admin/audit?from=2027-01-01", {}, {})).status).toBe(401);
  });

  it("the helpers: whole days only, and the query string carries only what is set", () => {
    expect(dayRange("2027-03-01", "2027-03-01")).toEqual({ start: Date.parse("2027-03-01T00:00:00Z"), end: Date.parse("2027-03-02T00:00:00Z") });
    expect(dayRange("2027-03-02", "2027-03-01")).toBe("The first day must be on or before the last day.");
    expect(dayRange("2027-02-29", "2027-03-01")).toBe("Choose the first and last day."); // 2027 is not a leap year
    expect(listQuery({})).toEqual({ from: 0, to: Number.MAX_SAFE_INTEGER, before: null, action: null });
    expect(platformAuditPath()).toBe("/admin/audit");
    expect(platformAuditPath({ from: "2027-03-01", to: "", before: 42, action: "evidence.package.generated" })).toBe("/admin/audit?from=2027-03-01&before=42&action=evidence.package.generated");
    expect(packageId(Date.parse("2027-03-01T09:05:59Z"), "a1b2c3")).toBe("PEXP-202703010905-A1B2C3");
  });

  it("the package entry has one format: the server writes it and the packages list reads it back; anything else is shown as written", () => {
    const p = { id: "PEXP-202703010905-A1B2C3", entries: 288, from: "2027-02-27", to: "2027-02-28", ropaActivities: 17, entriesSha256: "a".repeat(64), ropaSha256: "b".repeat(64), chain: "verified, head 912 0123456789abcdef" };
    expect(parsePackageEntry(packageEntryText(p))).toEqual(p);
    expect(parsePackageEntry("WEXP-001, 12 entries, SHA-256 abc; chain head 4")).toBeNull(); // a company's package entry
    expect(parsePackageEntry(packageEntryText({ ...p, entriesSha256: "A".repeat(64) }))).toBeNull(); // digests are lower-case hex, in full
    expect(parsePackageEntry(`${packageEntryText(p)}\nforged second line`)).toBeNull();
  });
});

describe("GAP-083: the platform's RoPA register", () => {
  it("is the server's, read-only, for any platform staff; reading it is not recorded", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const dana = await superAdmin("dana@platform.example", "Dana Test");
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    for (const who of [sam, dana]) {
      const r = await call("GET", "admin/audit/ropa", {}, who); expect(r.status).toBe(200);
      const b = body<{ activities: { id: string; name: string }[]; note: string }>(r);
      expect(b.activities.map((a) => a.id)).toEqual(plat.ROPA.map((a) => a.id)); expect(b.activities).toHaveLength(17);
      expect(b.note).toMatch(/draft for the data protection officer's review/);
    }
    expect((await call("GET", "admin/audit/ropa", {}, jordan)).status).toBe(403);
    expect(log("ropa.exported")).toEqual([]);
    expect(Object.isFrozen(PLATFORM_ROPA) && Object.isFrozen(PLATFORM_ROPA[0])).toBe(true); // nothing in the server changes it
  });

  it("its approved export is recorded as ropa.exported with the format when the register goes back; a wrong format or a company member writes nothing", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const id = await approved(sam, { what: "ropa", format: "csv" });
    expect(log("ropa.exported")).toEqual([]); // nothing leaves on the approval
    const r = await download(id, sam);
    expect(r.status).toBe(200); expect(body<{ activities: unknown[] }>(r).activities).toHaveLength(17);
    expect(log("ropa.exported")).toEqual([expect.objectContaining({ actor: "Sam Hayes", tenantId: null, target: "17 activities, CSV", ip: IP })]);
    expect(err(await call("POST", "admin/audit/export-requests", { what: "ropa", format: "xlsx", reason: REASON }, sam))).toEqual([400, "Choose JSON or CSV."]);
    expect((await call("POST", "admin/audit/export-requests", { what: "ropa", format: "json", reason: REASON }, jordan)).status).toBe(403);
    expect(log("ropa.exported")).toHaveLength(1);
  });

  it("the file: CSV cells go through the formula guard; JSON keeps every field", () => {
    const rows = [{ ...PLATFORM_ROPA[0], purpose: "=HYPERLINK(\"x\")", tom: "MFA, \"passkeys\"" }];
    const csv = ropaFile(rows, "csv").split("\n");
    expect(csv[0]).toBe("id,scope,name,purpose,basis,subjects,data,recipients,transfers,retention,tom");
    expect(csv[1]).toContain("\"'=HYPERLINK(\"\"x\"\")\""); expect(csv[1]).toContain("\"MFA, \"\"passkeys\"\"\"");
    expect(JSON.parse(ropaFile(PLATFORM_ROPA, "json"))).toEqual(plat.ROPA);
  });
});

describe("GAP-083: the evidence package", () => {
  it("holds every entry of the days (oldest first) with the register, digests that match, the chain's state and head; recorded when made", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Test"); // not elevated: asking changes nothing
    const day0 = Date.parse(`${isoDay(clock - 5 * DAY)}T00:00:00Z`);
    await store.audit(entry(day0 - 1, "platform.test.entry", "the day before"));
    for (let i = 0; i < 40; i++) await store.audit(entry(day0 + i * 30 * MIN, "platform.test.entry", `#${i}`));
    await store.audit(entry(day0 + MIN, "company.entry", "a company's own entry", ACME));
    const from = isoDay(day0); const to = isoDay(day0 + DAY);
    const id = await approved(dana, { what: "package", from, to });
    const before = store.auditLog.length;
    const r = await download(id, dana);
    expect(r.status).toBe(200);
    const res = body<{ id: string; fileName: string; content: string; entries: number; entriesSha256: string; chainHead: { n: number; hash: string } }>(r);
    expect(res.id).toMatch(/^PEXP-\d{12}-[0-9A-F]{6}$/); expect(res.fileName).toBe(`${res.id}.json`);
    const file = JSON.parse(res.content) as { package: string; generatedBy: string; entries: { seq: number; target: string; at: string }[]; ropa: unknown[];
      manifest: { algorithm: string; range: { from: string; to: string }; entries: number; entriesSha256: string; ropaActivities: number; ropaSha256: string; chainVerified: boolean; firstBad: number | null; chainHead: { n: number; hash: string } } };
    expect(file).toMatchObject({ package: res.id, generatedBy: "Dana Test" });
    expect(file.entries.map((e) => e.target)).toEqual(Array.from({ length: 40 }, (_, i) => `#${i}`)); // the days only, oldest first; no company entry
    expect(file.entries.every((e) => e.at >= `${from}T00:00:00.000Z` && e.at < `${isoDay(day0 + 2 * DAY)}T00:00:00.000Z`)).toBe(true);
    expect(file.manifest).toMatchObject({ algorithm: "SHA-256", range: { from, to }, entries: 40, ropaActivities: 17, chainVerified: true, firstBad: null });
    expect(file.manifest.entriesSha256).toBe(sha(JSON.stringify(file.entries))); expect(file.manifest.ropaSha256).toBe(sha(JSON.stringify(file.ropa)));
    expect(file.ropa).toEqual(plat.ROPA); expect(res.entries).toBe(40); expect(res.entriesSha256).toBe(file.manifest.entriesSha256);
    expect(file.manifest.chainHead.n).toBe(res.chainHead.n); expect(res.chainHead.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(store.auditLog.length).toBe(before + 2); // two entries: the package and the download
    const rec = log("evidence.package.generated");
    expect(rec).toEqual([expect.objectContaining({ actor: "Dana Test", tenantId: null, ip: IP })]);
    expect(rec[0].target).toBe(`${res.id}: 40 entries, ${from} to ${to} (UTC), RoPA 17 activities; entries SHA-256 ${file.manifest.entriesSha256}; RoPA SHA-256 ${file.manifest.ropaSha256}; chain verified, head ${res.chainHead.n} ${res.chainHead.hash.slice(0, 16)}`);
    // the packages made so far are the log's own entries, through the list's action filter
    const list = body<Page>(await call("GET", platformAuditPath({ action: "evidence.package.generated" }), {}, dana));
    expect(list.entries.map((e) => e.target)).toEqual([rec[0].target]);
  });

  it("refuses a bad range and company members, and writes nothing then", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const ask = (from: string, to: string, who: Jar) => call("POST", "admin/audit/export-requests", { what: "package", from, to, reason: REASON }, who);
    expect(err(await ask("2027-01-10", "2027-01-01", sam))).toEqual([400, "The first day must be on or before the last day."]);
    expect(err(await ask("last week", "2027-01-01", sam))).toEqual([400, "Choose the first and last day."]);
    expect((await ask("2027-01-01", "2027-01-10", jordan)).status).toBe(403);
    expect(log("evidence.package.generated")).toEqual([]); expect(log("approval.platform-audit-export.requested")).toEqual([]);
    expect((await download(await approved(sam, { what: "package", from: isoDay(clock), to: isoDay(clock) }), sam)).status).toBe(200); // support may have one
  });

  it("refuses a range of more than 50,000 entries, for the package and the CSV export alike, and writes nothing then", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const day0 = Date.parse(`${isoDay(clock - 5 * DAY)}T00:00:00Z`);
    for (let i = 0; i <= 50_000; i++) await store.audit(entry(day0 + i, "platform.test.entry", `#${i}`)); // 50,001 in one day
    const day = isoDay(day0);
    const pkg = await approved(sam, { what: "package", from: day, to: day }); const csv = await approved(sam, { what: "log", from: day, to: day });
    const before = store.auditLog.length;
    const tooMany = [413, "More than 50,000 entries in this range. Choose a shorter range."];
    expect(err(await download(pkg, sam))).toEqual(tooMany);
    expect(err(await download(csv, sam))).toEqual(tooMany);
    expect(err(await download(csv, sam))).toEqual(tooMany); // the refusal did not use up the one download
    expect(store.auditLog.length).toBe(before); // neither is recorded: no file left
  }, 60_000);
});
