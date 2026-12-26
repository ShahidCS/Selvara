/* BP-029: which four-eyes requests need the approver to prove it is them again (an authenticator code or a passkey, used once, for that one
   request). The list is by exclusion: only the ordinary kinds below, decisions about the compliance programme's own records, go without it.
   Everything else is privileged (roles, duties, invitations with admin rights, API keys, webhooks, integrations, single sign-on and other
   settings, retention, legal holds, exports, agents, offboarding, MFA resets, privileged access), so a new kind asks for the confirmation until
   someone puts it on the ordinary list. Rejecting and withdrawing never ask: they change nothing. Shared by the server (server/ws/decisionGate.ts)
   and the demonstration (services/identity.ts). Contract: docs/security/SOD_MATRIX.md. */
export const ORDINARY_KINDS: readonly string[] = [
  "policy.approve", "policy.emergency",
  "risk.board-evidence", "risk.import", "risk.acceptance.second", "risk.acceptance.committee", "risk.owner-acceptance",
  "issue.close", "evidence.delete", "control.exception", "control.restore", "report.distribution",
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

export const APPROVE_STEP_UP_MSG = "Approving this request needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
export const HELD_REMOVAL_STEP_UP_MSG = "Removing someone's access needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
export const ACCESS_CHANGE_STEP_UP_MSG = "Changing someone's role or duties needs a fresh confirmation that it's you, with your authenticator app or a passkey.";
