/* Team & Rules stubs. Mock mode keeps TEAM_SETTINGS in memory; the caller does wsLog / toast / bumpData.
 * The real API MUST authorize every settings change and invitation server-side (tenant admin only), send the invitation e-mail itself with a
 * single-use expiring token, and never trust the role chosen in the client. */
import seed from "@/data/teamSeed.json";
import roles from "@/data/userRoles.json";
import { DATA } from "@/lib/data";
import { BRANDS, DEFAULT_BRAND, isBrand } from "@/lib/brand";
import { CUSTOM_BOUNDS, acct, isPreset, ruleFor, saveAcct, validCustom } from "@/lib/accountSecurity";
import { saveTrustedNets, trustedNets, type TrustedNet } from "@/lib/ipGuard";
import { TRUSTED_LABEL_MAX, trustedNetBlock } from "@/lib/trustedNets";
import { endedBy, registerKind, settle } from "@/lib/approvalFlow";
import { notifyDemo } from "@/lib/demoNotices";
import { resumedText, roleChangedText } from "@/lib/memberNotices";
import { approvals, requestApproval } from "@/lib/approvals";
import { teamAskedText } from "@/lib/requestPath";
import { wsLog } from "@/lib/audit";
import { clampText, isEmail, secureHex } from "@/lib/security";
import { grantNeedsSecondAdmin, HOLD_NOBODY, isAssistKind, NEED_SECOND_ADMIN, NEED_SECOND_ADMIN_SETTING, roleChangeBlock, roleChangeNeedsSecondAdmin, secondAdminBlock } from "@/lib/rules";
import { assertRole, getActor, hasRole, isSamePerson, SodError, SOD } from "@/lib/sod";
import { bumpData } from "@/lib/store";
import { ADMIN_ROLE, adminCount, demoDesignation, holdsPrivilegedAccess, isPrivilegedRoleName, memberRole } from "@/lib/teamRoles";
import { RESUME_TTL_H, resumeBlock, suspendBlock } from "@/lib/suspension";
import { endDelegationsOf } from "./delegation";
import { assertDeciders } from "./deciders";
import { eligibleApprovers, endRecoveryLinks } from "./mfa";
import { RECOVERY_MEMBER } from "@/lib/passwordRecovery";
import { apiFetch, viaApi } from "./http";
import { demoConfirmed } from "./identity";
import { rolePurpose } from "@/lib/privilegedRequests";
import type { ResetReview } from "@/lib/resetReview";
import type { RequirementNotice } from "@/lib/ssoRequirement";
import type { GovernanceDiff } from "@/lib/governance";
import { wsMeta } from "./ws";
import { UPLOAD_MAX_MB, UPLOAD_MIN_MB, uploadLimitBytes } from "@/lib/uploadPolicy";

export interface TeamSettings { reviewCycle: string; appetite: string; controlSla: string; critSla: string; approvers: string[]; baseline: string[]; /** Workspace brand preset id (`@/lib/brand`). */ brand: string; /** Agent track record before raising autonomy: approved suggestions needed (and the clean window), 0 = no track record required. */ agentTrackRecord: number }
export const TEAM_SETTINGS: TeamSettings = { brand: DEFAULT_BRAND, agentTrackRecord: 3, ...JSON.parse(JSON.stringify(seed.TEAM_SETTINGS)) };
export const USER_ROLES: string[] = roles.USER_ROLES;
export const REVIEW_CYCLES = ["Monthly", "Quarterly", "Annually"];
export const APPETITES = ["Low", "Moderate", "High"];
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });

/** Admins only (admin, admin2). UI gate; every mutation below asserts the role again. */
export const teamCanManage = (roleId: string) => hasRole(roleId, "admin");
export const KINDS = ["team-role", "team-invite", "team-network", "team-rule", "team-retention", "team-hold", "team-resume"];
export const isPrivilegedRole = isPrivilegedRoleName;
const fmtUtc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Settings, SLAs, review cycles: admin only, every change audited with before and after. */
export function setSetting(key: "reviewCycle" | "appetite" | "controlSla" | "critSla", value: string) {
  return viaApi<void>(() => {
    assertRole("change review cycles and SLAs", "admin");
    if (key === "reviewCycle" && !REVIEW_CYCLES.includes(value)) throw new SodError("Choose a valid review cycle.");
    if (key === "appetite" && !APPETITES.includes(value)) throw new SodError("Choose a valid appetite.");
    const before = TEAM_SETTINGS[key]; TEAM_SETTINGS[key] = clampText(value, 40);
    wsLog("team.setting.changed", `${key}: ${before} → ${TEAM_SETTINGS[key]}`, "System"); bumpData();
  }, () => post<void>("/team/settings", { [key]: value }));
}
/** Workspace colour: admin only, one of the contrast-checked presets (anything else is refused), audited with before and after. */
export function setBrand(id: string) {
  return viaApi<void>(() => {
    assertRole("change the workspace colour", "admin");
    if (!isBrand(id)) throw new SodError("Choose one of the listed colours.");
    const before = TEAM_SETTINGS.brand; TEAM_SETTINGS.brand = id;
    wsLog("team.brand.changed", `${before} → ${id}`, "System"); bumpData();
  }, () => post<void>("/team/settings", { brand: id }));
}
export const BRAND_CHOICES = BRANDS;
/** Track record an agent needs before its autonomy can be raised (docs/security/SOD_MATRIX.md section 11). 0 turns it off for small teams;
 *  the second person's approval of the raise always stays. */
export const TRACK_RECORD_CHOICES = [{ value: 3, label: "3 suggestions" }, { value: 2, label: "2 suggestions" }, { value: 0, label: "Off" }] as const;
/** Admin only, one of the listed values (anything else is refused), audited with before and after. */
export function setAgentTrackRecord(n: number) {
  return viaApi<void>(() => {
    assertRole("change the agent track record", "admin");
    if (!TRACK_RECORD_CHOICES.some((c) => c.value === n)) throw new SodError("Choose 3, 2 or Off.");
    const before = TEAM_SETTINGS.agentTrackRecord; if (before === n) return;
    TEAM_SETTINGS.agentTrackRecord = n;
    const show = (v: number) => (v ? `${v} approved suggestions` : "off");
    wsLog("team.agent_track_record.changed", `${show(before)} → ${show(n)}`, "System"); bumpData();
  }, () => post<void>("/team/settings", { agentTrackRecord: n }));
}
export function saveSettings() {
  return viaApi<void>(() => { assertRole("save settings", "admin"); }, () => post<void>("/team/settings/save", { ...TEAM_SETTINGS }));
}
export function addApprover(name: string) {
  return viaApi<void>(() => {
    assertRole("add an approver", "admin");
    const n = clampText(name, 80); if (!n) throw new SodError("Name is required.");
    TEAM_SETTINGS.approvers.push(n); wsLog("procurement.approver.added", n, "System"); bumpData();
  }, () => post<void>("/team/approvers", { name }));
}
/** Removing an approver needs an admin and is audited; the last approver cannot be removed (the gate must always have one). */
export function removeApprover(i: number) {
  return viaApi<string | null>(() => {
    assertRole("remove an approver", "admin");
    const a = TEAM_SETTINGS.approvers[i]; if (a === undefined) return null;
    if (TEAM_SETTINGS.approvers.length <= 1) throw new SodError("The last approver cannot be removed.");
    TEAM_SETTINGS.approvers.splice(i, 1); wsLog("procurement.approver.removed", a, "System"); bumpData(); return a;
  }, () => apiFetch<string | null>(`/team/approvers/${i}`, { method: "DELETE" }));
}

/** Demonstration: a Team request for another company admin, and the notice to those who may decide it (server/teamOutcome.ts teamAsked). One
 *  that no other active admin could approve is refused, as on the server, except an invitation or a role change (Selvara staff decide those there). */
export function requestTeamApproval(input: Parameters<typeof requestApproval>[0]) {
  if (!isAssistKind(input.kind)) assertDeciders(["admin"], input.forbid ?? [], input.kind === "team-hold" ? HOLD_NOBODY : input.kind === "team-resume" ? NEED_SECOND_ADMIN : NEED_SECOND_ADMIN_SETTING);
  const ap = requestApproval(input);
  for (const name of eligibleApprovers(["admin"], ...(input.forbid ?? []))) notifyDemo(name, teamAskedText(ap.requestedBy, ap.title), "/ws/team/members");
  return ap;
}

/* ---------- invitations (72 h) ---------- */
export interface Invitation { id: string; email: string; role: string; invitedBy: string; createdAt: number; expiresAt: number; status: "Pending" | "Expired" | "Revoked" }
export const INVITATIONS: Invitation[] = [];
/** Marks elapsed invitations Expired (audited once each). Call from the UI on a timer and before any invitation action. */
export function sweepInvites(): void {
  const now = Date.now(); let ch = false;
  INVITATIONS.forEach((v) => { if (v.status === "Pending" && v.expiresAt <= now) { v.status = "Expired"; wsLog("member.invitation.expired", `${v.email} (${v.role}); ${v.id}`, "Access", "System"); ch = true; } });
  if (ch) bumpData();
}
const issue = (email: string, role: string, by: string): Invitation => {
  const now = Date.now();
  const v: Invitation = { id: "INV-" + secureHex(3).toUpperCase(), email, role, invitedBy: by, createdAt: now, expiresAt: now + SOD.INVITE_TTL_H * 3600_000, status: "Pending" };
  INVITATIONS.unshift(v);
  wsLog("member.invited", `${email} (${role}); ${v.id}; link expires ${fmtUtc(v.expiresAt)}`, "Access"); bumpData();
  return v;
};
registerKind("team-invite", {
  describe: (a) => `Invite ${a.payload.email} as ${a.payload.role}`,
  apply: (a) => { issue(String(a.payload.email), String(a.payload.role), a.requestedBy + " (approved by " + a.approvals.map((x) => x.by).join(", ") + ")"); },
  closed: (a) => { wsLog("member.invite." + a.status.toLowerCase(), `${a.payload.email} (${a.payload.role})${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, "Access", endedBy(a)); },
});
registerKind("team-role", {
  describe: (a) => `${a.payload.from} → ${a.payload.role}`,
  apply: (a) => {
    const p = DATA.people.find((x) => x.id === a.payload.personId); if (!p) return;
    p.wsRole = String(a.payload.role); endDelegationsOf(p.name, "role"); notifyDemo(p.name, roleChangedText("this company", String(a.payload.from), p.wsRole), null);
    wsLog("member.role.changed", `${p.name}: ${a.payload.from} → ${a.payload.role}; requested by ${a.requestedBy}, approved by ${a.approvals.map((x) => x.by).join(", ")}`, "Access"); bumpData();
  },
  closed: (a) => { wsLog("member.role." + a.status.toLowerCase(), `${a.subject} → ${a.payload.role}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, "Access", endedBy(a)); },
});

/** Invite a member. Privileged roles (admin, owner, super*) and the Billing admin need a second admin; others are issued now. The role must be a
 *  known role (no silent fallback). */
export function inviteMember(input: { email: string; role: string }) {
  return viaApi<{ email: string; role: string; pending: boolean; expiresAt: number }>(() => {
    settle(); sweepInvites();
    assertRole("invite members", "admin");
    const email = clampText(input.email, 254).toLowerCase();
    if (!isEmail(email)) throw new SodError("Enter a valid email address.");
    if (!USER_ROLES.includes(input.role)) throw new SodError("Choose a valid role.");
    if (INVITATIONS.some((v) => v.status === "Pending" && v.email === email) || approvals.get().list.some((a) => a.status === "Pending" && a.kind === "team-invite" && a.payload.email === email)) throw new SodError("An invitation for this email is already pending.");
    if (grantNeedsSecondAdmin(input.role)) {
      if (!eligibleApprovers(["admin"]).length) throw new SodError(NEED_SECOND_ADMIN);
      requestTeamApproval({ kind: "team-invite", title: `Invite ${email} as ${input.role}`, subject: email, needs: 1, approverRoles: ["admin"], ttlHours: SOD.INVITE_TTL_H, domain: "ws", payload: { email, role: input.role } });
      wsLog("member.invite.requested", `${email} (${input.role}); second admin approval required`, "Access");
      return { email, role: input.role, pending: true, expiresAt: 0 };
    }
    const v = issue(email, input.role, "self");
    return { email, role: input.role, pending: false, expiresAt: v.expiresAt };
  }, () => post<{ email: string; role: string; pending: boolean; expiresAt: number }>("/team/invitations", input));
}
export function revokeInvitation(id: string) {
  return viaApi<void>(() => {
    assertRole("revoke an invitation", "admin");
    const v = INVITATIONS.find((x) => x.id === id); if (!v || v.status !== "Pending") throw new SodError("Invitation is not pending.");
    v.status = "Revoked"; wsLog("member.invitation.revoked", `${v.email} (${v.role}); ${v.id}`, "Access"); bumpData();
  }, () => post<void>(`/team/invitations/${encodeURIComponent(id)}/revoke`, {}));
}

/** Grant/change a member's workspace role. Nobody changes their own; the last admin cannot be demoted; any change that gives or takes away a
 *  privileged role (admin, owner) needs a second admin, so one admin cannot demote the others alone. Giving the Billing admin role needs one
 *  too; taking it away follows the role given (rules.ts roleChangeNeedsSecondAdmin, as the server). */
export function changeMemberRole(personId: string, role: string) {
  return viaApi<{ name: string; pending: boolean }>(() => {
    settle();
    assertRole("change a member's role", "admin");
    const p = DATA.people.find((x) => x.id === personId); if (!p) throw new SodError("Person not found.");
    const from = memberRole(p);
    const why = roleChangeBlock({ self: isSamePerson(getActor().name, p.name), from, to: role, valid: USER_ROLES.includes(role), fromIsAdmin: from === ADMIN_ROLE, toIsAdmin: role === ADMIN_ROLE, admins: adminCount(),
      pending: approvals.get().list.some((a) => a.status === "Pending" && a.kind === "team-role" && isSamePerson(a.subject, p.name)) });
    if (why) throw new SodError(why);
    const needsSecond = roleChangeNeedsSecondAdmin(from, role);
    if (needsSecond) { const none = secondAdminBlock(eligibleApprovers(["admin"], p.name).length, demoDesignation(p) !== "owner" && !p.suspended); if (none) throw new SodError(none); }
    return demoConfirmed(rolePurpose(personId, role), () => { // BP-029, as the server
    if (needsSecond) {
      const ap = requestTeamApproval({ kind: "team-role", title: grantNeedsSecondAdmin(role) ? `Grant ${role} to ${p.name}` : `Change ${p.name} from ${from} to ${role}`, subject: p.name, needs: 1, approverRoles: ["admin"], forbid: [p.name], ttlHours: 72, domain: "ws", payload: { personId: p.id, role, from } });
      wsLog("member.role.requested", `${p.name}: ${from} → ${role}; second admin approval required (${ap.id})`, "Access");
      return { name: p.name as string, pending: true };
    }
    p.wsRole = role; endDelegationsOf(p.name, "role"); notifyDemo(p.name, roleChangedText("this company", from, role), null);
    wsLog("member.role.changed", `${p.name}: ${from} → ${role}`, "Access"); bumpData();
    return { name: p.name as string, pending: false };
    });
  }, () => post<{ name: string; pending: boolean }>(`/team/members/${encodeURIComponent(personId)}/role`, { role }));
}

/* ---------- BP-028: suspending a member and giving their access back (lib/suspension.ts, as the server) ---------- */
export function suspendMember(id: string, reason: string) {
  return viaApi<{ status: string; warning?: string }>(() => {
    settle(); assertRole("suspend a member", "admin");
    const p = DATA.people.find((x) => x.id === id && !x.contractor); if (!p) throw new SodError("Person not found.");
    const why = suspendBlock({ self: isSamePerson(getActor().name, p.name), status: p.suspended ? "Suspended" : "Active", owner: demoDesignation(p) === "owner", lastAdmin: memberRole(p) === ADMIN_ROLE && adminCount() <= 1, reason });
    if (why) throw new SodError(why);
    p.suspended = { at: Date.now(), reason: clampText(reason, 300) }; endDelegationsOf(p.name); endRecoveryLinks(RECOVERY_MEMBER, p.name);
    wsLog("member.suspended", `${p.name}; reason: ${p.suspended.reason}`, "Access"); bumpData();
    return { status: "Suspended" };
  }, () => post<{ status: string; warning?: string }>(`/ws/members/${encodeURIComponent(id)}/suspend`, { reason }));
}
export function resumeMember(id: string, reason: string) {
  return viaApi<{ pending: boolean }>(() => {
    settle(); assertRole("resume a member", "admin");
    const p = DATA.people.find((x) => x.id === id); if (!p) throw new SodError("Person not found.");
    const why = resumeBlock({ status: p.suspended ? "Suspended" : "Active", pending: approvals.get().list.some((a) => a.status === "Pending" && a.kind === "team-resume" && a.payload.personId === id), reason });
    if (why) throw new SodError(why);
    const text = clampText(reason, 300);
    if (grantNeedsSecondAdmin(memberRole(p)) || holdsPrivilegedAccess(p.name)) {
      const none = secondAdminBlock(eligibleApprovers(["admin"], p.name).length); if (none) throw new SodError(none);
      const ap = requestTeamApproval({ kind: "team-resume", title: `Resume ${p.name} (privileged access)`, subject: p.name, needs: 1, approverRoles: ["admin"], forbid: [p.name], ttlHours: RESUME_TTL_H, domain: "ws", payload: { personId: id, reason: text } });
      wsLog("member.resume.requested", `${p.name}; reason: ${text}; second admin approval required (${ap.id})`, "Access"); bumpData();
      return { pending: true };
    }
    delete p.suspended; wsLog("member.resumed", `${p.name}; reason: ${text}`, "Access"); notifyDemo(p.name, resumedText("this company"), null); bumpData();
    return { pending: false };
  }, () => post<{ pending: boolean }>(`/ws/members/${encodeURIComponent(id)}/resume`, { reason }));
}
registerKind("team-resume", {
  describe: (a) => a.title,
  apply: (a) => {
    const p = DATA.people.find((x) => x.id === a.payload.personId); if (!p?.suspended) return;
    delete p.suspended; wsLog("member.resumed", `${p.name}; reason: ${a.payload.reason}; requested by ${a.requestedBy}, approved by ${a.approvals.map((x) => x.by).join(", ")}`, "Access"); notifyDemo(p.name, resumedText("this company"), null); bumpData();
  },
  closed: (a) => { wsLog("member.resume." + a.status.toLowerCase(), `${a.subject}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, "Access", endedBy(a)); },
});

/* ---------- sign-in protection settings (docs/security/SOD_MATRIX.md section 12) ---------- */
/** Account lockout preset for this company's workspace accounts: admin only, one of the presets, audited with before and after. */
export function setLockoutPreset(v: string, custom?: { attempts: number; minutes: number }) {
  return viaApi<void>(() => {
    assertRole("change the account lockout", "admin");
    if (!isPreset(v)) throw new SodError("Choose one of the listed presets.");
    if (v === "custom" && (!custom || !validCustom(custom))) throw new SodError(`Custom lockout: ${CUSTOM_BOUNDS.attempts[0]} to ${CUSTOM_BOUNDS.attempts[1]} attempts and ${CUSTOM_BOUNDS.minutes[0]} to ${CUSTOM_BOUNDS.minutes[1]} minutes, whole numbers.`);
    const s = acct(); const before = ruleFor(s.lockout);
    if (s.lockout === v && (v !== "custom" || (s.custom.attempts === custom!.attempts && s.custom.minutes === custom!.minutes))) return;
    s.lockout = v; if (v === "custom") s.custom = { attempts: custom!.attempts, minutes: custom!.minutes }; saveAcct();
    const after = ruleFor(v);
    wsLog("team.lockout.changed", `${before.label} (${before.note}) → ${after.label} (${after.note})`, "Access"); bumpData();
  }, () => post<void>("/team/settings", { lockout: v, custom }));
}
export const lockoutPreset = () => acct().lockout;

/* ---------- WS5: the company's upload size limit (owner's decision D3) ---------- */
/** 4 MB unless a company admin lowered it (1 to 4 MB, never above 4). Production: GET / POST /ws/upload-settings, company admins only, audited
 *  with before and after; the server enforces it on every upload. The demonstration keeps it in memory and shows it next to its upload controls. */
export interface UploadLimit { maxMb: number; min: number; max: number; scanner?: string }
let demoUploadMb = UPLOAD_MAX_MB;
export const getUploadLimit = () => viaApi<UploadLimit>(() => ({ maxMb: demoUploadMb, min: UPLOAD_MIN_MB, max: UPLOAD_MAX_MB, scanner: "not configured" }), () => apiFetch<UploadLimit>("/ws/upload-settings"));
export function setUploadLimit(mb: number) {
  return viaApi<void>(() => {
    assertRole("change the upload limit", "admin");
    if (!Number.isInteger(mb) || mb < UPLOAD_MIN_MB || mb > UPLOAD_MAX_MB) throw new SodError(`Choose a whole number of megabytes from ${UPLOAD_MIN_MB} to ${UPLOAD_MAX_MB}.`);
    if (mb === demoUploadMb) return;
    wsLog("uploads.limit.changed", `${demoUploadMb} MB → ${mb} MB`, "Security"); demoUploadMb = mb; wsMeta.set({ uploadMax: uploadLimitBytes(mb) }); bumpData();
  }, async () => { await post<unknown>("/ws/upload-settings", { maxMb: mb }); wsMeta.set({ uploadMax: uploadLimitBytes(mb) }); });
}

/* ---------- production (NEXT_PUBLIC_API_MODE=http): the company's data from the server ---------- */
/** A member of the session's company. Production: GET /team/members (company admins only; the server scopes it to the session's company). */
export interface MemberRow { id: string; name: string; email: string; role: string; status: "Pending" | "Active" | "Suspended"; since: number; /** The signed-in admin's own row. */ me?: boolean;
  /** Company Owner or deputy (migration 0034): a designation on an active admin. */ designation?: "owner" | "deputy" | null;
  /** Their manager's id (gap G4, migration 0044): told when their work is overdue. */ manager?: string | null; /** BP-028: since when and why (status Suspended). */ suspended?: { at: number; reason: string } }
export const listMembers = () => apiFetch<MemberRow[]>("/team/members");
/** The company's account lockout. Production: GET /team/settings. */
export interface Lockout { preset: string; custom?: { attempts: number; minutes: number } }
export const getLockout = () => apiFetch<{ lockout: Lockout }>("/team/settings").then((r) => r.lockout);
/** EDGE-20: the email domains this company accepts requests to join from (empty: any). Production: GET / POST /team/settings, admins only. */
export const getJoinDomains = () => apiFetch<{ joinDomains?: string[] }>("/team/settings").then((r) => r.joinDomains ?? []);
export const setJoinDomains = (domains: string[]) => post<void>("/team/settings", { joinDomains: domains });
/** SSO phase S1: the company's email domains (company admins; GET /team/domains). Only the server can look up DNS, so there is no demonstration
 *  copy: the screen says so. Adding, verifying and removing are for the Company Owner or a delegated admin, on Professional and Enterprise. */
export interface DomainView { id: string; domain: string; status: "Pending" | "Verified" | "Unverified"; host: string; value: string; createdBy: string; createdAt: number; verifiedAt: number | null; lastCheckAt: number | null; failures: number }
export interface DomainsView { entitled: boolean; canEdit: boolean; domains: DomainView[] }
export const getDomains = () => apiFetch<DomainsView>("/team/domains");
export const addDomain = (domain: string) => post<DomainView>("/team/domains", { domain });
export const verifyDomain = (id: string) => post<DomainView>(`/team/domains/${encodeURIComponent(id)}/verify`, {});
export const removeDomain = (id: string) => apiFetch<{ id: string; domain: string }>(`/team/domains/${encodeURIComponent(id)}`, { method: "DELETE" });
/** SSO phase S2b: the company's single sign-on connection (OpenID Connect; GET ws/data/sso). The client secret is never sent back, only its last
 *  four characters. Production only: the server talks to the identity provider. */
export interface SsoTestView { at: number; by: string; ok: boolean; email: string; name: string; mfa: boolean; detail: string; fresh: boolean }
export interface SsoSamlView { acsUrl: string; spEntityId: string; metadataUrl: string | null; certNotAfter: number | null; /** Whole days until the expiry, by the server's clock (negative: expired). */ certDaysLeft: number | null; certSubject: string }
export interface SsoConnectionView { id: string; protocol: "oidc" | "saml"; /** SSO phase S2: SAML only (issuer is then the identity provider's entity id). */ saml: SsoSamlView | null; status: "Draft" | "Tested" | "Active" | "Disabled"; issuer: string; clientId: string; secretHint: string; updatedBy: string; updatedAt: number; test: SsoTestView | null; activatedBy: string | null; activatedAt: number | null; disabledBy: string | null; disabledAt: number | null; breakGlass: { userId: string; name: string }[]; adminSignIn: { at: number; by: string } | null }
export interface SsoView { entitled: boolean; canEdit: boolean; /** Also while the requirement is paused for the plan. */ canBreakGlass: boolean; /** The requirement is set but paused, and why (lib/ssoRequirement.ts). */ requirement: RequirementNotice | null; redirectUri: string; samlAvailable: boolean; verifiedDomains: number; mfa: "selvara" | "idp"; enforce: "off" | "domain" | "all"; jit: "off" | "on"; testDays: number; breakGlassMax: number; admins: { id: string; name: string }[]; connection: SsoConnectionView | null }
export const getSso = () => apiFetch<SsoView>("/ws/data/sso");
export const saveSso = (input: { protocol: "oidc"; issuer: string; clientId: string; clientSecret: string } | { protocol: "saml"; metadataUrl?: string; metadataXml?: string }) => post<SsoConnectionView>("/ws/sso/connection", input);
export const testSso = () => post<{ url: string }>("/ws/sso/connection/test", {});
/** `warning`: what to do next (no break-glass admin is left). */
export const activateSso = () => post<SsoConnectionView & { warning?: string }>("/ws/sso/connection/activate", {});
export const setBreakGlass = (userIds: string[]) => post<SsoConnectionView & { warning?: string }>("/ws/sso/break-glass", { userIds });
export const removeSso = (reason: string) => post<{ removed: true }>("/ws/sso/connection/remove", { reason });
export const disableSso = (reason: string) => post<SsoConnectionView>("/ws/sso/connection/disable", { reason });
/* SSO phase S4: SCIM provisioning (server/scim.ts). Tokens are approved through the workspace four-eyes engine (/ws/four-eyes). */
export interface ScimTokenView { id: string; label: string; days: number; ips: string[]; prefix: string; created: string; expires: string; lastUsed: string; uses: number; requestedBy: string; approvalId?: string; status: string; revealable: boolean }
export interface ScimHeldView { id: string; userId: string; userName: string; person: string; action: "deactivate" | "delete" | "role" | "grant" | "duty"; why: "privileged" | "bulk" | "mapping"; when: string; tokenLabel: string; from?: string; to?: string }
interface WsApproval { id: string; kind: string; title: string; requestedBy: string; requestedById: string; status: ApprovalItem["status"]; createdAt: number; expiresAt: number; decidedReason?: string | null; rejectedBy?: string; approvals: { by: string; at: string; reason: string }[] }
export interface ScimView { entitled: boolean; canEdit: boolean; enabled: boolean; bulkHold: number; baseUrl: string; me: string; tokens: ScimTokenView[]; held: ScimHeldView[]; linked: number; approvals: WsApproval[]; revealMinutes: number; days: number[] }
export const getScim = () => apiFetch<ScimView>("/ws/data/scim");
/** The token requests in the shape of the shared requests table; the server decides who may approve (never the requester). */
export const scimRequests = async (): Promise<ApprovalItem[]> => {
  const v = await getScim();
  return v.approvals.map((a) => ({ id: a.id, kind: a.kind, title: a.title, requestedBy: a.requestedBy, status: a.status, createdAt: a.createdAt, expiresAt: a.expiresAt, reason: a.decidedReason ?? null, rejectedBy: a.rejectedBy,
    votes: a.approvals.map((x) => ({ by: x.by, at: Date.parse(x.at), reason: x.reason })), mine: a.requestedById === v.me, block: a.requestedById === v.me ? "Another company admin approves your own request." : null }));
};
export const decideScimRequest = (id: string, decision: "approve" | "reject" | "withdraw", reason = "") => post<{ status: string }>(`/ws/four-eyes/${encodeURIComponent(id)}/${decision}`, { reason });
export const requestScimToken = (label: string, days: number, ips: string[]) => post<{ id: string; pending: boolean }>("/ws/scim-tokens", { label, days, ips });
export const revealScimToken = (id: string) => post<{ full?: string; label?: string; baseUrl?: string; expired?: boolean; message?: string }>(`/ws/scim-tokens/${encodeURIComponent(id)}/reveal`, {});
export const revokeScimToken = (id: string) => post<ScimTokenView>(`/ws/scim-tokens/${encodeURIComponent(id)}/revoke`, {});
export const decideScimHeld = (id: string, how: "apply" | "discard") => post<{ id: string; status: string; warning?: string }>(`/ws/scim-held/${encodeURIComponent(id)}/${how}`, {});
/* SSO phase S5: groups and their role mapping (server/scimGroups.ts) */
export interface ScimGroupView { id: string; displayName: string; members: number; role: string | null; duties: string[]; approvedBy: string | null; approvalId?: string; pendingRole?: string; pendingDuties?: string[] }
export interface ScimGroupsView { entitled: boolean; canEdit: boolean; tier: string; roles: { id: string; label: string; reviewed: boolean }[]; duties: { id: string; label: string; help: string; reviewed: boolean; recordedOnly?: boolean }[]; groups: ScimGroupView[] }
export const getScimGroups = () => apiFetch<ScimGroupsView>("/ws/data/scim-groups");
export const requestScimMapping = (groupId: string, role: string, duties: string[] = []) => post<{ pending: boolean }>(`/ws/scim-groups/${encodeURIComponent(groupId)}/mapping`, { role, duties });
/** EDGE-19: retention periods and legal holds of the session's company (company admins; lib/retention.ts). */
export interface RetentionView { id: string; label: string; months: number; floor: number; basis: string; hold: { by: string; at: number; reason: string } | null; pendingMonths: number | null; releaseRequested: boolean }
export const getRetention = () => apiFetch<RetentionView[]>("/team/retention");
export const setRetentionMonths = (id: string, months: number, reason: string) => post<{ pending: boolean }>(`/team/retention/${encodeURIComponent(id)}`, { months, reason });
export const retentionHold = (id: string, action: "hold" | "release", reason: string) => post<{ pending: boolean }>(`/team/retention/${encodeURIComponent(id)}/${action}`, { reason });
/** GAP-064: the company's trusted office networks, the requests a second admin has yet to approve, and the address the server sees this browser
 *  at (company admins; GET /team/trusted-networks). Requesting and removing one use requestTrustedNet and removeTrustedNet below. */
export interface TrustedNetView { id: string; net: string; label: string; requestedBy: string; approvedBy: string; at: number }
export interface TrustedNetsView { networks: TrustedNetView[]; pending: { approvalId: string; net: string; label: string; requestedBy: string; expiresAt: number }[]; yourAddress: string }
export const getTrustedNets = () => apiFetch<TrustedNetsView>("/team/trusted-networks");
/** A trusted office network is never blocked for failed sign-ins (accounts still lock and MFA still applies). Adding one weakens a control, so a
 *  second company admin approves it; removing one is immediate. */
export function requestTrustedNet(netIn: string, labelIn: string) {
  return viaApi<TrustedNet>(() => {
    assertRole("add a trusted office network", "admin");
    const net = String(netIn ?? "").trim(); const label = clampText(labelIn, TRUSTED_LABEL_MAX);
    const why = trustedNetBlock(net, label, trustedNets().filter((n) => n.status !== "Removed").map((n) => n.net)); if (why) throw new SodError(why);
    const me = getActor().name;
    const n: TrustedNet = { id: "TN-" + secureHex(3).toUpperCase(), net, label, requestedBy: me, status: "Pending" };
    const ap = requestTeamApproval({ kind: "team-network", title: `Trust office network ${net} (${label})`, subject: net, needs: 1, approverRoles: ["admin"], ttlHours: 72, domain: "ws", payload: { id: n.id, net, label } });
    n.approvalId = ap.id; trustedNets().push(n); saveTrustedNets();
    wsLog("team.network.requested", `${net} (${label})`, "Access");
    return n;
  }, () => post<TrustedNet>("/team/trusted-networks", { net: netIn, label: labelIn }));
}
export function removeTrustedNet(id: string) {
  return viaApi<TrustedNet>(() => {
    assertRole("remove a trusted office network", "admin");
    const n = trustedNets().find((x) => x.id === id && x.status !== "Removed"); if (!n) throw new SodError("Network not found.");
    n.status = "Removed"; saveTrustedNets();
    wsLog("team.network.removed", `${n.net} (${n.label})`, "Access");
    return n;
  }, () => apiFetch<TrustedNet>(`/team/trusted-networks/${encodeURIComponent(id)}`, { method: "DELETE" }));
}
registerKind("team-network", {
  describe: (a) => `Trust ${a.payload.net} (${a.payload.label})`,
  apply: (a) => {
    const n = trustedNets().find((x) => x.id === a.payload.id); if (!n || n.status !== "Pending") return;
    n.status = "Active"; n.approvedBy = a.approvals.map((x) => x.by).join(", "); saveTrustedNets();
    wsLog("team.network.trusted", `${n.net} (${n.label}); requested by ${a.requestedBy}, approved by ${n.approvedBy}`, "Access");
  },
  closed: (a) => {
    const n = trustedNets().find((x) => x.id === a.payload.id); if (n && n.status === "Pending") { n.status = "Removed"; saveTrustedNets(); }
    wsLog("team.network." + a.status.toLowerCase(), `${a.payload.net}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, "Access", endedBy(a));
  },
});

/* Role changes, invitations and the four-eyes requests behind them (production, slice 2c). The server decides every rule (lib/rules.ts) and
   scopes everything to the session's company; these calls only carry the admin's choice. */
/** Member-level roles (Member, Risk Analyst, ...) change at once; admin and owner create a request a second admin approves (`pending: true`). */
/** Who holds the Company Owner role and the deputy, and the transfer waiting for approval (migration 0034). */
export interface OwnerInfo { owner: string | null; deputy: string | null; you: "owner" | "deputy" | null; pending: { id: string; to: string; toName: string; assisted: boolean; expiresAt: number } | null }
export const ownerInfo = () => apiFetch<OwnerInfo>("/team/owner");
/** The Company Owner appoints a deputy (another active admin), or clears it with null. */
export const setDeputy = (userId: string | null) => post<{ deputy: string | null }>("/team/deputy", { userId });
/** The Company Owner asks to hand the role to another active admin: a third admin approves, or platform staff when there is none (`assisted`). */
export const transferOwner = (userId: string, reason: string) => post<{ pending: true; id: string; assisted: boolean }>("/team/owner-transfer", { userId, reason });
/** Gap G4: sets or clears a member's manager (any company admin; applies at once, audited). */
export const setManager = (memberId: string, managerId: string | null) => post<{ manager: string | null }>(`/team/members/${encodeURIComponent(memberId)}/manager`, { managerId });
export const changeRole = (memberId: string, role: string) => post<{ pending: boolean; id?: string; assisted?: boolean; warning?: string }>(`/team/members/${encodeURIComponent(memberId)}/role`, { role });
export interface ApprovalItem { id: string; kind: string; title: string; requestedBy: string; status: "Pending" | "Approved" | "Rejected" | "Withdrawn" | "Expired"; createdAt: number; expiresAt: number; reason: string | null; /** Who rejected it; not known for an older one. */ rejectedBy?: string; /** Why the requester asked. */ asked?: string; votes: { by: string; at: number; reason: string }[]; mine: boolean; /** Why you cannot decide it (null: you may). */ block: string | null;
  /** Selvara platform staff decide it: the company had no second admin who could (migration 0034). */ assisted?: boolean; /** BP-010: a request to close a company: its active legal holds, which refuse the approval. */ holds?: string[]; /** A company's tier and locks: what the request changes. */ governance?: GovernanceDiff; /** An MFA reset: what the approver reads first. */ review?: ResetReview }
export const listApprovals = () => apiFetch<ApprovalItem[]>("/team/approvals");
export const decideRequest = (id: string, decision: "approve" | "reject" | "withdraw", reason = "") => post<{ status: string; warning?: string }>(`/team/approvals/${encodeURIComponent(id)}/${decision}`, { reason });
export interface InvitationItem { id: string; email: string; role: string; status: "Pending" | "Accepted" | "Revoked" | "Expired"; invitedBy: string; createdAt: number; expiresAt: number; linkAt?: number; approvalId?: string }
/** What the list calls it: an approved invitation without a link has not been sent (nothing reached the person). */
export const LINK_NOT_SENT = "Approved, link not sent";
export const invitationLabel = (i: Pick<InvitationItem, "status" | "approvalId" | "linkAt">): string => (i.status === "Pending" && i.approvalId && !i.linkAt ? LINK_NOT_SENT : i.status);
export const listInvitations = () => apiFetch<InvitationItem[]>("/team/invitations");
/** The link comes back once (only its hash is stored). Admin and owner invitations come back `pending` until a second admin approves them. */
/** The server emails the invitation link (`emailed`); the link never comes back to the browser. `mail` says why it was not sent. */
export interface InviteOut { emailed?: boolean; mail?: string; expiresAt?: number }
export const invite = (email: string, role: string) => post<{ pending: boolean; id: string; assisted?: boolean } & InviteOut>("/team/invitations", { email, role });
/** A new link for a pending invitation; the previous link stops working. */
export const inviteLink = (id: string) => post<InviteOut & { expiresAt: number }>(`/team/invitations/${encodeURIComponent(id)}/link`, {});
export const revokeInvite = (id: string) => post<void>(`/team/invitations/${encodeURIComponent(id)}/revoke`, {});

/* Governance settings (migration 0035; SOD_MATRIX section 24). The server decides every rule: who may change a setting, the plan's limit,
   Selvara's locks, and whether a change tightens (applies at once) or loosens (a second admin approves). */
export interface GovernanceSetting {
  key: string; area: string; label: string; help: string; kind: "enum" | "int";
  options?: { value: string; label: string }[]; min?: number; max?: number; unit?: string; stricter?: "lower" | "higher";
  value: string | number; default: string | number; limit: string | number; locked: string | null; version: number;
  setBy: string | null; setAt: number | null; reason: string | null; /** Kept but not in force now, and why ("Single sign-on required" only). */ paused?: string;
  pending: { id: string; to: string | number; requestedBy: string; expiresAt: number; assisted?: boolean } | null;
}
export interface GovernanceInfo { tier: "standard" | "regulated"; /** No other active Company Admin could approve a change. */ alone: boolean; canEdit: boolean; isOwner: boolean; delegates: string[]; settings: GovernanceSetting[] }
export const governance = () => apiFetch<GovernanceInfo>("/team/governance");
export const setGovernanceSetting = (key: string, value: string | number, reason: string) =>
  post<{ pending: boolean; id?: string; value?: string | number; assisted?: boolean }>(`/team/governance/${encodeURIComponent(key)}`, { value, reason });
export const setGovernanceDelegate = (userId: string, delegated: boolean) => post<{ delegates: string[] }>("/team/governance/delegates", { userId, delegated });

/* Duties (migration 0037; SOD_MATRIX section 25): the duties each member's role gives, the extras added, and what is not in force. The server
   decides every rule (lib/duties.ts): who may change them, the toxic combinations on the Regulated plan, and which additions a second admin approves. */
export interface DutyDef { id: string; label: string; help: string; extra: boolean; privileged: boolean }
export interface MemberDuties { id: string; name: string; role: string; me: boolean; preset: string[]; extra: string[]; effective: string[]; inactive: { duty: string; why: string }[];
  /** The duties that open or decide nothing for this member today (lib/dutyEffect.ts). */ recordedOnly?: string[];
  pending: { id: string; duty: string; requestedBy: string; expiresAt: number } | null }
export interface DutiesInfo { tier: "standard" | "regulated"; duties: DutyDef[]; toxic: { a: string; b: string; why: string }[]; members: MemberDuties[] }
export const duties = () => apiFetch<DutiesInfo>("/team/duties");
export const changeDuty = (memberId: string, duty: string, on: boolean, reason: string) =>
  post<{ pending: boolean; id?: string; /** What to do next: nobody holds the duty any more, or a request waits for the member. */ warning?: string }>(`/team/members/${encodeURIComponent(memberId)}/duties`, { duty, on, reason });
