/* Workspace audit log: append-only, hash-chained (tamper-evident demo, NOT a security control). */
import seed from "@/data/wsAuditSeed.json";
import { nowStamp } from "./format";
import { appStore, bumpData } from "./store";
import { API_ON, roleOf } from "./rbac";

export interface WsEntry { seq: number; prev: string; hash: string; at: string; actor: string; action: string; target: string; cat: string; /** production (WS7): the entry's UTC instant; `at` is its UTC minute */ atMs?: number; /** WS1, production: the delegator's name when the actor acted by delegation (on_behalf_of) */ onBehalfOf?: string }
/** WS1: who the actor acted for by delegation ("X on behalf of Y"). Production: only the server's structured field (on_behalf_of), never the
 *  entry's words, which can quote a reason someone typed. The demonstration's entries have no such field: their own words "on behalf of <name>
 *  (delegation)" or "(on behalf of <name>, by delegation)". Null when the actor acted for themselves. */
export function onBehalfOfEntry(e: Pick<WsEntry, "target" | "onBehalfOf">): string | null {
  if (API_ON) return e.onBehalfOf || null;
  return /on behalf of ([^,()]+?)(?: \(delegation\)|, by delegation\))/.exec(e.target)?.[1] ?? null;
}
/** When an entry happened, for showing in the reader's zone: production's instant, else the demonstration's wall-clock minute in this browser. */
export function entryInstant(e: Pick<WsEntry, "at" | "atMs">): number | string {
  if (typeof e.atMs === "number") return e.atMs;
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(e.at); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : e.at;
}
const ZERO = "0".repeat(8);
export function hashStr(x: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < x.length; i++) { h ^= x.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}
const body = (e: { at: string; actor: string; action: string; target: string; cat: string }, prev: string, seq: number) =>
  [seq, e.at, e.actor, e.action, e.target, e.cat, prev].join("␟");

export const WS_AUDIT: WsEntry[] = [];
(function init() {
  if (API_ON) return; // production: the company's real log comes from the server (services/ws.ts)
  let prev = ZERO;
  (seed as unknown as { at: string; actor: string; action: string; target: string; cat: string }[]).forEach((e, i) => {
    const seq = i + 1;
    const entry = { seq, prev, ...e, hash: hashStr(body(e, prev, seq)) } as WsEntry;
    prev = entry.hash; WS_AUDIT.push(entry);
  });
})();
export const wsLastHash = () => (WS_AUDIT.length ? WS_AUDIT[WS_AUDIT.length - 1].hash : ZERO);
export function verifyWsChain(): boolean {
  let prev = ZERO;
  for (const e of WS_AUDIT) { if (e.prev !== prev || e.hash !== hashStr(body(e, prev, e.seq))) return false; prev = e.hash; }
  return true;
}
/** Current signed-in persona (prototype: ME). */
export function getMe() {
  const { role, who } = appStore.get(); const r = roleOf(role);
  if (API_ON && who) return { name: who, role: r.name, initials: who.split(/\s+/).map((x) => x[0] || "").join("").slice(0, 2).toUpperCase() };
  return { name: r.person, role: r.name, initials: r.initials };
}
/** `actor` overrides the signed-in person, only for events with nobody signed in (a password reset, a request to join). */
export function wsLog(action: string, target: string, cat?: string, actor?: string): WsEntry {
  const prev = wsLastHash(); const seq = WS_AUDIT.length + 1;
  const e = { at: nowStamp(), actor: actor || getMe().name, action, target, cat: cat || "System" };
  const entry = { seq, prev, ...e, hash: hashStr(body(e, prev, seq)) } as WsEntry;
  if (API_ON) return entry; // production: the server writes the company's audit log in the same transaction as the change
  WS_AUDIT.push(entry); bumpData(); return entry;
}
/** Canonical string that is hashed for a workspace entry (exported so the chain view can re-check each link). */
export const wsChainBody = body;
