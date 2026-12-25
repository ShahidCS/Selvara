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
import { NOTHING_LEFT, OFFBOARD_RUN_MAX, offboardLeftText, offboardLeftTotal, type OffboardLeft, type OffboardingRun } from "@/lib/offboard";
import { sendMail } from "../mail";
import { controlsInheritedText, MFA_RESET_TTL_H, OFFBOARD_TTL_H, isPrivilegedLevel, mfaResetFieldsBlock, roleBlock } from "@/lib/rulesWs";
import { ROLE_LABEL, isPrivilegedRole as privRole } from "@/lib/rules";
import type { Deps } from "../types";
import { approvalsView, asMember, invalid, membersOf, missing, namesOf, ok, pickOne, refuse, stepUp, str, sweepApprovals, txt, wsRoute, type WsHelpers } from "./common";
import { aiOwnerChanged, type AiSystem } from "./ai";
import { pendingOf } from "./foureyes";
import type { Delegation } from "./delegation";
import type { Issue } from "./issues";
import { policyOwnerChanged, type Policy } from "./policies";
import { riskOwnerChanged, type Risk } from "./risk";
import { WsConflict, type Actor, type Rec, type WsTx } from "./store";
import { removePasskeysOnReset } from "../mfaReset";

export interface Contractor { id: string; name: string; role: string; dept: string; contractor: true; addedBy: string; addedAt: number }
export interface Grant { id: string; userId: string | null; user: string; system: string; level: string; status: string; granted: string; source?: string;
  /** Phase 3a: a privileged grant ends then (UTC ms; access.privilegedDays), set by the scheduler (job 16); `warnedFor`: the holder was told for it */ until?: number; warnedFor?: number }
export const NOT_CONNECTED = "Not connected";
const POSTURE = { antivirus: NOT_CONNECTED, encryption: NOT_CONNECTED, screenLock: NOT_CONNECTED, passwordMgr: NOT_CONNECTED, os: NOT_CONNECTED };

type Account = { system: string; level: string };
type MemberRow = Awaited<ReturnType<Deps["dir"]["members"]>>[number];
/** A person as People shows them: an active member (with their MFA status) or a contractor, with their grants. */
async function memberPerson(d: Deps, m: MemberRow, accounts: Account[]) {
  return { id: m.userId, name: m.person, role: ROLE_LABEL[m.role] ?? m.role, dept: "—", device: NOT_CONNECTED, mfa: await d.auth.mfaEnrolled(m.userId).catch(() => false),
    employment: "Employee", wsRole: ROLE_LABEL[m.role] ?? m.role, memberRole: m.role, member: true as boolean, contractor: undefined as true | undefined, posture: POSTURE, accounts };
}
function contractorPerson(c: Contractor, accounts: Account[]) {
  return { id: c.id, name: c.name, role: c.role, dept: c.dept, device: NOT_CONNECTED, mfa: false, contractor: true as true | undefined, employment: "Contractor", wsRole: "Vendor Contact", memberRole: "", member: false as boolean, posture: POSTURE, accounts };
}
type Person = Awaited<ReturnType<typeof memberPerson>>;
const accountsOf = (grants: Grant[], id: string): Account[] => grants.filter((g) => g.userId === id).map((g) => ({ system: g.system, level: g.level }));

/** The company's active members as the directory gives them. Read before a unit of work and passed in: the directory takes its own database
 *  connection (connGuard.ts). */
export const activeMembers = (d: Deps, a: Actor): Promise<MemberRow[]> => d.dir.members(a.tenantId, a.id, "Active");
/** The active members as People shows them, before their grants: their MFA status comes from the authentication service, asked before the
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

/** What offboarding does inside the company's records (the membership itself is ended by the directory first). Every item is found by the
 *  person's id with the store's targeted reads (paging phase 1a), so nothing past the first 5,000 records of a kind is missed. At most
 *  OFFBOARD_RUN_MAX items are changed: when that is reached, `left` says what remains (null: nothing). */
export async function offboardRecords(t: WsTx, p: { id: string; name: string }, to: { id: string; name: string }, note: string): Promise<{ revoked: number; left: OffboardLeft | null }> {
  let budget = OFFBOARD_RUN_MAX; const take = () => (budget > 0 ? (budget--, true) : false);
  let revoked = 0, denied = 0, controls = 0, policies = 0;
  // delegations to or from the person end at once (at most one live delegation per person and direction, so never left for later)
  for (const where of [{ fromId: p.id, revokedAt: null }, { toId: p.id, revokedAt: null }]) {
    await t.scan<Delegation>("delegation", where, async (batch) => {
      for (const x of batch) if (!x.data.revokedAt && x.data.until > t.now) {
        x.data.revokedAt = t.now; x.data.revokedBy = t.actor.name; x.data.endedLogged = true; await t.update("delegation", x.id, x.data, x.version);
        await t.audit("delegation.revoked", `${x.id}: ${x.data.from} → ${x.data.to}, ended by offboarding`, "Approval");
        // WS1: the other side of the delegation is told it ended (the person leaving is not)
        const other = x.data.fromId === p.id ? x.data.toId : x.data.fromId;
        await t.notify(other, other === x.data.toId ? `The delegation of ${x.data.from}'s approvals to you ended: ${x.data.from} was offboarded.` : `The delegation of your approvals to ${x.data.to} ended: ${x.data.to} was offboarded.`, "/auth/delegation");
      }
    });
  }
  // pending access requests first: a second approval still waiting is closed too, so it can never grant access to someone who has left
  await t.scan<{ userId: string; user: string; system: string; status: string; decidedBy?: string; decisionReason?: string; approvalId?: string }>("access-request", { userId: p.id, status: "Pending" }, async (batch) => {
    for (const r of batch) {
      if (!take()) return false;
      if (r.data.approvalId) { const a = await t.approval(r.data.approvalId, ["access-request"]); if (a?.status === "Pending") await t.setApproval(a.id, "Rejected", "Offboarding"); }
      r.data.status = "Denied"; r.data.decidedBy = t.actor.name; r.data.decisionReason = "Offboarding"; await t.update("access-request", r.id, r.data, r.version); denied++; await t.audit("access.request.denied", `${r.data.user} → ${r.data.system}; offboarding`, "Access");
    }
  });
  await t.scan<Grant>("grant", { userId: p.id }, async (batch) => {
    for (const g of batch) { if (!take()) return false; await t.remove("grant", g.id, g.version); revoked++; await t.audit("access.revoked", `${g.data.user} → ${g.data.system} (${g.data.level}); offboarding`, "Access"); }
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
  const c = await t.get("contractor", p.id); if (c) await t.remove("contractor", p.id, c.version);
  // the run used all it may: count what is left (a run that stopped short of the limit reached everything)
  const left: OffboardLeft | null = budget > 0 ? null : {
    requests: await t.count("access-request", { userId: p.id, status: "Pending" }), grants: await t.count("grant", { userId: p.id }),
    controls: await t.count("control", { ownerId: p.id }), policies: await t.count("policy", { ownerId: p.id }), risks: await t.count("risk", { ownerId: p.id, status: OPEN_RISK }),
    riskActions: await t.count("risk", { status: OPEN_RISK, actions: { contains: [{ ownerId: p.id, done: false }] } }),
    issues: await t.count("issue", { ownerId: p.id, status: { not: "Closed" } }), ai: await t.count("ai-system", { ownerId: p.id, status: { not: "Archived" } }),
  };
  const rest = left && offboardLeftTotal(left) ? left : null;
  const more = `${risks} risk(s), ${actions} risk treatment action(s), ${issues} issue(s) and ${ai} AI system(s) transferred${reset ? ` (${reset} approved risk(s) back to Draft for the new owner)` : ""}`;
  await t.audit("person.offboarded", `${p.name}, items → ${to.name}; ${revoked} access grant(s) revoked; ${denied} request(s) denied; ${controls} control(s) and ${policies} polic${policies === 1 ? "y" : "ies"} transferred${returned ? ` (${returned} returned to draft: ${to.name} was the named approver)` : ""}; ${more}${rest ? `; not finished, left for the next run (at most ${OFFBOARD_RUN_MAX} items a run): ${offboardLeftText(rest)}` : ""}${note}`, "Access");
  if (risks + actions + issues + ai && to.id !== t.actor.id) await t.notify(to.id, `${p.name} was offboarded. You now own their open risk work: ${risks} risk(s), ${actions} treatment action(s), ${issues} issue(s), ${ai} AI system(s).`);
  return { revoked, left: rest };
}
/** Ends the person's sessions in this company (their next request signs them out). */
export async function endSessions(d: Deps, userId: string, tenantId: string | null, why: string) {
  for (const s of await d.store.sessionsOf(userId)) if (!s.revokedAt && (tenantId === null || (s.tenantId ?? null) === tenantId)) await d.store.updateSession(s.idHash, { revokedAt: d.now(), revokedWhy: why });
}
/** The member's MFA reset, once approved: authenticators, passkeys (GAP-076, mfaReset.ts) and recovery codes removed, sessions here ended, the member told (in the app here;
 *  by email with mailMfaReset once the decision has committed). */
/** The authenticator belongs to the account, not to one company: the reset is account-wide, so every session ends (in every company), as a
 *  password reset does, and the account shows no authenticator until the person enrols again. */
export async function applyMfaReset(d: Deps, userId: string, keepPasskeys: boolean) {
  await d.auth.resetMfa(userId); await removePasskeysOnReset(d, userId, keepPasskeys); await d.store.replaceRecovery(userId, []); await d.store.kvDel("mfa", userId);
  await endSessions(d, userId, null, "MFA reset");
  await d.store.insertNotice({ id: crypto.randomUUID().slice(0, 12), userId, at: d.now(), text: "Your two-step verification was reset by your company admins. Set up your authenticator again at your next sign-in." });
}
/** The person cannot read the notice before enrolling again, so they are also told by email when email is set up. Sent after the decision's
 *  unit of work has committed: the email's entry in the company's log is written on another connection, which would wait for that unit of
 *  work's audit chain lock (connGuard.ts). */
export async function mailMfaReset(d: Deps, tenantId: string, userId: string) {
  const p = await d.store.profileById(userId); if (p) await sendMail(d, p.email, { t: "mfa-reset", link: `${d.site.origin}/login` }, { tenantId, actor: "System", ip: "system" });
}

export const PEOPLE_KINDS = ["mfa-reset-member", "offboard"];
const VERB: Record<string, string> = { "mfa-reset-member": "person.mfa.reset", offboard: "person.offboard" };
/** Requests that ran out are closed once, as the system, with their module's own entry. */
export async function sweepPeople(t: WsTx) {
  for (const a of await sweepApprovals(t, PEOPLE_KINDS)) await t.audit(`${VERB[a.kind]}.expired`, String(a.payload.person ?? a.subject ?? ""), "Access", true);
}

export function peopleRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const data = wsRoute(h, "people", async (d, _r, c) => {
    const rows = await activeMembers(d, c.actor); const members = await memberPeople(d, rows); // before the unit of work (connGuard.ts)
    return ok(await tx(d, c, async (t) => {
      await sweepPeople(t);
      return { people: await workforce(t, members), approvals: await approvalsView(t, PEOPLE_KINDS, namesOf(rows.map(asMember))), offboarding: await openOffboardings(t) };
    }));
  });
  const addContractor = wsRoute(h, "people", async (d, r, c) => {
    refuse(roleBlock(c.actor.role, "adding contractors", "admin", "owner"));
    const name = txt(r.body.name, 100); if (name.length < 2) invalid("Name is required.");
    return tx(d, c, async (t) => {
      const id = `PP-${await t.next("contractor", 0)}`;
      await t.insert("contractor", id, { id, name, role: txt(r.body.role, 100) || "Contractor", dept: txt(r.body.dept, 100) || "External", contractor: true, addedBy: c.actor.name, addedAt: t.now } satisfies Contractor);
      await t.audit("contractor.added", name, "Access");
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
    return tx(d, c, async (t) => {
      const p = await personOf(d, t, pid, rows);
      if (!p.member) invalid("Contractors do not sign in to Selvara, so they have no MFA to reset.");
      if (p.id === me.id) refuse("Segregation of duties: self-service MFA reset is not allowed through this flow.");
      if (!p.mfa) invalid("This person has no MFA enrolled.");
      if ((await pendingOf(t, ["mfa-reset-member"])).some((a) => a.payload.personId === p.id)) invalid("A reset is already pending for this person.");
      const needs: 1 | 2 = privileged(p) ? 2 : 1;
      const eligible = members.filter((m) => ["admin", "owner"].includes(m.role) && m.id !== me.id && m.id !== p.id);
      if (eligible.length < needs) invalid(`This reset needs ${needs} eligible approver(s) (not you, not ${p.name}); only ${eligible.length} available.`);
      const named = pickOne(eligible, r.body.approverId, r.body.approver, "Choose a named approver from the eligible people.");
      const a = await t.request({ kind: "mfa-reset-member", title: `Reset MFA for ${p.name}`, subject: p.name, needs, approverRoles: ["admin", "owner"], forbid: [p.id], ttlMs: MFA_RESET_TTL_H * 3600_000,
        payload: { personId: p.id, person: p.name, reason: f.reason, reasonText: f.details, ticket: f.ticket, approver: named!.name, approverId: named!.id, checks: f.checks } });
      await t.audit("person.mfa.reset.requested", `${p.name}; ticket ${f.ticket}; named approver ${named!.name}; ${needs} approval(s) needed; identity checks confirmed; request ${a.id}`, "Access");
      await t.notify(named!.id, `${me.name} asked you to approve an MFA reset for ${p.name} (ticket ${f.ticket}). It expires in ${MFA_RESET_TTL_H} hours.`);
      return ok({ id: a.id, needs });
    });
  });
  /** Offboards a person: at once for a non-privileged person, through a second admin or owner for a privileged one. */
  const offboard = wsRoute(h, "people", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "offboarding", "admin", "owner"));
    const pid = str(r.path[2], 100); if (pid === me.id) refuse("Segregation of duties: you cannot offboard yourself.");
    await stepUp(d, c);
    const rows = await activeMembers(d, me); const members = rows.map(asMember); // read before the unit of work (connGuard.ts)
    // owned controls and policies go to someone who can manage them: an admin or owner other than the person leaving
    const to = pickOne(members.filter((m) => ["admin", "owner"].includes(m.role) && m.id !== pid), r.body.transferToId, r.body.transferTo, "Transfer owned items to an admin or owner (not the person being offboarded).");
    const p = await tx(d, c, (t) => personOf(d, t, pid, rows));
    if (p.member && p.memberRole === "admin" && members.filter((m) => m.role === "admin").length <= 1) invalid("The last remaining admin cannot be offboarded.");
    if (privileged(p)) {
      return tx(d, c, async (t) => {
        if ((await pendingOf(t, ["offboard"])).some((a) => a.payload.personId === p.id)) invalid("An offboarding request is already pending for this person.");
        if (!members.some((m) => ["admin", "owner"].includes(m.role) && m.id !== me.id && m.id !== p.id)) invalid("No eligible second approver (not you, not the person being offboarded).");
        const a = await t.request({ kind: "offboard", title: `Offboard ${p.name} (privileged access)`, subject: p.name, needs: 1, approverRoles: ["admin", "owner"], forbid: [p.id], ttlMs: OFFBOARD_TTL_H * 3600_000,
          payload: { personId: p.id, person: p.name, member: p.member, transferToId: to!.id, transferTo: to!.name } });
        await t.audit("person.offboard.requested", `${p.name}, items → ${to!.name}; privileged access, second approver required; request ${a.id}`, "Access");
        return { status: 202, body: { pending: true, id: a.id } };
      });
    }
    const n = await tx(d, c, (t) => offboardIn(t, d, p, to, ""));
    if (p.member) await endSessions(d, p.id, me.tenantId, "Offboarded");
    return ok({ pending: false, revoked: n.revoked, ...(n.run ? { remaining: n.run.left, runId: n.run.id } : {}) });
  });
  /** Paging phase 1a (owner decision 7): the next run of an offboarding one run did not finish: at most OFFBOARD_RUN_MAX more items, as an
   *  admin or owner with a recently confirmed password. Items go to the run's recipient, or to another admin or owner named now (the first
   *  may have left meanwhile); never to the person who left. Audited each time; the run is Done when nothing is left. */
  const offboardContinue = wsRoute(h, "people", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "offboarding", "admin", "owner"));
    await stepUp(d, c);
    const members = await membersOf(d, me);
    return tx(d, c, async (t) => {
      const rec: Rec<OffboardRun> = (await t.get<OffboardRun>(OFFBOARD_RUN, str(r.path[3], 40))) ?? missing("Offboarding");
      const run = rec.data; if (run.status !== "Open") invalid("This offboarding is already finished.");
      if (run.personId === me.id) refuse("Segregation of duties: you cannot offboard yourself.");
      const to = pickOne(members.filter((m) => ["admin", "owner"].includes(m.role) && m.id !== run.personId), r.body.transferToId ?? run.transferToId, r.body.transferTo, "Transfer owned items to an admin or owner (not the person being offboarded).");
      const res = await offboardRecords(t, { id: run.personId, name: run.person }, to, `; continued by ${me.name} (${run.id}, run ${run.runs + 1})`);
      const left = res.left ?? NOTHING_LEFT;
      const next: OffboardRun = { ...run, runs: run.runs + 1, left, status: res.left ? "Open" : "Done", lastRunAt: t.now, lastRunBy: me.name, transferToId: to.id, transferTo: to.name };
      await t.update(OFFBOARD_RUN, rec.id, next, rec.version);
      await t.audit(res.left ? "person.offboard.continued" : "person.offboard.completed", `${run.person} (${run.id}), run ${next.runs} by ${me.name}; ${res.left ? `left: ${offboardLeftText(res.left)}` : "nothing left"}`, "Access", false, { record: null });
      return ok({ id: run.id, status: next.status, revoked: res.revoked, remaining: left });
    });
  });
  return { "GET ws/data/people": data, "POST ws/people/contractors": addContractor, "POST ws/people/:id/mfa-reset": mfaReset, "POST ws/people/:id/offboard": offboard,
    "POST ws/people/offboarding/:id/continue": offboardContinue };
}
/** Offboards inside the caller's unit of work: the records first, then the membership, which the directory ends in that same transaction
 *  (Db.within: one connection, committed together; the directory refuses the last admin, which rolls the whole change back; a membership
 *  already ended is passed over, so a retry carries on). Sessions end after the commit
 *  (and fail their membership check at the next request anyway). Returns the grants revoked and, when one run could not reach everything,
 *  the run record that keeps what is left (paging phase 1a): the membership ends in this first run whatever is left. */
export async function offboardIn(t: WsTx, d: Deps, p: { id: string; name: string; member: boolean }, to: { id: string; name: string }, note: string): Promise<{ revoked: number; run: OffboardRun | null }> {
  const a = t.actor;
  const res = await offboardRecords(t, p, to, note);
  let run: OffboardRun | null = null;
  if (res.left) {
    const id = `OB-${await t.next(OFFBOARD_RUN, 0)}`;
    run = { id, personId: p.id, person: p.name, member: p.member, transferToId: to.id, transferTo: to.name, status: "Open", startedBy: a.name, startedById: a.id, startedAt: t.now, runs: 1, left: res.left, lastRunAt: t.now, lastRunBy: a.name };
    await t.insert(OFFBOARD_RUN, id, run);
    await t.audit("person.offboard.partial", `${p.name} (${id}): one run changes at most ${OFFBOARD_RUN_MAX} items; left: ${offboardLeftText(res.left)}; an admin or owner continues it on People`, "Access", false, { record: null });
  }
  if (p.member) {
    const res = await d.dir.removeMember(a.tenantId, a.id, p.id, `Offboarded by ${a.name}`, t.now,
      { at: t.now, actor: a.name, actorId: a.id, tenantId: a.tenantId, action: "member.removed", target: `${p.name}: offboarded`, cat: "Access", space: "ws", ip: a.ip });
    if (res === "last-admin") throw new WsConflict("The last remaining admin cannot be offboarded.");
    // EDGE-20: a later request to join from the same mailbox is flagged to the admins for 12 months
    const prof = await d.store.profileById(p.id); if (prof) await recordMatch(d, a.tenantId, prof.email, "removed");
  }
  return { revoked: res.revoked, run };
}
/** The offboardings not finished yet, oldest first (admins and owners: the People module). */
export async function openOffboardings(t: WsTx) { return (await t.find<OffboardRun>(OFFBOARD_RUN, { status: "Open" }, { limit: 200 })).map((x) => x.data); }
