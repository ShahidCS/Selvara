import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { giveFile } from "./evidenceFixtures";

/* The segregation-of-duties fixes of docs/rbac-gap-report.md (GAP-040, 089, 043, 005, 027, 016, 017, 003) through `handle`, as /api runs
   them, against the in-memory stand-ins. Each test shows the path the gap described is now closed, and that the legitimate path still works.
   Synthetic people and companies only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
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
async function login(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, cookie: await login(email) };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => (r.body as { error?: string }).error ?? "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
/** WS6: the approver opens the version (served and recorded) before deciding, and names the hash it was shown. */
const review = async (cookie: string, id: string) => body<{ hash: string }>(await call("POST", `ws/policies/${id}/review`, {}, cookie)).hash;
/** WS6: an emergency change is opened (its emergency version served and recorded) before its retrospective decision. */
const exReview = async (cookie: string, id: string, ex: string) => body<{ hash: string }>(await call("POST", `ws/policies/${id}/exceptions/${ex}/review`, {}, cookie)).hash;
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const riley = await member("riley@acme.example", "admin", "Riley Quinn");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, riley, owen, priya };
}

describe("Access (GAP-040, GAP-089)", () => {
  it("privileged access found elsewhere is recorded only when a second admin or owner approves it; other access is recorded at once", async () => {
    const { jordan, casey, priya } = await team();
    const grants = async () => body<{ grants: { user: string; system: string; level: string }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie)).grants;
    expect((await call("POST", "ws/access/grants", { userId: priya.id, system: "HR System", level: "Read", reason: "Found in the HR system export" }, jordan.cookie)).status).toBe(204);
    const r = await call("POST", "ws/access/grants", { userId: priya.id, system: "Payroll", level: "Admin", reason: "Found in the payroll admin list" }, jordan.cookie);
    expect(r.status).toBe(202);
    const { id, approvalId } = body<{ pending: boolean; id: string; approvalId: string }>(r);
    expect((await grants()).map((g) => `${g.system}/${g.level}`)).toEqual(["HR System/Read"]);
    expect((await call("POST", "ws/access/grants", { userId: priya.id, system: "payroll", level: "Admin", reason: "Found in the payroll admin list" }, casey.cookie)).body).toEqual({ error: "The same access request is already pending." });
    const reqs = body<{ requests: { id: string; stage: string; status: string; firstApprover: string }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie)).requests;
    expect(reqs.find((q) => q.id === id)).toMatchObject({ stage: "second", status: "Pending", firstApprover: "Jordan Avery" });
    expect((await call("POST", `ws/approvals/${approvalId}/approve`, { reason: "Checked the payroll admin list" }, jordan.cookie)).status).toBe(403); // the recorder
    expect((await call("POST", `ws/approvals/${approvalId}/approve`, { reason: "Checked the payroll admin list" }, casey.cookie)).body).toEqual({ status: "Approved" });
    expect((await grants()).map((g) => `${g.system}/${g.level}`).sort()).toEqual(["HR System/Read", "Payroll/Admin"]);
    expect(log("access.recorded.requested")[0].target).toMatch(/^Priya Nair → Payroll \(Admin\); existing access recorded by Jordan Avery: .*second approver required/);
  });
  it("a privileged recording needs an eligible second approver (not the recorder, not the person)", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const priya = await member("priya@acme.example", "employee", "Priya Nair");
    expect((await call("POST", "ws/access/grants", { userId: priya.id, system: "Vault", level: "Write", reason: "Found in the vault policy export" }, jordan.cookie)).body)
      .toEqual({ error: "Privileged access needs a second approver, and there is no eligible one (not you, not the person)." });
  });
  it("a review of privileged systems is completed by someone other than its creator, at any access level", async () => {
    const { jordan, casey, priya } = await team();
    const r = body<{ approvalId: string }>(await call("POST", "ws/access/grants", { userId: priya.id, system: "Production database", level: "Read", reason: "Found in the database role list" }, jordan.cookie));
    await call("POST", `ws/approvals/${r.approvalId}/approve`, { reason: "Checked the database role list" }, casey.cookie);
    const id = body<{ id: string }>(await call("POST", "ws/access/reviews", { name: "Q4 privileged review", scope: "Privileged accounts only" }, jordan.cookie)).id;
    const rev = body<{ reviews: { accounts: { id: string; user: string; level: string }[] }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie)).reviews[0];
    expect(rev.accounts.map((a) => `${a.user}/${a.level}`)).toEqual(["Priya Nair/Read"]);
    await call("POST", `ws/access/reviews/${id}/accounts/0/decision`, { decision: "Keep", accountId: rev.accounts[0].id }, jordan.cookie);
    expect((await call("POST", `ws/access/reviews/${id}/complete`, {}, jordan.cookie)).body).toEqual({ error: "Segregation of duties: a review with privileged accounts must be completed by someone other than its creator." });
    expect((await call("POST", `ws/access/reviews/${id}/complete`, {}, casey.cookie)).status).toBe(200);
  });
});

describe("Access and offboarding", () => {
  it("offboarding closes a pending second approval, so it never grants access to someone who has left", async () => {
    const { jordan, casey, riley, priya } = await team();
    const r = body<{ approvalId: string }>(await call("POST", "ws/access/grants", { userId: priya.id, system: "Vault", level: "Admin", reason: "Found in the vault policy export" }, jordan.cookie));
    expect(body<{ pending: boolean }>(await call("POST", `ws/people/${priya.id}/offboard`, { transferToId: casey.id }, casey.cookie))).toMatchObject({ pending: false });
    expect((await call("POST", `ws/approvals/${r.approvalId}/approve`, { reason: "Checked the vault policy export" }, riley.cookie)).status).toBe(403);
    expect(body<{ grants: { user: string }[] }>(await call("GET", "ws/data/access", {}, jordan.cookie)).grants).toEqual([]);
  });
});

describe("AI governance (GAP-043)", () => {
  it("an owner who hands ownership away still cannot decide what was open while they owned the system", async () => {
    const { jordan, casey, riley, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/ai/systems", { name: "Credit scoring model", ownerId: jordan.id, tier: "Medium" }, casey.cookie)).id;
    await call("POST", `ws/ai/systems/${id}/eu-classification`, { high: true, area: "Access to essential services", role: "Deployer" }, riley.cookie);
    await call("POST", `ws/ai/systems/${id}/impact-assessment`, { status: "Complete", summary: "Rights impacts assessed with mitigations." }, riley.cookie);
    await call("POST", `ws/ai/systems/${id}/impact-assessment/submit`, {}, riley.cookie);
    expect((await call("POST", `ws/ai/systems/${id}/owner`, { ownerId: owen.id }, jordan.cookie)).status).toBe(200);
    expect(err(await call("POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, jordan.cookie))).toBe("Segregation of duties: you owned this AI system while this classification was a draft, so a different person must confirm it.");
    expect(err(await call("POST", `ws/ai/systems/${id}/impact-assessment/approve`, {}, jordan.cookie))).toBe("Segregation of duties: you owned this AI system while this impact assessment was open, so a different person must approve it.");
    expect(err(await call("POST", `ws/ai/systems/${id}/impact-assessment/return`, { reason: "Please add the mitigations table" }, jordan.cookie))).toBe("Segregation of duties: you owned this AI system while this impact assessment was open, so a different person must review it.");
    expect((await call("POST", `ws/ai/systems/${id}/eu-classification/confirm`, {}, casey.cookie)).status).toBe(200);
    expect((await call("POST", `ws/ai/systems/${id}/impact-assessment/approve`, {}, casey.cookie)).status).toBe(200);
    expect(err(await call("POST", `ws/ai/systems/${id}/review`, {}, jordan.cookie))).toBe("Segregation of duties: you owned this AI system during this review, so a different admin or owner must complete it.");
    await call("POST", `ws/ai/systems/${id}/bias-test`, { status: "Passed", notes: "Within thresholds" }, riley.cookie); // BP-009: a high-risk review needs a bias result
    expect((await call("POST", `ws/ai/systems/${id}/review`, {}, riley.cookie)).body).toMatchObject({ completed: true });
    // a new review starts afresh: only owners during that review are excluded
    expect((await call("POST", `ws/ai/systems/${id}/review`, { reason: "Annual review of the model" }, riley.cookie)).body).toMatchObject({ completed: false });
    expect((await call("POST", `ws/ai/systems/${id}/review`, {}, jordan.cookie)).body).toMatchObject({ completed: true });
  });
});

describe("Controls (GAP-005)", () => {
  it("no one takes a control over themselves, and the owner of a covered control does not record a manual test's result", async () => {
    const { jordan, casey, priya } = await team();
    const sam = await member("sam@acme.example", "analyst", "Sam Patel");
    await call("POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: casey.id }, jordan.cookie);
    expect(err(await call("POST", "ws/controls/GOV-1/owner", { ownerId: jordan.id }, jordan.cookie))).toBe("Segregation of duties: you cannot make yourself the owner of a control. Ask another admin or owner to assign it to you.");
    expect((await call("POST", "ws/controls/GOV-1/owner", { ownerId: jordan.id }, casey.cookie)).status).toBe(204); // another admin assigns it
    const t = body<{ id: string }>(await call("POST", "ws/tests", { name: "Board minutes check", control: "GOV-1", source: "Manual" }, jordan.cookie)).id;
    expect(err(await call("POST", `ws/tests/${t}/result`, { result: "Pass", note: "Minutes for Q3 approved" }, jordan.cookie))).toBe("Segregation of duties: you own GOV-1, which this test covers, so someone else must record its result.");
    // phase 4c: a Pass names accepted evidence linked to the control
    const ev = body<{ id: string }>(await call("POST", "ws/evidence", { name: "Q3 board minutes", type: "Record", controls: ["GOV-1"] }, jordan.cookie)).id;
    giveFile(d.ws, ev);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, casey.cookie)).status).toBe(200);
    expect((await call("POST", `ws/tests/${t}/result`, { result: "Pass", note: "Minutes for Q3 approved", evidenceId: ev }, sam.cookie)).status).toBe(200);
    // removing the test would let the owner set the control's status alone
    expect(err(await call("POST", `ws/tests/${t}/deactivate`, {}, jordan.cookie))).toBe("Segregation of duties: you own GOV-1, which this test covers, so someone else must deactivate it.");
    expect((await call("POST", `ws/tests/${t}/deactivate`, {}, casey.cookie)).status).toBe(200);
    void priya;
  });
});

describe("Issues (GAP-027)", () => {
  it("a High or Critical issue keeps its severity once closed, and reopening it moves the earlier verification to its closure history", async () => {
    const { jordan, casey, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/issues", { title: "Open admin port", sev: "High", ownerId: owen.id, due: day(10) }, jordan.cookie)).id;
    await call("POST", `ws/issues/${id}/closure`, { note: "Port closed in the firewall rules" }, jordan.cookie);
    expect((await call("POST", `ws/issues/${id}/closure/decision`, { decision: "verify", note: "Scanned the host: port closed" }, casey.cookie)).status).toBe(200);
    const issue = async () => body<{ issues: { id: string; status: string; sev: string; verification?: unknown }[] }>(await call("GET", "ws/data/issues", {}, jordan.cookie)).issues.find((x) => x.id === id)!;
    expect((await issue()).verification).toBeTruthy();
    expect(err(await call("POST", `ws/issues/${id}`, { title: "Open admin port", sev: "Low", ownerId: owen.id, due: day(10) }, jordan.cookie))).toBe("A High or Critical issue keeps its severity, open or closed: its closure always needs a different person to verify the fix.");
    expect((await call("POST", `ws/issues/${id}/status`, { status: "In progress", reason: "The port is open again" }, jordan.cookie)).status).toBe(200);
    expect(await issue()).toMatchObject({ status: "In progress", sev: "High" });
    expect((await issue()).verification).toBeUndefined();
    expect(log("issue.status.changed").at(-1)!.target).toMatch(/Closed → In progress by Jordan Avery; reason: The port is open again; earlier verification kept in the closure history$/);
    expect(err(await call("POST", `ws/issues/${id}/status`, { status: "Closed" }, jordan.cookie))).toBe("High/Critical issues are closed only after a different person verifies the fix.");
  });
});

describe("Policies (GAP-016, GAP-017)", () => {
  type P = { id: string; owner: string; status: string; body: string; versions: { ver: string; status: string; approver?: string; withdrawn?: string; emergency?: boolean }[]; exceptions: { id: string; status: string }[]; changeLog: { action: string; reason: string }[] };
  const pol = async (cookie: string, id: string) => body<{ policies: P[] }>(await call("GET", "ws/data/policies", {}, cookie)).policies.find((p) => p.id === id)!;
  it("offboarding that makes the named approver the owner returns the version to draft", async () => {
    const { jordan, casey, riley, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Backup policy", body: "Back up daily." }, owen.cookie)).id;
    await call("POST", `ws/policies/${id}/submit`, { approverId: jordan.id }, owen.cookie);
    const off = await call("POST", `ws/people/${owen.id}/offboard`, { transferToId: jordan.id }, casey.cookie); // an owner: privileged
    expect(off.status).toBe(202);
    expect((await call("POST", `ws/approvals/${body<{ id: string }>(off).id}/approve`, { reason: "Leaver confirmed by HR" }, riley.cookie)).body).toEqual({ status: "Approved" });
    const p = await pol(jordan.cookie, id);
    expect(p.owner).toBe("Jordan Avery");
    expect(p.versions[0]).toMatchObject({ status: "Draft" }); expect(p.versions[0].approver).toBeUndefined();
    expect(p.changeLog.at(-1)).toMatchObject({ action: "Returned to draft", reason: "Jordan Avery, the new owner, was the named approver; name a different approver" });
    expect(log("person.offboarded")[0].target).toMatch(/1 policy transferred \(1 returned to draft: Jordan Avery was the named approver\)/);
  });
  it("the owner never approves or publishes their own policy, however they became the owner", async () => {
    const { jordan, casey, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Access policy", body: "Least privilege." }, jordan.cookie)).id;
    await call("POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie);
    expect((await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO 27001 A.5.15", effective: day(0), hash: await review(owen.cookie, id) }, owen.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${id}/owner`, { successorId: owen.id, reason: "Owen leads access management now" }, casey.cookie)).status).toBe(200);
    const p = await pol(owen.cookie, id); // the approved version named Owen as approver: it goes back to draft, so he cannot publish it
    expect(p.versions[0]).toMatchObject({ status: "Draft" }); expect(p.versions[0].approver).toBeUndefined();
    expect(p.changeLog.at(-1)).toMatchObject({ action: "Approval withdrawn, returned to draft" });
    expect(err(await call("POST", `ws/policies/${id}/publish`, {}, owen.cookie))).toBe("Only an approved version can be published.");
    expect(log("policy.owner.reassigned")[0].target).toMatch(/returned to draft \(Owen Hart was its approver\)$/);
  });
  it("an emergency change replaced by another is never made live again: rejecting both brings back the last approved version", async () => {
    const { jordan, casey, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Password policy", body: "Approved text." }, jordan.cookie)).id;
    await call("POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie);
    const h = await review(owen.cookie, id);
    await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", effective: day(0), hash: h }, owen.cookie);
    await call("POST", `ws/policies/${id}/publish`, { hash: h }, owen.cookie);
    const exceptions = () => ((d.ws as MemoryWsStore).rows.get(`${ACME}\u0000policy\u0000${id}`)!.data as { exceptions: { status: string }[] }).exceptions;
    for (const [text, why] of [["First emergency text.", "Credential stuffing in progress, act now"], ["Second emergency text.", "Credential stuffing continues, act again"]]) {
      await call("PATCH", `ws/policies/${id}`, { name: "Password policy", body: text, note: "Emergency wording" }, jordan.cookie);
      for (const x of exceptions()) x.status = "Approved"; // an older record holds several waiting: the rule that one waits at a time is set aside
      expect((await call("POST", `ws/policies/${id}/emergency`, { reason: why }, jordan.cookie)).status).toBe(200);
    }
    for (const x of exceptions()) x.status = "Pending";
    // WS6: PX-1's version was replaced by PX-2's and is no longer live; it is still served for its decision
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision: "reject", reason: "No incident record supports this", hash: await exReview(casey.cookie, id, "PX-1") }, casey.cookie)).status).toBe(200);
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-2`, { decision: "reject", reason: "No incident record supports this", hash: await exReview(casey.cookie, id, "PX-2") }, casey.cookie)).status).toBe(200);
    const p = await pol(jordan.cookie, id);
    expect(p.versions.map((v) => `${v.ver}:${v.status}${v.withdrawn ? `:${v.withdrawn}` : ""}`)).toEqual(["1.0:Published", "1.1:Superseded:rejected", "1.2:Superseded:rejected"]);
    expect(p.body).toBe("Approved text.");
  });
  it("a rejected emergency change stops being the live policy: the version it replaced is live again", async () => {
    const { jordan, casey, owen } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Incident policy", body: "Version one text." }, jordan.cookie)).id;
    await call("POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie);
    const h = await review(owen.cookie, id);
    await call("POST", `ws/policies/${id}/approve`, { reason: "Reviewed with the security team", effective: day(0), hash: h }, owen.cookie);
    expect((await call("POST", `ws/policies/${id}/publish`, { hash: h }, owen.cookie)).status).toBe(200);
    await call("PATCH", `ws/policies/${id}`, { name: "Incident policy", body: "Emergency text.", note: "Contain the incident" }, jordan.cookie);
    expect((await call("POST", `ws/policies/${id}/emergency`, { reason: "Active ransomware incident, contain now" }, jordan.cookie)).status).toBe(200);
    expect((await pol(jordan.cookie, id)).body).toBe("Emergency text.");
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision: "reject", reason: "No incident record supports this", hash: await exReview(casey.cookie, id, "PX-1") }, casey.cookie)).status).toBe(200);
    const p = await pol(jordan.cookie, id);
    expect(p.versions.map((v) => `${v.ver}:${v.status}${v.withdrawn ? `:${v.withdrawn}` : ""}`)).toEqual(["1.0:Published", "1.1:Superseded:rejected"]);
    expect(p.body).toBe("Version one text.");
    expect(log("policy.exception.rejected")[0].target).toMatch(/Emergency change v1\.1 withdrawn because its retrospective approval was rejected; v1\.0 is the live version again$/);
  });
  it("an emergency change not approved within the deadline lapses: the request expires and the change goes back to draft", async () => {
    const { jordan, casey } = await team();
    const id = body<{ id: string }>(await call("POST", "ws/policies", { name: "Remote work policy", body: "Emergency text." }, jordan.cookie)).id;
    const r = body<{ dueBy: string }>(await call("POST", `ws/policies/${id}/emergency`, { reason: "Office closed by a flood, work remotely" }, jordan.cookie));
    const ap = body<{ approvals: { id: string; expiresAt: number }[] }>(await call("GET", "ws/data/policies", {}, jordan.cookie)).approvals[0];
    expect(ap.expiresAt).toBe(Date.parse(r.dueBy + "T00:00:00Z") + 86_400_000); // the end of the due day
    clock = Date.parse(r.dueBy + "T00:00:00Z") + 86_400_000 + 60_000;
    jordan.cookie = await login("jordan@acme.example"); casey.cookie = await login("casey@acme.example"); // sessions do not last a week
    // My Work is read first: the lapse is applied there too, so the change is no longer offered as the live policy to acknowledge
    expect(body<{ published: { id: string }[] }>(await call("GET", "ws/data/me", {}, jordan.cookie)).published.map((x) => x.id)).not.toContain(id);
    const p = await pol(jordan.cookie, id);
    expect(p.exceptions[0].status).toBe("Expired");
    expect(p.versions.map((v) => `${v.ver}:${v.status}`)).toEqual(["1.1:Draft"]); // a new number: members read 1.0 while it was in force
    expect(p.status).toBe("Draft");
    expect((await call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision: "approve", reason: "Approving it late anyway" }, casey.cookie)).body).toEqual({ error: "The exception is already expired." });
    expect(log("policy.exception.expired")[0].target).toMatch(/returned to draft because it was not approved within the deadline/);
  });
});

describe("Reports (GAP-003)", () => {
  it("a recipient at an auditor's or a vendor's domain is external: the schedule needs a second admin", async () => {
    const { jordan, casey, owen } = await team();
    await member("alex@auditfirm.example", "auditor", "Alex Rivera");
    await member("val@vendorco.example", "vendor", "Val Moreno");
    // GAP-092: the company's own domain is internal once a different Company Admin has verified it
    await call("POST", "ws/reports/domains", { domain: "acme.example" }, jordan.cookie);
    const dom = body<{ approvals: { id: string; kind: string }[] }>(await call("GET", "ws/data/reports", {}, jordan.cookie)).approvals.find((x) => x.kind === "report.domain")!;
    expect((await call("POST", `ws/report-approvals/${dom.id}/approve`, { reason: "Our own mail domain" }, casey.cookie)).body).toEqual({ status: "Approved" });
    const sched = (recip: string) => call("POST", "ws/reports/schedules", { name: "Risk register export", freq: "Monthly", detail: "1st", recip }, owen.cookie);
    expect(body<{ pending: boolean }>(await sched("jordan@acme.example"))).toMatchObject({ pending: false });
    expect(body<{ pending: boolean }>(await sched("partner@auditfirm.example"))).toMatchObject({ pending: true });
    expect(body<{ pending: boolean }>(await call("POST", "ws/reports/schedules", { name: "Executive security posture", freq: "Quarterly", recip: "sales@vendorco.example" }, owen.cookie))).toMatchObject({ pending: true });
    void jordan;
  });
});
