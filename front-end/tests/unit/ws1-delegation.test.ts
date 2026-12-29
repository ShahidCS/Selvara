import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { onCommitted, SWEEP_MAX } from "@/server/ws/common";
import { MemoryFileStore } from "@/server/ws/files";
import { compose, type MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { STEP_UP_NO_FACTOR, STEP_UP_REQUIRED } from "@/lib/exportPolicy";
import { DELEGATION_PATH, delegationExtendBlock, delegationExtendRoom, delegationRecipients } from "@/lib/rulesWs";

/* WS1: delegation of approvals moved to Your account, with a fresh step-up (owner decision D10) for creating, extending and ending one, an
   extend action within the 14-day maximum, notices and emails to the delegate and every other admin or owner on each change and on expiry,
   and every action taken under a delegation recorded as "<delegate> on behalf of <delegator>" (on_behalf_of). Through `handle`, as /api runs
   it, against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let OTHER = ""; let mail: MailMessage[] = [];
const used = new Map<string, number>(); const seen: string[] = [];
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); mail = []; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("northwind", "Northwind Payments"); OTHER = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@example.test>", async send(m) { mail.push(m); } } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
interface Who { id: string; name: string; email: string; cookie: string }
async function member(email: string, role: string, person: string, company = ACME): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name: person, email, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const cam = await member("cam@globex.example", "admin", "Cam Ortiz", OTHER);
  return { jordan, casey, owen, ana, priya, cam };
}
const body = <T,>(r: Res) => r.body as T;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
/** WS6: a decision is taken on the version served to the person, naming the hash it was shown. */
const review = async (who: Who, id: string) => body<{ hash: string }>(await call("POST", `ws/policies/${id}/review`, {}, who.cookie)).hash;
const noticesOf = (who: Who) => store.notices.filter((n) => n.userId === who.id && /delegat/i.test(n.text));
/** Signs the person in again (a jump of the clock past the idle or absolute limit ends their session). */
async function again(who: Who): Promise<Who> {
  const st = await call("POST", "auth/sign-in", { email: who.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(who.email) });
  return { ...who, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
/** A step-up with the person's authenticator app (password and a fresh code), for one action. */
async function stepUp(who: Who, purpose: string) {
  const r = await call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: await code(who.email) }, who.cookie);
  expect(r.status).toBe(200); return body<{ token: string }>(r).token;
}
const create = async (who: Who, to: Who, extra: Record<string, unknown> = {}) => call("POST", "ws/delegations", { toId: to.id, days: 3, reason: "Annual leave week", ...extra }, who.cookie);
const createOk = async (who: Who, to: Who, days = 3) => { const r = await create(who, to, { days, stepUp: await stepUp(who, "delegation:create") }); expect(r.status, JSON.stringify(r.body)).toBe(200); return body<{ id: string; until: number; createdAt: number }>(r); };
const stepUpRefused = (r: Res) => { expect(r.status).toBe(403); expect(body<{ code: string }>(r).code).toBe(STEP_UP_REQUIRED); };

describe("WS1: a fresh step-up is required to create, extend and end a delegation (decision D10)", () => {
  it("create: refused without a step-up, with another action's, a replayed, an expired or another session's token; accepted with a valid one", async () => {
    const { jordan, casey } = await team();
    stepUpRefused(await create(jordan, casey));
    stepUpRefused(await create(jordan, casey, { stepUp: "not-a-real-token-but-long-enough" }));
    stepUpRefused(await create(jordan, casey, { stepUp: await stepUp(jordan, "delegation:end") })); // purpose-bound
    stepUpRefused(await create(jordan, casey, { stepUp: await stepUp(jordan, "export:access") }));
    stepUpRefused(await create(jordan, casey, { stepUp: await stepUp(casey, "delegation:create") })); // another person's session
    const late = await stepUp(jordan, "delegation:create"); clock += 5 * 60_000 + 1;
    stepUpRefused(await create(jordan, casey, { stepUp: late })); // 5 minutes
    expect(logged("delegation.created")).toEqual([]); expect(noticesOf(casey)).toEqual([]); expect(mail).toEqual([]); // nothing changed
    const tok = await stepUp(jordan, "delegation:create");
    expect((await create(jordan, casey, { stepUp: tok })).status).toBe(200);
    expect((await call("POST", "ws/delegations/DG-101/revoke", { stepUp: await stepUp(jordan, "delegation:end") }, jordan.cookie)).status).toBe(200);
    stepUpRefused(await create(jordan, casey, { stepUp: tok })); // used once
    expect(logged("delegation.created")).toHaveLength(1);
  });
  it("the form is checked before the step-up is spent: a bad request does not use the token", async () => {
    const { jordan, casey, priya } = await team();
    const tok = await stepUp(jordan, "delegation:create");
    expect((await create(jordan, casey, { days: 15, stepUp: tok })).status).toBe(400);
    expect((await create(jordan, casey, { reason: "short", stepUp: tok })).status).toBe(400);
    expect((await create(jordan, priya, { stepUp: tok })).status).toBe(400);
    expect((await create(jordan, casey, { stepUp: tok })).status).toBe(200); // the same token still works
  });
  it("extend and end: refused without their own step-up, accepted with it", async () => {
    const { jordan, casey } = await team();
    const x = await createOk(jordan, casey);
    const ext = (extra: Record<string, unknown>) => call("POST", `ws/delegations/${x.id}/extend`, { days: 2, reason: "Leave extended by two days", ...extra }, jordan.cookie);
    stepUpRefused(await ext({}));
    stepUpRefused(await ext({ stepUp: await stepUp(jordan, "delegation:create") }));
    stepUpRefused(await ext({ stepUp: await stepUp(jordan, "delegation:end") }));
    expect(logged("delegation.extended")).toEqual([]);
    expect(body<{ until: number }>(await ext({ stepUp: await stepUp(jordan, "delegation:extend") })).until).toBe(x.until + 2 * DAY);
    const end = (extra: Record<string, unknown>) => call("POST", `ws/delegations/${x.id}/revoke`, extra, jordan.cookie);
    stepUpRefused(await end({}));
    stepUpRefused(await end({ stepUp: await stepUp(jordan, "delegation:extend") }));
    expect(logged("delegation.revoked")).toEqual([]);
    expect((await end({ stepUp: await stepUp(jordan, "delegation:end") })).status).toBe(200);
    expect(logged("delegation.revoked")).toHaveLength(1);
  });
  it("someone with neither an authenticator app nor a passkey is told to add one under Your account › Security", async () => {
    const { jordan } = await team();
    for (const f of await auth.listTotp(jordan.id)) await auth.removeTotp(jordan.id, f.id);
    for (const purpose of ["delegation:create", "delegation:extend", "delegation:end"]) {
      const r = await call("POST", "me/step-up/options", { purpose }, jordan.cookie);
      expect(r.status).toBe(409);
      expect(body<{ code: string; error: string }>(r)).toMatchObject({ code: STEP_UP_NO_FACTOR, error: "This change needs a code from your authenticator app or a passkey, and your account has neither. Add one under Your account › Security, then try again." });
    }
    expect(body<{ error: string }>(await call("POST", "me/step-up/options", { purpose: "export:access" }, jordan.cookie)).error).toMatch(/^This export needs/);
  });
});

describe("WS1: who may delegate, and to whom", () => {
  it("only an active admin or owner of the same company, never oneself; members without an approver role are refused", async () => {
    const { jordan, casey, owen, ana, priya, cam } = await team();
    for (const who of [ana, priya]) expect((await create(who, casey, { stepUp: await stepUp(who, "delegation:create") })).status).toBe(403);
    expect((await create(jordan, jordan)).status).toBe(403); // self: before any step-up
    expect(body<{ error: string }>(await create(jordan, jordan)).error).toMatch(/Segregation of duties: you cannot delegate to yourself/);
    for (const to of [ana, priya, cam]) expect((await create(jordan, to)).status).toBe(400); // not an admin or owner here
    dir.memberships.find((m) => m.userId === owen.id && m.tenantId === ACME)!.status = "Suspended";
    expect((await create(jordan, owen)).status).toBe(400); // inactive
    expect(body<{ error: string }>(await create(jordan, owen)).error).toBe("Choose another admin or owner.");
    await createOk(jordan, casey);
    expect(logged("delegation.created")).toHaveLength(1);
  });
  it("no chaining: a delegate cannot pass on a slot they received; their own delegation covers only their own slot", async () => {
    const { jordan, casey, owen } = await team();
    await createOk(jordan, casey); // Jordan → Casey
    await createOk(casey, owen); // Casey delegates Casey's OWN slot to Owen
    const pol = body<{ id: string }>(await call("POST", "ws/policies", { name: "Backup policy", body: "Back up daily" }, owen.cookie)).id;
    expect((await call("POST", `ws/policies/${pol}/submit`, { approverId: jordan.id }, owen.cookie)).status).toBe(200);
    const sam = await member("sam@northwind.example", "admin", "Sam Reed");
    await createOk(owen, sam); // Owen (the author) cannot approve anyway; Sam gains nothing over Jordan's slot
    expect((await call("POST", `ws/policies/${pol}/approve`, { reason: "Approving through a chain", hash: await review(sam, pol) }, sam.cookie)).status).toBe(403);
    expect((await call("POST", `ws/policies/${pol}/approve`, { reason: "Approving as Jordan's delegate", hash: await review(casey, pol) }, casey.cookie)).status).toBe(200); // the direct delegate can
    expect(logged("policy.approved")[0]).toMatchObject({ actorId: casey.id, onBehalfOf: jordan.id });
  });
});

describe("WS1: extending within the 14-day maximum", () => {
  it("only the delegator, by whole days with a reason, the total never past 14 days from the start; audited with the end before and after", async () => {
    const { jordan, casey, owen } = await team();
    const x = await createOk(jordan, casey, 7);
    const ext = async (who: Who, days: unknown, reason = "Leave extended by some days") => call("POST", `ws/delegations/${x.id}/extend`, { days, reason, stepUp: await stepUp(who, "delegation:extend") }, who.cookie);
    expect((await ext(casey, 1)).status).toBe(403); // the delegate cannot
    expect((await ext(owen, 1)).status).toBe(403); // nor anyone else, an admin included
    expect(body<{ error: string }>(await ext(jordan, 8)).error).toMatch(/at most 14 days from its start: you can add at most 7 days/);
    expect((await ext(jordan, 1.5)).status).toBe(400);
    expect((await ext(jordan, 2, "short")).status).toBe(400);
    expect((await ext(jordan, 7)).status).toBe(200);
    const e = logged("delegation.extended")[0];
    expect(e).toMatchObject({ recordKind: "delegation", recordId: x.id, actorId: jordan.id, tenantId: ACME, changes: { until: { from: x.until, to: x.createdAt + 14 * DAY } } });
    expect(e.target).toMatch(/7 days added; reason: Leave extended by some days/);
    expect(body<{ error: string }>(await ext(jordan, 1)).error).toMatch(/already does/);
  });
  it("the rule itself", () => {
    const start = 1_000_000;
    expect(delegationExtendRoom({ createdAt: start, until: start + 3 * DAY })).toBe(11);
    expect(delegationExtendRoom({ createdAt: start, until: start + 14 * DAY })).toBe(0);
    expect(delegationExtendBlock({ isFrom: true, live: true, createdAt: start, until: start + 3 * DAY, days: 11, reason: "Away a little longer" })).toBeNull();
    expect(delegationExtendBlock({ isFrom: true, live: true, createdAt: start, until: start + 3 * DAY, days: 12, reason: "Away a little longer" })).toMatch(/at most 11 days/);
    expect(delegationExtendBlock({ isFrom: false, live: true, createdAt: start, until: start + 3 * DAY, days: 1, reason: "Away a little longer" })).toMatch(/Only the person who delegated/);
    expect(delegationExtendBlock({ isFrom: true, live: false, createdAt: start, until: start + 3 * DAY, days: 1, reason: "Away a little longer" })).toMatch(/already ended/);
  });
});

describe("WS1: the delegate and every other admin or owner are told, in the app and by email", () => {
  it("on create, extend and end: the delegate and the other admins and owners, never the person who made the change nor other roles", async () => {
    const { jordan, casey, owen, ana, priya, cam } = await team();
    const x = await createOk(jordan, casey);
    const toldOf = (re: RegExp) => [jordan, casey, owen, ana, priya, cam].filter((w) => noticesOf(w).some((n) => re.test(n.text))).map((w) => w.name);
    expect(toldOf(/delegated their approvals/)).toEqual(["Casey Morgan", "Owen Hart"]);
    expect(noticesOf(casey).find((n) => /delegated their approvals/.test(n.text))).toMatchObject({ text: expect.stringMatching(/^Jordan Avery delegated their approvals to you until \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/), link: DELEGATION_PATH });
    expect(noticesOf(owen).find((n) => /delegated their approvals/.test(n.text))!.text).toMatch(/to Casey Morgan until/);
    expect(mail.map((m) => m.to).sort()).toEqual(["casey@northwind.example", "owen@northwind.example"]);
    mail = [];
    await call("POST", `ws/delegations/${x.id}/extend`, { days: 2, reason: "Leave extended by two days", stepUp: await stepUp(jordan, "delegation:extend") }, jordan.cookie);
    expect(toldOf(/extended the delegation/)).toEqual(["Casey Morgan", "Owen Hart"]);
    expect(mail.map((m) => m.to).sort()).toEqual(["casey@northwind.example", "owen@northwind.example"]);
    mail = [];
    // a company admin (the safety valve) ends it: the delegator is told too, the admin who ended it is not
    expect((await call("POST", `ws/delegations/${x.id}/revoke`, { stepUp: await stepUp(owen, "delegation:end") }, owen.cookie)).status).toBe(403); // an owner may not end someone else's
    const sam = await member("sam@northwind.example", "admin", "Sam Reed");
    expect((await call("POST", `ws/delegations/${x.id}/revoke`, { stepUp: await stepUp(sam, "delegation:end") }, sam.cookie)).status).toBe(200);
    expect(toldOf(/ended the delegation/)).toEqual(["Jordan Avery", "Casey Morgan", "Owen Hart"]);
    expect(noticesOf(jordan).find((n) => /ended the delegation/.test(n.text))!.text).toBe("Sam Reed ended the delegation of your approvals to Casey Morgan.");
    expect(mail.map((m) => m.to).sort()).toEqual(["casey@northwind.example", "jordan@northwind.example", "owen@northwind.example"]);
    expect(logged("delegation.revoked")[0]).toMatchObject({ actorId: sam.id, recordKind: "delegation", recordId: x.id, changes: { revokedAt: { from: null, to: clock } } });
  });
  it("on expiry, once, after the change that recorded it: the delegate, the delegator and the other admins and owners", async () => {
    const t0 = await team(); const { casey, owen } = t0;
    const x = await createOk(t0.jordan, casey, 1); mail = [];
    clock = x.until + 60_000;
    const priya = await again(t0.priya); const jordan = await again(t0.jordan); const owen2 = await again(owen);
    expect((await call("GET", "ws/data/me", {}, priya.cookie)).status).toBe(200); // anyone's next read sweeps it
    expect(logged("delegation.expired")).toHaveLength(1);
    expect(logged("delegation.expired")[0]).toMatchObject({ actor: "System", recordKind: "delegation", recordId: x.id });
    const ran = (w: Who) => noticesOf(w).filter((n) => /ran out at/.test(n.text));
    expect([jordan, casey, owen, priya].map((w) => ran(w).length)).toEqual([1, 1, 1, 0]);
    expect(ran(jordan)[0].text).toMatch(/^The delegation of your approvals to Casey Morgan ran out at /);
    expect(ran(casey)[0].text).toMatch(/^The delegation of Jordan Avery's approvals to you ran out at /);
    expect(mail.map((m) => m.to).sort()).toEqual(["casey@northwind.example", "jordan@northwind.example", "owen@northwind.example"]);
    await call("GET", "ws/data/me", {}, jordan.cookie); await call("GET", "ws/data/policies", {}, owen2.cookie);
    expect(logged("delegation.expired")).toHaveLength(1); expect(ran(casey)).toHaveLength(1); expect(mail).toHaveLength(3); // told once
  });
  it("past SWEEP_MAX: each request records at most SWEEP_MAX expiries (paging phase 1b) and tells exactly those; one recorded earlier is never told", async () => {
    const t0 = await team(); const { owen } = t0; const n = SWEEP_MAX + 10;
    const sys: Actor = { id: "", name: "Test", role: "admin", tenantId: ACME, ip: "198.51.100.7" };
    await d.ws.tx(sys, clock - 10 * DAY, async (t) => {
      await t.insert("delegation", "DG-OLD", { id: "DG-OLD", from: "Old From", fromId: "old-from", to: "Old To", toId: "old-to", reason: "Earlier leave", createdAt: clock - 10 * DAY, until: clock - 9 * DAY, endedLogged: true });
      for (let i = 1; i <= n; i++) await t.insert("delegation", `DG-${i}`, { id: `DG-${i}`, from: `From ${i}`, fromId: `from-${i}`, to: `To ${i}`, toId: `to-${i}`, reason: "Annual leave week", createdAt: clock - 10 * DAY, until: clock - DAY + i });
    });
    const priya = await again(t0.priya);
    const ran = () => noticesOf(owen).filter((x) => /ran out at/.test(x.text)).map((x) => /^The delegation of (.+?)'s approvals/.exec(x.text)![1]);
    const recorded = () => logged("delegation.expired").map((e) => e.recordId);
    await call("GET", "ws/data/me", {}, priya.cookie);
    expect(recorded()).toHaveLength(SWEEP_MAX);
    expect(ran().sort()).toEqual(recorded().map((id) => `From ${id!.slice(3)}`).sort()); // exactly those this request recorded
    // emailed to the same three admins and owners (each address's hourly email limit applies, as for every email), and only about those
    const emailed = () => store.auditLog.filter((e) => ["email.sent", "email.rate_limited"].includes(e.action) && e.target.startsWith("delegation to ")).length;
    expect(emailed()).toBe(3 * SWEEP_MAX);
    expect(mail.filter((m) => m.subject.startsWith("Delegation ran out")).every((m) => recorded().some((id) => m.subject === `Delegation ran out: From ${id!.slice(3)} to To ${id!.slice(3)}`))).toBe(true);
    await call("GET", "ws/data/me", {}, priya.cookie); // the next request continues
    expect(recorded()).toHaveLength(n); expect(ran()).toHaveLength(n); expect(emailed()).toBe(3 * n);
    await call("GET", "ws/data/me", {}, priya.cookie);
    expect(recorded()).toHaveLength(n); expect(ran()).toHaveLength(n); expect(emailed()).toBe(3 * n); // told once
    expect(ran()).not.toContain("Old From"); // recorded before this change: never told now
    expect(mail.filter((m) => m.subject.startsWith("Delegation ran out")).map((m) => m.text).join("\n")).not.toMatch(/Old From/);
  });
  it("every after-commit listener sees what the change audited, whatever order the listeners were registered in", async () => {
    // registered here, after the route modules' own listeners (outgoing webhooks among them), and given its own copy of the entries
    onCommitted(async (_d, a) => { seen.push(...(a.committed ?? []).map((x) => x.action)); a.committed = []; });
    const { jordan, casey, owen } = await team();
    seen.length = 0; await createOk(jordan, casey);
    expect(seen).toContain("delegation.created");
    seen.length = 0; await createOk(owen, jordan); // a listener that empties its copy leaves the others' entries as they were
    expect(seen).toContain("delegation.created");
  });
  it("the email holds only the two names, the end time and the link: never the reason", async () => {
    const { jordan, casey } = await team();
    await createOk(jordan, casey);
    const m = mail.find((x) => x.to === "casey@northwind.example")!;
    expect(m.subject).toBe("Approvals delegated: Jordan Avery to Casey Morgan");
    expect(m.text).toMatch(/^Jordan Avery delegated their approvals to Casey Morgan until \d{4}-\d\d-\d\d \d\d:\d\d UTC\.\n\nOpen delegation: https:\/\/app\.example\.test\/auth\/delegation\?company=northwind\n\nSelvara$/);
    expect(m.text + m.html).not.toMatch(/Annual leave/);
    for (const event of ["created", "extended", "ended", "expired"] as const) {
      const c = compose("someone@northwind.example", { t: "delegation", event, from: "Jordan Avery", to: "Casey Morgan", until: "2027-01-07 10:00 UTC", link: `${ORIGIN}/auth/delegation` });
      const words = c.text.replace("Jordan Avery", "").replace("Casey Morgan", "").replace("2027-01-07 10:00 UTC", "").replace(`${ORIGIN}/auth/delegation`, "");
      expect(words).not.toMatch(/[A-Z][a-z]+ [A-Z][a-z]+|reason|@/); // no other name, reason or address
      expect(c.text).toContain("2027-01-07 10:00 UTC"); expect(c.html).toContain(`href="${ORIGIN}/auth/delegation"`);
    }
  });
  it("recipients: the delegate and every admin or owner, except whoever made the change", () => {
    const ppl = [{ id: "a", role: "admin" }, { id: "b", role: "admin" }, { id: "o", role: "owner" }, { id: "e", role: "employee" }, { id: "n", role: "analyst" }];
    expect(delegationRecipients(ppl, { toId: "b" }, "a").map((p) => p.id)).toEqual(["b", "o"]);
    expect(delegationRecipients(ppl, { toId: "b" }, null).map((p) => p.id)).toEqual(["a", "b", "o"]);
  });
});

describe("WS1: every action under a delegation is recorded as on behalf of the delegator (on_behalf_of)", () => {
  it("a member MFA reset decided by the delegate: every entry of the decision carries the delegator; the audit log shows the name", async () => {
    const { jordan, casey, owen, priya, ana } = await team();
    await createOk(casey, owen); // Casey (the named approver) is away; Owen covers
    const ask = (who = priya) => call("POST", `ws/people/${who.id}/mfa-reset`, { checks: [true, true, true], reason: "Lost authenticator device", reasonText: "Phone lost on a trip", ticket: "SEC-12", approverId: casey.id }, jordan.cookie);
    const a = body<{ id: string }>(await ask());
    expect((await call("POST", "me/reauth", { password: PW }, owen.cookie)).status).toBe(204);
    expect(body<{ status: string }>(await call("POST", `ws/approvals/${a.id}/approve`, { reason: "Identity confirmed by call-back" }, owen.cookie)).status).toBe("Approved");
    for (const action of ["approval.mfa-reset-member.on_behalf", "approval.mfa-reset-member.approved", "person.mfa.reset"]) {
      expect(logged(action).at(-1), action).toMatchObject({ actor: "Owen Hart", actorId: owen.id, tenantId: ACME, onBehalfOf: casey.id });
    }
    expect(logged("person.mfa.reset").at(-1)!.target).toMatch(/Owen Hart on behalf of Casey Morgan, by delegation/);
    // rejected by the delegate: the closing entries carry it too
    const b = body<{ id: string }>(await ask(ana));
    expect((await call("POST", `ws/approvals/${b.id}/reject`, { reason: "Could not confirm the identity" }, owen.cookie)).status).toBe(200);
    for (const action of ["approval.mfa-reset-member.rejected", "person.mfa.reset.rejected"]) expect(logged(action).at(-1), action).toMatchObject({ actorId: owen.id, onBehalfOf: casey.id });
    // the audit log screen names the delegator ("X on behalf of Y"), never an id
    const log = body<{ entries: { actor: string; action: string; onBehalfOf?: string }[] }>(await call("GET", "ws/data/auditlog", {}, jordan.cookie)).entries;
    const shown = log.find((e) => e.action === "person.mfa.reset")!;
    expect(shown).toMatchObject({ actor: "Owen Hart", onBehalfOf: "Casey Morgan" });
    expect(log.filter((e) => e.onBehalfOf).every((e) => !/[0-9a-f]{8}-/.test(e.onBehalfOf!))).toBe(true);
    expect(log.find((e) => e.action === "auth.step_up.confirmed" || e.action === "delegation.created")?.onBehalfOf).toBeUndefined();
  });
  it("policy approve, publish and return by the delegate carry the delegator", async () => {
    const { jordan, casey, owen } = await team();
    await createOk(casey, owen);
    const pol = body<{ id: string }>(await call("POST", "ws/policies", { name: "Access policy", body: "Review quarterly" }, jordan.cookie)).id;
    await call("POST", `ws/policies/${pol}/submit`, { approverId: casey.id }, jordan.cookie);
    expect((await call("POST", `ws/policies/${pol}/return`, { reason: "Please add the review cadence", hash: await review(owen, pol) }, owen.cookie)).status).toBe(200);
    expect(logged("policy.returned").at(-1)).toMatchObject({ actorId: owen.id, onBehalfOf: casey.id });
    await call("POST", `ws/policies/${pol}/submit`, { approverId: casey.id }, jordan.cookie);
    const h = await review(owen, pol);
    expect((await call("POST", `ws/policies/${pol}/approve`, { reason: "Reviewed against ISO A.5.15", hash: h }, owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${pol}/publish`, { hash: h }, owen.cookie)).status).toBe(200);
    for (const action of ["policy.approved", "policy.published"]) expect(logged(action).at(-1), action).toMatchObject({ actorId: owen.id, onBehalfOf: casey.id });
  });
  it("the delegation's own changes are audited with the record and the values before and after, at server time", async () => {
    const { jordan, casey } = await team();
    const x = await createOk(jordan, casey);
    expect(logged("delegation.created")[0]).toMatchObject({ at: clock, actor: "Jordan Avery", actorId: jordan.id, tenantId: ACME, recordKind: "delegation", recordId: x.id, changes: { until: { from: null, to: x.until } } });
    expect(logged("auth.step_up.confirmed").map((e) => e.target)).toEqual([expect.stringMatching(/^delegation:create: authenticator code/)]);
  });
});
