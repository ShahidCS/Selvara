/* Server-only. Time zones for showing times (phase 2, WS7). Every time is stored and sent in UTC; screens show it in the reader's zone:
   their own choice (Your account), else the company's default (Team & Rules, company admins only), else the browser's. Both choices are
   IANA zone names, checked here (lib/rulesWs.ts validTimeZone); the company default is kept in the company's workspace records (no
   migration), the personal one with the person's other preferences (as the tour settings). Each change is audited with before and after.
   The zones are returned with the session (GET auth/session), so the first screen already uses them. */
import { validTimeZone } from "@/lib/rulesWs";
import type { Deps } from "../types";
import { invalid, ok, refuse, wsRoute, type WsHelpers } from "./common";
import type { Actor, WsTx } from "./store";

const KIND = "company-settings"; const ID = "time-zone";
interface CompanyZone { timeZone: string | null; changedBy: string; changedAt: number }
/** The company's default zone, or null (each reader's browser decides). */
export async function companyZoneIn(t: WsTx): Promise<string | null> { return validTimeZone((await t.get<CompanyZone>(KIND, ID))?.data.timeZone) ?? null; }
export const companyZone = (d: Deps, actor: Actor) => d.ws.tx(actor, d.now(), companyZoneIn);
/** A person's own zone, or null. Kept per person (not per company): the same person in two companies keeps one choice. */
export async function userZone(d: Deps, userId: string): Promise<string | null> { return validTimeZone(await d.store.kvGet<string>("time-zone", userId)) ?? null; }
/** The request's choice: a valid IANA zone, or null to clear it; anything else is refused (400). */
export function zoneOf(v: unknown): string | null {
  if (v === null || v === "") return null;
  const z = typeof v === "string" ? validTimeZone(v) : undefined; if (!z) invalid("Choose a time zone from the list.");
  return z!;
}

export function timeZoneRoutes(h: WsHelpers) {
  /** Any member: the company's default (the screens fall back to it). */
  const get = wsRoute(h, null, async (d, _r, c) => ok({ timeZone: await companyZone(d, c.actor) }));
  /** A company admin sets the default, or clears it (null), audited with before and after. */
  const set = wsRoute(h, null, async (d, r, c) => {
    refuse(c.actor.role === "admin" ? null : "Only a company admin can set the company's time zone.");
    const tz = zoneOf(r.body.timeZone);
    const before = await d.ws.tx(c.actor, d.now(), async (t) => {
      const rec = await t.get<CompanyZone>(KIND, ID); const was = validTimeZone(rec?.data.timeZone) ?? null;
      if (was === tz) return was;
      const data: CompanyZone = { timeZone: tz, changedBy: t.actor.name, changedAt: t.now };
      if (rec) await t.update(KIND, ID, data, rec.version); else await t.insert(KIND, ID, data);
      await t.audit("team.time_zone.changed", `${was ?? "each person's browser"} → ${tz ?? "each person's browser"}`, "Security", false, { record: null, changes: { timeZone: { from: was, to: tz } } });
      return was;
    });
    return ok({ timeZone: tz, before });
  });
  return { "GET ws/time-zone": get, "POST ws/time-zone": set };
}
