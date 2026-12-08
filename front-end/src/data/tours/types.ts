/* A module's guided tour: short steps, each pointing at one part of the page. */
export interface TourStep {
  /** CSS selector of the element the bubble points at. A step whose element is not on the page (another role, an empty list) is skipped;
   *  no selector: the bubble is centred (an introduction or a closing note). Prefer `[data-tour="…"]` hooks in the module's markup. */
  target?: string;
  title: string;
  body: string;
  /** Only for these roles (base role ids, as in data/roles.json), within a variant written for a group of roles; absent: everyone who
   *  gets the tour. For a note that concerns one role of the group, such as a Member's update path in the contribute group's My Work. */
  roles?: readonly string[];
}
/** Who a tour variant is written for (owner decision 2026-12-07: grouped variants). Workspace: `manage` (Company Admin, Owner),
 *  `contribute` (Risk Analyst, Member), `readonly` (Viewer, Auditor), `vendor` (Vendor), `billing` (Billing admin). Admin Console: `super`
 *  (Platform Super Admin), `support` (Platform Support). A role without a variant for a module sees the module's general tour. */
export type TourAudience = "manage" | "contribute" | "readonly" | "vendor" | "billing" | "super" | "support";
export const TOUR_AUDIENCES: readonly TourAudience[] = ["manage", "contribute", "readonly", "vendor", "billing", "super", "support"];
/** A role group's own tour of a module. `version`: as the module tour's, for this variant alone. */
export interface TourVariant { version: number; title?: string; steps: TourStep[] }
/** `version`: raise it whenever the steps change in a way people should see again ("Again after updates"). */
export interface ModuleTour { version: number; title: string; steps: TourStep[]; variants?: Partial<Record<TourAudience, TourVariant>> }
export type Tours = Record<string, ModuleTour>;
