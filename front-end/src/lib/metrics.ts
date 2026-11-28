import { DATA } from "./data";
import { fwReadiness } from "./frameworks";
import { aboveAppetite, riskOpen, sCur } from "./riskData";

/* One source for every posture count (UI review v0.4 B1). Each list below is the only definition of its figure: the Overview, Reports, the board
   pack, the posture brief, the Risk dashboard, the notifications and the focus card all count these lists, so they cannot disagree. */
export { riskOpen, sInh, sCur, sRes, aboveAppetite, RISK_APPETITE } from "./riskData";

/** Open risks at or above appetite, highest current score first. */
export const risksAboveAppetite = () => DATA.risks.filter(aboveAppetite).sort((a, b) => sCur(b) - sCur(a));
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

/** Computed metrics (single source of truth for Overview / Reports). */
export function metrics() {
  const fw = DATA.frameworks;
  const weight = fw.reduce((a, f) => a + f.controls, 0);
  const compliance = weight ? Math.round(fw.reduce((a, f) => a + fwReadiness(f.id) * f.controls, 0) / weight) : 0;
  const openRisks = DATA.risks.filter(riskOpen).length;
  const aboveAppetiteCount = risksAboveAppetite().length;
  const overdueControls = DATA.controls.filter((c) => c.status === "Fail").length;
  const needsEvidence = DATA.controls.filter((c) => c.status === "Needs evidence").length;
  const openIssues = DATA.issues.filter((i) => i.status !== "Closed").length;
  const upcomingAudits = openAudits().length;
  const vendorDue = vendorsDue().length;
  const vendorOverdue = overdueVendors().length;
  const next = nextAudit();
  return { compliance, openRisks, aboveAppetite: aboveAppetiteCount, overdueControls, needsEvidence, openIssues, upcomingAudits, vendorDue, vendorOverdue, nextAuditDays: next ? next.days : null };
}
