/* Server-only. Delegation of a named approver slot (production programme group 2; SOD_MATRIX section 9; inventory group 2, section 0.6). An
   admin or owner hands their named-approver slot to another admin or owner for 1 to 14 days, with a reason; one live delegation per person, no
   loops, no chains. The delegate counts only where the delegator is the named approver, never where the delegator raised the request or is
   excluded from it, and keeps every exclusion of their own. People are compared by user id. */
import { delegationBlock } from "@/lib/rulesWs";
import type { Deps } from "../types";
import { invalid, membersOf, missing, ok, pickOne, refuse, str, sweepDue, txt, wsRoute, type WsHelpers } from "./common";
import { cmpC, type Actor, type WsTx } from "./store";

export interface Delegation { id: string; from: string; fromId: string; to: string; toId: string; reason: string; createdAt: number; until: number; revokedAt?: number; revokedBy?: string; endedLogged?: boolean }
const live = (x: Delegation, now: number) => !x.revokedAt && x.until > now;
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Live delegations (not revoked, not run out) in a where: paging phase 1b reads them by these fields, never from a capped list. */
const LIVE = (now: number) => ({ revokedAt: null, until: { gt: now } }) as const;
/** Records, once each, delegations that ran out. Paging phase 1b: only those due (not revoked, not recorded, run out) are read, oldest first;
 *  one request records at most SWEEP_MAX of them and the next continues (a delegation that ran out is never live, recorded or not). */
export async function sweepDelegations(t: WsTx) {
  return sweepDue<Delegation>(t, "delegation", { revokedAt: null, endedLogged: false, until: { lte: t.now } }, async (r) => {
    const x = r.data;
    if (x.revokedAt || x.endedLogged || !(x.until <= t.now)) return false;
    x.endedLogged = true; await t.update("delegation", r.id, x, r.version); await t.audit("delegation.expired", `${x.from} → ${x.to}`, "Approval", true);
    return true;
  });
}
/** True when the actor may act as the named approver `namedId`: they are that person, or hold a live delegation from them (and the request was
 *  neither raised by nor excludes the delegator). Returns the delegator's name when acting by delegation. */
export async function actsAs(t: WsTx, actor: Actor, namedId: string | null | undefined, conflict: { requestedBy?: string; forbid?: string[] } = {}): Promise<{ ok: boolean; onBehalfOf: string | null; /** WS7: the delegator's user id, for the entry's on_behalf_of */ onBehalfOfId?: string | null }> {
  if (!namedId) return { ok: false, onBehalfOf: null };
  if (actor.id === namedId) return { ok: true, onBehalfOf: null };
  if (!["admin", "owner"].includes(actor.role)) return { ok: false, onBehalfOf: null };
  if (conflict.requestedBy === namedId || (conflict.forbid ?? []).includes(namedId)) return { ok: false, onBehalfOf: null };
  // paging phase 1b: this pair's live delegations, read by the people and the time (one live delegation per person: at most a few)
  const d = (await t.find<Delegation>("delegation", { fromId: namedId, toId: actor.id, ...LIVE(t.now) })).map((x) => x.data).find((x) => live(x, t.now));
  return d ? { ok: true, onBehalfOf: d.from, onBehalfOfId: d.fromId } : { ok: false, onBehalfOf: null };
}
/** The delegations the person gave or received (for My Work, Delegation tab), with whether each is live: every one, read by the person
 *  (paging phase 1b), oldest first as before. */
export async function delegationsOf(t: WsTx, userId: string) {
  const all = new Map<string, { created: string; x: Delegation }>();
  for (const where of [{ fromId: userId }, { toId: userId }]) await t.scan<Delegation>("delegation", where, (b) => { for (const r of b) all.set(r.id, { created: r.stamps?.createdAt ?? "", x: r.data }); });
  return [...all.entries()].sort(([a, x], [b, y]) => (x.created < y.created ? -1 : x.created > y.created ? 1 : cmpC(a, b))).map(([, { x }]) => ({ ...x, live: live(x, t.now) }));
}

export function delegationRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const create = wsRoute(h, "me", async (d, r, c) => {
    const me = c.actor; const days = Number(r.body.days); const reason = txt(r.body.reason, 300);
    const ms = await membersOf(d, me);
    const to = r.body.toId || r.body.to ? pickOne(ms, r.body.toId, r.body.to, "Choose another admin or owner.") : null;
    return tx(d, c, async (t) => {
      await sweepDelegations(t);
      // paging phase 1b: one live delegation per person and no loops, read by the people and the time (every delegation, not the oldest 5,000)
      const liveOf = async (where: { fromId: string; toId?: string }) => (await t.find<Delegation>("delegation", { ...where, ...LIVE(t.now) })).some((x) => live(x.data, t.now));
      const why = delegationBlock({ role: me.role, toRole: to?.role ?? null, self: to?.id === me.id, days, reason, live: await liveOf({ fromId: me.id }),
        loop: !!to && (await liveOf({ fromId: to.id, toId: me.id })) });
      if (why) { if (why.startsWith("Segregation") || why.startsWith("Not permitted")) refuse(why); invalid(why); }
      const id = `DG-${await t.next("delegation", 100)}`; const until = t.now + days * 86400_000;
      const x: Delegation = { id, from: me.name, fromId: me.id, to: to!.name, toId: to!.id, reason, createdAt: t.now, until };
      await t.insert("delegation", id, x);
      await t.audit("delegation.created", `${id}: ${me.name} → ${to!.name} until ${utc(until)}; reason: ${reason}`, "Approval");
      await t.notify(to!.id, `${me.name} delegated their approvals to you until ${utc(until)}: ${reason}`);
      return ok({ ...x, live: true });
    });
  });
  const revoke = wsRoute(h, "me", async (d, r, c) => tx(d, c, async (t) => {
    const id = str(r.path[2], 40); const rec = (await t.get<Delegation>("delegation", id)) ?? missing("Delegation");
    const x = rec.data;
    if (!live(x, t.now)) invalid("That delegation has already ended.");
    if (x.fromId !== c.actor.id && c.actor.role !== "admin") refuse("Only the person who delegated, or a company admin, can end it.");
    x.revokedAt = t.now; x.revokedBy = c.actor.name; x.endedLogged = true;
    await t.update("delegation", id, x, rec.version);
    await t.audit("delegation.revoked", `${id}: ${x.from} → ${x.to}, ended by ${c.actor.name}`, "Approval");
    return ok({ ...x, live: false });
  }));
  return { "POST ws/delegations": create, "POST ws/delegations/:id/revoke": revoke };
}
