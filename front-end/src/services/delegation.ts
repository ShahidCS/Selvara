/* Delegation of a named approver slot (rules: src/lib/delegation.ts, docs/security/SOD_MATRIX.md section 9). Deny by default, audited with who, to whom,
   until when and why; the real API enforces every rule again (server/ws/delegation.ts).
   WS1 (owner decision D10): starting, extending and ending a delegation each take a step-up token for exactly that action (`token`, from the
   "Confirm it's you" prompt, services/exports.ts confirmStepUp). The demonstration build checks it as the server does: one use, this action only,
   within 5 minutes. */
import { API_ON } from "@/lib/rbac";
import { wsMeta } from "./ws";
import { DAY_MS, DELEGATION, delegations, givenBy, isLive, leftCompany, liveDelegations, mayDelegate, type Delegation } from "@/lib/delegation";
import { DELEGATION_PATH, DELEGATION_STEP_UP, delegationExtendBlock, delegationExtendRoom, delegationLostText } from "@/lib/rulesWs";
import { STEP_UP_FAILED_MSG } from "@/lib/exportPolicy";
import { wsLog } from "@/lib/audit";
import { notifyDemo } from "@/lib/demoNotices";
import { clampText } from "@/lib/security";
import { ROLES } from "@/lib/rbac";
import { assertRole, getActor, hasRole, isSamePerson, SodError } from "@/lib/sod";
import { bumpData } from "@/lib/store";
import { viaApi } from "./http";
import { wsPost } from "./ws";
import { takeDemoToken } from "./exports";

/** Production: the server records it (under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
export const delegationUntil = fmt;
export { DELEGATION_STEP_UP, delegationExtendRoom };
/** Demonstration: the step-up token for this action, used once (the server's consumeStepUp). */
const demoStepUp = (token: string | undefined, purpose: string) => { if (!takeDemoToken(token, purpose)) throw new SodError(STEP_UP_FAILED_MSG); };

/** People the signed-in person may delegate to: another admin or owner. */
export function eligibleDelegates(): string[] {
  const me = getActor(); const out: string[] = [];
  if (API_ON) return wsMeta.get().members.filter((m) => (DELEGATION.ROLES as readonly string[]).includes(m.role) && m.name !== me.name).map((m) => m.name); // the company's real admins and owners
  ROLES.forEach((r) => {
    if (!hasRole(r.id, ...DELEGATION.ROLES) || !mayDelegate(r.person) || isSamePerson(r.person, me.name) || out.some((o) => isSamePerson(o, r.person))) return;
    out.push(r.person);
  });
  return out;
}
/** Ends delegations that ran out (audited once each). Safe to call often. */
export function sweepDelegations(): void {
  let changed = false;
  delegations.get().list.forEach((d) => {
    if (!d.endedLogged && !d.revokedAt && d.until <= Date.now()) { d.endedLogged = true; wsLog("delegation.expired", `${d.id}: ${d.from} → ${d.to}, ran out at ${fmt(d.until)}`, "Approval", "System"); changed = true; }
  });
  if (changed) { delegations.set((s) => ({ list: [...s.list] })); bumpData(); }
}

/** Demonstration: a person's delegations, both ways, end when they are suspended (BP-028), offboarded or no longer an admin or owner, as on the server
 *  (ws/suspension.ts, ws/delegation.ts endLostDelegations). */
export function endDelegationsOf(name: string, how: "suspended" | "offboarded" | "role" = "suspended"): void {
  if (how === "role" && mayDelegate(name)) return;
  if (how === "offboarded") leftCompany(name);
  for (const d of liveDelegations().filter((x) => isSamePerson(x.from, name) || isSamePerson(x.to, name))) {
    const because = how === "role" ? delegationLostText(name) : `${name} was ${how}`; const mine = isSamePerson(d.from, name);
    notifyDemo(mine ? d.to : d.from, mine ? `The delegation of ${d.from}'s approvals to you ended: ${because}.` : `The delegation of your approvals to ${d.to} ended: ${because}.`, DELEGATION_PATH);
    d.revokedAt = Date.now(); d.endedLogged = true; wsLog("delegation.revoked", `${d.id}: ${d.from} → ${d.to}, ${how === "role" ? `ended: ${because}` : how === "offboarded" ? "ended by offboarding" : "ended by a suspension"}`, "Approval");
  }
  delegations.set((s) => ({ list: [...s.list] }));
}

export interface NewDelegation { to: string; days: number; reason: string }
/** The form's own checks (who, how long, why), before a step-up is asked for: the same order as the server. */
function checkNew(input: NewDelegation) {
  assertRole("delegate approvals", ...DELEGATION.ROLES);
  const me = getActor(); if (!mayDelegate(me.name)) throw new SodError(`${delegationLostText(me.name)}, so they delegate nothing.`);
  const to = ROLES.find((r) => isSamePerson(r.person, String(input.to)) && hasRole(r.id, ...DELEGATION.ROLES));
  if (!to || !mayDelegate(to.person)) throw new SodError("Choose another admin or owner.");
  if (isSamePerson(to.person, me.name)) throw new SodError("Segregation of duties: you cannot delegate to yourself.");
  const days = Number(input.days);
  if (!Number.isInteger(days) || days < 1 || days > DELEGATION.MAX_DAYS) throw new SodError(`Choose 1 to ${DELEGATION.MAX_DAYS} days.`);
  const reason = clampText(input.reason, 300);
  if (reason.length < DELEGATION.REASON_MIN) throw new SodError(`Give a reason of at least ${DELEGATION.REASON_MIN} characters.`);
  return { me, to, days, reason };
}
export function createDelegation(input: NewDelegation, token?: string) {
  return viaApi<Delegation>(() => {
    sweepDelegations();
    const { me, to, days, reason } = checkNew(input);
    demoStepUp(token, DELEGATION_STEP_UP.create);
    if (givenBy(me.name)) throw new SodError("You already have an active delegation. End it before starting another.");
    // no loops: if they delegated to you, you cannot delegate back while that is live
    if (liveDelegations().some((d) => isSamePerson(d.from, to.person) && isSamePerson(d.to, me.name))) throw new SodError("That person has delegated to you. End that delegation first.");
    const now = Date.now(); // one clock read: the length is exactly the days asked for
    const d: Delegation = { id: "DG-" + (101 + delegations.get().list.length), from: me.name, fromRoleId: me.roleId, to: to.person, toRoleId: to.id, reason, createdAt: now, until: now + days * DAY_MS };
    delegations.set((s) => ({ list: [d, ...s.list] }));
    wsLog("delegation.created", `${d.id}: ${d.from} → ${d.to} until ${fmt(d.until)}; reason: ${reason}`, "Approval"); bumpData();
    return d;
  }, () => post<Delegation>("/delegations", { ...input, ...(token ? { stepUp: token } : {}) }));
}
/** WS1: the delegator adds whole days, with a reason, within DELEGATION.MAX_DAYS of the start. */
export function extendDelegation(id: string, input: { days: number; reason: string }, token?: string) {
  return viaApi<Delegation>(() => {
    sweepDelegations();
    assertRole("extend a delegation", ...DELEGATION.ROLES);
    const d = delegations.get().list.find((x) => x.id === id);
    if (!d) throw new SodError("Delegation not found.");
    const reason = clampText(input.reason, 300); const days = Number(input.days);
    const why = delegationExtendBlock({ isFrom: isSamePerson(d.from, getActor().name), live: isLive(d), lost: [d.from, d.to].find((n) => !mayDelegate(n)), createdAt: d.createdAt, until: d.until, days, reason });
    if (why) throw new SodError(why);
    demoStepUp(token, DELEGATION_STEP_UP.extend);
    const before = d.until; d.until = before + days * DAY_MS;
    delegations.set((s) => ({ list: [...s.list] }));
    wsLog("delegation.extended", `${d.id}: ${d.from} → ${d.to} until ${fmt(d.until)} (was ${fmt(before)}), ${days} day${days === 1 ? "" : "s"} added; reason: ${reason}`, "Approval"); bumpData();
    return d;
  }, () => post<Delegation>(`/delegations/${encodeURIComponent(id)}/extend`, { ...input, ...(token ? { stepUp: token } : {}) }));
}
/** The delegator ends it at any time; a company admin may also end anyone's (a safety valve), with the same audit entry. */
export function revokeDelegation(id: string, token?: string) {
  return viaApi<Delegation>(() => {
    sweepDelegations();
    const d = delegations.get().list.find((x) => x.id === id);
    if (!d) throw new SodError("Delegation not found.");
    if (!isLive(d)) throw new SodError("That delegation has already ended.");
    const me = getActor();
    if (!isSamePerson(d.from, me.name) && !hasRole(me.roleId, "admin")) throw new SodError("Only the person who delegated, or a company admin, can end it.");
    demoStepUp(token, DELEGATION_STEP_UP.end);
    d.revokedAt = Date.now(); d.revokedBy = me.name; d.endedLogged = true;
    delegations.set((s) => ({ list: [...s.list] }));
    wsLog("delegation.revoked", `${d.id}: ${d.from} → ${d.to}, ended by ${me.name}`, "Approval"); bumpData();
    return d;
  }, () => post<Delegation>(`/delegations/${encodeURIComponent(id)}/revoke`, token ? { stepUp: token } : {}));
}
