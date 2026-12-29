/* What the person who decides an MFA reset or a password recovery reads before approving it (SOD_MATRIX sections 3 and 4): the ticket, the reason, the identity checks
   the requester confirmed and their notes. One reading for the three shapes a request is kept in (a company's, Selvara support's, the
   demonstration's). A request filed before a field was kept says so. The notes are shown to the people who decide and never written to a log. */
export interface ResetReview { reason: string; ticket: string; checks: string[]; notes: string }

const CHECKS: [string, string, string][] = [ // the platform's key, the demonstration's key, what is shown
  ["call-back", "callback", "Called back on the phone number already on record"],
  ["sponsor", "sponsor", "An admin or owner of the company confirmed the request"],
  ["id", "idCheck", "Identity document or the company's own identity process checked"],
];
export const RESET_REVIEW_KINDS: readonly string[] = ["mfa-reset-member", "mfa-reset-admin", "password-recovery-member", "password-recovery-admin"];
const text = (v: unknown) => (typeof v === "string" ? v : "");
export function resetReview(p: Record<string, unknown>, ticket = ""): ResetReview {
  const c = p.checks; const done = (i: number, key: string, demo: string) => (Array.isArray(c) ? c[i] === true || c.includes(key) : !!c && typeof c === "object" && (c as Record<string, unknown>)[demo] === true);
  return { reason: text(p.reason), ticket: text(p.ticket) || ticket, checks: CHECKS.filter(([key, demo], i) => done(i, key, demo)).map((x) => x[2]), notes: text(p.details) || text(p.reasonText) };
}
