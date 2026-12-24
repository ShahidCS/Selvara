/* Sign-in links by email ("magic link"; CONTROLS AUTH-30). Shared by the server (the control), the demonstration build and the sign-in page
   (which only shows it). The link stands in for the password step only: the authenticator code or a passkey always follows. Off by
   default; a company turns it on in its governance settings (`auth.magicLink`, a loosening: a reason and a second admin). Never for
   platform staff, a Company Admin of any company, a person without a confirmed authenticator, or a person whose company requires single sign-on. */
export const MAGIC_LINK = { LINK_MIN: 15, LINK_MS: 15 * 60_000, MAX_PER_HOUR: 3, IP_MAX_PER_HOUR: 10 } as const;
/** The answer to every request, whether or not a link was sent: it says nothing about the account or its company. */
export const MAGIC_SENT = `If your company allows sign-in links and an account uses that email, we have sent one. It works once, for ${MAGIC_LINK.LINK_MIN} minutes, and you still confirm with your second step.`;
export const MAGIC_BAD = "This sign-in link is not valid or has expired. Links work once. Ask for a new one.";
/** A link's token: 32 random bytes, base64url (as invitation tokens). */
export const MAGIC_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
