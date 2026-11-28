/* One source for "waiting for you" (UI review v0.4 B1, findings A2-3, B2-15, B2-16). The header pill, the phone tab bar, the sidebar badge, the
   bell's Approvals tab and My Work's tiles and lists all read these functions, so they show the same figures.
   - Approvals: the decisions this person can make. Never a request they raised, and only for a role and module that may decide it.
   - Assigned: the open issues this person owns.
   - My Work: assigned plus approvals.
   Production takes My Work's figures from the server; the demo counts the demo lists for the signed-in person. A display aid only: every
   decision is checked again by its service. */
import { API_ON, modAllowed, roleOf } from "./rbac";
import { DATA } from "./data";
import { hasRole, isSamePerson } from "./sod";
import { inlineApprovalsFor, inlineHome } from "./inboxApprovals";
import { wsMeta } from "@/services/ws";
import { WORK_REVIEWS } from "@/data/workReviews";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Decision {
  id: string; title: string; detail: string; sev: string; path: string; mod: string; overdue: boolean; week: boolean;
  /** Set when the decision can be made from the bell (a shared four-eyes request, lib/inboxApprovals.ts); the others open their record. */
  approvalId?: string;
}

/** Workspace decisions waiting for this person: the shared four-eyes requests they may decide, then (demo) the reviews their role may decide. */
export function decisionsFor(role: string): Decision[] {
  const me = roleOf(role).person;
  const fourEyes: Decision[] = inlineApprovalsFor(role).map((a) => {
    const mod = inlineHome(a.kind) ?? "work"; const left = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 3600_000));
    return { id: a.id, title: a.title, detail: `${a.id}, requested by ${a.requestedBy}, ${left} h left`, sev: "Medium", path: `/ws/${mod}`, mod, overdue: false, week: false, approvalId: a.id };
  });
  const demo: Decision[] = API_ON ? [] : WORK_REVIEWS
    .filter((r) => modAllowed(role, "ws", r.mod) && hasRole(role, ...r.roles) && !isSamePerson(me, r.by))
    .map((r) => ({ id: r.id, title: r.t, detail: r.m, sev: r.sev, path: r.path, mod: r.mod, overdue: r.overdue, week: r.week }));
  return [...fourEyes, ...demo];
}

/** How many decisions are waiting for this person (the pill, My Work's "Approvals waiting"). Only for roles that have My Work. */
export function approvalsWaiting(role: string): number {
  if (!modAllowed(role, "ws", "work")) return 0;
  return API_ON ? (wsMeta.get().work?.kpis.approvals ?? 0) : decisionsFor(role).length;
}

/** Demo: the open issues this person owns ("O. Hart" is Owen Hart). Production lists them from the server (My Work). */
export const assignedIssues = (role: string): any[] => {
  const me = roleOf(role).person;
  return API_ON ? [] : DATA.issues.filter((i) => i.status !== "Closed" && isSamePerson(i.owner, me));
};

/** My Work's badge (sidebar and phone tab bar): what is assigned to this person plus the decisions waiting for them. */
export function myWorkCount(role: string): number {
  if (!modAllowed(role, "ws", "work")) return 0;
  if (API_ON) { const k = wsMeta.get().work?.kpis; return (k?.assigned ?? 0) + (k?.approvals ?? 0); }
  return assignedIssues(role).length + approvalsWaiting(role);
}
