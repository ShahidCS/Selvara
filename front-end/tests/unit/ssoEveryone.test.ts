import { describe, expect, it } from "vitest";
import { body, error, world } from "./identityHarness";
import { sha256Hex } from "@/server/crypto";
import { domainRecheck } from "@/server/domains";

/* "Single sign-on required: Everyone" (SOD_MATRIX section 38): it needs every active member inside the verified domains, when it is asked
   for and when it is approved, and while it is in force nobody outside them is invited, added or let back in. Synthetic people only. */
const WHY = "Single sign-on is our identity control now";
async function ready(o: { second?: boolean } = {}) {
  const x = world(); const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]);
  const casey = o.second === false ? null : await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
  await x.sso(x.NORTH, ["north.example"], [{ id: jordan.id, name: "Jordan Reyes" }]);
  const ask = (value: string) => x.call("POST", "team/governance/sso.enforce", { value, reason: WHY }, jordan.cookie);
  const decide = (id: string, cookie: string) => x.call("POST", `team/approvals/${id}/approve`, { reason: "Checked with the identity team" }, cookie);
  return { ...x, jordan, casey: casey!, ask, decide };
}
const outside = /outside your verified domains/;

describe("requiring single sign-on for everyone", () => {
  it("is refused while an active member is outside the verified domains, and names them", async () => {
    const x = await ready(); await x.person("sam@auditfirm.example", "Sam Auditor", [x.NORTH, "auditor"]); await x.person("lee@partner.example", "Lee Park", [x.NORTH, "analyst"]);
    const r = await x.ask("all"); expect(r.status).toBe(409);
    expect(error(r)).toMatch(outside); expect(error(r)).toContain("Lee Park (lee@partner.example), Sam Auditor (sam@auditfirm.example)"); expect(error(r)).toContain("People in the verified domains");
    expect(x.log("approval.team-setting.requested")).toHaveLength(0);
    expect((await x.ask("domain")).status).toBe(202); // the people outside are not affected by this one
  });
  it("counts only active members, and any member of the verified domains is inside", async () => {
    const x = await ready(); const gone = await x.person("old@auditfirm.example", "Old Auditor", [x.NORTH, "auditor"]);
    x.dir.memberships.find((m) => m.userId === gone)!.status = "Removed"; await x.person("elsewhere@contoso.example", "Elsa Where", [x.CONTOSO, "employee"]);
    expect((await x.ask("all")).status).toBe(202);
  });
  it("is checked again when the second admin approves it, who sees the same list", async () => {
    const x = await ready(); const id = body<{ id: string }>(await x.ask("all")).id;
    await x.person("sam@auditfirm.example", "Sam Auditor", [x.NORTH, "auditor"]);
    const r = await x.decide(id, x.casey.cookie); expect(r.status).toBe(409); expect(error(r)).toContain("Sam Auditor (sam@auditfirm.example)");
    expect((await x.dir.governanceOf(x.NORTH)).company.values["sso.enforce"]).toBeUndefined();
    x.dir.memberships.find((m) => m.role === "auditor")!.status = "Suspended";
    expect((await x.decide(id, x.casey.cookie)).status).toBe(200);
  });
  it("tells platform staff deciding for a company with one admin how many people, not who", async () => {
    const x = await ready({ second: false }); const id = body<{ id: string }>(await x.ask("all")).id; await x.person("sam@auditfirm.example", "Sam Auditor", [x.NORTH, "auditor"]);
    const dana = await x.staff("dana@platform.example", "Dana Whitfield", "super");
    const r = await x.call("POST", `admin/assisted-requests/${id}/approve`, { reason: "Verified with the customer on a call" }, dana.cookie);
    expect(r.status).toBe(409); expect(error(r)).toMatch(/1 active member is outside/); expect(error(r)).not.toContain("Sam");
  });
  it("lists at most 20 people and says how many more there are", async () => {
    const x = await ready(); for (let i = 0; i < 23; i++) await x.person(`p${String(i).padStart(2, "0")}@partner.example`, `Person ${String(i).padStart(2, "0")}`, [x.NORTH, "employee"]);
    expect(error(await x.ask("all"))).toMatch(/^23 active members .*Person 19 \(p19@partner\.example\) and 3 more/);
  });
  it("is checked when the connection is turned on again", async () => {
    const x = await ready(); await x.setting(x.NORTH, "sso.enforce", "all"); await x.call("POST", "ws/sso/connection/disable", { reason: "Identity provider outage drill" }, x.jordan.cookie);
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => { const c = (await t.get<object>("sso-connection", "main"))!; await t.update("sso-connection", "main", { ...c.data, status: "Tested", test: { ok: true, at: x.w.clock, by: "Jordan Reyes" } }, c.version); });
    const sam = await x.person("sam@auditfirm.example", "Sam Auditor", [x.NORTH, "auditor"]);
    expect(error(await x.call("POST", "ws/sso/connection/activate", {}, x.jordan.cookie))).toMatch(outside);
    x.dir.memberships.find((m) => m.userId === sam)!.status = "Suspended";
    expect((await x.call("POST", "ws/sso/connection/activate", {}, x.jordan.cookie)).status).toBe(200);
  });
});

describe("while single sign-on is required for everyone", () => {
  const later = /requires single sign-on for everyone/;
  async function inForce() { const x = await ready(); await x.setting(x.NORTH, "sso.enforce", "all"); return x; }
  it("invites only addresses in the verified domains, in every role", async () => {
    const x = await inForce();
    for (const role of ["employee", "auditor", "admin"]) expect(error(await x.call("POST", "team/invitations", { email: "sam@auditfirm.example", role }, x.jordan.cookie)), role).toMatch(later);
    expect((await x.call("POST", "team/invitations", { email: "avery@north.example", role: "employee" }, x.jordan.cookie)).status).toBe(200);
  });
  it("holds an earlier invitation: no new link, no approval, and the person who opens it is told what to do", async () => {
    const x = await ready();
    const id = body<{ id: string }>(await x.call("POST", "team/invitations", { email: "sam@auditfirm.example", role: "auditor" }, x.jordan.cookie)).id;
    const ask = body<{ id: string }>(await x.call("POST", "team/invitations", { email: "lee@partner.example", role: "admin" }, x.jordan.cookie)).id;
    const token = x.outbox.at(-1)!.text.match(/#invite=([\w-]{43})/)![1]; await x.setting(x.NORTH, "sso.enforce", "all");
    expect(error(await x.call("POST", `team/invitations/${id}/link`, {}, x.jordan.cookie))).toMatch(later);
    expect(error(await x.decide(ask, x.casey.cookie))).toMatch(later);
    const open = await x.call("POST", "auth/invitations/context", { token }); expect(open.status).toBe(409); expect(error(open)).toMatch(/Ask a company admin of Northwind Test/);
    expect((await x.call("POST", "auth/join-requests", { invite: token, name: "Sam Auditor", email: "sam@auditfirm.example", password: "Meadow-kettle-Prism-48" })).status).toBe(202);
    expect(await x.store.profileByEmail("sam@auditfirm.example")).toBeNull();
    await x.setting(x.NORTH, "sso.enforce", "domain"); // the invitation is still open, and works again
    expect(await x.dir.invitationByToken(await sha256Hex(token))).not.toBeNull(); expect((await x.call("POST", "auth/invitations/context", { token })).status).toBe(200);
  });
  it("approves a request to join, and resumes a member, only inside the verified domains", async () => {
    const x = await inForce(); const sam = await x.person("sam@auditfirm.example", "Sam Auditor", [x.NORTH, "employee"]); const row = x.dir.memberships.find((m) => m.userId === sam)!;
    row.status = "Pending"; expect(error(await x.call("POST", `team/join-requests/${sam}/approve`, { reason: "Works with us this year" }, x.jordan.cookie))).toMatch(later);
    row.status = "Suspended"; expect(error(await x.call("POST", `ws/members/${sam}/resume`, { reason: "Back from their leave" }, x.jordan.cookie))).toMatch(later);
    expect(row.status).toBe("Suspended");
  });
  it("keeps a verified domain that active members use, and tells the admins when its record is lost", async () => {
    const x = await inForce(); await x.person("avery@branch.example", "Avery Stone", [x.NORTH, "employee"]);
    x.dir.domainRows.push({ ...x.dir.domainRows[0], id: "dom-branch", domain: "branch.example" }, { ...x.dir.domainRows[0], id: "dom-spare", domain: "spare.example" });
    const gone = (id: string) => x.call("DELETE", `team/domains/${id}`, {}, x.jordan.cookie);
    expect(error(await gone("dom-branch"))).toContain("Avery Stone (avery@branch.example)"); expect((await gone("dom-spare")).status).toBe(200);
    const row = x.dir.domainRows.find((q) => q.id === "dom-branch")!; row.failures = 2; row.lastCheckAt = x.w.clock - 8 * 86_400_000; x.dir.domainRows[0].lastCheckAt = x.w.clock;
    x.d.txt = async () => []; await domainRecheck(x.d);
    expect(row.status).toBe("Unverified"); expect(x.told(x.casey.id, /branch\.example.*1 active member .*cannot sign in/s)).toHaveLength(1);
  });
  it("removes a domain that changes nothing for anybody, also while somebody is outside the verified domains", async () => {
    const x = await inForce(); await x.person("sam@auditfirm.example", "Sam Auditor", [x.NORTH, "auditor"]); await x.person("avery@branch.example", "Avery Stone", [x.NORTH, "employee"]);
    x.dir.domainRows.push({ ...x.dir.domainRows[0], id: "dom-new", domain: "auditfirm.example", status: "Pending", verifiedAt: null }, { ...x.dir.domainRows[0], id: "dom-spare", domain: "spare.example" }, { ...x.dir.domainRows[0], id: "dom-branch", domain: "branch.example" });
    const gone = (id: string) => x.call("DELETE", `team/domains/${id}`, {}, x.jordan.cookie);
    expect((await gone("dom-new")).status).toBe(200); expect((await gone("dom-spare")).status).toBe(200);
    const used = await gone("dom-branch"); expect(used.status).toBe(409); expect(error(used)).toMatch(/^branch\.example cannot be removed.*Avery Stone \(avery@branch\.example\)/); expect(error(used)).not.toContain("Sam Auditor");
  });
  it("changes nothing for people outside once only the verified domains are covered", async () => {
    const x = await ready(); await x.setting(x.NORTH, "sso.enforce", "domain");
    expect((await x.call("POST", "team/invitations", { email: "sam@auditfirm.example", role: "auditor" }, x.jordan.cookie)).status).toBe(200);
  });
});
