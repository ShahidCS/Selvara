import { useEffect, useState, type ReactNode } from "react";
import { Chip, Icon, Table } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { decideApproval, handlerFor, hoursLeft, myRequest, settle, sodMessage, whyCannotDecide, withdrawApproval, withdrawNeedsElevation } from "@/lib/approvalFlow";
import { approvals } from "@/lib/approvals";
import type { Approval } from "@/lib/approvals";
import { RESET_REVIEW_KINDS, resetReview, withoutNotes } from "@/lib/resetReview";
import { useElevation } from "@/lib/elevation";
import { ResetFacts } from "@/components/kit/ResetFacts";
import { ApproverReasons, ReasonGiven } from "@/components/kit/requestReasons";
import { READ_ONLY_TEXT } from "@/components/kit/admin/ElevateGate";
import { API_ON } from "@/lib/rbac";
import { baseRole } from "@/lib/sod";
import { isAssisted } from "@/lib/rules";
import { PLATFORM_STAFF } from "@/lib/assistedReset";
import { assistedText } from "@/services/people";
import { requestReason } from "@/lib/requestReason";
import { SERVER_KINDS } from "@/lib/rulesWs";
import { demoDecision } from "@/services/identity";
import { linkUntil, withdrawRecoveryLink } from "@/services/mfa";
import { wsPost } from "@/services/ws";
import { useApp, useData } from "@/lib/store";

/** Reason prompt for Approve / Reject (>= 10 characters, enforced again by the service). `record` names what is decided, on the first line
 *  (the dialog title is only the action, "Approve request"); `given`: what to read before deciding. */
export function DecisionForm({ title, verb, onSubmit, close, record, given }: { title: string; verb: string; onSubmit: (reason: string) => void; close: () => void; record?: string; given?: ReactNode }) {
  const [reason, setReason] = useState(""); const [err, setErr] = useState(false);
  const go = () => { if (reason.trim().length < 10) { setErr(true); return; } onSubmit(reason.trim()); };
  return (
    <>
      {record ? <p style={{ margin: "0 0 8px", fontWeight: 600 }}>{record}</p> : null}
      <p style={{ margin: "0 0 8px" }}>{title}</p>
      {given ? <div style={{ margin: "0 0 8px" }}>{given}</div> : null}
      <div className="field"><label htmlFor="dec-reason">Reason (at least 10 characters)</label><textarea className="input" id="dec-reason" data-focus rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={err} aria-describedby={err ? "dec-err" : undefined} /></div>
      <p className="field help errmsg" id="dec-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>Give a reason of at least 10 characters.</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className={`btn ${verb === "Reject" || verb === "Deny" ? "btn-danger" : "btn-primary"}`} onClick={go}>{verb}</button></LayerFoot>
    </>
  );
}

/** The votes as they are shown: a company's request that Selvara decided names no person there. */
const votesOf = (a: Approval) => (isAssisted(a.approverRoles) ? a.approvals.map((v) => ({ ...v, by: PLATFORM_STAFF })) : a.approvals);
/** Four-eyes inbox for the approval kinds a module owns. Requester sees Withdraw only; others see Approve/Reject (disabled with the reason text).
 *  `assisted`: only what a company sent to Selvara (the Admin Console). */
export function PendingApprovals({ kinds, title = "Pending approval", subjectLabel = "Subject", assisted = false }: { kinds: string[]; title?: string; subjectLabel?: string; assisted?: boolean }) {
  useData(); const role = useApp((s) => baseRole(s.role));
  const L = useLayer(); const elev = useElevation();
  useEffect(() => { settle(); const iv = setInterval(settle, 30_000); return () => clearInterval(iv); }, []);
  const all = approvals.get().list.filter((a) => kinds.includes(a.kind) && (!assisted || (role === "super" && isAssisted(a.approverRoles)))); // Platform Support does not see these
  const pending = all.filter((a) => a.status === "Pending");
  const recent = all.filter((a) => a.status !== "Pending").filter((a, i) => i < 5 || linkUntil(a)); // an unused recovery link stays listed: it can be withdrawn
  const decide = (a: Approval, ok: boolean) => L.openModal(ok ? "Approve request" : "Reject request", (close) => (
    <DecisionForm record={a.title} title={ok ? "Your approval is recorded in the audit log with this reason." : "The request ends as rejected."} verb={ok ? "Approve" : "Reject"} close={close} given={<>{RESET_REVIEW_KINDS.includes(a.kind) ? <ResetFacts r={resetReview(a.payload, a.ticket)} /> : <ReasonGiven by={a.requestedBy} reason={requestReason(a.payload)} />}<ApproverReasons votes={votesOf(a)} /></>}
      onSubmit={async (reason) => {
        try {
          if (API_ON && SERVER_KINDS.includes(a.kind)) { // production: the server decides and applies it
            const r = await wsPost<{ status: string; votes?: number; needs?: number; /** What to do next (no break-glass admin is left). */ warning?: string }>(`/ws/approvals/${encodeURIComponent(a.id)}/${ok ? "approve" : "reject"}`, { reason }); close();
            L.toast(ok ? (r.status === "Approved" ? r.warning ? `Approved. ${r.warning}` : "Approved, change applied" : `Approval recorded (${r.votes}/${r.needs})`) : "Request rejected"); return;
          }
          const r = await demoDecision(a.domain === "ws" ? a : undefined, ok, whyCannotDecide(a), reason, () => decideApproval(a.id, ok, reason)); close(); // BP-029; the Admin Console asks for its elevation instead
          L.toast(ok ? (r.status === "Approved" ? "Approved, change applied" : `Approval recorded (${r.approvals.length}/${r.needs})`) : "Request rejected");
        } catch (e) { L.toast(sodMessage(e, "Could not record the decision"), false); }
      }} />
  ));
  const withdrawIt = async (a: Approval) => {
    try { if (API_ON && SERVER_KINDS.includes(a.kind)) await wsPost(`/ws/approvals/${encodeURIComponent(a.id)}/withdraw`); else if (linkUntil(a)) withdrawRecoveryLink(a.id); else withdrawApproval(a.id); L.toast("Request withdrawn"); }
    catch (e) { L.toast(sodMessage(e, "Could not withdraw the request"), false); }
  };
  if (!pending.length && !recent.length) return null;
  if (assisted && role !== "super") return null;
  const anyNamed = pending.concat(recent).some((a) => !!a.payload.approver);
  return (
    <div className="card" style={pending.length ? { borderLeft: "3px solid var(--warn-ink)" } : undefined}>
      <div className="c-head"><h2>{title}</h2><div className="r"><span className={`chip ${pending.length ? "warn" : "neutral"}`}><Icon name="alert" />{pending.length} awaiting approval</span></div></div>
      <div className="c-body flush" style={{ padding: 0 }}>
        {assisted ? null : pending.filter((a) => isAssisted(a.approverRoles)).map((a) => <p key={a.id} className="field help" role="note" style={{ margin: 0, padding: "10px 16px 0" }}><span><b>{a.title}:</b> {assistedText(a)}</span></p>)}
        <Table cols={[{ t: "Request" }, { t: subjectLabel }, { t: "Details" }, { t: "Requested by" }, { t: "Requested on" }, { t: "Approvals" }, ...(anyNamed ? [{ t: "Named approver" }] : []), { t: "Status" }, { t: "" }]}>
          {pending.concat(recent).map((a) => {
            const mine = myRequest(a); const live = a.status === "Pending";
            const link = linkUntil(a); const why = live ? whyCannotDecide(a) : null; const adminLocked = withdrawNeedsElevation(a) && !elev.active;
            const theirs = !assisted && live && isAssisted(a.approverRoles); // Selvara decides it: no Approve or Reject here
            const named = a.payload.approver ? String(a.payload.approver) : "";
            return (
              <tr key={a.id}>
                <td className="strong num" style={{ whiteSpace: "nowrap" }}>{a.id}</td><td>{a.subject || "—"}</td>
                <td style={{ fontSize: "var(--type-caption-size)" }}>{handlerFor(a.kind)?.describe(a) || a.title}<ReasonGiven by={a.requestedBy} reason={requestReason(withoutNotes(a.kind, a.payload, a.approverRoles.includes(role) || mine))} /></td>
                <td style={{ fontSize: "var(--type-caption-size)" }}>{a.requestedBy}</td>
                <td className="num" style={{ fontSize: "var(--type-caption-size)", whiteSpace: "nowrap" }}>{new Date(a.createdAt).toISOString().slice(0, 16).replace("T", " ")} UTC</td>
                <td style={{ fontSize: "var(--type-caption-size)" }}>{a.approvals.length}/{a.needs}<ApproverReasons votes={votesOf(a)} label="" /></td>
                {anyNamed ? <td style={{ fontSize: "var(--type-caption-size)" }}>{named || "—"}</td> : null}
                <td>{live ? <Chip cls="warn" icon="clock">Pending, expires in {hoursLeft(a)} h</Chip> : <Chip cls={a.status === "Approved" ? "ok" : "neutral"} icon={a.status === "Approved" ? "check" : "x"}>{a.status}{link ? `, link unused until ${new Date(link).toISOString().slice(11, 16)} UTC` : ""}</Chip>}</td>
                <td className="r" style={{ whiteSpace: "nowrap" }}>
                  {live || (link && mine) ? (mine ? (
                    <button className="btn btn-ghost sm" disabled={adminLocked} title={adminLocked ? (elev.canElevate ? "Elevate to make changes" : READ_ONLY_TEXT) : "Withdraw your request (this is not a rejection)"} aria-label={`Withdraw ${a.id}`} onClick={() => withdrawIt(a)}><Icon name="x" />Withdraw</button>
                  ) : theirs ? null : (
                    <>
                      <button className="btn btn-ghost sm" disabled={!!why} title={why || undefined} aria-label={`Approve ${a.id}`} onClick={() => decide(a, true)}><Icon name="check" />Approve</button>
                      <button className="btn btn-ghost sm" disabled={!!why} title={why || undefined} aria-label={`Reject ${a.id}`} onClick={() => decide(a, false)}><Icon name="x" />Reject</button>
                    </>
                  )) : null}
                </td>
              </tr>
            );
          })}
        </Table>
      </div>
    </div>
  );
}
