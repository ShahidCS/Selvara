import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { VCOOKIE } from "@/server/visitor";
import type { Account } from "@/server/billing";
import type { Mailer, MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import {
  ADDON_OFF, ADMIN_ONLY, CUSTOM_DOMAIN, DUPLICATE, MAX_ACTIVE, TOO_MANY, VENDOR_QUESTIONS_ADDON, activeQuestions, addOnName, addOnOn, customText, isAddOn, questionInput, sameText,
  type CustomQuestion,
} from "@/lib/vendorQuestions";
import { testAuthenticator, type TestKey } from "./passkeyHelper";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { addVendorQuestion, editVendorQuestion, getVendorQuestions, resetDemoVendorQuestions, retireVendorQuestion, setDemoAddOn } from "@/services/vendorQuestions";
import { createVendor, sendQuestionnaire } from "@/features/vendors/services/vendors";

/* Custom vendor questions, a paid add-on (owner decision of 2026-12-06, evening answers 4 and 10), through `handle`, as /api runs it, against
   the in-memory stand-ins:
   - the add-on has a price on the price list, which (as every price-list change) a second elevated super admin approves;
   - one elevated super admin turns it on or off for a company (reason and ticket), audited in the platform's log and the company's; on needs
     a billing account and a price; it is billed on the company's next invoice;
   - while it is on, a Company Admin adds, edits and retires the company's questions (audited); they are added after the tier's question set to
     every questionnaire sent from then on, in the workspace and through the vendor portal; a questionnaire keeps its own copy;
   - while it is off, every change is refused (deny by default) and the questions are kept.
   Synthetic people, companies, addresses and amounts only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = []; const KEYS = new Map<string, TestKey>();
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0; KEYS.clear();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: MAIL, pstore: new MemoryPlatStore(store) } as Deps;
});
/** Phase 4b: files from the vendor portal need a scanner (upload.outsideUnscanned), so these tests run with a stub that finds every file clean. */
beforeEach(() => { d.scanner = { scan: async () => ({ clean: true, engine: "Test scanner" }) }; });
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookies: Record<string, string> | string = {}, raw?: Uint8Array): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", raw, cookies: typeof cookies === "string" ? { [COOKIE]: cookies } : cookies,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
const body = <T,>(r: Res) => r.body as T;
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock });
  if (role === "support") dir.staff.set(id, role); else dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  return { id, cookie: cookieOf(v) };
}
async function superAdmin(email: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.staff.set(id, "super");
  const key = await testAuthenticator("app.example.test", ORIGIN);
  const st = body<{ ticket: string; challenge: string }>(await call("POST", "auth/sign-in", { email, password: PW }));
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  expect(res.status).toBe(200); KEYS.set(cookieOf(res), key); return { id, cookie: cookieOf(res) };
}
async function elevate(cookie: string) {
  const ch = body<{ challenge: string }>(await call("POST", "admin/elevation/challenge", {}, cookie));
  expect((await call("POST", "admin/elevation", { reason: "Billing changes for a customer", ticket: "FIN-101", minutes: 60, assertion: await KEYS.get(cookie)!.assert(ch.challenge) }, cookie)).status).toBe(200);
}
const M = { reason: "Ordered by the customer in writing", ticket: "FIN-1234" };
const addOn = (cookie: string, action: string, over: Record<string, unknown> = {}, tenant = ACME) => call("POST", `admin/billing/accounts/${tenant}/add-ons/${action}`, { addOn: VENDOR_QUESTIONS_ADDON, ...M, ...over }, cookie);
type Prices = { plans: Record<string, { monthly: number; seats: number }>; addOns?: Record<string, { monthly: number }> };
const admin = async (cookie: string) => body<{ accounts: (Account & { tenantId: string })[]; prices: Prices; invoices: { id: string; tenantId: string; lines: { text: string; qty: number; unit: number; amount: number }[]; subtotal: number }[] }>(await call("GET", "admin/billing", {}, cookie));
/** The plans in force, as the price form sends them (in currency units). */
const plansOf = (p: Prices) => Object.fromEntries(Object.entries(p.plans).map(([k, v]) => [k, { monthly: v.monthly / 100, seats: v.seats }]));
/** The company's billing account, with or without the add-on, as the platform keeps it (written directly, as in billingAdmin.test.ts). */
async function account(addOns: string[] = [VENDOR_QUESTIONS_ADDON]) {
  const ps = d.pstore as MemoryPlatStore;
  await ps.tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    const cur = await t.get<Account>("billing-account", ACME);
    const acc: Account = { ...(cur?.data ?? { tenantId: ACME, ref: "acme-eu", company: "Acme Test Co", plan: "Starter", cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" }, address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: clock }), addOns };
    if (cur) await t.update("billing-account", ACME, acc, cur.version); else await t.insert("billing-account", ACME, ACME, acc);
  });
}
const questions = async (cookie: string) => body<{ on: boolean; questions: CustomQuestion[]; limits: { min: number; max: number; evidenceMax: number; active: number } }>(await call("GET", "ws/vendor-questions", {}, cookie));
const add = (cookie: string, text: string, evidence = "") => call("POST", "ws/vendor-questions", { text, evidence }, cookie);
type VQ = { id: string; vendorId: string; preset: string; custom?: number; questions: { q: string; required: boolean }[]; portal?: { questions: { id: string; domain: string; critical: boolean }[] } };
const vq = async (cookie: string) => body<{ questionnaires: VQ[] }>(await call("GET", "ws/data/vendors", {}, cookie)).questionnaires;
const addVendor = async (cookie: string, name: string, tier = "Low") => { const r = await call("POST", "ws/vendors", { name, cat: "Cloud", tier, data: false }, cookie); expect(r.status).toBe(200); return body<{ id: string }>(r).id; };
const Q1 = "Do you keep a register of every subprocessor that handles our data?";
const Q2 = "Do you test your backups by restoring them at least once a year?";

describe("shared rules (lib/vendorQuestions.ts)", () => {
  it("checks a question's text and evidence, cleans control characters and spacing, and never cuts text silently", () => {
    expect(questionInput({ text: "Too short" })).toEqual({ error: "Write the question in at least 10 characters." });
    expect(questionInput({ text: "x".repeat(501) })).toEqual({ error: "A question has at most 500 characters." });
    expect(questionInput({ text: Q1, evidence: "e".repeat(201) })).toEqual({ error: "The evidence to ask for has at most 200 characters." });
    expect(questionInput({ text: `  Do you\u0000 encrypt\n\n laptops?\u0007 `, evidence: 42 })).toEqual({ text: "Do you encrypt laptops?", evidence: "" });
    expect(questionInput({ text: ["not", "text"] })).toEqual({ error: "Write the question in at least 10 characters." });
    expect(sameText("Do you  ENCRYPT laptops?", "do you encrypt laptops?")).toBe(true);
    expect(sameText("Do you encrypt laptops?", "Do you encrypt phones?")).toBe(false);
  });
  it("adds the active questions in the order they were added, under their own domain; evidence makes a question critical", () => {
    const q = (id: string, status: CustomQuestion["status"], evidence = ""): CustomQuestion => ({ id, text: `Question ${id}`, evidence, status, addedBy: "Jordan Avery", addedAt: 0 });
    expect(activeQuestions([q("CQ-10", "Active"), q("CQ-2", "Active", "The policy"), q("CQ-3", "Retired")])).toEqual([
      { domain: CUSTOM_DOMAIN, id: "CQ-2", text: "Question CQ-2", critical: true, evidence: "The policy" },
      { domain: CUSTOM_DOMAIN, id: "CQ-10", text: "Question CQ-10", critical: false, evidence: "" },
    ]);
    expect([customText(0), customText(1), customText(3)]).toEqual(["", " and 1 company question", " and 3 company questions"]);
  });
  it("knows only its own add-ons; a missing or malformed list is off (deny by default)", () => {
    expect([isAddOn(VENDOR_QUESTIONS_ADDON), isAddOn("toString"), isAddOn("__proto__"), isAddOn(7)]).toEqual([true, false, false, false]);
    expect(addOnName(VENDOR_QUESTIONS_ADDON)).toBe("Custom vendor questions");
    expect([addOnOn(null), addOnOn({}), addOnOn({ addOns: "vendor-questions" }), addOnOn({ addOns: [] }), addOnOn({ addOns: [VENDOR_QUESTIONS_ADDON] })]).toEqual([false, false, false, false, true]);
  });
});

describe("the add-on in the Admin Console (server/admin8.ts)", () => {
  it("is priced through a four-eyes price change, turned on and off by one elevated super admin per company, audited in both logs and billed", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); const ravi = await superAdmin("ravi@platform.example", "Ravi Shah");
    const casey = await superAdmin("casey@platform.example", "Casey Morgan"); // not elevated
    const sam = await member("sam@platform.example", "support", "Sam Hayes"); const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    await elevate(dana.cookie); await elevate(ravi.cookie);
    // no billing account yet: nothing to turn on
    expect((await addOn(dana.cookie, "on")).status).toBe(404);
    expect((await call("POST", "admin/billing/accounts", { tenantId: ACME, plan: "Starter", cycle: "Monthly", currency: "USD", country: "US", method: "Invoice and bank transfer", contactName: "Accounts Team", contactEmail: "accounts@acme.example", address: "1 Test Street", ...M }, dana.cookie)).status).toBe(200);
    // no price for it yet: refused, and nobody but an elevated super admin may ask
    expect(body<{ error: string }>(await addOn(dana.cookie, "on"))).toEqual({ error: "Custom vendor questions has no price on the price list. Set its price first (a second elevated super admin approves it)." });
    expect((await addOn(sam.cookie, "on")).status).toBe(403);
    expect((await addOn(casey.cookie, "on")).status).toBe(403);
    expect((await addOn(jordan.cookie, "on")).status).toBe(403);
    // the price: only known add-ons and sensible amounts; a request another elevated super admin approves
    const plans = plansOf((await admin(dana.cookie)).prices);
    expect((await call("POST", "admin/billing/pricing", { plans, addOns: { "other-addon": { monthly: 10 } }, ...M }, dana.cookie)).status).toBe(400);
    expect((await call("POST", "admin/billing/pricing", { plans, addOns: { [VENDOR_QUESTIONS_ADDON]: { monthly: -1 } }, ...M }, dana.cookie)).status).toBe(400);
    expect((await call("POST", "admin/billing/pricing", { plans, addOns: [1], ...M }, dana.cookie)).status).toBe(400);
    expect((await call("POST", "admin/billing/pricing", { plans, addOns: { [VENDOR_QUESTIONS_ADDON]: { monthly: 99 } }, ...M }, dana.cookie)).status).toBe(202);
    const ap = body<{ id: string; kind: string; status: string; title: string }[]>(await call("GET", "admin/approvals", {}, ravi.cookie)).find((a) => a.kind === "billing.pricing" && a.status === "Pending")!;
    expect(ap.title).toMatch(/add-ons: Custom vendor questions 99\.00 USD\/month$/);
    expect((await call("POST", `admin/approvals/${ap.id}/approve`, { reason: "Checked the ticket and the price" }, dana.cookie)).status).toBe(403); // never the requester
    expect((await call("POST", `admin/approvals/${ap.id}/approve`, { reason: "Checked the ticket and the price" }, ravi.cookie)).status).toBe(200);
    expect((await admin(dana.cookie)).prices.addOns).toEqual({ [VENDOR_QUESTIONS_ADDON]: { monthly: 9900 } });
    expect(log("pricing.updated").at(-1)!.target).toMatch(/add-ons: Custom vendor questions 99\.00 USD\/month; reason/);
    // a later price change that leaves the add-ons out keeps their prices
    expect((await call("POST", "admin/billing/pricing", { plans, ...M }, ravi.cookie)).status).toBe(202);
    const ap2 = body<{ id: string; kind: string; status: string }[]>(await call("GET", "admin/approvals", {}, dana.cookie)).find((a) => a.kind === "billing.pricing" && a.status === "Pending")!;
    expect((await call("POST", `admin/approvals/${ap2.id}/approve`, { reason: "Checked the ticket and the price" }, dana.cookie)).status).toBe(200);
    expect((await admin(dana.cookie)).prices.addOns).toEqual({ [VENDOR_QUESTIONS_ADDON]: { monthly: 9900 } });
    // on: a reason and a ticket, a known add-on and action; once
    expect((await addOn(dana.cookie, "on", { reason: "short" })).status).toBe(400);
    expect((await addOn(dana.cookie, "on", { addOn: "toString" })).status).toBe(400);
    expect((await addOn(dana.cookie, "maybe")).status).toBe(404);
    expect((await addOn(dana.cookie, "on", {}, "no-such-company")).status).toBe(404);
    expect((await addOn(dana.cookie, "on")).status).toBe(200);
    expect((await addOn(dana.cookie, "on")).status).toBe(409);
    expect((await admin(dana.cookie)).accounts.find((a) => a.tenantId === ACME)!.addOns).toEqual([VENDOR_QUESTIONS_ADDON]);
    const on = log("billing.addon.enabled");
    expect(on.map((x) => x.tenantId ?? null).sort()).toEqual([ACME, null].sort()); // the platform's log and the company's own
    expect(on[0].target).toBe("acme-eu: Custom vendor questions turned on, 99.00 USD/month from the next invoice; reason: Ordered by the customer in writing; ticket FIN-1234");
    // billed on the next invoice, after the plan
    const issued = body<{ issued: string[] }>(await call("POST", "admin/billing/issue", { upTo: new Date(clock).toISOString().slice(0, 10) }, dana.cookie));
    expect(issued.issued).toHaveLength(1);
    const inv = (await admin(dana.cookie)).invoices.find((i) => i.tenantId === ACME)!;
    expect(inv.lines.map((l) => [l.text.replace(/ \(.*\)$/, ""), l.qty, l.unit])).toEqual([["Starter plan, monthly", 1, plans.Starter.monthly * 100], ["Custom vendor questions add-on, monthly", 1, 9900]]);
    expect(inv.subtotal).toBe(plans.Starter.monthly * 100 + 9900);
    // off: at once, audited in both logs; not twice
    expect((await addOn(sam.cookie, "off")).status).toBe(403);
    expect((await addOn(dana.cookie, "off")).status).toBe(200);
    expect((await addOn(dana.cookie, "off")).status).toBe(409);
    expect((await admin(dana.cookie)).accounts.find((a) => a.tenantId === ACME)!.addOns).toEqual([]);
    expect(log("billing.addon.disabled").map((x) => x.tenantId ?? null).sort()).toEqual([ACME, null].sort());
  });
  it("stops an invoice rather than leave out an add-on that is on but has no price", async () => {
    const dana = await superAdmin("dana@platform.example", "Dana Whitfield"); await elevate(dana.cookie);
    await account(); // on, but the price list has no price for it (written directly: the route itself refuses this)
    const out = body<{ issued: string[]; skipped: string[] }>(await call("POST", "admin/billing/issue", { upTo: "2027-02-01" }, dana.cookie));
    expect(out.issued).toEqual([]); expect(out.skipped).toEqual(["acme-eu: add-on Custom vendor questions has no price"]);
  });
});

describe("the company's questions (server/ws/vendorQuestions.ts)", () => {
  it("are refused without the add-on, changed by company admins only, audited, and added to every questionnaire sent from then on", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    const priya = await member("priya@acme.example", "employee", "Priya Nair"); const vee = await member("vee@vendor.example", "vendor", "Vee Contact");
    // deny by default: no billing account, then an account without the add-on
    expect(await questions(jordan.cookie)).toMatchObject({ on: false, questions: [], limits: { min: 10, max: 500, evidenceMax: 200, active: MAX_ACTIVE } });
    expect(body<{ error: string }>(await add(jordan.cookie, Q1))).toEqual({ error: ADDON_OFF });
    await account([]); expect((await add(jordan.cookie, Q1)).status).toBe(403);
    await account();
    expect((await questions(jordan.cookie)).on).toBe(true);
    for (const c of [owen.cookie, priya.cookie]) { expect(body<{ error: string }>(await add(c, Q1))).toEqual({ error: ADMIN_ONLY }); expect((await call("GET", "ws/vendor-questions", {}, c)).status).toBe(403); }
    expect((await add(jordan.cookie, "Too short")).status).toBe(400);
    const a = body<CustomQuestion>(await add(jordan.cookie, Q1, "The current subprocessor register"));
    const b = body<CustomQuestion>(await add(jordan.cookie, Q2));
    expect([a.id, a.status, a.evidence, b.id, b.evidence]).toEqual(["CQ-1", "Active", "The current subprocessor register", "CQ-2", ""]);
    expect(body<{ error: string }>(await add(jordan.cookie, Q1.toUpperCase()))).toEqual({ error: DUPLICATE });
    expect(log("vendor.question.added").map((x) => [x.target, x.cat, x.recordKind, x.recordId])).toEqual([
      [`CQ-1: "${Q1}" (evidence when Yes: The current subprocessor register) by Jordan Avery`, "Vendor", "vendor-question", "CQ-1"],
      [`CQ-2: "${Q2}" by Jordan Avery`, "Vendor", "vendor-question", "CQ-2"],
    ]);
    // an edit: something must change, never into another active question's text; a missing id is not found
    const Q2b = "Do you test your backups by restoring them at least twice a year?";
    expect((await call("POST", "ws/vendor-questions/CQ-2", { text: Q2 }, jordan.cookie)).status).toBe(400);
    expect(body<{ error: string }>(await call("POST", "ws/vendor-questions/CQ-2", { text: Q1 }, jordan.cookie))).toEqual({ error: DUPLICATE });
    expect((await call("POST", "ws/vendor-questions/CQ-99", { text: Q2b }, jordan.cookie)).status).toBe(404);
    expect((await call("POST", "ws/vendor-questions/vendor-1", { text: Q2b }, jordan.cookie)).status).toBe(404);
    expect((await call("POST", "ws/vendor-questions/CQ-2", { text: Q2b }, priya.cookie)).status).toBe(403);
    expect(body<CustomQuestion>(await call("POST", "ws/vendor-questions/CQ-2", { text: Q2b, evidence: "The last restore test report" }, jordan.cookie))).toMatchObject({ text: Q2b, evidence: "The last restore test report", changedBy: "Jordan Avery" });
    expect(log("vendor.question.changed")[0].changes).toEqual({ text: { from: Q2, to: Q2b }, evidence: { from: "", to: "The last restore test report" } });
    // sent in the workspace to a Low vendor: the short set (12), then the company's questions, all required
    const low = await addVendor(jordan.cookie, "Example Print Ltd");
    expect((await call("POST", `ws/vendors/${low}/questionnaire`, { contactId: vee.id }, jordan.cookie)).status).toBe(200);
    const first = (await vq(jordan.cookie)).find((q) => q.vendorId === low)!;
    expect([first.preset, first.custom, first.questions.length]).toEqual(["short", 2, 14]);
    expect(first.questions.slice(12)).toEqual([{ q: Q1, required: true }, { q: Q2b, required: true }]);
    expect(log("vendor.questionnaire.sent")[0].target).toMatch(/Short assessment \(12 questions\) and 2 company questions, Low tier$/);
    // retiring keeps the question listed; a retired question is neither edited nor retired again
    expect((await call("POST", "ws/vendor-questions/CQ-1/retire", {}, priya.cookie)).status).toBe(403);
    expect(body<CustomQuestion>(await call("POST", "ws/vendor-questions/CQ-1/retire", {}, jordan.cookie))).toMatchObject({ status: "Retired", retiredBy: "Jordan Avery" });
    expect((await call("POST", "ws/vendor-questions/CQ-1/retire", {}, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/vendor-questions/CQ-1", { text: Q1 }, jordan.cookie)).status).toBe(400);
    expect(log("vendor.question.retired")[0].changes).toEqual({ status: { from: "Active", to: "Retired" } });
    expect((await questions(jordan.cookie)).questions.map((q) => [q.id, q.status])).toEqual([["CQ-1", "Retired"], ["CQ-2", "Active"]]);
    // the same text can be asked again once the first is retired
    expect((await add(jordan.cookie, Q1)).status).toBe(200);
    // turned off: the questions are kept, every change is refused, and the next questionnaire has none; the one already sent keeps its own
    await account([]);
    expect(await questions(jordan.cookie)).toMatchObject({ on: false }); expect((await questions(jordan.cookie)).questions).toHaveLength(3);
    for (const r of [await add(jordan.cookie, "Do you scan your code for known vulnerabilities?"), await call("POST", "ws/vendor-questions/CQ-2", { text: Q2 }, jordan.cookie), await call("POST", "ws/vendor-questions/CQ-2/retire", {}, jordan.cookie)])
      expect(body<{ error: string }>(r)).toEqual({ error: ADDON_OFF });
    const other = await addVendor(jordan.cookie, "Example Mail Ltd");
    expect((await call("POST", `ws/vendors/${other}/questionnaire`, { contactId: vee.id }, jordan.cookie)).status).toBe(200);
    const all = await vq(jordan.cookie);
    expect(all.find((q) => q.vendorId === other)!.questions).toHaveLength(12); expect(all.find((q) => q.vendorId === other)!.custom).toBeUndefined();
    expect(all.find((q) => q.id === first.id)!.questions).toHaveLength(14);
    expect(log("vendor.questionnaire.sent")[1].target).toMatch(/Short assessment \(12 questions\), Low tier$/);
    // the vendor's contact answers all 14 in the workspace
    const mine = body<{ assigned: { id: string; questions: unknown[] }[] }>(await call("GET", "ws/data/questionnaires", {}, vee.cookie)).assigned.find((q) => q.id === first.id)!;
    expect(mine.questions).toHaveLength(14);
    expect((await call("POST", `ws/vendor-questionnaires/${first.id}/submit`, { answers: Array.from({ length: 14 }, (_, i) => `Answer ${i + 1}`) }, vee.cookie)).status).toBe(200);
  });
  it("keeps at most 50 active questions; a retired one frees a place", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); await account();
    for (let i = 1; i <= MAX_ACTIVE; i++) expect((await add(jordan.cookie, `Company question number ${i} for every vendor?`)).status).toBe(200);
    expect(body<{ error: string }>(await add(jordan.cookie, "One question more than the limit allows?"))).toEqual({ error: TOO_MANY });
    expect((await call("POST", "ws/vendor-questions/CQ-7/retire", {}, jordan.cookie)).status).toBe(200);
    expect(body<CustomQuestion>(await add(jordan.cookie, "One question more than the limit allows?")).id).toBe(`CQ-${MAX_ACTIVE + 1}`);
  });
  it("go through the vendor portal: the contact sees them after the tier's set, and attaches evidence where a company question asks for it", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); await account();
    await add(jordan.cookie, Q1, "The current subprocessor register"); await add(jordan.cookie, Q2);
    const v = await addVendor(jordan.cookie, "Example Vendor Ltd", "Medium");
    expect(body<{ emailed: boolean }>(await call("POST", `ws/vendors/${v}/questionnaire/email`, { email: "contact@vendor.example" }, jordan.cookie)).emailed).toBe(true);
    const q = (await vq(jordan.cookie)).find((x) => x.vendorId === v)!;
    expect(q.portal!.questions.slice(12)).toEqual([
      { domain: CUSTOM_DOMAIN, id: "CQ-1", text: Q1, critical: true, evidence: "The current subprocessor register" },
      { domain: CUSTOM_DOMAIN, id: "CQ-2", text: Q2, critical: false, evidence: "" },
    ]);
    expect(log("vendor.questionnaire.sent")[0].target).toMatch(/through the vendor portal .*: Short assessment \(12 questions\) and 2 company questions, Medium tier$/);
    // the contact signs in: the link, a code to the address, an authenticator app
    const token = /#t=([A-Za-z0-9_-]+)/.exec(sent.at(-1)!.text)![1];
    await call("POST", "vendor-portal/verify-email", { token, email: "contact@vendor.example" });
    const otp = /code for .* is (\d{6})/.exec(sent.at(-1)!.text)![1];
    const signed = await call("POST", "vendor-portal/verify-code", { token, email: "contact@vendor.example", code: otp });
    const vc0 = { [VCOOKIE]: signed.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] };
    const en = body<{ secret: string }>(await call("POST", "vendor-portal/mfa/enroll", {}, vc0));
    const cf = await call("POST", "vendor-portal/mfa/confirm", { code: await totpAt(en.secret, clock) }, vc0);
    const vc = { [VCOOKIE]: cf.cookies![0].match(new RegExp(`${VCOOKIE}=([^;]*)`))![1] };
    const seen = body<{ questions: { id: string }[] }>(await call("GET", "vendor-portal/questionnaire", {}, vc));
    expect(seen.questions.map((x) => x.id).slice(12)).toEqual(["CQ-1", "CQ-2"]);
    // "No" everywhere but the company's evidence question: "Yes" there needs its file before submitting
    const items = Object.fromEntries(seen.questions.map((x) => [x.id, { answer: x.id === "CQ-1" ? "Y" : "N", comment: `Answer for ${x.id}` }]));
    expect((await call("POST", "vendor-portal/draft", { items }, vc)).status).toBe(200);
    expect(body<{ error: string }>(await call("POST", "vendor-portal/submit", {}, vc)).error).toBe('1 "Yes" answer on required items still needs evidence attached.');
    expect((await call("POST", "vendor-portal/files/CQ-9", { name: "register.pdf" }, vc, new TextEncoder().encode("%PDF-1.7\n1 0 obj<<>>endobj\n"))).status).toBe(409); // not one of its questions
    expect((await call("POST", "vendor-portal/files/CQ-1", { name: "register.pdf" }, vc, new TextEncoder().encode("%PDF-1.7\n1 0 obj<<>>endobj\n"))).status).toBe(200);
    expect((await call("POST", "vendor-portal/submit", {}, vc)).status).toBe(200);
    expect((await vq(jordan.cookie)).find((x) => x.vendorId === v)!.questions).toHaveLength(14);
  });
});

/* The demonstration build applies the same rules to this tab's state (services/vendorQuestions.ts): the demonstration company has the add-on
   on; Jordan Avery (admin) changes the questions, every other persona is refused; turned off, every change is refused and nothing is added. */
describe("demonstration (services/vendorQuestions.ts)", () => {
  const as = (role: string) => appStore.set({ role });
  const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
  beforeEach(() => { resetDemoVendorQuestions(); as("admin"); });
  afterEach(() => { resetDemoVendorQuestions(); as("admin"); });
  it("a company admin adds, edits and retires questions, recorded; other roles and the add-on turned off are refused", async () => {
    expect(await getVendorQuestions()).toMatchObject({ on: true, questions: [], limits: { min: 10, max: 500, evidenceMax: 200, active: MAX_ACTIVE } });
    as("owner"); await expect(addVendorQuestion(Q1)).rejects.toThrow(ADMIN_ONLY); await expect(getVendorQuestions()).rejects.toThrow(ADMIN_ONLY);
    as("admin");
    await expect(addVendorQuestion("Too short")).rejects.toThrow(/at least 10 characters/);
    const before = logged("vendor.question.added").length;
    expect(await addVendorQuestion(Q1, "The current subprocessor register")).toMatchObject({ id: "CQ-1", status: "Active", addedBy: "Jordan Avery" });
    await expect(addVendorQuestion(` ${Q1.toLowerCase()} `)).rejects.toThrow(DUPLICATE);
    expect(await addVendorQuestion(Q2)).toMatchObject({ id: "CQ-2", evidence: "" });
    expect(logged("vendor.question.added")).toHaveLength(before + 2);
    await expect(editVendorQuestion("CQ-2", Q2)).rejects.toThrow(/Nothing changed/);
    await expect(editVendorQuestion("CQ-2", Q1)).rejects.toThrow(DUPLICATE);
    expect(await editVendorQuestion("CQ-2", Q2, "The last restore test report")).toMatchObject({ evidence: "The last restore test report", changedBy: "Jordan Avery" });
    expect(logged("vendor.question.changed").at(-1)!.target).toMatch(/^CQ-2: ".*" → ".*" \(evidence when Yes: The last restore test report\) by Jordan Avery$/);
    // the demonstration's questionnaire adds the active ones after the tier's set
    expect(await createVendor({ name: "Demo Questions Ltd", cat: "Cloud", tier: "Low", score: "70", data: false })).toMatchObject({ ok: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = DATA.vendors.find((x: any) => x.name === "Demo Questions Ltd") as any;
    await sendQuestionnaire(v.id);
    expect(v.questionnaires.at(-1).questions.slice(12).map((q: { id: string; domain: string }) => [q.id, q.domain])).toEqual([["CQ-1", CUSTOM_DOMAIN], ["CQ-2", CUSTOM_DOMAIN]]);
    expect(logged("vendor.questionnaire.sent").at(-1)!.target).toMatch(/and 2 company questions, Low tier$/);
    expect(await retireVendorQuestion("CQ-1")).toMatchObject({ status: "Retired", retiredBy: "Jordan Avery" });
    await expect(retireVendorQuestion("CQ-1")).rejects.toThrow(/already retired/);
    await expect(editVendorQuestion("CQ-1", Q1)).rejects.toThrow(/retired question cannot be edited/);
    await expect(editVendorQuestion("CQ-9", Q1)).rejects.toThrow(/not found/);
    // off: kept, refused, and not added; the questionnaire already sent keeps its own
    setDemoAddOn(false);
    expect((await getVendorQuestions()).questions).toHaveLength(2);
    await expect(addVendorQuestion("Do you scan your code for known vulnerabilities?")).rejects.toThrow(ADDON_OFF);
    await expect(retireVendorQuestion("CQ-2")).rejects.toThrow(ADDON_OFF);
    await sendQuestionnaire(v.id);
    expect(v.questionnaires.at(-1).questions).toHaveLength(12); expect(v.questionnaires.at(-2).questions).toHaveLength(14);
  });
});
