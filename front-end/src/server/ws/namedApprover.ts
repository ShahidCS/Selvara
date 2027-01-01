/* Server-only. The requests addressed to one named approver (a member's MFA reset or password recovery, a policy version's review): who can
   decide one now, and what happens when nobody can. The named approver decides it, or whoever holds a live delegation from them
   (delegation.ts actsAs); a request that needs two approvals is also for everybody else who may give the other one.
   When the named approver can no longer decide it and nobody stands in for them, the person who asked is told once, whatever found it (the
   change that ended their role, duty or membership, or the hourly job): they withdraw it and name someone else. They are never told why the
   approver cannot decide it (owner decision, 2026-12-29), and nothing is withdrawn for them. */
import { deciderBase, dutiesOf, isDuty, type Duty } from "@/lib/duties";
import type { Tier } from "@/lib/governance";
import { POLICY_APPROVE_KIND, holdsDelegation } from "@/lib/rulesWs";
import { RECOVERY_MEMBER } from "@/lib/passwordRecovery";
import { approverGoneText, reviewerGoneText } from "@/lib/requestPath";
import type { ApprovalRow, MemberRow } from "../directory";
import { once } from "../jobStamp";
import { tellAbout } from "./common";
import { requestReader } from "./incidentRequests";
import type { Delegation } from "./delegation";
import type { WsTx } from "./store";

/** The active members who may decide requests, with their duties in force and the company's plan tier; read before the unit of work (connGuard.ts). */
export interface Deciders { tier: Tier; people: ReadonlyMap<string, { role: string; duties: readonly Duty[] }> }
export const decidersFrom = (rows: readonly MemberRow[], tier: Tier): Deciders =>
  ({ tier, people: new Map(rows.filter((m) => m.status === "Active").map((m) => [m.userId, { role: m.role, duties: dutiesOf(m.role, m.duties ?? [], tier).effective }])) });

type Asked = Pick<ApprovalRow, "kind" | "approverRoles" | "forbid" | "requestedBy" | "payload">;
/** Whether this person may decide the request now, by role and duty (the decision's own rule: lib/duties.ts deciderBase, lib/rules.ts approvalBlock),
 *  with the duty the company set for it when the request names one (`payload.authority`). */
export function decides(who: Deciders, id: string, a: Asked): boolean {
  const m = who.people.get(id);
  return !!m && (!isDuty(a.payload.authority) || m.duties.includes(a.payload.authority)) && id !== a.requestedBy && !a.forbid.includes(id) && a.approverRoles.includes(deciderBase(m.role, m.duties, who.tier, a.kind, a.approverRoles));
}
/** The named approver, if they can decide it now, and whoever holds a live delegation from them and can (actsAs: the delegator still holds
 *  their role, and neither raised the request nor is excluded from it). */
export async function namedOrDelegates(t: WsTx, who: Deciders, a: Asked, named: string): Promise<string[]> {
  const out = decides(who, named, a) ? [named] : [];
  if (!holdsDelegation(who.people.get(named)?.role) || a.requestedBy === named || a.forbid.includes(named)) return out;
  for (const { data: x } of await t.find<Delegation>("delegation", { fromId: named, revokedAt: null, until: { gt: t.now } }))
    if (holdsDelegation(who.people.get(x.toId)?.role) && !out.includes(x.toId) && decides(who, x.toId, a)) out.push(x.toId);
  return out;
}
export const namedIn = (a: Pick<ApprovalRow, "payload">): string => (typeof a.payload.approverId === "string" ? a.payload.approverId : "");
/** Whether the named approver's part of a two-person request is done: they voted, or their delegate did for them. */
async function namedVoted(t: WsTx, a: ApprovalRow, named: string): Promise<boolean> {
  if (!a.votes.length) return false;
  return a.votes.some((v) => v.by === named) || Object.values((await t.get<{ delegated: Record<string, string> }>("approval-meta", a.id))?.data.delegated ?? {}).includes(named);
}
/** Who is reminded of a request: with one approval, the named approver and their delegate; with two, or without a name, everybody who may still
 *  decide it. `gone`: it names somebody who cannot decide it any more, and nobody stands in for them. Nobody who already voted, and about an
 *  incident nobody who does not see it or may not decide it (incidentRequests.ts). */
export async function remindersFor(t: WsTx, who: Deciders, a: ApprovalRow): Promise<{ ids: string[]; gone: boolean }> {
  const named = namedIn(a); const voted = new Set(a.votes.map((v) => v.by));
  const why = await requestReader(t, [a], who.tier);
  const all = () => [...who.people].filter(([id, m]) => !voted.has(id) && decides(who, id, a) && why({ id, ...m }, a) === null).map(([id]) => id);
  if (!named || (await namedVoted(t, a, named))) return { ids: all(), gone: false };
  const theirs = (await namedOrDelegates(t, who, a, named)).filter((id) => !voted.has(id));
  return { ids: a.needs < 2 ? theirs : [...new Set([...theirs, ...all()])], gone: !theirs.length };
}
const KINDS = ["mfa-reset-member", RECOVERY_MEMBER, POLICY_APPROVE_KIND];
/** Tells whoever has to name another approver, once per request and approver: the person who asked and, for a policy, its owner. Returns
 *  whether the person acting is one of them now: they get no notice, so the answer to their change tells them. */
export async function tellApproverGone(t: WsTx, a: ApprovalRow): Promise<boolean> {
  const named = namedIn(a); if (!(await once(t, `gone.${a.id}.${named}`))) return false;
  const name = String(a.payload.approver ?? "") || "The named approver"; const policy = a.kind === POLICY_APPROVE_KIND;
  const owner = policy ? (await t.get<{ ownerId?: string }>("policy", String(a.payload.policyId ?? a.subject ?? "")))?.data.ownerId : null;
  for (const id of new Set([owner, a.requestedBy])) if (id && id !== named) await tellAbout(t, id, a, policy ? reviewerGoneText(name, a.title) : approverGoneText(name, a.title));
  return !!t.actor.id && [owner, a.requestedBy].includes(t.actor.id);
}
/** After somebody (`only`; null: the change does not say who) may have lost what let them decide: every open request that names them and that
 *  nobody can decide for them is told.
 *  Returns the titles of the ones the person acting has to name another approver for (tellApproverGone). */
export async function approversGone(t: WsTx, who: Deciders, only: string | null): Promise<string[]> {
  const mine: string[] = [];
  for (const a of await t.pendingApprovals(KINDS, false, 2000)) {
    if (!namedIn(a) || (only && namedIn(a) !== only) || !(await remindersFor(t, who, a)).gone) continue;
    if (await tellApproverGone(t, a)) mine.push(a.title);
  }
  return mine;
}
