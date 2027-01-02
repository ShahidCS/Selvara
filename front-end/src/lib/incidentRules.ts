/* Incidents: the company's notification rules, the notices they create, and the deadlines (docs/security/SOD_MATRIX.md section 41; draft for
   compliance review). A rule is the company's own and has an effect only once a second person confirmed it. The templates are examples from public
   law: Selvara never says that one applies to a company. Nothing here sends anything: people send a notice themselves and record it. Pure. */
import { childNo, hasLed, incNoticeId, isFinal, isHandler, isManager, isOldRow, ledText, asIncident, frozenBlock, nextChildNo, opensIncidents, pastBlock, reasonText, textBlock, LIMITS, SEVERITIES,
  type BreachOutcome, type Ctx, type Incident, type IncidentDecision, type IncidentNotice, type NoticeSend, type Person, type Recipient, type Severity } from "./incidents";
import { decidesKind, type DutyMember } from "./incidentDecision";
import type { Tier } from "./governance";
import { RULE_KIND } from "./incidentKinds";
import { INCIDENT_NOTICE_H } from "./rulesWs";

export const HOUR = 3600_000, DAY = 24 * HOUR;
export const RECIPIENTS: readonly Recipient[] = ["authority", "people", "customers", "other"];
export const RECIPIENT_LABEL: Record<Recipient, string> = { authority: "Authority", people: "Affected people", customers: "Customers", other: "Somebody else" };

/* ---------- rules ---------- */
export type RuleStatus = "Draft" | "Waiting for confirmation" | "In force" | "Retired";
export const RULE_STATUSES: readonly RuleStatus[] = ["Draft", "Waiting for confirmation", "In force", "Retired"];
export interface RuleContent { name: string; recipient: Recipient; recipientName: string; /** null: no fixed time */ hours: number | null; /** applies when personal data is, or may be, involved */ personalData: boolean; /** and from this severity */ minSeverity: Severity | null; source: string }
/** The next version while the one in force stays. */
export interface RuleDraft extends RuleContent { status: "Draft" | "Waiting for confirmation" }
/** `editors`: who wrote or changed the version that is not confirmed yet (ids): none of them confirms it. */
export interface IncidentRule extends RuleContent { id: string; status: RuleStatus; version: number; draft?: RuleDraft | null; editors: string[]; confirmedBy?: string; confirmedById?: string; confirmedAt?: number; /** a request to retire it waits */ retiring?: boolean }
export const RULE_ID = /^NR-\d{1,5}$/;
export const RULES_MAX = 50;
/** The rule every company starts with: the breach notice of the standard terms. It is not stored until somebody changes or retires it. */
export const START_RULE: IncidentRule = { id: "NR-0", name: "Customer breach notice", recipient: "customers", recipientName: "Customers", hours: INCIDENT_NOTICE_H, personalData: true, minSeverity: "High",
  source: "Standard terms, Breach notification", status: "In force", version: 1, editors: [] };
/** The company's rules with the starting one, which a stored NR-0 replaces. */
export const rulesOf = (stored: readonly IncidentRule[]): IncidentRule[] => (stored.some((r) => r.id === START_RULE.id) ? [...stored] : [{ ...START_RULE, editors: [] }, ...stored]);
export const rulesInForce = (rules: readonly IncidentRule[]): IncidentRule[] => rules.filter((r) => r.status === "In force");
export const ruleLimitBlock = (rules: readonly Pick<IncidentRule, "status">[]): string | null => (rules.filter((r) => r.status !== "Retired").length >= RULES_MAX ? `At most ${RULES_MAX} notification rules. Retire one first.` : null);
export const ruleEditBlock = (role: string): string | null => (opensIncidents(role) ? null : "Only a Company Admin or a Process Owner can change notification rules.");
export const RULE_HOURS_MAX = 8760;
export function ruleInputBlock(f: Partial<Record<keyof RuleContent, unknown>>): string | null {
  const bad = textBlock("A name", f.name, LIMITS.noticeName) ?? ((RECIPIENTS as readonly unknown[]).includes(f.recipient) ? null : "Choose who is told.") ?? textBlock("The name of who is told", f.recipientName, { min: 2, max: 160 }); if (bad) return bad;
  if (f.hours !== null && !(Number.isInteger(f.hours) && (f.hours as number) >= 1 && (f.hours as number) <= RULE_HOURS_MAX)) return `Hours: a whole number from 1 to ${RULE_HOURS_MAX}, or no fixed time.`;
  if (f.minSeverity !== null && !(SEVERITIES as readonly unknown[]).includes(f.minSeverity)) return "Choose a severity, or none.";
  if (typeof f.personalData !== "boolean") return "Say whether the rule is about personal data.";
  if (!f.personalData && f.minSeverity === null) return "Say when the rule applies: for personal data, from a severity, or both.";
  return textBlock("The source of the rule", f.source, LIMITS.source);
}
/** A new rule, as its first draft. */
export const newRule = (id: string, c: RuleContent, byId: string): IncidentRule => ({ id, ...ruleContent(c), status: "Draft", version: 1, editors: [byId] });
const CONTENT: readonly (keyof RuleContent)[] = ["name", "recipient", "recipientName", "hours", "personalData", "minSeverity", "source"];
export const ruleContent = (r: RuleContent): RuleContent => Object.fromEntries(CONTENT.map((k) => [k, r[k]])) as unknown as RuleContent;
export const sameRule = (a: RuleContent, b: RuleContent): boolean => CONTENT.every((k) => a[k] === b[k]);
const waiting = (r: IncidentRule) => r.status === "Waiting for confirmation" || r.draft?.status === "Waiting for confirmation" || !!r.retiring;
export const RULE_WAITING = "This rule waits for confirmation. Withdraw the request before you change it.";
/** Why a rule cannot be changed, submitted or retired now. */
export const ruleChangeBlock = (role: string, r: IncidentRule): string | null => ruleEditBlock(role) ?? (r.status === "Retired" ? "This rule is retired. Write a new one instead." : waiting(r) ? RULE_WAITING : null);
/** The rule with new content: a rule in force keeps its version, and the change is its next draft. */
export function editRule(r: IncidentRule, c: RuleContent, byId: string): IncidentRule {
  const fresh = r.status === "In force" && !r.draft; const editors = [...new Set([...(fresh ? [] : r.editors), byId])];
  return r.status === "In force" ? { ...r, draft: { ...ruleContent(c), status: "Draft" }, editors } : { ...r, ...ruleContent(c), status: "Draft", editors };
}
export const submitRuleBlock = (role: string, r: IncidentRule): string | null => ruleChangeBlock(role, r) ?? (r.status === "Draft" ? null : !r.draft ? "Nothing changed since this rule was confirmed." : sameRule(r, r.draft) ? "The draft is the same as the rule in force." : null);
export const submitRule = (r: IncidentRule): IncidentRule => (r.status === "Draft" ? { ...r, status: "Waiting for confirmation" } : r.draft ? { ...r, draft: { ...r.draft, status: "Waiting for confirmation" } } : r);
export const retireRuleBlock = (role: string, r: IncidentRule): string | null => ruleChangeBlock(role, r) ?? (r.status === "Draft" ? "This rule was never in force: discard the draft instead." : null);
/** Why this person cannot confirm the version (the engine checks their role): nobody confirms what they wrote or asked for. */
export const ruleConfirmBlock = (id: string, r: Pick<IncidentRule, "editors">, requesterId?: string): string | null => (r.editors.includes(id) || requesterId === id ? "You wrote, changed or submitted this version, so somebody else confirms it." : null);
export const RULE_APPROVERS: readonly string[] = ["admin"];
/** Who confirms a rule, by plan. */
export const RULE_WHO: Record<Tier, string> = { standard: "a Company Admin", regulated: "a Compliance Lead" };
/** Who may confirm this version now: by plan, and nobody who wrote or asked for it. */
export const ruleDeciders = (members: readonly DutyMember[], r: Pick<IncidentRule, "editors">, tier: Tier, requesterId: string): { id: string; name: string }[] =>
  members.filter((m) => m.active && decidesKind(m, RULE_KIND, RULE_APPROVERS, tier) && !ruleConfirmBlock(m.id, r, requesterId)).map((m) => ({ id: m.id, name: m.name }));
export const noRuleDecider = (tier: Tier): string => `Nobody else could confirm this: it needs ${RULE_WHO[tier]} who did not write, change or submit this version. ${tier === "regulated" ? "Give a colleague the Compliance Lead duty in Team & Rules › Duties." : "Invite another Company Admin in Team & Rules."}`;
/** Why this person cannot confirm or reject it, or null. */
export const ruleDecideBlock = (m: Pick<DutyMember, "id" | "role" | "duties">, r: Pick<IncidentRule, "editors">, tier: Tier, requesterId: string): string | null =>
  ruleConfirmBlock(m.id, r, requesterId) ?? (decidesKind(m, RULE_KIND, RULE_APPROVERS, tier) ? null : `Only ${RULE_WHO[tier]} confirms a notification rule${tier === "regulated" ? " on the Regulated plan" : ""}.`);
/** Throwing a draft away. What was in force stays. */
export const discardRuleBlock = (role: string, r: IncidentRule): string | null => ruleChangeBlock(role, r) ?? (r.status === "Draft" || r.draft ? null : "There is no draft to discard.");
/** The rule without its draft; null: it was never in force, so the whole record is removed. */
export const discardRule = (r: IncidentRule): IncidentRule | null => (r.status === "Draft" ? null : { ...r, draft: null, editors: [] });
/** The waiting version comes into force. */
export function confirmRule(r: IncidentRule, by: { id: string; name: string }, at: number): IncidentRule {
  const next = r.draft ? ruleContent(r.draft) : ruleContent(r);
  return { ...r, ...next, status: "In force", version: r.status === "In force" ? r.version + 1 : r.version, draft: null, editors: [], confirmedBy: by.name, confirmedById: by.id, confirmedAt: at };
}
export const retireRule = (r: IncidentRule, by: { id: string; name: string }, at: number): IncidentRule => ({ ...r, status: "Retired", draft: null, editors: [], retiring: false, confirmedBy: by.name, confirmedById: by.id, confirmedAt: at });
/** The request was rejected, withdrawn or ran out: the version is a draft again and the one in force stays. */
export const returnRule = (r: IncidentRule): IncidentRule => ({ ...r, status: r.status === "Waiting for confirmation" ? "Draft" : r.status, retiring: false, ...(r.draft ? { draft: { ...r.draft, status: "Draft" as const } } : {}) });
/** "72 hours", "60 days", "No fixed time". */
export const hoursText = (h: number | null): string => (h === null ? "No fixed time" : h >= 168 && h % 24 === 0 ? `${h / 24} days` : `${h} ${h === 1 ? "hour" : "hours"}`);
/** When a rule applies, in words. */
export const ruleWhen = (r: Pick<RuleContent, "personalData" | "minSeverity">): string => [r.personalData ? "personal data is or may be involved" : "", r.minSeverity ? (r.minSeverity === "Critical" ? "the severity is Critical" : `the severity is ${r.minSeverity} or higher`) : ""].filter(Boolean).join(", or ");
export const RULES_NOTE = "These are your company's own rules. Selvara reminds you of them and does not send any notice. Have your legal team check every rule.";
/** What the rules page says of the reminders (docs/security/EXCEPTIONS.md EX-11). */
export const REMINDER_NOTE = "Reminders are worked out when somebody opens Incidents or My Work, and once a day by a scheduled check. If nobody opens Selvara, a reminder can come up to a day late, so do not rely on reminders alone for a short deadline.";

/* ---------- templates ---------- */
export const TEMPLATE_NOTE = "Example. Have your legal team check it before you use it.";
export interface RuleTemplate extends RuleContent { id: string; /** what the source says, in a sentence */ about: string }
const T = (id: string, name: string, recipient: Recipient, recipientName: string, hours: number | null, personalData: boolean, minSeverity: Severity | null, source: string, about: string): RuleTemplate => ({ id, name, recipient, recipientName, hours, personalData, minSeverity, source, about });
export const RULE_TEMPLATES: readonly RuleTemplate[] = [
  T("eu-gdpr-33", "EU GDPR: tell the supervisory authority", "authority", "Supervisory authority", 72, true, null, "EU GDPR, Article 33(1)", "Without undue delay and, where feasible, within 72 hours after becoming aware of the breach."),
  T("eu-gdpr-34", "EU GDPR: tell the affected people", "people", "Affected people", null, true, null, "EU GDPR, Article 34", "Without undue delay when the breach is likely to result in a high risk for them. The law gives no number of hours."),
  T("uk-gdpr-33", "UK GDPR: tell the ICO", "authority", "Information Commissioner's Office (ICO)", 72, true, null, "UK GDPR, Article 33", "Without undue delay and, where feasible, within 72 hours after becoming aware of the breach."),
  T("nis2-early", "NIS2: early warning", "authority", "CSIRT or competent authority", 24, false, "High", "NIS2 Directive (EU) 2022/2555, Article 23", "An early warning within 24 hours of becoming aware of a significant incident. National law sets the details."),
  T("nis2-notification", "NIS2: incident notification", "authority", "CSIRT or competent authority", 72, false, "High", "NIS2 Directive (EU) 2022/2555, Article 23", "An incident notification within 72 hours of becoming aware of a significant incident. National law sets the details."),
  T("dora-initial", "DORA: initial notification", "authority", "Competent financial authority", 24, false, "High", "DORA, Delegated Regulation (EU) 2025/301", "As early as possible after an incident is classified as major, and at the latest 24 hours after becoming aware of it."),
  T("hipaa-individuals", "HIPAA: tell the affected people", "people", "Affected people", 60 * 24, true, null, "HIPAA, 45 CFR 164.404", "Without unreasonable delay and no later than 60 days after discovering a breach of unsecured protected health information."),
];
export const ruleTemplate = (id: string): RuleTemplate | null => RULE_TEMPLATES.find((t) => t.id === id) ?? null;

/* ---------- notices ---------- */
const rank = (s: Severity) => SEVERITIES.length - SEVERITIES.indexOf(s);
/** Whether a rule applies to an incident now, and whether only its personal data condition does. */
export function ruleMatch(r: Pick<RuleContent, "personalData" | "minSeverity">, x: Pick<Incident, "personalData" | "severity">): { applies: boolean; byData: boolean } {
  const severe = !!r.minSeverity && !!x.severity && rank(x.severity) >= rank(r.minSeverity); const data = r.personalData && x.personalData !== "no";
  return { applies: severe || data, byData: data && !severe };
}
export const isOpenNotice = (n: Pick<IncidentNotice, "status">): boolean => n.status === "Waiting for decision" || n.status === "Due";
/** What changes: notices to add and notices to store again (the same ids). */
export interface NoticeChange { add: IncidentNotice[]; update: IncidentNotice[] }
export const noChange = (c: NoticeChange): boolean => !c.add.length && !c.update.length;
/** The notices after a change, in their order. */
export const withChange = (notices: readonly IncidentNotice[], c: NoticeChange): IncidentNotice[] => [...notices.map((n) => c.update.find((u) => u.id === n.id) ?? n), ...c.add];
/** The notices the rules in force ask for now. Call it when a report says that personal data was involved (owner decision 83: its deadlines show at once),
 *  when triage starts, and when the severity, the personal data answer or the decision changes. Any other report waits for triage.
 *  A rule creates one notice per incident: later changes of the rule never change it. A notice only personal data asks for waits for the breach
 *  decision (`decision`: the one in force) with its deadline running; once the severity asks for it too, it is due, also when it was settled before. */
export function noticesFor(x: Incident, rules: readonly IncidentRule[], notices: readonly IncidentNotice[], now: number, decision: Pick<IncidentDecision, "id" | "outcome"> | null = null): NoticeChange {
  const out: NoticeChange = { add: [], update: [] }; if ((x.status === "Reported" && x.personalData !== "yes") || isFinal(x.status)) return out;
  let n = nextChildNo(notices);
  for (const r of rulesInForce(rules)) {
    const m = ruleMatch(r, x); if (!m.applies) continue;
    const has = notices.find((k) => k.ruleId === r.id);
    if (has) { if (has.byData && !m.byData && has.status !== "Sent") out.update.push({ ...again(has, x.awareAt), byData: false }); continue; }
    const asked = !!decision && (r.recipient !== "other" || r.personalData) && tells(decision.outcome, r.recipient);
    if (m.byData && decision && !tells(decision.outcome, r.recipient)) continue; // settled: it is no breach, or nobody of this kind is told
    out.add.push({ id: incNoticeId(x.id, n++), incidentId: x.id, ruleId: r.id, recipient: r.recipient, name: r.name, hours: r.hours, source: r.source, dueAt: r.hours === null ? null : x.awareAt + r.hours * HOUR,
      status: m.byData && !decision ? "Waiting for decision" : "Due", byData: m.byData, ...(r.personalData ? { data: true as const } : {}), ...(asked ? { requiredBy: decision.id } : {}), createdAt: now, notified: {}, sends: [] });
  }
  // the answer "no personal data" was wrong: what a rule about personal data asked for runs again, also when its rule was retired or changed meanwhile, or somebody set it aside
  if (!decision && x.personalData !== "no") for (const k of notices) if ((k.byData || k.data) && k.status === "Not needed" && !out.update.some((u) => u.id === k.id)) out.update.push({ ...again(k, x.awareAt), status: "Waiting for decision", byData: true });
  return out;
}
const OPEN = { status: "Due" as const, waivedWhy: null, waivedBy: null, waivedById: null, waivedAt: null };
/** When a notice is due, for this time of awareness. A date set by hand stays. */
const dueFrom = (n: Pick<IncidentNotice, "hours" | "dueAt">, awareAt: number): number | null => (n.hours === null ? n.dueAt : awareAt + n.hours * HOUR);
/** An open notice, due. One that was not needed counts again from the time of awareness as it is now, and its reminders start again. */
const again = (n: IncidentNotice, awareAt: number): IncidentNotice => ({ ...n, ...OPEN, ...(n.status === "Not needed" ? { dueAt: dueFrom(n, awareAt), notified: {} } : {}) });
/** Whether a sent notice was about a breach of personal data: its rule is, or a breach decision asked for it. Another law's notice to the same authority is not. */
const forBreach = (n: IncidentNotice): boolean => n.byData || !!n.data || !!n.byDecision || !!n.requiredBy;
/** Whether a decision says to tell this kind of recipient. A rule about somebody else counts for every breach. */
export const tells = (o: BreachOutcome, r: Recipient): boolean => o.breach && (r === "other" || o[r]);
const waive = (n: IncidentNotice, why: string, by: { id: string; name: string } | null, at: number): IncidentNotice => ({ ...n, status: "Not needed", requiredBy: null, waivedWhy: why, waivedBy: by?.name ?? null, waivedById: by?.id ?? null, waivedAt: at });
/** What a breach decision does to the notices. Waiting ones become due or not needed, by recipient; what an earlier decision settled is settled again.
 *  A notice the severity or a person asked for stays due. When the decision says to tell somebody, every open notice to them, and every one of a rule
 *  about personal data that was set aside, is needed until a new decision (somebody else than these three: only the rules about personal data); when none
 *  is open and none about personal data was sent, one a manager set aside is due again, or else one is added without a deadline.
 *  Sent notices never change. */
export function applyDecision(x: Pick<Incident, "id" | "awareAt">, notices: readonly IncidentNotice[], o: BreachOutcome, decisionId: string, by: { id: string; name: string }, at: number): NoticeChange {
  const out: NoticeChange = { add: [], update: [] };
  for (const n of notices) {
    if (n.status === "Sent") continue;
    const settled = n.byData || !!n.byDecision; // only the decision settles it
    if (tells(o, n.recipient)) { if (settled || n.data || (n.status === "Due" && n.recipient !== "other")) out.update.push({ ...again(n, x.awareAt), requiredBy: decisionId }); }
    else if (settled && n.status !== "Not needed") out.update.push(waive(n, o.breach ? `The breach decision ${decisionId} does not ask for it.` : `Decided: not a personal data breach (${decisionId}).`, by, at));
    else if (n.status === "Due" && n.requiredBy) out.update.push({ ...n, requiredBy: null });
  }
  let no = nextChildNo(notices);
  for (const r of ["authority", "people", "customers"] as const) {
    const to = withChange(notices, out).filter((n) => n.recipient === r); if (!tells(o, r) || to.some((n) => isOpenNotice(n) || (n.status === "Sent" && forBreach(n)))) continue;
    const aside = to.filter((n) => n.status === "Not needed"); if (aside.length) { out.update.push(...aside.map((n) => ({ ...again(n, x.awareAt), requiredBy: decisionId }))); continue; }
    out.add.push({ id: incNoticeId(x.id, no++), incidentId: x.id, recipient: r, name: `Tell ${r === "authority" ? "the authority" : r === "people" ? "the affected people" : "customers"}`, hours: null, source: `Breach decision ${decisionId}`, dueAt: null,
      status: "Due", byData: false, byDecision: true, requiredBy: decisionId, createdAt: at, notified: {}, sends: [] });
  }
  return out;
}
/** The answer "no personal data" in triage: the notices only personal data asked for are not needed. */
export const settleNoData = (notices: readonly IncidentNotice[], by: { id: string; name: string }, at: number): NoticeChange =>
  ({ add: [], update: notices.filter((n) => n.status === "Waiting for decision").map((n) => waive(n, "No personal data was involved.", by, at)) });
/** The incident was merged or is not an incident: what was still open is not needed. */
export const settleEnded = (notices: readonly IncidentNotice[], end: { mergedInto: string } | "Not an incident", by: { id: string; name: string }, at: number): NoticeChange =>
  ({ add: [], update: notices.filter(isOpenNotice).map((n) => waive(n, end === "Not an incident" ? "It was not an incident." : `Merged into ${end.mergedInto}.`, by, at)) });
/** The company became aware at another time: the deadlines counted from it move. Reminders of the open ones start again, and whether a sent one was late
 *  is worked out again, so a late notice never reads as sent in time. */
export const moveDeadlines = (notices: readonly IncidentNotice[], awareAt: number): NoticeChange =>
  ({ add: [], update: notices.filter((n) => (isOpenNotice(n) || (n.status === "Sent" && n.sends.length > 0)) && dueFrom(n, awareAt) !== n.dueAt).map((n) => { const dueAt = dueFrom(n, awareAt)!;
    return n.status === "Sent" ? { ...n, dueAt, sends: n.sends.map((s, i) => (i ? s : { ...s, late: s.sentAt > dueAt })) } : { ...n, dueAt, notified: {} }; }) });
/** The open notices of an incident that is merged into this one, as new notices here, unless one here covers them: the same rule's, sent or due no later.
 *  `notices`: this incident's, after its rules were asked with what it takes over. */
export function carryNotices(x: Pick<Incident, "id" | "awareAt">, notices: readonly IncidentNotice[], from: readonly IncidentNotice[]): NoticeChange {
  const out: NoticeChange = { add: [], update: [] }; let no = nextChildNo(notices);
  for (const n of from.filter(isOpenNotice)) {
    const dueAt = dueFrom(n, x.awareAt); const covers = (k: IncidentNotice) => !!n.ruleId && k.ruleId === n.ruleId && (k.status === "Sent" || (isOpenNotice(k) && (dueAt === null || (k.dueAt !== null && k.dueAt <= dueAt))));
    if (!notices.some(covers)) out.add.push({ ...n, id: incNoticeId(x.id, no++), incidentId: x.id, dueAt, requiredBy: null, notified: dueAt === n.dueAt ? n.notified : {} });
  }
  return out;
}
/** The 48-hour customer notice of an old open incident, until a stored notice takes its place (the first write stores it). */
export function legacyNotice(d: Record<string, unknown>): IncidentNotice | null {
  const x = asIncident(d); if (!isOldRow(d) || isFinal(x.status) || x.legacyDeadline === undefined) return null;
  return { id: incNoticeId(x.id, 1), incidentId: x.id, ruleId: START_RULE.id, recipient: "customers", name: START_RULE.name, hours: START_RULE.hours, source: START_RULE.source, dueAt: x.legacyDeadline, status: "Waiting for decision", byData: true, data: true, createdAt: x.reportedAt, notified: {}, sends: [] };
}
/** An incident's notices as everybody reads them: the stored ones, or an old open row's own. `d`: the stored row. */
export const noticesOf = (d: Record<string, unknown>, stored: readonly IncidentNotice[]): IncidentNotice[] => { const old = stored.length ? null : legacyNotice(d); return old ? [old] : [...stored].sort((a, b) => childNo(a.id) - childNo(b.id)); };

/** Adding a notice by hand: handlers, from Triage on. `dueAt`: a date, or null for none. */
export interface NoticeInput { recipient: Recipient; name: string; hours: number | null; dueAt: number | null; source: string }
export function addNoticeBlock(p: Person, x: Incident, f: Partial<Record<keyof NoticeInput, unknown>>, c: Ctx = {}): string | null {
  const no = (isHandler(p, x) ? frozenBlock(x, c) : "Only the incident's lead, a Company Admin or a Process Owner can add a notice.") ?? (x.status === "Reported" ? "Start the triage first." : null); if (no) return no;
  const bad = ((RECIPIENTS as readonly unknown[]).includes(f.recipient) ? null : "Choose who is told.") ?? textBlock("A name", f.name, LIMITS.noticeName); if (bad) return bad;
  if (f.hours != null && !(Number.isInteger(f.hours) && (f.hours as number) >= 1 && (f.hours as number) <= RULE_HOURS_MAX)) return `Hours: a whole number from 1 to ${RULE_HOURS_MAX}.`;
  if (f.dueAt != null && (typeof f.dueAt !== "number" || !Number.isFinite(f.dueAt) || f.dueAt < x.awareAt)) return "The deadline: a date and time after you became aware of the incident.";
  if (typeof f.dueAt === "number" && f.dueAt > x.awareAt + RULE_HOURS_MAX * HOUR) return `The deadline: at most ${RULE_HOURS_MAX / 24} days after you became aware of the incident.`;
  return f.hours != null && f.dueAt != null ? "Give a number of hours or a date, not both." : textBlock("The source", f.source, LIMITS.source);
}
export const newNotice = (x: Incident, notices: readonly IncidentNotice[], f: NoticeInput, now: number, commitmentId?: string): IncidentNotice => ({ id: incNoticeId(x.id, nextChildNo(notices)), incidentId: x.id, ...(commitmentId ? { commitmentId } : {}),
  recipient: f.recipient, name: f.name.trim(), hours: f.hours, source: f.source.trim(), dueAt: f.hours !== null ? x.awareAt + f.hours * HOUR : f.dueAt, status: "Due", byData: false, createdAt: now, notified: {}, sends: [] });
/** The hours a contract's text names ("within 24 hours", "3 days"), or null. */
export function hoursInText(s: string): number | null {
  const m = /(\d{1,4}(?:\.\d+)?)\s*(hours?|hrs?|h\b|(?:business |working )?days?|d\b)/i.exec(s); if (!m) return null;
  const h = Math.round(Number(m[1]) * (/^h/i.test(m[2]) ? 1 : 24)); return h >= 1 && h <= RULE_HOURS_MAX ? h : null;
}
export const SEND_CHANNELS = ["Online form", "Email", "Letter", "Phone", "Meeting", "Other"] as const;
export const SEND_NOTE = "Selvara does not send notices. Send it yourself, then record here when and how you did it.";
export interface SendInput { sentAt: number; channel: string; reference: string; note: string; evidenceId?: string }
/** Recording that a notice was sent: a handler, also before the triage and while the breach decision is missing (a missing step never stops a notice). */
export function sendBlock(p: Person, x: Incident, n: IncidentNotice, f: Partial<Record<keyof SendInput, unknown>> | undefined, now: number, c: Ctx = {}): string | null {
  const no = isHandler(p, x) ? frozenBlock(x, c) : "Only the incident's lead, a Company Admin or a Process Owner can record a notice as sent."; if (no) return no;
  if (n.status === "Not needed") return "This notice is not needed. Add a notice by hand if you sent one.";
  if (!f) return null;
  return pastBlock("The time it was sent", f.sentAt, now, { at: x.awareAt, what: "the time you became aware of the incident" }) ?? textBlock("How it was sent", f.channel, LIMITS.channel) ?? textBlock("The reference", f.reference ?? "", LIMITS.reference) ?? textBlock("The note", f.note ?? "", LIMITS.sendNote)
    ?? (f.evidenceId === undefined || (typeof f.evidenceId === "string" && f.evidenceId) ? null : "Choose an evidence record, or none.");
}
/** The notice with one more sending. Only the first can be late: what follows adds to it. */
export const recordSend = (n: IncidentNotice, f: SendInput, by: { id: string; name: string }, now: number): IncidentNotice => ({ ...n, status: "Sent", sends: [...n.sends, { at: now, sentAt: f.sentAt, channel: f.channel.trim(), reference: f.reference.trim(), note: f.note.trim(),
  ...(f.evidenceId ? { evidenceId: f.evidenceId } : {}), byId: by.id, by: by.name, late: !n.sends.length && n.dueAt !== null && f.sentAt > n.dueAt } satisfies NoticeSend] });
export const sentLate = (n: Pick<IncidentNotice, "sends">): boolean => n.sends.some((s) => s.late);
/** Recording a notice as not needed: a manager who never led the incident, with a reason; never one the breach decision settles or asks for, nor one of a rule
 *  about personal data before the decision (`decided`: there is one), also when the severity asks for it too. Unless another notice to the same
 *  recipient does what the decision asks (two authorities' rules, and only one of them applies): one of a confirmed rule, or one that was sent, never
 *  one somebody just added. "Somebody else" is not one recipient, so there it never counts. `others`: every notice of the incident. */
export function waiveBlock(p: Person, x: Incident, n: IncidentNotice, why: string | undefined, c: Ctx & { decided?: boolean; others?: readonly IncidentNotice[] } = {}): string | null {
  const no = !isManager(p, x) ? "Only a Company Admin or a Process Owner can record that a notice is not needed." : hasLed(p, x) ? `${ledText(p, x).replace(/^y/, "Y")}, so another Company Admin or Process Owner decides that a notice is not needed.` : frozenBlock(x, c); if (no) return no;
  if (n.status === "Waiting for decision" || (n.status === "Due" && n.data && x.personalData !== "no" && !c.decided)) return "The breach decision settles this notice.";
  if (n.status !== "Due") return n.status === "Sent" ? "This notice was already sent." : "This notice is already recorded as not needed.";
  const other = n.recipient !== "other" && (c.others ?? []).some((k) => k.id !== n.id && k.recipient === n.recipient && ((k.status === "Due" && !!k.requiredBy && !!k.ruleId) || (k.status === "Sent" && (forBreach(k) || !k.ruleId))));
  return n.requiredBy && !other ? "The breach decision asks for this notice. Only a new decision changes that." : why === undefined ? null : reasonText(why);
}
export const waiveNotice = (n: IncidentNotice, why: string, by: { id: string; name: string }, at: number): IncidentNotice => waive(n, why.trim(), by, at);

/* ---------- deadlines and reminders ---------- */
export type Stage = "half" | "threeQuarters" | "overdue" | "daily";
/** When the time of a notice began: when the company became aware, or when a date was set by hand. */
const startOf = (n: IncidentNotice) => (n.hours !== null ? n.dueAt! - n.hours * HOUR : n.createdAt);
/** The days between two moments, by the calendar (UTC). A daily run is some seconds earlier or later than the day before, so a reminder counts days, not hours. */
const daysFrom = (a: number, b: number): number => Math.floor(b / DAY) - Math.floor(a / DAY);
/** How much of a notice's time is gone: 0.5 is half. */
const goneOf = (n: IncidentNotice, now: number): number => { const start = startOf(n); return n.dueAt! > start ? (now - start) / (n.dueAt! - start) : 1; };
/** The reminder that is due now and was not given yet, the latest one only: half of the time gone, three quarters, overdue, then once on each day. */
export function stageDue(n: IncidentNotice, now: number): Stage | null {
  if (!isOpenNotice(n) || n.dueAt === null) return null;
  const s = n.notified ?? {};
  if (now >= n.dueAt) return s.overdue === undefined ? "overdue" : daysFrom(Math.max(s.overdue, s.daily ?? 0), now) >= 1 ? "daily" : null;
  const gone = goneOf(n, now);
  return gone >= 0.75 ? (s.threeQuarters === undefined ? "threeQuarters" : null) : gone >= 0.5 && s.half === undefined && s.threeQuarters === undefined ? "half" : null;
}
/** The stamp of a reminder that was given: the earlier ones are never given after it. */
export const stampStage = (n: IncidentNotice, stage: Stage, now: number): IncidentNotice => ({ ...n, notified: { ...n.notified, [stage]: now } });
/** When the next reminder of a notice comes (the sweep's own filter reads the deadline itself). */
export const nearestDue = (notices: readonly IncidentNotice[]): number | null => notices.reduce<number | null>((m, n) => (isOpenNotice(n) && n.dueAt !== null && (m === null || n.dueAt < m) ? n.dueAt : m), null);
/** A report that waits for triage: after a day, then every week; every day when it says that personal data was involved, because its deadlines run. */
export const TRIAGE_WAIT = DAY, TRIAGE_AGAIN_DAYS = 7;
/** When somebody was last told that a report waits: by its own reminder, or by a deadline's, which says it too. That one's time is on the notice, so the
 *  incident itself does not change and nobody who has it open is refused. */
const lastSaid = (x: Incident, notices: readonly Pick<IncidentNotice, "notified">[]): number => Math.max(x.notified?.triage ?? -Infinity, ...notices.flatMap((n) => Object.values(n.notified ?? {})));
/** `notices`: the report's own. Without them the answer can be yes although a deadline's reminder said it already. */
export const triageReminderDue = (x: Incident, now: number, notices: readonly Pick<IncidentNotice, "notified">[] = []): boolean => {
  if (x.status !== "Reported" || now - x.reportedAt <= TRIAGE_WAIT) return false; const last = lastSaid(x, notices); return last === -Infinity || daysFrom(last, now) >= (x.personalData === "yes" ? 1 : TRIAGE_AGAIN_DAYS);
};
/** How many other notices of a report nobody triaged are past half of their time: its reminder names one notice and counts these. 0 after the triage. */
export const alsoPressing = (x: Pick<Incident, "status">, notices: readonly IncidentNotice[], n: Pick<IncidentNotice, "id">, now: number): number => (x.status === "Reported" ? notices.filter((k) => k.id !== n.id && isOpenNotice(k) && k.dueAt !== null && goneOf(k, now) >= 0.5).length : 0);
/** One message: the notice it names, the notices it stands for, and how many others are pressing. */
export interface Reminder { n: IncidentNotice; stage: Stage; about: IncidentNotice[]; more: number }
/** The reminders one incident is due now. `stages`: each is stamped and written on the timeline. `messages`: what people are told: one for each notice, but one
 *  only, about the most urgent, for a report nobody triaged, so many reports cannot hide the incidents somebody works on. It says that nobody started the
 *  triage and goes to everybody a triage reminder goes to, so it takes that one's place on the same day. `waits`: the report's own reminder is due. */
export function dueReminders(x: Incident, notices: readonly IncidentNotice[], now: number): { stages: { n: IncidentNotice; stage: Stage }[]; messages: Reminder[]; waits: boolean } {
  const stages = notices.flatMap((n) => { const stage = stageDue(n, now); return stage ? [{ n, stage }] : []; });
  if (x.status !== "Reported" || !stages.length) return { stages, messages: stages.map((s) => ({ ...s, about: [s.n], more: 0 })), waits: triageReminderDue(x, now, notices) };
  const first = stages.reduce((a, b) => (b.n.dueAt! < a.n.dueAt! ? b : a)); return { stages, messages: [{ ...first, about: stages.map((s) => s.n), more: alsoPressing(x, notices, first.n, now) }], waits: false };
}
/** Who a deadline reminder goes to, by id: the lead, every Company Admin, the Process Owners who see the incident, and while it waits for the breach
 *  decision the people who make it. `sees`: seesIncident. */
export const remindedOf = (x: Incident, members: readonly { id: string; role: string }[], n: Pick<IncidentNotice, "status">, deciderIds: readonly string[], sees: (m: { id: string; role: string }) => boolean): string[] =>
  members.filter((m) => m.id === x.leadId || (opensIncidents(m.role) && sees(m)) || (n.status === "Waiting for decision" && deciderIds.includes(m.id))).map((m) => m.id);

const span = (ms: number): string => { const m = Math.max(1, Math.round(ms / 60_000)); if (m < 60) return `${m} ${m === 1 ? "minute" : "minutes"}`; const h = Math.floor(ms / HOUR); if (h < 48) return `${h} ${h === 1 ? "hour" : "hours"}`; return `${Math.floor(h / 24)} days`; };
/** "in 5 hours", "3 days ago". */
export const untilText = (dueAt: number, now: number): string => (dueAt > now ? `in ${span(dueAt - now)}` : `${span(now - dueAt)} ago`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "3 Jan 2027, 14:05 UTC": the same moment for everybody. */
export const momentText = (ms: number): string => { const d = new Date(ms); const two = (n: number) => String(n).padStart(2, "0"); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`; };
/** What the page says of a notice's deadline. */
export const dueTextOf = (n: IncidentNotice, now: number): string => (n.dueAt === null ? "No fixed time" : n.status === "Sent" ? (sentLate(n) ? `Sent late (due ${momentText(n.dueAt)})` : `Sent in time (due ${momentText(n.dueAt)})`)
  : !isOpenNotice(n) ? `Was due ${momentText(n.dueAt)}` : now >= n.dueAt ? `Overdue since ${momentText(n.dueAt)}` : `Due ${momentText(n.dueAt)} (${untilText(n.dueAt, now)})`);
