import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory, type ApprovalRow } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { sha256Hex } from "@/server/crypto";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { NOT_READ, policyContentText, type PolicyReading } from "@/lib/policyReading";
import { POLICY_APPROVE_KIND, POLICY_APPROVE_TTL_H, policyReviewExpired } from "@/lib/rulesWs";

/* Owner decision 2026-12-06 (item 7): a policy version's approval goes through the approvals queue (one inbox, the same expiry and
   segregation-of-duties checks), and the version record keeps the outcome. Through `handle` as /api runs it, against the in-memory
   stand-ins. Submitting opens one request addressed to the named approver with the queue's standard expiry; the approver decides it from
   My Work on the version the server served them (WS6); withdraw, re-submit, changes requested, rejection, a renamed approver, an emergency
   change and offboarding close the open request with a recorded reason; a request that runs out returns the version to draft; a version in
   review from before the change (no request) is still decided on its record. Synthetic people and company only. */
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
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery"); // writes, owns and submits the policies
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart"); // the named approver
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}
type Team = Awaited<ReturnType<typeof team>>;
/** The clock moves on (sessions end after a while): everyone signs in again. */
async function later(t: Team, ms: number) { clock += ms; for (const w of Object.values(t)) w.cookie = await signIn(w.email); }
interface Ver { ver: string; status: string; approver?: string; approverId?: string; requestId?: string; approvedBy?: string; approvedHash?: string }
interface Pol { owner: string; ownerId: string; versions: Ver[]; changeLog: { by: string; action: string; reason: string }[] }
interface Task { id: string; kind: string; path: string | null; due: string | null; detail: string; decision: boolean }
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const hashOf = (name: string, text: string) => sha256Hex(policyContentText(name, text));
/** The policy as stored, and its working version (the newest). */
const pol = (id: string) => [...ws.rows.values()].find((r) => r.kind === "policy" && r.id === id)!.data as Pol;
const work = (id: string) => pol(id).versions.at(-1)!;
/** Every policy approval request in the stand-in's approvals table, oldest first. */
const reqs = () => (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests.filter((a) => a.kind === POLICY_APPROVE_KIND).slice().reverse();
const reqOf = (id: string) => reqs().find((a) => a.id === id)!;
const open = (policyId: string) => reqs().filter((a) => a.subject === policyId && a.status === "Pending");
const tasks = async (cookie: string) => body<{ tasks: Task[] }>(await call("GET", "ws/data/actionable", {}, cookie)).tasks;
const review = async (cookie: string, id: string) => body<PolicyReading>(await call("POST", `ws/policies/${id}/review`, {}, cookie));
const approve = (cookie: string, id: string, hash?: string, reason = "Reviewed against ISO A.5.10") => call("POST", `ws/policies/${id}/approve`, { reason, ...(hash ? { hash } : {}) }, cookie);
async function draft(t: Team, name = "Acceptable use", text = "Use company systems for work.") {
  return body<{ id: string }>(await call("POST", "ws/policies", { name, body: text, cycle: 12 }, t.jordan.cookie)).id;
}
const submit = (t: Team, id: string, approverId = t.owen.id) => call("POST", `ws/policies/${id}/submit`, { approverId }, t.jordan.cookie);
async function inReview(t: Team, name?: string, text?: string) {
  const id = await draft(t, name, text); expect((await submit(t, id)).status).toBe(200); return id;
}

describe("Policy approvals through the approvals queue (owner decision 2026-12-06, item 7)", () => {
  it("submitting a version opens one request addressed to the named approver, with the queue's standard expiry", async () => {
    const t = await team(); const id = await inReview(t);
    expect(reqs()).toHaveLength(1);
    const a = reqs()[0];
    expect(a).toMatchObject({ kind: "policy.approve", status: "Pending", subject: id, needs: 1, approverRoles: ["admin", "owner"], requestedBy: t.jordan.id, title: "Approve policy: Acceptable use v0.1",
      payload: { policyId: id, ver: "0.1", approverId: t.owen.id, approver: "Owen Hart", hash: await hashOf("Acceptable use", "Use company systems for work.") } });
    expect(POLICY_APPROVE_TTL_H).toBe(24); // the queue's default (lib/approvals.ts), no window of its own
    expect(a.expiresAt - a.createdAt).toBe(24 * H);
    expect(work(id)).toMatchObject({ status: "In review", approver: "Owen Hart", requestId: a.id });
    expect(logged("approval.policy.approve.requested")).toHaveLength(1);
    expect(logged("approval.policy.approve.requested")[0]).toMatchObject({ actorId: t.jordan.id, recordKind: "policy", recordId: id });
    // the Policies screen lists the request with the module's other approvals
    const view = body<{ approvals: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/data/policies", {}, t.owen.cookie)).approvals;
    expect(view.filter((x) => x.kind === "policy.approve")).toEqual([expect.objectContaining({ id: a.id, status: "Pending" })]);
    // submitting again while in review is refused: still one open request
    expect((await submit(t, id)).status).not.toBe(200); expect(open(id)).toHaveLength(1);
  });

  it("the named approver decides it from My Work: listed as the request, approving votes on it and the version keeps the outcome", async () => {
    const t = await team(); const id = await inReview(t); const a = reqs()[0];
    const mine = (await tasks(t.owen.cookie)).filter((x) => x.kind === "policy-approve");
    expect(mine).toEqual([expect.objectContaining({ id: `approval:${a.id}`, path: `/ws/policies/${id}`, decision: true })]);
    expect(mine[0].due).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(mine[0].detail).toMatch(/decide before the request expires/);
    for (const who of [t.jordan, t.casey, t.priya]) expect((await tasks(who.cookie)).some((x) => x.kind === "policy-approve" || x.id === `approval:${a.id}`)).toBe(false);
    const r = await review(t.owen.cookie, id); expect(r.actsAsApprover).toBe(true);
    expect(body<{ ver: string }>(await approve(t.owen.cookie, id, r.hash)).ver).toBe("1.0");
    expect(reqOf(a.id)).toMatchObject({ status: "Approved", decidedReason: "Reviewed against ISO A.5.10" });
    expect(reqOf(a.id).votes.map((v) => v.by)).toEqual([t.owen.id]);
    expect(work(id)).toMatchObject({ status: "Approved", approvedBy: "Owen Hart", approvedHash: r.hash, requestId: a.id }); // the record keeps the outcome and the request
    expect(logged("approval.policy.approve.approved")[0]).toMatchObject({ actorId: t.owen.id, recordKind: "policy", recordId: id }); expect(logged("approval.policy.approve.approved")[0].onBehalfOf).toBeFalsy();
    expect(logged("policy.approved")).toHaveLength(1);
    // decided: the request leaves the inbox; publishing is a separate item on the version, as before
    const after = await tasks(t.owen.cookie);
    expect(after.some((x) => x.id === `approval:${a.id}`)).toBe(false);
    expect(after.find((x) => x.kind === "policy-publish")?.id).toBe(`policy-publish:${id}`);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: r.hash }, t.owen.cookie)).status).toBe(200);
  });

  it("the owner, the submitter and anyone else are refused; a request that is not open refuses even the named approver", async () => {
    const t = await team(); const id = await inReview(t); const a = reqs()[0];
    const mine = await review(t.jordan.cookie, id); expect(mine.actsAsApprover).toBe(false); // the owner and submitter
    for (const what of ["approve", "reject", "defer"]) expect((await call("POST", `ws/policies/${id}/${what}`, { reason: "Approving my own policy text", hash: mine.hash }, t.jordan.cookie)).status, what).toBe(403);
    const c = await review(t.casey.cookie, id); expect(c.actsAsApprover).toBe(false);
    expect(body(await approve(t.casey.cookie, id, c.hash))).toEqual({ error: "Only the named approver (Owen Hart) can do this." });
    expect((await approve(t.priya.cookie, id)).status).toBe(403);
    expect(reqOf(a.id)).toMatchObject({ status: "Pending", votes: [] }); expect(logged("policy.approved")).toEqual([]);
    // deny by default: the version names a request that was closed elsewhere; the queue's check refuses the named approver too
    const r = await review(t.owen.cookie, id); expect(r.actsAsApprover).toBe(true);
    (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests.find((x) => x.id === a.id)!.status = "Rejected";
    expect((await review(t.owen.cookie, id)).actsAsApprover).toBe(false);
    const res = await approve(t.owen.cookie, id, r.hash); expect(res.status).toBe(403); expect(err(res)).toBe("Request is rejected.");
    expect(work(id).status).toBe("In review"); expect(logged("policy.approved")).toEqual([]);
    // and a request the version names that cannot be found
    (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests.splice(0);
    expect(err(await approve(t.owen.cookie, id, r.hash))).toBe("The approval request of this version was not found.");
  });

  it("deciding without the version served to the approver is refused, and nothing is written to the request", async () => {
    const t = await team(); const id = await inReview(t); const a = reqs()[0];
    const h = await hashOf("Acceptable use", "Use company systems for work.");
    expect(err(await approve(t.owen.cookie, id))).toBe(NOT_READ);
    expect(err(await approve(t.owen.cookie, id, h))).toBe(NOT_READ); // knowing the hash is not reading it
    expect(err(await call("POST", `ws/policies/${id}/reject`, { reason: "Scope is missing here", hash: h }, t.owen.cookie))).toBe(NOT_READ);
    expect(err(await call("POST", `ws/policies/${id}/return`, { reason: "Add the cloud storage rule", hash: h }, t.owen.cookie))).toBe(NOT_READ);
    expect(reqOf(a.id)).toMatchObject({ status: "Pending", votes: [] }); expect(work(id)).toMatchObject({ status: "In review", requestId: a.id });
    expect(logged("approval.policy.approve.approved")).toEqual([]); expect(logged("approval.policy.approve.rejected")).toEqual([]);
  });

  it("a request not decided within the queue's expiry expires; the version returns to draft with an audit entry and its owner is told", async () => {
    const t = await team(); const id = await inReview(t); const a = reqs()[0];
    const r = await review(t.owen.cookie, id);
    await later(t, 24 * H + 60_000);
    expect((await tasks(t.owen.cookie)).some((x) => x.kind === "policy-approve")).toBe(false); // not decidable: not in the inbox
    // the lapse found while acting is kept (committed) and the action answered with the reason
    const res = await approve(t.owen.cookie, id, r.hash);
    expect(res.status).toBe(409); expect(err(res)).toBe(policyReviewExpired());
    expect(reqOf(a.id).status).toBe("Expired"); expect(reqOf(a.id).votes).toEqual([]);
    expect(work(id)).toMatchObject({ status: "Draft" }); expect(work(id).approver).toBeUndefined(); expect(work(id).requestId).toBeUndefined();
    expect(pol(id).changeLog.at(-1)).toMatchObject({ by: "Deadline passed", action: "Review request expired" });
    expect(pol(id).changeLog.at(-1)!.reason).toMatch(/^Owen Hart did not decide it within 24 hours; returned to draft/);
    expect(logged("approval.policy.approve.expired")).toHaveLength(1);
    expect(logged("policy.review.expired")).toHaveLength(1);
    expect(logged("policy.review.expired")[0]).toMatchObject({ recordKind: "policy", recordId: id });
    expect(logged("policy.review.expired")[0].actor).toBe("System");
    expect(store.notices.some((n) => n.userId === t.jordan.id && /The review of policy .* expired/.test(n.text))).toBe(true);
    expect(logged("policy.approved")).toEqual([]);
    // once only; then the owner edits and submits again, which opens a new request
    expect((await call("GET", "ws/data/policies", {}, t.jordan.cookie)).status).toBe(200); expect(logged("policy.review.expired")).toHaveLength(1);
    expect((await call("PATCH", `ws/policies/${id}`, { name: "Acceptable use", body: "Use company systems for work only." }, t.jordan.cookie)).status).toBe(200);
    expect((await submit(t, id)).status).toBe(200);
    expect(open(id)).toHaveLength(1); expect(open(id)[0].id).not.toBe(a.id);
  });

  it("the Policies screen lapses a request that ran out, as every module's sweep does", async () => {
    const t = await team(); const id = await inReview(t);
    await later(t, 24 * H - 60_000); await call("GET", "ws/data/policies", {}, t.casey.cookie);
    expect(work(id).status).toBe("In review"); // not yet
    await later(t, 2 * 60_000); await call("GET", "ws/data/policies", {}, t.casey.cookie);
    expect(work(id).status).toBe("Draft"); expect(reqs()[0].status).toBe("Expired"); expect(logged("policy.review.expired")).toHaveLength(1);
  });

  it("withdraw, re-submit after a content change, changes requested and rejection close the open request with a recorded reason: one open request per version", async () => {
    const t = await team(); const id = await inReview(t); const r1 = reqs()[0];
    // the owner withdraws it (no reading needed): the request is withdrawn with the owner's reason
    expect((await call("POST", `ws/policies/${id}/return`, { reason: "Withdrawn to add a rule" }, t.jordan.cookie)).status).toBe(200);
    expect(reqOf(r1.id)).toMatchObject({ status: "Withdrawn", decidedReason: "Withdrawn from review by the policy owner: Withdrawn to add a rule" });
    expect(logged("approval.policy.approve.withdrawn")).toHaveLength(1); expect(work(id).requestId).toBeUndefined(); expect(open(id)).toEqual([]);
    // a content change is a new draft edit, then a new submission: a new request bound to the new content
    await call("PATCH", `ws/policies/${id}`, { name: "Acceptable use", body: "Use company systems for work. No personal cloud storage." }, t.jordan.cookie);
    expect((await submit(t, id)).status).toBe(200);
    const r2 = open(id)[0]; expect(open(id)).toHaveLength(1);
    expect(r2.payload.hash).toBe(await hashOf("Acceptable use", "Use company systems for work. No personal cloud storage."));
    expect(work(id).requestId).toBe(r2.id);
    // the approver asks for changes on the version read: the request is rejected with that reason
    let r = await review(t.owen.cookie, id);
    expect((await call("POST", `ws/policies/${id}/return`, { reason: "Name the storage services", hash: r.hash }, t.owen.cookie)).status).toBe(200);
    expect(reqOf(r2.id)).toMatchObject({ status: "Rejected", decidedReason: "Changes requested: Name the storage services" });
    expect(logged("approval.policy.approve.rejected").at(-1)).toMatchObject({ actorId: t.owen.id, recordKind: "policy", recordId: id });
    expect(work(id).status).toBe("Draft"); expect(open(id)).toEqual([]);
    // submitted again, then rejected: the request is rejected with the rejection's reason
    expect((await submit(t, id)).status).toBe(200); const r3 = open(id)[0];
    r = await review(t.owen.cookie, id);
    expect((await call("POST", `ws/policies/${id}/reject`, { reason: "Out of scope for this year", hash: r.hash }, t.owen.cookie)).status).toBe(200);
    expect(reqOf(r3.id)).toMatchObject({ status: "Rejected", decidedReason: "Out of scope for this year" });
    expect(work(id).status).toBe("Draft"); expect(open(id)).toEqual([]);
    // naming the approver again (the same person) renews the request: the earlier one is closed as superseded
    expect((await submit(t, id)).status).toBe(200); const r4 = open(id)[0];
    expect((await call("POST", `ws/policies/${id}/approver`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    expect(reqOf(r4.id)).toMatchObject({ status: "Withdrawn", decidedReason: "Superseded: the approver is now Owen Hart" });
    expect(open(id)).toHaveLength(1); expect(open(id)[0].id).not.toBe(r4.id);
    expect(reqs()).toHaveLength(5);
  });

  it("a named approver who lost the admin or owner role can no longer approve, but can still ask for changes on what they read (as before)", async () => {
    const t = await team(); const id = await inReview(t); const a = reqs()[0];
    const r = await review(t.owen.cookie, id);
    dir.memberships.find((m) => m.userId === t.owen.id)!.role = "employee"; // demoted while the version is in review
    expect((await approve(t.owen.cookie, id, r.hash)).status).toBe(403);
    expect((await call("POST", `ws/policies/${id}/return`, { reason: "Hand it to another approver", hash: r.hash }, t.owen.cookie)).status).toBe(200);
    expect(reqOf(a.id)).toMatchObject({ status: "Rejected", decidedReason: "Changes requested: Hand it to another approver", votes: [] });
    expect(work(id).status).toBe("Draft");
  });

  it("renaming the approver while in review moves the request; GAP-020 on an approved version keeps the decided request and opens none", async () => {
    const t = await team(); const id = await inReview(t); const r1 = reqs()[0];
    expect((await call("POST", `ws/policies/${id}/approver`, { approverId: t.casey.id }, t.jordan.cookie)).status).toBe(200);
    expect(reqOf(r1.id)).toMatchObject({ status: "Withdrawn", decidedReason: "Superseded: the approver is now Casey Morgan (was Owen Hart)" });
    const r2 = open(id)[0]; expect(open(id)).toHaveLength(1);
    expect(r2.payload).toMatchObject({ approverId: t.casey.id, approver: "Casey Morgan" });
    expect((await tasks(t.owen.cookie)).some((x) => x.kind === "policy-approve")).toBe(false);
    expect((await tasks(t.casey.cookie)).find((x) => x.kind === "policy-approve")?.id).toBe(`approval:${r2.id}`);
    const o = await review(t.owen.cookie, id);
    expect(body(await approve(t.owen.cookie, id, o.hash))).toEqual({ error: "Only the named approver (Casey Morgan) can do this." });
    const c = await review(t.casey.cookie, id);
    expect((await approve(t.casey.cookie, id, c.hash)).status).toBe(200);
    expect(reqOf(r2.id).status).toBe("Approved");
    // GAP-020: Casey cannot publish it after all; an admin names Owen for the publication. The approval and its request stay as decided
    expect((await call("POST", `ws/policies/${id}/approver-change`, { approverId: t.owen.id, reason: "Casey is on extended leave" }, t.jordan.cookie)).status).toBe(200);
    expect(reqs()).toHaveLength(2); expect(reqOf(r2.id).status).toBe("Approved"); expect(open(id)).toEqual([]);
    expect(work(id)).toMatchObject({ status: "Approved", approvedBy: "Casey Morgan", approver: "Owen Hart" });
    const p = await review(t.owen.cookie, id);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: p.hash }, t.owen.cookie)).status).toBe(200);
  });

  it("the emergency path is unchanged: its own retrospective request; a version in review has its open request closed as superseded", async () => {
    const t = await team(); const id = await inReview(t, "Incident response", "Contain first."); const r1 = reqs()[0];
    expect((await call("POST", `ws/policies/${id}/emergency`, { reason: "Active ransomware incident, contain now" }, t.jordan.cookie)).status).toBe(200);
    expect(reqOf(r1.id)).toMatchObject({ status: "Withdrawn", decidedReason: "Superseded: published as emergency change PX-1" });
    expect(open(id)).toEqual([]); expect(reqs()).toHaveLength(1); // no new policy approval request
    const emg = (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests.filter((a) => a.kind === "policy.emergency");
    expect(emg).toHaveLength(1); expect(emg[0]).toMatchObject({ status: "Pending", subject: id, requestedBy: t.jordan.id });
    expect(work(id)).toMatchObject({ status: "Published", ver: "1.0" });
    // the retrospective decision is the emergency route's, as before (read first, then decide)
    const x = body<PolicyReading>(await call("POST", `ws/policies/${id}/exceptions/PX-1/review`, {}, t.casey.cookie));
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision: "approve", reason: "Checked the incident record", hash: x.hash }, t.casey.cookie)).status).toBe(200);
    expect(emg[0].id && (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests.find((a) => a.id === emg[0].id)!.status).toBe("Approved");
  });

  it("offboarding that makes the named approver the owner returns the version to draft and closes its request", async () => {
    const t = await team(); const id = await inReview(t); const r1 = reqs()[0];
    const off = await call("POST", `ws/people/${t.jordan.id}/offboard`, { transferToId: t.owen.id }, t.casey.cookie); // an admin: a second approver
    expect(off.status).toBe(202);
    expect((await call("POST", `ws/approvals/${body<{ id: string }>(off).id}/approve`, { reason: "Leaver confirmed by HR" }, t.owen.cookie)).body).toEqual({ status: "Approved" });
    expect(pol(id)).toMatchObject({ owner: "Owen Hart", ownerId: t.owen.id });
    expect(work(id).status).toBe("Draft"); expect(work(id).requestId).toBeUndefined();
    expect(reqOf(r1.id)).toMatchObject({ status: "Withdrawn", decidedReason: "Superseded: Owen Hart, the new owner, was the named approver" });
    expect(logged("approval.policy.approve.withdrawn")).toHaveLength(1);
  });

  it("a delegate decides the request for the named approver: the vote is theirs and the audit carries on_behalf_of", async () => {
    const t = await team();
    const token = body<{ token: string }>(await call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await code("casey@northwind.example") }, t.casey.cookie)).token;
    expect((await call("POST", "ws/delegations", { toId: t.owen.id, days: 3, reason: "Annual leave week", stepUp: token }, t.casey.cookie)).status).toBe(200);
    const id = await draft(t, "Backup policy", "Back up daily."); expect((await submit(t, id, t.casey.id)).status).toBe(200); const a = reqs()[0];
    expect((await tasks(t.owen.cookie)).find((x) => x.id === `approval:${a.id}`)?.detail).toMatch(/on behalf of Casey Morgan/);
    const r = await review(t.owen.cookie, id); expect(r).toMatchObject({ actsAsApprover: true, onBehalfOf: "Casey Morgan" });
    expect((await approve(t.owen.cookie, id, r.hash, "Approved while Casey is away")).status).toBe(200);
    expect(reqOf(a.id).status).toBe("Approved"); expect(reqOf(a.id).votes.map((v) => v.by)).toEqual([t.owen.id]);
    expect(logged("approval.policy.approve.approved")[0]).toMatchObject({ actorId: t.owen.id, onBehalfOf: t.casey.id, recordKind: "policy", recordId: id });
    expect(work(id)).toMatchObject({ approvedBy: "Owen Hart" });
  });

  it("an approval invalidated by a content change sends the version back to review on its record; the request stays as decided", async () => {
    const t = await team(); const id = await inReview(t); const a = reqs()[0];
    const r = await review(t.owen.cookie, id); await approve(t.owen.cookie, id, r.hash);
    const v = pol(id).versions[0] as Ver & { body: string }; v.body = "Changed after approval.";
    const again = await review(t.owen.cookie, id);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: again.hash }, t.owen.cookie)).status).toBe(409);
    expect(work(id)).toMatchObject({ status: "In review" }); expect(work(id).requestId).toBeUndefined();
    expect(reqOf(a.id).status).toBe("Approved"); expect(reqs()).toHaveLength(1);
    expect((await tasks(t.owen.cookie)).find((x) => x.kind === "policy-approve")?.id).toBe(`policy-approve:${id}`); // decided on its record
    const fresh = await review(t.owen.cookie, id);
    expect((await approve(t.owen.cookie, id, fresh.hash, "Read the changed text again")).status).toBe(200);
  });
});

describe("Policy versions in review from before the change (no approval request)", () => {
  /** A version in review as the server stored it before owner decision 2026-12-06: no request in the queue. */
  async function legacy(t: Team, name?: string) {
    const id = await inReview(t, name); const v = work(id); const rid = v.requestId!; delete v.requestId;
    const all = (ws as unknown as { st: { requests: ApprovalRow[] } }).st.requests; all.splice(all.findIndex((a) => a.id === rid), 1);
    return id;
  }
  it("stay decidable on their record with the policy rules, are listed from the version and never expire", async () => {
    const t = await team(); const id = await legacy(t);
    const item = (await tasks(t.owen.cookie)).find((x) => x.kind === "policy-approve");
    expect(item).toMatchObject({ id: `policy-approve:${id}`, due: null });
    await later(t, 72 * H); await call("GET", "ws/data/policies", {}, t.casey.cookie);
    expect(work(id).status).toBe("In review"); expect(logged("policy.review.expired")).toEqual([]);
    // the policy rules still apply: not the owner, not another admin, read first
    const c = await review(t.casey.cookie, id);
    expect(body(await approve(t.casey.cookie, id, c.hash))).toEqual({ error: "Only the named approver (Owen Hart) can do this." });
    expect(err(await approve(t.owen.cookie, id))).toBe(NOT_READ);
    const r = await review(t.owen.cookie, id); expect(r.actsAsApprover).toBe(true);
    expect((await approve(t.owen.cookie, id, r.hash)).status).toBe(200);
    expect(work(id)).toMatchObject({ status: "Approved", approvedBy: "Owen Hart" }); expect(work(id).requestId).toBeUndefined();
    expect(reqs()).toEqual([]); expect(logged("approval.policy.approve.approved")).toEqual([]); // no request is made up for it
  });
  it("get their first request when the owner names the approver again", async () => {
    const t = await team(); const id = await legacy(t);
    expect((await call("POST", `ws/policies/${id}/approver`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
    expect(open(id)).toHaveLength(1); expect(work(id).requestId).toBe(open(id)[0].id);
    expect(logged("approval.policy.approve.withdrawn")).toEqual([]); // nothing to close
    expect((await tasks(t.owen.cookie)).find((x) => x.kind === "policy-approve")?.id).toBe(`approval:${open(id)[0].id}`);
  });
});
