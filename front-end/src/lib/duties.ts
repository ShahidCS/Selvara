/* Duties: the split role model (DECISIONS.md "Role journeys review" item 2; ROLE_JOURNEYS_REVIEW.md sections 9 and 13.3; migration 0037).
   A membership keeps one stored role (memberships.role), which is now a preset: the duties it gives. A company admin can add extra duties to
   a member (memberships.duties). Every existing rule keeps reading the role; rules that need the finer split read the duties.
   - Standard tier: one person may hold several duties; the presets bundle them ("Admin" = Workspace Admin + Compliance Lead).
   - Regulated tier: the admin preset is Workspace Admin only, Compliance Lead is granted to someone else, and a toxic combination of duties on
     one person is refused when it is granted. One held before the company moved to Regulated is shown and is not in force (deny by default).
   Pure functions, no imports but the tier type: the server enforces, the screens explain. Contract: docs/security/SOD_MATRIX.md section 25. */
import type { Tier } from "./governance";

export const DUTIES = ["workspace_admin", "compliance_lead", "control_owner", "control_tester", "policy_owner", "risk_owner", "risk_manager", "risk_committee",
  "access_approver", "internal_auditor", "privacy_officer"] as const;
export type Duty = (typeof DUTIES)[number];
export const isDuty = (v: unknown): v is Duty => typeof v === "string" && (DUTIES as readonly string[]).includes(v);

export const DUTY_LABEL: Record<Duty, string> = {
  workspace_admin: "Workspace Admin", compliance_lead: "Compliance Lead", control_owner: "Control Owner", control_tester: "Control Tester",
  policy_owner: "Policy Owner", risk_owner: "Risk Owner", risk_manager: "Risk Manager", risk_committee: "Risk Committee member",
  access_approver: "Access Approver", internal_auditor: "Internal Auditor", privacy_officer: "Privacy Officer",
};
export const DUTY_HELP: Record<Duty, string> = {
  workspace_admin: "Users, sign-in, integrations, settings and API keys. Comes with the Company Admin role.",
  compliance_lead: "Framework scope, programme approvals, the board pack and policy approval.",
  control_owner: "Owns controls, attests and remediates issues. Never records the test of their own control.",
  control_tester: "Records control tests with a workpaper and sample, and accepts evidence.",
  policy_owner: "Drafts and submits policies and runs attestation campaigns. Never approves their own policy.",
  risk_owner: "Owns risks and proposes treatment and acceptance within their authority.",
  risk_manager: "Method, appetite and KRIs; challenges and approves risk reviews.",
  risk_committee: "Accepts risks above the owner's authority and verifies Board acceptances.",
  access_approver: "Approves access to the systems they own and recertifies it.",
  internal_auditor: "Third line: reads the whole workspace, the audit log and change history, and changes nothing.",
  privacy_officer: "The register of processing, data subject requests and impact assessments.",
};

/** The duties a stored role gives on each tier. Roles not listed give none. */
export function presetDuties(role: string, tier: Tier): Duty[] {
  switch (role) {
    case "admin": return tier === "regulated" ? ["workspace_admin"] : ["workspace_admin", "compliance_lead"];
    case "owner": return ["control_owner", "policy_owner", "risk_owner", "access_approver"];
    case "analyst": return ["risk_manager", "control_tester"];
    default: return [];
  }
}
/** The roles that may hold extra duties: the company's own people. External auditors, vendors, visitors and Billing admins hold none. */
export const DUTY_ROLES = ["admin", "owner", "analyst", "employee"] as const;
export const canHoldDuties = (role: string) => (DUTY_ROLES as readonly string[]).includes(role);
/** Duties that can be added to a member. Workspace Admin is the Company Admin role itself, never an extra. */
export const EXTRA_DUTIES: Duty[] = DUTIES.filter((x) => x !== "workspace_admin");
/** Adding these needs a second company admin's approval: they decide risk, policy or programme matters, or read everything. */
export const PRIVILEGED_DUTIES: Duty[] = ["compliance_lead", "risk_committee", "internal_auditor"];
export const dutyNeedsSecondAdmin = (x: Duty) => PRIVILEGED_DUTIES.includes(x);

/** Combinations one person may not hold on the Regulated tier (section 9.2). */
export const TOXIC: readonly [Duty, Duty, string][] = [
  ["workspace_admin", "compliance_lead", "the person who administers users and settings would also approve the compliance programme"],
  ["control_owner", "control_tester", "the person who owns controls would also test them"],
  ["risk_manager", "risk_committee", "the second line would accept the risks it challenges"],
  ["workspace_admin", "internal_auditor", "the third line would administer what it audits"],
  ["compliance_lead", "internal_auditor", "the third line would approve what it audits"],
];
/** Why holding `add` beside `held` is a toxic combination, or null. */
export function toxicWith(held: readonly Duty[], add: Duty): string | null {
  for (const [a, b, why] of TOXIC) if ((add === a && held.includes(b)) || (add === b && held.includes(a))) return `${DUTY_LABEL[a]} and ${DUTY_LABEL[b]} cannot be held by one person on the Regulated plan: ${why}.`;
  return null;
}

export interface DutyView { preset: Duty[]; extra: Duty[]; effective: Duty[]; inactive: { duty: Duty; why: string }[] }
/** The duties in force for a member: the preset, then each stored extra in order, dropped (with why) when the role holds no duties, it is
 *  not an extra duty, or on the Regulated tier it would make a toxic combination. Unknown stored values are ignored. */
export function dutiesOf(role: string, stored: readonly unknown[] | null | undefined, tier: Tier): DutyView {
  const preset = presetDuties(role, tier); const effective = [...preset]; const extra: Duty[] = []; const inactive: DutyView["inactive"] = [];
  for (const v of stored ?? []) {
    if (!isDuty(v) || extra.includes(v)) continue;
    extra.push(v);
    if (!canHoldDuties(role)) { inactive.push({ duty: v, why: "This role holds no duties." }); continue; }
    if (!EXTRA_DUTIES.includes(v)) { inactive.push({ duty: v, why: "It comes with the Company Admin role only." }); continue; }
    if (effective.includes(v)) continue;
    const toxic = tier === "regulated" ? toxicWith(effective, v) : null;
    if (toxic) { inactive.push({ duty: v, why: toxic }); continue; }
    effective.push(v);
  }
  return { preset, extra, effective, inactive };
}
export const hasDuty = (v: DutyView, x: Duty) => v.effective.includes(x);

export interface DutyChange { self: boolean; role: string; duty: unknown; on: boolean; stored: readonly unknown[]; tier: Tier; pending: boolean }
/** Why a company admin cannot add or remove this duty for this member, or null. Nobody changes their own duties; one open request per member. */
export function dutyChangeBlock(c: DutyChange): string | null {
  if (c.self) return "Segregation of duties: you cannot change your own duties.";
  if (!isDuty(c.duty)) return "Choose a duty.";
  if (c.pending) return "A request about this member's duties is waiting for approval.";
  const held = (c.stored ?? []).includes(c.duty);
  if (!c.on) return held ? null : "They do not hold this duty as an extra.";
  if (!canHoldDuties(c.role)) return "External auditors, vendors, visitors and Billing admins hold no duties.";
  if (!EXTRA_DUTIES.includes(c.duty)) return "Workspace Admin comes with the Company Admin role: change the role instead.";
  const v = dutiesOf(c.role, c.stored, c.tier);
  if (held || v.effective.includes(c.duty)) return "They already hold this duty.";
  return c.tier === "regulated" ? toxicWith(v.effective, c.duty) : null;
}
