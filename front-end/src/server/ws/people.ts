/* Server-only. People on the server (production programme group 2; inventory group 2, section 2). The workforce is the company's real members
   (their MFA status comes from the authentication service) plus contractors an admin or owner adds. A member MFA reset needs three identity
   checks, a ticket and a named approver (two approvers for a privileged person), and when approved it really resets: the member's
   authenticators and recovery codes are removed and their sessions in this company end, so they enrol again at the next sign-in. Offboarding
   really offboards: the membership ends (never the last admin), sessions end, grants are revoked, pending access requests are denied,
   delegations end, and owned controls, policies, risks, risk treatment actions, issues and AI systems move to the chosen member in the same
   unit of work (GAP-037). A privileged person needs a second admin or owner. Paging phase 1a: every item is found by the person's id (never
   from the first 5,000 records of a list); one run changes at most 500 items (owner decision 7) and records what is left (`offboard-run`),
   which People shows to admins and owners and the next run (Continue offboarding) carries on, each run audited.
   Device posture has no source until the device integrations (group 7): it is shown as "Not connected", never invented. */
import { recordMatch } from "../aliasMatch";
import { afterLeaving } from "../billingContact";
import { afterLoss, leadsHeld } from "./afterLoss";
import { mayReceive, NOTHING_LEFT, OFFBOARD_RUN_MAX, offboardLeftText, offboardLeftTotal, RECEIVER_RULE, type OffboardLeft, type OffboardingRun } from "@/lib/offboard";
import { sendMail } from "../mail";
import { endRecoveryLink, recoveryLinkOf, recoveryMailBlock, recoveryRefusal } from "../passwordRecovery";
import { RECOVERY_MEMBER, RECOVERY_REASONS, SUPPORT_RECOVERS } from "@/lib/passwordRecovery";
import { withoutNotes } from "@/lib/resetReview";
import { controlsInheritedText, MFA_RESET_TTL_H, OFFBOARD_TTL_H, isPrivilegedLevel, mfaResetFieldsBlock, roleBlock, isoDayOf } from "@/lib/rulesWs";
import { isAssisted, noSecondApprover, PLATFORM_APPROVER, ROLE_LABEL, isPrivilegedRole as privRole } from "@/lib/rules";
import { isAssistedReset, PLATFORM_STAFF, RESET_ASSISTED_BLOCK, RESET_NOW_YOURS, RESET_REPLACED, resetPath } from "@/lib/assistedReset";
import { canSponsor, CONTRACTOR_EMAIL_TAKEN, CONTRACTOR_IS_MEMBER, CONTRACTOR_NOTICE_DAYS, contractorBlock, SPONSOR_MSG } from "@/lib/contractors";
import type { Ctx, Res } from "../core";
import type { Deps } from "../types";
import { tellAssistWaiting } from "../platformNotices";
import { approvalsView, asMember, invalid, membersOf, missing, namesOf, ok, pickOne, refuse, stepUp, str, sweepApprovals, txt, wsRoute, type Member, type WsHelpers, tellAboutRecord } from "./common";
import { aiOwnerChanged, type AiSystem } from "./ai";
import { pendingOf } from "./foureyes";
import { moveWork, ownedBy } from "./offboardWork";
import type { Deciding } from "./incidentLeaver";
import { setupOf } from "./incidentStore";
import { endDelegation, type Delegation } from "./delegation";
import type { Issue } from "./issues";
import { policyOwnerChanged, type Policy } from "./policies";
import { riskOwnerChanged, type Risk } from "./risk";
import { MEMBER_LIST_MAX } from "../directory";
import { WsConflict, type Actor, type Rec, type WsTx } from "./store";
import { removePasskeysOnReset, SUPPORT_RESETS, supportResets } from "../mfaReset";

export interface Contractor { id: string; name: string; role: string; dept: string; contractor: true; addedBy: string; addedAt: number;
  /** BP-017 (missing on a contractor added before): lib/contractors.ts. */ email?: string; company?: string; vendorId?: string; sponsorId?: string; sponsor?: string; endDate?: string }
/** BP-017: a contractor who left, kept for the connectors' leavers check (integrations.ts): the address and when, nothing else. Deleted by the
 *  retention purge at the end of the "access" period (0049; owner decision of 2026-12-26). */
export const CONTRACTOR_LEFT = "contractor-left";
export interface ContractorLeft { id: string; email: string; leftAt: number }
export interface Grant { id: string; userId: string | null; user: string; system: string; level: string; status: string; granted: string; source?: string;
  /** Phase 3a: a privileged grant ends then (UTC ms; access.privilegedDays), set by the scheduler (job 16); `warnedFor`: the holder was told for it */ until?: number; warnedFor?: number }
export const NOT_CONNECTED = "Not connected";
const POSTURE = { antivirus: NOT_CONNECTED, encryption: NOT_CONNECTED, screenLock: NOT_CONNECTED, passwordMgr: NOT_CONNECTED, os: NOT_CONNECTED };

/** BP-017: a contractor's details, as far as they are known. */
type Details = Partial<Pick<Contractor, "email" | "company" | "vendorId" | "sponsorId" | "sponsor" | "endDate">>;
type Account = { system: string; level: string };
type MemberRow = Awaited<ReturnType<Deps["dir"]["members"]>>[number];
/** A person as People shows them: an active member (with their MFA status) or a contractor, with their grants. */
async function memberPerson(d: Deps, m: MemberRow, accounts: Account[]) {
  return { id: m.userId, name: m.person, role: ROLE_LABEL[m.role] ?? m.role, dept: "—", device: NOT_CONNECTED, mfa: await d.auth.mfaEnrolled(m.userId).catch(() => false),
    employment: "Employee", wsRole: ROLE_LABEL[m.role] ?? m.role, memberRole: m.role, member: true as boolean, contractor: undefined as true | undefined, posture: POSTURE, accounts,
    /** BP-028 */ suspended: (m.status === "Suspended" ? { at: m.decidedAt ?? m.since, reason: m.reason ?? "" } : undefined) as { at: number; /** company admins only (GET ws/data/people) */ reason?: string } | undefined, details: undefined as Details | undefined };
}
function contractorPerson(c: Contractor, accounts: Account[]) {
  return { id: c.id, name: c.name, role: c.role, dept: c.dept, device: NOT_CONNECTED, mfa: false, contractor: true as true | undefined, employment: "Contractor", wsRole: "Vendor Contact", memberRole: "", member: false as boolean, posture: POSTURE, accounts, suspended: undefined, details: { email: c.email, company: c.company, vendorId: c.vendorId, sponsorId: c.sponsorId, sponsor: c.sponsor, endDate: c.endDate } as Details | undefined };
}
type Person = Awaited<ReturnType<typeof memberPerson>>;
const accountsOf = (grants: Grant[], id: string): Account[] => grants.filter((g) => g.userId === id).map((g) => ({ system: g.system, level: g.level }));

/** The company's active members as the directory gives them. Read before a unit of work and passed in: the directory takes its own database
 *  connection (connGuard.ts). */
export const activeMembers = (d: Deps, a: Actor): Promise<MemberRow[]> => d.dir.members(a.tenantId, a.id, "Active");
/** BP-028: with the suspended ones, who are still the company's people: People lists them and an admin or owner can offboard them. */
export const currentMembers = async (d: Deps, a: Actor): Promise<MemberRow[]> => [...(await activeMembers(d, a)), ...(await d.dir.members(a.tenantId, a.id, "Suspended"))].sort((x, y) => x.person.localeCompare(y.person));
/** The members as People shows them, before their grants: their MFA status comes from the authentication service, asked before the
 *  unit of work too, so it never holds a database connection through one call per member. */
export async function memberPeople(d: Deps, rows: readonly MemberRow[]): Promise<Person[]> { const out: Person[] = []; for (const m of rows) out.push(await memberPerson(d, m, [])); return out; }
/** Everyone the company tracks: active members (memberPeople, read before the unit of work) and contractors, each with their grants (the
 *  People list; its paging is phase 2). */
export async function workforce(t: WsTx, members: readonly Person[]): Promise<Person[]> {
  const grants = (await t.list<Grant>("grant")).map((x) => x.data);
  const out: Person[] = members.map((p) => ({ ...p, accounts: accountsOf(grants, p.id) }));
  for (const c of (await t.list<Contractor>("contractor")).map((x) => x.data)) out.push(contractorPerson(c, accountsOf(grants, c.id)));
  return out;
}
/** A privileged person: an admin or owner of the company, or holding an admin-level grant. */
export const privileged = (p: Person) => privRole(p.memberRole || "") || p.accounts.some((a) => isPrivilegedLevel(a.level));
/** One person (an active member, among `members` read before the unit of work, or a contractor) with every grant they hold. Paging phase 1a:
 *  the grants are read by the person's id, not taken from the first 5,000 of a list, so an admin-level grant anywhere makes them privileged
 *  (two approvers for an MFA reset, a second admin or owner for offboarding: SOD_MATRIX section 3). */
export async function personOf(d: Deps, t: WsTx, id: string, members: readonly MemberRow[]): Promise<Person> {
  const accounts = async (uid: string) => {
    const out: Account[] = []; await t.scan<Grant>("grant", { userId: uid }, (b) => { for (const g of b) out.push({ system: g.data.system, level: g.data.level }); }); return out;
  };
  const m = id ? members.find((x) => x.userId === id) : undefined;
  if (m) return memberPerson(d, m, await accounts(m.userId));
  const c = id ? await t.get<Contractor>("contractor", id) : null;
  if (c && c.data.id === c.id) return contractorPerson(c.data, await accounts(c.data.id));
  return missing("Person");
}

/** An offboarding that one run did not finish (kind `offboard-run`, owner decision 7): at most OFFBOARD_RUN_MAX items a run (lib/offboard.ts);
 *  delegations to or from the person always end in the first run. Shown to admins and owners on People until a later run finishes it. */
export interface OffboardRun extends OffboardingRun { member: boolean; startedById: string }
export const OFFBOARD_RUN = "offboard-run";
const OPEN_RISK = { not: "Closed" } as const;

/** Ends the live delegations to and from a person who is offboarded or suspended (BP-028). The other side is told; the person is not. */
export async function endDelegations(t: WsTx, id: string, how: "offboarded" | "suspended") {
  const by = how === "offboarded" ? "offboarding" : "a suspension";
  for (const where of [{ fromId: id, revokedAt: null }, { toId: id, revokedAt: null }]) {
    await t.scan<Delegation>("delegation", where, async (batch) => {
      // WS1: the other side of the delegation is told it ended (the person leaving is not)
      for (const x of batch) if (!x.data.revokedAt && x.data.until > t.now) await endDelegation(t, x, id, `ended by ${by}`, `${x.data.fromId === id ? x.data.from : x.data.to} was ${how}`);
    });
  }
}

/** A departed contractor without an address (added before it was asked for) cannot be looked for: nothing is kept. */
async function rememberContractor(t: WsTx, c: Contractor) {
  if (c.email && !(await t.get(CONTRACTOR_LEFT, c.id))) await t.insert(CONTRACTOR_LEFT, c.id, { id: c.id, email: c.email, leftAt: t.now } satisfies ContractorLeft);
}
/** The identity provider never ends a suspension, also not by removing the person and adding them again: this record says they left while
 *  suspended. While it stands SCIM never makes them a member again (scim.ts); a company admin invites them, and it is cleared when they next
 *  leave as an active member (cleared, not removed: a removed record's id cannot be used again). The membership row cannot carry it: a request to join clears its reason. */
export const LEFT_SUSPENDED = "left-suspended";
export interface LeftSuspended { id: string; at: number; stands: boolean }
async function noteSuspended(t: WsTx, d: Deps, id: string) {
  const was = (await d.dir.membership(t.actor.tenantId, id, t.actor.id))?.status; const rec = await t.get<LeftSuspended>(LEFT_SUSPENDED, id); // the read joins this unit of work
  const stands = was === "Suspended"; if ((was !== "Active" && !stands) || (rec?.data.stands ?? false) === stands) return;
  const next: LeftSuspended = { id, at: t.now, stands };
  if (rec) await t.update(LEFT_SUSPENDED, id, next, rec.version); else await t.insert(LEFT_SUSPENDED, id, next);
}
/** What offboarding does inside the company's records (the membership itself is ended by the directory first). Every item is found by the
 *  person's id with the store's targeted reads (paging phase 1a), so nothing past the first 5,000 records of a kind is missed. At most
 *  OFFBOARD_RUN_MAX items are changed: when that is reached, `left` says what remains (null: nothing). */
export async function offboardRecords(t: WsTx, p: { id: string; name: string }, to: { id: string; name: string }, note: string, deciders?: Deciding): Promise<{ revoked: number; left: OffboardLeft | null; files: string[] }> {
  let budget = OFFBOARD_RUN_MAX; const take = () => (budget > 0 ? (budget--, true) : false);
  let revoked = 0, denied = 0, controls = 0, policies = 0;
  await endDelegations(t, p.id, "offboarded"); // at most one live delegation per person and direction, so never left for later
  // pending access requests first: a second approval still waiting is closed too, so it can never grant access to someone who has left
  await t.scan<{ userId: string; user: string; system: string; status: string; decidedBy?: string; decisionReason?: string; approvalId?: string }>("access-request", { userId: p.id, status: "Pending" }, async (batch) => {
    for (const r of batch) {
      if (!take()) return false;
      if (r.data.approvalId) { const a = await t.approval(r.data.approvalId, ["access-request"]); if (a?.status === "Pending") await t.setApproval(a.id, "Rejected", "Offboarding"); }
      r.data.status = "Denied"; r.data.decidedBy = t.actor.name; r.data.decisionReason = "Offboarding"; await t.update("access-request", r.id, r.data, r.version); denied++; await t.audit("access.request.denied", `${r.data.user} → ${r.data.system}; offboarding`, "Access");
    }
  });
  await t.scan<Grant>("grant", { userId: p.id }, async (batch) => {
    for (const g of batch) { if (!take()) return false; await t.remove("grant", g.id, g.version); revoked++; await t.audit("access.revoked", `${g.data.user} → ${g.data.system} (${g.data.level}); offboarding`, "Access", false, { record: { kind: "grant", id: g.id } }); }
  });
  await t.scan<{ ownerId?: string; owner?: string }>("control", { ownerId: p.id }, async (batch) => {
    for (const c of batch) { if (!take()) return false; c.data.ownerId = to.id; c.data.owner = to.name; await t.update("control", c.id, c.data, c.version); controls++; }
  });
  if (controls && to.id !== t.actor.id) await t.notify(to.id, controlsInheritedText(p.name, controls), "/ws/controls"); // BP-014
  let returned = 0;
  await t.scan<Policy>("policy", { ownerId: p.id }, async (batch) => {
    for (const x of batch) { if (!take()) return false; if (await policyOwnerChanged(t, x.data, to, `${p.name} offboarded`)) returned++; await t.update("policy", x.id, x.data, x.version); policies++; }
  });
  // GAP-037: the person's risks (a closed risk is final and keeps its history), open treatment actions, open issues and AI systems
  let risks = 0, actions = 0, issues = 0, ai = 0, reset = 0;
  const moveActions = (r: Risk) => { let n = 0; for (const a of r.actions ?? []) if (a.ownerId === p.id && !a.done && !a.cancelled) { a.owner = to.name; a.ownerId = to.id; n++; } return n; };
  await t.scan<Risk>("risk", { ownerId: p.id, status: OPEN_RISK }, async (batch) => {
    for (const x of batch) { if (!take()) return false; const r = x.data; if (await riskOwnerChanged(t, r, to, `${p.name} offboarded`)) reset++; risks++; actions += moveActions(r); await t.update("risk", x.id, r, x.version); }
  });
  await t.scan<Risk>("risk", { status: OPEN_RISK, actions: { contains: [{ ownerId: p.id }] } }, async (batch) => {
    for (const x of batch) {
      if (!(x.data.actions ?? []).some((a) => a.ownerId === p.id && !a.done && !a.cancelled)) continue; // only done or cancelled ones: nothing to move
      if (!take()) return false; actions += moveActions(x.data); await t.update("risk", x.id, x.data, x.version);
    }
  });
  await t.scan<Issue>("issue", { ownerId: p.id, status: { not: "Closed" } }, async (batch) => {
    for (const x of batch) { if (!take()) return false; x.data.owner = to.name; x.data.ownerId = to.id; await t.update("issue", x.id, x.data, x.version); issues++; }
  });
  await t.scan<AiSystem>("ai-system", { ownerId: p.id, status: { not: "Archived" } }, async (batch) => {
    for (const x of batch) { if (!take()) return false; aiOwnerChanged(x.data, to); await t.update("ai-system", x.id, x.data, x.version); ai++; }
  });
  const work = await moveWork(t, p, to, take, deciders); // BP-019
  const c = await t.get<Contractor>("contractor", p.id); if (c) { await rememberContractor(t, c.data); await t.remove("contractor", p.id, c.version); }
  // the run used all it may: count what is left (a run that stopped short of the limit reached everything)
  const left: OffboardLeft | null = budget > 0 ? null : await ownedBy(t, p.id);
  const rest = left && offboardLeftTotal(left) ? left : null;
  const more = `${risks} risk(s), ${actions} risk treatment action(s), ${issues} issue(s) and ${ai} AI system(s) transferred${reset ? ` (${reset} approved risk(s) back to Draft for the new owner)` : ""}`;
  await t.audit("person.offboarded", `${p.name}, items → ${to.name}; ${revoked} access grant(s) revoked; ${denied} request(s) denied; ${controls} control(s) and ${policies} polic${policies === 1 ? "y" : "ies"} transferred${returned ? ` (${returned} returned to draft: ${to.name} was the named approver)` : ""}; ${more}${work.text ? `; ${work.text}` : ""}${rest ? `; not finished, left for the next run (at most ${OFFBOARD_RUN_MAX} items a run): ${offboardLeftText(rest)}` : ""}${note}`, "Access");
  if (risks + actions + issues + ai) await tellAboutRecord(t, [to.id], "work", "/ws/work", `${p.name} was offboarded. You now own their open risk work: ${risks} risk(s), ${actions} treatment action(s), ${issues} issue(s), ${ai} AI system(s).`);
  return { revoked, left: rest, files: work.files };
}
/** Files uploaded for evidence requests and never submitted, removed once the offboarding has committed. */
export const dropFiles = async (d: Deps, files: readonly string[]) => { if (files.length) await d.files.remove([...files]).catch(() => undefined); };
/** Ends the person's sessions in this company, or everywhere (their next request signs them out). */
export async function endSessions(d: Deps, userId: string, tenantId: string | null, why: string) {
  for (const s of await d.store.sessionsOf(userId)) if (!s.revokedAt && (tenantId === null || (s.tenantId ?? null) === tenantId)) await d.store.updateSession(s.idHash, { revokedAt: d.now(), revokedWhy: why });
  await endRecoveryLink(d, userId, tenantId === null ? {} : { tenantId }); // and an unused password recovery link (passwordRecovery.ts)
}
/** The member's MFA reset, once approved: authenticators, passkeys (GAP-076, mfaReset.ts) and recovery codes removed, every session ended, the member told (in the app here;
 *  by email with mailMfaReset once the decision has committed). The authenticator belongs to the account, not to one company, so the caller
 *  (ws/flow.ts) refuses it for a person in more than one company (mfaReset.ts supportResets), and so does assistedReset.ts. `by`: who did it, "the company admins of" a named company or Selvara platform staff. */
export async function applyMfaReset(d: Deps, userId: string, keepPasskeys: boolean, by: string) {
  await d.auth.resetMfa(userId); await removePasskeysOnReset(d, userId, keepPasskeys); await d.store.replaceRecovery(userId, []); await d.store.kvDel("mfa", userId);
  await endSessions(d, userId, null, "MFA reset");
  await d.store.insertNotice({ id: crypto.randomUUID().slice(0, 12), userId, at: d.now(), text: `Your two-step verification was reset by ${by}. Set up your authenticator again at your next sign-in.` });
}
/** The person cannot read the notice before enrolling again, so they are also told by email when email is set up. Sent after the decision's
 *  unit of work has committed: the email's entry in the company's log is written on another connection, which would wait for that unit of
 *  work's audit chain lock (connGuard.ts). */
export async function mailMfaReset(d: Deps, tenantId: string, userId: string, by: string) {
  const p = await d.store.profileById(userId); if (p) await sendMail(d, p.email, { t: "mfa-reset", by, link: `${d.site.origin}/login` }, { tenantId, actor: "System", ip: "system" });
}

export const PEOPLE_KINDS = ["mfa-reset-member", RECOVERY_MEMBER, "offboard"];
/** The module's own entry for each kind (ws/flow.ts too). */
export const VERB: Record<string, string> = { "mfa-reset-member": "person.mfa.reset", [RECOVERY_MEMBER]: "person.password.recovery", offboard: "person.offboard" };
/** The requests as this person may read them (the notes of an identity request are for the admins and owners who decide it), with when an approved
 *  recovery's unused link ends: until then its requester may withdraw it. A waiting one that was sent to Selvara says who decides it, and what to
 *  do once one of the company's `members` (the active ones) could. Read outside the unit of work. */
export async function withLinks<T extends { id: string; kind: string; status: string; requestedById: string; approverRoles: string[]; block?: string | null; payload: Record<string, unknown> }>(d: Deps, role: string, members: readonly Member[], rows: T[]) {
  const out: (T & { linkUntil?: number })[] = []; const decides = ["admin", "owner"].includes(role);
  for (const row of rows) {
    const a = { ...row, payload: withoutNotes(row.kind, row.payload, decides) };
    if (a.status === "Pending" && isAssisted(a.approverRoles) && isAssistedReset(a.kind)) a.block = approversOf(members, a.requestedById, String(a.payload.personId)).length ? RESET_NOW_YOURS : RESET_ASSISTED_BLOCK;
    const x = a.kind === RECOVERY_MEMBER && a.status === "Approved" ? await recoveryLinkOf(d, String(a.payload.personId), a.id) : null; out.push(x ? { ...a, linkUntil: x.expires } : a);
  }
  return out;
}
/** Who may approve the reset or recovery of a member: the company's other active admins and owners. */
const approversOf = (members: readonly Member[], requesterId: string, personId: string) => members.filter((m) => ["admin", "owner"].includes(m.role) && m.id !== requesterId && m.id !== personId);
/** Who decides a reset or a recovery of `p` asked for by `me` (lib/assistedReset.ts), with the approver it names. Refused while one is pending;
 *  one that waits for Selvara is withdrawn once somebody else than whoever asked for it could approve it, as Selvara does not decide it then. */
async function whoDecides(t: WsTx, r: { body: Record<string, unknown> }, kind: string, p: Person, me: Actor, members: readonly Member[], what: "reset" | "request", pending: string) {
  const needs: 1 | 2 = privileged(p) ? 2 : 1; const eligible = approversOf(members, me.id, p.id); const path = resetPath(needs, eligible.length);
  const open = (await pendingOf(t, [kind])).find((a) => a.payload.personId === p.id); if (open && !(isAssisted(open.approverRoles) && approversOf(members, open.requestedBy, p.id).length)) invalid(pending);
  if (path === "refused") invalid(`This ${what} needs ${needs} eligible approver(s) (not you, not ${p.name}); only ${eligible.length} available.`);
  const named = path === "company" ? pickOne(eligible, r.body.approverId, r.body.approver, "Choose a named approver from the eligible people.")! : null;
  if (open) { await t.setApproval(open.id, "Withdrawn", RESET_REPLACED); await t.audit(`approval.${kind}.withdrawn`, `${open.title} (${open.id}); ${RESET_REPLACED}`, "Approval"); await t.audit(`${VERB[kind]}.withdrawn`, `${p.name}; ${RESET_REPLACED}`, "Access"); }
  return { needs, named, approverRoles: named ? ["admin", "owner"] : [PLATFORM_APPROVER], approver: named ? { approver: named.name, approverId: named.id } : {}, says: named ? `named approver ${named.name}; ${needs} approval(s) needed` : `${PLATFORM_STAFF} decide it (platform-assisted)` };
}
/** A request nobody in the company could approve: Selvara's super admins are told it waits, once it is filed. */
async function askSelvara(d: Deps, c: { actor: Actor; a: Ctx["a"] }, kind: string, res: Res) {
  const x = res.body as { id: string; assisted?: boolean } | undefined; const company = c.a.company; if (res.status !== 200 || !x?.assisted || !company) return;
  await tellAssistWaiting(d, { id: x.id, kind, company: company.name, ref: company.ref, requestedBy: c.actor.id, expiresAt: d.now() + MFA_RESET_TTL_H * 3600_000 }, { name: c.actor.name, ip: c.actor.ip });
}
/** Requests that ran out are closed once, as the system, with their module's own entry. */
export async function sweepPeople(t: WsTx) {
  for (const a of await sweepApprovals(t, PEOPLE_KINDS)) await t.audit(`${VERB[a.kind]}.expired`, String(a.payload.person ?? a.subject ?? ""), "Access", true);
}

export function peopleRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const data = wsRoute(h, "people", async (d, _r, c) => {
    const rows = await currentMembers(d, c.actor); const listed = (off: boolean) => rows.filter((m) => (m.status === "Suspended") === off).slice(0, MEMBER_LIST_MAX);
    const members = (await memberPeople(d, [...listed(false), ...listed(true)])).sort((x, y) => x.name.localeCompare(y.name)); // before the unit of work (connGuard.ts)
    const x = await tx(d, c, async (t) => {
      await sweepPeople(t);
      // why someone is suspended is for the people who suspend and resume: company admins
      const shown = c.actor.role === "admin" ? members : members.map((p) => (p.suspended ? { ...p, suspended: { at: p.suspended.at } } : p));
      return { people: await workforce(t, shown), approvals: await approvalsView(t, PEOPLE_KINDS, namesOf(rows.map(asMember))), offboarding: await openOffboardings(t) };
    });
    return ok({ ...x, approvals: await withLinks(d, c.actor.role, rows.filter((m) => m.status !== "Suspended").map(asMember), x.approvals) });
  });
  /** BP-017: the details asked for, checked: one address per person (members, suspended ones too, and contractors), a real vendor, an active sponsor. */
  const detailsIn = async (t: WsTx, b: Record<string, unknown>, rows: readonly MemberRow[], self: Contractor | null) => {
    const x = { email: txt(b.email, 254).toLowerCase(), company: txt(b.company, 120), vendorId: str(b.vendorId, 40), sponsorId: str(b.sponsorId, 100), endDate: str(b.endDate, 10) };
    const bad = contractorBlock(x, isoDayOf(t.now)); if (bad) invalid(bad.msg);
    if (x.email !== self?.email) { // an address already on this record stays, so the engagement can still be extended
      if (rows.some((m) => m.email.toLowerCase() === x.email)) throw new WsConflict(self ? CONTRACTOR_IS_MEMBER : CONTRACTOR_EMAIL_TAKEN);
      if ((await t.find<Contractor>("contractor", { email: x.email }, { limit: 2 })).some((o) => o.id !== self?.id)) throw new WsConflict(CONTRACTOR_EMAIL_TAKEN);
    }
    const vendor = x.vendorId ? (await t.get<{ name: string }>("vendor", x.vendorId)) ?? invalid("Choose a vendor from your register, or enter the company's name.") : null;
    const sponsor = rows.find((m) => m.userId === x.sponsorId && m.status === "Active" && canSponsor(m.role)) ?? invalid(SPONSOR_MSG);
    return { email: x.email, company: vendor ? vendor.data.name : x.company, vendorId: vendor?.id, sponsorId: sponsor.userId, sponsor: sponsor.person, endDate: x.endDate };
  };
  const detailText = (x: { company: string; sponsor: string; endDate: string }) => `${x.company}; sponsor ${x.sponsor}; until ${x.endDate}`;
  const tellSponsor = async (t: WsTx, name: string, x: { sponsorId: string; endDate: string }) => { await tellAboutRecord(t, [x.sponsorId], "people", "/ws/people", `You are the sponsor of the contractor ${name}, until ${x.endDate}. You are reminded ${CONTRACTOR_NOTICE_DAYS} days before and on the day.`); };
  /** Completes or changes a contractor's details (one added before BP-017 has none; an engagement that is extended gets a new end date). */
  const contractorDetails = wsRoute(h, "people", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "changing a contractor's details", "admin", "owner"));
    const rows = await currentMembers(d, c.actor);
    return tx(d, c, async (t) => {
      const rec = (await t.get<Contractor>("contractor", str(r.path[3], 40))) ?? missing("Contractor");
      const x = await detailsIn(t, r.body, rows, rec.data); const before = rec.data;
      const next: Contractor = { ...before, ...x }; await t.update("contractor", rec.id, next, rec.version);
      await t.audit("contractor.updated", `${before.name}: ${detailText(x)}${before.endDate && before.endDate !== x.endDate ? ` (was ${before.endDate})` : ""}${before.email && before.email !== x.email ? "; email changed" : ""}`, "Access");
      if (before.sponsorId !== x.sponsorId) await tellSponsor(t, before.name, x);
      return ok({ id: rec.id });
    });
  });
  const addContractor = wsRoute(h, "people", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "adding contractors", "admin", "owner"));
    const name = txt(r.body.name, 100); if (name.length < 2) invalid("Name is required.");
    const rows = await currentMembers(d, c.actor); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const id = `PP-${await t.next("contractor", 0)}`; // first: two added at once wait for each other here, so the address check sees both
      const x = await detailsIn(t, r.body, rows, null);
      await t.insert("contractor", id, { id, name, role: txt(r.body.role, 100) || "Contractor", dept: txt(r.body.dept, 100) || "External", contractor: true, addedBy: c.actor.name, addedAt: t.now, ...x } satisfies Contractor);
      await t.audit("contractor.added", `${name}: ${detailText(x)}`, "Access"); await tellSponsor(t, name, x);
      return ok({ id });
    });
  });
  /** Requests a member MFA reset (admin only; never for oneself), with the three identity checks, a ticket and a named approver. */
  const mfaReset = wsRoute(h, "people", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "request a member MFA reset", "admin"));
    await stepUp(d, c);
    const pid = str(r.path[2], 100);
    const f = { checks: (Array.isArray(r.body.checks) ? r.body.checks : []).map(Boolean).slice(0, 3), reason: str(r.body.reason, 60), details: txt(r.body.reasonText, 300), ticket: txt(r.body.ticket, 20).toUpperCase() };
    const bad = mfaResetFieldsBlock(f); if (bad) invalid(bad);
    const rows = await activeMembers(d, me); const members = rows.map(asMember); // read before the unit of work (connGuard.ts)
    const support = rows.some((m) => m.userId === pid) && pid !== me.id && (await supportResets(d, pid)); // only about a member of this company
    const res = await tx(d, c, async (t) => {
      const p = await personOf(d, t, pid, rows);
      if (support) { await t.audit("person.mfa.reset.refused", `${p.name}: Selvara support makes this reset`, "Access"); return { status: 409, body: { error: SUPPORT_RESETS } }; }
      if (!p.member) invalid("Contractors do not sign in to Selvara, so they have no MFA to reset.");
      if (p.id === me.id) refuse("Segregation of duties: self-service MFA reset is not allowed through this flow.");
      if (!p.mfa) invalid("This person has no MFA enrolled. If they forgot their password, ask for a password recovery.");
      const x = await whoDecides(t, r, "mfa-reset-member", p, me, members, "reset", "A reset is already pending for this person."); const {needs, named } = x;
      const a = await t.request({ kind: "mfa-reset-member", title: `Reset MFA for ${p.name}`, subject: p.name, needs, approverRoles: x.approverRoles, forbid: [p.id], ttlMs: MFA_RESET_TTL_H * 3600_000,
        payload: { personId: p.id, person: p.name, reason: f.reason, reasonText: f.details, ticket: f.ticket, ...x.approver, checks: f.checks } });
      await t.audit("person.mfa.reset.requested", `${p.name}; reason: ${f.reason}; ticket ${f.ticket}; ${x.says}; identity checks confirmed; request ${a.id}`, "Access");
      if (named) await t.notify(named.id, `${me.name} asked you to approve an MFA reset for ${p.name} (ticket ${f.ticket}). It expires in ${MFA_RESET_TTL_H} hours.`, "/ws/people");
      return ok({ id: a.id, needs, ...(named ? {} : { assisted: true }) });
    });
    await askSelvara(d, c, "mfa-reset-member", res);
    return res;
  });
  /** Asks to restore a member who forgot their password before adding an authenticator: as an MFA reset (admin only, never for oneself, three
   *  identity checks, a ticket, a named approver; two approvers for a privileged person). The link goes out only on the final approval (flow.ts). */
  const passwordRecovery = wsRoute(h, "people", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "request a password recovery", "admin"));
    const pid = str(r.path[2], 100); if (pid === me.id) refuse("Segregation of duties: you cannot ask to restore your own sign-in.");
    await stepUp(d, c);
    const f = { checks: (Array.isArray(r.body.checks) ? r.body.checks : []).map(Boolean).slice(0, 3), reason: str(r.body.reason, 60), details: txt(r.body.reasonText, 300), ticket: txt(r.body.ticket, 20).toUpperCase() };
    const bad = mfaResetFieldsBlock(f, RECOVERY_REASONS); if (bad) invalid(bad);
    const rows = await activeMembers(d, me); const members = rows.map(asMember); // read before the unit of work (connGuard.ts)
    const no = rows.some((m) => m.userId === pid) ? recoveryMailBlock(d) ?? (await recoveryRefusal(d, pid, me.tenantId, false, r.ip)) : null; // only about a member of this company
    const res = await tx(d, c, async (t) => {
      const p = await personOf(d, t, pid, rows);
      if (!p.member) invalid("Contractors do not sign in to Selvara, so they have no password to restore.");
      if (no) { await t.audit("person.password.recovery.refused", `${p.name}: ${no === SUPPORT_RECOVERS ? "Selvara support restores this person" : no}`, "Access"); return { status: 409, body: { error: no } }; }
      const x = await whoDecides(t, r, RECOVERY_MEMBER, p, me, members, "request", "A password recovery is already pending for this person."); const {needs, named } = x;
      const a = await t.request({ kind: RECOVERY_MEMBER, title: `Password recovery for ${p.name}`, subject: p.name, needs, approverRoles: x.approverRoles, forbid: [p.id], ttlMs: MFA_RESET_TTL_H * 3600_000,
        payload: { personId: p.id, person: p.name, reason: f.reason, reasonText: f.details, ticket: f.ticket, ...x.approver, checks: f.checks } });
      await t.audit("person.password.recovery.requested", `${p.name}; reason: ${f.reason}; ticket ${f.ticket}; ${x.says}; identity checks confirmed; request ${a.id}`, "Access");
      if (named) await t.notify(named.id, `${me.name} asked you to approve a password recovery for ${p.name} (ticket ${f.ticket}). It expires in ${MFA_RESET_TTL_H} hours.`, "/ws/people");
      return ok({ id: a.id, needs, ...(named ? {} : { assisted: true }) });
    });
    if (res.status === 200) await endRecoveryLink(d, pid); // a newer request ends an earlier link
    await askSelvara(d, c, RECOVERY_MEMBER, res);
    return res;
  });
  /** BP-019: what the person holds, by kind, shown before the offboarding is confirmed. */
  const offboardPreview = wsRoute(h, "people", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "offboarding", "admin", "owner"));
    const rows = await currentMembers(d, c.actor);
    return ok(await tx(d, c, async (t) => ownedBy(t, (await personOf(d, t, str(r.path[2], 100), rows)).id)));
  });
  /** Offboards a person: at once for a non-privileged person, through a second admin or owner for a privileged one. */
  const offboard = wsRoute(h, "people", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "offboarding", "admin", "owner"));
    const pid = str(r.path[2], 100); if (pid === me.id) refuse("Segregation of duties: you cannot offboard yourself.");
    await stepUp(d, c);
    const rows = await currentMembers(d, me); const members = rows.filter((m) => m.status === "Active").map(asMember); // read before the unit of work (connGuard.ts)
    // owned controls and policies go to someone who can manage them: an admin or owner other than the person leaving
    const to = pickOne(mayReceive(members, pid), r.body.transferToId, r.body.transferTo, RECEIVER_RULE);
    const p = await tx(d, c, (t) => personOf(d, t, pid, rows));
    if (p.member && p.memberRole === "admin" && !p.suspended && members.filter((m) => m.role === "admin").length <= 1) invalid("The last remaining admin cannot be offboarded.");
    if (privileged(p)) {
      const { owner } = await d.dir.designations(me.tenantId, me.id);
      return tx(d, c, async (t) => {
        if ((await pendingOf(t, ["offboard"])).some((a) => a.payload.personId === p.id)) invalid("An offboarding request is already pending for this person.");
        if (!members.some((m) => ["admin", "owner"].includes(m.role) && m.id !== me.id && m.id !== p.id)) invalid(noSecondApprover(p.member && !p.suspended && owner !== p.id));
        const a = await t.request({ kind: "offboard", title: `Offboard ${p.name} (privileged access)`, subject: p.name, needs: 1, approverRoles: ["admin", "owner"], forbid: [p.id], ttlMs: OFFBOARD_TTL_H * 3600_000,
          payload: { personId: p.id, person: p.name, member: p.member, transferToId: to!.id, transferTo: to!.name } });
        await t.audit("person.offboard.requested", `${p.name}, items → ${to!.name}; privileged access, second approver required; request ${a.id}`, "Access");
        return { status: 202, body: { pending: true, id: a.id } };
      });
    }
    const had = p.member ? await leadsHeld(d, me.tenantId, p.id) : [];
    const s = await setupOf(d, me); const n = await tx(d, c, (t) => offboardIn(t, d, p, to, "", s)); let warn: { warning?: string } = {};
    if (p.member) { await endSessions(d, p.id, me.tenantId, "Offboarded"); warn = await afterLoss(d, me, p, "was offboarded", had); await afterLeaving(d, me); }
    await dropFiles(d, n.files);
    return ok({ pending: false, ...warn, revoked: n.revoked, ...(n.run ? { remaining: n.run.left, runId: n.run.id } : {}) });
  });
  /** Paging phase 1a (owner decision 7): the next run of an offboarding one run did not finish: at most OFFBOARD_RUN_MAX more items, as an
   *  admin or owner with a recently confirmed password. Items go to the run's recipient, or to another admin or owner named now (the first
   *  may have left meanwhile); never to the person who left. Audited each time; the run is Done when nothing is left. */
  const offboardContinue = wsRoute(h, "people", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "offboarding", "admin", "owner"));
    await stepUp(d, c);
    const members = await membersOf(d, me); let files: string[] = [];
    const out = await tx(d, c, async (t) => {
      const rec: Rec<OffboardRun> = (await t.get<OffboardRun>(OFFBOARD_RUN, str(r.path[3], 40))) ?? missing("Offboarding");
      const run = rec.data; if (run.status !== "Open") invalid("This offboarding is already finished.");
      if (run.personId === me.id) refuse("Segregation of duties: you cannot offboard yourself.");
      const to = pickOne(mayReceive(members, run.personId), r.body.transferToId ?? run.transferToId, r.body.transferTo, RECEIVER_RULE);
      const res = await offboardRecords(t, { id: run.personId, name: run.person }, to, `; continued by ${me.name} (${run.id}, run ${run.runs + 1})`);
      files = res.files; const left = res.left ?? NOTHING_LEFT;
      const next: OffboardRun = { ...run, runs: run.runs + 1, left, status: res.left ? "Open" : "Done", lastRunAt: t.now, lastRunBy: me.name, transferToId: to.id, transferTo: to.name };
      await t.update(OFFBOARD_RUN, rec.id, next, rec.version);
      await t.audit(res.left ? "person.offboard.continued" : "person.offboard.completed", `${run.person} (${run.id}), run ${next.runs} by ${me.name}; ${res.left ? `left: ${offboardLeftText(res.left)}` : "nothing left"}`, "Access", false, { record: null });
      return ok({ id: run.id, status: next.status, revoked: res.revoked, remaining: left });
    });
    await dropFiles(d, files);
    return out;
  });
  return { "GET ws/data/people": data, "POST ws/people/contractors": addContractor, "POST ws/people/contractors/:id": contractorDetails, "POST ws/people/:id/mfa-reset": mfaReset, "POST ws/people/:id/password-recovery": passwordRecovery, "GET ws/people/:id/offboard": offboardPreview, "POST ws/people/:id/offboard": offboard,
    "POST ws/people/offboarding/:id/continue": offboardContinue };
}
/** Offboards inside the caller's unit of work: the records first, then the membership, which the directory ends in that same transaction
 *  (Db.within: one connection, committed together; the directory refuses the last admin, which rolls the whole change back; a membership
 *  already ended is passed over, so a retry carries on). Sessions end after the commit
 *  (and fail their membership check at the next request anyway). Returns the grants revoked and, when one run could not reach everything,
 *  the run record that keeps what is left (paging phase 1a): the membership ends in this first run whatever is left. */
export async function offboardIn(t: WsTx, d: Deps, p: { id: string; name: string; member: boolean }, to: { id: string; name: string }, note: string, /** read before the unit of work (incidentStore.ts setupOf) */ deciders: Deciding): Promise<{ revoked: number; run: OffboardRun | null; files: string[] }> {
  const a = t.actor;
  const res = await offboardRecords(t, p, to, note, deciders);
  let run: OffboardRun | null = null;
  if (res.left) {
    const id = `OB-${await t.next(OFFBOARD_RUN, 0)}`;
    run = { id, personId: p.id, person: p.name, member: p.member, transferToId: to.id, transferTo: to.name, status: "Open", startedBy: a.name, startedById: a.id, startedAt: t.now, runs: 1, left: res.left, lastRunAt: t.now, lastRunBy: a.name };
    await t.insert(OFFBOARD_RUN, id, run);
    await t.audit("person.offboard.partial", `${p.name} (${id}): one run changes at most ${OFFBOARD_RUN_MAX} items; left: ${offboardLeftText(res.left)}; an admin or owner continues it on People`, "Access", false, { record: null });
  }
  if (p.member) {
    await noteSuspended(t, d, p.id);
    const res = await d.dir.removeMember(a.tenantId, a.id, p.id, `Offboarded by ${a.name}`, t.now,
      { at: t.now, actor: a.name, actorId: a.id, tenantId: a.tenantId, action: "member.removed", target: `${p.name}: offboarded`, cat: "Access", space: "ws", ip: a.ip });
    if (res === "last-admin") throw new WsConflict("The last remaining admin cannot be offboarded.");
    // EDGE-20: a later request to join from the same mailbox is flagged to the admins for 12 months
    const prof = await d.store.profileById(p.id); if (prof) await recordMatch(d, a.tenantId, prof.email, "removed");
  }
  return { revoked: res.revoked, run, files: res.files };
}
/** The offboardings not finished yet, oldest first (admins and owners: the People module). */
export async function openOffboardings(t: WsTx) { return (await t.find<OffboardRun>(OFFBOARD_RUN, { status: "Open" }, { limit: 200 })).map((x) => x.data); }
