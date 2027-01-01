/* Duties: the split role model (DECISIONS.md "Role journeys review" item 2; ROLE_JOURNEYS_REVIEW.md sections 9 and 13.3; migration 0037).
   A membership keeps one stored role (memberships.role), which is now a preset: the duties it gives. A company admin can add extra duties to
   a member (memberships.duties). Every existing rule keeps reading the role; rules that need the finer split read the duties.
   - Standard tier: one person may hold several duties; the presets bundle them ("Admin" = Workspace Admin + Compliance Lead).
   - Regulated tier: the admin preset is Workspace Admin only, Compliance Lead is granted to someone else, and a toxic combination of duties on
     one person is refused when it is granted. One held before the company moved to Regulated is shown and is not in force (deny by default).
   Pure functions, no imports but the tier type and a request kind: the server enforces, the screens explain. Contract: docs/security/SOD_MATRIX.md section 25. */
import type { Tier } from "./governance";
import { BREACH_KIND } from "./incidentKinds";

export const DUTIES = ["workspace_admin", "compliance_lead", "control_owner", "control_tester", "policy_owner", "risk_owner", "risk_manager", "risk_committee",
  "access_approver", "internal_auditor", "privacy_officer"] as const;
export type Duty = (typeof DUTIES)[number];
export const isDuty = (v: unknown): v is Duty => typeof v === "string" && (DUTIES as readonly string[]).includes(v);

export const DUTY_LABEL: Record<Duty, string> = {
  workspace_admin: "Workspace Admin", compliance_lead: "Compliance Lead", control_owner: "Control Owner", control_tester: "Control Tester",
  policy_owner: "Policy Owner", risk_owner: "Risk Owner", risk_manager: "Risk Manager", risk_committee: "Risk Committee member",
  access_approver: "Access Approver", internal_auditor: "Internal Auditor", privacy_officer: "Privacy Officer",
};
/** What each duty is for in the company. Whether it opens or decides something for a member today is worked out from the rules (dutyEffect.ts). */
export const DUTY_HELP: Record<Duty, string> = {
  workspace_admin: "Users, sign-in, integrations, settings and API keys. Comes with the Company Admin role.",
  compliance_lead: "Framework scope, programme approvals, the board pack and policy approval. A Risk Analyst who holds it does not approve vendors.",
  control_owner: "Responsible for controls: attests to them and remediates their issues. Not the person who tests those controls.",
  control_tester: "Responsible for testing controls, with a workpaper and a sample. Not the person who owns those controls.",
  policy_owner: "Responsible for writing policies and for their attestation campaigns. Not the person who approves those policies.",
  risk_owner: "Responsible for risks, their treatment and proposals to accept them.",
  risk_manager: "Responsible for the risk method, appetite and indicators. When the company's settings name a Risk Manager for the second approval of a Low or Medium acceptance, a Company Admin or Process Owner needs this duty to give it.",
  risk_committee: "Accepts risks above the owner's authority and verifies Board acceptances.",
  access_approver: "Responsible for the access to the systems they own and for its review.",
  internal_auditor: "Third line: reads the whole workspace, the audit log and change history, and changes nothing. Decides no Risk Committee acceptance, whatever else they hold.",
  privacy_officer: "Responsible for the register of processing, data subject requests and impact assessments. Decides whether an incident is a personal data breach, unless the company chose another way or they lead that incident.",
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
/** Adding these needs a second company admin's approval: they decide risk, policy or programme matters or personal data breaches, or read everything.
 *  Somebody who held one before it was on this list keeps it (the Privacy Officer: owner decision O6 of 2027-01-01). */
export const PRIVILEGED_DUTIES: Duty[] = ["compliance_lead", "risk_committee", "internal_auditor", "privacy_officer"];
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

/* ---------- Slice 2b: who decides a workspace request, by duty ---------- */
/** Requests that configure the workspace rather than decide the compliance programme: a Workspace Admin decides them on every tier. Any
 *  other kind is a programme (GRC) decision: on the Regulated tier only a Compliance Lead decides it (deny by default for kinds not listed). */
const WORKSPACE_KIND = /^(access-request|mfa-reset-member|password-recovery-member|offboard|vendor\.portal\.mfa-reset|report\.domain|(ai|api|assistant|export|integration|scim)\.)/;
/** The confirmation of a breach decision: a second Company Admin gives it on every plan, whatever duties they hold, and nobody gives it by duty alone
 *  (owner decision O7 of 2027-01-01). Who makes the first decision is another rule: lib/incidentDecision.ts breachDeciders. */
export const isProgrammeKind = (kind: string) => !WORKSPACE_KIND.test(kind) && kind !== BREACH_KIND;
/** Board acceptances, and (phase 4d) the second approval of a High acceptance: decided by a Risk Committee member (any tier, whatever their
 *  role), and only by one on the Regulated tier. */
export const COMMITTEE_KINDS = ["risk.board-evidence", "risk.acceptance.committee"];
/** Whether the Internal Auditor duty in force keeps this person out of a request: the third line decides none of the committee's acceptances,
 *  on either plan, whatever their role or other duties (SOD_MATRIX section 25). */
export const auditorKeptOut = (effective: readonly Duty[], kind: string): boolean => COMMITTEE_KINDS.includes(kind) && effective.includes("internal_auditor");
/** A Risk Committee member who decides the committee's acceptances: the duty in force, without the Internal Auditor's. */
export const sitsOnCommittee = (effective: readonly Duty[]): boolean => effective.includes("risk_committee") && !effective.includes("internal_auditor");
/** Owner decision of 2026-12-26 (BP-027): a Risk Analyst assesses vendors and approves nothing about them, whatever duty they hold as well. */
export const assessesOnly = (role: string, kind: string): boolean => role === "analyst" && kind.startsWith("vendor.");
/** What a person counts as when they decide a request of this kind: their role, or (by duty) the role the request asks for, or a role no
 *  request lists ("not-eligible", or "not-on-committee" for a Risk Committee request) when the tier takes the right away, or
 *  ("internal-auditor") when their audit duty does. The shared approval
 *  rule (lib/rules.ts approvalBlock) then applies as before: never the requester, never a forbidden person, one vote each. */
export function deciderBase(role: string, effective: readonly Duty[], tier: Tier, kind: string, approverRoles: readonly string[]): string {
  if (auditorKeptOut(effective, kind)) return KEPT_OUT;
  if (COMMITTEE_KINDS.includes(kind)) {
    if (effective.includes("risk_committee")) return approverRoles.includes(role) ? role : approverRoles[0] ?? role;
    return tier === "regulated" ? NOT_ON_COMMITTEE : role;
  }
  if (tier !== "regulated" || !isProgrammeKind(kind)) return role;
  if (assessesOnly(role, kind)) return role; // no vendor request lists the role, so approvalBlock refuses it
  if (effective.includes("compliance_lead") && approverRoles.includes("admin")) return "admin";
  if (role === "admin") return NOT_ELIGIBLE; // a Workspace Admin without Compliance Lead decides no programme request
  return role;
}
export const NOT_ELIGIBLE = "not-eligible", NOT_ON_COMMITTEE = "not-on-committee", KEPT_OUT = "internal-auditor";
/** The bases that stand for a right taken away (approvalBlock says which), not for a role. */
export const isNoRole = (base: string): boolean => [NOT_ELIGIBLE, NOT_ON_COMMITTEE, KEPT_OUT].includes(base);
/** BP-003: a Compliance Lead on the Regulated plan, whose duty decides the programme's requests there. */
export const leadsProgramme = (effective: readonly Duty[], tier: Tier): boolean => tier === "regulated" && effective.includes("compliance_lead");
/** Whether this person decides the request by their duty alone, so also when their role does not open the request's module: a Compliance Lead
 *  on the Regulated plan the programme's requests (BP-003), a Risk Committee member on any plan the committee's own (owner decision
 *  2026-12-29: a Member who holds the duty decides from My Work). They then see the request and the record it concerns in My Work, never the
 *  module (server/ws/requestFacts.ts). */
export const decidesByDuty = (role: string, effective: readonly Duty[], tier: Tier, kind: string, approverRoles: readonly string[]): boolean =>
  COMMITTEE_KINDS.includes(kind) ? sitsOnCommittee(effective)
    : !assessesOnly(role, kind) && leadsProgramme(effective, tier) && isProgrammeKind(kind) && approverRoles.includes("admin");
/** The refusal when a programme request has no Compliance Lead to decide it on the Regulated plan. */
export const NO_COMPLIANCE_LEAD = "No Compliance Lead who could approve this: on the Regulated plan it needs one other than you and anyone who edited it. Give a colleague the duty in Team & Rules › Duties first.";
export const POLICY_APPROVER_NOT_ELIGIBLE = "On the Regulated plan a policy is approved by a Process Owner or a Compliance Lead, so this Company Admin could not decide it. Name one of them as the approver.";
/** The same for a vendor request. */
export const NO_VENDOR_LEAD = `${NO_COMPLIANCE_LEAD} A Risk Analyst who holds the duty assesses vendors and does not approve them.`;

/** Internal Auditor (third line): the programme modules they may read, whatever their role, and nothing they may change there. */
export const AUDITOR_READ_MODS = ["overview", "frameworks", "controls", "evidence", "policies", "risk", "issues", "audits", "vendors", "people", "access", "auditlog", "reports", "commitments", "ai", "appsec", "trust", "questionnaires"];
/** Whether a duty in force lets this person read a module their role does not open (`opens`): the one place that says so. */
export const dutyReads = (opens: (mod: string) => boolean, effective: readonly Duty[], mod: string): boolean => !opens(mod) && effective.includes("internal_auditor") && AUDITOR_READ_MODS.includes(mod);
