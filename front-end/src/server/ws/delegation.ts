/* Server-only. Delegation of a named approver slot (production programme group 2; SOD_MATRIX section 9; inventory group 2, section 0.6). An
   admin or owner hands their named-approver slot to another active admin or owner for 1 to 14 days, with a reason; one live delegation per
   person, no loops, no chains. The delegate counts only where the delegator is the named approver, never where the delegator raised the
   request or is excluded from it, and keeps every exclusion of their own. People are compared by user id.
   WS1 (owner decision D10):
   - Creating, extending and ending a delegation each need a fresh step-up for exactly that action (server/stepup.ts consumeStepUp, purposes
     DELEGATION_STEP_UP): without one the answer is 403 with code STEP_UP_REQUIRED and nothing changes. The request itself is checked first
     (for a new delegation every rule, one live delegation and no loop included), so a step-up is never spent on a request that cannot pass,
     and every check runs again inside the unit of work.
   - Extending: only the delegator, by whole days, with a reason, and never past DELEGATION_MAX_DAYS from the delegation's start.
   - The delegate and every other active admin or owner of the company are told in the app (a link to Your account › Out of office &
     delegation) and by email (names, the end time and the link only) when a delegation starts, is extended, ends or runs out. The expiry is
     told once, after the unit of work that recorded it has committed (the notified flag is set in its own unit of work).
   - Every change is audited with its record (kind delegation) and the values before and after (the store's tracker).
   - A delegation stands only while both people are active company admins or owners: it ends with the role, however that changes (the role
     change itself through endLostDelegations; anything else at the next sweep), and until then decides nothing and is not extended.
   Paging phase 1b: every rule and sweep reads the delegations it needs with targeted reads (by id, by the people concerned and the time, or
   only those due), never from a list cut at the store's limit. */
import { DELEGATION_PATH, DELEGATION_STEP_UP, DELEGATION_STEP_UP_MSG, delegationBlock, delegationExtendBlock, delegationLostText, delegationRecipients, holdsDelegation, roleBlock, type DelegationStepUp } from "@/lib/rulesWs";
import { STEP_UP_FAILED_MSG, STEP_UP_REQUIRED } from "@/lib/exportPolicy";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import { consumeStepUp } from "../stepup";
import { sha256Hex } from "../crypto";
import { logFailure, logSecurityEvent } from "../errors";
import { sendMail, type DelegationEvent, type Template } from "../mail";
import { EXPIRED_TOLD_MS, invalid, missing, ok, onCommitted, pickOne, refuse, str, sweepDue, txt, wsRoute, type WsHelpers } from "./common";
import { cmpC, WsConflict, type Actor, type Rec, type WsTx } from "./store";

export interface Delegation {
  id: string; from: string; fromId: string; to: string; toId: string; reason: string; createdAt: number; until: number; revokedAt?: number; revokedBy?: string; endedLogged?: boolean;
  /** WS1: who ended it (user id) */ revokedById?: string;
  /** WS1: each extension, oldest first: when, by how many days, why, and the end before and after */ extensions?: { at: number; days: number; reason: string; from: number; to: number }[];
  /** WS1: the expiry was told to the delegate and the company's admins and owners */ expiryNotified?: boolean;
  /** the ids whose email about the expiry the hourly job still has to send (scheduler.ts delegationMails) */ mailTo?: string[];
}
const DAY = 86400_000;
const live = (x: Delegation, now: number) => !x.revokedAt && x.until > now;
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const record = (id: string) => ({ record: { kind: "delegation", id } });

interface Person { id: string; name: string; role: string; email: string }
/** The company's active members, with their role and email address (for the notices and emails). */
async function peopleOf(d: Deps, a: Actor): Promise<Person[]> {
  return (await d.dir.members(a.tenantId, a.id, "Active")).map((m) => ({ id: m.userId, name: m.person, role: m.role, email: m.email }));
}
/** The in-app notice for one person: names and the end time; "you" and "your" for the delegate and the delegator. */
function noticeText(ev: DelegationEvent, x: Delegation, p: { id: string }, by: string): string {
  const to = p.id === x.toId ? "you" : x.to; const whose = p.id === x.fromId ? "your" : `${x.from}'s`;
  if (ev === "created") return `${x.from} delegated their approvals to ${to} until ${utc(x.until)}.`;
  if (ev === "extended") return `${x.from} extended the delegation of their approvals to ${to} until ${utc(x.until)}.`;
  if (ev === "ended") return `${by} ended the delegation of ${whose} approvals to ${to}.`;
  return `The delegation of ${whose} approvals to ${to} ran out at ${utc(x.until)}.`;
}
/** When the event's period ends: the new end, or when it was ended. */
const endOf = (ev: DelegationEvent, x: Delegation) => (ev === "ended" ? x.revokedAt ?? x.until : x.until);
/** Tells the delegate and every other admin or owner in the app, inside the unit of work (sent once it commits). */
async function notifyAll(t: WsTx, ev: DelegationEvent, x: Delegation, people: Person[], actorId: string | null, by: string) {
  for (const p of delegationRecipients(people, x, actorId)) await t.notify(p.id, noticeText(ev, x, p, by), DELEGATION_PATH);
}
/** The email about an event of a delegation: the two names, the end time and the link. */
export const delegationMail = (origin: string, ev: DelegationEvent, x: Delegation): Template => ({ t: "delegation", event: ev, from: x.from, to: x.to, until: utc(endOf(ev, x)), link: `${origin}${DELEGATION_PATH}` });
/** The same people by email, after the change committed: the two names, the end time and the link. A failure never undoes the change. */
async function mailAll(d: Deps, a: Actor, ev: DelegationEvent, x: Delegation, people: Person[], actorId: string | null) {
  for (const p of delegationRecipients(people, x, actorId)) {
    if (!p.email) continue;
    await sendMail(d, p.email, delegationMail(d.site.origin, ev, x), { tenantId: a.tenantId, actor: actorId ? a.name : "System", ip: actorId ? a.ip : "system" }).catch(() => undefined);
  }
}

/** Live delegations (not revoked, not run out) in a where: paging phase 1b reads them by these fields, never from a capped list. */
const LIVE = (now: number) => ({ revokedAt: null, until: { gt: now } }) as const;
/** Ends one live delegation because of `person`, a side of it: recorded, and the other side is told (the person is not). `by` completes the
 *  entry, `because` the notice; `system`: nobody here decided it (a sweep), so the entry names the system. */
export async function endDelegation(t: WsTx, r: Rec<Delegation>, personId: string, by: string, because: string, system = false) {
  const x = r.data; x.revokedAt = t.now; x.revokedBy = system ? "System" : t.actor.name; x.endedLogged = true; await t.update("delegation", r.id, x, r.version);
  await t.audit("delegation.revoked", `${r.id}: ${x.from} → ${x.to}, ${by}`, "Approval", system, record(r.id));
  const other = x.fromId === personId ? x.toId : x.fromId;
  await t.notify(other, other === x.toId ? `The delegation of ${x.from}'s approvals to you ended: ${because}.` : `The delegation of your approvals to ${x.to} ended: ${because}.`, DELEGATION_PATH);
}
/** Ends the live delegations among `rows` whose delegator or delegate is no longer an active company admin or owner. */
async function endLost(t: WsTx, rows: Rec<Delegation>[], system = false) {
  const all = rows.filter((r) => live(r.data, t.now)); if (!all.length) return;
  const roles = await t.activeRoles(all.flatMap((r) => [r.data.fromId, r.data.toId]));
  for (const r of all) { const p = lostSide(r.data, roles); if (p) await endDelegation(t, r, p.id, `ended: ${delegationLostText(p.name)}`, delegationLostText(p.name), system); }
}
const lostSide = (x: Delegation, roles: Map<string, string>) => (!holdsDelegation(roles.get(x.fromId)) ? { id: x.fromId, name: x.from } : !holdsDelegation(roles.get(x.toId)) ? { id: x.toId, name: x.to } : null);
/** After a person's role changed (null: the request does not say whose): their delegations, both ways, end with it. The role change has committed, so a failure here is logged and
 *  left to the next sweep (a lost delegation decides nothing meanwhile). */
export async function endLostDelegations(d: Deps, a: Actor, userId: string | null): Promise<void> {
  try {
    await d.ws.tx(a, d.now(), async (t) => {
      for (const where of userId ? [{ fromId: userId }, { toId: userId }] : [{}]) await endLost(t, await t.find<Delegation>("delegation", { ...where, ...LIVE(t.now) }));
    });
  } catch (e) { logFailure("delegations after a role change", e); }
}
/** Records, once each, delegations that ran out. Paging phase 1b: only those due (not revoked, not recorded, run out) are read, oldest first;
 *  one request records at most SWEEP_MAX of them and the next continues (a delegation that ran out is never live, recorded or not). Each
 *  expiry is audited with the delegation as its record: WS1 tells exactly those delegations after this unit of work commits (tellExpiries).
 *  `job`: the hourly job records them, and nobody's request follows it: the people are told here, in the same unit of work, and `mailTo`
 *  names those the job emails. One that ran out long before is only recorded. */
export async function sweepDelegations(t: WsTx, job?: { people: Person[] }) {
  await endLost(t, await t.find<Delegation>("delegation", LIVE(t.now)), true);
  return sweepDue<Delegation>(t, "delegation", { revokedAt: null, endedLogged: false, until: { lte: t.now } }, async (r) => {
    const x = r.data;
    if (x.revokedAt || x.endedLogged || !(x.until <= t.now)) return false;
    x.endedLogged = true; const tells = !!job && t.now - x.until <= EXPIRED_TOLD_MS; if (job) x.expiryNotified = true;
    if (tells) x.mailTo = delegationRecipients(job.people, x, null).map((p) => p.id);
    await t.update("delegation", r.id, x, r.version); if (tells) await notifyAll(t, "expired", x, job.people, null, "System");
    await t.audit("delegation.expired", `${r.id}: ${x.from} → ${x.to}, ran out at ${utc(x.until)}`, "Approval", true, record(r.id));
    return true;
  });
}
/** WS1: after a change that recorded expiries has committed, exactly those delegations (the records of its committed `delegation.expired`
 *  entries, at most SWEEP_MAX a request) are told, in the app and by email, once: each is read by its id, the flag is set in the same unit of
 *  work as the notices, and a delegation another request is already telling is left to it. */
async function tellExpiries(d: Deps, a: Actor) {
  const ids = [...new Set((a.committed ?? []).filter((e) => e.action === "delegation.expired" && e.recordKind === "delegation" && e.recordId).map((e) => e.recordId!))];
  if (!ids.length) return;
  const people = await peopleOf(d, a);
  let told: Delegation[] = [];
  try {
    told = await d.ws.tx(a, d.now(), async (t) => {
      const out: Delegation[] = [];
      for (const r of await t.getMany<Delegation>("delegation", ids)) { // the targeted read: by id, only those recorded
        const x = r.data; if (x.revokedAt || !x.endedLogged || x.expiryNotified || x.until > t.now) continue;
        x.expiryNotified = true; await t.update("delegation", r.id, x, r.version);
        await notifyAll(t, "expired", x, people, null, "System"); out.push(x);
      }
      return out;
    });
  } catch (e) { if (e instanceof WsConflict) return; throw e; }
  for (const x of told) await mailAll(d, a, "expired", x, people, null);
}
onCommitted(tellExpiries);

/** True when the actor may act as the named approver `namedId`: they are that person, or hold a live delegation from them (and the request was
 *  neither raised by nor excludes the delegator). Returns the delegator's name when acting by delegation. No chains: only a delegation FROM the
 *  named person counts, so a slot someone received is never passed on by a delegation of their own. */
export async function actsAs(t: WsTx, actor: Actor, namedId: string | null | undefined, conflict: { requestedBy?: string; forbid?: string[] } = {}): Promise<{ ok: boolean; onBehalfOf: string | null; /** WS7: the delegator's user id, for the entry's on_behalf_of */ onBehalfOfId?: string | null }> {
  if (!namedId) return { ok: false, onBehalfOf: null };
  if (actor.id === namedId) return { ok: true, onBehalfOf: null };
  if (!["admin", "owner"].includes(actor.role)) return { ok: false, onBehalfOf: null };
  if (conflict.requestedBy === namedId || (conflict.forbid ?? []).includes(namedId)) return { ok: false, onBehalfOf: null };
  // paging phase 1b: this pair's live delegations, read by the people and the time (one live delegation per person: at most a few)
  const d = (await t.find<Delegation>("delegation", { fromId: namedId, toId: actor.id, ...LIVE(t.now) })).map((x) => x.data).find((x) => live(x, t.now));
  if (d && !holdsDelegation((await t.activeRoles([namedId])).get(namedId))) return { ok: false, onBehalfOf: null }; // the delegator could not decide it themselves
  return d ? { ok: true, onBehalfOf: d.from, onBehalfOfId: d.fromId } : { ok: false, onBehalfOf: null };
}
/** The delegations the person gave or received (Your account › Out of office & delegation, and the banners), with whether each is live: every
 *  one, read by the person (paging phase 1b), oldest first as before. */
export async function delegationsOf(t: WsTx, userId: string) {
  const all = new Map<string, { created: string; x: Delegation }>();
  for (const where of [{ fromId: userId }, { toId: userId }]) await t.scan<Delegation>("delegation", where, (b) => { for (const r of b) all.set(r.id, { created: r.stamps?.createdAt ?? "", x: r.data }); });
  return [...all.entries()].sort(([a, x], [b, y]) => (x.created < y.created ? -1 : x.created > y.created ? 1 : cmpC(a, b))).map(([, { x }]) => ({ ...x, mailTo: undefined, live: live(x, t.now) }));
}

/** WS1: null when the request carries a step-up token for exactly this action, issued to this session and person (it is used up either way);
 *  otherwise the 403 answer with STEP_UP_REQUIRED, and nothing changes. */
async function stepUpGate(d: Deps, r: Req, c: Ctx & { actor: Actor }, purpose: DelegationStepUp): Promise<Res | null> {
  if (await consumeStepUp(d, c, purpose, r.body.stepUp, sha256Hex)) return null;
  logSecurityEvent({ event: "delegation.step_up.required", route: r.route ?? "", status: 403, ip: r.ip, userId: c.actor.id }, d.now());
  return { status: 403, body: { error: r.body.stepUp ? STEP_UP_FAILED_MSG : DELEGATION_STEP_UP_MSG, code: STEP_UP_REQUIRED } };
}
/** A rule's refusal as the answer: a segregation-of-duties or permission refusal is 403, anything else 400. */
const stop = (why: string | null) => { if (!why) return; if (why.startsWith("Segregation") || why.startsWith("Not permitted") || why.startsWith("Only")) refuse(why); invalid(why); };

export function delegationRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const read = (d: Deps, c: { actor: Actor }, id: string) => tx(d, c, async (t) => (await t.get<Delegation>("delegation", id))?.data ?? null);

  const create = wsRoute(h, "me", async (d, r, c) => {
    const me = c.actor; const days = Number(r.body.days); const reason = txt(r.body.reason, 300);
    refuse(roleBlock(me.role, "delegating approvals", "admin", "owner"));
    const people = await peopleOf(d, me);
    const to = r.body.toId || r.body.to ? pickOne(people, r.body.toId, r.body.to, "Choose another admin or owner.") : null;
    /* Every rule of a new delegation (SOD_MATRIX section 9), one set: the role, an eligible delegate (another active admin or owner), not
       oneself, 1 to 14 whole days, a reason of at least 10 characters, then (paging phase 1b, read by the people and the time with targeted
       reads, never from a capped list) one live outgoing delegation per person and no loop. No chains is actsAs' rule. */
    const form = { role: me.role, toRole: to?.role ?? null, self: to?.id === me.id, days, reason };
    const rules = async (t: WsTx) => {
      const liveOf = async (where: { fromId: string; toId?: string }) => { // one whose other side lost the role no longer counts: the sweep below ends it
        const all = (await t.find<Delegation>("delegation", { ...where, ...LIVE(t.now) })).map((x) => x.data).filter((x) => live(x, t.now)); if (!all.length) return false;
        const roles = await t.activeRoles(all.flatMap((x) => [x.fromId, x.toId])); return all.some((x) => !lostSide(x, roles));
      };
      return delegationBlock({ ...form, live: false, loop: false })
        || delegationBlock({ ...form, live: await liveOf({ fromId: me.id }), loop: !!to && (await liveOf({ fromId: to.id, toId: me.id })) });
    };
    stop(await tx(d, c, rules)); // before a step-up is spent on the request
    const gate = await stepUpGate(d, r, c, DELEGATION_STEP_UP.create); if (gate) return gate;
    const x = await tx(d, c, async (t) => {
      await sweepDelegations(t);
      stop(await rules(t)); // every rule again, inside the unit of work
      const id = `DG-${await t.next("delegation", 100)}`; const until = t.now + days * DAY;
      const x: Delegation = { id, from: me.name, fromId: me.id, to: to!.name, toId: to!.id, reason, createdAt: t.now, until };
      await t.insert("delegation", id, x);
      await t.audit("delegation.created", `${id}: ${me.name} → ${to!.name} until ${utc(until)}; reason: ${reason}`, "Approval", false, record(id));
      await notifyAll(t, "created", x, people, me.id, me.name);
      return x;
    });
    await mailAll(d, me, "created", x, people, me.id);
    return ok({ ...x, live: true });
  });

  /** WS1: the delegator adds whole days, with a reason, within DELEGATION_MAX_DAYS of the start. */
  const extend = wsRoute(h, "me", async (d, r, c) => {
    const me = c.actor; const id = str(r.path[2], 40); const days = Number(r.body.days); const reason = txt(r.body.reason, 300);
    refuse(roleBlock(me.role, "extending a delegation", "admin", "owner"));
    const check = async (t: WsTx, x: Delegation) => delegationExtendBlock({ isFrom: x.fromId === me.id, live: live(x, t.now), lost: lostSide(x, await t.activeRoles([x.fromId, x.toId]))?.name, createdAt: x.createdAt, until: x.until, days, reason });
    stop(await tx(d, c, async (t) => check(t, (await t.get<Delegation>("delegation", id))?.data ?? missing("Delegation"))));
    const gate = await stepUpGate(d, r, c, DELEGATION_STEP_UP.extend); if (gate) return gate;
    const people = await peopleOf(d, me);
    const x = await tx(d, c, async (t) => {
      await sweepDelegations(t);
      const rec = (await t.get<Delegation>("delegation", id)) ?? missing("Delegation"); const x = rec.data;
      stop(await check(t, x));
      const before = x.until; x.until = before + days * DAY; x.extensions = [...(x.extensions ?? []), { at: t.now, days, reason, from: before, to: x.until }];
      await t.update("delegation", id, x, rec.version);
      await t.audit("delegation.extended", `${id}: ${x.from} → ${x.to} until ${utc(x.until)} (was ${utc(before)}), ${days} day${days === 1 ? "" : "s"} added; reason: ${reason}`, "Approval", false, record(id));
      await notifyAll(t, "extended", x, people, me.id, me.name);
      return x;
    });
    await mailAll(d, me, "extended", x, people, me.id);
    return ok({ ...x, live: true });
  });

  /** The delegator ends it at any time; a company admin may end anyone's (a safety valve). */
  const revoke = wsRoute(h, "me", async (d, r, c) => {
    const me = c.actor; const id = str(r.path[2], 40);
    const check = (x: Delegation, now: number) => (!live(x, now) ? "That delegation has already ended." : x.fromId !== me.id && me.role !== "admin" ? "Only the person who delegated, or a company admin, can end it." : null);
    const cur = (await read(d, c, id)) ?? missing("Delegation");
    stop(check(cur, d.now()));
    const gate = await stepUpGate(d, r, c, DELEGATION_STEP_UP.end); if (gate) return gate;
    const people = await peopleOf(d, me);
    const x = await tx(d, c, async (t) => {
      const rec = (await t.get<Delegation>("delegation", id)) ?? missing("Delegation"); const x = rec.data;
      stop(check(x, t.now));
      x.revokedAt = t.now; x.revokedBy = me.name; x.revokedById = me.id; x.endedLogged = true;
      await t.update("delegation", id, x, rec.version);
      await t.audit("delegation.revoked", `${id}: ${x.from} → ${x.to}, ended by ${me.name}`, "Approval", false, record(id));
      await notifyAll(t, "ended", x, people, me.id, me.name);
      return x;
    });
    await mailAll(d, me, "ended", x, people, me.id);
    return ok({ ...x, live: false });
  });
  return { "POST ws/delegations": create, "POST ws/delegations/:id/extend": extend, "POST ws/delegations/:id/revoke": revoke };
}
