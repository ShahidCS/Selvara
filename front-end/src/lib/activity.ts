/* A record's Activity (phase 2, WS7): who did what to it, on whose behalf, what changed, from the company's tamper-evident audit log. Shared
   by the server (server/ws/activity.ts, which decides: deny by default, the record's own visibility rules on top of these) and the screens
   (which only hide the tab a role could never open). Display helpers for the entries live here too, so both builds word them the same way. */

import { AUDITOR_READ_MODS } from "./duties";

/** Who may open a record kind's Activity: the module that shows the record, and the roles that see the whole record there. A role with a
 *  narrower view of the record (an employee's published-policy page, a vendor's questionnaire) gets no Activity: the log would say more
 *  than their page does. */
export interface ActivityKind { mod: string; /** another module that also shows the record (an auditor's request page is under Evidence) */ alsoMod?: string; roles: readonly string[]; /** action prefixes of entries written before 0024 (no record column) */ legacy: readonly string[] }
const MANAGERS = ["admin", "owner"] as const;
export const ACTIVITY_KINDS: Record<string, ActivityKind> = {
  control: { mod: "controls", roles: ["admin", "owner", "analyst", "auditor"], legacy: ["control.", "approval.control."] },
  test: { mod: "controls", roles: ["admin", "owner", "analyst", "auditor"], legacy: ["test."] },
  evidence: { mod: "evidence", roles: ["admin", "owner", "analyst", "auditor"], legacy: ["evidence.", "approval.evidence."] }, // GAP-013: analysts open Evidence
  /* WS4: a request's page is under My Work; its assignee (any role with My Work) sees it, the server checks the record (activity.ts). Phase 4c:
     an external auditor's own requests are under Evidence (they have no My Work), only while the request is in their live scope */
  "evidence-request": { mod: "work", alsoMod: "evidence", roles: ["admin", "owner", "analyst", "employee", "auditor"], legacy: [] },
  policy: { mod: "policies", roles: ["admin", "owner", "auditor"], legacy: ["policy.", "approval.policy."] },
  fw: { mod: "frameworks", roles: ["admin", "owner", "auditor"], legacy: ["framework."] },
  "fw-req": { mod: "frameworks", roles: ["admin", "owner", "auditor"], legacy: [] },
  risk: { mod: "risk", roles: ["admin", "owner", "analyst"], legacy: ["risk.", "approval.risk."] },
  issue: { mod: "issues", roles: ["admin", "owner", "analyst"], legacy: ["issue.", "approval.issue."] },
  vendor: { mod: "vendors", roles: MANAGERS, legacy: ["vendor."] },
  "vendor-questionnaire": { mod: "vendors", roles: MANAGERS, legacy: [] },
  "vendor-request": { mod: "vendors", roles: MANAGERS, legacy: [] },
  audit: { mod: "audits", roles: ["admin", "owner", "auditor"], legacy: ["audit."] },
  "trust-resource": { mod: "trust", roles: MANAGERS, legacy: [] },
  "trust-request": { mod: "trust", roles: MANAGERS, legacy: [] },
  questionnaire: { mod: "questionnaires", roles: ["admin", "owner", "employee"], legacy: [] },
  answer: { mod: "questionnaires", roles: ["admin", "owner", "employee"], legacy: [] },
  "kb-doc": { mod: "questionnaires", roles: ["admin", "owner", "employee"], legacy: [] },
  "ai-system": { mod: "ai", roles: MANAGERS, legacy: [] },
  grant: { mod: "access", roles: ["admin", "owner", "employee"], legacy: [] },
  "access-request": { mod: "access", roles: ["admin", "owner", "employee"], legacy: [] },
  "access-review": { mod: "access", roles: MANAGERS, legacy: [] },
  commitment: { mod: "commitments", roles: MANAGERS, legacy: [] },
  /* A named person reads it under My Work; the server checks the record itself (lib/incidents.ts seesIncident): a role alone opens none */
  incident: { mod: "incidents", alsoMod: "work", roles: ["admin", "owner", "analyst", "employee", "billing"], legacy: ["incident.", "approval.incident."] },
  agent: { mod: "assistant", roles: MANAGERS, legacy: [] }, // GAP-068: an Owner decides on agents
  "api-key": { mod: "api", roles: ["admin"], legacy: [] },
  webhook: { mod: "api", roles: ["admin"], legacy: [] },
  integration: { mod: "integrations", roles: ["admin"], legacy: [] },
  delegation: { mod: "me", roles: MANAGERS, legacy: [] },
  contractor: { mod: "people", roles: MANAGERS, legacy: [] },
  "report-schedule": { mod: "reports", roles: MANAGERS, legacy: [] },
};
/** A company role without the demonstration's persona suffix ("admin2" is an admin). */
export const baseRole = (role: string) => role.replace(/\d+$/, "");
/** Whether a role could ever open this kind's Activity (the server still checks the record itself). */
export const activityKind = (kind: string): ActivityKind | null => (Object.hasOwn(ACTIVITY_KINDS, kind) ? ACTIVITY_KINDS[kind] : null);
export const activityRoleAllowed = (role: string, kind: string): boolean => !!activityKind(kind)?.roles.includes(baseRole(role));
/** Whether the role opens a module that shows this kind's records (`can` is the module rule of the caller: the browser's or the server's). */
export const activityModAllowed = (kind: string, can: (mod: string) => boolean): boolean => { const k = activityKind(kind); return !!k && (can(k.mod) || (!!k.alsoMod && can(k.alsoMod))); };

/** Whether the Internal Auditor duty in force opens this kind's Activity: a module that shows it is one the duty reads (SOD_MATRIX section 25).
 *  Read only, and only of the records the module shows them. */
export const activityDutyAllowed = (kind: string): boolean => activityModAllowed(kind, (m) => AUDITOR_READ_MODS.includes(m));

/** A record's created and modified stamps as the screens receive them (`_stamps`: ISO 8601 UTC, display names; null: someone without an
 *  account, a platform job, or unknown). `backfilled`: created before 0025, so the creator may be unknown. */
export interface RecordStamps { createdAt?: string | null; createdBy?: string | null; updatedAt?: string | null; updatedBy?: string | null; backfilled?: boolean }
/** One entry as the server sends it: people by name only, never by id. */
export interface ActivityChange { field: string; label: string; from: string | null; to: string | null }
export interface ActivityEntry {
  n: number; at: string; actor: string; onBehalfOf: string | null; action: string; text: string; detail: string; cat: string;
  changes: ActivityChange[]; /** written before 0024: found by its text, without a record or changes */ legacy?: boolean; redacted?: boolean;
}
export interface ActivityPage { kind: string; id: string; entries: ActivityEntry[]; next: number | null }

const LABELS: Record<string, string> = {
  status: "Status", ownerId: "Owner", assigneeId: "Assignee", sev: "Severity", severity: "Severity", dueDate: "Due date", due: "Due date", tier: "Tier",
  result: "Result", stage: "Stage", controls: "Controls", "review.status": "Review", "review.byId": "Reviewer", review: "Review", ver: "Version", name: "Name", type: "Type",
  files: "Files", mappedControls: "Mapped controls", approverId: "Approver", effective: "Effective date", linkedControls: "Linked controls", linkedRisks: "Linked risks",
  l: "Likelihood", i: "Impact", cl: "Current likelihood", ci: "Current impact", rl: "Residual likelihood", ri: "Residual impact", treat: "Treatment", linked: "Linked controls",
  planned: "Planned", score: "Score", gate: "Gate", nextReview: "Next review", populationsFrozen: "Populations frozen", "access.status": "Auditor access",
  "access.auditorId": "Auditor", assignedAuditorIds: "Assigned auditors", "access.until": "Access until", progress: "Progress", scope: "In scope", snooze: "Snoozed", access: "Access", answered: "Answered",
  verified: "Verified", euClass: "EU AI Act class", autonomy: "Autonomy", guardrail: "Guardrail", level: "Level", userId: "Person", crit: "Criticality",
  closedAt: "Closed", certifiedUntil: "Certified until", expiresAt: "Expires", until: "Until", revokedAt: "Ended", role: "Role", dept: "Department", freq: "Frequency",
  next: "Next run", cadence: "Cadence", evidenceIds: "Evidence", types: "Expected file types", notApplicable: "Not applicable", acknowledgedVersion: "Acknowledged version", file: "File", fileId: "File id", note: "Note",
  title: "Title", desc: "Description", cat: "Category", coRequesterIds: "Co-requesters", engagementId: "Engagement",
  leadId: "Lead", restricted: "Restricted", accessIds: "People named", personalData: "Personal data", awareAt: "Became aware", mergedInto: "Merged into", followUpOf: "Follow-up of", outcomeKind: "Outcome",
};
/** "map[ISO27001]" -> "Mapping ISO27001"; "versions[1.0]" -> "Version 1.0"; known fields by their label; others as words. */
export function fieldLabel(field: string): string {
  const m = /^([A-Za-z.]+)\[(.+)\]$/.exec(field);
  if (m) return `${{ map: "Mapping", versions: "Version", exceptions: "Exception" }[m[1]] ?? (LABELS[m[1]] ?? m[1])} ${m[2]}`;
  if (LABELS[field]) return LABELS[field];
  const w = field.replace(/Ids?$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._-]/g, " ").trim().toLowerCase();
  return w ? w[0].toUpperCase() + w.slice(1) : field;
}
/** "issue.closure.proposed" -> "Closure proposed"; the record type prefix is dropped (the page already says what it is). */
export function actionText(action: string): string {
  if (action === "file.viewed") return "File viewed"; if (action === "file.downloaded") return "File downloaded";
  const parts = action.replace(/^approval\./, "").split(".");
  const words = (parts.length > 1 ? parts.slice(1) : parts).join(" ").replace(/[_-]/g, " ").replace(/\bcoRequester\b/g, "co-requester").trim(); // phase 4c follow-up 3
  return words ? words[0].toUpperCase() + words.slice(1) : action;
}
