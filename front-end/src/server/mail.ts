/* Server-only. Email delivery (production programme group 8b). Owner decision: built, but off until the owner configures an email service;
   until then nothing is sent and every screen that would send says so (links are shown to the person who created them, as before).
   - An HTTPS email API (Resend or Postmark), called with plain fetch like the other providers: no mail library (dependencies are managed by
     Dependabot). Set MAIL_PROVIDER, MAIL_API_KEY and MAIL_FROM (an address on a domain with SPF, DKIM and DMARC) in Vercel.
   - Messages carry a title, a short sentence and a link, never record detail beyond that (SOD_MATRIX section 10) and never a secret other
     than a one-time code sent to its own owner.
   - At most 10 messages to one address in an hour that starts with the first, counted atomically (emails are sent several at once).
     A failure never blocks the change that asked for the message: it is recorded and the screen falls back to showing the link.
   - The audit log records the template and a masked address, never the message.
   - One exception to "a title, a sentence and a link": the signed audit checkpoint (LOG-05, checkpoint.ts) goes to the platform's own
     AUDIT_CHECKPOINT_EMAIL with the signed JSON in the body, so a copy is kept outside Selvara. It holds chain heads (company codes, entry
     numbers, hashes), no record content and no personal data.
   - A second exception (BP-037): a person who accepts a Trust Center NDA gets a copy of the terms they accepted, to their own address. */
import { logFailure } from "./errors";
import { createHash } from "node:crypto";
import { isCompanyPage, linkFor } from "@/lib/companyLink";
import type { AskerEvent } from "@/lib/helpRules";
import { incidentMailText, type IncidentMail } from "@/lib/incidentTexts";
import { httpsNet, type Net } from "./integrations/net";
import type { Deps } from "./types";

export interface MailMessage { to: string; subject: string; text: string; html: string; /** e.g. List-Unsubscribe for update emails */ headers?: Record<string, string> }
export interface Mailer { provider: "resend" | "postmark"; from: string; send(m: MailMessage): Promise<void> }

const EMAIL_RE = /^[^\s@<>"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
export const isMailable = (to: string) => EMAIL_RE.test(to) && to.length <= 254;

export function mailerFromEnv(e: Record<string, string | undefined>, net: Net = httpsNet): Mailer | undefined {
  const provider = (e.MAIL_PROVIDER || "").toLowerCase(); const key = e.MAIL_API_KEY || ""; const from = e.MAIL_FROM || "";
  if (!key || !from || (provider !== "resend" && provider !== "postmark") || !/^[^<>]{0,80}<?[^\s@<>]+@[^\s@<>]+>?$/.test(from)) return undefined;
  const fail = (status: number) => { throw new Error(`mail provider answered ${status}`); };
  if (provider === "resend") return { provider, from, async send(m) {
    const r = await net("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text, html: m.html, ...(m.headers ? { headers: m.headers } : {}) }) });
    if (r.status !== 200 && r.status !== 202) fail(r.status);
  } };
  return { provider: "postmark", from, async send(m) {
    const r = await net("https://api.postmarkapp.com/email", { method: "POST", headers: { "x-postmark-server-token": key, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ From: from, To: m.to, Subject: m.subject, TextBody: m.text, HtmlBody: m.html, MessageStream: m.headers ? "broadcast" : "outbound", ...(m.headers ? { Headers: Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value })) } : {}) }) });
    if (r.status !== 200) fail(r.status);
  } };
}
/** The configured mailer: a test stand-in, none (null), or the environment's. */
export const mailerOf = (d: Deps): Mailer | null => (d.mail === undefined ? mailerFromEnv(process.env, d.net) ?? null : d.mail);
export const mailConfigured = (d: Deps) => !!mailerOf(d);

/* ---------------- templates: a title, a sentence or two, one link ---------------- */
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clip = (v: unknown, n = 120) => String(v ?? "").replace(/[\r\n]+/g, " ").slice(0, n);
export type Template =
  | { t: "invite"; company: string; role: string; link: string; expires: string }
  | { t: "first-admin"; company: string; link: string; expires: string }
  | { t: "join-decided"; company: string; approved: boolean; link: string }
  | { t: "join-domain"; company: string }
  /* A suspended member asked to join again. Only that an admin resumes the access: never the reason. */
  | { t: "join-suspended"; company: string }
  /* SSO phase S4: the company's identity provider added the person (SCIM). Only the company and the sign-in link: never who asked or why. */
  | { t: "scim-added"; company: string; link: string; newAccount: boolean }
  /* SSO phase S2b: the person's identity provider account was linked to their Selvara account at their first single sign-on. */
  | { t: "sso-linked"; company: string; when: string; device: string; link: string }
  /* The person's session ended because the company now requires single sign-on. Never who decided it. */
  | { t: "sso-required"; company: string; link: string }
  /* GAP-075: Supabase Auth refused the password chosen on a request to join or an invitation. Never the password, only whether it was a breach. */
  | { t: "password-refused"; via: "join" | "invite"; company: string; breached: boolean }
  | { t: "mfa-reset"; /** who did it: "Selvara support", or the admins of a named company */ by: string; link: string }
  /* A company's only admin (lib/soleAdmin.ts): nobody else in the company is told, so they are, when Selvara staff ask for the change. */
  | { t: "reset-asked"; recovery: boolean; company: string; link: string }
  /* BP-030: a sign-in from a browser and system the account has not used before. Only their names and the time: never the address. */
  | { t: "new-device"; when: string; device: string; link: string }
  /* AUTH-31: an invitation was accepted with a password that is not the account's. Sent to the invited address only; never the link. */
  | { t: "invite-password"; company: string }
  /* An approved password recovery (passwordRecovery.ts): a single-use link, to the account's own address only. */
  | { t: "password-recovery"; /** who approved it: "Selvara support", or the admins of a named company */ by: string; link: string; minutes: number }
  /** AUTH-30: a single-use sign-in link, to its own owner. */
  | { t: "magic-link"; link: string; minutes: number }
  | { t: "code"; code: string; purpose: string }
  | { t: "vendor-invite"; company: string; vendor: string; link: string; due: string; /** the last day the link works */ until?: string; /** BP-025: the answer date passed (no link: its token is never stored) */ overdue?: boolean }
  | { t: "vendor-clarify"; company: string; vendor: string; link: string; until?: string }
  /* The questionnaire is no longer theirs to answer: cancelled, or given to another contact. Never the reason, a name or a link. */
  | { t: "vendor-closed"; company: string; vendor: string; how: "cancelled" | "contact" }
  /* BP-011: a scheduled run had a failed job, to each platform super admin. Job names and counts only: never a company or a record. */
  | { t: "jobs-failed"; run: string; jobs: { name: string; failed: number }[]; /** companies it had no time for */ left?: number; /** it was stopped before it finished */ stopped?: true; link: string }
  | { t: "elevation-started"; person: string; ticket: string; reason: string; until: string; link: string }
  /* A decision a platform super admin may make waits (platformNotices.ts): what kind, whose company and until when. Never a company's records,
     nor the person or the address the request is about. */
  | { t: "platform-waiting"; what: string; reminder: boolean; expires: string; link: string }
  /* A company's request for another plan was answered. Never the reason (it is on the page). */
  | { t: "plan-answered"; company: string; answer: string; accepted: boolean; link: string }
  /* Selvara changed a company's plan tier or the settings it locks, to its admins. Never who asked or why. */
  | { t: "governance-changed"; company: string; tier: boolean; what: string; link: string }
  /* The Company Owner role passed to this person. */
  | { t: "company-owner"; company: string; link: string }
  /* The company is closing (closureNotices.ts): approved, cancelled, or a reminder before its data is deleted. Never the reason. */
  | { t: "company-closing"; stage: "approved" | "reminder" | "cancelled"; company: string; until: string; link: string }
  /* Approved account erasures whose waiting time ended. A count and a date only. */
  | { t: "erasure-due"; count: number; since: string; link: string }
  | { t: "vendor-doc-expiry"; company: string; vendor: string; doc: string; expires: string; expired: boolean }
  | { t: "vendor-collaborator"; company: string; vendor: string; link: string; due: string; until?: string }
  | { t: "vendor-mfa-reset"; company: string }
  | { t: "trust-decided"; company: string; resource: string; approved: boolean; note: string; /** the day the access given ends */ until?: string; /** "" while the public page is off */ link: string }
  /* BP-037: the signer's copy of the NDA they accepted: the wording, its version and hash, when, and the record's number. */
  | { t: "trust-nda-copy"; company: string; version: number; at: string; sha256: string; ref: string; until: string; text: string }
  /* BP-035: a new version of the NDA took effect and this viewer accepts it again. */
  | { t: "trust-nda-new"; company: string; version: number; link: string }
  /* BP-034: a viewer's access, or one document (`resource`), was taken back. Never the reason. */
  | { t: "trust-access-removed"; company: string; resource: string; link: string }
  | { t: "trust-update"; company: string; title: string; link: string; unsubscribe: string }
  | { t: "invoice"; id: string; amount: string; due: string; link: string; resent: boolean }
  | { t: "help-question"; ref: string; company: string; subject: string; link: string }
  | { t: "help-reply"; ref: string; company: string; subject: string; link: string }
  | { t: "help-answered"; event: AskerEvent; ref: string; subject: string; link: string }
  | { t: "audit-checkpoint"; date: string; scopes: number; kid: string; json: string }
  /* WS4: an evidence request assigned, a reminder before its due date, its due date passed, and (phase 4c follow-up) an earlier due date.
     Only the title, the due date, the company and the link:
     never the instructions, the files or anyone's note (owner's rule). */
  | { t: "evidence-request"; stage: "assigned" | "reminder" | "overdue" | "due-changed" | "co-requester-added"; title: string; due: string; link: string; /** set by sendMail for an active member */ company?: string }
  /* WS1: a delegation of approvals started, extended, ended or ran out. Only the two names, the end time and the link: never the reason. */
  | { t: "delegation"; event: DelegationEvent; from: string; to: string; until: string; link: string }
  /* Phase 3a: outside access about to end, or ended (the scheduler, jobs 19 and 20). Only what it is, the company and the date: never a
     document's content or a questionnaire's answers; a vendor reminder carries no link (the link's token is never stored). */
  | { t: "access-ending"; what: "trust" | "vendor-link"; stage: "warning" | "ended"; company: string; until: string; link: string }
  /* Incidents (lib/incidentTexts.ts IncidentMail): its id, its title only when it is not restricted, or a deadline and the kind of recipient. Never what
     happened, a reason or who is affected. */
  | { t: "incident"; mail: IncidentMail; link: string };
export type DelegationEvent = "created" | "extended" | "ended" | "expired";
/** BP-030: what to do about a sign-in that was not the person's own (the email and the notice say the same). */
export const NOT_YOU = "If it was not you, open Your account, sign out the other sessions, change your password and tell your company admin at once.";
/** The last day a questionnaire link works, as a line of its email. */
const linkEnd = (until?: string) => (until ? [`The link works until ${clip(until, 10)}, or until the answers are submitted.`] : []);
function render(m: Template): { subject: string; lines: string[]; link: string; button: string; foot?: string; pre?: string } {
  switch (m.t) {
    case "invite": return { subject: `${clip(m.company, 80)} invited you to Selvara`, lines: [`${clip(m.company, 80)} invited you to join its Selvara workspace as ${clip(m.role, 30)}.`, `The link works once, with this email address, until ${m.expires}.`], link: m.link, button: "Accept the invitation" };
    case "first-admin": return { subject: `Your Selvara workspace for ${clip(m.company, 80)} is ready`, lines: [`You are the first admin of ${clip(m.company, 80)} on Selvara.`, `The link works once, with this email address, until ${m.expires}. You set a password and an authenticator when you join.`], link: m.link, button: "Set up your account" };
    case "join-decided": return { subject: m.approved ? `You can now sign in to ${clip(m.company, 80)}` : `Your request to join ${clip(m.company, 80)}`, lines: [m.approved ? `A company admin approved your request to join ${clip(m.company, 80)}. Sign in with the password you chose.` : `A company admin of ${clip(m.company, 80)} did not approve your request to join. Ask them if you think this is a mistake.`], link: m.link, button: "Open Selvara" };
    case "scim-added": return { subject: `You were added to ${clip(m.company, 80)} on Selvara`, lines: [`${clip(m.company, 80)} added you to its Selvara workspace through its identity provider.`, m.newAccount ? "To sign in the first time, choose \"Forgot password\" on the sign-in page and set a password with this email address (or use single sign-on, if your company has turned it on)." : "Sign in with your existing Selvara account."], link: m.link, button: "Open Selvara" };
    case "sso-linked": return { subject: `Single sign-on was linked to your Selvara account`, lines: [`You signed in to ${clip(m.company, 80)} on Selvara through your company's single sign-on for the first time (${clip(m.when, 40)}, ${clip(m.device, 80)}). It is now linked to your Selvara account.`, "If this was not you, tell your company admin at once and change your Selvara password."], link: m.link, button: "Open Selvara" };
    case "sso-required": { const company = clip(m.company, 80);
      return { subject: `Sign in to ${company} with single sign-on from now on`, lines: [`${company} now requires single sign-on on Selvara, so your open session, which did not come through it, ended.`, "Sign in again with your work email address and choose Use single sign-on. Your work is unchanged."], link: m.link, button: "Open Selvara" }; }
    case "join-domain": return { subject: `Your request to join ${clip(m.company, 80)}`, lines: [`${clip(m.company, 80)} accepts requests to join only from its own email addresses, so your request was not sent to its admins.`, "Ask a company admin to invite you, or ask again with your work email address. If you did not ask to join, ignore this message."], link: "", button: "" };
    case "join-suspended": { const company = clip(m.company, 80);
      return { subject: `Your access to ${company} is suspended`, lines: [`Your access to ${company} on Selvara is suspended, so your request to join was not sent to its admins.`, "Ask a company admin to resume your access. If you did not ask to join, ignore this message."], link: "", button: "" }; }
    case "password-refused": {
      const company = clip(m.company, 80);
      const why = m.breached ? "The password you chose has appeared in a data breach, so it can't be used." : "The sign-in service didn't accept the password you chose.";
      if (m.via === "join") return { subject: `Your request to join ${company} was not sent`, lines: [`${why} Your request to join ${company} was not sent to its admins.`, "Ask again with a different password. If you didn't ask to join, you can ignore this message."], link: "", button: "" };
      return { subject: `Your invitation to ${company} is still open`, lines: [`${why} Your invitation to join ${company} was not accepted.`, "Open the link in the invitation again and choose a different password. It works until the invitation expires."], link: "", button: "" };
    }
    case "invite-password": { const company = clip(m.company, 80);
      return { subject: `Your invitation to ${company} is still open`, lines: [`Someone tried to accept your invitation to join ${company}, and the password was not accepted. You have not joined.`, "You already have a Selvara account with this email address. Open the link in the invitation again and enter that account's current password. After several wrong passwords, wait a while before you try again. If you forgot it, choose \"Forgot password\" on the sign-in page first.", "If this was not you, you can ignore this message: nothing has changed."], link: "", button: "" }; }
    case "magic-link": return { subject: "Your Selvara sign-in link", lines: [`Use this link to sign in to Selvara. It works once, for ${m.minutes} minutes, and you will still confirm with your authenticator app or passkey.`, "Nobody from Selvara will ask you for this link. If you did not ask for it, ignore this message: nobody can sign in with it without your second step, and your password has not changed."], link: m.link, button: "Sign in to Selvara" };
    case "password-recovery": return { subject: "Set a new Selvara password", lines: [`A request to restore your sign-in was approved by ${m.by} after an identity check. Use this link to choose a new password. It works once, for ${m.minutes} minutes. You set up an authenticator app at your next sign-in.`, `Nobody from Selvara or your company will ask you for this link. If you did not ask for it, do not open it, and tell ${m.by} at once.`], link: m.link, button: "Choose a new password" };
    case "mfa-reset": return { subject: "Your Selvara second factor was reset", lines: [`Your multi-factor authentication was reset by ${m.by} after an identity check, and your sessions were ended.`, `Sign in again and set up a new authenticator. If you did not ask for this, contact ${m.by} at once.`], link: m.link, button: "Sign in" };
    case "reset-asked": { const company = clip(m.company, 80);
      return { subject: m.recovery ? "Selvara support was asked to restore your sign-in" : "Selvara support was asked to reset your second factor", lines: [`Selvara support was asked to ${m.recovery ? "send you a link to choose a new password" : "reset your multi-factor authentication"}. ${company} has no other active Company Admin, so a contact on record confirmed the request. Nothing changes until a second person at Selvara approves it.`,
        "If you asked for this, there is nothing to do now. If you did not, tell Selvara support at once, so that they reject it."], link: m.link, button: "Open Selvara" }; }
    case "new-device": return { subject: "New sign-in to your Selvara account", lines: [`Your account signed in from a browser or device it has not used before: ${clip(m.device, 80)}, ${clip(m.when, 40)}.`, "If this was you, there is nothing to do.", NOT_YOU], link: m.link, button: "Open Your account" };
    case "code": return { subject: `Your Selvara code: ${m.code}`, lines: [`Your one-time code for ${clip(m.purpose, 80)} is ${m.code}.`, "It works once, for 10 minutes. Nobody from Selvara will ask you for it. If you did not ask for it, ignore this message."], link: "", button: "" };
    case "vendor-invite": if (m.overdue) return { subject: `Reminder: ${clip(m.company, 80)}'s security questionnaire for ${clip(m.vendor, 80)} was due ${m.due}`, lines: [`${clip(m.company, 80)} is still waiting for its security questionnaire for ${clip(m.vendor, 80)}, which was due on ${m.due}.`, "Use the link in the email you received to finish and submit it, or ask your contact at the company for a new link."], link: "", button: "" };
      return { subject: `${clip(m.company, 80)} asks ${clip(m.vendor, 80)} to complete a security questionnaire`, lines: [`${clip(m.company, 80)} asks you to complete its security questionnaire for ${clip(m.vendor, 80)}${m.due ? `, by ${m.due}` : ""}.`, "Open the link and confirm this email address; a one-time code is sent to it.", ...linkEnd(m.until)], link: m.link, button: "Open the questionnaire" };
    case "jobs-failed": { const n = m.jobs.length; const left = m.left ?? 0; const cut = `ran out of time before ${left} compan${left === 1 ? "y" : "ies"}`;
      if (m.stopped) return { subject: "Selvara: the scheduled run was stopped", lines: [`The scheduled run of ${clip(m.run, 30)} was stopped before it finished. The run that began now goes on with what it left, and does last what was under way.`], link: m.link, button: "Open Platform Security" };
      return { subject: n ? `Selvara: ${n} scheduled job${n === 1 ? "" : "s"} failed` : "Selvara: the scheduled run did not finish",
        lines: [...(n ? [`The scheduled run of ${clip(m.run, 30)} finished with ${n} failed job${n === 1 ? "" : "s"}:`, ...m.jobs.map((j) => `${clip(j.name, 80)}: ${j.failed} failure${j.failed === 1 ? "" : "s"}`), "What failed runs again with the next scheduled run. The reason is in the server's log."] : []),
          ...(left ? [`The scheduled run of ${clip(m.run, 30)} ${cut}. The next scheduled run starts with ${left === 1 ? "it" : "them"}.`] : [])], link: m.link, button: "Open Platform Security" }; }
    case "elevation-started": return { subject: `Selvara: ${clip(m.person, 80)} elevated (ticket ${clip(m.ticket, 20)})`, lines: [`${clip(m.person, 80)} started a platform elevation until ${clip(m.until, 30)}, for ticket ${clip(m.ticket, 20)}.`, `Reason: ${clip(m.reason, 300)}`, "If you did not expect this, check the platform audit log and end it with the person, or raise a security incident."], link: m.link, button: "Open the platform audit log" };
    case "platform-waiting": return { subject: `Selvara: ${m.reminder ? "reminder, " : ""}a decision is waiting for a platform super admin`, lines: [`${clip(m.what, 240)}.`, m.expires ? `It expires ${clip(m.expires, 30)}. Elevate in the Admin Console to decide it.` : "Elevate in the Admin Console to decide it."], link: m.link, button: "Open the request" };
    case "plan-answered": return { subject: `${clip(m.company, 80)}: your plan request was ${m.accepted ? "accepted" : "declined"}`, lines: [clip(m.answer, 300), "The reason is under Billing & Invoices."], link: m.link, button: "Open Billing & Invoices" };
    case "governance-changed": return { subject: `${clip(m.company, 80)}: Selvara changed your ${m.tier ? "plan tier" : "locked settings"}`, lines: [clip(m.what, 300), "Stricter rules can apply at once. Read what applies now in Team & Rules, Governance. If you did not expect this, contact Selvara support."], link: m.link, button: "Open Governance" };
    case "company-owner": return { subject: `You are now Company Owner of ${clip(m.company, 80)}`, lines: [`The Company Owner role of ${clip(m.company, 80)} on Selvara passed to you. You keep your admin role.`, "Open Team & Rules to see what the role adds and to appoint a deputy. If you did not expect this, ask another company admin."], link: m.link, button: "Open Team & Rules" };
    case "company-closing": return m.stage === "cancelled"
      ? { subject: `${clip(m.company, 80)} is no longer closing`, lines: [`The closure of ${clip(m.company, 80)} on Selvara was cancelled. Nothing was deleted, and the workspace has the access it had before.`], link: m.link, button: "Sign in" }
      : { subject: `${m.stage === "reminder" ? "Reminder: " : ""}${clip(m.company, 80)} is closing on Selvara`, lines: [`The workspace of ${clip(m.company, 80)} is closing. Its data is deleted for good after ${clip(m.until, 30)}.`, "Until then its admins can sign in, read everything and export it: open a list and choose Export, or export the audit log. If the closure is a mistake, contact Selvara support now."], link: m.link, button: "Sign in to export" };
    case "erasure-due": return { subject: `Selvara: ${m.count === 1 ? "an account erasure is" : `${m.count} account erasures are`} due`, lines: [`${m.count === 1 ? "An approved account erasure" : `${m.count} approved account erasures`} can be completed since ${clip(m.since, 10)}.`, "Selvara does not do it by itself: a platform super admin erases the account, or cancels with a reason, in Platform Security. You get this reminder every week until it is done."], link: m.link, button: "Open Platform Security" };
    case "vendor-doc-expiry": return { subject: `${clip(m.company, 80)}: ${clip(m.vendor, 80)}'s ${clip(m.doc, 60)} ${m.expired ? "has expired" : "expires soon"}`, lines: [`${clip(m.company, 80)} holds ${clip(m.vendor, 80)}'s ${clip(m.doc, 60)}, which ${m.expired ? "expired" : "expires"} on ${clip(m.expires, 10)}. Please send them the renewed document.`, "Reply to your contact at the company; this address does not take replies."], link: "", button: "" };
    case "vendor-collaborator": return { subject: `Help answer ${clip(m.company, 80)}'s security questionnaire for ${clip(m.vendor, 80)}`, lines: [`A colleague at ${clip(m.vendor, 80)} asked you to help answer ${clip(m.company, 80)}'s security questionnaire${m.due ? `, due ${m.due}` : ""}. You can save answers and attach evidence; your colleague submits them, and your access ends then.`, "Open the link and confirm this email address; a one-time code is sent to it.", ...linkEnd(m.until)], link: m.link, button: "Open the questionnaire" };
    case "vendor-clarify": return { subject: `${clip(m.company, 80)} asks for a clarification`, lines: [`${clip(m.company, 80)} asks for a clarification on the security questionnaire for ${clip(m.vendor, 80)}. The note is in the portal.`, ...linkEnd(m.until)], link: m.link, button: "Open the questionnaire" };
    case "vendor-closed": { const what = `its security questionnaire for ${clip(m.vendor, 80)}`; const gone = m.how === "cancelled" ? `cancelled ${what}` : `gave ${what} to another contact`;
      return { subject: `${clip(m.company, 80)} ${gone}`, lines: [`${clip(m.company, 80)} ${gone}. The link you received no longer works, and there is nothing more for you to do.`, "If you have a question, ask your contact at the company."], link: "", button: "" }; }
    case "vendor-mfa-reset": return { subject: `${clip(m.company, 80)} reset your authenticator app for its vendor portal`, lines: [`Two admins of ${clip(m.company, 80)} reset the authenticator app you use for its vendor portal, and your open sessions there were ended.`, "The next time you open your questionnaire link, you set up an authenticator app again and get new recovery codes. If you did not ask for this, contact the company at once."], link: "", button: "" };
    case "trust-decided": return { subject: `${clip(m.company, 80)} Trust Center: ${clip(m.resource, 80)}`, lines: [m.approved ? `${clip(m.company, 80)} gave you access to ${clip(m.resource, 80)}.${m.until ? ` Your access ends on ${clip(m.until, 10)}.` : ""} ${m.link ? "Confirm your email address on the Trust Center, accept the NDA, and open the document." : "The page with the documents is not open now. Ask your contact at the company when it opens again."}` : `${clip(m.company, 80)} declined your request for ${clip(m.resource, 80)}.${m.note ? ` Their note: ${clip(m.note, 300)}` : ""}`], link: m.link, button: "Open the Trust Center" };
    case "trust-nda-copy": return { subject: `Your copy of the NDA with ${clip(m.company, 80)}`, lines: [`You accepted version ${m.version} of the non-disclosure agreement of ${clip(m.company, 80)} on ${clip(m.at.slice(0, 16).replace("T", " "), 20)} UTC. It is valid until ${clip(m.until, 10)}.`, `Record ${clip(m.ref, 20)}. SHA-256 of the wording: ${clip(m.sha256, 64)}.`, "The terms you accepted:"], link: "", button: "", pre: m.text };
    case "trust-nda-new": return { subject: `${clip(m.company, 80)}: a new version of the NDA`, lines: [`Version ${m.version} of the non-disclosure agreement of ${clip(m.company, 80)} is now in effect.${m.link ? " Read and accept it to keep opening the documents shared with you." : " You accept it before you next open the documents shared with you. The page with the documents is not open now: ask your contact at the company when it opens again."}`], link: m.link, button: "Open the Trust Center" };
    case "trust-access-removed": return { subject: `${clip(m.company, 80)} Trust Center: your access changed`, lines: [m.resource ? `${clip(m.company, 80)} no longer shares ${clip(m.resource, 160)} with you.` : `${clip(m.company, 80)} ended your access to its documents under NDA.`, "If you think this is a mistake, contact the company."], link: m.link, button: "Open the Trust Center" };
    case "trust-update": return { subject: `${clip(m.company, 80)} Trust Center update`, lines: [`${clip(m.company, 80)} published: ${clip(m.title, 160)}.`], link: m.link, button: "Open the Trust Center", foot: `You get these because you subscribed. Unsubscribe: ${m.unsubscribe}` };
    case "help-question": return { subject: `New support question ${m.ref} from ${clip(m.company, 80)}`, lines: [`${clip(m.company, 80)} asked: ${clip(m.subject, 160)}.`, "Read and answer it in the Admin Console support inbox. The question itself is not included in this email."], link: m.link, button: "Open the support inbox" };
    case "help-reply": return { subject: `Reply on support question ${m.ref} from ${clip(m.company, 80)}`, lines: [`${clip(m.company, 80)} replied on: ${clip(m.subject, 160)}.`, "The question waits for an answer. Read the reply and answer it in the Admin Console support inbox. The reply itself is not included in this email."], link: m.link, button: "Open the support inbox" };
    case "help-answered": if (m.event !== "answered") { const closed = m.event === "closed";
        return { subject: `Selvara support ${closed ? `closed your question ${m.ref}` : `opened your question ${m.ref} again`}`, lines: [`Selvara support ${closed ? "closed" : "opened"} your question "${clip(m.subject, 160)}"${closed ? "" : " again"}.`, closed ? "Every message stays under Help, My questions. Ask a new question there if you need more help." : "You can reply to it in Selvara, under Help, My questions."], link: m.link, button: "Open the question" }; }
      return { subject: `Selvara support answered your question ${m.ref}`, lines: [`Selvara support answered your question "${clip(m.subject, 160)}".`, "Read the answer in Selvara, under Help, My questions."], link: m.link, button: "Read the answer" };
    case "audit-checkpoint": return { subject: `Selvara audit checkpoint ${m.date}`, lines: [`The signed audit checkpoint of ${m.date}: the heads of ${m.scopes} audit chain${m.scopes === 1 ? "" : "s"}, signed with key ${m.kid}.`, "Keep this message unchanged, outside Selvara. To check the audit logs against it, paste the JSON below into the Admin Console (Audit Logs, Verify a checkpoint)."], link: "", button: "", pre: m.json };
    case "evidence-request": {
      const title = clip(m.title, 160); const co = m.company ? [`Company: ${clip(m.company, 80)}.`] : [];
      if (m.stage === "assigned") return { subject: `Evidence requested: ${title}`, lines: [`You are asked for evidence: ${title}.`, `Due ${m.due}.`, ...co], link: m.link, button: "Open the request" };
      if (m.stage === "reminder") return { subject: `Reminder: evidence due ${m.due}`, lines: [`Reminder: ${title}.`, `Due ${m.due}.`, ...co], link: m.link, button: "Open the request" };
      // phase 4c follow-up: an earlier due date asked for by a co-requester (the request itself is unchanged otherwise)
      if (m.stage === "due-changed") return { subject: `New due date: evidence due ${m.due}`, lines: [`The due date of ${title} is now earlier.`, `Due ${m.due}.`, ...co], link: m.link, button: "Open the request" };
      // phase 4c follow-up 3: a company admin added an external auditor to a request as a co-requester (never the admin's note)
      if (m.stage === "co-requester-added") return { subject: `Added to an evidence request: ${title}`, lines: [`You were added as a co-requester of: ${title}.`, `Due ${m.due}.`, ...co], link: m.link, button: "Open the request" };
      return { subject: `Overdue: evidence was due ${m.due}`, lines: [`Overdue: ${title}.`, `It was due ${m.due}.`, ...co], link: m.link, button: "Open the request" };
    }
    case "delegation": {
      const from = clip(m.from, 80); const to = clip(m.to, 80); const until = clip(m.until, 40);
      if (m.event === "created") return { subject: `Approvals delegated: ${from} to ${to}`, lines: [`${from} delegated their approvals to ${to} until ${until}.`], link: m.link, button: "Open delegation" };
      if (m.event === "extended") return { subject: `Delegation extended: ${from} to ${to}`, lines: [`${from} extended the delegation of their approvals to ${to} until ${until}.`], link: m.link, button: "Open delegation" };
      if (m.event === "ended") return { subject: `Delegation ended: ${from} to ${to}`, lines: [`The delegation of ${from}'s approvals to ${to} was ended at ${until}.`], link: m.link, button: "Open delegation" };
      return { subject: `Delegation ran out: ${from} to ${to}`, lines: [`The delegation of ${from}'s approvals to ${to} ran out at ${until}.`], link: m.link, button: "Open delegation" };
    }
    case "access-ending": {
      const company = clip(m.company, 80); const until = clip(m.until, 40);
      if (m.what === "trust") return m.stage === "warning"
        ? { subject: `Your ${company} Trust Center access ends ${until}`, lines: [`Your access to ${company}'s documents under NDA ends on ${until}.`, m.link ? "To keep it, ask for the documents again on the Trust Center before then." : "To keep it, ask your contact at the company before then."], link: m.link, button: "Open the Trust Center" }
        : { subject: `Your ${company} Trust Center access ended`, lines: [`Your access to ${company}'s documents under NDA ended on ${until}.`, m.link ? "You can ask for the documents again on the Trust Center." : "If you still need the documents, ask your contact at the company."], link: m.link, button: "Open the Trust Center" };
      return { subject: `Your ${company} questionnaire link stops working ${until}`, lines: [`The link to ${company}'s security questionnaire stops working on ${until}.`, "Use the link in the email you received to finish and submit it before then, or ask your contact at the company for a new link."], link: "", button: "" };
    }
    case "incident": { const x = incidentMailText(m.mail); return { subject: x.subject, lines: x.lines, link: m.link, button: x.button }; }
    case "invoice": return { subject: `Selvara invoice ${m.id}${m.resent ? " (copy)" : ""}`, lines: [`Invoice ${m.id} for ${m.amount} is due on ${m.due}.`, "Your Company Admins and Billing admins can see it and pay it in Selvara, under Billing & Invoices."], link: m.link, button: "Open Billing & Invoices" };
  }
}
export function compose(to: string, m: Template): MailMessage {
  const r = render(m);
  const text = [...r.lines, ...(r.pre ? ["", r.pre] : []), ...(r.link ? ["", `${r.button}: ${r.link}`] : []), ...(r.foot ? ["", r.foot] : []), "", "Selvara"].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1b1b1f">${r.lines.map((l) => `<p>${esc(l)}</p>`).join("")}${r.pre ? `<pre style="font-size:12px;white-space:pre-wrap">${esc(r.pre)}</pre>` : ""}${r.link ? `<p><a href="${esc(r.link)}">${esc(r.button)}</a></p>` : ""}${r.foot ? `<p style="font-size:12px;color:#5b5b66">${esc(r.foot)}</p>` : ""}<p style="font-size:12px;color:#5b5b66">Selvara</p></body></html>`;
  // bulk updates carry a one-click unsubscribe (RFC 8058) that mail providers show next to the sender
  const headers = m.t === "trust-update" ? { "List-Unsubscribe": `<${m.unsubscribe}>` } : undefined;
  return { to, subject: r.subject.replace(/[\r\n]+/g, " "), text, html, headers };
}

export const maskEmail = (e: string) => { const [u, dom] = e.split("@"); return dom ? `${u.slice(0, 1)}•••@${dom}` : "•••"; };
/** Emails to one address in an hour. Those about incidents have a count of their own, and a higher one: a deadline set by law must not be dropped because of other emails. */
const RATE = 10, INCIDENT_RATE = 40; const HOUR = 3600_000;
export interface MailResult { sent: boolean; reason?: "not configured" | "invalid address" | "rate limited" | "failed" }
/** The company of a link to one of its pages, for a reader who is an active member there: the page can then say which company it belongs to
 *  (lib/companyLink.ts). Anyone else gets the link as it is. */
async function forMember(d: Deps, addr: string, m: Template, tenantId: string | null): Promise<Template> {
  if (!tenantId || !("link" in m) || !m.link.startsWith(d.site.origin)) return m;
  const path = m.link.slice(d.site.origin.length); if (!isCompanyPage(path)) return m;
  const p = await d.store.profileByEmail(addr); const at = p ? await d.dir.membership(tenantId, p.id, p.id) : null; if (at?.status !== "Active") return m;
  const link = `${d.site.origin}${linkFor(path, at.company.ref)}`; return m.t === "evidence-request" ? { ...m, link, company: at.company.name } : { ...m, link };
}
/** Sends one message if email is configured. Never throws: the caller falls back to showing the link. `tenantId` puts the record in that
 *  company's log (null: the platform's). */
export async function sendMail(d: Deps, to: string, m: Template, log: { tenantId: string | null; actor: string; ip: string }): Promise<MailResult> {
  const mailer = mailerOf(d); if (!mailer) return { sent: false, reason: "not configured" };
  const addr = to.trim().toLowerCase(); if (!isMailable(addr)) return { sent: false, reason: "invalid address" };
  const key = createHash("sha256").update(addr).digest("hex").slice(0, 32); const now = d.now();
  const record = (action: string, extra = "") => d.store.audit({ at: now, actor: log.actor, actorId: null, tenantId: log.tenantId, action, target: `${m.t} to ${maskEmail(addr)}${extra}`, cat: "Email", space: log.tenantId ? "ws" : "admin", ip: log.ip });
  const urgent = m.t === "incident"; if ((await d.store.hit("mail-rate", urgent ? `incident:${key}` : key, HOUR)) > (urgent ? INCIDENT_RATE : RATE)) { await record("email.rate_limited"); return { sent: false, reason: "rate limited" }; }
  try { await mailer.send(compose(addr, await forMember(d, addr, m, log.tenantId).catch(() => m))); }
  catch { await record("email.failed", ` (${mailer.provider})`); return { sent: false, reason: "failed" }; }
  // the email has gone: a log entry that fails is not a refusal, or a job would send the email again
  await record("email.sent").catch((e) => logFailure("mail (log)", e));
  return { sent: true };
}
