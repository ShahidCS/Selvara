/* People & Devices API stubs. In mock mode each function performs the in-memory DATA mutation the prototype did and returns
 * what the caller needs for wsLog / toast; the caller then does wsLog / toast / bumpData.
 * The real API MUST enforce authorization, step-up / four-eyes for MFA reset and offboarding, and write the audit entry itself. */
import { DATA } from "@/lib/data";
import { registerKind, settle } from "@/lib/approvalFlow";
import { approvals, requestApproval, type Approval } from "@/lib/approvals";
import { wsLog } from "@/lib/audit";
import { modAllowed, ROLES } from "@/lib/rbac";
import { ACCESS_REQUESTS } from "@/lib/requests";
import { riskCancelPending, riskLog, riskResetReview } from "@/lib/risk";
import { iAm, roleReason } from "@/lib/grcSod";
import { notifyDemo } from "@/lib/demoNotices";
import { tellDemo, tellApproverLeft } from "@/lib/demoTell";
import { controlsInheritedText } from "@/lib/rulesWs";
import { isAssisted, noSecondApprover, PLATFORM_APPROVER, ROLE_LABEL } from "@/lib/rules";
import { clampText } from "@/lib/security";
import { assertNotSelf, assertRole, hasRole, isSamePerson, SodError, SOD } from "@/lib/sod";
import { appStore, bumpData } from "@/lib/store";
import { ADMIN_ROLE, adminCount, demoDesignation, demoSuspended, holdsPrivilegedAccess, isPrivilegedRoleName, memberRole } from "@/lib/teamRoles";
import { apiFetch, viaApi } from "./http";
import { endDelegationsOf } from "./delegation";
import { reassignRequestsOf, requestsWith } from "./evidenceRequests";
import { canSponsor, CONTRACTOR_EMAIL_TAKEN, contractorBlock, SPONSOR_MSG, type ContractorDetails } from "@/lib/contractors";
import { API_ON } from "@/lib/rbac";
import { actorOf, eligibleApprovers, endRecoveryLinks, KIND_MEMBER, logAssisted, recoveryBlock, recoveryStale, staffOr, ticketText, validateResetFields } from "./mfa";
import { PLATFORM_STAFF, RESET_ASSISTED_BLOCK, RESET_LEFT, RESET_NOW_YOURS, RESET_PRIVILEGED_NOW, RESET_REPLACED, resetAskerGone, resetPath } from "@/lib/assistedReset";
import { RECOVERY_HAS_APP, RECOVERY_MEMBER, RECOVERY_REASONS } from "@/lib/passwordRecovery";
import { wsMeta, wsPost } from "./ws";
import { mayReceive, RECEIVER_RULE, type OffboardLeft } from "@/lib/offboard";
import type { ResetFields } from "./mfa";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Production: the server decides and records it (under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);

/** UI gate only. The prototype had no per-action gate beyond module access (people: super, admin, owner); deny by default otherwise. */
export const canManagePeople = (roleId: string) => modAllowed(roleId, "ws", "people");
/** GAP-039: only a Company Admin requests a member MFA reset (the server refuses an Owner, who also opens People); the screens disable
 *  Reset MFA with this reason. */
export const whyCannotRequestMfaReset = (): string | null => roleReason("request a member MFA reset", "admin");

export const findPerson = (id: string): any | undefined => DATA.people.find((x) => x.id === id);

/** Prototype: pplInit. Fills posture / accounts / employment lazily (idempotent). */
export function initPerson(p: any) {
  const comp = p.device === "Compliant";
  if (!p.posture) p.posture = { antivirus: comp ? "On" : "Missing", encryption: comp ? "On" : "Off", screenLock: comp ? "On" : "Off", passwordMgr: comp ? "In use" : "Not detected", os: comp ? "macOS 15.1" : "Windows 10 (EOL soon)" };
  if (!p.accounts) p.accounts = DATA.access.filter((a) => a.user === p.name || a.user.split(" ").slice(-1)[0] === p.name.split(" ").slice(-1)[0]).map((a) => ({ system: a.system, level: a.level }));
  if (!p.employment) p.employment = p.contractor ? "Contractor" : "Employee";
  return p;
}

/** Pending four-eyes requests for People (shown by PendingApprovals). */
export const KINDS = [KIND_MEMBER, RECOVERY_MEMBER, "offboard"];
export const eligibleMemberApprovers = (subject: string) => eligibleApprovers(["admin", "owner"], subject).filter((x) => API_ON || !demoSuspended(x));
export const isPrivilegedPerson = (p: any): boolean => holdsPrivilegedAccess(p.name) || isPrivilegedRoleName(memberRole(p));
const pendingFor = (kind: string, subject: string) => approvals.get().list.some((a) => a.status === "Pending" && a.kind === kind && isSamePerson(a.subject, subject));
/** Nobody else in the company could approve a reset of this ordinary member, so Selvara decides it (lib/assistedReset.ts; the server decides). */
export const resetAssisted = (p: any): boolean => resetPath(isPrivilegedPerson(p) ? 2 : 1, eligibleMemberApprovers(p.name).length) === "platform";
/** Demonstration: whether somebody of the company could approve it now, besides who asked and the person. */
const companyCould = (a: Approval) => ROLES.some((r) => r.tenant && hasRole(r.id, "admin", "owner") && ![a.requestedBy, a.subject].some((x) => isSamePerson(r.person, x)) && !demoSuspended(r.person));
/** What the company reads on a request that Selvara decides: who does, or that it can decide it itself now (production: the server's text). */
export const assistedText = (a: Approval): string | null => (!isAssisted(a.approverRoles) || a.status !== "Pending" ? null
  : API_ON ? (a as Approval & { block?: string | null }).block ?? RESET_ASSISTED_BLOCK : companyCould(a) ? RESET_NOW_YOURS : RESET_ASSISTED_BLOCK);
const assistedBlock = (a: Approval) => (isAssisted(a.approverRoles) && companyCould(a) ? "The company has somebody else who can approve this now, so Selvara does not decide it." : null);
/** Why Selvara can no longer approve it, or null: the server's checks at the decision (server/assistedReset.ts). */
function assistedStale(a: Approval): string | null {
  if (!isAssisted(a.approverRoles)) return null;
  const p = findPerson(String(a.payload.personId)); if (!p || p.suspended) return RESET_LEFT;
  const asker = DATA.people.find((x: any) => isSamePerson(x.name, a.requestedBy)); if (asker && (asker.suspended || memberRole(asker) !== ADMIN_ROLE)) return resetAskerGone(a.requestedBy);
  return isPrivilegedPerson(p) ? RESET_PRIVILEGED_NOW : null;
}
/** Who decides a reset or recovery of `p` (the server's ws/people.ts whoDecides), with its approvers. One that waits for Selvara is withdrawn once
 *  somebody else than whoever asked for it could approve it, by `filed`, when the fields are checked. */
function whoDecides(kind: string, p: any, what: "reset" | "request", pending: string) {
  const eligible = eligibleMemberApprovers(p.name); const needs: 1 | 2 = isPrivilegedPerson(p) ? 2 : 1; const path = resetPath(needs, eligible.length);
  const open = approvals.get().list.find((a) => a.status === "Pending" && a.kind === kind && isSamePerson(a.subject, p.name));
  if (open && !(isAssisted(open.approverRoles) && companyCould(open))) throw new SodError(pending);
  if (path === "refused") throw new SodError(`This ${what} needs ${needs} eligible approver(s) (not you, not ${p.name}); only ${eligible.length} available.`);
  const assisted = path === "platform";
  const filed = () => { if (!open) return; open.status = "Withdrawn"; open.decidedReason = RESET_REPLACED; approvals.set((s) => ({ list: [...s.list] })); settle(); };
  return { needs, eligible: assisted ? null : eligible, filed, assisted, ask: { needs, approverRoles: assisted ? [PLATFORM_APPROVER, "super"] : ["admin", "owner"], domain: assisted ? "admin" as const : "ws" as const },
    says: (named: string) => (assisted ? `${PLATFORM_STAFF} decide it (platform-assisted)` : `named approver ${named}; ${needs} approval(s) needed`) };
}

/** MFA reset for a member (SOD_MATRIX 3 and 4). Raises an approval; the reset itself happens only on final approval (see handler below). */
export function requestMemberMfaReset(input: ResetFields & { personId: string }) {
  if (API_ON) return post<{ id: string; needs: number; assisted?: boolean }>(`/people/${encodeURIComponent(input.personId)}/mfa-reset`, { checks: [input.checks?.callback, input.checks?.sponsor, input.checks?.idCheck], reason: input.reason, reasonText: input.reasonText, ticket: input.ticket, approver: input.approver })
    .then((r) => ({ name: findPerson(input.personId)?.name ?? "", needs: r.needs, id: r.id, assisted: r.assisted }) as never);
  return Promise.resolve().then(() => {
    settle();
    assertRole("request a member MFA reset", "admin");
    if (!canManagePeople(appStore.get().role)) throw new SodError("Not permitted.");
    const p = findPerson(input.personId); if (!p) throw new SodError("Person not found.");
    assertNotSelf("self-service MFA reset is not allowed through this flow", p.name);
    if (!p.mfa) throw new SodError("This person has no MFA enrolled.");
    const x = whoDecides(KIND_MEMBER, p, "reset", "A reset is already pending for this person.");
    const clean = validateResetFields(input, x.eligible); x.filed();
    const ap = requestApproval({
      kind: KIND_MEMBER, title: `Reset MFA for ${p.name}`, subject: p.name, ...x.ask, forbid: [p.name], ttlHours: SOD.MFA_RESET_REQUEST_TTL_H, ticket: clean.ticket,
      payload: { personId: p.id, reason: clean.reason, reasonText: clean.reasonText, approver: clean.approver, checks: { callback: true, sponsor: true, idCheck: true } },
    });
    wsLog("person.mfa.reset.requested", `${p.name}; reason: ${clean.reason}; ticket ${clean.ticket}; ${x.says(clean.approver)}; identity checks confirmed; request ${ap.id}`, "Access");
    return { name: p.name as string, id: ap.id, assisted: x.assisted };
  });
}
/** Why a person cannot be restored with a password recovery now, or null (the server's rule, ws/people.ts passwordRecovery). */
export const recoveryWhy = (p: any): string | null => roleReason("request a password recovery", "admin") || recoveryPersonWhy(p);
/** The part about the person, checked again when the request is approved. */
function recoveryPersonWhy(p: any): string | null {
  return !p ? "This person is not an active member of the company." : (p.contractor ? "Contractors do not sign in to Selvara." : p.suspended ? "This member is suspended. Resume them first." : p.mfa ? RECOVERY_HAS_APP : null);
}
/** Asks to restore a member who forgot their password before adding an authenticator. The link goes out only on the final approval. */
export function requestPasswordRecovery(input: ResetFields & { personId: string }) {
  if (API_ON) return post<{ id: string; needs: number; assisted?: boolean }>(`/people/${encodeURIComponent(input.personId)}/password-recovery`, { checks: [input.checks?.callback, input.checks?.sponsor, input.checks?.idCheck], reason: input.reason, reasonText: input.reasonText, ticket: input.ticket, approver: input.approver })
    .then((r) => ({ name: String(findPerson(input.personId)?.name ?? ""), id: r.id, assisted: r.assisted }));
  return Promise.resolve().then(() => {
    settle();
    assertRole("request a password recovery", "admin");
    if (!canManagePeople(appStore.get().role)) throw new SodError("Not permitted.");
    const p = findPerson(input.personId); if (!p) throw new SodError("Person not found.");
    assertNotSelf("you cannot ask to restore your own sign-in", p.name);
    const why = recoveryWhy(p); if (why) throw new SodError(why);
    const x = whoDecides(RECOVERY_MEMBER, p, "request", "A password recovery is already pending for this person.");
    const clean = validateResetFields(input, x.eligible, RECOVERY_REASONS); x.filed(); endRecoveryLinks(RECOVERY_MEMBER, p.name);
    const ap = requestApproval({ kind: RECOVERY_MEMBER, title: `Password recovery for ${p.name}`, subject: p.name, ...x.ask, forbid: [p.name], ttlHours: SOD.MFA_RESET_REQUEST_TTL_H, ticket: clean.ticket,
      payload: { personId: p.id, reason: clean.reason, reasonText: clean.reasonText, approver: clean.approver, checks: { callback: true, sponsor: true, idCheck: true } } });
    wsLog("person.password.recovery.requested", `${p.name}; reason: ${clean.reason}; ticket ${clean.ticket}; ${x.says(clean.approver)}; identity checks confirmed; request ${ap.id}`, "Access");
    return { name: p.name as string, id: ap.id, assisted: x.assisted };
  });
}
recoveryBlock[RECOVERY_MEMBER] = assistedBlock;
recoveryStale[RECOVERY_MEMBER] = (a) => assistedStale(a) ?? recoveryPersonWhy(findPerson(String(a.payload.personId)));
registerKind(KIND_MEMBER, {
  withdrawUnelevated: true, block: assistedBlock, stale: assistedStale,
  describe: ticketText,
  apply: (a) => {
    logAssisted(a); const u = findPerson(String(a.payload.personId)); if (!u) return;
    u.mfa = false; u.sessionsRevoked = true; u.mustReenrol = true; u.recoveryCodesValid = false;
    wsLog("person.mfa.reset", `${u.name}; approved by ${staffOr(a, a.approvals.map((x) => x.by).join(", "))}; reason: ${a.payload.reason}; ticket ${a.ticket}; effects applied: sessions revoked, factors removed, user notified, re-enrolment forced, recovery codes invalidated`, "Access", actorOf(a));
  },
  closed: (a) => { logAssisted(a); wsLog("person.mfa.reset." + a.status.toLowerCase(), `${a.subject}; ticket ${a.ticket}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, "Access", actorOf(a)); },
});

/** Revokes every access grant of a person and closes their open access requests. Returns the number of grants removed. */
function revokeAllAccess(p: any, why: string): number {
  let n = 0;
  for (let i = DATA.access.length - 1; i >= 0; i--) {
    const g = DATA.access[i];
    if (!isSamePerson(g.user, p.name)) continue;
    g.status = "Revoked"; DATA.access.splice(i, 1); n++;
    wsLog("access.revoked", `${g.user} → ${g.system} (${g.level}); ${why}`, "Access");
  }
  ACCESS_REQUESTS.forEach((r) => { if (r.status === "Pending" && isSamePerson(r.user, p.name)) { r.status = "Denied"; r.decisionReason = why; wsLog("access.request.denied", `${r.user} → ${r.system}; ${why}`, "Access"); } });
  p.accounts = [];
  return n;
}
/** The owner is part of what an acceptance is decided on, so one that waits for a decision is cancelled when the risk moves, and the person who
 *  recorded it and the new owner are told (server/ws/risk.ts riskOwnerChanged). */
function cancelWaiting(r: any, leaver: string, to: string) {
  const by = String(r.pendingAcceptance?.recordedBy ?? ""); const why = `the owner changed (${leaver} offboarded)`; if (!riskCancelPending(r, why)) return;
  tellDemo([by, to].filter((x) => !isSamePerson(x, leaver)), "risk", `/ws/risk/${r.id}`, `The acceptance of risk ${r.id} ${String(r.title).slice(0, 80)} that was waiting for a decision was cancelled: ${why}.`);
}
/** GAP-037: what the leaver owns moves to the successor in the same step (the same scope as server/ws/people.ts): controls, policies, risks
 *  (not a closed one, which is final), open risk treatment actions, open issues and AI systems that are not archived. An approved risk goes
 *  back to Draft for its new owner (GAP-030). */
function transferOwnership(p: any, to: string): string {
  const work = transferWork(p.name, to);
  const mine = (owner: unknown) => isSamePerson(owner, p.name);
  let controls = 0, policies = 0, risks = 0, actions = 0, issues = 0, ai = 0, reset = 0;
  for (const c of [...DATA.controls, ...DATA.archivedControls]) if (mine(c.owner)) { c.owner = to; controls++; }
  if (controls && !iAm(to)) notifyDemo(to, controlsInheritedText(p.name, controls), "/ws/controls"); // BP-014
  for (const x of DATA.policies) if (mine(x.owner)) { x.owner = to; policies++; }
  for (const r of DATA.risks) {
    if (r.status === "Closed") continue;
    if (mine(r.owner)) { const from = r.owner; r.owner = to; riskLog(r, `Owner changed: ${from} → ${to} (${p.name} offboarded)`); cancelWaiting(r, p.name, to); if (riskResetReview(r, "owner")) reset++; risks++; }
    for (const a of r.actions || []) if (mine(a.owner) && !a.done && !a.cancelled) { a.owner = to; actions++; }
  }
  for (const x of DATA.issues) if (mine(x.owner) && x.status !== "Closed") { x.owner = to; issues++; }
  for (const x of DATA.ai) if (mine(x.owner) && x.status !== "Archived") { x.owner = to; ai++; }
  return `${controls} control(s) and ${policies} polic${policies === 1 ? "y" : "ies"} transferred; ${risks} risk(s), ${actions} risk treatment action(s), ${issues} issue(s) and ${ai} AI system(s) transferred${reset ? ` (${reset} approved risk(s) back to Draft for the new owner)` : ""}${work ? `; ${work}` : ""}`;
}
/* BP-019: the open work the server moves too (server/ws/offboardWork.ts). The demonstration keeps no RoPA register of its own. */
const openPbc = (name: string): any[] => DATA.audits.filter((a: any) => a.stage !== "Complete").flatMap((a: any) => (a.pbc ?? []).filter((x: any) => isSamePerson(x.owner, name) && x.status !== "Received"));
const waitingReviews = (name: string): any[] => DATA.evidence.filter((e: any) => isSamePerson(e.reviewer?.name, name) && e.review?.status === "Pending review");
const sponsoredBy = (name: string): any[] => DATA.people.filter((x: any) => x.contractor && isSamePerson(x.details?.sponsor, name));
function transferWork(from: string, to: string): string {
  const asked = reassignRequestsOf(from, to); const items = openPbc(from); for (const x of items) x.owner = to;
  let reviews = 0, unnamed = 0;
  for (const e of waitingReviews(from)) {
    if ([e.by, ...(e.history ?? []).map((h: any) => h.by), ...(e.attachments ?? []).map((a: any) => a.by)].some((c) => isSamePerson(c, to))) { delete e.reviewer; unnamed++; }
    else { e.reviewer = { ...e.reviewer, name: to }; reviews++; }
  }
  const mine = sponsoredBy(from); for (const c of mine) c.details = { ...c.details, sponsor: to, sponsorId: findByName(to)?.id };
  return [[asked, "evidence request(s) reassigned"], [items.length, "audit request item(s) transferred"], [reviews, "evidence review(s) transferred"], [unnamed, "evidence review(s) without a named reviewer now"], [mine.length, "contractor(s) with a new sponsor"]]
    .filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(", ");
}
const findByName = (name: string): any | undefined => DATA.people.find((x) => isSamePerson(x.name, name));
/** BP-019: what the person holds, by kind, shown before the offboarding is confirmed. */
export function offboardPreview(id: string): Promise<OffboardLeft> {
  return viaApi<OffboardLeft>(() => {
    const p = findPerson(id); if (!p) throw new SodError("Person not found.");
    const mine = (o: unknown) => isSamePerson(o, p.name); const n = (list: any[], f: (x: any) => boolean) => list.filter(f).length;
    const open = DATA.risks.filter((r: any) => r.status !== "Closed");
    return { requests: n(ACCESS_REQUESTS, (r) => r.status === "Pending" && mine(r.user)), grants: n(DATA.access, (g) => mine(g.user)), controls: n(DATA.controls, (c) => mine(c.owner)), policies: n(DATA.policies, (x) => mine(x.owner)),
      risks: n(open, (r) => mine(r.owner)), riskActions: n(open, (r) => (r.actions || []).some((a: any) => mine(a.owner) && !a.done && !a.cancelled)), issues: n(DATA.issues, (x) => mine(x.owner) && x.status !== "Closed"), ai: n(DATA.ai, (x) => mine(x.owner) && x.status !== "Archived"),
      ropa: 0, evidenceRequests: requestsWith(p.name).length, auditItems: openPbc(p.name).length, reviews: waitingReviews(p.name).length, contractors: sponsoredBy(p.name).length };
  }, () => apiFetch<OffboardLeft>(`/ws/people/${encodeURIComponent(id)}/offboard`));
}
function executeOffboard(p: any, transferTo: string, approvedBy: string): { name: string; revoked: number } {
  const revoked = revokeAllAccess(p, "offboarding");
  const moved = transferOwnership(p, transferTo);
  endDelegationsOf(p.name, "offboarded"); DATA.people = DATA.people.filter((x) => x.id !== p.id); endRecoveryLinks(RECOVERY_MEMBER, p.name); tellApproverLeft(p.name as string);
  wsLog("person.offboarded", `${p.name}, items → ${transferTo}; ${revoked} access grant(s) revoked; ${moved}${approvedBy ? "; approved by " + approvedBy : ""}`, "Access");
  bumpData();
  return { name: p.name as string, revoked };
}
registerKind("offboard", {
  describe: (a) => `Offboard, transfer to ${a.payload.transferTo}`,
  apply: (a) => {
    const p = findPerson(String(a.payload.personId)); if (!p) return;
    if (memberRole(p) === ADMIN_ROLE && adminCount() <= 1) { wsLog("person.offboard.blocked", `${p.name}; last remaining admin`, "Access"); return; }
    executeOffboard(p, String(a.payload.transferTo), a.approvals.map((x) => x.by).join(", "));
  },
  closed: (a) => { wsLog("person.offboard." + a.status.toLowerCase(), `${a.subject}${a.decidedReason ? "; reason: " + a.decidedReason : ""}`, "Access", actorOf(a)); },
});

/** Who the offboarding may hand the person's work to, as the server decides it: active admins and owners other than the person leaving. */
export function offboardReceivers(id: string): { id: string; name: string }[] {
  if (API_ON) return mayReceive(wsMeta.get().members, id);
  return mayReceive(DATA.people.filter((x) => !x.contractor && !x.suspended).map((x) => ({ id: String(x.id), name: String(x.name), role: ({ [ADMIN_ROLE]: "admin", [ROLE_LABEL.owner]: "owner" } as Record<string, string>)[memberRole(x)] ?? "" })), id);
}
/** Offboarding. Accounts holding privileged access (Admin / Super admin grants or a privileged role) need a second approver; otherwise it completes now.
 *  Either way all of the person's access grants are revoked and logged when it completes. `transferTo`: the id of one of offboardReceivers. */
export function offboardPerson(id: string, transferTo: string): Promise<{ name: string; pending: boolean; revoked: number; remaining?: OffboardLeft; /** What to do next, from the server. */ warning?: string }> {
  const name = findPerson(id)?.name ?? "";
  if (API_ON) return post<{ pending: boolean; revoked?: number; id?: string; remaining?: OffboardLeft; warning?: string }>(`/people/${encodeURIComponent(id)}/offboard`, { transferToId: transferTo })
    .then((r) => ({ name, pending: r.pending, revoked: r.revoked ?? 0, ...(r.remaining ? { remaining: r.remaining } : {}), ...(r.warning ? { warning: r.warning } : {}) }));
  return Promise.resolve().then(() => {
    settle();
    assertRole("offboard people", "admin", "owner");
    if (!canManagePeople(appStore.get().role)) throw new SodError("Not permitted.");
    const p = findPerson(id); if (!p) throw new SodError("Person not found.");
    assertNotSelf("you cannot offboard yourself", p.name);
    const t = offboardReceivers(id).find((x) => x.id === transferTo); if (!t) throw new SodError(RECEIVER_RULE);
    if (memberRole(p) === ADMIN_ROLE && adminCount() <= 1) throw new SodError("The last remaining admin cannot be offboarded.");
    if (isPrivilegedPerson(p)) {
      if (pendingFor("offboard", p.name)) throw new SodError("An offboarding request is already pending for this person.");
      if (!eligibleApprovers(["admin", "owner"], p.name).length) throw new SodError(noSecondApprover(!p.contractor && !p.suspended && demoDesignation(p) !== "owner"));
      const ap = requestApproval({ kind: "offboard", title: `Offboard ${p.name} (privileged access)`, subject: p.name, needs: 1, approverRoles: ["admin", "owner"], forbid: [p.name], ttlHours: 72, domain: "ws", payload: { personId: p.id, transferTo: t.name } });
      wsLog("person.offboard.requested", `${p.name}, items → ${t.name}; privileged access, second approver required; request ${ap.id}`, "Access");
      return { name: p.name as string, pending: true, revoked: 0 };
    }
    const r = executeOffboard(p, t.name, "");
    return { name: r.name, pending: false, revoked: r.revoked };
  });
}

/** Paging phase 1a (owner decision 7, production only): the next run of an offboarding one run did not finish. The server checks the role
 *  and the recently confirmed password, and records the run. */
export function continueOffboarding(runId: string) {
  return post<{ id: string; status: "Open" | "Done"; revoked: number; remaining: OffboardLeft }>(`/people/offboarding/${encodeURIComponent(runId)}/continue`, {});
}

/** Who can sponsor a contractor in the demonstration: active members with an internal role (its people carry role names, not ids). */
export const demoSponsors = (): any[] => DATA.people.filter((p) => !p.contractor && !p.suspended && canSponsor(Object.keys(ROLE_LABEL).find((r) => ROLE_LABEL[r] === memberRole(p)) ?? ""));
/** BP-017, demonstration: the details checked as the server checks them. */
function demoDetails(x: ContractorDetails, self: string) {
  const email = x.email.trim().toLowerCase(); const why = contractorBlock({ ...x, email }, new Date().toISOString().slice(0, 10)); if (why) throw new SodError(why.msg);
  if (DATA.people.some((p) => p.id !== self && String(p.details?.email ?? p.email ?? "").toLowerCase() === email) && DATA.people.find((p) => p.id === self)?.details?.email !== email) throw new SodError(CONTRACTOR_EMAIL_TAKEN);
  const sponsor = demoSponsors().find((p) => p.id === x.sponsorId); if (!sponsor) throw new SodError(SPONSOR_MSG);
  return { email, company: clampText(x.company, 120), sponsorId: sponsor.id, sponsor: sponsor.name, endDate: x.endDate, ...(x.vendorId ? { vendorId: x.vendorId } : {}) };
}
/** Completes or changes a contractor's details. */
export function saveContractorDetails(id: string, input: ContractorDetails) {
  return viaApi<{ id: string }>(() => {
    assertRole("change a contractor's details", "admin", "owner");
    const p = findPerson(id); if (!p?.contractor) throw new SodError("Contractor not found.");
    p.details = demoDetails(input, id);
    wsLog("contractor.updated", `${p.name}: ${p.details.company}; sponsor ${p.details.sponsor}; until ${p.details.endDate}`, "Access"); bumpData();
    return { id };
  }, () => post<{ id: string }>(`/people/contractors/${encodeURIComponent(id)}`, input));
}

/** Prototype: pplDoAddContractor. The source id was "PP-"+(length+1), which can collide after an offboarding; pick the next unused number instead. */
export function addContractor(input: { name: string; role: string; dept: string } & ContractorDetails) {
  return viaApi<{ id: string; name: string }>(() => {
    assertRole("add a contractor", "admin", "owner");
    const details = demoDetails(input, "");
    let n = DATA.people.length + 1;
    while (DATA.people.some((x) => x.id === "PP-" + n)) n++;
    const id = "PP-" + n;
    DATA.people.push(initPerson({ id, name: input.name, role: input.role || "Contractor", dept: input.dept || "External", device: "Unmanaged", mfa: false, contractor: true, details }));
    return { id, name: input.name };
  }, () => post<{ id: string; name: string }>("/people/contractors", input));
}
