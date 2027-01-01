import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, WS_LIST_LIMIT } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { COMMITTEE_KINDS } from "@/lib/duties";
import { AUDITOR_NOT_DECIDER_WHY, NOT_ELIGIBLE_WHY, NOT_ON_COMMITTEE_WHY } from "@/lib/rules";
import { FOUR_EYES_DECIDED_IN, RISK_DECIDE_NOT_APPROVED, RISK_EDIT_ACCEPT_PENDING, riskNoDeciderText } from "@/lib/rulesWs";
import { IMPORT_WAITING_NOTE, type ImportDiff } from "@/lib/riskImportDiff";
import { NOTHING_TO_DECIDE } from "@/server/ws/risk";
import type { ActionItem, Owned } from "@/lib/actionable";

/* Deciding a risk acceptance: who may, what they are shown, and what stays still while it waits (SOD_MATRIX sections 25 and 32). A Risk
   Committee member decides the committee's acceptances from My Work whatever their role (owner decision 2026-12-29); the server answers, for
   each reader, whether they may decide; nothing the decision rests on changes until it is made. Through `handle`, as /api runs it, over the
   in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test";
const T0 = Date.UTC(2027, 0, 15, 9, 7);
let clock = T0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = T0; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(undefined),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
type Who = { id: string; email: string; name: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role); await dir.touchMember(ACME, id, clock);
  return { id, email, name: person, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const err = (r: Res) => (r.body as { error?: string })?.error;
const body = <T,>(r: Res) => r.body as T;
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const told = (who: Who, re: RegExp) => store.notices.filter((n) => n.userId === who.id && re.test(n.text));
const regulated = () => dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
/** Duties as an admin's grant leaves them (the grant's own steps are tested in duties.test.ts). */
const duties = (who: Who, ...ds: string[]) => { dir.memberships.find((m) => m.userId === who.id)!.duties = ds; };
async function setting(by: Who, key: string, v: string | number) {
  const g = await d.dir.governanceOf(ACME, by.id);
  await d.dir.setGovernance(ACME, by.id, { ...g.company, values: { ...g.company.values, [key]: { v, version: 1, by: by.name, byId: by.id, at: clock, reason: "Set for this test case" }} }, clock,
    { at: clock, actor: by.name, actorId: by.id, tenantId: ACME, action: "settings.changed", target: key, cat: "Security", space: "ws", ip: "198.51.100.7" });
}
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"), casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart"), taylor = await member("taylor@acme.example", "owner", "Taylor Reed");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva"), priya = await member("priya@acme.example", "employee", "Priya Nair");
  await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "GOV-2"], ownerId: owen.id }, jordan.cookie);
  return { jordan, casey, owen, taylor, ana, priya };
}
type Team = Awaited<ReturnType<typeof team>>;
/** A risk entered and submitted by the analyst, owned by Owen, mapped to GOV-1, with one treatment action, approved by Casey. */
async function approvedRisk(p: Team, rl: number, ri: number, owner = p.owen) {
  const id = body<{ id: string }>(await call("POST", "ws/risks", { title: "Legacy VPN", desc: "Remote access without device checks", cat: "Technology", ownerId: owner.id, l: 5, i: 5, rl, ri }, p.ana.cookie)).id;
  for (const [path, x, who] of [["controls", { controlId: "GOV-1" }, p.ana], ["actions", { text: "Retire the gateway", ownerId: p.owen.id, due: day(60) }, p.ana], ["submit", {}, p.ana], ["approve", {}, p.casey]] as const)
    expect((await call("POST", `ws/risks/${id}/${path}`, x, who.cookie)).status, path).toBeLessThan(300);
  return id;
}
type Pending = { approvalId: string; decide?: { approve: string | null; reject: string | null } };
const riskOf = async (who: Who, id: string) => body<{ risks: (Record<string, unknown> & { id: string; pendingAcceptance?: Pending })[] }>(await call("GET", "ws/data/risk", {}, who.cookie)).risks.find((x) => x.id === id)!;
const WHY = "Compensating controls cover the exposure until the migration";
const board = () => ({ ref: "BRD-2027-01", date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" });
const accept = (who: Who, id: string, more: Record<string, unknown> = {}) => call("POST", `ws/risks/${id}/accept`, { why: WHY, until: day(90), ...more }, who.cookie);
const decide = (who: Who, id: string, path = "second-approval", decision = "approve") => call("POST", `ws/risks/${id}/${path}/decision`, { decision, reason: "Compensating controls checked" }, who.cookie);
const work = async (who: Who) => body<{ tasks: ActionItem[]; owned: Owned }>(await call("GET", "ws/data/actionable", {}, who.cookie));

describe("a Risk Committee member decides the committee's acceptances from My Work", () => {
  it.each(["standard", "regulated"])("a Member with the duty approves a High acceptance on the facts of that risk only (%s plan)", async (tier) => {
    const p = await team(); if (tier === "regulated") regulated();
    duties(p.priya, "risk_committee");
    const other = await approvedRisk(p, 2, 2); const id = await approvedRisk(p, 3, 4); // residual 12, High
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true });
    // told, with a link to where they decide
    const [n] = told(p.priya, /recorded an acceptance of risk/); expect(n).toMatchObject({ link: "/ws/work" }); expect(n.text).toContain(id);
    // My Work: the request and what it rests on
    const w = await work(p.priya); const q = w.owned.requests!.find((x) => x.kind === "risk.acceptance.committee")!;
    expect(w.tasks.find((t) => t.own === `request:${q.id}`)).toMatchObject({ decision: true, path: null });
    const f = Object.fromEntries(q.facts.map((x) => [x.label, x.value]));
    expect(f).toMatchObject({ Risk: `${id} Legacy VPN`, Description: "Remote access without device checks", Owner: "Owen Hart", Review: "Approved", "Mapped controls": "GOV-1", "Inherent score": "25 (Extreme): likelihood 5, impact 5",
      "Residual score": "12 (High): likelihood 3, impact 4", "Recorded by": "Jordan Avery", Until: day(90), Rationale: WHY });
    expect(JSON.stringify(w)).not.toContain(other); // no other risk
    // the duty opens neither the register, nor its lists, exports or another risk's decision
    expect((await call("GET", "ws/data/risk", {}, p.priya.cookie)).status).toBe(403);
    expect((await call("GET", "ws/query/risks", {}, p.priya.cookie)).status).toBe(403);
    expect((await call("GET", `ws/risks/${id}`, {}, p.priya.cookie)).status).toBeGreaterThanOrEqual(400);
    expect((await call("POST", `ws/risks/${id}/scores`, { scores: { rl: 1 } }, p.priya.cookie)).status).toBe(403);
    for (const x of [other, "RK-99"]) expect(await decide(p.priya, x)).toMatchObject({ status: 400, body: { error: NOTHING_TO_DECIDE } });
    expect((await decide(p.priya, id)).status).toBe(200);
    expect(await decide(p.priya, id)).toMatchObject({ status: 400, body: { error: NOTHING_TO_DECIDE } }); // decided meanwhile: the same answer
    expect(await riskOf(p.casey, id)).toMatchObject({ status: "Accepted", acceptance: { second: "committee", secondBy: "Priya Nair" } });
    expect(log("risk.accepted").at(-1)).toMatchObject({ actor: "Priya Nair" });
    expect((await work(p.priya)).owned.requests ?? []).toEqual([]);
  });
  it("Board evidence too, with the Board's decision among the facts; a rejection leaves the risk open", async () => {
    const p = await team(); regulated(); duties(p.priya, "risk_committee");
    const id = await approvedRisk(p, 4, 5); // residual 20
    expect(body(await accept(p.jordan, id, { board: board() }))).toMatchObject({ pending: true });
    const q = (await work(p.priya)).owned.requests!.find((x) => x.kind === "risk.board-evidence")!;
    expect(Object.fromEntries(q.facts.map((x) => [x.label, x.value]))).toMatchObject({ "Board decision": `BRD-2027-01, ${day(-5)}`, "Approving body": "Board of Directors", Minutes: "Minutes item 5", "Accepted by": "Board / CEO" });
    expect((await decide(p.priya, id, "board-evidence", "reject")).status).toBe(200);
    expect(await riskOf(p.casey, id)).toMatchObject({ status: "Open" }); expect(log("risk.board-evidence.rejected")).toHaveLength(1);
    expect(body(await accept(p.jordan, id, { board: board() }))).toMatchObject({ pending: true });
    expect((await decide(p.priya, id, "board-evidence")).status).toBe(200);
    expect(await riskOf(p.casey, id)).toMatchObject({ status: "Accepted" });
    const done = `Priya Nair verified the Board evidence BRD-2027-01 for risk ${id}. The risk is accepted.`; // the person who recorded it hears the outcome, once; the decider does not
    expect([p.jordan, p.priya].map((u) => store.notices.filter((n) => n.userId === u.id && n.text === done).map((n) => n.link))).toEqual([[`/ws/risk/${id}`], []]);
  });
  it("never without the duty in force: no duty, a duty the plan does not allow with another, a suspended member; never the owner", async () => {
    const p = await team(); regulated();
    const sam = await member("sam@acme.example", "employee", "Sam Cole"), lee = await member("lee@acme.example", "analyst", "Lee Park");
    duties(p.priya, "risk_committee"); duties(lee, "risk_committee"); // an analyst is a Risk Manager: not in force together on this plan
    const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    expect(err(await decide(sam, id))).toBe("Not permitted."); expect((await work(sam)).owned.requests ?? []).toEqual([]);
    expect((await decide(lee, id)).status).toBe(403); expect(told(lee, /acceptance of risk/)).toEqual([]);
    dir.memberships.find((m) => m.userId === p.priya.id)!.status = "Suspended";
    expect((await decide(p.priya, id)).status).toBeGreaterThanOrEqual(400);
    dir.memberships.find((m) => m.userId === p.priya.id)!.status = "Active"; p.priya.cookie = await signIn(p.priya.email);
    expect((await riskOf(p.casey, id)).pendingAcceptance).toBeDefined();
    // a Member who owns the risk is refused, and it is not in their list
    duties(sam, "risk_committee"); const own = await approvedRisk(p, 3, 4, p.priya); expect((await accept(p.jordan, own)).status).toBe(200);
    expect(err(await decide(p.priya, own))).toMatch(/^Segregation of duties/);
    expect((await work(p.priya)).owned.requests!.map((x) => x.subject)).toEqual([id]);
    expect((await decide(sam, own)).status).toBe(200);
  });
  it.each(["standard", "regulated"])("never while the Internal Auditor duty is in force, with the committee's duty or a deciding role; the reason, My Work and the notices agree (%s plan)", async (tier) => {
    const p = await team(); if (tier === "regulated") regulated();
    const sam = await member("sam@acme.example", "employee", "Sam Cole"); duties(sam, "risk_committee");
    duties(p.priya, "risk_committee", "internal_auditor"); duties(p.taylor, "risk_committee", "internal_auditor");
    const id = await approvedRisk(p, 3, 4), high = await approvedRisk(p, 4, 5);
    expect((await accept(p.jordan, id)).status).toBe(200); expect((await accept(p.jordan, high, { board: board() })).status).toBe(200);
    for (const x of [p.priya, p.taylor]) {
      expect(told(x, /recorded an acceptance of risk/)).toEqual([]); const w = await work(x); expect(w.owned.requests ?? []).toEqual([]); expect(w.tasks.filter((t) => t.id.startsWith("approval:"))).toEqual([]);
      for (const r of [id, high]) expect((await riskOf(x, r)).pendingAcceptance!.decide).toEqual({ approve: AUDITOR_NOT_DECIDER_WHY, reject: AUDITOR_NOT_DECIDER_WHY });
    }
    expect(await decide(p.priya, id)).toMatchObject({ status: 403, body: { error: "Internal Auditors read this module and change nothing in it." } });
    for (const d of ["approve", "reject"]) { expect(await decide(p.taylor, id, "second-approval", d)).toMatchObject({ status: 403, body: { error: AUDITOR_NOT_DECIDER_WHY } }); expect(await decide(p.taylor, high, "board-evidence", d)).toMatchObject({ status: 403, body: { error: AUDITOR_NOT_DECIDER_WHY } }); }
    // without the auditor's duty, the committee's decides again
    duties(p.priya, "risk_committee"); expect((await decide(p.priya, id)).status).toBe(200); expect((await decide(sam, high, "board-evidence")).status).toBe(200);
  });
  it("an acceptance only Internal Auditors could decide is refused when it is recorded, and the answer says why", async () => {
    const p = await team(); regulated(); duties(p.priya, "risk_committee", "internal_auditor"); const id = await approvedRisk(p, 3, 4);
    expect(await accept(p.jordan, id)).toMatchObject({ status: 400, body: { error: riskNoDeciderText("a Risk Committee member who is not an Internal Auditor") } });
  });
  it("is listed in My Work however many risks the company has", async () => {
    const p = await team(); duties(p.priya, "risk_committee"); const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    for (let i = 1; i <= WS_LIST_LIMIT; i++) ws.rows.set(`${ACME}\u0000risk\u0000OLD-${i}`, { tenantId: ACME, kind: "risk", id: `OLD-${i}`, version: 1, created: T0 - 1e9 + i,
      data: { id: `OLD-${i}`, title: `Older risk ${i}`, status: "Open", review: "Draft", owner: "Owen Hart", ownerId: p.owen.id, l: 2, i: 2, cl: 2, ci: 2, rl: 1, ri: 1, history: [], actions: [], linked: [] } });
    for (const x of [p.priya, p.casey, p.taylor]) expect((await work(x)).tasks.filter((t) => t.title.includes(`acceptance of risk ${id}`)), x.name).toHaveLength(1);
    const q = (await work(p.priya)).owned.requests!; expect(q.map((x) => x.subject)).toEqual([id]); expect(q[0].facts.length).toBeGreaterThan(5);
  });
  it("a request that ran out answers the duty holder as every risk with nothing to decide; without the duty nothing is said", async () => {
    const p = await team(); duties(p.priya, "risk_committee"); const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    const sam = await member("sam@acme.example", "employee", "Sam Cole");
    clock += 73 * 3600_000; p.priya.cookie = await signIn(p.priya.email); sam.cookie = await signIn(sam.email);
    for (const x of [id, "RK-99"]) { expect(await decide(p.priya, x)).toMatchObject({ status: 400, body: { error: NOTHING_TO_DECIDE } }); expect(await decide(sam, x)).toMatchObject({ status: 403, body: { error: "Not permitted." } }); }
  });
  it("every acceptance request is listed in My Work", () => {
    for (const k of [...COMMITTEE_KINDS, "risk.acceptance.second", "risk.owner-acceptance"]) expect(FOUR_EYES_DECIDED_IN[k]).toBe("risk");
  });
});

describe("the buttons follow the decision's own rule", () => {
  it("each waiting acceptance says, for the reader, whether they may decide it, with the reason the route gives", async () => {
    const p = await team(); regulated(); duties(p.taylor, "risk_committee");
    const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    for (const who of [p.jordan, p.casey, p.owen, p.ana, p.taylor]) {
      const x = (await riskOf(who, id)).pendingAcceptance!.decide!;
      if (who === p.taylor) { expect(x).toEqual({ approve: null, reject: null }); continue; }
      const r = await decide(who, id); expect([r.status, err(r)]).toEqual([403, x.approve]); expect(x.reject).toBe(x.approve);
    }
    const second = (await riskOf(p.casey, id)).pendingAcceptance!; expect(second.decide!.approve).toBe(NOT_ON_COMMITTEE_WHY);
    expect(NOT_ON_COMMITTEE_WHY).not.toMatch(/Compliance Lead/); expect(NOT_ELIGIBLE_WHY).not.toMatch(/Committee/);
    expect((await decide(p.taylor, id)).status).toBe(200);
    expect(JSON.stringify([...ws.rows.values()])).not.toContain('"decide"'); // never stored
  });
  it("the refusal by role names who decides on that plan: a second approval and a concurrence", async () => {
    const p = await team(); const id = await approvedRisk(p, 2, 4), own = await approvedRisk(p, 2, 3); await setting(p.jordan, "risk.fourEyesFrom", "medium");
    expect(body(await accept(p.jordan, id))).toMatchObject({ pending: true }); expect(body(await accept(p.owen, own))).toMatchObject({ pending: true });
    const said = async (who: Who, x: string, path: string) => { const why = (await riskOf(who, x)).pendingAcceptance!.decide!.approve; expect(err(await decide(who, x, path))).toBe(why); return why; };
    // the analyst submitted these risks, so a colleague with the same role reads the refusal by role
    const lee = await member("lee@acme.example", "analyst", "Lee Park");
    expect(await said(lee, id, "second-approval")).toBe("This acceptance is decided by a Company Admin or a Process Owner.");
    expect(await said(p.taylor, own, "concurrence")).toBe("This acceptance is decided by a Company Admin or a Risk Analyst.");
    regulated();
    expect(await said(lee, id, "second-approval")).toBe("This acceptance is decided by a Process Owner or a Compliance Lead.");
    expect(await said(p.taylor, own, "concurrence")).toBe("This acceptance is decided by a Risk Analyst or a Compliance Lead.");
    expect(await said(p.casey, id, "second-approval")).toBe(NOT_ELIGIBLE_WHY);
    expect((await decide(p.taylor, id)).status).toBe(200); expect((await decide(lee, own, "concurrence")).status).toBe(200);
  });
  it("other modules' requests carry the same answer: an admin without Compliance Lead, on the Regulated plan", async () => {
    const p = await team(); regulated(); duties(p.casey, "compliance_lead");
    await call("POST", "ws/risks", { title: "Phishing of staff", cat: "People", ownerId: p.owen.id, l: 3, i: 3, rl: 2, ri: 2 }, p.ana.cookie);
    duties(p.taylor, "compliance_lead");
    expect((await call("POST", "ws/risks/import", { fileName: "register.csv", scale: "1-5", rows: [{ id: "RK-01", title: "Phishing of staff", cat: "People", l: 4, i: 3, rl: 2, ri: 2, treat: "Mitigate" }] }, p.ana.cookie)).status).toBeLessThan(300);
    const asks = async (who: Who) => body<{ approvals: { id: string; kind: string; block?: string | null }[] }>(await call("GET", "ws/data/risk", {}, who.cookie)).approvals.find((a) => a.kind === "risk.import")!;
    const a = await asks(p.jordan); expect(a.block).toBe(NOT_ELIGIBLE_WHY);
    expect(err(await call("POST", `ws/risk-imports/${a.id}/reject`, { reason: "Not the agreed register" }, p.jordan.cookie))).toBe(a.block);
    expect((await asks(p.taylor)).block).toBeNull(); expect((await asks(p.ana)).block).toBe("Only admin can approve.");
  });
});

describe("while an acceptance waits, what it rests on does not change", () => {
  it("scores, mapped controls, treatment actions, the owner, the content and the review are refused; ticking an action done is not", async () => {
    const p = await team(); const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    const was = await riskOf(p.casey, id);
    const tries: [string, Record<string, unknown>, Who][] = [
      ["score", { field: "ri", value: 5 }, p.ana], ["scores", { scores: { l: 4 } }, p.ana], ["controls", { controlId: "GOV-2" }, p.ana], ["controls/GOV-1/delete", {}, p.ana],
      ["actions", { text: "Another action", ownerId: p.owen.id }, p.ana], ["actions/0/cancel", { reason: "No longer needed here" }, p.ana], ["owner", { ownerId: p.taylor.id, reason: "Moves to the network team" }, p.casey],
      ["edit", { title: "Legacy VPN gateway", desc: "", cat: "Technology", treat: "Transfer" }, p.ana], ["submit", {}, p.ana]];
    for (const [path, x, who] of tries) expect(await call("POST", `ws/risks/${id}/${path}`, x, who.cookie), path).toMatchObject({ status: 400, body: { error: RISK_EDIT_ACCEPT_PENDING } });
    expect(await riskOf(p.casey, id)).toEqual(was);
    expect(body(await call("POST", `ws/risks/${id}/actions/0/toggle`, {}, p.ana.cookie))).toMatchObject({ done: true });
    expect(await call("POST", `ws/risks/${id}/actions/0/toggle`, {}, p.ana.cookie)).toMatchObject({ status: 400, body: { error: RISK_EDIT_ACCEPT_PENDING } }); // nothing done is opened again
    // the person who recorded it withdraws it, whatever it waits for; then the change goes through
    expect(err(await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, p.casey.cookie))).toBe("Only the person who recorded the acceptance can withdraw it.");
    expect((await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, p.jordan.cookie)).status).toBe(200);
    expect(log("risk.acceptance.withdrawn")).toHaveLength(1); expect(log("approval.risk.acceptance.committee.withdrawn")).toHaveLength(1);
    expect((await call("POST", `ws/risks/${id}/scores`, { scores: { ri: 5 } }, p.ana.cookie)).status).toBe(200);
  });
  it("only the person who recorded it withdraws it, whichever decision it waits for; the history and the log say so", async () => {
    const p = await team(); const set = [await approvedRisk(p, 2, 4), await approvedRisk(p, 2, 3), await approvedRisk(p, 3, 4)] as const; await setting(p.jordan, "risk.fourEyesFrom", "medium");
    for (const [id, by, kind] of [[set[0], p.jordan, "second"], [set[1], p.owen, "owner"], [set[2], p.jordan, "committee"]] as const) {
      expect(body(await accept(by, id))).toMatchObject({ pending: true });
      for (const other of [p.casey, p.taylor, p.ana]) expect((await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, other.cookie)).status, kind).toBe(403);
      expect((await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, by.cookie)).status, kind).toBe(200);
      const r = await riskOf(by, id); expect(r.pendingAcceptance).toBeUndefined(); expect(r.status).toBe("Open"); expect(JSON.stringify(r.history)).toContain("Acceptance withdrawn by recorder");
      expect((await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, by.cookie)).status, kind).toBe(400);
    }
    regulated(); duties(p.priya, "risk_committee"); const id = await approvedRisk(p, 4, 5); expect(body(await accept(p.jordan, id, { board: board() }))).toMatchObject({ pending: true }); // Board evidence: its own words, the same rule
    for (const other of [p.casey, p.taylor, p.ana]) expect((await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, other.cookie)).status).toBe(403);
    expect((await call("POST", `ws/risks/${id}/board-evidence/withdraw`, {}, p.jordan.cookie)).status).toBe(200); expect((await riskOf(p.jordan, id)).pendingAcceptance).toBeUndefined(); expect(log("risk.board-evidence.withdrawn")).toHaveLength(1);
    expect(log("risk.acceptance.withdrawn")).toHaveLength(3); for (const k of ["risk.acceptance.second", "risk.owner-acceptance", "risk.acceptance.committee"]) expect(log(`approval.${k}.withdrawn`), k).toHaveLength(1);
  });
  it("ticking an action done does not make the person the last editor: the only person who may decide still may", async () => {
    const p = await team(); regulated(); duties(p.taylor, "risk_committee"); const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    const editor = (await riskOf(p.casey, id)).lastEditedBy;
    expect(body(await call("POST", `ws/risks/${id}/actions/0/toggle`, {}, p.taylor.cookie))).toMatchObject({ done: true });
    expect(await riskOf(p.casey, id)).toMatchObject({ lastEditedBy: editor, review: "Approved", actions: [{ done: true }] }); expect(log("risk.action.done").at(-1)).toMatchObject({ actor: "Taylor Reed" });
    expect((await work(p.taylor)).tasks.some((t) => t.decision && t.title.includes(id))).toBe(true); expect((await decide(p.taylor, id)).status).toBe(200);
    // with nothing waiting it works as before: a done action is opened again, by its last editor
    expect(body(await call("POST", `ws/risks/${id}/actions/0/toggle`, {}, p.taylor.cookie))).toMatchObject({ done: false }); expect(await riskOf(p.casey, id)).toMatchObject({ lastEditedBy: "Taylor Reed" });
  });
  it("My Work does not list a decision to someone who edited the risk since", async () => {
    const p = await team(); duties(p.priya, "risk_committee"); const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    const listed = async (who: Who) => (await work(who)).tasks.some((t) => t.decision && t.title.includes(id));
    for (const who of [p.taylor, p.priya]) expect(await listed(who)).toBe(true);
    const edited = (who: Who) => { ([...ws.rows.values()].find((r) => r.kind === "risk" && r.id === id)!.data as { lastEditedById: string }).lastEditedById = who.id; };
    for (const who of [p.taylor, p.priya]) { edited(who); expect(await listed(who)).toBe(false); expect((await decide(who, id)).status).toBe(403); }
  });
  it("an import leaves such a risk as it is, says so in the diff, the answer and the log, and applies the other rows", async () => {
    const p = await team(); const id = await approvedRisk(p, 3, 4), free = await approvedRisk(p, 2, 2); expect((await accept(p.jordan, id)).status).toBe(200);
    const row = (x: string) => ({ id: x, title: "Legacy VPN", cat: "Technology", l: 5, i: 4, rl: 1, ri: 1, treat: "Mitigate" });
    const ap = body<{ approvalId: string }>(await call("POST", "ws/risks/import", { fileName: "register.csv", scale: "1-5", rows: [row(id), row(free)] }, p.ana.cookie)).approvalId;
    const dif = body<ImportDiff>(await call("GET", `ws/risk-imports/${ap}`, {}, p.casey.cookie));
    expect(dif.counts).toMatchObject({ update: 1, waiting: 1 }); expect(dif.rows[0]).toMatchObject({ id, kind: "waiting", changes: [], notes: [IMPORT_WAITING_NOTE] });
    expect(body(await call("POST", `ws/risk-imports/${ap}/approve`, { reason: "Checked against the register" }, p.casey.cookie))).toMatchObject({ nUpd: 1, nWaiting: 1 });
    expect(await riskOf(p.casey, id)).toMatchObject({ rl: 3, ri: 4, review: "Approved", pendingAcceptance: { score: 12 } }); expect(await riskOf(p.casey, free)).toMatchObject({ rl: 1, ri: 1, review: "Draft" });
    expect(log("risk.register.imported").at(-1)!.target).toMatch(/1 risk with an acceptance awaiting a decision left unchanged/);
  });
  it("offboarding the owner goes through: the waiting acceptance is cancelled and the person who recorded it is told", async () => {
    const p = await team(); const id = await approvedRisk(p, 3, 4, p.priya); expect((await accept(p.jordan, id)).status).toBe(200);
    expect((await call("POST", `ws/people/${p.priya.id}/offboard`, { transferToId: p.owen.id }, p.casey.cookie)).status).toBe(200);
    expect(await riskOf(p.casey, id)).toMatchObject({ owner: "Owen Hart", status: "Open", review: "Draft" }); expect((await riskOf(p.casey, id)).pendingAcceptance).toBeUndefined();
    expect(told(p.jordan, /was cancelled: the owner changed/)).toMatchObject([{ link: `/ws/risk/${id}` }]); expect(told(p.owen, /was cancelled: the owner changed/)).toHaveLength(1);
    expect(log("risk.acceptance.pending_cancelled")).toHaveLength(1); expect(err(await decide(p.taylor, id))).toBe("No acceptance is waiting for a second approval.");
  });
  it("second line: with an Approved review required, an acceptance whose review is not Approved is not approved, only rejected", async () => {
    const p = await team(); const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200);
    const rec = [...ws.rows.values()].find((x) => x.kind === "risk" && x.id === id)!; (rec.data as { review: string }).review = "Draft"; // as an acceptance from before may stand
    expect((await riskOf(p.taylor, id)).pendingAcceptance!.decide).toEqual({ approve: RISK_DECIDE_NOT_APPROVED, reject: null });
    expect(err(await decide(p.taylor, id))).toBe(RISK_DECIDE_NOT_APPROVED); expect(RISK_DECIDE_NOT_APPROVED).toMatch(/Reject it, or ask the person who recorded it to withdraw it/);
    duties(p.priya, "risk_committee"); expect((await work(p.priya)).owned.requests).toMatchObject([{ approveBlock: RISK_DECIDE_NOT_APPROVED }]); // My Work offers the rejection only
    await setting(p.jordan, "risk.acceptNeedsApproved", "optional"); expect((await riskOf(p.taylor, id)).pendingAcceptance!.decide!.approve).toBeNull();
    await setting(p.jordan, "risk.acceptNeedsApproved", "required"); expect((await decide(p.taylor, id, "second-approval", "reject")).status).toBe(200);
  });
});

describe("recording an acceptance", () => {
  it("is refused, naming who is missing, when nobody could decide it", async () => {
    const p = await team(); regulated(); const id = await approvedRisk(p, 3, 4), high = await approvedRisk(p, 4, 5);
    expect(await accept(p.jordan, id)).toMatchObject({ status: 400, body: { error: riskNoDeciderText("a Risk Committee member") } });
    expect(err(await accept(p.jordan, high, { board: board() }))).toBe(riskNoDeciderText("a Risk Committee member"));
    duties(p.owen, "risk_committee"); expect(err(await accept(p.jordan, id))).toBe(riskNoDeciderText("a Risk Committee member")); // the risk's owner never decides it
    expect((await riskOf(p.casey, id)).pendingAcceptance).toBeUndefined(); expect(log("risk.acceptance.second_requested")).toEqual([]);
    duties(p.taylor, "risk_committee"); expect((await accept(p.jordan, id)).status).toBe(200);
  });
  it("tells the people who may decide it, not the others; when it expires, tells the person who recorded it", async () => {
    const p = await team(); duties(p.priya, "risk_committee");
    const id = await approvedRisk(p, 3, 4); expect((await accept(p.jordan, id)).status).toBe(200); const re = /recorded an acceptance of risk/;
    expect(told(p.casey, re)).toMatchObject([{ link: `/ws/risk/${id}` }]); expect(told(p.taylor, re)).toHaveLength(1); expect(told(p.priya, re)).toMatchObject([{ link: "/ws/work" }]);
    for (const x of [p.jordan, p.owen, p.ana]) expect(told(x, re)).toEqual([]);
    clock += 73 * 3600_000; p.casey.cookie = await signIn(p.casey.email); expect((await riskOf(p.casey, id)).pendingAcceptance).toBeUndefined(); await riskOf(p.casey, id);
    expect(told(p.jordan, /in time, so it did not take effect/)).toMatchObject([{ link: `/ws/risk/${id}` }]);
  });
});
