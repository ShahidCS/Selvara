import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PW, body, world, type Who, type World } from "./identityHarness";
import { LOG_WITHHELD, PACKAGE_WITHHELD, logEntryForAuditor } from "@/lib/engagementWork";
import { REASON_WITHHELD } from "@/lib/suspension";
import { appStore } from "@/lib/store";
import { DATA } from "@/lib/data";
import { WS_AUDIT, wsLog } from "@/lib/audit";
import { approvals } from "@/lib/approvals";
import { decideException, requestException } from "@/features/controls/services/controls";
import { readSharedLog, setLogShare } from "@/services/audits";

/* What an external auditor reads of a control exception in the audit log shared with them and in the evidence package made for one: the outcome,
   never who decided it or why (owner decision of 2026-12-30; SOD_MATRIX section 33). Company Admins and an Internal Auditor read the entries as
   they were written. Synthetic people and companies only. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const NAME = "Taylor Reed", WHY = "It does not show the period under review; reason: the patch by Taylor Reed is late";
const entry = (action: string, target: string, actor = NAME) => ({ seq: 7, at: "2026-12-01 10:00", actor, action, target, cat: "Control", hash: "h7", prev: "h6" });
const ID = "3f0c2a4e-8a51-4c1b-9a55-0a4f2d1c7b10";

describe("an entry of a control exception, by every action of its life", () => {
  it("what was asked, withdrawn or ran out is read as it was written", () => {
    for (const x of [entry("control.exception.requested", "GOV-1 EX-1 until 2027-01-31 by Casey Morgan", "Casey Morgan"), entry("approval.control.exception.requested", `Exception for GOV-1 Security policy (${ID})`, "Casey Morgan"),
      entry("control.exception.withdrawn", "GOV-1 EX-1 by Casey Morgan", "Casey Morgan"), entry("approval.control.exception.withdrawn", `Exception for GOV-1 Security policy (${ID})`, "Casey Morgan"),
      entry("control.exception.expired", "GOV-1 EX-1 expired 2027-01-31", "System"), entry("approval.control.exception.expired", `Exception for GOV-1 Security policy (${ID})`, "System")]) expect(logEntryForAuditor(x)).toEqual(x);
  });
  it.each([
    ["control.exception.approved", `GOV-1 EX-1 by ${NAME} (requester Casey Morgan), expires 2027-01-31`, "GOV-1 EX-1 (requester Casey Morgan), expires 2027-01-31"],
    ["control.exception.rejected", `GOV-1 EX-1 by ${NAME} (requester Casey Morgan), expires 2027-01-31`, "GOV-1 EX-1 (requester Casey Morgan), expires 2027-01-31"],
    ["control.exception.waived", `GOV-1 EX-1 by ${NAME}; reason: ${WHY}`, `GOV-1 EX-1; ${REASON_WITHHELD}`],
    ["control.exception.approved", `GOV-1 EX-1: approved by ${NAME}, reason: ${WHY}`, `GOV-1 EX-1; ${REASON_WITHHELD}`], // older entries hold the name and the reason in other words
    ["control.exception.approved", `GOV-1 EX-1 by ${NAME}`, "GOV-1 EX-1"],
    ["approval.control.exception.approved", `Exception for GOV-1 Reviews by managers (${ID}); reason: ${WHY}`, `Exception for GOV-1 Reviews by managers (${ID}); ${REASON_WITHHELD}`],
    ["approval.control.exception.rejected", `Exception for GOV-1 Security policy (${ID}); reason: ${WHY}`, `Exception for GOV-1 Security policy (${ID}); ${REASON_WITHHELD}`],
    ["approval.control.exception.rejected", `Exception for GOV-1 Security policy (${ID}): ${WHY}`, `Exception for GOV-1 Security policy (${ID}); ${REASON_WITHHELD}`],
    ["approval.control.exception.approval.recorded", `Exception for GOV-1 Security policy (${ID}); reason: ${WHY}`, `Exception for GOV-1 Security policy (${ID}); ${REASON_WITHHELD}`],
    ["approval.control.exception.reason", `Exception for GOV-1 Security policy (AP-101); reason: ${WHY}`, `Exception for GOV-1 Security policy (AP-101); ${REASON_WITHHELD}`],
    ["approval.control.exception.on_behalf", `Exception for GOV-1 Security policy (AP-101): approved by ${NAME} on behalf of Owen Hart (delegation)`, "Exception for GOV-1 Security policy (AP-101)"],
    ["control.exception.applied", `Exception for GOV-1 Security policy (${ID})`, `Exception for GOV-1 Security policy (${ID})`],
    ["approval.control.exception.approved", `Exception for GOV-1 approved by ${NAME}; reason: ${WHY}`, `Exception for GOV-1; ${REASON_WITHHELD}`],
  ])("%s: %s", (action, target, seen) => {
    const x = { ...entry(action, target), onBehalfOf: "u-owen", changes: { decidedBy: [null, NAME] } }; const out = logEntryForAuditor(x);
    expect(out).toMatchObject({ seq: 7, action, target: seen, actor: "The company", hash: "h7", prev: "h6", onBehalfOf: null, changes: null }); expect(JSON.stringify(out)).not.toMatch(/Taylor|period under review|Owen Hart|u-owen/);
  });
  it("a restored control keeps when it was archived, without who approved it", () => {
    expect(logEntryForAuditor(entry("control.restored", `GOV-1 approved by ${NAME}; requested by Casey Morgan; archived 2026-11-01 by Jordan Avery: Replaced`))).toMatchObject({ actor: "The company", target: "GOV-1 approved; requested by Casey Morgan; archived 2026-11-01 by Jordan Avery: Replaced" });
    expect(logEntryForAuditor(entry("approval.control.restore.approved", `Restore control GOV-1 Security policy (${ID}); reason: ${WHY}`))).toMatchObject({ actor: "The company", target: `Restore control GOV-1 Security policy (${ID}); ${REASON_WITHHELD}` });
  });
  it("an attempt to approve one that frozen populations refused does not say who tried", () => {
    const x = entry("audit.populations.change_refused", `control GOV-1: exception approval by ${NAME} refused; populations frozen for AUD-1 ISO 27001 by the board`);
    expect(logEntryForAuditor(x)).toMatchObject({ actor: "The company", target: "control GOV-1: exception approval refused; populations frozen for AUD-1 ISO 27001 by the board" });
    const other = entry("audit.populations.change_refused", `control GOV-1: status change by ${NAME} refused; populations frozen for AUD-1 ISO 27001`); expect(logEntryForAuditor(other)).toBe(other);
  });
  it("the status a control takes from its tests does not say whose action it followed, which can be the approval of a restore", () => {
    expect(logEntryForAuditor(entry("control.status.followed-tests", "GOV-1: Pass → Fail (automated tests)"))).toMatchObject({ actor: "The company", target: "GOV-1: Pass → Fail (automated tests)", hash: "h7" });
    expect(PACKAGE_WITHHELD).toMatch(/whose action a control's status followed/); expect(LOG_WITHHELD).toMatch(/whose action a control's status followed/);
  });
  it("a request's id inside a reason or beside a name gives neither away", () => {
    for (const t of [`GOV-1 EX-1 by ${NAME}; reason: ${WHY}, see (AP-101)`, `GOV-1 EX-1 approved by ${NAME} (AP-101)`]) expect(JSON.stringify(logEntryForAuditor(entry("control.exception.approved", t)))).not.toMatch(/Taylor|period under review/);
    expect(JSON.stringify(logEntryForAuditor(entry("approval.control.exception.approved", `Exception for GOV-1; reason: ${WHY}, see (AP-101)`)))).not.toMatch(/Taylor|period under review/);
  });
  it("other entries are read as they were written", () => {
    for (const x of [entry("control.status.changed", "GOV-1: Fail → Pass by Taylor Reed: tested"), entry("vendor.waiver.approved", "V-1 by Taylor Reed"), entry("policy.emergency.approved", "POL-1 v2 by Taylor Reed")]) expect(logEntryForAuditor(x)).toBe(x);
  });
});

describe("the shared audit log and the evidence package, on the server", () => {
  let x: World; let jordan: Who; let casey: Who; let owen: Who; let taylor: Who; let ina: Who; let mo: Who;
  const ok = (r: { status: number; body?: unknown }) => { expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r; };
  const post = (who: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", `ws/${path}`, b, who.cookie); const get = (who: Who, path: string) => x.call("GET", `ws/${path}`, {}, who.cookie);
  const day = (n: number) => new Date(x.w.clock + n * 86400_000).toISOString().slice(0, 10);
  type E = { seq: number; actor: string; action: string; target: string; hash: string; prev: string };
  beforeEach(async () => {
    x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]);
    jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); owen = await m("owen", "Owen Hart", "owner"); taylor = await m("taylor", NAME, "owner"); ina = await m("ina", "Ina Berg", "employee");
    x.dir.memberships.find((y) => y.userId === ina.id)!.duties = ["internal_auditor"];
    await post(jordan, "controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }); mo = await x.member("morgan@auditfirm.example", "Morgan Blake", [x.NORTH, "auditor"]);
    const list = async () => body<{ controls: { id: string; exceptions: { id: string }[] }[] }>(ok(await get(jordan, "data/controls"))).controls.find((c) => c.id === "GOV-1")!.exceptions;
    for (const decision of ["reject", "approve"]) {
      ok(await post(casey, "controls/GOV-1/exceptions", { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day(30) }));
      ok(await post(taylor, `controls/GOV-1/exceptions/${(await list()).at(-1)!.id}`, { decision, reason: "Read with the period under review" }));
    }
  });
  const about = (es: E[]) => es.filter((e) => /control\.exception/.test(e.action));
  const LEAK = /Taylor Reed|period under review/;
  it("the auditor of the engagement reads the outcome, and the entries keep their numbers and hashes", async () => {
    const { id: aud } = body<{ id: string }>(ok(await post(jordan, "audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" })));
    ok(await post(jordan, `audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) })); ok(await post(jordan, `audits/${aud}/log-share`, { from: day(-1), to: day(0) }));
    const seen = about(body<{ entries: E[] }>(ok(await get(mo, `audits/${aud}/log`))).entries); expect(JSON.stringify(seen)).not.toMatch(LEAK);
    expect(seen.map((e) => e.action)).toEqual(expect.arrayContaining(["control.exception.approved", "control.exception.rejected", "approval.control.exception.approved", "approval.control.exception.rejected", "control.exception.requested"]));
    const full = about(body<{ entries: E[] }>(ok(await get(jordan, "data/auditlog"))).entries);
    expect(seen.map((e) => [e.seq, e.hash, e.prev])).toEqual(full.map((e) => [e.seq, e.hash, e.prev])); expect(JSON.stringify(full)).toMatch(/Taylor Reed/); expect(JSON.stringify(full)).toMatch(/period under review/);
    const internal = about(body<{ entries: E[] }>(ok(await get(ina, "data/auditlog"))).entries); expect(internal).toEqual(full); // an Internal Auditor reads who decided it and why
  });
  it("the evidence package holds the outcome and says what it leaves out; the company's own export holds it all", async () => {
    const step = async () => body<{ token: string }>(ok(await x.call("POST", "me/step-up", { purpose: "export:auditlog", method: "totp", password: PW, code: await x.code(jordan.email) }, jordan.cookie))).token;
    const p = JSON.parse(body<{ content: string }>(ok(await post(jordan, "auditlog/packages", { stepUp: await step() }))).content) as { entries: E[]; note: string; manifest: { firstBad: number | null } };
    expect(about(p.entries).length).toBeGreaterThan(5); expect(JSON.stringify(about(p.entries))).not.toMatch(LEAK); expect(p.note).toContain(PACKAGE_WITHHELD); expect(PACKAGE_WITHHELD).toMatch(/who decided .*exception.* and why/); expect(p.manifest.firstBad).toBeNull();
    for (let i = 1; i < p.entries.length; i++) expect(p.entries[i].prev).toBe(p.entries[i - 1].hash); // the links hold over the withheld entries
    expect(body<{ content: string }>(ok(await post(jordan, "auditlog/exports", { format: "csv", stepUp: await step() }))).content).toMatch(LEAK);
  });
});

describe("the shared audit log, in the demonstration", () => {
  const saved = JSON.stringify([DATA.controls, DATA.audits]); const n = WS_AUDIT.length;
  afterEach(() => { [DATA.controls, DATA.audits] = JSON.parse(saved); WS_AUDIT.length = n; approvals.set({ list: [] }); appStore.set({ role: "admin" }); });
  it("the engagement's auditor reads the outcome", async () => {
    appStore.set({ role: "admin" }); const c: any = DATA.controls[0]; const day = (k: number) => new Date(Date.now() + k * 86400_000).toISOString().slice(0, 10);
    await requestException(c.id, { reason: "Vendor patch not yet released", compensating: "A firewall rule blocks the path for now", expires: day(30) }); appStore.set({ role: "admin2" }); await decideException(c.id, c.exceptions.at(-1).id, "reject", "Read with the period under review");
    wsLog("approval.control.exception.on_behalf", "Exception for GOV-1 (AP-900): approved by Casey Morgan on behalf of Owen Hart (delegation)", "Approval");
    const a: any = DATA.audits.find((y) => y.id === "AUD-01")!; a.auditorAccess = "granted"; await setLogShare("AUD-01", { from: day(-2), to: day(0) });
    appStore.set({ role: "auditor" }); const seen = (await readSharedLog("AUD-01")).entries.filter((e) => /control\.exception/.test(e.action));
    expect(seen.length).toBeGreaterThan(3); expect(JSON.stringify(seen)).not.toMatch(/Casey Morgan|Owen Hart|period under review/);
    for (const e of seen) expect(e.hash).toBe(WS_AUDIT.find((w) => w.seq === e.seq)!.hash);
  });
});
