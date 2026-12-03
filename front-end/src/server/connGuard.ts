/* Server-only. One connection per unit of work. A unit of work (db.ts Db.tx, and the workspace store's d.ws.tx built on it) holds one pool
   connection from its first statement to its commit. A directory, platform, support or help desk call, or another unit of work, started
   from inside it asks the pool for a second connection while the first is held:
   - the pool is small (db.ts, max 3 a server instance), so two or three such requests at once wait for each other until the pool's
     time-out (5 s) and fail;
   - a second connection that writes to the same company's audit log waits for the chain lock the unit of work holds until it commits
     (migration 0024, audit_log_chain), which never happens while the unit of work waits for it: the statement time-out (8 s) ends it.
   So whatever a unit of work needs from the directory is read before it starts, or passed in; a directory write that belongs to the unit of
   work joins it (Db.within, same company and person: one connection, one transaction).

   This module marks the unit of work the current request runs (AsyncLocalStorage, per async call chain, so concurrent requests never see
   each other's). The in-memory stand-ins the server tests and the end-to-end API project use refuse a second connection loudly
   (SecondConnection), so a regression fails the tests; the database logs it (`db.connection.nested`). */
import { AsyncLocalStorage } from "node:async_hooks";

/** The unit of work the current async call chain runs: which pool holds its connection (`owner`; null for the stand-ins, which model one
 *  pool), what it is, and its request context. `joined`: work that joined it (Db.within), which writes as part of it. */
export interface Held { owner: object | null; what: string; tenantId: string | null; userId: string | null; joined?: boolean; /** the owner's own handle on the connection (Db: the transaction to join) */ handle?: unknown;
  /** The companies whose audit chain this unit of work locked by writing into their log, when it acts for none (the platform's: migration
   *  0010 platform_company_audit, 0024 audit_log_chain), held until it commits. Shared by the work that joins it. */
  chains?: Set<string> }
const held = new AsyncLocalStorage<Held>();

/** Runs `fn` as the unit of work `h` (the connection it holds is marked for everything `fn` awaits). */
export const holding = <T,>(h: Held, fn: () => Promise<T>): Promise<T> => held.run(h, fn);
/** The unit of work the current async call chain holds a connection for, if any. */
export const heldNow = (): Held | undefined => held.getStore();

/** A second pool connection was asked for while this async call chain already holds one. */
export class SecondConnection extends Error {
  constructor(public what: string, public inside: string) {
    super(`${what} asked for a second database connection inside ${inside}: read it before the unit of work, or pass it in (server/connGuard.ts).`);
    this.name = "SecondConnection";
  }
}
/** Refuses `what` when this async call chain holds a connection of `owner`'s pool (any, for the stand-ins). Work that joined the unit of
 *  work runs on its connection, so what it does inside is not refused. */
export function connectionFree(what: string, owner: object | null = null): void {
  const h = held.getStore();
  if (h && !h.joined && (owner === null || h.owner === null || h.owner === owner)) throw new SecondConnection(what, h.what);
}
/** Makes every method of a stand-in for a store on the pool (the directory, the platform, support, the help desk, CSP reports, the platform
 *  store) refuse to run inside a unit of work, as the real one would take a second connection; a method in `joins` (which joins it in the
 *  database, Db.within) runs as part of it when it acts for the same company and person (the arguments give them). Returns `obj`. */
export function guardStandIn<T extends object>(obj: T, label: string, joins: Record<string, (...args: never[]) => [string | null, string | null]> = {}, free: string[] = []): T {
  const proto = Object.getPrototypeOf(obj) as object;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const f = Object.getOwnPropertyDescriptor(proto, name)?.value as ((...a: unknown[]) => unknown) | undefined;
    if (name === "constructor" || typeof f !== "function" || free.includes(name)) continue;
    const join = joins[name] as ((...a: unknown[]) => [string | null, string | null]) | undefined;
    const guarded = join
      ? (...args: unknown[]) => { const [tenantId, userId] = join(...args); return joining(`${label}.${name}`, tenantId, userId, async () => f.apply(obj, args)); }
      : (...args: unknown[]) => { connectionFree(`${label}.${name}`); return f.apply(obj, args); };
    Object.defineProperty(obj, name, { configurable: true, writable: true, value: guarded });
  }
  return obj;
}
/** The stand-ins' model of Db.within: `fn` joins the unit of work this chain holds when it has the same company and person (else refused
 *  as a second connection), or runs on its own when none is held. */
export function joining<T>(what: string, tenantId: string | null, userId: string | null, fn: () => Promise<T>): Promise<T> {
  const h = held.getStore();
  if (!h) return fn();
  if (h.tenantId !== tenantId || h.userId !== userId) throw new SecondConnection(what, h.what);
  return held.run({ ...h, joined: true }, fn);
}
/** The stand-in's model of the audit chain's lock (migration 0024): an entry for the company whose unit of work is open in this chain, or
 *  whose log that unit of work already wrote into (`chains`), written from outside that unit of work (another connection, such as the
 *  store's REST client), waits for that unit of work to commit. */
export function chainFree(what: string, tenantId: string | null | undefined): void {
  const h = held.getStore();
  if (h && !h.joined && tenantId && (h.tenantId === tenantId || h.chains?.has(tenantId))) throw new SecondConnection(`${what} (an audit entry for the same company, written on another connection)`, h.what);
}
/** The stand-in's model of a platform unit of work writing into a company's log on its own connection (platform_company_audit): `fn` writes
 *  as part of it, and the unit of work holds that company's chain lock from then until it commits. Runs `fn` alone when none is held. */
export async function ownChain<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const h = held.getStore();
  if (!h) return fn();
  const out = await held.run({ ...h, joined: true }, fn);
  h.chains?.add(tenantId); return out;
}
