/* "Single sign-on required" and the plan (owner decision 2026-12-29; SOD_MATRIX section 38). Without a plan that includes single sign-on the
   requirement pauses and the setting is kept. When the plan is back it applies again only once nobody would be locked out: a break-glass admin
   is named and, for "Everyone", every active member is in a verified domain. The server decides (server/sso/enforce.ts requirementOf). */
export type Enforce = "off" | "domain" | "all";
/** Kept with the connection from when a lapse of the plan was noticed until the requirement applies again. `held`: since when the plan is back
 *  and it waits, with the admins told why. */
export interface PlanPause { at: number; held?: number }
/** "suspended": the connection is off. */
export type RequirementState = "off" | "on" | "paused" | "held" | "suspended";

export function requirementState(x: { enforce: Enforce; entitled: boolean; connectionOn: boolean; pause: PlanPause | null }): RequirementState {
  if (x.enforce === "off") return "off";
  if (!x.entitled) return "paused";
  if (!x.connectionOn) return "suspended";
  return x.pause ? "held" : "on";
}

/** What the company admins see while it is paused or held. */
export interface RequirementNotice { state: "paused" | "held"; since: number | null; text: string }
const WHO: Record<Enforce, string> = { off: "Off", domain: "People in the verified domains", all: "Everyone" };
export const pausedText = (to: Enforce) => `Your plan does not include single sign-on, so this requirement is paused. The setting is kept. People sign in with their Selvara password and second step; someone who never set a password chooses Forgot password, or asks an admin for a password recovery. ${to === "all" ? "Meanwhile only people in your verified domains can be invited, added or let back in. " : ""}When the plan includes it again, Selvara first checks that ${to === "all" ? "every active member is in a verified domain and that " : ""}a break-glass admin is named, so that nobody is locked out.`;
/** `block`: what still stands in the way, now; null once nothing does. */
export const heldText = (block: string | null) => `Your plan includes single sign-on again, but this requirement stays paused so that nobody is locked out. ${block ? `${block} It applies again as soon as this is solved.` : "Nothing stands in the way any more: it applies again within a day."}`;
const PLACE = " (Team & Rules › Single sign-on)";
export const pausedNotice = (to: Enforce) => `The single sign-on requirement is paused${PLACE}. ${pausedText(to)}`;
export const heldNotice = (block: string) => `The single sign-on requirement stays paused${PLACE}. ${heldText(block)}`;
export const returnedNotice = (to: Enforce, connectionOn: boolean) => (connectionOn
  ? `Your plan includes single sign-on again, and it is required again (${WHO[to]}). People it covers sign in through your identity provider; their other sessions are ended.`
  : "Your plan includes single sign-on again. It is required again once the connection is turned on, after the same checks.");
/** For the company's audit log: how many people, never who. */
export const pausedEntry = (to: Enforce) => `Single sign-on required (${WHO[to]}) is paused: the plan does not include single sign-on; the setting is kept`;
export const heldEntry = (to: Enforce, outside: number, breakGlass: boolean) => `The plan includes single sign-on again; the requirement (${WHO[to]}) stays paused: ${[...(breakGlass ? [] : ["no active break-glass admin is named"]), ...(outside ? [`${outside} active member${outside === 1 ? " is" : "s are"} outside the verified domains`] : [])].join("; ")}`;
export const returnedEntry = (to: Enforce, connectionOn: boolean) => `The plan includes single sign-on again; the requirement (${WHO[to]}) ${connectionOn ? "applies again" : "applies once the connection is turned on, after the same checks"}`;
