/* Every module's guided tour (bubble walkthrough), by sidebar group. The shell starts a module's tour by itself according to the person's
   preference (lib/tours.ts) and plays it again from Help › "Take the tour of this page" in the header. A tour can have a variant per role
   group (types.ts TourAudience); `tourFor` picks the one for the person's role, or the general tour. */
import type { ModuleTour, TourAudience, TourStep, Tours } from "./types";
import { TOURS as CORE } from "./ws-core";
import { TOURS as ASSURANCE } from "./ws-assurance";
import { TOURS as TRUST } from "./ws-trust";
import { TOURS as SETTINGS } from "./ws-settings";
import { TOURS as ADMIN } from "./admin";
import { TOURS as PERSONAL } from "./personal";

export type { ModuleTour, TourAudience, TourStep, TourVariant, Tours } from "./types";
export { TOUR_AUDIENCES } from "./types";
export const MODULE_TOURS: Tours = { ...CORE, ...ASSURANCE, ...TRUST, ...SETTINGS, ...ADMIN, ...PERSONAL };

const AUDIENCE: Readonly<Record<string, TourAudience>> = {
  admin: "manage", owner: "manage", analyst: "contribute", employee: "contribute", viewer: "readonly", auditor: "readonly",
  vendor: "vendor", billing: "billing", super: "super", support: "support",
};
/** The role group a role's tours are written for (demonstration personas such as `admin2` count as their base role); null: none. */
export const audienceOf = (role: string | null | undefined): TourAudience | null => {
  const base = role?.replace(/\d+$/, ""); return base && Object.hasOwn(AUDIENCE, base) ? AUDIENCE[base] : null;
};

/** The tour `role` sees in `mod`: its group's variant when there is one, else the module's general tour. `key` is what "seen" is
 *  remembered under (lib/tours.ts): the module, or `<module>.<group>` for a variant, so a new role's tour starts by itself once. */
export function tourFor(mod: string, role: string | null | undefined): { key: string; version: number; title: string; steps: TourStep[] } | null {
  const t: ModuleTour | undefined = Object.hasOwn(MODULE_TOURS, mod) ? MODULE_TOURS[mod] : undefined; if (!t) return null;
  const a = audienceOf(role); const v = a ? t.variants?.[a] : undefined;
  return v ? { key: `${mod}.${a}`, version: v.version, title: v.title ?? t.title, steps: v.steps } : { key: mod, version: t.version, title: t.title, steps: t.steps };
}
