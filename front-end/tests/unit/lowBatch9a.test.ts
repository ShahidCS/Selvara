import { afterEach, beforeEach, describe, expect, it } from "vitest";

/* Low findings, batch 9a: the roles table matches the documents (owner decision 13).
   GAP-013: a Risk Analyst opens Evidence and reviews it (accepts, rejects, is named its reviewer); Company Admins keep reviewing.
   GAP-068: an Owner opens the AI Assistant for its decisions only (SOD_MATRIX section 11): approving its four-eyes requests, deciding a
   change an agent proposed, and stopping agents (pause, pause all, lower, reject an applied change). Asking the AI and changing agents,
   grants and settings stay with a Company Admin, on the server and on the screens. Synthetic people and companies only. */
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { AiAsk } from "@/server/claude";
import { totpAt } from "@/lib/totp";
import { appStore } from "@/lib/store";
import { modAllowed } from "@/lib/rbac";
import { activityRoleAllowed } from "@/lib/activity";
import { canUseAi } from "@/lib/aiUse";
import { subNavFor } from "@/lib/subnav";
import { canExportModule, exportRoleChoices } from "@/lib/exportPolicy";
import { fileCan } from "@/lib/fileAccess";
import { EVIDENCE_REVIEWER_ROLES, assistantDecideBlock, assistantUseBlock, evidenceReviewBlock, evidenceReviewerRoleBlock } from "@/lib/rulesWs";
import { ASST, asstCanDecide, asstCanManage, lowerAutonomy, pauseAllAgents, runAgent, toggleAgent } from "@/features/assistant/services/assistant";
import { DATA } from "@/lib/data";
import { actionableFor } from "@/lib/approvalsWaiting";
import { assignReviewerDemo, reviewerInactive } from "@/features/evidence/services/evidence";
import { SodError } from "@/lib/sod";
import { giveFile } from "./evidenceFixtures";

const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const asked: AiAsk[] = [];
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); asked.length = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    ai: { model: "test-model", ask: async (a) => { asked.push(a); return { text: "Draft: one risk needs an owner's review.", inputTokens: 100, outputTokens: 20, model: "test-model" }; } } };
});
const PW = "Lantern-orbit-Quince-71";
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> => {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
};
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(auth.secretOf(email)!, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const sam = await member("sam@acme.example", "analyst", "Sam Lee");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, sam, priya };
}
type Ap = { id: string; kind: string; status: string; subject?: string };
const adata = async (cookie: string) => body<{ agents: { id: string; status: string; autonomy: string }[]; runs: { id: string; decision: string }[]; approvals: Ap[] }>(await call("GET", "ws/data/assistant", {}, cookie));
const four = (cookie: string, id: string, decision = "approve") => call("POST", `ws/four-eyes/${id}/${decision}`, { reason: "Checked the request carefully" }, cookie);
const pendingOf = async (cookie: string, kind: string, subject?: string) => (await adata(cookie)).approvals.find((a) => a.kind === kind && a.status === "Pending" && (!subject || a.subject === subject))!;
const refused = async (r: Promise<Res>, what: string) => { const x = await r; expect(x.status, what).toBe(403); expect(body<{ error: string }>(x).error).toBe(`Not permitted: ${what} requires admin.`); };

describe("GAP-013: a Risk Analyst opens Evidence and reviews it", () => {
  it("reads and reviews evidence on the server, is named a reviewer, and never accepts their own", async () => {
    const t = await team();
    expect((await call("GET", "ws/data/evidence", {}, t.sam.cookie)).status).toBe(200);
    expect((await call("GET", "ws/data/evidence", {}, t.priya.cookie)).status).toBe(403); // employees still have no Evidence module
    // evidence Jordan collected: the analyst accepts it, recorded under their name
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Access review Q3", type: "Report" }, t.jordan.cookie)).id;
    giveFile(d.ws, ev);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, t.sam.cookie)).status).toBe(200);
    expect(log("evidence.accepted").at(-1)?.target).toMatch(new RegExp(`^${ev} v1 by Sam Lee \\(collector Jordan Avery\\); valid until \\d{4}-\\d{2}-\\d{2}$`)); // phase 4c
    // evidence the analyst collected: they cannot accept it (segregation of duties), an admin still can
    const own = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Risk workshop notes", type: "Record" }, t.sam.cookie)).id;
    expect(body<{ error: string }>(await call("POST", `ws/evidence/${own}/review`, { decision: "Accepted" }, t.sam.cookie)).error).toBe("Segregation of duties: the collector or a contributor cannot accept their own evidence.");
    // a reviewer is a company admin, owner or risk analyst; an employee is refused with the shared reason
    const third = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Firewall rule export", type: "CSV" }, t.jordan.cookie)).id;
    expect((await call("POST", `ws/evidence/${third}/reviewer`, { reviewerId: t.sam.id }, t.jordan.cookie)).status).toBe(200);
    expect(log("evidence.reviewer.assigned").at(-1)?.target).toBe(`${third} v1: Sam Lee by Jordan Avery`);
    const bad = await call("POST", `ws/evidence/${own}/reviewer`, { reviewerId: t.priya.id }, t.jordan.cookie);
    expect(bad.status).toBe(403); expect(body<{ error: string }>(bad).error).toBe("Priya Nair cannot review evidence: only company admins, owners and risk analysts do.");
    // admins keep reviewing (my default, stated in the PR)
    giveFile(d.ws, own);
    expect((await call("POST", `ws/evidence/${own}/review`, { decision: "Accepted" }, t.casey.cookie)).status).toBe(200);
  });
  it("opens the files of the evidence they review (view and download, audited when served); an employee cannot", async () => {
    const t = await team();
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Backup restore test", type: "PDF" }, t.jordan.cookie)).id;
    const pdf = new TextEncoder().encode("%PDF-1.7\nsynthetic test file\n");
    const up = await call("POST", `ws/evidence/${ev}/files`, { name: "restore.pdf" }, t.jordan.cookie, pdf); expect(up.status, JSON.stringify(up.body)).toBe(200);
    const f = body<{ id: string }>(up).id;
    // the list tells the analyst's screen they may open it (a hint; the file route decides)
    const mine = body<{ evidence: { id: string; attachments: { id: string; can: { view: boolean; download: boolean } }[] }[] }>(await call("GET", "ws/data/evidence", {}, t.sam.cookie)).evidence.find((x) => x.id === ev)!;
    expect(mine.attachments.find((x) => x.id === f)?.can).toEqual({ view: true, download: true });
    const view = await call("GET", `files/evidence/${ev}/${f}/view`, {}, t.sam.cookie); expect(view.status).toBe(200);
    const dl = await call("GET", `files/evidence/${ev}/${f}/download`, {}, t.sam.cookie); expect(dl.status).toBe(200);
    expect(log("file.viewed").at(-1)?.actor).toBe("Sam Lee"); expect(log("file.downloaded").at(-1)?.actor).toBe("Sam Lee");
    // an employee still has no Evidence module (403 before anything is read)
    expect((await call("GET", `files/evidence/${ev}/${f}/download`, {}, t.priya.cookie)).status).toBe(403);
    expect(fileCan("evidence", "analyst")).toEqual({ view: true, download: true }); expect(fileCan("evidence", "employee")).toEqual({ view: false, download: false });
  });
  it("one rule for both builds: the roles, the reason, the demonstration's reviewer and the Activity tab", () => {
    expect([...EVIDENCE_REVIEWER_ROLES]).toEqual(["admin", "owner", "analyst"]);
    expect(evidenceReviewBlock("Pending review", "analyst", false)).toBeNull();
    expect(evidenceReviewBlock("Pending review", "employee", false)).toBe("Not permitted: reviewing evidence requires admin or owner or analyst.");
    expect(evidenceReviewerRoleBlock("Sam Lee", "analyst")).toBeNull();
    expect(evidenceReviewerRoleBlock("Morgan Blake", "auditor")).toBe("Morgan Blake cannot review evidence: only company admins, owners and risk analysts do.");
    expect(modAllowed("analyst", "ws", "evidence", true)).toBe(true); expect(modAllowed("analyst", "ws", "evidence", false)).toBe(true);
    expect(activityRoleAllowed("analyst", "evidence")).toBe(true); expect(activityRoleAllowed("employee", "evidence")).toBe(false);
    // the export default is unchanged (decision D8): an analyst opens Evidence but does not export it unless a company widens it
    expect(canExportModule({}, "analyst", "evidence")).toBe(false);
    // the demonstration: the analyst persona (Sam Lee) can be named reviewer, an employee cannot
    appStore.set({ role: "admin" });
    expect(assignReviewerDemo("EV-204", "Sam Lee").reviewer?.name).toBe("Sam Lee");
    // BP-028: a suspended person is not named, and one who is suspended later counts as no reviewer: another is named, and My Work asks an admin
    const people = DATA.people; const D = DATA as unknown as { evidenceRequests?: unknown[] }; const asked = D.evidenceRequests; const e = DATA.evidence.find((x) => x.id === "EV-204")!; const ids = e.requestIds;
    const task = () => actionableFor("admin").tasks.some((t) => t.id === "assign-reviewer:EV-204");
    try {
      D.evidenceRequests = [...(asked ?? []), { id: "ER-T", byAuditor: true, status: "Submitted" }]; e.requestIds = ["ER-T"];
      expect([reviewerInactive(e), task()]).toEqual([false, false]);
      DATA.people = [...people, { name: "Sam Lee", suspended: { at: 1, reason: "Checked" } }];
      expect([reviewerInactive(e), task()]).toEqual([true, true]); expect(() => assignReviewerDemo("EV-204", "Sam Lee")).toThrow("Choose an active member of your company.");
    } finally { DATA.people = people; D.evidenceRequests = asked; e.requestIds = ids; }
    expect(() => assignReviewerDemo("EV-206", "Priya Nair")).toThrow("Priya Nair cannot review evidence: only company admins, owners and risk analysts do.");
  });
});

describe("GAP-068: an Owner opens the AI Assistant for its decisions only", () => {
  /** AI on (a second admin approved), both MCP grants in place, and a Risk updated agent Jordan created and Casey enabled. */
  async function ready(t: Awaited<ReturnType<typeof team>>) {
    await call("POST", "ws/risks", { title: "Legacy VPN without MFA", ownerId: t.owen.id, l: 4, i: 4, rl: 4, ri: 4 }, t.jordan.cookie);
    expect((await call("POST", "ws/assistant/ai", { on: true }, t.jordan.cookie)).status).toBe(200);
    expect((await four(t.casey.cookie, (await pendingOf(t.jordan.cookie, "ai.enable")).id)).status).toBe(200);
    for (const g of ["workspace-read", "notices"]) {
      await call("POST", `ws/assistant/mcp/${g}/toggle`, {}, t.jordan.cookie);
      expect((await four(t.casey.cookie, (await pendingOf(t.jordan.cookie, "assistant.mcp.grant", g)).id)).status).toBe(200);
    }
    const ag = body<{ id: string }>(await call("POST", "ws/assistant/agents", { name: "Risk nudger", trigger: "Risk updated", runsAs: "Read-only" }, t.jordan.cookie)).id;
    return ag;
  }

  it("refuses an Owner every action that uses the AI or changes agents, grants or settings, and records nothing", async () => {
    const t = await team(); const ag = await ready(t);
    expect((await four(t.casey.cookie, (await pendingOf(t.jordan.cookie, "assistant.agent.enable", ag)).id)).status).toBe(200);
    expect((await call("GET", "ws/data/assistant", {}, t.owen.cookie)).status).toBe(200); // the Owner sees what they decide
    expect((await call("GET", "ws/data/assistant", {}, t.sam.cookie)).status).toBe(403); // analysts and employees still have no module
    const before = store.auditLog.length; const asks = asked.length;
    await refused(call("POST", "ws/assistant/ask", { question: "Which risks need attention?", records: [] }, t.owen.cookie), "asking the AI Assistant");
    await refused(call("POST", "ws/assistant/prefill", { form: "vendor", text: "Vendor name: Acme Cloud" }, t.owen.cookie), "filling a form with AI");
    await refused(call("POST", "ws/assistant/drafts/D-1/reviewed", {}, t.owen.cookie), "marking an AI draft reviewed");
    await refused(call("POST", "ws/assistant/agents", { name: "Owner agent", trigger: "Control fails", runsAs: "Read-only" }, t.owen.cookie), "creating an agent");
    await refused(call("POST", `ws/assistant/agents/${ag}/run`, {}, t.owen.cookie), "running an agent");
    await refused(call("POST", `ws/assistant/agents/${ag}/autonomy/raise`, { reason: "It has done well so far" }, t.owen.cookie), "asking to raise an agent's autonomy");
    await refused(call("POST", `ws/assistant/agents/${ag}/recertify`, { reason: "Reviewed its last month of changes" }, t.owen.cookie), "asking to recertify an agent");
    await refused(call("POST", `ws/assistant/agents/${ag}/delete`, {}, t.owen.cookie), "deleting an agent");
    await refused(call("POST", "ws/assistant/mcp/notices/toggle", {}, t.owen.cookie), "changing an MCP grant");
    const s = await call("POST", "ws/assistant/ai", { on: false }, t.owen.cookie); expect(s.status).toBe(403); // the settings stay a Company Admin's
    expect(store.auditLog.length).toBe(before); expect(asked.length).toBe(asks); // nothing recorded, nothing sent to the model
    expect((await adata(t.jordan.cookie)).agents.find((a) => a.id === ag)?.status).toBe("Active");
    // asking to enable a paused agent is a Company Admin's too
    expect((await call("POST", `ws/assistant/agents/${ag}/toggle`, {}, t.jordan.cookie)).status).toBe(200); // Jordan pauses
    await refused(call("POST", `ws/assistant/agents/${ag}/toggle`, {}, t.owen.cookie), "asking to enable an agent");
  });

  it("lets an Owner approve its requests, decide a proposed change, and stop agents", async () => {
    const t = await team(); const ag = await ready(t);
    // the enable request: the Owner approves it (approver roles admin and owner); the creator still cannot
    const en = await pendingOf(t.owen.cookie, "assistant.agent.enable", ag);
    expect((await four(t.jordan.cookie, en.id)).status).toBe(403);
    expect((await four(t.owen.cookie, en.id)).status).toBe(200);
    expect(log("approval.assistant.agent.enable.approved").at(-1)?.actor).toBe("Owen Hart");
    // a run Jordan starts: the Owner is told and decides it (never the runner)
    const notes = (await store.noticesOf(t.owen.id, 50)).length;
    expect((await call("POST", `ws/assistant/agents/${ag}/run`, {}, t.jordan.cookie)).status).toBe(200);
    const run = (await adata(t.owen.cookie)).runs[0]; expect(run.decision).toBe("Waiting");
    expect((await store.noticesOf(t.owen.id, 50)).slice(notes).some((n) => /proposed a change .*someone other than Jordan Avery must approve or reject it/.test(n.text))).toBe(true);
    expect((await call("POST", `ws/assistant/runs/${run.id}/decision`, { decision: "Approved & applied", reason: "The note is accurate and useful" }, t.owen.cookie)).status).toBe(200);
    expect(log("assistant.run.approved").at(-1)?.actor).toBe("Owen Hart");
    // raising: Jordan asks (no track record needed here), the Owner approves; then the Owner lowers it again (the safe direction)
    await call("POST", "ws/assistant/track-record", { n: 0 }, t.jordan.cookie);
    expect((await call("POST", `ws/assistant/agents/${ag}/autonomy/raise`, { reason: "It has done well so far" }, t.jordan.cookie)).status).toBe(200);
    expect((await four(t.owen.cookie, (await pendingOf(t.owen.cookie, "assistant.agent.autonomy", ag)).id)).status).toBe(200);
    expect((await adata(t.owen.cookie)).agents.find((a) => a.id === ag)?.autonomy).toBe("Acts (logged)");
    // an applied change: the Owner rejects it afterwards, and the agent drops a rung at once
    clock += 60_000; expect((await call("POST", `ws/assistant/agents/${ag}/run`, {}, t.jordan.cookie)).status).toBe(200);
    const applied = (await adata(t.owen.cookie)).runs[0]; expect(applied.decision).toBe("Auto-applied");
    expect((await call("POST", `ws/assistant/runs/${applied.id}/reject-applied`, { reason: "Emailed the wrong owners" }, t.owen.cookie)).status).toBe(200);
    expect((await adata(t.owen.cookie)).agents.find((a) => a.id === ag)?.autonomy).toBe("Suggests only");
    // raised again and lowered by the Owner
    expect((await call("POST", `ws/assistant/agents/${ag}/autonomy/raise`, { reason: "Fixed the recipient rule since" }, t.jordan.cookie)).status).toBe(200);
    expect((await four(t.casey.cookie, (await pendingOf(t.owen.cookie, "assistant.agent.autonomy", ag)).id)).status).toBe(200);
    expect((await call("POST", `ws/assistant/agents/${ag}/autonomy/lower`, {}, t.owen.cookie)).status).toBe(200);
    expect(log("assistant.agent.autonomy_lowered").at(-1)?.target).toMatch(/Risk nudger: Acts \(logged\) → Suggests only by Owen Hart/);
    // pausing one agent and pausing all: immediate, by the Owner
    expect(body<{ pending: boolean }>(await call("POST", `ws/assistant/agents/${ag}/toggle`, {}, t.owen.cookie)).pending).toBe(false);
    expect((await adata(t.owen.cookie)).agents.find((a) => a.id === ag)?.status).toBe("Paused");
    expect((await call("POST", "ws/assistant/agents/pause-all", { reason: "Reviewing every agent this week" }, t.owen.cookie)).status).toBe(200);
    expect(log("assistant.agents.paused_all").at(-1)?.target).toMatch(/by Owen Hart/);
    // an employee or an analyst still cannot do any of it (no module)
    for (const c of [t.priya.cookie, t.sam.cookie]) expect((await call("POST", "ws/assistant/agents/pause-all", { reason: "Trying without access here" }, c)).status).toBe(403);
  });
});

describe("GAP-068: the screens and the demonstration follow the same split", () => {
  afterEach(() => appStore.set({ role: "super" }));
  it("shows an Owner the decisions and no AI entry points; exporting agents stays a Company Admin's by default", () => {
    expect(assistantUseBlock("owner", "running an agent")).toBe("Not permitted: running an agent requires admin.");
    expect(assistantDecideBlock("owner", "pausing all agents")).toBeNull(); expect(assistantDecideBlock("analyst", "pausing all agents")).not.toBeNull();
    for (const r of ["owner", "owner2"]) {
      expect(modAllowed(r, "ws", "assistant", true)).toBe(true);
      expect(asstCanDecide(r)).toBe(true); expect(asstCanManage(r)).toBe(false); expect(canUseAi(r)).toBe(false);
      const nav = subNavFor("assistant", r)!; expect(nav.items.map((x) => x[0])).not.toContain("ask"); expect(nav.initial).toBe("agents");
    }
    for (const r of ["admin", "admin2"]) { expect(asstCanManage(r)).toBe(true); expect(canUseAi(r)).toBe(true); expect(subNavFor("assistant", r)!.initial).toBe("ask"); }
    for (const r of ["analyst", "employee", "auditor"]) { expect(asstCanDecide(r) && modAllowed(r, "ws", "assistant", true)).toBe(false); expect(canUseAi(r)).toBe(false); }
    expect(activityRoleAllowed("owner", "agent")).toBe(true);
    expect(exportRoleChoices("assistant")).toEqual(["admin", "owner"]);
    expect(canExportModule({}, "owner", "assistant")).toBe(false); expect(canExportModule({ assistant: ["admin", "owner"] }, "owner", "assistant")).toBe(true);
  });
  it("in the demonstration an Owner pauses and lowers, and is refused running an agent", async () => {
    appStore.set({ role: "owner" });
    await expect(runAgent("AG1")).rejects.toThrow(new SodError("Not permitted: running an agent requires admin."));
    const lowered = await lowerAutonomy("AG1"); expect(lowered!.autonomy).toBe("Suggests only");
    const active = ASST.agents.find((a) => a.status === "Active")!;
    expect((await toggleAgent(active.id))!.agent.status).toBe("Paused");
    await expect(toggleAgent(active.id)).rejects.toThrow("Not permitted: asking to enable an agent requires admin.");
    expect((await pauseAllAgents("Reviewing every agent this week")).paused).toBeGreaterThanOrEqual(0);
  });
});
