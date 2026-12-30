/* Policy approvals in the approvals queue, in the demonstration build (owner decision 2026-12-06, item 7; SOD_MATRIX section 5). Submitting a
   version for review opens one `policy.approve` request addressed to the named approver, expiring after the company's policy approval window
   (services/policyWindow.ts; the expiry is stored on the request); the decision runs
   the queue's checks (lib/decisionWhy.ts, the shared rule: not the requester, not a forbidden person, an approver role, not
   expired, one vote) on top of every policy rule, and the version record keeps the outcome. Shared by the policies store
   (features/policies/services/policies.ts), which opens, decides and closes the requests, and the one inbox (lib/approvalsWaiting.ts: My Work
   and the notifications panel), which lists them and may not import a feature. The server does the same (server/ws/policies.ts).
   A version in review without a request (submitted before this change) is decided on its record with the policy rules alone, as before. */
import { DATA } from "./data";
import { approvals, getApproval, type Approval } from "./approvals";
import { decisionWhy } from "./decisionWhy";
import { actsAs, onBehalfOf } from "./delegation";
import { baseRole, getActor, personKey } from "./sod";
import { approvalBlock } from "./rules";
import { API_ON, modAllowed } from "./rbac";
import { addBusinessDays, eligiblePeople, iAm, isoDay, roleReason, samePerson, selfReason } from "./grcSod";
import { POLICY_APPROVE_KIND, POLICY_EMERGENCY_DAYS, policyEmergencyBlock, policyPublisherBlock, policyReviewExpired, requestWindowH } from "./rulesWs";
import { demoSuspended } from "./teamRoles";
import {
  emergencyName, emergencyNobodyText, emergencyWaitingBlock, nextApprovalOf, nextApprovalText, versionsOf, type EmergencyException, type EmergencyNotes, type EmergencyPublisher, type EmergencyVersion, type NextApproval,
} from "./policyEmergency";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A working version as far as its review goes. */
export interface ReviewVersion { status: string; ver: string; name: string; approver?: string; author: string; lastEditor: string; editors: string[]; requestId?: string; emergencyPublisher?: EmergencyPublisher }
const WORKING = ["Draft", "In review", "Approved"];
const workOf = (p: any): ReviewVersion | undefined => ((p?.versions || []) as ReviewVersion[]).find((v) => WORKING.includes(v.status));
export const editorsOf = (w: ReviewVersion) => [w.author, w.lastEditor, ...w.editors];
/** Everyone who never decides on the version: its author and editors and, on a normal approval of an emergency change's text, its publisher. */
export const excludedFrom = (w: ReviewVersion) => [...editorsOf(w), ...(w.emergencyPublisher ? [w.emergencyPublisher.by] : [])];
export const isPublisher = (w: ReviewVersion, name: string | undefined) => !!name && !!w.emergencyPublisher && samePerson(w.emergencyPublisher.by, name);
/** As on the server: the owner never approves or publishes their own policy, however they became the owner; nor does the person who published
 *  the version's text as an emergency change, on the normal approval of that text. */
export const ownerReason = (p: any, w: ReviewVersion, what: string): string | null => (iAm(p.owner) || (w.approver && samePerson(w.approver, p.owner))
  ? `Segregation of duties: the policy owner cannot ${what} their own policy. Return it to draft and name a different approver.` : policyPublisherBlock(isPublisher(w, getActor().name) || isPublisher(w, w.approver)));
/* ---------- owner decision 2026-12-30: an undecided emergency change (lib/policyEmergency.ts, as server/ws/policies.ts) ----------
   Production: the server sends both answers with the policy (GET ws/data/policies) and the screens show them. */
type Published = EmergencyVersion & ReviewVersion; type Undecided = EmergencyException & { by: string };
const involvedIn = (x: Undecided, vs: Published[]) => [x.by, ...vs.flatMap(excludedFrom)];
/** The active admins and owners (the demonstration's deciders of a policy request). */
const deciders = () => eligiblePeople("admin", "owner").map((x) => x.name).filter((n) => !demoSuspended(n));
/** The rule of the policy's next version while an emergency change of it is undecided (null: none is). */
export function nextApprovalFor(p: any): NextApproval | null {
  if (API_ON) return p?.nextApproval ?? null;
  const w = workOf(p); return nextApprovalOf((p?.versions || []) as Published[], (p?.exceptions || []) as Undecided[], involvedIn, deciders(), [p.owner, ...(w ? excludedFrom(w) : [])], samePerson);
}
const isIn = (r: NextApproval, name: string | undefined) => !!name && r.people.some((x) => samePerson(x, name));
/** Why these people (the named approver, and whoever acts for them) cannot approve the working version (null: they may). */
export function nextReason(p: any, ...names: (string | undefined)[]): string | null { const r = nextApprovalFor(p); return r && !r.sole && names.some((n) => isIn(r, n)) ? nextApprovalText(r.change) : null; }
/** Which of them may only because nobody else in the company could (null: neither needs it). */
export function nextSole(p: any, ...names: (string | undefined)[]): { name: string; change: string } | null {
  const r = nextApprovalFor(p); const name = r?.sole ? names.find((n) => isIn(r, n)) : undefined; return name ? { name, change: r!.change } : null;
}
/** The emergency changes nobody could decide now: before the signed-in admin publishes one, and while one waits. */
export function emergencyNotesOf(p: any): EmergencyNotes {
  if (API_ON) return p?.emergencyNotes ?? { publish: null, waiting: {} };
  const vs = (p?.versions || []) as Published[], xs = (p?.exceptions || []) as Undecided[]; const w = workOf(p); const me = getActor(); const waiting: Record<string, string> = {};
  const nobody = (out: string[]) => !deciders().some((n) => !out.some((y) => samePerson(y, n)));
  for (const x of xs) if (x.id && x.status === "Pending" && nobody(involvedIn(x, versionsOf(vs, x, xs)))) waiting[x.id] = emergencyNobodyText({ dueBy: x.dueBy ?? "", regulated: false, change: emergencyName(x) });
  const publish = w && !policyEmergencyBlock(me.base, w.status, emergencyWaitingBlock(xs)) && nobody([me.name, ...excludedFrom(w)]) ? emergencyNobodyText({ dueBy: isoDay(addBusinessDays(new Date(), POLICY_EMERGENCY_DAYS)), regulated: false }) : null;
  return { publish, waiting };
}
/** The approval request of a version in review (undefined: it has none). */
export const reviewRequestOf = (w: ReviewVersion | undefined): Approval | undefined => (w?.status === "In review" && w.requestId ? getApproval(w.requestId) : undefined);
const expired = (a: Approval, now: number) => a.status === "Expired" || (a.status === "Pending" && a.expiresAt <= now);
/** The queue's refusal for the signed-in person on the version's request (null: they may decide it, or the version has no request); an
 *  expired request in the policy's words. Deny by default: a request the version names that cannot be found refuses. `changes`: a request
 *  for changes, which a named approver who lost the admin or owner role may still make (as on the server), so the queue's role check is left
 *  out of it and every other check of the shared rule applies. */
export function queueReason(w: ReviewVersion | undefined, changes = false): string | null {
  if (!w?.requestId || w.status !== "In review") return null;
  const a = getApproval(w.requestId); if (!a) return "The approval request of this version was not found.";
  const why = changes ? changesWhy(a) : decisionWhy(a);
  return why && expired(a, Date.now()) ? policyReviewExpired(requestWindowH(a)) : why;
}
function changesWhy(a: Approval): string | null {
  const me = getActor(); const base = baseRole(me.roleId);
  return approvalBlock({ key: personKey(me.name), base: a.approverRoles.includes(base) ? base : a.approverRoles[0] },
    { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: personKey(a.requestedBy), forbid: a.forbid.map(personKey), votes: a.approvals.map((x) => personKey(x.by)) }, Date.now());
}
/** Why the signed-in person cannot approve the policy's working version (null: they may): the policy rules first, then the queue's. */
export function approveReason(p: any): string | null {
  const w = workOf(p);
  if (!w || w.status !== "In review") return "Only a version in review can be approved.";
  return roleReason("approving a policy", "admin", "owner")
    || (w.approver ? null : "No approver has been named yet.")
    || selfReason("the author or a last editor cannot approve their own policy", ...editorsOf(w))
    || ownerReason(p, w, "approve")
    || nextReason(p, w.approver, getActor().name)
    || (actsAs(w.approver!, reviewRequestOf(w)) ? null : `Only the named approver (${w.approver}) can do this.`)
    || queueReason(w);
}
/** The policy approvals the signed-in person may decide now, each as its request, with exactly the checks of the approval (demonstration:
 *  production lists them from GET ws/data/actionable). A request whose version moved on, or that ran out, is not listed. */
export function policyApprovalsFor(role: string): { a: Approval; policyId: string; onBehalfOf: string | null }[] {
  const now = Date.now(); const me = getActor();
  if (me.roleId !== role || !modAllowed(role, "ws", "policies")) return [];
  const out: { a: Approval; policyId: string; onBehalfOf: string | null }[] = [];
  for (const a of approvals.get().list) {
    if (a.kind !== POLICY_APPROVE_KIND || a.status !== "Pending" || expired(a, now)) continue;
    const p = DATA.policies.find((x: any) => x.id === a.payload.policyId); const w = workOf(p);
    if (!p || !w || w.requestId !== a.id || approveReason(p)) continue;
    out.push({ a, policyId: String(p.id), onBehalfOf: w.approver ? onBehalfOf(w.approver, a) : null });
  }
  return out;
}
