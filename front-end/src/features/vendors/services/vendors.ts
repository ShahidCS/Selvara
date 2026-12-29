/* Third-party (vendor) API stubs. Mock mode mutates DATA / VENDOR_REQS and returns what the caller needs for wsLog / toast.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3, Vendor): every decision is admin/owner only (assertRole, deny by default); a risk analyst
 * sends questionnaires and records findings and assessments (BP-027), and whoever recorded an assessment never approves the gate; approving a request or the
 * onboarding gate needs an approver other than the requester / whoever added the vendor; a Critical vendor's onboarding takes the number of people
 * the company set (owner decision of 2026-12-06, default 3: the initiator and two other approvers, approvals engine); the request keeps its count;
 * a tier change and a certificate waiver are approvals by someone other than the initiator (waivers carry reason + expiry + named approver).
 * Raising a vendor whose gate is Approved to Critical reopens the gate for the Critical number of people; the vendor stays in use and is marked
 * as awaiting approval until the gate is decided (blocking it, or rejecting that approval, blocks the vendor), as on the server.
 * The next review follows the company's cadence for the tier; a questionnaire is sent with its own copy of the tier's preset.
 * Rule violations throw SodError (the UI shows its message). The real API MUST enforce all of this server-side from the session identity. */
import { isLogoDataUrl } from "@/lib/logoImage";
import { DATA } from "@/lib/data";
import { getMe, wsLog } from "@/lib/audit";
import { approvals, getApproval, requestApproval, type Approval } from "@/lib/approvals";
import { demoPortalContact, demoResetContactMfa } from "@/features/vendorportal";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertNotSelf, assertRole, getActor, isSamePerson, SOD, SodError } from "@/lib/sod";
import { nowStamp } from "@/lib/format";
import { clampText, isIsoDate } from "@/lib/security";
import { VENDOR_REQS, VENDOR_REQS_DECIDED } from "@/lib/requests";
import { requesterOf, vendorRequestDecided } from "@/lib/vendorRequests";
import { findingNotice, reassessedNotice, tellsFinding, vendorManagersTold, vendorPath } from "@/lib/vendorNotices";
import { FINDING_SEVS, REASSESS_OUTCOMES, VENDOR_TIERS, parseScore, personOnly, tierWindow, vFind, vInit } from "@/features/vendors/lib/vendors";
import { PRESET_LABEL, approvalsNeeded, presetFor, presetQuestions, type VendorPreset, type VendorQuestion } from "@/lib/vendorPolicy";
import { customText } from "@/lib/vendorQuestions";
import { demoAddedQuestions } from "@/services/vendorQuestions";
import { viaApi } from "@/services/http";
import { vendorRules } from "@/services/vendorSettings";
import { VENDOR_APPROVER_ASSESS, VENDOR_ASSESSOR_GATE, VENDOR_ASK_NOBODY, VENDOR_GATE_BLOCKED, VENDOR_GATE_NOBODY, fewApproversText, vendorActiveOnApproval, vendorAssessedBy, vendorGateRenewalNeeded, vendorGateRenewing, vendorGateStands, vendorRenewalNotice, vendorRenewalStatus, vendorRenewalTitle, vendorStatusAfterAssessment } from "@/lib/rulesWs";
import { notifyDemo } from "@/lib/demoNotices";
import { tellDemo } from "@/lib/demoTell";
import { vendorBlockedText } from "@/lib/requestPath";
import { ROLES } from "@/lib/rbac";
import { demoSuspended } from "@/lib/teamRoles";
import { eligibleApprovers } from "@/services/mfa";
import { wsPost } from "@/services/ws";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Res<T = object> = ({ ok: true } & T) | { ok: false; msg: string };
/** Production: the same change on the server (under /api/ws), then the workspace reloads. */
const post = <T,>(path: string, body: unknown) => wsPost<T>(`/ws${path}`, body);
const enc = encodeURIComponent;
const fail = (msg: string): { ok: false; msg: string } => ({ ok: false, msg });
const NOT_FOUND = fail("Vendor not found");
const pickOf = (v: string, list: string[], fb: string) => (list.includes(v) ? v : fb);
const gate = () => assertRole("vendor decisions", "admin", "owner");
/** BP-027: the assessment actions, open to a risk analyst too (as the server's vendorAssessBlock). */
const assess = () => assertRole("vendor assessments", "admin", "owner", "analyst");
const stillPending = (id?: string) => !!id && getApproval(id)?.status === "Pending";
const approversOf = (a: Approval) => a.approvals.map((x) => x.by).join(", ");
/** Who may never approve a decision about this vendor: the person who requested it or added it. */
const ownersOf = (v: any) => [v.requestedBy, v.addedBy].filter(Boolean);
/** Tells whoever manages the vendor (lib/vendorNotices.ts), as the server. */
const tellManagers = (v: any, text: string) => tellDemo(vendorManagersTold(v.addedBy, [...eligibleApprovers(APPROVERS), getActor().name], getActor().name, isSamePerson), "vendors", vendorPath(String(v.id)), text);
/** BP-027: nor the gate by whoever recorded an assessment of the vendor. */
const gateForbid = (v: any): string[] => [...new Set<string>([...ownersOf(v), ...(v.reassessments ?? []).map((x: any) => x.recordedBy).filter(Boolean)])];
/** Marks the gate Approved, and the vendor Active when nothing holds it in review (BP-026). The demonstration's questionnaires get no answers. */
function approveGate(v: any) { const active = vendorActiveOnApproval(v, false); v.gate = "Approved"; delete v.gateReason; delete v.gateRenewal; if (active) v.status = "Active"; }
/** Marks the gate Blocked and takes the vendor out of use. */
function blockGate(v: any, why: string) { v.status = "In review"; v.gate = "Blocked"; v.gateReason = why; delete v.gateRenewal; }
const APPROVERS = ["admin", "owner"];
/** A Critical onboarding approval with the company's count as it is now: the initiator starts it, `people - 1` others approve. The request
 *  keeps its own count (a later change of the setting never changes it). The engine's request type allows 1 or 2; the count is set after. */
function criticalApproval(o: { kind: string; title: string; subject: string; payload: Record<string, unknown>; forbid: string[] }): Approval {
  const people = vendorRules.get().criticalPeople; const n = approvalsNeeded(people);
  const ap = requestApproval({ ...o, payload: { ...o.payload, people, needsTotal: n }, needs: n >= 2 ? 2 : 1, approverRoles: APPROVERS, ttlHours: SOD.INVITE_TTL_H });
  ap.needs = n; return ap;
}
/** "Due in 6 months": the company's cadence for the tier. */
const windowOf = (tier: string) => tierWindow(tier);

/** The request leaves the queue; the person who asked is told and still sees it, with its state, in My Work. */
function closeRequest(r: any, status: "Approved" | "Rejected", note = "") {
  const ix = VENDOR_REQS.findIndex((x) => x.id === r.id); if (ix < 0) return; VENDOR_REQS.splice(ix, 1); VENDOR_REQS_DECIDED.push({ ...r, status, ...(status === "Rejected" ? { decisionReason: note } : {}) });
  if (!isSamePerson(requesterOf(r.requester), getActor().name)) notifyDemo(requesterOf(r.requester), vendorRequestDecided(r.name, status === "Approved", note), "/ws/work");
}
/** Moves an approved request into the inventory (status "Needs evidence", gate Pending: the onboarding gate is a separate step). */
function onboard(r: any, approvedBy: string) {
  closeRequest(r, "Approved");
  const crit = pickOf(String(r.crit), VENDOR_TIERS, "Medium"); // source copied r.crit as-is
  const v = vInit({ name: r.name, cat: r.cat, tier: crit, score: 70, status: "Needs evidence", due: windowOf(crit) });
  v.ai = !!r.data; v.requestedBy = personOnly(r.requester); v.approvedBy = approvedBy; DATA.vendors.push(v);
  return v;
}

/** As the server (ws/common.ts assertApprovers): why a request is refused when fewer active people than it needs could approve it, or null. */
function fewApprovers(needs: number, forbid: string[], none: string): string | null {
  const left = eligibleApprovers(APPROVERS, ...forbid).filter((x) => !demoSuspended(x)).length;
  return left >= needs ? null : left ? fewApproversText(needs, left) : none;
}

registerApprovalHandler("vendor.request.critical", {
  apply: (a) => {
    const r = VENDOR_REQS.find((x) => x.id === payloadStr(a, "reqId")); if (!r) throw new SodError("The vendor request no longer exists.");
    const v = onboard(r, approversOf(a));
    wsLog("vendor.request.approved", `${v.name} → added to inventory (Critical, approved by ${approversOf(a)}; requested by ${personOnly(r.requester)})`, "Vendor");
  },
  closed: (a) => { const r = VENDOR_REQS.find((x) => x.id === payloadStr(a, "reqId")); if (r) delete r.pendingApproval; },
});
registerApprovalHandler("vendor.gate", {
  apply: (a) => {
    const v = vFind(payloadStr(a, "vendorId")); if (!v) throw new SodError("Vendor not found.");
    if (v.gate !== "Pending") throw new SodError(`The gate is ${String(v.gate).toLowerCase()} now; this approval no longer applies.`);
    if ([a.requestedBy, ...a.approvals.map((x) => x.by)].some((name) => vendorAssessedBy(v, { name }))) throw new SodError("Segregation of duties: someone who recorded an assessment of this vendor started or approved this request. Reject it, and a different admin or owner starts it again.");
    approveGate(v); delete v.gatePending;
    wsLog("vendor.gate.approved", `${v.name} (Critical, approved by ${approversOf(a)})`, "Vendor");
  },
  closed: (a, how) => {
    const v = vFind(payloadStr(a, "vendorId")); if (!v) return; delete v.gatePending;
    // as the server: the new approval of a vendor in use was refused, so it is blocked
    if (how !== "rejected" || !vendorGateRenewing(v)) return;
    const why = clampText(`The new approval as a Critical vendor was rejected: ${a.decidedReason ?? ""}`, 300); blockGate(v, why); wsLog("vendor.gate.blocked", `${v.name}; reason: ${why}`, "Vendor");
  },
});
registerApprovalHandler("vendor.tier", {
  apply: (a) => {
    const v = vFind(payloadStr(a, "vendorId")); if (!v) throw new SodError("Vendor not found.");
    const to = pickOf(payloadStr(a, "to"), VENDOR_TIERS, ""); if (!to) throw new SodError("Invalid tier.");
    // a questionnaire already sent keeps the questions it was sent with; the next one gets the new tier's preset
    const from = v.tier as string; v.tier = to; v.due = windowOf(to); delete v.tierPending;
    wsLog("vendor.tier.changed", `${v.name}: ${from} → ${to} (approved by ${approversOf(a)}; requested by ${a.requestedBy})`, "Vendor");
    if (!vendorGateRenewalNeeded(v.gate, from, to)) return;
    const people = vendorRules.get().criticalPeople;
    v.gate = "Pending"; v.gateRenewal = { at: nowStamp().slice(0, 10), from, requestedBy: a.requestedBy, approvedBy: approversOf(a) };
    wsLog("vendor.gate.renewal_required", `${v.name}: raised from ${from} to Critical, so its approved gate is pending again (${people} people); ${vendorRenewalStatus(v.status)}`, "Vendor");
    for (const r of ROLES) if (r.tenant && /^(admin|owner)/.test(r.id) && !demoSuspended(r.person)) notifyDemo(r.person, vendorRenewalNotice(String(v.name), people, v.status), `/ws/vendors/${encodeURIComponent(v.id)}`);
  },
  closed: (a) => { const v = vFind(payloadStr(a, "vendorId")); if (v) delete v.tierPending; },
});
registerApprovalHandler("vendor.waiver", {
  apply: (a) => {
    const v = vFind(payloadStr(a, "vendorId")); if (!v) throw new SodError("Vendor not found.");
    v.certs.push({ type: payloadStr(a, "type"), expires: payloadStr(a, "expires"), status: "Waived", waiver: { approvalId: a.id, approvedBy: approversOf(a), requestedBy: a.requestedBy, reason: payloadStr(a, "reason") } });
    delete v.waiverPending;
    wsLog("vendor.waiver.approved", `${payloadStr(a, "type")} for ${v.name} until ${payloadStr(a, "expires")} (approved by ${approversOf(a)}; ref ${a.id})`, "Vendor");
  },
  closed: (a) => { const v = vFind(payloadStr(a, "vendorId")); if (v) delete v.waiverPending; },
});

/** Prototype: vReqApprove. Approver must not be the requester. Critical tier is not added here: it opens a request for the company's count. */
export function approveRequest(id: string) {
  return viaApi<Res<{ name: string; pending: boolean; people?: number }>>(() => {
    gate();
    const r = VENDOR_REQS.find((x) => x.id === id); if (!r) return fail("Request not found");
    if (stillPending(r.pendingApproval)) return fail("This request is already awaiting approval");
    const requester = personOnly(r.requester);
    assertNotSelf("you cannot approve a vendor request you raised", requester);
    const crit = pickOf(String(r.crit), VENDOR_TIERS, "Medium");
    if (crit === "Critical") {
      const few = fewApprovers(approvalsNeeded(vendorRules.get().criticalPeople), [requester], VENDOR_ASK_NOBODY); if (few) return fail(few);
      const ap = criticalApproval({ kind: "vendor.request.critical", title: `Onboard Critical-tier vendor ${clampText(r.name, 80)} (${r.id})`, subject: r.id, payload: { reqId: r.id }, forbid: [requester] });
      r.pendingApproval = ap.id; return { ok: true, name: r.name as string, pending: true, people: Number(ap.payload.people) };
    }
    const v = onboard(r, getActor().name);
    return { ok: true, name: v.name as string, pending: false };
  }, () => post<Res<{ name: string; pending: boolean; people?: number }>>(`/vendor-requests/${enc(id)}/approve`, {}));
}
/** Prototype: vReqDismiss. Admin/owner only (the source card was only hidden for other roles). */
export function dismissRequest(id: string, reason = "") {
  return viaApi<Res<{ name: string }>>(() => {
    gate();
    const ix = VENDOR_REQS.findIndex((x) => x.id === id); if (ix < 0) return fail("Request not found");
    if (stillPending(VENDOR_REQS[ix].pendingApproval)) return fail("This request is awaiting approval; withdraw the approval first");
    const r = VENDOR_REQS[ix]; closeRequest(r, "Rejected", reason.trim()); return { ok: true, name: r.name as string };
  }, () => post<Res<{ name: string }>>(`/vendor-requests/${enc(id)}/dismiss`, { reason }));
}

/** Prototype: vendorSave. Fix: the source's `parseInt(..)||75` turned an entered 0 into 75. A blank score defaults to 75; anything else must be 0-100. */
export function createVendor(input: { name: string; cat: string; tier: string; score: string; data?: boolean }) {
  return viaApi<Res<{ name: string; tier: string }>>(() => {
    gate();
    const name = clampText(input.name, 120); if (!name) return fail("Vendor name is required.");
    const sc = String(input.score ?? "").trim() === "" ? 75 : parseScore(input.score);
    if (sc === null) return fail("Enter a score between 0 and 100.");
    if (typeof input.data !== "boolean") return fail("Say whether this vendor processes customer data."); // GAP-049, as the server
    const tier = pickOf(input.tier, VENDOR_TIERS, "Medium");
    const v = vInit({ name, cat: clampText(input.cat, 80) || "General", tier, score: sc, status: "Needs evidence", due: windowOf(tier) });
    v.addedBy = getActor().name; v.data = input.data; DATA.vendors.push(v);
    return { ok: true, name, tier };
  }, () => post<Res<{ name: string; tier: string }>>("/vendors", input));
}
/** Prototype: vendorGate. Block is immediate (safe direction). Approve: not the person who requested/added the vendor; Critical takes the company's count. */
export function setGate(id: string, decision: string, reason = "") {
  return viaApi<Res<{ name: string; pending: boolean; people?: number }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    if (decision !== "Approved" && decision !== "Blocked") return fail("Invalid decision");
    if (decision === "Blocked") {
      const why = clampText(reason, 300); if (why.length < 10) return fail("Give a reason of at least 10 characters for blocking.");
      // blocking wins, as on the server: a pending Critical gate approval is withdrawn so it can never override the block
      const ap = v.gatePending ? getApproval(v.gatePending) : undefined;
      if (ap?.status === "Pending") { ap.status = "Withdrawn"; ap.decidedReason = `gate blocked by ${getActor().name}`; wsLog("approval.vendor.gate.withdrawn", `${ap.title} (${ap.id}); gate blocked`, "Approval"); approvals.set((s) => ({ list: [...s.list] })); tellDemo([ap.requestedBy], "vendors", `/ws/vendors/${encodeURIComponent(v.id)}`, vendorBlockedText(getActor().name, v.name, why)); }
      delete v.gatePending; blockGate(v, why);
      return { ok: true, name: v.name as string, pending: false };
    }
    if (v.gate === "Approved") return fail("The onboarding gate is already approved.");
    if (v.gate === "Blocked") return fail(VENDOR_GATE_BLOCKED); // BP-023
    assertNotSelf("you requested or added this vendor, so you cannot approve its onboarding gate", ...ownersOf(v));
    if (vendorAssessedBy(v, getActor())) throw new SodError(`Segregation of duties: ${VENDOR_ASSESSOR_GATE}.`); // BP-027
    if (stillPending(v.gatePending)) return fail("The onboarding gate is already awaiting approval");
    if (v.tier === "Critical") {
      // as the server (ws/common.ts assertApprovers): refused when fewer active people than it needs could approve it
      const few = fewApprovers(approvalsNeeded(vendorRules.get().criticalPeople), gateForbid(v), VENDOR_GATE_NOBODY); if (few) return fail(few);
      const ap = criticalApproval({ kind: "vendor.gate", title: vendorGateRenewing(v) ? vendorRenewalTitle(clampText(v.name, 80), v.status) : `Approve onboarding gate for Critical-tier vendor ${clampText(v.name, 80)}`, subject: v.id, payload: { vendorId: v.id }, forbid: gateForbid(v) });
      v.gatePending = ap.id; return { ok: true, name: v.name as string, pending: true, people: Number(ap.payload.people) };
    }
    approveGate(v);
    return { ok: true, name: v.name as string, pending: false };
  }, () => post<Res<{ name: string; pending: boolean; people?: number }>>(`/vendors/${enc(id)}/gate`, { decision, reason }));
}
/** BP-023: a blocked gate goes back to Pending with a reason; the vendor keeps its certificates, findings, assessments and questionnaires.
 *  Audited here (the server writes its own entry). */
export function reopenGate(id: string, reason: string) {
  return viaApi<Res<{ name: string }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    if (v.gate !== "Blocked") return fail("Only a blocked onboarding gate can be reopened.");
    const why = clampText(reason, 300); if (why.length < 10) return fail("Give a reason of at least 10 characters for reopening.");
    const blocked = v.gateReason as string | undefined; v.gate = "Pending"; v.status = "In review"; delete v.gateReason; delete v.gateRenewal;
    v.gateReopened = { by: getActor().name, at: nowStamp().slice(0, 10), reason: why, ...(blocked ? { blocked } : {}) };
    wsLog("vendor.gate.reopened", `${v.name}; reason: ${why}${blocked ? `; it was blocked because: ${blocked}` : ""}`, "Vendor");
    return { ok: true, name: v.name as string };
  }, () => post<Res<{ name: string }>>(`/vendors/${enc(id)}/gate/reopen`, { reason }));
}
/** Prototype: vendorDoCert. */
export function addCert(id: string, input: { type: string; expires: string }) {
  return viaApi<Res<{ type: string; name: string }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const t = clampText(input.type, 120); if (!t) return fail("Type is required.");
    v.certs.push({ type: t, expires: clampText(input.expires, 40) || "TBD", status: "Valid" });
    return { ok: true, type: t, name: v.name as string };
  }, () => post<Res<{ type: string; name: string }>>(`/vendors/${enc(id)}/certificates`, input));
}
/** NEW (SOD_MATRIX principle 6): a certificate waiver is an exception: reason, expiry (future, <= 12 months) and an approver other than the initiator. */
export function requestWaiver(id: string, input: { type: string; reason: string; expires: string }) {
  return viaApi<Res<{ type: string; name: string }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const t = clampText(input.type, 120); if (!t) return fail("Type is required.");
    const reason = clampText(input.reason, 300); if (reason.length < 10) return fail("Give a reason of at least 10 characters.");
    const exp = String(input.expires || "").trim(); const when = isIsoDate(exp) ? Date.parse(exp) : NaN;
    const max = new Date(); max.setMonth(max.getMonth() + SOD.RISK_MAX_ACCEPT_MONTHS);
    if (Number.isNaN(when) || when <= Date.now() || when > max.getTime()) return fail("Waiver expiry must be a future date within 12 months.");
    if (stillPending(v.waiverPending)) return fail("A waiver is already awaiting approval for this vendor");
    const few = fewApprovers(1, ownersOf(v), VENDOR_ASK_NOBODY); if (few) return fail(few);
    const ap = requestApproval({ kind: "vendor.waiver", title: `Waive ${t} for ${clampText(v.name, 80)} until ${exp}`, subject: v.id, payload: { vendorId: v.id, type: t, reason, expires: exp }, needs: 1, approverRoles: APPROVERS, forbid: ownersOf(v) });
    v.waiverPending = ap.id; return { ok: true, type: t, name: v.name as string };
  }, () => post<Res<{ type: string; name: string }>>(`/vendors/${enc(id)}/waivers`, input));
}
/** Prototype: vendorDoFinding. The id is a demo value (random 3 digits, re-rolled on a clash). */
export function addFinding(id: string, input: { title: string; sev: string }) {
  return viaApi<Res<{ title: string; name: string }>>(() => {
    assess();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const t = clampText(input.title, 300); if (!t) return fail("Finding description is required.");
    let fid = ""; do { fid = "VF-" + Math.floor(100 + Math.random() * 900); } while (v.findings.some((f: any) => f.id === fid));
    const sev = pickOf(input.sev, FINDING_SEVS, "Medium"); v.findings.push({ id: fid, title: t, sev, status: "Open" });
    if (tellsFinding(sev)) tellManagers(v, findingNotice(getActor().name, String(v.name), sev, t));
    return { ok: true, title: t, name: v.name as string };
  }, () => post<Res<{ title: string; name: string }>>(`/vendors/${enc(id)}/findings`, input));
}
/** Prototype: vendorCloseFinding (source addressed the finding by index; a second close of a closed finding is a no-op here). */
export function closeFinding(id: string, fi: number, reason = "") {
  return viaApi<Res<{ title: string }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const f = Number.isInteger(fi) ? v.findings[fi] : null; if (!f) return fail("Finding not found");
    f.status = "Closed"; return { ok: true, title: f.title as string };
  }, () => post<Res<{ title: string }>>(`/vendors/${enc(id)}/findings/${enc(vFind(id)?.findings?.[fi]?.id ?? "")}/close`, { reason }));
}
/** A questionnaire as the demonstration keeps it on the vendor: its own copy of the tier's preset when it was sent (a later tier change never
 *  touches it). */
export interface DemoVendorQ { id: string; preset: VendorPreset; tier: string; questions: VendorQuestion[]; sentBy: string; at: string }
/** Prototype: vendorSendQ. Nothing is emailed in the demonstration: the questionnaire is kept on the vendor with its own copy of the questions
 *  of the vendor's tier (owner decision of 2026-12-06: Critical and High the full assessment, Medium and Low the short one), and recorded. */
export function sendQuestionnaire(id: string, contactId = "") {
  return viaApi<Res<{ name: string; preset: VendorPreset }>>(() => {
    assess();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const preset = presetFor(v.tier); const list: DemoVendorQ[] = Array.isArray(v.questionnaires) ? v.questionnaires : (v.questionnaires = []);
    // the tier's set, then the company's own questions while the custom vendor questions add-on is on (services/vendorQuestions.ts), copied
    const added = demoAddedQuestions();
    const q: DemoVendorQ = { id: `VQ-${list.length + 1}`, preset, tier: String(v.tier), questions: [...presetQuestions(v.tier), ...added], sentBy: getActor().name, at: nowStamp().slice(0, 10) };
    list.push(q); v.status = "In review";
    wsLog("vendor.questionnaire.sent", `${v.name} (${q.id}): ${PRESET_LABEL[preset]}${customText(added.length)}, ${v.tier} tier`, "Vendor");
    return { ok: true, name: v.name as string, preset };
  }, () => post<Res<{ name: string; preset: VendorPreset }>>(`/vendors/${enc(id)}/questionnaire`, { contactId }));
}
/** Prototype: vendorDoReassess. Fix: score is parsed as a decimal 0-100 (the source's parseInt turned "7.9" into 7 and "12abc" into 12). The recorder is always the signed-in person. */
export function reassess(id: string, input: { score: string; outcome: string; by: string }) {
  return viaApi<Res<{ name: string; score: number; outcome: string; status?: string }>>(() => {
    assess();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const sc = parseScore(input.score); if (sc === null) return fail("Enter a score between 0 and 100.");
    const out = pickOf(input.outcome, REASSESS_OUTCOMES, REASSESS_OUTCOMES[0]);
    const ap = v.gatePending ? getApproval(v.gatePending) : undefined; // BP-027, as the server
    if (ap?.status === "Pending") assertNotSelf(VENDOR_APPROVER_ASSESS, ap.requestedBy, ...ap.approvals.map((x) => x.by));
    v.score = sc; v.status = vendorStatusAfterAssessment(v, out); v.due = windowOf(v.tier);
    v.reassessments.push({ at: nowStamp().slice(0, 10), by: clampText(input.by, 80) || getMe().name, recordedBy: getActor().name, score: sc, outcome: out });
    tellManagers(v, reassessedNotice(getActor().name, String(v.name), sc, out));
    // as the server: from now on they may not decide the open approval of this vendor's gate
    if (ap?.status === "Pending" && !ap.forbid.includes(getActor().name)) {
      ap.forbid.push(getActor().name); approvals.set((s) => ({ list: [...s.list] }));
      wsLog("approval.vendor.gate.excluded", `${ap.title} (${ap.id}): ${getActor().name} recorded an assessment of this vendor, so they may not decide this request`, "Approval");
    }
    return { ok: true, name: v.name as string, score: sc, outcome: out, status: v.status as string };
  }, () => post<Res<{ name: string; score: number; outcome: string; status?: string }>>(`/vendors/${enc(id)}/reassessments`, input));
}
/** R14: set (a 128px PNG data URL from lib/logoImage.ts) or remove (null) a vendor's logo. Admin or owner; the server checks the image again. */
export function setVendorLogo(id: string, logo: string | null) {
  return viaApi<Res<{ name: string; logo: string | null }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    if (logo !== null && !isLogoDataUrl(logo)) return fail("The logo must be a PNG image of at most 64 KB.");
    if (logo === null) delete v.logo; else v.logo = logo;
    wsLog(logo === null ? "vendor.logo.removed" : "vendor.logo.changed", String(v.name), "Vendor");
    return { ok: true, name: v.name as string, logo };
  }, () => post<Res<{ name: string; logo: string | null }>>(`/vendors/${enc(id)}/logo`, { logo }));
}
/** GAP-049: an admin or owner changes whether the vendor processes customer data, with a reason, audited (as the server). An approved vendor
 *  that processes customer data is listed as a sub-processor on the Trust Center, so the change can add it to or take it off that list. */
export function setProcessesData(id: string, data: boolean, reason: string) {
  return viaApi<Res<{ data: boolean }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const was = v.data === true;
    if (data === was) return fail(`${v.name} is already recorded as ${was ? "processing" : "not processing"} customer data.`);
    const why = clampText(reason, 300); if (why.length < 10) return fail("Give a reason of at least 10 characters.");
    v.data = data; v.dataChangedBy = getActor().name; v.dataChangedAt = nowStamp().slice(0, 10);
    const listed = vendorGateStands(v) ? (data ? "; now listed as a sub-processor on the Trust Center" : "; no longer listed as a sub-processor on the Trust Center") : "";
    wsLog("vendor.data.changed", `${v.name}: processes customer data ${was ? "yes" : "no"} → ${data ? "yes" : "no"}${listed}; reason: ${why}`, "Vendor");
    return { ok: true, data };
  }, () => post<Res<{ data: boolean }>>(`/vendors/${enc(id)}/data`, { data, reason }));
}
/** Prototype: vendorDoTier. A tier change is an approval: it is requested here and applied when a different admin/owner approves. */
export function changeTier(id: string, tier: string) {
  return viaApi<Res<{ changed: boolean; pending: boolean; name: string; from: string; to: string }>>(() => {
    gate();
    const v = vFind(id); if (!v) return NOT_FOUND;
    const nt = pickOf(tier, VENDOR_TIERS, ""); if (!nt) return fail("Choose a tier from the list");
    if (nt === v.tier) return { ok: true, changed: false, pending: false, name: v.name as string, from: v.tier as string, to: nt };
    if (stillPending(v.tierPending)) return fail("A tier change is already awaiting approval for this vendor");
    const from = v.tier as string; const few = fewApprovers(1, ownersOf(v), VENDOR_ASK_NOBODY); if (few) return fail(few);
    const ap = requestApproval({ kind: "vendor.tier", title: `Change tier of ${clampText(v.name, 80)}: ${from} → ${nt}`, subject: v.id, payload: { vendorId: v.id, from, to: nt }, needs: 1, approverRoles: APPROVERS, forbid: ownersOf(v) });
    v.tierPending = ap.id;
    return { ok: true, changed: true, pending: true, name: v.name as string, from, to: nt };
  }, () => post<Res<{ changed: boolean; pending: boolean; name: string; from: string; to: string }>>(`/vendors/${enc(id)}/tier`, { tier }));
}

/* ---- a vendor portal contact's authenticator reset (four-eyes; server/ws/vendors.ts in production) ---- */
export const MFA_RESET_KIND = "vendor.portal.mfa-reset";
const maskOf = (e: string) => { const [u, d] = e.split("@"); return d ? `${u.slice(0, 1)}•••@${d}` : "•••"; };
registerApprovalHandler(MFA_RESET_KIND, {
  apply: (a) => {
    const email = payloadStr(a, "email");
    if (!demoResetContactMfa(email)) throw new SodError("This contact has no authenticator app to reset any more. Reject this request.");
    const who = `Vendor contact ${maskOf(email)} (${payloadStr(a, "vendors")})`;
    wsLog("vendor.portal.mfa.reset_approved", `${who}; requested by ${a.requestedBy}; approved by ${approversOf(a)}; request ${a.id}`, "Vendor");
    wsLog("vendor.portal.mfa.reset", `${who}: authenticator app and recovery codes removed, open portal sessions ended; they add an app at their next sign-in; request ${a.id}`, "Vendor");
  },
  closed: (a, how) => wsLog(how === "rejected" ? "vendor.portal.mfa.reset_rejected" : "vendor.portal.mfa.reset_withdrawn", `Vendor contact ${maskOf(payloadStr(a, "email"))} (${payloadStr(a, "vendors")}); request ${a.id}${a.decidedReason ? `; reason: ${a.decidedReason}` : ""}`, "Vendor"),
});
/** A company admin asks to reset a vendor portal contact's authenticator app (they lost it and their recovery codes). A different company admin
 *  or owner approves it; never the requester. On approval the app's key and recovery codes are removed and the contact's portal sessions end. */
export function requestContactMfaReset(email: string, reason: string) {
  return viaApi<{ id: string }>(() => {
    assertRole("asking to reset a vendor contact's authenticator app", "admin");
    const em = String(email).trim().toLowerCase(); const why = clampText(reason, 300);
    if (why.length < 10) throw new SodError("Give a reason of at least 10 characters.");
    const c = demoPortalContact(); if (c.email !== em) throw new SodError("Vendor contact not found.");
    if (!c.mfa) throw new SodError("This contact has no authenticator app yet. They add one at their next sign-in.");
    if (approvals.get().list.some((a) => a.kind === MFA_RESET_KIND && a.status === "Pending" && payloadStr(a, "email") === em)) throw new SodError("A reset is already waiting for approval for this contact.");
    const ap = requestApproval({ kind: MFA_RESET_KIND, title: `Reset the authenticator app of vendor contact ${em} (${c.vendor})`, subject: em, payload: { email: em, vendors: c.vendor, reason: why }, needs: 1, approverRoles: APPROVERS, forbid: [], ttlHours: 24 });
    wsLog("vendor.portal.mfa.reset_requested", `Vendor contact ${maskOf(em)} (${c.vendor}); reason: ${why}; request ${ap.id}`, "Vendor");
    return { id: ap.id };
  }, () => post<{ id: string }>("/vendor-contacts/mfa-reset", { email, reason }));
}

/** Production: reopen a submitted vendor questionnaire with a note (a clarification round); by email, only the chosen questions reopen. */
export function reopenVendorQuestionnaire(id: string, note: string, questions?: string[]) {
  return post<{ ok: boolean; emailed?: boolean }>(`/vendor-questionnaires/${enc(id)}/reopen`, { note, questions });
}
/** Production (group 8b): the assessment by email, answered in the standalone vendor portal. */
export const sendQuestionnaireByEmail = (id: string, email: string, dueDays: number) => post<{ ok: boolean; id: string; name: string; emailed: boolean }>(`/vendors/${enc(id)}/questionnaire/email`, { email, dueDays });
export const portalRelink = (qid: string) => post<{ ok: boolean }>(`/vendor-questionnaires/${enc(qid)}/link`, {});
/** GAP-047 (production): cancel a questionnaire still waiting for answers, with a reason (it stays on record, marked Cancelled). */
export const cancelVendorQuestionnaire = (qid: string, reason: string) => post<{ ok: boolean; name: string }>(`/vendor-questionnaires/${enc(qid)}/cancel`, { reason });
/** GAP-047 (production): give an open questionnaire another contact: a new work address (a new link; the old one stops) or another Vendor-role member. */
export const changeVendorQuestionnaireContact = (qid: string, to: { email: string } | { contactId: string }) =>
  post<{ ok: boolean; contact: string; emailed?: boolean }>(`/vendor-questionnaires/${enc(qid)}/contact`, to);
/** A 60-second link to a file the vendor attached (no workspace reload). */
