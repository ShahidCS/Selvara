/* A member's manager (gap G4; migration 0044; SOD_MATRIX section 27, escalation). Pure: the screens and the server share it; the server is the
   control. A company admin sets it in Team & Rules › Members. It decides only who is told when a member's work is overdue (scheduler job 1);
   it grants nothing. */

/** Roles from outside the company: never a manager, and never given one. */
export const OUTSIDE_ROLES = ["auditor", "vendor", "viewer"] as const;
const outside = (role: string) => (OUTSIDE_ROLES as readonly string[]).includes(role);
export interface ManagerFacts { userId: string; role: string; status: string; manager?: string | null }

/** Why `managerId` cannot be the manager of `userId` (null: it can; null `managerId` clears it). */
export function managerBlock(members: readonly ManagerFacts[], userId: string, managerId: string | null): string | null {
  const me = members.find((m) => m.userId === userId && m.status === "Active");
  if (!me) return "The member is not active.";
  if (outside(me.role)) return "External Auditors, vendor contacts and Trust Center visitors have no manager in the company.";
  if (managerId === null) return null;
  if (managerId === userId) return "A member cannot be their own manager.";
  const boss = members.find((m) => m.userId === managerId && m.status === "Active");
  if (!boss) return "Choose an active member of the company.";
  if (outside(boss.role)) return "An External Auditor, vendor contact or Trust Center visitor cannot be a manager.";
  // the chain above the new manager must not come back to the member
  const seen = new Set<string>(); let at: string | null | undefined = managerId;
  while (at && !seen.has(at)) {
    if (at === userId) return "That would make a loop: the member is already above this manager.";
    seen.add(at); at = members.find((m) => m.userId === at && m.status === "Active")?.manager;
  }
  return null;
}
/** Who hears of a member's overdue work: their manager when it is an active member; otherwise null (the caller tells the admins). */
export function managerOf(members: readonly ManagerFacts[], userId: string): string | null {
  const id = members.find((m) => m.userId === userId)?.manager;
  return id && members.some((m) => m.userId === id && m.status === "Active") ? id : null;
}
