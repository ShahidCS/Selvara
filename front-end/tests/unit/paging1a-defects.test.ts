import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, WS_LIST_LIMIT } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* Paging phase 1a: the correctness-critical checks no longer depend on the store's list limit (5,000 records of a kind, the oldest). Each
   test fills a kind past the limit with older records and makes the record that matters the newest, then checks the rule through `handle`,
   as /api runs it: a risk import that updates a risk past the limit waits for a second admin; an admin-level grant past the limit makes a
   system or a person privileged; offboarding reaches every grant, request and delegation (at most 500 items a run, the rest recorded and
   continued); an agent's rejected change past the limit blocks its autonomy. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); ACME = dir.addCompany("acme-eu", "Acme Test Co");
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
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, name, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  return { jordan: await member("jordan@acme.example", "admin", "Jordan Avery"), casey: await member("casey@acme.example", "admin", "Casey Morgan"),
    owen: await member("owen@acme.example", "owner", "Owen Hart"), ana: await member("ana@acme.example", "analyst", "Ana Silva"), priya: await member("priya@acme.example", "employee", "Priya Nair") };
}
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const row = (kind: string, id: string) => ws.rows.get(`${ACME}\u0000${kind}\u0000${id}`);
/** Seeds `n` records of `kind` straight into the stand-in, all older than anything the test does next (so they fill the list's limit). */
function fill(kind: string, n: number, make: (i: number) => Record<string, unknown>, prefix = "OLD") {
  const base = clock - 365 * 86400_000;
  for (let i = 1; i <= n; i++) { const id = `${prefix}-${i}`; ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data: { id, ...make(i) }, version: 1, created: base + i }); }
}
/** One record, created now: the newest of its kind (the one past the list's limit). */
function newest(kind: string, id: string, data: Record<string, unknown>) { clock += 1; ws.rows.set(`${ACME}\u0000${kind}\u0000${id}`, { tenantId: ACME, kind, id, data: { id, ...data }, version: 1, created: clock }); }
const listed = async (kind: string) => (await ws.tx({ id: "", name: "Test", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, clock, (t) => t.list(kind))).map((x) => x.id);

describe("paging phase 1a: risk import", () => {
  it("an import that updates a risk past the list's limit waits for the risk.import approval of a second admin", async () => {
    const { jordan, ana, owen } = await team();
    fill("risk", WS_LIST_LIMIT + 1, (i) => ({ title: `Older risk ${i}`, status: "Open", review: "Draft", owner: "Owen Hart", ownerId: owen.id, l: 2, i: 2, rl: 1, ri: 1, history: [], actions: [], linked: [] }));
    expect(body<{ id: string }>(await call("POST", "ws/risks", { title: "Ransomware on file shares", ownerId: owen.id }, ana.cookie)).id).toBe("RK-01"); // risk #5,002
    expect(await listed("risk")).not.toContain("RK-01"); // the list stops at the oldest 5,000
    const r = body<{ staged?: boolean; nUpd: number; approvalId?: string }>(await call("POST", "ws/risks/import", { fileName: "reg.csv", scale: "1-5", rows: [{ id: "RK-01", title: "Changed by a file" }, { title: "A new one" }] }, ana.cookie));
    expect(r).toMatchObject({ staged: true, nUpd: 1 });
    expect((row("risk", "RK-01")!.data as { title: string }).title).toBe("Ransomware on file shares"); // nothing applied yet
    expect(log("risk.register.imported")).toEqual([]);
    expect(body<{ nUpd: number }>(await call("POST", `ws/risk-imports/${r.approvalId}/approve`, { reason: "Checked the file against the register" }, jordan.cookie)).nUpd).toBe(1);
    expect((row("risk", "RK-01")!.data as { title: string }).title).toBe("Changed by a file");
  });
});

describe("paging phase 1a: privileged access past the list's limit", () => {
  const seedGrants = (priyaId?: string) => {
    fill("grant", WS_LIST_LIMIT, (i) => ({ userId: `other-${i}`, user: `Other ${i}`, system: "Wiki", level: "Read", status: "Active", granted: "2026-01-01" }));
    if (priyaId) newest("grant", "G-LAST", { userId: priyaId, user: "Priya Nair", system: "Billing System", level: "Admin", status: "Active", granted: "2027-01-01" }); // grant #5,001
  };
  it("an admin-level grant past the limit makes its system privileged: the access request needs a second approver", async () => {
    const { jordan, casey, priya, ana } = await team();
    seedGrants(); newest("grant", "G-LAST", { userId: casey.id, user: "Casey Morgan", system: "Billing System", level: "Admin", status: "Active", granted: "2027-01-01" });
    const id = body<{ id: string }>(await call("POST", "ws/access/requests", { system: "billing system", level: "Read", reason: "Month-end close" }, priya.cookie)).id;
    const r = body<{ stage: string; status: string; approvalId?: string }>(await call("POST", `ws/access/requests/${id}/decision`, { decision: "Approved", reason: "Month-end close confirmed" }, jordan.cookie));
    expect(r).toMatchObject({ stage: "second", status: "Pending" }); expect(r.approvalId).toBeTruthy();
    expect([...ws.rows.values()].filter((x) => x.kind === "grant" && (x.data as { userId: string }).userId === priya.id)).toEqual([]); // not granted yet
    // recording the same access found elsewhere is privileged too
    expect((await call("POST", "ws/access/grants", { userId: ana.id, system: "Billing System", level: "Read", reason: "Found in the billing admin export" }, jordan.cookie)).status).toBe(202);
    const data = body<{ requests: { id: string; privileged: boolean }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie));
    expect(data.requests.find((q) => q.id === id)!.privileged).toBe(true);
  });
  it("a person holding an admin-level grant past the limit is privileged: an MFA reset needs two approvers, offboarding a second admin or owner", async () => {
    const { jordan, casey, priya } = await team();
    seedGrants(priya.id);
    const reset = body<{ needs: number }>(await call("POST", `ws/people/${priya.id}/mfa-reset`, { checks: [true, true, true], reason: "Lost authenticator device", reasonText: "Phone lost on a trip", ticket: "SEC-12", approverId: casey.id }, jordan.cookie));
    expect(reset.needs).toBe(2);
    const off = await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: casey.id }, jordan.cookie);
    expect(off.status).toBe(202); expect(body<{ pending: boolean }>(off).pending).toBe(true);
    expect(dir.memberships.find((m) => m.userId === priya.id)!.status).toBe("Active");
  });
});

describe("paging phase 1a: offboarding reaches everything", () => {
  it("revokes a grant, denies a request and ends delegations past the list's limit", async () => {
    const { jordan, casey, owen } = await team();
    fill("grant", WS_LIST_LIMIT, (i) => ({ userId: `other-${i}`, user: `Other ${i}`, system: "Wiki", level: "Read", status: "Active", granted: "2026-01-01" }));
    fill("access-request", WS_LIST_LIMIT, (i) => ({ userId: `other-${i}`, user: `Other ${i}`, requester: "Other", requesterId: `other-${i}`, system: "Wiki", level: "Read", reason: "x", status: "Pending", stage: "", at: 1 }));
    fill("delegation", WS_LIST_LIMIT, (i) => ({ from: "Other", fromId: `other-${i}`, to: "Another", toId: `another-${i}`, reason: "Leave", createdAt: 1, until: clock + 86400_000 }));
    newest("grant", "G-LAST", { userId: owen.id, user: "Owen Hart", system: "Wiki", level: "Read", status: "Active", granted: "2027-01-01" });
    newest("access-request", "AR-LAST", { userId: owen.id, user: "Owen Hart", requester: "Owen Hart", requesterId: owen.id, system: "Wiki", level: "Write", reason: "Editing", status: "Pending", stage: "", at: clock });
    newest("delegation", "DG-FROM", { from: "Owen Hart", fromId: owen.id, to: "Jordan Avery", toId: jordan.id, reason: "Annual leave", createdAt: clock, until: clock + 5 * 86400_000 });
    newest("delegation", "DG-TO", { from: "Casey Morgan", fromId: casey.id, to: "Owen Hart", toId: owen.id, reason: "Annual leave", createdAt: clock, until: clock + 5 * 86400_000 });
    const off = await call("POST", `ws/people/${owen.id}/offboard`, { transferToId: jordan.id }, casey.cookie); // an owner: privileged
    expect(off.status).toBe(202);
    expect(body<{ status: string }>(await call("POST", `ws/approvals/${body<{ id: string }>(off).id}/approve`, { reason: "Leaver confirmed by HR" }, jordan.cookie)).status).toBe("Approved");
    expect(row("grant", "G-LAST")!.deleted).toBeTruthy();
    expect(row("access-request", "AR-LAST")!.data).toMatchObject({ status: "Denied", decisionReason: "Offboarding" });
    expect(row("delegation", "DG-FROM")!.data).toMatchObject({ revokedBy: "Jordan Avery" }); expect(row("delegation", "DG-TO")!.data).toMatchObject({ revokedBy: "Jordan Avery" });
    expect(row("grant", "OLD-1")!.deleted).toBeFalsy(); expect(row("delegation", "OLD-1")!.data).not.toHaveProperty("revokedAt"); // nobody else's
    expect(log("person.offboarded").at(-1)!.target).toMatch(/^Owen Hart, items → Jordan Avery; 1 access grant\(s\) revoked; 1 request\(s\) denied;/);
    expect(log("person.offboard.partial")).toEqual([]);
  });

  it("changes at most 500 items a run; what is left is shown to admins and owners, audited, and continued until done", async () => {
    const { jordan, casey, owen, ana, priya } = await team();
    for (let i = 1; i <= 520; i++) newest("grant", `GP-${i}`, { userId: priya.id, user: "Priya Nair", system: `System ${i}`, level: "Read", status: "Active", granted: "2027-01-01" });
    for (let i = 1; i <= 30; i++) newest("control", `C-${i}`, { title: `Control ${i}`, owner: "Priya Nair", ownerId: priya.id, status: "Not tested", map: {} });
    const r = body<{ pending: boolean; revoked: number; remaining: Record<string, number>; runId: string }>(await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: jordan.id }, jordan.cookie));
    expect(r).toMatchObject({ pending: false, revoked: 500, remaining: { grants: 20, controls: 30, requests: 0 } });
    expect(dir.memberships.find((m) => m.userId === priya.id)!.status).toBe("Removed"); // access ends in the first run, whatever is left
    expect(log("person.offboard.partial").map((e) => e.target)).toEqual([`Priya Nair (${r.runId}): one run changes at most 500 items; left: 20 access grants, 30 controls; an admin or owner continues it on People`]);
    expect(log("person.offboarded")[0].target).toMatch(/500 access grant\(s\) revoked; .*not finished, left for the next run \(at most 500 items a run\): 20 access grants, 30 controls/);
    const seen = async (cookie: string) => body<{ offboarding?: { id: string; person: string; left: Record<string, number> }[] }>(await call("GET", "ws/data/people", {}, cookie)).offboarding;
    expect((await seen(owen.cookie))!.map((x) => [x.id, x.person, x.left.grants, x.left.controls])).toEqual([[r.runId, "Priya Nair", 20, 30]]);
    expect((await call("GET", "ws/data/people", {}, ana.cookie)).status).toBe(403); // People: admins and owners only
    expect((await call("POST", `ws/people/offboarding/${r.runId}/continue`, {}, ana.cookie)).status).toBe(403);
    expect((await call("POST", `ws/people/offboarding/${r.runId}/continue`, { transferToId: priya.id }, casey.cookie)).body).toEqual({ error: "Transfer owned items to an admin or owner (not the person being offboarded)." });
    const c = body<{ status: string; revoked: number; remaining: Record<string, number> }>(await call("POST", `ws/people/offboarding/${r.runId}/continue`, {}, casey.cookie));
    expect(c).toMatchObject({ status: "Done", revoked: 20, remaining: { grants: 0, controls: 0 } });
    expect([...ws.rows.values()].filter((x) => x.kind === "grant" && !x.deleted && (x.data as { userId: string }).userId === priya.id)).toEqual([]);
    expect([...ws.rows.values()].filter((x) => x.kind === "control" && (x.data as { ownerId: string }).ownerId === priya.id)).toEqual([]);
    expect(log("person.offboard.completed").map((e) => e.target)).toEqual([`Priya Nair (${r.runId}), run 2 by Casey Morgan; nothing left`]);
    expect(await seen(owen.cookie)).toEqual([]);
    expect((await call("POST", `ws/people/offboarding/${r.runId}/continue`, {}, casey.cookie)).body).toEqual({ error: "This offboarding is already finished." });
  });
});

describe("paging phase 1a: an agent's track record", () => {
  const agent = (autonomy: string, extra: Record<string, unknown> = {}) => newest("agent", "AG-1", { name: "Evidence chaser", trigger: "Evidence overdue", runsAs: "Read-only", autonomy, status: "Active", createdBy: "Ana Silva", createdById: "someone-else", createdAt: 1, ...extra });
  const runs = (agentId: string, last: string) => {
    fill("agent-run", WS_LIST_LIMIT, (i) => ({ agentId, agent: "Evidence chaser", at: i, change: "Drafted a reminder", draft: "", recipients: [], decision: "Approved & applied", requestedBy: "Ana Silva", requestedById: "x", records: [] }));
    newest("agent-run", "RUN-LAST", { agentId, agent: "Evidence chaser", at: clock, change: "Drafted a reminder", draft: "", recipients: [], decision: last, requestedBy: "Ana Silva", requestedById: "x", records: [] }); // run #5,001
  };
  it("a person's rejection of its newest change, past the list's limit, blocks raising its autonomy", async () => {
    const { jordan } = await team(); agent("Suggests only"); runs("AG-1", "Rejected");
    expect((await call("POST", "ws/assistant/agents/AG-1/autonomy/raise", { reason: "It has a long clean record" }, jordan.cookie)).body).toEqual({ error: "A person rejected one of its last 3 changes. It needs a clean record before it can act on its own." });
    expect(log("assistant.agent.autonomy_requested")).toEqual([]);
  });
  it("and blocks its recertification", async () => {
    const { jordan } = await team(); agent("Acts (logged)", { certifiedUntil: clock + 30 * 86400_000, certifiedBy: "Owen Hart" }); runs("AG-1", "Rejected after applying");
    expect((await call("POST", "ws/assistant/agents/AG-1/recertify", { reason: "Quarterly attestation done" }, jordan.cookie)).body).toEqual({ error: "A person rejected one of its last 3 changes. Lower it and let it earn its way back." });
  });
  it("a clean newest record still lets it be raised", async () => {
    const { jordan } = await team(); agent("Suggests only"); runs("AG-1", "Applied after review");
    expect((await call("POST", "ws/assistant/agents/AG-1/autonomy/raise", { reason: "It has a long clean record" }, jordan.cookie)).status).toBe(200);
  });
});

describe("My Work's policies", () => {
  it("lists the policies to acknowledge and an emergency change in force without an approval, however many policies the company has", async () => {
    const { jordan, casey, owen, priya } = await team();
    fill("policy", WS_LIST_LIMIT, () => ({ name: "Older policy", ver: "1.0", owner: "Owen Hart", ownerId: owen.id, versions: [], exceptions: [], changeLog: [] }));
    const version = (ver: string, more: Record<string, unknown>) => ({ ver, name: "Remote work", body: "Text", cycle: 12, author: "Owen Hart", authorId: owen.id, status: "Published", publishedAt: "2027-01-02", effective: "2027-01-02", ...more });
    newest("policy", "POL-99", { name: "Remote work", ver: "1.1", owner: "Owen Hart", ownerId: owen.id, versions: [version("1.0", { status: "Superseded" }), version("1.1", { emergency: true, exceptionId: "PX-1" })], changeLog: [],
      exceptions: [{ id: "PX-1", ver: "1.1", status: "Rejected", by: "Jordan Avery", byId: jordan.id, at: "2027-01-02", dueBy: "2027-01-09", reason: "Active incident", approvalId: "none", decidedBy: "Casey Morgan", decidedAt: "2027-01-03" }] });
    const work = async (c: string) => body<{ tasks: { id: string }[]; acks: { policyId: string }[] }>(await call("GET", "ws/data/actionable", {}, c));
    expect((await work(priya.cookie)).acks.map((x) => x.policyId)).toEqual(["POL-99"]);
    expect((await work(casey.cookie)).tasks.map((x) => x.id)).toContain("policy-unapproved:POL-99");
  });
});
