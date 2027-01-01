/* Server-only. What a person reads in My Work to decide a request that is theirs by duty and not by role (BP-003: a Compliance Lead on the
   Regulated plan a programme request; a Risk Committee member on any plan the committee's acceptances): the request, and only the facts of the
   record it concerns (never the module, its list or its audit log). insight.ts asks for it
   only when this person may decide the request now (lib/duties.ts decidesByDuty, then the shared approvalBlock); the decision goes through
   the request's own route, which checks everything again. A kind with no facts here still shows its title, requester and expiry. */
import type { OwnedRequest, RequestFact } from "@/lib/actionable";
import { BREACH_KIND, CLOSE_KIND, RULE_KIND } from "@/lib/incidentKinds";
import type { BreachPayload } from "@/lib/incidentApi";
import { AS_LABEL, outcomeText } from "@/lib/incidentDecision";
import { hoursText, momentText, RECIPIENT_LABEL, rulesOf, ruleWhen, type IncidentRule, type RuleContent } from "@/lib/incidentRules";
import { asIncident, INCIDENT_KIND, INCIDENT_RULE_KIND, seesIncident } from "@/lib/incidents";
import { ROPA_RETIRE_KIND, ROPA_VERSION_KIND, ropaFieldsOf, ropaRows } from "@/lib/ropaRegister";
import { EVIDENCE_DELETE_REASONS, POLICY_WINDOW_KIND, evidenceDeleteReason, policyWindowText, riskBand } from "@/lib/rulesWs";
import { CRITICAL_APPROVERS_KIND } from "@/lib/vendorPolicy";
import type { ApprovalRow } from "../directory";
import type { Control } from "./assurance";
import type { Evidence } from "./evidence";
import type { VendorRequest } from "./insight";
import type { Issue } from "./issues";
import type { Answer, Questionnaire } from "./questionnaires";
import type { Risk } from "./risk";
import type { WsTx } from "./store";
import { ndaCurrent, type Resource, type Settings } from "./trust";
import type { Vendor } from "./vendors";

const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const list = (v: unknown) => (Array.isArray(v) ? v.map(s).filter(Boolean).join(", ") : "");
/** A fact, left out when it is empty; `was` only when it differs. */
const fact = (label: string, value: string, was?: string): RequestFact[] => (value ? [{ label, value, ...(was !== undefined && was !== value ? { was } : {}) }] : []);

async function factsOf(t: WsTx, a: ApprovalRow): Promise<{ facts: RequestFact[]; ref?: string; seen?: number }> {
  const p = a.payload; const id = String(a.subject ?? ""); const record = async <T,>(kind: string, rid: unknown) => (await t.get<T>(kind, s(rid)))?.data;
  switch (a.kind) {
    case ROPA_VERSION_KIND: {
      const to = ropaFieldsOf(p.fields); const from = p.prev ? ropaFieldsOf(p.prev) : null;
      return { facts: [...fact("Activity", id), ...fact("Version", s(p.v)), ...fact("Change note", s(p.note)), ...fact("Edited by", list(p.editors)), ...fact("Owner", s(p.owner), from ? s(p.prevOwner) || "None" : undefined),
        ...ropaRows(to, from).flatMap((x) => fact(x.label, x.value, x.was))] };
    }
    case ROPA_RETIRE_KIND: return { facts: [...fact("Activity", `${id} ${s(p.name)}`), ...fact("Version in force", s(p.v)), ...fact("Reason", s(p.reason))] };
    case POLICY_WINDOW_KIND: return { facts: [...fact("Policy approval window", policyWindowText(Number(p.hours)), policyWindowText(Number(p.from))), ...fact("Reason", s(p.reason))] };
    case CRITICAL_APPROVERS_KIND: return { facts: [...fact("People a Critical vendor's onboarding takes", s(p.to), s(p.from)), ...fact("Reason", s(p.reason))] };
    case "issue.close": {
      const x = await record<Issue>("issue", p.issueId); if (!x) return { facts: [] };
      return { facts: [...fact("Issue", `${x.id} ${x.title}`), ...fact("Severity", x.sev), ...fact("Owner", x.owner), ...fact("What was fixed", s(p.note)), ...fact("Root cause", x.rootCause), ...fact("Corrective action", x.corrective),
        ...fact("Tasks", (x.tasks ?? []).map((k) => `${k.text} (${k.done ? "done" : "not done"})`).join("\n")), ...fact("Linked controls and risks", list([...(x.linkedControls ?? []), ...(x.linkedRisks ?? [])]))] };
    }
    case "evidence.delete": {
      const rec = await t.get<Evidence>("evidence", s(p.evidenceId)); if (!rec) return { facts: [] };
      const e = rec.data; return { seen: rec.version, facts: [...fact("Evidence", `${e.id} ${e.name}, v${e.ver}`), ...fact("Ground", EVIDENCE_DELETE_REASONS[evidenceDeleteReason(p.category)]), ...fact("Reason", s(p.reason)), ...fact("Collected by", e.by), ...fact("Review", e.review.status),
        ...fact("Files deleted with it", e.attachments.map((f) => f.name).join(", ")), ...fact("Controls it supports", list(e.controls))] };
    }
    case "control.exception": {
      const c = await record<Control>("control", p.controlId); const x = c?.exceptions?.find((y) => y.approvalId === a.id); if (!c || !x) return { facts: [] };
      return { ref: x.id, facts: [...fact("Control", `${c.id} ${c.title}`), ...fact("Status", c.status), ...fact("Owner", c.owner), ...fact("Reason", x.reason), ...fact("Compensating measure", x.compensating), ...fact("Ends", x.expires)] };
    }
    case "control.restore": {
      const c = await record<Control>("control", p.controlId); if (!c) return { facts: [] };
      return { facts: [...fact("Control", `${c.id} ${c.title}`), ...fact("Owner", c.owner), ...fact("Archived", c.archived ? `${c.archived.at.slice(0, 10)} by ${c.archived.by}: ${c.archived.reason}` : ""), ...fact("Reason to restore", s(p.reason))] };
    }
    case "policy.emergency": { // the version itself is read in the policy viewer, which the decision needs
      const x = (await record<{ exceptions: { id: string; approvalId: string; reason: string; dueBy: string }[] }>("policy", p.policyId))?.exceptions.find((y) => y.approvalId === a.id);
      return { ...(x ? { ref: x.id } : {}), facts: x ? [...fact("Justification", x.reason), ...fact("Decide by", x.dueBy)] : [] };
    }
    case "risk.import": return { facts: [...fact("File", s(p.fileName)), ...fact("New risks", s(p.nNew)), ...fact("Updated risks", s(p.nUpd))] }; // the rows are read from the import itself
    case "risk.acceptance.second": case "risk.acceptance.committee": case "risk.board-evidence": case "risk.owner-acceptance": { // the acceptance and the assessment it rests on, for this risk only
      const r = await record<Risk>("risk", p.riskId); const x = r?.pendingAcceptance; if (!r || !x || x.approvalId !== a.id) return { facts: [] };
      const rated = (l: number, i: number) => `${l * i} (${riskBand(l * i)}): likelihood ${l}, impact ${i}`; const b = x.board;
      return { facts: [...fact("Risk", `${r.id} ${r.title}`), ...fact("Description", r.desc), ...fact("Owner", r.owner), ...fact("Category", r.cat), ...fact("Review", r.review), ...fact("Mapped controls", list(r.linked)),
        ...fact("Inherent score", rated(r.l, r.i)), ...fact("Current score", rated(r.cl, r.ci)), ...fact("Residual score", rated(r.rl, r.ri)), ...fact("Accepted by", x.by), ...fact("Recorded by", x.recordedBy ?? ""), ...fact("Until", x.until), ...fact("Rationale", x.note), ...fact("Compensating measures", x.comp ?? ""),
        ...(b ? [...fact("Board decision", `${b.ref}, ${b.date}`), ...fact("Approving body", b.body), ...fact("Minutes", b.minutes)] : [])] };
    }
    case "report.distribution": {
      const r = (p.rec ?? {}) as Record<string, unknown>;
      return { facts: [...fact("Report", s(p.name)), ...fact("Frequency", [s(r.freq), s(r.detail)].filter(Boolean).join(", ")), ...fact("Recipients", s(r.recip)), ...fact("Outside the company", list(p.external))] };
    }
    case "vendor.request.critical": {
      const q = await record<VendorRequest>("vendor-request", p.reqId); if (!q) return { facts: [] };
      return { facts: [...fact("Vendor", q.name), ...fact("Category", q.cat), ...fact("Tier", q.crit), ...fact("Purpose", q.reason), ...fact("Personal data", q.data ? "Yes" : "No"), ...fact("Asked for by", q.requester), ...fact("People needed", s(p.people))] };
    }
    case "vendor.gate": case "vendor.tier": case "vendor.waiver": {
      const v = await record<Vendor>("vendor", p.vendorId); if (!v) return { facts: [] };
      return { facts: [...fact("Vendor", `${v.id} ${v.name}`), ...fact("Category", v.cat), ...(a.kind === "vendor.tier" ? fact("Tier", s(p.to), s(p.from)) : fact("Tier", v.tier)), ...fact("Status", v.status), ...fact("Onboarding gate", v.gate),
        ...fact("Certificate waived", s(p.type)), ...fact("Waived until", s(p.expires)), ...fact("Reason", s(p.reason)), ...fact("People needed", s(p.people))] };
    }
    case "trust.publish": {
      const x = await record<Resource>("trust-resource", p.resourceId); if (!x) return { facts: [] };
      return { facts: [...fact("Document", x.name), ...fact("Access", "Public", x.access), ...fact("File", x.file?.name ?? "None"), ...fact("Last changed by", x.editedBy)] };
    }
    case CLOSE_KIND: case BREACH_KIND: { // only to somebody who sees the incident: what was written about it is in the request
      const d = await record<Record<string, unknown>>(INCIDENT_KIND, id); const x = d && asIncident(d); if (!x || !seesIncident(t.actor, x)) return { facts: [] };
      const about = [...fact("Incident", `${x.id} ${x.title}`), ...fact("Severity", x.severity ?? ""), ...fact("Type", x.type ?? ""), ...fact("Lead", x.lead ?? "")];
      if (a.kind === CLOSE_KIND) return { facts: [...about, ...fact("Outcome", s(p.outcomeKind)), ...fact("What was done", s(p.text)), ...fact("Impact", x.impact), ...fact("Root cause", x.rootCause), ...fact("What was learned", x.lessons), ...fact("Why no action is needed", x.noActionsWhy)] };
      const b = a.payload as unknown as BreachPayload; return { facts: [...about, ...fact("Decision", outcomeText(b.outcome)), ...fact("Reasons", s(b.reasons)), ...fact("Decided by", `${s(b.decider)}, as ${AS_LABEL[b.as]}`), ...fact("Why not a Privacy Officer", s(b.fallbackWhy)), ...fact("Aware since", momentText(b.awareAt))] };
    }
    case RULE_KIND: {
      const r = rulesOf((await t.getMany<IncidentRule>(INCIDENT_RULE_KIND, [id])).map((k) => k.data)).find((k) => k.id === id); if (!r) return { facts: [] };
      const to = !p.retire && r.draft ? r.draft : r; const was = to === r ? null : r; const old = (f: (k: RuleContent) => string) => (was ? f(was) : undefined);
      const row = (label: string, f: (k: RuleContent) => string) => fact(label, f(to), old(f));
      return { facts: [...fact("Rule", `${r.id}, ${p.retire ? "to be retired" : `version ${s(p.version)}`}`), ...row("Name", (k) => k.name), ...row("Who is told", (k) => `${k.recipientName} (${RECIPIENT_LABEL[k.recipient]})`), ...row("Time", (k) => hoursText(k.hours)), ...row("Applies when", ruleWhen), ...row("Source", (k) => k.source)] };
    }
    case "trust.public-page": return { facts: fact("Public page", `/trust/${s(p.ref)}`) };
    case "trust.nda": { // BP-035: the change against the wording in force
      const cur = ndaCurrent((await record<Settings>("trust-settings", "settings")) ?? {}, t.now);
      return { facts: [...fact("Version", s(Number(p.base) + 1), s(cur.version)), ...fact("Starts", s(p.starts) || "When approved"), ...fact("Replaces", s((p.replaces as { starts?: unknown } | null)?.starts) && `The approved version that was to start on ${s((p.replaces as { starts?: unknown }).starts)}`), ...fact("Current viewers", p.again === false ? "Their acceptance stays valid until it lapses" : "Must accept again"), ...fact("Wording", s(p.text), cur.text)] };
    }
    case "q.send": {
      const q = await record<Questionnaire>("questionnaire", p.qid); if (!q) return { facts: [] };
      return { facts: [...fact("Questionnaire", q.name), ...fact("Author", q.author), ...(q.answers ?? []).flatMap((x) => fact(`${x.n}. ${x.q}`, x.na ? `Not applicable: ${x.note ?? ""}` : x.a))] };
    }
    case "q.publish": { // BP-039: every answer in full, as visitors would read it
      const ids = (Array.isArray(p.answers) ? p.answers : []).map((x) => s((x as { id?: unknown })?.id));
      const xs = (await t.getMany<Answer>("answer", ids)).map((x) => x.data);
      return { facts: [...fact("Shown to", "Everyone, on the public Trust Center page and in its chatbot"), ...xs.flatMap((x) => fact(x.q, x.a))] };
    }
    default: return { facts: [] };
  }
}
/** `approveBlock`: why the reader can only reject it now, by the decision's own rule. */
export async function requestView(t: WsTx, a: ApprovalRow, approveBlock?: string | null): Promise<OwnedRequest> {
  return { id: a.id, kind: a.kind, title: a.title, subject: String(a.subject ?? ""), requestedBy: a.requestedByName, expiresAt: a.expiresAt, ...(approveBlock ? { approveBlock } : {}), ...(await factsOf(t, a)) };
}
