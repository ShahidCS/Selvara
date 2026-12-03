/* WS1: Settings › Your account, in sections with their own addresses (/auth/<section>), shown in the Settings menu under "Your account":
   Profile (name, time zone, guided tours), Security (two-step verification, password, sessions and their rules, recovery codes, passkeys,
   sign-in history and security activity) and, for the roles that hold an approver slot, Out of office & delegation. The demonstration build
   adds the previews of the sign-in screens. Old addresses keep working: /auth opens Security (it was "Sign-in & security"), /auth#tours opens
   Profile at Guided tours, and My Work's former Account security and Delegation tabs open their sections here (accountPathForWorkTab). */
import { hasRole } from "./sod";
import { DELEGATION } from "./delegation";

export type AccountSection = "profile" | "security" | "delegation" | "previews";
export interface AccountSectionDef { key: AccountSection; label: string; icon: string; path: string }
export const ACCOUNT_SECTIONS: readonly AccountSectionDef[] = [
  { key: "profile", label: "Profile", icon: "user", path: "/auth/profile" },
  { key: "security", label: "Security", icon: "shieldcheck", path: "/auth/security" },
  { key: "delegation", label: "Out of office & delegation", icon: "calendar", path: "/auth/delegation" },
  { key: "previews", label: "Sign-in previews", icon: "eye", path: "/auth/previews" },
];
export const ACCOUNT_HOME = "/auth/profile";
export const SECURITY_PATH = "/auth/security";
export const DELEGATION_PAGE = "/auth/delegation";
/** Whether this role can hand over or receive an approver slot (company admins and owners). */
export const canDelegate = (role: string) => hasRole(role, ...DELEGATION.ROLES);
/** The sections this person is offered (deny by default): delegation only for admins and owners, the previews only in the demonstration. */
export const accountSectionsFor = (role: string, demo: boolean) =>
  ACCOUNT_SECTIONS.filter((s) => (s.key !== "delegation" || canDelegate(role)) && (s.key !== "previews" || demo));
export const isAccountSection = (v: unknown): v is AccountSection => ACCOUNT_SECTIONS.some((s) => s.key === v);
export const accountLabel = (key: string | null | undefined) => ACCOUNT_SECTIONS.find((s) => s.key === key)?.label ?? null;

/** Where an old or unknown /auth address goes (null: it is a section's own address). `hash` is the address's fragment ("#tours"). */
export function accountRedirect(param: string | null, hash: string): string | null {
  if (param && isAccountSection(param)) return null;
  if (hash === "#tours") return `${ACCOUNT_HOME}#tours`;
  return SECURITY_PATH;
}
/** WS1: My Work's former tabs, from an old link (/ws/work?tab=security, /ws/work/security, ...): where they live now, or null for a tab that
 *  is still on My Work. */
export function accountPathForWorkTab(tab: string | null | undefined): string | null {
  if (tab === "security") return SECURITY_PATH;
  if (tab === "delegation") return DELEGATION_PAGE;
  return null;
}
