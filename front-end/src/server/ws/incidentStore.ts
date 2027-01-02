/* Server-only. Incidents (docs/security/SOD_MATRIX.md section 41; draft for compliance review): how one is read and written. Everything goes through here,
   so the same things are always true:
   - an incident the person does not see answers "Incident not found." (404), exactly as one that does not exist (lib/incidents.ts seesIncident);
   - a change is refused (409) when the person held an older copy, and the database row is locked while it is made, so two changes never mix;
   - each change writes one timeline entry and one audit entry (lib/incidentTexts.ts: ids and codes only), and its notices, decisions and entries are
     stored in the same unit of work as the incident, with the facts that lists and sweeps read (lib/incidentSteps.ts listFacts);
   - a row of release 0.9.0 and earlier is stored in the new form by the first change, with the customer notice of its clock;
   - emails go out after the change has committed (incidentMail.ts), and hold what lib/incidentTexts.ts allows.
   The rules themselves are in lib/incident*.ts; the operations are in incidents.ts, the notification rules in incidentRules.ts. */
import { canHoldDuties, dutiesOf, DUTY_LABEL, isDuty, type Duty } from "@/lib/duties";
import { settingOf, type Tier } from "@/lib/governance";
import { BREACH_SETTING, breachDeciders, breachSettingOf, currentDecision, decidersToName, decidersUnaware, decisionMissing, losesDecider, type BreachDeciders, type BreachSetting, type DutyMember } from "@/lib/incidentDecision";
import { BREACH_KIND, CLOSE_KIND } from "@/lib/incidentKinds";
import { deadlineMail, mailOf, SAY, TELL, auditAction, type OneMail, type Told } from "@/lib/incidentTexts";
import { alsoPressing, dueReminders, isOpenNotice, nearestDue, noticesFor, noticesOf, remindedOf, rulesOf, stageDue, stampStage, triageReminderDue, TRIAGE_WAIT, withChange, legacyNotice, type IncidentRule, type NoticeChange, type Stage } from "@/lib/incidentRules";
import { listFacts } from "@/lib/incidentSteps";
import { INC_ID, INCIDENT_DECISION_KIND, INCIDENT_EVENT_KIND, INCIDENT_KIND, INCIDENT_NOTICE_KIND, INCIDENT_RULE_KIND, NOT_FOUND, asIncident, assessmentOpen, incEventId, incPathFor, INCIDENT_FINAL, isCompanyAdmin, isFinal, isInternal, isOldRow, opensIncidents, roleBase, seesIncident, storedIncident,
  type Incident, type IncidentDecision, type IncidentEvent, type IncidentNotice } from "@/lib/incidents";
import type { ApprovalRow } from "../directory";
import { mailMs } from "../runTime";
import type { Deps } from "../types";
import { governanceIn, missing } from "./common";
import { pendingOf } from "./foureyes";
import { PAGE_MAIL_MS, sendMails, takeKept, type MailRef, type Outgoing } from "./incidentMail";
import { STALE_COPY, WsConflict, type Actor, type Rec, type WsTx } from "./store";

type Raw = Record<string, unknown>;
type By = { id: string; name: string };
export const SYSTEM: By = { id: "", name: "System" };
/** The audit category of everything about incidents. */
export const CAT = "Incident";

/* ---------- read before the unit of work (connGuard.ts) ---------- */
/** The company's people with their duties in force, their addresses, and who decides a breach there. */
export interface Setup { members: DutyMember[]; emails: ReadonlyMap<string, string>; setting: BreachSetting; tier: Tier }
export async function setupOf(d: Deps, a: Actor): Promise<Setup> {
  const rows = await d.dir.members(a.tenantId, a.id); const gov = await governanceIn(d, a);
  const tier: Tier = a.tier ?? ((await d.dir.governanceOf(a.tenantId, a.id)).platform.tier === "regulated" ? "regulated" : "standard");
  return { tier, setting: breachSettingOf(settingOf(gov, BREACH_SETTING)), emails: new Map(rows.filter((m) => m.status === "Active").map((m) => [m.userId, m.email])),
    members: rows.map((m) => ({ id: m.userId, name: m.person, role: m.role, active: m.status === "Active", duties: dutiesOf(roleBase(m.role), m.duties ?? [], tier).effective })) };
}

const DECIDE: readonly Duty[] = ["privacy_officer", "compliance_lead"];
/** Why one admin alone cannot take this duty (or, by another role, every duty) from a member now, or null: an incident is open whose breach decision the Privacy
 *  Officer or the Compliance Lead makes, now or anew, and it would fall to somebody else, perhaps to the admin who takes it. Giving the duty to a colleague first needs a second
 *  admin (duties.ts PRIVILEGED_DUTIES). Call it outside a unit of work. */
export async function deciderBlock(d: Deps, a: Actor, memberId: string, lost: { duty: string } | { role: string }): Promise<string | null> {
  const gone = (x: Duty): boolean => ("duty" in lost ? x === lost.duty : !canHoldDuties(lost.role)); if ("duty" in lost && !DECIDE.includes(lost.duty as Duty)) return null;
  const s = await setupOf(d, a); const m = s.members.find((k) => k.id === memberId); const took = DECIDE.filter((x) => m?.duties.includes(x) && gone(x)); if (!m || !took.length) return null;
  const after = s.members.map((k) => (k === m ? { ...k, duties: k.duties.filter((x) => !(isDuty(x) && gone(x))) } : k)); let hit = false;
  await d.ws.tx(a, d.now(), (t) => t.scan<Raw>(INCIDENT_KIND, { status: { notIn: [...INCIDENT_FINAL] } }, async (b) => { hit = b.some((r) => losesDecider(s.setting, s.members, after, asIncident(r.data))); return !hit; }), { readOnly: true });
  return hit ? `An incident is open, and only ${m.name} decides as ${took.map((x) => DUTY_LABEL[x]).join(" or ")} whether it is a personal data breach, also when that is decided again. Give a colleague the duty first, or wait until the incident has ended.` : null;
}

/* ---------- an incident while it is being changed ---------- */
interface Say { ids: readonly (string | null | undefined)[]; text: string; mail?: OneMail; /** a page of their own, for somebody who may not see the incident (its reporter) */ path?: string }
export interface Work {
  t: WsTx; rec: Rec<Raw>; old: boolean; x: Incident; notices: IncidentNotice[]; decisions: IncidentDecision[]; /** the open request to close it, and to confirm its breach decision */ closing: ApprovalRow | null; pending: ApprovalRow | null;
  stored: ReadonlyMap<string, Rec<IncidentNotice>>; told: { t: Told; occurredAt?: number }[]; say: Say[]; mails: Outgoing[];
}
/** The open requests about one incident. */
async function requestsOf(t: WsTx, id: string) { const all = (await pendingOf(t, [CLOSE_KIND, BREACH_KIND])).filter((a) => a.subject === id); return { closing: all.find((a) => a.kind === CLOSE_KIND) ?? null, pending: all.find((a) => a.kind === BREACH_KIND) ?? null }; }
async function workOf(t: WsTx, rec: Rec<Raw>): Promise<Work> {
  const notices = await t.find<IncidentNotice>(INCIDENT_NOTICE_KIND, { incidentId: rec.id });
  return { t, rec, old: isOldRow(rec.data), x: asIncident(rec.data), stored: new Map(notices.map((n) => [n.id, n])), notices: noticesOf(rec.data, notices.map((n) => n.data)), ...(await requestsOf(t, rec.id)),
    decisions: (await t.find<IncidentDecision>(INCIDENT_DECISION_KIND, { incidentId: rec.id })).map((k) => k.data), told: [], say: [], mails: [] };
}
/** An incident for the server's own work (a request that ended, a reminder): whoever acts. Null when it is gone. */
export async function ownWork(t: WsTx, id: string): Promise<Work | null> { const rec = INC_ID.test(id) ? await t.get<Raw>(INCIDENT_KIND, id) : null; return rec && workOf(t, rec); }
const visible = <T extends Rec<Raw>>(t: WsTx, rec: T | null | undefined): T => (rec && seesIncident(t.actor, asIncident(rec.data)) ? rec : missing(NOT_FOUND));
/** The incident this person changes, locked until the change is stored. 404 when it does not exist or they do not see it; 409 when they hold an older copy. */
export async function openWork(t: WsTx, id: string): Promise<Work> {
  const rec = visible(t, INC_ID.test(id) ? await t.get<Raw>(INCIDENT_KIND, id) : null); const ex = t.actor.expect;
  if (ex && ex.id === id && ex.version !== rec.version) throw new WsConflict(STALE_COPY);
  return workOf(t, rec);
}
/** The incident as it is, for reading: no lock. `seen` false: the person may still be its reporter. */
export async function readWork(t: WsTx, id: string): Promise<{ w: Work; seen: boolean } | null> {
  const rec = INC_ID.test(id) ? (await t.getMany<Raw>(INCIDENT_KIND, [id]))[0] : undefined; if (!rec) return null;
  const w = await workOf(t, rec); return { w, seen: seesIncident(t.actor, w.x) };
}
/** What the rules ask about the requests and records of an incident. */
export const stateOf = (w: Work) => ({ closing: !!w.closing, decided: !!currentDecision(w.decisions), sent: w.notices.some((n) => n.status === "Sent"), pending: !!w.pending });
export const add = (w: Work, t: Told, occurredAt?: number): void => { w.told.push({ t, ...(occurredAt ? { occurredAt } : {}) }); };
/** Notices that are new or changed, with their entries. `quiet`: the operation writes its own. */
export function applyNotices(w: Work, c: NoticeChange, quiet = false): void {
  w.notices = withChange(w.notices, c); if (quiet) return;
  for (const n of c.add) add(w, TELL.noticeAdded(w.x.id, n)); for (const n of c.update) add(w, TELL.noticeChanged(w.x.id, n));
}
/** The notices the company's rules in force ask for now. */
export async function askRules(w: Work): Promise<void> {
  applyNotices(w, noticesFor(w.x, rulesOf((await w.t.list<IncidentRule>(INCIDENT_RULE_KIND)).map((r) => r.data)), w.notices, w.t.now, currentDecision(w.decisions)));
}
export const decidersOf = (s: Setup, x: Incident): BreachDeciders => breachDeciders(s.setting, s.members, x);
export const namesOf = (s: Setup, ids: readonly string[]): string[] => ids.map((id) => s.members.find((m) => m.id === id)?.name ?? "Former member");
/** Names on the incident the people who decide by their duty and would not see it. Answers who was named. */
export function nameByDuty(w: Work, s: Setup): string[] {
  const ids = decidersToName(decidersOf(s, w.x), s.members, w.x); if (!ids.length) return ids;
  w.x = { ...w.x, accessIds: [...w.x.accessIds, ...ids] }; add(w, TELL.named(w.x.id, namesOf(s, ids), true)); return ids;
}
/** While the breach decision is missing, whoever makes it by their duty is named on the incident; when the assessment opens they are all told. An
 *  old row counts as opened by its first change, because nobody was told of it before. */
export function openAssessment(w: Work, s: Setup, wasOpen: boolean): void {
  if (!assessmentOpen(w.x) || !decisionMissing(w.x, w.decisions)) return;
  const opened = !wasOpen || w.old; if (opened) add(w, TELL.assessmentOpened(w.x.id));
  const before = decidersOf(s, asIncident(w.rec.data)).deciders.map((m) => m.id); const named = nameByDuty(w, s); const now = decidersOf(s, w.x).deciders.map((m) => m.id);
  const to = opened ? now : now.filter((id) => named.includes(id) || !before.includes(id)); if (to.length) w.say.push({ ids: to, text: SAY.decide(w.x), mail: mailOf("decide", w.x) });
}

/** Stores the change and answers the record's version after it. `by`: who did it (SYSTEM: nobody, a time ran out). `light`: the incident's own row is
 *  stored only when it changed (a reminder), so somebody who is writing meanwhile is not refused. */
export async function save(w: Work, by?: By, light = false): Promise<number> {
  const { t, x } = w; const id = w.rec.id; const system = by === SYSTEM; const who = by ?? { id: t.actor.id, name: t.actor.name }; let version = w.rec.version;
  const facts = listFacts(x, w); const was = asIncident(w.rec.data);
  if (!light || w.old || JSON.stringify({ ...x, ...facts }) !== JSON.stringify(was)) { await t.update(INCIDENT_KIND, id, storedIncident({ ...x, ...facts }), version); version++; }
  for (const n of w.notices) {
    const has = w.stored.get(n.id); if (!has) await t.insert(INCIDENT_NOTICE_KIND, n.id, n); else if (has.data !== n) await t.update(INCIDENT_NOTICE_KIND, n.id, n, has.version);
  }
  await tellTimeline(t, id, w.told, who, system);
  for (const s of w.say) {
    const ids = [...new Set(s.ids.filter((v): v is string => !!v && (system || v !== t.actor.id)))]; if (!ids.length) continue;
    for (const [to, role] of await t.activeRoles(ids)) {
      if (!isInternal(role) || (!s.path && !seesIncident({ id: to, role }, x))) continue;
      const path = s.path ?? incPathFor(role, id); await t.notify(to, s.text, path); if (s.mail) w.mails.push({ to, mail: s.mail, path });
    }
  }
  return version;
}
/** The timeline entries of one change, numbered without a gap (the incident's row is locked), each with its audit entry: ids and codes only. */
export async function tellTimeline(t: WsTx, id: string, told: Work["told"], who: By = t.actor, system = false): Promise<void> {
  if (!told.length) return; let n = await t.count(INCIDENT_EVENT_KIND, { incidentId: id });
  for (const { t: k, occurredAt } of told) {
    const eid = incEventId(id, ++n); await t.insert(INCIDENT_EVENT_KIND, eid, { id: eid, incidentId: id, at: t.now, ...(occurredAt ? { occurredAt } : {}), byId: who.id, by: who.name, code: k.code, text: k.text } satisfies IncidentEvent);
    await t.audit(auditAction(k.code), k.audit, CAT, system, { record: { kind: INCIDENT_KIND, id } });
  }
}

/* ---------- deadlines and reports nobody looked at ---------- */
const DUE_SCAN_MAX = 100_000;
/** Whether somebody could decide by duty and not see an incident: Company Admins see every one. */
const decidesUnseen = (s: Setup): boolean => s.setting !== "admin" && s.members.some((m) => m.active && !isCompanyAdmin(m.role) && DECIDE.some((x) => m.duties.includes(x)));
/** The incidents somebody has to be told of now, at most `max`: first those whose breach decision is missing while nobody who makes it sees them, then the
 *  reminders that are due, oldest first. Reads only what can be due: open notices with a deadline, old rows that still run on their clock, and
 *  reports older than a day. */
async function dueNow(t: WsTx, s: Setup, max: number): Promise<string[]> {
  const ids = new Set<string>(); const scan = async <T,>(kind: string, where: Parameters<WsTx["scan"]>[1], due: (r: Rec<T>) => string | null) => {
    if (ids.size < max) await t.scan<T>(kind, where, (b) => { for (const r of b) { const id = due(r); if (id && ids.size < max) ids.add(id); } return ids.size < max; }, { max: DUE_SCAN_MAX });
  };
  if (decidesUnseen(s)) await scan<Raw>(INCIDENT_KIND, { needsDecision: true }, (r) => (decidersUnaware(s.setting, s.members, asIncident(r.data), []) ? r.id : null)); // `needsDecision`: none counts yet
  await scan<IncidentNotice>(INCIDENT_NOTICE_KIND, { status: { in: ["Waiting for decision", "Due"] }, dueAt: { gte: 0 } }, (r) => (stageDue(r.data, t.now) ? r.data.incidentId : null));
  await scan<Raw>(INCIDENT_KIND, { status: "Investigating", leadId: null, nextDueAt: { gte: 0 } }, (r) => { const n = legacyNotice(r.data); return n && stageDue(n, t.now) ? r.id : null; });
  if (ids.size < max) await t.scan<Raw>(INCIDENT_KIND, { status: "Reported", reportedAt: { lt: t.now - TRIAGE_WAIT } }, async (b) => {
    const xs = b.map((r) => asIncident(r.data)).filter((x) => triageReminderDue(x, t.now)); if (!xs.length) return true; const own = new Map<string, IncidentNotice[]>(); // a deadline's reminder may have said it today: that is on the notice
    await t.scan<IncidentNotice>(INCIDENT_NOTICE_KIND, { incidentId: { in: xs.map((x) => x.id) } }, (ns) => { for (const { data: n } of ns) own.set(n.incidentId, [...(own.get(n.incidentId) ?? []), n]); }, { max: DUE_SCAN_MAX });
    for (const x of xs) if (ids.size < max && triageReminderDue(x, t.now, own.get(x.id))) ids.add(x.id); return ids.size < max;
  }, { max: DUE_SCAN_MAX });
  return [...ids];
}
/** Gives the reminders one incident is due, each once: it is stamped in the same unit of work. Who decides about it and does not see it is named and told. */
async function remind(t: WsTx, s: Setup, id: string): Promise<Outgoing[]> {
  const w = await ownWork(t, id); if (!w || isFinal(w.x.status)) return []; const active = s.members.filter((m) => m.active);
  const r = dueReminders(w.x, w.notices, t.now);
  for (const { n, stage } of r.stages) { w.notices = w.notices.map((k) => (k.id === n.id ? stampStage(k, stage, t.now) : k)); add(w, TELL.reminded(id, n, stage)); }
  const decide = decidersOf(s, w.x).deciders.map((m) => m.id);
  for (const { n, stage, about, more } of r.messages) w.say.push({ ids: about.flatMap((k) => remindedOf(w.x, active, k, decide, (m) => seesIncident(m, w.x))), text: SAY.deadline(w.x, n, stage, more), mail: deadlineMail(w.x, n, stage, more) });
  if (r.waits) {
    w.x = { ...w.x, notified: { ...w.x.notified, triage: t.now } }; const first = nearestDue(w.notices); add(w, TELL.triageWaiting(id));
    w.say.push({ ids: active.filter((m) => opensIncidents(m.role)).map((m) => m.id), text: SAY.triageWaiting(w.x, first), mail: mailOf("triage", w.x, first) });
  }
  const unaware = decidersUnaware(s.setting, s.members, w.x, w.decisions); if (!r.stages.length && !r.waits && !unaware) return []; if (w.old || unaware) openAssessment(w, s, !w.old);
  await save(w, SYSTEM, true); return w.mails;
}
/** An email that did not go, as it is true now, or null: the person sees the incident no more, or it is settled. */
function mailAgain(w: Work | null, s: Setup, to: string, k: MailRef, now: number): Outgoing | null {
  const m = s.members.find((p) => p.id === to && p.active); if (!w || !m || isFinal(w.x.status) || !seesIncident(m, w.x)) return null; const out = (mail: OneMail): Outgoing => ({ to, mail, path: incPathFor(m.role, w.x.id) });
  if (k.what === "deadline") { const n = w.notices.find((x) => x.id === k.notice); return n && isOpenNotice(n) && n.dueAt !== null ? out(deadlineMail(w.x, n, now >= n.dueAt ? "overdue" : (k.stage as Stage), alsoPressing(w.x, w.notices, n, now))) : null; }
  if (k.what !== "decide") return w.x.status === "Reported" ? out(mailOf(k.what, w.x, nearestDue(w.notices))) : null;
  const d = currentDecision(w.decisions); return assessmentOpen(w.x) && !w.pending && (!d || (d.confirmedAt ?? d.at) < k.at) && decidersOf(s, w.x).deciders.some((p) => p.id === to) ? out(mailOf("decide", w.x)) : null;
}
/** The reminders that are due in this company, and the emails that did not go before (docs/security/EXCEPTIONS.md EX-11): run when somebody opens an incident, the module or My Work, and by the
 *  scheduler's job 35. One unit of work for each incident, so a conflict with somebody's change leaves only that one for the next run. A page's read does a
 *  little and quickly; the job does more, in the time its run has left (`left`, milliseconds). `s`: when the caller has it already. `failed`: the emails that were
 *  refused or not finished. Call it outside a unit of work (connGuard.ts). */
export async function sweepIncidents(d: Deps, a: Actor, lim: { max?: number; budgetMs?: number; left?: () => number; s?: Setup } = {}): Promise<{ changed: number; more: boolean; failed: number }> {
  const job = a.role === "system"; const left = lim.left ?? (() => Infinity); const max = lim.max ?? (job ? 500 : 25); const until = performance.now() + (lim.budgetMs ?? (job ? Math.min(20_000, Math.max(1_000, left())) : 1_000));
  const me: Actor = { id: "", name: SYSTEM.name, role: "system", tenantId: a.tenantId, ip: "system" }; const s = lim.s ?? await setupOf(d, me);
  const { ids, kept } = await d.ws.tx(me, d.now(), async (t) => ({ ids: await dueNow(t, s, max), kept: await takeKept(t) })); if (!ids.length && !kept.size) return { changed: 0, more: false, failed: 0 };
  const mails: Outgoing[] = []; let changed = 0;
  for (const id of ids) {
    if (changed && performance.now() > until) break;
    try { mails.push(...await d.ws.tx(me, d.now(), (t) => remind(t, s, id))); changed++; } catch (e) { if (!(e instanceof WsConflict)) throw e; }
  }
  if (kept.size) mails.push(...await d.ws.tx(me, d.now(), async (t) => {
    const works = new Map<string, Work | null>(), out: Outgoing[] = []; for (const [to, k] of kept) for (const r of k.about) { if (!works.has(r.id)) works.set(r.id, (await readWork(t, r.id))?.w ?? null); const m = mailAgain(works.get(r.id)!, s, to, r, t.now); if (m) out.push(m); } return out;
  }, { readOnly: true }));
  const failed = await sendMails(d, me, s.emails, mails, job ? mailMs(left()) : PAGE_MAIL_MS, kept); return { changed, more: changed < ids.length || ids.length >= max, failed };
}
