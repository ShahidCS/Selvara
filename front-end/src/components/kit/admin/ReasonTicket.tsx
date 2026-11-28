import { FormMessage } from "@/components/ui";
import { ELEV_REASON_MIN, validTicket } from "@/lib/elevation";

export const reasonTicketOk = (reason: string, ticket: string) => reason.trim().length >= ELEV_REASON_MIN && validTicket(ticket.trim());
/** The first problem with a reason and ticket, in field order, or null. */
export function reasonTicketError(reason: string, ticket: string): { field: "reason" | "ticket"; msg: string } | null {
  if (reason.trim().length < ELEV_REASON_MIN) return { field: "reason", msg: `Enter a reason of at least ${ELEV_REASON_MIN} characters.` };
  if (!validTicket(ticket.trim())) return { field: "ticket", msg: "Enter a ticket reference such as FIN-1234." };
  return null;
}
/** What is still missing before `action` can be used, and only that ("" when both are fine). The ticket field shows its own format error. */
export function reasonTicketWhy(reason: string, ticket: string, action: string): string {
  const rOk = reason.trim().length >= ELEV_REASON_MIN; const t = ticket.trim(); const tOk = validTicket(t);
  if (rOk && tOk) return "";
  const r = `a reason of at least ${ELEV_REASON_MIN} characters`;
  if (!rOk) return !t ? `Enter ${r} and a ticket reference such as FIN-1234.` : tOk ? `Enter ${r}.` : `Enter ${r} and fix the ticket reference.`;
  return !t ? "Enter a ticket reference such as FIN-1234." : `Fix the ticket reference to enable ${action}.`;
}

/** Reason (>= 15 chars) and ticket reference (e.g. FIN-1234) inputs recorded in the audit log. `p` keeps ids unique per form.
 *  `err` (optional) shows a refusal under the field it is about and marks only that field invalid. */
export function ReasonTicket({ p, reason, setReason, ticket, setTicket, err }: { p: string; reason: string; setReason: (v: string) => void; ticket: string; setTicket: (v: string) => void; err?: { field: "reason" | "ticket"; msg: string } | null }) {
  const tBad = !!ticket && !validTicket(ticket.trim());
  const rErr = err?.field === "reason"; const tErr = err?.field === "ticket";
  return (
    <>
      <div className="field" style={{ marginTop: 12 }}><label htmlFor={p + "Reason"}>Reason (at least {ELEV_REASON_MIN} characters)</label><textarea className="input" id={p + "Reason"} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={rErr || undefined} aria-describedby={rErr ? p + "ReasonErr" : undefined} />
        {rErr ? <FormMessage id={p + "ReasonErr"}>{err.msg}</FormMessage> : null}</div>
      <div className={"field" + (tBad && !tErr ? " err" : "")} style={{ marginTop: 12 }}><label htmlFor={p + "Ticket"}>Ticket reference</label>
        <input className="input" id={p + "Ticket"} maxLength={12} autoComplete="off" placeholder="FIN-1234" aria-invalid={tBad || tErr} aria-describedby={tErr ? p + "TicketErr" : undefined} value={ticket} onChange={(e) => setTicket(e.target.value.toUpperCase())} />
        {tErr ? <FormMessage id={p + "TicketErr"}>{err.msg}</FormMessage> : <span className="help">{tBad ? "Use 2 to 6 capital letters, a dash and up to 6 digits." : "Both are written to the Audit Logs."}</span>}</div>
    </>
  );
}
