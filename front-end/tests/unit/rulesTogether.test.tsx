import { renderToStaticMarkup as html } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { PendingApprovals } from "@/features/mfa";
import { decideApproval, settle } from "@/lib/approvalFlow";
import { approvals, requestApproval } from "@/lib/approvals";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { WS_AUDIT } from "@/lib/audit";
import { DATA } from "@/lib/data";
import { RECOVERY_ADMIN, RECOVERY_MEMBER, RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { appStore } from "@/lib/store";
import { requestPasswordRecovery } from "@/services/people";
import { KIND_ADMIN } from "@/services/mfa";
import type { Delegation } from "@/server/ws/delegation";
import { body, world, type Who } from "./identityHarness";

vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/ws/people", pathname: "/", push: async () => true }) }));
/* Rules that meet in one place (docs/security/SOD_MATRIX.md): what ends with a role, who reads a request's notes, and who a request that ran out
   is recorded under. Synthetic people only. */
const NOTES = "Called back on the number on file"; const HOUR = 3_600_000;

describe("a Company Admin who gets another role", () => {
  /** Northwind: Casey is a break-glass admin, holds the settings right and delegated their approver slot to Owen. */
  async function setUp() {
    const x = world(); const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); const casey = await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
    const robin = await x.member("robin@north.example", "Robin Vale", [x.NORTH, "admin"]); const owen = await x.member("owen@north.example", "Owen Hart", [x.NORTH, "owner"]);
    x.dir.memberships.find((m) => m.userId === jordan.id)!.designation = "owner";
    await x.sso(x.NORTH, ["north.example"], [{ id: casey.id, name: "Casey Moss" }]); await x.setting(x.NORTH, "sso.enforce", "domain");
    expect((await x.call("POST", "team/governance/delegates", { userId: casey.id, delegated: true }, jordan.cookie)).status).toBe(200);
    await x.d.ws.tx(x.system(x.NORTH), x.w.clock, (t) => t.insert("delegation", "DG-101", { id: "DG-101", from: "Casey Moss", fromId: casey.id, to: "Owen Hart", toId: owen.id, reason: "Away for a week", createdAt: x.w.clock, until: x.w.clock + 7 * 24 * HOUR } satisfies Delegation));
    return { x, jordan, casey, robin, owen };
  }
  const ask = async (s: Awaited<ReturnType<typeof setUp>>, role: string) => body<{ id: string }>(await s.x.call("POST", `team/members/${s.casey.id}/role`, { role }, s.jordan.cookie)).id;
  const approve = (s: Awaited<ReturnType<typeof setUp>>, id: string, who: Who) => s.x.call("POST", `team/approvals/${id}/approve`, { reason: "Agreed with the new role" }, who.cookie);
  const told = (s: Awaited<ReturnType<typeof setUp>>, who: Who, what: RegExp) => s.x.store.notices.filter((n) => n.userId === who.id && what.test(n.text)).length;

  it("loses the break-glass place, the settings right and their delegations in the one change, each recorded once, and the right people are told", async () => {
    const s = await setUp(); const { x } = s; const r = await approve(s, await ask(s, "employee"), s.robin);
    expect(r.status).toBe(200); expect(body<{ warning?: string }>(r).warning).toMatch(/No active break-glass admin is left/);
    expect(x.log("sso.breakglass.changed").filter((e) => /came off/.test(e.target))).toHaveLength(1);
    expect(x.log("governance.delegate.removed").map((e) => [e.actor, e.target])).toEqual([["System", "Casey Moss; no longer an active Company Admin"]]);
    expect(x.log("delegation.revoked")).toHaveLength(1); expect((await x.dir.governanceOf(x.NORTH)).company.delegates).toEqual([]);
    expect(told(s, s.owen, /delegation of Casey Moss's approvals to you ended/)).toBe(1); expect(told(s, s.jordan, /No active break-glass admin is left/)).toBe(1);
  });
  it("keeps the delegation as a Process Owner, and loses the other two", async () => {
    const s = await setUp(); const { x } = s; expect((await approve(s, await ask(s, "owner"), s.robin)).status).toBe(200);
    expect(x.log("delegation.revoked")).toHaveLength(0); expect(x.log("governance.delegate.removed")).toHaveLength(1); expect(x.log("sso.breakglass.changed").filter((e) => /came off/.test(e.target))).toHaveLength(1);
  });
  it("loses all three with a suspension too, and gets none back when they are resumed", async () => {
    const s = await setUp(); const { x } = s; const r = await x.call("POST", `ws/members/${s.casey.id}/suspend`, { reason: "On leave for a month" }, s.jordan.cookie);
    expect(r.status).toBe(200); expect(body<{ warning?: string }>(r).warning).toMatch(/No active break-glass admin is left/); expect(x.log("delegation.revoked")).toHaveLength(1);
    const id = body<{ id: string }>(await x.call("POST", `ws/members/${s.casey.id}/resume`, { reason: "Back from leave" }, s.jordan.cookie)).id; expect((await approve(s, id, s.robin)).status).toBe(200);
    expect((await x.dir.governanceOf(x.NORTH)).company.delegates).toEqual([]); expect(x.log("sso.breakglass.changed").filter((e) => /came off/.test(e.target))).toHaveLength(1);
  });
});

describe("the notes on an identity request", () => {
  it("on the server reach the people who may decide it, not an Internal Auditor who reads People", async () => {
    const x = world(); const jordan = await x.member("jordan@north.example", "Jordan Reyes", [x.NORTH, "admin"]); const casey = await x.member("casey@north.example", "Casey Moss", [x.NORTH, "admin"]);
    const avery = await x.member("avery@north.example", "Avery Lin", [x.NORTH, "employee"]); const uma = await x.member("uma@north.example", "Uma Reed", [x.NORTH, "employee"]);
    (x.dir.memberships.find((m) => m.userId === uma.id) as unknown as { duties: string[] }).duties = ["internal_auditor"];
    expect((await x.call("POST", `ws/people/${avery.id}/mfa-reset`, { checks: [true, true, true], reason: "Lost authenticator device", reasonText: NOTES, ticket: "SEC-12", approverId: casey.id }, jordan.cookie)).status).toBeLessThan(300);
    for (const path of ["ws/data/people", "ws/data/people-approvals"]) {
      const one = await x.call("GET", path, {}, uma.cookie); expect(one.status).toBe(200); expect(JSON.stringify(one.body)).toContain("Lost authenticator device"); expect(JSON.stringify(one.body)).not.toContain(NOTES);
      expect(JSON.stringify((await x.call("GET", path, {}, casey.cookie)).body)).toContain(NOTES);
    }
  });
  it("on the screen show once, beside the chosen reason, to an approver only", () => {
    appStore.set({ role: "admin" }); approvals.set({ list: [] });
    requestApproval({ kind: RECOVERY_MEMBER, title: "Password recovery for Riley Test", subject: "Riley Test", approverRoles: ["admin", "owner"], ticket: "SEC-9", payload: { reason: RECOVERY_REASONS[0], reasonText: NOTES } });
    const seen = (role: string) => { appStore.set({ role }); return html(<LayerProvider><PendingApprovals kinds={[RECOVERY_MEMBER]} /></LayerProvider>); };
    const asOwner = seen("owner"); expect(asOwner).toContain(NOTES); expect(asOwner.split(RECOVERY_REASONS[0])).toHaveLength(2); expect(asOwner).toContain("Ticket SEC-9");
    approvals.get().list[0].payload.ticket = "SEC-9"; delete approvals.get().list[0].ticket; expect(seen("owner")).toContain("Ticket SEC-9"); // production keeps it with what was asked
    const asMember = seen("employee"); expect(asMember).toContain(RECOVERY_REASONS[0]); expect(asMember).not.toContain(NOTES); appStore.set({ role: "admin" });
  });
});

describe("a request that ran out, in the demonstration", () => {
  beforeEach(() => { approvals.set({ list: [] }); appStore.set({ role: "admin" }); });
  const runOut = () => { approvals.set((s) => ({ list: s.list.map((a) => ({ ...a, expiresAt: Date.now() - HOUR })) })); settle(); };
  it.each([[RECOVERY_MEMBER, "person.password.recovery.expired"], ["mfa-reset-member", "person.mfa.reset.expired"], ["offboard", "person.offboard.expired"], ["team-invite", "member.invite.expired"], ["team-role", "member.role.expired"],
    ["team-resume", "member.resume.expired"], ["team-network", "team.network.expired"], ["team-rule", "team.rule.enable_expired"]])("%s is recorded as ended by System", async (kind, action) => {
    await import("@/services/team"); await import("@/features/team/services/governance");
    requestApproval({ kind, title: "Waiting", subject: "Riley Test", approverRoles: ["owner"], payload: {} }); runOut();
    expect(WS_AUDIT.filter((e) => e.action === action).at(-1)?.actor).toBe("System");
  });
  it.each([[RECOVERY_ADMIN, "password.recovery.expired"], [KIND_ADMIN, "mfa.reset.expired"]])("%s too, in the platform's log", (kind, action) => {
    requestApproval({ kind, title: "Waiting", subject: "Riley Test", approverRoles: ["super"], domain: "admin", payload: {} }); runOut();
    expect(ADMIN_AUDIT.filter((e) => e.action === action).at(-1)?.actor).toBe("System");
  });
  it("one that a person rejects keeps their name", async () => {
    DATA.people = [...DATA.people.filter((p) => p.id !== "PT-1"), { id: "PT-1", name: "Riley Test", role: "Member", dept: "Support", device: "Compliant", mfa: false }];
    await requestPasswordRecovery({ checks: { callback: true, sponsor: true, idCheck: true }, reason: RECOVERY_REASONS[0], reasonText: NOTES, ticket: "SEC-9", approver: "Owen Hart", personId: "PT-1" });
    appStore.set({ role: "owner" }); decideApproval(approvals.get().list[0].id, false, "The ticket does not match"); expect(WS_AUDIT.filter((e) => e.action === "person.password.recovery.rejected").at(-1)?.actor).toBe("Owen Hart");
  });
});
