import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory, type ApprovalRow } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import type { PolicyReading } from "@/lib/policyReading";
import {
  POLICY_APPROVE_KIND, POLICY_WINDOW_ADMIN_ONLY, POLICY_WINDOW_BAD, POLICY_WINDOW_KIND, POLICY_WINDOW_NO_SECOND, POLICY_WINDOW_WAITING, policyReviewExpired,
} from "@/lib/rulesWs";

/* Owner decisions 2026-12-06 (evening), through `handle` as /api runs it, against the in-memory stand-ins.
   A: the policy approval window is a company setting (Team & Rules › Policy approvals): 24 hours by default, whole hours from 24 to 336;
   only a company admin changes it; a shorter window applies at once; a longer one is a request a second, different company admin approves
   (never the requester), one at a time, audited at request, approval, rejection and withdrawal; the change itself is audited with the value
   before and after. A change applies to requests opened from then on: an open request keeps its expiry; a request lapses after the window it
   was opened with.
   F: policy statuses in the spec boards' words: a stored "Active" reads as Approved, new writes say Approved, a version waiting in the
   approvals queue is Awaiting approval. Synthetic people and company only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const H = 3600_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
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
interface Who { id: string; email: string; cookie: string }
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery"); // a company admin: owns the policies, asks for a longer window
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan"); // the second company admin
  const owen = await member("owen@northwind.example", "owner", "Owen Hart"); // an owner: the named approver, not a company admin
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}
type Team = Awaited<ReturnType<typeof team>>;
async function later(t: Partial<Team>, ms: number) { clock += ms; for (const w of Object.values(t)) w.cookie = await signIn(w.email); }
interface Ver { ver: string; status: string; requestId?: string }
interface Pol { status: string; versions: Ver[]; changeLog: { by: string; action: string; reason: string }[] }
interface View { hours: number; defaultHours: number; min: number; max: number; choices: number[]; requests: { id: string; status: string; requestedBy: string; payload: Record<string, unknown> }[] }
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const pol = (id: string) => [...ws.rows.values()].find((r) => r.kind === "policy" && r.id === id)!.data as Pol;
const work = (id: string) => pol(id).versions.at(-1)!;
const requests = (kind: string) => (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests.filter((a) => a.kind === kind).slice().reverse();
const reviewReq = (policyId: string) => requests(POLICY_APPROVE_KIND).filter((a) => a.subject === policyId).at(-1)!;
const view = async (cookie: string) => body<View>(await call("GET", "ws/policy-settings", {}, cookie));
const setWin = (cookie: string, hours: unknown, reason?: string) => call("POST", "ws/policy-settings", { hours, ...(reason === undefined ? {} : { reason }) }, cookie);
const decide = (cookie: string, id: string, decision: string, reason = "Approvers travel for audits") => call("POST", `ws/four-eyes/${id}/${decision}`, { reason }, cookie);
const listed = async (cookie: string) => body<{ policies: { id: string; status: string }[] }>(await call("GET", "ws/data/policies", {}, cookie)).policies;
async function draft(t: Team, name = "Acceptable use") {
  return body<{ id: string }>(await call("POST", "ws/policies", { name, body: "Use company systems for work.", cycle: 12 }, t.jordan.cookie)).id;
}
async function inReview(t: Team, name?: string) {
  const id = await draft(t, name); expect((await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200); return id;
}
/** Jordan asks for a longer window and Casey approves it. */
async function lengthen(t: Team, hours: number) {
  const r = await setWin(t.jordan.cookie, hours, "Approvers travel for audits"); expect(r.status).toBe(202);
  expect((await decide(t.casey.cookie, body<{ pending: string }>(r).pending, "approve")).status).toBe(200);
}

describe("the policy approval window (owner decision A)", () => {
  it("defaults to 24 hours; only a company admin reads or changes it", async () => {
    const t = await team();
    expect(await view(t.jordan.cookie)).toEqual({ hours: 24, defaultHours: 24, min: 24, max: 336, choices: [24, 48, 72, 168, 336], requests: [] });
    for (const who of [t.owen, t.priya]) {
      const g = await call("GET", "ws/policy-settings", {}, who.cookie); expect(g.status).toBe(403); expect(err(g)).toBe(POLICY_WINDOW_ADMIN_ONLY);
      const p = await setWin(who.cookie, 48, "Approvers travel for audits"); expect(p.status).toBe(403); expect(err(p)).toBe(POLICY_WINDOW_ADMIN_ONLY);
    }
    expect(logged("policy.settings.window.changed")).toEqual([]); expect(requests(POLICY_WINDOW_KIND)).toEqual([]);
  });

  it("accepts whole hours from 24 to 336 only, and refuses the value it already has", async () => {
    const t = await team();
    for (const bad of [0, 23, 337, 1000, 30.5, -24, "48", null, undefined]) {
      const r = await setWin(t.jordan.cookie, bad, "Approvers travel for audits"); expect(r.status, String(bad)).toBe(400); expect(err(r)).toBe(POLICY_WINDOW_BAD);
    }
    const same = await setWin(t.jordan.cookie, 24); expect(same.status).toBe(400); expect(err(same)).toBe("The policy approval window is already 24 hours.");
    // the bounds themselves are allowed (336: a request; 24 after it: at once)
    await lengthen(t, 336); expect((await view(t.jordan.cookie)).hours).toBe(336);
    expect(body(await setWin(t.jordan.cookie, 25))).toEqual({ hours: 25, pending: null });
    expect(body(await setWin(t.jordan.cookie, 24))).toEqual({ hours: 24, pending: null });
    expect((await view(t.jordan.cookie)).hours).toBe(24);
  });

  it("a longer window waits for a second, different company admin; one request at a time; the requester cannot approve it", async () => {
    const t = await team();
    const noReason = await setWin(t.jordan.cookie, 168); expect(noReason.status).toBe(400); expect(err(noReason)).toBe("Give a reason of at least 10 characters.");
    const r = await setWin(t.jordan.cookie, 168, "Approvers travel for audits"); expect(r.status).toBe(202);
    const id = body<{ hours: number; pending: string }>(r).pending; expect(body(r)).toEqual({ hours: 24, pending: id });
    expect((await view(t.jordan.cookie)).hours).toBe(24); // not until the second admin approves
    expect(requests(POLICY_WINDOW_KIND)).toEqual([expect.objectContaining({ id, status: "Pending", requestedBy: t.jordan.id, needs: 1, approverRoles: ["admin"],
      title: "Lengthen the policy approval window: 24 hours → 7 days", payload: { hours: 168, from: 24, reason: "Approvers travel for audits" } })]);
    expect((await view(t.casey.cookie)).requests).toEqual([expect.objectContaining({ id, status: "Pending", requestedBy: "Jordan Avery" })]);
    expect(logged("approval.policy.window.lengthen.requested")).toEqual([expect.objectContaining({ actorId: t.jordan.id })]);
    // the other company admin's item in My Work opens the tab; never the requester's
    const tasks = async (cookie: string) => body<{ tasks: { id: string; path: string | null; decision: boolean }[] }>(await call("GET", "ws/data/actionable", {}, cookie)).tasks;
    expect((await tasks(t.casey.cookie)).find((x) => x.id === `approval:${id}`)).toMatchObject({ path: "/ws/team/policies", decision: true });
    expect((await tasks(t.jordan.cookie)).some((x) => x.id === `approval:${id}`)).toBe(false);
    // one at a time, whoever asks
    for (const who of [t.jordan, t.casey]) { const w = await setWin(who.cookie, 336, "Approvers travel even more"); expect(w.status).toBe(400); expect(err(w)).toBe(POLICY_WINDOW_WAITING); }
    // never the requester; an owner is not a company admin
    const self = await decide(t.jordan.cookie, id, "approve"); expect(self.status).toBe(403); expect(err(self)).toBe("Segregation of duties: you cannot approve your own request.");
    expect((await decide(t.owen.cookie, id, "approve")).status).toBe(403);
    expect((await view(t.jordan.cookie)).hours).toBe(24); expect(logged("policy.settings.window.changed")).toEqual([]);
    // the second company admin approves: the window changes, audited with the value before and after
    expect(body(await decide(t.casey.cookie, id, "approve"))).toEqual({ status: "Approved" });
    expect((await view(t.jordan.cookie)).hours).toBe(168);
    const ch = logged("policy.settings.window.changed"); expect(ch).toHaveLength(1);
    expect(ch[0]).toMatchObject({ actorId: t.casey.id, cat: "Policy", changes: { policyApprovalWindowH: { from: 24, to: 168 } } });
    expect(ch[0].target).toMatch(/^Policy approval window: 24 hours → 7 days \(for requests opened from now on\); requested by Jordan Avery, approved by Casey Morgan/);
    expect(logged("approval.policy.window.lengthen.approved")).toHaveLength(1); expect(logged("policy.window.lengthen.applied")).toHaveLength(1);
  });

  it("rejection and withdrawal are audited and change nothing", async () => {
    const t = await team();
    const a = body<{ pending: string }>(await setWin(t.jordan.cookie, 72, "Approvers travel for audits")).pending;
    expect((await decide(t.casey.cookie, a, "reject", "Twenty four hours is enough")).status).toBe(200);
    expect(logged("approval.policy.window.lengthen.rejected")).toHaveLength(1);
    const b = body<{ pending: string }>(await setWin(t.jordan.cookie, 72, "Approvers travel for audits")).pending; // a new request once the first is closed
    expect((await decide(t.casey.cookie, b, "withdraw")).status).toBe(403); // only the requester withdraws
    expect((await decide(t.jordan.cookie, b, "withdraw")).status).toBe(200);
    expect(logged("approval.policy.window.lengthen.withdrawn")).toHaveLength(1);
    expect((await view(t.jordan.cookie)).hours).toBe(24); expect(logged("policy.settings.window.changed")).toEqual([]);
  });

  it("a longer window needs another company admin to exist", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery"); await member("owen@northwind.example", "owner", "Owen Hart");
    const r = await setWin(jordan.cookie, 48, "Approvers travel for audits"); expect(r.status).toBe(400); expect(err(r)).toBe(POLICY_WINDOW_NO_SECOND);
    expect(requests(POLICY_WINDOW_KIND)).toEqual([]);
  });

  it("a shorter window applies at once and is audited", async () => {
    const t = await team(); await lengthen(t, 168);
    const r = await setWin(t.casey.cookie, 48); expect(r.status).toBe(200); expect(body(r)).toEqual({ hours: 48, pending: null });
    expect((await view(t.jordan.cookie)).hours).toBe(48); expect(requests(POLICY_WINDOW_KIND)).toHaveLength(1); // no new request
    const last = logged("policy.settings.window.changed").at(-1)!;
    expect(last).toMatchObject({ actorId: t.casey.id, changes: { policyApprovalWindowH: { from: 168, to: 48 } } });
    expect(last.target).toBe("Policy approval window: 7 days → 48 hours (for requests opened from now on) by Casey Morgan");
  });

  it("an open request keeps its expiry, a new request uses the new window, and each lapses after its own window", async () => {
    const t = await team();
    const a = await inReview(t, "Acceptable use"); // opened with 24 hours
    await lengthen(t, 72);
    const b = await inReview(t, "Clean desk"); // opened with 72 hours
    expect(reviewReq(a).expiresAt - reviewReq(a).createdAt).toBe(24 * H); expect(reviewReq(a).payload.windowH).toBe(24);
    expect(reviewReq(b).expiresAt - reviewReq(b).createdAt).toBe(72 * H); expect(reviewReq(b).payload.windowH).toBe(72);
    // a shorter window later does not shorten b's request
    expect((await setWin(t.jordan.cookie, 24)).status).toBe(200); expect(reviewReq(b).expiresAt - reviewReq(b).createdAt).toBe(72 * H);
    // after 24 hours: a lapses (back to draft, its owner told, in its own window's words); b is still waiting
    await later(t, 24 * H + 60_000);
    await call("GET", "ws/data/policies", {}, t.jordan.cookie);
    expect(work(a).status).toBe("Draft"); expect(reviewReq(a).status).toBe("Expired");
    expect(pol(a).changeLog.at(-1)!.reason).toMatch(/^Owen Hart did not decide it within 24 hours; returned to draft/);
    expect(work(b)).toMatchObject({ status: "In review", requestId: reviewReq(b).id }); expect(reviewReq(b).status).toBe("Pending");
    expect((await listed(t.owen.cookie)).find((p) => p.id === b)?.status).toBe("Awaiting approval");
    // after 72 hours: b lapses too, and a decision on it is refused with its window
    const h = body<PolicyReading>(await call("POST", `ws/policies/${b}/review`, {}, t.owen.cookie)).hash;
    await later(t, 48 * H);
    const res = await call("POST", `ws/policies/${b}/approve`, { reason: "Reviewed against ISO A.5.10", hash: h }, t.owen.cookie);
    expect(res.status).toBe(409); expect(err(res)).toBe(policyReviewExpired(72));
    expect(err(res)).toBe("The review request expired: it was not decided within 72 hours. The version returns to draft; its owner submits it again.");
    expect(work(b).status).toBe("Draft"); expect(pol(b).changeLog.at(-1)!.reason).toMatch(/within 72 hours; returned to draft/);
    expect(logged("policy.review.expired")).toHaveLength(2);
  });
});

describe("policy status names (owner decision F)", () => {
  it("Draft, then Awaiting approval while the version waits in the queue, then Approved when published; stored in the new names", async () => {
    const t = await team(); const id = await draft(t);
    expect(pol(id).status).toBe("Draft"); expect((await listed(t.jordan.cookie)).find((p) => p.id === id)?.status).toBe("Draft");
    expect((await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    expect(pol(id).status).toBe("Awaiting approval"); expect((await listed(t.jordan.cookie)).find((p) => p.id === id)?.status).toBe("Awaiting approval");
    const h = body<PolicyReading>(await call("POST", `ws/policies/${id}/review`, {}, t.owen.cookie)).hash;
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: h }, t.owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: h }, t.owen.cookie)).status).toBe(200);
    expect(pol(id).status).toBe("Approved"); expect((await listed(t.jordan.cookie)).find((p) => p.id === id)?.status).toBe("Approved");
    expect([...ws.rows.values()].filter((r) => r.kind === "policy").some((r) => (r.data as Pol).status === "Active")).toBe(false); // never written again
  });

  it("a stored \"Active\" reads as Approved; a version in review without a request reads as In review", async () => {
    const t = await team(); const id = await inReview(t);
    const h = body<PolicyReading>(await call("POST", `ws/policies/${id}/review`, {}, t.owen.cookie)).hash;
    await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: h }, t.owen.cookie);
    await call("POST", `ws/policies/${id}/publish`, { hash: h }, t.owen.cookie);
    pol(id).status = "Active"; // as written before the spec boards' names
    expect((await listed(t.jordan.cookie)).find((p) => p.id === id)?.status).toBe("Approved");
    // a second policy whose version was submitted before approvals used the queue (no request)
    const old = await inReview(t, "Clean desk"); delete work(old).requestId; pol(old).status = "In review";
    expect((await listed(t.jordan.cookie)).find((p) => p.id === old)?.status).toBe("In review");
  });
});
