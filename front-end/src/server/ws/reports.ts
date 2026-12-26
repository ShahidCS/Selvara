/* Server-only. Reports on the server (production programme group 3; inventory group 3, section 5): the catalogue of report packs, generated on
   demand from the company's own records (draft, for review before distribution), and distribution schedules. A schedule to people inside the
   company saves at once; any recipient outside it (not a known internal group and not an address on the company's own email domains) needs a
   different admin's approval (four-eyes request `report.distribution`) before the schedule exists. The company's own email domains are only the
   verified ones (GAP-092): a Company Admin asks, a different Company Admin approves (four-eyes request `report.domain`); removing one is
   immediate. A schedule sent inside the company is re-checked against them as they are now, and one whose recipients are no longer all inside
   is held (`held`), never sent. Deliberate differences from the
   demonstration, decided for production: generation produces the real pack (CSV or text) from the records, not a placeholder; the pack name and
   frequency are checked; replacing or removing a schedule that sends outside the company needs a reason and is audited; schedules have ids;
   public mail providers never count as the company's domain. Delivery is off until email is configured (programme group 8): "Next" says so. */
import { approvalBlock, reasonBlock } from "@/lib/rules";
import { COMPANY_DOMAIN_MAX, REPORT_CATALOGUE, REPORT_DIST_TTL_H, REPORT_FREQS, companyDomainBlock, externalRecipientsOf, heldRecipientsOf, isoDayOf, issueDueText, normalDomain, recipientsBlock, reportDomainBlock, reportRoleBlock, RISK_APPETITE_SCORE, RISK_BOARD_LABEL, riskStatusNow } from "@/lib/rulesWs";
import { appetiteOf } from "@/lib/governance";
import type { Deps } from "../types";
import { frameworkRequirementsOf, type Control } from "./assurance";
import { LIB_FRAMEWORKS } from "./catalogue";
import type { Issue } from "./issues";
import type { AccessReview } from "./access";
import type { Grant } from "./people";
import type { Risk } from "./risk";
import { approvalsView, invalid, membersOf, missing, namesOf, ok, opensRequest, refuse, str, sweepApprovals, txt, wsRoute, type WsHelpers, baseOf, governanceIn } from "./common";
import { approvalStepUp } from "./decisionGate";
import { pendingOf } from "./foureyes";
import type { Actor, WsTx } from "./store";

export interface Schedule { id: string; name: string; freq: string; detail: string; recip: string; next: string; external: boolean; approvedBy?: string; approvalId?: string; by: string; byId: string; at: number }
export const REPORT_KINDS = ["report.distribution", "report.domain"];
/** GAP-092: one record per company holds its verified email domains. */
export interface CompanyDomain { domain: string; requestedBy: string; approvedBy: string; approvalId: string; at: number }
const DOMAINS_KIND = "report-domains"; const DOMAINS_ID = "domains";
const NOT_SENT = "Not sent until email is set up";
const cell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");

/** The company's own email domains: only those a different Company Admin verified (GAP-092). Before, they were read from the addresses of
 *  members with internal roles, so one admin could make an outside domain internal by changing a member's role. None verified: every
 *  address is outside the company (deny by default); the known internal groups still are inside. */
async function domainsRec(t: WsTx) { return t.get<{ list: CompanyDomain[] }>(DOMAINS_KIND, DOMAINS_ID); }
export async function verifiedDomains(t: WsTx): Promise<Set<string>> { return new Set(((await domainsRec(t))?.data.list ?? []).map((x) => x.domain)); }
const SOA_FW = "iso27001";
/** BP-006: the ISO 27001 Statement of Applicability: one line per requirement of the framework, as the Frameworks page computes it, with the
 *  recorded exclusions (reason, who, when), the linked controls and their owners. A requirement with neither is flagged, never left out. */
async function statementOfApplicability(t: WsTx, name: string, stamp: string): Promise<string> {
  const fw = LIB_FRAMEWORKS.find((f) => f.id === SOA_FW)!; const reqs = await frameworkRequirementsOf(t, SOA_FW);
  const uncovered = (r: (typeof reqs)[number]) => !r.notApplicable && !r.controls;
  const about = [
    [`${name} (DRAFT)`], ["Framework", fw.name], ["Edition", fw.version], ...(fw.reqEdition ? [["Requirements reflect", fw.reqEdition]] : []), ["Generated", `${stamp} by ${t.actor.name}`],
    ["Review", "Draft pending review. Requirement-to-control mappings and applicability decisions are drafts until qualified compliance staff have reviewed them."],
    ["Requirements", `${reqs.length} in total; ${reqs.filter((r) => r.notApplicable).length} not applicable; ${reqs.filter(uncovered).length} with no control and no exclusion`], [],
  ];
  const rows = reqs.map((r) => [r.ref, r.title, r.notApplicable ? "No" : "Yes",
    r.notApplicable ? `${r.naReason || "No reason recorded"} (marked not applicable by ${r.naBy || "an unrecorded person"}${r.naDate ? ` on ${r.naDate}` : ""})` : "No exclusion recorded",
    r.controls, r.status, r.controlOwners, uncovered(r) ? "No control and no exclusion recorded" : ""]);
  return `${about.map((x) => x.map(cell).join(",")).join("\r\n")}\r\n${csv(["Requirement", "Title", "Applicable", "Justification", "Linked controls", "Status", "Control owner", "Needs attention"], rows)}`;
}
/** One report pack, built from the company's records. */
async function generate(t: WsTx, name: string, appetite: Record<string, number> = {}): Promise<{ fileName: string; type: string; content: string }> {
  const stamp = new Date(t.now).toISOString().slice(0, 16).replace("T", " ") + " UTC"; const today = isoDayOf(t.now);
  const head = `${name} (DRAFT)\nGenerated ${stamp} by ${t.actor.name}\nRequires review and approval before distribution.\n`;
  const risks = async () => (await t.list<Risk>("risk")).map((x) => x.data);
  const controls = async () => (await t.list<Control>("control")).map((x) => x.data).filter((x) => !x.archived); // BP-015
  if (name === "Risk register export") {
    const rows = (await risks()).map((r) => [r.id, r.title, r.cat, r.owner, r.l * r.i, (r.cl || r.l) * (r.ci || r.i), r.rl * r.ri, r.treat, riskStatusNow(r, today), r.review, r.acceptance?.by ?? "", r.acceptance?.until ?? "", r.reviewed]);
    return { fileName: "risk-register-export.csv", type: "text/csv", content: csv(["Risk ID", "Title", "Category", "Owner", "Inherent", "Current", "Residual", "Treatment", "Status", "Review", "Accepted by", "Accepted until", "Reviewed"], rows) };
  }
  if (name === "ISO 27001 Statement of Applicability") {
    return { fileName: "iso-27001-statement-of-applicability.csv", type: "text/csv", content: await statementOfApplicability(t, name, stamp) };
  }
  if (name === "Access recertification pack") {
    const reviews = (await t.list<AccessReview>("access-review")).map((x) => x.data);
    const grants = (await t.list<Grant>("grant")).map((x) => x.data);
    const rows = reviews.flatMap((rv) => rv.accounts.map((a) => [rv.id, rv.name, rv.status, a.user, a.system, a.level, a.decision || "Not decided", a.decidedBy ?? ""]));
    const active = grants.filter((g) => g.status === "Active").map((g) => ["", "Current access (no review)", "", g.user, g.system, g.level, "", ""]);
    return { fileName: "access-recertification-pack.csv", type: "text/csv", content: csv(["Review", "Name", "Review status", "Person", "System", "Level", "Decision", "Decided by"], [...rows, ...active]) };
  }
  if (name === "Vendor risk summary") {
    const vendors = (await t.list<{ name?: string; tier?: string; status?: string; nextReview?: string; score?: number; gate?: string; findings?: { status: string }[] }>("vendor")).map((x) => x.data);
    return { fileName: "vendor-risk-summary.csv", type: "text/csv", content: csv(["Vendor", "Tier", "Risk score", "Status", "Procurement gate", "Next review", "Open findings"],
      vendors.map((v) => [v.name, v.tier, v.score, v.status, v.gate, v.nextReview, (v.findings ?? []).filter((f) => f.status !== "Closed").length])) };
  }
  // Executive security posture
  const cs = await controls(); const is = (await t.list<Issue>("issue")).map((x) => x.data);
  const rs = (await risks()).map((r) => ({ ...r, status: riskStatusNow(r, today) as Risk["status"] })); // GAP-033: an acceptance past its date reads Expired
  const open = rs.filter((r) => r.status !== "Accepted" && r.status !== "Closed");
  const above = open.filter((r) => (r.cl || r.l) * (r.ci || r.i) >= (appetite[r.cat] ?? RISK_APPETITE_SCORE)); // phase 4d: per category
  const openIs = is.filter((i) => i.status !== "Closed");
  const overdue = openIs.filter((i) => /Overdue/.test(issueDueText(i.dueDate, today)));
  const lines = [
    head, "Controls", `  ${cs.length} adopted: ${cs.filter((c) => c.status === "Pass").length} passing, ${cs.filter((c) => c.status === "Fail").length} failing, ${cs.filter((c) => c.status === "Needs evidence").length} need evidence.`,
    "Risks", `  ${open.length} open, ${above.length} above the appetite of their category (Moderate: current score ${RISK_APPETITE_SCORE} or more), ${rs.filter((r) => r.status === "Accepted").length} accepted, ${rs.filter((r) => r.status === "Expired").length} with an expired acceptance, ${rs.filter((r) => r.review === "Submitted").length} awaiting approval. ${RISK_BOARD_LABEL} (residual score).`,
    ...above.slice(0, 10).map((r) => `  - ${r.id} ${r.title} (current ${(r.cl || r.l) * (r.ci || r.i)}, owner ${r.owner}, ${r.treat})`),
    "Issues", `  ${openIs.length} open, ${overdue.length} overdue, ${openIs.filter((i) => i.sev === "High" || i.sev === "Critical").length} high or critical.`,
    ...overdue.slice(0, 10).map((i) => `  - ${i.id} ${i.title} (${i.sev}, owner ${i.owner}, due ${i.dueDate})`),
  ];
  return { fileName: "executive-security-posture.txt", type: "text/plain", content: lines.join("\n") + "\n" };
}

export function reportRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  const data = wsRoute(h, "reports", async (d, _r, c) => {
    const names = namesOf(await membersOf(d, c.actor)); // read before the unit of work (connGuard.ts)
    return ok(await tx(d, c, async (t) => {
      await sweepApprovals(t, REPORT_KINDS);
      const domains = (await domainsRec(t))?.data.list ?? []; const verified = new Set(domains.map((x) => x.domain));
      // GAP-092: re-checked as the domains are now; a held schedule is never sent
      const schedules = (await t.list<Schedule>("report-schedule")).map((x) => x.data).reverse().map((x) => { const held = heldRecipientsOf(x, verified); return held.length ? { ...x, held } : x; });
      return { reports: REPORT_CATALOGUE, schedules, domains, approvals: await approvalsView(t, REPORT_KINDS, names) };
    }));
  });
  const gen = wsRoute(h, "reports", async (d, r, c) => {
    refuse(reportRoleBlock(c.actor.role));
    const name = txt(r.body.name, 120); if (!REPORT_CATALOGUE.some((x) => x.name === name)) invalid("Choose a report from the list.");
    const appetite = appetiteOf(await governanceIn(d, c.actor)); // phase 4d, read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => { const out = await generate(t, name, appetite); await t.audit("report.generated", name, "System"); return ok(out); });
  });
  const schedule = wsRoute(h, "reports", async (d, r, c) => {
    refuse(reportRoleBlock(c.actor.role));
    const name = txt(r.body.name, 120); if (!REPORT_CATALOGUE.some((x) => x.name === name)) invalid("Choose a report pack from the list.");
    const freq = str(r.body.freq, 20); if (!(REPORT_FREQS as readonly string[]).includes(freq)) invalid("Choose a frequency.");
    const detail = freq === "On demand" ? "" : txt(r.body.detail, 120); if (freq === "Custom" && !detail) invalid("Describe the custom schedule.");
    const recip = txt(r.body.recip, 300); const noRecip = recipientsBlock(recip); if (noRecip) invalid(noRecip); const why = txt(r.body.reason, 300);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, REPORT_KINDS);
      const ext = externalRecipientsOf(recip, await verifiedDomains(t)); // GAP-092: read in the same unit of work as the save
      const existing = (await t.list<Schedule>("report-schedule")).find((x) => x.data.name === name);
      if (!ext.length) {
        if (existing?.data.external) { const bad = reasonBlock(why); if (bad) invalid("This pack is sent outside the company today. " + bad.replace("Give", "give")); }
        const rec: Schedule = { id: existing?.id ?? `SP-${await t.next("report-schedule", 0)}`, name, freq, detail, recip, next: freq === "On demand" ? "—" : NOT_SENT, external: false, by: c.actor.name, byId: c.actor.id, at: t.now };
        if (existing) await t.update("report-schedule", existing.id, rec, existing.version); else await t.insert("report-schedule", rec.id, rec);
        await t.audit("report.scheduled", `${name} · ${freq}${detail ? ` (${detail})` : ""}${existing?.data.external ? `; replaces external distribution; reason: ${why}` : ""}`, "System");
        return ok({ rec, pending: false });
      }
      if ((await pendingOf(t, ["report.distribution"])).some((a) => a.payload.name === name)) invalid("A schedule for this pack is already awaiting approval.");
      const rec = { name, freq, detail, recip };
      await t.request({ kind: "report.distribution", title: `Schedule external distribution of "${name.slice(0, 80)}" (${freq}) to ${ext.join(", ").slice(0, 120)}`, subject: name,
        payload: { name, rec, external: ext }, needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: REPORT_DIST_TTL_H * 3600_000 });
      await t.audit("report.schedule_requested", `${name} · ${freq} (external: ${ext.join(", ").slice(0, 200)})`, "System");
      return ok({ rec, pending: true });
    });
  });
  const remove = wsRoute(h, "reports", async (d, r, c) => {
    refuse(reportRoleBlock(c.actor.role));
    return tx(d, c, async (t) => {
      const rec = (await t.get<Schedule>("report-schedule", str(r.path[3], 20))) ?? missing("Schedule");
      const why = txt(r.body.reason, 300);
      if (rec.data.external) { const bad = reasonBlock(why); if (bad) invalid("This pack is sent outside the company. " + bad.replace("Give", "give")); }
      await t.remove("report-schedule", rec.id, rec.version);
      await t.audit("report.unscheduled", `${rec.data.name}${why ? `; reason: ${why}` : ""}`, "System");
      return ok(rec.data);
    });
  });
  /** GAP-092: a Company Admin asks to verify a company email domain; a different Company Admin approves it (four-eyes request `report.domain`). */
  const domainAsk = wsRoute(h, "reports", async (d, r, c) => {
    refuse(reportDomainBlock(c.actor.role));
    const domain = normalDomain(r.body.domain); const no = companyDomainBlock(domain); if (no) invalid(no);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, REPORT_KINDS);
      const list = (await domainsRec(t))?.data.list ?? [];
      if (list.some((x) => x.domain === domain)) invalid(`${domain} is already a verified company domain.`);
      if (list.length >= COMPANY_DOMAIN_MAX) invalid(`A company has at most ${COMPANY_DOMAIN_MAX} verified domains. Remove one first.`);
      if ((await pendingOf(t, ["report.domain"])).some((a) => a.payload.domain === domain)) invalid(`${domain} is already awaiting verification.`);
      await t.request({ kind: "report.domain", title: `Verify ${domain} as a company email domain`, subject: domain, payload: { domain }, needs: 1,
        approverRoles: ["admin"], forbid: [], ttlMs: REPORT_DIST_TTL_H * 3600_000 });
      await t.audit("report.domain.requested", `${domain} (a different Company Admin must approve it)`, "System");
      return ok({ domain, pending: true });
    });
  });
  /** GAP-092: removing a verified domain is immediate (it only makes more recipients external). Schedules that send there are held, not sent. */
  const domainRemove = wsRoute(h, "reports", async (d, r, c) => {
    refuse(reportDomainBlock(c.actor.role));
    const domain = normalDomain(r.body.domain); const why = txt(r.body.reason, 300); const bad = reasonBlock(why); if (bad) invalid(bad);
    return tx(d, c, async (t) => {
      const rec = await domainsRec(t); const list = rec?.data.list ?? [];
      if (!rec || !list.some((x) => x.domain === domain)) missing("Verified domain");
      const next = list.filter((x) => x.domain !== domain);
      await t.update(DOMAINS_KIND, DOMAINS_ID, { list: next }, rec!.version);
      const verified = new Set(next.map((x) => x.domain));
      const held = (await t.list<Schedule>("report-schedule")).filter((x) => heldRecipientsOf(x.data, verified).length).map((x) => x.data.name);
      await t.audit("report.domain.removed", `${domain}; reason: ${why}${held.length ? `; held until scheduled again: ${held.join(", ").slice(0, 200)}` : ""}`, "System");
      return ok({ domain, held });
    });
  });
  /** A decision on an external distribution or a company domain (approve, reject, withdraw). Approving a distribution creates or replaces the schedule. */
  const decide = wsRoute(h, "reports", async (d, r, c) => {
    const me = c.actor; const decision = r.path[3];
    if (!["approve", "reject", "withdraw"].includes(decision)) missing("Action");
    return tx(d, c, async (t) => {
      await sweepApprovals(t, REPORT_KINDS);
      const a = (await t.approval(str(r.path[2], 60), REPORT_KINDS)) ?? missing("Request");
      if (!opensRequest(me, "reports", a)) refuse("Not permitted."); // BP-003: a company domain is not a programme request
      if (decision === "withdraw") {
        if (a.requestedBy !== me.id) refuse("Only the requester can withdraw a request.");
        if (a.status !== "Pending") invalid(`Request is ${a.status.toLowerCase()}.`);
        await t.setApproval(a.id, "Withdrawn"); await t.audit(`approval.${a.kind}.withdrawn`, `${a.title} (${a.id})`, "Approval");
        return ok({ status: "Withdrawn" });
      }
      refuse(approvalBlock({ key: me.id, base: baseOf(me, a) }, { status: a.status, expiresAt: a.expiresAt, approverRoles: a.approverRoles, requestedBy: a.requestedBy, forbid: a.forbid, votes: a.votes.map((v) => v.by) }, t.now));
      const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
      if (decision === "reject") { await t.setApproval(a.id, "Rejected", reason); await t.audit(`approval.${a.kind}.rejected`, `${a.title} (${a.id}); reason: ${reason}`, "Approval"); return ok({ status: "Rejected" }); }
      await approvalStepUp(d, r, c, a); // BP-029: a company domain
      if (a.kind === "report.domain") { // GAP-092: a different Company Admin verifies the domain; checked again as things are now
        const domain = normalDomain(a.payload.domain); const no = companyDomainBlock(domain); if (no) invalid("Domain request is invalid.");
        const rec = await domainsRec(t); const list = rec?.data.list ?? [];
        if (list.some((x) => x.domain === domain)) invalid(`${domain} is already a verified company domain.`);
        if (list.length >= COMPANY_DOMAIN_MAX) invalid(`A company has at most ${COMPANY_DOMAIN_MAX} verified domains. Remove one first.`);
        await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason);
        await t.audit("approval.report.domain.approved", `${a.title} (${a.id}); reason: ${reason}`, "Approval");
        const next = [...list, { domain, requestedBy: a.requestedByName, approvedBy: me.name, approvalId: a.id, at: t.now }];
        if (rec) await t.update(DOMAINS_KIND, DOMAINS_ID, { list: next }, rec.version); else await t.insert(DOMAINS_KIND, DOMAINS_ID, { list: next });
        await t.audit("report.domain.verified", `${domain} (requested by ${a.requestedByName}; approved by ${me.name})`, "System");
        await t.notify(a.requestedBy, `${me.name} verified ${domain} as a company email domain.`, "/ws/reports");
        return ok({ status: "Approved" });
      }
      const p = a.payload.rec as { name?: string; freq?: string; detail?: string; recip?: string } | undefined;
      if (!p || typeof p.name !== "string" || !REPORT_CATALOGUE.some((x) => x.name === p.name) || !(REPORT_FREQS as readonly string[]).includes(String(p.freq))) invalid("Schedule request is invalid.");
      await t.vote(a.id, reason); await t.setApproval(a.id, "Approved", reason);
      await t.audit("approval.report.distribution.approved", `${a.title} (${a.id}); reason: ${reason}`, "Approval");
      const existing = (await t.list<Schedule>("report-schedule")).find((x) => x.data.name === p!.name);
      const rec: Schedule = { id: existing?.id ?? `SP-${await t.next("report-schedule", 0)}`, name: p!.name!, freq: String(p!.freq), detail: String(p!.detail ?? ""), recip: String(p!.recip ?? "—"),
        next: p!.freq === "On demand" ? "—" : NOT_SENT, external: true, approvedBy: me.name, approvalId: a.id, by: a.requestedByName, byId: a.requestedBy, at: t.now };
      if (existing) await t.update("report-schedule", existing.id, rec, existing.version); else await t.insert("report-schedule", rec.id, rec);
      await t.audit("report.scheduled", `${rec.name} · ${rec.freq}${rec.detail ? ` (${rec.detail})` : ""} (external distribution approved by ${me.name}; requested by ${a.requestedByName})`, "System");
      await t.audit("report.distribution.applied", `${a.title} (${a.id})`, "Approval");
      await t.notify(a.requestedBy, `${me.name} approved the external distribution of ${rec.name}.`);
      return ok({ status: "Approved" });
    });
  }, { decides: true });
  return { "GET ws/data/reports": data, "POST ws/reports/generate": gen, "POST ws/reports/schedules": schedule, "POST ws/reports/schedules/:id/delete": remove, "POST ws/report-approvals/:id/:decision": decide,
    "POST ws/reports/domains": domainAsk, "POST ws/reports/domains/remove": domainRemove };
}
