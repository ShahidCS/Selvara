/* Server-only. Third parties on the server (production programme group 4; inventory group 4, sections 0.8, 1 and 2A). Admins and owners keep
   the vendor inventory; a request raised from My Work becomes a vendor when a person other than the requester approves it, and a Critical one
   needs more approvers (four-eyes `vendor.request.critical`); so does the onboarding gate of a Critical vendor (`vendor.gate`); a
   tier change and a certificate waiver need an approver other than the person who requested or added the vendor (`vendor.tier`,
   `vendor.waiver`). Deliberate differences from the demonstration, decided for production: nothing is fabricated (a vendor starts with no
   certificates, findings, monitoring signals or applications); the next review is a real date (overdue worked out each day); certificates
   carry a real expiry date and become Expiring or Expired by themselves, a waiver ends on its date; findings have ids and closing one needs a
   reason, as does blocking the gate or dismissing a request; vendor names are unique; a decided request is kept with its outcome and the
   requester is told.
   Owner decisions of 2026-12-06 (lib/vendorPolicy.ts, server/ws/vendorSettings.ts): four tiers (Critical, High, Medium, Low); the next review
   follows the company's reassessment cadence for the tier (default 6, 12, 24 and 36 months); a Critical vendor's onboarding (the request and
   the gate) takes the number of people the company set (default 3: the admin or owner who starts the approval, then two other approvers,
   each different; never the requester or the person who added the vendor). The request carries its own count, so changing the setting never
   changes a request already open. A questionnaire is sent with its own copy of the questions of the vendor's tier at that time (Critical and
   High the full assessment, Medium and Low the short one). "Send questionnaire" sends the company's vendor questionnaire to a member with the Vendor role (the vendor's contact);
   they answer it in their own workspace, and it locks when submitted until an admin or owner reopens it with a note. People are compared by
   user id. GAP-047 (owner's decision): an admin or owner cancels a questionnaire still waiting for answers (a reason; it stays on record as
   Cancelled and another can be sent) or gives it another contact before it is submitted (another Vendor-role member, or by email another work
   address with a new link while the earlier one stops).
   A vendor portal contact who lost both their authenticator app and their recovery codes: a company admin asks to reset it (the contact's
   address as the company holds it, a reason, the password confirmed), and a different admin or owner approves it, also with the password
   confirmed (four-eyes `vendor.portal.mfa-reset`; never the requester). The approval empties the contact's authenticator record in the same
   unit of work (server/vendorportal.ts resetContactMfa: key and recovery codes gone, open portal sessions end) and the contact is emailed
   once it committed, without any secret.
   Follow-ups of 2026-12-25: a risk analyst assesses vendors (sends questionnaires, records findings and assessments) and decides nothing
   (BP-027, vendorAssessBlock; every other action keeps vendorManageBlock), and whoever recorded an assessment never approves that vendor's
   gate; a blocked gate is reopened with a reason before it can be approved (BP-023); a vendor is Active only once its gate is Approved
   (BP-026).
   Raising a vendor whose gate is Approved to Critical reopens that gate (owner decision of 2026-12-29, lib/rulesWs.ts vendorGateRenewalNeeded): it needs the
   Critical number of people again, under the gate's usual rules. The vendor stays in use and is marked as awaiting approval; company admins
   and owners are told; blocking the gate or rejecting that approval blocks the vendor.
   Changing a questionnaire's contact also ends the access of every colleague the earlier contact added (vendorportal.ts endCollaborators).
   A member's answers carry revisions, as the portal's do (lib/answerRevisions.ts). */
import { vendorBlockedText } from "@/lib/requestPath";
import { isLogoDataUrl, LOGO_MAX_BYTES } from "@/lib/logoImage";
import { cleanLogo } from "../upload";
import { MFA_RESET_TTL_H, VENDOR_CRITICAL_TTL_H, VENDOR_FINDING_SEVS, VENDOR_OUTCOMES, addMonthsIso, certStateOf, isoDayOf, roleBlock, vendorAnswerBlock, vendorActiveOnApproval, vendorAssessBlock, vendorAssessedBy, vendorGateRenewalNeeded, vendorGateRenewing, vendorGateStands, vendorManageBlock, vendorRenewalNotice, vendorRenewalStatus, vendorRenewalTitle, vendorScore, vendorStatusAfterAssessment, VENDOR_APPROVER_ASSESS, VENDOR_ASSESSOR_GATE, VENDOR_GATE_BLOCKED, VENDOR_ASK_NOBODY, VENDOR_GATE_NOBODY, recordTitleBlock, type VendorGateRenewal } from "@/lib/rulesWs";
import { MAIL_FIRST, NO_OTHER_MEMBER, PRESET_LABEL, SEND_BY_EMAIL, answerDaysInput, approvalsNeeded, isVendorTier, monthsFor, presetFor, presetQuestions, type VendorPreset } from "@/lib/vendorPolicy";
import { customText } from "@/lib/vendorQuestions";
import { addedQuestions, vendorQuestionsOn } from "./vendorQuestions";
import { reasonBlock } from "@/lib/rules";
import { answerSave, conflictText, nextMark, revOf, type AnswerMark } from "@/lib/answerRevisions";
import type { ApprovalRow } from "../directory";
import type { Deps } from "../types";
import { approvalsView, approversFor, assertApprovers, invalid, membersOf, missing, nameTakenIn, namesOf, needsOf, ok, refuse, stepUp, str, sweepApprovals, txt, wsRoute, governanceIn, type Member, type WsHelpers, tellAbout, tellAboutRecord } from "./common";
import { settingOf } from "@/lib/governance";
import { pendingOf, registerFourEyes } from "./foureyes";
import { vendorSettingsOf } from "./vendorSettings";
import { vendorRequestDecided } from "@/lib/vendorRequests";
import { findingNotice, reassessedNotice, tellsFinding, vendorManagersTold, vendorPath } from "@/lib/vendorNotices";
import type { VendorRequest } from "./insight";
import type { Actor, Rec, WsTx } from "./store";
import { approvalRecord } from "./structured";
import { isEmail } from "@/lib/security";
import { mailConfigured, maskEmail, sendMail } from "../mail";
import { workEmailBlock } from "../visitor";
import { activeCollabs, endCollaborators, idList, isContact, mailClosed, mailPortal, mfaId, mfaNow, newPortal, portalReadiness, questionsOf, resetContactMfa, type PortalQuestionnaire } from "../vendorportal";
import { fileCan } from "@/lib/fileAccess";
import type { FileSurfaceDef } from "../files/routes";

/** A questionnaire as the company sees it: a portal one without its link hash, file locations or clarification base. WS2: each file carries
 *  what the viewer offers to this role (a hint; GET files/vendor-q/... decides). */
const portalView = (q: PortalQuestionnaire, now: number, role: string) => {
  if (!q.portal) return q;
  const p = q.portal; const can = fileCan("vendor-q", role);
  return { ...q, portal: { email: p.email, due: p.due, expiresAt: p.expiresAt, linkLive: !p.dead && p.expiresAt > now, version: p.version, clarify: p.clarify, history: p.history, readiness: portalReadiness(p), colleagues: activeCollabs(p).length,
    questions: questionsOf(p), preset: p.preset ?? "short",
    items: Object.fromEntries(Object.entries(p.items).map(([k, i]) => [k, { answer: i.answer, comment: i.comment, file: i.file ? { name: i.file.name, can } : null, ...(i.noFile ? { noFile: true } : {}) }])) } };
};

export interface Cert { id: string; type: string; expires: string; recordedBy: string; waived?: boolean; waiver?: { approvalId: string; approvedBy: string; requestedBy: string; reason: string } }
export interface Finding { id: string; title: string; sev: string; status: "Open" | "Closed"; by: string; at: string; closedBy?: string; closeReason?: string }
export interface Vendor {
  id: string; name: string; cat: string; tier: string; score: number; /** R14: a 128px PNG data URL (lib/logoImage.ts), or none */ logo?: string; status: "Active" | "In review" | "Needs evidence"; gate: "Pending" | "Approved" | "Blocked"; gateReason?: string;
  nextReview: string; certs: Cert[]; findings: Finding[]; monitoring: unknown[]; apps: unknown[];
  reassessments: { at: string; by: string; recordedBy: string; /** BP-027: the recorder by id (missing on one recorded before 2026-12-25) */ recordedById?: string; score: number; outcome: string }[];
  requestedBy?: string; requestedById?: string; addedBy?: string; addedById?: string; approvedBy?: string; data?: boolean; requestId?: string;
  /** GAP-049: who last changed whether the vendor processes customer data, and when (a change by an admin or owner after it was added). */ dataChangedBy?: string; dataChangedAt?: string;
  /** BP-023: the last time a blocked gate was reopened: who, when, why, and why it had been blocked. */ gateReopened?: { by: string; byId: string; at: string; reason: string; blocked?: string };
  /** Raised to Critical after its gate was approved: the gate waits for a new approval and the vendor stays in use (until the gate is decided). */ gateRenewal?: VendorGateRenewal;
}
export interface VendorQuestionnaire {
  id: string; vendorId: string; vendor: string; contact: string; contactId: string; customer: string; questions: { q: string; required: boolean }[]; answers: string[];
  status: "Sent" | "Submitted" | "Reopened" | "Cancelled"; sentBy: string; sentById: string; at: string; submittedAt?: string; note?: string;
  /** Owner decision of 2026-12-06: the preset of the vendor's tier when it was sent, and that tier (missing on one sent before the presets). */ preset?: VendorPreset; tier?: string;
  /** How many of the company's own questions (custom vendor questions add-on) it was sent with, after the preset's; missing: none. */ custom?: number;
  /** GAP-047: an open questionnaire cancelled by an admin or owner (kept, never deleted), with who, when and why. */ cancelledBy?: string; cancelledAt?: string; cancelReason?: string;
  /** Sent to a member: each answer's revision, by position (missing: revision 0). */ marks?: AnswerMark[];
}
/** GAP-047: a questionnaire still waiting for the contact's answers (it can be cancelled or given another contact). */
export const OPEN_Q: readonly VendorQuestionnaire["status"][] = ["Sent", "Reopened"];
export const VENDOR_MFA_RESET = "vendor.portal.mfa-reset";
export const VENDOR_KINDS = ["vendor.request.critical", "vendor.gate", "vendor.tier", "vendor.waiver", VENDOR_MFA_RESET];
/** The next review day for a tier under the company's cadence, counted from today. */
const nextReviewOf = async (t: WsTx, tier: string) => addMonthsIso(day(t.now), monthsFor((await vendorSettingsOf(t)).cadence, tier));
/** A Critical onboarding approval with the company's count as it is now (owner decision 2): the initiator starts it and `people - 1` others
 *  approve. The approvals.needs column holds 1 or 2 (migration 0003), so the full count goes in the request's payload (needsTotal: common.ts
 *  needsOf); the request keeps it whatever the setting becomes. */
async function criticalNeeds(t: WsTx) {
  const people = (await vendorSettingsOf(t)).criticalPeople; const approvals = approvalsNeeded(people);
  return { people, approvals, needs: (approvals >= 2 ? 2 : 1) as 1 | 2, more: approvals === 1 ? "one more approver is needed" : `${approvals} more approvers are needed` };
}
/** The questionnaires this company sent to a portal contact's address (how the company holds the contact). Paging phase 1b: every one, read
 *  by the address (never the oldest 5,000 of a list). */
const portalQs = async (t: WsTx, email: string) => {
  const out: PortalQuestionnaire[] = []; if (!email) return out;
  await t.scan<PortalQuestionnaire>("vendor-questionnaire", { portalEmail: email }, (b) => { for (const x of b) if (x.data.portal?.email === email) out.push(x.data); });
  // phase 3c: a collaborator is not indexed; their questionnaires are found by reading them all, a batch at a time
  if (!out.length) await t.scan<PortalQuestionnaire>("vendor-questionnaire", {}, (b) => { for (const x of b) if (x.data.portal && x.data.portal.email !== email && isContact(x.data.portal, email)) out.push(x.data); }, { batch: 500 });
  return out;
};
/** Everyone who can answer this questionnaire now: its contact and the colleagues helping. */
const answering = (p: NonNullable<PortalQuestionnaire["portal"]>) => [...new Set([p.email, ...activeCollabs(p).map((x) => x.email)])];
/** Gives the questionnaire a new link for `email` (every earlier link of a contact stops working); the answer date is never after the link's
 *  last day. Returns the link's token, and for the audit entry a new answer date. */
function renewLink(p: NonNullable<PortalQuestionnaire["portal"]>, email: string, now: number, linkDays: number): { token: string; moved: string } {
  const { portal, token } = newPortal(email, p.due, now, undefined, undefined, linkDays); const end = day(portal.expiresAt);
  p.email = email; p.tokenHash = portal.tokenHash; p.expiresAt = portal.expiresAt; p.fails = 0; p.dead = false; const late = p.due > end; if (late) p.due = end;
  delete p.linkUsed; // GAP-054: the new link starts a sign-in (the submission's own link stays refused: its token is replaced)
  return { token, moved: late ? `; the answer date is now ${end}, the link's last day` : "" };
}
/** Tells whoever manages the vendor (lib/vendorNotices.ts). `ms`: the members, read before the unit of work. */
const tellManagers = (t: WsTx, ms: readonly Member[], v: Vendor, text: string) =>
  tellAboutRecord(t, vendorManagersTold(v.addedById, ms.filter((m) => GATE_ROLES.includes(m.role)).map((m) => m.id), t.actor.id), "vendors", vendorPath(v.id), text);
/** Whether a questionnaire is already waiting for this vendor's answers (paging phase 1b: every questionnaire of the vendor). */
const waitingFor = (t: WsTx, vendorId: string) => t.exists("vendor-questionnaire", { vendorId, status: { in: [...OPEN_Q] } }); // GAP-047: a cancelled one waits for nothing
/** The company's vendor portal contacts (admins and owners): their vendors, whether an authenticator app is set up, and a pending reset. */
async function portalContacts(t: WsTx, pending: { kind: string; id: string; payload: Record<string, unknown> }[]) {
  const by = new Map<string, Set<string>>();
  for (const x of await t.list<PortalQuestionnaire>("vendor-questionnaire")) {
    const p = x.data.portal; if (!p) continue;
    // phase 3c: collaborators whose access has not ended are contacts too (an authenticator reset reaches them)
    for (const e of [p.email, ...activeCollabs(p).map((c) => c.email)]) if (e) by.set(e, (by.get(e) ?? new Set()).add(x.data.vendor));
  }
  const out = [];
  for (const [email, vendors] of by) out.push({ email, vendors: [...vendors], mfa: (await mfaNow(t, email)).enrolled, resetPending: pending.find((a) => a.kind === VENDOR_MFA_RESET && a.payload.contact === mfaId(email))?.id ?? null });
  return out;
}
const day = (ms: number) => isoDayOf(ms);
const fmt = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
/** "Overdue 9d" or "14 Feb 2027": the text every screen reads. */
export function vendorDueText(next: string, today: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return next || "";
  const d = Math.round((Date.parse(next + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400_000);
  return d < 0 ? `Overdue ${-d}d` : fmt(next);
}
const forbidOf = (v: Vendor) => [v.requestedById, v.addedById].filter((x): x is string => !!x);
const GATE_ROLES = ["admin", "owner"];
/** BP-027: the gate is never approved by whoever requested or added the vendor, nor by whoever recorded an assessment of it. `approvers`: the
 *  people who could decide it; one who recorded an assessment before the id was kept is found by name, as the decision does (vendorAssessedBy). */
const gateForbidOf = (v: Vendor, approvers: readonly Member[]) =>
  [...new Set([...forbidOf(v), ...v.reassessments.flatMap((x) => (x.recordedById ? [x.recordedById] : [])), ...approvers.filter((m) => vendorAssessedBy(v, m)).map((m) => m.id)])];
/** The people behind a gate approval so far: who started it and who voted. */
const gateParties = (a: { requestedBy: string; requestedByName: string; votes: { by: string; byName: string }[] }) =>
  [{ id: a.requestedBy, name: a.requestedByName }, ...a.votes.map((x) => ({ id: x.by, name: x.byName }))];
/** Marks the gate Approved, and the vendor Active when nothing holds it in review (BP-026). */
async function approveGate(t: WsTx, rec: Rec<Vendor>) {
  const v = rec.data; const active = vendorActiveOnApproval(v, await waitingFor(t, v.id));
  v.gate = "Approved"; delete v.gateReason; delete v.gateRenewal; if (active) v.status = "Active"; await save(t, rec);
}
/** Marks the gate Blocked and takes the vendor out of use. */
async function blockGate(t: WsTx, rec: Rec<Vendor>, reason: string) {
  const v = rec.data; v.gate = "Blocked"; v.gateReason = reason; v.status = "In review"; delete v.gateRenewal; await save(t, rec);
  await t.audit("vendor.gate.blocked", `${v.name}; reason: ${reason}`, "Vendor");
}
async function load(t: WsTx, id: string): Promise<Rec<Vendor>> { return (await t.get<Vendor>("vendor", str(id, 40))) ?? missing("Vendor"); }
const save = (t: WsTx, rec: Rec<Vendor>) => t.update("vendor", rec.id, rec.data, rec.version);
/** Vendor names are unique without case, among every vendor (paging phase 1b). */
const nameTaken = (t: WsTx, name: string) => nameTakenIn(t, "vendor", {}, name);

/** The vendor as the screens read it: the review due text, certificate states and the pending four-eyes markers. */
export function vendorView(v: Vendor, today: string, pending: { kind: string; id: string; payload: Record<string, unknown> }[]) {
  const mine = (kind: string) => pending.find((a) => a.kind === kind && a.payload.vendorId === v.id)?.id;
  return {
    ...v, due: vendorDueText(v.nextReview, today), certs: v.certs.map((c) => ({ ...c, status: certStateOf(c, today) })),
    gatePending: mine("vendor.gate"), tierPending: mine("vendor.tier"), waiverPending: mine("vendor.waiver"),
  };
}
async function onboard(t: WsTx, r: VendorRequest, approvedBy: string): Promise<Vendor> {
  if (await nameTaken(t, r.name)) invalid(`A vendor named ${r.name} is already in the inventory.`);
  const tier = isVendorTier(r.crit) ? r.crit : "Medium";
  const id = `V-${String(await t.next("vendor", 0)).padStart(3, "0")}`;
  const v: Vendor = { id, name: r.name, cat: r.cat || "General", tier, score: 70, status: "Needs evidence", gate: "Pending", nextReview: await nextReviewOf(t, tier),
    certs: [], findings: [], monitoring: [], apps: [], reassessments: [], requestedBy: r.requester, requestedById: r.requesterId, approvedBy, data: r.data, requestId: r.id };
  await t.insert("vendor", id, v);
  return v;
}
const closeRequest = async (t: WsTx, rec: Rec<VendorRequest>, status: "Approved" | "Rejected", note: string) => {
  rec.data.status = status; if (status === "Rejected") rec.data.decisionReason = note; await t.update("vendor-request", rec.id, rec.data, rec.version);
  if (rec.data.requesterId !== t.actor.id) await t.notify(rec.data.requesterId, vendorRequestDecided(rec.data.name, status === "Approved", note), "/ws/work");
};

registerFourEyes("vendor.request.critical", { mod: "vendors", apply: async (_d, t, a, by) => {
  const rec = (await t.get<VendorRequest>("vendor-request", String(a.payload.reqId))) ?? missing("Vendor request");
  if (rec.data.status !== "Pending") invalid("The vendor request was already decided.");
  const all = `${a.requestedByName}, ${by}`; // the person who started the approval, then each approver
  const v = await onboard(t, rec.data, all); await closeRequest(t, rec, "Approved", "");
  await t.audit("vendor.request.approved", `${v.name} → added to inventory (Critical, ${needsOf(a) + 1} people: approved by ${all}; requested by ${rec.data.requester})`, "Vendor");
} });
registerFourEyes("vendor.gate", { mod: "vendors", block: async (t, a) => {
  // BP-027: at every vote, not only the last one, so an assessor's approval is never on record (also on a request from before 2026-12-25)
  const rec = await t.get<Vendor>("vendor", String(a.payload.vendorId));
  return rec && vendorAssessedBy(rec.data, t.actor) ? `Segregation of duties: ${VENDOR_ASSESSOR_GATE}.` : null;
}, apply: async (_d, t, a, by) => {
  const rec = await load(t, String(a.payload.vendorId)); const v = rec.data;
  if (v.gate !== "Pending") invalid(`The gate is ${v.gate.toLowerCase()} now; this approval no longer applies.`);
  // BP-027: the last check, also for whoever started the request or voted before the rule existed
  if ([...gateParties(a), { id: t.actor.id, name: t.actor.name }].some((x) => vendorAssessedBy(v, x))) refuse("Segregation of duties: someone who recorded an assessment of this vendor started or approved this request. Reject it, and a different admin or owner starts it again.");
  await approveGate(t, rec);
  await t.audit("vendor.gate.approved", `${v.name} (Critical, ${needsOf(a) + 1} people: approved by ${a.requestedByName}, ${by})`, "Vendor");
}, closed: async (t, a, how, reason) => {
  // the new approval of a vendor in use was refused: it is blocked, as by the Block action (a first approval refused leaves the gate Pending)
  if (how !== "rejected") return;
  const rec = await t.get<Vendor>("vendor", String(a.payload.vendorId)); if (!rec || !vendorGateRenewing(rec.data)) return;
  await blockGate(t, rec, `The new approval as a Critical vendor was rejected: ${reason}`.slice(0, 300));
} });
registerFourEyes("vendor.tier", { mod: "vendors", apply: async (_d, t, a, by, ms) => {
  const rec = await load(t, String(a.payload.vendorId)); const v = rec.data; const to = String(a.payload.to);
  if (!isVendorTier(to)) invalid("Invalid tier.");
  // a questionnaire already sent keeps the questions it was sent with; the next one gets the new tier's preset
  const from = v.tier; v.tier = to; v.nextReview = await nextReviewOf(t, to);
  // owner decision of 2026-12-29: raised to Critical, an approved gate needs approval again; the vendor stays in use while it is collected
  const renew = vendorGateRenewalNeeded(v.gate, from, to);
  if (renew) { v.gate = "Pending"; v.gateRenewal = { at: day(t.now), from, requestedBy: a.requestedByName, approvedBy: by }; }
  await save(t, rec);
  await t.audit("vendor.tier.changed", `${v.name}: ${from} → ${to} (approved by ${by}; requested by ${a.requestedByName})`, "Vendor");
  if (!renew) return;
  const { people } = await criticalNeeds(t);
  await t.audit("vendor.gate.renewal_required", `${v.name}: raised from ${from} to Critical, so its approved gate is pending again (${people} people); ${vendorRenewalStatus(v.status)}`, "Vendor");
  for (const m of ms) if (GATE_ROLES.includes(m.role)) await t.notify(m.id, vendorRenewalNotice(v.name, people, v.status), `/ws/vendors/${encodeURIComponent(v.id)}`);
} });
registerFourEyes("vendor.waiver", { mod: "vendors", apply: async (_d, t, a, by) => {
  const rec = await load(t, String(a.payload.vendorId)); const v = rec.data;
  const expires = String(a.payload.expires); if (expires <= day(t.now)) invalid("The waiver's end date has passed. Request it again.");
  v.certs.push({ id: `CE-${await t.next("vendor-cert", 0)}`, type: String(a.payload.type), expires, recordedBy: a.requestedByName, waived: true, waiver: { approvalId: a.id, approvedBy: by, requestedBy: a.requestedByName, reason: String(a.payload.reason) } });
  await save(t, rec);
  await t.audit("vendor.waiver.approved", `${a.payload.type} for ${v.name} until ${expires} (approved by ${by}; ref ${a.id})`, "Vendor");
} });
/** A vendor contact's authenticator reset: applied in the approval's unit of work (the record emptied, every portal session of the contact
 *  ends at its next request). Refused (the approval rolls back) when the address no longer holds a questionnaire or has nothing to reset. */
registerFourEyes(VENDOR_MFA_RESET, { mod: "vendors", apply: async (d, t, a, by) => {
  const email = String(a.payload.email ?? ""); const who = `Vendor contact ${maskEmail(email)} (${String(a.payload.vendors ?? "")})`;
  const qs = await portalQs(t, email); if (!qs.length) invalid("This address no longer answers any questionnaire of your company. Reject this request.");
  if (!(await resetContactMfa(t, email))) invalid("This contact has no authenticator app to reset any more. Reject this request.");
  await t.audit("vendor.portal.mfa.reset_approved", `${who}; requested by ${a.requestedByName}; approved by ${by}; request ${a.id}`, "Vendor");
  await t.audit("vendor.portal.mfa.reset", `${who}: authenticator app and recovery codes removed, open portal sessions ended; they add an app at their next sign-in; request ${a.id}`, "Vendor");
  // the contact is told (no secret, no link): as for a member's reset, once the approval's unit of work has committed (its log entry is
  // written on another connection: connGuard.ts); a mail failure never undoes it
  const company = qs[0].customer; const tenantId = t.actor.tenantId;
  return () => sendMail(d, email, { t: "vendor-mfa-reset", company }, { tenantId, actor: "System", ip: "system" });
}, closed: async (t, a, how, reason) => {
  const who = `Vendor contact ${maskEmail(String(a.payload.email ?? ""))} (${String(a.payload.vendors ?? "")})`;
  await t.audit(how === "rejected" ? "vendor.portal.mfa.reset_rejected" : "vendor.portal.mfa.reset_withdrawn", `${who}; request ${a.id}${reason ? `; reason: ${reason}` : ""}`, "Vendor");
} });

/** The company's name as a vendor sees it. The directory takes its own connection: read it before a unit of work (connGuard.ts). */
const companyName = async (d: Deps, a: Actor) => (await d.dir.companiesOf(a.id)).find((m) => m.company.id === a.tenantId)?.company.name ?? "your customer";

export function vendorRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** `people`: the company's members and its name (`pre`), read before the unit of work (connGuard.ts) for the actions that need them. */
  const manage = (fn: (d: Deps, t: WsTx, rec: Rec<Vendor>, b: Record<string, unknown>, p: string[], pre: { ms: Member[]; company: string; custom: boolean; approvers: Member[] }) => Promise<unknown>, opts: { people?: boolean; /** it tells members: they are read first */ tells?: boolean; /** BP-027: an assessment action, open to a risk analyst too */ assess?: boolean; /** the kind it may ask approval for: who could decide it is read first */ asks?: string } = {}) => wsRoute(h, "vendors", async (d, r, c) => {
    refuse((opts.assess ? vendorAssessBlock : vendorManageBlock)(c.actor.role));
    // `custom`: whether the company's own questions are added (the custom vendor questions add-on, read from its billing account)
    const approvers = opts.asks ? await approversFor(d, c.actor, "vendors", { kind: opts.asks, approverRoles: GATE_ROLES }) : [];
    const pre = opts.people ? { ms: await membersOf(d, c.actor), company: await companyName(d, c.actor), custom: await vendorQuestionsOn(d, c.actor), approvers } : { ms: opts.tells ? await membersOf(d, c.actor) : [], company: "", custom: false, approvers };
    return tx(d, c, async (t) => { await sweepApprovals(t, VENDOR_KINDS); const rec = await load(t, r.path[2]); return ok({ ok: true, ...((await fn(d, t, rec, r.body, r.path, pre)) as object) }); });
  });

  const data = wsRoute(h, "vendors", async (d, _r, c) => { const ms = await membersOf(d, c.actor); const linkDays = settingOf<number>(await governanceIn(d, c.actor), "vendor.linkDays"); return ok(await tx(d, c, async (t) => { // before the unit of work (connGuard.ts)
    await sweepApprovals(t, VENDOR_KINDS);
    const names = namesOf(ms);
    const pending = await pendingOf(t, VENDOR_KINDS); const today = day(t.now); const manager = !vendorManageBlock(c.actor.role);
    return {
      vendors: (await t.list<Vendor>("vendor")).map((x) => vendorView(x.data, today, pending)),
      requests: manager ? (await t.list<VendorRequest>("vendor-request")).map((x) => x.data).filter((x) => x.status === "Pending").reverse()
        .map((x) => ({ ...x, pendingApproval: pending.find((a) => a.kind === "vendor.request.critical" && a.payload.reqId === x.id)?.id })) : [],
      // a portal questionnaire's link hash and file locations never leave the server
      questionnaires: (await t.list<PortalQuestionnaire>("vendor-questionnaire")).map((x) => portalView(x.data, t.now, c.actor.role)),
      mail: mailConfigured(d), linkDays,
      contacts: ms.filter((m) => m.role === "vendor").map((m) => ({ id: m.id, name: m.name })),
      portalContacts: manager ? await portalContacts(t, pending) : [],
      // BP-027: who only assesses sees the decisions about vendors, not the requests that carry a contact's address or a colleague's vendor request
      approvals: await approvalsView(t, manager || c.actor.readOnly ? VENDOR_KINDS : ["vendor.gate", "vendor.tier", "vendor.waiver"], names),
      settings: await vendorSettingsOf(t), // the company's cadence and Critical approver count (Team & Rules › Vendor rules)
    };
  })); });
  const reqApprove = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorManageBlock(c.actor.role));
    const approvers = await approversFor(d, c.actor, "vendors", { kind: "vendor.request.critical", approverRoles: GATE_ROLES }); // before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      await sweepApprovals(t, VENDOR_KINDS);
      const rec = (await t.get<VendorRequest>("vendor-request", str(r.path[2], 20))) ?? missing("Request"); const q = rec.data;
      if (q.status !== "Pending") invalid("This request was already decided.");
      if ((await pendingOf(t, ["vendor.request.critical"])).some((a) => a.payload.reqId === q.id)) invalid("This request is already awaiting approval");
      if (q.requesterId === c.actor.id) refuse("Segregation of duties: you cannot approve a vendor request you raised.");
      if (q.crit === "Critical") {
        const n = await criticalNeeds(t);
        assertApprovers(c.actor, approvers, { kind: "vendor.request.critical", forbid: [q.requesterId], needs: n.approvals, none: VENDOR_ASK_NOBODY });
        await t.request({ kind: "vendor.request.critical", title: `Onboard Critical-tier vendor ${q.name.slice(0, 80)} (${q.id})`, subject: q.id, payload: { reqId: q.id, firstApprover: c.actor.name, people: n.people, needsTotal: n.approvals }, needs: n.needs,
          approverRoles: ["admin", "owner"], forbid: [q.requesterId], ttlMs: VENDOR_CRITICAL_TTL_H * 3600_000 });
        await t.audit("vendor.request.approval_requested", `${q.name} (Critical tier, ${n.people} people: started by ${c.actor.name}; ${n.more})`, "Vendor", false, { record: { kind: "vendor-request", id: q.id } });
        return ok({ ok: true, name: q.name, pending: true, people: n.people });
      }
      const v = await onboard(t, q, c.actor.name); await closeRequest(t, rec, "Approved", "");
      await t.audit("vendor.request.approved", `${v.name} → added to inventory (approved by ${c.actor.name}; requested by ${q.requester})`, "Vendor");
      return ok({ ok: true, name: v.name, pending: false, id: v.id });
    });
  });
  const reqDismiss = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorManageBlock(c.actor.role));
    const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    return tx(d, c, async (t) => {
      const rec = (await t.get<VendorRequest>("vendor-request", str(r.path[2], 20))) ?? missing("Request");
      if (rec.data.status !== "Pending") invalid("This request was already decided.");
      if ((await pendingOf(t, ["vendor.request.critical"])).some((a) => a.payload.reqId === rec.id)) invalid("This request is awaiting approval; withdraw the approval first");
      await closeRequest(t, rec, "Rejected", reason);
      await t.audit("vendor.request.dismissed", `${rec.data.name}; reason: ${reason}`, "Vendor");
      return ok({ ok: true, name: rec.data.name });
    });
  });
  const create = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorManageBlock(c.actor.role));
    const name = txt(r.body.name, 120); if (!name) invalid("Vendor name is required."); { const bad = recordTitleBlock("Vendor name", name); if (bad) invalid(bad); }
    const sc = String(r.body.score ?? "").trim() === "" ? 75 : vendorScore(r.body.score); if (sc === null) invalid("Enter a score between 0 and 100.");
    const tier = isVendorTier(r.body.tier) ? r.body.tier : "Medium";
    // GAP-049: asked when the vendor is added (as a My Work request asks): the Trust Center lists approved vendors that process customer data
    if (typeof r.body.data !== "boolean") invalid("Say whether this vendor processes customer data.");
    const processes = r.body.data === true;
    return tx(d, c, async (t) => {
      if (await nameTaken(t, name)) invalid(`A vendor named ${name} is already in the inventory.`);
      const id = `V-${String(await t.next("vendor", 0)).padStart(3, "0")}`;
      await t.insert("vendor", id, { id, name, cat: txt(r.body.cat, 80) || "General", tier, score: sc!, status: "Needs evidence", gate: "Pending", nextReview: await nextReviewOf(t, tier),
        certs: [], findings: [], monitoring: [], apps: [], reassessments: [], addedBy: c.actor.name, addedById: c.actor.id, data: processes } satisfies Vendor);
      await t.audit("vendor.added", `${name}, ${tier} tier, ${processes ? "processes" : "does not process"} customer data`, "Vendor");
      return ok({ ok: true, name, tier, id });
    });
  });
  /** GAP-049: an admin or owner changes whether the vendor processes customer data, with a reason, audited. An approved vendor that
   *  processes customer data is listed as a sub-processor on the Trust Center, so the change can add it to or take it off that list. */
  const dataFlag = manage(async (_d, t, rec, b) => {
    const v = rec.data; if (typeof b.data !== "boolean") invalid("Say whether this vendor processes customer data.");
    const to = b.data === true; const was = v.data === true;
    if (to === was) invalid(`${v.name} is already recorded as ${was ? "processing" : "not processing"} customer data.`);
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    v.data = to; v.dataChangedBy = t.actor.name; v.dataChangedAt = day(t.now); await save(t, rec);
    const listed = vendorGateStands(v) ? (to ? "; now listed as a sub-processor on the Trust Center" : "; no longer listed as a sub-processor on the Trust Center") : "";
    await t.audit("vendor.data.changed", `${v.name}: processes customer data ${was ? "yes" : "no"} → ${to ? "yes" : "no"}${listed}; reason: ${reason}`, "Vendor");
    return { data: to };
  });
  const gate = manage(async (_d, t, rec, b, _p, pre) => {
    const v = rec.data; const decision = str(b.decision, 10);
    if (decision !== "Approved" && decision !== "Blocked") invalid("Invalid decision");
    if (decision === "Blocked") {
      const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters for blocking.");
      // blocking wins: a pending Critical gate approval is withdrawn so it can never override the block
      for (const a of (await pendingOf(t, ["vendor.gate"])).filter((x) => x.payload.vendorId === v.id)) {
        await t.setApproval(a.id, "Withdrawn", `gate blocked by ${t.actor.name}`); await t.audit("approval.vendor.gate.withdrawn", `${a.title} (${a.id}); gate blocked`, "Approval");
        await tellAbout(t, a.requestedBy, a, vendorBlockedText(t.actor.name, v.name, reason));
      }
      await blockGate(t, rec, reason);
      return { name: v.name, pending: false };
    }
    if (v.gate === "Approved") invalid("The onboarding gate is already approved.");
    if (v.gate === "Blocked") invalid(VENDOR_GATE_BLOCKED); // BP-023
    if (forbidOf(v).includes(t.actor.id)) refuse("Segregation of duties: you requested or added this vendor, so you cannot approve its onboarding gate.");
    if (vendorAssessedBy(v, t.actor)) refuse(`Segregation of duties: ${VENDOR_ASSESSOR_GATE}.`); // BP-027
    if ((await pendingOf(t, ["vendor.gate"])).some((a) => a.payload.vendorId === v.id)) invalid("The onboarding gate is already awaiting approval");
    if (v.tier === "Critical") {
      const n = await criticalNeeds(t); const forbid = gateForbidOf(v, pre.approvers);
      assertApprovers(t.actor, pre.approvers, { kind: "vendor.gate", forbid, needs: n.approvals, none: VENDOR_GATE_NOBODY });
      await t.request({ kind: "vendor.gate", title: vendorGateRenewing(v) ? vendorRenewalTitle(v.name.slice(0, 80), v.status) : `Approve onboarding gate for Critical-tier vendor ${v.name.slice(0, 80)}`, subject: v.id, payload: { vendorId: v.id, firstApprover: t.actor.name, people: n.people, needsTotal: n.approvals }, needs: n.needs,
        approverRoles: GATE_ROLES, forbid, ttlMs: VENDOR_CRITICAL_TTL_H * 3600_000 });
      await t.audit("vendor.gate.approval_requested", `${v.name} (Critical tier, ${n.people} people: started by ${t.actor.name}; ${n.more})`, "Vendor", false, { record: { kind: "vendor", id: v.id } });
      return { name: v.name, pending: true, people: n.people };
    }
    await approveGate(t, rec);
    await t.audit("vendor.gate.approved", v.name, "Vendor");
    return { name: v.name, pending: false };
  }, { asks: "vendor.gate" });
  /** BP-023: a blocked gate goes back to Pending with a reason, so the vendor can be approved without being added again. Its certificates,
   *  findings, assessments and questionnaires stay, with why it had been blocked. The approval that follows is a separate decision. */
  const gateReopen = manage(async (_d, t, rec, b) => {
    const v = rec.data; if (v.gate !== "Blocked") invalid("Only a blocked onboarding gate can be reopened.");
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters for reopening.");
    const blocked = v.gateReason; v.gate = "Pending"; v.status = "In review"; delete v.gateReason; delete v.gateRenewal;
    v.gateReopened = { by: t.actor.name, byId: t.actor.id, at: day(t.now), reason, ...(blocked ? { blocked } : {}) }; await save(t, rec);
    await t.audit("vendor.gate.reopened", `${v.name}; reason: ${reason}${blocked ? `; it was blocked because: ${blocked}` : ""}`, "Vendor");
    return { name: v.name };
  });
  const cert = manage(async (_d, t, rec, b) => {
    const v = rec.data; const type = txt(b.type, 120); if (!type) invalid("Type is required.");
    const expires = txt(b.expires, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(Date.parse(expires + "T00:00:00Z"))) invalid("Enter the certificate's expiry date.");
    v.certs.push({ id: `CE-${await t.next("vendor-cert", 0)}`, type, expires, recordedBy: t.actor.name }); await save(t, rec);
    await t.audit("vendor.cert.added", `${type} for ${v.name} (expires ${expires})`, "Vendor");
    return { type, name: v.name };
  });
  const waiver = manage(async (_d, t, rec, b, _p, { approvers }) => {
    const v = rec.data; const type = txt(b.type, 120); if (!type) invalid("Type is required.");
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    const exp = txt(b.expires, 10); const today = day(t.now);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(exp) || exp <= today || exp > addMonthsIso(today, 12)) invalid("Waiver expiry must be a future date within 12 months.");
    if ((await pendingOf(t, ["vendor.waiver"])).some((a) => a.payload.vendorId === v.id)) invalid("A waiver is already awaiting approval for this vendor");
    assertApprovers(t.actor, approvers, { kind: "vendor.waiver", forbid: forbidOf(v), needs: 1, none: VENDOR_ASK_NOBODY });
    await t.request({ kind: "vendor.waiver", title: `Waive ${type} for ${v.name.slice(0, 80)} until ${exp}`, subject: v.id, payload: { vendorId: v.id, type, reason, expires: exp }, needs: 1,
      approverRoles: ["admin", "owner"], forbid: forbidOf(v), ttlMs: 24 * 3600_000 });
    await t.audit("vendor.waiver.requested", `${type} for ${v.name} until ${exp}; reason: ${reason}`, "Vendor", false, { record: { kind: "vendor", id: v.id } });
    return { type, name: v.name };
  }, { asks: "vendor.waiver" });
  const finding = manage(async (_d, t, rec, b, _p, { ms }) => {
    const v = rec.data; const title = txt(b.title, 300); if (!title) invalid("Finding description is required.");
    const sev = (VENDOR_FINDING_SEVS as readonly string[]).includes(String(b.sev)) ? String(b.sev) : "Medium";
    v.findings.push({ id: `VF-${await t.next("vendor-finding", 100)}`, title, sev, status: "Open", by: t.actor.name, at: day(t.now) }); await save(t, rec);
    await t.audit("vendor.finding.flagged", `${title} (${v.name})`, "Vendor");
    if (tellsFinding(sev)) await tellManagers(t, ms, v, findingNotice(t.actor.name, v.name, sev, title));
    return { title, name: v.name };
  }, { assess: true, tells: true });
  const closeFinding = manage(async (_d, t, rec, b, p) => {
    const v = rec.data; const f = v.findings.find((x) => x.id === str(p[4], 20)) ?? missing("Finding");
    if (f.status === "Closed") invalid("The finding is already closed.");
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Describe how it was resolved (at least 10 characters).");
    f.status = "Closed"; f.closedBy = t.actor.name; f.closeReason = reason; await save(t, rec);
    await t.audit("vendor.finding.closed", `${f.title} (${v.name}); ${reason}`, "Vendor");
    return { title: f.title };
  });
  const reassess = manage(async (_d, t, rec, b, _p, { ms }) => {
    const v = rec.data; const sc = vendorScore(b.score); if (sc === null) invalid("Enter a score between 0 and 100.");
    const out = (VENDOR_OUTCOMES as readonly string[]).includes(String(b.outcome)) ? String(b.outcome) : VENDOR_OUTCOMES[0];
    // BP-027: whoever starts or votes on the approval of this vendor's gate does not assess it meanwhile
    const open: ApprovalRow[] = []; // read again with a lock, so a vote being recorded now is seen
    for (const x of await pendingOf(t, ["vendor.gate"])) if (x.payload.vendorId === v.id) { const a = await t.approval(x.id, ["vendor.gate"]); if (a?.status === "Pending") open.push(a); }
    if (open.some((a) => gateParties(a).some((x) => x.id === t.actor.id))) refuse(`Segregation of duties: ${VENDOR_APPROVER_ASSESS}.`);
    v.score = sc!; v.status = vendorStatusAfterAssessment(v, out); v.nextReview = await nextReviewOf(t, v.tier);
    v.reassessments.push({ at: day(t.now), by: txt(b.by, 80) || t.actor.name, recordedBy: t.actor.name, recordedById: t.actor.id, score: sc!, outcome: out }); await save(t, rec);
    await t.audit("vendor.reassessed", `${v.name}, score ${sc}, ${out}`, "Vendor");
    await tellManagers(t, ms, v, reassessedNotice(t.actor.name, v.name, sc!, out));
    // and from now on they may not decide the open approval: it leaves their My Work, its buttons are off and no vote of theirs is taken
    for (const a of open.filter((x) => !x.forbid.includes(t.actor.id))) {
      await t.forbidApprover(a.id, t.actor.id);
      await t.audit("approval.vendor.gate.excluded", `${a.title} (${a.id}): ${t.actor.name} recorded an assessment of this vendor, so they may not decide this request`, "Approval", false, { record: approvalRecord(a) });
    }
    return { name: v.name, score: sc, outcome: out, status: v.status };
  }, { assess: true, tells: true });
  /** R14: set or remove the vendor's logo (a small PNG, checked again here); no approval: it changes how the vendor looks, not its risk.
   *  WS5: the logo is its own upload surface (PNG only); its pixels are decoded and encoded again here and only the new PNG is kept. */
  const logo = manage(async (_d, t, rec, b) => {
    const v = rec.data; const given = b.logo === null ? null : b.logo;
    if (given !== null && !isLogoDataUrl(given)) invalid("The logo must be a PNG image of at most 64 KB.");
    const next = given === null ? null : cleanLogo(given as string, LOGO_MAX_BYTES);
    if (given !== null && next === null) invalid("The logo could not be read as a PNG picture. Choose another image.");
    if (next === null) delete v.logo; else v.logo = next;
    await save(t, rec);
    await t.audit(next === null ? "vendor.logo.removed" : "vendor.logo.changed", v.name, "Vendor");
    return { name: v.name, logo: next };
  });
  const tier = manage(async (_d, t, rec, b, _p, { approvers }) => {
    const v = rec.data; const to = str(b.tier, 20);
    if (!isVendorTier(to)) invalid("Choose a tier from the list");
    if (to === v.tier) return { changed: false, pending: false, name: v.name, from: v.tier, to };
    if ((await pendingOf(t, ["vendor.tier"])).some((a) => a.payload.vendorId === v.id)) invalid("A tier change is already awaiting approval for this vendor");
    assertApprovers(t.actor, approvers, { kind: "vendor.tier", forbid: forbidOf(v), needs: 1, none: VENDOR_ASK_NOBODY });
    await t.request({ kind: "vendor.tier", title: `Change tier of ${v.name.slice(0, 80)}: ${v.tier} → ${to}`, subject: v.id, payload: { vendorId: v.id, from: v.tier, to }, needs: 1,
      approverRoles: ["admin", "owner"], forbid: forbidOf(v), ttlMs: 24 * 3600_000 });
    await t.audit("vendor.tier.change_requested", `${v.name}: ${v.tier} → ${to}`, "Vendor", false, { record: { kind: "vendor", id: v.id } });
    return { changed: true, pending: true, name: v.name, from: v.tier, to };
  }, { asks: "vendor.tier" });
  /** Sends the company's vendor questionnaire to the vendor's contact (a member with the Vendor role). */
  const sendQ = manage(async (d, t, rec, b, _p, { ms, company, custom }) => {
    const v = rec.data;
    const contact = ms.find((m) => m.id === str(b.contactId, 100) && m.role === "vendor");
    if (!contact) invalid(ms.some((m) => m.role === "vendor") ? "Choose a member with the Vendor role." : mailConfigured(d) ? SEND_BY_EMAIL : MAIL_FIRST);
    if (await waitingFor(t, v.id)) invalid("A questionnaire is already waiting for this vendor's answers.");
    const id = `VQ-${await t.next("vendor-questionnaire", 0)}`; const preset = presetFor(v.tier);
    // the tier's preset and then the company's own questions (add-on), copied: every question needs an answer (as in the vendor portal), and a
    // later tier change, question edit or retirement never touches it
    const added = await addedQuestions(t, custom); const qs = [...presetQuestions(v.tier), ...added];
    await t.insert("vendor-questionnaire", id, { id, vendorId: v.id, vendor: v.name, contact: contact!.name, contactId: contact!.id, customer: company,
      questions: qs.map((x) => ({ q: x.text, required: true })), answers: qs.map(() => ""), status: "Sent", sentBy: t.actor.name, sentById: t.actor.id, at: day(t.now), preset, tier: v.tier, ...(added.length ? { custom: added.length } : {}) } satisfies VendorQuestionnaire);
    v.status = "In review"; await save(t, rec);
    await t.audit("vendor.questionnaire.sent", `${v.name} to ${contact!.name} (${id}): ${PRESET_LABEL[preset]}${customText(added.length)}, ${v.tier} tier`, "Vendor");
    await t.notify(contact!.id, `${t.actor.name} sent you the security questionnaire for ${v.name}.`, "/ws/questionnaires");
    return { name: v.name, id };
  }, { people: true, assess: true });
  /** Sends the vendor assessment to a contact's work email: they answer in the standalone vendor portal (server/vendorportal.ts). Needs email. */
  const sendQByEmail = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorAssessBlock(c.actor.role));
    if (!mailConfigured(d)) invalid(MAIL_FIRST);
    const email = str(r.body.email, 254).toLowerCase(); if (!isEmail(email)) invalid("Enter the contact's work email.");
    const block = workEmailBlock(email); if (block) invalid(block);
    const company = await companyName(d, c.actor); const custom = await vendorQuestionsOn(d, c.actor); // read before the unit of work (connGuard.ts)
    const linkDays = settingOf<number>(await governanceIn(d, c.actor), "vendor.linkDays"); // phase 3a, read before the unit of work (connGuard.ts)
    const asked = answerDaysInput(r.body.dueDays, linkDays); const dueIn = "error" in asked ? invalid(asked.error) : asked.days; // never after the link stops working
    const out = await tx(d, c, async (t) => {
      const rec = await load(t, r.path[2]); const v = rec.data;
      if (await waitingFor(t, v.id)) invalid("A questionnaire is already waiting for this vendor's answers.");
      const id = `VQ-${await t.next("vendor-questionnaire", 0)}`; const preset = presetFor(v.tier);
      const added = await addedQuestions(t, custom); const qs = [...presetQuestions(v.tier), ...added];
      const { portal, token } = newPortal(email, day(t.now + dueIn * 86_400_000), t.now, qs, preset, linkDays); // the tier's preset and the company's questions, copied
      const q: PortalQuestionnaire = { id, vendorId: v.id, vendor: v.name, contact: email, contactId: "", customer: company, questions: qs.map((x) => ({ q: x.text, required: x.critical })),
        answers: qs.map(() => ""), status: "Sent", sentBy: t.actor.name, sentById: t.actor.id, at: day(t.now), portal, preset, tier: v.tier, ...(added.length ? { custom: added.length } : {}) };
      await t.insert("vendor-questionnaire", id, q);
      v.status = "In review"; await save(t, rec);
      await t.audit("vendor.questionnaire.sent", `${v.name} to ${email} through the vendor portal (${id}), due ${portal.due}: ${PRESET_LABEL[preset]}${customText(added.length)}, ${v.tier} tier`, "Vendor");
      return { q, token };
    });
    const m = await mailPortal(d, r, c.actor, out.q, out.token);
    return ok({ ok: true, id: out.q.id, name: out.q.vendor, emailed: m.sent });
  });
  /** A new portal link for a questionnaire sent by email (the old one stops working; three wrong addresses are forgiven), emailed again. */
  const portalRelink = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorAssessBlock(c.actor.role));
    if (!mailConfigured(d)) invalid("Email is not set up yet.");
    const linkDays = settingOf<number>(await governanceIn(d, c.actor), "vendor.linkDays"); // phase 3a, read before the unit of work (connGuard.ts)
    const out = await tx(d, c, async (t) => {
      const rec = (await t.get<PortalQuestionnaire>("vendor-questionnaire", str(r.path[2], 20))) ?? missing("Questionnaire"); const p = rec.data.portal;
      if (!p) invalid("This questionnaire was sent to a member, not by email.");
      if (rec.data.status === "Submitted") invalid("This questionnaire was submitted. Ask for a clarification instead.");
      if (rec.data.status === "Cancelled") invalid("This questionnaire was cancelled.");
      const { token, moved } = renewLink(p!, p!.email, t.now, linkDays);
      await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
      await t.audit("vendor.portal.link_sent", `${rec.data.vendor} (${rec.id}) to ${p!.email}${moved}`, "Vendor");
      return { q: rec.data, token };
    });
    const m = await mailPortal(d, r, c.actor, out.q, out.token, out.q.status === "Reopened");
    return m.sent ? ok({ ok: true }) : invalid("The email could not be sent just now. Try again later.");
  });
  /** Reopens a submitted questionnaire with a note (a clarification round). By email: only the chosen questions reopen, and the vendor is emailed. */
  const reopenQ = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorManageBlock(c.actor.role));
    const note = txt(r.body.note, 500); if (note.length < 10) invalid("Say what needs clarifying (at least 10 characters).");
    const linkDays = settingOf<number>(await governanceIn(d, c.actor), "vendor.linkDays"); // phase 3a, read before the unit of work (connGuard.ts)
    const out = await tx(d, c, async (t) => {
      const rec = (await t.get<PortalQuestionnaire>("vendor-questionnaire", str(r.path[2], 20))) ?? missing("Questionnaire");
      if (rec.data.status !== "Submitted") invalid("Only a submitted questionnaire can be reopened.");
      let token = ""; let moved = ""; const p = rec.data.portal;
      if (p) {
        const ids = (Array.isArray(r.body.questions) ? (r.body.questions as unknown[]) : []).map((x) => str(x, 10)).filter((x) => questionsOf(p).some((q) => q.id === x));
        if (!ids.length) invalid("Choose the questions that need a clarification.");
        p.clarify = [...new Set(ids)]; p.clarifyNote = note; p.clarifyAt = day(t.now); p.base = Object.fromEntries(p.clarify.map((id) => [id, { ...p.items[id] }]));
        ({ token, moved } = renewLink(p, p.email, t.now, linkDays));
      }
      rec.data.status = "Reopened"; rec.data.note = note; await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
      await t.audit("vendor.questionnaire.reopened", `${rec.data.vendor} (${rec.id}): ${note.slice(0, 200)}${p ? `; questions ${p.clarify.join(", ")}` : ""}${moved}`, "Vendor");
      if (!p) await t.notify(rec.data.contactId, `${c.actor.name} asked for clarification on the ${rec.data.vendor} questionnaire: ${note.slice(0, 120)}`, "/ws/questionnaires");
      return { q: rec.data, token };
    });
    const emailed = out.token ? (await mailPortal(d, r, c.actor, out.q, out.token, true)).sent : undefined;
    return ok({ ok: true, emailed });
  });

  /** GAP-047: cancels a questionnaire still waiting for answers (Sent, or Reopened for a clarification), with a reason, so the company can send
   *  another. The record stays (never deleted), marked Cancelled with who, when and why. A portal link stops working at once, and so does an
   *  open portal session (it opens only a questionnaire whose link is live); a member contact no longer sees it in Questionnaires. */
  const cancelQ = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorManageBlock(c.actor.role));
    const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
    const out = await tx(d, c, async (t) => {
      const rec = (await t.get<PortalQuestionnaire>("vendor-questionnaire", str(r.path[2], 20))) ?? missing("Questionnaire"); const q = rec.data;
      if (!OPEN_Q.includes(q.status)) invalid(q.status === "Cancelled" ? "This questionnaire was already cancelled." : "A submitted questionnaire stays on record. Only one still waiting for answers can be cancelled.");
      const was = q.status;
      q.status = "Cancelled"; q.cancelledBy = t.actor.name; q.cancelledAt = day(t.now); q.cancelReason = reason;
      const told = q.portal ? answering(q.portal) : []; if (q.portal) { q.portal.dead = true; delete q.portal.linkUsed; }
      await t.update("vendor-questionnaire", rec.id, q, rec.version);
      await t.audit("vendor.questionnaire.cancelled", `${q.vendor} (${rec.id}), ${was === "Reopened" ? "reopened for clarification" : "waiting for answers"}, sent to ${q.contact}; reason: ${reason}`, "Vendor");
      if (!q.portal && q.contactId) await t.notify(q.contactId, `${c.actor.name} cancelled the security questionnaire for ${q.vendor}.`);
      return { q, told };
    });
    await mailClosed(d, r, c.actor, out.q, out.told, "cancelled");
    return ok({ ok: true, name: out.q.vendor });
  });
  /** GAP-047 (owner's decision: both): gives a questionnaire still waiting for answers another contact. By email: the new work address gets a
   *  new link and the old link stops working (the earlier contact's open portal session too: a session opens only the questionnaire of its own
   *  address); draft answers stay for the new contact, and every colleague the earlier contact
   *  added loses access (also at the same domain; the new contact can add them again). To a member: another member with the Vendor role; the earlier contact no longer sees it.
   *  The way it was sent stays (email stays email, a member stays a member). */
  const contactQ = wsRoute(h, "vendors", async (d, r, c) => {
    refuse(vendorManageBlock(c.actor.role));
    const ms = await membersOf(d, c.actor); // read before the unit of work (connGuard.ts)
    const email = str(r.body.email, 254).toLowerCase(); const contactId = str(r.body.contactId, 100);
    const linkDays = settingOf<number>(await governanceIn(d, c.actor), "vendor.linkDays"); // phase 3a, read before the unit of work (connGuard.ts)
    const out = await tx(d, c, async (t) => {
      const rec = (await t.get<PortalQuestionnaire>("vendor-questionnaire", str(r.path[2], 20))) ?? missing("Questionnaire"); const q = rec.data;
      if (!OPEN_Q.includes(q.status)) invalid(q.status === "Cancelled" ? "This questionnaire was cancelled." : "This questionnaire was submitted. Its contact can no longer change.");
      const was = q.contact; const p = q.portal;
      if (p) {
        if (!mailConfigured(d)) invalid("Email is not set up yet.");
        if (!isEmail(email)) invalid("This questionnaire was sent by email. Enter the new contact's work email.");
        const block = workEmailBlock(email); if (block) invalid(block);
        if (email === p.email) invalid("That is already the contact's address. Use Send a new link instead.");
        const told = answering(p).filter((x) => x !== email); // the new contact gets the new link
        const { token, moved } = renewLink(p, email, t.now, linkDays); q.contact = email;
        const ended = endCollaborators(p, t.now, "contact");
        await t.update("vendor-questionnaire", rec.id, q, rec.version);
        await t.audit("vendor.questionnaire.contact_changed", `${q.vendor} (${rec.id}): ${was} → ${email}; a new link was sent to the new address and the earlier link no longer works${moved}`, "Vendor");
        if (ended.length) await t.audit("vendor.portal.collaborators_ended", `${q.vendor} (${rec.id}): ${ended.join(", ")}, because the contact changed`, "Vendor");
        return { q, token, told };
      }
      const next = ms.find((m) => m.id === contactId && m.role === "vendor");
      if (!next) invalid(ms.some((m) => m.role === "vendor" && m.id !== q.contactId) ? "This questionnaire was sent to a member. Choose another member with the Vendor role." : `This questionnaire was sent to a member. ${NO_OTHER_MEMBER(mailConfigured(d))}`);
      if (next!.id === q.contactId) invalid("That member is already the contact.");
      const before = q.contactId; q.contact = next!.name; q.contactId = next!.id;
      await t.update("vendor-questionnaire", rec.id, q, rec.version);
      await t.audit("vendor.questionnaire.contact_changed", `${q.vendor} (${rec.id}): ${was} → ${next!.name}; the earlier contact no longer sees it`, "Vendor");
      await t.notify(next!.id, `${c.actor.name} asked you to answer the security questionnaire for ${q.vendor}.`, "/ws/questionnaires");
      if (before && before !== next!.id) await t.notify(before, `${c.actor.name} gave the security questionnaire for ${q.vendor} to another contact.`);
      return { q, token: "", told: [] };
    });
    const emailed = out.token ? (await mailPortal(d, r, c.actor, out.q, out.token, out.q.status === "Reopened")).sent : undefined; // the new contact first
    await mailClosed(d, r, c.actor, out.q, out.told, "contact");
    return ok({ ok: true, contact: out.q.contact, emailed });
  });

  /** Asks to reset a vendor portal contact's authenticator app (company admins; the password confirmed). A different admin or owner approves. */
  const contactMfaReset = wsRoute(h, "vendors", async (d, r, c) => {
    const me = c.actor; refuse(roleBlock(me.role, "asking to reset a vendor contact's authenticator app", "admin"));
    const email = str(r.body.email, 254).trim().toLowerCase(); if (!isEmail(email)) invalid("Enter the contact's email address.");
    const reason = txt(r.body.reason, 300); const bad = reasonBlock(reason); if (bad) invalid(bad);
    await stepUp(d, c);
    const ms = await membersOf(d, me);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, VENDOR_KINDS);
      const qs = await portalQs(t, email); if (!qs.length) missing("Vendor contact"); // only an address the company sent a questionnaire to
      if (!(await mfaNow(t, email)).enrolled) invalid("This contact has no authenticator app yet. They add one at their next sign-in.");
      if ((await pendingOf(t, [VENDOR_MFA_RESET])).some((a) => a.payload.contact === mfaId(email))) invalid("A reset is already waiting for approval for this contact.");
      const others = ms.filter((m) => ["admin", "owner"].includes(m.role) && m.id !== me.id);
      if (!others.length) invalid("A different company admin or owner must approve this reset, and your company has none.");
      const vendors = [...new Set(qs.map((q) => q.vendor))].join(", ").slice(0, 120);
      const a = await t.request({ kind: VENDOR_MFA_RESET, title: `Reset the authenticator app of vendor contact ${email} (${vendors})`, subject: mfaId(email),
        payload: { email, contact: mfaId(email), vendors, reason }, needs: 1, approverRoles: ["admin", "owner"], forbid: [], ttlMs: MFA_RESET_TTL_H * 3600_000 });
      await t.audit("vendor.portal.mfa.reset_requested", `Vendor contact ${maskEmail(email)} (${vendors}); reason: ${reason}; request ${a.id}`, "Vendor");
      for (const m of others) await t.notify(m.id, `${me.name} asked to reset a vendor contact's authenticator app (${vendors}). A different admin or owner approves it in Vendors.`, "/ws/vendors");
      return ok({ id: a.id });
    });
  });

  /* ----- the vendor's own view (role Vendor, through Questionnaires) ----- */
  const mine = async (t: WsTx, id: string, me: Actor) => {
    refuse(vendorAnswerBlock(me.role)); // GAP-057: the contact's role must still be Vendor, not only their user id
    const rec = (await t.get<VendorQuestionnaire>("vendor-questionnaire", str(id, 20))) ?? missing("Questionnaire");
    if (rec.data.contactId !== me.id) missing("Questionnaire"); // a vendor sees only what was sent to them
    return rec;
  };
  /** The answers as a draft or a submission. A page sends `changes`: the answers it changed, each with the revision it saw; one changed since
   *  (the same questionnaire open elsewhere) is kept and named in `conflicts` (409), and nothing is submitted. A page that sends no revisions
   *  sends `answers`, every one: it never replaces a newer answer (lib/answerRevisions.ts). */
  const answer = (submit: boolean) => wsRoute(h, "questionnaires", async (d, r, c) => {
    const old = Array.isArray(r.body.answers) ? (r.body.answers as unknown[]) : null; const given = Array.isArray(r.body.changes) ? (r.body.changes as unknown[]) : null;
    if (!old && !given) invalid("Send the answers.");
    const out = await tx(d, c, async (t) => {
      const rec = await mine(t, r.path[2], c.actor); const q = rec.data;
      if (q.status === "Cancelled") invalid("Your customer cancelled this questionnaire."); // GAP-047
      if (q.status === "Submitted") invalid("This questionnaire was submitted. Your customer can reopen it if they need more.");
      const sent = given ? given.map((x) => (x && typeof x === "object" ? x : {}) as { i?: unknown; a?: unknown; rev?: unknown }).filter((x) => Number.isInteger(x.i) && !!q.questions[x.i as number]).map((x) => ({ i: x.i as number, a: x.a, rev: x.rev ?? null }))
        : q.questions.map((_, i) => ({ i, a: old![i], rev: undefined }));
      const answers = q.questions.map((_, i) => q.answers?.[i] ?? ""); const marks = q.questions.map((_, i) => q.marks?.[i] ?? {}); const changed: string[] = []; const conflicts: number[] = [];
      for (const x of sent) {
        const a = txt(x.a, 4000); const was = answers[x.i];
        const verdict = answerSave({ mark: marks[x.i], blank: !was }, { same: a === was, blank: !a, rev: x.rev }, c.actor.id);
        if (verdict === "conflict" && !conflicts.includes(x.i)) conflicts.push(x.i);
        if (verdict === "save") { answers[x.i] = a; marks[x.i] = nextMark(marks[x.i], x.rev, c.actor.id); changed.push(`Q${x.i + 1}`); }
      }
      q.answers = answers; if (changed.length) q.marks = marks;
      const missingN = q.questions.filter((x, i) => x.required && !q.answers[i]).length; const send = submit && !conflicts.length;
      if (send) {
        if (missingN) invalid(`${missingN} required question${missingN === 1 ? "" : "s"} still need${missingN === 1 ? "s" : ""} answers`);
        q.status = "Submitted"; q.submittedAt = day(t.now);
      }
      if (send || changed.length) await t.update("vendor-questionnaire", rec.id, q, rec.version);
      if (send) { await t.audit("vendor.questionnaire.submitted", `${q.vendor} (${q.id}) by ${c.actor.name}`, "Vendor"); await tellAboutRecord(t, [q.sentById], "vendors", `/ws/vendors/${encodeURIComponent(q.vendorId)}`, `${c.actor.name} submitted the security questionnaire for ${q.vendor}.`); }
      // GAP-056 (owner's decision): a draft save that changed answers is recorded with the question numbers only, never the answers
      else if (changed.length) await t.audit("vendor.questionnaire.draft_saved", `${q.vendor} (${q.id}) by ${c.actor.name}: ${idList(changed)}`, "Vendor");
      if (conflicts.length) await t.audit("vendor.questionnaire.draft_conflict", `${q.vendor} (${q.id}) by ${c.actor.name}: ${idList(conflicts.map((i) => `Q${i + 1}`))} changed since the page was opened; the saved answers were kept`, "Vendor");
      return { missingN, conflicts, answers, revs: marks.map(revOf) };
    });
    // the revisions go back too, so text typed while this save was under way continues from them
    if (!out.conflicts.length) return ok({ missing: out.missingN, revs: out.revs });
    return { status: 409, body: { error: conflictText(out.conflicts.map((i) => `Q${i + 1}`), !!given), conflicts: out.conflicts, answers: out.answers, revs: out.revs } };
  });

  return {
    "GET ws/data/vendors": data, "POST ws/vendors": create, "POST ws/vendor-requests/:id/approve": reqApprove, "POST ws/vendor-requests/:id/dismiss": reqDismiss,
    "POST ws/vendors/:id/gate": gate, "POST ws/vendors/:id/gate/reopen": gateReopen, "POST ws/vendors/:id/certificates": cert, "POST ws/vendors/:id/waivers": waiver, "POST ws/vendors/:id/findings": finding,
    "POST ws/vendors/:id/findings/:fid/close": closeFinding, "POST ws/vendors/:id/reassessments": reassess, "POST ws/vendors/:id/tier": tier, "POST ws/vendors/:id/data": dataFlag, "POST ws/vendors/:id/logo": logo, "POST ws/vendors/:id/questionnaire": sendQ,
    "POST ws/vendor-questionnaires/:id/reopen": reopenQ, "POST ws/vendors/:id/questionnaire/email": sendQByEmail, "POST ws/vendor-questionnaires/:id/link": portalRelink,
    "POST ws/vendor-questionnaires/:id/cancel": cancelQ, "POST ws/vendor-questionnaires/:id/contact": contactQ,
"POST ws/vendor-contacts/mfa-reset": contactMfaReset,
    "POST ws/vendor-questionnaires/:id/answers": answer(false), "POST ws/vendor-questionnaires/:id/submit": answer(true),
  };
}

/** WS2: a file a vendor attached through the portal, for the viewer or a download on the company side: the people who assess vendors
 *  (vendorAssessBlock; the route applies fileUseBlock first, and a risk analyst views but does not download), the file currently on that question (the file id is the question id). */
export const vendorQFiles: FileSurfaceDef = {
  mod: "vendors",
  async find(t, a, id, q) {
    refuse(vendorAssessBlock(a.role));
    const rec = (await t.get<PortalQuestionnaire>("vendor-questionnaire", str(id, 20))) ?? missing("Questionnaire");
    const qid = str(q, 10); const f = rec.data.portal?.items[qid]?.file ?? missing("File");
    return { surface: "vendor-q", recordId: rec.id, recordLabel: `version ${rec.data.portal!.version}`, recordVersion: rec.version, fileId: qid, name: f.name, path: f.path, sha256: f.sha256, cat: "Vendor" };
  },
};
