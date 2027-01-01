/* Server-only. What people do on one incident (lib/incidentApi.ts OpBodies; docs/security/SOD_MATRIX.md section 41; draft for compliance review). Each
   operation asks its rule in lib/incident*.ts, then says what changes; incidentStore.ts stores it. `need` answers 403 (this person may not, or the
   incident does not allow it now), `given` 400 (what was typed). Nothing here reads the directory or sends an email: that is done before and after the
   unit of work (connGuard.ts). The breach decision and the two kinds of request that end elsewhere are in incidents.ts. */
import { askAgainBlock, BREACH_PENDING, currentDecision, deciderIdsOf, lastDeciderBlock, mergeDeciderBlock } from "@/lib/incidentDecision";
import { CLOSE_KIND, CLOSE_TTL_MS, closeTitle } from "@/lib/incidentKinds";
import { addNoticeBlock, moveDeadlines, newNotice, recordSend, sendBlock, settleEnded, settleNoData, waiveBlock, waiveNotice, rulesOf, type IncidentRule, type NoticeChange, type NoticeInput, type SendInput } from "@/lib/incidentRules";
import { mergeInto } from "@/lib/incidentMerge";
import { actionInputBlock, CLOSE_APPROVERS, closeAskBlock, closeForbid, closersOf, noCloserFor, ownReport, REVIEW_LABEL, reviewBlock, reviewInputBlock, type ReviewField } from "@/lib/incidentSteps";
import { mailOf, reporterText, SAY, TELL } from "@/lib/incidentTexts";
import { ASSESSMENT_LABEL, assessBlock, assessmentInputBlock, assessmentOpen, awareBlock, chooseLeadBlock, detailsInputBlock, handleBlock, INCIDENT_KIND, INCIDENT_RULE_KIND, INC_ID, linkBlock, mergeBlock, moveOf, namedPersonBlock, namePeopleBlock, noteBlock, noteInputBlock, notIncidentBlock, pastBlock,
  personalDataBlock, reasonText, restrictBlock, seesIncident, setLeadBlock, transitionBlock, unlinkBlock, unrestrictBlock, withLead, withStatus, LIMITS,
  type AssessmentField, type Incident, type IncidentNotice, type IncidentType, type LinkKind, type OutcomeKind, type PersonalData, type Severity } from "@/lib/incidents";
import type { ClosePayload, IncidentOp } from "@/lib/incidentApi";
import { invalid, missing, readsModule, refuse, type Member } from "./common";
import { add, applyNotices, askRules, decidersOf, nameByDuty, namesOf, openAssessment, ownWork, save, stateOf, type Setup, type Work } from "./incidentStore";
import { createIssueIn } from "./issues";
import { workOwnerIn } from "./risk";
import type { Actor, WsTx } from "./store";

type Body = Record<string, unknown>;
const need = refuse;
const given = (why: string | null | undefined): void => { if (why) invalid(why); };
/** A text as it was sent; anything else counts as not written. */
const said = (v: unknown): string => (typeof v === "string" ? v : "");
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && !!x))] : []);
const NOTHING = detailsInputBlock({})!; // "Nothing to change."
/** A reason long enough, to ask a rule whether the person may at all before it reads what they wrote. */
const WRITTEN = "x".repeat(LIMITS.reason.min);

/** The records an incident links to: where they are kept, and the module a person opens them in. */
export const LINKED: Readonly<Record<LinkKind, { kind: string; mod: string }>> = { risk: { kind: "risk", mod: "risk" }, vendor: { kind: "vendor", mod: "vendors" }, issue: { kind: "issue", mod: "issues" }, control: { kind: "control", mod: "controls" }, "ai-system": { kind: "ai-system", mod: "ai" } };
/** One record of another module: not found unless the person's role opens that module. */
async function other(t: WsTx, kind: string, mod: string, id: unknown, what: string): Promise<{ name?: unknown; title?: unknown }> {
  const rec = typeof id === "string" && id && id.length <= 100 && readsModule(t.actor, mod) ? (await t.getMany<{ name?: unknown; title?: unknown }>(kind, [id]))[0] : undefined; return rec ? rec.data : missing(what);
}
const noticeOf = (w: Work, id: unknown): IncidentNotice => w.notices.find((n) => n.id === id) ?? missing("Notice");
/** The person who reported it hears how it ended: neutral, and the way to My Work only. */
export function tellReporter(w: Work): void { const x = w.x; w.say.push({ ids: [x.reporterId], text: reporterText(ownReport(x, { id: x.reporterId, role: "" })), path: "/ws/work" }); }
/** The end of an incident without a second person: what is still open on it is settled, and its reporter hears of it. */
function end(w: Work, to: "Merged" | "Not an incident", more: Partial<Incident>, c: NoticeChange): void {
  const a = w.t.actor; w.x = { ...withStatus(w.x, to), closedAt: w.t.now, closedBy: a.name, closedById: a.id, ...more }; applyNotices(w, c); tellReporter(w);
}

interface OpCtx { b: Body; s: Setup; /** the active members */ ms: readonly Member[]; me: Actor }
type Extra = Record<string, unknown>;
type Op = (w: Work, c: OpCtx) => Promise<Extra | void> | Extra | void;
export const OPS: { readonly [K in Exclude<IncidentOp, "decide">]: Op } = {
  async move(w, { b, me }) {
    const c = stateOf(w); const from = w.x.status; const to = said(b.to); need(transitionBlock(me, w.x, to, undefined, c)); const m = moveOf(from, to)!; const note = m.note ? said(b.note) : undefined; given(transitionBlock(me, w.x, to, note, c));
    w.x = withStatus(w.x, m.to); add(w, TELL.moved(w.x.id, from, m.to, note)); if (m.to === "Triage") await askRules(w);
  },
  "not-incident"(w, { b, me }) {
    const c = stateOf(w); need(notIncidentBlock(me, w.x, undefined, c) ?? (c.pending ? BREACH_PENDING : null)); const why = said(b.why); given(reasonText(why));
    add(w, TELL.dismissed(w.x.id, why)); end(w, "Not an incident", { outcome: why.trim(), outcomeKind: "Not an incident" }, settleEnded(w.notices, "Not an incident", me, w.t.now));
  },
  async merge(w, { b, me, s }) {
    const c = stateOf(w); need(mergeBlock(me, w.x, undefined, undefined, c) ?? (c.pending ? BREACH_PENDING : null));
    const id = said(b.into); const why = said(b.why);
    const found = id === w.x.id ? w : await ownWork(w.t, id); const to = found && seesIncident(me, found.x) ? found : null; given(mergeBlock(me, w.x, to?.x ?? null, why, { ...c, intoClosing: !!to?.closing, intoDecided: !!to && (!!to.pending || !!currentDecision(to.decisions)) }));
    const into = to!; given(mergeDeciderBlock(s.setting, s.members, w.x, into.x, into.pending?.requestedBy)); const from = { x: w.x, notices: w.notices }; add(w, TELL.merged(w.x.id, into.x.id, why)); end(w, "Merged", { mergedInto: into.x.id, outcome: why.trim() }, settleEnded(w.notices, { mergedInto: into.x.id }, me, w.t.now));
    const was = assessmentOpen(into.x); const rules = rulesOf((await w.t.list<IncidentRule>(INCIDENT_RULE_KIND)).map((r) => r.data)); const got = mergeInto(into, from, rules, w.t.now);
    into.x = got.x; into.notices = got.notices; for (const t of got.told) add(into, t); openAssessment(into, s, was); await save(into); w.mails.push(...into.mails);
  },
  async details(w, { b, me }) {
    need(handleBlock(me, w.x, stateOf(w))); const f = { title: b.title, description: b.description, severity: b.severity, type: b.type }; given(detailsInputBlock(f)); const x = w.x; const fields: string[] = [];
    const title = f.title === undefined ? x.title : said(f.title).trim(), description = f.description === undefined ? x.description : said(f.description).trim(), severity = (f.severity ?? x.severity) as Severity | null, type = (f.type ?? x.type) as IncidentType | null;
    if (title !== x.title) fields.push("title"); if (description !== x.description) fields.push("what happened"); if (fields.length) add(w, TELL.details(x.id, fields));
    if (severity && severity !== x.severity) add(w, TELL.severity(x.id, x.severity, severity)); if (type && type !== x.type) add(w, TELL.type(x.id, type)); if (!w.told.length) given(NOTHING);
    w.x = { ...x, title, description, severity, type }; if (severity !== x.severity) await askRules(w);
  },
  lead(w, { b, me, s }) {
    const c = { ...stateOf(w), deciderIds: deciderIdsOf(w.decisions, w.pending?.requestedBy) }; need(chooseLeadBlock(me, w.x, c)); const m = s.members.find((k) => k.id === b.memberId); given(setLeadBlock(me, w.x, m, c) ?? lastDeciderBlock(s.setting, s.members, w.x, m, w.pending?.requestedBy));
    w.x = withLead(w.x, m!); add(w, TELL.lead(w.x.id, m!.name)); w.say.push({ ids: [m!.id], text: SAY.lead(w.x) });
  },
  people(w, { b, me, s }) {
    need(namePeopleBlock(me, w.x, stateOf(w))); const on = ids(b.add), off = ids(b.remove).filter((id) => w.x.accessIds.includes(id)); if (!on.length && !off.length) given(NOTHING);
    for (const id of on) given(namedPersonBlock(s.members.find((m) => m.id === id), w.x));
    w.x = { ...w.x, accessIds: [...w.x.accessIds.filter((id) => !off.includes(id)), ...on] };
    if (on.length) { add(w, TELL.named(w.x.id, namesOf(s, on))); w.say.push({ ids: on, text: SAY.named(w.x) }); } for (const n of namesOf(s, off)) add(w, TELL.unnamed(w.x.id, n));
  },
  restrict(w, { me }) { need(restrictBlock(me, w.x, stateOf(w))); w.x = { ...w.x, restricted: true }; add(w, TELL.restricted(w.x.id, true)); },
  unrestrict(w, { b, me }) { need(unrestrictBlock(me, w.x, WRITTEN, stateOf(w))); const why = said(b.why); given(reasonText(why)); w.x = { ...w.x, restricted: false }; add(w, TELL.restricted(w.x.id, false, why)); },
  aware(w, { b, me }) {
    const c = { ...stateOf(w), sentAt: w.notices.flatMap((n) => n.sends.map((k) => k.sentAt)) }; const why = said(b.why); need(handleBlock(me, w.x, c)); given(pastBlock("The time you became aware", b.at, w.t.now)); need(awareBlock(me, w.x, b.at, WRITTEN, w.t.now, c)); given(reasonText(why));
    const from = w.x.awareAt, at = b.at as number; w.x = { ...w.x, awareAt: at }; const moved = moveDeadlines(w.notices, at); applyNotices(w, moved, true); add(w, TELL.aware(w.x.id, from, at, why, moved.update.length));
  },
  async "personal-data"(w, { b, me }) {
    const c = stateOf(w); const why = said(b.why); need(handleBlock(me, w.x, c)); if (b.answer !== "yes" && b.answer !== "no") given(personalDataBlock(me, w.x, null, "", c));
    need(personalDataBlock(me, w.x, b.answer, WRITTEN, c) ?? (b.answer === "no" && c.pending ? BREACH_PENDING : null)); given(personalDataBlock(me, w.x, b.answer, why, c));
    const from = w.x.personalData, to = b.answer as PersonalData; w.x = { ...w.x, personalData: to }; add(w, TELL.personalData(w.x.id, from, to, why)); if (to === "no") applyNotices(w, settleNoData(w.notices, me, w.t.now)); else await askRules(w);
  },
  note(w, { b, me }) { need(noteBlock(me, w.x, stateOf(w))); given(noteInputBlock({ text: b.text, occurredAt: b.occurredAt }, w.t.now)); add(w, TELL.note(w.x.id, said(b.text)), typeof b.occurredAt === "number" ? b.occurredAt : undefined); },
  async attach(w, { b, me }) {
    const c = stateOf(w); need(handleBlock(me, w.x, c)); given(linkBlock(me, w.x, { kind: b.kind, id: b.id }, c)); const kind = b.kind as LinkKind; const k = LINKED[kind]; const r = await other(w.t, k.kind, k.mod, b.id, "Record"); const id = said(b.id);
    w.x = { ...w.x, links: [...w.x.links, { kind, id, name: (said(r.name) || said(r.title) || id).slice(0, 200), at: w.t.now, byId: me.id }] }; add(w, TELL.linked(w.x.id, { kind, id }, true));
  },
  detach(w, { b, me }) {
    const c = stateOf(w); need(handleBlock(me, w.x, c)); given(unlinkBlock(me, w.x, { kind: b.kind, id: b.id }, c)); const l = w.x.links.find((k) => k.kind === b.kind && k.id === b.id)!;
    w.x = { ...w.x, links: w.x.links.filter((k) => k !== l) }; add(w, TELL.linked(w.x.id, l, false));
  },
  assessment(w, { b, me }) {
    need(assessBlock(me, w.x, stateOf(w))); given(assessmentInputBlock(b)); const was = w.x.assessment; const changed = (Object.keys(b) as AssessmentField[]).filter((k) => said(b[k]).trim() !== (was[k] ?? "")); if (!changed.length) given(NOTHING);
    w.x = { ...w.x, assessment: { ...was, ...Object.fromEntries(changed.map((k) => [k, said(b[k]).trim()])) } }; add(w, TELL.assessment(w.x.id, changed.map((k) => ASSESSMENT_LABEL[k])));
  },
  "ask-decision"(w, { b, me, s }) {
    const c = stateOf(w); need(askAgainBlock(me, w.x, c.decided, c)); const why = said(b.why); given(reasonText(why)); add(w, TELL.decisionAsked(w.x.id, why));
    const d = decidersOf(s, w.x); need(d.nobody); nameByDuty(w, s); w.say.push({ ids: d.deciders.map((m) => m.id), text: SAY.decideAgain(w.x), mail: mailOf("decide", w.x) });
  },
  async notice(w, { b, me }) {
    const c = stateOf(w); need(addNoticeBlock(me, w.x, { recipient: "other", name: "Name", hours: null, dueAt: null, source: "Source" }, c)); const f = { recipient: b.recipient, name: b.name, hours: b.hours ?? null, dueAt: b.dueAt ?? null, source: b.source }; given(addNoticeBlock(me, w.x, f, c));
    const from = said(b.commitmentId) || undefined; if (from) await other(w.t, "commitment", "commitments", from, "Commitment");
    const n = newNotice(w.x, w.notices, f as NoticeInput, w.t.now, from); applyNotices(w, { add: [n], update: [] }); return { noticeId: n.id };
  },
  async "notice-sent"(w, { b, me }) {
    const c = stateOf(w); const n = noticeOf(w, b.noticeId); need(sendBlock(me, w.x, n, undefined, w.t.now, c)); const f = { sentAt: b.sentAt, channel: b.channel, reference: b.reference ?? "", note: b.note ?? "", ...(b.evidenceId ? { evidenceId: b.evidenceId } : {}) };
    given(sendBlock(me, w.x, n, f, w.t.now, c)); if (f.evidenceId) await other(w.t, "evidence", "evidence", f.evidenceId, "Evidence");
    const next = recordSend(n, f as SendInput, me, w.t.now); applyNotices(w, { add: [], update: [next] }, true); add(w, TELL.noticeSent(w.x.id, n, b.sentAt as number, next.sends.at(-1)!.late, n.sends.length > 0));
  },
  "notice-waive"(w, { b, me }) {
    const c = { ...stateOf(w), others: w.notices }; const n = noticeOf(w, b.noticeId); need(waiveBlock(me, w.x, n, undefined, c)); const why = said(b.why); given(reasonText(why));
    applyNotices(w, { add: [], update: [waiveNotice(n, why, me, w.t.now)] }, true); add(w, TELL.noticeWaived(w.x.id, n, why));
  },
  review(w, { b, me }) {
    need(reviewBlock(me, w.x, stateOf(w))); given(reviewInputBlock(b)); const changed = (Object.keys(b) as ReviewField[]).filter((k) => said(b[k]).trim() !== w.x[k]); if (!changed.length) given(NOTHING);
    w.x = { ...w.x, ...Object.fromEntries(changed.map((k) => [k, said(b[k]).trim()])) }; add(w, TELL.review(w.x.id, changed.map((k) => REVIEW_LABEL[k])));
  },
  async action(w, { b, me, ms }) {
    const c = stateOf(w); need(reviewBlock(me, w.x, c)); given(actionInputBlock({ title: b.title, severity: b.severity, ownerId: b.ownerId, dueDate: b.dueDate }) ?? linkBlock(me, w.x, { kind: "issue", id: "new" }, c)); const m = workOwnerIn(ms, me, { id: b.ownerId }, "issues", false);
    const x = await createIssueIn(w.t, { title: said(b.title).trim(), sev: said(b.severity), owner: { id: m.id, name: m.name }, dueDate: said(b.dueDate), source: w.x.id });
    w.x = { ...w.x, links: [...w.x.links, { kind: "issue", id: x.id, name: x.title, at: w.t.now, byId: me.id, action: true }] }; add(w, TELL.action(w.x.id, x.id)); return { issueId: x.id };
  },
  async close(w, { b, me, s }) {
    const c = stateOf(w); need(closeAskBlock(me, w.x, w, undefined, c)); given(closeAskBlock(me, w.x, w, { kind: b.kind, text: b.text }, c));
    const ask = { tier: s.tier, requesterId: me.id }; const able = closersOf(s.members, w.x, ask); if (!able.length) need(noCloserFor(s.members, w.x, ask)); const kind = b.kind as OutcomeKind; const payload: ClosePayload = { incidentId: w.x.id, outcomeKind: kind, text: said(b.text).trim() };
    const a = await w.t.request({ kind: CLOSE_KIND, title: closeTitle(w.x.id), subject: w.x.id, payload: { ...payload }, needs: 1, approverRoles: [...CLOSE_APPROVERS], forbid: closeForbid(w.x), ttlMs: CLOSE_TTL_MS });
    add(w, TELL.closeAsked(w.x.id, kind)); w.say.push({ ids: able.map((m) => m.id), text: SAY.closeAsked(w.x) }); return { requestId: a.id };
  },
};
/** Locks the other incident of a merge first when its number is lower, so two merges at the same moment never wait for each other. */
export async function lockFirst(t: WsTx, id: string, op: string, b: Body): Promise<void> {
  const into = op === "merge" ? said(b.into) : ""; const n = (v: string) => Number(v.slice(4)); if (INC_ID.test(into) && n(into) < n(id)) await t.get(INCIDENT_KIND, into);
}
/** Whether a person of the company may read the records an incident links to, by their module. */
export const opensLinked = (a: Actor) => (k: LinkKind): boolean => readsModule(a, LINKED[k].mod);
