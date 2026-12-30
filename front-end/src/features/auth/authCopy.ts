/* A2-30: the words of the real sign-in (/login) in one place. The previews on Your account (/auth, demonstration build) use the same
   constants, so a preview can never say something the real screen does not. */
export const SIGN_IN = { h: "Sign in", sub: "Use your work account.", joinLead: "New to your company's workspace?", join: "Request to join", forgot: "Forgot password?", sso: "Use single sign-on",
  next: "Continue", pwH: "Enter your password", change: "Change", magic: "Email me a sign-in link", ssoH: "Continue with single sign-on",
  ssoSub: "Your company signs in through its own identity provider. You come back here when it is done.", usePw: "Use your password instead" } as const;
/** AUTH-30: the page a sign-in link opens. The person presses Continue themselves, so a mail scanner that only loads the page uses nothing. */
export const MAGIC = { sentH: "Check your email", openH: "Finish signing in", openSub: "You opened a sign-in link. Continue, then confirm with your authenticator app or passkey.", open: "Continue",
  demoShared: "Demo accounts are shared: they get no sign-in link. Use a real account (Request to join) to try one." } as const;
/** The three steps of a sign-in, shown above the form. */
export const STEPS = ["Email", "Password", "Verify"] as const;
export const JOIN = { h: "Request to join", sub: "A company admin approves every new account. You join as a Member.", submit: "Send request" } as const;
export const INVITE = { h: "Accept your invitation", sub: "Use the email address the invitation was sent to. New to Selvara: choose a password. If you already have an account: enter its current password.", submit: "Join",
  /* the same for everybody: it says what to do in each case, never which case this is */
  sentH: "Now sign in", sentSub: "If the invitation is valid for this email address and the password was accepted, you have joined and can sign in now. New to Selvara: you set up an authenticator app at your first sign-in. If you already have an account: sign in as you always do, then open your account menu and choose the company under Switch company.",
  sentNo: "If the password was not accepted, we email this address and the invitation stays open. If sign-in does not work, ask your company admin for a new invitation link.",
  here: "This invitation is accepted from the sign-in page, with the email address it was sent to. Sign out first, then accept it here.", out: "Sign out and accept", keep: "Stay signed in" } as const;
export const ENROLL = {
  h: "Set up your authenticator",
  sub: "Your account needs a second step at every sign-in. Add Selvara to an authenticator app by scanning the QR code or entering the key, then type the 6-digit code it shows.",
} as const;
/** The way back for someone without their authenticator and recovery codes. The same words for everybody: they say nothing about an account or a
 *  role. `email`: the support address the operator published (SUPPORT_CONTACT_EMAIL), or null. */
export const LOST = { ask: "Lost your authenticator and recovery codes?", h: "Getting back in",
  member: "Ask a company admin of your company. They ask for a reset of your two-step verification, and a second person approves it.",
  admin: "If you are the admin, or nobody else can ask for you, contact Selvara support",
  at: "at", agreement: "through the contact in your company's agreement with Selvara",
  next: "Support calls you back on the phone number your company already has on record. Never send a password, a code or a recovery code to anybody." } as const;
