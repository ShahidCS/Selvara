/* The demonstration's incidents: the server's rules (lib/incident*.ts, shared word for word) over this tab's synthetic data, with the personas as the
   company's people and in-app notices kept in this tab. Nothing here runs in production, where server/ws/incidents.ts decides. Each operation checks
   its rule, changes the records, and writes one timeline entry and one audit entry per change, as the server does. A person is known by the id of
   their persona ("admin2"). The demonstration has no duties of its own, so DEMO_DUTIES says who holds the two that decide a breach. Loaded by
   services/incidents.ts, which the screens use. Contract: docs/security/SOD_MATRIX.md section 41 (draft for compliance review). */
import { approvals, requestApproval, sweepExpired, whyCannotApprove, type Approval } from "@/lib/approvals";
import { decideApproval, registerApprovalHandler } from "@/lib/approvalKit";
import { wsLog } from "@/lib/audit";
import { DATA } from "@/lib/data";
import { notifyDemo } from "@/lib/demoNotices";
import { tellDemo } from "@/lib/demoTell";
import { dutiesOf } from "@/lib/duties";
import { changeOf, DEFAULT_PLATFORM, labelOf, needsSecondAdmin, settingChangeBlock, settingDef, settingsEditor, SETTINGS_WHO, type Tier } from "@/lib/governance";
import { decisionRegister, incidentsData, incidentView, linkedIncidents, receiptView, REGISTER_PAGE,
  type BreachPayload, type ClosePayload, type Done, type IncidentAnswer, type IncidentOp, type IncidentsData, type LinkedIncident, type OpAnswer, type OpBodies, type OpenRequest, type ReportAnswer, type ReportBody, type RuleOp, type RuleOpBodies, type RulePayload } from "@/lib/incidentApi";
import { askAgainBlock, breachDeciders, breachForbid, BREACH_PENDING, BREACH_SETTING, breachSettingOf, confirmBlock, currentDecision, decideBlock, decidersToName, deciderIdsOf, decisionInputBlock, decisionMissing, firstDeciderBlock, lastDeciderBlock, mergeDeciderBlock, decidersUnaware, proposeDecision, recordDecision, type BreachDeciders, type BreachSetting, type DutyMember } from "@/lib/incidentDecision";
import { BREACH_KIND, BREACH_TTL_MS, breachTitle, CLOSE_KIND, CLOSE_TTL_MS, closeTitle, INCIDENT_APPROVALS, RULE_KIND, RULE_TTL_MS, ruleTitle } from "@/lib/incidentKinds";
import { addNoticeBlock, applyDecision, confirmRule, discardRule, discardRuleBlock, dueReminders, editRule, moveDeadlines, nearestDue, newNotice, newRule, noRuleDecider, noticesFor, noticesOf, recordSend, remindedOf, retireRule, retireRuleBlock, returnRule, RULE_APPROVERS, ruleChangeBlock, ruleContent, ruleDecideBlock, ruleDeciders,
  ruleEditBlock, ruleInputBlock, ruleLimitBlock, rulesOf, sendBlock, settleEnded, settleNoData, stampStage, submitRule, submitRuleBlock, waiveBlock, waiveNotice, withChange, type IncidentRule, type NoticeChange, type RuleContent } from "@/lib/incidentRules";
import { actionInputBlock, closeAskBlock, closeDecideBlock, closeForbid, closersOf, CLOSE_APPROVERS, incidentKpis, incidentRow, listFacts, noCloserFor, ownReport, ownReports, REVIEW_LABEL, reviewBlock, reviewInputBlock, type IncidentRow, type OwnIncidentReport, type ReviewField } from "@/lib/incidentSteps";
import { mergeInto } from "@/lib/incidentMerge";
import { auditAction, reporterText, REPORT_THANKS, SAY, TELL, type Told } from "@/lib/incidentTexts";
import { askedAgain, incidentWork, requestHidden, type IncidentFacts } from "@/lib/incidentWork";
import { asIncident, assessBlock, assessmentInputBlock, assessmentOpen, ASSESSMENT_LABEL, awareBlock, detailsInputBlock, followUpBlock, incEventId, INCIDENT_RULES_PATH, isOldRow, incPathFor, isCompanyAdmin, isFinal, linkBlock, LINKS_MAX, mergeBlock, namedPersonBlock, namePeopleBlock, nextChildNo, noteBlock, noteInputBlock, notIncidentBlock,
  opensIncidents, personalDataBlock, reasonText, reportBlock, reportInputBlock, reportsWaitingBlock, restrictBlock, roleBase, seesIncident, setLeadBlock, transitionBlock, unlinkBlock, unrestrictBlock, withLead, withStatus, handleBlock,
  type AssessmentField, type Incident, type IncidentDecision, type IncidentEvent, type IncidentNotice, type LinkKind, type Person } from "@/lib/incidents";
import { STALE_COPY } from "@/lib/rulesWs";
import { ROLES, modAllowed } from "@/lib/rbac";
import { getActor, isSamePerson, SodError } from "@/lib/sod";
import { bumpData, createStore } from "@/lib/store";
import { demoDesignation, demoSuspended } from "@/lib/teamRoles";
import type { ActionItem } from "@/lib/actionable";
import { nextId } from "./audits";
import { ApiError } from "./http";
import { demoConfirmed, demoDecision } from "./identity";

/* eslint-disable @typescript-eslint/no-explicit-any */
/* ---------- who ---------- */
/** The demonstration's synthetic duties: a Member is the Privacy Officer, so the first choice of the setting "duty" exists and is not an admin. Company
 *  Admins hold Compliance Lead by their role on the Standard plan, as in production. */
export const DEMO_DUTIES: Readonly<Record<string, readonly string[]>> = { employee: ["privacy_officer"] };
const TIER: Tier = "standard";
/** The company's people, with their duties in force, as the server reads its members. */
export const demoMembers = (): DutyMember[] => ROLES.filter((r) => r.tenant && r.spaces.includes("ws")).map((r) => ({ id: r.id, name: r.person, role: r.id, duties: dutiesOf(roleBase(r.id), DEMO_DUTIES[r.id], TIER).effective, active: !demoSuspended(r.person) }));
const member = (id: string | null | undefined): DutyMember | undefined => demoMembers().find((m) => m.id === id);
const byName = (name: string): DutyMember | undefined => demoMembers().find((m) => isSamePerson(m.name, name));
const me = (): DutyMember => { const a = getActor(); return member(a.roleId) ?? { id: a.roleId, name: a.name, role: a.roleId, duties: [], active: true }; };
const person = (m: DutyMember): Person => ({ id: m.id, role: m.role });
const who = (m: DutyMember) => ({ id: m.id, name: m.name });
const namesOf = (ids: readonly string[]) => ids.map((id) => member(id)?.name).filter((n): n is string => !!n);
/** Who tells, notices and the log say when nobody acted (a reminder, a request that ran out). */
const SYSTEM = { id: "", name: "System" };

const notFound = (what = "Incident"): never => { throw new ApiError(404, `${what} not found.`); };
const refuse = (why: string | null | undefined): void => { if (why) throw new SodError(why); };
const NOTHING = detailsInputBlock({})!; // "Nothing to change."

/** Tells people by id, each once, with the page their role reads the incident on: only those who see it, never the person acting, nobody suspended. `path`: a
 *  page of their own, for somebody who may not see the incident (its reporter, or a notification rule). */
function tell(ids: readonly (string | null | undefined)[], text: string, x: Incident | null, path?: string) {
  const actor = getActor().name;
  for (const m of demoMembers()) if (ids.includes(m.id) && m.active && !isSamePerson(m.name, actor) && (path || (x && seesIncident(person(m), x)))) notifyDemo(m.name, text, path ?? incPathFor(m.role, x!.id));
}
/** The same for a reminder: nobody acted, so nobody is left out. Whoever decides a breach sees a report only once its assessment opens. */
const remind = (ids: readonly string[], text: string, x: Incident) => { for (const m of demoMembers()) if (ids.includes(m.id) && m.active && seesIncident(person(m), x)) notifyDemo(m.name, text, incPathFor(m.role, x.id)); };

/* ---------- the records ---------- */
const setting$ = createStore<{ value: BreachSetting }>({ value: "duty" });
const rawOf = (id: string): any => DATA.incidents.find((r) => r.id === id);
const childrenOf = <T extends { incidentId: string }>(list: any[], id: string): T[] => list.filter((r) => r.incidentId === id) as T[];
const eventsOf = (id: string) => childrenOf<IncidentEvent>(DATA.incidentEvents, id);
const storedRules = (): (IncidentRule & { _v?: number })[] => DATA.incidentRules;
const rules = () => rulesOf(storedRules());
/** An incident while it is being changed: what save() stores, and what it writes and tells. */
interface Work { /** as it was read */ was: Incident; old: boolean; x: Incident; notices: IncidentNotice[]; decisions: IncidentDecision[]; told: { t: Told; occurredAt?: number }[]; say: (() => void)[] }
const read = (raw: any): Work => { const id = String(raw.id); return { was: asIncident(raw), old: isOldRow(raw), x: asIncident(raw), notices: noticesOf(raw, childrenOf<IncidentNotice>(DATA.incidentNotices, id)), decisions: childrenOf<IncidentDecision>(DATA.incidentDecisions, id), told: [], say: [] }; };
/** The incident this person changes: not found when it does not exist or they do not see it. */
function begin(id: string): Work { sweepRequests(); const raw = rawOf(id); return !raw || !seesIncident(person(me()), asIncident(raw)) ? notFound() : read(raw); }
/** Stores the change: the records, one entry on the timeline and one in the audit log for each thing that was done, then the notices. */
function save(w: Work, by: { id: string; name: string } = who(me())): Done {
  const id = w.x.id; const before = rawOf(id); const version = Number(before?._v ?? 0) + 1;
  const row = { ...w.x, ...listFacts(w.x, w), _v: version };
  DATA.incidents = before ? DATA.incidents.map((r) => (r === before ? row : r)) : [row, ...DATA.incidents];
  DATA.incidentNotices = [...DATA.incidentNotices.filter((n) => n.incidentId !== id), ...w.notices]; DATA.incidentDecisions = [...DATA.incidentDecisions.filter((d) => d.incidentId !== id), ...w.decisions];
  tellTimeline(id, w.told, by);
  for (const f of w.say) f();
  bumpData(); return { id, version };
}
/** The timeline entries of one change, each with its audit entry. */
function tellTimeline(id: string, told: Work["told"], by: { id: string; name: string }) {
  const at = Date.now(); let n = nextChildNo(eventsOf(id));
  for (const { t, occurredAt } of told) {
    DATA.incidentEvents.push({ id: incEventId(id, n++), incidentId: id, at, ...(occurredAt ? { occurredAt } : {}), byId: by.id, by: by.name, code: t.code, text: t.text } satisfies IncidentEvent);
    wsLog(auditAction(t.code), t.audit, "Incident", by.name);
  }
}
const add = (w: Work, t: Told, occurredAt?: number) => { w.told.push({ t, ...(occurredAt ? { occurredAt } : {}) }); };
/** Notices that are new or changed, with their entries. */
function applyNotices(w: Work, c: NoticeChange, quiet = false) {
  w.notices = withChange(w.notices, c); if (quiet) return;
  for (const n of c.add) add(w, TELL.noticeAdded(w.x.id, n)); for (const n of c.update) add(w, TELL.noticeChanged(w.x.id, n));
}
const askRules = (w: Work) => applyNotices(w, noticesFor(w.x, rules(), w.notices, Date.now(), currentDecision(w.decisions)));
const decidersOf = (x: Incident): BreachDeciders => breachDeciders(setting$.get().value, demoMembers(), x);
/** Names on the incident the people who decide by their duty and would not see it. Answers who was named. */
function nameByDuty(w: Work): string[] {
  const ids = decidersToName(decidersOf(w.x), demoMembers(), w.x); if (ids.length) { w.x = { ...w.x, accessIds: [...w.x.accessIds, ...ids] }; add(w, TELL.named(w.x.id, namesOf(ids), true)); } return ids;
}
/** While the breach decision is missing, whoever makes it by their duty is named on the incident. When the assessment opens they are all told; later, who
 *  was named now, and who became somebody who decides (another lead). */
function nameDeciders(w: Work, wasOpen: boolean) {
  if (!decisionMissing(w.x, w.decisions)) return;
  const opened = !wasOpen || w.old; if (opened) add(w, TELL.assessmentOpened(w.x.id));
  const before = decidersOf(w.was).deciders.map((m) => m.id); const named = nameByDuty(w); const now = decidersOf(w.x).deciders.map((m) => m.id);
  const x = w.x; const to = opened ? now : now.filter((id) => named.includes(id) || !before.includes(id)); if (to.length) w.say.push(() => tell(to, SAY.decide(x), x));
}

/* ---------- requests ---------- */
const MINE = (a: Approval) => INCIDENT_APPROVALS.includes(a.kind);
const incidentRequests = () => approvals.get().list.filter((a) => MINE(a) && a.status === "Pending" && a.expiresAt > Date.now());
const openRequest = (a: Approval): OpenRequest => ({ id: a.id, kind: a.kind, subject: String(a.subject), requestedById: byName(a.requestedBy)?.id ?? "", requestedBy: a.requestedBy, createdAt: a.createdAt, expiresAt: a.expiresAt, payload: a.payload as unknown as OpenRequest["payload"] });
const waiting = (kind: string, subject: string): Approval | undefined => incidentRequests().find((a) => a.kind === kind && a.subject === subject);
const state = (w: Work) => ({ closing: !!waiting(CLOSE_KIND, w.x.id), decided: !!currentDecision(w.decisions), sent: w.notices.some((n) => n.status === "Sent"), pending: !!waiting(BREACH_KIND, w.x.id) });
/** What closing needs to know besides the record. */
const factsOf = (w: Work) => ({ notices: w.notices, decisions: w.decisions, pending: !!waiting(BREACH_KIND, w.x.id) });
/** A request that was rejected, withdrawn or not decided in time: the timeline says so, and a rule is a draft again. */
function ended(a: Approval, how: "rejected" | "withdrawn" | "expired") {
  const why = how === "rejected" ? a.decidedReason : undefined; const by = how === "expired" ? SYSTEM : who(me());
  if (a.kind === RULE_KIND) { const r = storedRules().find((k) => k.id === a.subject); if (r) storeRule(returnRule(r), `${r.id}: ${ruleWord(a)} ${how}`, `request.${how}`, by.name); return; }
  const raw = rawOf(String(a.subject)); if (!raw) return; const w = read(raw);
  add(w, a.kind === CLOSE_KIND ? TELL.closeEnded(w.x.id, how, why) : TELL.decisionRejected(w.x.id, how, why)); save(w, by);
}
/** Requests that ran out. The engine marks them; here their incident or rule follows, once. */
function sweepRequests() { sweepExpired(); for (const a of approvals.get().list) if (MINE(a) && a.status === "Expired" && a.payload.ended !== true) { a.payload.ended = true; ended(a, "expired"); } }
/** Whether the rule is another version than the one that was asked about. */
const ruleStale = (r: IncidentRule, p: RulePayload): boolean => !(r.status === "Waiting for confirmation" || r.draft?.status === "Waiting for confirmation" || r.retiring) || !!r.retiring !== p.retire || (r.draft && !p.retire ? r.version + 1 : r.version) !== p.version;
/** Why this person cannot decide the request now: they must see what it is about, and the module's own rule decides; the engine asks its rule after it. */
function decideWhy(a: Approval, approve: boolean): string | null {
  const m = me(); const asker = openRequest(a).requestedById;
  if (a.kind === RULE_KIND) { const r = rules().find((k) => k.id === a.subject); return r ? ruleDecideBlock(m, r, TIER, asker) ?? (approve && ruleStale(r, a.payload as unknown as RulePayload) ? STALE_COPY : null) : notFound("Notification rule"); }
  const raw = rawOf(String(a.subject)); if (!raw || !seesIncident(person(m), asIncident(raw))) return notFound(); const w = read(raw);
  return a.kind === CLOSE_KIND ? closeDecideBlock(m, w.x, approve ? factsOf(w) : null, { tier: TIER, requesterId: asker, outcomeKind: (a.payload as unknown as ClosePayload).outcomeKind }) : confirmBlock(person(m), w.x, asker, { closing: !!waiting(CLOSE_KIND, w.x.id) }) ?? (approve ? firstDeciderBlock(demoMembers(), w.x, asker) : null);
}
export function decide(id: string, decision: "approve" | "reject" | "withdraw", reason: string): unknown {
  sweepRequests(); const a = approvals.get().list.find((x) => x.id === id && (MINE(x) || x.kind === SETTING_KIND)); if (!a) throw new SodError("Request not found.");
  if (decision !== "withdraw" && a.status === "Pending" && MINE(a)) refuse(decideWhy(a, decision === "approve"));
  return demoDecision(a, decision === "approve", whyCannotApprove(a), reason, () => decideApproval(id, decision, reason));
}
/** The same rule wherever the request is decided (My Work, the bell), before the engine records anything. */
const check = (a: Approval, approve: boolean): void => refuse(decideWhy(a, approve));
const voteOf = (a: Approval) => a.approvals[a.approvals.length - 1]?.reason ?? "";

registerApprovalHandler(CLOSE_KIND, {
  check,
  apply: (a) => {
    refuse(decideWhy(a, true)); const w = read(rawOf(String(a.subject))); const p = a.payload as unknown as ClosePayload; const m = me();
    w.x = { ...withStatus(w.x, "Closed"), closedAt: Date.now(), closedBy: m.name, closedById: m.id, outcome: p.text, outcomeKind: p.outcomeKind };
    add(w, TELL.closed(w.x.id, p.outcomeKind)); const x = w.x; w.say.push(() => tell([x.leadId], SAY.closed(x), x)); tellReporter(w); save(w);
  },
  closed: (a, how) => ended(a, how),
});
registerApprovalHandler(BREACH_KIND, {
  check,
  apply: (a) => { refuse(decideWhy(a, true)); const w = read(rawOf(String(a.subject))); settle(w, recordDecision(a.payload as unknown as BreachPayload, w.decisions, { ...who(me()), at: Date.now(), why: voteOf(a) })); save(w); },
  closed: (a, how) => ended(a, how),
});
registerApprovalHandler(RULE_KIND, {
  check,
  apply: (a) => {
    refuse(decideWhy(a, true)); const r = rules().find((k) => k.id === a.subject)!; const retire = (a.payload as unknown as RulePayload).retire; const at = Date.now();
    storeRule(retire ? retireRule(r, who(me()), at) : confirmRule(r, who(me()), at), `${r.id}: ${ruleWord(a)} confirmed`, retire ? "retired" : "confirmed");
  },
  closed: (a, how) => ended(a, how),
});
/** The person who reported it hears how it ended: neutral, and the way to My Work only. */
function tellReporter(w: Work) { const r = member(w.x.reporterId); if (!r) return; const x = w.x; w.say.push(() => tell([r.id], reporterText(ownReport(x, person(r))), x, "/ws/work")); }

/* ---------- reading ---------- */
const sweepable = () => DATA.incidents.filter((r) => !isFinal(asIncident(r).status));
/** The reminders that are due: each deadline's latest stage, reports nobody has looked at, and a breach decision nobody who makes it knows of. Given once, whoever opens the page. */
export function sweep(): void {
  sweepRequests(); const now = Date.now();
  for (const raw of sweepable()) {
    const w = read(raw); const members = demoMembers().filter((m) => m.active); const r = dueReminders(w.x, w.notices, now); let due = r.stages.length > 0 || r.waits;
    for (const { n, stage } of r.stages) { w.notices = w.notices.map((k) => (k.id === n.id ? stampStage(k, stage, now) : k)); add(w, TELL.reminded(w.x.id, n, stage)); }
    for (const { n, stage, about, more } of r.messages) { const x = w.x; w.say.push(() => { const decide = decidersOf(x).deciders.map((m) => m.id); remind(about.flatMap((k) => remindedOf(x, members, k, decide, (m) => seesIncident(m, x))), SAY.deadline(x, n, stage, more), x); }); }
    if (r.waits) { w.x = { ...w.x, notified: { ...w.x.notified, triage: now } }; add(w, TELL.triageWaiting(w.x.id)); const x = w.x, first = nearestDue(w.notices); w.say.push(() => remind(members.filter((m) => opensIncidents(m.role)).map((m) => m.id), SAY.triageWaiting(x, first), x)); }
    if (decidersUnaware(setting$.get().value, demoMembers(), w.x, w.decisions)) { due = true; nameDeciders(w, true); }
    if (due) save(w, SYSTEM);
  }
}
const seen = (p: Person) => DATA.incidents.filter((r) => seesIncident(p, asIncident(r)));
export const rows = (): IncidentRow[] => seen(person(me())).map(incidentRow).sort((a, b) => b.reportedAt - a.reportedAt);
const LINK_MOD: Record<LinkKind, string> = { risk: "risk", vendor: "vendors", issue: "issues", control: "controls", "ai-system": "ai" };
const LINKED: Record<LinkKind, () => any[]> = { risk: () => DATA.risks, vendor: () => DATA.vendors, issue: () => DATA.issues, control: () => DATA.controls, "ai-system": () => DATA.ai };
/** What a linked record is called by: the seeded vendors have no id, so their name stands for it. */
const linkId = (r: any): string => String(r.id ?? r.name);
const opensKind = (p: Person) => (k: LinkKind): boolean => modAllowed(p.role, "ws", LINK_MOD[k]);
/** An issue's due text ("Due 14d", "Overdue 7d", a date) as a day. */
const issueDay = (v: unknown): string => { const m = /^(Due|Overdue) (\d+)d/.exec(String(v ?? "")); return m ? new Date(Date.now() + (m[1] === "Due" ? 1 : -1) * Number(m[2]) * 86_400_000).toISOString().slice(0, 10) : String(v ?? "").replace(/^Due /, ""); };
export function open(id: string, eventsBefore?: number | null): IncidentAnswer | null {
  sweep(); const raw = rawOf(id); if (!raw) return null; const w = read(raw); const p = person(me());
  return incidentView(w.x, eventsOf(id), w.decisions, w.notices, p, { now: Date.now(), tier: TIER, setting: setting$.get().value, members: demoMembers(), version: Number(raw._v ?? 0), requests: incidentRequests().map(openRequest), opensKind: opensKind(p),
    sees: (k) => { const r = rawOf(k); return !!r && seesIncident(p, asIncident(r)); }, issues: new Map(DATA.issues.map((i) => [String(i.id), { status: String(i.status), dueDate: issueDay(i.due) }])), followUps: DATA.incidents.filter((r) => r.followUpOf === id && seesIncident(p, asIncident(r))).map((r) => String(r.id)), eventsBefore })
    ?? receiptView(w.x, p);
}
export const linked = (kind: LinkKind, id: string): LinkedIncident[] => { const p = person(me()); return opensKind(p)(kind) ? linkedIncidents(DATA.incidents.map(asIncident), p, kind, id) : []; };
export function moduleData(after?: string): IncidentsData | null {
  const p = person(me()); if (!opensIncidents(p.role)) return null;
  const all = (DATA.incidentDecisions as IncidentDecision[]).slice().sort((a, b) => b.at - a.at); const from = Number(after ?? 0) || 0; const page = all.slice(from, from + REGISTER_PAGE);
  return incidentsData(p, { now: Date.now(), tier: TIER, setting: setting$.get().value, members: demoMembers(), rules: storedRules(), requests: incidentRequests().filter((a) => a.kind === RULE_KIND).map(openRequest), counts: incidentKpis(rows(), Date.now()),
    decisions: decisionRegister(page, all, p, (id) => { const r = rawOf(id); return r ? asIncident(r) : null; }), decisionsNext: from + REGISTER_PAGE < all.length ? String(from + REGISTER_PAGE) : null });
}

/* ---------- My Work (lib/approvalsWaiting.ts) ---------- */
/** What incidents give this persona to do, and their own reports. Reads only: a request that ran out counts as not waiting. */
export function demoIncidentWork(role: string, day: (ms: number) => string): { tasks: ActionItem[]; reports: OwnIncidentReport[] } {
  const m = member(role); if (!m) return { tasks: [], reports: [] }; const p = person(m); const ctx = { now: Date.now(), tier: TIER, setting: setting$.get().value, members: demoMembers(), day };
  return { tasks: seen(p).flatMap((raw) => { const w = read(raw); const f: IncidentFacts = { notices: w.notices, decisions: w.decisions, closing: !!waiting(CLOSE_KIND, w.x.id), pendingDecision: !!waiting(BREACH_KIND, w.x.id), asked: askedAgain(eventsOf(w.x.id), w.decisions) }; return incidentWork(p, w.x, f, ctx); }),
    reports: ownReports(DATA.incidents.map(asIncident), p) };
}
/** Why a request of this module is not shown to this persona in My Work, or null. Other requests: null. */
export function demoRequestHidden(role: string, a: Approval): string | null {
  if (!MINE(a)) return null; const m = member(role); if (!m) return "Not permitted."; const raw = rawOf(String(a.subject));
  return requestHidden(m, { kind: a.kind, requestedBy: openRequest(a).requestedById }, { x: raw ? asIncident(raw) : null, rule: rules().find((r) => r.id === a.subject) ?? null }, TIER);
}

/* ---------- reporting ---------- */
export function report(b: ReportBody): ReportAnswer {
  const m = me(); const p = person(m); const now = Date.now(); refuse(reportBlock(m.role) ?? reportInputBlock(b, now));
  refuse(reportsWaitingBlock(DATA.incidents.filter((r) => { const x = asIncident(r); return x.reporterId === m.id && x.status === "Reported"; }).length));
  const source = b.followUpOf ? begin(b.followUpOf) : null; if (source) refuse(followUpBlock(p, source.x));
  const id = `INC-${DATA.incidents.reduce((n, r) => Math.max(n, Number(String(r.id).slice(4)) || 0), 0) + 1}`; const title = b.title.trim();
  const w = read({ id, title, reportTitle: title, description: b.description.trim(), status: "Reported", reporterId: m.id, reporter: m.name, reportedAt: now, noticedAt: b.noticedAt, awareAt: b.noticedAt, restricted: b.restricted, personalData: b.personalData, followUpOf: source?.x.id ?? null });
  add(w, TELL.reported(id, b.restricted, source?.x.id)); askRules(w); const x = w.x, due = nearestDue(w.notices); w.say.push(() => tell(demoMembers().filter((k) => opensIncidents(k.role) && seesIncident(k, x)).map((k) => k.id), SAY.reported(x, due), x)); save(w);
  if (source) tellTimeline(source.x.id, [{ t: TELL.followedUp(source.x.id) }], who(m)); // only its timeline: the record itself did not change
  return { id, text: REPORT_THANKS(id) };
}

/* ---------- the operations ---------- */
/** What a decision does: it is kept, the notices follow it (with the rules in force), and the lead hears of it. */
function settle(w: Work, d: IncidentDecision) {
  w.decisions = [...w.decisions, d]; add(w, TELL.decided(w.x.id, d.id, d.outcome, d.as, d.fallbackWhy, d.supersedes)); askRules(w); applyNotices(w, applyDecision(w.x, w.notices, d.outcome, d.id, { id: d.deciderId, name: d.decider }, d.confirmedAt ?? d.at));
  const x = w.x; w.say.push(() => tell([x.leadId], SAY.decided(x), x));
}
/** The end of an incident without a second person: what is still open on it is settled, and its reporter hears of it. */
function end(w: Work, to: "Merged" | "Not an incident", m: DutyMember, more: Partial<Incident>, c: NoticeChange) {
  w.x = { ...withStatus(w.x, to), closedAt: Date.now(), closedBy: m.name, closedById: m.id, ...more }; applyNotices(w, c); tellReporter(w);
}
type Extra<K extends IncidentOp> = Omit<OpAnswer<K>, keyof Done>;
type Ops = { [K in Exclude<IncidentOp, "decide">]: (w: Work, b: OpBodies[K], m: DutyMember) => Extra<K> | void };
const OPS: Ops = {
  move(w, b, m) {
    const from = w.x.status; refuse(transitionBlock(person(m), w.x, b.to, b.note ?? "", state(w)));
    w.x = withStatus(w.x, b.to); add(w, TELL.moved(w.x.id, from, b.to, b.note)); if (b.to === "Triage") askRules(w);
  },
  "not-incident"(w, b, m) {
    const s = state(w); refuse(notIncidentBlock(person(m), w.x, b.why ?? "", s) ?? (s.pending ? BREACH_PENDING : null));
    add(w, TELL.dismissed(w.x.id, b.why)); end(w, "Not an incident", m, { outcome: b.why.trim(), outcomeKind: "Not an incident" }, settleEnded(w.notices, "Not an incident", who(m), Date.now()));
  },
  merge(w, b, m) {
    const raw = rawOf(String(b.into)); const into = raw ? read(raw) : null; const s = state(w), i = into && state(into); refuse(mergeBlock(person(m), w.x, into?.x ?? null, b.why ?? "", { ...s, intoClosing: !!i?.closing, intoDecided: !!i && (i.decided || i.pending) }) ?? (s.pending ? BREACH_PENDING : null) ?? mergeDeciderBlock(setting$.get().value, demoMembers(), w.x, into!.x, decidedBy(into!)));
    const to = into!; const was = assessmentOpen(to.x); const taken = mergeInto(to, w, rules(), Date.now()); add(w, TELL.merged(w.x.id, to.x.id, b.why)); end(w, "Merged", m, { mergedInto: to.x.id, outcome: b.why.trim() }, settleEnded(w.notices, { mergedInto: to.x.id }, who(m), Date.now()));
    to.x = taken.x; to.notices = taken.notices; for (const t of taken.told) add(to, t); nameDeciders(to, was); save(to);
  },
  details(w, b, m) {
    refuse(handleBlock(person(m), w.x, state(w)) ?? detailsInputBlock(b)); const x = w.x; const fields: string[] = [];
    const title = b.title?.trim() ?? x.title, description = b.description?.trim() ?? x.description, severity = b.severity ?? x.severity, type = b.type ?? x.type;
    if (title !== x.title) fields.push("title"); if (description !== x.description) fields.push("what happened"); if (fields.length) add(w, TELL.details(x.id, fields));
    if (severity && severity !== x.severity) add(w, TELL.severity(x.id, x.severity, severity)); if (type && type !== x.type) add(w, TELL.type(x.id, type));
    if (!w.told.length) refuse(NOTHING);
    w.x = { ...x, title, description, severity, type }; if (severity !== x.severity) askRules(w);
  },
  lead(w, b, m) {
    const to = member(b.memberId); refuse(setLeadBlock(person(m), w.x, to, { ...state(w), deciderIds: deciderIdsOf(w.decisions, decidedBy(w)) }) ?? lastDeciderBlock(setting$.get().value, demoMembers(), w.x, to, decidedBy(w)));
    w.x = withLead(w.x, who(to!)); add(w, TELL.lead(w.x.id, to!.name)); const x = w.x; w.say.push(() => tell([x.leadId], SAY.lead(x), x));
  },
  people(w, b, m) {
    refuse(namePeopleBlock(person(m), w.x, state(w))); const on = [...new Set(b.add ?? [])], off = (b.remove ?? []).filter((id) => w.x.accessIds.includes(id)); if (!on.length && !off.length) refuse(NOTHING);
    for (const id of on) refuse(namedPersonBlock(member(id), w.x));
    w.x = { ...w.x, accessIds: [...w.x.accessIds.filter((id) => !off.includes(id)), ...on] };
    if (on.length) { add(w, TELL.named(w.x.id, namesOf(on))); const x = w.x; w.say.push(() => tell(on, SAY.named(x), x)); } for (const n of namesOf(off)) add(w, TELL.unnamed(w.x.id, n));
  },
  restrict(w, _b, m) { refuse(restrictBlock(person(m), w.x, state(w))); w.x = { ...w.x, restricted: true }; add(w, TELL.restricted(w.x.id, true)); },
  unrestrict(w, b, m) { refuse(unrestrictBlock(person(m), w.x, b.why ?? "", state(w))); w.x = { ...w.x, restricted: false }; add(w, TELL.restricted(w.x.id, false, b.why)); },
  aware(w, b, m) {
    refuse(awareBlock(person(m), w.x, b.at, b.why ?? "", Date.now(), { ...state(w), sentAt: w.notices.flatMap((n) => n.sends.map((s) => s.sentAt)) }));
    const from = w.x.awareAt; w.x = { ...w.x, awareAt: b.at }; const c = moveDeadlines(w.notices, b.at); applyNotices(w, c, true); add(w, TELL.aware(w.x.id, from, b.at, b.why, c.update.length));
  },
  "personal-data"(w, b, m) {
    const s = state(w); refuse(personalDataBlock(person(m), w.x, b.answer, b.why ?? "", { closing: s.closing, decided: s.decided }) ?? (b.answer === "no" && s.pending ? BREACH_PENDING : null)); const from = w.x.personalData;
    w.x = { ...w.x, personalData: b.answer }; add(w, TELL.personalData(w.x.id, from, b.answer, b.why)); if (b.answer === "no") applyNotices(w, settleNoData(w.notices, who(m), Date.now())); else askRules(w);
  },
  note(w, b, m) { refuse(noteBlock(person(m), w.x, state(w)) ?? noteInputBlock(b, Date.now())); add(w, TELL.note(w.x.id, b.text), b.occurredAt ?? undefined); },
  attach(w, b, m) {
    refuse(linkBlock(person(m), w.x, b, state(w))); const r = opensKind(person(m))(b.kind) ? LINKED[b.kind]().find((k) => linkId(k) === b.id) : null; if (!r) refuse(linkBlock(person(m), w.x, { kind: null, id: null })); // "Choose a record to link."
    w.x = { ...w.x, links: [...w.x.links, { kind: b.kind, id: b.id, name: String(r.name ?? r.title).slice(0, 200), at: Date.now(), byId: m.id }] }; add(w, TELL.linked(w.x.id, b, true));
  },
  detach(w, b, m) { refuse(unlinkBlock(person(m), w.x, b, state(w))); w.x = { ...w.x, links: w.x.links.filter((l) => !(l.kind === b.kind && l.id === b.id)) }; add(w, TELL.linked(w.x.id, b, false)); },
  assessment(w, b, m) {
    refuse(assessBlock(person(m), w.x, state(w)) ?? assessmentInputBlock(b)); const was = w.x.assessment;
    const changed = (Object.keys(b) as AssessmentField[]).filter((k) => b[k]!.trim() !== (was[k] ?? "")); if (!changed.length) refuse(NOTHING);
    w.x = { ...w.x, assessment: { ...was, ...Object.fromEntries(changed.map((k) => [k, b[k]!.trim()])) } }; add(w, TELL.assessment(w.x.id, changed.map((k) => ASSESSMENT_LABEL[k])));
  },
  "ask-decision"(w, b, m) {
    const s = state(w); refuse(askAgainBlock(person(m), w.x, s.decided, s) ?? reasonText(b.why));
    const d = decidersOf(w.x); refuse(d.nobody); add(w, TELL.decisionAsked(w.x.id, b.why)); nameByDuty(w); const x = w.x; w.say.push(() => tell(d.deciders.map((k) => k.id), SAY.decideAgain(x), x));
  },
  notice(w, b, m) {
    refuse(addNoticeBlock(person(m), w.x, b, state(w))); if (b.commitmentId && !DATA.commitments.some((c) => linkId(c) === b.commitmentId)) notFound("Commitment");
    const n = newNotice(w.x, w.notices, b, Date.now(), b.commitmentId); applyNotices(w, { add: [n], update: [] }); return { noticeId: n.id };
  },
  "notice-sent"(w, b, m) {
    const n = noticeOf(w, b.noticeId); refuse(sendBlock(person(m), w.x, n, b, Date.now(), state(w))); if (b.evidenceId && !DATA.evidence.some((e) => e.id === b.evidenceId)) notFound("Evidence");
    const next = recordSend(n, b, who(m), Date.now()); applyNotices(w, { add: [], update: [next] }, true); add(w, TELL.noticeSent(w.x.id, n, b.sentAt, next.sends.at(-1)!.late, n.sends.length > 0));
  },
  "notice-waive"(w, b, m) { const n = noticeOf(w, b.noticeId); refuse(waiveBlock(person(m), w.x, n, b.why ?? "", { ...state(w), others: w.notices })); applyNotices(w, { add: [], update: [waiveNotice(n, b.why, who(m), Date.now())] }, true); add(w, TELL.noticeWaived(w.x.id, n, b.why)); },
  review(w, b, m) {
    refuse(reviewBlock(person(m), w.x, state(w)) ?? reviewInputBlock(b)); const changed = (Object.keys(b) as ReviewField[]).filter((k) => b[k]!.trim() !== w.x[k]); if (!changed.length) refuse(NOTHING);
    w.x = { ...w.x, ...Object.fromEntries(changed.map((k) => [k, b[k]!.trim()])) }; add(w, TELL.review(w.x.id, changed.map((k) => REVIEW_LABEL[k])));
  },
  action(w, b, m) {
    refuse(reviewBlock(person(m), w.x, state(w)) ?? actionInputBlock(b) ?? (w.x.links.length >= LINKS_MAX ? `At most ${LINKS_MAX} links per incident.` : null)); const owner = member(b.ownerId); refuse(namedPersonBlock(owner) ?? (["issues", "work"].some((k) => modAllowed(owner!.role, "ws", k)) ? null : "Choose a member whose role can work on this."));
    const issueId = nextId("R-", 60, DATA.issues); const title = b.title.trim(); const days = Math.round((Date.parse(b.dueDate) - Date.parse(new Date().toISOString().slice(0, 10))) / 86_400_000);
    DATA.issues.unshift({ id: issueId, title, sev: b.severity, status: "Open", owner: owner!.name, due: days >= 0 ? `Due ${days}d` : `Overdue ${-days}d`, createdBy: m.name, source: w.x.id });
    wsLog("issue.created", `${issueId} (${b.severity}) by ${m.name}, from ${w.x.id}`, "Control"); w.say.push(() => tellDemo([owner!.name], "issues", `/ws/issues/${issueId}`, `${m.name} assigned you issue ${issueId} ${title.slice(0, 80)} (due ${b.dueDate}).`));
    w.x = { ...w.x, links: [...w.x.links, { kind: "issue", id: issueId, name: title, at: Date.now(), byId: m.id, action: true }] }; add(w, TELL.action(w.x.id, issueId)); return { issueId };
  },
  close(w, b, m) {
    refuse(closeAskBlock(person(m), w.x, factsOf(w), { kind: b.kind, text: b.text }, state(w))); const c = { tier: TIER, requesterId: m.id }; const able = closersOf(demoMembers(), w.x, c); if (!able.length) refuse(noCloserFor(demoMembers(), w.x, c));
    const a = requestApproval({ kind: CLOSE_KIND, title: closeTitle(w.x.id), subject: w.x.id, payload: { incidentId: w.x.id, outcomeKind: b.kind, text: b.text.trim() }, needs: 1, approverRoles: [...CLOSE_APPROVERS], forbid: namesOf(closeForbid(w.x)), ttlHours: CLOSE_TTL_MS / 3600_000 });
    add(w, TELL.closeAsked(w.x.id, b.kind)); const x = w.x; w.say.push(() => tell(able.map((k) => k.id), SAY.closeAsked(x), x)); return { requestId: a.id };
  },
};
const noticeOf = (w: Work, id: string): IncidentNotice => w.notices.find((n) => n.id === id) ?? notFound("Notice");
/** Who made the decision that waits for its confirmation. */
const decidedBy = (w: Work): string | null => { const a = waiting(BREACH_KIND, w.x.id); return a ? openRequest(a).requestedById : null; };

const DECIDE_STEP_UP = "Deciding whether this is a personal data breach needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
/** The breach decision: recorded at once, or (setting "two") a request that a second Company Admin confirms. */
function decideBreach(id: string, b: OpBodies["decide"]): Promise<OpAnswer<"decide">> {
  const check = () => { const m = me(); const w = begin(id); const d = decidersOf(w.x); refuse(decideBlock(person(m), w.x, d, state(w)) ?? decisionInputBlock(b.outcome, b.reasons)); return { w, d, m }; };
  check(); // refused before anybody is asked to confirm who they are
  return demoConfirmed(`incident.decide:i-${id.toLowerCase()}`, () => {
    const { w, d, m } = check(); const p = proposeDecision(w.x, d, who(m), b.outcome, b.reasons, Date.now());
    if (d.setting !== "two") { settle(w, recordDecision(p, w.decisions)); return { ...save(w), status: "Recorded" as const }; }
    requestApproval({ kind: BREACH_KIND, title: breachTitle(id), subject: id, payload: { ...p }, needs: 1, approverRoles: ["admin"], forbid: namesOf(breachForbid(w.x, m.id)), ttlHours: BREACH_TTL_MS / 3600_000 });
    add(w, TELL.decisionProposed(id, p.outcome)); const x = w.x; w.say.push(() => tell(d.confirmers.map((k) => k.id).filter((k) => k !== m.id), SAY.confirm(x), x)); return { ...save(w), status: "Waiting" as const };
  }, DECIDE_STEP_UP);
}
export function change<K extends IncidentOp>(id: string, op: K, body: OpBodies[K]): OpAnswer<K> | Promise<OpAnswer<K>> {
  if (op === "decide") return decideBreach(id, body as OpBodies["decide"]) as unknown as Promise<OpAnswer<K>>;
  const w = begin(id); const wasOpen = assessmentOpen(w.x);
  const extra = (OPS[op as Exclude<IncidentOp, "decide">] as (w: Work, b: OpBodies[K], m: DutyMember) => Extra<K> | void)(w, body, me());
  if (op !== "people") nameDeciders(w, wasOpen); // somebody who was just taken off is not named again by the same change
  return { ...save(w), ...(extra ?? {}) } as OpAnswer<K>;
}

/* ---------- notification rules ---------- */
const ruleWord = (a: Approval): string => ((a.payload as unknown as RulePayload).retire ? "retiring" : `version ${(a.payload as unknown as RulePayload).version}`);
/** Stores a rule (null: removed) and writes its audit entry: the id and the version only. */
function storeRule(r: IncidentRule | null, text: string, code: string, by?: string, id = r?.id ?? ""): Done {
  const before = storedRules().find((k) => k.id === id); const version = r ? Number(before?._v ?? 0) + 1 : 0;
  DATA.incidentRules = r ? (before ? storedRules().map((k) => (k === before ? { ...r, _v: version } : k)) : [...storedRules(), { ...r, _v: version }]) : storedRules().filter((k) => k !== before);
  wsLog(`incident.rule.${code}`, text, "Incident", by); bumpData(); return { id, version };
}
const clean = (c: RuleContent): RuleContent => { const t = (v: unknown) => (typeof v === "string" ? v.trim() : v) as string; return ruleContent({ ...c, name: t(c.name), recipientName: t(c.recipientName), source: t(c.source) }); };
const nextRuleId = () => `NR-${storedRules().reduce((n, r) => Math.max(n, Number(r.id.slice(3)) || 0), 0) + 1}`;
export function addRule(content: RuleContent): Done {
  sweepRequests(); const m = me(); refuse(ruleEditBlock(m.role) ?? ruleLimitBlock(rules()) ?? ruleInputBlock(clean(content)));
  const r = newRule(nextRuleId(), clean(content), m.id); return storeRule(r, `${r.id}: draft written`, "drafted");
}
export function changeRule<K extends RuleOp>(id: string, op: K, body: RuleOpBodies[K]): Done {
  sweepRequests(); const m = me(); refuse(ruleEditBlock(m.role)); const r = rules().find((k) => k.id === id) ?? notFound("Notification rule");
  if (op === "edit") { const c = clean(body as RuleContent); refuse(ruleChangeBlock(m.role, r) ?? ruleInputBlock(c)); return storeRule(editRule(r, c, m.id), `${id}: draft changed`, "changed"); }
  if (op === "discard") { refuse(discardRuleBlock(m.role, r)); return storeRule(discardRule(r), `${id}: draft discarded`, "discarded", undefined, id); }
  const retire = op === "retire"; refuse(retire ? retireRuleBlock(m.role, r) : submitRuleBlock(m.role, r)); const able = ruleDeciders(demoMembers(), r, TIER, m.id); if (!able.length) refuse(noRuleDecider(TIER));
  const version = retire || r.status !== "In force" ? r.version : r.version + 1; const payload: RulePayload = { ruleId: id, version, retire };
  requestApproval({ kind: RULE_KIND, title: ruleTitle(id, version, retire), subject: id, payload: { ...payload }, needs: 1, approverRoles: [...RULE_APPROVERS], forbid: namesOf(r.editors), ttlHours: RULE_TTL_MS / 3600_000 });
  const done = storeRule(retire ? { ...r, retiring: true } : submitRule(r), `${id}: ${retire ? "retiring" : `version ${version}`} asked for`, "submitted"); tell(able.map((k) => k.id), SAY.ruleAsked(id), null, INCIDENT_RULES_PATH); return done;
}

/* ---------- who decides a breach: the company's setting ---------- */
/** Production: Team & Rules › Governance, with the same rule: the Company Owner changes it, and asking for less needs a second Company Admin. */
const SETTING_KIND = "team-setting"; const DEF = settingDef(BREACH_SETTING)!;
export interface DemoSetting { value: BreachSetting; /** why this person cannot change it */ block: string | null; pending: { id: string; to: BreachSetting; label: string; reason: string; requestedBy: string; mine: boolean; block: string | null } | null }
const settingAsk = () => approvals.get().list.find((a) => a.kind === SETTING_KIND && a.subject === BREACH_SETTING && a.status === "Pending" && a.expiresAt > Date.now());
const settingWho = (m: DutyMember): string | null => (settingsEditor({ isAdmin: isCompanyAdmin(m.role), isOwner: DATA.people.some((p) => isSamePerson(p.name, m.name) && demoDesignation(p) === "owner"), delegated: false }) ? null : SETTINGS_WHO);
export const setting = (): DemoSetting => { const a = settingAsk(); const m = me(); const to = breachSettingOf(a?.payload.to);
  return { value: setting$.get().value, block: settingWho(m), pending: a ? { id: a.id, to, label: labelOf(DEF, to), reason: String(a.payload.reason ?? ""), requestedBy: a.requestedBy, mine: isSamePerson(a.requestedBy, m.name), block: whyCannotApprove(a) } : null }; };
export function setSetting(to: BreachSetting, reason: string): { applied: boolean } {
  const m = me(); const from = setting$.get().value; refuse(settingWho(m) ?? settingChangeBlock({ def: DEF, platform: DEFAULT_PLATFORM, from, to, reason, pending: !!settingAsk() })); const text = `${DEF.label}: ${labelOf(DEF, from)} → ${labelOf(DEF, to)}`;
  if (!needsSecondAdmin(DEF, from, to)) { setting$.set({ value: to }); wsLog("governance.setting.changed", `${text} by ${m.name}; tightened`, "Policy"); bumpData(); return { applied: true }; }
  requestApproval({ kind: SETTING_KIND, title: `${changeOf(DEF, from, to) === "loosen" ? "Loosen" : "Change"} ${text}`, subject: BREACH_SETTING, payload: { key: BREACH_SETTING, from, to, reason: reason.trim() }, needs: 1, approverRoles: ["admin"], ttlHours: 72 }); return { applied: false };
}
registerApprovalHandler(SETTING_KIND, { apply: (a) => { const from = setting$.get().value; const to = breachSettingOf(a.payload.to); setting$.set({ value: to }); wsLog("governance.setting.changed", `${DEF.label}: ${labelOf(DEF, from)} → ${labelOf(DEF, to)}; asked by ${a.requestedBy}`, "Policy"); } });
/** Tests: the setting as the demonstration starts with it. */
export const resetDemoIncidents = () => setting$.set({ value: "duty" });
