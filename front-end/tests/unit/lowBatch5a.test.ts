import { riskRulesBefore4d } from "./riskRulesBefore4d";
import { beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import {
  RISK_ACCEPT_VIA_WORKFLOW, RISK_EXPIRED_CLOSE, RISK_EXPIRED_SUBMIT, riskAcceptedBy, riskCreateTreatBlock, riskRequiredAuthority, riskStatusNow,
} from "@/lib/rulesWs";
import { RISK_NEW_TREATS, RISK_STATUSES } from "@/lib/risk";
import { riskNorm, riskOpen } from "@/lib/riskData";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { getActor } from "@/lib/sod";
import { acceptRisk, closeBlock, closeRisk, createRisk, reopenRisk, submitRisk } from "@/features/risk/services/risks";
import { RiskStatusChip } from "@/features/risk/RiskBits";

/* Low batch 5a (owner decisions): GAP-031 treatment Accept only through the acceptance workflow; GAP-033 an acceptance past its date makes the
   risk Expired, a status of its own; GAP-034 an acceptance at residual 15 or less names the recorder and their app role, the ladder title only
   as what the band requires. Through `handle`, as /api runs it, against the in-memory stand-ins; the demonstration's services after. Synthetic
   people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(async () => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  await riskRulesBefore4d(dir, ACME, clock); // phase 4d defaults set back for these older tests
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, query?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(query === undefined ? undefined : `?${query}`),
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
type Who = { id: string; email: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const body = <T,>(r: Res) => r.body as T;
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const lee = await member("lee@acme.example", "analyst", "Lee Park");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, ana, lee, priya };
}
/** Moves the clock on by `days` and signs everyone in again (the earlier sessions have ended). */
async function later(days: number, people: Who[]) { clock += days * 86400_000; for (const p of people) p.cookie = await signIn(p.email); }
type Acc = { by: string; until: string; recordedBy?: string; recordedRole?: string; required?: string; expiredLogged?: boolean; board?: { ref: string } };
type Risk = { id: string; status: string; treat: string; review: string; history: { by: string; a: string }[]; acceptance?: Acc; pendingAcceptance?: Acc & { approvalId: string }; invalidatedAcceptance?: Acc & { invalidatedReason: string } };
const risks = async (cookie: string) => body<{ risks: Risk[]; approvals: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/data/risk", {}, cookie));
const riskOf = async (cookie: string, id: string) => (await risks(cookie)).risks.find((r) => r.id === id)!;
const WHY = "Within appetite after compensating controls";
const BOARD_WHY = "Board accepted the exposure for this year";

describe("GAP-031: treatment Accept only through the acceptance workflow", () => {
  it("refuses Accept when a risk is created; the other treatments are kept", async () => {
    const { ana, owen } = await team();
    expect(await call("POST", "ws/risks", { title: "Shadow IT tools", ownerId: owen.id, treat: "Accept", l: 3, i: 3, rl: 2, ri: 3 }, ana.cookie)).toMatchObject({ status: 400, body: { error: RISK_ACCEPT_VIA_WORKFLOW } });
    expect(log("risk.created")).toHaveLength(0);
    expect(body<{ id: string }>(await call("POST", "ws/risks", { title: "Shadow IT tools", ownerId: owen.id, treat: "Transfer", l: 3, i: 3, rl: 2, ri: 3 }, ana.cookie)).id).toBe("RK-01");
    expect(await riskOf(ana.cookie, "RK-01")).toMatchObject({ status: "Open", treat: "Transfer" });
  });
  it("an import never sets Accept: a new row starts Mitigate, an update keeps the treatment and says so in the history", async () => {
    const { jordan, casey, ana, owen } = await team();
    await call("POST", "ws/risks", { title: "Phishing", ownerId: owen.id, treat: "Avoid", l: 3, i: 3, rl: 2, ri: 2 }, ana.cookie);
    const staged = body<{ staged?: boolean; approvalId?: string }>(await call("POST", "ws/risks/import", { fileName: "reg.csv", scale: "1-5", rows: [
      { id: "RK-01", title: "Phishing", owner: "Owen Hart", treat: "Accept", l: 3, i: 3, rl: 2, ri: 2 },
      { id: "RK-77", title: "Lost laptop", owner: "Owen Hart", treat: "Accept", l: 2, i: 3, rl: 1, ri: 2 },
    ] }, jordan.cookie));
    expect(staged.staged).toBe(true); // it changes an existing risk: a second admin approves it
    expect((await call("POST", `ws/risk-imports/${staged.approvalId}/approve`, { reason: "Checked the file against the register" }, casey.cookie)).status).toBe(200);
    const all = (await risks(ana.cookie)).risks;
    const upd = all.find((r) => r.id === "RK-01")!;
    expect(upd.treat).toBe("Avoid");
    expect(upd.history.some((h) => h.a === "Import asked for treatment Accept; treatment kept (record an acceptance through the workflow)")).toBe(true);
    expect(all.find((r) => r.id === "RK-77")).toMatchObject({ status: "Open", treat: "Mitigate" });
  });
  it("the shared rule and the Add risk form's options", () => {
    expect(riskCreateTreatBlock("Accept")).toBe(RISK_ACCEPT_VIA_WORKFLOW);
    for (const t of ["Mitigate", "Transfer", "Avoid", "", undefined]) expect(riskCreateTreatBlock(t)).toBeNull();
    expect(RISK_NEW_TREATS).toEqual(["Mitigate", "Transfer", "Avoid"]);
  });
});

describe("GAP-034: the acceptance names the recorder and their app role", () => {
  it("an analyst records up to Medium, an owner up to High; the ladder title is only what the band requires, never the client's choice", async () => {
    const { jordan, casey, owen, lee, ana } = await team();
    await call("POST", "ws/risks", { title: "Shadow IT tools", ownerId: jordan.id, l: 3, i: 3, rl: 2, ri: 3 }, ana.cookie); // residual 6 Medium
    expect((await call("POST", "ws/risks/RK-01/accept", { by: "CISO", why: WHY, until: day(60) }, lee.cookie)).status).toBe(200);
    expect((await riskOf(ana.cookie, "RK-01")).acceptance).toMatchObject({ by: "Lee Park, Risk Analyst", recordedBy: "Lee Park", recordedRole: "Risk Analyst", required: "Department head" });
    expect(log("risk.accepted").at(-1)).toMatchObject({ actor: "Lee Park", target: "RK-01 — Lee Park, Risk Analyst (residual 6, band requires Department head)" });
    expect((await riskOf(ana.cookie, "RK-01")).history.at(-1)!.a).toBe("Risk accepted by Lee Park, Risk Analyst (the Medium residual requires Department head)");
    await call("POST", "ws/risks", { title: "Legacy VPN", ownerId: jordan.id, l: 4, i: 4, rl: 3, ri: 4 }, ana.cookie); // residual 12 High
    expect((await call("POST", "ws/risks/RK-02/accept", { why: WHY }, lee.cookie)).body).toEqual({ error: "Not permitted: a High residual is accepted by an owner or admin." });
    expect((await call("POST", "ws/risks/RK-02/accept", { why: WHY }, owen.cookie)).body).toMatchObject({ pending: true }); // phase 4d: a High residual goes to the Risk Committee
    expect((await call("POST", "ws/risks/RK-02/second-approval/decision", { decision: "approve", reason: "Compensating controls checked" }, casey.cookie)).status).toBe(200);
    expect((await riskOf(ana.cookie, "RK-02")).acceptance).toMatchObject({ by: "Owen Hart, Process Owner", recordedRole: "Process Owner", required: "CISO" });
  });
  it("above 15 the Board / CEO is the authority, with the recorder's role kept beside it", async () => {
    const { jordan, casey, owen, ana } = await team();
    await call("POST", "ws/risks", { title: "Core banking outage", ownerId: owen.id, l: 5, i: 5, rl: 4, ri: 4 }, ana.cookie); // residual 16
    const board = { ref: "BRD-2026-04", date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" };
    expect(body<{ pending: boolean }>(await call("POST", "ws/risks/RK-01/accept", { why: BOARD_WHY, until: day(90), board }, jordan.cookie)).pending).toBe(true);
    expect((await riskOf(ana.cookie, "RK-01")).pendingAcceptance).toMatchObject({ by: "Board / CEO", recordedBy: "Jordan Avery", recordedRole: "Company Admin", required: "Board / CEO" });
    expect((await call("POST", "ws/risks/RK-01/board-evidence/decision", { decision: "approve", reason: "Minutes and register checked" }, casey.cookie)).status).toBe(200);
    expect((await riskOf(ana.cookie, "RK-01")).acceptance).toMatchObject({ by: "Board / CEO", recordedRole: "Company Admin", board: { ref: "BRD-2026-04" } });
  });
  it("the shared helpers", () => {
    expect(riskAcceptedBy("Jane Doe", "Company Admin")).toBe("Jane Doe, Company Admin");
    expect([3, 6, 12, 16, 20].map(riskRequiredAuthority)).toEqual(["Risk owner", "Department head", "CISO", "CISO", "Board / CEO"]);
  });
});

describe("GAP-033: an acceptance past its date makes the risk Expired", () => {
  it("the sweep sets Expired once (audited, owner told); Expired is open, refuses submit and close, and is accepted again with the old acceptance kept", async () => {
    const t = await team(); const { jordan, casey, ana, owen, priya } = t;
    await call("POST", "ws/risks", { title: "Shadow IT tools", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 3 }, ana.cookie); // residual 6
    expect((await call("POST", "ws/risks/RK-01/accept", { why: WHY, until: day(2) }, jordan.cookie)).status).toBe(200);
    const until = day(2);
    await later(4, Object.values(t));
    // before any sweep, a read that does not sweep (Overview for a role that cannot open Risk, the executive report) already says Expired
    expect(body<{ risks: { status: string }[] }>(await call("GET", "ws/data/overview", {}, priya.cookie)).risks.map((r) => r.status)).toEqual(["Expired"]);
    expect(body<{ content: string }>(await call("POST", "ws/reports/generate", { name: "Executive security posture" }, owen.cookie)).content).toMatch(/1 open, .* 0 accepted, 1 with an expired acceptance/);
    const csv = body<{ content: string }>(await call("POST", "ws/reports/generate", { name: "Risk register export" }, owen.cookie)).content;
    expect(csv.split("\n").find((l) => l.startsWith("RK-01"))).toMatch(/,Expired,/);
    expect(log("risk.acceptance.expired")).toHaveLength(0);
    await risks(ana.cookie); await risks(ana.cookie); // the register's read sweeps; the second read changes nothing
    const x = await riskOf(ana.cookie, "RK-01");
    expect(x).toMatchObject({ status: "Expired", treat: "Accept", acceptance: { until, expiredLogged: true, by: "Jordan Avery, Company Admin" } });
    expect(x.history.at(-1)).toEqual(expect.objectContaining({ by: "System", a: `Acceptance expired on ${until}; the risk is Expired: accept it again or reopen it` }));
    expect(log("risk.acceptance.expired").map((e) => [e.actor, e.target])).toEqual([["System", `RK-01: accepted by Jordan Avery, Company Admin until ${until}; status Expired`]]);
    expect(store.notices.filter((n) => n.userId === owen.id && /acceptance of risk RK-01/.test(n.text)).map((n) => n.text)).toEqual([`The acceptance of risk RK-01 Shadow IT tools expired on ${until}. Accept it again or reopen it.`]);
    // it counts as open in the register's figures and can be filtered by its status
    const q = body<{ kpis: { open: number }; rows: { id: string }[] }>(await call("GET", "ws/query/risks", {}, ana.cookie, "status=Expired"));
    expect(q.rows.map((r) => r.id)).toEqual(["RK-01"]); expect(q.kpis.open).toBe(1);
    // as it stands it is not submitted or closed
    expect((await call("POST", "ws/risks/RK-01/submit", {}, ana.cookie)).body).toEqual({ error: RISK_EXPIRED_SUBMIT });
    expect((await call("POST", "ws/risks/RK-01/close", { reason: "No longer relevant" }, casey.cookie)).body).toEqual({ error: RISK_EXPIRED_CLOSE });
    // accepted again: the expired acceptance is kept as invalidated, with why it ended
    expect((await call("POST", "ws/risks/RK-01/accept", { why: WHY, until: day(30) }, casey.cookie)).status).toBe(200);
    expect(await riskOf(ana.cookie, "RK-01")).toMatchObject({ status: "Accepted", treat: "Accept", acceptance: { by: "Casey Morgan, Company Admin", until: day(30) },
      invalidatedAcceptance: { by: "Jordan Avery, Company Admin", until, invalidatedReason: `expired on ${until}; accepted again` } });
  });
  it("a risk whose expiry was recorded before Expired existed changes status once, with its own entry and no second notice", async () => {
    const t = await team(); const { jordan, ana, owen } = t;
    await call("POST", "ws/risks", { title: "Legacy system", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 2 }, ana.cookie);
    await call("POST", "ws/risks/RK-01/accept", { why: WHY, until: day(1) }, jordan.cookie);
    await later(3, Object.values(t));
    // the record as the earlier sweep left it: still Accepted, the expiry already logged
    const rec = ws.rows.get(`${ACME}\u0000risk\u0000RK-01`)!.data as Risk; rec.acceptance!.expiredLogged = true;
    expect(rec.status).toBe("Accepted");
    await risks(ana.cookie);
    expect(await riskOf(ana.cookie, "RK-01")).toMatchObject({ status: "Expired" });
    expect((await riskOf(ana.cookie, "RK-01")).history.at(-1)!.a).toBe(`Status set to Expired: the acceptance expired on ${rec.acceptance!.until}`);
    expect(log("risk.acceptance.expired").map((e) => e.target)).toEqual([`RK-01: status Expired (the expiry on ${rec.acceptance!.until} was recorded earlier)`]);
    expect(store.notices.filter((n) => /acceptance of risk RK-01/.test(n.text))).toHaveLength(0);
  });
  it("above 15: Board evidence recorded on an Expired risk leaves it Expired until verified; reopening an Expired risk withdraws pending evidence", async () => {
    const t = await team(); const { jordan, casey, ana, owen } = t;
    await call("POST", "ws/risks", { title: "Core banking outage", ownerId: owen.id, l: 5, i: 5, rl: 4, ri: 4 }, ana.cookie); // residual 16
    await call("POST", "ws/risks", { title: "Data centre flood", ownerId: owen.id, l: 5, i: 5, rl: 4, ri: 5 }, ana.cookie); // residual 20
    for (const [id, ref] of [["RK-01", "BRD-2026-01"], ["RK-02", "BRD-2026-02"]]) {
      await call("POST", `ws/risks/${id}/accept`, { why: BOARD_WHY, until: day(3), board: { ref, date: day(-5), body: "Board of Directors", minutes: "Minutes item 5" } }, jordan.cookie);
      expect((await call("POST", `ws/risks/${id}/board-evidence/decision`, { decision: "approve", reason: "Minutes and register checked" }, casey.cookie)).status).toBe(200);
    }
    const until = day(3);
    await later(5, Object.values(t));
    expect((await risks(ana.cookie)).risks.map((r) => r.status)).toEqual(["Expired", "Expired"]);
    const board = (ref: string) => ({ ref, date: day(-2), body: "Board of Directors", minutes: "Minutes item 9" });
    expect(body<{ pending: boolean }>(await call("POST", "ws/risks/RK-01/accept", { why: BOARD_WHY, until: day(90), board: board("BRD-2026-07") }, jordan.cookie)).pending).toBe(true);
    expect(await riskOf(ana.cookie, "RK-01")).toMatchObject({ status: "Expired", acceptance: { until }, pendingAcceptance: { board: { ref: "BRD-2026-07" } } });
    expect((await call("POST", "ws/risks/RK-01/board-evidence/decision", { decision: "approve", reason: "Minutes and register checked" }, casey.cookie)).status).toBe(200);
    expect(await riskOf(ana.cookie, "RK-01")).toMatchObject({ status: "Accepted", acceptance: { board: { ref: "BRD-2026-07" } },
      invalidatedAcceptance: { board: { ref: "BRD-2026-01" }, invalidatedReason: `expired on ${until}; accepted again with Board evidence` } });
    // RK-02: evidence pending, then the risk is reopened: the request is withdrawn and the expired acceptance kept
    await call("POST", "ws/risks/RK-02/accept", { why: BOARD_WHY, until: day(90), board: board("BRD-2026-08") }, jordan.cookie);
    const ap = (await risks(ana.cookie)).approvals.find((a) => a.kind === "risk.board-evidence" && a.status === "Pending")!;
    expect((await call("POST", "ws/risks/RK-02/reopen", { reason: "Re-assess the flood defences" }, casey.cookie)).status).toBe(200);
    const y = await riskOf(ana.cookie, "RK-02");
    expect(y).toMatchObject({ status: "Open", treat: "Mitigate", invalidatedAcceptance: { board: { ref: "BRD-2026-02" }, invalidatedReason: `expired on ${until}; reopened: Re-assess the flood defences` } });
    expect(y.pendingAcceptance).toBeUndefined(); expect(y.acceptance).toBeUndefined();
    expect((await risks(ana.cookie)).approvals.find((a) => a.id === ap.id)!.status).toBe("Withdrawn");
    expect(log("risk.acceptance.pending_cancelled").map((e) => e.target)).toEqual([`RK-02: risk reopened (BRD-2026-08, ${ap.id})`]);
  });
  it("the shared rule reads an acceptance past its date as Expired; the status lists carry it", () => {
    expect(riskStatusNow({ status: "Accepted", acceptance: { until: "2026-12-04" } }, "2026-12-05")).toBe("Expired");
    expect(riskStatusNow({ status: "Accepted", acceptance: { until: "2026-12-05" } }, "2026-12-05")).toBe("Accepted"); // the last day still holds
    expect(riskStatusNow({ status: "Open" }, "2026-12-05")).toBe("Open");
    expect(riskStatusNow({ status: "Accepted" }, "2026-12-05")).toBe("Accepted");
    expect(RISK_STATUSES).toEqual(["Open", "In review", "Accepted", "Expired", "Closed"]);
    expect(riskOpen({ status: "Expired", l: 1, i: 1, rl: 1, ri: 1 })).toBe(true);
  });
  it("the status chip says Expired with an icon and its name, never colour alone", () => {
    const html = renderToStaticMarkup(createElement(RiskStatusChip, { s: "Expired" }));
    expect(html).toMatch(/class="chip warn"/); expect(html).toMatch(/<svg/); expect(html).toMatch(/>Expired<\/span>$/);
    expect(renderToStaticMarkup(createElement(RiskStatusChip, { s: "Accepted" }))).toMatch(/class="chip ok".*Accepted/);
  });
});

describe("the demonstration follows the same rules", () => {
  const add = (id: string, x: Record<string, unknown>) => { const r = { id, title: id, owner: "Someone Else", cat: "Technology", l: 3, i: 3, cl: 3, ci: 3, rl: 2, ri: 3, status: "Open", treat: "Mitigate", review: "Approved", history: [], actions: [], linked: ["C-01"], ...x }; DATA.risks.push(r); return r as Record<string, any>; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  beforeEach(() => { appStore.set({ role: "admin" }); });
  it("an acceptance past its date loads as Expired; it is accepted again, not submitted or closed, and reopening keeps the old acceptance", async () => {
    const r = add("RK-D1", { status: "Accepted", acceptance: { by: "Department head", at: "2025-01-01", until: "2025-06-30", note: "x", comp: "", score: 6 } });
    riskNorm(r);
    expect(r).toMatchObject({ status: "Expired", treat: "Mitigate", acceptance: { expiredLogged: true } });
    expect(r.history.at(-1)).toMatchObject({ by: "System", a: "Acceptance expired on 2025-06-30; the risk is Expired: accept it again or reopen it" });
    expect(closeBlock(r)).toBe(RISK_EXPIRED_CLOSE);
    expect(await closeRisk("RK-D1", "No longer relevant")).toEqual({ ok: false, msg: RISK_EXPIRED_CLOSE });
    r.review = "Draft";
    await expect(submitRisk("RK-D1")).rejects.toThrow(RISK_EXPIRED_SUBMIT);
    const res = await acceptRisk("RK-D1", { why: WHY, until: "", comp: "" });
    expect(res.ok).toBe(true);
    expect(r).toMatchObject({ status: "Accepted", treat: "Accept", acceptance: { by: `${getActor().name}, Company Admin`, required: "Department head" },
      invalidatedAcceptance: { by: "Department head", invalidatedReason: "expired on 2025-06-30; accepted again" } });
    const r2 = add("RK-D2", { status: "Accepted", acceptance: { by: "Risk owner", at: "2025-01-01", until: "2025-03-31", note: "x", comp: "", score: 4 } });
    riskNorm(r2); expect(r2.status).toBe("Expired");
    expect((await reopenRisk("RK-D2")).ok).toBe(true);
    expect(r2).toMatchObject({ status: "Open", treat: "Mitigate", invalidatedAcceptance: { by: "Risk owner", invalidatedReason: `expired on 2025-03-31; reopened by ${getActor().name}` } });
    expect(r2.acceptance).toBeUndefined();
  });
  it("Add risk refuses Accept", async () => {
    expect(await createRisk({ title: "Demo risk", desc: "", cat: "Technology", owner: "Someone Else", l: 3, i: 3, rl: 2, ri: 2, treat: "Accept" })).toEqual({ ok: false, msg: RISK_ACCEPT_VIA_WORKFLOW });
  });
});
