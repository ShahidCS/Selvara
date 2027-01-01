import { beforeEach, describe, expect, it, vi } from "vitest";
import { body, error, PW, world, type Who, type World } from "./identityHarness";
import type { Account } from "@/server/billing";
import type { SsoView } from "@/services/team";
import { runTick } from "@/server/scheduler";
import { requirementState } from "@/lib/ssoRequirement";

/* "Single sign-on required" and the plan (SOD_MATRIX section 38; CONTROLS AUTH-25): without a plan that includes single sign-on the requirement
   pauses and is kept; when the plan is back it applies again only once nobody would be locked out. Synthetic people only. */
let x: World; let jordan: Who; let casey: Who; let sky: Who;
beforeEach(async () => {
  x = world(); jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); casey = await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
  await x.sso(x.NORTH, ["north.example"], [{ id: jordan.id, name: "Jordan Reyes" }]); sky = await x.staff("sky@selvara.example", "Sky Nolan", "super");
});
/** Platform staff change the company's plan in Billing. */
const plan = async (name: string) => { const r = await x.call("POST", "admin/billing/accounts", { tenantId: x.NORTH, plan: name, cycle: "Monthly", currency: "USD", country: "US", contactName: "Robin Vale", contactEmail: "robin@company.example", address: "1 Test Street", method: "Invoice and bank transfer", reason: "The company changed its plan", ticket: "FIN-1201" }, sky.cookie); expect(r.status, error(r)).toBe(200); };
const account = (change: (a: Account) => void) => x.d.pstore!.tx({ id: null, name: "test", ip: "test" }, x.w.clock, async (t) => { const r = (await t.get<Account>("billing-account", x.NORTH))!; change(r.data); await t.update("billing-account", x.NORTH, r.data, r.version); });
const view = async () => body<SsoView>(await x.call("GET", "ws/data/sso", {}, jordan.cookie));
const byPassword = (email: string) => x.call("POST", "auth/sign-in", { email, password: PW });
const outsider = (name = "Sam Auditor", email = "sam@auditfirm.example") => x.person(email, name, [x.NORTH, "auditor"]);
const status = (id: string, to: "Active" | "Suspended") => { x.dir.memberships.find((m) => m.userId === id)!.status = to; };
const invite = (email: string) => x.call("POST", "team/invitations", { email, role: "auditor" }, jordan.cookie);
const count = () => ["paused", "held", "returned"].map((k) => x.log(`sso.requirement.${k}`).length);
/** The emails saying that a session ended because single sign-on is required. */
const mailed = () => x.outbox.filter((m) => /with single sign-on from now on/.test(m.subject)).map((m) => [m.to].flat().join());
/** Nobody is on the break-glass list, as stored. */
const nobodyListed = () => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const r = (await t.get<Record<string, unknown>>("sso-connection", "main"))!; await t.update("sso-connection", "main", { ...r.data, breakGlass: [] }, r.version); });
const PAUSED = /requirement is paused/; const HELD = /requirement stays paused/; const BACK = /required again/;

it("one rule decides the state", () => {
  const s = (o: Partial<Parameters<typeof requirementState>[0]>) => requirementState({ enforce: "all", entitled: true, connectionOn: true, pause: null, ...o });
  expect([s({}), s({ entitled: false }), s({ pause: { at: 1 } }), s({ connectionOn: false }), s({ enforce: "off", entitled: false, pause: { at: 1 } })]).toEqual(["on", "paused", "held", "suspended", "off"]);
});

describe("while the plan does not include single sign-on", () => {
  it("pauses the requirement, keeps the setting, and tells every company admin once", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); expect((await byPassword("casey@north.example")).status).toBe(409);
    await plan("Starter"); await plan("Starter");
    expect((await byPassword("casey@north.example")).status).toBe(200); expect((await x.dir.governanceOf(x.NORTH)).company.values["sso.enforce"]!.v).toBe("all");
    expect(count()).toEqual([1, 0, 0]); for (const a of [jordan, casey]) expect(x.told(a.id, PAUSED)).toHaveLength(1);
    const v = await view(); expect(v.enforce).toBe("all"); expect(v.requirement).toMatchObject({ state: "paused", since: expect.any(Number), text: expect.stringMatching(/plan does not include single sign-on.*setting is kept/) });
    const gov = body<{ settings: { key: string; paused?: string }[] }>(await x.call("GET", "team/governance", {}, jordan.cookie)).settings;
    expect(gov.find((s) => s.key === "sso.enforce")!.paused).toMatch(/plan does not include/); expect(gov.filter((s) => s.paused)).toHaveLength(1);
  });
  it("still invites, resumes and approves only people in the verified domains", async () => {
    const sam = await outsider(); status(sam, "Suspended"); await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter");
    const no = await invite("lee@partner.example"); expect(no.status).toBe(409); expect(error(no)).toMatch(/paused/); expect(error(no)).toMatch(/lee@partner\.example is outside/);
    expect((await x.call("POST", `ws/members/${sam}/resume`, { reason: "Back from their leave" }, jordan.cookie)).status).toBe(409);
    expect((await invite("avery@north.example")).status).toBe(200);
  });
  it("invites outside people when only the verified domains are covered, as before the pause", async () => {
    await x.setting(x.NORTH, "sso.enforce", "domain"); await plan("Starter"); expect((await invite("lee@partner.example")).status).toBe(200); expect((await view()).requirement!.state).toBe("paused");
  });
  it("keeps the break-glass list up to date: an admin can change it, and is told when nobody is left on it", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); expect((await view()).canBreakGlass).toBe(true);
    expect((await x.call("POST", "ws/sso/break-glass", { userIds: [casey.id] }, casey.cookie)).status).toBe(403); // the Company Owner, or an admin they delegated settings to
    expect(error(await x.call("POST", "ws/sso/break-glass", { userIds: [] }, jordan.cookie))).toMatch(/keep at least one/);
    expect((await x.call("POST", "ws/sso/break-glass", { userIds: [casey.id] }, jordan.cookie)).status).toBe(200); expect(await x.breakGlass(x.NORTH)).toEqual(["Casey Moss"]);
    const r = await x.call("POST", `ws/members/${casey.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie);
    expect(await x.breakGlass(x.NORTH)).toEqual([]); expect(body<{ warning: string }>(r).warning).toMatch(/No active break-glass admin is left.*paused/);
  });
  it("records nothing for a company that does not require it", async () => { await plan("Starter"); await plan("Enterprise"); expect(count()).toEqual([0, 0, 0]); expect((await view()).requirement).toBeNull(); });
});

describe("when the plan includes single sign-on again", () => {
  it("applies again at once when nobody would be locked out, and open password sessions end", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); const open = await x.signIn("casey@north.example"); await plan("Enterprise");
    expect(count()).toEqual([1, 0, 1]); for (const a of [jordan, casey]) expect(x.told(a.id, BACK)).toHaveLength(1);
    expect((await byPassword("casey@north.example")).status).toBe(409); expect((await x.call("GET", "auth/session", {}, open)).status).toBe(401);
    expect(mailed()).toEqual(["casey@north.example"]); // once; a break-glass admin keeps their session
    expect((await byPassword("jordan@north.example")).status).toBe(200); expect((await view()).requirement).toBeNull();
  });
  it("the open password sessions end with the next daily job when that was interrupted; the return is recorded and told once", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); const open = await x.signIn("casey@north.example"); const read = vi.spyOn(x.store, "sessionsOf").mockRejectedValueOnce(new Error("interrupted"));
    await plan("Enterprise"); expect(count()).toEqual([1, 0, 1]); expect(read).toHaveBeenCalled(); expect((await byPassword("casey@north.example")).status).toBe(409); expect(x.told(casey.id, BACK)[0].text).toMatch(/their other sessions are ended/);
    await runTick(x.d, ["sso-requirement"]); expect((await x.call("GET", "auth/session", {}, open)).status).toBe(401); expect(x.log("sso.sessions.ended")).toHaveLength(1); expect(mailed()).toEqual(["casey@north.example"]);
    read.mockClear(); await runTick(x.d, ["sso-requirement"]); expect(read).not.toHaveBeenCalled(); expect(mailed()).toHaveLength(1); expect(count()).toEqual([1, 0, 1]); expect(x.told(casey.id, BACK)).toHaveLength(1); // finished: nothing is read again
  });
  it("covers every active member and tells every admin, also those the member list leaves out for its length", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); const open = await x.signIn("casey@north.example"); 
    const all = x.dir.members.bind(x.dir);
    vi.spyOn(x.dir, "membersOutside").mockImplementation(async (t, domains) => (await all(t, "", "Active")).filter((m) => !domains.includes(m.email.split("@")[1])).map((m) => ({ name: m.person, email: m.email })));
    vi.spyOn(x.dir, "members").mockImplementation(async (...a) => (await all(...a)).filter((m) => m.userId !== casey.id)); // as the database cuts a long list
    await plan("Enterprise"); expect((await x.call("GET", "auth/session", {}, open)).status).toBe(401);
    await x.signIn("jordan@north.example"); expect(x.told(casey.id, /as a break-glass admin/)).toHaveLength(1);
  });
  it("stays paused once the one break-glass admin is suspended meanwhile, until another is named", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); expect((await x.call("POST", "ws/sso/break-glass", { userIds: [casey.id] }, jordan.cookie)).status).toBe(200); await plan("Starter");
    expect((await x.call("POST", `ws/members/${casey.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie)).status).toBe(200);
    await plan("Enterprise"); expect(count()).toEqual([1, 1, 0]); expect((await view()).requirement!.state).toBe("held");
    expect((await x.call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie)).status).toBe(200); expect(count()).toEqual([1, 1, 1]);
  });
  it("stays paused while an active member is outside the verified domains: nobody is locked out, and the admins get the list once", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); const sam = await outsider(); await plan("Enterprise"); await plan("Professional"); await runTick(x.d, ["sso-requirement"]);
    expect(count()).toEqual([1, 1, 0]); expect((await byPassword("casey@north.example")).status).toBe(200); expect((await byPassword("sam@auditfirm.example")).status).toBe(200);
    for (const a of [jordan, casey]) expect(x.told(a.id, HELD).map((n) => n.text)).toEqual([expect.stringContaining("Sam Auditor (sam@auditfirm.example)")]);
    expect(x.log("sso.requirement.held")[0].target).toMatch(/1 active member/); expect(x.log("sso.requirement.held")[0].target).not.toContain("Sam");
    expect((await view()).requirement).toMatchObject({ state: "held", text: expect.stringContaining("Sam Auditor (sam@auditfirm.example)") });
    expect((await invite("lee@partner.example")).status).toBe(409);
    expect((await x.call("POST", `ws/members/${sam}/suspend`, { reason: "Their engagement has ended" }, jordan.cookie)).status).toBe(200);
    expect(count()).toEqual([1, 1, 1]); expect((await byPassword("casey@north.example")).status).toBe(409);
  });
  it.each(["all", "domain"])("%s: stays paused until an active break-glass admin is named", async (to) => {
    await x.setting(x.NORTH, "sso.enforce", to); await plan("Starter");
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const c = (await t.get<object>("sso-connection", "main"))!; await t.update("sso-connection", "main", { ...c.data, breakGlass: [] }, c.version); });
    await plan("Enterprise"); expect(count()).toEqual([1, 1, 0]); expect((await byPassword("casey@north.example")).status).toBe(200); expect(x.told(casey.id, /break-glass admin first/)).toHaveLength(1);
    expect((await x.call("POST", "ws/sso/break-glass", { userIds: [jordan.id] }, jordan.cookie)).status).toBe(200);
    expect(count()).toEqual([1, 1, 1]); expect((await byPassword("casey@north.example")).status).toBe(409);
  });
  it("covers only the verified domains again when that is what was set: people outside do not hold it", async () => {
    await x.setting(x.NORTH, "sso.enforce", "domain"); await plan("Starter"); await outsider(); await plan("Enterprise");
    expect(count()).toEqual([1, 0, 1]); expect((await byPassword("sam@auditfirm.example")).status).toBe(200); expect((await byPassword("casey@north.example")).status).toBe(409);
  });
  it("applies once the domain of the people outside is verified", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); await outsider(); await plan("Enterprise");
    x.dir.domainRows.push({ ...x.dir.domainRows[0], id: "dom-audit", domain: "auditfirm.example", status: "Pending", verifiedAt: null }); x.d.txt = async () => [["selvara-domain-verification=t"]];
    expect((await x.call("POST", "team/domains/dom-audit/verify", {}, jordan.cookie)).status).toBe(200); expect(count()).toEqual([1, 1, 1]);
  });
  it("applies once a second admin approves requiring it only for the verified domains", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); await outsider(); await plan("Enterprise");
    const ask = async (value: string) => { const id = body<{ id: string }>(await x.call("POST", "team/governance/sso.enforce", { value, reason: "The auditors have their own accounts" }, jordan.cookie)).id; const r = await x.call("POST", `team/approvals/${id}/approve`, { reason: "Checked with the identity team" }, casey.cookie); expect(r.status, error(r)).toBe(200); };
    await ask("domain"); expect(count()).toEqual([1, 1, 1]);
    expect((await byPassword("sam@auditfirm.example")).status).toBe(200); expect((await byPassword("casey@north.example")).status).toBe(409);
  });
  it("ends the pause without a word when single sign-on is no longer required", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); const id = body<{ id: string }>(await x.call("POST", "team/governance/sso.enforce", { value: "off", reason: "We no longer use the provider" }, jordan.cookie)).id;
    expect((await x.call("POST", `team/approvals/${id}/approve`, { reason: "Checked with the identity team" }, casey.cookie)).status).toBe(200); await outsider(); await plan("Enterprise");
    expect(count()).toEqual([1, 0, 0]); expect((await invite("lee@partner.example")).status).toBe(200);
  });
  it("is noticed when an invoice puts the asked-for plan or the end of a trial in force", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); await account((a) => { a.nextPeriod = "2027-01-01"; a.pendingPlan = { plan: "Professional", requestedBy: "Jordan Reyes", at: x.w.clock, source: "PR-1" }; });
    expect((await byPassword("casey@north.example")).status).toBe(200); const r = await x.call("POST", "admin/billing/issue", { upTo: "2027-01-02" }, sky.cookie); expect(r.status, error(r)).toBe(200);
    expect(count()).toEqual([1, 0, 1]);
  });
  it("a lapse nobody had recorded is recorded before the plan returns, so the check is made", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await account((a) => { a.plan = "Starter"; }); await outsider(); expect((await byPassword("casey@north.example")).status).toBe(200);
    await plan("Enterprise"); expect(count()).toEqual([1, 1, 0]); expect((await byPassword("sam@auditfirm.example")).status).toBe(200);
  });
  it("the same when an invoice puts the plan in force", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await account((a) => { a.plan = "Starter"; a.nextPeriod = "2027-01-01"; a.pendingPlan = { plan: "Professional", requestedBy: "Jordan Reyes", at: x.w.clock, source: "PR-1" }; }); await outsider();
    expect((await x.call("POST", "admin/billing/issue", { upTo: "2027-01-02" }, sky.cookie)).status).toBe(200);
    expect(count()).toEqual([1, 1, 0]); expect((await byPassword("sam@auditfirm.example")).status).toBe(200);
  });
  it("the scheduled job records what was missed, once", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await account((a) => { a.plan = "Starter"; }); await runTick(x.d, ["sso-requirement"]); await runTick(x.d, ["sso-requirement"]); expect(count()).toEqual([1, 0, 0]);
    await account((a) => { a.plan = "Enterprise"; }); expect((await byPassword("casey@north.example")).status).toBe(200); // not before the check
    await runTick(x.d, ["sso-requirement"]); await runTick(x.d, ["sso-requirement"]); expect(count()).toEqual([1, 0, 1]);
  });
  it("the scheduled job tells the company admins once that nobody is on the break-glass list", async () => {
    const NOBODY = /No active break-glass admin is left/; const told = () => [jordan, casey].map((a) => x.told(a.id, NOBODY).length); const job = () => runTick(x.d, ["sso-requirement"]);
    await x.setting(x.NORTH, "sso.enforce", "all"); await job(); expect(told()).toEqual([0, 0]); // somebody is on it
    await nobodyListed(); await job(); await job(); expect(told()).toEqual([1, 1]); expect(count()).toEqual([0, 0, 0]);
  });
  it("the scheduled job takes off the list who is no longer an active company admin", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); status(jordan.id, "Suspended"); await runTick(x.d, ["sso-requirement"]); await runTick(x.d, ["sso-requirement"]);
    expect(await x.breakGlass(x.NORTH)).toEqual([]); expect(x.told(casey.id, /Jordan Reyes is no longer an active company admin.*No active break-glass admin is left/)).toHaveLength(1); expect(x.told(jordan.id, /break-glass/)).toHaveLength(0);
  });
  it("the scheduled job leaves an empty list alone while the requirement is off, paused or held", async () => {
    await nobodyListed(); const nobody = () => x.told(casey.id, /No active break-glass admin is left/).length; const job = () => runTick(x.d, ["sso-requirement"]);
    await job(); await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); await job(); expect(nobody()).toBe(0);
    await plan("Enterprise"); await job(); expect(count()).toEqual([1, 1, 0]); expect(nobody()).toBe(0); // the notice about what it waits for says it
  });
  it("applies with the connection when that is off: turning it on makes the same check", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await plan("Starter"); await x.call("POST", "ws/sso/connection/disable", { reason: "Identity provider outage drill" }, jordan.cookie); await outsider(); await plan("Enterprise");
    expect(count()).toEqual([1, 0, 1]); expect(x.log("sso.requirement.returned")[0].target).toMatch(/once the connection is turned on/); expect((await byPassword("sam@auditfirm.example")).status).toBe(200);
    expect(error(await x.call("POST", "ws/sso/connection/activate", {}, jordan.cookie))).toMatch(/outside your verified domains/);
  });
  it("a sign-in never reads the member list, paused, held or in force", async () => {
    await x.setting(x.NORTH, "sso.enforce", "all"); await outsider(); const scan = vi.spyOn(x.dir, "membersOutside"); const all = vi.spyOn(x.dir, "members");
    const quiet = async () => { scan.mockClear(); all.mockClear(); await byPassword("casey@north.example"); expect(scan).not.toHaveBeenCalled(); expect(all).not.toHaveBeenCalled(); };
    await quiet(); await plan("Starter"); await quiet(); await plan("Enterprise"); await quiet();
  });
});
