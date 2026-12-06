/* One source for "waiting for you" (UI review v0.4 B1; WS9, owner decision D12). The header pill, the phone tab bar, the sidebar badge, My Work's
   header, cards and My tasks list all read `actionableFor`, so they show the same figures (lib/actionable.ts defines the lists and counts).
   - Open tasks: assigned issues, open risk treatment actions, the reviews and approvals the person can decide (also by delegation), each access
     request on its own, evidence requests assigned to them, evidence reviews assigned to them, and (company admins, phase 3c-1c) flagged exports.
   - Policies to acknowledge: separate. Badge: open tasks + policies to acknowledge. Pill: the decisions among the open tasks.
   Production takes the object from the server (GET ws/data/actionable); the demonstration builds it from the demo lists for the signed-in
   person. The bell's Approvals tab lists `decisionsFor` (the four-eyes requests, the policy approvals in the approvals queue and the demo's
   reviews). A display aid only: every decision is checked again by its service. */
import { API_ON, modAllowed, roleOf } from "./rbac";
import { DATA } from "./data";
import { hasRole, isSamePerson } from "./sod";
import { inlineApprovalsFor, inlineHome } from "./inboxApprovals";
import { wsMeta } from "@/services/ws";
import { demoFlagTasks } from "@/services/exports";
import { WORK_REVIEWS } from "@/data/workReviews";
import { actionable, EMPTY_ACTIONABLE, type AckItem, type ActionItem, type Actionable } from "./actionable";
import { erStatusNow, type ErStatus } from "./evidenceRequests";
import { tasksFor, ackOf } from "./me";
import { policyApprovalsFor } from "./policyApprovals";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Decision {
  id: string; title: string; detail: string; sev: string; path: string; mod: string; overdue: boolean; week: boolean;
  /** Set when the decision can be made from the bell (a shared four-eyes request, lib/inboxApprovals.ts); the others open their record. */
  approvalId?: string;
  /** My tasks' kind when it is not a generic approval (a policy approval), and its due day (YYYY-MM-DD) when it has one. */
  kind?: ActionItem["kind"]; due?: string;
}

/** Workspace decisions waiting for this person: the shared four-eyes requests they may decide, then (demo) the policy approvals in the
 *  approvals queue they may decide (owner decision 2026-12-06, item 7: opened on the policy, where it is read before it is decided) and the
 *  reviews their role may decide. */
export function decisionsFor(role: string): Decision[] {
  const me = roleOf(role).person;
  const fourEyes: Decision[] = inlineApprovalsFor(role).map((a) => {
    const mod = inlineHome(a.kind) ?? "work"; const left = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 3600_000));
    return { id: a.id, title: a.title, detail: `${a.id}, requested by ${a.requestedBy}, ${left} h left`, sev: "Medium", path: `/ws/${mod}`, mod, overdue: false, week: false, approvalId: a.id };
  });
  const policies: Decision[] = API_ON ? [] : policyApprovalsFor(role).map(({ a, policyId, onBehalfOf }) => {
    const left = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 3600_000));
    return { id: a.id, title: a.title, detail: `${a.id}, submitted by ${a.requestedBy}${onBehalfOf ? `, on behalf of ${onBehalfOf} (delegation)` : ""}, ${left} h left`, sev: "Medium",
      path: `/ws/policies/${encodeURIComponent(policyId)}`, mod: "policies", overdue: false, week: true, kind: "policy-approve", due: new Date(a.expiresAt - 1).toISOString().slice(0, 10) };
  });
  const demo: Decision[] = API_ON ? [] : WORK_REVIEWS
    .filter((r) => modAllowed(role, "ws", r.mod) && hasRole(role, ...r.roles) && !isSamePerson(me, r.by))
    .map((r) => ({ id: r.id, title: r.t, detail: r.m, sev: r.sev, path: r.path, mod: r.mod, overdue: r.overdue, week: r.week }));
  return [...fourEyes, ...policies, ...demo];
}

/** Demo: the open issues this person owns ("O. Hart" is Owen Hart). Production lists them from the server (My Work). */
export const assignedIssues = (role: string): any[] => {
  const me = roleOf(role).person;
  return API_ON ? [] : DATA.issues.filter((i) => i.status !== "Closed" && isSamePerson(i.owner, me));
};

const dayPlus = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** The demonstration's due texts ("Overdue 7d", "Due 12d", "Due 30 Oct 2026") as a day. */
function demoDue(v: unknown): string | null {
  const s = String(v ?? ""); let m = /^Overdue (\d+)d/.exec(s); if (m) return dayPlus(-Number(m[1]));
  m = /^Due (\d+)d/.exec(s); if (m) return dayPlus(Number(m[1]));
  const t = Date.parse(s.replace(/^Due /, "")); return Number.isNaN(t) ? null : new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
/** WS9: everything waiting for this person (production: the server's; the demonstration: from the demo lists). Empty for a role without My Work. */
export function actionableFor(role: string): Actionable {
  if (!modAllowed(role, "ws", "work")) return EMPTY_ACTIONABLE;
  if (API_ON) return wsMeta.get().actionable ?? EMPTY_ACTIONABLE;
  const me = roleOf(role).person; const today = dayPlus(0); const tasks: ActionItem[] = [];
  for (const i of assignedIssues(role)) tasks.push({ id: `issue:${i.id}`, kind: "issue", title: `${i.id} ${i.title}`, detail: `${i.sev} severity, ${i.status}`, path: modAllowed(role, "ws", "issues") ? `/ws/issues/${encodeURIComponent(i.id)}` : null, due: demoDue(i.due), decision: false, sev: i.sev === "Low" ? "Low" : i.sev === "Medium" ? "Medium" : "High" });
  for (const r of DATA.risks as any[]) if (r.status !== "Closed") (r.actions ?? []).forEach((a: any, n: number) => { if (isSamePerson(a.owner, me) && !a.done && !a.cancelled) tasks.push({ id: `action:${r.id}:${n}`, kind: "action", title: String(a.text), detail: `Treatment action, ${r.id}`, path: modAllowed(role, "ws", "risk") ? "/ws/risk" : null, due: a.due || null, decision: false }); });
  for (const d of decisionsFor(role)) tasks.push({ id: `approval:${d.id}`, kind: d.kind ?? (d.mod === "access" ? "access-request" : "approval"), title: d.title, detail: d.detail, path: d.path, due: d.due ?? (d.overdue ? dayPlus(-1) : d.week ? dayPlus(3) : null), decision: true, sev: d.sev === "High" ? "High" : d.sev === "Low" ? "Low" : "Medium" });
  const acks: AckItem[] = [];
  for (const t of tasksFor(role, me)) {
    if (t.kind === "Acknowledge") { if (t.ack && !ackOf(me, t.ack)) acks.push({ id: t.id, policyId: t.ack, title: t.title, ver: "" }); continue; }
    tasks.push({ id: `policy-review:${t.id}`, kind: "policy-review", title: t.title, detail: t.detail, path: t.policyId ? `/ws/policies/${encodeURIComponent(t.policyId)}` : null, due: demoDue(t.due), decision: false });
  }
  for (const x of ((DATA as any).evidenceRequests ?? []) as { id: string; title: string; assignee: string; requester: string; status: ErStatus; dueAt: number; due: string }[]) {
    const st = erStatusNow(x, Date.now());
    if (isSamePerson(x.assignee, me) && (st === "Open" || st === "Rejected" || st === "Overdue")) tasks.push({ id: `er:${x.id}`, kind: "evidence-request", title: x.title, detail: `${x.id}, requested by ${x.requester}${st === "Rejected" ? "; returned with a reason" : ""}`, path: `/ws/work/${x.id}`, due: x.due, decision: false });
  }
  if (modAllowed(role, "ws", "evidence") && hasRole(role, "admin", "owner")) for (const e of DATA.evidence as any[]) {
    if (!e.reviewer?.name || !isSamePerson(e.reviewer.name, me) || (e.review?.status ?? "Pending review") !== "Pending review") continue;
    const contributors = [e.by, ...(e.history ?? []).map((h: any) => h.by), ...(e.attachments ?? []).map((f: any) => f.by)];
    if (contributors.some((c) => isSamePerson(c, me))) continue;
    if (((DATA as any).evidenceRequests ?? []).some((q: any) => (e.requestIds ?? []).includes(q.id) && isSamePerson(q.assignee, me))) continue;
    tasks.push({ id: `review:${e.id}`, kind: "evidence-review", title: `Review evidence ${e.id} ${e.name}`, detail: `v${e.ver}, collected by ${e.by}`, path: `/ws/evidence/${encodeURIComponent(e.id)}`, due: null, decision: true, sev: "Medium" });
  }
  // phase 3c-1c: flagged exports a company admin may decide (never their own; as the server's list)
  if (modAllowed(role, "ws", "team")) for (const f of demoFlagTasks(role)) tasks.push({ id: `export-flag:${f.id}`, kind: "approval", title: f.title, detail: f.detail, path: "/ws/team/exports", due: null, decision: true, sev: "High" });
  // phase 4c: evidence for an external auditor's request with no reviewer yet: a company admin assigns one (as the server's list)
  if (modAllowed(role, "ws", "evidence") && hasRole(role, "admin")) {
    const byAuditor = new Set(((DATA as any).evidenceRequests ?? []).filter((q: any) => q.byAuditor).map((q: any) => q.id));
    if (byAuditor.size) for (const e of DATA.evidence as any[]) {
      if (e.reviewer?.name || (e.review?.status ?? "Pending review") !== "Pending review" || !(e.requestIds ?? []).some((id: string) => byAuditor.has(id))) continue;
      tasks.push({ id: `assign-reviewer:${e.id}`, kind: "evidence-review", title: `Assign a reviewer: evidence ${e.id} ${e.name}`, detail: `v${e.ver}, for an external auditor's evidence request; collected by ${e.by}`, path: `/ws/evidence/${encodeURIComponent(e.id)}`, due: null, decision: false, sev: "Medium" });
    }
  }
  return actionable(tasks, acks, today);
}
/** How many decisions are waiting for this person (the header pill and My Work's "Decisions waiting"). */
export function approvalsWaiting(role: string): number { return actionableFor(role).counts.decisions; }
/** My Work's badge (sidebar and phone tab bar): open tasks plus policies to acknowledge. */
export function myWorkCount(role: string): number { return actionableFor(role).counts.badge; }
