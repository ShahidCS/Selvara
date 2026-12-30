/* Restoring someone who forgot their password before they added an authenticator (owner decision of 2026-12-29; SOD_MATRIX sections 3 and 4).
   A forgotten password is otherwise reset with a link and a code from the authenticator; without one, access to the mailbox is not enough. So
   someone asks, a second person approves, and only then a link goes to the person's own address: it sets a new password, once, and the next
   sign-in asks for an authenticator. A company's admins ask for its members; Selvara staff also for a company's admins and owners, and only they
   for people in more than one company, as for an MFA reset. Shared by the server (the control), the demonstration and the screens. */
export const RECOVERY = { LINK_MIN: 60, LINK_MS: 60 * 60_000 } as const;
export const RECOVERY_MEMBER = "password-recovery-member";
export const RECOVERY_ADMIN = "password-recovery-admin";
export const RECOVERY_REASONS = ["Forgot the password before adding an authenticator", "The first password was never accepted"] as const;
/** A link's token: 32 random bytes, base64url (as sign-in links). */
export const RECOVERY_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const RECOVERY_BAD = "This recovery link is not valid or has expired. Links work once. Ask your company admin or Selvara support for a new one.";
/** Forgot password, for an account without an authenticator. */
export const NO_FACTOR_RESET = "This account has no authenticator yet, so a link alone cannot reset it. Ask your company admin for a password recovery: they check who you are and a second person approves.";
export const RECOVERY_HAS_APP = "This person has an authenticator. They choose Forgot password on the sign-in page, or ask for an MFA reset if they lost it.";
export const SUPPORT_RECOVERS = "Selvara support restores this person's sign-in. Contact Selvara support, who check the person's identity first.";
export const RECOVERY_NOT_SENT = "The link could not be emailed, so nothing has changed for this person. Make a new request later";
export const RECOVERY_EFFECTS = [
  `A link goes to the person's own email address. It works once, for ${RECOVERY.LINK_MIN} minutes.`,
  "With it they choose a new password. Every session they have ends.",
  "They add an authenticator at their next sign-in.",
  "The link ends if you withdraw the request, if a newer one is made or if the person leaves the company.",
];
