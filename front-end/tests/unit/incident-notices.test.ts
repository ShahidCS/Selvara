import { describe, expect, it } from "vitest";
import { dutiesOf } from "@/lib/duties";
import type { DutyMember } from "@/lib/incidentDecision";
import { asIncident, seesIncident, type BreachOutcome, type Incident, type IncidentNotice, type Person } from "@/lib/incidents";
import { deadlineMail, incidentMailText, SAY } from "@/lib/incidentTexts";
import { DAY, HOUR as H, RULES_MAX, RULE_TEMPLATES, START_RULE, TEMPLATE_NOTE, addNoticeBlock, applyDecision, confirmRule, discardRule, discardRuleBlock, dueReminders, dueTextOf, editRule, noRuleDecider, ruleDecideBlock, ruleDeciders, hoursInText, hoursText, legacyNotice, moveDeadlines, newNotice, newRule, noChange, noticesFor, noticesOf, recordSend, remindedOf, retireRule, retireRuleBlock, returnRule,
  ruleChangeBlock, ruleConfirmBlock, ruleInputBlock, ruleLimitBlock, ruleMatch, ruleWhen, rulesOf, sendBlock, sentLate, settleEnded, settleNoData, stageDue, stampStage, submitRule, submitRuleBlock, triageReminderDue, untilText, waiveBlock, waiveNotice, withChange, type IncidentRule, type RuleContent } from "@/lib/incidentRules";

/* Incidents: notification rules, what they create, what a decision does to it, and the reminders (SOD_MATRIX section 41). Synthetic data only. */
const NOW = Date.UTC(2027, 0, 10, 12); const AWARE = NOW - 10 * H; const WHY = "Agreed in the morning call"; const BY = { id: "casey", name: "Casey Morgan" };
const P = (id: string, role: string): Person => ({ id, role }); const owner = P("owen", "owner"), analyst = P("ana", "analyst");
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: "T", status: "Triage", reportedAt: AWARE, awareAt: AWARE }), ...o });
const C: RuleContent = { name: "Tell the authority", recipient: "authority", recipientName: "Supervisory authority", hours: 72, personalData: true, minSeverity: null, source: "Our policy" };
const rule = (id: string, o: Partial<IncidentRule> = {}): IncidentRule => ({ id, ...C, status: "In force", version: 1, editors: [], ...o });
const AUTH = rule("NR-1"), SEVERE = rule("NR-2", { name: "Tell the CSIRT", hours: 24, personalData: false, minSeverity: "High" });
const o = (x: Partial<BreachOutcome> = {}): BreachOutcome => ({ breach: true, authority: false, people: false, customers: false, ...x }); const NO = o({ breach: false });
const brief = (ns: readonly IncidentNotice[]) => ns.map((n) => [n.id, n.ruleId ?? "-", n.status, n.dueAt === null ? null : (n.dueAt - AWARE) / H]);

describe("notification rules", () => {
  it("the starting rule is there until it is changed or retired", () => {
    expect(START_RULE).toMatchObject({ id: "NR-0", recipient: "customers", hours: 48, personalData: true, minSeverity: "High", status: "In force" }); expect(rulesOf([AUTH]).map((r) => r.id)).toEqual(["NR-0", "NR-1"]);
    const gone = retireRule(rulesOf([])[0], BY, NOW); expect(rulesOf([gone])).toEqual([gone]); expect(noticesFor(inc(), rulesOf([gone]), [], NOW).add).toEqual([]);
  });
  it("what a rule may say", () => {
    expect(ruleInputBlock(C)).toBeNull(); expect(ruleInputBlock({ ...C, hours: null })).toBeNull();
    for (const [f, re] of [[{ name: "x" }, /name/], [{ recipient: "press" }, /who is told/], [{ recipientName: "" }, /who is told/], [{ hours: 0 }, /Hours/], [{ hours: 1.5 }, /Hours/], [{ hours: 9000 }, /Hours/], [{ hours: undefined }, /Hours/], [{ minSeverity: "Huge" }, /severity/], [{ personalData: false }, /when the rule applies/], [{ source: "" }, /source/]] as const) expect(ruleInputBlock({ ...C, ...f }), JSON.stringify(f)).toMatch(re);
    expect(ruleLimitBlock(Array.from({ length: RULES_MAX }, () => AUTH))).toMatch(/At most 50/); expect(ruleLimitBlock([...Array.from({ length: RULES_MAX - 1 }, () => AUTH), { status: "Retired" }])).toBeNull(); expect(ruleWhen(START_RULE)).toBe("personal data is or may be involved, or the severity is High or higher");
  });
  it("who confirms a rule, by plan: a Company Admin, or on Regulated a Compliance Lead whatever their role; never who wrote or asked for it", () => {
    const r = submitRule(newRule("NR-5", C, "owen"));
    for (const tier of ["standard", "regulated"] as const) {
      const m = (id: string, role: string, extra: string[] = []): DutyMember => ({ id, name: id, role, duties: dutiesOf(role, extra, tier).effective, active: id !== "gone" }); const all = [m("jordan", "admin2"), m("casey", "admin"), m("owen", "owner", ["compliance_lead"]), m("olga", "owner"), m("cleo", "employee", ["compliance_lead"]), m("gone", "admin", ["compliance_lead"]), m("eve", "auditor", ["compliance_lead"])];
      expect(ruleDeciders(all, r, tier, "casey").map((x) => x.id), tier).toEqual(tier === "standard" ? ["jordan"] : ["cleo"]); for (const x of all.filter((k) => k.active)) expect(!ruleDecideBlock(x, r, tier, "casey"), `${tier} ${x.id}`).toBe(ruleDeciders(all, r, tier, "casey").some((k) => k.id === x.id));
    }
    expect(noRuleDecider("standard")).toMatch(/a Company Admin who did not write/); expect(noRuleDecider("regulated")).toMatch(/a Compliance Lead who did not write/); expect(noRuleDecider("regulated")).not.toMatch(/Company Admin/);
  });
  it("throwing a draft away leaves what was in force", () => {
    const draft = newRule("NR-5", C, "owen"); expect(discardRuleBlock("owner", draft)).toBeNull(); expect(discardRule(draft)).toBeNull(); const r = editRule(rule("NR-1"), { ...C, hours: 24 }, "owen"); expect(discardRuleBlock("owner", r)).toBeNull(); expect(discardRule(r)).toMatchObject({ status: "In force", hours: 72, draft: null, editors: [] });
    expect(discardRuleBlock("owner", rule("NR-1"))).toMatch(/no draft/); expect(discardRuleBlock("analyst", r)).toMatch(/Only/); expect(discardRuleBlock("owner", submitRule(r))).toMatch(/waits for confirmation/);
  });
  it("every template is a valid rule, names its source and never claims that it applies", () => {
    expect(RULE_TEMPLATES.map((t) => [t.source, t.hours])).toEqual([["EU GDPR, Article 33(1)", 72], ["EU GDPR, Article 34", null], ["UK GDPR, Article 33", 72], ["NIS2 Directive (EU) 2022/2555, Article 23", 24], ["NIS2 Directive (EU) 2022/2555, Article 23", 72], ["DORA, Delegated Regulation (EU) 2025/301", 24], ["HIPAA, 45 CFR 164.404", 1440]]);
    for (const t of RULE_TEMPLATES) { expect(ruleInputBlock(t), t.id).toBeNull(); expect(`${t.name} ${t.about}`, t.id).not.toMatch(/you must|applies to you|your company/i); } expect(TEMPLATE_NOTE).toBe("Example. Have your legal team check it before you use it.");
  });
  it("a change waits for somebody who wrote none of it, and the version in force stays until then", () => {
    let r = newRule("NR-5", C, "owen"); expect(r).toMatchObject({ status: "Draft", version: 1 }); expect(noticesFor(inc(), [r], [], NOW).add).toEqual([]);
    r = submitRule(editRule(r, { ...C, hours: 60 }, "jordan")); expect(r).toMatchObject({ status: "Waiting for confirmation", hours: 60, editors: ["owen", "jordan"] }); expect(noticesFor(inc(), [r], [], NOW).add).toEqual([]);
    expect(ruleConfirmBlock("jordan", r)).toMatch(/somebody else confirms/); expect(ruleConfirmBlock("casey", r, "casey")).toMatch(/somebody else/); expect(ruleConfirmBlock("casey", r, "owen")).toBeNull(); expect(ruleChangeBlock("admin", r)).toMatch(/waits for confirmation/);
    r = confirmRule(r, BY, NOW); expect(r).toMatchObject({ status: "In force", version: 1, editors: [], confirmedById: "casey" }); expect(submitRuleBlock("admin", r)).toMatch(/Nothing changed/);
    r = editRule(r, { ...C, hours: 24 }, "casey"); expect(r).toMatchObject({ status: "In force", hours: 60, draft: { hours: 24, status: "Draft" }, editors: ["casey"] }); expect(noticesFor(inc(), [r], [], NOW).add[0].hours).toBe(60);
    expect(submitRuleBlock("admin", r)).toBeNull(); expect(submitRuleBlock("admin", { ...r, draft: { ...r.draft!, hours: 60 } })).toMatch(/same as the rule/); r = submitRule(r); expect(r.draft!.status).toBe("Waiting for confirmation"); expect(returnRule(r)).toMatchObject({ status: "In force", hours: 60, draft: { status: "Draft", hours: 24 } });
    r = confirmRule(r, BY, NOW); expect(r).toMatchObject({ hours: 24, version: 2, draft: null }); expect(retireRuleBlock("owner", r)).toBeNull(); expect(retireRuleBlock("analyst", r)).toMatch(/Only/); expect(retireRuleBlock("owner", { ...r, retiring: true })).toMatch(/waits/); expect(retireRuleBlock("owner", newRule("NR-6", C, "a"))).toMatch(/never in force/); expect(ruleChangeBlock("owner", retireRule(r, BY, NOW))).toMatch(/retired/);
  });
});

describe("the notices rules create", () => {
  it("which rules match", () => {
    expect(ruleMatch(AUTH, inc())).toEqual({ applies: true, byData: true }); expect(ruleMatch(AUTH, inc({ personalData: "no" }))).toEqual({ applies: false, byData: false }); expect(ruleMatch(START_RULE, inc({ severity: "Critical" }))).toEqual({ applies: true, byData: false }); expect(ruleMatch(START_RULE, inc({ severity: "Medium", personalData: "yes" }))).toEqual({ applies: true, byData: true });
    for (const [s, ok] of [["Critical", true], ["High", true], ["Medium", false], ["Low", false], [null, false]] as const) expect(ruleMatch(SEVERE, inc({ severity: s })).applies, String(s)).toBe(ok);
  });
  it("before triage: only when the report says that personal data was involved, and then also what a severity asks for", () => {
    const r = (o: Partial<Incident>) => noticesFor(inc({ status: "Reported", ...o }), rulesOf([AUTH, SEVERE]), [], NOW); for (const personalData of ["unknown", "no"] as const) expect(noChange(r({ personalData, severity: "Critical" })), personalData).toBe(true);
    const a = r({ personalData: "yes" }).add; expect(brief(a)).toEqual([["INC-7.n1", "NR-0", "Waiting for decision", 48], ["INC-7.n2", "NR-1", "Waiting for decision", 72]]); expect(noChange(noticesFor(inc({ personalData: "yes" }), rulesOf([AUTH, SEVERE]), a, NOW))).toBe(true); // triage starts: nothing twice
    expect(brief(withChange(a, noticesFor(inc({ personalData: "yes", severity: "High" }), rulesOf([AUTH, SEVERE]), a, NOW)))).toEqual([["INC-7.n1", "NR-0", "Due", 48], ["INC-7.n2", "NR-1", "Waiting for decision", 72], ["INC-7.n3", "NR-2", "Due", 24]]);
  });
  it("from triage on: waiting for the decision with the clock running, due when the severity asks for it; once per rule", () => {
    expect(noChange(noticesFor(inc({ status: "Reported" }), [AUTH], [], NOW))).toBe(true); expect(noChange(noticesFor(inc({ status: "Closed" }), [AUTH], [], NOW))).toBe(true);
    const a = noticesFor(inc(), rulesOf([AUTH, SEVERE]), [], NOW); expect(brief(a.add)).toEqual([["INC-7.n1", "NR-0", "Waiting for decision", 48], ["INC-7.n2", "NR-1", "Waiting for decision", 72]]);
    const b = noticesFor(inc({ severity: "High" }), rulesOf([{ ...AUTH, hours: 1 }, SEVERE]), a.add, NOW); // the severity is set; rule NR-1 changed meanwhile
    expect(brief(withChange(a.add, b))).toEqual([["INC-7.n1", "NR-0", "Due", 48], ["INC-7.n2", "NR-1", "Waiting for decision", 72], ["INC-7.n3", "NR-2", "Due", 24]]); expect(noChange(noticesFor(inc({ severity: "High" }), rulesOf([AUTH, SEVERE]), withChange(a.add, b), NOW))).toBe(true);
    expect(noticesFor(inc(), [{ ...AUTH, hours: null }], [], NOW).add[0].dueAt).toBeNull();
  });
  it("after a decision, a new rule match follows it, and a severity that rises asks again", () => {
    const d = (x: BreachOutcome) => ({ id: "INC-7.d1", outcome: x }); expect(noticesFor(inc(), [AUTH], [], NOW, d(NO)).add).toEqual([]); expect(noticesFor(inc(), [AUTH], [], NOW, d(o({ authority: true }))).add[0]).toMatchObject({ status: "Due", requiredBy: "INC-7.d1" });
    const first = noticesFor(inc(), rulesOf([]), [], NOW).add; const settled = withChange(first, applyDecision(inc(), first, NO, "INC-7.d1", BY, NOW)); expect(settled[0].status).toBe("Not needed");
    expect(noticesFor(inc({ severity: "Critical" }), rulesOf([]), settled, NOW, d(NO)).update[0]).toMatchObject({ status: "Due", byData: false, waivedWhy: null });
  });
  it("an open old row has its 48-hour notice until one is stored; a closed one has none", () => {
    const old = { id: "INC-2", summary: "S", startedAt: NOW - 50 * H, startedBy: "O", startedById: "owen", deadline: NOW - 2 * H }; expect(legacyNotice(old)).toMatchObject({ id: "INC-2.n1", ruleId: "NR-0", recipient: "customers", dueAt: NOW - 2 * H, status: "Waiting for decision" }); expect(stageDue(legacyNotice(old)!, NOW)).toBe("overdue");
    expect(noticesOf(old, [])).toHaveLength(1); const s = [{ ...legacyNotice(old)!, id: "INC-2.n10" }, { ...legacyNotice(old)!, id: "INC-2.n9" }]; expect(noticesOf(old, s).map((n) => n.id)).toEqual(["INC-2.n9", "INC-2.n10"]); expect(legacyNotice({ ...old, closedAt: NOW })).toBeNull(); expect(legacyNotice({ ...old, status: "Investigating" })).toBeNull();
  });
});

describe("what a breach decision does to the notices", () => {
  const base = noticesFor(inc({ severity: "High" }), rulesOf([AUTH, SEVERE]), [], NOW).add; // n1 customers Due, n2 authority waiting, n3 authority (CSIRT) Due
  const run = (ns: readonly IncidentNotice[], x: BreachOutcome, id = "INC-7.d1") => withChange(ns, applyDecision(inc(), ns, x, id, BY, NOW)); const st = (ns: readonly IncidentNotice[]) => ns.map((n) => `${n.recipient}:${n.status}${n.requiredBy ? "!" : ""}`);
  it("waiting ones become due or not needed by recipient; those the severity asks for stay", () => {
    expect(st(run(base, NO))).toEqual(["customers:Due", "authority:Not needed", "authority:Due"]); expect(run(base, NO)[1]).toMatchObject({ waivedBy: "Casey Morgan", waivedWhy: "Decided: not a personal data breach (INC-7.d1)." });
    expect(st(run(base, o({ authority: true })))).toEqual(["customers:Due", "authority:Due!", "authority:Due!"]); expect(st(run(base, o()))).toEqual(["customers:Due", "authority:Not needed", "authority:Due"]);
  });
  it("adds a notice without a deadline when nobody covers the recipient, and takes it back with a new decision", () => {
    const a = run(base, o({ people: true, customers: true })); expect(st(a)).toEqual(["customers:Due!", "authority:Not needed", "authority:Due", "people:Due!"]); expect(a[3]).toMatchObject({ id: "INC-7.n4", dueAt: null, hours: null, source: "Breach decision INC-7.d1" });
    const b = run(a, NO, "INC-7.d2"); expect(st(b)).toEqual(["customers:Due", "authority:Not needed", "authority:Due", "people:Not needed"]); expect(st(run(b, o({ authority: true, people: true }), "INC-7.d3"))).toEqual(["customers:Due", "authority:Due!", "authority:Due!", "people:Due!"]);
  });
  it("one a manager set aside is due again only when nothing else covers the recipient; a sent one never changes", () => {
    const only = [waiveNotice(base[2], WHY, BY, NOW)]; expect(st(run(only, o({ authority: true })))).toEqual(["authority:Due!"]); expect(st(run([...only, base[1]], o({ authority: true })))).toEqual(["authority:Not needed", "authority:Due!"]);
    const sent = [recordSend(base[1], { sentAt: NOW, channel: "Email", reference: "", note: "" }, BY, NOW)]; expect(run(sent, NO)).toEqual(sent); expect(run(sent, o({ authority: true }))).toEqual(sent);
  });
  it("a rule about somebody else counts for every breach, and settling without a decision", () => {
    const other = noticesFor(inc(), [rule("NR-9", { recipient: "other", recipientName: "Insurer" })], [], NOW).add; expect(run(other, o())[0].status).toBe("Due"); expect(run(other, NO)[0].status).toBe("Not needed");
    expect(withChange(base, settleNoData(base, BY, NOW)).map((n) => n.status)).toEqual(["Due", "Not needed", "Due"]); expect(withChange(base, settleEnded(base, { mergedInto: "INC-4" }, BY, NOW)).every((n) => n.status === "Not needed" && n.waivedWhy === "Merged into INC-4.")).toBe(true); expect(settleEnded(base, "Not an incident", BY, NOW).update).toHaveLength(3);
  });
  it("a new time of awareness moves the open deadlines and starts their reminders again; a date set by hand stays", () => {
    const hand = newNotice(inc(), base, { recipient: "other", name: "Insurer", hours: null, dueAt: NOW + H, source: "Policy" }, NOW); const stamped = [{ ...base[0], notified: { half: 1 } }, { ...base[1], status: "Sent" as const }, hand]; const c = moveDeadlines(stamped, AWARE - 2 * H);
    expect(c.update).toEqual([{ ...base[0], dueAt: AWARE + 46 * H, notified: {} }]); expect(hand).toMatchObject({ id: "INC-7.n4", dueAt: NOW + H });
  });
});

describe("by hand: adding, sending, setting aside", () => {
  const x = inc({ leadId: "ana" }); const [w] = noticesFor(x, [AUTH], [], NOW).add; const due = { ...w, status: "Due" as const, byData: false }; const F = { sentAt: NOW - H, channel: "Online form", reference: "REF-1", note: "" };
  it("adding one: handlers, from triage on, hours or a date", () => {
    const f = { recipient: "customers", name: "Big customer", hours: 24, dueAt: null, source: "Contract CM-3" } as const; expect(addNoticeBlock(analyst, x, f)).toBeNull(); expect(addNoticeBlock(P("z", "employee"), x, f)).toMatch(/Only/); expect(addNoticeBlock(owner, { ...x, status: "Reported" }, f)).toMatch(/triage/); expect(addNoticeBlock(owner, x, { ...f, dueAt: NOW })).toMatch(/not both/);
    expect(addNoticeBlock(owner, x, { ...f, hours: null, dueAt: AWARE - 1 })).toMatch(/after you became aware/); expect(addNoticeBlock(owner, x, { ...f, source: "" })).toMatch(/source/); expect(newNotice(x, [], f, NOW, "CM-3")).toMatchObject({ id: "INC-7.n1", commitmentId: "CM-3", dueAt: AWARE + 24 * H, status: "Due", byData: false });
    for (const [s, h] of [["Notice within 24 hours", 24], ["within 3 days", 72], ["2 business days", 48], ["99.9% uptime", null], ["no time", null], ["36h", 36]] as const) expect(hoursInText(s), s).toBe(h);
  });
  it("sending is never blocked by a missing decision; not in the future, not before the company knew; late ones say so", () => {
    expect(sendBlock(analyst, x, w, F, NOW)).toBeNull(); expect(sendBlock(analyst, x, w, { ...F, sentAt: NOW + 1 }, NOW)).toMatch(/future/); expect(sendBlock(analyst, x, w, { ...F, sentAt: AWARE - 1 }, NOW)).toMatch(/became aware/); expect(sendBlock(analyst, x, w, { ...F, channel: "" }, NOW)).toMatch(/How it was sent/); expect(sendBlock(P("z", "employee"), x, w, F, NOW)).toMatch(/Only/); expect(sendBlock(owner, x, { ...w, status: "Not needed" }, F, NOW)).toMatch(/not needed/); expect(sendBlock(owner, { ...x, status: "Closed" }, w, F, NOW)).toMatch(/no longer changes/);
    const late = recordSend(w, { ...F, sentAt: w.dueAt! + 1, evidenceId: "EV-1" }, BY, NOW); expect(late).toMatchObject({ status: "Sent", sends: [{ late: true, evidenceId: "EV-1", by: "Casey Morgan" }] }); expect(sentLate(late)).toBe(true); const two = recordSend(recordSend(w, F, BY, NOW), { ...F, sentAt: w.dueAt! + 1 }, BY, NOW); expect(two.sends.map((s) => s.late)).toEqual([false, false]); // a later update is not late
  });
  it("not needed: a manager who does not lead it, and never what the decision settles or asks for", () => {
    const c = { decided: true }; expect(waiveBlock(owner, x, due, WHY)).toMatch(/breach decision settles/); expect(waiveBlock(owner, x, due, WHY, c)).toBeNull(); expect(waiveBlock(owner, x, due, "", c)).toMatch(/reason/); expect(waiveBlock(analyst, x, due, WHY)).toMatch(/Only/); expect(waiveBlock(owner, { ...x, leadId: "owen" }, due, WHY)).toMatch(/You lead/); expect(waiveBlock(owner, x, w, WHY)).toMatch(/breach decision settles/); expect(waiveBlock(owner, x, { ...due, requiredBy: "INC-7.d1" }, WHY, c)).toMatch(/Only a new decision/); expect(waiveBlock(owner, x, { ...due, status: "Sent" }, WHY)).toMatch(/already sent/);
  });
});

describe("reminders", () => {
  const n: IncidentNotice = { ...noticesFor(inc(), [{ ...AUTH, hours: 40 }], [], NOW).add[0] }; const at = (h: number) => AWARE + h * H;
  it("half, three quarters, overdue, then once a day, each once and only the latest", () => {
    expect(stageDue(n, at(19))).toBeNull(); expect(stageDue(n, at(20))).toBe("half"); const a = stampStage(n, "half", at(20)); expect(stageDue(a, at(25))).toBeNull(); expect(stageDue(a, at(30))).toBe("threeQuarters"); expect(stageDue(n, at(31))).toBe("threeQuarters"); // the earlier one is not caught up
    const b = stampStage(n, "threeQuarters", at(31)); expect(stageDue(b, at(39))).toBeNull(); expect(stageDue(b, at(40))).toBe("overdue"); const c = stampStage(b, "overdue", at(41)); const next = Math.ceil(at(41) / (24 * H)) * 24 * H; expect(stageDue(c, next - 1)).toBeNull(); expect(stageDue(c, next)).toBe("daily"); const d = stampStage(c, "daily", next + H); expect(stageDue(d, next + 24 * H - 1)).toBeNull(); expect(stageDue(d, next + 24 * H)).toBe("daily"); expect(stageDue(d, at(200))).toBe("daily");
    for (const s of ["Sent", "Not needed"] as const) expect(stageDue({ ...n, status: s }, at(100))).toBeNull(); expect(stageDue({ ...n, status: "Due" }, at(100))).toBe("overdue"); expect(stageDue({ ...n, dueAt: null, hours: null }, at(100))).toBeNull();
  });
  it("a date set by hand counts from when it was added; a deadline that had already passed is overdue at once", () => { const h = { ...n, hours: null, createdAt: at(10), dueAt: at(20) }; expect(stageDue(h, at(14))).toBeNull(); expect(stageDue(h, at(15))).toBe("half"); expect(stageDue({ ...h, dueAt: at(5) }, at(10))).toBe("overdue"); });
  it("who is reminded: the lead, Company Admins, Process Owners who see it, and the deciders while it waits for them", () => {
    const ms = [P("jordan", "admin"), P("owen", "owner"), P("ana", "analyst"), P("dpo", "employee"), P("priya", "employee")]; const x = inc({ leadId: "ana" }); const who = (i: Incident, s: IncidentNotice["status"]) => remindedOf(i, ms, { status: s }, ["dpo"], (m) => seesIncident(m, i));
    expect(who(x, "Waiting for decision")).toEqual(["jordan", "owen", "ana", "dpo"]); expect(who(x, "Due")).toEqual(["jordan", "owen", "ana"]); expect(who({ ...x, restricted: true }, "Due")).toEqual(["jordan", "ana"]);
  });
  it("a report that waits for triage: after a day, then every week", () => { const r = inc({ status: "Reported", reportedAt: NOW }); expect(triageReminderDue(r, NOW + DAY)).toBe(false); expect(triageReminderDue(r, NOW + DAY + 1)).toBe(true); const s = { ...r, notified: { triage: NOW + DAY } }; expect(triageReminderDue(s, NOW + 7 * DAY)).toBe(false); expect(triageReminderDue(s, NOW + 8 * DAY)).toBe(true); expect(triageReminderDue({ ...r, status: "Triage" }, NOW + 9 * DAY)).toBe(false); });
  it("a deadline's reminder of a report says that nobody started its triage, and takes the place of the report's own on that day", () => {
    const x = inc({ status: "Reported", personalData: "yes" }); const r = (i: Incident, h: number, ns = [n]) => { const d = dueReminders(i, ns, at(h)); return [d.stages.map((s) => s.stage), d.waits]; };
    expect(r(x, 10)).toEqual([[], false]); expect(r(x, 20)).toEqual([["half"], false]); expect(r(x, 25)).toEqual([["half"], false]); expect(r({ ...x, status: "Triage" }, 25)).toEqual([["half"], false]);
    const day = Math.floor(at(25) / DAY) * DAY; const given = (ms: number) => dueReminders(x, [stampStage(n, "half", ms)], at(25)).waits; expect(given(day)).toBe(false); expect(given(day - 1)).toBe(true); // the notice's own stamp says when it was said
    expect(dueReminders({ ...x, notified: { triage: day } }, [stampStage(n, "half", day - 1)], at(25)).waits).toBe(false);
    expect(SAY.deadline(x, n, "half")).toMatch(/Nobody has started the triage yet\.$/); expect(SAY.deadline({ ...x, status: "Triage" }, n, "half")).toMatch(/The breach decision is still missing\.$/); expect(incidentMailText(deadlineMail(x, n, "half")).lines[0]).toBe(SAY.deadline(x, n, "half"));
  });
  it("a report nobody triaged gives one message, about its most urgent notice, and counts the others that press; afterwards each notice has its own", () => {
    const two = { ...n, id: "INC-7.n2", hours: 24, dueAt: at(24), recipient: "people" as const }, far = { ...n, id: "INC-7.n3", hours: 720, dueAt: at(720) }, was = stampStage({ ...n, id: "INC-7.n4" }, "half", at(20)); const all = [n, two, far, was]; const x = inc({ status: "Reported", personalData: "yes" });
    const d = dueReminders(x, all, at(25)); expect(d.stages.map((s) => `${s.n.id} ${s.stage}`)).toEqual(["INC-7.n1 half", "INC-7.n2 overdue"]); expect(d.messages).toEqual([{ n: two, stage: "overdue", about: [n, two], more: 2 }]);
    expect(SAY.deadline(x, two, "overdue", 2)).toMatch(/notice to the affected people\. It was due [^.]+\. 2 more of its notices are due soon or overdue\. Nobody has started the triage yet\.$/); expect(SAY.deadline(x, two, "overdue", 1)).toContain(" 1 more of its notices is due soon or overdue."); expect(incidentMailText(deadlineMail(x, two, "overdue", 2)).lines[0]).toBe(SAY.deadline(x, two, "overdue", 2));
    expect(dueReminders({ ...x, status: "Triage" }, all, at(25)).messages.map((m) => [m.n.id, m.more])).toEqual([["INC-7.n1", 0], ["INC-7.n2", 0]]);
  });
  it("in words", () => {
    expect([null, 1, 72, 168, 1440, 170].map(hoursText)).toEqual(["No fixed time", "1 hour", "72 hours", "7 days", "60 days", "170 hours"]); expect(untilText(NOW + 5 * H, NOW)).toBe("in 5 hours"); expect(untilText(NOW - 60_000, NOW)).toBe("1 minute ago"); expect(untilText(NOW + 72 * H, NOW)).toBe("in 3 days");
    expect(dueTextOf({ ...n, dueAt: NOW + 2 * H }, NOW)).toBe("Due 10 Jan 2027, 14:00 UTC (in 2 hours)"); expect(dueTextOf({ ...n, dueAt: NOW - H }, NOW)).toBe("Overdue since 10 Jan 2027, 11:00 UTC");
  });
});
