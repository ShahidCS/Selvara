import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { AUDITOR_ACTS_ONLY, AUDITOR_NOT_ASSIGNED, AUDIT_REMOVE_LEAD, AUDIT_REMOVE_NOT_ASSIGNED, AUDIT_TEAM_MAX, assignAuditorBlock, leadOnlyBlock } from "@/lib/rulesWs";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import * as demo from "@/services/audits";
import { whyCannotRequestFor } from "@/services/evidenceRequests";

/* Owner decision 2026-12-06 (item 8): "any auditor assigned to the engagement can view, comment and request evidence, not any auditor of the
   firm. Sign-off and closing stay with the engagement lead." An engagement keeps one lead External Auditor (the member access is granted to)
   and management may assign more, inside the same access window. Any assigned auditor views the engagement and what is shared with it, raises
   information requests (the auditor's written questions to management), requests evidence and drafts findings; closing an information
   request and the engagement report stay with the lead; completing stays with management. Ending the engagement's access ends everyone's;
   removing one auditor ends only theirs. Server through `handle` with the in-memory stand-ins, then the demonstration's store. Synthetic
   people and company only. */
const ORIGIN = "https://app.example.test";
const DAY = 86400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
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
const cookieOf = (v: Res) => v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  return cookieOf(await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) }));
}
type Who = { id: string; cookie: string; email: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return { id, email, cookie: await signIn(email) };
}
const body = <T,>(r: Res) => r.body as T;
const err = (r: Res) => [r.status, (r.body as { error?: string }).error];
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const noticesOf = (u: Who) => store.notices.filter((n) => n.userId === u.id).map((n) => n.text);
const day = (n: number) => new Date(clock + n * DAY).toISOString().slice(0, 10);
type Aud = { id: string; lead: string; myRole?: string; auditorAccess: string; irs: { id: string; by: string; status: string }[]; findings: { id: string; draftedBy: string; status: string }[];
  access: { status: string; auditor?: string; team?: { auditorId?: string; auditor: string; endedAt?: string; ended?: string; reason?: string; endedBy?: string }[] } };
const audits = async (u: Who | string) => body<{ audits: Aud[] }>(await call("GET", "ws/data/audits", {}, typeof u === "string" ? u : u.cookie)).audits;
const audit = async (u: Who, id: string) => (await audits(u)).find((x) => x.id === id)!;
const assign = (aud: string, who: string, by: Who) => call("POST", `ws/audits/${aud}/auditors`, { auditorId: who }, by.cookie);
const remove = (aud: string, who: string, by: Who, reason = "Moved to another client engagement") => call("POST", `ws/audits/${aud}/auditors/${who}/remove`, { reason }, by.cookie);
const raise = (aud: string, u: Who | string, item = "Access review export for Q3") => call("POST", `ws/audits/${aud}/information-requests`, { item }, typeof u === "string" ? u : u.cookie);
const draft = (aud: string, u: Who) => call("POST", `ws/audits/${aud}/findings`, { title: "No access reviews recorded in Q3", sev: "High", rec: "Run quarterly reviews" }, u.cookie);
const ids = async (path: string, key: string, cookie: string) => body<Record<string, { id: string }[]>>(await call("GET", `ws/data/${path}`, {}, cookie))[key].map((x) => x.id).sort();

/** A company with management, three members of one audit firm (Morgan leads; Kim may be assigned; Lee never is), an assignee for evidence
 *  requests, and an ISO 27001 engagement sharing GOV-1, with Morgan's access live for 30 days (`grant: false`: no access yet). */
async function setup(grant = true) {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  const kim = await member("kim@auditfirm.example", "auditor", "Kim Park");
  const lee = await member("lee@auditfirm.example", "auditor", "Lee Ward");
  expect((await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] }, jordan.cookie)).status).toBe(200);
  const { id: aud } = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie));
  expect((await call("POST", `ws/audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true }, jordan.cookie)).status).toBe(200);
  if (grant) expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie)).status).toBe(200);
  return { jordan, owen, ana, priya, mo, kim, lee, aud };
}

describe("server: auditors assigned to an engagement besides its lead (owner decision 2026-12-06, item 8)", () => {
  it("a second assigned auditor views the engagement and what is shared with it, raises requests, drafts findings and requests evidence", async () => {
    const s = await setup(); const { jordan, mo, kim, aud } = s;
    expect((await assign(aud, kim.id, jordan)).status).toBe(200);
    expect(log("audit.auditor.assigned").map((x) => [x.actor, x.target])).toEqual([["Jordan Avery", `${aud} ISO 27001 surveillance: Kim Park assigned by Jordan Avery, lead Morgan Blake, access until ${day(30)}`]]);
    expect(noticesOf(kim)).toContain(`Jordan Avery assigned you to ISO 27001 surveillance until ${day(30)}. Morgan Blake leads the engagement.`);

    // view: the engagement (names, never member ids), its framework and what is shared with it, and its Activity
    const list = await audits(kim);
    expect(list.map((x) => x.id)).toEqual([aud]);
    expect(list[0]).toMatchObject({ myRole: "assigned", lead: "External, Morgan Blake", auditorAccess: "granted", access: { status: "granted", auditor: "Morgan Blake", team: [{ auditor: "Kim Park" }] } });
    for (const id of [jordan.id, mo.id, kim.id]) expect(JSON.stringify(list)).not.toContain(id);
    expect((await audit(mo, aud)).myRole).toBe("lead");
    expect(await ids("controls", "controls", kim.cookie)).toEqual(["GOV-1"]);
    expect((await call("GET", `ws/activity/audit/${aud}`, {}, kim.cookie)).status).toBe(200);

    // comment (an information request to management) and draft a finding
    expect((await raise(aud, kim)).status).toBe(200);
    expect((await draft(aud, kim)).status).toBe(200);
    const a = await audit(jordan, aud);
    expect(a.irs.map((x) => [x.by, x.status])).toEqual([["Kim Park", "Open"]]);
    expect(a.findings.map((x) => [x.draftedBy, x.status])).toEqual([["Kim Park", "Draft"]]);
    expect(log("audit.ir.raised").map((x) => x.actor)).toEqual(["Kim Park"]);

    // request evidence for the engagement (an opaque reference names the assignee)
    const assignees = body<{ assignees: { id: string; name: string }[] }>(await call("GET", "ws/data/evidence-requests", {}, kim.cookie)).assignees;
    const ref = assignees.find((p) => p.name === "Priya Nair")!.id;
    const er = await call("POST", "ws/evidence-requests", { engagementId: aud, title: "Q3 board minutes", assigneeId: ref, due: day(10), instructions: "Upload the signed Q3 board minutes and the attendance list." }, kim.cookie);
    expect(er.status, JSON.stringify(er.body)).toBeLessThan(300);

    // the period of the audit log management shares with the engagement
    expect((await call("POST", `ws/audits/${aud}/log-share`, { from: day(0), to: day(0) }, jordan.cookie)).status).toBe(200);
    expect((await call("GET", `ws/audits/${aud}/log`, {}, kim.cookie)).status).toBe(200);
    expect(noticesOf(kim)).toContain(`Jordan Avery shared the audit log from ${day(0)} to ${day(0)} with you on ISO 27001 surveillance.`);
  });

  it("firm membership alone grants nothing: an auditor of the same firm who is not assigned sees nothing of the engagement", async () => {
    const s = await setup(); const { jordan, mo, kim, lee, aud } = s;
    await assign(aud, kim.id, jordan);
    expect((await raise(aud, mo)).status).toBe(200);
    const ir = (await audit(jordan, aud)).irs[0].id;
    expect((await call("POST", `ws/audits/${aud}/log-share`, { from: day(0), to: day(0) }, jordan.cookie)).status).toBe(200);
    expect(await audits(lee)).toEqual([]);
    expect(err(await raise(aud, lee))).toEqual([404, "Audit not found."]);
    expect(err(await draft(aud, lee))).toEqual([404, "Audit not found."]);
    expect(err(await call("POST", `ws/audits/${aud}/information-requests/${ir}/close`, {}, lee.cookie))).toEqual([404, "Audit not found."]);
    expect(err(await call("POST", `ws/audits/${aud}/report`, {}, lee.cookie))).toEqual([404, "Audit not found."]);
    expect(err(await call("GET", `ws/audits/${aud}/log`, {}, lee.cookie))).toEqual([404, "Audit not found."]);
    expect((await call("GET", `ws/activity/audit/${aud}`, {}, lee.cookie)).status).toBe(404);
    expect(await ids("controls", "controls", lee.cookie)).toEqual([]);
    const er = await call("POST", "ws/evidence-requests", { engagementId: aud, title: "Q3 board minutes", assigneeId: "m-unknown", due: day(10), instructions: "Upload the signed Q3 board minutes and the attendance list." }, lee.cookie);
    expect(er.status).toBe(403); // no live engagement of their own: refused before anything is looked up
    // the same for an assigned auditor once removed
    expect((await remove(aud, kim.id, jordan)).status).toBe(200);
    expect(await audits(kim)).toEqual([]);
    expect(err(await raise(aud, kim))).toEqual([404, "Audit not found."]);
    expect(err(await call("GET", `ws/audits/${aud}/log`, {}, kim.cookie))).toEqual([404, "Audit not found."]);
    expect(await ids("controls", "controls", kim.cookie)).toEqual([]);
    // and management is never an auditor
    expect(err(await raise(aud, jordan))).toEqual([403, AUDITOR_ACTS_ONLY]);
  });

  it("closing a request and the report stay with the lead; completing stays with management", async () => {
    const s = await setup(); const { jordan, mo, kim, aud } = s;
    await assign(aud, kim.id, jordan);
    await raise(aud, kim);
    const ir = (await audit(jordan, aud)).irs[0].id;
    expect((await call("POST", `ws/audits/${aud}/information-requests/${ir}/respond`, { response: "Attached to PBC-1" }, jordan.cookie)).status).toBe(200);
    expect(err(await call("POST", `ws/audits/${aud}/information-requests/${ir}/close`, {}, kim.cookie))).toEqual([403, leadOnlyBlock("closeIr", "Morgan Blake")]);
    expect(leadOnlyBlock("closeIr", "Morgan Blake")).toBe("Only the engagement's lead auditor (Morgan Blake) closes information requests.");
    expect(err(await call("POST", `ws/audits/${aud}/report`, {}, kim.cookie))).toEqual([403, "Only the engagement's lead auditor (Morgan Blake) generates the engagement report."]);
    for (const path of ["advance", "auditor-access/end", "auditor-access/revoke"]) {
      expect(err(await call("POST", `ws/audits/${aud}/${path}`, { reason: "Fieldwork finished for the period" }, kim.cookie))).toEqual([403, "Not permitted: managing an audit requires admin or owner."]);
      expect((await call("POST", `ws/audits/${aud}/${path}`, { reason: "Fieldwork finished for the period" }, mo.cookie)).status).toBe(403); // the lead neither
    }
    expect(log("audit.ir.closed")).toEqual([]); expect(log("audit.report.generated")).toEqual([]);
    // the lead closes and generates the report
    expect((await call("POST", `ws/audits/${aud}/information-requests/${ir}/close`, {}, mo.cookie)).status).toBe(200);
    const rep = body<{ content: string }>(await call("POST", `ws/audits/${aud}/report`, {}, mo.cookie));
    expect(rep.content).toContain("ISO 27001 surveillance (DRAFT REPORT)");
    expect(log("audit.ir.closed").map((x) => x.actor)).toEqual(["Morgan Blake"]);
    expect((await audit(kim, aud)).auditorAccess).toBe("granted"); // nothing about this changed Kim's access
  });

  it("assignment and removal need management, follow the rules and are audited", async () => {
    const s = await setup(); const { jordan, owen, ana, mo, kim, lee, aud } = s;
    // only management (a Company Admin or an Owner)
    expect(err(await assign(aud, kim.id, ana))).toEqual([403, "Not permitted."]); // no Audits module
    for (const u of [mo, lee]) expect(err(await assign(aud, kim.id, u))).toEqual([403, "Not permitted: managing an audit requires admin or owner."]);
    // only members with the Auditor role, never the lead, never twice
    expect(err(await assign(aud, ana.id, jordan))).toEqual([400, "Choose a member with the Auditor role. Invite them in Team & Rules first."]);
    expect(err(await assign(aud, "00000000-0000-4000-8000-000000000000", jordan))).toEqual([400, "Choose a member with the Auditor role. Invite them in Team & Rules first."]);
    expect(err(await assign(aud, mo.id, jordan))).toEqual([400, "Morgan Blake is the engagement's lead auditor."]);
    expect((await assign(aud, kim.id, owen)).status).toBe(200);
    expect(err(await assign(aud, kim.id, jordan))).toEqual([400, "Kim Park is already assigned to this engagement."]);
    expect(assignAuditorBlock({ accessLive: true, auditor: true, name: "Rio Tanaka", lead: false, assigned: false, count: AUDIT_TEAM_MAX })).toBe(`At most ${AUDIT_TEAM_MAX} auditors can be assigned to one engagement besides its lead.`);
    // Activity names the change by name
    const act = body<{ entries: { action: string; changes: { label: string; to: string | null }[] }[] }>(await call("GET", `ws/activity/audit/${aud}`, {}, jordan.cookie)).entries;
    expect(act.find((e) => e.action === "audit.auditor.assigned")?.changes).toContainEqual(expect.objectContaining({ label: "Assigned auditors", to: "Kim Park" }));

    // removal: management only, never the lead, someone assigned, with a reason
    for (const u of [kim, mo]) expect(err(await remove(aud, kim.id, u))).toEqual([403, "Not permitted: managing an audit requires admin or owner."]);
    expect(err(await remove(aud, mo.id, jordan))).toEqual([400, AUDIT_REMOVE_LEAD]);
    expect(err(await remove(aud, lee.id, jordan))).toEqual([400, AUDIT_REMOVE_NOT_ASSIGNED]);
    expect(err(await remove(aud, kim.id, jordan, "short"))).toEqual([400, "A reason for removing the auditor of at least 10 characters is required."]);
    expect(log("audit.auditor.removed")).toEqual([]);
    expect((await remove(aud, kim.id, jordan)).status).toBe(200);
    expect(log("audit.auditor.removed").map((x) => [x.actor, x.target])).toEqual([["Jordan Avery", `${aud} ISO 27001 surveillance: Kim Park removed by Jordan Avery; the lead and the other assigned auditors keep their access; reason: Moved to another client engagement`]]);
    expect(noticesOf(kim)).toContain("Jordan Avery ended your auditor access to ISO 27001 surveillance.");
    expect((await audit(jordan, aud)).access.team).toEqual([expect.objectContaining({ auditorId: kim.id, auditor: "Kim Park", ended: "removed", endedBy: "Jordan Avery", reason: "Moved to another client engagement" })]);
    expect((await raise(aud, mo)).status).toBe(200); // the lead keeps their access
    expect(err(await remove(aud, kim.id, jordan))).toEqual([400, AUDIT_REMOVE_NOT_ASSIGNED]);
    // assigned again: works again, the ended entry replaced
    expect((await assign(aud, kim.id, jordan)).status).toBe(200);
    expect((await audit(jordan, aud)).access.team?.map((m) => [m.auditor, m.ended ?? null])).toEqual([["Kim Park", null]]);
    expect((await raise(aud, kim, "Firewall change records")).status).toBe(200);
  });

  it("assigning needs live access, and a completed engagement is locked", async () => {
    const s = await setup(false); const { jordan, mo, kim, aud } = s;
    expect(err(await assign(aud, kim.id, jordan))).toEqual([400, "Grant auditor access first: assigned auditors share the engagement's access window."]);
    expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie)).status).toBe(200);
    expect((await assign(aud, kim.id, jordan)).status).toBe(200);
    expect((await call("POST", `ws/audits/${aud}/auditor-access/end`, { reason: "Engagement finished for this year" }, jordan.cookie)).status).toBe(200);
    expect(err(await assign(aud, kim.id, jordan))).toEqual([400, "This engagement is complete and locked."]);
    expect(err(await remove(aud, kim.id, jordan))).toEqual([400, "This engagement is complete and locked."]);
  });

  it("ending the engagement's access ends every assigned auditor's: revocation (GAP-024), expiry and completion", async () => {
    const s = await setup(); const { jordan, mo, kim, lee, aud } = s;
    await assign(aud, kim.id, jordan); await assign(aud, lee.id, jordan);
    // GAP-024: revoked with a reason, without completing the engagement
    expect(err(await call("POST", `ws/audits/${aud}/auditor-access/revoke`, { reason: "short" }, jordan.cookie))).toEqual([400, "A reason for revoking auditor access of at least 10 characters is required."]);
    expect((await call("POST", `ws/audits/${aud}/auditor-access/revoke`, { reason: "Conflict of interest found at the audit firm" }, jordan.cookie)).status).toBe(200);
    expect(log("audit.auditor.access.revoked").map((x) => x.target)).toEqual([`${aud} ISO 27001 surveillance: Morgan Blake (granted until ${day(30)}) by Jordan Avery; the engagement stays at Fieldwork; assigned auditors' access ended too: Kim Park, Lee Ward; reason: Conflict of interest found at the audit firm`]);
    for (const u of [mo, kim, lee]) {
      expect(await audits(u)).toEqual([]);
      expect(noticesOf(u)).toContain("Jordan Avery ended your auditor access to ISO 27001 surveillance.");
      expect(await ids("controls", "controls", u.cookie)).toEqual([]);
    }
    expect(err(await raise(aud, mo))).toEqual([403, "Auditor access for this engagement has ended."]); // the lead
    expect(err(await raise(aud, kim))).toEqual([404, "Audit not found."]); // no longer assigned
    expect((await audit(jordan, aud)).access.team?.map((m) => m.ended)).toEqual(["access", "access"]);
    // a new grant starts with no assigned auditors
    const until3 = day(3);
    expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: until3 }, jordan.cookie)).status).toBe(200);
    expect(err(await raise(aud, kim))).toEqual([404, "Audit not found."]);
    expect((await audit(jordan, aud)).access.team ?? []).toEqual([]);

    // expiry: the system ends the lead's and every assigned auditor's access at the end of the last day
    await assign(aud, kim.id, jordan);
    expect((await raise(aud, kim)).status).toBe(200);
    clock += 5 * DAY; const k2 = await signIn(kim.email); const m2 = await signIn(mo.email); const j2 = await signIn(jordan.email);
    expect(await audits(k2)).toEqual([]);
    expect(log("audit.auditor.access.expired").map((x) => [x.actor, x.target])).toEqual([["System", `${aud} ISO 27001 surveillance: Morgan Blake (until ${until3}); assigned auditors' access ended too: Kim Park`]]);
    expect(err(await raise(aud, k2))).toEqual([404, "Audit not found."]);
    expect(err(await raise(aud, m2))).toEqual([403, "Auditor access for this engagement has ended."]);
    expect(noticesOf(kim).filter((n) => n.startsWith("Your auditor access to ISO 27001 surveillance ended on"))).toHaveLength(1);

    // completion while access is live
    expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, j2)).status).toBe(200);
    expect((await assign(aud, kim.id, { ...jordan, cookie: j2 })).status).toBe(200);
    const open = (await audit({ ...jordan, cookie: j2 }, aud)).irs.filter((x) => x.status === "Open");
    for (const x of open) await call("POST", `ws/audits/${aud}/information-requests/${x.id}/respond`, { response: "Records attached" }, j2);
    expect((await call("POST", `ws/audits/${aud}/auditor-access/end`, { reason: "Engagement finished for this year" }, j2)).status).toBe(200);
    expect(log("audit.auditor.access.ended").at(-1)!.target).toMatch(/; assigned auditors' access ended too: Kim Park$/);
    expect(await audits(k2)).toEqual([]);
    expect(noticesOf(kim)).toContain("ISO 27001 surveillance was completed and your auditor access ended.");
  });
});

/* The demonstration: the same rules in the browser's store. Personas: admin Jordan Avery, auditor Morgan Blake (the seed's "M. Blake", who
   leads AUD-01 and AUD-04); AUD-02 is led by J. Wong and AUD-05 by F. Vega, other auditors of firms Morgan does not belong to. */
const as = (role: string) => appStore.set({ role });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const seed = JSON.stringify(DATA.audits);
afterEach(() => { DATA.audits = JSON.parse(seed); as("super"); });
const find = (id: string) => demo.findAudit(id)!;

describe("demonstration: auditors assigned besides the lead", () => {
  it("an auditor assigned to another lead's engagement views it, raises requests, drafts findings and may request evidence", async () => {
    as("admin");
    await demo.grantAuditorAccess("AUD-02");
    expect(demo.assignableAuditors(find("AUD-02")).map((p) => p.name)).toEqual(["Morgan Blake"]);
    await demo.assignAuditor("AUD-02", "Morgan Blake");
    expect(logged("audit.auditor.assigned").at(-1)).toMatchObject({ actor: "Jordan Avery", target: "AUD-02 SOC 2 Type II: Morgan Blake assigned by Jordan Avery, lead J. Wong" });
    expect(demo.assignableAuditors(find("AUD-02"))).toEqual([]);
    as("auditor");
    // as the server lists them: only engagements whose access is live (AUD-01, which Morgan leads, has no access granted yet)
    expect(demo.visibleAudits().map((a) => a.id)).toEqual(["AUD-02", "AUD-06"]); // AUD-06: the seeded live engagement Morgan leads (phase 4f)
    expect(demo.myEngagements().map((a) => a.id)).toEqual(["AUD-02", "AUD-06"]);
    expect(demo.auditorScope()!.engagements.has("AUD-02")).toBe(true);
    expect(demo.amLead(find("AUD-02"))).toBe(false);
    expect(demo.whyCannotAuditorAct(find("AUD-02"))).toBeNull();
    expect(whyCannotRequestFor("AUD-02")).toBeNull();
    await demo.raiseInformationRequest("AUD-02", "Access review export for Q3");
    await demo.draftFinding("AUD-02", { title: "No access reviews recorded in Q3", sev: "High", rec: "" });
    expect(find("AUD-02").irs.at(-1)).toMatchObject({ by: "Morgan Blake", status: "Open" });
    expect(find("AUD-02").findings.at(-1)).toMatchObject({ draftedBy: "Morgan Blake", status: "Draft" });
  });

  it("an auditor who is not assigned sees nothing of the engagement, even with access granted to another auditor", async () => {
    as("admin"); await demo.grantAuditorAccess("AUD-05");
    as("auditor");
    const a = find("AUD-05");
    expect(demo.auditorMaySee(a)).toBe(false);
    expect(demo.visibleAudits().map((x) => x.id)).not.toContain("AUD-05");
    expect(demo.myEngagements().map((x) => x.id)).not.toContain("AUD-05");
    expect(demo.whyCannotAuditorAct(a)).toBe(AUDITOR_NOT_ASSIGNED);
    expect(whyCannotRequestFor("AUD-05")).not.toBeNull();
    const n = WS_AUDIT.length;
    await expect(demo.raiseInformationRequest("AUD-05", "Access review export")).rejects.toThrow("Audit not found.");
    await expect(demo.draftFinding("AUD-05", { title: "No access reviews recorded in Q3", sev: "High", rec: "" })).rejects.toThrow("Audit not found.");
    await expect(demo.exportReport("AUD-05")).rejects.toThrow("Audit not found.");
    expect(WS_AUDIT.length).toBe(n);
  });

  it("closing a request and the report stay with the lead; completing stays with management", async () => {
    as("admin"); await demo.grantAuditorAccess("AUD-02"); await demo.assignAuditor("AUD-02", "Morgan Blake");
    as("auditor"); const { id: rid } = await demo.raiseInformationRequest("AUD-02", "Access review export for Q3");
    as("admin"); await demo.respondInformationRequest("AUD-02", rid, "Attached to PBC-1");
    as("auditor");
    expect(demo.whyCannotLeadAct(find("AUD-02"), "closeIr")).toBe("Only the engagement's lead auditor (J. Wong) closes information requests.");
    await expect(demo.closeInformationRequest("AUD-02", rid)).rejects.toThrow("Only the engagement's lead auditor (J. Wong) closes information requests.");
    await expect(demo.exportReport("AUD-02")).rejects.toThrow("Only the engagement's lead auditor (J. Wong) generates the engagement report.");
    await expect(demo.endAuditorAccess("AUD-02", "Fieldwork finished for the period")).rejects.toBeInstanceOf(SodError);
    await expect(demo.advanceStage("AUD-02")).rejects.toBeInstanceOf(SodError);
    expect(find("AUD-02").irs.find((x: { id: string }) => x.id === rid).status).toBe("Answered");
    // the lead (Morgan leads AUD-01) closes and generates the report
    as("admin"); await demo.grantAuditorAccess("AUD-01");
    as("auditor"); const { id: r1 } = await demo.raiseInformationRequest("AUD-01", "Statement of applicability");
    expect(demo.amLead(find("AUD-01"))).toBe(true);
    await demo.closeInformationRequest("AUD-01", r1);
    expect(await demo.exportReport("AUD-01")).toContain("AUDIT REPORT (DRAFT)");
  });

  it("assignment and removal need management, follow the same rules and are logged", async () => {
    for (const role of ["auditor", "employee", "analyst", "viewer"]) {
      as(role); await expect(demo.assignAuditor("AUD-02", "Morgan Blake")).rejects.toBeInstanceOf(SodError);
    }
    as("admin");
    await expect(demo.assignAuditor("AUD-02", "Morgan Blake")).rejects.toThrow("Grant auditor access first: assigned auditors share the engagement's access window.");
    await demo.grantAuditorAccess("AUD-02"); await demo.grantAuditorAccess("AUD-01");
    await expect(demo.assignAuditor("AUD-01", "Morgan Blake")).rejects.toThrow("Morgan Blake is the engagement's lead auditor.");
    await expect(demo.assignAuditor("AUD-02", "Priya Nair")).rejects.toThrow("Choose a member with the Auditor role. Invite them in Team & Rules first.");
    as("owner"); await demo.assignAuditor("AUD-02", "Morgan Blake");
    await expect(demo.assignAuditor("AUD-02", "Morgan Blake")).rejects.toThrow("Morgan Blake is already assigned to this engagement.");
    as("auditor"); await expect(demo.removeAssignedAuditor("AUD-02", "Morgan Blake", "Moved to another client engagement")).rejects.toBeInstanceOf(SodError);
    as("admin");
    await expect(demo.removeAssignedAuditor("AUD-02", "J. Wong", "Moved to another client engagement")).rejects.toThrow(AUDIT_REMOVE_LEAD);
    await expect(demo.removeAssignedAuditor("AUD-02", "Kim Park", "Moved to another client engagement")).rejects.toThrow(AUDIT_REMOVE_NOT_ASSIGNED);
    await expect(demo.removeAssignedAuditor("AUD-02", "Morgan Blake", "short")).rejects.toThrow("A reason for removing the auditor of at least 10 characters is required.");
    await demo.removeAssignedAuditor("AUD-02", "Morgan Blake", "Moved to another client engagement");
    expect(logged("audit.auditor.removed").at(-1)).toMatchObject({ actor: "Jordan Avery", target: "AUD-02 SOC 2 Type II: Morgan Blake removed by Jordan Avery; the lead and the other assigned auditors keep their access; reason: Moved to another client engagement" });
    expect(demo.teamOf(find("AUD-02"))).toEqual([]);
    as("auditor");
    expect(demo.visibleAudits().map((a) => a.id)).not.toContain("AUD-02");
    await expect(demo.raiseInformationRequest("AUD-02", "Access review export")).rejects.toThrow("Audit not found.");
  });

  it("ending the engagement's access ends every assigned auditor's, and a new grant starts with none", async () => {
    as("admin"); await demo.grantAuditorAccess("AUD-02"); await demo.assignAuditor("AUD-02", "Morgan Blake");
    await expect(demo.revokeAuditorAccess("AUD-02", "short")).rejects.toBeInstanceOf(SodError); // GAP-024: a reason
    await demo.revokeAuditorAccess("AUD-02", "Conflict of interest found at the audit firm");
    expect(logged("audit.auditor.access.revoked").at(-1)!.target).toBe("AUD-02 SOC 2 Type II by Jordan Avery; the engagement stays at Planned; assigned auditors' access ended too: Morgan Blake; reason: Conflict of interest found at the audit firm");
    expect(find("AUD-02").access.team.map((m: { ended: string }) => m.ended)).toEqual(["access"]);
    as("auditor");
    expect(demo.myEngagements().map((a) => a.id)).not.toContain("AUD-02");
    await expect(demo.raiseInformationRequest("AUD-02", "Access review export")).rejects.toThrow("Audit not found.");
    as("admin"); await demo.grantAuditorAccess("AUD-02");
    expect(demo.teamOf(find("AUD-02"))).toEqual([]);
    // completing ends it too
    await demo.assignAuditor("AUD-02", "Morgan Blake");
    await demo.endAuditorAccess("AUD-02", "Engagement finished for this year");
    expect(logged("audit.auditor.access.ended").at(-1)!.target).toMatch(/; assigned auditors' access ended too: Morgan Blake$/);
    as("auditor"); expect(demo.auditorMaySee(find("AUD-02"))).toBe(false);
  });
});
