/* Shared vendor rules (owner decisions of 2026-12-06: item 12 vendor tiers and reassessment cadence, item 2 the number of people a Critical
 * vendor's onboarding takes, and the vendor question set). Pure functions and constants, no browser state: the server enforces them
 * (server/ws/vendors.ts, server/vendorportal.ts) and the demonstration's services apply the same ones (services/vendorSettings.ts,
 * features/vendors). Messages are the ones people see. Contract: docs/security/SOD_MATRIX.md, Vendor rows. */
import full from "@/data/vendorQuestionsFull.json";
import short from "@/data/vendorQuestions.json";

/* ---------- tiers (spec board 6: four tiers, with High) ---------- */
export const VENDOR_TIER_LIST = ["Critical", "High", "Medium", "Low"] as const;
export type VendorTier = (typeof VENDOR_TIER_LIST)[number];
export const isVendorTier = (v: unknown): v is VendorTier => typeof v === "string" && (VENDOR_TIER_LIST as readonly string[]).includes(v);
/** Spec board 6.G3 tier weights (Critical 4, High 3, Medium 2, Low 1). Used where a vendor's tier is weighed or ranked; the residual risk and
 *  recommendation engine of 6.G3 is not built yet (it needs the computed control score of 6.G2). */
export const VENDOR_TIER_WEIGHT: Readonly<Record<VendorTier, number>> = { Critical: 4, High: 3, Medium: 2, Low: 1 };
/** A tier's weight; an unknown tier weighs as Critical (deny by default: treated as the most important). */
export const tierWeight = (tier: unknown): number => (isVendorTier(tier) ? VENDOR_TIER_WEIGHT[tier] : VENDOR_TIER_WEIGHT.Critical);

/* ---------- reassessment cadence by tier (spec board 6.G10; configurable by a Company Admin) ---------- */
export type VendorCadence = Record<VendorTier, number>;
export const CADENCE_DEFAULTS: Readonly<VendorCadence> = { Critical: 6, High: 12, Medium: 24, Low: 36 };
export const CADENCE_MIN = 1; export const CADENCE_MAX = 60;
/** The company's cadence as stored, each tier checked; a missing or malformed record (or any bad value in it) gives the defaults. */
export function cadenceOf(stored: unknown): VendorCadence {
  const r = cadenceInput(stored); return "error" in r ? { ...CADENCE_DEFAULTS } : r.cadence;
}
/** Validates a cadence a Company Admin asks for: whole months, each tier 1 to 60, and a higher tier never reviewed less often than a lower one. */
export function cadenceInput(raw: unknown): { cadence: VendorCadence } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Give the months for each tier." };
  const o = raw as Record<string, unknown>; const out = {} as VendorCadence;
  for (const t of VENDOR_TIER_LIST) {
    const v = o[t]; const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < CADENCE_MIN || n > CADENCE_MAX) return { error: `${t}: enter whole months from ${CADENCE_MIN} to ${CADENCE_MAX}.` };
    out[t] = n;
  }
  for (let i = 1; i < VENDOR_TIER_LIST.length; i++) {
    const hi = VENDOR_TIER_LIST[i - 1]; const lo = VENDOR_TIER_LIST[i];
    if (out[hi] > out[lo]) return { error: `${hi} vendors cannot be reviewed less often than ${lo} vendors (${out[hi]} months is longer than ${out[lo]}).` };
  }
  return { cadence: out };
}
/** The tiers whose months differ, for the audit entry ("Critical 6 → 3 months"). */
export const cadenceChanges = (from: VendorCadence, to: VendorCadence) => VENDOR_TIER_LIST.filter((t) => from[t] !== to[t]).map((t) => `${t} ${from[t]} → ${to[t]} months`);
/** The months between reviews for a tier under the company's cadence (an unknown tier gets the shortest, the Critical one). */
export const monthsFor = (cadence: VendorCadence, tier: unknown): number => (isVendorTier(tier) ? cadence[tier] : cadence.Critical);

/* ---------- Critical vendor onboarding: how many people it takes (owner decision 2) ---------- */
/** The initiator (the admin or owner who starts the approval) and the approvers after them, counted together. Default 3: the initiator and two
 *  other approvers. At least 2, so nobody ever approves alone; at most 5. */
export const CRITICAL_PEOPLE = { default: 3, min: 2, max: 5 } as const;
/** The count as stored; missing or malformed gives the default. */
export function criticalPeopleOf(stored: unknown): number {
  return typeof stored === "number" && Number.isInteger(stored) && stored >= CRITICAL_PEOPLE.min && stored <= CRITICAL_PEOPLE.max ? stored : CRITICAL_PEOPLE.default;
}
export function criticalPeopleInput(raw: unknown): { people: number } | { error: string } {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < CRITICAL_PEOPLE.min || n > CRITICAL_PEOPLE.max) return { error: `Choose ${CRITICAL_PEOPLE.min} to ${CRITICAL_PEOPLE.max} people. Nobody approves a Critical vendor alone.` };
  return { people: n };
}
/** How many approvals a Critical onboarding request needs besides its initiator's own (the initiator never votes on their own request). */
export const approvalsNeeded = (people: number) => criticalPeopleOf(people) - 1;
/** "two other approvers": the approvers after the initiator. */
export function othersText(people: number): string {
  const n = criticalPeopleOf(people) - 1; const words = ["no", "one", "two", "three", "four"];
  return `${words[n] ?? n} other approver${n === 1 ? "" : "s"}`;
}
/** "the initiator and two other approvers" */
export const peopleText = (people: number): string => `the initiator and ${othersText(people)}`;
/** "Awaiting approval (Critical tier: 1 of 2 approvals)." for a pending Critical onboarding request. */
export const awaitingText = (a: { needs: number; approvals: unknown[] } | undefined): string =>
  a ? `Awaiting approval (Critical tier: ${a.approvals.length} of ${a.needs} approval${a.needs === 1 ? "" : "s"}).` : "Awaiting approval (Critical tier).";
export const CRITICAL_APPROVERS_KIND = "vendor.settings.critical-approvers";
export const CRITICAL_APPROVERS_TTL_H = 72;

/* ---------- vendor question set presets (owner decision, 2026-12-06) ---------- */
/** A question as the vendor answers it. `weight` (1 to 3) and the CAIQ v4 / SIG fields are on the full set only. */
export interface VendorQuestion { domain: string; id: string; text: string; critical: boolean; evidence: string; weight?: number; caiq?: string; sig?: string }
/** The full assessment of the third-party risk board (40 weighted questions in 10 domains, 9 critical) and the 12 questions of the vendor
 *  portal board. Board text kept. CAIQ v4 and SIG mapping: "Not mapped" (deferred until the SIG licence terms are checked). */
export const FULL_QUESTIONS: readonly VendorQuestion[] = (full as { questions: VendorQuestion[] }).questions;
export const SHORT_QUESTIONS: readonly VendorQuestion[] = (short as { questions: VendorQuestion[] }).questions;
export type VendorPreset = "full" | "short";
/** Critical and High vendors answer the full set; Medium and Low the short one. An unknown tier gets the full set (deny by default). */
export const presetFor = (tier: unknown): VendorPreset => (tier === "Medium" || tier === "Low" ? "short" : "full");
/** The questions of a tier's preset, copied (a questionnaire keeps its own copy: a later tier change never touches one already sent). */
export const presetQuestions = (tier: unknown): VendorQuestion[] => (presetFor(tier) === "full" ? FULL_QUESTIONS : SHORT_QUESTIONS).map((q) => ({ ...q }));
export const PRESET_LABEL: Record<VendorPreset, string> = { full: `Full assessment (${FULL_QUESTIONS.length} questions)`, short: `Short assessment (${SHORT_QUESTIONS.length} questions)` };
/** "Full assessment (40 questions), for Critical and High vendors" */
export const presetText = (tier: unknown) => `${PRESET_LABEL[presetFor(tier)]}, for ${presetFor(tier) === "full" ? "Critical and High" : "Medium and Low"} vendors`;

/* ---------- sending the questionnaire ---------- */
/** The shortest time a contact gets to answer, and the usual one (days). */
export const ANSWER_DAYS_MIN = 3; const ANSWER_DAYS_USUAL = 14;
/** The answer date an emailed questionnaire is sent with, in days from now: never after the link stops working (`linkDays`, the company's
 *  setting). Nothing given: the usual time, or the link's lifetime when that is shorter. */
export function answerDaysInput(raw: unknown, linkDays: number): { days: number } | { error: string } {
  const days = raw === undefined || raw === null || raw === "" ? Math.min(ANSWER_DAYS_USUAL, linkDays) : Math.round(Number(raw));
  return days >= ANSWER_DAYS_MIN && days <= linkDays ? { days } : { error: `Choose an answer date ${ANSWER_DAYS_MIN} to ${linkDays} days ahead: the link in the email works for ${linkDays} days.` };
}
/** The answer dates offered: the usual steps the link lasts for, and its last day. */
export const answerDayChoices = (linkDays: number): number[] => [...new Set([7, 14, 21, 30].filter((x) => x <= linkDays).concat(linkDays))];
/** Whom a questionnaire goes to when no member has the Vendor role: that role is not given to new members. */
export const SEND_BY_EMAIL = "Send the questionnaire by email to the vendor's contact.";
/** What cancelling a questionnaire does for its contact: one sent by email ends with an email, while email is set up. */
export const cancelledEffect = (byEmail: boolean, mail: boolean): string => !byEmail ? "The contact no longer sees it."
  : `Its link stops working at once${mail ? ", and the contact is told by email without the reason." : ". Email is not set up, so tell the contact yourself."}`;
export const MAIL_FIRST = "Email is not set up for this platform yet, so the questionnaire cannot go to the vendor's contact. Ask the platform team to set it up first.";
export const NO_OTHER_MEMBER = (mail: boolean) => (mail ? "No other member has the Vendor role. Cancel this questionnaire, then send it by email to the vendor's new contact." : "No other member has the Vendor role, and email is not set up for this platform yet. Ask the platform team to set it up, then cancel this questionnaire and send it to the vendor's new contact by email.");
