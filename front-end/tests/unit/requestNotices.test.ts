import { beforeEach, describe, expect, it } from "vitest";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory, TEAM_KINDS } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { runTick } from "@/server/scheduler";
import { sweepTeam } from "@/server/expiry";
import { EXPIRED_TOLD_MS } from "@/server/ws/common";
import { FOUR_EYES_DECIDED_IN, SERVER_KINDS } from "@/lib/rulesWs";
import { requestHome } from "@/lib/requestPath";

/* What the scheduled jobs tell people about requests, delegations and records without an active owner (docs/security/SOD_MATRIX.md sections 1, 9
   and 25): each thing once, to the people who have to act on it, with a link that opens for them. Over the in-memory stand-ins. Synthetic people and
   companies only. */
const T0 = Date.UTC(2027, 0, 15, 4, 7); const HOUR = 3_600_000; const DAY = 24 * HOUR;
let clock = T0; let d: Deps; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let mails: MailMessage[] = [];
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ada = id(1), ben = id(2), rosa = id(3), eve = id(4), ira = id(5);
const NAMES: Record<string, string> = { [ada]: "Ada Admin", [ben]: "Ben Admin", [rosa]: "Rosa Owner", [eve]: "Eve Member", [ira]: "Ira Admin" };
beforeEach(async () => {
  clock = T0; mails = []; store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth: new MemoryAuth(() => clock), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", async send(m) { mails.push(m); } } };
  for (const [who, role] of [[ada, "admin"], [ben, "admin"], [rosa, "owner"], [eve, "employee"], [ira, "admin"]] as const) {
    await store.insertProfile({ id: who, email: `${NAMES[who].split(" ")[0].toLowerCase()}@acme.example.test`, person: NAMES[who], status: "Active", requestedAt: clock }); dir.addMember(ACME, who, role);
  }
});
const as = (who: string, role = "admin"): Actor => ({ id: who, name: NAMES[who] ?? "System", role, tenantId: ACME, ip: "test" });
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const put = (kind: string, key: string, data: object) => d.ws.tx(sys(), clock, (t) => t.insert(kind, key, data));
const ask = (by: Actor, kind: string, title: string, over: Partial<{ subject: string; payload: Record<string, unknown>; needs: 1 | 2; approverRoles: string[]; forbid: string[]; ttlMs: number }> = {}) =>
  d.ws.tx(by, clock, (t) => t.request({ kind, title, subject: "X-1", payload: {}, needs: 1, approverRoles: ["admin", "owner"], forbid: [], ttlMs: 10 * HOUR, ...over }));
const told = (who: string) => store.notices.filter((n) => n.userId === who);
const texts = (who: string) => told(who).map((n) => n.text);
const actions = (a: string) => store.auditLog.filter((e) => e.action === a);
const leave = (who: string, status: "Suspended" | "Removed" = "Suspended") => { dir.memberships.find((m) => m.userId === who)!.status = status; };
const jobs = async (...only: string[]) => { await runTick(d, only.length ? only : ["approval-reminders"]); };

describe("a request nobody decided in time", () => {
  it("tells the person who asked, once, with the title and a link that opens for them", async () => {
    await ask(as(ada), "vendor.gate", "Approve gate: Synthetic Cloud", { subject: "V-1" }); clock += 11 * HOUR;
    await jobs(); await jobs();
    expect(texts(ada)).toEqual(['Nobody decided "Approve gate: Synthetic Cloud" in time, so it expired. Ask again if it is still needed.']);
    expect(told(ada)[0].link).toBe("/ws/vendors"); expect(actions("approval.vendor.gate.expired")).toHaveLength(1); expect(texts(ben)).toHaveLength(0);
  });
  it("is found by the job for every kind of request the company raises", async () => {
    const own = /^(policy\.|risk\.(board|owner|acceptance)|access-request|control\.exception)/; const kinds = [...new Set([...SERVER_KINDS, ...Object.keys(FOUR_EYES_DECIDED_IN)])].filter((k) => !own.test(k));
    for (const k of kinds) await ask(as(ada), k, `Synthetic ${k}`); clock += 11 * HOUR;
    for (let i = 0; i < 3; i++) await jobs();
    for (const k of kinds) { expect(actions(`approval.${k}.expired`), k).toHaveLength(1); expect(texts(ada).filter((x) => x.includes(`"Synthetic ${k}"`)), k).toHaveLength(1); expect(requestHome(k), k).toBeTruthy(); }
  });
  it("tells nobody whose role now opens neither its page nor My Work", async () => {
    await ask(as(ben), "vendor.gate", "Approve gate: Synthetic Cloud"); dir.memberships.find((m) => m.userId === ben)!.role = "auditor"; clock += 11 * HOUR; await jobs();
    expect(actions("approval.vendor.gate.expired")).toHaveLength(1); expect(texts(ben)).toEqual([]);
  });
  it("tells nobody about one found long after it ran out, nor somebody who is no longer an active member", async () => {
    await ask(as(ada), "vendor.gate", "An old one"); await ask(as(ben), "vendor.tier", "Another one", { ttlMs: EXPIRED_TOLD_MS + 5 * HOUR });
    leave(ben); clock += EXPIRED_TOLD_MS + 11 * HOUR; await jobs();
    expect(actions("approval.vendor.gate.expired")).toHaveLength(1); expect(actions("approval.vendor.tier.expired")).toHaveLength(1);
    expect(texts(ada)).toHaveLength(0); expect(texts(ben)).toHaveLength(0);
  });
  it("covers the requests of Team & Rules, by the job or when somebody opens them, once", async () => {
    const q = { kind: "team-role" as const, title: "Grant owner to Eve Member", subject: eve, payload: {}, needs: 1 as const, approverRoles: ["admin"], forbid: [eve], ttlMs: 5 * HOUR };
    expect(TEAM_KINDS).toContain(q.kind);
    await dir.requestApproval(ACME, ada, q, clock, { at: clock, actor: "Ada Admin", actorId: ada, tenantId: ACME, action: "approval.team-role.requested", target: q.title, cat: "Access", space: "ws", ip: "test" });
    clock += 6 * HOUR; await jobs(); await jobs(); await sweepTeam(d, ACME, ben);
    expect(told(ada).map((n) => [n.text, n.link, n.tenantId])).toEqual([['Nobody decided "Grant owner to Eve Member" in time, so it expired. Ask again if it is still needed.', "/ws/team/requests", ACME]]);
  });
  it("a request is marked only together with its notice: when that cannot be written, the next run does both", async () => {
    await dir.requestApproval(ACME, ada, { kind: "team-role", title: "Grant owner to Eve Member", subject: eve, payload: {}, needs: 1, approverRoles: ["admin"], forbid: [eve], ttlMs: 5 * HOUR }, clock, { at: clock, actor: "Ada Admin", actorId: ada, tenantId: ACME, action: "approval.team-role.requested", target: "Grant owner", cat: "Access", space: "ws", ip: "test" });
    clock += 6 * HOUR; const write = store.insertNotices.bind(store); store.insertNotices = async () => { throw new Error("no connection"); };
    await sweepTeam(d, ACME, ben); expect(dir.requests[0].status).toBe("Pending"); expect(actions("approval.team-role.expired")).toHaveLength(0);
    store.insertNotices = write; await jobs(); await jobs(); expect(dir.requests[0].status).toBe("Expired"); expect(texts(ada)).toHaveLength(1); expect(actions("approval.team-role.expired")).toHaveLength(1);
  });
  it("tells an asker who is a company admin no longer with a page they open", async () => {
    await dir.requestApproval(ACME, ira, { kind: "team-role", title: "Grant owner to Eve Member", subject: eve, payload: {}, needs: 1, approverRoles: ["admin"], forbid: [eve], ttlMs: 5 * HOUR }, clock, { at: clock, actor: "Ira Admin", actorId: ira, tenantId: ACME, action: "approval.team-role.requested", target: "Grant owner", cat: "Access", space: "ws", ip: "test" });
    dir.memberships.find((m) => m.userId === ira)!.role = "employee"; clock += 6 * HOUR; await jobs(); expect(told(ira).map((n) => n.link)).toEqual(["/ws/work"]);
  });
});

describe("a second approval of an access request that ran out", () => {
  const waiting = async () => {
    const a = await ask(as(ada), "access-request", "Second approval: Eve Member → Billing (Admin)", { payload: { reqId: "AR-01" }, ttlMs: 5 * HOUR });
    await put("access-request", "AR-01", { id: "AR-01", user: "Eve Member", userId: eve, requester: "Eve Member", requesterId: eve, system: "Billing", level: "Admin", reason: "Synthetic work", status: "Pending", stage: "second", firstApprover: "Ada Admin", firstApproverId: ada, approvalId: a.id, at: clock });
  };
  it("the hourly job closes the request, and tells who asked and who gave the first approval that it can be made again", async () => {
    await waiting(); clock += 6 * HOUR; await jobs(); await jobs();
    expect(actions("access.request.expired")).toHaveLength(1);
    expect(texts(eve)).toEqual(["Access request AR-01 (Billing, Admin) expired: no second approver decided it in time. Make the request again if the access is still needed."]);
    expect(texts(ada)).toHaveLength(1); expect(told(ada)[0].link).toBe("/ws/access"); expect(texts(ben)).toHaveLength(0);
  });
});

describe("a delegation that ran out", () => {
  const row = (over: object = {}) => ({ id: "DG-1", from: "Ada Admin", fromId: ada, to: "Rosa Owner", toId: rosa, reason: "Synthetic leave", createdAt: T0, until: T0 + HOUR, revokedAt: null, endedLogged: false, ...over });
  it("found by the job: the same people are told in the app and by email as when somebody's visit finds it, once", async () => {
    await put("delegation", "DG-1", row()); clock += 2 * HOUR; await jobs(); await jobs();
    expect(actions("delegation.expired")).toHaveLength(1);
    for (const who of [ada, ben, ira, rosa]) expect(texts(who).filter((x) => x.includes("ran out")), NAMES[who]).toHaveLength(1);
    expect(texts(eve)).toHaveLength(0); expect(mails.map((m) => m.to).sort()).toEqual(["ada", "ben", "ira", "rosa"].map((x) => `${x}@acme.example.test`));
  });
  it("an email the provider refused goes with the next run, three times at most, and the notice is not repeated", async () => {
    const send = d.mail!.send; let refuse = true; let tried = 0; d.mail!.send = async (m) => { if (m.to.startsWith("rosa")) { tried++; if (refuse) throw new Error("refused"); } return send(m); };
    await put("delegation", "DG-1", row()); clock += 2 * HOUR; await jobs(); refuse = false; clock += HOUR; await jobs(); await jobs();
    expect(mails.map((m) => m.to).sort()).toEqual(["ada", "ben", "ira", "rosa"].map((x) => `${x}@acme.example.test`)); expect(tried).toBe(2);
    expect(texts(rosa).filter((x) => x.includes("ran out"))).toHaveLength(1);
    mails = []; refuse = true; tried = 0; await put("delegation", "DG-2", row({ id: "DG-2", until: clock + HOUR })); clock += 2 * HOUR; for (let i = 0; i < 5; i++) { await jobs(); clock += HOUR; } expect(tried).toBe(3);
  });
  it("more people than one run emails: the next run sends the rest, each once", async () => {
    for (let i = 0; i < 60; i++) { const who = `9${String(i).padStart(7, "0")}-9999-4999-8999-999999999999`; await store.insertProfile({ id: who, email: `p${i}@acme.example.test`, person: `Person ${i}`, status: "Active", requestedAt: clock }); dir.addMember(ACME, who, "owner"); }
    await put("delegation", "DG-1", row()); clock += 2 * HOUR; for (let i = 0; i < 4; i++) { await jobs(); clock += HOUR; }
    expect(mails).toHaveLength(64); expect(new Set(mails.map((m) => m.to)).size).toBe(64);
  });
  it("one recorded earlier is not told by the job", async () => {
    await put("delegation", "DG-1", row({ endedLogged: true })); clock += 2 * HOUR; await jobs();
    expect(store.notices).toHaveLength(0); expect(mails).toHaveLength(0);
  });
});

describe("reminders of a request addressed to one approver", () => {
  const reset = (needs: 1 | 2 = 1) => ask(as(ada), "mfa-reset-member", "Reset MFA for Eve Member", { subject: "Eve Member", needs, forbid: [eve], payload: { personId: eve, approverId: ben, approver: "Ben Admin" } });
  const delegate = () => put("delegation", "DG-1", { id: "DG-1", from: "Ben Admin", fromId: ben, to: "Rosa Owner", toId: rosa, reason: "Synthetic leave", createdAt: T0, until: T0 + 2 * DAY, revokedAt: null, endedLogged: false });
  it("go to that approver only", async () => {
    await reset(); clock += 5 * HOUR; await jobs(); await jobs();
    expect(texts(ben)).toEqual([expect.stringContaining("Reset MFA for Eve Member")]); expect(told(ben)[0].link).toBe("/ws/people");
    for (const who of [ada, rosa, ira, eve]) expect(texts(who), NAMES[who]).toHaveLength(0);
    expect(actions("approval.reminder.sent")[0].target).toContain("1 approver reminded");
  });
  it("and to whoever holds a live delegation from them", async () => {
    await reset(); await delegate(); clock += 5 * HOUR; await jobs();
    expect(texts(ben)).toHaveLength(1); expect(texts(rosa)).toHaveLength(1); expect(texts(ira)).toHaveLength(0);
  });
  it("one that needs two approvals reminds everybody who may still give one", async () => {
    await reset(2); clock += 5 * HOUR; await jobs();
    for (const who of [ben, rosa, ira]) expect(texts(who), NAMES[who]).toHaveLength(1);
    expect(texts(ada)).toHaveLength(0); expect(texts(eve)).toHaveLength(0);
  });
  it("an approver who can no longer decide it: the person who asked is told once to name someone else, without why", async () => {
    const a = await reset(); leave(ben); clock += 5 * HOUR; await jobs(); clock += 4 * HOUR; await jobs();
    expect(texts(ada)).toEqual(['Ben Admin can no longer decide "Reset MFA for Eve Member". Withdraw it and ask again, naming someone else.']);
    expect(texts(ada)[0]).not.toMatch(/suspend|offboard|left/i); for (const who of [ben, rosa, ira]) expect(texts(who), NAMES[who]).toHaveLength(0);
    expect(await d.ws.tx(sys(), clock, async (t) => (await t.approval(a.id, ["mfa-reset-member"]))?.status)).toBe("Pending");
  });
  it("a request that asks for a duty reminds the people who hold it", async () => {
    dir.memberships.find((m) => m.userId === ira)!.duties = ["compliance_lead"];
    await ask(as(ada), "risk.owner-acceptance", "Accept R-1", { subject: "R-1", payload: { authority: "privacy_officer" } });
    clock += 5 * HOUR; await jobs(); for (const who of [ben, rosa, ira]) expect(texts(who), NAMES[who]).toHaveLength(0);
  });
});

describe("a record that is due and whose owner cannot act on it", () => {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const risk = (key: string) => put("risk", key, { id: key, title: `Synthetic risk ${key}`, status: "Open", ownerId: eve, owner: "Eve Member", l: 4, i: 4, cl: 4, ci: 4, rl: 1, ri: 1, reviewed: iso(T0 - 100 * DAY), history: [], actions: [], linked: [] });
  it("risk reviews: the company admins get one notice for them all, naming the owner; nobody else", async () => {
    await risk("R-1"); await risk("R-2"); leave(eve); await jobs("risk-review"); await jobs("risk-review");
    for (const who of [ada, ben, ira]) { expect(texts(who), NAMES[who]).toEqual(["Review due: 2 risks whose owner cannot act on them: R-1 (Eve Member, suspended), R-2 (Eve Member, suspended). Give each one a new owner."]); expect(told(who)[0].link).toBe("/ws/risk"); }
    expect(texts(eve)).toHaveLength(0); expect(texts(rosa)).toHaveLength(0); expect(actions("risk.review.due").every((x) => x.target.includes("company admins told"))).toBe(true);
  });
  it("one risk: the notice opens it", async () => {
    await risk("R-1"); leave(eve); await jobs("risk-review");
    expect(told(ada)[0]).toMatchObject({ text: "Review due: risk R-1, whose owner cannot act on it (Eve Member, suspended). Give it a new owner.", link: "/ws/risk/R-1" });
  });
  it("policy reviews", async () => {
    await put("policy", "POL-1", { id: "POL-1", name: "Synthetic access policy", ownerId: eve, owner: "Eve Member", review: iso(T0 + 10 * DAY), versions: [{ ver: "1.0", status: "Published", publishedAt: iso(T0 - 300 * DAY) }] });
    leave(eve, "Removed"); await jobs("policy-review"); await jobs("policy-review");
    expect(texts(ada)).toEqual(["Review due: policy POL-1, whose owner cannot act on it (Eve Member, no longer a member). Give it a new owner."]); expect(told(ada)[0].link).toBe("/ws/policies/POL-1");
  });
  it("overdue issues: at once, and the entry says who was told", async () => {
    await put("issue", "ISS-1", { id: "ISS-1", title: "Synthetic issue", sev: "High", status: "Open", owner: "Eve Member", ownerId: eve, createdBy: "Ada Admin", createdById: ada, dueDate: iso(T0 - DAY), tasks: [], rootCause: "", corrective: "", linkedControls: [], linkedRisks: [] });
    leave(eve); await jobs("issue-sla"); await jobs("issue-sla");
    expect(texts(ben)).toEqual(["Overdue: issue ISS-1, whose owner cannot act on it (Eve Member, suspended). Give it a new owner."]); expect(told(ben)[0].link).toBe("/ws/issues/ISS-1");
    expect(actions("issue.overdue").map((x) => x.target)).toEqual([`ISS-1: High, due ${iso(T0 - DAY)}; the owner cannot act on it (suspended), company admins told`]);
  });
  it("an active owner whose role opens neither the register nor My Work: the company admins are told, not the owner", async () => {
    await risk("R-1"); dir.memberships.find((m) => m.userId === eve)!.role = "auditor"; await jobs("risk-review");
    expect(texts(eve)).toEqual([]); expect(texts(ada)).toEqual(["Review due: risk R-1, whose owner cannot act on it (Eve Member, their role does not open it). Give it a new owner."]);
  });
  it("a risk whose acceptance waits for a decision is asked for once that is decided", async () => {
    const waiting = (on: boolean) => d.ws.tx(sys(), clock, async (t) => { const r = (await t.get<Record<string, unknown>>("risk", "R-1"))!; if (on) r.data.pendingAcceptance = { approvalId: "x" }; else delete r.data.pendingAcceptance; await t.update("risk", "R-1", r.data, r.version); });
    await risk("R-1"); await waiting(true); await jobs("risk-review"); expect(texts(eve)).toEqual([]);
    await waiting(false); await jobs("risk-review"); await jobs("risk-review"); expect(texts(eve)).toHaveLength(1); expect(told(eve)[0]).toMatchObject({ text: expect.stringMatching(/^Review due: risk R-1/), link: "/ws/work" });
  });
});
