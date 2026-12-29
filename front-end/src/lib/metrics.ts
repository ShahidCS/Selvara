import { DATA } from "./data";
import { frameworksInScope, fwAssessed, fwReadiness } from "./frameworks";
import { ISSUE_SEVERITIES } from "./rulesWs";
import { aboveAppetite, riskOpen, sCur } from "./riskData";

/* One source for every posture count (UI review v0.4 B1). Each list below is the only definition of its figure: the Overview, Reports, the board
   pack, the posture brief, the Risk dashboard, the notifications and the focus card all count these lists, so they cannot disagree. */
export { riskOpen, sInh, sCur, sRes, aboveAppetite, RISK_APPETITE } from "./riskData";

/** Open risks at or above appetite, highest current score first. */
export const risksAboveAppetite = () => DATA.risks.filter(aboveAppetite).sort((a, b) => sCur(b) - sCur(a));
/** Issues not closed. */
export const openIssues = () => DATA.issues.filter((i) => i.status !== "Closed");
/** The open issues somebody linked to this control: nothing opens one by itself when a control fails. */
export const openIssuesOf = (controlId: string) => openIssues().filter((i) => (i.linkedControls ?? []).includes(controlId));
/** The open issues by severity, most severe first, with the tone each severity's bar or segment has (Critical in ink, so no two neighbours look alike). */
const SEV_TONE = { Critical: "ink", High: "bad", Medium: "warn", Low: "muted" } as const;
export const openIssuesBySeverity = () => ISSUE_SEVERITIES.map((s) => ({ label: s as string, value: openIssues().filter((i) => i.sev === s).length, tone: SEV_TONE[s] }));
/** Days until an issue is due, from its list text ("Overdue 7d" is -7, "Due 14d" is 14, or a date); one without a readable day comes last. */
export const issueDueDays = (due: unknown): number => {
  const t = String(due ?? ""); const late = /Overdue (\d+)d/.exec(t); if (late) return -Number(late[1]);
  if (/^Due today/.test(t)) return 0; const ahead = /^Due (\d+)d/.exec(t); return ahead ? Number(ahead[1]) : daysTo(t) ?? Infinity;
};
/** Issues not closed whose due text says they are overdue ("Overdue 7d"). */
export const overdueIssues = () => DATA.issues.filter((i) => i.status !== "Closed" && /Overdue/.test(i.due));
/** Vendor reviews past their due date. */
export const overdueVendors = () => DATA.vendors.filter((v) => /Overdue/.test(v.due));
/** Vendor reviews due: overdue or in review. */
export const vendorsDue = () => DATA.vendors.filter((v) => /Overdue/.test(v.due) || v.status === "In review");
/** Audits not yet complete. */
export const openAudits = () => DATA.audits.filter((a) => a.stage !== "Complete");

const DAY = 86_400_000;
/** Whole days from `now` to the date in an audit's period text (negative when past), or null when it has no readable date. */
export const daysTo = (s: unknown, now = Date.now()): number | null => { const t = Date.parse(String(s ?? "")); return Number.isNaN(t) ? null : Math.round((t - now) / DAY); };
/** Open audits with the days to their period date, soonest first (undated last). The focus card and the "next audit" caption both read this. */
export const auditsByDate = (now = Date.now()) => openAudits().map((a) => ({ a, days: daysTo(a.period, now) })).sort((x, y) => (x.days ?? 1e9) - (y.days ?? 1e9));
/** The next open audit that is still ahead (today counts), or null. */
export const nextAudit = (now = Date.now()) => auditsByDate(now).find((x) => x.days !== null && x.days >= 0) ?? null;

/** Weighted compliance (owner decision of 2026-12-29): the readiness of the frameworks in scope, weighted by their number of requirements. A
 *  snoozed one counts; one nobody has assessed is left out until it is. `pct` is null when none counts, and `about` says what the figure covers. */
export function weightedCompliance(): { pct: number | null; about: string } {
  const all = frameworksInScope(); const fw = all.filter((f) => fwAssessed(f.id)); const weight = fw.reduce((a, f) => a + f.controls, 0);
  if (!all.length) return { pct: null, about: "No frameworks in scope" };
  if (!fw.length) return { pct: null, about: "Not assessed yet" };
  const pct = Math.round(weight ? fw.reduce((a, f) => a + fwReadiness(f.id) * f.controls, 0) / weight : fw.reduce((a, f) => a + fwReadiness(f.id), 0) / fw.length);
  return { pct, about: fw.length === all.length ? "Across frameworks in scope" : `${fw.length} of ${all.length} frameworks in scope assessed` };
}
/** A percentage, or a dash while there is none. */
export const pctText = (v: number | null) => (v === null ? "—" : `${v}%`);

/** Computed metrics (single source of truth for Overview / Reports). */
export function metrics() {
  const { pct: compliance, about: complianceAbout } = weightedCompliance();
  const openRisks = DATA.risks.filter(riskOpen).length;
  const aboveAppetiteCount = risksAboveAppetite().length;
  const overdueControls = DATA.controls.filter((c) => c.status === "Fail").length;
  const needsEvidence = DATA.controls.filter((c) => c.status === "Needs evidence").length;
  const upcomingAudits = openAudits().length;
  const vendorDue = vendorsDue().length;
  const vendorOverdue = overdueVendors().length;
  const next = nextAudit();
  return { compliance, complianceAbout, openRisks, aboveAppetite: aboveAppetiteCount, overdueControls, needsEvidence, openIssues: openIssues().length, upcomingAudits, vendorDue, vendorOverdue, nextAuditDays: next ? next.days : null };
}
