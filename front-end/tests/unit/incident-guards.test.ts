import { describe, expect, it } from "vitest";
import { asIncident, awareBlock, chooseLeadBlock, isOldRow, mergeBlock, storedIncident, type BreachOutcome, type Incident, type IncidentDecision, type IncidentNotice, type Person } from "@/lib/incidents";
import { breachDeciders, decidersUnaware, firstDeciderBlock, lastDeciderBlock, losesDecider, mergeDeciderBlock, type DutyMember } from "@/lib/incidentDecision";
import { mergeInto } from "@/lib/incidentMerge";
import { addNoticeBlock, applyDecision, carryNotices, HOUR as H, DAY, moveDeadlines, noticesFor, RULE_HOURS_MAX, settleNoData, stageDue, triageReminderDue, waiveBlock, withChange, type IncidentRule } from "@/lib/incidentRules";
import { closeAskBlock, closeDecideBlock, closingGaps, noCloserFor } from "@/lib/incidentSteps";
import { TELL } from "@/lib/incidentTexts";
import { localTimeOn } from "@/lib/rulesWs";

/* Incidents: what one person alone cannot do with a deadline, a lead, a merge or a duty (SOD_MATRIX section 41). Synthetic data only. */
const NOW = Date.UTC(2027, 0, 10, 12), AWARE = NOW - 10 * H; const WHY = "Agreed in the morning call"; const BY = { id: "casey", name: "Casey Morgan" };
const P = (id: string, role: string): Person => ({ id, role });
const inc = (o: Partial<Incident> = {}): Incident => ({ ...asIncident({ id: "INC-7", title: "T", status: "Triage", reportedAt: AWARE, awareAt: AWARE }), ...o });
const rule = (id: string, o: Partial<IncidentRule> = {}): IncidentRule => ({ id, name: "Tell the authority", recipient: "authority", recipientName: "Supervisory authority", hours: 72, personalData: true, minSeverity: null, source: "Our policy", status: "In force", version: 1, editors: [], ...o });
const BREACH: BreachOutcome = { breach: true, authority: true, people: false, customers: false }, NO: BreachOutcome = { breach: false, authority: false, people: false, customers: false };
const dec = (outcome: BreachOutcome): IncidentDecision => ({ id: "INC-7.d1", incidentId: "INC-7", at: NOW, deciderId: "casey", decider: "Casey", as: "admin", setting: "admin", fallbackWhy: null, outcome, reasons: WHY, severity: null, type: null, awareAt: AWARE, supersedes: null });
const made = (x: Incident, rules: IncidentRule[]) => noticesFor(x, rules, [], NOW).add;
const sent = (n: IncidentNotice, sentAt: number, late: boolean): IncidentNotice => ({ ...n, status: "Sent", sends: [{ sentAt, channel: "Email", reference: "", note: "", byId: "ana", by: "Ana", at: sentAt, late }] as unknown as IncidentNotice["sends"] });
const m = (id: string, role: string, ...duties: string[]): DutyMember => ({ id, name: id, role, active: true, duties: duties as DutyMember["duties"] });

describe("deadlines", () => {
  it("a date set by hand is at most as far away as a rule may set it", () => {
    const f = (dueAt: number) => addNoticeBlock(P("owen", "owner"), inc(), { recipient: "other", name: "Insurer", hours: null, dueAt, source: "The policy we signed" }); expect(f(AWARE + RULE_HOURS_MAX * H)).toBeNull(); expect(f(AWARE + RULE_HOURS_MAX * H + 1)).toMatch(/at most \d+ days/); expect(f(9e15)).toMatch(/at most/);
  });
  it("nobody who led the incident moves its deadlines back or sets a notice aside", () => {
    const x = inc({ status: "Investigating", leadId: "ana", ledIds: ["owen", "ana"] }); const [n] = made(x, [rule("NR-1")]); const due = { ...n, status: "Due" as const, byData: false };
    expect(awareBlock(P("owen", "owner"), x, AWARE + H, WHY, NOW)).toMatch(/lead cannot set it, nor anybody who led it/); expect(awareBlock(P("olga", "owner"), x, AWARE + H, WHY, NOW)).toBeNull(); expect(awareBlock(P("owen", "owner"), x, AWARE - H, WHY, NOW)).toBeNull();
    expect(waiveBlock(P("owen", "owner"), x, due, WHY)).toMatch(/^You led this incident/); expect(waiveBlock(P("olga", "owner"), x, due, WHY, { decided: true })).toBeNull();
  });
  it("a notice that runs again counts from the time of awareness as it is now, with new reminders", () => {
    const [n] = made(inc(), [rule("NR-1")]); const aside = withChange([{ ...n, notified: { overdue: NOW } as IncidentNotice["notified"] }], settleNoData([n], BY, NOW)); const earlier = inc({ awareAt: AWARE - 20 * H });
    const back = noticesFor(earlier, [rule("NR-1")], aside, NOW).update; expect(back).toHaveLength(1); expect(back[0]).toMatchObject({ status: "Waiting for decision", dueAt: AWARE + 52 * H, notified: {} });
    const asked = applyDecision(earlier, aside, BREACH, "INC-7.d1", BY, NOW).update; expect(asked[0]).toMatchObject({ status: "Due", dueAt: AWARE + 52 * H, requiredBy: "INC-7.d1", notified: {} });
  });
  it("the wrong answer no personal data, corrected: its notice runs again, also when the rule was retired meanwhile", () => {
    const aside = withChange(made(inc(), [rule("NR-1")]), settleNoData(made(inc(), [rule("NR-1")]), BY, NOW)); expect(noticesFor(inc(), [], aside, NOW).update[0]).toMatchObject({ status: "Waiting for decision" }); expect(noticesFor(inc({ personalData: "no" }), [], aside, NOW).update).toEqual([]); expect(noticesFor(inc(), [], aside, NOW, dec(NO)).update).toEqual([]);
  });
  it("an earlier awareness makes a notice that was sent late read as late", () => {
    const [n] = made(inc(), [rule("NR-1", { hours: 12 })]); const s = sent(n, AWARE + 11 * H, false); const c = moveDeadlines([s], AWARE - 5 * H).update; expect(c).toHaveLength(1); expect(c[0]).toMatchObject({ status: "Sent", dueAt: AWARE + 7 * H }); expect(c[0].sends[0].late).toBe(true);
    expect(moveDeadlines([{ ...s, hours: null }], AWARE - 5 * H).update).toEqual([]);
  });
  it("another law's notice to the same authority does not stand for the breach notice", () => {
    const x = inc({ severity: "High" }); const other = made(x, [rule("NR-2", { personalData: false, minSeverity: "High" })])[0]; const c = applyDecision(x, [sent(other, NOW, false)], BREACH, "INC-7.d1", BY, NOW); expect(c.add).toHaveLength(1); expect(c.add[0]).toMatchObject({ recipient: "authority", requiredBy: "INC-7.d1" });
    const both = made(x, [rule("NR-3", { minSeverity: "High" })])[0]; expect(both).toMatchObject({ byData: false, data: true }); expect(applyDecision(x, [sent(both, NOW, false)], BREACH, "INC-7.d1", BY, NOW).add).toEqual([]);
  });
  it("of two notices the decision asks for to one recipient, one may be set aside, never both", () => {
    const x = inc({ status: "Investigating" }); const two = withChange(made(x, [rule("NR-1"), rule("NR-2")]), noticesFor(x, [], [], NOW)); const ns = withChange(two, applyDecision(x, two, BREACH, "INC-7.d1", BY, NOW)); expect(ns.every((n) => n.requiredBy)).toBe(true);
    const owner = P("owen", "owner"), c = (others: IncidentNotice[]) => ({ decided: true, others }); expect(waiveBlock(owner, x, ns[0], WHY, c(ns))).toBeNull(); expect(waiveBlock(owner, x, ns[0], WHY, { decided: true })).toMatch(/breach decision asks/);
    const hand = { ...ns[1], ruleId: undefined, requiredBy: null } as unknown as IncidentNotice; expect(waiveBlock(owner, x, ns[0], WHY, c([ns[0], hand]))).toMatch(/breach decision asks/); expect(waiveBlock(owner, x, ns[0], WHY, c([ns[0], sent(hand, NOW, false)]))).toBeNull();
    const left = [{ ...ns[0], status: "Not needed" as const }, ns[1]]; expect(waiveBlock(owner, x, ns[1], WHY, c(left))).toMatch(/breach decision asks/);
  });
  it("two notices to somebody else are two recipients: neither is set aside because of the other", () => {
    const x = inc({ status: "Investigating" }); const other = { recipient: "other" as const }; const two = made(x, [rule("NR-1", { ...other, name: "Tell the insurer" }), rule("NR-2", { ...other, name: "Tell the bank" })]); const ns = withChange(two, applyDecision(x, two, BREACH, "INC-7.d1", BY, NOW));
    for (const n of ns) expect(waiveBlock(P("owen", "owner"), x, n, WHY, { decided: true, others: ns })).toMatch(/breach decision asks/);
  });
  it("nobody sets a notice of a rule about personal data aside before the breach decision, also not while the severity asks for it", () => {
    const high = inc({ status: "Investigating", severity: "High" }); const r = rule("NR-1", { recipient: "other", minSeverity: "High" }); const [n] = made(high, [r]); const owner = P("owen", "owner"); expect(n).toMatchObject({ status: "Due", byData: false, data: true });
    for (const personalData of ["yes", "unknown"] as const) expect(waiveBlock(owner, { ...high, personalData }, n, WHY)).toBe("The breach decision settles this notice."); expect(waiveBlock(owner, high, n, WHY, { decided: true })).toBeNull(); expect(waiveBlock(owner, { ...high, personalData: "no" }, n, WHY)).toBeNull();
    const aside: IncidentNotice = { ...n, status: "Not needed", waivedWhy: WHY }; const low = inc({ status: "Investigating", severity: "Low", personalData: "yes" }); // the answer was no, the severity went down: the answer yes brings it back, and the decision settles it
    const [back] = noticesFor(low, [r], [aside], NOW).update; expect(back).toMatchObject({ status: "Waiting for decision", byData: true, dueAt: n.dueAt, waivedWhy: null }); expect(applyDecision(low, [back], NO, "INC-7.d1", BY, NOW).update[0]).toMatchObject({ status: "Not needed" });
    expect(applyDecision(low, [aside], BREACH, "INC-7.d2", BY, NOW).update[0]).toMatchObject({ status: "Due", requiredBy: "INC-7.d2" }); expect(applyDecision(low, [{ ...aside, data: undefined }], BREACH, "INC-7.d2", BY, NOW).update).toEqual([]);
  });
  it("a reminder comes on each day, also when the daily run is some seconds earlier than the day before", () => {
    const [n] = made(inc(), [rule("NR-1", { hours: 1 })]); let k = n, given = 0; const at = Date.UTC(2027, 0, 11, 4, 7); for (let d = 0; d < 10; d++) { const now = at + d * DAY + ((d * 37) % 50) * 1000; const s = stageDue(k, now); if (s) { given++; k = { ...k, notified: { ...k.notified, [s]: now } }; } expect(stageDue(k, now + 2 * H)).toBeNull(); } expect(given).toBe(10);
    let last: number | undefined, told = 0; for (let d = 0; d < 10; d++) { const now = at + d * DAY - ((d * 37) % 50) * 1000; if (triageReminderDue(inc({ status: "Reported", reportedAt: at - 3 * DAY, personalData: "yes", notified: last === undefined ? undefined : { triage: last } }), now)) { told++; last = now; } } expect(told).toBe(10);
  });
  it("a report with personal data that nobody triages is reminded every day, others every week", () => {
    const x = (o: Partial<Incident>, last: number) => inc({ status: "Reported", reportedAt: NOW - 5 * DAY, notified: { triage: NOW - last }, ...o }); expect(triageReminderDue(x({ personalData: "yes" }, DAY), NOW)).toBe(true); expect(triageReminderDue(x({ personalData: "yes" }, 11 * H), NOW)).toBe(false); expect(triageReminderDue(x({}, 6 * DAY), NOW)).toBe(false); expect(triageReminderDue(x({}, 7 * DAY), NOW)).toBe(true);
  });
  it("of a clock time that comes twice, the first counts; one that is skipped reads as before", () => {
    expect(new Date(localTimeOn("2026-10-25", "01:30", "Europe/London")).toISOString()).toBe("2026-10-25T00:30:00.000Z"); expect(new Date(localTimeOn("2026-11-01", "01:30", "America/New_York")).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(new Date(localTimeOn("2026-03-29", "01:30", "Europe/London")).toISOString()).toBe("2026-03-29T01:30:00.000Z"); expect(new Date(localTimeOn("2026-07-01", "09:00", "Europe/London")).toISOString()).toBe("2026-07-01T08:00:00.000Z");
  });
});

describe("who leads and who decides", () => {
  it("on a restricted incident only its lead or a Company Admin chooses the lead", () => {
    const x = inc({ restricted: true, leadId: "ana", accessIds: ["owen"] }); expect(chooseLeadBlock(P("owen", "owner"), x)).toMatch(/only its lead or a Company Admin/); expect(chooseLeadBlock(P("casey", "admin"), x)).toBeNull(); expect(chooseLeadBlock(P("owen", "owner"), { ...x, restricted: false })).toBeNull(); expect(chooseLeadBlock(P("owen", "owner"), { ...x, leadId: "owen" })).toBeNull();
  });
  it("the last person who decides by duty does not become the lead, nor the last who can confirm", () => {
    const all = [m("casey", "admin"), m("jordan", "admin"), m("owen", "owner"), m("dpo", "employee", "privacy_officer")]; const as = (id: string) => ({ id, name: id }); const x = inc();
    expect(lastDeciderBlock("duty", all, x, as("dpo"))).toMatch(/dpo is the only Privacy Officer/); expect(lastDeciderBlock("duty", all, x, as("owen"))).toBeNull(); expect(lastDeciderBlock("admin", all, x, as("dpo"))).toBeNull();
    expect(lastDeciderBlock("duty", [...all, m("dpo2", "employee", "privacy_officer")], x, as("dpo"))).toBeNull(); expect(lastDeciderBlock("duty", all, inc({ personalData: "no" }), as("dpo"))).toMatch(/only Privacy Officer/); // the answer no can be corrected
    expect(lastDeciderBlock("duty", [all[3]], x, as("dpo"))).toBeNull(); // nobody else could lead it
    expect(lastDeciderBlock("two", all.filter((k) => k.id !== "jordan"), x, as("casey"), "dpo")).toMatch(/only one who can confirm/); expect(lastDeciderBlock("two", all, x, as("casey"), "dpo")).toBeNull();
  });
  it("the last Company Admin who decides does not become the lead while somebody else could lead", () => {
    const as = (id: string) => ({ id, name: id }); const one = [m("casey", "admin"), m("owen", "owner")], two = [m("casey", "admin"), m("jordan", "admin"), m("owen", "owner")]; const x = inc();
    for (const s of ["admin", "duty"] as const) { expect(lastDeciderBlock(s, one, x, as("casey"))).toMatch(/only Company Admin who can decide.*invite another Company Admin/); expect(lastDeciderBlock(s, one, x, as("owen"))).toBeNull(); expect(lastDeciderBlock(s, two, x, as("casey"))).toBeNull(); }
    expect(lastDeciderBlock("two", two, x, as("casey"))).toMatch(/Choose another lead/); expect(lastDeciderBlock("two", two, x, as("owen"))).toBeNull(); expect(lastDeciderBlock("two", two.slice(0, 2), x, as("casey"))).toBeNull(); // whoever leads, nobody is left to confirm: the incident is still handled
    expect(lastDeciderBlock("admin", two, { ...x, ledIds: ["jordan"] }, as("casey"))).toMatch(/only Company Admin/);
  });
  it("a merge does not take the decision or its confirmation away from the last who can make it", () => {
    const all = [m("casey", "admin"), m("jordan", "admin"), m("owen", "owner"), m("dpo", "employee", "privacy_officer")]; const x = inc({ id: "INC-4", status: "Investigating", leadId: "owen", ledIds: ["owen"] }), led = (...ledIds: string[]) => ({ ledIds });
    expect(mergeDeciderBlock("duty", all, led("dpo"), x)).toMatch(/whether INC-4 is a personal data breach/); expect(mergeDeciderBlock("duty", all, led("dpo"), { ...x, personalData: "no" })).toMatch(/INC-4/); expect(mergeDeciderBlock("duty", all, led("casey", "owen"), x)).toBeNull(); expect(mergeDeciderBlock("admin", all, led("casey"), { ...x, ledIds: ["jordan"] })).toMatch(/INC-4/);
    expect(mergeDeciderBlock("two", all, led("casey"), x, "dpo")).toBeNull(); expect(mergeDeciderBlock("two", all, led("casey"), { ...x, ledIds: ["jordan"] }, "dpo")).toMatch(/decide or confirm/);
  });
  it("knows when nobody who decides sees the incident", () => {
    const all = [m("casey", "admin"), m("dpo", "employee", "privacy_officer")]; const x = inc({ status: "Investigating" }); expect(decidersUnaware("duty", all, x, [])).toBe(true); expect(decidersUnaware("duty", all, { ...x, accessIds: ["dpo"] }, [])).toBe(false); expect(decidersUnaware("duty", all, x, [dec(NO)])).toBe(false); expect(decidersUnaware("admin", all, x, [])).toBe(false); expect(decidersUnaware("duty", [all[0]], x, [])).toBe(false); expect(decidersUnaware("duty", all, { ...x, status: "Reported" }, [])).toBe(false);
  });
  it("taking the duty away from the last who decides by it loses the decider while the incident is open", () => {
    const all = [m("casey", "admin"), m("dpo", "employee", "privacy_officer")], after = [all[0], m("dpo", "employee")]; expect(losesDecider("duty", all, after, inc())).toBe(true); expect(losesDecider("duty", [...all, m("b", "owner", "privacy_officer")], [...after, m("b", "owner", "privacy_officer")], inc())).toBe(false); expect(losesDecider("admin", all, after, inc())).toBe(false); expect(losesDecider("duty", all, after, inc({ status: "Closed" }))).toBe(false); for (const o of [{ status: "Reported" }, { personalData: "no" }, { status: "In review" }] as Partial<Incident>[]) expect(losesDecider("duty", all, after, inc(o))).toBe(true);
  });
  it("a decision is confirmed only while whoever made it still decides", () => {
    const all = [m("casey", "admin"), m("jordan", "admin"), m("dpo", "employee", "privacy_officer")]; expect(firstDeciderBlock(all, inc(), "dpo")).toBeNull(); expect(firstDeciderBlock(all.map((k) => ({ ...k, duties: [] })), inc(), "dpo")).toMatch(/can no longer decide/); expect(breachDeciders("two", all, inc()).deciders.map((k) => k.id)).toEqual(["dpo"]);
  });
  it("nothing closes while a breach decision waits, nor as Not an incident after a breach", () => {
    const x = inc({ status: "In review", leadId: "ana", ledIds: ["ana"], severity: "Low", type: "Other", impact: "Nobody was harmed at all.", rootCause: "The desk was not locked.", lessons: "Lock the desks at night.", noActionsWhy: "The desks are locked now." }); const f = { notices: [], decisions: [dec(NO)] }; expect(closingGaps(x, f)).toEqual([]);
    const ask = (pending: unknown) => closeAskBlock(P("ana", "analyst"), x, { ...f, pending }, { kind: "Resolved", text: "It is all done now." }); expect(ask(null)).toBeNull(); expect(ask({ id: "rq" })).toMatch(/waits for a second Company Admin/);
    const d = (o: BreachOutcome, outcomeKind: string) => closeDecideBlock(m("casey", "admin", "compliance_lead"), x, { notices: [], decisions: [dec(o)] }, { tier: "standard", requesterId: "ana", outcomeKind }); expect(d(BREACH, "Not an incident")).toMatch(/cannot be Not an incident/); expect(d(BREACH, "Resolved")).toBeNull(); expect(d(NO, "Not an incident")).toBeNull();
  });
  it("says that the lead could ask, when that is the way out", () => {
    const x = inc({ status: "In review", leadId: "ana", lead: "Ana Ruiz", ledIds: ["ana"] }); const two = [m("jordan", "admin", "compliance_lead"), m("ana", "analyst")]; expect(noCloserFor(two, x, { tier: "standard", requesterId: "jordan" })).toMatch(/^Nobody else could approve this.*let the lead, Ana Ruiz, ask/s); expect(noCloserFor([two[1]], x, { tier: "standard", requesterId: "ana" })).not.toMatch(/let the lead/);
  });
});

describe("a merge", () => {
  const admin = P("casey", "admin"); const from = inc({ id: "INC-7", personalData: "yes" }); const into = inc({ id: "INC-4", personalData: "unknown" }); const why = (x: Incident, to: Incident, c = {}) => mergeBlock(admin, x, to, WHY, c);
  it("never goes where one person could still end it, or where the breach question is answered without it", () => {
    expect(why(from, into)).toBeNull(); expect(why(from, { ...into, status: "Reported" })).toMatch(/Nobody has started the triage of INC-4/); expect(why({ ...from, status: "Investigating" }, into)).toMatch(/INC-4 is not. Start the investigation/); expect(why({ ...from, status: "Investigating" }, { ...into, status: "Contained" })).toBeNull();
    expect(why({ ...from, personalData: "unknown" }, { ...into, personalData: "no" })).toMatch(/it was not/); expect(why(from, into, { intoDecided: true })).toMatch(/already has a breach decision/); expect(why({ ...from, personalData: "no" }, into, { intoDecided: true })).toBeNull();
  });
  it("carries the answer, the severity, the earlier awareness, who led it and the open notices, without naming a restricted one", () => {
    const x = { ...from, severity: "High" as const, awareAt: AWARE - 5 * H, restricted: true, leadId: "ana", ledIds: ["ana"] }; const own = made(x, [rule("NR-1")]); const hand = { ...own[0], id: "INC-7.n9", ruleId: undefined, hours: null, dueAt: NOW + H, status: "Due" } as unknown as IncidentNotice;
    const to = { x: { ...into, severity: "Low" as const }, notices: made(into, [rule("NR-1")]), decisions: [] }; const got = mergeInto(to, { x, notices: [...own, hand] }, [rule("NR-1")], NOW);
    expect(got.x).toMatchObject({ id: "INC-4", severity: "High", personalData: "yes", awareAt: AWARE - 5 * H }); expect(got.x.ledIds).toContain("ana"); expect(got.notices.map((n) => [n.incidentId, n.ruleId ?? "-", n.dueAt])).toEqual([["INC-4", "NR-1", AWARE + 67 * H], ["INC-4", "-", NOW + H]]); expect(new Set(got.notices.map((n) => n.id)).size).toBe(2);
    const said = JSON.stringify(got.told); expect(said).not.toContain("INC-7"); expect(got.told.map((t) => t.code)).toEqual(expect.arrayContaining(["merged.in", "personal-data.changed", "severity.changed", "aware.changed", "notice.added"])); expect(mergeInto(to, { x: { ...x, restricted: false }, notices: [] }, [], NOW).told[0].text).toContain("INC-7");
  });
  it("a notice of the same rule covers it only when it was sent or is due no later", () => {
    const [n] = made(into, [rule("NR-1")]), [f] = made(from, [rule("NR-1", { hours: 24 })]); expect(carryNotices(into, [n], [f]).add).toHaveLength(1); expect(carryNotices(into, [{ ...n, status: "Sent" }], [f]).add).toEqual([]); expect(carryNotices(into, [{ ...n, dueAt: f.dueAt }], [f]).add).toEqual([]); expect(carryNotices(into, [], [{ ...f, status: "Not needed" }]).add).toEqual([]);
  });
});

describe("records", () => {
  it("a follow-up is not named on the incident it follows: it can be restricted", () => { expect(JSON.stringify(TELL.followedUp("INC-7"))).not.toMatch(/INC-(?!7)/); });
  it("is stored so that release 0.9.0 can list it, without what it is about, and reads back as it was", () => {
    const x = inc({ status: "Closed", title: "Payroll laptop stolen", restricted: true, outcome: "The laptop was found", outcomeKind: "Resolved", closedAt: NOW, closedBy: "Casey Morgan", closedById: "casey" }); const row = storedIncident(x); expect(isOldRow(row)).toBe(false); expect(asIncident(row)).toEqual(x);
    const old = { summary: row.summary, started: row.started, startedBy: row.startedBy, closedBy: row.closedBy ?? "", outcome: row.outcome ?? "" }; expect(old).toEqual({ summary: "INC-7", started: "2027-01-10 02:00 UTC", startedBy: "", closedBy: "", outcome: "" }); expect(new Date(row.deadline as number).getTime()).toBe(AWARE + 48 * H);
  });
});
