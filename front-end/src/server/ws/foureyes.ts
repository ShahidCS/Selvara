/* Server-only. One decision route for the four-eyes requests of modules that apply a change when the last approver signs (production
   programme group 4: vendors, trust, questionnaires). Each module registers its kinds: the module a person must be able to open (a Compliance
   Lead on the Regulated plan decides programme kinds without it: BP-003), and what
   happens on the final approval. The engine's rules are the shared ones (lib/rules.ts): not the requester, not a forbidden person, one vote
   each, an approver role, not expired, a reason of at least 10 characters for approve and reject; only the requester withdraws. The change
   is applied in the same unit of work as the final approval, once. Pending markers are never stored: screens derive them from the requests.
   Approving a privileged kind needs a fresh authenticator code or passkey for that request (BP-029, decisionGate.ts); every kind is
   privileged unless lib/privilegedRequests.ts lists it as ordinary. A kind may also write its own entry when a request is rejected or
   withdrawn (`closed`). */
import { approvalBlock, reasonBlock } from "@/lib/rules";
import { approvalRecordedText } from "@/lib/requestReason";
import type { ApprovalRow } from "../directory";
import type { Deps } from "../types";
import { asMember, expiredHooks, invalid, missing, needsOf, ok, opensRequest, refuse, str, sweepApprovals, tellAbout, txt, wsRoute, type Member, type WsHelpers, baseOf } from "./common";
import { approvalStepUp } from "./decisionGate";
import { PENDING_APPROVALS_MAX, WsTooLarge, type WsTx } from "./store";
import { approvalRecord } from "./structured";

export interface FourEyesKind { mod: string;
  /** A kind's own reason why this person may not approve or reject (BP-027), asked before any vote is recorded. */ block?: (t: WsTx, a: ApprovalRow) => Promise<string | null>;
  /** Applies the change in the decision's unit of work. It may return what runs once that has committed (an email: its log entry is written
   *  on another connection and would wait for this unit of work's audit chain lock; connGuard.ts); a failure there never undoes the change. */
  apply: (d: Deps, t: WsTx, a: ApprovalRow, by: string, /** the active members with the duties they were given, read before the unit of work (connGuard.ts) */ ms: readonly (Member & { duties: readonly string[] })[]) => Promise<void | (() => Promise<unknown>)>;
  /** Runs in the same unit of work when the request is rejected (with the reason) or withdrawn. */ closed?: (t: WsTx, a: ApprovalRow, how: "rejected" | "withdrawn", reason: string) => Promise<void>;
  /** The same when nobody decided it in time (common.ts sweepApprovals). */ expired?: (t: WsTx, a: ApprovalRow) => Promise<void>;
  /** The approver's reason stays out of the audit log and of the notice to the person who asked, because fewer people may read it than those (an
   *  incident): the kind keeps it on its own record. */ quiet?: true }
const KINDS = new Map<string, FourEyesKind>();
export const registerFourEyes = (kind: string, k: FourEyesKind) => { KINDS.set(kind, k); if (k.expired) expiredHooks.set(kind, k.expired); };
export const fourEyesKinds = () => [...KINDS.keys()];
/** The module a registered kind belongs to (WS9: where its decision opens). */
export const fourEyesMod = (kind: string): string | undefined => KINDS.get(kind)?.mod;
/** Pending (and not expired) requests of these kinds, for markers such as "Awaiting approval" and for the checks that refuse a second request
 *  or withdraw the open ones. Every open request, however many newer ones there are (paging phase 1c); more than PENDING_APPROVALS_MAX is
 *  refused (WsTooLarge), never cut short. */
export async function pendingOf(t: WsTx, kinds: string[]) {
  const all = await t.pendingApprovals(kinds, false, PENDING_APPROVALS_MAX + 1);
  if (all.length > PENDING_APPROVALS_MAX) throw new WsTooLarge("pendingApprovals", "approval", PENDING_APPROVALS_MAX);
  return all.reverse(); // newest first, as the screens' list
}

export function fourEyesRoutes(h: WsHelpers) {
  const decide = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const decision = r.path[3];
    if (!["approve", "reject", "withdraw"].includes(decision)) return missing("Action");
    let after: (() => Promise<unknown>) | null = null;
    const ms = decision === "approve" ? (await d.dir.members(me.tenantId, me.id, "Active")).map((m) => ({ ...asMember(m), duties: m.duties ?? [] })) : [];
    const res = await d.ws.tx(me, d.now(), async (t) => {
      const kinds = fourEyesKinds(); await sweepApprovals(t, kinds);
      const a = (await t.approval(str(r.path[2], 60), kinds)) ?? missing("Request");
      const k = KINDS.get(a.kind)!; const rec = { record: approvalRecord(a) }; // WS7: the request's record, on each of its entries
      const own = decision === "withdraw" && a.requestedBy === me.id; // who asked takes it back, also without the module (an incident's lead)
      if (!own && !opensRequest(me, k.mod, a)) refuse("Not permitted."); // BP-003: or decided by the Compliance Lead duty
      if (decision === "withdraw") {
        if (!own) refuse("Only the requester can withdraw a request.");
        if (a.status !== "Pending") invalid(`Request is ${a.status.toLowerCase()}.`);
        await t.setApproval(a.id, "Withdrawn"); await t.audit(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`, "Approval", false, rec);
        await k.closed?.(t, a, "withdrawn", "");
        return ok({ status: "Withdrawn" });
      }
      if (k.block && a.status === "Pending") refuse(await k.block(t, a));
      refuse(approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now));
      const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad); const why = k.quiet ? "" : `; reason: ${reason}`;
      if (decision === "approve") await approvalStepUp(d, r, c, a);
      if (decision === "reject") {
        await t.setApproval(a.id, "Rejected", reason); await t.audit(`approval.${a.kind}.rejected`, `${a.title} (${a.id})${why}`, "Approval", false, rec);
        await k.closed?.(t, a, "rejected", reason);
        await tellAbout(t, a.requestedBy, a, `${me.name} rejected: ${a.title.slice(0, 120)}.${k.quiet ? "" : ` Reason: ${reason.slice(0, 140)}`}`);
        return ok({ status: "Rejected" });
      }
      await t.vote(a.id, reason); const needs = needsOf(a); // a Critical vendor request can need up to four approvals (owner decision 2)
      if (a.votes.length + 1 < needs) { await t.audit(`approval.${a.kind}.approval.recorded`, k.quiet ? `${a.title} (${a.id})` : approvalRecordedText(a, reason), "Approval", false, rec); return ok({ status: "Pending", votes: a.votes.length + 1, needs }); }
      await t.setApproval(a.id, "Approved", reason); await t.audit(`approval.${a.kind}.approved`, `${a.title} (${a.id})${why}`, "Approval", false, rec);
      after = (await k.apply(d, t, a, [...a.votes.map((v) => v.byName), me.name].join(", "), ms)) || null;
      await t.audit(`${a.kind}.applied`, `${a.title} (${a.id})`, "Approval", false, rec);
      await tellAbout(t, a.requestedBy, a, `Approved by ${me.name}: ${a.title.slice(0, 120)}`);
      return ok({ status: "Approved" });
    });
    if (after) await (after as () => Promise<unknown>)().catch(() => undefined); // once the decision has committed
    return res;
  });
  return { "POST ws/four-eyes/:id/:decision": decide };
}
