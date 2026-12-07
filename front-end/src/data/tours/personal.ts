/* Guided tours of the pages everyone signed in has, outside the role-gated modules: Your account (route `auth`, any section) and the Help
   centre's front page (`help`). Your account's sections are separate pages, so each section shows the steps whose `data-tour` hook is on it
   (features/auth/YourAccount.tsx, DelegationSection.tsx); the centred steps show on every section. */
import type { Tours } from "./types";

export const TOURS: Tours = {
  auth: {
    version: 1,
    title: "Your account",
    steps: [
      { target: "main#content h1", title: "Your account", body: "Your own settings, in sections you open from the Settings menu: Profile, Security and, for admins and owners, Out of office & delegation. Only you change them." },
      { target: "[data-tour=\"account-profile\"]", title: "Profile", body: "Your name, email, role and company. Your name appears on your approvals and in the audit log, so it cannot be changed here; if it is wrong, ask Selvara support." },
      { target: "[data-tour=\"account-timezone\"]", title: "Time zone", body: "Times are shown in the zone you choose here. Without one, you see your company's default zone, or this browser's if your company has none." },
      { target: "[data-tour=\"account-tours\"]", title: "Guided tours", body: "Choose when a page's tour starts by itself: First visit only, Again after updates, or Off. Show all tours again starts every tour afresh." },
      { target: "[data-tour=\"account-mfa\"]", title: "Two-step verification", body: "Your authenticator apps and recovery codes, where your account has them. If you lose your phone, a recovery code lets you add a new app." },
      { target: "[data-tour=\"account-passkeys\"]", title: "Passkeys", body: "A passkey signs you in with your device's fingerprint, face or PIN, or a security key, instead of a code. Add an authenticator app first; some roles must also have a passkey." },
      { target: "[data-tour=\"account-sessions\"]", title: "Active sessions", body: "Where you are signed in now. If you see a session you do not recognise, sign out the other sessions." },
      { target: "[data-tour=\"account-activity\"]", title: "Security activity", body: "Recent security events on your account. Sensitive changes, such as new recovery codes or your password, ask you to confirm it is you first." },
      { target: "[data-tour=\"account-delegation\"]", title: "Delegate your approvals", body: "Away? Hand your approver slot to another admin or owner for up to 14 days, with a reason, and end it any time. They still cannot decide what they raised, and each decision is recorded as made for you." },
    ],
  },
  help: {
    version: 1,
    title: "Help centre",
    steps: [
      { target: "main#content h1", title: "Help centre", body: "Short guides to how Selvara works, and a way to ask Selvara support when a guide does not answer your question." },
      { target: "[data-tour=\"help-search\"]", title: "Search the guides", body: "Search by keyword, for example “accept a risk” or “pause agents”. Matching guides are listed as you type." },
      { target: "[data-tour=\"help-topics\"]", title: "Browse by topic", body: "Guides are grouped by topic. Many end with a button that opens the module they are about." },
      { target: "[data-tour=\"help-ask\"]", title: "Ask Selvara support", body: "Ask a question when no guide answers it. Only support staff see it, not your colleagues. Never include passwords, codes or personal data." },
      { target: "[data-tour=\"help-questions\"]", title: "My questions", body: "Your questions and the answers. Reply in the same thread, or close a question you no longer need." },
      { title: "Take a tour any time", body: "On any page, open Help (the question mark at the top) and choose Take the tour of this page." },
    ],
  },
};
