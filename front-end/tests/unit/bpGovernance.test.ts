import { beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory, type MemberRow } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { approversAmong } from "@/server/ws/common";
import { fourEyesKinds, fourEyesMod } from "@/server/ws/foureyes";
import { RISK_KINDS } from "@/server/ws/risk";
import type { AiSystem } from "@/server/ws/ai";
import type { Issue } from "@/server/ws/issues";
import type { Deps } from "@/server/types";
import type { Actionable } from "@/lib/actionable";
import { DUTIES, NO_COMPLIANCE_LEAD, NO_VENDOR_LEAD, POLICY_APPROVER_NOT_ELIGIBLE, canHoldDuties, isProgrammeKind } from "@/lib/duties";
import { ROPA_TEMPLATE } from "@/lib/ropaRegister";
import { FOUR_EYES_DECIDED_IN, ISSUE_CLOSED_DELETE_BLOCK, ISSUE_WORK_DELETE_BLOCK, SERVER_KINDS, aiNeedsReview } from "@/lib/rulesWs";
import { totpAt } from "@/lib/totp";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { addTask, deleteIssue, linkIssue, saveRca, setIssueStatus, toggleTask, whyCannotDelete } from "@/features/issues/services/issues";
import { decideRequest } from "@/features/work/services/owned";
import { approveFria, saveBias, saveFria, submitFria, toggleReview } from "@/features/ai/services/ai";
import { aiFind, aiInit } from "@/features/ai/lib/ai";

const ws = vi.hoisted(() => ({ wsPost: vi.fn<(path: string, body?: Record<string, unknown>) => Promise<unknown>>(), loadWorkspace: vi.fn(async () => undefined) }));
vi.mock("@/services/ws", async (orig) => ({ ...(await orig<typeof import("@/services/ws")>()), ...ws }));

/* Governance fixes from the GRC blueprint review: BP-001 (closed issues), BP-003 (who decides a programme request on the Regulated plan) and
   BP-009 (the review of an AI system). Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(async () => {
  clock = 1_800_000_000_000; used.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function person(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  if (role === "super") dir.staff.set(id, "super"); else dir.addMember(ACME, id, role);
  return id;
}
async function member(email: string, role: string, name: string) {
  const id = await person(email, role, name); return { id, cookie: await signIn(email) };
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return cookieOf(v);
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const regulated = () => dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
const duty = (id: string, ...x: string[]) => { dir.memberships.find((m) => m.userId === id)!.duties = x; };
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
const WHY = "Checked against the record";
async function people() {
  const jordan = await member("jordan@acme.example.test", "admin", "Jordan Avery"); const casey = await member("casey@acme.example.test", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example.test", "owner", "Owen Hart"); const ana = await member("ana@acme.example.test", "analyst", "Ana Silva");
  const priya = await member("priya@acme.example.test", "employee", "Priya Nair");
  return { jordan, casey, owen, ana, priya };
}
const system = (id: string, role = "admin"): Actor => ({ id, name: "Jordan Avery", role, tenantId: ACME, ip: "198.51.100.7", committed: [] });

describe("BP-001: closed issues", () => {
  const raise = async (c: string, ownerId: string, sev = "Medium") => body<{ id: string }>(await call("POST", "ws/issues", { title: "Open admin port", sev, ownerId, due: day(10) }, c)).id;
  const issue = async (c: string, id: string) => body<{ issues: Issue[] }>(await call("GET", "ws/data/issues", {}, c)).issues.find((x) => x.id === id)!;
  const status = (c: string, id: string, b: Record<string, unknown>) => call("POST", `ws/issues/${id}/status`, b, c);
  const del = (c: string, id: string, reason = "Raised in error, duplicate") => call("POST", `ws/issues/${id}/delete`, { reason }, c);

  it("a closed issue is never deleted; any other needs a reason of at least 10 characters, kept in the log", async () => {
    const { jordan, owen } = await people();
    const closed = await raise(jordan.cookie, owen.id); await status(jordan.cookie, closed, { status: "Closed" });
    expect(error(await del(jordan.cookie, closed))).toBe(ISSUE_CLOSED_DELETE_BLOCK);
    const slip = await raise(jordan.cookie, owen.id);
    for (const r of ["", "too short"]) { const x = await del(jordan.cookie, slip, r); expect(x.status).toBe(400); expect(error(x)).toMatch(/reason of at least 10 characters for deleting/); }
    expect((await del(jordan.cookie, slip)).status).toBe(200);
    expect(log("issue.deleted").map((x) => x.target)).toEqual([`${slip} (Medium) by Jordan Avery; reason: Raised in error, duplicate`]);
  });
  it("an issue that ever had progress, a task, a root cause or a closure request is never deleted", async () => {
    const { jordan, casey, owen, priya } = await people();
    const refused = async (id: string) => expect(error(await del(jordan.cookie, id)), id).toBe(ISSUE_WORK_DELETE_BLOCK);
    const moved = await raise(jordan.cookie, owen.id); await status(jordan.cookie, moved, { status: "In progress" }); await status(jordan.cookie, moved, { status: "Open" }); await refused(moved);
    const task = await raise(jordan.cookie, owen.id); await call("POST", `ws/issues/${task}/tasks`, { text: "Close the port" }, jordan.cookie); await refused(task);
    const rca = await raise(jordan.cookie, owen.id); await call("POST", `ws/issues/${rca}/rca`, { rootCause: "Old rule" }, jordan.cookie); await refused(rca);
    const reopened = await raise(jordan.cookie, owen.id); await status(jordan.cookie, reopened, { status: "Closed" }); await status(jordan.cookie, reopened, { status: "Open", reason: "It came back" }); await refused(reopened);
    // from My Work: a progress note, and a closure proposed and then withdrawn
    const noted = await raise(jordan.cookie, priya.id); await call("POST", `ws/work/owned/issues/${noted}/notes`, { text: "Looking into it" }, priya.cookie); await refused(noted);
    const asked = await raise(jordan.cookie, priya.id); await call("POST", `ws/work/owned/issues/${asked}/closure`, { note: "The port is closed now" }, priya.cookie);
    await refused(asked); await call("POST", `ws/work/owned/issues/${asked}/closure/withdraw`, {}, priya.cookie); await refused(asked);
    void casey;
  });
  it("an issue from before the progress marker is refused on its own audit entries", async () => {
    const { jordan, owen } = await people(); const id = await raise(jordan.cookie, owen.id);
    await status(jordan.cookie, id, { status: "In progress" }); await status(jordan.cookie, id, { status: "Open" });
    await d.ws.tx(system(jordan.id), clock, async (t) => { const r = (await t.get<Issue>("issue", id))!; delete r.data.progressed; await t.update("issue", id, r.data, r.version); });
    expect(error(await del(jordan.cookie, id))).toBe(ISSUE_WORK_DELETE_BLOCK);
  });
  it("reopening needs a reason and keeps every closure and verification on the issue", async () => {
    const { jordan, casey, owen } = await people(); const id = await raise(jordan.cookie, owen.id, "High");
    const close = async (note: string) => { expect((await call("POST", `ws/issues/${id}/closure`, { note }, jordan.cookie)).status).toBe(200); expect((await call("POST", `ws/issues/${id}/closure/decision`, { decision: "verify", note: "Scanned: port closed" }, casey.cookie)).status).toBe(200); };
    await close("First firewall rule added");
    for (const reason of [undefined, "again"]) { const r = await status(jordan.cookie, id, { status: "Open", reason }); expect(r.status).toBe(400); expect(error(r)).toMatch(/at least 10 characters for reopening/); }
    expect((await issue(jordan.cookie, id)).status).toBe("Closed");
    expect((await status(jordan.cookie, id, { status: "Open", reason: "The port is open again" })).status).toBe(200);
    await close("Second firewall rule added"); await status(casey.cookie, id, { status: "In progress", reason: "The rule was reverted" });
    const x = await issue(jordan.cookie, id);
    expect(x.verification).toBeUndefined(); expect(x.closure).toBeUndefined();
    expect(x.closures!.map((c) => [c.closure!.note, c.verification!.by, c.reopenedBy, c.reason])).toEqual([
      ["First firewall rule added", "Casey Morgan", "Jordan Avery", "The port is open again"], ["Second firewall rule added", "Casey Morgan", "Casey Morgan", "The rule was reverted"]]);
    expect(log("issue.status.changed").at(-1)!.target).toMatch(/reason: The rule was reverted; earlier verification kept/);
  });
  it("a rejected or withdrawn proposal is never shown as part of a later direct closure", async () => {
    const { jordan, casey, priya } = await people();
    for (const end of ["reject", "withdraw"]) {
      const id = await raise(jordan.cookie, priya.id);
      expect((await call("POST", `ws/work/owned/issues/${id}/closure`, { note: "Patched the server" }, priya.cookie)).status).toBe(200);
      const r = end === "reject" ? await call("POST", `ws/issues/${id}/closure/decision`, { decision: "reject", note: "The scan still fails" }, casey.cookie) : await call("POST", `ws/work/owned/issues/${id}/closure/withdraw`, {}, priya.cookie);
      expect(r.status, end).toBe(200);
      expect((await status(jordan.cookie, id, { status: "Closed" })).status).toBe(200);
      expect((await status(jordan.cookie, id, { status: "Open", reason: "The port is open again" })).status).toBe(200);
      const h = (await issue(jordan.cookie, id)).closures!; expect(h, end).toHaveLength(1);
      expect(h[0].closure, end).toBeUndefined(); expect(h[0].closedBy, end).toMatchObject({ by: "Jordan Avery" });
    }
  });
  it("an issue closed directly before the closer was kept takes them from its audit log when reopened", async () => {
    const { jordan, casey, owen } = await people(); const id = await raise(jordan.cookie, owen.id);
    await status(casey.cookie, id, { status: "Closed" }); const closedOn = day(0);
    await d.ws.tx(system(jordan.id), clock, async (t) => { const r = (await t.get<Issue>("issue", id))!; delete r.data.closedBy; await t.update("issue", id, r.data, r.version); });
    clock += 3 * 86400_000;
    expect((await status(await signIn("jordan@acme.example.test"), id, { status: "Open", reason: "The port is open again" })).status).toBe(200);
    const x = await d.ws.tx(system(jordan.id), clock, async (t) => (await t.get<Issue>("issue", id))!.data);
    expect(x.closures).toMatchObject([{ closedBy: { by: "Casey Morgan", byId: casey.id, at: closedOn }, reopenedBy: "Jordan Avery", reason: "The port is open again" }]);
  });
  it("root cause, tasks and links do not change while a closure waits or after it", async () => {
    const { jordan, casey, owen } = await people(); const id = await raise(jordan.cookie, owen.id, "High");
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
    await call("POST", `ws/issues/${id}/tasks`, { text: "Close the port" }, jordan.cookie);
    const tries = () => Promise.all([["rca", { rootCause: "Rewritten" }], ["tasks", { text: "Another" }], ["tasks/0/toggle", {}], ["links", { kind: "control", value: "GOV-1" }]].map(([p, b]) => call("POST", `ws/issues/${id}/${p}`, b as Record<string, unknown>, jordan.cookie)));
    await call("POST", `ws/issues/${id}/closure`, { note: "Firewall rule added" }, jordan.cookie);
    for (const r of await tries()) { expect(r.status).toBe(403); expect(error(r)).toMatch(/closure is awaiting verification/); }
    await call("POST", `ws/issues/${id}/closure/decision`, { decision: "verify", note: "Scanned: port closed" }, casey.cookie);
    for (const r of await tries()) { expect(r.status).toBe(403); expect(error(r)).toMatch(/This issue is closed/); }
    expect(await issue(jordan.cookie, id)).toMatchObject({ rootCause: "", tasks: [{ done: false }], linkedControls: [] });
  });
  it("the demonstration follows the same rules", async () => {
    appStore.set({ role: "admin" });
    DATA.issues.unshift({ id: "R-B1", title: "Demo entry", sev: "Low", status: "Open", owner: "Owen Hart", due: "Due 14d", createdBy: "Jordan Avery" }, { id: "R-B2", title: "Demo duplicate", sev: "Low", status: "Open", owner: "Owen Hart", due: "Due 14d", createdBy: "Jordan Avery" });
    await addTask("R-B1", "A task"); await setIssueStatus("R-B1", "Closed");
    const i = DATA.issues.find((x) => x.id === "R-B1")!;
    expect(whyCannotDelete(i)).toBe(ISSUE_CLOSED_DELETE_BLOCK);
    for (const f of [() => saveRca("R-B1", "x", ""), () => addTask("R-B1", "x"), () => toggleTask("R-B1", 0), () => linkIssue("R-B1", "risk", "RK-01")]) await expect((async () => f())()).rejects.toThrow(/This issue is closed/);
    await setIssueStatus("R-B1", "Open", "It came back again");
    expect(i.closures).toMatchObject([{ closedBy: { by: "Jordan Avery" }, reason: "It came back again" }]); expect(whyCannotDelete(i)).toBe(ISSUE_WORK_DELETE_BLOCK);
    // a proposal that was rejected stays out of the next closure's history; one that was verified is kept
    i.closure = { approvalId: "AP-old", by: "Owen Hart", at: "2026-12-01", note: "Rejected proposal" };
    await setIssueStatus("R-B1", "Closed"); await setIssueStatus("R-B1", "Open", "It came back again"); expect(i.closures[1].closedBy).toBeTruthy(); expect(i.closures[1].closure).toBeUndefined();
    Object.assign(i, { status: "Closed", closure: { approvalId: "AP-new", by: "Owen Hart", at: "2026-12-02", note: "Patched" }, verification: { approvalId: "AP-new", by: "Casey Morgan", at: "2026-12-02", note: "Checked", proposedBy: "Owen Hart" } });
    await setIssueStatus("R-B1", "Open", "It came back again"); expect(i.closures[2]).toMatchObject({ closure: { note: "Patched" }, verification: { note: "Checked" } });
    await expect((async () => deleteIssue("R-B2", "short"))()).rejects.toThrow(/reason of at least 10 characters/);
    await deleteIssue("R-B2", "Entered twice by mistake"); expect(DATA.issues.some((x) => x.id === "R-B2")).toBe(false);
  });
});

/** Who each kind's request asks for (`approverRoles` where it is made). A kind missing here fails the first test below. */
const ADMIN = ["admin"]; const BOTH = ["admin", "owner"];
const ASKS: Record<string, string[]> = {
  "ai.guardrail": BOTH, "ai.archive": BOTH, "ai.enable": ADMIN, "ai.mask": ADMIN, "assistant.agent.enable": BOTH, "assistant.agent.autonomy": BOTH, "assistant.agent.recertify": BOTH, "assistant.mcp.grant": BOTH,
  "api.key": ADMIN, "api.webhook": ADMIN, "integration.connect": ADMIN, "export.permission.widen": ADMIN, "export.stepup.relax": ADMIN, "export.secret.unblock": ADMIN, "scim.token": ADMIN, "scim.mapping": ADMIN,
  "ropa.version": ADMIN, "ropa.retire": ADMIN, "policy.window.lengthen": ADMIN, "vendor.settings.critical-approvers": ADMIN,
  "vendor.request.critical": BOTH, "vendor.gate": BOTH, "vendor.tier": BOTH, "vendor.waiver": BOTH, "vendor.portal.mfa-reset": BOTH, "trust.publish": BOTH, "trust.public-page": BOTH, "trust.section-controls": BOTH, "trust.nda": BOTH, "q.send": BOTH, "q.publish": BOTH,
  "risk.board-evidence": BOTH, "risk.acceptance.committee": BOTH, "risk.acceptance.second": BOTH, "risk.owner-acceptance": ["admin", "analyst"], "risk.import": ADMIN,
  "issue.close": ["admin", "owner", "analyst"], "report.distribution": ADMIN, "report.domain": ADMIN, "evidence.delete": ADMIN, "control.exception": BOTH, "control.restore": BOTH, "policy.emergency": BOTH, "policy.approve": BOTH,
  "mfa-reset-member": BOTH, "password-recovery-member": BOTH, offboard: BOTH, "access-request": BOTH,
  "incident.close": BOTH, "incident.breach": ADMIN, "incident.rule": ADMIN,
};
const MOD: Record<string, string> = { "policy.approve": "policies", "risk.acceptance.committee": "risk" };
const modOf = (k: string) => fourEyesMod(k) ?? FOUR_EYES_DECIDED_IN[k] ?? MOD[k];
const KINDS = [...new Set([...fourEyesKinds(), ...Object.keys(FOUR_EYES_DECIDED_IN), ...SERVER_KINDS, ...RISK_KINDS, "report.domain"])].sort();

describe("BP-003: every four-eyes kind has someone who can decide it", () => {
  it("the table above lists every kind and its module", () => { expect(Object.keys(ASKS).sort()).toEqual(KINDS); for (const k of KINDS) expect(modOf(k), k).toBeTruthy(); });
  const row = (role: string, x: string[]): MemberRow => ({ userId: `${role}+${x.join("+")}`, person: role, email: "x@acme.example.test", role, status: "Active", since: 0, duties: x });
  // each role alone and with each single extra duty, put in force as the plan allows (dutiesOf)
  const rows = ["admin", "owner", "analyst", "employee", "auditor", "vendor", "viewer", "billing"].flatMap((r) => [row(r, []), ...(canHoldDuties(r) ? DUTIES.map((x) => row(r, [x])) : [])]);
  for (const tier of ["standard", "regulated"] as const) it.each(KINDS)(`${tier}: %s`, (kind) => {
    const can = approversAmong(rows, { ...system("someone-else"), tier }, modOf(kind), { kind, approverRoles: ASKS[kind] }).map((m) => m.id);
    expect(can).not.toEqual([]);
    expect(can.filter((x) => /^(auditor|vendor|viewer|billing)/.test(x))).toEqual([]);
    if (tier === "standard" && !["risk.board-evidence", "risk.acceptance.committee"].includes(kind)) expect(can.every((x) => ASKS[kind].includes(x.split("+")[0])), "the roles, as before").toBe(true);
    // a breach decision is confirmed by a Company Admin on every plan, and by nobody else (owner decision O7 of 2027-01-01)
    if (kind === "incident.breach") { expect(can).toContain("admin+"); expect(can.filter((x) => !x.startsWith("admin+"))).toEqual([]); }
    if (tier === "regulated" && isProgrammeKind(kind) && !["risk.board-evidence", "risk.acceptance.committee"].includes(kind)) {
      expect(can).toEqual(expect.arrayContaining(["owner+compliance_lead", "employee+compliance_lead"])); // whatever their base role
      expect(can.includes("analyst+compliance_lead"), "a Risk Analyst: every kind but the vendor ones (owner decision of 2026-12-26)").toBe(!kind.startsWith("vendor."));
      expect(can.filter((x) => x.startsWith("admin"))).toEqual([]); // a Workspace Admin never
    }
  });
});

describe("BP-003: a Compliance Lead decides on the Regulated plan", () => {
  const actionable = async (c: string) => body<Actionable>(await call("GET", "ws/data/actionable", {}, c));
  const four = (c: string, id: string, x = "approve") => call("POST", `ws/four-eyes/${id}/${x}`, { reason: WHY }, c);
  const mine = async (c: string, kind: string) => { const a = await actionable(c); const r = a.owned?.requests?.find((x) => x.kind === kind); if (r) expect(a.tasks.find((t) => t.id === `approval:${r.id}`)).toMatchObject({ own: `request:${r.id}`, path: null, decision: true }); return r; };
  async function activity(c: string) {
    const id = body<{ id: string }>(await call("POST", "ws/ropa", { template: ROPA_TEMPLATE[0].id, fields: { role: "controller" } }, c)).id;
    return { id, submit: () => call("POST", `ws/ropa/${id}/submit`, { note: "First version for the register" }, c) };
  }
  it("Standard: a processing activity is approved by a second admin, and the duty opens nothing", async () => {
    const { jordan, casey, priya } = await people(); duty(priya.id, "compliance_lead");
    const a = await activity(jordan.cookie); const r = body<{ approvalId: string }>(await a.submit());
    expect(await mine(priya.cookie, "ropa.version")).toBeUndefined(); expect((await four(priya.cookie, r.approvalId)).status).toBe(403);
    expect((await four(casey.cookie, r.approvalId)).status).toBe(200);
  });
  it("Regulated: a processing activity is submitted only when a Compliance Lead can approve it, then approved and retired by one who is a Member", async () => {
    const { jordan, casey, owen, priya } = await people(); regulated();
    const a = await activity(jordan.cookie); const none = await a.submit();
    expect(none.status).toBe(400); expect(error(none)).toBe(NO_COMPLIANCE_LEAD); // another admin does not count
    duty(priya.id, "compliance_lead");
    const r = body<{ approvalId: string }>(await a.submit());
    const seen = (await mine(priya.cookie, "ropa.version"))!;
    expect(seen).toMatchObject({ id: r.approvalId, requestedBy: "Jordan Avery" }); expect(seen.facts).toContainEqual({ label: "Purpose", value: ROPA_TEMPLATE[0].purpose });
    expect((await actionable(owen.cookie)).owned?.requests).toBeUndefined();
    expect((await call("GET", "ws/ropa", {}, priya.cookie)).status).toBe(403); // the request, never the module
    expect((await call("GET", "ws/data/auditlog", {}, priya.cookie)).status).not.toBe(200);
    expect(error(await four(casey.cookie, r.approvalId))).toMatch(/decided by a Compliance Lead/); expect((await four(owen.cookie, r.approvalId)).status).toBe(403);
    expect(body(await four(priya.cookie, r.approvalId))).toEqual({ status: "Approved" });
    expect(log("ropa.version.approved")[0].target).toMatch(/requested by Jordan Avery, approved by Priya Nair/);
    const q = body<{ approvalId: string }>(await call("POST", `ws/ropa/${a.id}/retire`, { reason: "The process has ended" }, jordan.cookie));
    expect((await mine(priya.cookie, "ropa.retire"))!.facts).toContainEqual({ label: "Reason", value: "The process has ended" });
    expect((await four(priya.cookie, q.approvalId)).status).toBe(200); expect(await mine(priya.cookie, "ropa.retire")).toBeUndefined();
  });
  it.each([["ws/policy-settings", { hours: 72, reason: "Approvers travel often" }, "policy.window.lengthen"], ["ws/vendor-settings/critical-approvers", { people: 2, reason: "A small team this year" }, "vendor.settings.critical-approvers"]] as const)("Regulated: %s is relaxed by a Compliance Lead", async (path, b, kind) => {
    const { jordan, casey, ana, priya } = await people(); regulated(); const vendors = kind.startsWith("vendor.");
    if (vendors) duty(ana.id, "compliance_lead"); // a Risk Analyst with the duty does not count for vendors
    expect(error(await call("POST", path, { ...b }, jordan.cookie))).toBe(vendors ? NO_VENDOR_LEAD : NO_COMPLIANCE_LEAD);
    duty(priya.id, "compliance_lead");
    const r = await call("POST", path, { ...b }, jordan.cookie); expect(r.status).toBe(202); const id = body<{ pending: string }>(r).pending;
    expect((await mine(priya.cookie, kind))!.facts).toContainEqual({ label: "Reason", value: b.reason });
    if (vendors) { expect(await mine(ana.cookie, kind)).toBeUndefined(); expect((await four(ana.cookie, id)).status).toBe(403); }
    expect((await four(casey.cookie, id)).status).toBe(403); expect((await call("GET", path.replace(/\/critical-approvers$/, ""), {}, priya.cookie)).status).toBe(403);
    expect((await four(priya.cookie, id)).status).toBe(200);
  });
  it("Regulated: evidence deletion, an issue closure and a risk import are decided by a Member who is a Compliance Lead, through their own routes", async () => {
    const { jordan, casey, owen, ana, priya } = await people(); regulated(); duty(priya.id, "compliance_lead");
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 minutes", type: "Record" }, ana.cookie)).id;
    const asked = await call("POST", `ws/evidence/${ev}/delete-requests`, { reason: "Uploaded by mistake", category: "error" }, jordan.cookie); expect(error(asked)).toBe(""); expect(asked.status).toBe(200);
    expect((await mine(priya.cookie, "evidence.delete"))!.facts).toContainEqual({ label: "Reason", value: "Uploaded by mistake" });
    expect(error(await call("POST", `ws/evidence/${ev}/delete-requests/approve`, { reason: WHY }, casey.cookie))).toMatch(/decided by a Compliance Lead/);
    expect((await call("GET", "ws/data/evidence", {}, priya.cookie)).status).toBe(403);
    expect((await call("POST", `ws/evidence/${ev}/delete-requests/approve`, { reason: WHY }, priya.cookie)).status).toBe(200);

    const iss = body<{ id: string }>(await call("POST", "ws/issues", { title: "Open admin port", sev: "High", ownerId: owen.id, due: day(10) }, jordan.cookie)).id;
    await call("POST", `ws/issues/${iss}/closure`, { note: "Firewall rule added" }, jordan.cookie);
    expect((await mine(priya.cookie, "issue.close"))!.facts).toContainEqual({ label: "What was fixed", value: "Firewall rule added" });
    expect((await call("POST", `ws/issues/${iss}/tasks`, { text: "x" }, priya.cookie)).status).toBe(403); // the decision only
    expect((await call("POST", `ws/issues/${iss}/closure/decision`, { decision: "verify", note: WHY }, priya.cookie)).status).toBe(200);

    await call("POST", "ws/risks", { title: "Core outage", ownerId: owen.id, l: 3, i: 3, rl: 2, ri: 2 }, ana.cookie);
    const imp = body<{ approvalId: string }>(await call("POST", "ws/risks/import", { fileName: "reg.csv", scale: "1-5", rows: [{ id: "RK-01", title: "Core banking outage", l: 3, i: 3, rl: 2, ri: 2 }] }, ana.cookie)).approvalId;
    expect((await mine(priya.cookie, "risk.import"))!.facts).toContainEqual({ label: "File", value: "reg.csv" });
    expect((await call("GET", `ws/risk-imports/${imp}`, {}, priya.cookie)).status).toBe(200); expect((await call("GET", `ws/risk-imports/${imp}`, {}, casey.cookie)).status).toBe(403);
    expect((await call("POST", `ws/risk-imports/${imp}/approve`, { reason: WHY }, casey.cookie)).status).toBe(403);
    expect((await call("POST", `ws/risk-imports/${imp}/approve`, { reason: WHY }, priya.cookie)).status).toBe(200);
  });
  it("Regulated: an evidence deletion is not approved from My Work once the evidence changed after the list was read", async () => {
    const { jordan, ana, priya } = await people(); regulated(); duty(priya.id, "compliance_lead");
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 minutes", type: "Record" }, ana.cookie)).id;
    await call("POST", `ws/evidence/${ev}/delete-requests`, { reason: "Uploaded by mistake", category: "error" }, jordan.cookie);
    const seen = (await mine(priya.cookie, "evidence.delete"))!;
    expect((await call("POST", `ws/evidence/${ev}/versions`, { note: "Signed copy received" }, ana.cookie)).status).toBe(200);
    // what My Work sends (features/work/services/owned.ts)
    ws.wsPost.mockRejectedValueOnce(Object.assign(new Error("changed"), { status: 409 }));
    await expect(decideRequest(seen, "approve", WHY)).rejects.toThrow("changed");
    expect(ws.loadWorkspace).toHaveBeenCalledTimes(1); // the list is read again
    ws.wsPost.mockRejectedValueOnce(Object.assign(new Error("No acceptance is waiting for your decision."), { status: 400 }));
    await expect(decideRequest(seen, "approve", WHY)).rejects.toThrow("No acceptance"); expect(ws.loadWorkspace).toHaveBeenCalledTimes(2); // any refusal, as the request may be gone
    ws.wsPost.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 0 })); await expect(decideRequest(seen, "approve", WHY)).rejects.toThrow("offline"); expect(ws.loadWorkspace).toHaveBeenCalledTimes(2);
    const [url, asSent] = ws.wsPost.mock.calls[0]; expect(url).toBe(`/ws/evidence/${ev}/delete-requests/approve`);
    const late = await call("POST", `ws/evidence/${ev}/delete-requests/approve`, asSent, priya.cookie);
    expect(late.status).toBe(409); expect(error(late)).toMatch(/changed since you opened it/);
    const again = (await mine(priya.cookie, "evidence.delete"))!; expect(again.facts[0].value).toMatch(/, v2$/);
    expect((await call("POST", `ws/evidence/${ev}/delete-requests/approve`, { ...asSent, seen: again.seen }, priya.cookie)).status).toBe(200);
  });
  it("Regulated: a Process Owner who is a Compliance Lead gets the requests their role would not decide in My Work, and the others in the module", async () => {
    const { jordan, casey, owen } = await people(); regulated(); duty(owen.id, "compliance_lead");
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 minutes", type: "Record" }, jordan.cookie)).id;
    await call("POST", `ws/evidence/${ev}/delete-requests`, { reason: "Uploaded by mistake", category: "error" }, jordan.cookie);
    const iss = body<{ id: string }>(await call("POST", "ws/issues", { title: "Open admin port", sev: "High", ownerId: casey.id, due: day(10) }, jordan.cookie)).id;
    await call("POST", `ws/issues/${iss}/closure`, { note: "Firewall rule added" }, jordan.cookie);
    expect((await mine(owen.cookie, "evidence.delete"))?.subject).toBe(ev); expect(await mine(owen.cookie, "issue.close")).toBeUndefined();
    expect((await actionable(owen.cookie)).tasks.find((t) => t.path === `/ws/issues/${iss}` && t.decision)).toBeTruthy();
    expect((await call("POST", `ws/evidence/${ev}/delete-requests/reject`, { reason: WHY }, owen.cookie)).status).toBe(200);
  });
  it("a Compliance Lead never decides their own request, nor a workspace one", async () => {
    const { jordan, priya, ana } = await people(); regulated(); duty(priya.id, "compliance_lead"); duty(ana.id, "compliance_lead");
    await call("POST", "ws/risks", { title: "Core outage", ownerId: jordan.id, l: 3, i: 3, rl: 2, ri: 2 }, ana.cookie);
    const own = body<{ approvalId: string }>(await call("POST", "ws/risks/import", { fileName: "reg.csv", scale: "1-5", rows: [{ id: "RK-01", title: "Core banking outage" }] }, ana.cookie)).approvalId;
    expect(error(await call("POST", `ws/risk-imports/${own}/approve`, { reason: WHY }, ana.cookie))).toMatch(/cannot approve your own request/);
    await call("POST", "ws/reports/domains", { domain: "acme.example.org" }, jordan.cookie);
    const dom = body<{ approvals: { id: string; kind: string }[] }>(await call("GET", "ws/data/reports", {}, jordan.cookie)).approvals.find((x) => x.kind === "report.domain")!; expect(dom).toBeTruthy();
    expect((await call("POST", `ws/report-approvals/${dom.id}/approve`, { reason: WHY }, priya.cookie)).status).toBe(403);
    expect((await actionable(priya.cookie)).owned?.requests?.map((x) => x.kind)).toEqual(["risk.import"]);
  });
  it("Regulated: a policy's approver is someone who can decide it", async () => {
    const { jordan, casey, owen } = await people(); regulated();
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Backup policy", body: "Back up daily." }, jordan.cookie)).id;
    expect(error(await call("POST", `ws/policies/${id}/submit`, { approverId: casey.id }, jordan.cookie))).toBe(POLICY_APPROVER_NOT_ELIGIBLE);
    expect((await call("POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie)).status).toBe(200);
  });
});

describe("the owner of an AI system whose role does not open AI governance", () => {
  it("is told that it is back in review with the page they do open", async () => {
    const { jordan, casey, owen, priya } = await people(); const go = async (c: string, p: string, b: Record<string, unknown> = {}) => { const r = await call("POST", `ws/ai/systems${p}`, b, c); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r; };
    for (const [who, link] of [[priya, "/ws/work"], [owen, "/ws/ai"]] as const) {
      const id = body<{ id: string }>(await go(jordan.cookie, "", { name: "Credit scoring", ownerId: who.id, tier: "Medium" })).id;
      await d.ws!.tx(system(jordan.id), clock, async (t) => { const rec = (await t.get<AiSystem>("ai-system", id))!; rec.data.status = "Approved"; await t.update("ai-system", id, rec.data, rec.version); });
      await go(jordan.cookie, `/${id}/eu-classification`, { high: true, transparency: true, area: "Employment & worker management", role: "Deployer" }); await go(casey.cookie, `/${id}/eu-classification/confirm`);
      expect(store.notices.filter((n) => n.userId === who.id && n.text.startsWith(`AI system ${id} `)).map((n) => n.link)).toEqual([link]);
    }
  });
});

describe("BP-009: the review of an AI system", () => {
  type Sys = AiSystem & { obligations: [string, string][] };
  const sys = async (c: string, id: string) => body<{ systems: Sys[] }>(await call("GET", "ws/data/ai", {}, c)).systems.find((x) => x.id === id)!;
  const post = (c: string, id: string, p: string, b: Record<string, unknown> = {}) => call("POST", `ws/ai/systems/${id}/${p}`, b, c);
  /** A system registered by jordan, owned by owen, with a confirmed class. */
  async function setup(high: boolean) {
    const p = await people();
    const id = body<{ id: string }>(await call("POST", "ws/ai/systems", { name: "Credit scoring", ownerId: p.owen.id, tier: "Medium" }, p.jordan.cookie)).id;
    await post(p.jordan.cookie, id, "eu-classification", { high, transparency: true, area: "Employment & worker management", role: "Deployer" });
    expect((await post(p.casey.cookie, id, "eu-classification/confirm")).status).toBe(200);
    return { ...p, id };
  }
  const assess = async (c: string, id: string, status: string, summary = "Rights impacts assessed with mitigations.") => { await post(c, id, "impact-assessment", { status, summary }); return post(c, id, "impact-assessment/submit"); };
  const met = (a: Sys) => a.obligations[0][1];

  it.each(["Not started", "In progress", "Not required"])("high-risk: an assessment recorded as %s is not submitted", async (st) => {
    const { jordan, id } = await setup(true); const r = await assess(jordan.cookie, id, st);
    expect(r.status).toBe(400); expect(error(r)).toMatch(st === "Not required" ? /does not apply to it/ : new RegExp(`recorded as ${st}`)); expect((await sys(jordan.cookie, id)).fria.review).toBe("Draft");
  });
  it("below high-risk: Not required needs a written reason, then is submitted and approved", async () => {
    const { jordan, casey, id } = await setup(false);
    expect(error(await assess(jordan.cookie, id, "Not required", "n/a"))).toMatch(/Write why no impact assessment is required/);
    expect(error(await assess(jordan.cookie, id, "In progress"))).toMatch(/recorded as In progress/);
    expect((await assess(jordan.cookie, id, "Not required", "Drafts text only, no decision on people")).status).toBe(200);
    expect((await post(casey.cookie, id, "impact-assessment/approve")).status).toBe(200); expect((await post(casey.cookie, id, "review")).status).toBe(200);
  });
  it("high-risk: the review needs a bias result of Passed, or Not applicable with a written reason", async () => {
    const { jordan, casey, id } = await setup(true);
    await assess(jordan.cookie, id, "Complete"); expect((await post(casey.cookie, id, "impact-assessment/approve")).status).toBe(200);
    expect(met(await sys(jordan.cookie, id))).toBe("Met");
    const bias = async (status: string, notes = "") => { await post(jordan.cookie, id, "bias-test", { status, notes }); return post(casey.cookie, id, "review"); };
    expect(error(await post(casey.cookie, id, "review"))).toMatch(/needs a bias result first/); // never run
    expect(error(await bias("Issues found"))).toMatch(/found issues/); expect(error(await bias("Not applicable", "n/a"))).toMatch(/Write why a bias test does not apply/);
    expect((await bias("Not applicable", "It ranks documents, never people")).status).toBe(200);
  });
  it("one submitted before this rule is not approved; one approved before it is never Met, blocks the review and marks an Approved system for review", async () => {
    const { jordan, casey, id } = await setup(true);
    const store9 = (f: (a: AiSystem) => void) => d.ws.tx(system(jordan.id), clock, async (t) => { const r = (await t.get<AiSystem>("ai-system", id))!; f(r.data); await t.update("ai-system", id, r.data, r.version); });
    await post(jordan.cookie, id, "impact-assessment", { status: "Not started", summary: "Still to do" });
    await store9((a) => { a.fria.review = "Submitted"; a.fria.submittedById = jordan.id; });
    expect(error(await post(casey.cookie, id, "impact-assessment/approve"))).toMatch(/recorded as Not started.*Return it with changes/);
    await store9((a) => { a.fria.review = "Approved"; a.bias = { status: "Passed", last: "", result: "", by: "" }; });
    expect(met(await sys(jordan.cookie, id))).toBe("Partial"); expect(error(await post(casey.cookie, id, "review"))).toMatch(/approved one is recorded as Not started/);
    await store9((a) => { a.status = "Approved"; });
    const a = await sys(jordan.cookie, id); expect(a.status).toBe("Approved"); expect(aiNeedsReview(a)).toMatch(/Complete impact assessment/); // not changed, shown
    await store9((x) => { x.fria.status = "Complete"; }); expect(aiNeedsReview(await sys(jordan.cookie, id))).toBeNull();
  });
  it("the demonstration follows the same rules", async () => {
    appStore.set({ role: "admin" }); const a = aiInit(aiFind("AI-02")); a.status = "In review";
    const risk = () => a.obligations.find((o: string[]) => o[0].startsWith("Risk management"))[1];
    await saveFria("AI-02", { status: "In progress", summary: "Half of it" }); expect(risk()).toBe("Partial");
    expect(await submitFria("AI-02")).toMatchObject({ ok: false, msg: expect.stringMatching(/recorded as In progress/) });
    await saveFria("AI-02", { status: "Complete", summary: "All assessed" }); expect(await submitFria("AI-02")).toMatchObject({ ok: true });
    await saveBias("AI-02", { status: "Due", notes: "" });
    appStore.set({ role: "admin2" }); expect(await toggleReview("AI-02")).toMatchObject({ ok: false, msg: expect.stringMatching(/approved impact assessment first/) });
    expect(await approveFria("AI-02")).toMatchObject({ ok: true }); expect(risk()).toBe("Met");
    expect(await toggleReview("AI-02")).toMatchObject({ ok: false, msg: expect.stringMatching(/needs a bias result first/) });
    await saveBias("AI-02", { status: "Passed", notes: "Within thresholds" }); expect(await toggleReview("AI-02")).toMatchObject({ ok: true, completed: true });
  });
});
