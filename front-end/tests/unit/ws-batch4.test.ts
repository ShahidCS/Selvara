import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Mailer, MailMessage } from "@/server/mail";
import { VCOOKIE } from "@/server/visitor";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* Security batch 4 of docs/rbac-gap-report.md through `handle`, against the in-memory stand-ins and a stand-in mailer (nothing leaves the
   test): GAP-055, vendor portal contacts give an authenticator code (added at their first sign-in) before any questionnaire data; GAP-051,
   questionnaire answers are kept question by question with their source and the send review approves exactly that content. Synthetic
   people, companies and addresses only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, mail: MAIL };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookies: Record<string, string> = {}): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, c: { [COOKIE]: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] } };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const last = () => sent[sent.length - 1];
const vcookie = (r: Res) => ({ [VCOOKIE]: r.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] });

describe("vendor portal: an authenticator app before any questionnaire data (GAP-055)", () => {
  const tokenOf = (m: MailMessage) => /#t=([A-Za-z0-9_-]+)/.exec(m.text)![1];
  const codeOf = (m: MailMessage) => /code for .* is (\d{6})/.exec(m.text)![1];
  const EMAIL = "contact@vendor.example";
  async function invite() {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    await call("POST", "ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false }, jordan.c);
    const vendorId = body<{ vendors: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.c)).vendors[0].id;
    const q = body<{ id: string }>(await call("POST", `ws/vendors/${vendorId}/questionnaire/email`, { email: EMAIL }, jordan.c));
    return { jordan, qid: q.id, token: tokenOf(last()) };
  }
  /** The link and the emailed code: a visitor session with the second step still to give. */
  async function emailed(token: string) {
    await call("POST", "vendor-portal/verify-email", { token, email: EMAIL });
    const r = await call("POST", "vendor-portal/verify-code", { token, email: EMAIL, code: codeOf(last()) }); expect(r.status).toBe(200);
    return { mfa: body<{ mfa: string }>(r).mfa, c: vcookie(r) };
  }
  it("a contact without one adds it at sign-in: nothing is returned or changed before, and recovery codes are issued once", async () => {
    const { token } = await invite();
    const s = await emailed(token); expect(s.mfa).toBe("enroll");
    expect(log("vendor.portal.signed_in")).toHaveLength(0);
    for (const [m, p, b] of [["GET", "vendor-portal/questionnaire", {}], ["POST", "vendor-portal/draft", { items: { G1: { answer: "Y", comment: "x" } } }], ["POST", "vendor-portal/submit", {}]] as const) {
      const r = await call(m, p, b as Record<string, unknown>, s.c); expect(r.status, p).toBe(403); expect(err(r)).toBe("Enter the code from your authenticator app first.");
    }
    expect((await call("POST", "vendor-portal/mfa/verify", { code: "123456" }, s.c)).status).toBe(409); // nothing to check yet
    const en = body<{ secret: string; uri: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, s.c));
    expect(en.secret).toMatch(/^[A-Z2-7]{32}$/); expect(en.uri).toMatch(/^otpauth:\/\/totp\/Selvara:contact%40vendor\.example\?secret=/);
    const good = await totpAt(en.secret, clock); const bad = good === "000000" ? "111111" : "000000";
    expect((await call("POST", "vendor-portal/mfa/confirm", { code: bad }, s.c)).status).toBe(400);
    expect(log("vendor.portal.mfa.failed")[0].target).toBe("Vendor contact c•••@vendor.example: authenticator set-up code not accepted (attempt 1 of 5)");
    const ok = await call("POST", "vendor-portal/mfa/confirm", { code: good }, s.c);
    expect(ok.status).toBe(200); expect(body<{ recoveryCodes: string[] }>(ok).recoveryCodes).toHaveLength(10);
    expect((await call("GET", "vendor-portal/questionnaire", {}, s.c)).status).toBe(401); // the session was replaced
    const q = await call("GET", "vendor-portal/questionnaire", {}, vcookie(ok)); expect(q.status).toBe(200);
    expect(log("vendor.portal.mfa.enrolled")).toHaveLength(1);
    expect(log("vendor.portal.signed_in")[0].target).toMatch(/with a newly added authenticator app$/);
    // the stored key is sealed, never the secret itself, and the codes are hashes
    const rec = [...(d.ws as MemoryWsStore).rows.values()].find((r) => r.kind === "vendor-mfa")!;
    expect(JSON.stringify(rec.data)).not.toContain(en.secret); expect(JSON.stringify(rec.data)).not.toContain(body<{ recoveryCodes: string[] }>(ok).recoveryCodes[0]);
  });
  it("at the next sign-in a code from the app (never one already used) or a recovery code, once; five wrong codes end the session", async () => {
    const { token, jordan, qid } = await invite();
    const s = await emailed(token);
    const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, s.c));
    const first = await totpAt(en.secret, clock);
    const codes = body<{ recoveryCodes: string[] }>(await call("POST", "vendor-portal/mfa/confirm", { code: first }, s.c)).recoveryCodes;
    // a new link (the company sends it again), a new sign-in: the contact already has an app
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/link`, {}, jordan.c)).status).toBe(200);
    const s2 = await emailed(tokenOf(last())); expect(s2.mfa).toBe("challenge");
    expect((await call("POST", "vendor-portal/mfa/enroll", {}, s2.c)).status).toBe(409); // never a second app this way
    expect((await call("POST", "vendor-portal/mfa/verify", { code: first }, s2.c)).status).toBe(400); // the step already used
    expect((await call("POST", "vendor-portal/mfa/verify", { code: "" }, s2.c)).status).toBe(400); // not an attempt
    const r = await call("POST", "vendor-portal/mfa/verify", { code: codes[0], recovery: true }, s2.c);
    expect(r.status).toBe(200); expect(body<{ recoveryLeft: number }>(r).recoveryLeft).toBe(9);
    expect(log("vendor.portal.mfa.recovery_used")[0].target).toBe("Vendor contact c•••@vendor.example: a recovery code was used to sign in; 9 left");
    expect((await call("GET", "vendor-portal/questionnaire", {}, vcookie(r))).status).toBe(200);
    // the same recovery code never works twice; the fifth failure in 15 minutes (counted per contact, across sessions) ends the session
    await call("POST", "vendor-portal/sign-out", {}, vcookie(r));
    expect((await call("POST", `ws/vendor-questionnaires/${qid}/link`, {}, jordan.c)).status).toBe(200);
    const s3 = await emailed(tokenOf(last()));
    expect((await call("POST", "vendor-portal/mfa/verify", { code: codes[0], recovery: true }, s3.c)).status).toBe(400);
    for (let i = 0; i < 2; i++) expect((await call("POST", "vendor-portal/mfa/verify", { code: "000001" === (await totpAt(en.secret, clock)) ? "000002" : "000001" }, s3.c)).status).toBe(400);
    const ended = await call("POST", "vendor-portal/mfa/verify", { code: "999999" === (await totpAt(en.secret, clock)) ? "999998" : "999999" }, s3.c);
    expect(ended.status).toBe(401); expect(log("vendor.portal.mfa.locked")).toHaveLength(1);
    expect((await call("POST", "vendor-portal/mfa/verify", { code: await totpAt(en.secret, clock + 30_000) }, s3.c)).status).toBe(401); // the session is gone
  });
});

describe("questionnaires: the send review approves the answers themselves (GAP-051)", () => {
  async function team() {
    return { jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), owen: await member("owen@acme.example", "owner", "Owen Hart"), priya: await member("priya@acme.example", "employee", "Priya Nair") };
  }
  type QData = { questionnaires: { qid: string; prog: string; status: string; answers: { n: number; q: string; a: string; source: Record<string, unknown> }[]; sentHash?: string }[]; approvals: { id: string; payload: Record<string, unknown> }[] };
  const data = async (c: Record<string, string>) => body<QData>(await call("GET", "ws/data/questionnaires", {}, c));
  const four = (c: Record<string, string>, id: string, decision: string) => call("POST", `ws/four-eyes/${id}/${decision}`, { reason: "Read every answer and its source" }, c);
  it("keeps each answer with its library source or its writer, shows them to the reviewer, and the review binds to that content", async () => {
    const { jordan, owen, priya } = await team();
    const lib = body<{ id: string }>(await call("POST", "ws/answer-library", { q: "Do you encrypt data at rest?", a: "Yes, AES-256 with managed keys." }, owen.c)).id;
    await call("POST", `ws/answer-library/${lib}/verify`, {}, jordan.c); // BP-036: only a verified library answer counts
    const { qid } = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Globex, CAIQ", total: 2, questions: ["Do you encrypt data at rest?", "Who approves firewall changes?"] }, priya.c));
    await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c);
    let q = (await data(jordan.c)).questionnaires[0];
    expect(q.answers[0]).toMatchObject({ n: 1, q: "Do you encrypt data at rest?", a: "Yes, AES-256 with managed keys.", source: { kind: "library", id: lib, version: 2, verified: true } });
    expect(q.answers[1]).toMatchObject({ n: 2, q: "Who approves firewall changes?", a: "", source: { kind: "none" } });
    expect(q.prog).toBe("1 / 2");
    expect((await call("POST", `ws/questionnaires/${qid}/send-for-review`, {}, priya.c)).status).toBe(400); // not every question answered
    expect((await call("POST", `ws/questionnaires/${qid}/answers/2`, { a: "The change advisory board, recorded in the ticket." }, priya.c)).status).toBe(200);
    q = (await data(jordan.c)).questionnaires[0];
    expect(q.answers[1]).toMatchObject({ a: "The change advisory board, recorded in the ticket.", source: { kind: "written", by: "Priya Nair" } });
    expect(log("questionnaire.answer.changed")[0].target).toBe("Globex, CAIQ Q2: written by Priya Nair");
    expect((await call("POST", `ws/questionnaires/${qid}/send-for-review`, {}, priya.c)).status).toBe(200);
    const ap = (await data(jordan.c)).approvals[0];
    expect(ap.payload.hash).toMatch(/^[0-9a-f]{64}$/);
    // nothing changes while the review is pending
    expect((await call("POST", `ws/questionnaires/${qid}/answers/1`, { a: "No." }, priya.c)).status).toBe(400);
    expect((await four(priya.c, ap.id, "approve")).status).toBe(403); // the preparer never reviews
    expect((await four(jordan.c, ap.id, "approve")).body).toEqual({ status: "Approved" });
    q = (await data(jordan.c)).questionnaires[0];
    expect(q.status).toBe("Complete"); expect(q.sentHash).toBe(ap.payload.hash);
    expect(log("questionnaire.completed")[0].target).toMatch(new RegExp(`2 answers, content ${String(ap.payload.hash).slice(0, 12)}`));
    expect((await call("POST", `ws/questionnaires/${qid}/answers/1`, { a: "No." }, priya.c)).status).toBe(400); // nor after the send
  });
  it("a library answer chosen later is recorded with its version; an approval is refused when the content differs or was never bound", async () => {
    const { jordan, owen, priya } = await team();
    const lib = body<{ id: string }>(await call("POST", "ws/answer-library", { q: "Do you run backups?", a: "Daily, kept 35 days." }, owen.c)).id;
    await call("POST", `ws/answer-library/${lib}`, { q: "Do you run backups?", a: "Daily, kept 35 days, restore tested monthly." }, owen.c); // version 2
    await call("POST", `ws/answer-library/${lib}/verify`, {}, jordan.c); // version 3
    const { qid } = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Initech, SIG Lite", total: 1, questions: ["Do you run backups?"] }, priya.c));
    await call("POST", `ws/questionnaires/${qid}/advance`, {}, priya.c);
    expect((await data(jordan.c)).questionnaires[0].answers[0].source).toEqual({ kind: "library", id: lib, version: 3, verified: true });
    await call("POST", `ws/questionnaires/${qid}/answers/1`, { a: "Daily." }, priya.c);
    expect((await call("POST", `ws/questionnaires/${qid}/answers/1`, { libraryId: lib }, priya.c)).status).toBe(200);
    expect((await data(jordan.c)).questionnaires[0].answers[0]).toMatchObject({ a: "Daily, kept 35 days, restore tested monthly.", source: { kind: "library", id: lib, version: 3 } });
    await call("POST", `ws/questionnaires/${qid}/send-for-review`, {}, priya.c);
    const ap = (await data(jordan.c)).approvals[0];
    // the content changes behind the review (as a stale or forged copy would): the approval is refused and nothing is sent
    const rows = (d.ws as MemoryWsStore).rows; const k = [...rows.keys()].find((x) => x.includes("questionnaire\u0000" + qid))!;
    const rec = rows.get(k)! as { data: { answers: { a: string }[] } }; rec.data.answers[0].a = "Never.";
    const r = await four(jordan.c, ap.id, "approve");
    expect(r.status).toBe(409); expect(err(r)).toBe("The answers changed after this review was requested. Reject it; the author submits it for review again.");
    expect((await data(jordan.c)).questionnaires[0].status).not.toBe("Complete");
    // a request from before this release carries no fingerprint: deny by default
    const ws = d.ws as unknown as { st: { requests: { id: string; payload: Record<string, unknown> }[] } };
    rec.data.answers[0].a = "Daily, kept 35 days, restore tested monthly."; delete ws.st.requests.find((x) => x.id === ap.id)!.payload.hash;
    const old = await four(jordan.c, ap.id, "approve");
    expect(old.status).toBe(409); expect(err(old)).toMatch(/^This request was made before answers were kept question by question/);
  });
});
