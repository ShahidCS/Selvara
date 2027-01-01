/* Server-only. Decisions on the four-eyes requests People and Access raise (production programme group 2; inventory group 2, section 0.5): a
   member MFA reset (named approver; two approvers for a privileged person), the offboarding of a privileged person, and the second approval
   of privileged access. Rules of the demonstration's approval flow: no self-approval, not the subject, one vote per person, a reason of at
   least 10 characters, the named approver (or their live delegate) must decide, and with two approvers the named one must be among them. The
   change happens only on the final approval; an MFA reset then really resets (people.ts), and a password recovery sends the person their link
   (passwordRecovery.ts), which the requester may still withdraw while it is unused. */
import { accessDecidedText, requestDecidedText } from "@/lib/requestPath";
import { approvalBlock, isAssisted, reasonBlock } from "@/lib/rules";
import { isAssistedReset, RESET_NOT_HERE } from "@/lib/assistedReset";
import { approvalRecordedText } from "@/lib/requestReason";
import { ACCESS_KINDS, grantFor, sweepAccess, type AccessRequest } from "./access";
import { approvalsView, invalid, membersOf, missing, modAllowed, namesOf, ok, refuse, str, txt, wsRoute, type WsHelpers, baseOf, tellAbout, tellAboutRecord } from "./common";
import { approvalStepUp } from "./decisionGate";
import { actsAs } from "./delegation";
import { approvalRecord } from "./structured";
import { ownerNow } from "../adminsLeft";
import { afterLoss, leadsHeld } from "./afterLoss";
import { setupOf } from "./incidentStore";
import { PEOPLE_KINDS, VERB, applyMfaReset, dropFiles, endSessions, mailMfaReset, offboardIn, sweepPeople, withLinks } from "./people";
import { afterLeaving } from "../billingContact";
import { resetKeepsPasskeys, SUPPORT_RESETS, supportResets } from "../mfaReset";
import { endRecoveryLink, recoveryEnds, recoveryMailBlock, recoveryRefusal, sendRecoveryLink } from "../passwordRecovery";
import { RECOVERY_MEMBER, RECOVERY_NOT_SENT } from "@/lib/passwordRecovery";
import { WsConflict, type Actor } from "./store";

const KINDS = [...PEOPLE_KINDS, ...ACCESS_KINDS];
const recipientGone = (name: string) => `${name} was to receive the work and is no longer an active admin or owner. Reject this request and ask again with another person.`;

export function flowRoutes(h: WsHelpers) {
  const list = wsRoute(h, "people", async (d, _r, c) => {
    const ms = await membersOf(d, c.actor); const names = namesOf(ms); // read before the unit of work (connGuard.ts)
    return ok(await withLinks(d, c.actor.role, ms, await d.ws.tx(c.actor, d.now(), async (t) => { await sweepPeople(t); return approvalsView(t, PEOPLE_KINDS, names); })));
  });
  const decide = wsRoute(h, null, async (d, r, c) => {
    const me: Actor = c.actor; const id = str(r.path[2], 60); const decision = r.path[3];
    if (!["approve", "reject", "withdraw"].includes(decision)) return missing("Action");
    let after: (() => Promise<void>) | null = null; const answer: { status: string; warning?: string } = { status: "Approved" };
    // GAP-076: whether an approved MFA reset keeps the person's passkeys (a platform super admin's) is a directory read, made before the unit
    // of work (connGuard.ts): the request is read first in a short read-only one (its payload never changes)
    const pre = decision === "approve" ? await d.ws.tx(me, d.now(), (t) => t.approval(id, ["mfa-reset-member", RECOVERY_MEMBER, "offboard"])) : null;
    const had = pre?.kind === "offboard" ? await leadsHeld(d, me.tenantId, String(pre.payload.personId)) : []; const deciders = pre?.kind === "offboard" ? await setupOf(d, me) : null;
    const keep = pre && pre.kind !== "offboard" ? { personId: String(pre.payload.personId), passkeys: await resetKeepsPasskeys(d, String(pre.payload.personId)), support: await supportResets(d, String(pre.payload.personId)),
      recovery: pre.kind === RECOVERY_MEMBER ? (await recoveryRefusal(d, String(pre.payload.personId), me.tenantId, false, r.ip)) ?? recoveryMailBlock(d) : null } : null;
    const owner = decision === "approve" ? await ownerNow(d, me.tenantId) : undefined; // who held it before an offboarding
    const res = await d.ws.tx(me, d.now(), async (t) => {
      await sweepPeople(t); await sweepAccess(t);
      const a = (await t.approval(id, KINDS)) ?? missing("Request");
      const mod = a.kind === "access-request" ? "access" : "people";
      if (!modAllowed(me.role, mod)) refuse("Not permitted.");
      // WS1: on a decision made by delegation, the closing entries carry the delegator too (on_behalf_of) and the request's record
      const closed = async (status: string, why = "", extra?: { onBehalfOf: string | null; record: ReturnType<typeof approvalRecord> }) => {
        if (a.kind === "access-request") {
          const rq = await t.get<AccessRequest>("access-request", String(a.payload.reqId));
          if (rq) { rq.data.status = status === "rejected" ? "Denied" : "Expired"; rq.data.decisionReason = why; rq.data.decidedBy = me.name; await t.update("access-request", rq.id, rq.data, rq.version); }
          await t.audit(status === "rejected" ? "access.request.denied" : "access.request.withdrawn", `${a.payload.system ? `${a.title.replace(/^Second approval: /, "")}` : a.title}${why ? `; reason: ${why}` : ""}`, "Access", false, extra);
        } else await t.audit(`${VERB[a.kind]}.${status}`, `${a.payload.person ?? ""}${why ? `; reason: ${why}` : ""}`, "Access", false, extra);
      };
      if (decision === "withdraw") {
        if (a.requestedBy !== me.id) refuse("Only the requester can withdraw a request.");
        // an approved password recovery may still be withdrawn while its link is unused: the link ends first, then the request
        const unused = a.kind === RECOVERY_MEMBER && a.status === "Approved" && (await endRecoveryLink(d, String(a.payload.personId), { requestId: a.id }));
        if (a.status !== "Pending" && !unused) invalid(`Request is ${a.status.toLowerCase()}.`);
        await t.setApproval(a.id, "Withdrawn"); await t.audit(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`, "Approval"); await closed("withdrawn");
        return ok({ status: "Withdrawn" });
      }
      if (a.status === "Pending" && isAssisted(a.approverRoles) && isAssistedReset(a.kind)) refuse(RESET_NOT_HERE);
      refuse(approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now));
      if (a.kind === "access-request" && a.payload.firstApproverId === me.id) refuse("Segregation of duties: a different admin or owner must give the second approval.");
      const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
      const namedId = a.payload.approverId ? String(a.payload.approverId) : null;
      const meta = (await t.get<{ delegated: Record<string, string> }>("approval-meta", a.id)) ?? null;
      const as: { ok: boolean; onBehalfOf: string | null; onBehalfOfId?: string | null } = namedId ? await actsAs(t, me, namedId, { requestedBy: a.requestedBy, forbid: a.forbid }) : { ok: true, onBehalfOf: null };
      const behalf = { onBehalfOf: as.onBehalfOfId ?? null, record: approvalRecord(a) }; // WS7: the delegator and the request's record, on every entry of this decision
      if (namedId && a.needs < 2 && !as.ok) refuse(`Only the named approver (${a.payload.approver}) can decide this request.`);
      const final = a.votes.length + 1 >= a.needs;
      const namedVoted = !!namedId && (a.votes.some((v) => v.by === namedId) || Object.values(meta?.data.delegated ?? {}).includes(namedId));
      if (decision === "approve" && namedId && final && !as.ok && !namedVoted) refuse(`The named approver (${a.payload.approver}) must also approve this request.`);
      // the work goes to someone who can take it: they may have been suspended, offboarded or given another role since the request
      if (decision === "approve" && a.kind === "offboard") {
        const m = await d.dir.membership(me.tenantId, String(a.payload.transferToId), me.id); // joins this unit of work
        if (m?.status !== "Active" || !["admin", "owner"].includes(m.role)) throw new WsConflict(recipientGone(String(a.payload.transferTo)));
      }
      // the person joined another company since the request: Selvara support resets them now (mfaReset.ts). Nothing changed so far.
      if (decision === "approve" && a.kind === "mfa-reset-member" && (keep?.personId !== String(a.payload.personId) || keep.support)) {
        await t.audit("person.mfa.reset.refused", `${a.payload.person}: Selvara support makes this reset; request ${a.id}`, "Access", false, behalf);
        return { status: 409, body: { error: `${SUPPORT_RESETS} Reject this request.` } };
      }
      if (decision === "approve" && a.kind === RECOVERY_MEMBER && (keep?.personId !== String(a.payload.personId) || keep.recovery)) {
        await t.audit("person.password.recovery.refused", `${a.payload.person}: ${keep?.recovery ?? "not checked"}; request ${a.id}`, "Access", false, behalf);
        return { status: 409, body: { error: keep?.recovery === recoveryMailBlock(d) ? keep.recovery : `${keep?.recovery ?? "This request cannot be approved now."} Reject this request.` } };
      }
      if (decision === "approve") await approvalStepUp(d, r, c, a); // BP-029: once every rule passed
      if (as.onBehalfOf) {
        const m = meta?.data ?? { delegated: {} }; m.delegated[me.id] = namedId!;
        if (meta) await t.update("approval-meta", a.id, m, meta.version); else await t.insert("approval-meta", a.id, m);
        await t.audit(`approval.${a.kind}.on_behalf`, `${a.title} (${a.id}): ${decision === "approve" ? "approved" : "rejected"} by ${me.name} on behalf of ${as.onBehalfOf} (delegation)`, "Approval", false, behalf);
      }
      if (decision === "reject") {
        await t.setApproval(a.id, "Rejected", reason); await t.audit(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`, "Approval", false, behalf); await closed("rejected", reason, behalf);
        const q = a.kind === "access-request" ? (await t.get<AccessRequest>("access-request", String(a.payload.reqId)))?.data : undefined;
        if (q) await tellAboutRecord(t, [q.requesterId], "access", "/ws/access/requests", accessDecidedText(q, reason));
        if (a.requestedBy !== q?.requesterId) await tellAbout(t, a.requestedBy, a, requestDecidedText(me.name, a.title, "rejected", reason));
        return ok({ status: "Rejected" });
      }
      await t.vote(a.id, reason);
      if (!final) { await t.audit(`approval.${a.kind}.approval.recorded`, approvalRecordedText(a, reason), "Approval", false, behalf); return ok({ status: "Pending", votes: a.votes.length + 1, needs: a.needs }); }
      await t.setApproval(a.id, "Approved", reason); await t.audit(`approval.${a.kind}.approved`, `${a.title} (${a.id}); reason: ${reason}`, "Approval", false, behalf);
      const by = [...a.votes.map((v) => v.byName), me.name].join(", ");
      if (a.kind === "access-request") {
        const rq = (await t.get<AccessRequest>("access-request", String(a.payload.reqId))) ?? missing("Request");
        if (rq.data.status !== "Pending") invalid(`This access request is already ${rq.data.status.toLowerCase()}.`); // e.g. denied by offboarding
        rq.data.status = "Approved"; rq.data.decidedBy = `${me.name}, ${a.payload.firstApprover}`; rq.data.decisionReason = reason; await t.update("access-request", rq.id, rq.data, rq.version);
        await grantFor(t, rq.data, `request ${rq.id}`);
        await t.audit("access.request.approved", `${rq.data.user} → ${rq.data.system}; two approvers: ${me.name}, ${a.payload.firstApprover}`, "Access");
        await tellAboutRecord(t, [rq.data.requesterId], "access", "/ws/access/requests", accessDecidedText(rq.data));
        if (a.requestedBy !== rq.data.requesterId) await tellAbout(t, a.requestedBy, a, requestDecidedText(me.name, a.title, "approved"));
      } else if (a.kind === "mfa-reset-member") {
        // applied before this unit of work commits: if it fails, the decision is undone too and can be made again (the reset is idempotent);
        // the email goes once the decision has committed (its log entry is written on another connection: connGuard.ts)
        const personId = String(a.payload.personId); const company = c.a.company?.name ?? "your company";
        await applyMfaReset(d, personId, keep?.personId === personId && keep.passkeys, `the company admins of ${company}`);
        after = () => mailMfaReset(d, me.tenantId, personId, `the company admins of ${company}`).catch(() => undefined); // never fails the committed decision (sendMail logs its own failures)
        await t.audit("person.mfa.reset", `${a.payload.person}; approved by ${by}${as.onBehalfOf ? ` (${me.name} on behalf of ${as.onBehalfOf}, by delegation)` : ""}; reason: ${a.payload.reason}; ticket ${a.payload.ticket}; effects applied: sessions revoked, factors removed, user notified, re-enrolment forced, recovery codes invalidated`, "Access", false, behalf);
      } else if (a.kind === RECOVERY_MEMBER) {
        // the link goes once the decision has committed (the email's log entry is written on another connection: connGuard.ts); it is never shown here
        const personId = String(a.payload.personId); const link = { userId: personId, tenantId: me.tenantId, requestId: a.id, platform: false, ends: await recoveryEnds(d, personId, me.tenantId) }; const from = `the company admins of ${c.a.company?.name ?? "your company"}`;
        after = async () => { if (!(await sendRecoveryLink(d, link, from).catch(() => false))) answer.warning = `${RECOVERY_NOT_SENT}.`; };
        await t.audit("person.password.recovery", `${a.payload.person}; approved by ${by}${as.onBehalfOf ? ` (${me.name} on behalf of ${as.onBehalfOf}, by delegation)` : ""}; reason: ${a.payload.reason}; ticket ${a.payload.ticket}; a single-use link goes to the person's own email address`, "Access", false, behalf);
      } else if (a.kind === "offboard") {
        const p = { id: String(a.payload.personId), name: String(a.payload.person), member: a.payload.member !== false };
        const to = { id: String(a.payload.transferToId), name: String(a.payload.transferTo) };
        const { files } = await offboardIn(t, d, p, to, `; approved by ${by}`, deciders!);
        after = async () => {
          if (p.member) {
            await endSessions(d, p.id, me.tenantId, "Offboarded"); Object.assign(answer, await afterLoss(d, me, p, "was offboarded", had, owner));
            await afterLeaving(d, me);
          }
          await dropFiles(d, files);
        };
      }
      if (a.kind !== "access-request") await tellAbout(t, a.requestedBy, a, requestDecidedText(me.name, a.title, "approved"));
      return ok(answer);
    });
    if (after) await after();
    return res;
  });
  return { "GET ws/data/people-approvals": list, "POST ws/approvals/:id/:decision": decide };
}
