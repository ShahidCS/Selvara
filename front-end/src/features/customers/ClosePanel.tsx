import { useState } from "react";
import { Icon, StatusChip } from "@/components/ui";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { PendingApprovals } from "@/components/kit/admin/PendingApprovals";
import { LegalHoldNote } from "@/components/kit/serverRequests";
import { heldLabels } from "@/lib/retention";
import { useLayer } from "@/hooks/useLayer";
import { withdrawAdminApproval } from "@/lib/adminApprovals";
import { ELEVATE_TEXT, sodMessage, useElevation } from "@/lib/elevation";
import { bumpData } from "@/lib/store";
import * as svc from "@/services/customers";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** GAP-077 (demonstration build): closing a customer. One elevated super admin asks, another approves (Pending approvals below); the customer
 *  is then suspended, its admins may export for 30 days (the countdown), a cancellation in that time is approved the same way, and after it the
 *  daily job deletes its users and workspace, keeping its invoices. The production Admin Console does the same on the server (Closures). */
export function ClosePanel({ c }: { c: any }) {
  const L = useLayer(); const el = useElevation(); const locked = !el.active;
  const cl = c.closure as svc.DemoClosure | undefined; const left = svc.closureLeft(c); const days = Math.ceil(left / 86_400_000); const holds = heldLabels(svc.customerHolds(c.id));
  const open = (cancel: boolean) => L.openModal(cancel ? `Cancel the closure of ${c.name}` : `Close ${c.name}`, (close) => <CloseForm c={c} cancel={cancel} close={close} />);
  return (
    <section aria-labelledby="cp-h" style={{ marginTop: 16 }}>
      <div className="sectitle" id="cp-h">Close company</div>
      {cl?.status === "Window" ? (
        <p style={{ margin: "0 0 10px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><StatusChip s="Suspended" />
          {left > 0 ? `Export window: ${days} day${days === 1 ? "" : "s"} left (until ${new Date(cl.exportUntil).toISOString().slice(0, 10)}). Its admins can still export; then the daily job deletes it.` : holds.length ? "The export window has ended: it is not deleted while a legal hold is active." : "The export window has ended: the daily job deletes it at its next run."}</p>
      ) : cl?.status === "Deleted" ? <p style={{ margin: "0 0 10px" }}><StatusChip s="Closed" /> Deleted on {new Date(cl.deletedAt ?? 0).toISOString().slice(0, 10)}. Its invoices are kept.</p>
        : <p className="field help" style={{ margin: "0 0 10px" }}>Closing suspends the customer at once; its admins can export for 30 days, then its users and workspace are deleted. Invoices are kept. Another super admin approves.</p>}
      {holds.length && c.status !== "Closed" ? <LegalHoldNote holds={holds} /> : null}
      <PendingApprovals prefix={svc.CLOSE_KIND} title="Pending approvals (closing)" run={async (id, ok, reason) => { svc.decideClosure(id, ok, reason); bumpData(); }} withdraw={async (id) => { withdrawAdminApproval(svc.CLOSE_KIND, id); bumpData(); }} />
      {c.status !== "Closed" ? (
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          {cl?.status === "Window" ? (left > 0 || holds.length ? <button className="btn btn-secondary" disabled={locked} title={locked ? ELEVATE_TEXT : undefined} onClick={() => open(true)}><Icon name="refresh" />Request cancellation</button> : null)
            : <button className="btn btn-danger" disabled={locked} title={locked ? ELEVATE_TEXT : undefined} onClick={() => open(false)}><Icon name="trash" />Request closure</button>}
        </div>
      ) : null}
    </section>
  );
}

function CloseForm({ c, cancel, close }: { c: any; cancel: boolean; close: () => void }) {
  const L = useLayer(); const [reason, setReason] = useState(""); const [ticket, setTicket] = useState("");
  const go = async () => {
    try { await (cancel ? svc.requestCancelClose(c.id, reason, ticket.trim().toUpperCase()) : svc.requestCloseCompany(c.id, reason, ticket.trim().toUpperCase())); close(); bumpData(); L.toast("Request sent: another super admin approves it"); }
    catch (e) { L.toast(sodMessage(e, "Could not send the request"), false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>{cancel ? `When approved, ${c.name} gets its access back and nothing is deleted.` : `When approved, ${c.name} is suspended at once. Its admins can export its data for 30 days; then its users and workspace are deleted. Invoices are kept.`}</p>
      <div className="field"><label htmlFor="cf-reason">Reason (at least 15 characters)</label><textarea className="input" id="cf-reason" data-focus rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <div className="field"><label htmlFor="cf-ticket">Ticket</label><input className="input num" id="cf-ticket" maxLength={12} placeholder="OPS-1234" value={ticket} onChange={(e) => setTicket(e.target.value)} /></div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className={`btn ${cancel ? "btn-primary" : "btn-danger"}`} onClick={go}>{cancel ? "Request cancellation" : "Request closure"}</button></LayerFoot>
    </>
  );
}
