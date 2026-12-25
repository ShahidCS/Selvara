/* Workspace role helpers shared by People and Team (ADD-only shared lib). Seed people carry job titles, not platform roles, so the effective
 * workspace role is: explicit `wsRole` (set by an approved role change) > demo seed mapping > matching persona > Member/Vendor Contact. */
import { DATA } from "./data";
import { ROLES } from "./rbac";
import { isSamePerson } from "./sod";
import { isPrivilegedRole } from "./rules";

/* eslint-disable @typescript-eslint/no-explicit-any */
const SEED_ROLES: Record<string, string> = { "U-01": "Company Admin", "U-05": "Company Admin", "U-02": "Process Owner" };
export const ADMIN_ROLE = "Company Admin";
export function memberRole(p: any): string {
  if (p.wsRole) return String(p.wsRole);
  if (SEED_ROLES[p.id]) return SEED_ROLES[p.id];
  const persona = ROLES.find((r) => r.spaces.includes("ws") && isSamePerson(r.person, p.name));
  return persona ? persona.name : p.contractor ? "Vendor Contact" : "Member";
}
/** The demonstration's Company Owner and deputy (migration 0034 in production): designations on two seeded Company Admins, shown while they
 *  are still admins. The demonstration has no transfer or succession of its own; production's server and database decide those. */
const SEED_DESIGNATION: Record<string, "owner" | "deputy"> = { "U-01": "owner", "U-05": "deputy" };
export function demoDesignation(p: any): "owner" | "deputy" | null {
  const d = SEED_DESIGNATION[p?.id]; return d && !p.suspended && memberRole(p) === ADMIN_ROLE ? d : null;
}
/** admin, owner and super-style roles need a second approver to be granted (SOD_MATRIX section 3, Team). */
export const isPrivilegedRoleName = isPrivilegedRole;
/** Access level that counts as privileged (Admin / Super admin). */
export const isPrivilegedLevel = (level: unknown): boolean => /^(super\s*admin|admin)/i.test(String(level ?? "").trim());
/** Systems treated as privileged regardless of the requested level. */
const PRIV_SYSTEM = /identity admin|iam|production|privileged|vault|root|domain admin/i;
export const isPrivilegedSystem = (system: unknown): boolean => {
  const s = String(system ?? "");
  return PRIV_SYSTEM.test(s) || DATA.access.some((a: any) => a.system === s && isPrivilegedLevel(a.level));
};
export const holdsPrivilegedAccess = (name: string): boolean => DATA.access.some((a: any) => isSamePerson(a.user, name) && isPrivilegedLevel(a.level));
/** BP-028, demonstration: whether this person's access is suspended. */
export const demoSuspended = (name: unknown): boolean => DATA.people.some((p: any) => p.suspended && isSamePerson(p.name, name));
export const adminCount = (): number => DATA.people.filter((p: any) => memberRole(p) === ADMIN_ROLE && !p.suspended).length;
