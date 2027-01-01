/* What happens to an emergency policy change that is not approved in time (SOD_MATRIX section 5): its retrospective approval was
   rejected, or not given by the deadline (5 business days). One admin's emergency publication does not stay the live policy without a second
   person: the latest earlier version that was properly approved is live again; with none, the change goes back to draft for the normal review
   (unless a newer draft already exists, in which case it is withdrawn).
   An emergency version and its exception are matched by the exception's id, never by the version number. A version that names no exception is
   matched by its number, and only when exactly one version and one exception can be meant; otherwise nothing is matched (deny by default).
   An emergency version in force without an approval is settled by a Company Admin: they put the last approved version back in force, or start a
   normal approval of the text (unapprovedInForce, restoreApproved).
   A normal approval that was started settles the matter only while it is under way: sent back to draft after its review, or with another text
   than the one in force, it leaves the decision with the admins again. A change that returns to draft takes a new number: a number
   stands for one text.
   Owner decision 2026-12-29: once an emergency change was rejected or ran out, another emergency publication of that policy is refused until a
   version published after that change went through the normal approval (approved by its named approver, then published). Putting the last
   approved version back, the retrospective approval of another emergency change, and a normal approval that is only started or given but not
   published do not count.
   Owner decision 2026-12-29: one emergency change of a policy waits for its retrospective approval at a time. While one waits, in force or
   already replaced, another emergency publication of that policy is refused.
   Owner decision 2026-12-30: while an emergency change is undecided, who published it and who wrote its text neither are named as the approver of
   the policy's next version nor approve it, unless nobody else in the company could (nextApprovalOf). An emergency change that nobody could
   decide now is accepted, and the person is told before and after (emergencyNobodyText).
   Shared by the server (server/ws/policies.ts) and the demonstration build. Pure: it changes the versions it is given and says what it did;
   the caller saves, logs and tells the owner. */

import { nextMinor } from "./rulesWs";

const WORKING = ["Draft", "In review", "Approved"];
/** Fields of a published version that a version returned to draft no longer has. */
const PUBLISHED_FIELDS = ["emergency", "exceptionId", "effective", "publishedBy", "publishedById", "publishedAt", "approver", "approverId", "approverRole"];

export interface EmergencyVersion {
  ver: string; status: string; emergency?: boolean; exceptionId?: string; supersededAt?: string; withdrawn?: "rejected" | "lapsed";
  /** On an emergency version in force without an approval: the normal approval of its text a Company Admin started (the draft's number). */
  normalApproval?: { ver: string; by: string; byId?: string; at: string };
  /** The version's text, and when it was last submitted for review (kept when it goes back to draft). */ name?: string; body?: string; submittedAt?: string;
}
/** On the draft of such a normal approval: who published its text as an emergency change (never its approver). */
export interface EmergencyPublisher { by: string; byId?: string }
export interface EmergencyException {
  id?: string; ver: string; status: string; /** when it was published */ at?: string;
  /** The end of this day is the deadline for its retrospective approval. */ dueBy?: string;
  /** The first version published through the normal approval after this emergency change (none on older records: read by their dates). */ normallyApproved?: string;
}
type Outcome = "rejected" | "lapsed";
/** `unmatched`: the version the exception published could not be told apart, so nothing was changed. */
export type Unwound<V> = { changed: false; unmatched?: true } | { changed: true; restored: V | null; /** the number of the draft it returned to */ toDraft: string | null };

/** The exceptions a version without an exception id can belong to: those of its number that no version names. */
const unclaimed = (versions: EmergencyVersion[], exceptions: EmergencyException[], ver: string) =>
  exceptions.filter((e) => e.ver === ver && !(e.id && versions.some((v) => v.exceptionId === e.id)));

/** The version an emergency change published: the one that names the exception. None once a rejection or lapse returned it to draft, or when
 *  more than one version can be meant. */
export function emergencyVersionOf<V extends EmergencyVersion>(versions: V[], ex: { id?: string; ver: string }, exceptions: EmergencyException[]): V | undefined {
  const own = ex.id ? versions.filter((v) => v.emergency && v.exceptionId === ex.id) : [];
  if (own.length) return own.length === 1 ? own[0] : undefined;
  const older = versions.filter((v) => v.emergency && !v.exceptionId && v.ver === ex.ver);
  return older.length === 1 && unclaimed(versions, exceptions, ex.ver).length === 1 ? older[0] : undefined;
}
/** Where the retrospective approval of an emergency version stands. Deny by default: a version whose exception is not known, or can be
 *  several with different outcomes, is not approved. */
function standing(v: EmergencyVersion, versions: EmergencyVersion[], exceptions: EmergencyException[]): "Approved" | "Pending" | "Rejected" | "Expired" {
  const xs = v.exceptionId ? exceptions.filter((e) => e.id === v.exceptionId) : unclaimed(versions, exceptions, v.ver);
  if (xs.length && xs.every((e) => e.status === "Approved")) return "Approved";
  if (xs.some((e) => e.status === "Pending")) return "Pending";
  return xs.length && xs.every((e) => e.status === "Rejected") ? "Rejected" : "Expired";
}
/** The latest version before `at` that was in force and properly approved: not withdrawn, and not an emergency change whose own
 *  retrospective approval is anything but Approved. */
function lastApprovedBefore<V extends EmergencyVersion>(versions: V[], at: number, exceptions: EmergencyException[]): V | null {
  return versions.slice(0, at).reverse().find((y) => y.status === "Superseded" && !y.withdrawn && (!y.emergency || standing(y, versions, exceptions) === "Approved")) ?? null;
}
function withdraw<V extends EmergencyVersion>(v: V, prev: V | null, today: string, outcome: Outcome) {
  v.status = "Superseded"; v.supersededAt = today; v.withdrawn = outcome;
  if (prev) { prev.status = "Published"; delete prev.supersededAt; }
}

/**
 * Takes an emergency version out of force. It is always marked withdrawn, so it can never be made live again; when it is still the live
 * version, the latest earlier version that was properly approved is published again. Versions are listed oldest first.
 */
export function unwindEmergency<V extends EmergencyVersion>(versions: V[], ex: { id?: string; ver: string }, exceptions: EmergencyException[], today: string, outcome: Outcome): Unwound<V> {
  const v = emergencyVersionOf(versions, ex, exceptions);
  if (!v) return { changed: false, unmatched: true };
  if (v.status !== "Published") { if (v.status === "Superseded") v.withdrawn = outcome; return { changed: false }; } // replaced since; never live again
  const prev = lastApprovedBefore(versions, versions.indexOf(v), exceptions);
  if (!prev && !versions.some((y) => WORKING.includes(y.status))) {
    v.status = "Draft"; v.ver = nextMinor(versions.map((y) => y.ver)); // people may have acknowledged its number while it was in force
    for (const k of PUBLISHED_FIELDS) delete (v as Record<string, unknown>)[k];
    return { changed: true, restored: null, toDraft: v.ver };
  }
  withdraw(v, prev, today, outcome);
  return { changed: true, restored: prev, toDraft: null };
}

/** The sentence the change log, the audit entry and the owner's notice use. */
export function unwoundText(ex: { ver: string }, u: Unwound<{ ver: string }>, outcome: Outcome): string {
  const why = outcome === "rejected" ? "its retrospective approval was rejected" : "it was not approved within the deadline";
  if (u.changed === false) return u.unmatched ? `Emergency change v${ex.ver}: ${why}; the record does not say which version it published, so nothing was changed and a company admin decides what stays in force`
    : `Emergency change v${ex.ver}: ${why}; a later version had already replaced it, so nothing else changed`;
  if (u.restored) return `Emergency change v${ex.ver} withdrawn because ${why}; v${u.restored.ver} is the live version again`;
  return u.toDraft ? `Emergency change v${ex.ver} returned to draft because ${why}; the draft is now v${u.toDraft}, and the policy has no live version until a reviewed version is published`
    : `Emergency change v${ex.ver} withdrawn because ${why}; the policy has no live version until the draft in progress is published`;
}

/** The version a reader compares `w` with: the latest one before it that was in force, leaving out the emergency changes that were rejected
 *  or not approved in time (their text was never approved, so what they changed is still a change to review). */
export function previousVersion<V extends EmergencyVersion>(versions: V[], w: V, exceptions: EmergencyException[]): V | null {
  const i = versions.indexOf(w);
  return versions.slice(0, i < 0 ? versions.length : i).reverse().find((v) => (v.status === "Published" || v.status === "Superseded") && !v.withdrawn
    && (!v.emergency || !["Rejected", "Expired"].includes(standing(v, versions, exceptions)))) ?? null;
}

/* ---------- another emergency publication while one waits, or after a rejected or lapsed one ---------- */
/** Why the policy cannot have another emergency publication while one waits for its retrospective approval (null: none waits). The callers
 *  lapse what ran out first. An older record can have several waiting: the latest is named, and each is decided on its own text. */
export function emergencyWaitingBlock(exceptions: EmergencyException[] | undefined): string | null {
  const x = [...(exceptions ?? [])].reverse().find((e) => e.status === "Pending");
  return x ? `Emergency change ${nameOf(x)} of this policy still waits for its retrospective approval${x.dueBy ? `, due by ${x.dueBy}` : ""}. Only one waits at a time. An admin or owner who did not write, edit or publish it decides (on the Regulated plan, an owner or a Compliance Lead). If its text is wrong, ask them to reject it, or have a corrected version approved and published the normal way.` : null;
}
const nameOf = (x: EmergencyException) => (x.id ? `${x.id} (v${x.ver})` : `v${x.ver}`);
/** Notes on the policy's emergency changes that version `ver` was published through the normal approval after them. */
export function noteNormalApproval(exceptions: EmergencyException[], ver: string): void {
  for (const x of exceptions) if (!x.normallyApproved) x.normallyApproved = ver;
}
/** A record without that note: a version in force now or before was approved the normal way after the emergency change was published. Two
 *  dates of the same day do not say which came first, so they do not count (deny by default). */
const approvedAfter = (versions: (EmergencyVersion & { approvedAt?: string })[], x: EmergencyException) =>
  versions.some((v) => !v.emergency && ["Published", "Superseded"].includes(v.status) && !!v.approvedAt && !!x.at && Date.parse(v.approvedAt) > Date.parse(x.at));
/** Why the policy cannot have another emergency publication after a rejected or lapsed one (null: it can). */
export function emergencyRepeatBlock(versions: EmergencyVersion[] | undefined, exceptions: EmergencyException[] | undefined): string | null {
  const x = [...(exceptions ?? [])].reverse().find((e) => (e.status === "Rejected" || e.status === "Expired") && !e.normallyApproved && !approvedAfter(versions ?? [], e));
  return x ? `Emergency change ${nameOf(x)} of this policy was ${x.status === "Rejected" ? "rejected" : "not approved in time"}. This version needs the normal approval. Another emergency change is possible once a version has been approved and published that way.` : null;
}

/* ---------- an emergency version in force without an approval: a Company Admin decides ---------- */
export interface UnapprovedInForce<V> {
  /** the emergency version in force */ version: V; outcome: Outcome;
  /** the version "put back in force" makes live again (null: no earlier version was approved) */ approved: V | null;
  /** the version in progress, if any */ working: V | null;
  /** the version in progress is the normal approval a Company Admin started */ started: boolean;
  /** and it is still on its way to approving the text in force: not sent back to draft after its review, and with the same text */ underWay: boolean;
}
/** A draft that was submitted before: its review ended without an approval (rejected, returned, withdrawn, expired, or its approver became the owner). */
const sentBack = (w: EmergencyVersion) => w.status === "Draft" && !!w.submittedAt;
const sameText = (a: EmergencyVersion, b: EmergencyVersion) => a.name === b.name && a.body === b.body;
/** The policy's emergency version in force whose retrospective approval was rejected or ran out (null: there is none). */
export function unapprovedInForce<V extends EmergencyVersion>(versions: V[] | undefined, exceptions: EmergencyException[] | undefined): UnapprovedInForce<V> | null {
  const vs = versions ?? []; const xs = exceptions ?? [];
  const v = vs.find((y) => y.status === "Published"); if (!v?.emergency) return null;
  const s = standing(v, vs, xs); if (s === "Approved" || s === "Pending") return null;
  const working = vs.find((y) => WORKING.includes(y.status)) ?? null;
  const started = !!working && working.ver === v.normalApproval?.ver;
  return { version: v, outcome: s === "Rejected" ? "rejected" : "lapsed", approved: lastApprovedBefore(vs, vs.indexOf(v), xs), working, started, underWay: started && !sentBack(working!) && sameText(working!, v) };
}
/** Puts the last approved version back in force in place of `s.version`, which is withdrawn for good. */
export function restoreApproved<V extends EmergencyVersion>(s: UnapprovedInForce<V>, today: string): V {
  if (!s.approved) throw new Error(NO_APPROVED_VERSION);
  withdraw(s.version, s.approved, today, s.outcome); return s.approved;
}
export const NOTHING_UNAPPROVED = "The version in force is not waiting for this decision.";
export const NO_APPROVED_VERSION = "No earlier version of this policy was approved. Start a normal approval instead.";
/** Why the last approved version cannot be put back in force (null: it can). */
export const restoreBlock = (s: UnapprovedInForce<{ ver: string }> | null): string | null => (!s ? NOTHING_UNAPPROVED : s.approved ? null : NO_APPROVED_VERSION);
/** Why a normal approval of the text in force cannot be started (null: it can): one version is in progress at a time. */
export const normalApprovalBlock = (s: UnapprovedInForce<{ ver: string }> | null): string | null =>
  !s ? NOTHING_UNAPPROVED : s.working ? `Version v${s.working.ver} is already in progress. Publishing it through its normal approval replaces the version in force.` : null;
/** What My Work and the policy page call the state. */
export const unapprovedText = (s: UnapprovedInForce<{ ver: string }>) =>
  `Emergency change v${s.version.ver} is in force without an approval: ${s.outcome === "rejected" ? "its retrospective approval was rejected" : "it was not approved within the deadline"}`;
/** What became of a normal approval that was started and no longer settles the matter ("": none was, or it is under way). */
export const startedText = (s: UnapprovedInForce<EmergencyVersion>): string => (!s.started || s.underWay ? ""
  : sentBack(s.working!) ? `The normal approval that was started, v${s.working!.ver}, went back to draft without an approval.`
    : `The normal approval that was started, v${s.working!.ver}, no longer has the text in force.`);
/** How long the version stays in force, for the people who read the policy page without deciding this. */
export const inForceUntil = (s: UnapprovedInForce<{ ver: string }>): string => {
  const published = s.working ? `v${s.working.ver} is approved and published` : "";
  return `It stays in force until ${s.underWay ? published : published ? `a company admin decides or ${published}` : "a company admin decides"}.`;
};
/** The started draft waits for the policy's owner to submit it. */
export const waitsForOwner = (s: UnapprovedInForce<EmergencyVersion> | null): boolean => !!s?.started && s.working!.status === "Draft";

/* ---------- the next version while an emergency change is undecided, and an emergency change nobody could decide now ---------- */
/** The versions an emergency change can have published: the one it is matched to, else every one that can be meant (deny by default). */
export function versionsOf<V extends EmergencyVersion>(versions: V[], x: EmergencyException, exceptions: EmergencyException[]): V[] {
  const v = emergencyVersionOf(versions, x, exceptions); return v ? [v] : versions.filter((y) => y.emergency && (y.exceptionId === x.id || y.ver === x.ver));
}
/** The rule of the policy's next version while an emergency change of it is undecided. `people`: who published it or wrote its text. `sole`: nobody
 *  else in the company could approve the version, so they may. */
export interface NextApproval { change: string; people: string[]; sole: boolean }
/** Null: no emergency change is undecided. People are compared by `same` (the server: member ids; the demonstration: names). `involved`: who
 *  published an emergency change or wrote its text. `eligible`: the active people whose role or duty approves policies. `never`: those who never
 *  approve this version (its author and editors, the policy's owner, who submitted it). Recorded nowhere: it is read at every step, so it ends when
 *  the emergency change is decided. */
export function nextApprovalOf<V extends EmergencyVersion, X extends EmergencyException>(versions: V[], exceptions: X[], involved: (x: X, vs: V[]) => string[], eligible: readonly string[], never: readonly string[],
  same: (a: string, b: string) => boolean = (a, b) => a === b): NextApproval | null {
  const open = exceptions.filter((x) => x.status === "Pending"); if (!open.length) return null;
  const has = (list: readonly string[], k: string) => list.some((y) => same(y, k)); const people: string[] = [];
  for (const x of open) for (const k of involved(x, versionsOf(versions, x, exceptions))) if (k && !has(people, k)) people.push(k);
  return { change: open.map(nameOf).join(", "), people, sole: !eligible.some((k) => !has(never, k) && !has(people, k)) };
}
export const nextApprovalText = (change: string): string =>
  `Segregation of duties: emergency change ${change} of this policy is not decided yet, so the person who published it and the people who wrote its text cannot approve the next version. Name another approver (a version in review goes back to draft first), or wait until the change is decided.`;
/** What the approval window says when they may, because nobody else could; and what the audit log and the change log say. */
export const nextApprovalNote = (name: string, change: string): string =>
  `${name} published or wrote emergency change ${change} of this policy, which is not decided yet. They may approve this version because nobody else in the company could. The audit log records this.`;
export const nextApprovalLog = (name: string, change: string): string => `${name} published or wrote emergency change ${change}, not decided yet: allowed because nobody else in the company could approve this version`;
/** An emergency change of a policy that nobody could decide now: before it is published (no `change`), and while it waits. */
export function emergencyNobodyText(x: { dueBy: string; regulated: boolean; change?: string }): string {
  const who = x.regulated ? "owner or Compliance Lead" : "company admin or owner";
  return `Nobody in your company can decide ${x.change ? `emergency change ${x.change}` : "this emergency change"} now. It needs an active ${who} who did not write, edit or publish it. ${x.change ? "It" : "You can still publish it: it"} waits for a decision until the end of ${x.dueBy}. Until then this policy cannot have another emergency change. A change nobody decides in time is taken out of force, and the next version then needs the normal approval. ${x.regulated ? "Resume or invite an owner, or give a colleague the Compliance Lead duty, in Team & Rules." : "Resume or invite an admin or owner in Team & Rules."}`;
}
export const emergencyNobodyLog = (dueBy: string): string => `; nobody in the company can decide it now, so it waits until ${dueBy}`;
export { nameOf as emergencyName };
/** What the screens show of it: `publish`, for a Company Admin before they publish the working version as an emergency change; `waiting`, by exception. */
export interface EmergencyNotes { publish: string | null; waiting: Record<string, string> }
