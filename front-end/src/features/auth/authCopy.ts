/* A2-30: the words of the real sign-in (/login) in one place. The previews on Your account (/auth, demonstration build) use the same
   constants, so a preview can never say something the real screen does not. */
export const SIGN_IN = { h: "Sign in", sub: "Use your work account.", joinLead: "New to your company's workspace?", join: "Request to join", forgot: "Forgot password?", sso: "Use single sign-on" } as const;
export const JOIN = { h: "Request to join", sub: "A company admin approves every new account. You join as a Member.", submit: "Send request" } as const;
export const INVITE = { h: "Accept your invitation", sub: "Use the email address the invitation was sent to. If you already have a Selvara account, enter its current password.", submit: "Join" } as const;
export const ENROLL = {
  h: "Set up your authenticator",
  sub: "Your account needs a second step at every sign-in. Add Selvara to an authenticator app by scanning the QR code or entering the key, then type the 6-digit code it shows.",
} as const;
