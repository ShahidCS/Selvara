/* Governance settings registry (DECISIONS.md "Role journeys review" 1, 6, 7 and 8; ROLE_JOURNEYS_REVIEW.md section 13.2; migration 0035).
   One catalogue of a company's policy choices, shared by the server (the control) and the screens (which only show it).

   Three layers, strictest wins:
   1. the plan tier (Standard or Regulated) gives each setting its default and, in Regulated, a limit: the least strict value allowed;
   2. Selvara platform staff, per company, set the tier and may lock a setting at its current value (a regulator's requirement), through a
      four-eyes platform request;
   3. the Company Owner, or a company admin the owner delegated settings to, sets a value within the limit, unless it is locked.

   Change control: tightening applies at once (one person, audited); loosening needs a reason of SETTING_LOOSEN_REASON_MIN characters and a
   second company admin (never the requester). Deny by default: an unknown or invalid stored value reads as the strictest value. Phase 1 holds
   the risk settings; later phases add the rest of the catalogue (review section 13.2). Draft for compliance review. */

import { isAssistedSetting, NEED_SECOND_ADMIN_SETTING } from "./rules";

export type Tier = "standard" | "regulated";
export const TIERS: Tier[] = ["standard", "regulated"];
export const TIER_LABEL: Record<Tier, string> = { standard: "Standard", regulated: "Regulated" };
export const isTier = (v: unknown): v is Tier => v === "standard" || v === "regulated";
export type SettingValue = string | number;

interface Base { key: string; area: string; label: string; help: string }
/** A choice from a list, ordered strictest first. */
/** `fourEyes`: every change, tighter or looser, needs a reason and a second admin (SSO phase S3: enforcing single sign-on can lock people out). */
export interface EnumDef extends Base { kind: "enum"; options: { value: string; label: string }[]; std: string; reg: string; limitReg?: string; fourEyes?: true }
/** A whole number in [min, max]; `stricter` says which way is stricter. */
export interface IntDef extends Base { kind: "int"; min: number; max: number; unit: string; stricter: "lower" | "higher"; std: number; reg: number; limitReg?: number }
export type SettingDef = EnumDef | IntDef;

export const OWNER_ACCEPT = { never: "never", concurrence: "concurrence", alone: "alone" } as const;
export type OwnerAccept = (typeof OWNER_ACCEPT)[keyof typeof OWNER_ACCEPT];

/** Phase 4d: the risk categories (lib/rulesWs.ts RISK_CATEGORIES) and their appetite setting keys. */
export const RISK_APPETITE_KEYS: readonly (readonly [string, string])[] = [["Technology", "risk.appetite.technology"], ["People", "risk.appetite.people"], ["Third party", "risk.appetite.thirdParty"],
  ["AI", "risk.appetite.ai"], ["Operational", "risk.appetite.operational"], ["Compliance", "risk.appetite.compliance"], ["AML", "risk.appetite.aml"]];
/** The appetite per category in force (11, Moderate, for a category not listed). */
export const appetiteOf = (values: Record<string, SettingValue> | null | undefined): Record<string, number> =>
  Object.fromEntries(RISK_APPETITE_KEYS.map(([cat, key]) => [cat, settingOf<number>(values, key)]));
export const GOVERNANCE: SettingDef[] = [
  { key: "risk.ownerMayAccept", area: "Risk", kind: "enum", label: "The risk's owner may record its acceptance",
    help: "Never: someone other than the owner records it. With concurrence: the owner records it and a Company Admin or Risk Analyst who did not own, edit or submit the risk concurs before it applies. Alone: the owner records it within their own authority.",
    options: [{ value: "never", label: "Never" }, { value: "concurrence", label: "With second-line concurrence" }, { value: "alone", label: "Alone" }],
    std: "concurrence", reg: "concurrence", limitReg: "concurrence" },
  { key: "risk.maxAcceptanceMonths", area: "Risk", kind: "int", label: "Longest acceptance", unit: "months", min: 3, max: 24, stricter: "lower",
    help: "How far ahead an acceptance may run before it expires and the risk is reviewed again.", std: 12, reg: 12, limitReg: 12 },
  { key: "risk.reviewMonthsHigh", area: "Risk", kind: "int", label: "Review cadence, High and Extreme risks", unit: "months", min: 1, max: 12, stricter: "lower",
    help: "The scheduler asks the owner to review an open High or Extreme risk this often.", std: 3, reg: 3, limitReg: 3 },
  { key: "risk.reviewMonthsMedium", area: "Risk", kind: "int", label: "Review cadence, Medium risks", unit: "months", min: 1, max: 12, stricter: "lower",
    help: "The scheduler asks the owner to review an open Medium risk this often.", std: 6, reg: 6, limitReg: 6 },
  { key: "risk.reviewMonthsLow", area: "Risk", kind: "int", label: "Review cadence, Low risks", unit: "months", min: 1, max: 24, stricter: "lower",
    help: "The scheduler asks the owner to review an open Low risk this often.", std: 12, reg: 12, limitReg: 12 },
  /* Phase 4d (review section 1.1 item 8, gaps O3, O6, O16): who records an acceptance, and when a second person decides it. */
  { key: "risk.acceptNeedsApproved", area: "Risk", kind: "enum", label: "Acceptance needs an Approved review",
    help: "Required: a risk is accepted only once its assessment was submitted and approved (Draft, Changes requested or Submitted risks are not).",
    options: [{ value: "required", label: "Required" }, { value: "optional", label: "Optional" }], std: "required", reg: "required", limitReg: "required" },
  { key: "risk.analystMayAccept", area: "Risk", kind: "enum", label: "A Risk Analyst may record an acceptance",
    help: "No: the second line challenges and concurs, and does not accept risks itself. Yes: an analyst records acceptances up to a Medium residual.",
    options: [{ value: "no", label: "No" }, { value: "yes", label: "Yes, up to Medium" }], std: "no", reg: "no", limitReg: "no" },
  { key: "risk.fourEyesFrom", area: "Risk", kind: "enum", label: "Second person on an acceptance, from residual band",
    help: "From this band an acceptance waits for a second person who did not own, edit, submit or record the risk. High residuals go to the Risk Committee (on the Regulated plan, only its members decide). Above 15 Board evidence is always verified.",
    options: [{ value: "low", label: "Low (every acceptance)" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }], std: "high", reg: "medium", limitReg: "medium" },
  // Gap G4 (review section 13.2, "Acceptance authority per residual band"): which duty the second person must hold, by band. "Any" keeps the
  // rule of phase 4d (an admin or Process Owner who did not own, edit, submit or record the risk; on Regulated a High one is the Risk Committee).
  { key: "risk.authority.medium", area: "Risk", kind: "enum", label: "Who gives the second approval, Low and Medium residuals",
    help: "When a Low or Medium acceptance waits for a second person (see above), who gives it. A Risk Manager here is a Company Admin or Process Owner (on the Regulated plan, a Process Owner or Compliance Lead) who also holds the Risk Manager duty: add it in Team & Rules › Duties. A Risk Analyst holds the duty by role but does not give this approval. While nobody qualifies, an acceptance is refused when it is recorded. Never the risk's owner, editor, submitter or the person who recorded it.",
    options: [{ value: "risk_manager", label: "A Risk Manager" }, { value: "any", label: "Any eligible second person" }], std: "any", reg: "any" },
  { key: "risk.authority.high", area: "Risk", kind: "enum", label: "Who gives the second approval, High residuals",
    help: "A High acceptance goes to the Risk Committee. Here: a Risk Committee member, a Compliance Lead, or (Standard plan only) any eligible second person. A Compliance Lead must also be able to decide a High acceptance: as a Company Admin or Process Owner (Standard plan), or as a Risk Committee member. While nobody qualifies, an acceptance is refused when it is recorded. Above 15, Board evidence is always verified.",
    options: [{ value: "risk_committee", label: "A Risk Committee member" }, { value: "compliance_lead", label: "A Compliance Lead" }, { value: "any", label: "Any eligible second person" }], std: "any", reg: "risk_committee", limitReg: "risk_committee" },
  ...RISK_APPETITE_KEYS.map(([cat, key]) => ({ key, area: "Risk appetite", kind: "int" as const, label: `Appetite, ${cat}`, unit: "current score", min: 1, max: 25, stricter: "lower" as const,
    help: `An open ${cat} risk whose current score is at or above this is above appetite and needs treatment. Moderate is 11.`, std: 11, reg: 11 })),
  /* Phase 3a (ROLE_JOURNEYS_REVIEW.md section 13.5): how long outside and privileged access lasts. The scheduler (jobs 16 to 20) warns
     before it ends and ends it. Recommendations, for compliance review. */
  { key: "trust.grantDays", area: "Outside access", kind: "int", label: "Trust Center document access", unit: "days", min: 7, max: 365, stricter: "lower",
    help: "How long a person keeps the documents under NDA they were granted. They are emailed 14 days before it ends; a new approval starts the period again.", std: 90, reg: 90, limitReg: 180 },
  { key: "trust.ndaMonths", area: "Outside access", kind: "int", label: "Trust Center NDA acceptance", unit: "months", min: 3, max: 24, stricter: "lower",
    help: "How long a person's acceptance of the NDA opens documents. After it, or when a new NDA version is published, they read and accept it again.", std: 12, reg: 12, limitReg: 12 },
  { key: "vendor.linkDays", area: "Outside access", kind: "int", label: "Vendor questionnaire link", unit: "days", min: 7, max: 30, stricter: "lower",
    help: "How long a questionnaire link sent by email works. The contact is reminded 7 and 2 days before it stops; the company can send a new one.", std: 30, reg: 14 },
  { key: "auditor.idleDays", area: "Outside access", kind: "int", label: "External Auditor membership with no live engagement", unit: "days", min: 7, max: 90, stricter: "lower",
    help: "An External Auditor whose engagement access has ended leaves the company after this long without a new one. They and the admins are told 7 days before.", std: 30, reg: 14 },
  { key: "access.privilegedDays", area: "Access", kind: "int", label: "Privileged access grant", unit: "days", min: 1, max: 180, stricter: "lower",
    help: "A privileged access grant (an admin level or a privileged system) ends after this long unless it is granted again. The holder is told 7 days before.", std: 90, reg: 30, limitReg: 90 },
  { key: "access.recertMonths", area: "Access", kind: "int", label: "Access recertification, all accounts", unit: "months", min: 3, max: 12, stricter: "lower",
    help: "The scheduler opens an access review of all accounts this often (privileged accounts are reviewed every quarter as well), unless the admins already started one in the period.", std: 12, reg: 6, limitReg: 6 },
  /* Phase 4b (review section 1.1 item 11): files from outside the company go live only once scanned. */
  { key: "upload.outsideUnscanned", area: "Outside access", kind: "enum", label: "Files from vendors when no malware scanner is set up",
    help: "Refuse: a vendor's evidence upload is refused until the platform's malware scanner is configured. Accept: it is stored, marked Not scanned, and the request is logged.",
    options: [{ value: "refuse", label: "Refuse" }, { value: "accept", label: "Accept, marked Not scanned" }], std: "refuse", reg: "refuse", limitReg: "refuse" },
  /* Phase 4c (review section 1.1 items 2 and 6, section 13.2 Controls and Evidence): manual test integrity and evidence validity. */
  { key: "controls.testEvidence", area: "Controls", kind: "enum", label: "A manual test Pass names its evidence",
    help: "Required: a Pass names an accepted, unexpired evidence item linked to a control the test covers, accepted by someone other than the tester. Optional: the evidence may be left out.",
    options: [{ value: "required", label: "Required" }, { value: "optional", label: "Optional" }], std: "required", reg: "required", limitReg: "required" },
  { key: "controls.testSignoff", area: "Controls", kind: "enum", label: "Reviewer sign-off on a manual test Pass",
    help: "A Pass waits for a second person (not the tester, not an owner of a covered control) before it moves the controls. High-risk controls: only when a covered control is mapped to a High or Extreme risk. A Fail is recorded at once.",
    options: [{ value: "all", label: "All tests" }, { value: "high", label: "High-risk controls" }, { value: "off", label: "Off" }], std: "off", reg: "all", limitReg: "high" },
  { key: "controls.testSample", area: "Controls", kind: "enum", label: "Population and sample on a manual test Pass",
    help: "Required: a Pass records how many items there were and how many were checked.",
    options: [{ value: "required", label: "Required" }, { value: "optional", label: "Optional" }], std: "optional", reg: "required", limitReg: "required" },
  { key: "evidence.validityMonths", area: "Evidence", kind: "int", label: "Evidence validity", unit: "months", min: 1, max: 24, stricter: "lower",
    help: "Accepted evidence of the kind Other, and any kind without a period of its own, counts for this long from its acceptance (a reviewer may set an earlier day). Its collector is told 30 and 7 days before; once expired, it no longer supports a Pass.", std: 12, reg: 12, limitReg: 12 },
  { key: "evidence.screenshotValidityMonths", area: "Evidence", kind: "int", label: "Evidence validity, screenshots", unit: "months", min: 1, max: 12, stricter: "lower",
    help: "As above, for evidence of the kind Configuration screenshot (a configuration shown on one day goes stale sooner). Evidence of type Screenshot with no kind is read as this kind.", std: 3, reg: 3, limitReg: 3 },
  // Gap G4 (review section 13.2): a period per kind of evidence (lib/rulesWs.ts EVIDENCE_KINDS). "Evidence validity" is the kind Other and the
  // screenshot setting the kind Configuration screenshot, as before; the three below are new and apply only to evidence given that kind.
  { key: "evidence.validityMonths.pentest", area: "Evidence", kind: "int", label: "Evidence validity, penetration tests", unit: "months", min: 1, max: 24, stricter: "lower",
    help: "Accepted evidence of the kind Penetration test counts for this long from its acceptance.", std: 12, reg: 12, limitReg: 12 },
  { key: "evidence.validityMonths.certification", area: "Evidence", kind: "int", label: "Evidence validity, SOC and ISO reports", unit: "months", min: 1, max: 24, stricter: "lower",
    help: "Accepted evidence of the kind SOC or ISO report counts for this long from its acceptance (a report covers a period; plan for the next one).", std: 12, reg: 12, limitReg: 12 },
  { key: "evidence.validityMonths.accessReview", area: "Evidence", kind: "int", label: "Evidence validity, access reviews", unit: "months", min: 1, max: 12, stricter: "lower",
    help: "Accepted evidence of the kind Access review counts for this long from its acceptance.", std: 3, reg: 3, limitReg: 3 },
  /* Incidents (owner decision O2 of 2027-01-01; lib/incidentDecision.ts breachDeciders): strictest first. "Any other Company Admin" may be chosen on the
     Regulated plan too (O7), so there is no limit. */
  { key: "incident.breachDecider", area: "Incidents", kind: "enum", label: "Who decides whether an incident is a personal data breach",
    help: "Never somebody who leads the incident or led it. By duty: a Privacy Officer, else the Compliance Lead, else another Company Admin (the decision then says why). Two people: the same person decides and a second Company Admin confirms. Every decision is kept with its reasons. Draft for compliance review.",
    options: [{ value: "two", label: "Two people: by duty, and a second Company Admin confirms" }, { value: "duty", label: "A Privacy Officer, else the Compliance Lead, else another Company Admin" }, { value: "admin", label: "Any other Company Admin" }],
    std: "duty", reg: "duty" },
  { key: "member.dormantDays", area: "Access", kind: "int", label: "Dormant member", unit: "days", min: 30, max: 180, stricter: "lower",
    help: "A member who has not signed in for this long is flagged to the company admins, who decide whether they leave (People, Offboard).", std: 60, reg: 45 },
  /* SSO phase S4 (SSO_SCIM_PLAN section 4.6 and 4.7): provisioning by the company's identity provider. Turning it on is a loosening (a
     second admin approves); Professional and Enterprise only, checked by the server. */
  { key: "scim.enabled", area: "Identity", kind: "enum", label: "Provisioning by your identity provider (SCIM)",
    help: "On: the identity provider may add, update, deactivate and remove members through SCIM with an approved token, only at the company's verified email domains and only as Member. Off: every SCIM request is refused.",
    options: [{ value: "off", label: "Off" }, { value: "on", label: "On" }], std: "off", reg: "off" },
  /* SSO phase S2b (SSO_SCIM_PLAN section 4.4, decision D4): the second step after single sign-on. Trusting the identity provider is a loosening
     (a second admin approves); it applies only to sign-ins whose token says a second factor was used, after a connection test showed the
     provider says so, and never to company admins on the Regulated plan. */
  { key: "sso.mfa", area: "Identity", kind: "enum", label: "Second step after single sign-on",
    help: "Selvara: after single sign-on, people still confirm with their authenticator app or passkey. Identity provider: Selvara trusts the provider's own second factor when its sign-in says one was used (otherwise Selvara asks); company admins on the Regulated plan always use Selvara's.",
    options: [{ value: "selvara", label: "Selvara's authenticator or passkey" }, { value: "idp", label: "The identity provider's, when it says one was used" }], std: "selvara", reg: "selvara" },
  /* SSO phase S3 (SSO_SCIM_PLAN section 4.5, decisions D5 and D6): enforcing single sign-on, and joining at the first single sign-on. Every
     change to enforcement needs a second admin; turning it on also needs an active connection an admin has signed in through, and at least
     one break-glass admin (server/sso/enforce.ts). Joining at first sign-in (JIT) is a loosening and gives Member only. */
  { key: "sso.enforce", area: "Identity", kind: "enum", label: "Single sign-on required", fourEyes: true,
    help: "Off: people choose single sign-on or their Selvara password. Verified domains: everyone whose email is in one of the company's verified domains must use single sign-on (External Auditors and vendor contacts at other domains are not affected). Everyone: every member must, so it is refused while an active member is outside the verified domains, and nobody outside them can be invited or added while it is in force. The break-glass admins (Team & Rules › Single sign-on) keep their password and second step for an outage; each use alerts every admin. Turning the connection off suspends this. A plan without single sign-on pauses it: the setting is kept, and it applies again once the plan includes it and nobody would be locked out.",
    options: [{ value: "all", label: "Everyone" }, { value: "domain", label: "People in the verified domains" }, { value: "off", label: "Off" }], std: "off", reg: "off" },
  { key: "sso.jit", area: "Identity", kind: "enum", label: "Join at the first single sign-on",
    help: "On: a person whose email is in a verified domain and who has no membership becomes a Member the first time they sign in through the company's identity provider. Off: only existing members sign in this way. Someone an admin removed or suspended never joins again this way.",
    options: [{ value: "off", label: "Off" }, { value: "on", label: "On, as Member" }], std: "off", reg: "off" },
  /* Sign-in links by email (CONTROLS AUTH-30; lib/magicLink.ts). Turning it on is a loosening (a reason and a second admin). The link replaces
     the password step only; the second step still follows. Not available on the Regulated plan. */
  { key: "auth.magicLink", area: "Identity", kind: "enum", label: "Sign-in links by email",
    help: "On: a member may ask for a single-use link, sent to their own email address, instead of typing their password; it works for 15 minutes and the authenticator code or passkey is still required. Off: people sign in with their password or single sign-on. Never offered to Company Admins, to Selvara platform staff, to a person without an authenticator, or where single sign-on is required. A person's mailbox then takes the place of their password, so turn it on only if your company's email is itself protected by multi-factor authentication.",
    options: [{ value: "off", label: "Off" }, { value: "on", label: "On" }], std: "off", reg: "off", limitReg: "off" },
  { key: "scim.bulkHold", area: "Identity", kind: "int", label: "SCIM changes held for review", unit: "changes in 10 minutes", min: 5, max: 100, stricter: "lower",
    help: "Deactivations and removals beyond this many in 10 minutes wait for a company admin to apply or discard them (a misconfigured identity provider cannot empty the company). Deactivating an admin always waits.", std: 20, reg: 10 },
];
export const SETTING_KEYS = GOVERNANCE.map((x) => x.key);
export const settingDef = (key: string): SettingDef | undefined => GOVERNANCE.find((x) => x.key === key);
export const SETTING_LOOSEN_REASON_MIN = 15;

/** 0 is the strictest; -1 for a value the setting does not take. */
export function strictRank(def: SettingDef, v: unknown): number {
  if (def.kind === "enum") return def.options.findIndex((o) => o.value === v);
  if (typeof v !== "number" || !Number.isInteger(v) || v < def.min || v > def.max) return -1;
  return def.stricter === "lower" ? v - def.min : def.max - v;
}
export const validValue = (def: SettingDef, v: unknown): v is SettingValue => strictRank(def, v) >= 0;
const strictest = (def: SettingDef): SettingValue => (def.kind === "enum" ? def.options[0].value : def.stricter === "lower" ? def.min : def.max);
/** The least strict value the tier allows (Standard: the loosest option; Regulated: the limit, if any). */
export function tierLimit(def: SettingDef, tier: Tier): SettingValue {
  if (tier === "regulated" && def.limitReg !== undefined) return def.limitReg;
  return def.kind === "enum" ? def.options[def.options.length - 1].value : def.stricter === "lower" ? def.max : def.min;
}
export const tierDefault = (def: SettingDef, tier: Tier): SettingValue => (tier === "regulated" ? def.reg : def.std);
export const withinLimit = (def: SettingDef, tier: Tier, v: SettingValue): boolean => strictRank(def, v) >= 0 && strictRank(def, v) <= strictRank(def, tierLimit(def, tier));
export type Change = "tighten" | "loosen" | "same";
/** Whether a change waits for a second admin: every loosening, and any change of a `fourEyes` setting. */
export const needsSecondAdmin = (def: SettingDef, from: SettingValue, to: SettingValue): boolean => changeOf(def, from, to) === "loosen" || (def.kind === "enum" && !!def.fourEyes);
/** What the form says before a change is sent: whether a second person decides it, and what happens next. `alone`: the company has no second admin. */
export function changeHelp(def: SettingDef, from: SettingValue, to: SettingValue, alone: boolean): { second: boolean; text: string } {
  const change = changeOf(def, from, to); if (change === "same") return { second: false, text: "Choose a different value." };
  if (!needsSecondAdmin(def, from, to)) return { second: false, text: "Stricter: applies at once." };
  if (isAssistedSetting(def.key)) return { second: true, text: `${change === "loosen" ? "Looser" : "Stricter"}: a second admin approves it (never you). Selvara platform staff decide it while you have no second admin.` };
  return { second: true, text: alone ? NEED_SECOND_ADMIN_SETTING : "Looser: a second admin approves it (never you). Selvara staff never decide it." };
}
export function changeOf(def: SettingDef, from: SettingValue, to: SettingValue): Change {
  const a = strictRank(def, from), b = strictRank(def, to);
  return a === b ? "same" : b < a ? "tighten" : "loosen";
}

/** What a company stores (tenant_settings.governance): its own values with their version, and the admins the owner delegated settings to. */
export interface StoredSetting { v: SettingValue; version: number; by: string; byId: string; at: number; reason?: string }
export interface CompanyGovernance { values: Record<string, StoredSetting>; delegates: string[] }
/** What the platform sets per company (governance_platform): the tier, and locks (key -> reason). */
export interface PlatformGovernance { tier: Tier; locks: Record<string, string> }
export const NO_GOVERNANCE: CompanyGovernance = { values: {}, delegates: [] };
export const DEFAULT_PLATFORM: PlatformGovernance = { tier: "standard", locks: {} };

/** A setting's value in force: the company's own (within the limit, unless locked) else the tier default; a stored value the setting does not
 *  take reads as the strictest value (deny by default). A lock keeps the value in force when it was set; a lock with no company value keeps
 *  the tier default. */
export function effective(def: SettingDef, p: PlatformGovernance, c: CompanyGovernance): SettingValue {
  const s = c.values[def.key];
  if (s === undefined) return tierDefault(def, p.tier);
  if (!validValue(def, s.v)) return strictest(def);
  return withinLimit(def, p.tier, s.v) ? s.v : tierLimit(def, p.tier);
}
export const effectiveAll = (p: PlatformGovernance, c: CompanyGovernance): Record<string, SettingValue> => Object.fromEntries(GOVERNANCE.map((d) => [d.key, effective(d, p, c)]));
/** Reads one setting from the values in force, falling back to the Standard default (for callers that hold no registry, such as the demo). */
export function settingOf<T extends SettingValue>(values: Record<string, SettingValue> | null | undefined, key: string): T {
  const def = settingDef(key)!; const v = values?.[key];
  return (v !== undefined && validValue(def, v) ? v : def.std) as T;
}

/** Who may change the company's settings: the Company Owner, or an active admin the owner delegated settings to. */
export const SETTINGS_WHO = "Only the Company Owner, or an admin the Company Owner delegated settings to, changes governance settings.";
export const settingsEditor = (c: { isOwner: boolean; delegated: boolean; isAdmin: boolean }): boolean => c.isAdmin && (c.isOwner || c.delegated);

/** Why this change cannot be asked for, or null. `from` is the value in force. */
export function settingChangeBlock(c: { def: SettingDef | undefined; platform: PlatformGovernance; from: SettingValue | undefined; to: unknown; reason: string; pending: boolean }): string | null {
  const { def } = c;
  if (!def) return "Unknown setting.";
  if (c.platform.locks[def.key] !== undefined) return `Selvara locked this setting for your company: ${c.platform.locks[def.key]}`;
  if (!validValue(def, c.to)) return def.kind === "enum" ? "Choose one of the listed options." : `Choose a whole number of ${def.unit} from ${def.min} to ${def.max}.`;
  if (!withinLimit(def, c.platform.tier, c.to)) return `Your plan (${TIER_LABEL[c.platform.tier]}) does not allow a value less strict than ${labelOf(def, tierLimit(def, c.platform.tier))}.`;
  if (c.from !== undefined && changeOf(def, c.from, c.to) === "same") return "That is already the value in force.";
  if (c.pending) return "A change to this setting is already awaiting approval.";
  if (c.from !== undefined && needsSecondAdmin(def, c.from, c.to as SettingValue) && c.reason.trim().length < SETTING_LOOSEN_REASON_MIN)
    return changeOf(def, c.from, c.to as SettingValue) === "loosen" ? `Loosening a setting needs a reason of at least ${SETTING_LOOSEN_REASON_MIN} characters.` : `Changing this setting needs a reason of at least ${SETTING_LOOSEN_REASON_MIN} characters.`;
  return null;
}
export function labelOf(def: SettingDef, v: SettingValue): string {
  if (def.kind === "enum") return def.options.find((o) => o.value === v)?.label ?? String(v);
  return `${v} ${def.unit}`;
}
/** Locks a platform request may set: keys of the catalogue, each with a reason of at least 10 characters. */
export function locksBlock(locks: unknown): string | null {
  if (!locks || typeof locks !== "object" || Array.isArray(locks)) return "Locks must be a list of settings with a reason each.";
  for (const [k, why] of Object.entries(locks as Record<string, unknown>)) {
    if (!settingDef(k)) return `Unknown setting: ${k}.`;
    if (typeof why !== "string" || why.trim().length < 10 || why.length > 300) return `Give the reason for locking ${settingDef(k)!.label} (10 to 300 characters).`;
  }
  return null;
}
/** What a request about a company's tier and locks changes, in words, for the person who approves it and the form that asks (SOD_MATRIX
 *  section 24): each lock with its setting, where it is and its reason. */
export interface GovernanceDiff { from: Tier; to: Tier; locks: { label: string; area: string; reason: string; isNew: boolean }[]; released: string[] }
export function governanceDiff(now: PlatformGovernance, next: PlatformGovernance): GovernanceDiff {
  const name = (k: string) => settingDef(k)?.label ?? k;
  return { from: now.tier, to: next.tier, locks: Object.entries(next.locks).map(([k, reason]) => ({ label: name(k), area: settingDef(k)?.area ?? "", reason, isNew: now.locks[k] === undefined })),
    released: Object.keys(now.locks).filter((k) => next.locks[k] === undefined).map(name) };
}
/** The company's settings with `key` set to `v`, as a new version (who, when, why). */
export function withSetting(c: CompanyGovernance, key: string, v: SettingValue, who: { by: string; byId: string }, at: number, reason?: string): CompanyGovernance {
  const version = (c.values[key]?.version ?? 0) + 1;
  return { ...c, values: { ...c.values, [key]: { v, version, by: who.by, byId: who.byId, at, ...(reason ? { reason } : {}) } } };
}
/** A stored governance document read defensively: anything not in the expected shape is left out (and the defaults apply). */
export function companyGovernanceOf(raw: unknown): CompanyGovernance {
  const o = (raw && typeof raw === "object" ? raw : {}) as { values?: unknown; delegates?: unknown };
  const values = o.values && typeof o.values === "object" && !Array.isArray(o.values) ? (o.values as Record<string, StoredSetting>) : {};
  const delegates = Array.isArray(o.delegates) ? o.delegates.filter((x): x is string => typeof x === "string") : [];
  return { values, delegates };
}
export function platformGovernanceOf(raw: { tier?: unknown; locks?: unknown } | null | undefined): PlatformGovernance {
  const locks = raw?.locks && typeof raw.locks === "object" && !Array.isArray(raw.locks) ? Object.fromEntries(Object.entries(raw.locks as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string> : {};
  return { tier: isTier(raw?.tier) ? raw!.tier as Tier : "standard", locks };
}
