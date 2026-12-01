import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Mailer, MailMessage } from "@/server/mail";
import type { AuditRow, Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* CONTROLS LOG-05: the signed audit checkpoint, through `handle` as /api runs it, against the in-memory stand-ins (the database half is
   proven in tests/db, migration 0023). The daily purge job signs every chain's head with an Ed25519 key and stores the checkpoint in the
   bucket's platform-only prefix (never overwritten) and by email, recorded in the platform log; without the key it is skipped. Platform
   staff list, download and verify checkpoints (signature first, then each head); a company admin checks only the company's own line.
   Synthetic people and companies only; every key is made here, at test time, in memory. This file signs its own documents with
   node:crypto (sorted keys, no whitespace) so it depends on the routes only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const CRON = "c".repeat(40); const DAY = 86_400_000;
const pemOf = (k: KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" }).toString();
const kidOf = (pub: KeyObject) => createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);
const signDoc = (body: Record<string, unknown>, key: KeyObject) => ({ ...body, signature: sign(null, Buffer.from(canon(body)), key).toString("base64url") });
const unsigned = (doc: Record<string, unknown>) => { const { signature: _s, ...b } = doc; void _s; return b; };

const keyA = generateKeyPairSync("ed25519"); const keyB = generateKeyPairSync("ed25519"); const keyX = generateKeyPairSync("ed25519");
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let files: MemoryFileStore; let outbox: MailMessage[] = [];
let ACME = ""; let OTHER = "";
const used = new Map<string, number>();
const mailer: Mailer = { provider: "resend", from: "Selvara <no-reply@example.test>", async send(m) { outbox.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); outbox = []; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); files = new MemoryFileStore();
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("globex-eu", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files, site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    cronSecret: CRON, pstore: new MemoryPlatStore(store), mail: mailer,
    checkpoint: { signingKey: pemOf(keyA.privateKey, "pkcs8"), publicKeys: pemOf(keyA.publicKey, "spki"), email: "audit-vault@platform.example.test" } } as Deps;
});
afterEach(() => { vi.restoreAllMocks(); });
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, headers: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", ...headers } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
/** A company member or a platform support account: password and an authenticator app. */
async function member(email: string, role: string, name: string, tenant = ACME) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "support") dir.staff.set(id, role); else dir.addMember(tenant, id, role);
  return { id, cookie: await signIn(email) };
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  return cookieOf(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) }));
}
const cron = () => call("GET", "cron/purge", {}, undefined, { authorization: `Bearer ${CRON}` });
const entry = (tenantId: string | null, action: string): AuditRow => ({ at: clock, actor: "Test", actorId: null, tenantId, action, target: action, cat: "System", space: tenantId ? "ws" : "admin", ip: "198.51.100.7" });
type Line = { scope: string; companyRef: string; n: number; hash: string; contained: boolean; reason: string; label: string };
type Doc = { version: number; kind: string; createdAt: string; environment: string; heads: { scope: string; companyRef: string; n: number; hash: string }[]; kid: string; signature: string };
const stored = (day: string) => { const f = files.files.get(`platform/audit-checkpoints/${day}.json`); return f ? JSON.parse(new TextDecoder().decode(f.bytes)) as Doc : null; };
async function people() {
  const sam = await member("sam@platform.example", "support", "Sam Reyes");
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
  const gus = await member("gus@globex.example", "admin", "Gus Ortega", OTHER);
  for (let i = 0; i < 3; i++) { await store.audit(entry(ACME, `acme.test.${i}`)); await store.audit(entry(OTHER, `globex.test.${i}`)); }
  return { sam, jordan, priya, gus };
}

describe("the daily checkpoint (cron/purge)", () => {
  it("signs every chain's head, stores it under the platform prefix, emails it and records it in the platform log", async () => {
    await people();
    const r = await cron(); expect(r.status).toBe(200);
    const kid = kidOf(keyA.publicKey);
    expect(body<{ checkpoint: Record<string, unknown> }>(r).checkpoint).toMatchObject({ status: "made", date: "2027-01-15", scopes: 3, kid, path: "platform/audit-checkpoints/2027-01-15.json" });
    const doc = stored("2027-01-15")!;
    expect(doc).toMatchObject({ version: 1, kind: "selvara.audit.checkpoint", createdAt: "2027-01-15T08:00:00.000Z", environment: "app.example.test", kid });
    expect(doc.heads.map((h) => h.companyRef)).toEqual(["platform", "acme-eu", "globex-eu"]); // platform first, then by code
    expect(doc.heads.find((h) => h.scope === ACME)).toEqual({ scope: ACME, companyRef: "acme-eu", n: store.auditHead(ACME).n, hash: store.auditHead(ACME).hash });
    // a valid Ed25519 signature over the canonical body, made with the configured key
    expect(keyA.publicKey.asymmetricKeyType).toBe("ed25519");
    expect(verify(null, Buffer.from(canon(unsigned(doc))), keyA.publicKey, Buffer.from(doc.signature, "base64url"))).toBe(true);
    // the email copy carries the same signed JSON; the platform log records the day, the scopes and the key
    expect(outbox).toHaveLength(1); expect(outbox[0].to).toBe("audit-vault@platform.example.test"); expect(outbox[0].subject).toBe("Selvara audit checkpoint 2027-01-15");
    expect(outbox[0].text).toContain(doc.signature);
    const e = log("platform.audit.checkpoint"); expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ tenantId: null, space: "admin" }); expect(e[0].target).toMatch(new RegExp(`^2027-01-15: 3 scope\\(s\\) signed with key ${kid}; stored at platform/audit-checkpoints/2027-01-15\\.json; email sent to a•••@platform\\.example\\.test$`));
    // that entry comes after the platform head it signed: the next day's checkpoint covers it
    expect(store.auditHead("platform").n).toBeGreaterThan(doc.heads[0].n);
  });

  it("makes one checkpoint a day and never overwrites a stored one", async () => {
    await people(); await cron();
    const first = files.files.get("platform/audit-checkpoints/2027-01-15.json")!.bytes;
    await store.audit(entry(ACME, "acme.later"));
    const again = await cron(); expect(body<{ checkpoint: { status: string } }>(again).checkpoint).toMatchObject({ status: "exists", date: "2027-01-15" });
    expect(files.files.get("platform/audit-checkpoints/2027-01-15.json")!.bytes).toBe(first);
    expect(log("platform.audit.checkpoint")).toHaveLength(1); expect(outbox).toHaveLength(1);
    clock += DAY;
    expect(body<{ checkpoint: { status: string } }>(await cron()).checkpoint.status).toBe("made");
    const recorded = store.sealOfEntry(log("platform.audit.checkpoint")[0])!.n;
    expect(stored("2027-01-16")!.heads[0].n).toBeGreaterThanOrEqual(recorded); // the day before's entry is now covered
  });

  it("without the signing key the job skips the checkpoint with one structured warning; the purge still runs", async () => {
    await people(); d.checkpoint = { signingKey: null, publicKeys: null, email: null };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await cron(); expect(r.status).toBe(200);
    expect(body<{ id: string; checkpoint: Record<string, unknown> }>(r)).toMatchObject({ id: expect.any(String), checkpoint: { status: "skipped", date: "2027-01-15" } });
    const lines = warn.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((x) => x.event === "audit.checkpoint.skipped");
    expect(lines).toHaveLength(1); expect(lines[0]).toMatchObject({ level: "warn", reason: expect.stringMatching(/AUDIT_CHECKPOINT_SIGNING_KEY is not set/) });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/PRIVATE KEY/);
    expect([...files.files.keys()].filter((k) => k.startsWith("platform/"))).toEqual([]);
    expect(log("platform.audit.checkpoint")).toHaveLength(0); expect(log("retention.purge.run")).toHaveLength(1);
    expect(body<{ ready?: boolean }>(await call("GET", "system/ready")).ready ?? true).toBeTruthy();
  });

  it("no route links to or removes the platform prefix", async () => {
    await people(); await cron();
    expect("link" in files).toBe(false); // WS2: the store makes no signed links at all; files are served by the server after their record's checks
    await expect(files.remove(["platform/audit-checkpoints/2027-01-15.json"])).rejects.toThrow(/platform objects/);
    expect(files.files.has("platform/audit-checkpoints/2027-01-15.json")).toBe(true);
  });
});

describe("Admin Console: stored checkpoints and verifying one", () => {
  const verifyAdmin = (cookie: string, checkpoint: unknown) => call("POST", "admin/audit/checkpoints/verify", { checkpoint }, cookie);
  it("lists and downloads checkpoints for platform staff only, recording the download", async () => {
    const p = await people(); await cron();
    const l = await call("GET", "admin/audit/checkpoints", {}, p.sam.cookie); expect(l.status).toBe(200);
    expect(body<{ checkpoints: { date: string }[]; setup: Record<string, unknown> }>(l)).toMatchObject({ checkpoints: [{ date: "2027-01-15" }], setup: { signing: true, kid: kidOf(keyA.publicKey), publicKeys: [kidOf(keyA.publicKey)], signingKeyListed: true, storage: true } });
    expect(JSON.stringify(l.body)).not.toMatch(/PRIVATE KEY|PUBLIC KEY/);
    const g = await call("GET", "admin/audit/checkpoints/2027-01-15", {}, p.sam.cookie); expect(g.status).toBe(200);
    expect(JSON.parse(body<{ content: string }>(g).content)).toEqual(stored("2027-01-15"));
    expect(log("adminlog.checkpoint.downloaded")).toHaveLength(1);
    expect((await call("GET", "admin/audit/checkpoints/2027-01-16", {}, p.sam.cookie)).status).toBe(404);
    expect((await call("GET", "admin/audit/checkpoints/..%2Fx", {}, p.sam.cookie)).status).toBe(404);
    for (const who of [p.jordan, p.gus]) {
      expect((await call("GET", "admin/audit/checkpoints", {}, who.cookie)).status).toBe(403);
      expect((await call("GET", "admin/audit/checkpoints/2027-01-15", {}, who.cookie)).status).toBe(403);
      expect((await verifyAdmin(who.cookie, JSON.stringify(stored("2027-01-15")))).status).toBe(403);
    }
  });

  it("accepts a genuine checkpoint and reports every scope intact; recorded as adminlog.checkpoint.verified", async () => {
    const p = await people(); await cron();
    const r = await verifyAdmin(p.sam.cookie, JSON.stringify(stored("2027-01-15"))); expect(r.status).toBe(200);
    const b = body<{ valid: boolean; intact: boolean; lines: Line[] }>(r);
    expect(b).toMatchObject({ valid: true, intact: true }); expect(b.lines.map((l) => [l.companyRef, l.reason, l.label])).toEqual([["platform", "ok", "Intact"], ["acme-eu", "ok", "Intact"], ["globex-eu", "ok", "Intact"]]);
    expect(log("adminlog.checkpoint.verified").at(-1)!.target).toMatch(/signature valid; 3 of 3 scope\(s\) intact$/);
  });

  it("refuses a tampered document, an unknown key and a malformed file before reading any chain", async () => {
    const p = await people(); await cron(); const doc = stored("2027-01-15")!;
    const changed = { ...doc, heads: doc.heads.map((h) => (h.scope === ACME ? { ...h, hash: "a".repeat(64) } : h)) };
    const expectRefused = async (input: unknown, reason: string) => {
      const r = await verifyAdmin(p.sam.cookie, input); expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ valid: false, reason, message: expect.stringMatching(/\S/) }); expect(r.body).not.toHaveProperty("lines");
      expect(log("adminlog.checkpoint.verified").at(-1)!.target).toMatch(new RegExp(`^refused \\(${reason}`));
    };
    await expectRefused(JSON.stringify(changed), "bad-signature");
    await expectRefused(JSON.stringify({ ...doc, createdAt: "2027-01-14T08:00:00.000Z" }), "bad-signature");
    await expectRefused(JSON.stringify({ ...doc, heads: doc.heads.slice(1) }), "bad-signature"); // a line removed
    // signed with a key this environment does not list
    await expectRefused(JSON.stringify(signDoc({ ...unsigned(doc), kid: kidOf(keyX.publicKey) }, keyX.privateKey)), "unknown-key");
    // a known kid with a signature from another key
    await expectRefused(JSON.stringify({ ...signDoc(unsigned(doc), keyX.privateKey), kid: doc.kid }), "bad-signature");
    await expectRefused("{not json", "malformed");
    await expectRefused(JSON.stringify({ ...doc, extra: 1 }), "malformed");
    // made for another environment, signed with the right key
    await expectRefused(JSON.stringify(signDoc({ ...unsigned(doc), environment: "staging.example.test" }, keyA.privateKey)), "other-environment");
  });

  it("after a rotation, checkpoints signed with the old key still verify while its public key stays listed", async () => {
    const p = await people(); await cron(); const old = stored("2027-01-15")!;
    d.checkpoint = { signingKey: pemOf(keyB.privateKey, "pkcs8"), publicKeys: `${pemOf(keyB.publicKey, "spki")}\n${pemOf(keyA.publicKey, "spki")}`, email: null };
    clock += DAY; await cron(); const next = stored("2027-01-16")!; p.sam.cookie = await signIn("sam@platform.example"); // a day later: a new session
    expect(next.kid).toBe(kidOf(keyB.publicKey)); expect(old.kid).toBe(kidOf(keyA.publicKey));
    for (const doc of [old, next]) expect(body<{ valid: boolean }>(await verifyAdmin(p.sam.cookie, JSON.stringify(doc))).valid).toBe(true);
    d.checkpoint = { ...d.checkpoint, publicKeys: pemOf(keyB.publicKey, "spki") }; // the old public key removed
    expect(body<{ valid: boolean; reason: string }>(await verifyAdmin(p.sam.cookie, JSON.stringify(old)))).toMatchObject({ valid: false, reason: "unknown-key" });
  });

  it("reports per scope: removed newest entries (beyond head), a missing entry, a rewritten chain and a deleted company's log", async () => {
    const p = await people(); await cron(); const doc = JSON.stringify(stored("2027-01-15"));
    const before = store.auditHead(ACME).n;
    // ACME: the owner removes the newest entries and rewinds the head with them
    const keep = store.auditLog.filter((x) => !(x.tenantId === ACME && x.action === "acme.test.2")); store.auditLog.length = 0; store.auditLog.push(...keep); store.truncateAudit(keep.length);
    expect(store.auditHead(ACME).n).toBe(before - 1);
    let lines = body<{ lines: Line[] }>(await verifyAdmin(p.sam.cookie, doc)).lines;
    expect(lines.find((l) => l.scope === ACME)).toMatchObject({ contained: false, reason: "beyond-head", label: "Beyond head" });
    expect(lines.find((l) => l.scope === OTHER)).toMatchObject({ contained: true, reason: "ok" });
    // ... and writes a different entry in its place: same number, another hash
    await store.audit(entry(ACME, "acme.rewritten"));
    lines = body<{ lines: Line[] }>(await verifyAdmin(p.sam.cookie, doc)).lines;
    expect(lines.find((l) => l.scope === ACME)).toMatchObject({ contained: false, reason: "hash-differs", label: "Differs" });
    // OTHER: the entry the checkpoint names is deleted, the head left alone
    const n = JSON.parse(doc).heads.find((h: { scope: string }) => h.scope === OTHER).n;
    const gone = store.auditLog.filter((x) => x.tenantId === OTHER && store.sealOfEntry(x)?.n === n); expect(gone).toHaveLength(1);
    store.auditLog.splice(store.auditLog.indexOf(gone[0]), 1);
    const b = body<{ intact: boolean; lines: Line[] }>(await verifyAdmin(p.sam.cookie, doc));
    expect(b.intact).toBe(false); expect(b.lines.find((l) => l.scope === OTHER)).toMatchObject({ contained: false, reason: "missing", label: "Missing" });
    expect(log("adminlog.checkpoint.verified").at(-1)!.target).toMatch(/1 of 3 scope\(s\) intact; 1 missing, 1 hash-differs: acme-eu, globex-eu$/);
    // a company closed and deleted at the end of its contract: its chain is gone
    store.heads.delete(OTHER); dir.companies.get(OTHER)!.status = "Closed";
    expect(body<{ lines: Line[] }>(await verifyAdmin(p.sam.cookie, doc)).lines.find((l) => l.scope === OTHER)).toMatchObject({ contained: false, reason: "no-chain", label: "Deleted" });
  });

  it("an entry before the head that was changed is reported even though the head is still there", async () => {
    const p = await people(); await cron(); const doc = JSON.stringify(stored("2027-01-15"));
    const first = store.auditLog.find((x) => x.tenantId === ACME && x.action === "acme.test.0")!; first.target = "rewritten by the owner";
    expect(body<{ lines: Line[] }>(await verifyAdmin(p.sam.cookie, doc)).lines.find((l) => l.scope === ACME)).toMatchObject({ contained: false, reason: "broken-before", label: "Broken" });
  });
});

describe("a company admin checks a signed checkpoint (Chain integrity)", () => {
  const check = (cookie: string, checkpoint: unknown) => call("POST", "ws/auditlog/checkpoint", { checkpoint }, cookie);
  it("checks only the company's own line and never returns the others", async () => {
    const p = await people(); await cron(); const doc = stored("2027-01-15")!; const mine = doc.heads.find((h) => h.scope === ACME)!;
    const r = await check(p.jordan.cookie, JSON.stringify(doc)); expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ valid: true, intact: true, kid: doc.kid, line: { companyRef: "acme-eu", n: mine.n, hash: mine.hash, contained: true, reason: "ok", label: "Intact" } });
    const text = JSON.stringify(r.body);
    for (const h of doc.heads.filter((x) => x.scope !== ACME)) { expect(text).not.toContain(h.hash); expect(text).not.toContain(h.companyRef); }
    expect(text).not.toContain(OTHER); expect(text).not.toMatch(/"heads"|"lines"/);
    const e = store.auditLog.filter((x) => x.action === "auditlog.checkpoint.verified"); expect(e).toHaveLength(1);
    expect(e[0].tenantId).toBe(ACME); expect(e[0].target).toMatch(new RegExp(`signature valid; entry ${mine.n} intact$`));
    expect(e[0].target).not.toMatch(/globex/);
  });

  it("reports a rewritten company chain, refuses a tampered or foreign document, and is for company admins only", async () => {
    const p = await people(); await cron(); const doc = stored("2027-01-15")!;
    const keep = store.auditLog.filter((x) => !(x.tenantId === ACME && x.action === "acme.test.2")); store.auditLog.length = 0; store.auditLog.push(...keep); store.truncateAudit(keep.length);
    await store.audit(entry(ACME, "acme.rewritten"));
    expect(body<{ intact: boolean; line: { reason: string } }>(await check(p.jordan.cookie, JSON.stringify(doc)))).toMatchObject({ intact: false, line: { reason: "hash-differs" } });
    // another company's line is not this company's business: changing it breaks the signature, so the whole document is refused
    const tampered = { ...doc, heads: doc.heads.map((h) => (h.scope === OTHER ? { ...h, n: h.n + 1 } : h)) };
    expect(await check(p.jordan.cookie, JSON.stringify(tampered)).then((r) => r.body)).toMatchObject({ valid: false, reason: "bad-signature" });
    expect(await check(p.jordan.cookie, JSON.stringify(signDoc({ ...unsigned(doc), kid: kidOf(keyX.publicKey) }, keyX.privateKey))).then((r) => r.body)).toMatchObject({ valid: false, reason: "unknown-key" });
    expect((await check(p.priya.cookie, JSON.stringify(doc))).status).toBe(403); // an employee
    expect((await check(p.sam.cookie, JSON.stringify(doc))).status).toBe(403); // platform staff use the Admin Console
  });

  it("a document without the company's line says so", async () => {
    const p = await people(); await cron(); const doc = stored("2027-01-15")!;
    const without = signDoc({ ...unsigned(doc), heads: doc.heads.filter((h) => h.scope !== ACME) }, keyA.privateKey);
    expect((await check(p.jordan.cookie, JSON.stringify(without))).body).toMatchObject({ valid: true, line: null, intact: false, message: expect.stringMatching(/no line for your company/) });
  });
});
