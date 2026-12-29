import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { DAILY_HOUR_UTC, runTick } from "@/server/scheduler";
import { MAILS_MAX } from "@/server/expiryJobs";
import { liveAccess, settleNda } from "@/server/ws/trust";
import { newPortal } from "@/server/vendorportal";
import { GOVERNANCE, tierDefault, tierLimit } from "@/lib/governance";

/* Phase 3a: outside and privileged access that ends by itself (ROLE_JOURNEYS_REVIEW.md sections 13.4 jobs 16 to 20 and 13.5; migration
   0038). Synthetic people, companies and addresses only. */
const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 15, DAILY_HOUR_UTC, 7);
let clock = T0; let d: Deps; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let sent: MailMessage[] = [];
const ids = { admin: "22222222-2222-4222-8222-222222222222", admin2: "33333333-3333-4333-8333-333333333333", member: "44444444-4444-4444-8444-444444444444", auditor: "55555555-5555-4555-8555-555555555555" };

beforeEach(async () => {
  clock = T0; sent = [];
  store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth: new MemoryAuth(() => clock), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(),
    site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "noreply@example.test", send: async (m) => { sent.push(m); } } };
  for (const [id, role, name] of [[ids.admin, "admin", "Ada Admin"], [ids.admin2, "admin", "Ben Admin"], [ids.member, "employee", "Eve Member"], [ids.auditor, "auditor", "Ola Auditor"]] as const) {
    await store.insertProfile({ id, email: `${name.split(" ")[0].toLowerCase()}@acme.example.test`, person: name, status: "Active", requestedAt: clock });
    dir.addMember(ACME, id, role); await dir.touchMember(ACME, id, clock);
  }
  dir.memberships.find((m) => m.userId === ids.auditor)!.decidedAt = T0;
});
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const put = (kind: string, id: string, data: object) => d.ws.tx(sys(), clock, (t) => t.insert(kind, id, data));
const get = <T,>(kind: string, id: string) => d.ws.tx(sys(), clock, (t) => t.get<T>(kind, id));
const told = (userId: string) => store.notices.filter((n) => n.userId === userId).map((n) => n.text);
const actions = (a: string) => store.auditLog.filter((e) => e.action === a);
const at = (days: number) => { clock = T0 + days * DAY; };

describe("the settings (review section 13.5)", () => {
  it("are in the registry with the recommended defaults and the Regulated limits", () => {
    const def = (k: string) => GOVERNANCE.find((x) => x.key === k)!;
    expect([tierDefault(def("trust.grantDays"), "standard"), tierDefault(def("trust.grantDays"), "regulated"), tierLimit(def("trust.grantDays"), "regulated")]).toEqual([90, 90, 180]);
    expect([tierDefault(def("vendor.linkDays"), "standard"), tierDefault(def("vendor.linkDays"), "regulated")]).toEqual([30, 14]);
    expect([tierDefault(def("access.privilegedDays"), "standard"), tierDefault(def("access.privilegedDays"), "regulated"), tierLimit(def("access.privilegedDays"), "regulated")]).toEqual([90, 30, 90]);
    expect([tierDefault(def("auditor.idleDays"), "standard"), tierDefault(def("auditor.idleDays"), "regulated")]).toEqual([30, 14]);
    expect([tierDefault(def("member.dormantDays"), "standard"), tierDefault(def("member.dormantDays"), "regulated")]).toEqual([60, 45]);
  });
});

describe("privileged access grants (job 16)", () => {
  it("tells the holder where to ask again: Access, or My Work for a role that does not open it", async () => {
    const ana = "u-ana"; await store.insertProfile({ id: ana, email: "ana@acme.example.test", person: "Ana Analyst", status: "Active", requestedAt: clock }); dir.addMember(ACME, ana, "analyst");
    for (const [k, id] of [["G-8", ids.member], ["G-9", ana]]) await put("grant", k, { id: k, userId: id, user: "Synthetic holder", system: "Billing", level: "Admin", status: "Active", granted: new Date(T0).toISOString().slice(0, 10), until: T0 + 5 * DAY });
    await runTick(d, ["access-grant-expiry"]); const link = (id: string) => store.notices.filter((n) => n.userId === id && /ends on/.test(n.text)).map((n) => n.link);
    expect(link(ids.member)).toEqual(["/ws/access"]); expect(link(ana)).toEqual(["/ws/work"]);
  });
  it("tells a holder whose role opens neither page, without a link, and nobody whose membership ended", async () => {
    const gone = "u-gone"; await store.insertProfile({ id: gone, email: "gone@acme.example.test", person: "Gil Gone", status: "Active", requestedAt: clock }); dir.addMember(ACME, gone, "employee"); dir.memberships.find((m) => m.userId === gone)!.status = "Suspended";
    for (const [k, id] of [["G-8", ids.auditor], ["G-9", gone]]) await put("grant", k, { id: k, userId: id, user: "Synthetic holder", system: "Billing", level: "Admin", status: "Active", granted: new Date(T0).toISOString().slice(0, 10), until: T0 + 5 * DAY });
    await runTick(d, ["access-grant-expiry"]); at(5); await runTick(d, ["access-grant-expiry"]);
    const of = (id: string) => store.notices.filter((n) => n.userId === id && /privileged access/.test(n.text)).map((n) => [/(ends|ended) on/.exec(n.text)?.[1], n.link ?? null]);
    expect(of(ids.auditor)).toEqual([["ends", null], ["ended", null]]); expect(of(gone)).toEqual([]);
  });
  it("gives an old grant an end at least 7 days ahead, warns the holder once, then ends it and tells the admins", async () => {
    await put("grant", "G-1", { id: "G-1", userId: ids.member, user: "Eve Member", system: "Billing", level: "Admin", status: "Active", granted: new Date(T0 - 200 * DAY).toISOString() });
    await put("grant", "G-2", { id: "G-2", userId: ids.member, user: "Eve Member", system: "Wiki", level: "Read", status: "Active", granted: new Date(T0 - 200 * DAY).toISOString() });
    await runTick(d, ["access-grant-expiry"]);
    expect((await get<{ until: number }>("grant", "G-1"))!.data.until).toBe(T0 + 7 * DAY); // never ended without a warning
    expect((await get<{ until?: number }>("grant", "G-2"))!.data.until).toBeUndefined(); // standard access: job 15
    at(1); await runTick(d, ["access-grant-expiry"]); await runTick(d, ["access-grant-expiry"]);
    expect(told(ids.member).filter((x) => x.includes("ends on"))).toHaveLength(1);
    at(7); await runTick(d, ["access-grant-expiry"]);
    expect(await get("grant", "G-1")).toBeNull();
    expect(actions("access.grant.expired")[0].target).toContain("confirm removal in the source system");
    expect(told(ids.admin).some((x) => x.startsWith("Privileged access ran out"))).toBe(true);
  });
});

describe("dormant accounts (job 17)", () => {
  it("flags a member inactive for 60 days to the admins, once; an active member is not flagged", async () => {
    at(30); await dir.touchMember(ACME, ids.admin, clock); await dir.touchMember(ACME, ids.admin2, clock);
    at(61); await runTick(d, ["dormant-accounts"]); await runTick(d, ["dormant-accounts"]);
    expect(actions("member.dormant.flagged").map((e) => e.target)).toEqual([expect.stringContaining("Eve Member")]);
    expect(told(ids.admin).filter((x) => x.includes("has not signed in"))).toHaveLength(1);
    expect(dir.memberships.find((m) => m.userId === ids.member)!.status).toBe("Active"); // the admins decide
  });
  it("records activity at most once an hour", async () => {
    const m = dir.memberships.find((x) => x.userId === ids.member)!;
    clock = T0 + 10 * 60_000; await dir.touchMember(ACME, ids.member, clock); expect(m.lastActive).toBe(T0);
    clock = T0 + 61 * 60_000; await dir.touchMember(ACME, ids.member, clock); expect(m.lastActive).toBe(clock);
  });
});

describe("auditor access and membership (job 18)", () => {
  const audit = (id: string, access: object, stage = "Fieldwork") => put("audit", id, { id, name: `Synthetic ${id}`, fw: "SOC 2", auditor: "Ola Auditor", lead: "", stage, scope: "", period: "", progress: 0, opened: "2027-01-01", pbc: [], tests: [], findings: [], irs: [], populationsFrozen: false, createdBy: "Ada Admin", createdById: ids.admin, access });
  const window = { status: "granted", auditorId: ids.auditor, auditor: "Ola Auditor", from: "2027-01-01", fromAt: "2027-01-01 09:00", until: "2027-02-04", untilAt: T0 + 20 * DAY, grantedBy: "Ben Admin", grantedById: ids.admin2 };
  const run = async (day: number) => { at(day); for (const u of [ids.admin, ids.admin2]) await dir.touchMember(ACME, u, clock); await runTick(d, ["auditor-access"]); await runTick(d, ["auditor-access"]); };
  const about = (u: string) => store.notices.filter((n) => n.userId === u && n.text.includes("Synthetic AU-")).map((n) => [n.text, n.link]);
  it("seven days before an engagement's access ends, its auditors and the person who gave it are told once; that person again when it ended", async () => {
    const kim = "66666666-6666-4666-8666-666666666666", lee = "77777777-7777-4777-8777-777777777777";
    for (const [id, name] of [[kim, "Kim Park"], [lee, "Lee Ward"]]) { await store.insertProfile({ id, email: `${name.slice(0, 3).toLowerCase()}@auditfirm.example.test`, person: name, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, "auditor"); }
    await audit("AU-1", { ...window, team: [{ auditorId: kim, auditor: "Kim Park", at: "2027-01-02 09:00", by: "Ben Admin" }, { auditorId: lee, auditor: "Lee Ward", at: "2027-01-02 09:00", by: "Ben Admin", endedAt: "2027-01-05 09:00", endedBy: "Ben Admin", ended: "removed" }] });
    await run(12); for (const u of [ids.auditor, kim, lee, ids.admin, ids.admin2]) expect(about(u)).toEqual([]);
    await run(13); await run(14); await run(19);
    const warned = ["Your auditor access to Synthetic AU-1 ends on 2027-02-04. Record what you still have to before then; if you need more time, ask the company to give access again after that day.", "/ws/audits/AU-1"];
    expect(about(ids.auditor)).toEqual([warned]); expect(about(kim)).toEqual([warned]); expect(about(lee)).toEqual([]); expect(about(ids.admin)).toEqual([]);
    expect(about(ids.admin2)).toEqual([["The auditor access you gave to Synthetic AU-1 (Ola Auditor) ends on 2027-02-04. If the auditors need more time, give access again after that day.", "/ws/audits/AU-1"]]);
    await run(21); await run(22);
    expect(about(ids.admin2).slice(1)).toEqual([["The auditor access you gave to Synthetic AU-1 (Ola Auditor) ended on 2027-02-04. Complete the engagement, or give access again if the auditors need more time.", "/ws/audits/AU-1"]]);
    expect(about(kim).slice(1)).toEqual([["Your auditor access to Synthetic AU-1 ended on 2027-02-04.", null]]);
  });
  it("an access that names nobody as its giver goes to the company admins; one ended long ago or by a person is not announced", async () => {
    const { grantedById: _g, ...old } = window; void _g; await audit("AU-2", old);
    await audit("AU-3", { ...window, status: "ended", endedBy: "System", endedAt: "2026-06-02", until: "2026-06-01", untilAt: T0 - 220 * DAY }); await audit("AU-4", { ...window, status: "ended", endedBy: "Ada Admin", endedAt: "2027-01-27", until: "2027-02-04" });
    await run(13); for (const u of [ids.admin, ids.admin2]) expect(about(u)).toEqual([["The auditor access to Synthetic AU-2 (Ola Auditor) ends on 2027-02-04. If the auditors need more time, give access again after that day.", "/ws/audits/AU-2"]]);
    await run(20); for (const u of [ids.admin, ids.admin2]) expect(about(u)).toHaveLength(2);
  });
  it("ends engagement access that ran out, warns 7 days before the membership ends, then ends it", async () => {
    await put("audit", "AU-1", { id: "AU-1", name: "Synthetic SOC 2", fw: "SOC 2", auditor: "Ola Auditor", lead: "", stage: "Fieldwork", scope: "", period: "", progress: 0, opened: "2027-01-01", pbc: [], tests: [], findings: [], irs: [], populationsFrozen: false, createdBy: "Ada Admin", createdById: ids.admin,
      access: { status: "granted", auditorId: ids.auditor, auditor: "Ola Auditor", from: "2027-01-01", until: "2027-01-20", untilAt: T0 + 5 * DAY, grantedBy: "Ada Admin", team: [] } });
    at(4); await runTick(d, ["auditor-access"]); expect(told(ids.auditor).filter((x) => x.includes("membership"))).toEqual([]); // live engagement
    at(6); await runTick(d, ["auditor-access"]);
    expect(actions("audit.auditor.access.expired")).toHaveLength(1);
    at(29); await runTick(d, ["auditor-access"]); await runTick(d, ["auditor-access"]); // 30 days after the access ended: day 35
    expect(told(ids.auditor).filter((x) => x.includes("membership ends on"))).toHaveLength(1);
    expect(dir.memberships.find((m) => m.userId === ids.auditor)!.status).toBe("Active");
    at(36); await runTick(d, ["auditor-access"]);
    expect(dir.memberships.find((m) => m.userId === ids.auditor)!.status).toBe("Removed");
    expect(actions("member.auditor.expired")).toHaveLength(1);
  });
});

describe("Trust Center grants (job 19)", () => {
  const account = (until?: number) => put("trust-account", "TA-1", { id: "TA-1", company: "Initech", domain: "initech.example.test", nda: "Pending", viewers: ["pat@initech.example.test"], access: ["TR-D1"], status: "Active",
    people: [{ key: "e:visitor", email: "pat@initech.example.test", access: ["TR-D1"], nda: { at: "2027-01-01", by: "p•••@initech.example.test" }, ...(until === undefined ? {} : { until }) }] });
  it("opens nothing once the grant has ended, even before the job runs", () => {
    expect(liveAccess({ key: "e:x", email: "x@example.test", access: ["D1"], until: T0 }, T0 - 1)).toEqual(["D1"]);
    expect(liveAccess({ key: "e:x", email: "x@example.test", access: ["D1"], until: T0 }, T0)).toEqual([]);
    expect(liveAccess({ key: "e:x", email: "x@example.test", access: ["D1"] }, T0)).toEqual(["D1"]); // from before phase 3a: the job dates it
  });
  it("warns the visitor by email 14 days before, once, then ends the grant and emails again", async () => {
    await account(T0 + 20 * DAY);
    await runTick(d, ["trust-grant-expiry"]); expect(sent).toEqual([]);
    at(7); await runTick(d, ["trust-grant-expiry"]); await runTick(d, ["trust-grant-expiry"]);
    expect(sent.map((m) => m.subject)).toEqual([expect.stringContaining("Trust Center access ends")]);
    at(20); await runTick(d, ["trust-grant-expiry"]);
    const a = (await get<{ access: string[]; people: { access: string[] }[] }>("trust-account", "TA-1"))!.data;
    expect(a.people[0].access).toEqual([]); expect(a.access).toEqual([]);
    expect(sent.map((m) => m.subject)[1]).toContain("Trust Center access ended");
    expect(actions("trust.access.expired")[0].target).not.toContain("pat@"); // the address is masked in the log
  });
  it("many ends on one day: every access ends at once, one run sends a limited number of the emails, later runs the rest, none twice", async () => {
    const n = MAILS_MAX + 5; type P = { access: string[]; endUntold?: number }; const people = async () => (await get<{ people: P[] }>("trust-account", "TA-1"))!.data.people;
    await put("trust-account", "TA-1", { id: "TA-1", company: "Initech", domain: "initech.example.test", nda: "", viewers: [], access: ["TR-D1"], status: "Active", people: Array.from({ length: n }, (_, i) => ({ key: `e:${i}`, email: `v${i}@initech.example.test`, access: ["TR-D1"], until: T0 - 1 })) });
    await runTick(d, ["trust-grant-expiry"]); expect(sent).toHaveLength(MAILS_MAX); expect((await people()).every((p) => !p.access.length)).toBe(true);
    await d.ws.tx(sys(), clock, async (t) => { const r = (await t.get<{ people: P[] }>("trust-account", "TA-1"))!; r.data.people[n - 1].access = ["TR-D1"]; Object.assign(r.data.people[n - 1], { until: T0 + 90 * DAY }); await t.update("trust-account", "TA-1", r.data, r.version); }); // given access again before the email went
    await runTick(d, ["trust-grant-expiry"]); await runTick(d, ["trust-grant-expiry"]);
    expect(sent).toHaveLength(n - 1); expect(new Set(sent.map((m) => m.to)).size).toBe(n - 1); expect((await people()).every((p) => p.endUntold === undefined)).toBe(true); expect(actions("trust.access.expired")).toHaveLength(n);
  });
  it("dates a grant from before this phase without ending it", async () => {
    await account(); await runTick(d, ["trust-grant-expiry"]);
    expect((await get<{ people: { until: number; access: string[] }[] }>("trust-account", "TA-1"))!.data.people[0]).toMatchObject({ until: T0 + 90 * DAY, access: ["TR-D1"] });
  });
});

describe("a new NDA version (BP-035) within the scheduled run's time", () => {
  it("emails a few viewers at a time, stops when its time is up, and goes on with the next call, none twice", async () => {
    await put("trust-settings", "settings", { chatbot: true, blocked: [], unblocked: {}, ndaTell: true, nda: [{ version: 1, text: "Synthetic terms", sha256: "s", at: "2027-01-14", atMs: T0 - DAY, by: "Ada Admin", byId: ids.admin }] });
    for (let i = 0; i < 12; i++) await put("trust-account", `TA-${i}`, { id: `TA-${i}`, company: "Initech", domain: "initech.example.test", nda: "", viewers: [], access: ["TR-D1"], status: "Active", people: [{ key: `e:${i}`, email: `v${i}@initech.example.test`, access: ["TR-D1"], until: T0 + 90 * DAY, nda: { at: "2027-01-01", by: "v", version: 0, until: T0 + 90 * DAY } }] });
    await settleNda(d, ACME, -1, 10); expect(sent).toHaveLength(10);
    await settleNda(d, ACME, -1, 10); await settleNda(d, ACME, -1, 10); expect(new Set(sent.map((m) => m.to)).size).toBe(12); expect(sent).toHaveLength(12);
  });
});

describe("vendor link reminders (job 20)", () => {
  it("reminds the contact 7 and 2 days before the link stops, once each, and tells the sender at 2 days", async () => {
    await put("vendor-questionnaire", "VQ-1", { id: "VQ-1", vendorId: "V-1", vendor: "Globex Hosting", contact: "sam@globex.example.test", contactId: "", customer: "Acme Test Co", questions: [], answers: [], status: "Sent", sentBy: "Ada Admin", sentById: ids.admin, at: "2027-01-01",
      portal: { email: "sam@globex.example.test", tokenHash: "h", expiresAt: T0 + 10 * DAY, due: "2027-01-24", fails: 0, dead: false, items: {}, version: 0, clarify: [], history: [] } });
    await runTick(d, ["vendor-link-reminders"]); expect(sent).toEqual([]);
    at(4); await runTick(d, ["vendor-link-reminders"]); await runTick(d, ["vendor-link-reminders"]);
    expect(sent).toHaveLength(1); expect(sent[0].text).not.toContain("http"); // no link: its token is never stored
    at(9); await runTick(d, ["vendor-link-reminders"]);
    expect(sent).toHaveLength(2);
    expect(told(ids.admin).some((x) => x.includes("stops working"))).toBe(true);
  });
  it("BP-025: reminds the contact once when the answer date passes, and not a submitted, dead or later reopened questionnaire, nor a blocked vendor's", async () => {
    const q = (id: string, status: string, portal: object = {}) => put("vendor-questionnaire", id, { id, vendorId: "V-1", vendor: "Globex Hosting", contact: "", contactId: "", customer: "Acme Test Co", questions: [], answers: [], status, sentBy: "Ada Admin", sentById: ids.admin, at: "2027-01-01",
      portal: { email: `${id.toLowerCase()}@globex.example.test`, tokenHash: "h", expiresAt: T0 + 60 * DAY, due: "2027-01-24", fails: 0, dead: false, items: {}, version: 0, clarify: [], history: [], ...portal } });
    await q("VQ-1", "Sent"); await q("VQ-2", "Submitted"); await q("VQ-3", "Sent", { dead: true }); await q("VQ-4", "Sent", { expiresAt: T0 + DAY }); // its link ran out: the email says to ask for a new one
    await put("vendor", "V-2", { id: "V-2", name: "Initrode", gate: "Blocked" }); await q("VQ-9", "Sent"); { const r = (await get<object>("vendor-questionnaire", "VQ-9"))!; await d.ws.tx(sys(), clock, (t) => t.update("vendor-questionnaire", "VQ-9", { ...r.data, vendorId: "V-2" }, r.version)); }
    await q("VQ-10", "Sent", { due: "2026-12-20" }); // more than 30 days ago when the job runs
    await q("VQ-5", "Reopened"); await q("VQ-6", "Reopened", { clarifyAt: "2027-01-28" }); await q("VQ-7", "Reopened", { clarifyAt: "2027-01-20" }); await q("VQ-8", "Sent", { due: "" });
    at(9); await runTick(d, ["vendor-link-reminders"]); // 24 January: the date itself is not late
    sent = []; at(10); for (let i = 0; i < 3; i++) await runTick(d, ["vendor-link-reminders"]); at(20); await runTick(d, ["vendor-link-reminders"]);
    expect(sent.map((m) => m.to).sort()).toEqual(["vq-1@globex.example.test", "vq-4@globex.example.test", "vq-7@globex.example.test"]);
    expect(sent[0].subject).toBe("Reminder: Acme Test Co's security questionnaire for Globex Hosting was due 2027-01-24"); expect(sent[0].text).not.toContain("/vendor");
    expect(store.auditLog.filter((e) => e.action === "vendor.portal.due_reminder")).toHaveLength(3);
  });
  it("one run asks for a limited number of emails; the rest go with the next, none twice", async () => {
    for (let i = 0; i < MAILS_MAX + 5; i++) await put("vendor-questionnaire", `VQ-${i}`, { id: `VQ-${i}`, vendorId: "V-1", vendor: "Globex Hosting", contact: "", contactId: "", questions: [], answers: [], status: "Sent", sentById: ids.admin, at: "2027-01-01",
      portal: { email: `c${i}@globex.example.test`, tokenHash: "h", expiresAt: T0 + 60 * DAY, due: "2027-01-14", fails: 0, dead: false, items: {}, version: 0, clarify: [], history: [] } });
    await runTick(d, ["vendor-link-reminders"]); expect(sent).toHaveLength(MAILS_MAX);
    await runTick(d, ["vendor-link-reminders"]); await runTick(d, ["vendor-link-reminders"]); expect(new Set(sent.map((m) => m.to)).size).toBe(MAILS_MAX + 5); expect(sent).toHaveLength(MAILS_MAX + 5);
  });
  it("an email service that does not answer: the job's emails stop at their time limit and count as failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); d.mail!.send = () => new Promise(() => {});
    await put("vendor-questionnaire", "VQ-1", { id: "VQ-1", vendorId: "V-1", vendor: "Globex Hosting", contact: "", contactId: "", questions: [], answers: [], status: "Sent", sentById: ids.admin, at: "2027-01-01",
      portal: { email: "sam@globex.example.test", tokenHash: "h", expiresAt: T0 + 60 * DAY, due: "2027-01-14", fails: 0, dead: false, items: {}, version: 0, clarify: [], history: [] } });
    try { const done = runTick(d, ["vendor-link-reminders"]); await vi.advanceTimersByTimeAsync(10_000); expect((await done).jobs["vendor-link-reminders"]).toEqual({ done: 1, failed: 1 }); }
    finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });
  it.each([[14, 14], [7, 14], [30, 14], [14, 60]])("BP-025: a questionnaire due in %i days with a link of %i days gets one overdue reminder", async (due, link) => {
    const { portal } = newPortal("sam@globex.example.test", new Date(T0 + due * DAY).toISOString().slice(0, 10), T0, undefined, undefined, link);
    await put("vendor-questionnaire", "VQ-1", { id: "VQ-1", vendorId: "V-1", vendor: "Globex Hosting", contact: "", contactId: "", customer: "Acme Test Co", questions: [], answers: [], status: "Sent", sentBy: "Ada Admin", sentById: ids.admin, at: "2027-01-15", portal });
    const late: number[] = [];
    for (let i = 0; i <= due + 35; i++) { sent = []; at(i); await runTick(d, ["vendor-link-reminders"]); if (sent.some((m) => m.subject.startsWith("Reminder:") && m.subject.includes("was due"))) late.push(i); }
    expect(late).toEqual([due + 1]);
  });
});

describe("an email that was not sent is not recorded as sent", () => {
  const q = (id: string, email: string, portal: object = {}) => put("vendor-questionnaire", id, { id, vendorId: "V-1", vendor: "Globex Hosting", contact: "", contactId: "", customer: "Acme Test Co", questions: [], answers: [], status: "Sent", sentBy: "Ada Admin", sentById: ids.admin, at: "2027-01-01",
    portal: { email, tokenHash: "h", expiresAt: T0 + 60 * DAY, due: "2027-01-10", fails: 0, dead: false, items: {}, version: 0, clarify: [], history: [], ...portal } });
  const run = async (id = "vendor-link-reminders") => (await runTick(d, [id])).jobs[id]; const reminders = () => actions("vendor.portal.due_reminder").length + actions("vendor.portal.link_reminder").length;
  it("no provider: nothing is recorded or failed, and the reminder goes once there is one", async () => {
    const mail = d.mail; d.mail = null; await q("VQ-1", "a@globex.example.test", { expiresAt: T0 + DAY });
    expect((await run()).failed).toBe(0); expect(reminders()).toBe(0); expect(told(ids.admin)).toHaveLength(1); // the sender is told in the app all the same
    d.mail = mail; await run(); await run(); expect(sent).toHaveLength(2); expect(reminders()).toBe(2); expect(told(ids.admin)).toHaveLength(1);
  });
  it("refused: a failed job, not recorded as reminded, and sent by the next run, once", async () => {
    await q("VQ-1", "a@globex.example.test"); const keep = d.mail!.send; d.mail!.send = async () => { throw new Error("refused"); };
    expect(await run()).toMatchObject({ failed: 1 }); expect(reminders()).toBe(0);
    d.mail!.send = keep; expect(await run()).toMatchObject({ failed: 0 }); await run(); expect(sent).toHaveLength(1); expect(reminders()).toBe(1);
    expect(actions("vendor.portal.due_reminder")[0]).toMatchObject({ recordKind: "vendor-questionnaire", recordId: "VQ-1" });
  });
  it("sent, but its log entry failed: never sent again", async () => {
    await q("VQ-1", "a@globex.example.test"); const audit = store.audit.bind(store);
    store.audit = async (e) => { if (e.action === "email.sent") throw new Error("statement timeout"); return audit(e); };
    expect(await run()).toMatchObject({ failed: 0 }); await run(); expect(sent).toHaveLength(1); expect(reminders()).toBe(1);
  });
  it("still waiting when the time was up: sent by the next run; one in flight is not sent again", async () => {
    for (let i = 0; i < 12; i++) await q(`VQ-${i}`, `a${i}@globex.example.test`);
    const keep = d.mail!.send; const begun: string[] = []; d.mail!.send = (m) => { begun.push(m.to); return new Promise(() => {}); };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try { const first = run(); await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(1000); expect(begun).toHaveLength(5); }); await vi.advanceTimersByTimeAsync(20_000); expect((await first).failed).toBe(12); } finally { vi.useRealTimers(); }
    d.mail!.send = keep; expect((await run()).failed).toBe(0); expect(sent.map((m) => m.to).filter((x) => begun.includes(x))).toEqual([]); expect(sent).toHaveLength(7);
  });
  it("over the address's limit: held for the next run, not a failure", async () => {
    for (let i = 0; i < 12; i++) await q(`VQ-${i}`, "same@globex.example.test");
    expect((await run()).failed).toBe(0); expect(sent).toHaveLength(10); expect(reminders()).toBe(10);
    clock += 2 * 3600_000; await run(); await run(); expect(sent).toHaveLength(12); expect(reminders()).toBe(12);
  });
  it("Trust Center: a refused warning or end is told by a later run, at most three times; without a provider both wait", async () => {
    const person = (key: string, until: number) => ({ key, email: `${key.slice(2)}@initech.example.test`, access: ["TR-D1"], until });
    await put("trust-account", "TA-1", { id: "TA-1", company: "Initech", domain: "initech.example.test", nda: "", viewers: [], access: ["TR-D1"], status: "Active", people: [person("e:warn", T0 + 10 * DAY), person("e:end", T0 - 1)] });
    const mail = d.mail!; d.mail = null; expect((await run("trust-grant-expiry")).failed).toBe(0);
    let tried = 0; const keep = mail.send; mail.send = async () => { tried++; throw new Error("refused"); }; d.mail = mail;
    expect((await run("trust-grant-expiry")).failed).toBe(2); mail.send = keep;
    await run("trust-grant-expiry"); await run("trust-grant-expiry"); expect(sent.map((m) => m.to).sort()).toEqual(["end@initech.example.test", "warn@initech.example.test"]); expect(tried).toBe(2);
    await put("trust-account", "TA-2", { id: "TA-2", company: "Initech", domain: "initech.example.test", nda: "", viewers: [], access: ["TR-D1"], status: "Active", people: [person("e:never", T0 - 1)] });
    tried = 0; mail.send = async () => { tried++; throw new Error("refused"); }; for (let i = 0; i < 5; i++) await run("trust-grant-expiry"); expect(tried).toBe(3);
  });
});
