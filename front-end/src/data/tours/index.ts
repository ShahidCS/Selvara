/* Every module's guided tour (bubble walkthrough), by sidebar group. The shell starts a module's tour by itself according to the person's
   preference (lib/tours.ts) and plays it again from Help › "Take the tour of this page" in the header. A tour can have a variant per role
   group (types.ts TourAudience); `tourFor` picks the one for the person's role, or the general tour. */
import type { ModuleTour, TourAudience, TourStep, TourVariant, Tours } from "./types";
import { TOURS as CORE } from "./ws-core";
import { TOURS as ASSURANCE } from "./ws-assurance";
import { TOURS as TRUST } from "./ws-trust";
import { TOURS as SETTINGS } from "./ws-settings";
import { TOURS as ADMIN } from "./admin";
import { TOURS as PERSONAL } from "./personal";
import { VARIANTS as CONTRIBUTE } from "./variants/contribute";
import { VARIANTS as READONLY } from "./variants/readonly";
import { VARIANTS as VENDOR } from "./variants/vendor";
import { VARIANTS as BILLING } from "./variants/billing";
import { VARIANTS as SUPPORT } from "./variants/support";

export type { ModuleTour, TourAudience, TourStep, TourVariant, Tours } from "./types";
export { TOUR_AUDIENCES } from "./types";
const GENERAL: Tours = { ...CORE, ...ASSURANCE, ...TRUST, ...SETTINGS, ...ADMIN, ...PERSONAL };
/** Role-group variants, one file per group (variants/*.ts); `manage` and `super` see the general tours, which are written for them. */
const BY_GROUP: [TourAudience, Record<string, TourVariant>][] = [["contribute", CONTRIBUTE], ["readonly", READONLY], ["vendor", VENDOR], ["billing", BILLING], ["support", SUPPORT]];
export const MODULE_TOURS: Tours = Object.fromEntries(Object.entries(GENERAL).map(([mod, t]) => {
  const variants = { ...t.variants };
  for (const [aud, set] of BY_GROUP) if (Object.hasOwn(set, mod)) variants[aud] = set[mod];
  return [mod, Object.keys(variants).length ? { ...t, variants } : t];
}));
/** Variant entries naming a module that has no tour (a typo): the content test lists them, they must be none. */
export const STRAY_VARIANTS: string[] = BY_GROUP.flatMap(([aud, set]) => Object.keys(set).filter((m) => !Object.hasOwn(GENERAL, m)).map((m) => `${m}.${aud}`));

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
  const base = role?.replace(/\d+$/, "") ?? ""; const mine = (steps: TourStep[]) => steps.some((s) => s.roles) ? steps.filter((s) => !s.roles || s.roles.includes(base)) : steps;
  return v ? { key: `${mod}.${a}`, version: v.version, title: v.title ?? t.title, steps: mine(v.steps) } : { key: mod, version: t.version, title: t.title, steps: mine(t.steps) };
}
