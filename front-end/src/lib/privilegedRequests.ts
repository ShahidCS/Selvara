/* BP-029: which four-eyes requests need the approver to prove it is them again (an authenticator code or a passkey, used once, for that one
   request). The list is by exclusion: only the ordinary kinds below, decisions about the compliance programme's own records, go without it.
   Everything else is privileged (roles, duties, invitations with admin rights, API keys, webhooks, integrations, single sign-on and other
   settings, retention, legal holds, exports, agents, offboarding, MFA resets, password recoveries, privileged access), so a new kind asks for the confirmation until
   someone puts it on the ordinary list. Rejecting and withdrawing never ask: they change nothing. Shared by the server (server/ws/decisionGate.ts)
   and the demonstration (services/identity.ts). Contract: docs/security/SOD_MATRIX.md. */
export const ORDINARY_KINDS: readonly string[] = [
  "policy.approve", "policy.emergency",
  "risk.board-evidence", "risk.import", "risk.acceptance.second", "risk.acceptance.committee", "risk.owner-acceptance",
  "issue.close", "incident.close", "evidence.delete", "control.exception", "control.restore", "report.distribution",
  "vendor.request.critical", "vendor.gate", "vendor.tier", "vendor.waiver",
  "trust.publish", "trust.public-page", "trust.section-controls", "trust.nda", "q.send", "q.publish",
  "ai.guardrail", "ai.archive", "ropa.version", "ropa.retire",
];
/** Whether approving a request of this kind needs the confirmation (deny by default: an unknown kind does). */
export const approvalNeedsStepUp = (kind: string): boolean => !ORDINARY_KINDS.includes(kind);

const part = (v: string, max: number) => v.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").slice(0, max);
/** What the confirmation is bound to (lib/exportPolicy.ts validPurpose): approving this one request, or asking for this one change of this member. */
export const approvePurpose = (requestId: string) => `approve:r-${part(requestId, 38)}`;
export const rolePurpose = (memberId: string, role: string) => `role.${part(role, 25)}:m-${part(memberId, 38)}`;
export const dutyPurpose = (memberId: string, duty: string, on: boolean) => `${on ? "duty" : "no-duty"}.${part(duty, 22)}:m-${part(memberId, 38)}`;
/** Entering another company from a session opened by single sign-on (server/core.ts switchCompany): bound to that one company. A company code
 *  is 3 to 40 lower-case letters, digits and hyphens, so it always fits. */
export const enterCompanyPurpose = (ref: string) => `enter-company:c${ref}`;
/** The code of the company in such a purpose, or null: it is a confirmation for something else. */
export const companyOfPurpose = (purpose: string): string | null => (purpose.startsWith("enter-company:c") ? purpose.slice("enter-company:c".length) : null);
/** Changing the ways a person proves who they are, from a session opened by single sign-on when they belong to several companies
 *  (server/core.ts accountGate). */
export const ACCOUNT_PURPOSE = { codes: "account:recovery-codes", addPasskey: "account:passkey-add", removePasskey: "account:passkey-remove" } as const;
/** Whether the confirmation needs the Selvara password whichever second step is used, a passkey included, and a second step the account had
 *  before the session began (server/stepup.ts). */
export const purposeNeedsPassword = (purpose: string): boolean => companyOfPurpose(purpose) !== null || purpose.startsWith("account:");
export const enterCompanyMsg = (name: string) => `You signed in with single sign-on. Entering ${name} needs your Selvara password and your own second step: your authenticator app or a passkey.`;
/** How someone who joined through single sign-on, and never set a Selvara password, gets one: Forgot password asks for a code from an app. */
const FIRST_PASSWORD = "Never set a Selvara password? Sign out and sign in again with single sign-on. Within 5 minutes, add an authenticator app under Your account › Security. Then sign out and choose Forgot password: it asks for a code from that app.";
const NEITHER = "needs your Selvara password and an authenticator app or a passkey, and your account has neither an app nor a passkey. Sign out, then sign in with your Selvara password.";
export const ENTER_NO_FACTOR_MSG = `Entering another company ${NEITHER} ${FIRST_PASSWORD}`;
/** The same for any other action, for someone whose single sign-on does not stand in for their password. */
export const ownPasswordNoFactorMsg = (purpose: string) => (companyOfPurpose(purpose) !== null ? ENTER_NO_FACTOR_MSG : `${purpose.startsWith("export:") ? "This export" : "This change"} ${NEITHER} ${FIRST_PASSWORD}`);
export const FACTOR_TOO_NEW_MSG = "Your authenticator app or passkey was added after you signed in, so it cannot confirm this yet. Sign out, sign in again, then try once more.";
export const ACCOUNT_STEP_UP_MSG = "You signed in with single sign-on. This change needs your Selvara password and an authenticator app or a passkey you already use.";

export const APPROVE_STEP_UP_MSG = "Approving this request needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
export const HELD_REMOVAL_STEP_UP_MSG = "Removing someone's access needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
export const ACCESS_CHANGE_STEP_UP_MSG = "Changing someone's role or duties needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
