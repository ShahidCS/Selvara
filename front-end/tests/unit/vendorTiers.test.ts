import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Mailer, MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import {
  CADENCE_DEFAULTS, CRITICAL_PEOPLE, FULL_QUESTIONS, SHORT_QUESTIONS, VENDOR_TIER_LIST, VENDOR_TIER_WEIGHT, approvalsNeeded, awaitingText, cadenceInput, criticalPeopleInput,
  monthsFor, peopleText, presetFor, presetQuestions, tierWeight,
} from "@/lib/vendorPolicy";

/* The vendor rules the owner decided on 2026-12-06, through `handle`, as /api runs it, against the in-memory stand-ins:
   - item 12: four tiers (Critical, High, Medium, Low) with the 6.G3 weights 4, 3, 2, 1, and a reassessment cadence by tier (default 6, 12, 24
     and 36 months) a Company Admin sets in Team & Rules: whole months 1 to 60, a higher tier never longer than a lower one, audited;
   - item 2: how many people a Critical vendor's onboarding takes (default 3: the initiator and two other approvers, 2 to 5). Raising applies at
     once; lowering is a request a different Company Admin approves; a request already open keeps its count;
   - the question set: Critical and High vendors answer the full assessment, Medium and Low the short one; a questionnaire keeps the questions
     it was sent with, so a tier change only affects the next one.
   Synthetic people, companies and addresses only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>(); const sent: MailMessage[] = [];
const MAIL: Mailer = { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } };
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); sent.length = 0;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: MAIL, pstore: new MemoryPlatStore(store) } as Deps;
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> =>
  handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const taylor = await member("taylor@acme.example", "owner", "Taylor Reed");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, taylor, priya };
}
type Settings = { cadence: Record<string, number>; criticalPeople: number; defaults: { cadence: Record<string, number>; criticalPeople: number }; limits: unknown; tiers: string[]; requests: { id: string; status: string; requestedBy: string; payload: { from: number; to: number } }[] };
const settings = async (cookie: string) => body<Settings>(await call("GET", "ws/vendor-settings", {}, cookie));
const setCadence = (cookie: string, cadence: Record<string, unknown>) => call("POST", "ws/vendor-settings/cadence", { cadence }, cookie);
const setPeople = (cookie: string, people: unknown, reason = "") => call("POST", "ws/vendor-settings/critical-approvers", { people, reason }, cookie);
const four = (cookie: string, id: string, decision: string, reason = "Checked the request") => call("POST", `ws/four-eyes/${id}/${decision}`, { reason }, cookie);
type V = { id: string; name: string; tier: string; nextReview: string; gate: string };
type VQ = { id: string; vendorId: string; status: string; preset: string; tier: string; questions: { q: string; required: boolean }[]; portal?: { questions: { id: string }[]; preset: string } };
const vdata = async (cookie: string) => body<{ vendors: V[]; questionnaires: VQ[]; approvals: { id: string; kind: string; needs: number; status: string }[]; settings: { cadence: Record<string, number>; criticalPeople: number } }>(await call("GET", "ws/data/vendors", {}, cookie));
const addVendor = async (cookie: string, name: string, tier: string) => { const r = await call("POST", "ws/vendors", { name, cat: "Cloud", tier, data: false }, cookie); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return body<{ id: string }>(r).id; };

// the test clock is 15 Jan 2027, so a review 6 months on is 2027-07-15
describe("tiers and weights (lib/vendorPolicy.ts)", () => {
  it("has four tiers in order with the 6.G3 weights; an unknown tier counts as the highest", () => {
    expect([...VENDOR_TIER_LIST]).toEqual(["Critical", "High", "Medium", "Low"]);
    expect(VENDOR_TIER_WEIGHT).toEqual({ Critical: 4, High: 3, Medium: 2, Low: 1 });
    expect(VENDOR_TIER_LIST.map(tierWeight)).toEqual([4, 3, 2, 1]);
    expect(tierWeight("Severe")).toBe(4); // deny by default: never weighed lower than it may be
  });
  it("the server takes High as a tier, its review date follows the High cadence, and refuses a tier change to an unknown one", async () => {
    const { jordan, casey } = await team();
    const id = await addVendor(jordan.cookie, "Example Analytics Ltd", "High");
    const v = (await vdata(jordan.cookie)).vendors.find((x) => x.id === id)!;
    expect(v).toMatchObject({ tier: "High", nextReview: "2028-01-15" });
    expect((await call("POST", `ws/vendors/${id}/tier`, { tier: "Severe" }, casey.cookie)).status).toBe(400);
  });
});

describe("reassessment cadence by tier", () => {
  it("checks the input: whole months 1 to 60, every tier, a higher tier never longer than a lower one", () => {
    expect(cadenceInput({ Critical: 6, High: 12, Medium: 24, Low: 36 })).toEqual({ cadence: { Critical: 6, High: 12, Medium: 24, Low: 36 } });
    expect(cadenceInput({ Critical: "3", High: "6", Medium: "6", Low: "60" })).toEqual({ cadence: { Critical: 3, High: 6, Medium: 6, Low: 60 } });
    for (const bad of [{ Critical: 0, High: 12, Medium: 24, Low: 36 }, { Critical: 6, High: 12, Medium: 24, Low: 61 }, { Critical: 1.5, High: 12, Medium: 24, Low: 36 },
      { Critical: 6, High: 12, Medium: 24 }, { Critical: 13, High: 12, Medium: 24, Low: 36 }, { Critical: 6, High: 12, Medium: 40, Low: 36 }, null, "6,12,24,36"]) {
      expect("error" in cadenceInput(bad), JSON.stringify(bad)).toBe(true);
    }
    expect(monthsFor(CADENCE_DEFAULTS, "Low")).toBe(36);
    expect(monthsFor(CADENCE_DEFAULTS, "Unknown")).toBe(6); // the shortest: deny by default
  });

  it("defaults to 6, 12, 24 and 36 months; only a company admin changes it, at once and audited; new review dates use the company's values", async () => {
    const { jordan, casey, owen, priya } = await team();
    const s = await settings(jordan.cookie);
    expect(s).toMatchObject({ cadence: { Critical: 6, High: 12, Medium: 24, Low: 36 }, criticalPeople: 3, defaults: { cadence: { Critical: 6, High: 12, Medium: 24, Low: 36 }, criticalPeople: 3 }, tiers: ["Critical", "High", "Medium", "Low"], requests: [] });
    expect((await call("GET", "ws/vendor-settings", {}, owen.cookie)).status).toBe(403); // an owner reads the vendors data, not the settings page
    // the default dates
    const ids: string[] = [];
    for (const [n, t] of [["Example Core Ltd", "Critical"], ["Example Mail Ltd", "Medium"], ["Example Print Ltd", "Low"]]) ids.push(await addVendor(jordan.cookie, n, t));
    expect((await vdata(jordan.cookie)).vendors.map((v) => v.nextReview)).toEqual(["2027-07-15", "2029-01-15", "2030-01-15"]);
    // refusals: not a company admin, out of range, a higher tier longer than a lower one, nothing changed
    expect((await setCadence(owen.cookie, { Critical: 3, High: 12, Medium: 24, Low: 36 })).status).toBe(403);
    expect((await setCadence(priya.cookie, { Critical: 3, High: 12, Medium: 24, Low: 36 })).status).toBe(403);
    expect((await setCadence(jordan.cookie, { Critical: 0, High: 12, Medium: 24, Low: 36 })).status).toBe(400);
    expect((await setCadence(jordan.cookie, { Critical: 6, High: 12, Medium: 24, Low: 61 })).status).toBe(400);
    expect((await setCadence(jordan.cookie, { Critical: 18, High: 12, Medium: 24, Low: 36 })).status).toBe(400);
    expect((await setCadence(jordan.cookie, { Critical: 6, High: 12, Medium: 24, Low: 36 })).body).toEqual({ error: "Nothing changed." });
    expect(log("vendor.settings.cadence.changed")).toEqual([]);
    // a change applies at once (no second person: it is not in the owner's list of changes that need one) and is audited per tier
    expect((await setCadence(casey.cookie, { Critical: 3, High: 12, Medium: 18, Low: 36 })).body).toEqual({ cadence: { Critical: 3, High: 12, Medium: 18, Low: 36 } });
    const e = log("vendor.settings.cadence.changed").at(-1)!;
    expect(e.target).toMatch(/Critical 6 → 3 months, Medium 24 → 18 months by Casey Morgan/);
    expect(JSON.stringify(e)).toContain("cadence[Critical]");
    expect((await settings(jordan.cookie)).cadence).toEqual({ Critical: 3, High: 12, Medium: 18, Low: 36 });
    expect((await vdata(owen.cookie)).settings).toEqual({ cadence: { Critical: 3, High: 12, Medium: 18, Low: 36 }, criticalPeople: 3 });
    // the dates already set stay; a vendor added or reassessed from now on uses the company's values
    expect((await vdata(jordan.cookie)).vendors.map((v) => v.nextReview)).toEqual(["2027-07-15", "2029-01-15", "2030-01-15"]);
    await addVendor(jordan.cookie, "Example Vault Ltd", "Critical");
    expect((await vdata(jordan.cookie)).vendors.find((v) => v.name === "Example Vault Ltd")!.nextReview).toBe("2027-04-15");
    await call("POST", `ws/vendors/${ids[1]}/reassessments`, { score: "75", outcome: "Approved" }, casey.cookie);
    expect((await vdata(jordan.cookie)).vendors.find((v) => v.id === ids[1])!.nextReview).toBe("2028-07-15");
  });
});

describe("how many people a Critical vendor's onboarding takes", () => {
  it("checks the count: 2 to 5, whole people; the initiator is one of them", () => {
    expect(CRITICAL_PEOPLE).toEqual({ default: 3, min: 2, max: 5 });
    for (const bad of [1, 6, 2.5, "x", null]) expect("error" in criticalPeopleInput(bad), String(bad)).toBe(true);
    expect(criticalPeopleInput("4")).toEqual({ people: 4 });
    expect([2, 3, 4, 5].map(approvalsNeeded)).toEqual([1, 2, 3, 4]);
    expect(peopleText(3)).toBe("the initiator and two other approvers");
    expect(peopleText(2)).toBe("the initiator and one other approver");
    expect(awaitingText({ needs: 2, approvals: [{ by: "Owen Hart" }] })).toBe("Awaiting approval (Critical tier: 1 of 2 approvals).");
  });

  it("raising applies at once and is audited; a Critical request then needs one more approver", async () => {
    const { jordan, casey, owen, taylor, priya } = await team();
    const zoe = await member("zoe@acme.example", "owner", "Zoe Quinn");
    expect((await setPeople(owen.cookie, 4)).status).toBe(403); // a company admin only
    expect((await setPeople(jordan.cookie, 6)).status).toBe(400);
    expect((await setPeople(jordan.cookie, 3)).body).toEqual({ error: "Nothing changed." });
    expect((await setPeople(jordan.cookie, 4)).body).toEqual({ criticalPeople: 4, pending: null });
    expect(log("vendor.settings.critical_approvers.raised").at(-1)!.target).toMatch(/3 → 4 people \(the initiator and three other approvers\) by Jordan Avery/);
    await call("POST", "ws/vendor-requests", { name: "Example Ledger Ltd", reason: "Payments ledger", crit: "Critical" }, priya.cookie);
    const req = body<{ requests: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.cookie)).requests[0];
    expect((await call("POST", `ws/vendor-requests/${req.id}/approve`, {}, jordan.cookie)).body).toMatchObject({ pending: true, people: 4 });
    const ap = (await vdata(jordan.cookie)).approvals.find((a) => a.kind === "vendor.request.critical")!;
    expect(ap.needs).toBe(3);
    expect((await four(casey.cookie, ap.id, "approve")).body).toEqual({ status: "Pending", votes: 1, needs: 3 });
    expect((await four(owen.cookie, ap.id, "approve")).body).toEqual({ status: "Pending", votes: 2, needs: 3 });
    expect((await four(taylor.cookie, ap.id, "approve")).body).toEqual({ status: "Approved" });
    expect(log("vendor.request.approved").at(-1)!.target).toMatch(/Critical, 4 people: approved by Jordan Avery, Casey Morgan, Owen Hart, Taylor Reed/);
    expect((await four(zoe.cookie, ap.id, "approve")).status).toBe(403); // applied once
  });

  it("lowering is a request a different company admin approves, with a reason; never the requester; the minimum is 2", async () => {
    const { jordan, owen } = await team();
    expect((await setPeople(jordan.cookie, 1, "We are a small team")).status).toBe(400); // the minimum is 2
    expect((await setPeople(jordan.cookie, 2)).status).toBe(400); // a reason is needed
    expect((await setPeople(jordan.cookie, 2, "short")).status).toBe(400);
    const r = await setPeople(jordan.cookie, 2, "We are a small team and two people are enough");
    expect(r.status).toBe(202); const { pending } = body<{ criticalPeople: number; pending: string }>(r);
    expect(body<{ criticalPeople: number }>(r).criticalPeople).toBe(3); // unchanged until approved
    expect(log("vendor.settings.critical_approvers.lowering_requested")).toHaveLength(1);
    expect((await setPeople(jordan.cookie, 2, "Asking a second time for the same change")).body).toEqual({ error: "A request to lower the number of people is already waiting." });
    expect((await settings(jordan.cookie)).requests.map((x) => [x.id, x.status, x.payload.from, x.payload.to])).toEqual([[pending, "Pending", 3, 2]]);
    expect((await four(jordan.cookie, pending, "approve")).status).toBe(403); // never the requester
    expect((await four(owen.cookie, pending, "approve")).status).toBe(403); // a company admin decides, not an owner
    expect((await settings(jordan.cookie)).criticalPeople).toBe(3);
  });

  it("refuses a lowering when no other company admin could approve it", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); await member("owen@acme.example", "owner", "Owen Hart");
    expect((await setPeople(jordan.cookie, 2, "We are a small team and two people are enough")).body).toEqual({ error: "No other company admin can approve this. Invite a second company admin first." });
    expect((await setPeople(jordan.cookie, 4)).status).toBe(200); // raising needs nobody else
  });

  it("a second company admin approves the lowering; an open request keeps its count; a new one counts the initiator as the first approver", async () => {
    const { jordan, casey, owen, taylor, priya } = await team();
    // a Critical request opened at the default count: the initiator and two others
    await call("POST", "ws/vendor-requests", { name: "Example Ledger Ltd", reason: "Payments ledger", crit: "Critical" }, priya.cookie);
    const first = body<{ requests: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.cookie)).requests[0];
    await call("POST", `ws/vendor-requests/${first.id}/approve`, {}, owen.cookie);
    const open = (await vdata(jordan.cookie)).approvals.find((a) => a.kind === "vendor.request.critical")!;
    // lowered to 2 through a second company admin
    const { pending } = body<{ pending: string }>(await setPeople(jordan.cookie, 2, "We are a small team and two people are enough"));
    expect((await four(casey.cookie, pending, "approve", "Agreed at the risk committee")).body).toEqual({ status: "Approved" });
    expect((await settings(jordan.cookie)).criticalPeople).toBe(2);
    expect(log("vendor.settings.critical_approvers.lowered").at(-1)!.target).toMatch(/3 → 2 people \(the initiator and one other approver\); requested by Jordan Avery, approved by Casey Morgan/);
    // the open request still needs two approvals
    expect((await four(taylor.cookie, open.id, "approve")).body).toEqual({ status: "Pending", votes: 1, needs: 2 });
    expect((await four(jordan.cookie, open.id, "approve")).body).toEqual({ status: "Approved" });
    expect(log("vendor.request.approved").at(-1)!.target).toMatch(/3 people: approved by Owen Hart, Taylor Reed, Jordan Avery/);
    // a new one: the initiator counts as the first approver, one other finishes it
    await call("POST", "ws/vendor-requests", { name: "Example Clearing Ltd", reason: "Card clearing", crit: "Critical" }, priya.cookie);
    const second = body<{ requests: { id: string }[] }>(await call("GET", "ws/data/vendors", {}, jordan.cookie)).requests[0];
    expect((await call("POST", `ws/vendor-requests/${second.id}/approve`, {}, owen.cookie)).body).toMatchObject({ pending: true, people: 2 });
    const next = (await vdata(jordan.cookie)).approvals.find((a) => a.kind === "vendor.request.critical" && a.status === "Pending")!;
    expect((await four(owen.cookie, next.id, "approve")).status).toBe(403); // the initiator does not vote twice
    expect((await four(taylor.cookie, next.id, "approve")).body).toEqual({ status: "Approved" });
    expect((await vdata(jordan.cookie)).vendors.map((v) => v.name)).toEqual(["Example Ledger Ltd", "Example Clearing Ltd"]);
  });

  it("a rejected or withdrawn lowering changes nothing and is audited; the next request can then be asked for", async () => {
    const { jordan, casey } = await team();
    const a = body<{ pending: string }>(await setPeople(jordan.cookie, 2, "We are a small team and two people are enough")).pending;
    expect((await four(casey.cookie, a, "reject", "Three people stays our standard")).body).toEqual({ status: "Rejected" });
    expect(log("vendor.settings.critical_approvers.lowering_rejected")).toHaveLength(1);
    expect((await settings(jordan.cookie)).criticalPeople).toBe(3);
    const b = body<{ pending: string }>(await setPeople(casey.cookie, 2, "Asking again after the committee")).pending;
    expect((await four(jordan.cookie, b, "withdraw", "")).status).toBe(403); // only the requester withdraws
    expect((await four(casey.cookie, b, "withdraw", "")).body).toEqual({ status: "Withdrawn" });
    expect(log("vendor.settings.critical_approvers.lowering_withdrawn")).toHaveLength(1);
    expect((await settings(jordan.cookie)).criticalPeople).toBe(3);
    const c = body<{ pending: string }>(await setPeople(casey.cookie, 2, "Asking again after the committee")).pending;
    expect((await four(jordan.cookie, c, "approve", "Agreed at the risk committee")).body).toEqual({ status: "Approved" });
    expect((await settings(jordan.cookie)).criticalPeople).toBe(2);
  });
});

describe("question set presets by tier", () => {
  it("Critical and High get the full assessment, Medium and Low the short one; CAIQ and SIG are not mapped", () => {
    expect(FULL_QUESTIONS).toHaveLength(40); expect(SHORT_QUESTIONS).toHaveLength(12);
    expect(VENDOR_TIER_LIST.map(presetFor)).toEqual(["full", "full", "short", "short"]);
    expect(presetQuestions("High").map((q) => q.id)).toEqual(FULL_QUESTIONS.map((q) => q.id));
    expect(presetQuestions("Low").map((q) => q.id)).toEqual(SHORT_QUESTIONS.map((q) => q.id));
    expect(new Set(FULL_QUESTIONS.map((q) => q.domain)).size).toBe(10);
    expect(FULL_QUESTIONS.filter((q) => q.critical)).toHaveLength(9);
    expect(FULL_QUESTIONS.every((q) => q.caiq === "Not mapped" && q.sig === "Not mapped")).toBe(true);
    const copy = presetQuestions("Critical"); copy[0].text = "changed";
    expect(FULL_QUESTIONS[0].text).not.toBe("changed"); // each questionnaire gets its own copy
  });

  it("a questionnaire is sent with its tier's preset; a tier change affects the next one, not the one in progress", async () => {
    const { jordan, casey, owen } = await team();
    const vee = await member("vee@vendor.example", "vendor", "Vee Contact");
    const low = await addVendor(jordan.cookie, "Example Print Ltd", "Low");
    const crit = await addVendor(jordan.cookie, "Example Core Ltd", "Critical");
    await call("POST", `ws/vendors/${crit}/questionnaire`, { contactId: vee.id }, jordan.cookie);
    await call("POST", `ws/vendors/${low}/questionnaire`, { contactId: vee.id }, jordan.cookie);
    const qs = (await vdata(jordan.cookie)).questionnaires;
    const qc = qs.find((q) => q.vendorId === crit)!; const ql = qs.find((q) => q.vendorId === low)!;
    expect([qc.preset, qc.tier, qc.questions.length, qc.questions.every((q) => q.required)]).toEqual(["full", "Critical", 40, true]);
    expect([ql.preset, ql.tier, ql.questions.length]).toEqual(["short", "Low", 12]);
    expect(log("vendor.questionnaire.sent").map((e) => e.target).join(" | ")).toMatch(/Full assessment \(40 questions\), Critical tier.*Short assessment \(12 questions\), Low tier/);
    // Low → High while the questionnaire is open: it keeps its 12 questions
    await call("POST", `ws/vendors/${low}/tier`, { tier: "High" }, casey.cookie);
    const t = (await vdata(casey.cookie)).approvals.find((a) => a.kind === "vendor.tier")!;
    expect((await four(owen.cookie, t.id, "approve")).body).toEqual({ status: "Approved" });
    expect((await vdata(jordan.cookie)).vendors.find((v) => v.id === low)).toMatchObject({ tier: "High", nextReview: "2028-01-15" });
    const still = (await vdata(jordan.cookie)).questionnaires.find((q) => q.id === ql.id)!;
    expect([still.preset, still.tier, still.questions.length]).toEqual(["short", "Low", 12]);
    const mine = body<{ assigned: { id: string; questions: unknown[] }[] }>(await call("GET", "ws/data/questionnaires", {}, vee.cookie)).assigned.find((q) => q.id === ql.id)!;
    expect(mine.questions).toHaveLength(12);
    expect((await call("POST", `ws/vendor-questionnaires/${ql.id}/submit`, { answers: Array.from({ length: 12 }, (_, i) => `Answer ${i + 1}`) }, vee.cookie)).status).toBe(200);
    // the next one has the new tier's preset
    await call("POST", `ws/vendors/${low}/questionnaire`, { contactId: vee.id }, jordan.cookie);
    const next = (await vdata(jordan.cookie)).questionnaires.filter((q) => q.vendorId === low).find((q) => q.id !== ql.id)!;
    expect([next.preset, next.tier, next.questions.length]).toEqual(["full", "High", 40]);
  });

  it("the vendor portal answers the tier's preset: a Critical vendor's contact sees the full assessment", async () => {
    const { jordan } = await team();
    const crit = await addVendor(jordan.cookie, "Example Core Ltd", "Critical");
    const med = await addVendor(jordan.cookie, "Example Mail Ltd", "Medium");
    expect((await call("POST", `ws/vendors/${crit}/questionnaire/email`, { email: "contact@core.example" }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/vendors/${med}/questionnaire/email`, { email: "contact@printco.example" }, jordan.cookie)).status).toBe(200);
    const qs = (await vdata(jordan.cookie)).questionnaires;
    const pc = qs.find((q) => q.vendorId === crit)!; const pm = qs.find((q) => q.vendorId === med)!;
    expect([pc.preset, pc.portal!.preset, pc.portal!.questions.length, pc.questions.filter((q) => q.required).length]).toEqual(["full", "full", 40, 9]);
    expect([pm.preset, pm.portal!.preset, pm.portal!.questions.length]).toEqual(["short", "short", 12]);
    // a clarification can only reopen a question of the questionnaire's own set
    expect(pc.portal!.questions.map((q) => q.id)).toContain("G5");
    expect(pm.portal!.questions.map((q) => q.id)).not.toContain("G5");
    expect(sent.some((m) => m.to === "contact@core.example")).toBe(true);
  });
});
