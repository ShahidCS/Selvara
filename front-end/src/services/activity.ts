/* A record's Activity and its created and modified stamps (phase 2, WS7). Production: GET /api/ws/activity/<kind>/<id> (and /before/<n>),
   served from the company's hash-chained audit log to the people who see the whole record (server/ws/activity.ts decides); the stamps come
   on each record as `_stamps`. The demonstration build reads its in-browser log the way the old History card did: entries whose target
   starts with the record id, with "on behalf of" taken from the entry's own words, and derives the stamps from the first and last of them. */
import { WS_AUDIT, type WsEntry } from "@/lib/audit";
import { activityKind, actionText, type ActivityEntry, type ActivityPage, type RecordStamps } from "@/lib/activity";
import { auditorEntry } from "@/lib/evidenceVersions";
import { getActor } from "@/lib/sod";
import { hiddenFromMe } from "./audits";
import { apiFetch, viaApi } from "./http";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The demonstration's entry time ("2026-11-28 14:09", this browser's wall clock) as an instant. */
export function demoInstant(at: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(at); if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]); return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}
/** The demonstration log's entries about a record (its id at the start of the target, and one of the kind's actions when the kind has them). */
export function demoEntries(kind: string, id: string, log: readonly WsEntry[] = WS_AUDIT): WsEntry[] {
  const re = new RegExp(`^${esc(id)}(?![\\w-])`); const k = activityKind(kind); const acts = k?.legacy ?? [];
  return log.filter((e) => re.test(e.target) && (!acts.length || acts.some((p) => e.action.startsWith(p)) || e.action.startsWith(`${kind}.`))).slice().reverse();
}
const demoView = (e: WsEntry): ActivityEntry => {
  const by = /on behalf of (.+?) \(delegation\)/.exec(e.target);
  return { n: e.seq, at: demoInstant(e.at) ?? e.at, actor: e.actor, onBehalfOf: by ? by[1] : null, action: e.action, text: actionText(e.action), detail: e.target, cat: e.cat, changes: [] };
};
const PAGE = 50;
/** One page of a record's Activity, newest first; `before` is the `next` of the page before. */
export function activityOf(kind: string, id: string, before: number | null = null): Promise<ActivityPage> {
  return viaApi<ActivityPage>(() => {
    const all = demoEntries(kind, id).filter((e) => (before == null || e.seq < before) && !(kind === "audit" && getActor().base === "auditor" && hiddenFromMe(id, e)))
      .map((e) => (getActor().base === "auditor" ? auditorEntry(kind, e) : e)).filter((e) => !!e).map(demoView); // BP-013: as the server leaves out
    const entries = all.slice(0, PAGE);
    return { kind, id, entries, next: all.length > PAGE ? entries[entries.length - 1].n : null };
  }, () => apiFetch<ActivityPage>(`/ws/activity/${encodeURIComponent(kind)}/${encodeURIComponent(id)}${before ? `/before/${before}` : ""}`));
}
/** A record's stamps: the server's (`_stamps` on the record), or in the demonstration the first and last log entries about it. */
export function stampsOf(kind: string, rec: { id?: unknown; _stamps?: unknown } | null | undefined, apiOn: boolean): RecordStamps | null {
  const s = rec?._stamps as RecordStamps | undefined;
  if (s && typeof s === "object" && typeof s.createdAt === "string") return s;
  if (apiOn || !rec?.id) return null;
  const es = demoEntries(kind, String(rec.id)).map((e) => (getActor().base === "auditor" ? auditorEntry(kind, e) : e)).filter((e) => !!e); if (!es.length) return null;
  const first = es[es.length - 1]; const last = es[0];
  const created = /\.(created|added|registered|imported|raised|drafted|requested)$/.test(first.action); // the demo log may not hold the creation
  return { ...(created ? { createdAt: demoInstant(first.at) ?? first.at, createdBy: first.actor } : {}), updatedAt: demoInstant(last.at) ?? last.at, updatedBy: last.actor };
}
