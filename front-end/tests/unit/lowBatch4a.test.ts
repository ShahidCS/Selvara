import { fmtUtc } from "@/lib/elevation";
import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { applyMfaReset } from "@/server/ws/people";
import { removePasskeysOnReset } from "@/server/mfaReset";
import { NO_OWNER_WHY } from "@/server/ws/risk";
import type { Deps } from "@/server/types";
import { PASSKEY_NEEDS_APP } from "@/lib/accountSecurity";
import { totpAt } from "@/lib/totp";
import { testAuthenticator, type TestKey } from "./passkeyHelper";

/* Low findings, batch 4a, through `handle`, as /api runs it, against the in-memory stand-ins:
   - GAP-076 (owner's decision "Either one", 2026-12-05): anyone but a platform super admin may add passkeys, and at sign-in a passkey OR an
     authenticator code completes the second step. The authenticator app stays required (with its recovery codes); a platform super admin's
     passkey stays required and comes first. An MFA reset removes a member's passkeys with their apps.
   - GAP-035: an import sets an owner only when one member has that name and their role opens Risk or My Work (create's rule).
   - GAP-057: a vendor questionnaire sent to a member is read and answered only while that member's role is still Vendor.
   Synthetic people, companies and addresses only; the passkeys are WebCrypto keys made for the test. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
const IP = "198.51.100.7";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store) } as Deps;
});
type Jar = Record<string, string>;
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: Jar = {}): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: IP, cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
const jar = (r: Res): Jar => ({ [COOKIE]: r.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] });
const body = <T,>(r: Res) => r.body as T;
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
/** A company member or a support account: the first sign-in adds an authenticator app. */
async function member(email: string, role: string, name: string) {
  const id = await person(email, role, name);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  return { id, email, c: jar(await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) })) };
}
/** Adds a passkey from Your account (the password was confirmed at sign-in, within 5 minutes). */
async function addPasskey(c: Jar): Promise<TestKey> {
  const key = await testAuthenticator(RP, ORIGIN);
  const o = await call("POST", "me/passkeys/options", {}, c); expect(o.status).toBe(200);
  expect((await call("POST", "me/passkeys", key.register(body<{ challenge: string }>(o).challenge), c)).status).toBe(204);
  return key;
}
type Step = { step: string; ticket: string; method?: string; passkey?: { challenge: string; rpId: string; allow: string[] } };
const signIn = async (email: string) => body<Step>(await call("POST", "auth/sign-in", { email, password: PW }));
const signedIn = (detail: string) => log("auth.signed_in").filter((x) => x.target.startsWith(detail));

describe("GAP-076: a passkey or an authenticator code completes a member's second step", () => {
  it("without a passkey nothing changes; once one is added, the passkey alone signs the member in", async () => {
    const erin = await member("erin@acme.example", "employee", "Erin Test");
    const before = await signIn(erin.email);
    expect(before).toMatchObject({ step: "mfa", method: "totp" }); expect(before.passkey).toBeUndefined();
    // a ticket that offered no passkey takes none
    expect((await call("POST", "auth/sign-in/passkey", { ticket: before.ticket, assertion: { id: "x", authenticatorData: "", clientDataJSON: "", signature: "" } })).status).toBe(400);

    const key = await addPasskey(erin.c);
    expect(log("auth.passkey.added").map((x) => [x.actorId, x.tenantId])).toEqual([[erin.id, ACME]]);
    const sec = body<{ passkeys: { id: string }[]; passkeyRequired: boolean }>(await call("GET", "me/security", {}, erin.c));
    expect(sec.passkeys.map((k) => k.id)).toEqual([key.id]); expect(sec.passkeyRequired).toBe(false);

    const st = await signIn(erin.email);
    expect(st).toMatchObject({ step: "mfa", method: "totp", passkey: { rpId: RP, allow: [key.id] } });
    const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, assertion: await key.assert(st.passkey!.challenge) });
    expect(res.status).toBe(200); expect(body<{ roleId: string }>(res).roleId).toBe("employee");
    expect((await call("GET", "auth/session", {}, jar(res))).status).toBe(200);
    expect(signedIn("Signed in with a passkey")).toHaveLength(1);
    // the ticket is used up: the same assertion, or a code, cannot sign in again with it
    expect((await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, assertion: await key.assert(st.passkey!.challenge) })).status).toBe(400);
    expect((await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await code(erin.email) })).status).toBe(400);
  });

  it("the authenticator code and a recovery code still work on a step that offered the passkey", async () => {
    const erin = await member("erin@acme.example", "employee", "Erin Test"); await addPasskey(erin.c);
    const st = await signIn(erin.email); expect(st.passkey).toBeTruthy();
    expect((await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await code(erin.email) })).status).toBe(200);
    expect(signedIn("Signed in with an authenticator code")).toHaveLength(1); // the first sign-in added the app ("a newly added authenticator app")
    const codes = body<{ codes: string[] }>(await call("POST", "me/recovery-codes", {}, erin.c)).codes;
    const st2 = await signIn(erin.email);
    expect((await call("POST", "auth/sign-in/verify", { ticket: st2.ticket, code: codes[0], recovery: true })).status).toBe(200);
    expect(signedIn("Signed in with a recovery code")).toHaveLength(1);
  });

  it("a wrong passkey counts as a wrong second step, a registration is refused, and the code still works after", async () => {
    const erin = await member("erin@acme.example", "employee", "Erin Test"); const key = await addPasskey(erin.c);
    const other = await testAuthenticator(RP, ORIGIN);
    const st = await signIn(erin.email);
    const forged = await other.assert(st.passkey!.challenge);
    expect(body<{ error: string }>(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, assertion: { ...forged, id: key.id } }))).toEqual({ error: "That code is not correct." });
    expect(body<{ error: string }>(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, assertion: await key.assert("another-challenge") }))).toEqual({ error: "That code is not correct." });
    // a member's code step never registers a passkey (only a super admin's first sign-in does)
    expect((await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: other.register(st.passkey!.challenge) })).status).toBe(400);
    expect((await store.passkeysOf(erin.id)).map((k) => k.id)).toEqual([key.id]);
    expect(store.notices.filter((n) => n.userId === erin.id && n.text.startsWith("Someone entered your correct password")).length).toBe(1);
    expect((await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await code(erin.email) })).status).toBe(200); // 3 of 5 tries used
    expect(log("auth.signed_in")).toHaveLength(2);
  });

  it("Platform Support (not a super admin) may use a passkey instead of the code too", async () => {
    const sam = await member("sam@platform.example", "support", "Sam Test"); const key = await addPasskey(sam.c);
    const st = await signIn(sam.email); expect(st.passkey?.allow).toEqual([key.id]);
    expect((await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, assertion: await key.assert(st.passkey!.challenge) })).status).toBe(200);
  });

  it("a platform super admin's passkey stays required and first; their code step after it takes no passkey", async () => {
    const id = await person("dana@platform.example", "super", "Dana Test"); const key = await testAuthenticator(RP, ORIGIN);
    const first = body<Step & { challenge: string; register: boolean }>(await call("POST", "auth/sign-in", { email: "dana@platform.example", password: PW }));
    expect(first).toMatchObject({ step: "passkey", register: true });
    const c = jar(await call("POST", "auth/sign-in/passkey", { ticket: first.ticket, register: key.register(first.challenge) }));
    // an authenticator app added as an extra step after the passkey
    const addRes = await call("POST", "me/authenticators", { password: PW, label: "Backup" }, c); expect(addRes.status, JSON.stringify(addRes.body)).toBe(200);
    const add = body<{ secret: string }>(addRes);
    const ver = await call("POST", "me/authenticators/verify", { code: await totpAt(add.secret, clock) }, c); expect(ver.status, JSON.stringify(ver.body)).toBe(200);
    clock += 31_000;
    const st = body<Step & { challenge: string }>(await call("POST", "auth/sign-in", { email: "dana@platform.example", password: PW }));
    expect(st.step).toBe("passkey"); expect(st.passkey).toBeUndefined();
    const after = body<Step>(await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, assertion: await key.assert(st.challenge) }));
    expect(after).toMatchObject({ step: "mfa", method: "totp" }); expect(after.passkey).toBeUndefined();
    // the code is still needed: a second passkey assertion on that ticket is refused
    expect((await call("POST", "auth/sign-in/passkey", { ticket: after.ticket, assertion: await key.assert(st.challenge) })).status).toBe(400);
    expect((await call("POST", "auth/sign-in/verify", { ticket: after.ticket, code: await totpAt(add.secret, clock) })).status).toBe(200);
    expect(id).toBeTruthy();
  });

  it("the authenticator app stays required: without one, adding a passkey is refused", async () => {
    const erin = await member("erin@acme.example", "employee", "Erin Test");
    const o = await call("POST", "me/passkeys/options", {}, erin.c); expect(o.status).toBe(200); // a challenge issued while the app was there
    await auth.resetMfa(erin.id); // the app went (an MFA reset), the session not yet
    expect(body<{ error: string }>(await call("POST", "me/passkeys/options", {}, erin.c))).toEqual({ error: PASSKEY_NEEDS_APP });
    const key = await testAuthenticator(RP, ORIGIN);
    const res = await call("POST", "me/passkeys", key.register(body<{ challenge: string }>(o).challenge), erin.c);
    expect(res.status).toBe(409); expect(body<{ error: string }>(res).error).toBe(PASSKEY_NEEDS_APP);
    expect(await store.passkeysOf(erin.id)).toEqual([]);
    expect(log("auth.passkey.added")).toHaveLength(0);
  });

  it("removing a member's last passkey is allowed (their app remains); a member's sign-in then offers none", async () => {
    const erin = await member("erin@acme.example", "employee", "Erin Test"); const key = await addPasskey(erin.c);
    expect((await call("DELETE", `me/passkeys/${encodeURIComponent(key.id)}`, {}, erin.c)).status).toBe(204);
    expect((await signIn(erin.email)).passkey).toBeUndefined();
  });

  it("a passkey has the name the person gives it, else its device; equal names are numbered; the notice and the audit entry name the one removed", async () => {
    const erin = await member("erin@acme.example", "employee", "Erin Test");
    const add = async (label?: string) => { const key = await testAuthenticator(RP, ORIGIN); const o = body<{ challenge: string }>(await call("POST", "me/passkeys/options", {}, erin.c));
      expect((await call("POST", "me/passkeys", { ...key.register(o.challenge), ...(label === undefined ? {} : { label }) }, erin.c)).status).toBe(204); return key; };
    await add(); await add("  "); const named = await add("<Work> key"); await add("Work key"); await add("k".repeat(60));
    const labels = (await store.passkeysOf(erin.id)).map((k) => k.label); const [dev] = labels;
    expect(labels).toEqual([dev, `${dev} (2)`, "Work key", "Work key (2)", "k".repeat(40)]);
    expect((await call("DELETE", `me/passkeys/${encodeURIComponent(named.id)}`, {}, erin.c)).status).toBe(204);
    const added = fmtUtc((await store.passkeysOf(erin.id))[0].createdAt);
    expect(store.notices.filter((n) => n.userId === erin.id).map((n) => n.text)).toEqual(expect.arrayContaining(["A passkey was added to your account (Work key).", `The passkey "Work key", added ${added}, was removed from your account.`]));
    expect(log("auth.passkey.removed").at(-1)!.target).toBe(`Passkey removed · Work key, added ${added}`);
    expect(log("auth.passkey.added").map((x) => x.target)).toContain("Passkey added · Work key (2)");
  });

  /** A company's own MFA reset through People: asked by one admin, approved by the named other one (the real decision and its unit of work). */
  const companyReset = async (asker: Jar, approver: { id: string; c: Jar }, personId: string) => {
    const a = await call("POST", `ws/people/${personId}/mfa-reset`, { checks: [true, true, true], reason: "Lost authenticator device", reasonText: "Phone lost on a trip", ticket: "SEC-12", approverId: approver.id }, asker);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const res = await call("POST", `ws/approvals/${body<{ id: string }>(a).id}/approve`, { reason: "Identity confirmed by call-back" }, approver.c);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  it("a company's MFA reset removes a member's passkeys with their apps; their next sign-in adds an app and offers no passkey", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const erin = await member("erin@acme.example", "employee", "Erin Test"); await addPasskey(erin.c);
    await companyReset(jordan.c, casey, erin.id);
    expect(await store.passkeysOf(erin.id)).toEqual([]);
    expect(await auth.mfaEnrolled(erin.id)).toBe(false);
    expect((await call("GET", "auth/session", {}, erin.c)).status).toBe(401); // every session ended
    const st = await signIn(erin.email); expect(st.step).toBe("enroll"); expect(st.passkey).toBeUndefined();
  });

  it("a platform super admin's passkeys are never removed by a company's reset, even if an operator also made them a member", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const dana = await person("dana@platform.example", "super", "Dana Test"); dir.addMember(ACME, dana, "employee"); // not possible in the app
    await store.insertPasskey({ id: "pk-dana", userId: dana, publicKey: "x", signCount: 0, createdAt: clock, label: "Security key" });
    auth.users.get(dana)!.factors.push({ id: "app-dana", secret: "JBSWY3DPEHPK3PXP", verified: true, lastStep: -1, label: "Backup", createdAt: clock }); // their extra app
    await companyReset(jordan.c, casey, dana);
    expect(await auth.mfaEnrolled(dana)).toBe(false); // the app went, as before
    expect((await store.passkeysOf(dana)).map((k) => k.id)).toEqual(["pk-dana"]);
    expect(await removePasskeysOnReset(d, dana, true)).toBe(0);
    expect(await applyMfaReset(d, dana, true, "Acme Test Co")).toBeUndefined(); // the flag is read before the unit of work and passed in
    expect((await store.passkeysOf(dana)).map((k) => k.id)).toEqual(["pk-dana"]);
  });
});

/** A company admin imports rows (only new risks: applied at once). */
const importRows = (c: Jar, rows: Record<string, unknown>[], fileName = "register.csv") => call("POST", "ws/risks/import", { fileName, scale: "1-5", rows }, c);
const risks = async (c: Jar) => body<{ risks: { id: string; title: string; owner: string; ownerId: string }[] }>(await call("GET", "ws/data/risk", {}, c)).risks;
const row = (id: string, title: string, owner: string) => ({ id, title, cat: "Operational", owner, l: 3, i: 3, rl: 2, ri: 2, treat: "Mitigate" });

describe("GAP-035: an import sets an owner only when that member's role can work on risks", () => {
  it("an Employee (My Work) and an Analyst are set; a Vendor contact, an External Auditor, an unknown name and a shared name are not", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const erin = await person("erin@acme.example", "employee", "Erin Test"); const ana = await person("ana@acme.example", "analyst", "Ana Test");
    await person("vic@vendor.example", "vendor", "Vic Contact"); await person("aud@audit.example", "auditor", "Alex Auditor");
    await person("pat1@acme.example", "employee", "Pat Same"); await person("pat2@acme.example", "employee", "Pat Same");
    const res = await importRows(jordan.c, [row("", "Laptop theft", "erin test"), row("", "Model drift", "Ana Test"), row("", "Supplier outage", "Vic Contact"),
      row("", "Audit scope gap", "Alex Auditor"), row("", "Key person risk", "Nobody Here"), row("", "Shared name", "Pat Same"), row("", "No owner named", "Unassigned")]);
    expect(res.status).toBe(200); expect(body(res)).toEqual({ nNew: 7, nUpd: 0, nNoOwner: 4 });
    const byTitle = Object.fromEntries((await risks(jordan.c)).map((r) => [r.title, r]));
    expect(byTitle["Laptop theft"]).toMatchObject({ owner: "Erin Test", ownerId: erin });
    expect(byTitle["Model drift"]).toMatchObject({ owner: "Ana Test", ownerId: ana });
    for (const t of ["Supplier outage", "Audit scope gap", "Key person risk", "Shared name", "No owner named"]) expect(byTitle[t]).toMatchObject({ owner: "Unassigned", ownerId: "" });
    expect(log("risk.register.imported").map((x) => x.target)).toEqual([`7 new, 0 updated (register.csv); 4 owners not set (${NO_OWNER_WHY}); score scale: 1 to 5, 0 scores converted`]);
  });

  it("an update applied after a second admin's approval checks the owner's role as it is then", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const erin = await person("erin@acme.example", "employee", "Erin Test"); const ana = await person("ana@acme.example", "analyst", "Ana Test");
    expect((await importRows(jordan.c, [row("", "Laptop theft", "Erin Test")])).status).toBe(200);
    const rk = (await risks(jordan.c))[0]; expect(rk.ownerId).toBe(erin);
    const staged = await importRows(jordan.c, [{ ...row(rk.id, "Laptop theft", "Ana Test"), l: 4 }], "update.csv");
    expect(body(staged)).toMatchObject({ staged: true, nUpd: 1 });
    dir.memberships.find((m) => m.userId === ana)!.role = "viewer"; // Ana moved to Viewer before the decision
    const decided = await call("POST", `ws/risk-imports/${body<{ approvalId: string }>(staged).approvalId}/approve`, { reason: "Checked against the board pack" }, casey.c);
    expect(decided.status).toBe(200); expect(body(decided)).toEqual({ nNew: 0, nUpd: 1, nNoOwner: 1 });
    expect((await risks(jordan.c))[0]).toMatchObject({ owner: "Erin Test", ownerId: erin }); // kept
    expect(log("risk.register.imported").at(-1)!.target).toBe(`0 new, 1 updated (update.csv); 1 owner not set (${NO_OWNER_WHY}); score scale: 1 to 5, 0 scores converted`);
  });
});

describe("GAP-057: a member answers a vendor questionnaire only while their role is Vendor", () => {
  it("a contact moved to Employee no longer sees, saves or submits it; moved back, they can", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const vic = await member("vic@vendor.example", "vendor", "Vic Contact");
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).vendors[0].id;
    expect((await call("POST", `ws/vendors/${vendorId}/questionnaire`, { contactId: vic.id }, jordan.c)).status).toBe(200);
    const vq = body<{ assigned: { id: string; questions: unknown[] }[] }>(await call("GET", "ws/data/questionnaires", {}, vic.c)).assigned[0];
    const answers = vq.questions.map(() => "Yes, documented");

    const m = dir.memberships.find((x) => x.userId === vic.id)!; m.role = "employee"; // Employee also opens Questionnaires
    const seen = log("vendor.questionnaire.viewed").length;
    expect(body<{ assigned: unknown[] }>(await call("GET", "ws/data/questionnaires", {}, vic.c)).assigned).toEqual([]);
    expect(log("vendor.questionnaire.viewed")).toHaveLength(seen); // nothing was opened
    for (const path of ["answers", "submit"]) {
      const res = await call("POST", `ws/vendor-questionnaires/${vq.id}/${path}`, { answers }, vic.c);
      expect(res.status).toBe(403); expect(body<{ error: string }>(res).error).toBe("Not permitted: answering a vendor questionnaire requires vendor.");
    }
    expect(log("vendor.questionnaire.draft_saved")).toHaveLength(0); expect(log("vendor.questionnaire.submitted")).toHaveLength(0);

    m.role = "vendor";
    expect((await call("POST", `ws/vendor-questionnaires/${vq.id}/submit`, { answers }, vic.c)).status).toBe(200);
    expect(log("vendor.questionnaire.submitted")).toHaveLength(1);
  });

  it("a Vendor who is not the contact still gets nothing", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const vic = await member("vic@vendor.example", "vendor", "Vic Contact");
    const val = await member("val@vendor.example", "vendor", "Val Other");
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).vendors[0].id;
    await call("POST", `ws/vendors/${vendorId}/questionnaire`, { contactId: vic.id }, jordan.c);
    const vq = body<{ assigned: { id: string }[] }>(await call("GET", "ws/data/questionnaires", {}, vic.c)).assigned[0];
    expect(body<{ assigned: unknown[] }>(await call("GET", "ws/data/questionnaires", {}, val.c)).assigned).toEqual([]);
    expect((await call("POST", `ws/vendor-questionnaires/${vq.id}/answers`, { answers: ["x"] }, val.c)).status).toBe(404);
  });
});
