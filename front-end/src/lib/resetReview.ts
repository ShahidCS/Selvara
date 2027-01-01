/* What the person who decides an MFA reset or a password recovery reads before approving it (SOD_MATRIX sections 3 and 4): the ticket, the reason, the identity checks
   the requester confirmed and their notes. One reading for the three shapes a request is kept in (a company's, Selvara support's, the
   demonstration's). A request filed before a field was kept says so. The notes are shown to the people who decide and never written to a log. */
import { BY_COMPANY_ADMIN, CONTACT_LABEL, keptConfirmation } from "./soleAdmin";

export interface ResetReview { reason: string; ticket: string; checks: string[]; notes: string;
  /** The company had no other active Company Admin, so a contact on record confirmed the request (lib/soleAdmin.ts): who, and the record that names them. */ contact?: { who: string; record: string } }

const CHECKS: [string, string, string][] = [ // the platform's key, the demonstration's key, what is shown
  ["call-back", "callback", "Called back on the phone number already on record"],
  ["sponsor", "sponsor", "An admin or owner of the company confirmed the request"],
  ["id", "idCheck", "Identity document or the company's own identity process checked"],
];
export const RESET_REVIEW_KINDS: readonly string[] = ["mfa-reset-member", "mfa-reset-admin", "password-recovery-member", "password-recovery-admin"];
/** The request as somebody may read it who does not decide it (an Internal Auditor): without the requester's notes. */
export function withoutNotes(kind: string, payload: Record<string, unknown>, decides: boolean): Record<string, unknown> {
  if (decides || !RESET_REVIEW_KINDS.includes(kind)) return payload;
  const { reasonText: _r, details: _d, ...rest } = payload; void _r; void _d; return rest;
}
/** Who confirmed it as the sponsor. A company's own request about a member says what its form asks. An admin-level one (`tenantId`: the server's, `adminId`: the demonstration's) needs a Company Admin; one that does not say so is checked by the approver. */
const sponsorText = (p: Record<string, unknown>) => (!p.tenantId && !p.adminId ? "The person's manager or sponsor confirmed the request" : p.sponsorRole === BY_COMPANY_ADMIN.sponsorRole ? "Another active Company Admin confirmed the request" : `${CHECKS[1][2]}. Check with the requester that it was a Company Admin`);
const text = (v: unknown) => (typeof v === "string" ? v : "");
export function resetReview(p: Record<string, unknown>, ticket = ""): ResetReview {
  const c = p.checks; const done = (i: number, key: string, demo: string) => (Array.isArray(c) ? c[i] === true || c.includes(key) : !!c && typeof c === "object" && (c as Record<string, unknown>)[demo] === true);
  const k = keptConfirmation(p); const label = k && CONTACT_LABEL[k.kind][0].toLowerCase() + CONTACT_LABEL[k.kind].slice(1);
  if (k) return { reason: text(p.reason), ticket: text(p.ticket) || ticket, checks: [CHECKS[0][2], `The ${label} confirmed the request, called on the phone number already on record`, CHECKS[2][2]], notes: text(p.details) || text(p.reasonText),
    contact: { who: `${k.name}, ${label}`, record: `${k.reference}, dated ${k.recordDate}` } };
  return { reason: text(p.reason), ticket: text(p.ticket) || ticket, checks: CHECKS.filter(([key, demo], i) => done(i, key, demo)).map((x) => (x[0] === "sponsor" ? sponsorText(p) : x[2])), notes: text(p.details) || text(p.reasonText) };
}
