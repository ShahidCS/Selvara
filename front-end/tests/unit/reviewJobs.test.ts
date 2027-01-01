import { beforeEach, describe, expect, it } from "vitest";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { DAILY_HOUR_UTC, runTick } from "@/server/scheduler";
import { periodOf, stageOf } from "@/server/reviewJobs";
import { MAIL_TRIES, STAMP, UNIT_MAX } from "@/server/jobStamp";
import { GOVERNANCE, tierDefault, tierLimit } from "@/lib/governance";

/* Phase 3d: review cadences the scheduler keeps (ROLE_JOURNEYS_REVIEW.md section 13.4, jobs 12 to 15). Synthetic people, companies,
   vendors and addresses only. */
const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 15, DAILY_HOUR_UTC, 7);
let clock = T0; let d: Deps; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let sent: MailMessage[] = [];
const ids = { admin: "22222222-2222-4222-8222-222222222222", admin2: "33333333-3333-4333-8333-333333333333", member: "44444444-4444-4444-8444-444444444444", analyst: "66666666-6666-4666-8666-666666666666", auditor: "55555555-5555-4555-8555-555555555555" };

beforeEach(async () => {
  clock = T0; sent = [];
  store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth: new MemoryAuth(() => clock), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(),
    site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "noreply@example.test", send: async (m) => { sent.push(m); } } };
  for (const [id, role, name] of [[ids.admin, "admin", "Ada Admin"], [ids.admin2, "admin", "Ben Admin"], [ids.member, "employee", "Eve Member"], [ids.analyst, "analyst", "Ana Analyst"], [ids.auditor, "auditor", "Ola Auditor"]] as const) {
    await store.insertProfile({ id, email: `${name.split(" ")[0].toLowerCase()}@acme.example.test`, person: name, status: "Active", requestedAt: clock });
    dir.addMember(ACME, id, role); await dir.touchMember(ACME, id, clock);
  }
  dir.memberships.find((m) => m.userId === ids.auditor)!.decidedAt = T0;
});
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const put = (kind: string, id: string, data: object) => d.ws.tx(sys(), clock, (t) => t.insert(kind, id, data));
const told = (userId: string) => store.notices.filter((n) => n.userId === userId).map((n) => n.text);
const actions = (a: string) => store.auditLog.filter((e) => e.action === a);
const at = (days: number) => { clock = T0 + days * DAY; };

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("the dates", () => {
  it("are announced at the smallest stage reached, never before the first", () => {
    expect(stageOf(iso(T0 + 61 * DAY), T0, [60, 30, 0])).toBeNull();
    expect(stageOf(iso(T0 + 60 * DAY), T0, [60, 30, 0])).toBe(60);
    expect(stageOf(iso(T0 + 12 * DAY), T0, [60, 30, 0])).toBe(30);
    expect(stageOf(iso(T0 - 3 * DAY), T0, [60, 30, 0])).toBe(0);
    expect(stageOf("not a date", T0, [30, 0])).toBeNull();
    expect(periodOf(Date.UTC(2027, 4, 20), 3)).toEqual({ index: Math.floor((2027 * 12 + 4) / 3), start: Date.UTC(2027, 3, 1) });
  });
  it("access.recertMonths is in the registry: 12 months, 6 on Regulated (its limit)", () => {
    const def = GOVERNANCE.find((x) => x.key === "access.recertMonths")!;
    expect([tierDefault(def, "standard"), tierDefault(def, "regulated"), tierLimit(def, "regulated")]).toEqual([12, 6, 6]);
  });
});

const vendor = (id: string, over: object = {}) => ({ id, name: `Vendor ${id}`, cat: "Cloud", tier: "High", score: 70, status: "Active", gate: "Approved", nextReview: iso(T0 + 100 * DAY), certs: [], findings: [], monitoring: [], apps: [], reassessments: [], requestedById: ids.analyst, ...over });

describe("vendor reassessment (job 12)", () => {
  it("announces the date 30 days ahead and on the day, once each, to the admins and to who asked for the vendor when their role opens Vendors; a blocked vendor is not announced", async () => {
    await put("vendor", "V-1", vendor("V-1", { nextReview: iso(T0 + 30 * DAY) }));
    await put("vendor", "V-2", vendor("V-2", { nextReview: iso(T0 + 30 * DAY), gate: "Blocked" }));
    await put("vendor", "V-3", vendor("V-3", { nextReview: iso(T0 + 90 * DAY), requestedById: ids.member }));
    await runTick(d, ["vendor-reassessment"]); await runTick(d, ["vendor-reassessment"]);
    expect(actions("vendor.reassessment.due").map((e) => e.target)).toEqual([`V-1 Vendor V-1 (High): reassessment is due in 30 days (${iso(T0 + 30 * DAY)})`]);
    for (const id of [ids.admin, ids.admin2, ids.analyst]) expect(told(id)).toHaveLength(1);
    at(30); await runTick(d, ["vendor-reassessment"]);
    expect(actions("vendor.reassessment.due").at(-1)!.target).toMatch(/is due \(/);
    expect(actions("vendor.reassessment.due")).toHaveLength(2);
    expect(told(ids.member)).toEqual([]);
  });
  it("tells a Member who asked for a vendor nothing about its reviews and documents: they are the admins' work", async () => {
    await put("vendor", "V-1", vendor("V-1", { nextReview: iso(T0 - 20 * DAY), requestedById: ids.member, certs: [{ id: "C-1", type: "SOC 2 Type II", expires: iso(T0 + 30 * DAY), recordedBy: "Ada Admin" }] }));
    await runTick(d, ["vendor-reassessment", "vendor-document-expiry"]);
    expect(told(ids.admin)).toHaveLength(2); expect(told(ids.analyst)).toEqual([]); expect(told(ids.member)).toEqual([]);
  });
  it("BP-025: once a week while it is late, escalated to all company admins from 14 days, and quiet again once an assessment moves the date", async () => {
    await put("vendor", "V-1", vendor("V-1", { nextReview: iso(T0) }));
    await put("vendor", "V-2", vendor("V-2", { nextReview: iso(T0), gate: "Blocked" }));
    for (const day of [0, 6, 7, 8, 13, 14, 15, 21]) { at(day); await runTick(d, ["vendor-reassessment"]); await runTick(d, ["vendor-reassessment"]); }
    expect(actions("vendor.reassessment.due")).toHaveLength(1);
    expect(actions("vendor.reassessment.overdue").map((e) => e.target)).toEqual([`V-1 Vendor V-1 (High): reassessment 7 days overdue (due ${iso(T0)})`]);
    expect(actions("vendor.reassessment.escalated").map((e) => e.target)).toEqual([14, 21].map((n) => `V-1 Vendor V-1 (High): reassessment ${n} days overdue (due ${iso(T0)})`));
    for (const id of [ids.admin, ids.admin2, ids.analyst]) {
      expect(told(id)).toHaveLength(4);
      expect(told(id).filter((x) => x.startsWith("Escalated to all company admins:"))).toHaveLength(2);
    }
    expect(told(ids.auditor)).toEqual([]);
    await d.ws.tx(sys(), clock, async (t) => { const r = (await t.get<object>("vendor", "V-1"))!; await t.update("vendor", "V-1", { ...r.data, nextReview: iso(clock + 365 * DAY) }, r.version); });
    at(28); await runTick(d, ["vendor-reassessment"]); expect(told(ids.admin)).toHaveLength(4);
  });
  it("BP-025: a vendor already late for weeks gets this week's notice only", async () => {
    await put("vendor", "V-1", vendor("V-1", { nextReview: iso(T0 - 60 * DAY) }));
    await runTick(d, ["vendor-reassessment"]); await runTick(d, ["vendor-reassessment"]);
    expect(told(ids.admin)).toHaveLength(1); expect(actions("vendor.reassessment.escalated")).toHaveLength(1);
  });
});

describe("many vendors late at once (job 12)", () => {
  it("each person gets one notice for them all, a requester only for their own; one vendor keeps its own text", async () => {
    for (let i = 0; i < 6; i++) await put("vendor", `V-${i}`, vendor(`V-${i}`, { nextReview: iso(T0 - (i < 5 ? 60 : 8) * DAY), requestedById: i < 2 ? ids.analyst : undefined }));
    await runTick(d, ["vendor-reassessment"]); await runTick(d, ["vendor-reassessment"]);
    for (const id of [ids.admin, ids.admin2]) expect(told(id)).toEqual(["Escalated to all company admins: 5 vendor reassessments 14 or more days overdue: Vendor V-0, Vendor V-1, Vendor V-2 and 2 more. Record a reassessment for each in Vendors.",
      `Vendor reassessment 8 days overdue: Vendor V-5 (High tier, due ${iso(T0 - 8 * DAY)}). Record a reassessment in Vendors.`]);
    expect(told(ids.analyst)).toEqual([expect.stringContaining("2 vendor reassessments 14 or more days overdue: Vendor V-0, Vendor V-1.")]);
    expect(actions("vendor.reassessment.escalated")).toHaveLength(5);
  });
  it("goes on in units of work that commit, and stops between two when the time is up, stamping only what it announced", async () => {
    await d.ws.tx(sys(), clock, async (t) => { for (let i = 0; i < 2 * UNIT_MAX + 10; i++) await t.insert("vendor", `V-${i}`, vendor(`V-${i}`, { nextReview: iso(T0 - 60 * DAY) })); });
    const stamps = async () => d.ws.tx(sys(), clock, (t) => t.count(STAMP));
    let ms = 0; const tx = d.ws.tx.bind(d.ws); d.ws.tx = (async (...a: Parameters<typeof tx>) => { const r = await tx(...a); ms += 50_000; return r; }) as typeof d.ws.tx;
    const out = await runTick(d, ["vendor-reassessment"], () => ms); d.ws.tx = tx as typeof d.ws.tx;
    expect(out.left).toBe(1); expect(out.jobs["vendor-reassessment"].done).toBe(UNIT_MAX); expect(await stamps()).toBe(UNIT_MAX); expect(told(ids.admin)).toHaveLength(1);
    expect((await runTick(d, ["vendor-reassessment"])).jobs["vendor-reassessment"].done).toBe(UNIT_MAX + 10); expect(told(ids.admin)).toHaveLength(3); // one a unit of work
    expect(actions("vendor.reassessment.escalated")).toHaveLength(2 * UNIT_MAX + 10);
  }, 30_000);
});

describe("vendor document expiry (job 13)", () => {
  it("an email the provider refuses fails the job and is tried again, at most MAIL_TRIES times; the notices are not repeated", async () => {
    await put("vendor", "V-1", vendor("V-1", { certs: [{ id: "C-1", type: "SOC 2 Type II", expires: iso(T0 + 60 * DAY), recordedBy: "Ada Admin" }] }));
    await put("vendor-questionnaire", "VQ-1", { id: "VQ-1", vendorId: "V-1", vendor: "Vendor V-1", customer: "Acme Test Co", status: "Submitted", at: "2026-12-01", sentBy: "Ada Admin", sentById: ids.admin, portal: { email: "contact@vendor.example.test" } });
    let tried = 0; const keep = d.mail!.send; d.mail!.send = async () => { tried++; throw new Error("refused"); }; const failed: number[] = [];
    for (let i = 0; i < MAIL_TRIES + 2; i++) { at(i); failed.push((await runTick(d, ["vendor-document-expiry"])).jobs["vendor-document-expiry"].failed); }
    d.mail!.send = keep; await runTick(d, ["vendor-document-expiry"]);
    expect(tried).toBe(MAIL_TRIES); expect(failed).toEqual([1, 1, 1, 0, 0]); expect(sent).toEqual([]);
    expect(told(ids.admin)).toHaveLength(1); expect(actions("vendor.document.expiring")).toHaveLength(1);
  });
  it("announces at 60, 30 and 0 days, emails the latest questionnaire contact, and skips a waived document", async () => {
    await put("vendor", "V-1", vendor("V-1", { certs: [{ id: "C-1", type: "SOC 2 Type II", expires: iso(T0 + 60 * DAY), recordedBy: "Ada Admin" }, { id: "C-2", type: "ISO 27001", expires: iso(T0 + 60 * DAY), recordedBy: "Ada Admin", waived: true }] }));
    await put("vendor-questionnaire", "VQ-1", { id: "VQ-1", vendorId: "V-1", vendor: "Vendor V-1", customer: "Acme Test Co", status: "Submitted", at: "2026-12-01", sentBy: "Ada Admin", sentById: ids.admin, portal: { email: "contact@vendor.example.test" } });
    for (const day of [0, 1, 30, 31, 60]) { at(day); await runTick(d, ["vendor-document-expiry"]); }
    expect(actions("vendor.document.expiring").map((e) => e.target)).toEqual([
      `V-1 Vendor V-1: SOC 2 Type II expires in 60 days (${iso(T0 + 60 * DAY)})`, `V-1 Vendor V-1: SOC 2 Type II expires in 30 days (${iso(T0 + 60 * DAY)})`, `V-1 Vendor V-1: SOC 2 Type II expired on ${iso(T0 + 60 * DAY)}`]);
    expect(sent.filter((m) => m.to === "contact@vendor.example.test")).toHaveLength(3);
    expect(told(ids.admin)).toHaveLength(3);
  });
});

describe("AI system review (job 14)", () => {
  it("an owner whose role does not open AI Governance is told to ask an admin, from My Work, and the admins hear of it at the same stage", async () => {
    const due = iso(T0 + 30 * DAY); await put("ai-system", "AI-01", { id: "AI-01", name: "Support triage model", status: "Approved", ownerId: ids.member, lastReview: iso(T0 - 335 * DAY), nextReview: due }); await runTick(d, ["ai-system-review"]);
    const to = (id: string) => store.notices.filter((n) => n.userId === id).map((n) => [n.text, n.link]);
    expect(to(ids.member)).toEqual([[`AI system review is due in 30 days (${due}): Support triage model. Ask a company admin to start its review.`, "/ws/work"]]);
    for (const id of [ids.admin, ids.admin2]) expect(to(id)).toEqual([[`AI system review is due in 30 days (${due}): Support triage model. Start its review in AI Governance.`, "/ws/ai/AI-01"]]);
    await runTick(d, ["ai-system-review"]); expect(to(ids.admin)).toHaveLength(1);
  });
  it("announces an approved system's review to its owner 30 days ahead, and to the admins on the day; others are not announced", async () => {
    dir.memberships.find((m) => m.userId === ids.member)!.role = "owner"; // a role that opens AI Governance
    await put("ai-system", "AI-01", { id: "AI-01", name: "Support triage model", status: "Approved", ownerId: ids.member, lastReview: iso(T0 - 335 * DAY), nextReview: iso(T0 + 30 * DAY) });
    await put("ai-system", "AI-02", { id: "AI-02", name: "Draft model", status: "In review", ownerId: ids.member, lastReview: "", nextReview: "" });
    await runTick(d, ["ai-system-review"]);
    expect(told(ids.member)).toHaveLength(1); expect(told(ids.admin)).toHaveLength(0);
    at(30); await runTick(d, ["ai-system-review"]);
    expect(told(ids.member)).toHaveLength(2); expect(told(ids.admin)).toHaveLength(1);
    expect(actions("ai.review.due").map((e) => e.target)).toEqual([`AI-01 Support triage model: review is due in 30 days (${iso(T0 + 30 * DAY)})`, `AI-01 Support triage model: review is due (${iso(T0 + 30 * DAY)})`]);
  });
});

describe("access recertification (job 15)", () => {
  const reviews = () => d.ws.tx(sys(), clock, async (t) => { const out: { scope: string; createdBy: string; accounts: unknown[] }[] = []; await t.scan<{ scope: string; createdBy: string; accounts: unknown[] }>("access-review", {}, (b) => { out.push(...b.map((x) => x.data)); }); return out; });
  it("opens one review of all accounts per period (covering privileged ones), then a privileged one each quarter; never twice", async () => {
    await put("grant", "G-1", { id: "G-1", userId: ids.member, user: "Eve Member", system: "Billing", level: "Admin", status: "Active" });
    await put("grant", "G-2", { id: "G-2", userId: ids.member, user: "Eve Member", system: "Wiki", level: "Read", status: "Active" });
    await runTick(d, ["access-recertification"]); await runTick(d, ["access-recertification"]);
    expect((await reviews()).map((r) => [r.scope, r.createdBy, r.accounts.length])).toEqual([["All accounts", "System", 2]]);
    expect(told(ids.admin)[0]).toMatch(/^Access recertification REV-\d+ opened: 2 account\(s\), all accounts/);
    at(90); await runTick(d, ["access-recertification"]); // the next quarter (April): privileged only
    expect((await reviews()).map((r) => [r.scope, r.accounts.length])).toEqual([["All accounts", 2], ["Privileged accounts only", 1]]);
    expect(actions("access.review.created")).toHaveLength(2);
  });
  it("does not open one when the admins already started one for that scope in the period", async () => {
    await put("grant", "G-1", { id: "G-1", userId: ids.member, user: "Eve Member", system: "Billing", level: "Admin", status: "Active" });
    await put("access-review", "REV-1", { id: "REV-1", name: "Annual review", scope: "All accounts", status: "Open", createdBy: "Ada Admin", createdById: ids.admin, at: T0 - DAY, accounts: [] });
    await runTick(d, ["access-recertification"]);
    expect(await reviews()).toHaveLength(1); expect(actions("access.review.created")).toHaveLength(0);
  });
});
