/* Shared rules (decision D3, docs/architecture/BACKEND_FOUNDATION.md section 7). Pure functions with no imports and no state: the server calls
 * them to enforce, the browser calls them to explain (disabled buttons, the demonstration). One rule, two callers, no drift. People are compared
 * by a key the caller chooses: the server passes user ids, the demonstration passes name keys (`personKey` in sod.ts). An empty key never
 * matches anything. Contract: docs/security/SOD_MATRIX.md. */

/** Reasons for approvals, rejections and decisions: at least this many characters. */
export const REASON_MIN = 10;
/** Invitations and requests about a member's role stay open this long. */
export const INVITE_TTL_H = 72;
export const ROLE_REQUEST_TTL_H = 72;

/** Company roles a membership can hold (migration 0003, memberships.role; 0033 adds `billing`, the Billing admin). */
export const COMPANY_ROLES = ["admin", "owner", "analyst", "employee", "auditor", "vendor", "viewer", "billing"] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];
export const isCompanyRole = (r: unknown): r is CompanyRole => typeof r === "string" && (COMPANY_ROLES as readonly string[]).includes(r);
/** Roles a company admin may grant or invite to (the Trust Center visitor is not a team role). Phase 4f (review X4): nor is the Vendor contact,
 *  who comes in through the vendor portal (server/vendorportal.ts); a member who already holds it keeps it until their role is changed. */
export const ASSIGNABLE_ROLES = ["admin", "owner", "analyst", "employee", "auditor", "billing"] as const;
export const isAssignableRole = (r: unknown): boolean => typeof r === "string" && (ASSIGNABLE_ROLES as readonly string[]).includes(r);
export const ROLE_LABEL: Record<string, string> = { admin: "Company Admin", owner: "Process Owner", analyst: "Risk Analyst", employee: "Member", auditor: "External Auditor", vendor: "Vendor Contact", viewer: "Trust Center Visitor", billing: "Billing admin" };
/** A role as the screens name it, for request titles and notices. */
export const roleName = (role: string): string => ROLE_LABEL[role] ?? role;
/** The Billing admin role (owner decision 2026-12-06): the id `billing` on the server, the name "Billing admin" in the demonstration. */
export const isBillingRole = (role: string): boolean => role === "billing" || role.trim().toLowerCase() === "billing admin";
/** Admin, owner and super roles need a second admin to be granted (SOD_MATRIX section 3, Team). Works for role ids and role names. The Billing
 *  admin is not one of them (its name contains "admin"): only granting it needs a second admin (grantNeedsSecondAdmin), and a Billing admin is
 *  not a privileged person for offboarding or MFA resets. */
export const isPrivilegedRole = (role: string): boolean => !isBillingRole(role) && /admin|owner|super/i.test(role);
/** Whether giving this role, by invitation or role change, needs a second company admin: a privileged role, or the Billing admin (owner decision
 *  2026-12-06; SOD_MATRIX section 3, Team). */
export const grantNeedsSecondAdmin = (role: string): boolean => isPrivilegedRole(role) || isBillingRole(role);
/** Whether changing a member's role from `from` to `to` needs a second company admin: giving a role that needs one, or taking away admin or owner
 *  (so one admin cannot demote the others alone). Taking the Billing admin role away follows the role given: at once to Member, a request to
 *  admin or owner. */
export const roleChangeNeedsSecondAdmin = (from: string, to: string): boolean => from !== to && (grantNeedsSecondAdmin(to) || isPrivilegedRole(from));

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a === b;

/** A request sent to Selvara platform staff while the company had nobody who could decide it, and now has somebody: what the person who asked reads. */
export const ASSIST_NOW_YOURS = "Withdraw this request and ask again: your company can now decide it.";
/** The same, for the other admins: only the person who asked withdraws a request. */
export const assistNowYours = (by: string): string => `Your company can now decide this. Ask ${by} to withdraw it and ask again.`;
export interface Decider { key: string; base: string }
export interface ApprovalFacts { status: string; expiresAt: number; approverRoles: string[]; requestedBy: string; forbid: string[]; votes: string[] }
/** The refusal when the Regulated plan took the right to decide away (lib/duties.ts deciderBase), by the duty that decides instead; the last one,
 *  on either plan, when the person's Internal Auditor duty did. */
export const NOT_ELIGIBLE_WHY = "On the Regulated plan this request is decided by a Compliance Lead. See Team & Rules › Duties.";
export const NOT_ON_COMMITTEE_WHY = "On the Regulated plan this request is decided by a Risk Committee member. See Team & Rules › Duties.";
export const AUDITOR_NOT_DECIDER_WHY = "You hold the Internal Auditor duty, so you do not decide the Risk Committee's acceptances: an auditor stays independent of what they audit.";
/** Why this person cannot approve or reject this request, or null when they may. The requester, the people the request forbids (the subject,
 *  the owner) and anyone who already voted never can. */
export function approvalBlock(d: Decider, a: ApprovalFacts, now: number): string | null {
  if (a.status !== "Pending") return `Request is ${a.status.toLowerCase()}.`;
  if (a.expiresAt <= now) return "Request has expired.";
  if (d.base === "not-eligible") return NOT_ELIGIBLE_WHY;
  if (d.base === "not-on-committee") return NOT_ON_COMMITTEE_WHY;
  if (d.base === "internal-auditor") return AUDITOR_NOT_DECIDER_WHY;
  if (!a.approverRoles.includes(d.base)) return a.approverRoles.includes("platform") ? "Selvara platform staff decide this request: your company has no second admin who could." : `Only ${a.approverRoles.join(" / ")} can approve.`;
  if (same(d.key, a.requestedBy)) return "Segregation of duties: you cannot approve your own request.";
  if (a.forbid.some((f) => same(d.key, f))) return "Segregation of duties: you are the subject or owner of this request.";
  if (a.votes.some((v) => same(d.key, v))) return "You have already approved this request.";
  return null;
}
/** Only the requester withdraws, and only while the request is pending. */
export function withdrawBlock(d: Decider, a: Pick<ApprovalFacts, "status" | "requestedBy">): string | null {
  if (!same(d.key, a.requestedBy)) return "Only the requester can withdraw a request.";
  if (a.status !== "Pending") return `Request is ${a.status.toLowerCase()}.`;
  return null;
}
export const reasonBlock = (reason: string): string | null => (reason.trim().length < REASON_MIN ? `Give a reason of at least ${REASON_MIN} characters.` : null);

export interface RoleChange { self: boolean; from: string; to: string; valid: boolean; fromIsAdmin: boolean; toIsAdmin: boolean; admins: number; pending: boolean }
/** Why a company admin cannot change this member's role, or null. Nobody changes their own role; the last admin cannot be demoted; one open
 *  request per member. Whether a second admin must approve is `isPrivilegedRole(to)`. */
export function roleChangeBlock(c: RoleChange): string | null {
  if (c.self) return "Segregation of duties: nobody changes their own role.";
  if (!c.valid) return "Choose a valid role.";
  if (c.from === c.to) return "That is already their role.";
  if (c.fromIsAdmin && !c.toIsAdmin && c.admins <= 1) return "The last remaining admin cannot be demoted.";
  if (c.pending) return "A role change is already pending for this person.";
  return null;
}
/** A privileged grant or invitation needs another admin who could approve it: not the requester and not the person concerned. */
export const secondAdminBlock = (eligible: number, suspendable = false): string | null => (eligible < 1 ? `No eligible second admin (not you, not the member) to approve this. ${nextWithoutSecond(suspendable)}` : null);
/** What the only admin left does now: access ends at once by suspending (SOD_MATRIX section 10), and the rest waits for a second admin. */
const nextWithoutSecond = (suspendable: boolean): string => `${suspendable ? "To end their access now, suspend them in Team & Rules › Members. " : ""}To finish this, invite a second admin (Team & Rules › Invitations).`;
/** Offboarding a person with privileged access when nobody could approve it. `suspendable`: an active member other than the Company Owner. */
export const noSecondApprover = (suspendable: boolean): string => `No eligible second approver (not you, not the person being offboarded). ${nextWithoutSecond(suspendable)}`;

/* ---------- Company Owner, deputy and platform-assisted approval (DECISIONS.md "Role journeys review" 3 to 5; migration 0034) ---------- */
/** A designation on an active company admin's membership: every Company Admin right still applies. */
export type Designation = "owner" | "deputy";
export const DESIGNATION_LABEL: Record<Designation, string> = { owner: "Company Owner", deputy: "Deputy Company Owner" };
export const isDesignation = (v: unknown): v is Designation => v === "owner" || v === "deputy";
/** The approver role of a request the platform decides (approver_roles {platform}): no membership holds it, so no company member can vote. */
export const PLATFORM_APPROVER = "platform";
/** People decisions only (decision 5): workspace configuration is never decided by the platform, except the settings below (0043). */
export const ASSIST_KINDS = ["team-invite", "team-role", "team-owner"] as const;
export const isAssistKind = (k: string): boolean => (ASSIST_KINDS as readonly string[]).includes(k);
/** Migration 0043: the one setting the platform decides for a company with one admin (every change of it is four-eyes). */
export const ASSISTED_SETTINGS = ["sso.enforce"] as const;
export const isAssistedSetting = (key: string): boolean => (ASSISTED_SETTINGS as readonly string[]).includes(key);
/** Whether the platform may decide this request: a people decision, or a change of an assisted setting (team-setting). */
export const isAssistRequest = (a: { kind: string; payload: Record<string, unknown> }): boolean => isAssistKind(a.kind) || (a.kind === "team-setting" && isAssistedSetting(String(a.payload.key ?? "")));
export const isAssisted = (approverRoles: readonly string[]): boolean => approverRoles.includes(PLATFORM_APPROVER);
export const ASSISTED_NOTE = "Your company has no second admin who could approve this, so Selvara platform staff decide it. They see only this request, never your workspace. Invite a second admin to decide these yourselves.";
/** A request about a person that the company cannot decide itself (it has one admin): where to go next. */
export const NEED_SECOND_ADMIN = "No other company admin can approve this. Invite a second admin first (Team & Rules › Invitations). While you have none, Selvara platform staff approve the invitation.";
/** The same for a company setting (governance, retention, legal hold, trusted network): platform staff never decide it (section 24). */
export const NEED_SECOND_ADMIN_SETTING = `${NEED_SECOND_ADMIN} Settings are never decided by Selvara staff, except single sign-on required.`;
/** A legal hold that nobody could release: whoever placed it does not decide its release. */
export const HOLD_NOBODY = "No company admin other than you and the one who placed the hold can approve this. Resume or invite one in Team & Rules first.";
/** Why the actor cannot appoint (or clear, with `target` null) the deputy, or null. Only the Company Owner; the deputy is another active admin. */
export function deputyBlock(c: { actorIsOwner: boolean; target: { activeAdmin: boolean; isOwner: boolean; isDeputy: boolean } | null; hasDeputy: boolean }): string | null {
  if (!c.actorIsOwner) return "Only the Company Owner appoints or removes the deputy.";
  if (!c.target) return c.hasDeputy ? null : "There is no deputy to remove.";
  if (c.target.isOwner) return "The Company Owner cannot also be the deputy.";
  if (!c.target.activeAdmin) return "The deputy must be an active Company Admin. Make them an admin first.";
  if (c.target.isDeputy) return "They are already the deputy.";
  return null;
}
/** Why the actor cannot ask to transfer the Company Owner role to this member, or null. A second person approves the transfer. */
export function transferBlock(c: { actorIsOwner: boolean; self: boolean; targetActiveAdmin: boolean; pending: boolean }): string | null {
  if (!c.actorIsOwner) return "Only the Company Owner can transfer the role.";
  if (c.self) return "You are already the Company Owner.";
  if (!c.targetActiveAdmin) return "The new Company Owner must be an active Company Admin. Make them an admin first.";
  if (c.pending) return "A transfer of the Company Owner role is already pending.";
  return null;
}
/** The Company Owner cannot lose the admin role (or leave) before handing the role over: the server refuses; the database would succeed them. */
export const OWNER_KEEPS_ADMIN = "The Company Owner keeps the admin role. Transfer the Company Owner role first (Team & Rules), then change their role.";
/** Who becomes Company Owner when the company has active admins and none: the deputy, else the longest-serving active admin (0034's trigger). */
export function successorOf(admins: { userId: string; since: number; designation?: Designation | null }[]): string | null {
  const s = [...admins].sort((a, b) => Number(b.designation === "deputy") - Number(a.designation === "deputy") || a.since - b.since || a.userId.localeCompare(b.userId));
  return s[0]?.userId ?? null;
}

/** Names people type (join requests, profiles): letters and the usual punctuation, never markup. */
/** A person's name as stored: Unicode NFC (so "José" typed two ways is one name), trimmed. */
export const normaliseName = (name: string): string => String(name ?? "").normalize("NFC").trim();
export function nameBlock(name: string): string | null {
  const n = normaliseName(name);
  // EDGE-5: count letters in characters (code points), not bytes or UTF-16 units: an emoji alone is not a name, two CJK letters are
  if (Array.from(n).filter((c) => /\p{L}/u.test(c)).length < 2) return "Enter your full name.";
  if (/[<>"`{}[\]\\]/.test(n) || /\p{Cc}/u.test(n)) return "Enter your name without symbols such as < > { } or quotes.";
  // invisible and direction-changing characters (zero-width, bidirectional overrides) can make one name look like another; a zero-width
  // joiner is allowed only inside an emoji sequence
  if (/\p{Cf}/u.test(n.replace(/(?<=\p{Extended_Pictographic}\uFE0F?)\u200D(?=\p{Extended_Pictographic})/gu, ""))) return "Enter your name without invisible or direction-changing characters.";
  // lookalike letters: Latin mixed with Cyrillic or Greek (for example a Cyrillic о in "Jordan") is refused; any one alphabet is fine
  if (/\p{Script=Latin}/u.test(n) && (/\p{Script=Cyrillic}/u.test(n) || /\p{Script=Greek}/u.test(n))) return "Write your name in one alphabet.";
  return null;
}

/* ---------- platform (Admin Console, slice 3a) ---------- */
export const ELEVATION_MAX_MIN = 60;
export const ELEVATION_REASON_MIN = 15;
/** A ticket reference such as SEC-1234 (also used in audit text, so only this shape is accepted). */
export const TICKET_RE = /^[A-Z]{2,6}-\d{1,6}$/;
/** Why an elevation cannot start with these details, or null. A reason, a ticket and at most 60 minutes. */
export function elevationBlock(e: { reason: string; ticket: string; minutes: number }): string | null {
  if (e.reason.trim().length < ELEVATION_REASON_MIN) return `Enter a reason of at least ${ELEVATION_REASON_MIN} characters.`;
  if (!TICKET_RE.test(e.ticket.trim())) return "Enter a ticket reference such as SEC-1234.";
  if (!Number.isInteger(e.minutes) || e.minutes < 1 || e.minutes > ELEVATION_MAX_MIN) return `Choose a duration of ${ELEVATION_MAX_MIN} minutes or less.`;
  return null;
}
/** A company code people type to join: 3 to 40 lower-case letters, digits and hyphens. */
export const COMPANY_CODE_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export function companyBlock(c: { ref: string; name: string }): string | null {
  if (!COMPANY_CODE_RE.test(c.ref)) return "Company code: 3 to 40 lower-case letters, digits and hyphens, starting with a letter or digit.";
  const n = c.name.trim();
  if (n.length < 2 || n.length > 120) return "Company name: 2 to 120 characters.";
  if (/[<>"`{}[\]\\]/.test(n) || /\p{Cc}/u.test(n)) return "Enter the company name without symbols such as < > { } or quotes.";
  return null;
}

/* ---------- support access (slice 3b) ---------- */
/** A company's support grant lasts at most this long (migration 0007 checks it too). */
export const SUPPORT_GRANT_MAX_H = 8;
export const SUPPORT_GRANT_HOURS = [1, 4, 8] as const;
/** Why a company admin cannot give a support grant with these details, or null. */
export function supportGrantBlock(g: { reason: string; hours: number; live: boolean }): string | null {
  if (g.live) return "A support grant is already live. Revoke it first to give a new one.";
  if (!Number.isInteger(g.hours) || g.hours < 1 || g.hours > SUPPORT_GRANT_MAX_H) return `Choose a duration of ${SUPPORT_GRANT_MAX_H} hours or less.`;
  return reasonBlock(g.reason);
}
