import { describe, expect, it } from "vitest";
import { RECOVERY, RECOVERY_ADMIN, RECOVERY_MEMBER, RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { PasswordRefused } from "@/server/errors";
import { endSessions } from "@/server/ws/people";
import { body, error, PW, world, type Who, type World } from "./identityHarness";

/* A password forgotten before an authenticator was added (SOD_MATRIX sections 3 and 4): someone asks, a second person approves, and only then a
   single-use, short-lived link goes to the person's own address. Synthetic people and companies only. */
const NEW = "Harbour-violet-Kettle-93"; const NOTES = "Called back on the number on file; spoke for five minutes";
type Row = { id: string; kind: string; status: string; linkUntil?: number };
async function ready() {
  const x: World = world();
  const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); const casey = await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
  const sam = await x.person("sam@north.example", "Sam Lee"); x.dir.addMember(x.NORTH, sam, "analyst");
  const ask = (by: Who = jordan, over: Record<string, unknown> = {}, id = sam) => x.call("POST", `ws/people/${id}/password-recovery`, { checks: [true, true, true], reason: RECOVERY_REASONS[0], reasonText: NOTES, ticket: "SEC-31", approverId: casey.id, ...over }, by.cookie);
  const decide = (id: string, what: "approve" | "reject" | "withdraw", by: Who) => x.call("POST", `ws/approvals/${id}/${what}`, { reason: "Read the request and the checks" }, by.cookie);
  const link = () => x.outbox.filter((m) => /#recover=/.test(m.text)).at(-1)?.text.match(/#recover=([\w-]{43})/)?.[1] ?? "";
  const use = (token: string, password = NEW) => x.plain("POST", "auth/account-recovery", { token, password });
  const valid = async (token: string) => body<{ valid: boolean }>(await x.plain("POST", "auth/account-recovery/check", { token })).valid;
  const approved = async () => { const id = body<{ id: string }>(await ask()).id; expect((await decide(id, "approve", casey)).status).toBe(200); return { id, token: link() }; };
  const tryPw = (password: string) => x.plain("POST", "auth/sign-in", { email: "sam@north.example", password });
  return { ...x, jordan, casey, sam, ask, decide, link, use, valid, approved, tryPw };
}

describe("a company restores a member who never added an authenticator", () => {
  it("the approved request sends one link to the person's own address; it sets the password once and they add an authenticator next", async () => {
    const x = await ready(); const asked = await x.ask(); expect(asked.status).toBe(200); const id = body<{ id: string }>(asked).id;
    expect(x.link()).toBe(""); expect(x.told(x.casey.id, /password recovery for Sam Lee/i)).toHaveLength(1); // nothing is sent before the second person approves
    expect((await x.decide(id, "approve", x.jordan)).status).toBe(403); expect(x.link()).toBe("");
    const ok = await x.decide(id, "approve", x.casey); expect(ok.status).toBe(200); expect(JSON.stringify(ok.body)).not.toContain("recover=");
    const mail = x.outbox.filter((m) => /#recover=/.test(m.text)); expect(mail).toHaveLength(1); expect(mail[0].to).toBe("sam@north.example"); expect(mail[0].text).toMatch(/60 minutes/);
    const token = x.link(); expect(await x.valid(token)).toBe(true); expect(x.told(x.sam, /approved/)).toHaveLength(1);
    expect((await x.tryPw(NEW)).status).toBe(401);
    expect((await x.use(token, "password1234")).status).toBe(400); expect(await x.valid(token)).toBe(true); // a refused password does not use the link
    const done = await x.use(token); expect(done.status).toBe(204); expect(done.cookies ?? []).toHaveLength(0); // never a session
    expect(body<{ step: string }>(await x.tryPw(NEW)).step).toBe("enroll"); expect((await x.tryPw(PW)).status).toBe(401);
    expect((await x.use(token)).status).toBe(400); expect(await x.valid(token)).toBe(false); // once
    expect(x.log("person.password.recovery.requested").at(-1)!).toMatchObject({ tenantId: x.NORTH, target: expect.stringMatching(/Sam Lee; reason: .*ticket SEC-31; named approver Casey Moss/) });
    expect(x.log("person.password.recovery").at(-1)!.target).toMatch(/approved by Casey Moss.*ticket SEC-31/); expect(x.log("auth.password.recovered").at(-1)!.tenantId).toBe(x.NORTH);
    expect(x.store.auditLog.some((e) => e.target.includes("five minutes") || e.target.includes(token))).toBe(false);
  });
  it("ends an unused link with time, a withdrawal, a newer request and the membership", async () => {
    const t = await ready(); const a = await t.approved(); t.w.clock += RECOVERY.LINK_MS + 1; expect((await t.use(a.token)).status).toBe(400);
    const w = await ready(); const b = await w.approved(); expect((await w.decide(b.id, "withdraw", w.casey)).status).toBe(403); expect(await w.valid(b.token)).toBe(true);
    const rows = async () => body<Row[]>(await w.call("GET", "ws/data/people-approvals", {}, w.jordan.cookie)); expect((await rows())[0].linkUntil).toBeGreaterThan(w.w.clock);
    expect((await w.decide(b.id, "withdraw", w.jordan)).status).toBe(200); expect((await w.use(b.token)).status).toBe(400);
    expect((await rows())[0]).toMatchObject({ status: "Withdrawn" }); expect((await rows())[0].linkUntil).toBeUndefined(); expect(w.log("person.password.recovery.withdrawn")).toHaveLength(1);
    const n = await ready(); const c = await n.approved(); expect((await n.ask()).status).toBe(200); expect((await n.use(c.token)).status).toBe(400);
    const m = await ready(); const d = await m.approved(); const row = m.dir.memberships.find((x) => x.userId === m.sam)!; row.status = "Suspended"; expect((await m.use(d.token)).status).toBe(400); row.status = "Active";
    expect((await m.call("POST", `ws/people/${m.sam}/offboard`, { transferToId: m.casey.id }, m.jordan.cookie)).status).toBeLessThan(300); row.status = "Active"; expect((await m.use(d.token)).status).toBe(400); // ended with the membership, for good
    const u = await ready(); const e = await u.approved(); expect((await u.use(e.token)).status).toBe(204); expect((await u.decide(e.id, "withdraw", u.jordan)).status).toBe(400); // used: nothing left to withdraw
  });
  it("a withdrawal that arrives before the approved request's link is sent stops the link", async () => {
    const x = await ready(); const id = body<{ id: string }>(await x.ask()).id;
    const get = x.store.kvGet.bind(x.store); let first = true; // the withdrawal comes in when the approval has committed and the link is about to be made
    x.store.kvGet = (async (ns: string, k: string) => { if (ns === "recoverOf" && first && x.log("person.password.recovery").length) { first = false; await x.decide(id, "withdraw", x.jordan); } return get(ns, k); }) as typeof x.store.kvGet;
    await x.decide(id, "approve", x.casey); expect(first).toBe(false); expect(x.link()).toBe("");
  });
  it("a link whose password is refused stays usable, unless a newer request or the end of the membership ended it meanwhile", async () => {
    /** The person uses the link; the sign-in service refuses the password after `meanwhile` ran. */
    const refusedAfter = async (x: Awaited<ReturnType<typeof ready>>, token: string, meanwhile: () => Promise<unknown>) => {
      const set = x.auth.setPassword.bind(x.auth); x.auth.setPassword = async () => { x.auth.setPassword = set; await meanwhile(); throw new PasswordRefused(["pwned"]); };
      expect((await x.use(token)).status).toBe(400);
    };
    const s = await ready(); const a = await s.approved(); await refusedAfter(s, a.token, async () => undefined); expect(await s.valid(a.token)).toBe(true); expect((await s.use(a.token)).status).toBe(204);
    const n = await ready(); const b = await n.approved(); await refusedAfter(n, b.token, async () => expect((await n.ask()).status).toBe(200)); expect(await n.valid(b.token)).toBe(false); expect((await n.use(b.token)).status).toBe(400);
    const m = await ready(); const c = await m.approved(); await refusedAfter(m, c.token, async () => expect((await m.call("POST", `ws/members/${m.sam}/suspend`, { reason: "Unusual sign-ins are being checked" }, m.jordan.cookie)).status).toBe(200));
    m.dir.memberships.find((x) => x.userId === m.sam)!.status = "Active"; expect(await m.valid(c.token)).toBe(false);
  });
  it("a newer request that arrives before the approved request's link is sent stops the link; the newer one's own link works", async () => {
    const x = await ready(); const first = body<{ id: string }>(await x.ask()).id; let next = "";
    const get = x.store.kvGet.bind(x.store); x.store.kvGet = (async (ns: string, k: string) => { if (ns === "recoverEnded" && !next && x.log("person.password.recovery").length) { next = "asked"; next = body<{ id: string }>(await x.ask()).id; } return get(ns, k); }) as typeof x.store.kvGet;
    await x.decide(first, "approve", x.casey); expect(next).not.toBe(""); expect(x.link()).toBe("");
    expect((await x.decide(next, "approve", x.casey)).status).toBe(200); expect(await x.valid(x.link())).toBe(true);
  });
  it("only a company admin asks, for someone else, with the checks, a reason, notes and a ticket, and an eligible approver decides", async () => {
    const x = await ready(); const omar = await x.member("omar@north.example", "Omar Diaz", [x.NORTH, "owner"]); const erin = await x.member("erin@north.example", "Erin Cole", [x.NORTH, "employee"]);
    for (const by of [omar, erin]) expect((await x.ask(by)).status).toBe(403);
    expect((await x.ask(x.jordan, {}, x.jordan.id)).status).toBe(403);
    for (const over of [{ checks: [true, true, false] }, { reason: "Other" }, { reasonText: "short" }, { ticket: "none" }, { approverId: x.jordan.id }]) expect((await x.ask(x.jordan, over)).status).toBe(400);
    const id = body<{ id: string }>(await x.ask()).id; expect((await x.ask()).status).toBe(400); // one at a time
    expect((await x.decide(id, "approve", omar)).status).toBe(403); // not the named approver
    expect((await x.decide(id, "reject", x.casey)).status).toBe(200); expect(x.link()).toBe("");
    expect(error(await x.ask(x.jordan, {}, erin.id))).toMatch(/has an authenticator/);
  });
  it("asks for the approver's own confirmation, and two approvers for a privileged member", async () => {
    const x = await ready(); const omar = await x.member("omar@north.example", "Omar Diaz", [x.NORTH, "owner"]); x.dir.memberships.find((m) => m.userId === x.sam)!.role = "owner";
    const id = body<{ id: string; needs: number }>(await x.ask()); expect(id.needs).toBe(2);
    expect((await x.plain("POST", `ws/approvals/${id.id}/approve`, { reason: "Read the request and the checks" }, x.casey.cookie)).status).toBe(403);
    expect((await x.decide(id.id, "approve", x.casey)).status).toBe(200); expect(x.link()).toBe(""); expect((await x.decide(id.id, "approve", omar)).status).toBe(200); expect(x.link()).not.toBe("");
  });
  it("checks again at approval and when the link is used: an authenticator added, a second company", async () => {
    const x = await ready(); const id = body<{ id: string }>(await x.ask()).id; await x.signIn("sam@north.example");
    const late = await x.decide(id, "approve", x.casey); expect(late.status).toBe(409); expect(error(late)).toMatch(/has an authenticator.*Reject this request/); expect(x.link()).toBe("");
    const y = await ready(); const a = await y.approved(); y.dir.addMember(y.CONTOSO, y.sam, "analyst"); expect((await y.use(a.token)).status).toBe(400);
    const z = await ready(); const b = await z.approved(); await z.signIn("sam@north.example"); expect((await z.use(b.token)).status).toBe(400);
  });
  it("needs email, and says so when it is not set up or the message could not go", async () => {
    const x = await ready(); const mail = x.d.mail; x.d.mail = null; expect(error(await x.ask())).toMatch(/[Ee]mail is not set up/);
    x.d.mail = mail; const id = body<{ id: string }>(await x.ask()).id; x.d.mail = { ...mail!, send: async () => { throw new Error("down"); } };
    const r = await x.decide(id, "approve", x.casey); expect(body<{ warning?: string }>(r).warning).toMatch(/could not be emailed/); expect(body<Row[]>(await x.call("GET", "ws/data/people-approvals", {}, x.jordan.cookie))[0].linkUntil).toBeUndefined();
    x.d.mail = mail; const again = body<{ id: string }>(await x.ask()).id; x.d.mail = null; const later = await x.decide(again, "approve", x.casey); // it waits: nobody is told to reject it
    expect(later.status).toBe(409); expect(error(later)).toMatch(/[Ee]mail is not set up/); expect(error(later)).not.toMatch(/Reject/); x.d.mail = mail; expect((await x.decide(again, "approve", x.casey)).status).toBe(200);
  });
});

describe("Selvara staff restore someone in several companies, or a company's admin", () => {
  async function multi() {
    const x = await ready(); x.dir.addMember(x.CONTOSO, x.sam, "admin"); const robin = await x.member("robin@contoso.example", "Robin Vale", [x.CONTOSO, "admin"]);
    const drew = await x.staff("drew@platform.example", "Drew Hale", "support"); const ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); const mina = await x.staff("mina@platform.example", "Mina Cho", "super");
    const req = (over: Record<string, unknown> = {}) => x.call("POST", "admin/mfa/requests", { recovery: true, userId: x.sam, tenantId: x.NORTH, named: ravi.id, checks: ["call-back", "sponsor", "id"], reason: RECOVERY_REASONS[0], details: NOTES, ticket: "SEC-77", ...over }, drew.cookie);
    const say = (id: string, by: Who) => x.call("POST", `admin/approvals/${id}/approve`, { reason: "Read the request and the checks" }, by.cookie);
    return { ...x, robin, drew, ravi, mina, req, say };
  }
  it("their company's admins are refused, and the staff request sends the link once the named approver decides", async () => {
    const x = await multi(); const no = await x.ask(); expect(no.status).toBe(409); expect(error(no)).toMatch(/Contact Selvara support/); expect(error(no)).not.toMatch(/compan(y|ies) /);
    const r = await x.req(); expect(r.status).toBe(202); const id = body<{ id: string }>(r).id; expect(x.link()).toBe("");
    expect((await x.say(id, x.mina)).status).toBe(403); expect((await x.say(id, x.ravi)).status).toBe(200); const token = x.link(); expect(await x.valid(token)).toBe(true);
    const done = x.log("password.recovery.approved"); expect(done.map((e) => e.tenantId).sort()).toEqual([null, x.NORTH, x.CONTOSO].sort()); for (const e of done) expect(e.target).not.toMatch(/five minutes/);
    expect(done.find((e) => e.tenantId === x.NORTH)!.target).not.toMatch(/Contoso/);
    for (const a of [x.jordan.id, x.robin.id]) expect(x.told(a, /password recovery of Sam Lee/)).toHaveLength(1); expect(x.told(x.sam, /approved/)).toHaveLength(1);
    expect((await x.use(token)).status).toBe(204); expect(body<{ step: string }>(await x.tryPw(NEW)).step).toBe("enroll"); expect(x.log("auth.password.recovered").map((e) => e.tenantId)).toContain(null);
  });
  it("the requester withdraws it, also after approval while the link is unused; a leaver's link ends", async () => {
    const x = await multi(); const id = body<{ id: string }>(await x.req()).id; await x.say(id, x.ravi); const token = x.link();
    expect(body<{ requests: Row[] }>(await x.call("GET", "admin/mfa", {}, x.drew.cookie)).requests[0].linkUntil).toBeGreaterThan(x.w.clock);
    expect((await x.call("POST", `admin/mfa/requests/${id}/withdraw`, {}, x.mina.cookie)).status).toBe(403); expect(await x.valid(token)).toBe(true);
    expect((await x.call("POST", `admin/mfa/requests/${id}/withdraw`, {}, x.drew.cookie)).status).toBe(200); expect((await x.use(token)).status).toBe(400); expect(x.log("password.recovery.withdrawn").map((e) => e.tenantId).sort()).toEqual([null, x.NORTH].sort());
    expect(body<{ requests: Row[] }>(await x.call("GET", "admin/mfa", {}, x.drew.cookie)).requests[0]).toMatchObject({ id, status: "Withdrawn" }); // its history says so
    expect((await x.call("POST", `admin/mfa/requests/${id}/withdraw`, {}, x.drew.cookie)).status).toBe(409);
    const y = await multi(); await y.say(body<{ id: string }>(await y.req()).id, y.ravi); y.dir.memberships.find((m) => m.userId === y.sam && m.tenantId === y.NORTH)!.status = "Removed"; expect((await y.use(y.link())).status).toBe(400);
  });
  it("a newer staff request ends the link, also while its password is being refused; leaving another company does not", async () => {
    const x = await multi(); await x.say(body<{ id: string }>(await x.req()).id, x.ravi); const token = x.link(); const set = x.auth.setPassword.bind(x.auth); let meanwhile: () => Promise<unknown> = () => endSessions(x.d, x.sam, x.CONTOSO, "Offboarded");
    x.auth.setPassword = async () => { await meanwhile(); throw new PasswordRefused(["pwned"]); };
    expect((await x.use(token)).status).toBe(400); expect(await x.valid(token)).toBe(true);
    meanwhile = async () => expect((await x.req()).status).toBe(202); expect((await x.use(token)).status).toBe(400); expect(await x.valid(token)).toBe(false); x.auth.setPassword = set; expect((await x.use(token)).status).toBe(400);
  });
  it("is refused for someone with an authenticator, and an MFA reset stays its own request", async () => {
    const x = await multi(); expect(error(await x.req({ userId: x.robin.id, tenantId: x.CONTOSO }))).toMatch(/has an authenticator/);
    expect((await x.req({ reason: "Lost or replaced phone" })).status).toBe(400); expect(x.plat.requests.some((a) => a.kind === RECOVERY_ADMIN)).toBe(false); expect(RECOVERY_MEMBER).not.toBe(RECOVERY_ADMIN);
  });
});
