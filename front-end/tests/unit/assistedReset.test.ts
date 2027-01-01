import { describe, expect, it } from "vitest";
import { ASSISTED_RESETS, RESET_ASSISTED_BLOCK, RESET_NOT_HERE, RESET_NOW_YOURS, resetPath } from "@/lib/assistedReset";
import { RECOVERY_REASONS } from "@/lib/passwordRecovery";
import type { ResetReview } from "@/lib/resetReview";
import { runTick } from "@/server/scheduler";
import { body, error, world, type Who } from "./identityHarness";

/* The MFA reset or password recovery of an ordinary member of a company where nobody else could approve it (owner decision 2026-12-30;
   SOD_MATRIX sections 3 and 4): the company's admin asks, an elevated Selvara super admin decides. Synthetic people and companies only. */
const NOTES = "Called back on the number on file; spoke for five minutes"; const WHY = "Checked with the company on a call";
const MFA = "mfa-reset-member"; const RECOVERY = "password-recovery-member"; const KINDS = [MFA, RECOVERY] as const;
interface Row { id: string; kind: string; title: string; company: string; requester: string; block: string | null; detail: { name: string }; review: ResetReview }
interface Own { id: string; kind: string; status: string; block?: string | null; approverRoles: string[]; approvals: { by: string }[]; linkUntil?: number }

async function ready() {
  const x = world(); const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); const avery = await x.member("avery@north.example", "Avery Stone", [x.NORTH, "employee"]);
  const sam = await x.person("sam@north.example", "Sam Lee", [x.NORTH, "analyst"]); const ravi = await x.staff("ravi@platform.example", "Ravi Shah", "super"); x.outbox.length = 0;
  const subject = (kind: string) => (kind === MFA ? avery.id : sam);
  const ask = (kind: string, over: Record<string, unknown> = {}, by: Who = jordan, who = subject(kind)) => x.call("POST", `ws/people/${who}/${kind === MFA ? "mfa-reset" : "password-recovery"}`, { checks: [true, true, true], reason: kind === MFA ? "Lost authenticator device" : RECOVERY_REASONS[0], reasonText: NOTES, ticket: "SEC-12", ...over }, by.cookie);
  const id = async (kind: string) => { const r = await ask(kind); expect(r.status, error(r)).toBe(200); return body<{ id: string }>(r).id; };
  const list = async (by: Who = ravi) => body<Row[]>(await x.call("GET", "admin/assisted-requests", {}, by.cookie));
  const decide = (rid: string, how = "approve", by: Who = ravi, reason = WHY) => x.call("POST", `admin/assisted-requests/${rid}/${how}`, { reason }, by.cookie);
  const mine = async (by: Who = jordan) => body<Own[]>(await x.call("GET", "ws/data/people-approvals", {}, by.cookie));
  const colleague = (role = "admin") => x.member("casey@north.example", "Casey Moss", [x.NORTH, role]);
  const link = () => x.outbox.filter((m) => /#recover=/.test(m.text)).at(-1)?.text.match(/#recover=([\w-]{43})/)?.[1] ?? "";
  const m = (userId: string) => x.dir.memberships.find((y) => y.userId === userId && y.tenantId === x.NORTH)!;
  return { ...x, jordan, avery, sam, ravi, subject, ask, id, list, decide, mine, colleague, link, m };
}

describe("a member's reset that nobody else in the company could approve", () => {
  it("goes to Selvara only when one approval is needed and nobody could give it", () => {
    expect(resetPath(1, 1)).toBe("company"); expect(resetPath(1, 0)).toBe("platform"); expect(resetPath(2, 2)).toBe("company"); expect(resetPath(2, 1)).toBe("refused"); expect(resetPath(2, 0)).toBe("refused"); expect(ASSISTED_RESETS).toEqual(KINDS);
  });
  it.each(KINDS)("%s: the admin asks with the identity checks, and every super admin is told that it waits, without the person's name", async (kind) => {
    const x = await ready(); expect(error(await x.ask(kind, { checks: [true, true, false] }))).toMatch(/all three identity checks/); expect(error(await x.ask(kind, { ticket: "" }))).toMatch(/ticket/i);
    const r = await x.ask(kind); expect(r.status, error(r)).toBe(200); expect(r.body).toMatchObject({ needs: 1, assisted: true });
    const told = x.told(x.ravi.id, /Northwind Test \(northwind\)/); expect(told).toHaveLength(1); expect(told[0].text).toMatch(kind === MFA ? /nobody else who could approve it.*MFA reset of a member/ : /nobody else who could approve it.*password recovery of a member/);
    expect(told[0]).toMatchObject({ link: "/admin/customers/assisted" }); expect(x.outbox.filter((y) => y.to === x.ravi.email)).toHaveLength(1); expect(JSON.stringify([told, x.outbox])).not.toMatch(/Avery|Sam Lee/);
    expect(x.log(kind === MFA ? "person.mfa.reset.requested" : "person.password.recovery.requested").at(-1)!.target).toMatch(/ticket SEC-12; Selvara platform staff decide it \(platform-assisted\); identity checks confirmed/);
    const own = (await x.mine())[0]; expect(own).toMatchObject({ kind, status: "Pending", approverRoles: ["platform"] }); expect(own.block).toBe(RESET_ASSISTED_BLOCK); expect(error(await x.ask(kind))).toMatch(/already pending/);
    expect((await x.call("POST", `ws/approvals/${own.id}/approve`, { reason: WHY }, x.jordan.cookie)).status).toBe(403); // the requester never decides
    x.w.clock += 13 * 3600_000; await runTick(x.d, ["platform-decision-reminders"]); expect(x.told(x.ravi.id, /^Reminder: Northwind Test/)).toHaveLength(1);
  });
  it("an elevated super admin reads the checks and the notes, approves with a reason, and the reset is made and recorded in both logs", async () => {
    const x = await ready(); const rid = await x.id(MFA); const row = (await x.list()).find((r) => r.id === rid)!;
    expect(row).toMatchObject({ kind: MFA, company: "Northwind Test", requester: "Jordan Reyes", block: null, detail: { name: "Avery Stone" }, review: { reason: "Lost authenticator device", ticket: "SEC-12", notes: NOTES } }); expect(row.review.checks).toHaveLength(3); expect(JSON.stringify(row)).not.toContain(x.avery.id);
    expect((await x.decide(rid, "approve", x.ravi, "short")).status).toBe(400); expect((await x.decide(rid, "approve", x.jordan)).status).toBe(403); expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(true);
    const done = await x.decide(rid); expect(done.status, error(done)).toBe(200); expect(done.body).toEqual({ status: "Approved" }); expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(false);
    expect((await x.call("GET", "ws/members", {}, x.avery.cookie)).status).toBe(401); // every session ended
    expect(x.told(x.avery.id, /two-step verification was reset by Selvara platform staff/)).toHaveLength(1); const mail = x.outbox.filter((m) => m.to === x.avery.email); expect(mail).toHaveLength(1); expect(mail[0].text).toMatch(/reset by Selvara platform staff after an identity check/);
    expect(x.told(x.jordan.id, /Selvara platform staff approved "Reset MFA for Avery Stone"/)).toEqual([expect.objectContaining({ link: "/ws/people" })]);
    const own = (await x.mine())[0]; expect(own.status).toBe("Approved"); expect(own.approvals.map((a) => a.by)).toEqual(["Selvara platform staff"]); expect(JSON.stringify(own)).not.toMatch(/Ravi/);
    expect(x.log("person.mfa.reset")).toEqual([expect.objectContaining({ tenantId: x.NORTH, actor: "Platform", target: expect.stringMatching(/^Avery Stone; approved by Selvara platform staff \(platform-assisted\); reason: Lost authenticator device; ticket SEC-12/) })]);
    expect(x.log(`approval.${MFA}.approved`)).toHaveLength(1); expect(x.log("platform.assist.approved")).toEqual([expect.objectContaining({ tenantId: null, actor: "Ravi Shah", target: expect.stringMatching(/northwind: Reset MFA for Avery Stone.*Checked with the company/) })]);
    expect(x.store.auditLog.filter((e) => e.tenantId === x.NORTH).some((e) => /Ravi/.test(JSON.stringify(e)))).toBe(false); expect(x.store.auditLog.some((e) => e.target.includes("five minutes"))).toBe(false); expect((await x.decide(rid)).status).toBe(404); // once
  });
  it("a password recovery sends the link to the person's own address only, and its requester may withdraw it unused", async () => {
    const x = await ready(); const rid = await x.id(RECOVERY); expect(x.link()).toBe(""); const r = await x.decide(rid); expect(r.status, error(r)).toBe(200); expect(JSON.stringify(r.body)).not.toContain("recover=");
    const mail = x.outbox.filter((m) => /#recover=/.test(m.text)); expect(mail.map((m) => m.to)).toEqual(["sam@north.example"]); expect(mail[0].text).toMatch(/approved by Selvara platform staff/);
    const valid = async () => body<{ valid: boolean }>(await x.plain("POST", "auth/account-recovery/check", { token: x.link() })).valid; expect(await valid()).toBe(true); expect((await x.mine())[0].linkUntil).toBeGreaterThan(x.w.clock);
    expect((await x.call("POST", `ws/approvals/${rid}/withdraw`, {}, x.jordan.cookie)).status).toBe(200); expect(await valid()).toBe(false);
    expect(x.log("person.password.recovery").at(-1)!.target).toMatch(/approved by Selvara platform staff.*single-use link goes to the person's own email address/);
  });
  it("a rejection changes nothing, is in both logs, and whoever asked reads the reason", async () => {
    const x = await ready(); const rid = await x.id(MFA); expect((await x.decide(rid, "reject", x.ravi, "The company did not confirm it")).status).toBe(200); expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(true);
    expect(x.told(x.jordan.id, /Selvara platform staff rejected "Reset MFA for Avery Stone": The company did not confirm it/)).toHaveLength(1); expect(x.told(x.avery.id, /reset/)).toHaveLength(0);
    expect(x.log("person.mfa.reset.rejected")[0].target).toMatch(/The company did not confirm it/); expect(x.log("platform.assist.rejected")).toHaveLength(1);
  });
  it.each(KINDS)("%s: the company decides while somebody else could approve it, a Process Owner included, and a suspended one does not count", async (kind) => {
    for (const role of ["admin", "owner"]) {
      const x = await ready(); const casey = await x.colleague(role); expect(error(await x.ask(kind))).toMatch(/Choose a named approver/); expect((await x.ask(kind, { approverId: casey.id })).body).not.toHaveProperty("assisted"); expect(await x.list()).toEqual([]);
      const y = await ready(); await y.colleague(role).then((c) => { y.m(c.id).status = "Suspended"; }); expect((await y.ask(kind)).body).toMatchObject({ assisted: true });
    }
  });
  it.each(KINDS)("%s: when somebody could approve it meanwhile Selvara decides neither way, and the company asks again", async (kind) => {
    const x = await ready(); const rid = await x.id(kind); const casey = await x.colleague("owner"); expect((await x.mine())[0].block).toBe(RESET_NOW_YOURS);
    for (const how of ["approve", "reject", "approve"]) { const r = await x.decide(rid, how); expect(r.status).toBe(409); expect(error(r)).toMatch(/somebody else who can approve this now/); } expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(true); expect(x.link()).toBe("");
    expect(x.told(x.jordan.id, /Your company can now decide it/)).toEqual([expect.objectContaining({ link: "/ws/people", text: expect.stringMatching(/Ask again and name an approver/) })]); // once
    const again = await x.ask(kind, { approverId: casey.id }); expect(again.status, error(again)).toBe(200); const rows = await x.mine(); expect(rows.find((r) => r.id === rid)!.status).toBe("Withdrawn"); expect(x.log(`approval.${kind}.withdrawn`)[0].target).toMatch(/somebody else in the company could approve it/);
    expect(await x.list()).toEqual([]); expect((await x.decide(rid)).status).toBe(404); expect((await x.call("POST", `ws/approvals/${body<{ id: string }>(again).id}/approve`, { reason: WHY }, casey.cookie)).status).toBe(200);
  });
  it.each(KINDS)("%s: an admin who takes over from the one who asked asks again, also when nobody else could approve theirs", async (kind) => {
    const x = await ready(); const rid = await x.id(kind); const casey = await x.colleague(); x.m(x.jordan.id).status = "Suspended"; expect((await x.mine(casey))[0].block).toBe(RESET_NOW_YOURS);
    const no = await x.decide(rid); expect(no.status).toBe(409); expect(error(no)).toMatch(/A Company Admin there asks again/); expect(x.told(x.jordan.id, /can now decide it/)).toHaveLength(0);
    const again = await x.ask(kind, {}, casey); expect(again.status, error(again)).toBe(200); expect(again.body).toMatchObject({ assisted: true }); expect(x.log(`approval.${kind}.withdrawn`)[0].target).toMatch(/somebody else in the company could approve it/);
    expect((await x.mine(casey)).map((a) => [a.id === rid, a.status, a.block ?? null])).toEqual([[false, "Pending", RESET_ASSISTED_BLOCK], [true, "Withdrawn", null]]); expect((await x.list()).map((a) => a.requester)).toEqual(["Casey Moss"]);
    expect(error(await x.ask(kind, {}, casey))).toMatch(/already pending/); expect((await x.decide(body<{ id: string }>(again).id)).status).toBe(200);
  });
  it("two super admins who decide at once decide it once", async () => {
    const x = await ready(); const zed = await x.staff("zed@platform.example", "Zed Orr", "super"); const rid = await x.id(MFA); const reset = x.auth.resetMfa.bind(x.auth); let resets = 0; x.auth.resetMfa = async (id) => { resets++; await new Promise((r) => setTimeout(r, 5)); return reset(id); };
    const out = await Promise.all([x.decide(rid), x.decide(rid, "approve", zed), x.decide(rid, "reject", zed)]); expect(out.filter((r) => r.status === 200)).toHaveLength(1); expect(resets).toBeLessThanOrEqual(1);
    expect(x.store.auditLog.filter((e) => e.tenantId === x.NORTH && /^approval\.mfa-reset-member\.(approved|rejected)$/.test(e.action))).toHaveLength(1); expect(x.store.auditLog.filter((e) => e.action.startsWith("platform.assist."))).toHaveLength(1);
  });
  it.each(["standard", "regulated"] as const)("on the %s plan nobody in the company decides it by calling the routes, whatever their role, and only the person who asked withdraws it", async (tier) => {
    const x = await ready(); x.dir.govPlatform.set(x.NORTH, { tier, locks: {} }); const rid = await x.id(MFA);
    for (const role of ["admin", "owner", "analyst", "auditor", "billing", "employee"]) {
      const who = await x.member(`${role}@north.example`, `Quinn ${role}`, [x.NORTH, role]); if (role !== "billing") x.m(who.id).duties = ["compliance_lead"];
      for (const how of ["approve", "reject", "withdraw"]) for (const path of [`ws/approvals/${rid}/${how}`, `team/approvals/${rid}/${how}`, `admin/assisted-requests/${rid}/${how}`]) expect([403, 404], `${role} ${path}`).toContain((await x.call("POST", path, { reason: WHY }, who.cookie)).status);
      const said = error(await x.call("POST", `ws/approvals/${rid}/approve`, { reason: WHY }, who.cookie)); if (role === "admin" || role === "owner") expect(said).toBe(RESET_NOT_HERE); x.m(who.id).status = "Suspended";
    }
    expect(error(await x.call("POST", `ws/approvals/${rid}/approve`, { reason: WHY }, x.jordan.cookie))).toBe(RESET_NOT_HERE); expect((await x.mine())[0].status).toBe("Pending"); expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(true); expect((await x.decide(rid)).status).toBe(200);
  });
  it.each(KINDS)("%s: somebody privileged keeps the stricter rule, by role and by access", async (kind) => {
    const x = await ready(); const who = x.subject(kind); const role = x.m(who).role; x.m(who).role = "owner"; expect(error(await x.ask(kind))).toMatch(/needs 2 eligible approver/); x.m(who).role = role;
    const rid = await x.id(kind); await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("grant", "G-9", { id: "G-9", userId: who, system: "Identity admin console", level: "Admin" }));
    const late = await x.decide(rid); expect(late.status).toBe(409); expect(error(late)).toMatch(/holds privileged access now, so two people of their company approve it\. Reject this request\./); expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(true); expect((await x.decide(rid, "reject")).status).toBe(200);
    expect(error(await x.ask(kind))).toMatch(/needs 2 eligible approver/);
  });
  it.each(KINDS)("%s: is checked again at the decision: the person left, works in a second company, or the requester is no admin any more", async (kind) => {
    const x = await ready(); const rid = await x.id(kind); const who = x.subject(kind); const no = async (re: RegExp) => { const r = await x.decide(rid); expect(r.status).toBe(409); expect(error(r)).toMatch(re); expect(error(r)).toMatch(/Reject this request/); };
    x.m(who).status = "Suspended"; await no(/not an active member/); x.m(who).status = "Active"; x.dir.addMember(x.CONTOSO, who, "employee"); await no(/more than one company.*MFA Resets/); x.dir.memberships.splice(x.dir.memberships.findIndex((y) => y.userId === who && y.tenantId === x.CONTOSO), 1);
    x.m(x.jordan.id).role = "employee"; await no(/no longer an active admin/); x.m(x.jordan.id).role = "admin"; expect(x.log("platform.assist.approved")).toHaveLength(0); expect((await x.decide(rid)).status).toBe(200);
  });
  it("a super admin who belongs to the company, or is not elevated, never decides it, and support never sees it", async () => {
    const x = await ready(); const rid = await x.id(MFA); const drew = await x.staff("drew@platform.example", "Drew Hale", "support"); expect((await x.call("GET", "admin/assisted-requests", {}, drew.cookie)).status).toBe(403); expect((await x.decide(rid, "approve", drew)).status).toBe(403);
    const sky = await x.staff("sky@platform.example", "Sky Nolan", "super"); x.dir.addMember(x.NORTH, sky.id, "employee"); expect((await x.list(sky))[0].block).toMatch(/belong to this company/);
    for (const how of ["approve", "reject"]) { const r = await x.decide(rid, how, sky); expect(r.status).toBe(403); expect(error(r)).toMatch(/another platform super admin decides it/); }
    for (const e of x.plat.elevations) e.endedAt = x.w.clock; expect((await x.decide(rid)).status).toBe(403); expect((await x.list())[0].block).toMatch(/Elevate/); expect(await x.auth.mfaEnrolled(x.avery.id)).toBe(true);
  });
  it("a reset that fails leaves the request waiting, and one that runs out is closed", async () => {
    const x = await ready(); const rid = await x.id(MFA); const reset = x.auth.resetMfa.bind(x.auth); x.auth.resetMfa = async () => { throw new Error("not reachable"); };
    expect((await x.decide(rid)).status).toBe(500); expect((await x.mine())[0].status).toBe("Pending"); expect(x.log("person.mfa.reset")).toHaveLength(0); x.auth.resetMfa = reset;
    x.w.clock += 25 * 3600_000; const jordan = { ...x.jordan, cookie: await x.signIn(x.jordan.email) }; expect((await x.mine(jordan))[0].status).toBe("Expired"); expect(x.told(x.jordan.id, /expired|ran out/i)).toHaveLength(1);
  });
  it("without email, a password recovery is not asked for, and one that cannot be sent says so", async () => {
    const x = await ready(); const rid = await x.id(RECOVERY); const send = x.d.mail!.send; x.d.mail!.send = async (m) => { if (/#recover=/.test(m.text)) throw new Error("not reachable"); return send(m); };
    const r = await x.decide(rid); expect(r.status).toBe(200); expect(body<{ warning?: string }>(r).warning).toMatch(/link could not be emailed/);
  });
});
