/* What a member reads in the app about a change of their own access, the same on the server (server/memberNotices.ts) and in the
   demonstration (services/team.ts). It names neither who changed it nor why; a duty that one company admin gives or takes away on their own
   names that admin. Nobody is told in the app or by email that they were suspended
   or removed (owner decision 2026-12-29: that stays with the company's HR process). */
import { DUTY_LABEL, type Duty } from "./duties";
import { RECORDED_ONLY_NOTICE } from "./dutyEffect";
import { roleName as role } from "./rules";

export const roleChangedText = (company: string, from: string, to: string) => `Your role in ${company} changed from ${role(from)} to ${role(to)}. The menu shows what you can open now. Ask a company admin if you did not expect it.`;
export const resumedText = (company: string) => `Your access to ${company} was resumed. Delegations and extra duties that ended are not given back: ask a company admin for the ones you still need.`;
/** `by`: the one admin who gave it; without it, a second admin approved it or the identity provider's groups gave it. `recorded`: it opens and decides nothing. */
export const dutyGivenText = (company: string, duty: Duty, x: { by?: string; recorded?: boolean } = {}) => `${x.by ? `${x.by} gave you` : "You were given"} the ${DUTY_LABEL[duty]} duty in ${company}.${x.recorded ? RECORDED_ONLY_NOTICE : ""}`;
export const dutyTakenText = (company: string, duty: Duty, by?: string) => (by ? `${by} took the ${DUTY_LABEL[duty]} duty away from you in ${company}.` : `The ${DUTY_LABEL[duty]} duty was taken away from you in ${company}.`);
