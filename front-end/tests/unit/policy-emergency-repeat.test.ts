import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { Actionable } from "@/lib/actionable";
import type { PolicyReading } from "@/lib/policyReading";
import { NOTHING_UNAPPROVED } from "@/lib/policyEmergency";
import type { Policy } from "@/server/ws/policies";
import { runTick } from "@/server/scheduler";
import { totpAt } from "@/lib/totp";

/* SOD_MATRIX section 5, through `handle` as /api runs it: a policy's emergency change is tied to its version by the exception, so a second
   emergency change after a rejected or lapsed one is read, approved, rejected and lapsed on its own text; a version number is used once; and an
   emergency change in force without an approval is shown to the company admins, who decide. Synthetic
   people and company only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71"; const NAME = "Access policy";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function login(email: string): Promise<string> {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
interface Who { id: string; email: string; cookie: string }
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await login(email) };
}
async function team() {
  return { jordan: await member("jordan@northwind.example", "admin", "Jordan Avery"), casey: await member("casey@northwind.example", "admin", "Casey Morgan"),
    owen: await member("owen@northwind.example", "owner", "Owen Hart"), priya: await member("priya@northwind.example", "employee", "Priya Nair") };
}
type Team = Awaited<ReturnType<typeof team>>;
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error;
const ok = (r: Res) => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r; };
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const REASON = "Active incident on the estate, act now";
const read = async (w: Who, id: string) => body<PolicyReading>(ok(await call("POST", `ws/policies/${id}/review`, {}, w.cookie)));
const open = async (w: Who, id: string, ex: string) => body<PolicyReading>(ok(await call("POST", `ws/policies/${id}/exceptions/${ex}/review`, {}, w.cookie)));
const decide = async (w: Who, id: string, ex: string, decision: string) => call("POST", `ws/policies/${id}/exceptions/${ex}`, { decision, reason: "Checked against the incident record", hash: (await open(w, id, ex)).hash }, w.cookie);
/** v1.0 written by Jordan, approved and published by Owen. */
async function published(t: Team) {
  const id = body<{ id: string }>(await call("POST", "ws/policies", { name: NAME, body: "Approved text.", cycle: 12 }, t.jordan.cookie)).id;
  await normal(t, id); return id;
}
async function normal(t: Team, id: string) {
  ok(await call("POST", `ws/policies/${id}/submit`, { approverId: t.owen.id }, t.jordan.cookie));
  const { hash } = await read(t.owen, id);
  ok(await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", hash }, t.owen.cookie));
  ok(await call("POST", `ws/policies/${id}/publish`, { hash }, t.owen.cookie));
}
/** Jordan writes a new text and publishes it as an emergency change. The records of these tests hold several of them, as older records do: that the
 *  next one waits for a normal approval (policy-text-and-emergency.test.ts) is set aside while they are made. */
async function emergency(t: Team, id: string, text: string) {
  const ver = body<{ ver: string }>(ok(await call("PATCH", `ws/policies/${id}`, { name: NAME, body: text, note: "Urgent wording" }, t.jordan.cookie))).ver;
  const older = stored(id).exceptions; for (const x of older) x.normallyApproved = "1.0";
  const r = body<{ exId: string; dueBy: string }>(ok(await call("POST", `ws/policies/${id}/emergency`, { reason: REASON }, t.jordan.cookie)));
  for (const x of stored(id).exceptions) delete x.normallyApproved; return { ver, ...r };
}
const pol = async (w: Who, id: string) => body<{ policies: Policy[] }>(ok(await call("GET", "ws/data/policies", {}, w.cookie))).policies.find((p) => p.id === id)!;
const states = (p: Policy) => p.versions.map((v) => `${v.ver}:${v.status}${v.withdrawn ? `:${v.withdrawn}` : ""}`);
/** What members read in My Work. */
const staffText = async (w: Who) => body<{ published: { body: string }[] }>(ok(await call("GET", "ws/data/me", {}, w.cookie))).published[0]?.body;
const tasks = async (w: Who, kind = "policy-unapproved") => body<Actionable>(ok(await call("GET", "ws/data/actionable", {}, w.cookie))).tasks.filter((x) => x.kind === kind);
/** The stored record, to set up a state. */
const stored = (id: string) => ws.rows.get(`${ACME}\u0000policy\u0000${id}`)!.data as unknown as Policy;
async function lapse(t: Team, dueBy: string) {
  clock = Date.parse(dueBy + "T00:00:00Z") + 86_400_000 + 60_000;
  for (const w of Object.values(t)) w.cookie = await login(w.email); // sessions do not last a week
}

describe("a second emergency change after a rejected one", () => {
  async function second() {
    const t = await team(); const id = await published(t);
    expect((await emergency(t, id, "First emergency text.")).ver).toBe("1.1"); ok(await decide(t.casey, id, "PX-1", "reject"));
    const e = await emergency(t, id, "Second emergency text."); return { t, id, e };
  }
  it("has a number of its own, and is opened on its own text against the last approved version", async () => {
    const { t, id, e } = await second();
    expect(e).toMatchObject({ ver: "1.2", exId: "PX-2" });
    expect(await open(t.casey, id, "PX-2")).toMatchObject({ ver: "1.2", status: "Published", body: "Second emergency text.", previous: { ver: "1.0", body: "Approved text." } });
  });
  it("approved: the text the approver read is the approved one in force", async () => {
    const { t, id } = await second(); ok(await decide(t.casey, id, "PX-2", "approve"));
    expect(states(await pol(t.jordan, id))).toEqual(["1.0:Superseded", "1.1:Superseded:rejected", "1.2:Published"]);
    expect(await staffText(t.priya)).toBe("Second emergency text."); expect(await tasks(t.casey)).toEqual([]);
    expect((await emergency(t, id, "Third text.")).ver).toBe("1.3"); ok(await decide(t.casey, id, "PX-3", "reject"));
    expect(await staffText(t.priya)).toBe("Second emergency text."); // the emergency change that was approved is live again
  });
  it("rejected: the last approved version is live again, and the log says so", async () => {
    const { t, id } = await second(); ok(await decide(t.casey, id, "PX-2", "reject"));
    expect(states(await pol(t.jordan, id))).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Superseded:rejected"]);
    expect(await staffText(t.priya)).toBe("Approved text.");
    expect(logged("policy.exception.rejected").at(-1)!.target).toMatch(/PX-2 by Casey Morgan; Emergency change v1\.2 withdrawn because its retrospective approval was rejected; v1\.0 is the live version again$/);
  });
  it("not decided in time: the last approved version is live again, and the log says so", async () => {
    const { t, id, e } = await second(); await lapse(t, e.dueBy);
    expect(await staffText(t.priya)).toBe("Approved text.");
    expect(states(await pol(t.jordan, id))).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Superseded:lapsed"]);
    expect(logged("policy.exception.expired").at(-1)!.target).toMatch(/PX-2: Emergency change v1\.2 withdrawn because it was not approved within the deadline; v1\.0 is the live version again$/);
  });
  it.each(["approve", "reject"])("a pending one with the same number as the first is decided on its own text (%s)", async (how) => {
    const { t, id } = await second(); const p = stored(id); p.versions[2].ver = "1.1"; p.exceptions[1].ver = "1.1";
    expect(await open(t.casey, id, "PX-2")).toMatchObject({ ver: "1.1", status: "Published", body: "Second emergency text." });
    ok(await decide(t.casey, id, "PX-2", how));
    expect(await staffText(t.priya)).toBe(how === "approve" ? "Second emergency text." : "Approved text.");
  });
});
describe("an emergency change in force without an approval", () => {
  /** The second change has the first one's number, its exception is decided, and it is in force. */
  async function unapproved(status: "Rejected" | "Expired" = "Rejected") {
    const t = await team(); const id = await published(t);
    await emergency(t, id, "First emergency text."); ok(await decide(t.casey, id, "PX-1", "reject"));
    await emergency(t, id, "Second emergency text.");
    const p = stored(id); p.versions[2].ver = "1.1"; p.ver = "1.1"; Object.assign(p.exceptions[1], { ver: "1.1", status, decidedBy: "Casey Morgan" }); return { t, id };
  }
  it.each([["Rejected", "its retrospective approval was rejected"], ["Expired", "it was not approved within the deadline"]] as const)("is left in force and listed for every company admin, and for nobody else (%s)", async (status, why) => {
    const { t, id } = await unapproved(status);
    expect(await staffText(t.priya)).toBe("Second emergency text."); // nothing is put back by itself
    for (const w of [t.jordan, t.casey]) expect(await tasks(w)).toMatchObject([{ id: `policy-unapproved:${id}`, path: `/ws/policies/${id}`, decision: true, sev: "High", detail: `Emergency change v1.1 is in force without an approval: ${why}.` }]);
    for (const w of [t.owen, t.priya]) expect(await tasks(w)).toEqual([]);
  });
  it("one admin puts the last approved version back in force, with a reason and an audit entry", async () => {
    const { t, id } = await unapproved(); const at = `ws/policies/${id}/restore`;
    for (const w of [t.owen, t.priya]) expect((await call("POST", at, { reason: "The approved text applies" }, w.cookie)).status).toBe(403);
    expect((await call("POST", at, { reason: "short" }, t.casey.cookie)).status).toBe(400); expect(await staffText(t.priya)).toBe("Second emergency text.");
    expect(body(ok(await call("POST", at, { reason: "The approved text applies" }, t.jordan.cookie)))).toEqual({ ver: "1.0" }); // its text was approved by Owen, so any admin may
    const p = await pol(t.casey, id);
    expect(states(p)).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.1:Superseded:rejected"]); expect(p).toMatchObject({ ver: "1.0", body: "Approved text.", status: "Approved" });
    expect(await staffText(t.priya)).toBe("Approved text."); expect(await tasks(t.casey)).toEqual([]);
    expect(logged("policy.approved.restored").map((x) => x.target)).toEqual([`${id} v1.0 by Jordan Avery, in place of emergency change v1.1 (PX-2). Emergency change v1.1 is in force without an approval: its retrospective approval was rejected; reason: The approved text applies`]);
    expect(err(await call("POST", at, { reason: "The approved text applies" }, t.casey.cookie))).toBe(NOTHING_UNAPPROVED);
    expect((await emergency(t, id, "Another text.")).ver).toBe("1.2");
  });
  it("or a normal approval of the text in force is started: its author never approves it, and it replaces the change once published", async () => {
    const { t, id } = await unapproved(); const at = `ws/policies/${id}/start-approval`;
    for (const w of [t.owen, t.priya]) expect((await call("POST", at, { reason: "The change is still needed" }, w.cookie)).status).toBe(403);
    expect(body(ok(await call("POST", at, { reason: "The change is still needed" }, t.casey.cookie)))).toEqual({ ver: "1.2" });
    let p = await pol(t.casey, id);
    expect(p.versions[3]).toMatchObject({ ver: "1.2", status: "Draft", body: "Second emergency text.", authorId: t.jordan.id, editorIds: [t.jordan.id], note: "The change is still needed" });
    expect(await staffText(t.priya)).toBe("Second emergency text."); expect(await tasks(t.casey)).toEqual([]); // decided: the owner submits it
    expect(logged("policy.approval.started")).toHaveLength(1);
    expect(err(await call("POST", at, { reason: "The change is still needed" }, t.jordan.cookie))).toMatch(/v1\.2 is already in progress/);
    // another owner of the policy cannot name its author as the approver
    ok(await call("POST", `ws/policies/${id}/owner`, { successorId: t.owen.id, reason: "Owen leads access management now" }, t.casey.cookie));
    expect(err(await call("POST", `ws/policies/${id}/submit`, { approverId: t.jordan.id }, t.owen.cookie))).toBe("Segregation of duties: the approver cannot be the author or a last editor.");
    ok(await call("POST", `ws/policies/${id}/submit`, { approverId: t.casey.id }, t.owen.cookie));
    const r = await read(t.casey, id); expect(r.previous).toMatchObject({ ver: "1.0", body: "Approved text." }); // everything since the last approved text
    ok(await call("POST", `ws/policies/${id}/approve`, { reason: "Agreed after the incident", hash: r.hash }, t.casey.cookie));
    ok(await call("POST", `ws/policies/${id}/publish`, { hash: r.hash }, t.casey.cookie));
    p = await pol(t.casey, id); expect(states(p)).toEqual(["1.0:Superseded", "1.1:Superseded:rejected", "1.1:Superseded", "1.2:Published"]); expect(await tasks(t.casey)).toEqual([]);
  });
  it("a draft already in progress keeps the task open and is not replaced", async () => {
    const { t, id } = await unapproved(); ok(await call("PATCH", `ws/policies/${id}`, { name: NAME, body: "Better text.", note: "Reworked wording" }, t.jordan.cookie));
    expect(err(await call("POST", `ws/policies/${id}/start-approval`, { reason: "The change is still needed" }, t.casey.cookie))).toMatch(/v1\.2 is already in progress/);
    expect(await tasks(t.casey)).toHaveLength(1);
    ok(await call("POST", `ws/policies/${id}/restore`, { reason: "The approved text applies" }, t.casey.cookie));
    expect(states(await pol(t.casey, id))).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.1:Superseded:rejected", "1.2:Draft"]);
  });
  it("neither decision is open on a policy whose version in force is approved or still waits for its decision", async () => {
    const t = await team(); const id = await published(t);
    for (const what of ["restore", "start-approval"]) expect(err(await call("POST", `ws/policies/${id}/${what}`, { reason: "Trying it anyway" }, t.casey.cookie))).toBe(NOTHING_UNAPPROVED);
    await emergency(t, id, "First emergency text.");
    for (const what of ["restore", "start-approval"]) expect(err(await call("POST", `ws/policies/${id}/${what}`, { reason: "Trying it anyway" }, t.jordan.cookie))).toBe(NOTHING_UNAPPROVED);
    expect(await staffText(t.priya)).toBe("First emergency text.");
  });
});
describe("a normal approval of the text in force that was started", () => {
  const PUBLISHER = "Segregation of duties: the person who published this text as an emergency change cannot approve or publish it.";
  /** Owen owns and wrote the policy, Jordan published its emergency change, Casey rejected it, and it is in force. Jordan
   *  starts the normal approval (v1.2), and Lena is a third person who can approve. */
  async function started() {
    const t = { ...await team(), lena: await member("lena@northwind.example", "owner", "Lena Fischer") };
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: NAME, body: "Approved text.", cycle: 12 }, t.owen.cookie)).id; const at = `ws/policies/${id}`;
    ok(await call("POST", `${at}/submit`, { approverId: t.casey.id }, t.owen.cookie)); const { hash } = await read(t.casey, id);
    ok(await call("POST", `${at}/approve`, { reason: "Reviewed with the security team", hash }, t.casey.cookie)); ok(await call("POST", `${at}/publish`, { hash }, t.casey.cookie));
    ok(await call("PATCH", at, { name: NAME, body: "Emergency text.", note: "Urgent wording" }, t.owen.cookie)); ok(await call("POST", `${at}/emergency`, { reason: REASON }, t.jordan.cookie));
    Object.assign(stored(id).exceptions[0], { status: "Rejected", decidedBy: "Casey Morgan" });
    expect(body(ok(await call("POST", `${at}/start-approval`, { reason: "The change is still needed" }, t.jordan.cookie)))).toEqual({ ver: "1.2" });
    return { t, id, at };
  }
  const counts = async (t: Team) => [(await tasks(t.jordan)).length, (await tasks(t.casey)).length, (await tasks(t.owen, "policy-submit")).length];
  it("is the policy owner's task until they submit it, and the admins' decision again once it is rejected, returned or withdrawn", async () => {
    const { t, id, at } = await started(); expect(await counts(t)).toEqual([0, 0, 1]);
    expect(await tasks(t.owen, "policy-submit")).toMatchObject([{ title: `Submit ${NAME} v1.2 for review`, path: `/ws/policies/${id}`, decision: false }]); expect(await tasks(t.lena, "policy-submit")).toEqual([]);
    const ends: [string, (hash: string) => Promise<Res>][] = [["reject", (hash) => call("POST", `${at}/reject`, { reason: "The incident record does not support it", hash }, t.lena.cookie)],
      ["return", (hash) => call("POST", `${at}/return`, { reason: "Name the systems it covers", hash }, t.lena.cookie)], ["withdraw", () => call("POST", `${at}/return`, { reason: "Submitted it too early" }, t.owen.cookie)]];
    for (const [how, end] of ends) {
      ok(await call("POST", `${at}/submit`, { approverId: t.lena.id }, t.owen.cookie)); expect(await counts(t), how).toEqual([0, 0, 0]);
      ok(await end((await read(t.lena, id)).hash)); expect(await counts(t), how).toEqual([1, 1, 1]);
    }
    expect((await tasks(t.casey))[0].detail).toBe("Emergency change v1.1 is in force without an approval: its retrospective approval was rejected. The normal approval that was started, v1.2, went back to draft without an approval.");
    expect(await staffText(t.priya)).toBe("Emergency text."); ok(await call("POST", `${at}/restore`, { reason: "The approved text applies" }, t.casey.cookie));
    expect(await staffText(t.priya)).toBe("Approved text."); expect(await counts(t)).toEqual([0, 0, 0]);
  });
  it("is the admins' decision again when its review runs out, or its approver becomes the policy owner", async () => {
    const { t, id, at } = await started(); ok(await call("POST", `${at}/submit`, { approverId: t.lena.id }, t.owen.cookie));
    clock += 25 * 3600_000; for (const w of Object.values(t)) w.cookie = await login(w.email);
    expect(states(await pol(t.casey, id)).at(-1)).toBe("1.2:Draft"); expect(await counts(t)).toEqual([1, 1, 1]); // reading the policies (and the hourly job) returns it to draft
    ok(await call("POST", `${at}/submit`, { approverId: t.lena.id }, t.owen.cookie)); expect(await counts(t)).toEqual([0, 0, 0]);
    const { hash } = await read(t.lena, id); ok(await call("POST", `${at}/approve`, { reason: "Agreed after the incident", hash }, t.lena.cookie)); expect(await counts(t)).toEqual([0, 0, 0]);
    ok(await call("POST", `${at}/owner`, { successorId: t.lena.id, reason: "Lena leads access management now" }, t.casey.cookie)); expect(states(await pol(t.casey, id)).at(-1)).toBe("1.2:Draft");
    expect(await counts(t)).toEqual([1, 1, 0]); expect(await tasks(t.lena, "policy-submit")).toHaveLength(1);
  });
  it("is the admins' decision again when the draft no longer has the text in force", async () => {
    const { t, at } = await started(); ok(await call("PATCH", at, { name: NAME, body: "Unrelated text.", note: "Rewritten" }, t.owen.cookie));
    expect(await counts(t)).toEqual([1, 1, 1]); expect((await tasks(t.casey))[0].detail).toMatch(/v1\.2, no longer has the text in force\.$/);
  });
  it("is never approved or published by the person who published the emergency change: not named, not renamed, not by delegation", async () => {
    const { t, id, at } = await started();
    expect((await pol(t.casey, id)).versions[2]).toMatchObject({ editorIds: [t.owen.id], emergencyPublisher: { by: "Jordan Avery", byId: t.jordan.id } });
    const named = async (what: string, w: Who, extra = {}) => { const r = await call("POST", `${at}/${what}`, { approverId: t.jordan.id, ...extra }, w.cookie); expect(r.status).toBe(403); expect(err(r)).toBe(PUBLISHER); };
    await named("submit", t.owen); ok(await call("POST", `${at}/submit`, { approverId: t.lena.id }, t.owen.cookie)); await named("approver", t.owen);
    expect(body<{ approvals: { kind: string; status: string; forbid: string[] }[] }>(ok(await call("GET", "ws/data/policies", {}, t.casey.cookie))).approvals.find((a) => a.kind === "policy.approve" && a.status === "Pending")!.forbid).toContain("Jordan Avery");
    await ws.tx({ id: t.lena.id, name: "Lena Fischer", role: "owner", tenantId: ACME, ip: "" }, clock, (x) => x.insert("delegation", "DLG-1", { id: "DLG-1", from: "Lena Fischer", fromId: t.lena.id, to: "Jordan Avery", toId: t.jordan.id, reason: "On leave this week", createdAt: clock, until: clock + 86_400_000 }));
    const r = await read(t.jordan, id); expect(r.actsAsApprover).toBe(false); expect(await tasks(t.jordan, "policy-approve")).toEqual([]);
    for (const what of ["approve", "reject", "defer"]) expect((await call("POST", `${at}/${what}`, { reason: "Agreed after the incident", hash: r.hash }, t.jordan.cookie)).status, what).toBe(403);
    const { hash } = await read(t.lena, id); ok(await call("POST", `${at}/approve`, { reason: "Agreed after the incident", hash }, t.lena.cookie));
    expect((await call("POST", `${at}/publish`, { hash }, t.jordan.cookie)).status).toBe(403); await named("approver-change", t.casey, { reason: "Lena is away this week" });
    ok(await call("POST", `${at}/publish`, { hash }, t.lena.cookie)); expect(states(await pol(t.casey, id))).toEqual(["1.0:Superseded", "1.1:Superseded", "1.2:Published"]);
  });
});
describe("a first version published as an emergency change and rejected", () => {
  it("goes back to draft under a new number, so an acknowledgement of its text never counts for the version approved later", async () => {
    const t = await team(); const id = body<{ id: string }>(await call("POST", "ws/policies", { name: NAME, body: "Text A.", cycle: 12 }, t.jordan.cookie)).id; const at = `ws/policies/${id}`;
    ok(await call("POST", `${at}/emergency`, { reason: REASON }, t.jordan.cookie));
    const ack = async () => { const v = body<PolicyReading>(ok(await call("POST", `ws/me/policies/${id}/view`, {}, t.priya.cookie))); ok(await call("POST", "ws/me/acknowledgements", { policyId: id, ver: v.ver, hash: v.hash }, t.priya.cookie)); return v.ver; };
    expect(await ack()).toBe("1.0"); ok(await decide(t.casey, id, "PX-1", "reject")); expect(states(await pol(t.jordan, id))).toEqual(["1.1:Draft"]);
    expect(logged("policy.exception.rejected").at(-1)!.target).toMatch(/Emergency change v1\.0 returned to draft because its retrospective approval was rejected; the draft is now v1\.1/);
    ok(await call("PATCH", at, { name: NAME, body: "Text B.", note: "Rewritten" }, t.jordan.cookie)); await normal(t, id); expect(states(await pol(t.jordan, id))).toEqual(["1.1:Published"]);
    // one number for both texts: the reminders count acknowledgements of the text in force, as My Work does
    stored(id).versions[0].ver = stored(id).ver = "1.0";
    clock += 40 * 86_400_000; await runTick(d, ["policy-acknowledgement"], () => 0);
    const reminded = store.notices.filter((n) => /^Reminder: read and acknowledge policy/.test(n.text)).map((n) => n.userId).sort();
    expect(reminded).toEqual(Object.values(t).map((w) => w.id).sort());
  });
});
