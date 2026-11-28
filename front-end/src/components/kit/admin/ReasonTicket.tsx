import { ELEV_REASON_MIN, validTicket } from "@/lib/elevation";

export const reasonTicketOk = (reason: string, ticket: string) => reason.trim().length >= ELEV_REASON_MIN && validTicket(ticket.trim());
/** What is still missing before `action` can be used, and only that ("" when both are fine). The ticket field shows its own format error. */
export function reasonTicketWhy(reason: string, ticket: string, action: string): string {
  const rOk = reason.trim().length >= ELEV_REASON_MIN; const t = ticket.trim(); const tOk = validTicket(t);
  if (rOk && tOk) return "";
  const r = `a reason of at least ${ELEV_REASON_MIN} characters`;
  if (!rOk) return !t ? `Enter ${r} and a ticket reference such as FIN-1234.` : tOk ? `Enter ${r}.` : `Enter ${r} and fix the ticket reference.`;
  return !t ? "Enter a ticket reference such as FIN-1234." : `Fix the ticket reference to enable ${action}.`;
}

/** Reason (>= 15 chars) and ticket reference (e.g. FIN-1234) inputs recorded in the audit log. `p` keeps ids unique per form. */
export function ReasonTicket({ p, reason, setReason, ticket, setTicket }: { p: string; reason: string; setReason: (v: string) => void; ticket: string; setTicket: (v: string) => void }) {
  const tBad = !!ticket && !validTicket(ticket.trim());
  return (
    <>
      <div className="field" style={{ marginTop: 12 }}><label htmlFor={p + "Reason"}>Reason (at least {ELEV_REASON_MIN} characters)</label><textarea className="input" id={p + "Reason"} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <div className={"field" + (tBad ? " err" : "")} style={{ marginTop: 12 }}><label htmlFor={p + "Ticket"}>Ticket reference</label>
        <input className="input" id={p + "Ticket"} maxLength={12} autoComplete="off" placeholder="FIN-1234" aria-invalid={tBad} value={ticket} onChange={(e) => setTicket(e.target.value.toUpperCase())} />
        <span className="help">{tBad ? "Use 2 to 6 capital letters, a dash and up to 6 digits." : "Both are written to the Audit Logs."}</span></div>
    </>
  );
}
