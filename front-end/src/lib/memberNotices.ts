/* What a member reads in the app about a change of their own access, the same on the server (server/memberNotices.ts) and in the
   demonstration (services/team.ts). It names neither who changed it nor why. Nobody is told in the app or by email that they were suspended
   or removed (owner decision 2026-12-29: that stays with the company's HR process). */
import { ROLE_LABEL } from "./rules";

const role = (r: string) => ROLE_LABEL[r] ?? r;
export const roleChangedText = (company: string, from: string, to: string) => `Your role in ${company} changed from ${role(from)} to ${role(to)}. The menu shows what you can open now. Ask a company admin if you did not expect it.`;
export const resumedText = (company: string) => `Your access to ${company} was resumed. Delegations and extra duties that ended are not given back: ask a company admin for the ones you still need.`;
