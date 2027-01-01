/* What an engagement's auditors see of the work done on it before their access (owner decision 2026-12-29). Shared by the server, which decides,
   the screens and the demonstration.
   - A new lead auditor, and the auditors assigned with them, do not see an earlier auditor's information requests and answers, drafted and
     declined findings, control tests and verdicts, unless management ticked "Hand over the earlier work" when it granted the access. A finding
     management accepted is the company's record: every auditor of the engagement sees it. Management keeps seeing everything.
   - The grant stores which work was there and not handed over (`access.earlier`). Whoever did a piece of work still sees it. The same lead given
     access again sees what they saw before.
   - Access granted before this rule stores nothing: the work of anybody but its lead and the auditors assigned with them is not handed over.
   Why management ended an auditor's access is for the company too: auditors read that it ended (withoutAccessReason). So is who decided an
   exception on a control shared with them, and why: they read the exception and its outcome, on the control's page, in its Activity, in the
   shared audit log and in the evidence package (controlForAuditor, requestForAuditor, withoutDecision, logEntryForAuditor). */

import { REASON_WITHHELD, withoutReason, withoutSuspensionReason } from "./suspension";

export interface WorkIds { irs: string[]; findings: string[]; tests: string[]; /** the evidence the verdicts are about */ verdicts: string[] }
/** `at`: when the access was granted (ms), so that the entries of verdicts given before it are left out too; 0 when nothing is held back.
 *  `redone`: the evidence among it that an auditor of this access has judged since; that verdict is theirs to see. */
export interface Earlier extends WorkIds { at: number; redone?: string[] }
interface Item { id: string; status?: string; by?: string; byId?: string; draftedBy?: string; draftedById?: string }
interface AccessLike { auditorId?: string; auditor?: string; fromAt?: string; team?: { auditorId?: string; auditor?: string }[]; earlier?: Earlier }
interface LogShareLike { at?: string }
interface Engagement<I, F, T, V> { irs?: I[]; findings?: F[]; tests?: T[]; verdicts?: Record<string, V>; access?: AccessLike }
type Any = Engagement<Item, Item, Item, { by?: string; byId?: string; before?: { by?: string; byId?: string }[] }>;

/** Nothing held back. */
export const noEarlier = (): Earlier => ({ irs: [], findings: [], tests: [], verdicts: [], at: 0 });
const list = <X,>(x: X[] | undefined): X[] => (Array.isArray(x) ? x : []);
/** Who did it: by user id on the server, by name in the demonstration. */
const authorOf = (x: { by?: string; byId?: string; draftedBy?: string; draftedById?: string }): string => x.byId ?? x.draftedById ?? x.by ?? x.draftedBy ?? "";
const workIds = (a: Any, keep: (author: string) => boolean = () => true): WorkIds => {
  const ids = (xs: Item[] | undefined) => list(xs).filter((x) => keep(authorOf(x))).map((x) => x.id);
  return { irs: ids(a.irs), findings: ids(a.findings), tests: ids(a.tests), verdicts: Object.entries(a.verdicts ?? {}).filter(([, v]) => keep(authorOf(v))).map(([id]) => id) };
};
/** The earlier work the engagement's auditors were not given. */
function earlierOf(a: Any): Earlier {
  const x = a.access; if (!x) return noEarlier(); if (x.earlier) return x.earlier;
  const theirs = [x.auditorId, x.auditor, ...list(x.team).flatMap((m) => [m.auditorId, m.auditor])].filter(Boolean);
  const earlier = (v: { by?: string; byId?: string }) => !theirs.includes(authorOf(v));
  const redone = Object.entries(a.verdicts ?? {}).filter(([, v]) => !earlier(v) && list(v.before).some(earlier)).map(([id]) => id);
  return { ...workIds(a, (author) => !theirs.includes(author)), ...(redone.length ? { redone } : {}), at: Date.parse(`${(x.fromAt ?? "").replace(" ", "T")}:00Z`) || 0 };
}
/** What a new grant stores: nothing held back when the earlier work is handed over; what it was before for the same lead; else all of it. */
export const earlierFor = (a: Any, sameLead: boolean, handOver: boolean, now: number): Earlier => (handOver ? noEarlier() : sameLead ? earlierOf(a) : { ...workIds(a), at: now });

/** Whether the period of the audit log on the engagement was shared for an access that has ended: it is not the next auditor's. One shared since
 *  that access ended is meant for the next one and stays. Times in UTC, to the minute, as they are stored. */
export function logShareEndedWith(x: { status?: string; endedBy?: string; endedAt?: string; endedAtStamp?: string; untilAt?: number } | undefined, p: LogShareLike | null | undefined): boolean {
  if (!p?.at || x?.status !== "ended") return false;
  const end = x.endedBy === "System" && x.untilAt ? new Date(x.untilAt).toISOString().slice(0, 16).replace("T", " ") : x.endedAtStamp ?? `${x.endedAt} 23:59`;
  return p.at < end;
}
/** The engagement's work as one of its auditors sees it (`mine`: whether a piece of work is theirs, by its author). */
export function auditorWork<I extends Item, F extends Item, T extends Item, V extends { by?: string; byId?: string; before?: unknown[] }>(a: Engagement<I, F, T, V>, mine: (author: string) => boolean) {
  const e = earlierOf(a as Any); const held = (ids: string[], x: Item) => ids.includes(x.id) && !mine(authorOf(x));
  const heldFinding = (x: F) => (x.status === "Draft" || x.status === "Rejected") && held(e.findings, x);
  const verdicts = Object.entries(a.verdicts ?? {}); const heldVerdict = ([id, v]: [string, V]) => e.verdicts.includes(id) && !e.redone?.includes(id) && !mine(authorOf(v));
  /* the verdict that counts, or the reader's own earlier one when that is held back; the others (`before`) are for management */
  const shown = ([id, v]: [string, V]): [string, V][] => { const own = heldVerdict([id, v]) ? (v.before as V[] | undefined)?.filter((y) => mine(authorOf(y))).at(-1) : v; if (!own) return []; const { before: _b, ...one } = own; void _b; return [[id, one as V]]; };
  const left = { irs: list(a.irs).filter((x) => held(e.irs, x)), findings: list(a.findings).filter(heldFinding), tests: list(a.tests).filter((x) => held(e.tests, x)), verdicts: verdicts.filter(heldVerdict).map(([id]) => id) };
  const hidden = new Set([...left.irs, ...left.findings, ...left.tests].map((x) => x.id));
  return {
    irs: list(a.irs).filter((x) => !hidden.has(x.id)), findings: list(a.findings).filter((x) => !hidden.has(x.id)), tests: list(a.tests).filter((x) => !hidden.has(x.id)),
    verdicts: Object.fromEntries(verdicts.flatMap(shown)) as Record<string, V>,
    /** how much was not handed over, by kind */ held: { irs: left.irs.length, findings: left.findings.length, tests: left.tests.length, verdicts: left.verdicts.length },
    any: hidden.size > 0 || left.verdicts.length > 0 || !!e.redone?.length,
    /** Whether a log entry tells of that work (`at`: ms; `me`: the reader's name): their Activity and the shared audit log leave it out. */
    hides: (x: { action: string; target: string; actor: string; at?: number }, me: string): boolean =>
      (x.target.match(/\b(?:IR|F|ET|T)-[A-Za-z0-9]+/g) ?? []).some((id) => hidden.has(id)) || (x.action === "audit.evidence.verdict" && (x.at ?? 0) < e.at && x.actor !== me),
  };
}
const ACCESS_ENDED = /^audit\.auditor\.(removed|access\.revoked)$/;
/** An auditor is told that somebody's access to an engagement ended, not why: the reason management gave is for the company. */
export const withoutAccessReason = <T extends { action: string; target: string }>(e: T): T => (ACCESS_ENDED.test(e.action) ? withoutReason(e) : e);
/** Whom an auditor reads as the one who decided it. */
export const DECIDED_BY_COMPANY = "The company";
/** Every action about a control's exception or about restoring it: the module's own and the approvals queue's. */
const EXCEPTION_ENTRY = /^(approval\.)?control\.(exception\.|restore(d$|\.))/;
/** Written by whoever asked, or by System once the time ran out: nothing is decided in them. */
const NOT_A_DECISION = /\.(requested|withdrawn|expired)$/;
/** A request's text up to its id: "Exception for GOV-1 Security policy (AP-101)". What follows is who decided and why. */
const TO_REQUEST_ID = /^(?:(?!\breason: ).)*?\((?:AP-\d+|[0-9a-f]{8}-[0-9a-f-]{27})\)/;
/** The entries of the approvals queue, which name the request by its title and id. */
const OF_THE_REQUEST = /^approval\.|\.applied$/;
/** An attempt to approve an exception while an engagement holds the control frozen: "control GOV-1: exception approval by Casey Morgan refused; ...". */
const REFUSED_TRY = /^(control \S+: exception approval) by .*? refused(?=; populations frozen for )/;
/** A control takes the status its tests give, also when its restore is approved: the entry's actor can be the approver. */
const FOLLOWED = "control.status.followed-tests";
/** What a decision's entry says besides who decided and why. Built from the parts that are known, so other words, as older entries have them,
 *  are left out. */
function outcomeText(action: string, target: string): string {
  if (action === "control.restored" && / approved by .*?; requested by /.test(target)) return target.replace(/ approved by .*?; requested by /, " approved; requested by ");
  const request = OF_THE_REQUEST.test(action) ? TO_REQUEST_ID.exec(target)?.[0] : undefined; const why = /\breason: /.test(target) || (!!request && /^: (?!(approved|rejected) by )/.test(target.slice(request.length)));
  const asked = / \(requester [^()]*\)/.exec(target)?.[0] ?? "", until = /, expires \d{4}-\d{2}-\d{2}$/.exec(target)?.[0] ?? "";
  return `${request ?? `${target.split(/ (?:approved |rejected |waived )?by |; |: |, | \(requester /)[0]}${asked}${until}`}${why ? `; ${REASON_WITHHELD}` : ""}`;
}
/** An entry about the decision on a control's exception or on restoring it, as an external auditor reads it: the outcome, when, and who asked;
 *  never who decided, tried to, or why. An action not known here is treated as a decision. */
export function withoutDecision<T extends { action: string; target: string; actor: string }>(e: T): T {
  if (e.action === FOLLOWED) return { ...e, actor: DECIDED_BY_COMPANY };
  if (e.action === "audit.populations.change_refused" && REFUSED_TRY.test(e.target)) return { ...e, target: e.target.replace(REFUSED_TRY, "$1 refused"), actor: DECIDED_BY_COMPANY, changes: null };
  if (!EXCEPTION_ENTRY.test(e.action) || NOT_A_DECISION.test(e.action)) return e;
  return { ...e, target: outcomeText(e.action, e.target), actor: DECIDED_BY_COMPANY, changes: null, onBehalfOf: null };
}
/** An exception on a control as an external auditor sees it. */
export function exceptionForAuditor<X extends object>(x: X): X { const { decidedBy: _by, decidedReason: _why, ...rest } = x as X & { decidedBy?: string; decidedReason?: string }; void _by; void _why; return rest as X; }
/** A control shared with an external auditor: its exceptions as above, and "Last modified" without the name when that is one of its deciders. */
export function controlForAuditor<C extends { exceptions?: { decidedBy?: string }[] }>(c: C, deciders: readonly string[]): C {
  const s = (c as C & { _stamps?: { updatedBy: string | null } })._stamps; const by = s?.updatedBy;
  const decided = !!by && (deciders.includes(by) || !!c.exceptions?.some((x) => x.decidedBy === by));
  return { ...c, ...(c.exceptions ? { exceptions: c.exceptions.map(exceptionForAuditor) } : {}), ...(decided ? { _stamps: { ...s, updatedBy: DECIDED_BY_COMPANY } } : {}) };
}
/** A control's four-eyes request as an external auditor sees it: its status, without the votes. */
export const requestForAuditor = <A extends { approvals: unknown[]; decidedReason?: string }>(a: A): A => ({ ...a, approvals: [], decidedReason: undefined });
/** An entry of the company's audit log as an external auditor reads it, in the shared log and in the evidence package made for one. Its number
 *  and its hashes stay as they are, so the chain's links can still be followed. */
export const logEntryForAuditor = <T extends { action: string; target: string; actor: string }>(e: T): T => withoutDecision(withoutAccessReason(withoutSuspensionReason(e)));
/** What the shared log and the evidence package say they leave out. */
export const LOG_WITHHELD = "Left out: why a member was suspended or resumed, why an auditor's access ended, and who decided a control exception or the restoring of a control and why, and whose action a control's status followed. Management can tell you.";
export const PACKAGE_WITHHELD = "Withheld: why a member was suspended or resumed, why an auditor's access ended, and who decided a control exception or the restoring of a control and why, and whose action a control's status followed; those entries read \"The company\" as the actor or \"reason withheld\". Their hashes are those of the full entries, so the links between entries hold; company admins read the full entries in Selvara.";
export type HeldCounts = ReturnType<typeof auditorWork>["held"];
/** "2 information requests with their answers, 1 finding drafted or declined": how the grant dialog and the grant's entry name the work. */
export function workText(n: HeldCounts): string {
  const p = (k: number, one: string, many = `${one}s`) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
  return [...p(n.irs, "information request"), ...p(n.findings, "drafted or declined finding"), ...p(n.tests, "control test"), ...p(n.verdicts, "evidence verdict")].join(", ");
}
export const HAND_OVER_LABEL = "Hand over the earlier work";
/** What an auditor reads when work was not handed over to them. */
export const NOT_HANDED_OVER = "The company keeps an earlier auditor's work on this engagement that it did not hand over to you. Ask management if you need it.";
