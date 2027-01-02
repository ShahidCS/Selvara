/* Which added duties do something for a member today (owner decision of 2026-12-29: a duty that opens and decides nothing is labelled "Recorded
   only"). Nothing here lists duties by hand: each answer comes from the rules that read them, asked with and without the duty, so a duty a rule
   starts to read loses the label by itself. The rules: the modules a duty lets a person read (dutyReads), who decides a request (deciderBase,
   decidesByDuty), the duty the company requires for a risk acceptance (rulesWs ACCEPTANCE_AUTHORITY) and who decides a personal data breach
   (incidentDecision breachDeciders, asked for a company where nobody else holds a duty that decides one). Contract: SOD_MATRIX sections 25 and 41. */
import { AUDITOR_READ_MODS, COMMITTEE_KINDS, DUTY_ROLES, EXTRA_DUTIES, deciderBase, decidesByDuty, dutyReads, type Duty } from "./duties";
import { settingOf, type SettingValue, type Tier } from "./governance";
import { ACCEPTANCE_AUTHORITY, FOUR_EYES_DECIDED_IN } from "./rulesWs";
import { BREACH_SETTING, breachDeciders, breachSettingOf } from "./incidentDecision";

export interface DutyHolder { role: string; tier: Tier; /** Their duties in force. */ effective: readonly Duty[]; /** Whether their role opens a module. */ opens: (mod: string) => boolean; /** The company's settings in force. */ settings: Record<string, SettingValue> }
/** Every kind a rule could treat differently, and who such a request asks for. */
const KINDS = [...new Set([...Object.keys(FOUR_EYES_DECIDED_IN), ...COMMITTEE_KINDS])]; const ASKED = [["admin"], ["admin", "owner"]];
/** Whether they could decide a breach, in a company where two admins without duties are the only other people. */
const decidesBreach = (p: DutyHolder, duties: readonly Duty[]): boolean => {
  const admin = (id: string) => ({ id, name: id, role: "admin", duties: [], active: true });
  return breachDeciders(breachSettingOf(settingOf(p.settings, BREACH_SETTING)), [{ id: "me", name: "me", role: p.role, duties, active: true }, admin("a"), admin("b")], { leadId: null }).deciders.some((m) => m.id === "me");
};
/** Whether holding this duty changes what the person may open or decide today. */
export function dutyDoes(p: DutyHolder, duty: Duty): boolean {
  const without = p.effective.filter((x) => x !== duty); const held = [...without, duty];
  if (AUDITOR_READ_MODS.some((m) => dutyReads(p.opens, held, m) !== dutyReads(p.opens, without, m))) return true;
  if (decidesBreach(p, held) !== decidesBreach(p, without)) return true;
  return KINDS.some((kind) => ASKED.some((asked) => {
    const base = deciderBase(p.role, held, p.tier, kind, asked);
    return base !== deciderBase(p.role, without, p.tier, kind, asked) || decidesByDuty(p.role, held, p.tier, kind, asked) !== decidesByDuty(p.role, without, p.tier, kind, asked)
      || (kind in ACCEPTANCE_AUTHORITY && settingOf(p.settings, ACCEPTANCE_AUTHORITY[kind]) === duty && asked.includes(base));
  }));
}
/** The duties that would be recorded only for this person, among those that can be added. */
export const recordedOnly = (p: DutyHolder): Duty[] => EXTRA_DUTIES.filter((x) => !dutyDoes(p, x));
/** The duties that do nothing for any role that can hold them (a group's members can have any of these roles). */
export const recordedForAll = (p: { tier: Tier; settings: Record<string, SettingValue>; opens: (role: string, mod: string) => boolean }): Duty[] =>
  EXTRA_DUTIES.filter((x) => !DUTY_ROLES.some((role) => dutyDoes({ ...p, role, effective: [], opens: (m) => p.opens(role, m) }, x)));
export const RECORDED_ONLY = "Recorded only";
export const RECORDED_ONLY_HELP = "This duty is kept on the member's record and counts when duties are checked for conflicts. It does not open a module or let them decide anything yet: their role still sets what they can do.";
/** The end of the notice to a person who was given such a duty. */
export const RECORDED_ONLY_NOTICE = " It is recorded only: it does not open a module or let you decide anything yet, and your role stays the same.";
