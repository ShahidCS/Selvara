import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { runTick } from "@/server/scheduler";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { contractorBlock, contractorState, CONTRACTOR_IS_MEMBER, SPONSOR_MSG } from "@/lib/contractors";
import { suspendBlock } from "@/lib/suspension";

/* BP-017 (contractor details), BP-019 (offboarding covers all the work a person holds) and BP-028 (Suspend and Resume) through `handle`, against
   the in-memory stand-ins. SCIM, the leavers check and agents have theirs in scim, ws-group7 and ws-group6. Synthetic people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let ACME = ""; let OTHER = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); files = new MemoryFileStore();
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("other-co", "Other Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
/** WS1: a step-up with the person's authenticator app (password and a fresh code), for one delegation change. */
const stepUp = async (email: string, cookie: string, purpose: string) => body<{ token: string }>(await call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: await code(email) }, cookie)).token;

type Row = { id: string; name: string; status: string; suspended?: { at: number; reason: string } };
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const alex = await member("alex@acme.example", "admin", "Alex Rivera");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  dir.memberships.find((m) => m.tenantId === ACME && m.userId === alex.id)!.designation = "owner";
  return { jordan, casey, alex, priya };
}
const DAY = 86_400_000;
const WHY = "Unusual sign-ins are being checked";
const err = (r: Res) => [r.status, body<{ error: string }>(r).error];
const suspend = (id: string, cookie: string, reason = WHY) => call("POST", `ws/members/${id}/suspend`, { reason }, cookie);
const resume = (id: string, cookie: string, reason = "The check found nothing wrong") => call("POST", `ws/members/${id}/resume`, { reason }, cookie);
const statusIn = (company: string, id: string) => dir.memberships.find((m) => m.tenantId === company && m.userId === id)!.status;
const told = (id: string) => store.notices.filter((n) => n.userId === id).map((n) => n.text);
const sys = () => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const put = (kind: string, id: string, data: object) => d.ws.tx(sys(), clock, (t) => t.insert(kind, id, data));
const get = async <T,>(kind: string, id: string) => (await d.ws.tx(sys(), clock, (t) => t.get<T>(kind, id)))?.data;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("BP-028: suspending a member", () => {
  it("one admin, with a reason, at once; never oneself, the Company Owner, the last admin or someone not active; only a company admin", async () => {
    const { jordan, casey, alex, priya } = await team();
    expect(err(await suspend(jordan.id, priya.cookie))[0]).toBe(403);
    expect(err(await suspend(priya.id, jordan.cookie, "short"))).toEqual([400, "Give a reason of at least 10 characters."]);
    expect(err(await suspend(jordan.id, jordan.cookie))).toEqual([403, "Segregation of duties: you cannot suspend yourself."]);
    expect(err(await suspend(alex.id, jordan.cookie))[1]).toMatch(/^The Company Owner cannot be suspended/);
    const other = await member("cam@other.example", "admin", "Cam Ortiz", OTHER);
    expect((await suspend(priya.id, other.cookie)).status).toBe(404); // another company
    expect(suspendBlock({ self: false, status: "Active", owner: false, lastAdmin: true, reason: WHY })).toBe("The last remaining admin cannot be suspended.");
    expect((await suspend(priya.id, jordan.cookie)).status).toBe(200);
    expect(statusIn(ACME, priya.id)).toBe("Suspended");
    expect(log("member.suspended")[0].target).toBe(`Priya Nair; reason: ${WHY}`);
    expect(err(await suspend(priya.id, casey.cookie))).toEqual([400, "This member is already suspended."]);
    const row = body<Row[]>(await call("GET", "team/members", {}, jordan.cookie)).find((x) => x.id === priya.id)!;
    expect(row).toMatchObject({ status: "Suspended", suspended: { at: expect.any(Number), reason: WHY } });
    expect(body<{ people: Row[] }>(await call("GET", "ws/data/people", {}, jordan.cookie)).people.find((x) => x.id === priya.id)!.suspended!.reason).toBe(WHY);
  });
  it("the directory refuses the last admin and the owner itself, whatever the route checked", async () => {
    const { jordan, casey, alex } = await team(); const e = { at: clock, actor: "test", action: "x", target: "x", cat: "Access", space: "ws", ip: "" } as const;
    expect(await dir.suspendMember(ACME, jordan.id, alex.id, WHY, clock, e)).toBe("owner");
    const lone = await member("lone@other.example", "admin", "Lone Admin", OTHER);
    dir.memberships.find((m) => m.userId === lone.id)!.designation = null; // the stand-in names a company's first admin its owner
    expect(await dir.suspendMember(OTHER, lone.id, lone.id, WHY, clock, e)).toBe("last-admin");
    expect(await dir.suspendMember(ACME, jordan.id, lone.id, WHY, clock, e)).toBe("not-active");
    expect(casey.id).toBeTruthy();
  });
  it("ends the sessions and refuses new sign-ins to this company; another company is untouched", async () => {
    const { jordan, priya } = await team(); dir.addMember(OTHER, priya.id, "employee");
    expect((await suspend(priya.id, jordan.cookie)).status).toBe(200);
    expect((await call("GET", "auth/session", {}, priya.cookie)).status).toBe(401);
    const st = body<{ ticket: string }>(await call("POST", "auth/sign-in", { email: "priya@acme.example", password: PW }));
    const v = await call("POST", "auth/sign-in/verify", { ticket: st.ticket, code: await code("priya@acme.example") });
    expect(v.status).toBe(200); expect(statusIn(OTHER, priya.id)).toBe("Active");
    const cookie = v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
    expect(body<{ company?: { id: string }; companies?: { id: string }[] }>(await call("GET", "auth/session", {}, cookie))).not.toMatchObject({ company: { id: ACME } });
    expect(JSON.stringify((await call("GET", "auth/session", {}, cookie)).body)).not.toContain("Acme Test Co");
    expect((await call("POST", "auth/company", { id: ACME, tenantId: ACME, companyId: ACME }, cookie)).status).not.toBe(200);
  });
  it("with no other company, the person cannot sign in at all", async () => {
    const { jordan, priya } = await team(); await suspend(priya.id, jordan.cookie);
    const st = await call("POST", "auth/sign-in", { email: "priya@acme.example", password: PW });
    const ticket = body<{ ticket?: string }>(st).ticket;
    const v = ticket ? await call("POST", "auth/sign-in/verify", { ticket, code: await code("priya@acme.example") }) : st;
    expect(v.status).not.toBe(200);
  });
  it("ends delegations to and from the person and tells the other side; they are not given back", async () => {
    const { jordan, casey, alex } = await team();
    await put("delegation", "DG-1", { id: "DG-1", from: "Casey Morgan", fromId: casey.id, to: "Alex Rivera", toId: alex.id, reason: "Annual leave week", createdAt: clock, until: clock + 5 * DAY, revokedAt: null });
    await put("delegation", "DG-2", { id: "DG-2", from: "Jordan Avery", fromId: jordan.id, to: "Casey Morgan", toId: casey.id, reason: "Annual leave week", createdAt: clock, until: clock + 5 * DAY, revokedAt: null });
    expect((await suspend(casey.id, jordan.cookie)).status).toBe(200);
    for (const id of ["DG-1", "DG-2"]) expect((await get<{ revokedAt: number | null }>("delegation", id))!.revokedAt).toBeTruthy();
    expect(log("delegation.revoked").map((x) => x.target)).toEqual([expect.stringContaining("ended by a suspension"), expect.stringContaining("ended by a suspension")]);
    expect(told(alex.id).some((x) => /Casey Morgan was suspended/.test(x))).toBe(true);
    expect((await call("POST", "ws/delegations", { toId: casey.id, days: 3, reason: "Annual leave week", stepUp: await stepUp("jordan@acme.example", jordan.cookie, "delegation:create") }, jordan.cookie)).status).toBe(400);
  });
  it("moves no work, and an invitation never ends it", async () => {
    const { jordan, priya } = await team();
    await put("control", "CTL-1", { id: "CTL-1", owner: "Priya Nair", ownerId: priya.id });
    await suspend(priya.id, jordan.cookie);
    expect((await get<{ ownerId: string }>("control", "CTL-1"))!.ownerId).toBe(priya.id);
    expect(err(await call("POST", "team/invitations", { email: "priya@acme.example", role: "employee" }, jordan.cookie))).toEqual([409, "That person's membership is suspended. Resume it under Members instead of inviting them again."]);
    const e = { at: clock, actor: "test", action: "x", target: "x", cat: "Access", space: "ws", ip: "" } as const;
    const inv = (await dir.createInvitation(ACME, jordan.id, { email: "priya@acme.example", role: "employee", tokenHash: "h" }, clock, e))!;
    expect(await dir.acceptInvitation(ACME, priya.id, inv, clock, e)).toBe(false);
    expect(await dir.provisionMember(ACME, priya.id, clock, e)).toBe("already");
    expect(statusIn(ACME, priya.id)).toBe("Suspended");
  });
  it("a suspended person can be offboarded", async () => {
    const { jordan, priya } = await team(); await suspend(priya.id, jordan.cookie);
    expect((await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: jordan.id }, jordan.cookie)).status).toBe(200);
    expect(statusIn(ACME, priya.id)).toBe("Removed");
  });
});

describe("offboarding a privileged person", () => {
  it("is refused at the decision, before the vote, when the person to receive the work can no longer take it", async () => {
    const { jordan, casey, alex } = await team(); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    await call("POST", "me/reauth", { password: PW }, jordan.cookie);
    const asked = await call("POST", `ws/people/${casey.id}/offboard`, { transferToId: owen.id }, jordan.cookie); expect(asked.status).toBe(202); const id = body<{ id: string }>(asked).id;
    await suspend(owen.id, jordan.cookie);
    const approve = () => call("POST", `ws/approvals/${id}/approve`, { reason: "Checked against the request" }, alex.cookie);
    expect(err(await approve())).toEqual([409, "Owen Hart was to receive the work and is no longer an active admin or owner. Reject this request and ask again with another person."]);
    const kept = await d.ws.tx(sys(), clock, (t) => t.approval(id, ["offboard"])); expect([kept!.status, kept!.votes.length, statusIn(ACME, casey.id)]).toEqual(["Pending", 0, "Active"]);
    const row = dir.memberships.find((m) => m.userId === owen.id)!; Object.assign(row, { status: "Active", role: "employee" }); expect((await approve()).status).toBe(409);
    row.role = "owner"; expect((await approve()).status).toBe(200); expect(statusIn(ACME, casey.id)).toBe("Removed");
  });
});

describe("BP-028: resuming", () => {
  it("one admin with a reason for a person without privileged access", async () => {
    const { jordan, priya } = await team();
    expect(err(await resume(priya.id, jordan.cookie))).toEqual([400, "This member is not suspended."]);
    await suspend(priya.id, jordan.cookie);
    expect(err(await resume(priya.id, jordan.cookie, "ok"))[0]).toBe(400);
    expect((await resume(priya.id, jordan.cookie)).body).toEqual({ pending: false });
    expect(statusIn(ACME, priya.id)).toBe("Active"); expect(log("member.resumed")).toHaveLength(1);
  });
  it("a second admin for a person with privileged access: an admin, or anyone holding an admin-level grant", async () => {
    const { jordan, casey, alex, priya } = await team();
    await suspend(casey.id, jordan.cookie);
    const r = body<{ pending: boolean; id: string }>(await resume(casey.id, jordan.cookie)); expect(r.pending).toBe(true); expect(statusIn(ACME, casey.id)).toBe("Suspended");
    expect(err(await resume(casey.id, alex.cookie))).toEqual([400, "Resuming this member is already awaiting approval."]);
    expect((await call("POST", `team/approvals/${r.id}/approve`, { reason: "Checked with the security team" }, jordan.cookie)).status).toBe(403); // the requester
    expect((await call("POST", `team/approvals/${r.id}/approve`, { reason: "Checked with the security team" }, alex.cookie)).status).toBe(200);
    expect(dir.memberships.find((m) => m.tenantId === ACME && m.userId === casey.id)).toMatchObject({ status: "Active", role: "admin" });
    await put("grant", "G-1", { id: "G-1", userId: priya.id, user: "Priya Nair", system: "Production", level: "Admin", status: "Active", granted: "2027-01-01" });
    await suspend(priya.id, jordan.cookie);
    expect((await resume(priya.id, jordan.cookie)).status).toBe(202); expect(statusIn(ACME, priya.id)).toBe("Suspended");
  });
  it("is refused when no second admin exists", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    await suspend(casey.id, jordan.cookie);
    const r = await resume(casey.id, jordan.cookie); expect(r.status).toBe(409); expect(err(r)[1]).toMatch(/^No other company admin can approve this/);
  });
  it("reminds the admins once after 14 days", async () => {
    const { jordan, casey, priya } = await team(); clock = Date.UTC(2027, 0, 15, 8, 0); const c = (await member("dana@acme.example", "admin", "Dana Fox")).cookie; await suspend(priya.id, c); const t0 = clock;
    clock = t0 + 13 * DAY; await runTick(d, ["suspended-members"]); expect(log("member.suspended.reminder")).toHaveLength(0);
    clock = t0 + 14 * DAY + 60_000; await runTick(d, ["suspended-members"]); clock += DAY; await runTick(d, ["suspended-members"]);
    expect(log("member.suspended.reminder")).toHaveLength(1);
    for (const x of [jordan, casey]) expect(told(x.id).filter((y) => /Priya Nair has been suspended since/.test(y))).toHaveLength(1);
    expect(statusIn(ACME, priya.id)).toBe("Suspended");
  });
});

describe("BP-019: offboarding covers the rest of the work a person holds", () => {
  const ev = (id: string, reviewer: { id: string; name: string }, by: string) => ({ id, name: `Export ${id}`, ver: 1, byId: by, by: "x", history: [], attachments: [], controls: [], review: { status: "Pending review" }, reviewer: { userId: reviewer.id, name: reviewer.name, at: "", by: "", byId: "" } });
  const er = (id: string, assignee: { id: string }, requesterId: string, status = "Open") => ({ id, title: `Evidence for ${id}`, controlId: null, fw: null, ref: null, requester: "Req", requesterId, assignee: "Priya Nair", assigneeId: assignee.id, due: "2027-02-01", dueAt: clock + 9 * DAY, instructions: "", types: [], status, evidenceIds: [], drafts: [{ id: "f", name: "a.pdf", path: `t/${id}` }], submissions: [], rejection: null, cancelled: null, events: [], notified: { reminder: 1, overdue: null } });
  async function seeded() {
    const t = await team(); const { jordan, casey, priya } = t; const p = { id: priya.id, name: "Priya Nair" };
    const fields = { name: "Payroll" };
    await put("ropa", "RA-1", { id: "RA-1", status: "Approved", ver: 1, current: fields, ownerId: priya.id, owner: "Priya Nair", draft: null });
    await put("ropa", "RA-2", { id: "RA-2", status: "Retired", ver: 1, current: fields, ownerId: priya.id, owner: "Priya Nair", draft: null });
    await put("evidence-request", "ER-1", er("ER-1", priya, casey.id));
    await put("evidence-request", "ER-2", er("ER-2", priya, jordan.id)); // Jordan, who receives the work, asked for it
    await put("evidence-request", "ER-3", er("ER-3", priya, casey.id, "Submitted"));
    await put("audit", "AUD-1", { id: "AUD-1", stage: "Fieldwork", pbc: [{ id: "PBC-1", item: "Policy set", owner: "Priya Nair", ownerId: priya.id, status: "Requested" }, { id: "PBC-2", item: "Old", owner: "Priya Nair", ownerId: priya.id, status: "Received" }] });
    await put("audit", "AUD-2", { id: "AUD-2", stage: "Complete", pbc: [{ id: "PBC-3", item: "Old", owner: "Priya Nair", ownerId: priya.id, status: "Outstanding" }] });
    await put("evidence", "EV-1", ev("EV-1", p, casey.id)); await put("evidence", "EV-2", ev("EV-2", p, jordan.id)); // Jordan collected EV-2
    await put("contractor", "PP-9", { id: "PP-9", name: "Grace Lin", role: "x", dept: "x", contractor: true, email: "grace@partner.example", company: "Partner", sponsorId: priya.id, sponsor: "Priya Nair", endDate: "2027-06-01" });
    return t;
  }
  it("shows counts per kind before confirming, to an admin or owner only, and moves each as its own rules say", async () => {
    const { jordan, casey, priya } = await seeded();
    expect((await call("GET", `ws/people/${jordan.id}/offboard`, {}, priya.cookie)).status).toBe(403);
    expect((await call("GET", `ws/people/${priya.id}/offboard`, {}, jordan.cookie)).body).toMatchObject({ controls: 0, ropa: 1, evidenceRequests: 2, auditItems: 1, reviews: 2, contractors: 1 });
    expect((await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: jordan.id }, jordan.cookie)).status).toBe(200);
    // RoPA: a draft for approval, the version in force unchanged; the person who offboarded is an editor, so never its approver
    expect(await get("ropa", "RA-1")).toMatchObject({ ownerId: priya.id, ver: 1, draft: { ownerId: jordan.id, owner: "Jordan Avery", editorIds: [jordan.id], fields: { name: "Payroll" } } });
    expect(await get("ropa", "RA-2")).toMatchObject({ draft: null });
    // evidence requests: reassigned with the due date kept and unsubmitted files dropped; nobody is asked by themselves; a submitted one waits
    expect(await get("evidence-request", "ER-1")).toMatchObject({ assigneeId: jordan.id, assignee: "Jordan Avery", due: "2027-02-01", drafts: [], notified: { reminder: null } });
    expect(await get("evidence-request", "ER-2")).toMatchObject({ assigneeId: priya.id }); expect(told(jordan.id).some((x) => /cannot answer Evidence for ER-2\. Reassign/.test(x))).toBe(true);
    expect(await get("evidence-request", "ER-3")).toMatchObject({ assigneeId: priya.id, status: "Submitted" });
    expect(told(casey.id).some((x) => /ER-1/.test(x))).toBe(true);
    expect((await get<{ pbc: { ownerId: string }[] }>("audit", "AUD-1"))!.pbc.map((x) => x.ownerId)).toEqual([jordan.id, priya.id]);
    expect((await get<{ pbc: { ownerId: string }[] }>("audit", "AUD-2"))!.pbc[0].ownerId).toBe(priya.id);
    // a review goes only to someone who may review it
    expect((await get<{ reviewer?: { userId: string } }>("evidence", "EV-1"))!.reviewer!.userId).toBe(jordan.id);
    expect((await get<{ reviewer?: unknown }>("evidence", "EV-2"))!.reviewer).toBeUndefined();
    expect(await get("contractor", "PP-9")).toMatchObject({ sponsorId: jordan.id, sponsor: "Jordan Avery" });
    expect(log("evidence.request.reassigned")).toHaveLength(1); expect(log("ropa.draft.saved")).toHaveLength(1);
  });
  it("closes a waiting RoPA version that names the leaver, so it can never apply, and tells who submitted it", async () => {
    const { jordan, casey, priya } = await team();
    const draft = { fields: { name: "Payroll" }, ownerId: priya.id, owner: "Priya Nair", editorIds: [casey.id], editors: ["Casey Morgan"], savedAt: clock };
    await put("ropa", "RA-1", { id: "RA-1", status: "Draft", ver: 0, current: null, ownerId: null, owner: null, draft });
    const a = await d.ws.tx({ id: casey.id, name: "Casey Morgan", role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.request({ kind: "ropa.version", title: "RoPA RA-1", subject: "RA-1", payload: { id: "RA-1", v: 1 }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: DAY }));
    await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: jordan.id }, jordan.cookie);
    expect((await d.ws.tx(sys(), clock, (t) => t.approval(a.id, ["ropa.version"])))!.status).toBe("Rejected");
    expect(await get("ropa", "RA-1")).toMatchObject({ draft: { ownerId: jordan.id, editorIds: [casey.id, jordan.id] } });
    expect(told(casey.id).some((x) => /Submit it again/.test(x))).toBe(true);
  });
});

describe("BP-028: who sees why", () => {
  it("only company admins read the reason of a suspension on People, not a Process Owner or an Internal Auditor", async () => {
    const { jordan, priya } = await team(); const owen = await member("owen@acme.example", "owner", "Owen Hart"); const ivy = await member("ivy@acme.example", "analyst", "Ivy Cole");
    dir.memberships.find((m) => m.userId === ivy.id)!.duties = ["internal_auditor"];
    await suspend(priya.id, jordan.cookie);
    for (const x of [owen, ivy]) {
      const r = await call("GET", "ws/data/people", {}, x.cookie); expect(r.status).toBe(200); expect(JSON.stringify(r.body)).not.toContain(WHY);
      expect(body<{ people: Row[] }>(r).people.find((p) => p.id === priya.id)!.suspended).toEqual({ at: expect.any(Number) });
    }
  });
});

describe("BP-017: contractors", () => {
  const good = (sponsorId: string, x: object = {}) => ({ name: "Grace Lin", role: "GRC Lead", dept: "External", email: "Grace@partner.example", company: "Partner Consulting", sponsorId, endDate: isoDay(clock + 60 * DAY), ...x });
  const add = (b: object, cookie: string) => call("POST", "ws/people/contractors", b as Record<string, unknown>, cookie);
  it("asks for a unique work email, a company or vendor, an active sponsor and an end date", async () => {
    const { jordan, priya } = await team();
    expect(err(await add({ name: "Grace Lin" }, jordan.cookie))).toEqual([400, "Enter the contractor's work email."]);
    expect(err(await add(good(priya.id, { company: "" }), jordan.cookie))[1]).toMatch(/^Enter the company/);
    expect(err(await add(good("nobody"), jordan.cookie))[1]).toMatch(/^Choose a sponsor/);
    expect(err(await add(good(priya.id, { endDate: isoDay(clock - DAY) }), jordan.cookie))[1]).toBe("The end date must be today or later.");
    expect(contractorBlock({ email: "a@b.example", company: "Ab", sponsorId: "x", endDate: "2027-02-30" }, "2027-01-01")!.field).toBe("endDate");
    expect(err(await add(good(priya.id, { email: "Priya@acme.example" }), jordan.cookie))).toEqual([409, "This email already belongs to a member or an active contractor."]);
    expect(err(await add(good(priya.id, { vendorId: "V-404" }), jordan.cookie))[1]).toMatch(/^Choose a vendor/);
    await put("vendor", "V-1", { id: "V-1", name: "Northwind Hosting" });
    const made = await add(good(priya.id, { vendorId: "V-1", company: "" }), jordan.cookie); expect(made.status).toBe(200);
    expect(await get("contractor", body<{ id: string }>(made).id)).toMatchObject({ email: "grace@partner.example", company: "Northwind Hosting", vendorId: "V-1", sponsor: "Priya Nair" });
    expect((await add(good(priya.id), jordan.cookie)).status).toBe(409); // an active contractor's address
    expect(told(priya.id).some((x) => /^You are the sponsor of the contractor Grace Lin/.test(x))).toBe(true);
    expect((await add(good(priya.id, { email: "other@partner.example" }), priya.cookie)).status).toBe(403);
  });
  it("a sponsor is one of the company's own people, not an outside role", async () => {
    const { jordan, priya } = await team();
    for (const role of ["auditor", "vendor", "viewer"]) { const x = await member(`${role}@outside.example`, role, `Outside ${role}`); expect(err(await add(good(x.id), jordan.cookie))).toEqual([400, SPONSOR_MSG]); }
    expect((await add(good(priya.id), jordan.cookie)).status).toBe(200);
  });
  it("a record whose address now belongs to a member can still be extended; one being completed says what to do", async () => {
    const { jordan, priya } = await team(); const at = (id: string, x: object) => call("POST", `ws/people/contractors/${id}`, good(priya.id, x) as Record<string, unknown>, jordan.cookie);
    const base = { role: "x", dept: "x", contractor: true, addedBy: "x", addedAt: 1 };
    await put("contractor", "PP-1", { id: "PP-1", name: "Priya Nair", ...base, email: "priya@acme.example", company: "Partner", sponsorId: jordan.id, sponsor: "Jordan Avery", endDate: isoDay(clock) });
    await put("contractor", "PP-2", { id: "PP-2", name: "Casey Morgan", ...base });
    expect((await at("PP-1", { email: "priya@acme.example" })).status).toBe(200);
    expect(err(await at("PP-2", { email: "casey@acme.example" }))).toEqual([409, CONTRACTOR_IS_MEMBER]);
  });
  it("a contractor added before is shown as missing details and can be completed, extended and offboarded", async () => {
    const { jordan, priya } = await team();
    await put("contractor", "PP-1", { id: "PP-1", name: "Sam Old", role: "Contractor", dept: "External", contractor: true, addedBy: "x", addedAt: 1 });
    const row = async () => body<{ people: { id: string; details?: Record<string, string> }[] }>(await call("GET", "ws/data/people", {}, jordan.cookie)).people.find((x) => x.id === "PP-1")!;
    expect(contractorState((await row()).details!, isoDay(clock))).toEqual({ detailsMissing: true, ended: false });
    const save = (x: object = {}, cookie = jordan.cookie) => call("POST", "ws/people/contractors/PP-1", good(priya.id, { email: "sam@partner.example", ...x }) as Record<string, unknown>, cookie);
    expect((await save({}, priya.cookie)).status).toBe(403);
    expect((await save()).status).toBe(200); expect((await save({ endDate: isoDay(clock + 90 * DAY) })).status).toBe(200); // the same address is theirs
    expect(contractorState((await row()).details!, isoDay(clock))).toEqual({ detailsMissing: false, ended: false });
    expect(log("contractor.updated")).toHaveLength(2);
    expect((await call("POST", "ws/people/PP-1/offboard", { transferToId: jordan.id }, jordan.cookie)).status).toBe(200);
    expect(await get("contractor-left", "PP-1")).toMatchObject({ id: "PP-1", email: "sam@partner.example", leftAt: expect.any(Number) });
  });
  it("BP-028: while the sponsor is suspended the company admins get the notices instead, with the reason", async () => {
    const { jordan, casey, priya } = await team(); const T = clock; expect((await suspend(priya.id, jordan.cookie)).status).toBe(200);
    await put("contractor", "PP-1", { id: "PP-1", name: "Sam Old", role: "x", dept: "x", contractor: true, email: "sam@partner.example", company: "Partner", sponsorId: priya.id, sponsor: "Priya Nair", endDate: isoDay(T + 10 * DAY) });
    await runTick(d, ["contractor-ends"]); const about = (id: string) => told(id).filter((x) => x.startsWith("Sam Old's engagement"));
    expect(about(priya.id)).toEqual([]);
    for (const a of [jordan, casey]) expect(about(a.id)).toEqual([`Sam Old's engagement (Partner) ends on ${isoDay(T + 10 * DAY)}. Offboard them then, or ask an admin or owner to set a new end date. You are told because their sponsor, Priya Nair, is not an active member now.`]);
  });
  it("tells the sponsor 14 days before and on the day, flags one still active after it to the admins, and removes nobody", async () => {
    const { jordan, priya } = await team(); clock = Date.UTC(2027, 0, 15, 8, 0); const T = clock;
    await put("contractor", "PP-1", { id: "PP-1", name: "Sam Old", role: "x", dept: "x", contractor: true, email: "sam@partner.example", company: "Partner", sponsorId: priya.id, sponsor: "Priya Nair", endDate: isoDay(T + 20 * DAY) });
    await put("contractor", "PP-2", { id: "PP-2", name: "No Details", role: "x", dept: "x", contractor: true });
    const run = async (days: number) => { clock = T + days * DAY; await runTick(d, ["contractor-ends"]); };
    const mine = (id: string) => told(id).filter((x) => x.startsWith("Sam Old's engagement"));
    await run(5); expect(mine(priya.id)).toHaveLength(0);
    await run(6); await run(7); expect(mine(priya.id)).toEqual([expect.stringContaining("ends on")]);
    expect(store.notices.find((n) => n.userId === priya.id && n.text.startsWith("Sam Old"))!.link ?? null).toBeNull(); // a Member cannot open People
    await run(20); expect(mine(priya.id)).toHaveLength(2); expect(mine(jordan.id)).toHaveLength(0);
    await run(21); await run(22); expect(mine(priya.id)).toHaveLength(3); expect(mine(jordan.id)).toEqual([expect.stringContaining("still active")]);
    expect(store.notices.find((n) => n.userId === jordan.id && n.text.startsWith("Sam Old"))!.link).toBe("/ws/people/PP-1");
    expect(contractorState((await get("contractor", "PP-1"))!, isoDay(clock)).ended).toBe(true);
  });
});
