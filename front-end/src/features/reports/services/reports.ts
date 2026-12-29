/* Reports API stubs (source lines 3496-3525). Caller does wsLog/toast/bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3, Reports): owner/admin may schedule; scheduling EXTERNAL distribution is a four-eyes approval: it is requested here and goes live
 * only when a DIFFERENT admin approves (approvals engine). Internal-only schedules save at once. A recipient is internal only if it is a known internal group or an
 * address on one of the company's VERIFIED email domains (GAP-092: a Company Admin asks, a different Company Admin approves); anything else is external
 * (deny by default). Violations throw SodError.
 * Export rules (lib/reportPacks.ts): a pack needs the export permission of every area whose data it holds, the company's confirmation where one
 * applies, and passes the check for secret-looking values; a schedule carries the rights of the person who set it up, as they are now.
 * A real API must generate reports server-side with the caller's permissions, own scheduling/recipients (validate addresses, restrict external recipients) and distribution. */
import { wsLog } from "@/lib/audit";
import { getApproval, requestApproval } from "@/lib/approvals";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertRole, getActor, baseRole, hasRole, isSamePerson, SodError } from "@/lib/sod";
import { DATA } from "@/lib/data";
import { notifyDemo } from "@/lib/demoNotices";
import { packOf, type PackRow } from "@/lib/reportPacks";
import { appStore } from "@/lib/store";
import { reasonBlock } from "@/lib/rules";
import { clampText } from "@/lib/security";
import { nowStamp } from "@/lib/format";
import { COMPANY_DOMAINS, SCHED_PACKS, SchedPack } from "@/lib/trustData";
import { COMPANY_DOMAIN_MAX, companyDomainBlock, externalRecipientsOf, heldRecipientsOf, normalDomain, recipientsBlock, reportDomainAsked } from "@/lib/rulesWs";
import { API_ON, ROLES } from "@/lib/rbac";
import { apiFetch, viaApi } from "@/services/http";
import { wsPost } from "@/services/ws";
import { eligibleApprovers } from "@/services/mfa";
import { NO_OTHER_ADMIN } from "@/lib/requestPath";
import { demoSuspended } from "@/lib/teamRoles";
import { demoPackBlock, demoPackCheck, demoPackDone, demoScheduleHold } from "@/services/exports";

export interface GeneratedReport { fileName: string; type: string; content: string }
/** Why this person may not have the pack, or null: it holds data they may not export (production: the server's answer; it decides again). */
export const reportBlock = (name: string): string | null => { const pack = packOf(name); return API_ON ? (DATA.reports.find((r) => r.name === name) as { block?: string | null } | undefined)?.block ?? null : pack ? demoPackBlock(pack) : null; };
/** Why a schedule is held for the rights of the person who set it up, or null. */
export const scheduleHeldFor = (p: SchedPack): string | null => (API_ON ? p.heldFor ?? null : p.by && p.byRole ? demoScheduleHold(p.name, { name: p.by, role: p.byRole }) : null);
/** Demonstration: the records a pack stands for, for the row count and the value check (production: the server's own rows). */
/* eslint-disable @typescript-eslint/no-explicit-any */
const DEMO_ROWS: Record<string, () => any[]> = { risk: () => DATA.risks, issues: () => DATA.issues.filter((i) => i.status !== "Closed"), frameworks: () => DATA.frameworks, controls: () => DATA.controls, access: () => DATA.access, vendors: () => DATA.vendors };
const demoRows = (mods: readonly string[]): PackRow[] => mods.flatMap((m) => (DEMO_ROWS[m]?.() ?? []).map((x) => ({ ref: String(x.id ?? x.name ?? ""), cells: Object.fromEntries(Object.entries(x).filter(([, v]) => typeof v === "string")) })));
/* eslint-enable @typescript-eslint/no-explicit-any */
/** The demonstration writes a plain-text placeholder; production builds the pack on the server from the company's records (draft). */
export function generateReport(name: string, stepUp?: string) {
  return viaApi<GeneratedReport>(() => {
    assertRole("generating a report", "admin", "owner");
    const pack = packOf(name); if (!pack) throw new SodError("Choose one of the listed reports.");
    const pass = demoPackCheck(pack, stepUp); const done = demoPackDone(pack, pass, demoRows(pack.areas.map((a) => a.mod)));
    wsLog("report.generated", `${name}: ${done.about}`, done.security ? "Security" : "System");
    return { fileName: name.replace(/[^a-z0-9]+/gi, "-").toLowerCase() + ".txt", type: "text/plain", content: "REPORT (DRAFT) — " + name + "\nGenerated " + nowStamp() + "\n\nSynthetic demo content. Requires review before distribution." };
  }, () => apiFetch<GeneratedReport>("/ws/reports/generate", { method: "POST", body: JSON.stringify({ name, ...(stepUp ? { stepUp } : {}) }) }));
}
/** The company's verified email domains as this screen has them (production: from the server, which decides again). */
export const verifiedDomains = () => new Set(COMPANY_DOMAINS.map((d) => d.domain));
/** Recipients that are NOT a known internal group or an address on one of the company's verified email domains (free text, deny by default).
 *  GAP-092: no member's address makes a domain internal, whatever their role; only a verified domain does. */
export function externalRecipients(recip: string): string[] { return externalRecipientsOf(recip, verifiedDomains()); }
/** The demonstration re-checks a schedule sent inside the company against the verified domains as they are now (as the server does). */
const markHeld = () => { const v = verifiedDomains(); for (const p of SCHED_PACKS) { const h = heldRecipientsOf(p, v); if (h.length) p.held = h; else delete p.held; } };
const upsert = (rec: SchedPack) => { const ex = SCHED_PACKS.find((p) => p.name === rec.name); if (ex) Object.assign(ex, rec); else SCHED_PACKS.unshift(rec); };
/** Approval id of the pending external-distribution request per pack name. */
/** Refuses a request no other company admin could decide (the server's rule). */
const needsAdmin = () => { if (!eligibleApprovers(["admin"]).some((x) => !demoSuspended(x))) throw new SodError(NO_OTHER_ADMIN); };
const requestIds = new Map<string, string>();
const pendingFor = (name: string) => { const id = requestIds.get(name); return !!id && getApproval(id)?.status === "Pending"; };

registerApprovalHandler("report.distribution", {
  apply: (ap) => {
    const rec = ap.payload.rec as SchedPack | undefined; if (!rec || typeof rec.name !== "string") throw new SodError("Schedule request is invalid.");
    const hold = scheduleHeldFor(rec); if (hold) throw new SodError(`This schedule would be held: ${hold} Reject the request, or ask for the permission first.`);
    const by = ap.approvals.map((x) => x.by).join(", ");
    upsert({ ...rec, external: true, approvedBy: by, approvalId: ap.id }); requestIds.delete(rec.name);
    wsLog("report.scheduled", `${rec.name} · ${rec.freq}${rec.detail ? " (" + rec.detail + ")" : ""} (external distribution approved by ${by}; requested by ${ap.requestedBy})`, "System");
  },
  closed: (ap) => { requestIds.delete(payloadStr(ap, "name")); },
});

const domainRequests = new Map<string, string>();
/** As the server (`reportDomainBlock`): only a Company Admin verifies or removes a company email domain. */
const adminOnly = () => { if (!hasRole(appStore.get().role, "admin")) throw new SodError("Only a Company Admin can verify or remove a company email domain."); };
registerApprovalHandler("report.domain", {
  apply: (ap) => {
    const domain = normalDomain(ap.payload.domain); if (companyDomainBlock(domain)) throw new SodError("Domain request is invalid.");
    if (COMPANY_DOMAINS.some((d) => d.domain === domain)) throw new SodError(`${domain} is already a verified company domain.`);
    if (COMPANY_DOMAINS.length >= COMPANY_DOMAIN_MAX) throw new SodError(`A company has at most ${COMPANY_DOMAIN_MAX} verified domains. Remove one first.`);
    const by = ap.approvals.map((x) => x.by).join(", ");
    COMPANY_DOMAINS.push({ domain, requestedBy: ap.requestedBy, approvedBy: by, approvalId: ap.id }); domainRequests.delete(domain); markHeld();
    wsLog("report.domain.verified", `${domain} (requested by ${ap.requestedBy}; approved by ${by})`, "System");
  },
  closed: (ap) => { domainRequests.delete(normalDomain(ap.payload.domain)); },
});
/** GAP-092: a Company Admin asks to verify a company email domain; a different Company Admin approves it. */
export function requestDomain(input: string) {
  return viaApi<{ domain: string; pending: boolean }>(() => {
    adminOnly();
    const domain = normalDomain(input); const no = companyDomainBlock(domain); if (no) throw new SodError(no);
    if (COMPANY_DOMAINS.some((d) => d.domain === domain)) throw new SodError(`${domain} is already a verified company domain.`);
    if (COMPANY_DOMAINS.length >= COMPANY_DOMAIN_MAX) throw new SodError(`A company has at most ${COMPANY_DOMAIN_MAX} verified domains. Remove one first.`);
    const was = domainRequests.get(domain); if (was && getApproval(was)?.status === "Pending") throw new SodError(`${domain} is already awaiting verification.`);
    needsAdmin();
    const ap = requestApproval({ kind: "report.domain", title: `Verify ${domain} as a company email domain`, subject: domain, payload: { domain }, needs: 1, approverRoles: ["admin"] });
    domainRequests.set(domain, ap.id);
    wsLog("report.domain.requested", `${domain} (a different Company Admin must approve it)`, "System");
    const me = getActor().name; for (const p of ROLES) if (baseRole(p.id) === "admin" && !isSamePerson(p.person, me)) notifyDemo(p.person, reportDomainAsked(me, domain), "/ws/reports");
    return { domain, pending: true };
  }, () => wsPost<{ domain: string; pending: boolean }>("/ws/reports/domains", { domain: input }));
}
/** GAP-092: removing a verified domain is immediate; schedules sent there are held until scheduled again. */
export function removeDomain(domain: string, reason: string) {
  return viaApi<{ domain: string; held: string[] }>(() => {
    adminOnly();
    const bad = reasonBlock(reason); if (bad) throw new SodError(bad);
    const ix = COMPANY_DOMAINS.findIndex((d) => d.domain === domain); if (ix < 0) throw new SodError("Verified domain not found.");
    COMPANY_DOMAINS.splice(ix, 1); markHeld();
    const held = SCHED_PACKS.filter((p) => p.held?.length).map((p) => p.name);
    wsLog("report.domain.removed", `${domain}; reason: ${clampText(reason, 300)}${held.length ? `; held until scheduled again: ${held.join(", ")}` : ""}`, "System");
    return { domain, held };
  }, () => wsPost<{ domain: string; held: string[] }>("/ws/reports/domains/remove", { domain, reason }));
}

/** Saves an internal-only schedule at once; an external one becomes a pending approval (nothing is distributed until a different admin approves). */
export function saveSchedule(input: SchedPack, reason = "", stepUp?: string) {
  return viaApi<{ rec: SchedPack; pending: boolean }>(() => {
    assertRole("scheduling a report", "admin", "owner");
    const rec: SchedPack = { ...input, by: getActor().name, byRole: appStore.get().role };
    const noRecip = recipientsBlock(rec.recip); if (noRecip) throw new SodError(noRecip); // a pack scheduled to nobody is refused (same rule as the server)
    const ext = externalRecipients(rec.recip); const pack = packOf(rec.name); if (!pack) throw new SodError("Choose one of the listed reports.");
    const pass = demoPackCheck(pack, stepUp); const confirmed = pass.stepUp ? "; step-up confirmed" : "";
    if (!ext.length) { upsert({ ...rec, external: false, held: undefined }); markHeld(); wsLog("report.scheduled", `${rec.name} · ${rec.freq}${rec.detail ? ` (${rec.detail})` : ""}${confirmed}`, "System"); return { rec, pending: false }; }
    if (pendingFor(rec.name)) throw new SodError("A schedule for this pack is already awaiting approval.");
    needsAdmin();
    const ap = requestApproval({ kind: "report.distribution", title: `Schedule external distribution of "${clampText(rec.name, 80)}" (${rec.freq}) to ${clampText(ext.join(", "), 120)}`, subject: rec.name, payload: { name: rec.name, rec }, needs: 1, approverRoles: ["admin"] });
    requestIds.set(rec.name, ap.id); wsLog("report.schedule_requested", `${rec.name} · ${rec.freq} (external: ${ext.join(", ")})${confirmed}`, "System"); return { rec, pending: true };
  }, () => wsPost<{ rec: SchedPack; pending: boolean }>("/ws/reports/schedules", { ...input, reason, ...(stepUp ? { stepUp } : {}) }));
}
export function removeSchedule(i: number, reason = "") {
  return viaApi(() => { assertRole("removing a schedule", "admin", "owner"); const r = SCHED_PACKS[i]; if (r) SCHED_PACKS.splice(i, 1); return r || null; },
    () => wsPost<SchedPack | null>(`/ws/reports/schedules/${encodeURIComponent(SCHED_PACKS[i]?.id ?? "")}/delete`, { reason }));
}
