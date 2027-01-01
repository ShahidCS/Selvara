import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { testAuthenticator, type TestKey } from "./passkeyHelper";

/* Security batch 3 of docs/rbac-gap-report.md through `handle`, as /api runs them, against the in-memory stand-ins (the database half of each
   fix is proven in tests/db): GAP-084, a fresh passkey assertion with user verification before an elevation; GAP-069, the chain's head in
   every export and package, verification against the head, and an exported head checked later. Synthetic people and companies only; the
   passkeys are WebCrypto keys made for the test. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T,>(r: Res) => r.body as T;
/** WS3: the audit log's exports need a fresh step-up (an authenticator code with the password), used once. */
const su = async (email: string, cookie: string) => body<{ token: string }>(await call("POST", "me/step-up", { purpose: "export:auditlog", method: "totp", password: PW, code: await code(email) }, cookie)).token;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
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
/** A company member or support account: password and an authenticator app. */
async function member(email: string, role: string, name: string) {
  const id = await person(email, role, name);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  return { id, cookie: cookieOf(v) };
}
/** A platform super admin: the first sign-in registers the passkey; `again` signs in once more with it (a second session). */
async function superAdmin(email: string, name: string) {
  const id = await person(email, "super", name); const key = await testAuthenticator(RP, ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  const again = async () => {
    const s2 = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
    return cookieOf(await call("POST", "auth/sign-in/passkey", { ticket: s2.ticket, assertion: await key.assert(s2.challenge) }));
  };
  return { id, cookie: cookieOf(res), key, again };
}
const FORM = { reason: "Customer onboarding for a new contract", ticket: "OPS-101", minutes: 30 };
const challenge = async (cookie: string) => body<{ challenge: string; rpId: string; allow: string[] }>(await call("POST", "admin/elevation/challenge", {}, cookie));
const elevate = (cookie: string, assertion?: unknown, form = FORM) => call("POST", "admin/elevation", { ...form, ...(assertion ? { assertion } : {}) }, cookie);
const elevated = async (cookie: string) => body<{ elevation: unknown }>(await call("GET", "admin/elevation", {}, cookie)).elevation;
const signed = async (k: TestKey, cookie: string, o?: Parameters<TestKey["assert"]>[1]) => k.assert((await challenge(cookie)).challenge, o);

describe("an elevation belongs to the session that started it (phase 4a, migration 0039)", () => {
  it("another session of the same person is not elevated, cannot change anything, and cannot start a second one", async () => {
    const sent: { to: string; subject: string }[] = []; d.mail = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    await superAdmin("erin@platform.example", "Erin Hale"); // the other super admin is told
    expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie))).status).toBe(200);
    const other = await dana.again(); // the same person, a second session
    expect(await elevated(other)).toBeNull();
    expect(body<{ elsewhere: boolean }>(await call("GET", "admin/elevation", {}, other)).elsewhere).toBe(true);
    const r = await call("POST", "admin/companies", { ref: "beta-co", name: "Beta Test Co", adminEmail: "first@beta.example" }, other);
    expect(r.status).toBe(403); expect(err(r)).toBe("Elevate to make changes.");
    const second = await elevate(other, await signed(dana.key, other));
    expect(second.status).toBe(409); expect(err(second)).toBe("You are elevated in another session. End that elevation on Elevated Access, then elevate here.");
    expect(await elevated(dana.cookie)).toBeTruthy(); // the first session keeps it
    expect(sent.filter((m) => m.to === "erin@platform.example").map((m) => m.subject)).toEqual(["Selvara: Dana Whitfield elevated (ticket OPS-101)"]);
    expect(sent.some((m) => m.to === "dana@platform.example")).toBe(false); // never the person who elevated
    // the same person ends it from the other session, audited, and can then elevate there
    expect((await call("POST", "admin/elevation/end", {}, other)).status).toBe(204);
    expect(log("platform.elevation.ended").at(-1)).toMatchObject({ actor: "Dana Whitfield", target: "ended early" }); expect(await elevated(dana.cookie)).toBeNull();
    expect((await elevate(other, await signed(dana.key, other))).status).toBe(200);
  });
  it("ends with that session: signed out from another one, or idle too long, it is recorded and a new one can start", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const erin = await superAdmin("erin@platform.example", "Erin Hale");
    expect((await elevate(erin.cookie, await signed(erin.key, erin.cookie))).status).toBe(200);
    expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie), { ...FORM, minutes: 60 })).status).toBe(200);
    const other = await dana.again(); expect((await call("POST", "me/sessions/revoke-others", {}, other)).status).toBe(200);
    expect(log("platform.elevation.ended")).toEqual([expect.objectContaining({ actor: "System", tenantId: null, target: expect.stringMatching(/^Dana Whitfield: the session that started it ended \(started .*; ticket OPS-101\)$/) })]);
    expect((await elevate(other, await signed(dana.key, other), { ...FORM, minutes: 60 })).status).toBe(200);
    clock += 16 * 60_000; // that session is idle for more than 15 minutes and nobody comes back to it
    const third = await dana.again(); expect(body<{ elsewhere: boolean }>(await call("GET", "admin/elevation", {}, third)).elsewhere).toBe(false);
    expect(log("platform.elevation.ended")).toHaveLength(2); expect((await elevate(third, await signed(dana.key, third))).status).toBe(200);
  });
  it("ending it never gives anybody an elevation, and touches nobody else's", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const erin = await superAdmin("erin@platform.example", "Erin Hale");
    expect((await elevate(erin.cookie, await signed(erin.key, erin.cookie))).status).toBe(200);
    await call("POST", "admin/elevation/end", {}, dana.cookie); await call("POST", "me/sessions/revoke-others", {}, dana.cookie);
    expect(await elevated(erin.cookie)).toBeTruthy(); expect(await elevated(dana.cookie)).toBeNull(); expect(log("platform.elevation.ended")).toEqual([]);
  });
});

describe("an elevation needs a fresh passkey assertion with user verification (GAP-084)", () => {
  it("is refused without one, and starts with one, recording that the passkey was given", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    const r = await elevate(dana.cookie);
    expect(r.status).toBe(403); expect(err(r)).toBe("Confirm with your passkey to elevate.");
    expect(await elevated(dana.cookie)).toBeNull(); expect(log("platform.elevation.started")).toHaveLength(0);
    const ch = await challenge(dana.cookie);
    expect(ch.rpId).toBe(RP); expect(ch.allow).toEqual([dana.key.id]);
    const ok = await elevate(dana.cookie, await dana.key.assert(ch.challenge));
    expect(ok.status).toBe(200); expect(await elevated(dana.cookie)).toBeTruthy();
    expect(log("platform.elevation.started")[0].target).toMatch(/^30 minutes; ticket OPS-101; reason: Customer onboarding for a new contract; passkey confirmed with user verification \(Chrome on Linux, \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\); this session only$/);
  });
  it("the challenge is used once: a replayed assertion is refused and recorded", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    const a = await signed(dana.key, dana.cookie);
    expect((await elevate(dana.cookie, a)).status).toBe(200);
    expect((await call("POST", "admin/elevation/end", {}, dana.cookie)).status).toBe(204);
    const again = await elevate(dana.cookie, a);
    expect(again.status).toBe(403); expect(err(again)).toBe("Your passkey could not be verified. Try again.");
    expect(log("platform.elevation.refused").map((x) => x.target)).toEqual(["passkey step-up not accepted (no live challenge for this session); ticket OPS-101"]);
    expect(await elevated(dana.cookie)).toBeNull();
  });
  it("expires after 2 minutes, and one try uses it up", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    const late = await signed(dana.key, dana.cookie); clock += 2 * 60_000 + 1;
    expect((await elevate(dana.cookie, late)).status).toBe(403);
    const ch = await challenge(dana.cookie);
    expect((await elevate(dana.cookie, await dana.key.assert(ch.challenge, { flags: 0x01 }))).status).toBe(403); // present, not verified
    expect((await elevate(dana.cookie, await dana.key.assert(ch.challenge))).status).toBe(403); // the failed try used the challenge
    expect(await elevated(dana.cookie)).toBeNull();
    expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie))).status).toBe(200);
  });
  it("is bound to the session, the person's own passkey, this site and the elevation purpose", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const other = await dana.again(); // Dana's second session
    const ch = await challenge(other);
    expect((await elevate(dana.cookie, await dana.key.assert(ch.challenge))).status).toBe(403); // asked in one session, given in another
    expect((await elevate(ravi.cookie, await signed(dana.key, ravi.cookie))).status).toBe(403); // someone else's passkey
    expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie, { rp: "evil.example" }))).status).toBe(403);
    expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie, { type: "webauthn.create" }))).status).toBe(403);
    // a challenge issued for another purpose (adding a passkey, or a sign-in) is not one for an elevation
    expect((await call("POST", "me/reauth", { password: PW }, dana.cookie)).status).toBe(204);
    const add = body<{ challenge: string }>(await call("POST", "me/passkeys/options", {}, dana.cookie)).challenge;
    expect((await elevate(dana.cookie, await dana.key.assert(add))).status).toBe(403);
    const signIn = body<{ challenge: string }>(await call("POST", "auth/sign-in", { email: "dana@platform.example", password: PW })).challenge;
    expect((await elevate(dana.cookie, await dana.key.assert(signIn))).status).toBe(403);
    expect(log("platform.elevation.started")).toHaveLength(0); expect(log("platform.elevation.refused").length).toBeGreaterThanOrEqual(7);
    expect((await elevate(other, await signed(dana.key, other))).status).toBe(200); // the right session, passkey, site and purpose
  });
  it("support never gets a challenge; a bad form is refused before the challenge is used", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes"); const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
    expect((await call("POST", "admin/elevation/challenge", {}, sam.cookie)).status).toBe(403);
    expect((await elevate(sam.cookie, { id: "x", authenticatorData: "x", clientDataJSON: "x", signature: "x" })).status).toBe(403);
    const ch = await challenge(dana.cookie);
    expect((await elevate(dana.cookie, await dana.key.assert(ch.challenge), { ...FORM, ticket: "ops 1" })).status).toBe(400);
    expect((await elevate(dana.cookie, await dana.key.assert(ch.challenge))).status).toBe(200);
  });
});

type Head = { scope: string; n: number; hash: string; at: string };
type Check = { intact: boolean; firstBad: number | null; reason: string | null; entries: number; head: { n: number; hash: string }; anchor?: { contained: boolean; reason: string } };
/** Owner decision 2026-12-05: the log's export is asked for, a second elevated super admin approves it, and the asker downloads it once. */
async function exportLog(asker: string, day: string) {
  const dana = await superAdmin("dana@platform.example", "Dana Whitfield");
  expect((await elevate(dana.cookie, await signed(dana.key, dana.cookie))).status).toBe(200);
  const q = await call("POST", "admin/audit/export-requests", { what: "log", from: day, to: day, reason: "Keep the chain head for a later check" }, asker); expect(q.status).toBe(202);
  const id = body<{ id: string }>(q).id;
  expect((await call("POST", `admin/approvals/${id}/approve`, { reason: "Checked the range and the reason" }, dana.cookie)).status).toBe(200);
  const r = await call("POST", `admin/audit/export-requests/${id}/download`, {}, asker); expect(r.status).toBe(200);
  return body<{ entries: unknown[]; chainHead: Head }>(r);
}
describe("the platform chain's head goes out with exports and is checked (GAP-069)", () => {
  it("the export carries the head; verify checks the newest entry against it and an exported head is checked later", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    for (let i = 0; i < 5; i++) await store.audit({ at: clock + i, actor: "Platform job", action: "platform.test.entry", target: `#${i}`, cat: "System", space: "admin", ip: "system" });
    const day = new Date(clock).toISOString().slice(0, 10);
    const ex = await exportLog(sam.cookie, day);
    expect(ex.chainHead).toMatchObject({ scope: "platform", n: expect.any(Number), hash: expect.stringMatching(/^[0-9a-f]{64}$/), at: expect.stringMatching(/Z$/) });
    const head = { n: ex.chainHead.n, hash: ex.chainHead.hash };
    const v = body<Check>(await call("POST", "admin/audit/verify", { expectedHead: head }, sam.cookie));
    expect(v).toMatchObject({ intact: true, firstBad: null, anchor: { contained: true, reason: "ok" } });
    expect(log("adminlog.chain.verified")[0].target).toMatch(/^intact, \d+ entries; exported head \(entry \d+, [0-9a-f]{12}…\) still in the chain$/);
    expect((await call("POST", "admin/audit/verify", { expectedHead: { n: 1, hash: "xyz" } }, sam.cookie)).status).toBe(400);
    // a database owner removes the newest platform entries and leaves the head: verification says so
    const platform = store.auditLog.filter((x) => !x.tenantId); const n = platform.length;
    for (const x of platform.slice(-3)) store.auditLog.splice(store.auditLog.indexOf(x), 1);
    const broken = body<Check>(await call("POST", "admin/audit/verify", {}, sam.cookie));
    expect(broken).toMatchObject({ intact: false, firstBad: n - 2, reason: "head-ahead" });
    expect(body<{ verified: boolean; firstBad: number }>(await call("GET", "admin/audit", {}, sam.cookie))).toMatchObject({ verified: false, firstBad: n - 2 });
  });
  it("an exported head finds a chain rewritten together with its head, which verification alone cannot", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Hayes");
    const day = new Date(clock).toISOString().slice(0, 10);
    const head = (await exportLog(sam.cookie, day)).chainHead;
    // remove every platform entry from the exported head on, rewind the head, and write different entries in their place
    const platform = store.auditLog.filter((x) => !x.tenantId);
    for (const x of platform.slice(head.n - 1)) store.auditLog.splice(store.auditLog.indexOf(x), 1);
    store.heads.set("platform", head.n > 1 ? { n: head.n - 1, hash: store.sealOfEntry(platform[head.n - 2])!.hash } : { n: 0, hash: "0".repeat(64) });
    const short = body<Check>(await call("POST", "admin/audit/verify", { expectedHead: { n: head.n, hash: head.hash } }, sam.cookie));
    expect(short.firstBad).toBeNull(); expect(short.anchor).toMatchObject({ contained: false, reason: "beyond-head" });
    await store.audit({ at: clock, actor: "Someone", action: "platform.rewritten", target: "x", cat: "System", space: "admin", ip: "system" });
    const v = body<Check>(await call("POST", "admin/audit/verify", { expectedHead: { n: head.n, hash: head.hash } }, sam.cookie));
    expect(v.firstBad).toBeNull(); // the rewritten chain verifies on its own
    expect(v).toMatchObject({ intact: false, anchor: { contained: false, reason: "hash-differs" } });
  });
});

describe("the company chain's head goes out with every export, package and engagement report (GAP-069)", () => {
  it("JSON and CSV exports, the evidence package and the report carry it; verify takes it back", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    const json = body<{ content: string; chainHead: Head }>(await call("POST", "ws/auditlog/exports", { format: "json", stepUp: await su("jordan@acme.example", jordan.cookie) }, jordan.cookie));
    const parsed = JSON.parse(json.content) as { chainHead: Head; entries: { seq: number; hash: string }[] };
    expect(parsed.chainHead).toEqual(json.chainHead); expect(parsed.chainHead).toMatchObject({ scope: ACME, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(parsed.entries.find((e) => e.seq === parsed.chainHead.n)?.hash).toBe(parsed.chainHead.hash); // the newest exported entry is the head
    const csv = body<{ content: string }>(await call("POST", "ws/auditlog/exports", { format: "csv", stepUp: await su("jordan@acme.example", jordan.cookie) }, jordan.cookie)).content.split("\r\n");
    expect(csv[0]).toBe("chain_n,at,actor,action,target,cat,hash,prev_hash,hash_v,pii_hash,redacted");
    expect(csv[csv.length - 1]).toMatch(/^# chain head: scope [0-9a-f-]{36}, entry \d+, hash [0-9a-f]{64}, recorded \d{4}-/);
    const pkg = JSON.parse(body<{ content: string }>(await call("POST", "ws/auditlog/packages", { stepUp: await su("jordan@acme.example", jordan.cookie) }, jordan.cookie)).content) as { manifest: { chainHead: Head; firstBad: number | null } };
    expect(pkg.manifest.chainHead).toMatchObject({ scope: ACME, n: expect.any(Number), hash: expect.stringMatching(/^[0-9a-f]{64}$/) }); expect(pkg.manifest.firstBad).toBeNull();
    const { id } = body<{ id: string }>(await call("POST", "ws/audits", { name: "Internal GDPR review" }, owen.cookie));
    const report = body<{ content: string }>(await call("POST", `ws/audits/${id}/report`, {}, owen.cookie)).content;
    expect(report).toMatch(/Company audit log chain head: entry \d+, SHA-256 [0-9a-f]{64}, recorded /);
    const ok = body<Check>(await call("POST", "ws/auditlog/verify", { expectedHead: { n: parsed.chainHead.n, hash: parsed.chainHead.hash } }, jordan.cookie));
    expect(ok).toMatchObject({ intact: true, anchor: { contained: true } });
    expect(log("auditlog.chain.verified")[0].target).toMatch(/still in the chain$/);
    expect((await call("POST", "ws/auditlog/verify", { expectedHead: { n: "two", hash: parsed.chainHead.hash } }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/auditlog/verify", { expectedHead: { n: 1, hash: parsed.chainHead.hash } }, owen.cookie)).status).toBe(403); // admins only, as before
  });
  it("removing the company's newest entries is reported, and the exported head is no longer found", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const head = body<{ chainHead: Head }>(await call("POST", "ws/auditlog/exports", { format: "json", stepUp: await su("jordan@acme.example", jordan.cookie) }, jordan.cookie)).chainHead;
    const mine = store.auditLog.filter((x) => x.tenantId === ACME);
    for (const x of mine.slice(head.n - 1)) store.auditLog.splice(store.auditLog.indexOf(x), 1); // the exported head and everything after it
    const v = body<Check>(await call("POST", "ws/auditlog/verify", { expectedHead: { n: head.n, hash: head.hash } }, jordan.cookie));
    expect(v).toMatchObject({ intact: false, firstBad: head.n, reason: "head-ahead", anchor: { contained: false, reason: "missing" } });
    expect(log("auditlog.chain.verified").at(-1)!.target).toMatch(/^BROKEN: the newest entries are missing .*NOT in the chain: there is no entry/);
  });
});
