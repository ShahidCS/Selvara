import { beforeEach, describe, expect, it } from "vitest";
import { runTick } from "@/server/scheduler";
import type { Actionable } from "@/lib/actionable";
import type { WsTx } from "@/server/ws/store";
import { PW, body, error, world, type Who, type World } from "./identityHarness";

/* One role change ends what the person held as a Company Admin, on one path (server/ws/afterLoss.ts): their API keys, the delegations from and
   to them, their place as a named approver and what they are told about Team & Rules. Everybody concerned is told each thing once, also when the
   hourly and daily jobs run afterwards. Synthetic people and companies only. */
const HOUR = 3600_000;
let x: World; let jordan: Who; let casey: Who; let robin: Who; let ana: Who;
const tx = <T>(who: Who, role: string, f: (t: WsTx) => Promise<T>) => x.d.ws!.tx({ id: who.id, name: who.email.split("@")[0], role, tenantId: x.NORTH, ip: "test" }, x.w.clock, f);
const fresh = async (who: Who) => { who.cookie = await x.signIn(who.email); return who.cookie; };
const tasks = async (who: Who) => body<Actionable>(await x.call("GET", "ws/data/actionable", {}, await fresh(who))).tasks;
beforeEach(async () => {
  x = world(); jordan = await x.member("jordan@northwind.example", "Jordan Avery", [x.NORTH, "admin"]); casey = await x.member("casey@northwind.example", "Casey Morgan", [x.NORTH, "admin"]);
  robin = await x.member("robin@northwind.example", "Robin Vale", [x.NORTH, "admin"]); ana = await x.member("ana@northwind.example", "Ana Silva", [x.NORTH, "analyst"]);
});

describe("an approved change from Company Admin to another role", () => {
  it("ends the keys, the delegation and the named approval in one go, and tells each person each thing once", async () => {
    const day = (h: number) => x.w.clock + h * HOUR;
    const key = body<{ id: string }>(await x.call("POST", "ws/api-keys", { label: "Reporting", scope: "Read", days: 30 }, casey.cookie)).id;
    await tx(casey, "admin", (t) => t.insert("delegation", "DG-1", { id: "DG-1", from: "Casey Morgan", fromId: casey.id, to: "Robin Vale", toId: robin.id, reason: "Synthetic leave", createdAt: x.w.clock, until: day(240), revokedAt: null, endedLogged: false }));
    await tx(ana, "analyst", (t) => t.request({ kind: "policy.approve", title: "Approve Access policy v2.0", subject: "POL-1", payload: { policyId: "POL-1", approver: "Casey Morgan", approverId: casey.id }, needs: 1, approverRoles: ["admin", "owner"], forbid: [ana.id], ttlMs: 400 * HOUR }));
    const invite = await x.call("POST", "team/invitations", { email: "sky@northwind.example", role: "admin" }, casey.cookie); expect(invite.status, error(invite)).toBeLessThan(300);
    const ask = body<{ id: string }>(await x.call("POST", `team/members/${casey.id}/role`, { role: "analyst" }, jordan.cookie));
    expect((await tasks(robin)).filter((t) => t.kind === "approval").map((t) => t.title).sort()).toEqual(expect.arrayContaining([expect.stringMatching(/Casey Morgan/), expect.stringMatching(/sky@northwind\.example/)]));
    const r = await x.call("POST", `team/approvals/${ask.id}/approve`, { reason: "They moved to another team" }, robin.cookie); expect(r.status, error(r)).toBe(200);
    const said = body<{ warning: string }>(r).warning; expect(said).toContain(key); expect(said).not.toContain("Access policy"); // somebody else asked for that approval

    const once = () => {
      expect(x.told(jordan.id, /revoked for good/)).toHaveLength(1); expect(x.told(robin.id, /revoked for good/)).toEqual([]); // they read it in the answer
      expect(x.told(ana.id, /can no longer decide/)).toHaveLength(1);
      expect(x.told(jordan.id, /approved your request/)).toHaveLength(1);
      expect(x.log("delegation.revoked")).toHaveLength(1); expect(x.log("api.key.revoked")).toHaveLength(1);
    };
    once(); await runTick(x.d); await runTick(x.d); once();
    // the invitation they had asked for is decided by the other admins as before; when it runs out, only somebody who still opens Team & Rules is told
    expect((await tasks(jordan)).filter((t) => /sky@northwind\.example/.test(t.title))).toHaveLength(1);
    x.w.clock += 74 * HOUR; await runTick(x.d); expect(x.log("approval.team-invite.expired")).toHaveLength(1); expect(x.told(casey.id, /so it expired/)).toEqual([]);
    expect((await tasks(jordan)).filter((t) => /sky@northwind\.example/.test(t.title))).toEqual([]);
  });
});

describe("a role change that Selvara decides for a company with one admin, on the Regulated plan", () => {
  it("tells that admin when nobody active holds a duty that alone decides any more", async () => {
    for (const w of [casey, robin]) x.dir.memberships.find((m) => m.userId === w.id)!.status = "Suspended";
    x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} }); x.dir.memberships.find((m) => m.userId === ana.id)!.duties = ["compliance_lead"];
    const ask = await x.call("POST", `team/members/${ana.id}/role`, { role: "admin" }, jordan.cookie); expect(body<{ assisted: boolean }>(ask).assisted, error(ask)).toBe(true); // an admin holds no Compliance Lead duty there
    const sky = await x.staff("sky@selvara.example", "Sky Nolan", "super"); await x.call("POST", "admin/elevation", { reason: "Synthetic: decide a company request", ticket: "HD-1024", minutes: 30, password: PW }, sky.cookie);
    const r = await x.call("POST", `admin/assisted-requests/${body<{ id: string }>(ask).id}/approve`, { reason: "Checked with the company" }, sky.cookie); expect(r.status, error(r)).toBe(200); expect(r.body).toEqual({ status: "Approved" });
    expect(x.told(jordan.id, /Nobody active holds the Compliance Lead duty now/).map((n) => [n.text.slice(0, 34), n.link])).toEqual([["Ana Silva has another role now. No", "/ws/team/duties"]]);
    expect(x.log("member.duty.none_left").map((e) => e.target)).toEqual(["Compliance Lead: Ana Silva has another role now; nobody active holds it"]);
  });
});
