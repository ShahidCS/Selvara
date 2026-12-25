/* Third-party (vendor) helpers ported from the prototype (source lines 3246-3325). Owner decisions of 2026-12-06: four tiers, and the
   reassessment cadence by tier is the company's setting (Team & Rules › Vendor rules; services/vendorSettings.ts, lib/vendorPolicy.ts). */
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { hasRole } from "@/lib/sod";
import { API_ON } from "@/lib/rbac";
import { VENDOR_TIER_LIST, monthsFor, tierWeight } from "@/lib/vendorPolicy";
import { vendorRules } from "@/services/vendorSettings";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const VENDOR_TIERS: string[] = [...VENDOR_TIER_LIST];
/** GAP-048: production collects no monitoring signals for any vendor, so its cadence says the review only; the demonstration shows synthetic
 *  signals for Critical vendors and says so. */
export const MONITORING_ON = !API_ON;
const monthsText = (n: number) => `${n} month${n === 1 ? "" : "s"}`;
/** The months between reviews for a tier under the company's cadence as it is now. */
export const tierMonths = (tier: string) => monthsFor(vendorRules.get().cadence, tier);
/** "Reassessment every 6 months + continuous monitoring" (the company's cadence). */
export const tierCadence = (tier: string) => `Reassessment every ${monthsText(tierMonths(tier))}${tier === "Critical" && MONITORING_ON ? " + continuous monitoring" : ""}`;
/** The demonstration's review window for a tier: "Due in 6 months" (the company's cadence). */
export const tierWindow = (tier: string) => `Due in ${monthsText(tierMonths(tier))}`;
export const TIER_TONE: Record<string, string> = { Critical: "bad", High: "warn", Medium: "warn", Low: "good" };
/** A tier's 6.G3 weight (Critical 4, High 3, Medium 2, Low 1): Critical and High vendors are the important ones. */
export const highTier = (tier: unknown) => tierWeight(tier) >= 3;
export const REASSESS_OUTCOMES = ["Approved, continue", "Approved with conditions", "Escalate, remediation required"];
export const FINDING_SEVS = ["High", "Medium", "Low"];

/** Who may approve/dismiss vendor requests and run vendor decisions. SOD_MATRIX: admin and owner (base roles); a risk analyst only assesses
 * (vendorCanAssess, BP-027).
 * UI gate only: the services call the same rule and the API must enforce it. */
export const vendorCanManage = (roleId: string = appStore.get().role) => hasRole(roleId, "admin", "owner");
/** BP-027 (owner decision 2026-12-25): who assesses a vendor: sends questionnaires (or a new link), records findings and assessments. */
export const vendorCanAssess = (roleId: string = appStore.get().role) => hasRole(roleId, "admin", "owner", "analyst");
/** "P. Nair, Support" -> "P. Nair" (seed requesters carry a team suffix that would break person matching). */
export const personOnly = (s: unknown): string => String(s ?? "").split(",")[0].trim();
/** Score 0-100 with up to 2 decimals ("7.9" stays 7.9, "12abc" and "" are invalid). Returns null when invalid. */
export function parseScore(raw: unknown): number | null {
  const t = String(raw ?? "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n >= 0 && n <= 100 ? n : null;
}

/** Prototype: vInit. Fills id and demo detail lazily (idempotent). The source id (`V-` + first 4 letters/digits of the name) could collide; a numeric suffix keeps ids unique. */
export function vInit(v: any) {
  if (!v.id) {
    const base = "V-" + String(v.name).replace(/[^a-z0-9]+/gi, "").slice(0, 4).toUpperCase();
    let id = base, n = 2;
    while (DATA.vendors.some((x) => x !== v && x.id === id)) id = base + n++;
    v.id = id;
  }
  if (!v.reassessments) v.reassessments = [];
  if (!v.certs) v.certs = highTier(v.tier) ? [{ type: "SOC 2 Type II", expires: "30 Jun 2027", status: "Valid" }, { type: "ISO 27001", expires: "14 Mar 2027", status: "Valid" }] : v.tier === "Medium" ? [{ type: "ISO 27001", expires: "20 Nov 2026", status: "Expiring" }] : [];
  if (!v.findings) v.findings = v.score < 75 ? [{ id: "VF-" + v.id.slice(2, 5), title: highTier(v.tier) ? "No recent independent pen-test on file" : "DPA not countersigned", sev: v.score < 65 ? "High" : "Medium", status: "Open" }] : [];
  if (!v.monitoring) v.monitoring = v.tier === "Critical" ? [{ at: "Today", signal: "TLS certificate renewed", level: "Info" }, { at: "3d ago", signal: "New sub-processor disclosed", level: "Review" }] : [];
  if (!v.gate) v.gate = v.status === "Needs evidence" ? "Pending" : "Approved";
  if (!v.apps) v.apps = v.tier !== "Low" ? [{ name: v.name + " connector", users: 12, sanctioned: true }] : [{ name: v.name + " (shadow)", users: 3, sanctioned: false }];
  return v;
}
export const vFind = (id: string): any | undefined => DATA.vendors.find((v) => v.id === id);
/** Run vInit on every vendor (the source did this at the top of REND.vendors). Ids are assigned in list order. */
export const vInitAll = () => { DATA.vendors.forEach(vInit); };
