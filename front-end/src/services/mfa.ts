/* MFA reset service (contract: docs/security/SOD_MATRIX.md sections 3 and 4). MFA reset is an account-takeover vector, so the rules live HERE, not only in the UI:
 * deny by default (requester support/super, elevated), three explicit identity checks, ticket reference, reason enum + text, a NAMED second approver
 * (not the requester, not the subject), four-eyes through the approvals engine, 24 h expiry with audited expiry, requester may only WITHDRAW,
 * and the effects (factors removed, sessions revoked, forced re-enrolment, recovery codes invalidated, notification) are applied only on final approval.
 * The real API MUST re-enforce all of it server-side with the actor taken from the authenticated session (never from the client), require step-up
 * authentication for requester and approver, verify identity out-of-band against contact data on file (never data supplied in the ticket), notify the
 * affected admin at ALL contact points and their other admins, rate-limit requests per admin/customer, and expire requests itself. */
import { API_ON } from "@/lib/rbac";
import { wsMeta } from "./ws";
import { MFA_REQUESTS, TENANT_ADMINS, CUSTOMERS } from "@/lib/platform";
import { adminLog } from "@/lib/adminAudit";
import { endedBy, settle, registerKind, TICKET_RE } from "@/lib/approvalFlow";
import { approvals, requestApproval } from "@/lib/approvals";
import type { Approval } from "@/lib/approvals";
import { RECOVERY, RECOVERY_ADMIN, RECOVERY_HAS_APP, RECOVERY_MEMBER, RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { billingBlock, BY_COMPANY_ADMIN, checksText, confirmationOf, HAS_SPONSOR, holdsPhone, keptConfirmation, NEEDS_CONTACT, NO_PHONE, SPONSOR_GONE, SPONSOR_SINCE, type Confirmation, type ConfirmationInput } from "@/lib/soleAdmin";
import { PLATFORM_STAFF } from "@/lib/assistedReset";
import { isAssisted } from "@/lib/rules";
import { wsLog } from "@/lib/audit";
import { assertElevated } from "@/lib/elevation";
import { nowStamp } from "@/lib/format";
import { modAllowed, ROLES } from "@/lib/rbac";
import { clampText } from "@/lib/security";
import { assertNotSelf, assertRole, getActor, hasRole, isSamePerson, SodError, SOD } from "@/lib/sod";
import { appStore, bumpData } from "@/lib/store";

export const MFA_REASONS = ["Lost authenticator device", "New device enrolment", "Suspected compromise, rotate", "Admin left and returned"];
export const MFA_CHECKS: { key: "callback" | "sponsor" | "idCheck"; label: string }[] = [
  { key: "callback", label: "Out-of-band call-back to a phone number already on file (not one supplied in the request) confirmed the person's identity." },
  { key: "sponsor", label: "The person's manager or sponsor confirmed the request." },
  { key: "idCheck", label: "A government/employee ID or a live video check was verified." },
];
export const MFA_EFFECTS = [
  "All active sessions are revoked immediately.",
  "All enrolled factors are removed: authenticators and passkeys.",
  "The person is notified at all contact points on file.",
  "Re-enrolment is forced at the next sign-in.",
  "Recovery codes are invalidated.",
];
export const PENDING = "Pending approval";
export const KIND_ADMIN = "mfa-reset-admin";
export const KIND_MEMBER = "mfa-reset-member";
/** The ticket of a request: production keeps it with what was asked. */
export const ticketText = (a: Approval) => `Ticket ${a.ticket || a.payload.ticket || "not recorded"}`;

/** Role gate (module access, deny by default). */
export const canMfa = (roleId: string) => modAllowed(roleId, "admin", "mfa");
export const custName = (id: string): string => (CUSTOMERS[id] ? CUSTOMERS[id].name : id);

export interface ResetFields {
  reason: string; reasonText: string; ticket: string; approver: string;
  checks: { callback: boolean; sponsor: boolean; idCheck: boolean };
  /** A company's only admin (lib/soleAdmin.ts): the contact on record who confirmed it, in place of the sponsor. */ confirmation?: ConfirmationInput;
}
export interface ResetClean { reason: string; reasonText: string; ticket: string; approver: string }
/** Shared by admin-level and member-level requests. `eligible` is null when Selvara decides, so no approver is named (lib/assistedReset.ts).
 *  Throws SodError with the first problem. */
export function validateResetFields(i: ResetFields, eligible: string[] | null, reasons: readonly string[] = MFA_REASONS): ResetClean {
  if (!i || !i.checks || i.checks.callback !== true || (i.checks.sponsor !== true && !i.confirmation) || i.checks.idCheck !== true) throw new SodError("Confirm all three identity checks before submitting.");
  if (!reasons.includes(i.reason)) throw new SodError("Choose a valid reason.");
  const reasonText = clampText(i.reasonText, 300);
  if (reasonText.length < 10) throw new SodError("Describe the reason in at least 10 characters.");
  const ticket = clampText(i.ticket, 20);
  if (!TICKET_RE.test(ticket)) throw new SodError("Enter a ticket reference like SEC-1234.");
  const approver = eligible ? eligible.find((n) => isSamePerson(n, i.approver)) : "";
  if (approver === undefined) throw new SodError("Choose a named approver from the eligible people.");
  return { reason: i.reason, reasonText, ticket, approver };
}
type TenantAdmin = { id: string; name: string; email: string; custId: string };
/** Whether the company has another Company Admin, who confirms the request (platform staff only; the server: admin8.ts). */
export const hasSponsor = (a: TenantAdmin) => TENANT_ADMINS.some((x) => x.custId === a.custId && x.id !== a.id && x.role === "Company Admin");
const billingOf = (a: TenantAdmin) => { const c = CUSTOMERS[a.custId]; return c ? { name: String(c.contact.name), email: String(c.contact.email), since: Date.UTC(2026, 0, 5), left: !!c.contact.left, reference: `Billing account ${c.id}` } : null; }; // the demonstration never changes a contact
/** The billing contact as the form offers it, or why they cannot confirm. */
export const billingContactFor = (a: TenantAdmin) => { const b = billingOf(a); return { billing: b ? { name: b.name } : null, why: billingBlock(b, a, Date.now()) }; };
/** The confirmation an admin-level request keeps: null when another Company Admin confirms it. Throws SodError. */
function confirmed(i: ResetFields, a: TenantAdmin, approver: string): Confirmation | null {
  const sponsor = hasSponsor(a); if (sponsor === !!i.confirmation) throw new SodError(sponsor ? HAS_SPONSOR : NEEDS_CONTACT);
  if (sponsor) return null; if (holdsPhone(i.reasonText)) throw new SodError(NO_PHONE);
  const c = confirmationOf(i.confirmation, { person: a, staff: [getActor().name, approver], ended: [], billing: billingOf(a), now: Date.now() }); if ("error" in c) throw new SodError(c.error); return c;
}
/** Why whoever confirmed the request, a colleague or a contact on record, no longer counts at the approval, or null (the seed row records no check). */
const contactStale = (p: Record<string, unknown>): string | null => {
  const c = keptConfirmation(p); const a = TENANT_ADMINS.find((x) => x.id === p.adminId); if (!a) return null;
  if (!c) return (p.checks as { sponsor?: boolean } | undefined)?.sponsor && !hasSponsor(a) ? SPONSOR_GONE : null;
  return hasSponsor(a) ? SPONSOR_SINCE : c.kind === "billing" ? billingBlock(billingOf(a), a, Date.now()) : null;
};
const asked = (c: Confirmation | null) => (c ? { checks: { callback: true, sponsor: false, idCheck: true }, confirmation: c } : { checks: { callback: true, sponsor: true, idCheck: true }, ...BY_COMPANY_ADMIN });
/** People holding one of the base roles, minus the requester and the subject. */
export function eligibleApprovers(bases: string[], ...exclude: unknown[]): string[] {
  const me = getActor().name; const out: string[] = [];
  if (API_ON && !bases.includes("super")) return wsMeta.get().members.filter((m) => bases.includes(m.role) && m.name !== me && !exclude.some((x) => isSamePerson(m.name, x))).map((m) => m.name);
  ROLES.forEach((r) => {
    if (!hasRole(r.id, ...bases)) return;
    if (isSamePerson(r.person, me) || exclude.some((x) => isSamePerson(r.person, x)) || out.some((o) => isSamePerson(o, r.person))) return;
    out.push(r.person);
  });
  return out;
}
export const eligibleAdminApprovers = (subject: string) => eligibleApprovers(["super"], subject);

/* ---------- demo seed: the one pending request in the seed data gets a real approval record (once) ---------- */
let seeded = false;
/** The approval record the demo seed gives a pending seed row. Pure: nothing is stored or logged (ensureSeed stores it). */
function seedApproval(r: (typeof MFA_REQUESTS)[number], now: number): Approval {
  const adm = TENANT_ADMINS.find((x) => x.name === r.subject && x.custId === r.custId);
  return {
    id: "AP-S" + r.id.replace(/\D/g, ""), kind: KIND_ADMIN, title: `Reset MFA for ${r.subject} (${custName(r.custId)})`, subject: r.subject,
    requestedBy: r.by, requestedByRole: "Platform Support", needs: 1, approverRoles: ["super"], forbid: [r.subject], approvals: [], status: "Pending",
    createdAt: now, expiresAt: now + SOD.MFA_RESET_REQUEST_TTL_H * 3600_000, ticket: "SUP-1042", domain: "admin",
    payload: { mrId: r.id, adminId: adm ? adm.id : "", custId: r.custId, reason: r.reason, reasonText: "Migrated from the pre-contract seed data", approver: "Dana Whitfield", prevMfa: "Enrolled" },
  };
}
/** Pending seed requests not yet in the approvals engine (until the MFA page or a new request stores them), as the records they will get.
 *  The bell reads these so the named approver hears about the seeded reset before opening MFA Resets. Pure: safe while rendering. */
export const unseededMfaApprovals = (now = Date.now()): Approval[] => (seeded ? [] : MFA_REQUESTS.filter((r) => r.status === PENDING && !r.approvalId).map((r) => seedApproval(r, now)));
function ensureSeed() {
  if (seeded) return; seeded = true;
  MFA_REQUESTS.filter((r) => r.status === PENDING && !r.approvalId).forEach((r) => {
    const a = seedApproval(r, Date.now());
    approvals.set((s) => ({ list: [a, ...s.list] }));
    r.approvalId = a.id; r.ticket = a.ticket; r.approver = "Dana Whitfield"; r.method = "Pre-contract seed (checks not recorded)"; r.expiresAt = a.expiresAt;
    adminLog("approval.mfa-reset-admin.requested", `${a.title} (${a.id}); demo seed with fresh 24 h expiry`, { tenant: r.custId, categories: ["Approval", "Authentication"], actor: r.by });
  });
}
/** Brings request rows and admin MFA state in line with the approvals engine (expiry, withdrawal, rejection, final approval). Safe to call often. */
export function syncMfa(): void { ensureSeed(); settle(); }

const stamp = () => nowStamp().slice(0, 10);
registerKind(KIND_ADMIN, {
  stale: (a) => contactStale(a.payload),
  withdrawUnelevated: true, // as production (admin8.ts mfaWithdraw): the requester, support included, withdraws without an elevation; nobody else can
  describe: ticketText,
  apply: (a) => {
    const row = MFA_REQUESTS.find((x) => x.id === a.payload.mrId); const adm = TENANT_ADMINS.find((x) => x.id === a.payload.adminId);
    if (row) { row.status = "Approved"; row.decidedBy = a.approvals.map((x) => x.by).join(", "); row.decidedAt = stamp(); }
    if (adm) { adm.mfa = "Not enrolled"; adm.sessionsRevoked = true; adm.mustReenrol = true; adm.recoveryCodesValid = false; }
    adminLog("mfa.reset.approved", `${a.subject}, ${custName(String(a.payload.custId))}`, {
      tenant: String(a.payload.custId), before: "Reset pending", after: `Reset approved by ${a.approvals.map((x) => x.by).join(", ")}; reason: ${a.payload.reason}; ticket ${a.ticket}; effects applied: sessions revoked, factors removed, user notified, re-enrolment forced, recovery codes invalidated`,
      categories: ["Authentication", "Identity"],
    });
  },
  closed: (a) => {
    const row = MFA_REQUESTS.find((x) => x.id === a.payload.mrId); const adm = TENANT_ADMINS.find((x) => x.id === a.payload.adminId);
    const by = a.status === "Expired" ? "System (expired)" : getActor().name;
    if (row) { row.status = a.status; row.decidedBy = by; row.decidedAt = stamp(); }
    if (adm && adm.mfa === "Reset pending") adm.mfa = String(a.payload.prevMfa || "Enrolled");
    adminLog("mfa.reset." + a.status.toLowerCase(), `${a.subject}, ${custName(String(a.payload.custId))}`, {
      tenant: String(a.payload.custId), before: "Reset pending", after: `Reset ${a.status.toLowerCase()}; ticket ${a.ticket}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, actor: endedBy(a), categories: ["Authentication", "Identity"],
    });
  },
});

export interface MfaResult { subject: string; custName: string }

/** Raise an admin-level reset. Throws SodError (show its message only). */
export function requestReset(input: ResetFields & { adminId: string }): Promise<MfaResult> {
  return Promise.resolve().then(() => {
    syncMfa();
    assertRole("request an admin MFA reset", "support", "super");
    // support has no elevation concept (it cannot make changes): its request only queues; deciding it needs an elevated super admin
    if (hasRole(getActor().roleId, "super")) assertElevated();
    if (!canMfa(appStore.get().role)) throw new SodError("Not permitted.");
    const a = TENANT_ADMINS.find((x) => x.id === input.adminId);
    if (!a) throw new SodError("Admin not found.");
    assertNotSelf("you cannot raise a reset for yourself", a.name);
    const clean = validateResetFields(input, eligibleAdminApprovers(a.name)); const contact = confirmed(input, a, clean.approver);
    if (a.mfa === "Reset pending" || MFA_REQUESTS.some((r) => r.status === PENDING && r.subject === a.name && r.custId === a.custId)) throw new SodError("A reset is already pending for this admin.");
    let n = 109 + MFA_REQUESTS.length; while (MFA_REQUESTS.some((r) => r.id === "MR-" + n)) n++;
    const mrId = "MR-" + n; const cn = custName(a.custId); const before = "MFA " + a.mfa;
    const ap = requestApproval({
      kind: KIND_ADMIN, title: `Reset MFA for ${a.name} (${cn})`, subject: a.name, needs: 1, approverRoles: ["super"], forbid: [a.name], ttlHours: SOD.MFA_RESET_REQUEST_TTL_H,
      ticket: clean.ticket, domain: "admin",
      payload: { mrId, adminId: a.id, custId: a.custId, reason: clean.reason, reasonText: clean.reasonText, approver: clean.approver, prevMfa: a.mfa, ...asked(contact) },
    });
    a.mfa = "Reset pending";
    MFA_REQUESTS.push({
      id: mrId, subject: a.name, custId: a.custId, kind: "Admin", reason: clean.reason, reasonText: clean.reasonText, method: contact ? "Call-back, contact on record, ID/video (all confirmed)" : "Call-back, sponsor, ID/video (all confirmed)",
      by: getActor().name, at: nowStamp(), status: PENDING, approvalId: ap.id, ticket: clean.ticket, approver: clean.approver, expiresAt: ap.expiresAt,
    });
    adminLog("mfa.reset.requested", `${a.name}, ${cn}`, { tenant: a.custId, before, after: `MFA Reset pending; reason: ${clean.reason}; ticket ${clean.ticket}; named approver ${clean.approver}; ${checksText(contact)} confirmed; expires ${SOD.MFA_RESET_REQUEST_TTL_H} h`, categories: ["Authentication", "Identity"] });
    bumpData();
    return { subject: a.name as string, custName: cn };
  });
}

/* ---------- password recovery (lib/passwordRecovery.ts; server: ws/people.ts, admin8.ts) ----------
   For someone who forgot their password before adding an authenticator. The demonstration sends no email: the approval records that a link would
   go to the person's own address, and until when. */
/** Until when the link of an approved recovery can still be used, or null: until then its requester may withdraw it. */
export function linkUntil(a: Approval): number | null {
  const at = (a as Approval & { linkUntil?: number }).linkUntil ?? a.payload.linkUntil; return a.status === "Approved" && typeof at === "number" && at > Date.now() ? at : null;
}
/** Demonstration: who the company's log names for a member's request that Selvara decided, and the platform's own entry with the reason. */
export const staffOr = (a: Approval, names: string): string => (isAssisted(a.approverRoles) ? PLATFORM_STAFF : names);
export const actorOf = (a: Approval): string | undefined => (isAssisted(a.approverRoles) && ["Approved", "Rejected"].includes(a.status) ? PLATFORM_STAFF : endedBy(a));
export function logAssisted(a: Approval): void {
  if (!isAssisted(a.approverRoles) || !["Approved", "Rejected"].includes(a.status)) return;
  adminLog(`platform.assist.${a.status.toLowerCase()}`, `${a.title} (${a.id})`, { after: `reason: ${a.approvals.at(-1)?.reason ?? a.decidedReason ?? ""}`, categories: ["Approval", "Authentication"] });
}
const isRecovery = (a: Approval) => a.kind === RECOVERY_MEMBER || a.kind === RECOVERY_ADMIN;
/** Demonstration: a newer request, or leaving the company, ends the person's unused link. */
export const endRecoveryLinks = (kind: string, subject: string) => { for (const a of approvals.get().list) if (a.kind === kind && isSamePerson(a.subject, subject)) delete a.payload.linkUntil; };
export const linkSent = (a: Approval) => { a.payload.linkUntil = Date.now() + RECOVERY.LINK_MS; };
const recoveryLog = (a: Approval, what: string, detail: string) => (a.kind === RECOVERY_MEMBER ? wsLog(`person.password.recovery${what === "approved" ? "" : `.${what}`}`, `${a.subject}; ${detail}`, "Access", actorOf(a))
  : adminLog(`password.recovery.${what}`, `${a.subject}, ${custName(String(a.payload.custId))}`, { tenant: String(a.payload.custId), after: detail, actor: endedBy(a), categories: ["Authentication", "Identity"] }));
/** Demonstration: the requester withdraws an approved recovery while its link is unused. */
export function withdrawRecoveryLink(id: string): void {
  const a = approvals.get().list.find((x) => x.id === id); if (!a || !isRecovery(a) || !linkUntil(a)) throw new SodError("There is no unused link to withdraw.");
  if (!isSamePerson(a.requestedBy, getActor().name)) throw new SodError("Only the requester can withdraw a request.");
  delete a.payload.linkUntil; a.status = "Withdrawn"; approvals.set((s) => ({ list: [...s.list] })); recoveryLog(a, "withdrawn", `the unused link was ended; ticket ${a.ticket}`); bumpData();
}
/** Why an approval can no longer restore the person, by kind; services/people.ts adds the one for a company's members. */
export const recoveryStale: Record<string, (a: Approval) => string | null> = {
  [RECOVERY_ADMIN]: (a) => { const x = TENANT_ADMINS.find((y) => y.id === a.payload.adminId); return !x ? "This person is not an active member of the company." : x.mfa !== "Not enrolled" ? RECOVERY_HAS_APP : contactStale(a.payload); },
};
/** Why it can be neither approved nor rejected now (services/people.ts). */
export const recoveryBlock: Record<string, (a: Approval) => string | null> = {};
for (const kind of [RECOVERY_MEMBER, RECOVERY_ADMIN]) registerKind(kind, {
  withdrawUnelevated: true,
  stale: (a) => recoveryStale[kind]?.(a) ?? null,
  describe: ticketText,
  block: (a) => recoveryBlock[kind]?.(a) ?? null,
  apply: (a) => { linkSent(a); logAssisted(a); recoveryLog(a, "approved", `approved by ${staffOr(a, a.approvals.map((x) => x.by).join(", "))}; reason: ${a.payload.reason}; ticket ${a.ticket}; a single-use link goes to the person's own email address`); },
  closed: (a) => { logAssisted(a); recoveryLog(a, a.status.toLowerCase(), `ticket ${a.ticket}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`); },
});
/** Platform staff ask to restore a company's admin (the server also takes members of more than one company). Throws SodError. */
export function requestAdminRecovery(input: ResetFields & { adminId: string }): Promise<MfaResult> {
  return Promise.resolve().then(() => {
    syncMfa();
    assertRole("request a password recovery", "support", "super");
    if (hasRole(getActor().roleId, "super")) assertElevated();
    if (!canMfa(appStore.get().role)) throw new SodError("Not permitted.");
    const a = TENANT_ADMINS.find((x) => x.id === input.adminId); if (!a) throw new SodError("Admin not found.");
    assertNotSelf("you cannot ask to restore your own sign-in", a.name);
    if (a.mfa !== "Not enrolled") throw new SodError(RECOVERY_HAS_APP);
    const clean = validateResetFields(input, eligibleAdminApprovers(a.name), RECOVERY_REASONS); const contact = confirmed(input, a, clean.approver);
    if (approvals.get().list.some((x) => x.kind === RECOVERY_ADMIN && x.status === "Pending" && isSamePerson(x.subject, a.name))) throw new SodError("A password recovery is already pending for this person.");
    endRecoveryLinks(RECOVERY_ADMIN, a.name); const cn = custName(a.custId);
    requestApproval({ kind: RECOVERY_ADMIN, title: `Password recovery for ${a.name} (${cn})`, subject: a.name, needs: 1, approverRoles: ["super"], forbid: [a.name], ttlHours: SOD.MFA_RESET_REQUEST_TTL_H, ticket: clean.ticket, domain: "admin",
      payload: { adminId: a.id, custId: a.custId, reason: clean.reason, reasonText: clean.reasonText, approver: clean.approver, ...asked(contact) } });
    adminLog("password.recovery.requested", `${a.name}, ${cn}`, { tenant: a.custId, after: `reason: ${clean.reason}; ticket ${clean.ticket}; named approver ${clean.approver}; ${checksText(contact)} confirmed; expires ${SOD.MFA_RESET_REQUEST_TTL_H} h`, categories: ["Authentication", "Identity"] });
    bumpData(); return { subject: a.name as string, custName: cn };
  });
}
