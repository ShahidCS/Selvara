import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { runTick } from "@/server/scheduler";
import type { Deps } from "@/server/types";
import type { Actionable } from "@/lib/actionable";
import type { PolicyReading } from "@/lib/policyReading";
import type { Policy } from "@/server/ws/policies";
import { emergencyNobodyText, nextApprovalLog, nextApprovalNote, nextApprovalText } from "@/lib/policyEmergency";
import { addBusinessDaysIso } from "@/lib/rulesWs";
import { totpAt } from "@/lib/totp";

/* Owner decisions 2026-12-30, through `handle` as /api runs them. (4) While an emergency change of a policy is undecided, the person who published
   it and the people who wrote its text are not named as the approver of the policy's next version and do not approve it, unless nobody else in the
   company could. (2) An emergency change nobody could decide now is accepted, with a warning before and after. Synthetic people and company only. */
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
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
interface Who { id: string; email: string; cookie: string }
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await login(email) };
}
const jordan = () => member("jordan@northwind.example", "admin", "Jordan Avery"); const casey = () => member("casey@northwind.example", "admin", "Casey Morgan");
const owen = () => member("owen@northwind.example", "owner", "Owen Hart"); const robin = () => member("robin@northwind.example", "admin", "Robin Vale");
const body = <T,>(r: Res) => r.body as T; const err = (r: Res) => (r.body as { error?: string }).error;
const ok = (r: Res) => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r; };
const logged = (action: string) => store.auditLog.filter((x) => x.action === action).map((x) => x.target);
const post = (w: Who, path: string, b: Record<string, unknown> = {}) => call("POST", `ws/policies/${path}`, b, w.cookie);
const read = async (w: Who, id: string) => body<PolicyReading>(ok(await post(w, `${id}/review`)));
const approve = async (w: Who, id: string) => post(w, `${id}/approve`, { reason: "Reviewed with the security team", hash: (await read(w, id)).hash });
type Sent = Policy & { nextApproval: { change: string; people: string[]; sole: boolean } | null; emergencyNotes: { publish: string | null; waiting: Record<string, string> } };
const pol = async (w: Who, id: string) => body<{ policies: Sent[] }>(ok(await call("GET", "ws/data/policies", {}, w.cookie))).policies.find((p) => p.id === id)!;
const toApprove = async (w: Who) => body<Actionable>(ok(await call("GET", "ws/data/actionable", {}, w.cookie))).tasks.filter((x) => x.kind === "policy-approve");
const create = async (w: Who) => body<{ id: string }>(ok(await call("POST", "ws/policies", { name: NAME, body: "First text.", cycle: 12 }, w.cookie))).id;
const publish = async (w: Who, id: string) => ok(await post(w, `${id}/emergency`, { reason: "Active incident on the estate, act now" }));
const edit = async (w: Who, id: string, text = "Next text.") => ok(await call("PATCH", `ws/policies/${id}`, { name: NAME, body: text, note: "The next version" }, w.cookie));
const drop = (w: Who) => { dir.memberships.find((y) => y.userId === w.id)!.status = "Suspended"; };
/** Jordan owns the policy and wrote the text; Casey published it as emergency change PX-1; Jordan wrote the next version. */
async function undecided() {
  const t = { jordan: await jordan(), casey: await casey() }; const id = await create(t.jordan); await publish(t.casey, id); await edit(t.jordan, id); return { ...t, id };
}
const BLOCK = nextApprovalText("PX-1 (v1.0)");

describe("the next version while an emergency change is undecided", () => {
  it("its publisher is not named as the approver while somebody else could approve, and somebody else is", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const o = await owen();
    const r = await post(j, `${id}/submit`, { approverId: c.id }); expect(r.status).toBe(403); expect(err(r)).toBe(BLOCK);
    expect((await pol(j, id)).nextApproval).toEqual({ change: "PX-1 (v1.0)", people: ["Casey Morgan", "Jordan Avery"], sole: false });
    ok(await post(j, `${id}/submit`, { approverId: o.id })); const again = await post(j, `${id}/approver`, { approverId: c.id }); expect(again.status).toBe(403); expect(err(again)).toBe(BLOCK);
    expect((await read(o, id)).nextNote).toBeUndefined(); ok(await approve(o, id)); expect(logged("policy.approved").at(-1)).not.toMatch(/PX-1/);
  });
  it("nor is somebody who wrote its text, once the policy has another owner", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const o = await owen(); await robin();
    ok(await post(c, `${id}/owner`, { successorId: o.id, reason: "The owner changed teams" })); await edit(o, id, "Written by the new owner."); 
    const p = ws.rows.get(`${ACME}\u0000policy\u0000${id}`)!.data as unknown as Policy; const w = p.versions.at(-1)!; Object.assign(w, { author: "Owen Hart", authorId: o.id, editorIds: [o.id], editors: ["Owen Hart"] });
    const r = await post(o, `${id}/submit`, { approverId: j.id }); expect(r.status).toBe(403); expect(err(r)).toBe(BLOCK);
  });
  it("when nobody else in the company could approve it, they may: the approval window and the audit log say so", async () => {
    const { jordan: j, casey: c, id } = await undecided(); expect((await pol(j, id)).nextApproval).toMatchObject({ sole: true });
    ok(await post(j, `${id}/submit`, { approverId: c.id })); expect(logged("policy.submitted").at(-1)).toContain(nextApprovalLog("Casey Morgan", "PX-1 (v1.0)"));
    expect(await toApprove(c)).toHaveLength(1); expect(await read(c, id)).toMatchObject({ actsAsApprover: true, nextNote: nextApprovalNote("Casey Morgan", "PX-1 (v1.0)") }); expect((await read(c, id)).approveWhy).toBeUndefined();
    ok(await approve(c, id)); expect(logged("policy.approved").at(-1)).toContain(nextApprovalLog("Casey Morgan", "PX-1 (v1.0)"));
    expect((await pol(j, id)).changeLog.at(-1)!.reason).toContain(nextApprovalLog("Casey Morgan", "PX-1 (v1.0)"));
  });
  it("is checked again at the decision: somebody who can approve joined meanwhile, or left", async () => {
    const { jordan: j, casey: c, id } = await undecided(); ok(await post(j, `${id}/submit`, { approverId: c.id })); const o = await owen();
    expect(await toApprove(c)).toEqual([]); expect(await read(c, id)).toMatchObject({ actsAsApprover: true, approveWhy: BLOCK });
    const r = await approve(c, id); expect(r.status).toBe(403); expect(err(r)).toBe(BLOCK); expect((await pol(j, id)).versions.at(-1)!.status).toBe("In review");
    await drop(o); expect(await toApprove(c)).toHaveLength(1); ok(await approve(c, id));
  });
  it("somebody suspended, somebody who left and an admin of another company do not count as somebody else", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const o = await owen(); const r = await robin(); expect((await pol(j, id)).nextApproval).toMatchObject({ sole: false });
    const other = dir.addCompany("contoso", "Contoso Test"); dir.addMember(other, o.id, "admin"); await drop(o); dir.memberships.splice(dir.memberships.findIndex((y) => y.userId === r.id), 1); // Owen is still active in the other company
    expect((await pol(j, id)).nextApproval).toMatchObject({ sole: true }); ok(await post(j, `${id}/submit`, { approverId: c.id })); ok(await approve(c, id));
  });
  it("they can still send the version back, and it ends when the emergency change is decided", async () => {
    const { jordan: j, casey: c, id } = await undecided(); ok(await post(j, `${id}/submit`, { approverId: c.id })); const o = await owen();
    ok(await post(c, `${id}/return`, { reason: "The scope needs another line", hash: (await read(c, id)).hash }));
    const x = body<PolicyReading>(ok(await post(o, `${id}/exceptions/PX-1/review`))); ok(await post(o, `${id}/exceptions/PX-1`, { decision: "approve", reason: "Checked against the incident record", hash: x.hash }));
    expect((await pol(j, id)).nextApproval).toBeNull(); ok(await post(j, `${id}/submit`, { approverId: c.id })); ok(await approve(c, id));
  });
  it("a delegate who published it does not approve for the named approver", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const o = await owen(); ok(await post(j, `${id}/submit`, { approverId: o.id }));
    const token = body<{ token: string }>(await call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await code(o.email) }, o.cookie)).token;
    ok(await call("POST", "ws/delegations", { toId: c.id, days: 3, reason: "Annual leave week", stepUp: token }, o.cookie));
    expect(await toApprove(c)).toEqual([]); const r = await approve(c, id); expect(r.status).toBe(403); expect(err(r)).toBe(BLOCK); ok(await approve(o, id));
  });
  it("applies when the approver of an approved version is changed", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const o = await owen(); const r2 = await robin(); ok(await post(j, `${id}/submit`, { approverId: o.id })); ok(await approve(o, id));
    const r = await post(r2, `${id}/approver-change`, { approverId: c.id, reason: "The approver left the team" }); expect(r.status).toBe(403); expect(err(r)).toBe(BLOCK);
    expect((await pol(j, id)).nextApproval).toMatchObject({ sole: false });
  });
  it("on the Regulated plan only those who may approve there count as somebody else", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); const o = await owen(); const c = await casey(); const id = await create(o); await publish(c, id); await edit(o, id);
    expect((await pol(o, id)).nextApproval).toMatchObject({ sole: true }); const lead = await member("noor@northwind.example", "owner", "Noor Salem"); expect((await pol(o, id)).nextApproval).toMatchObject({ sole: false }); expect(lead.id).toBeTruthy();
  });
  it("on the Regulated plan a Compliance Lead of another role, who approves no policy, does not count as somebody else", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); const o = await owen(); const c = await casey(); const lee = await member("lee@northwind.example", "owner", "Lee Park"); const n = await member("noor@northwind.example", "analyst", "Noor Salem");
    dir.memberships.find((y) => y.userId === n.id)!.duties = ["compliance_lead"]; const id = await create(o); await publish(c, id); // Owen wrote the change; Lee owns the policy now and wrote the next version
    ok(await post(c, `${id}/owner`, { successorId: lee.id, reason: "The owner changed teams" })); await edit(lee, id, "Written by the new owner.");
    const w = (ws.rows.get(`${ACME}\u0000policy\u0000${id}`)!.data as unknown as Policy).versions.at(-1)!; Object.assign(w, { author: "Lee Park", authorId: lee.id, lastEditor: "Lee Park", lastEditorId: lee.id, editorIds: [lee.id], editors: ["Lee Park"] });
    expect((await pol(lee, id)).nextApproval).toMatchObject({ sole: true }); expect((await post(lee, `${id}/submit`, { approverId: n.id })).status).toBe(400);
    ok(await post(lee, `${id}/submit`, { approverId: o.id })); expect(await toApprove(o)).toHaveLength(1); ok(await approve(o, id));
  });
  it("whoever submitted an earlier try of the draft does not count as the one who submits it now", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const r = await robin(); const o = await owen();
    ok(await post(j, `${id}/submit`, { approverId: r.id })); ok(await post(j, `${id}/return`, { reason: "The scope needs another line" })); expect((await pol(j, id)).versions.at(-1)!.submittedById).toBe(j.id);
    const p = ws.rows.get(`${ACME}\u0000policy\u0000${id}`)!.data as unknown as Policy; p.versions.at(-1)!.submittedById = o.id; await drop(r); // the draft came back from another owner's submission
    expect((await pol(j, id)).nextApproval).toMatchObject({ sole: false }); expect(err(await post(j, `${id}/submit`, { approverId: c.id }))).toBe(BLOCK);
  });
});

describe("the reminder of a review whose approver may not approve it now", () => {
  const remind = async () => { clock += 13 * 3_600_000; await runTick(d, ["approval-reminders"]); }; const told = (w: Who, re: RegExp) => store.notices.filter((n) => n.userId === w.id && re.test(n.text)).map((n) => n.text);
  it("goes to nobody: the policy's owner is told to name another approver, once, and not why", async () => {
    const { jordan: j, casey: c, id } = await undecided(); ok(await post(j, `${id}/submit`, { approverId: c.id })); await owen(); await remind(); await remind();
    expect(told(c, /^Reminder:/)).toEqual([]); expect(told(j, /can no longer decide/)).toEqual([expect.stringMatching(/^Casey Morgan can no longer decide ".*"\. The policy's owner names another approver on the policy's page\.$/)]);
    expect(logged("approval.reminder.sent")[0]).toContain("0 approvers reminded");
  });
  it("goes to the named approver, not to a delegate who published the change", async () => {
    const { jordan: j, casey: c, id } = await undecided(); const o = await owen(); ok(await post(j, `${id}/submit`, { approverId: o.id }));
    const token = body<{ token: string }>(await call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await code(o.email) }, o.cookie)).token;
    ok(await call("POST", "ws/delegations", { toId: c.id, days: 3, reason: "Annual leave week", stepUp: token }, o.cookie)); await remind();
    expect(told(o, /^Reminder:/)).toHaveLength(1); expect(told(c, /^Reminder:/)).toEqual([]); expect(told(j, /can no longer decide/)).toEqual([]);
  });
  it("goes to the publisher when nobody else could approve it", async () => {
    const { jordan: j, casey: c, id } = await undecided(); ok(await post(j, `${id}/submit`, { approverId: c.id })); await remind(); expect(told(c, /^Reminder:/)).toHaveLength(1); expect(told(j, /can no longer decide/)).toEqual([]);
  });
});

describe("an emergency change nobody could decide now", () => {
  it("says that a change nobody decides in time sends the next version through the normal approval, as the server then does", async () => {
    const j = await jordan(); const id = await create(j); const { warning } = body<{ warning: string }>(await publish(j, id)); expect(warning).toMatch(/taken out of force, and the next version then needs the normal approval/);
    clock += 12 * 86400_000; j.cookie = await login(j.email); expect(err(await post(j, `${id}/emergency`, { reason: "Active incident on the estate, act now" }))).toMatch(/needs the normal approval/);
  });
  it("is accepted with a warning before and after, and the audit log says so", async () => {
    const j = await jordan(); const id = await create(j); const before = (await pol(j, id)).emergencyNotes; const due = addBusinessDaysIso(clock, 5);
    expect(before).toEqual({ publish: emergencyNobodyText({ dueBy: due, regulated: false }), waiting: {} });
    expect(body<{ exId: string; dueBy: string; warning?: string }>(await publish(j, id))).toEqual({ exId: "PX-1", dueBy: due, warning: emergencyNobodyText({ dueBy: due, regulated: false, change: "PX-1 (v1.0)" }) });
    expect((await pol(j, id)).emergencyNotes.waiting).toEqual({ "PX-1": emergencyNobodyText({ dueBy: due, regulated: false, change: "PX-1 (v1.0)" }) });
    expect(logged("policy.emergency.published").at(-1)).toMatch(/nobody in the company can decide it now/);
    const c = await casey(); expect((await pol(j, id)).emergencyNotes.waiting).toEqual({}); // somebody who can decide joined
    const x = body<PolicyReading>(ok(await post(c, `${id}/exceptions/PX-1/review`))); ok(await post(c, `${id}/exceptions/PX-1`, { decision: "approve", reason: "Checked against the incident record", hash: x.hash }));
  });
  it("has no warning when somebody could decide it", async () => {
    const j = await jordan(); await casey(); const id = await create(j); expect((await pol(j, id)).emergencyNotes).toEqual({ publish: null, waiting: {} });
    expect(body(await publish(j, id))).not.toHaveProperty("warning"); expect(logged("policy.emergency.published").at(-1)).not.toMatch(/nobody/);
  });
  it("counts the people who wrote the text, and on the Regulated plan names who is needed there", async () => {
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} }); const o = await owen(); const c = await casey(); const j = await jordan(); expect(j.id).toBeTruthy(); const id = await create(o); // two admins, and the only owner wrote it
    expect((await pol(c, id)).emergencyNotes.publish).toMatch(/owner or Compliance Lead/); expect(body<{ warning?: string }>(await publish(c, id)).warning).toMatch(/Compliance Lead duty/);
  });
});
