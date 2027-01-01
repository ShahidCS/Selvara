/* The MFA reset or password recovery of an ordinary member of a company where nobody else could approve it (owner decision 2026-12-30;
   SOD_MATRIX sections 3 and 4; draft for compliance review). A Company Admin still asks, with the identity checks; an elevated Selvara super admin
   decides, with a reason. Shared by the server (server/ws/people.ts, server/assistedReset.ts; the database's rule is 0052) and the demonstration
   (services/people.ts). Somebody who holds a privileged role or admin-level access still needs two approvers of their own company. */
export const ASSISTED_RESETS = ["mfa-reset-member", "password-recovery-member"] as const;
export const isAssistedReset = (kind: string): boolean => (ASSISTED_RESETS as readonly string[]).includes(kind);
/** How the company reads who decided. */
export const PLATFORM_STAFF = "Selvara platform staff";
/** Who decides a reset that takes `needs` approvals when `eligible` people of the company could give one (its other active Company Admins and
 *  Process Owners, never the requester nor the person): the company, Selvara, or nobody. */
export const resetPath = (needs: number, eligible: number): "company" | "platform" | "refused" => (eligible >= needs ? "company" : needs === 1 && eligible === 0 ? "platform" : "refused");
export const RESET_ASSISTED_NOTE = `Nobody else in your company can approve this, so ${PLATFORM_STAFF} decide it. They read this request and your notes, never your workspace. To decide the next one yourselves, add a second admin.`;
export const RESET_ASSISTED_BLOCK = `${PLATFORM_STAFF} decide this request, because nobody else in your company can approve it.`;
/** The company has somebody else who could approve it now, so Selvara does not decide it any more. A Company Admin asks again, whoever asked first,
 *  and the form says who decides the new request. */
export const RESET_NOW_YOURS = "Somebody else in your company can approve this now, so Selvara does not decide it. A Company Admin asks again: this request is then withdrawn.";
export const RESET_REPLACED = "asked again, because somebody else in the company could approve it";
/** The answer to somebody of the company who calls for a decision on it. */
export const RESET_NOT_HERE = `${PLATFORM_STAFF} decide this request, not your company. Ask again from People when somebody else in your company can approve it.`;
/** Why an approval is refused although the company has nobody else who could give it (checked again at the decision; the server and the demonstration). */
export const RESET_LEFT = "This person is not an active member of the company.";
export const resetAskerGone = (name: string): string => `${name || "The requester"} is no longer an active admin of the company.`;
export const RESET_PRIVILEGED_NOW = "This person holds privileged access now, so two people of their company approve it.";
