/* Reasons on a four-eyes request (docs/security/SOD_MATRIX.md section 1, principle 2): the approver reads why the requester asked, and each
 * approver's own reason is in the audit log and shown with their name. Shared by the server and the browser. */

/** Why the requester asked, as stored with the request; "" when the kind has no reason (its title and review say what it changes). */
export const requestReason = (payload: unknown): string => {
  const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const parts = [p.reason, p.reasonText].map((x) => (typeof x === "string" ? x.trim() : "")); // an authenticator reset has a chosen reason and the words written with it
  return [...new Set(parts.filter(Boolean))].join(": ");
};
/** The audit text of a request: its title, the ticket unless the title has it, and why it was asked. Notes that go with a request
 *  (`details`) stay with the request. */
export const requestedText = (title: string, payload: Record<string, unknown>): string => {
  const ticket = typeof payload.ticket === "string" ? payload.ticket.trim() : ""; const reason = requestReason(payload);
  const named = !!ticket && title.split(/[^A-Za-z0-9-]+/).includes(ticket);
  return `${title}${ticket && !named ? `; ticket ${ticket}` : ""}${reason ? `; reason: ${reason}` : ""}`;
};
/** The audit text of one approval that is not the last. */
export const approvalRecordedText = (a: { title: string; id: string }, reason: string): string => `${a.title} (${a.id}); reason: ${reason}`;
