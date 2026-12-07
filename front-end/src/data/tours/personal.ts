/* Guided tours of the pages everyone signed in has, outside the role-gated modules: Your account (route `auth`, any section) and the Help
   centre's front page (`help`). */
import type { Tours } from "./types";

export const TOURS: Tours = {
  auth: {
    version: 1,
    title: "Your account",
    steps: [
      { target: "main#content h1", title: "Your account", body: "Your own settings: your profile, how you sign in, and who acts for you while you are away. Only you change them." },
      { title: "Profile", body: "Your name as others see it, your time zone for dates and times, and how often guided tours like this one start by themselves." },
      { title: "Security", body: "Your authenticator app and recovery codes, passkeys, active sessions and recent sign-ins. Sign out a session you do not recognise." },
      { title: "Delegation", body: "Name someone to act for you while you are away, for a set period. They never approve something they asked for themselves." },
      { title: "Recorded", body: "Changes to how you sign in and to delegations are written to the audit log." },
    ],
  },
  help: {
    version: 1,
    title: "Help centre",
    steps: [
      { target: "main#content h1", title: "Help centre", body: "Articles on how each part of Selvara works, written for your role, and a way to ask the Selvara team when an article does not answer it." },
      { title: "Search and read", body: "Search by keyword or browse by topic. Each article says who can do what, and what needs a second person's approval." },
      { title: "Ask a question", body: "Ask sends your question to the Selvara support team. Never include passwords, codes or personal data." },
      { title: "Your questions", body: "My questions lists what you asked and the answers, so you can follow up in the same thread." },
      { title: "Take a tour any time", body: "On any page, open Help in the top bar and choose Take the tour of this page." },
    ],
  },
};
