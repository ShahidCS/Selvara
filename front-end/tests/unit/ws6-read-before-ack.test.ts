import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { sha256Hex } from "@/server/crypto";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { BINDING_BROKEN, NOT_READ, STAFF_REJECT, STALE_READ, policyContentText, type PolicyFeedback, type PolicyReading } from "@/lib/policyReading";

/* WS6: read before acknowledging or deciding a policy (owner brief; SOD_MATRIX section 5), through `handle` as /api runs it, against the
   in-memory stand-ins. The server is the control: an acknowledgement or a decision is refused unless the server served that exact version
   (label and content hash) to that person; the approval is bound to the content it approved; a new version starts a new set of
   acknowledgements and keeps the old ones; staff raise concerns, never reject; the self-approval, named-approver and delegation rules are
   unchanged (owner decision D14). Synthetic people and company only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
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
interface Who { id: string; cookie: string }
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery"); // writes and owns the policies
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart"); // the named approver
  const priya = await member("priya@northwind.example", "employee", "Priya Nair");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  return { jordan, casey, owen, priya, ana };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error;
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
/** The content hash of a text, as the server computes it (a caller that knows the hash still needs the version served to them). */
const hashOf = (name: string, text: string) => sha256Hex(policyContentText(name, text));
/** An admin or owner opens the working version for a decision: the server records it and sends the content hash. */
const review = async (cookie: string, id: string) => body<PolicyReading>(await call("POST", `ws/policies/${id}/review`, {}, cookie));
/** A member opens the live version in the viewer. */
const view = async (cookie: string, id: string) => body<PolicyReading>(await call("POST", `ws/me/policies/${id}/view`, {}, cookie));
/** An admin or owner opens an emergency change for its retrospective decision: the server serves the emergency version and records it. */
const exReview = async (cookie: string, id: string, ex = "PX-1") => body<PolicyReading>(await call("POST", `ws/policies/${id}/exceptions/${ex}/review`, {}, cookie));
const ack = (cookie: string, id: string, hash?: string, ver?: string) => call("POST", "ws/me/acknowledgements", { policyId: id, ...(hash ? { hash } : {}), ...(ver ? { ver } : {}) }, cookie);
const rows = (kind: string) => [...ws.rows.values()].filter((r) => r.kind === kind && !r.deleted);
/** A policy drafted by Jordan and submitted to Owen. */
async function inReview(t: Awaited<ReturnType<typeof team>>, name = "Acceptable use", text = "Use company systems for work.") {
  const id = body<{ id: string }>(await call("POST", "ws/policies", { name, body: text, cycle: 12 }, t.jordan.cookie)).id;
  expect((await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie)).status).toBe(200);
  return id;
}
/** Reviewed, approved and published by Owen, each step on the version served to him. */
async function published(t: Awaited<ReturnType<typeof team>>, name?: string, text?: string) {
  const id = await inReview(t, name, text);
  const r = await review(t.owen.cookie, id);
  expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, t.owen.cookie)).status).toBe(200);
  expect((await call("POST", `ws/policies/${id}/publish`, { hash: r.hash }, t.owen.cookie)).status).toBe(200);
  return id;
}

describe("WS6: acknowledging a policy", () => {
  it("is refused unless the server served that version to the person, even with the right content hash (fail-first)", async () => {
    const t = await team(); const id = await published(t);
    const h = await hashOf("Acceptable use", "Use company systems for work.");
    const bare = await ack(t.priya.cookie, id);
    expect(bare.status).toBe(403); expect(err(bare)).toBe(NOT_READ); // before WS6 this acknowledged in one call
    expect(err(await ack(t.priya.cookie, id, h))).toBe(NOT_READ); // knowing the hash is not reading: nothing was served to her
    expect((await call("POST", `ws/policies/${id}/acknowledge`, { hash: h }, t.priya.cookie)).status).toBe(403); // the Policies route is gated the same way
    expect(rows("policy-ack")).toEqual([]); expect(logged("policy.acknowledged")).toEqual([]);
  });
  it("records the person, the policy, the exact version bound to its content hash and the server's time, once", async () => {
    const t = await team(); const id = await published(t);
    clock += 60_000;
    const v = await view(t.priya.cookie, id);
    expect(v).toMatchObject({ mode: "read", id, ver: "1.0", owner: "Jordan Avery", approvedBy: "Owen Hart", ackStatus: "Not acknowledged", ack: null, body: "Use company systems for work." });
    expect(v.hash).toBe(await hashOf("Acceptable use", "Use company systems for work.")); expect(v.approvedAt).toBeTruthy();
    expect(logged("policy.viewed").filter((e) => e.actorId === t.priya.id)).toHaveLength(1);
    await view(t.priya.cookie, id); // opened again: still one record of it
    expect(logged("policy.viewed").filter((e) => e.actorId === t.priya.id)).toHaveLength(1);
    expect(err(await ack(t.priya.cookie, id, "f".repeat(64)))).toBe(STALE_READ); // a hash of something else
    expect((await ack(t.priya.cookie, id, v.hash, "0.9")).status).toBe(409); // another version than the one live
    clock += 60_000;
    const a = await ack(t.priya.cookie, id, v.hash, "1.0");
    expect(a.status).toBe(200); expect(body<{ at: string; ver: string; hash: string }>(a)).toEqual({ at: new Date(clock).toISOString(), ver: "1.0", hash: v.hash });
    const stored = rows("policy-ack"); expect(stored).toHaveLength(1);
    expect(stored[0].data).toMatchObject({ policyId: id, userId: t.priya.id, ver: "1.0", hash: v.hash, at: new Date(clock).toISOString(), viewedAt: new Date(clock - 60_000).toISOString() });
    expect(logged("policy.acknowledged")).toHaveLength(1);
    expect(logged("policy.acknowledged")[0]).toMatchObject({ actorId: t.priya.id, recordKind: "policy", recordId: id, changes: { contentHash: { from: null, to: v.hash } } });
    clock += 60_000; expect(body<{ at: string }>(await ack(t.priya.cookie, id, v.hash)).at).toBe(stored[0].data && (stored[0].data as { at: string }).at); // once: never overwritten
    expect(logged("policy.acknowledged")).toHaveLength(1);
    expect((await view(t.priya.cookie, id))).toMatchObject({ ackStatus: "Acknowledged" });
    // an analyst (My Work, no Policies module) acknowledges the same way; an auditor never does
    const va = await view(t.ana.cookie, id); expect((await ack(t.ana.cookie, id, va.hash)).status).toBe(200);
  });
  it("a new published version resets acknowledgements for it; the old records are kept", async () => {
    const t = await team(); const id = await published(t);
    const v1 = await view(t.priya.cookie, id); expect((await ack(t.priya.cookie, id, v1.hash)).status).toBe(200);
    expect(body<{ ver: string }>(await call("PATCH", `ws/policies/${id}`, { name: "Acceptable use", body: "Use company systems for work. No personal cloud storage.", note: "Add the cloud storage rule" }, t.jordan.cookie)).ver).toBe("1.1");
    await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie);
    const r = await review(t.owen.cookie, id);
    expect(r.previous).toEqual({ ver: "1.0", name: "Acceptable use", body: "Use company systems for work." }); // the changes are shown against it
    await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed the new rule", hash: r.hash }, t.owen.cookie);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: r.hash }, t.owen.cookie)).status).toBe(200);
    const act = body<{ acks: { policyId: string; ver: string }[] }>(await call("GET", "ws/data/actionable", {}, t.priya.cookie));
    expect(act.acks).toEqual([expect.objectContaining({ policyId: id, ver: "1.1" })]);
    const me = body<{ published: { id: string; ver: string; ackStatus: string }[]; acks: Record<string, unknown> }>(await call("GET", "ws/data/me", {}, t.priya.cookie));
    expect(me.published.find((p) => p.id === id)).toMatchObject({ ver: "1.1", ackStatus: "Not acknowledged" }); expect(me.acks[id]).toBeUndefined();
    expect(err(await ack(t.priya.cookie, id, v1.hash))).toBe(STALE_READ); // what she read is no longer the live text
    const v2 = await view(t.priya.cookie, id); expect((await ack(t.priya.cookie, id, v2.hash)).status).toBe(200);
    expect(rows("policy-ack").map((x) => (x.data as { ver: string }).ver).sort()).toEqual(["1.0", "1.1"]); // the 1.0 record is kept
    const pol = body<{ policies: { id: string; acceptance: { done: number } }[] }>(await call("GET", "ws/data/policies", {}, t.jordan.cookie)).policies.find((p) => p.id === id)!;
    expect(pol.acceptance.done).toBe(1);
  });
  it("an acknowledgement recorded before WS6 (no hash) still counts for its version", async () => {
    const t = await team(); const id = await published(t);
    await ws.tx({ id: t.priya.id, name: "Priya Nair", role: "employee", tenantId: ACME, ip: "" }, clock, (x) => x.insert("policy-ack", `${id}:${t.priya.id}`, { policyId: id, userId: t.priya.id, name: "Priya Nair", ver: "1.0", at: "2026-01-02" }));
    expect(body<{ acks: unknown[] }>(await call("GET", "ws/data/actionable", {}, t.priya.cookie)).acks).toEqual([]);
    expect(body<number>(await call("POST", `ws/policies/${id}/remind`, {}, t.jordan.cookie))).toBe(4); // the four other members, not Priya
  });
});

describe("WS6: deciding on a policy version", () => {
  it("approve and publish need the version served to the approver; publish works after the 0.x to 1.0 renumbering", async () => {
    const t = await team(); const id = await inReview(t);
    const h = await hashOf("Acceptable use", "Use company systems for work.");
    expect(err(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10" }, t.owen.cookie))).toBe(NOT_READ);
    expect(err(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: h }, t.owen.cookie))).toBe(NOT_READ); // not served to him
    expect((await call("POST", `ws/policies/${id}/review`, {}, t.priya.cookie)).status).toBe(403); // a decision view is for admins and owners
    const r = await review(t.owen.cookie, id);
    expect(r).toMatchObject({ mode: "review", ver: "0.1", status: "In review", hash: h, actsAsApprover: true, previous: null, draft: null, bindingBroken: false });
    expect(body<{ ver: string }>(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, t.owen.cookie)).ver).toBe("1.0");
    expect(logged("policy.approved")[0].changes).toMatchObject({ approvedHash: { from: null, to: h } });
    expect(err(await call("POST", `ws/policies/${id}/publish`, {}, t.owen.cookie))).toBe(NOT_READ);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: h }, t.owen.cookie)).status).toBe(200); // he read this content as 0.1
  });
  it("a hash read before the content changed no longer counts (stale hash after a content change)", async () => {
    const t = await team(); const id = await inReview(t);
    const before = await review(t.owen.cookie, id);
    expect((await call("POST", `ws/policies/${id}/return`, { reason: "Withdrawn to add a rule" }, t.jordan.cookie)).status).toBe(200); // the owner withdraws: no reading needed
    await call("PATCH", `ws/policies/${id}`, { name: "Acceptable use", body: "Use company systems for work only." }, t.jordan.cookie);
    await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie);
    const res = await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: before.hash }, t.owen.cookie);
    expect(res.status).toBe(409); expect(err(res)).toBe(STALE_READ);
    const now = await hashOf("Acceptable use", "Use company systems for work only.");
    expect(err(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: now }, t.owen.cookie))).toBe(NOT_READ);
    const after = await review(t.owen.cookie, id); expect(after.hash).toBe(now);
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: after.hash }, t.owen.cookie)).status).toBe(200);
  });
  it("an approval is bound to the content it approved: if the content changes after it, publishing is refused and it is back in review", async () => {
    const t = await team(); const id = await inReview(t);
    const r = await review(t.owen.cookie, id);
    await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, t.owen.cookie);
    // the stored text changes after the approval (whatever the path: a data repair, a future editing route)
    const row = rows("policy")[0]; const data = row.data as { versions: { status: string; body: string }[] }; data.versions[0].body = "Changed after approval.";
    const again = await review(t.owen.cookie, id); expect(again.bindingBroken).toBe(true);
    const res = await call("POST", `ws/policies/${id}/publish`, { hash: again.hash }, t.owen.cookie);
    expect(res.status).toBe(409); expect(err(res)).toBe(BINDING_BROKEN);
    const pol = rows("policy")[0].data as { status: string; versions: { status: string; approvedBy?: string; approvedHash?: string }[] };
    expect(pol.versions[0]).toMatchObject({ status: "In review" }); expect(pol.versions[0].approvedBy).toBeUndefined(); expect(pol.versions[0].approvedHash).toBeUndefined();
    expect(logged("policy.approval.invalidated")).toHaveLength(1);
    expect(store.notices.some((n) => n.userId === t.owen.id && /changed after it was approved/.test(n.text))).toBe(true);
    // re-approval on the new content, then publication
    const fresh = await review(t.owen.cookie, id);
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Read the changed text again", hash: fresh.hash }, t.owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: fresh.hash }, t.owen.cookie)).status).toBe(200);
  });
  it("reject: a reason of at least 15 characters, on the version read; staff cannot reject a published policy; the owner tells", async () => {
    const t = await team(); const pub = await published(t, "Clean desk", "Lock screens.");
    const rej = await call("POST", `ws/policies/${pub}/reject`, { reason: "I do not agree with this policy" }, t.priya.cookie);
    expect(rej.status).toBe(403); expect(err(rej)).toBe(STAFF_REJECT);
    expect((await call("POST", `ws/policies/${pub}/reject`, { reason: "I do not agree with this policy" }, t.ana.cookie)).status).toBe(403); // no Policies module
    expect(err(await call("POST", `ws/policies/${pub}/reject`, { reason: "Not in review, nothing to reject" }, t.owen.cookie))).toBe("Only a version in review can be rejected.");
    const id = await inReview(t);
    const r = await review(t.owen.cookie, id);
    expect(err(await call("POST", `ws/policies/${id}/reject`, { reason: "Too vague here", hash: r.hash }, t.owen.cookie))).toBe("A rejection reason of at least 15 characters is required."); // 14
    expect(err(await call("POST", `ws/policies/${id}/reject`, { reason: "Scope is missing" }, t.owen.cookie))).toBe(NOT_READ);
    expect((await call("POST", `ws/policies/${id}/reject`, { reason: "Scope is missing", hash: r.hash }, t.owen.cookie)).status).toBe(200); // 16
    const p = rows("policy").find((x) => x.id === id)!.data as { versions: { status: string; approver?: string }[]; changeLog: { action: string; reason: string }[] };
    expect(p.versions[0].status).toBe("Draft"); expect(p.versions[0].approver).toBeUndefined();
    expect(p.changeLog.at(-1)).toMatchObject({ action: "Rejected", reason: "Scope is missing" });
    expect(logged("policy.rejected")[0]).toMatchObject({ actorId: t.owen.id, changes: expect.objectContaining({ decidedHash: { from: null, to: r.hash } }) });
    expect(store.notices.some((n) => n.userId === t.jordan.id && /rejected policy/.test(n.text))).toBe(true);
  });
  it("self-approval is still refused after reading; the owner cannot reject or decide for later either", async () => {
    const t = await team(); const id = await inReview(t);
    const r = await review(t.jordan.cookie, id); // any admin or owner may open it; reading grants nothing
    expect(r.actsAsApprover).toBe(false);
    for (const what of ["approve", "reject", "defer"]) {
      const res = await call("POST", `ws/policies/${id}/${what}`, { reason: "Approving my own policy text", hash: r.hash }, t.jordan.cookie);
      expect(res.status, what).toBe(403);
    }
    const c = await review(t.casey.cookie, id); // another admin who is not the named approver
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Approving for Owen anyway", hash: c.hash }, t.casey.cookie)).body).toEqual({ error: "Only the named approver (Owen Hart) can do this." });
    expect(logged("policy.approved")).toEqual([]);
  });
  it("Save and decide later keeps it in the queue with private draft remarks bound to the hash", async () => {
    const t = await team(); const id = await inReview(t);
    const r = await review(t.owen.cookie, id);
    expect(err(await call("POST", `ws/policies/${id}/defer`, { remarks: "Check clause 4" }, t.owen.cookie))).toBe(NOT_READ);
    expect((await call("POST", `ws/policies/${id}/defer`, { remarks: "Check clause 4 against the HR policy", hash: r.hash }, t.owen.cookie)).status).toBe(200);
    expect((await review(t.owen.cookie, id)).draft).toMatchObject({ remarks: "Check clause 4 against the HR policy", stale: false });
    expect((await review(t.casey.cookie, id)).draft).toBeNull(); // private
    expect(JSON.stringify(logged("policy.decision.deferred"))).not.toContain("clause 4"); // the entry never carries the remarks
    const act = body<{ tasks: { kind: string; id: string }[] }>(await call("GET", "ws/data/actionable", {}, t.owen.cookie));
    // still in the queue: since owner decision 2026-12-06 (item 7) the item is the version's approval request
    expect(act.tasks.find((x) => x.kind === "policy-approve")?.id).toMatch(/^approval:/);
    await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, t.owen.cookie);
    expect(rows("policy-draft")).toEqual([]); // decided: the draft is gone
  });
  it("a delegate decides only on what was served to them, and every decision carries on_behalf_of", async () => {
    const t = await team();
    const token = body<{ token: string }>(await call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await code("casey@northwind.example") }, t.casey.cookie)).token;
    expect((await call("POST", "ws/delegations", { toId: t.owen.id, days: 3, reason: "Annual leave week", stepUp: token }, t.casey.cookie)).status).toBe(200);
    const mk = async (name: string) => {
      const id = body<{ id: string }>(await call("POST", "ws/policies", { name, body: `${name} text.` }, t.jordan.cookie)).id;
      await call("POST", `ws/policies/${id}/submit`, { approverId: t.casey.id }, t.jordan.cookie); return id;
    };
    const a = await mk("Backup policy"); const b = await mk("Remote work policy"); const c = await mk("Password policy");
    const ra = await review(t.owen.cookie, a); expect(ra).toMatchObject({ actsAsApprover: true, onBehalfOf: "Casey Morgan" });
    await call("POST", `ws/policies/${a}/defer`, { remarks: "Look again on Monday", hash: ra.hash }, t.owen.cookie);
    expect((await call("POST", `ws/policies/${a}/approve`, { reason: "Approved while Casey is away", hash: ra.hash }, t.owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${a}/publish`, { hash: ra.hash }, t.owen.cookie)).status).toBe(200);
    const rb = await review(t.owen.cookie, b);
    expect((await call("POST", `ws/policies/${b}/reject`, { reason: "Out of scope for this year", hash: rb.hash }, t.owen.cookie)).status).toBe(200);
    const rc = await review(t.owen.cookie, c);
    expect((await call("POST", `ws/policies/${c}/return`, { reason: "Add the length rule", hash: rc.hash }, t.owen.cookie)).status).toBe(200);
    for (const action of ["policy.decision.deferred", "policy.approved", "policy.published", "policy.rejected", "policy.returned"]) {
      expect(logged(action).at(-1), action).toMatchObject({ actorId: t.owen.id, onBehalfOf: t.casey.id });
    }
  });
});

describe("WS6: the retrospective decision on an emergency change (owner decision: read before deciding)", () => {
  /** Published 1.0 by Owen; Jordan, its owner, writes 1.1 and publishes it at once as an emergency change (exception PX-1). */
  async function emergency(t: Awaited<ReturnType<typeof team>>) {
    const id = await published(t, "Incident response", "Contain first.");
    expect(body<{ ver: string }>(await call("PATCH", `ws/policies/${id}`, { name: "Incident response", body: "Contain first. Isolate hosts at once.", note: "Contain the incident" }, t.jordan.cookie)).ver).toBe("1.1");
    expect((await call("POST", `ws/policies/${id}/emergency`, { reason: "Active ransomware incident, contain now" }, t.jordan.cookie)).status).toBe(200);
    return id;
  }
  const decide = (cookie: string, id: string, decision: string, hash?: string) =>
    call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision, reason: "Checked the incident record", ...(hash ? { hash } : {}) }, cookie);
  const pending = () => (rows("policy")[0].data as { exceptions: { status: string }[] }).exceptions[0].status;

  it("approve and reject are refused unless the emergency version was served to the person deciding (fail-first); nothing is written", async () => {
    const t = await team(); const id = await emergency(t);
    const h = await hashOf("Incident response", "Contain first. Isolate hosts at once.");
    for (const decision of ["approve", "reject"]) {
      const bare = await decide(t.casey.cookie, id, decision); // before this change, this decided in one call
      expect(bare.status, decision).toBe(403); expect(err(bare)).toBe(NOT_READ);
      expect(err(await decide(t.casey.cookie, id, decision, h)), decision).toBe(NOT_READ); // knowing the hash is not reading: nothing was served to her
      const stale = await decide(t.casey.cookie, id, decision, "f".repeat(64));
      expect(stale.status, decision).toBe(409); expect(err(stale)).toBe(STALE_READ);
    }
    // deny by default, in order: the segregation-of-duties refusal comes first, a short reason next, and nothing is written before the read
    expect(err(await decide(t.jordan.cookie, id, "approve"))).toMatch(/^Segregation of duties: the person who published the emergency change/);
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision: "approve", reason: "short" }, t.casey.cookie)).status).toBe(400);
    expect(pending()).toBe("Pending");
    expect(logged("policy.exception.approved")).toEqual([]); expect(logged("policy.exception.rejected")).toEqual([]);
    expect(logged("approval.policy.emergency.approved")).toEqual([]); expect(logged("approval.policy.emergency.rejected")).toEqual([]);
  });
  it("opening it serves the emergency version with the version it replaced, once; reading grants nothing; approving binds the hash", async () => {
    const t = await team(); const id = await emergency(t);
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-1/review`, {}, t.priya.cookie)).status).toBe(403); // a decision view is for admins and owners
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-9/review`, {}, t.casey.cookie)).status).toBe(404);
    const r = await exReview(t.casey.cookie, id);
    expect(r).toMatchObject({ mode: "review", id, ver: "1.1", status: "Published", emergency: true, body: "Contain first. Isolate hosts at once.", actsAsApprover: true, draft: null,
      previous: { ver: "1.0", name: "Incident response", body: "Contain first." }, exception: { id: "PX-1", by: "Jordan Avery", reason: "Active ransomware incident, contain now" } });
    expect(r.hash).toBe(await hashOf("Incident response", "Contain first. Isolate hosts at once."));
    await exReview(t.casey.cookie, id); // opened again: still one record of it
    expect(logged("policy.viewed").filter((e) => e.actorId === t.casey.id)).toHaveLength(1);
    expect(pending()).toBe("Pending"); // opening decides nothing
    // the publisher and author may open it too, but never decide it
    const mine = await exReview(t.jordan.cookie, id); expect(mine.actsAsApprover).toBe(false);
    expect((await decide(t.jordan.cookie, id, "approve", mine.hash)).status).toBe(403);
    // the version read by someone else does not count for her
    expect(err(await decide(t.owen.cookie, id, "approve", r.hash))).toBe(NOT_READ);
    const res = await decide(t.casey.cookie, id, "approve", r.hash);
    expect(res.status).toBe(200); expect(body<{ status: string; decidedBy: string }>(res)).toMatchObject({ status: "Approved", decidedBy: "Casey Morgan" });
    expect(logged("policy.exception.approved")).toHaveLength(1);
    expect(logged("policy.exception.approved")[0]).toMatchObject({ actorId: t.casey.id, recordKind: "policy", recordId: id, changes: expect.objectContaining({ decidedHash: { from: null, to: r.hash } }) });
    expect(err(await call("POST", `ws/policies/${id}/exceptions/PX-1/review`, {}, t.casey.cookie))).toBe("The exception is already approved."); // decided: nothing left to open
  });
  it("reject on the version read takes the emergency change out of force, and the audit carries the hash", async () => {
    const t = await team(); const id = await emergency(t);
    const r = await exReview(t.owen.cookie, id);
    expect((await decide(t.owen.cookie, id, "reject", r.hash)).status).toBe(200);
    expect(logged("policy.exception.rejected")[0]).toMatchObject({ actorId: t.owen.id, recordKind: "policy", recordId: id, changes: expect.objectContaining({ decidedHash: { from: null, to: r.hash } }) });
    expect(pending()).toBe("Rejected");
    expect((await view(t.priya.cookie, id))).toMatchObject({ ver: "1.0", body: "Contain first." }); // the version it replaced is live again
  });
});

describe("WS6: remarks and concerns", () => {
  it("a concern (text required) needs the version read, tells the owner, sets the status; the owner responds; others see nothing", async () => {
    const t = await team(); const id = await published(t);
    const v = await view(t.priya.cookie, id);
    expect((await call("POST", `ws/me/policies/${id}/concerns`, { text: "Clause 3 contradicts the HR handbook" }, t.priya.cookie)).status).toBe(403); // no hash: not read
    expect(err(await call("POST", `ws/me/policies/${id}/concerns`, { text: "  ", hash: v.hash }, t.priya.cookie))).toBe("A concern of at least 10 characters is required.");
    const res = await call("POST", `ws/me/policies/${id}/concerns`, { text: "Clause 3 contradicts the HR handbook", hash: v.hash }, t.priya.cookie);
    expect(res.status).toBe(200); const f = body<PolicyFeedback>(res);
    expect(f).toMatchObject({ id: "PF-1", type: "concern", policyId: id, ver: "1.0", hash: v.hash, by: "Priya Nair", status: "Open", thread: [] });
    expect(store.notices.find((n) => n.userId === t.jordan.id && /raised a concern/.test(n.text))).toMatchObject({ link: `/ws/policies/${id}` });
    expect(JSON.stringify(logged("policy.concern.raised"))).not.toContain("HR handbook"); // the text is for the owner, not the audit log
    const me = body<{ published: { id: string; ackStatus: string }[]; feedback: PolicyFeedback[] }>(await call("GET", "ws/data/me", {}, t.priya.cookie));
    expect(me.published.find((p) => p.id === id)!.ackStatus).toBe("Concern raised");
    expect(me.feedback).toEqual([expect.objectContaining({ id: "PF-1", type: "concern", status: "Open" })]);
    // the policy's owner sees it on the policy; another admin does not
    const forOwner = body<{ policies: { id: string; feedback?: PolicyFeedback[] }[] }>(await call("GET", "ws/data/policies", {}, t.jordan.cookie)).policies.find((p) => p.id === id)!;
    expect(forOwner.feedback).toEqual([expect.objectContaining({ id: "PF-1", text: "Clause 3 contradicts the HR handbook", canRespond: true })]);
    expect(body<{ policies: { id: string; feedback?: unknown }[] }>(await call("GET", "ws/data/policies", {}, t.casey.cookie)).policies.find((p) => p.id === id)!.feedback).toBeUndefined();
    expect((await call("POST", "ws/me/feedback/PF-1", { text: "Let me look at it" }, t.casey.cookie)).status).toBe(404);
    // the thread, kept with version 1.0
    expect(body<PolicyFeedback>(await call("POST", "ws/me/feedback/PF-1", { text: "Clause 3 wins; the handbook is being updated." }, t.jordan.cookie)).status).toBe("Answered");
    expect(store.notices.some((n) => n.userId === t.priya.id && /responded to your concern/.test(n.text))).toBe(true);
    const back = body<PolicyFeedback>(await call("POST", "ws/me/feedback/PF-1", { text: "Thanks, that answers it." }, t.priya.cookie));
    expect(back).toMatchObject({ status: "Open", ver: "1.0", thread: [expect.objectContaining({ by: "Jordan Avery", byOwner: true }), expect.objectContaining({ by: "Priya Nair", byOwner: false })] });
    expect(logged("policy.feedback.responded")).toHaveLength(1); expect(logged("policy.feedback.replied")).toHaveLength(1);
    // she may still acknowledge afterwards
    expect((await ack(t.priya.cookie, id, v.hash)).status).toBe(200);
    expect((await view(t.priya.cookie, id)).ackStatus).toBe("Acknowledged");
  });
  it("a remark on the version read is visible to the owner, kept with its version", async () => {
    const t = await team(); const id = await published(t);
    const v = await view(t.ana.cookie, id);
    expect(err(await call("POST", `ws/me/policies/${id}/remarks`, { text: "", hash: v.hash }, t.ana.cookie))).toBe("A remark is required.");
    expect(body<PolicyFeedback>(await call("POST", `ws/me/policies/${id}/remarks`, { text: "Add an example for contractors.", hash: v.hash }, t.ana.cookie))).toMatchObject({ type: "remark", ver: "1.0", status: "Open" });
    expect(logged("policy.remark.added")[0]).toMatchObject({ recordKind: "policy", recordId: id });
    expect((await view(t.ana.cookie, id)).feedback).toEqual([expect.objectContaining({ type: "remark", text: "Add an example for contractors." })]);
    const forOwner = body<{ policies: { id: string; feedback?: PolicyFeedback[] }[] }>(await call("GET", "ws/data/policies", {}, t.jordan.cookie)).policies.find((p) => p.id === id)!;
    expect(forOwner.feedback?.map((f) => f.type)).toEqual(["remark"]);
  });
});
