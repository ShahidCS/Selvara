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
/** The company has somebody who could approve it now, so Selvara does not decide it any more. */
export const RESET_NOW_YOURS = "Your company can now decide this. Ask again and name an approver: this request is then withdrawn.";
export const RESET_REPLACED = "asked again, because the company can now decide it";
